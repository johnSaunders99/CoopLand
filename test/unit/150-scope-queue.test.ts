import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import type { Run } from '../../src/main/providers/types';
import { current, fresh, type Assignment, type Input, type Task } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const flush = async (n = 5) => {
    for (let i = 0; i < n; i++) await new Promise<void>(resolve => setImmediate(resolve));
};
const wait = (ms = 30) => new Promise<void>(resolve => setTimeout(resolve, ms));

let s: Service, t: Task, root: string, extra: string, island: string, now: number, sent: Run[];
const fake = {
    async send(r: Run) {
        sent.push(r);
    },
    async stop(r: Run) {
        if (!r.n.ended) r.n.end('interrupted');
    },
    close() {},
};
const row = (key: string, patch: Partial<Input> = {}): Input => ({
    ...fresh(island, key),
    title: 'Work ' + key,
    brief: 'Patch the parser and run unit checks',
    writeScope: ['src/' + key + '/'],
    ...patch,
});
function board(assignments: Input[], auto = false, project = root) {
    const task = s.tasks.command({
        op: 'create',
        project: s.project(project),
        title: 'Board',
        goal: 'Ship the parser',
        island,
        permission: 'ask',
    }) as string;
    const created = s.tasks.task(task);
    created.autoDispatch = auto;
    created.reportToCoordinator = false;
    created.maxParallel = 3;
    created.draft = { assignments };
    s.tasks.command({ op: 'approve', task });
    return created;
}
function open(patch: Partial<Input> = {}, ...others: Input[]) {
    t = board([row('D12', patch), ...others]);
    const a = t.assignments[0];
    const thread = s.tasks.launch(t, a, 'dispatch');
    return { a, thread, run: s.active.get(thread)! };
}
const worker = (a: Assignment) => s.thread(current(a)!.thread);
const runOf = (a: Assignment) => s.active.get(current(a)!.thread)!;
const ids = () => ({ task: t.id, assignment: t.assignments[0].id, revision: t.planRevision! });
const request = (paths = ['shared/parser.ts'], requestId = 'fix') => {
    const a = t.assignments[0];
    return {
        ...ids(),
        attempt: current(a)!.id,
        requestId,
        reason: 'Parser dependency',
        minutes: 15,
        paths,
    };
};
const submit = (p = request(), which = t.assignments[0]) =>
    s.tasks.scope.request(worker(which), {
        ...p,
        task: t.id,
        assignment: which.id,
        attempt: current(which)!.id,
        revision: t.planRevision!,
    });
const decide = (action: 'approve' | 'reject' | 'revoke', q = t.scopeRequests!.at(-1)!) =>
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: q.assignment,
        revision: t.planRevision!,
        action,
        request: q.id,
    });
const coordinatorRuns = () => sent.filter(r => r.thread.role === 'coordinator');
const coordinatorId = () => t.coordinator!.thread!;
const endCoordinator = async () => {
    const run = s.active.get(coordinatorId());
    if (!run) return;
    run.n.end('completed');
    await flush();
};
async function rpc(e: { url: string; token: string }, args: object) {
    const response = await fetch(e.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'coopland_request_scope', arguments: args },
        }),
    });
    const { result } = await response.json();
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}

