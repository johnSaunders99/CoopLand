# N1｜規劃權限與交接摘要

2026-12-19 · 專案 `E:\ClaudeProjects\coopland-chat` · 1.4.0

**要減少逐項批准，可以在要求協調者規劃時明確指定哪些 ACP 分工開 Turbo。** 例如：「這一輪的 ACP 分工都用 Turbo（permission: full），其他島維持原權限。」核准草案前仍應檢查各分工的權限。這次修正的是規劃提示與驗證，沒有自動替使用者授權，也沒有把協調者的權限套給工作者。

| 優先級 | 問題 | 結果與影響 |
| --- | --- | --- |
| P1 | 規劃提示誤稱 ACP 只能選 ask | 已修正八語提示、島嶼清單和範例。草案解析、編輯與核准共用規則，不必等到送出才知道 ACP 不能唯讀。 |
| P1 | 接手者不知道可以改哪些檔案 | 分工接力送出時會附上原派工的寫入區、交付物與可辨識的回報路徑。編輯摘要或再次接力也保留。送出前的文字框仍不顯示附錄。 |
| P1 | 多份分工要逐一切換 Turbo | 本次只做設計。實際任務頁不在授權範圍；非 ACP 的 full 也不是 Turbo，不能直接整批提權。 |
| P2 | 舊規則會把成果導向停用目錄 | 已更新根目錄 `AGENTS.md`：依目前專案或派工 worktree 寫入，回報統一放在同一根目錄的 `docs/reports/`。 |

## 決定與實作

### 1. 清單列出能用的值，不靠協調者猜測

`src/shared/tasks.ts` 的 `planChoices` 同時供 `validate` 和 `src/main/task-engine.ts` 的 `planningIsland` 使用。原本只在主程序額外檢查的 ACP 權限限制，現在解析草案時就能指出。送出回合的 `store.validOptions` 沒有放寬。

| 島 | permission | effort（另可用空字串沿用預設） |
| --- | --- | --- |
| 一般 ACP | ask、full | low、medium、high、xhigh |
| DeepSeek Harness（ACP，preset=dsh） | ask、full | off、low、high、max |
| Codex、Claude | read、ask、full | low、medium、high、xhigh、max、minimal、none |

這是分工層接受的值；個別模型可能更少。規劃與修正草案時，會從 `Service.models` 讀取該島已知的模型 ID，顯示模型的 effort 限制。DeepSeek 的成對 ID 會保留為可直接複製的 JSON 字串，不用顯示名稱替代。沒有清單時提示省略 `model`，若有設定預設模型會另列。清單不是即時探測；過長會在完整項目之間截斷並標示，不額外啟動供應者。

八語目錄 `src/shared/i18n/{zh-TW,zh-CN,en,fr,de,es,ja,ko}.ts` 已同步修正 `prompt.plan`、ACP 島註記、錯誤訊息及交接提示。範例含 `"model":""`，示範把回報檔同時列入 `writeScope` 和 `deliverables`。兩者只能列專案內的相對路徑，交付物限檔案。

### 2. 路徑跟著實際送出的摘要走

草稿由 `src/main/relay.ts` 的 `relayDraft → summary` 產生。原本分工只帶目標、brief 與交付物狀態，沒有傳入 `writeScope`。該檔不在本次寫入清單，所以在可改的 `TaskEngine.launch` 接力分支呼叫新增的 `src/main/tasks-relay.ts`，於 `sendRelay` 前附加核准的路徑。這樣使用者即使重寫摘要，接手串的第一則訊息仍有原派工路徑，送達紀錄也依附加後的訊息計算。一般聊天接力不變。

- **資料邊界：** 分工沒有獨立的 `reportPath` 欄位。兩份路徑清單完整保留；另標出清單內 `docs/reports/` 下的檔案、常見的 `*-report.md` 等命名，以及 brief 中可辨識的 `docs/reports/` 引用。只在自由文字中以其他方式描述的路徑無法保證辨識。引用不會新增寫入權或交付物，沒有路徑資料就不加空附錄。
- **預覽限制：** 八語欄位標籤已註明自動附加。若要讓編輯前後看見同一份附錄，下一步可在取得 `src/main/relay.ts` 的修改權後，讓 `relayDraft` 也呼叫同一個函式。已帶相同附錄的摘要不會重複附加。

### 3. 任務層權限：先做「本輪套用」，不預設整個任務都放行

