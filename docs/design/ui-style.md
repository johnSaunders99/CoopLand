# 碼嶼 CoopLand 介面樣式規格（U4 定案）

> - 定案：2026-12-19，U4 分工。使用者不另外審核。U6 依本文件套用，U7 依本文件驗收。
> - 預覽：`docs/design/ui-style.html`。單一檔案，雙擊就能開，不連網；四種主題並排展示全部元件，頁尾有即時算出的對比度表。
> - 行號是 2026-12-19 讀取時的位置，套用時**以選擇器和文字搜尋為準**。
>   - U3 同時在改 `style.css`、`chat.css`、`modes.css`、`group-chat.css`、`tasks.css`。
>   - `task-page.tsx` 在寫規格期間被其他分工大幅改寫（`Editor` 改名為 `AssignmentEditor`，約 +412／−168 行）。8.2 和第 9 節的行號已在 23:38 重新對過，之後仍可能再變。
> - 優先級：**P1** 必做，U7 照此驗收；**P2** 建議做，沒做要在 U6 回報說明；**P3** 可順手做。

---

## 0. 一頁看懂

**三條原則**

1. 狀態、模式、提示都從同一條**色階**取色。色階只用 `--accent`、`--ink`、`--paper`、`--on` 以 `color-mix` 算出，錯誤另用 `--alert`。新變數只在 `:root` 宣告一次，四種主題自動跟著變，深色主題自動反過來。
2. **能點的才像按鈕**：有邊框、7px 圓角、滑鼠移上去會變。狀態、模式、提示都沒有邊框、不會變，形狀和大小也不同，但都比內文顯眼。
3. **黃色全部拿掉，紅色只給錯誤。**「等你處理」用最深的一階，並加圖示。「完成」用比大按鈕淡一點的實心底，並加 ✓。

**色階（由深到淡）**

| 階 | 變數 | 字色 | 用在哪裡 | 淺色主題看起來 |
|---|---|---|---|---|
| 參考：大按鈕 | `--accent` | `--on` | 主要按鈕（不改） | 黑底白字 |
| 1 等你處理 | `--tone-wait` | `--on` | 等你批准、等你回答、待驗收、缺交付物、可能卡住 | 近黑底白字＋「!」 |
| 2 完成 | `--tone-done` | `--on` | 完成 | 深灰底白字＋「✓」 |
| 3 實心 | `--tone-solid` | `--on` | 停住的狀態（暫停、等額度、預算用完）、危險模式、實心提示、自訂提示 | 灰黑底白字 |
| 4 淡底 | `--tone-soft` | `--ink` | 進行中、安靜的狀態、安全模式、淡提示、大提示框的底 | 淺灰底黑字 |
| 錯誤 | `--tone-error`（就是 `--alert`） | `--on` | 失敗、出錯、送出失敗 | 紅底白字＋「×」 |

**六種色調**：每個狀態都歸到其中一種，對照見第 4 節。

| 色調 | 外觀 | 例子 |
|---|---|---|
| `wait` 等你處理 | 第 1 階實心＋「!」或「?」 | 等你批准、等你回答、待驗收、可能卡住、需要你 3 |
| `done` 完成 | 第 2 階實心＋「✓」 | 完成、已合併、驗證通過 |
| `error` 錯誤 | 紅色實心＋「×」 | 失敗、出錯、送出失敗、驗證失敗 |
| `hold` 停住 | 第 3 階實心＋專屬圖示 | 暫停（‖）、等額度（時鐘）、預算用完（⇥） |
| `busy` 進行中 | 淡底＋會呼吸的實心點 | 進行中、思考中、驗證中（轉圈）、壓縮中 |
| `quiet` 安靜 | 淡底＋空心圈或小圖示 | 排隊、可派工、待命、已停止（■）、已接力（→） |

---

## 1. 盤點（現況）

### 1.1 狀態和出現的位置

計劃列的十種狀態，加上程式裡實際存在、但會影響配色的幾種。「—」表示那個位置不會出現。

| 狀態（程式代碼） | 任務看板 | 聊天標題 | 輸入框 | 收件匣 | 懸浮框 | 島嶼頁 | 房間 | 側欄 |
|---|---|---|---|---|---|---|---|---|
| 排隊（分工 `queued`、`ready`、`blocked`、`draft`） | 卡片粗體字「排隊中／可派工／等 A」；欄「排隊」 | — | — | — | — | — | — | — |
| 執行中（對話 `running`、`quiet`；分工 `running`） | 粗體「進行中」；島色上框；欄「進行中」；任務列藍點 `#3f7fc1` | `.status-chip.tone-busy` 主色點閃爍 | `.status i` 主色點，不閃 | — | 精簡列綠點 `#5ee0a0` | 小人動畫，泡泡只在懸停時出現 | `.room-status` 文字 | 主色 ● |
| 等你批准／回答（`approval`、`question`） | 卡片 `.asking` 黃框；`.work-live.warning` 黃條；欄「需要你」黃頂線黃字；任務列琥珀點 `#c08a2b`；`.waitnote` 黃字 | `.status-chip.tone-wait` 黃字黃框；任務對話 `.peer-switch button.warn` 黃底；專注膠囊 `.chip.warn` | 對話裡 `.approval.waiting` 黃條卡＋黃字標籤 | ◇ 符號＋文字；側欄「需要你」紅底數字 `.has-items` | 黃點 `#ffcb47`；泡泡琥珀 `#ffdf91`；請求卡金頂線 `#c39b57`；信件角標 `#ffdc9a` | 泡泡琥珀；碼頭信箱 `.lit` 黃光 | 文字 | `i.waiting` 黃 ● |
| 驗證中（分工 `verifying`；驗證 `queued`、`running`） | 粗體「驗證中」；`.verify-line` 灰字 | — | 對話裡 `.verify-row` | — | — | — | — | — |
| 完成（對話 `done`；分工 `done`） | 粗體「完成」，**沒有顏色**；交付物 `.pill` | 和待命一樣是灰點，**沒有完成色** | `.compose-note` 灰字 | ✓＋文字 | 黃點 `#ffe066` | 歡呼 3 秒；長任務卡 `#fff5d8`，兩張就冒捲軸 | 文字 | 主色 ● |
| 失敗（對話 `failed`、`loop`、`stuck`；分工 `failed`） | 粗體「失敗」；`r.error` 用 `.warning` **黃條** | `.tone-bad` 紅 | 文字 | △＋文字 | 紅點 `#f26550`；泡泡粉 `#ffd9cf` | 泡泡粉；困惑動畫 | 文字 | `i.failed` 紅 ● |
| 暫停（整個任務停住 `t.halted`） | `.taskstate.halted` 黃條框＋「繼續任務」；任務列琥珀點 | — | — | — | — | — | — | — |
| 等額度（對話 `limit`；分工 `paused`；卡片「等額度重置」） | 粗體「額度暫停／等額度重置」 | `.tone-bad` **紅**；`.pause` 黃底框 | 狀態列文字 | △ limit、quota | 藍點 `#9ab4d6` | 睡覺＋泡泡「額度暫停，N 後重置」 | 文字 | **紅** ●；額度列 `.q80` 琥珀、`.q95` 紅 |
| 預算用完（卡片「預算已用完」；回合 `stopped` 且 reason 是 budget） | 粗體「預算已用完」 | 灰點 | 狀態列文字 | ◇ budget＋「繼續」 | — | — | — | — |
| 已停止（對話 `stopped`；分工 `stopped`） | 粗體「已停止」；欄「需要你」 | 灰點 | 回合尾「繼續」 | — | — | — | — | 灰 |
| 待命、已接力（`idle`、`relayed`） | — | 灰點 | 文字 | — | 灰點 `#8ea4b2` | 待命動畫 | 文字 | 主色 ● |
| 群聊成員想睡（`sleepy`、`asleep`） | — | — | — | — | — | — | — | 群聊成員列黃字、系統列黃底 |

### 1.2 特殊模式和出現的位置

| 模式 | 現在的樣子 | 缺口 |
|---|---|---|
| ACP 的 Turbo | 輸入框上方 `.turbo-warning`（`#b48219` 左條；U3 在 `.compose > .turbo-warning` 改成透明）；狀態列 `<strong>Turbo · </strong>`；聊天標題 notices 的 `<strong>`；島嶼分割畫面 `ChatPicker` 的 `<b>Turbo</b>`；泡泡文字前綴「Turbo · 」；對話裡 `turbo-record` 摺疊列；接力對話框 `.turbo-warning` | 粗體字，看起來像一般文字 |
| 其他島的完全存取 | 只出現在選項摘要文字和選單 | **畫面上幾乎看不到**，危險程度和 Turbo 一樣 |
| 唯讀 | 選項摘要文字；草稿的權限選單；接力對話框一行純文字 | 看板上看不到 |
| 計劃模式 | 選項摘要「規劃」；對話裡 `.plan-card`（主色左條） | 沒有模式標示 |
| worktree（獨立工作區） | 看板卡片 `.wt-card` 虛線框＋粗體標題；草稿 `.wt-pick` 勾選 | — |
| 允許命令 | 看板卡片 `.allow-on` 灰字＋「關掉」；對話 notices `.worker-grant` 主色字；批准卡的 `.allow-commands` 按鈕 | 灰字不顯眼 |
| 專注模式 | `.focus-pill` 浮動膠囊（狀態、需要你、離開專注） | 沒有「專注中」的標示 |
| 批次 Turbo（R2） | 草稿批次列 `.turbo-warning`（`task.batchWarning`）、`.draft-pick-hint` 說明、「完全存取 × N」文字 | — |
| 接手降級提示（R1） | 接力對話框 `p.danger`，寫死紅字 `#912e26`（`.m4dialog .danger`） | **提示用了錯誤的紅色** |

### 1.3 提示類寫法

| 類別 | 選擇器 | 現在的配色 |
|---|---|---|
| 黃色左條卡 | `.approval.waiting`、`.context-advice`、`.group-notice`、`.taskstate`、`.warning`、`.wt-conflict`、`.board > section.needs`、`.next-plan` | `--attn` 左條＋`--attn` 混 `--line` 的框，或 `--warn` 左條 |
| 黃字 | `.verify-note`、`.cli-notice`、`.cli-newer`、`.cli-version.is-newer`、`.model-missing`、`.delivery-label`、`.waitnote`、`.group-member[data-state] small`、`.agent-row[data-state='old']`、`.group-family [role='alert']` | `--warn` |
| 黃底 | `.peer-switch button.warn`、`.group-line[data-notice]`、`.code-line[data-mark='modified']`、`.pause` | `--warnbg` 或寫死 `#fff5df` |
| 寫死黃色 | 島嶼頁、懸浮框、房間、額度、任務列、提示條 | 見 1.4 |
| 說明文字 | `.draft-pick-hint`、`.compose-note`、`.allow-on` | `--muted` |

### 1.4 盤點時發現的配色問題

