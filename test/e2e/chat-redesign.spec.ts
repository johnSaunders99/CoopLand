import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
const root = () => fs.mkdtempSync(path.join(base, 'chat-'));
const zh = (k: string, args?: Record<string, string | number>) => t('zh-TW', k, args);
async function launch(page: Page, provider: 'claude' | 'codex', title: string, scenario: string) {
    return page.evaluate(
        async ({ provider, title, scenario }) => {
            const api = window.coop,
                settings = (await api.snapshot()).settings;
            settings.checkpoints.enabled = false;
            await api.settings(settings);
            const project = (await api.snapshot()).state.projects[0]?.id ?? (await api.project()),
                i = settings.islands.find(i => i.provider === provider)!,
                id = await api.create(project!, i.id);
            await api.rename(id, title);
            await api.send(id, `[[fake:${scenario}]]`, { permission: 'ask', effort: '', model: '' });
            return id;
        },
        { provider, title, scenario },
    );
}
const select = (page: Page, title: string) =>
    page.locator('nav button.thread').filter({ hasText: title }).click();
const menu = (page: Page) => page.locator('.heading-actions [aria-haspopup=menu]').click();

test('Codex background command: the delete menu explains it, the panel stops it, an interrupt reconciles it', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 5000 });
    await launch(p, 'codex', 'Hold command', 'bghold');
    await select(p, 'Hold command');
    const row = p.locator('.conversation .work-line').first();
    await expect(row).toHaveAttribute('data-status', 'running');
    await menu(p);
    await expect(p.locator('#thread-lock')).toHaveText(zh('polish.work', { n: 1 }));
    await expect(p.getByRole('menuitem', { name: zh('polish.delete') })).toBeDisabled();
    await p.screenshot({ path: path.join(screens, '24-delete-reason-zh-TW.png') });
    await p.getByRole('menuitem', { name: zh('work.openPanel') }).click();
    const panel = p.getByTestId('work-panel');
    await expect(panel).toBeVisible();
    const item = panel.getByTestId('panel-item'),
        detail = panel.getByTestId('panel-detail');
    await item.locator('.panel-pick').click();
    await expect(item.locator('.panel-pick')).toHaveAttribute('aria-pressed', 'true');
    await expect(detail).toContainText(zh('work.cpu', { n: 3.5 }));
    await expect(detail).toContainText(zh('work.memory', { n: 2 }));
    await p.screenshot({ path: path.join(screens, '24-codex-panel-zh-TW.png') });
    await item.getByRole('button', { name: zh('chat.stop'), exact: true }).click();
    await expect(row).toHaveAttribute('data-status', 'stopped');
    await expect(detail).toContainText(zh('work.stopped'));
    await menu(p);
    await expect(p.locator('#thread-lock')).toHaveCount(0);
    await expect(p.getByRole('menuitem', { name: zh('polish.delete') })).toBeEnabled();
    await p.keyboard.press('Escape');
    const interrupted = await launch(p, 'codex', 'Interrupted command', 'bgint');
    await select(p, 'Interrupted command');
    // A stop button is already visible during startup, before the fake terminal exists.
    await expect
        .poll(() =>
            p.evaluate(
                async id => (await window.coop.snapshot()).logs[id]?.some(e => e.kind === 'tool.started'),
                interrupted,
            ),
        )
        .toBe(true);
    await p.locator('footer .stop').click();
    const lost = p.locator('.conversation .work-line').first();
    await expect(lost).toHaveAttribute('data-status', 'unknown', { timeout: 20000 });
    await expect(lost).toContainText(zh('work.unknown'));
    await expect(p.getByTestId('work-chip')).toHaveText(zh('work.all', { n: 1 }));
});

test('focus mode keeps approvals and a status pill; Ctrl+B hides only the sidebar', async ({ desktop }) => {
    const p = await desktop.open(root(), 'approval', true);
    await launch(p, 'claude', 'Needs approval', 'approval');
    await select(p, 'Needs approval');
    const allow = p
        .locator('.conversation .approval')
        .getByRole('button', { name: zh('inbox.allow'), exact: true });
    await expect(allow).toBeVisible();
    await p
        .locator('.chat-head')
        .getByRole('button', { name: zh('chat.focus'), exact: true })
        .click();
    await expect(p.locator('.app')).toHaveClass(/focus-mode/);
    await expect(p.locator('.app>aside')).toBeHidden();
    await expect(p.locator('.chat-head')).toHaveCount(0);
    const pill = p.getByTestId('focus-pill');
    await expect(pill).toBeVisible();
    await expect(pill.getByTestId('status-chip')).toBeVisible();
    await expect(allow).toBeVisible();
    const box = await p.locator('.conversation').boundingBox(),
        height = await p.evaluate(() => innerHeight);
    expect(box!.height / height).toBeGreaterThan(0.7);
    await p.screenshot({ path: path.join(screens, '24-focus-zh-TW.png') });
    await p.keyboard.press('Control+Shift+F');
    await expect(p.locator('.chat-head')).toBeVisible();
    await expect(p.locator('.app>aside')).toBeVisible();
    await p.keyboard.press('Control+b');
    await expect(p.locator('.app')).toHaveClass(/no-sidebar/);
    await expect(p.locator('.app>aside')).toBeHidden();
    await expect(p.locator('.chat-head')).toBeVisible();
    await p
        .locator('.chat-head')
        .getByRole('button', { name: zh('chat.showSidebar') })
        .click();
    await expect(p.locator('.app>aside')).toBeVisible();
    await allow.click();
    await expect(p.locator('.receipt').last()).toBeVisible();
});

test('usage waits behind a chip; themes and text size apply at once; agent messages carry the island character', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'plain', true);
    await launch(p, 'claude', 'Avatar check', 'plain');
    await select(p, 'Avatar check');
    await expect(p.locator('.receipt').last()).toBeVisible();
    await expect(p.locator('.meter')).toHaveCount(0);
    await p.getByTestId('usage-chip').click();
    await expect(p.locator('.popover .meter')).toContainText(zh('chat.usageHistory'));
    await p.keyboard.press('Escape');
    await expect(p.locator('.popover')).toHaveCount(0);
    const avatar = p.locator('.bubble.agent .avatar').first();
    await expect(avatar).toBeVisible();
    expect(await avatar.evaluate(el => getComputedStyle(el).backgroundImage)).toMatch(/\.png/);
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-general').click();
    // Windows only: which PowerShell Codex and Claude Code will use; this machine may or may not have PowerShell 7.
    const shell = p.getByTestId('shell-note');
    if (process.platform === 'win32') {
        await expect(shell).toContainText(zh('shell.title'));
        await expect(shell.locator('p').first()).toContainText('PowerShell');
    } else await expect(shell).toHaveCount(0);
    for (const [theme, paper] of [
        ['light', 'rgb(255, 255, 255)'],
        ['dark', 'rgb(18, 18, 18)'],
    ] as const) {
        await p.getByTestId('ui-theme').selectOption(theme);
        await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(p.locator('html')).toHaveCSS('background-color', paper);
        await p.screenshot({ path: path.join(screens, `24-settings-${theme}-zh-TW.png`) });
    }
    await p.getByTestId('ui-text-size').selectOption('18');
    await expect(p.locator('html')).toHaveCSS('font-size', '18px');
    expect(await p.evaluate(async () => (await window.coop.snapshot()).settings.appearance)).toEqual({
        theme: 'dark',
        textSize: 18,
    });
    await p.getByTestId('open-chat').click();
    await p.screenshot({ path: path.join(screens, '24-chat-dark-large-zh-TW.png') });
});
