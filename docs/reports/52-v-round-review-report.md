# V4｜V 輪複驗

> **結論：可以合併。** 沒有必修項目。
>
> - **V1（介面必修）**：M2、M3、I1–I4、I6–I8 都重新截圖驗過，全部照回報做到。72 頁全頁掃描的結果：
>   - 可操作文字的低對比從 4 筆降到 **0 筆**（U7 是 4 筆）。
>   - 低於 3:1 的圖形從 4 筆降到 **0 筆**。
>   - 看板 C 卡的「需要你」移到了卡片右上角，和「允許」相距 147px，不會再看成兩顆按鈕。
> - **V2（E2E 改查自訂提示）**：改過的三個 spec 和新的 `tip.ts`，逐行對照原始碼，選擇器和預期文字都對得上。
> - **V3（平行隔離警告）**：用三組假的分工 JSON 跑了 6 種情境，33 項預期全部符合規則。
> - **指令**：`npm test` 827/827 通過；`npm run build`、`npm run l10n` 結束碼都是 0。
> - **可改進共 9 項**。其中 **K1** 是 E2E 的時序問題，建議在發版跑 E2E 前修掉。

等級沿用 48 號回報：🔴 必修・高、🟠 必修・中、🟡 可改進、⚪ 可改進・低。本次沒有 🔴、🟠。

## 一頁看懂

| 等級 | 項目 | 結果 | 關鍵數字 |
|---|---|---|---|
| ✅ 已修好 | **M2** 島嶼主題選中對話的狀態行 | 通過 | 島嶼淺色 4.25 → **4.64**、島嶼深色 4.41 → **4.68**（門檻 4.5） |
| ✅ 已修好 | **M3** C 卡「需要你」貼著「允許」 | 通過 | 標籤改到右上角，距「允許」147px；請求列裡 0 個狀態標籤；全站「實心標籤貼同色按鈕」掃描 0 筆 |
| ✅ 已修好 | **I1** 島嶼模式頂列 | 通過 | 0 件時不顯示數字；有待批准時用深色 `Count`；額度 ≥ 95% 時加上「!」 |
| ✅ 已修好 | **I2** 「需要你」欄的卡片狀態 | 通過 | 有開著的請求時，右上角寫「需要你」 |
| ✅ 已修好 | **I3** 提示疊在實心提示上 | 通過 | 提示改成 `--card` 底；和下方實心提示的亮度比 5.16–7.47 |
| ✅ 已修好 | **I4** 「關掉」按鈕被拉滿整列 | 通過 | 按鈕寬 40px（整列 222px），`flex-grow: 0` |
| ✅ 已修好 | **I6** 分工切換鈕的等待圓點 | 通過 | 圓點對按鈕 6.62–16.86（U7 是 1.00–1.72）；壓到字的面積 0 |
| ✅ 已修好 | **I7** 「+8」清單 | 通過，但有副作用（K3） | 10 張卡都有標題和完成時間；8 種語言標題都不重複、沒有溢出 |
| ✅ 已修好 | **I8** 房間狀態與對話標題 | 通過，但有邊界情況（K4） | 4 種狀態 × 4 種主題都一致；過了 3 秒仍一致 |
| ✅ | **V2** E2E 選擇器 | 通過 | 3 個 spec 加 `tip.ts`，每一行都找得到對應的原始碼 |
| ✅ | **V3** 平行警告 | 通過 | 3 組 JSON、6 種情境、33 項預期 |
| ✅ | 指令 | 通過 | 87 個測試檔、827 項；build 和 l10n 結束碼 0；Prettier 通過 |
| 🟡 可改進・優先 | **K1** `m2.spec.ts:80` 變成看時機才會過 | 發版跑 E2E 前改 | 請求大約在回合開始後 0.15 秒就到，「進行中」只會出現這麼短 |
| 🟡 可改進 | **K2** V3 規則只看 `src/`、`test/` | — | 用 `tests/`、`lib/` 或根目錄設定檔的專案不會收到警告 |
| 🟡 可改進 | **K3** 「全部知道了」被擠到看不見的地方 | — | 在可視範圍下方 218px（小視窗 278px），一次只看得到 6 張卡 |
| 🟡 可改進 | **K4** 同島另一段對話在等你 | — | 房間寫「✓ 完成」，主角色卻是「!」等你批准 |
| ⚪ 可改進・低 | **K5–K9** | — | 非 git 專案的建議、規格 3.8、淺色提示外框、規劃提示位置、重複元件 |

