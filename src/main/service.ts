import { probeModels, mergeAgy, type Models } from './model-probe';
import { Collaboration } from './collaboration';
import { effectiveEffort, isAgy, islandOptions } from '../shared/agents';
import { workCounts, type WorkItem } from '../shared/work';
import { isEndpoint } from '../shared/agents';
import { concat } from '../shared/i18n';
import { firstThreadTitle, pendingRemovals, removalPending } from '../shared/types';
import { tr, fields, msg, errorValue, MessageError } from '../shared/i18n';
import fs from 'node:fs';
import { Acp } from './providers/acp';
import type { AcpInfo, WorkerReport } from '../shared/types';
import { atomic } from './store';
import { lifePlacements } from './life';
import { Checkpoints } from './checkpoints';
import type { Event, Kind } from '../shared/types';
import { relay, relayDraft } from './relay';
import { Limits } from './limits';
import { commandTarget, current } from '../shared/tasks';
import { validCap } from '../shared/quota';
import { Monitor } from './monitor';
import type { InboxItem } from '../shared/types';
import path from 'node:path';
import type { Update, Snapshot, Thread, Island, Settings, Decision, Options } from '../shared/types';
import { Activity } from '../shared/activity';
import { ledger } from '../shared/ledger';
import { slashAction, type SlashCommand } from '../shared/slash';
import {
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
import { Codex } from './providers/codex';
import { Claude } from './providers/claude';
import { Normalizer, category } from './providers/normalize';
import { commandList, type Run, type ProviderAdapter, type Hooks } from './providers/types';
import { detect, fake } from './providers/wire';
import { TaskEngine } from './task-engine';
import { Deliveries, settle } from './receipts';
import { Verifier } from './verify';
import { Worktrees, place } from './worktree';
import { changesNodeModules, classify } from '../shared/approval-class';
import { findVersion, parseVersion, type SeenVersion } from '../shared/cli-versions';
import { extraLimit } from '../shared/extra';
import type { Receipt } from '../shared/flow';
// A missing cap inherits the island setting; an explicit null means no cap.
function turnOptions(i: Island, o: Options, models: Models = []): Options {
    const model = o.model || i.model;
    const effort = effectiveEffort(i, models, model, o.effort);
    return {
        ...o,
        model,
        effort,
        budget: o.budget === undefined ? (i.turnBudget?.[effort] ?? null) : o.budget,
    };
}
export class Service {
    collab = new Collaboration(this);
    private retiring = new Map<string, Set<Promise<void>>>();
    deliveries = new Deliveries(this);
    revealed: string[] = [];
    verifier = new Verifier(this);
    worktrees = new Worktrees(this);
    limits: Limits;
    monitor: Monitor;
    tasks: TaskEngine;
    checkpoints = new Checkpoints(this);
    readonly preparing = new Map<string, AbortController>();
    record(t: string, u: string | undefined, k: Kind, d: Event['data']) {
        if (!this.closing) this.notify({ event: this.db.add(t, u, k, d) });
    }
    modelStatus: NonNullable<Snapshot['modelStatus']> = {};
    private probes = new Map<string, { ctl: AbortController; done: Promise<void> }>();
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
    private storeModels(id: string, list: Models, modes?: string[]) {
        if (this.closing || !list.length) return;
        this.models[id] = list;
        const at = Date.now();
        this.modelStatus[id] = { at };
        if (modes) this.codexModes[id] = modes;
        else delete this.codexModes[id];
        const file = this.modelFile(id);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        atomic(file, { at, list, ...(modes ? { modes } : {}) });
        this.pushIndex();
    }
    refreshModels(id: string, force: boolean): Promise<void> {
        check(typeof force === 'boolean');
        const i = this.island(id),
            state = this.modelStatus[id],
            pending = this.probes.get(id);
        if (pending) return pending.done;
        if (
            this.closing ||
            (i.provider === 'acp' && !isAgy(i)) ||
            (!force && state?.at && Date.now() - state.at < 43200000)
        )
            return Promise.resolve();
        const ctl = new AbortController(),
            timer = setTimeout(() => ctl.abort(), 30000);
        this.modelStatus[id] = { ...state, loading: true, failed: false };
        this.pushIndex();
        const done = (async () => {
            try {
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
                const { rows, modes } = await probeModels(i, this.db.root, ctl.signal, live?.wire);
                if (!rows.length) throw Error('Empty model list');
                if (this.probes.get(id)?.ctl === ctl && !ctl.signal.aborted)
                    this.storeModels(id, isAgy(i) ? mergeAgy(rows, this.acp[id]?.models ?? []) : rows, modes);
            } catch {
                if (!this.closing && this.probes.get(id)?.ctl === ctl) {
                    this.modelStatus[id] = { at: this.modelStatus[id]?.at, failed: true };
                    this.pushIndex();
                }
            } finally {
                clearTimeout(timer);
                if (this.probes.get(id)?.ctl === ctl) this.probes.delete(id);
            }
        })();
        this.probes.set(id, { ctl, done });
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
    // A warm Claude can start its own turn while the next user send is still taking its before-checkpoint.
    // Reserve the send, but do not journal its start or write stdin until Claude yields the session.
    private reservedClaude = new Map<string, { run: Run; wait?: Promise<void>; release?: () => void }>();
    private beginAuto(previous: Run) {
        const key = previous.thread.id,
            slot = this.reservedClaude.get(key);
        if (slot && this.active.get(key) === slot.run) {
            this.active.delete(key);
            slot.wait = new Promise<void>(resolve => (slot.release = resolve));
        }
        try {
            this.send(key, '', previous.options, 'background', undefined, previous);
            return this.active.get(key)!;
        } catch (e) {
            if (slot) {
                this.active.set(key, slot.run);
                slot.release?.();
                slot.wait = undefined;
            }
            throw e;
        }
    }
    private afterAuto = new Map<string, () => void>();
    work(key?: string) {
        return key ? (this.db.work[key] ?? []) : Object.values(this.db.work).flat();
    }
    private busyWork(key: string) {
        return workCounts(this.work(key).filter(w => !w.worker)).n > 0;
    }
    private workIssue(t: Thread, w: Pick<WorkItem, 'id' | 'turnId' | 'title'>, declined = false) {
        this.monitor.add({
            kind: 'failed',
            thread: t.id,
            turn: w.turnId,
            key: `work:${t.id}:${w.turnId}:${w.id}:${declined ? 'approval' : 'end'}`,
            ...this.monitor.titleFields(t),
            ...fields('detail', msg(declined ? 'work.declined' : 'work.problem', { title: w.title })),
        });
        this.pushIndex();
    }
    async interactive(key: string, prompt: string, o: Options) {
        const provider = this.pool.get(key);
        if (provider instanceof Claude && provider.followup) await provider.followup;
        if (this.active.get(key)?.backgroundAuto) {
            check(!this.afterAuto.has(key) && !this.reservedClaude.has(key), tr('work.queued'));
            await new Promise<void>(resolve => this.afterAuto.set(key, resolve));
        }
        this.send(key, prompt, o, 'composer');
    }
    async steer(key: string, turn: string, value: string) {
        const thread = this.thread(key);
        check(id(turn) && text(value, 200000) && value.trim());
        const action = slashAction(
            this.island(thread.island).provider,
            value,
            this.codexModes[thread.island],
        );
        check(
            action.kind === 'message' || action.kind === 'passthrough',
            action.kind === 'error' ? action.message : tr('thread.turnHasNotEnded'),
        );
        const r = this.active.get(key),
            a = this.pool.get(this.key(thread));
        check(
            r?.localTurn === turn ||
                this.db.logs[key]?.some(e => e.turnId === turn && e.kind === 'turn.started'),
            tr('thread.noActiveTurn'),
        );
        const data = { id: uuid(), text: value };
        this.record(key, turn, 'steer', { ...data, state: 'sent' });
        try {
            check(r?.localTurn === turn && a?.steer, tr('thread.noActiveTurn'));
            await a.steer(r, value);
            this.record(key, turn, 'steer', { ...data, state: 'accepted' });
            if (!r.n.ended) r.n.steer(value);
        } catch (err) {
            this.record(key, turn, 'steer', { ...data, state: 'failed', error: String(err) });
            throw err;
        }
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
    // The two grants differ in lifetime, never in which commands still need a decision.
    autoAllow(t: Thread, c: { command: string; cwd?: string }) {
        if (!commandTarget(this.db.state, t)?.on) return false;
        const root = place(this, t).cwd;
        // The project's extra folders count as inside the project, like its own folder.
        return !!root && classify(c.command, c.cwd || root, [root, ...this.extraDirs(t)]) === 'other';
    }
    // The project's extra folders that exist now; a folder that went missing is skipped, not an error.
    extraDirs(t: Pick<Thread, 'project'>) {
        const p = this.db.state.projects.find(x => x.id === t.project);
        return (p?.extra ?? []).filter(d => {
            try {
                return fs.statSync(d).isDirectory();
            } catch {
                return false;
            }
        });
    }
    // Settings › Projects only (IPC projectExtra); no agent tool reaches this.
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
    // A worktree links the project's node_modules instead of copying it: installing there changes the project's own.
    sharedModules(t: Thread, c: { command: string; cwd?: string }) {
        return !!place(this, t).worktree?.w.linked?.includes('node_modules') && changesNodeModules(c.command);
    }
    /** Resolve the live request first. An expired approval must not leave a grant behind. */
    allowCommands(thread: string, request: string) {
        const t = this.thread(thread),
            target = commandTarget(this.db.state, t);
        check(target, tr('allow.notAssignment'));
        if (target.kind === 'worker')
            check(
                text(request, 256) && this.requestRun(thread, request)?.approvals.get(request)?.command,
                tr('thread.approvalExpired'),
            );
        this.decide(thread, request, 'allow');
        if (target.kind === 'assignment') target.a.allowCommands = target.attempt.id;
        else t.allowCommands = true;
        this.db.save();
        this.changed();
    }
    stopWorkerCommands(thread: string) {
        const t = this.thread(thread);
        check(t.delegatedFrom);
        delete t.allowCommands;
        this.db.save();
        this.changed();
    }
    stopAllowing(task: string, assignment: string) {
        const a = this.tasks.assignment(this.tasks.task(task), assignment);
        delete a.allowCommands;
        this.db.save();
        this.changed();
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
    ) {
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
                    this.models[island.id] = c.models;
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
                    this.models[i.id] = list;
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
        db.restoreEfforts(this.models);
        this.limits = new Limits(this);
        this.tasks = new TaskEngine(this);
        const ms = Number(process.env.COOPLAND_MINUTE_MS);
        this.monitor = new Monitor(
            this,
            fake() && Number.isSafeInteger(ms) && ms >= 4 ? ms : 60000,
            focused,
            onNew,
        );
        this.monitor.tasks();
        this.deliveries.syncInbox();
        this.hooks = {
            commands: (id, list) => this.storeCommands(id, list),
            auto: prev => this.beginAuto(prev),
            workIssue: (r, id) => this.workIssue(r.thread, { id, turnId: r.localTurn!, title: id }, true),
            serverChanged: () => {
                if (!this.closing) this.pushIndex();
            },
            refresh: id => this.limits.refresh(id, true),
            quota: this.limits.update,
            raw: db.raw.bind(db),
            save: () => {
                db.save();
                this.changed();
            },
            models: (island, list, modes) => {
                this.storeModels(island, list, modes);
            },
            version: (island, version) => this.storeVersion(island, version),
        };
        for (const t of db.state.threads)
            for (const w of this.work(t.id))
                if (w.status === 'lost' || w.status === 'failed') this.workIssue(t, w);
        this.collab.recover();
        this.tasks.recoverVerify();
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
    private acpAdapter(id: string) {
        return new Acp(
            this.hooks,
            info => {
                if (this.closing) return;
                const previous = this.acp[id];
                this.acp[id] = info;
                if (info.version) this.storeVersion(id, info.version);
                const file = this.acpFile(id);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                atomic(file, info);
                if (info.models.length && previous?.models !== info.models)
                    this.hooks.models(
                        id,
                        isAgy(this.island(id)) ? mergeAgy(this.models[id] ?? [], info.models) : info.models,
                    );
            },
            this.acp[id] || { defaults: {}, modes: [], models: [] },
        );
    }
    index() {
        return {
            placements: lifePlacements(this.db.root),
            cliVersions: this.cliVersions,
            codexModes: this.codexModes,
            slashCommands: this.slashCommands,
            verifying: [...this.verifier.live.keys()],
            modelStatus: this.modelStatus,
            islandFirstSeen: this.islandFirstSeen,
            acp: this.acp,
            checkpointQueue: this.checkpoints.pending(),
            checkpointRevision: this.checkpoints.revision,
            quota: this.limits.values,
            quotaHolds: this.db.settings.islands.filter(i => this.limits.held(i.id)).map(i => i.id),
            activeServers: [...this.pool]
                .filter(([, a]) => (a instanceof Codex || a instanceof Acp) && a.wire && !a.wire.dead)
                .map(([id]) => id),
            inbox: this.monitor.box.items,
            waits: this.monitor.waits,
            minuteMs: this.monitor.minute,
            state: this.db.state,
            settings: this.db.settings,
            models: this.models,
        };
    }
    changed() {
        this.monitor.tasks();
        this.pushIndex();
    }
    pushClock(clock: number) {
        this.notify({ clock });
    }
    private sentUsage?: Store['removedUsage'];
    pushIndex() {
        const index = this.index(),
            usage = this.db.removedUsage;
        this.notify({ index: this.sentUsage === usage ? index : { ...index, removedUsage: usage } });
        this.sentUsage = usage;
    }
    snapshot() {
        return {
            ...this.index(),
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
    private createThread(
        project: string,
        island: string,
        options?: Options,
        worker?: Pick<Thread, 'title' | 'delegatedFrom' | 'workerAccess'>,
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
    private mutableThread(key: string, retry = false) {
        check(id(key), 'INVALID_THREAD_ID');
        const t = this.db.state.threads.find(x => x.id === key);
        check(t, 'THREAD_NOT_FOUND');
        check(retry || !removalPending(this.db.state, key), 'THREAD_REMOVAL_PENDING');
        check(!t.task, 'TASK_THREAD: ' + tr('polish.task'));
        const working = workCounts(this.work(key)).n;
        check(!working, 'THREAD_BUSY: ' + tr('polish.work', { n: working }));
        check(
            !this.active.has(key) &&
                !this.preparing.has(key) &&
                !this.checkpoints.pending().includes(place(this, t).key) &&
                !this.checkpoints.exclusive.has(place(this, t).key),
            'THREAD_BUSY: ' + tr('polish.busy'),
        );
        check(
            !this.deliveries.rows.some(
                r =>
                    (r.thread === key || r.source === key) &&
                    !['accepted', 'dismissed', 'resent'].includes(r.state),
            ),
            'DELIVERY_PENDING: ' + tr('polish.pending'),
        );
        return t;
    }
    archive(key: string, archived: boolean) {
        check(typeof archived === 'boolean', 'INVALID_ARCHIVE_FLAG');
        const t = this.mutableThread(key);
        if (archived) {
            t.archivedAt ??= Date.now();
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
        const turns = (this.db.logs[key] ?? []).map(e => e.turnId);
        this.collab.forget(key);
        delete t.allowCommands;
        this.db.purgeThread(t);
        this.idleClaude.delete(key);
        const shared = this.pool.get(t.island);
        if (shared instanceof Codex || shared instanceof Acp) shared.forget(key);
        if (this.key(t) === key) {
            this.pool.get(key)?.close();
            this.pool.delete(key);
        }
        const receiptIds = new Set(this.deliveries.rows.filter(relates).map(r => r.id));
        this.checkpoints.forget(key);
        this.monitor.forget(key, receiptIds);
        this.limits.forgetTurns(turns);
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
        return this.island(t.island).provider !== 'claude' ? t.island : t.id;
    }
    send(
        key: string,
        prompt: string,
        o: Options,
        origin?: 'resume' | 'relay' | 'background' | 'worker' | 'composer',
        receipt?: Receipt,
        previous?: Run,
    ) {
        const t = this.thread(key),
            i = this.island(t.island);
        // A provider-initiated follow-up is already running with the previous validated options.
        // New requests, including retries, must use the current model catalog.
        if (origin !== 'background' || o !== previous?.options)
            validOptions(o, i.provider, i.preset, this.models[i.id], i.model);
        const auto = origin === 'composer' ? undefined : origin;
        let compact = false,
            passthrough = false;
        if (origin === 'composer') {
            check(text(prompt, 200000), tr('thread.messageIsEmptyOrTooLong'));
            const action = slashAction(i.provider, prompt, this.codexModes[i.id]);
            if (action.kind === 'error') throw Error(action.message);
            check(action.kind !== 'options' && action.kind !== 'clear');
            compact = action.kind === 'compact';
            passthrough = action.kind === 'passthrough';
            if (compact) prompt = '/compact';
            if (action.kind === 'plan') {
                o = { ...o, mode: 'plan' };
                prompt = action.text;
            }
        }
        check(
            !this.checkpoints.exclusive.has(place(this, t).key),
            tr('thread.aRestoreOrCleanupIsInProgress'),
        );
        check(!this.active.has(key), tr('thread.turnHasNotEnded'));
        if (auto !== 'background' && t.task && t.assignment) {
            const task = this.tasks.task(t.task),
                r = this.tasks.assignment(task, t.assignment).attempts.at(-1);
            if (r?.thread === key && r.status !== 'running')
                check(
                    task.assignments.filter(a => a.attempts.at(-1)?.status === 'running').length <
                        task.maxParallel,
                    tr('relay.parallelTurnLimitReached'),
                );
        }
        const reports: WorkerReport[] = [];
        // Reports must wait for an actual prompt, not become CLI command arguments or vanish on compact.
        if (auto !== 'background' && !receipt && !compact && !passthrough) {
            for (const report of t.workerReports ?? []) {
                if (typeof report !== 'string' && report.receipt) continue;
                const note = typeof report === 'string' ? report : report.text;
                const combined = prompt ? prompt + '\n\n' + note : note;
                if (combined.length > 200000) break;
                reports.push(report);
                prompt = combined;
            }
        }
        if (t.workerAccess && t.workerAccess !== 'full')
            check(
                o.permission !== 'full' &&
                    (t.workerAccess !== 'read' || o.permission === 'read') &&
                    (!o.mode || o.mode === 'default' || o.mode === 'plan'),
            );
        check(
            auto === 'background' || (text(prompt, 200000) && prompt.trim()),
            tr('thread.messageIsEmptyOrTooLong'),
        );
        let request = prompt;
        if (auto !== 'background' && t.task) {
            const task = this.tasks.task(t.task);
            if (
                origin === 'composer' &&
                task.phase === 'draft' &&
                t.role === 'coordinator' &&
                !compact &&
                !passthrough
            ) {
                request = tr('task.discussionPrompt', { task: task.title, goal: task.goal, message: prompt });
                check(text(request, 200000), tr('thread.messageIsEmptyOrTooLong'));
            }
            this.limits.preflight(
                task,
                task.assignments.find(a => a.id === t.assignment),
            );
        }
        if (auto !== 'background') o = turnOptions(i, o, this.models[i.id]);
        const turn = receipt?.turn ?? uuid(),
            act = new Activity(),
            carried = this.deliveries.carry(t, turn, reports);
        let last = '';
        const cwd = place(this, t).cwd;
        check(fs.existsSync(cwd), tr('worktree.folderMissing', { path: cwd }));
        const overlap = path.relative(cwd, this.db.root),
            dataInside =
                !path.isAbsolute(overlap) && overlap !== '..' && !overlap.startsWith('..' + path.sep);
        const skip = !this.db.settings.checkpoints.enabled
            ? { skipped: 'disabled', ...fields('detail', msg('thread.checkpointsDisabled')) }
            : dataInside
              ? { skipped: 'error', ...fields('detail', msg('thread.cooplandSFolderCannotBeInsideThe')) }
              : null;
        const capture = (phase: 'before' | 'after', signal?: AbortSignal) =>
            this.checkpoints
                .capture(t, turn, phase, signal)
                .then(p => this.record(key, turn, 'checkpoint', p));
        const n = new Normalizer(
            (kind, data) => {
                if (this.closing) return;
                if (kind === 'turn.started') {
                    delete t.resumeHold;
                    Object.assign(data, {
                        effort: o.effort,
                        kind:
                            auto === 'background'
                                ? 'auto'
                                : (t.role ?? (t.assignment ? 'assignment' : 'chat')),
                        ...(auto === 'background' ? { trigger: 'background' } : {}),
                        task: t.task,
                    });
                    this.monitor.box.close(
                        i => i.thread === key && i.kind === 'limit',
                        auto === 'resume' ? 'auto' : 'user',
                    );
                }
                if (kind === 'message.done' && data.role === 'user' && auto) data.auto = auto;
                if (kind === 'turn.ended' && data.status === 'interrupted' && r.budget) {
                    data.reason = 'budget';
                    data.budget = r.budget;
                }
                if (kind === 'turn.ended' && data.status === 'limit') {
                    if (isEndpoint(i) || i.provider === 'acp') {
                        t.resumeHold = { turn, reason: 'unknown' };
                        this.db.save();
                    }
                    if (!isAgy(i)) this.hooks.quota?.(i.id, 'turn-limit', { provider: i.provider });
                }
                if (
                    kind === 'turn.ended' &&
                    t.role === 'coordinator' &&
                    t.task &&
                    this.tasks.task(t.task).coordinator?.planning
                )
                    data.planning = true;
                const write = (k: typeof kind, d: typeof data) =>
                    this.notify({ event: this.db.add(key, turn, k, d) });
                if (kind !== 'activity') write(kind, data);
                if (kind === 'work.updated') {
                    if (data.status === 'running') this.idleClaude.delete(key);
                    else if (i.provider === 'claude') queueMicrotask(() => this.settleClaude(t));
                    if (data.status === 'lost' || data.status === 'failed')
                        this.workIssue(t, data as WorkItem);
                    return;
                }
                if (kind === 'steer' || data.parent) return;
                if (kind === 'usage') this.limits.usage(t, turn, data);
                if (n.ended && (kind.startsWith('input.') || kind.startsWith('approval.'))) {
                    if (this.monitor.event(t, turn, kind, data)) this.pushIndex();
                    return;
                }
                if (n.ended && kind !== 'turn.ended') return;
                const label = act.apply(kind, data);
                const signature = JSON.stringify(label);
                if (signature !== last) {
                    last = signature;
                    write('activity', fields('label', label));
                }
                if (kind === 'turn.ended') {
                    if (receipt && settle(receipt)) {
                        this.db.save();
                        this.deliveries.syncInbox();
                    }
                    if (carried.map(settle).some(Boolean)) {
                        this.db.save();
                        this.deliveries.syncInbox();
                    }
                    this.active.delete(key);
                    const slot = this.reservedClaude.get(key);
                    if (r.backgroundAuto && slot?.wait) {
                        this.active.set(key, slot.run);
                        slot.release?.();
                        slot.wait = undefined;
                    }
                    const next = this.afterAuto.get(key);
                    this.afterAuto.delete(key);
                    next?.();
                    if (i.provider === 'claude') queueMicrotask(() => this.settleClaude(t));
                    if (isAgy(i)) this.limits.afterTurn(i.id);
                    if (skip) this.record(key, turn, 'checkpoint', { phase: 'after', ms: 0, ...skip });
                    else
                        r.afterPoint = this.checkpoints.capture(t, turn, 'after').then(data => {
                            const at = Date.now();
                            this.record(key, turn, 'checkpoint', data);
                            return { data, at };
                        });
                }
                const updated = this.monitor.event(t, turn, kind, data);
                this.tasks.event(t, turn, kind, data);
                if (kind === 'turn.ended') this.collab.ended(t, r.afterPoint);
                else if (
                    kind === 'usage' ||
                    kind === 'approval.requested' ||
                    kind === 'approval.resolved' ||
                    kind === 'activity'
                )
                    this.collab.activity(t);
                if (updated || kind === 'turn.started' || kind === 'turn.ended') this.pushIndex();
            },
            i.id,
            t.baseline,
            0,
            cwd,
        );
        if (i.provider !== 'acp') n.previousContext(ledger(this.db.logs[key]).context);
        const r: Run = {
            compact,
            autoAllow: c => this.autoAllow(t, c),
            sharedModules: c => this.sharedModules(t, c),
            backgroundAuto: auto === 'background',
            thread: t,
            cwd,
            extraDirs: this.extraDirs(t),
            text: request,
            localTurn: turn,
            handoff: () => {
                if (receipt?.state === 'queued') this.deliveries.change(receipt, 'sending');
                for (const x of carried) if (x.state === 'queued') this.deliveries.change(x, 'sending');
            },
            accepted: () => {
                if (receipt?.state === 'sending') this.deliveries.change(receipt, 'accepted');
                this.deliveries.delivered(t, carried);
            },
            options: o,
            island: i,
            n,
            cancel: false,
            approvals: new Map(),
            inputs: new Map(),
        };
        delete t.archivedAt;
        t.options = o;
        if (!t.title && t.role !== 'coordinator') t.title = firstThreadTitle(prompt);
        this.db.save();
        this.changed();
        this.idleClaude.delete(key);
        this.active.set(key, r);
        if (auto === 'background') {
            n.emit('turn.started', {});
            if (!skip && previous?.afterPoint)
                void previous.afterPoint.then(({ data, at }) => {
                    if (data.commit)
                        this.record(key, turn, 'checkpoint', {
                            ...data,
                            phase: 'before',
                            sourceAt: at,
                            ms: 0,
                        });
                });
            return turn;
        }
        const warm = this.pool.get(key),
            handoff = warm instanceof Claude ? warm.followup : undefined;
        const reserve = !!handoff || (!skip && warm instanceof Claude && this.busyWork(key));
        if (reserve) this.reservedClaude.set(key, { run: r });
        else n.start(prompt);
        const resumed = !!t.remote;
        const admit = async () => {
            const slot = this.reservedClaude.get(key)!;
            if (handoff) await handoff;
            while (slot.wait) await slot.wait;
            this.reservedClaude.delete(key);
            if (this.closing) return;
            t.options = o;
            this.db.save();
            n.start(prompt);
        };
        const dispatch = async () => {
            if (!skip) {
                const ctl = new AbortController();
                this.preparing.set(key, ctl);
                if (!reserve) n.emit('activity', fields('label', msg('activity.checkpoint')));
                let failure: unknown;
                try {
                    await capture('before', ctl.signal);
                } catch (e) {
                    failure = e;
                } finally {
                    this.preparing.delete(key);
                }
                if (reserve) await admit();
                if (failure) throw failure;
                if (this.closing || n.ended) return;
                if (ctl.signal.aborted) {
                    n.end('interrupted');
                    return;
                }
                n.emit('activity', fields('label', msg('provider.waitingForResponse')));
            } else {
                if (reserve) await admit();
                this.record(key, turn, 'checkpoint', { phase: 'before', ms: 0, ...skip });
            }
            if (!n.ended && !this.closing) {
                const exits = i.provider === 'claude' ? this.retiring.get(i.id) : undefined;
                if (exits?.size) {
                    n.emit('activity', fields('label', msg('provider.connecting')));
                    await Promise.all(exits);
                }
                r.getMcp = () =>
                    this.closing || n.ended || r.cancel ? undefined : this.collab.endpoint(t.id);
                if (this.closing || n.ended || r.cancel) return;
                r.dispatching = true;
                const key = this.key(t);
                let adapter = this.pool.get(key);
                if (!adapter || (adapter instanceof Acp && !adapter.alive())) {
                    adapter =
                        i.provider === 'codex'
                            ? new Codex(this.hooks)
                            : i.provider === 'acp'
                              ? this.acpAdapter(i.id)
                              : new Claude(this.hooks, () => this.forgetClaude(t, adapter!));
                    this.pool.set(key, adapter);
                }
                r.handoff?.();
                if (fake() && receipt && prompt.includes('[[fake:hold-ack]]')) {
                    r.fixtureHold = true;
                    return;
                }
                await adapter.send(r);
            }
        };
        void dispatch().catch(e => {
            if (i.provider === 'claude' && !this.busyWork(t.id) && this.active.get(t.id) === r)
                this.pool.get(t.id)?.close();
            if (!n.ended) {
                if (resumed)
                    n.emit('error', {
                        category: 'protocol',
                        ...fields(
                            'message',
                            concat(msg('provider.cannotStartATurnInTheOriginal'), e.message),
                        ),
                        willRetry: false,
                        resume: true,
                    });
                n.end('failed', errorValue(e), category(e.message));
            }
        });
        return turn;
    }
    // A stuck or loop card stops only the turn it is about: pressed just after that turn ended, it must not stop the
    // next one, such as the turn a worker's report starts in its parent.
    async stopTurn(key: string, turn: string) {
        check(this.active.get(key)?.localTurn === turn, tr('thread.noActiveTurn'));
        return this.stop(key);
    }
    async stop(key: string) {
        const t = this.thread(key),
            r = this.active.get(key);
        check(r, tr('thread.noActiveTurn'));
        this.collab.expire(key);
        if (r.fixtureHold) {
            r.n.end('interrupted');
            return;
        }
        const preparing = this.preparing.get(key);
        if (preparing && !r.backgroundAuto) {
            preparing.abort();
            return;
        }
        if (!r.dispatching && !r.backgroundAuto) {
            r.cancel = true;
            r.n.end('interrupted');
            return;
        }
        await this.pool.get(this.key(t))!.stop(r);
    }
    retainsRequest(key: string, turn: string, id?: string) {
        const p = this.pool.get(key);
        return !!id && p instanceof Claude && p.retainsRequest(turn, id);
    }
    private requestRun(key: string, id: string) {
        const p = this.pool.get(key);
        return (p instanceof Claude ? p.requestOwner(id) : undefined) ?? this.active.get(key);
    }
    decide(key: string, request: string, d: Decision) {
        this.thread(key);
        check(text(request, 256) && ['allow', 'session', 'deny'].includes(d));
        const answer = this.requestRun(key, request)?.approvals.get(request);
        if (!answer) this.expireRequest(key, request, 'approval');
        check(answer, tr('thread.approvalExpired'));
        answer(d);
    }
    private expireRequest(thread: string, request: string, kind: 'approval' | 'question') {
        const changed = this.monitor.box.close(
            i => i.thread === thread && i.request === request && i.kind === kind,
            'auto',
            msg('thread.theTurnEndedThisRequestExpired'),
        );
        if (changed) this.pushIndex();
    }
    answer(key: string, request: string, answers: Record<string, string> | null) {
        this.thread(key);
        check(text(request, 256));
        const input = this.requestRun(key, request)?.inputs.get(request);
        if (!input) this.expireRequest(key, request, 'question');
        check(input, tr('thread.questionExpired'));
        if (answers !== null) {
            check(
                typeof answers === 'object' &&
                    !Array.isArray(answers) &&
                    Object.keys(answers).length === input.questions.length &&
                    input.questions.every(
                        q =>
                            Object.hasOwn(answers, q.question) &&
                            text(answers[q.question], 2000) &&
                            answers[q.question].trim(),
                    ),
                tr('thread.answerEveryQuestionIn2000Characters'),
            );
        }
        input.answer(answers);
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
                    defaultMode: undefined,
                    purpose: undefined,
                    quietMinutes: undefined,
                    turnBudget: undefined,
                    character: undefined,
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
                            t.assignments.some(a => a.island === prev.id),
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
        this.db.configure(s, this.models);
        if (s.collab?.enabled === false && previous.collab?.enabled !== false)
            for (const t of this.db.state.threads) this.collab.forget(t.id);
        this.rememberIslands();
        for (const prev of previous.islands) {
            const next = s.islands.find(i => i.id === prev.id);
            if (!sameCatalog(prev, next)) {
                this.probes.get(prev.id)?.ctl.abort();
                this.probes.delete(prev.id);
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
        const task = t.role === 'coordinator' && t.task ? this.tasks.task(t.task) : undefined,
            prev = this.limits.last(t),
            co = task?.coordinator,
            planning = co && task?.phase === 'draft' && prev?.data.planning;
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
    quota(id: string, action: string) {
        check(action === 'refresh');
        return this.limits.refresh(id, false, true).then(() => {});
    }
    sendRelay(source: Thread, dest: Thread, prompt: string, o: Options) {
        dest.relayFrom = { thread: source.id, turn: this.limits.last(source)?.turnId ?? '' };
        source.relayTo = dest.id;
        try {
            return this.deliveries.send({ kind: 'relay', thread: dest.id, source: source.id }, prompt, o);
        } catch (e) {
            delete source.relayTo;
            delete dest.relayFrom;
            this.db.save();
            throw e;
        }
    }
    relayDraft(id: string) {
        return relayDraft(this, id);
    }
    relay(id: string, island: string, msg: string, o: Options) {
        return relay(this, id, island, msg, o);
    }
    resume(id: string, p: { auto?: boolean; now?: true }) {
        const t = this.thread(id);
        check(
            p &&
                typeof p === 'object' &&
                !Array.isArray(p) &&
                Object.keys(p).length === 1 &&
                this.limits.waiting(t),
        );
        if (Object.hasOwn(p, 'now')) {
            check(p.now === true);
            this.limits.resume(t);
        } else {
            check(typeof p.auto === 'boolean');
            check(
                (!isEndpoint(this.island(t.island)) && this.island(t.island).provider !== 'acp') || !p.auto,
                tr('thread.acpIslandsCanOnlyResumeManually'),
            );
            t.autoResume = p.auto;
            const item = this.monitor.box.items.find(
                i => i.thread === id && i.kind === 'limit' && i.state === 'open',
            );
            if (item && !t.resumeHold) {
                Object.assign(item, fields('detail', this.limits.detail(t)));
                this.monitor.box.save();
            }
            this.db.save();
            this.pushIndex();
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
        for (const p of this.probes.values()) p.ctl.abort();
        this.collab.close();
        this.verifier.close();
        for (const slot of this.reservedClaude.values()) {
            slot.release?.();
            slot.wait = undefined;
        }
        if (this.deliveries.rows.map(settle).some(Boolean)) this.db.save();
        for (const ctl of this.preparing.values()) ctl.abort();
        this.limits.close();
        for (const p of this.pool.values()) p.close();
    }
}
