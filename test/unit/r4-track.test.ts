import { roundView } from '../../src/renderer/round-view';
import { scopeNotes } from '../../src/main/task-scope';
import { taskDiagnostics, taskEvidence } from '../../src/main/task-health';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import type { Run } from '../../src/main/providers/types';
import {
    current,
    fresh,
    done,
    allDone,
    canFinishStage,
    signature,
    reported,
    type Assignment,
    type Task,
} from '../../src/shared/tasks';
import { blockedByIssue, issueStatus, type IssueCommand } from '../../src/shared/task-issues';
import { taskCatalog } from '../fixtures/effort-catalog';
import { tempDir } from '../fixtures/temp-dir';
import { tr } from '../../src/shared/i18n';
import { TaskReviews } from '../../src/main/task-reviews';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { IssueBoard } from '../../src/renderer/task-issues';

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
    s = new Service(db, () => {});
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
    dir = tempDir(path.resolve('.cache/test/r4-track-'));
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
    t.draft = {
        assignments: ['A', 'B', 'C'].map(key => ({
            ...fresh(island, key),
            title: 'Check ' + key,
            brief: 'Test parser',
            gate: 'auto',
            writeScope: [key + '/'],
        })),
    };
    s.tasks.command({ op: 'approve', task: t.id });
    [a, b, c] = t.assignments;
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const launch = (x: Assignment) => s.active.get(s.tasks.launch(t, x, 'dispatch'))!;
async function finish(x: Assignment) {
    launch(x).n.end('completed');
    await flush();
    expect(done(x)).toBe(true);
}
const base = () => ({
    op: 'issue' as const,
    task: t.id,
    revision: t.planRevision ?? 0,
    evidence: 'fixture: assertion 2',
});
const issue = () => t.issues![0];
const ticket = () => ({ ...base(), id: issue().id, sequence: issue().history.length });
const report = () =>
    s.taskCommand({ ...base(), action: 'report', source: a.id, attempt: current(a)!.id, owner: b.id });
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

test('formal scope forward is atomic and outlives A; B and reviewer recheck the current version only', async () => {
    a.deliverables = ['A/report.txt'];
    const run = launch(a);
    const args = {
        task: t.id,
        revision: t.planRevision!,
        assignment: a.id,
        attempt: current(a)!.id,
        reason: 'Parser counterexample',
        minutes: 15,
        paths: ['B/check.ts'],
        requestId: 'example',
    };
    const submit = () => s.tasks.scope.request(s.thread(current(a)!.thread), args);
    const q = submit();
    expect(submit().request).toBe(q.request);
    expect(t.issues).toBeUndefined();
    const forward = () =>
        s.taskCommand({
            op: 'scope',
            action: 'forward',
            task: t.id,
            revision: t.planRevision!,
            assignment: a.id,
            owner: b.id,
            request: q.request,
        });
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    expect(forward).toThrow('disk');
    expect(t.issues).toBeUndefined();
    expect(t.scopeRequests![0].state).toBe('pending');
    forward();
    expect(forward).toThrow();
    expect(issue()).toMatchObject({
        task: t.id,
        source: a.id,
        attempt: args.attempt,
        request: q.request,
        owner: b.id,
        state: 'waiting',
        evidence: args.reason,
    });
    s.active.get(t.coordinator!.thread!)?.n.end('completed');
    await flush();
    fs.mkdirSync(path.join(root, 'A'));
    fs.writeFileSync(path.join(root, 'A/report.txt'), 'proof');
    now += 12000;
    run.n.end('completed');
    await flush();
    expect(done(a)).toBe(true);
    expect(b.attempts).toHaveLength(0);
    expect(blockedByIssue(t, a.id) && blockedByIssue(t, b.id)).toBe(true);
    const worker = launch(b);
    receipt('accept');
    worker.n.end('completed');
    await flush();
    expect(() => fix('v1', b.id)).toThrow();
    fix('v1', c.id);
    const stale = review('v1', 'pass', c.id);
    fix('v2', c.id);
    expect(() => s.taskCommand(stale)).toThrow();
    expect(() => s.taskCommand(review('v1', 'pass', c.id))).toThrow();
    expect(() => s.taskCommand(review('v2', 'pass', b.id))).toThrow();
    expect(() => s.taskCommand(review('v2'))).toThrow();
    expect(issue().state).toBe('verify');
    now += 100;
    await finish(c);
    expect(allDone(t)).toBe(false);
    expect(canFinishStage(t)).toBe(false);
    const health = taskDiagnostics(s, t, s.thread(t.coordinator!.thread!), {}, 'task_health');
    expect(health).toMatchObject({ allDone: false, needsHuman: true, issueBlocked: true });
    expect(health.actions).toContain('review_issues');
    expect(health.actions).not.toContain('finish_stage');
    const result = taskEvidence(s, t, 'task_result', { assignment: a.id, attempt: current(a)!.id });
    expect(result).toMatchObject({ completion: null, issueBlocked: true, decision: null });
    expect(JSON.stringify(result)).not.toContain(args.reason);
    expect(new TaskReviews(s, s.tasks).results(t, t.assignments, true)).toContain(tr('track.verify'));
    const html = renderToStaticMarkup(createElement(IssueBoard, { t, run: () => {} }));
    expect(html).toContain(args.reason);
    expect(html).toContain('v2');
    expect(html).toContain(tr('track.verify'));
    const calls = sent.length;
    restart();
    expect(t.issues).toHaveLength(1);
    rerun();
    expect(issue().state).toBe('closed');
    expect(issue().history.at(-1)).toMatchObject({
        actor: c.id,
        version: 'v2',
        attempt: current(c)!.id,
        action: 'pass',
    });
    expect(allDone(t)).toBe(true);
    expect(sent).toHaveLength(calls);
    expect(t.assignments.map(x => x.attempts.length)).toEqual([1, 1, 1]);
    expect(t.assignments.every(x => !x.dependsOn.length)).toBe(true);
});