![M2、M3 修改前後](../../.cache/v4/sheets/v4-1-must.png)

## 必修

**無。**

K1 沒有列為必修，原因是：

- 產品行為是對的。這是 I2 刻意的改變，只是有一行 E2E 斷言沒跟上。
- 依 AGENTS.md，E2E 由總監在發版前、沙盒外執行，不是合併的條件。
- 改法只有一行。

如果總監把「E2E 會失敗」也算進合併條件，請把 K1 升為必修。

## 可改進

### K1　🟡 可改進・優先：`test/e2e/m2.spec.ts:80` 變成看時機才會過

**現象**

```ts
await p.getByRole('button', { name: '核准並派工' }).click();
await expect(card(p, 'A')).toContainText('進行中');   // 第 80 行
...
await expect(card(p, 'A')).toContainText('等你批准'); // 第 83 行
```

A 的說明是 `[[fake:approval deliver:docs/A.md]]`（見 `test/fixtures/m2-plan.json:7`），所以假 Codex 開始回合後，很快就會送出批准請求：

- 帶子每列 16ms（`test/fakes/tape.mjs:36`）。在 `test/fixtures/cli-samples/codex-appserver-approval.jsonl` 裡，從 `turn/started` 算起，`requestApproval` 是第 9 列（不算 stderr），也就是回合開始後約 0.15 秒。
- Codex 的程序是依島共用的（`src/main/service.ts:846`），可能早就暖好了，啟動不會多花時間。

I2 修好以後，只要請求一開著，C 卡、A 卡右上角都寫「需要你」，不再寫「進行中」（`src/renderer/task-page.tsx:1294-1298`）。卡片其他地方也沒有「進行中」這幾個字：工作列寫的是「等你批准：…」，任務層級的「進行中」在卡片外面（`task-page.tsx:1184`）。

**後果**

第 80 行只有在請求到達前的那一瞬間檢查，才會通過。錯過的話，Playwright 會一直等到 15 秒逾時（`playwright.config.ts` 的 expect timeout），然後失敗，因為請求要等到第 83 行之後才會被處理。

**建議**（任選一個）

- 改成 `await expect(card(p, 'A').locator('.work-status')).toHaveText(/進行中|需要你/)`。
- 或者直接刪掉第 80 行，讓第 83 行的「等你批准」負責確認。B 卡（`fake:slow`）的第 81 行不受影響。

**驗證狀況**：未實際跑 E2E，這是讀程式碼推出來的，請見「未驗證」。

### K2　🟡 可改進：V3 規則只看 `src/` 和 `test/`

`src/shared/tasks.ts:545-547` 的 `sharedCode()` 只在寫入範圍落在 `src` 或 `test` 底下時成立。路徑的大小寫和 `./` 前綴都處理好了：`SRC/Main/Upper.ts` 和 `./test/dot.test.ts` 會互相提醒。但下面這幾種專案結構不會收到警告：

- set3 的 C：`tests/test_c.py`、`mypkg/c.py`（常見的 Python 結構）。
- set3 的 D：`package.json`、`tsconfig.json`、`scripts/build.cjs`。這些改動同樣會影響建置和測試。
- 用 `lib/`、`app/`、`packages/*` 的專案。

V3 回報已經把「只看 src、test」寫成規則，這不是錯誤。但碼嶼要管理的是使用者的任何專案，不只是碼嶼本身。

**建議**：改成「不是只寫 `docs/` 或報告檔」就算共用程式碼；或者讓專案設定可以列出共用目錄。

**證據**：`.cache/v4/v3-warnings.log` 的 set3 一節。

### K3　🟡 可改進：I7 的副作用，「全部知道了」被擠到可視範圍外

I7 把清單卡改成兩行（標題，加上「時間 · 長任務完成 · 分鐘」），每張高 44px。清單最高 320px，所以 10 張卡的捲動高度是 546px。結果「全部知道了」被推到捲動區的最下面：

| 視窗 | 清單可視高度 | 一次完整看得到的卡 | 「全部知道了」在可視範圍下方 |
|---|---|---|---|
| 1440×1090 | 318px | 6 張 | 218px |
| 1440×900 | 318px | 6 張 | 218px |
| 960×520 | 258px | 5 張 | 278px |

使用者要捲到底才看得到這顆按鈕。U7 時它就在面板內，看得到。

