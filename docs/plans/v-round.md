# V 輪：U7 驗收必修＋平行分工互相干擾

這份是唯讀的計劃。每個分工只做自己那一節，其他節是背景。

## 共通規則

1. 先讀 `AGENTS.md`，全部照做。特別注意第 10 條新增的那一點：自己寫的 PowerShell 函式不要跟內建別名同名。
2. 驗收依據：`docs/reports/48-ui-style-review-report.md`（U7 回報，下稱「48」）和 `docs/design/ui-style.md`（下稱「規格」）。行號以目前程式為準，48 寫的行號可能已經偏移，請先搜尋再改。
3. 只改自己那一節「可寫」列出的檔案。i18n 八個檔案多個分工都可能要改，只新增或修改自己的 key，不動別人的 key。
4. 完成前要跑過 `npm test`、`npm run build`；有改介面文字的，再跑 `npm run l10n`，零錯誤。不跑 E2E，不啟動 Electron。
5. 同一個工作區裡可能有其他分工在跑 `npm test`／`npm run build`。如果失敗的測試或型別錯誤落在別人的檔案，等一分鐘再跑一次；還是失敗，就在回報裡寫明是哪個檔案、是誰的範圍，不要去改。
6. 回報寫到 `docs/reports/`，檔名見各節。回報要列：改了什麼（檔案和行）、證據（指令和結果）、決定、未驗證、暫存資料夾。

## 相依

- V1、V2、V3 平行。
- V4 在 V1–V3 都完成後才開始。

---

## V1　介面必修 M2、M3 與可改進 I1–I4、I6–I8

**可寫**：`src/renderer/style.css`、`src/renderer/chat.css`、`src/renderer/tasks.css`、`src/renderer/status-badge.css`、`src/renderer/status-badge.tsx`、`src/renderer/task-page.tsx`、`src/renderer/main.tsx`、`src/renderer/islands/long-cards.tsx`、`src/renderer/islands/RoomPage.tsx`、`src/renderer/islands/islands.css`、`src/shared/pose.ts`、`src/shared/i18n/*.ts`、`test/unit/` 下新增的測試、`.cache/v1/`。
**回報**：`docs/reports/49-ui-must-fix-report.md`

要做：

- **M2**：島嶼主題（淺色和系統深色都要）`--muted` 字在 `--active` 底要達到 4.5:1。看 48 的建議，二選一，在回報說明選了哪一個、為什麼。只動這一組，不要整體改變島嶼主題的色調。
- **M3**：黑白主題的看板卡片上，「! 需要你」不能再看起來像主要按鈕「允許」。照 48 的建議修，而且要維持規格決定 D2：「等你處理」仍是最深的一階。順便做 **I2**：卡片有開著的請求時，右上狀態改用 `wait`，請求列只留文字和按鈕。
- **I1**：島嶼模式頂列改用 `Count`；沒有待處理的事時不顯示數字；額度超過 95% 時加 `.badge.wait.sm`。
- **I3**：自訂提示疊在實心小提示上時要分得開，用 48 建議的外框或改底色，不要用 `--tone-wait`。
- **I4**：「關掉」按鈕不能被撐成整列寬。
- **I6**：被選中的分工按鈕上，等待圓點要看得清楚。
- **I7**：島上「+n」清單的每一張卡要加上對話標題，標題太長就截斷；也可以再加完成時間。
- **I8**：房間的狀態標籤和對話標題的狀態要一致。
- **I5 不做**，留到下次調色。
- 對比度要有證據。可以照 48「怎麼做的」，用 `.cache/u7/` 的腳本（只讀，複製到 `.cache/v1/` 再改），或自己寫算式。M2、M3 要附修改前後的截圖或數值。

## V2　E2E 必修 M1

**可寫**：`test/e2e/allow-commands.spec.ts`、`test/e2e/cli-hints.spec.ts`、`test/e2e/modes.spec.ts`；如果需要共用的 helper，可新增 `test/e2e/tip.ts`；`.cache/v2/`。
**回報**：`docs/reports/50-e2e-tips-report.md`

要做：

