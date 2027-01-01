import { createElement as h } from 'react';
import { renderToStaticMarkup as html } from 'react-dom/server';
import { expect, test } from 'vitest';
import { TaskPage } from '../../src/renderer/task-page';
import { PromotionBar } from '../../src/renderer/promote-thread';
import { roundView } from '../../src/renderer/round-view';
import { sample } from './150-final-sample';
import { inboxNow, scopeDecision, taskResult } from '../../src/shared/task-result';
import { activityRows, coordinatorRows, toolRows, view, type Card } from '../../src/renderer/view';
import type { Receipt } from '../../src/shared/flow';
import { taskWork } from '../../src/renderer/assignment-work';
import { tr } from '../../src/shared/i18n';
import type { Snapshot } from '../../src/shared/types';

const noop = () => {};
const board = (s: Snapshot, initialDetail?: string) =>
    html(
        h(TaskPage, {
            s,
            t: s.state.tasks[0],
            now: Date.now(),
            act: async () => {},
            open: noop,
            leave: noop,
            answer: noop,
            initialDetail,
        }),
    );
const header = (s: Snapshot) =>
    html(
        h(PromotionBar, {
            s,
            task: s.state.tasks[0],
            thread: s.state.threads[0],
            open: noop,
            adopt: async () => {},
            plans: [],
            unsent: () => '',
        }),
    );
test('59 rows in ten rounds: only two current rows by default, no old M or unrelated stop on reopen', () => {
    const s = sample();
    for (const copy of [s, JSON.parse(JSON.stringify(s)) as Snapshot]) {
        const task = copy.state.tasks[0];
        expect(task.assignments.length).toBe(59);
        expect(task.assignments.at(-1)?.deliverables.length).toBe(8);
        const view = roundView(copy, task);
        expect(view.groups).toHaveLength(10);
        expect(view.latest).toMatchObject({ done: 2, total: 2 });
        expect(view.assignments.map(a => a.key)).toEqual(['W57', 'R7-JOIN']);
        expect(roundView(copy, task, view.next).assignments).toHaveLength(59);
        expect(roundView(copy, task, undefined, 'a0').assignments).toContain(task.assignments[0]);
    }
});
test('board and coordinator start on progress, not the technical cards, regardless of four prior decisions', () => {
    for (const scenario of ['complete', 'round1']) {
        const s = sample(scenario);
        expect(s.state.tasks[0].scopeRequests).toHaveLength(4);
        s.state.tasks[0].reportError = 'old/make-pre.cjs';
        for (const page of [board(s), header(s)]) {
            expect(page).toContain(tr('board.round', { n: scenario === 'complete' ? 10 : 1 }));
            expect(page).not.toMatch(
                /closed-0|make-pre\.cjs|manifest\.json|<bdi>M<\/bdi>|data-key="W9"|stage-unresolved|unsummarized-task|已處理的路徑提醒/,
            );
            expect(page).toContain('data-testid="round-delivery"');
        }
    }
});
test('an actual cross-round blocker remains locatable; old assignments do not become current work', () => {
    const s = sample('blocked'),
        task = s.state.tasks[0];
    const view = roundView(s, task);
    expect(view.assignments.map(a => a.key)).toEqual(['W9', 'W57', 'R7-JOIN']);
    expect(view.latest).toMatchObject({ done: 1, total: 2 });
    for (const page of [board(s), header(s)]) expect(page).toContain('data-blocker="a9"');
    expect(board(s, 'a9')).toContain('data-key="W9"');
    task.assignments[9].attempts[0].status = 'completed';
    expect(roundView(s, task).assignments).toHaveLength(2);
});

