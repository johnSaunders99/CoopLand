# 碼嶼 CoopLand：優化空間與未來方向

> **報告範圍**：分工 C（規格現況比對、架構與效能優化建議、未來演進方向、建議下一步、ACP 島使用測試觀察）  
> **目前版本基準**：`1.4.0`（含 `chat-redesign` 近期已落地項目，對照基準日 2026-12-14）  
> **資料依據**：`coopland-briefs/00-spec.md`、`03-research-decisions.md`、`research/`、`15-build-macos.md`、`29-council-design.md`、`29a-council-phase1.md`、`Agent運作原理-做決定用.md`、`待辦總表-依模組.md`、`cli-samples/README.md`、`docs/release-1.1.0.md`–`1.4.0.md`、`docs/versions.md` 與核心原始碼實讀。

> [!NOTE]
> **盤點邊界聲明（誠實標註）**：因本次在 ACP 島以「僅讀檔、不執行命令」規則執行，且此執行環境未提供獨立目錄列舉或全文搜尋工具（`glob`/`grep`），以下兩項屬**未完整覆蓋**：
> 1. `src/` 全目錄 `TODO`/`FIXME` 掃描（已實讀 30+ 核心主程序、共用層與渲染層檔案，閱讀範圍內未見 `TODO`/`FIXME`，但無法宣稱全倉為零）。
> 2. `coopland-briefs/` 完整目錄列舉（未能直接定位 `28-ui-colors-*.md` 的確切檔名及 29 號之後是否尚有其他草稿；配色改版現況改以 `docs/release-1.4.0.md`、`src/renderer/chat.css` 與 `src/shared/types.ts` 實證）。

---

## 一、規格與現況功能對照表

> 狀態定義：**✅ 已完成**（核心能力已落地並進入發佈版或現行分支）｜**🟡 部分完成**（主幹可用，但仍有明確平台、協定或邊界缺口）｜**⬜ 未開始／暫緩**（僅完成設計或列入待辦，尚未合入主線）

### 1.1 原產品規格里程碑（`00-spec.md` M1–M7）

| 階段 | 規格項目 | 狀態 | 現況摘要與缺口說明 | 主要依據 |
|---|---|---:|---|---|
| **M1** | Electron 骨架、安全隔離、統一對話介面、Codex／Claude 轉接器、即時 token 與活動推導、假供應者、對話接續 | ✅ 已完成 | 完整落地；已擴充至四家主打 agent 與多項斜線指令、插話（steer）、子代理／背景工作追蹤與異常當機續接。 | `00-spec.md` §7、`src/main/index.ts`、`src/main/providers/claude.ts`、`codex.ts` |
| **M2** | 蜂群看板：任務、分工、依賴、寫入區衝突、協調者草案、任務即時 token 與時間軸 | ✅ 已完成 | 已落地並於 1.3–1.4 大幅強化：結果優先版面、A/B/C 切換、停止／繼續整個任務、獨立 git worktree 分工與專案驗證閘門。 | `src/main/task-engine.ts`、`src/main/worktree.ts`、`docs/release-1.3.0.md`、`1.4.0.md` |
| **M3** | 狀態機、卡住／繞圈偵測、「需要你」收件匣、桌面通知、系統匣常駐 | 🟡 部分完成 | 收件匣、系統匣、去重通知與繞圈偵測皆已上線。**缺口**：① 卡住判定仍以單一靜默門檻為主，未拆「連線存活」與「回合有進度」；② 一般對話每回合完成皆新增一張「完成」卡，未以最新覆蓋舊卡。 | `src/main/monitor.ts`、`src/main/inbox.ts`、`src/shared/watch.ts`、`待辦總表-依模組.md` |
| **M4** | 額度面板、任務／分工／回合預算上限、送出前估計、額度暫停、自動續跑、接力交接 | 🟡 部分完成 | Claude／Codex 額度、預算硬停、自動續跑、接力鏈與 `coopland_read_source` 唯讀回查皆已完成；1.1–1.2 另補上 Antigravity 分組額度查詢。**缺口**：① ACP 島（Antigravity／DeepSeek）仍無法自動續跑；② ACP 撞額度錯誤比對規則尚未經真機驗證；③ DeepSeek（`dsh`）無官方 token 回報，僅顯示輸入估算。 | `src/main/limits.ts`、`src/main/relay.ts`、`src/main/providers/agy-usage.ts`、`src/main/providers/acp.ts` |
| **M5** | ACP 通用島（含 Antigravity）、影子 git 檢查點與 diff／還原 | 🟡 部分完成 | 自寫輕量 ACP v1 轉接器、Turbo 模式、獨立影子 git 檢查點、唯讀專案檔案檢視與自動清理皆已落地。**缺口**：① 僅實作 ACP v1，尚未預留 v2 分支；② ACP 島無法保證唯讀，且非 Turbo 下缺少碼嶼側「本串一般命令都允許」。 | `src/main/providers/acp.ts`、`acp-turn.ts`、`src/main/checkpoints.ts`、`shadow.ts`、`research/acp-cheatsheet.md` |
| **M6** | 島嶼視圖：Canvas 2D 像素浮空島與依狀態播放動畫的擬人角色 | ✅ 已完成 | 已落地並擴充為五種主題房間、碼頭交誼廳、子代理走入房間、背景機器、日夜光影與天氣、乘雲互訪等完整體驗。 | `src/renderer/islands/IslandsPage.tsx`、`docs/release-1.1.0.md`、`1.4.0.md` |
| **M7** | 桌面浮窗小島、統計頁、時間軸細節、回報送達憑證、commit 章、回合中預覽改動、檔案總管顯示 | 🟡 部分完成 | Windows 版完整交付；另於 1.4 補齊 Claude／Codex／ACP 待辦清單卡（原 00-spec 暫緩項目已補做）。**缺口**：macOS 浮窗尚未改用 `15-build-macos.md` 設計的 `NSPanel`＋游標輪詢，仍用 `floating`＋系統事件轉送。 | `src/main/float.ts`、`src/main/receipts.ts`、`docs/release-1.4.0.md`、`15-build-macos.md` §4 |

