import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { atomic, check, uuid } from './store';
import { command, stopTree } from './providers/wire';
import { codexCounts } from './providers/normalize';
import { codexChatThread, mcpName } from './codex-chat-config';
import { acpChatOpening, acpChatThinking, dshChatPatch } from './acp-chat-config';
import { modelForDsh } from './providers/acp';
export { codexChatConfig, codexChatNote, codexChatThread } from './codex-chat-config';
import { version } from '../../package.json';
import { readLife } from './life';
import { history } from '../shared/history';
import type { Island, Snapshot } from '../shared/types';
import { modelEfforts, modelEntry } from '../shared/agents';
import type { Lang } from '../shared/i18n';
import {
    cleanGroups,
    groupMembers,
    isMemberKey,
    memberLimit,
    memberStatus,
    speakerNameLookup,
    pickReplies,
    personaFor,
    systemPrompt,
    turnPrompt,
    worldEvents,
    needsRestart,
    pinKey,
    titleMax,
    textMax,
    groupCap,
    messageCap,
    sleepyDefault,
    caps,
    familyLimit,
    type ChatMessage,
    type ChatUsage,
    type Group,
    type GroupChatData,
    type GroupView,
    type Member,
    type MemberSession,
    type WorldEvent,
} from '../shared/group-chat';

// F1 群聊島: group-chat.json beside settings.json. Only this module and the IPC in index.ts touch it; no work prompt,
// report, relay or log reads it. Members run in their own folder, never a project, with no tools and no CLI memory.
export const groupChatFile = (root: string) => path.join(root, 'group-chat.json');
export const chatFolder = (root: string) => path.join(root, 'group-chat');
export function readGroups(root: string): GroupChatData {
    const file = groupChatFile(root);
    let data: string;
    try {
        data = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return cleanGroups({});
        throw e;
    }
    try {
        return cleanGroups(JSON.parse(data));
    } catch {
        /* set aside below */
    }
    // An unreadable file is renamed, never overwritten, so the chat can still be recovered by hand.
    let stamp = Date.now(),
        backup: string;
    do {
        backup = path.join(root, `group-chat.bad-${stamp++}.json`);
    } while (fs.existsSync(backup));
    fs.renameSync(file, backup);
    return cleanGroups({});
}

// Claude Code as a chat member: the persona replaces the work system prompt, no tools, safe mode (no CLAUDE.md,
// skills, hooks or MCP), auto memory off for this process only. The chat itself goes over stdin, never argv.
// Cost preference, not an allowlist: don't guess the cost of new levels or opt into deep thinking.
// Without a known low-cost choice, leave effort to the CLI.
export const chatEffort = (offered: readonly string[] | undefined) =>
    ['none', 'minimal', 'low'].find(e => offered?.includes(e));
