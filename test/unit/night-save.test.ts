import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { atomic, Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { blocks, fingerprint } from '../../src/main/receipts';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { fresh, status } from '../../src/shared/tasks';
import { DELEGATION_RETENTION_MS, type DelegationRequest } from '../../src/shared/collab';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const live = new Set<Service>();
afterEach(() => {
    vi.restoreAllMocks();
    for (const s of live) if (!s.closing) s.close();
    live.clear();
    vi.unstubAllEnvs();
});

const read = (file: string) => fs.readFileSync(file, 'utf8');
const dir = () => tempDir(path.resolve('.cache/test/night-save-'));
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function fault(file: string, code = 'EIO', failures = Infinity, match = (_raw: string) => true) {
    const rename = fs.renameSync;
    const attempts: string[] = [];
    const error = Object.assign(Error('injected ' + code), { code, syscall: 'rename' });
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === file && match(read(String(from)))) {
            attempts.push(String(from));
            if (attempts.length <= failures) throw error;
        }
        rename(from, to);
    });
    return { attempts, error, release: () => spy.mockRestore() };
}
function open(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    taskCatalog(s);
    live.add(s);
    return s;
}
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = dir();
    vi.stubEnv('COOPLAND_DATA', root);
    const runs: Run[] = [];
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        r.beforePrompt?.();
        runs.push(r);
    });
    const s = open(root),
        db = s.db,
        project = s.project(root),
        island = db.settings.islands[0].id,
        thread = s.thread(s.create(project, island)),
        file = path.join(root, 'state.json');
    return { s, db, root, file, project, island, thread, runs };
}

test.runIf(process.platform === 'win32').each(['EPERM', 'EBUSY', 'EACCES'])(
    'short Windows %s contention retries only the same complete sibling',
    code => {
        const root = dir(),
            file = path.join(root, 'group-chat.json');
        atomic(file, { n: 0 });
        const f = fault(file, code, 2);
        atomic(file, { n: 1 });
        expect(f.attempts).toHaveLength(3);
        expect(new Set(f.attempts).size).toBe(1);
        expect(path.dirname(f.attempts[0])).toBe(root);
        expect(fs.readdirSync(root)).toEqual(['group-chat.json']);
        expect(JSON.parse(read(file))).toEqual({ n: 1 });
    },
);

test.each(['EPERM', 'EIO'])('persistent %s keeps both files, restores live references and rethrows', code => {
    const { root, db, s, file, thread } = setup();
    const prior = read(file),
        f = fault(file, code);
    expect(() => s.rename(thread.id, 'not committed')).toThrow(f.error);
    expect(f.attempts.length).toBeLessThanOrEqual(code === 'EPERM' ? 6 : 1);
    expect(new Set(f.attempts).size).toBe(1);
    expect(JSON.parse(read(f.attempts[0])).threads[0].title).toBe('not committed');
    expect(read(file)).toBe(prior);
    f.release();
    expect(s.thread(thread.id)).toBe(thread);
    expect(thread.title).toBe('');
    db.save();
    expect(new Store(root).state.threads[0].title).toBe('');
});

test('a partial temp write never reaches rename or becomes the next startup state', () => {
    const { root, db, file, thread } = setup();
    const before = read(file),
        rename = vi.spyOn(fs, 'renameSync');
    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(target => {
        write(target, '{"threads":');
        throw Object.assign(Error('short write'), { code: 'ENOSPC' });
    });
    thread.archivedAt = 42;
    expect(() => db.save()).toThrow('short write');
    expect(rename).not.toHaveBeenCalled();
    expect(read(file)).toBe(before);
    expect(new Store(root).state.threads[0].archivedAt).toBeUndefined();
    expect(thread.archivedAt).toBeUndefined();
});

test('a failed flush never replaces the settings that actually took effect', () => {
    const root = dir(),
        db = new Store(root),
        file = path.join(root, 'settings.json');
    const before = read(file);
    const rename = vi.spyOn(fs, 'renameSync');
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
        throw Error('flush failed');
    });
    expect(() => db.configure({ ...db.settings, onboarded: true })).toThrow('flush failed');
    expect(rename).not.toHaveBeenCalled();
    expect(read(file)).toBe(before);
    expect(db.settings.onboarded).toBe(false);
    expect(new Store(root).settings.onboarded).toBe(false);
});

test('a stale Store cannot overwrite a newer commit in the same data folder', () => {
    const { root, s, thread } = setup();
    const stale = new Store(root);
    s.rename(thread.id, 'committed');
    stale.state.threads[0].title = 'stale';
    expect(() => stale.save()).toThrow();
    expect(new Store(root).state.threads[0].title).toBe('committed');
});

