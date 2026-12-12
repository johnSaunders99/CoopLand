import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
import { verifiedCli } from '../../src/shared/cli-versions';
const zh = (k: string, args?: Record<string, string | number>) => t('zh-TW', k, args);
const select = (p: Page, name: string) => p.locator('nav button.thread').filter({ hasText: name }).click();

// 24c: quiet hints, never a dialog: a CLI newer than the verified one, a model the island's list leaves out, and Codex
// running a model on fallback metadata.
test('24c: a newer CLI, a model missing from the list and Codex fallback metadata get quiet hints', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'cli-'));
    let p = await desktop.open(root, 'plain', true);
    const ids = await p.evaluate(async () => {
        const api = window.coop,
            s = (await api.snapshot()).settings;
        s.checkpoints.enabled = false;
        await api.settings(s);
        return Object.fromEntries(s.islands.map(i => [i.provider, i.id]));
    });
    await desktop.crash();
    // As if the Claude island had reported a newer CLI earlier; no Claude turn runs here, so nothing replaces it.
    fs.writeFileSync(
        path.join(root, 'cli-versions.json'),
        JSON.stringify({ [ids.claude]: { version: '9.1.0', at: 1 } }),
    );
    p = await desktop.open(root, 'plain', true);
    await p.evaluate(async () => {
        const api = window.coop,
            s = (await api.snapshot()).settings,
            project = (await api.project())!;
        const codex = s.islands.find(i => i.provider === 'codex')!,
            claude = s.islands.find(i => i.provider === 'claude')!;
        const a = await api.create(project, codex.id);
        await api.rename(a, 'Fallback');
        await api.send(a, '[[fake:fallback]]', { permission: 'ask', effort: '', model: '' });
        const b = await api.create(project, claude.id);
        await api.rename(b, 'Newer CLI');
    });
    await select(p, 'Fallback');
    const notice = p.getByTestId('cli-notice');
    await expect(notice).toHaveText(zh('cli.fallbackModel', { model: 'gpt-6.2-astra' }), { timeout: 20000 });
    await expect
        .poll(() =>
            p.evaluate(async () =>
                Object.values((await window.coop.snapshot()).cliVersions ?? {})
                    .map(v => v.version)
                    .sort(),
            ),
        )
        .toEqual(['9.1.0', verifiedCli.codex].sort());
    await expect(p.getByTestId('cli-newer')).toHaveCount(0); // the Codex CLI here is the verified one
    // Other model: a name the Codex list (the fake lists "fixture") does not have.
    await p.getByRole('button', { name: zh('modes.options'), exact: true }).click();
    const picker = p.getByTestId('model-picker');
    await expect(picker.locator('option[value="fixture"]')).toHaveCount(1, { timeout: 20000 });
    await picker.selectOption(':other-model:');
    await p.getByRole('textbox', { name: zh('models.other') }).fill('gpt-old');
    await expect(p.getByTestId('model-missing')).toHaveText(zh('models.notListed', { model: 'gpt-old' }));
    await p.screenshot({ path: path.join(screens, '24c-fallback-and-missing-zh-TW.png') });
    await picker.selectOption('fixture');
    await expect(p.getByTestId('model-missing')).toHaveCount(0);
    // The Claude conversation shows the newer CLI in its status line, with the details on hover.
    await select(p, 'Newer CLI');
    const newer = p.getByTestId('cli-newer');
    await expect(newer).toHaveText(zh('cli.newerShort', { version: '9.1.0' }));
    await expect(newer).toHaveAttribute(
        'title',
        zh('cli.newer', { version: '9.1.0', verified: verifiedCli.claude }),
    );
    // Island settings say the same.
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-islands').click();
    await p
        .locator('button[aria-pressed]')
        .filter({ hasText: zh('island.claude') })
        .click();
    await expect(p.getByTestId('cli-version')).toHaveText(
        zh('cli.version', { version: '9.1.0' }) +
            ' · ' +
            zh('cli.newer', { version: '9.1.0', verified: verifiedCli.claude }),
    );
    await p.screenshot({ path: path.join(screens, '24c-island-settings-zh-TW.png') });
    await expect(p.getByRole('dialog')).toHaveCount(0);
});
