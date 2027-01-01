import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { roundAccess } from '../../src/shared/task-access';
import { planInput } from '../../src/shared/task-plan-blocks';
import { current, fresh, type Assignment, type Command } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
type Change = Extract<Command, { op: 'setRoundAccess' }>;
let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function setup() {
    const root = tempDir(path.resolve('.cache/test/task-access-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = (service = new Service(db, () => {}));
    taskCatalog(s);
    const project = s.project(root),
        island = db.settings.islands[0].id;
    const task = s.taskCommand({ op: 'create', project, title: 'Work', goal: 'Check' }) as string;
    const t = s.tasks.task(task);
    t.phase = 'active';
    t.autoDispatch = t.reportToCoordinator = false;
    const row = (key: string, round = 4): Assignment => ({
        ...fresh(island, key),
        task,
        title: key,
        brief: 'Check',
        round,
        model: 'fixture',
        id: uuid(),
        attempts: [],
    });
    const a = row('02'),
        next = row('04'),
        past = row('old', 3);
    t.assignments = [past, a, next];
    const change = (ids = [a.id], permission: Change['permission'] = 'full'): Change => ({
        op: 'setRoundAccess',
        task,
        signature: roundAccess(t, s.snapshot()).signature,
        ids,
        permission,
        includeStopped: true,
    });
    const stop = () => {
        const th = s.thread(
            s.create(project, island, { model: a.model!, effort: a.effort, permission: a.permission }),
        );
        Object.assign(th, { task, assignment: a.id });
        a.attempts.push({
            id: uuid(),
            thread: th.id,
            startedAt: 5,
            turns: [uuid()],
            kind: 'dispatch',
            n: 1,
            status: 'stopped',
        });
        t.halted = { at: 10, stopped: [a.id] };
        return th;
    };
    return { s, root, task, t, a, next, past, change, stop };
}

test('ask → halt → explicit change → reopen → unhalt: same remote Codex conversation now receives full', async () => {
    const { s, task, t, a, change, root } = setup();
    a.brief = '[[fake:approval]]';
    const id = s.tasks.launch(t, a, 'dispatch');
    await vi.waitFor(() => expect(s.active.get(id)?.approvals.size).toBe(1), { timeout: 10000 });
    const remote = s.thread(id).remote;
    expect(remote).toBeTruthy();
    await s.taskCommand({ op: 'halt', task });
    await vi.waitFor(() => expect(current(a)?.status).toBe('stopped'));
    const before = structuredClone(a.attempts);
    const request = change();
    expect(() => s.taskCommand({ ...request, includeStopped: false })).toThrow();
    s.taskCommand(request);
    expect(s.thread(id).options.permission).toBe('full');
    expect(t.assignments[1]).toMatchObject({ permission: 'full', attempts: before });
    expect(t.halted?.stopped).toEqual([a.id]);
    expect(s.active.size).toBe(0);
    expect(() => s.taskCommand(request)).toThrow();
    s.close();
    const restarted = (service = new Service(new Store(root), () => {}));
    restarted.db.settings.checkpoints.enabled = false;
    expect(restarted.thread(id).options.permission).toBe('full');
    expect(restarted.tasks.task(task).assignments[1].permission).toBe('full');
    expect(restarted.active.size).toBe(0);
    restarted.taskCommand({ op: 'unhalt', task });
    await vi.waitFor(() => expect(restarted.active.has(id)).toBe(false), { timeout: 10000 });
    const calls = fs
        .readFileSync(path.join(root, 'fixture-codex-turns.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(x => JSON.parse(x));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
        threadId: remote,
        sandbox: 'workspaceWrite',
        approvalPolicy: 'untrusted',
    });
    expect(calls[1]).toMatchObject({
        threadId: remote,
        sandbox: 'dangerFullAccess',
        approvalPolicy: 'never',
        model: 'fixture',
        effort: 'high',
    });
});

test('only selected pending/stopped rows change, stale command allowances expire, unrelated drafts and old rounds stay intact', () => {
    const { s, t, a, next, past, change, stop } = setup();
    const th = stop();
    a.allowCommands = current(a)!.id;
    t.codexFast = true;
    const staged = { ...fresh(next.island, 'later'), title: 'Proposal' };
    t.roundDraft = [...t.assignments.map(planInput), staged];
    t.planUndo = { roundDraft: t.roundDraft };
    const request = change([a.id, next.id]);
    s.taskCommand(request);
    expect(t.assignments.map(x => x.permission)).toEqual(['ask', 'full', 'full']);
    expect(t.roundDraft.map(x => x.permission)).toEqual(['ask', 'full', 'full', 'ask']);
    expect(t.planUndo.roundDraft).toEqual(t.roundDraft);
    expect(t.assignments[0]).toBe(past);
    expect(t.assignments[1].allowCommands).toBeUndefined();
    expect(th.options.permission).toBe('full');
    expect(t.codexFast).toBe(true);
    s.taskCommand(change([a.id], 'ask'));
    expect(th.options.permission).toBe('ask');
    expect(t.assignments[2].permission).toBe('full');
    expect(t.halted?.at).toBe(10);
    expect(s.active.size).toBe(0);
});

test('stale UI, replacement attempt, other rounds and invalid batches fail atomically', () => {
    const { s, t, a, next, past, change, stop } = setup();
    const th = stop();
    const request = change([next.id, a.id]);
    current(a)!.id = uuid();
    expect(() => s.taskCommand(request)).toThrow();
    const reselected = change();
    t.halted!.at++;
    expect(() => s.taskCommand(reselected)).toThrow();
    for (const invalid of [
        change([]),
        change([next.id, next.id]),
        change([next.id, past.id]),
        change([a.id, uuid()]),
        { ...change(), permission: 'turbo' } as unknown as Change,
    ])
        expect(() => s.taskCommand(invalid)).toThrow();
    expect(t.assignments.every(x => x.permission === 'ask')).toBe(true);
    expect(th.options.permission).toBe('ask');
    delete t.halted;
    expect(() => s.taskCommand(change())).toThrow();
});

test('completed, active, locked, readonly and in-flight work cannot be promoted by board IPC', () => {
    const { s, t, a, next, change, stop } = setup();
    const th = stop();
    const original = structuredClone(a);
    const rejects = () => {
        expect(() => s.taskCommand(change([next.id, a.id]))).toThrow();
        expect(t.assignments[2].permission).toBe('ask');
        expect(th.options.permission).toBe('ask');
    };
    for (const status of ['running', 'completed', 'failed', 'paused', 'missing'] as const) {
        current(a)!.status = status;
        rejects();
    }
    a.attempts = original.attempts;
    for (const extra of [
        { permission: 'read' },
        { reviewsKey: '04' },
        { doneBy: 'user' },
        { collaboration: {} },
        { recovery: { row: { after: { island: a.island, permission: 'ask' } } } },
    ]) {
        Object.assign(a, extra);
        rejects();
        Reflect.deleteProperty(a, Object.keys(extra)[0]);
        a.permission = 'ask';
    }
    th.workerAccess = 'read';
    rejects();
    delete th.workerAccess;
    th.options.mode = 'plan';
    rejects();
    delete th.options.mode;
    vi.spyOn(s, 'turnInFlight').mockReturnValue(true);
    rejects();
});

test('failed save rolls back assignment, thread, and revision together', () => {
    const { s, t, change, stop } = setup();
    const th = stop();
    const saved = structuredClone({ t, th });
    const request = change();
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('write failed');
    });
    expect(() => s.taskCommand(request)).toThrow('write failed');
    expect({ t, th }).toEqual(saved);
});
