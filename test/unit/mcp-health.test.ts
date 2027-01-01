import { writeFixture } from '../fixtures/write-fixture';
import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Claude } from '../../src/main/providers/claude';
import { Store, uuid } from '../../src/main/store';
import { taskDiagnostics } from '../../src/main/task-health';
import type { TaskQuery } from '../../src/main/task-observation';
import { current, fresh, signature, type Assignment, type Attempt } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
afterEach(() => {
    vi.restoreAllMocks();
    s?.close();
    vi.unstubAllEnvs();
});

function setup(...keys: string[]) {
    const dir = tempDir(path.resolve('.cache/test/mcp-health-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    s = new Service(db, () => {});
    taskCatalog(s);
    const folder = (name: string) => {
        const p = path.join(dir, name);
        fs.mkdirSync(p, { recursive: true });
        return fs.realpathSync.native(p);
    };
    const root = folder('project');
    const project = s.project(root);
    const [codex, claude] = db.settings.islands;
    const caller = s.thread(s.create(project, codex.id));
    const id = s.tasks.command({ op: 'create', project, title: 'Test', goal: 'private-goal' }) as string;
    const t = s.tasks.task(id);
    t.maxParallel = 1;
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = {
        assignments: keys.map(key => ({ ...fresh(codex.id, key), title: key, brief: 'private-brief' })),
    };
    s.tasks.command({ op: 'approve', task: id });
    const attach = (a: Assignment, status: Attempt['status'], th = s.thread(s.create(project, a.island))) => {
        th.task = id;
        th.assignment = a.id;
        th.remote = 'private-session';
        const turn = uuid();
        const r: Attempt = {
            id: uuid(),
            n: a.attempts.length + 1,
            thread: th.id,
            turns: [turn],
            startedAt: 100,
            status,
            kind: 'dispatch',
        };
        a.attempts.push(r);
        db.add(th.id, turn, 'turn.started', { task: id });
        return { r, th, turn };
    };
    const read = (query: TaskQuery = {}, name: Parameters<typeof taskDiagnostics>[4] = 'task_health') =>
        taskDiagnostics(s, t, caller, { task: id, ...query }, name);
    const first = (name?: Parameters<typeof taskDiagnostics>[4]) =>
        read({ keys: [keys[0]] }, name).assignments[0];
    const launch = (a: Assignment) => {
        s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} });
        return s.active.get(s.tasks.launch(t, a, 'dispatch'))!;
    };
    return { db, root, folder, t, caller, codex, claude, attach, launch, read, first, rows: t.assignments };
}

function receipt(th: Thread) {
    const row = {
        id: uuid(),
        kind: 'report' as const,
        thread: th.id,
        task: th.task,
        fingerprint: 'private-fingerprint',
        chars: 3,
        state: 'uncertain' as const,
        createdAt: 10,
        updatedAt: 20,
    };
    s.deliveries.rows.push(row);
    return s.deliveries.rows.at(-1)!;
}

test('board status, live approval and transitive blockers survive filtering across rounds', () => {
    const {
        read,
        first,
        launch,
        rows: [a, b, c, d],
    } = setup('01', '02', '03', '04');
    b.dependsOn = [a.key];
    c.dependsOn = [b.key];
    c.round = 2;
    const run = launch(a);
    expect(read().assignments).toMatchObject([
        { reason: 'running', lastProgressAt: null },
        { reason: 'waiting_dependencies', blockedBy: ['01'], affectedKeys: ['03'] },
        { reason: 'waiting_dependencies', blockedBy: ['02'] },
        { assignment: d.id, status: 'queued', reason: 'waiting_slot', needsHuman: false },
    ]);
    run.n.emit('approval.requested', { id: 'request', title: 'private-command' });
    expect(first()).toMatchObject({
        status: 'running',
        reason: 'approval',
        needsHuman: true,
        affectedKeys: ['02', '03'],
        lastProgressKind: 'approval.requested',
    });
    run.n.emit('approval.resolved', { id: 'request', decision: 'allow' });
    run.n.emit('input.requested', { id: 'question', questions: [{ header: 'private-text' }] });
    expect(first()).toMatchObject({ reason: 'question', needsHuman: true });
    run.n.emit('input.resolved', { id: 'question', skipped: true });
    run.n.emit('message.delta', { id: 'reply', text: 'private-reply' });
    const at = first().lastProgressAt;
    run.n.emit('rateLimit', { raw: 'private-rate' });
    expect(first()).toMatchObject({
        reason: 'running',
        lastProgressAt: at,
        lastProgressKind: 'message.delta',
    });
    expect(JSON.stringify(read())).not.toContain('private-');
    run.n.end('completed');
});