### 1.2 技術約定與跨規格演進項目

| 類別 | 項目 | 狀態 | 現況與規格落差 | 主要依據 |
|---|---|---:|---|---|
| **技術基準** | 無原生模組、Electron 安全隔離（`contextIsolation`/`sandbox`/CSP）、原子寫檔、不存金鑰 | ✅ 已完成 | 嚴格守住底線；新增之 `resedit` 為純 JS，`collab-mcp` 僅監聽 `127.0.0.1` 並以每串隨機 token 驗證。 | `package.json`、`src/main/index.ts`、`src/main/collab-mcp.ts`、`docs/versions.md` |
| **基準漂移** | Node 版本與多語系規格同步 | 🟡 部分完成 | 程式與 CI 已升級至 **Node 24.23.0** 與 **8 種語言**（新增西、日、韓），但 `00-spec.md` §4 仍寫 Node 18.16.0 與 5 語系，`@types/node` 仍鎖在 `18.19.67`。 | `00-spec.md` §4、`package.json`、`docs/versions.md`、`.github/workflows/macos.yml` |
| **平台擴充** | macOS 預覽版（`15-build-macos.md`） | 🟡 部分完成 | 路徑規則（`pathFor`）、登入 shell `PATH` 讀取、Xcode git 替身防護、打包腳本與 GitHub Actions 雙架構 CI 已完成。**缺口**：無實體 Mac 驗證、未簽章／公證、浮窗未實作 `NSPanel` 與游標輪詢。 | `15-build-macos.md`、`src/main/providers/shell-path.ts`、`src/main/shadow.ts`、`src/main/float.ts`、`.github/workflows/macos.yml` |
| **已超前落地** | 島嶼／工作雙模式、島際協作（MCP）、DeepSeek Harness、獨立工作區、專案驗證、斜線指令／壓縮、生活島群聊與生活幣、附加資料夾、pwsh 7 偵測 | ✅ 已完成 | 皆已於 1.1–1.4 及近期 `chat-redesign` 落地（超越 v1 原始範圍）；群聊與生活目前進入凍結維護期，僅修問題。 | `docs/release-1.1.0.md`–`1.4.0.md`、`待辦總表-依模組.md` |
| **進行中／暫緩** | 圓桌結構化會審（`29-council-design.md` / `29a`） | ⬜ 未開始／暫緩 | 設計與第一期任務書（Claude＋Codex 盲寫、匿名互評、可選綜合、人工拍板）已定案，12/14 暫緩排程。 | `29-council-design.md`、`29a-council-phase1.md`、`待辦總表-依模組.md` |
| **進行中／暫緩** | F3 王冠（主導島記憶／代決／交接）、AI 隱藏上下文檢視、目標狀態（`/goal` 驗證迴圈）、右側唯讀 Git 分支卡 | ⬜ 未開始 | 列入 `待辦總表-依模組.md` P1／大項，尚未開工。 | `待辦總表-依模組.md` |
| **明確不做** | 手機 App、雲端／SSH、內建終端機、API Key 靜默備援／多帳號輪替、節點拖拉畫布、自動採用圓桌最高分 | —（不納入） | 持續維持原產品邊界。 | `00-spec.md` §3、§8、`29-council-design.md` §2 |