| # | 問題 | 位置 |
|---|---|---|
| F1 | **懸浮框視窗沒有設 `data-theme`**，永遠用島嶼配色（跟著系統深淺）。選淺色或深色主題時，懸浮框不會跟著變。 | `main.tsx` 2684-2688（`#float` 直接 render `<FloatBar />`，主題 effect 只在 `App` 約 307-313 行） |
| F2 | 接力、額度對話框 `.m4dialog` 寫死淺色，**深色主題下仍是淺底**。 | `style.css` 約 610-621 |
| F3 | 改動預覽 `flow.css` 和熱度圖 `stats.css` 用 `prefers-color-scheme` 判斷深淺，不跟 App 主題。選淺色、但系統是深色時，改動預覽是深色塊。 | `flow.css` 29-38；`stats.css` 30 |
| F4 | `.cp-file .added/.removed` 寫死深色底，淺色主題下是深色塊。 | `style.css` 約 733-740 |
| F5 | **錯誤用了黃色提示**：看板卡片的 `r.error` 和 worktree 錯誤都用 `.warning`；群聊家族的錯誤 `[role='alert']` 用 `--warn`。 | `task-page.tsx` 1348；`worktree-card.tsx` 136；`group-chat.css` 296 |
| F6 | **紅色用在非錯誤**：額度用盡（`limit`）在聊天標題和側欄是紅色；收件匣數字是紅底；`.q95` 紅字；R1 降級提示紅字；停止按鈕紅字。 | `chat-chrome.tsx` 119；`main.tsx` 969；`tasks.css` 270；`style.css` 580、992、465 |
| F7 | 「完成」沒有任何顏色：聊天標題的完成和待命都是灰點。 | `chat-chrome.tsx` 118-125 |
| F8 | Codex／Claude 的完全存取在畫面上幾乎看不到。 | 見 1.2 |
| F9 | `.float-pan` 設了 `scrollbar-width: thin`。Chromium 121 以後，設了標準捲軸屬性的元素會**忽略** `::-webkit-scrollbar`，統一捲軸時要拿掉。已用本機 Edge 127 實測確認（`.cache/u4/scrollbar-test.png`）。 | `float.css` 52 |
| F10 | 島嶼頁長任務卡片每張約 32px 高，區塊限高 62px，**兩張就出現 Windows 預設捲軸**。 | `islands.css` 138-150 |
| F11 | 盤點到的黃色和警告色：`var(--warn/--warnbg/--attn)` 共 67 處，另有寫死的黃、琥珀、米黃約 30 處。 | 第 8 節逐條列出 |

---

## 2. 顏色變數

### 2.1 新變數（照抄進 `style.css` 最上面的 `:root`）

```css
:root {
    /* U4 tones. Declared once: every theme only sets the base variables, these follow. */
    --tone-wait: color-mix(in srgb, var(--ink) 80%, var(--accent)); /* deepest: waiting on you */
    --tone-done: color-mix(in srgb, var(--accent) 86%, var(--paper)); /* a step lighter than the big button */
    --tone-solid: color-mix(in srgb, var(--ink) 70%, var(--paper)); /* grey-black: held states, risky modes, solid hints */
    --tone-error: var(--alert); /* red is for errors only */
    --tone-soft: color-mix(in srgb, var(--ink) 9%, transparent); /* tint: busy, quiet, safe modes, hint bodies */
    --tone-done-soft: color-mix(in srgb, var(--accent) 14%, transparent);
    --tone-error-soft: color-mix(in srgb, var(--alert) 12%, transparent);
    --scroll-thumb: color-mix(in srgb, var(--ink) 55%, transparent);
    --scroll-thumb-hover: color-mix(in srgb, var(--accent) 80%, transparent);
}
```

- 為什麼只宣告一次：`chat.css` 的 `:root[data-theme=…]` 和 `style.css` 的 `@media (prefers-color-scheme: dark) :root` 都在同一個 `<html>` 上改基礎變數，`--tone-*` 會用最後生效的基礎變數計算。盤點確認沒有任何元件在局部覆寫 `--accent`、`--ink`、`--paper`、`--on`，所以不必在四個主題區塊各抄一份，也不會漂移。
- 實心色階用 `--paper` 混色，所以色值固定、對比度可預期。淡底用 `transparent` 混色，疊在 `--paper`、`--card`、`--side` 上都會比底色深一點；放在側欄或看板欄的灰底上也不會消失。
- `color-mix` 從 Chromium 111 開始支援。專案用的 Electron 39 內建的 Chromium 比它新，不需要備援寫法。
  - 預覽頁已在本機 Edge 127（Chromium 127）實際算過，結果和 2.3、2.4 的表一致。

### 2.2 輸入：各主題的基礎變數（現有，不改）

| 變數 | 島嶼（系統淺色） | 島嶼（系統深色） | 淺色 | 深色 |
|---|---|---|---|---|
| `--paper` | `#f8f8f3` | `#18231e` | `#ffffff` | `#121212` |
| `--card` | `#fffefa` | `#202f27` | `#ffffff` | `#1b1b1b` |
| `--side` | `#edf0e8` | `#14241c` | `#f5f5f5` | `#0c0c0c` |
| `--ink` | `#20362d` | `#e2eee3` | `#161616` | `#ececec` |
| `--accent` | `#28684b` | `#94d5ad` | `#1d1d1d` | `#ececec` |
| `--on` | `#ffffff` | `#102b1d` | `#ffffff` | `#121212` |
| `--alert` | `#913e32` | `#ffb2a3` | `#a33a2d` | `#ff9f90` |

「島嶼」主題會跟著系統深淺切換，所以列兩欄。「跟隨系統」（`data-theme='system'`）在系統淺色時用「淺色」那欄，系統深色時用「深色」那欄，色值完全相同，不另列。

### 2.3 實際色值

由 `.cache/u4/tones.py` 照 2.1 的公式計算；淡底和捲軸是疊在 `--paper` 上的結果。預覽頁頁尾會用瀏覽器實際算出的顏色再算一次。

| 變數 | 島嶼（系統淺色） | 島嶼（系統深色） | 淺色 | 深色 |
|---|---|---|---|---|
| `--tone-wait` | `#224033` | `#d2e9d8` | `#171717` | `#ececec` |
| `--tone-done` | `#457c63` | `#83bc99` | `#3d3d3d` | `#cdcdcd` |
| `--tone-solid` | `#617068` | `#a5b1a8` | `#5c5c5c` | `#ababab` |
| `--tone-error` | `#913e32` | `#ffb2a3` | `#a33a2d` | `#ff9f90` |
| `--tone-soft` | `#e5e7e1` | `#2a3530` | `#eaeaea` | `#262626` |
| `--tone-done-soft` | `#dbe4db` | `#293c32` | `#dfdfdf` | `#313131` |
| `--tone-error-soft` | `#ece2dc` | `#34342e` | `#f4e7e6` | `#2e2321` |
| `--scroll-thumb` | `#818d86` | `#87938a` | `#7f7f7f` | `#8a8a8a` |
| `--scroll-thumb-hover` | `#52856d` | `#7bb190` | `#4a4a4a` | `#c0c0c0` |

### 2.4 對比度

字和底（目標 ≥ 4.5:1，粗體表示通過）：

| 字 / 底 | 島嶼（系統淺色） | 島嶼（系統深色） | 淺色 | 深色 |
|---|---|---|---|---|
| `--tone-wait` 底 / `--on` 字 | **11.36** | **11.84** | **17.86** | **15.86** |
| `--tone-done` 底 / `--on` 字 | **4.86** | **6.94** | **10.92** | **11.84** |
| `--tone-solid` 底 / `--on` 字 | **5.21** | **6.84** | **6.70** | **8.12** |
| `--tone-error` 底 / `--on` 字 | **7.15** | **8.77** | **6.56** | **9.47** |
| `--tone-soft` 底（疊在 paper）/ `--ink` 字 | **10.32** | **10.61** | **15.05** | **12.87** |
| `--tone-soft` 底（疊在 side）/ `--ink` 字 | **9.57** | **10.62** | **13.83** | **13.77** |
| `--tone-done-soft` 底 / `--ink` 字 | **9.91** | **9.84** | **13.63** | **11.09** |
| `--tone-error-soft` 底 / `--ink` 字 | **10.10** | **10.47** | **15.04** | **12.88** |
| `--tone-error-soft` 底 / `--alert` 字 | **5.59** | **7.24** | **5.45** | **7.69** |
| `--alert` 字 / `--paper` 底 | **6.71** | **9.36** | **6.56** | **9.47** |
| `--alert` 字 / `--card` 底 | **7.08** | **8.11** | **6.56** | **8.71** |
| 自訂提示：`--tone-solid` 底 / `--on` 字 | **5.21** | **6.84** | **6.70** | **8.12** |
| （參考）按鈕 `--accent` / `--on` | **6.62** | **8.94** | **16.86** | **15.86** |
| （參考）內文 `--ink` / `--paper` | **12.12** | **13.54** | **18.10** | **15.86** |
| （**禁止**）`--tone-soft` 底 / `--muted` 字 | 4.23 ✗ | **6.09** | **5.39** | **6.10** |

圖形（圓點、捲軸滑塊，非文字，目標 ≥ 3:1）：

| 圖形 / 底 | 島嶼（系統淺色） | 島嶼（系統深色） | 淺色 | 深色 |
|---|---|---|---|---|
| 捲軸滑塊 / `--paper` | 3.23 | 5.05 | 4.01 | 5.42 |
| 捲軸滑塊 / `--side` | 3.14 | 5.04 | 3.92 | 5.46 |
| 捲軸滑塊（懸停）/ `--paper` | 4.01 | 6.60 | 8.83 | 10.34 |
| 等你處理圓點 / `--side` | 9.87 | 12.63 | 16.38 | 16.56 |
| 完成圓點 / `--side` | 4.22 | 7.41 | 10.02 | 12.37 |
| 實心圓點 / `--side` | 4.52 | 7.29 | 6.14 | 8.48 |
| 錯誤圓點 / `--side` | 6.20 | 9.35 | 6.02 | 9.89 |
| 實心圓點 / `--tone-soft` | 4.16 | 5.72 | 5.57 | 6.59 |

層級差（兩個底色之間的亮度比，只供參考）：

| 兩階 | 島嶼（系統淺色） | 島嶼（系統深色） | 淺色 | 深色 |
|---|---|---|---|---|
| 等你處理 ↔ 按鈕 | 1.72 | 1.32 | 1.06 | 1.00 |
| 完成 ↔ 按鈕 | 1.36 | 1.29 | 1.54 | 1.34 |
| 完成 ↔ 實心 | 1.07 | 1.02 | 1.63 | 1.46 |
| 等你處理 ↔ 完成 | 2.34 | 1.71 | 1.64 | 1.34 |

- 淺色、深色主題：等你處理、完成、實心三階的深淺看得出來。
- 島嶼主題：完成（綠）和實心（灰綠）深淺接近，靠**色相**分開；再加上圖示（✓ 對 ‖、時鐘），色弱也分得出來。
- 黑白主題的「等你處理」和大按鈕一樣深。使用者要求它用最深的一階；和按鈕的區分靠形狀、沒有邊框、尺寸和「!」圖示（見 3.0）。

### 2.5 用色規則

1. 實心底（`--tone-wait`、`--tone-done`、`--tone-solid`、`--tone-error`）一律配 `--on` 字。
2. 淡底（`--tone-soft`、`--tone-done-soft`、`--tone-error-soft`）一律配 `--ink` 字。**淡底裡不用 `--muted`**（島嶼淺色只有 4.23:1）。次要文字改用 `--ink` 加小一號字。
3. `--alert` 只用在錯誤：錯誤狀態、錯誤訊息、驗證失敗、破壞性按鈕的字（見決定 D11）。
4. 色調變數只當**底色、左條、圓點、圖示**用，不拿來當內文字色。要強調文字，用 `--ink` 加粗，或前面放一個狀態標籤。
5. 不准再寫死任何狀態、模式、提示用的顏色。例外只有第 10 節的清單。
6. **放在美術畫面上的淡色元素，改用不透明的 `--card` 底。** 美術畫面指島嶼頁的天空、房間、懸浮框外的桌面。這些地方的底色不跟主題變；`--tone-soft` 是半透明，疊在天空藍上，深色主題的淺色字會看不清。實心色階本來就不透明，不受影響。

### 2.6 要拿掉的變數（P1）

- `--warn`、`--warnbg`、`--attn`：第 8 節的用處全部換掉後，從 `style.css` 的 `:root` 和深色 `@media`、`chat.css` 的 light、dark、兩段 system 裡刪除。
- U6 的 `ui-colors.test.ts` 要擋住它們再出現（見 11.3）。

