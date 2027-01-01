import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tools, validate, type Endpoint } from '../../src/main/collab-mcp';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fresh, type Input } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

let s: Service, chat: Thread, row: Input;
beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/task-tools-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    chat = s.thread(s.create(s.project(root), db.settings.islands[0].id));
    row = { ...fresh(chat.island), effort: '', title: 'Check', brief: 'Private brief', writeScope: ['src/'] };
});
afterEach(() => {
    vi.restoreAllMocks();
    s.close();
    vi.unstubAllEnvs();
});

const create = (assignments = [row]) => ({
    requestId: 'create-at-zero',
    revision: 0,
    title: 'Board',
    goal: 'Private goal',
    assignments,
});
async function start(t = chat) {
    s.pool.set(s.key(t), { async send() {}, async stop() {}, close() {} });
    await s.interactive(t.id, 'Plan', t.options);
    return (await s.collab.endpoint(t.id))!;
}
async function rpc(e: Endpoint, name?: string, args: unknown = {}) {
    const response = await fetch(e.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: name ? 'tools/call' : 'tools/list',
            params: name ? { name: 'coopland_' + name, arguments: args } : {},
        }),
    });
    if (!response.ok) throw Error(String(response.status));
    const { result } = await response.json();
    if (!name) return result.tools.map((x: { name: string }) => x.name);
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}
test('same-revision draft replay keeps preflight without borrowing a later plan', async () => {
    const ep = await start();
    const args = create([{ ...row, requires: ['desktop'] }]);
    const receipt = await rpc(ep, 'create_task_draft', args);
    expect(receipt.preflight[0]).toMatchObject({ blocked: true, key: row.key });
    expect(await rpc(ep, 'create_task_draft', args)).toEqual(receipt);
    await rpc(ep, 'update_task_draft', {
        task: receipt.task,
        revision: 1,
        requestId: 'replacement',
        assignments: [{ ...row, key: 'B' }],
    });
    const replay = await rpc(ep, 'create_task_draft', args);
    expect(replay).not.toHaveProperty('preflight');
    expect(replay).toMatchObject({ revision: 1, task: receipt.task, approved: false, dispatched: false });
});
const finish = () => s.active.get(chat.id)!.n.end('completed');
const inbox = () => s.monitor.box.items.filter(i => i.kind === 'draft' && i.state === 'open');
function reopen() {
    const root = s.db.root;
    s.close();
    s = new Service(new Store(root), () => {});
    chat = s.thread(chat.id);
}

test('worker and formal schemas reject unknown or missing fields, and ordinary chats cannot read a relay source', async () => {
    for (const t of tools) {
        expect(() => validate(t.name, { extra: 1 })).toThrow();
        if (t.inputSchema.required.length) expect(() => validate(t.name, {})).toThrow();
    }
    expect(() => validate('coopland_wait_worker', { worker: 'id', seconds: 51 })).toThrow();
    expect(() => validate('coopland_worker_result', { worker: 'id', json: 1 })).toThrow();
    expect(() =>
        validate('coopland_send_worker', { worker: 'id', prompt: 'p', behavior: 'overwrite' }),
    ).toThrow();
    expect(() => validate('coopland_start_worker', { island: 'i', prompt: ' ', access: 'full' })).toThrow();
    const ep = await start();
    expect(await rpc(ep)).not.toContain('coopland_read_source');
    await expect(rpc(ep, 'read_source')).rejects.toThrow();
});

