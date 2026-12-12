import type { Snapshot, Thread } from '../shared/types';
import type { WorkItem } from '../shared/work';
import { visibleWork } from '../shared/work';
import { current, status, statusLabel, type Attempt } from '../shared/tasks';
import { assignmentUsage, tokenSum } from '../shared/ledger';
import { language, text, tr } from '../shared/i18n';

// Task board convergence: the coordinator's work panel lists the task's assignment workers next to its own
// subagents and collaboration workers, with the same rows (state, verification, usage, time).
const state: Record<Attempt['status'], WorkItem['status']> = {
    running: 'running',
    paused: 'stopped',
    completed: 'completed',
    missing: 'lost',
    failed: 'failed',
    stopped: 'stopped',
    superseded: 'stopped',
};
export function taskWork(s: Snapshot, thread: Thread): WorkItem[] {
    const t = s.state.tasks.find(x => x.coordinator?.thread === thread.id);
    if (!t) return [];
    return t.assignments.flatMap(a => {
        const r = current(a);
        if (!r) return [];
        const used = tokenSum(assignmentUsage(a, s).total);
        return [
            {
                id: 'assignment-' + a.id,
                type: 'subagent',
                origin: 'task',
                turnId: r.startTurn ?? '',
                background: true,
                worker: r.thread,
                island: a.island,
                ...(r.status === 'running' &&
                s.inbox.some(i => i.state === 'open' && i.thread === r.thread && i.kind === 'approval')
                    ? { activity: tr('task.awaitingApproval') }
                    : {}),
                title: a.key + ' ' + a.title,
                status: state[r.status],
                startedAt: r.startedAt,
                endedAt: r.endedAt,
                model: a.model,
                effort: a.effort,
                verify: r.verify,
                ...(used ? { usage: { total: used } } : {}),
                stateLabel: statusLabel(language(), t, a),
                taskRef: { task: t.id, assignment: a.id },
                ...(r.error && status(t, a) !== 'running' ? { summary: text(language(), r, 'error') } : {}),
            } satisfies WorkItem,
        ];
    });
}
// Everything the work chip and the work panel list for a conversation.
export const panelWork = (s: Snapshot, thread: Thread) => [
    ...(s.work?.[thread.id] ?? []).filter(visibleWork),
    ...taskWork(s, thread),
];
// Stop goes to the task engine for an assignment worker, and to the provider for everything else.
export const stopWork = (thread: string, w: WorkItem) =>
    w.taskRef
        ? window.coop
              .task({ op: 'action', task: w.taskRef.task, assignment: w.taskRef.assignment, action: 'stop' })
              .then(() => undefined)
        : window.coop.workAction(thread, w.id, 'stop');
