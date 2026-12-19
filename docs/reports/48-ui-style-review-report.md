# U7｜介面樣式驗收回報（截圖檢查與必修清單）

> **判定：有條件通過。** U4 規格第 12 節的 12 項驗收中，10 項完全通過，2 項有例外：第 2 項「和按鈕分得出來」、第 7 項「對比度」。另有一項發版前一定會出錯的 E2E 斷言。
> 整理出 **必修 3 條**、**可改進 8 條**，每條都附截圖與檔案位置。本次沒有修改任何產品檔案；`npm test`（821 個測試）和 `npm run build` 都通過。

![同一段對話從進行中、完成到等你批准，三種主題並排](../../.cache/u7/sheets/sheet-1-states.png)

---

## 一頁看懂

| 級別 | 編號 | 問題 | 影響範圍 | 修改量 |
|---|---|---|---|---|
| 🔴 必修・高 | [M1](#m1) | 3 個 E2E 案例仍檢查已拿掉的原生 `title`，發版前跑 E2E 一定失敗 | `test/e2e/` 3 處 | 小 |
| 🔴 必修・高 | [M2](#m2) | 島嶼主題的 `--muted` 字在 `--active` 底只有 **4.25:1**（系統深色 4.41:1），低於 4.5:1。出現在**選中的對話列狀態行**和懸停中的選項摘要。原本就有，不是 U6 造成的 | 島嶼主題全 App | 小（兩個色值） |
| 🟠 必修・中 | [M3](#m3) | 淺色、深色主題的任務卡上，「! 需要你」標籤緊貼同色的主要按鈕「允許」，看起來像兩顆按鈕 | 看板卡片的請求列 | 小 |
| 🟡 可改進 | [I1](#i1) | 島嶼模式頂列「需要你（1）」是純文字，「額度 · 97%」沒有 95% 的「!」 | 島嶼模式 | 小 |
| 🟡 可改進 | [I2](#i2) | 卡片在「需要你」欄，右上狀態仍寫「進行中」 | 看板 | 小 |
| 🟡 可改進 | [I3](#i3) | 自訂提示和實心小提示同色，疊在一起時邊界消失 | 輸入框 | 小 |
| 🟡 可改進 | [I4](#i4) | 允許命令提示裡的「關掉」按鈕被拉成整列寬 | 看板卡片 | 一行 CSS |
| ⚪ 可改進・低 | [I5](#i5) | 島嶼主題「完成」和「停住」亮度幾乎一樣，只靠色相與圖示分辨 | 島嶼主題 | 需重新配色 |
| ⚪ 可改進・低 | [I6](#i6) | 分工切換鈕的等待圓點在目前分工的按鈕上和按鈕同色，並蓋到代號字母 | 任務對話 | 小 |
| ⚪ 可改進・低 | [I7](#i7) | 「+8」清單裡 10 張卡的文字只差分鐘數，分不出是哪段對話 | 島嶼頁 | 中 |
| ⚪ 可改進・低 | [I8](#i8) | 房間顯示「待命」，同一畫面右側對話標題顯示「完成」 | 島嶼房間 | 中 |

---

## 驗收結果（對照 `docs/design/ui-style.md` 第 12 節）

量測範圍：18 個畫面 × 4 種主題（淺色、深色、島嶼／系統淺色、島嶼／系統深色），另外 6 個短視窗捲軸情境 × 3 種主題，以及 3 張補拍的看板狀態。共檢查 776 個狀態類元件實例、每個主題 1,357 段文字（18 個畫面加總），做了 632 次懸停比對。

| # | 檢查 | 結果 | 量測與證據 |
|---|---|---|---|
| 1 | 狀態、模式、提示沒有邊框，懸停不變色，游標不是手指 | ✅ 通過 | 776 個元件實例（`.badge`、`.tag`、`.hint`、`.hint-box`、`.count`、`.sdot`、批准卡、泡泡）：除了 24 個泡泡照規格第 6 節有 2px 框，其餘 752 個邊框都是 0；游標除了泡泡的 `auto`（見「決定」第 7 條）都是 `default`；沒有一個可聚焦。632 次懸停比對中，631 次樣式不變；唯一的變化是精簡列「完成」圓點 3 秒到期，不是懸停規則（見「決定」第 6 條）。另外掃描全部樣式表，沒有任何作用在這些元件上的 `:hover`、`:active` 或 `cursor: pointer` 規則。 |
| 2 | 狀態是 4px 矩形、模式是吊牌形，都和按鈕不同 | ⚠️ 通過，有例外 | 量到的形狀：狀態 4px、高 20／18px；模式為 `polygon` 吊牌、高 20px；按鈕 7px 加邊框。[標題列三態](../../.cache/u7/sheets/sheet-1-states.png)。例外見 **M3**。 |
| 3 | 「等你處理」最深，一定有「!」或「?」 | ✅ 通過 | 所有 wait 色調的標籤、圓點、小提示、泡泡都帶 `wait` 或 `ask` 圖示，沒有遺漏。看板、聊天標題、收件匣、懸浮框、島嶼頁都有截圖。 |
| 4 | 「完成」是實心底加 ✓，比進行中顯眼 | ✅ 通過 | [進行中 → 完成 → 等你批准](../../.cache/u7/sheets/sheet-1-states.png)：進行中是淡底加點，完成是實心加 ✓。島嶼主題裡完成和停住太接近，見 I5。 |
| 5 | 沒有黃色 | ✅ 通過 | 逐元素讀取計算後的顏色（含 `::before/::after`、陰影、漸層、進度條），只抓到房間底圖漸層 `#f9efdc`，屬於規格第 10 節的例外。隱藏美術後做逐像素掃描，沒有成片黃色；零星像素放大檢查都是反鋸齒。原始碼已沒有 `--warn`、`--warnbg`、`--attn`，也沒有會畫成彩色 emoji 的字元。 |
| 6 | 紅色只用在錯誤 | ✅ 通過 | 主套件抓到的紅色共 44 筆，全部屬於錯誤：收件匣「異常結束」、懸浮框「出錯」泡泡、精簡列錯誤圓點、元件全覽的「失敗」、錯誤圖示與錯誤提示。[補拍看板](../../.cache/u7/extra/board-x-light.png)只有「失敗」和「找不到 npm 指令」錯誤提示是紅色。額度暫停、收件匣數字、R1 降級提示、停止按鈕都沒有用紅色。 |
| 7 | 對比度：文字 ≥ 4.5:1，圓點與捲軸 ≥ 3:1 | ⚠️ 元件通過，一般文字有例外 | 元件文字最低 **4.86**（島嶼淺色的「完成」）。一般文字在淺色、深色主題最低是 5.44、5.60；**島嶼主題 4.25、系統深色 4.41**，見 **M2**。圓點除了 I6 那一顆，最低 3.9。停用中的按鈕依慣例不計。 |
| 8 | 捲軸細、跟主題、軌道透明，沒有箭頭 | ✅ 通過 | 短視窗情境量到 17 個可捲動區（側欄對話列、額度、對話、看板、收件匣、接力文字框、設定頁、島嶼頁視窗、+n 清單）× 3 主題，共 51 次量測；主套件另量到收件匣頁和元件全覽整頁。全部 10px、兩側 2px 透明邊、透明軌道、無箭頭；標準屬性 `scrollbar-width` 只剩刻意隱藏的精簡列。[放大圖](../../.cache/u7/sheets/sheet-6-scroll.png) |
| 9 | 島嶼頁卡片 1／3／4／10 張，4 張以上是 2 張加「+n」，有清單面板 | ✅ 通過 | 實際是 1、3、2+「+2」、2+「+8」；島嶼頁量到 0 個捲動區，卡片沒有內層捲動。「+8」在畫面下方時，清單往上開。[三主題並排](../../.cache/u7/sheets/sheet-4-islands.png) |
| 10 | 懸浮框跟主題，精簡列圓點、信件角標、請求卡上框都換掉 | ✅ 通過 | [一般列與精簡列](../../.cache/u7/sheets/sheet-5-float.png)：外框、請求卡上框 `--tone-wait`、四種圓點與信件數字都跟主題變。 |
| 11 | 完全存取在聊天標題、輸入框狀態列、看板卡片都看得到 | ✅ 通過 | [標題](../../.cache/u7/shots/chat-done-light.png)、[輸入框](../../.cache/u7/sheets/sheet-2-compose.png)、[看板 A、E 卡](../../.cache/u7/sheets/sheet-3-board.png)。 |
| 12 | 深色主題的接力對話框不是淺底 | ✅ 通過 | [深色接力](../../.cache/u7/shots/relay-dark.png)：對話框是 `--card` 底（深色 `#1b1b1b`），降級提示是實心灰底加 ↓（深色主題是淺灰底、深色字），沒有紅字。 |

---

## 必修清單

<a id="m1"></a>
### M1　E2E 仍檢查已拿掉的原生 `title`（必修・高）

- **現象**：U6 依規格第 9 節把這三處的說明改成自訂提示，元素上已經沒有 `title`，但 E2E 仍檢查 `title`。發版前跑 `npm run e2e` 一定失敗。U6 已在回報提出，本次逐行核對確認屬實。
- **位置**：
  - `test/e2e/allow-commands.spec.ts:42`：允許命令按鈕的 `allow.hint`
  - `test/e2e/cli-hints.spec.ts:70-73`：`cli-newer` 的 `cli.newer`
  - `test/e2e/modes.spec.ts:71`：選項按鈕的 `/low/`
- **建議修法**：改成先懸停（等 400ms 以上）或用 Tab 聚焦，再檢查 `role="tooltip"` 的文字，並確認觸發元素的 `aria-describedby` 指向它。U6 的 `.cache/u6/surfaces.cjs` 中 `checkTip` 是可以照抄的寫法。
- **同時核對過、不受影響的**：`verify.spec.ts:33、58` 檢查的驗證按鈕仍保留 `title`（`main.tsx:1343`）；`m4.spec.ts` 的 `.pause` 和 `models-turbo.spec.ts` 的 `.turbo-warning` 掛鉤都還在（`quota.tsx:434`、`main.tsx:2012`）。

<a id="m2"></a>
### M2　島嶼主題 `--muted` 字在 `--active` 底低於 4.5:1（必修・高，原本就有）

| 島嶼／系統淺色 | 島嶼／系統深色 |
|---|---|
| ![選中的對話列，島嶼淺色](../../.cache/u7/zoom/m2-thread-island.png) | ![選中的對話列，島嶼深色](../../.cache/u7/zoom/m2-thread-island-dark.png) |
| 「Codex 島 · 完成」`#5d7065` 在 `#dceade` 上：**4.25:1** | `#a3b9aa` 在 `#304e3d` 上：**4.41:1** |

- **現象**：側欄選中的對話列，第二行是這段對話的狀態（「Codex 島 · 完成」），字只有 10px。它是 `--muted` 字配 `--active` 底，島嶼主題不到 4.5:1。同樣的組合也出現在滑鼠停在「選項」按鈕時的摘要（[放大圖](../../.cache/u7/zoom/m2-options-hover-island.png)）。4.5:1 是計劃明定的門檻，這一行又是側欄顯示每段對話狀態的地方，所以列為必修。（新安裝的預設主題是淺色，見 `src/main/store.ts:280`；島嶼是設定裡可選的四種主題之一。）
- **來源**：U6 沒有改這兩條規則，原本就有。U4 的對比表（規格 2.4）只列狀態色調和內文，沒有 `--muted` 配 `--active` 這一組。
- **位置**：`src/renderer/style.css:7`、`:10`（島嶼淺色的 `--muted`、`--active`），`:47`、`:50`（島嶼深色）；使用處 `style.css:246-252`（`.thread small`、`.thread.selected`）、`chat.css:828`（`.options-summary`）。
- **建議修法（二選一）**：
  1. 只調島嶼主題的 `--muted`：淺色 `#5d7065` 改成 **`#576a5f`**，在 `--active` 上 4.64、`--side` 上 5.02；深色 `#a3b9aa` 改成 **`#a9beb0`**，在 `--active` 上 4.68。改的是全域變數，其他用到 `--muted` 的地方對比只會更好。
  2. 只改這兩處：`.thread.selected small`、`.options-toggle:hover .options-summary` 改用 `--ink`。島嶼兩種系統外觀分別是 10.37、7.70。
- **驗證**：改完重跑 `node .cache/u7/run.cjs`，再跑 `node .cache/u7/analyze.cjs`，`audit-summary.txt` 的「low-text」應該是 0 筆。要全部重跑，因為這一行出現在 7 個畫面，而只跑部分畫面時，其他畫面的舊結果會留在 `audit.json`。

<a id="m3"></a>
### M3　黑白主題的任務卡：「! 需要你」和主要按鈕「允許」同色相鄰（必修・中）

| 淺色 | 深色 |
|---|---|
| ![淺色 C 卡](../../.cache/u7/zoom/cardC-light.png) | ![深色 C 卡](../../.cache/u7/zoom/cardC-dark.png) |

- **現象**：看板卡片的請求列是「`.badge.wait.sm` 需要你＋等你批准：npm test」，下一行緊接著就是主要按鈕「允許」。淺色主題兩者都是黑底白字（`#171717` 和 `#1d1d1d`），深色主題都是白底黑字（`#ececec`）。「允許」的邊框和底色同色，所以「按鈕有邊框」這條區分在這裡看不出來；一眼看去像上下兩顆黑色按鈕，不符合計劃 U7「狀態和模式一眼分得出來，又不會被看成按鈕」這一項。
- **來源**：U6 照規格做（8.2 的 `task-page.tsx 1307`）。根源是規格決定 D2：黑白主題的「等你處理」和按鈕一樣深，靠形狀和圖示區分。聊天的批准卡、收件匣、懸浮框請求卡也是同色，但標籤和按鈕中間隔著標題和內文，讀起來像卡片標題，沒有這個問題。島嶼主題兩者亮度比 1.72（系統深色 1.32），加上色相差，比黑白主題好分辨（[島嶼深色 C 卡](../../.cache/u7/crops/board-island-dark-3.png)）。
- **位置**：`src/renderer/task-page.tsx:1356-1364`（`p.work-live` 內的 `StatusBadge`），樣式在 `src/renderer/tasks.css:647` 附近。
- **建議修法（維持「等你處理是最深一階」）**：
  1. 請求列改用 14px 的 `StatusDot wait`（圓形「!」）加粗體文字，不用矩形標籤。圓形不會被看成按鈕。
  2. 或把整列改成規格 3.5 的 `.hint.wait` 一行提示，撐滿卡片寬度，讀起來是通知條，按鈕放在下一列。
- **驗證**：重跑 `node .cache/u7/run.cjs board`，看 `crops/board-light-3.png`（C 卡）和 `crops/board-dark-3.png`。

---

## 可改進清單

<a id="i1"></a>
**I1　島嶼模式頂列沒有用 `Count` 和額度強調。** 島嶼模式看不到側欄，頂列是主要入口，卻只有純文字「需要你（1）」，0 件時也照樣顯示；額度按鈕「額度 · 97% / 79%」也沒有 95% 的「!」。規格盤點沒涵蓋這一列。建議比照側欄改用 `Count`（有批准或問題時 wait 色調），額度超過 95% 加 `.badge.wait.sm`。位置：`src/renderer/main.tsx:2249-2256`、`2267-2278`。截圖：[島嶼頁頂列](../../.cache/u7/zoom/i-island-topbar.png)。

<a id="i2"></a>
**I2　「需要你」欄裡的卡片，狀態仍寫「進行中」。** C 卡有開著的批准請求，被排進「需要你」欄，右上狀態卻是淡底「進行中」，要讀到下面的請求列才知道在等你。這是照規格 4.2 做的，因為分工狀態碼仍是 `running`。建議卡片有開著的請求時，右上狀態改用 `wait`。和 M3 一起改時，請求列就可以只留文字和按鈕。位置：`src/renderer/task-page.tsx:1335-1338`（卡片標頭的 `work-status`）、`src/renderer/status-badge.tsx:207`（`toneOfAssignment`）。截圖：[看板](../../.cache/u7/shots/board-island.png)。

<a id="i3"></a>
**I3　自訂提示疊在實心小提示上時，兩者融成一片。** 兩者都是 `--tone-solid` 底（規格 3.8 本來就這樣定）。在輸入框停在「選項」上，提示往上開，蓋住上方「完全存取會自動允許…」那條實心提示，邊界和文字混在一起。建議提示加一圈 `1px color-mix(in srgb, var(--on) 30%, transparent)` 外框，或改成 `--card` 底、`--ink` 字，讓它和實心提示分開。不建議改用 `--tone-wait`，那是「等你處理」專用的色調。位置：`src/renderer/status-badge.css:267`（`.tip`）。截圖：[放大圖](../../.cache/u7/zoom/i-tip-overlap-island.png)。

<a id="i4"></a>
**I4　「關掉」按鈕被拉成整列寬。** `.hint > :last-child { flex: 1 }` 的權重 (0,2,0) 高於 `.hint > button { flex: none }` 的 (0,1,1)，所以當按鈕是最後一個子元素時會被撐開。允許命令提示（`task-page.tsx:1416-1425`）是目前看得到的例子。建議把撐開的規則改成 `.hint > :last-child:not(button)`，或另寫 `.hint > button:last-child { flex: none }`；後者權重 (0,2,1)，才蓋得過。位置：`src/renderer/status-badge.css:190-197`（`.hint > :last-child`、`.hint > button`）。截圖：[放大圖](../../.cache/u7/zoom/i-allow-on-light.png)。

<a id="i5"></a>
**I5　島嶼主題「完成」和「停住」太接近。** 島嶼淺色的完成 `#457c63` 和實心 `#617068` 亮度比只有 1.07（系統深色 1.02），規格 2.4 已經列出，靠色相和圖示分辨：完成是 ✓，停住是時鐘等圖示。對色弱使用者，「完成要顯眼」主要靠圖示。兩者都是白字，對比度只剩 4.86 和 5.21，亮度能調的空間很小（規格 D1）；比較可行的是拉開色相或飽和度，例如讓實心更偏灰。建議留到下次調色時處理。截圖：[元件全覽](../../.cache/u7/shots/gallery-island.png)、[看板 A 卡和 D 卡](../../.cache/u7/shots/board-island.png)。

<a id="i6"></a>
**I6　分工切換鈕上的等待圓點。** 等待中的分工正好是目前所在的那一個時，圓點和選中按鈕同色（亮度比 1.00–1.72），只靠 2px `--paper` 外圈分開；外圈也壓到代號字母的右上角。實際仍看得出來，所以列為低優先。建議把圓點再往外移 2–3px，或在選中狀態改用 `--on` 色圓點。位置：`src/renderer/chat.css:1073-1083`（`.peer-switch button[aria-pressed='true']`、`.peer-switch .sdot`）。截圖：[淺色](../../.cache/u7/zoom/peer-light.png)、[島嶼](../../.cache/u7/zoom/peer-island.png)。

<a id="i7"></a>
**I7　「+n」清單分不出每張卡是哪段對話。** 10 張卡都寫「長任務完成 · N 分」，只差分鐘數，而且兩兩相同。建議在清單面板（不是島上的 2 張）加對話標題或完成時間。位置：`src/renderer/islands/long-cards.tsx`。截圖：[清單放大](../../.cache/u7/zoom/list-island.png)。

<a id="i8"></a>
**I8　房間「待命」和對話標題「完成」同時出現。** 島嶼姿勢的「剛完成」只維持 3 秒，之後房間狀態標籤變成「待命」，但同一畫面右側的對話標題仍是「✓ 完成」。這是文字一致性的問題，不是樣式問題。建議房間標籤沿用對話狀態，或至少在使用者看過之前維持完成。位置：`src/renderer/islands/RoomPage.tsx:263`、`src/shared/pose.ts:175`（3 秒的「剛完成」）。截圖：[房間](../../.cache/u7/shots/room-island.png)。

---

## 截圖總覽

所有截圖都在 `.cache/u7/`。拼圖把同一區塊的三種主題排在一起：

| 主題 | 拼圖 |
|---|---|
| 狀態轉換（聊天標題） | [sheet-1-states.png](../../.cache/u7/sheets/sheet-1-states.png) |
| 輸入框提示與狀態列 | [sheet-2-compose.png](../../.cache/u7/sheets/sheet-2-compose.png) |
| 任務看板 | [sheet-3-board.png](../../.cache/u7/sheets/sheet-3-board.png) |
| 島嶼頁與 +n 清單 | [sheet-4-islands.png](../../.cache/u7/sheets/sheet-4-islands.png) |
| 懸浮框 | [sheet-5-float.png](../../.cache/u7/sheets/sheet-5-float.png) |
| 捲軸（放大 2 倍） | [sheet-6-scroll.png](../../.cache/u7/sheets/sheet-6-scroll.png) |

![任務看板，三種主題](../../.cache/u7/sheets/sheet-3-board.png)

![島嶼頁與 +n 清單，三種主題](../../.cache/u7/sheets/sheet-4-islands.png)

整頁截圖（1440×900；島嶼頁 1440×1090；懸浮框 780×420、精簡列 340×300），路徑格式是 `.cache/u7/shots/<畫面>-<主題>.png`：

| 畫面 | 淺色 | 深色 | 島嶼 | 島嶼／系統深色 |
|---|---|---|---|---|
| 對話・進行中 | [開](../../.cache/u7/shots/chat-busy-light.png) | [開](../../.cache/u7/shots/chat-busy-dark.png) | [開](../../.cache/u7/shots/chat-busy-island.png) | [開](../../.cache/u7/shots/chat-busy-island-dark.png) |
| 對話・完成 | [開](../../.cache/u7/shots/chat-done-light.png) | [開](../../.cache/u7/shots/chat-done-dark.png) | [開](../../.cache/u7/shots/chat-done-island.png) | [開](../../.cache/u7/shots/chat-done-island-dark.png) |
| 對話・等你批准 | [開](../../.cache/u7/shots/chat-wait-light.png) | [開](../../.cache/u7/shots/chat-wait-dark.png) | [開](../../.cache/u7/shots/chat-wait-island.png) | [開](../../.cache/u7/shots/chat-wait-island-dark.png) |
| 自訂提示（選項） | [開](../../.cache/u7/shots/tip-light.png) | [開](../../.cache/u7/shots/tip-dark.png) | [開](../../.cache/u7/shots/tip-island.png) | [開](../../.cache/u7/shots/tip-island-dark.png) |
| 專注模式 | [開](../../.cache/u7/shots/focus-light.png) | [開](../../.cache/u7/shots/focus-dark.png) | [開](../../.cache/u7/shots/focus-island.png) | [開](../../.cache/u7/shots/focus-island-dark.png) |
| 任務看板 | [開](../../.cache/u7/shots/board-light.png) | [開](../../.cache/u7/shots/board-dark.png) | [開](../../.cache/u7/shots/board-island.png) | [開](../../.cache/u7/shots/board-island-dark.png) |
| 看板補拍（暫停、失敗、允許命令、worktree） | [開](../../.cache/u7/extra/board-x-light.png) | [開](../../.cache/u7/extra/board-x-dark.png) | [開](../../.cache/u7/extra/board-x-island.png) | — |
| 任務對話（Turbo、分工切換） | [開](../../.cache/u7/shots/turbo-light.png) | [開](../../.cache/u7/shots/turbo-dark.png) | [開](../../.cache/u7/shots/turbo-island.png) | [開](../../.cache/u7/shots/turbo-island-dark.png) |
| 收件匣 | [開](../../.cache/u7/shots/inbox-light.png) | [開](../../.cache/u7/shots/inbox-dark.png) | [開](../../.cache/u7/shots/inbox-island.png) | [開](../../.cache/u7/shots/inbox-island-dark.png) |
| 接力對話框 | [開](../../.cache/u7/shots/relay-light.png) | [開](../../.cache/u7/shots/relay-dark.png) | [開](../../.cache/u7/shots/relay-island.png) | [開](../../.cache/u7/shots/relay-island-dark.png) |
| 島嶼房間 | [開](../../.cache/u7/shots/room-light.png) | [開](../../.cache/u7/shots/room-dark.png) | [開](../../.cache/u7/shots/room-island.png) | [開](../../.cache/u7/shots/room-island-dark.png) |
| 島嶼頁 | [開](../../.cache/u7/shots/islands-light.png) | [開](../../.cache/u7/shots/islands-dark.png) | [開](../../.cache/u7/shots/islands-island.png) | [開](../../.cache/u7/shots/islands-island-dark.png) |
| 島嶼頁・+8 清單 | [開](../../.cache/u7/shots/islands-list-light.png) | [開](../../.cache/u7/shots/islands-list-dark.png) | [開](../../.cache/u7/shots/islands-list-island.png) | [開](../../.cache/u7/shots/islands-list-island-dark.png) |
| 懸浮框 | [開](../../.cache/u7/shots/float-light.png) | [開](../../.cache/u7/shots/float-dark.png) | [開](../../.cache/u7/shots/float-island.png) | [開](../../.cache/u7/shots/float-island-dark.png) |
| 懸浮框・精簡列 | [開](../../.cache/u7/shots/float-compact-light.png) | [開](../../.cache/u7/shots/float-compact-dark.png) | [開](../../.cache/u7/shots/float-compact-island.png) | [開](../../.cache/u7/shots/float-compact-island-dark.png) |
| 設定頁（短視窗、含捲軸） | [開](../../.cache/u7/scroll/settings-light.png) | [開](../../.cache/u7/scroll/settings-dark.png) | [開](../../.cache/u7/scroll/settings-island.png) | — |
| 模型不在清單 | [開](../../.cache/u7/shots/missing-light.png) | [開](../../.cache/u7/shots/missing-dark.png) | [開](../../.cache/u7/shots/missing-island.png) | [開](../../.cache/u7/shots/missing-island-dark.png) |
| 計劃模式 | [開](../../.cache/u7/shots/plan-light.png) | [開](../../.cache/u7/shots/plan-dark.png) | [開](../../.cache/u7/shots/plan-island.png) | [開](../../.cache/u7/shots/plan-island-dark.png) |
| 元件全覽與即時對比度 | [開](../../.cache/u7/shots/gallery-light.png) | [開](../../.cache/u7/shots/gallery-dark.png) | [開](../../.cache/u7/shots/gallery-island.png) | [開](../../.cache/u7/shots/gallery-island-dark.png) |

- 局部截圖在 `.cache/u7/crops/`，放大圖在 `.cache/u7/zoom/`，短視窗捲軸在 `.cache/u7/scroll/`（含 `*-edge*.png` 捲軸邊緣）。
- `shots/settings-*.png` 是 U6 預覽缺 API 時的空白頁，不能當證據；設定頁請看 `scroll/settings-*.png`，原因見「決定」第 5 條。

---

## 怎麼做的

1. **對象**：直接開 U6 的離線預覽 `.cache/u6/app.html` 和 `preview.html`。它們掛載真實的 `src/renderer/main.tsx`、`status-badge.tsx`，直接連結 `src/renderer/` 的 CSS。先用 `find src -newer .cache/u6/app.js` 確認建置後沒有原始碼再改過，所以預覽就是現在的程式。只讀這個資料夾，沒有寫入。
2. **瀏覽器**：本機 Edge 127 無頭模式，透過專案已安裝的 Playwright 1.49.1 驅動。設定檔放 `.cache/u7/edge-profile`，暫存導到 `.cache/u7/tmp`，離線、減少動態效果，不用使用者的 Edge 資料。另加兩個設定：
   - `--disable-lcd-text`：次像素反鋸齒會在字邊產生彩邊，像素掃描會誤報成黃色。
   - 取消 Playwright 預設的 `--hide-scrollbars`：否則截圖看不到捲軸。U6 的截圖也受這個影響。
3. **每頁自動檢查**（`.cache/u7/lib.cjs` 的 `audit()`）：
   - 疊合祖先底色和透明度，算每段文字的實際對比。
   - 圓點、圓圈、淡底圖示對底色的對比。
   - 逐元素讀取計算後的顏色（含偽元素、陰影、漸層、進度條）。黃色用規格 11.3 的門檻（色相 30°～70°、飽和度 ≥ 0.4、亮度 0.20～0.98）；紅色用本次自訂的門檻（色相 ≤ 18° 或 ≥ 340°、飽和度 ≥ 0.3、亮度 0.20～0.90），再逐筆確認是不是錯誤。
   - 量所有可捲動區的捲軸偽元素和標準屬性。
   - 量元件的邊框、圓角、裁切、游標、可聚焦性和圖示種類。
   - 掃描樣式表裡作用在元件上的懸停或手指游標規則。
4. **懸停比對**：每頁逐一把滑鼠移到每種元件上，比較前後 11 項計算樣式（`run.cjs` 的 `hoverTest`）。
5. **像素掃描**：隱藏畫布、圖片與美術底後再截一次，以 24px 格子統計黃色像素。可疑的格子用 `zoom.cjs` 放大檢查。
6. **補拍的狀態**：U6 的假資料沒有暫停、失敗、允許命令、worktree 卡。`extra.cjs` 用頁內 init script 改快照，只影響當次瀏覽器頁面，沒動 `.cache/u6` 的檔案。
7. **原始碼核對**：逐條對照規格第 6、7、8 節的選擇器（島嶼卡片、懸浮框外框、額度列、接力對話框、破壞性按鈕、房間焦點環），並搜尋舊變數、emoji 與標準捲軸屬性。

## 測試指令與結果

都在專案根目錄執行。重現方式：先跑 `node .cache/u7/run.cjs`，其他腳本都可以單獨重跑。`run.cjs` 可以加畫面名稱，只重跑指定畫面，結果會併入現有的 `audit.json`。

| 指令 | 結果 | 紀錄 |
|---|---|---|
| `node .cache/u7/run.cjs` | 18 畫面 × 4 主題＝72 頁，結束碼 0；只有設定頁因預覽缺 API 出錯（見「決定」第 5 條） | [run2.log](../../.cache/u7/run2.log)、[audit.json](../../.cache/u7/audit.json) |
| `node .cache/u7/analyze.cjs` | 低對比文字 4 筆，都是 M2；停用按鈕 16 筆，依慣例不計。黃色只有房間美術漸層，四種主題各 1 筆。紅色 44 筆，全屬錯誤。元件問題 16 筆，全部是泡泡的游標 `auto`（見「決定」第 7 條）。懸停變化 1 筆（見「決定」第 6 條）。低於 3:1 的圖形 4 筆，都是 I6 的圓點 | [audit-summary.txt](../../.cache/u7/audit-summary.txt) |
| `node .cache/u7/scroll.cjs` | 6 情境 × 3 主題。17 個可捲動區共 51 次量測，全部 10px、無箭頭、透明軌道；設定頁以頁內替身補 API 後正常 | [scroll.json](../../.cache/u7/scroll.json) |
| `node .cache/u7/extra.cjs` | 暫停、失敗、允許命令、worktree 卡三主題各 1 張；紅色只在「失敗」和錯誤提示；無低對比 | [extra.json](../../.cache/u7/extra.json) |
| `node .cache/u7/sheet.cjs` | 6 張拼圖 | `.cache/u7/sheets/` |
| `npm test` | 85 個測試檔、821 個測試全部通過，結束碼 0（356.71 秒） | [npm-test.log](../../.cache/u7/npm-test.log) |
| `npm run build` | `tsc --noEmit` 沒有錯誤，`electron-vite build` 完成，結束碼 0 | [npm-build.log](../../.cache/u7/npm-build.log) |

## 決定與理由

1. **直接用 U6 的預覽，不另外重建。** 計劃允許用 U6 的預覽頁；確認沒有原始碼比 `app.js` 新，重建結果會相同，還會多寫一份產物。
2. **多拍「島嶼／系統深色」。** 計劃只要求淺色、深色、島嶼三種；島嶼主題會跟著系統深淺切換，深色那組色值不同，所以多拍一欄。M2 在兩種系統外觀都不到 4.5:1。「跟隨系統」和淺色、深色的色值相同（規格 2.2）；U6 回報已驗過切換淺、深和系統時，外框、請求卡上框和完成點都同步變色，所以本次沒有另拍。
3. **原本就有的低對比也列為必修（M2）。** 4.5:1 是計劃明定的門檻，位置又是側欄顯示對話狀態的那一行，改法很小。已在條目註明「原本就有，不是 U6 造成」。
4. **照規格做、但不符合計劃檢查項目的也列為必修（M3）。** 計劃 U7 的檢查項目寫明「又不會被看成按鈕」。建議的改法維持「等你處理是最深一階」，不推翻規格 D2。
5. **設定頁用頁內替身補 API。** U6 的 `mock.js` 沒有 `islandExecutable` 等設定頁會呼叫的 API，所以主套件的設定頁是空白。`scroll.cjs` 只在當次頁面補上回傳空值的替身（`islandExecutable`、`shortcut`、`detect`、`platform`、`storage`、`checkpoints`、`agentCatalog` 等），設定頁就能正常顯示並驗捲軸；沒有改 U6 的檔案。
6. **唯一一次「懸停後樣式改變」判定為誤報。** 精簡列的「完成」圓點在懸停前後從實心 ✓ 變成空心圈。原因是假資料的完成時間在載入前 1.5 秒，「剛完成」姿勢只維持 3 秒；懸停時剛好到期。樣式表沒有任何作用在 `.sdot` 的懸停規則。
7. **泡泡的游標 `auto` 不列問題。** 島嶼頁泡泡設了 `user-select: text`（`islands.css:119`），停在字上是 I 形；懸浮框泡泡是 `user-select: none`（`float.css:122`），顯示一般箭頭。兩者都不是手指，也不在規格 3.0 的元件表內；泡泡的 2px 框是規格第 6 節的設計。
8. **`npm test` 和 `npm run build` 照共通規則第 5 條執行。** 前者由專案的 `scripts/run.cjs` 把暫存放到 `.cache/test`；後者重新產生 `out/`。兩者都是專案工具既定的輸出位置。

## 未驗證

- **沒有啟動 Electron，沒有跑 E2E**，沒有呼叫任何模型，也沒有用真實使用者資料。以下只能在 Electron 裡驗，本次未驗證：懸浮框的透明視窗與桌面底色、高 DPI、原生 `title` 的系統提示外觀、輸入法、讀屏軟體。
- **假資料沒有的狀態，只核對了原始碼、沒有截圖**：
  - 計劃卡等你決定（`.approval.plan-card.waiting`）
  - worktree 已合併、衝突、合併後又被改
  - 群聊（想睡的成員、系統列、首次說明、家族錯誤）
  - 時間軸的等待批准區段
  - 檢查點、檔案面板、改動預覽的差異色
  - 代理目錄的已安裝、版本舊
  - 驗證列、回執標籤
  - 預算用完、額度暫停的實際倒數
- **動畫**：截圖全程開啟「減少動態效果」，呼吸點與信箱外圈的動畫本次沒有再驗；U6 回報已驗過開啟後進行中圓點不再呼吸。
- **語言**：只驗了繁體中文介面，其他七種語言的版面沒有逐頁檢查。
- **對比度**：用祖先底色疊合計算，不包含疊在別的元素、畫布或漸層上的情況。這類文字（島嶼美術上的島名、泡泡）都有自己的不透明底，所以不受影響。

## 本次使用測試觀察

- **交接好用：** U6 回報裡的「給 U7：怎麼開」表格，加上預覽頁的情境連結，讓驗收幾乎不用讀程式就能開始。建議以後的 UI 分工都附這種表格。
- **截圖工具的兩個坑，建議寫進共用說明：**
  - Playwright 無頭模式預設隱藏捲軸，U6 的截圖因此看不到捲軸，捲軸驗收只能靠計算值。
  - 次像素反鋸齒會讓像素掃描誤報黃色。
  - 兩者都在 `.cache/u7/lib.cjs` 開頭用一行設定解決。
- **假資料最好凍結時間：** 「剛完成」只維持 3 秒、天空跟本機時間走，同一個情境在不同秒數截到的畫面會不同。這次因此出現一次懸停誤報。建議預覽替身提供固定時鐘參數。
- **預覽替身應涵蓋設定頁：** 設定頁會呼叫 `islandExecutable` 等 API，U6 的替身沒有，主套件的設定頁因此空白。
- **中途因額度中斷一次，接續順利：** 所有腳本的輸出都寫在 `.cache/u7/`，可以單獨重跑，接續時不必重做已完成的部分。

## 暫存（請總監清理）

- `.cache/u7/`（約 16 MB）：
  - 截圖與證據：`shots/`、`crops/`、`zoom/`、`scroll/`、`extra/`、`sheets/`
  - 檢查結果：`audit.json`、`audit-summary.txt`、`scroll.json`、`extra.json`
  - 執行紀錄：`run.log`、`run2.log`、`npm-test.log`、`npm-build.log`
  - 腳本：`lib.cjs`、`run.cjs`、`analyze.cjs`、`scroll.cjs`、`extra.cjs`、`sheet.cjs`、`zoom.cjs`、`smoke.cjs`
  - 瀏覽器設定檔與暫存：`edge-profile/`、`tmp/`

  回報裡的連結都指向這裡，請在必修項目修完、不再需要截圖後再清。`run.log` 是第一輪的紀錄（當時捲軸被隱藏），以 `run2.log` 為準。
- `npm test` 在 `.cache/test/` 產生的暫存，`npm run build` 重新產生的 `out/`，都是專案工具的既定輸出。
- 沒有修改任何產品檔案、依賴、鎖檔、計劃、規格或 `.cache/u6/`。