export const chatArgs = (o: { system: string; model?: string; resume?: string; effort?: string }) => [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--system-prompt',
    o.system,
    '--tools',
    '',
    '--safe-mode',
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--effort', o.effort] : []),
    ...(o.resume ? ['--resume', o.resume] : []),
];
export const chatEnv = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
export interface ChatTurn {
    text: string;
    session?: string;
    usage: ChatUsage;
    limit: boolean;
    error?: string;
}
const noUsage = (): ChatUsage => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
const n = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);
export function runChat(
    island: Island,
    args: string[],
    cwd: string,
    prompt: string,
    o: {
        resume?: string;
        quota?: (info: unknown) => void;
        live?: { stop?: () => void };
        timeoutMs?: number;
    } = {},
): Promise<ChatTurn> {
    return new Promise(resolve => {
        let session: string | undefined,
            text = '',
            usage: ChatUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
            done = false,
            rejected = false,
            stderr = '';
        let cmd: ReturnType<typeof command>;
        try {
            cmd = command(island, args, 'chat', chatEnv);
        } catch (e) {
            resolve({ text, usage, limit: false, error: (e as Error).message });
            return;
        }
        const child = spawn(cmd.exe, cmd.args, {
            cwd: fs.realpathSync.native(cwd),
            env: cmd.env,
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: 'pipe',
        });
        const finish = (r: Partial<ChatTurn>) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                child.stdin.end();
            } catch {
                /* already closed */
            }
            setTimeout(() => stopTree(child), 1500).unref?.();
            resolve({ text, session, usage, limit: false, ...r });
        };
        const timer = setTimeout(() => {
            stopTree(child);
            finish({ error: 'timeout' });
        }, o.timeoutMs ?? 180000);
        if (o.live)
            o.live.stop = () => {
                stopTree(child);
                finish({ error: 'stopped' });
            };
        child.on('error', e => finish({ error: e.message }));
        child.on('close', code =>
            finish({ error: `exit ${code}${stderr ? ': ' + stderr : ''}`, limit: rejected }),
        );
        child.stdin.on('error', () => {});
        createInterface({ input: child.stderr }).on('line', l => {
            if (l.trim()) stderr = l.slice(-300);
        });
        createInterface({ input: child.stdout }).on('line', l => {
            let m: any;
            try {
                m = JSON.parse(l);
            } catch {
                return;
            }
            if (m?.type === 'system' && m.subtype === 'init' && typeof m.session_id === 'string')
                session = m.session_id;
            else if (m?.type === 'rate_limit_event') {
                if (m.rate_limit_info?.status === 'rejected') rejected = true;
                o.quota?.(m.rate_limit_info);
            } else if (
                m?.type === 'assistant' &&
                !m.parent_tool_use_id &&
                Array.isArray(m.message?.content)
            ) {
                const t = m.message.content
                    .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
                    .map((b: any) => b.text)
                    .join('');
                if (t) text = t;
            } else if (m?.type === 'result') {
                if (typeof m.session_id === 'string') session = m.session_id;
                const u = m.usage ?? {};
                usage = {
                    input: n(u.input_tokens),
                    cacheRead: n(u.cache_read_input_tokens),
                    cacheWrite: n(u.cache_creation_input_tokens),
                    output: n(u.output_tokens),
                };
                if (m.is_error || m.subtype !== 'success') {
                    const detail = JSON.stringify([m.result ?? null, m.errors ?? null]).slice(0, 300);
                    finish({
                        error: detail,
                        limit: rejected || /usage limit|rate.?limit|quota/i.test(detail),
                    });
                } else finish({ text: typeof m.result === 'string' && m.result.trim() ? m.result : text });
            }
        });
        child.stdin.write(
            JSON.stringify({
                type: 'user',
                message: { role: 'user', content: [{ type: 'text', text: prompt }] },
                parent_tool_use_id: null,
                session_id: o.resume ?? '',
            }) + '\n',
        );
    });
}

