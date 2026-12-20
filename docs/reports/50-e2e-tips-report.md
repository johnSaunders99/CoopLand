# V2｜M1 原生 title 改查自訂提示

**必修・高優先：三處測試已改，實機驗收待發版前執行。** 本次只改測試，沒有改產品或介面文字。

## 修改與選擇器對照（僅核對原始碼）

左欄相對於 `test/e2e/`，右欄相對於 `src/renderer/`。

| 測試與預期 | 畫面元素與資料來源 |
| --- | --- |
| `allow-commands.spec.ts:5,40–43`：`.workcard[data-key="A"]` 內的 `getByTestId('allow-commands')`，比對整段 `allow.hint`，不再只查前 12 個字。 | `task-page.tsx:1323–1324,1378` 卡片與 RequestForm → `inbox.tsx:77,120` ApprovalButtons → `allow-commands.tsx:87,35–44` 分工按鈕及 Tip。 |
| `cli-hints.spec.ts:5,69–71`：`getByTestId('cli-newer')`，保留短版文字檢查，提示須包含 9.1.0 與已驗證版本組成的完整 `cli.newer`。 | `main.tsx:2049` 掛載 CliNewer，`cli-version.tsx:10–14` 以 Tip 包住可聚焦的 span。 |
| `modes.spec.ts:5,10,64–72`：以按鈕角色及 `modes.options` 精確名稱定位，選 low 並收合後，確認提示包含「推理強度：low」。 | `main.tsx:2079–2083` Tip 與按鈕 aria-label；`main.tsx:1124–1133` 多行摘要，第 1130 行是 effort。 |
| 新增 `tip.ts:3–14`：頁面層級 `getByRole('tooltip')`，查可見性、文字、非空 id 及觸發元素的 `aria-describedby`。 | `tip.tsx:15,24,43–49,63–65,72–74,101–102`：動態 id、400 ms 計時、描述關聯、點擊關閉、掛到 dialog 或 body 的提示。 |

## 決定

- 點擊會關閉提示，但滑鼠可能仍停在選項按鈕上。先移至視窗左上再懸停，讓 mouseenter 重新計時。用 Playwright 等到提示可見，不固定睡眠；不測 400 ms 的精確邊界。
- 用完整 ID 分詞比對，允許其他描述共存，不接受部分 ID。文字用包含比對，容許分工提示附加工作區說明，也適用多行選項摘要。

## 證據

- `Select-String -Path test/e2e/*.spec.ts -Pattern 'title'`：搜尋 41 個 spec，包含跨行的屬性字串。沒有其他已改成 Tip 的原生提示斷言。保留 `islands.spec.ts:77–79`（`src/renderer/islands/IslandsPage.tsx:407,424` 仍有 title）、`verify.spec.ts:33,58`（`src/renderer/main.tsx:1342–1347` 仍有 title）、`stats.spec.ts:68–70`（`src/renderer/stats.tsx:204,235` 是 SVG 子元素），以及 `i18n.spec.ts:46` 的頁面標題。
- `node_modules/.bin/tsc.cmd --noEmit -p tsconfig.json --listFiles`：結束碼 0，清單含上表四檔。首次遇到 V3 範圍 `src/shared/tasks.ts:569` 的 `worktree.parallelWarning` 型別錯誤，等候超過一分鐘後重跑通過。
- `node_modules/.bin/prettier.cmd --check test/e2e/allow-commands.spec.ts test/e2e/cli-hints.spec.ts test/e2e/modes.spec.ts test/e2e/tip.ts`：四檔通過。
- `npm test`：首次 820/821，失敗在任務規劃測試 `test/unit/task-planner-prompt.test.ts:152`（V3 相關範圍）。依規定間隔一分鐘後重跑，**87/87 檔、827/827 項通過**。兩次測試總數不同，未修改該測試，未判定首次失敗原因。
- `npm run build`：結束碼 0，型別檢查及 electron-vite 建置通過。

## 未驗證與暫存

未執行 E2E、未啟動 Electron。單元測試不會執行這三個 spec。發版前請總監在沙盒外跑 `npm run e2e`，確認三處能實際懸停、顯示正確文字、連結同一個提示 ID，且後續操作正常。

本次暫存：`.cache/v2/`，留給總監清理。單元測試沿用專案的 `.cache/test/`。
