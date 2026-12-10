## CoopLand 1.3.0 · Windows x64 · macOS preview

1.3.0 also contains the macOS preview, the movable data folder and checkpoint cleanup that were prepared as 1.2.1, which was not released on its own. They are listed at the end.

**A new chat page.**
- Settings are split into tabs: General, Islands, Quota and waiting, Notifications and desktop islands, Data and storage.
- Four color themes (Island green, a neutral theme that follows the system's light or dark mode, black on white, white on black) and four text sizes. Both apply right away.
- Focus mode (Ctrl+Shift+F) shows only the conversation. Ctrl+B hides the sidebar.
- **Work in this conversation** lists the open conversation's subagents and background commands with their running time, and CPU and memory when Codex reports them. Stop one, or click **Stop all**.
- A stopped turn has a **Continue** button. A turn that changed no files shows one quiet line instead of restore buttons that do nothing.

**Eight languages.** Spanish, Japanese and Korean join English, Traditional Chinese, Simplified Chinese, French and German.

**Task board.**
- Results come first: a status line with the real working time, the coordinator's summary, the deliverables, and approvals on the assignment cards. Usage, the timeline and settings are folded at the bottom.
- Task conversations have an A, B, C… switcher.
- In the draft you can leave assignments out before you start. Each extra assignment is one more conversation that reads the brief and the project again.
- **Stop the whole task** stops every running assignment and pauses automatic dispatch and the summary. **Resume task** carries on. The coordinator writes its summary on its own only when every assignment is done.

**Worker reports arrive.**
- A worker's report leaves the parent's queue only when the parent's CLI has accepted the turn that carries it, or when the parent has read the result.
- If that turn fails, or CoopLand closes while it is sending, the report stays and shows in **Needs you** with **Resend** and **Dismiss**.
- Worker rows in the chat and in the work panel show where the report is, such as "Report: delivered".

**Workers and Codex memory.** Task and collaboration workers on a Codex island use your own Codex memory, as your own conversations do. In island settings you can turn this off for one island's workers: their first request then leaves out the memory summary, and their short-lived work stays out of your memory. Your own conversations always keep memory, and CoopLand never writes Codex's `config.toml`.

**Backup before upgrading.** The first time 1.3.0 opens a data folder from 1.2.x, it copies `settings.json` and `state.json` to `backup-1.2` in the data folder before it writes anything. An existing backup is never overwritten.

To go back to 1.2.0:
1. Quit CoopLand 1.3.0 from the tray menu, so that it is not still running in the background.
2. Copy `settings.json` and `state.json` from `backup-1.2` into the data folder, replacing the two files there.
3. Open CoopLand 1.2.0.

Conversations started and settings changed in 1.3.0 are not in the backup, so 1.2.0 does not show them. Turns that 1.3.0 added to older conversations stay readable in 1.2.0, and you can keep chatting in them. If you upgrade again later, the existing backup is kept as it is.

**Fixes:**
- With several Codex installs, CoopLand uses the newest one. An older install could run a model it did not know and spend about three times the tokens on the first request.
- Codex commands still waiting for approval close when their turn ends, instead of staying behind as background work.
- When Antigravity asks to verify the account (HTTP 403), automatic quota reads pause instead of retrying. Verify the account in Antigravity, then click Refresh.

**Prepared as 1.2.1:**
- **macOS preview** for Apple silicon (arm64) and Intel (x64), macOS 12 or later. It has been tested on GitHub's macOS build machines, not yet on a real Mac. CoopLand reads `PATH` from your login shell, so it finds CLIs installed with Homebrew, npm or the official install scripts. It lives in the menu bar; the Dock icon shows how many items need you, and Cmd+Q asks first while agents are working. The app is not signed or notarized: try to open it once, then click **Open Anyway** in System Settings › Privacy & Security. Checkpoints need Git from the Xcode Command Line Tools or Homebrew.
- **Choose where data is stored.** Island settings › Data and storage shows the data folder and what fills it. **Change location…** copies the data at the next start and checks it file by file before switching. If the copy fails, CoopLand keeps the old folder and tells you why. The old folder stays until you delete it there.
- **Automatic checkpoint cleanup.** Each project keeps checkpoints for 30 days and up to 2048 MB by default; set either to 0 to turn it off. Cleanup never runs while a project has a turn running, and the newest turn always stays.
- File paths from agents on macOS and Linux are shown relative to the project.

**Download:** Pick the zip for your system from this release and compare its SHA-256 with the value below or with `SHA256SUMS.txt`.
- Windows: run `Get-FileHash .\CoopLand-1.3.0-win-x64.zip -Algorithm SHA256` in PowerShell. Extract the whole folder and open `CoopLand.exe`.
- macOS: run `shasum -a 256 CoopLand-1.3.0-mac-arm64.zip` (or `-mac-x64.zip`) in Terminal. Unzip, move `CoopLand.app` to Applications if you like, and open it.

Data is stored in `%APPDATA%\CoopLand` on Windows and `~/Library/Application Support/CoopLand` on macOS unless you move it.

<!-- archive:start -->
Size: 128227353 bytes  
SHA-256: `5400b1e14dc3e69965ab07459b722da139f1e9293e1e95e55d272eccc9c7adc0`
<!-- archive:end -->

**Before you run:** Windows 10/11 x64, or macOS 12 or later. Neither build is signed, so SmartScreen or Gatekeeper warns on first launch. Both use the Electron icon and do not update themselves.

---

## 碼嶼 1.3.0 · Windows x64 · macOS 預覽版

1.3.0 也包含原本準備成 1.2.1 的內容：macOS 預覽版、資料夾可換位置、檢查點自動清理。1.2.1 沒有單獨發佈，這些內容列在最後。

**新的對話頁**：
- 設定分成五個分頁：一般、島嶼、額度與等待、通知與桌面島、資料存放。
- 四種配色（島嶼綠、跟著系統深淺色的中性配色、白底黑字、黑底白字）和四種字級，改了立刻生效。
- 專注模式（Ctrl+Shift+F）只顯示對話，Ctrl+B 可以收起側欄。
- 「這段對話的工作」列出目前對話的子代理和背景指令，以及各自跑了多久；Codex 有回報時，也顯示 CPU 和記憶體。可以停止單一項，或按「全部停止」。
- 停止的回合有「繼續」按鈕。沒有改動檔案的回合只顯示一行，不再出現按了沒作用的還原按鈕。

**8 種語言**：新增西班牙文、日文、韓文，加上原有的英文、繁體中文、簡體中文、法文、德文。

**任務板**：
- 結果放最前面：狀態列顯示實際工作時間，接著是協調者彙總、交付物，批准也直接放在分工卡片上。用量、時間軸和設定收在最下面。
- 任務的各段對話可以用 A、B、C… 切換。
- 草案可以先取消勾選某些分工再開始。每多一份分工，就多一個要重讀說明和專案的新對話。
- 「停止整個任務」會停下所有進行中的分工，並暫停自動派工和彙總；按「繼續任務」接著做。所有分工都完成時，協調者才會自己寫彙總。

**工作者回報確實送達**：
- 只有在父對話的 CLI 接受了帶著回報的那個回合，或父對話已經讀過結果時，回報才會離開佇列。
- 那個回合失敗，或傳送途中碼嶼被關掉時，回報會留著，出現在「需要你」裡，可以「重送」或「略過」。
- 對話和工作面板裡的工作者那一列，會顯示回報走到哪一步，例如「回報：已送達」。

**工作者和 Codex 記憶**：Codex 島上的分工和協作工作者，會跟你自己的對話一樣使用你的 Codex 記憶。在島設定裡可以替某座島的工作者關掉：關掉後，它們的第一個請求不帶記憶摘要，短暫的工作對話也不會寫進你的記憶。你自己的對話一律保留記憶，碼嶼也不會改寫 Codex 的 `config.toml`。

**升級前自動備份**：1.3.0 第一次開啟 1.2.x 的資料夾時，會在寫入任何東西之前，把 `settings.json` 和 `state.json` 複製到資料夾裡的 `backup-1.2`。已經有備份時不會覆蓋。

想回到 1.2.0 時：
1. 從系統匣選單結束碼嶼 1.3.0，確認它沒有留在背景執行。
2. 把 `backup-1.2` 裡的 `settings.json` 和 `state.json` 複製回資料夾，取代原本的兩個檔案。
3. 開啟碼嶼 1.2.0。

1.3.0 新開的對話和改過的設定不在備份裡，所以 1.2.0 看不到。1.3.0 在舊對話裡多出的回合，1.2.0 照樣讀得到，也能接著聊。之後再升級時，原本的備份會保留不動。

**修正**：
- 裝了好幾份 Codex 時，碼嶼會用最新的那份。舊版 Codex 可能會跑一個它不認得的模型，讓第一次請求多花約三倍的 token。
- 還在等批准的 Codex 指令，會在回合結束時一起關掉，不會留在背景工作裡。
- Antigravity 要求驗證帳號（HTTP 403）時，自動讀取額度會先暫停，不再一直重試。到 Antigravity 驗證帳號後，按「重新整理」即可。

**原本準備成 1.2.1 的內容**：
- **macOS 預覽版**：Apple 晶片（arm64）和 Intel（x64）各一個，需要 macOS 12 以上。只在 GitHub 的 macOS 建置機上測過，還沒在實體 Mac 上測。碼嶼會讀取登入 shell 的 `PATH`，所以找得到用 Homebrew、npm 或官方安裝腳本裝的 CLI。碼嶼常駐在選單列，Dock 圖示顯示有幾件事等你處理；還有 agent 在工作時，按 Cmd+Q 會先問你。程式沒有簽章也沒有經過公證：先開一次，再到「系統設定 › 隱私權與安全性」按「強制打開」。檢查點需要 Xcode Command Line Tools 或 Homebrew 的 Git。
- **資料可以換位置**：「島設定 › 資料存放」會顯示資料夾位置和各項目佔多少空間。按「變更位置…」後，下次開啟時才複製資料，逐一核對檔案後才改用新位置；複製失敗時繼續用舊資料夾，並說明原因。舊資料夾會保留，到你在同一區刪除為止。
- **檢查點自動清理**：每個專案的檢查點預設保留 30 天、最多 2048 MB，設成 0 就不限。專案有回合在跑時不清理，最新一回合一定保留。
- macOS 和 Linux 上，agent 回報的檔案路徑會顯示成專案內的相對路徑。

**下載**：從本頁下載對應系統的 zip，和下方數值或 `SHA256SUMS.txt` 比對 SHA-256。
- Windows：在 PowerShell 執行 `Get-FileHash .\CoopLand-1.3.0-win-x64.zip -Algorithm SHA256`。完整解壓縮後，開啟 `CoopLand.exe`。
- macOS：在「終端機」執行 `shasum -a 256 CoopLand-1.3.0-mac-arm64.zip`（Intel 版是 `-mac-x64.zip`）。解壓縮後，可以先把 `CoopLand.app` 移到「應用程式」再開啟。

沒有搬移的話，資料在 Windows 存在 `%APPDATA%\CoopLand`，在 macOS 存在 `~/Library/Application Support/CoopLand`。

<!-- archive:start -->
大小：128227353 位元組  
SHA-256: `5400b1e14dc3e69965ab07459b722da139f1e9293e1e95e55d272eccc9c7adc0`
<!-- archive:end -->

**執行前須知**：支援 Windows 10／11 x64，以及 macOS 12 以上。兩個版本都沒有簽章，第一次開啟時 SmartScreen 或 Gatekeeper 會提醒。程式沿用 Electron 圖示，也不會自動更新。
