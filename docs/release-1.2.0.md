## CoopLand 1.2.0 · Windows x64

**Islands work together.** An agent on one island can hand work to another island and continue with the result:
- CoopLand gives its own agents a small local tool server. With it they can list the islands, start a worker on another island, send it messages, check on it, wait for its result and stop it.
- **Every delegation asks you first.** The approval card names both islands and shows the model, effort, access and the full prompt. You can always allow an island pair, and revoke it in settings.
- **Limits:** by default a conversation runs at most 3 workers at once, and workers cannot delegate further. An island whose quota is used up gets no new work.
- When a worker finishes, the parent conversation continues on its own. If the parent has already read the result, it does not get an extra turn.
- While the work is out, a route links the two islands and the worker's character visits the parent's room. A paper plane carries the report back.
- The **Collaborate** menu beside the message box has four editable templates: Handoff, Second opinion, Panel review and Iterate until passing.

CoopLand passes the tools to Claude Code, Codex and ACP agents when it starts each conversation. It does not change any CLI's own settings files.

**DeepSeek Harness.** When DeepSeek Harness (`dsh`) is installed, the DeepSeek card on the welcome panel uses it. Sign in to your DeepSeek account or set an API key in dsh; CoopLand does not read either. The model list shows API-key models and account models in separate groups. dsh needs Node 24.9 or later. The Claude Code endpoint route stays under **More agents**.

**Model pickers.** Every island has a model drop-down in island chat, AGENT mode, island settings and assignment cards:
- Each CLI provides its own list. Fetching it sends no message and opens no conversation. Lists are kept for 12 hours, and **Refresh model list** fetches them again.
- **Island default** shows the model it resolves to, such as "Island default (Opus 5.5)". **Other model…** takes any model id.
- The effort menu lists only the efforts the chosen model supports. Antigravity models are grouped into Gemini and Claude.

**Antigravity Turbo.** The mode menu has **Turbo (allow everything automatically)**:
- In that conversation, CoopLand answers each Antigravity permission request with "allow once". It never picks "always allow", so Antigravity's own permission settings stay as they are.
- Each automatic approval leaves a line in the conversation, and a warning shows above the message box.
- Island settings can make Turbo the island's default mode. A worker can use Turbo only when its parent conversation uses Turbo or full access.

**Fixes:**
- Antigravity islands created before 1.0 now show their quota.
- An Antigravity island is held back only when the quota group of its model is used up, not when the other group is.
- Island settings show the command an island actually runs, and point out an island whose name mentions a different agent.
- Token counts that a CLI does not report show "—" instead of 0.

**Portable:** Download `CoopLand-1.2.0-win-x64.zip` from this release. In PowerShell, run `Get-FileHash .\CoopLand-1.2.0-win-x64.zip -Algorithm SHA256` and compare the result with the value below. Extract the whole folder and open `CoopLand.exe`. Data is stored in `%APPDATA%\CoopLand` by default; data from earlier versions opens as is.

<!-- archive:start -->
Size and SHA-256: added when the release is built.
<!-- archive:end -->

**Before you run:** Windows 10/11 x64 only. The executable is unsigned, so SmartScreen may warn on first launch. It uses the Electron icon and does not update itself.

---

## 碼嶼 1.2.0 · Windows x64

**島際協作**：一座島上的 agent 可以把工作派給另一座島，等結果回來再接著做：
- 碼嶼開一個只給自己 agent 用的本機工具伺服器。agent 可以用它列出各島、在另一座島開 worker、傳話、查進度、等結果、停止。
- **每次派工都先問你**：批准卡寫明哪座島派給哪座島，並列出模型、強度、權限和完整提示。也可以設成「一律允許這組島嶼」，之後在設定裡撤銷。
- **上限**：每段對話預設最多 3 個 worker 同時在跑，worker 不能再派工。額度用完的島不會再接到新工作。
- worker 做完，父對話會自動接著做。父對話已經讀到結果的話，不會再多跑一個回合。
- 派工期間，兩島之間會連起航線，worker 的角色會走進父島的房間。回報時，一架紙飛機把結果送回去。
- 輸入框旁的「協作」選單有四個可修改的範本：交接、第二意見、會審、做到過。

碼嶼在開始每段對話時，把這些工具交給 Claude Code、Codex 和 ACP agent。它不會改動任何 CLI 自己的設定檔。

**DeepSeek Harness**：本機裝了 DeepSeek Harness（`dsh`）的話，歡迎面板的 DeepSeek 卡片就改用它。在 dsh 裡登入 DeepSeek 帳號或設定 API key 都可以，碼嶼兩者都不讀。模型清單把 API key 模型和帳號模型分組顯示。dsh 需要 Node 24.9 以上。原本的 Claude Code 端點版仍在「更多 agent」裡。

**模型選單**：每座島在島上對話、AGENT 模式、島設定和分工卡上，都有模型下拉選單：
- 清單由各家 CLI 自己提供。取得清單不送訊息，也不開新對話。清單保留 12 小時，按「重新整理模型清單」可以重抓。
- 「島嶼預設」會寫出實際用的模型，例如「島嶼預設（Opus 5.5）」。「其他模型…」可以輸入任何模型 id。
- 強度選單只列出所選模型支援的強度。Antigravity 的模型分成 Gemini 和 Claude 兩組。

**Antigravity Turbo**：「模式」選單多了「Turbo（全部自動允許）」：
- 在這段對話裡，Antigravity 每次請求權限，碼嶼都替你按「允許一次」。不會按「永遠允許」，所以 Antigravity 自己的權限設定不會被改到。
- 每次自動允許都在對話裡留一列紀錄，輸入框上方也會顯示警告。
- 島設定可以把 Turbo 設成這座島的預設模式。派工時，只有父對話本身是 Turbo 或完全存取，worker 才能用 Turbo。

**修正**：
- 1.0 以前建立的 Antigravity 島，現在也會顯示額度。
- Antigravity 島只在「它的模型所屬的那組」額度用完時才擋下，另一組滿了不影響。
- 島設定會顯示這座島實際執行的指令；島名寫的 agent 和實際執行的不一致時會提醒。
- CLI 沒回報的 token 數顯示「—」，不再顯示 0。

**免安裝版**：從本頁下載 `CoopLand-1.2.0-win-x64.zip`。在 PowerShell 執行 `Get-FileHash .\CoopLand-1.2.0-win-x64.zip -Algorithm SHA256`，和下方的數值比對。完整解壓縮後，開啟 `CoopLand.exe`。資料預設存在 `%APPDATA%\CoopLand`，舊版的資料可以直接沿用。

<!-- archive:start -->
大小和 SHA-256：建置發佈版時自動填入。
<!-- archive:end -->

**執行前須知**：僅支援 Windows 10／11 x64。執行檔未簽章，第一次開啟可能出現 SmartScreen 提醒。執行檔沿用 Electron 圖示，也不會自動更新。
