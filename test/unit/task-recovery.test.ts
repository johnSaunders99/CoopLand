import { taskCatalog } from '../fixtures/effort-catalog';
import { afterEach, expect, test, vi } from 'vitest';
import path from 'node:path';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { current, fresh, status, type Input } from '../../src/shared/tasks';
import type { Run } from '../../src/main/providers/types';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { category } from '../../src/main/providers/normalize';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const live = new Set<Service>();
afterEach(() => {
    for (const s of live) s.close();
    live.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

// Keep the real journal, scheduling, normalizer, receipts and store. Only replace provider I/O.
function setup(maxParallel = 1) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/task-recovery-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        runs.push(r);
    };
    const claude = vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Claude.prototype, 'stop').mockImplementation(async r => {
        r.cancel = true;
    });
    const open = () => {
        const s = new Service(new Store(dir), () => {});
        taskCatalog(s);
        const source = s.db.settings.islands.find(i => i.provider === 'claude')!;
        s.models[source.id].push({ model: 'm', default: false, efforts: ['high'] });
        live.add(s);
        return s;
    };
    const s = open(),
        db = s.db;
    const [other, source] = db.settings.islands;
    const sibling = { ...source, id: uuid(), name: 'Shared' };
    db.settings.islands.push(sibling);
    s.models[sibling.id] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const task = s.taskCommand({ op: 'create', project: s.project(dir), title: 'T', goal: 'G' }) as string;
    const t = s.tasks.task(task);
    t.maxParallel = maxParallel;
    const row = (key: string, island = source.id): Input => ({
        ...fresh(island, key),
        title: key,
        brief: 'Test ' + key,
        budget: 4500,
        writeScope: [key + '.ts'],
    });
    const approve = (...assignments: Input[]) => {
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return t.assignments;
    };
    const restart = () => {
        s.close();
        live.delete(s);
        return open();
    };
    return {
        s,
        t,
        task,
        source,
        other,
        sibling,
        row,
        approve,
        restart,
        runs,
        claude,
        send,
        recovery: s.tasks.recovery,
    };
}
const flush = async () => {
    await new Promise(resolve => setImmediate(resolve));
};
function auth(r: Run) {
    r.n.claude({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: '401 Authentication required',
        usage: { input_tokens: 0, output_tokens: 0 },
    });
}

test.each([
    ['401 Authentication required', 'auth'],
    ['not logged in', 'auth'],
    ['Your access token has expired', 'auth'],
    ['407 Proxy Authentication Required', 'proxy'],
    ['ECONNRESET', 'network'],
    ['model_not_found', 'model'],
    ['spawn cli ENOENT', 'cli'],
    ['usageLimitExceeded', 'limit'],
    ['login.test.ts: expected author to equal quota', 'other'],
    ['tests failed', 'other'],
])('provider diagnostic: %s', (message, expected) => expect(category(message)).toBe(expected));

test('RC-01: login hold survives restart, spans shared homes and releases just once', async () => {
    const { s, t, task, source, sibling, other, row, approve, restart, runs } = setup();
    const [a, b, c] = approve(row('A'), row('B', sibling.id), row('C', other.id));
    auth(runs[0]);
    await flush();
    expect(status(t, a)).toBe('auth');
    expect(status(t, b)).toBe('queued');
    expect(runs[1].thread.assignment).toBe(c.id);
    runs[1].n.end('completed');
    await flush();
    for (let i = 0; i < 4; i++) s.tasks.advance(t);
    expect(runs).toHaveLength(2);
    const next = restart(),
        r = next.tasks.recovery,
        state = next.tasks.task(task);
    expect(next.index().loginBlocked).toEqual([source.id, sibling.id]);
    const { token, rows } = r.preview({ island: source.id });
    expect(rows.map(x => x.action)).toEqual(['dispatch', 'dispatch']);
    expect(() => r.confirm({ token, confirmed: false as true })).toThrow();
    expect(r.confirm({ token, confirmed: true })).toEqual([a.id, b.id]);
    expect(() => r.confirm({ token, confirmed: true })).toThrow();
    expect(runs).toHaveLength(3);
    expect(runs[2].options).toEqual(runs[0].options);
    expect(runs[2].text).toBe(runs[0].text);
    expect(state.assignments[0].attempts.map(r => r.kind)).toEqual(['dispatch', 'dispatch']);
    runs[2].n.end('completed');
    await flush();
    expect(runs[3].thread.assignment).toBe(b.id);
    runs[3].n.end('completed');
    await flush();
    expect(state.assignments.map(x => x.attempts.length)).toEqual([2, 1, 1]);
    expect(r.preview({ island: source.id }).rows).toEqual([]);
});

