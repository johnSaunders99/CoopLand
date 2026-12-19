# U6｜介面樣式套用回報

**結果：** 以 U2–U5 整合後的介面為底，完成 U4 的共用色階、狀態與模式標籤、提示與捲軸。懸浮框現在會跟著主視窗的主題切換；4 張以上的長任務卡不再擠進小捲動區。沒有改動派工、權限判定、狀態代碼、通知資料或存檔格式。

**驗證：** 修正後 821／821 項單元測試通過，八語檢查與建置通過。下列畫面以離線假資料在 Edge 驗證。**發布前需接手：** 三個 E2E 檔案仍預期舊的原生 `title`，位置與調整方式見「未驗證及需要接手的事項」。

[離線預覽](../../.cache/u6/preview.html) · [主題及元件全覽](../../.cache/u6/preview-island.png) · [深色看板](../../.cache/u6/board.png) · [小人卡片](../../.cache/u6/islands-all.png) · [回歸測試](../../test/unit/ui-colors.test.ts)

## 給 U7：怎麼開

在本專案直接用本機 Edge 開啟 `.cache/u6/preview.html`，不需要伺服器、Electron 或登入。右上方可以切換四種主題；上方十個連結開啟具體情境，瀏覽器返回鍵回到總覽。下方是共用元件及目前主題的即時對比度。截圖範例：

| 要看什麼 | 在 `.cache/u6/` 下開啟 | 截圖建議 |
|---|---|---|
| 淺色聊天、側欄、輸入框、完全存取 | `app.html?theme=light&scene=chat` | 1440 × 900；停在選項按鈕 400 ms，或用 Tab 聚焦 |
| 同一段對話不同狀態 | `app.html?theme=dark&scene=chat&state=running`；把 `running` 換成 `completed` 或 `approval` | 1280 × 720；完成有 ✓，等你批准有 ! |
| 看板和允許命令 | `app.html?theme=dark&scene=board` | 1440 × 900；停在 C 卡的允許命令按鈕，或點卡片開對話看 Turbo 和分工切換 |
| 收件匣、深色接力、房間 | `app.html?theme=dark&scene=relay`；把 `relay` 換成 `inbox` 或 `room` | 接力自動開啟；房間可加 `&size=16&lang=de` |
| 小人卡片 | `app.html?theme=island&scene=islands` | 1440 × 1090 可一次拍到四組；小視窗可捲到下方，或加 `&scale=1`。點「+8」看完整清單 |
| 懸浮框 | `app.html?theme=light&scene=float#float`；精簡列用 `app.html?theme=dark&scene=float&compact=1#float` | 一般列約 780 × 420，精簡列 340 × 300。保留結尾 `#float` |

- `theme` 可用 `light`、`dark`、`system`、`island`。後兩者會讀瀏覽器的 `prefers-color-scheme`；可在開發人員工具模擬。切頁後等假快照、字型和島嶼素材顯示再截圖；完成姿勢原本就只有 3 秒，圖中天空也會隨本機時間改變。
- `app.html` 掛載本次的 `src/renderer/main.tsx`；`preview.html` 用同一份 `status-badge.tsx`、`tip.tsx`。兩頁均依模組順序直接連結 `src/renderer/` 內的 CSS，不是 U4 的示意圖。`preview.css` 只排總覽。`mock.js` 提供記憶體快照、替身介面與暫存狀態，頁面禁止網路連線；只供檢視和下列互動，未模擬實際批准、送出、派工、合併或檔案操作。重新整理會重置範例。
- CSS 改動可直接重整；TSX 改後需要由維護者在專案根目錄執行 `node .cache/u6/prepare.cjs` 重建預覽。此指令使用專案既有的建置工具，寫回 `.cache/u6/`。截圖不需要重建。

## 改動與證據

以下路徑相對於 `src/renderer/`。計畫及規格列的行號已因 U2、U3、U5 及本次元件拆分而偏移，採實際元件、選擇器與 `data-testid` 定位，沒有修改計畫或設計文件。

