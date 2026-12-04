import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import main, {
  ATTEND_URL,
  HEADERS_STORE_KEY,
  LAST_CHECKIN_DATE_KEY,
  doCheckIn,
  getTodayDateString
} from "../nodeseek.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function createMockRuntime() {
  const store = new Map();
  const logs = [];
  const notifications = [];
  const httpCalls = [];

  const origLog = console.log;
  const origNotification = globalThis.$notification;

  console.log = (...args) => {
    logs.push(args.join(" "));
  };
  globalThis.$notification = {
    post(title, subtitle, body) {
      notifications.push({ title, subtitle, body });
    }
  };

  function restore() {
    console.log = origLog;
    globalThis.$notification = origNotification;
  }

  function createCtx({ env = {}, request = null, response = null, httpPost = null } = {}) {
    return {
      env,
      request,
      response,
      storage: {
        async get(key) {
          return store.has(key) ? store.get(key) : null;
        },
        async set(key, value) {
          store.set(key, String(value));
        }
      },
      notify: ({ title, subtitle, body }) => notifications.push({ title, subtitle, body }),
      http: {
        async post(url, options) {
          httpCalls.push({ url, options });
          if (httpPost) {
            return await httpPost(url, options);
          }
          throw new Error("Unexpected http.post call");
        }
      }
    };
  }

  return { store, logs, notifications, httpCalls, createCtx, restore };
}

test("module.yaml 設定正確且未引用 Nullwhy 腳本", () => {
  const yaml = fs.readFileSync(path.join(ROOT_DIR, "module.yaml"), "utf8");
  assert.doesNotMatch(yaml, /Nullwhy/i, "不可直接引用 Nullwhy 腳本或連結");
  assert.match(yaml, /cron:\s*"0 10 \* \* \*"/, "排程應為每日 10:00");
  assert.match(yaml, /www\.nodeseek\.com/, "MITM 應包含 www.nodeseek.com");
  assert.match(yaml, /\/api\/account\/getInfo\//, "應比對 getInfo 請求");
});

test("從已登入的 getInfo 請求捕捉 Cookie 與標頭，且不輸出機密到日誌或通知", async () => {
  const rt = createMockRuntime();
  const fakeCookie = "session=FAKE_SESSION_TOKEN_ONLY_FOR_TEST";
  const fakeSign = "FAKE_REFRACT_SIGN";
  const fakeKey = "FAKE_REFRACT_KEY";

  try {
    const ctx = rt.createCtx({
      env: { MODE: "capture", ENABLE_CAPTURE: "true" },
      request: {
        url: "https://www.nodeseek.com/api/account/getInfo/12345",
        headers: new Headers({
          cookie: fakeCookie,
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
          "refract-sign": fakeSign,
          "refract-key": fakeKey,
          "x-unrelated": "ignore-me"
        })
      },
      response: { status: 200 }
    });

    const res = await main(ctx);
    assert.equal(res, undefined);

    const saved = JSON.parse(rt.store.get(HEADERS_STORE_KEY));
    assert.equal(saved.Cookie, fakeCookie);
    assert.equal(saved["refract-sign"], fakeSign);
    assert.equal(saved["refract-key"], fakeKey);
    assert.equal(saved["x-unrelated"], undefined);

    assert.equal(rt.notifications.length, 1);
    assert.equal(rt.notifications[0].subtitle, "已捕捉登入標頭");

    const allText = [...rt.logs, ...rt.notifications.map((n) => `${n.title} ${n.subtitle} ${n.body}`)].join("\n");
    assert.equal(allText.includes(fakeCookie), false, "不可將 Cookie 輸出至日誌或通知");
    assert.equal(allText.includes(fakeSign), false, "不可將 refract-sign 輸出至日誌或通知");
    assert.equal(allText.includes(fakeKey), false, "不可將 refract-key 輸出至日誌或通知");
  } finally {
    rt.restore();
  }
});

test("後續正常瀏覽 getInfo 時靜默刷新憑證，且非 2xx 或無 Cookie 不覆蓋既有資料", async () => {
  const rt = createMockRuntime();
  try {
    const firstCookie = "session=FAKE_FIRST_COOKIE";
    const refreshedCookie = "session=FAKE_REFRESHED_COOKIE";

    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers: { Cookie: firstCookie, "User-Agent": "UA-1" } },
        response: { status: 200 }
      })
    );
    assert.equal(rt.notifications.length, 1);

    // 相同內容不重複通知
    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers: { Cookie: firstCookie, "User-Agent": "UA-1" } },
        response: { status: 200 }
      })
    );
    assert.equal(rt.notifications.length, 1);

    // 後續正常瀏覽 Cookie 變更 -> 靜默刷新，不重複跳通知
    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers: { Cookie: refreshedCookie, "User-Agent": "UA-1" } },
        response: { status: 200 }
      })
    );
    assert.equal(rt.notifications.length, 1);
    assert.equal(JSON.parse(rt.store.get(HEADERS_STORE_KEY)).Cookie, refreshedCookie);

    // 403 / 無 Cookie 不覆蓋已儲存的有效憑證
    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers: { Cookie: "session=SHOULD_NOT_OVERWRITE" } },
        response: { status: 403 }
      })
    );
    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers: { "User-Agent": "UA-NO-COOKIE" } },
        response: { status: 200 }
      })
    );
    assert.equal(JSON.parse(rt.store.get(HEADERS_STORE_KEY)).Cookie, refreshedCookie);
  } finally {
    rt.restore();
  }
});

