import { effortChoices } from '../../shared/agents';
import { codexModels, codexModes, type Models } from '../model-probe';
import { modelRefusesImages } from './image-input';
import { imageUrl } from '../../shared/attachments';
import {
    boardReadRequest,
    boardReadTool,
    codexThreadConfig,
    registeredTools,
    taskPermission,
} from '../collab-mcp';
import { CodexBoardChannel } from './codex-board';
import { version } from '../../../package.json';
import { tr, fields, msg, MessageError } from '../../shared/i18n';
import { Wire } from './wire';
import { approval, type Hooks, type Run, type ProviderAdapter } from './types';
import { staleNativeWork } from '../../shared/work-order';
import { workName, workTitle } from '../../shared/work-title';
import type { WorkItem, WorkProcess } from '../../shared/work';
import { plus, zero, type Counts, type Question } from '../../shared/types';
import { Normalizer, codexCounts, codexRate, mergeRate } from './normalize';
import type { SandboxMode } from './codex/protocol/SandboxMode';
import { codexAgentVersion } from '../../shared/cli-versions';
import { extraNotice } from '../../shared/extra';
import { CodexMeter } from '../external/codex-meter';
import {
    checkCodexAccess,
    checkCodexThread,
    codexSessions,
    nativeLink,
    requireSession,
    sessionError,
    validRemote,
} from '../external/guards';
const policies = {
    read: ['read-only', 'on-request'],
    ask: ['workspace-write', 'untrusted'],
    full: ['danger-full-access', 'never'],
} as const satisfies Record<string, readonly [SandboxMode, string]>;

// The recorded Windows launcher is outside the workspace even for Get-Content, so without this every Codex command
// would count as "outside the folder" and no grant (worker or assignment) could ever allow one. Only unwrap an exact,
// single action corroborated by the full command. Preserve unknown wrappers and subexpressions. Used only to classify
// the command; the card still shows the original.
export function codexWorkerCommand(raw: string, actions: unknown) {
    const inner =
        /^"C:\\{1,2}Windows\\{1,2}System32\\{1,2}WindowsPowerShell\\{1,2}v1\.0\\{1,2}powershell\.exe" -Command '([^'\r\n]+)'$/i.exec(
            raw,
        )?.[1];
    return inner &&
        !inner.includes('$(') &&
        Array.isArray(actions) &&
        actions.length === 1 &&
        actions[0]?.command === inner
        ? inner
        : raw;
}

export class Codex implements ProviderAdapter {
    private meters = new WeakMap<Run, CodexMeter>();
    private boardChannels = new WeakMap<Run, CodexBoardChannel>();
    private readonly endpoints = new Map<string, () => void>();
    private children = new Map<
        string,
        {
            r: Run;
            w: WorkItem;
            n: Normalizer;
            turn?: string;
            priorTurns?: Set<string>;
            base: Counts;
            total?: Counts;
        }
    >();

