import { expect, test } from 'vitest';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Service } from '../../src/main/service';
import { defaults } from '../../src/main/store';
import { taskEvidence } from '../../src/main/task-health';
import { taskTurn } from '../../src/main/task-observation';
import { taskFailure } from '../../src/main/task-recovery';
import { advance, initialFrame } from '../../src/renderer/perf/history';
import { view } from '../../src/renderer/view';
import { history } from '../../src/shared/history';
import { ledger, rate } from '../../src/shared/ledger';
import {
    appendLog,
    floatSnapshot,
    packSnapshot,
    replayEstimates,
    unpackSnapshot,
} from '../../src/shared/log-memory';
import { fresh, taskThreadLog, type Assignment, type Task } from '../../src/shared/tasks';
import { timelineDetail } from '../../src/shared/timeline-detail';
import type { Event, Snapshot } from '../../src/shared/types';
import { watch } from '../../src/shared/watch';

function snapshot(rows: Event[]): Snapshot {
    const settings = defaults();
    return {
        settings,
        state: {
            threads: [
                {
                    id: 't',
                    project: 'p',
                    title: 'Test',
                    island: settings.islands[0].id,
                    options: { model: '', permission: 'ask', effort: 'low' },
                },
            ],
            projects: [{ id: 'p', name: 'Test', path: 'fixture' }],
            tasks: [],
        },
        logs: { t: rows },
        inbox: [],
        waits: {},
        models: {},
        minuteMs: 60000,
    };
}
function journal() {
    const rows: Event[] = [];
    const add = (kind: Event['kind'], data: Event['data'] = {}) => {
        const seq = rows.length * 3 + 1;
        rows.push({ threadId: 't', turnId: 'u', seq, at: seq * 50, kind, data });
    };
    return { add, rows };
}
function replay(rows: Event[]) {
    const compact: Event[] = [];
    for (const e of rows) appendLog(compact, e);
    return compact;
}
const estimate = (output: number) => ({
    estimated: true,
    scope: 'live',
    source: 'estimate',
    output,
    reported: { input: 8, output: 2 },
});

test('only a closed turn compacts; snapshot, live apply, receipt, rate, timeline and progress agree', () => {
    const { rows, add } = journal();
    add('turn.started');
    add('context', { used: 300 });
    for (let i = 1; i <= 128; i++) {
        add('reasoning.delta', { count: (i % 4) + 1 });
        add('usage', { ...estimate(2), reasoning: i });
    }
    rows[26].at += 16000; // A pause inside the run, followed by a backwards clock step.
    add('compaction', { after: 80 });
    for (let i = 3; i < 131; i++) add('usage', estimate(i));
    add('usage', { scope: 'final', input: 8, output: 140, costUsd: 0.2 });
    const active = replay(rows);
    expect(active).toStrictEqual(rows);
    const before = initialFrame(snapshot(active));
    add('turn.ended', { status: 'completed' });
    add('usage', { scope: 'final', input: 9, output: 149, costUsd: 0.23 });
    const after = advance(before, { stream: rows.slice(-2) });
    expect(before.snapshot.logs.t).toStrictEqual(rows.slice(0, -2));
    const compact = replay(rows);
    expect(compact.length).toBeLessThan(20);
    expect(after.snapshot.logs.t).toStrictEqual(compact);
    expect(advance(after, { stream: rows })).toBe(after);
    const boot = unpackSnapshot(structuredClone(packSnapshot(after.snapshot)));
    for (const s of [boot, structuredClone(floatSnapshot(boot))]) {
        const log = s.logs.t;
        expect([...replayEstimates(log)]).toStrictEqual(rows);
        expect(ledger(log)).toEqual(ledger(rows));
        expect(history(s)).toEqual(history({ ...s, logs: { t: rows } }));
        expect(watch(log, 90000, 60000, false)).toEqual(watch(rows, 90000, 60000, false));
        const detail = (t: Event[]) => timelineDetail({ t }, [{ thread: 't', turns: ['u'] }], new Set());
        expect(detail(log)).toEqual(detail(rows));
        for (const now of [61000, 88200, 112000, 118700, 120000]) {
            expect(rate(ledger(log), now)).toBe(rate(ledger(rows), now));
            expect(view(log, now)).toEqual(view(rows, now));
        }
    }
});

