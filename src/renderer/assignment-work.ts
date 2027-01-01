import type { InboxItem, Snapshot, Thread } from '../shared/types';
import type { WorkItem } from '../shared/work';
import { workTitle } from '../shared/work-title';
import { threadWork, linkedWorker } from '../shared/work-state';
import { current, type Attempt } from '../shared/tasks';
import { actionable } from '../shared/flow';
import { pendingRequest } from '../shared/watch';
import { stamp } from '../shared/quota';
import { verifyState } from './verify';
import { roundGroups } from './round-view';
import { relevantRows } from '../shared/task-result';
import { boardState, taskStates } from './task-recovery';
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
type Section = 'attention' | 'running' | 'waiting' | 'closed';
export interface PanelItem extends WorkItem {
    section: Section;
    round?: { round: number; label: string };
    request?: InboxItem;
}
export function taskWork(s: Snapshot, thread: Thread, liveOnly = false): PanelItem[] {
    const t = s.state.tasks.find(x => x.coordinator?.thread === thread.id);
    if (!t) return [];
    const states = liveOnly ? undefined : taskStates(s, t);
    const groups = roundGroups(t);
    const relevant = liveOnly ? undefined : relevantRows(t, groups[0]?.assignments ?? [], s).rows;
    return groups.flatMap(({ round, label, assignments }) =>
        assignments.flatMap(a => {
            const r = current(a);
            if (!r) return [];
            if (liveOnly && r.status === 'completed') return [];
            const v = states?.get(a.id) ?? boardState(s, t, a);
            if (liveOnly && r.status !== 'running' && !v.resuming) return [];
            const merge = v.st === 'done' && a.worktree?.state === 'active';
            const section =
                relevant && !relevant.has(a) && !v.resuming
                    ? 'closed'
                    : merge || v.column === 2
                      ? 'attention'
                      : v.column === 0
                        ? 'waiting'
                        : v.column === 1
                          ? 'running'
                          : 'closed';
            const used = liveOnly ? undefined : tokenSum(assignmentUsage(a, s).total);
            return [
                {
                    id: 'assignment-' + a.id,
                    type: 'subagent',
                    origin: 'task',
                    turnId: r.startTurn ?? '',
                    background: true,
                    worker: r.thread,
                    island: a.island,
                    section,
                    round: { round, label },
                    request: v.th && pendingRequest(s.inbox, v.th, r.id),
                    title: a.key + ' ' + a.title,
                    status: v.resuming ? 'running' : state[r.status],
                    ...(v.resuming ? { workerStatus: 'resuming' } : {}),
                    startedAt: r.startedAt,
                    endedAt: v.resuming ? undefined : r.endedAt,
                    model: a.model,
                    effort: a.effort,
                    verify: v.resuming ? undefined : r.verify,
                    ...(used ? { usage: { total: used } } : {}),
                    stateLabel: merge ? tr('worktree.awaitingMerge') : v.label,
                    activity: section === 'waiting' ? v.next : undefined,
                    taskRef: { task: t.id, assignment: a.id },
                    ...(r.error && !v.resuming && !['running', 'done', 'stopped'].includes(v.st)
                        ? { summary: text(language(), r, 'error') }
                        : {}),
                } satisfies PanelItem,
            ];
        }),
    );
}

export function workerReport(w: WorkItem, s: Snapshot, thread: Thread) {
    if (!w.worker || w.taskRef) return;
    const receipts =
        s.state.receipts?.filter(
            x => x.kind === 'worker' && x.thread === thread.id && x.source === w.worker,
        ) ?? [];
    // A later turn's receipt doesn't resolve a prior uncertain delivery.
    const issue = receipts.find(actionable);
    if (issue)
        return {
            section: 'attention',
            label: tr('flow.reportState', { state: tr('flow.' + issue.state) }),
            request: s.inbox.find(i => i.state === 'open' && i.kind === 'delivery' && i.receipt === issue.id),
        } as const;
    if (w.status === 'running') return;
    const waiting = thread.workerReports?.some(
        x => typeof x !== 'string' && x.worker === w.worker && !x.receipt,
    );
    if (waiting) return { section: 'waiting', label: tr('flow.reportWaiting') } as const;
    const receipt = receipts.find(x => x.state === 'queued' || x.state === 'sending') ?? receipts.at(-1);
    const child = s.state.threads.find(x => x.id === w.worker);
    const state =
        receipt?.state ??
        (child?.workerReadTurn && child.workerReadTurn === child.workerEndedTurn ? 'accepted' : undefined);
    if (state)
        return {
            section: state === 'queued' || state === 'sending' ? 'waiting' : 'closed',
            label: tr('flow.reportState', { state: tr('flow.' + state) }),
        } as const;
}

