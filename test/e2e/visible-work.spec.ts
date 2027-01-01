import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
import { sidebarOverflow, visibleThreadCount } from './sidebar-bounds';
const root = () => fs.mkdtempSync(path.join(base, 'work-'));
async function launch(page: Page, provider: 'claude' | 'codex', title: string, scenario: string) {
    return page.evaluate(
        async ({ provider, title, scenario }) => {
            const api = window.coop,
                settings = (await api.snapshot()).settings;
            settings.checkpoints.enabled = false;
            await api.settings(settings);
            const project = await api.project(),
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
for (const lang of ['zh-TW', 'de', 'en', 'fr', 'zh-CN'] as const)
    test('visible work, navigation and tray cancellation · ' + lang, async ({ desktop }) => {
        const page = await desktop.open(root(), 'plain', true, { language: lang, minuteMs: 5000 }),
            text = (k: string) => t(lang, k);
        await launch(page, 'claude', 'Review notes', 'bgagent');
        await select(page, 'Review notes');
        const card = page.locator('.conversation .work-line').first();
        await expect(card).toHaveAttribute('data-status', 'running');
        await expect(page.getByTestId('work-chip')).toHaveText(t(lang, 'work.overview', { n: 1 }));
        await card.locator('.work-open').click();
        await expect(page.getByTestId('panel-detail')).toContainText('fixture.txt');
        await expect(page.getByTestId('work-panel')).toContainText(t(lang, 'work.panel'));
        await page.screenshot({ path: path.join(screens, `18-working-${lang}.png`) });
        await page.evaluate(async () => {
            const api = window.coop,
                s = await api.snapshot(),
                id = await api.create(s.state.projects[0].id, s.settings.islands[0].id);
            await api.rename(id, 'Project notes');
        });
        await launch(page, 'claude', 'Run checks', 'bg');
        const overview = page.locator('.work-overview');
        await expect(overview).toContainText(t(lang, 'work.overview', { n: 2 }));
        await overview.locator('button').first().click();
        await expect(overview.locator('.work-row')).toHaveCount(2);
        await page.locator('aside nav').evaluate(el => (el.scrollTop = 0));
        expect(await page.evaluate(visibleThreadCount)).toBeGreaterThanOrEqual(3);
        if (lang === 'de') await page.screenshot({ path: path.join(screens, '18b-overview-de.png') });
        expect(await page.evaluate(sidebarOverflow)).toEqual([]);
        await page.screenshot({ path: path.join(screens, `18-overview-${lang}.png`) });
        const message = await desktop.application().evaluate(async ({ dialog }) => {
            let message = '';
            const original = dialog.showMessageBox;
            dialog.showMessageBox = (async (o: any) => {
                message = o.message;
                return { response: 1, checkboxChecked: false };
            }) as typeof original;
            try {
                await (globalThis as any).coopTestTrayQuit();
                return message;
            } finally {
                dialog.showMessageBox = original;
            }
        });
        expect(message).toBe(
            t(lang, 'work.quitList', {
                list: t(lang, 'work.agents', { n: 1 }) + ' · ' + t(lang, 'work.commands', { n: 1 }),
            }),
        );
        await expect(page.locator('.brand')).toBeVisible();
        await overview.locator('.work-row button').filter({ hasText: 'Run checks' }).click();
        await expect(page.locator('main h1')).toContainText('Run checks');
        await expect(page.locator('nav .thread.selected')).toContainText(t(lang, 'work.commands', { n: 1 }));
        await page.locator('.conversation .work-line .work-open').first().click();
        await page
            .getByTestId('panel-detail')
            .getByRole('button', { name: text('work.output') })
            .click();
        await expect(page.getByTestId('panel-detail')).toContainText('fixture output');
        await select(page, 'Review notes');
        await page
            .locator('.conversation .work-line')
            .getByRole('button', { name: text('chat.stop') })
            .click();
        await expect(card).toHaveAttribute('data-status', 'stopped');
        await select(page, 'Run checks');
        await expect(page.locator('.auto-divider')).toHaveText(text('work.auto'), { timeout: 22000 });
        await expect(overview).toHaveCount(0);
    });
test('child card precedes only the parent reply; total includes child', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 600 });
    const id = await launch(p, 'codex', 'Check child', 'subagent');
    await select(p, 'Check child');
    await expect(p.locator('.work-line')).toBeVisible();
    const msg = p.locator('.bubble.assistant');
    await expect(msg).toHaveCount(1);
    await expect(msg).toContainText('parent only');
    await expect(msg).not.toContainText('beta');
    expect(
        await p
            .locator('.work-line')
            .evaluate(el =>
                Boolean(
                    el.compareDocumentPosition(document.querySelector('.bubble.assistant')!) &
                    Node.DOCUMENT_POSITION_FOLLOWING,
                ),
            ),
    ).toBe(true);
    await expect
        .poll(() =>
            p.evaluate(async id => {
                const u = (await window.coop.snapshot()).logs[id]
                    .filter(e => e.kind === 'usage' && e.data.scope === 'final')
                    .at(-1)?.data;
                return u && u.input + u.output;
            }, id),
        )
        .toBe(38);
});
for (const provider of ['claude', 'codex'] as const)
    test('steer without a second turn · ' + provider, async ({ desktop }) => {
        const p = await desktop.open(root(), 'plain', true, { minuteMs: 2000 });
        await desktop.application().evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0];
            win.setContentSize(1024, 749);
            win.webContents.setZoomFactor(1.25);
        });
        const id = await launch(p, provider, 'One turn', 'steer');
        await select(p, 'One turn');
        await p.locator('textarea').fill('STEERED');
        const controls = p.locator('.compose .turn-actions');
        const steer = controls.getByRole('button', { name: t('zh-TW', 'work.steer'), exact: true });
        const stop = controls.getByRole('button', { name: t('zh-TW', 'chat.stop'), exact: true });
        await expect(steer).toBeInViewport({ ratio: 1 });
        await expect(stop).toBeInViewport({ ratio: 1 });
        const [a, b] = await Promise.all([steer.boundingBox(), stop.boundingBox()]);
        expect(Math.abs(a!.y + a!.height / 2 - b!.y - b!.height / 2)).toBeLessThan(1);
        await steer.click();
        await expect(p.locator('.bubble.user').last()).toContainText(t('zh-TW', 'work.steer'));
        await expect(p.locator('.bubble.assistant')).toContainText('one STEERED');
        expect(
            await p.evaluate(
                async id =>
                    (await window.coop.snapshot()).logs[id].filter(e => e.kind === 'turn.started').length,
                id,
            ),
        ).toBe(1);
    });