---

## 3. 元件

完整 CSS 在預覽頁 `ui-style.html` 的 `<style>` 裡：

- 可以照抄的有三段：
  - `Derived tones` 那段：把 `.theme` 換成 `:root`，內容就是 2.1。
  - `Components (ui-style.md section 3)` 那段。
  - `Scrollbars` 那段：把 `.theme ::-webkit-scrollbar` 換成 `::-webkit-scrollbar`。
- `Scenes`、`Islands page`、`Float window` 等段落只是示意，不要照抄；產品的版面以既有 CSS 為準。
- 圖示的 SVG 在同一個檔案的 `<svg id="sprite">` 裡。

### 3.0 和按鈕怎麼分

| | 按鈕（不改） | 狀態標籤 | 模式標籤 | 小提示 | 大提示框 |
|---|---|---|---|---|---|
| 形狀 | 7px 圓角；chip 按鈕是膠囊 | 4px 圓角的矩形 | 左端尖角的吊牌 | 6px 圓角的區塊 | 10px 圓角，左側 4px 色條 |
| 邊框 | 1px `--line` | 無 | 無 | 無 | 無 |
| 高度和字 | 約 30px，13–14px | 20px，12px 半粗 | 20px，11.5px 粗體 | 依內容，12.5px | 依內容，13px |
| 滑鼠懸停 | 底色變 `--active`、框變 `--accent` | **不變** | **不變** | **不變** | **不變**（裡面的按鈕照常會變） |
| 游標 | pointer | default | default | default | default |
| 能聚焦 | 能 | 不能 | 不能 | 不能 | 不能（裡面的按鈕能） |
| HTML | `<button>` | `<span>` | `<span>` | `<p>` 或 `<div>` | `<section>` 或 `<div>` |

島嶼頁的長任務卡片和「+n」**能點**，所以照按鈕的規則做（見第 6 節）。

### 3.1 狀態標籤 `StatusBadge`

```html
<span class="badge wait"><svg class="ic"><use href="#i-wait"/></svg><span>等你批准</span></span>
<span class="badge busy"><i class="pulse"></i><span>思考中</span></span>
```

- 尺寸：高 20px，左右留白 6px／8px，圖示 12px、間距 5px，字 12px、粗細 650。小號 `.sm` 高 18px、字 11px，用在看板卡片和收件匣。
- 最多 24em 寬，超出顯示「…」；全文放原生 `title`（見第 9 節）。
- 色調：`wait`、`done`、`hold`、`error` 用實心底；`busy`、`quiet` 用淡底，裡面的點或圖示用 `--tone-solid`。
- 必定帶圖示或點。**「等你處理」一定要有「!」或「?」**，不能只靠顏色。
- 不加 `role="status"`：一頁有很多標籤，全部當成即時朗讀區會吵；需要朗讀的地方沿用原本的 `role`。

| class | 底 | 字 | 前面的符號 |
|---|---|---|---|
| `.badge.wait` | `--tone-wait` | `--on` | `#i-wait`（!）或 `#i-ask`（?） |
| `.badge.done` | `--tone-done` | `--on` | `#i-done`（✓） |
| `.badge.error` | `--tone-error` | `--on` | `#i-error`（×） |
| `.badge.hold` | `--tone-solid` | `--on` | `#i-pause`、`#i-clock`、`#i-limit` |
| `.badge.busy` | `--tone-soft` | `--ink` | `.pulse` 實心點（呼吸）；驗證中用 `.spin` 轉圈 |
| `.badge.quiet` | `--tone-soft` | `--ink` | `.ring` 空心圈；已停止 `#i-stop`；已接力 `#i-relay` |

### 3.2 狀態圓點 `StatusDot`

用在側欄對話列、輸入框狀態列、任務列和懸浮框精簡列這類只有一點空間的地方。

| 色調 | 樣子 |
|---|---|
| `busy` | 8px 實心點，`--tone-solid`，呼吸動畫 |
| `quiet` | 8px 空心圈，1.5px `--tone-solid` |
| `wait`、`done`、`hold`、`error` | 14px 圓，填該色調，中間是 10px 的 `--on` 色圖示 |

放在有底色的元件上（懸浮框頭像、精簡列）時，外圈加 2px 底色環：`box-shadow: 0 0 0 2px var(--side)`。

### 3.3 數字徽章 `Count`

- 「需要你 3」、碼頭信箱、懸浮框信件。高 18px，最小寬 18px，膠囊形，字 11px 粗體。
- 有等你批准或回答的請求時用 `wait`：`--tone-wait` 底、`--on` 字。外圈 2px 的底色環，讓它在任何底上都分得出來。
- 只有其他待辦時用 `quiet`：`--tone-soft` 底、`--ink` 字。
- 取代 `.has-items`（紅底）、`.arch-mail`（米黃）、`.float-mail b`（`#ffdc9a`）。

### 3.4 模式標籤 `ModeTag`

```html
<span class="tag solid"><svg class="ic"><use href="#i-bolt"/></svg>Turbo</span>
<span class="tag soft"><svg class="ic"><use href="#i-eye"/></svg>唯讀</span>
```

- 形狀：左端尖角的吊牌，`clip-path: polygon(7px 0, 100% 0, 100% 100%, 7px 100%, 0 50%)`，右側 4px 圓角。尖角讓它和狀態標籤（矩形）、按鈕（圓角加框）都分得開。
- 高 20px，左右留白 12px／8px，字 11.5px 粗體，圖示 12px。

| 模式 | 樣式 | 圖示 | 文字（現有鍵） |
|---|---|---|---|
| ACP 的 Turbo | `.tag.solid` | `#i-bolt` | `models.turbo` |
| 其他島的完全存取 | `.tag.solid` | `#i-unlock` | `chat.fullAccess` |
| 批次 Turbo（R2） | `.tag.solid`，文字後加「× N」 | `#i-bolt` | `models.turbo` |
| 允許命令 | `.tag.solid` | `#i-terminal` | **新增** `allow.tag`「允許命令」 |
| 唯讀 | `.tag.soft` | `#i-eye` | `chat.readOnly` |
| 計劃模式 | `.tag.soft` | `#i-plan` | `plan.mode` |
| 獨立工作區（worktree） | `.tag.soft` | `#i-branch` | `worktree.title` |
| 專注模式 | `.tag.soft` | `#i-focus` | `chat.focus` |
| 接手降級（R1） | 不是標籤，是 3.5 的實心小提示 | `#i-down` | `relay.fallbackAsk` |

會自動放行指令或改檔的模式（Turbo、完全存取、批次 Turbo、允許命令）用實心。其他只改變工作方式的模式用淡底。

### 3.5 小提示 `Hint`

```html
<p class="hint"><svg class="ic"><use href="#i-bolt"/></svg><span>Turbo 會自動允許這段對話的所有檔案修改和指令。</span></p>
```

| class | 底 | 字 | 圖示 | 用在 |
|---|---|---|---|---|
| `.hint`（實心） | `--tone-solid` | `--on`，粗細 600 | `#i-bolt`、`#i-unlock`、`#i-caution`、`#i-down` | 模式風險：Turbo 警告、批次 Turbo、R1 降級、範圍重疊、寫到範圍外 |
| `.hint.soft` | `--tone-soft` | `--ink`，粗細 500 | `#i-info`；需要小心時用 `#i-caution` | 一般說明：CLI 版本較新、模型不在清單、驗證備註、分工已完成、草稿說明 |
| `.hint.wait` | `--tone-wait` | `--on` | `#i-wait` | 一行的「等你處理」 |
| `.hint.error` | `--tone-error-soft`＋左側 3px `--tone-error` | `--ink` | `#i-error`，用 `--tone-error` 色 | 錯誤訊息：卡片錯誤、worktree 錯誤、群聊錯誤 |

- 共通：6px 圓角，留白 5px／10px，字 12.5px、行高 1.5，圖示 14px 靠上對齊。長字串可在任意處換行（`overflow-wrap: anywhere`）。
- **實心小提示裡不放按鈕。** 需要按鈕的用 `.hint.soft` 或大提示框，按鈕照常用一般按鈕樣式。
- 提示開頭已經有模式標籤時（例如 `.allow-on`），提示本身不另放圖示，避免同一個圖示出現兩次。
- `.hint.inline`：在一行文字裡使用時改成 `display: inline-flex`。

### 3.6 大提示框 `HintBox`

```html
<section class="hint-box wait" role="status">
  <div class="hint-head"><span class="badge wait"><svg class="ic"><use href="#i-wait"/></svg><span>等你批准</span></span><b>執行 npm test</b></div>
  <p>內文……</p>
  <div class="actions"><button class="primary">允許</button><button>拒絕</button></div>
</section>
```

- 底：`--tone-soft`。左側 4px 色條用 `box-shadow: inset 4px 0 0 var(--rail)`。圓角 10px，沒有邊框，留白 10px／14px／10px／18px。
- 第一列是狀態標籤加上粗體標題，所以「比一般內容顯眼」；內文 `--ink`，按鈕維持一般樣式。

| class | 左條 `--rail` | 底 | 用在 |
|---|---|---|---|
| `.hint-box`（預設） | `--tone-solid` | `--tone-soft` | 說明、建議：上下文用量建議、群聊首次說明 |
| `.hint-box.wait` | `--tone-wait` | `--tone-soft` | 等你批准的請求卡、下一輪計畫、尚未彙總 |
| `.hint-box.hold` | `--tone-solid` | `--tone-soft` | 任務暫停、額度暫停 |
| `.hint-box.done` | `--tone-done` | `--tone-done-soft` | 已合併的 worktree、全部完成 |
| `.hint-box.error` | `--tone-error` | `--tone-error-soft` | worktree 衝突、`.alert` 錯誤框 |

### 3.7 捲軸（P1，全 App）

照抄進 `style.css`，放在 `:root` 之後：

```css
::-webkit-scrollbar {
    width: 10px;
    height: 10px;
}
::-webkit-scrollbar-track,
::-webkit-scrollbar-corner {
    background: transparent;
}
::-webkit-scrollbar-thumb {
    min-width: 32px;
    min-height: 32px;
    border: 2px solid transparent; /* 6px visible thumb, 2px clear on each side */
    border-radius: 999px;
    background: var(--scroll-thumb) padding-box;
}
::-webkit-scrollbar-thumb:hover,
::-webkit-scrollbar-thumb:active {
    background-color: var(--scroll-thumb-hover);
}
::-webkit-scrollbar-button {
    display: none;
    width: 0;
    height: 0;
}
@supports not selector(::-webkit-scrollbar) {
    * {
        scrollbar-width: thin;
        scrollbar-color: var(--scroll-thumb) transparent;
    }
}
```

- 細：佔 10px，看得到的滑塊 6px（Windows 預設是 17px）。沒有上下箭頭。
- 跟主題同色：平常是 `--ink` 55%，懸停和拖曳時是 `--accent` 80%。島嶼主題懸停時是綠色。
- 軌道透明，角落透明。
- 對比：滑塊對底色在四種主題都 ≥ 3:1（2.4）。
- 拿掉 `.float-pan { scrollbar-width: thin; }`（F9），否則那一區會忽略上面的規則。
- `.float-compact-list` 刻意隱藏捲軸（`scrollbar-width: none` 和 `::-webkit-scrollbar { display: none }`），保留不動。
- `.conversation { scrollbar-gutter: stable; }` 保留。
- 用 webkit 偽元素的理由：這是 Electron（Chromium）專用的 App，偽元素能精準控制寬度、圓角、間隙和懸停。
  - 標準屬性 `scrollbar-color` 在 Windows 仍會畫出上下箭頭，寬度也只能選 `thin`。
  - 已用本機 Edge 127 實測：只用偽元素時是圓角滑塊、沒有箭頭；只用標準屬性時有箭頭；兩者都設時偽元素被忽略。截圖在 `.cache/u4/scrollbar-test.png`。
  - `@supports` 那段只給用其他瀏覽器開預覽頁時使用。

