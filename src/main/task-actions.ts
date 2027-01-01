import type {
    TaskAction,
    TaskActionBlock,
    TaskActionConfirmation,
    TaskActionPin,
    TaskActionPreview,
    TaskActionReceipt,
    TaskActionRequest,
    TaskActionResult,
    TaskActionSubject,
    TaskActionView,
} from '../shared/task-actions';
import type { RecoveryQueue, RecoveryIntent, RecoverySettings } from '../shared/task-recovery';

import { pendingDelivery } from '../shared/thread-lock';
import {
    blockers,
    current,
    done,
    stageFinished,
    status,
    workspaceKey,
    type Assignment,
    type Task,
} from '../shared/tasks';
import type { Thread } from '../shared/types';
import { publicText } from './collab-mcp';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check, id, text, uuid } from './store';
import { checkedRoute } from './task-changes';
import { impact } from './task-health';
import { taskSlots } from './task-observation';
import { assignmentIdentity, scopeRevision } from './task-scope';
import { taskAccess, type DraftReceipt } from './task-tools';

// Trusted synchronous read from the local board, never part of tool arguments.
// No reader (including on startup), a scope-only grant, or an unknown kind fails closed.
export interface TaskActionGrant {
    source: 'board';
    kind: 'task_action';
    id: string;
    binding: string;
    state: 'approved' | 'revoked' | 'expired';
    createdAt: number;
    expiresAt: number;
    full?: true;
}
export type TaskActionAuthority = (subject: Readonly<TaskActionSubject>) => TaskActionGrant | undefined;

type RecordEntry = DraftReceipt & { recovery: TaskActionReceipt };
type Plan = {
    task: string;
    thread: string;
    turn: string;
    digest: string;
    at: number;
    bindings: (string | undefined)[];
};
type Selection = {
    view: TaskActionView;
    assignment?: Assignment;
    row?: RecoveryIntent;
    subject?: TaskActionSubject;
    pin?: TaskActionPin;
};
const previewLife = 5 * 60_000;

const only = (o: object, keys: string[]) =>
    o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).every(k => keys.includes(k));
const field = (v: string, limit: number) => text(v, limit) && !!v.trim() && publicText(v) === v;

// Normalize before hashing. Never pass a caller object through to a board command.
function validate(x: TaskActionRequest, confirm: boolean) {
    const bad = 'invalid_action';
    check(
        only(x, ['task', 'revision', 'requestId', 'rows', ...(confirm ? ['token'] : [])]) &&
            id(x.task) &&
            Number.isSafeInteger(x.revision) &&
            x.revision >= 0 &&
            x.revision < Number.MAX_SAFE_INTEGER &&
            field(x.requestId, 128) &&
            Array.isArray(x.rows) &&
            x.rows.length > 0 &&
            x.rows.length <= 32,
        bad,
    );
    const seen = new Set<string>();
    for (const r of x.rows) {
        check(
            r &&
                id(r.assignment) &&
                !seen.has(r.assignment) &&
                (id(r.attempt) || (r.action === 'stop' && r.attempt === null)),
            bad,
        );
        seen.add(r.assignment);
        const keys = ['assignment', 'attempt', 'action'];
        if (r.action === 'relay') {
            check(
                only(r, [...keys, 'target', 'model', 'effort']) &&
                    id(r.target) &&
                    (r.model === undefined || field(r.model, 150)) &&
                    (r.effort === undefined || field(r.effort, 24)),
                bad,
            );
        } else {
            // An interrupt is not reversible. It is never mixed into a recovery batch.
            check(
                only(r, keys) &&
                    (r.action === 'continue' ||
                        r.action === 'retry' ||
                        (r.action === 'stop' && x.rows.length === 1)),
                bad,
            );
        }
    }
}

function digest(th: Thread, x: TaskActionRequest, token: string) {
    return fingerprint(
        th.id,
        JSON.stringify([
            'task_actions',
            x.task,
            x.revision,
            x.requestId,
            token,
            x.rows.map(r => [
                r.assignment,
                r.attempt,
                r.action,
                ...(r.action === 'relay' ? [r.target, r.model, r.effort] : []),
            ]),
        ]),
    );
}