**建議**：把「全部知道了」移出捲動區，固定在面板底部。

**證據**：

- 數據：`node .cache/v4/list-ack.cjs` 產生 `.cache/v4/list-ack.json`。
- 截圖：[1440×900](../../.cache/v4/checks/list-1440x900-scale2.png)、[960×520](../../.cache/v4/checks/list-960x520-scale1.png)，以及下方第三張拼圖的 I7。

### K4　🟡 可改進：I8 的邊界情況，同一座島有另一段對話在等你

V1 讓房間標籤跟著右側對話走（`main.tsx:2201` 的 `pairedWatch`），一般情況下已經一致。

但如果同一座島上：

- 右側開著的是已完成的對話「整理介面驗收紀錄」，
- 另一段對話正在等批准，

畫面會同時出現兩種說法：

- 房間標題寫「✓ 完成 Astra」。
- 主角色 Astra 的 `aria-label` 是「Astra · 等你批准：npm test」，動畫是招手（`wave`）。

使用者會看到「完成」標籤旁的角色在招手。頂列「需要你 1」是對的。

**建議**（任選一個）：

- 房間標籤改跟主角色正在處理的對話。
- 或在標籤旁加上「另一段對話在等你」。

**證據**：

- 數據：`node .cache/v4/i8-paired.cjs` 產生 `.cache/v4/i8-paired.json`，`island-paired` 和 `light-paired` 兩筆。
- 截圖：[島嶼](../../.cache/v4/checks/i8-paired-island.png)。
- 對照組 `*-single` 只有完成的對話，角色是「待命」，沒有矛盾。

### K5–K9　⚪ 可改進・低

| # | 內容 | 位置 |
|---|---|---|
| K5 | 非 git 專案也會出現「建議使用獨立工作區」。可是只有在 git 專案，或分工已設 `isolate` 時，才會顯示獨立工作區的勾選框（`task-page.tsx:550`），所以使用者照著建議做，卻找不到選項。警告後半句「或安排先後順序」還能照做，所以列低。規劃提示 `worktree.planIsolation` 已經寫明「Git 儲存庫已有提交」，草稿警告可以比照。 | `src/shared/tasks.ts:568-570` |
| K6 | 規格 3.8 還寫「`--tone-solid` 底、`--on` 字」，但 I3 之後實際是 `--card` 底、`--ink` 字、1px `--line` 外框。請更新規格，免得下次有人照規格改回去。 | `docs/design/ui-style.md:405`、`src/renderer/status-badge.css:267-277` |
| K7 | 提示的 1px 外框對頁面底色只有 1.42–1.88:1（四種主題），提示的邊界主要靠陰影。疊在實心提示上沒問題（外框對實心提示 3.45–5.24），疊在同色的卡片上就比較淡。 | `status-badge.css:273` |
| K8 | `worktree.planIsolation` 被放在 `{islands}` 佔位裡，所以規劃提示會出現在「可以用的島：」清單的最後一行，讀起來像是島的資料。另外，提示裡的 JSON 範例沒有 `isolate` 欄位。建議把它改成一個獨立的段落，並在範例裡寫上 `"isolate": false`。 | `src/main/task-engine.ts:819-834`、`zh-TW.ts:1296` |
| K9 | 島嶼頂列的 95% 標記，是把 `quota.tsx:140-144` 的 `QuotaWarning` 原樣抄了一份，而不是匯出共用。以後改其中一處，另一處容易漏改。 | `src/renderer/main.tsx:2281-2290` |

## 介面複驗明細

### 方法

照 48 號回報的方法：

1. 在 `.cache/v4` 重新打包離線預覽。CSS 直接連到 `src/renderer`，所以量到的是目前的樣式。
2. 用無頭 Edge 開預覽，參數同 48 號：`--disable-lcd-text`、不隱藏捲軸、減少動態、離線。
3. 拍 18 個畫面 × 4 種主題（淺色、深色、島嶼／系統淺色、島嶼／系統深色），共 72 頁。
4. 每頁都做：有效對比、圖形 3:1、黃色與紅色門檻、元件邊框、游標與焦點、懸停比對，以及隱藏美術後的像素掃描。
5. 另寫獨立檢查，逐項量測修改結果：`checks.cjs`（M2、M3＋I2、I3、I6、I8，以及全站「實心標籤貼同色按鈕」掃描）、`list-ack.cjs`、`i8-paired.cjs`、`yellow-dump.cjs`、`v3-warnings.cjs`、`ba-sheet.cjs`。
6. V1 的 `compare.cjs`、`interactions.cjs`、`locales.cjs` 原樣複製到 `.cache/v4` 後重跑（內容和 `.cache/v1` 的同名檔完全相同），用來對照 V1 回報的數字。I1、I4 的數字只來自這些腳本，所以我另外逐張看過它們拍的截圖。