### 3.8 自訂提示 `Tip`

- 樣子：`--tone-solid` 底、`--on` 字，6px 圓角，留白 6px／9px，字 12px、行高 1.5，最寬 `min(320px, 90vw)`，`white-space: pre-line`（保留換行），陰影 `0 6px 18px rgb(0 0 0 / .18)`。
- 行為：滑鼠停 400ms 後出現；鍵盤聚焦時立刻出現；移開、失焦或按 Esc 就消失。用 `position: fixed` 自動避開視窗邊緣，上方放不下就改放下方。
- 無障礙：觸發元素加 `aria-describedby` 指向 `role="tooltip"` 的元素；原本的 `title` 拿掉，避免出現兩個提示。
- 哪些地方要換，見第 9 節。

### 3.9 圖示

一律用單色 SVG（`currentColor`），**不用 emoji**。Windows 會把 ⚡ 這類字元畫成彩色的黃色 emoji，違反「黃色全部拿掉」。

| id | 意思 | | id | 意思 |
|---|---|---|---|---|
| `i-wait` | ！等你處理 | | `i-bolt` | Turbo |
| `i-ask` | ？等你回答 | | `i-unlock` | 完全存取 |
| `i-done` | ✓ 完成 | | `i-eye` | 唯讀 |
| `i-error` | × 錯誤 | | `i-plan` | 計劃模式 |
| `i-pause` | ‖ 暫停 | | `i-branch` | 獨立工作區 |
| `i-clock` | 等額度 | | `i-terminal` | 允許命令 |
| `i-limit` | ⇥ 預算用完 | | `i-focus` | 專注模式 |
| `i-stop` | ■ 已停止 | | `i-down` | ↓ 接手降級 |
| `i-relay` | → 已接力 | | `i-mail` | 信箱 |
| `i-info` | ⓘ 說明 | | `i-chevron` | › 卡片可點 |
| `i-caution` | △ 風險提醒 | | | |

「!」只代表「等你處理」。一般風險提醒用三角形 `i-caution`，兩者不混用。

### 3.10 差異色（D12）

改動預覽、檢查點、檔案面板共用，取代 `flow.css` 和 `.cp-file` 寫死的顏色，以及 `--warnbg` 的「修改」底色：

```css
.diff-add {
    background: var(--tone-done-soft);
    color: var(--ink);
}
.diff-del {
    background: var(--tone-error-soft);
    color: var(--ink);
}
.diff-mod {
    background: color-mix(in srgb, var(--ink) 7%, transparent);
}
```

字的對比度見 2.4 的 `--tone-done-soft`、`--tone-error-soft` 兩列，四種主題都 ≥ 9.8:1。

### 3.11 動畫

- `.pulse`：`opacity` 在 1 和 0.35 之間，週期 1.4 秒。
- `.spin`：轉圈，0.9 秒一圈；沿用 `chat.css` 既有的 `.spin`，邊框色改成 `--tone-solid`。
- 碼頭信箱等你處理時，外圈 `--tone-wait` 環呼吸，週期 1.6 秒。
- `@media (prefers-reduced-motion: reduce)` 下全部停止，只留靜態樣子。

---

## 4. 狀態 → 色調對照

U6 把這些對照集中寫在 `status-badge.tsx` 的一個函式裡（例如 `toneOf`），各頁不要各寫一份。

### 4.1 對話（`threadWatch().state`，`src/shared/watch.ts`）

| state | 文字（現有） | 色調 | 符號 | 現在 |
|---|---|---|---|---|
| `approval` | 等你批准 | wait | `i-wait` | 黃 |
| `question` | 等你回答 | wait | `i-ask` | 黃 |
| `stuck` | 可能卡住 | wait | `i-wait` | 紅 |
| `loop` | 可能繞圈 | wait | `i-wait` | 紅 |
| `failed` | 出錯／異常結束 | error | `i-error` | 紅 |
| `limit` | 額度用盡／額度暫停 | hold | `i-clock` | **紅**（F6） |
| `running`、`thinking`、`quiet` | 進行中、思考中、壓縮中…… | busy | `.pulse` | 主色點 |
| `done` | 完成 | done | `i-done` | 灰（F7） |
| `stopped`，回合 reason 是 `budget` | 預算用完的文字 | hold | `i-limit` | 灰 |
| `stopped`（其他） | 已停止 | quiet | `i-stop` | 灰 |
| `relayed` | 已交給 X 接力 | quiet | `i-relay` | 灰 |
| `idle` | 待命 | quiet | `.ring` | 灰 |

- `stuck` 和 `loop` 是「可能有問題，請你看一下」，歸 wait，不是錯誤。真的失敗才是 error。
- `chat-chrome.tsx` 的 `stateTone` 要改成這張表。側欄（`main.tsx` 約 966-976）和輸入框狀態列的圓點也用同一張表。

### 4.2 分工（`status(t, a)`，`src/shared/tasks.ts`，加上卡片的兩種覆寫）

| code | 文字 | 色調 | 符號 |
|---|---|---|---|
| `draft` | 草稿 | quiet | `.ring` |
| `ready` | 可派工 | quiet | `.ring` |
| `queued` | 排隊中 | quiet | `.ring` |
| `blocked` | 等 A、B | quiet | `.ring` |
| `running` | 進行中 | busy | `.pulse` |
| `verifying` | 驗證中 | busy | `.spin` |
| `paused` | 額度暫停 | hold | `i-clock` |
| 卡片覆寫：等額度重置 | 等額度重置 | hold | `i-clock` |
| 卡片覆寫：預算已用完 | 預算已用完 | hold | `i-limit` |
| `review` | 待驗收 | wait | `i-wait` |
| `missing` | 缺交付物 | wait | `i-wait` |
| `failed` | 失敗 | error | `i-error` |
| `stopped` | 已停止 | quiet | `i-stop` |
| `done` | 完成 | done | `i-done` |

`.work-status`（目前是粗體字）換成 `.badge.sm`。

### 4.3 任務列和看板欄

| 地方 | 條件 | 新樣子 |
|---|---|---|
| 任務列 `.taskline .dot` | 進行中、彙總中 | `StatusDot busy` |
| | `t.halted` | `StatusDot hold`（`i-pause`） |
| | 有分工等你，或已結束但沒全部完成（「等你決定」） | `StatusDot wait` |
| | 已彙總、全部完成 | `StatusDot done` |
| 任務列 `.waitnote`「N 件等你」 | — | `.badge.wait`，內含數字 |
| 看板欄「需要你」`section.needs` | — | 上緣 3px `--tone-wait`（`box-shadow: inset 0 3px 0`）；標題前加 `i-wait`；件數用 `Count wait` |
| 卡片 `.workcard.asking` | 有開著的請求 | 左側 4px `--tone-wait`（`box-shadow: inset 4px 0 0`）；框色 `color-mix(in srgb, var(--tone-wait) 40%, var(--line))` |

### 4.4 收件匣（`kindLabels`，`src/shared/types.ts`）

| kind | 色調 | 符號 |
|---|---|---|
| `approval`、`draft`、`review`、`missing`、`budget`、`delivery`、`merge`、`stuck`、`loop` | wait | `i-wait` |
| `question` | wait | `i-ask` |
| `failed`、`removal`、`ledgerRecovery` | error | `i-error` |
| `limit`、`quota` | hold | `i-clock` |
| `interrupted` | hold | `i-pause` |
| `done`、`taskDone` | done | `i-done` |

- 每列 `<small>` 裡的 ◇△✓ 換成 `.badge.sm`。已處理（`closed`）和過期（`expired`）的列一律用 quiet，保留原本的圖示，色調降成淡底。
- 側欄「需要你 N」的 `.has-items` 換成 `Count`：有 approval 或 question 時用 wait，否則用 quiet；0 件時不顯示數字。

### 4.5 島嶼頁和懸浮框（`pose().rank`，`src/shared/pose.ts`）

| rank | 意思 | 色調 | 符號 |
|---|---|---|---|
| 0 | 等你批准 | wait | `i-wait` |
| 1 | 等你回答 | wait | `i-ask` |
| 2，`sign === '×'` | 失敗 | error | `i-error` |
| 2，其他（缺交付物、要登入、可能卡住、可能繞圈） | 等你處理 | wait | `i-wait` |
| 3 | 工作中 | busy | `.pulse` |
| 4 | 額度暫停（睡覺） | hold | `i-clock` |
| 5 | 剛完成（3 秒） | done | `i-done` |
| 6 | 待命 | quiet | 無 |

`FloatBar.tsx` 的 `statusTone` 和 `IslandsPage.tsx` 約 406 行的 `data-tone` 改用這張表。`data-tone` 的值改成 `wait`、`error`、`done`、`hold`、`busy`、`quiet`；不再用 `alert`、`work`、`sleep`。

### 4.6 其他

| 來源 | 值 → 色調 |
|---|---|
| 驗證（`VerifyStatus`） | `queued` quiet；`running` busy（`.spin`）；`passed` done；`failed`、`timeout`、`error` error；`interrupted` hold（`i-pause`） |
| 工作列（子代理、背景指令） | 進行中 busy（沿用 `.spin`）；`.mark-completed` done；`.mark-failed` error；`.mark-stopped`、`lost`、`unknown` quiet |
| 回執 `.delivery-label`（`flow.tsx` 61） | `queued` quiet；`sending` busy；`accepted`、`dismissed` done；`uncertain` wait；`failed` error；`resent` quiet |
| 群聊成員 | `sleepy`、`asleep` hold（`i-clock`）；`later` quiet |
| worktree | 有改動未合併：不標狀態；`merged` done（`.hint-box.done`）；衝突 error（`.hint-box.error`）；合併後又被改：`.hint` 實心＋`i-caution` |
| 代理目錄（設定） | `installed` done；`old` `.hint.soft`＋`i-caution` |
| 額度（側欄、輸入框 `.quota-line`） | 80% 以上：數字改 `--ink` 粗體；95% 以上：數字前加 `.badge.wait.sm`「!」；進度條一律 `accent-color: var(--accent)`，不再換琥珀或紅 |

---

## 5. 模式顯示規則

| 模式 | 聊天標題 notices | 輸入框 | 任務看板卡片 | 其他 |
|---|---|---|---|---|
| Turbo | `ModeTag solid`（取代 `<strong>`）P1 | 上方 `.hint` 實心＋`i-bolt`（取代 `.turbo-warning` 的色）P1；狀態列 `<strong>Turbo · </strong>` 換成 `ModeTag solid` P1 | 分工權限是 full 且是 ACP 島：`ModeTag solid` P1 | 島嶼分割畫面 `ChatPicker` 的 `<b>` 換成標籤 P1；接力對話框 `.turbo-warning` 換成 `.hint` P1 |
| 完全存取 | `ModeTag solid` P1（新顯示） | 狀態列 `ModeTag solid` P1；上方警告 P2（要新增 8 語文字，例如 `chat.fullAccessWarning`「完全存取會自動允許這段對話的所有檔案修改和指令。」） | `ModeTag solid` P1 | — |
| 唯讀 | `ModeTag soft` P2 | 狀態列 `ModeTag soft` P2 | `ModeTag soft` P2 | 接力對話框「唯讀接力只能…」換成 `.hint.soft` P2 |
| 計劃模式 | `ModeTag soft` P2 | 狀態列 `ModeTag soft` P2 | — | 計畫卡等你決定時套 `.hint-box.wait` 的左條和標籤 P1 |
| 獨立工作區 | — | — | `.wt-head` 的 `<b>` 換成 `ModeTag soft` P2 | `.wt-card` 虛線框保留 |
| 允許命令 | `.worker-grant` 換成 `ModeTag solid`＋原說明＋「停止」按鈕 P2 | — | `.allow-on` 換成 `ModeTag solid`＋說明＋「關掉」按鈕 P1 | 批准卡的 `.allow-commands` 是按鈕，不改 |
| 專注模式 | — | — | — | `.focus-pill` 最前面加 `ModeTag soft`「專注」P2；`.chip.warn`「需要你 N」改成一般 chip 按鈕＋`Count` P1 |
| 批次 Turbo | — | — | 草稿批次列：`.turbo-warning` 換成 `.hint` 實心＋`i-bolt` P1；「完全存取 × N」文字換成 `ModeTag solid` P2 | `.draft-pick-hint` 換成 `.hint.soft` P1 |
| 接手降級 | — | — | — | 接力對話框 `p.danger` 換成 `.hint` 實心＋`i-down` P1 |

