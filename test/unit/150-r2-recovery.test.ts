import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { current, fresh, status, type Input } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function interrupted(scopes: string[][] = [[], [], []], peer: Partial<Input> = {}, shared = false) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/150-r2-rec-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const slots: number[] = [];
    let db: Store;
    const send = async (run: Run) => {
        run.beforePrompt?.();
        run.thread.remote ??= uuid();
        run.fixtureHold = true;
        runs.push(run);
        const board = db.state.tasks.find(t => t.id === run.thread.task)!;
        slots.push(board.assignments.filter(a => current(a)?.status === 'running').length);
    };
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    const open = () => {
        db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        return (service = new Service(db, () => {}));
    };
    const s = open();
    const [other, native] = s.db.settings.islands;
    const island = native.id;
    // Recovery drains accepted intents during startup; supply the same live
    // high-capable catalog on disk, not just after the constructor returns.
    taskCatalog(s);
    for (const i of [other, native]) s.hooks.models(i.id, s.models[i.id]);
    const board = (assignments: Input[]) => {
        const task = s.taskCommand({
            op: 'create',
            project: s.project(dir),
            title: 'Test',
            goal: 'Test',
        }) as string;
        const t = s.tasks.task(task);
        t.reportToCoordinator = false;
        t.maxParallel = 2;
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return t;
    };
    const row = (key: string, writeScope: string[]): Input => ({
        ...fresh((key === 'B' && !shared) || key === 'W' ? other.id : island, key),
        title: key,
        brief: key,
        writeScope,
    });
    const t = board([row('A', scopes[0]), { ...row('B', scopes[1]), ...peer }, row('C', scopes[2])]);
    const [a, b, c] = t.assignments;
    const order = () => runs.map(r => [a, b, c].find(x => x.id === r.thread.assignment)?.key ?? 'W');
    expect(order()).toEqual(['A', 'B']);
    runs[0].n.emit('message.delta', { role: 'assistant', id: 'part', text: 'partial' });
    runs[0].n.end('failed', '401 Authentication required', 'auth');
    await flush();
    expect(s.tasks.recovery.held(island)).toBe(true);
    expect(order()).toEqual(['A', 'B']);
    const preview = () => service.tasks.recovery.preview({ island });
    const confirm = (token = preview().token) => service.tasks.recovery.confirm({ token, confirmed: true });
    const reopen = () => {
        service.close();
        return open().tasks.task(t.id);
    };
    const writer = (paths: string[]) => board([row('W', paths)]);
    return { s, t, a, b, c, island, runs, slots, order, preview, confirm, reopen, writer };
}

test.each([
    { name: 'original ask cohort', paths: [[], [], []] },
    { name: 'disjoint files', paths: [['a.ts'], ['b.ts'], ['c.ts']] },
])('login admits A and C, sends A first and consumes each once: $name', async ({ paths }) => {
    const { s, t, a, c, island, runs, slots, order, preview, confirm } = await interrupted(paths);
    const p = preview();
    const accepted = confirm(p.token);
    expect({
        preview: p.rows.map(r => [r.action, r.blocked]),
        accepted: accepted.map(id => t.assignments.find(x => x.id === id)?.key),
        order: order(),
        attempts: t.assignments.map(x => x.attempts.length),
        held: s.tasks.recovery.held(island),
    }).toEqual({
        preview: [
            ['continue', undefined],
            ['dispatch', undefined],
        ],
        accepted: ['A', 'C'],
        order: ['A', 'B', 'A'],
        attempts: [2, 1, 0],
        held: false,
    });
    expect(current(a)).toMatchObject({ kind: 'continue', thread: runs[0].thread.id });
    expect(status(t, c)).toBe('queued');
    expect(() => confirm(p.token)).toThrow();
    runs[1].n.end('completed');
    await flush();
    s.tasks.advance(t);
    s.tasks.scope.refreshAll();
    expect(order()).toEqual(['A', 'B', 'A', 'C']);
    expect(slots).toEqual([1, 2, 2, 2]);
    expect(t.assignments.map(x => x.attempts.length)).toEqual([2, 1, 1]);
    expect(preview().rows).toEqual([]);
});

test.each([
    { name: 'explicit overlap', paths: [['src/a.ts'], ['src/'], ['c.ts']] },
    { name: 'unbounded vs explicit', paths: [[], ['src/'], []] },
    { name: 'explicit vs unbounded', paths: [['src/'], [], ['c.ts']] },
    { name: 'full access without paths', paths: [[], [], []], peer: { permission: 'full' as const } },
])('a skipped login is not dispatch consent: $name', async ({ paths, peer }) => {
    const { s, t, a, c, island, preview, confirm, runs, order } = await interrupted(paths, peer);
    const p = preview();
    expect(p.rows.map(x => x.blocked)).toEqual(['busy', 'busy']);
    expect(confirm(p.token)).toEqual([]);
    expect(s.tasks.recovery.held(island)).toBe(true);
    expect(() => confirm(p.token)).toThrow();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B']);
    runs[1].n.end('completed');
    await flush();
    expect(order()).toEqual(['A', 'B']);
    expect(confirm()).toEqual([a.id, c.id]);
    expect(runs[2].thread.id).toBe(runs[0].thread.id);
    runs[2].n.end('completed');
    await flush();
    expect(order()).toEqual(['A', 'B', 'A', 'C']);
});

