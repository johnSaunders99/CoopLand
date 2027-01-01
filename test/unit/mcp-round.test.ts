import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { taskPermission, validate, type Endpoint } from '../../src/main/collab-mcp';
import { TaskPage } from '../../src/renderer/task-page';
import { LanguageContext } from '../../src/renderer/language';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import { fresh, signature, type Input, type Task, type Assignment } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const frame = {};
let s: Service, th: Thread, board: Task, endpoint: Endpoint;
let codex: string, other: string, acp: string;
const append = 'append_task_round',
    update = 'update_assignment';
const make = (key: string, patch: Partial<Input> = {}): Input => ({
    ...fresh(codex, key),
    model: 'alpha',
    title: 'Check ' + key,
    brief: 'Internal instructions',
    writeScope: ['src/' + key],
    ...patch,
});
function setupModels() {
    s.models[codex] = [
        { model: 'alpha', efforts: ['low', 'high'], default: true, fastTier: 'priority' },
        { model: 'beta', efforts: ['low'], default: false },
    ];
    s.models[other] = [{ model: 'gamma', efforts: ['low'], default: true }];
    s.models[acp] = [{ model: 'neon', efforts: ['high', 'xhigh'], default: true }];
}
beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/mcp-round-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const [first, second] = db.settings.islands;
    codex = first.id;
    other = second.id;
    acp = uuid();
    db.settings.islands.push({ ...second, id: acp, provider: 'acp', args: ['acp'], name: 'Target' });
    db.configure(db.settings);
    s = new Service(db, () => {});
    setupModels();
    th = s.thread(s.create(s.project(root), codex));
});
afterEach(() => {
    vi.restoreAllMocks();
    s?.close();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

async function start(chat = th) {
    s.pool.set(s.key(chat), { async send() {}, async stop() {}, close() {} });
    await s.interactive(chat.id, 'Coordinate', chat.options);
    return (await s.collab.endpoint(chat.id))!;
}
const finish = () => s.active.get(th.id)!.n.end('completed');
async function open(rows: Input[], done = false) {
    const task = s.tasks.command({
        op: 'fromThread',
        title: 'Board',
        goal: 'Work',
        thread: th.id,
        through: 0,
    }) as string;
    board = s.tasks.task(task);
    board.autoDispatch = false;
    board.reportToCoordinator = false;
    board.draft = { assignments: rows };
    s.tasks.command({ op: 'approve', task });
    if (done) {
        for (const a of board.assignments) complete(a);
        board.autoDispatch = true;
    }
    endpoint = await start();
}
function complete(a: Assignment) {
    a.attempts.push({
        id: uuid(),
        n: 1,
        thread: '',
        kind: 'dispatch',
        status: 'completed',
        startedAt: 1,
        endedAt: 2,
        turns: [],
    });
    a.doneBy = 'auto';
}
async function reopen() {
    const root = s.db.root;
    s.close();
    s = new Service(
        new Store(root),
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    setupModels();
    board = s.tasks.task(board.id);
    th = s.thread(th.id);
    endpoint = await start();
}
async function call(name: string, args: object, e = endpoint) {
    const response = await fetch(e.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'coopland_' + name, arguments: args },
        }),
    });
    const { result } = await response.json();
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}
const status = (query = {}) => call('task_status', { task: board.id, ...query });
const request = (requestId = 'next') => ({ task: board.id, revision: board.planRevision!, requestId });
const cancel = () => s.tasks.command({ op: 'cancelRound', task: board.id, revision: board.planRevision! });
const confirm = (full: string[] = [], revision = board.planRevision!) =>
    s.tasks.command({ op: 'confirmPlan', task: board.id, revision, phase: 'active', full });
const row = (key: string) => board.assignments.find(a => a.key === key)!;
const change = (key: string) => ({ ...request(), assignment: row(key).id, effort: 'low' });
const snapshot = () => JSON.parse(JSON.stringify(board.assignments));
const render = () =>
    renderToStaticMarkup(
        createElement(
            LanguageContext.Provider,
            { value: s.db.settings.language },
            createElement(TaskPage, {
                t: board,
                s: s.snapshot(),
                now: Date.now(),
                act: async () => {},
                open: () => {},
                leave: () => {},
                answer: () => {},
            }),
        ),
    );