---

## 二、架構與效能優化建議

### 總覽優先級矩陣

| 優先級 | 編號 | 優化項目 | 影響 | 成本 | 核心依據路徑 |
|---:|---|---|---:|---:|---|
| **P0** | O1 | 消除渲染層主元件高頻重算與未記憶化全量掃描 | **高** | **低** | `src/renderer/main.tsx`、`src/renderer/view.ts`、`src/shared/history.ts` |
| **P1** | O2 | 拆分核心巨型檔案並解耦 `GroupChat` 重複協定層 | **高** | **中** | `src/renderer/main.tsx`、`src/main/service.ts`、`src/main/group-chat.ts` |
| **P1** | O3 | 降低主程序同步磁碟 I/O 與冷對話全量常駐記憶體 | **高** | **中** | `src/main/store.ts`、`src/main/limits.ts`、`src/main/inbox.ts` |
| **P1** | O4 | 收件匣「完成」卡去重覆蓋與雙軌卡住偵測 | **中** | **低** | `src/main/monitor.ts`、`src/shared/watch.ts` |
| **P1** | O5 | 補齊 macOS 浮窗 `NSPanel` 與游標輪詢模式 | **中** | **中** | `src/main/float.ts`、`coopland-briefs/15-build-macos.md` |
| **P2** | O6 | 通用化 Worktree 歸屬並解除依賴分工合併阻塞 | **中** | **中** | `src/main/worktree.ts`、`src/main/checkpoints.ts`、`src/main/verify.ts` |
| **P2** | O7 | 群聊程序保溫重用與 Codex 群聊工具瘦身 | **中** | **中** | `src/main/group-chat.ts`、`coopland-briefs/cli-samples/README.md` |
| **P2** | O8 | 同步規格基準、CLI 驗證版號與 `@types/node` | **低** | **低** | `package.json`、`docs/versions.md`、`src/shared/cli-versions.ts`、`src/main/collab-mcp.ts` |
| **P3** | O9 | 抽象 ACP 協定版本協商（預留 v2）與實測額度錯誤契約 | **中** | **中** | `src/main/providers/acp.ts`、`acp-turn.ts`、`coopland-briefs/research/acp-cheatsheet.md` |

---

### 詳細項目分析

#### 【P0】O1｜消除渲染層主元件高頻重算與未記憶化全量掃描
- **影響：高｜成本：低｜優先級：P0**
- **現況問題**：
  1. `src/renderer/main.tsx`（L326–336）在頂層 `App` 每 2 秒以 `setInterval` 更新 `now`，且 `useMemo(() => view(rows, now), [rows, now, ...])` 直接依賴 `now`——導致非島嶼總覽頁時，**每 2 秒及每次串流 delta 皆重跑整個對話的事件展開（`withMarkers` 排序）與卡片投影**。
  2. `src/renderer/main.tsx`（L647–649）在元件主體直接執行 `history(s).filter(r => r.thread === tid)`，未以 `useMemo` 包裝；每次打字（更新 `drafts`）、每 2 秒時鐘更新、每次事件推送都會觸發全串迴圈、`JSON.stringify` 簽章檢查與 `removedUsage` 合併過濾。
- **建議改法**：
  - 將 `view(rows)` 拆離與 `now` 相關的近 60 秒輸出速率計算（僅對活躍回合計算速率），避免靜止對話每 2 秒全量投影。
  - 為單串 `turnRows`／`costs` 提供僅掃描該 `tid` 的輕量函式並加上 `useMemo`，避免為了單一對話掃描全專案歷史。
  - 將 `drafts` 與輸入框狀態下沉至獨立子元件，避免每次鍵盤輸入重繪整個 `App` 樹。
- **依據檔案**：`src/renderer/main.tsx`、`src/renderer/view.ts`、`src/shared/history.ts`、`src/shared/ledger.ts`

