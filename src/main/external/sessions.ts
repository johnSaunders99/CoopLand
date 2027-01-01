import { MessageError, msg, tr } from '../../shared/i18n';
import {
    removalPending,
    type ExternalApi,
    type ExternalChoice,
    type ExternalOrigin,
    type ExternalPage,
    type ExternalRow,
    type Island,
    type Thread,
} from '../../shared/types';
import { isEndpoint } from '../../shared/agents';
import { threadMutationLock } from '../../shared/thread-lock';
import { fingerprint } from '../receipts';
import { loginSource } from '../task-recovery';
import { id, text, uuid } from '../store';
import type { Service } from '../service';
import type { Run } from '../providers/types';
import {
    checkIdle,
    nativeLink,
    projectRoot,
    requireSession,
    sameFolder,
    sessionError,
    unavailable,
    validRemote,
} from './guards';
import { PickerConnection, type Candidate, type Opened } from './protocol';

interface Scope {
    project: string;
    island: Island;
    cwd: string;
    identity: string;
    binding: string;
}
interface Picker extends Scope {
    ticket: string;
    actions: ExternalPage['actions'];
    version?: string;
    rows: Map<string, Candidate>;
    viewed: Map<string, ExternalOrigin['historyMode']>;
    seen: Set<string>;
    next?: string;
    pending?: AbortController;
}
function identity(i: Island) {
    // Aliases of one native home must not resume the same ID twice. An ACP profile
    // also depends on its launch arguments; never return those arguments as metadata.
    return fingerprint(
        loginSource(i),
        JSON.stringify([
            i.provider,
            i.preset || i.provider,
            ...(i.provider === 'acp' ? [i.exe, i.args] : []),
        ]),
    );
}
// One main window, one current picker. Only this class owns cursors, observed rows
// and the transition from a transient selection to a persisted local thread.
export class ExternalSessions implements ExternalApi {
    readonly enabled = process.env.COOPLAND_EXTERNAL_SESSIONS === '1';
    private picker?: Picker;
    private attaching = new Set<string>();
    private drafts = new Map<string, (accepted: boolean) => void>();
    constructor(private s: Service) {}