test('86 done stay on the same active board: atomic append, duplicate, restart, discard and a fresh round', async () => {
    await open(
        Array.from({ length: 86 }, (_, n) => make(String(n + 1))),
        true,
    );
    row('36').doneBy = 'user';
    const original = snapshot(),
        task = board.id;
    const assignments = [
        make('87', {
            dependsOn: ['86'],
            permission: 'full',
            budget: 3000,
            gate: 'review',
            isolate: true,
            deliverables: ['src/87'],
        }),
        make('88', { dependsOn: ['87'] }),
    ];
    expect(await status({ summary: true })).toMatchObject({
        count: 86,
        phase: 'active',
        counts: { done: 86 },
    });
    const args = { ...request(), assignments };
    const [one, two] = await Promise.all([call(append, args), call(append, args)]);
    expect(two).toEqual(one);
    expect(one).toMatchObject({
        task,
        revision: args.revision + 1,
        state: 'pending_confirmation',
        applied: false,
        dispatched: false,
        change: { keys: ['87', '88'] },
    });
    expect(board.roundDraft?.slice(-2)).toEqual(assignments);
    expect(board.assignments).toEqual(original);
    expect(board.roundStarts?.[2]).toBeUndefined();
    expect(s.tasks.tasks).toHaveLength(1);
    expect(s.db.state.threads).toHaveLength(1);
    expect(await call('task_health', { task, summary: true })).toMatchObject({
        taskState: 'next_round_pending',
        allDone: true,
    });
    await expect(call(append, { ...args, assignments: [make('89')] })).rejects.toThrow(/already used/);
    await expect(call(append, { ...request('new'), assignments })).rejects.toThrow(/pending/);
    expect(() => confirm(['87'])).toThrow();
    finish();
    await reopen();
    expect(await call(append, args)).toEqual(one);
    expect(board.roundDraft?.slice(-2)).toEqual(assignments);
    expect(render()).toContain('Check 88');
    cancel();
    expect(board.roundDraft).toBeUndefined();
    expect(board.assignments).toEqual(original);
    expect((await call(append, args)).state).toBe('cancelled');
    finish();
    await reopen();
    expect((await call(append, args)).state).toBe('cancelled');
    await expect(call(append, { ...args, requestId: 'old' })).rejects.toThrow(/Stale/);
    board.autoDispatch = false;
    const freshArgs = { ...request('replacement'), assignments };
    const staged = await call(append, freshArgs);
    finish();
    expect(() => confirm([])).toThrow();
    expect(() =>
        s.tasks.command({ op: 'edit', task, revision: staged.revision, assignments: board.roundDraft! }),
    ).toThrow();
    await s.authority.attachPanel().command(frame, {
        action: 'environment',
        task: board.id,
        revision: board.planRevision ?? 0,
        capability: 'git',
        state: 'available',
        confirmed: true,
    });
    confirm(['87']);
    expect(() => confirm(['87'], staged.revision)).toThrow();
    expect(board.assignments.slice(0, 86)).toEqual(original);
    expect(board.assignments.slice(-2)).toMatchObject(
        assignments.map(a => ({ ...a, round: 2, attempts: [] })),
    );
    await reopen();
    expect(await call(append, freshArgs)).toMatchObject({
        state: 'applied',
        applied: true,
        dispatched: false,
    });
    expect(await status({ round: 'current' })).toMatchObject({
        task,
        currentRound: 2,
        count: 88,
        matchedCount: 2,
        pendingChange: null,
    });
    expect(s.db.state.threads).toHaveLength(1);
});

