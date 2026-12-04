/**
 * NodeSeek 每日簽到腳本（Egern 專用）
 * - 每日 10:00 固定 5 雞腿簽到：POST https://www.nodeseek.com/api/attendance?random=false
 * - 透過已登入的 getInfo 請求捕捉 Cookie 與必要標頭至 ctx.storage，後續瀏覽時靜默刷新
 * - 不將 Cookie 或敏感標頭寫入日誌、通知或檔案
 * - 遇 Cloudflare 驗證 / HTTP 403 僅通知使用者在 iPhone 正常完成驗證後重試，不做繞過
 */

const SCRIPT_NAME = "NodeSeek 每日簽到";
const HEADERS_STORE_KEY = "nodeseek_auth_headers_v1";
const LAST_CHECKIN_DATE_KEY = "nodeseek_last_checkin_date_v1";
const ATTEND_URL = "https://www.nodeseek.com/api/attendance?random=false";
const TIMEZONE_OFFSET_MINUTES = 8 * 60; // UTC+8（台北 / 北京時間）

const DEFAULT_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Encoding": "gzip, deflate, br",
  "Accept-Language": "zh-TW,zh-Hant;q=0.9,zh-CN;q=0.8,en;q=0.7",
  Connection: "keep-alive",
  "Content-Type": "text/plain;charset=UTF-8",
  Cookie: "",
  Host: "www.nodeseek.com",
  Origin: "https://www.nodeseek.com",
  Priority: "u=3, i",
  Referer: "https://www.nodeseek.com/",
  "Sec-Fetch-Mode": "cors",
  "User-Agent": "Mozilla/5.0",
  "refract-key": "",
  "refract-sign": ""
};

const CAPTURE_KEYS = Object.keys(DEFAULT_HEADERS);
const DIAGNOSTIC_AUTH_HEADERS = [
  "cookie",
  "authorization",
  "refract-sign",
  "refract-key",
  "x-csrf-token"
];

const CF_CHALLENGE_MARKERS = [
  "cf-browser-verification",
  "challenge-platform",
  "/cdn-cgi/challenge-platform",
  "cf_chl_opt",
  "just a moment...",
  "attention required! | cloudflare",
  "checking your browser before accessing",
  "cf-turnstile"
];

const ALREADY_CHECKED_MARKERS = [
  "已经签到",
  "已經簽到",
  "重复签到",
  "重複簽到",
  "请勿重复",
  "請勿重複",
  "already"
];

function log(message) {
  console.log(`[${SCRIPT_NAME}] ${message}`);
}

function notify(ctx, subtitle, body) {
  log(`${subtitle}：${body}`);
  if (typeof ctx?.notify === "function") {
    ctx.notify({ title: SCRIPT_NAME, subtitle, body });
  } else if (typeof $notification !== "undefined" && typeof $notification.post === "function") {
    $notification.post(SCRIPT_NAME, subtitle, body);
  }
}

function isEnvEnabled(env, key, defaultValue = false) {
  if (!env || env[key] == null) return defaultValue;
  const raw = String(env[key]).trim().toLowerCase();
  if (!raw || raw.startsWith("{{{")) return defaultValue;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return defaultValue;
}

function normalizeHeaderValue(value, lowerKey) {
  if (value == null) return "";
  if (Array.isArray(value)) {
    const items = value
      .map((item) => (item == null ? "" : String(item).trim()))
      .filter(Boolean);
    if (items.length === 0) return "";
    return items.join(lowerKey === "cookie" ? "; " : ", ");
  }
  return String(value).trim();
}

function getHeaderCaseInsensitive(headers, targetKey) {
  if (!headers || typeof headers !== "object") return "";
  const lower = targetKey.toLowerCase();
  const lookupNames = lower === targetKey ? [targetKey] : [targetKey, lower];

  // Egern 將攔截到的請求／回應標頭傳為 Headers，而非普通物件；若大寫 get() 回空字串則繼續嘗試小寫、getAll 與直接屬性。
  if (typeof headers.get === "function") {
    for (const name of lookupNames) {
      const value = normalizeHeaderValue(headers.get(name), lower);
      if (value) return value;
    }
  }
  if (typeof headers.getAll === "function") {
    for (const name of lookupNames) {
      const value = normalizeHeaderValue(headers.getAll(name), lower);
      if (value) return value;
    }
  }

  const directNames = [...new Set([targetKey, lower, targetKey.toUpperCase()])];
  for (const name of directNames) {
    const value = normalizeHeaderValue(headers[name], lower);
    if (value) return value;
  }

  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const value = normalizeHeaderValue(headers[key], lower);
      if (value) return value;
    }
  }
  return "";
}

