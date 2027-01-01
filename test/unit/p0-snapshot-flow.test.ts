import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import { approval, type Run } from '../../src/main/providers/types';
import { initialFrame, advance } from '../../src/renderer/perf/history';
import { assignmentUsage, ledger, overview } from '../../src/shared/ledger';
import { fresh } from '../../src/shared/tasks';
import type { Update } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.restoreAllMocks();
});
function setup() {
    const dir = tempDir(path.resolve('.cache/test/p0-snapshot-'));
    const frames: Update[] = [];
    const pump = new StreamPump(
        u => frames.push(structuredClone(u)),
        () => false,
    );
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, pump.push);
    taskCatalog(s);
    services.push(s);
    const parent = s.thread(s.create(s.project(dir), db.settings.islands[0].id));
    const stop = vi.fn(async (r: Run) => r.n.end('interrupted'));
    s.pool.set(s.key(parent), { send: async () => {}, stop, close: () => {} });
    const reset = () => {
        pump.flush();
        frames.length = 0;
        return initialFrame(structuredClone(s.snapshot()));
    };
    return { s, db, parent, stop, frames, reset };
}

test('worker estimates batch without creating duplicate parent updates; progress and boundaries remain immediate', () => {
    const { s, db, parent, frames, reset } = setup();
    const worker = s.thread(s.createWorker(parent, parent.island, parent.options, 'worker', uuid()));
    s.send(worker.id, 'fixture', worker.options);
    const run = s.active.get(worker.id)!;
    run.n.delta('m', 'first');
    const start = reset();
    const last = db.logs[parent.id].at(-1)!;
    for (let i = 0; i < 128; i++) run.n.delta('m', 'x');
    expect(frames).toHaveLength(2);
    expect(db.logs[parent.id].at(-1)).toBe(last);
    expect(frames.reduce(advance, start).snapshot.logs).toEqual(db.logs);
    run.n.known.add('input');
    run.n.set({ ...run.n.counts, input: 17 });
    const card = () => db.logs[parent.id].at(-1)!;
    expect(card().data).toMatchObject({ usage: { total: 17 }, workProgress: { seq: card().seq } });
    expect(frames.at(-1)).toEqual({ event: card() });
    const progress = card().data.workProgress;
    run.n.delta('m', 'still estimating');
    expect(card().seq).toBe(progress.seq);
    approval(run, 'ask', 'read', 'fixture', () => {});
    expect(card().data).toMatchObject({ workerStatus: 'awaiting_approval', workProgress: progress });
    s.decide(worker.id, 'ask', 'deny');
    expect(card().data.workerStatus).toBe('running');
    run.n.end('completed');
    expect(card().data.status).toBe('completed');
    const received = frames.reduce(advance, start).snapshot;
    expect(received.logs).toEqual(db.logs);
    expect(received.work).toEqual(db.work);
});

test.each(['warn', 'stop'] as const)(
    'budgeted estimates still reach the renderer without resending the index: %s',
    action => {
        const { s, db, parent, stop, frames, reset } = setup();
        db.settings.budgetAction = action;
        s.send(parent.id, 'fixture', { ...parent.options, budget: 1000 });
        const run = s.active.get(parent.id)!;
        run.n.known.add('input');
        run.n.set({ ...run.n.counts, input: 1000 });
        run.n.delta('m', 'initial');
        const start = reset();
        for (let i = 0; i < 128; i++) run.n.delta('m', 'word');
        expect(frames.filter(u => 'index' in u)).toHaveLength(0);
        expect(frames).toHaveLength(2);
        const projected = frames.reduce(advance, start).snapshot;
        const live = ledger(projected.logs[parent.id]);
        expect(live.total).toEqual({ input: 1000 });
        expect(live.live.output).toBeGreaterThan(1);
        expect(stop).not.toHaveBeenCalled();
        expect(projected.inbox).toHaveLength(0);
        run.n.set({ ...run.n.counts, input: 1001 });
        expect(stop).toHaveBeenCalledTimes(action === 'stop' ? 1 : 0);
        if (action === 'warn') run.n.end('completed');
        const end = frames.reduce(advance, start).snapshot;
        expect(end.inbox.filter(i => i.kind === 'budget')).toMatchObject([
            { budget: { cap: 1000, used: 1001, scope: 'turn' } },
        ]);
        expect(end.logs).toEqual(db.logs);
        expect(ledger(end.logs[parent.id]).total).toEqual({ input: 1001 });
        expect(s.limits.last(parent)?.data.status).toBe(action === 'stop' ? 'interrupted' : 'completed');
    },
);

test('task cap corrections restore quota wakeups and board totals even when the alert is already known', () => {
    const { s, db, parent, stop, frames, reset } = setup();
    const id = s.taskCommand({
        op: 'create',
        title: 'task',
        goal: 'fixture',
        project: parent.project,
    }) as string;
    const task = s.tasks.task(id);
    task.autoDispatch = false;
    task.maxParallel = 2;
    task.budget = 1000;
    const held = db.settings.islands.find(i => i.provider === 'claude')!.id;
    const assignments = Array.from({ length: 123 }, (_, n) => ({
        ...fresh(n === 1 ? held : parent.island, 'A' + n),
        title: 'A' + n,
        brief: 'fixture',
    }));
    s.taskCommand({ op: 'draft', task: id, assignments });
    s.taskCommand({ op: 'approve', task: id });
    const a = task.assignments[0];
    const thread = s.tasks.launch(task, a, 'dispatch');
    const run = s.active.get(thread)!;
    s.limits.update(held, 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: 100, resets_at: new Date(Date.now() + 60000).toISOString() },
        },
    });
    task.autoDispatch = true;
    s.pushIndex();
    const start = reset();
    expect(start.snapshot.quotaWakeups).toHaveLength(1);
    stop.mockResolvedValue(undefined); // CLI has not yet confirmed the interruption.
    run.n.known.add('input');
    const report = (input: number) => run.n.set({ ...run.n.counts, input });
    report(999);
    for (let i = 0; i < 64; i++) run.n.delta('m', 'word');
    expect(frames.filter(u => 'index' in u)).toHaveLength(0);
    const read = () => frames.reduce(advance, start).snapshot;
    expect(assignmentUsage(a, read()).total).toEqual({ input: 999 });
    report(1001);
    expect(read().quotaWakeups).toHaveLength(0);
    expect(stop).toHaveBeenCalledOnce();
    report(998);
    expect(read().quotaWakeups).toEqual(start.snapshot.quotaWakeups);
    expect(overview(task, read()).at(-1)?.counts).toEqual({ input: 998 });
    report(1002);
    expect(read().quotaWakeups).toHaveLength(0);
    expect(read().inbox.filter(i => i.kind === 'budget')).toHaveLength(1);
    expect(stop).toHaveBeenCalledOnce();
});
