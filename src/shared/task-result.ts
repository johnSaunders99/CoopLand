import { blockedByIssue, issueOwner, reviewRuns, type TaskIssue } from './task-issues';
import { flowRounds } from './task-flow';
import {
    assignmentRounds,
    blockers,
    covers,
    current,
    done,
    pendingScope,
    status,
    type Assignment,
    type Task,
} from './tasks';
import type { Snapshot } from './types';
import { runningWork } from './work';

type Attention = Pick<Snapshot, 'state' | 'inbox' | 'work' | 'busyThreads'>;

// The coordinator still owes an independent run until a real reviewer
// attempt is available. Bind the notice to that evidence, not the old fix.
export function humanReviewKey(t: Task, issue: TaskIssue) {
    if (issueOwner(issue) !== 'human') return;
    const v = reviewRuns(t, issue)[0]?.attempt;
    if (v) return ['issue', t.id, issue.id, issue.history.length, v.id, v.turns.at(-1)].join(':');
}

// Display facts only. File grants are checked against the live workspace by TaskScope.
// A tool log, a preauthorization and an expired grant are not permission to write.
export function scopeDecision(t: Task, a: Assignment, now = Date.now()) {
    const q = pendingScope(t, a, now);
    if (!q) return;
    if (q.candidate || q.conflicts.length || !q.paths.length) return q;
    const covered = q.paths.every(
        path =>
            !/(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(path) &&
            (a.writeScope.some(dir => covers(dir, path)) ||
                t.scopeRequests?.some(
                    other =>
                        other.state === 'approved' &&
                        !other.candidate &&
                        other.attempt === q.attempt &&
                        other.turn === q.turn &&
                        other.assignment === q.assignment &&
                        other.thread === q.thread &&
                        other.revision === q.revision &&
                        !other.conflicts.length &&
                        other.createdAt <= now &&
                        now < other.expiresAt &&
                        other.paths.some(file => covers(file, path) && covers(path, file)),
                )),
    );
    return covered ? undefined : q;
}

// Follow only unresolved dependency edges. A stopped worker in a different, unrelated
// batch does not require a human choice; its original state remains in history.
export function relevantRows(t: Task, latest: Assignment[], s?: Attention, now = Date.now()) {
    const rows = new Set(latest);
    const lookup = new Map(t.assignments.map(a => [a.key, a]));
    for (const a of t.assignments) {
        if (rows.has(a)) continue;
        const r = current(a);
        if (
            blockedByIssue(t, a.id) ||
            scopeDecision(t, a, now) ||
            r?.status === 'running' ||
            (a.recovery && !a.recovery.stale) ||
            (r?.thread &&
                (s?.busyThreads?.includes(r.thread) ||
                    s?.work?.[r.thread]?.some(runningWork) ||
                    s?.inbox?.some(
                        i =>
                            i.thread === r.thread &&
                            i.state === 'open' &&
                            (i.kind === 'question' || i.kind === 'approval'),
                    ))) ||
            r?.status === 'paused' ||
            (a.worktree?.state === 'active' && !!r && r.status !== 'stopped') ||
            (a.gate === 'review' &&
                (status(t, a) === 'review' ||
                    (!r?.decisions?.length && ['auth', 'missing', 'failed'].includes(status(t, a)))))
        )
            rows.add(a);
    }
    // Set iteration visits dependencies added below and bounds cycles on restored data.
    const waiting = new Set<Assignment>();
    for (const a of rows) {
        if (done(a) || current(a)?.status === 'running') continue;
        for (const key of blockers(t, a)) {
            const dep = lookup.get(key);
            if (dep) {
                rows.add(dep);
                waiting.add(dep);
            }
        }
    }
    return { rows, waiting };
}

export function taskResult(t: Task, s: Snapshot, now = Date.now()) {
    const latest = flowRounds(t)[0];
    const { rows, waiting } = relevantRows(t, latest?.assignments ?? [], s, now);
    const scope = [...rows].map(a => scopeDecision(t, a, now)).find(q => !!q);
    const issues = t.issues?.filter(i => i.state !== 'closed') ?? [];
    const human = !t.halted ? issues.find(i => humanReviewKey(t, i)) : undefined;
    const request = s.inbox.find(
        i =>
            i.state === 'open' &&
            (i.kind === 'approval' || i.kind === 'question') &&
            !!i.thread &&
            (i.thread === t.coordinator?.thread ||
                [...rows].some(a => {
                    const r = current(a);
                    return r?.thread === i.thread && (!i.attempt || i.attempt === r?.id);
                })),
    );
    const review = [...rows].find(
        a => status(t, a) === 'review' && !blockedByIssue(t, a.id) && !a.reviewsKey,
    );
    const ready = [...rows].find(a => !t.autoDispatch && status(t, a) === 'ready');
    const login = [...rows].find(
        a =>
            ['ready', 'queued', 'auth', 'paused'].includes(status(t, a)) &&
            s.loginBlocked?.includes(a.island),
    );
    const merge = [...rows].find(a => a.worktree?.state === 'active' && done(a));
    const issue = human ?? issues[0];
    const owner = issue && t.assignments.find(a => a.id === issue.owner);
    const blocked = [...waiting]
        .reverse()
        .find(a => !['running', 'queued', 'verifying', 'blocked'].includes(status(t, a)));
    const problem =
        owner ??
        blocked ??
        [...rows].find(
            a => ['missing', 'failed', 'stale', 'stopped', 'auth'].includes(status(t, a)) && !a.recovery,
        );
    return { latest, rows, scope, human, request, review, merge, problem, blocked, ready, login };
}

// Only the display and badge use this partition. It does not close, dismiss, answer,
// acknowledge or reschedule an inbox item. More always has the original record.
export function inboxNow(s: Attention, now = Date.now()) {
    const cache = new Map<Task, Set<Assignment>>();
    return s.inbox.filter(i => {
        if (i.state !== 'open') return false;
        if (i.kind === 'approval' || i.kind === 'question') return true;
        if (i.kind === 'done' || i.kind === 'taskDone') return false;
        if (!i.task || ['delivery', 'budget', 'ledgerRecovery', 'removal', 'council'].includes(i.kind))
            return true;
        const task = s.state.tasks.find(t => t.id === i.task);
        if (!task) return true;
        if (i.key.startsWith('issue:'))
            return !task.halted && !!task.issues?.some(issue => i.key === humanReviewKey(task, issue));
        const a = task.assignments.find(a => a.id === i.assignment);
        if (!a) return !i.assignment;
        const r = current(a);
        if (i.attempt && i.attempt !== r?.id) return false;
        if (i.key.startsWith('scope:')) return scopeDecision(task, a, now)?.id === i.key.slice(6);
        if (!cache.has(task))
            cache.set(task, relevantRows(task, assignmentRounds(task)[0]?.assignments ?? [], s, now).rows);
        if (!cache.get(task)!.has(a)) return false;
        if (i.kind === 'review') return status(task, a) === 'review' && !blockedByIssue(task, a.id);
        if (i.kind === 'merge') return a.worktree?.state === 'active';
        if (task.coordinator?.thread && ['interrupted', 'failed', 'missing'].includes(i.kind)) return false;
        return !done(a);
    });
}
