import { verifyOk } from '../shared/verify';
import { current, type Task, type ScopeRequest, type Attempt, type Assignment } from '../shared/tasks';
import {
    reviewRuns,
    freshEvidence,
    type IssueCommand,
    type IssueEvent,
    type TaskIssue,
} from '../shared/task-issues';
import { tr } from '../shared/i18n';
import { check } from './store';
import { fingerprint } from './receipts';
import { publicText } from './collab-mcp';
import type { Service } from './service';

// Board-only issues have a one-day response window per step. No timer dispatches a turn.
const day = 86400000;
const row = (t: Task, id: string) => t.assignments.find(a => a.id === id && a.task === t.id);
const stale = () => tr('track.invalid');
function field(value: string, limit = 1000) {
    check(
        typeof value === 'string' && value.trim() && value.length <= limit && publicText(value) === value,
        stale(),
    );
    return value.trim();
}
function create(
    t: Task,
    id: string,
    source: string,
    attempt: string,
    owner: string,
    evidence: string,
    at: number,
    q?: ScopeRequest,
): TaskIssue {
    return {
        id,
        task: t.id,
        source,
        attempt,
        owner,
        coordinator: t.coordinator?.thread,
        request: q?.id,
        evidence,
        state: 'waiting',
        due: q?.expiresAt ?? at + day,
        history: [{ action: q ? 'forward' : 'report', actor: source, attempt, turn: q?.turn, owner, at }],
    };
}
function step(i: TaskIssue, state: TaskIssue['state'], event: IssueEvent): TaskIssue {
    return {
        ...i,
        state,
        due: event.at + day,
        fix: state === 'closed' ? i.fix : undefined,
        history: [...i.history, event],
    };
}
function back(i: TaskIssue, action: 'lost' | 'timeout' | 'withdraw', at: number): TaskIssue {
    return step(i, 'pending', { action, actor: 'coordinator', at, version: i.fix?.version });
}

// Invoked inside the scope transaction; never write a second journal entry
// after publishing the forward. Scope expiry isn't a grant or a fix timeout
// once the owner has accepted responsibility.
export function linkScope(t: Task, previous: ScopeRequest[], rows: ScopeRequest[], at = Date.now()) {
    for (const [index, q] of rows.entries()) {
        if (q === previous[index]) continue;
        const id = 'scope:' + q.id;
        const prior = t.issues?.find(i => i.request === q.id);
        // The same counterexample may have been registered from the board
        // while its scope decision was pending. Keep its id and all receipts.
        const direct =
            !prior &&
            q.state === 'forwarded' &&
            t.issues?.find(
                i =>
                    !i.request &&
                    i.source === q.assignment &&
                    i.attempt === q.attempt &&
                    i.evidence === q.reason &&
                    i.owner === q.owner,
            );
        if (direct) {
            const event: IssueEvent = {
                action: 'forward',
                at,
                actor: q.assignment,
                attempt: q.attempt,
                owner: q.owner,
                turn: q.turn,
            };
            t.issues = t.issues!.map(i =>
                i === direct
                    ? {
                          ...i,
                          request: q.id,
                          due: i.state === 'waiting' ? Math.min(i.due, q.expiresAt) : i.due,
                          history: [...i.history, event],
                      }
                    : i,
            );
            continue;
        }
        if (q.state === 'forwarded' && q.owner && !prior) {
            t.issues = [
                ...(t.issues ?? []),
                create(t, id, q.assignment, q.attempt, q.owner, q.reason, at, q),
            ];
        } else if (prior && prior.state !== 'closed' && prior.state !== 'pending' && q.state === 'revoked') {
            t.issues = t.issues!.map(i => (i === prior ? back(i, 'withdraw', at) : i));
        }
    }
}