beforeEach(() => {
    const dir = tempDir(path.resolve('.cache/test/150-scope-queue-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    now = Math.floor(Date.now() / 1000) * 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    root = path.join(dir, 'project');
    extra = path.join(dir, 'extra');
    fs.mkdirSync(root);
    fs.mkdirSync(extra);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.settings.budgetAction = 'stop';
    db.configure(db.settings);
    island = db.settings.islands[0].id;
    sent = [];
    s = new Service(db, () => {});
    taskCatalog(s);
    s.pool.set(island, fake);
});
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test('coordinator wakes name the exact extra folder by its visible position, not its private root', () => {
    const second = path.join(extra, 'home', 'fixture-opaque', 'other');
    fs.mkdirSync(second, { recursive: true });
    s.setExtraFolders(s.project(root), [extra, second]);
    open();
    const p = request([path.join(second, 'src', 'parser.ts')]);
    const q = submit(p);
    expect(q.paths).toEqual(['extra[2]/src/parser.ts']);
    const [wake] = coordinatorRuns();
    expect(wake.text).toContain(q.paths[0]);
    expect(wake.text).not.toContain('fixture-opaque');
});

test('future downstream reservations stay advisories, wake the coordinator once, and never create attempts', async () => {
    const { a } = open(
        { permission: 'full' },
        row('150-FIX', { dependsOn: ['D12'], writeScope: ['test/unit/collaboration.test.ts'] }),
        row('151-FIX', { dependsOn: ['150-FIX'], writeScope: ['test/unit/'] }),
    );
    const p = request(['test/unit/collaboration.test.ts']);
    const q = submit(p);
    expect(q).toMatchObject({ state: 'pending', approved: false, conflictCount: 0 });
    expect(t.scopeRequests![0].owners).toEqual(t.assignments.slice(1).map(x => x.id));
    expect(q).toMatchObject({ dispatched: false });
    const wakes = coordinatorRuns();
    expect(wakes).toHaveLength(1);
    expect(wakes[0].thread.id).toBe(coordinatorId());
    for (const text of [
        p.paths[0],
        p.reason,
        '150-FIX',
        '"event":"scope_request"',
        '"requests"',
        '"conflicts":[]',
        '"doesNotExist"',
    ])
        expect(wakes[0].text.includes(text)).toBe(text !== '"doesNotExist"');
    expect(wakes[0].text).not.toContain('Patch the parser and run unit checks');
    // Repeating the same request, refreshing, and ticking never duplicate the wake.
    expect(submit(p)).toEqual(q);
    s.tasks.scope.refresh(t);
    s.monitor.tick(now);
    await wait();
    expect(coordinatorRuns()).toHaveLength(1);
    decide('approve');
    expect(t.scopeRequests![0].state).toBe('approved');
    expect(a.attempts).toHaveLength(1);
    for (const b of t.assignments.slice(1)) expect(b.attempts).toHaveLength(0);
    await endCoordinator();
});

test('a real conflict is queued and released by completion without auto-approval or a new attempt', async () => {
    const { a } = open({}, row('PEER', { writeScope: ['shared/'] }));
    const b = t.assignments[1];
    const bThread = s.tasks.launch(t, b, 'dispatch');
    const bRun = s.active.get(bThread)!;
    const p = request();
    const q = submit(p);
    expect(q).toMatchObject({ state: 'pending', approved: false, conflictCount: 1 });
    expect(t.scopeRequests![0].conflicts).toEqual(['PEER']);
    expect(() => decide('approve')).toThrow();
    expect(coordinatorRuns()).toHaveLength(1);
    const wake = coordinatorRuns()[0];
    expect(wake.text).toContain(p.paths[0]);
    expect(wake.text).toContain(p.reason);
    expect(wake.text).toContain('PEER');
    expect(wake.text).toContain('"relation":"parallel"');
    now += 1000;
    bRun.n.end('completed');
    await flush();
    s.tasks.scope.refresh(t);
    const released = t.scopeRequests!.find(x => x.id === q.request)!;
    expect(released.state).toBe('pending');
    expect(released.conflicts).toEqual([]);
    expect(coordinatorRuns()).toHaveLength(1);
    decide('approve');
    expect(t.scopeRequests!.find(x => x.id === q.request)!.state).toBe('approved');
    expect(a.attempts).toHaveLength(1);
    expect(b.attempts).toHaveLength(1);
    await endCoordinator();
});

test('stopping, cancelling and halting a writer release the queued path but the request still awaits a decision', async () => {
    // Same-task stop releases the conflict.
    open({}, row('PEER', { writeScope: ['shared/'] }));
    const b = t.assignments[1];
    s.tasks.launch(t, b, 'dispatch');
    const q1 = submit();
    expect(q1.conflictCount).toBe(1);
    s.taskCommand({ op: 'action', task: t.id, assignment: b.id, action: 'stop' });
    await flush();
    s.tasks.scope.refresh(t);
    expect(t.scopeRequests!.find(x => x.id === q1.request)!.conflicts).toEqual([]);
    expect(t.scopeRequests!.find(x => x.id === q1.request)!.state).toBe('pending');
    expect(b.attempts).toHaveLength(1);
    await endCoordinator();
    s.close();

    // Cross-task halt releases a reservation without approving the request.
    const db = new Store(s.db.root);
    s = new Service(db, () => {});
    taskCatalog(s);
    s.pool.set(island, fake);
    sent = [];
    const project = s.project(root);
    const task1 = s.tasks.command({
        op: 'create',
        project,
        title: 'One',
        goal: 'One',
        island,
        permission: 'ask',
    }) as string;
    const board1 = s.tasks.task(task1);
    board1.autoDispatch = board1.reportToCoordinator = false;
    board1.maxParallel = 3;
    board1.draft = { assignments: [row('D12')] };
    s.tasks.command({ op: 'approve', task: task1 });
    t = board1;
    const a = t.assignments[0];
    s.tasks.launch(t, a, 'dispatch');
    const task2 = s.tasks.command({ op: 'create', project, title: 'Two', goal: 'Two' }) as string;
    const board2 = s.tasks.task(task2);
    board2.autoDispatch = board2.reportToCoordinator = false;
    board2.draft = { assignments: [row('OTHER', { writeScope: ['shared/'] })] };
    s.tasks.command({ op: 'approve', task: task2 });
    s.tasks.launch(board2, board2.assignments[0], 'dispatch');
    const q2 = submit(request(), a);
    expect(q2.conflictCount).toBe(1);
    await s.taskCommand({ op: 'halt', task: task2 });
    await flush();
    s.tasks.scope.refresh(t);
    expect(t.scopeRequests!.find(x => x.id === q2.request)!.conflicts).toEqual([]);
    expect(t.scopeRequests!.find(x => x.id === q2.request)!.state).toBe('pending');
    expect(board2.assignments[0].attempts).toHaveLength(1);
    decide(
        'approve',
        t.scopeRequests!.find(x => x.id === q2.request)!,
    );
    await endCoordinator();
    expect(a.attempts).toHaveLength(1);
});

test('revoking a granted path releases it; a preauthorization is not an active write grant', async () => {
    const { a } = open({}, row('PEER', { writeScope: ['src/PEER/'] }));
    const b = t.assignments[1];
    const bThread = s.tasks.launch(t, b, 'dispatch');
    const bRun = s.active.get(bThread)!;
    const pre = s.tasks.scope.request(worker(b), {
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        attempt: current(b)!.id,
        requestId: 'pre',
        reason: 'Need one helper',
        minutes: 15,
        paths: ['shared/parser.ts'],
    });
    expect(pre).toMatchObject({ state: 'pending', conflictCount: 0 });
    // Approve B's request explicitly, then A asks for the same path.
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        action: 'approve',
        request: pre.request,
    });
    const q = submit();
    expect(q).toMatchObject({ state: 'pending', conflictCount: 1 });
    expect(t.scopeRequests!.find(x => x.id === q.request)!.conflicts).toEqual(['PEER']);
    // Revoke B's grant: B is still running, but no longer owns the requested path.
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        action: 'revoke',
        request: pre.request,
    });
    s.tasks.scope.refresh(t);
    expect(t.scopeRequests!.find(x => x.id === q.request)!.conflicts).toEqual([]);
    expect(t.scopeRequests!.find(x => x.id === q.request)!.state).toBe('pending');
    decide('approve');
    expect(a.attempts).toHaveLength(1);
    expect(b.attempts).toHaveLength(1);
    bRun.n.end('completed');
    await flush();
    await endCoordinator();
});