- 泡泡文字前綴「Turbo · 」（`pose.ts` 約 103-107 行）保留文字。要加 `i-bolt` 是 P3。
- 標籤的順序：危險的實心標籤在前，淡底在後；再後面才是狀態標籤以外的按鈕。

---

## 6. 島嶼頁小人提示卡片（P1）

長任務完成卡片（`.arch-cards`，`IslandsPage.tsx` 約 432-453 行，文字 `arch.long`「長任務完成 · {time}」）。

**規則：最多 3 列，不要捲動區。**

- 卡片 ≤ 3 張：全部顯示。
- 卡片 > 3 張：顯示最新的 2 張，第 3 列是「+n」，n＝總數 − 2。
- 尺寸：每列高 19px，列距 2px，3 列共 61px，沒超過原本的 62px，不會蓋到下一列的島。
- 拿掉 `.arch-cards` 的 `max-height` 和 `overflow: auto`。

**樣子：**

- 卡片**能點**（點了開對話，並把這張收掉），所以照按鈕的規則做：用完成的設計語言。
  - `--tone-done` 底、`--on` 字、`1px solid var(--tone-done)` 框、7px 圓角。圓角和框都比照主要按鈕，不用狀態標籤的 4px，才看得出能點。
  - 前面 `i-done`，後面 `i-chevron`。
  - 字 11px、粗細 600，最寬 `min(200px, 140%)`，超出顯示「…」。
  - 懸停時底變 `--accent`；聚焦時 `outline: 2px solid var(--accent)`。
- 「+n」也是按鈕：`--card` 底（在美術上，見 2.5 第 6 條）、`--ink` 字、`1px solid var(--line)` 框、7px 圓角，高度和卡片相同，文字「+3」；懸停時底變 `--active`。
  - `aria-label` 和 `title` 用**新增**的 `arch.more`「還有 {n} 張」。
- 按「+n」打開清單面板：
  - 位置在「+n」下方，`z-index` 高過相鄰的島。
  - `--card` 底，`1px solid var(--line)` 框，10px 圓角，陰影 `var(--shadow)`。
  - 列出**全部**卡片，每張樣子和上面相同，寬度撐滿。
  - 最高 `min(50vh, 320px)`；超過才捲動，用第 3.7 節的捲軸。這是正常的清單，不是 62px 的迷你捲動區。
  - 最下面是一般按鈕「全部知道了」（**新增** `arch.ackAll`），按了全部收掉。
  - Esc 或點外面就關。可以用 `chat-chrome.tsx` 既有的 `Popover`，傳自己的 class 覆寫寬度。
- 順序：最新的在上。`LongTurn`（`pose.ts`）現在只有 `key`、`thread`、`ms`，沒有時間。
  - U6 可以加一個執行期欄位 `at`。它不寫入存檔，所以不涉及共通規則第 9 條。
  - 不加的話，沿用陣列順序，取最後兩張。

**同一區的其他元素：**

- 泡泡 `.arch-bubble`：
  - 預設是 `--card` 底、`--ink` 字、`2px solid var(--tone-solid)` 框。保留 8/8/8/1px 的像素對話框形狀。
  - 陰影 `0 2px 0 color-mix(in srgb, var(--ink) 35%, transparent)`。
  - `data-tone` 依 4.5 節換成 wait、error、hold、done 的實心底配 `--on` 字，框同色，前面加對應圖示。
  - 拿掉 `#fff3d2`、`#ffdf91`、`#ffd9cf`、`#4b3a2a`、`#2b2219`。
- 碼頭信箱 `.arch-mail`：
  - 換成 `Count`。有請求在等時用 wait；否則用 quiet，但底改成 `--card`（在美術上）。
  - `.lit` 的黃光改成 `box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--tone-wait)`，外圈呼吸。
- 載入中 `.arch-loading`：`#fffdf3` 換成 `--card` 底、`--ink` 字。
- 島名 `.arch-tag`（P1；原本的字色 `#fffced` 是米黃）：
  - 換成 `color-mix(in srgb, var(--tone-solid) 92%, transparent)` 底、`--on` 字。
  - 框 `1px solid color-mix(in srgb, var(--on) 45%, transparent)`。
  - 它不能點，維持 `pointer-events: none`。

---

## 7. 懸浮框

- **P1：懸浮框視窗要套主題（F1）。**
  - `FloatBar` 讀到快照後設 `document.documentElement.dataset.theme = s.settings.appearance?.theme ?? 'light'`，寫法和 `main.tsx` 307-313 行相同；文字大小可以不跟。
  - 不做的話，下面這些顏色在淺色、深色主題都不會變。
- P1：
  - 精簡列的 `.float-dot` 換成 `StatusDot`（4.5 節）：
    - 外圈 `box-shadow: 0 0 0 2px var(--side)`。
    - 拿掉 `#5ee0a0`、`#ffcb47`、`#f26550`、`#9ab4d6`、`#ffe066`、`#8ea4b2`。
  - 泡泡 `.float-bubble`：同第 6 節的泡泡規則。
  - 信件角標 `.float-mail b`：換成 `Count`。
  - 請求卡 `.float-card`：`border-top: 3px solid #c39b57` 改成 `border-top: 3px solid var(--tone-wait)`，因為卡片裡都是在等你的請求。
- P1：外框跟主題。原本的 `#fffbed` 字和框是米黃，會被 11.3 的偵測抓到；外框只改一半（深藍灰底配主題字色）在深色主題會看不清，所以整組一起改。
  - `.float-tag`、`.float-grip`、`.float-toggle`、`.float-mail` 是按鈕和握把：
    - `--card` 底、`--ink` 字、`1px solid var(--line)` 框，懸停 `--active`。
    - 握把字色用 `--muted`。
  - `.float-compact-bar`：
    - 底 `color-mix(in srgb, var(--card) 94%, transparent)`，框 `1px solid var(--line)`，陰影 `var(--shadow)`。
    - 其中 toggle 的懸停 `#ffffff1f` 改成 `var(--active)`。
  - `.float-chip`：`--side` 底、`1px solid var(--line)` 框，懸停框 `--accent`。
- 懸浮框的原生 `title` 保留，理由見第 9 節。

---

## 8. 對照表（給 U6）

### 8.1 CSS

