import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Claude } from '../../src/main/providers/claude';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { taskStatus, type TaskQuery } from '../../src/main/task-observation';
import { fresh, type Assignment } from '../../src/shared/tasks';
import type { Thread, Event } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function setup() {
    const root = tempDir(path.resolve('.cache/test/mcp-observation-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = (service = new Service(db, () => {}));
    const project = s.project(root);
    const [codex, claude] = db.settings.islands;
    const caller = s.thread(s.create(project, codex.id));
    const task = s.tasks.command({ op: 'create', project, title: 'Board', goal: 'secret-goal' }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.codexFast = true;
    t.budget = 20000;
    s.models[codex.id] = [{ model: 'requested', default: false, efforts: ['high'] }];
    t.draft = {
        assignments: [
            { ...fresh(codex.id, 'A'), model: 'requested', title: 'A', brief: 'secret-brief', budget: 10000 },
            { ...fresh(claude.id, 'B'), title: 'B', brief: 'Test [[fake:plain]]', effort: '' },
        ],
    };
    s.tasks.command({ op: 'approve', task });
    const [a, b] = t.assignments;
    const read = (filter: TaskQuery = {}) => taskStatus(s, t, caller, { task, ...filter });
    const attach = (row: Assignment, th = s.thread(s.create(project, row.island))) => {
        th.task = task;
        th.assignment = row.id;
        th.title = 'secret-title';
        th.remote = 'secret-remote';
        const turn = uuid();
        row.attempts.push({
            id: uuid(),
            n: row.attempts.length + 1,
            thread: th.id,
            turns: [turn],
            kind: row.attempts.length ? 'continue' : 'dispatch',
            startedAt: 10,
            status: 'running',
        });
        return { th, turn };
    };
    return { s, db, read, task, t, a, b, attach, caller, codex, claude };
}

function journal(th: Thread, turnId: string, ...events: [Event['kind'], number, Event['data']][]): Event[] {
    return events.map(([kind, at, data]) => ({ threadId: th.id, turnId, kind, at, seq: at, data }));
}
const unknown = { model: null, effort: null, fast: null };

test('no island, catalog, historic draft or staged override stands in for assignment or provider evidence', () => {
    const { t, a, b, read, codex, s } = setup();
    codex.model = 'island-default';
    codex.effort = 'max';
    s.models[codex.id] = [{ model: 'requested', fastTier: 'priority', default: true, efforts: ['max'] }];
    delete a.round;
    delete b.round;
    t.roundDraft = [{ ...a, model: 'future' }];
    b.model = '["route","model"]';
    const view = read();
    expect(view.rounds).toEqual([{ round: 1, inferred: true, count: 2 }]);
    expect(view.assignments[0]).toMatchObject({
        assignment: a.id,
        attempt: null,
        attemptCount: 0,
        round: 1,
        roundInferred: true,
        requested: { model: 'requested', effort: 'high', fast: true },
        conversation: null,
        active: null,
        permissionDiffers: null,
        reported: unknown,
        lastProgressAt: null,
        budget: { cap: 10000, usedTokens: null, lastUsageAt: null },
    });
    expect(view.assignments[1]).toMatchObject({
        requested: { model: b.model, fast: false, effort: null },
        reported: unknown,
    });
    expect(JSON.stringify(view)).not.toMatch(/island-default|future|secret-/);
});

test('latest attempt only, never a superseded turn, child, previous context or heartbeat; usage still counts retries once', () => {
    const { a, b, db, t, read, attach } = setup();
    const prior = attach(b);
    b.attempts[0].status = 'superseded';
    const { th, turn } = attach(b, prior.th);
    th.options = { permission: 'full', effort: 'high', model: 'alias', budget: 3000 };
    const first = journal(
        th,
        prior.turn,
        ['turn.started', 12, {}],
        ['model', 13, { name: 'old', fast: true, effort: 'high' }],
        ['usage', 14, { scope: 'live', input: 100 }],
        ['usage', 15, { scope: 'final', input: 40 }],
        ['turn.ended', 16, { status: 'failed' }],
    );
    const next = journal(
        th,
        turn,
        ['turn.started', 20, { task: t.id, effort: 'high' }],
        ['message.done', 21, { role: 'user', text: 'secret-prompt' }],
        ['context', 22, { model: 'old' }],
        ['model', 23, { parent: 'secret-child', name: 'child', effort: 'high' }],
        ['rateLimit', 24, { raw: 'secret-rate' }],
    );
    db.logs[th.id] = [...first, ...next];
    const row = () => read({ assignment: b.id }).assignments[0];
    expect(row()).toMatchObject({
        attemptCount: 2,
        attempt: b.attempts[1].id,
        permission: 'ask',
        conversation: { model: 'alias', permission: 'full', turnBudget: 3000 },
        turnRequestedEffort: 'high',
        permissionDiffers: true,
        turnStartedAt: 20,
        reported: unknown,
        lastProgressAt: null,
        budget: { usedTokens: 40 },
    });
    db.logs[th.id].push(
        ...journal(
            th,
            turn,
            ['model', 25, { name: 'served', effort: 'low', fast: false }],
            ['message.done', 26, { role: 'assistant', text: 'secret-reply' }],
            ['usage', 27, { estimated: true, input: 900, reported: { input: 5 } }],
            ['activity', 28, { label: 'secret-activity' }],
            ['rateLimit', 29, {}],
        ),
        ...journal(th, prior.turn, ['model', 30, { name: 'late' }]),
    );
    expect(row()).toMatchObject({
        lastProgressAt: 26,
        lastProgressKind: 'message.done',
        reported: {
            model: { value: 'served', at: 25 },
            effort: { value: 'low', at: 25 },
            fast: { value: false, at: 25 },
        },
        budget: { usedTokens: 45, lastUsageAt: 27 },
    });
    const other = attach(a);
    db.logs[other.th.id] = journal(
        other.th,
        other.turn,
        ['turn.started', 31, {}],
        ['usage', 32, { unreported: true, estimatedInput: 10 }],
        ['turn.ended', 33, { status: 'failed' }],
    );
    const view = read();
    expect(view.budget).toMatchObject({ usedTokens: 45, missingTurns: 1, cap: 20000 });
    expect(view.assignments[0].budget).toMatchObject({ usedTokens: null, missingTurns: 1 });
    for (const value of ['secret-', th.id, turn, prior.turn, 'child', 'old', 'late'])
        expect(JSON.stringify(view)).not.toContain(value);
});

test('handoff and pending recovery separate current from next route and exclude foreign or unlinked conversations', () => {
    const { s, db, read, a, attach, t, codex, claude, caller } = setup();
    const previous = attach(a);
    db.logs[previous.th.id] = journal(
        previous.th,
        previous.turn,
        ['turn.started', 10, {}],
        ['model', 11, { name: 'obsolete' }],
        ['usage', 12, { input: 8 }],
    );
    a.attempts[0].status = 'superseded';
    a.island = claude.id;
    a.model = 'current';
    const { th, turn } = attach(a);
    previous.th.relayTo = th.id;
    th.relayFrom = { thread: previous.th.id, turn: previous.turn };
    db.logs[th.id] = journal(
        th,
        turn,
        ['turn.started', 15, {}],
        ['model', 16, { name: 'served' }],
        ['usage', 17, { input: 7 }],
    );
    a.recovery = {
        revision: 'secret-revision',
        row: {
            task: t.id,
            assignment: a.id,
            attempt: a.attempts[1].id,
            turn,
            reason: 'quota',
            progress: 'partial',
            action: 'relay',
            before: { ...th.options, island: claude.id, access: 'ask' },
            after: { ...th.options, island: codex.id, access: 'ask', model: 'next' },
        },
    };
    expect(read().assignments[0]).toMatchObject({
        island: claude.id,
        requested: { model: 'current' },
        reported: { model: { value: 'served' } },
        recovery: { island: codex.id, model: 'next' },
        budget: { usedTokens: 15 },
    });
    th.project = uuid();
    expect(read().assignments[0]).toMatchObject({
        conversation: null,
        reported: unknown,
        budget: { usedTokens: 8 },
    });
    expect(() => taskStatus(s, t, { ...caller, project: th.project }, {})).toThrow('Task not found');
    th.project = caller.project;
    th.assignment = uuid();
    expect(read().assignments[0].reported).toEqual(unknown);
});

test('Codex task Fast is sampled per run, never confirmed by a request, catalog or current toggle', () => {
    const { s, a, t, read, codex } = setup();
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} });
    const id = s.tasks.launch(t, a, 'dispatch');
    const run = s.active.get(id)!;
    run.n.emit('model', { name: a.model });
    s.models[codex.id] = [{ model: a.model!, default: true, efforts: ['high'], fastTier: 'fast' }];
    t.codexFast = false;
    expect(read().assignments[0]).toMatchObject({
        requested: { fast: false },
        conversation: { fast: false },
        active: { model: 'requested', effort: 'high', fast: true },
        reported: unknown,
    });
    run.n.end('failed');
    expect(read().assignments[0]).toMatchObject({ active: null, reported: unknown });
    s.thread(id).options.mode = 'plan';
    expect(read().assignments[0]).toMatchObject({
        conversation: { permission: 'ask', access: 'read' },
        permissionDiffers: false,
        accessDiffers: true,
    });
});

