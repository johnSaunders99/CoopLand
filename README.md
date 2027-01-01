# CoopLand · 碼嶼

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand brings Claude Code, Codex, Antigravity, DeepSeek and other coding agents into one desktop app for Windows, with a preview for macOS. Each agent lives on a pixel-art island with a room of its own. Chat with one island at a time, let islands hand work to each other, or open the workbench and split a task across several agents.

**[Download for Windows x64 or macOS (preview)](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Codex, Claude and Antigravity islands around a shared dock.](docs/images/pixel-islands.png)

## Why CoopLand

- **Your agents, side by side.** Use the CLIs you already have installed and signed in to. CoopLand starts them and shows their work. It never stores your keys.
- **Islands that work together.** An agent can hand a job to another island, wait for the result and carry on. You approve every handoff.
- **See where the tokens go.** Track token counts by turn, assignment and island in the usage ledger. Quota readings are available only when the provider reports them.
- **Know when you are needed.** Approvals, questions and possible stalls reach you in one inbox and as system notifications.

## Get started

1. Use Windows 10 or 11 **x64**, or macOS 12 or later on Apple silicon or Intel (preview). Install and sign in to at least one agent: Claude Code, Codex (the CLI bundled with the ChatGPT desktop app), Antigravity or DeepSeek Harness.
2. Download the zip for your system from the [1.5.0 release](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0) and compare its SHA-256 with the release notes. Upgrading? Quit CoopLand and back up your entire data folder before opening the new version.
   - **Windows:** extract the **whole folder** of `CoopLand-1.5.0-win-x64.zip` and open `CoopLand.exe`. The executable is unsigned, so SmartScreen may warn on first launch.
   - **macOS:** unzip `CoopLand-1.5.0-mac-arm64.zip` (Apple silicon) or `CoopLand-1.5.0-mac-x64.zip` (Intel) and open `CoopLand.app`. The macOS preview is signed ad hoc, without an Apple Developer ID or notarization. macOS may block the first launch. CoopLand reads `PATH` from your login shell, so it finds CLIs installed with Homebrew, npm or the official install scripts.
3. On first launch CoopLand checks which agents are installed. It only runs `--version`. Pick the ones you want, and each becomes an island.
4. Click an island to open its room and chat beside it. The first message asks for a project folder. If a CLI is not found, set its executable in **Island settings**.

Conversations and settings are stored in `%APPDATA%\CoopLand` on Windows and `~/Library/Application Support/CoopLand` on macOS, not beside the app. To keep them on another drive, use **Change location…** under **Island settings › Data & storage**. Checkpoints are cleaned up automatically after 30 days or 2048 MB per project; both limits can be changed.

## Features

### Islands and rooms

![Island mode: Claude Code's room on the left, the chat on the right.](docs/images/island-chat.png)

- **Island mode and Work mode.** One switch moves between a plain chat beside an island's room and the full workbench with projects, threads, the task board and statistics. The conversation you have open stays open.
- **Rooms.** Subagents walk into the room, work at a desk, hand their report to the main character and leave. Background commands run as machines. Click a character or a machine to see what it is doing, open its card or stop it. Each room follows its island's theme, or you can pick one.
- **Island collaboration.** An agent can start a worker on another island, wait for its result and continue. The approval card shows both islands, the model, effort, access and the full prompt. The **Collaborate** menu has four templates: Handoff, Second opinion, Panel review and Iterate until passing. While the work is out, the worker visits the parent's room, and a paper plane brings the report back.
- **Desktop islands.** Turn them on to keep a compact strip of islands on the desktop while you work in other windows. Answer an approval there without opening the main window.

### Agents and models

- **Featured agents.** Claude Code, Codex, Antigravity and DeepSeek. DeepSeek runs through DeepSeek Harness when it is installed, or through Claude Code with your own API key.
- **More agents.** **+ Add island** lists Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code and Grok Build over ACP, plus DeepSeek, GLM and Kimi through Claude Code. CoopLand checks the installed version and links to the official install steps. It never installs a CLI for you.
- **Model pickers.** Every island lists the models its CLI reports, with the efforts each model supports. Fetching the list sends no message.
- **Antigravity Turbo.** Turbo allows each step of one Antigravity conversation automatically and records every automatic approval in the conversation.
- **Background work and subagents.** Claude and Codex subagents and background commands show as live cards with their own token counts, and a stop button where the CLI supports one.

### Workbench

![A task board with a token breakdown and an execution timeline.](docs/images/assignment-board.png)

- **Conversations.** Threads from different CLIs sit together under the same project. Resume a thread, review a proposed action or stop a turn without switching terminals.
- **Task board.** Split a task across islands and choose which assignments wait for others. Live token counts show for each assignment and for the whole task.
- **Inbox.** Quiet thinking, a slow command and a possible stall are separate states. Approvals, questions and work that needs a look reach you in the inbox and as system notifications.
- **Shadow Git checkpoints.** Compare a project before and after a turn, and preview a restore before applying it. Snapshots live in CoopLand's data folder, not in your project's Git history.
- **Delivery receipts.** If CoopLand cannot confirm that a report or handoff arrived before a restart, it does not resend it automatically. Check the receipt, then decide.

### Usage and quotas

![Statistics: daily usage and tokens by island and model.](docs/images/usage-statistics.png)

- **Quotas and costs.** Check the limits each CLI reports before you dispatch, and review finished turns in the usage ledger. Costs reported by a CLI, estimates and unpriced turns are kept apart.
- **Statistics and timeline.** Daily totals and breakdowns by island and model show where the tokens went. The task timeline shows when each assignment ran and when it waited.

### Languages

The interface is available in Traditional Chinese, Simplified Chinese, English, French, German, Spanish, Japanese and Korean. On first launch it follows the system language, and you can change it at any time in settings.

## Privacy and limits

- CoopLand runs locally and sends no telemetry. It starts your installed CLIs and reads their output, and each CLI connects to its own provider.
- CoopLand does not read, store or extract keys or sign-in credentials, and it does not change any CLI's own settings files. DeepSeek, GLM and Kimi islands that run through Claude Code each get a settings file of their own. You paste the key there, and CoopLand never reads it.
- Island collaboration uses a local server that listens only on 127.0.0.1 and answers only CoopLand's own conversations.
- CoopLand reads your project's Git repository without writing to it. A restore changes only the working files you approve.
- Windows x64 is fully supported. The macOS build is a preview: it has been tested on GitHub's macOS build machines, not yet on a real Mac. Neither build updates itself. The app warns about a possible terms-of-service risk when you sign in to Antigravity with an AI Pro plan.

## Build from source

Install Node.js 24 or later. In the project folder run `npm ci`, then double-click `啟動碼嶼.cmd`, or run `npm run build` and then `npm start`.

For development, `npm test` runs the unit tests, `npm run e2e` the desktop flows and `npm run l10n` the language checks. Tests use fake providers and never call a real agent CLI or model service. `npm run pack:win` builds the portable Windows zip, and `npm run pack:mac` builds the macOS app zip on a Mac.

## Art and license

The CoopLand source code is [MIT licensed](LICENSE). Some character artwork is for noncommercial use only, and some adaptations must be shared under the same terms. See [artwork credits and terms of use](src/renderer/assets/island/CREDITS.md), including the attribution for [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Character design reference: 小叶子XIYZ (Bilibili); art and production: 喵了个猫了个咪了个猫.
