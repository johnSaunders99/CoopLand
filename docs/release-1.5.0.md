## CoopLand 1.5.0 · Windows x64 · macOS preview

Start with a conversation, turn the plan into assignments, then find the finished file without sorting through every worker’s notes.

### From chat to results

- **Turn into task** keeps the original chat. Reuse its latest plan or edit the goal and acceptance criteria before dispatch. If you want a second opinion first, a **Roundtable** lets two or three participants propose solutions independently and review one another’s proposals anonymously. Each participant receives the question and context and uses its own quota.
- **Dispatch checks** flag missing prerequisites, conflicting output paths and files outside an assignment’s write scope. Review access before you start. If a worker needs another file, you can approve the request, deny it or send it to the file’s owner.
- **Current round** keeps unfinished work in view. Earlier rounds stay in the history. You can follow parallel work and, where the CLI supports it, stop one worker without stopping the others.
- **Results** shows the file selected as the final product for this round. Reveal it in its folder without running it. Other files and work history are under **More**.

### Conversations and islands

- Paste a screenshot or drop files into a draft. Check whether a file includes text or just its path. Sending a path does not grant read access. Image support depends on the model.
- The first-run buttons and current assignments stay within reach in narrow windows. The message box no longer covers the last line of a busy conversation.
- When an Antigravity worker’s model list is out of date, CoopLand rechecks the model and reasoning effort you chose. If it cannot confirm the combination, it holds the message rather than silently lowering the effort.
- **Quota readings depend on the provider.** If a refresh returns no usable reading, that does not mean you have zero quota or need to sign in again. A previous reading is for reference only.
- **58 character looks** include the designs for the **20 default seats** and 38 alternatives you can choose by hand. Changing a resident’s look keeps the same model and group chat recipient.
- Visit the **Town square** to furnish the park and see what the residents do after work. Their diary stays on this device, separate from chats and model requests.

**Artwork and reuse.** The MIT license covers CoopLand’s source code. The artwork has its own terms. Keep the artists’ credits. Some designs are for noncommercial use only, and some adaptations must be shared under the same terms. See `CREDITS.md` in the ZIP for the sources and terms for each design.

### Upgrading from 1.4.0

1. Find the active data folder in **Settings → Data & storage**. By default it is `%APPDATA%\CoopLand` on Windows or `~/Library/Application Support/CoopLand` on macOS.
2. Let running work finish, then quit CoopLand from the tray or menu bar. Back up the **entire data folder** before opening 1.5.0. Keep the old app and extract the new version separately.
3. To go back, quit 1.5.0, set its data folder aside, restore the backup to its original location and start 1.4.0. The backup does not include newer conversations or settings. Restoring it does not undo changes to your project files.

### Choose your download

| System | Archive | After extraction |
| --- | --- | --- |
| Windows 10 or 11, x64 | `CoopLand-1.5.0-win-x64.zip` | Keep the folder together and open `CoopLand.exe`. |
| macOS 12 or later, Apple silicon | `CoopLand-1.5.0-mac-arm64.zip` | Open `CoopLand.app`. |
| macOS 12 or later, Intel | `CoopLand-1.5.0-mac-x64.zip` | Open `CoopLand.app`. |

On a Mac, check **Apple menu → About This Mac**: an Apple M-series chip means **arm64**; an Intel processor means **x64**. The macOS previews use ad hoc signatures, not an Apple Developer ID, and are not notarized. Windows builds are unsigned. Your system may warn or block the first launch.

Before extracting, compare the ZIP’s SHA-256 with the values below or `SHA256SUMS.txt`. Use `Get-FileHash .\CoopLand-1.5.0-win-x64.zip -Algorithm SHA256` in PowerShell or `shasum -a 256 CoopLand-1.5.0-mac-arm64.zip` in Terminal, substituting the Intel filename if needed. Do not run a download that does not match.

<!-- archive:start -->
Archive sizes and checksums are added when the release is built.
<!-- archive:end -->

---

## 碼嶼 1.5.0 · Windows x64 · macOS 預覽版

先在對話裡談好做法，再把計畫轉成分工。做完後直接從看板找到成品，不必逐一翻找工作者的回報。

### 從對話到交付

