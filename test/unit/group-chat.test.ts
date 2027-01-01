import { islandPng } from '../../src/main/island-png';
import { audience } from '../../src/shared/attachments';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, defaults, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { acpChatNote, dshChatTools } from '../../src/main/acp-chat-config';
import {
    GroupChat,
    acpChatFolder,
    dshPatchFile,
    chatArgs,
    chatEffort,
    chatFolder,
    codexChatConfig,
    codexChatNote,
    codexChatThread,
    groupChatFile,
    pngBytes,
    pngName,
    readGroups,
} from '../../src/main/group-chat';
import {
    caps,
    cleanGroups,
    defaultPersonas,
    familyChoices,
    familyModel,
    groupMembers,
    personaFor,
    maskShare,
    memberKey,
    memberStatus,
    mentions,
    replyPlan,
    pickReplies,
    recentCount,
    resolvePickedMembers,
    speakerNameLookup,
    systemPrompt,
    turnPrompt,
    worldEvents,
    type Group,
    type ChatMessage,
} from '../../src/shared/group-chat';
import { catalogs, languages } from '../../src/shared/i18n';
import type { Island, Snapshot } from '../../src/shared/types';
import type { Quota } from '../../src/shared/quota';
import { layout } from '../../src/renderer/islands/layout';
import { newRoom, roomScene } from '../../src/renderer/islands/room-scene';
import { projectScene } from '../../src/renderer/islands/model';
import { terrains } from '../../src/shared/island-art';
import { lifeIsland } from '../../src/shared/group-chat';

// F1 群聊島 v1: who replies, what a member is sent (and never sent), the store, and the share mask.
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
async function until(p: () => unknown, ms = 15000) {
    const start = Date.now();
    while (!p()) {
        if (Date.now() - start > ms) throw Error('timed out');
        await new Promise(r => setTimeout(r, 20));
    }
}
const folder = () => tempDir(path.resolve('.cache/test/group-'));
function islands() {
    const d = defaults('en'),
        [codex, claude] = d.islands;
    const opus: Island = { ...claude, id: uuid(), name: 'Second', character: 'opus' };
    const agy: Island = {
        ...codex,
        id: uuid(),
        name: 'Gem',
        provider: 'acp',
        args: ['acp'],
        preset: 'antigravity',
    };
    return { d, codex, claude, opus, agy, list: [codex, claude, opus, agy] };
}
const quota = (island: string, pct: number, allowed: boolean | null = true): Quota => ({
    island,
    provider: 'claude',
    windows: [{ id: 'seven_day', label: 'weekly', usedPct: pct, resetsAt: null }],
    allowed,
    observedAt: 1,
    source: 'claude-usage',
});
const say = (g: Group, m: Partial<ChatMessage> & { kind: ChatMessage['kind'] }) => {
    g.messages.push({ id: uuid(), seq: g.seq, at: g.seq, ...m } as ChatMessage);
    g.seq++;
};
const group = (title = 'Weekend'): Group => ({
    id: uuid(),
    title,
    createdAt: 0,
    seq: 0,
    pins: [],
    messages: [],
    sessions: {},
    members: [],
});
const calls = (root: string) => {
    const f = path.join(root, 'fixture-chat-calls.jsonl');
    return fs.existsSync(f)
        ? fs
              .readFileSync(f, 'utf8')
              .trim()
              .split('\n')
              .map(l => JSON.parse(l))
        : [];
};

test('explicit picks can include Claude, Codex and ACP, but not a Claude island on another endpoint', () => {
    const { list, codex, claude, opus, agy } = islands(),
        glm = { ...claude, id: uuid(), name: 'GLM', preset: 'glm', character: '' };
    const picked = [
        memberKey(codex.id, 'astra'),
        memberKey(claude.id, 'fable'),
        memberKey(opus.id, 'opus'),
        memberKey(agy.id, 'gemini'),
        glm.id,
    ];
    expect(resolvePickedMembers([...list, glm], 'en', picked).map(m => [m.island.id, m.name])).toEqual([
        [codex.id, 'Astra'],
        [claude.id, 'Fable'],
        [opus.id, 'Opus'],
        [agy.id, 'Helium'],
    ]);
    const twin = { ...claude, id: uuid(), name: 'Twin' },
        fables = [memberKey(claude.id, 'fable'), memberKey(twin.id, 'fable')];
    expect(resolvePickedMembers([claude, twin], 'en', fables).map(m => m.name)).toEqual([
        `Fable (${claude.name})`,
        'Fable (Twin)',
    ]);
});

test('historical names distinguish islands without making former speakers available to @', () => {
    const { claude } = islands(),
        twin = { ...claude, id: uuid(), name: 'Twin' },
        list = [claude, twin],
        haiku = memberKey(claude.id, 'haiku'),
        active = resolvePickedMembers(list, 'en', [haiku]),
        nameOf = speakerNameLookup(list, 'en', active);
    expect(nameOf(undefined, haiku)).toBe('Haiku');
    expect(nameOf('fable', claude.id)).toBe(`Fable (${claude.name})`);
    expect(nameOf('fable', memberKey(twin.id, 'fable'))).toBe('Fable (Twin)');
    expect(mentions('@Fable (Twin) @Haiku', active)).toEqual([]);
});

test('member quota: fractional use does not put a member to sleep early', () => {
    const { claude } = islands();
    const status = (pct: number, allowed = true) => memberStatus(claude, quota(claude.id, pct, allowed), 75);
    expect.soft(status(99.6)).toEqual({ pct: 99, asleep: false, sleepy: true });
    expect(status(100).asleep).toBe(true);
    expect(status(20, false).asleep).toBe(true);
    expect(status(74.6)).toEqual({ pct: 74, asleep: false, sleepy: false });
    expect(status(75).sleepy).toBe(true);
});

test('who replies: @ order, otherwise the longest silent member that is not sleepy', () => {
    // Explicit island-only keys still support @island for groups edited from an older save.
    const { list, claude, opus } = islands(),
        ms = resolvePickedMembers(list, 'en', [claude.id, opus.id]),
        g = group();
    const awake = () => ({ pct: 10, asleep: false, sleepy: false });
    expect(mentions('@Opus first, then @fable and @OPUS again', ms)).toEqual([opus.id, claude.id]);
    expect(mentions('mail me@opusx, @Second', ms)).toEqual([opus.id]);
    expect(mentions('@Second', ms)).toEqual([opus.id]);
    expect(mentions('@Gem is not a member yet', ms)).toEqual([]);
    expect(pickReplies(g, '@Fable @Opus hi', ms, awake).steps.map(s => s.island)).toEqual([
        claude.id,
        opus.id,
    ]);
    // Nobody spoke yet: the first member. Then whoever has been quiet the longest.
    expect(pickReplies(g, 'hi all', ms, awake).steps.map(s => s.island)).toEqual([claude.id]);
    say(g, { kind: 'member', island: claude.id, character: 'fable', text: 'hello' });
    expect(pickReplies(g, 'hi', ms, awake).steps.map(s => s.island)).toEqual([opus.id]);
    say(g, { kind: 'member', island: opus.id, character: 'opus', text: 'hey' });
    expect(pickReplies(g, 'hi', ms, awake).steps.map(s => s.island)).toEqual([claude.id]);
    // Sleepy members are never picked without @; when all are sleepy nobody is called.
    const q = { [claude.id]: quota(claude.id, 78), [opus.id]: quota(opus.id, 40) };
    const status = (i: Island) => memberStatus(i, q[i.id], 75);
    expect(status(claude)).toEqual({ pct: 78, asleep: false, sleepy: true });
    expect(pickReplies(g, 'hi', ms, status).steps.map(s => s.island)).toEqual([opus.id]);
    expect(pickReplies(g, 'hi', ms, i => memberStatus(i, q[i.id], 30))).toEqual({
        steps: [],
        none: 'allSleepy',
    });
    // @ a sleepy member: a yawn first (local, zero tokens), then a normal reply. Exhausted: it goes to sleep.
    expect(pickReplies(g, '@Fable you there?', ms, status).steps).toEqual([
        { island: claude.id, pct: 78, notice: 'yawn' },
    ]);
    q[opus.id] = quota(opus.id, 100, false);
    expect(pickReplies(g, '@Opus @Fable', ms, status)).toMatchObject({
        issue: { kind: 'asleep', name: 'Opus' },
        steps: [],
    });
    expect(pickReplies(g, 'hi', [], status)).toEqual({ steps: [], none: 'noMembers' });
});

