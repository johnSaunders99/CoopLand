import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test, expect } from 'vitest';
import { defaults } from '../../src/main/store';
import { Monitor } from '../../src/main/monitor';
import type { Entry } from '../../src/main/inbox';
import {
    boardState,
    boardStates,
    canDeleteTask,
    downstream,
    recoveryConsent,
    IslandWaits,
    wakeText,
} from '../../src/renderer/task-recovery';
import { TaskPage } from '../../src/renderer/task-page';
import { InboxPage } from '../../src/renderer/inbox';
import { fresh, type Assignment, type Attempt, type ScopeRequest, type Task } from '../../src/shared/tasks';
import type { Snapshot, Thread } from '../../src/shared/types';
import type { RecoveryRow } from '../../src/shared/task-recovery';
import { tr } from '../../src/shared/i18n';
import { stamp, type QuotaWakeup } from '../../src/shared/quota';

function fixture() {
    const settings = defaults('zh-TW');
    const island = settings.islands[0].id;
    const item = (key: string): Assignment => ({
        ...fresh(island, key),
        id: key,
        task: 't',
        attempts: [],
        title: 'Title ' + key,
    });
    const a = item('A'),
        b = item('B');
    const task: Task = {
        id: 't',
        title: 'Board',
        goal: 'Goal',
        project: 'p',
        createdAt: 10,
        phase: 'active',
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 1,
        assignments: [a, b],
    };
    const th = {
        id: 'th',
        task: 't',
        assignment: 'A',
        island,
        project: 'p',
        options: { model: '', permission: 'ask', effort: 'high' },
    } as Thread;
    const s = {
        settings,
        state: { projects: [{ id: 'p', path: './' }], tasks: [task], threads: [th] },
        logs: {},
        models: {},
        inbox: [],
        waits: {},
    } as unknown as Snapshot;
    const r: Attempt = {
        id: 'r',
        kind: 'dispatch',
        n: 1,
        turns: ['turn'],
        thread: 'th',
        startedAt: 10,
        status: 'failed',
    };
    const view = (x = a) => boardState(s, task, x);
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                s,
                t: task,
                now: 1000,
                act: async () => {},
                open: () => {},
                leave: () => {},
                answer: () => {},
            }),
        );
    const group: QuotaWakeup = {
        island,
        enabled: true,
        at: 1777777777777,
        manual: 'refresh',
        weekly: true,
        status: 'scheduled',
        assignments: [{ task: 't', assignment: a.id, key: a.key, title: a.title, model: '' }],
    };
    return { s, task, th, a, b, r, view, group, island, render, item };
}

function scopeFixture() {
    const f = fixture();
    const { task, a, r } = f;
    r.status = 'stopped';
    r.endedAt = 50;
    r.errorMsg = { code: 'scope.pending' };
    a.attempts = [r];
    a.writeScope = ['src/own.ts'];
    const q: ScopeRequest = {
        id: 'req',
        assignment: a.id,
        attempt: r.id,
        thread: r.thread,
        turn: r.turns[0],
        revision: 0,
        binding: 'binding',
        paths: ['test/unit/collaboration.test.ts'],
        reason: 'Check a shared file',
        createdAt: Date.now() - 1000,
        expiresAt: Date.now() + 60000,
        state: 'pending',
        conflicts: [],
        owners: [],
    };
    task.scopeRequests = [q];
    return { ...f, q };
}

test('a finished turn waiting on scope goes to Needs you and links to that request, not a retry', () => {
    const { s, task, a, b, q, view, render } = scopeFixture();
    expect(view()).toMatchObject({ column: 2, tone: { tone: 'wait' } });
    expect(view().label).toContain(tr('scope.pending'));
    expect(view().label).toContain(tr('scope.title'));
    const html = render();
    expect(html).toContain('class="needs"');
    expect(html).toContain('aria-controls="scope-req"');
    expect(html).toContain('id="scope-req"');
    expect(html).toContain('>' + tr('task.approve') + '</button>');
    expect(html).toContain('>' + tr('inbox.deny') + '</button>');
    expect(html).not.toContain('>' + tr('task.continueWork') + '</button>');
    expect(html).not.toContain('>' + tr('task.redispatch') + '</button>');
    b.dependsOn = [a.key];
    a.round = 1;
    b.round = 2;
    q.conflicts = [b.key];
    q.owners = [b.id];
    expect(view().next).toContain(tr('scope.conflict'));
    expect(boardStates(s, task).get(b.id)?.next).toContain(view().label);
    const blocked = render();
    expect(blocked).toContain('aria-controls="scope-req"');
    expect(blocked).toContain('disabled="" aria-describedby="scope-req-conflict"');
    expect(blocked).toContain(tr('scope.forward', { owner: b.key + ' · ' + b.title }));
});

