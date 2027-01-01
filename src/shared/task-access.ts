import { assignmentRounds, current, type Assignment, type Task } from './tasks';
import { pendingDelivery } from './thread-lock';
import { removalPending, type Permission, type Provider, type Snapshot, type Thread } from './types';

export interface AccessRow {
    a: Assignment;
    provider?: Provider;
    permission: Permission;
    editable: 'pending' | 'stopped' | null;
}

type Board = Pick<Snapshot, 'state' | 'settings'>;

// Only an ordinary assignment and its current conversation can change together.
// A grant for an old thread must never follow a handoff, a review or a queued recovery.
function editableRow(t: Task, a: Assignment, s: Board, th?: Thread): AccessRow['editable'] {
    if (
        !t.halted ||
        t.phase !== 'active' ||
        t.coordinator?.planning ||
        a.task !== t.id ||
        a.doneBy ||
        a.recovery ||
        a.collaboration ||
        a.reviewsKey ||
        (a.permission !== 'ask' && a.permission !== 'full')
    )
        return null;
    const attempt = current(a);
    if (!attempt) return 'pending';
    if (attempt.status !== 'stopped') return null;
    if (!attempt.thread) return 'stopped';
    if (
        !th ||
        th.project !== t.project ||
        th.island !== a.island ||
        th.task !== t.id ||
        th.assignment !== a.id ||
        th.archivedAt != null ||
        th.role ||
        th.workerAccess ||
        th.delegatedFrom ||
        th.relayTo ||
        th.council ||
        removalPending(s.state, th.id) ||
        th.options.permission === 'read' ||
        th.options.mode === 'plan' ||
        pendingDelivery(s.state, th.id)
    )
        return null;
    return 'stopped';
}

export function roundAccess(t: Task, s: Board) {
    const latest = assignmentRounds(t)[0];
    const round = latest?.round ?? 0;
    const islands = new Map(s.settings.islands.map(i => [i.id, i]));
    const threads = t.halted ? new Map(s.state.threads.map(th => [th.id, th])) : undefined;
    const versions: unknown[] = [];
    const rows: AccessRow[] = (latest?.assignments ?? []).map(a => {
        const route = a.recovery?.row.after ?? a;
        const island = islands.get(route.island);
        const attempt = current(a);
        const thread = attempt && threads?.get(attempt.thread);
        const editable = island ? editableRow(t, a, s, thread) : null;
        // A dialog cannot authorize a replacement attempt, a different provider, or a new draft revision.
        if (t.halted)
            versions.push([
                a.id,
                a.key,
                route.island,
                island?.provider,
                island?.preset,
                island?.name,
                route.model || island?.model,
                route.effort,
                route.permission,
                editable,
                attempt?.id,
                attempt?.status,
                attempt?.turns.at(-1),
                attempt?.thread,
                thread?.options.permission,
                thread?.options.mode,
            ]);
        return { a, provider: island?.provider, permission: route.permission, editable };
    });
    const signature = t.halted
        ? JSON.stringify([t.id, t.project, t.halted.at, t.planRevision ?? 0, round, versions])
        : '';
    return { round, rows, signature };
}
