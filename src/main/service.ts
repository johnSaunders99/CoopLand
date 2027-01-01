import { probeAcp, probeModels, agyGroupInfo, mergeAgy, type Models } from './model-probe';
import { Collaboration } from './collaboration';
import { sameProxy } from '../shared/cli-proxy';
import type { ChatImage } from '../shared/attachments';
import { CouncilRunner } from './council';
import {
    catalogLifetime,
    catalogStatus,
    isAgy,
    islandOptions,
    isEndpoint,
    lastKnownEfforts,
    modelCapabilities,
    modelEntry,
    scopedAcp,
    snapshotModels,
    trackCatalog,
} from '../shared/agents';
import { workCounts, type WorkItem } from '../shared/work';
import { workTitleMessage } from '../shared/work-title';
import { priorTaskThread, threadMutationLock } from '../shared/thread-lock';
import {
    pendingRemovals,
    removalPending,
    type AcpInfo,
    type Event,
    type Kind,
    type InboxItem,
    type Update,
    type Snapshot,
    type Thread,
    type Island,
    type Settings,
    type Decision,
    type Options,
} from '../shared/types';
import { tr, fields, msg, MessageError } from '../shared/i18n';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { Acp } from './providers/acp';
import {
    atomic,
    Store,
    uuid,
    check,
    id,
    text,
    validIsland,
    sameCatalog,
    prepareSettings,
    canonicalIsland,
    validOptions,
} from './store';
import { lifePlacements } from './life';
import { Checkpoints } from './checkpoints';
import { relay, relayDraft } from './relay';
import { assignmentIdentity } from './task-scope';
import { assignmentContext, assignmentHandoff, reviewAppendix, withoutReviewAppendix } from './tasks-relay';
import { Limits } from './limits';
import { type Command, current } from '../shared/tasks';
import { validCap } from '../shared/quota';
import { Monitor } from './monitor';
import path from 'node:path';
import type { SlashCommand } from '../shared/slash';
import { Codex } from './providers/codex';
import { Claude } from './providers/claude';
import { commandList, type Run, type ProviderAdapter, type Hooks } from './providers/types';
import { detect, fake } from './providers/wire';
import { TaskEngine } from './task-engine';
import { canRetryDelivery, type QueueCommand, type QueueResults } from '../shared/task-recovery';
import { setRoundAccess } from './task-access';
import { TaskSummaries } from './task-summary';
import { Deliveries, retain, settle } from './receipts';
import { Verifier } from './verify';
import { Worktrees } from './worktree';
import { findVersion, parseVersion, type SeenVersion } from '../shared/cli-versions';
import { extraLimit } from '../shared/extra';
import type { Receipt, ReceiptAction } from '../shared/flow';
import { turnOptions } from './task-recovery';

import { CommandPermissions } from './command-permissions';
import { TurnDispatch } from './turn-dispatch';
import { ExternalSessions } from './external/sessions';
import { nativeLink } from './external/guards';
import { TaskAuthority } from './task-authority';
import { TaskOperations } from './task-operations';

export class Service {
    collab = new Collaboration(this);
    council: CouncilRunner;
    private retiring = new Map<string, Set<Promise<void>>>();
    deliveries = new Deliveries(this);
    revealed: string[] = [];
    verifier = new Verifier(this);
    worktrees = new Worktrees(this);
    limits: Limits;
    monitor: Monitor;
    tasks: TaskEngine;
    readonly authority: TaskAuthority;
    readonly operations: TaskOperations;
    readonly summaries = new TaskSummaries(this);
    checkpoints = new Checkpoints(this);
    readonly preparing = new Map<string, AbortController>();
    readonly external = new ExternalSessions(this);

