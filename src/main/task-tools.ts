import { proposalChecks, wireChecks } from './task-preflight';
import { delegationAccess } from '../shared/collab';
import { canConvene } from '../shared/council';
import { planInput } from '../shared/task-plan-blocks';
import { scopeReason, canPromote, type Input, type Task } from '../shared/tasks';
import { removalPending, type Thread } from '../shared/types';
import { runningWork } from '../shared/work';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check } from './store';
import { boardReadRequest, formalOperation, publicValue, validate } from './collab-mcp';
import { pendingChange, pendingDetails, type BoardChange } from './task-changes';
import { taskDiagnostics, taskEvidence } from './task-health';
import { taskStatus, taskSummary, type TaskQuery } from './task-observation';

// Keep the receipt on the source, not the draft. A delayed retry after deletion
// must not recreate the task. Neither the request ID nor the plan is copied here.
export type DraftReceipt = NonNullable<Thread['taskRequests']>[number] & {
    proposal?: string;
    operation?: 'patch_task_round';
    rows?: string[];
    execution?: import('../shared/task-actions').RoundExecution;
    recovery?: import('../shared/task-actions').TaskActionReceipt;
};
export type DraftSource = Thread;
export type DraftChange = {
    requestId: string;
    revision: number;
} & (
    | { task?: undefined; title: string; goal: string; assignments: Input[] }
    | { task: string; assignments?: Input[] }
);

// Discovery is advisory. Re-evaluate the live turn, including a lowered
// coordinator ceiling, even when a provider has cached a previous tool list.
export function taskAccess(s: Service, th: Thread) {
    if (s.db.work[th.id]?.some(w => w.type === 'subagent' && runningWork(w))) return;
    return projectAccess(s, th);
}

// Only host-created workers have separate thread credentials. A provider-native
// agent can share the parent's HTTP bearer; even one ambiguous card vetoes reads.
export function isolatedDelegation(s: Service, th: Thread) {
    const parent = s.active.get(th.id);
    const agents = s.work(th.id).filter(w => w.type === 'subagent' && runningWork(w));
    if (!parent || !agents.length || !formalOwner(s, th) || !projectAccess(s, th)) return false;
    return agents.every(w => {
        if (!w.worker || w.worker !== w.id || w.origin !== w.worker || w.worker === th.id) return false;
        const worker = s.active.get(w.worker);
        // A card can precede provider setup. Wait for the worker's own MCP binding.
        if (!worker?.collab?.token || worker.collab.token === parent.collab?.token) return false;
        const child = worker.thread;
        return (
            child.id === w.worker &&
            child.project === th.project &&
            child.island === w.island &&
            worker.island.id === child.island &&
            !(th.remote && child.island === th.island && child.remote === th.remote) &&
            child.delegatedFrom?.thread === th.id &&
            child.delegatedFrom.turn === w.turnId &&
            child.delegatedFrom.depth === 1 &&
            !!child.workerAccess &&
            !child.council &&
            !child.relayFrom &&
            !child.relayTo &&
            !child.task &&
            !s.assignmentThread(child) &&
            s.db.state.threads.filter(t => t.id === w.worker).length === 1 &&
            s.thread(w.worker) === child
        );
    });
}

function projectAccess(s: Service, th: Thread) {
    const { state } = s.db;
    const run = s.active.get(th.id);
    if (
        !s.collab.cfg.enabled ||
        s.closing ||
        !canConvene(th) ||
        th.relayFrom ||
        s.assignmentThread(th) ||
        removalPending(state, th.id) ||
        !state.projects.some(p => p.id === th.project) ||
        (run && (run.thread !== th || run.island.id !== th.island)) ||
        run?.backgroundAuto ||
        run?.compact
    )
        return;
    const linked = state.tasks.find(t => t.coordinator?.thread === th.id);
    if (
        linked
            ? th.role !== 'coordinator' ||
              th.task !== linked.id ||
              linked.project !== th.project ||
              linked.coordinator?.island !== th.island
            : !canPromote(th)
    )
        return;
    const provider = s.island(th.island).provider;
    for (const options of [run?.options, th.options, linked?.coordinator?.options]) {
        if (options && (options.mode === 'plan' || delegationAccess(provider, options) === 'read'))
            return 'read';
    }
    return 'write';
}

// Narrower than project-wide diagnostics. Never infer ownership from a task argument.
export function formalOwner(s: Service, th: Thread) {
    if (
        th.role !== 'coordinator' ||
        !th.task ||
        th.externalOrigin ||
        th.relayFrom ||
        th.relayTo ||
        th.council ||
        th.assignment ||
        th.delegatedFrom ||
        th.workerAccess
    )
        return;
    const state = s.db.state;
    const owners = state.tasks.filter(t => t.id === th.task || t.coordinator?.thread === th.id);
    const t = owners[0];
    if (
        owners.length === 1 &&
        t.phase === 'active' &&
        t.id === th.task &&
        t.project === th.project &&
        t.coordinator?.thread === th.id &&
        t.coordinator.island === th.island &&
        state.threads.filter(x => x.id === th.id).length === 1 &&
        s.thread(th.id) === th &&
        state.projects.filter(p => p.id === th.project).length === 1
    )
        return t;
}