// Codex as a chat member (12/11): one app-server per reply, its thread resumed by id; the thread settings are in
// codex-chat-config.ts.
const declined = (method: string) => /approval/i.test(method);
const failed = (e: unknown) => JSON.stringify(e).slice(0, 300);
const limited = (detail: string) => /usageLimitExceeded|rate.?limit|quota/i.test(detail);
// One Codex app-server in the chat folder. Every request from Codex is turned down: the chat has nothing to approve or
// answer. MCP servers that report a startup status are collected by name, with their latest status.
function appServer(island: Island, cwd: string, on: (m: any) => void) {
    const cmd = command(island, ['app-server'], 'chat'),
        folder = fs.realpathSync.native(cwd);
    const child = spawn(cmd.exe, cmd.args, {
        cwd: folder,
        env: cmd.env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: 'pipe',
    });
    const pending = new Map<number, (m: any) => void>(),
        mcp = new Map<string, string>();
    let next = 0,
        stderr = '';
    const write = (m: object) => {
        try {
            child.stdin.write(JSON.stringify(m) + '\n');
        } catch {
            /* closed */
        }
    };
    const rpc = (method: string, params: object) =>
        new Promise<any>(r => {
            const id = ++next;
            pending.set(id, r);
            write({ id, method, params });
        });
    child.stdin.on('error', () => {});
    createInterface({ input: child.stderr }).on('line', l => {
        if (l.trim()) stderr = l.slice(-300);
    });
    createInterface({ input: child.stdout }).on('line', l => {
        let m: any;
        try {
            m = JSON.parse(l);
        } catch {
            return;
        }
        if (m?.id != null && !m.method) {
            const r = pending.get(m.id);
            pending.delete(m.id);
            r?.(m);
            return;
        }
        if (m?.id != null && typeof m.method === 'string') {
            write(
                declined(m.method)
                    ? { id: m.id, result: { decision: 'decline' } }
                    : { id: m.id, error: { code: -32601, message: 'Not available in group chat' } },
            );
            return;
        }
        if (m?.method === 'mcpServer/startupStatus/updated' && mcpName(m.params?.name))
            mcp.set(m.params.name, String(m.params.status ?? ''));
        on(m);
    });
    const init = async () => {
        const r = await rpc('initialize', {
            clientInfo: { name: 'coopland', title: 'CoopLand', version },
            capabilities: { experimentalApi: false, requestAttestation: false },
        });
        if (!r.error) write({ method: 'initialized' });
        return r;
    };
    return { child, folder, rpc, init, mcp, stderr: () => stderr };
}
// The MCP servers a chat thread would start, from the user's Codex config. Read once per island while the app runs: an
// ephemeral thread, no turn, no tokens. Those names are then switched off for the chat (see codex-chat-config.ts).
export function codexMcpNames(
    island: Island,
    cwd: string,
    system: string,
    quietMs = 1000,
): Promise<string[]> {
    return new Promise(resolve => {
        let s: ReturnType<typeof appServer>,
            done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(cap);
            clearInterval(poll);
            stopTree(s.child);
            resolve([...s.mcp.keys()]);
        };
        const cap = setTimeout(() => finish(), 15000);
        let poll: ReturnType<typeof setInterval> | undefined;
        try {
            s = appServer(island, cwd, () => {});
        } catch {
            clearTimeout(cap);
            resolve([]);
            return;
        }
        s.child.on('error', finish);
        s.child.on('close', finish);
        void (async () => {
            if ((await s.init()).error) return finish();
            if (
                (await s.rpc('thread/start', codexChatThread({ system, cwd: s.folder, ephemeral: true })))
                    .error
            )
                return finish();
            // Statuses come right after the thread starts; wait for a quiet moment with none still starting.
            const since = Date.now();
            poll = setInterval(() => {
                if (Date.now() - since >= quietMs && ![...s.mcp.values()].includes('starting')) finish();
            }, 100);
        })().catch(finish);
    });
}
export function runCodexChat(
    island: Island,
    o: { system: string; model?: string; resume?: string; mcpOff?: string[]; effort?: string },
    cwd: string,
    prompt: string,
    x: { live?: { stop?: () => void }; timeoutMs?: number } = {},
): Promise<ChatTurn & { mcp: string[] }> {
    return new Promise(resolve => {
        let session = o.resume,
            text = '',
            usage: ChatUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
            done = false;
        let s: ReturnType<typeof appServer>;
        const finish = (r: Partial<ChatTurn>) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                s.child.stdin.end();
            } catch {
                /* already closed */
            }
            // A moment to write the thread to disk, so the next reply can resume it.
            setTimeout(() => stopTree(s.child), 1500).unref?.();
            // Servers that still started (added to the Codex config since they were read) are switched off next time.
            resolve({
                text,
                session,
                usage,
                limit: false,
                ...r,
                mcp: [...s.mcp.keys()].filter(n => !o.mcpOff?.includes(n)),
            });
        };
        const timer = setTimeout(() => {
            stopTree(s.child);
            finish({ error: 'timeout' });
        }, x.timeoutMs ?? 180000);
        try {
            s = appServer(island, cwd, m => {
                const p = m?.params ?? {};
                if (
                    m?.method === 'item/completed' &&
                    p.item?.type === 'agentMessage' &&
                    typeof p.item.text === 'string' &&
                    p.item.text.trim()
                )
                    text = p.item.text;
                else if (m?.method === 'thread/tokenUsage/updated' && p.tokenUsage?.last) {
                    const c = codexCounts(p.tokenUsage.last);
                    usage = {
                        input: c.input,
                        cacheRead: c.cacheRead || 0,
                        cacheWrite: c.cacheWrite || 0,
                        output: c.output + (c.reasoning || 0),
                    };
                } else if (m?.method === 'turn/completed') {
                    const t = p.turn ?? {};
                    if (t.status === 'completed') {
                        finish({});
                        return;
                    }
                    const detail = failed(t.error ?? t.status);
                    finish({
                        error: detail,
                        limit: t.error?.codexErrorInfo === 'usageLimitExceeded' || limited(detail),
                    });
                }
            });
        } catch (e) {
            clearTimeout(timer);
            resolve({ text, usage, limit: false, error: (e as Error).message, mcp: [] });
            return;
        }
        if (x.live)
            x.live.stop = () => {
                stopTree(s.child);
                finish({ error: 'stopped' });
            };
        s.child.on('error', e => finish({ error: e.message }));
        s.child.on('close', code => finish({ error: `exit ${code}${s.stderr() ? ': ' + s.stderr() : ''}` }));
        void (async () => {
            const init = await s.init();
            if (init.error) return finish({ error: failed(init.error) });
            const start = await s.rpc(
                o.resume ? 'thread/resume' : 'thread/start',
                codexChatThread({ ...o, cwd: s.folder }),
            );
            if (start.error) return finish({ error: failed(start.error) });
            session = start.result?.thread?.id ?? session;
            const turn = await s.rpc('turn/start', {
                threadId: session,
                input: [{ type: 'text', text: prompt, text_elements: [] }],
                approvalPolicy: 'never',
                sandboxPolicy: { type: 'readOnly', networkAccess: false },
                ...(o.effort ? { effort: o.effort } : {}),
            });
            if (turn.error) {
                const detail = failed(turn.error);
                finish({ error: detail, limit: limited(detail) });
            }
        })().catch(e => finish({ error: String(e?.message ?? e) }));
    });
}