    private readonly permissions = new CommandPermissions(this);
    private readonly turns = new TurnDispatch(this, {
        journal: (thread, turn, kind, data) => this.journal(thread, turn, kind, data),
        workIssue: (t, item) => this.workIssue(t, item),
        revokeAcp: t => this.permissions.revokeAcp(t),
        adapter: (key, t, i) => this.adapter(key, t, i),
        busyWork: key => this.busyWork(key),
        removeIdle: key => this.idleClaude.delete(key),
        settleClaude: t => this.settleClaude(t),
        retiring: island => this.retiring.get(island),
    });
    private journal(thread: string, turn: string | undefined, kind: Kind, data: Event['data']) {
        if (kind === 'turn.ended') this.operations?.forget(thread, turn);
        if (kind === 'turn.started') {
            const run = this.active.get(thread);
            if (run?.thread.council && run.localTurn === turn) this.council.bindPrompt(run);
        }
        // The in-memory log keeps only first/latest work snapshots. Preserve the
        // time and sequence of real progress across identical running snapshots.
        if (kind === 'work.updated' && data.status === 'running') {
            const old = this.work(thread).find(w => w.id === data.id && w.turnId === turn) as
                Event['data'] | undefined;
            const advanced =
                !old ||
                old.status !== 'running' ||
                (data.outputTail && data.outputTail !== old.outputTail) ||
                data.usage?.total > (old.usage?.total ?? 0) ||
                data.usage?.toolUses > (old.usage?.toolUses ?? 0);
            data = {
                ...data,
                turnId: turn,
                workProgress: advanced
                    ? { at: Date.now(), seq: (this.db.logs[thread]?.at(-1)?.seq ?? 0) + 1 }
                    : old.workProgress,
            };
        }
        this.notify({ event: this.db.add(thread, turn, kind, data) });
        if (kind === 'turn.ended' && !this.active.get(thread)?.backgroundAuto)
            this.external.ended(thread, data.status === 'completed');
        if (kind === 'work.updated' && data.status !== 'running')
            queueMicrotask(() => this.tasks.workEnded(thread));
    }
    record(t: string, u: string | undefined, k: Kind, d: Event['data']) {
        if (this.closing) return;
        this.journal(t, u, k, d);
        if (u && k === 'work.updated' && this.monitor.progress(t, u, k)) this.pushIndex();
    }
    modelStatus: NonNullable<Snapshot['modelStatus']> = {};
    private probes = new Map<
        string,
        {
            ctl: AbortController;
            done: Promise<void>;
            selectedModel?: string;
            passive?: boolean;
        }
    >();
    private passiveReadAt = new Map<string, number>();
    private modelFile(id: string) {
        return path.join(this.db.root, 'models', id + '.json');
    }
    private slashCommands: Record<string, SlashCommand[]> = {};
    private commandFile(id: string) {
        return path.join(this.db.root, 'models', id + '.commands.json');
    }
    private storeCommands(id: string, list: SlashCommand[]) {
        if (this.closing || JSON.stringify(this.slashCommands[id]) === JSON.stringify(list)) return;
        this.slashCommands[id] = list;
        try {
            const file = this.commandFile(id);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            atomic(file, list);
        } catch {
            // Discovery is a cache. Never end a live turn just because its menu could not be saved.
        }
        this.pushIndex();
    }
    private setCatalog(id: string, rows: Models, fromDisk = false) {
        if (fromDisk && this.island(id).provider === 'acp') {
            // Older caches copied the current selector to every row.
            rows = rows.map(m =>
                m.capabilities?.effort
                    ? m
                    : {
                          ...m,
                          capabilities: { ...m.capabilities, effort: { state: 'unknown' } },
                      },
            );
        }
        const catalog: Models = trackCatalog(rows, () =>
            this.models[id] === catalog ? catalogStatus(this, id) : { withdrawn: true },
        );
        this.models[id] = catalog;
    }
    private storeModels(id: string, list: Models, modes?: string[]) {
        if (this.closing || !list.length) return;
        this.setCatalog(id, list);
        const at = Date.now();
        this.modelStatus[id] = { at };
        if (modes) this.codexModes[id] = modes;
        else delete this.codexModes[id];
        const file = this.modelFile(id);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        atomic(file, { at, list, ...(modes ? { modes } : {}) });
        this.pushIndex();
    }
    private recentRoutes(island: Island) {
        return island.preset === 'opencode'
            ? (this.models[island.id] ?? [])
                  .filter(row => row.acpCatalog && lastKnownEfforts(island, row).some(v => v !== 'default'))
                  .sort((a, b) => (b.capabilities?.effort?.at ?? 0) - (a.capabilities?.effort?.at ?? 0))
                  .map(row => row.model)
            : [];
    }
    private directoryRows(island: Island, info: AcpInfo, selected?: string): Models {
        const version = info.version;
        const old = new Map(this.models[island.id]?.map(m => [m.model, m]));
        return info.models.map(row => {
            const prior = old.get(row.model);
            const observed = row.capabilities?.effort;
            // Most ACP replies list every model but give selectors only for the
            // active route. A read of B must not erase or renew a previous read
            // of A, including after its TTL. Explicit empties and malformed controls win.
            const known = prior?.capabilities?.effort;
            const previous =
                version &&
                (observed?.state === 'unknown' || observed?.state === 'failed') &&
                !observed.reason &&
                prior?.acpCatalog &&
                prior.acpCatalogVersion === version &&
                prior.agentId === row.agentId &&
                known?.at &&
                (known.state === 'unsupported' || lastKnownEfforts(island, prior).length)
                    ? prior
                    : undefined;
            const unconfirmed = observed?.state === 'failed' || row.model === selected || observed?.source;
            return {
                ...row,
                acpCatalog: true as const,
                ...(version ? { acpCatalogVersion: version } : {}),
                ...(previous && known
                    ? {
                          efforts: previous.efforts,
                          defaultEffort: previous.defaultEffort,
                          capabilities: {
                              ...row.capabilities,
                              effort:
                                  unconfirmed && known.state !== 'unsupported'
                                      ? { ...known, state: observed?.state === 'failed' ? 'failed' : 'stale' }
                                      : known,
                          },
                      }
                    : {}),
            };
        });
    }
    sessionMenu(t: Thread, options: Options, picker: boolean) {
        const adapter = this.pool.get(t.island);
        if (!(adapter instanceof Acp)) return;
        const live = adapter.menuFor(t.id, t.remote, picker);
        if (!live || !t.delegatedFrom || !options.effort || !options.model) return live;
        const i = this.island(t.island);
        if (!isAgy(i)) return live;
        // After a long idle the connected menu itself can expire. Only a previously
        // offered exact choice may then use the CLI preflight; never bypass a refusal.
        // null distinguishes this from an absent session (no fallback to a sibling).
        const row = modelEntry(i, live.models, options.model);
        if (
            row?.capabilities?.effort?.state === 'available' &&
            row.efforts.includes(options.effort) &&
            modelCapabilities(i, live.models, options.model).capabilities.effort?.state === 'stale'
        )
            return null;
        return live;
    }
    async refreshThreadModels(thread: string, model: string) {
        const t = this.thread(thread);
        const island = this.island(t.island);
        check(scopedAcp(island) && text(model, 150) && model.trim() && !model.includes('\0'));
        const adapter = this.pool.get(t.island);
        if (
            this.closing ||
            this.active.has(thread) ||
            this.preparing.has(thread) ||
            !(adapter instanceof Acp) ||
            !t.remote
        )
            return false;
        const ok = await adapter.refreshMenu(thread, t.remote, model, signal =>
            probeAcp(island, this.db.root, signal, model, this.recentRoutes(island)).then(
                ({ acp, grokState }) => ({
                    ...acp,
                    grokState,
                }),
            ),
        );
        if (!this.closing && this.pool.get(t.island) === adapter) this.pushIndex();
        return ok;
    }
    refreshModels(id: string, force: boolean, selectedModel?: string): Promise<void> {
        check(typeof force === 'boolean');
        const i = this.island(id),
            state = this.modelStatus[id],
            pending = this.probes.get(id);
        if (selectedModel !== undefined) {
            check(
                force &&
                    scopedAcp(i) &&
                    text(selectedModel, 150) &&
                    selectedModel.trim() &&
                    !selectedModel.includes('\0'),
            );
        }
        if (pending) {
            if (!force || (!pending.passive && selectedModel === pending.selectedModel)) return pending.done;
            pending.ctl.abort();
        }
        const passive = !force && scopedAcp(i);
        if (passive) {
            // Reopening a stale independent catalog must not start a conversation.
            // On peers without session/options the explicit action can still probe one route.
            const now = Date.now();
            const last = this.passiveReadAt.get(id);
            if (
                this.closing ||
                catalogStatus(this, id)?.withdrawn ||
                (last !== undefined && now >= last && now - last < 60_000) ||
                !this.models[id]?.some(
                    m =>
                        m.acpCatalog &&
                        (state?.failed ||
                            now - (state?.at ?? 0) >= catalogLifetime ||
                            now - (m.capabilities?.effort?.at ?? now) >= catalogLifetime),
                )
            )
                return Promise.resolve();
            this.passiveReadAt.set(id, now);
        }
        if (
            this.closing ||
            (!force && !passive && i.provider === 'acp' && !isAgy(i)) ||
            (!force &&
                !passive &&
                state?.at &&
                state.at <= Date.now() &&
                Date.now() - state.at < catalogLifetime)
        )
            return Promise.resolve();
        const ctl = new AbortController(),
            timer = setTimeout(() => ctl.abort(), i.provider === 'acp' && !isAgy(i) ? 60000 : 30000);
        if (!passive) {
            this.modelStatus[id] = { ...state, loading: true, loadingModel: selectedModel };
            this.pushIndex();
        }
        const done = (async () => {
            try {
                if (passive) {
                    const before = this.acp[id];
                    const { acp } = await probeAcp(i, this.db.root, ctl.signal, undefined, [], true);
                    if (
                        ctl.signal.aborted ||
                        this.probes.get(id)?.ctl !== ctl ||
                        this.modelStatus[id] !== state ||
                        this.acp[id] !== before ||
                        !acp.version ||
                        acp.version !== before?.version
                    )
                        return;
                    // An options reply may describe only its selected route. It is not
                    // a full listing, so leave the rest of the directory untouched.
                    const updates = new Map(acp.models.map(m => [m.model, m]));
                    let changed = false;
                    const models = this.models[id].map(m => {
                        const update = updates.get(m.model);
                        const effort = update?.capabilities?.effort;
                        if (
                            !update ||
                            update.agentId !== m.agentId ||
                            m.acpCatalogVersion !== acp.version ||
                            (effort?.state !== 'available' && effort?.state !== 'unsupported')
                        )
                            return m;
                        changed = true;
                        return {
                            ...m,
                            efforts: update.efforts,
                            defaultEffort: update.defaultEffort,
                            capabilities: { ...m.capabilities, effort },
                        };
                    });
                    if (changed) this.storeAcp(id, { ...before, models });
                    return;
                }
                const c = this.pool.get(id),
                    live = c instanceof Codex && c.wire && !c.wire.dead ? c : undefined;
                if (live)
                    await Promise.race([
                        live.ready,
                        new Promise<never>((_, reject) =>
                            ctl.signal.addEventListener('abort', () => reject(Error('Model probe stopped')), {
                                once: true,
                            }),
                        ),
                    ]);
                if (ctl.signal.aborted) throw Error('Model probe stopped');
                const wire = live?.wire;
                const { rows, modes, acp }: Awaited<ReturnType<typeof probeModels>> = selectedModel
                    ? await probeAcp(i, this.db.root, ctl.signal, selectedModel, this.recentRoutes(i))
                    : await probeModels(i, this.db.root, ctl.signal, wire);
                if (this.probes.get(id)?.ctl !== ctl || !this.modelStatus[id]?.loading) return;
                if (ctl.signal.aborted) throw Error('Model probe stopped');
                if (acp && (rows.length || acp.modes.length)) {
                    if (scopedAcp(i)) acp.models = this.directoryRows(i, acp, selectedModel);
                    this.storeAcp(id, acp);
                } else if (acp && acp.images !== undefined) {
                    // A handshake alone is not a replacement for the last usable model catalog.
                    this.acp[id] = { ...(this.acp[id] ?? acp), images: acp.images, cached: false };
                }
                if (!rows.length) throw Error('Empty model list');
                if (wire) live?.refreshCatalog(wire, rows);
                if (!acp)
                    this.storeModels(id, isAgy(i) ? mergeAgy(rows, this.acp[id]?.models ?? []) : rows, modes);
            } catch {
                if (!this.closing && this.probes.get(id)?.ctl === ctl && this.modelStatus[id]?.loading) {
                    this.modelStatus[id] = { at: this.modelStatus[id]?.at, failed: true };
                    this.pushIndex();
                    if (selectedModel) throw Error(tr('models.failed'));
                }
            } finally {
                clearTimeout(timer);
                if (this.probes.get(id)?.ctl === ctl) this.probes.delete(id);
            }
        })();
        this.probes.set(id, { ctl, done, selectedModel, passive });
        return done;
    }
    models: Snapshot['models'] = {};
    codexModes: Record<string, string[]> = {};
    cliVersions: Record<string, SeenVersion> = {};
    private versionFile() {
        return path.join(this.db.root, 'cli-versions.json');
    }
    // Written only when an island reports a different version, so a handshake per turn costs nothing.
    storeVersion(id: string, version: string) {
        if (
            this.closing ||
            !parseVersion(version) ||
            !this.db.settings.islands.some(i => i.id === id) ||
            this.cliVersions[id]?.version === version
        )
            return;
        this.cliVersions[id] = { version, at: Date.now() };
        atomic(this.versionFile(), this.cliVersions);
        this.pushIndex();
    }
    acp: Record<string, AcpInfo> = {};
    active = new Map<string, Run>();
    pool = new Map<string, ProviderAdapter>();
    work(key?: string) {
        return key ? (this.db.work[key] ?? []) : Object.values(this.db.work).flat();
    }
    private busyWork(key: string) {
        return workCounts(this.work(key).filter(w => !w.worker)).n > 0;
    }
    turnInFlight(t: Thread) {
        // Claude may start an auto-turn between a background completion and the next init frame.
        const provider = this.pool.get(t.id);
        return (
            this.active.has(t.id) ||
            this.preparing.has(t.id) ||
            (provider instanceof Claude && !!provider.followup)
        );
    }
    private workIssue(t: Thread, w: Pick<WorkItem, 'id' | 'turnId' | 'title'>, declined = false) {
        const job = declined ? this.work(t.id).find(i => i.id === w.id && i.turnId === w.turnId) : w;
        this.monitor.add({
            kind: 'failed',
            thread: t.id,
            turn: w.turnId,
            key: `work:${t.id}:${w.turnId}:${w.id}:${declined ? 'approval' : 'end'}`,
            ...this.monitor.titleFields(t),
            ...fields(
                'detail',
                msg(declined ? 'work.declined' : 'work.problem', { title: workTitleMessage(t.id, job ?? w) }),
            ),
        });
        this.pushIndex();
    }
    taskCommand<C extends QueueCommand>(command: C): QueueResults[C['action']];
    taskCommand(command: Command): ReturnType<TaskEngine['command']>;
    taskCommand(command: Command | QueueCommand) {
        if (command?.op === 'queue') return this.tasks.recovery.queue(command);
        // Permission changes belong to the board IPC, never the provider's task tools.
        if (command?.op === 'setRoundAccess') return setRoundAccess(this, command);
        return this.tasks.command(command);
    }
    receipt(id: string, action: ReceiptAction) {
        // Reject stale replays before Deliveries reserves a new receipt.
        if (action?.action === 'resend') {
            const row = this.deliveries.rows.find(r => r.id === id);
            if (row) {
                const th = this.thread(row.thread);
                const task = th.task && this.tasks.task(th.task);
                if (task && row.kind !== 'report') {
                    // A dialog may outlive its recipient, a handoff or a human decision.
                    check(canRetryDelivery(task, th), tr('flow.unavailable'));
                }
                if (row.kind !== 'worker' && task && task.reviewReceipts?.[id])
                    this.tasks.guardReviews(
                        task,
                        task.assignments.find(a => a.id === th.assignment),
                        row,
                    );
            }
        }
        return this.deliveries.action(id, action);
    }

