import {
    quotaEvidence,
    quotaForModel,
    windowRows,
    resetAt,
    groupedUsage,
    agyGroup,
    quotaMeter,
    remainingPct,
    type QuotaWindow,
} from '../shared/quota';
import { ledger, tokenSum } from '../shared/ledger';
import type { Service } from './service';
import {
    McpServer,
    boardQuery,
    boardReadRequest,
    boardReadAck,
    BoardReadDenied,
    registeredTools,
    taskPermission,
    firstObject,
    publicText,
    formalOperation,
    formalTool,
} from './collab-mcp';
import {
    callTaskTool,
    taskAccess,
    formalOwner,
    isolatedDelegation,
    readCoordinatorBoard,
} from './task-tools';
import { councilToolAccess, grantState, sameOrigin } from '../shared/council-tools';
import { callCouncilTool } from './council-tools';
import { fingerprint } from './receipts';
import { islandWaiting, taskSlots } from './task-observation';
import { Delegations, LimitedDelegations, workerPermission, failure as workerFailure } from './delegation';
import type { DelegationConfirmation } from '../shared/collab';
import { retainedDelegation } from '../shared/collab';
import { pendingDelivery } from '../shared/thread-lock';
import { coordinationCandidate } from '../shared/task-recovery';
import { current, ownerOf, type Task } from '../shared/tasks';
import type { Run } from './providers/types';
import { check, validOptions } from './store';
import {
    collabDefaults,
    delegationAccess,
    islandPurpose,
    supportsReadonly,
    workerAccessLabel,
    workerModelMissing,
} from '../shared/collab';
import {
    allowedLevel,
    catalogStatus,
    effectiveEffort,
    isAgy,
    effortChoices,
    snapshotCapabilities,
    modelFast,
    modelEntry,
} from '../shared/agents';
import { modelLabel } from '../shared/model-name';
import {
    firstThreadTitle,
    removalPending,
    type Thread,
    type Island,
    type Options,
    type Permission,
    type WorkerReport,
} from '../shared/types';
import { concat, effortMessage, fields, MessageError, msg, tr, type Msg } from '../shared/i18n';
import { runningWork, type WorkItem } from '../shared/work';
import { finalVerify, type Verification } from '../shared/verify';
import { verifyReport } from './verify';
import { sourceLog } from './relay';

export { workerPermission } from './delegation';

// Not all reads are observations: e.g. council results, pending draft details
// and formal receipts keep their existing, stricter access checks.
const observations = new Set([
    'coopland_desktop_status',
    'coopland_list_tasks',
    'coopland_task_status',
    'coopland_task_health',
    'coopland_task_deliverables',
    'coopland_list_islands',
]);
// These can launch, modify or acknowledge work. A native subagent may hold
// the original thread's HTTP header, even if it also has a remote thread ID.
const workerControls = new Set([
    'coopland_start_worker',
    'coopland_send_worker',
    'coopland_wait_worker',
    'coopland_worker_result',
    'coopland_stop_worker',
]);

// Keep the MCP projection independent of any future account/diagnostic fields.
function publicQuotaLabel(m: Msg): boolean {
    if (Object.keys(m).some(key => key !== 'code' && key !== 'args') || publicText(m.code) !== m.code)
        return false;
    return Object.entries(m.args ?? {}).every(
        ([key, value]) =>
            ['first', 'second', 'value', 'value1'].includes(key) &&
            (typeof value === 'number' ||
                (typeof value === 'string'
                    ? publicText(value) === value
                    : !!value && publicQuotaLabel(value))),
    );
}

function quotaWindow({ id, label, labelMsg, usedPct, resetsAt, inactive, locked }: QuotaWindow) {
    return {
        id: publicText(id),
        label: publicText(label),
        usedPct,
        remainingPct: remainingPct(usedPct),
        resetsAt,
        inactive,
        locked,
        ...(labelMsg && publicQuotaLabel(labelMsg) ? { labelMsg } : {}),
    };
}