test('real normalized deltas retain final text and no-estimate buckets across promotion and interruption', () => {
    const { rows, add } = journal();
    const n = new Normalizer(add, 'i');
    n.start('test');
    for (let i = 0; i < 128; i++) n.delta('id', 'abc', true);
    for (let i = 0; i < 128; i++) n.delta('id', 'abc');
    add('message.done', { id: 'id', role: 'assistant', text: 'abc'.repeat(128) });
    n.end('interrupted');
    const last = rows.at(-1)!.seq;
    const next = rows.map(e => ({ ...e, turnId: 'next', seq: e.seq + last }));
    const full = [...rows, ...next];
    const compact = replay(full);
    expect(compact.length).toBeLessThan(36);
    expect(view(compact, 90000)).toEqual(view(full, 90000));
    expect(ledger(compact)).toEqual(ledger(full));
    const task = { coordinator: { thread: 't', afterSeq: last } } as Task;
    expect(ledger(taskThreadLog(task, 't', compact))).toEqual(ledger(next));
    expect(floatSnapshot(snapshot(compact)).logs.t).toStrictEqual(replay(next));
    expect([...replayEstimates(compact)].filter(e => e.kind === 'usage')).toStrictEqual(
        full.filter(e => e.kind === 'usage'),
    );
});

test('legacy, malformed, priced, parent, changed reports and future fields stay lossless', () => {
    const { rows, add } = journal();
    add('turn.started');
    for (const data of [
        { estimated: true, scope: 'live', output: 12 },
        { ...estimate(12), parent: 'child' },
        { ...estimate(12), reported: { input: 9 } },
        { ...estimate(12), reported: { costUsd: 0.4 } },
        { ...estimate(12), reported: null },
        { ...estimate(12), costEstimated: true },
        { ...estimate(12), unreported: true },
        { ...estimate(12), future: 'field' },
        { ...estimate(12), output: 'invalid' },
        { ...estimate(12), scope: 'final' },
    ]) {
        for (let i = 0; i < 7; i++) add('usage', i === 3 ? data : estimate(i + 9));
    }
    add('reasoning.delta', { count: 2, text: 'legacy' });
    add('usage', estimate(20));
    add('turn.ended', { status: 'failed' });
    expect([...replayEstimates(replay(rows))]).toStrictEqual(rows);
    rows.at(-1)!.turnId = 'other';
    expect(replay(rows)).toStrictEqual(rows);
});

test('task_events pages and progress retain exact interior sequence IDs even without a final report', () => {
    const { rows, add } = journal();
    add('turn.started');
    for (let i = 0; i < 72; i++) add('usage', estimate(Math.min(i, 36)));
    add('turn.ended', { status: 'interrupted' });
    const compact = replay(rows);
    expect(compact.some(e => e.seq === rows[37].seq)).toBe(false);
    const s = snapshot(compact),
        th = s.state.threads[0];
    th.task = 'board';
    th.assignment = 'a';
    const a: Assignment = {
        ...fresh(th.island),
        id: 'a',
        task: 'board',
        attempts: [
            {
                id: 'attempt',
                n: 1,
                kind: 'dispatch',
                startedAt: 1,
                thread: th.id,
                turns: ['u'],
                status: 'stopped',
            },
        ],
    };
    const task: Task = {
        id: 'board',
        project: 'p',
        phase: 'active',
        assignments: [a],
        title: 'Test',
        goal: 'Test',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 1,
        createdAt: 1,
    };
    s.state.tasks.push(task);
    const service = {
        db: s,
        tasks: { assignment: () => a },
        active: new Map(),
        work: () => [],
        monitor: { waits: {}, lastContact: {}, minute: 60000 },
    } as unknown as Service;
    const page = (afterSeq: number) =>
        taskEvidence(service, task, 'task_events', {
            assignment: 'a',
            attempt: 'attempt',
            afterSeq,
            limit: 5,
        });
    expect(page(rows[31].seq)).toMatchObject({
        more: true,
        next: rows[36].seq,
        events: rows.slice(32, 37).map(e => ({ kind: 'usage', seq: e.seq, at: e.at, turn: 'u' })),
    });
    expect(taskTurn(service, th, 'u', 99000)).toMatchObject({
        lastProgressKind: 'usage',
        lastProgressAt: rows[37].at,
    });
    expect(taskFailure(compact, 'u', 'interrupted', true)).toEqual(
        taskFailure(rows, 'u', 'interrupted', true),
    );
});