function summarizeMissingCookieDiagnostics(headers) {
  const isObj = Boolean(headers && typeof headers === "object");
  const api = {
    get: Boolean(isObj && typeof headers.get === "function"),
    getAll: Boolean(isObj && typeof headers.getAll === "function"),
    has: Boolean(isObj && typeof headers.has === "function"),
    keys: Boolean(isObj && typeof headers.keys === "function")
  };
  const authPresent = {};
  for (const name of DIAGNOSTIC_AUTH_HEADERS) {
    authPresent[name] = Boolean(getHeaderCaseInsensitive(headers, name));
  }
  const cookieHas = {
    lower: Boolean(api.has && headers.has("cookie")),
    cap: Boolean(api.has && headers.has("Cookie"))
  };
  return { api, authPresent, cookieHas };
}

function pickAuthHeaders(rawHeaders) {
  const picked = {};
  for (const key of CAPTURE_KEYS) {
    const value = getHeaderCaseInsensitive(rawHeaders, key).trim();
    if (value) {
      picked[key] = value;
    }
  }
  return picked;
}

function buildAttendanceHeaders(savedHeaders) {
  const headers = {};
  for (const key of CAPTURE_KEYS) {
    const value = (savedHeaders && savedHeaders[key]) || DEFAULT_HEADERS[key];
    if (value) {
      headers[key] = value;
    }
  }
  headers.Origin = "https://www.nodeseek.com";
  headers.Referer = "https://www.nodeseek.com/";
  headers.Host = "www.nodeseek.com";
  headers["Content-Type"] = "text/plain;charset=UTF-8";
  return headers;
}