// ACP islands as chat members (12/11): Antigravity, DeepSeek Harness and any other ACP agent. One process per reply,
// the session resumed (or loaded) by id. DeepSeek gets the chat patch (persona as its system prompt, tools off); the
// others get the persona at the top of the session's first message. For all of them: an empty folder of their own, no
// MCP servers, no file or terminal access from CoopLand, every permission request turned down, and a reply that starts
// a tool is cancelled and reported as failed instead of shown.
export const acpChatFolder = (root: string, island: string) =>
    path.join(chatFolder(root), 'acp', island.replace(/[^\w-]/g, '_'));
export const dshPatchFile = (root: string, member: string) =>
    path.join(chatFolder(root), 'dsh', member.replace(/[^\w-]/g, '_') + '.json');
const flatOptions = (o: any) =>
    Array.isArray(o?.options)
        ? o.options
              .flatMap((x: any) =>
                  Array.isArray(x?.options) ? x.options.map((c: any) => ({ ...c, group: x.group })) : [x],
              )
              .filter((x: any) => typeof x?.value === 'string')
        : [];
export function runAcpChat(
    island: Island,
    o: { system: string; model?: string; resume?: string; patch?: string },
    cwd: string,
    prompt: string,
    x: { live?: { stop?: () => void }; timeoutMs?: number } = {},
): Promise<ChatTurn> {
    return new Promise(resolve => {
        let session = o.resume,
            text = '',
            usage = noUsage(),
            done = false,
            prompting = false,
            used = 0,
            stderr = '',
            next = 0;
        const dsh = island.preset === 'dsh',
            pending = new Map<number, (m: any) => void>();
        let child: import('node:child_process').ChildProcessWithoutNullStreams;
        const write = (m: object) => {
            try {
                child.stdin.write(JSON.stringify(m) + '\n');
            } catch {
                /* closed */
            }
        };
        const rpc = (method: string, params: object) =>
            new Promise<any>(r => {
                const id = ++next;
                pending.set(id, r);
                write({ jsonrpc: '2.0', id, method, params });
            });
        const cancel = () => {
            if (session) write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: session } });
        };
        const finish = (r: Partial<ChatTurn>) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                child.stdin.end();
            } catch {
                /* already closed */
            }
            // A moment to save the session, so the next reply can resume it.
            setTimeout(() => stopTree(child), 1500).unref?.();
            // DeepSeek reports no tokens, only the context size of each model call: shown as an estimate of the input.
            if (dsh && !usage.input && used) usage = { ...usage, input: used, estimated: true };
            resolve({ text, session, usage, limit: false, ...r });
        };
        const toolStop = (what: string) => {
            cancel();
            finish({ text: '', error: 'tool: ' + what.slice(0, 120) });
        };
        const timer = setTimeout(() => {
            stopTree(child);
            finish({ error: 'timeout' });
        }, x.timeoutMs ?? 180000);
        try {
            const args = [...island.args, ...(o.patch ? ['--patch', o.patch] : [])],
                cmd = command(island, args, 'chat');
            child = spawn(cmd.exe, cmd.args, {
                cwd: fs.realpathSync.native(cwd),
                env: cmd.env,
                shell: false,
                windowsHide: true,
                detached: process.platform !== 'win32',
                stdio: 'pipe',
            });
        } catch (e) {
            clearTimeout(timer);
            resolve({ text, usage, limit: false, error: (e as Error).message });
            return;
        }
        if (x.live)
            x.live.stop = () => {
                cancel();
                stopTree(child);
                finish({ error: 'stopped' });
            };
        child.on('error', e => finish({ error: e.message }));
        child.on('close', code => finish({ error: `exit ${code}${stderr ? ': ' + stderr : ''}` }));
        child.stdin.on('error', () => {});
        createInterface({ input: child.stderr }).on('line', l => {
            if (l.trim()) stderr = l.slice(-300);
        });
        createInterface({ input: child.stdout }).on('line', l => {
            let m: any;
            try {
                m = JSON.parse(l);
            } catch {
                return;
            }
            if (m?.id != null && !m.method) {
                const r = pending.get(m.id);
                pending.delete(m.id);
                r?.(m);
                return;
            }
            if (m?.id != null && typeof m.method === 'string') {
                // Nothing to approve in a chat: decline, and stop a reply that wanted a tool.
                if (m.method === 'session/request_permission') {
                    const no = (m.params?.options ?? []).find(
                        (v: any) => v?.kind === 'reject_once' || v?.kind === 'reject_always',
                    );
                    write({
                        jsonrpc: '2.0',
                        id: m.id,
                        result: {
                            outcome: no
                                ? { outcome: 'selected', optionId: no.optionId }
                                : { outcome: 'cancelled' },
                        },
                    });
                    if (prompting)
                        toolStop(
                            String(m.params?.toolCall?.title ?? m.params?.toolCall?.kind ?? 'permission'),
                        );
                } else
                    write({
                        jsonrpc: '2.0',
                        id: m.id,
                        error: { code: -32601, message: 'Not available in group chat' },
                    });
                return;
            }
            const u = m?.method === 'session/update' ? m.params?.update : undefined;
            // A loaded session replays its history first; only what comes after this reply's prompt counts.
            if (!u || !prompting) return;
            if (
                u.sessionUpdate === 'agent_message_chunk' &&
                u.content?.type === 'text' &&
                typeof u.content.text === 'string'
            )
                text += u.content.text;
            else if (u.sessionUpdate === 'tool_call' && !acpChatThinking(u.kind))
                toolStop(String(u.title ?? u.kind ?? 'tool'));
            else if (u.sessionUpdate === 'usage_update' && Number.isSafeInteger(u.used))
                used = Math.max(used, u.used);
        });
        void (async () => {
            const init = await rpc('initialize', {
                protocolVersion: 1,
                clientInfo: { name: 'coopland', title: 'CoopLand', version },
                clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            });
            if (init.error) return finish({ error: failed(init.error) });
            const caps = init.result?.agentCapabilities ?? {},
                folder = fs.realpathSync.native(cwd),
                conn = { cwd: folder, mcpServers: [] };
            let v: any;
            if (o.resume) {
                const r = caps.sessionCapabilities?.resume
                    ? await rpc('session/resume', { sessionId: o.resume, ...conn })
                    : caps.loadSession
                      ? await rpc('session/load', { sessionId: o.resume, ...conn })
                      : { error: 'no resume' };
                if (r.error) return finish({ error: failed(r.error) });
                v = r.result ?? {};
            } else {
                const r = await rpc('session/new', conn);
                if (r.error || typeof r.result?.sessionId !== 'string')
                    return finish({ error: failed(r.error ?? 'no session') });
                v = r.result;
                session = v.sessionId;
            }
            // The member's model: dsh needs its account route; others switch only to a model the agent offers.
            const field = (Array.isArray(v.configOptions) ? v.configOptions : []).find(
                    (c: any) => c?.category === 'model',
                ),
                choices = flatOptions(field);
            const want = dsh ? modelForDsh(o.model ?? '', choices, field?.currentValue) : o.model;
            if (field && want && want !== field.currentValue && choices.some((c: any) => c.value === want)) {
                const r = await rpc('session/set_config_option', {
                    sessionId: session,
                    configId: field.id,
                    value: want,
                });
                if (r.error) return finish({ error: failed(r.error) });
                if (Array.isArray(r.result?.configOptions)) v = r.result;
            }
            // The lowest thinking level the agent offers; a refusal keeps its default rather than failing the reply.
            const thought = (Array.isArray(v.configOptions) ? v.configOptions : []).find(
                    (c: any) => c?.category === 'thought_level',
                ),
                level = chatEffort(flatOptions(thought).map((c: any) => c.value));
            if (thought && level && level !== thought.currentValue)
                await rpc('session/set_config_option', {
                    sessionId: session,
                    configId: thought.id,
                    value: level,
                });
            if (done) return;
            prompting = true;
            const r = await rpc('session/prompt', {
                sessionId: session,
                prompt: [
                    { type: 'text', text: o.resume || o.patch ? prompt : acpChatOpening(o.system, prompt) },
                ],
            });
            if (done) return;
            if (r.error) {
                const detail = failed(r.error);
                return finish({ error: detail, limit: limited(detail) });
            }
            const q = r.result?.usage;
            if (q)
                usage = {
                    input: n(q.inputTokens),
                    cacheRead: n(q.cachedReadTokens),
                    cacheWrite: n(q.cachedWriteTokens),
                    output: n(q.outputTokens),
                };
            const stop = r.result?.stopReason;
            if (stop && stop !== 'end_turn')
                return finish({ error: 'stop: ' + String(stop).slice(0, 60), limit: limited(String(stop)) });
            finish({});
        })().catch(e => finish({ error: String(e?.message ?? e) }));
    });
}