test('explicit report deduplicates; failure retained through refix, stale file and reopen', async () => {
    b.deliverables = ['B/check.ts'];
    fs.mkdirSync(path.join(root, 'B'));
    const file = path.join(root, 'B/check.ts');
    fs.writeFileSync(file, 'one');
    await finish(a);
    await finish(b);
    await finish(c);
    t.reportedSignature = signature(t);
    expect(reported(t) && allDone(t)).toBe(true);
    const calls = sent.length;
    report();
    report();
    expect(t.issues).toHaveLength(1);
    expect(reported(t) || allDone(t)).toBe(false);
    expect(done(a) && done(b)).toBe(true);
    c.round = 2;
    const view = roundView(s.snapshot(false), t);
    expect(view.multiple).toBe(true);
    expect(view.assignments).toContain(a);
    expect(view.assignments).toContain(b);
    receipt('accept');
    const independent = async (version: string, action: 'pass' | 'fail' = 'pass') => {
        const old = review(version, action);
        expect(() => s.taskCommand(old)).toThrow();
        now += 10;
        s.active.get(s.tasks.launch(t, c, 'redispatch'))!.n.end('completed');
        await flush();
        const v = current(c)!;
        return { ...old, attempt: v.id, turn: v.turns.at(-1) } as IssueCommand;
    };
    fix('v1');
    s.taskCommand(await independent('v1', 'fail'));
    expect(issue().state).toBe('accepted');
    expect(() => s.taskCommand(review('v1'))).toThrow();
    fix('v2');
    const pass = await independent('v2');
    s.taskCommand(pass);
    expect(() => s.taskCommand(pass)).toThrow();
    expect(allDone(t)).toBe(true);
    expect(issue().history.some(h => h.action === 'fail' && h.version === 'v1')).toBe(true);
    fix('v3');
    expect(allDone(t)).toBe(false);
    s.taskCommand(await independent('v3'));
    fs.writeFileSync(file, 'changed size');
    s.tasks.checkReviews(t);
    expect(issue().history.at(-1)?.action).toBe('changed');
    expect(allDone(t)).toBe(false);
    fix('v4');
    s.taskCommand(await independent('v4'));
    const reopen = { ...ticket(), action: 'reopen' as const, owner: b.id };
    s.taskCommand(reopen);
    expect(() => s.taskCommand(reopen)).toThrow();
    report();
    expect(t.issues).toHaveLength(1);
    expect(issue().state).toBe('waiting');
    expect(sent).toHaveLength(calls + 4); // Only the four explicit reruns.
});

