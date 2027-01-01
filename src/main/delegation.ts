import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { modelEntry } from '../shared/agents';
import {
    APPROVAL_TIMEOUT_MS,
    DELEGATION_RETENTION_MS,
    delegationAccess,
    retainedDelegation,
    supportsReadonly,
    workerAccessLabel,
    workerModelMissing,
    type DelegationBlock,
    type DelegationConfirmation,
    type DelegationInterruption,
    type DelegationPreview,
    type DelegationRequest,
    type LimitedDelegation,
    type LimitedDelegationScope,
} from '../shared/collab';
import { concat, fields, msg, tr, type Msg } from '../shared/i18n';
import { modelLabel } from '../shared/model-name';
import { current, ownerOf, taskPath } from '../shared/tasks';
import {
    removalPending,
    type Decision,
    type Island,
    type Options,
    type Permission,
    type Thread,
} from '../shared/types';
import type { Run } from './providers/types';
import { WorkerFailure } from './collab-mcp';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check, id, uuid, validOptions } from './store';
import { loginSource, turnOptions } from './task-recovery';
import { place } from './worktree';

// Only new workers inherit the calling turn's permission. A restricted worker cannot pass on full access.
export function workerPermission(
    permission: Permission,
    ceiling: Thread['workerAccess'],
    island: Pick<Island, 'provider' | 'preset'>,
    access?: 'readonly' | 'ask' | 'full',
): Permission {
    const full = permission === 'full' && (!ceiling || ceiling === 'full');
    check(
        access !== 'full' || full,
        'Full worker access requires a full-access or Turbo parent and a compatible target',
    );
    if (access === 'readonly' || permission === 'read' || ceiling === 'read') {
        check(
            supportsReadonly(island),
            'This ACP island cannot guarantee read-only access. Check coopland_list_islands for supportsReadonly: true. Do not retry with ask or full, or switch islands without consent.',
        );
        return 'read';
    }
    return full ? 'full' : 'ask';
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const dedup = (parent: string, target: string, o: Options, hash: string) =>
    fingerprint(parent, JSON.stringify([target, o.model, o.effort, o.permission, hash]));
const reserved = (r: DelegationRequest) => r.state === 'awaiting_approval' || r.state === 'launching';
const pair = (r: DelegationRequest) => r.fromIsland + '>' + r.toIsland;
const only = (v: object, keys: string[]) =>
    !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
const route = (i: Island) => [
    i.id,
    i.provider,
    i.preset,
    i.exe,
    i.args,
    i.home,
    loginSource(i),
    i.proxyMode,
    i.workerMemory,
    i.model,
    i.workerModel,
    i.effort,
    i.defaultMode,
];
const directory = (p: string) => {
    try {
        return fs.statSync(p).isDirectory() ? fs.realpathSync.native(p) : null;
    } catch {
        return null;
    }
};
const blockMessages: Record<DelegationBlock, string> = {
    quota: 'Island quota paused',
    auth: 'Island login required',
    budget: 'Task budget exhausted',
    halted: 'Task halted',
    slots: 'Concurrent worker limit',
    duplicate: 'Duplicate worker delegation pending',
    workspace: 'Workspace unavailable',
};

export function failure(code: string, message: string, r?: DelegationRequest) {
    return new WorkerFailure({
        code,
        message,
        workerCreated: !!r?.workerThreadId,
        worker: r?.workerThreadId,
        retainedId: r && retainedDelegation(r) ? r.id : undefined,
        doNotRetryAutomatically: true,
    });
}

interface Waiting {
    run: Run;
    signal: AbortSignal;
    abort: () => void;
    resolve: (worker: Thread) => void;
    reject: (error: unknown) => void;
}

// The persisted row is the reservation. There is no separate counter that can leak
// when a transport disconnects or a provider ends a turn before the timer fires.
export class Delegations {
    private waiting = new Map<string, Waiting>();
    private previews = new Map<string, string>();
    private timer?: ReturnType<typeof setTimeout>;
    constructor(
        private s: Service,
        private card: (t: Thread) => void,
    ) {}
    private get rows() {
        return this.s.db.delegations;
    }
    reservations(parent: string) {
        return this.rows.filter(r => r.parentThread === parent && reserved(r)).length;
    }
    private revision(r: DelegationRequest, p: Thread, i: Island) {
        const s = this.s,
            { task, a } = ownerOf(s.db.state, p),
            project = s.db.state.projects.find(x => x.id === p.project),
            cwd = place(s, p).cwd,
            model = modelEntry(i, s.models[i.id], r.options.model);
        // Hash the effective environment, not display preferences or credentials.
        return fingerprint(
            r.id,
            JSON.stringify([
                r.parentTurn,
                p.id,
                p.project,
                p.delegatedFrom,
                p.workerAccess,
                p.options.permission,
                p.options.mode,
                route(s.island(p.island)),
                route(i),
                r.title,
                r.options,
                r.promptHash,
                r.createdAt,
                model?.model,
                model?.defaultEffort,
                i.turnBudget?.[r.options.effort],
                project?.path,
                cwd,
                directory(cwd),
                project?.extra?.map(x => [x, directory(x)]),
                task?.id,
                task?.phase,
                task?.coordinator?.thread,
                task?.coordinator?.options.permission,
                a?.id,
                a?.island,
                a?.writeScope,
                a?.permission,
                a?.model,
                a && current(a)?.id,
            ]),
        );
    }
    private staleReason(r: DelegationRequest, p: Thread, i: Island) {
        const s = this.s,
            { task, a } = ownerOf(s.db.state, p),
            o = r.options,
            list = s.models[i.id];
        if (
            p.project !== r.project ||
            p.island !== r.fromIsland ||
            p.council ||
            p.archivedAt != null ||
            p.relayTo ||
            !s.collab.canStart(p) ||
            r.depth !== (p.delegatedFrom?.depth ?? 0) + 1
        )
            return 'parent_changed';
        if (
            task?.id !== r.task ||
            a?.id !== r.assignment ||
            (task && task.phase !== 'active') ||
            (p.task && !task) ||
            (p.assignment && !a)
        )
            return 'task_changed';
        if (
            (o.model && list?.length && !list.some(m => m.model === o.model)) ||
            (o.model === i.workerModel && workerModelMissing(i, list))
        )
            return 'model_missing';
        if (
            !r.prompt.trim() ||
            digest(r.prompt) !== r.promptHash ||
            dedup(p.id, i.id, o, r.promptHash) !== r.dedupKey
        )
            return 'invalid_request';
        try {
            validOptions(o, i.provider, i.preset, list, i.model);
            const provider = s.island(p.island).provider;
            for (const ceiling of [
                p.options,
                s.active.get(p.id)?.options,
                p.role === 'coordinator' ? task?.coordinator?.options : undefined,
            ]) {
                if (!ceiling) continue;
                const access = delegationAccess(provider, ceiling, p.workerAccess);
                if (
                    (access === 'read' && o.permission !== 'read') ||
                    (o.permission === 'full' && access !== 'full') ||
                    (o.permission === 'read' && !supportsReadonly(i))
                )
                    return 'access_changed';
            }
        } catch {
            return 'options_changed';
        }
        if (this.revision(r, p, i) !== r.revision) return 'environment_changed';
    }
    private blocked(r: DelegationRequest, p: Thread, i: Island): DelegationBlock | undefined {
        const s = this.s,
            { task, a } = ownerOf(s.db.state, p);
        if (task?.halted) return 'halted';
        if (task && s.limits.exhausted(task, a)) return 'budget';
        if (s.tasks.recovery.held(i.id)) return 'auth';
        if (s.limits.executionHeld(i.id, r.options.model)) return 'quota';
        if (this.rows.some(x => x !== r && x.dedupKey === r.dedupKey && reserved(x))) return 'duplicate';
        if (!s.collab.freeSlots(p.id, !this.waiting.has(r.id))) return 'slots';
        const loc = place(s, p);
        if (!directory(loc.cwd) || s.checkpoints.exclusive.has(loc.key)) return 'workspace';
    }
    async request(
        run: Run,
        i: Island,
        title: string,
        options: Options,
        prompt: string,
        signal: AbortSignal,
        heading: Msg,
        detail: Msg,
    ) {
        this.tick();
        const s = this.s,
            p = run.thread,
            { task, a } = ownerOf(s.db.state, p),
            createdAt = Date.now(),
            key = uuid(),
            promptHash = digest(prompt);
        check(
            s.collab.cfg.enabled &&
                !s.closing &&
                !signal.aborted &&
                run.localTurn &&
                !run.cancel &&
                !run.n.ended &&
                s.active.get(p.id) === run &&
                s.thread(p.id) === p &&
                !p.council,
            'Request expired',
        );
        const r: DelegationRequest = {
            id: key,
            approvalId: key,
            parentThread: p.id,
            parentTurn: run.localTurn,
            project: p.project,
            task: task?.id,
            assignment: a?.id,
            depth: (p.delegatedFrom?.depth ?? 0) + 1,
            fromIsland: p.island,
            toIsland: i.id,
            title,
            options,
            prompt,
            promptHash,
            dedupKey: dedup(p.id, i.id, options, promptHash),
            revision: '',
            createdAt,
            expiresAt: createdAt + DELEGATION_RETENTION_MS,
            state: 'awaiting_approval',
        };
        r.revision = this.revision(r, p, i);
        const stale = this.staleReason(r, p, i);
        if (stale) throw failure(stale, 'Worker settings no longer available: ' + stale);
        // A disconnected caller can miss the success response. Return the
        // existing worker for the same intent in the same turn, not a new
        // pair-authorized launch. A later turn can request the work anew.
        const prior = this.rows.find(
            x => x.state === 'launched' && x.parentTurn === r.parentTurn && x.dedupKey === r.dedupKey,
        );
        if (prior) {
            const child = s.db.state.threads.find(
                t =>
                    t.id === prior.workerThreadId &&
                    t.delegationId === prior.id &&
                    t.delegatedFrom?.thread === p.id &&
                    !removalPending(s.db.state, t.id),
            );
            if (child) return child;
            throw failure('already_launched', 'This request was already dispatched.', prior);
        }
        const blocked = this.blocked(r, p, i);
        if (blocked)
            throw failure(
                blocked === 'auth' ? 'auth_required' : blocked === 'quota' ? 'quota_paused' : blocked,
                blockMessages[blocked],
            );
        // A retry of a timed-out/interrupted request must ask again even if
        // another request has since enabled the pair. An invalid *live*
        // approval (e.g. a disappeared model) was never retained for retry.
        const retry = this.rows.some(
            x => x.dedupKey === r.dedupKey && retainedDelegation(x) && x.reason !== 'changed',
        );
        this.rows.push(r);
        if (!retry && options.permission !== 'full' && s.collab.cfg.pairs.includes(pair(r)))
            return this.launch(r, p, i, 'auto');
        try {
            s.db.save();
        } catch (e) {
            const index = this.rows.indexOf(r);
            if (index !== -1) this.rows.splice(index, 1);
            throw e;
        }
        return new Promise<Thread>((resolve, reject) => {
            const abort = () => this.interrupt(r, 'transport_aborted');
            this.waiting.set(key, { run, signal, abort, resolve, reject });
            signal.addEventListener('abort', abort, { once: true });
            run.approvals.set(key, d => this.decide(r, d));
            this.arm();
            try {
                run.n.emit('approval.requested', {
                    id: key,
                    delegationId: key,
                    collabTarget: i.id,
                    ...fields('title', heading),
                    ...fields('reason', detail),
                    session: options.permission !== 'full',
                });
            } catch (e) {
                this.detach(r);
                r.state = 'stale';
                r.staleReason = 'approval_failed';
                reject(e);
                this.save();
            }
        });
    }
    private detach(r: DelegationRequest) {
        const w = this.waiting.get(r.id);
        if (w) {
            this.waiting.delete(r.id);
            w.run.approvals.delete(r.id);
            w.signal.removeEventListener('abort', w.abort);
        }
        return w;
    }
    private resolved(w: Waiting, r: DelegationRequest, decision: Decision | 'expired' | 'interrupted') {
        const auto = decision === 'expired' || decision === 'interrupted',
            data = { id: r.id, delegationId: r.id, decision, by: auto ? 'auto' : 'user', reason: r.reason };
        if (auto) {
            const box = this.s.monitor.box;
            const item = box.items.find(
                x => x.kind === 'approval' && x.request === r.id && x.thread === r.parentThread,
            );
            if (item?.state === 'closed' && item.closedBy === 'auto') {
                // turn.ended can close the original item before Collaboration.ended runs.
                item.state = 'expired';
                Object.assign(item, fields('detail', msg('thread.approvalExpired')));
                box.save();
            } else if (item) box.close(x => x === item, 'auto', msg('thread.approvalExpired'));
        }
        if (this.s.closing) this.s.db.add(r.parentThread, r.parentTurn, 'approval.resolved', data);
        else w.run.n.emit('approval.resolved', data);
    }
    private decide(r: DelegationRequest, decision: Decision) {
        const w = this.waiting.get(r.id),
            s = this.s;
        check(w && r.state === 'awaiting_approval', tr('thread.approvalExpired'));
        if (Date.now() >= r.createdAt + APPROVAL_TIMEOUT_MS) {
            this.interrupt(r, 'timeout');
            throw Error(tr('thread.approvalExpired'));
        }
        if (
            s.closing ||
            w.signal.aborted ||
            w.run.cancel ||
            w.run.n.ended ||
            s.active.get(r.parentThread) !== w.run ||
            w.run.localTurn !== r.parentTurn
        ) {
            this.interrupt(
                r,
                s.closing ? 'app_closed' : w.signal.aborted ? 'transport_aborted' : 'parent_ended',
            );
            throw Error(tr('thread.approvalExpired'));
        }
        check(
            decision !== 'session' || r.options.permission !== 'full',
            tr('provider.cannotGrantThreadWidePermissionForThis'),
        );
        if (decision === 'deny') {
            this.detach(r);
            this.finish(r, 'denied', 'user');
            w.reject(failure('user_denied', 'User denied worker delegation.'));
            this.resolved(w, r, decision);
            this.save();
            return;
        }
        const p = w.run.thread,
            i = s.db.settings.islands.find(x => x.id === r.toIsland);
        const issue =
            !s.collab.cfg.enabled || !i || removalPending(s.db.state, p.id) || !s.db.state.threads.includes(p)
                ? 'cancelled'
                : (this.staleReason(r, p, i) ?? this.blocked(r, p, i));
        this.detach(r);
        if (issue || !i) {
            if (issue === 'cancelled') this.finish(r, 'cancelled', 'auto');
            else {
                r.state = 'stale';
                r.staleReason = issue;
            }
            r.reason = issue === 'cancelled' ? 'cancelled' : 'changed';
            w.reject(failure(issue ?? 'changed', 'Approval expired: ' + issue, r));
            this.resolved(w, r, 'expired');
            this.save();
            return;
        }
        let applied: Decision = decision;
        try {
            const child = this.launch(r, p, i);
            if (decision === 'session' && !s.collab.cfg.pairs.includes(pair(r))) {
                try {
                    s.settings({
                        ...s.db.settings,
                        collab: { ...s.collab.cfg, pairs: [...s.collab.cfg.pairs, pair(r)] },
                    });
                } catch {
                    applied = 'allow';
                    throw failure(
                        'pair_not_saved',
                        'Worker created, but the island pair could not be saved.',
                        r,
                    );
                }
            }
            w.resolve(child);
        } catch (e) {
            w.reject(e);
        } finally {
            this.resolved(w, r, applied);
        }
    }
    private finish(
        r: DelegationRequest,
        state: 'denied' | 'cancelled' | 'superseded' | 'launched' | 'archived_expired',
        by: 'user' | 'auto',
    ) {
        this.previews.delete(r.id);
        r.state = state;
        r.closedAt = Date.now();
        r.closedBy = by;
    }
    private supersede(r: DelegationRequest) {
        for (const other of this.rows)
            if (other !== r && other.dedupKey === r.dedupKey && retainedDelegation(other)) {
                this.finish(other, 'superseded', 'auto');
                other.supersededBy = r.workerThreadId ?? r.id;
            }
    }
    private interrupt(r: DelegationRequest, reason: DelegationInterruption | 'timeout') {
        const w = this.detach(r);
        if (!w) return;
        const timeout = reason === 'timeout';
        r.reason = reason;
        r.state = timeout ? 'expired_retained' : 'interrupted_retained';
        r.expiredAt = Date.now();
        this.supersede(r);
        w.reject(
            failure(
                timeout ? 'approval_timed_out' : 'approval_interrupted',
                (timeout
                    ? 'Approval timed out after 10 minutes.'
                    : reason === 'parent_ended'
                      ? 'No response to the approval request before the parent turn ended.'
                      : 'Approval interrupted: ' + reason + '.') +
                    ' No worker was created. Await user re-confirmation or cancellation. Do not automatically retry.',
                r,
            ),
        );
        this.resolved(w, r, timeout ? 'expired' : 'interrupted');
        this.save();
    }
    expire(parent: string, reason: DelegationInterruption) {
        for (const r of this.rows.slice()) {
            if (r.parentThread !== parent) continue;
            if (reason === 'parent_stopped') this.previews.delete(r.id);
            if (this.waiting.has(r.id)) this.interrupt(r, reason);
        }
    }
    close() {
        for (const r of this.rows.slice()) if (this.waiting.has(r.id)) this.interrupt(r, 'app_closed');
        this.previews.clear();
        clearTimeout(this.timer);
        this.s.db.onDelegationsClosed = undefined;
    }

    recover() {
        const db = this.s.db;
        db.onDelegationsClosed = rows => {
            const live: [Waiting, DelegationRequest][] = [];
            for (const r of rows) {
                this.previews.delete(r.id);
                const w = this.detach(r);
                if (w) {
                    w.reject(failure(r.reason ?? 'cancelled', 'Worker delegation cancelled.'));
                    live.push([w, r]);
                }
            }
            this.arm();
            for (const [w, r] of live) this.resolved(w, r, 'expired');
            this.syncInbox();
        };
        for (const r of this.rows) {
            if (r.reason !== 'app_closed') continue;
            const log = db.logs[r.parentThread] ?? [];
            if (
                log.some(e => e.kind === 'approval.requested' && e.data.id === r.id) &&
                !log.some(e => e.kind === 'approval.resolved' && e.data.id === r.id)
            )
                db.add(r.parentThread, r.parentTurn, 'approval.resolved', {
                    id: r.id,
                    delegationId: r.id,
                    decision: 'interrupted',
                    by: 'auto',
                    reason: 'app_closed',
                });
        }
        this.syncInbox();
        this.arm();
    }
    // One deadline timer, not a polling loop. Recheck wall time also at the
    // point of use, since system sleep can postpone timer callbacks.
    private arm() {
        clearTimeout(this.timer);
        if (this.s.closing) return;
        let next = Infinity;
        for (const r of this.rows) {
            if (this.waiting.has(r.id)) next = Math.min(next, r.createdAt + APPROVAL_TIMEOUT_MS);
            else if (retainedDelegation(r)) next = Math.min(next, r.expiresAt);
        }
        if (next !== Infinity) {
            this.timer = setTimeout(() => this.tick(), Math.max(0, next - Date.now()));
            this.timer.unref();
        }
    }
    tick(now = Date.now()) {
        for (const r of this.rows.slice())
            if (this.waiting.has(r.id) && now >= r.createdAt + APPROVAL_TIMEOUT_MS)
                this.interrupt(r, 'timeout');
        let dirty = false;
        for (const r of this.rows)
            if (retainedDelegation(r) && now >= r.expiresAt) {
                this.finish(r, 'archived_expired', 'auto');
                dirty = true;
            }
        if (dirty) this.save();
        else this.arm();
    }
    private save() {
        this.s.db.save();
        this.syncInbox();
        this.arm();
        if (!this.s.closing) this.s.pushIndex();
    }
    private syncInbox() {
        const s = this.s,
            box = s.monitor.box,
            rows = new Map(this.rows.map(r => [r.id, r]));
        for (const item of box.items) {
            if (!item.delegationId || item.state !== 'open') continue;
            const r = rows.get(item.delegationId);
            if (!r || (!retainedDelegation(r) && r.state !== 'launching'))
                box.close(
                    x => x === item,
                    r?.closedBy,
                    r?.state === 'archived_expired' ? msg('chat.expired') : undefined,
                );
        }
        for (const r of this.rows) {
            if (!retainedDelegation(r)) continue;
            const key = 'delegation:' + r.id;
            if (box.has(key)) {
                // An environment change can invalidate a reminder after it was
                // delivered. Keep the original notification and its timestamp.
                if (r.state === 'stale') {
                    const item = box.items.find(x => x.key === key && x.state === 'open');
                    if (item && item.detailMsg?.code !== 'recovery.stale') {
                        Object.assign(item, fields('detail', msg('recovery.stale')));
                        box.save();
                    }
                }
                continue;
            }
            const from = s.island(r.fromIsland),
                to = s.island(r.toIsland);
            const reason =
                r.reason === 'timeout'
                    ? msg('verify.timeout', { n: APPROVAL_TIMEOUT_MS / 60_000 })
                    : msg(r.reason === 'app_closed' ? 'appClosed' : 'kind.interrupted');
            const detail =
                r.state === 'stale'
                    ? msg('recovery.stale')
                    : concat(
                          msg('collab.name'),
                          ' · ',
                          reason,
                          ' · ',
                          msg('task.pendingPlan'),
                          ' · ',
                          r.options.model
                              ? modelLabel(r.options.model, s.models[to.id])
                              : msg('collab.default'),
                          ' · ',
                          msg(workerAccessLabel(r.options.permission, to.provider)),
                          ' · ',
                          r.id.slice(0, 8),
                      );
            // Reuse the non-actionable interruption kind until the board owns
            // re-confirmation. Never give a retained item a live request handle.
            box.add({
                kind: 'interrupted',
                key,
                delegationId: r.id,
                thread: r.parentThread,
                turn: r.parentTurn,
                ...fields('title', msg('collab.fromTo', { from: from.name, to: to.name })),
                ...fields('detail', detail),
            });
        }
    }
    private retained(key: string) {
        check(id(key) && !this.s.closing);
        this.tick();
        const r = this.rows.find(x => x.id === key);
        check(r && retainedDelegation(r), tr('thread.approvalExpired'));
        const s = this.s,
            p = s.db.state.threads.find(t => t.id === r.parentThread),
            i = s.db.settings.islands.find(x => x.id === r.toIsland);
        if (
            !s.collab.cfg.enabled ||
            !p ||
            !i ||
            p.relayTo ||
            p.archivedAt != null ||
            removalPending(s.db.state, r.parentThread) ||
            (r.task && !s.db.state.tasks.some(t => t.id === r.task))
        ) {
            this.save();
            throw Error(tr('thread.approvalExpired'));
        }
        return { r, p, i };
    }
    private review(r: DelegationRequest, p: Thread, i: Island) {
        if (r.state === 'stale') return;
        const issue = this.staleReason(r, p, i);
        if (issue) {
            r.state = 'stale';
            r.staleReason = issue;
            this.previews.delete(r.id);
            this.save();
            return;
        }
        return this.blocked(r, p, i);
    }
    preview(key: string): DelegationPreview {
        const { r, p, i } = this.retained(key);
        this.previews.delete(key);
        const blocked = this.review(r, p, i);
        const preview: DelegationPreview = {
            ...r,
            options: { ...r.options },
            requiresFullConfirm: r.options.permission === 'full',
            blocked,
        };
        if (blocked === 'quota') preview.resetsAt = this.s.collab.quota(i, r.options.model).resetsAt;
        if (!blocked && r.state !== 'stale') {
            preview.token = uuid();
            this.previews.set(key, preview.token);
        }
        return preview;
    }
    confirm(input: DelegationConfirmation) {
        check(
            only(input, ['token', 'confirmed', 'confirmFull']) &&
                id(input.token) &&
                input.confirmed === true &&
                (input.confirmFull === undefined || input.confirmFull === true),
        );
        const key = [...this.previews].find(([, token]) => token === input.token)?.[0];
        check(key, tr('thread.approvalExpired'));
        const { r, p, i } = this.retained(key);
        check(r.options.permission !== 'full' || input.confirmFull === true, tr('flow.confirmRequired'));
        this.previews.delete(key);
        const blocked = this.review(r, p, i);
        check(
            r.state !== 'stale' && !blocked,
            blocked ? blockMessages[blocked] : tr('thread.approvalExpired'),
        );
        r.reconfirmedAt = Date.now();
        return { worker: this.launch(r, p, i).id };
    }
    cancel(key: string) {
        const { r } = this.retained(key);
        this.finish(r, 'cancelled', 'user');
        r.reason = 'cancelled';
        this.save();
    }
    private launch(r: DelegationRequest, p: Thread, i: Island, by: 'auto' | 'user' = 'user') {
        const s = this.s,
            db = s.db,
            prompt = r.prompt;
        const child: Thread = {
            id: uuid(),
            project: p.project,
            island: i.id,
            title: r.title,
            options: turnOptions(i, r.options, s.models[i.id]),
            workerAccess: r.options.permission,
            delegationId: r.id,
            delegatedFrom: { thread: p.id, turn: r.parentTurn, depth: r.depth },
        };
        // Persist a non-replayable intent before creating the thread. createWorker
        // saves immediately, so prepare the same shape here to commit both together.
        r.state = 'launching';
        const duplicates = this.rows
            .filter(x => x.dedupKey === r.dedupKey && retainedDelegation(x))
            .map(x => ({ row: x, before: { ...x } }));
        try {
            db.save();
            check(!s.closing);
            db.state.threads.push(child);
            db.work[child.id] = [];
            this.finish(r, 'launched', by);
            r.workerThreadId = child.id;
            r.launchedAt = Date.now();
            this.supersede(r);
            db.save();
        } catch (e) {
            const index = db.state.threads.indexOf(child);
            if (index !== -1) db.state.threads.splice(index, 1);
            delete db.work[child.id];
            for (const { row, before } of duplicates) {
                delete row.closedBy;
                delete row.closedAt;
                delete row.supersededBy;
                Object.assign(row, before);
            }
            delete r.workerThreadId;
            delete r.launchedAt;
            delete r.closedBy;
            delete r.closedAt;
            r.prompt = prompt;
            r.state = 'stale';
            r.staleReason = 'interrupted_during_launch';
            this.save();
            throw e;
        }
        try {
            s.send(child.id, prompt, r.options);
        } catch {
            throw failure('worker_send_failed', 'Worker created; check its conversation before retrying.', r);
        } finally {
            this.card(child);
            this.syncInbox();
            this.arm();
            s.pushIndex();
        }
        return child;
    }
}

// Previews only. The shared consent surface is not connected yet. Nothing in
// the worker or task launch paths accepts these IDs as proof of approval.
export class LimitedDelegations {
    private proposals = new Map<string, { value: LimitedDelegation; revision: string }>();
    constructor(private s: Service) {}
    private revision(scope: LimitedDelegationScope) {
        const { task, assignment, island, model, paths, ceiling, expiresAt } = scope;
        check(
            id(task) &&
                id(assignment) &&
                id(island) &&
                typeof model === 'string' &&
                model.trim() &&
                Array.isArray(paths) &&
                paths.length > 0 &&
                paths.length <= 256 &&
                new Set(paths).size === paths.length &&
                (ceiling === 'read' || ceiling === 'ask') &&
                Number.isSafeInteger(expiresAt) &&
                expiresAt > Date.now() &&
                !this.s.closing &&
                this.s.collab.cfg.enabled,
        );
        const t = this.s.tasks.task(task),
            a = this.s.tasks.assignment(t, assignment),
            i = this.s.island(island),
            project = this.s.db.state.projects.find(p => p.id === t.project);
        check(
            project &&
                t.phase === 'active' &&
                !t.halted &&
                a.island === island &&
                (a.model || i.model) === model &&
                (!this.s.models[island]?.length || this.s.models[island].some(m => m.model === model)) &&
                (ceiling === 'read' ? supportsReadonly(i) : a.permission !== 'read'),
        );
        for (const path of paths)
            check(a.writeScope.includes(path) && taskPath(path, false, project.extra).path === path);
        return fingerprint(
            task,
            JSON.stringify([
                t.planRevision,
                project.path,
                project.extra,
                route(i),
                a.id,
                a.permission,
                a.model,
                a.writeScope,
                a.worktree?.folder,
                current(a)?.id,
            ]),
        );
    }
    preview(scope: LimitedDelegationScope): LimitedDelegation {
        check(only(scope, ['task', 'assignment', 'island', 'model', 'paths', 'ceiling', 'expiresAt']));
        const revision = this.revision(scope);
        const value: LimitedDelegation = {
            ...scope,
            paths: [...scope.paths],
            id: uuid(),
            enabled: false,
            state: 'pending',
        };
        this.proposals.set(value.id, { value, revision });
        return this.status(value.id);
    }
    status(key: string): LimitedDelegation {
        const row = this.proposals.get(key);
        check(row);
        const { value, revision } = row;
        if (value.state === 'pending') {
            if (Date.now() >= value.expiresAt) value.state = 'expired';
            else
                try {
                    if (this.revision(value) !== revision) value.state = 'stale';
                } catch {
                    value.state = 'stale';
                }
        }
        return { ...value, paths: [...value.paths] };
    }
    revoke(key: string) {
        const row = this.proposals.get(key);
        check(row && this.status(key).state === 'pending');
        row.value.state = 'revoked';
        row.value.revokedAt = Date.now();
        return this.status(key);
    }
    clear() {
        this.proposals.clear();
    }
}