    private commands = new Map<string, { r: Run; w: WorkItem; n: Normalizer; remote: string }>();
    private terminalSupport?: boolean;
    private checks = new Set<ReturnType<typeof setTimeout>>();
    private commandKey(p: any) {
        return JSON.stringify([p.threadId, p.turnId, p.item?.id ?? p.itemId]);
    }
    // Commands still waiting for your approval. One that never got it cannot be running when its turn ends,
    // so it closes as stopped instead of staying behind as background work.
    private awaiting = new Set<string>();
    // 24c: conversations already told, in this App session, that Codex ran a model on fallback metadata.
    private fallbackWarned = new Set<string>();
    // Collaboration modes this Codex lists (plan, default); empty on a Codex too old for Plan mode.
    modes: string[] = [];
    private child(id: string, r: Run, origin: string, item: any, at: number, parent?: string) {
        let c = this.children.get(id);
        if (!c || (c.r !== r && item.tool === 'spawnAgent')) {
            const w: WorkItem = {
                id,
                type: 'subagent',
                origin,
                turnId: r.localTurn!,
                title: '',
                background: true,
                startedAt: at,
                status: 'running',
                parent,
            };
            const n = new Normalizer(
                (k, d) => {
                    if (k === 'tool.started') {
                        w.activity = d.name ?? d.type;
                        r.n.emit('work.updated', { ...w });
                    }
                    if (
                        [
                            'call',
                            'message.done',
                            'message.delta',
                            'tool.started',
                            'tool.updated',
                            'tool.done',
                            'tool.output',
                        ].includes(k)
                    )
                        r.n.emit(k, { ...d, parent: id });
                },
                r.island.id,
                zero(),
                0,
                r.cwd,
            );
            c = { r, w, n, base: c?.total ?? zero() };
            this.children.set(id, c);
            this.byRemote.set(id, r.thread.id);
        }
        if (item.tool === 'spawnAgent') {
            Object.assign(c.w, {
                origin,
                title: workName(c.w, item.name, item.description, c.w.title, item.prompt) ?? '',
                model: item.model ?? undefined,
                effort: item.reasoningEffort ?? undefined,
            });
        }
        return c;
    }
    flushOutputs() {
        for (const { n, w } of this.commands.values()) n.flushOutput(w.id);
    }
    private lose() {
        this.boardChannels = new WeakMap();
        for (const revoke of this.endpoints.values()) revoke();
        this.endpoints.clear();
        this.flushOutputs();
        for (const { r, w } of [...this.commands.values(), ...this.children.values()])
            if (w.status === 'running' && (w.background || w.type === 'subagent'))
                r.n.emit('work.updated', { ...w, status: 'lost', endedAt: Date.now() });
        this.commands.clear();
        this.children.clear();
    }
    async steer(r: Run, text: string) {
        if (!this.wire || !r.remoteTurn || this.live.get(r.thread.id) !== r)
            throw Error(tr('thread.noActiveTurn'));
        await this.wire.rpc(r.thread.id, 'turn/steer', {
            threadId: r.thread.remote,
            expectedTurnId: r.remoteTurn,
            input: [{ type: 'text', text, text_elements: [] }],
        });
    }
    async workAction(thread: string, id: string, action: 'stop' | 'output') {
        const c = this.children.get(id);
        if (c) {
            if (
                action !== 'stop' ||
                !this.wire ||
                c.r.thread.id !== thread ||
                !c.turn ||
                c.w.status !== 'running'
            )
                throw Error(tr('work.refused'));
            await this.wire.rpc(thread, 'turn/interrupt', { threadId: id, turnId: c.turn });
            return '';
        }
        const entry = [...this.commands.entries()].find(([, x]) => x.w.id === id && x.r.thread.id === thread);
        if (!entry || !this.wire) throw Error(tr('work.refused'));
        const [key, cmd] = entry;
        if (action === 'output') {
            cmd.n.flushOutput(cmd.w.id);
            return cmd.w.outputTail ?? '';
        }
        const rows = await this.terminals(thread, cmd.remote),
            row = rows.find(t => t.itemId === id);
        if (row) {
            const res = await this.wire.rpc(thread, 'thread/backgroundTerminals/terminate', {
                threadId: cmd.remote,
                processId: row.processId,
            });
            if (!res?.terminated) throw Error(tr('work.refused'));
        }
        if (this.commands.get(key) === cmd) this.settle(key, cmd, row ? 'stopped' : 'unknown');
        return '';
    }
    // Codex keeps commands that outlive a turn as background terminals. These experimental requests list and end them.
    private async terminals(owner: string, remote: string) {
        if (!this.wire || this.terminalSupport === false) throw Error(tr('work.noTerminals'));
        const rows: {
            itemId: string;
            processId: string;
            osPid?: number | null;
            cpuPercent?: number | null;
            rssKb?: number | string | null;
        }[] = [];
        let cursor: string | null = null;
        try {
            do {
                const v: any = await this.wire.rpc(owner, 'thread/backgroundTerminals/list', {
                    threadId: remote,
                    cursor,
                });
                if (!Array.isArray(v?.data)) throw Error('unexpected backgroundTerminals/list result');
                rows.push(...v.data);
                cursor = typeof v?.nextCursor === 'string' ? v.nextCursor : null;
            } while (cursor && rows.length < 500);
        } catch (e) {
            if (
                (e as any)?.code !== -32601 &&
                !/method not found|unknown variant|unknown method|unknown request|experimental/i.test(
                    String((e as any)?.message ?? e),
                )
            )
                throw e;
            this.terminalSupport = false;
            throw Error(tr('work.noTerminals'));
        }
        this.terminalSupport = true;
        return rows;
    }
    private settle(key: string, c: { r: Run; w: WorkItem; n: Normalizer }, status: WorkItem['status']) {
        c.n.flushOutput(c.w.id);
        this.commands.delete(key);
        this.awaiting.delete(key);
        Object.assign(c.w, { status, endedAt: Date.now() });
        c.r.n.emit('work.updated', { ...c.w });
    }
    // A command Codex no longer lists has ended without a completion event, as after an interrupted turn.
    async processes(thread: string) {
        const rows = [...this.commands.entries()].filter(
            ([, c]) => c.r.thread.id === thread && c.w.status === 'running' && c.w.background,
        );
        if (!rows.length || !this.wire) return [];
        const out: WorkProcess[] = [];
        for (const remote of new Set(rows.map(([, c]) => c.remote))) {
            const list = await this.terminals(thread, remote),
                ids = new Map(list.map(t => [t.itemId, t]));
            for (const [key, c] of rows) {
                if (c.remote !== remote) continue;
                const t = ids.get(c.w.id);
                if (t)
                    out.push({
                        id: c.w.id,
                        osPid: t.osPid ?? null,
                        cpu: t.cpuPercent ?? null,
                        rssKb: t.rssKb == null ? null : Number(t.rssKb),
                    });
                else if (this.commands.get(key) === c) this.settle(key, c, 'unknown');
            }
        }
        return out;
    }
    forgetWork(thread: string, id: string) {
        for (const [key, c] of this.commands)
            if (c.w.id === id && c.r.thread.id === thread) this.commands.delete(key);
    }
    forget(id: string, externalRemote?: string) {
        this.endpoints.get(id)?.();
        this.endpoints.delete(id);
        if (externalRemote && this.byRemote.get(externalRemote) === id && this.wire && !this.wire.dead)
            void this.wire
                .rpc('external', 'thread/unsubscribe', { threadId: externalRemote })
                .catch(() => {});
        for (const [cid, c] of this.children) if (c.r.thread.id === id) this.children.delete(cid);
        this.loaded.delete(id);
        this.models.delete(id);
        for (const [remote, owner] of this.byRemote) if (owner === id) this.byRemote.delete(remote);
    }

