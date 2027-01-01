import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tr } from '../../src/shared/i18n';
import { view } from '../../src/renderer/view';
import { ToolCard } from '../../src/renderer/tool-card';
import { current, fresh, status } from '../../src/shared/tasks';
import { type Endpoint, validate } from '../../src/main/collab-mcp';
import { Codex } from '../../src/main/providers/codex';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

const until = async (ok: () => unknown) =>
    vi.waitFor(() => expect(!!ok()).toBe(true), { interval: 12, timeout: 5000 });

async function http(ep: Endpoint, name: string, args = {}, meta = {}) {
    const res = await fetch(ep.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + ep.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'coopland_' + name, arguments: args, _meta: meta },
        }),
    });
    if (res.status !== 200) return { http: res.status };
    return (await res.json()).result;
}

async function prepare(
    permission: 'ask' | 'full',
    legacy: boolean,
    family: 'codex' | 'claude' | 'acp' = 'codex',
    notify: ConstructorParameters<typeof Service>[1] = () => {},
) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const root = tempDir(path.resolve('.cache/test/board-read-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const raw = vi.spyOn(db, 'raw');
    const frames = (dir: string, id: string) =>
        raw.mock.calls.filter(([th, d]) => th === id && d === dir).map(([, , m]) => m as any);
    const quota = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {});
    s = new Service(db, notify);
    if (family === 'acp') {
        const cfg = structuredClone(db.settings);
        cfg.islands.push({
            ...cfg.islands[0],
            id: uuid(),
            name: 'ACP',
            provider: 'acp',
            args: ['acp'],
            preset: 'antigravity',
        });
        s.settings(cfg);
    }
    const island = db.settings.islands[0].id;
    s.models[island] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    const options = { permission, model: 'fixture', effort: 'high' };
    const folder = path.join(root, 'project');
    fs.mkdirSync(folder);
    const project = s.project(folder);
    const owner = s.thread(
        s.create(
            project,
            db.settings.islands.find(i => i.provider === family)!.id,
            family === 'codex' ? options : undefined,
        ),
    );
    if (legacy) {
        await s.interactive(owner.id, 'Previous discussion', options);
        await until(() => owner.remote && !s.active.has(owner.id));
    }
    const task = s.tasks.command({
        op: 'fromThread',
        thread: owner.id,
        through: db.logs[owner.id]?.at(-1)?.seq ?? 0,
        title: 'Release checks',
        goal: 'Inspect output',
    }) as string;
    const board = s.tasks.task(task);
    board.autoDispatch = board.reportToCoordinator = false;
    const row = {
        ...fresh(island),
        title: 'First row',
        brief: 'Internal brief [[fake:deliver:report.txt]]',
        model: 'fixture',
        writeScope: ['report.txt'],
        deliverables: ['report.txt'],
        gate: 'review' as const,
    };
    board.draft = { assignments: [row] };
    s.tasks.command({ op: 'approve', task });
    const assignment = board.assignments[0];
    const assigned = s.tasks.launch(board, assignment, 'dispatch');
    await until(() => current(assignment)?.status === 'completed' && !s.active.has(assigned));
    const ids = { task, assignment: assignment.id, attempt: current(assignment)!.id };
    return { root, db, raw, frames, quota, island, options, folder, owner, task, board, row, ids };
}

