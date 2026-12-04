import test from "node:test";
import assert from "node:assert/strict";
import main, { AUTH_KEY, LAST_CLAIM_KEY, PAGE_URL, parseBonus, claim } from "../recu.js";

const readyPage = `<!doctype html><html><body><div data-testid="free-coins-block" class="r-coins__package r-coins-get-daily-bonus" data-link="/account/tokens/daily?one=1&amp;two=2">2</div></body></html>`;
const cooldownPage = `<!doctype html><html><body><div data-testid="free-coins-block" class="r-coins__package r-coins__package-disabled"><span data-daily-countdown="2208">00:36:48</span></div></body></html>`;

function runtime(pageResponse, claimResponse) {
  const data = new Map([[AUTH_KEY, JSON.stringify({ cookie: "session=TEST_ONLY; cf_clearance=TEST_ONLY", userAgent: "Test UA" })]]);
  const calls = [];
  const notices = [];
  const ctx = {
    env: { MODE: "claim" },
    storage: {
      get: async key => data.get(key) ?? null,
      set: async (key, value) => data.set(key, value)
    },
    notify: notice => notices.push(notice),
    http: {
      get: async (url, options) => {
        calls.push({ url, options });
        return calls.length === 1 ? pageResponse : claimResponse;
      }
    }
  };
  return { ctx, data, calls, notices };
}

function response(status, body, headers = { "content-type": "text/html" }) {
  return { status, headers, text: async () => body };
}

test("從可領區塊只提取 recu.me 站內連結", () => {
  assert.deepEqual(parseBonus(cooldownPage), { state: "cooldown" });
  assert.deepEqual(parseBonus(readyPage), {
    state: "ready",
    url: "https://recu.me/account/tokens/daily?one=1&two=2"
  });
  const external = readyPage.replace("/account/tokens/daily?one=1&amp;two=2", "https://example.net/claim");
  assert.deepEqual(parseBonus(external), { state: "invalid_link" });
});

test("今日倒數狀態只讀頁面，不發領取請求", async () => {
  const rt = runtime(response(200, cooldownPage));
  assert.deepEqual(await claim(rt.ctx), { status: "cooldown" });
  assert.equal(rt.calls.length, 1);
  assert.equal(rt.calls[0].url, PAGE_URL);
});

test("可領時跟隨當天頁面 data-link，網站回報成功後同日不再重領", async () => {
  const rt = runtime(response(200, readyPage), response(200, JSON.stringify({ success: true, amount: 2, next_bonus: { available_in: 86400 } }), { "content-type": "application/json" }));
  const now = new Date("2026-12-04T02:00:00Z");
  assert.deepEqual(await claim(rt.ctx, now), { status: "claimed", amount: 2 });
  assert.equal(rt.calls.length, 2);
  assert.equal(rt.calls[1].url, "https://recu.me/account/tokens/daily?one=1&two=2");
  assert.equal(rt.data.get(LAST_CLAIM_KEY), "2026-12-04");
  assert.deepEqual(await claim(rt.ctx, now), { status: "already_claimed_locally" });
  assert.equal(rt.calls.length, 2);
  assert.equal(JSON.stringify(rt.notices).includes("TEST_ONLY"), false);
});

test("Cloudflare 驗證頁停止請求並提示在 iPhone 正常完成驗證", async () => {
  const rt = runtime(response(403, "<!doctype html><title>Just a moment...</title>", { "cf-mitigated": "challenge", "content-type": "text/html" }));
  assert.deepEqual(await main(rt.ctx), { status: "challenge" });
  assert.equal(rt.calls.length, 1);
  assert.equal(rt.notices[0].action.url, PAGE_URL);
});

test("正常瀏覽才更新本機 Cookie；驗證頁不覆寫且不輸出值", async () => {
  const rt = runtime(response(200, cooldownPage));
  rt.ctx.env.MODE = "capture";
  rt.ctx.request = { headers: { Cookie: "session=NEW_TEST_ONLY", "User-Agent": "New UA" } };
  rt.ctx.response = { status: 200, headers: { "content-type": "text/html" } };
  await main(rt.ctx);
  assert.equal(JSON.parse(rt.data.get(AUTH_KEY)).cookie, "session=NEW_TEST_ONLY");
  assert.equal(JSON.stringify(rt.notices).includes("NEW_TEST_ONLY"), false);

  rt.ctx.request.headers.Cookie = "cf_clearance=CHALLENGE_TEST_ONLY";
  rt.ctx.response = { status: 403, headers: { "cf-mitigated": "challenge" } };
  await main(rt.ctx);
  assert.equal(JSON.parse(rt.data.get(AUTH_KEY)).cookie, "session=NEW_TEST_ONLY");
});

test("假成功與外部連結都不領取、不記錄成功", async () => {
  const rt = runtime(response(200, readyPage), response(200, "<html>Just a moment...</html>", { "content-type": "text/html" }));
  assert.deepEqual(await claim(rt.ctx), { status: "challenge" });
  assert.equal(rt.data.has(LAST_CLAIM_KEY), false);

  const unsafe = runtime(response(200, readyPage.replace("/account/tokens/daily?one=1&amp;two=2", "https://example.net/claim")));
  assert.deepEqual(await claim(unsafe.ctx), { status: "invalid_link" });
  assert.equal(unsafe.calls.length, 1);
});