test('closed facts and coordinator-solvable problems stay searchable but do not become open badges', () => {
    const s = sample();
    const task = s.state.tasks[0],
        old = task.assignments[9],
        row = task.assignments.at(-1)!;
    const base = {
        key: 'legacy',
        at: Date.now(),
        state: 'open' as const,
        task: task.id,
        title: 'Record',
        detail: '',
    };
    s.inbox = [
        { ...base, id: 'done', kind: 'taskDone' },
        { ...base, id: 'answer', kind: 'approval', state: 'closed' },
        { ...base, id: 'old', kind: 'interrupted', assignment: old.id },
        { ...base, id: 'handled', kind: 'review', key: 'scope:closed-0', assignment: task.assignments[0].id },
        { ...base, id: 'old-pass', kind: 'review', assignment: row.id, attempt: 'prior' },
    ];
    expect(inboxNow(s)).toEqual([]);
    expect(taskWork(s, s.state.threads[0]).every(w => w.section === 'closed')).toBe(true);
    row.attempts[0].status = 'missing';
    s.inbox.push({ ...base, id: 'delegate', kind: 'missing', assignment: row.id });
    expect(inboxNow(s)).toEqual([]);
    expect(taskResult(task, s).problem).toBe(row);
    expect(s.inbox).toHaveLength(6);
    row.attempts[0].status = 'completed';
    row.gate = 'review';
    s.inbox.push({
        ...base,
        id: 'critical',
        kind: 'review',
        assignment: row.id,
        attempt: row.attempts[0].id,
    });
    expect(inboxNow(s).map(i => i.id)).toEqual(['critical']);
    expect(taskResult(task, s).review).toBe(row);
    const ask = {
        ...base,
        id: 'permit',
        thread: row.attempts[0].thread,
        kind: 'approval' as const,
        request: 'command',
    };
    s.inbox.push(ask);
    expect(inboxNow(s).map(i => i.id)).toEqual(['critical', 'permit']);
    expect(taskResult(task, s).request).toBe(ask);
    expect(board(s)).toContain(tr('task.awaitingApproval'));
    expect(header(s)).toContain(tr('task.awaitingApproval'));
});

test('a live scope decision is bound to the current assignment and exact grants, never extension or prefix alone', () => {
    const now = Date.now();
    const s = sample('scope', 'zh-TW', now),
        t = s.state.tasks[0],
        a = t.assignments.at(-1)!,
        q = t.scopeRequests!.at(-1)!;
    const subject = {
        kind: 'review' as const,
        task: t.id,
        id: 'permission',
        assignment: a.id,
        attempt: q.attempt,
        key: 'scope:' + q.id,
        title: 'Permission',
        detail: 'New labels',
        state: 'open' as const,
        at: now,
    };
    s.inbox = [subject];
    expect(scopeDecision(t, a, now)).toBe(q);
    expect(taskResult(t, s, now).scope).toBe(q);
    expect(inboxNow(s, now)).toEqual([subject]);
    // The chat strip is progress + a decision shortcut, not a second evidence card.
    expect(board(s)).toContain(q.reason);
    expect(header(s)).not.toContain(q.reason);
    expect(header(s)).toContain('data-testid="conversation-more"');
    for (const page of [board(s), header(s)]) {
        expect(page).toContain(tr('scope.title'));
        expect(page).not.toMatch(/scope-new|labels\.csv|closed-0/);
    }
    q.paths = ['out/sub/id.cjs'];
    expect(scopeDecision(t, a, now)).toBeUndefined();
    expect(inboxNow(s, now)).toEqual([]);
    q.conflicts = ['W57'];
    expect(scopeDecision(t, a, now)).toBe(q);
    q.conflicts = [];
    q.paths = ['out-other/sub/id.cjs'];
    expect(scopeDecision(t, a, now)).toBe(q);
    const grant = { ...q, id: 'grant', state: 'approved' as const };
    t.scopeRequests!.push(grant);
    expect(scopeDecision(t, a, now)).toBeUndefined();
    grant.turn = 'prior';
    expect(scopeDecision(t, a, now)).toBe(q);
    grant.turn = q.turn;
    grant.expiresAt = now;
    expect(scopeDecision(t, a, now)).toBe(q);
    q.expiresAt = now;
    expect(scopeDecision(t, a, now)).toBeUndefined();
    expect(q.state).toBe('pending');
});

