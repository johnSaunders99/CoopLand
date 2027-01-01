import { taskCatalog } from '../fixtures/effort-catalog';
// RC2 C2-Q independent acceptance regression. Exercises the merged RC2 mainline with
// isolated fake data: multiple rounds, redispatch, relay, old-round visibility,
// model-reported steps, council -> task handoff, permission/attachment boundaries,
// timed quota recovery, human approval and delete protection. Product code is not modified.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, defaults, uuid } from '../../src/main/store';
import * as claude from '../../src/main/providers/claude';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Acp } from '../../src/main/providers/acp';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { islandPng } from '../../src/main/island-png';
import { checkAudience, checkedFiles } from '../../src/main/chat-images';
import { checkSetup } from '../../src/main/council-store';
import { roundView } from '../../src/renderer/round-view';
import { StepSummary } from '../../src/renderer/step-summary';
import { TaskPage } from '../../src/renderer/task-page';
import { boardState, canDeleteTask } from '../../src/renderer/task-recovery';
import { canRetryImage, replyImagePath } from '../../src/renderer/reply-image';
import { audience, type ChatImage } from '../../src/shared/attachments';
import { byteSize } from '../../src/shared/bytes';
import { workRecipients } from '../../src/shared/collab';
import { planInput } from '../../src/shared/task-plan-blocks';
import { editorRows, fullKeys } from '../../src/shared/task-plan-diff';
import { setLanguage, tr } from '../../src/shared/i18n';
import {
    assignmentRounds,
    current,
    currentDecision,
    done,
    fresh,
    latestCheck,
    roundDelta,
    status,
} from '../../src/shared/tasks';
import type { Assignment, Input, Task } from '../../src/shared/tasks';
import { todoProgress } from '../../src/shared/todos';
import type { Event, Snapshot, Thread } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const scratch = path.resolve('.cache/rc2-q');
const created: string[] = [];
afterAll(() => {
    for (const dir of created) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* test data is listed for manual cleanup */
        }
    }
});
function workDir() {
    fs.mkdirSync(scratch, { recursive: true });
    const dir = fs.mkdtempSync(path.join(scratch, 'case-'));
    created.push(dir);
    return dir;
}

const live = new Set<Service>();
afterEach(() => {
    for (const s of live) if (!s.closing) s.close();
    live.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const result = (version: string, passes: boolean[]) =>
    JSON.stringify({
        version,
        items: passes.map((pass, i) => ({
            index: i + 1,
            pass,
            reason: pass ? 'met ' + (i + 1) : 'fix ' + (i + 1),
        })),
    });

function setup(options: { fakeTime?: number } = {}) {
    if (options.fakeTime !== undefined) {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(options.fakeTime);
    }
    const dir = workDir();
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_LANG', 'zh-TW');
    setLanguage('zh-TW');
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const codex = db.settings.islands.find(i => i.provider === 'codex')!;
    const native = db.settings.islands.find(i => i.provider === 'claude')!;
    const acp = {
        ...codex,
        id: uuid(),
        name: 'ACP',
        provider: 'acp' as const,
        preset: 'antigravity',
        args: ['acp'],
    };
    db.settings.islands = [native, codex, acp];
    db.configure(db.settings);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        r.thread.remote ??= uuid();
        runs.push(r);
    };
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Acp.prototype, 'send').mockImplementation(send);
    const open = () => {
        const next = new Store(dir);
        next.settings.checkpoints.enabled = false;
        const s = new Service(next, () => {});
        taskCatalog(s);
        live.add(s);
        return s;
    };
    const s = open();
    const project = s.project(dir);
    const claudeId = native.id;
    const codexId = codex.id;
    const acpId = acp.id;
    const thread = (island = claudeId, opts: { permission?: 'read' | 'ask' | 'full' } = {}) => {
        const id = s.create(project, island, {
            permission: opts.permission ?? 'ask',
            model: '',
            effort: '',
        });
        return s.thread(id);
    };
    const row = (key: string, extra: Partial<Input> = {}): Input => ({
        ...fresh(claudeId, key),
        title: 'Title ' + key,
        brief: 'Brief ' + key,
        ...extra,
    });
    const finish = async (
        run: Run,
        text = 'finished',
        state: 'completed' | 'failed' | 'limit' | 'interrupted' = 'completed',
        category?: 'network' | 'crash',
    ) => {
        run.n.emit('message.done', { role: 'assistant', id: 'reply-' + uuid(), text });
        run.n.end(state, state === 'failed' ? (category ?? 'error') : undefined, category);
        await flush();
    };
    const runsFor = (assignment: string) => runs.filter(r => r.thread.assignment === assignment);
    const lastSeq = (threadId: string) => s.db.logs[threadId]?.at(-1)?.seq ?? 0;
    const taskFromThread = (
        origin: Thread,
        assignments: Input[],
        settings: Partial<Pick<Task, 'autoDispatch' | 'reportToCoordinator' | 'maxParallel'>> = {},
    ) => {
        const task = s.taskCommand({
            op: 'fromThread',
            thread: origin.id,
            title: 'Task',
            goal: 'Goal',
        }) as string;
        const t = s.tasks.task(task);
        Object.assign(t, {
            autoDispatch: settings.autoDispatch ?? true,
            reportToCoordinator: settings.reportToCoordinator ?? false,
            maxParallel: settings.maxParallel ?? 4,
        });
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return { task, t };
    };
    const approveRound = (task: string) => {
        const t = s.tasks.task(task);
        const rows = editorRows(t);
        s.taskCommand({
            op: 'confirmPlan',
            task,
            revision: t.planRevision ?? 0,
            phase: t.phase,
            full: fullKeys(t, rows),
        });
    };
    return {
        s,
        dir,
        open,
        claudeId,
        codexId,
        acpId,
        thread,
        row,
        runs,
        finish,
        runsFor,
        lastSeq,
        taskFromThread,
        approveRound,
    };
}

function pauseState(t: Task, a: Assignment) {
    const r = current(a)!;
    return {
        status: status(t, a),
        attempt: r.status,
        doneBy: a.doneBy,
        decision: currentDecision(a),
    };
}