test('credential-like board fields and provider metadata are not serialized into observations', () => {
    const { a, b, t, attach, read, db } = setup();
    const { th, turn } = attach(b);
    a.title = 'ACCESS_TOKEN=private-value';
    a.model = 'Bearer private-value';
    th.options.model = 'clmcp_' + 'f'.repeat(64);
    t.title = 'PRIVATE_KEY=private-value';
    db.logs[th.id] = journal(
        th,
        turn,
        ['turn.started', 1, {}],
        ['model', 2, { name: th.options.model, raw: 'private-value' }],
        ['approval.requested', 3, { id: 'approval', title: 'private-value' }],
    );
    const result = read();
    expect(JSON.stringify(result)).not.toMatch(/private-value|clmcp_|ACCESS_TOKEN|PRIVATE_KEY/);
    expect(result.assignments[1].reported).toEqual(unknown);
});

test('promoted coordinator excludes earlier turns and late corrections; a bare Codex session can report a model', () => {
    const { t, caller, read, db } = setup();
    caller.task = t.id;
    caller.role = 'coordinator';
    t.coordinator = {
        thread: caller.id,
        island: caller.island,
        options: { ...caller.options, permission: 'full' },
        afterSeq: 12,
    };
    db.logs[caller.id] = journal(
        caller,
        'before',
        ['turn.started', 10, {}],
        ['usage', 11, { input: 999 }],
        ['model', 12, { name: 'before' }],
    );
    expect(read().coordinatorInfo?.reported).toEqual(unknown);
    db.logs[caller.id].push(
        ...journal(
            caller,
            'current',
            ['turn.started', 15, { effort: 'low' }],
            ['usage', 16, { input: 0 }],
            ['model', 17, { name: 'session' }],
        ),
        { ...db.logs[caller.id][1], seq: 18, at: 18 },
    );
    expect(read()).toMatchObject({
        coordinator: true,
        coordinatorPermission: 'full',
        coordinatorInfo: {
            conversation: { permission: 'ask' },
            permissionDiffers: true,
            reported: { model: { value: 'session', at: 17, source: 'codex-session' }, effort: null },
        },
        budget: { usedTokens: 0 },
    });
    // Matching Plan modes have the same effective access despite the saved permission difference.
    t.coordinator.options.mode = caller.options.mode = 'plan';
    expect(read().coordinatorInfo).toMatchObject({ permissionDiffers: true, accessDiffers: false });
});

