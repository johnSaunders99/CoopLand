import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { GroupChat, chatFolder, groupChatFile, readGroups } from '../../src/main/group-chat';
import { islandPng } from '../../src/main/island-png';
import { defaults } from '../../src/main/store';
import { TeaRoom } from '../../src/main/tea';
import { audience, type ChatImage } from '../../src/shared/attachments';
import { collabDefaults } from '../../src/shared/collab';
import {
    cleanGroups,
    groupMembers,
    memberLimit,
    memberStatus,
    mentions,
    messageCap,
    replyPlan,
    shortHistory,
    textAudience,
    textMax,
    turnPrompt,
} from '../../src/shared/group-chat';
import { normalizeQuota, type Quota } from '../../src/shared/quota';
import { teaChoices } from '../../src/shared/tea';
import type { Island, Snapshot } from '../../src/shared/types';

// Drive the real JSONL readers in a chosen order. No timers to guess which seat will win.
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn,
}));

type Frame = Record<string, any>;
function channel(args: string[], cwd: string) {
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
    });
    const calls: Frame[] = [];
    child.stdin.on('data', chunk => calls.push(JSON.parse(String(chunk))));
    const send = (...frames: Frame[]) =>
        child.stdout.write(frames.map(m => JSON.stringify(m) + '\n').join(''));
    const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    // Flush chained promise continuations (including the transport and scheduler).
    const flush = () => new Promise<void>(resolve => setImmediate(resolve));
    const rpc = async (method: string, result: Frame) => {
        const last = calls.at(-1)!;
        expect(last.method).toBe(method);
        send({ id: last.id, result });
        await flush();
        return last.params;
    };
    const answer = async (text: string, success = true) => {
        send({
            type: 'result',
            subtype: success ? 'success' : 'error',
            result: text,
            session_id: 'session-' + text,
            usage: { input_tokens: 12, output_tokens: 4 },
        });
        await flush();
    };
    return {
        child,
        args,
        cwd,
        calls,
        send,
        flag,
        rpc,
        // Successful setters must settle before the next request can be sent.
        async changeOption(result: Frame) {
            const count = calls.length;
            const params = await rpc('session/set_config_option', result);
            await vi.waitFor(() => expect(calls.length).toBeGreaterThan(count));
            return params;
        },
        answer,
        flush,
        prompt: () => calls[0].message.content[0].text as string,
        model: () => flag('--model'),
    };
}
type Wire = ReturnType<typeof channel>;
const open: { close(): void }[] = [];
afterEach(() => {
    for (const room of open.splice(0)) room.close();
    spawn.mockReset();
    vi.unstubAllEnvs();
});

const keys = ['a/fable', 'a/haiku', 'b/opus', 'b/sonnet'];
const rows = (...names: string[]) =>
    names.map((model, i) => ({
        model,
        default: !i,
        efforts: ['high', 'low', 'minimal'],
        images: true,
    }));