test('all done leaves an active board open; a report is not a milestone or proof of delivery', () => {
    const {
        read,
        t,
        caller,
        attach,
        rows: [a, b],
    } = setup('A', 'B');
    attach(a, 'completed');
    attach(b, 'completed');
    caller.task = t.id;
    caller.role = 'coordinator';
    t.coordinator = { thread: caller.id, island: caller.island, options: caller.options };
    expect(read()).toMatchObject({
        allDone: true,
        phase: 'active',
        taskState: 'all_done_open',
        stageFinished: false,
        needsHuman: false,
        actions: ['finish_stage'],
        counts: { done: 2 },
    });
    const r = receipt(caller);
    t.reportedSignature = signature(t);
    expect(read()).toMatchObject({
        reportDelivery: 'uncertain',
        needsHuman: true,
        actions: ['reconcile_delivery'],
    });
    r.state = 'accepted';
    t.roundDraft = [{ ...fresh(caller.island, 'future'), brief: 'private-proposal' }];
    expect(read()).toMatchObject({ taskState: 'next_round_pending', count: 2, needsHuman: true });
    delete t.roundDraft;
    s.tasks.command({ op: 'finishStage', task: t.id, revision: t.planRevision!, signature: signature(t) });
    expect(read()).toMatchObject({
        taskState: 'stage_finished',
        phase: 'active',
        stageFinished: true,
        actions: [],
    });
});

test('a current receipt, running command or active worktree takes precedence over done', () => {
    const {
        db,
        first,
        folder,
        attach,
        rows: [a, b],
    } = setup('A', 'B');
    const { turn, th } = attach(a, 'completed');
    b.dependsOn = ['A'];
    const work = {
        id: uuid(),
        origin: 'fixture',
        turnId: turn,
        type: 'command' as const,
        background: true,
        title: 'private-command',
        status: 'running' as const,
        startedAt: 10,
    };
    db.add(th.id, turn, 'work.updated', work);
    db.add(th.id, turn, 'turn.ended', { status: 'completed' });
    const output = db.add(th.id, turn, 'tool.output', {
        id: work.id,
        workOutput: true,
        text: 'private-output',
    });
    expect(first()).toMatchObject({
        status: 'done',
        reason: 'background',
        needsHuman: false,
        lastProgressKind: 'tool.output',
        lastProgressAt: output.at,
    });
    const item = receipt(th);
    item.kind = 'relay';
    expect(first('task_recovery_preview')).toMatchObject({
        reason: 'delivery_uncertain',
        actions: ['reconcile_delivery'],
        recovery: { newAttemptOn: null },
    });
    item.state = 'notSent';
    expect(first()).toMatchObject({ reason: 'delivery_failed' });
    item.state = 'dismissed';
    db.work[th.id][0].status = 'lost';
    expect(first()).toMatchObject({ reason: 'work_unknown' });
    db.work[th.id][0].status = 'completed';
    const dir = folder('isolated');
    a.worktree = { root: dir, folder: dir, top: dir, base: '', branch: '', createdAt: 1, state: 'active' };
    expect(first()).toMatchObject({ reason: 'awaiting_merge', affectedKeys: ['B'] });
    a.worktree.state = 'merged';
    expect(first()).toMatchObject({ reason: 'done', affectedKeys: [] });
});

test('a possibly quiet provider is not a dead worker and a heartbeat is not progress', () => {
    const {
        launch,
        first,
        rows: [a],
    } = setup('A');
    const run = launch(a);
    const now = Date.now() + s.monitor.minute * 100;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    s.monitor.lastContact[run.thread.id] = now;
    expect(first()).toMatchObject({ status: 'running', reason: 'possible_stuck', lastProgressAt: null });
    s.monitor.waits[run.thread.id] = now + 2000;
    expect(first()).toMatchObject({ reason: 'quiet', needsHuman: false });
    run.n.end('completed');
});

test('a task budget is not an account limit; one capped assignment does not block another', () => {
    const {
        db,
        t,
        read,
        attach,
        rows: [a, b],
    } = setup('A', 'B');
    const { th, turn } = attach(a, 'failed');
    db.add(th.id, turn, 'usage', { scope: 'final', source: 'cli-final', input: 1001 });
    db.settings.budgetAction = 'stop';
    a.budget = 1000;
    expect(read()).toMatchObject({ counts: { budget: 1, manual_dispatch: 1 } });
    t.budget = 1000;
    expect(read({ assignment: b.id })).toMatchObject({
        assignments: [
            {
                reason: 'budget',
                schedule: { budgetHeld: true, quotaHeld: false },
                nextCheckAt: null,
            },
        ],
    });
});

