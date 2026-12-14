import { acpMcp } from '../collab-mcp';
import { isAgy } from '../../shared/agents';
import { agentFor } from '../../shared/agents';
import { version } from '../../../package.json';
import { tr, msg, fields, concat, errorValue, MessageError } from '../../shared/i18n';
import fs from 'node:fs';
import { Wire, fake } from './wire';
import { approval, commandList, type Run, type Hooks, type ProviderAdapter } from './types';
import { AcpTurn } from './acp-turn';
import { plainModel } from '../../shared/model-name';
import { extraNotice } from '../../shared/extra';
import type { AcpInfo, Decision } from '../../shared/types';
type Option = {
    id: string;
    category: string;
    currentValue: string;
    options: {
        group?: string;
        groupName?: string;
        value: string;
        name: string;
        description?: string;
    }[];
};
type Session = {
    dsh?: boolean;
    mcpToken?: string;
    options: Option[];
    defaults?: Record<string, string>;
    combos?: {
        modelId: string;
    }[];
};
const categories = ['model', 'thought_level', 'mode'] as const;
const field = (s: Session, k: string) => s.options.find(o => o.category === k);
export function modelForDsh(saved: string, choices: Option['options'], current?: string) {
    return saved || choices.find(m => m.group === 'deepseek-account')?.value || current || '';
}
export function optionId(options: any[], d: Decision) {
    const o = options.find(
        x => x.kind === { allow: 'allow_once', deny: 'reject_once', session: 'allow_always' }[d],
    );
    if (!o) throw new MessageError(msg('provider.noMatchingApprovalOption'));
    return o.optionId;
}
export class Acp implements ProviderAdapter {
    forget(id: string) {
        for (const [sid, owner] of this.owners)
            if (owner === id) {
                this.sessions.delete(sid);
                this.owners.delete(sid);
            }
    }