    private scope(project: string, island: string): Scope {
        requireSession(this.enabled && !this.s.closing, 'external.disabled');
        requireSession(id(project) && id(island), 'external.mismatch');
        const p = this.s.db.state.projects.find(p => p.id === project);
        const i = this.s.db.settings.islands.find(i => i.id === island);
        requireSession(p && i, 'external.mismatch');
        const cwd = projectRoot(p.path),
            key = identity(i);
        return {
            project,
            island: i,
            cwd,
            identity: key,
            binding: fingerprint(key, JSON.stringify([project, cwd, island, i.exe, i.args, i.proxyMode])),
        };
    }
    private current(ticket: string) {
        const q = this.picker;
        requireSession(id(ticket) && q?.ticket === ticket, 'external.cancelled');
        requireSession(this.scope(q.project, q.island.id).binding === q.binding, 'external.mismatch');
        return q;
    }
    private same(q: Picker) {
        requireSession(this.current(q.ticket) === q && !q.pending?.signal.aborted, 'external.cancelled');
    }
    private async request<T>(q: Picker, run: (p: PickerConnection) => Promise<T>) {
        requireSession(!q.pending, 'external.busy');
        const ctl = (q.pending = new AbortController());
        const p = new PickerConnection(q.island, q.cwd, ctl.signal);
        const timeout = setTimeout(() => ctl.abort(), 60000);
        try {
            const aborted = new Promise<never>((_, reject) =>
                ctl.signal.addEventListener(
                    'abort',
                    () =>
                        reject(
                            new MessageError(
                                msg(this.picker === q ? 'external.timedOut' : 'external.cancelled'),
                            ),
                        ),
                    { once: true },
                ),
            );
            return await Promise.race([
                aborted,
                (async () => {
                    await p.connect();
                    this.same(q);
                    const result = await run(p);
                    this.same(q);
                    return result;
                })(),
            ]);
        } catch (e) {
            if (ctl.signal.aborted) {
                const timedOut = this.picker === q;
                if (timedOut) this.picker = undefined;
                throw new MessageError(msg(timedOut ? 'external.timedOut' : 'external.cancelled'));
            }
            throw sessionError(e);
        } finally {
            clearTimeout(timeout);
            p.close();
            q.pending = undefined;
        }
    }
    reset() {
        const old = this.picker;
        this.picker = undefined;
        old?.pending?.abort();
    }
    async cancel(ticket: string) {
        requireSession(id(ticket));
        if (this.picker?.ticket === ticket) this.reset();
    }
    private existing(scope: Scope, remote: string, except?: Thread) {
        return this.s.db.state.threads.find(t => {
            if (t === except || t.remote !== remote) return false;
            const key = t.externalOrigin?.identity ?? identity(this.s.island(t.island));
            return key === scope.identity;
        });
    }
    // Claude issues the new fork ID only after the first prompt. Until then, keep
    // another local fork or resume from using the parent concurrently (including aliases).
    private forking(key: string, remote: string, except?: Thread) {
        for (const { thread: t } of this.s.active.values()) {
            const o = t.externalOrigin;
            if (
                t !== except &&
                !t.remote &&
                o?.attachMode === 'fork' &&
                o.identity === key &&
                o.remoteId === remote
            )
                return true;
        }
        return false;
    }
    private locked(t: Thread) {
        return (
            removalPending(this.s.db.state, t.id) ||
            this.s.turnInFlight(t) ||
            !!threadMutationLock(
                {
                    state: this.s.db.state,
                    work: this.s.db.work,
                    councils: this.s.council.items,
                    checkpointQueue: this.s.checkpoints.pending(),
                },
                t,
            ).why
        );
    }
    private page(q: Picker): ExternalPage {
        const rows: ExternalRow[] = [];
        for (const { page: _, ...row } of q.rows.values()) {
            const linked = this.existing(q, row.id);
            if (linked && linked.project !== q.project) continue;
            if (linked)
                row.linked = { id: linked.id, archived: !!linked.archivedAt, busy: this.locked(linked) };
            rows.push(row);
        }
        return { actions: q.actions, version: q.version, rows, more: !!q.next };
    }
    private async load(q: Picker, first: boolean) {
        return this.request(q, async p => {
            if (first) {
                q.actions = p.actions;
                q.version = p.version;
            }
            if (!q.actions.list) return this.page(q);
            const page = q.next;
            q.next = undefined;
            const { rows, next } = await p.list(page);
            this.same(q);
            requireSession(!next || (!q.seen.has(next) && q.seen.size < 100), 'external.badPage');
            if (next) q.seen.add(next);
            for (const row of rows) if (!q.rows.has(row.id)) q.rows.set(row.id, { ...row, page });
            q.next = next;
            return this.page(q);
        });
    }
    async open(ticket: string, project: string, island: string) {
        requireSession(id(ticket) && ticket !== this.picker?.ticket);
        const scope = this.scope(project, island);
        this.reset();
        const q: Picker = {
            ...scope,
            ticket,
            actions: unavailable,
            rows: new Map(),
            viewed: new Map(),
            seen: new Set(),
        };
        this.picker = q;
        return this.load(q, true);
    }
    async more(ticket: string) {
        const q = this.current(ticket);
        requireSession(q.next, 'external.badPage');
        return this.load(q, false);
    }
    async identify(ticket: string, session: string) {
        const q = this.current(ticket);
        requireSession(
            !q.pending && q.island.provider === 'claude' && !isEndpoint(q.island) && q.actions.resume,
            'external.unavailable',
        );
        requireSession(id(session));
        const remote = session.toLowerCase();
        q.rows.clear();
        q.rows.set(remote, { id: remote, title: remote, activity: 'unknown', cwd: q.cwd });
        return this.page(q);
    }
    async view(ticket: string, session: string) {
        const q = this.current(ticket),
            row = q.rows.get(session);
        requireSession(validRemote(session) && row && q.actions.view, 'external.noView');
        if (q.island.provider === 'acp') {
            const local = this.existing(q, session);
            requireSession(!local || !this.locked(local), 'external.busy');
        }
        return this.request(q, async p => {
            requireSession(p.actions.view, 'external.noView');
            const latest = await p.inspect(row);
            this.same(q);
            const preview = await p.view(latest);
            this.same(q);
            q.viewed.set(session, preview.clipped ? 'truncated' : 'replayed');
            return preview;
        });
    }

