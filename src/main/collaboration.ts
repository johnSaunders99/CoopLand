import { resetAt, groupedUsage, agyGroup } from '../shared/quota';
import { ledger, tokenSum } from '../shared/ledger';
import type { Service } from './service';
import { McpServer, tools, firstObject } from './collab-mcp';
import { approval, type Run } from './providers/types';
import { check, uuid, validOptions } from './store';
import { collabDefaults, islandPurpose, workerAccessLabel } from '../shared/collab';
import { effectiveEffort, effortChoices, isAgy, modelEfforts, modelEntry } from '../shared/agents';
import {
    firstThreadTitle,
    type Thread,
    type Island,
    type Options,
    type Permission,
    type WorkerReport,
} from '../shared/types';
import { concat, effortMessage, msg, type Msg } from '../shared/i18n';
import type { WorkItem } from '../shared/work';
import { finalVerify, type Verification } from '../shared/verify';
import { verifyReport } from './verify';
import { sourceLog } from './relay';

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
        check(island.provider !== 'acp', 'This ACP island cannot guarantee read-only access');
        return 'read';
    }
    return full ? 'full' : 'ask';
}

export class Collaboration {
    private points = new Map<string, NonNullable<Run['afterPoint']>>();
    private reservations = new Map<string, number>();
    private pending = new Map<
        string,
        {
            run: Run;
            expire: () => void;
        }
    >();
    private timers = new Map<string, ReturnType<typeof setTimeout>>();
    // 24b: workers whose completed turn is being verified. Their report waits until it finishes.
    private verifying = new Map<string, Promise<unknown>>();
    private server = new McpServer(
        id => this.toolsFor(this.s.thread(id)),
        (id, name, args, signal) => this.call(id, name, args, signal),
    );
    constructor(private s: Service) {}
    get cfg() {
        return this.s.db.settings.collab ?? collabDefaults;
    }
    // B: a relay destination can read the conversation it came from, even with collaboration off. Other conversations
    // never list that tool, so it costs them nothing.
    private source(t: Thread) {
        const id = t.relayFrom?.thread;
        return id ? this.s.db.state.threads.find(x => x.id === id) : undefined;
    }
    private toolsFor(t: Thread) {
        const own = this.cfg.enabled
            ? tools.filter(
                  x =>
                      x.name !== 'coopland_read_source' &&
                      (x.name !== 'coopland_start_worker' || this.canStart(t)),
              )
            : [];
        return this.source(t) ? [...own, tools.find(x => x.name === 'coopland_read_source')!] : own;
    }
    endpoint(id: string) {
        const t = this.s.db.state.threads.find(x => x.id === id);
        return t && (this.cfg.enabled || this.source(t)) ? this.server.endpoint(id) : undefined;
    }
    forget(id: string) {
        this.points.delete(id);
        this.server.forget(id);
        this.expire(id);
        clearTimeout(this.timers.get(id));
        this.timers.delete(id);
    }
    close() {
        for (const p of this.pending.values()) p.expire();
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        this.server.close();
    }
    expire(id: string) {
        for (const p of this.pending.values()) if (p.run.thread.id === id) p.expire();
    }
    private canStart(t: Thread) {
        return (t.delegatedFrom?.depth ?? 0) < (this.cfg.nested ? 2 : 1);
    }
    private children(id: string) {
        return this.s.db.state.threads.filter(t => t.delegatedFrom?.thread === id);
    }
    private defaults(i: Island, model?: string) {
        const entry = modelEntry(i, this.s.models[i.id], model),
            levels = modelEfforts(i, entry);
        return {
            model: model || i.model || entry?.model || '',
            effort: [i.effort, entry?.defaultEffort].find(e => e && levels.includes(e)) || '',
        };
    }
    private quota(i: Island, model?: string) {
        const q = this.s.limits.values[i.id],
            actual = this.defaults(i, model).model,
            grouped = isAgy(i) && groupedUsage(q, actual);
        const paused = this.s.db.state.threads.some(
            t =>
                t.island === i.id &&
                this.s.limits.waiting(t) &&
                (!q || q.observedAt <= (this.s.limits.last(t)?.at ?? 0)) &&
                (!grouped ||
                    this.defaults(i, t.options.model).model === actual ||
                    (!!agyGroup(actual) &&
                        agyGroup(this.defaults(i, t.options.model).model) === agyGroup(actual))),
        );
        if (grouped)
            return { known: true, ...grouped, blocked: grouped.blocked || paused, windows: q!.windows };
        return {
            known: !!q,
            resetsAt: resetAt(q),
            groups: [],
            blockedGroups: [],
            blocked:
                this.s.limits.held(i.id) ||
                q?.allowed === false ||
                paused ||
                !!q?.windows.some(
                    w => !w.inactive && w.usedPct >= 100 && (w.resetsAt === null || w.resetsAt > Date.now()),
                ),
            windows: q?.windows ?? [],
        };
    }
    private available(i: Island, model?: string) {
        const q = this.quota(i, model);
        check(
            !q.blocked,
            'Island quota paused; resets: ' + (q.resetsAt ? new Date(q.resetsAt).toISOString() : 'unknown'),
        );
    }
    private agreed(
        run: Run,
        island: Island,
        title: string,
        options: Options,
        prompt: string,
        signal: AbortSignal,
    ) {
        const id = uuid(),
            pair = run.island.id + '>' + island.id;
        if (options.permission !== 'full' && this.cfg.pairs.includes(pair)) return Promise.resolve();
        return new Promise<void>((resolve, reject) => {
            const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', expire);
                this.pending.delete(id);
            };
            const expire = () => {
                finish();
                run.approvals.delete(id);
                run.n.emit('approval.resolved', { id, decision: 'deny', by: 'auto' });
                reject(Error('No response'));
            };
            const timer = setTimeout(expire, 600000);
            this.pending.set(id, { run, expire });
            signal.addEventListener('abort', expire, { once: true });
            const heading = msg('collab.fromTo', { from: run.island.name, to: island.name });
            const known = this.defaults(island, options.model),
                hint = concat(known.model ? known.model + ' · ' : '', effortMessage(known.effort));
            const fallback = (value: string | Msg) =>
                value ? msg('collab.knownDefault', { value }) : msg('collab.default');
            const detail = msg('collab.request', {
                title,
                model: options.model || fallback(known.model),
                effort: effortMessage(options.effort) || fallback(known.effort ? hint : ''),
                access: msg(workerAccessLabel(options.permission, island.provider)),
                prompt,
            });
            approval(
                run,
                id,
                heading,
                detail,
                d => {
                    finish();
                    if (d === 'deny') {
                        reject(Error('User denied'));
                        return;
                    }
                    try {
                        if (d === 'session' && !this.cfg.pairs.includes(pair))
                            this.s.settings({
                                ...this.s.db.settings,
                                collab: { ...this.cfg, pairs: [...this.cfg.pairs, pair] },
                            });
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                },
                options.permission !== 'full',
                undefined,
                undefined,
                { collabTarget: island.id },
            );
            if (signal.aborted) expire();
        });
    }
    private status(t: Thread) {
        const s = this.s,
            logs = s.db.logs[t.id] ?? [],
            last = s.limits.last(t),
            r = s.active.get(t.id),
            usage = ledger(logs);
        // The ledger already holds the latest *reported* counters for each turn, including live reports.
        const tokens = tokenSum(usage.total) ?? null;
        const start = logs.find(e => e.kind === 'turn.started')?.at ?? Date.now();
        const state = r
            ? r.approvals.size
                ? 'awaiting_approval'
                : 'running'
            : this.verifying.has(t.id)
              ? 'verifying'
              : last?.data.status === 'limit'
                ? 'quota_paused'
                : last?.data.status === 'interrupted'
                  ? 'stopped'
                  : last?.data.status === 'completed'
                    ? 'completed'
                    : 'failed';
        const v = r ? undefined : this.verification(t, last?.turnId);
        return {
            worker: t.id,
            title: t.title,
            island: t.island,
            status: state,
            activity: usage.activity,
            elapsedMs: Math.max(0, (r ? Date.now() : (last?.at ?? start)) - start),
            tokens,
            ...(v
                ? {
                      verification: {
                          status: v.status,
                          command: v.command,
                          exitCode: v.exitCode,
                          ms: v.ms,
                          ...(v.others ? { others: true } : {}),
                      },
                  }
                : {}),
        };
    }
    // The last automatic verification of a worker turn, from the worker's own log.
    private verification(t: Thread, turn?: string) {
        const rows = this.s.db.logs[t.id] ?? [];
        if (!turn) return undefined;
        for (let i = rows.length - 1; i >= 0; i--) {
            const e = rows[i];
            if (e.kind === 'verify' && e.turnId === turn && e.data.auto) return e.data as Verification;
        }
    }
    private reply(t: Thread) {
        const last = this.s.limits.last(t);
        return (
            this.s.db.logs[t.id]
                ?.slice()
                .reverse()
                .find(
                    e =>
                        e.turnId === last?.turnId &&
                        e.kind === 'message.done' &&
                        e.data.role === 'assistant' &&
                        !e.data.parent,
                )?.data.text ?? ''
        );
    }
    // Acknowledgment is per worker *turn*. A later send to the same worker must still notify.
    private acknowledge(t: Thread, caller: Run, signal: AbortSignal) {
        const last = this.s.limits.last(t);
        if (
            last?.kind !== 'turn.ended' ||
            !last.turnId ||
            this.s.active.has(t.id) ||
            this.verifying.has(t.id) ||
            signal.aborted ||
            caller.cancel ||
            caller.n.ended ||
            this.s.active.get(caller.thread.id) !== caller
        )
            return;
        t.workerReadTurn = last.turnId;
        const p = caller.thread;
        if (p.workerReports) {
            const keep = (report: WorkerReport) =>
                typeof report === 'string'
                    ? report
                          .split('\n', 1)[0]
                          .match(/ \(([^()]+)\): (?:completed|failed|stopped|quota_paused)$/)?.[1] !== t.id
                    : report.worker !== t.id || report.turn !== last.turnId;
            this.s.deliveries.read(
                p.workerReports.flatMap(x =>
                    !keep(x) && typeof x !== 'string' && x.receipt ? [x.receipt] : [],
                ),
            );
            p.workerReports = p.workerReports.filter(keep);
        }
        this.s.db.save();
    }
    private async wait(t: Thread, seconds: number, signal: AbortSignal, caller: Run) {
        const until = Date.now() + seconds * 1000;
        while (
            (this.s.active.has(t.id) || this.verifying.has(t.id)) &&
            Date.now() < until &&
            !signal.aborted &&
            !this.s.closing &&
            this.cfg.enabled &&
            this.s.active.get(caller.thread.id) === caller
        )
            await new Promise(r => setTimeout(r, Math.min(100, until - Date.now())));
        this.acknowledge(t, caller, signal);
        return {
            ...this.status(t),
            reply: this.reply(t),
            ...(this.s.active.has(t.id) || this.verifying.has(t.id) ? { stillRunning: true } : {}),
        };
    }
    private async call(id: string, name: string, a: any, signal: AbortSignal) {
        const s = this.s,
            r = s.active.get(id);
        if (name === 'read_source') {
            check(r && !r.n.ended && !s.closing && !r.cancel, 'No active calling turn');
            const source = this.source(s.thread(id));
            check(source, 'This conversation was not handed off from another one');
            return sourceLog(s, source, a.from ?? 0, a.count ?? 20);
        }
        check(this.cfg.enabled && r && !r.n.ended && !s.closing && !r.cancel, 'No active calling turn');
        const children = this.children(id);
        if (name === 'list_islands')
            return s.db.settings.islands.map(i => {
                const defaults = this.defaults(i);
                return {
                    id: i.id,
                    name: i.name,
                    agent: i.preset || i.provider,
                    models: (s.models[i.id] ?? []).map(m => {
                        const efforts = modelEfforts(i, m);
                        return {
                            ...m,
                            efforts,
                            defaultEffort: efforts.includes(m.defaultEffort ?? '')
                                ? m.defaultEffort
                                : undefined,
                        };
                    }),
                    ...defaults,
                    defaultEffort: defaults.effort,
                    efforts: effortChoices(i, s.models[i.id]),
                    busy: [...s.active.values()].some(r => r.island.id === i.id),
                    quota: this.quota(i),
                    purpose: islandPurpose(i),
                    ...(i.provider === 'acp' ? { asksEveryCommand: true } : {}),
                };
            });
        if (name === 'list_workers') return children.map(t => this.status(t));
        // Enforce the board's approval boundary even for a cached tool list or a pre-approved pair.
        if (
            (name === 'start_worker' || name === 'send_worker') &&
            r.thread.role === 'coordinator' &&
            r.thread.task
        )
            check(
                s.tasks.task(r.thread.task).phase === 'active',
                'Approve the task before dispatching workers',
            );
        if (name === 'start_worker') return this.start(r, a, signal);
        const t = children.find(t => t.id === a.worker);
        check(t, 'Not your worker');
        // Status says whether the worker is done, not what it said: the report stays queued for the parent.
        if (name === 'worker_status') return this.status(t);
        if (name === 'wait_worker') return this.wait(t, a.seconds ?? 50, signal, r);
        if (name === 'worker_result') {
            await this.points.get(t.id);
            const last = s.limits.last(t),
                terminal = last?.kind === 'turn.ended' && !s.active.has(t.id) && !this.verifying.has(t.id),
                v = this.verification(t, last?.turnId);
            const reply = this.reply(t),
                turn = last?.turnId,
                diff = turn ? await s.checkpoints.diff(t.id, turn) : undefined;
            if (terminal && turn === s.limits.last(t)?.turnId) this.acknowledge(t, r, signal);
            return {
                reply,
                files: diff?.rows.map(f => f.path) ?? [],
                checkpoint: diff?.reason,
                ...(v ? { verification: finalVerify(v.status) ? verifyReport(v) : v.status } : {}),
                ...(a.json ? { json: firstObject(reply) } : {}),
            };
        }
        if (name === 'stop_worker') {
            delete t.workerQueue;
            s.db.save();
            if (s.active.has(t.id)) await s.stop(t.id);
            return this.status(t);
        }
        if (name === 'send_worker') {
            this.available(s.island(t.island), t.options.model);
            if (
                (t.workerAccess === 'full' && r.options.permission !== 'full') ||
                (r.options.permission === 'read' && t.workerAccess !== 'read')
            )
                throw Error('Worker exceeds caller access');
            const active = s.active.get(t.id);
            if (!active) {
                check(
                    (this.reservations.get(id) ?? 0) + children.filter(t => s.active.has(t.id)).length <
                        this.cfg.maxWorkers,
                    'Concurrent worker limit',
                );
                s.send(t.id, a.prompt, t.options);
            } else if (a.behavior === 'steer') await s.steer(t.id, active.localTurn!, a.prompt);
            else {
                check((t.workerQueue?.length ?? 0) < 16, 'Worker queue full');
                const queue = (t.workerQueue ??= []);
                if (a.behavior === 'interrupt') queue.unshift(a.prompt);
                else queue.push(a.prompt);
                s.db.save();
                if (a.behavior === 'interrupt') await s.stop(t.id);
            }
            return this.status(t);
        }
        throw Error('Unknown tool');
    }
    private async start(r: Run, a: any, signal: AbortSignal) {
        const s = this.s,
            parent = r.thread,
            id = parent.id,
            children = this.children(id);
        check(this.canStart(parent), 'Delegation depth limit');
        const islands = s.db.settings.islands,
            match = islands.find(i => i.id === a.island),
            matches = match ? [match] : islands.filter(i => i.name === a.island);
        check(
            matches.length === 1,
            'Select an unambiguous island: ' + islands.map(i => `${i.name} (${i.id})`).join(', '),
        );
        const i = matches[0],
            permission = workerPermission(r.options.permission, parent.workerAccess, i, a.access);
        this.available(i, a.model);
        const reserved = this.reservations.get(id) ?? 0;
        check(
            reserved + children.filter(t => s.active.has(t.id)).length < this.cfg.maxWorkers,
            'Concurrent worker limit',
        );
        const o: Options = {
            model: a.model ?? i.model,
            effort: a.effort ?? effectiveEffort(i, s.models[i.id], a.model, ''),
            permission,
        };
        validOptions(o, i.provider, i.preset, s.models[i.id], i.model);
        const title = a.title ?? firstThreadTitle(a.prompt);
        this.reservations.set(id, reserved + 1);
        let child: Thread;
        try {
            await this.agreed(r, i, title, o, a.prompt, signal);
            check(
                !signal.aborted &&
                    s.active.get(id) === r &&
                    !r.cancel &&
                    !r.n.ended &&
                    this.cfg.enabled &&
                    this.canStart(parent) &&
                    JSON.stringify(s.island(i.id)) === JSON.stringify(i),
                'Request expired',
            );
            this.available(i, a.model);
            check(
                this.children(id).filter(t => s.active.has(t.id)).length < this.cfg.maxWorkers,
                'Concurrent worker limit',
            );
            const key = s.createWorker(parent, i.id, o, title, r.localTurn!);
            child = s.thread(key);
            s.send(key, a.prompt, o);
            this.card(child);
        } finally {
            const n = (this.reservations.get(id) ?? 1) - 1;
            if (n) this.reservations.set(id, n);
            else this.reservations.delete(id);
        }
        return a.wait ? this.wait(child, 50, signal, r) : { worker: child.id };
    }
    private card(t: Thread) {
        const from = t.delegatedFrom;
        if (!from || !this.s.db.state.threads.some(x => x.id === from.thread)) return;
        const v = this.status(t),
            old = this.s.work(from.thread).find(w => w.id === t.id),
            running = this.s.active.has(t.id);
        const w: WorkItem = {
            id: t.id,
            worker: t.id,
            island: t.island,
            type: 'subagent',
            origin: t.id,
            turnId: from.turn,
            background: true,
            title: t.title,
            status: running
                ? 'running'
                : v.status === 'completed' || v.status === 'verifying'
                  ? 'completed'
                  : v.status === 'stopped'
                    ? 'stopped'
                    : 'failed',
            startedAt: old?.startedAt ?? Date.now(),
            ...(running ? {} : { endedAt: Date.now() }),
            ...(v.tokens == null ? {} : { usage: { total: v.tokens } }),
            model: t.options.model,
            effort: t.options.effort,
            activity: v.activity,
            workerStatus: v.status,
            ...(v.verification
                ? { verify: { status: v.verification.status, exitCode: v.verification.exitCode } }
                : {}),
        };
        if (old && JSON.stringify(old) === JSON.stringify(w)) return;
        this.s.record(from.thread, from.turn, 'work.updated', w);
    }
    ended(t: Thread, point?: Run['afterPoint']) {
        if (point && t.delegatedFrom) {
            this.points.set(t.id, point);
            void point
                .catch(() => {})
                .finally(() => {
                    if (this.points.get(t.id) === point) this.points.delete(t.id);
                });
        }
        this.expire(t.id);
        if (t.delegatedFrom) {
            if (this.verifying.has(t.id)) return;
            const last = this.s.limits.last(t),
                turn = last?.turnId;
            // 24b: a completed worker turn is verified first, and its report carries the result.
            // The worker's own queue waits too, so the next turn does not change the files under the check.
            if (
                turn &&
                last?.kind === 'turn.ended' &&
                last.data.status === 'completed' &&
                !this.s.active.has(t.id) &&
                this.s.verifier.config(t) &&
                !finalVerify(this.verification(t, turn)?.status)
            ) {
                const job = this.s.verifier
                    .run(t, turn, true, () => this.card(t))
                    .finally(() => {
                        if (this.verifying.get(t.id) === job) this.verifying.delete(t.id);
                        if (!this.s.closing && this.s.db.state.threads.includes(t)) this.ended(t);
                    });
                this.verifying.set(t.id, job);
                this.card(t);
                return;
            }
            t.workerEndedTurn = turn;
            this.card(t);
            const p = this.s.db.state.threads.find(x => x.id === t.delegatedFrom!.thread);
            if (p && t.workerReadTurn !== t.workerEndedTurn) {
                const reply = this.reply(t),
                    v = this.verification(t, turn),
                    checked = v && finalVerify(v.status) ? verifyReport(v) + '\n\n' : '';
                (p.workerReports ??= []).push({
                    worker: t.id,
                    turn: t.workerEndedTurn!,
                    text: `${t.title} (${t.id}): ${this.status(t).status}\n${checked}${reply.slice(0, 1500)}${reply.length > 1500 ? '… [coopland_worker_result for full reply]' : ''}`,
                });
                this.s.db.save();
                this.schedule(p);
            }
        }
        this.schedule(t);
    }
    activity(t: Thread) {
        if (t.delegatedFrom && this.s.active.has(t.id)) this.card(t);
    }
    recover() {
        for (const t of this.s.db.state.threads) {
            const e = this.s.limits.last(t);
            if (t.delegatedFrom && e?.kind === 'turn.ended' && t.workerEndedTurn !== e.turnId) this.ended(t);
            else this.schedule(t);
        }
    }
    private schedule(t: Thread) {
        if (this.timers.has(t.id) || (!sendable(t) && !t.workerQueue?.length)) return;
        // One short batching window per receiving conversation. Persisted items stay queued on a hold.
        this.timers.set(
            t.id,
            setTimeout(() => {
                this.timers.delete(t.id);
                const s = this.s;
                if (!s.db.state.threads.includes(t)) return;
                const last = s.limits.last(t);
                if (
                    !this.cfg.enabled ||
                    s.closing ||
                    s.active.has(t.id) ||
                    s.limits.waiting(t) ||
                    last?.data.reason === 'budget' ||
                    last?.data.reasonMsg?.code === 'appClosed' ||
                    this.quota(s.island(t.island), t.options.model).blocked ||
                    t.relayTo
                )
                    return;
                const queue = t.workerQueue ?? [];
                if (!queue.length && (!this.cfg.autoResume || !sendable(t))) return;
                const next = queue.shift();
                try {
                    s.send(t.id, next ?? '', t.options, next ? undefined : 'worker');
                } catch {
                    if (next) queue.unshift(next);
                }
            }, 80),
        );
    }
}

// Reports with an open delivery wait for you (resend or dismiss) instead of waking the parent again.
const sendable = (t: Thread) => (t.workerReports ?? []).some(x => typeof x === 'string' || !x.receipt);
