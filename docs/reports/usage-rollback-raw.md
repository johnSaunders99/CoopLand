# 續接費用與原始診斷紀錄修正（2026-12-20）

## 決定與修改

- `src/main/providers/normalize.ts:198–206,680–681`：主回合與分攤共用 claudePeriod。累計回落、基線未知或缺有效累計時，不送 costUsd；相等仍是已知的 0。保留原有 token 計算與 money() 降級，不採用模型明細的 costUSD。
- `src/main/providers/claude.ts:58–59,95–112,461,766–780`：未續接從零算；有效 init 換了 session_id 時清除舊檢查點，避免新會話在首個 result 前中斷後誤用舊值。同期費用未知不分攤；回落的 result 仍保存為下一回合基線。
- `src/main/store.ts:361–364,583–589,710–724`：raw 先遮罩敏感鍵，字串留前 32,768 個 UTF-16 單位並標出原長；整筆 JSON 超過 256 KiB 改存時間、方向與已遮罩預覽。僅超限紀錄可能無法完整重播。啟動清理先查大小，超過 8 MiB 的單檔即使未到期也整檔淘汰，不讀內容；其餘照舊按天數處理。這不是執行中的輪替上限，多筆小紀錄仍可能在兩次清理間超過 8 MiB。未改 threads 事件日誌。

## 測試與重現

於專案根目錄使用既有本機依賴與專案內快取執行，以下結束碼均為 0：

- `npm test -- test/unit/m1b.test.ts test/unit/visible-work.test.ts test/unit/windows-polish.test.ts`：3 檔 67/67。
  - `test/unit/m1b.test.ts:95–126`：新開、回落、未知基線與中止。
  - `test/unit/visible-work.test.ts:38–53,507–527`：以既有背景代理樣本替換累計值，經 Service 和 Claude 轉接器重播。同 ID 5.4756 → 5.1833 不報費用，下一回合 5.2833 只記 0.10；換 ID 首回合記 5.1833，後續回落到 4.9292 不回填給前一回合，後續回合仍有 28,097 token。
  - `test/unit/windows-polish.test.ts:348–389`：2 MiB 字串與多欄位超限、遮罩、來源未變；監看 readFileSync 確認 9 MiB 檔未讀即淘汰，鄰檔只留有效新行。
- `npm test`：87 檔 831/831，398.47 秒。
- `npm run build`：型別檢查與 main、preload、renderer 建置通過。
- `npm run l10n`：2/2，未增改介面文字。
- `npm run format:check`：所有比對檔案符合 Prettier。

## 未驗證與範圍

未啟動 Electron、執行 E2E、連接真實模型或存取實機資料；未量測 311.88 MB 實檔啟動時間與記憶體。未追溯修正歷史帳本。使用既有 .cache/test、.cache/vite 與 out 建置輸出，無另建任務暫存資料夾。
