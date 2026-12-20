# V1｜看板請求與島嶼介面修正

**兩項必修已通過離線複查，可交 V4 複驗。** 選中對話的次要文字已達 4.5:1。看板把等待狀態放到卡片右上角，讀完請求後才看到操作按鈕。七項可改進一併處理，I5 未調色。

## 必修｜前後對照

### M2　島嶼主題：選中對話仍能讀清楚

| 系統外觀 | 修改前 | 修改後 | 不變的底色 |
|---|---|---|---|
| 淺色 | ![淺色修改前](../../.cache/v1/before-thread-light.png)<br>#5d7065 · 4.25:1 | ![淺色修改後](../../.cache/v1/after-thread-light.png)<br>#576a5f · **4.64:1** | #dceade |
| 深色 | ![深色修改前](../../.cache/v1/before-thread-dark.png)<br>#a3b9aa · 4.41:1 | ![深色修改後](../../.cache/v1/after-thread-dark.png)<br>#a9beb0 · **4.68:1** | #304e3d |

**決定：採 48 的方案一。** 只改 `src/renderer/style.css:7,47` 的兩個島嶼 `--muted` 值，不改選中底、黑白主題、完成色或停住色。這讓選中列與懸停選項摘要都保留次要文字的層級，不必逐處改成正文色。新增 `test/unit/island-contrast.test.ts:14`，直接讀兩組 CSS 色值，以線性化 sRGB 相對亮度計算，未四捨五入就比對門檻。

### M3＋I2　看板 C 卡：狀態不是操作

| 主題 | 修改前：兩塊實心矩形緊貼 | 修改後：右上看狀態，下方做決定 |
|---|---|---|
| 淺色 | ![淺色舊卡](../../.cache/v1/before-light.png) | ![淺色新卡](../../.cache/v1/after-light.png) |
| 深色 | ![深色舊卡](../../.cache/v1/before-dark.png) | ![深色新卡](../../.cache/v1/after-dark.png) |

**決定：採 48 的 I2 與 M3 合併方案。** `src/renderer/task-page.tsx:1292–1298,1340–1362` 沿用本次嘗試的未結批准與提問，右上優先顯示「! 需要你」或[「? 需要你」](../../.cache/v1/question.png)。進行中的卡若監看狀態已是等待，也保留警示。請求列不重複放標籤，沒有改動請求操作、分工狀態碼或排序。

兩種主題右上均由「進行中」改為「需要你」。請求行的等待標籤 **1 → 0**；等待標籤下緣到「允許」上緣 **2 → 78.78 CSS px**（1440 × 900 範例）。標籤仍是 60 × 18，按鈕仍是 38 × 27，等待底色前後相同，符合 D2 最深一階。[原始量測：前](../../.cache/v1/before.json)／[後](../../.cache/v1/after.json)

## 可改進｜使用者看得到的差異與決定

以下路徑以 `src/renderer/` 為根。

