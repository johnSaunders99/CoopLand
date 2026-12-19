# R1｜換島接手保留 Turbo，送出前看得到完整交接

2026-12-19 · 碼嶼 CoopLand 1.4.0 · `E:\ClaudeProjects\coopland-chat`

**原分工已授權完全存取或 Turbo，交給支援 Turbo 的 ACP 島時，不必重新逐項批准。** 在兩條假供應者接力路徑中，接手島各提出兩次可單次允許的請求，四次均自動批准，沒有出現人工批准請求。這是模擬結果，不代表所有供應者都能無人值守。

| 優先級 | 使用者遇到的問題 | 這次的結果 |
| --- | --- | --- |
| P1 | 規劃開了 Turbo，接力後又得守著電腦 | 確認畫面顯示「逐項詢問／Turbo」。能沿用就沿用；不能沿用時說明原因。 |
| P1 | 換島可能讓唯讀分工取得寫入權 | 只能選能維持唯讀的島。直接向主程序送出升權要求也會被拒絕。 |
| P1 | 預覽看不到接手者實際收到的路徑 | 可編輯摘要下方另列唯讀附錄。改寫正文不會丟失寫入區、交付物或可辨識的回報路徑。 |
| P1 | 額外資料夾已有成品，預覽卻顯示缺檔，檔案總管也無法顯示 | 兩個入口都以該專案目前登記的資料夾為準。撤銷登記或連結指向外部時不放行。 |

## 決定

### 接手看原分工，不看目標島的預設授權

| 原權限 | 目標為 ACP | 目標為 Codex／Claude |
| --- | --- | --- |
| 完全存取（非 ACP 的 `full`） | Turbo | 完全存取 |
| Turbo（ACP 的 `full`） | Turbo，優先找另一座 ACP 島 | 預選逐項詢問並提示；完全存取須另選 |
| 逐項詢問 | 逐項詢問 | 逐項詢問 |
| 唯讀 | 不可選；ACP 無法保證唯讀 | 唯讀，鎖定權限 |

- **同一個值不代表同一種授權。** ACP 的 Turbo 是碼嶼替使用者回答批准請求，不等於其他島的原生完全存取。確認時切到不支援 Turbo 的島，會看到「這座島不支援『Turbo』，已改為『逐項詢問』」的提示；尚未送出就切回 ACP，會恢復 Turbo。若使用者主動改成逐項詢問，則尊重改選。
- 目前三種供應者都接受 `full`，但只有 ACP 提供 Turbo。沿用 `planChoices` 的支援清單；若清單不含 `full`，一樣退回 `ask`。唯讀不是這條規則的例外放行項目，因為降成 `ask` 反而會擴權。
- 保留既有批准安全限制：`src/main/providers/acp.ts:216–234` 只代答有 `allow_once` 的請求。若只有永久允許等選項，仍須人決定。不把 Turbo 當成 ACP 協定的 mode 送出。
- `src/shared/types.ts:13–36,301` 的接力草稿新增 `access`（想保留的權限）與 `appendix`（固定附錄），`text` 仍是完整訊息。初次預覽及切島共用 `relayOptions`。原有 IPC 名稱、參數與儲存格式不變，`src/preload/index.ts:20,88–89` 已直接轉送，不需修改。

### 預覽與檔案總管

- 預覽和派送使用同一個 `assignmentHandoff`（`src/main/tasks-relay.ts:31`、`src/main/task-engine.ts:338`）。確認畫面拆開正文與固定附錄；貼回相同附錄、在附錄後加註或前一回覆複述附錄時，只保留一份核准的附錄。沒有分工路徑的一般對話不加空附錄。回報路徑仍沿用既有辨識規則，不會替自由文字中提及的路徑新增授權。
- 預覽把當下的 `project.extra` 傳給 `inspectFile`，重用 `src/main/task-engine.ts:95–138` 的逐層連結與原生 realpath 檢查。若預覽後才撤銷登記，派送仍會重查；若在建立新嘗試前被拒，不會留下改過的島或權限。
- 顯示檔案時，相對路徑仍在目前工作區解析。工作區外只接受符合本專案登記根目錄的絕對路徑；用 `taskPath` 核對完整路徑區段，再檢查登記根目錄沒有被換成指向別處的連結。最後沿用 `src/main/reveal.ts:15–50` 檢查真實位置、拒絕捷徑、處理檔案消失時的上層目錄。只在檔案總管顯示，不執行檔案。這是查詢當下的檢查，不是持續鎖定檔案系統。

