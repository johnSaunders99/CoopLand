# 32 · A1 群聊｜新群組從空名單開始，舊群組照常使用

2026-12-19 · 派工目錄 `E:\ClaudeProjects\coopland-chat`

**已移除兩條會自動加入成員的 API 路徑。** 新群組即使已有全域家族設定，也不會自行邀人。使用者選定誰，才有誰能回話、出現在生活島客廳。**不批次遷移舊群組**，首次增減成員後才改用該群的清單。

| 重要性 | 情境 | 驗證結果 |
|---|---|---|
| 高 · 防止意外呼叫 | 空群送出 `@Haiku`，再按「讓大家聊聊」 | 主程序留下兩則本機 `noMembers`，假供應者呼叫 **0 次**。介面另有送出限制。 |
| 高 · 只找已加入者 | 僅加入 Sonnet、Haiku，送出 `@Opus @Haiku @Fable`，再讓大家聊聊 | 第一次只有 Haiku 回覆，第二次只有 Sonnet 開話題；只建立這兩個會話。 |
| 高 · 舊資料 | 同檔放無 `members` 的舊群和新空群，重開後各自點名 Haiku | 新群無呼叫，舊群能回；舊群手動清空後再讀檔仍為空，舊訊息保留。 |
| 發版前 · 介面 | 挑選、移出、切群、重開、客廳席位 | 客廳資料與房間單元測試通過；**Electron E2E 未執行**，待大版本發行時驗證。 |

對應案例：`test/unit/group-chat.test.ts:139,392,822`、`test/unit/group-members.test.ts:71,90,146,270`、`test/e2e/group-chat.spec.ts:27–120,123,186,220,276`。

## 呼叫點清單（修改前行號）

盤點範圍：`src`、`test`、`scripts`、`tools` 中的 TS／JS 原始碼。下表區分實際依賴和單純轉送。

| 位置 | 原用途與處理 |
|---|---|
| `test/unit/group-chat.test.ts` 的 15 處 `chat.create(string)` | 363 Tea time、419 Late、453 Crash、468 Calm、478 One、479 Two、590 GROUP-TITLE-51d、759 Family、892 Codex、988 Change、1025 Gems、1085 Deep、1131 Tools、1141 Ask、1152 Limit。Two 只驗證儲存與改名；其餘回合依賴預設島或全域家族。現以物件建群，需要發言才用 `config({ groupMembers })` 加入指定成員。 |
| `test/e2e/group-chat.spec.ts` | 235 側欄案例用字串建第一群，改傳物件。43、108、154、195 點 `group-new` 的四案沒有傳字串，但舊斷言假設客廳自帶人、直接可點名或由全域家族加入。現先檢查空群，從挑選器按來源島與角色勾選，核對客廳總數及每個 `islandId/character`。 |
| `test/unit/group-chat.test.ts` 的 12 處 `members()`，皆未傳 `picked` | 114、120、122 供應者及同名；140、179 點名及提示；715、730、742 家族與同名；794、796 角色和模型；867、880 Codex 模型。改用明確鍵，舊家族順序由缺欄位的存檔案例驗證。 |
| `test/unit/group-members.test.ts` | 77 已傳 `picked: []`，直接改用 `resolvePickedMembers`。73、108、221 已傳建群物件；228 為無效輸入測試，現也要求拒絕字串且不多建群。 |
| `src/shared/group-chat.ts:264,314` | 264 是舊 `members` 定義。314 是唯一要保留舊名單語意的呼叫：`groupMembers` 讀到缺欄位的群組。 |
| `src/main/group-chat.ts:938`、`src/renderer/group-chat.tsx:305` | 兩處 `members(..., true, ...)` 只補歷史發言者名稱，不選人。現共用 `speakerNameLookup`，離群角色也能依訊息中的島與角色辨認；查名結果不傳給回覆或客廳。 |

### 產品與 IPC 資料流（修改後）