test('task_status filters intersect, summary stays small, and no filter changes the legacy board order', async () => {
    const ep = await start();
    const { task } = await rpc(ep, 'create_task_draft', create([{ ...row, key: '33' }]));
    const read = (filter = {}) => rpc(ep, 'task_status', { task, ...filter });
    for (const filter of [
        { round: '1' },
        { round: 0 },
        { round: 1.5 },
        { round: 'latest' },
        { keys: [] },
        { keys: [' '] },
        { keys: Array(129).fill('a') },
        { assignment: [row.key] },
        { summary: 1 },
        { project: chat.project },
        { thread: chat.id },
    ])
        await expect(read(filter)).rejects.toThrow(/Invalid/);
    expect(await read({ round: 'current' })).toMatchObject({
        currentRound: null,
        assignments: [{ assignment: null, key: '33', status: 'draft' }],
    });
    finish();
    const t = s.tasks.task(task);
    t.autoDispatch = false;
    s.tasks.command({ op: 'approve', task });
    const [first] = t.assignments;
    const extra = Array.from({ length: 85 }, (_, i) => ({
        ...row,
        key: String(i + 34),
        title: 'Next ' + i,
        dependsOn: ['33'],
        model: 'neon',
    }));
    s.tasks.command({ op: 'edit', task, assignments: [first, ...extra] });
    const before = t.assignments.find(a => a.key === '35')!;
    const other = s.db.settings.islands[1].id;
    s.models[other] = [{ model: 'moved', default: false, efforts: ['low'] }];
    s.tasks.command({
        op: 'edit',
        task,
        assignments: t.assignments.map(a =>
            a === before ? { ...a, island: other, model: 'moved', effort: 'low' } : a,
        ),
    });
    t.roundDraft = [{ ...row, key: '35', model: 'not-approved' }];
    // Same bearer, new live calling turn. Read-only turns must still see the current board.
    chat.options.permission = 'read';
    await start();
    expect(await rpc(ep, 'list_tasks')).toMatchObject([
        {
            task,
            count: 86,
            currentRound: 2,
            currentCount: 85,
            coordinator: true,
            coordinatorIsland: chat.island,
            revision: t.planRevision,
        },
    ]);
    const [source, destination] = await rpc(ep, 'list_islands');
    expect(source).toMatchObject({
        taskSlots: { limit: t.maxParallel, available: t.maxParallel, running: 0 },
        waiting: 85,
    });
    expect(destination.waiting).toBe(1);
    const summary = await read({ summary: true });
    expect(summary).toMatchObject({
        count: 86,
        matchedCount: 86,
        counts: { ready: 1, blocked: 85 },
        assignments: [],
    });
    expect(JSON.stringify(summary).length).toBeLessThan(2000);
    expect(await read({ round: 1 })).toMatchObject({
        count: 86,
        matchedCount: 1,
        assignments: [
            {
                key: '33',
                assignment: first.id,
                round: 1,
                status: 'ready',
            },
        ],
    });
    const selected = await read({ round: 'current', keys: ['33', '35', '37'] });
    expect(selected).toMatchObject({
        count: 86,
        matchedCount: 2,
        assignments: [
            {
                assignment: before.id,
                round: 2,
                key: '35',
                island: other,
                requested: { model: 'moved', effort: 'low' },
                dependsOn: ['33'],
                blockedBy: ['33'],
                status: 'blocked',
                reported: { model: null, effort: null, fast: null },
            },
            { key: '37', island: chat.island, requested: { model: 'neon' } },
        ],
    });
    expect((await read({ assignment: before.id })).assignments).toEqual([selected.assignments[0]]);
    expect((await read({ assignment: before.id, round: 1 })).assignments).toEqual([]);
    expect((await read()).assignments.map((a: Input) => a.key)).toEqual(t.assignments.map(a => a.key));
    for (const view of ['task_health', 'task_deliverables', 'task_recovery_preview']) {
        expect(await rpc(ep, view, { task, round: 'current', keys: ['33', '35'] })).toMatchObject({
            matchedCount: 1,
            assignments: [
                { key: '35', assignment: before.id, blockedBy: ['33'], reason: 'waiting_dependencies' },
            ],
        });
        expect(await rpc(ep, view, { task, summary: true })).toMatchObject({
            matchedCount: 86,
            assignments: [],
            counts: { waiting_dependencies: 85, manual_dispatch: 1 },
        });
        for (const field of ['project', 'thread', 'path', 'confirm', 'retry', 'refresh', 'target'])
            await expect(rpc(ep, view, { task, [field]: 'unexpected' })).rejects.toThrow(/Invalid/);
    }
    expect(s.active.size).toBe(1);
    expect(t.assignments.every(a => !a.attempts.length)).toBe(true);
});

test('desktop status proves this authenticated request only, not a desktop control session', async () => {
    const ep = await start();
    const since = Date.now();
    const result = await rpc(ep, 'desktop_status');
    expect(result).toEqual({
        mcp: { status: 'available', source: 'tools/call', observedAt: expect.any(Number) },
        computerUse: { status: 'unknown', source: null, observedAt: null },
    });
    expect(result.mcp.observedAt).toBeGreaterThanOrEqual(since);
    await expect(rpc(ep, 'desktop_status', { computerUse: true })).rejects.toThrow();
    finish();
    await expect(rpc(ep, 'desktop_status')).rejects.toThrow(/active/);
    await start();
    expect((await rpc(ep, 'desktop_status')).computerUse.status).toBe('unknown');
});

