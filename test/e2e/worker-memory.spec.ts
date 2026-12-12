import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base } from './desktop';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';

// Each Codex or Claude island decides whether its workers use the user's own CLI memory. It starts on.
test('the worker memory switch starts on, saves off, and Claude islands name Claude Code auto memory', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'worker-memory-')),
        cfg = defaults('zh-TW'),
        [codex, claude] = cfg.islands;
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...cfg, onboarded: true, mode: 'agent' }),
    );
    const p = await desktop.open(root, 'plain', true);
    await p.locator('.prefs').click();
    await p.locator('.tabs').getByRole('button', { name: claude.name, exact: true }).click();
    await expect(p.getByTestId('worker-memory')).toBeChecked();
    await expect(p.locator('label.check').filter({ has: p.getByTestId('worker-memory') })).toContainText(
        t('zh-TW', 'settings.workerMemoryClaude'),
    );
    await p.locator('.tabs').getByRole('button', { name: codex.name, exact: true }).click();
    const box = p.getByTestId('worker-memory');
    await expect(box).toBeChecked();
    await box.uncheck();
    await box.scrollIntoViewIfNeeded();
    await p.screenshot({ path: '.cache/e2e/screens/worker-memory-off.png' });
    await p.getByRole('button', { name: '儲存設定' }).click();
    await expect
        .poll(() =>
            p.evaluate(
                async id =>
                    (await window.coop.snapshot()).settings.islands.find(i => i.id === id)?.workerMemory,
                codex.id,
            ),
        )
        .toBe(false);
    // Saving closes settings. Wait for that (slower on macOS CI), then reopen the Codex island tab.
    await expect(box).toHaveCount(0);
    await p.locator('.prefs').click();
    await p.locator('.tabs').getByRole('button', { name: codex.name, exact: true }).click();
    await expect(box).not.toBeChecked();
    await box.check();
    await p.getByRole('button', { name: '儲存設定' }).click();
    // Back on stores nothing on disk: the island falls back to the default.
    const saved = () =>
        JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).islands.find(
            (i: { id: string }) => i.id === codex.id,
        );
    await expect
        .poll(() =>
            p.evaluate(
                async id =>
                    (await window.coop.snapshot()).settings.islands.find(i => i.id === id)?.workerMemory,
                codex.id,
            ),
        )
        .toBeUndefined();
    await expect.poll(() => 'workerMemory' in saved()).toBe(false);
});