    private commit(scope: Scope, origin: ExternalOrigin, opened: Opened, model: string) {
        const t: Thread = {
            id: uuid(),
            project: scope.project,
            island: scope.island.id,
            title: origin.sourceTitle.slice(0, 100),
            externalOrigin: origin,
            autoResume: false,
            options: { permission: 'ask', model, effort: '' },
            ...(opened.remote ? { remote: opened.remote } : {}),
            ...(opened.baseline ? { baseline: opened.baseline } : {}),
        };
        const db = this.s.db;
        db.state.threads.push(t);
        db.work[t.id] = [];
        try {
            db.save();
        } catch (e) {
            db.state.threads.pop();
            delete db.work[t.id];
            throw e;
        }
        this.s.changed();
        return t;
    }
    async attach(ticket: string, choice: ExternalChoice) {
        const q = this.current(ticket);
        requireSession(
            choice &&
                typeof choice === 'object' &&
                !Array.isArray(choice) &&
                Object.keys(choice).every(k => ['mode', 'remoteId', 'confirmed', 'model'].includes(k)) &&
                choice.confirmed === true,
            'external.ackRequired',
        );
        const { remoteId, mode, model = '' } = choice;
        const row = q.rows.get(remoteId);
        requireSession(
            validRemote(remoteId) && row && (mode === 'resume' || mode === 'fork') && q.actions[mode],
            'external.unavailable',
        );
        checkIdle(row);
        const key = q.identity + ':' + remoteId;
        requireSession(!this.attaching.has(key) && !q.pending, 'external.busy');
        const verify = () => {
            this.same(q);
            requireSession(!this.forking(q.identity, remoteId), 'external.busy');
            const local = this.existing(q, remoteId);
            requireSession(
                !local || (local.project === q.project && mode === 'fork' && !this.locked(local)),
                local?.archivedAt ? 'external.archived' : local ? 'external.linked' : 'external.busy',
            );
            requireSession(
                text(model, 150) && (!model || this.s.models[q.island.id]?.some(m => m.model === model)),
                'external.wrongModel',
            );
        };
        verify();
        this.attaching.add(key);
        try {
            const opened = await this.request(q, async p => {
                requireSession(p.actions[mode], 'external.unavailable');
                const latest = await p.inspect(row);
                checkIdle(latest);
                requireSession(
                    latest.activity === row.activity &&
                        latest.updatedAt === row.updatedAt &&
                        latest.title === row.title &&
                        latest.model === row.model,
                    'external.changed',
                );
                verify();
                try {
                    return await p.link(choice);
                } catch (e) {
                    if ((e as { code?: number })?.code === -32601)
                        q.actions = { ...q.actions, [mode]: false };
                    throw e;
                }
            });
            verify();
            if (opened.remote) requireSession(!this.existing(q, opened.remote), 'external.linked');
            const t = this.commit(
                q,
                {
                    identity: q.identity,
                    binding: q.binding,
                    island: q.island.id,
                    provider: q.island.provider,
                    preset: q.island.preset,
                    remoteId,
                    ...(mode === 'fork' ? { forkedFromId: remoteId } : {}),
                    attachMode: mode,
                    attachedAt: Date.now(),
                    sourceTitle: row.title,
                    sourceUpdatedAt: row.updatedAt,
                    sourceCwd: q.cwd,
                    sourceModel: row.model,
                    actualModel: opened.actualModel,
                    historyMode: q.viewed.get(remoteId) ?? 'unavailable',
                    checkpointStartSeq: 1,
                    usageBaselineState: opened.baseline ? 'captured' : 'unknown',
                    ...(opened.baseline ? { originBaselineTokens: opened.baseline } : {}),
                },
                opened,
                model,
            );
            this.reset();
            return t;
        } finally {
            this.attaching.delete(key);
        }
    }
    async handoff(project: string, source: string, destination: string) {
        const target = this.scope(project, destination);
        const from = this.scope(project, source || destination);
        requireSession(typeof source === 'string' && !this.attaching.size, 'external.busy');
        this.reset();
        // No source text or remote handle is ever passed through this IPC. The user-supplied
        // summary stays in the normal local draft until a separate explicit Send.
        return this.commit(
            target,
            {
                identity: target.identity,
                binding: target.binding,
                provider: from.island.provider,
                preset: from.island.preset,
                island: from.island.id,
                attachMode: 'handoff',
                attachedAt: Date.now(),
                sourceTitle: tr('external.summary'),
                sourceCwd: target.cwd,
                historyMode: 'unavailable',
                checkpointStartSeq: 1,
                usageBaselineState: 'not_applicable',
            },
            {},
            target.island.model,
        );
    }

