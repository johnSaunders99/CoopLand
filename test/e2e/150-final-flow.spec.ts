import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, test } from './desktop';

test('a declared product is one action from Results; history and replacements are not current products', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'final-flow-'));
    const page = await desktop.open(root, 'plain', true);
    const task = await page.evaluate(async () => {
        const api = window.coop;
        const project = (await api.project())!;
        const island = (await api.snapshot()).settings.islands.find(i => i.provider === 'codex')!.id;
        const task = (await api.task({
            op: 'create',
            project,
            title: 'Field guide',
            goal: 'Prepare the guide',
            island,
        }))!;
        await api.task({
            op: 'draft',
            task,
            assignments: [
                {
                    key: 'JOIN',
                    island,
                    title: 'Prepare field guide',
                    brief: '[[fake:deliver:out/guide]]',
                    permission: 'ask',
                    effort: 'high',
                    gate: 'review',
                    writeScope: ['out/'],
                    dependsOn: [],
                    deliverables: ['out/guide'],
                    finalProduct: 'out/guide',
                },
            ],
        });
        await api.task({ op: 'approve', task });
        return task;
    });
    await page.locator('.task-link').filter({ hasText: 'Field guide' }).click();
    const open = page.getByTestId('show-result');
    await expect(page.locator('.delivery-name')).toHaveText('guide');
    await expect(page.locator('.workcard')).toHaveCount(0);
    await open.click();
    const file = page.getByTestId('reveal-product');
    await expect(file).toHaveCount(1);
    await expect(page.getByRole('dialog')).not.toContainText('out/guide');
    await file.click();
    const revealed = () =>
        desktop.application().evaluate(() => (globalThis as any).coopTest().revealed as string[]);
    const target = path.join(root, 'project', 'out', 'guide');
    await expect.poll(revealed).toEqual([target]);
    await page.locator('.delivery-review button.primary').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await open.click();
    await expect.poll(revealed).toEqual([target, target]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByTestId('board-more').click();
    await expect(page.getByTestId('file-activity')).toBeVisible();
    await page.getByTestId('file-activity').locator('summary').click();
    await expect(page.getByTestId('file-activity')).toContainText('out/guide');
    await page.getByTestId('evidence-back').click();
    await expect(page.locator('.delivery-name')).toHaveText('guide');
    const key = await page.evaluate(async id => (await window.coop.roundProducts(id)).items[0].key, task);
    fs.writeFileSync(target, 'replacement');
    expect(await page.evaluate(([id, k]) => window.coop.revealProduct(id, k), [task, key])).toBe(false);
    await expect(page.locator('.delivery-name')).toHaveCount(0);
    expect(await revealed()).toEqual([target, target]);
    const result = await page.evaluate(async id => {
        const t = (await window.coop.snapshot()).state.tasks.find(t => t.id === id)!;
        const a = t.assignments[0],
            r = a.attempts.at(-1)!;
        return [r.status, a.doneBy ?? null, r.decisions?.length];
    }, task);
    expect(result).toEqual(['missing', null, 1]);
});