test('a running turn stays active; expired, resolved or stale requests do not hold the board', () => {
    const { r, q, task, view, render } = scopeFixture();
    r.status = 'running';
    expect(view().column).toBe(1);
    expect(render()).toContain('>' + tr('task.approve') + '</button>');
    r.status = 'stopped';
    q.expiresAt = Date.now() - 1;
    expect(view().label).not.toContain(tr('scope.pending'));
    expect(view().next).toBe(tr('scope.followup'));
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
    q.expiresAt = Date.now() + 60000;
    q.state = 'forwarded';
    expect(view().label).not.toContain(tr('scope.pending'));
    expect(render()).not.toContain('aria-controls="scope-req"');
    q.state = 'pending';
    q.turn = 'previous';
    expect(view().label).not.toContain(tr('scope.pending'));
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
    q.turn = r.turns[0];
    task.halted = { at: 12, stopped: [q.assignment] };
    expect(view()).toMatchObject({ column: 3, label: tr('inbox.stopped'), scopeFollowup: false });
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
    delete task.halted;
    r.stopRequested = true;
    expect(view()).toMatchObject({ column: 3, label: tr('inbox.stopped'), scopeFollowup: false });
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
});

test('appClosed keeps a live scope decision separate from the interrupted work card', () => {
    const { r, q, view, render } = scopeFixture();
    r.errorMsg = { code: 'appClosed' };
    expect(view()).toMatchObject({ column: 3, label: tr('inbox.stopped'), scopeFollowup: false });
    const html = render();
    expect(html).toContain('<button>' + tr('task.approve') + '</button>');
    expect(html).toContain(tr('scope.boundary'));
    expect(html).not.toContain('aria-controls="scope-req"');
    r.failure = { reason: 'work', progress: 'unknown' };
    expect(view()).toMatchObject({ column: 2, next: tr('recovery.unknown') });
    expect(render()).toContain('<button>' + tr('task.approve') + '</button>');
    r.stopRequested = true;
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
    delete r.stopRequested;
    q.turn = 'previous';
    expect(render()).not.toContain('>' + tr('task.approve') + '</button>');
    q.turn = r.turns[0];
    q.state = 'approved';
    expect(view()).toMatchObject({ column: 2, next: tr('recovery.unknown'), scopeFollowup: false });
    expect(render()).not.toContain(tr('scope.followup'));
    delete r.errorMsg;
    expect(view()).toMatchObject({ column: 3, next: tr('board.staysStopped') });
});

test.each(['approved', 'forwarded', 'rejected', 'expired'] as const)(
    'scope %s without a completed result: board and inbox ask to check progress, not wait for quota',
    state => {
        const { s, task, a, q, th, view, render, group } = scopeFixture();
        task.assignments = [a];
        q.state = state;
        s.quotaWakeups = [group];
        expect(view()).toMatchObject({ column: 2, quota: false, next: tr('scope.followup') });
        const board = render();
        expect(board.indexOf('>' + tr('inbox.openThread') + '</button>')).toBeGreaterThan(-1);
        expect(board.indexOf('>' + tr('inbox.openThread') + '</button>')).toBeLessThan(
            board.indexOf('>' + tr('task.redispatch') + '</button>'),
        );
        th.remote = 'existing';
        expect(render()).toContain('<button>' + tr('task.continueWork') + '</button>');

        // Only the inbox sink is in memory; use the notification selected by the real monitor.
        Monitor.prototype.tasks.call({
            s: { db: { state: s.state }, tasks: { scope: { refreshAll: () => false } } },
            add: (i: Entry) => s.inbox.push({ ...i, id: i.key, at: 100, state: 'open' }),
            box: { close: () => {} },
        });
        expect(s.inbox).toHaveLength(1);
        const inbox = renderToStaticMarkup(
            createElement(InboxPage, { s, now: 1000, act: async () => {}, go: () => {}, focus: '' }),
        );
        expect(inbox).toContain(tr('inbox.openTask'));
        for (const html of [board, inbox]) {
            expect(html).toContain(tr('scope.followup'));
            expect(html).not.toContain(tr('scope.pending'));
            expect(html).not.toContain(tr('task.waitingForQuotaReset'));
        }
    },
);

