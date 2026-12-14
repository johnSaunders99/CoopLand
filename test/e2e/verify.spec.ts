import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
const zh = (k: string, args?: Record<string, string | number>) => t('zh-TW', k, args);
const select = (p: Page) => p.locator('nav button.thread').filter({ hasText: 'Verify me' }).click();

// 24b: the command is set only in Settings › Projects; the Verify button runs it and the result folds open.
test('24b: set the verification command in Settings › Projects, run it from the conversation, read the result', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'verify-'));
    const p = await desktop.open(root, 'plain', true);
    fs.writeFileSync(
        path.join(root, 'project', 'check.cjs'),
        "if(process.argv[2]==='fail'){console.log('running 2 tests');console.error('FAIL src/a.test.ts > adds');process.exit(3)}console.log('all good')",
    );
    await p.evaluate(async () => {
        const api = window.coop,
            s = (await api.snapshot()).settings;
        s.checkpoints.enabled = false;
        await api.settings(s);
        const project = await api.project(),
            i = s.islands.find(i => i.provider === 'claude')!,
            id = await api.create(project!, i.id);
        await api.rename(id, 'Verify me');
        await api.send(id, '[[fake:plain]]', { permission: 'ask', effort: '', model: '' });
    });
    await select(p);
    // No command yet: the button says so and opens Settings › Projects.
    const run = p.getByTestId('verify-run');
    await expect(run).toHaveAttribute('title', zh('verify.setUp'));
    await run.click();
    await expect(p.getByTestId('projects-settings')).toBeVisible();
    await expect(p.getByTestId('settings-tab-projects')).toHaveAttribute('aria-selected', 'true');
    await p.getByTestId('verify-command').fill('node check.cjs fail');
    await p.getByTestId('verify-timeout').fill('2');
    await p.getByTestId('verify-save').click();
    await expect(p.getByTestId('project-verify').getByRole('status')).toHaveText(zh('verify.saved'));
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).state.projects[0].verify))
        .toEqual({ command: 'node check.cjs fail', timeoutMin: 2 });
    await p.screenshot({ path: path.join(screens, '24b-settings-projects-zh-TW.png') });
    // Extra folders: chosen in the system dialog (a test folder here), saved right away, removable.
    const extras = p.getByTestId('project-extra');
    await expect(extras).toContainText(zh('extra.none'));
    await extras.getByTestId('extra-add').click();
    await expect(extras.locator('code')).toHaveCount(1);
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).state.projects[0].extra?.length))
        .toBe(1);
    await p.screenshot({ path: path.join(screens, '30-extra-folders-zh-TW.png') });
    await extras.getByTestId('extra-remove').click();
    await expect(extras).toContainText(zh('extra.none'));
    await p.getByRole('button', { name: zh('tray.cancel') }).click();
    await select(p);
    await expect(run).toHaveAttribute('title', zh('verify.runTitle', { command: 'node check.cjs fail' }));
    await run.click();
    const row = p.getByTestId('verify-row');
    await expect(row.last()).toHaveAttribute('data-status', 'failed', { timeout: 20000 });
    await expect(row.last()).toContainText(zh('verify.failed', { code: 3 }));
    await row.last().locator('summary').click();
    await expect(row.last().locator('pre')).toContainText('FAIL src/a.test.ts > adds');
    await p.screenshot({ path: path.join(screens, '24b-verify-failed-zh-TW.png') });
    // A passing command, saved the same way.
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-projects').click();
    await p.getByTestId('verify-command').fill('node check.cjs pass');
    await p.getByTestId('verify-save').click();
    await expect(p.getByTestId('project-verify').getByRole('status')).toHaveText(zh('verify.saved'));
    await p.getByRole('button', { name: zh('tray.cancel') }).click();
    await select(p);
    await run.click();
    await expect(row).toHaveCount(2);
    await expect(row.last()).toHaveAttribute('data-status', 'passed', { timeout: 20000 });
    await expect(row.last()).toContainText(zh('verify.passed'));
    await expect(run).toBeEnabled();
});