test('a later writer delays the accepted continuation and its queue across repeated drains', async () => {
    const { s, t, a, c, confirm, runs, order, writer } = await interrupted([
        ['src/a.ts'],
        ['b.ts'],
        ['c.ts'],
    ]);
    t.maxParallel = 1;
    expect(confirm()).toEqual([a.id, c.id]);
    expect(a.recovery?.row.action).toBe('continue');
    writer(['src/']);
    runs[1].n.end('completed');
    await flush();
    for (let i = 0; i < 3; i++) {
        s.tasks.advance(t);
        s.tasks.scope.refreshAll();
    }
    expect(order()).toEqual(['A', 'B', 'W']);
    expect(t.assignments.map(x => x.attempts.length)).toEqual([1, 1, 0]);
    expect(a.recovery?.stale).toBeFalsy();
    runs[2].n.end('completed');
    await flush();
    expect(order()).toEqual(['A', 'B', 'W', 'A']);
    expect(runs[3].thread.id).toBe(runs[0].thread.id);
    runs[3].n.end('completed');
    await flush();
    s.tasks.scope.refreshAll();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B', 'W', 'A', 'C']);
});

test('same-file cold reservation cannot deadlock A or run concurrently with it', async () => {
    const { s, t, a, c, confirm, runs, order } = await interrupted([['src/'], ['b.ts'], ['src/a.ts']]);
    expect(confirm()).toEqual([a.id, c.id]);
    runs[1].n.end('completed');
    await flush();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B', 'A']);
    expect(status(t, c)).toBe('queued');
    runs[2].n.end('completed');
    await flush();
    expect(order()).toEqual(['A', 'B', 'A', 'C']);
});

test('partial admission keeps a skipped cold row out of ordinary dispatch even after reopen', async () => {
    const { s, t, a, c, preview, confirm, runs, order, reopen } = await interrupted([
        ['a.ts'],
        ['src/'],
        ['src/c.ts'],
    ]);
    expect(preview().rows.map(x => x.blocked)).toEqual([undefined, 'busy']);
    expect(confirm()).toEqual([a.id]);
    expect(status(t, c)).toBe('stale');
    runs[1].n.end('completed');
    runs[2].n.end('completed');
    await flush();
    s.tasks.advance(t);
    const restored = reopen();
    service.tasks.advance(restored);
    expect(order()).toEqual(['A', 'B', 'A']);
    const check = service.tasks.recovery.preview({ island: c.island, assignments: [c.id] });
    expect(confirm(check.token)).toEqual([c.id]);
    expect(order()).toEqual(['A', 'B', 'A', 'C']);
});

test('unbounded workers in a different task cannot join the original ask cohort', async () => {
    const { writer, order, preview, confirm, runs, a, c } = await interrupted();
    const before = preview();
    writer([]);
    expect(() => confirm(before.token)).toThrow();
    expect(preview().rows.map(x => x.blocked)).toEqual(['busy', 'busy']);
    expect(confirm()).toEqual([]);
    expect(order()).toEqual(['A', 'B', 'W']);
    runs[2].n.end('completed');
    await flush();
    expect(confirm()).toEqual([a.id, c.id]);
    expect(order()).toEqual(['A', 'B', 'W', 'A']);
});

test('a new unbounded attempt on the same board has no prior concurrency with A', async () => {
    const { s, t, a, b, runs, order, preview, confirm } = await interrupted();
    runs[1].n.end('failed', 'work failed');
    await flush();
    vi.spyOn(Date, 'now').mockReturnValue(current(a)!.endedAt! + 1000);
    s.taskCommand({ op: 'action', task: t.id, assignment: b.id, action: 'redispatch' });
    expect(preview().rows.map(x => x.blocked)).toEqual(['busy', 'busy']);
    expect(confirm()).toEqual([]);
    expect(order()).toEqual(['A', 'B', 'B']);
});