test('RC-02: an error alone releases nothing; queued continuation keeps its turn history and dependencies', async () => {
    const { s, t, source, other, row, approve, runs, recovery } = setup();
    const [a, b, c, d] = approve(row('A'), row('B', other.id), row('C'), { ...row('D'), dependsOn: ['A'] });
    const first = runs[0];
    first.n.emit('message.delta', { role: 'assistant', id: 'part', text: 'partial' });
    first.n.emit('error', { category: 'auth', willRetry: false, message: '401' });
    s.tasks.advance(t);
    expect(runs).toHaveLength(1);
    auth(first);
    await flush();
    expect(runs[1].thread.assignment).toBe(b.id);
    expect(status(t, d)).toBe('blocked');
    const { rows, token } = recovery.preview({ island: source.id });
    expect(rows[0]).toMatchObject({ progress: 'partial', action: 'continue' });
    recovery.confirm({ token, confirmed: true });
    expect(status(t, a)).toBe('queued');
    expect(runs).toHaveLength(2);
    runs[1].n.end('completed');
    await flush();
    expect(current(a)).toMatchObject({
        kind: 'continue',
        thread: first.thread.id,
        since: a.attempts[0].startedAt,
    });
    expect(runs[2].options).toEqual(first.options);
    expect(a.budget).toBe(4500);
    expect(status(t, d)).toBe('blocked');
    runs[2].n.end('completed');
    await flush();
    expect(runs[3].thread.assignment).toBe(c.id);
    runs[3].n.end('completed');
    await flush();
    expect(runs[4].thread.assignment).toBe(d.id);
});

test('RC-06: crash after launch is uncertain, never redispatched by startup or a login confirmation', async () => {
    const { task, source, row, approve, runs, restart, recovery } = setup();
    const [a] = approve(row('A'));
    auth(runs[0]);
    const { token } = recovery.preview({ island: source.id });
    recovery.confirm({ token, confirmed: true });
    expect(runs).toHaveLength(2);
    const next = restart(),
        r = next.tasks.recovery;
    next.tasks.advance(next.tasks.task(task));
    expect(() => r.confirm({ token, confirmed: true })).toThrow();
    const p = r.preview({ island: source.id, assignments: [a.id] });
    expect(p.rows[0].progress).toBe('unknown');
    expect(r.confirm({ token: p.token, confirmed: true })).toEqual([]);
    expect(runs).toHaveLength(2);
    const again = r.preview({ island: source.id, assignments: [a.id] });
    r.confirm({ token: again.token, confirmed: true, uncertain: [a.id] });
    expect(runs).toHaveLength(3);
});

test('RC-10: a manual stop beats a late auth failure and never revives with the batch', async () => {
    const { s, task, source, row, approve, runs, recovery } = setup();
    const [a] = approve(row('A'));
    await s.taskCommand({ op: 'action', task, assignment: a.id, action: 'stop' });
    expect(current(a)?.status).toBe('running');
    auth(runs[0]);
    expect(current(a)?.status).toBe('stopped');
    const p = recovery.preview({ island: source.id });
    expect(p.rows).toEqual([]);
    recovery.confirm({ token: p.token, confirmed: true });
    await flush();
    expect(runs).toHaveLength(1);
});

test('reassignment rechecks the catalog and requires explicit high-access confirmation; relay carries history', async () => {
    const { s, source, other, row, approve, runs, recovery } = setup();
    const [a] = approve({ ...row('A'), model: 'm', permission: 'full', deliverables: ['A.ts'] });
    runs[0].n.emit('message.done', { role: 'assistant', id: 'part', text: 'partial work' });
    auth(runs[0]);
    const request = { island: source.id, target: other.id };
    expect(recovery.preview(request).rows[0].blocked).toBe('capability');
    s.models[other.id] = [{ model: 'm', efforts: ['high'], default: true }];
    const p = recovery.preview(request);
    expect(p.rows[0].after).toMatchObject({ model: 'm', effort: 'high', access: 'full' });
    expect(() => recovery.confirm({ token: p.token, confirmed: true })).toThrow();
    s.models[other.id][0].efforts = ['low'];
    expect(() => recovery.confirm({ token: p.token, confirmed: true, full: [a.id] })).toThrow();
    expect(a.island).toBe(source.id);
    s.models[other.id][0].efforts = ['high'];
    recovery.confirm({ token: recovery.preview(request).token, confirmed: true, full: [a.id] });
    expect(a.island).toBe(other.id);
    expect(current(a)?.kind).toBe('relay');
    expect(runs[1].text).toContain('partial work');
    expect(runs[1].text).toContain('A.ts');
    expect(runs[1].options).toEqual(runs[0].options);
    expect(recovery.held(source.id)).toBe(true);
    expect(s.deliveries.rows).toHaveLength(1);
    runs[1].n.end('failed', 'connection lost', 'network');
    const pending = recovery.preview({ island: other.id, assignments: [a.id] });
    expect(pending.rows[0].blocked).toBe('receipt');
    expect(recovery.confirm({ token: pending.token, confirmed: true, uncertain: [a.id] })).toEqual([]);
    expect(runs).toHaveLength(2);
});