function setup(maxWorkers = 2, members = keys) {
    const root = tempDir(path.resolve('.cache/test/group-parallel-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const settings = defaults('en');
    const [codex, claude] = settings.islands;
    const a: Island = { ...claude, id: 'a', name: 'Bay', character: 'fable', model: 'fable' };
    const b: Island = { ...claude, id: 'b', name: 'Grove', character: 'opus', model: 'opus' };
    settings.islands = [a, b];
    settings.collab = { ...collabDefaults, maxWorkers };
    const quota: Record<string, Quota> = {};
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        waits: {},
        minuteMs: 60000,
        inbox: [],
        quota,
        quotaHolds: [],
        models: { a: rows('fable', 'haiku'), b: rows('opus', 'sonnet') },
    };
    const wires: Wire[] = [];
    spawn.mockImplementation((_exe, args, options) => {
        const w = channel(args, options.cwd);
        wires.push(w);
        return w.child;
    });
    const onQuota = vi.fn();
    const chat = new GroupChat(root, { snapshot: () => s, quota: onQuota });
    open.push(chat);
    const id = chat.create({ title: 'Pier', members });
    const g = chat.group(id);
    const list = () => groupMembers(settings.islands, 'en', g, chat.data, s.models);
    const plan = (text: string) => replyPlan(s, g, text, list(), chat.data.sleepyPct);
    const files = (text: string, images: ChatImage[] = []) => ({
        images,
        files: [{ name: 'memo.txt', text: 'only-for-this-turn @Sonnet' }],
        confirm: audience(plan(text).recipients, !!images.length),
    });
    const round = () => chat.view().rounds![id];
    const transcript = () => g.messages.map(m => (m.kind === 'notice' ? m.notice : m.text));
    return { root, s, a, b, codex, quota, onQuota, chat, id, g, list, plan, files, round, transcript, wires };
}
const image = (): ChatImage => ({
    name: 'tile.png',
    mime: 'image/png',
    data: islandPng(16).toString('base64'),
});
const modelCalls = (wires: Wire[]) => wires.map(w => w.model());

test('reserve unique slots in @ order, publish fast replies immediately and resume from the shared boundary', async () => {
    const { chat, id, root, g, wires, round, transcript } = setup();
    const text = '@Haiku @Fable @OPUS @sonnet @haiku';
    chat.send(id, text);
    expect(modelCalls(wires)).toEqual(['haiku', 'fable']);
    expect(round().pending.map(p => [p.member, p.seq])).toEqual([
        ['a/haiku', 1],
        ['a/fable', 2],
        ['b/opus', 3],
        ['b/sonnet', 4],
    ]);
    expect(chat.view().speakers![id]).toEqual(['a/haiku', 'a/fable']);
    expect(() => chat.send(id, 'second')).toThrow();
    expect(() => chat.chatter(id)).toThrow();
    await wires[1].answer('fast');
    expect(transcript()).toEqual([text, 'fast']);
    expect(readGroups(root).groups[0].messages).toEqual(g.messages);
    expect(JSON.parse(fs.readFileSync(groupChatFile(root), 'utf8'))).not.toHaveProperty('rounds');
    expect(chat.view().speakers![id]).toEqual(['a/haiku', 'b/opus']);
    chat.pin(id, g.messages[1].id, true);
    chat.config({ personas: { sonnet: 'next-only' } });
    await wires[2].answer('middle');
    expect(modelCalls(wires)).toEqual(['haiku', 'fable', 'opus', 'sonnet']);
    expect(wires[3].prompt()).not.toMatch(/fast|middle|pinned/);
    expect(wires[3].flag('--system-prompt')).not.toContain('next-only');
    await wires[3].answer('fourth');
    await wires[0].answer('slow');
    expect(await chat.round).toBe(true);
    expect(transcript()).toEqual([text, 'slow', 'fast', 'middle', 'fourth']);
    expect(g.messages.map(m => m.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(g.pins).toEqual([g.messages[2].id]);
    expect(Object.values(g.sessions).map(s => s.seen)).toEqual([0, 0, 0, 0]);
    expect(readGroups(root).groups[0]).toEqual(g);
    expect(round()).toBeUndefined();
    chat.send(id, '@Sonnet again');
    expect(wires[4].flag('--resume')).toBe('session-fourth');
    expect(wires[4].prompt()).toMatch(/slow[\s\S]*fast[\s\S]*middle/);
    expect(wires[4].prompt()).not.toContain('fourth');
    expect(wires[4].flag('--system-prompt')).toContain('next-only');
    await wires[4].answer('done');
    expect(g.sessions['b/sonnet'].turns).toBe(2);
});

test('one pool for open groups; individually stop waiting and active seats, never a later round', async () => {
    const { chat, id, g, round, wires, transcript } = setup(1);
    const other = chat.create({ title: 'Garden', members: ['b/opus'] });
    const text = '@Fable @Opus @Haiku';
    chat.send(id, text);
    const token = round().id,
        first = chat.round;
    chat.send(other, 'another topic');
    const second = chat.round;
    expect(chat.view().typing[other]).toBeUndefined();
    expect(chat.busy(other)).toBe(true);
    expect(wires).toHaveLength(1);
    const stop = (member: string | null) => chat.stop({ id, round: token, member });
    expect(() => chat.stop({ id, member: 'a/fable' })).toThrow();
    expect(() => chat.stop({ id, round: token, member: 'a/fable', all: true })).toThrow();
    stop('b/opus');
    stop('b/opus');
    expect(modelCalls(wires)).toEqual(['fable']);
    stop('a/fable');
    expect(wires[0].child.stdin.writableEnded).toBe(true);
    expect(modelCalls(wires)).toEqual(['fable', 'haiku']);
    await wires[0].answer('late');
    await wires[1].answer('kept');
    expect(await first).toBe(false);
    expect(transcript()).toEqual([text, 'stopped', 'stopped', 'kept']);
    expect(Object.keys(g.sessions)).toEqual(['a/haiku']);
    expect(chat.view().typing[other]).toBe('b/opus');
    chat.send(id, '@Fable again');
    stop(null);
    stop('a/fable');
    expect(chat.busy(id)).toBe(true);
    await wires[2].answer('elsewhere');
    expect(await second).toBe(true);
    expect(wires[3].prompt()).not.toContain('elsewhere');
    expect(wires[3].prompt()).not.toContain('stopped');
    await wires[3].answer('back');
    expect(await chat.round).toBe(true);
    expect(transcript().at(-1)).toBe('back');
});

test('failure frees one slot and group stop keeps finished replies but never commits a late result', async () => {
    const { chat, id, round, transcript, wires, root, g } = setup();
    const text = '@Opus @Sonnet @Fable @Haiku';
    chat.send(id, text);
    await wires[1].answer('not available', false);
    await wires[0].answer('visible');
    expect(chat.view().speakers![id]).toEqual(['a/fable', 'a/haiku']);
    chat.stop({ id, round: round().id, member: null });
    expect(await chat.round).toBe(false);
    await wires[2].answer('late');
    expect(transcript()).toEqual([text, 'visible', 'failed']);
    expect(g.sessions['b/opus']).toMatchObject({ session: 'session-visible' });
    expect(g.sessions['b/sonnet']).toBeUndefined();
    expect(readGroups(root).groups[0]).toEqual(g);
    expect(chat.view().rounds).toEqual({});
});

test('remove and shutdown release waiters without starting more calls or restoring a pending job', async () => {
    const { chat, id, wires, root } = setup(1);
    chat.send(id, '@Fable @Opus');
    const first = chat.round;
    chat.remove(id);
    expect(await first).toBe(false);
    await wires[0].answer('ignored');
    const left = chat.create({ title: 'Left', members: keys });
    const right = chat.create({ title: 'Right', members: keys });
    chat.send(left, '@Haiku @Fable');
    const second = chat.round;
    chat.send(right, '@Opus');
    chat.close();
    expect(await second).toBe(false);
    expect(await chat.round).toBe(false);
    expect(modelCalls(wires)).toEqual(['fable', 'haiku']);
    expect(() => chat.send(left, 'after close')).toThrow();
    const saved = readGroups(root);
    expect(saved.groups.map(x => x.id)).toEqual([left, right]);
    expect(saved.groups.map(x => x.messages.length)).toEqual([1, 1]);
    expect(chat.view().typing).toEqual({});
});

test('out-of-order completion at the history cap expires old messages and their pins, not pending slots', async () => {
    const { chat, id, g, wires, root } = setup();
    for (let seq = 0; seq < messageCap; seq++)
        g.messages.push({ kind: 'user', id: 'old-' + seq, seq, at: seq, text: 'old' });
    g.seq = messageCap;
    g.pins = ['old-0', 'old-1', 'old-2', 'old-3'];
    chat.send(id, '@Haiku @Sonnet');
    await wires[1].answer('second');
    await wires[0].answer('first');
    const saved = readGroups(root).groups[0];
    expect(saved.messages).toHaveLength(messageCap);
    expect(saved.pins).toEqual(['old-3']);
    expect(saved.messages.slice(-3).map(m => m.seq)).toEqual([messageCap, messageCap + 1, messageCap + 2]);
});

function usage(island: string, pct: number, id = 'seven_day'): Quota {
    return {
        island,
        provider: 'claude',
        windows: [{ id, label: id, usedPct: pct, resetsAt: null }],
        allowed: pct < 100,
        observedAt: 1,
        source: 'claude-usage',
    };
}

test('sleepy and held seats have zero-cost local lines in position; pending quota changes never reroute', async () => {
    const { chat, id, quota, s, wires, plan, transcript, g } = setup(1);
    quota.a = usage('a', 75.8);
    s.quotaHolds = ['b'];
    expect(plan('@Opus @Haiku @Fable')).toMatchObject({ rows: [], issue: { kind: 'asleep' } });
    chat.send(id, '@Opus');
    await chat.round;
    expect(wires).toHaveLength(0);
    const text = '@Haiku @Fable';
    expect(plan(text).rows.map(r => r.key)).toEqual(['a/haiku', 'a/fable']);
    expect(plan('no mention').none).toBe('allSleepy');
    chat.send(id, text);
    s.quotaHolds = ['a'];
    await wires[0].answer('only');
    expect(modelCalls(wires)).toEqual(['haiku']);
    expect(transcript()).toEqual(['asleep', text, 'yawn', 'only', 'yawn', 'asleep']);
    expect(g.messages[2]).toMatchObject({ island: 'a/haiku', pct: 75 });
    expect(g.messages.filter(m => 'usage' in m)).toHaveLength(1);
    expect(plan('@Fable').rows).toEqual([]);
    expect(plan('no mention').rows.map(r => r.key)).toEqual(['b/opus']);
});

test('a provider quota rejection cancels only waiting calls in that bucket, not a different island', async () => {
    const { chat, id, onQuota, wires, transcript } = setup(1);
    const text = '@Haiku @Fable @Sonnet';
    chat.send(id, text);
    wires[0].send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } });
    await wires[0].answer('rejected', false);
    expect(onQuota).toHaveBeenCalledWith('a', { status: 'rejected' });
    expect(modelCalls(wires)).toEqual(['haiku', 'sonnet']);
    await wires[1].answer('fine');
    expect(transcript()).toEqual([text, 'asleep', 'asleep', 'fine']);
    chat.send(id, '@Fable');
    await wires[2].answer('new round');
    expect(await chat.round).toBe(true);
});