test('foreground command keeps its complete live and final output, without background indicators', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 1800 });
    const id = await launch(p, 'codex', 'Verify output', 'longfg');
    await select(p, 'Verify output');
    const card = p.locator('.conversation details.tool').first(),
        expected = 'BEGIN\n' + 'fixture line\n'.repeat(260) + 'END';
    await card.locator('summary').first().click();
    await expect(card.locator('pre').last()).toHaveJSProperty('textContent', expected);
    await expect(p.locator('.work-overview,.work-line,[data-testid=work-chip]')).toHaveCount(0);
    await expect(p.locator('nav .thread.selected')).not.toContainText(t('zh-TW', 'work.commands', { n: 1 }));
    expect(
        await p.evaluate(
            async id => (await window.coop.snapshot()).logs[id].some(e => e.kind === 'turn.ended'),
            id,
        ),
    ).toBe(false);
    await p.screenshot({ path: path.join(screens, '18b-foreground-zh-TW.png') });
    await expect
        .poll(
            () =>
                p.evaluate(
                    async id =>
                        (await window.coop.snapshot()).logs[id].find(e => e.kind === 'tool.done')?.data
                            .output,
                    id,
                ),
            { timeout: 10000 },
        )
        .toBe(expected);
    await expect(card.locator('pre').last()).toHaveJSProperty('textContent', expected);
});
test('approve an agent on its work card after the main turn ends', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 300 });
    const id = await launch(p, 'claude', 'Review notes', 'bgapprove');
    await select(p, 'Review notes');
    const card = p.locator('.conversation .work-line'),
        allow = card.getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true });
    await expect(allow).toBeVisible();
    expect(
        await p.evaluate(
            async id => (await window.coop.snapshot()).logs[id].some(e => e.kind === 'turn.ended'),
            id,
        ),
    ).toBe(true);
    await p.screenshot({ path: path.join(screens, '18b-approval-zh-TW.png') });
    await allow.click();
    await expect(card).toHaveAttribute('data-status', 'completed');
});