| 項目 | 變更位置與效果 | 可核對畫面 |
|---|---|---|
| 共用元件、主題、捲軸 | `style.css` 的根節點只宣告一次 7 個色調、2 個捲軸變數；`chat.css` 保留各主題的基礎色。`status-badge.tsx/.css` 集中 SVG、色調對照、狀態矩形、模式吊牌、圓點、數字、小提示和大提示框。捲軸 10 px 內兩側各 2 px 透明留白，滑塊可見寬 6 px，無箭頭。 | [淺色](../../.cache/u6/chat.png)／[深色](../../.cache/u6/preview-dark.png)／[島嶼](../../.cache/u6/preview-island.png) |
| 對話與模式 | `chat-chrome.tsx`、`main.tsx`（輸入框現於約 2008 行）、`mode-controls.tsx`、`modes.css`：標題、側欄、輸入框、專注列、切換分工、計劃和批准卡統一。完成時狀態列也用 `threadWatch` 的完成文字，避免保留最後一條忙碌訊息。 | [進行中](../../.cache/u6/chat-working.png) → [完成](../../.cache/u6/chat-completed.png)／[待批准](../../.cache/u6/chat-waiting.png)／[專注](../../.cache/u6/focus.png)／[Turbo](../../.cache/u6/turbo.png) |
| 任務與收件匣 | `task-page.tsx`（卡片標頭現於約 1332 行）、`tasks.css`、`worktree-card.tsx`、`inbox.tsx`、`allow-commands.tsx`：卡片狀態及權限、「需要你」欄、草稿與批次變更、等你決定、重疊與越界、衝突與錯誤、已處理訊息分開呈現。保留 U5 的展開、分組和錯誤定位。 | [看板](../../.cache/u6/board.png)／[風險說明](../../.cache/u6/board-risk.png)／[收件匣](../../.cache/u6/inbox.png) |
| 提示、接力與額度 | `tip.tsx` 以原觸發元素定位；400 ms 懸停、鍵盤聚焦、Esc、移開、失焦、點擊及邊界處理。`quota.tsx`：接力降級為中性提示；80% 強調、95% 加 !，進度條跟主色。接力表單跟隨深色主題。 | [選項](../../.cache/u6/tip.png)／[接力](../../.cache/u6/relay-dark.png) |
| 島嶼、房間、懸浮框 | `islands/IslandsPage.tsx`、`long-cards.tsx`、`RoomPage.tsx`、`FloatBar.tsx`、`draw.ts` 和相應 CSS：共用姿勢對照，調整名稱、泡泡、信件、請求框、精簡列與房間焦點環。懸浮框在讀到快照和更新時同步主題。 | [清單](../../.cache/u6/islands-list.png)／[房間](../../.cache/u6/room.png)／[一般列](../../.cache/u6/float.png)／精簡列 [淺](../../.cache/u6/float-light.png)・[深](../../.cache/u6/float-dark.png) |
| 其他消費端 | `agent-catalog`、`cli-version`、`model-fields`、`compaction`、`work`、`work-panel`、`verify`、`flow`、`group-chat` 的個別狀態與說明；`checkpoints.tsx`、`files.css` 的增刪與修改；`timeline.tsx` 與 `timeline-detail.css` 的等待批准；`stats.css` 去掉多餘的米色備援；`markdown.css` 不再依賴舊警告變數。 | 來源檔、下方掃描測試及建置；未逐一操作所有分支 |
| 八語文字 | `src/shared/i18n/{zh-TW,zh-CN,en,fr,de,es,ja,ko}.ts` 同步 `allow.tag`、`arch.more`、`arch.ackAll`、`chat.fullAccessWarning`。 | 八語檢查；[德文窄窗](../../.cache/u6/room-de.png) |

## 決定與規格差異

