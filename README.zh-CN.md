# <img src="build/icon.png" width="36" align="top" alt=""> 码屿 CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

码屿把常用的 AI 编程助手放在同一个桌面窗口里。让 Claude Code 写页面，Codex 帮你检查，不用在几个聊天框之间来回传话。

**下载 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS 预览版：[Apple 芯片](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![左边是 Claude Code 的像素小屋，右边在聊海边散步指南](docs/images/island-chat.zh-CN.png)

## 从一句话到一个文件

**挑方案。** 先放地图，还是先写怎么走？开个「圆桌」，让两三个模型出主意、匿名互评，你来挑。

**分头做。** 在聊天菜单里点「转为任务」。一个助手做路线页，另一个检查手机上能不能一眼找到无障碍坡道。

**拿成品。** 做完点「成果」，码屿就会在文件夹里选中这一轮指定的 `seaside-walk.html`。

## 回岛上看看

每个助手都有自己的小岛。等你回答问题或批准操作时，码头的信箱就会亮起来。

在「生活大岛」的公园里摆张长椅，下班后说不定能碰见两个居民坐在一起看书。20 位居民，58 款造型。

<p align="center"><img src="docs/images/pixel-islands.zh-CN.png" width="680" alt="几座像素小岛围着码头，岛上住着各自的助手"></p>

## 开始使用

1. 先安装并登录**一个**命令行工具（CLI），比如 Claude Code、Codex、Antigravity 或 DeepSeek Harness。额度和费用取决于你的套餐。
2. 完整解压 ZIP。Windows 10 / 11 x64 打开 `CoopLand.exe`，macOS 12 及以上打开 `CoopLand.app`。
3. 在欢迎页选好助手，点进它的小岛，选一个项目文件夹就能开聊。

**从旧版升级？** 请先彻底退出码屿，备份整个数据文件夹，再打开新版。

<details>
<summary>校验下载、选择 Mac 版本和添加其他助手</summary>

解压前，请按[发布说明](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)核对 ZIP 的 SHA-256，不一致就不要运行。Mac 用户可在「关于本机」里查看机型：M 系列芯片选 Apple 芯片版，Intel 处理器选 Intel 版。

Windows 版未签名，首次打开时 SmartScreen 可能会提示。Mac 预览版只有临时签名，没有 Apple Developer ID 签名，也未经公证，macOS 可能会阻止首次启动。目前仅在 GitHub 的 Mac 构建机上测试过。

码屿首次扫描只检查本机 CLI 的版本，不会代为安装，也不会验证登录状态。找不到 CLI 时，可在「岛屿设置」里填入完整路径。在 Mac 上，码屿也会检查登录 shell 的 `PATH`。

「新增岛」里还有 Gemini CLI、Qwen Code、Qoder CLI、OpenCode、Kiro CLI、Kimi Code 和 Grok Build。界面支持八种语言，可在设置里切换。

码屿不会自动更新。先在「岛屿设置 → 数据与存储」确认当前数据文件夹。Windows 默认在 `%APPDATA%\CoopLand`，macOS 默认在 `~/Library/Application Support/CoopLand`。保留旧版，把[新版](https://github.com/johnSaunders99/CoopLand/releases/latest)解压到另一个文件夹。

</details>

<details>
<summary>哪些内容会发出去？怎么计费？谁能改文件？</summary>

码屿把对话和设置保存在本机，不发送遥测数据，也不读取或保存 CLI 的登录凭据。用 Claude Code 接入 DeepSeek、GLM 或 Kimi 时，你需要把自己的 API 密钥填到对应岛的独立配置文件里，码屿不会读取这个文件。

岛际协作服务只监听 `127.0.0.1`，只响应码屿自己的对话。圆桌上的每个模型都会收到问题和背景，互评时会分享方案，各自消耗额度。群聊也会消耗 Token。居民日记只留在本机，不会发给模型。

助手可能会把提示词和项目相关内容发给自己的服务商。点「成果」只会在文件夹里选中文件，不会运行它。

用量账本只汇总 CLI 报告的费用。查不到额度不代表额度用完了。

助手可以改文件、执行命令，派发前请检查权限。开启 Turbo 后，这段对话中的权限请求会自动获批。用 AI Pro 登录 Antigravity 前，请确认套餐条款。

装有 Git 时，可以通过检查点对比改动、预览还原结果，不会往项目历史里添加提交。

</details>

<details>
<summary>从源码构建和测试</summary>

使用 Node.js 24 或更高版本，在项目文件夹依次运行 `npm ci`、`npm run build`、`npm start`。Windows 用户也可以在 `npm ci` 后双击[启动脚本](啟動碼嶼.cmd)。

`npm test` 跑单元测试，`npm run e2e` 测桌面流程，`npm run l10n` 检查翻译。测试使用模拟服务商。打包 ZIP 时，在 Windows 运行 `npm run pack:win`，在 Mac 运行 `npm run pack:mac`。

</details>

## 美术和许可

码屿的源代码采用 [MIT 许可](LICENSE)。部分角色美术素材仅限非商业用途，部分改编作品须按相同条件共享。各项素材的使用条款及 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 等来源的署名，详见[美术来源与许可](src/renderer/assets/island/CREDITS.md)。

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
