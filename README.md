# Egern 私人每日簽到模組

這份原始碼屬於 `dotcom-lfy`，存放於私人 GitHub 倉庫：<https://github.com/dotcom-lfy/egern-daily-checkin>。模組與腳本檔本身不含 Cookie、密碼或 Cloudflare 驗證值；登入資料只由 iPhone 上的 Egern 在正常瀏覽時保存至 `ctx.storage`。

| 模組 | 時間（iPhone 本地 UTC+8） | 動作 |
|---|---|---|
| `module.yaml` + `nodeseek.js` | 每天 10:00 | 固定 5 雞腿，僅使用 `random=false` |
| `recu.module.yaml` + `recu.js` | 每天 19:00 | 先讀免費領取頁；有可領區塊時才使用頁面當次給出的 `data-link` 領取 |

## iPhone 安裝

1. 在 iPhone 登入自己的私人 GitHub 倉庫並下載這四個檔案，或將本機交付 ZIP 傳到 iPhone「檔案」App。私人倉庫的 Raw 連結需要認證，因此模組使用**本機腳本檔名**，不在 URL 中放 GitHub 權杖。
2. 在 Egern 的「工具 → 腳本」中選本地檔案，將 `nodeseek.js` 和 `recu.js` 以原檔名存入 Egern 的本機檔案區；在「工具 → 模組」加入本機 `module.yaml` 與 `recu.module.yaml` 並啟用。若 Egern 顯示找不到腳本，檢查本機檔名是否與 YAML 的 `script_url` 完全一致。
3. Egern 必須啟動；兩個模組都要讀取自己的 HTTPS 請求標頭，請依 Egern 的「工具 → 憑證」流程安裝並信任其 MITM 憑證。只有 `www.nodeseek.com` 和 `recu.me` 被這兩份模組列入 MITM。
4. 在**同一台 iPhone** 的瀏覽器正常登入 NodeSeek，打開個人頁並看到「已捕捉登入標頭」通知；再正常登入 recu.me，打開「Top Up Balance / 每日 2 枚」頁並看到「已保存登入資料」通知。這就是 Cookie 的取得方式，無需在聊天或 GitHub 中貼 Cookie。日後正常瀏覽同一頁面會刷新已保存的標頭。
5. 下一次可領日分別查看 10:00 與 19:00 的 Egern 通知及網站簽到/領取狀態。2026-12-04 兩站已領取，當日不進行重複領取測試。

## Cloudflare 與領取時間

- 若 Cloudflare 在每次訪問時要求驗證，程式會停在驗證提示並在通知中提供網站入口。請在同一台 iPhone 正常完成網站驗證，再打開對應頁面刷新 Cookie；程式不會把驗證頁當成領取成功。
- recu.me 於 2026-12-04 已領取時顯示 `Come back later!` 與倒數，網站的公開頁面腳本 `r-coins.8f375ef4.js` 使用可領區塊的 `data-link` 發出 GET 並核對 JSON 的 `success`。模組據此實作，沒有猜測固定領取 API。網站若調整頁面結構，模組會提示核對，不會對其他站點發送 Cookie。
- Recu 的可領時間看來有倒數；每天 19:00 是使用者選定的檢查時間。若當時仍未可領，當天這次檢查會略過，需依第一次手機實測結果再調整時間。

## 驗證狀態

- Windows 本機：兩支 JS 語法檢查與 15 項離線測試通過，包含 Egern `Headers` 擷取、固定 5、同日不重複、Cloudflare 驗證頁停止、Recu 倒數與同源 `data-link` 限制。
- 真實手機端：尚待匯入 Egern、擷取登入資料及次日 10:00 / 19:00 執行結果。`recu.me` 今天已領取，僅完成已領取頁面與公開腳本核對。

## 本機測試

```powershell
& 'E:\codex\CodexCLI\tools\node.exe' --test .\test\*.test.mjs
```