test('a live family-only quota rejection does not cancel another confirmed family on the same island', async () => {
    const { chat, id, quota, onQuota, wires, transcript } = setup(1);
    onQuota.mockImplementation((island: string, event) => {
        quota[island] = normalizeQuota(island, 'claude-event', event);
        quota[island].awaitingRead = true;
    });
    const text = '@Opus @Sonnet';
    chat.send(id, text);
    wires[0].send({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', unifiedWindows: { seven_day_opus: { utilization: 1 } } },
    });
    await wires[0].answer('rejected', false);
    expect(modelCalls(wires)).toEqual(['opus', 'sonnet']);
    await wires[1].answer('available');
    expect(transcript()).toEqual([text, 'asleep', 'available']);
    expect(await chat.round).toBe(false);
});

test('quota follows the selected model, including unresolved family restrictions and island-wide holds', () => {
    const { a } = setup();
    const agy: Island = { ...a, provider: 'acp', preset: 'antigravity' };
    const q: Quota = {
        ...usage('a', 28, 'gemini-week'),
        provider: 'acp',
        source: 'agy-usage',
        allowed: null,
        limitedGroups: ['3p'],
    };
    expect(memberStatus(agy, q, 75, 'gemini-4-neon', true)).toEqual({
        pct: 28,
        asleep: false,
        sleepy: false,
    });
    expect(memberStatus(agy, q, 75, 'claude-sonnet').asleep).toBe(true);
    q.limitedGroups = ['*'];
    expect(memberStatus(agy, q, 75, 'gemini-4-neon').asleep).toBe(true);
    q.limitedGroups = [];
    q.unconfirmed = usage('a', 100, 'gemini-day').windows;
    expect(memberStatus(agy, q, 75, 'gemini-4-neon').asleep).toBe(true);
    expect(memberStatus(agy, q, 75, 'claude-sonnet', true).asleep).toBe(false);
    const weekly = usage('a', 100, 'seven_day_opus');
    weekly.awaitingRead = true;
    expect(memberStatus(a, weekly, 75, 'opus').asleep).toBe(true);
    expect(memberStatus(a, weekly, 75, 'sonnet', true)).toEqual({ pct: 0, asleep: false, sleepy: false });
    expect(memberStatus(a, weekly, 75, 'unknown').asleep).toBe(true);
    weekly.rejectedReset = 1;
    expect(memberStatus(a, weekly, 75, 'sonnet').asleep).toBe(true);
    expect(memberStatus(a, { ...usage('a', 10), awaitingRead: true }, 75).asleep).toBe(true);
    expect(memberStatus(a, { ...usage('a', 10), unconfirmed: usage('a', 100).windows }, 75).asleep).toBe(
        true,
    );
});

test('confirmation binds ordered named seats and capabilities; attachments are not mentions or later context', async () => {
    const { chat, id, g, root, files, wires, s } = setup();
    s.models.a[1].images = false;
    const text = '@Haiku @Opus',
        bundle = files(text, [image()]);
    expect(() => chat.send(id, text, bundle)).toThrow();
    chat.seen();
    expect(() => chat.send(id, '@Opus @Haiku', bundle)).toThrow();
    expect(() => chat.send(id, '@Haiku @Sonnet', bundle)).toThrow();
    s.models.a[1].images = true;
    expect(() => chat.send(id, text, bundle)).toThrow();
    s.models.a[1].images = false;
    expect(g.messages).toHaveLength(0);
    expect(wires).toHaveLength(0);
    chat.config({ replyOptions: { id, shortContext: true, lowCost: true } });
    const receipt = chat.send(id, text, bundle);
    expect(modelCalls(wires)).toEqual(['haiku', 'opus']);
    expect(wires[0].prompt()).toContain('Images not supplied');
    expect(wires[0].calls[0].message.content).toHaveLength(1);
    expect(wires[1].calls[0].message.content[1]).toMatchObject({
        type: 'image',
        source: { data: bundle.images[0].data },
    });
    for (const w of wires) {
        expect(w.prompt()).toContain('only-for-this-turn @Sonnet');
        expect(w.prompt()).toContain('one brief sentence');
    }
    await wires[1].answer('picture');
    await wires[0].answer('text');
    expect(await receipt).toBe(true);
    expect(chat.images(id, g.messages[0].id)).toEqual(bundle.images);
    const saved = fs.readFileSync(groupChatFile(root), 'utf8');
    expect(saved).not.toContain(bundle.images[0].data);
    expect(saved).not.toContain('only-for-this-turn');
    chat.send(id, '@Fable next');
    expect(wires[2].prompt()).not.toMatch(/only-for-this-turn|memo.txt|tile.png/);
    expect(wires[2].calls[0].message.content).toHaveLength(1);
    await wires[2].answer('later');
});

test.each(['key', 'model', 'provider', 'account', 'images', 'quota'] as const)(
    'queued files stay on their confirmed route: change %s',
    async change => {
        const { chat, id, g, files, wires, b, s, quota, transcript } = setup(1);
        chat.seen();
        const text = '@Fable @Opus @Haiku';
        const bundle = files(text, [image()]);
        const receipt = chat.send(id, text, bundle);
        if (change === 'key') chat.config({ groupMembers: { [id]: ['a/fable', 'b/sonnet', 'a/haiku'] } });
        if (change === 'model') s.models.b[0].model = 'claude-opus-new';
        if (change === 'provider') b.args = ['other'];
        if (change === 'account') b.home = 'other';
        if (change === 'images') s.models.b[0].images = false;
        if (change === 'quota') quota.b = usage('b', 100);
        await wires[0].answer('delivered');
        expect(modelCalls(wires)).toEqual(['fable', 'haiku']);
        await wires[1].answer('also delivered');
        expect(await receipt).toBe(false);
        expect(transcript()).toEqual([
            text,
            'delivered',
            change === 'quota' ? 'asleep' : 'changed',
            'also delivered',
        ]);
        expect(g.messages[2]).toMatchObject({ island: 'b/opus' });
        expect(wires[1].prompt()).not.toContain('delivered');
    },
);

test('stop or transport failure with files reports partial delivery and never retries or stores a provider echo', async () => {
    const { chat, id, g, files, wires, round, root } = setup();
    chat.seen();
    chat.send(id, '@Haiku');
    await wires[0].answer('earlier');
    const text = '@Haiku @Fable';
    const receipt = chat.send(id, text, files(text));
    expect(wires[1].flag('--resume')).toBe('session-earlier');
    chat.stop({ id, round: round().id, member: 'a/fable' });
    await wires[1].answer('echo only-for-this-turn', false);
    expect(await receipt).toBe(false);
    expect(wires).toHaveLength(3);
    expect(g.messages.at(-2)).toMatchObject({ kind: 'notice', notice: 'failed' });
    expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'stopped' });
    expect(fs.readFileSync(groupChatFile(root), 'utf8')).not.toContain('only-for-this-turn');
});