    async sendDraft(key: string, prompt: string, o: Options, pictures: unknown, draftId: string) {
        check(id(key) && id(draftId));
        try {
            await this.interactive(key, prompt, o, pictures, draftId);
            return null;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    }
    async interactive(key: string, prompt: string, o: Options, pictures?: unknown, draftId?: string) {
        const send = () => this.turns.interactive(key, prompt, o, pictures, draftId);
        if (pictures === undefined && this.thread(key).externalOrigin)
            return this.external.interactive(key, send);
        return send();
    }
    steer(key: string, turn: string, input: string | { text: string; replyTo: number }) {
        return this.turns.steer(key, turn, input);
    }
    async workProcesses(key: string) {
        const t = this.thread(key),
            a = this.pool.get(this.key(t));
        return a?.processes ? await a.processes(key) : [];
    }
    async workAction(key: string, id: string, action: 'stop' | 'output' | 'dismiss') {
        const t = this.thread(key),
            w = this.work(key).find(w => w.id === id),
            adapter = this.pool.get(this.key(t)),
            p = this.island(t.island).provider;
        // Dismiss only stops tracking an item the provider cannot stop or confirm; it never ends a process.
        if (action === 'dismiss') {
            check(w && w.status === 'running' && !w.worker, tr('work.refused'));
            adapter?.forgetWork?.(key, id);
            this.record(key, w.turnId, 'work.updated', {
                ...w,
                status: 'unknown',
                dismissed: true,
                endedAt: Date.now(),
            });
            return '';
        }
        if (w?.worker) {
            const child = this.thread(w.worker);
            check(action === 'stop' && child.delegatedFrom?.thread === key);
            await this.stop(child.id);
            return '';
        }
        check(
            w &&
                adapter?.workAction &&
                (action === 'stop'
                    ? w.status === 'running' && (p === 'claude' || p === 'codex')
                    : action === 'output' && w.type === 'command' && (p === 'claude' || p === 'codex')),
            tr('work.refused'),
        );
        try {
            return await adapter.workAction(key, id, action);
        } catch (e) {
            const current = this.work(key).find(v => v.id === id);
            if (current)
                this.record(key, current.turnId, 'work.updated', { ...current, controlError: String(e) });
            throw e;
        }
    }
    private idleClaude = new Map<string, string>(); // insertion order is last completion order

    autoAllow(t: Thread, c: { command: string; cwd?: string }) {
        return this.permissions.autoAllow(t, c);
    }
    // The project's extra folders that exist now; a folder that went missing is skipped, not an error.
    extraDirs(t: Pick<Thread, 'project' | 'externalOrigin'>) {
        if (t.externalOrigin) return [];
        const p = this.db.state.projects.find(x => x.id === t.project);
        return (p?.extra ?? []).filter(d => {
            try {
                return fs.statSync(d).isDirectory();
            } catch {
                return false;
            }
        });
    }
    // Only the extra folders editor (IPC projectExtra); no agent tool reaches this.
    setExtraFolders(key: string, folders: unknown) {
        check(
            id(key) &&
                Array.isArray(folders) &&
                folders.length <= extraLimit &&
                folders.every(f => typeof f === 'string' && f.length <= 1000),
            tr('extra.invalid'),
        );
        const p = this.db.state.projects.find(x => x.id === key);
        check(p, tr('restore.projectNotFound'));
        const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s),
            own = fold(fs.realpathSync.native(p.path)),
            seen = new Set<string>(),
            out: string[] = [];
        for (const f of folders as string[]) {
            check(path.isAbsolute(f), tr('extra.invalid'));
            let real: string;
            try {
                real = fs.realpathSync.native(f);
                check(fs.statSync(real).isDirectory(), tr('extra.invalid'));
            } catch {
                throw new MessageError(msg('extra.invalid'));
            }
            check(fold(real) !== own, tr('extra.same'));
            if (seen.has(fold(real))) continue;
            seen.add(fold(real));
            out.push(real);
        }
        if (out.length) p.extra = out;
        else delete p.extra;
        this.db.save();
        this.changed();
    }