test.runIf(process.platform === 'win32')(
    'a concurrent commit during rename backoff wins over the old snapshot',
    () => {
        const { root, s, file, thread } = setup();
        const other = new Store(root),
            rename = fs.renameSync;
        vi.spyOn(fs, 'renameSync')
            .mockImplementationOnce(() => {
                other.state.threads[0].title = 'winner';
                other.save();
                throw Object.assign(Error('busy'), { code: 'EPERM' });
            })
            .mockImplementation(rename);
        expect(() => s.rename(thread.id, 'loser')).toThrow('ESTALE');
        expect(JSON.parse(read(file)).threads[0].title).toBe('winner');
    },
);

test('failed draft creation must not pop an existing task during rollback', () => {
    const { s, project, t, file } = board();
    const f = fault(file);
    expect(() => s.taskCommand({ op: 'create', project, title: 'new', goal: 'test' })).toThrow(f.error);
    expect(s.tasks.tasks).toEqual([t]);
    expect(s.tasks.tasks[0]).toBe(t);
});

test.each(['delete', 'undoPromotion'] as const)(
    'a failed %s of a promoted draft must neither lose nor duplicate it on the next save',
    async op => {
        const { s, db, file, thread } = setup();
        const task = s.taskCommand({
            op: 'fromThread',
            thread: thread.id,
            through: 0,
            title: 'draft',
            goal: 'review',
        }) as string;
        const f = fault(file);
        expect(() =>
            s.taskCommand(
                op === 'delete'
                    ? { op, task }
                    : { op, task, thread: thread.id, through: 0, revision: 0, descriptionRevision: 0 },
            ),
        ).toThrow(f.error);
        f.release();
        if (op === 'undoPromotion') await tick();
        db.save();
        await tick();
        expect(thread.task).toBe(task);
        expect(s.tasks.tasks.map(t => t.id)).toEqual([task]);
        expect(JSON.parse(read(file)).tasks).toMatchObject([{ id: task }]);
    },
);

test('failed invalidation cannot consume a delegation, erase its prompt or notify the inbox', () => {
    const { db, thread, file, project, island } = setup();
    const id = uuid(),
        createdAt = Date.now(),
        digest = 'a'.repeat(64);
    const r: DelegationRequest = {
        id,
        approvalId: id,
        project,
        parentThread: thread.id,
        parentTurn: uuid(),
        depth: 1,
        fromIsland: island,
        toIsland: db.settings.islands[1].id,
        options: thread.options,
        prompt: 'review',
        title: 'test',
        revision: digest,
        promptHash: digest,
        dedupKey: digest,
        state: 'interrupted_retained',
        createdAt,
        expiresAt: createdAt + DELEGATION_RETENTION_MS,
    };
    db.delegations.push(r);
    db.save();
    const notify = (db.onDelegationsClosed = vi.fn());
    const before = read(file),
        f = fault(file);
    thread.archivedAt = Date.now();
    expect(() => db.save()).toThrow(f.error);
    f.release();
    expect(notify).not.toHaveBeenCalled();
    expect(read(file)).toBe(before);
    expect(db.delegations[0]).toBe(r);
    expect(r).toMatchObject({ state: 'interrupted_retained', prompt: 'review' });
    expect(thread.archivedAt).toBeUndefined();
    thread.archivedAt = Date.now();
    db.save();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ state: 'cancelled', prompt: '' });
});

test('failure to persist a quota wake-up opt-in does not enable it in memory or on a later save', async () => {
    const { db, root, s, island } = setup();
    await s.quota(island, { wake: false });
    const f = fault(path.join(root, 'quota-checks.json'));
    expect(() => s.limits.wakeup.configure(island, { wake: true })).toThrow(f.error);
    f.release();
    expect(db.quotaChecks[island].disabled).toBe(true);
    db.saveQuotaChecks();
    expect(new Store(root).quotaChecks[island].disabled).toBe(true);
});

test('two initial quota writers cannot erase the first explicit opt-out', async () => {
    const { s, root, island } = setup();
    const older = new Store(root);
    await s.quota(island, { wake: false });
    older.quotaChecks[island] = { disabled: false };
    expect(() => older.saveQuotaChecks()).toThrow('ESTALE');
    expect(new Store(root).quotaChecks[island].disabled).toBe(true);
});