    canBind(t: Thread, remote: string) {
        try {
            const scope = this.scope(t.project, t.island);
            return t.externalOrigin?.binding === scope.binding && !this.existing(scope, remote, t);
        } catch {
            return false;
        }
    }
    checkSend(t: Thread) {
        const origin = t.externalOrigin;
        if (!origin) {
            if (this.enabled && t.remote && (this.attaching.size || this.s.active.size)) {
                const key = identity(this.s.island(t.island));
                requireSession(
                    !this.attaching.has(key + ':' + t.remote) && !this.forking(key, t.remote, t),
                    'external.busy',
                );
            }
            return;
        }
        const scope = this.scope(t.project, t.island);
        requireSession(
            scope.binding === origin.binding &&
                scope.identity === origin.identity &&
                sameFolder(origin.sourceCwd, scope.cwd),
            'external.mismatch',
        );
        if (!nativeLink(t)) return;
        const pendingFork = scope.island.provider === 'claude' && origin.attachMode === 'fork' && !t.remote;
        requireSession(
            !isEndpoint(scope.island) &&
                origin.provider === scope.island.provider &&
                origin.island === scope.island.id &&
                validRemote(origin.remoteId) &&
                (pendingFork ||
                    (validRemote(t.remote) &&
                        (origin.attachMode === 'resume'
                            ? t.remote === origin.remoteId
                            : origin.attachMode === 'fork' && t.remote !== origin.remoteId))),
        );
        const remote = t.remote ?? origin.remoteId!;
        requireSession(
            !this.attaching.has(scope.identity + ':' + remote) && !this.forking(scope.identity, remote, t),
            'external.busy',
        );
        const other = this.existing(scope, remote, t);
        requireSession(!other || (pendingFork && !this.locked(other)), 'external.linked');
    }
    // Keep normal text drafts until the adapter acknowledges delivery, not just until
    // TurnDispatch journals the local echo. Image sends already wait for this boundary.
    async interactive(key: string, run: () => Promise<void>) {
        requireSession(!this.drafts.has(key), 'external.busy');
        let finish!: (ok: boolean) => void;
        const ack = new Promise<boolean>(resolve => {
            finish = resolve;
        });
        this.drafts.set(key, finish);
        try {
            await run();
            requireSession(await ack, 'external.retained');
        } finally {
            this.drafts.delete(key);
        }
    }
    prepare(r: Run) {
        this.checkSend(r.thread);
        requireSession(
            sameFolder(projectRoot(r.cwd), r.thread.externalOrigin!.sourceCwd),
            'external.mismatch',
        );
        r.extraDirs = [];
        r.getMcp = undefined;
        const finish = this.drafts.get(r.thread.id);
        if (finish) {
            const accepted = r.accepted;
            r.accepted = () => {
                accepted?.();
                finish(true);
            };
        }
    }
    ended(key: string, ok: boolean) {
        this.drafts.get(key)?.(ok);
    }
    close() {
        this.reset();
        for (const finish of this.drafts.values()) finish(false);
        this.drafts.clear();
    }
}