腳本來源：`run.cjs`、`lib.cjs` 從 `.cache/u7` 複製後改了路徑，並補上設定頁替身；`analyze.cjs`、`extra.cjs`、`scroll.cjs`、`sheet.cjs`、`zoom.cjs` 和 `.cache/u7` 的版本相同。`.cache/u6`、`.cache/u7`、`.cache/v1` 都只讀，沒有寫入。

### 逐項結果

| 項目 | 修改前（U7） | 修改後（V4 量測） | 判定 | 證據 |
|---|---|---|---|---|
| M2 選中對話的狀態行 | 島嶼 `#5d7065`／`#dceade` 4.25；島嶼深色 4.41 | 島嶼 `#576a5f`／`#dceade` **4.64**；島嶼深色 `#a9beb0`／`#304e3d` **4.68**；淺色 5.44、深色 5.60 沒變 | ✅ | `checks.json` 的 `m2`、[島嶼](../../.cache/v4/checks/m2-thread-island.png)、[島嶼深色](../../.cache/v4/checks/m2-thread-island-dark.png) |
| M2 懸停「選項」時的摘要 | 4.25／4.41 | 4.64／4.68；淺色、深色 5.44／5.60 | ✅ | `checks.json` 的 `summary` |
| M3 C 卡 | 「! 需要你」緊貼同色「允許」 | 狀態在卡片右上角（4px 方角、無邊框、有「!」圖示），距「允許」147px、垂直間隔 78.8px；請求列 `.work-live` 裡 0 個標籤 | ✅ | `checks.json` 的 `cardC`、[淺色](../../.cache/v4/checks/cardC-light.png)、[深色](../../.cache/v4/checks/cardC-dark.png) |
| M3 全站掃描 | — | 看板、聊天等待、收件匣、懸浮框 × 4 主題，共 16 頁。每頁 2–15 個實心標籤、12–39 顆按鈕，「實心標籤貼著同色實心按鈕」**0 筆** | ✅ | `checks.json` 的 `adjacent` |
| I1 島嶼頂列 | 純文字「需要你（1）」，97% 也沒有「!」 | 0 件：只寫「需要你」，額度 94% 沒有「!」<br>一般通知 1 件：淡色數字，95% 有「!」<br>待批准 1 件：深色 `Count`，97% / 79% 有「!」 | ✅ | `interactions.log`、[無](../../.cache/v4/tools-empty.png)、[通知](../../.cache/v4/tools-notice.png)、[待批准](../../.cache/v4/tools-normal.png) |
| I2 卡片狀態 | 「進行中」 | C 卡 `.work-status.wait` 1 個，寫「需要你」 | ✅ | `interactions.log`、[卡片](../../.cache/v4/question.png) |
| I3 提示 | `--tone-solid` 底，和實心提示融成一片 | `--card` 底、`--ink` 字（11.74–18.10）、1px `--line` 外框、沒有使用 wait 或 solid 色調。對下方實心提示：淺色 6.70、深色 7.47、島嶼 5.16、島嶼深色 6.32 | ✅ | `checks.json` 的 `tip`、[島嶼](../../.cache/v4/checks/tip-island.png)、[疊放](../../.cache/v4/tip-overlap.png) |
| I4 「關掉」 | 拉滿整列 | 寬 40px（整列 222px），`flex-grow: 0`；規則在 `status-badge.css:190` 的 `.hint > :last-child:not(button)` | ✅ | `interactions.log`、[截圖](../../.cache/v4/allow.png) |
| I6 等待圓點 | 和選中按鈕同色（1.00–1.72），還壓到字母 | 選中時圓點改用 `--on` 底、`--accent` 字。圓點對按鈕：淺色 16.86、深色 15.86、島嶼 6.62、島嶼深色 8.94；壓到字的面積 0px²，距離字母 4px | ✅ | `checks.json` 的 `peer`、[淺色](../../.cache/v4/checks/peer-pressed-light.png)、[島嶼](../../.cache/v4/checks/peer-pressed-island.png) |
| I7 「+8」清單 | 10 張只差分鐘數 | 每張有對話標題，加上「HH:MM · 長任務完成 · N 分」，清單寬 300px<br>超長標題用省略號（1044px 內容放在 222px 裡）<br>8 種語言都是 10 個不重複的標題、無溢出、無橫向捲軸<br>按 Esc 焦點回到「+8」；點卡片會開啟對話 | ✅（副作用見 K3） | `interactions.log`、`locales.log`、[長標題](../../.cache/v4/long-list.png)、各語言 `.cache/v4/list-<語言>.png` |
| I8 房間與對話標題 | 房間「待命」、對話「完成」 | 完成、等你批准、思考中、異常結束 4 種狀態 × 4 種主題，房間和對話的標籤與圖示都一樣；完成 4.5 秒後仍一致 | ✅（邊界見 K4） | `checks.json` 的 `room`、`interactions.log` 的 `paired`、[房間](../../.cache/v4/room-paired.png) |

