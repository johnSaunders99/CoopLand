## CoopLand 1.4.0 · Windows x64 · macOS preview

1.4.0 is about handing work between islands without repeating yourself, checking what an agent changed, and life on the islands. CoopLand also has its own icon now, Fable and Astra on the dock island, and Windows Task Manager shows it as CoopLand 1.4.0. The **AGENT** side of the mode switch is now called **Work**, in your own language. The sidebar keeps room for your conversations: quota details fold under one line, and only an island at 70% or more, or out of quota, stays in view.

**See what changed.**

- **Files** beside the chat opens a read-only project view: the file tree with a filter and **changed only**, and each file with line numbers and the lines added, changed or deleted, for the whole conversation or one turn. It reads CoopLand's own checkpoints, never the project's `.git`.
- **Verify** (new **Projects** tab in Settings): each project can have one verification command and a timeout. When a task assignment or a collaboration worker finishes a turn, CoopLand runs it in the project folder and keeps the exit code, the time and the end of the output. An assignment is done only when it passes, and a worker's report says when it failed, with the output. The **Verify** button runs it from any conversation.

**Easier to read.** New installs start in black on white; island green and white on black stay in Settings. Approval and question cards are now plain cards with an amber bar instead of yellow text on yellow, and Allow is the highlighted button.

**Workers.** New workers inherit the parent conversation’s access by default, and you can jump between the two conversations from the chat or the grouped sidebar. Approve requests in the parent conversation or allow that worker’s ordinary commands from now on; risky commands still ask.

**Tasks.**

- **Separate worktree** (git projects, chosen per assignment): the assignment works in its own git worktree and branch inside CoopLand's data folder. Its changes reach your project only when you approve **Merge into the project folder**. CoopLand takes a checkpoint first and changes only the working files, without staging or committing. If any file conflicts, nothing is applied and the conflicts are listed.
- The worktree shares the project's `node_modules`. An install command in it asks first and says that it changes the project's own packages.
- **Allow assignment A's commands from now on**: ordinary commands run without asking for the rest of that attempt. Deleting, `git push`, credentials, installs, downloads, writing outside the project, `sudo` and commands run outside the project still ask.
- The coordinator knows which islands ask for every command (Antigravity, DeepSeek) and gives read-only scans to the others first.

**Handing over to another island.**

- A relay shows as one conversation: the earlier islands' turns stay above a torn edge with the handoff note folded inside, the sidebar shows one row with each island's face, and each turn shows its model's figure.
- The handoff note carries all your messages, including what you added while a turn was running. Very long histories are shortened in the middle, and the note says how many messages were left out. It also carries the last 40 lines of failed commands and of a failed verification.
- When the note is not enough, the island that took over can read the original conversation page by page with a read-only tool. Only that conversation gets the tool.

**Slash commands and compaction.**

- Type `/` in the message box for a command menu, with one line on what each command does. Every island lists the same common commands first (compact, plan, goal, review, init, context, model, effort, permissions, clear, handoff), then its CLI's own: Claude's commands and skills, the list Antigravity sends, and Codex's. ↑↓ picks, Tab or Enter inserts, Esc closes. CoopLand passes commands to the CLI as typed and doesn't check whether that island supports them; the menu says so.
- `/model`, `/effort` and `/permissions` open CoopLand's Options, `/clear` points you to **+ New conversation**, and `/handoff` opens the handoff dialog.
- While a CLI compacts its context, on its own or after `/compact`, the island shows **Organizing context…** and isn't treated as stuck. Afterwards a divider in the chat shows the tokens before and after, with Claude's summary folded under it.
- From 70%, the status bar shows how much of the context is in use. At 80%, once the turn ends, a note offers **Compact** or **Hand off to a new conversation**. CoopLand never compacts on its own.

**Plans, questions and to-do lists.**

- Codex plan mode: choose **Plan** before you send. Codex reads but changes nothing, asks its questions on the question card, and shows its plan on its own card. **Go with this plan** switches back to the access you chose and starts the work.
- Claude's plan shows in full on its own plan card. **Go with this plan** leaves plan mode and starts the work; **Keep planning** asks Claude to wait for what you want changed. The inbox and the floating window show the plan too.
- Question cards show each question's header and each option's description.
- To-do lists from Claude, Codex, DeepSeek and other ACP islands show as one checklist per turn, with finished items struck through.

**Group chat on Life Island.**