test("關閉 ENABLE_CAPTURE 時略過捕捉", async () => {
  const rt = createMockRuntime();
  try {
    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "false" },
        request: { headers: { Cookie: "session=FAKE_IGNORED" } },
        response: { status: 200 }
      })
    );
    assert.equal(rt.store.has(HEADERS_STORE_KEY), false);
  } finally {
    rt.restore();
  }
});

test("每日簽到使用固定 5 雞腿 URL，成功後記錄當日日期，同日不重複請求", async () => {
  const rt = createMockRuntime();
  const fixedNow = new Date("2026-12-04T02:00:00.000Z"); // UTC+8 為 2026-12-04 10:00
  try {
    rt.store.set(
      HEADERS_STORE_KEY,
      JSON.stringify({ Cookie: "session=FAKE_COOKIE", "User-Agent": "FakeUA" })
    );

    const first = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
          async text() {
            return JSON.stringify({ success: true, message: "签到收益5个鸡腿" });
          }
        })
      }),
      fixedNow
    );

    assert.equal(first.status, "checked_in");
    assert.equal(rt.httpCalls.length, 1);
    assert.equal(rt.httpCalls[0].url, ATTEND_URL);
    assert.equal(rt.httpCalls[0].url, "https://www.nodeseek.com/api/attendance?random=false");
    assert.equal(rt.store.get(LAST_CHECKIN_DATE_KEY), getTodayDateString(fixedNow));
    assert.equal(rt.notifications[0].subtitle, "簽到成功（固定 5 雞腿）");

    // 同一天再次執行應直接略過，不發 HTTP 請求
    const second = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" }
      }),
      fixedNow
    );
    assert.equal(second.status, "skipped_already_checked_in");
    assert.equal(rt.httpCalls.length, 1);
  } finally {
    rt.restore();
  }
});

test("遇到 HTTP 403 或 Cloudflare challenge 時通知使用者於 iPhone 完成驗證且不標記成功", async () => {
  const rt = createMockRuntime();
  const fixedNow = new Date("2026-12-04T02:00:00.000Z");
  try {
    rt.store.set(HEADERS_STORE_KEY, JSON.stringify({ Cookie: "session=FAKE_COOKIE" }));

    const result = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 403,
          headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
          async text() {
            return "<!DOCTYPE html><html><title>Just a moment...</title></html>";
          }
        })
      }),
      fixedNow
    );

    assert.equal(result.status, "cloudflare_challenge");
    assert.equal(rt.store.has(LAST_CHECKIN_DATE_KEY), false);
    assert.equal(rt.notifications[0].subtitle, "需人工完成驗證");
    assert.match(rt.notifications[0].body, /iPhone.*完成驗證/);
  } finally {
    rt.restore();
  }
});