### 開工定位

開工前核對過兩份前次回報和實際檔案，派工所列行號無偏移。下表右欄為本次修改後的位置。

| 入口 | 修改前 | 修改後 |
| --- | --- | --- |
| `src/main/relay.ts` | 215 草稿、232–234 檔案、242 固定 ask | 217–233 原權限；237–262 路徑；263–294 草稿；295–325 送出把關 |
| `src/renderer/quota.tsx` | 242 切島重設、270 隱藏選單 | 220–346 切島、權限、提示及附錄 |
| `src/main/index.ts` | 432–439 顯示檔案 | 431–438 使用目前對話的檔案範圍 |
| `src/shared/i18n/` | 原先拒絕訊息只提專案資料夾 | 八語同步更新 `flow.outside`，新增 `relay.fallbackAsk`、`relay.readOnlyRequired` |

## 驗證

在上述專案根目錄，以 Node 24.23.0 和既有依賴執行，測試資料與供應者均隔離。

| 指令 | 實測結果 |
| --- | --- |
| `npm run l10n` | 2/2 通過，八語零錯誤 |
| `npm test -- test/unit/relay-chain.test.ts test/unit/quota-nav.test.ts test/unit/task-handoff.test.ts test/unit/reveal-extra.test.ts` | 4 個檔案、25/25 通過；後續增加複述附錄的斷言也在下列全套測試通過 |
| `npm test` | **80 個檔案、756/756 通過**，407.27 秒 |
| `npm run build` | 結束碼 0；TypeScript、主程序、preload、renderer 均通過。核對 `out/main/index.js` 內的 `threadFiles` 呼叫點、`out/renderer/assets/index-B5OF8Qe-.js` 內的 `RelayForm` 及兩端的 `relayOptions` |

- `test/unit/relay-chain.test.ts:73–124`：實際走派工、失敗、預覽、接手；兩種來源各驗證兩筆 `permission.auto`、零筆 `approval.requested`。另測降級、目標預設不提權、唯讀拒絕繞過畫面直接升權。
- `test/unit/quota-nav.test.ts:30–74`：React 靜態渲染確認選單、選中值、降級提示、切回恢復、唯讀禁用項及固定附錄。
- `test/unit/task-handoff.test.ts:17–135`：連續三次接力逐字比對預覽、重寫正文、附錄後加註與實際訊息；另測即時登記、接合點跳出、撤銷後拒絕且不改動原分工。
- `test/unit/reveal-extra.test.ts:40–檔尾`：允許專案、工作區及已登記的額外路徑；拒絕跨專案借權、相鄰同前綴、路徑跳出、捷徑、替代資料流、接合點與遭替換的登記根目錄。以 Windows 目錄接合點和獨立資料夾模擬工作區。
- 暫存沿用 `.cache/test/`、`.cache/vite/` 和 `.npm/cache/`。結束時 `relay-chain-*`、`task-handoff-*`、`reveal-extra-*` 殘留資料夾共 0 個，未另建任務暫存。
- **未驗證：** 未啟動 Electron、未呼叫真實模型、未執行 E2E，沒有真人點擊、檔案總管實際選取或螢幕截圖證據。

## 大版本發布前的 E2E 案例（未執行）

寫入清單不含 `test/e2e/`，故下列案例保留在本回報，尚未加入測試探索。已在記憶體內將案例接到 `test/e2e/m4.spec.ts`，以專案 TypeScript 設定檢查該檔，診斷數 0。請總監取得該檔寫入權後附加，沿用原檔的 `open`、`row` 與假供應者，於沙盒外執行。

<details>
<summary>展開 Playwright 案例：模擬額度暫停 → 切島降級及恢復 → 改寫摘要 → 自動批准 → 撤銷資料夾</summary>