- A lounge where your islands' characters chat with you and with each other: several groups, @ mentions, persona cards in all eight languages, and a sleepy mood when an island's quota runs low.
- **Share as image** saves the messages you tick as a picture on this computer, with file paths masked and the character credit added.
- Members are your real CLIs: Claude, Codex, Antigravity or DeepSeek. Each starts in an empty folder at its lowest thinking level and cannot run tools, but every line still costs tokens; a Claude member's line is about 580.
- An island can bring its family into the chat, each member on its own model.

**Life on the islands.**

- Light that follows the time of day, rain, snow and petals, a mailbox that glows while approvals wait, idle habits for each character, small props, and cloud rides between idle islands.
- Life coins earned from real results, seven achievements, and a shop with gifts and island decor.
- The work chronicle has one journal line per day. It stays on this computer and exports as Markdown.
- New characters: Terra, Luna, Sonnet, Haiku and Neon. An island's figure follows the model it runs, its own or the CLI's default, so a newer version of the same model keeps its character. You can still pick one by hand.

**Safer when something goes wrong.**

- When a CLI crashes in the middle of a turn, the next turn resumes the same session. Checked with the real Claude Code, Codex, Antigravity and DeepSeek CLIs.
- Each island shows the CLI version it runs, with a quiet note when it is newer than the version CoopLand was last checked with. Codex islands warn when Codex does not know the chosen model: it then runs on generic settings and can spend about three times the tokens.
- DeepSeek (dsh) reports no tokens. Its turns show an estimate, "about N input tokens (estimate)", which stays out of the totals and costs.
- Claude islands get the worker memory switch that Codex islands have: their workers can leave Claude Code's auto memory alone.
- Restores, the notes about other conversations' changes, and verification go by each worktree's own folder, so work in the main folder does not hold up or mark a worktree, and the other way round.
- When a CLI exits abnormally, CoopLand shows its last error line.

**Backup before upgrading.** The first time 1.4.0 opens a data folder that 1.3.0 used, it copies `settings.json` and `state.json` to `backup-1.3` in the data folder before it writes anything. 1.3.0 cannot open the settings that 1.4.0 saves. An existing backup is never overwritten. A data folder from 1.2.x still gets `backup-1.2`, as in 1.3.0.

To go back to 1.3.0:

1. Quit CoopLand 1.4.0 from the tray menu, so that it is not still running in the background.
2. Copy `settings.json` and `state.json` from `backup-1.3` into the data folder, replacing the two files there.
3. Open CoopLand 1.3.0.

Conversations started and settings changed in 1.4.0 are not in the backup, so 1.3.0 does not show them. Turns that 1.4.0 added to older conversations stay readable in 1.3.0, and you can keep chatting in them. Group chats, life coins and the journal are kept in their own files and come back when you upgrade again. If you upgrade again later, the existing backup is kept as it is.

**Download:** Pick the zip for your system from this release and compare its SHA-256 with the value below or with `SHA256SUMS.txt`.

- Windows: run `Get-FileHash .\CoopLand-1.4.0-win-x64.zip -Algorithm SHA256` in PowerShell. Extract the whole folder and open `CoopLand.exe`.
- macOS: run `shasum -a 256 CoopLand-1.4.0-mac-arm64.zip` (or `-mac-x64.zip`) in Terminal. Unzip, move `CoopLand.app` to Applications if you like, and open it.

Data is stored in `%APPDATA%\CoopLand` on Windows and `~/Library/Application Support/CoopLand` on macOS unless you move it.

<!-- archive:start -->
Size: 129422926 bytes  
SHA-256: `3e2e89b1bb714c5712462ba9eb080cb172ad70a0860832e8edf44a8f56c4ac6c`
<!-- archive:end -->

**Before you run:** Windows 10/11 x64, or macOS 12 or later. Neither build is signed, so SmartScreen or Gatekeeper warns on first launch, and Windows shows the publisher as unknown. Neither updates itself.

---

## 碼嶼 1.4.0 · Windows x64 · macOS 預覽版

1.4.0 的重點是：換島接手不用重講、看得到 agent 改了什麼，還有島上的生活。碼嶼也有了自己的圖示：碼頭島上的 Fable 和 Astra。Windows 的工作管理員也會顯示 CoopLand 1.4.0。模式切換鈕的「AGENT」改名為「工作」，各語言都有翻譯。側欄把空間留給對話：額度明細收成一行，只有用到 70% 以上或用完的島會一直顯示。

**看得到改了什麼**：