test('operations conflict ignores forwarded or unused preauthorized paths and releases stopped writers', async () => {
    const { a } = open({}, row('PEER', { writeScope: ['src/PEER/'] }));
    const b = t.assignments[1];
    const bThread = s.tasks.launch(t, b, 'dispatch');
    const bRun = s.active.get(bThread)!;
    const conflict = (writeScope: string[]) =>
        (
            s.operations as unknown as {
                conflict(task: Task, input: Input): boolean;
            }
        ).conflict(t, { ...row('NEW', { writeScope }), brief: 'New work' });
    expect(conflict(['src/D12/'])).toBe(true);
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        action: 'preauthorize',
        attempt: current(b)!.id,
        turn: bRun.localTurn!,
        paths: ['shared/parser.ts'],
    });
    expect(conflict(['shared/parser.ts'])).toBe(false);
    const bReq = s.tasks.scope.request(worker(b), {
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        attempt: current(b)!.id,
        requestId: 'use',
        reason: 'Use the helper',
        minutes: 15,
        paths: ['shared/parser.ts'],
    });
    expect(bReq).toMatchObject({ state: 'approved', automatic: true });
    expect(conflict(['shared/parser.ts'])).toBe(true);
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: b.id,
        revision: t.planRevision!,
        action: 'revoke',
        request: bReq.request,
    });
    expect(conflict(['shared/parser.ts'])).toBe(false);
    s.taskCommand({ op: 'action', task: t.id, assignment: a.id, action: 'stop' });
    await flush();
    expect(conflict(['src/D12/'])).toBe(false);
    bRun.n.end('completed');
    await flush();
    await endCoordinator();
});