| 檔案:行（12-19） | 選擇器 | 現在 | 換成 | 級 |
|---|---|---|---|---|
| style.css 1-42 | `:root` 的 `--warn`、`--warnbg`、`--attn`（含深色 `@media`） | 黃色系變數 | 刪除（2.6）；同一個 `:root` 加入 2.1 的 `--tone-*` | P1 |
| chat.css 2-73 | light、dark、system 的 `--warn`、`--warnbg`、`--attn` | 黃色系變數 | 刪除 | P1 |
| style.css 373-383 | `.approval.waiting`、`> small:first-child` | `--attn` 左條、`--warn` 字 | `.hint-box.wait` 的左條和底；標題換成 `.badge.wait` | P1 |
| chat.css 1345-1358 | `.approval.plan-card.waiting` | 同上 | 同上 | P1 |
| style.css 410 | `.alert` | `--alert` 字、`--card` 底 | `.hint-box.error`，或一行的 `.hint.error` | P2 |
| style.css 431 | `.status i` | `--accent` 點 | `StatusDot`（4.1） | P1 |
| style.css 465 | `.stop` | `--alert` 字 | 拿掉紅字，保留文字裡的「■」（D13） | P2 |
| style.css 533-542 | `.thread small i`、`.failed`、`.waiting` | 主色、紅、黃 ● | `StatusDot`（4.1；`limit` 不再是紅） | P1 |
| style.css 543 | `.quota-nav` 上框 `#cad7d0` | 寫死 | `var(--line)`（chat.css 74 已在非島嶼主題覆寫） | P3 |
| style.css 572-589 | `.quota-line progress`、`.q80`、`.q95` 和它們的 `progress` | `#3a795e`、`#875500`、`#ac3427`、`#ae790a`、`#b03c27` | 4.6 額度那一列 | P1 |
| style.css 610-621 | `.m4dialog`、`::backdrop` | 寫死淺色 `#a9c1b4`、`#fbfcf9`、`#20352d` | `1px solid var(--line)`、`var(--card)`、`var(--ink)`（F2）；遮罩保留（第 10 節） | P1 |
| style.css 649-653 | `.pause` | `#fff5df` 底、`#a66c11` 左條 | `.hint-box.hold`，標題 `.badge.hold`＋`i-clock` | P1 |
| style.css 733-743 | `.cp-file .added/.removed`、`.cp-dialog::backdrop` | 寫死深色 | 新增 `.diff-add`、`.diff-del`（D12）；遮罩保留 | P2 |
| style.css 949 | `.pending-removal small` | `--alert` | 保留（刪除未完成算錯誤） | — |
| style.css 952-990 | `.thread-menu`、`.thread-confirm` 的框和焦點框 | `#aab9ad`、`#417556` | `var(--line)`、`var(--accent)`；陰影和 `.thread-scrim` 保留 | P2 |
| style.css 992-994 | `.thread-confirm .danger`、`.m4dialog .danger` | `#912e26` | 按鈕：`var(--alert)`（D11）；`quota.tsx` 的 `p.danger` 換成 `.hint`＋`i-down` | P1 |
| style.css 1001-1060 | `.working`、`.work-body`、`.auto-divider` 的線 | `#65787850`、`#7ba69c`、`#85958c` | `var(--line)` | P3 |
| style.css 1184 | `.turbo-warning` | `#b48219` 左條 | 元素加 `.hint`，圖示 `i-bolt`；`turbo-warning` 留作版面掛鉤 | P1 |
| chat.css 666 | `.compose > .turbo-warning`（U3 新增） | 透明、無框 | 保留 `grid-area: warning`，拿掉 `background`、`border`、`padding`，改由 `.hint` 決定 | P1 |
| chat.css 235-268 | `span.chip`、`.chip.warn`、`.status-chip*` | 膠囊，有框，黃、紅 | `StatusBadge`；`.chip.warn` 見第 5 節專注模式 | P1 |
| chat.css 472 | `.work-line[data-status='running']` | 主色框 | 保留 | — |
| chat.css 571-579 | `.mark-*` | 主色、紅、灰 | 保留顏色；符號改成 4.6 的圖示 | P3 |
| chat.css 786 | `.slash-feedback[role='alert']` | `--alert` | 保留 | — |
| chat.css 799-822 | `.context-advice` | `--attn` 框和左條 | `.hint-box`（預設） | P1 |
| chat.css 979 | `.focus-pill` | 膠囊容器 | 保留；內容見第 5 節 | P2 |
| chat.css 1100 | `.compose-note` | `--muted` 字 | `.hint.soft`＋`i-info`；保留 U3 的 `grid-area: note` | P2 |
| chat.css 1124 | `.peer-switch button.warn` | `--warnbg` 底、`--warn` 框和字 | 拿掉黃色；按鈕右上角疊一個 14px 的 `StatusDot wait`（含「!」），`aria-label` 加「等你處理」 | P1 |
| chat.css 1183 | `.verify-note` | `--warn` | `.hint.soft`＋`i-caution` | P1 |
| chat.css 1195-1215 | `.verify-*.verify-failed/timeout/error` | `--alert` | 保留；`.verify-mark` 改成 4.6 的圖示 | P3 |
| chat.css 1299 | `.cli-notice` | `--warn` 左條和字 | `.hint.soft`＋`i-info` | P1 |
| chat.css 1308 | `.status .cli-newer` | `--warn` 字，`cursor: help` | `.badge.quiet.sm`＋`i-caution`；說明改用 `Tip`（第 9 節） | P1 |
| chat.css 1320 | `.cli-version.is-newer` | `--warn` | `.hint.soft.inline`＋`i-caution` | P1 |
| chat.css 1323 | `.model-missing` | `--warn` | `.hint.soft`＋`i-caution` | P1 |
| modes.css 258 | `.option-dot` | `--accent` 點 | 保留（它在按鈕裡，表示選項改過） | — |
| tasks.css 13-20、213 | `--isle-*`、`--coordinator-series` | 圖表色 | 保留（第 10 節） | — |
| tasks.css 128 | `.editor > .warning`（U3 新增：限高 6em、可捲動） | — | 元素換成 `.hint`；保留限高和捲動，會用新捲軸 | P1 |
| tasks.css 169 | `.warning` | `--attn` 框和左條 | 依內容分開（8.2）：重疊、寫到範圍外 → `.hint`＋`i-caution`；錯誤 → `.hint.error` | P1 |
| tasks.css 270 | `.has-items` | `#ab363d` 紅底 | `Count`（4.4） | P1 |
| tasks.css 378-389 | `.taskstate.halted`、`.taskstate[role='status']` | `--attn` | 暫停 → `.hint-box.hold`；尚未彙總 → `.hint-box.wait` | P1 |
| tasks.css 418-430 | `.taskline .dot`、`.run`、`.wait` | `#3f7fc1`、`#c08a2b` | `StatusDot`（4.3） | P1 |
| tasks.css 434 | `.taskpage .waitnote` | `--warn` 粗體字 | `.badge.wait` | P1 |
| tasks.css 505 | `.keychip` | `--active` 底 | 保留（分工代號，不是狀態） | — |
| tasks.css 524 | `.workcard.asking` | `--warn` 框 | 4.3 | P1 |
| tasks.css 567 | `.pill`（交付物） | `--paper` 底、`--line` 框 | 保留 | — |
| tasks.css 595-601 | `.board > section.needs`、`h4` | `--attn` 上緣、`--warn` 字 | 4.3 | P1 |
| tasks.css 672 | `.draft-pick-hint` | `--muted` 字 | `.hint.soft`＋`i-info` | P1 |
| tasks.css 703 | `.wt-card.merged` | `--accent` 混色框 | `.hint-box.done` 的左條和底；虛線框改實線 | P2 |
| tasks.css 748-760 | `.wt-files .dot`、`.added`、`.deleted` | `--warn`、`--accent`、`--alert` | 修改：空心圈 1.5px `--ink`；新增：`--accent`；刪除：`--alert`（D12） | P1 |
| tasks.css 761 | `.wt-conflict` | `--attn` | `.hint-box.error` | P1 |
| tasks.css 788-799 | `.allow-on` | `--muted` 字 | `ModeTag solid`（`i-terminal`）＋說明＋按鈕；外層 `.hint.soft` | P1 |
| tasks.css 803 | `.next-plan` | `--warn` 左條 | `.hint-box.wait` | P1 |
| group-chat.css 70-72 | `.group-member[data-state='sleepy'/'asleep'] small` | `--warn` | `.badge.hold.sm`＋`i-clock` | P1 |
| group-chat.css 77 | `.group-notice` | `--attn` | `.hint-box`（預設） | P1 |
| group-chat.css 172-176 | `.group-line[data-notice='yawn'/'asleep']` | `--warnbg` 底、`--warn` 字 | 保留膠囊形，`--tone-soft` 底、`--ink` 字，前面 `i-clock` | P1 |
| group-chat.css 178-186 | `.group-error` | `--alert` | 保留 | — |
| group-chat.css 296 | `.group-family [role='alert']` | `--warn` | `.hint.error`（F5） | P1 |
| files.css 118-127 | `.dot.added`、`.modified`、`.renamed`、`.deleted` | 主色、黃、黃、紅 | 同 tasks.css 748 的規則 | P1 |
| files.css 197-201 | `.code-line[data-mark='modified']`、`.ln` | `--warnbg`、`--warn` | 底 `color-mix(in srgb, var(--ink) 7%, transparent)`；行號左條 `--tone-solid` | P1 |
| files.css 203-227 | `[data-mark='deleted']`、`.code-gone` | `--alert` 混色 | 保留（D12） | — |
| files.css 211-223 | `.code-gone.replaced`、`button` | `--warn` | `--tone-solid` | P1 |
| flow.css 21-38 | `.change-preview .add/.del`（含 `prefers-color-scheme`） | 寫死，不跟主題（F3） | `.diff-add`、`.diff-del`（D12），拿掉 `@media` | P2 |
| flow.css 49-55 | `.delivery-label`、`.accepted` | `--warn`、`--muted` | `.badge.sm`（4.6 回執） | P1 |
| flow.css 64、73 | 對話框陰影、遮罩 | 寫死 | 保留（第 10 節） | — |
| timeline-detail.css 76 | `.approval-span` | `#e5ae44` 填色、`--warn` 線 | 填 `color-mix(in srgb, var(--tone-wait) 35%, transparent)`，線 `--tone-wait`，保留虛線 | P1 |
| timeline-detail.css 61-75 | `.type-*` | 圖表色 | 保留（第 10 節） | — |
| agent-catalog.css 1-72 | 前段寫死的 `#ced7cd`、`#dbe1da`、`#24674c`、`#934a1b`、`#eef2ed` | 已被同檔 160-181 行的變數覆寫 | 刪掉前段的死規則 | P3 |
| agent-catalog.css 176-181 | `.agent-row[data-state='installed'/'old'] summary small` | `--accent`、`--warn` | 4.6 代理目錄 | P1 |
| life.css 126 | `.life-hearts` | `#c0566a` | 保留（插圖，第 10 節） | — |
| stats.css 19-37 | `--h*`、`--b*`（含 `prefers-color-scheme`） | 圖表色 | 保留；不跟主題（F3）另案處理 | — |
| islands.css 24-31 | `.arch-window` 天空 `#849fbc`、`#1f3746` | 美術背景 | 保留 | — |
| islands.css 71 | `.arch-spot button:focus-visible` | `#204457` 虛線 | 保留（美術上的焦點框；可改 `var(--ink)`） | P3 |
| islands.css 81-98 | `.arch-tag` | `#244052e8`、`#fffced` | 第 6 節（`#fffced` 是米黃，會被 11.3 的偵測抓到） | P1 |
| islands.css 100-108 | `.arch-mail` | `#fff8df`、`#644528`、`#845d3e` | `Count`（第 6 節） | P1 |
| islands.css 110-136 | `.arch-bubble` | `#fff3d2`、`#4b3a2a`、`#2b2219` | 第 6 節 | P1 |
| islands.css 138-150 | `.arch-cards`、`button` | 限高 62px 捲動、`#fff5d8` | 第 6 節 | P1 |
| islands.css 151-160 | `.arch-loading` | `#fffdf3` | `--card` 底、`--ink` 字 | P1 |
| islands.css 200-207 | `.arch-bubble[data-tone]` | `#ffdf91`、`#ffd9cf` | 第 6 節 | P1 |
| islands.css 210-226 | `.arch-mail.lit` | 黃光 | 第 6 節 | P1 |
| float.css 52 | `.float-pan { scrollbar-width: thin }` | 擋住統一捲軸（F9） | 刪掉這一行 | P1 |
| float.css 88-107 | `.float-tag`、`.float-grip`、`.float-toggle`、`.float-mail` | `#294959`、`#fffbed`、`#dae6d7` | 第 7 節外框（`#fffbed` 是米黃，會被偵測抓到） | P1 |
| float.css 110-129 | `.float-bubble`、`[data-tone]` | `#fff3d2`、`#ffdf91`、`#ffd9cf` | 第 6 節泡泡 | P1 |
| float.css 140 | `.float-grip` 字色 `#f7edcf` | 米黃 | `var(--muted)` | P1 |
| float.css 156-166 | `.float-mail b` | `#ffdc9a`、`#513c22` | `Count` | P1 |
| float.css 167-182 | `.float-card` 上框 | `#c39b57` | `var(--tone-wait)` | P1 |
| float.css 188-218 | `.float-compact-bar` | `#294959eb`、`#ffffff1f` | 第 7 節外框 | P1 |
| float.css 237-256 | `.float-chip` | `#1f3845`、`#335b6e` | 第 7 節外框（懸停框 `#fffbed` 是米黃） | P1 |
| float.css 257-282 | `.float-dot` 與六種 `data-tone` | 綠、黃、紅、藍、黃、灰 | `StatusDot` | P1 |
| float.css 318-334 | `.float-request-error`、`.float-error` | `--alert` | 保留 | — |
| room.css 38-44 | `.room-scroll` 漸層 | 美術背景 | 保留 | — |
| room.css 75-80 | `.room-hit:hover/:focus-visible` | `#31505c` 虛線 | 保留（美術上的焦點框；可改 `var(--ink)`） | P3 |
| room.css 81 | `.room-hit[aria-expanded='true']` | `#e8b757` 黃框 | `outline: 2px solid var(--paper)`＋`box-shadow: 0 0 0 4px var(--ink)`，兩色環在任何美術上都看得到 | P1 |

### 8.2 元件（TSX）