1. **以實際狀態為準。** `toneOfThread` 傳入 `state` 與原始訊息 `code`，不靠翻譯後的文字判斷預算停止；一般停止、額度暫停、超出上限分別用方塊、時鐘、上限符號。非 ACP 對話在計劃模式優先顯示「規劃」，不把結束計劃後才恢復的完全存取當成當前權限。ACP 的 full 顯示 Turbo。沒有更改供應者選項。分工看板仍以分工權限顯示。
2. **標籤與版面。** 依 U4 §2.1 的單一宣告方式，而不是複製四份。`ModeTag` 直接依 mode 讀既有翻譯；`HintBox` 由呼叫端組合標題、按鈕及內容。等候中的批准卡保留 `approval waiting` 舊類名，直接共用 `.hint-box.wait` 樣式；範圍提醒的內文保留 `p.warning` 掛鉤，實際外觀由外層 `Hint` 管理。這樣保住既有測試與操作定位。狹窄房間有模式吊牌時讓狀態獨佔一列；沒有時仍與操作列共用，避免吊牌、狀態和 CLI 提示互相截斷。
3. **「最新」以完成時間排序。** `LongTurn` 按對話分組，不保證跨串時間順序。不改範圍外的 `src/shared/pose.ts`；用既有 `threadId:seq` 到該串有序日誌二分查找完成時間，同時間保留反向原序。1–3 張全列、超過改成 2 張及「+n」。完整清單通常往下開，靠底部時向上翻，左右及高度受可見區限制；這是相對於固定往下開的調整。點單張只收該張並開對話，「全部知道了」只收當前島，沿用 `islands.ack`。
4. **原生提示。** §9 A 的風險、模式與長說明改用 `Tip`；§9 B 停用的插話按鈕用可聚焦外層。提示顯示時以 `aria-describedby` 連到 `role="tooltip"`，未顯示時用 `aria-description`。§9 C 的截斷全文、短按鈕說明、懸浮框、島嶼泡泡等仍用原生提示；沒額外加選做的泡泡閃電圖。P2 額度明細多視窗改成自訂多行提示，單視窗仍保留原生 `title`，因為 `test/unit/quota-nav.test.ts:116` 明訂單行重置時間要可由原生提示取得。
5. **顏色邊界。** `.code-gone.replaced` 用 `--tone-solid` 畫記號，按鈕字用 `--ink` 粗體而不是 `--tone-solid`，優先遵守 §2.5「色階不當內文字色」。除了 CSS，也處理了 `timeline.tsx` 內嵌 SVG 的等候區及品牌圖示偏黃的圓點。Markdown 語法依主題文字亮度調整明暗，保留原本的語法辨識。Canvas 小人腳下的額度環也移除黃、紅填色，原 70%／90% 美術門檻不變，改以描邊／深底亮框區分；像素 ! 沿用角色墨色，× 才保留紅色。這和額度列本來就是兩套不同的門檻。

### 保留的顏色

- 美術：`islands/islands.css` 的天空底與字 `#849fbc`、`#1f3746`，美術焦點框 `#204457`；`islands/room.css` 的房間漸層 `#f9efdc`、`#c5dad9`、`#91b4bd` 與焦點框 `#31505c`。展開房間物件改用雙色主題環。
- Canvas 與圖像：島嶼、人物、房間底圖、天色、道具與燈光、航線／飛機、慶祝粒子及原始圖集保留美術調色盤。`islands/draw.ts` 角色標記保留墨色 `#293b52`、底 `#fffcf3`、失敗 `#b73a41`、睡眠 `#314a64`、一般腳底光 `#ffffff99`。品牌圖案保留三個綠色 `#92b9a1`、`#37775e`、`#709687`；`life.css` 愛心 `#c0566a` 是插圖。
- 資料圖表保留 `tasks.css` 的 `--isle-0…5`、`--coordinator-series`、`stats.css` 的 `--h0…4`／`--b0…4`（含橘色 `#db944b`）、`timeline-detail.css` 的分類色。深色遮罩、陰影及 `.relay-tear` 遮罩維持規格例外。破壞性按鈕、差異刪除仍依 D11、D12 用主題紅；不是把所有紅色一律刪除。

