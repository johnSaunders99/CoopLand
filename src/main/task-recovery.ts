import path from 'node:path';
import { homedir } from 'node:os';
import { isEndpoint, effectiveEffort } from '../shared/agents';
import { tr } from '../shared/i18n';
import { pendingDelivery } from '../shared/thread-lock';
import { workerAccessLabel } from '../shared/collab';
import { pendingRequest } from '../shared/watch';
import { coordinationCandidate } from '../shared/task-recovery';
import type { TaskActionPin } from '../shared/task-actions';
import {
    current,
    done,
    pendingScope,
    scopeReason,
    statusLabel,
    type Assignment,
    type ScopeRequest,
    type Task,
} from '../shared/tasks';
import { removalPending, type Event, type Island, type ModelList, type Options } from '../shared/types';
import type {
    QueueCommand,
    RecoveryConfirmation,
    RecoveryRequest,
    RecoveryPreview,
    RecoveryRow,
    RecoveryIntent,
    RecoverySettings,
    TaskFailure,
    FailureReason,
} from '../shared/task-recovery';
import { runningWork } from '../shared/work';
import { fingerprint } from './receipts';
import { TaskActions } from './task-actions';
import { check, id, uuid, text, validOptions } from './store';
import { checkStart } from './task-preflight';
import type { Service } from './service';
import { fake } from './providers/wire';
import { scopePaths, writeConflicts } from './task-scope';
import { taskAccess } from './task-tools';