| 項目 | 改動與位置 | 驗證 |
|---|---|---|
| I1 頂列 | `main.tsx:1376–1379,2185,2262,2280–2291`、`style.css:586–590`。沿用側欄 Count 和額度門檻，依規格 4.4 將 95% 本身算入，只看有效視窗。 | [0 件、94%](../../.cache/v1/tools-empty.png) 不顯示數字或警示，已停用的 99% 不計；[一般通知、95%](../../.cache/v1/tools-notice.png) 為淡色數字；[待批准、97%](../../.cache/v1/tools-normal.png) 為深色數字。點擊可到收件匣。 |
| I3 自訂提示 | `status-badge.css:267–282`。試過 30% 外框，與實心提示相疊時仍不夠清楚，改用卡片底、正文色及 1px 分隔線色外框，不使用等待色。 | [懸停「選項」後的實際重疊](../../.cache/v1/tip-overlap.png) |
| I4 關掉 | `status-badge.css:190–197`。最後一個子元素若是按鈕，不套用撐滿空間的規則。 | [按鈕 40px、提示列 222px](../../.cache/v1/allow.png)，flex-grow 為 0。 |
| I6 分工切換 | `chat.css:1061–1086`。圓點跟代號並排，留 4px；選中時反轉圓點與驚嘆號，不再靠外圈隔開。 | [淺](../../.cache/v1/crops/turbo-light-0.png) 16.86、[深](../../.cache/v1/crops/turbo-dark-0.png) 15.86、[島淺](../../.cache/v1/crops/turbo-island-0.png) 6.62、[島深](../../.cache/v1/crops/turbo-island-dark-0.png) 8.94，均高於 3:1。 |
| I7「+n」清單 | `main.tsx:44,2186–2190`、`islands/long-cards.tsx:10–31,52–56,103–151`、`islands/islands.css:181–213`。由頁面提供目前狀態，展開時才查對話標題。範例十張卡來自同一串，故第二行另加本機完成時分；沿用事件序號，不改確認鍵或島上的摘要。 | [德文範例](../../.cache/v1/list-de.png)；[短視窗長標題](../../.cache/v1/long-list.png) 實測 1044px 截至 222px，完整標題保留在 title。八語各 10 張都有標題、10 筆內容可區分；Escape 回到觸發鈕，點卡可開串。 |
| I8 房間 | `main.tsx:2201`、`islands/RoomPage.tsx:21,38,90,268–277`。並排時用右側同島對話的監看結果，單獨房間用角色所代表的對話，沒有對話才用姿勢。保留原本的 3 秒慶祝動畫。 | [完成](../../.cache/v1/room-paired.png)、[批准](../../.cache/v1/room-approval.png)、[進行中](../../.cache/v1/room-running.png)、[失敗](../../.cache/v1/room-failed.png) 的兩側文字與色階一致。完成案例同島另有一串待批准。 |

## 驗證與重現

從專案根目錄執行，所有預覽使用本機無頭 Edge 與假資料。U6、U7 腳本複製到 `.cache/v1/` 後才修改；設定頁比照 48 補空回應。沒有新增翻譯鍵，沿用既有八語文字。

| 指令 | 結果 |
|---|---|
| `npm test` | 87 個檔案、827 項全通過（含新增對比測試），424 秒。執行期間微調頂列間距、提示底色、請求圖示取序與清單排版；最終版另以建置、離線量測及互動複查。 [紀錄](../../.cache/v1/test.log) |
| `npm run build` | 型別檢查與建置通過，結束碼 0。[紀錄](../../.cache/v1/build-final.log) |
| `npm run l10n` | 2 項通過、0 錯誤。[紀錄](../../.cache/v1/l10n-final.log) |
| `node .cache/v1/prepare.cjs` → `node .cache/v1/compare.cjs after` | 建置離線預覽，量選中列實際文字與底色、C 卡標籤及按鈕位置。修改前在原始版本執行同一腳本的 before 參數；請保留原始資料，不要在新版覆寫 before。 |
| `node .cache/v1/run.cjs` → `node .cache/v1/analyze.cjs` → `node .cache/v1/extra.cjs` → `node .cache/v1/results.cjs` | 18 畫面 × 4 外觀，5,960 段文字，排除停用控制項後低對比文字 0、低於 3:1 的受測圖形 0、頁面錯誤 0。另補拍 3 張看板，低對比文字 0。[量測](../../.cache/v1/audit.json)／[補拍](../../.cache/v1/extra.json) |
| `node .cache/v1/interactions.cjs`、`node .cache/v1/locales.cjs` | [互動斷言](../../.cache/v1/interactions.log)與[八語清單](../../.cache/v1/locales.log)均通過。 |

**未驗證**：未啟動 Electron、未跑 E2E、未連真實供應者或使用真實資料。對比採計算樣式及祖先底色，不是逐像素量測；未重跑 U7 的全元件懸停比對及黃色像素掃描。八語檢查限於清單與頂列寬度，非全介面。完成時分不是跨日唯一識別碼；排序及點擊仍依原事件與對話。

**暫存**：`.cache/v1/` 含預覽、腳本、截圖、量測、記錄及隔離瀏覽器設定，V4 取證後再由總監清理。測試與建置另有專案既定的 `.cache/test/`、`.cache/vite/`、`out/`。