async function fixture(
    kind: 'isolated' | 'native' | 'mixed',
    permission: 'ask' | 'full' = 'ask',
    legacy = false,
) {
    const { root, db, raw, frames, quota, island, options, folder, owner, task, board, row, ids } =
        await prepare(permission, legacy);
    const start = async () => {
        await s.interactive(owner.id, 'Progress? [[fake:board-probe]]', options);
        await until(() => s.active.get(owner.id)?.remoteTurn);
        return s.active.get(owner.id)!;
    };
    const r = await start();
    const ep = r.collab!;
    const provider = s.pool.get(s.key(owner)) as Codex;
    const fromProvider = () => frames('in', owner.id);
    const toProvider = () => frames('out', owner.id);
    const probe = async (op: string, args = {}, child?: { threadId: string; turnId: string }) => {
        const id = uuid();
        const response = () =>
            fromProvider().find(m => m.params?.item?.type === 'agentMessage' && m.params.item.id === id);
        await s.steer(
            owner.id,
            s.active.get(owner.id)!.localTurn!,
            'probe:' + JSON.stringify({ op, args, id, child }),
        );
        await until(response);
        return JSON.parse(response().params.item.text);
    };
    const child = { threadId: uuid(), turnId: uuid() };
    let worker: string | undefined;
    if (kind !== 'native') {
        let settled = false;
        const requested = http(ep, 'start_worker', {
            island,
            access: 'readonly',
            prompt: 'Hold [[fake:board-probe]]',
        }).finally(() => {
            settled = true;
        });
        await until(() => settled || r.approvals.size);
        if (r.approvals.size) s.decide(owner.id, [...r.approvals.keys()][0], 'allow');
        const accepted = await requested;
        expect(accepted.isError, accepted.content[0].text).not.toBe(true);
        worker = JSON.parse(accepted.content[0].text).worker as string;
        await until(() => s.active.get(worker!)?.remoteTurn);
        expect(s.active.get(worker)!.collab!.token === ep.token).toBe(false);
        expect(s.thread(worker).workerAccess).toBe('read');
    }
    if (kind !== 'isolated') {
        expect(await probe('spawn', {}, child)).toEqual({ spawned: true });
    }
    expect(s.work(owner.id).filter(w => w.type === 'subagent' && w.status === 'running')).toHaveLength(
        kind === 'mixed' ? 2 : 1,
    );
    const snapshot = () => ({
        board: JSON.stringify(db.state),
        disk: fs.readFileSync(path.join(root, 'state.json'), 'utf8'),
        running: [...s.active.keys()],
        quota: quota.mock.calls.length,
        pending: s.collab.queue(),
        turns: raw.mock.calls.filter(([, d, m]) => d === 'out' && (m as any).method === 'turn/start').length,
    });
    const steers = () =>
        toProvider().filter(m => m.method === 'turn/steer' && !m.params.input[0].text.startsWith('probe:'));
    const receipts = () => fromProvider().filter(m => m.params?.item?.text?.includes('"received":'));
    const cards = () => view(db.logs[owner.id]).cards;
    const read = async (args: object) => {
        const result = await probe('dynamic', args);
        expect(result).toMatchObject({ success: true, contentItems: [{ type: 'inputText' }] });
        return JSON.parse(result.contentItems[0].text);
    };
    return {
        owner,
        r,
        provider,
        ep,
        task,
        ids,
        board,
        child,
        worker,
        folder,
        row,
        probe,
        snapshot,
        fromProvider,
        toProvider,
        start,
        steers,
        receipts,
        cards,
        read,
    };
}

test.each(['isolated', 'native', 'mixed'] as const)(
    '%s: a live coordinator reads fresh status, a verified attempt and outputs over stdio',
    async kind => {
        const b = await fixture(kind, kind === 'mixed' ? 'full' : 'ask');
        const { ids, task, ep, snapshot, folder, read } = b;
        const legacy = await Promise.all(
            ['task_status', 'task_result', 'task_deliverables'].map(async name =>
                (await http(ep, name, name === 'task_result' ? ids : { task })).isError ? 'denied' : 'read',
            ),
        );
        expect(legacy).toEqual(
            kind === 'isolated' ? ['read', 'denied', 'read'] : ['denied', 'denied', 'denied'],
        );
        const before = snapshot();
        const save = vi.spyOn(s.db, 'save'),
            launch = vi.spyOn(s.tasks, 'launch');
        expect(
            b.toProvider().find(m => m.method === 'turn/start').params.input[0].text,
            kind + ' HTTP status/result/deliverables: ' + legacy.join('/'),
        ).toBe(tr('collab.boardHint'));
        const status = await read({ view: 'status', keys: ['A'] });
        expect(status).toMatchObject({
            task,
            coordinator: true,
            assignments: [{ key: 'A', assignment: ids.assignment, attempt: ids.attempt, status: 'review' }],
        });
        expect(await read({ view: 'health', task })).toMatchObject({
            task,
            assignments: [{ reason: 'human_review' }],
        });
        expect(await read({ view: 'result', ...ids })).toMatchObject({
            ...ids,
            reply: expect.stringMatching(/pong/i),
            approved: false,
            decision: null,
        });
        const outputs = { view: 'deliverables', assignment: ids.assignment };
        expect(await read(outputs)).toMatchObject({
            task,
            assignments: [{ deliverables: [{ path: 'report.txt', state: 'present' }] }],
        });
        const file = path.join(folder, 'report.txt');
        fs.utimesSync(file, 1, 1);
        expect(await read(outputs)).toMatchObject({
            task,
            assignments: [{ deliverables: [{ path: 'report.txt', state: 'stale' }] }],
        });
        expect(save).not.toHaveBeenCalled();
        expect(launch).not.toHaveBeenCalled();
        expect(snapshot()).toEqual(before);
        expect(b.steers()).toHaveLength(0);
    },
);