test('fake Claude main assistant speed and model override the init selection, not the task request', async () => {
    const { s, t, b, read } = setup();
    // The replay's first input including cache creation exceeds the small test cap.
    t.budget = null;
    const id = s.tasks.launch(t, b, 'dispatch');
    await vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 10000 });
    const row = read({ keys: ['B'] }).assignments[0];
    expect(row.attemptStatus).toBe('completed');
    expect(row.reported).toMatchObject({
        model: { value: 'claude-opus-5-5', source: 'claude-message' },
        effort: null,
        fast: { value: false, source: 'claude-message' },
    });
    expect(row.budget.usedTokens).toBeGreaterThan(0);
    expect(row.lastProgressAt).toBeGreaterThan(0);
});

test('fake ACP reports its session selection, not a guessed effort or Codex speed; full is local Turbo', async () => {
    const { s, db, t, b, read, codex } = setup();
    const acp = { ...codex, id: uuid(), provider: 'acp' as const, args: ['acp'], name: 'ACP' };
    s.settings({ ...db.settings, islands: [...db.settings.islands, acp] });
    t.budget = null;
    s.hooks.models(acp.id, [
        {
            model: 'gemini-4-neon',
            default: true,
            efforts: ['low'],
            capabilities: { effort: { state: 'available', source: 'acp-config' } },
        },
    ]);
    Object.assign(b, { island: acp.id, permission: 'full', effort: 'low' });
    const id = s.tasks.launch(t, b, 'dispatch');
    await vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 10000 });
    expect(read({ keys: ['B'] }).assignments[0]).toMatchObject({
        attemptStatus: 'completed',
        requested: { model: null, fast: false, effort: 'low' },
        conversation: { permission: 'full', access: 'turbo' },
        reported: {
            model: { value: 'gemini-4-neon', source: 'acp-selection' },
            effort: { value: 'low', source: 'acp-selection' },
            fast: null,
        },
    });
});