    wire?: Wire;
    private ready?: Promise<any>;
    private caps: any;
    private version?: string;
    private sessions = new Map<string, Session>();
    private owners = new Map<string, string>();
    // A new session can announce commands before its id is bound to a local thread.
    private earlyCommands = new Map<string, any[]>();
    private blocked = new Set<string>();
    private runs = new Map<string, Run>();
    private turns = new Map<Run, AcpTurn>();
    private pending = new Map<Run, Map<string, string | number>>();
    private timers = new Map<Run, ReturnType<typeof setTimeout>>();
    private retiring = false;
    constructor(
        private h: Hooks,
        private publish: (info: AcpInfo) => void,
        private info: AcpInfo,
    ) {}
    alive() {
        return !this.retiring && (!this.wire || this.wire.checkAlive());
    }
    close() {
        this.retiring = true;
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
                        m.params?.update?.sessionUpdate === 'available_commands_update' &&
                        typeof sid === 'string' &&
                        !this.owners.has(sid)
                    ) {
                        // Wire falls back to its first thread for unbound notifications. Never put
                        // discovery from another session there; wait for the session/new reply.
                        const pending = this.earlyCommands.get(sid) ?? [];
                        if (pending.length || this.earlyCommands.size < this.runs.size) {
                            pending.push(m);
                            this.earlyCommands.set(sid, pending);
                        }
                        return;
                    }
                    this.h.raw(owner, dir, m);
                },
                m => this.owners.get(m.params?.sessionId),
                m => this.message(m, island),
                why => {
                    for (const run of this.runs.values()) run.n.end('failed', why, 'crash');
                    this.h.serverChanged?.();
                },
                fake() ? /\[\[fake:(auth|old|bad-level)\]\]/.exec(r.text)?.[1] : undefined,
            );
            this.ready = this.wire
                .rpc(id, 'initialize', {
                    protocolVersion: 1,
                    clientInfo: { name: 'coopland', title: 'CoopLand', version },
                    clientCapabilities: {
                        fs: { readTextFile: false, writeTextFile: false },
                        terminal: false,
                    },
                })
                .then(v => {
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
                    this.version = v.agentInfo?.version;
                    this.publish((this.info = { ...this.info, version: this.version }));
                })
                .catch(e => {
                    if (!this.retiring) this.close();
                    throw e;
                });
        }
        return this.ready;
    }
    private config(s: Session, v: any) {
        if (!Array.isArray(v.configOptions)) return;
        // ACP select options may be grouped, and non-select controls need not have options at all.
        s.options = v.configOptions
            .filter((o: any) => o && categories.includes(o.category) && Array.isArray(o.options))
            .map((o: any) => ({
                ...o,
                options: o.options
                    .flatMap((item: any) =>
                        Array.isArray(item?.options)
                            ? item.options.map((child: any) => ({
                                  ...child,
                                  group: item.group,
                                  groupName: item.name,
                              }))
                            : [item],
                    )
                    .filter((item: any) => typeof item?.value === 'string' && typeof item.name === 'string'),
            }));
        if (v.models) s.combos = v.models.availableModels;
        s.defaults ??= Object.fromEntries(s.options.map(o => [o.category, o.currentValue]));
        const model = field(s, 'model'),
            levels = field(s, 'thought_level')?.options.map(o => o.value) || [];
        const defaults = { ...this.info.defaults };
        for (const k of categories)
            if (defaults[k] === undefined && field(s, k)) defaults[k] = field(s, k)!.currentValue;
        this.info = {
            defaults,
            version: this.version,
            tier: v._meta?.antigravity?.tier?.name ?? this.info.tier,
            modes: field(s, 'mode')?.options.map(({ value, name }) => ({ value, name })) || [],
            models: (model?.options || []).map(o => ({
                model: o.value,
                name: o.name,
                description: o.description,
                group: o.group,
                groupName: o.groupName,
                default: o.value === defaults.model,
                ...(o.value === defaults.model && defaults.thought_level
                    ? { defaultEffort: defaults.thought_level }
                    : {}),
                efforts: s.combos
                    ? ['low', 'medium', 'high', 'xhigh'].filter(e =>
                          s.combos!.some(c => c.modelId === o.value + '-' + e),
                      )
                    : s.dsh || o.value === model?.currentValue
                      ? levels
                      : [],
            })),
        };
        this.publish(this.info);
    }
    private message(m: any, island: string) {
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
            const tool = this.turns.get(r)!.permissionTool(p.toolCall);
            const choices = Array.isArray(p.options) ? p.options : [];
            const once = choices.find((o: any) => o.kind === 'allow_once' && typeof o.optionId === 'string');
            if (
                r.options.permission === 'full' &&
                (!r.thread.workerAccess || r.thread.workerAccess === 'full') &&
                once
            ) {
                r.n.emit('permission.auto', {
                    id,
                    ...fields('title', tool.titleMsg!),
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
            this.pending.get(r)!.set(id, m.id);
            approval(
                r,
                id,
                tool.titleMsg!,
                '',
                d => {
                    reply({ outcome: { outcome: 'selected', optionId: optionId(choices, d) } });
                    this.pending.get(r)?.delete(id);
                },
                r.options.permission !== 'full' && choices.some((o: any) => o.kind === 'allow_always'),
                undefined,
                tool.preview,
                once ? {} : { allowUnavailable: 'yes' },
                once && tool.type === 'command' && typeof tool.target === 'string'
                    ? { command: tool.target }
                    : undefined,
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
        if (s && p.update?.sessionUpdate === 'config_option_update') this.config(s, p.update);
        if (r && this.turns.has(r)) {
            r.accepted?.();
            this.turns.get(r)?.update(p.update);
        }
    }
    async send(r: Run) {
        const id = r.thread.id;
        this.runs.set(id, r);
        this.pending.set(r, new Map());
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
            r.collab = await r.getMcp?.();
            if (r.cancel || r.n.ended) return;
            let sid = r.thread.remote;
            const conn = {
                cwd: fs.realpathSync.native(r.cwd),
                mcpServers: acpMcp(r.collab, this.caps?.mcpCapabilities?.http === true),
            };
            if (sid && this.blocked.has(sid))
                throw new MessageError(msg('provider.waitForOtherTurnsOnThisIsland'));
            if (!sid || !this.sessions.has(sid) || this.sessions.get(sid)?.mcpToken !== r.collab?.token) {
                let v: any;
                if (sid) {
                    stage = 'resume';
                    this.owners.set(sid, id);
                    const params = { sessionId: sid, ...conn };
                    try {
                        if (!this.caps?.sessionCapabilities?.resume)
                            throw new MessageError(msg('provider.reconnectionNotSupported'));
                        v = await this.wire!.rpc(id, 'session/resume', params);
                    } catch (e) {
                        if (!this.caps?.loadSession) throw e;
                        v = await this.wire!.rpc(id, 'session/load', params);
                    }
                } else {
                    v = await this.wire!.rpc(id, 'session/new', conn);
                    if (typeof v.sessionId !== 'string' || !v.sessionId)
                        throw new MessageError(msg('provider.missingSessionid'));
                    sid = v.sessionId as string;
                    r.thread.remote = sid;
                    this.h.save();
                }
                this.owners.set(sid, id);
                for (const m of this.earlyCommands.get(sid) ?? []) this.h.raw(id, 'in', m);
                this.earlyCommands.delete(sid);
                const s: Session = { dsh: r.island.preset === 'dsh', mcpToken: r.collab?.token, options: [] };
                this.sessions.set(sid, s);
                this.config(s, v);
            }
            const s = this.sessions.get(sid)!;
            if (r.options.permission === 'full') {
                const mode = field(s, 'mode')?.options.some(o => o.value === 'accept-edits')
                    ? 'accept-edits'
                    : 'default';
                r.thread.options = r.options = { ...r.options, mode };
                this.h.save();
            }
            let model = r.options.model;
            if (r.island.preset === 'dsh') {
                const o = field(s, 'model');
                model = modelForDsh(model || r.island.model, o?.options ?? [], o?.currentValue);
            }
            stage = 'config';
            for (const [idx, k] of categories.entries()) {
                if (r.cancel || r.n.ended) return;
                const value = [
                        model || s.defaults?.model,
                        r.options.effort ||
                            (model &&
                            s.combos &&
                            !s.combos.some(c => c.modelId === model + '-' + s.defaults?.thought_level)
                                ? undefined
                                : s.defaults?.thought_level),
                        (!field(s, 'mode') && r.options.permission === 'full' ? undefined : r.options.mode) ||
                            (r.thread.workerAccess &&
                            field(s, 'mode')?.options.some(x => x.value === 'default')
                                ? 'default'
                                : s.defaults?.mode),
                    ][idx],
                    o = field(s, k);
                if (!value || value === o?.currentValue) continue;
                if (!o) throw new MessageError(concat(msg('provider.agentDoesNotOfferThisSetting'), k));
                this.config(
                    s,
                    await this.wire!.rpc(id, 'session/set_config_option', {
                        sessionId: sid,
                        configId: o.id,
                        value,
                    }),
                );
            }
            if (r.cancel || r.n.ended) return;
            if (r.island.preset === 'dsh' && model && !r.options.model) {
                r.thread.options = { ...r.options, model };
                r.options = r.thread.options;
                this.h.save();
            }
            r.n.emit('model', { name: plainModel(field(s, 'model')?.currentValue || r.options.model) ?? '' });
            // Connected: after this the fallback label between tools is "waiting", not "connecting".
            r.n.emit('activity', { ...fields('label', msg('provider.waitingForResponse')) });
            stage = 'prompt';
            const turn = new AcpTurn(r.n, r.island.preset === 'dsh', {
                turnId: r.localTurn,
                model: () =>
                    field(s, 'model')?.currentValue || r.options.model || r.island.model || undefined,
            });
            this.turns.set(r, turn);
            // Told once per conversation, and again when the project's extra-folder list changes.
            const extra = extraNotice(r.extraDirs ?? [], r.thread.extraTold);
            if (extra) {
                if (extra.signature) r.thread.extraTold = extra.signature;
                else delete r.thread.extraTold;
                this.h.save();
            }
            const result = await this.wire!.rpc(
                id,
                'session/prompt',
                {
                    sessionId: sid,
                    prompt: [
                        ...(extra ? [{ type: 'text', text: extra.text }] : []),
                        { type: 'text', text: r.text },
                    ],
                },
                () => r.accepted?.(),
            );
            turn.finish(result);
        } catch (e) {
            if (!r.n.ended) {
                const err = e as Error & {
                    code?: number;
                    category?: string;
                };
                if (
                    r.island.preset === 'dsh' &&
                    (/no API key for provider route|authentication required/i.test(err.message) ||
                        err.code === -32000)
                )
                    r.n.end('failed', msg('dsh.auth'), 'auth', undefined, false, msg('dsh.auth'));
                else if (err.code === -32000 || /Authentication required/i.test(err.message))
                    r.n.end(
                        'failed',
                        !isAgy(r.island)
                            ? msg('agents.acpLogin', {
                                  name: agentFor(r.island.preset)?.bin || r.island.name,
                              })
                            : msg('provider.antigravityIsNotSignedInRunAgy'),
                        'auth',
                    );
                // 撞額度的訊息規則未驗證（僅有假供應者案例）。
                else if (
                    stage === 'prompt' &&
                    /quota|rate limit|RESOURCE_EXHAUSTED|exhausted|credits/i.test(err.message)
                )
                    r.n.end('limit', err.message, 'limit');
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
                } else r.n.end('failed', errorValue(err), err.category || 'other');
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
        if (this.runs.get(r.thread.id) === r) this.runs.delete(r.thread.id);
        if (!this.runs.size) this.earlyCommands.clear();
        if (this.blocked.size && !this.runs.size && !this.retiring) this.close();
    }
    async stop(r: Run) {
        if (r.cancel || r.n.ended) return;
        r.cancel = true;
        const sid = r.thread.remote;
        if (sid && this.sessions.has(sid))
            this.wire?.write(r.thread.id, { method: 'session/cancel', params: { sessionId: sid } });
        for (const [id, raw] of this.pending.get(r) || []) {
            this.wire!.write(r.thread.id, { id: raw, result: { outcome: { outcome: 'cancelled' } } });
            r.approvals.delete(id);
            r.n.emit('approval.resolved', { id, decision: 'deny', by: 'auto' });
        }
        this.pending.get(r)?.clear();
        this.timers.set(
            r,
            setTimeout(
                () => {
                    if (r.n.ended) return;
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
