import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test, type Desktop } from './desktop';
async function open(d: Desktop) {
    const root = fs.mkdtempSync(path.join(base, 'm4-')),
        page = await d.open(root, 'plain', true, { minuteMs: 100, unfocused: true });
    return { root, page };
}
async function chat(p: Page) {
    await p.locator('.addProject').click();
    await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
}
async function send(p: Page, msg: string) {
    await p.getByLabel('訊息', { exact: true }).fill(msg);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}
const pageQuota = (p: Page) => p.getByRole('button', { name: '額度與用量 →' }).click();
const row = (p: Page, k: string) => p.locator(`.inboxrow[data-kind="${k}"][data-state="open"]`);
function setQuota(root: string, pct: number, allowed: boolean | null = true, reset = Date.now() + 3600000) {
    fs.writeFileSync(
        path.join(root, 'fake-quota.json'),
        JSON.stringify({ codex: { usedPct: pct, allowed, resetsAt: reset } }),
    );
}
async function seed(p: Page, briefs: string[], budget: number | null = null) {
    const id = await p.evaluate(
        async ({ briefs, budget }) => {
            const api = window.coop,
                project = (await api.project())!,
                s = await api.snapshot(),
                id = (await api.task({ op: 'create', project, title: '驗證預算', goal: '工作' })) as string;
            await api.task({
                op: 'settings',
                task: id,
                title: '驗證預算',
                autoDispatch: true,
                reportToCoordinator: false,
                maxParallel: 2,
                budget,
            });
            await api.task({
                op: 'draft',
                task: id,
                assignments: briefs.map((brief, j) => ({
                    key: String.fromCharCode(65 + j),
                    title: '測試 ' + j,
                    island: s.settings.islands[brief.includes('另一島') ? 1 : 0].id,
                    effort: 'high',
                    brief,
                    permission: 'ask',
                    deliverables: [],
                    writeScope: [],
                    dependsOn: [],
                    gate: 'auto',
                })),
            });
            await api.task({ op: 'approve', task: id });
            return id;
        },
        { briefs, budget },
    );
    await p.getByRole('button', { name: /● 驗證預算/ }).click();
    return id;
}
test('新對話建立後立即輸入並送出，不遺失草稿或多建一串', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await p.locator('.addProject').click();
    const text = '建立時就輸入的第一則訊息';
    const create = p.getByRole('button', { name: '＋ 新對話', exact: true });
    // Type in the click's own event loop turn, before the create IPC can reply.
    await create.evaluate((button, message) => {
        document.addEventListener(
            'click',
            event => {
                if (!button.contains(event.target as Node)) return;
                const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="訊息"]')!;
                input.setRangeText(message, 0, input.value.length, 'end');
                input.dispatchEvent(
                    new InputEvent('input', { bubbles: true, data: message, inputType: 'insertText' }),
                );
            },
            { once: true },
        );
    }, text);
    await create.click();
    await expect(p.getByRole('button', { name: '重新命名' })).toBeVisible();
    await expect(p.getByLabel('訊息', { exact: true })).toHaveValue(text);
    await p.getByRole('button', { name: '送出 ↑' }).click();
    await expect(p.locator('article.user p')).toHaveText(text);
    await expect(p.locator('button.thread')).toHaveCount(1);
});
test('額度卡、左欄與一次通知', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    await pageQuota(p);
    const card = p.locator('.quota-cards article').filter({ hasText: 'Codex 島' });
    await expect(card).toContainText('尚未讀取');
    await expect(p.locator('.quota-nav')).toContainText('42.5%');
    setQuota(root, 85);
    await card.getByText('重新整理').click();
    await expect(card).toContainText('85%');
    await expect(card).toContainText('主動讀取');
    await expect(p.locator('.quota-nav')).toContainText('85%');
    await card.getByText('重新整理').click();
    await p.locator('.inboxlink').click();
    await expect(row(p, 'quota')).toHaveCount(1);
    const notices = () => {
        const f = path.join(root, 'notifications.jsonl');
        return fs.existsSync(f)
            ? fs
                  .readFileSync(f, 'utf8')
                  .trim()
                  .split('\n')
                  .flatMap(l => JSON.parse(l).keys)
                  .filter((k: string) => k.startsWith('quota:'))
            : [];
    };
    await expect.poll(notices).toHaveLength(1);
    await p.screenshot({ path: path.join(screens, 'm4-quota-alert.png') });
});
test('回合上限中斷與繼續', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await p.getByRole('button', { name: '選項', exact: true }).click();
    await p.getByLabel('每回合上限', { exact: true }).fill('200000');
    await send(p, '[[fake:burn]]');
    await expect(p.locator('.status')).toContainText('超出回合上限');
    await p.locator('.inboxlink').click();
    await row(p, 'budget').getByRole('button', { name: '繼續', exact: true }).click();
    await expect(p.locator('dialog input')).toHaveValue('200000');
    await p.getByRole('button', { name: '確認繼續' }).click();
    await expect(row(p, 'budget')).toHaveCount(0);
    await expect
        .poll(() =>
            p.evaluate(async () =>
                Object.values((await window.coop.snapshot()).logs)
                    .flat()
                    .filter(e => e.kind === 'message.done' && e.data.role === 'user')
                    .map(e => e.data.text),
            ),
        )
        .toContain('請從中斷的地方繼續完成原本的工作；已經完成的部分不要重做。');
});
test('重置後先確認，再同串續做', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-reset]]');
    await expect(p.locator('.pause')).toContainText('還有');
    await expect(p.getByText('碼嶼自動送出', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(p.locator('.status')).toHaveText('完成');
    expect(
        await p.evaluate(
            async () => (await window.coop.snapshot()).inbox.find(i => i.kind === 'limit')?.closedBy,
        ),
    ).toBe('auto');
});
test('額度未知時不續做', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-unknown]]');
    await expect(p.locator('.pause')).toBeVisible();
    await p.locator('.inboxlink').click();
    await expect(row(p, 'limit')).toContainText('請手動續跑', { timeout: 15000 });
    expect(
        await p.evaluate(
            async () =>
                Object.values((await window.coop.snapshot()).logs)
                    .flat()
                    .filter(e => e.kind === 'turn.started').length,
        ),
    ).toBe(1);
});
test('暫停後編輯交接摘要、接手鏈顯示成同一串', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-reset]] 整理草稿');
    const auto = p.getByLabel('到點自動續跑');
    // Observe after React handles the click, still before any IPC acknowledgement.
    await auto.evaluate(input =>
        document.addEventListener(
            'click',
            () => {
                input.dataset.atClick = String((input as HTMLInputElement).checked);
            },
            { once: true },
        ),
    );
    await auto.uncheck();
    await expect(auto).toHaveAttribute('data-at-click', 'false');
    expect(await auto.isChecked()).toBe(false);
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).state.threads[0].autoResume))
        .toBe(false);
    await p.locator('.pause').getByText('接力', { exact: true }).click();
    const draft = p.getByLabel('交接摘要');
    await expect(draft).toHaveValue(/## 目標[\s\S]*draft\.md/);
    await draft.fill('請校對已修改的草稿');
    await p.getByText('送出接力', { exact: true }).click();
    // 同一串：舊段在上、鋸齒斷層、交接摘要收在斷層裡；側欄只剩一列，疊兩個頭像。
    const tear = p.getByTestId('relay-tear');
    await expect(tear).toContainText('→ Claude 島');
    await expect(p.getByTestId('relay-segment')).toContainText('整理草稿');
    await tear.locator('summary').click();
    await expect(tear).toContainText('請校對已修改的草稿');
    await expect(p.locator('article.user')).not.toContainText(['請校對已修改的草稿']);
    const threads = p.locator('button.thread');
    await expect(threads).toHaveCount(1);
    await expect(threads.first().getByTestId('relay-faces').locator('.avatar')).toHaveCount(2);
    await p.screenshot({ path: path.join(screens, 'm4-relay.png') });
});
test('任務排隊等額度確認', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    setQuota(root, 100, false, Date.now() + 6000);
    await p.evaluate(async () => {
        await window.coop.quota((await window.coop.snapshot()).settings.islands[0].id, 'refresh');
    });
    await seed(p, ['[[fake:plain]]']);
    await expect(p.locator('.work-status')).toHaveText('等額度重置');
    setQuota(root, 10, true);
    await expect(p.locator('.work-status')).toHaveText('完成', { timeout: 15000 });
});
test('停止整個任務再繼續；停下的回合有繼續按鈕，完成的分工有提示', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await seed(p, ['[[fake:approval]]', '[[fake:plain]]']);
    const card = (k: string) => p.locator(`.workcard[data-key="${k}"]`);
    await expect(card('B').locator('.work-status')).toHaveText('完成');
    await p.getByTestId('halt-task').click();
    await expect(p.getByTestId('halted-task')).toBeVisible();
    await expect(card('A').locator('.work-status')).toHaveText('已停止');
    // A stopped assignment is not an ended task: no 「所有分工都結束了」 item.
    expect(
        await p.evaluate(async () =>
            (await window.coop.snapshot()).inbox.some(i => i.state === 'open' && i.kind === 'taskDone'),
        ),
    ).toBe(false);
    // The command still waiting for approval never ran: it closes with the turn instead of staying as background work.
    await expect
        .poll(() =>
            p.evaluate(
                async () =>
                    Object.values((await window.coop.snapshot()).work ?? {})
                        .flat()
                        .filter(w => w.status === 'running').length,
            ),
        )
        .toBe(0);
    await p.screenshot({ path: path.join(screens, 'm4-halted.png') });
    await card('A').getByRole('button', { name: '開啟對話' }).click();
    await expect(p.getByTestId('turn-continue')).toBeVisible();
    // The stopped turn's file list settles once its end checkpoint is taken.
    // A turn without file changes shows one quiet line and no restore button.
    await expect(p.getByTestId('cp-none').last()).toHaveText('檔案沒有變動');
    await expect(p.getByRole('button', { name: '還原這個回合…' })).toHaveCount(0);
    await p.screenshot({ path: path.join(screens, 'm4-turn-continue.png') });
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await card('B').getByRole('button', { name: '開啟對話' }).click();
    await expect(p.getByTestId('assignment-done-note')).toBeVisible();
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await p.getByRole('button', { name: '繼續任務' }).click();
    await expect(card('A').locator('.work-status')).toHaveText('完成');
    await expect(p.getByTestId('halted-task')).toHaveCount(0);
});
test('任務預算停止進行中的兩份分工，不派第三份', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await seed(p, ['[[fake:burn]]', '[[fake:burn]]', '[[fake:plain]]'], 190000);
    await expect(p.locator('.work-status', { hasText: '已停止' })).toHaveCount(2);
    await expect(p.locator('.workcard[data-key="C"]')).toContainText('預算已用完');
    expect(
        await p.evaluate(
            async () => (await window.coop.snapshot()).state.tasks[0].assignments[2].attempts.length,
        ),
    ).toBe(0);
});
test('價格與帳本、分工對帳', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await seed(p, ['[[fake:plain]]', '另一島 [[fake:plain]]']);
    await expect(p.locator('.work-status', { hasText: '完成' })).toHaveCount(2);
    await expect(p.locator('.workcard[data-key="A"]')).toContainText('未定價');
    await expect(p.locator('.workcard[data-key="B"]')).toContainText('CLI 回報');
    await pageQuota(p);
    await p
        .locator('.quota-page p')
        .filter({ hasText: 'gpt-' })
        .getByRole('button', { name: '加入', exact: true })
        .click();
    await expect(p.locator('.quota-page p').filter({ hasText: /claude.*回合未定價/i })).toHaveCount(0);
    const f = p.locator('.quota-page fieldset').last();
    for (const l of ['輸入', '快取讀', '快取寫', '輸出']) await f.getByLabel(l, { exact: true }).fill('2');
    await p.getByText('儲存價目表', { exact: true }).click();
    await expect(p.getByText('價目表已儲存')).toBeVisible();
    const totals = p.locator('.scrollbook tr').last();
    const usd = Number(await totals.locator('td').nth(8).innerText());
    expect(usd).toBeGreaterThan(0);
    await p.getByRole('button', { name: /● 驗證預算/ }).click();
    await expect(p.locator('.workcard[data-key="A"]')).toContainText(`≈ US$${usd.toFixed(3)}`);
});
test('高額度 max 送出前取消不建立回合', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    setQuota(root, 85);
    await chat(p);
    await p.evaluate(async () =>
        window.coop.quota((await window.coop.snapshot()).settings.islands[0].id, 'refresh'),
    );
    await p.getByRole('button', { name: '選項', exact: true }).click();
    await p.getByLabel('effort', { exact: true }).selectOption('max');
    await send(p, '不要送出');
    await expect(p.locator('dialog')).toContainText(/85%/);
    await p.getByRole('button', { name: '取消', exact: true }).click();
    await expect(p.getByLabel('訊息', { exact: true })).toHaveValue('不要送出');
    expect(
        await p.evaluate(async () =>
            Object.values((await window.coop.snapshot()).logs)
                .flat()
                .some(e => e.kind === 'turn.started'),
        ),
    ).toBe(false);
});

