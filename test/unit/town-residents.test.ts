import { afterEach, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { emptyGroups, type Group, type GroupView } from '../../src/shared/group-chat';
import { isTownEvent, loanTable, townEntryId, type TownItem } from '../../src/shared/town';
import type { Snapshot, Thread } from '../../src/shared/types';
import { townWalkable } from '../../src/renderer/islands/town-map';
import { TownScene } from '../../src/renderer/islands/town-scene';

const pro = '["account","deepseek-pro"]',
    flash = '["account","deepseek-flash"]';
const pair = ['reef/deepseek_pro', 'reef/deepseek_flash'];
const table: TownItem = { item: 'teaTable', id: loanTable, slot: 'park-2' };
const start = new Date(2026, 11, 24, 14).getTime();
type Input = Parameters<TownScene['step']>[0];
function fixture(members = pair) {
    const settings = defaults('en');
    settings.islands = [
        {
            ...settings.islands[0],
            id: 'reef',
            provider: 'acp',
            preset: 'dsh',
            model: pro,
            workerModel: flash,
        },
    ];
    const s: Snapshot = {
        settings,
        state: { threads: [], tasks: [], projects: [] },
        models: {},
        logs: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
    const group: Group = {
        id: 'town',
        title: '',
        members,
        createdAt: start,
        seq: 0,
        messages: [],
        pins: [],
        sessions: {},
    };
    const view: GroupView = { ...emptyGroups(), groups: [group], typing: {} };
    const input: Input = { s, group, view, items: [table], now: start, visible: true, reduce: false };
    const scene = new TownScene(() => 0);
    const step = (ms: number, changes: Partial<Input> = {}) =>
        scene.step({ ...input, now: start + ms, ...changes });
    return { s, group, view, input, step };
}
const thread: Thread = {
    id: 't',
    title: '',
    project: 'p',
    island: 'reef',
    options: { permission: 'ask', model: flash, effort: 'high' },
};
const times = [0, 1800, 5400, 7200];
afterEach(() => {
    vi.unstubAllGlobals();
});

test('no member injection for an absent, empty, unavailable or one-person group', () => {
    const { step, s, group } = fixture([]);
    expect(step(0, { group: undefined }).members).toEqual([]);
    expect(step(1).residents).toEqual([]);
    const missing = { ...s, models: { reef: [{ model: pro, default: true, efforts: [] }] } };
    expect(step(2, { group: { ...group, members: pair }, s: missing }).residents).toMatchObject([
        { skin: 'deepseek_pro', anim: 'read' },
    ]);
    const solo = { ...group, members: [pair[1]] };
    for (const ms of times) {
        const r = step(ms + 3, { group: solo });
        expect(r.members.map(m => m.id)).toEqual([pair[1]]);
        expect(r.event).toBeUndefined();
    }
    expect(
        step(10_000, { items: [], group: { ...group, members: pair } }).residents.map(f => f.anim),
    ).toEqual(['idle', 'idle']);
});

test('two roles meet at one table, leave, then emit one content-free event, even after a remount', () => {
    const rpc = vi.fn(() => {
        throw Error('Unexpected IPC');
    });
    vi.stubGlobal('window', { coop: new Proxy({}, { get: rpc }) });
    vi.stubGlobal('fetch', rpc);
    const { step, group } = fixture();
    group.messages.push({ id: 'msg', kind: 'user', text: 'not part of a memory', seq: 1, at: start });
    const first = step(0);
    expect(first.residents.map(f => [f.skin, f.anim])).toEqual([
        ['deepseek_pro', 'walk'],
        ['deepseek', 'walk'],
    ]);
    for (let ms = 100; ms < 7200; ms += 100) {
        const frame = step(ms);
        expect(frame.event).toBeUndefined();
        expect(frame.residents.every(townWalkable)).toBe(true);
        expect(frame.members).toBe(first.members);
        if (ms === 1900)
            expect(frame.residents).toMatchObject([
                { x: 318, y: 209, anim: 'tea', flip: false },
                { x: 258, y: 209, anim: 'tea', flip: true },
            ]);
        if (ms === 5500) expect(frame.residents.map(f => f.anim)).toEqual(['walk', 'walk']);
    }
    const result = step(7200);
    expect(result.residents.map(f => f.anim)).toEqual(['idle', 'idle']);
    const event = result.event!;
    expect(isTownEvent(event)).toBe(true);
    expect(event).toEqual({
        kind: 'tea',
        group: group.id,
        table: loanTable,
        slot: 'park-2',
        members: [pair[1], pair[0]],
        at: start + 7200,
    });
    expect(step(7200).event).toBeUndefined();
    for (const ms of times) expect(step(60000 + ms).event).toBeUndefined();
    const reopened = fixture();
    const journal = [{ id: townEntryId(event) }];
    for (const ms of times) expect(reopened.step(ms, { journal }).event).toBeUndefined();
    expect(reopened.step(86400000, { journal }).event).toBeUndefined();
    for (const ms of times.slice(1, 3))
        expect(reopened.step(86400000 + ms, { journal }).event).toBeUndefined();
    expect(reopened.step(86407200, { journal }).event?.at).toBe(start + 86407200);
    expect(rpc).not.toHaveBeenCalled();
});
test('reduced motion keeps a still tea scene, honours work and needs the same elapsed time', () => {
    const { step } = fixture();
    const frames = times.map(ms => step(ms, { reduce: true }));
    expect(frames[0].residents.every(f => f.anim === 'tea')).toBe(true);
    expect(frames[1].residents).toEqual(frames[0].residents);
    expect(frames[2].residents).toEqual(frames[0].residents);
    expect(frames.filter(f => f.event)).toHaveLength(1);
    expect(frames[3].event?.at).toBe(start + 7200);
});
test.each(['approval', 'question'] as const)('a pending %s preempts the meeting at the last frame', kind => {
    const { step, s } = fixture();
    for (const ms of times.slice(0, 3)) step(ms);
    const busy: Snapshot = {
        ...s,
        state: { ...s.state, threads: [thread] },
        inbox: [
            {
                thread: thread.id,
                id: 'i',
                kind,
                key: 'k',
                title: '',
                detail: '',
                state: 'open',
                at: start + 7199,
            },
        ],
    };
    const r = step(7200, { s: busy });
    expect(r.event).toBeUndefined();
    expect(r.members.map(m => m.thread)).toEqual([undefined, 't']);
    expect(r.residents).toMatchObject([
        { anim: 'idle' },
        { anim: 'wave', sign: kind === 'approval' ? '!' : '?' },
    ]);
    expect(step(7201).event).toBeUndefined();
});
test('ongoing work, a delegated Flash worker, typing and low quota cannot be counted as free', () => {
    const { s, step, view } = fixture();
    const busy: Snapshot = {
        ...s,
        state: { ...s.state, threads: [thread] },
        logs: { t: [{ threadId: 't', turnId: 'one', seq: 1, at: start, kind: 'turn.started', data: {} }] },
    };
    expect(step(1, { s: busy }).residents).toMatchObject([{ anim: 'idle' }, { anim: 'think' }]);
    const worker: Snapshot = {
        ...s,
        state: { ...s.state, threads: [{ ...thread, options: { ...thread.options, model: pro } }] },
        work: {
            t: [
                {
                    id: 'child',
                    type: 'subagent',
                    worker: 'child',
                    island: 'reef',
                    origin: 'child',
                    turnId: 'two',
                    background: true,
                    model: flash,
                    startedAt: start,
                    status: 'running',
                    title: '',
                },
            ],
        },
    };
    expect(step(2, { s: worker }).residents).toMatchObject([
        { skin: 'deepseek_pro', anim: 'idle' },
        { skin: 'deepseek', anim: 'think' },
    ]);
    expect(step(3, { view: { ...view, typing: { another: pair[0] } } }).residents).toMatchObject([
        { anim: 'think' },
        { anim: 'idle' },
    ]);
    const quota: Snapshot['quota'] = {
        reef: {
            island: 'reef',
            provider: 'acp',
            observedAt: start,
            source: 'turn-limit',
            allowed: false,
            windows: [],
        },
    };
    expect(step(4, { s: { ...s, quota } }).residents.map(f => f.anim)).toEqual(['sleep', 'sleep']);
});
test('interrupting a tea visit discards it on pause, clock jumps, group change or table movement', () => {
    const base = fixture();
    for (const stop of [
        { visible: false },
        { now: start - 1 },
        { now: start + 60000 },
        { items: [] },
        { group: { ...base.group, id: 'another' } },
        { items: [{ ...table, slot: 'park-1' }] },
    ] satisfies Partial<Input>[]) {
        const { step } = fixture();
        step(0);
        expect(step(1800).residents[0].anim).toBe('tea');
        const r = step(2000, stop);
        expect(r.residents.every(f => f.anim !== 'tea')).toBe(true);
        expect(r.event).toBeUndefined();
        expect(step(5400).event).toBeUndefined();
        expect(step(7200).event).toBeUndefined();
    }
});
test.each([28, 33])(
    'with %i members, show all names, prioritise busy residents, and never seat overflow',
    n => {
        const names = Array.from({ length: n }, (_, i) => 'island-' + i);
        const { s, step } = fixture(names);
        const base = defaults('en').islands[0];
        s.settings.islands = names.map(id => ({ ...base, id }));
        s.state.threads = [{ ...thread, island: names[n - 1], options: { ...thread.options, model: '' } }];
        s.busyThreads = ['t'];
        const first = step(0);
        expect(first.members.map(m => m.id)).toEqual(names);
        expect(first.residents).toHaveLength(28);
        expect(first.residents.find(f => f.id === names[n - 1])?.anim).toBe('think');
        const sipping = step(1800).residents.filter(f => f.anim === 'tea');
        expect(sipping).toHaveLength(2);
        step(5400);
        expect(step(7200).event?.members).toEqual(expect.arrayContaining(sipping.map(f => f.id)));
    },
);

test('a custom portrait tracks the exact worker route, not the model-only activity label', () => {
    const { s, step } = fixture();
    const i = s.settings.islands[0];
    i.residents = [
        { role: 'deepseek_pro', character: 'deepseek_pro', model: pro },
        { role: 'deepseek_flash', character: 'luna', model: flash },
    ];
    s.state.threads = [thread];
    s.logs.t = [
        { threadId: 't', turnId: 'one', seq: 1, at: start, kind: 'turn.started', data: {} },
        { threadId: 't', turnId: 'one', seq: 2, at: start, kind: 'model', data: { name: 'deepseek-flash' } },
    ];
    expect(step(1).residents).toMatchObject([
        { skin: 'deepseek_pro', anim: 'idle' },
        { skin: 'luna', anim: 'think' },
    ]);
    const other = { ...thread, options: { ...thread.options, model: '["another","deepseek-flash"]' } };
    const snapshot = { ...s, state: { ...s.state, threads: [other] } };
    expect(step(2, { s: snapshot, items: [] }).residents.map(r => r.anim)).toEqual(['idle', 'idle']);
});
