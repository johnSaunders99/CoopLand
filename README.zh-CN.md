# 码屿 CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

码屿把 Claude Code、Codex、Antigravity、DeepSeek 等编程智能体放进同一个桌面应用，支持 Windows，另有 macOS 预览版。每个智能体住在一座像素浮岛上，岛上有自己的房间。你可以一次和一座岛聊天，让岛与岛之间互相委派任务，也可以打开工作台，把一个任务拆给多个智能体一起做。

**[下载 Windows x64 版或 macOS 预览版](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Codex、Claude、Antigravity 三座岛围着共享的码头。](docs/images/pixel-islands.png)

## 为什么用码屿

- **智能体都在一处。** 直接使用你已经安装并登录的 CLI。码屿负责启动它们、展示它们的工作，从不保存你的密钥。
- **岛与岛协同工作。** 智能体可以把任务交给另一座岛，等结果回来再继续。每次委派都需要你批准。
- **Token 花在哪里一目了然。** 在用量账本中按回合、分工和岛查看 Token 消耗。只有服务商返回额度数据时，才会显示读数。
- **需要你时及时提醒。** 审批、提问和疑似卡住都会汇总到收件箱，并弹出系统通知。

## 快速开始

1. 使用 Windows 10／11 **x64**，或 macOS 12 及以上的 Apple 芯片或 Intel Mac（预览版）。至少安装并登录一个智能体：Claude Code、Codex（ChatGPT 桌面应用自带的 CLI）、Antigravity 或 DeepSeek Harness。
2. 从[1.5.0 发布页](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)下载对应系统的 zip，并与发布说明核对 SHA-256。如果从旧版升级，请先退出码屿，备份整个数据文件夹后再打开新版。
   - **Windows：**把 `CoopLand-1.5.0-win-x64.zip` **完整解压**后打开 `CoopLand.exe`。程序未签名，首次打开时 SmartScreen 可能会提示。
   - **macOS：**解压 `CoopLand-1.5.0-mac-arm64.zip`（Apple 芯片）或 `CoopLand-1.5.0-mac-x64.zip`（Intel），打开 `CoopLand.app`。macOS 预览版只做了临时签名，没有 Apple Developer ID 签名，也未经公证。首次打开时，macOS 可能会阻止应用运行。码屿会从登录 shell 读取 `PATH`，因此能找到用 Homebrew、npm 或官方安装脚本安装的 CLI。
3. 首次打开时，码屿会检查本机安装了哪些智能体，只运行 `--version`。勾选需要的，每个都会变成一座岛。
4. 点击一座岛，打开它的房间，就能在旁边聊天。第一条消息会请你选择项目文件夹。如果找不到 CLI，可以在“岛屿设置”里指定可执行文件。

对话和设置在 Windows 上保存在 `%APPDATA%\CoopLand`，在 macOS 上保存在 `~/Library/Application Support/CoopLand`，不在应用旁边。想放到其他磁盘，可以在**岛屿设置 › 数据存储**点击**更改位置…**。检查点超过 30 天，或每个项目超过 2048 MB，会自动清理；两个上限都可以调整。

## 功能

### 岛屿和房间

![岛屿模式：左边是 Claude Code 的房间，右边是对话。](docs/images/island-chat.png)

- **岛屿模式和工作模式。** 一个开关，一边是在岛屿房间旁直接聊天，另一边是完整的工作台，包括项目、对话列表、蜂群看板和统计。切换时，当前打开的对话会保留。
- **房间。** 子代理会走进房间，在桌前工作，把报告交给主代理后离开。后台命令会变成房间里运转的机器。点击角色或机器，可以查看它在做什么、打开它的卡片或停止它。房间跟随岛屿的主题，也可以自己选。
- **岛际协作。** 智能体可以在另一座岛上启动一个执行代理，等结果回来再继续。审批卡会写明两座岛、模型、强度、权限和完整提示词。“协作”菜单有四个模板：交接、独立评审、联合评审、迭代至通过。委派期间，执行代理会来到发起方岛屿的房间，结果由一架纸飞机送回。
- **桌面小岛。** 开启后，切换到其他窗口时，桌面上也会保留一排精简的小岛。收到审批请求可以直接在那里处理，不用打开主窗口。

### 智能体和模型

