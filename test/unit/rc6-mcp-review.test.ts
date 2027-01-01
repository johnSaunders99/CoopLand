// RC6 MCP-Q: independent review of MCP-A..D. Fake providers, isolated data, no real CLI.
// Each test tries to falsify a claim from the four reports through the real HTTP MCP path.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import type { Endpoint } from '../../src/main/collab-mcp';
import {
    current,
    currentDecision,
    fresh,
    status as boardStatus,
    type Assignment,
    type Input,
    type Task,
} from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

let s: Service, dir: string, root: string, codex: string, twin: string, acp: string;
let co: Thread, board: Task, ep: Endpoint;
const fake = () => ({ async send() {}, async stop() {}, close() {} });

function models() {
    s.models[codex] = [
        { model: 'alpha', efforts: ['low', 'high'], default: true, fastTier: 'priority' },
        { model: 'beta', efforts: ['low'], default: false },
    ];
    // Same provider, no Fast tier.
    s.models[twin] = [{ model: 'gamma', efforts: ['low'], default: true }];
    s.models[acp] = [{ model: 'neon', efforts: ['high'], default: true }];
}
beforeEach(() => {
    dir = tempDir(path.resolve('.cache/test/rc6-mcp-q-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    fs.mkdirSync(path.join(dir, 'project'));
    root = fs.realpathSync.native(path.join(dir, 'project'));
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const [first, second] = db.settings.islands;
    codex = first.id;
    twin = uuid();
    acp = uuid();
    db.settings.islands.push(
        { ...first, id: twin, name: 'Twin' },
        { ...second, id: acp, provider: 'acp', args: ['acp'], name: 'Target' },
    );
    db.configure(db.settings);
    s = new Service(db, () => {});
    models();
    for (const id of [codex, twin, acp]) s.pool.set(id, fake());
    co = s.thread(s.create(s.project(root), codex));
});
afterEach(() => {
    vi.restoreAllMocks();
    s?.close();
    vi.unstubAllEnvs();
});

const row = (key: string, patch: Partial<Input> = {}): Input => ({
    ...fresh(codex, key),
    model: 'alpha',
    title: 'Row ' + key,
    brief: 'private-brief ' + key,
    writeScope: ['src/' + key + '/'],
    ...patch,
});
async function turn(th: Thread) {
    await s.interactive(th.id, 'Status please', th.options);
    return (await s.collab.endpoint(th.id))!;
}
async function open(rows: Input[], setup?: (t: Task) => void) {
    const id = s.tasks.command({
        op: 'fromThread',
        title: 'Board',
        goal: 'private-goal',
        thread: co.id,
        through: 0,
    }) as string;
    board = s.tasks.task(id);
    board.autoDispatch = false;
    board.reportToCoordinator = false;
    board.maxParallel = 4;
    board.draft = { assignments: rows };
    setup?.(board);
    s.tasks.command({ op: 'approve', task: id });
    ep = await turn(co);
}
async function rpc(e: Endpoint, method: string, params: object) {
    const response = await fetch(e.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return (await response.json()).result;
}
async function call(name: string, args: object, e = ep) {
    const result = await rpc(e, 'tools/call', { name: 'coopland_' + name, arguments: args });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}
const names = async (e: Endpoint) =>
    ((await rpc(e, 'tools/list', {})).tools as { name: string }[]).map(t => t.name.slice('coopland_'.length));
const find = (key: string) => board.assignments.find(a => a.key === key)!;
const launch = (key: string) => s.active.get(s.tasks.launch(board, find(key), 'dispatch'))!;
const finish = (th = co) => s.active.get(th.id)?.n.end('completed');
const confirm = (full: string[] = []) =>
    s.tasks.command({
        op: 'confirmPlan',
        task: board.id,
        revision: board.planRevision!,
        phase: 'active',
        full,
    });
const scopeArgs = (a: Assignment, paths: string[], requestId = 'scope') => ({
    task: board.id,
    assignment: a.id,
    attempt: current(a)!.id,
    revision: board.planRevision ?? 0,
    requestId,
    reason: 'private-reason shared helper',
    minutes: 10,
    paths,
});
const decide = (
    a: Assignment,
    action: 'approve' | 'reject' | 'revoke',
    request = board.scopeRequests!.at(-1)!.id,
) =>
    s.taskCommand({
        op: 'scope',
        task: board.id,
        revision: board.planRevision ?? 0,
        assignment: a.id,
        action,
        request,
    });
const byKey = (rows: any[]) => Object.fromEntries(rows.map(x => [x.key, x]));
const attempts = () => Object.fromEntries(board.assignments.map(a => [a.key, a.attempts.length]));
function write(rel: string) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), 'ok');
    // File-system time can trail Date.now(); keep the output newer than the attempt start.
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(root, rel), later, later);
}
// A human pass on a review-gated row: the decision the MCP tools must never revoke.
function accept(key: string) {
    const a = find(key);
    const run = launch(key);
    write('out/' + key + '.md');
    run.n.end('completed');
    expect(boardStatus(board, a)).toBe('review');
    s.tasks.command({ op: 'action', task: board.id, assignment: a.id, action: 'pass' });
    expect(boardStatus(board, a)).toBe('done');
    return JSON.stringify(currentDecision(a));
}

