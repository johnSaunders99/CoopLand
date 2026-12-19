# U3｜輸入框與多行文字框不再擠掉下方介面

**2026-12-19 · 高優先：送出、接力與核准操作會被裁掉。** 已調整五份 CSS，讓長文在框內捲動，按鈕列優先保留空間。以建置後的真實樣式測試，600、720、900 px 三種窗高的主測 **702 / 702** 通過。這是靜態版面結果，不是 Electron 驗收。

**建置通過。** 全套單元測試首跑 771 / 772；唯一失敗的模型預設值測試，相關來源更新後單檔重跑 9 / 9。未重跑整套，不能視為整套全綠。已補五個桌面 E2E 案例，依規定未執行。

## 做了什麼

### 最容易看出差別的畫面

同為 1024 × 600、14 px 字級、36 行中英混排。下緣是相對於視窗頂端的座標，四捨五入至 px；超過 600 表示超出畫面。資料在 `.cache/u3/before.json`、`.cache/u3/final.json`，截圖也在 `.cache/u3/`。

| 情境 | 修正前 → 修正後 | 截圖對照 |
| --- | --- | --- |
| 島嶼分割，展開選項 | 輸入框高 228 → 192；選項下緣 622 → 583 | [前](../../.cache/u3/before-island-open.png) · [後](../../.cache/u3/final-island-open.png) |
| 島嶼專注 | 房間隱藏後，輸入框和按鈕仍被第一列裁掉 → 送出列下緣 582，按鈕上下都能命中 | [前](../../.cache/u3/before-island-focus.png) · [後](../../.cache/u3/final-island-focus.png) |
| 任務切換列、Turbo、分工完成提示及選項同開 | 兩段提示重疊，送出列下緣 691 → 提示分列，送出列 497、選項 583 | [前](../../.cache/u3/before-island-stress.png) · [後](../../.cache/u3/final-island-stress.png) |
| 群聊初次提示與成員選單同開 | 送出列下緣 602 → 592；「知道了」與提示並排 | [前](../../.cache/u3/before-group-open.png) · [後](../../.cache/u3/final-group-open.png) |
| 接力摘要另附唯讀路徑與警告 | 取消、送出接力列下緣 661 → 554 | [前](../../.cache/u3/before-relay-paths.png) · [後](../../.cache/u3/final-relay-paths.png) |
| 六張分工草稿，正在編輯第一張的寫入路徑 | 儲存、核准列下緣 1581 → 600，按鈕留在列內 | [前](../../.cache/u3/before-scope.png) · [後](../../.cache/u3/final-scope.png) |

### 全 App 多行欄位盤點

掃描 `src` 的 TS、TSX、HTML，共 **15 處** `<textarea`，含 **2 處唯讀**；路徑欄位同一處產生兩個框，多種聊天共用一個輸入元件。未找到另用 `contentEditable` 或 `aria-multiline` 的編輯器。以下路徑相對於 `src/renderer/`，行號以回報時為準。

| 位置 | 欄位及共用範圍 | 靜態頁情境 |
| --- | --- | --- |
| `slash-input.tsx:122` ← `perf/drafts.tsx:45` ← `main.tsx` 的 `DraftInput` | 一般聊天、島嶼分割、兩種專注、任務協調者及分工對話 | `agent*`、`island*`，含任務切換、工作面板、展開選項、上下文提示 |
| `group-chat.tsx:709、813` | 群聊訊息；設定中的角色個性 | `group*`、`set-persona` |
| `quota.tsx:323、331` | 接力摘要、唯讀分工路徑 | `relay`、`relay-paths` |
| `task-page.tsx:96、426、434、574` | 建立任務的目標、分工說明、可寫路徑與交付物、繼續或退修的補充訊息 | `goal`、`brief`、`scope`、`deliver`、`revise` |
| `settings.tsx:396、490、589` | ACP 啟動參數、島嶼用途、額度恢復時的續做訊息 | `set-args`、`set-purpose`、`set-resume` |
| `checkpoints.tsx:453、457` | 唯讀預設排除清單、額外排除清單 | `set-checkpoint` |
| `chronicle.tsx:127` | 統計頁每日手記 | `journal` |

盤點指令：`Get-ChildItem src -Recurse -File -Include *.tsx,*.ts,*.html | Select-String -Pattern '<textarea|contentEditable|aria-multiline'`。計劃標示的是修改前位置；原 `style.css` 約 439–447 行的重複規則已移除，`chat.css` 的唯一聊天文字框規則現約 674 行，`modes.css` 的聊天欄仍在 72 行附近。平行工作期間部分 TSX 行號也有移動，請以元件名稱定位。

## 決定和理由

- **聊天先分配按鈕空間，再讓文字框長高。** 原本兩套規則不是同時生效：後載入的 `38vh` 蓋過了 `150px`，但整個窗高不代表聊天欄的可用高度。`style.css` 統一多行框寬度、斷行與內捲；`chat.css` 的 `.compose textarea` 保留隨內容長高、不可手拖，上限為 `min(32vh, 22rem)`。頁尾再依實際聊天欄高度收縮，保留對話區；送出、選項和兩段警示各有自己的位置。選項或切換清單太多時在各自區域捲動。
- **不是只把裁切改成捲動。** `modes.css` 在窄窗先留聊天空間，再決定房間高度；聊天欄改為必要時可捲。`chat.css` 在專注時同時重設列與欄，避免隱藏房間後聊天落入房間原來的矮列。
- **群聊與接力分開處理。** `group-chat.css` 固定保留送出列，一般訊息上限 `min(20vh, 9em)`，選成員或初次提示出現時縮到 `3.2em`。`style.css` 只對有多行框的接力表單調整對話框，摘要與唯讀路徑可縮短，模型等欄位過多時自行捲動。
- **表單保留垂直拖曳。** `style.css` 將一般表單上限設為 `min(24vh, 16rem)`；`tasks.css` 再縮短雙欄路徑框，限制超長路徑警告，並將草稿的儲存／核准列貼齊底部、預留焦點捲動空間。`chat.css` 讓設定的儲存列留在可捲動內容之外。現有 `settings.tsx` 已分好兩區，不必改動；手記沿用 `stats.css` 既有的 `14em` 上限。
- 未改文字、輸入事件、字數上限或存檔格式，沒有需要越界修改的元件。