test.each(['ask', 'full'] as const)(
    '%s: existing conversation still receives a private board read, not an HTTP result',
    async permission => {
        const b = await fixture('mixed', permission, true);
        const resume = b.toProvider().find(m => m.method === 'thread/resume');
        expect(resume?.params.threadId).toBe(b.owner.remote);
        expect(resume.params).not.toHaveProperty('dynamicTools');
        const before = b.snapshot();
        const ack = await b.probe('mcp', { view: 'result', ...b.ids });
        expect(ack).toMatchObject({ content: [{ type: 'text' }] });
        expect(JSON.stringify(ack)).not.toMatch(/pong|report.txt|First row/i);
        await until(() => b.receipts().length === 1);
        const reply = JSON.parse(b.receipts()[0].params.item.text).received;
        expect(reply.startsWith(tr('collab.boardContext') + '\n')).toBe(true);
        expect(reply).toContain(b.ids.attempt);
        expect(reply).toMatch(/pong/i);
        expect(b.steers()[0].params).toMatchObject({
            threadId: b.owner.remote,
            expectedTurnId: b.r.remoteTurn,
        });
        for (const name of ['status', 'health', 'deliverables']) {
            const n = b.receipts().length;
            await b.probe('mcp', { view: name, task: b.task });
            await until(() => b.receipts().length === n + 1);
            const data = JSON.parse(JSON.parse(b.receipts()[n].params.item.text).received.split('\n').at(-1));
            expect(data).toMatchObject({ task: b.task, assignments: [{ assignment: b.ids.assignment }] });
        }
        expect(b.steers()).toHaveLength(4);
        expect(
            b
                .cards()
                .filter(c => c.d.target === 'coopland_request_board_read' && c.toolState === 'completed'),
        ).toHaveLength(4);
        expect(b.snapshot()).toEqual(before);
    },
);

test('a live read follows the current decision and withholds private replies without granting approval', async () => {
    const b = await fixture('native');
    const result = { view: 'result', ...b.ids };
    expect(await b.read({ view: 'status' })).toMatchObject({ assignments: [{ status: 'review' }] });
    const a = b.board.assignments[0];
    s.tasks.command({ op: 'action', task: b.task, assignment: a.id, action: 'pass' });
    const before = b.snapshot();
    expect(await b.read({ view: 'status' })).toMatchObject({ assignments: [{ status: 'done' }] });
    expect(await b.read(result)).toMatchObject({ approved: false, decision: { by: 'user', action: 'pass' } });
    const log = s.db.logs[current(a)!.thread].find(
        e => e.kind === 'message.done' && e.data.role === 'assistant',
    )!;
    log.data.text = 'Private output /tmp/not-for-mcp';
    expect(await b.read(result)).toMatchObject({ reply: null, withheld: true });
    const stale = await b.probe('dynamic', { ...result, attempt: uuid() });
    expect(JSON.parse(stale.contentItems[0].text).code).toBe('stale_attempt');
    expect(b.snapshot()).toEqual(before);
});

test.each(['ask', 'full'] as const)(
    '%s: a native child, worker and copied header cannot address the owner channel',
    async permission => {
        const b = await fixture('mixed', permission);
        const { r, owner, child, task, probe, ep } = b;
        const fake = {
            role: 'coordinator',
            threadId: owner.remote,
            turnId: r.remoteTurn,
            project: owner.project,
            task,
        };
        const worker = s.active.get(b.worker!)!.collab!;
        const before = b.snapshot();
        const args = { view: 'result', ...b.ids };
        const direct = await probe('dynamic', args, child);
        expect(direct.success).toBe(false);
        expect(JSON.parse(direct.contentItems[0].text).code).toBe('coordinator_required');
        const separate = s.active.get(b.worker!)!;
        expect(
            (
                await probe('dynamic', args, {
                    threadId: separate.thread.remote!,
                    turnId: separate.remoteTurn!,
                })
            ).success,
        ).toBe(false);
        const legacy = await probe('mcp', args, child);
        if (permission === 'ask') expect(legacy).toEqual({ error: 'declined' });
        else expect(JSON.parse(legacy.content[0].text)).toMatchObject({ delivery: 'unconfirmed' });
        expect((await http(worker, 'request_board_read', args, fake)).isError).toBe(true);
        expect((await http(ep, 'board_read', args, fake)).isError).toBe(true);
        expect((await http(ep, 'request_board_read', { ...args, ...fake }, fake)).isError).toBe(true);
        const receipt = await http(ep, 'request_board_read', args, fake);
        expect(JSON.parse(receipt.content[0].text)).toMatchObject({ delivery: 'unconfirmed' });
        expect(JSON.stringify({ legacy, receipt, direct })).not.toMatch(/pong|report\.txt|First row/i);
        for (const name of ['task_status', 'task_health', 'task_deliverables', 'task_result']) {
            const denial = await http(ep, name, name === 'task_result' ? b.ids : { task }, fake);
            expect(denial).toMatchObject({
                isError: true,
                structuredContent: {
                    code: 'board_read_denied',
                    requestReceived: true,
                    computerUse: 'unknown',
                },
            });
            expect(denial.content[1].text).toContain(tr('collab.boardHint'));
        }
        // A subsequent real parent call is a barrier for the child and HTTP probes.
        expect(await b.read(args)).toMatchObject({ ...b.ids, reply: expect.stringMatching(/pong/i) });
        expect(b.steers()).toEqual([]);
        expect(b.snapshot()).toEqual(before);
    },
);