// Share as PNG: only a PNG made in the renderer, written where the user picks.
export function pngBytes(dataUrl: unknown) {
    check(
        typeof dataUrl === 'string' &&
            dataUrl.startsWith('data:image/png;base64,') &&
            dataUrl.length <= 40_000_000,
    );
    const bytes = Buffer.from(dataUrl.slice(22), 'base64');
    check(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
    return bytes;
}
export const pngName = (title: unknown) =>
    (typeof title === 'string' ? title : '')
        .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
        .trim()
        .slice(0, 60) || 'CoopLand';

type Deps = {
    snapshot: () => Pick<Snapshot, 'settings' | 'quota' | 'state' | 'logs' | 'removedUsage'> &
        Partial<Pick<Snapshot, 'models'>>;
    quota?: (island: string, info: unknown) => void;
    push?: (v: GroupView) => void;
    now?: () => number;
};
type Live = { stop?: () => void; cancel?: boolean };
const str = (v: unknown, max: number): v is string =>
    typeof v === 'string' && !!v.trim() && v.length <= max && !v.includes('\0');
export class GroupChat {
    data: GroupChatData;
    private typing: Record<string, string> = {};
    private live = new Map<string, Live>();
    // The round started last, for tests.
    round?: Promise<void>;
    constructor(
        readonly root: string,
        private deps: Deps,
    ) {
        this.data = readGroups(root);
    }
    private now() {
        return this.deps.now?.() ?? Date.now();
    }
    view(): GroupView {
        return { ...this.data, typing: { ...this.typing } };
    }
    private save() {
        atomic(groupChatFile(this.root), this.data);
        this.deps.push?.(this.view());
    }
    group(id: unknown): Group {
        const g = this.data.groups.find(g => g.id === id);
        check(typeof id === 'string' && g);
        return g;
    }
    busy(id: string) {
        return this.live.has(id);
    }
    create(input: unknown) {
        check(!!input && typeof input === 'object' && !Array.isArray(input));
        const { title, members = [], ...rest } = input as { title?: unknown; members?: unknown };
        check(!Object.keys(rest).length);
        check(Array.isArray(members) && members.length <= memberLimit && members.every(isMemberKey));
        check(
            typeof title === 'string' &&
                title.length <= titleMax &&
                !title.includes('\0') &&
                this.data.groups.length < groupCap,
        );
        const g: Group = {
            id: uuid(),
            title: title.trim() || '#' + (this.data.groups.length + 1),
            createdAt: this.now(),
            seq: 0,
            pins: [],
            messages: [],
            sessions: {},
            members: [...new Set(members)],
        };
        this.data.groups.push(g);
        this.save();
        return g.id;
    }
    rename(id: unknown, title: unknown) {
        const g = this.group(id);
        check(str(title, titleMax));
        g.title = title.trim();
        this.save();
    }
    remove(id: unknown) {
        const g = this.group(id);
        this.stop(g.id);
        this.data.groups = this.data.groups.filter(x => x !== g);
        this.save();
    }
    pin(id: unknown, message: unknown, pinned: unknown) {
        const g = this.group(id);
        check(typeof pinned === 'boolean' && g.messages.some(m => m.id === message && m.kind !== 'notice'));
        g.pins = pinned ? [...new Set([...g.pins, message as string])] : g.pins.filter(p => p !== message);
        this.save();
    }
    seen() {
        this.data.noticeSeen = true;
        this.save();
    }
    config(v: unknown) {
        check(!!v && typeof v === 'object' && !Array.isArray(v));
        const {
            sleepyPct,
            personas,
            family,
            groupMembers: gm,
            ...rest
        } = v as {
            sleepyPct?: unknown;
            personas?: unknown;
            family?: unknown;
            groupMembers?: unknown;
        };
        check(!Object.keys(rest).length);
        if (sleepyPct !== undefined) {
            check(Number.isInteger(sleepyPct) && (sleepyPct as number) >= 1 && (sleepyPct as number) <= 100);
            this.data.sleepyPct = sleepyPct as number;
        }
        if (personas !== undefined) {
            check(!!personas && typeof personas === 'object' && !Array.isArray(personas));
            const entries = Object.entries(personas as Record<string, unknown>);
            check(
                entries.length <= 64 &&
                    entries.every(
                        ([k, p]) =>
                            /^[a-z_]{1,40}$/.test(k) &&
                            typeof p === 'string' &&
                            p.length <= caps.persona &&
                            !p.includes('\0'),
                    ),
            );
            this.data.personas = Object.fromEntries(
                entries.filter(([, p]) => (p as string).trim()) as [string, string][],
            );
        }
        if (family !== undefined) {
            check(!!family && typeof family === 'object' && !Array.isArray(family));
            const entries = Object.entries(family as Record<string, unknown>);
            check(
                entries.length <= 64 &&
                    entries.every(
                        ([k, list]) =>
                            !!k &&
                            k.length <= 80 &&
                            !k.includes('\0') &&
                            Array.isArray(list) &&
                            list.length <= familyLimit &&
                            list.every(c => typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)),
                    ),
            );
            this.data.family = Object.fromEntries(
                entries
                    .map(([k, list]) => [k, [...new Set(list as string[])]] as [string, string[]])
                    .filter(([, list]) => list.length),
            );
        }
        if (gm !== undefined) {
            check(!!gm && typeof gm === 'object' && !Array.isArray(gm));
            const entries = Object.entries(gm as Record<string, unknown>);
            check(
                entries.length <= groupCap &&
                    entries.every(
                        ([k, list]) =>
                            !!k &&
                            k.length <= 80 &&
                            !k.includes('\0') &&
                            Array.isArray(list) &&
                            list.length <= memberLimit &&
                            list.every(isMemberKey),
                    ),
            );
            for (const [gid, list] of entries) {
                const g = this.data.groups.find(x => x.id === gid);
                if (g) g.members = [...new Set(list as string[])];
            }
        }
        this.save();
    }
    send(id: unknown, text: unknown) {
        const g = this.group(id);
        check(str(text, textMax) && !this.busy(g.id));
        this.add(g, { kind: 'user', text: text.trim() });
        this.save();
        this.round = this.run(g, text.trim());
    }
    // 讓大家聊聊: the user asks one member to open a topic. One call per press.
    chatter(id: unknown) {
        const g = this.group(id);
        check(!this.busy(g.id));
        this.round = this.run(g, null);
    }
    stop(id: unknown) {
        const l = typeof id === 'string' ? this.live.get(id) : undefined;
        if (l) {
            l.cancel = true;
            l.stop?.();
        }
    }
    close() {
        for (const id of [...this.live.keys()]) this.stop(id);
    }
    private add(g: Group, m: Omit<ChatMessage, 'id' | 'seq' | 'at'> | ChatMessage) {
        const full = { ...m, id: uuid(), seq: g.seq++, at: this.now() } as ChatMessage;
        g.messages.push(full);
        if (g.messages.length > messageCap) {
            const gone = new Set(g.messages.splice(0, g.messages.length - messageCap).map(x => x.id));
            g.pins = g.pins.filter(p => !gone.has(p));
        }
        return full;
    }
    private world(s: ReturnType<Deps['snapshot']>, lang: Lang): WorldEvent[] {
        let announcements: ReturnType<typeof readLife>['announcements'] = [];
        try {
            announcements = readLife(this.root).announcements;
        } catch {
            /* F2 life.json missing or unreadable: no events */
        }
        let rows: ReturnType<typeof history> = [];
        try {
            rows = history(s);
        } catch {
            /* counts are optional */
        }
        return worldEvents({ announcements, rows, islands: s.settings.islands, now: this.now(), lang });
    }
    private async run(g: Group, text: string | null) {
        const live: Live = {};
        this.live.set(g.id, live);
        try {
            const snap = this.deps.snapshot(),
                lang = snap.settings.language,
                list = groupMembers(snap.settings.islands, lang, g, this.data, snap.models);
            const plan = pickReplies(g, text, list, i =>
                memberStatus(i, snap.quota?.[i.id], this.data.sleepyPct ?? sleepyDefault),
            );
            if (plan.none) {
                this.add(g, { kind: 'notice', notice: plan.none });
                return;
            }
            const world = this.world(snap, lang),
                nameOf = speakerNameLookup(snap.settings.islands, lang, list, snap.models);
            for (const step of plan.steps) {
                if (live.cancel) break;
                const m = list.find(x => x.id === step.island)!;
                if (step.notice) {
                    this.add(g, {
                        kind: 'notice',
                        notice: step.notice,
                        island: m.id,
                        character: m.character,
                        pct: step.pct,
                    });
                    this.save();
                    if (step.notice === 'asleep') continue;
                }
                await this.speak(g, m, { world, chatter: text === null, lang, live, nameOf });
            }
        } finally {
            this.live.delete(g.id);
            delete this.typing[g.id];
            this.save();
        }
    }
    // MCP server names per Codex island, read before its first reply while the app runs (see codexMcpNames).
    private codexMcp = new Map<string, string[]>();
    private async codexTurn(
        island: Island,
        o: { system: string; model?: string; resume?: string; effort?: string },
        cwd: string,
        text: string,
        live: Live,
    ): Promise<ChatTurn> {
        let off = this.codexMcp.get(island.id);
        if (!off) {
            off = await codexMcpNames(island, cwd, o.system);
            this.codexMcp.set(island.id, off);
        }
        if (live.cancel)
            return {
                text: '',
                usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
                limit: false,
                error: 'stopped',
            };
        const r = await runCodexChat(island, { ...o, mcpOff: off }, cwd, text, { live });
        if (r.mcp.length) this.codexMcp.set(island.id, [...off, ...r.mcp]);
        return r;
    }
    // ACP members: their own empty folder per island; DeepSeek's patch file per member, rewritten before each reply so a
    // changed persona card applies (a resumed dsh session keeps the system prompt it started with until it restarts).
    private acpTurn(
        m: Member,
        o: { system: string; model?: string; resume?: string },
        text: string,
        live: Live,
    ): Promise<ChatTurn> {
        const cwd = acpChatFolder(this.root, m.island.id);
        fs.mkdirSync(cwd, { recursive: true });
        let patch: string | undefined;
        if (m.island.preset === 'dsh') {
            patch = dshPatchFile(this.root, m.id);
            fs.mkdirSync(path.dirname(patch), { recursive: true });
            atomic(patch, JSON.parse(dshChatPatch(o.system)));
        }
        return runAcpChat(m.island, { ...o, patch }, cwd, text, { live });
    }
    private async speak(
        g: Group,
        m: Member,
        o: {
            world: WorldEvent[];
            chatter: boolean;
            lang: Lang;
            live: Live;
            nameOf: (character: string, island: string) => string;
        },
    ) {
        this.typing[g.id] = m.id;
        this.deps.push?.(this.view());
        const model = m.model ?? (m.island.model || undefined);
        // A member whose figure or model changed since its session began starts a new one (no Fable session for Opus).
        let s: MemberSession | undefined = g.sessions[m.id];
        if (s && (s.character !== m.character || (s.model ?? '') !== (model ?? ''))) s = undefined;
        const cwd = chatFolder(this.root);
        fs.mkdirSync(cwd, { recursive: true });
        const system = systemPrompt(m.name, personaFor(m.character, this.data.personas), o.lang);
        const entry = modelEntry(m.island, this.deps.snapshot()?.models?.[m.island.id], model),
            effort = chatEffort(entry && modelEfforts(m.island, entry));
        for (let attempt = 0; attempt < 2; attempt++) {
            const fresh = attempt > 0 || needsRestart(s),
                p = turnPrompt({ g, me: m, fresh, world: o.world, chatter: o.chatter, nameOf: o.nameOf });
            const resume = fresh ? undefined : s?.session;
            const r =
                m.island.provider === 'codex'
                    ? await this.codexTurn(m.island, { system, model, resume, effort }, cwd, p.text, o.live)
                    : m.island.provider === 'acp'
                      ? await this.acpTurn(m, { system, model, resume }, p.text, o.live)
                      : await runChat(m.island, chatArgs({ system, model, resume, effort }), cwd, p.text, {
                            resume,
                            live: o.live,
                            quota: info => this.deps.quota?.(m.island.id, info),
                        });
            if (o.live.cancel) return;
            if (r.limit) {
                this.add(g, { kind: 'notice', notice: 'asleep', island: m.id, character: m.character });
                return;
            }
            // A resumed session that fails (gone, moved data folder) is started again once from the layers.
            if (r.error || !r.text.trim()) {
                if (resume && !attempt) {
                    s = undefined;
                    continue;
                }
                this.add(g, {
                    kind: 'notice',
                    notice: 'failed',
                    island: m.id,
                    character: m.character,
                    ...(r.error ? { detail: r.error.slice(0, 400) } : {}),
                });
                return;
            }
            const reply = this.add(g, {
                kind: 'member',
                island: m.id,
                character: m.character,
                text: r.text.trim().slice(0, textMax * 4),
                usage: r.usage,
            });
            g.sessions[m.id] = {
                ...(r.session ? { session: r.session } : {}),
                character: m.character,
                ...(model ? { model } : {}),
                turns: (fresh ? 0 : s!.turns) + 1,
                chars: (fresh ? 0 : s!.chars) + p.text.length + r.text.length,
                seen: reply.seq,
                pinKey: pinKey(g),
                worldAt: p.worldAt,
            };
            this.save();
            return;
        }
    }
}