test('failure to reserve a relay never calls send, leaks a link or leaves a phantom receipt', () => {
    const { s, db, thread, project, island, file, runs } = setup();
    const dest = s.thread(s.create(project, island)),
        send = vi.spyOn(s, 'send');
    const f = fault(file, 'EIO', 1);
    expect(() => s.sendRelay(thread, dest, 'relay', thread.options)).toThrow(f.error);
    expect(send).not.toHaveBeenCalled();
    expect(runs).toHaveLength(0);
    expect(thread.relayTo).toBeUndefined();
    expect(dest.relayFrom).toBeUndefined();
    expect(db.state.receipts).toEqual([]);
    expect(JSON.parse(read(file)).receipts).toEqual([]);
});

test('a failed worker reservation preserves the queue and cannot leak into an unrelated save', () => {
    const { s, db, thread, file } = setup();
    const report = { worker: uuid(), turn: uuid(), text: 'result' };
    thread.workerReports = ['legacy', report];
    db.save();
    const before = read(file),
        f = fault(file);
    expect(() => s.deliveries.carry(thread, uuid(), [...thread.workerReports!])).toThrow(f.error);
    f.release();
    expect(thread.workerReports).toEqual(['legacy', { ...report, receipt: undefined }]);
    expect(s.deliveries.rows).toEqual([]);
    db.save();
    expect(read(file)).toBe(before);
});

test('a rejected handoff commit stops dispatch before the adapter and settles as not sent', async () => {
    const { s, thread, file, runs, root } = setup();
    const f = fault(file, 'EIO', 1, raw => JSON.parse(raw).receipts[0]?.state === 'sending');
    s.deliveries.send({ thread: thread.id, kind: 'relay' }, 'one', thread.options);
    await tick();
    expect(f.attempts).toHaveLength(1);
    expect(runs).toHaveLength(0);
    expect(s.deliveries.rows[0].state).toBe('notSent');
    expect(new Store(root).state.receipts![0].state).toBe('notSent');
});

test('interruption saving an acknowledgment leaves the durable barrier; restart never replays worker text', async () => {
    const { s, db, thread, file, runs, root } = setup();
    thread.workerReports = [{ worker: uuid(), turn: uuid(), text: 'result' }];
    db.save();
    s.send(thread.id, 'message', thread.options);
    const receipt = s.deliveries.rows[0];
    expect(receipt.state).toBe('sending');
    const f = fault(file);
    expect(() => runs[0].accepted!()).toThrow(f.error);
    f.release();
    expect(JSON.parse(read(file)).receipts[0].state).toBe('sending');
    expect(receipt.state).toBe('sending');
    expect(thread.workerReports?.[0]).toMatchObject({ receipt: receipt.id });
    const next = open(root);
    expect(next.deliveries.rows[0].state).toBe('uncertain');
    next.send(thread.id, 'next', thread.options);
    await tick();
    expect(runs.map(r => r.text)).toEqual(['message\n\nresult', 'next']);
    expect(next.monitor.box.items.filter(i => i.receipt === receipt.id)).toHaveLength(1);
});

test('failed explicit resend reservation preserves the original decision and fingerprint guard', () => {
    const { s, thread, file, runs, db } = setup();
    s.deliveries.send({ thread: thread.id, kind: 'relay' }, 'one', thread.options);
    runs[0].n.end('failed');
    const original = s.deliveries.rows[0];
    const f = fault(file);
    expect(() => s.receipt(original.id, { action: 'resend', confirmed: true })).toThrow(f.error);
    f.release();
    expect(runs).toHaveLength(1);
    expect(original.state).toBe('uncertain');
    expect(blocks(original, thread.id, fingerprint(thread.id, 'one'))).toBe(true);
    db.save();
    expect(JSON.parse(read(file)).receipts).toEqual([original]);
});

test('an already accepted relay is never undone by a redundant post-send write', () => {
    const { s, db, thread, project, island, file, root } = setup();
    const dest = s.thread(s.create(project, island));
    vi.mocked(Codex.prototype.send).mockImplementation(async r => {
        r.accepted!();
        fault(file);
    });
    const turn = s.sendRelay(thread, dest, 'relay', thread.options);
    expect(db.state.receipts).toMatchObject([{ turn, state: 'accepted' }]);
    expect(new Store(root).state.threads[0].relayTo).toBe(dest.id);
});

test('a synchronous error after acceptance cannot change a receipt to failed', () => {
    const { s, thread, file } = setup();
    vi.spyOn(s, 'send').mockImplementationOnce((_id, _text, _o, _origin, r) => {
        s.deliveries.change(r!, 'sending');
        s.deliveries.change(r!, 'accepted');
        throw Error('after ack');
    });
    expect(() => s.deliveries.send({ thread: thread.id, kind: 'relay' }, 'one', thread.options)).toThrow(
        'after ack',
    );
    expect(JSON.parse(read(file)).receipts[0].state).toBe('accepted');
});

