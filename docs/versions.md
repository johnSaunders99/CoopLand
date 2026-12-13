# 碼嶼 M1：工具鏈與驗收入口

## 鎖版邊界

開發基準是 Windows、Node **24.23.0**、npm **9.6.4**；GitHub Actions 的建置和單元測試也用 Node 24.23.0。`package.json` 的直接依賴全部使用完整版本，不使用 `^`、`~` 或 `latest`。

- **electron 39.2.7**：桌面視窗、主程序和隔離的 preload；安裝套件與 Electron 執行期的 Node 是兩回事。本版 npm 安裝套件宣告 `node >=12.20.55`。不另外安裝 Chromium。
- **electron-vite 2.3.0 + vite 5.4.21**：分別建置 main、preload、renderer。兩者宣告支援 Node 18；electron-vite 的 Vite peer 範圍包含 5。不要單獨升級 Vite 大版本。
- **react 18.3.1 + react-dom 18.3.1**：使用相同的 React 18 版本；不引入 UI 框架。**react-markdown 9.0.1** 只產生 React 元素，停用原始 HTML、遠端圖片與連結導覽。
- **typescript 5.6.3**，搭配 **@types/node 18.19.67**、**@types/react 18.3.12**、**@types/react-dom 18.3.1**；Node 型別仍停在 18 版，沒有跟著開發機升到 24；主程序與 preload 共用 IPC 介面。
- **vitest 1.6.1**：使用支援 Node 18 / Vite 5 的版本，範圍只含 `test/unit`，不誤跑 Electron 測試。
- **@playwright/test 1.49.1**：使用該版 `_electron.launch()` 和本機專案的 Electron；不執行 `playwright install`。在 Windows 不傳 `--no-sandbox`、不略過 CSP。
- **prettier 3.10.2**：只在開發時用，`npm run format` 整理格式，`npm run format:check` 在 CI 測試前檢查。設定在 `.prettierrc.json`，每個檔案保留原本的換行符號。
- **resedit 3.1.1**：只在 Windows 打包時用，把 App 圖示和名稱、版本寫進 `CoopLand.exe`（工作管理員和檔案內容顯示 CoopLand，不再是 Electron）。純 JavaScript，不另外執行程式；改寫後 exe 不再帶 Electron 原本的簽章，發佈版本來就沒有簽章。

儲存和供應者通訊只用 Node 標準函式庫；不使用 SQLite、PTY 或需要 node-gyp 的應用程式相依套件。套件的 engines 宣告不是實機建置證據。首次安裝若產生 `package-lock.json`，應保留，之後使用 `npm ci`；不要手寫傳遞依賴的鎖檔。此版並不宣稱是最新安全版本。

## 開啟與驗證

- 一般使用：雙擊 `啟動碼嶼.cmd`。第一次需要可連線安裝鎖版依賴；比對套件版本和完整性，不因鎖檔修改時間或下載網址改變而重裝。已有 Electron 但安裝紀錄不符時，由使用者選 Y 重新安裝（會先刪除 node_modules）或 N 沿用現有版本。來源或建置設定比最舊的產物新、缺少產物或剛安裝依賴時會重新建置；其他情況直接開視窗。啟動器清除模擬模式，保留明確設定的 `COOPLAND_DATA`。未設定時才使用 `%APPDATA%\CoopLand`。
- 開發介面：`npm run dev` 固定使用 `.cache/dev` 和假供應者，不讀取真實 CLI 環境。正式啟動器不適用於假供應者測試。
- 單元測試：`npm test`；假 CLI 協定的獨立檢查：`node --test test/fakes/contract.test.mjs`。
- E2E：`npm run e2e` 會先型別檢查、建置，再執行 `test/e2e/m1.spec.ts`。每次測試都有 `.cache/e2e/m1-*/` 資料根；截圖在 `.cache/e2e/screens/`。`npm start` 是開啟既有建置，不是測試指令。
- 假供應者使用 `COOPLAND_SCENARIO` 對應 `--scenario`；`plain`、`approval`、`interrupt`、`crash`、`limit`、`silent`、`repeat` 和 Claude 的 `subagent` 均不執行工具、不連模型。`COOPLAND_SILENT_MS` 只改變模擬的靜默時間。

## 維護入口

`src/main/index.ts` 管視窗與 IPC；`service.ts` 決定程序與回合的所有權；`store.ts` 保管索引和事件。`providers/wire.ts` 單獨負責子程序，`codex.ts` 和 `claude.ts` 處理協定，`normalize.ts` 送出整回合的用量快照。`src/renderer/view.ts` 只投影正規化事件，不理解供應者協定。修改一方協定時，先重播對應的 JSONL，再用假程序驗證互動。
