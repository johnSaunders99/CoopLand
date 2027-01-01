import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import fs from 'node:fs';
import path from 'node:path';

// After the first round, a plan the coordinator gives in its conversation is offered as the next round: opening it
// shows the renamed assignments for review, approving adds them, and the offer does not come back.
const card = (p: Page, k: string) => p.locator('.workcard[data-key="' + k + '"]');
async function ask(p: Page, thread: string) {
    await p.evaluate(async thread => {
        const api = window.coop,
            snap = await api.snapshot(),
            th = snap.state.threads.find(x => x.id === thread)!,
            ids = snap.settings.islands
                .filter(i => i.provider === 'claude' || i.provider === 'codex')
                .map(i => '- id `' + i.id + '`：' + i.name + '（' + i.provider + '）');
        // The fake coordinator answers [[fake:plan]] with a plan and maps islands from a list like the planning prompt's.
        await api.send(thread, '[[fake:plan]] 請再拆一輪。\n' + ids.join('\n'), th.options);
    }, thread);
}
test('先討論、手改自動儲存、比較及復原都不會派工', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'discuss-'));
    const p = await desktop.open(root, 'plain', true);
    const task = await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            island = (await api.snapshot()).settings.islands.find(i => i.provider === 'claude')!.id;
        return (await api.task({ op: 'create', title: '討論驗證', goal: '檢查', project, island }))!;
    });
    await p.getByRole('button', { name: /● 討論驗證/ }).click();
    await p.getByRole('button', { name: '和協調者討論' }).click();
    await expect(p.locator('h1').filter({ hasText: '討論驗證 · 協調者' })).toBeVisible();
    const state = () =>
        p.evaluate(async id => (await window.coop.snapshot()).state.tasks.find(t => t.id === id)!, task);
    const thread = (await state()).coordinator!.thread!;
    await ask(p, thread);
    await expect.poll(async () => (await state()).draftTurn).toBeTruthy();
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await expect(p.getByTestId('draft-offer')).toHaveCount(0);
    await expect(p.getByRole('button', { name: /儲存草案|替換草稿/ })).toHaveCount(0);
    const first = p.getByRole('group', { name: '分工 A', exact: true });
    await first.locator('.assignment-toggle').click();
    const title = first.getByLabel('標題', { exact: true });
    await title.fill('手動修改');
    await expect.poll(async () => (await state()).draft?.assignments[0].title).toBe('手動修改');
    await expect(p.getByTestId('plan-save')).toHaveText('已儲存');
    await p.getByLabel('派工 A').uncheck();
    await p.getByRole('button', { name: '和協調者討論' }).click();
    await expect(p.getByRole('button', { name: '返回任務看板' })).toBeVisible();
    expect((await state()).coordinator!.thread).toBe(thread);
    await ask(p, thread);
    await expect.poll(async () => (await state()).draftOffer?.turn).toBeTruthy();
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await expect(title).toHaveValue('手動修改');
    await expect(p.getByLabel('派工 A')).not.toBeChecked();
    await expect(p.getByTestId('plan-diff')).toContainText('手動修改');
    await p.getByRole('button', { name: '採用新版分工' }).click();
    await expect(title).not.toHaveValue('手動修改');
    await expect(p.getByLabel('派工 A')).not.toBeChecked();
    await p.getByRole('button', { name: '復原到上一版' }).click();
    await expect(title).toHaveValue('手動修改');
    await p.getByRole('button', { name: '維持原方案' }).click();
    await expect(p.getByTestId('draft-offer')).toHaveCount(0);
    expect((await state()).assignments).toHaveLength(0);
    await p.locator('.review-options:not([open]) > summary').click();
    await p.getByRole('button', { name: '刪除任務' }).click();
    await p.getByRole('button', { name: '確認刪除' }).click();
    await expect(p.getByRole('button', { name: /討論驗證 · 協調者/ }).first()).toBeVisible();
    await desktop.close();
});
test('協調者在對話裡給的新計畫可以開新一輪', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'next-'));
    const p = await desktop.open(root, 'plain', true);
    const thread = await p.evaluate(async () => {
        const api = window.coop,
            project = (await api.project())!,
            claude = (await api.snapshot()).settings.islands.find(i => i.provider === 'claude')!.id;
        const id = (await api.task({
            op: 'create',
            title: '下一輪驗證',
            goal: '檢查',
            project,
            island: claude,
        }))!;
        await api.task({
            op: 'settings',
            task: id,
            title: '下一輪驗證',
            autoDispatch: false,
            reportToCoordinator: false,
            maxParallel: 3,
        });
        await api.task({
            op: 'draft',
            task: id,
            assignments: [
                {
                    key: 'A',
                    island: claude,
                    brief: '第一輪',
                    title: '第一輪',
                    writeScope: [],
                    deliverables: [],
                    dependsOn: [],
                    effort: 'high',
                    permission: 'ask',
                    gate: 'auto',
                },
            ],
        });
        await api.task({ op: 'approve', task: id });
        return (await api.snapshot()).state.tasks.find(t => t.id === id)!.coordinator!.thread!;
    });
    await p.getByRole('button', { name: /● 下一輪驗證/ }).click();
    await p.getByTestId('board-more').click();
    await expect(card(p, 'A')).toBeVisible();
    await expect(p.getByTestId('next-plan')).toHaveCount(0);

    await ask(p, thread);
    const offer = p.getByTestId('next-plan');
    await expect(offer).toContainText('協調者在對話裡給了新的分工計畫');
    await p.screenshot({ path: path.join(screens, 'next-round-offer.png') });
    await offer.getByRole('button', { name: '用這份計畫開新一輪' }).click();
    await expect(p.getByRole('heading', { name: '下一輪分工' })).toBeVisible();
    await expect(p.getByTestId('next-round-hint')).toBeVisible();
    // The earlier A stays; the plan's own A becomes A2 and C now waits on A2 and B.
    await expect(p.locator('fieldset.editor')).toHaveCount(4);
    await p.screenshot({ path: path.join(screens, 'next-round-edit.png') });
    const last = p.getByRole('group', { name: '分工 C', exact: true });
    await last.locator('.assignment-toggle').click();
    const extra = last.getByLabel('標題', { exact: true });
    await extra.fill('下一輪手改');
    await p.getByRole('button', { name: '返回任務看板' }).click();
    await expect(p.locator('.workcard')).toHaveCount(1);
    await p.getByRole('button', { name: '下一輪分工' }).click();
    await expect(extra).toHaveValue('下一輪手改');
    await p.getByRole('button', { name: '核准並套用' }).click();
    await p.getByTestId('board-more').click();
    const scope = p.getByTestId('round-scope');
    await expect(scope).toHaveText('查看全部');
    await expect(p.getByTestId('taskline')).toContainText('第 2 輪');
    const access = p.getByTestId('task-access-summary').locator('[data-mode="ask"]');
    await expect(access).toHaveText('逐項詢問 × 3');
    await expect(p.getByTestId('task-access-edit')).toHaveCount(0);
    await expect(card(p, 'A2')).toBeVisible();
    await expect(card(p, 'B')).toBeVisible();
    await expect(card(p, 'C')).toContainText('A2');
    await expect(p.getByTestId('next-plan')).toHaveCount(0);

    // A later plan is offered again, and "not needed" sets it aside without touching the assignments.
    await ask(p, thread);
    await expect(p.getByTestId('next-plan')).toBeVisible();
    await p.getByTestId('next-plan').getByRole('button', { name: '不用了' }).click();
    await expect(p.getByTestId('next-plan')).toHaveCount(0);
    await scope.click();
    await expect(scope).toHaveText('看本輪');
    await expect(access).toHaveText('逐項詢問 × 3');
    await expect(p.locator('.workcard')).toHaveCount(4);
    await expect(card(p, 'A')).toContainText('第一輪');
    await expect(card(p, 'C')).toContainText('下一輪手改');
    const assignments = await p.evaluate(
        async () => (await window.coop.snapshot()).state.tasks[0].assignments,
    );
    expect(assignments.map(a => [a.key, a.round, a.attempts.length])).toEqual([
        ['A', 1, 0],
        ['A2', 2, 0],
        ['B', 2, 0],
        ['C', 2, 0],
    ]);
    expect(assignments[3].dependsOn).toEqual(['A2', 'B']);
    await desktop.close();
});