## 驗證

在專案根目錄，以現有相依套件與測試替身執行。下表為 Windows PowerShell 指令；`npm.cmd` 即本機的 `npm` 入口。紀錄和截圖皆相對於 [`.cache/u6/`](../../.cache/u6/)。

| 指令 | 結果 | 紀錄 |
|---|---|---|
| `npm.cmd test` | 修正後全套通過，85 檔、821／821，383.37 秒 | [最終全套](../../.cache/u6/test-final.log) |
| `npm.cmd test -- test/unit/model-fields.test.ts test/unit/ui-colors.test.ts test/unit/quota-nav.test.ts test/unit/islands.test.ts test/unit/rooms.test.ts test/unit/float.test.ts test/unit/task-board-nav.test.ts test/unit/worker-approvals.test.ts test/unit/task-long.test.ts test/unit/markdown.test.ts` | 10 檔，127／127；含新增的 10 項 | [針對性重測](../../.cache/u6/target-final.log) |
| `npm.cmd run l10n` | 2／2，八語零錯誤 | [語系](../../.cache/u6/l10n-final.log) |
| `npm.cmd run build` | 結束碼 0；型別檢查與主程序、預載、介面建置通過 | [建置](../../.cache/u6/build-final.log) |
| `node .cache/u6/prepare.cjs`、`node .cache/u6/scenes.cjs` | 建立靜態入口，六種代表場景均載入；無網路請求需求 | [產生](../../.cache/u6/prepare-final.log)／[場景](../../.cache/u6/scenes2.log) |
| `node .cache/u6/gallery-test.cjs` | 6 組 × 28 種配色＝168 組，全數達到各自門檻；未測整個畫面每個像素 | [色彩明細](../../.cache/u6/gallery.log) |
| `node .cache/u6/check.cjs` | 長任務卡與清單、懸浮框即時切換、接力、對話狀態、鍵盤與滑鼠提示、長文輸入均通過 | [互動](../../.cache/u6/check2.log) |
| `node .cache/u6/surfaces.cjs` | 看板、權限、動態效果偏好、收件匣、專注列、停用插話、捲軸均通過 | [元件](../../.cache/u6/surfaces.log) |
| `node .cache/u6/model.cjs` | 模型缺漏提示、額度圖示間距、計劃模式與儲存權限的優先順序均通過 | [紀錄](../../.cache/u6/model-final.log)／[模型](../../.cache/u6/missing.png)／[規劃](../../.cache/u6/plan.png) |

第一次完整測試 [820／821](../../.cache/u6/test.log)：`test/unit/model-fields.test.ts:82` 從定位點直接讀文字，加入圖示後先讀到 SVG，使擷取結果為空。把 `model-missing` 定位點移至實際訊息文字，保留外層的 `role="status"`、圖示與現有測試，不改模型是否缺漏的判定。開發時的針對性測試也攔到舊批准卡 class 及精簡測試環境的計時器差異，均已修正。測試啟動時有既有 Vite CJS API 棄用提示，不影響結束碼。

**色彩防線。** `test/unit/ui-colors.test.ts` 使用現有建置工具鏈中的 PostCSS 掃描 16 份 CSS，檢查舊警告變數、色調唯一宣告、HSL 黃色門檻（色相 30°–70°、飽和度 ≥ 0.4、亮度 0.20–0.98）、寫死的顏色、捲軸及例外。另掃描 44 份 TSX 的十六進位與 RGB 黃色字面值，避免時間軸 SVG 漏網。測試也涵蓋狀態、收件匣、姿勢、權限和跨串卡片排序。沒有新增套件。靜態掃描不等於能檢出所有運算期組合或 Canvas 圖像。