test('without desktop control, the coordinator answers who, where stuck, real Fast, missing outputs and next step over MCP; the queries change nothing', async () => {
    await open(
        [
            row('A', { writeScope: ['src/A/', 'out/A.md'], deliverables: ['out/A.md'] }),
            row('B', { dependsOn: ['A'] }),
            row('C', { writeScope: ['src/C/', 'out/C.md'], deliverables: ['out/C.md'] }),
            row('R', { gate: 'review', writeScope: ['out/R.md'], deliverables: ['out/R.md'] }),
            row('G', { island: twin, model: 'gamma', effort: 'low' }),
        ],
        t => {
            t.codexFast = true;
        },
    );
    const a = launch('A');
    launch('C').n.end('completed');
    const r = launch('R');
    write('out/R.md');
    r.n.end('completed');
    const g = launch('G');
    // Codex only reports a model name, never the Fast tier it actually served.
    a.n.emit('model', { name: 'alpha' });
    a.n.emit('message.delta', { id: 'm', text: 'private-reply' });
    s.tasks.scope.request(a.thread, scopeArgs(find('A'), ['shared/parser.ts']));
    // Let the (mocked) repository stamps of finished attempts land before measuring.
    await vi.waitFor(() => {
        for (const x of board.assignments)
            for (const r of x.attempts) if (r.status !== 'running') expect(r.stamp).toBeDefined();
    });

    const effects = [
        vi.spyOn(s.tasks, 'advance'),
        vi.spyOn(s.tasks, 'launch'),
        vi.spyOn(s.tasks, 'checkReviews'),
        vi.spyOn(s.tasks.scope, 'refresh'),
        vi.spyOn(s.tasks.recovery, 'preview'),
        vi.spyOn(s.tasks.recovery, 'confirm'),
        vi.spyOn(s.limits, 'refresh'),
        vi.spyOn(s.limits, 'manualRefresh'),
        vi.spyOn(s.limits, 'tick'),
        vi.spyOn(s.limits, 'resume'),
        vi.spyOn(s, 'send'),
        vi.spyOn(s.db, 'save'),
    ];
    const snapshot = () => JSON.stringify([s.db.state, s.limits.values, s.monitor.box.items]);
    const before = snapshot();
    const islands = await call('list_islands', {});
    const tasks = await call('list_tasks', {});
    const summary = await call('task_status', { task: board.id, round: 'current', summary: true });
    const status = await call('task_status', { task: board.id });
    const health = await call('task_health', { task: board.id });
    const outputs = await call('task_deliverables', { task: board.id, keys: ['C'] });
    const next = await call('task_recovery_preview', { task: board.id });
    const desktop = await call('desktop_status', {});
    expect(snapshot()).toBe(before);
    for (const spy of effects) expect(spy).not.toHaveBeenCalled();

    const st = byKey(status.assignments),
        hl = byKey(health.assignments);
    // Who is working: exactly the live attempts, on their islands.
    expect(tasks).toEqual([expect.objectContaining({ task: board.id, coordinator: true, codexFast: true })]);
    expect(summary).toMatchObject({ count: 5, matchedCount: 5, assignments: [], counts: { running: 2 } });
    expect(st.A).toMatchObject({
        status: 'running',
        attemptStatus: 'running',
        island: codex,
        attemptCount: 1,
    });
    expect(st.G).toMatchObject({ status: 'running', island: twin });
    // Where it is stuck: the dependency and its downstream reach.
    expect(hl.B).toMatchObject({ reason: 'waiting_dependencies', blockedBy: ['A'], needsHuman: false });
    expect(hl.A.affectedKeys).toEqual(['B']);
    // Real Fast: requested and sent for A, never confirmed by the CLI.
    expect(st.A.requested.fast).toBe(true);
    expect(st.A.active.fast).toBe(true);
    expect(st.A.reported).toEqual({ model: null, effort: null, fast: null });
    // Missing outputs: the approved file, in its real workspace.
    expect(outputs.assignments[0]).toMatchObject({
        key: 'C',
        status: 'missing',
        reason: 'missing_deliverables',
        actions: ['inspect_outputs'],
        deliverables: [{ state: 'missing', path: 'out/C.md', location: 'project' }],
    });
    // Next step: a human review and the outputs, not a retry.
    expect(hl.R).toMatchObject({ reason: 'human_review', needsHuman: true });
    expect(hl.R.actions).toContain('pass');
    expect(health.needsHuman).toBe(true);
    expect(byKey(next.assignments).C.recovery).toMatchObject({ newAttemptOn: null });
    expect(status.scopeRequests).toEqual([
        expect.objectContaining({ state: 'pending', assignment: find('A').id, conflictCount: 0 }),
    ]);
    expect(desktop.computerUse).toEqual({ status: 'unknown', source: null, observedAt: null });
    expect(islands.find((i: any) => i.id === codex)).toMatchObject({ waiting: 1, quota: { known: false } });
    expect(JSON.stringify([islands, tasks, summary, status, health, outputs, next, desktop])).not.toMatch(
        /private-/,
    );
    // P1 evidence (see report): G runs on a model without a Fast tier. The real Codex adapter
    // drops the task preference (codex.ts wantsFast/tier), yet both fields say Fast.
    expect(s.models[twin][0].fastTier).toBeUndefined();
    expect(st.G.requested.fast).toBe(true);
    expect(st.G.active.fast).toBe(true);
    expect(g.preferFast).toBe(true);
});