test('prompt layers: persona, world, pins and recent messages, then what is new; each layer is capped', () => {
    const { list, claude, opus } = islands(),
        ms = resolvePickedMembers(list, 'en', [claude.id, opus.id]),
        me = ms.find(m => m.island.id === opus.id)!,
        g = group('Cats');
    const sys = systemPrompt('Opus', 'Dry humor.', 'zh-TW');
    expect(sys).toMatch(/^You are Opus, /);
    expect(sys).toContain('Dry humor.');
    expect(sys).toContain('Traditional Chinese');
    expect(sys).toContain('no tools');
    expect(systemPrompt('Opus', 'x'.repeat(5000), 'en')).not.toContain('x'.repeat(caps.persona + 1));
    const now = Date.UTC(2026, 11, 11);
    const world = worldEvents({
        lang: 'en',
        now,
        islands: list,
        announcements: [
            { id: 'a', at: now - 8 * 86400000, kind: 'gift', item: 'tea', character: 'opus' },
            ...Array.from({ length: 25 }, (_, n) => ({
                id: 'g' + n,
                at: now - n * 1000,
                kind: 'gift' as const,
                item: 'carrot' as const,
                character: 'opus',
            })),
            { id: 'x', at: now - 5, kind: 'achievement', achievement: 'nightOwl', island: claude.id },
        ],
        rows: [
            { island: claude.id, status: 'completed', endedAt: now - 1000 },
            { island: claude.id, status: 'completed', endedAt: now - 2000 },
            { island: opus.id, status: 'failed', endedAt: now },
        ],
    });
    expect(world.filter(e => !e.summary)).toHaveLength(20);
    expect(world.map(e => e.text).join('\n')).not.toContain('some tea'); // older than 7 days
    expect(world.map(e => e.text)).toContain(
        `Achievement: work finished between midnight and 5 a.m. (island ${claude.name}).`,
    );
    expect(world.at(-1)).toMatchObject({
        summary: true,
        text: `Work in the last 7 days (counts only): ${claude.name} finished 2 turns.`,
    });
    for (let n = 0; n < recentCount + 20; n++) say(g, { kind: 'user', text: `old ${n} ` + 'y'.repeat(200) });
    say(g, { kind: 'member', island: opus.id, character: 'opus', text: 'my last line' });
    const pinned = g.messages[3];
    g.pins = [pinned.id];
    say(g, { kind: 'notice', notice: 'yawn', island: claude.id, pct: 80 });
    say(g, { kind: 'member', island: claude.id, character: 'fable', text: 'Fable here' });
    say(g, { kind: 'user', text: '@Opus what now?' });
    const nameOf = (c: string, i: string) => ms.find(m => m.island.id === i)?.name ?? c;
    const fresh = turnPrompt({ g, me, fresh: true, world, nameOf }).text;
    const at = (s: string) => fresh.indexOf(s);
    expect(at('# Group chat: Cats')).toBe(0);
    expect(
        [
            at('## World events'),
            at('## Pinned messages'),
            at('## Earlier in this group'),
            at('## New since you last spoke'),
            at('---'),
        ].every((v, n, a) => v > 0 && (!n || v > a[n - 1])),
    ).toBe(true);
    expect(fresh).toContain('[User] old 3 ');
    expect(fresh).toContain('[Opus (you)] my last line');
    expect(fresh.slice(at('## New since'))).toBe(
        '## New since you last spoke\n[Fable] Fable here\n[User] @Opus what now?\n---\nReply now as Opus with one short group chat message.',
    );
    expect(fresh).not.toContain('yawn');
    const earlier = fresh.slice(at('## Earlier'), at('## New since'));
    expect(earlier.length).toBeLessThanOrEqual(caps.earlier + 40);
    expect(earlier).toContain(`old ${recentCount + 19} `);
    expect(earlier).not.toContain('old 20 ');
    // Resumed: only what is new since this member's own reply; the weekly summary is not repeated.
    g.sessions[opus.id] = {
        session: 's1',
        turns: 3,
        chars: 10,
        seen: g.messages.find(m => m.kind === 'member' && m.island === opus.id)!.seq,
        pinKey: pinned.id,
        worldAt: now,
    };
    const resumed = turnPrompt({ g, me, fresh: false, world, nameOf }).text;
    expect(resumed).toBe(
        '# Group chat: Cats\n## New since you last spoke\n[Fable] Fable here\n[User] @Opus what now?\n---\nReply now as Opus with one short group chat message.',
    );
    expect(turnPrompt({ g, me, fresh: false, world, nameOf, chatter: true }).text).toContain(
        'start a light, friendly topic',
    );
});

test('a Claude chat member runs with --system-prompt, --tools "", --safe-mode and no work prompt', () => {
    const args = chatArgs({ system: 'You are Opus, ...', model: 'opus', resume: 'abc' });
    expect(args).toEqual([
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--system-prompt',
        'You are Opus, ...',
        '--tools',
        '',
        '--safe-mode',
        '--model',
        'opus',
        '--resume',
        'abc',
    ]);
    expect(chatArgs({ system: 'S' })).not.toContain('--resume');
    // Chat thinks at the lowest level the model offers; none offered, the CLI default.
    expect(chatArgs({ system: 'S', model: 'opus', effort: 'low' })).toEqual(
        expect.arrayContaining(['--effort', 'low']),
    );
    expect(chatArgs({ system: 'S' })).not.toContain('--effort');
    expect([
        chatEffort(['low', 'medium', 'high']),
        chatEffort(['none', 'minimal', 'low', 'high']),
        chatEffort(['minimal', 'low']),
        chatEffort([]),
        chatEffort(undefined),
        chatEffort(['medium', 'high']),
    ]).toEqual(['low', 'none', 'minimal', undefined, undefined, undefined]);
    for (const flag of [
        '--mcp-config',
        '--permission-prompt-tool',
        '--permission-mode',
        '--dangerously-skip-permissions',
        '--add-dir',
    ])
        expect(args).not.toContain(flag);
});