type Snapshot = (a: Assignment, r: Attempt) => string | undefined;
function liveSnapshot(t: Task, i: TaskIssue, read: Snapshot) {
    const a = row(t, i.owner),
        r = a && current(a);
    return (
        a &&
        r &&
        r.status === 'completed' &&
        verifyOk(r.verify) &&
        r.id === i.fix?.attempt &&
        r.turns.at(-1) === i.fix.turn &&
        read(a, r) === i.fix.snapshot
    );
}
function refresh(s: Service, t: Task, i: TaskIssue, read: Snapshot, now: number): TaskIssue {
    if (i.state === 'pending') return i;
    if (i.state !== 'closed') {
        const request = i.request && i.state === 'waiting' && t.scopeRequests?.find(q => q.id === i.request);
        if (request && request.state === 'invalid' && !i.history.some(h => h.action === 'reopen'))
            return back(i, 'lost', now);
        if (now >= i.due || now < i.history.at(-1)!.at) return back(i, 'timeout', now);
        const recipient = i.state === 'verify' ? i.fix!.reviewer : i.owner;
        const a = row(t, recipient);
        const r = a && current(a);
        const lost =
            r &&
            !s.db.state.threads.some(
                th =>
                    th.id === r.thread &&
                    th.task === t.id &&
                    th.assignment === recipient &&
                    !th.archivedAt &&
                    !th.relayTo,
            );
        // A negative test on the designated rerun is evidence, not a lost
        // reviewer. Keep it available for an explicit failure receipt.
        const negative =
            i.state === 'verify' && r?.verify?.status === 'failed' && r.id !== i.fix?.previousReviewerAttempt;
        if (
            recipient !== 'human' &&
            (!a ||
                lost ||
                (r?.status === 'failed' && !negative) ||
                r?.status === 'stopped' ||
                r?.status === 'superseded')
        )
            return back(i, 'lost', now);
    }
    if (i.fix && !liveSnapshot(t, i, read))
        return row(t, i.owner)
            ? step(i, 'accepted', { action: 'changed', at: now, actor: i.owner, version: i.fix.version })
            : back(i, 'lost', now);
    return i;
}

function commit(s: Service, t: Task, issues: TaskIssue[]) {
    const old = t.issues;
    t.issues = issues;
    try {
        s.db.save();
    } catch (error) {
        if (old) t.issues = old;
        else delete t.issues;
        throw error;
    }
}
export function refreshIssues(s: Service, t: Task, read: Snapshot, now = Date.now()) {
    const old = t.issues;
    if (!old?.length) return false;
    const versions = new Map<string, string | undefined>();
    const snapshot: Snapshot = (a, r) => {
        if (!versions.has(a.id)) versions.set(a.id, read(a, r));
        return versions.get(a.id);
    };
    const next = old.map(i => refresh(s, t, i, snapshot, now));
    if (next.every((i, n) => i === old[n])) return false;
    commit(s, t, next);
    return true;
}

