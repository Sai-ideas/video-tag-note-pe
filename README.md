# VideoTagNote-PE

個人影片庫、站內播放與時間筆記。Chrome 側欄可從支援的原站播放器擷取時間，資料保存在 D1。

## 主站

上方可貼影片、貼文或一般網頁網址，收錄到目前的個人資料庫。先選資料夾可直接歸類。影片頁可編輯標題、說明、資料夾與標籤，也可在站內新增時間標記。時間可用秒數或 `mm:ss` / `hh:mm:ss`，設定結束時間後可加入片段清單。

資料庫內支援標籤交集、關鍵字搜尋、最愛、按讚與倒讚。全站搜尋可以跨個人資料庫查找。封存區可還原或永久刪除影片、標記及清單。偏好設定可切換外觀、時間片段循環與清單自動播放。第三方平台禁止嵌入時，影片頁仍可以連到原平台。

舊版側欄的標記會在升級時對應到個人庫的影片。新版主站和先前安裝的側欄共用同一個 D1 資料庫。

## 支援的網址與預覽

| 類型 | 站內播放 | 讀秒與跳轉 | 首頁封面 |
| --- | --- | --- | --- |
| YouTube、Vimeo | 官方播放器，依影片的嵌入設定 | 站內讀秒、跳轉與片段播放 | 官方縮圖 |
| X | 進入詳細頁即載入公開貼文播放器，由使用者按播放 | 站內不提供時間標記。Chrome 側欄視原站播放器支援讀秒及跳轉 | 公開貼文縮圖。也可在詳細頁按「更新縮圖」 |
| Facebook | 公開影片及可解析的 Reel 分享連結直接載入影片播放器，可切換貼文嵌入 | 站內不提供時間標記。Chrome 側欄視原站播放器支援讀秒及跳轉 | 公開貼文縮圖，缺圖時顯示替代封面 |
| Threads | 透過「載入站內播放」開啟公開貼文嵌入 | 站內不提供時間標記。Chrome 側欄視原站播放器支援讀秒及跳轉 | 平台提供時顯示公開縮圖 |
| Bilibili | 官方外鏈播放器，支援 BV／av、繁簡中文路徑、可解析的 b23.tv 分享連結及分 P | 點標記重新載入指定起播時間。標記時間可手動填寫 | 公開影片頁提供時顯示縮圖 |
| Dailymotion | 網頁預覽卡，可開啟原站 | 網頁預覽卡無播放器控制 | 公開影片資料可取得時顯示縮圖 |
| HTTPS MP4 直連 | 支援 `video.twimg.com`、`upload.wikimedia.org`、`packaged-media.redd.it`，瀏覽器驗證可解碼後才收錄 | 原生播放器讀秒與跳轉。範圍取決於來源可提供的影片資料 | 優先使用原貼文預覽，缺圖時由瀏覽器嘗試顯示影片畫格 |
| Reddit 貼文及分享短連結 | 詳細頁顯示貼文預覽與原站連結 | 無時間標記面板 | 優先使用公開封面，缺圖時可指定 Reddit 圖片網址 |
| 一般 HTTPS 網頁 | 網頁預覽，可開啟原站 | 無時間標記面板 | 顯示可取得的公開站名、標題、描述與縮圖 |

Worker 只讀取公開 HTTPS 的有限預覽資料，遇到重新導向時重新驗證網址。一般網頁從 Open Graph、Twitter Card 或 HTML 取得預覽，非官方播放器的封面由 Worker 提供同站、有限大小的點陣圖片。可以更新舊項目的預覽，已編輯的說明會保留。來源限制存取、未提供圖片或載入失敗時顯示替代封面。社群播放器可能受貼文權限限制，詳細頁可切回連結預覽或開啟原站。

X 詳細頁的「更新縮圖」會透過 Cloudflare Browser Run 讀取官方播放器的公開靜態封面，手機瀏覽器也可操作。取圖失敗時保留原封面。「編輯影片」仍可手動指定 `https://pbs.twimg.com/…` 圖片網址或留空移除封面。本機 Wrangler 首次使用 Browser Run 時會準備 Chrome。

YouTube、Vimeo 與可讀秒的 MP4 可在新增及編輯時間標記時，分別將目前播放時間帶入開始和結束欄位。Bilibili 仍可手動填寫時間，並由起播時間重載播放。

MP4 可選填獨立的原貼文網址。播放由瀏覽器向來源載入，Worker 只查 HTTP 回應標頭。站內 MP4 載入時採用 `same-origin` 來源頁政策，跨站請求不附帶本站的 `Referer`。過期、重新導向、瀏覽器解碼錯誤或驗證逾時的直連會顯示錯誤並保留輸入，方便更換網址。

本機 Chrome 以自製無聲 MP4 驗證跨站請求未送出 Referer、影片可解碼與跳轉，並確認來源拒絕時驗證失敗。先前的本機驗收也驗證了收錄與標記重新載入。已確認 Bilibili 公開範例可取得封面，官方 iframe 端點有回應，分 P 和起播時間參數已由本機測試核對。Dailymotion 公開範例有標題和封面，說明視影片而定。已收錄的舊版 Bilibili 繁簡中文連結可用「更新影片資訊」補抓公開縮圖。地區限制與第三方平台影片的完整串流依來源而異。

[官方 Bilibili 外鏈播放器](https://player.bilibili.com/) · [Dailymotion Player ID 要求](https://developers.dailymotion.com/changelog/api-player-id-required-in-embed-urls)

## 原版個人功能

| 原版區域 | VideoTagNote-PE |
| --- | --- |
| 收錄及播放 | 影片及網頁收錄、資料庫內去重、嵌入播放器、起訖時間標記、原站連結、時間點連結 |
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