    sharedModules(t: Thread, c: { command: string; cwd?: string }) {
        return this.permissions.sharedModules(t, c);
    }
    allowCommands(thread: string, request: string) {
        this.permissions.allowCommands(thread, request);
    }
    stopWorkerCommands(thread: string) {
        this.permissions.stopWorkerCommands(thread);
    }
    acpCommands(thread: string, ticket: string | null) {
        this.permissions.acpCommands(thread, ticket);
    }
    stopAllowing(task: string, assignment: string) {
        this.permissions.stopAllowing(task, assignment);
    }
    // Before a worktree is removed: idle CLI processes started inside it are closed (Windows keeps a process's folder locked).
    // One still in a turn or busy with background work keeps it, and the removal waits.
    async releaseFolder(root: string) {
        const inside = (p?: string) => {
            if (!p) return false;
            const r = path.relative(root, p);
            return !r.startsWith('..') && !path.isAbsolute(r);
        };
        const found = [...this.pool].filter(([, a]) =>
            inside((a as { wire?: { folder?: string } }).wire?.folder),
        );
        for (const [k] of found)
            check(
                !this.active.has(k) &&
                    !this.busyWork(k) &&
                    ![...this.active.values()].some(
                        r => r.thread.island === k && this.pool.get(this.key(r.thread)) === this.pool.get(k),
                    ),
                tr('worktree.processBusy'),
            );
        const exits: Promise<void>[] = [];
        for (const [k, a] of found) {
            const w = (a as { wire?: { exited(): Promise<void> } }).wire;
            if (w) exits.push(w.exited());
            this.pool.delete(k);
            this.idleClaude.delete(k);
            a.close();
        }
        await Promise.race([Promise.all(exits), new Promise(r => setTimeout(r, 8000))]);
    }
    private forgetClaude(t: Thread, a: ProviderAdapter) {
        if (this.busyWork(t.id) || this.active.has(t.id) || this.pool.get(t.id) !== a) return;
        this.idleClaude.delete(t.id);
        this.pool.delete(t.id);
    }
    private settleClaude(t: Thread) {
        const a = this.pool.get(t.id);
        if (!a || this.busyWork(t.id) || this.active.has(t.id)) return;
        if (a instanceof Claude && (!a.wire || a.wire.dead)) {
            a.close();
            this.forgetClaude(t, a);
            return;
        }
        this.idleClaude.delete(t.id);
        this.idleClaude.set(t.id, t.island);
        const idle = [...this.idleClaude].filter(
            ([id, island]) =>
                island === t.island && !this.active.has(id) && !this.busyWork(id) && this.pool.has(id),
        );
        for (const [id] of idle.slice(0, -2)) {
            const old = this.pool.get(id)!;
            this.idleClaude.delete(id);
            this.pool.delete(id);
            if (old instanceof Claude && old.wire) {
                const exit = old.wire.exited(),
                    all = this.retiring.get(t.island) ?? new Set();
                this.retiring.set(t.island, all);
                all.add(exit);
                void exit.then(() => all.delete(exit));
            }
            old.close();
        }
    }
    idleClaudeForUsage(id: string) {
        for (const [thread, island] of [...this.idleClaude].reverse()) {
            if (
                island !== id ||
                this.active.has(thread) ||
                this.busyWork(thread) ||
                this.preparing.has(thread)
            )
                continue;
            const adapter = this.pool.get(thread);
            if (adapter instanceof Claude && adapter.usageReady(this.island(id))) return adapter;
        }
    }
    hooks: Hooks;
    closing = false;
    // Shared session clock: opening a second renderer must not wake an island with no events.
    private islandFirstSeen: Record<string, number> = {};
    private rememberIslands() {
        const now = Date.now();
        this.islandFirstSeen = Object.fromEntries(
            this.db.settings.islands.map(i => [i.id, this.islandFirstSeen[i.id] ?? now]),
        );
    }
    constructor(
        public db: Store,
        private notify: (u: Update) => void,
        focused = () => false,
        onNew: (i: InboxItem) => void = () => {},
        mainFrame: () => object | null | undefined = () => undefined,
    ) {
        this.council = new CouncilRunner(this);
        this.rememberIslands();
        for (const island of db.settings.islands) {
            if (island.provider !== 'codex') {
                try {
                    const list = JSON.parse(fs.readFileSync(this.commandFile(island.id), 'utf8'));
                    if (Array.isArray(list)) this.slashCommands[island.id] = commandList(list);
                } catch {
                    /* Not discovered yet. */
                }
            }
            if (island.provider !== 'acp') continue;
            try {
                const c: AcpInfo = JSON.parse(fs.readFileSync(this.acpFile(island.id), 'utf8'));
                if (
                    c.defaults &&
                    Array.isArray(c.modes) &&
                    Array.isArray(c.models) &&
                    c.models.every(m => typeof m.model === 'string' && Array.isArray(m.efforts))
                ) {
                    this.acp[island.id] = { ...c, cached: true };
                    this.setCatalog(island.id, c.models, true);
                }
            } catch {
                /* No usable discovery cache; the next real session supplies it. */
            }
        }
        for (const i of db.settings.islands) {
            try {
                const { list, at, modes } = JSON.parse(fs.readFileSync(this.modelFile(i.id), 'utf8'));
                if (
                    Number.isFinite(at) &&
                    Array.isArray(list) &&
                    list.length &&
                    list.every(m => typeof m?.model === 'string' && Array.isArray(m.efforts))
                ) {
                    this.setCatalog(i.id, list, true);
                    this.modelStatus[i.id] = { at };
                    if (
                        i.provider === 'codex' &&
                        Array.isArray(modes) &&
                        modes.every(m => typeof m === 'string')
                    )
                        this.codexModes[i.id] = modes;
                }
            } catch {
                /* No valid list yet. */
            }
        }
        try {
            const v = JSON.parse(fs.readFileSync(this.versionFile(), 'utf8'));
            if (v && typeof v === 'object')
                for (const i of db.settings.islands) {
                    const e = v[i.id];
                    if (typeof e?.version === 'string' && parseVersion(e.version) && Number.isFinite(e.at))
                        this.cliVersions[i.id] = { version: e.version, at: e.at };
                }
        } catch {
            /* No versions seen yet. */
        }
        db.restoreEfforts();
        this.limits = new Limits(this);
        this.tasks = new TaskEngine(this);
        this.authority = new TaskAuthority(this, mainFrame);
        this.operations = new TaskOperations(this, mainFrame);
        const ms = Number(process.env.COOPLAND_MINUTE_MS);
        this.monitor = new Monitor(
            this,
            fake() && Number.isSafeInteger(ms) && ms >= 4 ? ms : 60000,
            focused,
            onNew,
        );
        for (const t of this.tasks.tasks) this.tasks.checkReviews(t);
        this.deliveries.syncInbox();
        this.hooks = {
            commands: (id, list) => this.storeCommands(id, list),
            auto: prev => this.turns.beginAuto(prev),
            workIssue: (r, id) => this.workIssue(r.thread, { id, turnId: r.localTurn!, title: '' }, true),
            serverChanged: () => {
                if (!this.closing) this.pushIndex();
            },
            quota: this.limits.update,
            raw: (thread, dir, frame) => {
                if (dir === 'in' && this.active.has(thread)) this.monitor.lastContact[thread] = Date.now();
                // A provider may include pre-link history even in a resume response.
                if (
                    this.external.enabled &&
                    nativeLink(this.active.get(thread)?.thread ?? db.state.threads.find(x => x.id === thread))
                )
                    return;
                db.raw(thread, dir, frame);
            },
            save: () => {
                db.save();
                this.changed();
            },
            saveBaseline: (thread, total) => {
                // The live meter reads usage events, not this restart counter. Keep the
                // commit synchronous, but only republish for other visible changes.
                const reconcile =
                    this.monitor.hasStall ||
                    db.state.tasks.some(t => t.scopeRequests?.length) ||
                    this.collab.queue().length > 0;
                const receipts = this.deliveries.rows;
                if (!reconcile && isDeepStrictEqual(thread.baseline, total)) {
                    // Even an unchanged counter can coincide with receipt expiry.
                    if (!receipts.length) return;
                    const ids = new Set(db.state.threads.map(t => t.id));
                    if (retain(receipts, ids).length === receipts.length) return;
                }
                thread.baseline = total;
                db.save();
                if (reconcile || receipts.length !== this.deliveries.rows.length) this.changed();
            },
            models: (island, list, modes) => {
                this.storeModels(island, list, modes);
            },
            version: (island, version) => this.storeVersion(island, version),
        };
        for (const t of db.state.threads)
            for (const w of this.work(t.id))
                if (w.status === 'lost' || w.status === 'failed') this.workIssue(t, w);
        this.council.recover();
        this.collab.recover();
        this.tasks.recoverVerify();
        // Only confirmed, unconsumed entries survive. A running attempt is never a queue entry.
        for (const t of this.tasks.tasks)
            if (
                this.tasks.recoverHandoffs(t) ||
                t.assignments.some(a => a.recovery || this.limits.wakeup.released(a))
            )
                this.tasks.advance(t);
        this.monitor.restored();
        const warning = db.ledgerRecovery;
        if (warning)
            this.monitor.add({
                kind: 'ledgerRecovery',
                key: 'ledger:' + warning.file,
                ...fields('title', msg('polish.ledgerDamaged')),
                ...fields(
                    'detail',
                    msg(warning.blocked ? 'polish.ledgerLocked' : 'polish.ledgerBackup', {
                        file: warning.file,
                    }),
                ),
            });
        for (const key of pendingRemovals(db.state)) {
            try {
                this.remove(key);
            } catch {
                /* remove records the failure and keeps the journal entry. */
            }
        }
    }
    private acpFile(id: string) {
        return path.join(this.db.root, 'acp', id + '.json');
    }
    private storeAcp(id: string, info: AcpInfo) {
        if (this.closing) return;
        const previous = this.acp[id];
        const { sessionCapabilities: _, ...cache } = info;
        if (info.capabilities?.model?.state === 'stale' && this.modelStatus[id]?.loading)
            this.modelStatus[id] = { at: this.modelStatus[id].at };
        this.acp[id] = this.external.enabled ? info : cache;
        if (info.version) this.storeVersion(id, info.version);
        const file = this.acpFile(id);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        atomic(file, cache);
        // Keep an independently discovered island catalog separate from a single
        // session's selectors. A version change or withdrawal still invalidates it.
        const island = this.island(id);
        const independent =
            previous?.capabilities?.model?.state !== 'stale' &&
            (isAgy(island)
                ? this.modelStatus[id]?.loading ||
                  this.models[id]?.some(m => m.capabilities?.effort?.source === 'agy-models')
                : scopedAcp(island) &&
                  previous?.version === info.version &&
                  this.models[id]?.some(m => m.acpCatalog) &&
                  !info.models.some(m => m.acpCatalog));
        if (!independent && info.models.length && previous?.models !== info.models)
            this.hooks.models(id, isAgy(island) ? info.models.map(agyGroupInfo) : info.models);
        else this.pushIndex();
    }
    private acpAdapter(id: string) {
        return new Acp(
            this.hooks,
            info => this.storeAcp(id, info),
            this.acp[id] || { defaults: {}, modes: [], models: [] },
            () => {
                const i = this.island(id);
                if (i.preset !== 'opencode' || this.modelStatus[id]?.loading || this.modelStatus[id]?.failed)
                    return;
                return this.models[id]?.filter(m => m.acpCatalog);
            },
        );
    }

