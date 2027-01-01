import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { type Endpoint, taskPermission, validate, formalOperation } from '../../src/main/collab-mcp';
import { Codex } from '../../src/main/providers/codex';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { taskAccess } from '../../src/main/task-tools';
import { fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const denied = 'Task tools require an original project conversation';
const queries = ['desktop_status', 'list_tasks', 'task_status', 'task_health', 'task_deliverables'];
let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

async function rpc(ep: Endpoint, method: string, params = {}) {
    const res = await fetch(ep.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + ep.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    expect(res.status).toBe(200);
    const { result } = await res.json();
    if (result.isError) throw Error(result.content[0].text);
    return result;
}
async function call(ep: Endpoint, name: string, args = {}, meta = {}) {
    const result = await rpc(ep, 'tools/call', { name: 'coopland_' + name, arguments: args, _meta: meta });
    return JSON.parse(result.content[0].text);
}
async function catalog(ep: Endpoint) {
    const names: string[] = (await rpc(ep, 'tools/list')).tools.map((t: { name: string }) => t.name);
    return names
        .filter(name => taskPermission(name))
        .map(name => name.slice(9))
        .sort();
}

async function fixture(permission: 'ask' | 'full' = 'ask') {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/r4-core-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const quota = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {});
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async run => {
        run.beforePrompt!();
        run.thread.remote ??= uuid();
        run.remoteTurn = uuid();
        run.collab = await run.getMcp!();
    });
    s = new Service(db, () => {});
    const island = db.settings.islands[0].id;
    s.models[island] = [{ model: 'one', default: true, efforts: ['high'] }];
    const options = { permission, model: 'one', effort: 'high' };
    const project = s.project(root);
    const create = () => s.create(project, island, options);
    const owner = s.thread(create());
    const task = s.tasks.command({
        op: 'fromThread',
        thread: owner.id,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const board = s.tasks.task(task);
    const row = (key: string) => ({
        ...fresh(island, key),
        title: 'Review ' + key,
        brief: 'Synthetic brief',
        model: 'one',
        writeScope: ['src/' + key + '.ts'],
    });
    board.autoDispatch = board.reportToCoordinator = false;
    board.draft = { assignments: [row('A')] };
    s.tasks.command({ op: 'approve', task });
    const endpoint = async (id: string) => (await s.active.get(id)!.getMcp!())!;
    await s.interactive(owner.id, 'Coordinate', options);
    const ep = await endpoint(owner.id);
    const run = s.active.get(owner.id)!;
    const delegate = async () => {
        const id = s.createWorker(owner, island, options, 'Work', run.localTurn!);
        s.send(id, 'Review', options);
        const child = await endpoint(id);
        expect(child.token === ep.token).toBe(false);
        expect(s.work(owner.id)).toContainEqual(expect.objectContaining({ worker: id, status: 'running' }));
        return { id, child, finish: () => s.active.get(id)!.n.end('completed') };
    };
    const snapshot = () => ({
        state: JSON.stringify(db.state),
        disk: fs.readFileSync(path.join(root, 'state.json'), 'utf8'),
        sends: send.mock.calls.length,
        quota: quota.mock.calls.length,
        active: [...s.active.keys()],
    });
    return { owner, run, board, task, ep, delegate, snapshot, endpoint, create, options, island, row };
}

test('same owner endpoint before, during and after delegation', async () => {
    const { ep, delegate, task } = await fixture();
    const probe = async () => {
        expect((await rpc(ep, 'initialize')).serverInfo.name).toBe('coopland');
        try {
            const status = await call(ep, 'task_status', { task, summary: true });
            return status.coordinator ? 'owner' : 'other';
        } catch (e) {
            return (e as Error).message;
        }
    };
    const before = await probe();
    const { finish } = await delegate();
    const during = await probe();
    finish();
    const after = await probe();
    expect({ before, during, after }).toEqual({ before: 'owner', during: 'owner', after: 'owner' });
});

test.each(['ask', 'full'] as const)(
    '%s: only the status subset survives two isolated workers; no side effects',
    async permission => {
        const { owner, ep, task, board, delegate, snapshot, row, endpoint } = await fixture(permission);
        const append = { task, revision: board.planRevision, assignments: [row('B')], requestId: uuid() };
        await call(ep, 'append_task_round', append);
        const { pendingChange } = await call(ep, 'task_status', { task, pending: true });
        const first = await delegate(),
            second = await delegate();
        const before = snapshot();
        const saves = vi.spyOn(s.db, 'save');
        const launch = vi.spyOn(s.tasks, 'launch');
        expect(taskAccess(s, owner)).toBeUndefined();
        expect(await catalog(ep)).toEqual([...queries].sort());
        const current = await endpoint(owner.id);
        for (const name of queries) {
            expect(current.catalog!.split(',')).toContain('coopland_' + name);
            expect(ep.allows!('coopland_' + name)).toBe(true);
        }
        expect(await call(ep, 'desktop_status')).toMatchObject({
            mcp: { status: 'available', source: 'tools/call' },
            computerUse: { status: 'unknown' },
        });
        expect(await call(ep, 'list_tasks')).toMatchObject([{ task, coordinator: true }]);
        expect((await call(ep, 'list_islands'))[0].taskSlots).toMatchObject({ running: 0 });
        expect(await call(ep, 'task_status', { task, page: 1 })).toMatchObject({
            task,
            count: 1,
            assignments: [{ key: 'A', attemptCount: 0 }],
            pendingChange: { state: 'pending_confirmation' },
        });
        expect(await call(ep, 'task_health', { task })).toMatchObject({ task, matchedCount: 1 });
        expect(await call(ep, 'task_deliverables', { task })).toMatchObject({
            task,
            assignments: [{ deliverables: [] }],
        });

        const draft = { task, revision: board.planRevision, requestId: uuid() };
        const assignment = board.assignments[0].id;
        const patch = {
            ...draft,
            proposal: pendingChange.proposal,
            ops: [{ op: 'remove', row: pendingChange.rows[0].row }],
        };
        const round = { ...draft, assignments: [row('C')] };
        const actions = { ...draft, rows: [{ assignment, attempt: null, action: 'stop' }] };
        const attempt = uuid(),
            token = uuid(),
            council = uuid();
        const proposal = {
            question: 'Review',
            seats: [{ island: owner.island }, { island: uuid() }],
            rounds: 1,
        };
        const blocked: Record<string, object> = {
            create_task_draft: {
                title: 'Board',
                goal: 'Review',
                revision: 0,
                requestId: uuid(),
                assignments: [row('A')],
            },
            update_task_draft: round,
            submit_task_draft: draft,
            append_task_round: append,
            update_assignment: { ...draft, assignment, effort: 'high' },
            patch_task_round: patch,
            task_recovery_preview: { task },
            task_events: { task, assignment, attempt },
            task_result: { task, assignment, attempt },
            task_receipt: { task, requestId: append.requestId },
            task_round_preview: round,
            execute_task_round: { ...round, token },
            task_actions_preview: actions,
            execute_task_actions: { ...actions, token },
            request_scope: {
                ...draft,
                assignment,
                attempt,
                paths: ['src/A.ts'],
                minutes: 1,
                reason: 'Review',
            },
            council_status: {},
            council_preview: proposal,
            council_start: { ...proposal, requestId: uuid() },
            council_retry: { council, version: '1', requestId: uuid() },
            council_stop: { council },
            council_result: { council },
            council_handback: { council, round: 1, version: '1' },
        };
        for (const [name, args] of Object.entries(blocked)) {
            const tool = 'coopland_' + name;
            validate(tool, args);
            expect(ep.allows!(tool), name).toBe(false);
            const error =
                formalOperation(tool) || name.startsWith('council_')
                    ? 'operation_rejected'
                    : name === 'request_scope'
                      ? 'No current assignment'
                      : denied;
            await expect(call(ep, name, args), name).rejects.toThrow(error);
        }
        await expect(call(ep, 'patch_task_round', { ...patch, preview: true })).rejects.toThrow(denied);
        await expect(call(ep, 'task_status', { task, pending: true })).rejects.toThrow(
            'Task not found for this coordinator',
        );
        expect(saves).not.toHaveBeenCalled();
        expect(launch).not.toHaveBeenCalled();
        expect(snapshot()).toEqual(before);
        first.finish();
        expect(await catalog(ep)).toEqual([...queries].sort());
        second.finish();
        expect(ep.allows!('coopland_patch_task_round')).toBe(true);
        expect(await call(ep, 'task_receipt', { task, requestId: append.requestId })).toMatchObject({
            state: 'pending_confirmation',
        });
    },
);

test('child, assignment, relay and council cannot use the owner role; project boundaries hold', async () => {
    const { task, ep, owner, run, delegate, board, island, options, create, endpoint, snapshot } =
        await fixture();
    const root = tempDir(path.resolve('.cache/test/r4-other-'));
    const other = s.create(s.project(root), island, options);
    const foreign = s.tasks.command({
        op: 'fromThread',
        thread: other,
        through: 0,
        title: 'Other',
        goal: 'Other',
    });
    const worker = await endpoint(s.tasks.launch(board, board.assignments[0], 'dispatch'));
    const relay = await endpoint(s.relay(create(), island, 'Handoff', options));
    const seat = s.createCouncilThread(owner, uuid(), island, { ...options, permission: 'read' }, 'Seat');
    expect(s.collab.endpoint(seat)).toBeUndefined();
    const { child } = await delegate();
    const before = snapshot();
    const fake = {
        threadId: owner.remote,
        turnId: run.remoteTurn,
        role: 'coordinator',
        project: owner.project,
    };
    for (const caller of [child, worker, relay]) {
        for (const name of queries) {
            expect(caller.allows!('coopland_' + name)).toBe(false);
            await expect(call(caller, name, name.startsWith('task_') ? { task } : {}, fake)).rejects.toThrow(
                denied,
            );
        }
        expect((await call(caller, 'list_islands'))[0]).toMatchObject({ taskSlots: null, waiting: null });
    }
    await expect(call(child, 'task_status', { task, ...fake })).rejects.toThrow('Invalid tool argument');
    expect(await call(ep, 'list_tasks')).toMatchObject([{ task }]);
    for (const name of ['task_status', 'task_health', 'task_deliverables'])
        await expect(call(ep, name, { task: foreign })).rejects.toThrow(denied);
    expect(snapshot()).toEqual(before);
});

test('the project list stays scoped; a different board or an ordinary parent gets no exception', async () => {
    const { ep, delegate, create, endpoint, island, options } = await fixture();
    const other = s.tasks.command({
        op: 'fromThread',
        thread: create(),
        through: 0,
        title: 'Other',
        goal: 'Other',
    });
    expect(await call(ep, 'task_status', { task: other })).toMatchObject({ coordinator: false });
    const { finish } = await delegate();
    expect(await call(ep, 'list_tasks')).toHaveLength(2);
    await expect(call(ep, 'task_status', { task: other })).rejects.toThrow(denied);
    const chat = create();
    const turn = s.send(chat, 'Delegate', options);
    const ordinary = await endpoint(chat);
    const child = s.createWorker(s.thread(chat), island, options, 'Work', turn);
    s.send(child, 'Review', options);
    await endpoint(child);
    await expect(call(ordinary, 'list_tasks')).rejects.toThrow(denied);
    finish();
    expect(await call(ep, 'task_status', { task: other })).toMatchObject({ coordinator: false });
});

test('cached discovery cannot rescue a stale run, a missing link or a non-interactive origin', async () => {
    const { ep, task, owner, run, delegate, board } = await fixture();
    const { id } = await delegate();
    const child = s.thread(id);
    const probe = () => call(ep, 'task_status', { task });
    expect(await probe()).toMatchObject({ task });
    async function rejected(error = denied) {
        expect(ep.allows!('coopland_task_status')).toBe(false);
        await expect(probe()).rejects.toThrow(error);
    }
    for (const key of ['backgroundAuto', 'compact'] as const) {
        const value = run[key];
        run[key] = true;
        await rejected();
        run[key] = value;
    }
    s.collab.coordinationTurns.add(run);
    await rejected();
    s.collab.coordinationTurns.delete(run);
    const from = child.delegatedFrom!;
    child.delegatedFrom = { ...from, turn: uuid() };
    await rejected();
    child.delegatedFrom = from;
    const childRun = s.active.get(id)!;
    const credential = childRun.collab;
    childRun.collab = undefined;
    await rejected();
    childRun.collab = ep;
    await rejected();
    childRun.collab = credential;
    const remote = child.remote;
    child.remote = owner.remote;
    await rejected();
    child.remote = remote;
    board.project = uuid();
    await rejected();
    board.project = owner.project;
    const turn = run.localTurn;
    run.localTurn = uuid();
    await rejected();
    run.localTurn = turn;
    run.dispatching = false;
    await rejected('Request expired');
    run.dispatching = true;
    s.active.set(owner.id, { ...run });
    await rejected();
    s.active.set(owner.id, run);
    run.cancel = true;
    await rejected('No active calling turn');
    run.cancel = false;
    const options = run.options;
    run.options = { ...options, permission: 'read', mode: 'plan' };
    expect(await probe()).toMatchObject({ task });
    expect(ep.allows!('coopland_patch_task_round')).toBe(false);
    run.options = options;
    run.n.end('completed');
    await rejected('No active calling turn');
});

test('Codex approval is not HTTP origin proof: a native child vetoes even mixed traffic', async () => {
    const { ep, task, owner, run, delegate, snapshot } = await fixture();
    const codex = s.pool.get(s.key(owner)) as Codex;
    const write = vi.fn();
    codex.wire = { write, close: vi.fn() } as unknown as NonNullable<Codex['wire']>;
    codex.live.set(owner.id, run);
    codex.byRemote.set(owner.remote!, owner.id);
    const ask = (threadId: string, turnId: string) => {
        codex.message({
            id: 1,
            method: 'mcpServer/elicitation/request',
            params: {
                threadId,
                turnId,
                serverName: 'coopland',
                mode: 'form',
                requestedSchema: { type: 'object' },
                _meta: {
                    codex_approval_kind: 'mcp_tool_call',
                    tool_name: 'coopland_task_status',
                    tool_params: { task },
                },
            },
        });
        return write.mock.calls.at(-1)![1].result.action;
    };
    await delegate();
    expect(ask(owner.remote!, run.remoteTurn!)).toBe('accept');
    expect(ask(owner.remote!, uuid())).toBe('decline');
    const threadId = uuid(),
        turnId = uuid();
    codex.message({
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, rootTurnId: run.remoteTurn } },
    });
    const before = snapshot();
    expect(ask(threadId, turnId)).toBe('decline');
    expect(ask(owner.remote!, run.remoteTurn!)).toBe('decline');
    expect(await catalog(ep)).toEqual([]);
    const claims = { threadId: owner.remote, turnId: run.remoteTurn, role: 'coordinator' };
    for (const name of queries)
        await expect(call(ep, name, name.startsWith('task_') ? { task } : {}, claims)).rejects.toThrow(
            denied,
        );
    expect((await call(ep, 'list_islands'))[0].taskSlots).toBeNull();
    expect(snapshot()).toEqual(before);
    codex.message({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed' } },
    });
    expect(await call(ep, 'task_status', { task })).toMatchObject({ task });
});