test('discovery and calls follow the live role: coordinator, ordinary, worker, relay, read-only, plan and disabled collaboration', async () => {
    await open([row('A'), row('B', { permission: 'read' })]);
    const worker = launch('A');
    const wep = (await s.collab.endpoint(worker.thread.id))!;
    const reader = launch('B');
    const rep = (await s.collab.endpoint(reader.thread.id))!;
    const plain = s.thread(s.create(board.project, codex));
    const pep = await turn(plain);
    const source = s.thread(s.create(board.project, codex));
    await turn(source);
    finish(source);
    const dest = s.thread(s.relay(source.id, codex, 'Continue', source.options));
    const dep = (await s.collab.endpoint(dest.id))!;
    const reads = ['list_tasks', 'task_status', 'task_health', 'task_deliverables', 'task_recovery_preview'];
    const board_ = ['append_task_round', 'update_assignment'];
    const list = {
        coordinator: await names(ep),
        plain: await names(pep),
        worker: await names(wep),
        reader: await names(rep),
        relay: await names(dep),
    };
    expect(list.coordinator).toEqual(expect.arrayContaining([...reads, ...board_, 'desktop_status']));
    expect(list.coordinator).not.toContain('request_scope');
    // An ordinary chat can read the project board and start a draft, nothing else.
    expect(list.plain).toEqual(expect.arrayContaining([...reads, 'create_task_draft']));
    expect(list.plain).not.toContain('request_scope');
    // Observation (not P0/P1): the two coordinator-only writes are listed to any writable
    // ordinary chat; every call below is still refused by the host.
    expect(list.plain).toEqual(expect.arrayContaining(board_));
    for (const name of [...reads, ...board_, 'create_task_draft', 'desktop_status']) {
        expect(list.worker).not.toContain(name);
        expect(list.reader).not.toContain(name);
        expect(list.relay).not.toContain(name);
    }
    expect(list.worker).toContain('request_scope');
    expect(list.reader).not.toContain('request_scope');
    expect(list.relay).toContain('read_source');
    const change = {
        task: board.id,
        revision: board.planRevision!,
        requestId: 'x',
        assignment: find('B').id,
        effort: 'low',
    };
    const append = { task: board.id, revision: board.planRevision!, requestId: 'y', assignments: [row('N')] };
    for (const e of [pep, wep, rep, dep]) {
        await expect(call('update_assignment', change, e)).rejects.toThrow();
        await expect(call('append_task_round', append, e)).rejects.toThrow();
    }
    for (const e of [wep, rep, dep])
        await expect(call('task_status', { task: board.id }, e)).rejects.toThrow();
    await expect(call('request_scope', scopeArgs(find('A'), ['shared/x.ts']), ep)).rejects.toThrow();
    await expect(call('request_scope', scopeArgs(find('A'), ['shared/x.ts']), pep)).rejects.toThrow();
    await expect(call('request_scope', scopeArgs(find('A'), ['shared/x.ts']), rep)).rejects.toThrow();
    expect(board.toolPlan).toBeUndefined();
    expect(board.scopeRequests).toBeUndefined();

    // Read-only and plan turns keep reads, lose board writes, even from a cached list.
    board.coordinator!.options.permission = 'read';
    expect(await names(ep)).not.toContain('append_task_round');
    await expect(call('append_task_round', append)).rejects.toThrow(/Read-only/);
    expect((await call('task_status', { task: board.id, summary: true })).count).toBe(2);
    board.coordinator!.options.permission = 'ask';
    const live = s.active.get(co.id)!;
    live.options = { ...live.options, mode: 'plan' };
    await expect(call('update_assignment', change)).rejects.toThrow(/Read-only/);
    live.options = { ...live.options, mode: undefined };

    // Revoked collaboration: nothing is listed and cached names are refused.
    s.db.settings.collab = { ...s.collab.cfg, enabled: false };
    for (const e of [ep, pep, wep]) expect(await names(e)).toEqual([]);
    await expect(call('task_status', { task: board.id })).rejects.toThrow(/No active calling turn/);
    await expect(call('request_scope', scopeArgs(find('A'), ['shared/x.ts']), wep)).rejects.toThrow();
    s.db.settings.collab = { ...s.collab.cfg, enabled: true };
    // An ended turn has no authority either.
    finish();
    await expect(call('task_status', { task: board.id })).rejects.toThrow(/No active calling turn/);
    expect(board.toolPlan).toBeUndefined();
    expect(attempts()).toEqual({ A: 1, B: 1 });
});