**對比度。** 用本機 Edge 無頭模式，取瀏覽器計算後的顏色，在 Canvas 合成到頁面、卡片與側欄底，按相對亮度計算。各組最小值如下（四捨五入到小數第二位）。色階文字和程式碼門檻為 4.5:1，圓點、滑塊為 3:1；小數和規格表有像素量化差距。

| 主題／系統外觀 | 色階文字 | 程式碼 | 圓點、滑塊 |
|---|---:|---:|---:|
| 島嶼／淺 | 4.87 | 4.59 | 3.17 |
| 島嶼／深 | 6.82 | 6.25 | 4.65 |
| 淺色、跟隨系統／淺 | 6.56 | 5.95 | 3.88 |
| 深色、跟隨系統／深 | 8.16 | 7.85 | 5.19 |

**實際操作檢查。**

- 1、3、4、10 張分別顯示 1、3、2 張加「+2」、2 張加「+8」。三列高 61 px，不產生內層捲軸。點 +8 列出全 10 張，Esc 回焦、點外關閉、單島全部收起、再選別島單張進入對話均通過。短窗 960 × 600 的面板也在可見區內。
- 精簡列的完成、忙碌、請求、失敗圓點可分。切換淺、深和系統時量到外框、請求卡上框及完成點同步變色。深色接力對話框背景為 `rgb(27, 27, 27)`，降級說明不使用錯誤色。
- 文字框填入 60 行並展開選項，測 1440 × 900 繁中、1280 × 600 繁中、960 × 600 英文和德文，後三組用 16 px；文字框、狀態列、操作列、選項都留在房間分割區。此為 U6 有關的壓力情境，並非重跑 U3 整套矩陣。
- 懸停狀態矩形與模式吊牌不變色、不出現邊框，焦點與滑鼠提示不重疊。開啟「減少動態效果」後進行中圓點不再呼吸。對話區的捲軸量到 10 px／兩側 2 px／透明軌道／無箭頭。

## 未驗證及需要接手的事項

- 未啟動 Electron、未跑 `npm run e2e`、未呼叫實際模型，未以真實使用者資料或真實服務操作。Edge 是同一份介面加假快照，不代表已驗過原生透明視窗、穿透點擊、高 DPI 跨螢幕、系統提示、輸入法或讀屏軟體。八語檢查不等於逐語逐頁的排版驗收。截圖是分階段保留；最後調整的額度驚嘆號間距以 `missing.png`、`plan.png` 與現行預覽為準。
- **E2E 需按新提示契約更新**：`test/e2e/allow-commands.spec.ts:42`、`cli-hints.spec.ts:70–73`、`modes.spec.ts:71` 仍檢查舊 `title`。應改成懸停或鍵盤聚焦、檢查 `role="tooltip"` 內容及 `aria-describedby`；沒有為了舊斷言塞回雙重提示。這些檔案在本次寫入範圍外，未改，舊斷言預計不符。
- 保留 `.cache/u6/`（約 11 MB，含預覽原始檔、替身、產物、截圖和歷次紀錄）供驗收。連結依賴這個資料夾；請總監在 U7 用完並保留需要的截圖後再清理。沒有修改依賴、鎖檔或唯讀的規格與計畫。

## 本次使用測試觀察

- **優先處理：風險提示的鍵盤與滑鼠切換。** 在輸入區用 Tab 移到用量預估，再把滑鼠移到 CLI 提示，曾同時顯示兩個說明。已改成只有最新觸發者持有提示，加入混合操作檢查，並保留 Esc 關閉。
- **建議改善：驗收時把多串完成順序與短窗一起測。** 單看一串，直接取陣列最後兩張會像是正確的；換成多串交錯完成就可能漏掉真正的最新一張。已補跨串排序測試，並讓靠近底部的清單能往上開。
- **派工體驗：** 前項交付路徑足以找到整合點，但規格列的舊行號不再可靠。U2 的程式碼上色還引用舊警告變數，U5 的收合列也會顯示分工狀態。除了行號，建議交接時保留元件名稱、測試定位點與範例情境，尤其在多項共用同一頁面時。
