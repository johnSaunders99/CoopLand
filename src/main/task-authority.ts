import fs from 'node:fs';
import path from 'node:path';
import { modelEntry } from '../shared/agents';
import { supportsReadonly } from '../shared/collab';
import { grantLimits, type CouncilGrant } from '../shared/council-tools';
import type {
    PanelBatch,
    PanelCommand,
    PanelDecision,
    PanelLimits,
    PanelReview,
    PanelStatus,
} from '../shared/tasks';
import { ledger, tokenSum } from '../shared/ledger';
import { validCap } from '../shared/quota';

import {
    authorityTools,
    exactGrantPath,
    GRANT_KIND_UNAVAILABLE,
    type AuthorityCommand,
    type AuthorityPolicy,
    type AuthorityReceipt,
    type AuthorityStop,
    type TaskGrant,
} from '../shared/task-authority';
import { planInput } from '../shared/task-plan-blocks';
import { current, overlaps, taskThreadLog, validPlanModel, type Task } from '../shared/tasks';
import { pendingDelivery } from '../shared/thread-lock';
import { keys, type Thread } from '../shared/types';
import { publicText, taskPermission } from './collab-mcp';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check, id, saveBoard, uuid } from './store';
import { boardVersion, checkedRoute, checkAuthorityProposal, type AuthorityProposal } from './task-changes';
import { capabilities, evidence, type Environment } from '../shared/task-preflight';
import { inspect } from './task-preflight';
import { taskSlots } from './task-observation';
import { scopeRevision } from './task-scope';
import { formalOwner, taskAccess } from './task-tools';
import { taskExtras } from './task-reviews';

// Limits on this optional journal, not on ordinary board operations. Never evict
// an idempotency key to make a request runnable again.
const maxGrants = 32,
    maxReceipts = 128,
    reservationMs = 30_000;
const integer = (n: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
    Number.isSafeInteger(n) && n >= min && n <= max;
const unique = (xs: unknown[], max: number) =>
    Array.isArray(xs) && integer(xs.length, 1, max) && new Set(xs).size === xs.length;
const fields = (value: object, keys: string[], optional: string[] = []) =>
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    keys.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => keys.includes(k) || optional.includes(k));

// Registering an editor as a write tool must not also enable grant issuance or spending.
const grantable = (tool: AuthorityProposal['tool']) =>
    tool !== 'patch_task_round' &&
    authorityTools.includes(tool) &&
    taskPermission('coopland_' + tool) === 'write';

function checkPolicy(p: AuthorityPolicy, now: number, t: Task) {
    check(
        fields(p, ['tools', 'routes', 'writeScope', 'expiresAt', 'maxParallel', 'maxRounds', 'maxTokens']) &&
            integer(now) &&
            integer(p.expiresAt, now + 1, now + 3_600_000) &&
            integer(p.maxParallel, 1, 128) &&
            integer(t.maxParallel, p.maxParallel, 128) &&
            integer(p.maxRounds, 1, maxReceipts) &&
            integer(p.maxTokens) &&
            validCap(p.maxTokens) &&
            unique(p.tools, authorityTools.length) &&
            unique(p.writeScope, 256) &&
            Array.isArray(p.routes) &&
            integer(p.routes.length, 1, 128),
        'invalid_policy',
    );
    for (const tool of p.tools) check(grantable(tool), GRANT_KIND_UNAVAILABLE);
    for (const r of p.routes)
        check(
            fields(r, ['island', 'model']) &&
                id(r.island) &&
                validPlanModel(r.model) &&
                r.model.trim() &&
                publicText(r.model) === r.model,
            'invalid_route',
        );
    check(
        unique(
            p.routes.map(r => JSON.stringify([r.island, r.model])),
            128,
        ),
        'invalid_route',
    );
    for (const name of p.writeScope) check(exactGrantPath(name) && publicText(name) === name, 'invalid_path');
}

