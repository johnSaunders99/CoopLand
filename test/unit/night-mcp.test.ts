import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { type Endpoint, registeredTools as tools, validate, taskPermission } from '../../src/main/collab-mcp';
import { current, fresh, type Input } from '../../src/shared/tasks';
import { zero } from '../../src/shared/types';
import { councilTools } from '../../src/shared/council-tools';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
const frame = {};
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
async function rpc(ep: Endpoint, method: string, params: unknown = {}) {
    const res = await fetch(ep.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + ep.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    expect(res.status).toBe(200);
    const response = await res.json();
    expect(response.id).toBe(1);
    return response.result;
}
const list = async (ep: Endpoint) =>
    (await rpc(ep, 'tools/list')).tools.map((t: { name: string }) => t.name.slice(9)) as string[];
async function call(ep: Endpoint, name: string, args: unknown = {}) {
    const result = await rpc(ep, 'tools/call', { name: 'coopland_' + name, arguments: args });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}
const count = (r: Run) => {
    r.n.known.add('input');
    r.n.set({ ...zero(), input: 50 });
};
const answer = (r: Run, text = 'Checked') => {
    r.n.emit('message.done', { id: 'reply', role: 'assistant', text });
    count(r);
    r.n.end('completed');
};
async function fixture(n = 1) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/night-mcp-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const [first, second] = db.settings.islands;
    const sent: Run[] = [];
    let defer = false;
    const send = async (r: Run) => {
        if (defer) return;
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        sent.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    const stop = vi.spyOn(Codex.prototype, 'stop').mockImplementation(async r => {
        r.cancel = true;
    });
    vi.spyOn(Claude.prototype, 'stop').mockImplementation(async r => {
        r.cancel = true;
    });
    const open = (db: Store) => {
        s = new Service(
            db,
            () => {},
            undefined,
            undefined,
            () => frame,
        );
        for (const island of [first, second]) {
            s.models[island.id] = [{ model: 'one', default: true, efforts: ['high'] }];
            s.limits.values[island.id] = {
                island: island.id,
                provider: island.provider,
                source: island === first ? 'codex-read' : 'claude-usage',
                observedAt: Date.now(),
                allowed: true,
                windows:
                    island.provider === 'claude'
                        ? [{ id: 'five_hour', label: '5h', usedPct: 10, resetsAt: Date.now() + 3600000 }]
                        : [],
            };
        }
    };
    open(db);
    const options = { permission: 'ask' as const, model: 'one', effort: 'high' };
    const project = s.project(root),
        co = s.create(project, first.id, options);
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const t = s.tasks.task(task);
    const row = (key: string): Input => ({
        ...fresh(first.id, key),
        title: 'Check ' + key,
        brief: 'Internal brief',
        model: 'one',
        writeScope: ['src/' + key + '.ts'],
        budget: 3000,
        gate: 'review',
    });
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = { assignments: Array.from({ length: n }, (_, i) => row('A' + i)) };
    s.tasks.command({ op: 'approve', task });
    const a = t.assignments[0];
    const start = async (id = co) => {
        await s.interactive(id, 'Coordinate', options);
        const run = s.active.get(id)!;
        count(run);
        return (await run.getMcp!())!;
    };
    const ep = await start();
    const reopen = async () => {
        s.close();
        open(new Store(root));
        return start();
    };
    const launch = (assignment = a) => s.active.get(s.tasks.launch(t, assignment, 'dispatch'))!;
    const fail = async (assignment = a) => {
        const run = launch(assignment);
        count(run);
        run.n.end('failed', 'fixture', 'other');
        await flush();
    };
    const req = (action = 'retry', assignment = a) => ({
        assignment: assignment.id,
        attempt: current(assignment)!.id,
        action,
    });
    const args = () => ({ task, revision: t.planRevision!, requestId: uuid() });
    const actions = (...rows: unknown[]) => ({ ...args(), rows: rows.length ? rows : [req()] });
    const round = () => ({ ...args(), assignments: [{ ...row('B'), dependsOn: [a.key] }] });
    const allow = (p: { token: string; revision: number }, assignments?: string[]) =>
        s.operations.command(frame, {
            action: 'allow',
            confirmed: true,
            task,
            revision: p.revision,
            token: p.token,
            assignments,
        })!;
    const ready = async () => {
        answer(launch(), 'Predecessor result');
        await flush();
        s.tasks.command({
            op: 'action',
            task,
            assignment: a.id,
            action: 'pass',
            message: 'Keep this constraint',
        });
        t.autoDispatch = true;
        db.save();
    };
    const disk = () => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
    const council = {
        question: 'Compare the options',
        seats: [first, second].map(i => ({ island: i.id, model: 'one', effort: 'high' })),
        rounds: 1,
        requestId: uuid(),
    };
    const grant = () =>
        s.council.command({
            op: 'preauthorize',
            origin: co,
            islands: [first.id, second.id],
            rounds: 1,
            cap: 5000,
            minutes: 5,
        });
    return {
        db,
        t,
        a,
        task,
        co,
        ep,
        first,
        second,
        project,
        options,
        sent,
        stop,
        launch,
        fail,
        actions,
        req,
        round,
        allow,
        ready,
        start,
        reopen,
        disk,
        council,
        grant,
        hold: () => {
            defer = true;
        },
    };
}

test('initialize, closed schemas and live filtering: original coordinator, worker, read and catch-up', async () => {
    const b = await fixture(),
        { ep, co } = b;
    expect(await rpc(ep, 'initialize', { protocolVersion: '2025-06-18' })).toMatchObject({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
    });
    const names = await list(ep);
    expect(new Set(tools.map(t => t.name)).size).toBe(tools.length);
    for (const tool of tools) {
        expect(() => validate(tool.name, { unexpected: 1 })).toThrow();
        if (tool.inputSchema.required.length) expect(() => validate(tool.name, {})).toThrow();
    }
    for (const name of [
        'task_actions_preview',
        'execute_task_actions',
        'task_round_preview',
        'execute_task_round',
        'task_result',
        'task_events',
        'task_receipt',
        ...councilTools.map(t => t.name.slice(9)),
    ]) {
        expect(names).toContain(name);
        expect(ep.allows!('coopland_' + name)).toBe(true);
    }
    expect(names.some(n => /approve|command|authorize|grant/.test(n))).toBe(false);
    const other = await b.start(s.create(b.project, b.first.id, b.options));
    expect(await list(other)).not.toContain('execute_task_actions');
    expect((await list(other)).some(n => n.startsWith('council_'))).toBe(false);
    expect(other.allows!('coopland_council_start')).toBe(false);
    const run = b.launch();
    const worker = (await run.getMcp!())!;
    expect((await list(worker)).some(n => n.startsWith('council_') || n.startsWith('execute_'))).toBe(false);
    const x = b.actions(b.req('stop'));
    for (const endpoint of [worker, other])
        await expect(call(endpoint, 'task_actions_preview', x)).rejects.toThrow();
    await expect(call(ep, 'task_actions_preview', { ...x, task: uuid() })).rejects.toThrow(
        'coordinator_required',
    );
    const parent = s.active.get(co)!;
    parent.options = { ...parent.options, permission: 'read' };
    expect(await list(ep)).not.toContain('execute_task_actions');
    expect(ep.allows!('coopland_council_start')).toBe(false);
    await expect(call(ep, 'council_start', b.council)).rejects.toThrow();
    parent.options = b.options;
    s.collab.coordinationTurns.add(parent);
    const filtered = await list(ep);
    expect(filtered).toContain('task_result');
    expect(filtered.some(n => taskPermission('coopland_' + n) === 'write' || n === 'start_worker')).toBe(
        false,
    );
    await expect(call(ep, 'task_actions_preview', x)).rejects.toThrow();
    expect((await call(ep, 'task_status', { task: b.task })).count).toBe(1);
    s.collab.coordinationTurns.delete(parent);
    parent.n.end('completed');
    await expect(call(ep, 'task_actions_preview', x)).rejects.toThrow();
});

test('events page the current attempt only; evidence separates final reply, files and human review', async () => {
    const b = await fixture(),
        run = b.launch();
    const ids = { task: b.task, assignment: b.a.id, attempt: current(b.a)!.id };
    run.n.emit('tool.started', { id: 'id', type: 'command', command: 'hidden-command' });
    run.n.emit('tool.done', { id: 'id', type: 'command' });
    answer(run, 'A bounded result');
    await flush();
    const save = vi.spyOn(s.db, 'save');
    const p = await call(b.ep, 'task_events', { ...ids, limit: 2 });
    expect(p.more).toBe(true);
    const next = await call(b.ep, 'task_events', { ...ids, afterSeq: p.next });
    expect(next.events.every((e: any) => e.seq > p.next)).toBe(true);
    expect(next.events.at(-1).kind).toBe('turn.ended');
    expect(JSON.stringify([p, next])).not.toMatch(/hidden-command|bounded result|Internal brief/);
    expect(await call(b.ep, 'task_result', ids)).toMatchObject({
        reply: 'A bounded result',
        decision: null,
        approved: false,
    });
    expect(save).not.toHaveBeenCalled();
    s.tasks.command({
        op: 'action',
        task: b.task,
        assignment: b.a.id,
        action: 'pass',
        message: 'private note',
    });
    const result = await call(b.ep, 'task_result', ids);
    expect(result.decision).toMatchObject({ by: 'user', action: 'pass' });
    expect(JSON.stringify(result)).not.toContain('private note');
    await expect(call(b.ep, 'task_events', { ...ids, attempt: uuid() })).rejects.toThrow('stale_attempt');
    await expect(call(b.ep, 'task_result', { ...ids, task: uuid() })).rejects.toThrow('coordinator_required');
});

test('99 + 30: formal round endpoints reject the entire overflow with row_limit', async () => {
    const b = await fixture(99);
    const x = b.round();
    const assignments = Array.from({ length: 30 }, (_, i) => ({
        ...x.assignments[0],
        key: 'N' + i,
        writeScope: ['src/N' + i + '.ts'],
    }));
    const before = b.disk();
    const sends = b.sent.length;
    for (const name of ['task_round_preview', 'execute_task_round']) {
        const args = { ...x, assignments, ...(name === 'execute_task_round' && { token: uuid() }) };
        await expect(call(b.ep, name, args)).rejects.toThrow(/^row_limit$/);
        expect(b.t.assignments).toHaveLength(99);
        expect(b.t.toolPlan).toBeUndefined();
        expect(b.disk()).toEqual(before);
        expect(b.sent).toHaveLength(sends);
    }
});

test('legacy append, preview and absent grants never dispatch or approve a pending plan', async () => {
    const b = await fixture();
    await b.ready();
    const x = b.round(),
        before = b.disk();
    const p = await call(b.ep, 'task_round_preview', x);
    expect(p.dispatched).toBe(false);
    await expect(call(b.ep, 'execute_task_round', { ...x, token: p.token })).rejects.toThrow(
        'grant_required',
    );
    expect(() =>
        s.operations.command(
            {},
            { action: 'allow', task: b.task, revision: p.revision, token: p.token, confirmed: true },
        ),
    ).toThrow('board_only');
    expect(b.disk()).toEqual(before);
    b.allow(p);
    expect(await call(b.ep, 'append_task_round', { ...x, preview: true })).toMatchObject({
        dispatched: false,
        applied: false,
    });
    expect(await call(b.ep, 'append_task_round', x)).toMatchObject({
        dispatched: false,
        state: 'pending_confirmation',
    });
    await expect(call(b.ep, 'execute_task_round', { ...x, token: p.token })).rejects.toThrow(
        'request_reused',
    );
    expect(b.t.assignments).toHaveLength(1);
    expect(b.sent).toHaveLength(2);
});

test('exact local batch approval, GRANT charge, board history, durable receipt before provider and restart replay', async () => {
    const b = await fixture();
    await b.ready();
    const x = b.round(),
        p = await call(b.ep, 'task_round_preview', x);
    const grant = b.allow(p),
        request = { ...x, token: p.token };
    await expect(
        call(b.ep, 'execute_task_round', {
            ...request,
            assignments: [{ ...x.assignments[0], brief: 'Other work' }],
        }),
    ).rejects.toThrow('stale_preview');
    const advance = s.tasks.advance.bind(s.tasks);
    let persisted: any;
    vi.spyOn(s.tasks, 'advance').mockImplementationOnce(t => {
        persisted = b.disk();
        advance(t);
    });
    const [first, second] = await Promise.all([
        call(b.ep, 'execute_task_round', request),
        call(b.ep, 'execute_task_round', request),
    ]);
    expect([first.replay, second.replay].sort()).toEqual([false, true]);
    expect(first.receipt).toBe(second.receipt);
    expect(persisted.tasks[0].assignments[1]).toMatchObject({ attempts: [], executionGrant: grant });
    expect(persisted.tasks[0].authority[0].receipts[0]).toMatchObject({
        key: first.receipt,
        state: 'consumed',
    });
    expect(persisted.threads.find((r: any) => r.id === b.co).taskRequests[0].execution.grant).toBe(grant);
    expect(b.sent).toHaveLength(3);
    expect(b.sent[2].text).toContain('Keep this constraint');
    expect(b.t.assignments[0]).toBe(b.a);
    expect(current(b.a)!.decisions).toHaveLength(1);
    expect(b.t.assignments[1].round).toBe(2);
    const ep = await b.reopen();
    expect(await call(ep, 'execute_task_round', request)).toMatchObject({
        receipt: first.receipt,
        replay: true,
        rows: [{ started: false }],
    });
    expect(await call(ep, 'task_receipt', { task: x.task, requestId: x.requestId })).toMatchObject({
        operation: 'execute_task_round',
        receipt: first.receipt,
    });
    expect(s.tasks.task(b.task).assignments[1].attempts).toHaveLength(1);
});

test('recovery/stop through MCP: partial batch, no self-grant, one admission, late response and replay', async () => {
    const b = await fixture(2);
    await b.fail();
    await b.fail(b.t.assignments[1]);
    const x = b.actions(b.req(), b.req('retry', b.t.assignments[1]));
    const old = x.rows[0] as any;
    const without = await call(b.ep, 'task_actions_preview', x);
    expect(without.rows[0]).not.toHaveProperty('subject');
    expect((await call(b.ep, 'execute_task_actions', { ...x, token: without.token })).receipt).toBeNull();
    const p = await call(b.ep, 'task_actions_preview', x);
    b.allow(p, [b.a.id]);
    const request = { ...x, token: p.token };
    for (const extra of [
        { grant: uuid() },
        { confirmed: true },
        { command: 'pass' },
        { rows: [{ ...old, permission: 'full' }] },
    ])
        await expect(call(b.ep, 'execute_task_actions', { ...request, ...extra })).rejects.toThrow();
    const [one, two] = await Promise.all([
        call(b.ep, 'execute_task_actions', request),
        call(b.ep, 'execute_task_actions', request),
    ]);
    expect(one.receipt).toBeTruthy();
    expect(two.receipt).toBe(one.receipt);
    expect(one.rows).toMatchObject([{ admission: 'queued' }, { admission: 'blocked' }]);
    expect(b.a.attempts).toHaveLength(2);
    await expect(
        call(b.ep, 'task_result', { task: b.task, assignment: b.a.id, attempt: old.attempt }),
    ).rejects.toThrow('stale_attempt');
    const stop = b.actions(b.req('stop')),
        preview = await call(b.ep, 'task_actions_preview', stop);
    b.allow(preview, [b.a.id]);
    const interrupt = { ...stop, token: preview.token };
    const result = await call(b.ep, 'execute_task_actions', interrupt);
    expect(result.rows[0].admission).toBe('stop_requested');
    answer(b.sent.at(-1)!, 'Not an accepted result');
    expect(current(b.a)?.status).toBe('stopped');
    expect((await call(b.ep, 'execute_task_actions', interrupt)).replay).toBe(true);
    expect(b.stop).toHaveBeenCalledTimes(1);
    const ep = await b.reopen();
    expect((await call(ep, 'execute_task_actions', request)).replay).toBe(true);
    expect((await call(ep, 'task_receipt', { task: b.task, requestId: x.requestId })).receipt).toBe(
        one.receipt,
    );
});

test.each(['retry', 'relay', 'continue'])(
    '%s: revocation during provider preparation blocks the final prompt',
    async action => {
        const b = await fixture();
        await b.fail();
        const x = b.actions({ ...b.req(action), ...(action === 'relay' && { target: b.second.id }) });
        const p = await call(b.ep, 'task_actions_preview', x);
        const grant = b.allow(p, [b.a.id]);
        b.hold();
        const request = { ...x, token: p.token };
        const result = await call(b.ep, 'execute_task_actions', request);
        expect(result.rows[0].started).toBe(true);
        const r = s.active.get(current(b.a)!.thread)!;
        s.operations.command(frame, { action: 'revoke', task: b.task, grant });
        expect(() => r.beforePrompt!()).toThrow();
        expect((await call(b.ep, 'execute_task_actions', request)).replay).toBe(true);
        expect(b.sent).toHaveLength(2);
    },
);

test.each(['continue', 'relay'])(
    '%s sends via the original dispatch path and preserves the attempt chain',
    async action => {
        const b = await fixture();
        await b.fail();
        const previous = current(b.a)!;
        const x = b.actions({ ...b.req(action), ...(action === 'relay' && { target: b.second.id }) });
        const p = await call(b.ep, 'task_actions_preview', x);
        const reviewed = s.operations.pending(b.task)[0];
        expect(reviewed.rows[0]).toMatchObject({ assignment: b.a.id, attempt: previous.id, action });
        b.allow(p, [b.a.id]);
        const receipt = await call(b.ep, 'execute_task_actions', { ...x, token: p.token });
        const active = current(b.a)!;
        expect(active.kind).toBe(action);
        expect(previous.status).toBe('superseded');
        expect(receipt.rows[0]).toMatchObject({
            admission: 'queued',
            started: true,
            currentAttempt: active.id,
        });
        expect(b.sent).toHaveLength(3);
        expect(b.sent[2].thread.id).toBe(active.thread);
        if (action === 'relay') {
            expect(active.thread).not.toBe(previous.thread);
            expect(active.from).toBe(previous.id);
            expect(b.sent[2].island.id).toBe(b.second.id);
        } else expect(active.thread).toBe(previous.thread);
    },
);

test('failed batch commit cannot be retried from orphan reservation, even on reopen', async () => {
    const b = await fixture();
    await b.ready();
    const x = b.round(),
        p = await call(b.ep, 'task_round_preview', x);
    b.allow(p);
    const request = { ...x, token: p.token };
    const save = b.db.save.bind(b.db);
    vi.spyOn(b.db, 'save').mockImplementation(() => {
        if (b.t.assignments.length === 2) throw Error('private filesystem detail');
        save();
    });
    await expect(call(b.ep, 'execute_task_round', request)).rejects.toThrow('save_failed');
    expect(b.t.assignments).toHaveLength(1);
    expect(b.disk().tasks[0].authority[0].receipts[0].state).toBe('reserved');
    const ep = await b.reopen();
    await expect(call(ep, 'execute_task_round', request)).rejects.toThrow('request_reused');
    expect(await call(ep, 'task_receipt', { task: x.task, requestId: x.requestId })).toMatchObject({
        state: 'uncertain',
        doNotRetryAutomatically: true,
    });
    expect(s.authority.snapshot(s.tasks.task(b.task))?.receipts[0].state).toBe('uncertain');
    expect(b.sent).toHaveLength(3);
});

test('formal council through tools/call: local permission, receipt, two providers, retry, stop and reload', async () => {
    const b = await fixture();
    const request = b.council;
    expect(await call(b.ep, 'council_start', request)).toMatchObject({ started: false, approved: false });
    await b.grant();
    const preview = await call(b.ep, 'council_preview', {
        question: request.question,
        seats: request.seats,
        rounds: 1,
    });
    expect(preview.covered).toBe(true);
    const result = await call(b.ep, 'council_start', request);
    const c = s.council.items[0];
    expect(result).toMatchObject({ started: true, council: c.id, approved: false });
    expect(c.entries).toHaveLength(2);
    for (const e of c.entries) expect(s.collab.endpoint(e.thread)).toBeUndefined();
    answer(s.active.get(c.entries[0].thread)!);
    s.active.get(c.entries[1].thread)!.n.end('failed');
    await flush();
    const own = { council: c.id };
    const status = await call(b.ep, 'council_status', own);
    expect(status.phase).toBe('paused');
    const retry = { requestId: uuid(), version: status.version, ...own };
    await call(b.ep, 'council_retry', retry);
    expect(c.entries).toHaveLength(3);
    await call(b.ep, 'council_stop', own);
    expect((await call(b.ep, 'council_result', own)).approved).toBe(false);
    await expect(
        call(b.ep, 'task_actions_preview', {
            task: b.task,
            revision: b.t.planRevision,
            requestId: request.requestId,
            rows: [{ assignment: b.a.id, attempt: null, action: 'stop' }],
        }),
    ).rejects.toThrow('request_reused');
    const ep = await b.reopen();
    expect(await call(ep, 'council_start', request)).toMatchObject({ resent: true, council: c.id });
    expect(s.council.items).toHaveLength(1);
    expect((await call(ep, 'council_retry', retry)).resent).toBe(true);
    expect(s.council.items[0].entries).toHaveLength(3);
});

test.each(['codex', 'claude', 'acp', 'dsh'])(
    'fake %s negotiates the new catalog through its actual adapter',
    async family => {
        expect(process.env.COOPLAND_FAKE).toBe('1');
        vi.stubEnv('COOPLAND_SCENARIO', 'plain');
        const root = tempDir(path.resolve('.cache/test/night-provider-'));
        vi.stubEnv('COOPLAND_DATA', root);
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        s = new Service(db, () => {});
        const [codex, claude] = db.settings.islands;
        const acp = {
            ...codex,
            id: uuid(),
            provider: 'acp' as const,
            name: 'ACP',
            args: ['acp'],
            ...(family === 'dsh' && { preset: 'dsh', args: ['--profile', 'acp'] }),
        };
        s.settings({ ...db.settings, islands: [codex, claude, acp] });
        const island = family === 'codex' ? codex : family === 'claude' ? claude : acp;
        const t = s.thread(s.create(s.project(root), island.id));
        expect((await s.collab.endpoint(t.id))!.allows!('coopland_council_status')).toBe(false);
        const grant = await s.council.command({
            op: 'preauthorize',
            origin: t.id,
            islands: [codex.id],
            rounds: 1,
            cap: 3000,
            minutes: 1,
        });
        expect((await s.collab.endpoint(t.id))!.allows!('coopland_council_status')).toBe(true);
        s.send(t.id, '[[coop-tool]] ' + JSON.stringify({ name: 'council_status', args: {} }), t.options);
        await vi.waitFor(() => expect(s.active.has(t.id)).toBe(false), { timeout: 10000 });
        const reply = db.logs[t.id]
            .filter(e => e.kind === 'message.done' && e.data.role === 'assistant')
            .at(-1)?.data.text;
        expect(JSON.parse(reply)).toMatchObject({
            councils: [],
            grants: [{ grant, state: 'active' }],
            approved: false,
        });
    },
    15000,
);

test('no raw credentials from final replies or council requests; handback cites the original seats only', async () => {
    const b = await fixture();
    answer(b.launch(), 'password=fixture');
    await flush();
    const ids = { task: b.task, assignment: b.a.id, attempt: current(b.a)!.id };
    expect(await call(b.ep, 'task_result', ids)).toMatchObject({ reply: null, withheld: true });
    await b.grant();
    await expect(call(b.ep, 'council_start', { ...b.council, question: 'password=fixture' })).rejects.toThrow(
        'sensitive_argument',
    );
    const { council } = await call(b.ep, 'council_start', b.council);
    const c = s.council.items[0];
    for (const phase of ['draft', 'review']) {
        for (const e of c.entries.filter(e => e.step === phase))
            answer(s.active.get(e.thread)!, 'Option ' + e.seat);
        await flush();
    }
    const result = await call(b.ep, 'council_result', { council });
    expect(result.phase).toBe('deciding');
    const handback = await call(b.ep, 'council_handback', {
        council,
        round: result.round,
        version: result.version,
    });
    expect(handback).toMatchObject({
        written: false,
        approved: false,
        taskCreated: false,
        handoff: { id: council },
    });
    expect(handback.draft).toContain('Option');
    const other = await b.start(s.create(b.project, b.first.id, b.options));
    await expect(call(other, 'council_result', { council })).rejects.toThrow('council_not_found');
});

test('an unpersisted stop never interrupts; late token cannot stop a different turn', async () => {
    const b = await fixture(),
        r = b.launch();
    const x = b.actions(b.req('stop')),
        p = await call(b.ep, 'task_actions_preview', x);
    b.allow(p, [b.a.id]);
    vi.spyOn(b.db, 'save').mockImplementationOnce(() => {
        throw Error('private filesystem detail');
    });
    const request = { ...x, token: p.token };
    await expect(call(b.ep, 'execute_task_actions', request)).rejects.toThrow('save_failed');
    expect(b.stop).not.toHaveBeenCalled();
    expect(r.cancel).toBeFalsy();
    await expect(call(b.ep, 'execute_task_actions', request)).rejects.toThrow('stale_preview');
    await expect(call(b.ep, 'task_receipt', { task: b.task, requestId: x.requestId })).rejects.toThrow(
        'receipt_not_found',
    );
});

test.each(['quota', 'budget', 'revoke'])(
    'round fails closed on %s, including final provider preparation',
    async condition => {
        const b = await fixture();
        await b.ready();
        if (condition === 'budget') b.t.budget = 3000;
        const x = b.round();
        const p = await call(b.ep, 'task_round_preview', x),
            grant = b.allow(p);
        if (condition === 'quota') s.limits.values[b.first.id].rejectedReset = Date.now() + 60000;
        b.hold();
        const result = call(b.ep, 'execute_task_round', { ...x, token: p.token });
        if (condition === 'revoke') {
            await result;
            const a = b.t.assignments[1],
                run = s.active.get(current(a)!.thread)!;
            s.operations.command(frame, { action: 'revoke', task: b.task, grant });
            expect(() => run.beforePrompt!()).toThrow();
        } else {
            await expect(result).rejects.toThrow(
                condition === 'budget' ? 'task_budget' : 'quota_unconfirmed',
            );
            expect(b.t.assignments).toHaveLength(1);
            expect(b.t.authority![0].receipts).toHaveLength(0);
        }
        expect(b.sent).toHaveLength(2);
    },
);

test('council revocation before the first send prevents dispatch of the review batch', async () => {
    const b = await fixture(),
        grant = (await b.grant()) as string;
    b.hold();
    await call(b.ep, 'council_start', b.council);
    const c = s.council.items[0];
    await s.council.command({ op: 'revoke', grant });
    for (const e of c.entries.slice()) {
        const r = s.active.get(e.thread)!;
        expect(() => r.beforePrompt!()).toThrow();
        answer(r);
    }
    await flush();
    expect(c.entries).toHaveLength(2);
    expect(c.phase).toBe('paused');
});

test('caller turn ending invalidates both outstanding approval and the head of a waiting queue', async () => {
    const b = await fixture(2);
    b.t.maxParallel = 1;
    await b.fail();
    const other = b.t.assignments[1];
    await b.fail(other);
    const x = b.actions(b.req(), b.req('retry', other)),
        p = await call(b.ep, 'task_actions_preview', x);
    b.allow(p, [b.a.id, other.id]);
    const request = { ...x, token: p.token };
    const result = await call(b.ep, 'execute_task_actions', request);
    expect(result.rows).toMatchObject([{ started: true }, { started: false, queued: true }]);
    const pending = b.actions(b.req('stop'));
    const preview = await call(b.ep, 'task_actions_preview', pending);
    b.allow(preview, [b.a.id]);
    s.active.get(b.co)!.n.end('completed');
    const ep = await b.start();
    await expect(call(ep, 'execute_task_actions', { ...pending, token: preview.token })).rejects.toThrow(
        'stale_preview',
    );
    expect(b.stop).not.toHaveBeenCalled();
    answer(s.active.get(current(b.a)!.thread)!);
    await flush();
    expect(other.attempts).toHaveLength(1);
    expect(other.recovery?.stale).toBe(true);
    expect((await call(ep, 'execute_task_actions', request)).replay).toBe(true);
    expect(s.operations.pending(b.task)).toHaveLength(0);
});

test('an ambiguous council start stays spent after reload even without a council record', async () => {
    const b = await fixture();
    await b.grant();
    vi.spyOn(s.council, 'convene').mockImplementationOnce(() => {
        throw Error('private');
    });
    await expect(call(b.ep, 'council_start', b.council)).rejects.toThrow('start_unconfirmed');
    const ep = await b.reopen();
    await expect(call(ep, 'council_start', b.council)).rejects.toThrow('start_unconfirmed');
    expect(s.council.grants.requests).toHaveLength(1);
    expect(s.council.items).toHaveLength(0);
    expect(b.sent).toHaveLength(2);
});

test('overlapping or unbounded new rows do not create a grant, board change or dispatch', async () => {
    const b = await fixture();
    await b.ready();
    b.t.maxParallel = 2;
    const x = b.round(),
        [row] = x.assignments;
    for (const assignments of [
        [row, { ...row, key: 'C' }],
        [{ ...row, permission: 'full' }],
        [{ ...row, gate: 'auto' }],
        [{ ...row, writeScope: ['src/'] }],
        [{ ...row, budget: null }],
    ]) {
        await expect(call(b.ep, 'task_round_preview', { ...x, assignments })).rejects.toThrow();
    }
    expect(b.sent).toHaveLength(2);
    expect(b.t.assignments).toHaveLength(1);
    expect(s.operations.pending(b.task)).toHaveLength(0);
    expect(b.t.authority).toBeUndefined();
});
