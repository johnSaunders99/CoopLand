import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { callTaskTool } from '../../src/main/task-tools';
import { Codex } from '../../src/main/providers/codex';
import * as claude from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { msg, tr } from '../../src/shared/i18n';
import { current, fresh, status, type Input, type Task } from '../../src/shared/tasks';
import { TaskPage } from '../../src/renderer/task-page';
import { QueueBoard, boardStates } from '../../src/renderer/task-recovery';
import { allowedAction } from '../../src/main/float-rules';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const opened: Service[] = [];
afterEach(() => {
    for (const s of opened.splice(0)) if (!s.closing) s.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const minute = 60000;
const reset = Date.parse('2026-12-27T10:00:00Z');
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const usage = (percent: number) => ({
    rate_limits_available: true,
    rate_limits: {
        five_hour: {
            utilization: percent,
            resets_at: new Date(percent === 100 ? reset : Date.now() + 300 * minute).toISOString(),
        },
        seven_day: { utilization: 5, resets_at: new Date(reset + 86400000).toISOString() },
    },
});
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(reset - 30 * minute);
    const dir = tempDir(path.resolve('.cache/test/queue-resume-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        r.thread.remote ??= uuid();
        r.handoff?.();
        r.accepted?.();
        runs.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(claude.Claude.prototype, 'send').mockImplementation(send);
    const read = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', usage(5));
    });
    const open = () => {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        taskCatalog(s);
        s.models[db.settings.islands[1].id].push({ model: 'local', default: false, efforts: ['high'] });
        opened.push(s);
        return s;
    };
    const s = open(),
        project = s.project(dir),
        [other, native] = s.db.settings.islands;
    const row = (key: string, change: Partial<Input> = {}): Input => ({
        ...fresh(native.id, key),
        title: 'Title ' + key,
        brief: 'Brief ' + key,
        writeScope: [key + '.md'],
        ...change,
    });
    const create = (assignments: Input[], auto = true, permission: 'ask' | 'full' = 'ask') => {
        const task = s.taskCommand({
            op: 'create',
            project,
            title: 'Board',
            goal: 'Test',
            island: other.id,
            permission,
        }) as string;
        const t = s.tasks.task(task);
        t.maxParallel = 1;
        t.autoDispatch = auto;
        t.reportToCoordinator = false;
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return t;
    };
    return { s, project, dir, other, native, runs, open, row, create, read };
}
const preview = (s: Service, t: Task) =>
    s.taskCommand({ op: 'queue', action: 'previewCoordinator', task: t.id });
const confirm = (s: Service, token: string, full = false) =>
    s.taskCommand({
        op: 'queue',
        action: 'confirmCoordinator',
        token,
        confirmed: true,
        ...(full && { confirmFull: true }),
    });
const render = (s: Service, t?: Task) =>
    renderToStaticMarkup(
        createElement(QueueBoard, {
            s: s.snapshot(),
            project: s.db.state.projects[0].id,
            t,
            open: () => {},
            choose: () => {},
        }),
    );

test('01 submission remains a draft; coordinator handoff is a single explicit turn, not another dispatch', async () => {
    const { s, other, row, project, runs } = setup();
    const th = s.thread(s.create(project, other.id, { permission: 'ask', model: '', effort: '' }));
    const turn = s.send(th.id, 'original request', th.options);
    callTaskTool(s, th, turn, 'create_task_draft', {
        requestId: 'new',
        revision: 0,
        title: 'One',
        goal: 'Check',
        assignments: [row('A')],
    });
    const t = s.tasks.task(th.task!);
    callTaskTool(s, th, turn, 'submit_task_draft', { requestId: 'submit', revision: 1, task: t.id });
    runs[0].n.end('completed');
    await flush();
    expect(t.phase).toBe('draft');
    const markup = renderToStaticMarkup(
        createElement(TaskPage, {
            s: s.snapshot(),
            t,
            now: Date.now(),
            open: () => {},
            leave: () => {},
            answer: () => {},
            act: async () => {},
        }),
    );
    expect(markup).toContain(tr('queue.submitted', { n: 2 }));
    expect(markup).toContain(tr('task.pendingPlan'));
    expect(() => preview(s, t)).toThrow();
    expect(t.assignments).toEqual([]);
    t.autoDispatch = false;
    s.taskCommand({ op: 'approve', task: t.id });
    const p = preview(s, t);
    expect(p.assignments).toEqual([t.assignments[0].id]);
    expect(p.prompt).not.toContain('original request');
    expect(p.prompt).toContain('A.md');
    expect(render(s, t)).toContain(tr('queue.resume'));
    expect(confirm(s, p.token)).toBe(runs[1].localTurn);
    expect(runs[1].thread.id).toBe(th.id);
    expect(runs[1].text).toBe(p.prompt);
    expect(s.collab.coordinationTurns.has(runs[1])).toBe(true);
    runs[1].n.end('completed');
    await flush();
    expect(() => confirm(s, p.token)).toThrow();
    expect(t.assignments[0].attempts).toHaveLength(0);
    expect(runs).toHaveLength(2);
});

test('reopen drops tokens; completed, cancelled, uncertain, verifying and human gates are not replayed', () => {
    const { s, row, create, runs, open } = setup();
    const t = create(
        ['Done', 'Stop', 'Unknown', 'Review', 'Verify', 'Next'].map(key =>
            row(key, { gate: key === 'Review' ? 'review' : 'auto' }),
        ),
        false,
    );
    for (const a of t.assignments.slice(0, 5)) {
        const stopped = a.key === 'Stop';
        a.attempts.push({
            id: uuid(),
            thread: '',
            kind: 'dispatch',
            n: 1,
            turns: [],
            startedAt: Date.now(),
            status: stopped ? 'stopped' : a.key === 'Unknown' ? 'failed' : 'completed',
            ...(stopped && { stopRequested: true }),
            ...(a.key === 'Unknown' && { failure: { reason: 'network', progress: 'unknown' } }),
            ...(a.key === 'Verify' && {
                verify: { status: 'running' } as NonNullable<ReturnType<typeof current>>['verify'],
            }),
        });
    }
    const next = t.assignments.at(-1)!;
    const p = preview(s, t);
    expect(p.assignments).toEqual([next.id]);
    s.db.save();
    s.close();
    const restarted = open();
    expect(() => confirm(restarted, p.token)).toThrow();
    const restored = restarted.tasks.task(t.id);
    const again = preview(restarted, restored);
    expect(again.assignments).toEqual([next.id]);
    confirm(restarted, again.token);
    expect(runs.map(r => r.thread.role)).toEqual(['coordinator']);
});

test('coordinator preview rechecks permission, ownership, halt, login and stale progress; full is never implicit', async () => {
    const { s, row, create, runs } = setup();
    const t = create([row('A')], false, 'full');
    const p = preview(s, t);
    expect(() => confirm(s, p.token)).toThrow();
    const second = preview(s, t);
    t.coordinator!.options.permission = 'ask';
    expect(() => confirm(s, second.token, true)).toThrow();
    t.coordinator!.options.permission = 'full';
    const third = preview(s, t);
    t.planRevision = (t.planRevision ?? 0) + 1;
    expect(() => confirm(s, third.token, true)).toThrow();
    const fourth = preview(s, t);
    await s.taskCommand({ op: 'halt', task: t.id });
    expect(() => confirm(s, fourth.token, true)).toThrow();
    expect(() => preview(s, t)).toThrow();
    await s.taskCommand({ op: 'unhalt', task: t.id });
    s.tasks.recovery.hold(s.island(t.coordinator!.island));
    expect(() => preview(s, t)).toThrow();
    expect(runs).toHaveLength(0);
});

test('missing files hold downstream work; manual acceptance follows the coordinator and the actual recipient', async () => {
    const { s, dir, row, create, runs } = setup();
    const t = create([row('A', { deliverables: ['A.md'], gate: 'review' }), row('B', { dependsOn: ['A'] })]);
    const [a, b] = t.assignments;
    runs[0].n.end('completed');
    await flush();
    expect(status(t, a)).toBe('missing');
    expect(status(t, b)).toBe('blocked');
    expect(runs).toHaveLength(1);
    s.taskCommand({ op: 'action', task: t.id, assignment: a.id, action: 'redispatch' });
    fs.writeFileSync(path.join(dir, 'A.md'), 'review');
    const deliveredAt = new Date(Date.now() + 1000);
    fs.utimesSync(path.join(dir, 'A.md'), deliveredAt, deliveredAt);
    runs[1].n.end('completed');
    await flush();
    expect(status(t, a)).toBe('review');
    expect(preview(s, t).assignments).toEqual([b.id]);
    t.autoDispatch = false;
    s.taskCommand({
        op: 'action',
        task: t.id,
        assignment: a.id,
        action: 'pass',
        message: 'Keep the approved boundary',
    });
    const p = preview(s, t);
    expect(p.assignments).toEqual([b.id]);
    expect(p.prompt).toContain('Keep the approved boundary');
    confirm(s, p.token);
    runs[2].n.end('completed');
    await flush();
    s.taskCommand({ op: 'action', task: t.id, assignment: b.id, action: 'dispatch' });
    expect(runs[3].text).toContain('Keep the approved boundary');
    expect(a.attempts).toHaveLength(2);
});

test('sleep through reset after relay: one read for the island, no replay of the relayed assignment', async () => {
    const { s, row, create, runs, read, native, other } = setup();
    const t = create([row('A'), row('B', { dependsOn: ['A'] })]);
    const [a, b] = t.assignments;
    const source = runs[0].thread;
    s.limits.update(native.id, 'claude-usage', usage(100));
    runs[0].n.end('limit');
    s.resume(source.id, { resetOnce: { turn: current(a)!.turns.at(-1)!, at: reset + minute } });
    const c = create([row('C')]).assignments[0];
    const dest = s.relay(source.id, other.id, 'Handoff', { model: '', effort: '', permission: 'ask' });
    s.active.get(dest)!.n.end('completed');
    await flush();
    expect(source.resetOnce).toBeUndefined();
    expect(status(t, a)).toBe('done');
    expect(s.snapshot().quotaWakeups![0].assignments).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    vi.setSystemTime(reset + 2 * minute);
    await Promise.all([s.limits.tick(Date.now()), s.limits.tick(Date.now())]);
    await s.limits.tick(Date.now() + minute);
    expect(read).toHaveBeenCalledTimes(1);
    expect(current(a)?.thread).toBe(dest);
    expect(
        runs
            .slice(2)
            .map(r => r.thread.assignment)
            .sort(),
    ).toEqual([b.id, c.id].sort());
    expect(runs.slice(2).every(r => r.island.id === native.id)).toBe(true);
});

test('receipt uncertainty takes precedence over ready status and blocks coordinator replay', () => {
    const { s, row, create, runs } = setup();
    const t = create([row('A')]);
    const a = t.assignments[0],
        th = runs[0].thread;
    const receipt = {
        id: uuid(),
        thread: th.id,
        task: t.id,
        kind: 'relay' as const,
        state: 'uncertain' as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        fingerprint: 'pending',
        chars: 1,
    };
    (s.db.state.receipts ??= []).push(receipt);
    expect(boardStates(s.snapshot(), t).get(a.id)?.label).toBe(tr('flow.uncertain'));
    expect(() => preview(s, t)).toThrow();
    expect(runs).toHaveLength(1);
});

test('full slot: revoking an approved move cannot stop a newer attempt or wake on restart', async () => {
    const { s, row, native, other, create, runs, open } = setup();
    const t = create([row('A'), row('B', { island: other.id }), row('C', { permission: 'read' })]);
    const [, b, c] = t.assignments;
    runs[0].n.claude({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: '401 Authentication required',
        usage: { input_tokens: 0, output_tokens: 0 },
    });
    await flush();
    expect(runs[1].thread.assignment).toBe(b.id);
    const recovery = s.tasks.recovery;
    const request = { island: native.id, assignments: [c.id], target: other.id };
    const p = recovery.preview(request);
    expect(p.rows[0].after.permission).toBe('read');
    recovery.confirm({ token: p.token, confirmed: true });
    expect(boardStates(s.snapshot(), t).get(c.id)?.label).toBe(tr('board.slots'));
    const revoke = {
        op: 'queue',
        action: 'revokeRecovery',
        task: t.id,
        assignment: c.id,
        revision: c.recovery!.revision,
    } as const;
    expect(() => s.taskCommand({ ...revoke, revision: 'old' })).toThrow();
    s.taskCommand(revoke);
    expect(() => s.taskCommand(revoke)).toThrow();
    runs[1].n.end('completed');
    await flush();
    expect(current(c)?.stopRequested).toBe(true);
    s.close();
    const next = open(),
        restored = next.tasks.task(t.id);
    next.tasks.advance(restored);
    expect(preview(next, restored).assignments).not.toContain(c.id);
    expect(runs).toHaveLength(2);
});

test('04 retained prompt stays out of the board index; expiry, explicit full confirmation and revocation are separate', async () => {
    const { s, other, native, project, runs, read } = setup();
    const th = s.thread(s.create(project, native.id, { model: '', effort: '', permission: 'full' }));
    s.send(th.id, 'parent', th.options);
    const ask = (prompt: string) =>
        s.collab.delegations
            .request(
                runs[0],
                other,
                'worker',
                { model: '', effort: '', permission: 'full' },
                prompt,
                new AbortController().signal,
                msg('collab.name'),
                msg('collab.name'),
            )
            .catch(() => null);
    const first = ask('private request'),
        second = ask('another request');
    expect(render(s)).toContain(tr('task.awaitingApproval'));
    vi.advanceTimersByTime(600000);
    await Promise.all([first, second]);
    const queue = s.index().delegationQueue;
    expect(queue).toHaveLength(2);
    expect(JSON.stringify(queue)).not.toMatch(/private request|token|prompt/i);
    expect(render(s)).toContain(tr('chat.expired'));
    expect(render(s)).not.toContain('private request');
    const inspect = (id: string) => s.taskCommand({ op: 'queue', action: 'previewWorker', id });
    const p = inspect(queue[0].id);
    expect(p.prompt).toBe('private request');
    expect(p.requiresFullConfirm).toBe(true);
    const command = {
        op: 'queue',
        action: 'confirmWorker',
        confirmation: { token: p.token!, confirmed: true },
    } as const;
    expect(() => s.taskCommand(command)).toThrow();
    const approved = { ...command, confirmation: { ...command.confirmation, confirmFull: true as const } };
    const launched = s.taskCommand(approved);
    expect(runs[1].thread.id).toBe(launched.worker);
    expect(() => s.taskCommand(approved)).toThrow();
    const cancel = inspect(queue[1].id);
    s.taskCommand({ op: 'queue', action: 'cancelWorker', id: cancel.id });
    expect(() =>
        s.taskCommand({ ...approved, confirmation: { ...approved.confirmation, token: cancel.token! } }),
    ).toThrow();
    expect(s.index().delegationQueue).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(runs).toHaveLength(2);
    expect(allowedAction('float', true, 'app#float', 'app', 'task')).toBe(false);
});

test('scope proposals pin the task, model, paths and ceiling; never become standing permissions', () => {
    const { s, native, row, create, runs } = setup();
    const t = create([row('A', { model: 'local' })], false);
    const scope = {
        task: t.id,
        assignment: t.assignments[0].id,
        island: native.id,
        model: 'local',
        paths: ['A.md'],
        ceiling: 'ask' as const,
        expiresAt: Date.now() + minute,
    };
    const propose = () => s.taskCommand({ op: 'queue', action: 'previewScope', scope });
    const a = propose();
    expect(a.enabled).toBe(false);
    expect(s.taskCommand({ op: 'queue', action: 'revokeScope', id: a.id }).state).toBe('revoked');
    const b = propose();
    vi.setSystemTime(scope.expiresAt);
    expect(s.taskCommand({ op: 'queue', action: 'scopeStatus', id: b.id }).state).toBe('expired');
    expect(() =>
        s.taskCommand({
            op: 'queue',
            action: 'previewScope',
            scope: { ...scope, expiresAt: Date.now() + minute, paths: ['B.md'] },
        }),
    ).toThrow();
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(runs).toHaveLength(0);
});

test('a late worker report cannot wake a closed coordinator or reopen a human review after restart', async () => {
    const { s, create, row, runs, open } = setup();
    const t = create([row('A', { gate: 'review' })]);
    const parent = runs[0].thread,
        co = s.thread(t.coordinator!.thread!);
    runs[0].n.end('completed');
    await flush();
    expect(status(t, t.assignments[0])).toBe('review');
    parent.workerReports = ['late assignment note'];
    co.workerReports = ['late coordinator note'];
    s.db.save();
    s.close();
    const next = open();
    vi.advanceTimersByTime(500);
    await flush();
    const restored = next.tasks.task(t.id);
    expect(runs).toHaveLength(1);
    expect(next.thread(co.id).workerReports).toEqual(['late coordinator note']);
    expect(() => preview(next, restored)).toThrow();
    next.taskCommand({ op: 'action', task: t.id, assignment: restored.assignments[0].id, action: 'pass' });
    expect(() => preview(next, restored)).toThrow();
    expect(runs).toHaveLength(1);
});

test('a retained request loses its launch right as soon as its formal assignment finishes', async () => {
    const { s, create, row, runs, other } = setup();
    const t = create([row('A')]);
    const waiting = s.collab.delegations
        .request(
            runs[0],
            other,
            'worker',
            { model: '', effort: '', permission: 'ask' },
            'check',
            new AbortController().signal,
            msg('collab.name'),
            msg('collab.name'),
        )
        .catch(() => null);
    vi.advanceTimersByTime(600000);
    await waiting;
    const id = s.index().delegationQueue[0].id;
    const p = s.taskCommand({ op: 'queue', action: 'previewWorker', id });
    expect(p.token).toBeTruthy();
    runs[0].n.end('completed');
    await flush();
    expect(status(t, t.assignments[0])).toBe('done');
    expect(() =>
        s.taskCommand({
            op: 'queue',
            action: 'confirmWorker',
            confirmation: { confirmed: true, token: p.token! },
        }),
    ).toThrow();
    expect(s.taskCommand({ op: 'queue', action: 'previewWorker', id }).token).toBeUndefined();
    s.taskCommand({ op: 'queue', action: 'cancelWorker', id });
    expect(runs).toHaveLength(1);
});

test('a quota continuation rebuilds open rows, not the old coordinator request or a closed assignment', async () => {
    const { s, create, row, runs } = setup();
    const t = create([row('A'), row('B')], false);
    const co = s.thread(t.coordinator!.thread!);
    s.send(co.id, 'prior assignment instruction', co.options);
    runs[0].n.end('limit');
    t.assignments[0].doneBy = 'user';
    await flush();
    expect(preview(s, t)).toBeDefined();
    vi.advanceTimersByTime(minute);
    s.limits.update(co.island, 'codex-read', { ordinaryUsageAllowed: null });
    s.limits.resume(co, true);
    expect(runs[1].text).toContain('B.md');
    expect(runs[1].text).not.toContain('A.md');
    expect(runs[1].text).not.toContain('prior assignment instruction');
    expect(s.collab.coordinationTurns.has(runs[1])).toBe(true);
    expect(t.assignments.every(a => !current(a))).toBe(true);
});

test('a high-access coordinator requires a new board confirmation after a quota pause', async () => {
    const { s, create, row, runs } = setup();
    const t = create([row('A')], false, 'full');
    const co = s.thread(t.coordinator!.thread!);
    s.send(co.id, 'pause', co.options);
    runs[0].n.end('limit');
    await flush();
    vi.advanceTimersByTime(minute);
    s.limits.update(co.island, 'codex-read', { ordinaryUsageAllowed: true });
    expect(() => s.limits.resume(co, true)).toThrow(tr('recovery.full'));
    expect(runs).toHaveLength(1);
    const p = preview(s, t);
    expect(p.settings.permission).toBe('full');
    confirm(s, p.token, true);
    expect(runs[1].options.permission).toBe('full');
});

test('halt invalidates a previously issued preview even after unhalt; injected settings cannot ride a confirmation', async () => {
    const { s, create, row, runs } = setup();
    const t = create([row('A')], false);
    const p = preview(s, t);
    await s.taskCommand({ op: 'halt', task: t.id });
    await s.taskCommand({ op: 'unhalt', task: t.id });
    expect(() => confirm(s, p.token)).toThrow();
    const forged = {
        op: 'queue',
        action: 'confirmCoordinator',
        token: preview(s, t).token,
        confirmed: true,
        permission: 'full',
    } as const;
    expect(() => s.taskCommand(forged)).toThrow();
    expect(runs).toHaveLength(0);
});

test('a resolved assignment cannot be reactivated by a stale worker receipt; dismissal still works', async () => {
    const { s, row, create, runs } = setup();
    const t = create([row('A')]);
    const th = runs[0].thread;
    const receipt = {
        id: uuid(),
        thread: th.id,
        source: uuid(),
        kind: 'worker' as const,
        state: 'uncertain' as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        fingerprint: 'pending',
        chars: 1,
    };
    th.workerReports = [{ worker: receipt.source, turn: uuid(), text: 'pending', receipt: receipt.id }];
    s.deliveries.rows.push(receipt);
    runs[0].n.end('completed');
    await flush();
    expect(status(t, t.assignments[0])).toBe('done');
    expect(() => s.receipt(receipt.id, { action: 'resend', confirmed: true })).toThrow(
        tr('flow.unavailable'),
    );
    s.receipt(receipt.id, { action: 'dismiss' });
    expect(receipt.state).toBe('dismissed');
    expect(runs).toHaveLength(1);
});

test('coordinator rechecks the snapshot at the deferred provider boundary', () => {
    const { s, row, create, runs } = setup();
    const t = create([row('A')], false);
    const first = preview(s, t);
    let delayed: Run | undefined;
    vi.mocked(Codex.prototype.send).mockImplementationOnce(async r => {
        delayed = r;
    });
    confirm(s, first.token);
    expect(delayed).toBeDefined();
    t.assignments[0].doneBy = 'user';
    expect(() => delayed!.beforePrompt!()).toThrow();
    expect(runs).toEqual([]);
});

test('a reviewed reassignment waits for its slot, then dispatches once on the reviewed island', async () => {
    const { s, create, row, other, native, runs } = setup();
    s.tasks.recovery.hold(native);
    const t = create([row('A', { island: other.id }), row('B', { permission: 'read' })]);
    const b = t.assignments[1];
    const request = { island: native.id, target: other.id, assignments: [b.id] };
    const plan = s.tasks.recovery.preview(request);
    expect(plan.rows[0].after).toMatchObject({ island: other.id, permission: 'read' });
    s.tasks.recovery.confirm({ token: plan.token, confirmed: true });
    const revision = b.recovery!.revision;
    expect(current(b)).toBeUndefined();
    runs[0].n.end('completed');
    await flush();
    expect(runs[1].thread.assignment).toBe(b.id);
    expect(runs[1].island.id).toBe(other.id);
    expect(runs[1].options.permission).toBe('read');
    expect(() =>
        s.taskCommand({ op: 'queue', action: 'revokeRecovery', task: t.id, assignment: b.id, revision }),
    ).toThrow();
    expect(current(b)?.status).toBe('running');
    s.tasks.advance(t);
    expect(runs).toHaveLength(2);
});

test('status-only recovery never piggybacks or wakes a second turn with an older worker report', async () => {
    const { s, row, create, runs } = setup();
    const t = create([row('A')], false);
    const co = s.thread(t.coordinator!.thread!);
    co.workerReports = ['old report'];
    const view = preview(s, t);
    confirm(s, view.token);
    expect(runs[0].text).not.toContain('old report');
    runs[0].n.end('completed');
    vi.advanceTimersByTime(200);
    await flush();
    expect(runs).toHaveLength(1);
    expect(co.workerReports).toEqual(['old report']);
});
