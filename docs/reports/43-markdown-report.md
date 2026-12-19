# U2｜所有島共用的 Markdown 顯示

2026-12-19 · `E:\ClaudeProjects\coopland-chat`

**五個顯示位置已改用同一個元件。** 任務總結保留表頭、資料列和對齊方式，不再把表格壓成清單。寬表格與長程式碼可以各自在框內左右捲動。完整單元測試 800/800、八語檢查與建置通過。桌面版實際寫入剪貼簿尚未驗證。

## 顯示位置與證據

| 位置 | 變更 | 程式位置（本次交付） |
| --- | --- | --- |
| 單串對話 | 使用者及助手訊息、兩種計畫卡共用 `MessageText`，直接引用具備記憶化的 `Markdown`。 | `src/renderer/main.tsx` 第 47、72、828、1758、1822 行 |
| 接力 | 先前訊息、計畫、摺疊的接手說明都能顯示表格。 | `src/renderer/relay-view.tsx` 第 70、81、135 行 |
| 收件匣 | 批准卡的計畫正文改用共用元件。浮窗獨立渲染時也使用設定中的語言，指令及摘要不改。 | `src/renderer/inbox.tsx` 第 59–67 行 |
| 任務總結 | 將原始回覆交給元件；保留預覽高度上限，改成可捲動，移除會蓋住末列及捲軸的漸層。分工的一行回覆仍用 `plainLine`。 | `src/renderer/task-page.tsx` 第 1121、1482–1486 行；`src/renderer/markdown.css` 的 `.markdown.summary-preview` |
| 群聊 | 只替換使用者與成員的訊息正文。原本的 @ 是點成員插入文字，原訊息沒有額外的提及標籤。保留插入、分派、通知、頭像、用量、釘選及分享原文。 | `src/renderer/group-chat.tsx` 的 `mention`、`group-member`、`group-bubble`（第 626 行）；`src/shared/group-chat.ts` 的 `mentions` 未改 |

## 決定與理由

- **同一套顯示與安全規則。** `src/renderer/markdown.tsx` 使用已安裝的 `remark-gfm`、`rehype-highlight` 和 `react-markdown`。保留 `skipHtml`，圖片不渲染，連結（含自動連結及註腳連結）只留文字。待辦勾選框維持停用，不會修改任務。原始訊息、存檔、依賴和權限設定都沒改。
- **上色只看明示的語言。** 18 套語法只註冊一次，不因每次串流增量重建。涵蓋計劃列出的 19 個標籤（含 ts、tsx 共用 TypeScript，html 使用 XML 的別名）。未知語言保留標籤和原文，不猜測。沒有語言時顯示「純文字」。
- **複製只取程式碼。** 從區塊的 `textContent` 取文字，只移除渲染器補的一個換行，不含標籤、按鈕或上色標記。因 `src/main/index.ts` 第 130–131 行拒絕權限請求，按下按鈕時使用原生 copy 事件，平台不支援此指令時使用 Clipboard API。成功、失敗都有短暫回饋。不新增 IPC。按鈕、回饋、純文字、註腳共五個鍵，已補齊 `src/shared/i18n/` 八份語系檔。
- **樣式限於 `.markdown`。** 標題六級、巢狀清單、待辦、引用、分隔線、刪除線、行內程式碼、表格和程式碼區塊都在 `src/renderer/markdown.css`。由主入口在既有樣式後載入；色彩依主題變數調整。計劃所列的舊氣泡規則實際在 `style.css` 第 349–359 行，未改該檔或 `chat.css`。
- **移除畫面呼叫，保留舊匯出。** `src/shared/worktime.ts` 第 80 行原註解已更正，`flatTables` 標記為棄用。唯一仍需這個函式的是範圍外的 `test/unit/worktime.test.ts` 第 70 行；未更動原測試。新測試直接渲染 `TaskPage`，確認總結有表格而非清單。

## 驗證

專案根目錄，Node 24.23.0。啟動環境未帶入四個快取設定，僅在執行指令的程序內指向專案的 `.npm/`、`.cache/`。測試使用專案的 `scripts/run.cjs` 隔離資料與假供應者。

| 指令 | 實測結果 |
| --- | --- |
| `npm.cmd test -- test/unit/markdown.test.ts test/unit/worktime.test.ts test/unit/relay-chain.test.ts` | 3 檔 38/38 通過。新增 `test/unit/markdown.test.ts` 共 28 項伺服器端渲染測試，含表頭與儲存格對齊、待辦、上色類別、安全設定、逐字截斷至未關閉的程式碼區塊、總結整合。 |
| `npm.cmd test` | 83 檔 800/800 通過，385.67 秒。 |
| `npm.cmd run l10n` | 2/2 通過，八語零錯誤。 |
| `npm.cmd run build` | 結束碼 0，型別檢查、主程序、預載與渲染端建置通過。 |
| `node_modules\.bin\prettier.cmd --check src/renderer/markdown.tsx src/renderer/markdown.css test/unit/markdown.test.ts` | 三個新增檔案均通過。 |

### 離線元件檢查

建置後，以本機既有的 Chrome 151 無頭執行，只載入共用元件、合成內容和建置後的主樣式表，不載入桌面 App。可在專案根目錄用以下 PowerShell 指令重現（暫存清理前）：

```powershell
$env:TEMP = $env:TMP = $env:TMPDIR = (Resolve-Path .cache/u2).Path
node .cache/u2/check.cjs
```

- 結果 `PASS`。300 px 寬度下，助手氣泡、使用者氣泡、任務總結、群聊、接力、計畫卡、收件匣共七種容器的 Markdown 根節點橫向溢出都為 0 px。14 個表格及程式碼捲動區均可向右捲動 50 px，總結可向下捲動 80 px。半截表格及未關閉程式碼的頁面寬度仍為 300 px。
- 模擬 copy 事件及 Clipboard API，驗證複製值保留縮排、特殊字元、尾端空白與刻意留的空行，成功、失敗與按鈕重設通過。未讀寫系統剪貼簿。
- 依程式碼範例中實際出現的上色文字與底色計算，最低對比為淺色 5.95:1、深色 7.66:1、島嶼淺色 4.59:1、島嶼深色 6.27:1。只涵蓋樣本，不是全介面無障礙認證。
- 截圖：`.cache/u2/light-light.png`、`.cache/u2/dark-dark.png`、`.cache/u2/island-light.png`、`.cache/u2/island-dark.png`、`.cache/u2/narrow-summary.png`。本次暫存含檢查腳本、截圖及編譯快取，集中在 `.cache/u2/`，留給總監清理。

## 本次使用測試觀察

| 重要性 | 觀察與處理 |
| --- | --- |
| 高 · 已修正 | 把總結表格轉成清單會丟失表頭與空欄位。例如同列的「優先級」和「測試數」只剩兩個值，讀者得自行猜欄名。現在保留表頭和每欄對齊，並用實際任務頁渲染測試防止復發。 |
| 中 · 已修正 | 第一版把長行內程式碼的內距複製到每一行，300 px 下群聊多出 2 px、接力多出 3 px。移除重複內距後，兩處都降為 0 px。 |
| 中 · 待桌面驗收 | 真實剪貼簿與視窗焦點受桌面環境影響。發布前建議用假供應者在桌面版點一次「複製程式碼」，貼入空白編輯器，確認只有原始程式碼且縮排完整。 |

**未驗證：** 依規定未啟動 Electron、未執行 E2E、未呼叫真實模型。群聊實際點選成員、桌面浮窗焦點及長時間真實串流效能不在上述離線元件檢查的驗證範圍。