- **主推四家。** Claude Code、Codex、Antigravity、DeepSeek。装了 DeepSeek Harness 就通过它运行，否则通过 Claude Code 接入，使用你自己的 API key。
- **更多智能体。** “＋ 新增岛”列出通过 ACP 接入的 Gemini CLI、Qwen Code、OpenCode、Kiro、Kimi Code、Grok Build，以及通过 Claude Code 接入的 DeepSeek、GLM、Kimi。码屿只检查本机安装的版本，并附上官方安装说明，不会替你安装任何 CLI。
- **模型选择。** 每座岛都会列出其 CLI 提供的模型，以及每个模型支持的推理强度。获取列表不会发送任何消息。
- **Antigravity Turbo。** 开启 Turbo 后，Antigravity 在这段对话中的每一步都会自动允许，每次自动允许都会留下一条记录。
- **后台任务和子代理。** Claude 和 Codex 的子代理、后台命令会实时显示为工作卡，带各自的 Token 数；CLI 支持的话，还有停止按钮。

### 工作台

![蜂群看板：Token 分布和执行时间轴。](docs/images/assignment-board.png)

- **统一对话。** 不同 CLI 的对话都归在同一个项目下。不用切换终端，就能继续对话、审核操作或停止回合。
- **蜂群看板。** 把任务拆给多座岛，指定哪些分工要等其他分工完成。看板实时显示每项分工和整个任务的 Token 用量。
- **收件箱。** 安静思考、命令耗时、疑似卡住会分开标示。需要你批准、回答或查看的事项，都会进入收件箱，并弹出系统通知。
- **影子 Git 检查点。** 对比每个回合前后的改动，还原前先预览。快照保存在码屿自己的数据文件夹里，不会写进项目的 Git 历史。
- **报告只发一次。** 重启后，如果无法确认报告或交接是否送达，码屿不会自动重发。先查看回执，再决定是否重发。

### 用量和额度

![统计页：每日用量，以及各岛、各模型的 Token。](docs/images/usage-statistics.png)

- **额度和费用。** 派发任务前先查看各 CLI 报告的额度，回合结束后在用量账本里逐笔核对。CLI 报告的金额、估算金额和未定价的回合分开显示。
- **统计和时间轴。** 每日总量，以及按岛屿、按模型的分布，告诉你 Token 花在了哪里。任务时间轴显示每项分工何时在运行、何时在等待。

### 界面语言

界面支持繁體中文、简体中文、English、Français、Deutsch、Español、日本語、한국어 八种语言。首次打开时跟随系统语言，之后可以随时在设置里切换。

## 隐私和限制

- 码屿在本机运行，没有遥测。它启动你安装的 CLI 并读取输出，各 CLI 照常连接自己的服务商。
- 码屿不读取、不保存、不提取密钥或登录凭据，也不修改任何 CLI 自己的配置文件。通过 Claude Code 接入的 DeepSeek、GLM、Kimi 岛各有一份独立的配置文件，密钥由你自己粘贴进去，码屿不会读取。
- 岛际协作使用的本地服务只监听 127.0.0.1，也只响应码屿自己的对话。
- 码屿对项目的 Git 仓库只读不写。只有在你确认还原时，才会改动你选定的工作文件。
- 完整支持 Windows x64。macOS 版是预览版：只在 GitHub 的 macOS 构建机上测试过，还没有在真实的 Mac 上试过。两个版本都不会自动更新。用 AI Pro 方案登录 Antigravity 可能存在服务条款风险，应用内有提示。

## 从源码构建

安装 Node.js 24 或更高版本，在项目文件夹运行 `npm ci`，然后双击 `啟動碼嶼.cmd`；也可以依次运行 `npm run build`、`npm start`。

开发时，`npm test` 运行单元测试，`npm run e2e` 运行桌面流程测试，`npm run l10n` 检查翻译。测试只使用模拟的服务商，不会调用真实的智能体 CLI 或模型服务。`npm run pack:win` 会打包 Windows 免安装版 zip；`npm run pack:mac` 需要在 Mac 上运行，会打包 macOS 应用的 zip。

## 美术和许可

码屿的源代码采用 [MIT 许可](LICENSE)。部分角色美术素材仅限非商业用途，部分改编作品须按相同条件共享。各项素材的使用条款及 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 等来源的署名，详见[美术来源与许可](src/renderer/assets/island/CREDITS.md)。

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