    private adapter(key: string, t: Thread, i: Island) {
        if (t.externalOrigin) this.external.prepare(this.active.get(t.id)!);
        let adapter = this.pool.get(key);
        if (!adapter || (adapter instanceof Acp && !adapter.alive())) {
            adapter =
                i.provider === 'codex'
                    ? new Codex(this.hooks)
                    : i.provider === 'acp'
                      ? this.acpAdapter(i.id)
                      : new Claude(
                            this.hooks,
                            () => this.forgetClaude(t, adapter!),
                            (th, remote) => this.external.canBind(th, remote),
                        );
            this.pool.set(key, adapter);
        }
        return adapter;
    }
    private threadActivity() {
        return {
            busyThreads: [...new Set([...this.active.keys(), ...this.preparing.keys()])],
            checkpointQueue: this.checkpoints.pending(),
        };
    }
    index(includeWakeups = true) {
        return {
            ...(this.external.enabled ? { externalSessions: true as const } : {}),
            placements: lifePlacements(this.db.root),
            cliVersions: this.cliVersions,
            codexModes: this.codexModes,
            slashCommands: this.slashCommands,
            verifying: [...this.verifier.live.keys()],
            verifyingThreads: [...this.verifier.live.values()].map(v => v.thread),
            modelStatus: this.modelStatus,
            islandFirstSeen: this.islandFirstSeen,
            acp: this.acp,
            acpSessions: Object.fromEntries(
                Array.from(this.pool.values()).flatMap(a => (a instanceof Acp ? a.sessionMenus : [])),
            ),
            acpCommandThreads: Array.from(this.pool.values()).flatMap(a =>
                a instanceof Acp ? a.commandThreads : [],
            ),
            ...this.threadActivity(),
            checkpointRevision: this.checkpoints.revision,
            quota: this.limits.values,
            timedResumeIslands: [...this.db.timedResumeIslands],
            ...(includeWakeups ? { quotaWakeups: this.limits.wakeup.groups() } : {}),
            quotaWakeDisabled: this.db.settings.islands
                .filter(i => this.db.quotaChecks[i.id]?.disabled)
                .map(i => i.id),
            loginBlocked: this.db.settings.islands.filter(i => this.tasks.recovery.held(i.id)).map(i => i.id),
            quotaHolds: this.db.settings.islands.filter(i => this.limits.held(i.id)).map(i => i.id),
            activeServers: [...this.pool]
                .filter(([, a]) => (a instanceof Codex || a instanceof Acp) && a.wire && !a.wire.dead)
                .map(([id]) => id),
            inbox: this.monitor.box.items,
            delegationQueue: this.collab.queue(),
            waits: this.monitor.waits,
            lastContact: { ...this.monitor.lastContact },
            minuteMs: this.monitor.minute,
            state: this.db.state,
            settings: this.db.settings,
            environments: this.authority.panel?.observations(),
            models: snapshotModels(this),
        };
    }
    changed() {
        this.monitor.tasks();
        this.pushIndex();
    }
    pushClock(clock: number) {
        this.notify({
            clock,
            ...(this.monitor.hasStall ? { lastContact: { ...this.monitor.lastContact } } : {}),
        });
    }
    private sentUsage?: Store['removedUsage'];
    private sentCouncilRevision = 0;
    private sentWakeups?: Snapshot['quotaWakeups'];
    refreshWakeups() {
        if (!isDeepStrictEqual(this.sentWakeups, this.limits.wakeup.groups())) this.pushIndex();
    }
    pushIndex() {
        const index = this.index(),
            usage = this.db.removedUsage;
        this.notify({
            index: {
                ...index,
                ...(this.sentUsage === usage ? {} : { removedUsage: usage }),
                ...(this.sentCouncilRevision === this.council.revision
                    ? {}
                    : { councils: this.council.items }),
            },
        });
        this.sentCouncilRevision = this.council.revision;
        this.sentUsage = usage;
        this.sentWakeups = index.quotaWakeups;
    }
    snapshot(includeWakeups = true) {
        return {
            ...this.index(includeWakeups),
            councils: this.council.items,
            work: this.db.work,
            removedUsage: this.db.removedUsage,
            logs: this.db.logs,
        };
    }
    island(key: string) {
        const i = this.db.settings.islands.find(i => i.id === key);
        check(i, tr('thread.islandNotFound'));
        return i;
    }
    thread(key: string) {
        check(id(key));
        const t = this.db.state.threads.find(t => t.id === key);
        check(t, tr('thread.threadNotFound'));
        check(!removalPending(this.db.state, key), 'THREAD_REMOVAL_PENDING');
        return t;
    }
    project(cwd: string) {
        const p = this.db.state.projects.find(p => p.path.toLowerCase() === cwd.toLowerCase());
        if (p) return p.id;
        const key = uuid();
        this.db.state.projects.push({ id: key, path: cwd, name: path.basename(cwd) || cwd });
        this.db.save();
        this.changed();
        return key;
    }
    // Removes a project from CoopLand: its conversations, tasks and checkpoint records. The folder's files stay.
    async removeProject(key: string) {
        check(id(key));
        const state = this.db.state,
            p = state.projects.find(x => x.id === key);
        check(p, tr('restore.projectNotFound'));
        this.external.reset();
        const threads = state.threads.filter(t => t.project === key),
            tasks = state.tasks.filter(t => t.project === key),
            running = new Set([...this.active.values()].map(r => r.thread.id));
        check(
            !threads.some(t => running.has(t.id) || this.work(t.id).some(w => w.status === 'running')) &&
                tasks.every(t => t.phase === 'draft' || this.tasks.finished(t)) &&
                !this.checkpoints.projectBusy(key),
            tr('project.removeBusy'),
        );
        // An unmerged or merged worktree still has a branch and folder in the user's repository: remove it first.
        check(
            !tasks.some(t => t.assignments.some(a => a.worktree && a.worktree.state !== 'removed')),
            tr('project.removeWorktree'),
        );
        // Preflight the whole batch before unlinking even the first task or conversation.
        const activity = {
            state,
            work: this.db.work,
            councils: this.council.items,
            ...this.threadActivity(),
        };
        check(
            tasks.every(t => this.tasks.removal(t).kind === 'delete') &&
                threads.every(
                    t =>
                        !this.turnInFlight(t) &&
                        !removalPending(state, t.id) &&
                        !threadMutationLock(activity, { ...t, task: undefined }).why &&
                        ![...this.verifier.live.values()].some(v => v.thread === t.id),
                ),
            tr('project.removeBusy'),
        );
        for (const t of tasks) this.tasks.command({ op: 'delete', task: t.id });
        for (const t of threads) this.remove(t.id);
        state.projects = state.projects.filter(x => x.id !== key);
        this.db.save();
        this.changed();
        await this.checkpoints.dropProject(key);
    }
    create(project: string, island: string, options?: Options) {
        return this.createThread(project, island, options);
    }
    createWorker(parent: Thread, island: string, options: Options, title: string, turn: string) {
        return this.createThread(parent.project, island, options, {
            title,
            delegatedFrom: { thread: parent.id, turn, depth: (parent.delegatedFrom?.depth ?? 0) + 1 },
            workerAccess: options.permission,
        });
    }
    createCouncilThread(parent: Thread, id: string, island: string, options: Options, title: string) {
        const discussion = this.island(island).provider === 'acp';
        check(options.permission === (discussion ? 'ask' : 'read'));
        if (discussion)
            check(
                this.council.items.some(
                    c =>
                        c.id === id &&
                        c.origin === parent.id &&
                        c.textOnly?.includes(island) &&
                        !c.attachments,
                ),
                tr('council.acpConsent'),
            );
        return this.createThread(parent.project, island, options, {
            title,
            workerAccess: options.permission,
            council: { id, origin: parent.id },
            autoResume: false,
        });
    }
    private createThread(
        project: string,
        island: string,
        options?: Options,
        worker?: Pick<Thread, 'title' | 'delegatedFrom' | 'workerAccess' | 'council' | 'autoResume'>,
    ) {
        check(id(project) && this.db.state.projects.some(p => p.id === project));
        const i = this.island(island);
        if (options !== undefined) validOptions(options, i.provider, i.preset, this.models[i.id], i.model);
        const t: Thread = {
            id: uuid(),
            project,
            island,
            title: '',
            options: options
                ? turnOptions(i, options, this.models[i.id])
                : islandOptions(i, this.acp[i.id]?.modes, this.models[i.id]),
        };
        if (worker) Object.assign(t, worker);
        this.db.state.threads.push(t);
        this.db.work[t.id] = [];
        this.db.save();
        this.changed();
        return t.id;
    }
    rename(key: string, title: string) {
        const t = this.thread(key);
        check(text(title, 100) && title.trim());
        t.title = title.trim();
        t.titleIsCustom = true;
        delete t.titleMsg;
        this.db.save();
        this.changed();
    }
    mutableThread(key: string, retry = false) {
        check(id(key), 'INVALID_THREAD_ID');
        const t = this.db.state.threads.find(x => x.id === key);
        check(t, 'THREAD_NOT_FOUND');
        check(retry || !removalPending(this.db.state, key), 'THREAD_REMOVAL_PENDING');
        // Re-check on the main process: a turn or receipt can arrive after the confirmation opened.
        const { why, working } = threadMutationLock(
            {
                state: this.db.state,
                work: this.db.work,
                councils: this.council.items,
                ...this.threadActivity(),
            },
            t,
        );
        if (why) {
            const code =
                why === 'polish.task'
                    ? 'TASK_THREAD'
                    : why === 'polish.pending'
                      ? 'DELIVERY_PENDING'
                      : 'THREAD_BUSY';
            throw Error(code + ': ' + tr(why, { n: working }));
        }
        return t;
    }
    setThreadInSidebar(key: string, visible: boolean) {
        check(typeof visible === 'boolean');
        const t = this.thread(key);
        const row = priorTaskThread(
            {
                state: this.db.state,
                work: this.db.work,
                councils: this.council.items,
                inbox: this.monitor.box.items,
                verifyingThreads: [...this.verifier.live.values()].map(v => v.thread),
                delegationQueue: this.collab.queue(),
                ...this.threadActivity(),
            },
            t,
        );
        check(row, tr('polish.task'));
        if (visible) delete t.hiddenAttempt;
        else {
            if (row.why) throw Error(tr(row.why, { n: row.working }));
            t.hiddenAttempt = row.prior.id;
        }
        this.db.save();
        this.pushIndex();
    }
    archive(key: string, archived: boolean) {
        check(typeof archived === 'boolean', 'INVALID_ARCHIVE_FLAG');
        const t = this.mutableThread(key);
        if (archived) {
            t.archivedAt ??= Date.now();
            this.permissions.revokeAcp(t);
            delete t.allowCommands;
        } else delete t.archivedAt;
        this.db.save();
        this.changed();
    }
    private removalAlert(key: string, e: unknown) {
        const code = (e as NodeJS.ErrnoException)?.code;
        const detail = msg('polish.retryRemoval', {
            code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : 'REMOVAL_FAILED',
        });
        const item = this.monitor.box.items.find(i => i.key === 'removal:' + key);
        if (item) this.monitor.box.revise(item, detail);
        else
            this.monitor.add({
                kind: 'removal',
                thread: key,
                key: 'removal:' + key,
                ...fields('title', msg('polish.removalFailed')),
                ...fields('detail', detail),
            });
        this.pushIndex();
        return new MessageError(detail);
    }
    remove(key: string) {
        try {
            this.finishRemoval(key);
        } catch (e) {
            if (removalPending(this.db.state, key)) throw this.removalAlert(key, e);
            throw e;
        }
    }
    private finishRemoval(key: string) {
        const t = this.mutableThread(key, true),
            relates = (r: Receipt) => r.thread === key || r.source === key;
        this.collab.forget(key);
        delete t.allowCommands;
        this.db.purgeThread(t);
        this.council.forget(t);
        this.idleClaude.delete(key);
        const shared = this.pool.get(t.island);
        if (shared instanceof Codex) shared.forget(key, nativeLink(t) ? t.remote : undefined);
        else if (shared instanceof Acp) shared.forget(key);
        if (this.key(t) === key) {
            this.pool.get(key)?.close();
            this.pool.delete(key);
        }
        const receiptIds = new Set(this.deliveries.rows.filter(relates).map(r => r.id));
        this.checkpoints.forget(key);
        this.monitor.forget(key, receiptIds);
        const state = this.db.state;
        state.receipts = this.deliveries.rows.filter(r => !relates(r));
        state.threads = state.threads.filter(x => x.id !== key);
        for (const x of state.threads) {
            if (x.relayFrom?.thread === key) delete x.relayFrom;
            if (x.relayTo === key) delete x.relayTo;
        }
        delete this.db.work[key];
        delete this.db.logs[key];
        const [first, ...rest] = pendingRemovals(state).filter(k => k !== key);
        if (first) state.pendingRemoval = first;
        else delete state.pendingRemoval;
        if (rest.length) state.morePendingRemovals = rest;
        else delete state.morePendingRemovals;
        this.db.save();
        this.changed();
    }
    key(t: Thread) {
        const provider = this.island(t.island).provider;
        return provider === 'claude' || (t.council && provider === 'acp') ? t.id : t.island;
    }
    // A lost thread field must not turn an assignment (even a former
    // attempt) into an unrelated chat with access to private source logs.
    assignmentThread(th: Thread) {
        return !!(
            th.assignment ||
            (th.task && !th.role) ||
            this.db.state.tasks.some(t => t.assignments.some(a => a.attempts.some(r => r.thread === th.id)))
        );
    }
    send(
        key: string,
        prompt: string,
        o: Options,
        origin?:
            | 'resume'
            | 'relay'
            | 'background'
            | 'worker'
            | 'composer'
            | 'council'
            | { coordinationGuard: () => void; auto?: 'resume' },
        receipt?: Receipt,
        previous?: Run,
        pictures?: { images: ChatImage[]; finish?: (accepted: boolean) => void },
        draftId?: string,
    ) {
        const th = this.thread(key);
        this.external.checkSend(th);
        if (origin === 'composer' && this.assignmentThread(th)) assignmentIdentity(this, th);
        return this.turns.send(key, prompt, o, origin, receipt, previous, pictures, draftId);
    }
    // A stuck or loop card stops only the turn it is about: pressed just after that turn ended, it must not stop the
    // next one, such as the turn a worker's report starts in its parent.
    async stopTurn(key: string, turn: string) {
        check(this.active.get(key)?.localTurn === turn, tr('thread.noActiveTurn'));
        return this.stop(key);
    }