test('a quiet running assignment shows the stall reason, not a request or a review gate', () => {
    const { s, task, a, r, render, view } = fixture();
    task.assignments = [a];
    r.status = 'running';
    a.attempts = [r];
    a.deliverables = ['result.md'];
    s.minuteMs = 10;
    s.logs.th = [{ seq: 1, at: 10, threadId: 'th', turnId: 'turn', kind: 'turn.started', data: {} }];
    const html = render();
    expect(view().column).toBe(1);
    expect(html).toContain('work-status" title="' + tr('kind.possiblyStuck') + '"');
    expect(html).not.toContain('class="needs"');
    expect(html).toContain('<details class="pending-results">');
    r.status = 'completed';
    expect(render()).not.toContain('pending-results');
});

test('login source blocks fresh assignments but cannot reopen a completed or stopped assignment', () => {
    const { s, a, b, r, island, view, render } = fixture();
    a.attempts = [r];
    r.failure = { reason: 'auth', progress: 'partial' };
    s.loginBlocked = [island];
    b.dependsOn = ['A'];
    expect(view()).toMatchObject({ column: 2, label: tr('recovery.auth'), tone: { tone: 'wait' } });
    expect(view(b)).toMatchObject({ login: false, column: 0, label: tr('board.depends') });
    const html = render();
    expect(html).toContain(tr('board.count', { n: 1 }));
    expect(html).toContain('A · ' + tr('recovery.auth'));
    expect(html).toContain(tr('board.login'));
    expect(html).not.toContain(tr('task.redispatch'));
    r.status = 'stopped';
    expect(view()).toMatchObject({ column: 2, login: false, label: tr('inbox.stopped') });
    b.dependsOn = [];
    expect(view().column).toBe(3);
    r.status = 'completed';
    expect(view()).toMatchObject({ column: 3, login: false, label: tr('chat.done') });
    a.gate = 'review';
    expect(view()).toMatchObject({ column: 2, login: false, label: tr('task.manualReview') });
});

test('capacity, dependencies, quota reset and manual dispatch have separate next steps', () => {
    const { s, a, b, r, view, group, task } = fixture();
    r.status = 'running';
    b.attempts = [r];
    expect(view().label).toBe(tr('board.slots'));
    a.dependsOn = ['B'];
    expect(view()).toMatchObject({ column: 0, label: tr('board.depends') });
    expect(view().next).toContain('B');
    r.status = 'completed';
    s.quotaWakeups = [group];
    expect(view()).toMatchObject({ column: 0, quota: true });
    expect(view().next).toContain(stamp(group.at!));
    expect(view().next).toContain(tr('wake.weekly'));
    group.status = 'cancelled';
    expect(view().column).toBe(2);
    expect(view().next).not.toContain(stamp(group.at!));
    s.quotaWakeups = [];
    task.autoDispatch = false;
    expect(view().label).toBe(tr('board.manual'));
});

test('a prerequisite points to the same quota or login reason as its card, not scheduler readiness', () => {
    const { s, task, b, group, island } = fixture();
    b.dependsOn = ['A'];
    s.quotaWakeups = [group];
    const next = () => boardStates(s, task).get(b.id)!.next;
    expect(next()).toContain(tr('task.waitingForQuotaReset'));
    s.loginBlocked = [island];
    expect(next()).toContain(tr('recovery.auth'));
    expect(next()).not.toContain(tr('engine.readyToDispatch'));
});

test.each([
    'disabled',
    'cancelled',
    'failed',
    'unknown',
    'unsupported',
    'checking',
    'auth',
    'weekly',
    'exhausted',
] as const)('no phantom next check for %s', status => {
    const { group } = fixture();
    expect(wakeText({ ...group, status, weekly: false }, 'I')).not.toContain(stamp(group.at!));
});

test('paused turn uses its reservation, never dispatch wakeups', () => {
    const { th, r, a, view } = fixture();
    a.attempts = [r];
    r.status = 'paused';
    expect(view()).toMatchObject({ column: 2, quota: true });
    th.resetOnce = { turn: 'turn', at: 1777777777777, state: 'armed' };
    expect(view().column).toBe(0);
    expect(view().next).toContain(stamp(th.resetOnce.at));
    th.resetOnce.state = 'queued';
    expect(view().label).toBe(tr('board.slots'));
});