test('a finished stage can continue; only board approval admits the new work to auto-dispatch once', async () => {
    await open([make('A')], true);
    board.stageEnds = { 1: { at: Date.now(), signature: signature(board) } };
    const args = { ...request(), assignments: [make('B', { dependsOn: ['A'] })] };
    const preview = await call(append, { ...args, preview: true });
    expect(preview).toMatchObject({ state: 'proposed', keys: ['B'], revision: args.revision });
    expect(board.roundDraft).toBeUndefined();
    const staged = await call(append, args);
    finish();
    await Promise.resolve();
    expect(s.db.state.threads).toHaveLength(1);
    expect(board.assignments).toHaveLength(1);
    confirm();
    expect(row('B').attempts).toHaveLength(1);
    expect(row('B').attempts[0].status).toBe('running');
    expect(() => confirm([], staged.revision)).toThrow();
    endpoint = await start();
    expect((await call(append, args)).state).toBe('applied');
    expect(row('B').attempts).toHaveLength(1);
    expect(s.db.state.threads).toHaveLength(2);
});

test('35 only: stable ID, dependency chain, review, cross-island access reset, eight localized board previews', async () => {
    await open([
        make('33'),
        make('35', {
            dependsOn: ['33'],
            budget: 8000,
            permission: 'full',
            gate: 'review',
            deliverables: ['src/35'],
        }),
        make('36'),
        make('37', {
            island: acp,
            model: 'neon',
            effort: 'xhigh',
            permission: 'full',
            dependsOn: ['35', '36'],
        }),
    ]);
    complete(row('36'));
    row('36').doneBy = 'user';
    const before = snapshot();
    const args = { ...request(), assignment: row('35').id, island: acp, model: 'neon', effort: 'xhigh' };
    await expect(call(update, { ...args, assignment: '35' })).rejects.toThrow();
    const preview = await call(update, { ...args, preview: true });
    expect(preview).toMatchObject({
        state: 'proposed',
        pendingConfirmation: false,
        before: { access: 'full' },
        after: { island: acp, access: 'ask' },
    });
    expect(board.roundDraft).toBeUndefined();
    expect(th.taskRequests).toBeUndefined();
    const staged = await call(update, args);
    expect(staged).toMatchObject({ state: 'pending_confirmation', dispatched: false, applied: false });
    expect(await call(update, args)).toEqual(staged);
    await expect(call(update, { ...args, assignment: row('37').id })).rejects.toThrow(/already used/);
    expect(board.assignments).toEqual(before);
    const pending = await status({ assignment: args.assignment });
    expect(pending.assignments[0]).toMatchObject({ island: codex, requested: { model: 'alpha' } });
    expect(pending.pendingChange.after).toMatchObject({
        island: acp,
        model: 'neon',
        effort: 'xhigh',
        permission: 'ask',
    });
    expect(JSON.stringify(pending)).not.toContain('Internal instructions');
    finish();
    for (const lang of languages) {
        setLanguage(lang);
        s.db.settings.language = lang;
        const html = render();
        for (const text of [
            'route-review',
            'alpha',
            'neon',
            tr('roundTool.proposed'),
            tr('roundTool.discard'),
        ])
            expect(html).toContain(text);
    }
    expect(() =>
        s.tasks.command({
            op: 'autosave',
            task: board.id,
            revision: staged.revision,
            phase: 'active',
            assignments: [make('37')],
            excluded: [],
        }),
    ).toThrow();
    const original37 = row('37');
    confirm();
    expect(row('37')).toBe(original37);
    expect(board.assignments).toEqual(
        before.map((a: Assignment) =>
            a.key === '35'
                ? {
                      ...a,
                      island: acp,
                      model: 'neon',
                      effort: 'xhigh',
                      permission: 'ask',
                      approvedRoute: expect.any(String),
                  }
                : a,
        ),
    );
    await reopen();
    expect(await call(update, args)).toMatchObject({ state: 'applied', applied: true });
    const saved = await status({ keys: ['35', '37'] });
    expect(saved.assignments).toMatchObject([
        { key: '35', assignment: args.assignment, permission: 'ask', status: 'blocked' },
        { key: '37', permission: 'full', dependsOn: ['35', '36'] },
    ]);
    expect(saved.lastChange).toMatchObject({
        state: 'applied',
        assignment: args.assignment,
        operation: update,
        currentRevision: saved.revision,
    });
    expect(board.roundStarts?.[2]).toBeUndefined();
});