test('confirmed unsent intents survive restart; a revoked cold row stays stopped', async () => {
    const { s, t, a, c, confirm, order, runs, reopen, preview } = await interrupted([
        ['a.ts'],
        ['b.ts'],
        ['c.ts'],
    ]);
    t.maxParallel = 1;
    expect(confirm()).toEqual([a.id, c.id]);
    s.taskCommand({
        op: 'queue',
        action: 'revokeRecovery',
        task: t.id,
        assignment: c.id,
        revision: c.recovery!.revision,
    });
    const restored = reopen();
    await flush();
    expect(order()).toEqual(['A', 'B', 'A']);
    expect(runs[2].thread.id).toBe(runs[0].thread.id);
    runs[2].n.end('completed');
    await flush();
    service.tasks.advance(restored);
    expect(preview().rows).toEqual([]);
    expect(current(restored.assignments[2])).toMatchObject({ status: 'stopped', stopRequested: true });
    expect(order()).toEqual(['A', 'B', 'A']);
});

test('a pending receipt is not cleared by login or individual uncertainty consent', async () => {
    const { s, a, t, order, preview, island } = await interrupted();
    const now = Date.now();
    s.deliveries.rows.push({
        id: uuid(),
        kind: 'relay',
        thread: current(a)!.thread,
        task: t.id,
        state: 'uncertain',
        fingerprint: 'fixture',
        chars: 1,
        createdAt: now,
        updatedAt: now,
    });
    const p = preview();
    expect(p.rows.map(x => x.blocked)).toEqual(['receipt', 'busy']);
    expect(s.tasks.recovery.confirm({ token: p.token, confirmed: true, uncertain: [a.id] })).toEqual([]);
    s.tasks.advance(t);
    expect(s.tasks.recovery.held(island)).toBe(true);
    expect(s.deliveries.rows[0].state).toBe('uncertain');
    expect(order()).toEqual(['A', 'B']);
});

test('quota hold after admission keeps both attempts queued until release', async () => {
    const { s, t, a, c, island, confirm, order, runs } = await interrupted([['a.ts'], ['b.ts'], ['c.ts']]);
    t.maxParallel = 1;
    expect(confirm()).toEqual([a.id, c.id]);
    const held = vi.spyOn(s.limits, 'executionHeld').mockImplementation(id => id === island);
    runs[1].n.end('completed');
    await flush();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B']);
    held.mockRestore();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B', 'A']);
});

test('a nested drain during cold thread creation cannot consume the same intent twice', async () => {
    const { s, t, a, c, confirm, order, runs, slots } = await interrupted();
    expect(confirm()).toEqual([a.id, c.id]);
    const create = s.create.bind(s);
    const nested = vi.spyOn(s, 'create').mockImplementationOnce((...args) => {
        const id = create(...args);
        s.tasks.advance(t);
        return id;
    });
    runs[1].n.end('completed');
    await flush();
    expect(nested).toHaveBeenCalledTimes(1);
    expect(order()).toEqual(['A', 'B', 'A', 'C']);
    expect(c.attempts).toHaveLength(1);
    expect(Math.max(...slots)).toBe(2);
});

test('two interrupted writers in one login queue serialize instead of reserving against each other', async () => {
    const { a, b, c, runs, confirm, order } = await interrupted([['src/'], ['src/b.ts'], ['c.ts']], {}, true);
    runs[1].n.emit('message.delta', { role: 'assistant', id: 'part', text: 'partial' });
    runs[1].n.end('failed', '401 Authentication required', 'auth');
    await flush();
    expect(confirm()).toEqual([a.id, b.id, c.id]);
    expect(order()).toEqual(['A', 'B', 'A']);
    runs[2].n.end('completed');
    await flush();
    expect(order()).toEqual(['A', 'B', 'A', 'B', 'C']);
    expect(runs[3].thread.id).toBe(runs[1].thread.id);
});

test('a budget-exhausted A cannot restart or be overtaken by C', async () => {
    const { s, t, a, c, runs, confirm, order } = await interrupted();
    s.db.settings.budgetAction = 'stop';
    a.budget = 5000;
    const r = current(a)!;
    s.db.add(r.thread, r.turns.at(-1), 'usage', { scope: 'final', input: 5001, source: 'cli-final' });
    expect(s.limits.exhausted(t, a)).toBe(true);
    expect(confirm()).toEqual([a.id, c.id]);
    runs[1].n.end('completed');
    await flush();
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B']);
    expect(a.recovery?.row.action).toBe('continue');
    expect(c.attempts).toHaveLength(0);
});

test('skipping an uncertain attempt is not permission to send the cold row', async () => {
    const { s, a, c, t, preview, confirm, order } = await interrupted();
    current(a)!.failure!.progress = 'unknown';
    expect(confirm()).toEqual([]);
    s.tasks.advance(t);
    expect(order()).toEqual(['A', 'B']);
    const { token } = preview();
    expect(s.tasks.recovery.confirm({ token, confirmed: true, uncertain: [a.id] })).toEqual([a.id, c.id]);
    expect(order()).toEqual(['A', 'B', 'A']);
});