// The Claude rounds run without the Codex and ACP islands unless a test asks for them.
function chatSetup(root = folder(), withCodex = false, withAcp = false) {
    vi.stubEnv('COOPLAND_DATA', root);
    const { d, list: all, codex, claude, opus, agy } = islands(),
        q: Record<string, Quota> = {},
        list = all.filter(i => (withCodex || i !== codex) && (withAcp || i !== agy));
    const project = path.join(root, 'secret-project');
    fs.mkdirSync(project);
    // Work memory, a journal and a CLI memory file that must never reach a chat member.
    const thread = {
        id: uuid(),
        project: 'p1',
        island: claude.id,
        title: 'WORK-TITLE-4b1',
        options: { model: '', effort: '', permission: 'ask' as const },
    };
    const snap: Pick<Snapshot, 'settings' | 'quota' | 'state' | 'logs' | 'removedUsage'> = {
        settings: { ...d, islands: list },
        quota: q,
        removedUsage: [],
        state: {
            projects: [{ id: 'p1', path: project, name: 'secret-project' }],
            threads: [thread],
            tasks: [],
        },
        logs: {
            [thread.id]: [
                {
                    seq: 1,
                    at: 1,
                    threadId: thread.id,
                    turnId: 't',
                    kind: 'message.done',
                    data: { role: 'user', id: 'prompt', text: 'WORK-MEMORY-7f3' },
                },
            ],
        },
    };
    fs.writeFileSync(path.join(root, 'journal.json'), JSON.stringify({ '2026-12-11': 'JOURNAL-NOTE-9c1' }));
    fs.mkdirSync(path.join(root, 'fake-claude'), { recursive: true });
    fs.writeFileSync(path.join(root, 'fake-claude', 'CLAUDE.md'), 'CLI-MEMORY-2e8');
    const seen: unknown[] = [],
        pushed: number[] = [];
    const chat = new GroupChat(root, {
        snapshot: () => snap,
        quota: (id, info) => seen.push([id, info]),
        push: () => pushed.push(1),
    });
    return { root, chat, codex, claude, opus, agy, q, seen, pushed, snap };
}

function createWithMembers(chat: GroupChat, title: string, ...picked: string[]) {
    const id = chat.create({ title, members: [] });
    chat.config({ groupMembers: { [id]: picked } });
    return id;
}

test('an empty group cannot call anyone; @ and chatter only reach members added to this group', async () => {
    const { root, chat, claude } = chatSetup(),
        haiku = memberKey(claude.id, 'haiku'),
        sonnet = memberKey(claude.id, 'sonnet');
    chat.config({ family: { [claude.id]: ['haiku'] } });
    const id = chat.create({ title: 'Invitations' }),
        g = chat.group(id);
    expect(g.members).toEqual([]);
    expect(() => chat.send(id, '@Haiku hello')).toThrow();
    expect(g.messages).toEqual([]);
    chat.chatter(id);
    await chat.round;
    expect(g.messages).toMatchObject([{ kind: 'notice', notice: 'noMembers' }]);
    expect(calls(root)).toEqual([]);

    chat.config({ groupMembers: { [id]: [sonnet, haiku] } });
    expect(() => chat.send(id, '@Opus @Haiku @Fable hello')).toThrow();
    expect(calls(root)).toEqual([]);
    expect(g.messages).toHaveLength(1);
    chat.send(id, '@Haiku hello');
    await chat.round;
    expect(calls(root)).toHaveLength(1);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: haiku });
    chat.chatter(id);
    await chat.round;
    expect(calls(root)).toHaveLength(2);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: sonnet });
    expect(Object.keys(g.sessions)).toEqual([haiku, sonnet]);
});

test('a round with the simulated CLI: independent replies with token counts, sessions resume, and nothing from work is sent', async () => {
    const { root, chat, claude, opus } = chatSetup(),
        fable = memberKey(claude.id, 'fable'),
        opusKey = memberKey(opus.id, 'opus'),
        id = createWithMembers(chat, 'Tea time', fable, opusKey);
    chat.send(id, '@Opus @Fable good morning');
    await chat.round;
    const g = chat.group(id),
        replies = g.messages.filter(m => m.kind === 'member');
    expect(replies.map(m => m.kind === 'member' && [m.island, m.text])).toEqual(
        expect.arrayContaining([
            [opusKey, 'Opus 收到：@Opus @Fable good morning'],
            [fable, 'Fable 收到：@Opus @Fable good morning'],
        ]),
    );
    expect(replies.every(m => m.kind === 'member' && m.usage.input === 1200 && m.usage.output === 34)).toBe(
        true,
    );
    let sent = calls(root);
    expect(sent).toHaveLength(2);
    for (const c of sent) expect(c.text).not.toContain('收到');
    for (const c of sent) {
        expect(c.args).toContain('--safe-mode');
        expect(c.args[c.args.indexOf('--tools') + 1]).toBe('');
        expect(c.args[c.args.indexOf('--system-prompt') + 1]).toMatch(/^You are (Opus|Fable), /);
        expect(c.memoryOff).toBe('1');
        expect(c.resume).toBeNull();
        expect(fs.realpathSync(c.cwd)).toBe(fs.realpathSync(chatFolder(root)));
        const all = JSON.stringify(c);
        for (const secret of [
            'WORK-MEMORY-7f3',
            'WORK-TITLE-4b1',
            'JOURNAL-NOTE-9c1',
            'CLI-MEMORY-2e8',
            'secret-project',
        ])
            expect(all).not.toContain(secret);
    }
    // The next message resumes each member's own session with only what is new to it.
    chat.send(id, '@Opus and now?');
    await chat.round;
    sent = calls(root);
    expect(sent).toHaveLength(3);
    expect(sent[2].resume).toBe(g.sessions[opusKey].session);
    expect(sent[2].args).toContain('--resume');
    expect(sent[2].text).not.toContain('[User] @Opus @Fable good morning');
    expect(sent[2].text).toContain('[Fable] Fable 收到');
    expect(sent[2].text).toContain('[User] @Opus and now?');
    expect(g.sessions[opusKey].turns).toBe(2);
    // A long session restarts from the layers instead of relying on CLI compaction.
    g.sessions[opusKey].turns = 30;
    chat.send(id, '@Opus fresh start');
    await chat.round;
    sent = calls(root);
    expect(sent[3].args).not.toContain('--resume');
    expect(sent[3].text).toContain('## Earlier in this group');
    expect(g.sessions[opusKey].turns).toBe(1);
});

test('sleepy and exhausted members: a local yawn, then a reply; quota used up means asleep, not an error', async () => {
    const { root, chat, claude, opus, q, seen } = chatSetup(),
        fable = memberKey(claude.id, 'fable'),
        opusKey = memberKey(opus.id, 'opus'),
        id = createWithMembers(chat, 'Late', fable, opusKey);
    q[claude.id] = quota(claude.id, 78);
    chat.send(id, 'anyone?');
    await chat.round;
    let g = chat.group(id);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: opusKey }); // Fable is sleepy
    chat.send(id, '@Fable still up?');
    await chat.round;
    expect(g.messages.slice(-2).map(m => (m.kind === 'notice' ? m.notice : m.kind))).toEqual([
        'yawn',
        'member',
    ]);
    expect(g.messages.at(-2)).toMatchObject({ notice: 'yawn', island: fable, pct: 78 });
    const before = calls(root).length;
    q[opus.id] = quota(opus.id, 100, false);
    chat.send(id, '@Opus hello');
    await chat.round;
    expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'asleep', island: opusKey });
    expect(calls(root)).toHaveLength(before); // no call for a member already out of quota
    q[opus.id] = quota(opus.id, 10);
    chat.send(id, '@Opus [[fake:limit]]');
    await chat.round;
    g = chat.group(id);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'asleep', island: opusKey });
    expect(seen).toEqual([[opus.id, expect.objectContaining({ status: 'rejected' })]]);
    chat.config({ sleepyPct: 50 });
    q[opus.id] = quota(opus.id, 60);
    chat.send(id, 'quiet please');
    await chat.round;
    expect(chat.group(id).messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'allSleepy' });
});

