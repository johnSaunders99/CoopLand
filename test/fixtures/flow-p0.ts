import { fingerprint } from '../../src/main/receipts';
import { planInput } from '../../src/shared/task-plan-blocks';
import { current, fresh, type Assignment, type Task } from '../../src/shared/tasks';
import type { Event } from '../../src/shared/types';

export const flowNote = 'Keep the fixture contract unchanged.';
export const flowMarker = (key: string) => 'REPLY[' + key + ']';

// Only for synthetic attempts with no files. Match TaskReviews.reviewSnapshot so that
// a real checkReviews does not immediately invalidate the fixture's human decision.
export function passFlowReview(a: Assignment, note?: string) {
    const r = current(a)!;
    if (a.gate !== 'review' || a.deliverables.length || !r.reviewVersion || r.status !== 'completed')
        throw Error('Expected a completed fixture review');
    r.decisions = [
        ...(r.decisions ?? []),
        {
            action: 'pass',
            by: 'user',
            at: r.endedAt! + 1,
            attempt: r.id,
            turn: r.turns.at(-1),
            version: r.reviewVersion,
            files: [],
            note,
        },
    ];
    a.doneBy = 'user';
}

type FlowOptions = {
    size?: 128 | 97;
    legacy?: boolean;
    unmerged?: boolean;
    island?: string;
    project?: string;
    task?: string;
    thread?: string;
};

// Fresh objects per call. Consumers can bind the synthetic board to their own fake service.
export function flowP0(options: FlowOptions = {}) {
    const {
        size = 128,
        legacy = false,
        unmerged = false,
        island = 'fixture-island',
        project = 'fixture-project',
        task = 'fixture-task',
        thread = 'fixture-coordinator',
    } = options;
    const counts = size === 128 ? [18, 18, 18, 18, 17, 17, 17, 5] : [18, 17, 17, 17, 17, 11];
    const logs: Record<string, Event[]> = {};
    const history: Assignment[] = [];
    const latest: Assignment[] = [];
    const createdAt = 1_700_000_000_000;
    counts.forEach((count, index) => {
        const rows = index === counts.length - 1 ? latest : history;
        for (let j = 0; j < count; j++) {
            const key = (rows === history ? 'H' : 'N') + String(rows.length + 1).padStart(3, '0');
            const id = 'attempt-' + key;
            const turn = 'turn-' + key;
            const threadId = 'thread-' + key;
            const at = createdAt + index * 3600000 + j * 1000;
            const review = rows === history ? rows.length === 0 : j === count - 1;
            rows.push({
                ...fresh(island, key),
                id: 'assignment-' + key,
                task,
                title: 'Result ' + key,
                brief: 'Check fixture ' + key,
                gate: review ? 'review' : 'auto',
                ...(legacy ? {} : { round: index + 1 }),
                attempts: [
                    {
                        id,
                        n: 1,
                        kind: 'dispatch',
                        thread: threadId,
                        turns: [turn],
                        startedAt: at,
                        endedAt: at + 100,
                        status: 'completed',
                        ...(review && { reviewVersion: fingerprint(id, JSON.stringify([turn, []])) }),
                    },
                ],
            });
            logs[threadId] = [
                {
                    seq: 1,
                    at: at + 50,
                    threadId,
                    turnId: turn,
                    kind: 'message.done',
                    data: { id: 'reply-' + key, role: 'assistant', text: flowMarker(key) },
                },
                {
                    seq: 2,
                    at: at + 100,
                    threadId,
                    turnId: turn,
                    kind: 'turn.ended',
                    data: { status: 'completed' },
                },
            ];
        }
    });
    const [dependency, workspace] = history;
    passFlowReview(dependency, flowNote);
    latest[0].dependsOn = [dependency.key];
    if (unmerged) {
        workspace.isolate = true;
        workspace.worktree = {
            root: '.cache/test/flow-worktree',
            folder: '.cache/test/flow-worktree',
            top: '.cache/test',
            branch: 'fixture',
            base: 'fixture-base',
            createdAt,
            state: 'active',
        };
    }
    const board: Task = {
        id: task,
        project,
        title: 'Round fixture',
        goal: 'Check the latest batch',
        phase: 'active',
        createdAt,
        approvedAt: createdAt,
        coordinator: { island, thread, options: { model: '', effort: '', permission: 'ask' } },
        autoDispatch: false,
        reportToCoordinator: true,
        maxParallel: 2,
        draft: { assignments: history.slice(0, counts[0]).map(planInput) },
        assignments: [...history, ...latest],
    };
    return { task: board, logs, history, latest, dependency, workspace, pending: latest.at(-1)! };
}