- 三個 spec 裡檢查原生 `title` 的地方，改成：先懸停超過 400ms，或用 Tab 聚焦；再檢查 `role="tooltip"` 的文字，並確認觸發元素的 `aria-describedby` 指向這個提示。48 提到的 `.cache/u6/surfaces.cjs` 裡的 `checkTip` 可以參考。
- 搜一遍其他 `test/e2e/*.spec.ts`，看還有沒有地方檢查已經被自訂提示取代的 `title`，有的話一起改。`verify.spec.ts` 那幾處的 `title` 還在，不要改。
- 不能跑 E2E，所以要用 `npx tsc --noEmit -p` 或專案現有的型別檢查證明 spec 能編譯，並把每一個改到的選擇器，都對照 `src/renderer/` 的元素寫進回報（檔案：行）。
- 回報要寫清楚：哪些地方只核對了原始碼，要等總監在發版前跑 E2E 才算驗證。

## V3　平行分工不再互相干擾

**可寫**：`src/main/task-engine.ts`、`src/main/tasks-relay.ts`、`src/main/worktree.ts`、`src/shared/tasks.ts`、`src/renderer/task-page.tsx` 中跟「獨立工作區」有關的部分（V1 也會改這個檔案，只動你需要的函式，不要重排版面）、`src/shared/i18n/*.ts`（只限 `worktree.*`、`task.*` 下新增的 key）、`test/unit/` 下新增的測試、`.cache/v3/`。
**回報**：`docs/reports/51-parallel-isolation-report.md`

背景：上一輪 U1、U3、U4 平行在同一個工作區跑，U4 的 `npm test` 和 `npm run build` 因為別人改到一半而失敗，重跑才過。CoopLand 已經有 `isolate: true`（`src/shared/tasks.ts` 的 `Assignment.isolate`、`src/main/worktree.ts`），可以讓分工跑在自己的獨立工作區，但總監的規劃提示沒有提到這個欄位，所以規劃時沒有人用。

要做：

1. **規劃提示**：在給總監的規劃說明裡（搜 `planningIsland`、`assignments` 的 prompt 組字）加上 `isolate` 的說明，寫清楚什麼時候該用：多個會改程式並跑測試或建置的分工同時進行。也要寫清楚代價：要合併，而且合併時可能有衝突。
2. **草稿警告**：用 `src/shared/tasks.ts` 的 `warnings`，偵測「同一批可以同時開始的分工中，有兩個以上要改程式，而且都沒設 `isolate`」，出一條提醒。只提醒，不擋派工。判斷「要改程式」用 writeScope 是否包含 `src/` 或 `test/` 下的路徑，或其他不是 `docs/` 的路徑，在回報寫明你選的規則。依賴關係要算進去：有先後關係的分工不算同時。
3. **確認合併流程**：讀 `worktree.ts`，確認獨立工作區做完以後怎麼合併回專案資料夾，總監或使用者要按哪裡。如果沒有自動合併，在回報裡寫清楚現在的流程。這一點不要改合併邏輯，只寫進回報；確實有 bug 才修，並附測試。
4. 單元測試涵蓋第 1、2 點：提示裡有 `isolate`；有依賴、沒依賴、只改 docs、已設 isolate 這四種情況下，警告該出現或不該出現。
5. 不要把預設改成自動隔離。

## V4　複驗（V1–V3 都完成後）

**可寫**：`.cache/v4/`。
**回報**：`docs/reports/52-v-round-review-report.md`

要做：

- 照 48 的方法，重新截圖檢查 M2、M3、I1–I4、I6–I8：低對比的文字要是 0 筆，看板 C 卡不能再像兩顆按鈕。需要預覽頁時，照 U6 的方式在 `.cache/v4/` 重新建置一份，不要寫進 `.cache/u6`、`.cache/u7`。
- 逐行核對 V2 改過的 E2E 選擇器，確認元素真的存在。
- 檢查 V3 的警告：用三組假的分工 JSON，走一遍 `validate`／`warnings`，確認結果合理。
- 跑 `npm test`、`npm run build`、`npm run l10n`。
- 回報分成「必修」和「可改進」兩部分；如果都沒問題，就明寫「可以合併」。