test('failed worker resend cannot leave an unbound automatic resend on reopen', () => {
    const { s, db, thread, file, root } = setup();
    const report = { worker: uuid(), turn: uuid(), text: 'result' };
    thread.workerReports = [report];
    const [first] = s.deliveries.carry(thread, uuid(), [report]);
    s.deliveries.change(first, 'uncertain');
    const f = fault(file, 'EIO', 1, raw => JSON.parse(raw).receipts.length > 1);
    expect(() => s.receipt(first.id, { action: 'resend', confirmed: true })).toThrow(f.error);
    f.release();
    expect(first.state).toBe('uncertain');
    db.save();
    expect(new Store(root).state.threads[0].workerReports).toEqual([{ ...report, receipt: first.id }]);
});

test('a failed result-read commit cannot close the only actionable worker reminder', () => {
    const { s, db, thread, file, root } = setup();
    const report = { worker: uuid(), turn: uuid(), text: 'reply' };
    thread.workerReports = [report];
    const [r] = s.deliveries.carry(thread, uuid(), [report]);
    s.deliveries.change(r, 'uncertain');
    s.deliveries.syncInbox();
    // Same order as Collaboration.acknowledge.
    const f = fault(file);
    expect(() => {
        s.deliveries.read([r.id]);
        thread.workerReports = [];
        db.save();
    }).toThrow(f.error);
    f.release();
    expect(r.state).toBe('uncertain');
    for (const svc of [s, open(root)])
        expect(svc.monitor.box.items.filter(i => i.receipt === r.id && i.state === 'open')).toHaveLength(1);
});

test('two worker reports in one prompt must cross the handoff barrier together', async () => {
    const { s, thread, file, runs } = setup();
    thread.workerReports = ['A', 'B'].map(text => ({ worker: uuid(), turn: uuid(), text }));
    const f = fault(
        file,
        'EIO',
        1,
        raw => JSON.parse(raw).receipts.filter((r: { state: string }) => r.state === 'sending').length === 2,
    );
    s.send(thread.id, 'message', thread.options);
    await tick();
    expect(f.attempts).toHaveLength(1);
    expect(runs).toHaveLength(0);
    expect(s.deliveries.rows.map(r => r.state)).toEqual(['notSent', 'notSent']);
});

function board() {
    const ctx = setup(),
        { s, project, island } = ctx;
    const task = s.taskCommand({ op: 'create', project, title: 'Test', goal: 'Review' }) as string;
    const t = s.tasks.task(task);
    const row = (key: string) => ({ ...fresh(island, key), title: key, brief: 'Review ' + key });
    s.taskCommand({
        op: 'draft',
        task,
        assignments: [
            { ...row('A'), gate: 'review' },
            { ...row('B'), dependsOn: ['A'] },
        ],
    });
    return { ...ctx, task, t };
}

test('a rejected assignment turn-start commit leaves no live run or automatic second attempt', async () => {
    const { s, task, t, runs, file } = board();
    const f = fault(file, 'EIO', 1, raw => !!JSON.parse(raw).tasks[0].assignments[0]?.attempts[0]?.startTurn);
    s.taskCommand({ op: 'approve', task });
    await tick();
    f.release();
    expect(f.attempts).toHaveLength(1);
    s.tasks.advance(t);
    expect(runs).toHaveLength(0);
    expect(t.assignments[0].attempts).toMatchObject([
        { status: 'failed', failure: { progress: 'notStarted' } },
    ]);
    expect(s.active.size).toBe(0);
    const { thread } = t.assignments[0].attempts[0];
    expect(s.db.logs[thread].filter(e => e.kind === 'turn.ended').map(e => e.data.status)).toEqual([
        'failed',
    ]);
    expect(JSON.parse(read(file)).tasks[0].assignments[0].attempts).toMatchObject([{ status: 'failed' }]);
});

test('a late stamp save failure leaves the completed attempt in review, with no retry or unhandled rejection', async () => {
    const { s, task, t, runs, file } = board();
    s.taskCommand({ op: 'approve', task });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fault(
        file,
        'EPERM',
        Infinity,
        raw => !!JSON.parse(raw).tasks[0].assignments[0].attempts[0]?.stamp,
    );
    runs[0].n.end('completed');
    await tick();
    f.release();
    expect(f.attempts).toHaveLength(process.platform === 'win32' ? 5 : 1);
    expect(warn).toHaveBeenCalledWith('Could not record assignment stamp');
    s.tasks.advance(t);
    s.db.save();
    const [a, b] = t.assignments;
    expect(status(t, a)).toBe('review');
    expect(status(t, b)).toBe('blocked');
    expect(a.attempts[0].stamp).toBeUndefined();
    expect(JSON.parse(read(file)).tasks[0].assignments[0].attempts).toMatchObject([{ status: 'completed' }]);
    expect(runs).toHaveLength(1);
});