test('a queued move follows destination holds; stale is not a fresh retry', () => {
    const { a, s, view, island } = fixture();
    a.recovery = { revision: 'v', row: { after: { island: 'dest' }, action: 'dispatch' } as RecoveryRow };
    s.settings.islands.push({ ...s.settings.islands[0], id: 'dest' });
    s.loginBlocked = [island];
    s.quotaHolds = ['dest'];
    expect(view()).toMatchObject({ id: 'dest', login: false, quota: true });
    a.recovery.stale = true;
    expect(view()).toMatchObject({ column: 2, quota: false, label: tr('board.check') });
});

test('full access and uncertain progress require separate row consent; never submit blocked IDs', () => {
    const row = { assignment: 'one', progress: 'unknown', after: { permission: 'full' } } as RecoveryRow;
    const rows: RecoveryRow[] = [
        row,
        { ...row, assignment: 'two', blocked: 'receipt' },
        { ...row, assignment: 'three', progress: 'partial' },
    ];
    expect(recoveryConsent(rows, true, ['one', 'three'], []).ready).toBe(false);
    expect(recoveryConsent(rows, true, [], ['one']).ready).toBe(false);
    expect(recoveryConsent(rows, true, ['one', 'three'], ['one'])).toMatchObject({
        ready: true,
        full: ['one', 'three'],
        uncertain: ['one'],
    });
    expect(recoveryConsent(rows, false, [], ['one']).full).toEqual([]);
});

test('island summary includes other active tasks once and does not count completed work', () => {
    const { s, task, a, b, r, view, island, item } = fixture();
    s.loginBlocked = [island];
    const other = item('C');
    other.task = 'second';
    s.state.tasks.push({ ...task, id: 'second', title: 'Other', assignments: [other] });
    r.status = 'completed';
    b.attempts = [r];
    const html = renderToStaticMarkup(
        createElement(IslandWaits, {
            s,
            t: task,
            choose: () => {},
            states: new Map([
                [a.id, view()],
                [b.id, view(b)],
            ]),
        }),
    );
    expect(html).toContain(tr('board.count', { n: 2 }));
    expect(html).toContain('Other');
    expect(html).not.toContain('Title B');
});

test('transitive impact does not suggest dispatching prior attempts or manual work', () => {
    const { task, a, b, r, item } = fixture();
    const c = item('C');
    c.dependsOn = ['B'];
    b.dependsOn = ['A'];
    task.assignments.unshift(c);
    expect(downstream(task, [a.id])).toEqual(['B', 'C']);
    c.attempts = [r];
    expect(downstream(task, [a.id])).toEqual(['B']);
    task.autoDispatch = false;
    expect(downstream(task, [a.id])).toEqual([]);
});

test('stopped, handed off and superseded work can be removed only after all actual work ends', () => {
    const { s, task, th, a, b, r } = fixture();
    r.status = 'stopped';
    a.attempts = [r];
    task.halted = { at: 12, stopped: [a.id] };
    expect(canDeleteTask(s, task)).toBe(false);
    b.attempts = [{ ...r, id: 'b', status: 'superseded' }];
    th.relayTo = 'next';
    expect(canDeleteTask(s, task)).toBe(true);
    s.busyThreads = ['th'];
    expect(canDeleteTask(s, task)).toBe(false);
    s.busyThreads = [];
    s.work = {
        th: [
            {
                id: 'cmd',
                origin: 'test',
                turnId: 'turn',
                title: 'Job',
                startedAt: 10,
                type: 'command',
                background: true,
                status: 'running',
            },
        ],
    };
    expect(canDeleteTask(s, task)).toBe(false);
    s.work = {};
    r.status = 'running';
    expect(canDeleteTask(s, task)).toBe(false);
    r.status = 'completed';
    r.kind = 'relay';
    expect(canDeleteTask(s, task)).toBe(true);
});

test('failed starts cannot continue without a remote session and restart stays distinct from reassignment', () => {
    const { a, r, th, render } = fixture();
    a.attempts = [r];
    const html = render();
    expect(html).toContain(tr('board.noSession'));
    expect(html).toContain(tr('task.redispatch'));
    th.remote = 'remote';
    const next = render();
    expect(next).not.toContain(tr('board.noSession'));
    expect(next.indexOf(tr('task.continueWork'))).toBeLessThan(next.indexOf(tr('task.redispatch')));
});
