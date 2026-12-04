/**
 * Egern: Recu 每日免費 R★coins 領取。
 * 依 2026-12-04 recu.me 頁面和 r-coins.8f375ef4.js 的實際流程：
 * 可領區塊有 r-coins-get-daily-bonus class 與 data-link，網站以 GET 請求該連結。
 * 不硬編未知端點；Cloudflare 驗證由使用者在同一台 iPhone 正常完成。
 */

const PAGE_URL = "https://recu.me/account/tokens/buy?block=header&button_id=balance";
const AUTH_KEY = "recu_auth_v1";
const LAST_CLAIM_KEY = "recu_last_claim_day_v1";
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

function todayUtc8(now = new Date()) {
  return new Date(now.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

function header(headers, name) {
  if (!headers) return "";
  const value = typeof headers.get === "function" ? headers.get(name) :
    Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return Array.isArray(value) ? value.join(", ") : String(value || "");
}

function notify(ctx, subtitle, body, openPage = false) {
  if (typeof ctx.notify === "function") {
    ctx.notify({
      title: "Recu 每日領取",
      subtitle,
      body,
      ...(openPage ? { action: { type: "openUrl", url: PAGE_URL } } : {})
    });
  }
}

function isChallenge(response, text = "") {
  const status = Number(response?.status || 0);
  const body = text.slice(0, 4096).toLowerCase();
  return status === 403 || /challenge/i.test(header(response?.headers, "cf-mitigated")) ||
    body.includes("/cdn-cgi/challenge-platform/") || body.includes("just a moment");
}

function decodeAttribute(value) {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/gi, "'");
}

function attribute(tag, name) {
  const match = tag.match(new RegExp("(?:\\s|<)" + name + "\\s*=\\s*([\\\"'])([\\s\\S]*?)\\1", "i"));
  return match ? decodeAttribute(match[2]) : "";
}

function parseBonus(html) {
  const tag = html.match(/<[^>]*\bdata-testid\s*=\s*(["'])free-coins-block\1[^>]*>/i)?.[0];
  if (!tag) return { state: "missing" };
  const classes = attribute(tag, "class");
  if (classes.includes("r-coins__package-disabled")) return { state: "cooldown" };
  if (!classes.includes("r-coins-get-daily-bonus")) return { state: "unavailable" };
  const rawLink = attribute(tag, "data-link");
  if (!rawLink) return { state: "missing_link" };
  let url;
  try { url = new URL(rawLink, PAGE_URL); } catch { return { state: "invalid_link" }; }
  if (url.origin !== "https://recu.me" || url.username || url.password) {
    return { state: "invalid_link" };
  }
  return { state: "ready", url: url.toString() };
}

async function capture(ctx) {
  if (ctx.response?.status !== 200 || isChallenge(ctx.response)) return;
  const cookie = header(ctx.request?.headers, "Cookie");
  if (!cookie) return;
  const userAgent = header(ctx.request?.headers, "User-Agent");
  const previous = await ctx.storage.get(AUTH_KEY);
  const current = JSON.stringify({ cookie, userAgent });
  if (current !== previous) {
    await ctx.storage.set(AUTH_KEY, current);
    if (!previous) notify(ctx, "已保存登入資料", "已在 Egern 本機保存；下次正常瀏覽會自動刷新");
  }
}

function requestHeaders(auth) {
  return {
    Cookie: auth.cookie,
    ...(auth.userAgent ? { "User-Agent": auth.userAgent } : {}),
    Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
    Referer: "https://recu.me/"
  };
}

async function claim(ctx, now = new Date()) {
  const day = todayUtc8(now);
  if ((await ctx.storage.get(LAST_CLAIM_KEY)) === day) return { status: "already_claimed_locally" };
  let auth;
  try { auth = JSON.parse((await ctx.storage.get(AUTH_KEY)) || "null"); } catch { auth = null; }
  if (!auth?.cookie) {
    notify(ctx, "需要登入資料", "在同一台 iPhone 開啟 Recu 領取頁，完成登入後再試", true);
    return { status: "missing_auth" };
  }

  try {
    const options = { headers: requestHeaders(auth), timeout: 15000, redirect: "manual" };
    const page = await ctx.http.get(PAGE_URL, options);
    const html = await page.text();
    if (isChallenge(page, html)) {
      notify(ctx, "需要 Cloudflare 驗證", "請點此在 iPhone 完成網站驗證，然後重開領取頁刷新登入資料", true);
      return { status: "challenge" };
    }
    if (page.status === 401 || page.status === 302 || page.status === 303) {
      notify(ctx, "登入已失效", "請在 iPhone 重新登入 Recu，再打開領取頁", true);
      return { status: "login_required" };
    }
    if (page.status !== 200 || !/<html[\s>]|<!doctype html/i.test(html.slice(0, 1000))) {
      notify(ctx, "頁面回應異常", "請在 iPhone 確認 Recu 領取頁可正常開啟", true);
      return { status: "bad_page" };
    }

    const bonus = parseBonus(html);
    if (bonus.state === "cooldown") return { status: "cooldown" };
    if (bonus.state !== "ready") {
      notify(ctx, "暫未找到可領區塊", "請打開 Recu 領取頁核對；網站頁面可能已更新", true);
      return { status: bonus.state };
    }

    const response = await ctx.http.get(bonus.url, {
      headers: { ...requestHeaders(auth), Accept: "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest", Referer: PAGE_URL },
      timeout: 15000,
      redirect: "manual"
    });
    const resultText = await response.text();
    if (isChallenge(response, resultText)) {
      notify(ctx, "需要 Cloudflare 驗證", "領取請求遇到驗證；請在 iPhone 正常打開 Recu 頁面完成驗證", true);
      return { status: "challenge" };
    }
    if (response.status !== 200 || /text\/html/i.test(header(response.headers, "content-type"))) {
      notify(ctx, "領取未確認", "網站沒有回傳有效領取結果，請到頁面核對", true);
      return { status: "bad_claim_response" };
    }
    let result;
    try { result = JSON.parse(resultText); } catch { result = null; }
    if (result?.success === true) {
      await ctx.storage.set(LAST_CLAIM_KEY, day);
      const amount = Number(result.amount);
      notify(ctx, "領取成功", Number.isFinite(amount) && amount > 0 ? `已領取 ${amount} 枚` : "網站回報成功");
      return { status: "claimed", amount: Number.isFinite(amount) ? amount : null };
    }
    notify(ctx, "領取未成功", "網站未回報成功，請在頁面核對狀態", true);
    return { status: "not_claimed" };
  } catch {
    notify(ctx, "連線中斷", "請確認網路或在 iPhone 打開 Recu 領取頁", true);
    return { status: "network_error" };
  }
}

export default async function main(ctx) {
  return ctx.env?.MODE === "capture" ? capture(ctx) : claim(ctx);
}

export { PAGE_URL, AUTH_KEY, LAST_CLAIM_KEY, parseBonus, capture, claim, isChallenge, todayUtc8 };