test('dispatch wakeups are model-specific, cancellation and login holds never promise a reset', () => {
    const {
        db,
        t,
        claude,
        read,
        rows: [a, b],
    } = setup('A', 'B');
    t.autoDispatch = true;
    Object.assign(a, { island: claude.id, model: 'opus' });
    Object.assign(b, { island: claude.id, model: 'sonnet' });
    s.models[claude.id] = ['opus', 'sonnet'].map(model => ({ model, default: false, efforts: ['high'] }));
    const observedAt = Date.now();
    const resetsAt = observedAt + 600000;
    s.limits.values[claude.id] = {
        island: claude.id,
        provider: 'claude',
        allowed: false,
        source: 'claude-usage',
        observedAt,
        windows: [{ id: 'seven_day_opus', label: 'private-label', usedPct: 100, resetsAt }],
    };
    expect(read()).toMatchObject({
        nextCheckAt: resetsAt + 60000,
        assignments: [
            {
                reason: 'quota',
                needsHuman: false,
                schedule: { check: 'scheduled', source: 'claude-usage', observedAt },
            },
            { reason: 'ready', schedule: { quotaHeld: false }, nextCheckAt: null },
        ],
    });
    db.quotaChecks[claude.id] = { cancelled: [resetsAt + 60000] };
    expect(read({ assignment: a.id })).toMatchObject({
        needsHuman: true,
        nextCheckAt: null,
        assignments: [{ reason: 'quota', schedule: { check: 'cancelled' } }],
    });
    s.tasks.recovery.hold(claude);
    expect(read()).toMatchObject({ counts: { auth: 2 }, nextCheckAt: null, needsHuman: true });
});

test('a paused turn needs its own valid one-shot schedule, not an estimated reset or another turn', () => {
    const {
        db,
        first,
        attach,
        rows: [a],
    } = setup('A');
    const { th, turn, r } = attach(a, 'paused');
    db.add(th.id, turn, 'turn.ended', { status: 'limit' });
    th.autoResume = true;
    const at = Date.now() + 400000;
    th.resetOnce = { turn: uuid(), at, state: 'armed' };
    expect(first()).toMatchObject({ reason: 'quota', needsHuman: true, nextCheckAt: null });
    th.resetOnce.turn = turn;
    expect(first()).toMatchObject({ reason: 'quota', nextCheckAt: at, needsHuman: false });
    th.resetOnce.state = 'checking';
    expect(first()).toMatchObject({ nextCheckAt: null, schedule: { check: 'checking' }, needsHuman: false });
    th.resetOnce.state = 'queued';
    expect(first()).toMatchObject({ reason: 'waiting_slot', nextCheckAt: null });
    th.resetOnce.state = 'armed';
    r.failure = { reason: 'quota', progress: 'unknown' };
    expect(first()).toMatchObject({ reason: 'progress_unknown', nextCheckAt: null, needsHuman: true });
});

test('scope evidence and missing ZIP coexist without identifying outside targets or guessing from prose', () => {
    const {
        root,
        db,
        first,
        attach,
        rows: [a],
    } = setup('09');
    const { th, turn } = attach(a, 'missing');
    a.writeScope = ['dist/', '.cache/09/'];
    a.deliverables = ['dist/release.zip'];
    db.add(th.id, turn, 'message.done', { role: 'assistant', text: 'private-claim permission denied' });
    expect(first()).toMatchObject({ reason: 'missing_deliverables', outsideScope: 0 });
    const fullPaths = ['.cache/09/log', '.cache/private-other', 'private-a', 'private-b'].map(p =>
        path.join(root, p),
    );
    for (const kind of ['tool.started', 'tool.done'] as const)
        db.add(th.id, turn, kind, { type: 'fileChange', id: 'change', fullPaths, status: 'failed' });
    expect(first('task_deliverables')).toMatchObject({
        status: 'missing',
        reason: 'scope_mismatch',
        outsideScope: 3,
        outputs: { missing: 1 },
        deliverables: [{ path: 'dist/release.zip', state: 'missing', location: 'project' }],
    });
    const result = first('task_recovery_preview');
    expect(result).toMatchObject({
        actions: ['review_scope'],
        recovery: { requiresPriorInspection: true, newAttemptOn: null },
    });
    expect(JSON.stringify(result)).not.toContain('private-');
    const next = attach(a, 'missing', th);
    db.add(th.id, turn, 'tool.started', { id: 'late', type: 'fileChange', fullPaths });
    expect(first()).toMatchObject({
        attempt: next.r.id,
        reason: 'missing_deliverables',
        outsideScope: 0,
        lastProgressAt: null,
    });
});

