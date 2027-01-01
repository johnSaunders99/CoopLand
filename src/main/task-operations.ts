import type {
    OperationDecision,
    TaskActionPreview,
    TaskActionRequest,
    TaskActionConfirmation,
    TaskActionSubject,
} from '../shared/task-actions';
import { exactGrantPath, type AuthorityPolicy } from '../shared/task-authority';
import { planConfig, planInput } from '../shared/task-plan-blocks';
import { pendingDelivery } from '../shared/thread-lock';
import {
    current,
    blockers,
    overlaps,
    signature,
    status,
    type Assignment,
    type Input,
    type Task,
} from '../shared/tasks';
import type { Thread } from '../shared/types';
import { validCap } from '../shared/quota';

import { publicValue, validate } from './collab-mcp';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { BoardSaveError, check, id, uuid } from './store';
import { boardVersion, checkedRoute, planVersion, type AuthorityProposal } from './task-changes';
import { requireBatch, wireChecks } from './task-preflight';
import { taskSlots } from './task-observation';
import { reservesWriteScope } from './task-scope';
import { formalOwner, taskAccess, type DraftReceipt } from './task-tools';
import type { TaskActionGrant } from './task-actions';
import { checkGrantCaller, grantWorkspace, reportedUsage } from './task-authority';

export interface RoundCommit {
    source: Thread;
    turn: string;
    key: string;
    digest: string;
    grant: string;
    proposal: AuthorityProposal;
    stage: (actual: AuthorityProposal) => void;
}

type RoundRequest = {
    task: string;
    revision: number;
    requestId: string;
    assignments: Input[];
    token?: string;
};
type Window = {
    task: string;
    revision: number;
    coordinator: string;
    turn: string;
    token: string;
    expiresAt: number;
    createdAt: number;
    tick: number;
    key: string;
    grant?: string;
    selected?: string[];
} & (
    | { kind: 'actions'; rows: TaskActionPreview['rows'] }
    | {
          kind: 'round';
          rows: Input[];
          fast: boolean[];
          policy: AuthorityPolicy;
          version: string;
          previous: string | null;
          workspace: string;
      }
);

const lifetime = 300000;
const only = (x: object, keys: string[]) => Object.keys(x).every(k => keys.includes(k));