test('short history is separate from the whole new question, excludes extra layers and has a character ceiling', () => {
    const { g, list } = setup();
    const me = list()[0];
    const add = (text: string) => {
        const seq = g.seq++;
        g.messages.push({ id: 'm' + seq, kind: 'user', seq, at: seq, text });
    };
    const build = (chatter = false) =>
        turnPrompt({
            g,
            me,
            fresh: true,
            nameOf: () => me.name,
            world: [{ at: 7, text: 'world-only' }],
            chatter,
        });
    add('pin-only');
    g.pins = ['m0'];
    for (let i = 1; i <= 9; i++) add('history-' + i);
    const question = 'x'.repeat(textMax - 4) + 'tail';
    add(question);
    expect(build().text).toContain(question);
    g.shortContext = true;
    const short = build();
    expect(short.text).not.toMatch(/history-3|world-only|pin-only|pinned|brief sentence/);
    expect(short.text).toContain('history-4');
    expect(short.text).toContain('history-9');
    expect(short.text).toContain(question);
    expect(short.worldAt).toBe(0);
    expect(build(true).text).not.toContain('tail');
    add('new');
    const prev = build().text.split('## Earlier in this group\n')[1].split('\n## New')[0];
    expect(prev.length).toBeLessThanOrEqual(shortHistory.chars);
    expect(prev).toContain('xxx');
    expect(build().text).toContain('[User] new');
});

test('preferences are explicit, local, snapshot per invitation and reversible; short mode never resumes history', async () => {
    const { chat, id, g, wires, root } = setup(1);
    const other = chat.create({ title: 'Garden', members: keys });
    chat.send(id, '@Fable @Haiku');
    chat.config({ replyOptions: { id, shortContext: true } });
    chat.config({ replyOptions: { id, lowCost: true } });
    await wires[0].answer('original');
    expect(wires[1].args).not.toContain('--no-session-persistence');
    expect(wires[1].prompt()).not.toContain('one brief sentence');
    await wires[1].answer('second');
    expect(readGroups(root).groups[0]).toMatchObject({ shortContext: true, lowCost: true });
    expect(chat.group(other)).not.toHaveProperty('shortContext');
    expect(chat.group(other)).not.toHaveProperty('lowCost');
    chat.send(id, '@Fable short');
    expect(wires[2].flag('--resume')).toBeUndefined();
    expect(wires[2].args).toContain('--no-session-persistence');
    expect(wires[2].prompt()).toContain('one brief sentence');
    expect(wires[2].flag('--effort')).toBe('minimal');
    expect(wires[2].model()).toBe('fable');
    await wires[2].answer('private-session');
    expect(g.sessions['a/fable']).not.toHaveProperty('session');
    chat.config({ replyOptions: { id, shortContext: false, lowCost: false } });
    expect(readGroups(root).groups[0]).not.toHaveProperty('lowCost');
    expect(readGroups(root).groups[0]).not.toHaveProperty('shortContext');
    chat.send(id, '@Fable regular');
    expect(wires[3].flag('--resume')).toBeUndefined();
    expect(wires[3].args).not.toContain('--no-session-persistence');
    await wires[3].answer('normal');
    expect(g.sessions['a/fable'].session).toBe('session-normal');
});

test('cost-only mode can resume, but never guesses effort, changes the model or makes a second attempt', async () => {
    const { chat, id, wires, s, a } = setup();
    a.workerModel = 'haiku';
    a.effort = 'high';
    s.models.a[0].efforts = ['xhigh', 'unlisted'];
    chat.config({ replyOptions: { id, lowCost: true } });
    chat.send(id, '@Fable');
    await wires[0].answer('first');
    chat.send(id, '@Fable next');
    expect(wires[1].flag('--resume')).toBe('session-first');
    expect(wires[1].prompt()).toContain('one brief sentence');
    expect(wires[1].flag('--effort')).toBeUndefined();
    await wires[1].answer('lost session', false);
    expect(modelCalls(wires)).toEqual(['fable', 'fable']);
    expect(await chat.round).toBe(false);
    expect(a).toMatchObject({ effort: 'high', workerModel: 'haiku', model: 'fable' });
});

test('old groups keep their absent vs empty roster, family keys, sessions and opt-in defaults after a save', () => {
    const { chat, id, g, root, list } = setup();
    delete g.members;
    g.sessions.a = { session: 'previous', turns: 2, chars: 41, seen: 0, character: 'fable', model: 'fable' };
    chat.config({ family: { a: ['haiku'] } });
    chat.create({ title: 'Empty' });
    expect(list().map(m => m.id)).toEqual(['a', 'a/haiku', 'b']);
    const disk = readGroups(root);
    const [legacy, empty] = disk.groups;
    expect(legacy).not.toHaveProperty('members');
    expect(legacy.sessions).toEqual(g.sessions);
    expect(empty.members).toEqual([]);
    const malformed = cleanGroups({ ...disk, groups: [{ ...legacy, lowCost: 1, shortContext: 'true' }] });
    expect(malformed.groups[0]).toEqual(legacy);
    for (const bad of [
        { replyOptions: { id } },
        { replyOptions: { id, lowCost: 1 } },
        { replyOptions: { id, shortContext: null } },
        { replyOptions: { id, lowCost: true, model: 'haiku' } },
        { replyOptions: { id: 'unknown', lowCost: true } },
        { replyOptions: { id, shortContext: true }, family: {} },
        { replyOptions: { id, shortContext: true, permission: 'full' } },
    ])
        expect(() => chat.config(bad)).toThrow();
    expect(chat.data).toEqual(disk);
    chat.config({ replyOptions: { id, lowCost: true } });
    expect(readGroups(root).groups).toEqual([{ ...legacy, lowCost: true }, empty]);
});

test('duplicate display names, embedded @ and long stable role IDs identify the intended seat, not its outfit', async () => {
    const { chat, id, g, a, b, list, wires, root, s } = setup();
    a.id = 'a'.repeat(80);
    a.name = b.name = 'Bay @Haiku';
    s.models[a.id] = s.models.a;
    a.residents = [
        { role: 'opus_', character: 'fable', model: 'fable' },
        { role: 'fable_', character: 'haiku', model: 'haiku' },
    ];
    b.residents = [{ role: 'opus', character: 'fable', model: 'opus' }];
    const long = a.id + '/opus_';
    g.members = [long, 'b/opus', a.id + '/fable_'];
    const members = list();
    expect(new Set(members.map(m => m.name)).size).toBe(3);
    const text = '@' + members[1].name + ' @' + members[0].name;
    expect(mentions(text, members)).toEqual(['b/opus', long]);
    chat.send(id, text);
    expect(modelCalls(wires)).toEqual(['opus', 'fable']);
    await wires[1].answer('long');
    await wires[0].answer('short');
    const saved = readGroups(root).groups[0];
    expect(saved.messages.at(-1)).toMatchObject({ island: long, character: 'fable' });
    expect(saved.sessions[long]).toMatchObject({ character: 'fable', model: 'fable' });
    expect(saved.members).toEqual(g.members);
});