| 檔案:行（12-19） | 現在 | 換成 | 級 |
|---|---|---|---|
| `chat-chrome.tsx` 118-136 | `stateTone`、`StatusChip`（`span.chip.status-chip`） | `toneOf`（4.1）＋`StatusBadge`；`data-testid="status-chip"` 保留給 E2E | P1 |
| `main.tsx` 966-976 | 側欄對話列 `<i className="failed/waiting">●</i>` | `StatusDot` | P1 |
| `main.tsx` 951-953 | 任務對話列 `<small> ● {activity}</small>` | `StatusDot`＋文字 | P1 |
| `main.tsx` 1362-1381 | 專注膠囊：`.chip.warn`「需要你 N」 | 一般 `chip` 按鈕＋`Count`；最前面加 `ModeTag soft`「專注」（P2） | P1 |
| `main.tsx` 1446-1453 | `peer-switch` 按鈕的 `warn` class | 拿掉 class，加 `StatusDot wait`（8.1 chat.css 1124） | P1 |
| `main.tsx` 1477 | notices 的 `turbo && <strong>{access}</strong>` | `ModeTag solid`；另外依選項加完全存取、唯讀、規劃（第 5 節） | P1 |
| `main.tsx` 790-890 | `.approval waiting/settled`、`.plan-card` | 等你決定時加 `.badge.wait` 標題 | P1 |
| `main.tsx` 1976-1980 | `<p className="turbo-warning">` | `<Hint icon="bolt" className="turbo-warning">`（保留掛鉤） | P1 |
| `main.tsx` 1983-1989 | `<p className="compose-note">` | `.hint.soft`（P2） | P2 |
| `main.tsx` 1990-2010 | 狀態列 `<i />` 和 `{turbo && <strong>…</strong>}` | `StatusDot`＋`ModeTag` | P1 |
| `main.tsx` 2257-2268 | 側欄「需要你」`<b className="has-items">` | `Count` | P1 |
| `mode-controls.tsx` 67 | `ChatPicker` 的 `{turbo && <b>Turbo</b>}` | `ModeTag solid` | P1 |
| `task-page.tsx` 221、1510、1546 | `.draft-pick-hint` | `Hint soft`（`i-info`） | P1 |
| `task-page.tsx` 236 | 批次 `<p className="turbo-warning">` | `Hint`（`i-bolt`） | P1 |
| `task-page.tsx` 233 | 「完全存取 × N」文字 | `ModeTag solid` | P2 |
| `task-page.tsx` 562 | 草稿的 `<small className="warning">` | `Hint`（`i-caution`） | P1 |
| `task-page.tsx` 1289 | `<b className="work-status">` | `StatusBadge sm`（4.2） | P1 |
| `task-page.tsx` 1307 | `p.work-live.warning`（等你批准） | 拿掉 `warning`；前面加 `.badge.wait.sm` | P1 |
| `task-page.tsx` 1348 | `r.error` 用 `.warning` | `Hint error`（F5） | P1 |
| `task-page.tsx` 1355 | 範圍重疊、寫到範圍外的 `.warning` | `Hint`（`i-caution`） | P1 |
| `task-page.tsx` 1362 | `.allow-on` | 第 5 節 | P1 |
| 卡片標頭（新） | 看不到權限 | `.workhead` 後加 `ModeTag`：Turbo、完全存取 P1；唯讀 P2 | P1 |
| `task-page.tsx` 1447 | `<span className={'dot ' + tone}>` | `StatusDot`（4.3） | P1 |
| `task-page.tsx` 1468 | `.waitnote` | `StatusBadge wait` | P1 |
| `task-page.tsx` 1484-1498 | `.taskstate.halted`、`.taskstate` | `HintBox hold`、`HintBox wait` | P1 |
| `task-page.tsx` 1710 | `.panel.next-plan` | `HintBox wait` | P1 |
| `task-page.tsx` 1747 | `section.needs` | 4.3 | P1 |
| `worktree-card.tsx` 68、85、113、136 | `<b>` 標題、`.warning`、`.wt-conflict`、錯誤 `.warning` | `ModeTag soft`（P2）；`Hint`（`i-caution`）；`HintBox error`；`Hint error`（F5） | P1 |
| `inbox.tsx` 254-266 | `<small>` 裡的 ◇△✓ | `StatusBadge sm`（4.4） | P1 |
| `quota.tsx` 306-316 | `p.danger`（R1）、`.turbo-warning`、唯讀說明 | `Hint`（`i-down`）、`Hint`（`i-bolt`）、`Hint soft` | P1 |
| `flow.tsx` 59-63 | `ReceiptLabel` | `StatusBadge sm`（4.6） | P1 |
| `cli-version.tsx` 14 | `.cli-newer` | 8.1 chat.css 1308 | P1 |
| `allow-commands.tsx` 98 | `.worker-grant` | `ModeTag solid`＋說明 | P2 |
| `group-chat.tsx` | 成員想睡、系統列、家族錯誤 | 8.1 group-chat.css | P1 |
| `IslandsPage.tsx` 388-453 | 信箱、泡泡 `data-tone`、卡片 | 第 6 節 | P1 |
| `FloatBar.tsx` 28-35、449-470、535-545 | `statusTone`、精簡列、泡泡 | 4.5、第 7 節 | P1 |
| `FloatBar.tsx`（新） | 沒設主題 | 設 `data-theme`（F1） | P1 |
| `RoomPage.tsx` 252-258 | `.room-status` 純文字 | 前面加 `StatusBadge sm`（依 pose） | P2 |

---

## 9. 原生 `title`：哪些換成自訂提示

原生 `title` 的限制：

- 不能改色，深色主題下仍是系統的淺色小框。
- 只有滑鼠能叫出來，鍵盤和觸控都看不到。
- 換行和寬度不可控。
- 大約半秒到一秒才出現。

全 App 共 85 處（`title={…}` 82 處、`title="…"` 3 處，不含 `src/renderer/perf/`），分三類處理。

**A. 換成自訂提示 `Tip`**：說明風險、模式或多行內容，使用者需要讀懂。

| 位置 | 內容 | 理由 | 級 |
|---|---|---|---|
| `main.tsx` 2039 選項按鈕 | 多行：模型、effort、權限（含 Turbo／完全存取）、回合上限 | 權限是危險模式，要看得清楚；多行原生提示難讀 | P1 |
| `main.tsx` 156 `.send-hint` | 多行：用量預估加各項提示 | 同上，深色主題下原生提示刺眼 | P1 |
| `task-page.tsx` 1362 `.allow-on`；`allow-commands.tsx` 37 允許命令按鈕 | `allow.hint`、`allow.workerHint`、`allow.worktreeNote` | 按下前要先懂風險；鍵盤使用者也要看得到 | P1 |
| `cli-version.tsx` 14 `.cli-newer` | `cli.newer` 長說明 | 它已經 `cursor: help`，表示本來就要人去看 | P1 |
| `task-page.tsx` 526 `.wt-pick`；`worktree-card.tsx` 146 合併按鈕；`checkpoints.tsx` 409 | `worktree.isolateHint`、`mergeHint`、`linksHint` | 模式的長說明 | P2 |
| `main.tsx` 846、859、1775 計劃按鈕 | `plan.acceptHint`、`keepHint`、`goHint` | 計劃模式按鈕的後果 | P2 |
| `task-page.tsx` 1437 停止整個任務 | `task.stopTaskHint` | 停止的影響範圍 | P2 |
| `quota.tsx` 175 額度 | 額度視窗明細（多行） | 多行數字 | P2 |
| `main.tsx` 111 用量估算 | `usage.estimatedHint` | 解釋「≈」 | P3 |
| `mode-controls.tsx` 21 模式切換 | `modes.*Tip` | 說明兩種模式 | P3 |
| `group-chat.tsx` 542、724 | `group.pickerHint`、`chatterHint` | 說明文字 | P3 |
| `work-panel.tsx` 268 | `work.dismissHint` | 說明文字 | P3 |

**B. 改成看得見的文字，不用提示。**

- `main.tsx` 2074：停用的「插話」按鈕上的 `work.noSteer`。
  - Chromium 對停用的表單元件不一定送出滑鼠事件，自訂提示可能叫不出來；原生提示也不保證會出現。
  - 改成按鈕旁一行 `.hint.soft`，或把提示掛在包住按鈕的 `<span>` 上。P2。

**C. 保留原生 `title`**（其餘 66 處）。

- 截斷文字的全文：路徑、檔名、指令、標題、分支名。
  - 例如 `main.tsx` 1622、1638、2637；`files-panel.tsx` 203、331；`task-page.tsx` 1341（驗證指令）、交付物路徑的 `<code title>`；`verify.tsx` 47、89；`worktree-card.tsx` 68；`work.tsx`、`work-panel.tsx`；`project-extra.tsx`；`settings.tsx` 281；`shell-note.tsx`；`agent-catalog.tsx` 109。
  - 只是補全文，原生就夠；U5 也要求長路徑用原生提示顯示全文。
- 快捷鍵（`Ctrl+Shift+F`、`Ctrl+B`）、圖示按鈕的名稱（`flow.tsx` 20、`files-panel.tsx` 390、`main.tsx` 2317、2328）。內容很短，而且常和 `aria-label` 重複。
- 狀態標籤的全文（`chat-chrome.tsx` 131）。
  - 同樣的全文已經顯示在輸入框狀態列。
  - 標籤不能聚焦，掛自訂提示反而要加 `tabindex`，會讓它看起來能點。
- **懸浮框全部**（`FloatBar.tsx` 385、403、464、527、537）。
  - 懸浮框是很小的透明視窗，網頁裡的自訂提示會被視窗邊界切掉。原生提示是系統視窗，可以超出邊界。
- `<option>` 上的 `title`（`main.tsx` 1178、`model-fields.tsx` 153）：原生下拉選單只能用原生。
- 島嶼頁泡泡（`IslandsPage.tsx` 424）：泡泡本身就是提示。
  - P3：懸停時讓泡泡直接顯示全文（不縮短），就可以拿掉 `title`。

---

## 10. 保留的寫死顏色（例外清單）

U6 的 `ui-colors.test.ts` 用這份清單當白名單。

| 類別 | 位置 | 理由 |
|---|---|---|
| 像素美術背景 | `islands.css` `.arch-window`（`#849fbc`、`#1f3746`）；`room.css` `.room-scroll` 漸層（`#f9efdc`、`#c5dad9`、`#91b4bd`）；Canvas 畫的島、角色、房間（`room-draw.ts`、`draw.ts` 等） | 使用者允許保留美術用色 |
| 美術上的焦點框 | `islands.css` 71 `#204457`；`room.css` 77 `#31505c` | 配合美術底色；不是黃色（P3 可改） |
| 插圖 | `life.css` `.life-hearts` `#c0566a` | 愛心是插圖，不是狀態 |
| 圖表分類色 | `tasks.css` `--isle-0`～`--isle-5`、`--coordinator-series`；`stats.css` `--h0`～`--h4`、`--b0`～`--b4`；`timeline-detail.css` `.type-*` | 資料視覺化的分類色；`stats.css` 的 `--b4` `#db944b` 是橙色，會被黃色偵測抓到，要列入白名單 |
| 遮罩 | `.m4dialog::backdrop`、`.cp-dialog::backdrop`、`.thread-scrim`、`.welcome-dialog::backdrop`、`.delivery-controls dialog::backdrop` | 深色半透明遮罩，在任何主題都要是暗的 |
| 陰影 | 各處 `box-shadow` 的黑或深綠半透明 | 陰影不是狀態色 |
| 圖示遮罩 | `chat.css` `.relay-tear` 的 `#0000`、`#000` | 只用在 `mask`，不會顯示成顏色 |

其餘寫死的顏色都要改成變數。

---

## 11. U6 實作提示

### 11.1 元件 API（建議）

新增 `src/renderer/status-badge.tsx`：

```ts
export type Tone = 'wait' | 'done' | 'error' | 'hold' | 'busy' | 'quiet';
export type Icon = 'wait' | 'ask' | 'done' | 'error' | 'pause' | 'clock' | 'limit' | 'stop' | 'relay' | 'info'
    | 'caution' | 'bolt' | 'unlock' | 'eye' | 'plan' | 'branch' | 'terminal' | 'focus' | 'down' | 'mail' | 'chevron';
export function toneOfThread(state: string, budgetStop?: boolean): { tone: Tone; icon?: Icon }; // 4.1
export function toneOfAssignment(code: string, override?: 'quota' | 'budget'): { tone: Tone; icon?: Icon }; // 4.2
export function toneOfInbox(kind: string, live: boolean): { tone: Tone; icon?: Icon }; // 4.4
export function toneOfPose(p: { rank: number; sign?: string }): { tone: Tone; icon?: Icon }; // 4.5
export function StatusBadge(p: { tone: Tone; icon?: Icon; label: string; small?: boolean; title?: string; testid?: string }): JSX.Element;
export function StatusDot(p: { tone: Tone; icon?: Icon; label?: string }): JSX.Element; // label -> aria-label
export function Count(p: { n: number; tone: 'wait' | 'quiet'; label: string }): JSX.Element | null; // null when n === 0
export function ModeTag(p: { mode: 'turbo' | 'full' | 'read' | 'plan' | 'worktree' | 'allow' | 'focus'; label: string; count?: number }): JSX.Element;
export function Hint(p: { tone?: 'solid' | 'soft' | 'wait' | 'error'; icon?: Icon; inline?: boolean; className?: string; children: React.ReactNode }): JSX.Element;
export function HintBox(p: { tone?: 'info' | 'wait' | 'hold' | 'done' | 'error'; badge?: React.ReactNode; title?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }): JSX.Element;
export function Tip(p: { text: string; children: React.ReactElement }): JSX.Element;
```