test('a failed resumed session is started again once; a member that still fails leaves a local notice', async () => {
    const { root, chat, opus } = chatSetup(),
        opusKey = memberKey(opus.id, 'opus'),
        id = createWithMembers(chat, 'Crash', opusKey);
    chat.send(id, '@Opus hi');
    await chat.round;
    chat.send(id, '@Opus [[fake:crash]]');
    await chat.round;
    const sent = calls(root);
    expect(sent).toHaveLength(3);
    expect(sent[1].args).toContain('--resume');
    expect(sent[2].args).not.toContain('--resume');
    expect(chat.group(id).messages.at(-1)).toMatchObject({
        kind: 'notice',
        notice: 'failed',
        island: opusKey,
    });
    // 讓大家聊聊 in another group: one member, one call, a topic of its own.
    const calm = createWithMembers(chat, 'Calm', opusKey);
    chat.chatter(calm);
    await chat.round;
    expect(calls(root)).toHaveLength(4);
    expect(calls(root).at(-1).text).toContain('start a light, friendly topic');
    expect(chat.group(calm).messages).toMatchObject([{ kind: 'member', island: opusKey }]);
});

test('the group store round-trips through group-chat.json; bad records are dropped and a broken file is set aside', async () => {
    const { root, chat, opus } = chatSetup(),
        opusKey = memberKey(opus.id, 'opus'),
        a = createWithMembers(chat, 'One', opusKey),
        b = chat.create({ title: 'Two' });
    chat.send(a, '@Opus hi');
    await chat.round;
    const user = chat.group(a).messages[0];
    chat.pin(a, user.id, true);
    chat.config({ sleepyPct: 60, personas: { opus: 'Speaks in rhymes.' } });
    chat.seen();
    chat.rename(b, 'Two renamed');
    expect(() => chat.pin(a, 'nope', true)).toThrow();
    expect(() => chat.config({ sleepyPct: 0 })).toThrow();
    expect(() => chat.config({ other: 1 })).toThrow();
    expect(() => chat.send(a, '')).toThrow();
    expect(() => chat.send(a, 'x'.repeat(4001))).toThrow();
    const again = readGroups(root);
    expect(again).toEqual(JSON.parse(JSON.stringify(chat.data)));
    expect(again.groups.map(g => g.title)).toEqual(['One', 'Two renamed']);
    expect(again).toMatchObject({ noticeSeen: true, sleepyPct: 60, personas: { opus: 'Speaks in rhymes.' } });
    expect(again.groups[0].pins).toEqual([user.id]);
    expect(again.groups[0].sessions[opusKey]).toMatchObject({ turns: 1, seen: 1 });
    expect(again.groups.map(g => g.members)).toEqual([[opusKey], []]);
    // A new group starts empty.
    expect(again.groups[1].messages).toEqual([]);
    chat.remove(b);
    expect(readGroups(root).groups.map(g => g.title)).toEqual(['One']);
    expect(
        cleanGroups({
            sleepyPct: 'x',
            groups: [
                {
                    id: 'g',
                    title: 'T',
                    createdAt: 1,
                    messages: [
                        { id: 'm', seq: 0, at: 1, kind: 'user', text: 'ok' },
                        { id: 'bad', kind: 'user' },
                        { id: 'n', seq: 1, at: 2, kind: 'notice', notice: 'nope' },
                    ],
                    pins: ['m', 'missing'],
                },
            ],
        }),
    ).toEqual({
        noticeSeen: false,
        sleepyPct: 75,
        personas: {},
        family: {},
        groups: [
            {
                id: 'g',
                title: 'T',
                createdAt: 1,
                seq: 1,
                pins: ['m'],
                messages: [{ id: 'm', seq: 0, at: 1, kind: 'user', text: 'ok' }],
                sessions: {},
            },
        ],
    });
    fs.writeFileSync(groupChatFile(root), '{"groups": [');
    expect(readGroups(root).groups).toEqual([]);
    expect(fs.readdirSync(root).filter(n => /^group-chat\.bad-\d+\.json$/.test(n))).toHaveLength(1);
});

test('share as PNG: paths and project names are masked; only a real PNG is written', () => {
    const o = {
        projects: [
            { name: 'acme-shop', path: 'D:\\work\\Acme Shop' },
            { name: '碼嶼', path: '/home/dev/coopland' },
        ],
        path: '[path]',
        project: '[project]',
    };
    expect(maskShare('see D:\\work\\Acme Shop\\src\\a.ts and D:/work/Acme Shop/README.md', o)).toBe(
        'see [path] and [path]',
    );
    expect(
        maskShare(
            'D:\\data\\me\\notes.txt, /home/dev/coopland/src/x.ts and ~/x/y; also \\\\server\\share\\f',
            o,
        ),
    ).toBe('[path], [path] and [path]; also [path]');
    expect(maskShare('acme-shop is fine, coopland too, 碼嶼也是', o)).toBe(
        '[project] is fine, [project] too, [project]也是',
    );
    expect(maskShare('https://github.com/chen-006/meow-ai-arena and/or 1/2, plan C: done', o)).toBe(
        'https://github.com/chen-006/meow-ai-arena and/or 1/2, plan C: done',
    );
    expect(maskShare('Opened /etc/hosts.', o)).toBe('Opened [path].');
    const png =
        'data:image/png;base64,' +
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64');
    expect(pngBytes(png)).toHaveLength(10);
    expect(() => pngBytes('data:image/png;base64,' + Buffer.from('GIF89a').toString('base64'))).toThrow();
    expect(() => pngBytes('data:text/html;base64,AAAA')).toThrow();
    expect(pngName('a/b:c*?')).toBe('a b c');
    expect(pngName('')).toBe('CoopLand');
});

test('isolation, work side: group chat never reaches a work prompt, raw log, thread log or handoff', async () => {
    const root = folder();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    const project = s.project(cwd),
        claude = db.settings.islands.find(i => i.provider === 'claude')!;
    const chat = new GroupChat(root, { snapshot: () => s.snapshot() }),
        id = createWithMembers(chat, 'GROUP-TITLE-51d', memberKey(claude.id, 'fable'));
    chat.send(id, '@Fable GROUP-CHAT-SECRET-0a9');
    await chat.round;
    expect(chat.group(id).messages.filter(m => m.kind === 'member')).toHaveLength(1);
    const th = s.thread(s.create(project, claude.id));
    s.send(th.id, '[[fake:plain]] WORK-PROMPT-c44', th.options);
    await until(() => (s.db.logs[th.id] ?? []).some(e => e.kind === 'turn.ended'));
    const files = (dir: string): string[] =>
        fs.existsSync(dir)
            ? fs
                  .readdirSync(dir, { withFileTypes: true })
                  .flatMap(f => (f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]))
            : [];
    const work = [...files(path.join(root, 'raw')), ...files(path.join(root, 'threads'))]
        .map(f => fs.readFileSync(f, 'utf8'))
        .join('\n');
    expect(work).toContain('WORK-PROMPT-c44'); // what the work CLI was sent is on record
    for (const secret of ['GROUP-CHAT-SECRET-0a9', 'GROUP-TITLE-51d', '收到'])
        expect(work).not.toContain(secret);
    expect(JSON.stringify(s.snapshot())).not.toContain('GROUP-CHAT-SECRET-0a9');
    expect(s.relayDraft(th.id).text).not.toContain('GROUP-CHAT-SECRET-0a9');
});