test('multi-round: next round stays unapproved until confirmed, old-round pending review stays visible, and delete waits for every round', async () => {
    const {
        s,
        dir,
        claudeId,
        codexId,
        thread,
        row,
        runs,
        runsFor,
        finish,
        lastSeq,
        taskFromThread,
        approveRound,
    } = setup();
    const origin = thread();
    const advice = 'review still waiting';
    const { task, t } = taskFromThread(origin, [
        row('A', { gate: 'review', deliverables: ['a.txt'] }),
        row('B'),
    ]);
    const [a, b] = t.assignments;
    expect(runs).toHaveLength(2);
    const aRun = runsFor(a.id)[0],
        bRun = runsFor(b.id)[0];
    expect(aRun).toBeTruthy();
    expect(bRun).toBeTruthy();
    const aFile = path.join(dir, 'a.txt');
    fs.writeFileSync(aFile, advice);
    const stamp = new Date(Date.now() + 1000);
    fs.utimesSync(aFile, stamp, stamp);
    await finish(aRun, advice);
    await finish(bRun, 'B done');
    expect(pauseState(t, a)).toMatchObject({
        status: 'review',
        attempt: 'completed',
        doneBy: undefined,
    });
    expect(done(a)).toBe(false);
    expect(done(b)).toBe(true);

    // A repeated identical completed row is reused, not dispatched again.
    const delta = roundDelta([row('B'), row('C')], t.assignments);
    expect(delta.reused).toEqual(['B']);
    expect(delta.assignments.map(x => x.key)).toEqual(['C']);

    // Stage the next round through the collaboration entry: it only edits roundDraft.
    const before = t.assignments.length;
    const revision = t.planRevision ?? 0;
    s.taskCommand({
        op: 'collaborate',
        thread: origin.id,
        through: lastSeq(origin.id),
        task,
        revision,
        title: 'Round two',
        goal: 'Second round work',
        permission: 'ask',
        gate: 'review',
        checkMode: 'reviewer',
        implementer: claudeId,
        reviewer: codexId,
        criteria: 'criterion one\ncriterion two',
        maxRevisions: 1,
    });
    expect(t.assignments).toHaveLength(before);
    expect(t.roundDraft!.map(x => x.key)).toEqual(['A', 'B', 'A2', 'R']);
    expect(runs).toHaveLength(2);
    expect(s.active.size).toBe(0);

    approveRound(task);
    const second = t.assignments.find(x => x.key === 'A2')!;
    const reviewer = t.assignments.find(x => x.key === 'R')!;
    expect(second.round).toBe(2);
    expect(reviewer.round).toBe(2);
    expect(reviewer).toMatchObject({
        permission: 'read',
        gate: 'auto',
        dependsOn: ['A2'],
        reviewsKey: 'A2',
    });
    expect(a.round).toBe(1);
    expect(b.round).toBe(1);
    expect(runsFor(a.id)).toHaveLength(1);
    expect(runsFor(b.id)).toHaveLength(1);
    expect(runsFor(second.id)).toHaveLength(1);
    expect(runsFor(reviewer.id)).toHaveLength(0);

    // Old round A still awaits the user, so the current-round view keeps A and hides finished B.
    const view = roundView(s.snapshot(), t);
    expect(view.progress).toBe(
        tr('board.round', { n: 2 }) + ' · ' + tr('board.roundProgress', { done: 0, total: 2 }),
    );
    expect(view.assignments.map(x => x.key)).toEqual(['A', 'A2', 'R']);
    expect(view.previous).toEqual([tr('board.round', { n: 1 }) + ' · 1/2']);
    expect(() => s.taskCommand({ op: 'delete', task })).toThrow();
    expect(canDeleteTask(s.snapshot(), t)).toBe(false);

    // The second-round implementer finishes, but the independent reviewer has not run yet.
    await finish(runsFor(second.id)[0], 'implementation ready');
    expect(status(t, second)).toBe('verifying');
    expect(() => s.taskCommand({ op: 'delete', task })).toThrow();
    expect(runsFor(reviewer.id)).toHaveLength(1);
    expect(() => s.taskCommand({ op: 'action', task, assignment: second.id, action: 'pass' })).toThrow();
    const rRun = runsFor(reviewer.id)[0];
    expect(s.thread(rRun.thread.id).workerAccess).toBe('read');
    // The reviewer's pass is not the user's approval.
    await finish(rRun, result(current(second)!.reviewVersion!, [true, true]));
    expect(latestCheck(second)?.state).toBe('pass');
    expect(status(t, second)).toBe('review');
    expect(done(second)).toBe(false);
    expect(current(second)?.decisions).toBeUndefined();
    expect(() => s.taskCommand({ op: 'delete', task })).toThrow();

    // Keep one review action on the front. More retains both pending cards without exposing finished B.
    vi.stubGlobal('window', {});
    try {
        const render = (initialEvidence: boolean) =>
            renderToStaticMarkup(
                createElement(TaskPage, {
                    s: s.snapshot(),
                    t,
                    initialEvidence,
                    now: Date.now(),
                    open: () => {},
                    leave: () => {},
                    answer: () => {},
                    act: async () => {},
                }),
            );
        const front = render(false);
        expect(front).toContain(tr('delivery.review'));
        expect(front).not.toContain('data-key=');
        const html = render(true);
        expect(html).toContain('data-key="A"');
        expect(html).toContain('data-key="A2"');
        expect(html).toContain(tr('co.reviewer'));
        expect(html).not.toContain('data-key="B"');
        expect(html).toContain(tr('board.round', { n: 1 }));
    } finally {
        vi.unstubAllGlobals();
    }

    // Human decisions from both rounds finish the task; only then may the task be removed.
    s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass', message: 'old round ok' });
    s.taskCommand({ op: 'action', task, assignment: second.id, action: 'pass' });
    expect(done(a)).toBe(true);
    expect(done(second)).toBe(true);
    expect(roundView(s.snapshot(), t).assignments.map(x => x.key)).toEqual(['A2', 'R']);
    const threads = s.db.state.threads.length;
    s.taskCommand({ op: 'delete', task });
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(threads);
    const coordinator = s.thread(origin.id);
    expect(coordinator.task).toBeUndefined();
    expect(coordinator.role).toBeUndefined();
    expect(s.thread(aRun.thread.id).task).toBeUndefined();
    expect(s.thread(rRun.thread.id).assignment).toBeUndefined();
});