function route({ island, access, model, effort, permission, fast, budget }: RecoverySettings) {
    return { island, access, model: publicText(model), effort: publicText(effort), permission, fast, budget };
}

function requestsFast(s: Service, t: Task, a: Assignment, row: RecoveryIntent) {
    // A recovery replays a previously approved route. Keep its stricter cost
    // check, but never copy a source override to another provider.
    const same = row.after.island === a.island;
    return (
        s.island(row.after.island).provider === 'codex' &&
        (row.after.fast ?? (same ? a.fast : undefined) ?? !!t.codexFast)
    );
}

function record(th: Thread, key: string) {
    const found = th.taskRequests?.find(x => x.key === key);
    if (!found) return;
    check('recovery' in found && found.recovery, 'request_reused');
    return found as RecordEntry;
}

// No second dispatcher: a command either asks the board to stop a single row,
// or commits existing RecoveryQueue entries and lets TaskEngine.advance drain them.
export class TaskActions {
    private plans = new Map<string, Plan>();
    // A restored receipt is readable; a restored queue is not a live board approval.
    private readonly session = uuid();
    private authority?: TaskActionAuthority;
    constructor(private s: Service) {}

    setAuthority(reader: TaskActionAuthority | undefined) {
        this.authority = reader;
    }

    invalidate(t: Task) {
        for (const [token, plan] of this.plans) if (plan.task === t.id) this.plans.delete(token);
        for (const a of t.assignments) if (a.recovery?.command) a.recovery.stale = true;
    }

    private owner(th: Thread, turn: string, x: TaskActionRequest) {
        const s = this.s,
            run = s.active.get(th.id);
        const task = s.tasks.tasks.find(t => t.id === x.task);
        check(
            task &&
                task.phase === 'active' &&
                task.coordinator?.thread === th.id &&
                !task.coordinator.planning &&
                !th.externalOrigin &&
                !pendingDelivery(s.db.state, th.id) &&
                th.role === 'coordinator' &&
                th.task === task.id &&
                th.project === task.project &&
                task.coordinator.island === th.island &&
                s.thread(th.id) === th &&
                s.tasks.tasks.filter(t => t.id === x.task || t.coordinator?.thread === th.id).length === 1 &&
                s.db.state.threads.filter(t => t.id === th.id).length === 1 &&
                s.db.state.projects.filter(p => p.id === task.project).length === 1 &&
                id(turn) &&
                run?.localTurn === turn &&
                run.dispatching &&
                !run.cancel &&
                !run.n.ended &&
                !s.collab.coordinationTurns.has(run) &&
                !s.collab.delegations.reservations(th.id) &&
                taskAccess(s, th) === 'write',
            'coordinator_required',
        );
        return task;
    }

    private grant(subject: TaskActionSubject, full: boolean): TaskActionPin | TaskActionBlock {
        let g;
        try {
            g = this.authority?.({ ...subject });
        } catch {
            return 'grant_required';
        }
        if (
            !g ||
            g.source !== 'board' ||
            g.kind !== 'task_action' ||
            !id(g.id) ||
            g.binding !== subject.binding ||
            (full && g.full !== true)
        )
            return 'grant_required';
        const now = Date.now();
        if (
            !Number.isSafeInteger(g.createdAt) ||
            g.createdAt < 0 ||
            !Number.isSafeInteger(g.expiresAt) ||
            now < g.createdAt ||
            now >= g.expiresAt ||
            g.state === 'expired'
        )
            return 'grant_expired';
        if (g.state !== 'approved') return 'grant_revoked';
        return { subject, grantId: g.id, expiresAt: g.expiresAt };
    }