function change(
    t: Task,
    i: TaskIssue,
    c: Exclude<IssueCommand, { action: 'report' }>,
    read: Snapshot,
    at: number,
): TaskIssue {
    check(i.task === t.id && i.history.length === c.sequence, stale());
    const evidence = field(c.evidence);
    const event = { at, evidence, version: i.fix?.version };
    if (c.action === 'withdraw') {
        check(i.state !== 'pending' && i.state !== 'closed', stale());
        return step(i, 'pending', { ...event, action: 'withdraw', actor: 'coordinator' });
    }
    if (c.action === 'reopen') {
        check(
            (i.state === 'pending' || i.state === 'closed') && c.owner !== i.source && row(t, c.owner),
            stale(),
        );
        return {
            ...step(i, 'waiting', { ...event, action: 'reopen', actor: 'coordinator', owner: c.owner }),
            owner: c.owner,
        };
    }
    const owner = row(t, i.owner),
        r = owner && current(owner);
    check(owner && r, stale());
    if (c.action === 'pass' || c.action === 'fail') {
        const f = i.fix;
        check(
            i.state === 'verify' &&
                f &&
                f.version === c.version &&
                f.reviewer === c.reviewer &&
                c.reviewer !== i.owner &&
                liveSnapshot(t, i, read),
            stale(),
        );

        const run = reviewRuns(t, i).find(x => x.attempt.id === c.attempt);
        const v = run?.attempt;
        check(
            v &&
                c.turn &&
                v.turns.at(-1) === c.turn &&
                ((v.status === 'completed' && verifyOk(v.verify)) ||
                    (c.action === 'fail' && v.verify?.status === 'failed')),
            stale(),
        );
        if (c.action === 'pass') check(c.sameConditions === true && freshEvidence(i, evidence), stale());
        return step(i, c.action === 'pass' ? 'closed' : 'accepted', {
            ...event,
            actor: c.reviewer,
            reviewer: run?.row.id,
            sameConditions: c.sameConditions === true,
            action: c.action,
            attempt: c.attempt,
            turn: c.turn,
            snapshot: f.snapshot,
        });
    }
    check('owner' in c && c.owner === owner.id && c.attempt === r.id, stale());
    const actor = { ...event, actor: owner.id, attempt: r.id, turn: r.turns.at(-1) };
    if (c.action === 'accept' || c.action === 'reject') {
        check(i.state === 'waiting', stale());
        return step(i, c.action === 'accept' ? 'accepted' : 'pending', { ...actor, action: c.action });
    }
    check(
        c.action === 'fix' &&
            ['accepted', 'verify', 'closed'].includes(i.state) &&
            r.status === 'completed' &&
            verifyOk(r.verify) &&
            c.turn &&
            c.turn === r.turns.at(-1) &&
            c.reviewer !== owner.id &&
            !i.history.some(h => h.action === 'fix' && h.actor === c.reviewer) &&
            (c.reviewer === 'human' || row(t, c.reviewer)),
        stale(),
    );
    const version = field(c.version, 96);
    check(/^[a-zA-Z0-9][a-zA-Z0-9._+:-]*$/.test(version), stale());
    const snapshot = read(owner, r);
    check(snapshot, stale());
    const reviewer = row(t, c.reviewer);
    const fix = {
        ...actor,
        action: 'fix' as const,
        version,
        snapshot,
        reviewer: c.reviewer,
        previousReviewerAttempt: reviewer && current(reviewer)?.id,
    };
    check(!i.fix || i.fix.version !== version || i.fix.snapshot !== snapshot, stale());
    return { ...step(i, 'verify', fix), fix };
}

export function recordIssue(s: Service, t: Task, c: IssueCommand, read: Snapshot) {
    check(
        !s.closing &&
            !t.halted &&
            t.phase === 'active' &&
            c.task === t.id &&
            c.revision === (t.planRevision ?? 0),
        stale(),
    );
    const now = Date.now();
    if (refreshIssues(s, t, read, now)) s.changed();
    const rows = t.issues ?? [];
    if (c.action === 'report') {
        const source = row(t, c.source);
        const evidence = field(c.evidence);
        check(
            source &&
                current(source)?.id === c.attempt &&
                c.attempt &&
                c.owner !== c.source &&
                row(t, c.owner),
            stale(),
        );
        const id = fingerprint(t.id, JSON.stringify([c.source, c.attempt, evidence]));
        const prior = rows.find(
            i => i.id === id || (i.source === c.source && i.attempt === c.attempt && i.evidence === evidence),
        );
        if (prior) {
            check(prior.history[0].owner === c.owner, stale());
            return;
        }
        check(rows.length < 512, stale());
        commit(s, t, [...rows, create(t, id, c.source, c.attempt, c.owner, evidence, now)]);
    } else {
        const issue = rows.find(i => i.id === c.id);
        check(issue, stale());
        const next = change(t, issue, c, read, now);
        commit(
            s,
            t,
            rows.map(i => (i === issue ? next : i)),
        );
    }
    s.changed();
}