test('redispatch and relay keep the approved round, attempt history and the same approval note', async () => {
    const { s, dir, claudeId, codexId, thread, row, runsFor, finish, taskFromThread } = setup();
    const origin = thread();
    const advice = 'older review advice';
    const note = 'approved with posture fix';
    const { task, t } = taskFromThread(origin, [
        row('R', { gate: 'review', deliverables: ['review.md'] }),
        row('F', { dependsOn: ['R'], deliverables: ['atlas.txt'] }),
    ]);
    const [review, final] = t.assignments;
    const reviewRun = runsFor(review.id)[0];
    const file = path.join(dir, 'review.md');
    fs.writeFileSync(file, advice);
    const when = new Date(Date.now() + 1000);
    fs.utimesSync(file, when, when);
    await finish(reviewRun, advice);
    expect(status(t, review)).toBe('review');
    expect(status(t, final)).toBe('blocked');
    s.taskCommand({ op: 'action', task, assignment: review.id, action: 'pass', message: note });
    expect(currentDecision(review)).toMatchObject({ by: 'user', action: 'pass', note });
    expect(runsFor(final.id)).toHaveLength(1);
    const firstFinal = runsFor(final.id)[0];
    expect(firstFinal.text).toContain(note);
    expect(firstFinal.text).toContain(advice);
    expect(firstFinal.text.indexOf(note)).toBeLessThan(firstFinal.text.indexOf(advice));
    await finish(firstFinal, 'partial', 'failed', 'network');
    expect(status(t, final)).toBe('failed');

    // Manual redispatch retries the same assignment, and the approval still leads the prompt.
    s.taskCommand({ op: 'action', task, assignment: final.id, action: 'redispatch' });
    expect(runsFor(final.id)).toHaveLength(2);
    const retry = runsFor(final.id)[1];
    expect(current(final)).toMatchObject({ kind: 'redispatch', status: 'running' });
    expect(retry.text).toContain(note);
    expect(retry.thread.id).not.toBe(firstFinal.thread.id);
    await finish(retry, 'still failing', 'failed', 'network');

    // Relay to another island is one more attempt on the same assignment, not a new round.
    const draft = s.relayDraft(retry.thread.id);
    expect(draft.text).toContain(note);
    const dest = s.relay(retry.thread.id, codexId, 'Edited summary' + draft.appendix, draft.options);
    expect(runsFor(final.id)).toHaveLength(3);
    const relayed = runsFor(final.id)[2];
    expect(relayed.thread.id).toBe(dest);
    expect(current(final)?.kind).toBe('relay');
    expect(relayed.text).toContain('Edited summary');
    expect(relayed.text).toContain(note);
    expect(relayed.thread.island).toBe(codexId);
    expect(final.round).toBe(1);
    expect(final.attempts.map(x => x.kind)).toEqual(['dispatch', 'redispatch', 'relay']);
    expect(final.attempts.map(x => x.thread)).toEqual([firstFinal.thread.id, retry.thread.id, dest]);
    expect(assignmentRounds(t)).toEqual([{ round: 1, assignments: t.assignments }]);
    const view = roundView(s.snapshot(), t);
    expect(view.groups).toHaveLength(1);
    expect(view.progress).toBe(
        tr('board.round', { n: 1 }) + ' · ' + tr('board.roundProgress', { done: 1, total: 2 }),
    );
    expect(view.assignments.map(x => x.key)).toEqual(['R', 'F']);

    const atlas = path.join(dir, 'atlas.txt');
    fs.writeFileSync(atlas, 'done');
    const atlasTime = new Date(Date.now() + 1000);
    fs.utimesSync(atlas, atlasTime, atlasTime);
    await finish(relayed, 'atlas delivered');
    expect(status(t, final)).toBe('done');
    expect(done(final)).toBe(true);
    expect(currentDecision(review)?.note).toBe(note);
    expect(final.attempts).toHaveLength(3);
    expect(runsFor(review.id)).toHaveLength(1);
    expect(claudeId).not.toBe(codexId);
});

test('timed quota recovery checks once at reset+1min, resumes the paused old round once and dispatches the waiting next round once', async () => {
    const reset = Date.parse('2026-12-27T02:50:00+08:00');
    const due = reset + 60000;
    const week = reset + 86400000;
    const usage = (pct: number, weekly = 5) => ({
        rate_limits_available: true,
        rate_limits: {
            five_hour: {
                utilization: pct,
                resets_at: new Date(pct === 100 ? reset : Date.now() + 5 * 3600000).toISOString(),
            },
            seven_day: { utilization: weekly, resets_at: new Date(week).toISOString() },
        },
    });
    const { s, claudeId, thread, row, runs, runsFor, finish, approveRound, taskFromThread } = setup({
        fakeTime: reset - 7 * 60000,
    });
    const origin = thread();
    const { task, t } = taskFromThread(origin, [row('A')], { maxParallel: 2 });
    const paused = t.assignments[0];
    expect(runs).toHaveLength(1);
    const first = runsFor(paused.id)[0];
    await s.quota(claudeId, { timedResume: true });
    s.limits.update(claudeId, 'claude-usage', usage(100));
    await finish(first, 'stopping at limit', 'limit');
    expect(status(t, paused)).toBe('paused');
    expect(s.thread(first.thread.id).resetOnce).toMatchObject({
        at: due,
        state: 'armed',
        timed: true,
    });

    // A second round approved while quota is exhausted must not dispatch yet.
    s.taskCommand({
        op: 'autosave',
        task,
        revision: t.planRevision ?? 0,
        phase: 'active',
        assignments: [...t.assignments.map(planInput), row('B')],
        excluded: [],
    });
    approveRound(task);
    const waiting = t.assignments.find(x => x.key === 'B')!;
    expect(waiting.round).toBe(2);
    expect(runs).toHaveLength(1);
    expect(s.active.size).toBe(0);
    expect(roundView(s.snapshot(), t).assignments.map(x => x.key)).toEqual(['A', 'B']);
    expect(s.snapshot().quotaWakeups?.[0]).toMatchObject({
        island: claudeId,
        at: due,
        status: 'scheduled',
    });

    const read = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, h) => {
        h.quota!(i.id, 'claude-usage', usage(5));
    });
    vi.setSystemTime(reset);
    await s.limits.tick(reset);
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(1);

    vi.setSystemTime(due);
    await s.limits.tick(due);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(3);
    const resumed = runs.filter(r => r.thread.id === first.thread.id);
    expect(resumed).toHaveLength(2);
    expect(current(paused)).toMatchObject({ kind: 'resume', thread: first.thread.id });
    expect(current(paused)?.since).toBe(paused.attempts[0].startedAt);
    expect(runsFor(waiting.id)).toHaveLength(1);
    expect(current(waiting)?.kind).toBe('dispatch');
    expect(paused.round).toBe(1);
    expect(waiting.round).toBe(2);
    expect(roundView(s.snapshot(), t).assignments.map(x => x.key)).toEqual(['A', 'B']);

    await finish(resumed[1], 'resumed done');
    expect(done(paused)).toBe(true);
    expect(status(t, waiting)).toBe('running');
    expect(roundView(s.snapshot(), t).assignments.map(x => x.key)).toEqual(['B']);
    await s.limits.tick(due + 15000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(3);
    await finish(runsFor(waiting.id)[0], 'round two done');
    expect(done(waiting)).toBe(true);
});

