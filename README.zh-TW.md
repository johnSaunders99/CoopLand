# 碼嶼 CoopLand

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

碼嶼把 Claude Code、Codex、Antigravity、DeepSeek 和其他寫程式的 agent 放進同一個桌面 App，支援 Windows，另有 macOS 預覽版。每個 agent 住在一座像素浮島上，島上有自己的房間。你可以一次跟一座島聊天，讓島和島互相派工，也可以打開工作台，把一個任務拆給好幾個 agent 一起做。

**[下載 Windows x64 版或 macOS 預覽版](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Codex、Claude、Antigravity 三座島圍著共用的碼頭。](docs/images/pixel-islands.png)

## 為什麼用碼嶼

- **agent 都在同一個地方。** 直接用你已經安裝、登入好的 CLI。碼嶼負責啟動它們、顯示它們在做什麼，從不保存你的金鑰。
- **島和島可以合作。** agent 可以把工作派給另一座島，等結果回來再接著做。每次派工都要你批准。
- **token 花在哪裡一目了然。** 在用量帳本查看每個回合、每份分工和每座島用了多少 token。供應者有回報時，才會顯示額度讀數。
- **需要你的時候會叫你。** 批准、提問和疑似卡住，都會集中到收件匣，也會跳系統通知。

## 開始使用

1. 使用 Windows 10／11 **x64**，或 macOS 12 以上的 Apple 晶片或 Intel Mac（預覽版）。至少安裝並登入一個 agent：Claude Code、Codex（ChatGPT 桌面 App 隨附的 CLI）、Antigravity 或 DeepSeek Harness。
2. 從[1.5.0 發佈頁](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)下載符合你系統的 zip，和發佈說明比對 SHA-256。若是從舊版升級，請先結束碼嶼，完整備份「資料存放」中顯示的資料夾，再開啟新版。
   - **Windows：**把 `CoopLand-1.5.0-win-x64.zip` **完整解壓縮**後開啟 `CoopLand.exe`。執行檔未簽章，第一次開啟時 SmartScreen 可能會提醒你。
   - **macOS：**解壓縮 `CoopLand-1.5.0-mac-arm64.zip`（Apple 晶片）或 `CoopLand-1.5.0-mac-x64.zip`（Intel），開啟 `CoopLand.app`。macOS 預覽版只有臨時簽章，沒有 Apple Developer ID 簽章，也未經公證。首次開啟時，macOS 可能會阻擋程式。碼嶼會從你的登入 shell 讀取 `PATH`，所以找得到用 Homebrew、npm 或官方安裝腳本裝的 CLI。
3. 第一次開啟時，碼嶼會檢查本機裝了哪些 agent，只執行 `--version`。勾選想要的，每個都會變成一座島。
4. 點一座島，打開它的房間，就能在旁邊聊天。第一則訊息會請你選專案資料夾。找不到 CLI 的話，可以在「島設定」指定執行檔。

對話和設定在 Windows 存在 `%APPDATA%\CoopLand`，在 macOS 存在 `~/Library/Application Support/CoopLand`，不在 App 旁邊。想放到其他磁碟，可以在**島設定 › 資料存放**按**變更位置…**。檢查點超過 30 天，或每個專案超過 2048 MB，會自動清理；兩個上限都可以調整。

## 功能

### 島嶼和房間

![島嶼模式：左邊是 Claude Code 的房間，右邊是對話。](docs/images/island-chat.png)

- **島嶼模式和工作模式。** 一個切換鈕，一邊是在島的房間旁直接聊天，另一邊是完整工作台，有專案、對話列表、蜂群看板和統計。切換時，開著的對話會保留。
- **房間。** 子代理會走進房間，在桌前工作，把回報交給主代理再離開。背景指令會變成房裡運轉的機器。點角色或機器，可以看它在做什麼、打開它的卡片或停止它。房間跟著島的主題，也可以自己挑。
- **島際協作。** agent 可以在另一座島開一個 worker，等結果回來再接著做。批准卡會寫明兩座島、模型、強度、權限和完整提示。「協作」選單有四個範本：交接、第二意見、會審、做到過。派工期間，worker 會到父島的房間串門子，回報時由一架紙飛機送回去。
- **桌面小島。** 開啟後，切到其他視窗時桌面上也有一列精簡的小島。收到批准請求，直接在那裡處理，不必打開主視窗。

### agent 和模型

