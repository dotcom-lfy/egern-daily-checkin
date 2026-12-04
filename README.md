# Egern 每日簽到模組

這份原始碼屬於 `dotcom-lfy`：<https://github.com/dotcom-lfy/egern-daily-checkin>。倉庫目前暫時公開，方便 iPhone 的 Egern 讀取；確認本機安裝可用後，會由原 AGY CLI 會話改回私人。模組與腳本檔本身不含 Cookie、密碼或 Cloudflare 驗證值；登入資料只由 iPhone 上的 Egern 在正常瀏覽時保存至 `ctx.storage`。

| 模組 | 時間（iPhone 本地 UTC+8） | 動作 |
|---|---|---|
| `module.yaml` + `nodeseek.js` | 每天 10:00 | 固定 5 雞腿，僅使用 `random=false` |
| `recu.module.yaml` + `recu.js` | 每天 19:00 | 先讀免費領取頁；有可領區塊時才使用頁面當次給出的 `data-link` 領取 |

## iPhone 先從遠端讀取

Egern「工具 → 模組 → ＋」把「檔案位置」選為遠端／URL，分別加入以下兩個**模組入口**。入口內的 `script_url` 指向同一倉庫的 JS 原始檔，無須單獨在 Egern 新增遠端腳本。這是為了先確認手機能讀取 YAML 和 JS：

- NodeSeek：`https://raw.githubusercontent.com/dotcom-lfy/egern-daily-checkin/main/module-remote.yaml`
- Recu：`https://raw.githubusercontent.com/dotcom-lfy/egern-daily-checkin/main/recu-remote.module.yaml`

手機畫面已有舊版 `NodeSeek` 模組。新 NodeSeek 匯入時先關閉「已啟用」；核對新模組成功讀取後，先關閉舊版，再啟用新版，以免同一天提交兩次簽到。Recu 匯入後可啟用。確認遠端成功時，請分別核對模組有兩個腳本項目，且 Egern 沒有 YAML/JS 下載錯誤。遠端讀取成功與排程真正執行是兩項不同驗證。

**改回私人前須完成下一節的本機安裝與切換。** Egern 官方文件說遠端模組及腳本會定期更新；改回私人後，無認證的 Raw 網址將失去後續讀取能力，單次下載成功不足以保證未來每日排程繼續運作。

## iPhone 本機安裝（改回私人前）

> 把 ZIP 解壓到 iPhone 的「檔案（Files）」App **不等於**存入 Egern 的本機檔案區。使用能複製純文字的檔案編輯器開啟 `.js`／`.yaml`，或在倉庫仍公開時從 GitHub 複製原始檔全文；再於 Egern 建立同名本機檔，透過「編輯檔案」貼入內容並保存。只使用 `module.yaml`、`nodeseek.js`、`recu.module.yaml`、`recu.js` 四個本機版檔案；帶 `-remote` 的兩個入口只供暫時遠端驗證。

1. **先裝本機腳本**：在 Egern 進入「工具 → 腳本 → `+`」，「檔案位置」選「本機」，分別建立兩個腳本：
   - 「檔案名稱」填 `nodeseek.js` → 點「編輯檔案」貼入 `nodeseek.js` 全文 → 保存。
   - 「檔案名稱」填 `recu.js` → 點「編輯檔案」貼入 `recu.js` 全文 → 保存。
   - 本機「檔案名稱」必須與 YAML 裡的 `script_url`（`nodeseek.js`、`recu.js`）完全一致。
2. **再裝本機模組**：在 Egern 進入「工具 → 模組 → `+`（新增模組）」，「檔案位置」選「本機」：
   - NodeSeek：「檔案名稱」填 `module.yaml` → 點「編輯檔案」貼入 `module.yaml` 全文 → **關閉「已啟用」** → 保存。需要切換時，先關閉目前啟用的 NodeSeek 模組，再啟用本機版；保留舊模組設定供回退。
   - Recu：「檔案名稱」填 `recu.module.yaml` → 點「編輯檔案」貼入 `recu.module.yaml` 全文 → **先關閉「已啟用」** → 保存。確認本機 `recu.js` 已建立後，先關閉遠端 Recu，再啟用本機版。
3. **確認 VPN 與 MITM 憑證**：Egern 必須啟動；兩個模組都要讀取自己的 HTTPS 請求標頭，請依 Egern 的「工具 → 憑證」流程安裝並信任其 MITM 憑證。只有 `www.nodeseek.com` 和 `recu.me` 被這兩份模組列入 MITM。
4. **在同台 iPhone 正常瀏覽捕捉標頭**：在**同一台 iPhone** 的瀏覽器正常登入 NodeSeek，打開個人頁並確認收到「已捕捉登入標頭」通知；再正常登入 recu.me，打開「Top Up Balance / 每日 2 枚」頁並確認收到「已保存登入資料」通知。無需在聊天或 GitHub 中貼 Cookie，日後正常瀏覽同一頁面會自動刷新已保存的標頭。
5. **次日驗證排程**：下一次可領日分別查看 10:00 與 19:00 的 Egern 通知及網站簽到/領取狀態。2026-12-04 兩站已領取，當日不進行重複領取測試。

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