#### 【P1】O2｜拆分核心巨型檔案並解耦 `GroupChat` 重複協定層
- **影響：高｜成本：中｜優先級：P1**
- **現況問題**：
  1. 隨 1.1–1.4 快速迭代，多個核心檔案已演變為單體巨檔：`src/renderer/main.tsx`（2,691 行）、`src/main/service.ts`（1,505 行）、`src/main/group-chat.ts`（1,044 行）、`src/main/task-engine.ts`（894 行）、`src/main/providers/claude.ts`（869 行）、`src/main/providers/codex.ts`（853 行）、`src/renderer/chat.css`（1,449 行）。
  2. `src/main/service.ts` 同時承擔程序池管理、Claude 閒置回收、模型／指令探測、檢查點前置排程、斜線指令路由、預算續跑與快照推送；`src/main/group-chat.ts` 則自行實作第二套 Claude／Codex／ACP 子程序啟動與 JSON-RPC 解析邏輯，與 `src/main/providers/` 重複維護。
- **建議改法**：
  - 主程序將 `Service` 按職責拆出 `ModelProbeStore`、`ProcessPool`（含 Claude 閒置／退休邏輯）與 `TurnDispatcher`；抽離最小化的子程序 JSON-RPC 傳輸元件供 `providers/` 與 `group-chat.ts` 共用。
  - 渲染層將 `App` 拆為 `AppShell`（導覽與全域狀態）、`ChatWorkspace`（對話、輸入框、卡片流）與 `Sidebar`（專案與串樹）。
- **依據檔案**：`src/renderer/main.tsx`、`src/main/service.ts`、`src/main/group-chat.ts`、`src/main/task-engine.ts`、`src/main/providers/claude.ts`、`src/main/providers/codex.ts`

#### 【P1】O3｜降低主程序同步磁碟 I/O 與冷對話全量常駐記憶體
- **影響：高｜成本：中｜優先級：P1**
- **現況問題**：
  1. `Store` 啟動時（`src/main/store.ts` L483–531）以同步 `fs.readFileSync` 一次載入並解析所有未刪除對話的 `threads/*.jsonl`，接著 `expire()`（L534–567）再同步逐行解析與重寫所有 `raw/*.jsonl`；隨著對話與歷史累積，冷啟動時間與記憶體占用會線性惡化。
  2. 每次事件寫入皆呼叫 `fs.appendFileSync`（L635），每次 `state.json`、`inbox.json`、`quota.json` 更新皆在 Electron 主執行緒同步執行全檔 `JSON.stringify`＋`writeFileSync`＋`renameSync`（`atomic()`）。
  3. `Limits.totals()`（`src/main/limits.ts` L255–258）在設有任務／分工預算時，於每一筆 `usage` 事件呼叫 `this.s.snapshot()` 重組快照物件；而主視窗啟動時 `Service.snapshot()` 亦一次透過 IPC 傳送所有對話的 `logs`。
- **建議改法**：
  - 維持 JSONL 只追加與原子寫檔契約，但為已封存／非活躍對話改採「啟動只建摘要索引（每串最新狀態、用量摘要）＋開啟時按需載入完整事件」的延遲載入架構。
  - `raw/*.jsonl` 過期清理延後至啟動後非同步排程（比照 `checkpoints.pruneAll` 的 60 秒後執行），並以 mtime／檔案開頭時間戳快篩，避免每次啟動重讀整檔。
  - `Limits.totals()` 直接讀取 `this.s.db.logs` 與 `this.s.db.state`，不再建構完整 `snapshot()`；高頻 `state.json`/`inbox.json` 寫入引入短時間寫入合併（coalescing）但維持關鍵節點（`turn.started`/`turn.ended`/刪除）立即落盤。
- **依據檔案**：`src/main/store.ts`、`src/main/service.ts`、`src/main/limits.ts`、`src/main/inbox.ts`、`src/shared/log-memory.ts`

#### 【P1】O4｜收件匣「完成」卡去重覆蓋與雙軌卡住偵測
- **影響：中｜成本：低｜優先級：P1**
- **現況問題**：
  1. `src/main/monitor.ts`（L157–168）在一般對話每次完成時以 `done:${thread}:${turn}` 新增收件匣項目，未關閉同一對話先前的 `done` 卡，長期使用會使收件匣膨脹（待辦總表已記錄耐久測試堆出大量「完成」卡）。
  2. `src/shared/watch.ts`（L179–208）僅依單一最後事件時間 `last` 與 `quietMinutes[effort]` 判定 `quiet`／`stuck`，未區分「子程序與傳輸連線仍活躍／正在等待工具」與「長期無任何實質進度」。
- **建議改法**：
  - 同一對話新增 `done` 收件匣項目時，先自動關閉該對話既有的未結 `done` 項目（僅保留最新一筆）。
  - 採雙軌健康判定：區分「程序／連線存活」與「回合實質進度」，並支援分階段提示（例如短靜默、工具長跑、疑似卡住），避免長思考或慢速測試造成誤報。
