import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { allowedAction } from '../../src/main/float-rules';
import { Service } from '../../src/main/service';
import { Store, defaults, uuid } from '../../src/main/store';
import { advance, createChatForecast, initialFrame } from '../../src/renderer/perf/history';
import { apply, BootUpdates } from '../../src/renderer/snapshot';
import { forecast, history } from '../../src/shared/history';
import { setLanguage } from '../../src/shared/i18n';
import { ledger } from '../../src/shared/ledger';
import {
    appendLog,
    floatSnapshot,
    packSnapshot,
    unpackSnapshot,
    withMarkers,
} from '../../src/shared/log-memory';
import type { Api, Event, Snapshot } from '../../src/shared/types';
import { threadWatch } from '../../src/shared/watch';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.doUnmock('electron');
    setLanguage('zh-TW');
});

function seed(count = 2): Snapshot {
    const settings = defaults();
    const threads = Array.from({ length: count }, (_, i) => ({
        id: uuid(),
        title: 'Thread ' + i,
        project: 'p',
        island: settings.islands[i % 2].id,
        options: { model: '', permission: 'ask' as const, effort: 'low' },
    }));
    return {
        state: { threads, tasks: [], receipts: [], projects: [{ id: 'p', name: 'Test', path: 'fixture' }] },
        logs: Object.fromEntries(threads.map(th => [th.id, []])),
        settings,
        inbox: [],
        waits: {},
        minuteMs: 60000,
        models: {},
    };
}

const row = (
    threadId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'] = {},
    turnId = 'turn',
): Event => ({ threadId, turnId, seq, at: 1700000000000 + seq, kind, data });
const transfer = (s: Snapshot) => unpackSnapshot(structuredClone(packSnapshot(s)));

test('boot bursts preserve index barriers and overlap; overflow rejects late replies, not a partial journal', () => {
    const base = seed();
    const [a, b] = base.state.threads;
    const { logs, ...index } = base;
    const queued = new BootUpdates();
    const first = row(a.id, 1, 'turn.started');
    logs[a.id].push(first);
    const stream = [first, row(b.id, 1, 'turn.started')];
    queued.push({ stream });
    queued.push({ event: row(a.id, 2, 'message.delta', { text: 'a' }) });
    queued.push({ index: { ...index, state: { ...index.state, threads: [a] } } });
    queued.push({ event: row(a.id, 3, 'turn.ended') });
    const result = queued.finish(base);
    expect(result.logs[a.id].map(e => e.seq)).toEqual([1, 2, 3]);
    expect(result.logs[b.id]).toBeUndefined();
    expect(logs[a.id]).toEqual([first]);
    expect(stream).toHaveLength(2);
    const stalled = new BootUpdates();
    for (let i = 0; i < 32; i++) expect(stalled.push({ index })).toBe(true);
    expect(stalled.push({ index })).toBe(false);
    expect(() => stalled.finish(base)).toThrow('Stale boot snapshot');
    const burst = new BootUpdates();
    expect(burst.push({ stream: Array(8193).fill(first) })).toBe(false);
    expect(() => burst.finish(base)).toThrow('Stale boot snapshot');
    expect(new BootUpdates().finish(base)).toBe(base);
});

test('compact boot preserves raw exceptions, empty logs, absent fields, data types and folded beats', () => {
    const s = seed(),
        [a, b] = s.state.threads,
        rows = s.logs[a.id];
    s.startup = { storeMs: 3, readMs: 1, historyMs: 2, journals: 1, cleanupMs: 1, serviceMs: 1 };
    const msg = { id: 'm', role: 'assistant' };
    appendLog(rows, row(a.id, 1, 'turn.started'));
    appendLog(rows, row(a.id, 2, 'message.delta', { ...msg, text: 'a' }));
    appendLog(rows, row(a.id, 3, 'message.delta', { ...msg, text: 'b' }));
    appendLog(rows, row(a.id, 4, 'message.done', { ...msg, text: 'ab' }));
    const absent = row(a.id, 5, 'restore', { turn: 'turn' });
    delete absent.turnId;
    rows.push(
        absent,
        { ...row(a.id, 6, 'activity'), turnId: undefined },
        Object.assign(row(a.id, 7, 'checkpoint'), { extra: 'legacy' }),
        row(b.id, 8, 'activity'),
        row(a.id, 9, 'usage', { output: 12, missing: undefined, raw: [-0, Infinity] }),
    );
    const wire = packSnapshot(s);
    expect(wire).not.toHaveProperty('logs');
    expect(wire.journals[a.id][0]).toBe(1);
    const copy = unpackSnapshot(structuredClone(wire));
    expect(copy).toStrictEqual(s);
    expect(withMarkers(copy.logs[a.id], true).map(e => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 9, 8]);
    expect(floatSnapshot(copy)).toStrictEqual(floatSnapshot(s));
    expect(initialFrame(copy).changes).toEqual(initialFrame(s).changes);
    copy.logs[a.id].at(-1)!.data.output++;
    expect(rows.at(-1)?.data.output).toBe(12);
});

