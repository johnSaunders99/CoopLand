import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { defaults, uuid } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
import { base, test } from './desktop';

test('opening the ledger does not refresh; single and bulk reads are explicit', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'quota-manual-'));
    const settings = defaults('zh-TW');
    const [codex, claude] = settings.islands;
    settings.mode = 'agent';
    settings.onboarded = true;
    settings.islands.push({
        ...codex,
        id: uuid(),
        name: 'Harness',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
    });
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    const page = await desktop.open(root, 'plain', true);
    const cards = page.locator('.quota-cards article');
    const read = () => page.evaluate(async () => Object.keys((await window.coop.snapshot()).quota ?? {}));
    const label = (key: string) => t('zh-TW', key);
    const row = page.locator('.quota-row').filter({ hasText: codex.name });
    await expect(row.locator('progress')).toHaveCount(0);
    await row.click();
    await expect(page.locator('.quota-popover')).toContainText(label('delivery.noReading'));
    expect(await read()).toEqual([]);
    await page.keyboard.press('Escape');
    await page.locator('.quota-open').click();
    await expect(cards.getByText(label('delivery.noReading'), { exact: true })).toHaveCount(2);
    await expect(cards.filter({ hasText: 'Harness' })).toHaveCount(0);
    const others = page.locator('.quota-page').getByTestId('quota-others');
    await others.locator('summary').click();
    await expect(others.getByText('Harness', { exact: true })).toBeVisible();
    await expect(others.getByTestId('quota-refresh')).toHaveCount(0);
    const island = cards.filter({ hasText: codex.name });
    await island
        .getByRole('button', { name: t('zh-TW', 'delivery.checkQuota', { name: codex.name }), exact: true })
        .click();
    await expect(island.locator('.quota-sources > summary progress')).toBeVisible();
    await expect(row.locator('progress')).toHaveCount(1);
    expect(await read()).toEqual([codex.id]);
    await page.getByRole('button', { name: label('ledger.refreshAll'), exact: true }).click();
    await expect(
        cards.filter({ hasText: claude.name }).locator('.quota-sources > summary progress'),
    ).toBeVisible();
    expect((await read()).sort()).toEqual([codex.id, claude.id].sort());
});
