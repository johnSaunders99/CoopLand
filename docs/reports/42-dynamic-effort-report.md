# U1｜推理強度跟著模型清單走

2026-12-19 · CoopLand 1.4.0 · `E:\ClaudeProjects\coopland-chat`

**Astra 6.3 宣告 `persistent` 時，現在能從規劃一路派工到送出回合。** 同一座島上的其他模型不會跟著取得這個選項。測試以模擬清單和假供應者驗證，沒有查詢真實帳號的模型清單。

| 優先級 | 原本的問題 | 現在的結果 |
| --- | --- | --- |
| P1 | 選單能選，草案或送出卻判定無效 | 選單、規劃、核准和回合使用同一個模型的宣告。假 Codex 收到原始值 `persistent`。 |
| P1 | 換模型、接力或委派時可能沿用另一個模型的強度 | 明確指定不支援的值會被拒絕；未指定時只繼承目標模型能用的島嶼設定。接力失敗不先建立目的串。 |
| P2 | 新名稱缺標籤，舊設定讀取器不認得新值 | `persistent` 有八語標籤；未翻譯的新值顯示原名。舊設定檔仍可用既有欄位讀取。 |

### 一個可重現的例子

下列是 `test/unit/effort-dynamic.test.ts` 的測試資料，不是對真實型號規格的推斷。第一列模型刻意不是預設，驗證不會直接拿第一列。

| 模型 | 規劃提示中的選項 | 指定 persistent |
| --- | --- | --- |
| `fixture-small` | low、high | 拒絕 |
| `gpt-6.3-astra`（測試清單預設） | high、persistent、deep_v2-long | 接受 |
| `no-thinking` | 僅 `""` | 拒絕 |
| 沒有可用清單的原生島 | low、medium、high、xhigh、max、minimal、none | 拒絕 |

`deep_v2-long` 是刻意造出的新代碼。測試也在 Plan 模式收到了它，證明驗證和傳送不靠新增一條 Astra 特例。

## 決定和理由

1. **先檢查格式，再看宣告。** 非空代碼須符合 `^[a-z][a-z0-9_-]{0,23}$`，不修剪、不改大小寫。另排除物件原型鍵（例如 `constructor`），避免用它索引預算、等待時間時讀到函式。移除重複或不合法的宣告，保留供應者順序。空字串仍表示沿用預設。
2. **只查目的島的單一模型。** 指定模型優先，其次是島嶼設定的模型，再來是清單標示的預設。沒有對應資料時只走內建值，不把同島所有模型的選項合併。查得到模型但明列空陣列時，保留「只用預設」的語意。DeepSeek Harness 依轉接器優先選帳號路線；其舊快取若只在作用中的路線列出強度，空列沿用 off、low、high、max。其他 ACP 不允許 max，沒有清單時沿用 low、medium、high、xhigh。
3. **核准與送出都重查。** 草案遇到的支援清單錯誤可在清單更新後重新判斷；格式、權限及其他解析錯誤仍須處理。後續輪次保留已開始分工的原始紀錄，不因模型下架而卡住整輪編輯。重派或重送仍查當下清單。已由供應者自行啟動的背景回合只沿用原回合的選項記帳。
4. **保持舊版可讀。** 舊版會嚴格檢查 `settings.json` 的鍵和預設 effort。只有超出既有內建值的島嶼預設另存於資料根目錄的選用檔 `effort-defaults.json`，原設定欄位留 `""`。新版讀完模型快取後，核對島、供應者、預設類型、模型和宣告再套用；沒有有效宣告就不套用。變更其他偏好不會因舊選項剛下架而被擋住。未新增必填欄位，任務和回合仍記原始字串。兩個檔案各自原子寫入，不是跨檔交易；舊版不會使用新強度。
5. **用量不猜倍率。** `src/shared/history.ts` 的 `prediction` 沒有強度係數。它找同島、同一原始 effort 的已完成且有回報用量的回合，優先同類型，不足 3 筆再放寬類型；最多取最近 20 筆，仍不足 3 筆顯示歷史不足。測試中未命名的新等級有 110、210、310 tokens，預估中位數 210、最大值 310；另一等級僅 1 筆，不混用這些數字。

## 寫死清單與使用點盤查

計畫所指 `src/shared/types.ts:350` 原為五個常數，實際也用於既有預算和靜默時間欄位，故保留為設定鍵，沒有直接加入 `persistent`。選單原邏輯在 `model-fields.tsx` 約 63–70 行。八語的 `prompt.plan` 在本工作區先前已沒有逐字列出 low 到 max；實際篩選發生在 `planningIsland` 與共用選項。這次同步改清楚「有指定模型／用預設模型」各看哪一列。下表以函式為定位，避免改版後行號偏移。

