import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, screens, test } from './desktop';

test('async Codex question: select, type, send without replacing a draft', async ({ desktop }) => {
    const dir = fs.mkdtempSync(path.join(base, 'async-question-'));
    const p = await desktop.open(dir, 'plain', true);
    await p.locator('.addProject').click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Codex 島' });
    await p.getByRole('button', { name: '新對話', exact: true }).click();
    const box = p.getByRole('textbox', { name: '訊息', exact: true });
    await box.fill('[[fake:async-question]]');
    await p.getByRole('button', { name: '送出 ↑' }).click();
    const card = p.locator('.conversation .questions');
    await expect(card).toBeVisible();
    await box.fill('draft');
    await card.getByRole('button', { name: 'B', exact: true }).click();
    await expect(card.locator('.primary')).toBeDisabled();
    await card.locator('input').last().fill('notes');
    await card.locator('.primary').click();
    await expect(card).toHaveCount(0);
    await expect(p.locator('.bubble.agent').last()).toContainText('received');
    await expect(p.locator('.bubble.agent').last()).toContainText('notes');
    await expect(box).toHaveValue('draft');
});

// Codex Plan mode: pick 規劃, answer Codex's question, read the plan, then "照這個計畫做" goes back to the chosen access.
test('Codex plan mode: question card, plan card, then carry out the plan', async ({ desktop }) => {
    test.setTimeout(90000);
    const dir = fs.mkdtempSync(path.join(base, 'plan-')),
        p = await desktop.open(dir, 'plain', true);
    await p.getByRole('button', { name: '新增專案', exact: false }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Codex 島' });
    await p.getByRole('button', { name: '新對話', exact: true }).click();
    const box = p.getByRole('textbox', { name: '訊息', exact: true }),
        sendIt = async (text: string) => {
            await box.fill(text);
            await p.getByRole('button', { name: '送出 ↑' }).click();
        };
    // The first turn starts Codex, which lists its modes.
    await sendIt('[[fake:plain]]');
    // The access menu lives in the collapsed 選項 panel.
    const access = p.getByTestId('permission'),
        options = async () => {
            if (!(await access.isVisible()))
                await p.getByRole('button', { name: '選項', exact: true }).click();
        };
    await expect(p.locator('.bubble.user')).toHaveCount(1);
    await expect(p.getByRole('button', { name: '送出 ↑' })).toBeVisible();
    await options();
    await expect(access.locator('option[value="plan"]')).toHaveCount(1, { timeout: 30000 });
    await expect(access).toBeEnabled({ timeout: 30000 });
    await access.selectOption('full');
    await access.selectOption('plan');
    await sendIt('規劃一下');
    const question = p.locator('.conversation .questions');
    await question.getByRole('button', { name: '後端' }).click({ timeout: 30000 });
    await question.locator('.primary').click();
    const card = p.getByTestId('plan-card');
    await expect(card).toContainText('先看後端的程式', { timeout: 30000 });
    await p.screenshot({ path: path.join(screens, 'plan-card.png') });
    await card.getByTestId('plan-go').click();
    await options();
    await expect(access).toHaveValue('full');
    await expect(p.locator('.bubble.user').last()).toContainText('照上面的計畫實作。');
    await expect(card.getByTestId('plan-go')).toHaveCount(0);
});