test('Claude query approval uses the registry; only explicit primary reports can confirm effort and speed', () => {
    const { s, t, claude, read } = setup();
    const th = s.thread(s.create(t.project, claude.id));
    th.role = 'coordinator';
    th.task = t.id;
    t.coordinator = { thread: th.id, island: th.island, options: th.options };
    s.pool.set(s.key(th), { async send() {}, async stop() {}, close() {} });
    s.send(th.id, 'Check', th.options);
    const run = s.active.get(th.id)!;
    run.collab = { token: 'fixture', url: 'http://127.0.0.1' };
    const adapter = new Claude(s.hooks);
    adapter.run = run;
    const write = vi.fn();
    adapter.wire = { write } as unknown as Claude['wire'];
    adapter.message({ type: 'system', subtype: 'init', model: 'initial', effort: 'low' });
    const message = { model: 'served', id: 'msg', usage: { speed: 'fast' }, content: [] };
    adapter.message({ type: 'assistant', message });
    adapter.message({ type: 'assistant', isReplay: true, message: { ...message, model: 'replay' } });
    expect(read().coordinatorInfo?.reported).toMatchObject({
        model: { value: 'served', source: 'claude-message' },
        effort: { value: 'low', source: 'claude-init' },
        fast: { value: true, source: 'claude-message' },
    });
    for (const tool of ['list_tasks', 'task_status', 'update_task_draft', 'task_status_extra']) {
        adapter.message({
            type: 'control_request',
            request_id: tool,
            request: { subtype: 'can_use_tool', tool_name: 'mcp__coopland__coopland_' + tool, input: {} },
        });
    }
    expect(write).toHaveBeenCalledTimes(2);
    expect([...run.approvals.keys()]).toEqual(['update_task_draft', 'task_status_extra']);
});

test('ACP never borrows requested effort, prior selection, Fast or child reports when readback is absent', () => {
    const { s, db, b, attach, read, codex } = setup();
    const acp = { ...codex, id: uuid(), provider: 'acp' as const, args: ['acp'], name: 'ACP' };
    s.settings({ ...db.settings, islands: [...db.settings.islands, acp] });
    Object.assign(b, { island: acp.id, effort: 'low' });
    const { th, turn } = attach(b);
    db.logs[th.id] = journal(
        th,
        turn,
        ['turn.started', 11, { effort: 'low' }],
        ['model', 12, { name: 'initial', effort: 'high' }],
        ['model', 13, { name: 'next', fast: true }],
        ['model', 14, { name: 'child', parent: 'p', effort: 'low' }],
    );
    expect(read({ keys: ['B'] }).assignments[0]).toMatchObject({
        requested: { effort: 'low' },
        reported: { model: { value: 'next', source: 'acp-selection' }, effort: null, fast: null },
    });
});