- 圖示用一個 `Icon` 元件輸出內嵌 SVG，路徑照抄預覽頁的 `<symbol>`。
- 色調對照要寫成純函式並加單元測試。分工狀態對照可以放 `src/shared/` 給主程序共用，但不要改動既有的狀態代碼。
- 既有 E2E 用到的 `data-testid`（`status-chip`、`allow-on`、`halted-task`、`unsummarized-task`、`next-plan`、`taskline`、`peer-switch`、`focus-pill`、`arch-mail`、`float-card` 等）全部保留。

### 11.2 新增的介面文字（八種語言一起補，跑 `npm run l10n`）

| 鍵 | 繁中原文 | 用在 |
|---|---|---|
| `allow.tag` | 允許命令 | 模式標籤 |
| `arch.more` | 還有 {n} 張 | 「+n」的 `aria-label`、`title` |
| `arch.ackAll` | 全部知道了 | 卡片清單面板 |
| `chat.fullAccessWarning`（P2） | 完全存取會自動允許這段對話的所有檔案修改和指令。 | 輸入框上方 |

其餘文字都用現有的鍵：`models.turbo`、`chat.fullAccess`、`chat.readOnly`、`plan.mode`、`worktree.title`、`chat.focus`、`relay.fallbackAsk`、`task.batchWarning`，以及 4.1、4.2、4.4 的狀態文字。

### 11.3 `test/unit/ui-colors.test.ts` 建議檢查

1. 所有 `src/renderer/**/*.css` 不再出現 `--warn`、`--warnbg`、`--attn` 的宣告或 `var()`。
2. 黃色偵測：把每個 `#rgb`、`#rgba`、`#rrggbb`、`#rrggbbaa`、`rgb()`、`rgba()` 轉成 HSL。
   - 以下條件全部符合就算黃、琥珀、米黃，失敗：色相 30°～70°，飽和度 ≥ 0.4，亮度 0.20～0.98。
   - 白名單用第 10 節（檔案＋選擇器）。
   - 已用 `.cache/u4/yellow_check.py` 驗過這個門檻：
     - 抓得到盤點到的 30 個黃色，包括 `#fff3d2`、`#fff5d8`、`#fffdf3`、`#ffdc9a`、`#ffe066`、`#fffbed`、`#f7edcf`、`#c39b57`、`#e8b757`、`#e5ae44`，以及淺色主題 `--warn` 的 `#7a5200`（亮度 0.24）。
     - 不會誤抓島嶼主題的 `--paper` `#f8f8f3`（飽和度 0.26）、`--card` `#fffefa`（亮度 0.99）、`--side`、`--accent` 等基礎色。
   - 目前會被抓到、但不在第 10 節的只有一個 `var()` 備援值：`stats.css` 196 行的 `var(--card, #fbfaf4)`。`--card` 一定有定義，備援值用不到，拿掉即可（P3）。
3. 提示、狀態、模式的選擇器（`.badge`、`.tag`、`.hint`、`.hint-box`、`.count`、`.sdot`、`.arch-bubble`、`.float-bubble`、`.float-dot`、`.arch-cards`、`.arch-mail`、`.float-mail`）裡不准出現寫死的顏色，只能用 `var()`。
4. `--tone-*` 只在 `style.css` 的 `:root` 宣告一次；`chat.css` 的主題區塊不准宣告。
5. 除了值是 `none` 的情況，不准出現 `scrollbar-width`、`scrollbar-color`（F9）。`@supports not selector(::-webkit-scrollbar)` 那段例外。

### 11.4 靜態預覽頁

U6 的 `.cache/u6/` 預覽頁要引用真實的 CSS。可以直接拿本預覽頁的情境區塊當範本：聊天標題、輸入框、看板卡片、收件匣、側欄、島嶼、懸浮框。

---

## 12. U7 驗收清單

截圖：淺色、深色、島嶼三種主題都要截。

- 預覽頁加 `?os=dark` 可以開島嶼的系統深色；加 `?sec=b11` 這類參數，四欄只顯示同一區（`b1`～`b13`、`ladder`、`contrast`，區號見 HTML 裡的 `id`）。
- 用 Edge 無頭模式連續截圖時，同一個設定檔的前一個程序還在結束，下一個呼叫可能直接交給它，然後回傳 0、卻沒有寫出檔案。要等前一個程序結束再截；U4 的做法在 `.cache/u4/shots.ps1`。

| # | 檢查 | 怎麼看 |
|---|---|---|
| 1 | 狀態、模式、提示沒有邊框，懸停不變色，游標不是手指 | 滑過每種標籤；`getComputedStyle` 的 `border-width` 是 0 |
| 2 | 狀態標籤是 4px 圓角矩形，模式標籤是吊牌形，都和按鈕（7px 圓角加邊框）、chip 按鈕（膠囊加邊框）不同 | 聊天標題列同時有標籤和 chip 按鈕的截圖 |
| 3 | 「等你處理」最深，而且一定有「!」或「?」 | 看板、聊天標題、收件匣、懸浮框、島嶼頁 |
| 4 | 「完成」是實心底加 ✓，比進行中（淡底）顯眼 | 聊天標題在回合完成前後的截圖 |
| 5 | 沒有黃色 | 第 11.3 節的偵測加肉眼檢查；島嶼頁、懸浮框、額度列、看板 |
| 6 | 紅色只在錯誤：額度用盡、收件匣數字、R1 降級提示、停止按鈕都不是紅色 | 同上 |
| 7 | 對比度 ≥ 4.5:1（文字）、≥ 3:1（圓點、捲軸） | 第 2.4 節；預覽頁頁尾的即時表 |
| 8 | 捲軸細、跟主題、軌道透明，沒有 Windows 預設捲軸和箭頭 | 對話、側欄、看板、設定、對話框 |
| 9 | 島嶼頁長任務卡片：1、3、4、10 張時的樣子；4 張以上是 2 張加「+n」；清單面板 | 第 6 節 |
| 10 | 懸浮框跟著主題（淺色、深色），精簡列圓點、信件角標、請求卡上框都換掉了 | 第 7 節 |
| 11 | 完全存取在聊天標題、輸入框狀態列、看板卡片都看得到 | 第 5 節 |
| 12 | 深色主題的接力對話框不是淺底 | F2 |

---

## 13. 決定與理由

| # | 決定 | 理由 |
|---|---|---|
| D1 | 色階只有四階加錯誤 | 「等你處理、完成、實心、淡底」剛好對應使用者的要求，太多階會分不出來。對比度限制下，實心字的底只能在很窄的範圍內變深淺（島嶼淺色的 `--accent` 混到 84% 以下，白字就不到 4.5:1）。 |
| D2 | 「等你處理」混 `--ink`，可以和按鈕一樣深 | 使用者要「最深的一階」。混 `--ink` 在島嶼主題得到和按鈕不同色相的深綠灰，黑白主題則和按鈕一樣黑；和按鈕的區分靠形狀、無邊框、尺寸和圖示。 |
| D3 | 「進行中」用淡底加呼吸點，不用灰黑實心 | 使用者的例子是「狀態比按鈕淡一階，例如灰黑底白字」。進行中是最常出現的狀態：如果也用實心，「完成」和「等你處理」出現時，深淺變化就不明顯。所以進行中和安靜狀態用淡底，停住的狀態、危險模式、提示才用灰黑實心。這是刻意偏離例子，理由是讓轉換最顯眼。 |
| D4 | 模式標籤用吊牌形 | 標題列同時有 chip 按鈕（膠囊）和狀態標籤（矩形）；第三種形狀才不會和兩者混淆，也合「標籤」的意思。 |
| D5 | 大提示框用淡底加深色左條和狀態標籤，不整塊灰黑 | 大提示框裡有長段文字和按鈕（例如「繼續任務」）。整塊深底會讓按鈕難以辨認，也太重；左條和標籤已經比內文顯眼。 |
| D6 | 實心小提示裡不放按鈕 | 深底上的按鈕要另做反白樣式，會多出一套按鈕；需要按鈕就用淡底。 |
| D7 | 「可能卡住」「可能繞圈」歸「等你處理」，不算錯誤 | 拿掉黃色後只剩「深」和「紅」兩種強調。它們是「請你看一下」，不是確定失敗；紅色留給確定的錯誤。 |
| D8 | 等額度、預算用完、暫停歸「停住」（灰黑實心） | 這些都不是錯誤，但會擋住進度，要比進行中顯眼。各用專屬圖示（時鐘、⇥、‖）分開。 |
| D9 | 新變數只在 `:root` 宣告一次 | 計劃寫的是「加進四種主題」。盤點確認沒有局部覆寫，宣告一次就會跟著四種主題變；四份拷貝容易漂移，測試也較難寫。效果和計劃要的相同。 |
| D10 | 淡底用 `transparent` 混色 | 淡底會放在 `--paper`、`--card`、`--side` 上。和透明混色在每種底上都會稍微變深，不會在側欄的灰底上消失；字的對比度在三種底上都驗過（2.4）。 |
| D11 | 破壞性按鈕（刪除對話、移除專案）保留 `--alert` 字色 | 它們是按鈕，不是狀態；造成的結果不可復原，和錯誤同級。只把寫死的 `#912e26` 換成變數。R1 的降級說明是提示，不是錯誤，改成實心小提示。 |
| D12 | 改動差異的「刪除」保留紅色系，「修改」改成中性 | 綠增紅減是寫程式的人共通的閱讀習慣，換掉反而難讀，所以列為內容語意的例外，不用在狀態、模式、提示上。「修改」原本是黃色，改成 `--ink` 淡底，在檔案樹裡用空心圈表示。新增的 `.diff-add` 用 `--tone-done-soft` 底、`--ink` 字；`.diff-del` 用 `--tone-error-soft` 底、`--ink` 字。兩者都跟主題，順便修好 F3、F4。 |
| D13 | 停止按鈕不再用紅字 | 停止不是錯誤，停下的回合可以繼續。文字裡已經有「■」。 |
| D14 | 額度 95% 用「等你處理」而不是紅色 | 額度快用完不是錯誤；最深的一階加「!」已經夠醒目。 |
| D15 | 島嶼頁卡片最多 3 列，第 3 列是「+n」 | 3 列共 61px，沒超過原本的 62px，不會蓋到下一列的島；「+n」打開的是完整清單，所以不必在 62px 裡捲動。 |
| D16 | 卡片和「+n」照按鈕的規則做 | 它們能點。使用者的原則是「不能點的不要像按鈕」，反過來能點的就要像按鈕。卡片用完成的設計語言（比大按鈕淡一點的實心底），正好合使用者對「完成」的要求。 |
| D17 | 懸浮框的外框也跟主題 | 精簡列的底如果維持深藍灰，淺色主題下的深色圓點會看不見；而且使用者要求所有顏色都跟主題。只有狀態點跟主題、外框不跟，兩者會打架。 |
| D18 | 圖示用單色 SVG，不用 emoji | Windows 把 ⚡ 畫成彩色 emoji，會把黃色帶回來，也無法跟主題變色。 |
| D19 | 捲軸用 `::-webkit-scrollbar` | App 只跑在 Electron（Chromium）。偽元素能做到「6px 細滑塊、沒有箭頭、懸停變主題色」；標準屬性做不到這麼細，在 Windows 可能還有箭頭。 |
| D20 | 狀態標籤不掛自訂提示 | 掛了就要能聚焦，會讓它看起來能點；全文已經在輸入框狀態列。 |