- 對話旁的「檔案」會打開唯讀的專案檢視：有篩選和「只看改過的」的檔案樹，每個檔案都有行號，並標出新增、修改和刪除的行，可以看整段對話或單一回合。資料來自碼嶼自己的檢查點，不會讀專案的 `.git`。
- **驗證**（設定新增「專案」分頁）：每個專案可以設一條驗證指令和逾時時間。分工或協作工作者結束一個回合時，碼嶼會在專案資料夾執行它，記下結束碼、花的時間和輸出的最後一段。分工要通過驗證才算完成；工作者的回報會寫明驗證沒過，並附上輸出。在任何對話按「驗證」都能直接執行。

**更好讀**：新安裝預設白底黑字，島嶼綠和黑底白字仍可在設定裡選。批准卡和提問卡改成一般卡片加一條琥珀色提示條，不再是黃底黃字，「允許」也改成醒目的主要按鈕。

**工作者**：新工作者預設沿用主對話的權限，從對話或側欄的分組都能在兩邊切換。你可以直接在主對話批准，也可以選「這個工作者接下來的命令都允許」，有風險的命令仍會問你。

**任務**：

- **獨立工作區**（git 專案，每份分工自己選）：這份分工在碼嶼資料夾裡自己的 git worktree 和分支上做。你按「合併到專案資料夾」同意後，改動才會進到專案。碼嶼會先建一個檢查點，而且只改工作中的檔案，不會暫存也不會提交。只要有一個檔案衝突，就整批都不套用，並列出衝突的檔案。
- 獨立工作區和專案共用 `node_modules`。在裡面執行安裝指令時會先問你，並說明這會改到專案本身的套件。
- **「分工 A 接下來的命令都允許」**：這次嘗試剩下的一般命令不再逐條詢問。刪除、`git push`、憑證、安裝、下載、寫到專案外、`sudo`，以及在專案外執行的命令，照樣會問你。
- 協調者知道哪些島每個命令都要你批准（Antigravity、DeepSeek），只讀的掃描會優先派給其他島。

**換島接手**：

- 接力的整串會顯示成一段對話：前面幾座島的回合留在撕開的紙痕上方，接手說明收在裡面。側欄只有一列，排著每座島的頭像；每個回合顯示它用的模型對應的角色。
- 接手說明會帶上你所有的訊息，包括回合進行中你補充的話。訊息太多時從中間省略，並寫明省略了幾則。失敗指令和沒通過的驗證，也會附上最後 40 行輸出。
- 接手說明不夠時，接手的島可以用一個唯讀工具，一頁一頁讀原本那段對話。只有接手的對話拿得到這個工具。

**斜線指令和壓縮**：

- 在輸入框打 `/` 會出現指令選單，每個指令附一行說明。每座島都先列同一份通用指令（compact、plan、goal、review、init、context、model、effort、permissions、clear、handoff），後面再接這個 CLI 自己的指令：Claude 的指令和 Skills、Antigravity 送來的清單，以及 Codex 的指令。↑↓ 選擇，Tab 或 Enter 填入，Esc 關閉。碼嶼會把指令原樣交給 CLI，不檢查這座島支不支援，選單上也會寫明。
- `/model`、`/effort`、`/permissions` 會打開碼嶼的「選項」，`/clear` 會提示你按「＋ 新對話」，`/handoff` 會打開交接視窗。
- CLI 壓縮上下文時（它自己觸發，或你打了 `/compact`），島會顯示「整理上下文中…」，不會被當成卡住。壓縮完，對話裡會出現一條分隔線，寫著壓縮前後的 token 數，Claude 的摘要收在裡面。
- 上下文用到 70% 起，狀態列會顯示用了多少。到 80% 且回合結束後，會出現一條提示，可以選「壓縮」或「交接給新對話」。碼嶼不會自己去壓縮。

**計畫、提問和待辦清單**：

- Codex 規劃模式：送出前選「規劃」，Codex 只讀不改，有問題會用提問卡問你，計畫放在獨立的卡片上。按「照這個計畫做」會切回你選的權限，開始動手。
- Claude 的計畫會完整顯示在自己的計畫卡上。按「照這個計畫做」會離開規劃模式、開始動手；按「繼續規劃」則請 Claude 先停下來，等你說要改哪裡。收件匣和浮窗也看得到計畫。
- 提問卡會顯示每題的標題，以及每個選項的說明。
- Claude、Codex、DeepSeek 和其他 ACP 島的待辦清單，每個回合顯示成一張勾選清單，做完的項目會劃線。

**生活島的群聊**：