test('isolation, by construction: only the group chat module and its IPC read group-chat.json, and no work module imports it', () => {
    const hits: string[] = [],
        imports: string[] = [];
    const walk = (dir: string) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, f.name);
            if (f.isDirectory()) {
                if (!p.replaceAll('\\', '/').startsWith('src/renderer/assets')) walk(p);
                continue;
            }
            if (!/\.tsx?$/.test(p)) continue;
            const s = fs.readFileSync(p, 'utf8'),
                rel = p.replaceAll('\\', '/');
            if (
                /\b(readGroups|groupChatFile|GroupChat\b|group-chat\.json)/.test(s) &&
                !rel.startsWith('src/renderer/')
            )
                hits.push(rel);
            if (/from '[./]*(?:shared\/|main\/|\.\.\/)*group-chat'/.test(s)) imports.push(rel);
        }
    };
    walk('src');
    expect(hits.sort()).toEqual(['src/main/group-chat.ts', 'src/main/index.ts', 'src/shared/group-chat.ts']);
    const work =
        /^src\/main\/(service|relay|task.engine|collaboration|collab-mcp|monitor|limits|inbox|receipts|verify|checkpoints|shadow|store|journal|life)\.ts$|^src\/main\/providers\//;
    expect(imports.filter(f => work.test(f))).toEqual([]);
});
test('the life island stands beside the dock (below the last row on a narrow map) and its lounge seats the members, with no inbox', () => {
    const { d, list } = islands(),
        settings = { ...d, islands: list };
    const s = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        work: {},
        logs: {},
        inbox: [{ id: 'q', state: 'open', kind: 'question' }],
        waits: {},
        models: {},
        minuteMs: 60000,
    } as unknown as Snapshot;
    const actors = projectScene(s, 0, 0, new Map()).actors,
        terrain = terrains.find(x => x.key === 'oldtown')!;
    const plain = layout(actors, { width: 1280, height: 800 }, 2),
        wide = layout(actors, { width: 1280, height: 800 }, 2, { id: lifeIsland, terrain });
    expect(wide.spots.slice(0, -1)).toEqual(plain.spots);
    const spot = wide.spots.at(-1)!,
        dock = wide.spots[0];
    expect(spot).toMatchObject({ id: lifeIsland, y: dock.y, row: -2 });
    expect(spot.actor).toBeUndefined();
    for (const o of wide.spots.slice(0, -1))
        expect(
            spot.x >= o.x + 128 ||
                spot.x + 128 <= o.x ||
                spot.y >= o.y + o.terrain.size[1] ||
                spot.y + terrain.size[1] <= o.y,
        ).toBe(true);
    const narrow = layout(actors, { width: 640, height: 800 }, 2, { id: lifeIsland, terrain }),
        low = narrow.spots.at(-1)!;
    expect(low.y).toBeGreaterThan(Math.max(...narrow.spots.slice(0, -1).map(o => o.y)));
    expect(narrow.height).toBeGreaterThanOrEqual(low.y + terrain.size[1]);
    const seats = list
        .filter(i => i.provider === 'claude')
        .map((i, n) => ({ island: i.id, anim: n ? 'sleep' : 'think' }));
    const scene = roomScene(s, lifeIsland, 10, { ...newRoom(lifeIsland, 0), life: seats });
    expect(scene.room.key).toBe('shared');
    expect(scene.actor).toBeUndefined();
    expect(scene.pending).toBe(0);
    expect(scene.figures.map(f => [f.id, f.kind, f.anim, f.seat])).toEqual(
        seats.map((x, n) => [x.island, 'guest', x.anim, n]),
    );
    expect(roomScene(s, 'dock', 10, newRoom('dock', 0)).pending).toBe(1);
});
// The settings tab shows each default persona in the UI language; the English text is the prompt itself.
test('every default persona has display text in all eight languages, and the English one is the prompt', () => {
    for (const k of [...Object.keys(defaultPersonas), 'generic'])
        for (const lang of languages) {
            const key = 'group.persona.' + k,
                text = (catalogs[lang] as Record<string, string>)[key];
            expect(text, lang + ' ' + key).toBeTruthy();
            if (lang === 'en')
                expect(text).toBe(k === 'generic' ? personaFor('nobody', {}) : defaultPersonas[k]);
        }
});

// 12/11: an island brings more of its family into the chat (Haiku from a Fable island), each with its own model and card.
test('family members: own id, model and @name, picked in turn; stored and validated', () => {
    const { list, claude, opus, codex, agy } = islands();
    expect(familyModel('haiku')).toBe('haiku');
    expect(
        familyModel('haiku', [
            { model: 'default', name: 'Default' },
            { model: 'haiku', name: 'Haiku' },
        ]),
    ).toBe('haiku');
    expect(
        familyModel('fable', [
            { model: 'opus', name: 'Opus' },
            { model: 'claude-fable-5-2', name: 'Fable' },
        ]),
    ).toBe('claude-fable-5-2');
    expect(familyModel('sonnet', [{ model: 'x-1', name: 'Sonnet 5.5' }])).toBe('x-1');
    // Only a saved group without a members field uses the old family selection and island order.
    const legacy = cleanGroups({
        family: { [claude.id]: ['haiku', 'sonnet', 'fable', 'grok'], [codex.id]: ['terra'] },
        groups: [{ id: 'old', title: 'Old group', createdAt: 1 }],
    });
    const ms = groupMembers(list, 'en', legacy.groups[0], legacy, {
        [claude.id]: [{ model: 'claude-haiku-5-5', name: 'Haiku' }],
    });
    // Fable is the island's own character and Grok is not family; Codex has no aliases, so without its model list
    // neither Terra nor Astra's own model is known (Astra runs on the account default).
    expect(ms.map(m => [m.id, m.name, m.model ?? null, !!m.extra])).toEqual([
        [codex.id, 'Astra', null, false],
        [claude.id, 'Fable', 'fable', false],
        [claude.id + '/sonnet', 'Sonnet', 'sonnet', true],
        [claude.id + '/haiku', 'Haiku', 'claude-haiku-5-5', true],
        [opus.id, 'Opus', 'opus', false],
        [agy.id, 'Helium', null, false],
    ]);
    // The island name calls the island's own character; a family member answers to its own name.
    expect(mentions(`@Haiku and @${claude.name}`, ms)).toEqual([claude.id + '/haiku', claude.id]);
    const awake = () => ({ pct: 10, asleep: false, sleepy: false }),
        g = group();
    say(g, { kind: 'member', island: claude.id, character: 'fable', text: 'a' });
    say(g, { kind: 'member', island: codex.id, character: 'astra', text: 'b' });
    expect(pickReplies(g, 'hi', ms, awake).steps.map(s => s.island)).toEqual([claude.id + '/sonnet']);
    // Two Opus: the island one and one brought by the Fable island, told apart by island name.
    const twoOpus = [memberKey(claude.id, 'opus'), memberKey(opus.id, 'opus')];
    expect(resolvePickedMembers(list, 'en', twoOpus).map(m => m.name)).toEqual([
        `Opus (${claude.name})`,
        `Opus (${opus.name})`,
    ]);
    expect(
        cleanGroups({
            family: { a: ['haiku', 'haiku', 'BAD', 'sonnet'], b: [], c: 'x', ['x'.repeat(81)]: ['haiku'] },
        }).family,
    ).toEqual({ a: ['haiku', 'sonnet'] });
    expect(cleanGroups({}).family).toEqual({});
});