test('no alternate board, arbitrary query, confirmation, launch or access change using either route', async () => {
    const b = await fixture('mixed', 'full');
    const { owner, task, board, ids, worker, ep, row } = b;
    const other = s.tasks.command({
        op: 'fromThread',
        thread: s.create(owner.project, owner.island, owner.options),
        through: 0,
        title: 'Other board',
        goal: 'Keep separate',
    });
    const draft = { task, revision: board.planRevision, requestId: uuid() };
    const round = { ...draft, assignments: [{ ...row, key: 'B' }] };
    const actions = {
        ...draft,
        rows: [{ assignment: ids.assignment, attempt: ids.attempt, action: 'stop' }],
    };
    const blocked: Record<string, object> = {
        submit_task_draft: draft,
        append_task_round: round,
        update_assignment: { ...draft, assignment: ids.assignment, effort: 'high' },
        execute_task_round: { ...round, token: uuid() },
        execute_task_actions: { ...actions, token: uuid() },
        request_scope: { ...draft, ...ids, paths: ['src/extra.ts'], minutes: 1, reason: 'Read' },
        start_worker: { island: owner.island, prompt: 'Hold', access: 'full' },
        send_worker: { worker, prompt: 'Replace' },
        stop_worker: { worker },
        wait_worker: { worker, seconds: 0 },
        worker_result: { worker },
    };
    const before = b.snapshot(),
        save = vi.spyOn(s.db, 'save'),
        launch = vi.spyOn(s.tasks, 'launch');
    for (const [name, args] of Object.entries(blocked)) {
        validate('coopland_' + name, args);
        expect(ep.allows!('coopland_' + name), name).toBe(false);
        expect(
            (await http(ep, name, args, { threadId: owner.remote, turnId: b.r.remoteTurn })).isError,
            name,
        ).toBe(true);
        expect((await b.probe('dynamic', { view: name, ...args })).success, name).toBe(false);
    }
    for (const args of [
        { view: 'status', task: other },
        { view: 'result', ...ids, task: other },
        { view: 'status', pending: true },
        { view: 'status', summary: true, page: 1 },
        { view: 'health', attempt: ids.attempt },
        { view: 'result', task },
        { view: 'result', ...ids, keys: ['A'] },
        { view: 'status', role: 'coordinator' },
        { view: 'status', threadId: owner.remote, turnId: b.r.remoteTurn },
        { view: 'status', token: uuid() },
        { view: 'status', permission: 'full' },
        { view: 'result', ...ids, approved: true },
    ]) {
        const res = await b.probe('dynamic', args);
        expect(res.success).toBe(false);
        expect(res.contentItems[0].text).not.toMatch(/Other board|pong|report\.txt|First row/i);
    }
    await b.probe('mcp', { view: 'status', task: other });
    expect(b.steers()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(b.snapshot()).toEqual(before);
});

test('one live call, exact arguments and RPC id: expired, replayed, substituted and out-of-order frames fail closed', async () => {
    const b = await fixture('mixed');
    await b.read({ view: 'status' });
    const call = b.fromProvider().find(m => m.method === 'item/tool/call');
    const start = b
        .fromProvider()
        .find(m => m.method === 'item/started' && m.params.item.id === call.params.callId);
    const before = b.snapshot();
    const wire = b.provider.wire!;
    const reply = vi.spyOn(wire, 'write').mockImplementation(() => {});
    const begin = (id: string, startedAtMs = Date.now()) =>
        b.provider.message({
            ...start,
            params: { ...start.params, startedAtMs, item: { ...start.params.item, id } },
        });
    const reject = (callId: string, params = {}, id = uuid()) => {
        reply.mockClear();
        b.provider.message({ ...call, id, params: { ...call.params, callId, ...params } });
        expect(reply).toHaveBeenCalledOnce();
        const result = reply.mock.calls[0][1].result;
        expect(result.success).toBe(false);
        expect(result.contentItems[0].text).not.toContain(b.ids.assignment);
    };
    reject(call.params.callId);
    begin(call.params.callId);
    reject(call.params.callId);
    const reused = uuid();
    begin(reused);
    reject(reused, {}, call.id);
    reject(reused);
    const early = uuid();
    reject(early);
    begin(early);
    reject(early);
    const expired = uuid();
    begin(expired, Date.now() - 60_001);
    reject(expired);
    const changed = uuid();
    begin(changed);
    reject(changed, { arguments: { view: 'result', ...b.ids } });
    reject(changed);
    const duplicate = uuid();
    begin(duplicate);
    begin(duplicate);
    reject(duplicate);
    for (const p of [
        { namespace: 'unrelated' },
        { turnId: uuid() },
        { threadId: uuid() },
        { threadId: b.child.threadId },
        { threadId: s.thread(b.worker!).remote },
        { turnId: b.child.turnId },
    ]) {
        const id = uuid();
        begin(id);
        reject(id, p);
    }
    const later = uuid();
    begin(later);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_001);
    reject(later);
    clock.mockRestore();
    reject(later);
    const rolledBack = uuid(),
        frozen = uuid();
    begin(rolledBack);
    const rollback = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 500);
    reject(rolledBack);
    rollback.mockRestore();
    begin(frozen);
    const tick = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_001);
    reject(frozen);
    tick.mockRestore();
    reply.mockRestore();
    expect(b.snapshot()).toEqual(before);
    expect(await b.read({ view: 'status', summary: true })).toMatchObject({ task: b.task, count: 1 });
});