// Used only by the process-bound provider channel. Never pass these arguments to
// callTaskTool: neither future reads nor pending draft / receipt data are included.
export function readCoordinatorBoard(s: Service, th: Thread, args: unknown) {
    const t = formalOwner(s, th);
    check(t && projectAccess(s, th), 'coordinator_required');
    validate(boardReadRequest.name, args);
    const { view, task, ...filter } = args as TaskQuery & {
        view: 'status' | 'health' | 'deliverables' | 'result';
        attempt?: string;
    };
    check(task === undefined || task === t.id, 'coordinator_required');
    let result;
    if (view === 'result') {
        validate('coopland_task_result', { task: t.id, ...filter });
        check(filter.assignment && filter.attempt, 'invalid_request');
        result = taskEvidence(s, t, 'task_result', {
            assignment: filter.assignment,
            attempt: filter.attempt,
        });
    } else {
        check(filter.attempt === undefined && !(filter.summary && filter.page), 'invalid_request');
        const query = filter.summary ? filter : { page: 1, ...filter };
        result =
            view === 'status'
                ? taskStatus(s, t, th, query)
                : taskDiagnostics(
                      s,
                      s.tasks.scope.diagnostic(t),
                      th,
                      query,
                      view === 'health' ? 'task_health' : 'task_deliverables',
                  );
    }
    check(publicValue(result), 'sensitive_result');
    const text = JSON.stringify(result);
    check(text.length <= 100_000, 'result_too_large');
    return text;
}

function result({ task, revision, submitted }: DraftReceipt) {
    return { task, revision, submitted, approved: false, dispatched: false };
}

function decision(r: DraftReceipt, task: Task) {
    if (r.execution)
        return {
            task: r.task,
            operation: 'execute_task_round',
            state: 'applied',
            applied: true,
            pendingConfirmation: false,
            revision: r.revision,
            currentRevision: task.planRevision ?? 0,
            receipt: r.key,
            ...r.execution,
        };
    return {
        task: r.task,
        operation: r.operation ?? (r.assignment ? 'update_assignment' : 'append_task_round'),
        ...(r.operation && { ok: true, proposal: r.proposal, rows: r.rows, receipt: r.key }),
        assignment: r.assignment,
        revision: r.revision,
        currentRevision: task.planRevision ?? 0,
        state: r.state,
        applied: r.state === 'applied',
        pendingConfirmation: r.state === 'pending_confirmation',
        // This call never dispatches. Read task_status for current attempts after board approval.
        dispatched: false,
    };
}

