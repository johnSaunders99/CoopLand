# CoopLand · 碼嶼

CoopLand brings Claude Code, Codex, Antigravity, DeepSeek and other coding agents into one Windows desktop app. Each agent is a pixel-art island with a room of its own. Chat with one island at a time, or open the full workbench to run several agents together.

[Download for Windows x64](https://github.com/johnSaunders99/CoopLand/releases/latest) · [繁體中文](#繁體中文)

![The island view shows Codex, Claude and Antigravity around a shared dock.](docs/images/pixel-islands.png)

![Island mode: Claude Code's room on the left, a plain chat on the right.](docs/images/island-chat.png)

### First run

1. On Windows 10 or 11 **x64**, install and sign in to Claude Code, Codex (the CLI bundled with the ChatGPT desktop app) or Antigravity. CoopLand does not read or store keys or sign-in credentials.
2. Download `CoopLand-1.1.0-win-x64.zip` from the [latest release](https://github.com/johnSaunders99/CoopLand/releases/latest). Compare its SHA-256 with the release notes, extract the **whole folder**, then open `CoopLand.exe`. The executable is unsigned; Windows SmartScreen may warn on first launch.
3. On first launch CoopLand opens on the islands and checks which agents are installed. It only runs `--version`. Pick the ones you want, and each becomes an island.
4. Click an island to open its room and chat beside it. The first message asks for a project folder. If a CLI is not detected, set its executable path in **Island settings**. Conversations and settings live in `%APPDATA%\CoopLand` by default, not beside the executable.

### At your desk

- **Island mode and AGENT mode.** A switch at the top changes between a plain chat with one island beside its room, and the full workbench with projects, threads, the assignment board and statistics. Switching keeps the conversation you have open.
- **Rooms.** Subagents walk into the island's room, work at a desk, hand their report to the main character and leave. Background commands run as machines. Click a character or machine to see what it is doing, open its card or stop it. Rooms follow the island's theme, or you can pick one.
- **Background work and subagents.** Claude and Codex subagents and background commands show as live cards, with their own tokens and a stop button where the CLI supports it.
- **Featured agents.** Claude Code, Codex, Antigravity and DeepSeek. DeepSeek runs through Claude Code with your own API key.
- **More agents.** **+ Add island** lists Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code and Grok Build over ACP, plus DeepSeek, GLM and Kimi through Claude Code. CoopLand checks the installed version and links to the official install steps; it never installs a CLI for you.
- **Conversations.** Keep threads from different CLIs under the same project. Resume a thread, review a proposed action, or stop a turn without switching terminals.
- **Assignment board.** Split a task across islands and set dependencies before dispatch. Watch live token counts per assignment and for the task as a whole.
- **Attention inbox.** Quiet thinking, a slow command and a possible stall are different states. The inbox and Windows notifications surface approvals, questions and work that needs a look.
- **Quotas and costs.** Check reported limits before dispatch and review completed turns in the usage ledger. CLI-reported costs, estimates and unpriced turns are kept distinct.
- **Shadow Git checkpoints.** Compare before and after a turn and preview a restore before applying it. Snapshots live in CoopLand’s data folder, not in the project’s Git history.
- **Island view.** Characters change activity as their agents work, wait or finish. Select an island to follow its work.
- **Floating islands.** Keep a compact view on your desktop while another window has focus. Handle an approval there without reopening the full board.
- **Statistics and timeline.** Use daily totals and breakdowns by island or model to find where tokens went. The task timeline shows when assignments ran and when they waited.
- **Delivery receipts.** A report or handoff with uncertain delivery is not sent again automatically after a restart. Review the receipt and decide whether to resend.
- **Five languages.** Switch between Traditional Chinese, Simplified Chinese, English, French and German in settings.

![An assignment board with a token breakdown and execution timeline.](docs/images/assignment-board.png)

### Privacy and limits

CoopLand runs locally with no telemetry. It starts your installed CLIs and reads their output; each CLI still uses its own provider connection. A DeepSeek, GLM or Kimi island gets its own Claude Code settings file; you paste the key there, and CoopLand never reads it. CoopLand reads the project’s Git repository without writing to it. Applying a restore changes the working files you approve.

Windows x64 is the only supported platform. The executable retains the Electron icon, and there is no automatic updater. The app flags a potential terms-of-service risk when signing in to Antigravity with AI Pro.

### From source

Install Node.js 18.16 or later. In the project folder run `npm ci`, then double-click `啟動碼嶼.cmd`, or run `npm run build` followed by `npm start`. For development, use `npm test` for unit tests, `npm run e2e` for desktop flows and `npm run l10n` for language checks. Tests use fake providers, not real agent CLIs or model services.

### Art and license

CoopLand is [MIT licensed](LICENSE). The islands and characters were generated with GPT Image in the style of [meow-ai-arena](https://github.com/chen-006/meow-ai-arena), then post-processed into pixel art. [Full art credits and MIT notice](src/renderer/assets/island/CREDITS.md).

> Character design reference: 小叶子XIYZ (Bilibili); art and production: 喵了个猫了个咪了个猫.

---

## 繁體中文

碼嶼讓 Claude Code、Codex、Antigravity、DeepSeek 和其他寫程式的 agent 在同一個 Windows 桌面 App 裡協同工作。每個 agent 都是一座像素浮島，島上有自己的房間。平常可以跟一座島聊天，需要時再打開完整工作台，讓多個 agent 一起做事。

### 第一次開啟

1. 使用 Windows 10／11 **x64**。先在本機安裝並登入 Claude Code、Codex（ChatGPT 桌面 App 隨附的 CLI）或 Antigravity。碼嶼不讀取、不保存金鑰或登入資料。
2. 從[最新發佈頁](https://github.com/johnSaunders99/CoopLand/releases/latest)下載 `CoopLand-1.1.0-win-x64.zip`，比對發佈說明的 SHA-256，**完整解壓縮**後開啟 `CoopLand.exe`。執行檔未簽章，第一次開啟時，Windows SmartScreen 可能會提醒你。
3. 第一次開啟時，碼嶼會先進島嶼，檢查本機裝了哪些 agent（只執行 `--version`）。勾選想要的，每個都會變成一座島。
4. 點一座島，打開它的房間，就能在旁邊聊天。第一則訊息會請你選工作資料夾。若找不到 CLI，可在「島設定」指定執行檔路徑。對話與設定預設存在 `%APPDATA%\CoopLand`，不在執行檔旁邊。

### 工作時能做什麼

- **島嶼模式和 AGENT 模式。** 視窗頂端的切換鈕：一邊是在房間旁跟一座島普通地聊天，另一邊是完整工作台，包括專案、對話列表、分工看板和統計。切換時會保留目前的對話。
- **房間。** 子代理會走進島上的房間，在桌前工作，把回報交給主代理再離開。背景指令變成房裡運轉的機器。點角色或機器，可以看它在做什麼、打開它的卡片或停止它。房間跟著島的主題，也可以自己挑。
- **背景工作和子代理。** Claude 和 Codex 的子代理、背景指令都會即時顯示成工作卡，有自己的 token。CLI 支援停止的話，也有停止鈕。
- **主打四家。** Claude Code、Codex、Antigravity、DeepSeek。DeepSeek 經 Claude Code 接入，用你自己的 API key。
- **更多 agent。** 「＋ 新增島」列出 Gemini CLI、Qwen Code、OpenCode、Kiro、Kimi Code、Grok Build（走 ACP），以及經 Claude Code 接入的 DeepSeek、GLM、Kimi。碼嶼只檢查本機安裝的版本，並附上官方安裝說明；不會替你安裝任何 CLI。
- **統一對話。** 不同 CLI 的對話串都歸在同一個專案下。不必切換終端機，就能接續對話、審閱操作或停止回合。
- **蜂群分工看板。** 把任務拆給多座島，先指定哪些分工要等前一項完成，再派工。看板即時顯示各分工與整個任務的 token 用量。
- **等待、卡住與收件匣。** 安靜思考、指令耗時與疑似卡住會分開標示。需要批准、回答或查看時，可從「需要你」收件匣與 Windows 通知得知。
- **額度、費用與帳本。** 派工前看供應者回報的額度，完成後逐回合對帳。CLI 回報的金額、估算金額與未定價回合分開顯示。
- **影子 Git 檢查點。** 比對回合前後的改動，還原前先預覽。快照存在碼嶼自己的資料夾，不寫入專案的 Git 歷史。
- **島嶼視圖。** 角色會隨著工作、等待與完成切換動作；點選浮島即可查看進度。
- **桌面浮窗小島。** 切到其他視窗也能看到精簡版小島；收到批准請求時，不必回到完整看板。
- **統計與時間軸。** 從每日用量、各島和各模型的統計找出 token 花在哪裡；任務時間軸則顯示每份分工何時執行、何時等待。
- **回報只送一次。** 若重開後無法確認回報或接力是否送達，碼嶼不會自動補送。先查看回執，再決定是否重送。
- **五種介面語言。** 可在設定切換繁體中文、簡體中文、英文、法文與德文。

![島嶼模式：左邊是 Claude Code 的房間，右邊直接聊天。](docs/images/island-chat.png)

![統計頁：每日用量、各島與模型的 token 分布。](docs/images/usage-statistics.png)

![桌面浮窗：兩座小島待命，右側可開啟收件匣。](docs/images/desktop-islands.png)

### 隱私與已知限制

碼嶼在本機執行，沒有遙測。它啟動已安裝的 CLI 並讀取輸出；各 CLI 仍會連線至自己的供應者。DeepSeek、GLM、Kimi 島各有一份自己的 Claude Code 設定檔，金鑰由你貼進去，碼嶼不會讀取。碼嶼對專案的 Git 儲存庫只讀；只有在你確認還原時，才會改動選定的工作檔案。

目前只支援 Windows x64。執行檔沿用 Electron 圖示，沒有自動更新。Antigravity 使用 AI Pro 登入可能有服務條款風險，App 內有提醒。

### 從原始碼啟動與開發

安裝 Node.js 18.16 以上版本，在專案資料夾執行 `npm ci`，然後雙擊 `啟動碼嶼.cmd`；也可以依序執行 `npm run build`、`npm start`。開發時用 `npm test` 跑單元測試、`npm run e2e` 跑桌面流程、`npm run l10n` 檢查語系。測試只用假供應者，不呼叫真正的 agent CLI 或模型服務。

### 美術與授權

碼嶼採 [MIT 授權](LICENSE)。浮島與角色參考 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 的風格，由 GPT Image 生成後再做像素後製。[完整美術署名與 MIT 條文](src/renderer/assets/island/CREDITS.md)。

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