test('a busy coordinator queues one deduplicated wake that is delivered after the current turn', async () => {
    const { a } = open({}, row('PEER', { writeScope: ['shared/'] }));
    const busy = s.send(coordinatorId(), 'currently busy', s.thread(coordinatorId()).options);
    expect(busy).toBeTruthy();
    expect(coordinatorRuns()).toHaveLength(1);
    const p = request();
    const q = submit(p);
    expect(q).toMatchObject({ state: 'pending', conflictCount: 1 });
    expect(coordinatorRuns()).toHaveLength(1);
    submit(p); // idempotent replay
    s.tasks.scope.refresh(t);
    await wait(40);
    expect(coordinatorRuns()).toHaveLength(1);
    const busyRun = s.active.get(coordinatorId())!;
    busyRun.n.end('completed');
    await flush();
    await wait(60);
    await flush();
    expect(coordinatorRuns()).toHaveLength(2);
    const wake = coordinatorRuns()[1];
    expect(wake.text).toContain(p.paths[0]);
    expect(wake.text).toContain(p.reason);
    expect(wake.text).toContain('PEER');
    expect(wake.text).toContain(q.request);
    s.tasks.scope.refreshAll();
    s.monitor.tick(now);
    await wait(30);
    expect(coordinatorRuns()).toHaveLength(2);
    expect(a.attempts).toHaveLength(1);
    await endCoordinator();
});

test.each(['reject', 'withdraw'] as const)(
    'a queued wake is cancelled when the request is decided before the coordinator is free: %s',
    async action => {
        const {} = open({}, row('PEER', { writeScope: ['shared/'] }));
        s.send(coordinatorId(), 'currently busy', s.thread(coordinatorId()).options);
        expect(coordinatorRuns()).toHaveLength(1);
        const p = request();
        const q = submit(p);
        expect(q.state).toBe('pending');
        if (action === 'reject') decide('reject');
        else {
            const a = t.assignments[0];
            const withdrawn = s.tasks.scope.request(worker(a), { ...p, withdraw: true });
            expect(withdrawn).toMatchObject({ state: 'revoked', withdrawn: true, approved: false });
        }
        await wait(30);
        s.active.get(coordinatorId())!.n.end('completed');
        await flush();
        await wait(60);
        await flush();
        expect(coordinatorRuns()).toHaveLength(1);
        expect(s.active.has(coordinatorId())).toBe(false);
        expect(t.scopeRequests!.find(x => x.id === q.request)!.state).not.toBe('approved');
    },
);