    // The eligibility check also runs when a slot opens. Do not call refresh(),
    // confirm login, consume a reset, or infer that a timed-out write never ran.
    private guard(
        t: Task,
        a: Assignment,
        action: TaskAction['action'],
        row?: RecoveryIntent,
    ): TaskActionBlock | undefined {
        const s = this.s,
            r = current(a);
        if (t.halted) return 'halted';
        if (a.doneBy || done(a) || stageFinished(t)) return 'closed';
        if (r?.stopRequested) return 'manual_stop';
        const th = r?.thread ? s.thread(r.thread) : undefined;
        if (action === 'stop') {
            if (a.recovery && r?.status !== 'running') return;
            const run = th && s.active.get(th.id);
            if (
                !run ||
                !run.localTurn ||
                run.thread !== th ||
                run.n.ended ||
                run.cancel ||
                run.backgroundAuto ||
                r?.status !== 'running' ||
                run.localTurn !== r.turns.at(-1)
            )
                return 'not_running';
            return;
        }
        if (!r || !row || r.status === 'superseded') return 'not_recoverable';
        if (a.reviewsKey || r.status === 'completed') return 'review';
        if (r.status === 'running') return 'busy';
        let resolvedHandoff: string | undefined;
        if (r.status === 'stopped' && r.errorMsg?.code === 'scope.pending') {
            const wait = s.tasks.scope.endedWait(t, a, row);
            if (!wait) return 'unknown_progress';
            if (wait.request.state === 'pending' || wait.request.state === 'invalid') return 'scope';
            if (wait.request.state === 'forwarded' && wait.request.owner) resolvedHandoff = wait.request.id;
        } else if (r.status === 'stopped')
            return r.errorMsg?.code === 'appClosed' ? 'unknown_progress' : 'manual_stop';
        if (row.blocked) return row.blocked;
        if (
            row.progress === 'unknown' ||
            (th &&
                s
                    .work(th.id)
                    .some(w => r.turns.includes(w.turnId) && (w.status === 'lost' || w.status === 'unknown')))
        )
            return 'unknown_progress';
        if (th && (s.checkpoints.exclusive.has(workspaceKey(s.db.state, th)) || th.resetOnce)) return 'busy';
        if (a.isolate && a.worktree?.state !== 'active') return 'not_recoverable';
        if (blockers(t, a).length) return 'dependencies';
        if (
            s.limits.exhausted(t, a) ||
            (th &&
                s.db.logs[th.id]?.some(
                    e => e.turnId === row.turn && e.kind === 'turn.ended' && e.data.reason === 'budget',
                ))
        )
            return 'budget';
        if (
            t.scopeRequests?.some(
                q =>
                    q.assignment === a.id &&
                    q.attempt === r.id &&
                    (['pending', 'approved', 'preauthorized'].includes(q.state) ||
                        (q.state === 'forwarded' && q.id !== resolvedHandoff)),
            )
        )
            return 'scope';
        if (action === 'continue' && !th?.remote) return 'no_session';
        if (action === 'relay' && (!th || a.collaboration || row.after.island === a.island))
            return 'capability';
        if (
            r.status === 'paused' &&
            (action === 'retry' ||
                !th ||
                !s.limits.waiting(th) ||
                s.limits.last(th)?.turnId !== row.turn ||
                th.resumeHold?.turn === row.turn ||
                (s.db.logs[th.id] ?? []).filter(
                    e =>
                        e.kind === 'message.done' &&
                        e.data.auto === 'resume' &&
                        e.at > Date.now() - 86_400_000,
                ).length >= 3)
        )
            return 'quota';
        const o = row.after,
            i = s.island(o.island);
        if (
            (th?.workerAccess && th.workerAccess !== o.permission) ||
            o.permission !== a.permission ||
            o.mode ||
            (th && th.options.mode === 'plan')
        )
            return 'permission';
        if (
            !o.model ||
            (!o.effort && i.effort) ||
            o.budget === undefined ||
            s.models[i.id]?.filter(m => m.model === o.model).length !== 1
        )
            return 'capability';
        if (s.limits.executionHeld(i.id, o.model)) return 'quota';
    }