test('fake provider uses the injected endpoint to create a board draft without another turn', async () => {
    s.send(
        chat.id,
        '[[coop-tool]] ' + JSON.stringify({ name: 'create_task_draft', args: create() }),
        chat.options,
    );
    await vi.waitFor(() => expect(s.active.has(chat.id)).toBe(false), { timeout: 10000 });
    expect(s.tasks.tasks).toHaveLength(1);
    expect(s.tasks.tasks[0]).toMatchObject({
        id: chat.task,
        phase: 'draft',
        assignments: [],
        planRevision: 1,
    });
    expect(s.db.logs[chat.id].filter(e => e.kind === 'turn.started')).toHaveLength(1);
    const reply = s.db.logs[chat.id].find(e => e.kind === 'message.done' && e.data.role === 'assistant');
    expect(JSON.parse(reply!.data.text)).toMatchObject({
        task: chat.task,
        approved: false,
        dispatched: false,
    });
});

test('island capacity is scoped, quota is cached and sanitized, no refresh or scheduling', async () => {
    const ep = await start();
    const id = chat.island;
    const task = s.tasks.command({
        op: 'create',
        project: chat.project,
        title: 'Queue',
        goal: 'Private',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = false;
    t.maxParallel = 2;
    t.draft = { assignments: [row, { ...row, key: 'B', dependsOn: [row.key] }] };
    s.tasks.command({ op: 'approve', task });
    s.tasks.tasks.push({ ...t, id: uuid(), project: uuid() });
    const window = {
        id: 'primary',
        label: 'Weekly',
        resetsAt: 456,
        usedPct: 25,
        raw: 'private-window',
        labelMsg: { code: 'quota.weekly', args: { env: 'private-nested' } },
    };
    const model = { model: 'fixture', default: true, efforts: [], env: 'private-model' };
    s.models[id] = [model];
    s.island(id).home = 'private-home';
    s.limits.values[id] = {
        island: id,
        observedAt: 123,
        source: 'codex-read',
        provider: 'codex',
        windows: [window],
        allowed: null,
        error: 'private-error',
    };
    const refresh = vi.spyOn(s.limits, 'refresh');
    const advance = vi.spyOn(s.tasks, 'advance');
    const [first, other] = await rpc(ep, 'list_islands');
    expect(first).toMatchObject({
        workerSlots: { limit: s.collab.cfg.maxWorkers, available: s.collab.freeSlots(chat.id) },
        waiting: 2,
        taskSlots: null,
        busy: true,
        quota: {
            source: 'codex-read',
            observedAt: 123,
            allowed: null,
            readFailed: true,
            windows: [{ id: 'primary', usedPct: 25, resetsAt: 456 }],
        },
    });
    expect(first.asOf).toBeGreaterThan(first.quota.observedAt);
    expect(JSON.stringify(first)).not.toContain('private-');
    expect(other).toMatchObject({ waiting: 0, quota: { observedAt: null, source: null, allowed: null } });
    s.active.get(chat.id)!.backgroundAuto = true;
    expect((await rpc(ep, 'list_islands'))[0].waiting).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
});

test('board changes invalidate outstanding requests; a refreshed version does not permit replacing human edits', async () => {
    const ep = await start();
    const { task } = await rpc(ep, 'create_task_draft', create());
    const edited = [{ ...row, title: 'Keep this edit' }];
    s.tasks.command({ op: 'autosave', task, revision: 1, phase: 'draft', assignments: edited, excluded: [] });
    const update = { task, requestId: 'replace', assignments: [row] };
    await expect(rpc(ep, 'update_task_draft', { ...update, revision: 1 })).rejects.toThrow(/Stale/);
    await expect(rpc(ep, 'update_task_draft', { ...update, revision: 2 })).rejects.toThrow(/edited/);
    expect(s.tasks.task(task).draft?.assignments).toEqual(edited);
    expect(s.tasks.task(task).planRevision).toBe(2);
});

test('MCP draft → review inbox → explicit board confirmation, never worker dispatch or permission consent', async () => {
    const ep = await start();
    const names = [
        'list_tasks',
        'task_status',
        'task_health',
        'task_deliverables',
        'task_recovery_preview',
        'desktop_status',
        'create_task_draft',
        'update_task_draft',
        'submit_task_draft',
        'append_task_round',
        'update_assignment',
    ].map(n => 'coopland_' + n);
    expect(await rpc(ep)).toEqual(expect.arrayContaining(names));
    // Codex checks this same registry before forwarding a local tool call.
    expect(tools.map(t => t.name)).toEqual(expect.arrayContaining(names));
    expect(await rpc(ep, 'list_tasks')).toEqual([]);
    const { task } = await rpc(ep, 'create_task_draft', create());
    const t = s.tasks.task(task);
    expect(t).toMatchObject({
        phase: 'draft',
        assignments: [],
        coordinator: { thread: chat.id },
        planRevision: 1,
    });
    expect(chat).toMatchObject({ task, role: 'coordinator' });
    const change = {
        task,
        revision: 1,
        requestId: 'replace',
        assignments: [{ ...row, permission: 'full', gate: 'review' }],
    };
    expect(await rpc(ep, 'update_task_draft', change)).toMatchObject({ revision: 2, submitted: false });
    expect(inbox()).toHaveLength(0);
    await expect(rpc(ep, 'submit_task_draft', { task, revision: 1, requestId: 'stale' })).rejects.toThrow(
        /Stale/,
    );
    await expect(rpc(ep, 'update_task_draft', { ...change, requestId: 'stale' })).rejects.toThrow(/Stale/);
    const submit = { task, revision: 2, requestId: 'send' };
    const receipt = await rpc(ep, 'submit_task_draft', submit);
    expect(receipt).toEqual({ task, revision: 3, submitted: true, approved: false, dispatched: false });
    expect(await rpc(ep, 'submit_task_draft', submit)).toEqual(receipt);
    expect(inbox().map(i => i.task)).toEqual([task]);
    expect(t.assignments).toEqual([]);
    expect(t.approvedAt).toBeUndefined();
    expect(s.db.state.threads).toHaveLength(1);
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(chat.options.permission).toBe('ask');
    expect(await rpc(ep, 'task_status', { task })).toMatchObject({
        phase: 'draft',
        revision: 3,
        coordinator: true,
        submitted: true,
        assignments: [{ key: row.key, permission: 'full', status: 'draft' }],
    });
    await expect(
        rpc(ep, 'update_task_draft', { ...change, revision: 3, requestId: 'after' }),
    ).rejects.toThrow();
    await expect(rpc(ep, 'start_worker', { island: chat.island, prompt: 'run' })).rejects.toThrow(/Approve/);
    await expect(rpc(ep, 'approve', { task })).rejects.toThrow();
    finish();
    await expect(rpc(ep, 'list_tasks')).rejects.toThrow();
    const confirm = {
        op: 'confirmPlan' as const,
        phase: 'draft' as const,
        task,
        revision: 3,
        full: [row.key],
    };
    t.autoDispatch = false;
    expect(() => s.tasks.command({ ...confirm, full: [] })).toThrow();
    expect(() => s.tasks.command({ ...confirm, revision: 2 })).toThrow();
    s.tasks.command(confirm);
    expect(inbox()).toHaveLength(0);
    expect(t.phase).toBe('active');
    const next = await start();
    expect(await rpc(next, 'task_status', { task })).toMatchObject({
        phase: 'active',
        assignments: [{ status: 'ready' }],
    });
    await expect(
        rpc(next, 'update_task_draft', { ...change, revision: t.planRevision, requestId: 'active' }),
    ).rejects.toThrow();
    expect(t.assignments[0].attempts).toEqual([]);
});

test('concurrent requests, key order, restart, delayed replay, deletion and conflicting request IDs', async () => {
    const ep = await start();
    const [first, second] = await Promise.all([
        rpc(ep, 'create_task_draft', create()),
        rpc(ep, 'create_task_draft', create()),
    ]);
    expect(first).toEqual(second);
    expect(s.tasks.tasks).toHaveLength(1);
    const { task } = first;
    await expect(rpc(ep, 'create_task_draft', { ...create(), title: 'Changed' })).rejects.toThrow(
        /Request ID/,
    );
    await expect(rpc(ep, 'create_task_draft', { ...create(), requestId: 'second' })).rejects.toThrow();
    const update = { task, revision: 1, requestId: 'change-at-one', assignments: [{ ...row, key: 'B' }] };
    const saved = await rpc(ep, 'update_task_draft', update);
    const submit = { task, revision: 2, requestId: 'review-at-two' };
    const submitted = await rpc(ep, 'submit_task_draft', submit);
    finish();
    reopen();
    const next = await start();
    expect(await rpc(next, 'create_task_draft', create())).toEqual(first);
    expect(
        await rpc(next, 'update_task_draft', {
            ...update,
            assignments: [Object.fromEntries(Object.entries(update.assignments[0]).reverse())],
        }),
    ).toEqual(saved);
    expect(await rpc(next, 'submit_task_draft', submit)).toEqual(submitted);
    expect(s.tasks.task(task).planRevision).toBe(3);
    expect(inbox()).toHaveLength(1);
    expect(fs.readFileSync(path.join(s.db.root, 'state.json'), 'utf8')).not.toMatch(
        /create-at-zero|change-at-one|review-at-two|clmcp_/,
    );
    finish();
    s.tasks.command({ op: 'delete', task });
    await expect(rpc(await start(), 'create_task_draft', create())).rejects.toThrow();
    expect(s.tasks.tasks).toHaveLength(0);
});

test('disabled collaboration, revoked bearer, read-only and plan turns reject cached writes', async () => {
    const ep = await start();
    const run = s.active.get(chat.id)!;
    for (const options of [{ permission: 'read' as const }, { permission: 'full' as const, mode: 'plan' }]) {
        run.options = { ...chat.options, ...options };
        expect(await rpc(ep)).not.toContain('coopland_create_task_draft');
        expect(await rpc(ep, 'list_tasks')).toEqual([]);
        await expect(rpc(ep, 'create_task_draft', create())).rejects.toThrow(/Read-only/);
    }
    run.options = chat.options;
    s.settings({ ...s.db.settings, collab: { ...s.collab.cfg, enabled: false } });
    expect(s.collab.endpoint(chat.id)).toBeUndefined();
    await expect(rpc(ep, 'create_task_draft', create())).rejects.toThrow('403');
    expect(s.tasks.tasks).toHaveLength(0);
});

test('scope comes only from the live original thread, never a supplied project or another coordinator', async () => {
    const ep = await start();
    const { task } = await rpc(ep, 'create_task_draft', create());
    const other = s.thread(s.create(chat.project, chat.island));
    const same = await start(other);
    expect(await rpc(same, 'list_tasks')).toMatchObject([{ task, coordinator: false }]);
    expect(JSON.stringify(await rpc(same, 'task_status', { task }))).not.toMatch(
        /Private|src\/|options|thread/,
    );
    const elsewhere = path.join(s.db.root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    const project = s.project(elsewhere);
    const foreign = await start(s.thread(s.create(project, chat.island)));
    expect(await rpc(foreign, 'list_tasks')).toEqual([]);
    await expect(rpc(foreign, 'task_status', { task })).rejects.toThrow(/not found/);
    for (const name of ['task_health', 'task_deliverables', 'task_recovery_preview']) {
        await expect(rpc(foreign, name, { task })).rejects.toThrow(/not found/);
        const draft = await rpc(same, name, { task });
        expect(draft).toMatchObject({ phase: 'draft', assignments: [{ reason: 'draft' }] });
        expect(JSON.stringify(draft)).not.toMatch(/Private|src\/|options|thread/);
    }
    await expect(rpc(same, 'create_task_draft', { ...create(), project })).rejects.toThrow();
    for (const target of [same, foreign]) {
        const args = { task, revision: 1, requestId: 'steal' };
        await expect(rpc(target, 'update_task_draft', { ...args, assignments: [row] })).rejects.toThrow();
        await expect(rpc(target, 'submit_task_draft', args)).rejects.toThrow();
    }
    expect((await rpc(same, 'create_task_draft', create())).task).not.toBe(task);
    expect(s.tasks.task(task).planRevision).toBe(1);
});

test('derived threads and background work cannot use a cached list or call through the parent', async () => {
    const ep = await start();
    const run = s.active.get(chat.id)!;
    const denied = async () => {
        expect(await rpc(ep)).not.toContain('coopland_list_tasks');
        await expect(rpc(ep, 'list_tasks')).rejects.toThrow();
        await expect(rpc(ep, 'create_task_draft', create())).rejects.toThrow();
    };
    const link = { thread: uuid(), turn: uuid() };
    for (const patch of [
        { delegatedFrom: { ...link, depth: 1 } },
        { workerAccess: 'full' },
        { assignment: uuid() },
        { relayFrom: link },
        { relayTo: uuid() },
        { council: { id: uuid(), origin: uuid() } },
    ]) {
        Object.assign(chat, patch);
        await denied();
        for (const key of Object.keys(patch)) Reflect.deleteProperty(chat, key);
    }
    run.backgroundAuto = true;
    await denied();
    run.backgroundAuto = false;
    s.db.work[chat.id] = [
        {
            id: uuid(),
            type: 'subagent',
            title: 'Subtask',
            origin: 'agent',
            turnId: run.localTurn!,
            startedAt: 1,
            background: true,
            status: 'running',
        },
    ];
    await denied();
    expect(s.tasks.tasks).toHaveLength(0);
});

test('validate the entire plan including 128/129, nested injection, dependencies, paths and catalog before publication', async () => {
    const ep = await start();
    const rows = Array.from({ length: 128 }, (_, i) => ({
        ...row,
        key: String(i),
        dependsOn: i ? [String(i - 1)] : [],
    }));
    for (const assignments of [
        [],
        [...rows, { ...row, key: 'extra' }],
        [row, row],
        [{ ...row, dependsOn: [row.key] }],
        [{ ...row, writeScope: ['../outside'] }],
        [{ ...row, island: uuid() }],
        [{ ...row, model: 'absent' }],
        [{ ...row, attempts: [] }],
        [{ ...row, brief: ep.token }],
        [{ ...row, budget: -1 }],
        [{ ...row, permission: 'turbo' }],
        [{ ...row, deliverables: [null] }],
    ])
        await expect(rpc(ep, 'create_task_draft', { ...create(), assignments })).rejects.toThrow();
    for (const field of [
        'op',
        'source',
        'full',
        'autoDispatch',
        'approvedAt',
        'coordinator',
        'phase',
        'codexFast',
    ])
        await expect(rpc(ep, 'create_task_draft', { ...create(), [field]: true })).rejects.toThrow();
    expect(s.tasks.tasks).toHaveLength(0);
    expect(chat.task).toBeUndefined();
    const { task } = await rpc(ep, 'create_task_draft', create(rows));
    expect(s.tasks.task(task).draft?.assignments).toHaveLength(128);
    expect(await rpc(ep, 'submit_task_draft', { task, revision: 1, requestId: 'review' })).toMatchObject({
        submitted: true,
    });
    expect(s.tasks.task(task).assignments).toEqual([]);
});

test('failed state writes roll back links, revisions, receipts and inbox; submission rechecks live paths', async () => {
    const ep = await start();
    const fail = () =>
        vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
            throw Error('disk');
        });
    fail();
    await expect(rpc(ep, 'create_task_draft', create())).rejects.toThrow('disk');
    expect(chat.task).toBeUndefined();
    expect(s.tasks.tasks).toHaveLength(0);
    const { task } = await rpc(ep, 'create_task_draft', create());
    const t = s.tasks.task(task);
    const update = {
        task,
        revision: 1,
        requestId: 'update',
        assignments: [{ ...row, deliverables: ['file'] }],
    };
    fail();
    await expect(rpc(ep, 'update_task_draft', update)).rejects.toThrow('disk');
    expect(t.planRevision).toBe(1);
    expect(t.draft?.assignments[0].deliverables).toEqual([]);
    await rpc(ep, 'update_task_draft', update);
    const submit = { task, revision: 2, requestId: 'review' };
    fail();
    await expect(rpc(ep, 'submit_task_draft', submit)).rejects.toThrow('disk');
    fs.mkdirSync(path.join(s.db.root, 'file'));
    await expect(rpc(ep, 'submit_task_draft', submit)).rejects.toThrow();
    expect(t.planRevision).toBe(2);
    expect(t.draftTurn).toBeUndefined();
    expect(inbox()).toHaveLength(0);
});
