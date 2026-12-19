# R2｜整輪切換 Turbo，編輯時就能看出路徑有沒有登記

2026-12-19 · 碼嶼 CoopLand 1.4.0 · `E:\ClaudeProjects\coopland-chat` · 接續 [R1](39-relay-turbo-report.md)、[N1](34-planner-access-report.md)

**不用再逐列開 Turbo。** 在「分工草案」上方選「本輪分工權限 → Turbo」，看過會變更的數量和授權內容，再按「確認」。這一步只改草案；仍可逐列調整，最後照常儲存或核准。

| 優先級 | 原本的問題 | 本次結果 |
| --- | --- | --- |
| P1｜授權 | 多座島需要逐一設定，且同一個 `full` 在不同島上代表不同授權 | 一次選擇，確認前分列 ACP 的 **Turbo** 與其他島的 **完全存取**。取消不改，唯讀不升權。 |
| P1｜路徑 | 未登記的絕對路徑要等儲存才發現 | 寫入區、交付物都即時對照本專案的附加資料夾。錯誤仍可存成草案，但不能核准或送出變更。 |
| P2｜交付物 | 變更登記後，看板可能仍顯示舊的檔案狀態 | 重新查詢總表和已開啟的分工詳情。新結果回來前不沿用其他路徑的結果，也不接收已過期的查詢。 |

### 一次操作會改到誰？

以下是 React 模擬操作的 **5 項草案**，不是實際使用者統計。第一次選 Turbo 後取消，5 項維持原樣。再次選擇，確認畫面顯示 **3 項**，其中 Turbo 1 項、完全存取 2 項，並提示「會自動批准檔案修改和指令」。

| 分工 | 按確認前 | 按確認後 | 逐列調整再儲存 |
| --- | --- | --- | --- |
| A · ACP | 逐項詢問 | **Turbo** | Turbo |
| B · Codex | 逐項詢問 | **完全存取** | 手動改回逐項詢問 |
| C · Claude | 唯讀 | 唯讀 | 唯讀 |
| D · Claude | 逐項詢問 | **完全存取** | 完全存取 |
| E · ACP，未勾選 | 逐項詢問 | 逐項詢問 | 留在草案，若不勾選則核准時排除 |

## 決定

- **單次套用，不設永久預設。** 預設「維持原設定」不改任何列；「逐項詢問」將符合條件的列改為 `ask`。「Turbo」需先確認才改為 `full`，已是目標權限的列不計入影響數量。變更勾選範圍或修改任一列後，選單回到「維持原設定」，不會撤銷已套用的值。新分工不繼承批次授權，後續輪次與協調者也不受影響。
- **兩種勾選的用途不同。** 初次草案沿用原有派工勾選與依賴連動。已核准任務的「編輯分工」及「下一輪分工」原本沒有勾選，現在可勾選要調整權限的列，預設勾選可調整的分工；取消勾選不會刪除分工或取消派工。只要有過嘗試，無論執行中、失敗或已結束，都不能再整批修改。
- **權限邊界。** ACP 的 Turbo 由碼嶼代答符合條件的單次允許請求，不是供應者原生模式，也不保證所有請求都免確認。非 ACP 的 `full` 是原生完全存取。將 Turbo 列改派到非 ACP 島會先回到逐項詢問，不把授權自動轉成完全存取。唯讀列須先手動改權限，才能選不支援唯讀的島。
- **權限和路徑仍由主程序把關。** 沒有新增 IPC、儲存欄位或派工操作。編輯時查路徑格式和登記範圍；檔案真實位置、目錄接合點等仍由主程序檢查。撤銷登記後，原封不動的已開始列保留歷史路徑與依賴，不阻擋下一輪；新列及再次派工仍須符合現有登記。

## 實作與驗證

| 入口 | 可重現的檢查 |
| --- | --- |
| `src/renderer/task-page.tsx:131–396`、`:871–907` | 權限選單、確認與勾選、切島防升權；仍由原本的 `save` 送出逐列結果。 |
| `src/shared/tasks.ts:321–370`、`src/main/task-engine.ts:940–978` | `batchAccess` 以 `planChoices` 算出預覽與套用列。兩端共用 `startedAssignments` 及 `validationRows`；主程序先拒絕竄改歷史，再執行 `validate`。 |
| `src/renderer/task-page.tsx:752–820`、`:950–975`、`:1688` | 即時傳入目前專案的 `extra`，不沿用過期的未登記錯誤。交付物依專案根目錄、附加資料夾和交付路徑的內容更新，並保留原有的狀態更新。 |
| `src/shared/i18n/zh-TW.ts:928–935` 及同目錄 `{zh-CN,en,fr,de,es,ja,ko}.ts` | 八語同步新增 `task.batch*` 標籤、範圍提示、勾選說明、確認數量及警示。 |
| `test/unit/task-batch-access.test.ts:79–檔尾` | 6 項：混合島及排除條件、畫面預設值與確認數量、儲存重讀和派工值、編輯期間開始的分工及主程序拒絕改寫、無效值、未儲存路徑。 |
| `test/unit/task-paths.test.ts:199–216,305–335` | 撤銷再登記、保留實際檔案錯誤、已鎖定歷史不妨礙新增依賴，且不能借用舊授權。 |