// Stricter than manual proposals: exact project files only. No extra roots,
// scratch directories, worktree aliases, junctions or multiply linked files.
export function grantWorkspace(root: string, policy: AuthorityPolicy) {
    const stat = fs.statSync(root, { bigint: true });
    check(
        stat.isDirectory() && path.isAbsolute(root) && !path.relative(root, fs.realpathSync.native(root)),
        'invalid_root',
    );
    for (const name of policy.writeScope) {
        let cursor = root;
        const parts = name.split('/');
        for (const [i, part] of parts.entries()) {
            cursor = path.join(cursor, part);
            const entry = fs.lstatSync(cursor, { throwIfNoEntry: false });
            if (!entry) break;
            check(
                !entry.isSymbolicLink() &&
                    !path.relative(cursor, fs.realpathSync.native(cursor)) &&
                    (i === parts.length - 1 ? entry.isFile() && entry.nlink === 1 : entry.isDirectory()),
                'invalid_path',
            );
        }
    }
    return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

function binding(s: Service, t: Task, coordinator: string, p: AuthorityPolicy) {
    const { state, settings } = s.db;
    const th = s.thread(coordinator),
        co = t.coordinator;
    check(
        state.tasks.filter(x => x.id === t.id).length === 1 &&
            s.tasks.task(t.id) === t &&
            state.projects.filter(x => x.id === t.project).length === 1 &&
            state.threads.filter(x => x.id === coordinator).length === 1 &&
            state.tasks.filter(x => x.coordinator?.thread === coordinator).length === 1 &&
            t.phase === 'active' &&
            t.assignments.length &&
            !t.halted &&
            !co?.planning &&
            co?.thread === coordinator &&
            co.island === th.island &&
            !th.externalOrigin &&
            th.role === 'coordinator' &&
            th.project === t.project &&
            th.task === t.id &&
            taskAccess(s, th) === 'write' &&
            !pendingDelivery(state, th.id) &&
            [th.options, co.options].every(o => o.permission === 'ask' && o.mode !== 'plan') &&
            integer(scopeRevision(t), 0, t.planRevision ?? 0) &&
            integer(t.planRevision ?? 0),
        'invalid_coordinator',
    );

    // Bind the resolved coordinator and each allowed pair, not a cross product of
    // islands and models. Only the fingerprint of the account/config goes to disk.
    const route = (island: string, model: string, effort = '') => {
        const i = s.island(island);
        check(settings.islands.filter(x => x.id === island).length === 1, 'invalid_route');
        const entry = modelEntry(i, s.models[island], model);
        check(entry && s.models[island].filter(m => m.model === entry.model).length === 1, 'invalid_route');
        return [checkedRoute(s, { island, model, effort }), i.turnBudget, i.defaultMode, entry.efforts];
    };
    return fingerprint(
        t.id,
        JSON.stringify([
            boardVersion(s, t),
            scopeRevision(t),
            t.maxParallel,
            t.goal,
            t.autoDispatch,
            settings.budgetAction,
            grantWorkspace(s.tasks.root(t), p),
            co,
            th.options,
            route(co.island, co.options.model, co.options.effort),
            p.routes.map(r => route(r.island, r.model)),
            t.assignments.map(a => {
                const r = current(a);
                return [
                    a.id,
                    r?.id,
                    r?.status,
                    r?.stopRequested,
                    r?.thread,
                    r?.turns.at(-1),
                    r?.reviewVersion,
                    a.doneBy,
                    a.worktree?.state,
                    a.recovery,
                ];
            }),
        ]),
    );
}

export function checkGrantCaller(
    s: Service,
    th: Thread,
    turn: string,
    g: Pick<TaskGrant, 'task' | 'coordinator'> & ({ id: string } | { token: string; grant?: string }),
) {
    // WIRE calls this on the host window at admission, launch and immediately
    // before sending. A shorter board deadline must not rely on renderer timers.
    s.authority.panel?.checkWindow(g);
    const run = s.active.get(th.id);
    check(
        th.id === g.coordinator &&
            th === s.thread(g.coordinator) &&
            id(turn) &&
            run &&
            run.thread === th &&
            run.localTurn === turn &&
            run.dispatching &&
            !run.n.ended &&
            !run.cancel &&
            !run.backgroundAuto &&
            !run.compact &&
            run.options.permission === 'ask' &&
            run.options.mode !== 'plan' &&
            !s.collab.coordinationTurns.has(run) &&
            !s.collab.delegations.reservations(th.id) &&
            taskAccess(s, th) === 'write',
        'invalid_caller',
    );
    const t = s.tasks.task(g.task),
        island = s.island(th.island);
    const model = (m: string) => modelEntry(island, s.models[th.island], m)?.model;
    const pinned = model(t.coordinator!.options.model);
    check(
        pinned &&
            model(run.options.model) === pinned &&
            model(th.options.model) === pinned &&
            run.cwd === s.tasks.root(t) &&
            run.island.provider === island.provider &&
            run.island.home === island.home &&
            run.island.exe === island.exe &&
            run.island.preset === island.preset &&
            JSON.stringify(run.island.args) === JSON.stringify(island.args),
        'invalid_caller',
    );
}

function identify(th: Thread, p: AuthorityProposal) {
    const extra =
        p.tool === 'update_assignment'
            ? ['assignment', 'fast']
            : p.tool === 'patch_task_round'
              ? ['patchDigest']
              : [];
    check(authorityTools.includes(p.tool), GRANT_KIND_UNAVAILABLE);
    check(
        fields(p, ['tool', 'task', 'revision', 'requestId', 'rows'], extra) &&
            integer(p.revision, 0, Number.MAX_SAFE_INTEGER - 1) &&
            typeof p.requestId === 'string' &&
            p.requestId.trim() &&
            p.requestId.length <= 128 &&
            publicText(p.requestId) === p.requestId &&
            Array.isArray(p.rows) &&
            integer(p.rows.length, 1, 128),
        'invalid_proposal',
    );
    const rows = p.rows.map(row => {
        const input = planInput(row);
        check(
            fields(
                row,
                Object.keys(input).filter(
                    k => !['budget', 'model', 'isolate', 'requires', 'fast'].includes(k),
                ),
                ['budget', 'model', 'isolate', 'requires', 'fast'],
            ),
            'invalid_proposal',
        );
        return input;
    });
    return {
        key: fingerprint(th.id, p.requestId),
        digest: fingerprint(
            th.id,
            JSON.stringify([p.tool, p.task, p.revision, p.assignment, p.fast, p.patchDigest, rows]),
        ),
    };
}

// An absent journal or an unreported turn is not a zero. Match the task ledger's
// promotion boundary, and reject missing attempts even if a thread was removed.
export function reportedUsage(s: Service, t: Task, turn: string) {
    const totals = new Map<string, ReturnType<typeof ledger>>();
    let used = 0;
    for (const th of s.db.state.threads.filter(x => x.task === t.id)) {
        const rows = s.db.logs[th.id];
        check(rows && !totals.has(th.id), 'unknown_usage');
        const l = ledger(taskThreadLog(t, th.id, rows));
        check(
            !l.missing &&
                !l.estimated &&
                l.changes.every(e => e.kind !== 'turn.started' || (e.turnId && l.turns.has(e.turnId))),
            'unknown_usage',
        );
        for (const v of l.turns.values()) {
            const n = tokenSum(v);
            check(
                n !== undefined && integer(n) && keys.every(k => v[k] === undefined || integer(v[k])),
                'unknown_usage',
            );
            used += n;
        }
        totals.set(th.id, l);
    }
    check(totals.get(t.coordinator!.thread!)?.turns.has(turn) && integer(used), 'unknown_usage');
    for (const a of t.assignments)
        for (const r of a.attempts)
            check(
                r.turns.length && r.turns.every(id => totals.get(r.thread)?.turns.has(id)),
                'unknown_usage',
            );
    return used;
}

// No probe, refresh, fallback or reservation in the provider/scheduler. A proposal
// reserves the entire stated ceilings, not an invented estimate of future usage.
function charge(
    s: Service,
    t: Task,
    g: TaskGrant,
    p: AuthorityProposal,
    turn: string,
    now: number,
    own?: string,
) {
    const policy = g.policy;
    check(p.task === g.task && p.revision === (t.planRevision ?? 0), 'stale_revision');
    check(policy.tools.includes(p.tool) && grantable(p.tool), GRANT_KIND_UNAVAILABLE);
    const routes = checkAuthorityProposal(s, t, p);
    let tokens = 0;
    for (const row of p.rows) {
        check(
            routes.has(row.key) && policy.routes.some(r => r.island === row.island && r.model === row.model),
            'route_denied',
        );
        check(
            (row.permission === 'ask' || row.permission === 'read') &&
                row.gate === 'review' &&
                !row.isolate &&
                (row.permission === 'read' ? !row.writeScope.length : row.writeScope.length > 0) &&
                [...row.writeScope, ...row.deliverables].every(f => policy.writeScope.includes(f)),
            'scope_denied',
        );
        check(row.budget && validCap(row.budget), 'unknown_usage');
        tokens += row.budget;
        check(!s.limits.executionHeld(row.island, row.model, now), 'quota_unconfirmed');
    }
    const live = g.receipts.filter(r => r.key !== own && r.state !== 'released');
    const slots = p.rows.length;
    const running =
        taskSlots(t).running + live.reduce((n, r) => n + (r.state === 'reserved' ? r.slots : 0), 0);
    check(running + slots <= Math.min(t.maxParallel, policy.maxParallel), 'parallel_limit');
    check(live.length < policy.maxRounds, 'round_limit');
    const cost = tokens + live.reduce((n, r) => n + r.tokens, 0);
    check(integer(cost, 1, policy.maxTokens), 'token_limit');
    const used = reportedUsage(s, t, turn);
    check(t.budget == null || used + cost <= t.budget, 'task_budget');
    return { tokens, slots };
}

interface Observation {
    seal: string;
    wall: number;
    effective: number;
    tick: number;
    stop?: AuthorityStop;
}
const seal = (t: Task) => fingerprint(t.id, JSON.stringify(t.authority));
const clock = { now: () => Date.now(), tick: () => performance.now() };

// Never let a slow/frozen wall clock extend either deadline. Keep progress
// already seen on a faster clock too, rather than resampling the original TTL.
function deadline(live: Observation, g: TaskGrant, now: number, tick: number): AuthorityStop | undefined {
    if (live.stop) return live.stop;
    if (!integer(now) || now < live.wall || !Number.isFinite(tick) || tick < live.tick)
        return (live.stop = 'clock');
    live.effective = Math.max(now, live.effective + (tick - live.tick));
    live.wall = now;
    live.tick = tick;
    if (live.effective >= g.policy.expiresAt) return (live.stop = 'expired');
    if (g.receipts.some(r => r.state === 'reserved' && live.effective >= r.deadline))
        return (live.stop = 'timeout');
}

function close(g: TaskGrant, at: number, reason: AuthorityStop): TaskGrant {
    return {
        ...g,
        closed: { at, reason },
        receipts: g.receipts.map(r =>
            r.state === 'reserved' ? { ...r, state: 'uncertain', settledAt: at } : r,
        ),
    };
}

// One owner per Service. Only the main IPC host supplies the frame getter; the
// argument to command is event.senderFrame AFTER the normal URL/top-frame guard.
// Neither this API nor its one-shot closures belong in a model tool schema.
export class TaskAuthority {
    panel?: TaskPanel;
    attachPanel() {
        check(!this.panel);
        return (this.panel = new TaskPanel(this.s, this.mainFrame));
    }
    resetPanel() {
        for (const task of this.s.tasks.tasks) this.live.delete(task);
        this.panel?.reset();
    }
    private readonly live = new WeakMap<Task, Observation>();
    constructor(
        private s: Service,
        private mainFrame: () => object | null | undefined,
        private time = clock,
    ) {}

    private save(t: Task, next: TaskGrant[], observation?: Observation) {
        const previous = t.authority;
        t.authority = next;
        try {
            saveBoard(this.s.db);
        } catch (e) {
            if (previous) t.authority = previous;
            else delete t.authority;
            const live = this.live.get(t);
            if (live) live.stop ??= 'save_failed';
            throw e;
        }
        if (observation) {
            observation.seal = seal(t);
            this.live.set(t, observation);
        } else this.live.delete(t);
        this.s.changed();
    }

    command(frame: object, c: AuthorityCommand) {
        check(
            frame && typeof frame === 'object' && frame === this.mainFrame() && !this.s.closing,
            'board_only',
        );
        const t = this.s.tasks.task(c.task);
        const history = t.authority === undefined ? [] : t.authority;
        check(
            Array.isArray(history) && history.every(g => g?.version === 1 && Array.isArray(g.receipts)),
            'invalid_history',
        );
        const last = history.at(-1);
        const now = this.time.now();
        if (c.action === 'revoke') {
            check(
                fields(c, ['action', 'task', 'grant']) && last && last.id === c.grant && !last.closed,
                'stale_grant',
            );
            const live = this.live.get(t);
            if (live) live.stop = 'revoked';
            this.save(t, [
                ...history.slice(0, -1),
                close(last, integer(now) ? now : last.createdAt, 'revoked'),
            ]);
            return;
        }
        check(
            c.action === 'grant' &&
                fields(c, [
                    'action',
                    'project',
                    'task',
                    'coordinator',
                    'revision',
                    'previous',
                    'confirmed',
                    'policy',
                ]) &&
                c.confirmed === true &&
                c.project === t.project &&
                c.revision === (t.planRevision ?? 0) &&
                (last?.id ?? null) === c.previous &&
                (!last || last.closed) &&
                history.length < maxGrants,
            'stale_grant',
        );
        const tick = this.time.tick();
        check(Number.isFinite(tick) && tick >= 0, 'invalid_clock');
        checkPolicy(c.policy, now, t);
        const policy = structuredClone(c.policy);
        const grant: TaskGrant = {
            version: 1,
            id: uuid(),
            source: 'board',
            task: t.id,
            project: t.project,
            coordinator: c.coordinator,
            revision: scopeRevision(t),
            binding: binding(this.s, t, c.coordinator, policy),
            createdAt: now,
            policy,
            receipts: [],
        };
        this.save(t, [...history, grant], { wall: now, effective: now, tick, seal: '' });
        return grant.id;
    }

    // Seeing a rollback, drift or timeout burns the in-memory capability even if
    // persisting the tombstone fails. A read never saves or renews.
    private observe(t: Task, g: TaskGrant, now: number): AuthorityStop | undefined {
        const live = this.live.get(t);
        if (!live) return 'reopened';
        if (live.stop) return live.stop;
        try {
            if (
                live.seal !== seal(t) ||
                g.task !== t.id ||
                g.project !== t.project ||
                g.revision !== scopeRevision(t) ||
                g.binding !== binding(this.s, t, g.coordinator, g.policy)
            )
                return (live.stop = 'drift');
            return deadline(live, g, now, this.time.tick());
        } catch {
            return (live.stop = 'drift');
        }
    }

    snapshot(t: Task): TaskGrant | undefined {
        const g = Array.isArray(t.authority) && t.authority.at(-1);
        if (!g || g.version !== 1 || !Array.isArray(g.receipts)) return;
        const now = this.time.now();
        const reason = !g.closed && this.observe(t, g, now);
        return structuredClone(reason ? close(g, integer(now) ? now : g.createdAt, reason) : g);
    }

    // Call on startup and on invalidation/timeout. Never replay or refund an
    // orphan reservation. A fresh board decision is required after closure.
    recover(t: Task) {
        const g = this.snapshot(t);
        if (!g?.closed || t.authority!.at(-1)?.closed) return false;
        this.save(t, [...t.authority!.slice(0, -1), g]);
        return true;
    }

    private current(t: Task) {
        const g = Array.isArray(t.authority) && t.authority.at(-1);
        check(g && g.version === 1 && !g.closed, 'authority_off');
        const now = this.time.now();
        const stop = this.observe(t, g, now);
        check(!stop, 'authority_' + stop);
        return { g, now, live: this.live.get(t)! };
    }

    reserve(th: Thread, turn: string, p: AuthorityProposal) {
        const t = this.s.tasks.task(p.task);
        const { g, now, live } = this.current(t);
        checkGrantCaller(this.s, th, turn, g);
        const { key, digest } = identify(th, p);
        for (const grant of t.authority!) {
            const prior = grant.receipts.find(r => r.key === key);
            if (prior) {
                check(prior.digest === digest, 'request_reused');
                return { state: 'replay' as const, receipt: structuredClone(prior) };
            }
        }
        check(!th.taskRequests?.some(r => r.key === key), 'request_reused');
        check(g.receipts.length < maxReceipts, 'journal_full');
        const cost = charge(this.s, t, g, p, turn, now);
        check(!deadline(live, g, this.time.now(), this.time.tick()), 'reservation_expired');
        const row: AuthorityReceipt = {
            key,
            digest,
            turn,
            tool: p.tool,
            revision: p.revision,
            ...cost,
            reservedAt: now,
            deadline: Math.min(g.policy.expiresAt, now + reservationMs),
            state: 'reserved',
        };
        this.save(t, [...t.authority!.slice(0, -1), { ...g, receipts: [...g.receipts, row] }], live);

        const finish = (actual?: AuthorityProposal) => {
            const { g: active, now: at } = this.current(t);
            const held = active.receipts.find(r => r.key === key);
            check(
                active.id === g.id && held?.state === 'reserved' && held.digest === digest,
                'stale_reservation',
            );
            if (actual) {
                checkGrantCaller(this.s, th, turn, active);
                const again = identify(th, actual);
                check(
                    again.key === key &&
                        again.digest === digest &&
                        !th.taskRequests?.some(r => r.key === key),
                    'request_reused',
                );
                charge(this.s, t, active, actual, turn, at, key);
            }
            const settled: AuthorityReceipt = {
                ...held,
                state: actual ? 'consumed' : 'released',
                settledAt: at,
            };
            const next = [
                ...t.authority!.slice(0, -1),
                {
                    ...active,
                    receipts: active.receipts.map(r => (r === held ? settled : r)),
                },
            ];
            if (!actual) return this.save(t, next, live);
            check(!deadline(live, active, this.time.now(), this.time.tick()), 'reservation_expired');
            // FIRST statement inside TaskPlans.commitSelection's change callback.
            // A single save includes this charge, pending proposal and REC receipt.
            // Rollback restores the old top-level field and breaks the live seal.
            t.authority = next;
            live.seal = seal(t);
        };
        return {
            state: 'reserved' as const,
            stage: (actual: AuthorityProposal) => {
                check(actual, 'invalid_proposal');
                finish(actual);
            },
            // Only for a known pre-commit failure. Never replay even a released key.
            release: () => finish(),
        };
    }
}

type Review = { view: PanelReview; binding: string; frame: object; at: number; tick: number };
type Stop = Exclude<PanelDecision['state'], 'active'>;
type Session = {
    view: PanelReview;
    grants: Map<string, string>;
    council?: string;
    context?: string;
    at: number;
    tick: number;
    stop?: Stop;
};

// Installed only on the desktop host. This capability can narrow WIRE windows,
// never synthesize one from an assignment, a policy, a message or a receipt.
class TaskPanel {
    // Main-frame observations only. Never saved, restored from receipts or accepted via MCP.
    private readonly environment = new Map<
        string,
        { revision: number; context: string; facts: Environment }
    >();
    private environmentContext(t: Task) {
        const p = this.s.db.state.projects.find(x => x.id === t.project);
        return fingerprint(
            t.id,
            JSON.stringify([
                t.project,
                p?.path,
                p?.extra,
                p?.verify,
                this.s.db.settings.islands.map(i => [i.id, i.provider, i.exe, i.home, i.args, i.preset]),
            ]),
        );
    }
    facts(t: Task): Environment {
        const record = this.environment.get(t.id);
        if (!record) return {};
        if (record.revision === (t.planRevision ?? 0) && record.context === this.environmentContext(t))
            return record.facts;
        // A revision invalidates positive evidence, never a restriction.
        return Object.fromEntries(Object.entries(record.facts).filter(([, state]) => state !== 'available'));
    }
    observations() {
        return Object.fromEntries(
            this.s.tasks.tasks.filter(t => this.environment.has(t.id)).map(t => [t.id, this.facts(t)]),
        );
    }
    // Committing the reviewed version increments the counter. Do not transfer
    // facts on edits, replacement drafts, a different task or an unrelated save.
    committed(t: Task, reviewed: number) {
        const record = this.environment.get(t.id);
        if (record?.revision === reviewed && t.planRevision === reviewed + 1) {
            record.revision = t.planRevision;
            // The durable board update was already published, refresh its volatile projection.
            this.s.pushIndex();
        }
    }
    private reviews = new Map<string, Review>();
    private sessions = new Map<string, Session>();
    private rejected = new Map<string, number>();
    constructor(
        private s: Service,
        private mainFrame: () => object | null | undefined,
    ) {}

    // Forget capabilities on a new document as well as a new process. Keep
    // TABLE receipts, and leave grants belonging to ordinary chats alone.
    reset() {
        this.reviews.clear();
        this.sessions.clear();
        this.environment.clear();
        const { grants } = this.s.council;
        let changed = false;
        for (const g of grants.grants) {
            if (!g.task || g.revokedAt !== undefined) continue;
            g.revokedAt = Date.now();
            changed = true;
        }
        if (changed) {
            try {
                grants.save();
            } catch {
                /* Disabled in memory; startup repeats this before IPC. */
            }
        }
        for (const t of this.s.tasks.tasks) {
            if (t.coordinator?.thread) this.s.operations.forget(t.coordinator.thread);
            if (t.panelDecision?.state === 'active') t.panelDecision = { state: 'reopened', at: Date.now() };
            try {
                this.s.authority.recover(t);
            } catch {
                /* A disk entry cannot restore a session. */
            }
        }
    }

    // The caller is already committing a board change. Drop the capability
    // synchronously, including while the task page is not being viewed.
    invalidate(t: Task) {
        this.reviews.delete(t.id);
        const session = this.sessions.get(t.id);
        if (!session) return;
        this.sessions.delete(t.id);
        t.panelDecision = { state: 'drift', at: Date.now() };
        if (t.coordinator?.thread) this.s.operations.forget(t.coordinator.thread);
        const grants = this.s.council.grants;
        const g = grants.grants.find(g => g.id === session.council);
        if (g && g.revokedAt === undefined) {
            g.revokedAt = Date.now();
            try {
                grants.save();
            } catch {
                t.panelDecision.state = 'save_failed';
            }
        }
    }

    private stopReason(session: Session) {
        if (session.stop) return session.stop;
        const now = Date.now(),
            tick = performance.now();
        if (!Number.isFinite(tick) || !Number.isFinite(now) || now < session.at || tick < session.tick)
            return (session.stop = 'clock');
        // Subtracting fractional ticks can round a reached deadline down.
        const duration = session.view.expiresAt! - session.at;
        if (
            now >= session.view.expiresAt! ||
            tick - session.tick >= duration ||
            tick >= session.tick + duration
        )
            return (session.stop = 'expired');
    }

    // A council can run while the task page isn't mounted. Burn the same session
    // the panel observes, without saving or waiting for a renderer status poll.
    councilOpen(g: CouncilGrant) {
        const session = g.task && this.sessions.get(g.task);
        if (!session || session.council !== g.id || this.stopReason(session)) return false;
        const t = this.s.tasks.tasks.find(t => t.id === g.task);
        if (g.revokedAt !== undefined) session.stop = 'revoked';
        else {
            try {
                if (
                    !t ||
                    !this.canConvene(t) ||
                    g.origin !== t.coordinator?.thread ||
                    session.context !== this.context(t, g.islands)
                )
                    session.stop = 'drift';
            } catch {
                session.stop = 'drift';
            }
        }
        return !session.stop;
    }

    checkWindow(w: { task: string; token: string; grant?: string } | { task: string; id: string }) {
        const session = this.sessions.get(w.task);
        if ('id' in w) {
            // GRANT also re-enters here on reserve and commit. A board edit,
            // timeout or lost window between those checks must burn the ticket.
            check(
                session && [...session.grants.values()].includes(w.id) && !this.stopReason(session),
                'grant_expired',
            );
            return;
        }
        check(!this.rejected.has(w.token), 'stale_preview');
        if (!w.grant) return;
        check(
            session && session.grants.get(w.token) === w.grant && !this.stopReason(session),
            'grant_expired',
        );
    }

    private available(t: Task, pending = this.s.operations.pending(t.id)): PanelBatch[] {
        return pending
            .filter(w => !w.grant && w.revision === (t.planRevision ?? 0))
            .map(w => {
                const base = { token: w.token, expiresAt: w.expiresAt };
                if (w.kind === 'round')
                    return {
                        ...base,
                        round: w.rows,
                        roundFast: w.fast,
                        rows: [],
                        preflight: inspect(this.s, t, [...t.assignments, ...w.rows]).slice(
                            t.assignments.length,
                        ),
                    };
                return {
                    ...base,
                    rows: w.rows.map(({ subject, ...row }) => {
                        const a = t.assignments.find(a => a.id === row.assignment);
                        const eligible =
                            !!a &&
                            !!subject &&
                            !row.blocked &&
                            row.after?.permission !== 'full' &&
                            (row.action === 'stop' ||
                                (!!a.budget &&
                                    validCap(a.budget) &&
                                    this.s.db.settings.budgetAction === 'stop' &&
                                    (row.after?.permission === 'read' || a.writeScope.length > 0)));
                        return {
                            ...row,
                            eligible,
                            input: a && planInput(a),
                            folder: a && this.s.tasks.root(t, a),
                        };
                    }),
                };
            });
    }

    private canConvene(t: Task) {
        const thread = t.coordinator?.thread;
        if (!thread || t.halted || t.budget || t.coordinator?.planning || !this.s.council.grants.available)
            return false;
        try {
            const th = this.s.thread(thread);
            return (
                formalOwner(this.s, th) === t &&
                taskAccess(this.s, th) === 'write' &&
                (this.s.active.get(thread)?.options.permission ?? th.options.permission) === 'ask' &&
                th.options.permission === 'ask' &&
                t.coordinator?.options.permission === 'ask' &&
                !pendingDelivery(this.s.db.state, th.id)
            );
        } catch {
            return false;
        }
    }

    private selection(t: Task, limits: PanelLimits, revision: number, now: number) {
        check(
            t.phase === 'active' &&
                !t.halted &&
                t.coordinator?.thread &&
                !t.coordinator.planning &&
                revision === (t.planRevision ?? 0) &&
                !this.sessions.has(t.id),
            'stale_preview',
        );
        check(limits && integer(limits.maxTokens, 1000, 100000000), 'invalid_policy');
        const batches: PanelBatch[] = [];
        let expiresAt;
        if (limits.kind === 'council') {
            check(
                fields(limits, ['kind', 'minutes', 'maxTokens', 'maxRounds', 'islands']) &&
                    this.canConvene(t) &&
                    integer(limits.minutes, 1, 60) &&
                    integer(limits.maxRounds, 1, 2) &&
                    unique(limits.islands, grantLimits.islands) &&
                    [...limits.islands].every(k => id(k) && supportsReadonly(this.s.island(k))),
                'invalid_policy',
            );
        } else {
            check(
                limits.kind === 'operations' &&
                    fields(limits, ['kind', 'minutes', 'maxTokens', 'maxRounds', 'maxParallel', 'picks']) &&
                    integer(limits.minutes, 1, 5) &&
                    integer(limits.maxRounds, 1, 32) &&
                    integer(limits.maxParallel, 1, t.maxParallel) &&
                    Array.isArray(limits.picks) &&
                    integer(limits.picks.length, 1, limits.maxRounds),
                'invalid_policy',
            );
            const pending = this.available(t);
            let round = false;
            for (const pick of limits.picks) {
                check(
                    pick && id(pick.token) && !batches.some(b => b.token === pick.token),
                    'invalid_selection',
                );
                const batch = pending.find(b => b.token === pick.token);
                check(batch, 'stale_preview');
                if (batch.round) {
                    check(!round && fields(pick, ['token']), 'invalid_selection');
                    round = true;
                    batches.push(batch);
                } else {
                    const ids = pick.assignments;
                    check(
                        fields(pick, ['token', 'assignments']) &&
                            ids &&
                            unique(ids, batch.rows.length) &&
                            [...ids].every(id),
                        'invalid_selection',
                    );
                    const rows = batch.rows.filter(r => ids.includes(r.assignment));
                    check(rows.length === ids.length && rows.every(r => r.eligible), 'invalid_selection');
                    batches.push({ ...batch, rows });
                }
            }
            // Charge every selected row up front, including separate previews:
            // no recycling slots or tokens while a delayed request is in flight.
            const rows = batches.flatMap(
                b => b.round ?? b.rows.filter(r => r.action !== 'stop').map(r => r.input!),
            );
            const keys = batches.flatMap(b => b.rows.map(r => r.assignment));
            check(
                new Set(keys).size === keys.length &&
                    rows.length <= limits.maxParallel &&
                    rows.reduce((n, r) => n + (r.budget ?? Infinity), 0) <= limits.maxTokens &&
                    !rows.some(
                        (r, i) =>
                            r.permission !== 'read' &&
                            rows
                                .slice(i + 1)
                                .some(other => other.permission !== 'read' && overlaps(r, other).length),
                    ),
                'invalid_selection',
            );
            expiresAt = Math.min(now + limits.minutes * 60000, ...batches.map(b => b.expiresAt));
            check(expiresAt > Date.now(), 'stale_preview');
        }
        const selection = {
            revision,
            limits,
            batches,
            folder: this.s.tasks.root(t),
            extra: taskExtras(this.s, t),
            expiresAt,
        };
        const binding = fingerprint(t.id, JSON.stringify([selection, this.context(t)]));
        return { selection, binding };
    }

    // Board edits and a change of executable/account behind a selected island
    // invalidate consent. A new attempt or an unapproved proposal alone does not.
    private context(t: Task, seats?: string[]) {
        return fingerprint(
            t.id,
            JSON.stringify([
                boardVersion(this.s, t),
                scopeRevision(t),
                t.coordinator,
                t.maxParallel,
                t.goal,
                t.title,
                this.s.db.settings.islands
                    .filter(i => !seats || seats.includes(i.id) || t.coordinator?.island === i.id)
                    .map(i => [i.id, i.provider, i.name, i.home, i.exe, i.args, i.preset]),
            ]),
        );
    }

    private record(t: Task, state: PanelDecision['state']) {
        t.panelDecision = { at: Date.now(), state };
        this.s.db.save();
        this.s.changed();
    }

    private async close(t: Task, session: Session, reason: Stop, frame: object) {
        session.stop = reason;
        this.sessions.delete(t.id);
        this.reviews.delete(t.id);
        let failed = false;
        for (const grant of session.grants.values()) {
            try {
                this.s.operations.command(frame, { action: 'revoke', task: t.id, grant });
            } catch {
                // The caller may already have ended. The panel gate above is
                // closed regardless of window eviction or a failed journal save.
                const last = t.authority?.at(-1);
                if (last?.id === grant && !last.closed) {
                    try {
                        this.s.authority.command(frame, { action: 'revoke', task: t.id, grant });
                    } catch {
                        failed = true;
                    }
                }
            }
        }
        if (session.council) {
            try {
                await this.s.council.command({ op: 'revoke', grant: session.council });
            } catch {
                failed = true;
            }
        }
        this.record(t, failed ? 'save_failed' : reason);
        check(!failed, 'save_failed');
    }

    private async start(t: Task, frame: object, review: Review) {
        const { view, at, tick } = review;
        const { limits, revision } = view;
        const elapsed = performance.now() - tick;
        check(
            frame === review.frame &&
                Date.now() >= at &&
                Date.now() < view.reviewBy &&
                elapsed >= 0 &&
                elapsed < view.reviewBy - at &&
                this.selection(t, limits, revision, at).binding === review.binding,
            'stale_preview',
        );
        const session: Session = { view, at, tick, grants: new Map() };
        this.sessions.set(t.id, session);
        try {
            if (limits.kind === 'council') {
                session.context = this.context(t, limits.islands);
                session.tick = performance.now();
                const grant = await this.s.council.command({
                    op: 'preauthorize',
                    origin: t.coordinator!.thread!,
                    islands: limits.islands,
                    minutes: limits.minutes,
                    rounds: limits.maxRounds as 1 | 2,
                    cap: limits.maxTokens,
                    uses: 1,
                });
                check(grant, 'invalid_policy');
                session.council = grant;
                const g = this.s.council.grants.grants.find(g => g.id === grant)!;
                session.at = g.createdAt;
                view.expiresAt = g.expiresAt;
            } else {
                for (const pick of limits.picks) {
                    check(!this.stopReason(session), 'stale_preview');
                    const grant = this.s.operations.command(frame, {
                        action: 'allow',
                        task: t.id,
                        revision,
                        confirmed: true,
                        token: pick.token,
                        assignments: pick.assignments,
                    });
                    check(grant, 'stale_preview');
                    session.grants.set(pick.token, grant);
                }
            }
            this.record(t, 'active');
        } catch (error) {
            await this.close(t, session, 'rejected', frame);
            throw error;
        }
    }

    async command(frame: object, c: PanelCommand): Promise<PanelStatus> {
        check(
            frame && typeof frame === 'object' && frame === this.mainFrame() && !this.s.closing,
            'board_only',
        );
        check(c && id(c.task), 'invalid_decision');
        const t = this.s.tasks.task(c.task);
        if (c.action === 'environment') {
            check(
                fields(c, ['action', 'task', 'revision', 'capability', 'state', 'confirmed']) &&
                    c.confirmed === true &&
                    c.revision === (t.planRevision ?? 0) &&
                    capabilities.includes(c.capability) &&
                    evidence.includes(c.state),
                'invalid_decision',
            );
            this.environment.set(t.id, {
                revision: c.revision,
                context: this.environmentContext(t),
                facts: { ...this.facts(t), [c.capability]: c.state },
            });
            this.reviews.delete(t.id);
            this.s.changed();
            return { pending: [], councilAvailable: false };
        }
        let session = this.sessions.get(t.id);
        if (c.action === 'pause' || c.action === 'revoke') {
            check(
                fields(c, ['task', 'action', 'session']) && session && c.session === session.view.id,
                'stale_grant',
            );
            await this.close(t, session, c.action === 'pause' ? 'paused' : 'revoked', frame);
        } else if (c.action === 'reject') {
            check(fields(c, ['task', 'action', 'token']) && !session && id(c.token), 'invalid_decision');
            const batch = this.available(t).find(b => b.token === c.token);
            check(batch, 'stale_preview');
            this.reviews.delete(t.id);
            for (const [key, end] of this.rejected) if (end <= Date.now()) this.rejected.delete(key);
            this.rejected.set(c.token, batch.expiresAt);
            this.record(t, 'rejected');
        } else if (c.action === 'preview') {
            check(fields(c, ['task', 'action', 'revision', 'limits']), 'invalid_decision');
            this.reviews.delete(t.id);
            const at = Date.now(),
                tick = performance.now();
            const { selection, binding } = this.selection(t, structuredClone(c.limits), c.revision, at);
            const view = {
                ...selection,
                id: uuid(),
                reviewBy: Math.min(at + 60000, selection.expiresAt ?? Infinity),
            };
            this.reviews.set(t.id, { view, binding, frame, at, tick });
            return structuredClone({ review: view, pending: [], councilAvailable: this.canConvene(t) });
        } else if (c.action === 'start') {
            const review = this.reviews.get(t.id);
            check(
                fields(c, ['task', 'action', 'review', 'confirmed']) &&
                    c.confirmed === true &&
                    review &&
                    c.review === review.view.id,
                'stale_preview',
            );
            this.reviews.delete(t.id);
            await this.start(t, frame, review);
        } else check(c.action === 'status' && fields(c, ['task', 'action']), 'invalid_decision');

        session = this.sessions.get(t.id);
        let admitted: number | undefined;
        const windows = this.s.operations.pending(t.id);
        if (session) {
            let reason = this.stopReason(session);
            if (!reason && session.council) {
                const g = this.s.council.grants.grants.find(g => g.id === session!.council);
                admitted = g?.councils.length;
                if (!g || !this.councilOpen(g)) reason = session.stop ?? 'revoked';
            } else if (!reason) {
                const selected = windows.filter(w => w.grant && session!.grants.get(w.token) === w.grant);
                if (!selected.length) reason = 'ended';
                else {
                    const receipts = this.s.thread(selected[0].coordinator).taskRequests;
                    admitted = selected.filter(w =>
                        receipts?.some(r => r.key === w.key && r.task === t.id),
                    ).length;
                }
                const last = t.authority?.at(-1);
                // Applying the batch changes the board binding by design. Its
                // receipt is not permission, but the dispatch may still be starting.
                if (
                    last &&
                    !last.receipts.some(r => r.state === 'consumed') &&
                    [...session.grants.values()].includes(last.id)
                )
                    reason ??= this.s.authority.snapshot(t)?.closed?.reason;
            }
            if (reason) await this.close(t, session, reason, frame);
        }
        return structuredClone({
            pending: this.available(t, windows),
            active: this.sessions.get(t.id)?.view,
            admitted,
            decision: t.panelDecision,
            councilAvailable: this.canConvene(t),
        });
    }
}