- 你各座島的角色在同一個休息室裡和你、也彼此聊天：可以開好幾個群組、用 @ 點名，角色卡有 8 種語言；某座島的額度快用完時，它會開始想睡。
- 「分享成圖片」把你勾選的訊息存成一張圖，只存在這台電腦。檔案路徑會被遮掉，並附上角色的出處。
- 成員就是你真的 CLI：Claude、Codex、Antigravity 或 DeepSeek。每位都在空資料夾裡、用最低的思考等級啟動，不能使用工具，但每句話照樣花 token；Claude 成員一句大約 580。
- 島可以帶自己的家族成員一起聊，每位用自己的模型。

**島上的生活**：

- 光線跟著時間變化，會下雨、下雪、飄花瓣；有批准在等時信箱會發光。每個角色有自己的閒暇習慣，島上有小擺設，閒著的島之間會乘雲互相拜訪。
- 真的做出成果時會得到生活幣，有 7 個成就，商店可以買禮物和島上擺設。
- 工作編年每天有一格手記，只存在這台電腦，可以匯出成 Markdown。
- 新角色：Terra、Luna、Sonnet、Haiku、Neon。島的角色跟著它用的模型走（島自己設的，或 CLI 的預設），所以同一個模型出了新版本，角色也不會變。照樣可以自己挑。

**出狀況時更安心**：

- CLI 在回合中途當掉時，下一個回合會接回同一個工作階段。已用真的 Claude Code、Codex、Antigravity 和 DeepSeek CLI 確認過。
- 每座島會顯示它用的 CLI 版本；比碼嶼最後驗證過的版本新時，會安靜地提示一句。Codex 不認得你選的模型時，Codex 島會提醒你：這時它會用通用設定執行，token 可能多花約三倍。
- DeepSeek（dsh）不回報 token，它的回合改顯示估算：「輸入約 N token（估算）」。估算不計入總數，也不換算成錢。
- Claude 島也有 Codex 島那樣的工作者記憶開關：可以讓它的工作者不動 Claude Code 的自動記憶。
- 還原、「其他對話也改過」的提示和驗證，都只看各個工作區自己的資料夾。主資料夾裡的工作不會擋住或標記獨立工作區，反過來也一樣。
- CLI 異常結束時，碼嶼會顯示它最後一行錯誤訊息。

**升級前自動備份**：1.4.0 第一次開啟 1.3.0 用過的資料夾時，會在寫入任何東西之前，把 `settings.json` 和 `state.json` 複製到資料夾裡的 `backup-1.3`。1.3.0 打不開 1.4.0 存的設定。已經有備份時不會覆蓋。1.2.x 的資料夾照舊會備份到 `backup-1.2`，和 1.3.0 一樣。

想回到 1.3.0 時：

1. 從系統匣選單結束碼嶼 1.4.0，確認它沒有留在背景執行。
2. 把 `backup-1.3` 裡的 `settings.json` 和 `state.json` 複製回資料夾，取代原本的兩個檔案。
3. 開啟碼嶼 1.3.0。

1.4.0 新開的對話和改過的設定不在備份裡，所以 1.3.0 看不到。1.4.0 在舊對話裡多出的回合，1.3.0 照樣讀得到，也能接著聊。群聊、生活幣和手記存在各自的檔案裡，之後再升級時都會回來。之後再升級時，原本的備份會保留不動。

**下載**：從本頁下載對應系統的 zip，和下方數值或 `SHA256SUMS.txt` 比對 SHA-256。

- Windows：在 PowerShell 執行 `Get-FileHash .\CoopLand-1.4.0-win-x64.zip -Algorithm SHA256`。完整解壓縮後，開啟 `CoopLand.exe`。
- macOS：在「終端機」執行 `shasum -a 256 CoopLand-1.4.0-mac-arm64.zip`（Intel 版是 `-mac-x64.zip`）。解壓縮後，可以先把 `CoopLand.app` 移到「應用程式」再開啟。

沒有搬移的話，資料在 Windows 存在 `%APPDATA%\CoopLand`，在 macOS 存在 `~/Library/Application Support/CoopLand`。

<!-- archive:start -->
大小：129422926 位元組  
SHA-256: `3e2e89b1bb714c5712462ba9eb080cb172ad70a0860832e8edf44a8f56c4ac6c`
<!-- archive:end -->

**執行前須知**：支援 Windows 10／11 x64，以及 macOS 12 以上。兩個版本都沒有簽章，第一次開啟時 SmartScreen 或 Gatekeeper 會提醒，Windows 也會把發行者顯示成「未知」。程式不會自動更新。