function getTodayDateString(now = new Date()) {
  const shifted = new Date(now.getTime() + TIMEZONE_OFFSET_MINUTES * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isHtmlPayload(contentType, bodyText) {
  if (contentType && contentType.toLowerCase().includes("text/html")) {
    return true;
  }
  const sample = String(bodyText || "").trim().slice(0, 512).toLowerCase();
  return sample.startsWith("<!doctype html") || sample.startsWith("<html") || sample.includes("<head>");
}

function isCloudflareChallenge(status, responseHeaders, bodyText) {
  const cfMitigated = getHeaderCaseInsensitive(responseHeaders, "cf-mitigated").toLowerCase();
  if (cfMitigated.includes("challenge")) {
    return true;
  }
  const lowerBody = String(bodyText || "").toLowerCase();
  for (const marker of CF_CHALLENGE_MARKERS) {
    if (lowerBody.includes(marker)) {
      return true;
    }
  }
  if (status === 403) {
    return true;
  }
  return false;
}

function isAlreadyCheckedInMessage(message) {
  const lower = String(message || "").toLowerCase();
  return ALREADY_CHECKED_MARKERS.some((marker) => lower.includes(marker));
}

function sameHeaderMap(a, b) {
  if (!a || !b) return false;
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (key !== keysB[i] || a[key] !== b[key]) return false;
  }
  return true;
}

async function captureAuthHeaders(ctx) {
  const env = (ctx && ctx.env) || {};
  if (!isEnvEnabled(env, "ENABLE_CAPTURE", true)) {
    log("標頭捕捉開關已關閉，略過");
    return;
  }

  const responseStatus = ctx && ctx.response && typeof ctx.response.status === "number"
    ? ctx.response.status
    : 200;
  if (responseStatus < 200 || responseStatus >= 300) {
    log(`getInfo 回應狀態為 HTTP ${responseStatus}，略過覆寫已存憑證`);
    return;
  }

  const reqHeaders = (ctx && ctx.request && ctx.request.headers) || {};
  const picked = pickAuthHeaders(reqHeaders);
  if (!picked.Cookie) {
    const diag = summarizeMissingCookieDiagnostics(reqHeaders);
    log(`getInfo 請求未包含登入 Cookie，略過儲存（診斷：${JSON.stringify(diag)}）`);
    return;
  }

  let existing = null;
  try {
    const rawExisting = await ctx.storage.get(HEADERS_STORE_KEY);
    if (rawExisting) {
      existing = JSON.parse(rawExisting);
    }
  } catch {
    existing = null;
  }

  if (existing && sameHeaderMap(existing, picked)) {
    log("登入標頭未變更，略過重複寫入");
    return;
  }

  await ctx.storage.set(HEADERS_STORE_KEY, JSON.stringify(picked));
  const fieldCount = Object.keys(picked).length;

  if (!existing) {
    notify(ctx, "已捕捉登入標頭", `已儲存 ${fieldCount} 個必要欄位，後續正常瀏覽將自動刷新`);
  } else {
    log(`已於背景靜默刷新登入標頭（共 ${fieldCount} 個欄位）`);
  }

  return;
}

async function doCheckIn(ctx, now = new Date()) {
  const today = getTodayDateString(now);
  const lastCheckInDate = await ctx.storage.get(LAST_CHECKIN_DATE_KEY);
  if (lastCheckInDate === today) {
    log(`今日（${today}）已完成簽到，略過重複請求`);
    return { status: "skipped_already_checked_in", date: today };
  }

  const rawSaved = await ctx.storage.get(HEADERS_STORE_KEY);
  if (!rawSaved) {
    notify(ctx, "尚未捕捉登入標頭", "請在 iPhone 開啟已登入的 NodeSeek 個人頁後重試");
    return { status: "missing_credentials" };
  }

  let savedHeaders;
  try {
    savedHeaders = JSON.parse(rawSaved);
  } catch {
    notify(ctx, "登入資料異常", "請在 iPhone 重新瀏覽已登入的 NodeSeek 個人頁以刷新標頭");
    return { status: "invalid_storage" };
  }

  if (!savedHeaders || !savedHeaders.Cookie) {
    notify(ctx, "缺少登入 Cookie", "請在 iPhone 開啟已登入的 NodeSeek 個人頁後重試");
    return { status: "missing_cookie" };
  }

  log("開始執行每日簽到（固定 5 雞腿）");

  try {
    const response = await ctx.http.post(ATTEND_URL, {
      headers: buildAttendanceHeaders(savedHeaders),
      body: "",
      timeout: 15000
    });

    const status = response.status;
    const responseHeaders = response.headers || {};
    const contentType = getHeaderCaseInsensitive(responseHeaders, "content-type");
    const bodyText = await response.text();

    if (isCloudflareChallenge(status, responseHeaders, bodyText)) {
      notify(ctx,
        "需人工完成驗證",
        `偵測到 Cloudflare 驗證或 HTTP ${status}，請在 iPhone 正常開啟 NodeSeek 完成驗證並瀏覽個人頁刷新後重試`
      );
      return { status: "cloudflare_challenge", httpStatus: status };
    }

    if (status === 401) {
      notify(ctx, "登入狀態已失效", "請在 iPhone 重新登入 NodeSeek 並瀏覽個人頁刷新標頭");
      return { status: "unauthorized", httpStatus: status };
    }

    if (status >= 500) {
      notify(ctx, "伺服器錯誤", `NodeSeek 回傳 HTTP ${status}，請稍後重試`);
      return { status: "server_error", httpStatus: status };
    }

    if (status < 200 || status >= 300) {
      notify(ctx, "簽到請求異常", `NodeSeek 回傳 HTTP ${status}`);
      return { status: "http_error", httpStatus: status };
    }

    if (isHtmlPayload(contentType, bodyText)) {
      notify(ctx,
        "回應異常（HTML）",
        "收到 2xx HTML 頁面而非簽到結果，可能觸發驗證或被導向，請在 iPhone 正常開啟 NodeSeek 確認後重試"
      );
      return { status: "unexpected_html", httpStatus: status };
    }

    let payload;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      notify(ctx, "回應格式異常", "簽到 API 未回傳有效 JSON，已略過標記成功，請稍後重試");
      return { status: "invalid_json", httpStatus: status };
    }

    if (!payload || typeof payload !== "object") {
      notify(ctx, "回應格式異常", "簽到 API 回傳空物件，已略過標記成功");
      return { status: "invalid_json", httpStatus: status };
    }

    const message = typeof payload.message === "string" ? payload.message.trim() : "";

    if (payload.success === true) {
      await ctx.storage.set(LAST_CHECKIN_DATE_KEY, today);
      notify(ctx, "簽到成功（固定 5 雞腿）", message || "今日簽到完成");
      return { status: "checked_in", date: today, message };
    }

    if (isAlreadyCheckedInMessage(message)) {
      await ctx.storage.set(LAST_CHECKIN_DATE_KEY, today);
      notify(ctx, "今日已簽到", message || "今日已完成簽到");
      return { status: "already_checked_in", date: today, message };
    }

    notify(ctx, "簽到失敗", message || "API 回傳未成功，請確認登入狀態或稍後重試");
    return { status: "failed", message };
  } catch (error) {
    notify(ctx, "網路錯誤", "連線 NodeSeek 失敗，請檢查網路狀態後重試");
    log("簽到請求發生例外；已略過敏感錯誤細節");
    return { status: "network_error" };
  }
}

async function main(ctx) {
  const env = (ctx && ctx.env) || {};
  const mode = String(env.MODE || "").trim().toLowerCase();

  if (mode === "checkin") {
    return await doCheckIn(ctx);
  }
  if (mode === "capture") {
    return await captureAuthHeaders(ctx);
  }
  if (ctx && ctx.request && (ctx.request.url || ctx.request.headers)) {
    return await captureAuthHeaders(ctx);
  }
  return await doCheckIn(ctx);
}

export {
  ATTEND_URL,
  HEADERS_STORE_KEY,
  LAST_CHECKIN_DATE_KEY,
  buildAttendanceHeaders,
  captureAuthHeaders,
  doCheckIn,
  getTodayDateString,
  isCloudflareChallenge,
  isHtmlPayload,
  pickAuthHeaders
};
export default main;
