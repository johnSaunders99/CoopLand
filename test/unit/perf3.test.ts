import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults, Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import { Markdown } from '../../src/renderer/markdown';
import { advance, createChatMeter, initialFrame, threadCosts } from '../../src/renderer/perf/history';
import { MessageText } from '../../src/renderer/perf/message-text';
import { createProjectTrees } from '../../src/renderer/perf/sidebar';
import { apply } from '../../src/renderer/snapshot';
import { threadTree } from '../../src/renderer/thread-tree';
import { forecast, history } from '../../src/shared/history';
import { setLanguage } from '../../src/shared/i18n';
import { ledger } from '../../src/shared/ledger';
import type { Event, Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    vi.restoreAllMocks();
    setLanguage('zh-TW');
});

function seed(count = 4): Snapshot {
    const settings = defaults();
    const threads = Array.from({ length: count }, (_, i) => ({
        id: uuid(),
        project: 'p',
        island: settings.islands[i % 2].id,
        title: 'Thread ' + i,
        options: { model: '', effort: 'low', permission: 'ask' as const },
    }));
    return {
        state: { projects: [{ id: 'p', name: 'fixture', path: 'fixture' }], threads, tasks: [] },
        settings,
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 1000,
        logs: Object.fromEntries(threads.map(t => [t.id, []])),
        work: Object.fromEntries(threads.map(t => [t.id, []])),
    };
}
const row = (
    threadId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'] = {},
    turnId = 'live',
): Event => ({ threadId, seq, at: seq, turnId, kind, data });
const sample = (output: number, input = 50) => ({
    scope: 'live',
    estimated: true,
    output,
    reported: { input },
});
const receipt = (thread: string) => ({
    id: uuid(),
    kind: 'worker' as const,
    thread,
    fingerprint: 'sample',
    chars: 6,
    state: 'sending' as const,
    createdAt: 1,
    updatedAt: 1,
});

test('chat paragraphs match Markdown, including transitions to rich text, images and blocked HTML', () => {
    for (const text of [
        '還在組字，請稍候。',
        'Re\u0301ponse  42!',
        '계속 진행합니다',
        '確認しました！',
        'x'.repeat(160000),
        '',
        '  ',
        '    indented',
        '1.',
        '1. next',
        'www.example.invalid',
        'one\ntwo',
        'a\0b',
        'one **two**',
        '<b>blocked</b>',
        '&amp;',
        '[source](src/info.ts)',
        '![diagram](plot.png)',
        '~~~ts\nconst n = 1\n~~~',
    ]) {
        const props = { thread: 't', reply: 'm', workspace: 'fixture', text };
        expect(renderToStaticMarkup(createElement(MessageText, props))).toBe(
            renderToStaticMarkup(createElement(Markdown, props)),
        );
    }
});

test('cold replay reads a journal once, recovers work and receipts once and appends at the recovered sequence', () => {
    const root = tempDir(path.resolve('.cache/test/perf3-'));
    const db = new Store(root);
    const { state } = seed(2);
    const [a, b] = state.threads;
    for (const t of state.threads) t.island = db.settings.islands[0].id;
    db.state = { ...state, receipts: [receipt(a.id), { ...receipt(b.id), state: 'queued' }] };
    db.save();
    db.add(a.id, 'live', 'turn.started', {});
    db.add(a.id, 'live', 'work.updated', {
        id: 'job',
        turnId: 'live',
        type: 'command',
        background: true,
        status: 'running',
    });
    db.add(a.id, 'live', 'tool.output', { id: 'job', workOutput: true, text: 'part' });
    db.add(a.id, 'live', 'usage', sample(9));
    db.flushLogs();
    const file = db.file('threads', a.id);
    fs.appendFileSync(file, '{"bad":');
    const probe = vi.spyOn(fs, 'existsSync'),
        read = vi.spyOn(fs, 'readFileSync');
    const next = new Store(root);
    expect(probe.mock.calls.some(([f]) => f === file)).toBe(false);
    expect(read.mock.calls.filter(([f]) => f === file)).toHaveLength(1);
    expect(next.logs[b.id]).toEqual([]);
    expect(next.work[b.id]).toEqual([]);
    expect(next.state.receipts?.map(r => r.state)).toEqual(['uncertain', 'notSent']);
    expect(next.logs[a.id].slice(-4).map(e => e.kind)).toEqual([
        'work.updated',
        'error',
        'turn.ended',
        'activity',
    ]);
    expect(next.work[a.id][0]).toMatchObject({ status: 'lost', outputTail: 'part' });
    expect(next.logs[a.id].at(-2)?.data.status).toBe('interrupted');
    expect(next.add(a.id, 'live', 'usage', { scope: 'final', output: 31 }).seq).toBe(9);
    expect(next.add(b.id, 'new', 'turn.started', {}).seq).toBe(1);
    next.flushLogs();
    const again = new Store(root);
    expect(again.logs[a.id]).toEqual(next.logs[a.id]);
    expect(ledger(again.logs[a.id]).total).toEqual({ output: 31 });
    expect(again.state.receipts).toEqual(next.state.receipts);
    again.flushLogs();
});