```ts
test('R1：接手保留 Turbo、附錄與額外資料夾', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    const extra = fs.realpathSync.native(path.join(root, 'extra'));
    const file = path.join(extra, 'report.md');
    fs.writeFileSync(file, 'ready');
    const { native, target, project } = await p.evaluate(async ({ extra, file }) => {
        const api = window.coop, cfg = (await api.snapshot()).settings;
        cfg.checkpoints.enabled = false;
        const first = cfg.islands[0];
        const a = { ...first, id: crypto.randomUUID(), name: 'A', provider: 'acp' as const, args: ['acp'] };
        const b = { ...a, id: crypto.randomUUID(), name: 'B' };
        cfg.islands.push(a, b);
        await api.settings(cfg);
        const project = (await api.project())!;
        await api.projectExtra(project, [extra]);
        const task = (await api.task({ op: 'create', project, title: 'R1', goal: 'Check' })) as string;
        await api.task({ op: 'draft', task, assignments: [{
            key: 'R', title: 'Report', island: a.id, brief: '[[fake:limit]]', effort: 'low',
            permission: 'full', writeScope: [file], deliverables: [file], dependsOn: [], gate: 'auto',
        }] });
        await api.task({ op: 'approve', task });
        return { native: first.id, target: b.id, project };
    }, { extra, file });
    await p.locator('.inboxlink').click();
    await row(p, 'limit').getByRole('button', { name: '接力', exact: true }).click();
    const form = p.locator('dialog.m4dialog'), island = form.getByLabel('目標島');
    const access = form.getByLabel('權限', { exact: true });
    await expect(island).toHaveValue(target);
    await expect(access).toHaveValue('full');
    await island.selectOption(native);
    await expect(access).toHaveValue('ask');
    await expect(form.getByRole('status')).toContainText('不支援「Turbo」');
    await island.selectOption(target);
    await expect(access).toHaveValue('full');
    await access.selectOption('ask');
    await access.selectOption('full');
    const body = form.getByLabel('交接摘要');
    await expect(body).toHaveValue(/report\.md（存在/);
    const appendix = await form.locator('textarea[readonly]').inputValue();
    expect(appendix).toMatch(/writeScope[\s\S]+deliverables[\s\S]+回報路徑/);
    const edit = '[[fake:twice]] Check again';
    await body.fill(edit);
    await form.getByRole('button', { name: '送出接力' }).click();
    await expect.poll(() => p.evaluate(async () => {
        const s = await window.coop.snapshot(), dest = s.state.threads.find(t => t.relayFrom);
        if (!dest) return null;
        const events = s.logs[dest.id] ?? [];
        return {
            permission: dest.options.permission,
            sent: events.find(e => e.kind === 'message.done' && e.data.auto === 'relay')?.data.text,
            auto: events.filter(e => e.kind === 'permission.auto').length,
            asked: events.some(e => e.kind === 'approval.requested'),
        };
    })).toEqual({ permission: 'full', sent: edit + '\n\n' + appendix, auto: 2, asked: false });
    const reveal = () => p.evaluate(async file => {
        const api = window.coop, dest = (await api.snapshot()).state.threads.find(t => t.relayFrom)!;
        return api.reveal(dest.id, file);
    }, file);
    await expect(reveal()).resolves.toEqual({ revealed: 'file' });
    await p.evaluate(project => window.coop.projectExtra(project, []), project);
    await expect(reveal()).rejects.toThrow();
});
```

</details>

## 本次使用測試觀察

1. **P1｜不要把「換島看看」當成改權限。** 原本切到 ACP 就丟掉先前選擇。這次把想保留的權限和目前可用的權限分開，讓使用者在送出前比較不同島，不會因為切換一次就需要手動復原。
2. **P1｜接力被拒，原分工也要留在原狀。** 測試預覽後撤銷資料夾時，發現原流程在派送檢查之前就改寫分工設定。現在若未建立新嘗試便被拒絕，會還原原本設定，避免使用者下次看到錯誤的接手島或權限。
3. **P2｜仍需人工批准時，最有用的是原因。** 這次已說明換島造成的降級。若後續試用仍出現 Turbo 下的批准卡，建議先區分供應者是否提供單次允許，再決定是否補上卡片提示；不要自動改選永久允許。