test('an observation is pinned at start and at use to this host run, adapter, endpoint, unique board and interactive turn', async () => {
    const b = await fixture('mixed');
    const { r, owner, provider, board, ep } = b;
    await b.read({ view: 'status' });
    const call = b.fromProvider().find(m => m.method === 'item/tool/call');
    const start = b
        .fromProvider()
        .find(m => m.method === 'item/started' && m.params.item.id === call.params.callId);
    const wire = provider.wire!;
    const reply = vi.spyOn(wire, 'write').mockImplementation(() => {});
    const before = b.snapshot();
    const key = s.key(owner),
        saved = s.pool.get(key)!;
    const worker = s.thread(b.worker!),
        remote = worker.remote;
    const i = s.db.state.tasks.indexOf(board);
    const local = r.localTurn;
    const collab = s.db.settings.collab;
    const mutations: [() => void, () => void][] = [
        [() => s.active.set(owner.id, { ...r }), () => s.active.set(owner.id, r)],
        [() => s.pool.delete(key), () => s.pool.set(key, saved)],
        [() => (r.collab = { ...ep }), () => (r.collab = ep)],
        [() => (r.localTurn = uuid()), () => (r.localTurn = local)],
        [() => (r.cancel = true), () => (r.cancel = false)],
        [() => (r.dispatching = false), () => (r.dispatching = true)],
        [() => (r.compact = true), () => (r.compact = false)],
        [() => (r.backgroundAuto = true), () => (r.backgroundAuto = false)],
        [() => s.collab.coordinationTurns.add(r), () => s.collab.coordinationTurns.delete(r)],
        [() => (worker.remote = owner.remote), () => (worker.remote = remote)],
        [() => (owner.task = uuid()), () => (owner.task = b.task)],
        [() => (board.project = uuid()), () => (board.project = owner.project)],
        [() => (s.db.state.tasks[i] = { ...board }), () => (s.db.state.tasks[i] = board)],
        [() => s.db.state.tasks.push({ ...board }), () => s.db.state.tasks.pop()],
        [
            () => (s.db.settings.collab = { ...s.collab.cfg, enabled: false }),
            () => (s.db.settings.collab = collab),
        ],
    ];
    for (const [change, restore] of mutations)
        for (const when of ['started', 'called']) {
            reply.mockClear();
            const callId = uuid();
            if (when === 'started') change();
            provider.message({
                ...start,
                params: {
                    ...start.params,
                    startedAtMs: Date.now(),
                    item: { ...start.params.item, id: callId },
                },
            });
            if (when === 'started') restore();
            if (when === 'called') change();
            provider.message({ ...call, id: uuid(), params: { ...call.params, callId } });
            if (when === 'called') restore();
            expect(reply.mock.calls.at(-1)?.[1].result.success, when + ' ' + String(change)).toBe(false);
            provider.message({ ...call, id: uuid(), params: { ...call.params, callId } });
            expect(reply.mock.calls.at(-1)?.[1].result.success, 'replay after restore').toBe(false);
        }
    reply.mockRestore();
    expect(b.snapshot()).toEqual(before);
    r.options = { ...r.options, mode: 'plan', permission: 'read' };
    expect(await b.read({ view: 'status', summary: true })).toMatchObject({ task: b.task, count: 1 });
    expect(ep.allows!('coopland_submit_task_draft')).toBe(false);
});