test('no duplicate dispatch, no restart of finished work, and a human pass survives MCP changes and queries', async () => {
    await open([
        row('R', { gate: 'review', writeScope: ['out/R.md'], deliverables: ['out/R.md'] }),
        row('A'),
        row('B', { dependsOn: ['A'] }),
    ]);
    const decision = accept('R');
    const version = current(find('R'))!.reviewVersion;
    const a = launch('A');
    const args = {
        task: board.id,
        revision: board.planRevision!,
        requestId: 'move-b',
        assignment: find('B').id,
        island: twin,
        model: 'gamma',
        effort: 'low',
    };
    const [one, two] = await Promise.all([call('update_assignment', args), call('update_assignment', args)]);
    expect(two).toEqual(one);
    expect(one).toMatchObject({ state: 'pending_confirmation', dispatched: false });
    await expect(
        call('update_assignment', { ...args, requestId: 'other', revision: board.planRevision! }),
    ).rejects.toThrow(/pending/);
    finish();
    confirm();
    expect(find('B')).toMatchObject({ island: twin, model: 'gamma', attempts: [] });
    board.autoDispatch = true;
    a.n.end('completed');
    // The original schedule fires once, on the approved route.
    await vi.waitFor(() => expect(attempts()).toEqual({ R: 1, A: 1, B: 1 }));
    expect(s.thread(current(find('B'))!.thread).island).toBe(twin);
    ep = await turn(co);
    expect(await call('update_assignment', args)).toMatchObject({ state: 'applied', dispatched: false });
    for (const key of ['R', 'A', 'B'])
        await expect(
            call('update_assignment', {
                ...args,
                requestId: 'again-' + key,
                revision: board.planRevision!,
                assignment: find(key).id,
                effort: 'high',
                island: undefined,
                model: undefined,
            }),
        ).rejects.toThrow();
    const appendArgs = {
        task: board.id,
        revision: board.planRevision!,
        requestId: 'round-2',
        assignments: [row('N', { dependsOn: ['B'] })],
    };
    expect((await call('append_task_round', appendArgs)).state).toBe('pending_confirmation');
    finish();
    confirm();
    expect(attempts()).toEqual({ R: 1, A: 1, B: 1, N: 0 });
    s.active.get(current(find('B'))!.thread)!.n.end('completed');
    await vi.waitFor(() => expect(attempts()).toEqual({ R: 1, A: 1, B: 1, N: 1 }));
    ep = await turn(co);
    expect(await call('append_task_round', appendArgs)).toMatchObject({
        state: 'applied',
        dispatched: false,
    });
    for (const name of ['task_status', 'task_health', 'task_deliverables', 'task_recovery_preview'])
        await call(name, { task: board.id });
    expect(attempts()).toEqual({ R: 1, A: 1, B: 1, N: 1 });
    // The original human acceptance is the same decision on the same evidence.
    expect(JSON.stringify(currentDecision(find('R')))).toBe(decision);
    expect(current(find('R'))!.reviewVersion).toBe(version);
    expect(boardStatus(board, find('R'))).toBe('done');
    expect((await call('task_health', { task: board.id, keys: ['R'] })).assignments[0]).toMatchObject({
        reason: 'done',
        completion: 'pass',
    });
});

