# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand brings your AI coding assistants into one desktop window. Ask Claude Code to build a page and Codex to check it, without copying replies between chats.

**Download 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS preview: [Apple silicon](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![A chat about a seaside walk beside Claude Code’s pixel-art room](docs/images/island-chat.png)

## From a chat to a finished file

**Compare ideas.** Should a seaside walking guide start with a map or directions? At a **Roundtable**, two or three models propose layouts independently, then review each other’s ideas anonymously. You choose.

**Split the work.** Choose **Turn into task** in the chat menu. One assistant maps the walk from the café to the lighthouse. Another checks that the ramp is easy to spot on a phone.

**Find the file.** Set `seaside-walk.html` as the final product. When it’s ready, click **Results** to reveal it in its folder.

## Back on the islands

Each assistant has an island. When one needs an answer or your approval, the mailbox on the dock lights up.

Visit the **Town square** and add a park bench. You might catch two residents reading there after work. Pick from 58 looks for the 20 residents.

<p align="center"><img src="docs/images/pixel-islands.png" width="680" alt="Pixel-art islands and their residents around a shared dock"></p>

## Get started

1. Install and sign in to **one** command-line tool (CLI), such as Claude Code, Codex, Antigravity or DeepSeek Harness. Your provider’s charges and limits apply.
2. Extract the whole ZIP. Open `CoopLand.exe` on Windows 10/11 x64 or `CoopLand.app` on macOS 12 or later.
3. Pick an assistant on the welcome screen. Visit its island and choose a project folder to start chatting.

**Upgrading?** Quit CoopLand and back up the entire data folder before opening the new version.

<details>
<summary>Verify the ZIP, choose a Mac build or add more assistants</summary>

Before extracting, compare the ZIP’s SHA-256 with the [release notes](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0). If it doesn’t match, don’t run it. On a Mac, open **About This Mac**: choose Apple silicon for an M-series chip or Intel for an Intel processor.

Windows builds are unsigned and may trigger SmartScreen. The Mac previews are signed ad hoc, without an Apple Developer ID or notarization. macOS may block the first launch. Mac testing has been on GitHub’s runners only.

CoopLand checks installed CLI versions. It doesn’t install tools or verify your login during that scan. If it misses a CLI, enter its full path under **Island settings**. On macOS, CoopLand also checks your login shell’s `PATH`.

**Add island** lists more tools, including Gemini CLI, Qwen Code, Qoder CLI, OpenCode, Kiro CLI, Kimi Code and Grok Build. You can switch between eight interface languages in settings.

[Get updates](https://github.com/johnSaunders99/CoopLand/releases/latest) manually. Find your active folder under **Island settings → Data and storage**. The defaults are `%APPDATA%\CoopLand` on Windows and `~/Library/Application Support/CoopLand` on macOS. Extract new versions separately and keep the old app until you’re ready to switch.

</details>

<details>
<summary>What gets shared, what costs tokens and who can edit files</summary>

CoopLand stores chats and settings locally, sends no telemetry and doesn’t read or store your CLI credentials. To use DeepSeek, GLM or Kimi through Claude Code, put your own API key in that island’s separate settings file. CoopLand doesn’t read it.

Island collaboration listens only on `127.0.0.1` for CoopLand chats. At a roundtable, each participant gets the question and context, shares proposals for review and uses its own quota. Group chat also uses tokens. The residents’ diary stays on this device and out of model requests.

An assistant can send your prompts and project context to its provider. **Results** only reveals the file in its folder. It never runs it.

The usage ledger totals only the costs reported by the CLI. A missing quota reading doesn’t mean you’ve run out.

Check permissions before assigning work. An assistant can change files and run commands. **Turbo** automatically approves requests in that conversation. If you use Antigravity with AI Pro, check the terms of your plan.

With Git installed, checkpoints let you compare edits and preview a restore without adding commits to your project’s history.

</details>

<details>
<summary>Build from source and run tests</summary>

With Node.js 24 or later, run `npm ci`, `npm run build` and `npm start` in the project folder. On Windows, you can use the [launcher](啟動碼嶼.cmd) after `npm ci`.

`npm test` runs unit tests, `npm run e2e` tests desktop flows and `npm run l10n` checks translations. Tests use fake providers. To build a ZIP, run `npm run pack:win` on Windows or `npm run pack:mac` on a Mac.

</details>

## Art and license

The CoopLand source code is [MIT licensed](LICENSE). Some character artwork is for noncommercial use only, and some adaptations must be shared under the same terms. See [artwork credits and terms of use](src/renderer/assets/island/CREDITS.md), including the attribution for [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Character design reference: 小叶子XIYZ (Bilibili); art and production: 喵了个猫了个咪了个猫.