test('a link into a sibling scope discloses neither existing nor missing filenames', () => {
    const {
        root,
        folder,
        first,
        attach,
        rows: [a],
    } = setup('A');
    const sibling = folder('project/sibling');
    fs.writeFileSync(path.join(sibling, 'private-exists'), 'private-contents');
    fs.symlinkSync(sibling, path.join(root, 'allowed'), process.platform === 'win32' ? 'junction' : 'dir');
    a.writeScope = ['allowed/'];
    a.deliverables = ['allowed/private-exists', 'allowed/private-absent'];
    attach(a, 'completed');
    const row = first('task_deliverables');
    expect(row).toMatchObject({ reason: 'scope_mismatch', outputs: { withheld: 2, present: 0, missing: 0 } });
    expect(JSON.stringify(row)).not.toMatch(/private-|sibling|allowed/);
});

test('outputs use the real workspace, attempt baseline and live extra grants; escaping links stay opaque', () => {
    const {
        root,
        folder,
        db,
        t,
        attach,
        first,
        rows: [a],
    } = setup('A');
    const wt = folder('wt'),
        extra = folder('private-grant'),
        other = folder('private-unrelated');
    db.state.projects.find(p => p.id === t.project)!.extra = [extra];
    const put = (dir: string, p: string) => fs.writeFileSync(path.join(dir, p), 'private-data');
    put(root, 'project-only.txt');
    put(wt, 'out.txt');
    put(wt, 'old.txt');
    fs.utimesSync(path.join(wt, 'old.txt'), 1, 1);
    put(extra, 'registered.txt');
    put(other, 'private-target');
    fs.symlinkSync(other, path.join(wt, 'exit'), process.platform === 'win32' ? 'junction' : 'dir');
    a.isolate = true;
    a.worktree = { root: wt, folder: wt, top: root, base: '', branch: '', createdAt: 1, state: 'active' };
    const grant = path.join(extra, 'registered.txt');
    a.writeScope = ['out.txt', 'old.txt', 'project-only.txt', grant, 'exit/'];
    a.deliverables = [
        'out.txt',
        'old.txt',
        'project-only.txt',
        grant,
        'exit/private-target',
        'private-not-granted',
        '../private-unrelated/private-target',
        path.join(other, 'private-target'),
    ];
    const { r } = attach(a, 'missing');
    r.startedAt = Date.now() + 60000;
    r.since = 10000;
    const files = () => first('task_deliverables');
    const result = files();
    expect(result).toMatchObject({
        outputs: { present: 2, missing: 1, stale: 1, withheld: 4, unverified: 0 },
        deliverables: [
            { path: 'out.txt', location: 'worktree', state: 'present' },
            { path: 'old.txt', state: 'stale' },
            { path: 'project-only.txt', state: 'missing' },
            { path: 'registered.txt', location: 'extra', state: 'present' },
            ...Array(4).fill({ state: 'withheld' }),
        ],
    });
    expect(JSON.stringify(result)).not.toMatch(/private-|exit|[A-Z]:\\/);
    db.state.projects.find(p => p.id === t.project)!.extra = [];
    expect(files()).toMatchObject({ outputs: { present: 1, missing: 1, stale: 1, withheld: 5 } });
    expect(JSON.stringify(files())).not.toContain('registered.txt');
    // Only the worktree had the link. The project has no exit/ directory.
    a.worktree.state = 'removed';
    expect(files()).toMatchObject({ outputs: { present: 1, missing: 3, stale: 0, withheld: 4 } });
});

test('new evidence invalidates a review in the projection only; never revoke or write on a read', () => {
    const {
        root,
        t,
        db,
        launch,
        first,
        rows: [a],
    } = setup('A');
    a.gate = 'review';
    a.deliverables = ['file.txt'];
    const run = launch(a);
    const file = path.join(root, 'file.txt');
    fs.writeFileSync(file, 'private-data');
    current(a)!.since = 0;
    run.n.end('completed');
    expect(first()).toMatchObject({ reason: 'human_review', reviewChanged: false });
    s.tasks.command({ op: 'action', task: t.id, assignment: a.id, action: 'pass' });
    expect(first()).toMatchObject({ status: 'done', reason: 'done', completion: 'pass' });
    writeFixture(file, fs.readFileSync(file, 'utf8') + ' changed');
    const save = vi.spyOn(db, 'save');
    expect(first()).toMatchObject({ status: 'done', reason: 'review_changed', reviewChanged: true });
    expect(a.doneBy).toBe('user');
    expect(save).not.toHaveBeenCalled();
});