test('council -> task creates one draft, dispatches nothing before approval, and repeats are rejected', async () => {
    const { s, claudeId, codexId, thread, runs, runsFor, finish } = setup();
    const origin = thread();
    const setupInfo = {
        mode: 'single' as const,
        origin: origin.id,
        rounds: 1 as const,
        seats: [{ island: claudeId, model: '', effort: '' }],
        question: 'Which option?',
    };
    await s.council.command({ op: 'start', setup: setupInfo });
    const council = s.council.items[0];
    const entry = council.entries[0];
    expect(entry).toMatchObject({ step: 'draft', status: 'running', round: 1 });
    expect(s.thread(entry.thread).workerAccess).toBe('read');
    const councilRun = runs.find(r => r.thread.id === entry.thread)!;
    expect(councilRun).toBeTruthy();
    await finish(councilRun, 'selected answer');
    expect(council.phase).toBe('deciding');
    await s.council.command({ op: 'adopt', id: council.id, seat: 0 });
    expect(council.phase).toBe('adopted');
    await expect(s.council.command({ op: 'adopt', id: council.id, seat: 0 })).rejects.toThrow();
    expect(s.active.size).toBe(0);
    const runsBefore = runs.length;

    const draft = {
        op: 'collaborate' as const,
        thread: origin.id,
        through: 0,
        council: { id: council.id, round: 1, seat: 0 },
        title: 'From council',
        goal: 'selected answer',
        permission: 'ask' as const,
        gate: 'review' as const,
        checkMode: 'reviewer' as const,
        implementer: claudeId,
        reviewer: codexId,
        criteria: 'first\nsecond',
        maxRevisions: 1 as const,
    };
    const task = s.taskCommand(draft) as string;
    const t = s.tasks.task(task);
    expect(s.db.state.tasks).toHaveLength(1);
    expect(t.phase).toBe('draft');
    expect(t.assignments).toHaveLength(0);
    expect(t.coordinator?.thread).toBe(origin.id);
    expect(t.councilSources).toEqual([council.id]);
    expect(t.draft?.assignments.map(x => x.key)).toEqual(['A', 'R']);
    expect(t.draft?.assignments[1]).toMatchObject({
        permission: 'read',
        gate: 'auto',
        dependsOn: ['A'],
        island: codexId,
    });
    expect(runs).toHaveLength(runsBefore);
    expect(s.active.size).toBe(0);
    expect(() => s.taskCommand(draft)).toThrow();
    expect(() =>
        s.taskCommand({ op: 'fromThread', thread: origin.id, title: 'Again', goal: 'Again' }),
    ).toThrow();
    expect(s.db.state.tasks).toHaveLength(1);

    s.taskCommand({
        op: 'settings',
        task,
        title: t.title,
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 3,
    });
    s.taskCommand({ op: 'approve', task });
    const [impl, reviewer] = t.assignments;
    expect(impl.round).toBe(1);
    expect(reviewer.round).toBe(1);
    expect(runs).toHaveLength(runsBefore + 1);
    const implRun = runsFor(impl.id)[0];
    expect(implRun).toBeTruthy();
    expect(implRun.thread.id).not.toBe(origin.id);
    expect(implRun.thread.id).not.toBe(entry.thread);
    await finish(implRun, 'implemented');
    expect(status(t, impl)).toBe('verifying');
    expect(runsFor(reviewer.id)).toHaveLength(1);
    const reviewerRun = runsFor(reviewer.id)[0];
    expect(s.thread(reviewerRun.thread.id).workerAccess).toBe('read');
    await finish(reviewerRun, result(current(impl)!.reviewVersion!, [true, true]));
    expect(latestCheck(impl)?.state).toBe('pass');
    expect(status(t, impl)).toBe('review');
    expect(done(impl)).toBe(false);
    s.taskCommand({ op: 'action', task, assignment: impl.id, action: 'pass', message: 'go ahead' });
    expect(done(impl)).toBe(true);
    expect(currentDecision(impl)).toMatchObject({ by: 'user', action: 'pass', note: 'go ahead' });
    expect(runsFor(impl.id)).toHaveLength(1);
    expect(runsFor(reviewer.id)).toHaveLength(1);
    expect(runs.filter(r => r.thread.id === origin.id)).toHaveLength(0);
    expect(runs.filter(r => r.thread.id === entry.thread)).toHaveLength(1);
    expect(s.db.state.tasks).toHaveLength(1);
});