1. **建群**：`src/renderer/group-chat.tsx` 的側欄 `GroupNav`（228）與群聊頁 `GroupChat`（322，含空白頁按鈕）原本就傳 `{ title, members: [] }`。型別由 `src/shared/types.ts:274` 指向 `src/shared/group-chat.ts:86`。經 `src/preload/index.ts:3,68` → `coop:group.create` → `src/main/index.ts:300,555–570`，檢查來源和參數個數。雖然轉送參數名為 `title`，型別是 `unknown`，沒有轉字串；由 `src/main/group-chat.ts:740` 驗證內容。
2. **增減成員**：`currentKeys`、`MemberPicker`、移出按鈕（renderer 108、126、137、336）讀取或具體列出舊成員，再傳本群 `groupMembers`；設定頁 `FamilyPicker`（186）另傳全域 `family`。經 preload 76 → main/index 331 → `GroupChat.config`（855）更新、儲存。首次 `group.read` 及 `coop:group` 推送（main/index 178–184、299，preload 67、78–84，renderer 48–52）同步畫面。
3. **發言與客廳**：renderer 342、727 → preload 71–72 → main/index 323–324 → `send`／`chatter` → `run`（913–922）。`pickReplies` 只接收 `groupMembers`，有回覆計畫後才查名。成員列（renderer 299）、挑選器和 `lounge`（89）也使用同一解析函式；`src/renderer/main.tsx` 把 `lounge(s, groups)` 傳給生活島的房間畫面。

## 決定：移除程式相容分支，保留存檔語意

- **移除**字串建群與整個 `members(..., all, o)` 包裝，沒有「省略 picked 就全加」的入口。建群只收物件；省略 `members` 仍寫入 `[]`，明確傳入的名單仍驗證格式、64 人上限並去重。兩個介面入口都從空群開始。
- **保留** `cleanGroups` 的既有清理規則及 `Group.members?`。沒有選取群組回空；有陣列就只解析陣列，包含空陣列；缺欄位才按舊島嶼與家族順序還原。舊的純島 ID 仍能對應原會話；挑選器使用固定角色鍵。見 `src/shared/group-chat.ts:213,266,291,696`。
- **不改**點名規則：只點名已移出的人時，不會叫回該人；若完全沒命中在群成員，沿用一般訊息規則，從群內清醒成員選一位。無人在群就不呼叫模型。

## 驗證

在派工目錄使用專案既有依賴；`scripts/run.cjs` 將單元測試導向 `.cache/test/` 與假供應者。未使用真實模型或試用資料，未新增需清理的任務暫存目錄。

| 步驟 | 指令 | 結果 |
|---|---|---|
| 變更前基準 | `npm test` | 73 檔，**695/695**，395.25 秒 |
| 遷移單元案例 | `npm test -- test/unit/group-chat.test.ts test/unit/group-members.test.ts` | 30/30，14.14 秒 |
| 更新 E2E 案例 | `node ./node_modules/typescript/bin/tsc --noEmit` | 結束碼 0；僅型別檢查 |
| 移除字串入口 | `npm test -- test/unit/group-members.test.ts -t "config and create"` → 上述兩檔 | 先重現字串沒有被拒絕，修改後 30/30，14.47 秒 |
| 移除隱式名單 | 同上兩檔 | 30/30，15.75 秒 |
| 歷史同名與客廳 | `npm test -- test/unit/group-chat.test.ts -t "historical names"` → `npm test -- test/unit/group-chat.test.ts test/unit/group-members.test.ts test/unit/rooms.test.ts` | 先重現舊純島 ID 少了同名區分，修正後 48/48，14.57 秒 |
| 最終全量 | `npm test` | **76 檔，722/722**，406.69 秒，結束碼 0 |
| 最終建置 | `npm run build` | `tsc --noEmit`、`electron-vite build` 均通過，結束碼 0；確認 `out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html` 存在 |

**未驗證**：未啟動 Electron、未跑 Playwright、沒有本次截圖。大版本發行時再於沙盒外執行 `npm run e2e -- test/e2e/group-chat.spec.ts`。應確認首次告知與空群各自能阻止送出、兩座島提供同名角色時選對來源、取消勾選後客廳歸零而舊訊息仍在，以及側欄新群不繼承上一群的名單。

## 本次使用測試觀察

- **高｜派工目錄容易混淆。** 常駐規則寫的是 `coopland`，本次派工目錄是 `coopland-chat`，只有後者具有 B2 的 `groupMembers` 和 `test/unit/group-members.test.ts`。本次按派工相對路徑交付，未同步至旁邊的舊版。建議派工卡把實際交付根目錄與額外參考目錄分欄顯示。
- **中｜全量數字會受平行分工影響。** 695 → 722 並非本分工新增 27 項。群聊兩檔由 23+6 變成 25+6；最終另跑到 `render-perf`（7）、`task-planner-prompt`（9）、`task-handoff`（9）。並行驗收時應同列分工子集與整體結果。
- **中｜「設定」和「群組」的勾選意義不同。** 靜態檢視發現，設定頁仍寫入全域 `family`，群內挑選器才寫入該群 `members`。新群不會繼承前者，容易讓人以為設定沒存好。建議後續在設定頁說明適用於舊群組；本次未變更介面文案，也未把這項推測當作實機回饋。