export class Collaboration {
    private points = new Map<string, NonNullable<Run['afterPoint']>>();
    readonly delegations: Delegations;
    readonly limited: LimitedDelegations;
    readonly coordinationTurns = new WeakSet<Run>();
    queue() {
        return this.s.db.delegations
            .filter(r => r.state === 'awaiting_approval' || retainedDelegation(r))
            .map(
                ({
                    id,
                    project,
                    task,
                    assignment,
                    parentThread,
                    fromIsland,
                    toIsland,
                    state,
                    createdAt,
                    expiresAt,
                    options,
                }) => ({
                    id,
                    project,
                    task,
                    assignment,
                    parentThread,
                    fromIsland,
                    toIsland,
                    state,
                    createdAt,
                    expiresAt,
                    options: { ...options },
                }),
            );
    }
    previewDelegation(id: string) {
        return this.delegations.preview(id);
    }
    confirmDelegation(input: DelegationConfirmation) {
        return this.delegations.confirm(input);
    }
    cancelDelegation(id: string) {
        this.delegations.cancel(id);
    }
    private timers = new Map<string, ReturnType<typeof setTimeout>>();
    private workerStops = new WeakMap<Thread, symbol>();
    // 24b: workers whose completed turn is being verified. Their report waits until it finishes.
    private verifying = new Map<string, Promise<unknown>>();
    private server = new McpServer(
        id => this.toolsFor(this.s.thread(id)),
        (id, name, args, signal) => this.call(id, name, args, signal),
        id => this.s.active.get(id),
    );
    constructor(private s: Service) {
        this.delegations = new Delegations(s, t => this.card(t));
        this.limited = new LimitedDelegations(s);
    }
    get cfg() {
        return this.s.db.settings.collab ?? collabDefaults;
    }
    // B: a relay destination can read the conversation it came from, even with collaboration off. Other conversations
    // never list that tool, so it costs them nothing.
    private source(t: Thread) {
        const id = t.relayFrom?.thread;
        const state = this.s.db.state;
        if (!id || t.task || this.s.assignmentThread(t) || removalPending(state, id)) return;
        return state.threads.find(
            x =>
                x.id === id &&
                !x.task &&
                !this.s.assignmentThread(x) &&
                x.relayTo === t.id &&
                x.project === t.project,
        );
    }
    private tracking(r: Run) {
        return (
            r.backgroundAuto ||
            this.coordinationTurns.has(r) ||
            (!!r.localTurn &&
                this.s.deliveries.rows.some(
                    x => x.kind === 'report' && x.thread === r.thread.id && x.turn === r.localTurn,
                ))
        );
    }
    // Pin the host's issuing run, not a caller-supplied role or cached tool list.
    private readonly sessions = new WeakMap<
        Run,
        { thread: Thread; project: string; task: string; board: Task; turn: string; island: string }
    >();
    private interactiveOwner(t: Thread) {
        const r = this.s.active.get(t.id);
        const session = r && this.sessions.get(r);
        if (
            this.cfg.enabled &&
            !this.s.closing &&
            r?.dispatching &&
            !r.cancel &&
            !r.n.ended &&
            !r.compact &&
            !this.tracking(r) &&
            r.thread === t &&
            session?.thread === t &&
            session.project === t.project &&
            session.island === t.island &&
            r.island.id === t.island &&
            session.task === t.task &&
            session.turn === r.localTurn &&
            formalOwner(this.s, t) === session.board
        )
            return r;
    }
    private observationTools(t: Thread) {
        if (this.interactiveOwner(t) && isolatedDelegation(this.s, t)) return observations;
    }
    private sharedCoordinator(t: Thread) {
        if (t.role !== 'coordinator') return false;
        const parent = this.s.active.get(t.id);
        return this.s.work(t.id).some(w => {
            if (w.type !== 'subagent' || !runningWork(w)) return false;
            if (!w.worker || w.worker !== w.id || w.worker !== w.origin) return true;
            const child = this.s.active.get(w.worker);
            return (
                !!child &&
                ((!!child.collab && child.collab.token === parent?.collab?.token) ||
                    (!!t.remote && child.thread.island === t.island && child.thread.remote === t.remote))
            );
        });
    }
    private toolsFor(t: Thread) {
        const access = taskAccess(this.s, t);
        const observe = access ? undefined : this.observationTools(t);
        const run = this.s.active.get(t.id);
        const tracking = run && this.tracking(run);
        const owner = formalOwner(this.s, t);
        const shared = this.sharedCoordinator(t);
        const worker = this.s.tasks.scope.caller(t);
        // Ordinary chats have no board grant UI. Keep access to their own
        // explicit grants and previous councils (including stop and results).
        const council =
            access &&
            !t.externalOrigin &&
            (owner ||
                this.s.council.grants.grants.some(
                    g =>
                        sameOrigin(g, t) &&
                        (g.councils.length ||
                            grantState(g, this.s.council.grantTime(g, Date.now())) === 'active'),
                ));
        const own = this.cfg.enabled
            ? registeredTools
                  .filter(({ name }) => {
                      if (name === boardReadRequest.name)
                          return this.interactiveOwner(t)?.island.provider === 'codex';
                      if (shared && workerControls.has(name)) return false;
                      const required = taskPermission(name);
                      if (
                          tracking &&
                          required !== 'read' &&
                          ![
                              'coopland_list_islands',
                              'coopland_list_workers',
                              'coopland_worker_status',
                          ].includes(name)
                      )
                          return false;
                      if (formalTool(name)) {
                          if (!owner) return false;
                          // A proposal needs a live writable turn, not the ask-only execution policy.
                          if (!formalOperation(name))
                              return (
                                  access === 'write' &&
                                  !!run?.dispatching &&
                                  !!run.localTurn &&
                                  !run.cancel &&
                                  !run.n.ended &&
                                  !this.delegations.reservations(t.id)
                              );
                          if (
                              required === 'write' &&
                              (run?.options.permission !== 'ask' ||
                                  owner.coordinator?.options.permission !== 'ask')
                          )
                              return false;
                      }
                      if (councilToolAccess(name) && !council) return false;
                      if (required === 'worker') return !!worker;
                      if (required)
                          return (
                              access === 'write' ||
                              access === required ||
                              (required === 'read' && observe?.has(name))
                          );
                      return (
                          name !== 'coopland_read_source' &&
                          (name !== 'coopland_start_worker' || this.canStart(t))
                      );
                  })
                  .map(tool =>
                      worker && taskPermission(tool.name) === 'worker'
                          ? {
                                ...tool,
                                description: tool.description + ' Current IDs: ' + JSON.stringify(worker),
                            }
                          : tool,
                  )
            : [];
        return this.source(t) ? [...own, registeredTools.find(x => x.name === 'coopland_read_source')!] : own;
    }
    endpoint(id: string) {
        const t = this.s.db.state.threads.find(x => x.id === id);
        if (!t || t.council || !(this.cfg.enabled || this.source(t))) return;
        const run = this.s.active.get(id);
        const owner = formalOwner(this.s, t);
        if (run?.thread === t && run.localTurn && owner && !this.sessions.has(run))
            this.sessions.set(run, {
                thread: t,
                project: t.project,
                task: owner.id,
                board: owner,
                turn: run.localTurn,
                island: t.island,
            });
        // A promoted coordinator may be resuming a session that cached the
        // ordinary chat's list. Cache invalidation is not authentication.
        const catalog = this.toolsFor(t)
            .map(tool => tool.name)
            .join(',');
        const adapter = run && this.s.pool.get(this.s.key(t));
        const session = run && this.sessions.get(run);
        const active = () =>
            !!run &&
            t.id === id &&
            this.sessions.get(run) === session &&
            this.interactiveOwner(t) === run &&
            this.s.db.settings.islands.find(i => i.id === t.island)?.provider === 'codex' &&
            this.s.pool.get(this.s.key(t)) === adapter &&
            !!t.remote &&
            !this.s.db.state.threads.some(
                other => other !== t && other.island === t.island && other.remote === t.remote,
            );
        const board =
            run && adapter && run.island.provider === 'codex' && this.interactiveOwner(t) === run
                ? {
                      active,
                      read: (args: unknown) => {
                          check(active(), 'coordinator_required');
                          return readCoordinatorBoard(this.s, t, args);
                      },
                  }
                : undefined;
        return this.server.endpoint(id).then(e => ({
            ...e,
            catalog,
            board,
            allows: (name: string) => this.toolsFor(t).some(x => x.name === name),
        }));
    }
    forget(id: string) {
        const run = this.s.active.get(id);
        if (run) this.sessions.delete(run);
        this.s.operations?.forget(id);
        if (!this.cfg.enabled) this.limited.clear();
        this.points.delete(id);
        this.server.forget(id);
        this.delegations.expire(id, 'parent_ended');
        clearTimeout(this.timers.get(id));
        this.timers.delete(id);
    }
    close() {
        this.delegations.close();
        this.limited.clear();
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        this.server.close();
    }
    expire(id: string) {
        const run = this.s.active.get(id);
        if (run && this.sessions.delete(run)) this.server.forget(id);
        this.delegations.expire(id, 'parent_stopped');
    }
    canStart(t: Thread) {
        return (t.delegatedFrom?.depth ?? 0) < (this.cfg.nested ? 2 : 1);
    }
    private children(id: string) {
        return this.s.db.state.threads.filter(t => t.delegatedFrom?.thread === id);
    }
    // A worker's card can say "completed" while its own background command or a nested worker
    // is still live. Include its relay destination, but not siblings or other project threads.
    relayFamily(source: Thread) {
        const family = new Set([source]);
        for (const t of family) {
            for (const child of this.children(t.id)) family.add(child);
            if (t.relayTo) {
                const dest = this.s.db.state.threads.find(
                    d => d.id === t.relayTo && d.relayFrom?.thread === t.id,
                );
                if (dest) family.add(dest);
            }
        }
        return family;
    }
    // Seats share the conversation's worker limit, but are not MCP-addressable workers.
    freeSlots(id: string, includeReservations = true) {
        const running = [...this.s.active.values()].filter(
            ({ thread }) => thread.delegatedFrom?.thread === id || thread.council?.origin === id,
        ).length;
        const reserved = includeReservations ? this.delegations.reservations(id) : 0;
        return Math.max(0, this.cfg.maxWorkers - running - reserved);
    }
    private defaults(i: Island, model?: string) {
        const entry = modelEntry(i, this.s.models[i.id], model),
            levels = effortChoices(i, this.s.models[i.id], model ?? '');
        return {
            model: model || i.model || entry?.model || '',
            efforts: levels,
            effort: [i.effort, entry?.defaultEffort].find(e => e && levels.includes(e)) || '',
        };
    }
    quota(i: Island, model?: string) {
        const q = this.s.limits.values[i.id],
            actual = this.defaults(i, model).model,
            grouped = isAgy(i) && groupedUsage(q, actual),
            limits = quotaMeter(q, actual).limits;
        const evidence = { known: limits.state === 'available', state: limits.state };
        const paused = this.s.db.state.threads.some(
            t =>
                t.island === i.id &&
                this.s.limits.waiting(t) &&
                (!q ||
                    (q.provider === 'claude' && !this.s.limits.confirmed(i.id, q)) ||
                    q.observedAt <= (this.s.limits.last(t)?.at ?? 0)) &&
                (!grouped ||
                    this.defaults(i, t.options.model).model === actual ||
                    (!!agyGroup(actual) &&
                        agyGroup(this.defaults(i, t.options.model).model) === agyGroup(actual))),
        );
        const held = this.s.limits.held(i.id, actual);
        if (grouped)
            return {
                ...evidence,
                ...grouped,
                groups: grouped.groups.map(({ currentPct, ...g }) => ({
                    ...g,
                    usedPct: currentPct,
                    windows: windowRows(q).filter(w => w.current && w.id.startsWith(g.id + '-')),
                })),
                usedPct: limits.usedPct,
                blocked: held || grouped.blocked || paused,
                windows: limits.windows.filter(w => w.current),
            };
        const windows = limits.windows;
        return {
            ...evidence,
            resetsAt: resetAt(q && { ...q, windows }),
            groups: [],
            blockedGroups: [],
            blocked:
                held ||
                paused ||
                windows.some(w => w.usedPct >= 100 && (w.resetsAt === null || w.resetsAt > Date.now())),
            windows: q?.provider === 'codex' ? q.windows : windows.filter(w => w.current),
        };
    }
    private quotaSnapshot(i: Island, model: string) {
        const q = this.s.limits.values[i.id];
        const current = this.quota(i, model);
        const selected = quotaForModel(q, model);
        return {
            ...current,
            ...quotaEvidence(selected),
            ...('usedPct' in current && current.usedPct != null
                ? { remainingPct: remainingPct(current.usedPct) }
                : {}),
            authRequired: !!(q?.authRequired || this.s.tasks.recovery.held(i.id)),
            resetsAt: current.resetsAt && current.resetsAt > Date.now() ? current.resetsAt : null,
            allowed:
                q?.provider === 'claude' && !this.s.limits.confirmed(i.id, q)
                    ? null
                    : (selected?.allowed ?? null),
            readFailed: !!(q?.error || q?.errorMsg),
            awaitingRead: !!q?.awaitingRead,
            windows: current.windows.map(quotaWindow),
            unconfirmed: (q?.unconfirmed ?? []).map(quotaWindow),
            groups: current.groups.map(g => ({ ...g, windows: g.windows.map(quotaWindow) })),
        };
    }
    private available(i: Island, model?: string) {
        const q = this.quota(i, model);
        check(
            !this.s.limits.executionHeld(i.id, model),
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
        const heading = msg('collab.fromTo', { from: run.island.name, to: island.name });
        const known = this.defaults(island, options.model),
            label = modelLabel(known.model, this.s.models[island.id]),
            hint = concat(label ? label + ' · ' : '', effortMessage(known.effort));
        const fallback = (value: string | Msg) =>
            value ? msg('collab.knownDefault', { value }) : msg('collab.default');
        const detail = msg('collab.request', {
            title,
            model: options.model ? label : fallback(label),
            effort: effortMessage(options.effort) || fallback(known.effort ? hint : ''),
            access: msg(workerAccessLabel(options.permission, island.provider)),
            prompt,
        });
        return this.delegations.request(run, island, title, options, prompt, signal, heading, detail);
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
        if ('coopland_' + name === boardReadRequest.name) {
            // A shared HTTP request can never trigger a query or choose its recipient.
            check(
                !signal.aborted && this.interactiveOwner(r.thread) === r && r.island.provider === 'codex',
                'coordinator_required',
            );
            return boardReadAck;
        }
        if (workerControls.has('coopland_' + name))
            check(!this.sharedCoordinator(r.thread), 'caller_not_allowed');
        const required = taskPermission('coopland_' + name);
        // A coordinator catch-up is not a fresh mandate to dispatch or change work.
        if (this.tracking(r))
            check(
                required === 'read' || ['list_islands', 'list_workers', 'worker_status'].includes(name),
                'Status only',
            );
        if (required) {
            check(
                !signal.aborted && r.dispatching && s.thread(id) === r.thread && !!r.localTurn,
                'Request expired',
            );
            if (required === 'worker') return s.tasks.scope.request(r.thread, a);
            const access =
                taskAccess(s, r.thread) ??
                (required === 'read' &&
                (a.task === undefined || a.task === r.thread.task) &&
                this.observationTools(r.thread)?.has('coopland_' + name)
                    ? 'read'
                    : undefined);
            if (!access && boardQuery('coopland_' + name))
                throw new BoardReadDenied(
                    this.interactiveOwner(r.thread)?.island.provider === 'codex'
                        ? tr('collab.boardHint')
                        : tr('collab.boardDenied'),
                );
            check(access, 'Task tools require an original project conversation');
            if (name === 'desktop_status') {
                // Reaching this authenticated handler proves only this MCP round trip.
                // There is no independent Computer Use connection feed in the host.
                return {
                    mcp: { status: 'available', source: 'tools/call', observedAt: Date.now() },
                    computerUse: { status: 'unknown', source: null, observedAt: null },
                };
            }
            if (required === 'write') {
                check(access === 'write', 'Read-only turn');
                check(!this.delegations.reservations(id), 'Pending worker delegation');
                if (a.requestId) {
                    const key = fingerprint(id, a.requestId);
                    if (!councilToolAccess('coopland_' + name))
                        check(!s.council.grants.requests.some(r => r.key === key), 'request_reused');
                    if (!r.thread.taskRequests?.some(x => x.key === key))
                        check(
                            !s.tasks.tasks.some(t =>
                                t.authority?.some(g => g.receipts.some(x => x.key === key)),
                            ),
                            'request_reused',
                        );
                }
            }
            if (councilToolAccess('coopland_' + name)) {
                check(!r.thread.externalOrigin && !pendingDelivery(s.db.state, id), 'caller_not_allowed');
                if (name === 'council_start' || name === 'council_retry') {
                    const key = fingerprint(id, a.requestId);
                    check(!r.thread.taskRequests?.some(x => x.key === key), 'request_reused');
                }
                return callCouncilTool(s, r.thread, name, a, {
                    access: this.tracking(r) ? 'status' : access,
                });
            }
            return callTaskTool(s, r.thread, r.localTurn, name, a);
        }
        const children = this.children(id),
            access = delegationAccess(r.island.provider, r.options, r.thread.workerAccess);
        if (name === 'list_islands') {
            const asOf = Date.now();
            const board =
                !signal.aborted &&
                r.dispatching &&
                r.localTurn &&
                s.thread(id) === r.thread &&
                (taskAccess(s, r.thread) || this.observationTools(r.thread)?.has('coopland_list_islands'));
            const waiting = board ? islandWaiting(s.tasks.tasks, r.thread.project) : undefined;
            const task =
                board &&
                s.tasks.tasks.find(t => t.project === r.thread.project && t.coordinator?.thread === id);
            const slots = task ? taskSlots(task) : null;
            const workerSlots = {
                limit: this.cfg.maxWorkers,
                available: this.canStart(r.thread) ? this.freeSlots(id) : 0,
            };
            return s.db.settings.islands.map(i => {
                const list = s.models[i.id],
                    defaults = this.defaults(i, i.workerModel),
                    selected = snapshotCapabilities(s, i, defaults.model, asOf),
                    observed = selected.capabilities,
                    modelAvailable = !workerModelMissing(i, list);
                return {
                    id: i.id,
                    name: publicText(i.name),
                    agent: publicText(i.preset || i.provider),
                    asOf,
                    workerSlots,
                    taskSlots: slots,
                    waiting: waiting ? (waiting.get(i.id) ?? 0) : null,
                    supportsReadonly: supportsReadonly(i),
                    inheritedAccess: access === 'read' ? (supportsReadonly(i) ? 'readonly' : null) : access,
                    models: (list ?? []).map(m => {
                        const { efforts, capabilities, lastKnownEfforts } = snapshotCapabilities(
                            s,
                            i,
                            m.model,
                            asOf,
                        );
                        return {
                            model: publicText(m.model),
                            name: m.name && publicText(m.name),
                            description: m.description && publicText(m.description),
                            group: m.group && publicText(m.group),
                            groupName: m.groupName && publicText(m.groupName),
                            images: m.images,
                            modelState: capabilities.model?.state,
                            fastTier:
                                capabilities.model?.state === 'available' && modelFast(i, m)
                                    ? m.fastTier
                                    : undefined,
                            effortState: capabilities.effort?.state,
                            effortCheckedAt: capabilities.effort?.at,
                            effortReason: capabilities.effort?.reason,
                            default: m.model === defaults.model,
                            efforts,
                            ...(lastKnownEfforts.length ? { lastKnownEfforts } : {}),
                            defaultEffort: [i.effort, m.defaultEffort].find(e => e && efforts.includes(e)),
                        };
                    }),
                    model: publicText(defaults.model),
                    modelAvailable,
                    modelState: observed.model?.state,
                    catalogAt: s.modelStatus?.[i.id]?.at,
                    effort: modelAvailable ? defaults.effort : '',
                    defaultEffort: modelAvailable ? defaults.effort : '',
                    efforts: modelAvailable ? defaults.efforts : [],
                    effortState: observed.effort?.state,
                    ...(modelAvailable && selected.lastKnownEfforts.length
                        ? {
                              lastKnownEfforts: selected.lastKnownEfforts,
                              effortCheckedAt: observed.effort?.at,
                          }
                        : {}),
                    busy: [...s.active.values()].some(r => r.island.id === i.id),
                    quota: this.quotaSnapshot(i, defaults.model),
                    purpose: publicText(islandPurpose(i)),
                    ...(i.provider === 'acp' ? { asksEveryCommand: true } : {}),
                };
            });
        }
        if (name === 'list_workers') return children.map(t => this.status(t));
        if (name === 'start_worker' || name === 'send_worker') this.checkDispatch(r, signal);
        if (name === 'start_worker') return this.start(r, a, signal, access);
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
            this.workerStops.set(t, Symbol());
            delete t.workerQueue;
            this.clearQueueNotice(t);
            s.db.save();
            if (s.active.has(t.id)) await s.stop(t.id);
            return this.status(t);
        }
        if (name === 'send_worker') {
            const authorize = () => {
                check(!s.tasks.recovery.held(t.island), 'Island login required');
                this.available(s.island(t.island), t.options.model);
                const current = delegationAccess(r.island.provider, r.options, r.thread.workerAccess);
                if (
                    (t.workerAccess === 'full' && current !== 'full') ||
                    (current === 'read' && t.workerAccess !== 'read')
                )
                    throw Error('Worker exceeds caller access');
                if (!s.active.has(t.id)) check(this.freeSlots(id) > 0, 'Concurrent worker limit');
            };
            authorize();
            const pending = !s.active.has(t.id) && this.recheckWorker(s.island(t.island), t.options, t);
            if (pending) {
                const stop = this.workerStops.get(t);
                await pending;
                this.checkDispatch(r, signal);
                check(this.workerStops.get(t) === stop && t.delegatedFrom?.thread === id, 'Request expired');
                authorize();
            }
            const active = s.active.get(t.id);
            if (!active) s.send(t.id, a.prompt, t.options);
            else if (a.behavior === 'steer') await s.steer(t.id, active.localTurn!, a.prompt);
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
    // The parent may have ended or lost its authority while the shared directory read was pending.
    private checkDispatch(r: Run, signal: AbortSignal) {
        const s = this.s;
        check(
            this.cfg.enabled &&
                !s.closing &&
                !signal.aborted &&
                !r.cancel &&
                !r.n.ended &&
                s.active.get(r.thread.id) === r &&
                s.thread(r.thread.id) === r.thread &&
                !this.sharedCoordinator(r.thread) &&
                !this.tracking(r),
            'Request expired',
        );
        const { task, a } = ownerOf(s.db.state, r.thread);
        if (r.thread.task || task) {
            if (task?.phase !== 'active')
                throw workerFailure('task_not_approved', 'Approve the task before dispatching workers');
            if (task.halted) throw workerFailure('task_halted', 'Task halted');
            if (s.limits.exhausted(task, a)) throw workerFailure('budget_exhausted', 'Task budget exhausted');
        }
    }
    // Keep the ordinary path synchronous. An island's last ACP publisher is not
    // this worker's menu; only an owned live menu or an independent CLI row counts.
    private recheckWorker(i: Island, o: Options, t?: Thread) {
        const s = this.s;
        const { model, effort } = o;
        if (!model || !effort || !isAgy(i) || !allowedLevel(i, effort)) return;
        if (t) check(!t.relayTo, tr('relay.thisThreadCannotBeRelayedNow'));
        if (t && s.sessionMenu(t, o, false)) return;
        const previous = s.models[i.id];
        const status = catalogStatus(s, i.id);
        if (!previous?.length || status?.withdrawn) return;
        const { capabilities, efforts } = snapshotCapabilities(s, i, model);
        const level = capabilities.effort;
        if (
            !status?.loading &&
            level?.state !== 'stale' &&
            level?.state !== 'failed' &&
            (level?.source === 'agy-models' || !efforts.includes(effort))
        )
            return;
        const remote = t?.remote;
        return s.refreshModels(i.id, true).then(() => {
            check(!s.closing && s.island(i.id) === i, 'Request expired');
            if (t)
                check(
                    s.thread(t.id) === t &&
                        !t.relayTo &&
                        t.remote === remote &&
                        t.island === i.id &&
                        t.options.model === model &&
                        t.options.effort === effort,
                    'Request expired',
                );
            if (previous === s.models[i.id] || s.modelStatus[i.id]?.failed)
                throw new MessageError(msg('models.empty'));
            const fresh = snapshotCapabilities(s, i, model);
            if (!fresh.model) throw new MessageError(msg('provider.acpModel', { value: model }));
            const evidence = fresh.capabilities.effort;
            if (evidence?.source !== 'agy-models' || evidence.state !== 'available')
                throw new MessageError(msg('provider.acpEffort', { value: effort }));
            if (!fresh.efforts.includes(effort))
                throw new MessageError(msg('relay.selectedModelDoesNotSupportThisEffort'));
        });
    }
    private async start(r: Run, a: any, signal: AbortSignal, access: Permission) {
        const s = this.s,
            parent = r.thread;
        check(this.canStart(parent), 'Delegation depth limit');
        const islands = s.db.settings.islands,
            match = islands.find(i => i.id === a.island),
            matches = match ? [match] : islands.filter(i => i.name === a.island);
        check(
            matches.length === 1,
            'Select an unambiguous island: ' + islands.map(i => `${i.name} (${i.id})`).join(', '),
        );
        const i = matches[0],
            permission = workerPermission(access, parent.workerAccess, i, a.access),
            model = a.model ?? i.workerModel ?? i.model;
        const o: Options = {
            model,
            effort: a.effort ?? effectiveEffort(i, s.models[i.id], model, ''),
            permission,
        };
        const pending = a.effort && this.recheckWorker(i, o);
        if (pending) {
            await pending;
            this.checkDispatch(r, signal);
        }
        validOptions(o, i.provider, i.preset, s.models[i.id], i.model);
        const title = a.title ?? firstThreadTitle(a.prompt);
        const child = await this.agreed(r, i, title, o, a.prompt, signal);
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
            workerTurn: this.s.active.get(t.id)?.localTurn ?? this.s.limits.last(t)?.turnId,
            ...(v.verification
                ? { verify: { status: v.verification.status, exitCode: v.verification.exitCode } }
                : {}),
        };
        // Service.journal stamps running cards before publication. That bookkeeping
        // is not a card change; otherwise each usage estimate drains the IPC batch.
        if (old && JSON.stringify({ ...old, workProgress: undefined }) === JSON.stringify(w)) return;
        this.s.record(from.thread, from.turn, 'work.updated', w);
    }
    ended(t: Thread, point?: Run['afterPoint'], coordinationOnly = false) {
        if (point && t.delegatedFrom) {
            this.points.set(t.id, point);
            void point
                .catch(() => {})
                .finally(() => {
                    if (this.points.get(t.id) === point) this.points.delete(t.id);
                });
        }
        this.delegations.expire(t.id, 'parent_ended');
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
        // A status-only handoff deliberately excludes old worker reports.
        // Do not let its completion turn those reports into a second automatic request.
        if (!coordinationOnly) this.schedule(t);
    }
    activity(t: Thread) {
        if (t.delegatedFrom && this.s.active.has(t.id)) this.card(t);
    }
    recover() {
        this.delegations.recover();
        for (const t of this.s.db.state.threads) {
            const e = this.s.limits.last(t);
            if (t.delegatedFrom && e?.kind === 'turn.ended' && t.workerEndedTurn !== e.turnId) this.ended(t);
            else this.schedule(t);
        }
    }
    // During the batching window a handoff must wait for an imminent turn, but not a queue on hold.
    scheduledTurn(t: Thread) {
        return this.timers.has(t.id) && this.canWake(t);
    }
    private canWake(t: Thread) {
        const s = this.s;
        if (!s.db.state.threads.includes(t)) return false;
        const { task, a } = ownerOf(s.db.state, t);
        if (task && (task.phase !== 'active' || task.halted || s.limits.exhausted(task, a))) return false;
        // A late worker report is not permission to reopen a closed attempt or
        // spend another coordinator turn while the user must decide a receipt.
        if (task) {
            if (pendingDelivery(s.db.state, t.id) || this.queue().some(r => r.parentThread === t.id))
                return false;
            if (
                a &&
                (a.recovery ||
                    !coordinationCandidate(task, a) ||
                    (t.assignment && current(a)?.thread !== t.id))
            )
                return false;
            if (
                t.role === 'coordinator' &&
                (t.options.permission === 'full' ||
                    task.coordinator?.thread !== t.id ||
                    task.roundDraft ||
                    task.roundPreview ||
                    task.draftOffer ||
                    !s.tasks.recovery.coordinationRows(task).length)
            )
                return false;
        }
        const last = s.limits.last(t);
        return (
            this.cfg.enabled &&
            !s.closing &&
            !s.active.has(t.id) &&
            !s.tasks.recovery.held(t.island) &&
            !s.limits.waiting(t) &&
            last?.data.reason !== 'budget' &&
            last?.data.reasonMsg?.code !== 'appClosed' &&
            !s.limits.executionHeld(t.island, t.options.model) &&
            !t.relayTo &&
            (!!t.workerQueue?.length || (this.cfg.autoResume && sendable(t)))
        );
    }
    private clearQueueNotice(t: Thread) {
        if (this.s.monitor.box.close(i => i.thread === t.id && i.key.startsWith('worker-queue:')))
            this.s.pushIndex();
    }
    private schedule(t: Thread) {
        if (this.timers.has(t.id) || (!sendable(t) && !t.workerQueue?.length)) return;
        // One short batching window per receiving conversation. Persisted items stay queued on a hold.
        const timer = setTimeout(async () => {
            const queue = t.workerQueue;
            try {
                if (!this.canWake(t)) return;
                if (queue?.length && t.delegatedFrom) {
                    const pending = this.recheckWorker(this.s.island(t.island), t.options, t);
                    if (pending) {
                        await pending;
                        if (this.timers.get(t.id) !== timer || queue !== t.workerQueue || !this.canWake(t))
                            return;
                    }
                }
            } catch (error) {
                // A queued MCP call has already returned. Leave the instruction in
                // place and report the failed preflight once, without echoing its text.
                if (error instanceof MessageError && queue === t.workerQueue && this.canWake(t)) {
                    const { monitor, limits } = this.s;
                    const turn = limits.last(t)?.turnId;
                    if (
                        monitor.add({
                            kind: 'failed',
                            key: `worker-queue:${t.id}:${turn}`,
                            thread: t.id,
                            ...monitor.titleFields(t),
                            ...fields('detail', concat(msg('flow.queued'), ' · ', error.messageMsg)),
                        })
                    )
                        this.s.pushIndex();
                }
                return;
            } finally {
                if (this.timers.get(t.id) === timer) this.timers.delete(t.id);
            }
            const next = queue?.shift();
            try {
                this.s.send(t.id, next ?? '', t.options, next ? undefined : 'worker');
            } catch {
                if (next) queue?.unshift(next);
                return;
            }
            if (next) this.clearQueueNotice(t);
        }, 80);
        this.timers.set(t.id, timer);
    }
}

// Reports with an open delivery wait for you (resend or dismiss) instead of waking the parent again.
const sendable = (t: Thread) => (t.workerReports ?? []).some(x => typeof x === 'string' || !x.receipt);