- **依據檔案**：`src/main/monitor.ts`、`src/main/inbox.ts`、`src/shared/watch.ts`、`coopland-briefs/待辦總表-依模組.md`

#### 【P1】O5｜補齊 macOS 浮窗 `NSPanel` 與游標輪詢模式
- **影響：中｜成本：中｜優先級：P1**
- **現況問題**：
  - `src/main/float.ts` 目前在 macOS 仍使用 `topLevel = 'floating'`（L11），未設 `type: 'panel'` 與 `acceptFirstMouse: true`（L56–72），且穿透模式仍仰賴 `setIgnoreMouseEvents(true, { forward: true })`（L79、182）——與 `15-build-macos.md` §4 明確規劃的 `NSPanel`、`status` 層級、以及 32ms 游標輪詢模式存在落差。在 macOS 透明無邊框視窗下，事件轉送與首次點擊焦點問題在未經真機驗證前風險偏高。
- **建議改法**：
  - 依 `15-build-macos.md` §4 補上 macOS 專屬視窗選項與 32ms 游標輪詢（僅在座標或內外狀態改變時傳送，並支援 `COOPLAND_FLOAT_POLL=1` 讓 Windows E2E 先行驗證該路徑）。
- **依據檔案**：`src/main/float.ts`、`coopland-briefs/15-build-macos.md`（§4）

#### 【P2】O6｜通用化 Worktree 歸屬並解除依賴分工合併阻塞
- **影響：中｜成本：中｜優先級：P2**
- **現況問題**：
  1. `src/main/worktree.ts`（L13–32）將工作區緊耦合於「任務分工（`Assignment`）」，無法直接支援「對話層級、用完即丟」的工作區（這是 `29-council-design.md` §6 讓 ACP 島安全參與唯讀評閱的必要基礎）。
  2. 具相依關係的隔離分工目前需等前項手動合併或移除工作區才能開工；此外 `src/main/checkpoints.ts`（L210–225、L259–266）計算重疊對話時線性掃描同工作區所有對話的全部事件；`src/main/verify.ts`（L71）在共用 `node_modules` 時將驗證退回全專案單線排隊。
- **建議改法**：
  - 將 `Worktrees` 拆出與 `Task`/`Assignment` 解耦的 `ephemeral` 工作區模式（綁定 `threadId`、無合併動作、結束自動清理）。
  - 支援依賴分工直接以前項工作區分支／快照作為起點，減少人工中途合併打斷。
  - 為每個工作區維護輕量級回合時間區間索引，取代 `checkpoints.ts` 每次 diff 時全量掃描全部對話日誌。
- **依據檔案**：`src/main/worktree.ts`、`src/main/checkpoints.ts`、`src/main/verify.ts`、`coopland-briefs/29-council-design.md`（§6）、`coopland-briefs/待辦總表-依模組.md`

#### 【P2】O7｜群聊程序保溫重用與 Codex 群聊工具瘦身
- **影響：中｜成本：中｜優先級：P2**
- **現況問題**：
  - `src/main/group-chat.ts`（L106–293）每次成員發言皆新開並結束一次 CLI 程序，不僅重複承擔冷啟動延遲（Codex `app-server` 實測啟動 11–17 秒），且 Codex 群聊執行緒仍攜帶用不到的內建工具定義（待辦總表指出關掉可省約 4,700 token／句）。
- **建議改法**：
  - 優先關閉 Codex 群聊成員不需要的內建工具定義以立即降低每句 token 開銷；後續視使用頻率再評估短時閒置保溫（例如 2–5 分鐘自動回收）。
- **依據檔案**：`src/main/group-chat.ts`、`coopland-briefs/cli-samples/README.md`（L27）、`coopland-briefs/待辦總表-依模組.md`

#### 【P2】O8｜同步規格基準、CLI 驗證版號與 `@types/node`
- **影響：低｜成本：低｜優先級：P2**
- **現況問題**：
  - 實作已超前文件與基準元資料：`00-spec.md` §4 仍寫 Node 18.16.0 與 5 種語言；`package.json` 的 `@types/node` 仍鎖在 `18.19.67` 而實際基準已為 Node 24.23.0；`src/shared/cli-versions.ts` 的 `verifiedCli` 仍停在 Codex `0.169.0-alpha.11.1` 與 `dsh` `0.0.1`，導致新版真實 CLI 持續顯示「版本較新」提醒；`src/main/collab-mcp.ts` L26 註解仍為舊估算（7–9k）。