test('no transfer of Turbo, full access or read-only escalation; same-island full requires fresh confirmation', async () => {
    await open([
        make('A', { island: acp, model: 'neon', permission: 'full' }),
        make('B', { permission: 'read' }),
        make('C', { permission: 'full' }),
    ]);
    await expect(
        call(update, { ...request(), assignment: row('B').id, island: acp, model: 'neon' }),
    ).rejects.toThrow();
    const preview = await call(update, {
        ...request(),
        assignment: row('A').id,
        island: codex,
        preview: true,
    });
    expect(preview).toMatchObject({
        before: { access: 'turbo' },
        after: { model: '', effort: '', permission: 'ask' },
    });
    await call(update, change('C'));
    finish();
    expect(() => confirm()).toThrow();
    confirm(['C']);
    expect(row('C')).toMatchObject({ effort: 'low', permission: 'full' });
});

test.each([true, false])(
    'Fast %s affects only 35, including the live adapter request, not task default',
    async fast => {
        await open([make('35'), make('37')]);
        board.codexFast = !fast;
        const args = { ...request(), assignment: row('35').id, fast };
        await call(update, args);
        await expect(call(update, { ...args, fast: !fast })).rejects.toThrow(/already used/);
        finish();
        confirm();
        await reopen();
        expect((await status()).assignments.map((a: any) => a.requested.fast)).toEqual([fast, !fast]);
        expect(row('37').fast).toBeUndefined();
        expect(board.codexFast).toBe(!fast);
        const sent: boolean[] = [];
        s.pool.set(codex, {
            async send(r) {
                sent.push(!!(r.options.fast || r.preferFast));
            },
            async stop() {},
            close() {},
        });
        for (const a of board.assignments)
            s.tasks.command({ op: 'action', task: board.id, assignment: a.id, action: 'dispatch' });
        expect(sent).toEqual([fast, !fast]);
        expect((await status()).assignments.map((a: any) => a.active.fast)).toEqual(sent);
        expect(await call(update, args)).toMatchObject({ applied: true, dispatched: false });
        expect(board.assignments.map(a => a.attempts.length)).toEqual([1, 1]);
    },
);

test('rejects stale models, unsupported effort or Fast, scopes, invalid graphs, budget and injected fields', async () => {
    await open([make('35')]);
    for (const name of [append, update]) expect(taskPermission('coopland_' + name)).toBe('write');
    for (const patch of [
        { permission: 'full' },
        { key: '35' },
        { assignment: undefined },
        { fast: 1 },
        { gate: 'auto' },
        { dependsOn: [] },
        { budget: null },
        { writeScope: [] },
        { approved: true },
        { op: 'approve' },
        { dispatch: true },
        { requestId: '' },
        { revision: -1 },
    ])
        expect(() => validate('coopland_update_assignment', { ...change('35'), ...patch })).toThrow();
    for (const patch of [
        { model: 'missing' },
        { model: 'beta', effort: 'high' },
        { model: 'beta', fast: true },
        { island: other, model: 'alpha' },
        { island: other, model: 'gamma', fast: true },
        { island: uuid() },
        { effort: 'high' },
    ])
        await expect(call(update, { ...change('35'), ...patch })).rejects.toThrow();
    for (const assignments of [
        [],
        [make('35')],
        [make('A', { dependsOn: ['x'] })],
        [make('A', { dependsOn: ['B'] }), make('B', { dependsOn: ['A'] })],
        [make('A', { budget: 1 })],
        [make('A', { model: 'gamma' })],
        [make('A', { writeScope: ['../out'] })],
        [make('A', { deliverables: ['x/'] })],
        Array.from({ length: 128 }, (_, i) => make('X' + i)),
    ])
        await expect(call(append, { ...request(), assignments })).rejects.toThrow();
    s.db.settings.islands[0].model = 'missing';
    await expect(call(append, { ...request(), assignments: [make('B', { model: '' })] })).rejects.toThrow();
    expect(th.taskRequests).toBeUndefined();
    expect(board.roundDraft).toBeUndefined();
});