test('no cross-island escalation: read stays read, full/Turbo never travels or returns, Fast needs a tier', async () => {
    await open([
        row('F', { permission: 'full' }),
        row('T', { island: acp, model: 'neon', effort: 'high', permission: 'full' }),
        row('Q', { permission: 'read' }),
        row('P', { fast: true } as Partial<Input>),
    ]);
    find('P').fast = true;
    const base = () => ({ task: board.id, revision: board.planRevision! });
    await expect(
        call('update_assignment', {
            ...base(),
            requestId: 'q',
            assignment: find('Q').id,
            island: acp,
            model: 'neon',
        }),
    ).rejects.toThrow();
    for (const patch of [{ permission: 'full' }, { writeScope: ['x'] }, { gate: 'auto' }, { approved: true }])
        await expect(
            call('update_assignment', {
                ...base(),
                requestId: 'bad',
                assignment: find('F').id,
                effort: 'low',
                ...patch,
            }),
        ).rejects.toThrow();
    for (const patch of [
        { island: acp, model: 'neon', fast: true },
        { island: twin, model: 'gamma', fast: true },
        { model: 'beta', fast: true },
    ])
        await expect(
            call('update_assignment', { ...base(), requestId: 'fast', assignment: find('F').id, ...patch }),
        ).rejects.toThrow();
    // Codex full -> twin: ask, and no board full-access confirmation is needed.
    const moved = await call('update_assignment', {
        ...base(),
        requestId: 'f-out',
        assignment: find('F').id,
        island: twin,
        model: 'gamma',
    });
    expect(moved.change.after).toMatchObject({ island: twin, permission: 'ask', access: 'ask' });
    finish();
    confirm();
    expect(find('F').permission).toBe('ask');
    // Moving back cannot restore full on its own.
    ep = await turn(co);
    const back = await call('update_assignment', {
        ...base(),
        requestId: 'f-back',
        assignment: find('F').id,
        island: codex,
        model: 'alpha',
        preview: true,
    });
    expect(back.after).toMatchObject({ island: codex, permission: 'ask', access: 'ask' });
    // ACP Turbo -> codex: ask; a per-row Fast never follows a move.
    const turbo = await call('update_assignment', {
        ...base(),
        requestId: 't-out',
        assignment: find('T').id,
        island: codex,
        model: 'alpha',
        preview: true,
    });
    expect(turbo).toMatchObject({ before: { access: 'turbo' }, after: { permission: 'ask', access: 'ask' } });
    const p = await call('update_assignment', {
        ...base(),
        requestId: 'p-out',
        assignment: find('P').id,
        island: twin,
        model: 'gamma',
        preview: true,
    });
    expect(p.after).toMatchObject({ fastOverride: null });
    // A new full row proposed by the coordinator still needs the human's explicit full list.
    await call('append_task_round', {
        ...base(),
        requestId: 'full-row',
        assignments: [row('Z', { island: acp, model: 'neon', effort: 'high', permission: 'full' })],
    });
    finish();
    // An appended round re-lists every unstarted full row (T and Z) for explicit confirmation.
    for (const full of [[], ['Z']]) expect(() => confirm(full)).toThrow();
    expect(board.assignments.map(a => a.key)).toEqual(['F', 'T', 'Q', 'P']);
    confirm(['T', 'Z']);
    expect(find('Z').permission).toBe('full');
    expect(attempts()).toEqual({ F: 0, T: 0, Q: 0, P: 0, Z: 0 });
});

