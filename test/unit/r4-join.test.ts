import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import type { Run } from '../../src/main/providers/types';
import { current, fresh, done, allDone, type Assignment, type Task } from '../../src/shared/tasks';
import type { IssueCommand } from '../../src/shared/task-issues';
import { taskCatalog } from '../fixtures/effort-catalog';
import { tempDir } from '../fixtures/temp-dir';

const frame = {};
const base = '.cache/fixture/candidate';
const target = base + '/src/parser.ts';
const mine = base + '/src/report.ts';
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service,
    t: Task,
    a: Assignment,
    b: Assignment,
    c: Assignment,
    dir: string,
    root: string,
    sent: Run[],
    now: number;
const flush = async () => {
    for (let n = 0; n < 8; n++) await new Promise<void>(resolve => setImmediate(resolve));
};
const setup = () => {
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const island = db.settings.islands[0].id;
    s = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    taskCatalog(s);
    s.pool.set(island, {
        async send(r: Run) {
            sent.push(r);
        },
        async stop() {},
        close() {},
    });
    return island;
};
beforeEach(() => {
    dir = tempDir(path.resolve('.cache/test/r4-join-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    root = path.join(dir, 'project');
    fs.mkdirSync(root);
    now = Date.now() - 10000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    sent = [];
    const island = setup();
    t = s.tasks.task(
        s.tasks.command({
            op: 'create',
            island,
            project: s.project(root),
            title: 'Fixture',
            goal: 'Check parser',
            permission: 'ask',
        }) as string,
    );
    t.reportToCoordinator = false;
    t.autoDispatch = false;
    t.maxParallel = 3;
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const launch = (x: Assignment) => s.active.get(s.tasks.launch(t, x, 'dispatch'))!;
const command = () => ({
    op: 'issue' as const,
    task: t.id,
    revision: t.planRevision ?? 0,
    evidence: 'fixture: assertion 2',
});
const issue = () => t.issues![0];
const ticket = () => ({ ...command(), id: issue().id, sequence: issue().history.length });
const receipt = (action: 'accept' | 'reject') =>
    s.taskCommand({ ...ticket(), action, owner: b.id, attempt: current(b)!.id });
const fix = (version: string, reviewer = 'human') =>
    s.taskCommand({
        ...ticket(),
        action: 'fix',
        version,
        reviewer,
        owner: b.id,
        attempt: current(b)!.id,
        turn: current(b)!.turns.at(-1)!,
    });
const review = (version: string, action: 'pass' | 'fail' = 'pass', reviewer = 'human'): IssueCommand => ({
    ...ticket(),
    action,
    version,
    reviewer,
    evidence: 'fixture: reran parser case ' + version,
    sameConditions: true,
});
const rerun = () =>
    s.taskCommand({
        ...review('v2', 'pass', c.id),
        attempt: current(c)!.id,
        turn: current(c)!.turns.at(-1),
    } as IssueCommand);
const restart = () => {
    const id = t.id;
    s.db.save();
    s.close();
    setup();
    t = s.tasks.task(id);
    [a, b, c] = t.assignments;
};

test('blocked plan → candidate conflict → handoff → new fix → restart → one independent closure', async () => {
    const island = s.db.settings.islands[0].id;
    const row = (key: string, file: string) => ({
        ...fresh(island, key),
        title: key,
        brief: 'Check parser',
        writeScope: [file],
        gate: 'auto' as const,
    });
    const file = path.join(root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'broken');
    fs.writeFileSync(path.join(root, mine), 'fixture');
    const panel = s.authority.attachPanel();
    const declare = (state: 'forbidden' | 'available') =>
        panel.command(frame, {
            task: t.id,
            action: 'environment',
            confirmed: true,
            capability: 'isolatedData',
            state,
            revision: t.planRevision ?? 0,
        });
    t.draft = {
        assignments: [
            { ...row('A', mine), deliverables: [mine] },
            { ...row('B', target), gate: 'review' as const },
            row('C', 'checks/'),
        ].map(x => ({ ...x, requires: ['isolatedData'] })),
    };
    const approve = () => s.tasks.command({ op: 'approve', task: t.id });
    await declare('forbidden');
    expect(approve).toThrow(/isolatedData/);
    expect(sent).toHaveLength(0);
    await declare('available');
    approve();
    [a, b, c] = t.assignments;
    const run = launch(a),
        peer = launch(b);
    const ids = { task: t.id, revision: t.planRevision!, assignment: a.id };
    const attempt = current(a)!;
    s.taskCommand({
        op: 'scope',
        ...ids,
        action: 'registerCandidate',
        root: base,
        attempt: attempt.id,
        turn: run.localTurn!,
    });
    const submit = () =>
        s.tasks.scope.request(s.thread(attempt.thread), {
            ...ids,
            attempt: attempt.id,
            reason: 'Parser fails',
            minutes: 15,
            paths: [target],
            requestId: 'parser',
        });
    const { request } = submit();
    expect(submit()).toMatchObject({
        request,
        approved: false,
        state: 'pending',
        conflictCount: 1,
        reasonCode: 'writer_busy',
    });
    expect(() => s.taskCommand({ op: 'scope', ...ids, action: 'approve', request })).toThrow();
    peer.n.end('completed');
    await flush();
    expect(submit()).toMatchObject({
        request,
        state: 'pending',
        conflictCount: 0,
        approved: false,
        reasonCode: 'awaiting_decision',
    });
    s.taskCommand({ op: 'scope', ...ids, action: 'forward', request, owner: b.id });
    expect(submit()).toMatchObject({ request, state: 'forwarded', approved: false });
    expect(a.writeScope).toEqual([mine]);
    expect(t.issues).toHaveLength(1);
    expect(issue()).toMatchObject({ request, state: 'waiting', owner: b.id });
    s.active.get(t.coordinator!.thread!)?.n.end('completed');
    await flush();
    fs.writeFileSync(path.join(root, mine), 'Counterexample');
    now += 12000;
    run.n.end('completed');
    await flush();
    expect(done(a)).toBe(true);
    expect(b.attempts).toHaveLength(1);
    expect(fs.readFileSync(file, 'utf8')).toBe('broken');

    receipt('accept');
    fix('v1', c.id);
    const old = review('v1', 'pass', c.id);
    s.tasks.command({ op: 'action', task: t.id, assignment: b.id, action: 'revise', message: 'Fix parser' });
    const worker = s.active.get(current(b)!.thread)!;
    fs.writeFileSync(file, 'fixed');
    worker.n.end('completed');
    await flush();
    fix('v2', c.id);
    expect(() => s.taskCommand(old)).toThrow();
    expect(() => s.taskCommand(review('v1', 'pass', c.id))).toThrow();
    expect(allDone(t)).toBe(false);
    s.taskCommand({ ...ticket(), action: 'withdraw' });
    expect(issue().state).toBe('pending');
    const reopen = { ...ticket(), action: 'reopen' as const, owner: b.id };
    s.taskCommand(reopen);
    expect(() => s.taskCommand(reopen)).toThrow();
    receipt('accept');
    fix('v2', c.id);
    expect(() => s.taskCommand(old)).toThrow();
    const counts = sent.length;
    restart();
    expect(sent).toHaveLength(counts);
    expect(issue()).toMatchObject({ state: 'verify', fix: { version: 'v2' } });
    expect(() => launch(c)).toThrow(/isolatedData/);
    await s.authority.attachPanel().command(frame, {
        task: t.id,
        action: 'environment',
        confirmed: true,
        capability: 'isolatedData',
        state: 'available',
        revision: t.planRevision!,
    });
    now += 1000;
    const check = launch(c);
    expect(fs.readFileSync(file, 'utf8')).toBe('fixed');
    check.n.end('completed');
    await flush();
    expect(done(c)).toBe(true);
    rerun();
    s.tasks.command({ op: 'action', task: t.id, assignment: b.id, action: 'pass' });
    expect(() => rerun()).toThrow();
    expect(issue().history.filter(e => e.action === 'pass')).toHaveLength(1);
    expect(issue().history.at(-1)).toMatchObject({ actor: c.id, version: 'v2', attempt: current(c)!.id });
    expect(allDone(t)).toBe(true);
    restart();
    expect(issue().state).toBe('closed');
    expect(t.assignments.map(x => x.attempts.length)).toEqual([1, 2, 1]);
});