test("避免把 2xx HTML Cloudflare challenge 誤認為簽到成功", async () => {
  const rt = createMockRuntime();
  const fixedNow = new Date("2026-12-04T02:00:00.000Z");
  try {
    rt.store.set(HEADERS_STORE_KEY, JSON.stringify({ Cookie: "session=FAKE_COOKIE" }));

    const challenge200 = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          async text() {
            return "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>/cdn-cgi/challenge-platform</body></html>";
          }
        })
      }),
      fixedNow
    );

    assert.equal(challenge200.status, "cloudflare_challenge");
    assert.equal(rt.store.has(LAST_CHECKIN_DATE_KEY), false);

    // 即使沒有 CF 關鍵字，一般 200 HTML 也不得誤認成功
    const genericHtml200 = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          async text() {
            return "<!DOCTYPE html><html><body>Login required</body></html>";
          }
        })
      }),
      fixedNow
    );

    assert.equal(genericHtml200.status, "unexpected_html");
    assert.equal(rt.store.has(LAST_CHECKIN_DATE_KEY), false);
  } finally {
    rt.restore();
  }
});

test("伺服器回報今日已簽到時標記今日日期，避免後續重複請求", async () => {
  const rt = createMockRuntime();
  const fixedNow = new Date("2026-12-04T02:00:00.000Z");
  try {
    rt.store.set(HEADERS_STORE_KEY, JSON.stringify({ Cookie: "session=FAKE_COOKIE" }));

    const res = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 200,
          headers: { "content-type": "application/json" },
          async text() {
            return JSON.stringify({ success: false, message: "今天已经签到过了" });
          }
        })
      }),
      fixedNow
    );

    assert.equal(res.status, "already_checked_in");
    assert.equal(rt.store.get(LAST_CHECKIN_DATE_KEY), getTodayDateString(fixedNow));
  } finally {
    rt.restore();
  }
});

test("2xx 非 JSON 回應與缺少憑證皆不誤判為成功", async () => {
  const rt = createMockRuntime();
  const fixedNow = new Date("2026-12-04T02:00:00.000Z");
  try {
    const missing = await doCheckIn(rt.createCtx({ env: { MODE: "checkin" } }), fixedNow);
    assert.equal(missing.status, "missing_credentials");
    assert.equal(rt.httpCalls.length, 0);

    rt.store.set(HEADERS_STORE_KEY, JSON.stringify({ Cookie: "session=FAKE_COOKIE" }));
    const badJson = await doCheckIn(
      rt.createCtx({
        env: { MODE: "checkin" },
        httpPost: async () => ({
          status: 200,
          headers: { "content-type": "text/plain" },
          async text() {
            return "OK";
          }
        })
      }),
      fixedNow
    );
    assert.equal(badJson.status, "invalid_json");
    assert.equal(rt.store.has(LAST_CHECKIN_DATE_KEY), false);
  } finally {
    rt.restore();
  }
});

test("Headers.get('Cookie') 回空字串時，能退回小寫 get / getAll / 直接屬性成功捕捉", async () => {
  // 情況 1：大寫 get('Cookie') 回空字串，小寫 get('cookie') 有值
  {
    const rt = createMockRuntime();
    const fakeLowerCookie = "session=FAKE_LOWERCASE_ONLY_COOKIE";
    try {
      const headers = {
        get(name) {
          if (name === "Cookie") return "";
          if (name === "cookie") return fakeLowerCookie;
          if (name.toLowerCase() === "user-agent") return "TestUA/1.0";
          return null;
        }
      };
      await main(
        rt.createCtx({
          env: { MODE: "capture", ENABLE_CAPTURE: "true" },
          request: { headers },
          response: { status: 200 }
        })
      );
      const saved = JSON.parse(rt.store.get(HEADERS_STORE_KEY));
      assert.equal(saved.Cookie, fakeLowerCookie);
      assert.equal(rt.logs.join("\n").includes(fakeLowerCookie), false);
    } finally {
      rt.restore();
    }
  }

  // 情況 2：get('Cookie') 與 get('cookie') 皆回空字串，getAll('cookie') 有多筆值
  {
    const rt = createMockRuntime();
    const partA = "session=FAKE_GETALL_PART_A";
    const partB = "cf_clearance=FAKE_GETALL_PART_B";
    try {
      const headers = {
        get() {
          return "";
        },
        getAll(name) {
          if (name === "cookie") return [partA, partB];
          return [];
        }
      };
      await main(
        rt.createCtx({
          env: { MODE: "capture", ENABLE_CAPTURE: "true" },
          request: { headers },
          response: { status: 200 }
        })
      );
      const saved = JSON.parse(rt.store.get(HEADERS_STORE_KEY));
      assert.equal(saved.Cookie, `${partA}; ${partB}`);
      const allOutput = [...rt.logs, ...rt.notifications.map((n) => `${n.subtitle} ${n.body}`)].join("\n");
      assert.equal(allOutput.includes(partA), false);
      assert.equal(allOutput.includes(partB), false);
    } finally {
      rt.restore();
    }
  }

  // 情況 3：get 與 getAll 皆回空，改由直接屬性取得
  {
    const rt = createMockRuntime();
    const fakeDirectCookie = "session=FAKE_DIRECT_PROP_COOKIE";
    try {
      const headers = {
        get() {
          return "";
        },
        getAll() {
          return [];
        },
        cookie: fakeDirectCookie
      };
      await main(
        rt.createCtx({
          env: { MODE: "capture", ENABLE_CAPTURE: "true" },
          request: { headers },
          response: { status: 200 }
        })
      );
      const saved = JSON.parse(rt.store.get(HEADERS_STORE_KEY));
      assert.equal(saved.Cookie, fakeDirectCookie);
    } finally {
      rt.restore();
    }
  }
});