// Identify the configuration, not the account. Never open a credential file.
// Endpoint keys are island-specific. Native CLI islands share their effective home.
export function loginSource(i: Island) {
    if (isEndpoint(i)) return fingerprint('endpoint', i.id);
    const acp = i.provider === 'acp';
    const inherited =
        acp || fake() ? '' : process.env[i.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'];
    const home = i.home || inherited || (acp || fake() ? '' : path.join(homedir(), '.' + i.provider));
    const folder = home && path.resolve(home);
    return fingerprint(
        i.provider,
        JSON.stringify([
            acp ? i.preset || [i.exe, i.args] : '',
            process.platform === 'win32' ? folder.toLowerCase() : folder,
        ]),
    );
}

export function turnOptions(i: Island, o: Options, models: ModelList = []): Options {
    const model = o.model || i.model;
    const effort = effectiveEffort(i, models, model, o.effort);
    return {
        ...o,
        model,
        effort,
        budget: o.budget === undefined ? (i.turnBudget?.[effort] ?? null) : o.budget,
    };
}

export function taskFailure(rows: Event[], turn: string, status: string, sent: boolean): TaskFailure {
    const events = rows.filter(e => e.turnId === turn && !e.data.parent);
    const error = events.filter(e => e.kind === 'error' && !e.data.willRetry).at(-1);
    const category = status === 'limit' ? 'limit' : error?.data.category;
    const reasons: Record<string, FailureReason> = {
        limit: 'quota',
        auth: 'auth',
        network: 'network',
        proxy: 'proxy',
        model: 'model',
        cli: 'cli',
        crash: 'cli',
        protocol: 'cli',
    };
    const reason = Object.hasOwn(reasons, category) ? reasons[category] : 'work';
    // turn.started and the echoed user prompt are local, not provider acknowledgements.
    const progress = events.some(
        e =>
            e.kind.startsWith('tool.') ||
            e.kind === 'work.updated' ||
            e.kind === 'reasoning.delta' ||
            e.kind === 'message.delta' ||
            (e.kind === 'message.done' && e.data.role === 'assistant') ||
            (e.kind === 'usage' && e.data.output > 0),
    );
    // A failed turn can leave an operation without a result. It may already have changed files.
    const open = new Set<string>();
    for (const e of events) {
        if (e.kind === 'tool.started') open.add(e.data.id);
        if (e.kind === 'tool.done') open.delete(e.data.id);
    }
    const uncertain =
        open.size > 0 ||
        events.some(e => e.kind === 'work.updated' && ['lost', 'unknown'].includes(e.data.status)) ||
        ((sent || progress) && (reason === 'network' || reason === 'cli' || reason === 'proxy'));
    return { reason, progress: uncertain ? 'unknown' : progress ? 'partial' : 'notStarted' };
}

const ids = (v: unknown) =>
    v === undefined || (Array.isArray(v) && v.length <= 4096 && Array.from(v).every(id));
const only = (o: object, names: string[]) =>
    !Array.isArray(o) && Object.keys(o).every(k => names.includes(k));
const settings = (i: Island, o: Options): RecoverySettings => ({
    ...o,
    island: i.id,
    access: i.provider === 'acp' && o.permission === 'full' ? 'turbo' : o.permission,
});
export function options({ island: _island, access: _access, ...o }: RecoverySettings): Options {
    return o;
}

// Preview is read-only. The main process owns the plan and compares it again at commit.
// Durable intent is pinned to one attempt/turn and the reviewed target, not a renderer prompt.
type ScopeWakeState = 'queued' | 'sent' | 'skipped' | 'cancelled';
type ScopeWakeItem = { task: string; assignment: string; request: string };
type ScopeWakeGroup = {
    requests: Map<string, ScopeWakeItem>;
    retry?: NodeJS.Timeout;
    tries: number;
};

export class TaskRecovery {
    private plans = new Map<string, { request: RecoveryRequest; version: string }>();
    private scopeWakes = new Map<string, ScopeWakeGroup>();
    private scopeWakeState = new Map<string, ScopeWakeState>();
    private flushingScope = false;
    private conflictWaiters = new Set<string>();
    private releasingConflicts = false;
    readonly actions: TaskActions;
    constructor(private s: Service) {
        this.actions = new TaskActions(s);
    }

    // The delegation manager owns launch tokens. The board additionally pins the
    // formal work that was still open when a retained request was reviewed.
    private workerPlans = new Map<string, { token: string; version: string }>();
    private ownerVersion(key: string) {
        const r = this.s.db.delegations.find(r => r.id === key);
        if (!r?.task) return '';
        const t = this.s.tasks.task(r.task);
        const work = r.assignment ? [this.s.tasks.assignment(t, r.assignment)] : t.assignments;
        const eligible = work.filter(a => coordinationCandidate(t, a));
        if (!eligible.length || pendingDelivery(this.s.db.state, r.parentThread)) return;
        return fingerprint(
            key,
            JSON.stringify([
                t.planRevision,
                eligible.map(a => [a.id, current(a)?.id, current(a)?.turns.at(-1), a.recovery?.revision]),
            ]),
        );
    }
    private coordinators = new Map<string, { token: string; version: string; lastTurn?: string }>();
    invalidate(t: Task) {
        this.actions.invalidate(t);
        this.coordinators.delete(t.id);
        for (const r of this.s.db.delegations) if (r.task === t.id) this.workerPlans.delete(r.id);
        const group = this.scopeWakes.get(t.id);
        if (group) {
            for (const request of group.requests.keys()) {
                this.scopeWakeState.set(t.id + ':' + request, 'cancelled');
            }
            this.clearWakeTimer(group);
            this.scopeWakes.delete(t.id);
        }
    }
    private clearWakeTimer(group: ScopeWakeGroup) {
        if (!group.retry) return;
        clearTimeout(group.retry);
        group.retry = undefined;
    }
    private wakeKey(t: Task, request: string) {
        return t.id + ':' + request;
    }
    private scopeWakeGate(t: Task): 'ok' | 'busy' | 'skip' {
        const s = this.s,
            co = t.coordinator;
        if (s.closing || t.phase !== 'active' || t.halted || !co?.thread || !s.collab.cfg.enabled)
            return 'skip';
        if (t.roundDraft || t.roundPreview || t.draftOffer) return 'skip';
        const th = s.db.state.threads.find(x => x.id === co.thread);
        if (
            !th ||
            th.role !== 'coordinator' ||
            th.task !== t.id ||
            th.project !== t.project ||
            th.island !== co.island ||
            th.relayTo ||
            th.archivedAt ||
            th.delegatedFrom ||
            th.council ||
            removalPending(s.db.state, th.id)
        )
            return 'skip';
        if (
            th.options.permission === 'read' ||
            th.options.mode === 'plan' ||
            th.workerAccess === 'read' ||
            co.options.permission === 'read' ||
            co.options.mode === 'plan'
        )
            return 'skip';
        if (s.db.state.threads.filter(x => x.id === th.id).length !== 1) return 'skip';
        if (s.db.state.projects.filter(p => p.id === t.project).length !== 1) return 'skip';
        if (s.limits.executionHeld(co.island, co.options.model) || s.limits.exhausted(t)) return 'skip';
        if (
            pendingDelivery(s.db.state, th.id) ||
            pendingRequest(s.monitor.box.items, th.id) ||
            s.collab.queue().some(d => d.parentThread === th.id)
        )
            return 'skip';
        if (
            co.planning ||
            s.active.has(th.id) ||
            s.turnInFlight(th) ||
            s.collab.scheduledTurn(th) ||
            s.work(th.id).some(runningWork) ||
            [...s.verifier.live.values()].some(v => v.thread === th.id)
        )
            return 'busy';
        return taskAccess(s, th) === 'write' ? 'ok' : 'skip';
    }
    private liveScopeWake(t: Task, item: ScopeWakeItem): { a: Assignment; q: ScopeRequest } | undefined {
        const a = t.assignments.find(x => x.id === item.assignment);
        const q = t.scopeRequests?.find(x => x.id === item.request && x.assignment === item.assignment);
        if (!a || !q || q.state !== 'pending') return;
        const wait = pendingScope(t, a);
        if (!wait || wait.id !== q.id) return;
        return { a, q };
    }
    private scopeWakeMessage(t: Task, rows: { a: Assignment; q: ScopeRequest }[]) {
        const key = (label: string) => {
            const direct = t.assignments.find(x => x.key === label);
            if (direct) return direct.key;
            return label.split(' · ').at(-1) ?? label;
        };
        const depends = (from: Assignment, target: string) => {
            const seen = new Set<string>();
            const stack = [...from.dependsOn];
            while (stack.length) {
                const k = stack.pop()!;
                if (seen.has(k)) continue;
                seen.add(k);
                if (k === target) return true;
                const row = t.assignments.find(x => x.key === k);
                if (row) stack.push(...row.dependsOn);
            }
            return false;
        };
        const relation = (a: Assignment, label: string) => {
            const target = key(label);
            const other = t.assignments.find(x => x.id !== a.id && x.key === target);
            if (!other || label !== other.key) return 'other';
            if (depends(a, other.key)) return 'upstream';
            if (depends(other, a.key)) return 'downstream';
            return 'parallel';
        };
        const payload = {
            event: 'scope_request',
            task: t.id,
            requests: rows.map(({ a, q }) => ({
                assignment: a.id,
                key: a.key,
                title: a.title,
                request: q.id,
                state: q.state,
                reasonCode: scopeReason(q),
                attempt: q.attempt,
                turn: q.turn,
                paths: scopePaths(q, t, this.s),
                reason: q.reason,
                conflicts: q.conflicts.map(label => ({ name: label, relation: relation(a, label) })),
                owners: q.owners.map(id => {
                    const b = t.assignments.find(x => x.id === id);
                    return b ? { assignment: b.id, key: b.key, title: b.title } : { assignment: id };
                }),
                expiresAt: q.expiresAt,
            })),
        };
        return (
            '[coopland:scope] ' +
            tr('scope.title') +
            ' · ' +
            tr('scope.pending') +
            '\n' +
            JSON.stringify(payload)
        );
    }
    private sendScopeWake(t: Task, rows: { a: Assignment; q: ScopeRequest }[]) {
        const s = this.s,
            co = t.coordinator!;
        for (const { q } of rows) this.scopeWakeState.set(this.wakeKey(t, q.id), 'sent');
        try {
            const i = s.island(co.island);
            const th = s.thread(co.thread!);
            const o = turnOptions(i, co.options, s.models[i.id]);
            validOptions(o, i.provider, i.preset, s.models[i.id], i.model);
            const prompt = this.scopeWakeMessage(t, rows);
            check(text(prompt, 200000), tr('thread.messageIsEmptyOrTooLong'));
            s.send(th.id, prompt, o);
            s.db.save();
        } catch {
            for (const { q } of rows) this.scopeWakeState.set(this.wakeKey(t, q.id), 'skipped');
        }
    }
    private scheduleScopeWake(task: string, group: ScopeWakeGroup, delay: number) {
        if (group.retry || this.s.closing) return;
        const timer = setTimeout(() => {
            group.retry = undefined;
            this.pumpScopeWake(task, group);
        }, delay);
        timer.unref?.();
        group.retry = timer;
    }
    private pumpScopeWake(task: string, group: ScopeWakeGroup) {
        if (this.s.closing) {
            this.clearWakeTimer(group);
            this.scopeWakes.delete(task);
            return;
        }
        if (this.scopeWakes.get(task) !== group) return;
        const t = this.s.tasks.tasks.find(x => x.id === task);
        if (!t) {
            this.clearWakeTimer(group);
            this.scopeWakes.delete(task);
            return;
        }
        const rows: { a: Assignment; q: ScopeRequest }[] = [];
        for (const [request, item] of [...group.requests]) {
            const live = this.liveScopeWake(t, item);
            if (!live) {
                group.requests.delete(request);
                this.scopeWakeState.set(this.wakeKey(t, request), 'cancelled');
                continue;
            }
            rows.push(live);
        }
        if (!rows.length) {
            this.clearWakeTimer(group);
            this.scopeWakes.delete(task);
            return;
        }
        const gate = this.scopeWakeGate(t);
        if (gate === 'skip') {
            for (const { q } of rows) this.scopeWakeState.set(this.wakeKey(t, q.id), 'skipped');
            group.requests.clear();
            this.clearWakeTimer(group);
            this.scopeWakes.delete(task);
            return;
        }
        if (gate === 'busy') {
            if (group.retry) return;
            group.tries++;
            const delay = group.tries <= 4 ? 0 : Math.min(500, 10 * 2 ** (group.tries - 4));
            this.scheduleScopeWake(task, group, delay);
            return;
        }
        this.clearWakeTimer(group);
        this.scopeWakes.delete(task);
        this.sendScopeWake(t, rows);
    }
    scopeWake(t: Task, q: ScopeRequest) {
        const key = this.wakeKey(t, q.id);
        const prior = this.scopeWakeState.get(key);
        if (prior) return prior;
        const item: ScopeWakeItem = { task: t.id, assignment: q.assignment, request: q.id };
        const live = this.liveScopeWake(t, item);
        if (!live) {
            this.scopeWakeState.set(key, 'skipped');
            return 'skipped';
        }
        const gate = this.scopeWakeGate(t);
        if (gate === 'skip') {
            this.scopeWakeState.set(key, 'skipped');
            return 'skipped';
        }
        if (gate === 'ok') {
            this.sendScopeWake(t, [live]);
            return this.scopeWakeState.get(key) ?? 'skipped';
        }
        this.scopeWakeState.set(key, 'queued');
        let group = this.scopeWakes.get(t.id);
        if (!group) {
            group = { requests: new Map(), tries: 0 };
            this.scopeWakes.set(t.id, group);
        }
        group.requests.set(q.id, item);
        this.scheduleScopeWake(t.id, group, 0);
        queueMicrotask(() => {
            if (this.scopeWakes.get(t.id) === group) this.pumpScopeWake(t.id, group);
        });
        return 'queued';
    }
    cancelScopeWake(t: Task, request: string) {
        const key = this.wakeKey(t, request);
        const state = this.scopeWakeState.get(key);
        if (state === 'sent' || state === 'skipped') return;
        if (state) this.scopeWakeState.set(key, 'cancelled');
        const group = this.scopeWakes.get(t.id);
        if (!group) return;
        group.requests.delete(request);
        if (!group.requests.size) {
            this.clearWakeTimer(group);
            this.scopeWakes.delete(t.id);
        }
    }
    flushScopeWakes() {
        if (this.flushingScope || this.s.closing) return;
        this.flushingScope = true;
        try {
            for (const [task, group] of [...this.scopeWakes]) this.pumpScopeWake(task, group);
        } finally {
            this.flushingScope = false;
        }
    }
    flushConflictWaiters() {
        if (this.releasingConflicts || this.s.closing || !this.conflictWaiters.size) return;
        const ids = [...this.conflictWaiters];
        this.conflictWaiters.clear();
        this.releasingConflicts = true;
        try {
            for (const id of ids) {
                const t = this.s.tasks.tasks.find(x => x.id === id);
                if (!t || t.phase !== 'active' || t.halted) continue;
                // A synchronous publish from another launch on this board must
                // not consume a wake that the outer drain still needs.
                if (!t.assignments.some(a => a.recovery)) continue;
                if (this.s.tasks.isAdvancing(t)) this.conflictWaiters.add(id);
                else this.s.tasks.advance(t);
            }
        } finally {
            this.releasingConflicts = false;
        }
    }
    coordinationRows(t: Task) {
        const s = this.s;
        const waiting = new Set(s.collab.queue().map(d => d.parentThread));
        const pending = (id: string) =>
            waiting.has(id) || pendingDelivery(s.db.state, id) || pendingRequest(s.monitor.box.items, id);
        if (!t.coordinator?.thread || pending(t.coordinator.thread)) return [];
        return t.assignments.filter(a => {
            if (!coordinationCandidate(t, a)) return false;
            const id = current(a)?.thread;
            return !id || ![...s.collab.relayFamily(s.thread(id))].some(x => pending(x.id));
        });
    }
    private coordinatorPlan(t: Task) {
        const s = this.s,
            co = t.coordinator;
        check(
            !s.closing &&
                t.phase === 'active' &&
                !t.halted &&
                co?.thread &&
                !co.planning &&
                !t.roundDraft &&
                !t.roundPreview &&
                !t.draftOffer,
            tr('recovery.stale'),
        );
        const th = s.thread(co.thread),
            i = s.island(co.island);
        check(
            th.task === t.id &&
                th.role === 'coordinator' &&
                th.project === t.project &&
                th.island === co.island &&
                !th.relayTo &&
                !th.archivedAt &&
                !th.resetOnce,
            tr('recovery.stale'),
        );
        check(!this.held(i.id), tr('recovery.auth'));
        check(!s.limits.executionHeld(i.id, co.options.model), tr('task.waitingForQuotaReset'));
        check(!s.limits.exhausted(t), tr('task.budgetExhausted'));
        const open = this.coordinationRows(t);
        check(open.length, tr('queue.empty'));
        const o = turnOptions(i, co.options, s.models[i.id]);
        validOptions(o, i.provider, i.preset, s.models[i.id], i.model);
        const rows = open.map(a => {
            const route = a.recovery?.row.after ?? a;
            const island = s.island(route.island);
            return [
                a.key,
                a.title,
                statusLabel(s.db.settings.language, t, a),
                island.name,
                route.model || island.model,
                tr(workerAccessLabel(route.permission, island.provider)),
                ...a.writeScope,
            ]
                .filter(Boolean)
                .join(' · ');
        });
        const prompt = [
            tr('queue.prompt', { task: t.title }),
            rows.join('\n'),
            s.tasks.coordinationNotes(t, open),
        ]
            .filter(Boolean)
            .join('\n\n');
        check(text(prompt, 200000), tr('thread.messageIsEmptyOrTooLong'));
        const assignments = open.map(a => a.id);
        const version = fingerprint(
            t.id,
            JSON.stringify([
                co,
                t.planRevision,
                t.goal,
                assignments,
                prompt,
                o,
                i,
                loginSource(i),
                s.db.state.projects.find(p => p.id === t.project),
                open.map(a => [current(a)?.id, current(a)?.turns.at(-1), a.recovery?.revision, a.dependsOn]),
            ]),
        );
        return { th, version, view: { prompt, assignments, settings: settings(i, o) } };
    }
    private idleCoordinator(t: Task) {
        const plan = this.coordinatorPlan(t),
            { th } = plan;
        check(
            !this.s.turnInFlight(th) &&
                !this.s.collab.scheduledTurn(th) &&
                !this.s.work(th.id).some(runningWork) &&
                ![...this.s.verifier.live.values()].some(v => v.thread === th.id),
            tr('polish.busy'),
        );
        return { ...plan, lastTurn: this.s.limits.last(th)?.turnId };
    }
    private sendCoordinator(t: Task, plan: ReturnType<TaskRecovery['idleCoordinator']>, auto?: 'resume') {
        const { th, view, version } = plan,
            reviews = this.s.tasks.guardReviews(t);
        // Check again after checkpoint/CLI startup, before any information leaves this process.
        return this.s.send(th.id, view.prompt, options(view.settings), {
            auto,
            coordinationGuard: () => {
                reviews?.();
                check(
                    this.coordinatorPlan(this.s.tasks.task(t.id)).version === version,
                    tr('recovery.stale'),
                );
            },
        });
    }
    continueCoordinator(t: Task, thread: string, o: Options, auto?: 'resume') {
        const plan = this.idleCoordinator(t),
            next = plan.view.settings;
        check(
            plan.th.id === thread &&
                next.permission === o.permission &&
                next.model === o.model &&
                next.effort === o.effort &&
                next.mode === o.mode &&
                next.budget === o.budget,
            tr('recovery.stale'),
        );
        check(next.permission !== 'full', tr('recovery.full'));
        return this.sendCoordinator(t, plan, auto);
    }
    queue(c: QueueCommand) {
        const s = this.s;
        check(!s.closing && c?.op === 'queue' && typeof c.action === 'string');
        const fields = (...names: string[]) => check(only(c, ['op', 'action', ...names]));
        switch (c.action) {
            case 'previewWorker': {
                fields('id');
                const p = s.collab.previewDelegation(c.id);
                this.workerPlans.delete(c.id);
                if (p.token) {
                    const version = this.ownerVersion(c.id);
                    if (version === undefined) {
                        delete p.token;
                        p.state = 'stale';
                        p.staleReason = 'owner_closed';
                    } else {
                        if (this.workerPlans.size >= 128)
                            this.workerPlans.delete(this.workerPlans.keys().next().value!);
                        this.workerPlans.set(c.id, { token: p.token, version });
                    }
                }
                return p;
            }
            case 'cancelWorker':
                fields('id');
                this.workerPlans.delete(c.id);
                return s.collab.cancelDelegation(c.id);
            case 'confirmWorker': {
                fields('confirmation');
                check(c.confirmation && typeof c.confirmation === 'object' && id(c.confirmation.token));
                const item = [...this.workerPlans].find(([, p]) => p.token === c.confirmation.token);
                check(item && this.ownerVersion(item[0]) === item[1].version, tr('recovery.stale'));
                const result = s.collab.confirmDelegation(c.confirmation);
                this.workerPlans.delete(item[0]);
                return result;
            }
            case 'previewScope': {
                fields('scope');
                check(c.scope && typeof c.scope === 'object' && id(c.scope.task) && id(c.scope.assignment));
                const t = s.tasks.task(c.scope.task),
                    a = s.tasks.assignment(t, c.scope.assignment);
                check(!a.recovery && !done(a) && !current(a)?.stopRequested, tr('recovery.stale'));
                return s.collab.limited.preview(c.scope);
            }
            case 'scopeStatus':
            case 'revokeScope':
                fields('id');
                check(id(c.id));
                return c.action === 'scopeStatus'
                    ? s.collab.limited.status(c.id)
                    : s.collab.limited.revoke(c.id);
            case 'revokeRecovery': {
                fields('task', 'assignment', 'revision');
                check(id(c.task) && id(c.assignment) && text(c.revision, 128));
                const t = s.tasks.task(c.task),
                    a = s.tasks.assignment(t, c.assignment);
                check(
                    a.recovery &&
                        a.recovery.revision === c.revision &&
                        !done(a) &&
                        current(a)?.status !== 'running',
                    tr('recovery.stale'),
                );
                s.tasks.command({ op: 'action', task: t.id, assignment: a.id, action: 'stop' });
                return;
            }
            case 'previewCoordinator': {
                fields('task');
                check(id(c.task));
                const t = s.tasks.task(c.task);
                const { view, version, lastTurn } = this.idleCoordinator(t),
                    token = uuid();
                this.coordinators.set(t.id, { version, token, lastTurn });
                return { token, ...view };
            }
            case 'confirmCoordinator': {
                fields('token', 'confirmed', 'confirmFull');
                check(
                    id(c.token) &&
                        c.confirmed === true &&
                        (c.confirmFull === undefined || c.confirmFull === true),
                );
                const found = [...this.coordinators].find(([, p]) => p.token === c.token);
                check(found, tr('recovery.stale'));
                const [key, plan] = found;
                this.coordinators.delete(key);
                const t = s.tasks.task(key),
                    fresh = this.idleCoordinator(t);
                check(
                    fresh.version === plan.version && fresh.lastTurn === plan.lastTurn,
                    tr('recovery.stale'),
                );
                check(fresh.view.settings.permission !== 'full' || c.confirmFull, tr('recovery.full'));
                return this.sendCoordinator(t, fresh);
            }
            default:
                throw Error(tr('store.invalidArgument'));
        }
    }

    held(island: string) {
        const holds = this.s.db.state.loginHolds;
        return !!holds && !!holds[loginSource(this.s.island(island))];
    }
    hold(island: Island) {
        (this.s.db.state.loginHolds ??= {})[loginSource(island)] = uuid();
    }
    threadBlock(a: Assignment): RecoveryRow['blocked'] {
        const r = current(a);
        if (this.s.worktrees.isPreparing(a)) return 'busy';
        if (r?.thread) {
            const th = this.s.thread(r.thread);
            if (th.relayTo || th.island !== a.island) return 'busy';
            for (const owner of this.s.collab.relayFamily(th)) {
                if (pendingDelivery(this.s.db.state, owner.id)) return 'receipt';
                if (
                    pendingRequest(this.s.monitor.box.items, owner.id) ||
                    this.s.collab.queue().some(d => d.parentThread === owner.id)
                )
                    return 'approval';
                if (
                    this.s.turnInFlight(owner) ||
                    this.s.work(owner.id).some(runningWork) ||
                    this.s.collab.scheduledTurn(owner) ||
                    [...this.s.verifier.live.values()].some(v => v.thread === owner.id)
                )
                    return 'busy';
            }
        }
    }
    private sameLogin(left: string, right: string) {
        if (left === right) return true;
        const islands = this.s.db.settings.islands;
        const a = islands.find(i => i.id === left),
            b = islands.find(i => i.id === right);
        return !!a && !!b && loginSource(a) === loginSource(b);
    }
    // A free slot is not permission to pass an interrupted row on this login.
    // Also covers an earlier accepted row waiting for quota, a worktree or a writer.
    waitsForLogin(t: Task, a: Assignment) {
        if (current(a)) return false;
        const dest = a.recovery?.row.after.island ?? a.island;
        return t.assignments.some(b => {
            const r = current(b);
            return (
                r?.status === 'failed' &&
                r.failure?.reason === 'auth' &&
                !r.stopRequested &&
                !done(b) &&
                this.sameLogin(b.island, dest)
            );
        });
    }
    private blocked(
        t: Task,
        a: Assignment,
        row: RecoveryIntent,
        phase: 'login' | 'preview' | 'quota' | 'drain',
    ): RecoveryRow['blocked'] {
        if (!current(a) && checkStart(this.s, t, a, row.after.permission)?.blocked) return 'capability';
        const blocked = this.threadBlock(a);
        if (blocked) return blocked;
        if (a.permission !== 'read' && row.after.permission !== 'read') {
            const login =
                phase !== 'preview' &&
                row.reason === 'auth' &&
                row.after.island === a.island &&
                !a.executionGrant &&
                !a.recovery?.command;
            const sameQueue = (b: Assignment) =>
                this.sameLogin(a.island, b.island) &&
                (b.recovery
                    ? b.recovery.row.reason === 'auth' && b.recovery.row.after.island === b.island
                    : current(b)?.failure?.reason === 'auth' || this.held(b.island));
            const conflicts = writeConflicts(this.s, t, a, a.writeScope, login ? sameQueue : undefined);
            if (conflicts.length) {
                if (phase === 'drain') this.conflictWaiters.add(t.id);
                return 'busy';
            }
        }
        const i = this.s.island(row.after.island),
            o = options(row.after),
            models = this.s.models[i.id];
        const moving = i.id !== a.island;
        if (moving && this.held(i.id)) return 'auth';
        try {
            validOptions(o, i.provider, i.preset, models, i.model);
            if (
                o.permission !== row.before.permission ||
                (a.permission !== 'full' && o.permission === 'full') ||
                (a.permission === 'read' && o.permission !== 'read')
            )
                return 'capability';
            if (moving && (o.mode || (row.before.access === 'turbo' && row.after.access === 'full')))
                return 'capability';
            if (o.model && (moving || models?.length) && !models?.some(m => m.model === o.model))
                return 'capability';
        } catch {
            return 'capability';
        }
    }
    revision(t: Task, a: Assignment, row: RecoveryIntent) {
        const destination = this.s.island(row.after.island);
        const r = current(a);
        return fingerprint(
            a.id,
            JSON.stringify([
                row,
                r?.id,
                r?.turns.at(-1),
                r?.status,
                a.island,
                a.model,
                a.effort,
                a.permission,
                a.budget,
                a.dependsOn,
                a.deliverables,
                a.writeScope,
                a.brief,
                t.goal,
                this.s.db.state.projects.find(p => p.id === t.project)?.extra,
                loginSource(this.s.island(a.island)),
                loginSource(destination),
                destination.preset,
                destination.exe,
                destination.args,
                destination.model,
                destination.effort,
            ]),
        );
    }
    // Both the board and formal commands use the same effective settings and
    // relay-family locks. Only the board's login flow may clear an auth hold.
    describe(t: Task, a: Assignment, reason: FailureReason, request: RecoveryRequest): RecoveryRow {
        const r = current(a);
        const destination = request.target ? this.s.island(request.target) : undefined;
        const login = !destination && !request.assignments;
        const i = this.s.island(a.island),
            dest = destination ?? i;
        const thread = r?.thread ? this.s.thread(r.thread) : undefined;
        const original =
            thread && r?.turns.length
                ? thread.options
                : turnOptions(
                      i,
                      {
                          model: a.model || '',
                          effort: a.effort,
                          permission: a.permission,
                          ...(a.fast && { fast: true as const }),
                      },
                      this.s.models[i.id],
                  );
        // An explicit Fast tier belongs to the source assignment, not the next provider.
        const transfer = { ...original };
        if (dest.id !== i.id) delete transfer.fast;
        const next = destination
            ? turnOptions(
                  dest,
                  {
                      ...transfer,
                      model: request.model ?? original.model,
                      effort: request.effort ?? original.effort,
                  },
                  this.s.models[dest.id],
              )
            : original;
        const progress =
            r?.failure?.progress ??
            (!r ? 'notStarted' : this.s.tasks.scope.endedWait(t, a) ? 'partial' : 'unknown');
        const fresh =
            !thread ||
            (progress === 'notStarted' &&
                r &&
                r.turns.length <= 1 &&
                (r.kind === 'dispatch' || r.kind === 'redispatch'));
        const row: RecoveryRow = {
            task: t.id,
            assignment: a.id,
            attempt: r?.id,
            turn: r?.turns.at(-1),
            reason,
            progress,
            before: settings(i, original),
            after: settings(dest, next),
            action:
                !destination && reason === 'quota'
                    ? 'resume'
                    : fresh
                      ? 'dispatch'
                      : destination || !thread.remote
                        ? 'relay'
                        : 'continue',
        };
        row.blocked = t.halted
            ? 'halted'
            : !r && !t.autoDispatch
              ? 'manual'
              : !login && this.held(dest.id)
                ? 'auth'
                : this.blocked(t, a, row, login ? 'login' : 'preview');
        return row;
    }
    private plan(request: RecoveryRequest) {
        const { island, target, assignments } = request;
        const source = loginSource(this.s.island(island));
        const destination = target ? this.s.island(target) : undefined;
        const login = !destination && !assignments;
        const islands = this.s.db.settings.islands
            .filter(i => (login ? loginSource(i) === source : i.id === island))
            .map(i => i.id);
        const rows: RecoveryRow[] = [],
            revisions: string[] = [];
        for (const t of this.s.tasks.tasks) {
            if (t.phase !== 'active') continue;
            for (const a of t.assignments) {
                if (!islands.includes(a.island) || done(a) || (assignments && !assignments.includes(a.id)))
                    continue;
                const r = current(a);
                if (
                    r &&
                    !(
                        r.status === 'failed' ||
                        r.status === 'paused' ||
                        (r.status === 'stopped' && r.errorMsg?.code === 'appClosed' && !r.stopRequested)
                    )
                )
                    continue;
                if (r?.stopRequested || (login && a.recovery?.command)) continue;
                if (a.recovery && !a.recovery.stale && !destination) continue;
                const reason =
                    r?.failure?.reason ??
                    a.recovery?.row.reason ??
                    (r?.status === 'paused'
                        ? 'quota'
                        : !r && this.held(a.island)
                          ? 'auth'
                          : !r && this.s.limits.held(a.island, a.model)
                            ? 'quota'
                            : undefined);
                // Login is not a general retry button. Other failures need an explicit selection.
                if (!reason || reason === 'work' || (login && reason !== 'auth')) continue;
                if (!destination && reason === 'quota' && r?.status !== 'paused') continue;
                const row = this.describe(t, a, reason, request);
                rows.push(row);
                revisions.push(
                    this.revision(t, a, row),
                    a.recovery?.revision ?? '',
                    JSON.stringify(
                        t.scopeRequests
                            ?.filter(q => q.assignment === a.id || q.owner === a.id)
                            .map(q => [q.id, q.state, q.expiresAt]),
                    ),
                );
            }
        }
        if (login) {
            const waiting = new Set(rows.filter(r => r.attempt && r.blocked).map(r => r.task));
            for (const row of rows)
                if (!row.attempt && !row.blocked && waiting.has(row.task)) row.blocked = 'busy';
        }
        const generation = this.s.db.state.loginHolds?.[source];
        return {
            source,
            login,
            islands,
            rows,
            version: fingerprint(source, JSON.stringify([islands, generation, revisions])),
        };
    }
    preview(request: RecoveryRequest): RecoveryPreview {
        check(
            request &&
                only(request, ['island', 'target', 'assignments', 'model', 'effort']) &&
                id(request.island) &&
                ids(request.assignments) &&
                (request.target === undefined || (id(request.target) && request.target !== request.island)) &&
                (request.model === undefined || (request.target && text(request.model, 150))) &&
                (request.effort === undefined || (request.target && text(request.effort, 24))),
        );
        const { islands, rows, version } = this.plan(request);
        const token = uuid();
        if (this.plans.size >= 32) this.plans.delete(this.plans.keys().next().value!);
        this.plans.set(token, { request: structuredClone(request), version });
        return { token, islands, rows };
    }
    // A stripped command pin must not turn a queued MCP request into an ordinary
    // persistent board recovery. Keep the original revision format for the latter.
    private queueRevision(t: Task, a: Assignment, row: RecoveryIntent, command?: TaskActionPin) {
        const version = this.revision(t, a, row);
        return command ? fingerprint(version, JSON.stringify(command)) : version;
    }
    // Stage only. Caller commits the whole selection and its receipt before advance().
    stage(t: Task, a: Assignment, row: RecoveryIntent, command?: TaskActionPin) {
        check(command || row.action !== 'redispatch');
        a.recovery = { row, revision: this.queueRevision(t, a, row, command), ...(command && { command }) };
        if (row.action === 'resume') {
            const at = this.s.limits.recoveryAt(row.after.island, row.after.model);
            if (at) a.recovery.resumeAt = at;
        }
        if (current(a)?.thread) delete this.s.thread(current(a)!.thread).resetOnce;
    }
    confirm(c: RecoveryConfirmation) {
        check(
            !this.s.closing &&
                c &&
                only(c, ['token', 'confirmed', 'full', 'uncertain']) &&
                id(c.token) &&
                c.confirmed === true &&
                ids(c.full) &&
                ids(c.uncertain),
        );
        const plan = this.plans.get(c.token);
        check(plan, tr('recovery.stale'));
        const { source, login, islands, rows, version } = this.plan(plan.request);
        check(version === plan.version, tr('recovery.stale'));
        const acknowledged = (row: RecoveryRow) =>
            row.progress !== 'unknown' || c.uncertain?.includes(row.assignment);
        const undecided = new Set(rows.filter(row => row.attempt && !acknowledged(row)).map(row => row.task));
        const selected = rows.filter(
            row => !row.blocked && acknowledged(row) && (!login || row.attempt || !undecided.has(row.task)),
        );
        for (const row of selected)
            check(
                !plan.request.target || row.after.permission !== 'full' || c.full?.includes(row.assignment),
                tr('recovery.full'),
            );
        this.plans.delete(c.token);
        const tasks = new Set<Task>();
        if (login) {
            // A preview marked busy is not approval to retry on release. With
            // nothing to admit or previously approved, keep the login gate intact.
            if (
                !selected.length &&
                rows.some(row => row.blocked === 'busy' || row.blocked === 'receipt') &&
                !this.s.tasks.tasks.some(t =>
                    t.assignments.some(
                        a => a.recovery && !a.recovery.stale && islands.includes(a.recovery.row.after.island),
                    ),
                )
            )
                return [];
            // A partial release must not drop skipped cold rows into ordinary
            // dispatch. Keep them reviewable, never as a live recovery intent.
            for (const row of rows) {
                if (
                    row.attempt ||
                    selected.includes(row) ||
                    row.blocked === 'manual' ||
                    row.blocked === 'halted'
                )
                    continue;
                const t = this.s.tasks.task(row.task),
                    a = this.s.tasks.assignment(t, row.assignment);
                a.recovery = { row, revision: this.revision(t, a, row), stale: true };
            }
            if (this.s.db.state.loginHolds) delete this.s.db.state.loginHolds[source];
            for (const t of this.s.tasks.tasks)
                if (
                    t.assignments.some(
                        a =>
                            islands.includes(a.island) ||
                            (a.recovery && islands.includes(a.recovery.row.after.island)),
                    )
                )
                    tasks.add(t);
        }
        for (const row of selected) {
            const t = this.s.tasks.task(row.task),
                a = this.s.tasks.assignment(t, row.assignment);
            this.stage(t, a, row);
            tasks.add(t);
        }
        this.s.tasks.save();
        for (const t of tasks) this.s.tasks.advance(t);
        return selected.map(row => row.assignment);
    }

    // A preview of the dispatch queue must neither consume an approval nor mark it stale.
    waitingForQuota(t: Task, a: Assignment) {
        const q = a.recovery!;
        if (q.stale || q.row.action !== 'dispatch' || current(a)) return false;
        try {
            return this.revision(t, a, q.row) === q.revision && !this.blocked(t, a, q.row, 'quota');
        } catch {
            return false;
        }
    }
    ready(t: Task, a: Assignment) {
        const q = a.recovery!;
        if (q.stale || done(a) || current(a)?.stopRequested) return false;
        if (typeof q.resumeAt === 'number' && q.resumeAt > Date.now()) return false;
        try {
            if (
                this.queueRevision(t, a, q.row, q.command) === q.revision &&
                (q.command ? this.actions.ready(t, a, q) : q.row.action !== 'redispatch')
            ) {
                const issue = this.blocked(t, a, q.row, 'drain');
                if (!issue) return !this.s.limits.executionHeld(q.row.after.island, q.row.after.model);
                if (issue === 'auth' || issue === 'busy') return false;
            }
        } catch {
            /* Removed destination or stale approval. */
        }
        q.stale = true;
        this.s.tasks.save();
        return false;
    }
}