test('background work retains the slot past the failed turn until its stop is observed', async () => {
    const { s, other, row, approve, runs, t } = setup();
    const [a, b] = approve(row('A'), row('B', other.id));
    const w = {
        type: 'command',
        origin: 'cli',
        title: 'check',
        id: 'cmd',
        turnId: runs[0].localTurn,
        background: true,
        startedAt: Date.now(),
        status: 'running',
    };
    runs[0].n.emit('work.updated', w);
    auth(runs[0]);
    await flush();
    expect(status(t, a)).toBe('running');
    expect(runs).toHaveLength(1);
    s.record(runs[0].thread.id, w.turnId, 'work.updated', { ...w, status: 'stopped' });
    await flush();
    expect(status(t, a)).toBe('auth');
    expect(runs[1].thread.assignment).toBe(b.id);
});

test('a confirmed but unsent recovery survives restart; an interrupted neighbor does not run again', async () => {
    const { s, task, source, other, row, approve, runs, recovery, restart } = setup();
    s.hooks.models(source.id, s.models[source.id]);
    const [a, b] = approve(row('A'), row('B', other.id));
    auth(runs[0]);
    await flush();
    recovery.confirm({ token: recovery.preview({ island: source.id }).token, confirmed: true });
    expect(a.recovery).toBeDefined();
    // The startup scheduler runs inside the constructor, before any live probe.
    const next = restart(),
        t = next.tasks.task(task);
    await flush();
    expect(runs.map(r => r.thread.assignment)).toEqual([a.id, b.id, a.id]);
    expect(current(t.assignments[1])?.status).toBe('stopped');
    expect(t.assignments[0].recovery).toBeUndefined();
    next.tasks.advance(t);
    expect(runs).toHaveLength(3);
});

test('stop cancels a confirmed recovery without waking it when a slot opens', async () => {
    const { s, task, source, other, row, approve, runs, recovery } = setup();
    const [a] = approve(row('A'), row('B', other.id));
    auth(runs[0]);
    await flush();
    recovery.confirm({ token: recovery.preview({ island: source.id }).token, confirmed: true });
    s.taskCommand({ op: 'action', task, assignment: a.id, action: 'stop' });
    runs[1].n.end('completed');
    await flush();
    expect(a.recovery).toBeUndefined();
    expect(current(a)?.status).toBe('stopped');
    expect(runs).toHaveLength(2);
});

test('a cold reassignment stays bound to the reviewed destination while waiting for a slot', async () => {
    const { s, source, other, row, approve, runs, recovery, t } = setup();
    const [, b, c] = approve(row('A'), row('B', other.id), { ...row('C'), permission: 'read' });
    auth(runs[0]);
    await flush();
    expect(runs[1].thread.assignment).toBe(b.id);
    const request = { island: source.id, assignments: [c.id], target: other.id };
    const p = recovery.preview(request);
    expect(p.rows[0].after.permission).toBe('read');
    recovery.confirm({ token: p.token, confirmed: true });
    expect(status(t, c)).toBe('queued');
    expect(c.attempts).toHaveLength(0);
    s.island(other.id).model = 'different';
    runs[1].n.end('completed');
    await flush();
    expect(status(t, c)).toBe('stale');
    expect(runs).toHaveLength(2);
    s.island(other.id).model = '';
    recovery.confirm({ token: recovery.preview(request).token, confirmed: true });
    expect(runs[2].island.id).toBe(other.id);
    expect(runs[2].options.permission).toBe('read');
});

test('disabled auto-dispatch and a different login home remain independent of a failed login', async () => {
    const { s, t, source, sibling, row, approve, runs, recovery } = setup();
    s.island(sibling.id).home = path.join(s.db.root, 'other-home');
    const [, b, c] = approve(row('A'), row('B', sibling.id), row('C'));
    auth(runs[0]);
    await flush();
    expect(runs[1].thread.assignment).toBe(b.id);
    t.autoDispatch = false;
    const p = recovery.preview({ island: source.id });
    expect(p.islands).toEqual([source.id]);
    expect(p.rows.find(x => x.assignment === c.id)?.blocked).toBe('manual');
    recovery.confirm({ token: p.token, confirmed: true });
    runs[1].n.end('completed');
    await flush();
    runs[2].n.end('completed');
    await flush();
    expect(c.attempts).toHaveLength(0);
});

