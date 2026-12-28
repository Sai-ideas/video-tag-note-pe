# VideoTagNote-PE

個人影片庫、站內播放與時間筆記。Chrome 側欄可從支援的原站播放器擷取時間，資料保存在 D1。

## 主站

上方貼網址可把影片收錄到目前的個人資料庫。先選資料夾可直接歸類。影片頁可編輯標題、說明、資料夾與標籤，也可在站內新增時間標記。時間可用秒數或 `mm:ss` / `hh:mm:ss`，設定結束時間後可加入片段清單。

資料庫內支援標籤交集、關鍵字搜尋、最愛、按讚與倒讚。全站搜尋可以跨個人資料庫查找。封存區可還原或永久刪除影片、標記及清單。偏好設定可切換外觀、時間片段循環與清單自動播放。第三方平台禁止嵌入時，影片頁仍可以連到原平台。

舊版側欄的標記會在升級時對應到個人庫的影片。新版主站和先前安裝的側欄共用同一個 D1 資料庫。

## 社群影片連結

上方收錄欄可貼 Facebook 影片、Watch、Reels、貼文、Threads／Facebook 分享連結，以及 X／Twitter 或 Threads 的貼文連結。收錄時會嘗試解析短網址和填入平台公開提供的縮圖與說明。舊項目可按「更新影片資訊」，自己寫的說明會保留。播放頁下方可直接編輯分類標籤及說明。

進入影片詳情後可載入公開內容的嵌入，或開啟原貼文。平台若限制嵌入，仍可觀看已取得的縮圖、閱讀說明及手動記錄時間。功能維持免費。

YouTube 和 Vimeo 支援站內讀秒及標記跳轉。Facebook、X 和 Threads 可手動記錄時間，或在 Chrome 側欄展開「啟用社群影片讀秒」，授予所需平台權限後，在原貼文播放影片。側欄可擷取 IN／OUT 並跳到指定時間。頁面若有多個無法區分的播放器，請打開單一原貼文，將影片捲到畫面中再試。

## 原版個人功能

| 原版區域 | VideoTagNote-PE |
| --- | --- |
| 收錄及播放 | YouTube / Vimeo 收錄、資料庫內去重、嵌入播放器、起訖時間標記、原站連結、時間點連結 |
| 分類 | 多層資料夾、影片加入多個資料夾、影片與標記的分類標籤、分類交集搜尋 |
| 私人整理 | 跨庫搜尋、最愛及評價、個人庫間複製及合併、播放清單與片段清單複製及排序 |
| 封存與紀錄 | 資料庫、影片、資料夾、標籤、標記、清單的封存與還原，以及新版變更紀錄的版本還原 |
| 偏好 | 啟動資料庫、外觀、片段循環與清單播放設定同步至 D1 |
| Chrome 側欄 | 收錄狀態、目的地、資料夾、標籤與筆記，快捷鍵可標示 IN／OUT |

個人資料庫由 Cloudflare Access 的單一信箱管理。公開庫與成員管理屬於原版的多人功能。

## 本機驗證

需要 Node.js 24 以上。從專案根目錄執行 npm 指令。

```powershell
npm ci
npm run check
npm test
npm run db:local
```

到 `chrome://extensions` 開啟開發人員模式，載入本專案的 `extension/`。用固定的擴充功能來源啟動本機 Worker。

```powershell
npm run dev -- --var EXTENSION_ORIGIN:chrome-extension://hnlpplibfabdececcpjffilcepppnchj
```

本機入口只供 loopback 測試，使用獨立的本機 D1。正式設定使用 `src/index.ts`，每次請求都必須通過 Access 身分驗證。

1. 開啟 YouTube 觀看頁或 Vimeo 影片頁，播放至任一秒數。
2. 點擴充功能圖示開啟側欄。將站台網址設為 `http://127.0.0.1:8787`，按「連線」並授予站台權限。
3. 按「讀取目前時間」，確認側欄顯示播放位置。在筆記輸入文字，按「儲存標記」。
4. 開啟本機站台，確認標記的時間與筆記，並確認點選後能跳到原平台的時間點。