在專案根目錄使用 Node 24.23.0、現有依賴與隔離的測試目錄執行：

| 指令 | 結果 |
| --- | --- |
| `npm run l10n` | 2/2，八語零錯誤 |
| `npm test -- test/unit/task-batch-access.test.ts test/unit/task-paths.test.ts test/unit/m2b.test.ts test/unit/task-planner-prompt.test.ts` | 4 個檔案，33/33 通過 |
| `npm test` | **81 個檔案、763/763 通過**，416.04 秒 |
| `npm run build` | 結束碼 0，TypeScript、主程序、preload 和 renderer 建置通過。核對 `out/main/index.js:19445–19457` 的歷史列檢查與 `out/renderer/assets/index-J5ICerK4.js:44694,45224,45317` 的批次控制、即時驗證及快取條件。 |

另在記憶體中用 `test/unit/task-board-nav.test.ts` 的簡易 DOM 主機掛載實際 `TaskPage`，以 React 事件模擬改選、取消、確認、逐列例外和切島。模擬一項分工在確認框開啟期間開始，顯示數量由 2 降到 1，儲存只變更剩下一項。模擬交付物查詢時，同內容新快照沒有重查；撤銷、重新登記及再次撤銷各重查一次，舊的延遲回覆未覆蓋新結果。此為補充元件驗證，未加入測試探索；下方案例提供桌面重現步驟。

- 暫存：沿用 `.npm/cache/`、`.cache/vite/`、`.cache/test/`，新增測試目錄前綴為 `task-batch-`。結束後 `task-batch-*`、`task-paths-*` 殘留資料夾共 0 個，未另建任務暫存資料夾。
- **未驗證：** 未啟動 Electron、未執行 E2E、未呼叫真實模型。沒有實機點擊、截圖或真人節省時間的量測。

## 發布前 E2E 案例（未執行）

派工寫入清單不含 `test/e2e/`，因此把可直接附加到 `test/e2e/m2.spec.ts` 的案例放在這裡。已在記憶體中附加到該檔，以專案的 TypeScript 設定檢查，診斷數 0。此案例沿用檔內的 `session`、`card`、假供應者和測試專案；請總監在取得該檔寫入權後，於沙盒外執行。

<details>
<summary>展開 Playwright 案例：取消、核准、重開、附加資料夾撤銷與恢復、編輯未開始的分工</summary>