test('a family member runs on its own model with its own persona card, and keeps its own session', async () => {
    const { root, chat, claude, snap } = chatSetup(),
        id = chat.create({ title: 'Family', members: [] }),
        me = memberKey(claude.id, 'haiku'),
        fable = memberKey(claude.id, 'fable');
    for (const bad of [
        { family: { x: ['BAD'] } },
        { family: { x: 'haiku' } },
        { family: { x: Array(9).fill('haiku') } },
        { family: [] },
    ])
        expect(() => chat.config(bad)).toThrow();
    chat.config({ family: { [claude.id]: ['haiku', 'haiku'] } });
    expect(chat.data.family).toEqual({ [claude.id]: ['haiku'] });
    expect(chat.group(id).members).toEqual([]);
    chat.config({ groupMembers: { [id]: [me, fable] } });
    Object.assign(snap, {
        models: {
            [claude.id]: [
                { model: 'default', name: 'Default', default: true, efforts: [] },
                { model: 'claude-haiku-5-5', name: 'Haiku', default: false, efforts: [] },
            ],
        },
    });
    chat.send(id, '@Haiku hello');
    await chat.round;
    const [call] = calls(root),
        g = chat.group(id);
    expect(call.args[call.args.indexOf('--model') + 1]).toBe('claude-haiku-5-5');
    expect(call.args[call.args.indexOf('--system-prompt') + 1]).toContain('You are Haiku, ');
    expect(call.args[call.args.indexOf('--system-prompt') + 1]).toContain(defaultPersonas.haiku);
    expect(g.messages.at(-1)).toMatchObject({
        kind: 'member',
        island: me,
        character: 'haiku',
        text: 'Haiku 收到：@Haiku hello',
    });
    expect(Object.keys(g.sessions)).toEqual([me]);
    // The island's own Fable is a separate member. With no island model it runs on Fable, not the account default;
    // an island model set by the user wins.
    const own = (i: Island) => resolvePickedMembers([i], 'en', [i.id])[0];
    expect(own({ ...claude, model: 'sonnet' })).toMatchObject({ character: 'sonnet' });
    expect(own({ ...claude, model: 'claude-opus-5-5', character: 'fable' }).model).toBeUndefined();
    chat.send(id, '@Fable and you?');
    await chat.round;
    const second = calls(root)[1];
    expect(second.args[second.args.indexOf('--model') + 1]).toBe('fable');
    expect(second.text).toContain('[Haiku] Haiku 收到');
    expect(Object.keys(g.sessions).sort()).toEqual([fable, me].sort());
    // A removed member is not an invitation to the longest-silent speaker.
    chat.config({ groupMembers: { [id]: [fable] } });
    expect(() => chat.send(id, '@Haiku still there?')).toThrow();
    expect(calls(root)).toHaveLength(2);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: fable });
});

test('the lounge seats a family member with its own figure and name', () => {
    const { d, list, claude } = islands(),
        s = {
            settings: { ...d, islands: list },
            state: { projects: [], threads: [], tasks: [] },
            work: {},
            logs: {},
            inbox: [],
            waits: {},
            models: {},
            minuteMs: 60000,
        } as unknown as Snapshot;
    const seats = [
        { island: claude.id, anim: 'tea' },
        { island: claude.id, id: claude.id + '/haiku', character: 'haiku', name: 'Haiku', anim: 'think' },
    ];
    const scene = roomScene(s, lifeIsland, 10, { ...newRoom(lifeIsland, 0), life: seats });
    expect(scene.figures.map(f => [f.id, f.skin, f.label, f.anim])).toEqual([
        [claude.id, 'fable', claude.name, 'tea'],
        [claude.id + '/haiku', 'haiku', 'Haiku', 'think'],
    ]);
});