// Native subagents' requests live in the parent's log. Match the same owner and
// turn as the message view; never attach a parent approval to every sibling.
function inlineRequests(s: Snapshot, thread: Thread) {
    const open = s.inbox.filter(
        i => i.thread === thread.id && i.state === 'open' && (i.kind === 'approval' || i.kind === 'question'),
    );
    const requests = new Map<string, InboxItem>();
    if (open.length)
        for (const e of s.logs[thread.id] ?? []) {
            if (e.kind !== 'approval.requested' && e.kind !== 'input.requested') continue;
            const owner = e.data.workId ?? e.data.origin;
            const i =
                owner &&
                open.find(
                    i =>
                        i.request === e.data.id &&
                        i.turn === e.turnId &&
                        i.kind === (e.kind === 'approval.requested' ? 'approval' : 'question'),
                );
            if (i) requests.set(e.turnId + ':' + owner, i);
        }
    return requests;
}

function classify(w: WorkItem, s: Snapshot, thread: Thread, requests: Map<string, InboxItem>): PanelItem {
    const request = w.worker
        ? linkedWorker(s, thread.id, w) && pendingRequest(s.inbox, w.worker)
        : (requests.get(w.turnId + ':' + w.id) ?? requests.get(w.turnId + ':' + w.origin));
    const item = (section: Section, stateLabel?: string): PanelItem => ({
        ...w,
        title: workTitle(thread.id, w),
        section,
        stateLabel,
        request,
    });
    if (request || w.workerStatus === 'awaiting_approval')
        return item(
            'attention',
            tr(request?.kind === 'question' ? 'chat.awaitingYourAnswer' : 'task.awaitingApproval'),
        );
    const report = workerReport(w, s, thread);
    if (report?.section === 'attention')
        return { ...item('attention', report.label), request: report.request };
    if (w.workerStatus === 'quota_paused') {
        const child = s.state.threads.find(t => t.id === w.worker);
        if (child && s.loginBlocked?.includes(child.island)) return item('attention', tr('recovery.auth'));
        const job = child?.resetOnce;
        return job
            ? item(
                  'waiting',
                  job.state === 'armed'
                      ? tr('limit.onceArmed', { time: stamp(job.at) })
                      : tr(job.state === 'checking' ? 'limit.onceChecking' : 'flow.queued'),
              )
            : item('attention', tr('chat.errorQuota'));
    }
    if (w.status === 'running') return item(w.controlError ? 'attention' : 'running');
    if (!w.dismissed && ['failed', 'lost', 'unknown'].includes(w.status)) return item('attention');
    if (w.verify && w.verify.status !== 'passed') {
        const st = w.verify.status;
        return item(
            st === 'queued' ? 'waiting' : st === 'running' ? 'running' : 'attention',
            verifyState(w.verify),
        );
    }
    if (w.workerStatus === 'verifying') return item('running', tr('verify.verifying'));
    if (report?.section === 'waiting') return item(report.section, report.label);
    return item('closed');
}

// Keep the chip cheap on streaming updates: same membership, no ledgers or history.
export function panelCounts(s: Snapshot, thread: Thread) {
    const task = s.state.tasks.find(t => t.coordinator?.thread === thread.id);
    const items = threadWork(s, thread);
    const total = items.length + (task?.assignments.filter(a => current(a)).length ?? 0);
    const running =
        items.filter(w => w.status === 'running').length + (task ? taskWork(s, thread, true).length : 0);
    return { total, running };
}

export function panelWork(s: Snapshot, thread: Thread) {
    const requests = inlineRequests(s, thread);
    return [...threadWork(s, thread).map(w => classify(w, s, thread, requests)), ...taskWork(s, thread)];
}

export function panelSections(items: PanelItem[], events: Snapshot['logs'][string]) {
    const sections: Record<Section, PanelItem[]> = { attention: [], running: [], waiting: [], closed: [] };
    for (const w of items) sections[w.section].push(w);
    const end = (w: PanelItem) => w.endedAt ?? w.startedAt;
    sections.closed.sort((a, b) => end(b) - end(a));
    const turns = new Map<string, number>();
    for (const e of events)
        if (e.kind === 'turn.started' && e.turnId && !turns.has(e.turnId))
            turns.set(e.turnId, turns.size + 1);
    const history = new Map<string, { key: string; label: string; items: PanelItem[] }>();
    for (const w of sections.closed) {
        const key = w.round ? 'round:' + w.round.round : 'turn:' + w.turnId;
        if (!history.has(key)) {
            const label = w.round?.label ?? tr('work.turn', { n: turns.get(w.turnId) ?? '—' });
            history.set(key, { key, label, items: [] });
        }
        history.get(key)!.items.push(w);
    }
    return { ...sections, history: [...history.values()] };
}
// Stop goes to the task engine for an assignment worker, and to the provider for everything else.
export const stopWork = (thread: string, w: WorkItem) =>
    w.taskRef
        ? window.coop
              .task({ op: 'action', task: w.taskRef.task, assignment: w.taskRef.assignment, action: 'stop' })
              .then(() => undefined)
        : window.coop.workAction(thread, w.id, 'stop');