- **建議改法**：
  - 重錄新版 Codex／dsh 去識別化樣本並更新 `verifiedCli`；將 `00-spec.md` §4 補記至現行 Node 24 與 8 語系基準，並評估將 `@types/node` 對齊 Node 24（同步更新 `docs/versions.md`）。
- **依據檔案**：`coopland-briefs/00-spec.md`、`package.json`、`docs/versions.md`、`src/shared/cli-versions.ts`、`src/main/collab-mcp.ts`、`coopland-briefs/待辦總表-依模組.md`

#### 【P3】O9｜預留 ACP v2 協定協商層與實測 ACP 額度錯誤契約
- **影響：中｜成本：中｜優先級：P3**
- **現況問題**：
  - `src/main/providers/acp.ts`（L120、128）目前僅接受 `protocolVersion === 1`；依 `research/acp-cheatsheet.md`，ACP v2 的完成語意與 v1 相反（`session/prompt` 回覆只代表已接受，須改看 `state_update` 的 `idle` 與 `stopReason`），若上游 CLI 切換預設版本，現行單一解碼路徑將無法相容。
  - 同一檔案 L429–434 的撞額度正則仍標記「未驗證（僅有假供應者案例）」。
- **建議改法**：
  - 將 `acp.ts` 的訊息解碼抽成依 `protocolVersion` 分派的策略介面（先保留 v1，待上游穩定再接 v2 分支），並於真機遇到 ACP 額度上限時補錄去識別化錯誤樣本驗證正則。
- **依據檔案**：`src/main/providers/acp.ts`、`src/main/providers/acp-turn.ts`、`coopland-briefs/research/acp-cheatsheet.md`

---

## 三、未來演進方向（5 個核心方向）

### 方向 1：結構化多島決策與分階段任務（圓桌 29 ＋ F3 王冠整合）
- **要解決的問題**：
  - 目前的「協作 › 會審」僅靠提示詞讓主對話自行派工與轉述，缺乏真正的盲寫獨立性、匿名互評、結構化反對理由、事前花費預估與人工決策留痕；大型專案亦缺乏「階段小結 → 清空舊脈絡審查 → 下一階段分工」的長程工作流，以及主導島跨回合記憶與交接機制（F3 王冠）。
- **前置條件**：
  1. 確認圓桌第一期（`29a-council-phase1.md`，先支援 Claude＋Codex）與 F3 王冠的介面邊界與命名（例如「交接」與「委派」區分、弱模型代決範圍）。
  2. 完成 O6 的「對話層級丟棄式工作區」，才能在第一之二期安全納入 Antigravity／DeepSeek。
  3. 獨立持久化檔案 `council.json`（不污染 `state.json`）與沿用 `prediction()` 事前估算。
- **主要風險**：
  - **Token 成本放大**：盲寫＋新對話互評＋可選綜合會使單一問題消耗倍增，若缺少嚴格預算上限與預設低思考等級，容易快速吃滿訂閱視窗。
  - **流程過重**：若入口與操作步驟過多，日常小問題反而不會啟用；須堅守「不作節點畫布、人工拍板、結果可追溯」原則。

### 方向 2：ACP 島一等公民化（本地權限策略、安全隔離與 v2 準備）
- **要解決的問題**：
  - 目前 Claude／Codex 與 ACP 島（Antigravity、DeepSeek 及更多 ACP agent）之間存在明顯能力斷層：ACP 無法保證唯讀、非 Turbo 下缺少「本串一般命令都允許」、無法自動續跑、部分 CLI 不回報正式 token（如 `dsh`），導致協調者與使用者在多島協作中被迫迴避將掃描或長任務交給 ACP 島。
- **前置條件**：
  1. 實作碼嶼側的「ACP 本串一般命令都允許」策略（複用既有的 `approval-class.ts` 危險命令攔截規則，危險指令仍強制詢問）。
  2. 通用化丟棄式工作區（O6），以作業系統目錄隔離補償 ACP 缺少原生唯讀沙箱的限制。
  3. 實機補齊 ACP 撞額度錯誤樣本，並於協定層預留 ACP v2 協商介面（O9）。
- **主要風險**：
  - **CLI 差異與上游變動**：各家 ACP 實作對 `configOptions`、工具回報、子代理權限（例如 `dsh` 子代理直接拒權不回傳碼嶼）落差極大，過度針對單一 CLI 特化會增加維護負擔。
  - **條款與配額邊界**：Antigravity 的第三方 ACP 條款頁面無修訂日期，且不可觸碰憑證或繞過官方 runtime，任何配額與驗證異常都必須採保守降級。