test('rechecks budget and catalog before approval, even after a successful preview', async () => {
    await open([make('35', { budget: 1000 })]);
    s.db.settings.budgetAction = 'stop';
    const totals = vi.spyOn(s.limits, 'totals').mockReturnValue(2000);
    await expect(call(update, change('35'))).rejects.toThrow();
    totals.mockReturnValue(0);
    await call(update, { ...change('35'), fast: true });
    finish();
    totals.mockReturnValue(2000);
    expect(() => confirm()).toThrow();
    totals.mockReturnValue(0);
    delete s.models[codex][0].fastTier;
    expect(() => confirm()).toThrow();
    s.models[codex] = [];
    expect(() => confirm()).toThrow();
    expect(row('35').effort).toBe('high');
    setupModels();
    confirm();
    expect(row('35').fast).toBe(true);
});

test('rechecks paths and competing manual budget changes; never overwrites a saved draft', async () => {
    await open([make('35')]);
    const extra = path.join(s.db.root, 'extra');
    fs.mkdirSync(extra);
    const project = s.db.state.projects.find(p => p.id === board.project)!;
    project.extra = [extra];
    const pathName = path.join(extra, 'report');
    await call(append, { ...request('paths'), assignments: [make('B', { deliverables: [pathName] })] });
    finish();
    fs.mkdirSync(pathName);
    expect(() => confirm()).toThrow();
    delete project.extra;
    expect(() => confirm()).toThrow();
    cancel();
    endpoint = await start();
    const old = change('35');
    s.tasks.command({ op: 'budget', task: board.id, assignment: row('35').id, cap: 8000 });
    await expect(call(update, old)).rejects.toThrow(/Stale/);
    await call(update, change('35'));
    finish();
    s.tasks.command({ op: 'budget', task: board.id, assignment: row('35').id, cap: 10000 });
    expect(() => confirm()).toThrow();
    cancel();
    const manual = [make('35', { title: 'Human change', budget: 10000 })];
    s.tasks.command({
        op: 'autosave',
        task: board.id,
        phase: 'active',
        revision: board.planRevision!,
        assignments: manual,
        excluded: [],
    });
    await reopen();
    await expect(call(append, { ...request('more'), assignments: [make('C')] })).rejects.toThrow(/pending/);
    await expect(call(update, { ...change('35'), requestId: 'other' })).rejects.toThrow(/pending/);
    expect(board.roundDraft).toEqual(manual);
    expect(row('35').budget).toBe(10000);
});

test('human edits of a round own the next revision; receipts never claim the original was applied', async () => {
    await open([make('35')]);
    const args = { ...request(), assignments: [make('B')] };
    const proposal = await call(append, args);
    const rows = [...board.roundDraft!.slice(0, 1), make('B', { title: 'Human replacement' })];
    s.tasks.command({
        op: 'autosave',
        task: board.id,
        phase: 'active',
        revision: proposal.revision,
        assignments: rows,
        excluded: [],
    });
    expect((await call(append, args)).change.edited).toBe(true);
    await expect(call(append, { ...request('overwrite'), assignments: args.assignments })).rejects.toThrow();
    finish();
    expect(() => confirm([], proposal.revision)).toThrow();
    confirm();
    await reopen();
    expect((await call(append, args)).state).toBe('modified');
    expect(row('B').title).toBe('Human replacement');
});

test('approval loses to a real dispatch on the original settings, including a Fast-only change', async () => {
    await open([make('35')]);
    const a = row('35');
    await call(update, { ...request(), assignment: a.id, fast: true });
    s.tasks.command({ op: 'action', task: board.id, assignment: a.id, action: 'dispatch' });
    expect((await status()).pendingChange.stale).toBe(true);
    finish();
    expect(() => confirm()).toThrow();
    expect(render()).toContain(tr('roundTool.expired'));
    cancel();
    expect(() => s.tasks.launch(board, a, 'dispatch')).toThrow();
    expect(a.attempts).toHaveLength(1);
    expect(a.fast).toBeUndefined();
});