![I1、I3、I4、I6 修改前後](../../.cache/v4/sheets/v4-2-improve.png)

拼圖裡 I6「修改後」右側的黑塊是拼圖的底色，不是畫面內容；原圖見 [peer-pressed-light.png](../../.cache/v4/checks/peer-pressed-light.png)。

![I7、I8 修改前後](../../.cache/v4/sheets/v4-3-islands.png)

### 全頁掃描：U7 → V4

| 類別 | U7（48 號） | V4 | 說明 |
|---|---|---|---|
| 頁數 | 72 | 72 | 18 個畫面 × 4 種主題 |
| 可操作文字低於 4.5:1 | 4 | **0** | U7 的 4 筆都是 M2 |
| 停用按鈕低於 4.5:1（依慣例不計） | 16 | 20 | 多出的 4 筆是設定頁的「移除這座島」（停用中）。這次替設定頁補了 API 替身，設定頁才顯示出來（見「決定」第 3 條） |
| 圖形低於 3:1 | 4 | **0** | U7 的 4 筆都是 I6 的圓點 |
| 計算色裡的黃色 | 4 | 4 | 都是房間美術漸層 `#f9efdc`，屬於規格第 10 節的例外 |
| 像素掃描有黃色格子的頁 | 3 | 5 | 新增的 2 頁，是 I1 頂列 `Count` 圓圈的反鋸齒邊。每頁 12 個像素，`rgb(251,250,245)`–`rgb(252,251,247)`，亮度 0.97–0.98，看起來是白色，不是黃色（`yellow-dump.log`、[放大圖](../../.cache/v4/zoom/yellow-topbar-islands-island.png)） |
| 紅色 | 44 | 44 | 同樣的 11 個元素，全部屬於錯誤（異常結束、出錯泡泡、錯誤圓點、失敗、錯誤提示） |
| 元件問題 | 16 | 16 | 都是泡泡的游標 `auto`（48 號「決定」第 7 條） |
| 懸停後樣式改變 | 1 | 1 | 精簡列「完成」圓點 3 秒到期，不是懸停規則（48 號「決定」第 6 條） |
| 主套件量到的捲軸 | 8 | 24 | 多出側欄、額度列、設定頁、「+n」清單。全部 10px、2px 透明邊、透明軌道、沒有箭頭 |
| 短視窗捲軸 | 51 次量測 | 51 次量測 | 18 個情境，全部 10px、沒有箭頭、0 個錯誤（`scroll.log`） |
| 頁面錯誤 | 2 | 0 | U7 的 2 筆是設定頁缺 API |

補拍的看板狀態（暫停、失敗、允許命令、worktree 卡，各 3 種主題）沒有低對比；紅色只出現在「失敗」和錯誤提示上（`extra.log`、[淺色](../../.cache/v4/extra/board-x-light.png)）。

各主題並排的拼圖：

- [狀態](../../.cache/v4/sheets/sheet-1-states.png)
- [輸入框](../../.cache/v4/sheets/sheet-2-compose.png)
- [看板](../../.cache/v4/sheets/sheet-3-board.png)
- [島嶼](../../.cache/v4/sheets/sheet-4-islands.png)
- [懸浮框](../../.cache/v4/sheets/sheet-5-float.png)
- [捲軸](../../.cache/v4/sheets/sheet-6-scroll.png)

