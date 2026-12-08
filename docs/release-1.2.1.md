## CoopLand 1.2.1 · Windows x64 · macOS preview

**macOS preview.** CoopLand now also comes as a Mac app, for Apple silicon (arm64) and Intel (x64):
- Needs macOS 12 or later. This build has been tested on GitHub's macOS build machines, not yet on a real Mac. Please report what does not work.
- CoopLand reads `PATH` from your login shell, so CLIs installed with Homebrew, npm or the official install scripts are found even when you open CoopLand from Finder or the Dock.
- The welcome panel copies each agent's macOS install command, not the Windows one.
- CoopLand lives in the menu bar. The Dock icon shows how many items need you. Cmd+Q asks first while agents are still working.
- The app is not signed with an Apple Developer ID and not notarized, so macOS blocks the first launch. Try to open it once, then open System Settings › Privacy & Security and click **Open Anyway**.
- Checkpoints use your own Git. Without the Xcode Command Line Tools or Homebrew Git, checkpoints stay off; CoopLand never starts Apple's install dialog by itself.

**Choose where data is stored.** Island settings › Data & storage shows the data folder and what fills it: checkpoints, conversation logs, raw logs and the app cache.
- **Change location…** records the new folder. The data is copied the next time CoopLand starts, and the copy is checked file by file before it is used. If the copy fails, CoopLand keeps using the old folder and tells you why.
- The old folder stays until you delete it from the same section.
- If the data folder is on a drive that is not connected, CoopLand tells you instead of starting empty.

**Automatic checkpoint cleanup.** Each project keeps checkpoints for 30 days and up to 2048 MB by default; both can be changed or turned off (0). Cleanup runs a minute after start and then daily, never while a project has a turn running. Over the size limit, the oldest turns go first and the newest turn always stays. Checkpoints made before 1.2.1 are linked together, so they free space together once the newest of them is past the limit; **Clear checkpoints** still frees them at once.

**Fixes:**
- File paths from agents on macOS and Linux are shown relative to the project, and the reveal button stays inside the project.
- Settings no longer offer a Start menu shortcut outside Windows.

**Download:** Pick the zip for your system from this release and compare its SHA-256 with the value below or with `SHA256SUMS.txt`.
- Windows: run `Get-FileHash .\CoopLand-1.2.1-win-x64.zip -Algorithm SHA256` in PowerShell. Extract the whole folder and open `CoopLand.exe`.
- macOS: run `shasum -a 256 CoopLand-1.2.1-mac-arm64.zip` (or `-mac-x64.zip`) in Terminal. Unzip, move `CoopLand.app` to Applications if you like, and open it.

Data is stored in `%APPDATA%\CoopLand` on Windows and `~/Library/Application Support/CoopLand` on macOS unless you move it. Data from earlier versions opens as is.

<!-- archive:start -->
Sizes and SHA-256: added when the release is built.
<!-- archive:end -->

**Before you run:** Windows 10/11 x64, or macOS 12 or later. Neither build is signed, so SmartScreen or Gatekeeper warns on first launch. Both use the Electron icon and do not update themselves.

---

## 碼嶼 1.2.1 · Windows x64 · macOS 預覽版

**macOS 預覽版**：碼嶼現在也有 Mac 版，Apple 晶片（arm64）和 Intel（x64）各一個：
- 需要 macOS 12 以上。這一版只在 GitHub 的 macOS 建置機上測過，還沒在實體 Mac 上測。遇到問題請回報。
- 碼嶼會讀取登入 shell 的 `PATH`，所以從 Finder 或 Dock 開啟時，也找得到用 Homebrew、npm 或官方安裝腳本裝的 CLI。
- 歡迎面板複製的是各 agent 的 macOS 安裝指令，不是 Windows 版。
- 碼嶼常駐在選單列，Dock 圖示會顯示有幾件事等你處理。還有 agent 在工作時，按 Cmd+Q 會先問你。
- 程式沒有 Apple 開發者簽章，也沒有經過公證，第一次開啟會被 macOS 擋下。先開一次，再到「系統設定 › 隱私權與安全性」按「強制打開」。
- 檢查點用的是你自己的 Git。沒有 Xcode Command Line Tools 或 Homebrew 的 Git 時，檢查點會停用；碼嶼不會自己跳出 Apple 的安裝視窗。

**資料可以換位置**：「島設定 › 資料存放」會顯示資料夾位置，以及各項目佔多少：檢查點、對話記錄、原始紀錄和 App 快取。
- 按「變更位置…」只會先記下新資料夾。下次開啟碼嶼時才複製資料，逐一核對檔案後才改用新位置。複製失敗的話，碼嶼繼續用原本的資料夾，並說明原因。
- 舊資料夾會保留，到你在同一區按刪除為止。
- 資料夾所在的磁碟沒接上時，碼嶼會提醒你，不會開一個空的。

**檢查點自動清理**：每個專案的檢查點預設保留 30 天、最多 2048 MB，兩項都可以改，設成 0 就不限。開啟後一分鐘清理一次，之後每天一次；專案有回合在跑時不清。超過上限時從最舊的回合開始刪，最新一回合一定保留。1.2.1 以前的檢查點彼此串在一起，要等其中最新的也超過期限才會一起釋放空間；按「清除檢查點」可以立刻釋放。

**修正**：
- macOS 和 Linux 上，agent 回報的檔案路徑會顯示成專案內的相對路徑，「在資料夾中顯示」也不會跑出專案。
- 非 Windows 系統的設定頁不再出現開始功能表捷徑。

**下載**：從本頁下載對應系統的 zip，和下方數值或 `SHA256SUMS.txt` 比對 SHA-256。
- Windows：在 PowerShell 執行 `Get-FileHash .\CoopLand-1.2.1-win-x64.zip -Algorithm SHA256`。完整解壓縮後，開啟 `CoopLand.exe`。
- macOS：在「終端機」執行 `shasum -a 256 CoopLand-1.2.1-mac-arm64.zip`（Intel 版是 `-mac-x64.zip`）。解壓縮後，可以先把 `CoopLand.app` 移到「應用程式」再開啟。

沒有搬移的話，資料在 Windows 存在 `%APPDATA%\CoopLand`，在 macOS 存在 `~/Library/Application Support/CoopLand`。舊版的資料可以直接沿用。

<!-- archive:start -->
大小和 SHA-256：建置發佈版時自動填入。
<!-- archive:end -->

**執行前須知**：支援 Windows 10／11 x64，以及 macOS 12 以上。兩個版本都沒有簽章，第一次開啟時 SmartScreen 或 Gatekeeper 會提醒。程式沿用 Electron 圖示，也不會自動更新。