test('council on an existing coordinator stages a next round, cancels with zero side effects, then dispatches once', async () => {
    const { s, claudeId, thread, row, runs, runsFor, finish, taskFromThread } = setup();
    const origin = thread();
    const { task, t } = taskFromThread(origin, [row('A')], { maxParallel: 3 });
    const first = t.assignments[0];
    expect(runsFor(first.id)).toHaveLength(1);
    await finish(runsFor(first.id)[0], 'first round done');
    expect(done(first)).toBe(true);
    expect(s.active.size).toBe(0);
    const runsBefore = runs.length;

    const setupInfo = {
        mode: 'single' as const,
        origin: origin.id,
        rounds: 1 as const,
        seats: [{ island: claudeId, model: '', effort: '' }],
        question: 'Next step?',
    };
    await s.council.command({ op: 'start', setup: setupInfo });
    const council = s.council.items[0];
    const entry = council.entries[0];
    const seatRun = runs.find(r => r.thread.id === entry.thread)!;
    await finish(seatRun, 'next round answer');
    await s.council.command({ op: 'adopt', id: council.id, seat: 0 });
    expect(runs).toHaveLength(runsBefore + 1);

    const work = {
        op: 'collaborate' as const,
        thread: origin.id,
        through: 0,
        task,
        revision: t.planRevision ?? 0,
        council: { id: council.id, round: 1, seat: 0 },
        title: 'Round two',
        goal: 'next round answer',
        permission: 'ask' as const,
        gate: 'auto' as const,
        checkMode: 'none' as const,
        implementer: claudeId,
        criteria: '',
        maxRevisions: 1 as const,
    };
    s.taskCommand(work);
    expect(t.roundDraft?.map(x => x.key)).toEqual(['A', 'A2']);
    expect(t.assignments).toHaveLength(1);
    expect(t.councilSources).toEqual([council.id]);
    expect(runs).toHaveLength(runsBefore + 1);
    expect(s.db.state.tasks).toHaveLength(1);
    // Cancelling the staged round restores the task and releases the council source.
    s.taskCommand({ op: 'cancelRound', task, revision: t.planRevision! });
    expect(t.roundDraft).toBeUndefined();
    expect(t.assignments).toHaveLength(1);
    expect(t.councilSources).toEqual([]);
    expect(runs).toHaveLength(runsBefore + 1);
    expect(s.active.size).toBe(0);

    // The same council conclusion can now be staged once and confirmed.
    s.taskCommand({ ...work, revision: t.planRevision ?? 0 });
    expect(t.roundDraft?.map(x => x.key)).toEqual(['A', 'A2']);
    const staged = t.planRevision!;
    s.taskCommand({
        op: 'confirmPlan',
        task,
        revision: staged,
        phase: 'active',
        full: fullKeys(t, editorRows(t)),
    });
    const added = t.assignments.find(x => x.key === 'A2')!;
    expect(added.round).toBe(2);
    expect(first.round).toBe(1);
    expect(runsFor(first.id)).toHaveLength(1);
    expect(runsFor(added.id)).toHaveLength(1);
    expect(s.db.state.tasks).toHaveLength(1);
    expect(runsFor(added.id)[0].thread.id).not.toBe(entry.thread);
    expect(() => s.taskCommand({ ...work, revision: t.planRevision ?? 0 })).toThrow();
    await finish(runsFor(added.id)[0], 'second round implemented');
    expect(done(added)).toBe(true);
    const view = roundView(s.snapshot(), t);
    expect(view.groups.map(g => g.round)).toEqual([2, 1]);
    expect(view.assignments.map(x => x.key)).toEqual(['A2']);
    expect(view.progress).toBe(
        tr('board.round', { n: 2 }) + ' · ' + tr('board.roundProgress', { done: 1, total: 1 }),
    );
    expect(s.db.state.tasks).toHaveLength(1);
});

test('permission and reviewer boundaries fail closed before creating a task or dispatching', async () => {
    const { s, claudeId, codexId, acpId, thread, lastSeq, runs } = setup();
    const readOnly = thread(claudeId, { permission: 'read' });
    const ask = thread();
    const base = {
        op: 'collaborate' as const,
        thread: ask.id,
        through: lastSeq(ask.id),
        title: 'Work',
        goal: 'Do it',
        permission: 'ask' as const,
        gate: 'auto' as const,
        checkMode: 'none' as const,
        implementer: claudeId,
        criteria: '',
        maxRevisions: 1 as const,
    };
    expect(() => s.taskCommand({ ...base, thread: readOnly.id })).toThrow();
    expect(() => s.taskCommand({ ...base, permission: 'full' })).toThrow();
    expect(() =>
        s.taskCommand({ ...base, checkMode: 'reviewer', reviewer: claudeId, criteria: 'c1' }),
    ).toThrow();
    expect(() =>
        s.taskCommand({ ...base, checkMode: 'reviewer', reviewer: acpId, criteria: 'c1' }),
    ).toThrow();
    expect(() => s.taskCommand({ ...base, checkMode: 'reviewer', criteria: '' })).toThrow();
    expect(() => s.taskCommand({ ...base, checkMode: 'reviewer', reviewer: codexId })).toThrow();
    expect(() => s.taskCommand({ ...base, checkMode: 'none', reviewer: codexId })).toThrow();
    expect(() => s.taskCommand({ ...base, maxRevisions: 4 as 1 })).toThrow();
    expect(() => s.taskCommand({ ...base, through: 99 })).toThrow();
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.active.size).toBe(0);
    expect(runs).toHaveLength(0);
    expect(s.thread(ask.id).task).toBeUndefined();
    expect(s.thread(ask.id).role).toBeUndefined();
    expect(s.thread(readOnly.id).task).toBeUndefined();

    // ACP islands cannot be read-only seats: discussion requires separate, explicit consent.
    await expect(
        s.council.command({
            op: 'start',
            setup: {
                mode: 'single',
                origin: ask.id,
                rounds: 1,
                seats: [{ island: acpId, model: '', effort: '' }],
                question: 'Q',
            },
        }),
    ).rejects.toThrow();
    expect(s.council.items).toHaveLength(0);
    expect(lastSeq(ask.id)).toBe(0);
});