整頁截圖在 `.cache/v4/shots/<畫面>-<主題>.png`。

## V2：E2E 選擇器逐行核對

左欄的路徑以 `test/e2e/` 為起點，右欄以 `src/renderer/` 為起點，另外標明的除外。

| 測試行 | 選擇器或斷言 | 原始碼 | 結果 |
|---|---|---|---|
| `allow-commands.spec.ts:5` | `import { expectTip } from './tip'` | `test/e2e/tip.ts:3` 有匯出 | ✅ |
| `allow-commands.spec.ts:40-41` | `.workcard[data-key="A"]` 裡的 `getByTestId('allow-commands')` | `task-page.tsx:1323-1324`（`workcard`、`data-key`）；`allow-commands.tsx:44`（非工作者時是 `allow-commands`） | ✅ |
| `allow-commands.spec.ts:43` | `expectTip(button, allow.hint)`，用包含比對 | `allow-commands.tsx:35-39`：Tip 文字是 `allow.hint`，在工作區時會加上 `allow.worktreeNote`，包含比對仍然成立 | ✅ |
| `cli-hints.spec.ts:69-70` | `getByTestId('cli-newer')` 的文字是 `cli.newerShort` | `cli-version.tsx:14`（可聚焦的 span，有 `data-testid`）、`:20`（短版文字） | ✅ |
| `cli-hints.spec.ts:71` | `expectTip(newer, cli.newer {version, verified})` | `cli-version.tsx:13`：Tip 文字就是 `cli.newer`，參數相同 | ✅ |
| `modes.spec.ts:10` | `getByRole('button', { name: t(key), exact: true })` | `main.tsx:2082`：`aria-label={tr('modes.options')}` | ✅ |
| `modes.spec.ts:64-70` | `getByLabel('effort', { exact: true })`；展開、選 low、收合；`.option-dot` 可見 | `model-fields.tsx:201`（`aria-label` 是 `'effort'`）；`main.tsx:2101`（`option-dot`） | ✅ |
| `modes.spec.ts:72` | `expectTip(toggle, stats.effort + punct.colon + 'low')` | `main.tsx:2079`：Tip 文字是 `optionSummary`；`main.tsx:1130` 是推理強度那一行；`src/shared/i18n/index.ts:72-73` 的 `effortLabel('low')` 原樣回傳 `low` | ✅ |
| `tip.ts:3-14` | 頁面層級的 `getByRole('tooltip')`、非空的 `id`、`aria-describedby` 分詞後包含這個 `id` | `tip.tsx:15`（`useId`）、`:24`（400ms）、`:43`（`aria-describedby` 合併）、`:101`（`role="tooltip"`、`id`） | ✅ |
| V2 保留的 `title` 斷言 | `islands.spec.ts:77-79`、`verify.spec.ts:33,58`、`stats.spec.ts:68-70` | `IslandsPage.tsx:424` 有 `title={label}`；`main.tsx:1344` 有 `title=`；`stats.tsx:235` 有 SVG `<title>`，都還在 | ✅ |

`tip.ts` 每次先把滑鼠移到 (0,0)，再懸停。這樣做可以避開「點擊後提示關掉，但滑鼠還停在按鈕上」的情況，寫法正確。

V2 範圍內沒有發現問題。K1 是 V1 的 I2 造成的，不在 V2 的修改範圍內。

## V3：三組假分工 JSON

指令：`node .cache/v4/v3-warnings.cjs`。腳本用 esbuild 把 `src/shared/tasks.ts` 打包到 `.cache/v4/tasks-bundle.cjs`，再依序執行 `parsePlan` → `validate` → `warnings`。結果在 `v3-warnings.log` 和 `v3-warnings.json`。

| 情境 | 分工與寫入範圍 | 出現警告的分工 | 預期 |
|---|---|---|---|
| set1 平行四份（上限 3） | A `src/main/a.ts`、B `test/unit/b.test.ts`、C `docs/reports/c.md`、D `src/renderer/d.tsx`（已設 isolate） | A→B、B→A；C、D 沒有 | ✅ |
| set1 上限 1 | 同上，`maxParallel: 1` | 都沒有 | ✅ |
| set1 A 已派出 | A 有一次 running 的嘗試 | B→A；A 沒有（只在草稿時提醒） | ✅ |
| set1 拿掉 D 的 isolate | D 不隔離 | A→B、B→A、D→A | ✅ |
| set2 相依鏈 | A `src/shared`；B 依賴 A；C（test）依賴 B；D 依賴 A；E 寫 docs | B→D、C→D、D→B；A、E 沒有 | ✅ |
| set3 邊界 | A `SRC/Main/Upper.ts`、B `./test/dot.test.ts`、C `tests/`＋`mypkg/`、D 根目錄設定檔、E 唯讀、F `lib/` 且 `"isolate": "yes"` | A→B、B→A；C、D、E、F 沒有；F 驗證錯誤「F：「獨立工作區」的值不正確」 | ✅ |

