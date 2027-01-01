import type { AcpInfo, Island, ModelList } from '../shared/types';
import { capabilityAgent, isAgy, allowedLevel } from '../shared/agents';
import { claudeName } from '../shared/model-name';
import { agyGroup } from '../shared/quota';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { command, Wire } from './providers/wire';
import { AcpConfig, acpFeatures, acpInitialize, acpVersion, optionRequest } from './providers/acp-config';
import { grokModelState, grokModels } from './providers/grok-effort';
import { probeOpenCodeRoutes } from './providers/opencode-effort';
import { imageModalities } from './providers/image-input';
import { version } from '../../package.json';
export type Models = ModelList;
export function claudeModels(rows: any): Models {
    if (!Array.isArray(rows)) return [];
    return rows
        .filter(m => typeof m?.value === 'string' && m.value)
        .map(m => {
            const def = m.value === 'default',
                alias =
                    def &&
                    rows.find(
                        a =>
                            a?.value !== 'default' && m.resolvedModel && a?.resolvedModel === m.resolvedModel,
                    );
            const resolved =
                typeof m.resolvedModel === 'string' && /^[\w.\[\]:\/-]{1,150}$/.test(m.resolvedModel)
                    ? m.resolvedModel
                    : undefined;
            const model = def && resolved ? resolved : m.value;
            const levels = m.supportedEffortLevels ?? (alias && alias.supportedEffortLevels);
            const denied =
                m.supportsEffort === false ||
                (m.supportsEffort === undefined && alias && alias.supportsEffort === false);
            const efforts =
                !denied && Array.isArray(levels)
                    ? levels.filter((e: string) => allowedLevel({ provider: 'claude' }, e))
                    : [];
            return {
                agentId: 'claude',
                capabilities: {
                    effort: {
                        source: 'claude-initialize',
                        ...(!denied &&
                            Array.isArray(levels) &&
                            levels.length &&
                            !efforts.length && { reason: 'unrecognized' as const }),
                        state: efforts.length
                            ? 'available'
                            : denied || (Array.isArray(levels) && !levels.length)
                              ? 'unsupported'
                              : 'unknown',
                    },
                },
                model,
                ...(resolved && { resolvedModel: resolved }),
                name: claudeName(model, alias?.displayName || m.displayName, resolved),
                description: m.description,
                default: def,
                ...imageModalities(m.inputModalities ?? alias?.inputModalities),
                efforts,
                defaultEffort: efforts.includes(m.defaultEffort) ? m.defaultEffort : undefined,
            };
        });
}
export function agyGroupInfo(row: Models[number]) {
    const group = row.group || agyGroup(row.model);
    const groupName =
        row.groupName || (group === '3p' ? 'Claude' : group === 'gemini' ? 'Gemini' : undefined);
    return { ...row, group, groupName };
}
export function agyModels(text: string): Models {
    const models = new Map<string, Models[number]>();
    for (const line of text.split(/\r?\n/)) {
        const match = /^([a-z0-9][a-z0-9._-]*)\t([^\t]+)$/.exec(line.trim());
        if (!match) continue;
        const [, id, name] = match,
            effort = /-(low|medium|high|xhigh)$/.exec(id)?.[1],
            model = effort ? id.slice(0, -effort.length - 1) : id;
        const row = models.get(model) ?? {
            model,
            name: effort ? name.replace(/\s*\((low|medium|high|xhigh)\)$/i, '') : name,
            efforts: [],
            default: false,
        };
        if (effort && !row.efforts.includes(effort)) row.efforts.push(effort);
        models.set(model, row);
    }
    return [...models.values()].map(row => ({
        ...agyGroupInfo(row),
        capabilities: {
            effort: { source: 'agy-models', state: row.efforts.length ? 'available' : 'unknown' },
        },
    }));
}
// Only a fresh CLI response owns the island matrix. Session defaults may describe
// matching rows, but a previous conversation cannot restore removed IDs or levels.
export function mergeAgy(cli: Models, session: Models): Models {
    const defaults = new Map(session.map(m => [m.model, m]));
    return cli.map(row => {
        const m = defaults.get(row.model);
        if (!m || (m.agentId && m.agentId !== row.agentId)) return row;
        return {
            ...row,
            ...(m.description && { description: m.description }),
            ...(m.images !== undefined && { images: m.images }),
            default: m.default,
            defaultEffort:
                m.defaultEffort && row.efforts.includes(m.defaultEffort) ? m.defaultEffort : undefined,
        };
    });
}
// The startup query and a simultaneous picker refresh share a request on this server.
const reading = new WeakMap<Wire, Promise<Models>>();
// Codex's collaboration modes (plan, default); none when this Codex is too old to list them.
export async function codexModes(w: Wire, id: string): Promise<string[]> {
    try {
        const r = await w.rpc(id, 'collaborationMode/list', {});
        return [
            ...new Set<string>(
                (Array.isArray(r?.data) ? r.data : [])
                    .map((m: any) => m?.mode)
                    .filter((m: unknown): m is string => typeof m === 'string'),
            ),
        ];
    } catch {
        return [];
    }
}
export function codexModels(w: Wire, id: string): Promise<Models> {
    const pending = reading.get(w);
    if (pending) return pending;
    const result = readCodexPages(w, id).finally(() => reading.delete(w));
    reading.set(w, result);
    return result;
}
// Only accept the Fast service, never infer it from a model name or map Ultrafast to Fast.
function fastTier(m: any): Pick<ModelList[number], 'fastTier'> {
    if (Array.isArray(m.serviceTiers)) {
        if (m.serviceTiers.some((t: any) => t?.id === 'priority')) return { fastTier: 'priority' };
        if (m.serviceTiers.some((t: any) => t?.id === 'fast')) return { fastTier: 'fast' };
    }
    return Array.isArray(m.additionalSpeedTiers) && m.additionalSpeedTiers.includes('fast')
        ? { fastTier: 'priority' }
        : {};
}
async function readCodexPages(w: Wire, id: string): Promise<Models> {
    const rows: Models = [],
        seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await w.rpc(id, 'model/list', cursor ? { cursor } : {});
        for (const m of page.data ?? [])
            if (typeof m?.model === 'string' && m.model) {
                const levels = m.supportedReasoningEfforts;
                const efforts = Array.isArray(levels)
                    ? levels
                          .map((x: any) => x?.reasoningEffort)
                          .filter((e: string) => allowedLevel({ provider: 'codex' }, e))
                    : [];
                rows.push({
                    ...(Array.isArray(levels) && !efforts.length
                        ? {
                              capabilities: {
                                  effort: {
                                      source: 'codex-model-list' as const,
                                      ...(levels.length
                                          ? { state: 'unknown' as const, reason: 'unrecognized' as const }
                                          : { state: 'unsupported' as const }),
                                  },
                              },
                          }
                        : {}),
                    model: m.model,
                    name: m.displayName,
                    description: m.description,
                    default: !!m.isDefault,
                    ...fastTier(m),
                    ...imageModalities(m.inputModalities),
                    defaultEffort: efforts.includes(m.defaultReasoningEffort)
                        ? m.defaultReasoningEffort
                        : undefined,
                    efforts,
                });
            }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw Error('Repeated model cursor');
        if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
}
// Manual refresh only, in a disposable session. Never set effort, mode, or probe a prompt.
// A large provider catalog can be unbounded: prioritise the saved route and leave the rest unknown.
async function readRoutes(
    config: AcpConfig,
    sid: string,
    saved: string,
    signal: AbortSignal,
    rpc: (method: string, params: object, received?: () => void) => Promise<any>,
    only?: string,
    reselect = false,
) {
    await config.settle(() => {
        const field = config.options.get('model');
        return !!field && (!!field.legacy || config.options.has('thought_level'));
    }, 45);
    const initial = config.options.get('model');
    const original = initial?.currentValue;
    if (!initial || initial.legacy || !original || !config.offersModel(original)) return;
    const targets = initial.options.map(o => o.value).filter(v => v !== original && (!only || v === only));
    if (!targets.length && !reselect) return;
    if (targets.includes(saved)) targets.unshift(...targets.splice(targets.indexOf(saved), 1));
    for (const target of [...targets.slice(0, 24), original]) {
        if (signal.aborted) throw Error('ACP probe stopped');
        const field = config.options.get('model');
        if (!field || field.legacy || !config.offersModel(target)) break;
        if (field.currentValue === target && !(reselect && target === original)) continue;
        try {
            const sentAt = config.revision;
            let revision: number | undefined;
            const reply = await rpc(...optionRequest(sid, field, target), () => {
                revision = config.revision;
            });
            if (
                sentAt === config.revision &&
                (revision === undefined || revision === config.revision) &&
                (reply?.sessionId === undefined || reply.sessionId === sid)
            )
                config.update(reply);
            await config.settle(() => !config.mismatch(target) && config.options.has('thought_level'), 45);
            if (config.mismatch(target)) config.failed(target);
        } catch (error) {
            if (signal.aborted || (error as { code?: number })?.code === -32000) throw error;
            config.failed(target);
        }
    }
}
// Prefer the session-less ACP query when advertised; older agents expose selectors on session/new.
// Passive reads end at initialize / session/options. Only an explicit choice or refresh
// can use a disposable session. No project, prompt, MCP servers, tools or permissions.
export async function probeAcp(
    i: Island,
    root: string,
    signal: AbortSignal,
    only?: string,
    recent: string[] = [],
    sessionFree = false,
) {
    const id = 'models';
    const dir = fs.mkdtempSync(path.join(root, 'acp-probe-'));
    let w: Wire | undefined;
    let abort!: () => void;
    try {
        let config = new AcpConfig(i);
        let sessionId: string | undefined;
        const early: { sessionId: string; update: unknown }[] = [];
        const cwd = fs.realpathSync.native(dir);
        w = new Wire(
            i,
            i.args,
            cwd,
            id,
            () => {},
            () => undefined,
            m => {
                if (
                    m.method === 'session/update' &&
                    m.params?.update?.sessionUpdate === 'config_option_update'
                ) {
                    if (!sessionId && early.length < 64) early.push(m.params);
                    else if (sessionId && m.params.sessionId === sessionId) config.update(m.params.update);
                }
                if (m.method && m.id !== undefined)
                    w!.write(id, {
                        id: m.id,
                        ...(m.method === 'session/request_permission'
                            ? { result: { outcome: { outcome: 'cancelled' } } }
                            : { error: { code: -32601, message: 'Method not found' } }),
                    });
            },
            () => {},
        );
        const stopped = new Promise<never>((_, reject) => {
            abort = () => reject(Error('ACP probe stopped'));
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
        });
        const rpc = (method: string, params: object, received?: () => void) =>
            Promise.race([w!.rpc(id, method, params, received), stopped]);
        const hello = await rpc('initialize', acpInitialize);
        if (hello?.protocolVersion !== 1) throw Error('Unsupported ACP version');
        const capabilities = hello.agentCapabilities?.sessionCapabilities;
        const version = acpVersion(i, hello);
        if (i.preset === 'grok') config.grokState = await grokModelState(hello, rpc, true);
        const grokDirectory = i.preset === 'grok' ? grokModels([], config.grokState) : [];
        const named = only ? grokDirectory.filter(m => m.model === only) : grokDirectory;
        const complete =
            named.length &&
            named.every(m => {
                const state = m.capabilities?.effort?.state;
                return state === 'available' || state === 'unsupported';
            });
        let needSession = !capabilities?.options && !complete;
        const targeted = !!only && (i.preset === 'dsh' || i.preset === 'qoder');
        if (capabilities?.options) {
            config.update(await rpc('session/options', { cwd }));
            // Some peers return only the current route's controls. Probe unreported
            // selectors in a new, isolated session, never the live chat.
            if (i.preset === 'opencode' || i.preset === 'grok' || targeted) {
                const rows = config.catalog(version).models;
                const targets = rows.filter(row => !only || row.model === only);
                needSession =
                    (!targets.length && !targeted) ||
                    (i.preset === 'opencode' &&
                        !!only &&
                        rows.length > 1 &&
                        targets[0].capabilities?.effort?.state === 'unsupported') ||
                    targets.some(
                        row =>
                            row.capabilities?.effort?.state === 'unknown' &&
                            !row.capabilities.effort.reason &&
                            (!only ||
                                targeted ||
                                config.options.get('model')?.currentValue === only ||
                                config.options.get('model')?.id === 'model'),
                    );
                if (needSession && !sessionFree) {
                    const state = config.grokState;
                    config = new AcpConfig(i);
                    config.grokState = state;
                }
            }
        }
        if (needSession && !sessionFree) {
            let boundary = Infinity;
            const session = await rpc('session/new', { cwd, mcpServers: [] }, () => {
                boundary = early.length;
            });
            sessionId = session?.sessionId;
            if (!sessionId || typeof sessionId !== 'string') throw Error('Missing ACP session');
            for (const e of early.slice(0, boundary)) if (e.sessionId === sessionId) config.update(e.update);
            config.update(config.setupReply(session));
            for (const e of early.slice(boundary)) if (e.sessionId === sessionId) config.update(e.update);
            // Without an explicit target, nonstandard legacy controls retain
            // their original one-pass probe order.
            if (i.preset === 'opencode' && (only || i.model || config.options.get('model')?.id === 'model')) {
                await probeOpenCodeRoutes(config, sessionId, i.model, signal, rpc, only);
                // In this same scratch session only: if the selected model explicitly
                // has no controls, find one usable alternative without scanning the island.
                if (only) {
                    const rows = config.catalog(version).models;
                    if (
                        rows.find(row => row.model === only)?.capabilities?.effort?.state === 'unsupported' &&
                        !rows.some(row => row.efforts.some(e => e !== 'default'))
                    ) {
                        const ids = new Set(
                            rows
                                .filter(
                                    row =>
                                        row.model !== only && row.capabilities?.effort?.state === 'unknown',
                                )
                                .map(row => row.model),
                        );
                        const candidates = [...new Set([...recent.filter(id => ids.has(id)), ...ids])];
                        for (const id of candidates.slice(0, 2)) {
                            await probeOpenCodeRoutes(config, sessionId, i.model, signal, rpc, id);
                            if (
                                config
                                    .catalog(version)
                                    .models.some(
                                        row => row.model === id && row.efforts.some(e => e !== 'default'),
                                    )
                            )
                                break;
                        }
                    }
                }
            } else {
                const current = config.options.get('model')?.currentValue;
                const reselect =
                    (targeted || (i.preset === 'grok' && hello._meta?.grokShell === true)) &&
                    (!only || only === current) &&
                    !config.options.has('thought_level') &&
                    config
                        .catalog()
                        .models.some(
                            m =>
                                m.model === current &&
                                m.capabilities?.effort?.state === 'unknown' &&
                                !m.capabilities.effort.reason,
                        );
                await readRoutes(config, sessionId, i.model, signal, rpc, only, reselect);
            }
            if (signal.aborted) throw Error('ACP probe stopped');
            if (capabilities?.close) await rpc('session/close', { sessionId }).catch(() => {});
        }
        const acp = config.catalog(version, hello.agentCapabilities?.promptCapabilities?.image === true);
        acp.capabilities = acpFeatures(hello.agentCapabilities);
        if (i.preset === 'grok') {
            if (!acp.models.length) acp.models = grokModels([], config.grokState);
            // An initializer can list the real IDs even when a scratch session only
            // names Auto. Keep that directory separate; never relabel the live selector.
            if (
                acp.models.every(row => row.model === 'default' && !row.efforts.length) &&
                grokDirectory.some(row => row.model !== 'default')
            )
                acp.models = grokDirectory;
        }
        return { rows: acp.models, acp, grokState: config.grokState };
    } finally {
        if (abort) signal.removeEventListener('abort', abort);
        w?.close();
        await w?.exited();
        try {
            fs.rmdirSync(dir);
        } catch {
            // Only remove our empty probe folder. Leave agent-created files alone.
        }
    }
}
export async function probeModels(
    i: Island,
    cwd: string,
    signal: AbortSignal,
    live?: Wire,
): Promise<{ rows: Models; modes?: string[]; acp?: AcpInfo }> {
    if (i.provider === 'acp') {
        if (!isAgy(i)) return probeAcp(i, cwd, signal);
        const cmd = command(i, ['models']);
        return new Promise((resolve, reject) =>
            execFile(
                cmd.exe,
                cmd.args,
                { cwd, env: cmd.env, timeout: 30000, maxBuffer: 262144, windowsHide: true, signal },
                (e, out) =>
                    e
                        ? reject(e)
                        : resolve({
                              rows: agyModels(out).map(row => ({ ...row, agentId: capabilityAgent(i) })),
                          }),
            ),
        );
    }
    const id = 'models',
        w =
            live ??
            new Wire(
                i,
                i.provider === 'claude'
                    ? [
                          '-p',
                          '--input-format',
                          'stream-json',
                          '--output-format',
                          'stream-json',
                          '--verbose',
                          '--no-session-persistence',
                      ]
                    : ['app-server'],
                cwd,
                id,
                () => {},
                () => undefined,
                () => {},
                () => {},
            );
    let abort!: () => void;
    try {
        return await Promise.race([
            (async () => {
                if (i.provider === 'claude') {
                    const key = randomUUID(),
                        res = await w.ask(
                            id,
                            {
                                type: 'control_request',
                                request_id: key,
                                request: { subtype: 'initialize', hooks: null },
                            },
                            key,
                        );
                    return { rows: claudeModels(res.response?.models) };
                }
                if (!live) {
                    await w.rpc(id, 'initialize', {
                        clientInfo: { name: 'coopland', title: 'CoopLand', version },
                        capabilities: { experimentalApi: true, requestAttestation: false },
                    });
                    w.write(id, { method: 'initialized' });
                }
                return { rows: await codexModels(w, id), modes: await codexModes(w, id) };
            })(),
            new Promise<never>((_, reject) => {
                abort = () => reject(Error('Model probe stopped'));
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted) abort();
            }),
        ]);
    } finally {
        signal.removeEventListener('abort', abort);
        if (!live) w.close();
    }
}