test('a same-turn relay cannot be replayed, moved to another caller or switched to other parameters', async () => {
    const b = await fixture('native', 'full', true);
    await b.probe('mcp', { view: 'result', ...b.ids });
    await until(() => b.receipts().length === 1);
    const isSignal = (m: any) => m.params?.item?.tool === 'coopland_request_board_read';
    const start = b.fromProvider().find(m => isSignal(m) && m.method === 'item/started');
    const end = b.fromProvider().find(m => isSignal(m) && m.method === 'item/completed');
    const before = b.snapshot();
    b.provider.message(end);
    b.provider.message(start);
    b.provider.message(end);
    const issue = (a: any, z: any) => {
        const id = uuid();
        for (const [m, param] of [
            [start, a],
            [end, z],
        ]) {
            b.provider.message({
                ...m,
                params: { ...m.params, ...param, item: { ...m.params.item, id, ...param.item } },
            });
        }
    };
    issue({ startedAtMs: Date.now() - 60_001 }, {});
    issue({}, b.child);
    issue(b.child, {});
    issue({}, { turnId: uuid() });
    issue({}, { item: { arguments: { view: 'status' } } });
    issue({}, { item: { server: 'other' } });
    issue({}, { item: { result: null } });
    issue({}, { item: { result: { content: end.params.item.result.content } } });
    expect(b.steers()).toHaveLength(1);
    expect(b.snapshot()).toEqual(before);
});

test('HTTP policy denial and an unconfirmed relay are failed tool cards, not a disconnect or a new turn', async () => {
    const b = await fixture('native', 'full');
    const { owner, r, provider, ep } = b;
    const before = b.snapshot();
    const result = await http(ep, 'task_status', { task: b.task });
    const card = (id: string) => b.cards().find(c => c.kind === 'tool' && c.d.id === id);
    const completed = (extra: object) => {
        const id = uuid();
        provider.message({
            method: 'item/completed',
            params: {
                threadId: owner.remote,
                turnId: r.remoteTurn,
                item: {
                    type: 'mcpToolCall',
                    server: 'coopland',
                    tool: 'coopland_task_status',
                    id,
                    status: 'completed',
                    ...extra,
                },
            },
        });
        return card(id);
    };
    for (const extra of [
        { result },
        { status: 'failed', error: { message: 'user rejected MCP tool call' } },
    ]) {
        const failed = completed(extra)!;
        expect(failed).toMatchObject({
            toolState: 'failed',
            d: { output: tr('collab.boardDenied') },
        });
        const html = renderToStaticMarkup(
            createElement(ToolCard, { card: failed, thread: owner.id, lang: 'zh-TW' }),
        );
        expect(html).toContain('data-tool-state="failed"');
        expect(html).toContain(tr('collab.boardDenied'));
        expect(html).not.toContain('user rejected MCP tool call');
    }
    expect(
        completed({ server: 'other', error: { message: 'user rejected MCP tool call' } })?.d.output,
    ).toBeUndefined();
    await b.probe('dynamic', { view: 'result', ...b.ids, attempt: uuid() });
    expect(b.cards().find(c => c.d.target === 'coopland_board_read')).toMatchObject({
        toolState: 'failed',
        d: { output: tr('collab.boardDenied') },
    });
    await b.probe('mcp', { view: 'result', ...b.ids, attempt: uuid() });
    expect(b.cards().find(c => c.d.target === 'coopland_request_board_read')).toMatchObject({
        toolState: 'failed',
        d: { output: tr('collab.boardUndelivered') },
    });
    expect(b.steers()).toEqual([]);
    expect(
        s.db.logs[owner.id].filter(e => e.turnId === r.localTurn && ['error', 'turn.ended'].includes(e.kind)),
    ).toEqual([]);
    expect(await b.read({ view: 'status' })).toMatchObject({ task: b.task });
    expect(b.snapshot()).toEqual(before);
});