V3 的程式碼和回報一致：

- 每份分工最多一則隔離建議。
- 有依賴關係或上限是 1 時不提醒。
- 唯讀的分工不提醒。
- `isolate` 只接受 `true`。
- 派工時（`task-engine.ts:381`），警告是在 `attempts.push` 之後才存，所以只在草稿出現的建議不會寫進紀錄。

規則本身的範圍問題列在 K2、K5、K8。

## 指令結果

| 指令（在專案根目錄執行） | 結果 | 紀錄 |
|---|---|---|
| `npm test` | 87/87 個檔、827/827 項通過，耗時 355 秒，結束碼 0 | `.cache/v4/npm-test.log` |
| `npm run build` | 型別檢查和 electron-vite 建置通過，結束碼 0 | `.cache/v4/npm-build.log` |
| `npm run l10n` | `test/unit/l10n.test.ts` 2/2 通過，結束碼 0 | `.cache/v4/npm-l10n.log` |
| `node_modules/.bin/prettier --check`，檢查 V 輪改過的 24 個 src、test 檔 | 全部符合，結束碼 0 | `.cache/v4/prettier-check.log`（第一行是完整的檔案清單） |
| `node .cache/v4/prepare.cjs` | 預覽打包成功，738 個模組 | `.cache/v4/prepare.log` |
| `node .cache/v4/run.cjs`，接著 `node .cache/v4/analyze.cjs` | 72 頁，結束碼 0，沒有失敗頁 | `run.log`、`audit.json`、`audit-summary.txt` |
| `node .cache/v4/checks.cjs`（本次自寫） | PASS | `checks.log`、`checks.json` |
| `node .cache/v4/compare.cjs v4compare`（V1 腳本原樣） | M2 4.64／4.68；C 卡狀態「需要你」，請求列 0 個標籤 | `compare.log`、`v4compare.json` |
| `node .cache/v4/interactions.cjs`（V1 腳本原樣） | PASS | `interactions.log` |
| `node .cache/v4/locales.cjs`（V1 腳本原樣） | PASS（8 種語言） | `locales.log` |
| `node .cache/v4/extra.cjs`、`scroll.cjs` | 0 錯誤 | `extra.log`、`scroll.log` |
| `node .cache/v4/list-ack.cjs`、`i8-paired.cjs` | 見 K3、K4 | `list-ack.json`、`i8-paired.json` |
| `node .cache/v4/yellow-dump.cjs .cache/v4/shots/islands-island.png 1080 0 1080 24`（`room-island.png` 同樣） | 各 12 個近白像素 | `yellow-dump.log` |
| `node .cache/v4/sheet.cjs`、`ba-sheet.cjs` | 9 張拼圖 | `.cache/v4/sheets/` |

## 決定

1. **K1 列為可改進，不列必修。** 原因見「必修」一節。這個問題是 V1 的修改造成的，V2 的範圍只到提示，所以兩邊都沒漏做。
2. **不只重跑 V1 的腳本。** 48 號的主套件（`run.cjs`、`analyze.cjs` 等）是 U7 的工具，從 `.cache/u7` 複製到 `.cache/v4`。M2、M3、I2、I3、I6、I8 另外用自己寫的 `checks.cjs` 量測，避免只拿修改者的工具驗收修改者的成果。
   - V1 的三個腳本也重跑了，用來對照 V1 回報的數字。
   - I1、I4 只有 V1 腳本的數字，所以我另外逐張看過它們拍的截圖：[無](../../.cache/v4/tools-empty.png)、[通知](../../.cache/v4/tools-notice.png)、[待批准](../../.cache/v4/tools-normal.png)、[允許命令](../../.cache/v4/allow.png)。I1 頂列的文字對比也包含在 72 頁主套件裡。