- **轉為任務**會保留原本的對話。你可以沿用最近一份計畫，或先調整目標與驗收條件再派工。想先比較做法，也可以開**圓桌**，讓兩到三席各自提案，再匿名互評。每一席都會收到問題與背景，並消耗各自的額度。
- **派工前檢查**會指出哪些前置條件還沒滿足、哪些分工要寫入同一個檔案，以及哪些路徑超出寫入範圍。派工前可以逐項核對權限。工作者臨時需要改其他檔案時，你可以核准、拒絕，或轉交原本負責的分工。
- **看本輪**會把還沒做完的分工留在眼前；先前的工作可以到「分輪紀錄」回看。多項工作同時進行時，若 CLI 支援，可以只停下其中一項，讓其他工作繼續。
- **成果**會列出這一輪指定的成品。按一下就能在資料夾裡找到它，不會直接執行檔案。其他檔案和處理歷程收在「更多」裡。

### 對話與島嶼

- 把截圖貼進草稿，或把檔案拖進輸入區。送出前能看見附件包含文字內容，還是只有路徑。傳送路徑不會授予讀取權限；能否看圖則依模型而定。
- 視窗較窄時，初次設定的按鈕和本輪待辦仍看得到。多項工作同時進行時，輸入區也不再遮住對話的最後一行。
- Antigravity 工作者的模型清單過期時，碼嶼會重新確認你選的模型和推理強度。若無法確認，就先保留訊息，不會自行降低強度送出。
- **額度以供應者提供的資料為準。** 重新整理後查不到有效讀數，不代表額度歸零，也不代表必須重新登入。畫面若保留上次的讀數，僅供參考。
- **58 款角色外觀**包含 **20 個預設席位**的造型，另有 38 款可手動選用。替居民換造型不會換掉原本的模型，群聊裡點名的對象也不變。
- 到**生活大島**布置公園，看看居民下班後的日常。居民日記只存在這台裝置上，不收錄對話，也不會送給模型。

**美術素材與授權。** 碼嶼的程式碼採 MIT 授權，美術素材另有各自的使用條件。請保留原作者署名。部分角色美術僅供非商業用途，部分改作須以相同條件分享。各項素材的來源與使用條件，請見壓縮檔內的 `CREDITS.md`。

### 從 1.4.0 升級

1. 到「設定 → 資料存放」確認目前的資料夾。Windows 預設為 `%APPDATA%\CoopLand`，macOS 預設為 `~/Library/Application Support/CoopLand`。
2. 等工作結束，從系統匣或選單列結束碼嶼。第一次開啟 1.5.0 前，請先備份**整個資料夾**。保留舊版程式，將新版解壓縮到另一個資料夾。
3. 若要回到舊版，先結束 1.5.0，把新版用過的資料夾另存，再把備份放回原位，開啟 1.4.0。備份不包含後來新增的對話或設定。還原備份也不會復原專案檔案的改動。

### 選擇下載檔

| 系統 | 壓縮檔 | 解壓縮後 |
| --- | --- | --- |
| Windows 10 或 11，x64 | `CoopLand-1.5.0-win-x64.zip` | 保留整個資料夾，開啟 `CoopLand.exe`。 |
| macOS 12 以上，Apple 晶片 | `CoopLand-1.5.0-mac-arm64.zip` | 開啟 `CoopLand.app`。 |
| macOS 12 以上，Intel | `CoopLand-1.5.0-mac-x64.zip` | 開啟 `CoopLand.app`。 |

在 Mac 上，從「蘋果選單 → 關於這台 Mac」查看機型。Apple M 系列晶片請選 **arm64**，Intel 處理器請選 **x64**。macOS 預覽版只有臨時簽章，沒有 Apple Developer ID 簽章，也未經公證。Windows 版未簽章。首次開啟時，系統可能會顯示警告或阻擋程式。

解壓縮前，請將 ZIP 的 SHA-256 與下方數值或 `SHA256SUMS.txt` 比對。Windows 在 PowerShell 執行 `Get-FileHash .\CoopLand-1.5.0-win-x64.zip -Algorithm SHA256`；Mac 在「終端機」執行 `shasum -a 256 CoopLand-1.5.0-mac-arm64.zip`，Intel 版請換成對應的檔名。若數值不符，請勿執行。

<!-- archive:start -->
建置發行檔時會填入壓縮檔大小和校驗值。
<!-- archive:end -->