test.each(['cancel', 'restart'])(
    '%s invalidates the issued credentials and old provider frames, not the next turn',
    async action => {
        const b = await fixture('native');
        await b.read({ view: 'status' });
        const call = b.fromProvider().find(m => m.method === 'item/tool/call');
        const old = b.provider.wire!;
        if (action === 'cancel') await s.stop(b.owner.id);
        else {
            b.provider.close();
            await old.exited();
            await until(() => old.dead);
        }
        await until(() => !s.active.has(b.owner.id));
        const next = await b.start();
        const wire = b.provider.wire!;
        expect(wire === old).toBe(action === 'cancel');
        expect(next.remoteTurn).not.toBe(b.r.remoteTurn);
        expect(next.collab!.token === b.ep.token).toBe(false);
        b.ep.revoke?.();
        expect(await http(b.ep, 'request_board_read', { view: 'status' })).toEqual({ http: 403 });
        expect(() => b.ep.board!.read({ view: 'status' })).toThrow('coordinator_required');
        const write = vi.spyOn(wire, 'write').mockImplementation(() => {});
        b.provider.message(call);
        expect(write.mock.calls[0][1].result.success).toBe(false);
        write.mockRestore();
        await b.probe('mcp', { view: 'status' });
        await until(() => b.receipts().length === 1);
        expect(b.steers().map(m => m.params.expectedTurnId)).toEqual([next.remoteTurn]);
    },
);

test.each(['claude', 'acp'] as const)(
    '%s: the local board still shows the live row, response and output without trusting a shared transport',
    async family => {
        let capture: (() => void) | undefined;
        const { owner, task, ids } = await prepare('ask', false, family, update => {
            const e = 'event' in update ? update.event : undefined;
            if (e?.kind === 'work.updated' && e.data.type === 'subagent' && e.data.status === 'running')
                capture?.();
        });
        const observations: unknown[] = [];
        capture = () => {
            const snapshot = s.snapshot(false);
            const t = snapshot.state.tasks.find(t => t.id === task)!;
            const a = t.assignments.find(a => a.id === ids.assignment)!;
            const r = s.active.get(owner.id);
            const th = current(a)!.thread;
            observations.push({
                live:
                    !!r &&
                    snapshot.work[owner.id]?.some(w => w.type === 'subagent' && w.status === 'running'),
                allow: r?.collab?.allows?.('coopland_task_status'),
                channel: !!r?.collab?.board,
                state: status(t, a),
                files: s.tasks.files(task, a.id),
                reply: snapshot.logs[th].find(e => e.kind === 'message.done' && e.data.role === 'assistant')
                    ?.data.text,
            });
        };
        await s.interactive(
            owner.id,
            family === 'acp' ? '[[fake:subagent]]' : '[[fake:bgagent]]',
            owner.options,
        );
        await until(() => observations.length);
        expect(observations[0]).toMatchObject({
            live: true,
            allow: false,
            channel: false,
            state: 'review',
            files: [true],
            reply: expect.stringMatching(/pong/i),
        });
    },
);

test('application reopen does not restore a previous process grant or bearer from history', async () => {
    const b = await fixture('native');
    await b.read({ view: 'status' });
    const old = b.provider.wire!,
        root = s.db.root;
    s.close();
    await old.exited();
    await until(() => old.dead);
    s = new Service(new Store(root), () => {});
    const t = s.thread(b.owner.id);
    s.models[t.island] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    await s.interactive(t.id, 'Progress? [[fake:board-probe]]', t.options);
    await until(() => s.active.get(t.id)?.remoteTurn);
    const next = s.active.get(t.id)!;
    expect(next.collab!.token === b.ep.token).toBe(false);
    expect(await http({ ...b.ep, url: next.collab!.url }, 'task_status', { task: b.task })).toEqual({
        http: 403,
    });
    expect(b.ep.board!.active()).toBe(false);
    expect(next.collab!.board!.active()).toBe(true);
});

test('an older server explicitly rejecting dynamicTools can still answer on that turn; never replay turn/start', async () => {
    const { owner, task, options, frames } = await prepare('ask', false);
    const wire = (s.pool.get(s.key(owner)) as Codex).wire!;
    const rpc = wire.rpc.bind(wire);
    const calls = vi.spyOn(wire, 'rpc').mockImplementation((id, method, p, cb) => {
        if (method === 'thread/start' && p.dynamicTools)
            return Promise.reject(Object.assign(Error('unknown field "dynamicTools"'), { code: -32602 }));
        return rpc(id, method, p, cb);
    });
    await s.interactive(owner.id, '[[fake:board-probe]]', options);
    await until(() => s.active.get(owner.id)?.remoteTurn);
    const r = s.active.get(owner.id)!;
    await s.steer(
        owner.id,
        r.localTurn!,
        'probe:' + JSON.stringify({ id: uuid(), op: 'mcp', args: { view: 'status' } }),
    );
    await until(() => frames('in', owner.id).some(m => m.params?.item?.text?.includes('"received":')));
    expect(
        calls.mock.calls.filter(([, method]) => method === 'thread/start').map(([, , p]) => !!p.dynamicTools),
    ).toEqual([true, false]);
    expect(calls.mock.calls.filter(([, method]) => method === 'turn/start')).toHaveLength(1);
    const last = frames('out', owner.id)
        .filter(m => m.method === 'turn/steer')
        .at(-1).params;
    expect(last.expectedTurnId).toBe(r.remoteTurn);
    expect(JSON.parse(last.input[0].text.split('\n').at(-1))).toMatchObject({ task, coordinator: true });
});

