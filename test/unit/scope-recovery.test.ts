import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { current, fresh, status, type Input } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const fake = { async send() {}, async stop() {}, close() {} };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

// Keep the real journal, board, scheduler and inbox. Whole-second file times
// avoid depending on OS timestamp precision or sleeping between decisions.
function setup(patch: Partial<Input> = {}, withPeer = false) {
    const dir = tempDir(path.resolve('.cache/test/p0-scope-recovery-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const start = Math.floor(Date.now() / 1000) * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const island = db.settings.islands[0].id;
    const interruptions: string[] = [];
    s = new Service(
        db,
        () => {},
        undefined,
        item => {
            if (item.kind === 'interrupted' && item.attempt) interruptions.push(item.attempt);
        },
    );
    taskCatalog(s);
    s.pool.set(island, fake);
    const root = path.join(dir, 'project');
    fs.mkdirSync(root);
    const task = s.taskCommand({
        op: 'create',
        project: s.project(root),
        title: 'Board',
        goal: 'Patch',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = {
        assignments: [
            {
                ...fresh(island, 'PANEL'),
                title: 'Panel',
                brief: 'Write a panel',
                writeScope: ['panel.ts'],
                deliverables: ['panel.ts'],
                ...patch,
            },
            {
                ...fresh(island, 'FIX'),
                title: 'Fix',
                brief: 'Update tests',
                writeScope: ['shared/'],
                dependsOn: ['PANEL'],
            },
        ],
    };
    if (withPeer)
        t.draft.assignments.push({
            ...fresh(island, 'PEER'),
            title: 'Peer',
            brief: 'Write other module',
            writeScope: ['peer.ts'],
        });
    s.taskCommand({ op: 'approve', task });
    const [a, owner] = t.assignments;
    const thread = s.tasks.launch(t, a, 'dispatch');
    const run = s.active.get(thread)!;
    const r = current(a)!;
    const ids = { task, assignment: a.id, revision: t.planRevision! };
    const input = {
        ...ids,
        attempt: r.id,
        requestId: 'tests',
        paths: ['shared/check.ts'],
        reason: 'Update the obsolete test fixture',
        minutes: 15,
    };
    const { request } = s.tasks.scope.request(run.thread, input);
    const decision = { op: 'scope', ...ids, request } as const;
    const forward = { ...decision, action: 'forward', owner: owner.id } as const;
    const write = (offset = 1000, text = 'panel', mtime = offset) => {
        const file = path.join(root, 'panel.ts');
        const at = new Date(start + mtime);
        clock.mockReturnValue(start + offset);
        fs.writeFileSync(file, text);
        fs.utimesSync(file, at, at);
    };
    const finish = (offset = 10000) => {
        clock.mockReturnValue(start + offset);
        t.autoDispatch = true;
        run.n.end('completed');
    };
    const followup = () =>
        s.monitor.box.items.some(i => i.kind === 'interrupted' && i.state === 'open' && i.attempt === r.id);
    const held = () => {
        s.tasks.advance(t);
        expect(a.attempts).toEqual([r]);
        expect(status(t, a)).not.toBe('done');
        expect(owner.attempts).toHaveLength(0);
        expect(s.active.size).toBe(0);
    };
    const progressed = () => {
        expect(status(t, a)).toBe('done');
        expect(a.attempts).toEqual([r]);
        expect(r.turns).toEqual([run.localTurn]);
        expect(r.errorMsg).toBeUndefined();
        expect(owner.attempts).toHaveLength(1);
        expect(s.active.get(current(owner)!.thread)!.text).toContain(input.reason);
        expect(followup()).toBe(false);
        s.tasks.advance(t);
        expect(owner.attempts).toHaveLength(1);
    };
    return {
        dir,
        island,
        t,
        a,
        owner,
        run,
        r,
        input,
        decision,
        forward,
        clock,
        interruptions,
        write,
        finish,
        followup,
        held,
        progressed,
    };
}

test('a late handoff finishes the original attempt and dispatches its dependent owner just once', async () => {
    const { write, finish, r, held, followup, forward, progressed, interruptions } = setup();
    write();
    finish();
    await flush();
    expect(r.errorMsg?.code).toBe('scope.pending');
    expect(followup()).toBe(false);
    held();
    s.taskCommand(forward);
    expect(() => s.taskCommand(forward)).toThrow();
    progressed();
    expect(interruptions).not.toContain(r.id);
});

test('forwarding while the original turn is active does not create a false interruption', async () => {
    const { write, finish, r, owner, forward, progressed, interruptions } = setup();
    s.taskCommand(forward);
    expect(r.status).toBe('running');
    expect(owner.attempts).toHaveLength(0);
    write();
    finish();
    await flush();
    progressed();
    expect(interruptions).not.toContain(r.id);
});

test.each(['before', 'after'] as const)(
    'forward %s background drain does not release a live writer',
    async order => {
        const { write, finish, r, run, forward, owner, progressed, interruptions } = setup();
        const work = {
            type: 'command',
            origin: 'cli',
            title: 'check',
            id: 'cmd',
            turnId: run.localTurn!,
            background: true,
            startedAt: Date.now(),
            status: 'running',
        };
        run.n.emit('work.updated', work);
        write();
        finish();
        if (order === 'before') s.taskCommand(forward);
        await flush();
        expect(r.status).toBe('running');
        expect(owner.attempts).toHaveLength(0);
        s.record(r.thread, work.turnId, 'work.updated', { ...work, status: 'completed' });
        await flush();
        if (order === 'after') s.taskCommand(forward);
        progressed();
        expect(interruptions).not.toContain(r.id);
    },
);

test('startup reconciles a persisted handoff without starting any worker in manual dispatch mode', async () => {
    const { dir, island, t, r, write, finish, forward, input } = setup({}, true);
    const peer = t.assignments[2];
    const peerRun = s.active.get(s.tasks.launch(t, peer, 'dispatch'))!;
    const attempt = current(peer)!.id;
    const { request } = s.tasks.scope.request(peerRun.thread, {
        ...input,
        assignment: peer.id,
        attempt,
        paths: ['different.ts'],
    });
    peerRun.n.end('completed');
    s.taskCommand({
        op: 'scope',
        task: t.id,
        assignment: peer.id,
        revision: t.planRevision!,
        action: 'approve',
        request,
    });
    const peerReminder = () =>
        s.monitor.box.items.some(
            i => i.kind === 'interrupted' && i.state === 'open' && i.attempt === attempt,
        );
    expect(peerReminder()).toBe(true);
    write();
    finish();
    await flush();
    t.autoDispatch = false;
    // Old builds saved the decision, but never settled the stopped attempt.
    delete r.scopeWait;
    s.tasks.scope.command(t, forward);
    expect(r.status).toBe('stopped');
    s.close();
    s = new Service(new Store(dir), () => {});
    taskCatalog(s);
    s.pool.set(island, fake);
    const restored = s.tasks.task(t.id);
    const [a, owner] = restored.assignments;
    expect(status(restored, a)).toBe('done');
    expect(a.attempts.map(x => x.id)).toEqual([r.id]);
    expect(owner.attempts).toHaveLength(0);
    expect(s.active.size).toBe(0);
    expect(peerReminder()).toBe(true);
    restored.autoDispatch = true;
    s.tasks.advance(restored);
    expect(s.active.get(current(owner)!.thread)!.text).toContain(input.reason);
});

test('a forwarded request is not human acceptance', () => {
    const { write, finish, t, a, held, forward, progressed } = setup({ gate: 'review' });
    write();
    finish();
    s.taskCommand(forward);
    held();
    expect(status(t, a)).toBe('review');
    expect(a.doneBy).toBeUndefined();
    s.taskCommand({ op: 'action', task: t.id, assignment: a.id, action: 'pass' });
    progressed();
});

test.each(['passed', 'failed'] as const)(
    'the original project verification gates the owner: %s',
    async result => {
        const { write, finish, t, a, held, forward, progressed } = setup();
        const command = 'fake-check';
        const verify = vi.spyOn(s.verifier, 'run').mockImplementation(async (_th, _turn, _auto, progress) => {
            const v = { id: uuid(), command, at: Date.now() };
            progress!({ ...v, status: 'queued' });
            return { ...v, status: result };
        });
        s.verifier.configure(t.project, { command, timeoutMin: 1 });
        write();
        finish();
        expect(verify).not.toHaveBeenCalled();
        s.taskCommand(forward);
        held();
        expect(status(t, a)).toBe('verifying');
        await flush();
        expect(verify).toHaveBeenCalledTimes(1);
        if (result === 'passed') progressed();
        else {
            expect(status(t, a)).toBe('failed');
            held();
        }
    },
);

test.each(['approve', 'reject'] as const)(
    '%s after a completed wait leaves a visible follow-up, not a retry',
    async action => {
        const { dir, t, write, finish, held, decision, followup } = setup();
        write();
        finish();
        s.taskCommand({ ...decision, action });
        await flush();
        held();
        expect(followup()).toBe(true);
        s.close();
        s = new Service(new Store(dir), () => {});
        taskCatalog(s);
        expect(followup()).toBe(true);
        expect(s.tasks.task(t.id).assignments.map(a => a.attempts.length)).toEqual([1, 0]);
        expect(s.active.size).toBe(0);
    },
);

test('a second wait in a manual follow-up on the same attempt gets its own notification', async () => {
    const { run, input, r, finish, decision, followup, interruptions } = setup();
    finish();
    s.taskCommand({ ...decision, action: 'reject' });
    expect(followup()).toBe(true);
    await s.interactive(run.thread.id, 'Continue', run.thread.options);
    expect(followup()).toBe(false);
    const next = s.active.get(run.thread.id)!;
    const { request } = s.tasks.scope.request(next.thread, { ...input, requestId: 'second' });
    next.n.end('completed');
    s.taskCommand({ ...decision, request, action: 'reject' });
    expect(followup()).toBe(true);
    expect(interruptions).toEqual([r.id, r.id]);
});

test.each(['none', 'missing', 'empty', 'stale', 'late'] as const)(
    'no inferred completion for %s output',
    async kind => {
        const { write, finish, held, forward, followup } = setup(kind === 'none' ? { deliverables: [] } : {});
        if (kind === 'empty') write(1000, '');
        if (kind === 'stale') write(-1000);
        finish();
        if (kind === 'late') write(11000);
        s.taskCommand(forward);
        await flush();
        held();
        expect(followup()).toBe(true);
    },
);

test('a post-turn replacement cannot pass with the original modification time', async () => {
    const { write, finish, held, forward } = setup();
    write();
    finish();
    write(11000, 'someone else wrote this', 1000);
    s.taskCommand(forward);
    await flush();
    held();
});

test('a legacy wait without a file snapshot rejects backdated output modified after the turn', async () => {
    // Leave the file metadata clock untouched while replaying an older journal.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 60000);
    const { write, finish, r, held, forward } = setup();
    write();
    finish();
    delete r.scopeWait;
    write(11000, 'later output', 1000);
    s.taskCommand(forward);
    await flush();
    held();
});

test('the last pending request cannot inherit an earlier forwarding decision', async () => {
    const { run, input, write, finish, held, forward, decision, followup } = setup();
    s.taskCommand(forward);
    const { request } = s.tasks.scope.request(run.thread, {
        ...input,
        requestId: 'more',
        paths: ['shared/more.ts'],
    });
    write();
    finish();
    s.taskCommand({ ...decision, request, action: 'reject' });
    await flush();
    held();
    expect(followup()).toBe(true);
});

test('expiry while the worker is still waiting is not an implicit withdrawal', async () => {
    const { t, clock, write, finish, held, followup } = setup();
    write();
    clock.mockReturnValue(t.scopeRequests![0].expiresAt);
    s.monitor.tick(Date.now());
    expect(t.scopeRequests![0].state).toBe('expired');
    finish(16 * 60000);
    await flush();
    held();
    expect(followup()).toBe(true);
});

test('a provider terminal error overrides a later completed marker', async () => {
    const { run, write, finish, held, forward } = setup();
    write();
    run.n.emit('error', { message: 'Lost connection', category: 'network', willRetry: false });
    finish();
    s.taskCommand(forward);
    await flush();
    held();
});

test.each(['stop', 'unknown', 'old turn', 'expired', 'revoked', 'budget'] as const)(
    'a persisted handoff cannot override %s',
    async reason => {
        const { t, write, finish, held, forward, decision, clock, r } = setup();
        write();
        finish();
        await flush();
        s.tasks.scope.command(t, forward);
        if (reason === 'stop') r.stopRequested = true;
        if (reason === 'revoked') s.taskCommand({ ...decision, action: 'revoke' });
        if (reason === 'expired') clock.mockReturnValue(t.scopeRequests![0].expiresAt);
        if (reason === 'old turn') r.turns.push(uuid());
        if (reason === 'unknown')
            s.deliveries.rows.push({
                id: uuid(),
                kind: 'worker',
                thread: r.thread,
                turn: r.turns[0],
                fingerprint: 'pending',
                state: 'uncertain',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                chars: 1,
            });
        if (reason === 'budget')
            s.db.logs[r.thread].find(e => e.kind === 'turn.ended')!.data.reason = 'budget';
        held();
    },
);

test.each(['failed', 'interrupted'] as const)('a real %s event is not a normal wait', async status => {
    const { write, run, t, forward, held } = setup();
    write();
    t.autoDispatch = true;
    run.n.end(status);
    s.taskCommand(forward);
    await flush();
    held();
});

test('only the same worker and turn can withdraw an identical pending request, idempotently', async () => {
    const { write, run, input, t, owner, r, finish } = setup();
    const withdraw = { ...input, withdraw: true };
    const call = () => s.tasks.scope.request(run.thread, withdraw);
    for (const patch of [
        { attempt: uuid() },
        { assignment: owner.id },
        { reason: 'changed' },
        { requestId: 'new' },
    ])
        expect(() => s.tasks.scope.request(run.thread, { ...withdraw, ...patch })).toThrow();
    expect(t.scopeRequests).toHaveLength(1);
    expect(t.scopeRequests![0].state).toBe('pending');
    const result = call();
    expect(result).toMatchObject({ withdrawn: true, state: 'revoked', approved: false });
    expect(call()).toEqual(result);
    write();
    finish();
    await flush();
    expect(r.status).toBe('completed');
    expect(owner.attempts).toHaveLength(1);
    expect(() => call()).toThrow();
});

test('a pending withdrawal cannot be transferred to a new turn or used to revoke a grant', async () => {
    const { run, input, decision, t } = setup();
    s.taskCommand({ ...decision, action: 'approve' });
    expect(() => s.tasks.scope.request(run.thread, { ...input, withdraw: true })).toThrow();
    expect(t.scopeRequests![0].state).toBe('approved');
    const other = { ...input, requestId: 'other', paths: ['other.ts'] };
    s.tasks.scope.request(run.thread, other);
    run.n.end('completed');
    await s.interactive(run.thread.id, 'Continue', run.thread.options);
    expect(() => s.tasks.scope.request(run.thread, { ...other, withdraw: true })).toThrow();
    expect(t.scopeRequests![1].withdrawnByWorker).toBeUndefined();
});