// Called synchronously after MCP schema and active-turn checks. Never forward
// model-supplied objects to the general task command dispatcher.
export function callTaskTool(
    s: Service,
    th: DraftSource,
    turn: string,
    name: string,
    args: DraftChange | BoardChange | TaskQuery,
) {
    if (formalOperation('coopland_' + name)) {
        const task = formalOwner(s, th);
        check(task && task.id === args.task && taskAccess(s, th), 'coordinator_required');
        if (name === 'task_events' || name === 'task_result')
            return taskEvidence(s, task, name, args as Parameters<typeof taskEvidence>[3]);
        check('requestId' in args, 'invalid_request');
        const key = fingerprint(th.id, args.requestId);
        if (name === 'task_receipt') {
            const receipt = s.operations.receipt(task, th, key);
            const r: DraftReceipt | undefined = th.taskRequests?.find(x => x.key === key);
            return r?.operation ? { ...receipt, ...decision(r, task) } : receipt;
        }
        return s.operations.call(task, th, turn, name, args);
    }
    const tasks = s.tasks.tasks.filter(t => t.project === th.project);
    if (name === 'list_tasks') {
        const asOf = Date.now();
        return tasks.map(t => taskSummary(t, th, asOf));
    }
    if (
        name === 'task_status' ||
        name === 'task_health' ||
        name === 'task_deliverables' ||
        name === 'task_recovery_preview'
    ) {
        const task = tasks.find(t => t.id === args.task);
        check(task && !('requestId' in args), 'Task not found');
        if (name !== 'task_status') return taskDiagnostics(s, s.tasks.scope.diagnostic(task), th, args, name);
        const pending = 'pending' in args && args.pending === true;
        if (pending)
            check(formalOwner(s, th) === task && taskAccess(s, th), 'Task not found for this coordinator');
        const status = taskStatus(s, task, th, args);
        const change = pendingChange(s, task);
        const last = th.taskRequests?.filter(r => r.task === task.id && r.state).at(-1);
        return {
            ...status,
            ...(pending && {
                preflight: wireChecks(
                    s,
                    task,
                    task.phase === 'draft'
                        ? (task.draft?.assignments ?? []).filter(a => !task.draftExcluded?.includes(a.key))
                        : task.assignments,
                ).filter(r => status.assignments.some(a => a.key === r.key)),
            }),
            pendingChange: pending
                ? {
                      ...change,
                      ...pendingDetails(s, task, args.keys),
                      ...(task.roundDraft &&
                          task.toolPlan && {
                              preflight: proposalChecks(
                                  s,
                                  task,
                                  task.roundDraft,
                                  task.toolPlan.assignment,
                                  args.keys,
                              ),
                          }),
                  }
                : change,
            ...(task.scopeRequests && {
                scopeRequests: s.tasks.scope
                    .snapshot(task)!
                    .filter(q => status.assignments.some(row => row.assignment === q.assignment))
                    .map(q => ({
                        request: q.id,
                        assignment: q.assignment,
                        attempt: q.attempt,
                        revision: q.revision,
                        state: q.state,
                        reasonCode: scopeReason(q),
                        ...(q.lastDecision && { lastDecision: q.lastDecision }),
                        conflictCount: q.conflicts.length,
                        expiresAt: q.expiresAt,
                    })),
            }),
            ...(last && { lastChange: decision(last, task) }),
        };
    }
    check('requestId' in args);
    const key = fingerprint(th.id, args.requestId);
    const board = name === 'append_task_round' || name === 'update_assignment';
    const prior = th.taskRequests?.find(r => r.key === key);
    check(!s.council.grants.requests.some(r => r.key === key), 'request_reused');
    if ('ops' in args) {
        const task = formalOwner(s, th);
        check(
            name === 'patch_task_round' && task && task.id === args.task && taskAccess(s, th) === 'write',
            'Task not found for this coordinator',
        );
        const digest = fingerprint(
            th.id,
            JSON.stringify([name, task.id, args.proposal, args.revision, !!args.preview, args.ops], (_, v) =>
                v && typeof v === 'object' && !Array.isArray(v)
                    ? Object.fromEntries(
                          Object.keys(v)
                              .sort()
                              .map(k => [k, v[k]]),
                      )
                    : v,
            ),
        );
        if (prior)
            check(prior.digest === digest && prior.state, 'Request ID already used for a different change');
        const receipt = prior ?? s.tasks.writeToolPlan(th, turn, args, key, digest);
        if ('preview' in receipt) return receipt.preview;
        const review = task.toolPlan?.baseline?.patch?.reviews.find(x => x.revision === receipt.revision);
        const change = receipt.state === 'pending_confirmation' && pendingChange(s, task);
        return {
            ...decision(receipt, task),
            ...(task.toolPlan?.key === key &&
                task.roundDraft && {
                    preflight: proposalChecks(s, task, task.roundDraft, task.toolPlan.assignment),
                }),
            ...(review && { diff: review.diff }),
            ...(change && { change, capacity: change.capacity }),
        };
    }
    if (board) {
        check(
            args.task && th.role === 'coordinator' && th.task === args.task && taskAccess(s, th) === 'write',
            'Task not found for this coordinator',
        );
        const task = tasks.find(t => t.id === args.task && t.coordinator?.thread === th.id);
        check(
            task &&
                (name === 'update_assignment'
                    ? 'assignment' in args
                    : 'assignments' in args && args.assignments?.length),
            'Invalid board change',
        );
        const change = args as Exclude<BoardChange, { ops: unknown }>;
        const digest = fingerprint(
            th.id,
            JSON.stringify([
                name,
                change.task,
                change.revision,
                !!change.preview,
                'assignment' in change
                    ? [change.assignment, change.island, change.model, change.effort, change.fast]
                    : change.assignments.map(planInput),
            ]),
        );
        if (prior)
            check(prior.digest === digest && prior.state, 'Request ID already used for a different change');
        const receipt = prior ?? s.tasks.writeToolPlan(th, turn, change, key, digest);
        if ('preview' in receipt) return receipt.preview;
        const pending = task.toolPlan?.key === key && pendingChange(s, task);
        return {
            ...decision(receipt, task),
            ...(task.toolPlan?.key === key &&
                task.roundDraft && {
                    preflight: proposalChecks(s, task, task.roundDraft, task.toolPlan.assignment),
                }),
            ...(pending && { change: pending, capacity: pending.capacity }),
        };
    }
    check(!('assignment' in args));
    const digest = fingerprint(
        th.id,
        JSON.stringify([
            name,
            args.task,
            args.revision,
            ...('title' in args ? [args.title, args.goal] : []),
            args.assignments?.map(planInput),
        ]),
    );
    if (prior) {
        check(prior.digest === digest, 'Request ID already used for a different change');
        check(
            tasks.some(t => t.id === prior.task && t.coordinator?.thread === th.id),
            'Task no longer available',
        );
    }
    const draft = prior ?? s.tasks.writeToolDraft(th, turn, args, key, digest);
    const t = s.tasks.task(draft.task);
    // Recompute live findings on retries, never persist host facts or attach a newer plan to an old receipt.
    if (t.phase !== 'draft' || t.planRevision !== draft.revision) return result(draft);
    const rows = t.draft?.assignments ?? [];
    const preflight = wireChecks(s, t, rows);
    // Keep the original acknowledgement for legacy drafts with only implicit manual hints.
    if (
        !rows.some(a => a.requires?.length) &&
        preflight.every(r => r.findings.every(f => f.state === 'manual'))
    )
        return result(draft);
    return { ...result(draft), preflight };
}