test('removed resident and delisted Codex family roles remain mentionable without inviting a substitute', async () => {
    const { chat, id, g, a, codex, s, list, plan, wires, transcript } = setup();
    a.residents = [{ role: 'fable', character: 'fable', model: 'fable' }];
    const c = { ...codex, id: 'c', model: 'gpt-6.2-astra', character: 'astra' };
    s.settings.islands.push(c);
    s.models.c = rows(c.model);
    g.members = ['a/haiku_', 'c/sol', 'a/fable'];
    const unavailable = list().filter(m => m.modelUnavailable);
    expect(unavailable.map(m => m.id)).toEqual(['a/haiku_', 'c/sol']);
    const text = unavailable.map(m => '@' + m.name).join(' ');
    expect(plan(text).rows).toHaveLength(0);
    chat.send(id, text);
    expect(await chat.round).toBe(false);
    expect(transcript()).toEqual(['modelUnavailable', 'modelUnavailable']);
    expect(wires).toHaveLength(0);
});

function menu(route: string, level = 'high', models = ['alpha', 'beta'], levels = ['off', 'low', 'high']) {
    return {
        configOptions: [
            {
                id: 'route',
                category: 'model',
                currentValue: route,
                options: models.map(value => ({ value })),
            },
            {
                id: 'depth',
                category: 'thought_level',
                currentValue: level,
                options: levels.map(value => ({ value })),
            },
        ],
    };
}
async function acpStart(w: Wire, options: Frame) {
    const init = await w.rpc('initialize', {
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: true } },
    });
    expect(init.clientCapabilities).toEqual({
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
    });
    expect((await w.rpc('session/new', { sessionId: 's', ...options })).mcpServers).toEqual([]);
}
async function acpAnswer(w: Wire, text: string) {
    w.send({
        method: 'session/update',
        params: {
            sessionId: 's',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
    });
    await w.rpc('session/prompt', { stopReason: 'end_turn' });
}
function acpGroup() {
    const f = setup(3);
    const { a, s, g } = f;
    Object.assign(a, {
        provider: 'acp',
        preset: 'opencode',
        args: ['acp'],
        model: 'alpha',
        defaultMode: 'turbo',
    });
    a.residents = [
        { role: 'fable', character: 'fable', model: 'alpha' },
        { role: 'haiku_', character: 'haiku', model: 'beta' },
    ];
    s.models.a = rows('alpha', 'beta');
    g.members = ['a/fable', 'a/haiku_', 'b/opus'];
    return f;
}
test('B1: the ACP wire gets Helium then Neon exactly once each, never the Carbon default', async () => {
    const { chat, id, a, g, s, wires, files, plan } = acpGroup();
    const carbon = 'gemini-4-carbon',
        helium = 'gemini-helium',
        neon = 'gemini-4-neon';
    const models = [carbon, helium, neon];
    a.preset = 'antigravity';
    a.model = carbon;
    a.residents = ['carbon', 'gemini', 'neon'].map((role, n) => ({
        role,
        character: role,
        model: models[n],
    }));
    g.members = a.residents.map(r => 'a/' + r.role);
    s.models.a = rows(...models);
    chat.seen();
    chat.config({ replyOptions: { id, shortContext: true, lowCost: true } });
    const text = '@Helium @Neon';
    const bundle = files(text, [image()]);
    expect(() => chat.send(id, '@Missing @Neon', bundle)).toThrow();
    expect(() => chat.send(id, '@Helium', bundle)).toThrow();
    expect(wires).toHaveLength(0);
    const receipt = chat.send(id, text, bundle);
    for (const [n, model] of [helium, neon].entries()) {
        expect(wires).toHaveLength(n + 1);
        const w = wires[n];
        await acpStart(w, menu(carbon, 'high', models));
        expect(await w.changeOption(menu(model, 'high', models))).toMatchObject({
            configId: 'route',
            value: model,
        });
        expect(await w.changeOption(menu(model, 'off', models))).toMatchObject({
            configId: 'depth',
            value: 'off',
        });
        const prompt = w.calls.at(-1)!.params.prompt;
        expect(prompt[0].text).toContain(text);
        expect(prompt[0].text).toContain('only-for-this-turn');
        expect(prompt[1]).toMatchObject({ type: 'image', data: bundle.images[0].data });
        await acpAnswer(w, 'ok');
    }
    expect(await receipt).toBe(true);
    expect(wires.flatMap(w => w.calls.filter(c => c.method === 'session/prompt'))).toHaveLength(2);
    expect(Object.keys(g.sessions)).toEqual(['a/gemini', 'a/neon']);
    const alias = '@Gemini';
    chat.send(id, alias, textAudience(plan(alias).recipients));
    await acpStart(wires[2], menu(carbon, 'high', models));
    expect(await wires[2].changeOption(menu(helium, 'off', models))).toMatchObject({
        configId: 'route',
        value: helium,
    });
    expect(JSON.stringify(wires[2].calls)).not.toContain('only-for-this-turn');
    await acpAnswer(wires[2], 'ok');
    expect(await chat.round).toBe(true);
    expect(wires).toHaveLength(3);
});

test('ACP serializes one island, not other seats, and verifies the offered cheap level after selecting the full route', async () => {
    const { chat, id, wires, g, round } = acpGroup();
    chat.config({ replyOptions: { id, lowCost: true, shortContext: true } });
    chat.send(id, '@Haiku @Fable @Opus');
    expect(round().pending).toHaveLength(3);
    expect(chat.view().speakers![id]).toEqual(['a/haiku_', 'b/opus']);
    expect(wires).toHaveLength(2);
    const w = wires[0];
    await acpStart(w, menu('alpha'));
    expect(await w.changeOption(menu('beta'))).toMatchObject({
        configId: 'route',
        value: 'beta',
    });
    expect(await w.changeOption(menu('beta', 'off'))).toMatchObject({
        configId: 'depth',
        value: 'off',
    });
    expect(JSON.stringify(w.calls)).not.toContain('turbo');
    await acpAnswer(w, 'first');
    expect(wires).toHaveLength(3);
    await acpStart(wires[2], menu('alpha', 'high', ['alpha'], ['high', 'unknown']));
    await acpAnswer(wires[2], 'second');
    await wires[1].answer('third');
    expect(await chat.round).toBe(true);
    expect(g.sessions['a/haiku_']).toMatchObject({ character: 'haiku', model: 'beta' });
    expect(g.sessions['a/haiku_']).not.toHaveProperty('session');
});

test.each(['model', 'effort', 'hold', 'account'] as const)(
    'ACP checks again before transmitting any content: %s',
    async change => {
        const { id, chat, a, s, wires, files, g } = acpGroup();
        chat.config({ replyOptions: { id, lowCost: true } });
        chat.seen();
        const receipt = chat.send(id, '@Fable', files('@Fable', [image()]));
        const w = wires[0];
        await acpStart(w, menu('alpha'));
        if (change === 'hold') s.quotaHolds = ['a'];
        if (change === 'account') a.home = 'new';
        await w.rpc(
            'session/set_config_option',
            menu(change === 'model' ? 'beta' : 'alpha', change === 'effort' ? 'high' : 'off'),
        );
        expect(await receipt).toBe(false);
        expect(w.calls.some(c => c.method === 'session/prompt')).toBe(false);
        expect(JSON.stringify(w.calls)).not.toContain('only-for-this-turn');
        const notice = {
            model: 'modelUnavailable',
            effort: 'effortUnavailable',
            hold: 'asleep',
            account: 'changed',
        }[change];
        expect(g.messages.at(-1)).toMatchObject({ kind: 'notice', notice });
    },
);

test('a custom DeepSeek role changes neither the opaque account ID nor the seat, even with a same-named API model', async () => {
    const { chat, id, a, g, s, wires } = acpGroup();
    const account = '["deepseek-account","deepseek-v4-pro"]',
        api = '["api","deepseek-v4-pro"]';
    a.preset = 'dsh';
    a.args = ['--profile', 'acp'];
    a.model = account;
    a.residents = [{ role: 'deepseek_pro_', character: 'haiku', model: account }];
    g.members = ['a/deepseek_pro_', 'b/opus'];
    s.models.a = rows(account, api);
    chat.config({ replyOptions: { id, lowCost: true } });
    chat.send(id, '@Haiku');
    await acpStart(wires[0], menu(api, 'high', [api]));
    expect(await chat.round).toBe(false);
    expect(wires).toHaveLength(1);
    expect(wires[0].calls.some(c => c.method === 'session/prompt')).toBe(false);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'modelUnavailable', island: 'a/deepseek_pro_' });
    chat.send(id, '@Haiku');
    const w = wires[1];
    await acpStart(w, menu(api, 'high', [api, account], ['high']));
    const requested = await w.changeOption(menu(account, 'high', [api, account], ['high']));
    expect(requested.value).toBe(account);
    await acpAnswer(w, 'ok');
    expect(g.sessions['a/deepseek_pro_']).toMatchObject({ model: account, character: 'haiku' });
});

