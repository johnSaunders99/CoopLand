import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
import { statusChars } from '../../src/shared/watch';
// A very long approval command (trial report 2026-12-10): it must not push layouts apart or hide the decision buttons.
const regex =
    'VisualStudio|WSL|DevHome|TypeScript|NuGet|VSCommon|WindowsApps|WinGet|dotnet|PowerShell|Terminal|Playwright|Python|Node|Docker|Ubuntu|Canonical|Debian|Kali|SUSE|Alpine|WindowsSubsystem|DesktopAppInstaller|OpenAI|Claude|Anthropic|Codex';
process.env.COOPLAND_FAKE_COMMAND = (
    "$ErrorActionPreference = 'SilentlyContinue'; function Get-DirBytes { param([string]$Path) $stack=[System.Collections.Generic.Stack[string]]::new() } " +
    "Get-ChildItem -LiteralPath 'D:\\Dev\\AppData\\Local\\Packages\\Microsoft.WindowsTerminal_8wekyb3d8bbwe\\LocalState\\VeryLongFolderNameWithoutAnySpacesAtAll' -Force | Where-Object { $_.Name -match '" +
    regex +
    "' } | Format-Table -AutoSize;\n"
).repeat(4);
const root = () => fs.mkdtempSync(path.join(base, 'longtext-'));
const shot = (p: Page, name: string) =>
    p.screenshot({ path: path.join(screens, '30-long-' + name + '.png') });
const B = (p: Page, key: string) => p.getByRole('button', { name: t('zh-TW', key), exact: true });
const box = async (p: Page, selector: string) => (await p.locator(selector).first().boundingBox())!;
async function roomFits(p: Page, wide: boolean) {
    const header = await box(p, '.room-header'),
        room = await box(p, '[data-testid="room"]'),
        status = await box(p, '.room-status');
    expect(header.x + header.width).toBeLessThanOrEqual(room.x + room.width + 1);
    expect(status.height).toBeLessThan(80);
    expect(await p.locator('.room-header').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (wide) {
        const chat = await box(p, '[data-testid="island-chat"]');
        expect(status.x + status.width).toBeLessThanOrEqual(chat.x + 1);
    }
}
test('a long approval command keeps rooms, chat, approval cards and the inbox readable', async ({
    desktop,
}) => {
    test.setTimeout(120000);
    const p = await desktop.open(root(), 'plain', true, { firstRun: true }),
        T = (id: string) => p.getByTestId(id);
    const size = (w: number, h: number) =>
        desktop
            .application()
            .evaluate(
                ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
                [w, h],
            );
    await B(p, 'modes.create').click();
    const i = (await p.evaluate(() => window.coop.snapshot())).settings.islands.find(
        i => i.preset === 'claude',
    )!;
    await B(p, 'modes.scan').click();
    await expect(T('agent-claude')).toHaveAttribute('data-state', 'installed');
    await B(p, 'modes.later').click();
    await enterIsland(p, T('island-' + i.id));
    const input = T('island-chat').locator('textarea');
    await input.fill(
        '[[fake:approval]] 清理 C 槽：' +
            'D:\\Dev\\AppData\\Local\\Packages\\VeryLongFolderNameWithoutAnySpaces'.repeat(3),
    );
    await B(p, 'modes.folder').click();
    await input.press('Control+Enter');
    const allow = T('island-chat').getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true });
    await expect(allow).toBeVisible({ timeout: 20000 });
    // The status line is short everywhere; the full command lives only in the approval card.
    const status = (await p.locator('.room-status').textContent()) ?? '';
    expect(Array.from(status).length).toBeLessThanOrEqual(statusChars + 20);
    await expect(T('island-chat').locator('.approval-command')).toContainText(
        'VeryLongFolderNameWithoutAnySpacesAtAll',
    );
    await roomFits(p, true);
    await expect(allow).toBeInViewport();
    await shot(p, 'room-wide');
    await size(1024, 700);
    await expect
        .poll(() => p.locator('.room-header').evaluate(el => el.getBoundingClientRect().width))
        .toBeLessThan(400);
    await roomFits(p, false);
    await allow.scrollIntoViewIfNeeded();
    await expect(allow).toBeInViewport();
    await shot(p, 'room-narrow');
    await size(1280, 800);
    await T('room-back').click();
    await T('mode-agent').click();
    await p.locator('.thread').first().click();
    const command = p.locator('.approval .approval-command');
    await expect(command).toBeVisible();
    expect((await command.boundingBox())!.height).toBeLessThanOrEqual(800 * 0.4 + 2);
    // A collapsed tool row shows at most two lines of the command.
    const tool = p
        .locator('details.tool:not([open])>summary')
        .filter({ hasText: 'VeryLongFolderNameWithoutAnySpacesAtAll' })
        .first();
    await expect(tool).toBeVisible();
    expect((await tool.boundingBox())!.height).toBeLessThan(70);
    const agentAllow = p
        .locator('.approval')
        .getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true });
    await agentAllow.scrollIntoViewIfNeeded();
    await expect(agentAllow).toBeInViewport();
    expect(await p.locator('.status-text').evaluate(el => getComputedStyle(el).textOverflow)).toBe(
        'ellipsis',
    );
    await shot(p, 'agent-thread');
    await size(1024, 700);
    await agentAllow.scrollIntoViewIfNeeded();
    await expect(agentAllow).toBeInViewport();
    await shot(p, 'agent-thread-narrow');
    await size(1280, 800);
    await p
        .getByRole('button', { name: t('zh-TW', 'inbox.needsAttention') })
        .first()
        .click();
    const card = p.locator('.request-content .request-command');
    await expect(card).toBeVisible();
    expect((await card.boundingBox())!.height).toBeLessThanOrEqual(800 * 0.4 + 2);
    await expect(
        p.locator('.inboxpage').getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true }),
    ).toBeInViewport();
    await shot(p, 'inbox');
    // Trial report 2026-12-10: island bubbles read as "waiting on you" at a glance, and the dock letter sits on the
    // wall mailbox instead of on the guest standing at the main seat.
    await T('mode-island').click();
    if (await T('room').isVisible()) await T('room-back').click();
    await expect(p.locator('.arch-bubble.pinned[data-tone=wait]')).toBeVisible();
    await shot(p, 'islands');
    await T('island-dock').click();
    await expect(T('room')).toHaveAttribute('data-room', 'shared');
    await p.waitForTimeout(600);
    await shot(p, 'dock-room');
});