test("缺少 Cookie 時僅記錄所選認證標頭布林存在與 API 可用性，絕不洩漏值、片段、長度或完整標頭表", async () => {
  const rt = createMockRuntime();
  const fakeBearer = "Bearer FAKE_SECRET_TOKEN_XYZ987";
  const fakeSign = "FAKE_REFRACT_SIGN_SECRET_654";
  const fakeUnrelatedHeader = "x-private-device-id";
  const fakeUnrelatedValue = "SECRET_DEVICE_ID_321";

  try {
    const map = new Map([
      ["authorization", fakeBearer],
      ["refract-sign", fakeSign],
      [fakeUnrelatedHeader, fakeUnrelatedValue]
    ]);
    const headers = {
      get(name) {
        return map.get(name.toLowerCase()) ?? "";
      },
      getAll(name) {
        const v = map.get(name.toLowerCase());
        return v ? [v] : [];
      },
      has(name) {
        return map.has(name.toLowerCase());
      },
      keys() {
        return map.keys();
      }
    };

    await main(
      rt.createCtx({
        env: { MODE: "capture", ENABLE_CAPTURE: "true" },
        request: { headers },
        response: { status: 200 }
      })
    );

    assert.equal(rt.store.has(HEADERS_STORE_KEY), false);
    assert.equal(rt.notifications.length, 0);
    assert.equal(rt.logs.length, 1);

    const logLine = rt.logs[0];
    assert.match(logLine, /getInfo 請求未包含登入 Cookie，略過儲存/);

    // 解析診斷 JSON，確認僅包含布林結構
    const jsonMatch = logLine.match(/診斷：(\{.*\})）$/);
    assert.ok(jsonMatch, "應包含精簡診斷摘要");
    const diag = JSON.parse(jsonMatch[1]);

    assert.deepEqual(diag.api, { get: true, getAll: true, has: true, keys: true });
    assert.deepEqual(diag.authPresent, {
      cookie: false,
      authorization: true,
      "refract-sign": true,
      "refract-key": false,
      "x-csrf-token": false
    });
    assert.deepEqual(diag.cookieHas, { lower: false, cap: false });

    // 確保所有葉節點皆為布林值（不含任何值、片段、長度數字或標頭鍵名陣列）
    for (const group of Object.values(diag)) {
      for (const val of Object.values(group)) {
        assert.equal(typeof val, "boolean");
      }
    }

    // 確認未洩漏任何敏感值、片段、長度或非授權標頭名稱
    for (const forbidden of [
      fakeBearer,
      "FAKE_SECRET",
      "XYZ987",
      fakeSign,
      "SECRET_654",
      fakeUnrelatedHeader,
      fakeUnrelatedValue,
      String(fakeBearer.length),
      String(fakeSign.length)
    ]) {
      assert.equal(logLine.includes(forbidden), false, `日誌不應包含 ${forbidden}`);
    }
  } finally {
    rt.restore();
  }
});