test('a tool update cannot turn an ACP thought into work; another seat still answers', async () => {
    const { chat, id, wires, transcript } = acpGroup();
    chat.send(id, '@Fable @Opus');
    const w = wires[0];
    await acpStart(w, menu('alpha', 'high', ['alpha'], ['high']));
    expect(w.calls.at(-1)?.method).toBe('session/prompt');
    const update = (kind: string) =>
        w.send({
            method: 'session/update',
            params: { sessionId: 's', update: { sessionUpdate: 'tool_call_update', kind } },
        });
    update('think');
    expect(w.calls.at(-1)?.method).toBe('session/prompt');
    update('execute');
    expect(w.calls.at(-1)?.method).toBe('session/cancel');
    await wires[1].answer('only chat');
    expect(await chat.round).toBe(false);
    expect(transcript().slice(1)).toEqual(['failed', 'only chat']);
});

test.each(['ok', 'mismatch', 'missing model', 'hold', 'MCP', 'tool', 'other turn'] as const)(
    'Codex uses ephemeral read-only chat, checks route and live quota before turn/start: %s',
    async mode => {
        const { chat, id, g, codex, s, wires } = setup();
        const model = 'gpt-6.2-astra';
        s.settings.islands = [{ ...codex, id: 'c', model, workerModel: 'other', defaultPermission: 'full' }];
        s.models.c = rows(model, 'other');
        g.members = ['c/astra'];
        chat.config({ replyOptions: { id, lowCost: true, shortContext: true } });
        chat.send(id, '@Astra');
        const probe = wires[0];
        await probe.rpc('initialize', {});
        expect(probe.calls.at(-1)?.method).toBe('thread/start');
        probe.child.emit('close', 0);
        await probe.flush();
        const w = wires[1];
        await w.rpc('initialize', {});
        if (mode === 'hold') s.quotaHolds = ['c'];
        if (mode === 'MCP')
            w.send({
                method: 'mcpServer/startupStatus/updated',
                params: { threadId: 'thread', name: 'unexpected', status: 'ready' },
            });
        const start = await w.rpc('thread/start', {
            thread: { id: 'thread' },
            model: mode === 'mismatch' ? 'other' : mode === 'missing model' ? undefined : model,
        });
        expect(start).toMatchObject({
            model,
            ephemeral: true,
            sandbox: 'read-only',
            approvalPolicy: 'never',
            config: {
                'features.multi_agent': false,
                'features.shell_tool': false,
                'memories.use_memories': false,
            },
        });
        if (mode === 'mismatch' || mode === 'missing model' || mode === 'hold' || mode === 'MCP') {
            expect(await chat.round).toBe(false);
            expect(w.calls.some(c => c.method === 'turn/start')).toBe(false);
            expect(g.messages.at(-1)).toMatchObject({
                notice: mode === 'hold' ? 'asleep' : mode === 'MCP' ? 'failed' : 'modelUnavailable',
            });
            return;
        }
        const turn = w.calls.at(-1)!;
        expect(turn.method).toBe('turn/start');
        expect(turn.params).toMatchObject({
            threadId: 'thread',
            approvalPolicy: 'never',
            sandboxPolicy: { type: 'readOnly', networkAccess: false },
            effort: 'minimal',
        });
        // All events below may be read before a promise callback runs.
        w.send({ id: turn.id, result: { turn: { id: 't' } } });
        if (mode === 'tool')
            w.send({
                method: 'item/started',
                params: { threadId: 'thread', turnId: 't', item: { type: 'commandExecution' } },
            });
        if (mode === 'other turn')
            for (const ids of [
                { threadId: 'unrelated', turnId: 't' },
                { threadId: 'thread', turnId: 'old' },
            ])
                w.send(
                    {
                        method: 'item/completed',
                        params: { ...ids, item: { type: 'agentMessage', text: 'foreign' } },
                    },
                    { method: 'turn/completed', params: { ...ids, turn: { status: 'completed' } } },
                );
        w.send(
            { method: 'item/completed', params: { item: { type: 'agentMessage', text: 'done' } } },
            { method: 'turn/completed', params: { turn: { status: 'completed' } } },
        );
        if (mode === 'tool') {
            expect(await chat.round).toBe(false);
            expect(g.sessions['c/astra']).toBeUndefined();
            expect(g.messages.at(-1)).toMatchObject({ notice: 'failed' });
            expect(wires).toHaveLength(2);
            return;
        }
        expect(await chat.round).toBe(true);
        expect(g.messages.at(-1)).toMatchObject({ kind: 'member', text: 'done' });
        expect(g.sessions['c/astra']).not.toHaveProperty('session');
    },
);