    // Include changes that do not advance the plan editor, especially another
    // turn on the SAME attempt. Slot counts do not invalidate a reviewed queue.
    private binding(
        t: Task,
        a: Assignment,
        row: RecoveryIntent | undefined,
        digest: string,
        coordinatorTurn: string,
    ) {
        const s = this.s,
            r = current(a),
            th = r?.thread ? s.thread(r.thread) : undefined;
        const catalog = row && checkedRoute(s, row.after, requestsFast(s, t, a, row) ? true : undefined);
        const wait = r?.errorMsg?.code === 'scope.pending' && s.tasks.scope.lastRequest(t, a, r);
        return fingerprint(
            digest,
            JSON.stringify([
                this.session,
                coordinatorTurn,
                t.id,
                t.project,
                t.coordinator,
                t.planRevision ?? 0,
                scopeRevision(t),
                t.descriptionRevision,
                t.title,
                t.goal,
                t.budget,
                t.codexFast,
                s.db.settings.budgetAction,
                s.tasks.root(t),
                a.id,
                a.round,
                a.key,
                a.title,
                a.gate,
                a.isolate,
                a.worktree,
                a.fast,
                a.collaboration,
                r?.id,
                r?.thread,
                r?.turns.at(-1),
                r?.reviewVersion,
                r?.status,
                r?.failure,
                ...(wait ? [[wait.id, wait.state, wait.owner, wait.expiresAt]] : []),
                th?.options,
                th?.remote,
                th?.workerAccess,
                catalog,
                a.dependsOn.map(key => {
                    const p = t.assignments.find(x => x.key === key);
                    return [
                        key,
                        p?.id,
                        p && current(p)?.id,
                        p && current(p)?.turns.at(-1),
                        p && current(p)?.reviewVersion,
                    ];
                }),
                row ? s.tasks.recovery.revision(t, a, row) : [a.recovery?.revision, a.recovery?.stale],
            ]),
        );
    }

    private select(
        t: Task,
        x: TaskAction,
        plan: Pick<Plan, 'thread' | 'turn' | 'digest'>,
        requestKey: string,
        affected: ReturnType<typeof impact>,
    ): Selection {
        const { assignment, action, attempt } = x;
        const a = t.assignments.find(a => a.id === assignment && a.task === t.id);
        const view: TaskActionView = {
            assignment,
            attempt,
            action,
            turn: null,
            status: 'unavailable',
            preserves: [],
            risks: [],
            affectedKeys: [],
            blockedBy: [],
        };
        if (!a || t.assignments.filter(b => b.id === assignment).length !== 1)
            return { view: { ...view, blocked: 'not_found' } };
        const r = current(a);
        if ((r?.id ?? null) !== attempt) return { view: { ...view, blocked: 'stale_attempt' } };
        try {
            if (r?.thread) check(assignmentIdentity(this.s, this.s.thread(r.thread)).a === a);
        } catch {
            return { view: { ...view, blocked: 'stale_attempt' } };
        }
        view.turn = r?.turns.at(-1) ?? null;
        view.status = status(t, a);
        view.affectedKeys = affected(a.key);
        view.blockedBy = blockers(t, a).map(publicText);
        view.preserves = [
            'history',
            'files',
            'dependencies',
            'deliverables',
            'gate',
            'budget',
            'write_scope',
        ];
        if (action === 'continue') view.preserves.push('conversation');
        if (action === 'relay')
            view.risks.push('cross_island', 'handoff_summary', 'source_readable', 'new_conversation');
        if (action === 'retry') view.risks.push('new_conversation', 'repeat_work');
        if (action === 'stop') view.risks.push(a.recovery ? 'cancel_queue' : 'interrupt_not_rollback');
        if (action !== 'stop' && !taskSlots(t).available) view.risks.push('waiting_slot');
        let row: RecoveryIntent | undefined;
        try {
            if (action !== 'stop') {
                if (a.recovery) return { view: { ...view, blocked: 'already_queued' } };
                const request =
                    x.action === 'relay'
                        ? { island: a.island, target: x.target, model: x.model, effort: x.effort }
                        : { island: a.island, assignments: [a.id] };
                row = {
                    ...this.s.tasks.recovery.describe(t, a, r?.failure?.reason ?? 'work', request),
                    action:
                        action === 'retry'
                            ? 'redispatch'
                            : action === 'relay'
                              ? 'relay'
                              : r?.status === 'paused'
                                ? 'resume'
                                : 'continue',
                };
                view.next = row.action;
                view.before = route(row.before);
                view.after = route(row.after);
                if (
                    x.action === 'relay' &&
                    ((!x.model && row.before.model !== row.after.model) ||
                        (!x.effort && row.before.effort !== row.after.effort))
                )
                    row.blocked = 'capability';
                if (row.before.model !== row.after.model) view.risks.push('model_change');
                else view.preserves.push('model');
                if (row.before.effort !== row.after.effort) view.risks.push('effort_change');
                else view.preserves.push('effort');
                if (row.before.access === row.after.access) view.preserves.push('access');
                if (requestsFast(this.s, t, a, row)) view.risks.push('fast');
                if (row.after.permission === 'full') view.risks.push(row.after.access);
                if (row.progress === 'unknown') view.risks.push('unknown_progress');
            }
            view.blocked = this.guard(t, a, action, row);
            if (view.blocked) return { view };
            const subject: TaskActionSubject = {
                task: t.id,
                revision: t.planRevision ?? 0,
                scopeRevision: scopeRevision(t),
                coordinator: plan.thread,
                coordinatorTurn: plan.turn,
                requestKey,
                assignment,
                attempt,
                turn: view.turn,
                action,
                binding: this.binding(t, a, row, plan.digest, plan.turn),
            };
            return { view, assignment: a, row, subject };
        } catch {
            return { view: { ...view, blocked: 'capability' } };
        }
    }