test('scope paths cannot escape, alias or be widened after approval', async () => {
    await open([row('W')]);
    const w = find('W');
    const run = launch('W');
    const wep = (await s.collab.endpoint(run.thread.id))!;
    const request = (paths: string[], id: string = uuid()) =>
        call('request_scope', scopeArgs(w, paths, id), wep);
    for (const p of [
        '\\\\?\\' + path.join(root, 'shared', 'x.ts'),
        '\\\\.\\pipe\\x',
        'shared/x.ts:stream',
        'shared/x.ts::$DATA',
        'shared/‮x.ts',
        'shared/x.ts.',
        'shared/x.ts ',
        'shared/con',
        '.ENV',
        '.env.local',
        'deep/.npmrc',
        '.codex/config.toml',
        '.claude/settings.json',
        '.ssh/id',
        '.Git/HEAD',
        'SRC/w/inside.ts',
        'shared\\..\\..\\outside.ts',
        'shared/./x.ts',
        path.join(dir, 'outside.ts'),
    ])
        await expect(request([p])).rejects.toThrow();
    await expect(request(['shared/x.ts', 'SHARED/X.TS'])).rejects.toThrow();
    await expect(request(Array.from({ length: 13 }, (_, i) => 'shared/f' + i + '.ts'))).rejects.toThrow();
    expect(board.scopeRequests).toBeUndefined();

    // Approved file replaced by a hard link or a directory: the grant is gone on use.
    await request(['shared/a.ts'], 'link');
    decide(w, 'approve');
    write('elsewhere/a.ts');
    fs.mkdirSync(path.join(root, 'shared'));
    fs.linkSync(path.join(root, 'elsewhere', 'a.ts'), path.join(root, 'shared', 'a.ts'));
    expect((await request(['shared/a.ts'], 'link')).state).toBe('invalid');
    await request(['shared/b.ts'], 'dir');
    decide(w, 'approve');
    fs.mkdirSync(path.join(root, 'shared', 'b.ts'));
    expect((await request(['shared/b.ts'], 'dir')).state).toBe('invalid');
    // Writes through those spellings never count as authorized.
    run.n.emit('tool.started', {
        type: 'fileChange',
        id: 'w',
        fullPaths: [path.join(root, 'shared', 'a.ts'), path.join(root, 'shared', 'b.ts', 'x')],
    });
    expect(current(w)!.scopeWrites ?? []).toEqual([]);
    expect(w.writeScope).toEqual(['src/W/']);
});