test.each(['ambiguous', 'other-session'])(
    '%s: never resend a possibly accepted startup or prompt a mismatched session',
    async type => {
        const { owner, options } = await prepare('ask', type === 'other-session');
        const original = owner.remote;
        const wire = (s.pool.get(s.key(owner)) as Codex).wire!;
        const rpc = wire.rpc.bind(wire);
        const calls = vi.spyOn(wire, 'rpc').mockImplementation((id, method, p, cb) => {
            if (method === 'thread/start') return Promise.reject(Error('timeout waiting for dynamicTools'));
            if (method === 'thread/resume') return Promise.resolve({ thread: { id: uuid() } });
            return rpc(id, method, p, cb);
        });
        await s.interactive(owner.id, '[[fake:board-probe]]', options);
        await until(() => !s.active.has(owner.id));
        expect(owner.remote).toBe(original);
        expect(
            calls.mock.calls.filter(([, method]) => ['thread/start', 'thread/resume'].includes(method)),
        ).toHaveLength(1);
        expect(calls.mock.calls.some(([, method]) => method === 'turn/start')).toBe(false);
        expect(s.db.logs[owner.id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('failed');
    },
);

test('a refused private delivery marks the tool failed, without retry, new prompt or transport error', async () => {
    const b = await fixture('native', 'ask', true);
    const wire = b.provider.wire!,
        rpc = wire.rpc.bind(wire);
    let deliveries = 0;
    vi.spyOn(wire, 'rpc').mockImplementation((id, method, p, cb) => {
        if (method === 'turn/steer' && p.input[0].text.startsWith(tr('collab.boardContext'))) {
            deliveries++;
            return Promise.reject(Error('fixture: refused'));
        }
        return rpc(id, method, p, cb);
    });
    const before = b.snapshot();
    await b.probe('mcp', { view: 'status' });
    expect(deliveries).toBe(1);
    expect(b.receipts()).toHaveLength(0);
    expect(b.cards().find(c => c.d.target === 'coopland_request_board_read')).toMatchObject({
        toolState: 'failed',
        d: { output: tr('collab.boardUndelivered') },
    });
    expect(b.snapshot()).toEqual(before);
});

test('the next user turn can read while both delegated jobs outlive their original parent turn', async () => {
    const b = await fixture('mixed');
    await b.read({ view: 'status' });
    const oldTurn = b.r.remoteTurn;
    const oldCall = b.fromProvider().find(m => m.method === 'item/tool/call');
    await b.probe('finish');
    await until(() => !s.active.has(b.owner.id));
    expect(b.ep.board!.active()).toBe(false);
    const next = await b.start();
    expect(next.remoteTurn).not.toBe(oldTurn);
    expect(s.work(b.owner.id).filter(w => w.type === 'subagent' && w.status === 'running')).toHaveLength(2);
    const write = vi.spyOn(b.provider.wire!, 'write').mockImplementation(() => {});
    b.provider.message(oldCall);
    expect(write.mock.calls[0][1].result.success).toBe(false);
    write.mockRestore();
    const before = b.snapshot();
    expect(await b.read({ view: 'result', ...b.ids })).toMatchObject({
        ...b.ids,
        reply: expect.stringMatching(/pong/i),
    });
    expect(b.snapshot()).toEqual(before);
});

test('a worker with a conflicting endpoint or remote cannot reuse cached parent controls', async () => {
    const b = await fixture('isolated');
    const w = s.active.get(b.worker!)!;
    const ep = w.collab,
        remote = w.thread.remote;
    const before = b.snapshot();
    expect(b.ep.allows!('coopland_send_worker')).toBe(true);
    for (const binding of ['header', 'session']) {
        if (binding === 'header') w.collab = b.ep;
        else w.thread.remote = b.owner.remote;
        expect(b.ep.allows!('coopland_send_worker')).toBe(false);
        expect((await http(b.ep, 'send_worker', { worker: b.worker, prompt: 'Replace' })).isError).toBe(true);
        w.collab = ep;
        w.thread.remote = remote;
    }
    expect(b.snapshot()).toEqual(before);
});
