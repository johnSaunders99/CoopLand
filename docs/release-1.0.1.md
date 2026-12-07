## CoopLand 1.0.1 · Windows x64

**More agents.** **+ Add island** now opens a list of agents you can add. It checks the version installed on this computer and shows the official install steps and links. It never installs anything.
- **Over ACP:** Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code and Grok Build.
- **Through Claude Code:** DeepSeek, GLM and Kimi. Each of these islands gets its own Claude Code settings file. You paste your key there; CoopLand never reads it. Their quota shows as not applicable, and their cost comes from your price table.
- **npm installs:** CLIs installed with npm (`.cmd` launchers) now start on Windows without going through `cmd.exe`.
- **Testing:** Codex, Claude Code and Antigravity were tested with real accounts. The other agents follow their official documentation and passed the automated tests, but have not been tried with real accounts yet.

**Floating islands.** Clicking an island no longer drops the floating view behind the taskbar or other windows. Dragging its handle now moves the window.

**Portable:** Download `CoopLand-1.0.1-win-x64.zip` from this release. In PowerShell, run `Get-FileHash .\CoopLand-1.0.1-win-x64.zip -Algorithm SHA256` and compare the result below. Extract the whole folder and open `CoopLand.exe`. Data is stored in `%APPDATA%\CoopLand` by default; 1.0.0 data opens as is.

<!-- archive:start -->
Size: 126668857 bytes  
SHA-256: `e184d6781942d1a18352816513b592b38dacd2377b4811607e6c9b54ec08f87a`
<!-- archive:end -->

**Before you run:** Windows 10/11 x64 only. The executable is unsigned, so SmartScreen may warn on first launch. It uses the Electron icon and does not update itself.

---

## 碼嶼 1.0.1 · Windows x64

**更多 agent**：「＋ 新增島」現在會列出可以加入的 agent。碼嶼只檢查這台電腦安裝的版本，並附上官方安裝說明和連結，不會替你安裝任何東西。
- **走 ACP**：Gemini CLI、Qwen Code、OpenCode、Kiro、Kimi Code、Grok Build。
- **經 Claude Code 接入**：DeepSeek、GLM、Kimi。每座這類島都有自己的 Claude Code 設定檔，金鑰由你貼進去，碼嶼不會讀取。它們的帳號額度顯示「不適用」，費用依你的價目表計算。
- **npm 安裝的 CLI**：用 npm 安裝的 CLI（`.cmd` 啟動檔）現在可以在 Windows 上啟動，不經過 `cmd.exe`。
- **實測範圍**：Codex、Claude Code、Antigravity 用真實帳號測過。其他 agent 依官方文件設定，也通過了自動測試，但還沒用真實帳號試過。

**桌面浮窗**：點小島後，浮窗不會再掉到工作列或其他視窗後面；拖動把手可以移動浮窗。

**免安裝版**：從本頁下載 `CoopLand-1.0.1-win-x64.zip`。在 PowerShell 執行 `Get-FileHash .\CoopLand-1.0.1-win-x64.zip -Algorithm SHA256`，與下方數值比對。完整解壓縮後，開啟 `CoopLand.exe`。資料預設存在 `%APPDATA%\CoopLand`，1.0.0 的資料可以直接沿用。

<!-- archive:start -->
大小：126668857 位元組  
SHA-256: `e184d6781942d1a18352816513b592b38dacd2377b4811607e6c9b54ec08f87a`
<!-- archive:end -->

**執行前須知**：僅支援 Windows 10／11 x64。執行檔未簽章，首次開啟可能出現 SmartScreen 提醒。執行檔沿用 Electron 圖示，沒有自動更新。