test('CLI permission and file scope stay separate; revocation and the fake clock end a grant everywhere', async () => {
    await open([row('W', { permission: 'full' }), row('X', { permission: 'full' })]);
    const w = find('W'),
        x = find('X');
    const run = launch('W');
    const other = launch('X');
    const wep = (await s.collab.endpoint(run.thread.id))!;
    const xep = (await s.collab.endpoint(other.thread.id))!;
    const file = path.join(root, 'shared', 'parser.ts');
    const health = async () =>
        byKey((await call('task_health', { task: board.id, keys: ['W', 'X'] })).assignments);
    // Full access is not a scope grant.
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts']), wep)).state).toBe('pending');
    decide(w, 'approve');
    expect(w.permission).toBe('full');
    expect(run.options.permission).toBe('full');
    expect(w.writeScope).toEqual(['src/W/']);
    expect(w.allowCommands).toBeUndefined();
    // W's grant is not X's: X's write stays outside, and X cannot get the same file.
    other.n.emit('tool.started', { type: 'fileChange', id: 'x', fullPaths: [file] });
    run.n.emit('tool.started', { type: 'fileChange', id: 'w', fullPaths: [file] });
    expect(current(w)!.scopeWrites).toEqual(['shared/parser.ts']);
    expect(current(x)!.scopeWrites ?? []).toEqual([]);
    expect((await health()).X.outsideScope).toBe(1);
    expect((await health()).W.outsideScope).toBe(0);
    const xq = await call('request_scope', scopeArgs(x, ['shared/parser.ts'], 'x'), xep);
    expect(xq).toMatchObject({ state: 'pending', conflictCount: 1 });
    expect(() => decide(x, 'approve', xq.request)).toThrow();
    decide(x, 'reject', xq.request);
    // The fake clock expires the grant; the same edit is then outside scope.
    const grant = board.scopeRequests!.find(q => q.assignment === w.id)!;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(grant.expiresAt + 1);
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts']), wep)).state).toBe('expired');
    // The earlier write stays attributed to the grant it had; a new one after expiry does not.
    expect((await health()).W.outsideScope).toBe(0);
    run.n.emit('tool.done', { type: 'fileChange', id: 'w2', fullPaths: [file] });
    expect(current(w)!.scopeWrites).toEqual([]);
    expect((await health()).W.outsideScope).toBe(1);
    clock.mockRestore();
    // A fresh request after expiry or revocation needs a fresh human decision.
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts'], 'again'), wep)).state).toBe(
        'pending',
    );
    decide(w, 'approve');
    decide(w, 'revoke');
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts'], 'again'), wep)).state).toBe(
        'revoked',
    );
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts'], 'third'), wep)).state).toBe(
        'pending',
    );
    // A clock moved backwards does not revive anything.
    decide(w, 'approve');
    const third = board.scopeRequests!.at(-1)!;
    const back = vi.spyOn(Date, 'now').mockReturnValue(third.createdAt - 1);
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts'], 'third'), wep)).state).toBe(
        'expired',
    );
    back.mockRestore();
    expect(attempts()).toEqual({ W: 1, X: 1 });
    expect([w.permission, x.permission]).toEqual(['full', 'full']);
});

