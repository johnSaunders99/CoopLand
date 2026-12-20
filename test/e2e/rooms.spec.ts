import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, enterIsland, base, screens } from './desktop';
import { t } from '../../src/shared/i18n';
const root = () => fs.mkdtempSync(path.join(base, 'rooms-'));
const shot = (p: Page, name: string) => p.screenshot({ path: path.join(screens, '19-' + name + '.png') });
// An empty room (a life island lounge before anyone joins a group) has nobody to click.
async function enter(p: Page, id: string, skin: string, occupied = true) {
    await p.getByTestId('open-islands').click();
    await enterIsland(p, p.getByTestId('island-' + id));
    await expect(p.getByTestId('room')).toHaveAttribute('data-room', skin);
    if (occupied) await expect(p.locator('.room-hit').first()).toBeVisible();
}
async function thread(p: Page, island: string, name: string) {
    return p.evaluate(
        async ({ island, name }) => {
            const api = window.coop,
                id = await api.create((await api.project())!, island);
            await api.rename(id, name);
            return id;
        },
        { island, name },
    );
}
async function send(p: Page, id: string, mode: string) {
    await p.evaluate(
        async ({ id, mode }) => {
            const api = window.coop,
                s = await api.snapshot();
            await api.send(id, `[[fake:${mode}]]`, s.state.threads.find(t => t.id === id)!.options);
        },
        { id, mode },
    );
}
const child = (p: Page) => p.locator('[data-testid^="room-sub-"]');
test('Claude room: enter, work, inspect and stop; a machine finishes and disappears', async ({ desktop }) => {
    test.setTimeout(75000);
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 4500 });
    const { settings } = await p.evaluate(() => window.coop.snapshot()),
        i = settings.islands.find(i => i.provider === 'claude')!;
    const id = await thread(p, i.id, 'Room work'),
        other = await thread(p, i.id, 'Background checks');
    await enter(p, i.id, 'claude');
    await send(p, id, 'bgagent');
    await expect(child(p)).toHaveAttribute('data-phase', 'enter');
    await expect(child(p)).toHaveAttribute('data-character', 'opus');
    await expect(child(p)).toHaveAttribute('data-phase', 'work');
    await shot(p, 'room-claude-zh-TW');
    await child(p).click();
    await expect(p.locator('.room-bubble')).toContainText('Room work');
    await shot(p, 'room-bubble-zh-TW');
    await p
        .locator('.room-bubble')
        .getByRole('button', { name: t('zh-TW', 'chat.stop') })
        .click();
    await expect(child(p)).toHaveAttribute('data-anim', 'sad');
    await expect(child(p)).toHaveCount(0, { timeout: 7000 });
    await send(p, other, 'bg');
    const machine = p.locator('[data-testid^="room-machine-"]');
    await expect(machine).toBeVisible();
    await machine.click();
    await p.locator('.room-bubble').getByText(t('zh-TW', 'work.output')).click();
    await expect(p.locator('.room-bubble pre')).toContainText('fixture output');
    await expect(machine).toHaveCount(0, { timeout: 22000 });
    await p.getByTestId('room-main').click();
    await expect(p.getByTestId('room-main')).toHaveAttribute('data-anim', 'poke');
    await p.keyboard.press('Escape');
    await expect(p.locator('.room-bubble')).toHaveCount(0);
    await p.keyboard.press('Escape');
    await expect(p.getByTestId('archipelago')).toBeVisible();
    await enter(p, i.id, 'claude');
    await p.getByTestId('room-open').click();
    await expect(p.locator('nav .thread.selected')).toContainText('Background checks');
});
test('Codex and DeepSeek use their own children and lead to the originating work card', async ({
    desktop,
}) => {
    test.setTimeout(45000);
    const p = await desktop.open(root(), 'plain', true, { minuteMs: 7000 });
    const ids = await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            [c, a] = s.settings.islands,
            deep = { ...a, ...(await api.endpoint('deepseek')), name: 'DeepSeek', preset: 'deepseek' };
        await api.settings({ ...s.settings, islands: [c, a, deep] });
        return [c.id, deep.id];
    });
    for (const [n, id] of ids.entries()) {
        const title = n ? 'Reef notes' : 'Check child',
            tid = await thread(p, id, title);
        await enter(p, id, n ? 'reef' : 'codex');
        await send(p, tid, n ? 'bgagent' : 'subagent');
        await expect(child(p)).toHaveAttribute('data-character', n ? 'deepseek_s' : 'sol');
        await expect(child(p)).toHaveAttribute('data-phase', 'work');
        await shot(p, n ? 'room-deepseek-zh-TW' : 'room-codex-zh-TW');
        await child(p).click();
        await p.locator('.room-bubble').getByText(t('zh-TW', 'room.card')).click();
        await expect(p.locator('nav .thread.selected')).toContainText(title);
        await expect(p.locator('.work-line > .work-open:focus')).toBeVisible();
    }
});
test('live appearance overrides, theme pairing, scale, locale and reduced motion', async ({ desktop }) => {
    test.setTimeout(60000);
    const p = await desktop.open(root(), 'plain', true);
    const [claude, agy] = await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            a = s.settings.islands.find(i => i.provider === 'claude')!,
            agy = {
                ...a,
                id: crypto.randomUUID(),
                provider: 'acp' as const,
                preset: 'antigravity',
                args: ['acp'],
                name: 'Antigravity',
            };
        await api.settings({ ...s.settings, islands: [...s.settings.islands, agy] });
        return [a, agy];
    });
    await enter(p, agy.id, 'antigravity');
    await shot(p, 'room-antigravity-zh-TW');
    await enter(p, 'dock', 'shared');
    await shot(p, 'room-shared-zh-TW');
    await enter(p, claude.id, 'claude');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await expect(p.getByTestId('room')).toHaveAttribute('data-loop', 'off');
    for (const [room, theme, expected] of [
        ['techlab', '', 'techlab'],
        ['', '', 'claude'],
        ['', 'forest', 'forest'],
    ]) {
        await p.locator('button.prefs').click();
        await p.locator('.settings .tabs').getByRole('button', { name: claude.name, exact: true }).click();
        await p.getByTestId('appearance-room').selectOption(room);
        await p.getByTestId('appearance-theme').selectOption(theme);
        if (room) {
            await p.getByTestId('appearance-room').evaluate(el => el.scrollIntoView({ block: 'center' }));
            await shot(p, 'appearance-room-zh-TW');
        }
        await p.getByRole('button', { name: t('zh-TW', 'settings.saveSettings') }).click();
        await expect(p.getByTestId('room')).toHaveAttribute('data-room', expected);
    }
    for (const theme of ['forest', 'glacier', 'blossom', 'reef', 'techlab']) {
        await p.evaluate(
            async ({ id, theme }) => {
                const api = window.coop,
                    { settings } = await api.snapshot();
                await api.settings({
                    ...settings,
                    islands: settings.islands.map(i => (i.id === id ? { ...i, theme } : i)),
                });
            },
            { id: claude.id, theme },
        );
        await expect(p.getByTestId('room')).toHaveAttribute('data-room', theme);
        await shot(p, 'room-' + theme);
    }
    for (const language of ['de', 'zh-TW'] as const) {
        await p.evaluate(
            async ({ id, language }) => {
                const api = window.coop,
                    { settings } = await api.snapshot();
                await api.settings({
                    ...settings,
                    islands: settings.islands.map(i => (i.id === id ? { ...i, theme: '' } : i)),
                    language,
                    islandView: { scale: language === 'de' ? 2 : 3 },
                });
            },
            { id: claude.id, language },
        );
        await expect(p.locator('.room-header h1')).toHaveText(t(language, 'room.claude'));
        await shot(p, language === 'de' ? 'room-claude-de' : 'room-claude-3x');
    }
});