    preview(th: Thread, turn: string, x: TaskActionRequest): TaskActionPreview {
        validate(x, false);
        const t = this.owner(th, turn, x);
        check(x.revision === (t.planRevision ?? 0), 'stale_revision');
        const key = fingerprint(th.id, x.requestId);
        check(
            !record(th, key) && !t.authority?.some(g => g.receipts.some(r => r.key === key)),
            'request_reused',
        );
        const token = uuid(),
            at = Date.now();
        const plan = { task: t.id, thread: th.id, turn, digest: digest(th, x, token), at };
        const affected = impact(t);
        const rows = x.rows.map(r => this.select(t, r, plan, key, affected));
        if (this.plans.size >= 32) this.plans.delete(this.plans.keys().next().value!);
        this.plans.set(token, { ...plan, bindings: rows.map(r => r.subject?.binding) });
        return {
            task: t.id,
            revision: x.revision,
            token,
            expiresAt: at + previewLife,
            dispatched: false,
            requiresBoardGrant: true,
            rows: rows.map(({ view, subject }) => ({ ...view, subject: subject && { ...subject } })),
        };
    }

    // Invoked synchronously by TaskRecovery.ready at the launch boundary.
    ready(t: Task, a: Assignment, q: RecoveryQueue) {
        const { subject, grantId, expiresAt } = q.command!;
        const th = this.s.thread(subject.coordinator);
        const entry = record(th, subject.requestKey);
        const attempt = current(a);
        if (
            !entry ||
            entry.task !== t.id ||
            t.coordinator?.thread !== th.id ||
            th.task !== t.id ||
            th.externalOrigin ||
            pendingDelivery(this.s.db.state, th.id) ||
            (attempt?.thread && assignmentIdentity(this.s, this.s.thread(attempt.thread)).a !== a) ||
            taskAccess(this.s, th) !== 'write' ||
            !entry.recovery.rows.some(
                r =>
                    r.assignment === a.id &&
                    r.attempt === subject.attempt &&
                    r.admission === 'queued' &&
                    r.action === subject.action &&
                    r.next === q.row.action,
            ) ||
            subject.task !== t.id ||
            subject.assignment !== a.id ||
            subject.attempt !== attempt?.id ||
            subject.turn !== (attempt?.turns.at(-1) ?? null) ||
            subject.revision !== (t.planRevision ?? 0) ||
            subject.scopeRevision !== scopeRevision(t) ||
            this.guard(t, a, subject.action, q.row) ||
            this.binding(t, a, q.row, entry.digest, subject.coordinatorTurn) !== subject.binding
        )
            return false;
        const pin = this.grant(subject, q.row.after.permission === 'full');
        return typeof pin !== 'string' && pin.grantId === grantId && pin.expiresAt === expiresAt;
    }

    receipt(t: Task, th: Thread, key: string) {
        const entry = record(th, key);
        check(entry && entry.task === t.id, 'receipt_not_found');
        return this.result(t, entry, true);
    }

    // The original binding was checked immediately before launch. The attempt
    // has changed by the time the provider finishes starting, but its grant must not.
    checkPin(pin: TaskActionPin, full: boolean) {
        const fresh = this.grant(pin.subject, full);
        return (
            typeof fresh !== 'string' && fresh.grantId === pin.grantId && fresh.expiresAt === pin.expiresAt
        );
    }

