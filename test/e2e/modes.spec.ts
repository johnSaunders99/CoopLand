import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base, screens } from './desktop';
import { expectTip } from './tip';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
const root = () => fs.mkdtempSync(path.join(base, 'modes-'));
const shot = (p: Page, name: string) => p.screenshot({ path: path.join(screens, '20-' + name + '.png') });
const B = (p: Page, key: string) => p.getByRole('button', { name: t('zh-TW', key), exact: true });
async function layout(p: Page, wide: boolean) {
    await expect
        .poll(async () => {
            const room = await p.getByTestId('room').boundingBox(),
                chat = await p.getByTestId('island-chat').boundingBox();
            return (
                !!room &&
                !!chat &&
                (wide ? room.x + room.width <= chat.x + 1 : room.y + room.height <= chat.y + 1)
            );
        })
        .toBe(true);
    if (!wide) {
        await expect
            .poll(() => p.locator('.island-chat .conversation').evaluate(el => el.clientHeight))
            .toBeGreaterThanOrEqual(300);
        expect(
            await p
                .getByTestId('room')
                .evaluate(el => el.getBoundingClientRect().height <= innerHeight * 0.35),
        ).toBe(true);
    }
    expect(
        await p.locator('.compose textarea').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
    ).toBe(true);
}
test('fresh scan, room chat, folder, approval, thread selection and mode continuity', async ({ desktop }) => {
    test.setTimeout(90000);
    const p = await desktop.open(root(), 'plain', true, { firstRun: true });
    const api = () => p.evaluate(() => window.coop.snapshot()),
        mode = (key: string) => p.getByTestId('mode-' + key),
        T = (id: string) => p.getByTestId(id);
    await expect(mode('island')).toHaveAttribute('aria-pressed', 'true');
    await expect(p.locator('.app > aside')).toHaveCount(0);
    await expect(T('agent-antigravity').locator('input')).toBeChecked();
    await expect(T('agent-deepseek').locator('input')).not.toBeChecked();
    await shot(p, 'welcome-zh-TW');
    await B(p, 'modes.create').click();
    await expect(p.locator('dialog')).toHaveCount(0);
    let s = await api();
    expect(s.settings.islands.map(i => i.preset).sort()).toEqual(['antigravity', 'claude', 'codex']);
    expect(s.settings.islands.map(i => i.name).sort()).toEqual(['Antigravity', 'Claude Code', 'Codex']);
    expect(s.settings.onboarded).toBe(true);
    const i = s.settings.islands.find(i => i.preset === 'claude')!;
    await B(p, 'modes.scan').click();
    await expect(T('agent-claude')).toHaveAttribute('data-state', 'installed');
    await expect(T('agent-claude').locator('input')).toBeDisabled();
    await B(p, 'modes.later').click();
    await enterIsland(p, T('island-' + i.id));
    const chat = T('island-chat'),
        input = chat.locator('textarea'),
        title = '[[fake:plain]] ' + 'Island notes '.repeat(4);
    await expect(T('room')).toHaveAttribute('data-room', 'claude');
    const toggle = B(p, 'modes.options'),
        effort = chat.getByLabel(t('zh-TW', 'stats.effort'), { exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(effort).toHaveCount(0);
    await toggle.click();
    await effort.selectOption('low');
    await toggle.click();
    await expect(toggle.locator('.option-dot')).toBeVisible();
    await expectTip(toggle, t('zh-TW', 'stats.effort') + t('zh-TW', 'punct.colon') + 'low');
    await input.fill(title);
    await expect(B(p, 'chat.send')).toBeDisabled();
    await B(p, 'modes.folder').click();
    await expect(input).toHaveValue(title);
    await input.press('Control+Enter');
    await expect(chat.locator('.bubble.assistant')).toBeVisible();
    const tid = await T('local-thread').inputValue();
    await expect
        .poll(async () => (await api()).state.threads.find(th => th.id === tid)?.title)
        .toBe(title.trim().slice(0, 40));
    await expect(chat.locator('.receipt')).toBeVisible();
    await toggle.click();
    await expect(effort).toHaveValue('low');
    await toggle.click();
    await input.fill('[[fake:approval]]');
    await input.press('Control+Enter');
    await B(p, 'inbox.allow').click();
    await expect(chat.locator('.approval')).toContainText(t('zh-TW', 'chat.allowed'));
    await expect(chat.locator('.receipt')).toHaveCount(2);
    const snapshot = await api();
    expect(snapshot.state.threads.find(th => th.id === tid)?.options.effort).toBe('low');
    expect(snapshot.logs[tid].filter(e => e.kind === 'turn.started').map(e => e.data.effort)).toEqual([
        'low',
        'low',
    ]);
    await layout(p, true);
    await shot(p, 'island-chat-zh-TW');
    await toggle.click();
    await p.screenshot({ path: path.join(screens, '20b-island-options-open-zh-TW.png') });
    await toggle.click();
    await desktop
        .application()
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
    await layout(p, false);
    await shot(p, 'island-chat-narrow-zh-TW');
    await desktop
        .application()
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
    const language = (language: 'en' | 'zh-TW') =>
        p.evaluate(async language => {
            const a = window.coop,
                { settings } = await a.snapshot();
            await a.settings({ ...settings, language });
        }, language);
    await language('en');
    await expect(p.locator('.island-chat-head label')).toContainText(t('en', 'modes.localChat'));
    await shot(p, 'island-chat-en');
    await language('zh-TW');
    await T('local-thread').selectOption('');
    await input.fill('[[fake:plain]] second conversation');
    await input.press('Control+Enter');
    await expect(chat.locator('.bubble.assistant')).toBeVisible();
    expect(await T('local-thread').inputValue()).not.toBe(tid);
    await T('local-thread').selectOption(tid);
    await B(p, 'modes.inAgent').click();
    await expect(p.locator('nav .thread.selected')).toContainText(title.trim().slice(0, 40));
    await shot(p, 'agent-mode-zh-TW');
    await mode('island').click();
    await expect(T('local-thread')).toHaveValue(tid);
    await T('room-open').click();
    await expect(chat).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(T('archipelago')).toBeVisible();
    await enterIsland(p, T('island-dock'));
    await expect(T('dock-inbox').locator('.inboxpage')).toBeVisible();
    await expect(chat).toHaveCount(0);
    await p.locator('.prefs').click();
    await B(p, 'settings.addIsland').click();
    await expect(T('agent-claude')).toHaveAttribute('data-state', 'installed');
    await T('agent-catalog').evaluate(e => e.scrollIntoView({ block: 'center' }));
    await shot(p, 'catalog-featured-zh-TW');
});
test('opt-in endpoint shows setup, without reading the endpoint file', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true, { firstRun: true, language: 'de' });
    const select = p.getByTestId('agent-deepseek').locator('input');
    await expect(select).toBeEnabled();
    await shot(p, 'welcome-de');
    await select.check();
    await p.getByRole('button', { name: t('de', 'modes.create') }).click();
    await expect(p.locator('dialog')).toContainText(t('de', 'agents.endpointSetup'));
    await p.getByRole('button', { name: t('de', 'chat.close'), exact: true }).click();
    const s = await p.evaluate(() => window.coop.snapshot());
    expect(s.settings.islands).toHaveLength(4);
    const i = s.settings.islands.find(i => i.preset === 'deepseek')!;
    expect(i.provider).toBe('claude');
    await expect(p.getByTestId('island-' + i.id)).toHaveAttribute('data-character', 'deepseek');
    await expect(p.getByTestId('island-' + i.id)).toHaveAttribute('data-theme', 'reef');
});
test('later keeps starter islands and does not repeat on restart', async ({ desktop }) => {
    const dir = root(),
        p = await desktop.open(dir, 'plain', true, { firstRun: true });
    const ids = await p.evaluate(async () => (await window.coop.snapshot()).settings.islands.map(i => i.id));
    await B(p, 'modes.later').click();
    await expect(p.locator('dialog')).toHaveCount(0);
    await desktop.close();
    const q = await desktop.open(dir, 'plain', true, { firstRun: true });
    await expect(q.getByTestId('archipelago')).toBeVisible();
    await expect(q.locator('dialog')).toHaveCount(0);
    const s = await q.evaluate(() => window.coop.snapshot());
    expect(s.settings.onboarded).toBe(true);
    expect(s.settings.islands.map(i => i.id)).toEqual(ids);
});
test('legacy settings keep the agent workspace', async ({ desktop }) => {
    const dir = root(),
        { mode, onboarded, ...old } = defaults();
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(old));
    const p = await desktop.open(dir, 'plain', true, { firstRun: true });
    await expect(p.getByTestId('mode-agent')).toHaveAttribute('aria-pressed', 'true');
    await expect(p.locator('.app > aside')).toBeVisible();
    await expect(p.locator('dialog')).toHaveCount(0);
});