test('truncated boot fails the request, never publishes an empty or partial conversation', () => {
    const s = seed(),
        key = s.state.threads[0].id;
    s.logs[key].push(row(key, 1, 'turn.started'), row(key, 2, 'approval.requested', { id: 'a' }));
    const wire = packSnapshot(s);
    wire.journals[key].pop();
    expect(() => unpackSnapshot(wire)).toThrow();
    expect(s.logs[key]).toHaveLength(2);
});

test('five active streams in a thousand journals: snapshot overlap, approval, stop and late charges stay ordered', () => {
    const s = seed(1000),
        active = s.state.threads.slice(-5);
    s.busyThreads = active.map(t => t.id);
    for (const t of active)
        s.logs[t.id].push(row(t.id, 1, 'turn.started'), row(t.id, 2, 'usage', { scope: 'live', output: 4 }));
    const copy = transfer(s),
        first = active[0],
        id = first.id;
    expect(copy.busyThreads).toEqual(s.busyThreads);
    expect(Object.keys(copy.logs)).toHaveLength(1000);
    const stream = active.flatMap(t => [...s.logs[t.id], row(t.id, 3, 'message.delta', { text: 'x' })]);
    const queued = apply(copy, { stream });
    let f = initialFrame(queued);
    expect(advance(f, { stream })).toBe(f);
    for (const t of active) expect(queued.logs[t.id].map(e => e.seq)).toEqual([1, 2, 3]);
    f = advance(f, { event: row(id, 4, 'approval.requested', { id: 'a', title: 'Check' }) });
    expect(threadWatch(f.snapshot, first, 1700000000020).state).toBe('approval');
    f = advance(f, { event: row(id, 5, 'approval.resolved', { id: 'a', decision: 'deny' }) });
    f = advance(f, { event: row(id, 6, 'turn.ended', { status: 'interrupted' }) });
    expect(threadWatch(f.snapshot, first, 1700000000020).state).toBe('running');
    const { logs, ...index } = f.snapshot;
    f = advance(f, { index: { ...index, busyThreads: s.busyThreads.filter(key => key !== id) } });
    expect(threadWatch(f.snapshot, first, 1700000000020).state).toBe('stopped');
    const final = row(id, 7, 'usage', { scope: 'final', output: 8, costUsd: 0.1 });
    f = advance(f, { event: final });
    expect(advance(f, { event: final })).toBe(f);
    expect(ledger(f.snapshot.logs[id]).total).toEqual({ output: 8, costUsd: 0.1 });
    expect(copy.logs[id]).toHaveLength(2);
    expect(f.snapshot.logs[id].map(e => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

test('the first full projection runs after recovery; boot and retry do not reread or redispatch', () => {
    const root = tempDir(path.resolve('.cache/test/night-perf-')),
        db = new Store(root);
    const [a] = seed().state.threads;
    a.island = db.settings.islands[0].id;
    db.state.threads.push(a);
    db.state.receipts = [
        {
            id: uuid(),
            kind: 'worker',
            thread: a.id,
            state: 'sending',
            fingerprint: 'test',
            chars: 1,
            createdAt: 1,
            updatedAt: 1,
        },
    ];
    db.save();
    db.add(a.id, 'old', 'turn.started', {});
    db.add(a.id, 'old', 'work.updated', {
        id: 'w',
        turnId: 'old',
        type: 'command',
        background: true,
        status: 'running',
    });
    db.add(a.id, 'old', 'usage', { scope: 'final', output: 11 });
    db.flushLogs();
    const read = vi.spyOn(fs, 'readFileSync');
    const svc = new Service(new Store(root), () => {});
    try {
        const full = transfer(svc.snapshot());
        expect(full).toStrictEqual(structuredClone(svc.snapshot()));
        expect(full.work?.[a.id][0].status).toBe('lost');
        expect(full.state.receipts?.[0].state).toBe('uncertain');
        expect(full.inbox.filter(i => i.kind === 'delivery' && i.state === 'open')).toHaveLength(1);
        expect(history(full)).toMatchObject([{ status: 'interrupted', counts: { output: 11 } }]);
        expect(svc.active.size).toBe(0);
        expect(read.mock.calls.filter(([file]) => file === db.file('threads', a.id))).toHaveLength(1);
        const last = full.logs[a.id].at(-1)!.seq;
        expect(svc.db.add(a.id, 'new', 'turn.started', {}).seq).toBe(last + 1);
        expect(transfer(svc.snapshot()).logs[a.id].at(-1)?.seq).toBe(last + 1);
    } finally {
        svc.close();
    }
});

test('forecast reads each island once across switches; corrections and index replacements invalidate it', () => {
    const s = seed(),
        [a, b] = s.state.threads;
    for (const th of [a, b])
        for (let n = 0; n < 3; n++) {
            const turn = 't' + n,
                start = 3 * n;
            s.logs[th.id].push(
                row(th.id, start + 1, 'turn.started', { effort: 'low' }, turn),
                row(th.id, start + 2, 'usage', { scope: 'final', output: 10 }, turn),
                row(th.id, start + 3, 'turn.ended', { status: 'completed' }, turn),
            );
        }
    s.removedUsage = history(s).map(r => ({ ...r, counts: { output: 9999 } }));
    const copy = transfer(s),
        logs = copy.logs[a.id];
    let reads = 0;
    Object.defineProperty(copy.logs, a.id, {
        enumerable: true,
        get: () => {
            reads++;
            return logs;
        },
    });
    let frame = initialFrame(copy);
    const predict = createChatForecast(),
        hint = () => predict(frame, a.island, 'low', 'chat');
    const first = hint();
    predict(frame, b.island, 'low', 'chat');
    const baseline = reads;
    expect(hint()).toBe(first);
    expect(reads).toBe(baseline);
    frame = advance(frame, { event: row(a.id, 10, 'usage', { scope: 'final', output: 120 }, 't1') });
    expect(hint()).not.toBe(first);
    expect(hint()).toBe(forecast(frame.snapshot, a.island, 'low', 'chat'));
    const { logs: _, ...index } = frame.snapshot;
    frame = advance(frame, {
        index: { ...index, removedUsage: [], state: { ...index.state, threads: [b] } },
    });
    expect(hint()).toBe(forecast(frame.snapshot, a.island, 'low', 'chat'));
    expect(frame.snapshot.logs[a.id]).toBeUndefined();
});

test('boot is main-document only; the old snapshot channel stays available in both bridges', async () => {
    expect(allowedAction('float', true, 'page#float', 'page', 'bootSnapshot')).toBe(false);
    expect(allowedAction('main', false, 'page', 'page', 'bootSnapshot')).toBe(false);
    expect(allowedAction('main', true, 'page', 'page', 'bootSnapshot')).toBe(true);
    const bridge = {
        exposeInMainWorld: vi.fn(),
        on: vi.fn(),
        invoke: vi.fn(async (..._args: unknown[]) => {}),
    };
    vi.doMock('electron', () => ({ contextBridge: bridge, ipcRenderer: bridge }));
    vi.stubGlobal('document', { addEventListener: vi.fn() });
    const argv: string[] = [];
    vi.stubGlobal('process', Object.assign(Object.create(process), { argv }));
    for (const main of [false, true]) {
        if (main) argv.push('--coopland-ui=en:light');
        vi.resetModules();
        await import('../../src/preload/index');
        const api = bridge.exposeInMainWorld.mock.calls.at(-1)![1] as Api;
        expect(!!api.bootSnapshot).toBe(main);
        await api.bootSnapshot?.();
        await api.snapshot();
    }
    expect(bridge.invoke.mock.calls).toEqual([['coop:snapshot'], ['coop:bootSnapshot'], ['coop:snapshot']]);
});
