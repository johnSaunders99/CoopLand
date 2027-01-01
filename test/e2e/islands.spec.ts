import path from 'node:path';
import fs from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base, screens, type Desktop } from './desktop';
import { pose } from '../../src/renderer/islands/model';
import { states, sampleState } from '../fixtures/island-states';
import { languages, t } from '../../src/shared/i18n';
const shot = (p: Page, name: string) => p.screenshot({ path: path.join(screens, 'm6-' + name + '.png') });
const blurWhileVisible = (p: Page) =>
    p.evaluate(() => {
        Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
        window.dispatchEvent(new Event('blur'));
    });
async function open(d: Desktop) {
    const root = fs.mkdtempSync(path.join(base, 'islands-'));
    const p = await d.open(root, 'plain', true);
    const id = await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            i = s.settings.islands[0];
        await api.settings({
            ...s.settings,
            islands: [
                ...s.settings.islands,
                { ...i, id: crypto.randomUUID(), name: 'Antigravity', provider: 'acp', args: ['acp'] },
            ],
        });
        return api.create((await api.project())!, i.id);
    });
    await p.getByTestId('open-islands').click();
    const s = await p.evaluate(() => window.coop.snapshot());
    const th = s.state.threads.find(t => t.id === id)!,
        island = p.getByTestId('island-' + th.island);
    await expect(island).toBeVisible();
    return { root, p, s, th, island };
}
test('three default outfits, navigation and normalized state replay', async ({ desktop }) => {
    test.setTimeout(90000);
    const { p, s, th, island } = await open(desktop);
    await expect(p.locator('.arch-mail')).toHaveCount(0);
    await expect(p.getByTestId('island-dock')).toHaveAccessibleName(
        t(s.settings.language, 'arch.dock') + ' · ' + t(s.settings.language, 'tray.inbox', { n: 0 }),
    );
    // open() requests a 1280x800 content area. It must fit three islands at the default 2x.
    await expect(island).toHaveCSS('width', '256px');
    await expect
        .poll(() => p.locator('.arch-scroll').evaluate(el => el.scrollWidth <= el.clientWidth))
        .toBe(true);
    for (const [n, [character, theme]] of [
        ['astra', 'stonecircle'],
        ['fable', 'canyon'],
        ['gemini', 'skybridge'],
    ].entries()) {
        const b = p.getByTestId('island-' + s.settings.islands[n].id);
        await expect(b).toHaveAttribute('data-character', character);
        await expect(b).toHaveAttribute('data-theme', theme);
    }
    const app = desktop.application();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await blurWhileVisible(p);
    for (const [n, [name, anim, sign]] of states.entries()) {
        const sample = sampleState(name, s, th, Date.now(), (n + 1) * 100),
            { logs, ...index } = sample;
        // Use the real preload event path with deterministic timestamps. No product test API.
        await app.evaluate(
            ({ BrowserWindow }, { index, events }) => {
                const wc = BrowserWindow.getAllWindows()[0].webContents;
                for (const event of events) wc.send('coop:update', { event });
                wc.send('coop:update', { index });
            },
            { index, events: logs[th.id] },
        );
        await expect(island).toHaveAttribute('data-anim', anim);
        await expect(island).toHaveAttribute('data-sign', sign);
        await expect(p.getByTestId('archipelago')).toHaveAttribute('data-loop', 'on');
        await island.focus();
        await expect(p.locator('.arch-spot:focus-within .arch-bubble')).toHaveAttribute(
            'title',
            pose(sample, th, Date.now(), 0, name === 'missing').label,
        );
        await shot(p, 'state-' + name);
    }
    await enterIsland(p, island);
    await p.getByTestId('room-open').click();
    await expect(p.locator('.arch-page')).toHaveCount(0);
    await expect(p.locator('.thread.selected')).toBeVisible();
    await p.getByTestId('open-islands').click();
    await p.getByTestId('island-dock').click();
    await expect(p.getByTestId('room')).toHaveAttribute('data-room', 'shared');
    await p.locator('.room-header button').first().click();
    await expect(p.locator('.inboxpage')).toBeVisible();
});
test('appearance, scales, persisted settings, reduced motion and all languages', async ({ desktop }) => {
    test.setTimeout(90000);
    const { root, p, s, island } = await open(desktop);
    for (const n of [1, 2, 3]) {
        await p.locator('button.prefs').click();
        await p.getByTestId('appearance-character').selectOption('deepseek');
        await p.getByTestId('appearance-theme').selectOption('forest');
        await p.getByTestId('settings-tab-general').click();
        await expect(p.getByTestId('appearance-scale')).toBeVisible();
        await p.getByTestId('appearance-scale').selectOption(String(n));
        await p.getByRole('button', { name: t('zh-TW', 'settings.saveSettings') }).click();
        await expect(island).toHaveAttribute('data-theme', 'forest');
        await expect(island).toHaveAttribute('data-character', 'deepseek');
        await expect(island).toHaveCSS('width', 128 * n + 'px');
        await shot(p, 'scale-' + n);
    }
    await desktop.close();
    const q = await desktop.open(root, 'plain', true);
    await q.getByTestId('open-islands').click();
    const b = q.getByTestId('island-' + s.settings.islands[0].id);
    await expect(b).toHaveAttribute('data-character', 'deepseek');
    await expect(b).toHaveAttribute('data-theme', 'forest');
    await expect(b).toHaveCSS('width', '384px');
    await q.emulateMedia({ reducedMotion: 'reduce' });
    await expect(q.getByTestId('archipelago')).toHaveAttribute('data-loop', 'off');
    for (const lang of languages) {
        await q.evaluate(async language => {
            const api = window.coop,
                { settings } = await api.snapshot();
            await api.settings({ ...settings, language, islandView: { scale: 2 } });
        }, lang);
        await expect(q.locator('.arch-title')).toContainText(t(lang, 'arch.title'));
        await b.focus();
        await expect(q.locator('.arch-spot:focus-within .arch-bubble')).toHaveText(t(lang, 'activity.idle'));
        await shot(q, 'lang-' + lang);
        await q.locator('button.prefs').click();
        await expect(q.getByTestId('appearance-character')).toBeVisible();
        await expect(q.locator('.arch-picker label').first()).toContainText(t(lang, 'arch.character'));
        await q.getByTestId('appearance-theme').scrollIntoViewIfNeeded();
        await shot(q, 'settings-' + lang);
        await q.getByTestId('open-islands').click();
    }
});
for (const reduce of [false, true])
    test('live fake delivery, no replay, reduced motion = ' + reduce, async ({ desktop }) => {
        const { p, s, th } = await open(desktop);
        await p.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
        await blurWhileVisible(p);
        const id = await p.evaluate(
            async ({ project, island }) => {
                const api = window.coop,
                    task = (await api.task({
                        op: 'create',
                        project,
                        title: 'Delivery',
                        goal: 'Check delivery',
                    }))!;
                await api.task({
                    op: 'draft',
                    task,
                    assignments: [
                        {
                            key: 'A',
                            title: 'Report',
                            brief: '[[fake:approval]]',
                            island,
                            writeScope: [],
                            deliverables: [],
                            dependsOn: [],
                            effort: 'high',
                            permission: 'ask',
                            gate: 'auto',
                        },
                    ],
                });
                await api.task({ op: 'approve', task });
                return task;
            },
            { project: th.project, island: s.settings.islands[0].id },
        );
        const b = p.getByTestId('island-' + th.island);
        await expect(b).toHaveAttribute('data-sign', '!');
        const assignment = await p.evaluate(async task => {
            const api = window.coop,
                s = await api.snapshot(),
                a = s.state.tasks.find(t => t.id === task)!.assignments[0];
            const thread = a.attempts.at(-1)!.thread,
                req = s.logs[thread].find(e => e.kind === 'approval.requested')!;
            await api.decide(thread, req.data.id, 'allow');
            return thread;
        }, id);
        await expect(p.getByTestId('archipelago')).toHaveAttribute('data-reports', '1');
        if (reduce) await expect(p.locator('.arch-bubble strong')).toHaveText(t('zh-TW', 'arch.sent'));
        await expect(b).toHaveAttribute('data-anim', 'cheer');
        await expect(p.getByTestId('archipelago')).toHaveAttribute('data-loop', reduce ? 'off' : 'on');
        await shot(p, reduce ? 'reduced-delivery' : 'delivery');
        await p.getByTestId('island-dock').click();
        await p.getByTestId('open-islands').click();
        await expect(p.getByTestId('archipelago')).toHaveAttribute('data-reports', '0');

        await test.step('visit the delivered assignment and its board without leaving island mode', async () => {
            await p.getByTestId('mode-island').click();
            await expect(p.getByTestId('mode-island')).toHaveAttribute('aria-pressed', 'true');
            await enterIsland(p, b);
            await p.getByTestId('local-thread').selectOption(assignment);
            const button = (key: string) =>
                p.getByRole('button', { name: t(s.settings.language, key), exact: true });
            await button('chat.backToTaskBoard').click();
            await p.getByTestId('board-more').click();
            await expect(p.locator('.taskgoal')).toBeVisible();
            await expect(p.locator('.taskgoal')).toHaveText('Check delivery');
            await expect(p.getByTestId('island-chat')).toHaveCount(0);
            await expect(p.getByTestId('mode-island')).toHaveAttribute('aria-pressed', 'true');
            await p.getByTestId('ended-toggle').click();
            await p
                .locator('.workcard[data-key="A"]')
                .getByRole('button', {
                    name: t(s.settings.language, 'inbox.openThread'),
                    exact: true,
                })
                .click();
            await expect(p.getByTestId('local-thread')).toHaveValue(assignment);
            await button('chat.backToTaskBoard').click();
            await button('room.back').click();
            await expect(p.getByTestId('archipelago')).toBeVisible();
        });
    });

