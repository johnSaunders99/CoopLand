import { deskTurn } from './activity';
import { workName } from './work-title';
import { removalPending, type Snapshot, type Thread } from './types';
import { replayWork, visibleWork, type WorkItem } from './work';

// Never interpret a provider job ID as a local conversation ID. Both ends
// of the recorded relation must still agree, including after a removal.
export function linkedWorker(s: Snapshot, parent: string, w: WorkItem) {
    if (!w.worker || removalPending(s.state, w.worker)) return;
    const child = s.state.threads.find(t => t.id === w.worker);
    if (
        !child ||
        child.id === parent ||
        child.project !== s.state.threads.find(t => t.id === parent)?.project
    )
        return;
    if (w.taskRef) {
        if (
            child.task === w.taskRef.task &&
            child.assignment === w.taskRef.assignment &&
            child.island === w.island
        )
            return child;
        return;
    }
    if (child.delegatedFrom?.thread === parent && child.delegatedFrom.turn === w.turnId) return child;
}

// Only project status, never copy a reply or attachment. A worker may have
// multiple turns under a single parent launch. Its journal can arrive before
// the refreshed parent card, even while another conversation is selected.
export function currentWork(s: Snapshot, parent: string, w: WorkItem): WorkItem {
    if (!w.worker || w.taskRef) return w;
    const child = linkedWorker(s, parent, w);
    if (!child) return w.status === 'running' ? { ...w, status: 'lost', workerStatus: undefined } : w;
    if (child.title && !workName(w, w.title)) w = { ...w, title: child.title };
    const { rows, preparing, end, verifying } = deskTurn(s, child);
    if (!preparing && !rows.length) return w;
    const status = !end
        ? 'running'
        : end.data.status === 'completed'
          ? 'completed'
          : end.data.status === 'interrupted'
            ? 'stopped'
            : 'failed';
    const workerStatus = !end
        ? w.workerStatus === 'awaiting_approval' &&
          (!w.workerTurn || w.workerTurn === rows[0]?.turnId) &&
          !preparing
            ? 'awaiting_approval'
            : 'running'
        : verifying
          ? 'verifying'
          : end.data.status === 'limit'
            ? 'quota_paused'
            : status;
    const changed =
        w.status !== status ||
        (w.workerStatus === 'failed' && workerStatus !== 'failed') ||
        (!!w.workerTurn && !!rows.length && w.workerTurn !== rows[0].turnId);
    let check;
    if (end) {
        for (let i = rows.length - 1; i >= 0 && rows[i] !== end; i--) {
            if (rows[i].kind === 'verify' && rows[i].data.auto) {
                check = rows[i].data;
                break;
            }
        }
    }
    if (!changed && workerStatus === w.workerStatus && !check && !preparing) return w;
    return {
        ...w,
        status,
        workerStatus,
        ...(changed || preparing
            ? { activity: undefined, summary: undefined, controlError: undefined, verify: undefined }
            : {}),
        ...(check ? { verify: { status: check.status, exitCode: check.exitCode } } : {}),
        endedAt: end?.at,
    };
}

// Only archived copies receive a display alias. Never send that alias to a
// provider. Traverse newest launch first, not by the time of its last update.
export function displayWorkId(seen: Map<string, string>, w: WorkItem) {
    if (w.type === 'subagent' && !w.worker) {
        if (seen.has(w.id) && seen.get(w.id) !== w.turnId && w.status !== 'running')
            return JSON.stringify([w.turnId, w.id]);
        if (!seen.has(w.id)) seen.set(w.id, w.turnId);
    }
    return w.id;
}

export function displayWork(seen: Map<string, string>, w: WorkItem) {
    const id = displayWorkId(seen, w);
    return id === w.id ? w : { ...w, id, nativeId: w.id };
}

export function threadWork(s: Snapshot, thread: Thread) {
    const rows = s.work?.[thread.id] ?? (s.work ? [] : replayWork(s.logs[thread.id] ?? []));
    if (!rows.length) return rows;
    const task = s.state.tasks.find(t => t.coordinator?.thread === thread.id);
    const assignments =
        task && rows.some(w => w.worker)
            ? new Set(task.assignments.flatMap(a => a.attempts.map(r => r.thread)))
            : undefined;
    const seen = new Map<string, string>();
    const unique = new Map<string, WorkItem>();
    for (const w of rows) {
        if (!visibleWork(w) || (w.worker && assignments?.has(w.worker))) continue;
        const item = displayWork(seen, currentWork(s, thread.id, w));
        unique.set(w.worker ? 'worker:' + w.worker : 'job:' + item.id, item);
    }
    return [...unique.values()];
}