test('P1: submitting or cancelling another row keeps the worker grant; applying it invalidates the old binding', async () => {
    await open([row('W'), row('X')]);
    const w = find('W');
    const run = launch('W');
    const wep = (await s.collab.endpoint(run.thread.id))!;
    expect(await names(wep)).toContain('request_scope');
    await call('request_scope', scopeArgs(w, ['shared/parser.ts']), wep);
    decide(w, 'approve');
    expect((await call('request_scope', scopeArgs(w, ['shared/parser.ts']), wep)).approved).toBe(true);
    const before = JSON.stringify([w, s.thread(run.thread.id).options, run.options]);
    const original = scopeArgs(w, ['shared/parser.ts']);
    // Only a proposal for a NEW row; W's row, attempt, conversation and CLI settings are untouched.
    const proposal = await call('append_task_round', {
        task: board.id,
        revision: board.planRevision!,
        requestId: 'next',
        assignments: [row('N')],
    });
    expect(proposal.state).toBe('pending_confirmation');
    expect(JSON.stringify([w, s.thread(run.thread.id).options, run.options])).toBe(before);
    // The editor lock advances; it must NOT become the worker's scope revision.
    expect(board.planRevision).not.toBe(original.revision);
    expect(await names(wep)).toContain('request_scope');
    expect((await call('request_scope', original, wep)).approved).toBe(true);
    await expect(call('request_scope', scopeArgs(w, ['shared/parser.ts'], 'retry'), wep)).rejects.toThrow(
        /No current assignment or stale revision/,
    );
    s.tasks.scope.refresh(board);
    expect(board.scopeRequests![0].state).toBe('approved');
    run.n.emit('tool.started', {
        type: 'fileChange',
        id: 'w',
        fullPaths: [path.join(root, 'shared', 'parser.ts')],
    });
    expect(current(w)!.scopeWrites).toEqual(['shared/parser.ts']);
    expect((await call('task_health', { task: board.id, keys: ['W'] })).assignments[0].outsideScope).toBe(0);
    finish();
    s.tasks.command({ op: 'cancelRound', task: board.id, revision: board.planRevision! });
    expect(await names(wep)).toContain('request_scope');
    expect((await call('request_scope', original, wep)).approved).toBe(true);
    expect(attempts()).toEqual({ W: 1, X: 0 });

    ep = await turn(co);
    await call('append_task_round', {
        task: board.id,
        revision: board.planRevision!,
        requestId: 'apply',
        assignments: [row('N')],
    });
    finish();
    confirm();
    s.tasks.scope.refresh(board);
    expect(board.scopeRequests![0].state).toBe('invalid');
    expect(s.tasks.scope.caller(s.thread(run.thread.id))).toBeUndefined();
    expect(await names(wep)).not.toContain('request_scope');
    await expect(call('request_scope', original, wep)).rejects.toThrow(
        /No current assignment or stale revision/,
    );
    run.n.emit('tool.done', {
        type: 'fileChange',
        id: 'after-apply',
        fullPaths: [path.join(root, 'shared', 'parser.ts')],
    });
    expect(current(w)!.scopeWrites ?? []).toEqual([]);
    ep = await turn(co);
    expect((await call('task_health', { task: board.id, keys: ['W'] })).assignments[0].outsideScope).toBe(1);
    expect(attempts()).toEqual({ W: 1, X: 0, N: 0 });
});
