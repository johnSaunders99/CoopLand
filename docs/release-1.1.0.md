## CoopLand 1.1.0 · Windows x64

**Island mode and AGENT mode.** A switch at the top of the window changes between two ways of working:
- **Island mode:** click an island to open its room, with a chat panel beside it. It works like a plain chat with one agent. Approvals, questions and the stop button stay in the panel.
- **AGENT mode:** the full workbench, with projects, threads, the assignment board, statistics and the inbox.

Switching keeps the conversation you have open. A new data folder starts in island mode; data from 1.0 opens in AGENT mode.

**First run.** On first launch CoopLand opens on the islands and checks this computer for agents. It only runs `--version`. Pick the ones you want, and each becomes an island.

**Featured agents:** Claude Code, Codex, Antigravity and DeepSeek. DeepSeek runs through Claude Code with your own DeepSeek API key. You paste the key into that island's settings file; CoopLand never reads it. Every other agent is listed under **More agents**.

**Rooms.** Every island has a room:
- **Subagents** walk in, work at a desk, hand their report to the main character and walk out.
- **Background commands** run as machines in the room.
- **Clicks:** click a character or machine to see what it is doing, open its card or stop it.
- **Idle:** idle characters drink tea, read and stretch.
- **The dock** is a shared lounge.

Main and subagent characters: Claude = Fable / Opus, Codex = Astra / Sol, Antigravity = Gemini / small Gemini, DeepSeek = DeepSeek / small DeepSeek.

**New art.** There are two new islands, an ocean reef and a tech lab, and five themed rooms: treehouse, snow cabin, cherry-blossom tea room, ship cabin and tech lab. A room follows its island's theme, or you pick one in the island settings.

**Background work and subagents.** Subagents and background commands from Claude and Codex appear as live cards. A strip above the conversation and an overview in the sidebar list them. They keep reporting after the turn ends, and their tokens count toward the turn.

**Windows:**
- Threads can be archived or deleted from the thread menu or with a right click.
- Antigravity quota shows its two model groups.
- Idle Claude processes and event history use less memory.

**Portable:** Download `CoopLand-1.1.0-win-x64.zip` from this release. In PowerShell, run `Get-FileHash .\CoopLand-1.1.0-win-x64.zip -Algorithm SHA256` and compare the result with the value below. Extract the whole folder and open `CoopLand.exe`. Data is stored in `%APPDATA%\CoopLand` by default; data from 1.0 opens as is.

<!-- archive:start -->
Size: 127213508 bytes  
SHA-256: `f04efe10d9a9b3f7c1e4ee54c2fba3dbb366173ee7806d1b07ba9798de378e96`
<!-- archive:end -->

**Before you run:** Windows 10/11 x64 only. The executable is unsigned, so SmartScreen may warn on first launch. It uses the Electron icon and does not update itself.

---

## 碼嶼 1.1.0 · Windows x64

**島嶼模式和 AGENT 模式**：視窗頂端有切換鈕，可以在兩種用法之間切換：
- **島嶼模式**：點一座島，打開它的房間，旁邊就是對話，像跟一個 agent 普通地聊天。批准、提問和停止鈕都在對話裡。
- **AGENT 模式**：完整的工作台，包括專案、對話列表、分工看板、統計和收件匣。

切換時，目前開著的對話會保留。新的資料夾從島嶼模式開始，1.0 的資料照舊從 AGENT 模式開始。

**第一次開啟**：碼嶼先進島嶼，檢查這台電腦裝了哪些 agent，只執行 `--version`。勾選想要的 agent，每個都會變成一座島。

**主打四家**：Claude Code、Codex、Antigravity、DeepSeek。DeepSeek 經 Claude Code 接入，用你自己的 DeepSeek API key。金鑰由你貼進那座島的設定檔，碼嶼不會讀取。其他 agent 都放在「更多 agent」裡。

**房間**：每座島都有一間房：
- **子代理**：走進來在桌前工作，把回報交給主代理，再走出去。
- **背景指令**：變成房裡運轉的機器。
- **點擊**：點角色或機器，可以看它在做什麼、打開它的卡片或停止它。
- **閒著時**：角色會喝茶、看書、伸懶腰。
- **碼頭**：大家共用的交誼廳。

主代理和子代理的角色：Claude 是 Fable／Opus，Codex 是 Astra／Sol，Antigravity 是 Gemini 大／小，DeepSeek 是 DeepSeek 大／小。

**新美術**：新增海洋潟湖、科技平台兩座島，以及樹屋、雪屋、櫻花茶室、船艙、科技實驗室五間主題房。房間會跟著島的主題，也可以在島設定裡自己挑。

**背景工作和子代理**：Claude 和 Codex 的子代理、背景指令都會即時出現成工作卡。對話上方有一條「工作中」，側欄有總覽。回合結束後它們照常回報，token 也算進發起它們的回合。

**Windows**：
- 對話可以從選單或右鍵封存、刪除。
- Antigravity 額度分兩組模型顯示。
- 閒置的 Claude 程序和事件記錄更省記憶體。

**免安裝版**：從本頁下載 `CoopLand-1.1.0-win-x64.zip`。在 PowerShell 執行 `Get-FileHash .\CoopLand-1.1.0-win-x64.zip -Algorithm SHA256`，和下方的數值比對。完整解壓縮後，開啟 `CoopLand.exe`。資料預設存在 `%APPDATA%\CoopLand`，1.0 的資料可以直接沿用。

<!-- archive:start -->
大小：127213508 位元組  
SHA-256: `f04efe10d9a9b3f7c1e4ee54c2fba3dbb366173ee7806d1b07ba9798de378e96`
<!-- archive:end -->

**執行前須知**：僅支援 Windows 10／11 x64。執行檔未簽章，第一次開啟可能出現 SmartScreen 提醒。執行檔沿用 Electron 圖示，也不會自動更新。
