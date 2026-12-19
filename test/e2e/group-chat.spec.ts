import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens, enterIsland } from './desktop';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
import type { Island } from '../../src/shared/types';

// F1 群聊島 v1 with the simulated Claude CLI (test/fakes/fake-chat.mjs): no real CLI, no real quota.
const islands = () => {
    const d = defaults('zh-TW');
    return [
        { ...d.islands[0], id: crypto.randomUUID() },
        { ...d.islands[1], id: crypto.randomUUID() },
        { ...d.islands[1], id: crypto.randomUUID(), name: 'Second', character: 'opus' },
        {
            ...d.islands[0],
            id: crypto.randomUUID(),
            name: 'Gem',
            provider: 'acp' as const,
            args: ['acp'],
            preset: 'antigravity',
        },
    ];
};

async function expectGuests(p: Page, ...keys: string[]) {
    await expect(p.getByTestId(/^room-guest-/)).toHaveCount(keys.length);
    for (const key of keys) await expect(p.getByTestId('room-guest-' + key)).toBeVisible();
}

async function newGroup(p: Page) {
    await p.getByTestId('group-new').click();
    await expect(p.getByTestId('group-empty-members')).toBeVisible();
    const picker = p.getByTestId('group-chat').getByTestId('group-family');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(p.getByTestId('group-chatter')).toBeDisabled();
    await expectGuests(p);
}

async function pick(p: Page, island: Island, character: string) {
    // Both Claude islands offer the same characters. Select by source island, not row order.
    const option = p
        .getByTestId('group-chat')
        .getByTestId('group-family')
        .locator('label')
        .filter({ hasText: island.name })
        .getByTestId('group-family-' + character);
    await option.click();
    await expect(option).toBeChecked();
    await expect(p.getByTestId('group-member-' + character)).toBeVisible();
    return option;
}