## Google 帳號登入

Cloudflare Access 可加入 Google 身分提供者。使用 Google Cloud Console 建立 Web application OAuth client，個人 Gmail 帳號選 External。Authorized JavaScript origin 填 `https://<team-name>.cloudflareaccess.com`，redirect URI 填 `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`。

在 Cloudflare Zero Trust 的 Identity providers 加入 Google 並填入 OAuth Client ID 和 Client Secret，再讓 VideoTagNote-PE 應用程式可選 Google 登入。Access 原則使用完整郵件地址 `owner@example.com`，並於無痕視窗驗證 Google 登入後能存取應用程式。Client Secret 只填入 Cloudflare 後台。

[Cloudflare 的 Google 登入設定](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/)

## GitHub 自動部署

在 Cloudflare Workers & Pages 開啟既有的 `video-tag-note-pe` Worker，從 Settings → Builds 連接 GitHub。選擇正式分支 `main` 並關閉預覽部署。

| 設定 | 值 |
| --- | --- |
| Root directory | `/` |
| Build command | `npm run check && npm test` |
| Deploy command | `npm run deploy:ci` |
| Build variable | `NODE_VERSION=24` |

部署指令會沿用現有正式版本的 `DB` 綁定，在建置環境產生暫存設定、保留既有 Worker secrets 並停用 Preview URLs。需要指定 D1 時，可以在 Cloudflare Builds 設定 `VIDEOTAGNOTE_D1_DATABASE_ID`。Access 的設定與執行時 secrets 由 Cloudflare 管理。資料庫 migration 有新增時，先查過並單獨套用至指定資料庫，再合併版本。

[Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)

## 新環境的 Cloudflare 免費方案部署

1. 使用 `npx wrangler login` 登入目標 Cloudflare 帳號，確定 Workers 與 Zero Trust 均使用 Free 方案。
2. 使用 `npx wrangler d1 create video-tag-note-pe` 建立 D1。複製 `wrangler.jsonc` 為 `wrangler.production.jsonc`，填入資料庫 ID。
3. 執行 `npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc`，再執行 `npx wrangler deploy --config wrangler.production.jsonc`。初次部署的正式與預覽網址保持停用。
4. 在 Workers & Pages 選取這個 Worker 的 Access 頁籤，啟用 All traffic。Allow 原則只包含你的完整電子郵件地址。Zero Trust 應用程式設定選一次性 PIN 登入，並記下應用程式的 AUD tag 與團隊網域。
5. 對正式設定執行下列四個指令，在 Wrangler 提示時輸入各值。團隊網域填 `你的團隊.cloudflareaccess.com`，擴充功能來源填 `chrome-extension://hnlpplibfabdececcpjffilcepppnchj`。這些部署值保存在 Cloudflare。

```powershell
npx wrangler secret put ACCESS_TEAM_DOMAIN --config wrangler.production.jsonc
npx wrangler secret put ACCESS_AUD --config wrangler.production.jsonc
npx wrangler secret put OWNER_EMAIL --config wrangler.production.jsonc
npx wrangler secret put EXTENSION_ORIGIN --config wrangler.production.jsonc
```

6. 在本機正式設定把 `workers_dev` 改為 `true`，保留 `preview_urls: false`，再部署一次。確認無痕視窗請求首頁和 `/api/markers` 皆到 Access 登入。使用另一個自有信箱測試未列入 Allow 規則的帳號無法進入。用允許的信箱登入，確認首頁與 API 可讀取。
7. 把側欄的站台網址改成正式 `workers.dev` 網址。在同一個 Chrome 設定檔開啟站台完成登入，再重新測試讀秒和儲存。驗證登入過期時可以重登、重試這筆標記。

參考 [Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)、[Access 一次性 PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)與 [D1 migration](https://developers.cloudflare.com/d1/reference/migrations/)。

## 專案維護

使用 GitHub Issue 記錄需求和驗收條件。開發分支跑過檢查與驗收後，以 PR 合併。Cloudflare 會在 `main` 推送後建置及部署。`_example/` 是本機參考資料，已由 Git 忽略。
