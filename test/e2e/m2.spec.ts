import { expect, type Page } from '@playwright/test';
import { test, base, screens, type Desktop } from './desktop';
import fs from 'node:fs';
import path from 'node:path';
async function session(desktop: Desktop, fn: (p: Page, r: string) => Promise<void>, root?: string) {
    root ??= fs.mkdtempSync(path.join(base, 'm2-'));
    // The shared launcher keeps the director's firstWindow-before-resize fix.
    const page = await desktop.open(root, 'plain', true);
    await fn(page, root);
    await desktop.close();
    return root;
}
const card = (p: Page, k: string) => p.locator('.workcard[data-key="' + k + '"]');
const snap = (p: Page, name: string) => p.screenshot({ path: path.join(screens, 'm2-' + name + '.png') });
async function seed(page: Page, brief: string, file?: string) {
    const title = await page.evaluate(
        async ({ brief, file }) => {
            const api = window.coop,
                project = (await api.project())!,
                island = (await api.snapshot()).settings.islands[0].id;
            const id = (await api.task({ op: 'create', title: '蜂群驗證', goal: '檢查結果', project }))!;
            await api.task({
                op: 'draft',
                task: id,
                assignments: [
                    {
                        key: 'B',
                        island,
                        brief,
                        title: '測試工作',
                        writeScope: [],
                        deliverables: file ? [file] : [],
                        dependsOn: [],
                        effort: 'high',
                        permission: 'ask',
                        gate: 'auto',
                    },
                ],
            });
            await api.task({ op: 'approve', task: id });
            return '蜂群驗證';
        },
        { brief, file },
    );
    await page.getByRole('button', { name: new RegExp('● ' + title) }).click();
    await page.getByTestId('board-more').click();
}
test('蜂群主流程與逐串對帳', async ({ desktop }) => {
    await session(desktop, async p => {
        await p.getByRole('button', { name: '新增專案' }).click();
        await p.getByTestId('sidebar-add').click();
        await p.getByRole('menuitem', { name: '新任務' }).click();
        await p.getByLabel('任務標題').fill('並行交付');
        await p.getByLabel('任務目標').fill('[[fake:plan]] 驗證分工');
        await p.getByLabel('協調者島').selectOption({ label: 'Claude 島' });
        // The coordinator's access appears once a coordinator is chosen; asking stays the default.
        await expect(p.getByTestId('coordinator-access-new')).toHaveValue('ask');
        await p.getByRole('button', { name: '建立任務' }).click();
        await p.getByRole('button', { name: '請協調者拆分' }).click();
        const cards = p.locator('fieldset');
        await expect(cards).toHaveCount(3);
        const b = cards.nth(1);
        await b.locator('.assignment-toggle').click();
        await b.getByLabel('寫入區（一行一項）').fill('docs/');
        await expect(b).toContainText('和 A 可能同時寫');
        await b.getByLabel('A', { exact: true }).check();
        await expect(b).not.toContainText('和 A 可能同時寫');
        await snap(p, 'draft');
        await b.getByLabel('寫入區（一行一項）').fill('src/');
        await b.getByLabel('A', { exact: true }).uncheck();
        await expect(p.getByTestId('split-cost')).toContainText(
            '每多拆一份，就多一個要重讀說明和專案的新對話。',
        );
        // Unchecking A also unchecks C, which waits for A; checking C again brings A and B back.
        await p.getByLabel('派工 A').uncheck();
        await expect(p.getByLabel('派工 C')).not.toBeChecked();
        await expect(p.getByRole('button', { name: '核准並派工 · 1/3 份' })).toBeVisible();
        await p.getByLabel('派工 C').check();
        await expect(p.getByLabel('派工 A')).toBeChecked();
        await expect(p.getByLabel('派工 B')).toBeChecked();
        await p.getByRole('button', { name: '核准並派工' }).click();
        await p.getByTestId('board-more').click();
        await expect(card(p, 'A').locator('.work-status')).toHaveText(/進行中|需要你/);
        await expect(card(p, 'B')).toContainText('進行中');
        await expect(card(p, 'C')).toContainText('等 A、B');
        await expect(card(p, 'A')).toContainText('等你批准');
        expect(
            await p.evaluate(
                () =>
                    document.documentElement.scrollWidth <= window.innerWidth &&
                    document.querySelector('.taskpage')!.scrollWidth <=
                        document.querySelector('.taskpage')!.clientWidth,
            ),
        ).toBe(true);
        await card(p, 'A').scrollIntoViewIfNeeded();
        await snap(p, 'running');
        await card(p, 'A').getByRole('button', { name: '允許', exact: true }).click();
        await expect(p.getByTestId('ended-toggle')).toHaveAttribute('aria-expanded', 'false');
        await p.getByTestId('ended-toggle').click();
        await expect(card(p, 'C').locator('.work-status')).toHaveText('完成');
        await expect(card(p, 'C').locator('.usage-lines small')).toHaveCount(2);
        await card(p, 'C').locator('.card-more summary').click();
        await card(p, 'C').getByRole('button', { name: '詳情' }).click();
        const detail = p.getByRole('table', { name: '用量明細' });
        await expect(detail.getByRole('row')).toHaveCount(3);
        await expect(detail.getByRole('rowheader')).toHaveText(['本回合', '分工累計']);
        await p.getByRole('button', { name: '關閉詳情' }).click();
        const coord = await p.evaluate(async () => {
            const s = await window.coop.snapshot(),
                q = s.state.tasks[0];
            return q.coordinator!.thread!;
        });
        await expect
            .poll(() =>
                p.evaluate(
                    async id =>
                        (await window.coop.snapshot()).logs[id].filter(e => e.kind === 'turn.ended').length,
                    coord,
                ),
            )
            .toBe(2);
        await p.locator('.taskmore summary').filter({ hasText: '時間軸' }).click();
        await p
            .locator('svg[aria-label="分工時間軸"]')
            .screenshot({ path: path.join(screens, 'm2-timeline.png') });
        await card(p, 'C').scrollIntoViewIfNeeded();
        await snap(p, 'complete');
        const totals = await p.evaluate(async () => {
            const s = await window.coop.snapshot(),
                out = Array<number>(5).fill(0);
            for (const th of s.state.threads.filter(x => x.task)) {
                const by = new Map<string, any>();
                for (const e of s.logs[th.id])
                    if (e.kind === 'usage') {
                        if (e.data.unreported) by.delete(e.turnId!);
                        else if (e.data.reported || !e.data.estimated)
                            by.set(e.turnId!, e.data.reported || e.data);
                    }
                for (const d of by.values())
                    ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'].forEach(
                        (k, i) => (out[i] += d[k] || 0),
                    );
            }
            return out;
        });
        await p.locator('.taskmore summary').filter({ hasText: '用量' }).click();
        const cells = p
            .locator('tr')
            .filter({ has: p.getByRole('rowheader', { name: '合計' }) })
            .locator('td');
        for (let i = 0; i < 5; i++)
            expect(Number((await cells.nth(i).innerText()).replace(/[,—]/g, ''))).toBe(totals[i]);
    });
});
test('失敗保留到手動重派', async ({ desktop }) => {
    await session(desktop, async p => {
        await seed(p, '[[fake:crash once]]');
        const b = card(p, 'B');
        await expect(b).toContainText('失敗');
        await b.getByRole('button', { name: '重派' }).click();
        await p.getByTestId('ended-toggle').click();
        await expect(b).toContainText('完成');
        await b.locator('.card-more summary').click();
        await b.getByRole('button', { name: '詳情' }).click();
        await expect(p.locator('.attempt')).toHaveCount(2);
    });
});
test('缺交付物要確認才視為完成', async ({ desktop }) => {
    await session(desktop, async p => {
        await seed(p, '[[fake:plain]]', 'missing.md');
        const b = card(p, 'B');
        await expect(b).toContainText('缺交付物');
        await b.getByRole('button', { name: '視為完成', exact: true }).click();
        await b.getByRole('button', { name: '確認視為完成' }).click();
        await expect(b.locator('.work-status')).toHaveText('完成');
    });
});
test('重開不派工，保留正式用量及起點', async ({ desktop }) => {
    let before: number[][] = [],
        tokens = '';
    const root = await session(desktop, async p => {
        await seed(p, '[[fake:approval]]');
        await expect(card(p, 'B')).toContainText('等你批准');
        before = await p.evaluate(async () =>
            (await window.coop.snapshot()).state.tasks[0].assignments.map(a =>
                a.attempts.map(r => r.startedAt),
            ),
        );
        tokens = await p
            .locator('tbody tr')
            .last()
            .locator('td')
            .allTextContents()
            .then(a => a.slice(0, 6).join('|'));
    });
    await session(
        desktop,
        async p => {
            await p.getByRole('button', { name: /● 蜂群驗證/ }).click();
            await p.getByTestId('board-more').click();
            await expect(card(p, 'B')).toContainText('已停止');
            const q = await p.evaluate(async () => (await window.coop.snapshot()).state.tasks[0]);
            expect(q.assignments.map(a => a.attempts.map(r => r.startedAt))).toEqual(before);
            expect(
                (await p.locator('tbody tr').last().locator('td').allTextContents()).slice(0, 6).join('|'),
            ).toBe(tokens);
            await expect(p.locator('.timeline').first()).toContainText('第 1 次');
        },
        root,
    );
});
