import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test } from './desktop';

async function conversation(p: Page, label: string) {
    await p.getByRole('button', { name: '新增專案' }).first().click();
    await p.getByLabel('島', { exact: true }).selectOption({ label });
    await p.getByRole('button', { name: '＋ 新對話', exact: true }).click();
    return p.getByRole('textbox', { name: '訊息', exact: true });
}

test('Codex: unknown commands stay in the composer; both context actions use the conversation and leave the draft alone', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const p = await desktop.open(fs.mkdtempSync(path.join(base, 'slash-')), 'plain', true);
    const box = await conversation(p, 'Codex 島'),
        advice = p.getByTestId('context-advice'),
        line = p.getByTestId('compaction');
    const high = async (n: number) => {
        await box.fill('[[fake:context-high]]');
        await box.press('Control+Enter');
        await expect(p.locator('.conversation .receipt')).toHaveCount(n);
        await expect(p.getByTestId('context-used')).toContainText('82%');
    };
    // Codex lists its own commands; CoopLand does not check them and says so.
    await box.fill('/');
    const menu = p.getByTestId('slash-menu');
    await expect(menu.getByRole('option', { name: /\/review/ })).toHaveCount(1);
    await expect(menu).toContainText('碼嶼不檢查指令，會原樣交給 Codex 島');
    await box.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(p.locator('.bubble.user')).toHaveCount(0);
    await high(1);
    await expect(advice).toContainText('上下文已用 82%');
    await p.screenshot({ path: path.join(screens, 'context-advice.png') });
    await p.getByTestId('context-handoff').click();
    await expect(p.locator('dialog').getByLabel('交接摘要')).toBeVisible();
    await p.locator('dialog').getByRole('button', { name: '取消' }).click();
    await box.fill('/hand');
    await box.press('Enter');
    await expect(p.locator('dialog').getByLabel('交接摘要')).toBeVisible();
    await p.locator('dialog').getByRole('button', { name: '取消' }).click();
    await expect(box).toHaveValue('');
    await advice.getByRole('button', { name: '關閉' }).click();
    await high(2);
    await expect(advice).toHaveCount(0);
    await box.fill('/com');
    await box.press('Tab');
    await expect(box).toHaveValue('/compact ');
    await box.press('Enter');
    await expect(line).toContainText('上下文已壓縮（手動）');
    await expect(p.locator('.conversation .receipt')).toHaveCount(3);
    await high(4);
    await box.fill('keep this draft');
    await p.getByTestId('context-compact').click();
    await expect(line).toHaveCount(2);
    await expect(advice).toHaveCount(0);
    await expect(box).toHaveValue('keep this draft');
});

test('Claude: fallback, keyboard and pointer completion, local actions and folded manual/auto summaries', async ({
    desktop,
}) => {
    test.setTimeout(90000);
    const p = await desktop.open(fs.mkdtempSync(path.join(base, 'slash-')), 'plain', true);
    const box = await conversation(p, 'Claude 島'),
        menu = p.getByTestId('slash-menu'),
        line = p.getByTestId('compaction');
    await box.fill('/');
    await expect(menu).toContainText('開始對話後會列出');
    await expect(menu).toContainText('碼嶼不檢查指令，會原樣交給 Claude 島');
    await expect(menu.getByRole('option', { name: /\/goal/ })).toHaveCount(1);
    await box.fill('/handoff');
    await box.press('Enter');
    await expect(p.locator('.slash-feedback')).toContainText('先開始對話，才能交接。');
    await box.fill('[[fake:compact]]');
    await box.press('Control+Enter');
    await expect(p.locator('.conversation .receipt')).toHaveCount(1);
    await box.fill('/');
    const choices = menu.getByRole('option');
    // The common list (11) plus Claude's own loop, batch, simplify and debug.
    await expect(choices).toHaveCount(15);
    await box.press('ArrowDown');
    await expect(choices.nth(1)).toHaveAttribute('aria-selected', 'true');
    await p.screenshot({ path: path.join(screens, 'slash-menu.png') });
    await choices.filter({ hasText: '/model' }).click();
    await expect(p.getByRole('button', { name: '選項', exact: true })).toHaveAttribute(
        'aria-expanded',
        'true',
    );
    await box.fill('/clear');
    await box.press('Enter');
    await expect(p.locator('.slash-feedback')).toContainText('＋ 新對話');
    await box.fill('/MPA');
    await expect(choices.locator('strong')).toHaveText('mpa');
    await box.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(box).toHaveValue('/compact ');
    await expect(p.locator('.bubble.user')).toHaveCount(1);
    await box.press('Enter');
    await expect(line).toContainText('38,091 → 7,295 token');
    await expect(p.locator('.conversation .receipt')).toHaveCount(2);
    await expect(line.locator('details')).not.toHaveAttribute('open', '');
    await line.locator('summary').click();
    await expect(line).toContainText('Primary Request');
    await line.locator('summary').click();
    await box.fill('[[fake:auto-compact]]');
    await box.press('Control+Enter');
    await expect(line.last()).toContainText('上下文已壓縮（自動）');
    await expect(p.locator('.conversation .receipt')).toHaveCount(3);
    await expect(p.locator('.bubble.user')).toHaveCount(3);
    await p.screenshot({ path: path.join(screens, 'compaction.png') });
});
