# <img src="build/icon.png" width="36" align="top" alt=""> 碼嶼 CoopLand

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

碼嶼把你常用的 AI 程式設計助理放在同一個桌面視窗裡。請 Claude Code 寫網頁，讓 Codex 幫忙檢查，不必在幾個對話視窗之間來回傳話。

**下載 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS 預覽版：[Apple 晶片](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![左邊是 Claude Code 的像素小屋，右邊正在討論海邊散步路線](docs/images/island-chat.zh-TW.png)

## 從一句話到一個檔案

**挑做法。** 海邊散步指南先放地圖，還是先寫怎麼走？開個「圓桌」，請兩三個模型各想一個做法，再匿名互評。最後由你挑。

**分頭做。** 在對話裡點「轉為任務」。一個助理做出從咖啡店到燈塔的路線網頁，另一個檢查用手機能不能一眼找到無障礙坡道。

**找成品。** 完成後點「成果」，碼嶼會在資料夾裡選取這一輪指定的 `seaside-walk.html`。

## 回島上看看

每個助理都有自己的小島。等你回答問題或核准操作時，碼頭的信箱就會亮起來。

到「生活大島」的公園擺張長椅，下班後說不定會看到兩位居民坐在一起看書。20 位居民，58 款造型。

<p align="center"><img src="docs/images/pixel-islands.zh-TW.png" width="680" alt="幾座像素小島圍著碼頭，島上住著各自的助理"></p>

## 開始使用

1. 先安裝並登入**一個**命令列工具（CLI），例如 Claude Code、Codex、Antigravity 或 DeepSeek Harness。額度與費用依你的服務方案而定。
2. 完整解壓縮 ZIP。Windows 10 / 11 x64 請開啟 `CoopLand.exe`，macOS 12 以上請開啟 `CoopLand.app`。
3. 在歡迎畫面選好助理，進入它的小島，選一個專案資料夾就能開始聊天。

**從舊版升級？** 請先結束碼嶼，完整備份存放資料的資料夾，再開啟新版。

<details>
<summary>驗證下載檔、選擇 Mac 版本與新增其他助理</summary>

解壓縮前，請依[發行說明](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)比對 ZIP 的 SHA-256。若數值不符，請勿執行。Mac 使用者可到「關於這台 Mac」查看機型：M 系列晶片請選 Apple 晶片版，Intel 處理器請選 Intel 版。

Windows 版未簽章，第一次開啟時 SmartScreen 可能會提醒你。Mac 預覽版只有臨時簽章，沒有 Apple Developer ID 簽章，也未經公證。macOS 可能會阻擋首次開啟。目前只在 GitHub 的 Mac 建置機器上測試過。

碼嶼初次掃描只檢查本機 CLI 的版本，不會替你安裝，也不會確認是否已登入。若找不到 CLI，可在「島設定」填入執行檔的完整路徑。使用 Mac 時，碼嶼也會檢查登入 shell 的 `PATH`。

「新增島」裡還有 Gemini CLI、Qwen Code、Qoder CLI、OpenCode、Kiro CLI、Kimi Code 和 Grok Build。介面支援八種語言，可在設定裡切換。

碼嶼不會自動更新。請先到「島設定 → 資料與儲存」確認目前的資料夾。Windows 預設在 `%APPDATA%\CoopLand`，macOS 預設在 `~/Library/Application Support/CoopLand`。保留舊版，將[新版](https://github.com/johnSaunders99/CoopLand/releases/latest)解壓縮到另一個資料夾。

</details>

<details>
<summary>哪些資料會送出？怎麼計費？誰能改檔案？</summary>

碼嶼把對話和設定存在本機，不傳送遙測資料，也不讀取或保存 CLI 的登入憑證。透過 Claude Code 使用 DeepSeek、GLM 或 Kimi 時，請把自己的 API 金鑰填入該島專用的設定檔，碼嶼不會讀取這份檔案。

島際協作服務只監聽 `127.0.0.1`，只回應碼嶼自己的對話。圓桌上的每個模型都會收到問題和背景，互評時會分享提案，各自消耗額度。群聊也會用掉 token。居民日記只留在本機，不會送給模型。

助理可能會把提示和專案相關內容送給自己的服務供應商。點「成果」只會在資料夾中選取檔案，不會執行它。

用量帳本只加總 CLI 回報的費用。查不到額度不代表額度用完了。

助理可以改檔案、執行指令，派工前請先確認權限。開啟 Turbo 後，這段對話中的權限請求會自動通過。若要用 AI Pro 登入 Antigravity，請先確認方案條款。

安裝 Git 後，可以透過檢查點比對改動、預覽還原結果，不會在專案的版本紀錄裡新增提交。

</details>

<details>
<summary>從原始碼建置與測試</summary>

使用 Node.js 24 以上版本，在專案資料夾依序執行 `npm ci`、`npm run build`、`npm start`。Windows 使用者也可以在 `npm ci` 後按兩下[啟動指令檔](啟動碼嶼.cmd)。

`npm test` 執行單元測試，`npm run e2e` 測試桌面操作流程，`npm run l10n` 檢查翻譯。測試使用模擬的供應者。要打包 ZIP，請在 Windows 執行 `npm run pack:win`，在 Mac 執行 `npm run pack:mac`。

</details>

## 美術和授權

碼嶼的程式碼採 [MIT 授權](LICENSE)。部分角色美術僅供非商業用途，部分改作須以相同條件分享。各項素材的使用條件及 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 等來源的署名，詳見[美術來源與授權](src/renderer/assets/island/CREDITS.md)。

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
