import { acpMcp } from '../collab-mcp';
import { isAgy, agentFor, lastKnownEfforts, modelEfforts } from '../../shared/agents';
import { grokModelState } from './grok-effort';
import {
    acpTurnInitialize,
    acpVersion,
    acpFeatures,
    AcpConfig,
    categories,
    choiceError,
    optionRequest,
    type Option,
} from './acp-config';
import { tr, msg, fields, concat, errorValue, MessageError } from '../../shared/i18n';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { limitedCommand } from '../../shared/approval-class';
import { Wire, fake } from './wire';
import { approval, commandList, type Run, type Hooks, type ProviderAdapter } from './types';
import { category } from './normalize';
import { AcpTurn } from './acp-turn';
import { extraNotice } from '../../shared/extra';
import type { AcpInfo, Decision } from '../../shared/types';
import {
    acpActions,
    acpCapabilities,
    checkAcpRoute,
    dshAccount,
    nativeLink,
    requireSession,
    sameFolder,
    sessionError,
} from '../external/guards';
type Session = AcpConfig & {
    menu?: AcpInfo;
    discovery?: AcpInfo;
    grokDiscovery?: unknown;
    reading?: AbortController;
    mcpToken?: string;
    commandThread?: string;
    unlistedMode?: string;
};
type Pending = { rpc: string | number; ticket?: string; toolId: string };

// Only structured execute calls qualify. A title (including "pwsh"), a diff,
// a shell script, conflicting args or an unrecognised override cannot grant access.
export function limitedAcpCommand(call: any, root: string): string | undefined {
    if (
        !call ||
        call.kind !== 'execute' ||
        typeof call.toolCallId !== 'string' ||
        !call.toolCallId ||
        (call.name !== undefined && call.name !== 'run_command') ||
        (call.status !== undefined && !['pending', 'in_progress'].includes(call.status)) ||
        Object.keys(call).some(
            k =>
                ![
                    'sessionUpdate',
                    'toolCallId',
                    'kind',
                    'name',
                    'status',
                    'title',
                    'rawInput',
                    'args',
                ].includes(k),
        )
    )
        return;
    const input = call.rawInput;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const key = Object.hasOwn(input, 'CommandLine') ? 'CommandLine' : 'command';
    const command = input[key];
    if (typeof command !== 'string' || !limitedCommand(command, root, root)) return;
    for (const args of call.args === undefined ? [input] : [input, call.args]) {
        if (!args || args[key] !== command) return;
        for (const [k, v] of Object.entries(args)) {
            if (
                k === key ||
                (k === 'WaitMsBeforeAsync' && Number.isSafeInteger(v)) ||
                (['description', 'toolSummary'].includes(k) && typeof v === 'string') ||
                (['Cwd', 'cwd'].includes(k) && v === root)
            )
                continue;
            return;
        }
    }
    return command;
}

function unsafeExternalMode(r: Run, session: Session) {
    const access = session.options.get('mode');
    return (
        r.thread.externalOrigin &&
        r.options.permission === 'ask' &&
        (!r.options.mode || r.options.mode === 'default') &&
        (access
            ? access.currentValue !== 'default'
            : !!session.unlistedMode && session.unlistedMode !== 'default')
    );
}

function ordinaryChat(r: Run, session: Session) {
    const t = r.thread;
    return (
        r.island.provider === 'acp' &&
        !t.task &&
        !t.assignment &&
        !t.role &&
        !t.council &&
        !t.workerAccess &&
        !t.delegatedFrom &&
        !t.archivedAt &&
        !t.relayTo &&
        !r.cancel &&
        !r.n.ended &&
        !r.backgroundAuto &&
        r.options.permission === 'ask' &&
        t.options?.permission === 'ask' &&
        (!r.options.mode || r.options.mode === 'default') &&
        (session.options.get('mode')?.currentValue ?? 'default') === 'default'
    );
}
export function modelForDsh(saved: string, choices: Option['options'], current?: string) {
    return saved || choices.find(m => m.group === 'deepseek-account')?.value || current || '';
}
export function optionId(options: any[], d: Decision) {
    const o = options.find(
        x => x?.kind === { allow: 'allow_once', deny: 'reject_once', session: 'allow_always' }[d],
    );
    if (!o) throw new MessageError(msg('provider.noMatchingApprovalOption'));
    return o.optionId;
}
export class Acp implements ProviderAdapter {
    forget(id: string) {
        for (const [sid, owner] of this.owners)
            if (owner === id) {
                this.sessions.get(sid)?.reading?.abort();
                this.sessions.delete(sid);
                this.owners.delete(sid);
            }
    }