這份專案實際使用 `src/renderer/task-page.tsx`，不是授權清單中的 `src/renderer/tasks/`。目前任務設定只管協調者，分工權限則跟著各列草案。加入永久預設還要處理新舊輪次、手動例外和切島，不能只改 `fresh()` 或送出時偷偷覆蓋。

**建議第一版：** 草案上方提供「本輪 ACP 分工：維持原設定／逐項詢問／Turbo」。預設不改，只套用勾選且未開始的 ACP 分工。選 Turbo 時先顯示影響數量及「自動批准檔案修改和指令」，確認後更新草案，仍可逐列改回。沿用既有儲存與核准，不追溯已開始分工，不更動協調者、非 ACP 島或後續接力。下一輪回到維持原設定。

**驗收重點：** 混合島只改符合條件的列；取消不變；單列例外在儲存、重開及核准後保留；切換供應者不可把 Turbo 轉成非 ACP 完全存取。若要跨輪記住偏好，再加入任務設定與明確的逐列覆寫規則。

### 4. 常駐規則

`AGENTS.md` 開頭及第 1、2、4、14 條已對齊現況：執行者不限代理，舊目錄禁止寫入，歷史 brief 唯讀，回報歸入專案；E2E 留到大版本發布前由總監在沙盒外執行。其他規則維持原意。

## 驗證

在上述專案根目錄，使用 Node 24.23.0、專案已安裝的相依套件與假供應者。

| 指令 | 結果 |
| --- | --- |
| `npm run l10n` | 2/2 通過，八語零錯誤。 |
| `npm test -- test/unit/task-planner-prompt.test.ts test/unit/task-handoff.test.ts test/unit/planning-approvals.test.ts` | 19/19 通過。兩份新測試各 9 項；最終版本亦包含在下列完整測試中。 |
| `npm test` | 最後一次 **76 個測試檔、722/722 通過**（410.92 秒）。第一次 713/714，失敗點為 `test/unit/group-members.test.ts:259`；測試期間群聊檔案有變動。單跑該案例及重跑全套皆通過，未修改群聊程式或測試。 |
| `npm run build` | 結束碼 0；TypeScript 檢查及主程序、preload、renderer 建置通過。已在 `out/main/index.js` 確認規劃與接力函式和呼叫點。 |
| `Get-Content -Encoding utf8 AGENTS.md` | 核對開頭、第 1、2、4、14 條及舊目錄禁寫規則。 |

- 規劃測試攔截實際送出的提示，比對 3 類島 × 3 種權限 × 9 種 effort（含預設）共 81 組，並檢查超長模型 ID、絕對路徑、越界、萬用字元與把目錄當交付物等拒絕情境。
- 交接測試從核准、派工、失敗到跨島接力兩次，第二次改寫摘要，核對目的串的訊息、送達紀錄字數與原派工資料。另測八語回報引用、越界路徑、重複附加及無路徑情形。
- 測試暫存沿用 `.cache/test/`、`.cache/vite/`，新案例使用 `task-planner-*`、`task-handoff-*` 前綴，未另建任務暫存目錄。
- **未驗證：** 未啟動 Electron、未跑 E2E、未呼叫真實模型。測試能證明送出的內容與驗證規則，不能保證每個模型都照提示規劃，也沒有量測真人批准次數的降幅。

## 本次使用測試觀察

1. **P1｜規劃能選 Turbo，換島接手卻可能又要逐項批准。** 靜態檢視發現 `src/main/relay.ts:242` 將 ACP 接手預設為 ask，`src/renderer/quota.tsx:242,270` 切到 ACP 也設 ask 並隱藏權限選單。建議保留安全預設，但在接力確認畫面提供明確的 ask／Turbo 選擇。這兩個檔案未改動。
2. **P1｜把交付條件與摘要分開保存很重要。** 第二次接力測試把整段摘要改成一句話，接手者仍取得兩個路徑清單和回報檔名。建議接受派工前就把回報檔列入兩份清單，避免靠解析自然語言猜測。
3. **P2｜派工清單與實際檔名有落差。** 本次列出的 `src/main/tasks-relay.ts` 原本不存在，實際草稿入口是 `src/main/relay.ts`，任務頁也不在列出的子目錄。建議規劃時先核對現有入口，將「新增檔案」與「既有呼叫端」分列，避免只能完成送達端而無法同步預覽。