## 測試指令與結果

| 指令 | 結果與證據 |
| --- | --- |
| `npm test` | 81 / 82 檔、771 / 772 案通過。`test/unit/effort-dynamic.test.ts:252` 更新設定時，`validIsland` 回報「島設定無效」。見 `.cache/u3/npm-test.log`。未修改該測試或主程序。 |
| `npm test -- test/unit/effort-dynamic.test.ts` | 首跑期間 `src/main/store.ts` 和該測試檔有更新；針對唯一失敗檔重跑 9 / 9 通過。見 `.cache/u3/effort-recheck.log`。 |
| `npm run build` | 結束碼 0；`tsc --noEmit` 含新增 E2E 型別檢查，主程序、預載與畫面建置成功。見 `.cache/u3/build-final.log`。 |
| `node node_modules/prettier/bin/prettier.cjs --check src/renderer/style.css src/renderer/chat.css src/renderer/modes.css src/renderer/group-chat.css src/renderer/tasks.css test/e2e/input-boxes.spec.ts` | 六檔通過。 |

### 靜態版面驗證

`.cache/u3/input.html` 模擬元件結構；`probe.cjs` 的 `bundle` 模式以此次建置的 `index-*.css`、`RoomPage-*.css` 產生 `bundle.html`，用本機 Edge 127.0.2651.98 離線量測。不是載入整個 App。從專案根目錄建置後執行下列指令，結果存為 `.cache/u3/<標籤>.json`：

```powershell
node .cache/u3/probe.cjs final bundle
node .cache/u3/probe.cjs final-large 18 bundle
node .cache/u3/probe.cjs final-extra extra bundle
node .cache/u3/probe.cjs final-extra-large extra 18 bundle
node .cache/u3/probe.cjs final-resize resize bundle
node .cache/u3/probe.cjs final-edges edges bundle
node .cache/u3/probe.cjs final-edges-large edges 18 bundle
```

| 標籤 | 測什麼 | 通過 / 量測 |
| --- | --- | ---: |
| `final` | 26 情境 × 寬 820、1024、1280 × 高 600、720、900 × 三種輸入，14 px | 702 / 702 |
| `final-large` | 同 26 情境，18 px，820 × 600、1280 × 600、1366 × 720 | 234 / 234 |
| `final-extra`、`final-extra-large` | 工作面板、任務提示、上下文建議及選項交叉組合 | 288 / 288 |
| `final-resize` | 可拖曳欄位指定 999 px 高，檢查上限是否仍有效 | 324 / 324 |
| `final-edges`、`final-edges-large` | 工作區側欄下群聊、警告回顯超長路徑、退修確認與取消、兩種唯讀附文 | 216 / 216 |

- 每個可編輯欄位分別放入 **36 行中英混排**、**連續 4,000 個 W**（遇較短的欄位上限即止）、**混排末尾仍在組字**。最後一種用 `Input.imeSetComposition`，確認已收到組字開始、尚未結束且框內有預編文字再量測。唯讀框只檢查唯讀、長文與捲動，不對它送輸入事件。
- 共 **1,764 筆量測，588 筆在組字中**，包含重複尺寸與壓力條件，不是 1,764 個獨立功能。檢查框與操作列相對位置、按鈕上下緣命中、橫向溢出，以及超高時能否在框內捲動。長設定頁與草稿會先將編輯欄位捲入視野，不靠點按按鈕把它帶回畫面。模擬拉高後有 9 筆島嶼用途能完整放下 300 字，無須捲動；其餘 1,755 筆均有內捲空間。

## 未驗證的部分

- 未啟動 Electron、未執行 E2E、未呼叫真實模型。`test/e2e/input-boxes.spec.ts` 已補聊天與接力、任務與協調者、群聊、設定、手記五案。請總監在沙盒外的大版本驗收時執行 `npm run e2e -- test/e2e/input-boxes.spec.ts`，確認實際元件、焦點、切換模式及組字時不誤送。
- 瀏覽器的組字預編狀態不代表作業系統候選字窗；指定高度也不是滑鼠實拖。原生輸入法候選窗、實拖手感、八種語言的完整排列未驗證。
- 暫存、量測程式、紀錄及前後截圖均留在 `.cache/u3/`，供總監檢視後清理。清理前請保留需要的截圖。

## 本次使用測試觀察

1. **高｜「畫面內」不等於「按得到」。** 島嶼專注模式修正前，送出列的理論下緣只有 344 px，看似在 600 px 的視窗中，卻被父層裁掉。這次除座標也檢查按鈕實際命中；日後改分割版面應保留這項檢查。
2. **中｜小窗要先保留繼續操作的入口。** 首次群聊即使能打字，仍要按「知道了」才能送出。大字級小窗下讓成員與說明清單各自捲動，比讓使用者在提示末端找按鈕更直接。可看 [820 × 600、18 px 群聊](../../.cache/u3/final-large-group-open.png)。
3. **中｜長任務容易讓人來回找核准列。** 六張草稿時，即使每個框只有 54 px 高，編輯第一張也看不到頁尾。這是整頁操作列的位置問題，單靠再縮小文字框無法解決。