// 12/11: an island made from the catalog before 12/11 kept the catalog character as if picked by hand. Its model now
// stands for someone else, so settings offer automatic; after switching, the map draws the model's character.
test('an old catalog character is offered automatic and then follows the model', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'islands-stale-')),
        p = await desktop.open(root, 'plain', true);
    const id = await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            claude = s.settings.islands.find(i => i.provider === 'claude')!;
        await api.settings({
            ...s.settings,
            islands: s.settings.islands.map(i =>
                i === claude
                    ? { ...i, name: 'Old Claude', preset: 'claude', character: 'fable', model: 'opus' }
                    : i,
            ),
        });
        return claude.id;
    });
    await p.getByTestId('open-islands').click();
    const island = p.getByTestId('island-' + id);
    await expect(island).toHaveAttribute('data-character', 'fable');
    await p.locator('button.prefs').click();
    await p.getByRole('button', { name: 'Old Claude', exact: true }).click();
    const note = p.getByTestId('appearance-stale');
    await expect(note).toContainText(t('zh-TW', 'arch.staleCharacter', { model: 'Opus', current: 'Fable' }));
    await p.getByTestId('appearance-auto').click();
    await expect(p.getByTestId('appearance-character')).toHaveValue('');
    await expect(note).toHaveCount(0);
    await p.getByRole('button', { name: t('zh-TW', 'settings.saveSettings') }).click();
    await expect(island).toHaveAttribute('data-character', 'opus');
    expect(
        (await p.evaluate(() => window.coop.snapshot())).settings.islands.find(i => i.name === 'Old Claude')
            ?.character,
    ).toBe('');
});

test('island appearance separates default stand-in character from island family residents', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'islands-residents-')),
        p = await desktop.open(root, 'plain', true);
    const { settings } = await p.evaluate(() => window.coop.snapshot()),
        claude = settings.islands.find(i => i.provider === 'claude')!;
    await p.locator('button.prefs').click();
    await p.locator('.settings .tabs').getByRole('button', { name: claude.name, exact: true }).click();
    await expect(p.getByTestId('appearance-stand-hint')).toContainText(t('zh-TW', 'arch.defaultStandHint'));
    const residents = p.getByTestId('appearance-residents');
    await expect(residents).toBeVisible();
    for (const k of ['fable', 'opus', 'sonnet', 'haiku']) {
        await expect(residents.getByTestId('appearance-resident-' + k)).toBeVisible();
    }
    await shot(p, 'appearance-residents-zh-TW');
});