test('restart preserves a pending queued request and never resends the wake or approves it', async () => {
    open({}, row('PEER', { writeScope: ['shared/'] }));
    const p = request();
    const q = submit(p);
    expect(q).toMatchObject({ state: 'pending', conflictCount: 1 });
    expect(coordinatorRuns()).toHaveLength(1);
    await endCoordinator();
    const dir = s.db.root;
    s.close();
    sent = [];
    s = new Service(new Store(dir), () => {});
    taskCatalog(s);
    s.pool.set(island, fake);
    const restored = s.tasks.task(t.id);
    t = restored;
    expect(t.scopeRequests![0].state).toBe('pending');
    expect(t.scopeRequests![0].conflicts).toEqual(['PEER']);
    expect(s.active.size).toBe(0);
    await flush();
    await wait(40);
    expect(sent).toHaveLength(0);
    expect(t.assignments.map(a => a.attempts.length)).toEqual([1, 0]);
    expect(() => decide('approve')).toThrow();
});

test('reverse conflict release survives reopen and still requires an explicit decision', async () => {
    open({}, row('PEER', { writeScope: ['shared/'] }));
    const b = t.assignments[1];
    s.tasks.launch(t, b, 'dispatch');
    expect(runOf(b).thread.assignment).toBe(b.id);
    const q = submit();
    expect(q.conflictCount).toBe(1);
    await endCoordinator();
    // The conflicting writer stops before the process restarts.
    s.taskCommand({ op: 'action', task: t.id, assignment: b.id, action: 'stop' });
    await flush();
    const dir = s.db.root;
    s.close();
    sent = [];
    s = new Service(new Store(dir), () => {});
    taskCatalog(s);
    s.pool.set(island, fake);
    const restored = s.tasks.task(t.id);
    t = restored;
    const req = t.scopeRequests!.find(x => x.id === q.request)!;
    expect(req.state).toBe('pending');
    expect(req.conflicts).toEqual([]);
    expect(s.active.size).toBe(0);
    expect(sent).toHaveLength(0);
    decide('approve');
    expect(t.scopeRequests!.find(x => x.id === q.request)!.state).toBe('approved');
    expect(t.assignments[0].attempts).toHaveLength(1);
    expect(t.assignments[1].attempts).toHaveLength(1);
});

test('forwarding keeps the original attempt and late handoff recovery dispatches the owner once', async () => {
    t = board([
        row('D12', {
            writeScope: ['src/D12/', 'panel.ts'],
            deliverables: ['panel.ts'],
            brief: 'Write a panel',
        }),
        row('FIX', { writeScope: ['shared/'], dependsOn: ['D12'], brief: 'Update tests' }),
    ]);
    const [a, owner] = t.assignments;
    const thread = s.tasks.launch(t, a, 'dispatch');
    const run = s.active.get(thread)!;
    const p = request(['shared/check.ts'], 'handoff');
    const q = submit(p, a);
    expect(q).toMatchObject({ state: 'pending', conflictCount: 0 });
    expect(t.scopeRequests![0].owners).toEqual([owner.id]);
    expect(coordinatorRuns()).toHaveLength(1);
    const forward = {
        op: 'scope' as const,
        task: t.id,
        assignment: a.id,
        revision: t.planRevision!,
        action: 'forward' as const,
        request: q.request,
        owner: owner.id,
    };
    s.taskCommand(forward);
    expect(t.scopeRequests![0].state).toBe('forwarded');
    expect(a.attempts).toHaveLength(1);
    expect(owner.attempts).toHaveLength(0);
    await endCoordinator();
    now += 1000;
    const file = path.join(root, 'panel.ts');
    fs.writeFileSync(file, 'panel');
    const at = new Date(now - 500);
    fs.utimesSync(file, at, at);
    now += 1000;
    t.autoDispatch = true;
    run.n.end('completed');
    await flush(8);
    expect(current(a)!.status).toBe('completed');
    expect(a.attempts).toEqual([current(a)]);
    expect(a.attempts).toHaveLength(1);
    expect(owner.attempts).toHaveLength(1);
    expect(s.active.get(current(owner)!.thread)!.text).toContain(p.reason);
    expect(coordinatorRuns()).toHaveLength(1);
    s.tasks.advance(t);
    await flush();
    expect(owner.attempts).toHaveLength(1);
    expect(coordinatorRuns()).toHaveLength(1);
    await endCoordinator();
});