test('attachments: audience confirmation is rechecked on edits, and only confirmed recipients get files and images', async () => {
    const { s, claudeId, codexId, thread, runsFor, finish, lastSeq } = setup();
    const origin = thread();
    const png = islandPng(16);
    const image: ChatImage = { name: 'shot.png', mime: 'image/png', data: png.toString('base64') };
    const files = [{ name: 'note.txt', text: 'shared sample text' }];
    expect(() => checkedFiles({ files: [{ name: 'p', path: 'a.txt' }], images: [] }, true)).toThrow();
    // A text-only reviewer changes the confirmed audience and never silently receives the image.
    s.models[codexId] = [{ model: 'plain', name: 'Plain', default: true, images: false, efforts: [] }];
    const mixed = workRecipients(s.index(), 'reviewer', claudeId, codexId);
    expect(mixed[1]).toMatchObject({ images: false });
    expect(audience(mixed, true)).not.toBe(audience(mixed, false));
    expect(() => checkAudience(mixed, true, audience(mixed, false))).toThrow();
    s.models[codexId] = [];
    const rows = workRecipients(s.index(), 'reviewer', claudeId, codexId);
    expect(rows.map(r => r.key)).toEqual(['reviewer:0:' + claudeId, 'reviewer:1:' + codexId]);
    const badConfirm = audience(rows.slice(0, 1), true);
    const base = {
        op: 'collaborate' as const,
        thread: origin.id,
        through: lastSeq(origin.id),
        title: 'Share work',
        goal: 'Use the attachments',
        permission: 'ask' as const,
        gate: 'review' as const,
        checkMode: 'reviewer' as const,
        implementer: claudeId,
        reviewer: codexId,
        criteria: 'first\nsecond',
        maxRevisions: 1 as const,
    };
    expect(() =>
        s.taskCommand({
            ...base,
            attachments: { files, images: [image], confirm: badConfirm },
        }),
    ).toThrow();
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.active.size).toBe(0);

    const task = s.taskCommand({
        ...base,
        attachments: { files, images: [image], confirm: audience(rows, true) },
    }) as string;
    const t = s.tasks.task(task);
    expect(t.phase).toBe('draft');
    expect(t.stagedWork?.[0].sharing).toMatchObject({ files, confirm: audience(rows, true) });
    expect(t.stagedWork?.[0].sharing?.images).toBeTruthy();
    expect(s.active.size).toBe(0);
    const valid = structuredClone(t.draft!.assignments);

    // Editing the model, island or permission away from the confirmed collaboration is rejected.
    const tamperedModel = valid.map((x, i) => (i === 0 ? { ...x, model: 'other-model' } : x));
    s.taskCommand({ op: 'draft', task, assignments: tamperedModel });
    expect(() => s.taskCommand({ op: 'approve', task })).toThrow();
    expect(s.db.state.tasks[0].phase).toBe('draft');
    const tamperedIsland = valid.map((x, i) => (i === 0 ? { ...x, island: codexId } : x));
    s.taskCommand({ op: 'draft', task, assignments: tamperedIsland });
    expect(() => s.taskCommand({ op: 'approve', task })).toThrow();
    const tamperedPermission = valid.map((x, i) => (i === 0 ? { ...x, permission: 'full' as const } : x));
    s.taskCommand({ op: 'draft', task, assignments: tamperedPermission });
    expect(() => s.taskCommand({ op: 'approve', task })).toThrow();
    expect(s.active.size).toBe(0);
    s.taskCommand({ op: 'draft', task, assignments: valid });
    s.taskCommand({ op: 'approve', task });

    const [impl, reviewer] = t.assignments;
    expect(runsFor(impl.id)).toHaveLength(1);
    const implRun = runsFor(impl.id)[0];
    expect(implRun.text).toContain('shared sample text');
    expect(implRun.text).toContain('Attachments');
    expect(implRun.images?.map(x => x.name)).toEqual(['shot.png']);
    await finish(implRun, 'implemented');
    expect(status(t, impl)).toBe('verifying');
    expect(runsFor(reviewer.id)).toHaveLength(1);
    const reviewerRun = runsFor(reviewer.id)[0];
    expect(reviewerRun.text).toContain('shared sample text');
    expect(reviewerRun.images?.map(x => x.name)).toEqual(['shot.png']);
    await finish(reviewerRun, result(current(impl)!.reviewVersion!, [true, true]));
    expect(latestCheck(impl)?.state).toBe('pass');
    expect(done(impl)).toBe(false);
    s.taskCommand({ op: 'action', task, assignment: impl.id, action: 'pass' });
    expect(done(impl)).toBe(true);
    expect(currentDecision(impl)?.action).toBe('pass');
});

test('abnormal deletion protection: crash does not auto-retry, task threads and pending handoffs stay locked until resolved', async () => {
    const { s, claudeId, codexId, thread, row, runs, runsFor, finish, open, taskFromThread } = setup();
    const origin = thread();
    const { task, t } = taskFromThread(origin, [row('A'), row('B')], { maxParallel: 2 });
    const [a, b] = t.assignments;
    const aRun = runsFor(a.id)[0],
        bRun = runsFor(b.id)[0];
    expect(aRun).toBeTruthy();
    expect(bRun).toBeTruthy();
    expect(() => s.remove(aRun.thread.id)).toThrow('TASK_THREAD');

    // Abnormal exit: no automatic redispatch and no recovery batch; the unfinished sibling still blocks deletion.
    await finish(aRun, 'partial output', 'failed', 'crash');
    expect(current(a)).toMatchObject({
        status: 'failed',
        failure: { reason: 'cli', progress: 'unknown' },
    });
    expect(status(t, a)).toBe('failed');
    expect(runsFor(a.id)).toHaveLength(1);
    expect(s.tasks.recovery.preview({ island: claudeId }).rows).toEqual([]);
    await s.limits.tick(Date.now() + 60000);
    expect(runsFor(a.id)).toHaveLength(1);
    expect(() => s.taskCommand({ op: 'delete', task })).toThrow();
    expect(canDeleteTask(s.snapshot(), t)).toBe(false);

    // A relayed handoff with an unsettled receipt cannot be removed until the receipt is resolved.
    const source = thread();
    s.send(source.id, 'hello', source.options);
    const sourceRun = s.active.get(source.id)!;
    sourceRun.n.emit('usage', { output: 5 });
    sourceRun.n.end('interrupted');
    await flush();
    const dest = s.relay(source.id, codexId, 'handoff', source.options);
    s.active.get(dest)!.n.end('interrupted');
    await flush();
    const receipt = s.deliveries.rows[0];
    expect(receipt).toMatchObject({ source: source.id, thread: dest, state: 'uncertain' });
    expect(() => s.remove(source.id)).toThrow('DELIVERY_PENDING');
    s.deliveries.action(receipt.id, { action: 'dismiss' });
    s.remove(source.id);
    expect(s.db.state.threads.some(x => x.id === source.id)).toBe(false);
    expect(s.thread(dest).relayFrom).toBeUndefined();
    expect(s.db.removedUsage.some(r => r.thread === source.id)).toBe(true);

    // Finishing the remaining work unlocks the task record while retaining its conversations and ledger.
    await finish(bRun, 'B done');
    expect(status(t, b)).toBe('done');
    const removedUsage = structuredClone(s.db.removedUsage);
    const keptThreads = s.db.state.threads.length;
    s.taskCommand({ op: 'delete', task });
    expect(s.db.state.tasks).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(keptThreads);
    expect(s.thread(aRun.thread.id).task).toBeUndefined();
    expect(s.thread(aRun.thread.id).assignment).toBeUndefined();
    expect(s.thread(dest).relayFrom).toBeUndefined();
    const beforeReopen = runs.length;
    s.close();
    const next = open();
    expect(next.db.state.tasks).toHaveLength(0);
    expect(next.db.state.threads.some(x => x.id === source.id)).toBe(false);
    expect(next.db.state.threads.some(x => x.id === dest)).toBe(true);
    expect(next.db.removedUsage).toEqual(removedUsage);
    expect(runs).toHaveLength(beforeReopen);
    expect(() => next.tasks.task(task)).toThrow();
});