// No grant survives process restart. Saved board receipts and GRANT charges
// are audit evidence, never a way to reconstruct this in-memory capability.
export class TaskOperations {
    private windows = new Map<string, Window>();
    constructor(
        private s: Service,
        private mainFrame: () => object | null | undefined,
    ) {
        s.tasks.recovery.actions.setAuthority(subject => this.actionGrant(subject));
    }
    private live(w: Window) {
        const now = Date.now(),
            elapsed = performance.now() - w.tick;
        const run = this.s.active.get(w.coordinator);
        if (
            !run ||
            now < w.createdAt ||
            now >= w.expiresAt ||
            elapsed < 0 ||
            elapsed >= w.expiresAt - w.createdAt
        )
            return false;
        try {
            checkGrantCaller(this.s, run.thread, w.turn, w);
            const owner = formalOwner(this.s, run.thread);
            return (
                owner?.id === w.task &&
                owner.coordinator?.options.permission === 'ask' &&
                !owner.coordinator.planning &&
                run.thread.options.permission === 'ask' &&
                !pendingDelivery(this.s.db.state, w.coordinator)
            );
        } catch {
            return false;
        }
    }
    private remember(w: Window) {
        for (const [token, old] of this.windows) if (!this.live(old)) this.windows.delete(token);
        check(this.windows.size < 32 && this.live(w), 'preview_unavailable');
        this.windows.set(w.token, structuredClone(w));
    }
    forget(thread: string, turn?: string) {
        for (const w of this.windows.values())
            if (w.coordinator === thread && (!turn || w.turn === turn)) this.windows.delete(w.token);
    }
    // Only for the host's trusted window. The wire never receives a grant
    // command, policy, row bindings, or a way to change the reviewed payload.
    pending(task: string) {
        return structuredClone([...this.windows.values()].filter(w => w.task === task && this.live(w)));
    }
    command(frame: object, c: OperationDecision) {
        check(
            frame && typeof frame === 'object' && frame === this.mainFrame() && !this.s.closing,
            'board_only',
        );
        const t = this.s.tasks.task(c.task);
        if (c.action === 'revoke') {
            check(only(c, ['action', 'task', 'grant']) && id(c.grant), 'invalid_decision');
            const w = [...this.windows.values()].find(w => w.grant === c.grant && w.task === t.id);
            check(w, 'stale_grant');
            this.windows.delete(w.token);
            if (w.kind === 'round' && t.authority?.at(-1)?.id === c.grant && !t.authority.at(-1)?.closed)
                this.s.authority.command(frame, { action: 'revoke', task: t.id, grant: c.grant });
            return;
        }
        check(
            c.action === 'allow' &&
                only(c, ['action', 'task', 'revision', 'token', 'confirmed', 'assignments']) &&
                c.confirmed === true &&
                id(c.token),
            'invalid_decision',
        );
        const w = this.windows.get(c.token);
        check(
            w &&
                !w.grant &&
                w.task === t.id &&
                w.revision === c.revision &&
                w.revision === (t.planRevision ?? 0) &&
                !t.halted &&
                !t.coordinator?.planning &&
                this.live(w) &&
                !this.s.thread(w.coordinator).taskRequests?.some(r => r.key === w.key),
            'stale_preview',
        );
        if (w.kind === 'actions') {
            const ids = c.assignments;
            check(
                Array.isArray(ids) &&
                    ids.length > 0 &&
                    ids.length <= w.rows.length &&
                    new Set(ids).size === ids.length &&
                    ids.every(id =>
                        w.rows.some(
                            r =>
                                r.assignment === id &&
                                r.subject &&
                                !r.blocked &&
                                r.after?.permission !== 'full',
                        ),
                    ),
                'invalid_selection',
            );
            const recoveries = w.rows.filter(row => ids.includes(row.assignment) && row.action !== 'stop');
            if (recoveries.length) {
                const rows = recoveries.map(row => this.s.tasks.assignment(t, row.assignment));
                check(
                    this.s.db.settings.budgetAction === 'stop' &&
                        rows.every(a => a.budget && validCap(a.budget)),
                    'task_budget',
                );
                check(
                    !rows.some(a => this.conflict(t, a) || rows.some(b => b !== a && overlaps(a, b).length)),
                    'write_conflict',
                );
                const used = reportedUsage(this.s, t, w.turn);
                check(t.budget == null || used < t.budget, 'task_budget');
            }
            w.selected = [...ids];
            w.grant = uuid();
        } else {
            check(
                c.assignments === undefined &&
                    this.version(t, w.rows) === w.version &&
                    this.workspace(t, w.policy) === w.workspace,
                'stale_preview',
            );
            requireBatch(this.s, t, w.rows);
            this.s.authority.recover(t);
            w.grant = this.s.authority.command(frame, {
                action: 'grant',
                confirmed: true,
                task: t.id,
                coordinator: w.coordinator,
                project: t.project,
                revision: w.revision,
                previous: w.previous,
                policy: w.policy,
            });
        }
        return w.grant;
    }
    private actionGrant(subject: Readonly<TaskActionSubject>): TaskActionGrant | undefined {
        for (const w of this.windows.values()) {
            if (
                w.kind !== 'actions' ||
                !w.grant ||
                w.task !== subject.task ||
                w.key !== subject.requestKey ||
                !w.selected?.includes(subject.assignment) ||
                !w.rows.some(r => r.subject?.binding === subject.binding)
            )
                continue;
            if (!this.live(w)) {
                this.windows.delete(w.token);
                return;
            }
            return {
                kind: 'task_action',
                source: 'board',
                id: w.grant,
                state: 'approved',
                binding: subject.binding,
                createdAt: w.createdAt,
                expiresAt: w.expiresAt,
            };
        }
    }
    private version(t: Task, rows: Input[]) {
        return fingerprint(
            t.id,
            JSON.stringify([
                boardVersion(this.s, t),
                signature(t),
                t.coordinator,
                t.maxParallel,
                t.autoDispatch,
                t.goal,
                t.title,
                this.s.db.settings.budgetAction,
                planVersion(rows),
                rows.map(r => [
                    checkedRoute(this.s, r, r.fast),
                    planConfig({ settings: this.s.db.settings, models: this.s.models }, t, r),
                ]),
            ]),
        );
    }
    private workspace(t: Task, policy: AuthorityPolicy) {
        return fingerprint(t.id, JSON.stringify(grantWorkspace(this.s.tasks.root(t), policy)));
    }

