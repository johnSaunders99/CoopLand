import type { Island, ModelList } from '../shared/types';
import { effortName } from '../shared/agents';
import { agyGroup } from '../shared/quota';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { command, Wire } from './providers/wire';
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
            return {
                model: def ? m.resolvedModel || m.value : m.value,
                name: alias?.displayName || m.displayName,
                description: m.description,
                default: def,
                efforts: Array.isArray(m.supportedEffortLevels)
                    ? m.supportedEffortLevels.filter(effortName)
                    : [],
                defaultEffort: effortName(m.defaultEffort) ? m.defaultEffort : undefined,
            };
        });
}
export function agyModels(text: string): Models {
    const models = new Map<string, Models[number]>();
    for (const line of text.split(/\r?\n/)) {
        const match = /^([a-z0-9][a-z0-9._-]*)\t([^\t]+)$/.exec(line.trim());
        if (!match) continue;
        const [, id, name] = match,
            effort = /-(low|medium|high|xhigh)$/.exec(id)?.[1],
            model = effort ? id.slice(0, -effort.length - 1) : id,
            group = agyGroup(model);
        const row = models.get(model) ?? {
            model,
            name: effort ? name.replace(/\s*\((low|medium|high|xhigh)\)$/i, '') : name,
            efforts: [],
            default: false,
            group,
            groupName: group === '3p' ? 'Claude' : group === 'gemini' ? 'Gemini' : undefined,
        };
        if (effort && !row.efforts.includes(effort)) row.efforts.push(effort);
        models.set(model, row);
    }
    return [...models.values()];
}
// ACP session metadata supplies defaults; the CLI list supplies the complete effort matrix.
export function mergeAgy(cli: Models, session: Models): Models {
    const out = new Map(cli.map(m => [m.model, m]));
    for (const m of session) {
        const c = out.get(m.model),
            g = agyGroup(m.model);
        out.set(m.model, {
            ...c,
            ...m,
            group: m.group || c?.group || g,
            groupName:
                m.groupName ||
                c?.groupName ||
                (g === '3p' ? 'Claude' : g === 'gemini' ? 'Gemini' : undefined),
            efforts: c?.efforts ?? m.efforts,
        });
    }
    return [...out.values()];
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
async function readCodexPages(w: Wire, id: string): Promise<Models> {
    const rows: Models = [],
        seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await w.rpc(id, 'model/list', cursor ? { cursor } : {});
        for (const m of page.data ?? [])
            if (typeof m.model === 'string')
                rows.push({
                    model: m.model,
                    name: m.displayName,
                    description: m.description,
                    default: !!m.isDefault,
                    defaultEffort: effortName(m.defaultReasoningEffort)
                        ? m.defaultReasoningEffort
                        : undefined,
                    efforts: Array.isArray(m.supportedReasoningEfforts)
                        ? m.supportedReasoningEfforts.map((x: any) => x?.reasoningEffort).filter(effortName)
                        : [],
                });
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw Error('Repeated model cursor');
        if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
}
export async function probeModels(
    i: Island,
    cwd: string,
    signal: AbortSignal,
    live?: Wire,
): Promise<{ rows: Models; modes?: string[] }> {
    if (i.provider === 'acp') {
        const cmd = command(i, ['models']);
        return new Promise((resolve, reject) =>
            execFile(
                cmd.exe,
                cmd.args,
                { cwd, env: cmd.env, timeout: 30000, maxBuffer: 262144, windowsHide: true, signal },
                (e, out) => (e ? reject(e) : resolve({ rows: agyModels(out) })),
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