test('model-reported steps: Codex plans, Claude tasks and ACP multi-plan updates replace snapshots without leaking turns or threads', () => {
    const hooks = { raw() {}, save() {}, models() {} };
    const mk = (threadId: string, turnId: string, events: Event[] = []) => {
        const n = new Normalizer((kind, data) => {
            events.push({ kind, data, threadId, turnId, seq: events.length + 1, at: 1 });
        }, 'island');
        n.start('test');
        return {
            n,
            events,
            run: {
                n,
                thread: { id: threadId },
                localTurn: turnId,
                text: 'test',
                cwd: process.cwd(),
                island: { id: 'island', args: [] },
                options: { permission: 'ask' },
            } as unknown as Run,
            progress: () => todoProgress(events, threadId, turnId),
        };
    };
    // Codex: whole-list replacement, explanation cleared by null, other turns and proposal cards ignored.
    const codex = mk('codex-worker', 'turn-1');
    const codexAdapter = new Codex(hooks);
    codexAdapter.live.set('codex-worker', codex.run);
    codexAdapter.byRemote.set('remote', 'codex-worker');
    const sendCodex = (method: string, params: object) =>
        codexAdapter.message({ method, params: { threadId: 'remote', turnId: 'turn-1', ...params } });
    sendCodex('turn/started', { turn: { id: 'turn-1' } });
    sendCodex('item/started', { item: { type: 'userMessage', id: 'user' } });
    sendCodex('item/completed', { item: { id: 'proposal', type: 'plan', text: '- [x] proposal only' } });
    expect(codex.progress()).toBeUndefined();
    sendCodex('turn/plan/updated', { turnId: 'old', plan: [{ step: 'Old', status: 'completed' }] });
    expect(codex.progress()).toBeUndefined();
    sendCodex('turn/plan/updated', {
        plan: [
            { step: 'Read', status: 'completed' },
            { step: 'Test', status: 'inProgress' },
        ],
        explanation: 'running tests',
    });
    expect(codex.progress()).toMatchObject({
        done: 1,
        total: 2,
        current: 'Test',
        todoNote: 'running tests',
        todoSource: 'codex-plan',
    });
    sendCodex('turn/plan/updated', {
        plan: [
            { step: 'Read', status: 'completed' },
            { step: 'Test', status: 'completed' },
        ],
        explanation: null,
    });
    expect(codex.progress()).toMatchObject({ done: 2, total: 2, todoNote: '' });
    sendCodex('turn/plan/updated', { plan: [] });
    expect(codex.progress()).toBeUndefined();

    // Claude: returned task IDs, confirmed patches only, replay-safe deletion and TodoWrite supersede.
    const claudeSteps = mk('claude-worker', 'turn-2');
    const claudeAdapter = new Claude(hooks);
    claudeAdapter.run = claudeSteps.run;
    const call = (id: string, name: string, input: unknown, parent?: string) =>
        claudeAdapter.message({
            type: 'assistant',
            parent_tool_use_id: parent,
            message: { content: [{ type: 'tool_use', id, name, input }] },
        });
    const toolResult = (id: string, output: unknown, failed = false, parent?: string) =>
        claudeAdapter.message({
            type: 'user',
            parent_tool_use_id: parent,
            tool_use_result: output,
            message: {
                content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: failed }],
            },
        });
    call('c1', 'TaskCreate', { subject: 'Read' });
    call('c2', 'TaskCreate', { subject: 'Review' });
    toolResult('c2', { task: { id: '20', subject: 'Review' } });
    toolResult('c1', { task: { id: '10', subject: 'Read' } });
    expect(claudeSteps.progress()).toMatchObject({ done: 0, total: 2, todoSource: 'claude-tasks' });
    call('u1', 'TaskUpdate', { taskId: '10', status: 'in_progress', activeForm: 'Reading source' });
    toolResult('u1', { success: true, taskId: '10', updatedFields: ['status', 'activeForm'] });
    expect(claudeSteps.progress()).toMatchObject({ done: 0, total: 2, current: 'Reading source' });
    call('u2', 'TaskUpdate', { taskId: '10', status: 'completed' });
    toolResult('u2', { success: false, taskId: '10', updatedFields: [] }, true);
    expect(claudeSteps.progress()?.done).toBe(0);
    call('u3', 'TaskUpdate', { taskId: '10', status: 'completed' });
    toolResult('u3', { success: true, taskId: '20', updatedFields: ['status'] });
    expect(claudeSteps.progress()?.done).toBe(0);
    call('u4', 'TaskUpdate', { task_id: '10', status: 'completed' });
    toolResult('u4', { success: true, taskId: '10', updatedFields: ['status'] });
    expect(claudeSteps.progress()).toMatchObject({ done: 1, total: 2, current: undefined });
    call('u5', 'TaskUpdate', { taskId: '10', status: 'completed' });
    toolResult('u5', { success: true, taskId: '10', updatedFields: ['status'] });
    expect(claudeSteps.progress()).toMatchObject({ done: 1, total: 2, current: undefined });
    // Child work never enters the live checklist.
    call('child', 'TaskCreate', { subject: 'Child task' }, 'sub');
    toolResult('child', { task: { id: '30', subject: 'Child task' } }, false, 'sub');
    expect(claudeSteps.progress()?.total).toBe(2);
    // A later TodoWrite replaces the task list; clearing it returns undefined.
    call('todo', 'TodoWrite', {
        todos: [
            { content: 'One', status: 'completed' },
            { content: 'Two', status: 'in_progress' },
            { content: 'Three', status: 'pending' },
        ],
    });
    expect(claudeSteps.progress()).toMatchObject({
        done: 1,
        total: 3,
        current: 'Two',
        todoSource: 'claude-todo',
    });
    call('clear', 'TodoWrite', { todos: [] });
    expect(claudeSteps.progress()).toBeUndefined();

    // ACP: multiple plan IDs concatenate in first-seen order, removal touches only that plan, and documents stay out.
    const acp = mk('acp-worker', 'turn-3');
    const acpTurn = new AcpTurn(acp.n);
    const entries = (done: number) =>
        ['Read', 'Test', 'Review', 'Report'].map((content, i) => ({
            content,
            priority: 'medium',
            status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
        }));
    const items = (planId: string, done: number) => ({
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId, entries: entries(done) },
    });
    acpTurn.update(items('p1', 0));
    acpTurn.update(items('p2', 0));
    expect(acp.progress()).toMatchObject({
        done: 0,
        total: 8,
        current: 'Read',
        todoSource: 'acp-items',
        todoPlans: [
            { planId: 'p1', count: 4 },
            { planId: 'p2', count: 4 },
        ],
    });
    acpTurn.update(items('p1', 1));
    acpTurn.update(items('p1', 1));
    expect(acp.progress()).toMatchObject({ done: 1, total: 8, current: 'Test' });
    acpTurn.update({ sessionUpdate: 'plan_removed', planId: 'p1' });
    expect(acp.progress()).toMatchObject({ done: 0, total: 4 });
    acpTurn.update({
        sessionUpdate: 'plan_update',
        plan: { type: 'markdown', planId: 'p2', content: '- [x] just a document' },
    });
    expect(acp.progress()).toBeUndefined();
    acpTurn.update(items('p2', 2));
    expect(acp.progress()).toMatchObject({ done: 2, total: 4, current: 'Review' });

    // Isolation: the same turn ID on another thread and a second turn on the same thread see nothing.
    const other = mk('other-worker', 'turn-3', acp.events);
    expect(other.progress()).toBeUndefined();
    acp.n.end('interrupted');
    expect(acp.progress()).toBeUndefined();
    const next = mk('acp-worker', 'turn-4', acp.events);
    expect(next.progress()).toBeUndefined();
    claudeSteps.n.end('interrupted');
    expect(claudeSteps.progress()).toBeUndefined();
    codex.n.end('interrupted');
    expect(codex.progress()).toBeUndefined();
});