// 12/11: Codex islands chat too. Astra, Sol, Terra and Luna are Codex models (gpt-6.2-astra, gpt-6.2-sol, ...), so the
// family comes from the island's model list, newest first; a Codex member runs on an app-server with tools turned off.
const codexModels = [
    { model: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
    { model: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' },
    { model: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
    { model: 'gpt-6-astra', name: 'GPT-6-Astra' },
    { model: 'gpt-6-luna', name: 'GPT-6-Luna' },
];
test('a Codex island chats as its character and brings Sol, Terra and Luna by its model list', () => {
    const { codex, claude } = islands();
    expect(familyChoices(codex, 'astra', codexModels).map(x => [x.character.key, x.model])).toEqual([
        ['sol', 'gpt-6.2-sol'],
        ['terra', 'gpt-6.1-terra'],
        ['luna', 'gpt-6-luna'],
    ]);
    expect(familyChoices(codex, 'astra')).toEqual([]);
    expect(familyModel('astra', codexModels, false)).toBe('gpt-6.2-astra');
    expect(familyModel('astra', [], false)).toBeUndefined();
    // MCP servers are switched off by name; a name that could reach into another config key is dropped.
    const t = codexChatThread({
        system: 's',
        cwd: 'c',
        mcpOff: ['node_repl', 'node_repl', 'a.b', 'bad name', 'x'.repeat(65)],
    });
    expect(Object.keys(t.config).filter(k => k.startsWith('mcp_servers'))).toEqual([
        'mcp_servers.node_repl.enabled',
    ]);
    expect(t).toMatchObject({ ephemeral: false, sandbox: 'read-only', approvalPolicy: 'never' });
    expect(t).not.toHaveProperty('model');
    const picked = [codex.id, memberKey(codex.id, 'sol'), memberKey(codex.id, 'luna'), claude.id];
    const ms = resolvePickedMembers([codex, claude], 'en', picked, { [codex.id]: codexModels });
    expect(ms.map(m => [m.id, m.name, m.model])).toEqual([
        [codex.id, 'Astra', 'gpt-6.2-astra'],
        [codex.id + '/sol', 'Sol', 'gpt-6.2-sol'],
        [codex.id + '/luna', 'Luna', 'gpt-6-luna'],
        [claude.id, 'Fable', 'fable'],
    ]);
    // 12/11: Codex's real default is gpt-6.2-sol, so an island with no model of its own is Sol and Astra is family.
    const real = { [codex.id]: codexModels.map(m => ({ ...m, default: m.model === 'gpt-6.2-sol' })) };
    expect(
        resolvePickedMembers([codex], 'en', [codex.id, memberKey(codex.id, 'astra')], real).map(m => [
            m.name,
            m.model,
        ]),
    ).toEqual([
        ['Sol', 'gpt-6.2-sol'],
        ['Astra', 'gpt-6.2-astra'],
    ]);
});

test('a Codex member: persona as base instructions, tools, memory and MCP servers off for the thread, resumed by id, approvals declined', async () => {
    const { root, chat, codex, snap } = chatSetup(folder(), true),
        astra = memberKey(codex.id, 'astra'),
        id = createWithMembers(chat, 'Codex', astra);
    // Astra's own model is the default here; with the real default (gpt-6.2-sol) the island is Sol (next test).
    Object.assign(snap, {
        models: {
            [codex.id]: codexModels.map(m => ({ ...m, default: m.model === 'gpt-6.2-astra', efforts: [] })),
        },
    });
    chat.send(id, '@Astra hello');
    await chat.round;
    const g = chat.group(id);
    let sent = calls(root);
    expect(sent).toHaveLength(1);
    const [first] = sent;
    expect(first).toMatchObject({ provider: 'codex', args: expect.arrayContaining(['app-server']) });
    expect(first.start.method).toBe('thread/start');
    expect(first.start.params).toMatchObject({
        sandbox: 'read-only',
        approvalPolicy: 'never',
        model: 'gpt-6.2-astra',
        ephemeral: false,
        config: { ...codexChatConfig, 'mcp_servers.fake_tools.enabled': false },
    });
    expect(first.start.params.baseInstructions).toMatch(/^You are Astra, /);
    expect(first.start.params.baseInstructions).toContain(defaultPersonas.astra);
    expect(first.start.params.baseInstructions.endsWith(codexChatNote)).toBe(true);
    expect(fs.realpathSync(first.start.params.cwd)).toBe(fs.realpathSync(chatFolder(root)));
    expect(fs.realpathSync(first.cwd)).toBe(fs.realpathSync(chatFolder(root)));
    expect(path.basename(first.codexHome)).toBe('fake-codex');
    for (const k of [
        'features.shell_tool',
        'features.unified_exec',
        'features.multi_agent',
        'features.memories',
        'features.hooks',
        'features.apps',
        'features.plugins',
        'memories.use_memories',
    ])
        expect(codexChatConfig[k as keyof typeof codexChatConfig]).toBe(false);
    expect(codexChatConfig).toMatchObject({ web_search: 'disabled', project_doc_max_bytes: 0 });
    expect(codexChatConfig).not.toHaveProperty('mcp_servers');
    for (const secret of [
        'WORK-MEMORY-7f3',
        'WORK-TITLE-4b1',
        'JOURNAL-NOTE-9c1',
        'CLI-MEMORY-2e8',
        'secret-project',
    ])
        expect(JSON.stringify(first)).not.toContain(secret);
    expect(g.messages.at(-1)).toMatchObject({
        kind: 'member',
        island: astra,
        character: 'astra',
        text: 'Astra 收到：@Astra hello',
        usage: { input: 800, cacheRead: 100, cacheWrite: 0, output: 30 },
    });
    // The next reply resumes the same thread with the same settings.
    chat.send(id, '@Astra again');
    await chat.round;
    sent = calls(root);
    expect(sent[1].start).toMatchObject({
        method: 'thread/resume',
        params: {
            threadId: g.sessions[astra].session,
            config: first.start.params.config,
            baseInstructions: first.start.params.baseInstructions,
        },
    });
    // Codex asks to run something anyway: declined, and the reply still comes.
    chat.send(id, '@Astra [[fake:tool]]');
    await chat.round;
    expect(calls(root)[2].approval).toEqual({ decision: 'decline' });
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: astra });
    // A lost thread starts again once; a used-up quota puts Astra to sleep.
    g.sessions[astra].session = 'gone';
    chat.send(id, '@Astra still there?');
    await chat.round;
    sent = calls(root);
    expect(sent.slice(3).map(c => c.start.method)).toEqual(['thread/start']);
    expect(g.sessions[astra].session).not.toBe('gone');
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: astra });
    chat.send(id, '@Astra [[fake:limit]]');
    await chat.round;
    expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'asleep', island: astra });
    // A family member from the same island runs on her own model.
    chat.config({ groupMembers: { [id]: [astra, memberKey(codex.id, 'luna')] } });
    chat.send(id, '@Luna hi');
    await chat.round;
    expect(calls(root).at(-1).start.params).toMatchObject({ model: 'gpt-6-luna' });
    expect(g.messages.at(-1)).toMatchObject({ island: codex.id + '/luna', character: 'luna' });
});

// 12/11: the Claude island's figure follows its model. Its old line keeps the name it was said with, and its session
// starts over as the new figure.
test('an island-only key follows figure changes, keeping old names and starting a new session', async () => {
    const { root, chat, claude, snap } = chatSetup(),
        id = createWithMembers(chat, 'Change', claude.id);
    chat.send(id, '@Fable hello');
    await chat.round;
    const g = chat.group(id);
    expect(g.sessions[claude.id]).toMatchObject({ character: 'fable', model: 'fable' });
    chat.send(id, '@Fable again');
    await chat.round;
    expect(calls(root)[1].args).toContain('--resume');
    snap.settings = {
        ...snap.settings,
        islands: snap.settings.islands.map(i => (i.id === claude.id ? { ...i, model: 'sonnet' } : i)),
    };
    chat.send(id, '@Sonnet hi');
    await chat.round;
    const third = calls(root)[2];
    expect(third.args).not.toContain('--resume');
    expect(third.args).toEqual(expect.arrayContaining(['--model', 'sonnet']));
    expect(third.text).toContain('[Fable] Fable 收到：@Fable hello');
    expect(third.text).not.toContain('(you)');
    expect(third.text).not.toContain('[Sonnet] Fable');
    expect(g.messages.at(-1)).toMatchObject({ kind: 'member', island: claude.id, character: 'sonnet' });
    expect(g.sessions[claude.id]).toMatchObject({ character: 'sonnet', model: 'sonnet', turns: 1 });
    // A saved session from before 12/11 (no figure recorded) also starts over once.
    g.sessions[claude.id] = { session: 'old', turns: 3, chars: 10, seen: 0 };
    chat.send(id, '@Sonnet and now?');
    await chat.round;
    expect(calls(root)[3].args).not.toContain('--resume');
});