    wire?: Wire;
    private ready?: Promise<any>;
    private caps: any;
    private version?: string;
    private grokState?: unknown;
    private sessions = new Map<string, Session>();
    private owners = new Map<string, string>();
    // Session setup (including resume/load) can announce selectors before the RPC returns.
    private earlyUpdates = new Map<string, { seq: number; message: any }[]>();
    private updateSeq = 0;
    private blocked = new Set<string>();
    private runs = new Map<string, Run>();
    private turns = new Map<Run, AcpTurn>();
    private pending = new Map<Run, Map<string, Pending>>();
    // dsh can send only the tool id on request_permission. Never reuse a
    // previous turn's tool or rehabilitate a contradictory update.
    private commands = new Map<Run, Map<string, string | null>>();
    private observeCommand(r: Run, call: any) {
        const commands = this.commands.get(r),
            id = call?.toolCallId;
        if (!commands || typeof id !== 'string') return;
        const old = commands.get(id);
        if (old === null) return;
        if (
            old &&
            Object.keys(call).every(k => ['toolCallId', 'sessionUpdate', 'status'].includes(k)) &&
            (call.status === undefined || ['pending', 'in_progress'].includes(call.status))
        )
            return old;
        const command = limitedAcpCommand(call, r.cwd);
        const verified = command && (!old || old === command) ? command : null;
        commands.set(id, verified);
        return verified;
    }
    menuFor(id: string, sid: string | undefined, picker: boolean) {
        if (!sid || !this.alive() || this.owners.get(sid) !== id) return;
        const s = this.sessions.get(sid);
        if (!s) return;
        const menu =
            (picker ? s.discovery : undefined) ?? s.menu ?? s.catalog(this.version, this.info.images);
        // A version-matched directory can contribute a picker candidate, never
        // overwrite an actual control, a rejected route, or an automatic run.
        const catalog = picker && this.catalogRows?.();
        if (!catalog || !catalog.length) return menu;
        const candidates = new Map(catalog.map(m => [m.model, m]));
        return {
            ...menu,
            models: menu.models.map(row => {
                const e = row.capabilities?.effort;
                const match = candidates.get(row.model);
                if (
                    row.agentId !== 'opencode' ||
                    row.acpCatalog ||
                    row.efforts.length ||
                    e?.state !== 'unknown' ||
                    e.reason ||
                    e.source ||
                    match?.agentId !== row.agentId ||
                    !this.version ||
                    match.acpCatalogVersion !== this.version ||
                    !lastKnownEfforts({ provider: 'acp', preset: 'opencode' }, match).length
                )
                    return row;
                return {
                    ...row,
                    acpCatalog: true as const,
                    efforts: match.efforts,
                    capabilities: { ...row.capabilities, effort: match.capabilities?.effort },
                };
            }),
        };
    }
    // Never use the last publisher on an island as another open thread's selector.
    get sessionMenus(): [string, AcpInfo][] {
        if (!this.alive()) return [];
        const menus: [string, AcpInfo][] = [];
        for (const [sid, owner] of this.owners) {
            const menu = this.menuFor(owner, sid, true);
            if (menu) menus.push([owner, menu]);
        }
        return menus;
    }
    // ACP session/options describes a catalog, not this session. Never resume,
    // change a live selector or attach the project just to open a picker.
    async refreshMenu(
        id: string,
        sid: string,
        model: string,
        read: (signal: AbortSignal) => Promise<AcpInfo & { grokState?: unknown }>,
    ) {
        const s = this.sessions.get(sid);
        const field = s?.options.get('model');
        if (
            !s?.menu ||
            !field ||
            (field.legacy && s.menu.models.find(m => m.model === model)?.agentId !== 'grok') ||
            !s.offersModel(model) ||
            this.owners.get(sid) !== id ||
            this.runs.has(id) ||
            this.blocked.has(sid) ||
            !this.alive()
        )
            return false;
        const menu = s.menu;
        const row = menu.models.find(m => m.model === model);
        if (!row) return false;
        s.reading?.abort();
        const ctl = (s.reading = new AbortController());
        const timer = setTimeout(() => ctl.abort(), 60000);
        // Keep other selections and the last real menu visible across a failed
        // refresh. Invalidate the target as a grant until this read succeeds.
        if (s.discovery) {
            s.discovery = {
                ...s.discovery,
                models: s.discovery.models.map(m => {
                    if (m.model !== model) return m;
                    const observed = m.capabilities?.effort;
                    if (!m.acpCatalog || !m.efforts.length || !observed) return row;
                    return {
                        ...m,
                        capabilities: { ...m.capabilities, effort: { ...observed, state: 'stale' } },
                    };
                }),
            };
        }
        delete s.grokDiscovery;
        this.h.serverChanged?.();
        try {
            const catalog = await read(ctl.signal).catch(error => {
                if (ctl.signal.aborted) return;
                throw error;
            });
            if (
                !catalog ||
                s.reading !== ctl ||
                s.menu !== menu ||
                this.sessions.get(sid) !== s ||
                this.owners.get(sid) !== id ||
                this.runs.has(id) ||
                !this.alive()
            )
                return false;
            const match = catalog.models.find(m => m.model === model && m.agentId === row.agentId);
            if (ctl.signal.aborted || !match || (this.version && catalog.version !== this.version))
                return false;
            if (match.capabilities?.effort?.state === 'failed') throw Error(tr('models.failed'));
            // A partial answer cannot withdraw a live selector or its last successful read.
            const held = s.discovery?.models.find(m => m.model === model);
            if (
                !match.capabilities?.effort?.source ||
                (match.capabilities.effort.state === 'unknown' &&
                    (row.efforts.length || (held?.efforts.length && !match.capabilities.effort.reason)))
            )
                return false;
            // A new directory may narrow the live session's menu but cannot unlock a plan restriction.
            if (
                row.agentId === 'grok' &&
                match.efforts.length &&
                (row.capabilities?.effort?.state === 'unsupported' ||
                    row.capabilities?.effort?.reason ||
                    (row.efforts.length && match.efforts.some(level => !row.efforts.includes(level))))
            )
                return false;
            const also =
                row.agentId === 'opencode' && match.capabilities.effort.state === 'unsupported'
                    ? new Map(
                          catalog.models
                              .filter(
                                  c =>
                                      c.agentId === 'opencode' &&
                                      modelEfforts({ provider: 'acp', preset: 'opencode' }, c).length,
                              )
                              .map(c => [c.model, c]),
                      )
                    : undefined;
            s.grokDiscovery = catalog.grokState;
            s.discovery = {
                ...menu,
                models: (s.discovery ?? menu).models.map(m => {
                    const found =
                        m.model === model
                            ? match
                            : m.capabilities?.effort?.source
                              ? undefined
                              : also?.get(m.model);
                    if (!found) return m;
                    return {
                        ...m,
                        acpCatalog: true as const,
                        efforts: found.efforts,
                        defaultEffort:
                            m.defaultEffort && found.efforts.includes(m.defaultEffort)
                                ? m.defaultEffort
                                : undefined,
                        capabilities: { ...m.capabilities, effort: found.capabilities?.effort },
                    };
                }),
            };
            return true;
        } finally {
            clearTimeout(timer);
            if (s.reading === ctl) delete s.reading;
        }
    }
    get commandThreads() {
        return Array.from(this.sessions.values()).flatMap(s => s.commandThread ?? []);
    }
    revokeCommands(thread: string) {
        for (const session of this.sessions.values())
            if (session.commandThread === thread) delete session.commandThread;
    }
    grantCommands(r: Run, ticket: string) {
        const sid = r.thread.remote,
            session = sid && this.sessions.get(sid);
        if (
            !sid ||
            !session ||
            this.owners.get(sid) !== r.thread.id ||
            !ordinaryChat(r, session) ||
            !this.alive() ||
            this.runs.get(r.thread.id) !== r
        )
            return false;
        for (const [id, pending] of this.pending.get(r) ?? []) {
            if (pending.ticket !== ticket || !this.commands.get(r)?.get(pending.toolId)) continue;
            const answer = r.approvals.get(id);
            if (!answer?.command) return false;
            answer('allow');
            session.commandThread = r.thread.id;
            return true;
        }
        return false;
    }
    private timers = new Map<Run, ReturnType<typeof setTimeout>>();
    private retiring = false;
    constructor(
        private h: Hooks,
        private publish: (info: AcpInfo) => void,
        private info: AcpInfo,
        private catalogRows?: () => AcpInfo['models'] | undefined,
    ) {}
    alive() {
        return !this.retiring && (!this.wire || this.wire.checkAlive());
    }
    close() {
        this.retiring = true;
        for (const session of this.sessions.values()) delete session.commandThread;
        for (const session of this.sessions.values()) session.reading?.abort();
        this.wire?.close();
    }
    private connect(r: Run) {
        if (!this.ready) {
            const id = r.thread.id,
                island = r.island.id;
            this.wire = new Wire(
                r.island,
                r.island.args,
                r.cwd,
                id,
                (owner, dir, m) => {
                    const sid = m?.params?.sessionId;
                    if (
                        dir === 'in' &&
                        m?.method === 'session/update' &&
                        ['available_commands_update', 'config_option_update', 'current_mode_update'].includes(
                            m.params?.update?.sessionUpdate,
                        ) &&
                        typeof sid === 'string' &&
                        !this.sessions.has(sid)
                    ) {
                        // Wire falls back to its first thread for unbound notifications. Never put
                        // discovery from another session there; wait for the setup reply.
                        const pending = this.earlyUpdates.get(sid) ?? [];
                        if (
                            pending.length ||
                            this.owners.has(sid) ||
                            this.earlyUpdates.size < this.runs.size
                        ) {
                            pending.push({ seq: ++this.updateSeq, message: m });
                            this.earlyUpdates.set(sid, pending);
                        }
                        return;
                    }
                    this.h.raw(owner, dir, m);
                },
                m => this.owners.get(m.params?.sessionId),
                m => this.message(m, island),
                why => {
                    for (const session of this.sessions.values()) delete session.commandThread;
                    for (const run of this.runs.values()) run.n.end('failed', why, 'crash');
                    this.h.serverChanged?.();
                },
                fake() ? /\[\[fake:(auth|old|bad-level)\]\]/.exec(r.text)?.[1] : undefined,
            );
            this.ready = this.wire
                .rpc(id, 'initialize', acpTurnInitialize)
                .then(async v => {
                    if (v.protocolVersion !== 1) {
                        this.close();
                        throw Object.assign(
                            new MessageError(
                                msg('provider.unsupportedAgentAcpVersionValue1', {
                                    value1: v.protocolVersion,
                                }),
                            ),
                            { category: 'protocol' },
                        );
                    }
                    this.caps = v.agentCapabilities || {};
                    // Discovery owns the optional directory RPC. Never add a probe to a plain send.
                    if (r.island.preset === 'grok') this.grokState = await grokModelState(v, undefined, true);
                    if (this.retiring) return;
                    this.version = acpVersion(r.island, v);
                    // A handshake alone cannot revive a withdrawn menu, or attest
                    // to selectors cached for a different version of the server.
                    const changed = !!this.info.version && this.info.version !== this.version;
                    const capabilities = acpFeatures(this.caps);
                    if (changed)
                        capabilities.model = { state: 'stale', source: 'acp-config', at: Date.now() };
                    else if (this.info.capabilities?.model?.state === 'stale')
                        capabilities.model = this.info.capabilities.model;
                    this.publish(
                        (this.info = {
                            ...this.info,
                            ...(changed ? { models: [], modes: [], defaults: {} } : {}),
                            version: this.version,
                            capabilities,
                            images: this.caps.promptCapabilities?.image === true,
                            sessionCapabilities: acpCapabilities(this.caps),
                        }),
                    );
                })
                .catch(e => {
                    if (!this.retiring) this.close();
                    throw e;
                });
        }
        return this.ready;
    }
    private config(s: Session, v: any) {
        if (s.update(v)) {
            s.reading?.abort();
            delete s.discovery;
            delete s.grokDiscovery;
            const info = (s.menu = s.catalog(this.version, this.info.images));
            const capabilities = { ...this.info.capabilities };
            if (info.models.length) delete capabilities.model;
            else if (
                this.info.models.length &&
                (v?.sessionUpdate === 'config_option_update' ||
                    Array.isArray(v?.configOptions) ||
                    Array.isArray(v?.models?.availableModels))
            )
                capabilities.model = { state: 'stale', source: 'acp-config', at: Date.now() };
            this.publish(
                (this.info = {
                    ...info,
                    capabilities,
                    sessionCapabilities: this.info.sessionCapabilities,
                }),
            );
        }
        // A peer can report an access change even without offering a selector to restore it.
        if (s.options.has('mode')) delete s.unlistedMode;
        else if (v?.sessionUpdate === 'current_mode_update') s.unlistedMode = v.currentModeId;
        if (s.commandThread && (s.options.get('mode')?.currentValue ?? 'default') !== 'default') {
            delete s.commandThread;
            this.h.serverChanged?.();
        }
    }
    private async setOption(id: string, sid: string, s: Session, o: Option, value: string) {
        // A notification in the same stdout chunk may already have superseded the RPC
        // response by the time await resumes. Never roll it back to an older menu.
        const sentAt = s.revision;
        let atReply: number | undefined;
        const result = await this.wire!.rpc(id, ...optionRequest(sid, o, value), () => {
            atReply = s.revision;
        });
        if (
            (result?.sessionId !== undefined && result.sessionId !== sid) ||
            this.retiring ||
            this.sessions.get(sid) !== s ||
            this.owners.get(sid) !== id
        )
            throw new MessageError(msg('external.mismatch'));
        s.acknowledge(o, value);
        if (sentAt === s.revision && (atReply === undefined || atReply === s.revision))
            this.config(s, result);
        // A repeated value needs fresh evidence too: an empty ACK cannot
        // turn the old selector into a successful recheck.
        const confirmed = () =>
            (o.legacy || s.options.get(o.category) !== o) &&
            s.options.get(o.category)?.currentValue === value;
        await s.settle(confirmed, 45);
        if (!confirmed()) {
            if (o.category !== 'mode') throw new MessageError(choiceError(o.category, value));
            throw new MessageError(concat(msg('provider.agentDoesNotOfferThisSetting'), o.category));
        }
    }
    private message(m: any, island: string) {
        if (this.retiring) return;
        const p = m.params || {},
            sid = p.sessionId,
            owner = this.owners.get(sid),
            r = owner ? this.runs.get(owner) : undefined;
        const reply = (result: any) => this.wire!.write(owner || this.wire!.first, { id: m.id, result });
        if (m.method === 'session/request_permission') {
            if (!r || r.thread.remote !== sid || r.cancel || r.n.ended || !this.turns.has(r)) {
                reply({ outcome: { outcome: 'cancelled' } });
                return;
            }
            const id = String(m.id);
            const tool = this.turns.get(r)!.permissionTool(p.toolCall ?? {});
            const choices = Array.isArray(p.options) ? p.options : [];
            const once = choices.find((o: any) => o?.kind === 'allow_once' && typeof o.optionId === 'string');
            const { write } = tool;
            // Turbo must not consume an assignment file decision, even if the
            // provider offers an allow_once choice. Use the normal dialog below.
            if (
                (!write || r.scopeWrite?.(write.paths, write.incomplete) === undefined) &&
                r.options.permission === 'full' &&
                (!r.thread.workerAccess || r.thread.workerAccess === 'full') &&
                once
            ) {
                r.n.emit('permission.auto', {
                    id,
                    ...fields('title', concat(msg('models.turbo'), ' · ', tool.titleMsg!)),
                    detail: tool.target,
                    params: JSON.stringify(
                        p.toolCall?.rawInput,
                        (k, v) =>
                            /api.?key|authorization|password|secret|token|cookie/i.test(k) ? '[redacted]' : v,
                        2,
                    )?.slice(0, 12000),
                });
                reply({ outcome: { outcome: 'selected', optionId: once.optionId } });
                return;
            }
            const session = this.sessions.get(sid)!;
            const verified = this.observeCommand(r, p.toolCall);
            const eligible =
                verified &&
                ordinaryChat(r, session) &&
                once?.optionId?.trim() &&
                (typeof m.id === 'string' ? !!m.id : Number.isSafeInteger(m.id)) &&
                Object.keys(p).every(k => ['sessionId', 'toolCall', 'options'].includes(k)) &&
                choices.filter((o: any) => o?.kind === 'allow_once' || o?.optionId === once.optionId)
                    .length === 1 &&
                !this.pending.get(r)!.has(id) &&
                !tool.preview &&
                !tool.fullPaths.length;
            if (eligible && session.commandThread === r.thread.id) {
                reply({ outcome: { outcome: 'selected', optionId: once.optionId } });
                this.commands.get(r)?.set(tool.id, null);
                r.n.emit('permission.auto', {
                    id,
                    by: 'chat',
                    detail: verified,
                    ...fields('title', msg('allow.chatAuto', { command: verified })),
                });
                return;
            }
            const ticket = eligible ? randomUUID() : undefined;
            this.pending.get(r)!.set(id, { rpc: m.id, ticket, toolId: tool.id });
            approval(
                r,
                id,
                verified ? msg('tool.command', { target: verified }) : tool.titleMsg!,
                '',
                d => {
                    if (d === 'deny' && write && !choices.some((o: any) => o?.kind === 'reject_once'))
                        reply({ outcome: { outcome: 'cancelled' } });
                    else reply({ outcome: { outcome: 'selected', optionId: optionId(choices, d) } });
                    this.commands.get(r)?.set(tool.id, null);
                    this.pending.get(r)?.delete(id);
                },
                r.options.permission !== 'full' && choices.some((o: any) => o?.kind === 'allow_always'),
                undefined,
                tool.preview,
                {
                    ...(write && { origin: tool.id }),
                    ...(ticket ? { acpTicket: ticket } : once ? {} : { allowUnavailable: 'yes' }),
                },
                once && tool.type === 'command' && typeof tool.target === 'string'
                    ? { command: tool.target }
                    : undefined,
                write,
            );
            return;
        }
        if (m.id !== undefined && m.method) {
            this.wire!.write(owner || this.wire!.first, {
                id: m.id,
                error: { code: -32601, message: 'Method not found' },
            });
            return;
        }
        if (m.method !== 'session/update' || this.blocked.has(sid)) return;
        // Discovery can precede the response to session/new. The wire already belongs to one island.
        if (p.update?.sessionUpdate === 'available_commands_update') {
            if (!this.retiring && Array.isArray(p.update.availableCommands))
                this.h.commands?.(island, commandList(p.update.availableCommands));
            return;
        }
        const s = this.sessions.get(sid);
        const kind = p.update?.sessionUpdate;
        const previous = kind === 'config_option_update' ? s?.selection() : undefined;
        if (s && ['config_option_update', 'current_mode_update'].includes(kind)) this.config(s, p.update);
        if (r && !r.cancel && !r.n.ended && r.thread.remote === sid && this.turns.has(r)) {
            if (s && unsafeExternalMode(r, s)) {
                void this.stop(r);
                r.n.end('failed', msg('external.unsafeMode'), 'protocol');
                return;
            }
            if (s && kind === 'config_option_update') {
                const selected = s.selection();
                if (previous?.name !== selected?.name || previous?.effort !== selected?.effort)
                    r.n.emit('model', selected ? { ...selected, source: 'acp-selection' } : { name: '' });
                const linked = nativeLink(r.thread);
                const bad =
                    linked && r.island.preset === 'dsh' && !dshAccount(s)
                        ? msg('external.chooseRoute')
                        : s.mismatch(r.options.model || linked?.actualModel, r.options.effort);
                if (bad) {
                    void this.stop(r);
                    r.n.end('failed', bad, 'model');
                    return;
                }
            }
            if (kind === 'tool_call' || kind === 'tool_call_update') this.observeCommand(r, p.update);
            // Metadata and heartbeat updates do not acknowledge a pending delivery.
            if (
                kind === 'tool_call' ||
                (['agent_message_chunk', 'agent_thought_chunk'].includes(kind) && p.update.content?.text)
            )
                r.accepted?.();
            this.turns.get(r)?.update(p.update);
        }
    }
    async send(r: Run) {
        const id = r.thread.id;
        const linked = nativeLink(r.thread);
        // Drift ends the local turn immediately. A retry must not take ownership of the
        // old session's remaining messages while its cancellation is still in flight.
        if (this.runs.get(id)?.cancel)
            return r.n.end('failed', msg('provider.waitForOtherTurnsOnThisIsland'), 'protocol');
        if (r.thread.remote) this.sessions.get(r.thread.remote)?.reading?.abort();
        this.runs.set(id, r);
        this.pending.set(r, new Map());
        this.commands.set(r, new Map());
        let stage = 'connect';
        try {
            r.n.emit('activity', {
                ...fields(
                    'label',
                    msg(r.island.preset === 'dsh' && !this.caps ? 'dsh.starting' : 'provider.connecting'),
                ),
            });
            await this.connect(r);
            if (r.cancel || r.n.ended) return;
            // ACP defaults to text only. Never rely on a cached catalog or an agent's name.
            if (r.images?.length && this.caps?.promptCapabilities?.image !== true)
                throw new MessageError(msg('attach.unsupported'));
            r.collab = await r.getMcp?.();
            if (r.cancel || r.n.ended) return;
            let sid = r.thread.remote;
            const conn = {
                cwd: fs.realpathSync.native(r.cwd),
                mcpServers: acpMcp(r.collab, this.caps?.mcpCapabilities?.http === true),
            };
            if (linked) {
                requireSession(sid && acpActions(acpCapabilities(this.caps)).resume, 'external.noResume');
                requireSession(sameFolder(conn.cwd, linked.sourceCwd), 'external.mismatch');
                requireSession(!this.owners.has(sid) || this.owners.get(sid) === id, 'external.linked');
            }
            if (sid && this.blocked.has(sid))
                throw new MessageError(msg('provider.waitForOtherTurnsOnThisIsland'));
            if (sid) requireSession(!this.owners.has(sid) || this.owners.get(sid) === id, 'external.linked');
            const mcpKey = r.collab && JSON.stringify([r.collab.token, r.collab.catalog]);
            if (!sid || !this.sessions.has(sid) || this.sessions.get(sid)?.mcpToken !== mcpKey) {
                let v: any,
                    boundary = Infinity;
                const received = () => {
                    boundary = this.updateSeq;
                };
                if (sid) {
                    stage = 'resume';
                    this.sessions.delete(sid);
                    this.earlyUpdates.delete(sid);
                    this.owners.set(sid, id);
                    const params = { sessionId: sid, ...conn };
                    try {
                        if (!this.caps?.sessionCapabilities?.resume)
                            throw new MessageError(msg('provider.reconnectionNotSupported'));
                        v = await this.wire!.rpc(id, 'session/resume', params, received);
                    } catch (e) {
                        if (linked) throw sessionError(e);
                        if (!this.caps?.loadSession) throw e;
                        this.earlyUpdates.delete(sid);
                        v = await this.wire!.rpc(id, 'session/load', params, received);
                    }
                    if (v?.sessionId !== undefined && v.sessionId !== sid)
                        throw new MessageError(msg('external.mismatch'));
                    if (linked) {
                        requireSession(v);
                        requireSession(
                            v.cwd === undefined || sameFolder(v.cwd, linked.sourceCwd),
                            'external.mismatch',
                        );
                    }
                } else {
                    v = await this.wire!.rpc(id, 'session/new', conn, received);
                    if (typeof v.sessionId !== 'string' || !v.sessionId)
                        throw new MessageError(msg('provider.missingSessionid'));
                    sid = v.sessionId as string;
                    requireSession(!this.owners.has(sid) || this.owners.get(sid) === id, 'external.linked');
                    r.thread.remote = sid;
                    this.h.save();
                }
                this.owners.set(sid, id);
                const s: Session = new AcpConfig(r.island);
                s.grokState = this.grokState;
                s.mcpToken = mcpKey;
                this.sessions.set(sid, s);
                for (const { seq, message: m } of this.earlyUpdates.get(sid) ?? []) {
                    if (seq > boundary && v) {
                        this.config(s, s.setupReply(v));
                        v = undefined;
                    }
                    this.h.raw(id, 'in', m);
                    if (
                        ['config_option_update', 'current_mode_update'].includes(
                            m.params.update.sessionUpdate,
                        )
                    )
                        this.config(s, m.params.update);
                }
                this.earlyUpdates.delete(sid);
                if (v) this.config(s, s.setupReply(v));
                if (!s.revision) this.h.serverChanged?.();
            }
            const s = this.sessions.get(sid)!;
            if (r.options.model || linked || r.island.preset === 'dsh')
                await s.settle(() => s.options.has('model'));
            if (r.cancel || r.n.ended) return;
            if (s.commandThread && !ordinaryChat(r, s)) delete s.commandThread;
            let model = r.options.model;
            const prior = linked && s.options.get('model')?.currentValue;
            if (linked) checkAcpRoute(s, r.island.preset, model);
            if (r.island.preset === 'dsh' && !linked) {
                const o = s.options.get('model');
                model = modelForDsh(model || r.island.model, o?.options ?? [], o?.currentValue);
            }
            stage = 'config';
            // Only an actual send may reselect the exact same model. Re-read the
            // live control and its ID; a directory value alone cannot pass mismatch().
            const cold =
                this.version &&
                r.acpCatalog?.acpCatalogVersion === this.version &&
                r.acpCatalog.model === (model || s.defaults.model) &&
                modelEfforts(r.island, r.acpCatalog).includes(r.options.effort)
                    ? r.acpCatalog
                    : undefined;
            // On restart a directory can justify reselecting an *offered* model, not inventing
            // a control. Only retry a missing selector, never a refusal or malformed one.
            const live = s.menu?.models.find(m => m.model === cold?.model)?.capabilities?.effort;
            const retry =
                cold &&
                live?.state === 'unknown' &&
                !live.reason &&
                !s.options.has('thought_level') &&
                !s.options.get('model')?.legacy;
            const candidate =
                s.discovery?.models.find(
                    m =>
                        m.model === (model || s.defaults.model) &&
                        m.acpCatalog &&
                        m.efforts.includes(r.options.effort),
                ) ?? (retry ? cold : undefined);
            const grokDiscovery = candidate?.agentId === 'grok' ? s.grokDiscovery : undefined;
            const grokRequest = (route: string) =>
                s.grokRequest(route, r.options.effort, grokDiscovery, cold);
            const priorMode = s.options.get('mode')?.currentValue ?? s.unlistedMode;
            let expectedModel = model;
            let expectedLevel = r.options.effort;
            for (const k of categories) {
                if (r.cancel || r.n.ended) return;
                if (k === 'thought_level' && r.options.effort) {
                    await s.settle(() => !!s.offersLevel(r.options.effort) || !!grokRequest(expectedModel));
                    if (r.cancel || r.n.ended) return;
                    const bad = s.mismatch(expectedModel);
                    if (bad) throw new MessageError(bad);
                }
                // A model switch can replace the effort and mode controls, including their IDs.
                const request = k === 'thought_level' && grokRequest(expectedModel);
                const o = request || s.options.get(k);
                const offers = (v: string) => o?.options.some(x => x.value === v);
                let value: string | undefined;
                if (k === 'model') {
                    value =
                        model || (!linked && s.offersModel(s.defaults.model) ? s.defaults.model : undefined);
                    expectedModel = value || '';
                } else if (k === 'thought_level') {
                    value = r.options.effort || s.defaultLevel();
                    expectedLevel = value || '';
                } else {
                    const fallback = r.thread.externalOrigin
                        ? o
                            ? 'default'
                            : undefined
                        : s.defaults.mode === 'turbo'
                          ? undefined
                          : s.defaults.mode;
                    value =
                        r.options.mode || (r.thread.workerAccess && offers('default') ? 'default' : fallback);
                    if (r.options.permission === 'full') {
                        // Turbo is local. Never send a synthetic 'default' mode to an unrelated ACP server.
                        value = offers('accept-edits')
                            ? 'accept-edits'
                            : offers('default')
                              ? 'default'
                              : fallback;
                        r.thread.options = r.options = { ...r.options, mode: value };
                        this.h.save();
                    }
                }
                if (!value) continue;
                if (
                    !request &&
                    k !== 'mode' &&
                    !(k === 'model' ? s.offersModel(value) : s.offersLevel(value))
                )
                    throw new MessageError(choiceError(k, value));
                const recheck =
                    candidate &&
                    (k === 'model'
                        ? candidate.model === value && !s.offersLevel(r.options.effort) && !grokRequest(value)
                        : k === 'thought_level' && candidate.model === expectedModel && !!s.discovery);
                if (value === o?.currentValue && !recheck) continue;
                if (!o || !offers(value))
                    throw new MessageError(concat(msg('provider.agentDoesNotOfferThisSetting'), k));
                await this.setOption(id, sid, s, o, value);
                // Effort and mode setters can also replace the model menu or reset a previous choice.
                const bad = s.mismatch(expectedModel, k === 'model' ? undefined : expectedLevel);
                if (bad) throw new MessageError(bad);
            }
            if (r.cancel || r.n.ended) return;
            const bad = s.mismatch(expectedModel, expectedLevel);
            if (bad) throw new MessageError(bad);
            const selected = s.options.get('model');
            if ((candidate || cold) && r.options.permission === 'ask') {
                const actual = s.options.get('mode')?.currentValue ?? s.unlistedMode;
                requireSession(
                    (actual ?? 'default') === (r.options.mode || priorMode || 'default'),
                    'external.unsafeMode',
                );
            }
            requireSession(!unsafeExternalMode(r, s), 'external.unsafeMode');
            if (linked) {
                requireSession(!prior || model || selected?.currentValue === prior, 'external.wrongModel');
                checkAcpRoute(s, r.island.preset);
                linked.actualModel = selected?.currentValue;
                this.h.save();
            }
            if (
                r.images?.length &&
                selected?.options.find(o => o.value === selected.currentValue)?.images === false
            )
                throw new MessageError(msg('attach.unsupported'));
            if (r.island.preset === 'dsh' && model && !r.options.model) {
                r.thread.options = { ...r.options, model };
                r.options = r.thread.options;
                this.h.save();
            }
            const selection = s.selection();
            if (selection) r.n.emit('model', { ...selection, source: 'acp-selection' });
            // Connected: after this the fallback label between tools is "waiting", not "connecting".
            r.n.emit('activity', { ...fields('label', msg('provider.waitingForResponse')) });
            stage = 'prompt';
            const turn = new AcpTurn(r.n, r.island.preset === 'dsh', {
                turnId: r.localTurn,
                model: () =>
                    s.options.get('model')?.currentValue || r.options.model || r.island.model || undefined,
            });
            this.turns.set(r, turn);
            // Told once per conversation, and again when the project's extra-folder list changes.
            const extra = extraNotice(r.extraDirs ?? [], r.thread.extraTold);
            if (extra) {
                if (extra.signature) r.thread.extraTold = extra.signature;
                else delete r.thread.extraTold;
                this.h.save();
            }
            r.beforePrompt?.();
            const result = await this.wire!.rpc(
                id,
                'session/prompt',
                {
                    sessionId: sid,
                    prompt: [
                        ...(extra ? [{ type: 'text', text: extra.text }] : []),
                        { type: 'text', text: r.text },
                        ...(r.images ?? []).map(({ mime, data }) => ({
                            type: 'image',
                            mimeType: mime,
                            data,
                        })),
                    ],
                },
                success => {
                    if (success && !r.cancel && !r.n.ended) {
                        // Later lines in this same read belong to the idle session, not this prompt.
                        this.turns.delete(r);
                        r.accepted?.();
                    }
                },
            );
            turn.finish(r.cancel ? { ...result, stopReason: 'cancelled' } : result);
        } catch (e) {
            if (!r.n.ended && !r.cancel) {
                const err = e as Error & {
                    code?: number;
                    category?: string;
                };
                const cause =
                    err instanceof MessageError &&
                    ['provider.acpModel', 'provider.acpEffort'].includes(err.messageMsg.code)
                        ? 'model'
                        : category(errorValue(err));
                if (cause === 'proxy') r.n.end('failed', errorValue(err), cause);
                else if (
                    r.island.preset === 'dsh' &&
                    (/no API key for provider route|authentication required/i.test(err.message) ||
                        err.code === -32000)
                )
                    r.n.end('failed', msg('dsh.auth'), 'auth', undefined, false, msg('dsh.auth'));
                else if (err.code === -32000 || cause === 'auth')
                    r.n.end(
                        'failed',
                        !isAgy(r.island)
                            ? msg('agents.acpLogin', {
                                  name:
                                      agentFor(r.island.preset)?.loginCommand ||
                                      agentFor(r.island.preset)?.bin ||
                                      r.island.name,
                              })
                            : msg('provider.antigravityIsNotSignedInRunAgy'),
                        'auth',
                    );
                // 撞額度的訊息規則未驗證（僅有假供應者案例）。
                else if (stage === 'prompt' && cause === 'limit') r.n.end('limit', err.message, 'limit');
                else if (stage === 'resume') {
                    r.n.emit('error', {
                        category: 'protocol',
                        ...fields(
                            'message',
                            concat(msg('provider.cannotStartATurnInTheOriginal'), errorValue(err)),
                        ),
                        resume: true,
                    });
                    r.n.end('failed');
                } else r.n.end('failed', errorValue(err), err.category || cause);
            }
        } finally {
            if (r.cancel && !r.n.ended) r.n.end('interrupted');
            this.clean(r);
        }
    }
    private clean(r: Run) {
        this.turns.get(r)?.close(r.cancel ? 'stopped' : 'lost');
        clearTimeout(this.timers.get(r));
        this.timers.delete(r);
        this.turns.delete(r);
        this.pending.delete(r);
        this.commands.delete(r);
        if (this.runs.get(r.thread.id) === r) this.runs.delete(r.thread.id);
        if (!this.runs.size) this.earlyUpdates.clear();
        if (this.blocked.size && !this.runs.size && !this.retiring) this.close();
    }
    async stop(r: Run) {
        if (r.cancel || r.n.ended) return;
        r.cancel = true;
        const sid = r.thread.remote;
        if (sid && this.sessions.has(sid) && (!nativeLink(r.thread) || this.turns.has(r)))
            this.wire?.write(r.thread.id, { method: 'session/cancel', params: { sessionId: sid } });
        for (const [id, { rpc: raw }] of this.pending.get(r) || []) {
            this.wire!.write(r.thread.id, { id: raw, result: { outcome: { outcome: 'cancelled' } } });
            r.approvals.delete(id);
            r.n.emit('approval.resolved', { id, decision: 'deny', by: 'auto' });
        }
        this.pending.get(r)?.clear();
        this.timers.set(
            r,
            setTimeout(
                () => {
                    if (!this.timers.has(r)) return;
                    if (sid) this.blocked.add(sid);
                    r.n.end(
                        'interrupted',
                        undefined,
                        undefined,
                        undefined,
                        false,
                        msg('provider.agentDidNotAcknowledgeCancellation'),
                    );
                    this.clean(r);
                    if (!this.runs.size && !this.retiring) this.close();
                },
                fake() ? Math.max(10, (Number(process.env.COOPLAND_MINUTE_MS) || 60000) / 4) : 15000,
            ),
        );
    }
}
