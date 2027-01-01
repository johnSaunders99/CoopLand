import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { type Endpoint, formalTool, registeredTools, taskPermission } from '../../src/main/collab-mcp';
import { Codex } from '../../src/main/providers/codex';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fresh, type Input } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const patch = 'coopland_patch_task_round';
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
async function call(ep: Endpoint, name: string, args: object) {
    const result = await rpc(ep, 'tools/call', { name, arguments: args });
    return JSON.parse(result.content[0].text);
}
async function catalog(ep: Endpoint, visible: boolean) {
    const names: string[] = (await rpc(ep, 'tools/list')).tools.map((tool: { name: string }) => tool.name);
    expect(names.includes(patch)).toBe(visible);
    expect(ep.allows!(patch)).toBe(visible);
    return names;
}

async function fixture(permission: 'ask' | 'full' = 'ask') {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/150-r3-mcp-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async run => {
        run.beforePrompt!();
        run.thread.remote ??= uuid();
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
    const row = (key: string): Input => ({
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
    await call(ep, 'coopland_append_task_round', {
        task,
        requestId: uuid(),
        revision: board.planRevision,
        assignments: [row('B'), row('C')],
    });
    const { pendingChange } = await call(ep, 'coopland_task_status', { task, pending: true, summary: true });
    expect(pendingChange.patchable).toBe(true);
    const request = (ops: object[]) => ({
        task,
        proposal: pendingChange.proposal,
        requestId: uuid(),
        revision: board.planRevision!,
        ops,
    });
    const edit = request([{ op: 'set', row: pendingChange.rows[0].row, fields: { title: 'Revised' } }]);
    const snapshot = () => ({
        state: JSON.stringify(db.state),
        disk: fs.readFileSync(path.join(root, 'state.json'), 'utf8'),
        sends: send.mock.calls.length,
    });
    return { owner, board, task, ep, island, create, endpoint, options, request, edit, row, snapshot, send };
}

test('the combined registry contains exactly one coordinator-only patch writer', () => {
    expect(registeredTools.filter(tool => tool.name === patch)).toHaveLength(1);
    expect(taskPermission(patch)).toBe('write');
    expect(formalTool(patch)).toBe(true);
});

test('ordinary, assignment and relay callers cannot list or replay a valid coordinator edit', async () => {
    const { ep, create, endpoint, options, island, board, edit, snapshot } = await fixture();
    const ordinary = create();
    await s.interactive(ordinary, 'Plan', options);
    const chat = await endpoint(ordinary);
    const worker = await endpoint(s.tasks.launch(board, board.assignments[0], 'dispatch'));
    // A live subagent suppresses its parent's task tools; keep the ordinary control independent.
    const parent = create();
    const turn = s.send(parent, 'Delegate', options);
    const child = s.createWorker(s.thread(parent), island, options, 'Work', turn);
    s.send(child, 'Review', options);
    const delegated = await endpoint(child);
    const relay = await endpoint(s.relay(create(), island, 'Handoff', options));
    const before = snapshot();
    const saves = vi.spyOn(s.db, 'save');
    const denied = 'Task tools require an original project conversation';
    for (const [caller, retained, reason] of [
        [chat, 'coopland_create_task_draft', 'Task not found for this coordinator'],
        [worker, 'coopland_request_scope', denied],
        [delegated, 'coopland_list_islands', denied],
        [relay, 'coopland_read_source', denied],
    ] as const) {
        expect(await catalog(caller, false)).toContain(retained);
        expect(caller.catalog!.split(',')).not.toContain(patch);
        for (const preview of [true, false])
            await expect(call(caller, patch, { ...edit, preview })).rejects.toThrow(reason);
    }
    expect(saves).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    expect(await catalog(ep, true)).toContain('coopland_task_receipt');
    expect(ep.catalog!.split(',')).toContain(patch);
    expect(await call(ep, patch, edit)).toMatchObject({ state: 'pending_confirmation', dispatched: false });
    expect(saves).toHaveBeenCalledTimes(1);
});

test('a cached owner catalog cannot authorize a tracking, plan, read-only or cancelled turn', async () => {
    const { ep, edit, owner, snapshot } = await fixture();
    const run = s.active.get(owner.id)!;
    await catalog(ep, true);
    const before = snapshot();
    const options = run.options;
    await expect(call(ep, patch, { ...edit, task: uuid() })).rejects.toThrow(
        'Task not found for this coordinator',
    );
    const reservations = vi.spyOn(s.collab.delegations, 'reservations').mockReturnValue(1);
    await catalog(ep, false);
    await expect(call(ep, patch, edit)).rejects.toThrow('Pending worker delegation');
    reservations.mockRestore();
    s.collab.coordinationTurns.add(run);
    await catalog(ep, false);
    await expect(call(ep, patch, edit)).rejects.toThrow('Status only');
    s.collab.coordinationTurns.delete(run);
    for (const change of [{ mode: 'plan' }, { permission: 'read' }] as const) {
        run.options = { ...options, ...change };
        await catalog(ep, false);
        await expect(call(ep, patch, edit)).rejects.toThrow('Read-only turn');
    }
    run.options = options;
    await catalog(ep, true);
    run.cancel = true;
    await catalog(ep, false);
    await expect(call(ep, patch, edit)).rejects.toThrow('No active calling turn');
    expect(snapshot()).toEqual(before);
});

test('full-access owner can propose edits without gaining execution tools; each revision retains its receipt', async () => {
    const { ep, edit, task, board, request, row, owner, send, snapshot } = await fixture('full');
    const names = await catalog(ep, true);
    expect(names).not.toContain('coopland_execute_task_round');
    const before = snapshot();
    expect(await call(ep, patch, { ...edit, preview: true })).toMatchObject({
        state: 'proposed',
        dispatched: false,
    });
    expect(snapshot()).toEqual(before);
    const first = await call(ep, patch, edit);
    expect(first).toMatchObject({
        revision: edit.revision + 1,
        state: 'pending_confirmation',
        dispatched: false,
    });
    const add = request([{ op: 'add', row: row('D') }]);
    const second = await call(ep, patch, add);
    const remove = request([{ op: 'remove', row: second.rows[0] }]);
    const pending = snapshot();
    await expect(call(ep, patch, { ...remove, revision: add.revision })).rejects.toThrow('stale_revision');
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('storage unavailable');
    });
    await expect(call(ep, patch, remove)).rejects.toThrow('save_failed');
    expect(snapshot()).toEqual(pending);
    const third = await call(ep, patch, remove);
    expect(await call(ep, patch, remove)).toEqual(third);
    expect(board.roundDraft!.map(a => a.key)).toEqual(['A', 'B', 'C']);
    expect(board.roundDraft![1].title).toBe('Revised');
    expect(board.assignments).toHaveLength(1);
    expect(board.assignments[0].attempts).toHaveLength(0);
    expect(owner.taskRequests).toHaveLength(4);
    for (const [input, result] of [
        [edit, first],
        [add, second],
        [remove, third],
    ] as const) {
        expect(await call(ep, 'coopland_task_receipt', { task, requestId: input.requestId })).toMatchObject({
            receipt: result.receipt,
            revision: input.revision + 1,
            state: 'pending_confirmation',
            dispatched: false,
        });
    }
    s.tasks.command({ op: 'cancelRound', task, revision: board.planRevision! });
    const cancelled = snapshot();
    for (const input of [edit, add, remove])
        expect(await call(ep, patch, input)).toMatchObject({ state: 'cancelled', dispatched: false });
    expect(snapshot()).toEqual(cancelled);
    expect(board.roundDraft).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
});
