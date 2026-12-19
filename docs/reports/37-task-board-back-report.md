# A4｜從小島返回任務看板

**2026-12-19 · P1 導覽錯誤 · 已修正，桌面實機操作待驗收**

> **現在：** 派工或協調者對話 → **返回任務看板** → 這份任務的看板 → **← 回島嶼**。不必先切到工作模式，也不會改掉原本的模式設定。

## 本次使用測試觀察

| 入口與操作 | 修正前實測 | 修正後實測 |
|---|---|---|
| 群島頁：點長回合卡片開啟派工，再返回 | 仍是島上對話區，沒有看板 | 顯示對應任務，可回群島 |
| 房間：先看到另一串，點主角 →「開啟對話」切到派工，再返回 | 仍是島上對話區，沒有看板 | 顯示對應任務，可回群島 |
| 懸浮框：點島開啟派工，再返回 | 仍是島上對話區，沒有看板 | 顯示對應任務，可回群島 |
| 通知的任務目標、碼頭收件匣「開啟任務」 | 顯示看板，但各寫入一次工作模式設定 | 顯示看板，兩條路徑都不寫設定 |
| 工作模式：獨立房間 → 開啟對話 → 返回 | 正常 | 保持正常 |

**最容易漏掉的現象：** 前三條路徑出錯時，主畫面已回報「正在查看這份任務」，使用者卻看不到看板。只檢查任務 ID 會得到錯誤的通過結果。[主程序的已讀規則](../../src/main/inbox.ts#L15) 和 [viewing 處理](../../src/main/monitor.ts#L285) 也會依這個回報關閉相符的任務完成通知。這是程式碼顯示的連帶風險，未在桌面實測通知消失。

## 根本原因

原本按鈕執行 `Q(t.task)` 和 `T('')`，確實選中了任務、清掉了目前對話的選取。**錯在畫面判斷順序**：島嶼模式先走房間／群島分支，後面的 `TaskPage` 沒有機會顯示。房間還在時，使用者看到的仍是房間和對話區。工作模式不走這個分支，所以同一按鈕在工作模式有效。與傳回哪一座島、是否收到點擊無關。

## 修正與決定

產品改動集中在 [src/renderer/main.tsx](../../src/renderer/main.tsx)，沿用 [O1 渲染優化](33-o1-render-perf-report.md) 後的版本。沒有在三個入口各寫一份修補。

1. **選任務不等於切模式。** [對話返回](../../src/renderer/main.tsx#L1424)、[側欄](../../src/renderer/main.tsx#L2392)、通知與收件匣共用 [任務導覽](../../src/renderer/main.tsx#L496)。依 ID 確認任務、選定所屬專案、清除目前串與房間選取，不呼叫設定儲存。找不到所屬任務的對話不再顯示無效的返回鍵。
2. **同一張看板，兩種模式都能看。** [任務看板優先於房間分支](../../src/renderer/main.tsx#L2546)，不套用對話專注版面。島嶼模式上方提供 [「← 回島嶼」](../../src/renderer/main.tsx#L2197)，回到群島總覽；選擇切到工作模式則保留這張看板。沿用八種語言都有的 `room.back`，未新增或改寫譯文。
3. **看完看板還能繼續工作。** 從看板開啟分工、協調者、時間軸，或在對話間切換分工，使用[同一個開串動作](../../src/renderer/main.tsx#L475)同步切到該串的島，避免停在碼頭或上一位執行者的房間。保留時間軸的回合定位。

### 其他入口排查

搜尋專案原始碼、測試和腳本中的 `chat.backToTaskBoard`、`inbox.openTask`、`type: 'task'`、`TaskPage` 及直接選取任務的呼叫：

- [通知](../../src/main/inbox.ts#L170) 有對話時優先開串，只有任務時可直接開看板；合併通知及交付通知先到收件匣。[桌面視窗](../../src/main/desktop-shell.ts#L126) 送出導覽目標，[收件匣](../../src/renderer/inbox.tsx#L338) 送出同型別目標。兩者原先靠切換工作模式顯示看板，與返回鍵被遮住不是同一個現象。
- [群島卡片](../../src/renderer/islands/IslandsPage.tsx#L446)、[房間角色](../../src/renderer/islands/RoomPage.tsx#L194) 與 [浮窗](../../src/renderer/islands/FloatBar.tsx#L365) 只負責開串。浮窗經 [floatOpen](../../src/main/index.ts#L442) 轉給主視窗。協調者和分工使用同一個返回鍵。
- [啟動時選取任務](../../src/renderer/main.tsx#L423) 與 [建立任務後選取](../../src/renderer/task-page.tsx#L77) 是工作模式入口，不是島嶼返回路徑。這兩處保留原流程。側欄及這兩處為程式碼檢視，未逐一做桌面點擊測試。

## 驗證與重現

在 `E:\ClaudeProjects\coopland-chat` 執行。測試使用隔離資料和假供應者，不使用正式紀錄。

| 指令 | 結果 | 證據（專案內） |
|---|---|---|
| `npm.cmd test -- test/unit/task-board-nav.test.ts` | 修正前首批 6 項中 5 項失敗，工作模式對照通過。修正後含跨島切換與專注模式共 **7/7 通過** | [測試案例](../../test/unit/task-board-nav.test.ts#L286)、`.cache/a4-nav/before.log`、`target.log` |
| `npm.cmd test` | **77 檔、729/729 通過**，394.03 秒，含最終版導覽測試 | `.cache/a4-nav/unit.log` |
| `npm.cmd run build` | 結束碼 0，TypeScript、主程序、preload、renderer 建置通過 | `.cache/a4-nav/build.log` |
| `npm.cmd run l10n` | **2/2 通過，零錯誤** | `.cache/a4-nav/l10n.log` |

[導覽測試](../../test/unit/task-board-nav.test.ts#L276) 用 ReactDOM 掛載實際頁面與按鈕，在記憶體中模擬 DOM、圖集載入和視窗通訊。放入兩份不同任務，驗證回報的任務 ID、實際顯示的任務目標、對話／碼頭是否退場、設定是否被寫入。另驗證進入另一座島的協調者房間後能再回原看板。

**未驗證：** 未啟動 Electron、未執行 E2E，沒有桌面截圖。記憶體測試不涵蓋 Canvas 命中、原生浮窗與通知傳遞、實際排版。[islands.spec.ts](../../test/e2e/islands.spec.ts#L193) 已在兩種動態效果設定的假交付案例補上「選派工 → 看板可見 → 重開同一串 → 再回看板 → 回群島」。留待總監在沙盒外執行 `npm.cmd run e2e -- test/e2e/islands.spec.ts -g "live fake delivery"`。

格式檢查：`node node_modules/prettier/bin/prettier.cjs --check test/unit/task-board-nav.test.ts test/e2e/islands.spec.ts src/renderer/main.tsx` 只指出 E2E 檔案。比對格式化輸出，唯一差異是既有 `island appearance separates default stand-in character from island family residents` 測試宣告的換行，未動無關段落。驗收後可由總監清理本次暫存 `.cache/a4-nav/`。