test('successful calls and closed approval records fold without removing or hiding failures or live requests', () => {
    const tool = (key: string, state: Card['toolState']): Card => ({
        kind: 'tool',
        key,
        turnId: 'one',
        toolState: state,
        d: { id: key, type: 'command', title: key },
    });
    const cards = [
        tool('a', 'completed'),
        tool('b', 'failed'),
        tool('c', 'completed'),
        { kind: 'approval', key: 'old', turnId: 'one', d: {} },
        { kind: 'approval', key: 'live', turnId: 'one', d: {} },
        tool('d', 'running'),
        { ...tool('e', 'completed'), turnId: 'two' },
    ];
    const result = activityRows(toolRows(cards), c => c.key === 'live');
    expect(result.map(c => (c.kind === 'activity-log' ? 'records' : c.key))).toEqual([
        'records',
        'b',
        'records',
        'live',
        'd',
        'records',
    ]);
    expect(result[1]).toBe(cards[1]);
    expect(result[2].children?.map(c => c.key)).toEqual(['c', 'old']);
    expect(result[3]).toBe(cards[4]);
    expect(cards).toHaveLength(7);
    const completed = [tool('old', 'completed'), tool('watched', 'completed')];
    const watched = activityRows(toolRows(completed), () => false, new Set(['watched']));
    expect(watched[1]).toBe(completed[1]);
    expect(watched[0].children).toEqual([completed[0]]);
    expect(activityRows(toolRows(completed), () => false)).toHaveLength(1);
});

test('a prior manual decision and a scheduled pause remain visible without changing the current denominator', () => {
    const s = sample(),
        t = s.state.tasks[0];
    const review = t.assignments[6],
        paused = t.assignments[7];
    review.gate = 'review';
    paused.attempts[0].status = 'paused';
    const scope = roundView(s, t);
    expect(scope.assignments.map(a => a.id)).toEqual([review.id, paused.id, 'a57', 'a58']);
    expect(scope.latest).toMatchObject({ total: 2, done: 2 });
    expect(taskResult(t, s).review).toBe(review);
    expect(taskWork(s, s.state.threads[0]).find(w => w.taskRef?.assignment === 'a9')?.section).toBe('closed');
});

test('coordinator groups the recorded report and original reply, not a similar user message, failed delivery or live question', () => {
    const s = sample('report'),
        cards = view(s.logs.plan).cards;
    const raw = cards.find(c => c.key === 'report-10:receipt')!;
    const original = cards.find(c => c.key === 'turn-plan:question')!;
    const report = s.state.tasks[0].reportTurn!;
    const receipts = new Map<string, Receipt>();
    expect(raw.d.text).toContain('make-pre.cjs');
    const projected = coordinatorRows(cards, receipts, report);
    expect(projected).toContain(original);
    expect(projected).not.toContain(raw);
    expect(projected.at(-1)?.children).toContain(raw);
    expect(coordinatorRows(cards, receipts)).toContain(raw);
    receipts.set(report, { thread: 'plan', turn: report, kind: 'report', state: 'uncertain' } as Receipt);
    expect(coordinatorRows(cards, receipts, report)).toContain(raw);
    receipts.get(report)!.state = 'accepted';
    expect(coordinatorRows(cards, receipts)).not.toContain(raw);
    for (const c of [
        { ...raw, plans: [{}] },
        { ...raw, d: { ...raw.d, questions: [{}] } },
        { ...raw, kind: 'error' },
    ] as Card[])
        expect(coordinatorRows([c, cards.at(-1)!], receipts)).toContain(c);
    expect(cards).toContain(raw);
});

test('the default action follows the real quota hold, not just the scheduler’s ready status', () => {
    const s = sample(),
        task = s.state.tasks[0],
        pending = task.assignments.at(-1)!;
    pending.attempts = [];
    task.autoDispatch = false;
    expect(taskResult(task, s).ready).toBe(pending);
    s.quotaHolds = [pending.island];
    for (const page of [board(s), header(s)]) {
        expect(page).toContain(tr('task.waitingForQuotaReset'));
        expect(page).not.toContain(tr('board.manual'));
    }
    s.quotaHolds = [];
    expect(board(s)).toContain(tr('board.manual'));
});