    stop(key: string) {
        return this.turns.stop(key);
    }
    retainsRequest(key: string, turn: string, id?: string) {
        return this.permissions.retainsRequest(key, turn, id);
    }
    decide(key: string, request: string, d: Decision) {
        this.permissions.decide(key, request, d);
    }
    answer(key: string, request: string, answers: Record<string, string> | null) {
        this.permissions.answer(key, request, answers);
    }
    affectedWork(s: Settings) {
        return this.db.settings.islands.flatMap(prev => {
            const next = s.islands.find(i => i.id === prev.id);
            return this.configChanged(prev, next)
                ? this.db.state.threads
                      .filter(t => t.island === prev.id)
                      .flatMap(t =>
                          this.work(t.id)
                              .filter(w => w.status === 'running')
                              .map(w => `${t.id}:${w.turnId}:${w.id}`),
                      )
                : [];
        });
    }
    private configChanged(prev: Island, next?: Island) {
        const config = (i: Island | undefined) =>
            JSON.stringify(
                i && {
                    ...i,
                    // These are copied at creation. A new owner or worker does not change a running provider.
                    model: undefined,
                    effort: undefined,
                    defaultMode: undefined,
                    defaultPermission: undefined,
                    workerModel: undefined,
                    residents: undefined,
                    purpose: undefined,
                    quietMinutes: undefined,
                    turnBudget: undefined,
                    character: undefined,
                    sidebarIcon: undefined,
                    theme: undefined,
                    room: undefined,
                },
            );
        return config(prev) !== config(next);
    }
    settings(s: Settings, confirmed: string[] = []) {
        s = prepareSettings(this.db.root, s, this.models, this.db.settings);
        check(
            this.affectedWork(s).every(id => confirmed.includes(id)),
            tr('work.wait'),
        );
        for (const prev of this.db.settings.islands) {
            const next = s.islands.find(i => i.id === prev.id);
            const threads = this.db.state.threads.filter(t => t.island === prev.id);
            check(
                !threads.length || next?.provider === prev.provider,
                tr('polish.islandCount', { n: threads.length }),
            );
            check(
                next?.provider === prev.provider ||
                    !this.db.state.tasks.some(
                        t =>
                            t.coordinator?.island === prev.id ||
                            t.assignments.some(
                                a => a.island === prev.id || a.recovery?.row.after.island === prev.id,
                            ),
                    ),
                tr('thread.aTaskIsUsingThisIsland'),
            );
            // Watch thresholds do not change the provider process or its permissions.
            if (this.configChanged(prev, next)) {
                check(!this.limits.isReading(prev.id), tr('thread.waitForTheQuotaReadBeforeChanging'));
                check(
                    !threads.some(t => this.active.has(t.id)),
                    tr('thread.stopThisIslandSTurnsBeforeChanging'),
                );
                for (const k of [prev.id, ...threads.map(t => t.id)]) {
                    this.pool.get(k)?.close();
                    this.pool.delete(k);
                    this.idleClaude.delete(k);
                }
            }
        }
        const previous = this.db.settings;
        this.external.reset();
        this.db.configure(s, this.models);
        if (s.collab?.enabled === false && previous.collab?.enabled !== false)
            for (const t of this.db.state.threads) this.collab.forget(t.id);
        this.rememberIslands();
        for (const prev of previous.islands) {
            const next = s.islands.find(i => i.id === prev.id);
            const changedCatalog = !sameCatalog(prev, next);
            // Discard an in-flight probe using the old route, but keep the last known catalog,
            // worker model, usage and pending quota reminders when only the proxy changed.
            if (changedCatalog || (next && !sameProxy(prev, next))) {
                this.probes.get(prev.id)?.ctl.abort();
                this.probes.delete(prev.id);
                this.passiveReadAt.delete(prev.id);
                if (this.modelStatus[prev.id]?.loading)
                    this.modelStatus[prev.id] = { at: this.modelStatus[prev.id].at };
            }
            if (changedCatalog) {
                delete this.models[prev.id];
                delete this.codexModes[prev.id];
                delete this.slashCommands[prev.id];
                fs.rmSync(this.commandFile(prev.id), { force: true });
                delete this.modelStatus[prev.id];
                fs.rmSync(this.modelFile(prev.id), { force: true });
                if (prev.provider === 'acp') {
                    delete this.acp[prev.id];
                    fs.rmSync(this.acpFile(prev.id), { force: true });
                }
                for (const t of this.db.state.threads.filter(
                    t => t.island === prev.id && this.limits.waiting(t),
                )) {
                    t.autoResume = false;
                    delete t.resetOnce;
                    t.resumeHold = { turn: this.limits.last(t)!.turnId!, reason: 'blocked' };
                    this.db.save();
                    const item = this.monitor.box.items.find(
                        i => i.thread === t.id && i.turn === t.resumeHold?.turn && i.kind === 'limit',
                    );
                    if (item)
                        this.monitor.box.revise(item, msg('thread.islandEnvironmentChangedCheckItAndResume'));
                }
                this.limits.forget(prev.id);
            }
        }
        this.changed();
    }
    sendContinuation(t: Thread, prompt: string, o: Options, auto?: 'resume') {
        // Assignment continuations always pass through TaskEngine.launch.
        // A damaged link must not turn one into a free-standing chat.
        check(!this.assignmentThread(t), tr('relay.relayOnlyFromTheCurrentAssignment'));
        const task = t.role === 'coordinator' && t.task ? this.tasks.task(t.task) : undefined,
            prev = this.limits.last(t),
            co = task?.coordinator,
            planning = co && task?.phase === 'draft' && prev?.data.planning;
        // A paused planning turn or final summary has its own continuation contract.
        // Active coordination must rebuild the open set, never replay an old instruction.
        if (
            task?.phase === 'active' &&
            prev?.data.status === 'limit' &&
            (!task.reportTurn || prev.turnId !== task.reportTurn)
        )
            return this.tasks.recovery.continueCoordinator(task, t.id, o, auto);
        if (planning) co.planning = true;
        try {
            const turn = this.send(t.id, prompt, o, auto);
            if (task && task.reportTurn && task.reportTurn === prev?.turnId) {
                task.reportTurn = turn;
                this.db.save();
            }
            return turn;
        } catch (e) {
            if (planning) co.planning = false;
            throw e;
        }
    }
    continueBudget(id_: string, cap: number) {
        check(id(id_) && typeof cap === 'number' && validCap(cap));
        const item = this.monitor.box.items.find(
            i => i.id === id_ && i.kind === 'budget' && i.state === 'open',
        );
        check(item?.budget && item.thread);
        const t = this.thread(item.thread);
        check(!this.active.has(t.id) && !t.relayTo, tr('thread.turnStillRunningOrAlreadyRelayed'));
        const b = item.budget,
            task = t.task ? this.tasks.task(t.task) : undefined,
            a = task && t.assignment ? this.tasks.assignment(task, t.assignment) : undefined;
        if (a)
            check(
                current(a)?.thread === t.id &&
                    task!.assignments.filter(x => current(x)?.status === 'running').length <
                        task!.maxParallel,
            );
        if (b.scope !== 'turn') {
            const owner = b.scope === 'task' ? task : a;
            check(owner);
            check(
                this.db.settings.budgetAction === 'warn' ||
                    cap >= this.limits.totals(task!, b.scope === 'task' ? undefined : a),
                tr('thread.newLimitCannotBeBelowCurrentUsage'),
            );
            owner.budget = cap;
        }
        const o = b.scope === 'turn' ? { ...t.options, budget: cap } : t.options;
        const msg = tr('thread.resumeTheOriginalTaskWhereItStopped');
        if (a) this.tasks.launch(task!, a, 'continue', msg, o);
        else this.sendContinuation(t, msg, o);
        this.monitor.box.close(i => i === item, 'user');
        this.changed();
    }
    quota(id: string, action: import('../shared/quota').QuotaAction) {
        if (action === 'refresh') return this.limits.manualRefresh(id);
        this.limits.wakeup.configure(id, action);
        return Promise.resolve();
    }
    sendRelay(source: Thread, dest: Thread, prompt: string, o: Options) {
        this.permissions.revokeAcp(source);
        dest.relayFrom = { thread: source.id, turn: this.limits.last(source)?.turnId ?? '' };
        source.relayTo = dest.id;
        delete source.resetOnce;
        try {
            return this.deliveries.send({ kind: 'relay', thread: dest.id, source: source.id }, prompt, o);
        } catch (e) {
            delete source.relayTo;
            delete dest.relayFrom;
            this.db.save();
            // The failed receipt was published before these provisional links were rolled back.
            this.pushIndex();
            throw e;
        }
    }
    private relaySource(id: string) {
        const th = this.thread(id);
        if (th.task || this.assignmentThread(th)) {
            const { t, a } = assignmentIdentity(this, th);
            for (const r of a.attempts) {
                if (!r.thread && !r.turns.length) continue;
                const source = this.thread(r.thread);
                check(
                    source.assignment === a.id &&
                        source.task === t.id &&
                        source.project === t.project &&
                        !source.role &&
                        !source.delegatedFrom &&
                        !source.council &&
                        !source.externalOrigin,
                    tr('relay.relayOnlyFromTheCurrentAssignment'),
                );
            }
        }
        return th;
    }
    relayDraft(id: string) {
        const th = this.relaySource(id);
        const draft = relayDraft(this, id);
        if (th.task && th.assignment) {
            const task = this.tasks.task(th.task);
            const context = this.tasks.relayNotes(task, this.tasks.assignment(task, th.assignment));
            // A previous assistant reply may echo an older appendix. Never
            // present obsolete permissions or a prompt to browse the source chat.
            let body = draft.text.slice(0, draft.text.length - draft.appendix.length);
            const marker = '\n\n## ' + tr('relay.assignmentPaths') + '\n';
            const echo = body.lastIndexOf(marker);
            if (echo >= 0) {
                const end = body.indexOf('\n\n## ', echo + marker.length);
                body = body.slice(0, echo) + (end >= 0 ? body.slice(end) : '');
            }
            draft.text =
                body
                    .replaceAll(tr('relay.readSource'), '')
                    .split('\n')
                    .filter(line => !line.startsWith('[coopland:scope]'))
                    .join('\n') + draft.appendix;
            if (!draft.appendix) {
                draft.appendix = '\n\n' + assignmentContext(this.tasks.assignment(task, th.assignment));
                draft.text += draft.appendix;
            }
            // Preview in the read-only appendix. At delivery launch rebuilds it
            // from the current decisions, ahead of the editable conversation.
            if (context) {
                const section = reviewAppendix(context);
                draft.appendix += section;
                draft.text += section;
            }
        }
        return draft;
    }
    relay(id: string, island: string, msg: string, o: Options) {
        const th = this.relaySource(id);
        if (th.task && th.assignment && typeof msg === 'string') {
            const task = this.tasks.task(th.task);
            const a = this.tasks.assignment(task, th.assignment);
            msg = withoutReviewAppendix(msg, this.tasks.relayNotes(task, a));
            if (!assignmentHandoff(a, '')) msg = msg.replaceAll('\n\n' + assignmentContext(a), '');
        }
        return relay(this, id, island, msg, o);
    }
    resume(id: string, p: { auto?: boolean; now?: true; resetOnce?: { turn: string; at: number | null } }) {
        const t = this.thread(id);
        check(
            p &&
                typeof p === 'object' &&
                !Array.isArray(p) &&
                Object.keys(p).length === 1 &&
                this.limits.waiting(t),
        );
        if (Object.hasOwn(p, 'resetOnce')) {
            const request = p.resetOnce;
            check(
                request &&
                    typeof request === 'object' &&
                    !Array.isArray(request) &&
                    Object.keys(request).length === 2 &&
                    typeof request.turn === 'string' &&
                    (request.at === null || Number.isSafeInteger(request.at)),
            );
            this.limits.schedule(t, request.turn, request.at);
        } else if (Object.hasOwn(p, 'now')) {
            check(p.now === true);
            this.limits.resume(t);
        } else {
            check(typeof p.auto === 'boolean');
            check(
                (!isEndpoint(this.island(t.island)) && this.island(t.island).provider !== 'acp') || !p.auto,
                tr('thread.acpIslandsCanOnlyResumeManually'),
            );
            t.autoResume = p.auto;
            this.limits.saveSchedule(t);
        }
    }
    detect(i: Island) {
        validIsland(i, this.models[i.id]);
        return detect(canonicalIsland(this.db.root, i)).then(out => {
            // Only the saved command's version belongs to the island; an unsaved edit may point at another file.
            const saved = this.db.settings.islands.find(x => x.id === i.id),
                version = findVersion(out.slice(out.indexOf(' · ') + 3));
            if (
                version &&
                saved &&
                saved.provider === i.provider &&
                saved.exe === i.exe &&
                saved.preset === i.preset &&
                JSON.stringify(saved.args) === JSON.stringify(i.args) &&
                saved.home === i.home
            )
                this.storeVersion(i.id, version);
            return out;
        });
    }
    close() {
        // Persist coalesced terminal output before rejecting new provider events.
        for (const p of this.pool.values()) if (p instanceof Codex) p.flushOutputs();
        this.closing = true;
        this.external.close();
        this.summaries.close();
        for (const p of this.probes.values()) p.ctl.abort();
        this.collab.close();
        this.verifier.close();

        this.turns.releaseReservations();
        if (this.deliveries.rows.map(settle).some(Boolean)) this.db.save();
        for (const ctl of this.preparing.values()) ctl.abort();
        this.limits.close();
        for (const p of this.pool.values()) p.close();
        this.db.flushLogs();
    }
}