test('Claude stream-json fake: an ordinary account receives a 401 without a quota hold', async () => {
    const { s, t, source, row, approve, claude } = setup();
    claude.mockRestore();
    const [a] = approve({ ...row('A'), brief: '[[fake:endpoint-auth]]' });
    await vi.waitFor(() => expect(status(t, a)).toBe('auth'), { timeout: 10000 });
    expect(s.tasks.recovery.held(source.id)).toBe(true);
    expect(s.limits.held(source.id)).toBe(false);
    expect(a.attempts).toHaveLength(1);
});

test('approved quota recovery keeps the original thread without awaiting a meter event', async () => {
    const { s, source, row, approve, runs, recovery } = setup();
    const [a] = approve(row('A'));
    runs[0].n.end('limit');
    expect(recovery.held(source.id)).toBe(false);
    const p = recovery.preview({ island: source.id, assignments: [a.id] });
    expect(p.rows[0].action).toBe('resume');
    recovery.confirm({ token: p.token, confirmed: true });
    await flush();
    expect(runs).toHaveLength(2);
    s.limits.update(source.id, 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: 5, resets_at: new Date(Date.now() + 60000).toISOString() },
            seven_day: { utilization: 10, resets_at: new Date(Date.now() + 86400000).toISOString() },
        },
    });
    await flush();
    expect(current(a)).toMatchObject({ thread: runs[0].thread.id, kind: 'resume' });
    expect(runs).toHaveLength(2);
});

test('an explicitly approved recovery respects the known cooldown, survives restart and fires only once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        const { s, source, row, approve, runs, recovery, restart } = setup();
        const [a] = approve(row('A'));
        await s.quota(source.id, { timedResume: true });
        const end = Date.now() + 60000;
        s.limits.update(source.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 100, resets_at: new Date(end).toISOString() } },
        });
        runs[0].n.end('limit');
        const p = recovery.preview({ island: source.id, assignments: [a.id] });
        recovery.confirm({ token: p.token, confirmed: true });
        expect(a.recovery?.resumeAt).toBe(end + 60000);
        const next = restart();
        vi.setSystemTime(end);
        await next.limits.tick(Date.now());
        expect(runs).toHaveLength(1);
        vi.setSystemTime(end + 60000);
        await Promise.all([next.limits.tick(Date.now()), next.limits.tick(Date.now())]);
        await flush();
        expect(runs).toHaveLength(2);
        expect(runs[1].thread.id).toBe(runs[0].thread.id);
        const later = Date.now() + 3600000;
        next.limits.update(source.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 100, resets_at: new Date(later).toISOString() } },
        });
        runs[1].n.end('limit');
        await flush();
        expect(runs[1].thread.resetOnce).toBeUndefined();
        expect(runs[1].thread.resumeHold?.turn).toBeTruthy();
        vi.setSystemTime(later + 60000);
        await next.limits.tick(Date.now());
        expect(runs).toHaveLength(2);
        next.resume(runs[1].thread.id, { now: true });
        await flush();
        expect(runs).toHaveLength(3);
        expect(runs[2].thread.id).toBe(runs[0].thread.id);
    } finally {
        vi.useRealTimers();
    }
});

test('an unfinished tool needs an individual decision even after login is confirmed', async () => {
    const { source, row, approve, runs, recovery } = setup();
    const [a] = approve(row('A'));
    runs[0].n.emit('tool.started', { id: 'write', type: 'fileChange', title: 'Edit' });
    auth(runs[0]);
    const p = recovery.preview({ island: source.id });
    expect(p.rows[0].progress).toBe('unknown');
    expect(recovery.confirm({ token: p.token, confirmed: true })).toEqual([]);
    await flush();
    expect(runs).toHaveLength(1);
    const next = recovery.preview({ island: source.id, assignments: [a.id] });
    recovery.confirm({ token: next.token, confirmed: true, uncertain: [a.id] });
    expect(runs[1].thread.id).toBe(runs[0].thread.id);
});

test('only a pre-write transient transport code gets one delayed retry, not a failed job', async () => {
    const { claude, row, approve, runs, t, s, source, recovery } = setup();
    const error = Object.assign(Error('ECONNRESET'), { code: 'ECONNRESET' });
    claude.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    const [a, b] = approve(row('A'), row('B'));
    await flush();
    expect(claude).toHaveBeenCalledTimes(1);
    await vi.waitFor(
        () => expect(current(a)?.failure).toEqual({ reason: 'network', progress: 'notStarted' }),
        { timeout: 4000 },
    );
    expect(claude).toHaveBeenCalledTimes(3);
    runs[0].n.end('failed', 'test failed', 'other');
    await flush();
    s.tasks.advance(t);
    expect(current(b)?.failure?.reason).toBe('work');
    expect(recovery.preview({ island: source.id }).rows).toHaveLength(0);
    expect(claude).toHaveBeenCalledTimes(3);
});