test('R1：接手保留 Turbo、附錄與額外資料夾', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    const extra = fs.realpathSync.native(path.join(root, 'extra'));
    const file = path.join(extra, 'report.md');
    fs.writeFileSync(file, 'ready');
    const { native, target, project } = await p.evaluate(
        async ({ extra, file }) => {
            const api = window.coop,
                cfg = (await api.snapshot()).settings;
            cfg.checkpoints.enabled = false;
            const first = cfg.islands[0];
            const a = {
                ...first,
                id: crypto.randomUUID(),
                name: 'A',
                provider: 'acp' as const,
                args: ['acp'],
            };
            const b = { ...a, id: crypto.randomUUID(), name: 'B' };
            cfg.islands.push(a, b);
            await api.settings(cfg);
            const project = (await api.project())!;
            await api.projectExtra(project, [extra]);
            const task = (await api.task({ op: 'create', project, title: 'R1', goal: 'Check' })) as string;
            await api.task({
                op: 'draft',
                task,
                assignments: [
                    {
                        key: 'R',
                        title: 'Report',
                        island: a.id,
                        brief: '[[fake:limit]]',
                        effort: 'low',
                        permission: 'full',
                        writeScope: [file],
                        deliverables: [file],
                        dependsOn: [],
                        gate: 'auto',
                    },
                ],
            });
            await api.task({ op: 'approve', task });
            return { native: first.id, target: b.id, project };
        },
        { extra, file },
    );
    await p.locator('.inboxlink').click();
    await row(p, 'limit').getByRole('button', { name: '接力', exact: true }).click();
    const form = p.locator('dialog.m4dialog'),
        island = form.getByLabel('目標島');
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
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const s = await window.coop.snapshot(),
                    dest = s.state.threads.find(t => t.relayFrom);
                if (!dest) return null;
                const events = s.logs[dest.id] ?? [];
                return {
                    permission: dest.options.permission,
                    sent: events.find(e => e.kind === 'message.done' && e.data.auto === 'relay')?.data.text,
                    auto: events.filter(e => e.kind === 'permission.auto').length,
                    asked: events.some(e => e.kind === 'approval.requested'),
                };
            }),
        )
        .toEqual({ permission: 'full', sent: edit + '\n\n' + appendix, auto: 2, asked: false });
    const reveal = () =>
        p.evaluate(async file => {
            const api = window.coop,
                dest = (await api.snapshot()).state.threads.find(t => t.relayFrom)!;
            return api.reveal(dest.id, file);
        }, file);
    await expect(reveal()).resolves.toEqual({ revealed: 'file' });
    await p.evaluate(project => window.coop.projectExtra(project, []), project);
    await expect(reveal()).rejects.toThrow();
});
