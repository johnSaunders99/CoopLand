# 只記 CLI 回報費用與數字顯示（2026-12-20）

## 結果與決定

不再要求維護價目表，不連網取得 API 價格。CLI 沒有可信金額就只計已回報的 token；有明確的零費用才顯示零。帳本列出回報費用的回合數，統計合計僅含部分回合時附涵蓋數。這不是訂閱帳單。

- 舊設定 prices 仍可保存、載入及驗證，不用於估價或拆帳。既有日誌不改寫；原本按價表即時計算的金額、標有 costEstimated 的歷史分攤額不再計入 CLI 合計。較舊日誌中無標記的誤報金額無法靠這次修改辨識或追溯更正。
- Claude 的可靠累計差額只在收到 result 的回合記一次。跨回合背景工作標示「含背景工作」，不按價格推算各自費用。單一來源的子代理 token 歸原回合，多來源無法拆分時保留逐訊息歸屬。相較過去未設單價時將 token 移至後續回合，新紀錄的逐回合分布可能不同。回落仍不報費用，下一次沿用新基線。
- 百分比最多一位小數，單回合美元最多四位，合計通常兩位，小於一美分可保留四位，正數低於 0.0001 時顯示小於門檻。只在顯示時取位，不改額度判斷、原始精度或 token 計算。

## 修改位置

以下行號以本次完成時為準，移除的區塊標示原位置附近的現行程式。

| 檔案 | 位置與內容 |
| --- | --- |
| src/main/providers/claude.ts | 57–90；移除權重分攤，保留背景標記及 token 歸屬 |
| src/main/providers/normalize.ts | 193–208、322–328、670；移除費用分攤狀態，沿用回落保護 |
| src/main/providers/types.ts、src/main/service.ts | 41–45、541–545；移除價表 hook |
| src/main/removed-ledger.ts | 17–18、34–35；辨識歷史分攤與背景旗標，避免重讀時略過整列 |
| src/shared/ledger.ts、src/shared/history.ts | 79–92、222–231；113–186；過濾舊估價、統一金額格式、回報涵蓋數及收據 |
| src/shared/stats.ts、src/renderer/stats.tsx | 28–92；40、77、112–125、188、240、297、384；撤除價表參數與估價顯示 |
| src/renderer/perf/history.ts、src/renderer/main.tsx | 60–74；1219、1273、1303、1932–1976、2295；聊天摘要、收據、額度按鈕 |
| src/renderer/compaction.tsx、src/renderer/quota.tsx | 8–9；151、472–499、544、633–649；共用百分比顯示，撤除價目表，帳本改列回報數 |
| src/renderer/task-page.tsx | 740–742、782、1211、1450–1468、1850、1875；分工與任務摘要及明細 |
| src/shared/i18n/ | 帳本、統計、回報數：zh-TW.ts 878/1208/1272、zh-CN.ts 881/1211/1275、en.ts 917/1261/1327、fr.ts 951/1304/1370、de.ts 944/1296/1362、es.ts 954/1304/1370、ja.ts 926/1271/1337、ko.ts 909/1252/1318；同步撤下價表用語 |
| README.md、README.zh-TW.md | 兩者第 62 行；更新費用規則 |

## 測試與驗收

專案根目錄使用既有依賴、專案內快取及測試用假供應者執行：

- `npm test`：87/87 檔、834/834 測試，385.45 秒，結束碼 0。
- `npm run build`：型別檢查、main、preload、renderer 通過，結束碼 0。
- `npm run l10n`：2/2，結束碼 0。
- `npm run format:check`：所有匹配檔案符合 Prettier，結束碼 0。

重點案例可用 `npm test -- test/unit/m4.test.ts test/unit/visible-work.test.ts test/unit/m2b.test.ts test/unit/windows-polish.test.ts` 重跑：

- test/unit/m4.test.ts:248–342：未知、零、只報費用、舊估價、極小值、日期；載入舊價表後用 React 靜態渲染驗證帳本，1,000,001 token、0.125 美元顯示 0.13、1 回合有回報，0.29 顯示 29%，無價目表。
- test/unit/visible-work.test.ts:207–225、499–529：同一背景樣本在有舊價表與無價表時，費用與 token 歸屬一致；重播續接回落及基線復原。test/unit/m2b.test.ts:168–175：分工摘要與詳情一致。test/unit/windows-polish.test.ts:51–69：背景標記與移除後的帳本重讀。
- 其他消費端測試：test/unit/agent-catalog.test.ts:308–329、render-perf.test.ts:166–180、stats.test.ts:62–87、collaboration.test.ts:414、polish-recovery.test.ts:34。
- E2E 預期同步：test/e2e/m1.spec.ts:63、109；m4.spec.ts:274–285；agent-catalog.spec.ts:37、100–104。

## 未驗證

未啟動 Electron、未跑 E2E、未接真實模型或讀寫實機帳本。靜態渲染確認文字與表格內容，不代表已確認桌面視窗排版或實際訂閱扣款。未安裝、發布或更新正在使用的 App。使用既有 .cache/test、.cache/vite 與 out；無額外任務暫存目錄。