| 環節 | 路徑與處理 |
| --- | --- |
| 清單探測、共用規則 | `src/main/model-probe.ts` 解析 Codex、Claude 宣告；`src/shared/agents.ts` 的 `effortName / modelEntry / modelEfforts / effortChoices / effectiveEffort` 統一格式、模型解析、ACP 限制、退回值與繼承。 |
| 規劃、修正、草案、核准 | `src/shared/tasks.ts` 的 `planChoices / validate / parsePlan / validationRows`，`src/main/task-engine.ts` 的 `planningIsland / event / command / nextPlan`，以及 `src/renderer/task-page.tsx` 共用清單。範例改用空值；手動新增分工仍優先 high，模型未提供時用預設。換島不再強制改成 high。 |
| 設定、開串、送出、續跑 | `src/main/store.ts` 的 `validIsland / validSettings / validOptions / saveSettings / restoreEfforts` 和 `src/main/service.ts` 的 `createThread / turnOptions / send / settings`。更換供應者環境不可沿用先前清單核准新值。 |
| 協定轉接 | `src/main/providers/codex.ts:725,761` 原本就直接傳 `collaborationMode.settings.reasoning_effort` 和 `turn/start.effort`，已核對假程序收到的參數，未改轉接器。`providers/claude.ts` 的 `--effort`、`providers/acp.ts` 的 `thought_level` 也直接使用選項。 |
| 接力、協作 | `src/main/relay.ts` 先查目的模型；`src/renderer/quota.tsx` 改用共用模型選單，仍可手填模型。`src/main/collaboration.ts` 的 `list_islands / start_worker`、批准提示與工作者開串按同一模型判定。`src/main/collab-mcp.ts` 的字串上限 32 只是傳輸限制，後續仍驗 24 字。 |
| 群聊 | `src/main/group-chat.ts` 取成員模型的宣告；ACP 切模型後如有新設定便用新設定。原 `none → minimal → low` 是省用量的自動偏好，不是合法值清單；沒有已知低強度就不指定，不擅自挑 persistent。 |
| 選單、派工卡、標籤 | `src/renderer/model-fields.tsx / main.tsx / task-page.tsx / quota.tsx / stats.tsx` 顯示翻譯或原名，選項的 value 保留代碼。舊值失效時會標示不可選。`src/shared/i18n/index.ts` 與同目錄八語檔提供標籤和規劃文字。範圍外的 `src/renderer/work.tsx` 子代理列直接顯示協定原名，未改。 |
| 統計、用量、提醒 | `src/shared/history.ts`、`src/shared/stats.ts` 按原值分組，後者另有 high 對 max 的專屬比較，不限制表格。`src/shared/quota.ts` 的 80% 額度提醒特別列出 xhigh、max，這不是預估係數；額度已封鎖的檢查適用所有強度。未變更提醒政策。 |
| 固定設定、ACP 協定邊界 | `src/shared/types.ts`、`src/shared/quota.ts`、`src/main/store.ts`、`src/renderer/settings.tsx` 保留五種設定鍵；未設定的新值預設沒有單回合上限，仍受明訂上限約束。`src/shared/watch.ts / pose.ts`、`src/main/monitor.ts` 的靜默時間沿用 high。Antigravity 的 `model-probe.ts` 型號尾碼及範圍外 `providers/acp.ts:192` 組合解析仍識別 low、medium、high、xhigh，未臆測其他型號尾碼是強度。 |

## 驗證

在專案根目錄、Node 24.23.0、既有依賴與假供應者執行。Windows 使用 `npm.cmd`。測試使用專案既有 `.cache/test/`、`.cache/vite/`；本次命令的暫存與 npm 快取在 **`.cache/u1/`**，留給總監清理。

| 指令 | 結果 |
| --- | --- |
| `npm test` | **82 個測試檔，772/772 通過**，400.52 秒。全套執行期間補了清單撤回後的預設值處理與協作提示；最終版本另跑下列針對性驗證。 |
| `npm test -- test/unit/effort-dynamic.test.ts test/unit/task-planner-prompt.test.ts test/unit/task-batch-access.test.ts test/unit/collaboration.test.ts test/unit/model-fields.test.ts test/unit/model-catalog.test.ts test/unit/quota-nav.test.ts test/unit/m1.test.ts test/unit/modes.test.ts test/unit/agent-catalog.test.ts test/unit/float.test.ts` | 最終 11 個測試檔 **160/160 通過**，含新增的 `effort-dynamic.test.ts` **9/9**。更新了 `task-planner-prompt.test.ts`；批次權限案例原樣通過。 |
| `npm run l10n` | **2/2 通過，八語零錯誤**。 |
| `npm run build` | 結束碼 0。TypeScript、主程序、preload、renderer 建置通過。產物 `out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html`。 |

**如何重現關鍵證據：** 單跑 `npm test -- test/unit/effort-dynamic.test.ts`。第一案替換 `model/list` 回應，注入協調者的 JSON，經真實草案解析、核准與派工，在假程序產生的 `fixture-codex-turns.jsonl` 斷言一般與 Plan 回合的原始參數。其餘案例涵蓋切換模型、清單撤回與恢復、格式界限、ACP、設定重開、接力、協作工作者、歷史預估，以及 React 靜態輸出的選項、派工卡與統計文字。測試案例資料按既有機制回收。

**未驗證：** 未啟動 Electron、未執行 E2E，沒有桌面截圖或實機點選結果；未呼叫真實模型，未驗證實際帳號是否提供 persistent、實際費用或推理時間。舊版相容性核對了磁碟欄位及驗證器，未用舊版執行檔開啟。

## 本次使用測試觀察

- **P1｜不能讓過期的錯誤一直擋住核准。** 測試先撤回清單，原草案核准被拒；重新取得宣告後，同一份草案可以核准。反過來，已開工的舊分工能留在下一輪，但重送時不能使用已撤回的強度。
- **P2｜新強度不是更高費用的證據。** 選單有新名稱時，預估仍可能顯示歷史不足。若日後要調整額度預警或新增獨立的靜默時間、預算欄位，應先收集同島的實際回合用量；本次沒有把 persistent 當成 max。