- **主打四家。** Claude Code、Codex、Antigravity、DeepSeek。裝了 DeepSeek Harness 就走它，否則經 Claude Code 接入，用你自己的 API key。
- **更多 agent。** 「＋ 新增島」列出走 ACP 的 Gemini CLI、Qwen Code、OpenCode、Kiro、Kimi Code、Grok Build，以及經 Claude Code 接入的 DeepSeek、GLM、Kimi。碼嶼只檢查本機安裝的版本，並附上官方安裝說明，不會替你安裝任何 CLI。
- **模型選單。** 每座島都列出它的 CLI 提供的模型，以及每個模型支援的強度。取得清單不會送出任何訊息。
- **Antigravity Turbo。** 開了 Turbo，Antigravity 在這段對話裡的每一步都會自動允許，每次自動允許都留下一列紀錄。
- **背景工作和子代理。** Claude 和 Codex 的子代理、背景指令都會即時顯示成工作卡，有各自的 token 數；CLI 支援的話，也有停止鈕。

### 工作台

![蜂群看板：token 分布和執行時間軸。](docs/images/assignment-board.png)

- **統一對話。** 不同 CLI 的對話都歸在同一個專案下。不必切換終端機，就能接續對話、審閱操作或停止回合。
- **蜂群看板。** 把任務拆給多座島，指定哪些分工要等別的分工完成。看板即時顯示每份分工和整個任務的 token 用量。
- **收件匣。** 安靜思考、指令跑得久、疑似卡住，會分開標示。需要你批准、回答或查看的事，都會進收件匣，也會跳系統通知。
- **影子 Git 檢查點。** 比對每個回合前後的改動，還原前先預覽。快照存在碼嶼自己的資料夾，不寫進專案的 Git 歷史。
- **回報只送一次。** 重開 App 後，如果確認不了回報或交接有沒有送到，碼嶼不會自動補送。先看回執，再決定要不要重送。

### 用量和額度

![統計頁：每日用量，以及各島、各模型的 token。](docs/images/usage-statistics.png)

- **額度和費用。** 派工前先看各 CLI 回報的額度，回合結束後在用量帳本逐筆對帳。CLI 回報的金額、估算的金額和未定價的回合分開顯示。
- **統計和時間軸。** 每日總量，以及各島、各模型的分布，告訴你 token 花在哪裡。任務時間軸顯示每份分工什麼時候在跑、什麼時候在等。

### 介面語言

介面有繁體中文、简体中文、English、Français、Deutsch、Español、日本語、한국어 八種語言。第一次開啟時跟著系統語言，之後隨時可以在設定裡切換。

## 隱私和限制

- 碼嶼在本機執行，沒有遙測。它啟動你安裝的 CLI、讀取它們的輸出，各 CLI 照常連線到自己的供應者。
- 碼嶼不讀取、不保存、不擷取金鑰或登入資料，也不改動任何 CLI 自己的設定檔。經 Claude Code 接入的 DeepSeek、GLM、Kimi 島，各有一份自己的設定檔，金鑰由你貼進去，碼嶼不會讀取。
- 島際協作用的本機伺服器只聽 127.0.0.1，也只回應碼嶼自己的對話。
- 碼嶼對專案的 Git 儲存庫只讀不寫。只有你確認還原時，才會改動你選定的工作檔案。
- Windows x64 完整支援。macOS 版是預覽版：只在 GitHub 的 macOS 建置機器上測過，還沒在真的 Mac 上試過。兩個版本都不會自動更新。用 AI Pro 方案登入 Antigravity 可能有服務條款風險，App 裡有提醒。

## 從原始碼建置

安裝 Node.js 24 以上版本，在專案資料夾執行 `npm ci`，然後雙擊 `啟動碼嶼.cmd`；也可以依序執行 `npm run build`、`npm start`。

開發時，`npm test` 跑單元測試，`npm run e2e` 跑桌面流程，`npm run l10n` 檢查翻譯。測試只用假供應者，不會呼叫真正的 agent CLI 或模型服務。`npm run pack:win` 會打包 Windows 免安裝版 zip；`npm run pack:mac` 要在 Mac 上執行，會打包 macOS App 的 zip。

## 美術和授權

碼嶼的程式碼採 [MIT 授權](LICENSE)。部分角色美術僅供非商業用途，部分改作須以相同條件分享。各項素材的使用條件及 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 等來源的署名，詳見[美術來源與授權](src/renderer/assets/island/CREDITS.md)。

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