test('journal read failures other than missing files never start a new sequence', () => {
    const root = tempDir(path.resolve('.cache/test/perf3-'));
    const db = new Store(root);
    const [a] = seed(1).state.threads;
    db.state.threads.push(a);
    db.save();
    fs.mkdirSync(db.file('threads', a.id));
    expect(() => new Store(root)).toThrow();
});

test('five streams keep immutable prefixes and deliver approval, denial and interruption at their boundaries', () => {
    const s = seed(1000),
        ids = s.state.threads.slice(-5).map(t => t.id);
    for (const id of ids) s.logs[id] = [row(id, 1, 'turn.started')];
    let frame = initialFrame(s);
    const tree = createProjectTrees();
    const first = tree(s, 'p', ids[0], 10);
    const states: string[] = [];
    const pump = new StreamPump(u => {
        frame = advance(frame, u);
        const nodes = tree(frame.snapshot, 'p', ids[0], 10);
        expect(nodes[0]).toBe(first[0]);
        states.push(nodes.at(-1)!.watch.state);
    });
    const last = ids.at(-1)!;
    for (let seq = 2; seq <= 17; seq++)
        for (const id of ids)
            pump.push({
                event:
                    seq % 2
                        ? row(id, seq, 'usage', sample(seq))
                        : row(id, seq, 'message.delta', { text: 'x' }),
            });
    pump.push({ event: row(last, 18, 'approval.requested', { id: 'a', title: 'review' }) });
    expect(states).toEqual(['running', 'approval']);
    pump.push({ event: row(last, 19, 'approval.resolved', { id: 'a', decision: 'deny' }) });
    pump.push({ event: row(last, 20, 'usage', { scope: 'final', output: 12 }) });
    pump.push({ event: row(last, 21, 'turn.ended', { status: 'interrupted' }) });
    expect(states).toEqual(['running', 'approval', 'running', 'running', 'stopped']);
    expect(s.logs[last]).toHaveLength(1);
    expect(first.at(-1)?.watch.state).toBe('running');
    expect(ledger(frame.snapshot.logs[last]).total).toEqual({ output: 12 });
    for (const id of ids)
        expect(frame.snapshot.logs[id].map(e => e.seq)).toEqual(
            Array.from({ length: id === last ? 21 : 17 }, (_, i) => i + 1),
        );
    expect(advance(frame, { stream: frame.snapshot.logs[last] })).toBe(frame);
});

test('sidebar refreshes whole nested branches, selection paths, contact, clock and index inputs like a full tree', () => {
    let s = seed(6);
    const [child, peer, parent, other, root, hidden] = s.state.threads;
    child.delegatedFrom = { thread: parent.id, turn: 'live', depth: 2 };
    parent.council = { id: 'q', origin: root.id };
    hidden.archivedAt = 1;
    s.logs[child.id] = [row(child.id, 1, 'turn.started')];
    const tree = createProjectTrees();
    function check(selected: string, now: number) {
        const nodes = tree(s, 'p', selected, now);
        expect(nodes).toEqual(threadTree(s, 'p', selected, now));
        return nodes;
    }
    const first = check(child.id, 10);
    expect(first.at(-1)?.selectedBelow).toBe(true);
    const next = check(peer.id, 10);
    expect(next.at(-1)?.selectedBelow).toBe(false);
    expect(next[1]).toBe(first[1]);
    check(peer.id, 1001);
    s = { ...s, lastContact: { [child.id]: 2000 } };
    check(peer.id, 2101);
    s = { ...s, waits: { [child.id]: 5000 } };
    check(peer.id, 2101);
    s = apply(s, { event: row(child.id, 2, 'turn.ended', { status: 'completed' }) });
    check(peer.id, 2200);
    s = apply(s, {
        event: row(child.id, 3, 'work.updated', { type: 'subagent', status: 'running', id: 'job' }),
    });
    expect(check(peer.id, 2200).at(-1)?.activeBelow).toBe(true);
    s = {
        ...s,
        busyThreads: [other.id],
        inbox: [
            {
                id: 'a',
                key: 'a',
                thread: peer.id,
                at: 1,
                kind: 'approval',
                title: 'review',
                detail: 'tool',
                state: 'open',
            },
        ],
    };
    expect(check(peer.id, 2200)[0].watch.state).toBe('approval');
    s = {
        ...s,
        inbox: [],
        busyThreads: [],
        state: { ...s.state, receipts: [{ ...receipt(peer.id), state: 'uncertain' }] },
    };
    expect(check(peer.id, 2200)[0].live).toBe(true);
    s = { ...s, state: { ...s.state, pendingRemoval: parent.id } };
    check(child.id, 2300);
    setLanguage('en');
    check(child.id, 2300);
    s = {
        ...s,
        state: {
            ...s.state,
            threads: s.state.threads.map(t => (t === peer ? { ...t, relayTo: other.id } : t)),
        },
    };
    check(peer.id, 2400);
    s = apply(s, { event: row(peer.id, 1, 'activity', { label: 'check' }) });
    check(peer.id, 2500);
});