test('life island: the lounge, a group, an @ reply with its tokens, and a masked PNG', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'group-chat-')),
        d = defaults('zh-TW'),
        list = islands();
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands: list }),
    );
    const p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-life-island'));
    const chat = p.getByTestId('group-chat');
    await expect(chat).toBeVisible();
    await expect(p.getByTestId('room')).toHaveAttribute('data-room', 'shared');
    await expectGuests(p);
    // The first-use notice blocks sending until it is acknowledged, once.
    await expect(p.getByTestId('group-notice')).toBeVisible();
    await newGroup(p);
    const opus = list[2].id + '/opus';
    await pick(p, list[2], 'opus');
    await expectGuests(p, opus);
    await p.getByTestId('group-family-add').click();
    await p.getByTestId('group-member-opus').click();
    const box = chat.getByRole('textbox');
    await expect(box).toHaveValue('@Opus ');
    await expect(p.getByTestId('group-send')).toBeDisabled();
    await expect(p.getByTestId('group-chatter')).toBeDisabled();
    await p.getByTestId('group-notice').getByRole('button').click();
    await expect(p.getByTestId('group-notice')).toHaveCount(0);
    await expect(p.getByTestId('group-send')).toBeEnabled();
    await expect(p.getByTestId('group-chatter')).toBeEnabled();
    await box.pressSequentially(t('zh-TW', 'group.title') + ' D:\\work\\alpha\\notes.txt');
    await box.press('Enter');
    const reply = p.getByTestId('group-msg-member');
    await expect(reply).toHaveCount(1);
    await expect(reply).toContainText('Opus');
    await expect(reply.getByTestId('group-cost')).toHaveText('1,234 token');
    await expect(p.getByTestId('group-typing')).toHaveCount(0);
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(screens, 'group-chat-zh-TW.png') });
    const calls = fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(expect.arrayContaining(['--system-prompt', '--tools', '', '--safe-mode']));
    expect(path.basename(calls[0].cwd)).toBe('group-chat');
    expect(calls[0].memoryOff).toBe('1');
    // Share: tick both messages; the path is masked by default; the PNG is written locally.
    await p.getByTestId('group-share').click();
    for (const c of await chat.locator('.group-pick').all()) await c.check();
    await p.getByTestId('group-save-png').click();
    await expect(p.getByTestId('group-saved')).toBeVisible();
    const png = fs.readFileSync(path.join(root, 'group-share.png'));
    fs.writeFileSync(path.join(screens, 'group-share-zh-TW.png'), png);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    // The group survives a restart; the notice does not come back.
    await desktop.close();
    const again = await desktop.open(root, 'plain', true);
    await enterIsland(again, again.getByTestId('island-life-island'));
    await expect(again.getByTestId('group-msg-member')).toHaveCount(1);
    await expect(again.getByTestId('group-notice')).toHaveCount(0);
    await expectGuests(again, opus);
});
// 12/11: a Claude island brings Haiku: the picker under the members, an @Haiku reply on its own model, a lounge seat.
test('a Claude island brings a family member into the chat', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'group-family-')),
        d = defaults('zh-TW'),
        list = islands(),
        haiku = list[1].id + '/haiku';
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands: list }),
    );
    fs.writeFileSync(path.join(root, 'group-chat.json'), JSON.stringify({ noticeSeen: true, groups: [] }));
    const stored = () => {
        try {
            return JSON.parse(fs.readFileSync(path.join(root, 'group-chat.json'), 'utf8'));
        } catch {
            return {};
        }
    };
    const p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-life-island'));
    const chat = p.getByTestId('group-chat');
    await newGroup(p);
    const box = chat.getByRole('textbox');
    await box.fill('@Haiku');
    await expect(p.getByTestId('group-send')).toBeDisabled();
    await box.press('Enter');
    await expect(box).toHaveValue('@Haiku');
    await expect(p.getByTestId('group-msg-user')).toHaveCount(0);
    await box.clear();
    const option = await pick(p, list[1], 'haiku');
    await expect.poll(() => stored().groups?.[0]?.members).toEqual([haiku]);
    expect(stored().family).toEqual({});
    await expectGuests(p, haiku);
    await p.getByTestId('group-member-haiku').click();
    await expect(box).toHaveValue('@Haiku ');
    await box.pressSequentially('早安');
    await box.press('Enter');
    await expect(p.getByTestId('group-msg-member')).toContainText('Haiku 收到：@Haiku 早安');
    await expect(p.getByTestId('group-typing')).toHaveCount(0);
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(screens, 'group-family-zh-TW.png') });
    const [call] = fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(call.args[call.args.indexOf('--model') + 1]).toBe('haiku');
    expect(call.args[call.args.indexOf('--system-prompt') + 1]).toContain('You are Haiku, ');
    expect(stored().groups[0].messages.at(-1)).toMatchObject({
        kind: 'member',
        island: haiku,
        character: 'haiku',
    });
    // Unticked: Haiku leaves the member bar and the lounge.
    await option.click();
    await expect(option).not.toBeChecked();
    await expect(p.getByTestId('group-member-haiku')).toHaveCount(0);
    await expect(p.getByTestId('group-empty-members')).toBeVisible();
    await expect(p.getByTestId('group-chatter')).toBeDisabled();
    await expectGuests(p);
    await expect.poll(() => stored().groups?.[0]?.members).toEqual([]);
    await expect(p.getByTestId('group-msg-member')).toContainText('Haiku 收到');
});
// 12/11: a Codex island answers too (test/fakes/fake-codex-chat.mjs), its persona as Codex's base instructions.
test('a Codex island answers in the group', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'group-codex-')),
        d = defaults('zh-TW'),
        list = islands();
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands: list }),
    );
    fs.writeFileSync(path.join(root, 'group-chat.json'), JSON.stringify({ noticeSeen: true, groups: [] }));
    const p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-life-island'));
    await newGroup(p);
    await pick(p, list[0], 'astra');
    await expectGuests(p, list[0].id + '/astra');
    await expect(p.getByTestId('group-member-astra')).toHaveAttribute('data-state', 'awake');
    await p.getByTestId('group-member-astra').click();
    const box = p.getByTestId('group-chat').getByRole('textbox');
    await expect(box).toHaveValue('@Astra ');
    await box.pressSequentially('晚安');
    await box.press('Enter');
    const reply = p.getByTestId('group-msg-member');
    await expect(reply).toContainText('Astra 收到：@Astra 晚安');
    await expect(reply.getByTestId('group-cost')).toHaveText('930 token');
    const [call] = fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(call.provider).toBe('codex');
    expect(call.start.params.baseInstructions).toMatch(/^You are Astra, /);
    expect(call.start.params).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'never' });
});
// 12/11: ACP islands answer too (test/fakes/fake-acp-chat.mjs). Antigravity gets its persona in the first message;
// DeepSeek runs with the chat patch and shows an estimated input, since it reports no tokens.
test('Antigravity and DeepSeek islands answer in the group', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'group-acp-')),
        d = defaults('zh-TW');
    const list = [
        ...islands(),
        {
            ...d.islands[0],
            id: crypto.randomUUID(),
            name: 'DeepSeek Harness',
            provider: 'acp' as const,
            args: ['--profile', 'acp'],
            preset: 'dsh',
        },
    ];
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'island', islands: list }),
    );
    fs.writeFileSync(path.join(root, 'group-chat.json'), JSON.stringify({ noticeSeen: true, groups: [] }));
    const p = await desktop.open(root, 'plain', true);
    await enterIsland(p, p.getByTestId('island-life-island'));
    await newGroup(p);
    await pick(p, list[3], 'gemini');
    await expectGuests(p, list[3].id + '/gemini');
    await expect(p.getByTestId('group-member-gemini')).toHaveAttribute('data-state', 'awake');
    const box = p.getByTestId('group-chat').getByRole('textbox'),
        replies = p.getByTestId('group-msg-member');
    await p.getByTestId('group-member-gemini').click();
    await expect(box).toHaveValue('@Gemini ');
    await box.pressSequentially('晚安');
    await box.press('Enter');
    await expect(replies.first()).toContainText('Gemini 收到：@Gemini 晚安');
    await expect(replies.first().getByTestId('group-cost')).toContainText('token');
    await expect(p.getByTestId('group-typing')).toHaveCount(0);
    await pick(p, list[4], 'deepseek');
    await expectGuests(p, list[3].id + '/gemini', list[4].id + '/deepseek');
    await p.getByTestId('group-member-deepseek').click();
    await expect(box).toHaveValue('@DeepSeek ');
    await box.pressSequentially('早安');
    await box.press('Enter');
    await expect(replies.nth(1)).toContainText('DeepSeek 收到：@DeepSeek 早安');
    const cost = replies.nth(1).getByTestId('group-cost');
    await expect(cost).toHaveAttribute('data-estimated', 'true');
    await expect(cost).toContainText('估算');
    const calls = fs
        .readFileSync(path.join(root, 'fixture-chat-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(calls.map(c => [c.provider, c.dsh])).toEqual([
        ['acp', false],
        ['acp', true],
    ]);
    expect(calls[0].text).toMatch(/^# Who you are in this chat\nYou are Gemini, /);
    expect(calls[1].patch[0].config.personaPrefix).toMatch(/^You are DeepSeek, /);
});
test('AGENT mode lists groups in the sidebar and opens the same panel', async ({ desktop }) => {
    const root = fs.mkdtempSync(path.join(base, 'group-agent-')),
        d = defaults('zh-TW');
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'agent', islands: islands() }),
    );
    const p = await desktop.open(root, 'plain', true);
    // With no group the sidebar keeps its rows for conversations; the list appears once a group exists.
    const nav = p.getByTestId('group-nav');
    await expect(nav).toHaveCount(0);
    await p.evaluate(() => window.coop.group.create({ title: '第一群', members: [] }));
    await expect(nav.getByTestId('group-nav-item')).toHaveCount(1);
    await nav.getByTestId('group-nav-item').click();
    await expect(p.getByTestId('group-chat')).toBeVisible();
    await expect(p.getByTestId('group-empty-members')).toBeVisible();
    await p.getByTestId('group-family-add').click();
    await p.getByTestId('group-family-astra').click();
    await expect(p.getByTestId('group-member-astra')).toBeVisible();
    await nav.getByRole('button', { name: t('zh-TW', 'group.new') }).click();
    await expect(nav.getByTestId('group-nav-item')).toHaveCount(2);
    await expect(p.getByTestId('group-empty-members')).toBeVisible();
    await expect(p.getByTestId('group-member-astra')).toHaveCount(0);
    await p.getByTestId('open-stats').click();
    await expect(p.getByTestId('group-chat')).toHaveCount(0);
    await nav.getByTestId('group-nav-item').first().click();
    await expect(p.getByTestId('group-chat')).toBeVisible();
    await expect(p.getByTestId('group-member-astra')).toBeVisible();
});
test('the group chat settings tab saves the sleepy threshold and a persona card, and resets the card', async ({
    desktop,
}) => {
    const root = fs.mkdtempSync(path.join(base, 'group-settings-')),
        d = defaults('zh-TW');
    fs.writeFileSync(
        path.join(root, 'settings.json'),
        JSON.stringify({ ...d, onboarded: true, mode: 'agent', islands: islands() }),
    );
    const p = await desktop.open(root, 'plain', true);
    const stored = () => {
        try {
            return JSON.parse(fs.readFileSync(path.join(root, 'group-chat.json'), 'utf8'));
        } catch {
            return {};
        }
    };
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-group').click();
    const tab = p.getByTestId('group-settings');
    await expect(tab).toBeVisible();
    await expect(tab.getByTestId('group-family').locator('label')).toHaveCount(6);
    const sleepy = tab.getByTestId('group-sleepy');
    await sleepy.fill('60');
    await sleepy.blur();
    await expect(tab.getByRole('status')).toHaveText(t('zh-TW', 'group.settingsSaved'));
    await expect.poll(() => stored().sleepyPct).toBe(60);
    const card = tab.locator('.group-card').first(),
        box = card.locator('textarea');
    await box.fill('說話很慢，喜歡用比喻。');
    await box.blur();
    await expect.poll(() => Object.values(stored().personas ?? {})).toEqual(['說話很慢，喜歡用比喻。']);
    await p.screenshot({ path: path.join(screens, 'group-settings-zh-TW.png') });
    await card.getByRole('button', { name: t('zh-TW', 'group.personaReset') }).click();
    await expect.poll(() => stored().personas).toEqual({});
    await expect(box).toHaveValue('');
    await expect.poll(() => p.evaluate(async () => (await window.coop.group.read()).sleepyPct)).toBe(60);
});