test('failed board and review approvals stay closed; committed approval and completed rows run once', async () => {
    const { s, task, t, runs, file, root } = board();
    const approve = () => s.taskCommand({ op: 'approve', task });
    const f = fault(file);
    expect(approve).toThrow(f.error);
    f.release();
    expect(runs).toHaveLength(0);
    expect(t.phase).toBe('draft');
    expect(new Store(root).state.tasks[0].phase).toBe('draft');
    approve();
    const [a, b] = t.assignments;
    runs[0].n.end('completed');
    await tick();
    const pass = () => s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass' });
    const gate = fault(file);
    expect(pass).toThrow(gate.error);
    gate.release();
    expect(status(t, a)).toBe('review');
    expect(status(t, b)).toBe('blocked');
    expect(runs).toHaveLength(1);
    pass();
    runs[1].n.end('completed');
    await tick();
    s.close();
    const next = open(root),
        loaded = next.tasks.task(task);
    expect(() => next.taskCommand({ op: 'approve', task })).toThrow();
    expect(() => next.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass' })).toThrow();
    next.tasks.advance(loaded);
    expect(loaded.assignments.map(x => [status(loaded, x), x.attempts.length])).toEqual([
        ['done', 1],
        ['done', 1],
    ]);
    expect(runs).toHaveLength(2);
});

test('a failed recovery confirmation cannot release a hold on the next advance or restart', async () => {
    const { s, t, task, runs, file, db, root, island } = board();
    s.taskCommand({ op: 'approve', task });
    runs[0].n.end('failed', 'test', 'auth');
    await tick();
    const recovery = s.tasks.recovery;
    expect(recovery.held(island)).toBe(true);
    const { token, rows } = recovery.preview({ island });
    expect(rows.length).toBeGreaterThan(0);
    const f = fault(file);
    expect(() => recovery.confirm({ token, confirmed: true })).toThrow(f.error);
    f.release();
    expect(recovery.held(island)).toBe(true);
    expect(t.assignments[0].recovery).toBeUndefined();
    db.save();
    s.tasks.advance(t);
    s.close();
    const next = open(root);
    expect(next.tasks.recovery.held(island)).toBe(true);
    expect(next.tasks.task(task).assignments.map(a => a.attempts.length)).toEqual([1, 0]);
    expect(runs).toHaveLength(1);
});

test('a coordinator allocated before a failed approval must not be linked only in memory', () => {
    const { s, island, project, runs, file } = setup();
    const task = s.taskCommand({ op: 'create', project, island, title: 'board', goal: 'work' }) as string;
    s.taskCommand({
        op: 'draft',
        task,
        assignments: [{ ...fresh(island, 'A'), title: 'row', brief: 'test' }],
    });
    const f = fault(file, 'EIO', 1, raw => JSON.parse(raw).tasks[0].phase === 'active');
    expect(() => s.taskCommand({ op: 'approve', task })).toThrow(f.error);
    f.release();
    expect(runs).toHaveLength(0);
    const t = s.tasks.task(task);
    expect(t.phase).toBe('draft');
    expect(t.coordinator).toEqual(JSON.parse(read(file)).tasks[0].coordinator);
    s.taskCommand({ op: 'approve', task });
    expect(s.thread(t.coordinator!.thread!)).toMatchObject({ role: 'coordinator', task });
    expect(runs).toHaveLength(1);
});

test('interrupted recovery leaves the sending marker intact until a successful reopen', () => {
    const { s, root, file, thread, runs } = setup();
    s.deliveries.send({ kind: 'relay', thread: thread.id }, 'one', thread.options);
    const before = read(file),
        f = fault(file);
    expect(() => new Store(root)).toThrow(f.error);
    expect(read(file)).toEqual(before);
    f.release();
    const next = open(root);
    expect(next.deliveries.rows[0].state).toBe('uncertain');
    const mark = next.deliveries.rows[0].updatedAt;
    s.close();
    expect(JSON.parse(read(file)).receipts[0].updatedAt).toBe(mark);
    expect(runs).toHaveLength(1);
});