test('StepSummary renders only live model-reported steps and stays empty without data', () => {
    const events: Event[] = [
        { kind: 'turn.started', data: {}, threadId: 'w', turnId: 't', seq: 1, at: 1 },
        {
            kind: 'tool.updated',
            data: {
                id: 'claude-tasks',
                todos: [
                    { text: 'Read', status: 'done' },
                    { text: 'Test', status: 'running', activeForm: 'Running tests' },
                    { text: 'Report', status: 'pending' },
                ],
                todoSource: 'claude-tasks',
                todoSuperseded: false,
            },
            threadId: 'w',
            turnId: 't',
            seq: 2,
            at: 2,
        },
    ];
    const progress = todoProgress(events, 'w', 't');
    expect(progress).toMatchObject({ done: 1, total: 3, current: 'Running tests' });
    const html = renderToStaticMarkup(createElement(StepSummary, { progress, threadId: 'w', turnId: 't' }));
    expect(html).toContain('data-testid="step-summary"');
    expect(html).toContain('Running tests');
    expect(html).toContain('1/3');
    expect(renderToStaticMarkup(createElement(StepSummary, { threadId: 'w', turnId: 't' }))).toBe('');
    const ended: Event[] = [
        ...events,
        {
            kind: 'turn.ended',
            data: { status: 'completed' },
            threadId: 'w',
            turnId: 't',
            seq: 3,
            at: 3,
        },
    ];
    expect(todoProgress(ended, 'w', 't')).toBeUndefined();
    expect(renderToStaticMarkup(createElement(StepSummary, { progress: undefined }))).toBe('');
});

test('council setup contract: legacy records stay readable while single/compare rules reject mismatches', () => {
    const seat = () => ({ island: uuid(), model: '', effort: '' });
    const seats = [seat(), seat()];
    const origin = uuid();
    const base = { origin, question: 'Q', seats, rounds: 2 as const };
    expect(() => checkSetup(base)).not.toThrow();
    expect(() => checkSetup({ ...base, mode: 'council' })).not.toThrow();
    for (const bad of [
        { ...base, mode: 'single' as const },
        { ...base, mode: 'compare' as const },
        { ...base, mode: 'compare' as const, rounds: 1 as const, stances: ['pro'] },
        { ...base, mode: 'council' as const, stances: ['pro', 'con'] },
    ])
        expect(() => checkSetup(bad)).toThrow();
    expect(() =>
        checkSetup({
            ...base,
            mode: 'single',
            rounds: 1,
            seats: seats.slice(0, 1),
            synthesis: seat(),
        }),
    ).toThrow();
    expect(() => checkSetup({ ...base, mode: 'compare', rounds: 1, stances: ['pro', 'con'] })).not.toThrow();
});

test('background work: the board delete guard and thread lock still protect a finished task conversation', async () => {
    const { s, thread, row, runsFor, finish, taskFromThread } = setup();
    const origin = thread();
    const { t } = taskFromThread(origin, [row('A')]);
    const a = t.assignments[0];
    const run = runsFor(a.id)[0];
    await finish(run, 'done');
    expect(done(a)).toBe(true);
    const th = s.thread(run.thread.id);
    s.db.work[th.id] = [
        {
            id: 'bg',
            type: 'command',
            title: 'bg',
            background: true,
            status: 'running',
            startedAt: Date.now(),
        } as never,
    ];
    expect(canDeleteTask(s.snapshot(), t)).toBe(false);
    expect(() => s.remove(th.id)).toThrow('TASK_THREAD');
});

test('RC1/C2-U contract smoke: retry only transient images, readable sizes and safe delete/board state', () => {
    expect(canRetryImage('replyImage.unavailable')).toBe(true);
    expect(canRetryImage('restore.fileChanged')).toBe(true);
    for (const error of ['outsideWorkspace', 'tooLarge', 'unsupported', 'panel.badImage'])
        expect(canRetryImage(error)).toBe(false);
    expect(replyImagePath('E:/App/art/a.PNG#x', 'E:\\App')).toBe('art/a.PNG');
    expect(replyImagePath('E:/App/../a.png', 'E:\\App')).toBeUndefined();
    expect(byteSize(48213)).toBe('47 KB');
    expect(byteSize(1820)).toBe('2 KB');
    expect(byteSize(5 * 1048576)).toBe('5.0 MB');

    const settings = JSON.parse(JSON.stringify(defaults('zh-TW')));
    const island = settings.islands[0].id;
    const th = {
        id: 'th',
        task: 't',
        assignment: 'A',
        island,
        project: 'p',
        options: { model: '', permission: 'ask', effort: 'high' },
    } as Thread;
    const a: Assignment = {
        ...fresh(island, 'A'),
        id: 'A',
        task: 't',
        title: 'Smoke',
        gate: 'review',
        attempts: [
            {
                id: 'r',
                kind: 'dispatch',
                n: 1,
                thread: 'th',
                turns: ['turn'],
                status: 'running',
                startedAt: 10,
            },
        ],
    };
    const task: Task = {
        id: 't',
        title: 'Smoke',
        goal: 'Goal',
        project: 'p',
        createdAt: 10,
        phase: 'active',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 2,
        assignments: [a],
    };
    const s = {
        settings,
        state: { projects: [{ id: 'p', path: './' }], threads: [th], tasks: [task], receipts: [] },
        logs: {},
        models: {},
        inbox: [],
        waits: {},
    } as unknown as Snapshot;
    expect(canDeleteTask(s, task)).toBe(false);
    expect(boardState(s, task, a).column).toBe(1);
    a.attempts[0].status = 'stopped';
    expect(canDeleteTask(s, task)).toBe(true);
    expect(boardState(s, task, a).st === 'stopped').toBe(true);
});