test('a work grant is not a group grant; denial ends one seat without a retry or task side effects', async () => {
    const { chat, id, s, a, wires, transcript } = setup();
    a.defaultPermission = 'full';
    s.state.projects.push({ id: 'p', path: 'work-tree', name: 'work-only' });
    s.state.threads.push({
        id: 't',
        title: 'task-only',
        project: 'p',
        island: 'a',
        options: { permission: 'full', effort: 'max', model: 'haiku' },
    });
    const before = structuredClone(s.state);
    chat.send(id, '@Fable');
    await wires[0].answer('first');
    chat.send(id, '@Fable @Opus');
    const w = wires[1];
    expect(w.flag('--tools')).toBe('');
    expect(w.args).toContain('--safe-mode');
    expect(w.prompt()).not.toMatch(/work-only|work-tree|task-only/);
    w.send({ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool' } });
    expect(w.calls.at(-1)).toMatchObject({
        type: 'control_response',
        response: { request_id: 'r', response: { behavior: 'deny' } },
    });
    await wires[2].answer('independent');
    expect(await chat.round).toBe(false);
    expect(wires).toHaveLength(3);
    expect(transcript().slice(-2)).toEqual(['failed', 'independent']);
    expect(s.state).toEqual(before);
});

test('tea still requires one-use consent, rejects protected sources and never shares group input, sessions, stops or folders', async () => {
    const { chat, id, root, s, wires, round } = setup(1);
    const tea = new TeaRoom(root, { snapshot: () => s, push: vi.fn() });
    open.push(tea);
    const seats = teaChoices(s)
        .filter(c => ['fable', 'opus'].includes(c.model))
        .map(c => c.key);
    const draft = { seats, topic: 'tea-only', background: 'isolated' };
    s.state.threads.push({
        id: 'read',
        title: 'review',
        project: 'p',
        island: 'a',
        options: { permission: 'read', model: '', effort: '' },
    });
    expect(() => tea.preview({ ...draft, source: 'read' })).toThrow();
    const preview = tea.preview(draft);
    chat.seen();
    chat.config({ replyOptions: { id, lowCost: true } });
    chat.send(id, '@Fable group-only');
    expect(() => tea.start({ id, consent: true })).toThrow();
    expect(() => tea.start({ id: preview.id, consent: false })).toThrow();
    const teaRound = tea.start({ id: preview.id, consent: true });
    expect(wires).toHaveLength(3);
    expect(wires[0].cwd).toBe(fs.realpathSync.native(chatFolder(root)));
    expect(wires[0].prompt()).not.toContain('tea-only');
    for (const w of wires.slice(1)) {
        expect(w.cwd).not.toBe(wires[0].cwd);
        expect(w.prompt()).toContain('tea-only');
        expect(w.prompt()).not.toMatch(/group-only|one brief sentence/);
        expect(w.args).toContain('--no-session-persistence');
        expect(w.flag('--resume')).toBeUndefined();
    }
    chat.stop({ id, round: teaRound.id, member: null });
    expect(chat.busy(id)).toBe(true);
    expect(() => tea.stop(round().id)).toThrow();
    chat.stop(id);
    expect(tea.read()?.seats.every(x => x.status === 'speaking')).toBe(true);
    chat.send(id, '@Fable');
    tea.stop(teaRound.id);
    expect(chat.busy(id)).toBe(true);
    await wires[3].answer('here');
    expect(await chat.round).toBe(true);
    expect(() => tea.start({ id: preview.id, consent: true })).toThrow();
    expect(fs.readFileSync(groupChatFile(root), 'utf8')).not.toContain('tea-only');
});

test('refuse an unrecordable send; a later write error cannot strand peers or double-send a reply', async () => {
    const { chat, id, wires, g, root } = setup(1);
    const failWrite = () =>
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
            throw Error('no space');
        });
    const first = failWrite();
    try {
        expect(() => chat.send(id, '@Fable never-sent @Opus')).toThrow('no space');
    } finally {
        first.mockRestore();
    }
    expect(wires).toHaveLength(0);
    expect(chat.busy(id)).toBe(false);
    expect(g.seq).toBe(0);
    expect(g.messages).toEqual([]);
    chat.send(id, '@Fable @Haiku');
    expect(wires[0].prompt()).not.toContain('never-sent');
    const next = failWrite();
    try {
        await wires[0].answer('kept');
    } finally {
        next.mockRestore();
    }
    expect(chat.view().unsaved).toBe(true);
    expect(readGroups(root).groups[0].messages).toHaveLength(1);
    expect(modelCalls(wires)).toEqual(['fable', 'haiku']);
    await wires[1].answer('done');
    expect(await chat.round).toBe(true);
    expect(chat.view().unsaved).toBeUndefined();
    expect(readGroups(root).groups[0]).toEqual(g);
    expect(wires).toHaveLength(2);
});

test('a failed preference write cannot apply an unconfirmed policy to the next turn', async () => {
    const { chat, id, g, root, wires } = setup();
    chat.config({ replyOptions: { id, shortContext: true } });
    const writer = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
        throw Error('no space');
    });
    try {
        expect(() => chat.config({ replyOptions: { id, shortContext: false, lowCost: true } })).toThrow(
            'no space',
        );
    } finally {
        writer.mockRestore();
    }
    expect(g).toEqual(readGroups(root).groups[0]);
    chat.send(id, '@Haiku');
    expect(wires[0].args).toContain('--no-session-persistence');
    expect(wires[0].prompt()).not.toContain('one brief sentence');
    await wires[0].answer('kept settings');
});

test('a synchronous launcher failure is local to one seat, including when the queue is full', async () => {
    const { chat, id, wires, transcript } = setup(1);
    spawn.mockImplementationOnce(() => {
        throw new Error('not available');
    });
    const text = '@Fable @Haiku';
    chat.send(id, text);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(modelCalls(wires)).toEqual(['haiku']);
    await wires[0].answer('alive');
    expect(await chat.round).toBe(false);
    expect(transcript()).toEqual([text, 'failed', 'alive']);
});

test('the UI ceiling is read again on release; status and launch count agree when it is lowered', async () => {
    const { s, chat, id, wires } = setup(2);
    chat.send(id, '@Fable @Opus @Haiku @Sonnet');
    s.settings.collab!.maxWorkers = 1;
    await wires[1].answer('second');
    expect(wires).toHaveLength(2);
    expect(chat.view().speakers![id]).toEqual(['a/fable']);
    await wires[0].answer('first');
    expect(wires).toHaveLength(3);
    await wires[2].answer('third');
    await wires[3].answer('fourth');
    expect(await chat.round).toBe(true);
});

test('pending invitations in another group also respect a live rejection before the next quota read', async () => {
    const { chat, id, wires } = setup(1);
    const other = chat.create({ title: 'Garden', members: keys });
    chat.send(id, '@Haiku');
    chat.send(other, '@Fable @Sonnet');
    await wires[0].answer('rate limit', false);
    expect(modelCalls(wires)).toEqual(['haiku', 'sonnet']);
    expect(chat.group(other).messages[1]).toMatchObject({ notice: 'asleep', island: 'a/fable' });
    await wires[1].answer('unrelated');
    expect(await chat.round).toBe(false);
});

test('Codex ignores unrelated limits and inactive windows, not a locked ordinary window', () => {
    const { codex } = setup();
    const q: Quota = {
        ...usage('c', 100, 'extra:primary'),
        provider: 'codex',
        source: 'codex-read',
        allowed: true,
    };
    q.windows.push({ ...usage('c', 100, 'primary').windows[0], inactive: true });
    expect(memberStatus(codex, q, 75)).toEqual({ pct: 0, asleep: false, sleepy: false });
    q.windows.push({ ...usage('c', 10, 'secondary').windows[0], locked: true });
    expect(memberStatus(codex, q, 75).asleep).toBe(true);
});