    wire?: Wire;
    ready?: Promise<void>;
    private reading?: Promise<void>;
    initializing = false;
    live = new Map<string, Run>();
    byRemote = new Map<string, string>();
    loaded = new Map<string, string>();
    rates: any = {};
    alive() {
        return this.wire?.checkAlive() ?? true;
    }
    constructor(private h: Hooks) {}
    private islandId = '';
    private mainId = 'codex';
    private sessionCapable = false;
    private models = new Map<string, string>();
    private catalog?: Promise<Models>;
    // Manual refresh on a live server must also update the capabilities used by send().
    refreshCatalog(wire: Wire, rows: Models) {
        if (this.wire === wire && !wire.dead) this.catalog = Promise.resolve(rows);
    }
    open(island: Run['island'], cwd: string, id: string) {
        if (this.wire && !this.wire.dead) return this.ready!;
        this.islandId = island.id;
        this.models.clear();
        this.loaded.clear();
        this.modes = [];
        this.byRemote.clear();
        const w = (this.wire = new Wire(
            island,
            ['app-server'],
            cwd,
            id,
            (owner, dir, m) => {
                if (this.wire !== w) return;
                if (owner === 'external') return;
                const r = this.live.get(owner);
                if (dir === 'in' && r && this.meters.has(r)) {
                    // Wire calls raw synchronously, before notifications in the same stdout chunk.
                    if (validRemote(m?.result?.turn?.id)) r.remoteTurn = m.result.turn.id;
                } else if (dir === 'in' && m?.result?.thread?.id && !r?.collab?.board)
                    this.byRemote.set(m.result.thread.id, owner);
                if (
                    owner !== 'models' &&
                    owner !== 'quota' &&
                    m?.method !== 'account/rateLimits/updated' &&
                    m?.method !== 'account/rateLimits/read' &&
                    !m?.result?.rateLimits
                )
                    this.h.raw(owner, dir, m);
            },
            m => this.byRemote.get(m.params?.threadId || m.params?.thread?.id),
            m => {
                if (this.wire === w) this.message(m);
            },
            s => {
                if (this.wire !== w) return;
                for (const t of this.live.values()) t.n.end('failed', s, 'crash');
                this.lose();
                this.live.clear();
            },
        ));
        this.initializing = true;
        this.ready = (async () => {
            const init: any = await w.rpc(id, 'initialize', {
                clientInfo: { name: 'coopland', title: tr('provider.coopland'), version },
                capabilities: { experimentalApi: true, requestAttestation: false },
            });
            const cli = codexAgentVersion(init?.userAgent);
            this.sessionCapable = codexSessions(cli);
            if (cli) this.h.version?.(island.id, cli);
            w.write(id, { method: 'initialized' });

            this.modes = await codexModes(w, id);
            this.catalog = codexModels(w, id)
                .then(rows => {
                    this.h.models(island.id, rows, this.modes);
                    return rows;
                })
                .catch(() => []);
        })()
            .catch(e => {
                w.close();
                throw e;
            })
            .finally(() => {
                if (this.wire === w) this.initializing = false;
            });
        return this.ready;
    }
    read(island: Run['island'], cwd: string, onQuota?: (id: string, source: 'codex-read', raw: any) => void) {
        if (this.reading) return this.reading;
        let expired = false,
            timer: NodeJS.Timeout;
        const query = async () => {
            await this.open(island, cwd, 'quota');
            if (expired) return;
            const v = await this.wire!.rpc('quota', 'account/rateLimits/read', {
                excludeResetCreditDetails: true,
            });
            if (expired) return;
            this.mainId = v.rateLimits?.limitId ?? 'codex';
            (onQuota ?? this.h.quota)?.(island.id, 'codex-read', v);
            this.rates = {};
            this.rate(v.rateLimits);
        };
        this.reading = Promise.race([
            query(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    expired = true;
                    reject(Error(tr('provider.quotaReadTimedOut')));
                }, 30000);
            }),
        ]).finally(() => {
            clearTimeout(timer);
            this.reading = undefined;
        });
        return this.reading;
    }
    rate(raw: any) {
        this.rates = mergeRate(this.rates, raw);
        for (const t of this.live.values()) t.n.emit('rateLimit', codexRate(t.island.id, this.rates));
    }
    message(m: any) {
        const p = m.params || {};
        if (m.method === 'account/rateLimits/updated') {
            this.h.quota?.(this.islandId, 'codex-updated', { ...p, mainId: this.mainId });
            if (!p.rateLimits?.limitId || p.rateLimits.limitId === this.mainId) this.rate(p.rateLimits);
            return;
        }
        const method = m.method,
            item = p.item ?? {},
            at = m.emittedAtMs ?? Date.now();
        let child = this.children.get(p.threadId);
        if (child && method === 'thread/name/updated') {
            const title = workName(child.w, p.threadName);
            if (title && title !== child.w.title) {
                child.w.title = title;
                child.r.n.emit('work.updated', { ...child.w });
            }
            return;
        }
        if (method === 'turn/started' && p.turn?.rootTurnId && p.turn.rootTurnId !== p.turn.id) {
            const root = [...this.live.values()].find(v => v.remoteTurn === p.turn.rootTurnId);
            if (root) child = this.child(p.threadId, root, child?.w.origin ?? p.threadId, {}, at);
        }
        // Ignore a previous child turn before settling any current commands.
        if (child && (method === 'turn/started' || method === 'turn/completed')) {
            const turn = p.turn.id;

            if (child.priorTurns?.has(turn)) return;
            if (child.turn && turn !== child.turn) {
                if (method !== 'turn/started') return;
                (child.priorTurns ??= new Set()).add(child.turn);
                child.w.workAttempt = (child.w.workAttempt ?? 0) + 1;
                delete child.w.summary;
                delete child.w.activity;
                delete child.w.controlError;
            } else if (child.turn === turn && child.w.status !== 'running' && method === 'turn/started')
                return;
        }
        const key = this.commandKey(p),
            command = this.commands.get(key),
            local = child?.r.thread.id ?? this.byRemote.get(p.threadId) ?? '',
            active = this.live.get(local),
            r = command?.r ?? child?.r ?? active;
        if (r && !child && !command && this.meters.get(r)?.accepts(m) === false) {
            if (m.id != null && m.method)
                this.wire!.write(local, {
                    id: m.id,
                    error: { code: -32601, message: 'Unsupported request' },
                });
            return;
        }
        const board = active && active === r && !child && !command && this.boardChannels.get(active);
        if (method === 'item/tool/call' && m.id != null && p.tool === boardReadTool.name) {
            const wire = this.wire!;
            CodexBoardChannel.reply(wire, local || wire.first, m, board || undefined);
            return;
        }
        if (
            board &&
            m.id == null &&
            (method === 'item/started' || method === 'item/completed') &&
            board.observe(this.wire!, m)
        )
            return;
        if (method === 'mcpServer/elicitation/request' && m.id != null) {
            const meta = p._meta,
                schema = p.requestedSchema,
                tool = meta?.tool_name,
                server = p.serverName;
            const wire = this.wire!,
                reply = (allow: boolean) =>
                    wire.write(local || wire.first, {
                        id: m.id,
                        result: {
                            action: allow ? 'accept' : 'decline',
                            content: allow ? {} : null,
                            _meta: null,
                        },
                    });
            const owner =
                active &&
                active === r &&
                !r.cancel &&
                !r.n.ended &&
                typeof p.turnId === 'string' &&
                !!p.turnId &&
                p.turnId === (child?.turn ?? r.remoteTurn);
            const empty =
                p.mode === 'form' &&
                schema?.type === 'object' &&
                (schema.properties === undefined ||
                    (schema.properties &&
                        typeof schema.properties === 'object' &&
                        !Array.isArray(schema.properties) &&
                        !Object.keys(schema.properties).length)) &&
                !schema.required?.length;
            if (
                !owner ||
                !empty ||
                meta?.codex_approval_kind !== 'mcp_tool_call' ||
                typeof server !== 'string' ||
                !server ||
                typeof tool !== 'string' ||
                !tool
            ) {
                reply(false);
                return;
            }
            if (server === 'coopland') {
                reply(
                    !!r.collab &&
                        registeredTools.some(t => t.name === tool) &&
                        !(child && (taskPermission(tool) || tool === boardReadRequest.name)) &&
                        (r.collab.allows?.(tool) ?? true),
                );
                return;
            }
            if (r.thread.workerAccess === 'read') {
                reply(false);
                return;
            }
            const params = JSON.stringify(
                meta.tool_params ?? {},
                (k, v) =>
                    /^(authorization|cookie|password|secret|api[_-]?key|(?:access|refresh|id)[_-]?token)$/i.test(
                        k,
                    )
                        ? '[redacted]'
                        : v,
                2,
            );
            approval(
                r,
                `${r.localTurn}:${m.id}`,
                msg('collab.mcpRequest', { server, tool }),
                params,
                d => reply(d === 'allow' && this.live.get(local) === r && !r.cancel && !r.n.ended),
                false,
            );
            return;
        }
        if (r && item.type === 'collabAgentToolCall')
            for (const cid of item.receiverThreadIds ?? []) {
                const previous = this.children.get(cid)?.w.title;
                const c = this.child(cid, r, item.id, item, item.startedAtMs ?? at, child?.w.id),
                    state = item.agentsStates?.[cid];
                if (item.tool === 'spawnAgent' && !c.w.title)
                    c.w.title = workName(c.w, (child?.n ?? r.n).spawnPrompt(item.id)) ?? '';
                if (state) {
                    const status = (
                        {
                            completed: 'completed',
                            errored: 'failed',
                            failed: 'failed',
                            shutdown: 'stopped',
                            interrupted: 'stopped',
                            running: 'running',
                        } as const
                    )[state.status as 'running'];
                    if (status && staleNativeWork(c.w, { ...c.w, status })) {
                        // A late spawn may supply the name but cannot revive the child.
                        if (c.w.title !== previous) c.r.n.emit('work.updated', { ...c.w });
                        continue;
                    }
                    if (status) {
                        c.w.status = status;
                        if (status !== 'running') c.w.endedAt ??= at;
                    }
                    if (state.message) c.w.summary = state.message;
                }
                c.r.n.emit('work.updated', { ...c.w });
            }
        if (r && method === 'item/started' && item.type === 'commandExecution') {
            const commandText = (child?.n ?? r.n).approvalTarget({ ...item, itemId: item.id });
            const w: WorkItem = {
                id: item.id,
                type: 'command',
                origin: item.id,
                parent: child?.w.id,
                turnId: r.localTurn!,
                title: workName(item, item.description, commandText) ?? '',
                ...(commandText !== item.id ? { command: commandText } : {}),
                background: false,
                status: 'running',
                startedAt: at,
            };
            this.commands.set(key, { r, w, n: child?.n ?? r.n, remote: p.threadId });
        }
        if (command && (method === 'item/commandExecution/outputDelta' || method === 'item/completed')) {
            const { w, n } = command;
            if (method === 'item/completed') {
                n.flushOutput(w.id);
                this.commands.delete(key);
                this.awaiting.delete(key);
                Object.assign(w, {
                    status: item.status === 'failed' || item.exitCode ? 'failed' : 'completed',
                    endedAt: at,
                    exitCode: item.exitCode,
                });
                if (typeof item.aggregatedOutput === 'string')
                    w.outputTail = item.aggregatedOutput.slice(-2000);
                if (w.background) r!.n.emit('work.updated', { ...w });
            } else w.outputTail = ((w.outputTail ?? '') + (p.delta ?? '')).slice(-2000);
            n.codex(m);
            return;
        }
        if (r && method === 'turn/completed')
            for (const [k, c] of [...this.commands.entries()])
                if (c.r === r && c.w.parent === child?.w.id && !c.w.background) {
                    if (this.awaiting.has(k)) {
                        this.settle(k, c, 'stopped');
                        continue;
                    }
                    c.w.background = true;
                    r.n.emit('work.updated', { ...c.w });
                    c.n.batchOutput(c.w.id);
                }
        if (r && method === 'turn/completed' && !child && [...this.commands.values()].some(c => c.r === r)) {
            const owner = r.thread.id;
            for (const ms of [1500, 10000]) {
                const h = setTimeout(() => {
                    this.checks.delete(h);
                    void this.processes(owner).catch(() => {});
                }, ms);
                this.checks.add(h);
            }
        }
        if (child && r) {
            if (m.id != null && method?.endsWith('/requestApproval') && active !== r) {
                this.wire!.write(local, {
                    id: m.id,
                    result: {
                        decision:
                            p.availableDecisions && !p.availableDecisions.includes('decline')
                                ? 'cancel'
                                : 'decline',
                    },
                });
                this.h.workIssue?.(r, child.w.id);
                return;
            }
            if (method === 'turn/started' || method === 'turn/completed') {
                const ended = method === 'turn/completed';
                if (
                    ended &&
                    child.turn === p.turn.id &&
                    (child.w.status === 'completed' || child.w.status === 'stopped')
                )
                    return;
                child.turn = p.turn.id;
                Object.assign(child.w, {
                    status: !ended
                        ? 'running'
                        : p.turn.status === 'completed'
                          ? 'completed'
                          : p.turn.status === 'interrupted'
                            ? 'stopped'
                            : 'failed',
                    endedAt: ended ? at : undefined,
                });
                r.n.emit('work.updated', { ...child.w });
                return;
            }
            if (method === 'thread/tokenUsage/updated') {
                child.total = codexCounts(p.tokenUsage.total);
                const counts = plus(child.total, child.base, -1);
                child.w.usage = { total: Object.values(counts).reduce((a, b) => a + b, 0) };
                r.n.childUsage(child.w.id, counts);
                r.n.emit('work.updated', { ...child.w });
                r.n.emit('call', { parent: child.w.id });
                return;
            }
            if (m.id == null && method !== 'serverRequest/resolved') {
                child.n.codex(m);
                return;
            }
        }
        // An older Codex that does not know the chosen model runs it on generic metadata: no model prompt and the full tool
        // list, about three times the first-request tokens (2026-12-09). Said once per conversation.
        if (r && !child && method === 'warning' && /fallback metadata/i.test(String(p.message ?? ''))) {
            if (!this.fallbackWarned.has(r.thread.id)) {
                this.fallbackWarned.add(r.thread.id);
                r.n.emit('notice', {
                    code: 'cli.fallbackModel',
                    model: /`([^`]{1,150})`/.exec(String(p.message))?.[1] ?? '',
                });
            }
            return;
        }
        if (!r) {
            if (m.method && m.id != null)
                this.wire!.write(this.wire!.first, {
                    id: m.id,
                    error: { code: -32601, message: 'Unsupported request' },
                });
            return;
        }
        if (m.method === 'turn/started') {
            r.remoteTurn = p.turn.id;
            // A compact RPC acknowledges with {}. This notification is the first opportunity to interrupt it.
            if (r.compact && r.cancel && !r.n.ended)
                void this.stop(r).catch(e =>
                    r.n.emit('error', { message: e.message, category: 'protocol', willRetry: false }),
                );
            return;
        }
        if (m.id != null && m.method) {
            if (m.method === 'item/tool/requestUserInput') {
                this.question(r, m, local, child);
                return;
            }
            if (
                ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(
                    m.method,
                )
            ) {
                if (r.thread.workerAccess === 'read') {
                    this.wire!.write(local, {
                        id: m.id,
                        result: {
                            decision:
                                p.availableDecisions && !p.availableDecisions.includes('decline')
                                    ? 'cancel'
                                    : 'decline',
                        },
                    });
                    return;
                }
                if (m.method === 'item/commandExecution/requestApproval') this.awaiting.add(key);
                const raw = (child?.n ?? r.n).approvalCommand(p),
                    choices = Array.isArray(p.availableDecisions) ? p.availableDecisions : undefined;
                // JSON-RPC IDs belong to a process, not to a persisted conversation.
                approval(
                    r,
                    `${r.localTurn}:${m.id}`,
                    child
                        ? `${workTitle(local, child.w)} · ${child.n.approvalTarget(p)}`
                        : r.n.approvalTarget(p),
                    p.reason || msg('provider.providerAsksYouToConfirmThisOperation'),
                    d => (
                        d !== 'deny' && this.awaiting.delete(key),
                        this.wire!.write(local, {
                            id: m.id,
                            result: {
                                decision: {
                                    allow: 'accept',
                                    session: 'acceptForSession',
                                    deny: choices && !choices.includes('decline') ? 'cancel' : 'decline',
                                }[d],
                            },
                        })
                    ),
                    !choices || choices.includes('acceptForSession'),
                    raw,
                    (child?.n ?? r.n).approvalPreview(p.itemId),
                    {
                        origin: p.itemId,
                        ...(child ? { workId: child.w.id } : {}),
                        ...(choices && !choices.includes('accept') ? { allowUnavailable: 'yes' } : {}),
                    },
                    m.method === 'item/commandExecution/requestApproval' && raw
                        ? {
                              command: codexWorkerCommand(raw, p.commandActions),
                              ...(typeof p.cwd === 'string' ? { cwd: p.cwd } : {}),
                          }
                        : undefined,
                    m.method === 'item/fileChange/requestApproval'
                        ? { ...(child?.n ?? r.n).approvalFiles(p), ...(child && { incomplete: true }) }
                        : undefined,
                );
            } else
                this.wire!.write(local, {
                    id: m.id,
                    error: { code: -32601, message: 'Unsupported request' },
                });
            return;
        }
        if (m.method === 'serverRequest/resolved') {
            const k = `${r.localTurn}:${p.requestId}`;
            if (r.approvals.delete(k))
                r.n.emit('approval.resolved', { id: k, decision: 'closed', by: 'provider' });
            else if (r.inputs.delete(k)) r.n.emit('input.resolved', { id: k, skipped: true, by: 'provider' });
        }
        r.n.codex(m, r.compact);
        if (m.method === 'thread/tokenUsage/updated' && r.n.lastTotal && !this.meters.has(r)) {
            if (this.h.saveBaseline) this.h.saveBaseline(r.thread, r.n.lastTotal);
            else {
                r.thread.baseline = r.n.lastTotal;
                this.h.save();
            }
        }
        if (r.n.ended && this.live.get(local) === r) {
            this.boardChannels.delete(r);
            this.live.delete(local);
        }
    }
    private checkEffort(r: Run, rows: Models | undefined, model: string | undefined) {
        if (r.compact || !r.options.effort) return;
        // Some servers resolve the implicit thread default to an unlisted ID.
        // Use only native compatibility levels there, never another model's menu.
        const unlisted = !r.options.model && model && !rows?.some(m => m.model === model);
        if (!effortChoices(r.island, unlisted ? undefined : rows, model ?? '').includes(r.options.effort))
            throw new MessageError(msg('relay.selectedModelDoesNotSupportThisEffort'));
    }
    async send(r: Run) {
        const id = r.thread.id;
        const linked = nativeLink(r.thread);
        const meter = linked && new CodexMeter(r, this.h.save);
        if (meter) this.meters.set(r, meter);
        this.live.set(id, r);
        try {
            const starting = !this.wire || this.wire.dead || this.initializing;
            if (starting) r.n.emit('activity', { ...fields('label', msg('provider.startingCodex')) });
            await this.open(r.island, r.cwd, id);
            if (starting && !r.n.ended)
                r.n.emit('activity', { ...fields('label', msg('provider.waitingForResponse')) });
            // Plan mode only reads: a read-only sandbox that never asks to step outside it.
            const plan = r.options.mode === 'plan',
                w = this.wire!,
                [sandbox, approvalPolicy] = plan
                    ? (['read-only', 'never'] as const)
                    : policies[r.options.permission];
            if (r.getMcp) r.collab = await r.getMcp();
            if (r.collab?.revoke) this.endpoints.set(id, r.collab.revoke);
            if (r.cancel || r.n.ended) {
                if (r.cancel) r.collab?.revoke?.();
                r.n.end('interrupted');
                if (this.live.get(id) === r) this.live.delete(id);
                return;
            }
            const conf = JSON.stringify([sandbox, r.options.model, r.collab?.token, r.collab?.catalog]);
            if (linked) {
                requireSession(this.sessionCapable, 'external.unavailable');
                const remote = r.thread.remote;
                requireSession(validRemote(remote));
                const bound = this.byRemote.get(remote);
                requireSession(!bound || bound === id, 'external.linked');
                const current = await w
                    .rpc('external', 'thread/read', { threadId: remote, includeTurns: false })
                    .catch(e => {
                        throw sessionError(e);
                    });
                checkCodexThread(current?.thread, remote, linked.sourceCwd);
                if (r.cancel || r.n.ended) {
                    this.live.delete(id);
                    return r.n.end('interrupted');
                }
                this.byRemote.set(remote, id);
            }
            if (this.loaded.get(id) !== conf) {
                const previous = r.thread.remote;
                const params = {
                    ...(previous ? { threadId: previous } : { ephemeral: false }),
                    ...codexThreadConfig(r.thread, r.collab, r.island),
                    cwd: linked?.sourceCwd ?? r.cwd,
                    ...(linked ? { excludeTurns: true, approvalsReviewer: 'user' } : {}),
                    sandbox,
                    approvalPolicy,
                    ...(r.options.model ? { model: r.options.model } : {}),
                };
                // Dynamic tools are persisted at creation. Do not invent a resume override.
                const offer = !previous && !linked && r.collab?.board;
                const res = await w
                    .rpc(
                        id,
                        previous ? 'thread/resume' : 'thread/start',
                        offer ? { ...params, dynamicTools: [boardReadTool] } : params,
                    )
                    .catch(e => {
                        // Only an explicit parameter rejection before any turn, never
                        // a timeout, ambiguous transport error or failed turn/start.
                        if (
                            offer &&
                            e.code === -32602 &&
                            /unknown field .?dynamicTools\b/i.test(e.message) &&
                            this.wire === w &&
                            this.live.get(id) === r &&
                            !r.cancel &&
                            !r.n.ended
                        )
                            return w.rpc(id, 'thread/start', params);
                        throw linked ? sessionError(e) : e;
                    });
                if (r.collab?.board) {
                    const remote = res?.thread?.id;
                    const bound = this.byRemote.get(remote);
                    requireSession(
                        validRemote(remote) &&
                            (!previous || previous === remote) &&
                            (!bound || bound === id) &&
                            !res.thread.parentThreadId &&
                            !this.children.has(remote),
                    );
                }
                if (linked) {
                    checkCodexThread(res?.thread, r.thread.remote!, linked.sourceCwd);
                    checkCodexAccess(res, linked.sourceCwd, approvalPolicy, sandbox);
                    requireSession(!r.options.model || r.options.model === res.model, 'external.wrongModel');
                    requireSession(
                        typeof res.model === 'string' && res.model.length <= 150,
                        'external.wrongModel',
                    );
                    linked.actualModel = res.model;
                }
                r.thread.remote = res.thread.id;
                this.byRemote.set(res.thread.id, id);
                this.loaded.set(id, conf);
                this.models.set(id, res.model ?? '');
                this.h.save();
                r.n.emit('instructions', { sources: res.instructionSources || [] });
            }
            const reported = this.models.get(id);
            const mismatch = r.options.model && reported && reported !== r.options.model;
            if (r.thread.council && mismatch) throw Error(tr('tea.model'));
            const model = r.options.model || reported;
            if (!r.compact && r.options.effort) this.checkEffort(r, await this.catalog, model);
            // Only opt-in requests wait for the wire's catalog, not an old on-disk model list.
            const wantsFast = !r.compact && (r.options.fast || r.preferFast);
            const tier =
                wantsFast && !mismatch
                    ? (await this.catalog)?.find(m => (model ? m.model === model : m.default))?.fastTier
                    : undefined;
            if (wantsFast && r.options.fast && !tier) throw new MessageError(msg('fast.unavailable'));
            if (r.images?.length && (r.compact || modelRefusesImages((await this.catalog) ?? [], model)))
                throw new MessageError(msg('attach.unsupported'));
            if (r.cancel) {
                r.n.end('interrupted');
                this.live.delete(id);
                return;
            }
            r.n.emit('rateLimit', codexRate(r.island.id, this.rates));
            if (reported) r.n.emit('model', { name: reported });
            r.beforePrompt?.();
            if (r.compact) {
                meter?.begin();
                await w.rpc(id, 'thread/compact/start', { threadId: r.thread.remote }, success => {
                    if (success) r.accepted?.();
                });
                // Stay in live until the server's own turn/completed, just like a normal turn.
                return;
            }
            // Plan mode, or the default mode named once to leave it; it overrides model and effort, so they go inside.
            const mode =
                this.modes.includes('plan') && model && (plan || r.thread.codexPlan)
                    ? {
                          collaborationMode: {
                              mode: plan ? 'plan' : 'default',
                              settings: {
                                  model,
                                  reasoning_effort: r.options.effort || null,
                                  developer_instructions: null,
                              },
                          },
                      }
                    : {};
            // Told once per conversation, and again when the project's extra-folder list changes.
            const extra = extraNotice(r.extraDirs ?? [], r.thread.extraTold);
            if (extra) {
                if (extra.signature) r.thread.extraTold = extra.signature;
                else delete r.thread.extraTold;
                this.h.save();
            }
            meter?.begin();
            const remote = r.thread.remote;
            const res = await w.rpc(
                id,
                'turn/start',
                {
                    threadId: r.thread.remote,
                    approvalPolicy,
                    ...(tier ? { serviceTierForTurn: tier } : {}),
                    ...mode,
                    sandboxPolicy:
                        sandbox === 'danger-full-access'
                            ? { type: 'dangerFullAccess' }
                            : sandbox === 'read-only'
                              ? { type: 'readOnly', networkAccess: false }
                              : {
                                    type: 'workspaceWrite',
                                    writableRoots: [r.cwd, ...(r.extraDirs ?? [])],
                                    networkAccess: false,
                                    excludeTmpdirEnvVar: true,
                                    excludeSlashTmp: true,
                                },
                    input: [
                        ...(extra ? [{ type: 'text', text: extra.text, text_elements: [] }] : []),
                        ...(r.collab?.board
                            ? [{ type: 'text', text: tr('collab.boardHint'), text_elements: [] }]
                            : []),
                        { type: 'text', text: r.text, text_elements: [] },
                        ...(r.images ?? []).map(image => ({ type: 'image', url: imageUrl(image) })),
                    ],
                    ...(r.options.effort ? { effort: r.options.effort } : {}),
                    ...(r.options.model ? { model: r.options.model } : {}),
                },
                (success, result) => {
                    // Bind synchronously, before a tool event in the same stdout chunk.
                    const turn = (result as { turn?: { id?: string } } | undefined)?.turn?.id;
                    if (
                        success &&
                        this.wire === w &&
                        this.live.get(id) === r &&
                        r.collab?.board &&
                        !linked &&
                        !r.cancel &&
                        !r.n.ended &&
                        validRemote(remote) &&
                        remote === r.thread.remote &&
                        this.byRemote.get(remote) === id &&
                        validRemote(turn)
                    ) {
                        r.remoteTurn = turn;
                        this.boardChannels.set(r, new CodexBoardChannel(r, w, remote, turn, r.collab.board));
                    }
                    if (success && (!linked || r.remoteTurn)) r.accepted?.();
                },
            );
            if (linked) requireSession(validRemote(res?.turn?.id));
            r.remoteTurn = res.turn.id;
            if (mode.collaborationMode) {
                if (plan) r.thread.codexPlan = true;
                else delete r.thread.codexPlan;
                this.h.save();
            }
            if (r.cancel && !r.n.ended) await this.stop(r);
        } catch (e) {
            if (this.live.get(id) === r) {
                if (r.collab?.board) r.collab.revoke?.();
                this.live.delete(id);
            }
            throw e;
        }
    }
    // Codex's questions (Plan mode asks before it plans) on the same card as Claude's; answers go back by question id.
    private question(r: Run, m: any, local: string, child?: { w: { id: string; title: string } }) {
        const p = m.params ?? {},
            list: any[] = Array.isArray(p.questions) ? p.questions : [],
            key = `${r.localTurn}:${m.id}`;
        const reply = (answers: Record<string, { answers: string[] }>) =>
            this.wire!.write(local, { id: m.id, result: { answers } });
        // CoopLand keeps no secrets, so a question asking for one goes back unanswered.
        if (
            !list.length ||
            list.some(q => q?.isSecret || typeof q?.id !== 'string' || typeof q.question !== 'string') ||
            new Set(list.map(q => q.question)).size !== list.length
        ) {
            reply({});
            return;
        }
        const questions: Question[] = list.map(q => ({
            question: q.question,
            header: typeof q.header === 'string' ? q.header : '',
            options: (Array.isArray(q.options) ? q.options : [])
                .filter((o: any) => typeof o?.label === 'string')
                .map((o: any) => ({
                    label: o.label,
                    description: typeof o.description === 'string' ? o.description : '',
                })),
            multiSelect: false,
        }));
        r.inputs.set(key, {
            questions,
            answer: answers => {
                reply(
                    answers === null
                        ? {}
                        : Object.fromEntries(
                              list.map(q => [
                                  q.id,
                                  { answers: answers[q.question] ? [answers[q.question]] : [] },
                              ]),
                          ),
                );
                r.inputs.delete(key);
                r.n.emit('input.resolved', {
                    id: key,
                    ...(answers === null ? { skipped: true } : { answers }),
                    by: 'user',
                });
            },
        });
        r.n.emit('input.requested', {
            id: key,
            questions,
            ...(child ? { workId: child.w.id, workTitle: workTitle(local, child.w) } : {}),
        });
    }
    async stop(r: Run) {
        r.cancel = true;
        this.boardChannels.delete(r);
        if (this.live.get(r.thread.id) === r && r.collab?.board) r.collab.revoke?.();
        if (r.remoteTurn && !r.n.ended)
            await (r.interrupting ??= this.wire!.rpc(r.thread.id, 'turn/interrupt', {
                threadId: r.thread.remote,
                turnId: r.remoteTurn,
            })
                .then(() => undefined)
                .catch(e => {
                    r.interrupting = undefined;
                    throw e;
                }));
    }
    close() {
        for (const h of this.checks) clearTimeout(h);
        this.checks.clear();
        this.lose();
        this.wire?.close();
    }
}
