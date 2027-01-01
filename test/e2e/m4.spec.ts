import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { t } from '../../src/shared/i18n';
import { base, screens, test, type Desktop } from './desktop';
async function open(d: Desktop) {
    const root = fs.mkdtempSync(path.join(base, 'm4-')),
        page = await d.open(root, 'plain', true, { minuteMs: 100, unfocused: true });
    return { root, page };
}
async function chat(p: Page) {
    await p.locator('.addProject').click();
    await p.getByRole('button', { name: '新對話', exact: true }).click();
}
async function send(p: Page, msg: string) {
    await p.getByLabel('訊息', { exact: true }).fill(msg);
    await p.getByRole('button', { name: '送出 ↑' }).click();
}
const pageQuota = (p: Page) => p.locator('.quota-open').click();
async function openPause(p: Page) {
    await expect(p.locator('.compose .pause-toggle')).toBeVisible();
    await expect(p.locator('.chat-notices .pause')).toHaveCount(0);
    const options = p.locator('.compose .options-toggle');
    if ((await options.getAttribute('aria-expanded')) !== 'true') await options.click();
    await expect(p.locator('#chat-options .pause')).toBeVisible();
}
async function confirmReset(p: Page, root: string) {
    const reset = JSON.parse(fs.readFileSync(path.join(root, 'fake-quota.json'), 'utf8')).codex.resetsAt;
    await expect.poll(() => Date.now(), { timeout: 15000 }).toBeGreaterThanOrEqual(reset);
    await p
        .locator('.pause')
        .getByRole('button', { name: t('zh-TW', 'quota.refreshQuota') })
        .click();
}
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
    await p.getByTestId('board-more').click();
    return id;
}
test('新對話建立後立即輸入並送出，不遺失草稿或多建一串', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await p.locator('.addProject').click();
    const text = '建立時就輸入的第一則訊息';
    const create = p.getByRole('button', { name: '新對話', exact: true });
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
    await expect(card).toContainText(t('zh-TW', 'delivery.noReading'));
    await p
        .locator('.quota-cards article')
        .filter({ hasText: 'Claude 島' })
        .getByTestId('quota-refresh')
        .click();
    const claude = p.locator('.quota-row').filter({ hasText: 'Claude 島' });
    await expect(claude.locator('progress')).toHaveCount(1);
    const remaining = await p.evaluate(async () => {
        const { settings, quota } = await window.coop.snapshot();
        const id = settings.islands.find(i => i.provider === 'claude')!.id;
        return (
            (
                100 -
                Math.max(
                    ...quota![id].windows
                        .filter(w => w.id === 'five_hour' || w.id === 'seven_day')
                        .map(w => w.usedPct),
                )
            )
                .toFixed(1)
                .replace(/\.0$/, '') + '%'
        );
    });
    await expect(claude).toContainText(remaining);
    setQuota(root, 85);
    await card.getByTestId('quota-refresh').click();
    await expect(card).toContainText('15%');
    await expect(card.locator('.quota-sources > summary time')).toHaveAttribute('title', /主動讀取/);
    await expect(p.locator('.quota-row').filter({ hasText: 'Codex 島' })).toContainText('15%');
    await card.getByTestId('quota-refresh').click();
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
test('島額度排程與用量頁同步；剩餘 0% 不額外攔截手動送出', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    await pageQuota(p);
    const card = p.locator('.quota-cards article').filter({ hasText: 'Codex 島' });
    await card.locator('.quota-sources > summary').click();
    await card.locator('.quota-schedule > summary').click();
    const timer = card.getByTestId('timed-resume');
    await expect(timer).not.toBeChecked();
    await timer.check();
    await expect(timer).toBeChecked();
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-quota').click();
    await p.locator('.island-tabs button').filter({ hasText: 'Codex 島' }).click();
    await expect(p.getByTestId('timed-resume')).toBeChecked();
    await p.getByTestId('timed-resume').uncheck();
    await pageQuota(p);
    await expect(timer).not.toBeChecked();
    setQuota(root, 100, false);
    await card.getByTestId('quota-refresh').click();
    await expect(card.locator('.quota-sources > summary progress[value="0"]')).toHaveCount(1);
    await expect(p.locator('.quota-row').filter({ hasText: 'Codex 島' })).toContainText('0%');
    await chat(p);
    const dialog = p.locator('dialog.m4dialog');
    await send(p, '[[fake:plain]]');
    await expect(dialog).toHaveCount(0);
    await expect(p.locator('article.user')).toHaveCount(1);
    await expect(p.locator('.status')).toHaveText('完成');
    await send(p, '[[fake:plain]]');
    await expect(p.locator('article.user')).toHaveCount(2);
    await expect(dialog).toHaveCount(0);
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
test('重置後手動更新額度，原串續做', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-reset]]');
    await expect(p.locator('.compose .pause-toggle')).toContainText('還有');
    await openPause(p);
    await confirmReset(p, root);
    await expect(p.getByText('碼嶼自動送出', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(p.locator('.status')).toHaveText('完成');
    expect(
        await p.evaluate(
            async () => (await window.coop.snapshot()).inbox.find(i => i.kind === 'limit')?.closedBy,
        ),
    ).toBe('auto');
});
test('重置後未回報允許狀態，手動更新仍按原偏好續做一次', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-unknown]]');
    await openPause(p);
    await confirmReset(p, root);
    await expect(p.getByText('碼嶼自動送出', { exact: true })).toHaveCount(1, { timeout: 15000 });
    await expect(p.locator('.status')).toHaveText('完成');
    expect(
        await p.evaluate(
            async () =>
                Object.values((await window.coop.snapshot()).logs)
                    .flat()
                    .filter(e => e.kind === 'turn.started').length,
        ),
    ).toBe(2);
});
test('暫停後編輯交接摘要、接手鏈顯示成同一串', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:limit-reset]] 整理草稿');
    await openPause(p);
    const auto = p.getByLabel(t('zh-TW', 'limit.resumeAutomaticallyAtReset'));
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
    // The old thread no longer has its own sidebar row. Its menu must not target the receiver.
    await p.getByTestId('relay-segment-menu').click();
    await p.getByRole('menuitem', { name: '只刪除這一段…' }).click();
    const confirmation = p.getByRole('dialog');
    await expect(confirmation).toContainText('其他段落和其中的交接摘要都會保留');
    await confirmation.getByRole('button', { name: '刪除', exact: true }).click();
    await expect(p.getByTestId('relay-segment')).toHaveCount(0);
    await expect(threads).toHaveCount(1);
    await expect(p.locator('article.user').first()).toContainText('請校對已修改的草稿');
});
test('編輯接力途中原串又開始工作：保留摘要，停妥後由使用者再送一次', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await chat(p);
    await send(p, '[[fake:plain]] 先整理草稿');
    const snapshot = () => p.evaluate(() => window.coop.snapshot());
    await expect
        .poll(async () => {
            const s = await snapshot();
            return s.logs[s.state.threads[0]?.id]?.some(e => e.kind === 'turn.ended');
        })
        .toBe(true);
    const source = (await snapshot()).state.threads[0].id;
    await p.locator('.heading-actions [aria-haspopup=menu]').click();
    await p.getByRole('menuitem', { name: '交給另一座島' }).click();
    const draft = p.getByLabel('交接摘要'),
        submit = p.getByRole('button', { name: '送出接力' }),
        note = '只校對第二段，保留引文';
    await draft.fill(note);
    await p.evaluate(
        id => window.coop.send(id, '[[fake:silent]]', { permission: 'ask', model: '', effort: 'low' }),
        source,
    );
    await submit.click();
    await expect(p.locator('dialog.m4dialog [role=alert]')).toContainText('再接力');
    await expect(draft).toHaveValue(note);
    await expect(draft).toBeEditable();
    const blocked = await snapshot();
    expect(blocked.busyThreads).toContain(source);
    expect(blocked.state.threads).toHaveLength(1);
    expect(blocked.state.receipts ?? []).toHaveLength(0);
    await p.evaluate(id => window.coop.stop(id), source);
    await expect.poll(async () => (await snapshot()).busyThreads).not.toContain(source);
    await submit.click();
    const tear = p.getByTestId('relay-tear');
    await expect(tear).toBeVisible();
    await tear.locator('summary').click();
    await expect(tear).toContainText(note);
    expect((await snapshot()).state.receipts?.filter(r => r.source === source)).toHaveLength(1);
});
for (const pending of [false, true])
    test(`回合中關閉、重開後交接，不重連就能刪除原段（${pending ? '先處理未決回執' : '已送達'}）`, async ({
        desktop,
    }) => {
        test.slow(); // Several app launches, all sharing only this fixture's data directory.
        const root = fs.mkdtempSync(path.join(base, 'm4-recovery-'));
        let p = await desktop.open(root, 'silent', true);
        await chat(p);
        await send(p, '接續未完成的校對');
        const snapshot = () => p.evaluate(() => window.coop.snapshot());
        await expect.poll(async () => (await snapshot()).state.threads[0]?.remote).toBeTruthy();
        const source = (await snapshot()).state.threads[0].id;
        // Leave an unfinished turn on disk without manually stopping it or killing a process.
        await desktop.close();
        p = await desktop.open(root, 'plain', true);
        await expect(p.locator('.conversation .receipt')).toContainText('中斷（App 關閉）');
        await p.locator('.heading-actions [aria-haspopup=menu]').click();
        await p.getByRole('menuitem', { name: '交給另一座島' }).click();
        const note = '請校對未完成的草稿' + (pending ? ' [[fake:hold-ack]]' : '');
        await p.getByLabel('交接摘要').fill(note);
        await p.getByRole('button', { name: '送出接力' }).click();
        const receipt = async () => (await snapshot()).state.receipts?.find(r => r.source === source);
        await expect.poll(async () => (await receipt())?.state).toBe(pending ? 'sending' : 'accepted');
        const recipient = (await receipt())!.thread;
        const remove = () => p.getByRole('menuitem', { name: '只刪除這一段…' });
        if (pending) {
            await desktop.close();
            p = await desktop.open(root, 'plain', true);
            expect((await receipt())?.state).toBe('uncertain');
            await p.getByTestId('relay-segment-menu').click();
            await expect(remove()).toBeDisabled();
            await p.getByRole('menuitem', { name: '送達提醒' }).click();
            const reminder = row(p, 'delivery');
            await expect(reminder).toContainText('不確定是否送達');
            await reminder.getByRole('button', { name: '已確認送到' }).click();
            await expect.poll(async () => (await receipt())?.state).toBe('dismissed');
            await p.locator('button.thread').click();
        }
        await expect(p.getByTestId('relay-segment')).toHaveAttribute('data-thread', source);
        expect((await snapshot()).logs[source].filter(e => e.kind === 'turn.started')).toHaveLength(1);
        await p.getByTestId('relay-segment-menu').click();
        await expect(remove()).toBeEnabled();
        await remove().click();
        await p.getByRole('dialog').getByRole('button', { name: '刪除', exact: true }).click();
        await expect(p.getByTestId('relay-segment')).toHaveCount(0);
        await desktop.close();
        p = await desktop.open(root, 'plain', true);
        await expect(p.locator('article.user').first()).toContainText('請校對未完成的草稿');
        const final = await snapshot();
        expect(final.state.threads.map(t => t.id)).toEqual([recipient]);
        expect(final.state.threads[0].relayFrom).toBeUndefined();
        expect(final.logs[recipient].filter(e => e.kind === 'turn.started')).toHaveLength(1);
    });