test('a legacy alias never steals a visible member name and a missing legacy family model is not replaced', async () => {
    const { chat, id, g, b, s, codex, list, wires } = setup();
    b.name = 'Fable';
    g.members = ['b', 'a/fable'];
    expect(mentions('@Fable', list())).toEqual(['a/fable']);
    delete g.members;
    s.settings.islands = [{ ...codex, id: 'c', character: 'astra', model: 'gpt-6.2-astra' }];
    s.models.c = rows('gpt-6.2-astra');
    chat.config({ family: { c: ['sol'] } });
    expect(list().map(m => m.id)).toEqual(['c', 'c/sol']);
    chat.send(id, '@Sol');
    expect(await chat.round).toBe(false);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'modelUnavailable', island: 'c/sol' });
    expect(wires).toHaveLength(0);
    expect(g).not.toHaveProperty('members');
});

test('the topic button still invites one seat, with the group options and without a synthetic user message', async () => {
    const { chat, id, g, wires } = setup();
    chat.config({ replyOptions: { id, lowCost: true, shortContext: true } });
    chat.chatter(id);
    expect(wires).toHaveLength(1);
    expect(wires[0].prompt()).toContain('start a light, friendly topic');
    expect(wires[0].prompt()).toContain('one brief sentence');
    expect(wires[0].prompt()).not.toContain('world events');
    expect(g.messages).toEqual([]);
    await wires[0].answer('hello');
    expect(g.messages).toHaveLength(1);
    expect(g.messages[0].kind).toBe('member');
    expect(chat.busy(id)).toBe(false);
});

test('same ACP island in two groups is exclusive; cancelling the first handshake cannot cancel the next one', async () => {
    const { chat, id, round, wires } = acpGroup();
    const next = chat.create({ title: 'Garden', members: ['a/haiku_'] });
    chat.send(id, '@Fable');
    const receipt = chat.round;
    chat.send(next, '@Haiku');
    expect(chat.view().speakers![next]).toEqual([]);
    expect(wires).toHaveLength(1);
    await wires[0].rpc('initialize', { protocolVersion: 1 });
    chat.stop({ id, round: round().id, member: 'a/fable' });
    expect(await receipt).toBe(false);
    await wires[0].rpc('session/new', { sessionId: 'old', ...menu('alpha') });
    expect(wires[0].calls.some(c => c.method === 'session/prompt')).toBe(false);
    expect(wires).toHaveLength(2);
    await acpStart(wires[1], menu('beta', 'high', ['beta'], ['high']));
    await acpAnswer(wires[1], 'independent');
    expect(await chat.round).toBe(true);
});

test('an unpinned ACP default is not permission for an effort change to switch the live model', async () => {
    const { chat, id, g, a, s, wires } = acpGroup();
    a.model = '';
    a.residents = [{ role: 'fable', character: 'fable', model: '' }];
    s.models.a = [];
    g.members = ['a/fable'];
    chat.config({ replyOptions: { id, lowCost: true } });
    chat.send(id, '@Fable');
    await acpStart(wires[0], menu('alpha'));
    await wires[0].rpc('session/set_config_option', menu('beta', 'off'));
    expect(await chat.round).toBe(false);
    expect(wires[0].calls.some(c => c.method === 'session/prompt')).toBe(false);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'modelUnavailable' });
});

test('an edited DeepSeek owner with an implicit route cannot fall through to a cached API default', async () => {
    const { chat, id, g, a, s, wires } = acpGroup();
    const api = '["api","deepseek-v4-flash"]';
    a.model = '';
    a.preset = 'dsh';
    a.residents = [{ role: 'deepseek_flash', character: 'haiku', model: '' }];
    s.models.a = rows(api);
    g.members = ['a/deepseek_flash'];
    chat.send(id, '@Haiku');
    await acpStart(wires[0], menu(api, 'high', [api], ['high']));
    expect(await chat.round).toBe(false);
    expect(wires[0].calls.some(c => c.method === 'session/prompt')).toBe(false);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'modelUnavailable', island: 'a/deepseek_flash' });
});

test('an automatic speaker that gets sleepy while queued is not woken or replaced by another recipient', async () => {
    const { chat, id, quota, wires, files, g } = setup(1);
    const other = chat.create({ title: 'Garden', members: ['b/opus'] });
    chat.seen();
    chat.send(other, '@Opus');
    const receipt = chat.send(id, 'anyone?', files('anyone?'));
    quota.a = usage('a', 83);
    await wires[0].answer('released');
    expect(await receipt).toBe(false);
    expect(wires).toHaveLength(1);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'resting', island: 'a/fable' });
    chat.send(id, '@Fable');
    expect(g.messages.at(-1)).toMatchObject({ notice: 'yawn', pct: 83 });
    await wires[1].answer('invited');
    expect(await chat.round).toBe(true);
});

test('a legacy owner cannot pass a queued attachment to a replacement role with the same name and model', async () => {
    const { chat, id, b, wires, files, g } = setup(1, ['a/fable', 'b']);
    chat.seen();
    b.residents = [{ role: 'opus', character: 'opus', model: 'opus' }];
    const text = '@Fable @Opus';
    const receipt = chat.send(id, text, files(text));
    b.residents[0].role = 'opus_';
    await wires[0].answer('first');
    expect(await receipt).toBe(false);
    expect(wires).toHaveLength(1);
    expect(g.messages.at(-1)).toMatchObject({ notice: 'changed', island: 'b' });
});

test('the full roster with identical labels stays within the ceiling even when the oldest speaker finishes last', async () => {
    const { chat, id, s, g, a, list, wires, round, root } = setup(3);
    s.settings.islands = Array.from({ length: memberLimit }, (_, n) => ({ ...a, id: 'bay-' + n }));
    g.members = s.settings.islands.map(i => i.id + '/fable');
    const ordered = list().reverse();
    const text = ordered.map(m => '@' + m.name).join(' ');
    expect(mentions(text, ordered)).toEqual(ordered.map(m => m.id));
    chat.send(id, text);
    for (let finished = 0; finished < memberLimit; finished++) {
        const open = wires.filter(w => !w.child.stdin.writableEnded);
        expect(open).toHaveLength(Math.min(3, memberLimit - finished));
        expect(round().pending).toHaveLength(memberLimit - finished);
        const w = open.at(-1)!;
        const n = wires.indexOf(w);
        expect(w.flag('--system-prompt')).toContain('You are ' + ordered[n].name + ',');
        await w.answer('reply-' + n);
    }
    expect(await chat.round).toBe(true);
    expect(wires).toHaveLength(memberLimit);
    expect(
        readGroups(root)
            .groups[0].messages.slice(1)
            .map(m => (m.kind === 'member' ? [m.island, m.text] : null)),
    ).toEqual(ordered.map((m, n) => [m.id, 'reply-' + n]));
});
