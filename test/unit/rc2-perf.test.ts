import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate as nextPass } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { defaults, Store } from '../../src/main/store';
import { indexChanges, threadChanges } from '../../src/renderer/perf/changes';
import { createDrafts } from '../../src/renderer/perf/drafts';
import { advance, initialFrame, threadCosts } from '../../src/renderer/perf/history';
import { apply } from '../../src/renderer/snapshot';
import { threadTree } from '../../src/renderer/thread-tree';
import { createViewSelector } from '../../src/renderer/view';
import { forecast, history } from '../../src/shared/history';
import { ledger } from '../../src/shared/ledger';
import type { Event, Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

const now = 1700000000000;
const key = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const message = () => ({ id: 'm', role: 'assistant', text: 'x'.repeat(80) });
const usage = (n: number) => ({ scope: 'live', estimated: true, output: n * 20, reported: { input: 50 } });
const row = (
    threadId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'],
    turnId = 'live',
): Event => ({ threadId, turnId, seq, at: now + seq, kind, data });

// Last five logs use PERF1's long seed. Older chats also exercise the checkpoint index.
function seed(count: number, workers = 5): Snapshot {
    const settings = defaults();
    settings.islands.forEach((i, n) => (i.id = key(n)));
    const s: Snapshot = {
        settings,
        logs: {},
        work: {},
        removedUsage: [],
        models: {},
        waits: {},
        inbox: [],
        minuteMs: 60000,
        state: { projects: [{ id: 'p', name: 'fixture', path: 'fixture' }], tasks: [], threads: [] },
    };
    for (let i = 0; i < count; i++) {
        const id = key(100 + i),
            long = i >= count - workers;
        s.state.threads.push({
            id,
            title: id,
            project: 'p',
            island: settings.islands[i % 2].id,
            options: { model: '', effort: 'low', permission: 'ask' },
        });
        const log: Event[] = [];
        const add = (kind: Event['kind'], data: Event['data'], turn?: string) =>
            log.push(row(id, log.length + 1, kind, data, turn));
        for (let j = 0; j < (long ? 250 : 20); j++) {
            const turn = 'turn-' + j;
            add('turn.started', { effort: 'low' }, turn);
            if (!long) add('checkpoint', { phase: 'before' }, turn);
            add('message.done', message(), turn);
            add('usage', { scope: 'final', output: 20 }, turn);
            if (!long) add('checkpoint', { phase: 'after' }, turn);
            add('turn.ended', { status: 'completed' }, turn);
        }
        if (long) {
            add('turn.started', {});
            for (let j = 1; j <= 2000; j++) {
                add('message.delta', message());
                add('usage', usage(j));
            }
        }
        s.logs[id] = log;
    }
    return s;
}

test('background bursts preserve the selected history, draft and before/after points across a late correction', () => {
    const s = seed(3, 0),
        [selected, worker] = s.state.threads;
    worker.delegatedFrom = { thread: selected.id, turn: 'turn-1', depth: 1 };
    const drafts = createDrafts(),
        select = createViewSelector();
    drafts.write(selected.id, 'unsent');
    const view = select(s.logs[selected.id]),
        original = history(s);
    const saved = { ...original[0], thread: 'removed' };
    s.removedUsage = [saved, original[20]];
    const start = initialFrame(s);
    let seq = s.logs[worker.id].at(-1)!.seq;
    const stream = [
        row(worker.id, ++seq, 'turn.started', {}),
        row(worker.id, ++seq, 'message.delta', message()),
        row(worker.id, ++seq, 'usage', usage(1)),
        row(worker.id, ++seq, 'usage', usage(2)),
        row(worker.id, ++seq, 'usage', { scope: 'final', output: 71 }, 'turn-0'),
    ];
    const next = advance(start, { stream: [stream[0], ...stream] });
    expect(next).toEqual(stream.reduce((f, event) => advance(f, { event }), start));
    expect(advance(next, { stream })).toBe(next);
    expect(next.forecastRevision).toBe(1);
    expect(next.changes).toEqual(indexChanges(next.snapshot.logs));
    expect(threadChanges(next.snapshot, selected, next.changes)('turn-1')).toMatchObject({
        busy: true,
        turn: { after: true, last: 11 },
    });
    expect(select(next.snapshot.logs[selected.id])).toBe(view);
    expect(threadTree(next.snapshot, 'p', worker.id, now + 200)[0].selectedBelow).toBe(true);
    expect(drafts.read(selected.id)).toBe('unsent');
    const rows = history(next.snapshot);
    expect(rows).toHaveLength(original.length + 2);
    expect(rows.at(-1)).toBe(saved);
    expect(rows[20]).toMatchObject({ thread: worker.id, turn: 'turn-0', counts: { output: 71 } });
    expect(original[20].counts).toEqual({ output: 20 });
    expect(
        select(next.snapshot.logs[worker.id]).cards.find(c => c.key === 'end:turn-0')?.d.usage.output,
    ).toBe(71);
    expect(select(next.snapshot.logs[selected.id]).cards.map(c => c.key)).toEqual(view.cards.map(c => c.key));
});

test('interleaved tails respect per-thread overlap, work output, folding and slim resets', () => {
    const s = seed(3, 0),
        [a, b, c] = s.state.threads.map(t => t.id);
    const work = { id: 'cmd', type: 'command', turnId: 'live', background: true };
    const first = apply(s, { event: row(a, 121, 'turn.started', {}) });
    const start = apply(first, { event: row(a, 122, 'work.updated', work) });
    const chunk = (n: number) => row(a, n, 'tool.output', { id: 'cmd', text: String(n), workOutput: true });
    const tail = [
        chunk(122),
        row(b, 121, 'reasoning.delta', { count: 1 }),
        chunk(123),
        row(b, 120, 'activity', {}),
        chunk(123),
        row(a, 124, 'message.delta', message()),
        row(b, 122, 'usage', usage(2)),
        chunk(125),
        row('new', 1, 'activity', {}),
    ];
    for (const slim of [true, false]) {
        const batch = apply(start, { stream: tail }, slim);
        expect(batch).toEqual(tail.reduce((prev, event) => apply(prev, { event }, slim), start));
        expect(apply(batch, { stream: tail }, slim)).toBe(batch);
        expect(batch.logs[c]).toBe(start.logs[c]);
        expect(batch.work?.[a][0].outputTail).toBe('123125');
        expect(start.work?.[a][0].outputTail).toBeUndefined();
        const end = [
            row(a, 126, 'message.done', message()),
            row(a, 127, 'turn.ended', { status: 'completed' }),
            row(b, 123, 'turn.started', {}, 'new'),
        ];
        const result = apply(batch, { stream: end }, slim);
        expect(result).toEqual(end.reduce((prev, event) => apply(prev, { event }, slim), batch));
        expect(result.logs[a].at(-2)?.folded).toEqual([124, now + 124]);
        expect(result.logs[b]).toHaveLength(slim ? 1 : 123);
        expect(batch.logs[a].at(-2)?.kind).toBe('message.delta');
    }
});

// Opt-in timing only. Compare identical work, not machine-dependent pass/fail thresholds.
function heap() {
    global.gc?.();
    global.gc?.();
    return process.memoryUsage().heapUsed / 1048576;
}
function stats(ms: number[]) {
    const sorted = [...ms].sort((a, b) => a - b);
    return {
        p50: sorted[Math.ceil(ms.length / 2) - 1],
        p95: sorted[Math.ceil(ms.length * 0.95) - 1],
        sum: ms.reduce((a, b) => a + b, 0),
    };
}
function burst(ids: string[], wave: number) {
    const stream: Event[] = [];
    for (let j = 0; j < 40; j++) {
        const id = ids[j % 5],
            pair = wave * 8 + Math.floor(j / 5);
        stream.push(
            row(id, 5002 + pair * 2, 'message.delta', message()),
            row(id, 5003 + pair * 2, 'usage', usage(2001 + pair)),
        );
    }
    return { stream };
}
function startFrame(s: Snapshot) {
    const before = performance.now();
    const frame = initialFrame(s);
    return { frame, indexMs: performance.now() - before };
}
function measure(count: number, waves: number) {
    const base = heap();
    let { frame, indexMs } = startFrame(seed(count));
    const select = createViewSelector(),
        threads = frame.snapshot.state.threads;
    const open = (n: number) => {
        const s = frame.snapshot,
            t = threads[n];
        select(s.logs[t.id]);
        threadCosts(s, t);
        threadChanges(s, t, frame.changes)('turn-1');
    };
    const tree = (n: number) => threadTree(frame.snapshot, 'p', threads[n].id, now + 10000);
    const t = performance.now();
    open(0);
    tree(0);
    const ready = performance.now();
    forecast(frame.snapshot, threads[0].island, 'low', 'chat');
    const forecastMs = performance.now() - ready;
    const initialMiB = heap() - base;
    const switches: number[] = [],
        panes: number[] = [],
        warm: number[] = [],
        removed: number[] = [];
    for (let i = 1; i <= 24; i++) {
        const n = (i * 37) % (count - 5);
        const start = performance.now();
        open(n);
        panes.push(performance.now() - start);
        tree(n);
        switches.push(performance.now() - start);
    }
    const removedUsage = history(frame.snapshot)
        .slice(0, 20)
        .map(r => ({ ...r, thread: 'gone' }));
    for (let i = 0; i < 24; i++) {
        const a = performance.now();
        history(frame.snapshot);
        warm.push(performance.now() - a);
        const b = performance.now();
        history({ ...frame.snapshot, removedUsage });
        removed.push(performance.now() - b);
    }
    open(0);
    const ids = threads.slice(-5).map(t => t.id);
    const updates: number[] = [],
        ledgers: number[] = [],
        trees: number[] = [],
        totals: number[] = [];
    for (let wave = 0; wave < waves; wave++) {
        const update = burst(ids, wave);
        const start = performance.now();
        frame = advance(frame, update);
        const a = performance.now();
        for (const id of ids) ledger(frame.snapshot.logs[id]);
        const b = performance.now();
        tree(0);
        const end = performance.now();
        updates.push(a - start);
        ledgers.push(b - a);
        trees.push(end - b);
        totals.push(end - start);
    }
    const finalMiB = heap() - base;
    // Continue with only the snapshot/revision path to isolate long-log copying.
    const extended: number[] = [];
    for (let wave = waves; wave < waves * 6; wave++) {
        const update = burst(ids, wave);
        const start = performance.now();
        frame = advance(frame, update);
        extended.push(performance.now() - start);
    }
    for (const id of ids) {
        const log = frame.snapshot.logs[id];
        expect(log.length).toBe(5001 + waves * 6 * 16);
        expect(log.every((e, i) => e.seq === i + 1)).toBe(true);
        expect(ledger(log).live.output).toBe((2000 + waves * 6 * 8) * 20);
        expect(frame.historyKeys[id]).toBe(5003);
    }
    return {
        count,
        waves,
        gc: !!global.gc,
        base,
        initialMiB,
        finalMiB,
        indexMs,
        forecastMs,
        initialMs: indexMs + ready - t + forecastMs,
        pane: stats(panes),
        switch: stats(switches),
        history: stats(warm),
        archived: stats(removed),
        advance: stats(updates),
        ledger: stats(ledgers),
        tree: stats(trees),
        batch: stats(totals),
        extended: stats(extended),
    };
}

// Time real journal recovery separately: Store ends interrupted turns, so that
// recovered snapshot must not replace the still-streaming renderer fixture.
function load(s: Snapshot) {
    const root = tempDir(path.resolve('.cache/test/perf2-'));
    fs.mkdirSync(path.join(root, 'threads'));
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(s.state));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(s.settings));
    for (const [id, log] of Object.entries(s.logs))
        fs.writeFileSync(
            path.join(root, 'threads', id + '.jsonl'),
            log.map(e => JSON.stringify(e)).join('\n') + '\n',
        );
    const start = performance.now();
    const db = new Store(root);
    const elapsed = performance.now() - start;
    for (const [id, log] of Object.entries(s.logs))
        expect(db.logs[id].length).toBe(log.length + (log.at(-1)?.kind === 'usage' ? 2 : 0));
    return elapsed;
}

test.skipIf(process.env.COOPLAND_PERF2 !== '1')(
    'PERF2 renderer replay',
    async () => {
        measure(50, 12);
        for (const count of [100, 500, 1000]) {
            await nextPass();
            console.log('PERF2', JSON.stringify(measure(count, 48)));
        }
        for (const count of [100, 500, 1000]) console.log('STORE', count, load(seed(count)));
    },
    120000,
);
