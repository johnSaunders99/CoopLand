import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, screens, test } from './desktop';

// Codex Plan mode: pick 規劃, answer Codex's question, read the plan, then "照這個計畫做" goes back to the chosen access.
test('Codex plan mode: question card, plan card, then carry out the plan', async ({ desktop }) => {
    test.setTimeout(90000);
    const dir = fs.mkdtempSync(path.join(base, 'plan-')),
        p = await desktop.open(dir, 'plain', true);
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Codex 島' });
    await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
    const box = p.getByRole('textbox', { name: '訊息', exact: true }),
        sendIt = async (text: string) => {
            await box.fill(text);
            await p.getByRole('button', { name: '送出 ↑' }).click();
        };
    // The first turn starts Codex, which lists its modes.
    await sendIt('[[fake:plain]]');
    const access = p.getByTestId('permission');
    await expect(access.locator('option[value="plan"]')).toHaveCount(1, { timeout: 30000 });
    await expect(access).toBeEnabled({ timeout: 30000 });
    await access.selectOption('full');
    await access.selectOption('plan');
    await sendIt('規劃一下');
    await p.getByRole('button', { name: '後端', exact: true }).click({ timeout: 30000 });
    await p.locator('.questions .primary').click();
    const card = p.getByTestId('plan-card');
    await expect(card).toContainText('先看後端的程式', { timeout: 30000 });
    await p.screenshot({ path: path.join(screens, 'plan-card.png') });
    await card.getByTestId('plan-go').click();
    await expect(access).toHaveValue('full');
    await expect(p.locator('.bubble.user').last()).toContainText('照上面的計畫實作。');
    await expect(card.getByTestId('plan-go')).toHaveCount(0);
});
