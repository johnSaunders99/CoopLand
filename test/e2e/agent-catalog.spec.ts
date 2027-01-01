import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, base, screens } from './desktop';
import { languages, t } from '../../src/shared/i18n';
for (const lang of languages)
    test(`catalog / ${lang}: local version states and screenshot`, async ({ desktop }) => {
        const root = fs.mkdtempSync(path.join(base, 'catalog-')),
            p = await desktop.open(root, 'catalog-old', true, { language: lang });
        await p.locator('.prefs').click();
        await p.getByRole('button', { name: t(lang, 'settings.addIsland'), exact: true }).click();
        await expect(p.locator('.catalog-more')).not.toHaveAttribute('open', '');
        await p.locator('.catalog-more > summary').click();
        for (const [id, state] of [
            ['codex', 'installed'],
            ['antigravity', 'old'],
            ['qwen', 'missing'],
            ['deepseek', 'setup'],
        ]) {
            const row = p.getByTestId('agent-' + id);
            await expect(row).toHaveAttribute('data-state', state);
            await expect(row.locator('summary')).toContainText(t(lang, 'agents.' + state));
        }
        await expect(p.getByTestId('agent-antigravity')).toContainText('1.5.0');
        await expect(p.getByTestId('agent-antigravity').locator('.agent-add')).toHaveCount(0);
        await p.getByTestId('agent-antigravity').locator('summary').click();
        const catalog = p.getByTestId('agent-catalog');
        // Room for the settings tabs and the sticky save bar around the scrolling pane.
        const height = await catalog.evaluate(el => Math.ceil(el.getBoundingClientRect().height) + 260);
        await p.setViewportSize({ width: 1280, height: Math.max(800, height) });
        await catalog.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await expect(catalog.locator('.agent-row')).toHaveCount(15);
        await expect(catalog).toBeInViewport({ ratio: 1 });
        await expect(p.getByTestId('agent-custom-acp')).toBeInViewport({ ratio: 1 });
        await catalog.screenshot({ path: path.join(screens, 'agents-' + lang + '.png') });
    });
test('DeepSeek setup, exact external URL policy and a token-only fake turn', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'catalog-endpoint-')),
        p = await desktop.open(root, 'plain', true);
    await p.locator('.prefs').click();
    await p.getByRole('button', { name: t('zh-TW', 'settings.addIsland'), exact: true }).click();
    const row = p.getByTestId('agent-deepseek');
    await row.locator('.agent-add').click();
    // 12/11: a new island is automatic when automatic already draws the catalog character.
    await expect(p.getByTestId('appearance-character')).toHaveValue('');
    await expect(p.locator('.arch-portrait:not([aria-hidden])')).toHaveAttribute('aria-label', 'DeepSeek');
    await p.getByTestId('settings-tab-data').click();
    await p.getByLabel('建立回合檢查點').uncheck();
    await p.getByRole('button', { name: '儲存設定' }).click();
    await expect(p.locator('.settings')).toBeHidden();
    const island = await p.evaluate(async () =>
        (await window.coop.snapshot()).settings.islands.find(i => i.preset === 'deepseek')!,
    );
    await p.locator('.prefs').click();
    await p
        .locator('.tabs')
        .getByRole('button', { name: t('zh-TW', 'dsh.endpoint'), exact: true })
        .click();
    await p.getByRole('button', { name: t('zh-TW', 'agents.showFile') }).click();
    await expect
        .poll(() => desktop.application().evaluate(() => (globalThis as any).coopTest().revealed))
        .toEqual(Array(2).fill(path.join(island.home, 'settings.json')));
    await p.getByRole('button', { name: '儲存設定' }).click();
    await expect(p.locator('.settings')).toBeHidden();
    expect(island.home).toBe(path.join(root, 'endpoints', island.id));
    expect(JSON.parse(fs.readFileSync(path.join(island.home, 'settings.json'), 'utf8')).env).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    });
    expect(
        await p.evaluate(async () => {
            await window.coop.agentLink('https://platform.deepseek.com/api_keys');
            try {
                await window.coop.agentLink('https://platform.deepseek.com/api_keys?next=other');
                return false;
            } catch {
                return true;
            }
        }),
    ).toBe(true);
    const tid = await p.evaluate(async id => {
        const a = window.coop,
            project = (await a.project())!,
            tid = await a.create(project, id);
        const th = (await a.snapshot()).state.threads.find(t => t.id === tid)!;
        await a.send(tid, '[[fake:plain]]', th.options);
        return tid;
    }, island.id);
    await expect
        .poll(() =>
            p.evaluate(
                async id => (await window.coop.snapshot()).logs[id]?.some(e => e.kind === 'turn.ended'),
                tid,
            ),
        )
        .toBe(true);
    await p.getByRole('button', { name: '額度與用量 →' }).click();
    const endpoint = p.locator('.quota-page').getByTestId('quota-others');
    await endpoint.locator('summary').click();
    await expect(endpoint.getByText(island.name, { exact: true })).toBeVisible();
    await expect(endpoint).toContainText(t('zh-TW', 'r61Meter.notConnected'));
    await expect(endpoint.getByTestId('quota-refresh')).toHaveCount(0);
    await expect(endpoint.locator('progress')).toHaveCount(0);
    const book = p.locator('.scrollbook table').first(),
        turn = book.locator('tbody tr').filter({ hasText: 'DeepSeek' });
    await expect(turn.locator('td').nth(7)).toHaveText('—');
    await expect(turn.locator('td').nth(8)).toHaveText('0');
    await expect(turn.locator('td').nth(6)).not.toHaveText('—');
});