    private result(t: Task, entry: RecordEntry, replay: boolean, committed = true): TaskActionResult {
        return {
            task: t.id,
            revision: entry.revision,
            currentRevision: t.planRevision ?? 0,
            receipt: committed ? entry.key : null,
            replay,
            at: entry.recovery.at,
            rows: entry.recovery.rows.map(row => {
                const a = t.assignments.find(a => a.id === row.assignment);
                const r = a && current(a);
                const startedTurn =
                    !replay && row.admission === 'queued' && r && r.id !== row.attempt && r.kind === row.next
                        ? r.startTurn
                        : undefined;
                return {
                    ...structuredClone(row),
                    currentAttempt: r?.id ?? null,
                    currentStatus: a ? status(t, a) : null,
                    queued:
                        !!a?.recovery &&
                        !a.recovery.stale &&
                        a.recovery.command?.subject.requestKey === entry.key,
                    started: !!startedTurn,
                    startedTurn: startedTurn ?? null,
                };
            }),
        };
    }

    async confirm(th: Thread, turn: string, x: TaskActionConfirmation): Promise<TaskActionResult> {
        validate(x, true);
        check(id(x.token), 'invalid_action');
        const t = this.owner(th, turn, x);
        const key = fingerprint(th.id, x.requestId),
            hash = digest(th, x, x.token);
        const prior = record(th, key);
        if (prior) {
            check(prior.task === t.id && prior.digest === hash, 'request_reused');
            return this.result(t, prior, true);
        }
        check(!t.authority?.some(g => g.receipts.some(r => r.key === key)), 'request_reused');
        const plan = this.plans.get(x.token),
            now = Date.now();
        check(
            plan &&
                plan.thread === th.id &&
                plan.turn === turn &&
                plan.digest === hash &&
                now >= plan.at &&
                now < plan.at + previewLife,
            'stale_preview',
        );
        check((t.planRevision ?? 0) === x.revision, 'stale_revision');
        this.plans.delete(x.token);
        const affected = impact(t);
        const selected = x.rows.map((r, index) => {
            const item = this.select(t, r, plan, key, affected);
            if (item.subject) {
                if (item.subject.binding !== plan.bindings[index]) item.view.blocked = 'stale_preview';
                else {
                    const pin = this.grant(item.subject, item.row?.after.permission === 'full');
                    if (typeof pin === 'string') item.view.blocked = pin;
                    else item.pin = pin;
                }
            }
            return item;
        });
        const entry: RecordEntry = {
            key,
            digest: hash,
            task: t.id,
            revision: x.revision,
            submitted: true,
            recovery: {
                at: now,
                rows: selected.map(({ view, pin }) => ({
                    ...view,
                    ...(pin && { grantId: pin.grantId }),
                    admission: !pin ? 'blocked' : view.action === 'stop' ? 'stop_requested' : 'queued',
                })),
            },
        };
        const admitted = selected.filter(item => item.pin);
        if (!admitted.length) return this.result(t, entry, false, false);
        const previous = th.taskRequests;
        th.taskRequests = [...(previous ?? []), entry];
        const first = admitted[0];
        if (first.view.action === 'stop') {
            const a = first.assignment!,
                r = current(a);
            // Commit the request before even entering the interrupt path. A
            // thrown adapter or a lost response never permits a second stop.
            try {
                this.s.db.save();
            } catch {
                if (previous) th.taskRequests = previous;
                else delete th.taskRequests;
                throw Error('save_failed');
            }
            try {
                await this.s.tasks.command({
                    op: 'action',
                    task: t.id,
                    assignment: a.id,
                    action: 'stop',
                    expected: r && { attempt: r.id, turn: r.turns.at(-1), version: r.reviewVersion },
                });
            } catch {
                throw Error('stop_unconfirmed');
            }
        } else {
            try {
                for (const { assignment, row, pin } of admitted)
                    this.s.tasks.recovery.stage(t, assignment!, row!, pin);
                this.s.db.save();
            } catch {
                for (const { assignment } of admitted)
                    if (assignment?.recovery?.command?.subject.requestKey === key) delete assignment.recovery;
                if (previous) th.taskRequests = previous;
                else delete th.taskRequests;
                throw Error('save_failed');
            }
            this.s.changed();
            this.s.tasks.advance(t);
        }
        return this.result(t, entry, false);
    }
}
