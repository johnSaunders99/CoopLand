import { councilRunning } from './council';
import { current, signature, status, terminal, verifying, type Command, type Task } from './tasks';
import { unsettled } from './thread-lock';
import type { Snapshot, Thread } from './types';
import { runningWork } from './work';

type Activity = Pick<Snapshot, 'state' | 'busyThreads' | 'verifyingThreads' | 'work' | 'councils'>;
type Cancellation = Extract<Command, { op: 'cancelAndRemove' }>;
export type Removal =
    { kind: 'blocked'; reason: string } | { kind: 'delete' } | { kind: 'cancel'; command: Cancellation };

// The ordinary delete command must never discard an unfinished queue. A separate confirmation
// is valid only for this stop and the exact set of attempts and decisions shown to the user.
export function taskRemoval(s: Activity, t: Task, inFlight?: (thread: Thread) => boolean): Removal {
    const blocked = (reason: string): Removal => ({ kind: 'blocked', reason });
    const finished =
        t.phase === 'draft' || (t.assignments.length > 0 && t.assignments.every(a => terminal(status(t, a))));
    if (!finished && !t.halted) return blocked('engine.onlyDraftsOrFinishedTasksCanBe');
    if (t.coordinator?.planning || t.assignments.some(a => current(a)?.status === 'running' || verifying(a)))
        return blocked('removeTask.busy');
    if (t.assignments.some(a => a.worktree && a.worktree.state !== 'removed'))
        return blocked('project.removeWorktree');
    // Walk delegated descendants once, including workers of older attempts. Avoid a full
    // thread/receipt search per card on each board update.
    const owned = new Set<Thread>();
    const children = new Map<string, Thread[]>();
    for (const th of s.state.threads) {
        if (th.task === t.id) owned.add(th);
        const parent = th.delegatedFrom?.thread;
        if (parent) {
            const list = children.get(parent) ?? [];
            list.push(th);
            children.set(parent, list);
        }
    }
    const ids = new Set<string>();
    for (const th of owned) {
        ids.add(th.id);
        for (const child of children.get(th.id) ?? []) owned.add(child);
        if (
            s.busyThreads?.includes(th.id) ||
            inFlight?.(th) ||
            s.verifyingThreads?.includes(th.id) ||
            s.work?.[th.id]?.some(runningWork)
        )
            return blocked('removeTask.busy');
    }
    if (
        s.state.receipts?.some(
            r => unsettled(r) && (r.task === t.id || ids.has(r.thread) || (r.source && ids.has(r.source))),
        )
    )
        return blocked('polish.pending');
    if (s.councils?.some(c => ids.has(c.origin) && councilRunning(c))) return blocked('council.active');
    if (finished) return { kind: 'delete' };
    return {
        kind: 'cancel',
        command: {
            op: 'cancelAndRemove',
            task: t.id,
            haltedAt: t.halted!.at,
            revision: t.planRevision ?? 0,
            signature: signature(t),
        },
    };
}