// 12/11: ACP islands chat too. Antigravity (and any ACP agent): the persona opens the session's first message, an empty
// folder of its own, no MCP servers; resumed by id. DeepSeek: the chat patch (persona as system prompt, tools off).
const agyModels = [
    { model: 'gemini-4-neon', name: 'Neon', default: true, efforts: [] },
    { model: 'gemini-4-carbon', name: 'Carbon', default: false, efforts: [] },
];
test('an Antigravity island chats as its character: persona first, its own empty folder, no MCP, resumed, family by model', async () => {
    const { root, chat, agy, snap } = chatSetup(folder(), false, true),
        neon = memberKey(agy.id, 'neon'),
        id = createWithMembers(chat, 'Gems', neon);
    Object.assign(snap, { models: { [agy.id]: agyModels } });
    chat.send(id, '@Neon hello');
    await chat.round;
    const g = chat.group(id),
        [first] = calls(root);
    expect(first).toMatchObject({
        provider: 'acp',
        dsh: false,
        start: 'session/new',
        level: 'low',
        cwd: fs.realpathSync.native(acpChatFolder(root, agy.id)),
    });
    expect(first.args).toEqual(['--scenario', 'chat', 'acp']);
    expect(first.patch).toBeUndefined();
    expect(first.model).toBeUndefined();
    expect(first.text.startsWith('# Who you are in this chat\nYou are Neon, ')).toBe(true);
    expect(first.text).toContain(acpChatNote);
    expect(first.text).toContain('[User] @Neon hello');
    expect(first.text).not.toContain('WORK-MEMORY-7f3');
    expect(g.messages.at(-1)).toMatchObject({
        kind: 'member',
        island: neon,
        character: 'neon',
        text: 'Neon 收到：@Neon hello',
        usage: { input: 900, cacheRead: 100, cacheWrite: 0, output: 30 },
    });
    expect(g.sessions[neon]).toMatchObject({
        session: first.sessionId,
        character: 'neon',
        model: 'gemini-4-neon',
        turns: 1,
    });
    chat.send(id, '@Neon again');
    await chat.round;
    const second = calls(root)[1];
    expect(second).toMatchObject({ start: 'session/resume', sessionId: first.sessionId });
    expect(second.text).not.toContain('# Who you are');
    expect(second.text).toContain('[User] @Neon again');
    // Family: Carbon runs on her own model, in her own session.
    chat.config({ groupMembers: { [id]: [neon, memberKey(agy.id, 'carbon')] } });
    chat.send(id, '@Carbon hi');
    await chat.round;
    const third = calls(root)[2];
    expect(third).toMatchObject({ start: 'session/new', model: 'gemini-4-carbon' });
    expect(third.text).toContain('You are Carbon, ');
    expect(g.messages.at(-1)).toMatchObject({
        kind: 'member',
        island: agy.id + '/carbon',
        character: 'carbon',
    });
    // A lost session starts again once, with the persona.
    g.sessions[neon] = { ...g.sessions[neon], session: 'gone' };
    chat.send(id, '@Neon still there?');
    await chat.round;
    expect(calls(root)[3]).toMatchObject({ start: 'session/new' });
    expect(calls(root)[3].text).toContain('You are Neon, ');
});
test('a DeepSeek island chats through the chat patch: persona as system prompt, tools off, account model, estimated tokens', async () => {
    const { root, chat, snap } = chatSetup();
    const dsh: Island = {
        ...snap.settings.islands[0],
        id: uuid(),
        name: 'DeepSeek Harness',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
        model: '',
        character: '',
    };
    snap.settings = { ...snap.settings, islands: [...snap.settings.islands, dsh] };
    const deepseek = memberKey(dsh.id, 'deepseek'),
        id = createWithMembers(chat, 'Deep', deepseek);
    chat.send(id, '@DeepSeek hi');
    await chat.round;
    const [c] = calls(root),
        file = dshPatchFile(root, deepseek);
    expect(c).toMatchObject({
        dsh: true,
        start: 'session/new',
        model: '["deepseek-account","deepseek-flash"]',
    });
    expect(c.args).toEqual(['--scenario', 'chat', '--profile', 'acp', '--patch', file]);
    expect(c.patch[0]).toMatchObject({
        id: 'system-prompt',
        config: { includeHarnessIdentity: false, includeRuntimeContext: false },
    });
    expect(c.patch[0].config.personaPrefix).toContain('You are DeepSeek, ');
    expect(c.patch[0].config.personaPrefix).toContain(defaultPersonas.deepseek);
    expect(c.patch.slice(1)).toEqual(dshChatTools.map(id => ({ id, disabled: true })));
    expect(c.text).not.toContain('# Who you are');
    expect(c.text).toContain('[User] @DeepSeek hi');
    const g = chat.group(id);
    expect(g.messages.at(-1)).toMatchObject({
        kind: 'member',
        island: deepseek,
        character: 'deepseek',
        text: 'DeepSeek 收到：@DeepSeek hi',
        usage: { input: 2400, output: 0, estimated: true },
    });
    // The estimate survives a reload of the chat file.
    expect(readGroups(root).groups[0].messages.at(-1)).toMatchObject({
        usage: { input: 2400, estimated: true },
    });
});
test('an ACP member that starts a tool or asks to run one is stopped: declined, cancelled, reported as failed', async () => {
    const { root, chat, agy, snap } = chatSetup(folder(), false, true),
        neon = memberKey(agy.id, 'neon'),
        id = createWithMembers(chat, 'Tools', neon);
    Object.assign(snap, { models: { [agy.id]: agyModels } });
    chat.send(id, '@Neon [[fake:tool]]');
    await chat.round;
    const g = chat.group(id);
    expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'failed', island: neon });
    expect((g.messages.at(-1) as any).detail).toMatch(/^tool: dir/);
    await until(() => calls(root).length === 1);
    expect(calls(root)[0].cancelled).toBe(true);
    // A fresh session would still see the line above, so the permission case gets its own group.
    const id2 = createWithMembers(chat, 'Ask', neon),
        g2 = chat.group(id2);
    chat.send(id2, '@Neon [[fake:perm]]');
    await chat.round;
    expect(g2.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'failed', island: neon });
    await until(() => calls(root).length === 2);
    expect(calls(root)[1]).toMatchObject({
        permission: { outcome: { outcome: 'selected', optionId: 'no' } },
        cancelled: true,
    });
    expect([...g.messages, ...g2.messages].filter(m => m.kind === 'member')).toEqual([]);
    const id3 = createWithMembers(chat, 'Limit', neon),
        g3 = chat.group(id3);
    chat.send(id3, '@Neon [[fake:limit]]');
    await chat.round;
    expect(g3.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'asleep', island: neon });
});

test('confirmed attachments are scoped to the current speakers, not replayed through history or pins', async () => {
    const { chat, root, claude, opus, snap } = chatSetup();
    const id = createWithMembers(chat, 'Garden', memberKey(claude.id, 'fable'), memberKey(opus.id, 'opus'));
    chat.seen();
    const g = chat.group(id),
        list = groupMembers(snap.settings.islands, 'en', g, chat.data);
    const rows = replyPlan({ ...snap, models: {} }, g, '@Opus', list, 75).recipients;
    const image = { name: 'tile.png', mime: 'image/png', data: islandPng(16).toString('base64') } as const;
    const files = {
        files: [{ name: 'idea.md', text: '@Fable private-attachment' }],
        images: [image],
        confirm: audience(rows, true),
    };
    expect(() => chat.send(id, '@Fable', files)).toThrow();
    expect(() => chat.send(id, '@Opus', { ...files, confirm: '' })).toThrow();
    expect(g.messages).toHaveLength(0);
    chat.send(id, '@Opus', files);
    await chat.round;
    expect(calls(root)).toHaveLength(1);
    expect(calls(root)[0].text).toContain('private-attachment');
    expect(chat.images(id, g.messages[0].id)).toEqual([image]);
    expect(JSON.stringify(readGroups(root))).not.toContain(image.data);
    expect(readGroups(root).groups[0].messages[0]).toMatchObject({
        images: ['tile.png'],
        files: ['idea.md'],
    });
    chat.pin(id, g.messages[0].id, true);
    chat.send(id, '@Fable next');
    await chat.round;
    expect(calls(root)[1].text).not.toContain('private-attachment');
    chat.remove(id);
    expect(() => chat.images(id, g.messages[0].id)).toThrow();
});
test('mention fanout obeys the worker ceiling; stop cancels active and queued seats', async () => {
    const { chat, claude, opus, snap, root } = chatSetup();
    const id = createWithMembers(chat, 'Garden', memberKey(claude.id, 'fable'), memberKey(opus.id, 'opus'));
    snap.settings.collab!.maxWorkers = 1;
    chat.send(id, '@Opus @Fable hello');
    expect(chat.view().speakers?.[id]).toHaveLength(1);
    await chat.round;
    expect(calls(root)).toHaveLength(2);
    expect(calls(root)[1].text).not.toContain('收到');
    snap.settings.collab!.maxWorkers = 2;
    chat.send(id, '@Opus @Fable next');
    expect(chat.view().speakers?.[id]).toHaveLength(2);
    chat.stop(id);
    await chat.round;
    expect(chat.busy(id)).toBe(false);
    expect(chat.group(id).messages.at(-1)?.kind).toBe('user');
});