### 方向 3：透明化工作台與可驗證目標迴圈（上下文檢視、Git 狀態、`/goal` 迴圈）
- **要解決的問題**：
  - 隨碼嶼功能增加（協作 MCP 工具、附加資料夾、接手說明、人設等），使用者越來越難直覺判斷「這段對話除了我的話之外，碼嶼額外塞了多少隱藏內容與 token」；同時在實作過程中缺乏常駐的 Git 分支／未提交數概覽，以及「單一對話自動做到驗證指令通過為止」的可控目標迴圈（受限於次數與預算上限）。
- **前置條件**：
  1. 盤點所有由碼嶼主動注入的提示片段與 MCP 工具定義大小，提供純唯讀的「AI 實際收到內容」檢視面板（不額外呼叫模型）。
  2. 基於 `--no-optional-locks` 實作右側唯讀 Git 分支狀態卡（分支名、未提交檔數、領先／落後數，按工作區分列）。
  3. 串接既有的專案驗證命令（`src/main/verify.ts`）與預算上限（`src/main/limits.ts`），設計具備硬性次數／預算熔斷的目標迴圈模式。
- **主要風險**：
  - **自動迴圈失控耗盡額度**：若驗證命令本身存在環境錯誤或隨機失敗，無上限重試會燒光額度，必須預設低重試次數並結合繞圈偵測（O4）自動停機。
  - **介面資訊過載**：對話頁已有檔案面板、工作面板、用量條，新增分支卡與隱藏上下文檢視須收斂在側欄／彈窗中，避免壓縮主對話閱讀空間。

### 方向 4：跨平台正式發佈與信任基礎建設（macOS 真機落地、簽章與更新）
- **要解決的問題**：
  - 目前 Windows 與 macOS 兩端皆未簽章、無自動更新，首次安裝會遇到 SmartScreen／Gatekeeper 阻擋；macOS 版至今僅通過 GitHub Actions 建置與假供應者 E2E，尚未在實體 Mac 驗證浮窗、通知、全螢幕行為與真實 CLI 運作，距離「可放心推薦給外部使用者」仍有最後一哩路。
- **前置條件**：
  1. 完成 O5（macOS `NSPanel`＋游標輪詢），並安排實體 Mac 實測清單（焦點搶奪、全螢幕 Space 顯示、ad-hoc 通知限制、登入 shell `PATH`、真實 Claude／Codex／agy 執行）。
  2. 決定是否投入外部發佈成本（Apple Developer ID 簽章與公證、Windows 程式碼簽章，以及輕量版本檢查／更新提醒機制）。
- **主要風險**：
  - **持續費用與維運成本**：Apple Developer 帳號年費與 Windows 簽章憑證皆屬固定成本；若使用者定位仍偏向單人自用與小圈分享，過早引入完整自動更新器（如 Squirrel/electron-updater）反而增加安全面與打包複雜度。

### 方向 5：按需開啟的共用外掛工具層（MCP 生態與瀏覽器能力）
- **要解決的問題**：
  - 四家 CLI 的內建能力並不對稱（例如網頁操作、前端畫面驗證目前各家支援不一）；透過碼嶼既有的本機 MCP 伺服器與開關架構，有機會以「按專案／按島開關、預設關閉」的方式為所有島提供一致的外部工具（例如瀏覽器自動化工具）。
- **前置條件**：
  1. 確認實際工作流確有跨島操作網頁／驗證前端的需求（避免為低頻場景增加維護面）。
  2. 完成方向 3 的「隱藏上下文與 token 成本檢視」，讓使用者清楚看見開啟某項 MCP 工具每次請求會增加多少固定 token 開銷。
  3. 建立高風險網頁動作（送出表單、登入、付款等）的專屬批准規則，且不強制下載數百 MB 額外瀏覽器元件（優先複用本機 Chrome／Edge）。
- **主要風險**：
  - **固定 token 稅**：每掛載一組 MCP 工具，其 schema 會在每一輪對話重複計費，若預設開啟會全面拉高所有任務成本。
  - **安全與副作用擴大**：瀏覽器操作會接觸使用者登入態或外部網站，必須嚴守預設關閉與顯式授權原則。

---

## 四、建議下一步（最多 5 點）