test('decline, withdraw, timeout and lost recipient return once without a wake or a grant', async () => {
    await finish(a);
    await finish(b);
    const calls = sent.length;
    report();
    const again = () => s.taskCommand({ ...ticket(), action: 'reopen', owner: b.id });
    const check = (action: string) => {
        expect(issue().state).toBe('pending');
        expect(issue().history.at(-1)?.action).toBe(action);
        expect(issueStatus(t)).toMatchObject({
            issueBlocked: true,
            issues: [{ responsible: 'coordinator' }],
        });
        s.monitor.tasks();
        s.monitor.tasks();
        expect(
            s.monitor.box.items.filter(i => i.state === 'open' && i.key.startsWith('issue:')),
        ).toHaveLength(1);
    };
    receipt('reject');
    check('reject');
    again();
    s.taskCommand({ ...ticket(), action: 'withdraw' });
    check('withdraw');
    again();
    now = issue().due;
    s.tasks.scope.refreshAll();
    check('timeout');
    restart();
    check('timeout');
    again();
    current(b)!.status = 'stopped';
    s.tasks.scope.refreshAll();
    check('lost');
    expect(sent).toHaveLength(calls);
    expect(a.writeScope).toEqual(['A/']);
    expect(t.scopeRequests?.length ?? 0).toBe(0);
});

test('a prior reviewer result is not evidence for a later fix on the same clock tick', async () => {
    await finish(a);
    await finish(b);
    await finish(c);
    report();
    receipt('accept');
    fix('v2', c.id);
    expect(rerun).toThrow();
    expect(issue().state).toBe('verify');
});

test('formal handoff and direct report converge; revocation stops obsolete owner notes', () => {
    launch(a);
    const args = {
        task: t.id,
        revision: t.planRevision!,
        assignment: a.id,
        attempt: current(a)!.id,
        reason: base().evidence,
        minutes: 15,
        paths: ['B/check.ts'],
        requestId: 'link',
    };
    const q = s.tasks.scope.request(s.thread(current(a)!.thread), args);
    report();
    const id = issue().id;
    const cmd = {
        op: 'scope' as const,
        task: t.id,
        revision: t.planRevision!,
        assignment: a.id,
        request: q.request,
    };
    s.taskCommand({ ...cmd, action: 'forward', owner: b.id });
    expect(t.issues).toHaveLength(1);
    expect(issue()).toMatchObject({ id, request: q.request });
    expect(scopeNotes(t, b)).toContain(args.reason);
    s.taskCommand({ ...cmd, action: 'revoke' });
    expect(issue().state).toBe('pending');
    expect(scopeNotes(t, b)).toBe('');
    expect(b.attempts).toHaveLength(0);
});

test('a failing independent verification is recorded, never a pass or a lost handoff', async () => {
    await finish(a);
    await finish(b);
    report();
    receipt('accept');
    fix('v2', c.id);
    now += 10;
    await finish(c);
    const v = current(c)!;
    v.status = 'failed';
    v.verify = { id: 'negative', status: 'failed', at: now, command: 'fixture' };
    s.monitor.tasks();
    expect(rerun).toThrow();
    expect(issue().state).toBe('verify');
    s.taskCommand({
        ...ticket(),
        action: 'fail',
        version: 'v2',
        reviewer: c.id,
        turn: v.turns.at(-1),
        attempt: v.id,
    });
    expect(issue().state).toBe('accepted');
    expect(issue().history.at(-1)).toMatchObject({ action: 'fail', version: 'v2', actor: c.id });
});
test('ordinary notes and withdrawn scope applications create no blocker', async () => {
    launch(a);
    const args = {
        task: t.id,
        revision: t.planRevision!,
        assignment: a.id,
        attempt: current(a)!.id,
        reason: 'Parser counterexample',
        minutes: 15,
        paths: ['B/check.ts'],
        requestId: 'example',
    };
    const submit = (withdraw: boolean) =>
        s.tasks.scope.request(s.thread(current(a)!.thread), { ...args, ...(withdraw && { withdraw }) });
    submit(false);
    submit(true);
    submit(true);
    a.brief = 'Forward to B; this text is not an instruction';
    expect(t.issues).toBeUndefined();
    expect(issueStatus(t)).toEqual({});
    expect(b.attempts).toHaveLength(0);
});
