import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import type { TaskActionGrant } from '../../src/main/task-actions';
import type { TaskAction, TaskActionConfirmation, TaskActionRequest } from '../../src/shared/task-actions';
import { current, fresh, signature, status, type Assignment, type Input } from '../../src/shared/tasks';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

const action = (a: Assignment, kind: 'stop' | 'retry' | 'continue' = 'retry'): TaskAction => ({
    assignment: a.id,
    attempt: current(a)!.id,
    action: kind,
});
const relay = (a: Assignment, target: string): TaskAction => ({
    ...action(a),
    action: 'relay',
    target,
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function board(...changes: Partial<Input>[]) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/night-recovery-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const [source, dest] = db.settings.islands;
    db.configure(db.settings);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        runs.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    const stop = vi.spyOn(Codex.prototype, 'stop').mockImplementation(async r => {
        r.cancel = true;
    });
    s = new Service(db, () => {});
    function setup() {
        for (const i of [source, dest]) {
            s.models[i.id] = [{ model: 'one', default: true, efforts: ['high'] }];
            s.limits.values[i.id] = {
                island: i.id,
                provider: i.provider,
                windows:
                    i.provider === 'claude'
                        ? [{ id: 'five_hour', label: '5h', usedPct: 10, resetsAt: Date.now() + 3600000 }]
                        : [],
                allowed: true,
                observedAt: Date.now(),
                source: i === source ? 'codex-read' : 'claude-usage',
            };
        }
    }
    setup();
    const co = s.thread(s.create(s.project(root), source.id));
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co.id,
        title: 'Task',
        goal: 'private-goal',
        through: 0,
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.maxParallel = 1;
    t.draft = {
        assignments: changes.map((patch, n) => ({
            ...fresh(source.id, String(n)),
            title: 'Job',
            brief: 'private-brief',
            model: 'one',
            budget: 5000,
            writeScope: ['row-' + n],
            ...patch,
        })),
    };
    s.tasks.command({ op: 'approve', task });
    const caller = () => s.thread(co.id);
    const turn = () => s.active.get(co.id)!.localTurn!;
    const start = () => s.interactive(co.id, 'Coordinate', caller().options);
    await start();
    const launch = (a: Assignment) => s.active.get(s.tasks.launch(t, a, 'dispatch'))!;
    const fail = (a: Assignment, partial = false) => {
        const run = launch(a);
        if (partial) run.n.emit('message.done', { role: 'assistant', id: 'part', text: 'private-progress' });
        run.n.end('failed', 'failed test', 'other');
        return run;
    };
    const grants = new Map<string, TaskActionGrant>();
    const actions = s.tasks.recovery.actions;
    const request = (...rows: TaskAction[]): TaskActionRequest => ({
        task,
        rows,
        requestId: uuid(),
        revision: t.planRevision ?? 0,
    });
    const preview = (x: TaskActionRequest) => actions.preview(co, turn(), x);
    const authorize = (x: TaskActionRequest, full = false) => {
        const p = preview(x);
        for (const { subject } of p.rows)
            if (subject)
                grants.set(subject.binding, {
                    source: 'board',
                    kind: 'task_action',
                    state: 'approved',
                    id: uuid(),
                    binding: subject.binding,
                    createdAt: Date.now(),
                    expiresAt: Date.now() + 60_000,
                    ...(full ? { full: true } : {}),
                });
        actions.setAuthority(subject => grants.get(subject.binding));
        return { ...x, token: p.token };
    };
    const confirm = (x: TaskActionConfirmation) => s.tasks.recovery.actions.confirm(caller(), turn(), x);
    const reopen = async () => {
        s.close();
        s = new Service(new Store(root), () => {});
        setup();
        await start();
        return s.tasks.task(task);
    };
    return {
        db,
        task,
        t,
        co,
        turn,
        rows: t.assignments,
        actions,
        source,
        dest,
        launch,
        fail,
        stop,
        grants,
        request,
        preview,
        authorize,
        confirm,
        reopen,
        runs,
    };
}

test('preview has no side effects, no board authority means no recovery, no caller-supplied grants', async () => {
    const b = await board({}, { dependsOn: ['0'] }, { dependsOn: ['1'] });
    const [a] = b.rows;
    b.fail(a, true);
    await flush();
    const x = b.request(action(a, 'continue'));
    const save = vi.spyOn(b.db, 'save'),
        advance = vi.spyOn(s.tasks, 'advance'),
        read = vi.spyOn(s.limits, 'refresh');
    const p = b.preview(x);
    expect(p.rows[0]).toMatchObject({
        affectedKeys: ['1', '2'],
        next: 'continue',
        preserves: expect.arrayContaining(['conversation', 'budget']),
    });
    expect(JSON.stringify(p)).not.toContain('private-');
    const result = await b.confirm({ ...x, token: p.token });
    expect(result).toMatchObject({
        receipt: null,
        rows: [{ admission: 'blocked', blocked: 'grant_required' }],
    });
    expect(() => b.preview({ ...x, approved: true } as TaskActionRequest)).toThrow('invalid_action');
    const injected = { ...x.rows[0], permission: 'full' };
    expect(() => b.preview({ ...x, rows: [injected] })).toThrow('invalid_action');
    expect(() => b.preview(b.request(action(a), action(a)))).toThrow();
    expect(() => b.preview(b.request({ ...action(a), assignment: a.key }))).toThrow();
    expect(() => b.preview(b.request(action(a, 'stop'), action(a)))).toThrow();
    expect(b.co.taskRequests).toBeUndefined();
    for (const spy of [save, advance, read]) expect(spy).not.toHaveBeenCalled();
    expect(b.runs).toHaveLength(2);
});

test('batch admits only eligible rows; slot wait is not launch and dependencies stay blocked', async () => {
    const b = await board({}, {}, { dependsOn: ['0'] }, {});
    const [a, c, child, manual] = b.rows;
    const first = b.fail(a, true);
    const other = b.fail(c);
    b.fail(manual);
    current(manual)!.stopRequested = true;
    const x = b.authorize(b.request(action(a, 'continue'), action(c), action(manual)));
    const result = await b.confirm(x);
    expect(result.rows).toMatchObject([
        { admission: 'queued', started: true, queued: false, affectedKeys: ['2'] },
        { admission: 'queued', started: false, queued: true },
        { admission: 'blocked', blocked: 'manual_stop', started: false },
    ]);
    expect(current(a)).toMatchObject({
        kind: 'continue',
        thread: first.thread.id,
        since: a.attempts[0].startedAt,
    });
    expect(b.runs.at(-1)?.options).toEqual(first.options);
    expect(status(b.t, child)).toBe('blocked');
    b.runs.at(-1)!.n.end('completed');
    await flush();
    expect(status(b.t, child)).toBe('queued');
    expect(current(c)?.kind).toBe('redispatch');
    expect(current(c)?.thread).not.toBe(other.thread.id);
    expect(c.attempts).toHaveLength(2);
    expect(manual.attempts).toHaveLength(1);
    expect((await b.confirm(x)).rows[1]).toMatchObject({
        queued: false,
        started: false,
        currentAttempt: current(c)?.id,
    });
});

test('same ID concurrent calls and restart replay one receipt, never a second execution', async () => {
    const b = await board({});
    const [a] = b.rows;
    b.fail(a);
    const x = b.authorize(b.request(action(a)));
    const [one, two] = await Promise.all([b.confirm(x), b.confirm(x)]);
    expect(one.receipt).toBeTruthy();
    expect(two).toMatchObject({ receipt: one.receipt, replay: true, rows: [{ started: false }] });
    await expect(b.confirm({ ...x, rows: [{ ...x.rows[0], action: 'continue' }] })).rejects.toThrow(
        'request_reused',
    );
    expect(a.attempts).toHaveLength(2);
    const stored = JSON.stringify(b.co.taskRequests);
    for (const value of [x.requestId, x.token, 'private-']) expect(stored).not.toContain(value);
    const t = await b.reopen();
    expect(await b.confirm(x)).toMatchObject({
        receipt: one.receipt,
        replay: true,
        rows: [{ started: false }],
    });
    expect(current(t.assignments[0])).toMatchObject({ status: 'stopped', failure: { progress: 'unknown' } });
    expect(t.assignments[0].attempts).toHaveLength(2);
});

test('stop uses the board, targets one turn, and is not completion or permission to restart', async () => {
    const b = await board({});
    const [a] = b.rows;
    const run = b.launch(a);
    const x = b.authorize(b.request(action(a, 'stop')));
    const [first, again] = await Promise.all([b.confirm(x), b.confirm(x)]);
    expect(first.rows[0]).toMatchObject({
        admission: 'stop_requested',
        started: false,
        currentStatus: 'running',
    });
    expect(again.replay).toBe(true);
    expect(b.stop).toHaveBeenCalledTimes(1);
    expect(b.stop).toHaveBeenCalledWith(run);
    run.n.end('failed', 'late', 'auth');
    await flush();
    expect(current(a)).toMatchObject({ status: 'stopped', stopRequested: true });
    expect(b.preview(b.request(action(a))).rows[0].blocked).toBe('manual_stop');
    expect(a.doneBy).toBeUndefined();
});

test('two different confirmations racing one attempt cannot both win', async () => {
    const b = await board({});
    const [a] = b.rows;
    b.fail(a);
    const x = b.authorize(b.request(action(a)));
    const y = b.authorize(b.request(action(a, 'continue')));
    const [one, two] = await Promise.all([b.confirm(x), b.confirm(y)]);
    expect(one.rows[0].started).toBe(true);
    expect(two.rows[0].blocked).toBe('stale_attempt');
    expect(a.attempts).toHaveLength(2);
});

test('an authorized cross-island relay does not require a Claude quota window', async () => {
    const b = await board({});
    const [a] = b.rows;
    b.fail(a);
    const intent = b.authorize(b.request(relay(a, b.dest.id)));
    s.limits.values[b.dest.id].windows = [];
    expect((await b.confirm(intent)).rows[0].started).toBe(true);
    expect(a.attempts).toHaveLength(2);
});

test('explicit cross-island handoff preserves history, scope and limits, no silent model substitution', async () => {
    const b = await board({ permission: 'full' });
    const [a] = b.rows;
    const old = b.fail(a, true);
    const target = b.dest.id;
    s.models[target] = [{ model: 'two', default: true, efforts: ['high'] }];
    const row = relay(a, target);
    expect(b.preview(b.request(row)).rows[0].blocked).toBe('capability');
    const change: TaskAction = { ...action(a), action: 'relay', target, model: 'two' };
    const p = b.preview(b.request(change));
    expect(p.rows[0].risks).toEqual(expect.arrayContaining(['cross_island', 'model_change', 'full']));
    expect((await b.confirm(b.authorize(b.request(change)))).rows[0].blocked).toBe('grant_required');
    const result = await b.confirm(b.authorize(b.request(change), true));
    expect(result.rows[0]).toMatchObject({ started: true, next: 'relay' });
    expect(current(a)).toMatchObject({ kind: 'relay', from: a.attempts[0].id });
    expect(a).toMatchObject({
        island: target,
        model: 'two',
        budget: 5000,
        permission: 'full',
        writeScope: ['row-0'],
    });
    expect(b.runs.at(-1)?.text).toContain('private-progress');
    expect(b.runs.at(-1)?.options).toEqual({ ...old.options, model: 'two' });
    expect(s.deliveries.rows).toHaveLength(1);
    b.runs.at(-1)!.n.end('failed', 'lost', 'network');
    expect(b.preview(b.request(action(a))).rows[0].blocked).toBe('receipt');
});

test('current coordinator, turn, access, revision and unmodified preview are required even after discovery', async () => {
    const b = await board({});
    const [a] = b.rows;
    b.fail(a);
    const x = b.authorize(b.request(action(a)));
    const run = s.active.get(b.co.id)!;
    expect(() => b.actions.preview(b.co, uuid(), b.request(action(a)))).toThrow('coordinator_required');
    run.options.permission = 'read';
    await expect(b.confirm(x)).rejects.toThrow('coordinator_required');
    run.options.permission = 'ask';
    s.collab.coordinationTurns.add(run);
    await expect(b.confirm(x)).rejects.toThrow('coordinator_required');
    s.collab.coordinationTurns.delete(run);
    await expect(b.confirm({ ...x, requestId: uuid() })).rejects.toThrow('stale_preview');
    b.t.planRevision = x.revision + 1;
    await expect(b.confirm(x)).rejects.toThrow('stale_revision');
    const y = b.authorize(b.request(action(a)));
    current(a)!.turns.push(uuid());
    expect((await b.confirm(y)).rows[0].blocked).toBe('stale_preview');
    expect(a.attempts).toHaveLength(1);
});

test.each(['expired', 'revoked', 'mismatched', 'scope', 'preview'] as const)(
    '%s authority never launches',
    async kind => {
        const b = await board({});
        const [a] = b.rows;
        b.fail(a);
        const x = b.authorize(b.request(action(a)));
        const grant = [...b.grants.values()][0];
        if (kind === 'expired') grant.expiresAt = Date.now();
        if (kind === 'revoked') grant.state = 'revoked';
        if (kind === 'mismatched') grant.binding = uuid();
        if (kind === 'scope') Object.assign(grant, { kind: 'scope' });
        if (kind === 'preview') {
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
            await expect(b.confirm(x)).rejects.toThrow('stale_preview');
        } else {
            expect((await b.confirm(x)).rows[0].blocked).toBe(
                kind === 'expired'
                    ? 'grant_expired'
                    : kind === 'revoked'
                      ? 'grant_revoked'
                      : 'grant_required',
            );
        }
        expect(a.attempts).toHaveLength(1);
        expect(a.recovery).toBeUndefined();
    },
);

test.each(['revoke', 'expire', 'stop', 'restart', 'halt', 'catalog', 'revision'] as const)(
    'queued: %s before a slot opens cannot revive the old intent',
    async change => {
        const b = await board({}, {});
        const [a, other] = b.rows;
        b.fail(a);
        const running = b.launch(other);
        const request = b.authorize(b.request(action(a)));
        expect((await b.confirm(request)).rows[0]).toMatchObject({ queued: true, started: false });
        if (change === 'revoke') [...b.grants.values()][0].state = 'revoked';
        if (change === 'expire') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
        if (change === 'stop') {
            const result = await b.confirm(b.authorize(b.request(action(a, 'stop'))));
            expect(result.rows[0].currentStatus).toBe('stopped');
        }
        if (change === 'catalog') s.models[b.source.id] = [];
        if (change === 'revision') b.t.planRevision = request.revision + 1;
        if (change === 'halt') await s.tasks.command({ op: 'halt', task: b.task });
        if (change === 'restart') {
            const restored = await b.reopen();
            expect(restored.assignments[0].attempts).toHaveLength(1);
            expect(status(restored, restored.assignments[0])).toBe('stale');
            expect((await b.confirm(request)).replay).toBe(true);
            return;
        }
        running.n.end('completed');
        await flush();
        expect(a.attempts).toHaveLength(1);
        expect(change === 'stop' ? !a.recovery : a.recovery?.stale).toBe(true);
    },
);

test('pending receipt, unknown progress, blocked dependency, busy sibling, auth and budget are not retry consent', async () => {
    const b = await board({}, {}, {}, {}, {}, {}, {});
    const [a, c, d, e, f, g, h] = b.rows;
    const first = b.fail(a);
    b.fail(c);
    b.fail(d);
    b.fail(e);
    b.fail(f);
    b.fail(g);
    b.fail(h);
    s.deliveries.rows.push({
        id: uuid(),
        thread: first.thread.id,
        kind: 'relay',
        state: 'uncertain',
        task: b.task,
        chars: 1,
        fingerprint: 'opaque',
        createdAt: 1,
        updatedAt: 2,
    });
    current(c)!.failure!.progress = 'unknown';
    d.dependsOn = [a.key];
    s.preparing.set(current(e)!.thread, new AbortController());
    f.doneBy = 'user';
    s.thread(current(g)!.thread).options.permission = 'full';
    const last = current(h)!;
    b.db.add(last.thread, last.turns.at(-1), 'usage', { scope: 'final', input: 5001, source: 'cli-final' });
    expect(s.limits.exhausted(b.t, h)).toBe(true);
    const x = b.request(...b.rows.map(row => action(row)));
    expect(b.preview(x).rows.map(r => r.blocked)).toEqual([
        'receipt',
        'unknown_progress',
        'dependencies',
        'busy',
        'closed',
        'capability',
        'budget',
    ]);
    s.tasks.recovery.hold(b.source);
    expect(b.preview(b.request(action(h))).rows[0].blocked).toBe('auth');
    expect(s.tasks.recovery.held(b.source.id)).toBe(true);
    expect(b.rows.every(a => a.attempts.length === 1)).toBe(true);
});

test('revoking one approval after preview does not cancel its peer or permit a later replay of the skipped row', async () => {
    const b = await board({}, {});
    const [a, c] = b.rows;
    b.fail(a);
    b.fail(c);
    const x = b.authorize(b.request(action(a), action(c)));
    const [first] = b.grants.values();
    first.state = 'revoked';
    const result = await b.confirm(x);
    expect(result.rows[0]).toMatchObject({ admission: 'blocked', blocked: 'grant_revoked' });
    expect(result.rows[1].startedTurn).toBe(current(c)?.turns[0]);
    expect(result.rows[1].started).toBe(true);
    first.state = 'approved';
    b.runs.at(-1)!.n.end('completed');
    await flush();
    expect((await b.confirm(x)).rows[0].blocked).toBe('grant_revoked');
    expect(a.attempts).toHaveLength(1);
});

test('an adapter rejecting a stop after persistence is not a reason to send a second interrupt', async () => {
    const b = await board({});
    const [a] = b.rows;
    b.launch(a);
    const x = b.authorize(b.request(action(a, 'stop')));
    b.stop.mockRejectedValueOnce(Error('private-error'));
    await expect(b.confirm(x)).rejects.toThrow('stop_unconfirmed');
    expect(await b.confirm(x)).toMatchObject({
        replay: true,
        rows: [{ admission: 'stop_requested', currentStatus: 'running' }],
    });
    expect(b.stop).toHaveBeenCalledTimes(1);
});

test('a changed destination configuration, implicit new model or unsupported Fast never uses a different route', async () => {
    const b = await board({});
    const [a] = b.rows;
    const source = b.fail(a);
    const x = b.authorize(b.request(relay(a, b.dest.id)));
    s.island(b.dest.id).model = 'one';
    expect((await b.confirm(x)).rows[0].blocked).toBe('stale_preview');
    b.t.codexFast = true;
    expect(b.preview(b.request(action(a))).rows[0].blocked).toBe('capability');
    source.thread.options.model = '';
    expect(b.preview(b.request(relay(a, b.dest.id))).rows[0].blocked).toBe('capability');
    expect(a.attempts).toHaveLength(1);
});

test('approved continuation reuses the exact session without positive post-pause evidence', async () => {
    const b = await board({});
    const [a] = b.rows;
    const r = b.launch(a);
    r.n.end('limit');
    const read = vi.spyOn(s.limits, 'refresh');
    const row = action(a, 'continue');
    s.limits.update(b.source.id, 'codex-read', { ordinaryUsageAllowed: null });
    const q = s.limits.values[b.source.id];
    q.rejectedReset = Date.now() + 60000;
    expect(b.preview(b.request(row)).rows[0].blocked).toBe('quota');
    delete q.rejectedReset;
    q.observedAt = current(a)!.endedAt! - 1;
    expect(b.preview(b.request(row)).rows[0].blocked).toBeFalsy();
    expect(b.preview(b.request(action(a))).rows[0].blocked).toBe('quota');
    const result = await b.confirm(b.authorize(b.request(row)));
    expect(result.rows[0]).toMatchObject({ started: true, next: 'resume' });
    expect(current(a)?.thread).toBe(r.thread.id);
    expect(read).not.toHaveBeenCalled();
});

test('closed stage and changed prerequisites reject stale or unsafe work', async () => {
    const b = await board({}, {});
    const [a, c] = b.rows;
    b.fail(a);
    b.fail(c);
    const x = b.authorize(b.request(action(c)));
    c.dependsOn = [a.key];
    expect((await b.confirm(x)).rows[0].blocked).toBe('dependencies');
    b.t.stageEnds = { 1: { at: Date.now(), signature: signature(b.t) } };
    expect(b.preview(b.request(action(a))).rows[0].blocked).toBe('closed');
    expect(a.attempts).toHaveLength(1);
});

test('save failure rolls back all admissions and receipt before the scheduler runs', async () => {
    const b = await board({}, {});
    b.fail(b.rows[0]);
    b.fail(b.rows[1]);
    await flush();
    const x = b.authorize(b.request(...b.rows.map(a => action(a))));
    const advance = vi.spyOn(s.tasks, 'advance');
    vi.spyOn(b.db, 'save').mockImplementationOnce(() => {
        throw Error('storage');
    });
    await expect(b.confirm(x)).rejects.toThrow('save_failed');
    expect(advance).not.toHaveBeenCalled();
    expect(b.co.taskRequests).toBeUndefined();
    expect(b.rows.every(a => !a.recovery && a.attempts.length === 1)).toBe(true);
});
