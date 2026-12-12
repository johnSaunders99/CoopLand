import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';

// COOPLAND_DATA fixes the folder in tests: the Storage section must say so, offer no move, and refuse one through IPC.
test('storage section shows the fixed folder, usage and checkpoint cleanup', async ({ desktop }) => {
    const dir = fs.mkdtempSync(path.join(base, 'storage-')),
        p = await desktop.open(dir, 'plain');
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-data').click();
    const box = p.getByTestId('storage-settings');
    await expect(box.getByTestId('storage-root')).toHaveText(path.resolve(dir));
    await expect(box.getByTestId('storage-fixed')).toHaveText(t('zh-TW', 'storage.fixedByEnv'));
    await expect(box.getByTestId('storage-move')).toHaveCount(0);
    await expect(box.getByTestId('storage-usage')).toBeVisible();
    const refused = await p.evaluate(() =>
        window.coop.storage.move().then(
            () => '',
            e => String(e?.message ?? e),
        ),
    );
    expect(refused).toContain(t('zh-TW', 'storage.fixedByEnv'));
    const info = await p.evaluate(() => window.coop.storage.info());
    expect(info.fixed).toBe(true);
    expect(info.pending).toBeUndefined();
    expect(info.usage.total).toBeGreaterThan(0);
    await box.getByRole('button', { name: t('zh-TW', 'storage.clearCache'), exact: true }).click();
    await expect(box).toContainText(t('zh-TW', 'storage.cacheCleared'));
    await p.getByTestId('checkpoint-clean').click();
    await expect(
        p.getByRole('alert').filter({ hasText: t('zh-TW', 'checkpoint.cleaned', { n: 0, size: '0 KB' }) }),
    ).toBeVisible();
    expect(
        await p.evaluate(() =>
            window.coop.checkpoints.prune(1.5, 10).then(
                () => 'ok',
                () => 'refused',
            ),
        ),
    ).toBe('refused');
    await box.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(screens, '18-storage-zh-TW.png') });
    await p.getByTestId('checkpoint-clean').evaluate(e => e.scrollIntoView({ block: 'center' }));
    await p.screenshot({ path: path.join(screens, '18-checkpoint-clean-zh-TW.png') });
});