3. **設定頁補上 API 替身。** 做法和 48 號的 `scroll.cjs` 一樣，只在預覽頁面裡補回傳空值的替身，這樣設定頁也進了主套件掃描。所以「停用按鈕」和「捲軸」的筆數比 U7 多，「頁面錯誤」比 U7 少。這是量測範圍變大，不是畫面變了。
4. **保留懸停比對和像素掃描。** 主套件完整保留這兩項，沒有因為只複驗部分項目就省略。
5. **新的黃色格子判定為反鋸齒。** 逐像素列出顏色，亮度 0.97–0.98，是白色，不是成片的黃色，所以不列為問題。
6. **K2、K5 不算 V3 的錯。** V3 回報明寫規則只看 `src`、`test`。這兩項是規則範圍的建議，留給總監決定。
7. **另一個不在 V 輪範圍的檔案。** `docs/release-1.4.0.md` 也在未提交清單裡，最後修改時間是 07:59，早於 V 輪的產品修改。裡面的 SHA-256（第 83 行）是當時打包的值。如果合併 V 輪後重新打包，這個值要跟著更新。本次沒有驗證這個檔案。

## 未驗證

- **沒有跑 E2E，也沒有啟動 Electron**（AGENTS.md 第 4 條）。K1 是讀程式碼推出來的，沒有實際重現。V2 的三個 spec 能不能實際懸停、顯示提示，要等總監在發版前跑 `npm run e2e` 才確定。
- **對比度是計算值。** 用計算後的顏色和祖先背景算出來，不是螢幕實測。像素掃描用的是無頭 Edge 的截圖，不是 Electron 的。
- **8 種語言只檢查了「+8」清單**（I7）。其他畫面只看了繁體中文。不過 `npm run l10n` 通過，代表文字鍵齊全。
- **V3 的警告只在函式層級驗證。** 沒有在真實專案裡實際平行派工、建立工作區、合併。
- **K4 的情境是用假資料組出來的**（同一座島一段完成、一段等批准），沒有在實機上確認多常發生。

## 本次使用測試觀察

這個任務本身也是碼嶼的使用測試，以下是執行這份分工時看到的事：

- **派工內容很清楚。** 允許寫入的路徑（`.cache/v4` 和回報）和前三份分工的結果都直接寫在派工裡，不用另外翻資料。
- **平行分工確實會互相干擾，V3 的警告抓得到。** V2 第一次跑 `npm test` 時，碰上 V3 改到一半的 `tasks.ts`，結果 820/821 失敗，型別檢查也報錯，等一分鐘重跑才通過（50 號回報的「證據」一節）。V1、V2、V3 都寫 `src` 或 `test`，照 V3 的新規則會互相提醒。這正好是 V3 要處理的情況。
- **每次複驗都要重建預覽。** 離線預覽和量測腳本放在 `.cache/u6`、`.cache/u7`，沒有進版本控制。這次要先從 `.cache/u7`、`.cache/v1` 複製 14 個檔，改好路徑，才能開始量。建議把預覽和量測工具收進專案，例如 `scripts/preview/`，讓之後的複驗直接沿用。
- **完整的 `npm test` 要跑 6 分鐘**（355 秒）。平行回合裡每份分工都會跑一次，好幾份同時跑時，機器負擔和互相干擾都會變大。

## 暫存

- **`.cache/v4/`**：約 27 MB、462 個檔（`du -sh .cache/v4`），請總監看完回報後清理。回報裡的圖片連結都指向這裡。
  - 腳本：`*.cjs`。
  - 預覽打包：`app.js`、`app.html`、`preview.html`、`gallery.js`、`style.css`、`defaults.*`、`tasks-bundle.cjs`。
  - 結果：`*.json`、`*.log`、`audit-summary.txt`。
  - 圖片：
    - `shots/`（72）、`crops/`（100）、`checks/`（43）。
    - `extra/`（18）、`scroll/`（69）、`zoom/`（7）、`sheets/`（18）。
    - 根目錄另有 23 張 PNG。
  - 其他：`plans/`（3 組假分工）、`edge-profile/`（無頭 Edge 的設定檔）、`tmp/`（空的）。
- 另外，`npm test` 和 `npm run build` 會照產品的固定路徑寫入 `.cache/test/` 和 `out/`。這是產品本身的行為，不是這次建立的暫存。
- 產品檔案沒有修改。`.cache/u6`、`.cache/u7` 只讀，沒有寫入。