    private policy(t: Task, rows: Input[], expiresAt: number): AuthorityPolicy {
        const s = this.s;
        check(
            t.autoDispatch &&
                s.db.settings.budgetAction === 'stop' &&
                taskSlots(t).available >= rows.length &&
                !t.assignments.some(a => a.recovery || (!current(a) && !a.doneBy)),
            'board_busy',
        );
        const routes = new Map<string, { island: string; model: string }>();
        let maxTokens = 0;
        for (const row of rows) {
            check(
                row.model &&
                    row.effort &&
                    row.budget &&
                    validCap(row.budget) &&
                    row.gate === 'review' &&
                    !row.isolate &&
                    (row.permission === 'ask'
                        ? row.writeScope.length
                        : row.permission === 'read' && !row.writeScope.length) &&
                    [...row.writeScope, ...row.deliverables].every(p => exactGrantPath(p)),
                'scope_denied',
            );
            check(
                row.dependsOn.every(k =>
                    t.assignments.some(
                        a =>
                            a.key === k &&
                            status(t, a) === 'done' &&
                            (!a.isolate || a.worktree?.state !== 'active'),
                    ),
                ),
                'dependencies',
            );
            check(
                !rows.some(x => x !== row && overlaps(x, row).length) && !this.conflict(t, row),
                'write_conflict',
            );
            routes.set(JSON.stringify([row.island, row.model]), { island: row.island, model: row.model });
            maxTokens += row.budget;
        }
        const writeScope = [...new Set(rows.flatMap(r => [...r.writeScope, ...r.deliverables]))];
        check(writeScope.length && writeScope.length <= 256 && validCap(maxTokens), 'invalid_policy');
        return {
            tools: ['append_task_round'],
            writeScope,
            routes: [...routes.values()],
            expiresAt,
            maxTokens,
            maxRounds: 1,
            maxParallel: t.maxParallel,
        };
    }

    private conflict(t: Task, row: Input) {
        if (row.permission === 'read') return false;
        const s = this.s,
            now = Date.now();
        return s.tasks.tasks.some(
            other =>
                other.project === t.project &&
                other.phase === 'active' &&
                other.assignments.some(a => {
                    if (a === row || !reservesWriteScope(s, other, a)) return false;
                    if (!a.writeScope.length || !row.writeScope.length || overlaps(row, a).length)
                        return true;
                    const revision =
                        other.scopeDraft?.editor === (other.planRevision ?? 0)
                            ? other.scopeDraft.base
                            : (other.planRevision ?? 0);
                    return (
                        other.scopeRequests?.some(
                            q =>
                                q.assignment === a.id &&
                                q.state === 'approved' &&
                                q.expiresAt > now &&
                                q.revision === revision &&
                                overlaps(row, { ...a, writeScope: q.paths }).length,
                        ) ?? false
                    );
                }),
        );
    }