test('interruptions, explicit stops, verification and failed attempts have distinct recovery guidance', () => {
    const {
        t,
        read,
        attach,
        rows: [a, b, c, d],
    } = setup('A', 'B', 'C', 'D');
    const interrupted = attach(a, 'stopped').r;
    interrupted.errorMsg = { code: 'appClosed' };
    interrupted.failure = { reason: 'cli', progress: 'unknown' };
    attach(b, 'stopped').r.stopRequested = true;
    const failed = attach(c, 'failed').r;
    failed.failure = { reason: 'network', progress: 'notStarted' };
    attach(d, 'completed').r.verify = { id: uuid(), status: 'running', command: 'private-check', at: 100 };
    expect(read({}, 'task_recovery_preview')).toMatchObject({
        previewOnly: true,
        assignments: [
            { reason: 'interrupted', recovery: { uncertainProgress: true, newAttemptOn: null } },
            { reason: 'stopped', recovery: { manualStop: true, newAttemptOn: null } },
            { reason: 'failed', recovery: { newAttemptOn: 'continue', reusesConversation: true } },
            { reason: 'verifying', needsHuman: false },
        ],
    });
    t.halted = { at: 200, stopped: [] };
    expect(read({ keys: ['A', 'B', 'C'] })).toMatchObject({ counts: { halted: 3 }, nextCheckAt: null });
});

test('repeated queries never register recovery intent, advance a queue, send, refresh or mutate state', () => {
    const {
        db,
        t,
        attach,
        read,
        rows: [a, b],
    } = setup('A', 'B');
    const { th, r, turn } = attach(a, 'failed');
    r.failure = { reason: 'network', progress: 'partial' };
    const route = { ...th.options, island: a.island, access: 'ask' as const };
    a.recovery = {
        row: {
            task: t.id,
            assignment: a.id,
            attempt: r.id,
            turn,
            reason: 'network',
            progress: 'partial',
            action: 'continue',
            before: route,
            after: route,
        },
        revision: 'private-invalid-revision',
    };
    b.dependsOn = ['A'];
    const effects = [
        vi.spyOn(s.tasks, 'advance'),
        vi.spyOn(s.tasks, 'checkReviews'),
        vi.spyOn(s.tasks, 'launch'),
        vi.spyOn(s.tasks.recovery, 'ready'),
        vi.spyOn(s.tasks.recovery, 'preview'),
        vi.spyOn(s.tasks.recovery, 'confirm'),
        vi.spyOn(s.limits, 'refresh'),
        vi.spyOn(s.limits, 'tick'),
        vi.spyOn(s.limits, 'resume'),
        vi.spyOn(s.deliveries, 'read'),
        vi.spyOn(s.deliveries, 'send'),
        vi.spyOn(s, 'send'),
        vi.spyOn(db, 'save'),
    ];
    const snapshot = () =>
        JSON.stringify([db.state, db.logs, db.work, db.quotaChecks, s.limits.values, s.monitor.box.items]);
    const before = snapshot();
    for (const name of ['task_health', 'task_deliverables', 'task_recovery_preview'] as const) {
        const result = read({}, name);
        expect(result).toMatchObject({ counts: { recovery_queued: 1, waiting_dependencies: 1 } });
        expect(JSON.stringify(result)).not.toContain('private-');
        expect(read({}, name).assignments).toEqual(result.assignments);
    }
    expect(snapshot()).toBe(before);
    for (const spy of effects) expect(spy).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
});

test('Claude grants only exact read-tool names on the primary turn', () => {
    const { caller, claude } = setup('A');
    const th = s.thread(s.create(caller.project, claude.id));
    s.pool.set(s.key(th), { async send() {}, async stop() {}, close() {} });
    s.send(th.id, 'Check', th.options);
    const run = s.active.get(th.id)!;
    run.collab = { token: 'fixture', url: 'http://127.0.0.1' };
    const adapter = new Claude(s.hooks);
    adapter.run = run;
    const write = vi.fn();
    adapter.wire = { write } as unknown as Claude['wire'];
    for (const name of [
        'task_health',
        'task_deliverables',
        'task_recovery_preview',
        'desktop_status',
        'task_recovery_preview_confirm',
    ]) {
        adapter.message({
            type: 'control_request',
            request_id: name,
            request: {
                subtype: 'can_use_tool',
                tool_name: 'mcp__coopland__coopland_' + name,
                input: {},
            },
        });
    }
    expect(write).toHaveBeenCalledTimes(4);
    expect([...run.approvals.keys()]).toEqual(['task_recovery_preview_confirm']);
});