test('a folded project catches up after another project consumes a removal and receipt change', () => {
    const s = seed(4);
    const [a, b, c, d] = s.state.threads;
    c.project = d.project = 'other';
    const select = createProjectTrees();
    const old = select(s, 'other', c.id, 1);
    const { logs, ...index } = s;
    const next = apply(s, {
        index: {
            ...index,
            state: {
                ...s.state,
                threads: [a, b, d],
                receipts: [{ ...receipt(d.id), state: 'notSent' }],
            },
        },
    });
    select(next, 'p', a.id, 2);
    const visible = select(next, 'other', a.id, 2);
    expect(visible).toEqual(threadTree(next, 'other', a.id, 2));
    expect(visible).toHaveLength(1);
    expect(visible[0].live).toBe(true);
    expect(old[0].selected).toBe(true);
    expect(old[1].live).toBe(false);
    expect(next.logs[c.id]).toBeUndefined();
    expect(next.work?.[c.id]).toBeUndefined();
    expect(logs[c.id]).toEqual([]);
    expect(s.work?.[c.id]).toEqual([]);
});

test('chat meter shares only unchanged official samples; corrections, folds, language and reload use canonical accounting', () => {
    let s = seed(1);
    const id = s.state.threads[0].id;
    const select = createChatMeter();
    const verify = () => {
        const rows = s.logs[id],
            result = select(rows, 'live');
        const { total, turns, context, ctx, live } = ledger(rows);
        expect(result).toEqual({ total, turns, context, ctx, live });
        return result;
    };
    s.logs[id] = [
        row(id, 1, 'turn.started'),
        row(id, 2, 'context', { used: 1234, size: 2048 }),
        row(id, 3, 'usage', sample(1)),
    ];
    const original = verify();
    const msg = { role: 'assistant', text: 'hi', id: 'm' };
    s = apply(s, { stream: [row(id, 4, 'message.delta', msg), row(id, 5, 'usage', sample(2))] });
    const live = verify();
    expect(live.total).toBe(original.total);
    expect(original.live.output).toBe(1);
    expect(live.live.output).toBe(2);
    s = apply(s, { stream: [row(id, 6, 'usage', sample(3, 40)), row(id, 7, 'usage', sample(4, 50))] });
    expect(verify().total).not.toBe(live.total);
    s = apply(s, { event: row(id, 8, 'message.done', msg) });
    expect(s.logs[id].some(e => e.folded)).toBe(true);
    verify();
    setLanguage('de');
    verify();
    s = apply(s, { event: row(id, 9, 'compaction', { after: 44 }) });
    expect(verify().context.used).toBe(44);
    s = apply(s, { event: row(id, 10, 'usage', { scope: 'final', output: 81, costUsd: 0.03 }) });
    s = apply(s, { event: row(id, 11, 'turn.ended', { status: 'completed' }) });
    expect(verify().total).toEqual({ output: 81, costUsd: 0.03 });
    s = apply(s, { event: row(id, 12, 'usage', { scope: 'final', unreported: true }) });
    expect(verify().total).toEqual({});
    s = { ...s, logs: { [id]: [row(id, 1, 'turn.started'), row(id, 12, 'usage', sample(2, 17))] } };
    expect(verify().total).toEqual({ input: 17 });
});

test('forecast skips unrelated island journals but retains live/removed de-duplication and late corrections', () => {
    const s = seed(6);
    const [a, b, c, d, e] = s.state.threads;
    for (const t of s.state.threads)
        s.logs[t.id] = [
            row(t.id, 1, 'turn.started', { effort: 'low' }),
            row(t.id, 2, 'usage', { scope: 'final', output: 20 }),
            row(t.id, 3, 'turn.ended', { status: 'completed' }),
        ];
    const saved = history(s).find(r => r.thread === b.id)!;
    s.removedUsage = [{ ...saved, island: a.island, counts: { output: 9000 } }];
    const clean = { ...s, state: { ...s.state, threads: [a, c, e] }, removedUsage: [] };
    const predict = (snapshot: Snapshot) => forecast(snapshot, a.island, 'low', 'chat');
    const initial = predict(clean);
    const read = vi.fn(() => []);
    Object.defineProperty(s.logs, d.id, { get: read, enumerable: true });
    expect(predict(s)).toBe(initial);
    expect(read).not.toHaveBeenCalled();
    const frame = advance(initialFrame(s), { event: row(e.id, 4, 'usage', { scope: 'final', output: 800 }) });
    expect(frame.forecastRevision).toBe(1);
    expect(predict(frame.snapshot)).not.toBe(initial);
    expect(threadCosts(frame.snapshot, e).money.counts.output).toBe(800);
    expect(predict(s)).toBe(initial);
});
