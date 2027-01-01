import { current, workspaceKey } from './tasks';
import { removalPending, type Snapshot, type Thread } from './types';
import { pendingRequest } from './watch';
import { workCounts } from './work';
import { councilRunning } from './council';

export const unsettled = (r: import('./flow').Receipt) =>
    !['accepted', 'dismissed', 'resent'].includes(r.state);
export const pendingDelivery = (state: Snapshot['state'], thread: string) =>
    state.receipts?.find(r => (r.thread === thread || r.source === thread) && unsettled(r));

type Activity = Pick<Snapshot, 'state' | 'busyThreads' | 'checkpointQueue' | 'work' | 'councils'>;

// Work can end after a turn, so consume its live projection rather than a count cached in the index.
function activityLock(s: Activity, t: Thread) {
    const working = workCounts(s.work?.[t.id] ?? []).n;
    const receipt = pendingDelivery(s.state, t.id);
    const why = working
        ? 'polish.work'
        : s.busyThreads?.includes(t.id) ||
            (s.checkpointQueue?.length && s.checkpointQueue.includes(workspaceKey(s.state, t)))
          ? 'polish.busy'
          : s.councils?.some(c => (c.origin === t.id || c.id === t.council?.id) && councilRunning(c))
            ? 'council.active'
            : receipt
              ? 'polish.pending'
              : '';
    return { why, working, receipt };
}

// Archive and deletion always protect task records, even when their sidebar row is hidden.
export function threadMutationLock(s: Activity, t: Thread) {
    const lock = activityLock(s, t);
    return t.task ? { ...lock, why: 'polish.task' as const } : lock;
}

// An attempt can continue on the same thread. Only a replacement thread on the
// very same assignment makes the old one historical, never a crash label alone.
export function priorTaskThread(
    s: Activity & Pick<Snapshot, 'inbox' | 'verifyingThreads' | 'delegationQueue'>,
    t: Thread,
) {
    if (
        !t.task ||
        !t.assignment ||
        t.role ||
        t.relayTo ||
        t.relayFrom ||
        t.council ||
        t.delegatedFrom ||
        t.archivedAt
    )
        return;
    const task = s.state.tasks.find(q => q.id === t.task && q.project === t.project);
    if (!task || task.phase !== 'active' || task.coordinator?.thread === t.id) return;
    const a = task.assignments.find(row => row.id === t.assignment && row.task === task.id);
    if (!a || removalPending(s.state, t.id)) return;
    const next = current(a)?.thread;
    if (!next || next === t.id || removalPending(s.state, next)) return;
    const replacement = s.state.threads.find(th => th.id === next);
    if (
        replacement?.assignment !== a.id ||
        replacement.task !== task.id ||
        replacement.project !== task.project ||
        replacement.role ||
        replacement.archivedAt
    )
        return;
    const prior = a.attempts.filter(r => r.thread === t.id).at(-1);
    if (!prior || !['failed', 'stopped', 'superseded', 'completed', 'missing'].includes(prior.status)) return;

    // Removing a branch also takes its nested workers out of the sidebar. A
    // late approval, receipt or background job must stay reachable.
    const branch = new Set([t]);
    for (const th of branch) {
        const lock = activityLock(s, th);
        const request = pendingRequest(s.inbox, th.id);
        let why = lock.why;
        if (request?.kind === 'question') why = 'chat.awaitingYourAnswer';
        else if (
            request ||
            s.delegationQueue?.some(r => r.parentThread === th.id) ||
            task.scopeRequests?.some(q => q.thread === th.id && q.state === 'pending')
        )
            why = 'task.awaitingApproval';
        else if (s.verifyingThreads?.includes(th.id) || th.resetOnce || th.workerQueue?.length)
            why ||= 'polish.busy';
        if (why) return { ...lock, why, prior, replacement };
        for (const child of s.state.threads)
            if (child.delegatedFrom?.thread === th.id || child.council?.origin === th.id) branch.add(child);
    }
    return { prior, replacement, why: '' as const, working: 0, receipt: undefined };
}
