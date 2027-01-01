import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Claude } from '../../src/main/providers/claude';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { apply } from '../../src/renderer/snapshot';
import { history } from '../../src/shared/history';
import { ledger } from '../../src/shared/ledger';
import { current, fresh } from '../../src/shared/tasks';
import { priorTaskThread, threadMutationLock } from '../../src/shared/thread-lock';
import type { Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

let s: Service;
afterEach(() => {
    s?.close();
    vi.unstubAllEnvs();
});

function setup(provider = 'codex') {
    const root = tempDir(path.resolve('.cache/test/thread-lock-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    let ui: Snapshot | undefined;
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    s = new Service(db, u => {
        if (ui) ui = apply(ui, structuredClone(u));
    });
    taskCatalog(s);
    const island = db.settings.islands.find(i => i.provider === provider)!.id;
    const t = s.thread(s.create(s.project(root), island));
    s.pool.set(s.key(t), { async send() {}, async stop() {}, close() {} });
    ui = structuredClone(s.snapshot());
    const lock = () =>
        threadMutationLock(
            ui!,
            ui!.state.threads.find(x => x.id === t.id)!,
        );
    return { t, lock, view: () => ui! };
}

function failedAssignment() {
    const { t, view } = setup();
    const task = s.taskCommand({
        op: 'create',
        project: t.project,
        title: 'Task',
        goal: 'Fixture',
    }) as string;
    const board = s.tasks.task(task);
    board.autoDispatch = true;
    s.taskCommand({
        op: 'draft',
        task,
        assignments: [{ ...fresh(t.island, 'A'), title: 'A', brief: 'A' }],
    });
    s.taskCommand({ op: 'approve', task });
    const [a] = board.assignments;
    const old = s.thread(current(a)!.thread);
    const run = s.active.get(old.id)!;
    run.n.track({ outputTokens: 17 }, true);
    run.n.set({ ...run.n.counts, output: 17 });
    run.n.end('failed', 'fixture', 'crash');
    const retry = (action: 'continue' | 'redispatch') =>
        s.taskCommand({ op: 'action', task, assignment: a.id, action });
    return { old, a, t, view, retry };
}

test('only a replaced task thread can leave the sidebar; history, usage and its retry survive restart', async () => {
    const { old, a, t, view, retry } = failedAssignment();
    const root = s.db.root;
    const hide = () => s.setThreadInSidebar(old.id, false);
    expect(hide).toThrow();
    retry('continue');
    expect(current(a)?.thread).toBe(old.id);
    expect(hide).toThrow();
    s.active.get(old.id)!.n.end('interrupted');
    expect(hide).toThrow();
    retry('redispatch');
    const replacement = current(a)!.thread;
    expect(replacement).not.toBe(old.id);
    expect(() => s.setThreadInSidebar(replacement, false)).toThrow();
    expect(() => s.setThreadInSidebar(t.id, false)).toThrow();
    expect(() => s.setThreadInSidebar('../escape', false)).toThrow();
    expect(() => s.setThreadInSidebar(old.id, 'false' as never)).toThrow();
    expect(() => s.remove(old.id)).toThrow('TASK_THREAD');
    expect(() => s.archive(old.id, true)).toThrow('TASK_THREAD');
    const before = history(view());
    expect(before.find(row => row.thread === old.id)?.counts?.output).toBe(17);
    const retryRun = s.active.get(replacement)!;
    hide();
    expect(s.active.get(replacement)).toBe(retryRun);
    expect(view().state.threads.find(th => th.id === old.id)?.hiddenAttempt).toBe(a.attempts[1].id);
    expect(old.archivedAt).toBeUndefined();
    expect(history(view())).toEqual(before);
    retryRun.n.end('completed');
    await new Promise(resolve => setImmediate(resolve));
    const saved = structuredClone(a.attempts);
    const usage = history(view());
    s.close();
    s = new Service(new Store(root), () => {});
    expect(s.thread(old.id).hiddenAttempt).toBe(saved[1].id);
    expect(s.tasks.task(a.task).assignments[0].attempts).toEqual(saved);
    expect(history(s.snapshot())).toEqual(usage);
    s.setThreadInSidebar(old.id, true);
    expect(s.thread(old.id).hiddenAttempt).toBeUndefined();
    expect(() => s.remove(old.id)).toThrow('TASK_THREAD');
});

test('the main process rechecks live work, nested approvals and receipts after opening the old thread menu', () => {
    const { old, retry, t } = failedAssignment();
    retry('redispatch');
    const hide = () => s.setThreadInSidebar(old.id, false);
    const reason = () => priorTaskThread(s.snapshot(), old)?.why;
    expect(reason()).toBe('');
    s.preparing.set(old.id, new AbortController());
    expect(hide).toThrow();
    s.preparing.delete(old.id);
    const verification = uuid();
    s.verifier.live.set(verification, { thread: old.id, auto: false });
    expect(hide).toThrow();
    s.verifier.live.delete(verification);
    s.checkpoints.exclusive.add(t.project);
    expect(hide).toThrow();
    s.checkpoints.exclusive.delete(t.project);
    const job = { id: uuid(), type: 'command', background: true, turnId: uuid() };
    s.record(old.id, job.turnId, 'work.updated', { ...job, status: 'running' });
    expect(reason()).toBe('polish.work');
    expect(hide).toThrow();
    s.record(old.id, job.turnId, 'work.updated', { ...job, status: 'lost' });
    t.delegatedFrom = { thread: old.id, turn: job.turnId, depth: 1 };
    s.monitor.add({ kind: 'approval', thread: t.id, key: uuid(), title: 'Approval', detail: '' });
    expect(reason()).toBe('task.awaitingApproval');
    expect(hide).toThrow();
    s.monitor.box.close(i => i.thread === t.id);
    const receipt = { kind: 'worker', source: old.id, thread: t.id, state: 'uncertain' } as const;
    s.deliveries.rows.push({
        ...receipt,
        id: uuid(),
        fingerprint: 'f'.repeat(64),
        chars: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
    expect(reason()).toBe('polish.pending');
    expect(hide).toThrow();
    expect(old.hiddenAttempt).toBeUndefined();
    s.deliveries.action(s.deliveries.rows[0].id, { action: 'dismiss' });
    expect(reason()).toBe('');
    hide();
    expect(old.hiddenAttempt).toBeDefined();
});

test('an unmatched journal entry cannot lock an idle earlier relay segment; an unresolved receipt can', () => {
    const { t, lock, view } = setup();
    s.record(t.id, uuid(), 'turn.started', {});
    expect(ledger(view().logs[t.id]).busy).toBe(true);
    const dest = s.relay(t.id, t.island, 'handoff', t.options);
    s.active.get(dest)!.n.end('interrupted');
    const r = s.deliveries.rows[0];
    expect(lock()).toMatchObject({ why: 'polish.pending', receipt: { id: r.id, state: 'uncertain' } });
    expect(() => s.remove(t.id)).toThrow('DELIVERY_PENDING');
    s.deliveries.action(r.id, { action: 'dismiss' });
    expect(lock().why).toBe('');
    s.remove(t.id);
    expect(view().state.threads.map(x => x.id)).toEqual([dest]);
});

test('a warm Claude reservation locks the thread before turn.started is written', async () => {
    const { t, lock, view } = setup('claude');
    const adapter = new Claude(s.hooks);
    adapter.followup = Promise.resolve();
    adapter.send = async () => {};
    s.pool.set(t.id, adapter);
    s.send(t.id, 'fixture', t.options);
    expect(ledger(view().logs[t.id] ?? []).busy).toBe(false);
    expect(lock().why).toBe('polish.busy');
    await adapter.followup;
    expect(ledger(view().logs[t.id]).busy).toBe(true);
    s.active.get(t.id)!.n.end('completed');
    expect(lock().why).toBe('');
});

test('preparation and a new turn after opening the menu still block removal', () => {
    const { t, lock } = setup();
    s.preparing.set(t.id, new AbortController());
    s.pushIndex();
    expect(lock().why).toBe('polish.busy');
    expect(() => s.archive(t.id, true)).toThrow('THREAD_BUSY');
    s.preparing.delete(t.id);
    s.pushIndex();
    expect(lock().why).toBe('');
    s.send(t.id, 'fixture', t.options);
    expect(() => s.remove(t.id)).toThrow('THREAD_BUSY');
    expect(lock().why).toBe('polish.busy');
    s.active.get(t.id)!.n.end('interrupted');
    expect(lock().why).toBe('');
    s.archive(t.id, true);
    expect(t.archivedAt).toBeDefined();
});

test('a background job can block and release a thread between index updates', () => {
    const { t, lock } = setup();
    const job = { type: 'command', background: true, turnId: uuid(), id: uuid() };
    s.record(t.id, job.turnId, 'work.updated', { ...job, status: 'running' });
    expect(lock()).toMatchObject({ why: 'polish.work', working: 1 });
    expect(() => s.remove(t.id)).toThrow('THREAD_BUSY');
    s.record(t.id, job.turnId, 'work.updated', { ...job, status: 'lost' });
    expect(lock().why).toBe('');
    s.remove(t.id);
});

test('a rejected restore publishes the final unlock after its exclusive checkpoint lock is released', async () => {
    const { t, lock } = setup();
    // Invalid turn: reject inside the real queue before touching any repository.
    const restore = s.checkpoints.restore(t.id, 'invalid', '', []);
    expect(lock().why).toBe('polish.busy');
    expect(() => s.remove(t.id)).toThrow('THREAD_BUSY');
    await expect(restore).rejects.toThrow();
    expect(lock().why).toBe('');
    s.remove(t.id);
});
