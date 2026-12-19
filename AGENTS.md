# 碼嶼 CoopLand：所有執行者的常駐規則

這是一個本機、單一使用者的 Electron 桌面 App，用來統一管理多個 coding agent。Claude 是總監，負責寫規格、派工、驗收；各種代理都可能是執行者，以下規則一體適用。

開工前必讀：
- 產品規格 `E:\ClaudeProjects\coopland-briefs\00-spec.md`
- 協定說明 `E:\ClaudeProjects\coopland-briefs\cli-samples\README.md`

每次任務以本次派工的 brief 為準。上述資料夾只保留唯讀的歷史資料，不是新的派工或回報位置。

## 規則（每次都適用）

1. **寫入範圍**：只在目前的專案根目錄內寫入；若派工指定了 worktree，就只在該 worktree 的專案根目錄內寫入。
   - 只改本次 brief 指定由你負責的檔案或研究輸出資料夾。回報檔一律放在同一個專案根目錄下的 `docs/reports/`，檔名依 brief 指定。
   - 舊目錄 `E:\ClaudeProjects\coopland` 已停止維護，任何分工都不得寫入。其他位置也不寫。

2. **讀取範圍**：可以讀以下來源，其他專案資料夾一律不讀：
   - 本專案
   - `E:\ClaudeProjects\coopland-briefs`（唯讀的歷史資料）
   - brief 明列的唯讀來源（例如界尺的 `server/providers/`）

3. **不用 git**：不 `git init`、不 commit、不建分支、不 push。

4. **不改系統**：
   - 不做全域安裝，不改系統或使用者設定。
   - 不跑 `npm install`／`npm ci`，不改 `package-lock.json`，不增減依賴。沙盒連不到 npm，依賴由總監在沙盒外安裝。需要新依賴時停下來寫進回報。
   - 不在沙盒內跑 `npm run e2e`，也不啟動 Electron。沙盒內 Electron 的 GPU 程序起不來（結束碼 `-1073741515`），留下的 Electron 程序曾讓派工多掛了 9 小時。E2E 留到發布大版本前，由總監在沙盒外執行；你寫好或改好 E2E 案例，並跑過 `npm test` 和 `npm run build` 即可。
   - Electron 本體由 npm 依賴下載，快取放在 `.cache\electron`。不下載其他瀏覽器、模型或執行檔。
   - Python 可以用 `C:\Python311\python.exe -B`。

5. **npm 在沙箱內**：launcher 已經把以下設定指到本專案的 `.npm\` 與 `.cache\` 底下，否則會 EPERM。自己開的子程序要沿用：
   - `npm_config_prefix`
   - `npm_config_cache`
   - `npm_config_userconfig`
   - `electron_config_cache`

6. **不碰使用者資料**：任何開發、測試、建置流程，都不得讀寫 `%APPDATA%\CoopLand` 或真實的 `CODEX_HOME` / `CLAUDE_CONFIG_DIR`。測試用 `COOPLAND_DATA` 指到 `.cache/test/` 之類的暫存資料夾。

7. **不呼叫真實模型**：自動化測試和你自己的驗證都用假供應者。不得執行 `codex`、`claude`、`agy` 或任何會連到模型服務的指令，除非 brief 明確要求。

8. **不刪別人的東西**：不刪除、不覆寫不是你這次任務建立的檔案，除非 brief 明說。

9. **平行任務**：同一時間可能有其他任務在工作。嚴格遵守 brief 的檔案擁有權，不改別的任務擁有的檔案，不清理不是你建的暫存。

10. **暫存**：你自己的暫存檔、測試資料放在 `.cache/<你的任務 tag>/`。沙箱禁止刪除檔案，所以不要嘗試刪除，也不要繞過；在回報裡列出這個資料夾，由總監清理。
    - 這條只管「你自己在沙箱裡下的刪除指令」。產品程式、測試和建置照常清理自己產生的東西，刪除失敗時忽略即可。
    - 產品程式裡的暫存路徑用固定名稱：`.cache/test`、`.cache/e2e`、`.cache/dev`、`.cache/vite`、`.cache/electron`。
    - 自己寫的 PowerShell 函式、腳本和別名，不要取跟內建別名或系統指令同名的名字，例如 `rd`、`rm`、`del`、`ri`、`sc`、`mv`、`cp`、`ls`、`cat`、`diff`、`sort`。內建別名會比同名函式優先執行，而且不會警告；曾有分工自訂 `rd` 函式讀檔，實際卻執行了刪除，刪掉了 `src/shared/tasks.ts`。取名請用 `Read-Doc` 這類不會撞名的 Verb-Noun 名稱。

11. **產品文字**：介面有八種語言。
    - 原文是繁體中文、台灣用語，寫在 `src/shared/i18n/zh-TW.ts`。
    - 翻譯有七種：`zh-CN.ts`（简体中文，大陸用語，不是逐字轉換）、`en.ts`、`fr.ts`、`de.ts`、`es.ts`、`ja.ts`（日文，用日本的字形和標點）、`ko.ts`（韓文，不用漢字）。
    - 新增或修改介面文字時，八種語言一起補，並跑 `npm run l10n`，零錯誤才算完成。
    - 簡體字只出現在 `zh-CN.ts` 和語言選單的「简体中文」。`ja.ts` 用日本字形，不算簡體字。
      - 例外：原文照錄的第三方署名，例如 `src/renderer/assets/island/CREDITS.md` 裡 meow-ai-arena 作者的名字。不要改寫，也不要轉成繁體。
    - 程式碼註解、測試名稱、只寫進 console 的除錯訊息不必翻譯。

12. **隱私**：不把任何人的姓名、信箱、帳號、電腦名稱寫進檔案、程式、測試資料或請求。樣本已經去識別化，複製時保持原狀。

13. **無人可問**：你在非互動模式執行。遇到不明確的地方，選最符合規格和 brief 本意的做法，寫進回報的「決定」一節，然後繼續做。只有會違反以上規則時才停下來，並在回報說明。

14. **回報後停止**：最後一步是在專案內的 `docs/reports/` 寫 brief 指定的回報檔，然後停止。
    - 回報裡每個「完成」都要附上總監能重現的證據：指令和結果、檔案路徑、截圖路徑。
    - 沒驗證到的寫「未驗證」，不要寫成完成。
    - 回報不寫任何 AI 或工具署名。
