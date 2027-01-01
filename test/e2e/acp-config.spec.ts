import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { base, test } from './desktop';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';

test('custom ACP settings fetch, select and persist a grouped model before the first chat', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'acp-config-'));
    const cfg = defaults('zh-TW');
    cfg.islands = [
        {
            ...cfg.islands[0],
            provider: 'acp',
            preset: 'custom-acp',
            name: 'ACP',
            exe: path.join(root, 'fixture.exe'),
            args: ['--stdio'],
        },
    ];
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...cfg, onboarded: true, mode: 'agent' }),
    );
    const p = await desktop.open(root, 'acp-config', true);
    const field = (key: string) => p.locator('.settings').getByLabel(t('zh-TW', key), { exact: true });
    const models = p.locator('.settings').getByTestId('model-picker');
    const opaque = '["pool","v2:pro"]';
    await p.locator('.prefs').click();
    await expect(models.locator('optgroup')).toHaveCount(0);
    await field('models.refresh').click();
    await expect(models.locator('optgroup')).toHaveAttribute('label', 'Pool');
    await models.selectOption(opaque);
    await field('chat.defaultEffort').selectOption('max');
    await field('models.defaultMode').selectOption('review');
    await p.getByRole('button', { name: t('zh-TW', 'settings.saveSettings') }).click();
    await expect(p.locator('.settings')).toBeHidden();
    await p.locator('.prefs').click();
    await expect(models).toHaveValue(opaque);
    await expect(field('chat.defaultEffort')).toHaveValue('max');
    await expect(field('models.defaultMode')).toHaveValue('review');
    expect(await p.evaluate(async () => (await window.coop.snapshot()).state.threads.length)).toBe(0);
});