1. **立即止血效能熱點（P0／低成本）**：先修正 `src/renderer/main.tsx` 的每 2 秒全量 `view()` 重算與無記憶化 `history(s)` 掃描（O1），並同步收掉收件匣「同串累積多張完成卡」問題（O4 前半段），立即改善長對話與長時間掛機的流暢度。
2. **補齊日常最高頻的可靠性與體驗缺口（P1）**：依序落地 ① **ACP 島的「本串一般命令都允許」**（大幅降低非 Turbo 下 Antigravity／DeepSeek 的批准摩擦）、② **雙軌卡住偵測**（區分存活與進度）、③ **重錄新版 CLI 樣本以更新 `verifiedCli` 並對齊規格文件**（O8）。
3. **完成模組拆分與儲存層解耦，為大功能鋪路（P1）**：先將 `src/renderer/main.tsx`（2,691 行）與 `src/main/service.ts`（1,505 行）做一輪最小侵入式的職責拆分，並把 `Limits.totals()` 脫離 `snapshot()`、將 `raw` 清理改非同步（O2、O3），避免在既有巨檔上繼續疊加圓桌與王冠功能。
4. **排程重啟「圓桌＋丟棄式工作區」最小閉環（P1–P2）**：待待辦重排確認後，先抽離對話層級丟棄式工作區（O6），再推進 `29a-council-phase1.md`（盲寫＋匿名互評＋人工拍板）與「AI 隱藏上下文檢視」，讓多島協作從「提示詞技巧」升級為「可控、可估價、可留痕」的核心護城河。
5. **收斂 macOS 預覽版差距（P1–P2）**：先在 Windows 補齊 `src/main/float.ts` 的 `NSPanel` 選項與 `COOPLAND_FLOAT_POLL=1` 游標輪詢 E2E（O5），待未來取得實體 Mac 測試機會時即可直接完成真機驗收，再決定是否投入簽章與公證。

---

## 本次使用測試觀察

本次以 **Antigravity ACP 島** 身分，在碼嶼的任務分工機制下實際完成本份調查報告，直接體驗到以下五點關鍵觀察：

1. **工具能力與協調者假設出現落差（本次最大摩擦）**：
   - 任務書要求「`src/` 中的 `TODO` 或 `FIXME`：用搜尋工具找，不用命令」，顯然假設 ACP 島像 Claude Code 一樣具備獨立的 `Grep`／`Glob`／`ListDir` 唯讀工具。
   - 然而在實際 ACP 執行期（包含內建 `research` 子代理），可用的檔案工具只有 `read_file`、`write_file`、`edit_file` 與 `run_command`，且 `read_file` 拒絕讀取資料夾。在嚴格遵守「不執行任何命令」的前提下，完全無法列舉資料夾或執行全文搜尋，只能靠已知路徑、文件交叉引用與 TypeScript `import` 圖譜逐檔追查；這導致 `coopland-briefs/28-ui-colors-*.md` 的確切檔名與全倉 `TODO`/`FIXME` 無法 100% 窮舉，必須誠實標註盤點邊界。
2. **「每條命令都要批准」導致唯讀探索全面受阻**：
   - 因非 Turbo 的 ACP 島無法區分唯讀指令與寫入指令，任務書為了避免打斷使用者而直接禁止所有命令。這在實戰中放大了「無獨立搜尋工具」的短板，直接印證了待辦總表中 **P1「ACP 島的本串一般命令都允許」**（或唯讀探索白名單）對實際生產力的關鍵價值。
3. **純讀檔流程極為順暢，平行度佳**：
   - `read_file` 全程免批准且可一次平行讀取十餘份文件與原始碼，上下文建立速度很快；寫檔建立最終產出同樣直接俐落。
4. **附加資料夾自動告知機制有效運作**：
   - 本回合開頭自動收到碼嶼透過 `extraNotice` 注入的額外專案資料夾清單（對應 `src/main/providers/acp.ts` L388），讓 ACP 島不需向使用者反問路徑即可跨資料夾查證 `coopland-briefs` 與 `coopland`。不過此系統前綴與專案內 `AGENTS.md` 的讀寫範圍規則並存時，若兩者清單不完全一致，agent 仍需自行比對並以任務書為準。
5. **對碼嶼任務派工與協調者的具體啟發**：
   - 1.4.0 讓協調者知道「Antigravity／DeepSeek 每個命令都要批准，因此唯讀掃描優先派給其他島」是非常正確的實務判斷。
   - 進一步建議：未來若仍需指派「全倉盤點／跨檔搜尋」類任務給 ACP 島，應在任務書中直接附上目錄檔案清單，或在該任務提供安全可放行的唯讀指令權限；反之，若任務邊界清晰且目標檔案明確（如規格比對、架構審計、定點修改），ACP 島的讀寫體驗已經相當穩定可用。