test('island residents live and wander together; dock lounge scales past six; new group starts empty', async ({
    desktop,
}) => {
    test.setTimeout(60000);
    const p = await desktop.open(root(), 'plain', true);
    const { settings } = await p.evaluate(() => window.coop.snapshot()),
        claude = settings.islands.find(i => i.provider === 'claude')!;
    // 1. Claude room hosts Fable (main) plus Opus, Sonnet and Haiku as wandering residents.
    await enter(p, claude.id, 'claude');
    await expect(p.getByTestId('room-main')).toBeVisible();
    for (const k of ['opus', 'sonnet', 'haiku']) {
        await expect(p.getByTestId('room-resident-' + k)).toBeVisible();
    }
    await shot(p, 'room-residents-zh-TW');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await expect(p.getByTestId('room')).toHaveAttribute('data-loop', 'off');
    await p.emulateMedia({ reducedMotion: 'no-preference' });

    // 2. Expand to 8 idle islands and verify dock lounge seats all 8 (beyond the old 6-seat cap).
    await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            seed = s.settings.islands[0];
        const extras = Array.from({ length: 6 }, (_, n) => ({
            ...seed,
            id: crypto.randomUUID(),
            name: 'Guest ' + (n + 1),
        }));
        await api.settings({ ...s.settings, islands: [...s.settings.islands, ...extras] });
    });
    await enter(p, 'dock', 'shared');
    await expect(p.locator('[data-testid^="room-guest-"]')).toHaveCount(8);
    await shot(p, 'room-dock-expanded-zh-TW');

    // 3. Life island lounge & new group chat start empty (no default members), then respond to add/remove.
    await enter(p, 'life-island', 'shared', false);
    await expect(p.locator('[data-testid^="room-guest-"]')).toHaveCount(0);
    await p.getByTestId('group-new').click();
    await expect(p.getByTestId('group-empty-members')).toBeVisible();
    await expect(p.getByTestId('group-send')).toBeDisabled();
    await p.getByTestId('group-family-haiku').first().check();
    await expect(p.getByTestId('group-member-haiku')).toBeVisible();
    await expect(p.locator('[data-testid^="room-guest-"]')).toHaveCount(1);
    await shot(p, 'room-life-picked-zh-TW');
    await p.getByTestId('group-member-remove-haiku').click();
    await expect(p.getByTestId('group-member-haiku')).toHaveCount(0);
    await expect(p.locator('[data-testid^="room-guest-"]')).toHaveCount(0);
});
