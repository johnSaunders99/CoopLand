## CoopLand 1.0.0 · Windows x64

Give Codex, Claude Code and ACP agents (such as Antigravity) a shared task board. Each agent has its own pixel island: see who is working, who needs approval and who has finished without switching terminals. Version 1.0 includes resumable conversations, parallel assignments with live token counts, an attention inbox, quota and cost tracking, a usage ledger, and shadow Git checkpoints with diff and restore. A floating desktop view keeps the islands nearby; statistics and a timeline explain where time and tokens went. Delivery receipts prevent automatic duplicate handoffs. The interface is available in five languages.

**Portable:** Download `CoopLand-1.0.0-win-x64.zip` from this release. In PowerShell, run `Get-FileHash .\CoopLand-1.0.0-win-x64.zip -Algorithm SHA256` and compare the result below. Extract the whole folder and open `CoopLand.exe`. Data is stored in `%APPDATA%\CoopLand` by default.

<!-- archive:start -->
Size: 126652970 bytes  
SHA-256: `a72f8f889d3dd7810cce380d6c354ad1a0f89bba525e0960c21f10580688497e`
<!-- archive:end -->

**From source:** With Node.js 18.16 or later installed, open the source folder and run `npm ci`. Double-click `啟動碼嶼.cmd`, or run `npm run build` followed by `npm start`. Install and sign in to your preferred coding CLI separately; set its executable path in **Island settings** if needed.

**Before you run:** Windows 10/11 x64 only. The executable is unsigned, so SmartScreen may warn on first launch. It uses the Electron icon and does not update itself. CoopLand flags a potential terms-of-service risk when using Antigravity with AI Pro sign-in.

---

## 碼嶼 1.0.0 · Windows x64

讓 Codex、Claude Code 和 ACP agent（例如 Antigravity）共用一張分工看板。每個 agent 都有一座像素浮島；不用切換終端機，就能看出誰在工作、誰在等批准、誰已經完成。1.0 收錄可接續的對話、並行分工與即時 token、需要你處理的收件匣、額度與費用帳本，以及能比對和還原檔案的影子 Git 檢查點。桌面浮窗讓小島隨時可見；統計和時間軸可回顧時間與用量花在哪裡。送達回執可防止自動重複交接。介面支援五種語言。

**免安裝版**：從本頁下載 `CoopLand-1.0.0-win-x64.zip`。在 PowerShell 執行 `Get-FileHash .\CoopLand-1.0.0-win-x64.zip -Algorithm SHA256`，與下方數值比對。完整解壓縮後，開啟 `CoopLand.exe`。資料預設存在 `%APPDATA%\CoopLand`。

<!-- archive:start -->
大小：126652970 位元組  
SHA-256: `a72f8f889d3dd7810cce380d6c354ad1a0f89bba525e0960c21f10580688497e`
<!-- archive:end -->

**從原始碼啟動**：安裝 Node.js 18.16 以上版本，在原始碼資料夾執行 `npm ci`，再雙擊 `啟動碼嶼.cmd`；也可以依序執行 `npm run build`、`npm start`。請先另行安裝並登入要使用的 CLI；找不到時，可在「島設定」指定執行檔路徑。

**執行前須知**：僅支援 Windows 10／11 x64。執行檔未簽章，首次開啟可能出現 SmartScreen 提醒。執行檔沿用 Electron 圖示，沒有自動更新。Antigravity 使用 AI Pro 登入可能有服務條款風險，App 內有提醒。