```ts
test('R2：本輪授權、逐列例外與附加資料夾', async ({ desktop }) => {
    await session(desktop, async (p, root) => {
        const extra = fs.realpathSync.native(path.join(root, 'extra'));
        const file = path.join(extra, 'R2.md');
        fs.writeFileSync(file, 'ok');
        const ids = await p.evaluate(async ({ extra, file }) => {
            const api = window.coop, cfg = (await api.snapshot()).settings;
            cfg.checkpoints.enabled = false;
            const [codex, claude] = cfg.islands;
            const acp = { ...codex, id: crypto.randomUUID(), name: 'A', provider: 'acp' as const, args: ['acp'] };
            cfg.islands.push(acp);
            await api.settings(cfg);
            const project = (await api.project())!;
            await api.projectExtra(project, [extra]);
            const task = (await api.task({
                op: 'create', project, title: 'R2', goal: 'Check', island: codex.id, permission: 'ask',
            }))!;
            await api.task({
                op: 'settings', task, title: 'R2', autoDispatch: false, reportToCoordinator: false,
                maxParallel: 2,
            });
            await api.task({
                op: 'draft', task,
                assignments: [acp, codex, claude, claude, acp].map(({ id }, i) => ({
                    key: 'ABCDE'[i], title: 'Check', brief: 'Check', island: id,
                    effort: 'low', permission: i === 2 ? 'read' as const : 'ask' as const,
                    gate: 'auto' as const, dependsOn: [],
                    writeScope: i === 1 ? [file] : [], deliverables: i === 1 ? [file] : [],
                })),
            });
            return { task, project };
        }, { extra, file });
        const open = () => p.locator('.tasknav').getByRole('button', { name: /● R2/ }).click();
        const state = () => p.evaluate(async id =>
            (await window.coop.snapshot()).state.tasks.find(t => t.id === id)!, ids.task);
        const batch = p.getByTestId('batch-access');
        const dialog = p.getByRole('dialog', { name: '本輪分工權限' });
        const confirm = dialog.getByRole('button', { name: '確認', exact: true });
        const row = (i: number) => p.locator('.editcards fieldset').nth(i);
        const access = (i: number) => row(i).getByLabel('權限', { exact: true });
        await open();
        await expect(batch).toHaveValue('keep');
        await p.getByLabel('派工 E').uncheck();
        await batch.selectOption('full');
        await expect(dialog).toContainText('3 項分工');
        await expect(dialog).toContainText('Turbo × 1');
        await expect(dialog).toContainText('完全存取 × 2');
        await expect(dialog).toContainText('會自動批准檔案修改和指令');
        await dialog.getByRole('button', { name: '取消' }).click();
        await expect(access(0)).toHaveValue('ask');
        await expect(access(1)).toHaveValue('ask');
        await batch.selectOption('full');
        await confirm.click();
        await expect(access(0)).toHaveValue('full');
        await expect(access(1)).toHaveValue('full');
        await expect(access(2)).toHaveValue('read');
        await expect(access(4)).toHaveValue('ask');
        await expect(p.getByTestId('coordinator-access')).toHaveValue('ask');
        expect((await state()).draft!.assignments[0].permission).toBe('ask');
        await access(3).selectOption('ask');
        const output = row(1).getByLabel('交付物（一行一項）');
        const approve = p.getByRole('button', { name: /核准並派工/ });
        await output.fill(path.join(root, 'extra-old', 'R2.md'));
        await expect(p.locator('.taskpage [role=alert]')).toContainText('已登記');
        await expect(approve).toBeDisabled();
        await output.fill(file);
        await expect(approve).toBeEnabled();
        await p.getByRole('button', { name: '儲存草案' }).click();
        await expect.poll(async () => (await state()).draft!.assignments.map(a => a.permission))
            .toEqual(['full', 'full', 'read', 'ask', 'ask']);
        await p.locator('button.project').click();
        await expect(batch).toHaveCount(0);
        await open();
        await expect(batch).toHaveValue('keep');
        await expect(access(3)).toHaveValue('ask');
        await p.getByLabel('派工 E').uncheck();
        await approve.click();
        await expect(card(p, 'A')).toBeVisible();
        expect((await state()).assignments.map(a => a.permission)).toEqual(['full', 'full', 'read', 'ask']);
        const reveal = p.locator('.taskfiles .reveal-file');
        await expect(reveal).toBeVisible();
        await card(p, 'B').locator('.card-more summary').click();
        await card(p, 'B').getByRole('button', { name: '詳情' }).click();
        const detail = p.getByLabel('分工詳情');
        await expect(detail).toContainText('✓ 存在');
        await p.evaluate(id => window.coop.projectExtra(id, []), ids.project);
        await expect(p.locator('.taskfiles')).toContainText('還沒交');
        await expect(detail).toContainText('! 缺少');
        await p.evaluate(({ id, extra }) => window.coop.projectExtra(id, [extra]), { id: ids.project, extra });
        await expect(reveal).toBeVisible();
        await expect(detail).toContainText('✓ 存在');
        await detail.getByRole('button', { name: '關閉詳情' }).click();
        await card(p, 'A').getByRole('button', { name: '派工', exact: true }).click();
        await expect.poll(async () => (await state()).assignments[0].attempts.length).toBe(1);
        await p.getByRole('button', { name: '編輯分工' }).click();
        await expect(batch).toHaveValue('keep');
        await expect(access(0)).toBeDisabled();
        await p.getByLabel('調整分工 B 的權限').uncheck();
        await batch.selectOption('full');
        await expect(dialog).toContainText('1 項分工');
        await confirm.click();
        await expect(access(3)).toHaveValue('full');
        await batch.selectOption('ask');
        await expect(access(3)).toHaveValue('ask');
        await expect(access(1)).toHaveValue('full');
        await expect(access(0)).toHaveValue('full');
        await p.getByRole('button', { name: '儲存變更' }).click();
        await expect(batch).toHaveCount(0);
        expect((await state()).assignments.map(a => a.permission)).toEqual(['full', 'full', 'read', 'ask']);
    });
});
```

</details>

## 本次使用測試觀察

1. **P1｜只寫「開 Turbo」容易低估授權。** 上例顯示 3 項會變更，其中真正使用 ACP Turbo 的只有 1 項，其餘 2 項會取得原生完全存取。把兩種結果拆開顯示，使用者才能在確認前判斷是否要先取消某幾列。
2. **P1｜不要為了編輯下一輪，要求使用者重新授權舊資料夾。** 這次測到的關鍵差別是「保留歷史」與「再次使用路徑」。前者不該卡住新分工，後者必須依目前設定重查。
3. **P2｜長草案的錯誤提示仍在清單下方。** 目前可即時看出錯誤，訊息也有分工代號和路徑；但若同時編輯很多列，使用者是否容易找到出錯的欄位，仍待桌面試用觀察。若實際出現來回捲動，再評估把錯誤放到欄位旁。
