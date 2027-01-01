import path from 'node:path';
import { expectAgyMeter } from './quota-view';
import fs from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base, screens } from './desktop';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
const root = () => fs.mkdtempSync(path.join(base, 'dsh-'));
const button = (p: Page, key: string) => p.getByRole('button', { name: t('zh-TW', key), exact: true });
const shot = (p: Page, name: string) => p.screenshot({ path: path.join(screens, `21-${name}-zh-TW.png`) });
test('DeepSeek Pro leads the island and Flash is a separately saved worker and resident', async ({
    desktop,
}) => {
    const dir = root(),
        cfg = defaults('zh-TW');
    const island = {
        ...cfg.islands[0],
        provider: 'acp' as const,
        preset: 'dsh',
        args: ['--profile', 'acp'],
        name: 'DeepSeek',
        character: '',
    };
    const pro = '["deepseek-account","deepseek-v4-pro"]',
        flash = '["deepseek-account","deepseek-flash"]';
    fs.writeFileSync(
        path.join(dir, 'settings.json'),
        JSON.stringify({ ...cfg, islands: [island], mode: 'agent', onboarded: true }),
    );
    const p = await desktop.open(dir, 'dsh', true);
    await p.locator('.prefs').click();
    await button(p, 'r7.refresh').click();
    await p.getByTestId('model-picker').selectOption(pro);
    await p.getByTestId('worker-model-picker').selectOption(flash);
    await expect(p.getByTestId('appearance-resident-deepseek_pro')).toContainText('DeepSeek Pro');
    await expect(p.getByTestId('appearance-resident-deepseek')).toContainText('DeepSeek Flash');
    await expect(p.getByTestId('appearance-resident-deepseek_s')).toHaveCount(0);
    await button(p, 'settings.saveSettings').click();
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).settings.islands[0].workerModel))
        .toBe(flash);
    await desktop.close();
    const reopened = await desktop.open(dir, 'dsh', true);
    await reopened.locator('.prefs').click();
    await expect(reopened.getByTestId('model-picker')).toHaveValue(pro);
    await expect(reopened.getByTestId('worker-model-picker')).toHaveValue(flash);
});
test('installed Harness is preselected, creates a reef, negotiates an account model and explains missing credentials', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'dsh', true, { firstRun: true }),
        d = p.getByTestId('agent-dsh');
    await expect(d.locator('input')).toBeChecked();
    await expect(d).toContainText('0.2.2-rc.5');
    await shot(p, 'welcome-dsh');
    await p.locator('.catalog-more > summary').click();
    await expect(p.getByTestId('agent-deepseek').locator('input')).toBeEnabled();
    await expect(p.getByTestId('agent-deepseek').locator('input')).not.toBeChecked();
    await button(p, 'modes.create').click();
    await expect(p.locator('dialog')).toHaveCount(0);
    const island = await p.evaluate(async () =>
        (await window.coop.snapshot()).settings.islands.find(i => i.preset === 'dsh')!,
    );
    expect(island.home).toBe('');
    const tile = p.getByTestId('island-' + island.id);
    await expect(tile).toHaveAttribute('data-theme', 'reef');
    await expect(tile).toHaveAttribute('data-character', 'deepseek');
    await enterIsland(p, tile);
    const chat = p.getByTestId('island-chat'),
        input = chat.locator('textarea'),
        model = chat.getByLabel(t('zh-TW', 'chat.model'), { exact: true });
    await input.fill('請回覆 alpha');
    await button(p, 'modes.folder').click();
    await button(p, 'chat.send').click();
    await expect(chat.locator('.bubble.assistant')).toContainText('alpha');
    await expect(chat.getByTestId('usage-estimate')).toHaveText(
        new RegExp(
            '^' +
                t('zh-TW', 'usage.estimatedInput', { n: '@' })
                    .replace(/[()（）]/g, m => '\\' + m)
                    .replace('@', '[0-9,]+') +
                '$',
        ),
    );
    await button(p, 'modes.options').click();
    await expect(model).toHaveValue('["deepseek-account","deepseek-flash"]');
    expect(await model.locator('optgroup').evaluateAll(es => es.map(e => e.getAttribute('label')))).toEqual([
        'DeepSeek',
        'DeepSeek Account',
    ]);
    const effort = chat.getByLabel(t('zh-TW', 'stats.effort'), { exact: true });
    const turns = () =>
        p.evaluate(
            async () =>
                Object.values((await window.coop.snapshot()).logs)
                    .flat()
                    .filter(e => e.kind === 'turn.started').length,
        );
    const before = await turns();
    await chat.getByTestId('model-refresh').click();
    await expect(chat.getByTestId('model-refresh')).toHaveAttribute('aria-busy', 'false');
    await expect(effort.locator('option[value=""]')).toContainText(t('zh-TW', 'chat.defaultEffort'));
    await expect(effort.locator('option:not([value=""])')).toHaveText(['off', 'low', 'high', 'max']);
    await effort.selectOption('max');
    await expect(chat.getByTestId('effort-refresh')).toHaveCount(0);
    await chat.getByTestId('model-refresh').click();
    await expect(chat.getByTestId('model-refresh')).toHaveAttribute('aria-busy', 'false');
    await expect(effort).toHaveValue('max');
    expect(await turns()).toBe(before);
    await effort.selectOption('');
    // Native popup menus live outside the page capture. Expose the same native options as a listbox for this capture only.
    await model.evaluate((e: HTMLSelectElement) => {
        const b = e.getBoundingClientRect();
        e.size = 6;
        Object.assign(e.style, {
            position: 'fixed',
            zIndex: 100,
            left: b.x + 'px',
            bottom: innerHeight - b.bottom + 'px',
            width: '260px',
            height: 'auto',
        });
    });
    try {
        await model.focus();
        await shot(p, 'dsh-island-chat');
    } finally {
        await model.evaluate(e => {
            e.removeAttribute('size');
            e.removeAttribute('style');
        });
    }
    await model.selectOption('["deepseek-official","deepseek-v4-flash"]');
    // No ACP modes on Harness: it asks for each request, or CoopLand answers them (Turbo).
    const access = p.getByTestId('permission');
    await expect(access.locator('option')).toHaveText([
        t('zh-TW', 'chat.askEachTime'),
        t('zh-TW', 'models.turboOption'),
    ]);
    await expect(access).toHaveValue('');
    await button(p, 'modes.options').click();
    await input.fill('測試另一個模型');
    await button(p, 'chat.send').click();
    await expect(chat.getByRole('button', { name: /dsh web/ })).toBeVisible();
    await expect(chat.locator('.alert')).toHaveCount(0);
    await shot(p, 'dsh-keyneeded');
});
test('preset-free agy shows command, name mismatch and numerical usage; Harness has no refresh', async ({
    desktop,
}) => {
    const dir = root(),
        cfg = defaults('zh-TW'),
        [a, b] = cfg.islands;
    cfg.islands = [
        { ...a, name: 'DeepSeek', provider: 'acp', args: ['acp'] },
        { ...b, name: 'DeepSeek Harness', provider: 'acp', preset: 'dsh', args: ['--profile', 'acp'] },
    ];
    fs.writeFileSync(
        path.join(dir, 'settings.json'),
        JSON.stringify({ ...cfg, mode: 'agent', onboarded: true }),
    );
    const p = await desktop.open(dir, 'plain', true);
    await p.locator('.prefs').click();
    const cmd = p.getByTestId('island-command');
    await expect(cmd.locator('code')).toHaveText('agy acp');
    await expect(cmd.getByRole('note')).toContainText('Antigravity');
    await shot(p, 'island-command');
    await p.locator('.quota-open').click();
    const cards = p.locator('.quota-cards article'),
        legacy = cards.filter({ has: p.getByRole('heading', { name: 'DeepSeek', exact: true }) }),
        others = p.locator('.quota-page').getByTestId('quota-others');
    await legacy.getByTestId('quota-refresh').click();
    await expectAgyMeter(p, 'DeepSeek', legacy);
    await others.locator('summary').click();
    await expect(others).toContainText('DeepSeek Harness');
    await expect(others).toContainText(t('zh-TW', 'r61Meter.notConnected'));
    await expect(others.getByTestId('quota-refresh')).toHaveCount(0);
    await shot(p, 'legacy-agy-quota');
});