test('尚在限制期間，手動更新解除限制後執行已核准分工', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    setQuota(root, 100, false, Date.now() + 6000);
    await p.evaluate(async () => {
        await window.coop.quota((await window.coop.snapshot()).settings.islands[0].id, 'refresh');
    });
    await seed(p, ['[[fake:plain]]']);
    await expect(p.locator('.work-status')).toHaveText(t('zh-TW', 'task.waitingForQuotaReset'));
    setQuota(root, 10, true);
    await p.evaluate(async () => {
        await window.coop.quota((await window.coop.snapshot()).settings.islands[0].id, 'refresh');
    });
    await p.getByTestId('ended-toggle').click({ timeout: 15000 });
    await expect(p.locator('.work-status')).toHaveText('完成');
});
test('停止整個任務再繼續；停下的回合有繼續按鈕，完成的分工有提示', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await seed(p, ['[[fake:approval]]', '[[fake:plain]]']);
    const card = (k: string) => p.locator(`.workcard[data-key="${k}"]`);
    await p.getByTestId('ended-toggle').click();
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
    await p.getByTestId('board-more').click();
    await p.getByTestId('ended-toggle').click();
    await card('B').getByRole('button', { name: '開啟對話' }).click();
    await expect(p.getByTestId('assignment-done-note')).toBeVisible();
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await p.getByTestId('board-more').click();
    await p.getByRole('button', { name: '繼續任務' }).click();
    await p.getByTestId('ended-toggle').click();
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
test('帳本與分工只顯示 CLI 回報費用', async ({ desktop }) => {
    const { page: p } = await open(desktop);
    await seed(p, ['[[fake:plain]]', '另一島 [[fake:plain]]']);
    await p.getByTestId('ended-toggle').click();
    await expect(p.locator('.work-status', { hasText: '完成' })).toHaveCount(2);
    await expect(p.locator('.workcard[data-key="A"]')).not.toContainText(/未定價|US\$/);
    await expect(p.locator('.workcard[data-key="B"]')).toContainText('CLI 回報');
    await pageQuota(p);
    await expect(p.locator('.quota-page')).not.toContainText(/價目表|未定價|價表估算/);
    const totals = p.locator('.scrollbook tr').last();
    expect(Number(await totals.locator('td').nth(7).innerText())).toBeGreaterThan(0);
    await expect(totals.locator('td').nth(8)).toHaveText('1');
});
test('高用量時以 max 送出不額外詢問', async ({ desktop }) => {
    const { page: p, root } = await open(desktop);
    setQuota(root, 85);
    await chat(p);
    await p.evaluate(async () =>
        window.coop.quota((await window.coop.snapshot()).settings.islands[0].id, 'refresh'),
    );
    await p.getByRole('button', { name: '選項', exact: true }).click();
    await p.getByTestId('effort-picker').selectOption('max');
    await send(p, '[[fake:plain]]');
    await expect(p.locator('article.user')).toHaveCount(1);
    await expect(p.locator('dialog.m4dialog')).toHaveCount(0);
    await expect(p.locator('.status')).toHaveText('完成');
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
    const access = form.getByLabel(/^權限/);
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