    // Shared final checks at launch and at the provider write boundary. No
    // polling, scheduler changes, quota refresh, or fallback to an unpinned route.
    allowed(t: Task, a: Assignment, model: string, grant?: string) {
        const s = this.s;
        if (grant) {
            const w = [...this.windows.values()].find(x => x.grant === grant);
            const g = t.authority?.at(-1);
            if (
                !w ||
                w.kind !== 'round' ||
                !this.live(w) ||
                w.task !== t.id ||
                w.revision + 1 !== t.planRevision ||
                !g ||
                g.id !== grant ||
                g.closed ||
                !g.receipts.some(r => r.key === w.key && r.state === 'consumed') ||
                this.workspace(t, w.policy) !== w.workspace ||
                JSON.stringify(g.policy) !== JSON.stringify(w.policy) ||
                !w.rows.some(
                    (x, index) =>
                        planVersion([x]) === planVersion([a]) &&
                        w.fast[index] ===
                            planConfig({ settings: s.db.settings, models: s.models }, t, a).fast,
                ) ||
                !s
                    .thread(w.coordinator)
                    .taskRequests?.some(
                        (r: DraftReceipt) => r.key === w.key && r.execution?.assignments.includes(a.id),
                    )
            )
                return false;
        }
        return (
            !s.closing &&
            t.phase === 'active' &&
            !t.halted &&
            !blockers(t, a).length &&
            !this.conflict(t, a) &&
            t.assignments.includes(a) &&
            taskSlots(t).running <= t.maxParallel &&
            s.db.settings.budgetAction === 'stop' &&
            (!t.budget || s.limits.totals(t) < t.budget) &&
            (!a.budget || s.limits.totals(t, a) < a.budget) &&
            !s.limits.executionHeld(a.island, model)
        );
    }
    receipt(t: Task, th: Thread, key: string, replay = true) {
        const r: DraftReceipt | undefined = th.taskRequests?.find(x => x.key === key);
        if (
            !r &&
            t.authority?.some(
                g => g.coordinator === th.id && g.receipts.some(x => x.key === key && x.state !== 'released'),
            )
        )
            return {
                task: t.id,
                receipt: key,
                state: 'uncertain',
                replay: true,
                doNotRetryAutomatically: true,
            };
        check(r && r.task === t.id, 'receipt_not_found');
        if (r.recovery) return this.s.tasks.recovery.actions.receipt(t, th, key);
        const base = {
            task: t.id,
            revision: r.revision,
            currentRevision: t.planRevision ?? 0,
            receipt: key,
            replay,
        };
        if (!r.execution)
            return { ...base, state: r.state ?? (r.submitted ? 'submitted' : 'draft'), dispatched: false };
        return {
            ...base,
            operation: 'execute_task_round',
            state: 'applied',
            ...r.execution,
            rows: r.execution.assignments.map(assignment => {
                const a = t.assignments.find(x => x.id === assignment);
                const first = a?.attempts[0];
                return {
                    assignment,
                    currentStatus: a ? status(t, a) : null,
                    currentAttempt: (a && current(a)?.id) || null,
                    started: !replay && !!first?.startTurn,
                    startedTurn: !replay ? (first?.startTurn ?? null) : null,
                };
            }),
        };
    }
    call(t: Task, th: Thread, turn: string, name: string, args: unknown) {
        validate('coopland_' + name, args);
        const s = this.s,
            run = s.active.get(th.id);
        check(
            run?.localTurn === turn &&
                run.dispatching &&
                !run.cancel &&
                !run.n.ended &&
                run.options.permission === 'ask' &&
                taskAccess(s, th) === 'write' &&
                formalOwner(s, th) === t &&
                !s.collab.coordinationTurns.has(run) &&
                !s.collab.delegations.reservations(th.id) &&
                !pendingDelivery(s.db.state, th.id) &&
                !t.coordinator?.planning,
            'coordinator_required',
        );
        const x = args as TaskActionRequest | RoundRequest;
        const key = fingerprint(th.id, x.requestId),
            now = Date.now();
        check(x.task === t.id && !s.council.grants.requests.some(r => r.key === key), 'request_reused');
        const entry: DraftReceipt | undefined = th.taskRequests?.find(r => r.key === key);
        const window = {
            task: t.id,
            revision: x.revision,
            coordinator: th.id,
            turn,
            createdAt: now,
            tick: performance.now(),
            key,
        };
        if ('rows' in x) {
            const actions = s.tasks.recovery.actions;
            if (name === 'execute_task_actions') {
                const request = x as TaskActionConfirmation;
                return actions.confirm(th, turn, request).then(result => {
                    if (!result.receipt) this.windows.delete(request.token);
                    return result;
                });
            }
            const p = actions.preview(th, turn, x);
            this.remember({
                ...window,
                kind: 'actions',
                token: p.token,
                expiresAt: p.expiresAt,
                rows: p.rows,
            });
            return { ...p, rows: p.rows.map(({ subject, ...row }) => row) };
        }
        const digest = fingerprint(
            th.id,
            JSON.stringify(['execute_task_round', t.id, x.revision, x.token, x.assignments.map(planInput)]),
        );
        if (entry) {
            check(entry.execution && entry.digest === digest && entry.task === t.id, 'request_reused');
            return this.receipt(t, th, key);
        }
        check(!t.authority?.some(g => g.receipts.some(r => r.key === key)), 'request_reused');
        check(x.revision === (t.planRevision ?? 0), 'stale_revision');
        const rows = x.assignments.map(planInput);
        for (const row of rows) if (row.isolate === false) delete row.isolate;
        check(publicValue([t.title, t.goal, rows]), 'sensitive_argument');
        const preview = s.tasks.writeToolPlan(
            th,
            turn,
            { task: t.id, revision: x.revision, requestId: x.requestId, assignments: rows, preview: true },
            key,
            digest,
        );
        const policy = this.policy(t, rows, now + lifetime),
            version = this.version(t, rows);
        if (name === 'task_round_preview') {
            const token = uuid(),
                expiresAt = policy.expiresAt;
            this.remember({
                ...window,
                kind: 'round',
                token,
                expiresAt,
                rows,
                fast: rows.map(r => planConfig({ settings: s.db.settings, models: s.models }, t, r).fast),
                policy,
                version,
                previous: t.authority?.at(-1)?.id ?? null,
                workspace: this.workspace(t, policy),
            });
            return {
                task: t.id,
                revision: x.revision,
                token,
                expiresAt,
                preflight: wireChecks(s, t, [...t.assignments, ...rows], t.assignments.length),
                keys: rows.map(r => r.key),
                maxTokens: policy.maxTokens,
                requiresBoardGrant: true,
                ...('preview' in preview &&
                    'routes' in preview.preview && { routes: preview.preview.routes }),
                dispatched: false,
            };
        }
        const w = x.token && this.windows.get(x.token);
        check(
            w &&
                w.kind === 'round' &&
                w.key === key &&
                w.turn === turn &&
                w.revision === x.revision &&
                w.task === t.id &&
                this.live(w),
            'stale_preview',
        );
        check(w.grant && t.authority?.at(-1)?.id === w.grant, 'grant_required');
        check(w.version === version, 'stale_preview');
        requireBatch(s, t, rows);
        const proposal: AuthorityProposal = {
            tool: 'append_task_round',
            task: t.id,
            revision: x.revision,
            requestId: x.requestId,
            rows,
        };
        try {
            const ticket = s.authority.reserve(th, turn, proposal);
            check(ticket.state === 'reserved', 'request_reused');
            s.tasks.executeRound(t, {
                source: th,
                turn,
                key,
                digest,
                grant: w.grant,
                proposal,
                stage: ticket.stage,
            });
        } catch (e) {
            if (!(e instanceof BoardSaveError)) throw e;
            // No retry on the same approval. A persisted reservation remains
            // uncertain; never release it just because the second write failed.
            this.windows.delete(w.token);
            throw Error('save_failed');
        }
        return this.receipt(t, th, key, false);
    }
}