test('a different valid island default cannot take a reviewed route at approval or first dispatch', async () => {
    await open([make('35')]);
    const args = { ...change('35'), model: '' };
    await call(update, args);
    finish();
    const island = s.island(codex);
    island.model = 'beta';
    expect(() => confirm()).toThrow();
    island.model = '';
    confirm();
    island.model = 'beta';
    expect(() =>
        s.tasks.command({ op: 'action', task: board.id, assignment: args.assignment, action: 'dispatch' }),
    ).toThrow();
    expect(row('35').attempts).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(1);
});

test('only one competing request can win; a reused display key cannot receive the stale change', async () => {
    await open([make('35'), make('37')]);
    const args = change('35');
    const results = await Promise.allSettled([
        call(update, args),
        call(update, { ...args, requestId: 'different', fast: true }),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(th.taskRequests).toHaveLength(1);
    finish();
    row('35').id = uuid();
    expect(() => confirm()).toThrow();
    expect(row('35').effort).toBe('high');
    expect(row('37').effort).toBe('high');
    cancel();
    endpoint = await start();
    await expect(call(update, { ...args, ...request('new') })).rejects.toThrow();
});

test('rejects all attempt history, recovery, manual completion, halted and pending worktrees', async () => {
    await open([make('35')]);
    const a = row('35');
    complete(a);
    delete a.doneBy;
    for (const status of [
        'running',
        'failed',
        'stopped',
        'paused',
        'completed',
        'superseded',
        'missing',
    ] as const) {
        a.attempts[0].status = status;
        await expect(call(update, change('35'))).rejects.toThrow();
    }
    a.attempts = [];
    a.doneBy = 'user';
    await expect(call(update, change('35'))).rejects.toThrow();
    delete a.doneBy;
    a.recovery = { stale: true } as Assignment['recovery'];
    await expect(call(update, change('35'))).rejects.toThrow();
    delete a.recovery;
    board.halted = { at: Date.now(), stopped: [] };
    await expect(call(update, change('35'))).rejects.toThrow();
    await expect(call(append, { ...request(), assignments: [make('B')] })).rejects.toThrow();
    delete board.halted;
    vi.spyOn(s.worktrees, 'isPreparing').mockReturnValue(true);
    await expect(call(update, change('35'))).rejects.toThrow();
    expect(th.taskRequests).toBeUndefined();
});

test('live coordinator access is rechecked for cached tools and a second chat cannot write', async () => {
    await open([make('35')]);
    const second = await start(s.thread(s.create(th.project, codex)));
    const foreign = await start(
        s.thread(s.create(s.project(tempDir(path.resolve('.cache/test/mcp-other-'))), codex)),
    );
    const args = change('35');
    for (const ep of [second, foreign]) {
        await expect(call(update, args, ep)).rejects.toThrow();
        await expect(call(append, { ...request(), assignments: [make('B')] }, ep)).rejects.toThrow();
    }
    board.coordinator!.options.permission = 'read';
    await expect(call(update, args)).rejects.toThrow(/Read-only/);
    await expect(call(append, { ...request(), assignments: [make('B')] })).rejects.toThrow(/Read-only/);
    finish();
    await expect(call(update, args)).rejects.toThrow(/active/);
    expect(th.taskRequests).toBeUndefined();
});

test('disk failure rolls back proposal, approval and cancellation with their receipts', async () => {
    await open([make('35')]);
    const args = change('35');
    const fail = () =>
        vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
            throw Error('disk');
        });
    fail();
    await expect(call(update, args)).rejects.toThrow('disk');
    expect(board.roundDraft).toBeUndefined();
    expect(board.planRevision).toBe(args.revision);
    expect(th.taskRequests).toBeUndefined();
    await call(update, args);
    finish();
    fail();
    expect(() => confirm()).toThrow('disk');
    expect(row('35').effort).toBe('high');
    fail();
    expect(() => cancel()).toThrow('disk');
    expect(th.taskRequests?.at(-1)?.state).toBe('pending_confirmation');
    expect(board.roundDraft).toBeDefined();
    cancel();
    await reopen();
    expect((await call(update, args)).state).toBe('cancelled');
});