test('a released path still blocks a later continuation before the provider write boundary', async () => {
    open({}, row('PEER', { writeScope: ['shared/'] }));
    const a = t.assignments[0];
    const b = t.assignments[1];
    s.tasks.launch(t, b, 'dispatch');
    s.taskCommand({ op: 'action', task: t.id, assignment: b.id, action: 'stop' });
    await flush();
    const q = submit();
    expect(q).toMatchObject({ state: 'pending', conflictCount: 0 });
    decide('approve');
    expect(() => s.tasks.scope.guard(t, b)!()).toThrow();
    expect(() => s.tasks.scope.guard(t, a)!()).not.toThrow();
    expect(t.assignments.map(x => x.attempts.length)).toEqual([1, 1]);
    await endCoordinator();
});

test('a queued recovery waits for the writer and launches once after the conflict releases', async () => {
    // A writer in one task holds the shared folder.
    const task1 = s.tasks.command({
        op: 'create',
        project: s.project(root),
        title: 'Writer',
        goal: 'Write',
    }) as string;
    const writerBoard = s.tasks.task(task1);
    writerBoard.autoDispatch = writerBoard.reportToCoordinator = false;
    writerBoard.draft = { assignments: [row('W', { writeScope: ['shared/'] })] };
    s.tasks.command({ op: 'approve', task: task1 });
    const writer = writerBoard.assignments[0];
    s.tasks.launch(writerBoard, writer, 'dispatch');

    const task2 = s.tasks.command({
        op: 'create',
        project: s.project(root),
        title: 'Recover',
        goal: 'Recover',
    }) as string;
    const recoverBoard = s.tasks.task(task2);
    recoverBoard.autoDispatch = recoverBoard.reportToCoordinator = false;
    recoverBoard.draft = { assignments: [row('R', { writeScope: ['shared/'] })] };
    s.tasks.command({ op: 'approve', task: task2 });
    const r = recoverBoard.assignments[0];
    const recovery = s.tasks.recovery.describe(recoverBoard, r, 'auth', {
        island,
        assignments: [r.id],
    });
    s.tasks.recovery.stage(recoverBoard, r, recovery);
    recoverBoard.autoDispatch = true;
    s.tasks.advance(recoverBoard);
    expect(r.recovery).toBeDefined();
    expect(r.attempts).toHaveLength(0);
    expect(s.active.get(current(writer)!.thread) !== undefined).toBe(true);

    now += 1000;
    runOf(writer).n.end('completed');
    await flush(8);
    expect(r.attempts).toHaveLength(1);
    expect(r.recovery).toBeUndefined();
    expect(s.active.has(current(r)!.thread)).toBe(true);
    s.tasks.advance(recoverBoard);
    s.tasks.scope.refreshAll();
    await flush();
    expect(r.attempts).toHaveLength(1);
    // Nothing in the original task was cancelled or duplicated.
    expect(writer.attempts).toHaveLength(1);
    expect(s.active.get(current(r)!.thread)!.thread.assignment).toBe(r.id);
});
