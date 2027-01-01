import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { version } from '../../package.json';
import { imageUrl, type ChatImage } from '../shared/attachments';
import type { ChatUsage } from '../shared/group-chat';
import type { Msg } from '../shared/i18n';
import { dshCharacter } from '../shared/island-art';
import type { Island } from '../shared/types';
import { acpChatOpening, acpChatThinking } from './acp-chat-config';
import { codexChatThread, mcpName } from './codex-chat-config';
import { modelForDsh } from './providers/acp';
import { acpInitialize, AcpConfig, choiceError, optionRequest } from './providers/acp-config';
import { codexCounts } from './providers/normalize';
import { command, stopTree } from './providers/wire';

// Shared discussion transport. The caller owns the folder, audience, session policy and persistence.
// Claude Code as a chat member: the persona replaces the work system prompt, no tools, safe mode (no CLAUDE.md,
// skills, hooks or MCP), auto memory off for this process only. The chat itself goes over stdin, never argv.
// Cost preference, not an allowlist: don't guess the cost of new levels or opt into deep thinking.
// Without a known low-cost choice, leave effort to the CLI.
export const chatEffort = (offered: readonly string[] | undefined) =>
    ['none', 'minimal', 'low'].find(e => offered?.includes(e));
// Do not change the established defaults for tea, summaries or ordinary conversation.
export const budgetEffort = (offered?: readonly string[]) =>
    offered?.includes('off') ? 'off' : chatEffort(offered);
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
export type SeatBlock = 'changed' | 'asleep' | 'resting';
// Group-only checks before a delayed handshake hands over any message or attachment.
export type GroupGuard = {
    check: () => SeatBlock | undefined;
    model: string;
    lowCost?: boolean;
    shortContext?: boolean;
};
export interface ChatTurn {
    text: string;
    session?: string;
    usage: ChatUsage;
    limit: boolean;
    error?: string;
    modelUnavailable?: true;
    choiceFailure?: Msg;
    selection?: ReturnType<AcpConfig['selection']>;
    blocked?: SeatBlock;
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
        tea?: boolean;
        images?: ChatImage[];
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
            if (done) return;
            let m: any;
            try {
                m = JSON.parse(l);
            } catch {
                return;
            }
            if (
                m?.type === 'control_request' ||
                m?.parent_tool_use_id ||
                m?.event?.content_block?.type === 'tool_use' ||
                m?.type === 'tool_progress' ||
                (Array.isArray(m?.message?.content) &&
                    m.message.content.some((b: any) => /tool_(use|result)/.test(b?.type)))
            ) {
                if (m.type === 'control_request')
                    child.stdin.write(
                        JSON.stringify({
                            type: 'control_response',
                            response: {
                                subtype: 'success',
                                request_id: m.request_id,
                                response: { behavior: 'deny', message: 'Discussion only' },
                            },
                        }) + '\n',
                    );
                finish({ text: '', error: 'tool: denied' });
                stopTree(child);
                return;
            }
            if (m?.type === 'system' && m.subtype === 'init' && typeof m.session_id === 'string')
                session = m.session_id;
            else if (m?.type === 'rate_limit_event') {
                if (m.isReplay || m.is_replay) return;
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
                message: {
                    role: 'user',
                    content: [
                        { type: 'text', text: prompt },
                        ...(o.images ?? []).map(({ mime, data }) => ({
                            type: 'image',
                            source: { type: 'base64', media_type: mime, data },
                        })),
                    ],
                },
                parent_tool_use_id: null,
                session_id: o.resume ?? '',
            }) + '\n',
        );
    });
}

// Codex as a chat member (12/11): one app-server per reply, its thread resumed by id; the thread settings are in
// codex-chat-config.ts.
const declined = (method: string) => /approval/i.test(method);
const failed = (e: unknown) => JSON.stringify(e ?? null).slice(0, 300);
export const limited = (detail: string) => /usageLimitExceeded|rate.?limit|quota/i.test(detail);
// One Codex app-server in the chat folder. Every request from Codex is turned down: the chat has nothing to approve or
// answer. MCP servers that report a startup status are collected by name, with their latest status.
function appServer(island: Island, cwd: string, on: (m: any) => void, rejected?: () => void) {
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
    const rpc = (method: string, params: object, received?: (result: any) => void) =>
        new Promise<any>(r => {
            const id = ++next;
            pending.set(id, reply => {
                // A turn identifier and its first notifications can arrive in the very same chunk.
                received?.(reply.result);
                r(reply);
            });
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
            rejected?.();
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
    live?: { stop?: () => void },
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
        if (live) live.stop = finish;
        void (async () => {
            if ((await s.init()).error || done) return finish();
            if (
                (await s.rpc('thread/start', codexChatThread({ system, cwd: s.folder, ephemeral: true })))
                    .error ||
                done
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
    x: {
        live?: { stop?: () => void };
        timeoutMs?: number;
        tea?: boolean;
        images?: ChatImage[];
        strict?: boolean;
        group?: GroupGuard;
    } = {},
): Promise<ChatTurn & { mcp: string[] }> {
    return new Promise(resolve => {
        let session = o.resume,
            text = '',
            usage: ChatUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
            prompting = false,
            turnId: string | undefined,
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
        const toolStop = () => {
            if (done) return;
            finish({ text: '', error: 'tool: denied' });
            stopTree(s.child);
        };
        try {
            s = appServer(
                island,
                cwd,
                m => {
                    if (done) return;
                    const p = m?.params ?? {};
                    if (x.group) {
                        if (session && p.threadId && p.threadId !== session) return;
                        if (!prompting && m?.method !== 'mcpServer/startupStatus/updated') return;
                        const id = p.turnId ?? p.turn?.id;
                        if (turnId && id && turnId !== id) return;
                    }
                    if (
                        (x.tea || x.group) &&
                        ((['item/started', 'item/completed'].includes(m?.method) &&
                            ![
                                'agentMessage',
                                'userMessage',
                                'reasoning',
                                'contextCompaction',
                                'plan',
                            ].includes(p.item?.type)) ||
                            /^item\/(commandExecution|fileChange|mcpToolCall|collabAgentToolCall)\//.test(
                                m?.method,
                            ) ||
                            (m?.method === 'mcpServer/startupStatus/updated' && p.status === 'ready'))
                    )
                        return toolStop();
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
                },
                x.tea ? toolStop : undefined,
            );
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
            if (done) return;
            if (init.error) return finish({ error: failed(init.error) });
            const start = await s.rpc(
                o.resume ? 'thread/resume' : 'thread/start',
                codexChatThread({ ...o, cwd: s.folder, ephemeral: x.tea || x.group?.shortContext }),
            );
            if (done) return;
            if (start.error) return finish({ error: failed(start.error) });
            const actual = start.result?.model;
            if (
                o.model &&
                actual !== o.model &&
                (x.group || (actual && (x.tea || x.strict || island.residents)))
            )
                return finish({ modelUnavailable: true });
            session = start.result?.thread?.id ?? session;
            if (x.group && (!session || (o.resume && session !== o.resume)))
                return finish({ blocked: 'changed' });
            if (x.tea && (!session || s.mcp.size)) return toolStop();
            const blocked = x.group?.check();
            if (blocked) return finish({ blocked });
            prompting = true;
            const turn = await s.rpc(
                'turn/start',
                {
                    threadId: session,
                    input: [
                        { type: 'text', text: prompt, text_elements: [] },
                        ...(x.images ?? []).map(image => ({ type: 'image', url: imageUrl(image) })),
                    ],
                    approvalPolicy: 'never',
                    sandboxPolicy: { type: 'readOnly', networkAccess: false },
                    ...(o.effort ? { effort: o.effort } : {}),
                },
                result => {
                    turnId = result?.turn?.id;
                },
            );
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
export function runAcpChat(
    island: Island,
    o: {
        system: string;
        model?: string;
        resume?: string;
        patch?: string;
        expectedRole?: string;
        effort?: string;
    },
    cwd: string,
    prompt: string,
    x: {
        live?: { stop?: () => void };
        timeoutMs?: number;
        tea?: boolean;
        images?: ChatImage[];
        strict?: boolean;
        group?: GroupGuard;
        beforePrompt?: () => void;
    } = {},
): Promise<ChatTurn> {
    if (x.tea && x.images?.length)
        return Promise.resolve({ text: '', usage: noUsage(), limit: false, error: 'image' });
    return new Promise(resolve => {
        let session = o.resume,
            text = '',
            usage = noUsage(),
            done = false,
            prompting = false,
            used = 0,
            stderr = '',
            next = 0;
        let want: string | undefined,
            requiredLevel = o.effort;
        const config = new AcpConfig(island);
        let selection: ChatTurn['selection'];
        const early = new Map<string, unknown>();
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
                if (done) return r({ error: 'stopped' });
                const id = ++next;
                const sentAt = config.revision;
                pending.set(id, reply => {
                    // Apply responses in wire order, before a subsequent notification in the same chunk.
                    if (method === 'session/prompt') prompting = false;
                    else if (!reply.error && method !== 'initialize') {
                        if (method === 'session/new') {
                            session = reply.result?.sessionId;
                            if (session) config.update(early.get(session));
                            early.clear();
                        }
                        if (reply.result?.sessionId !== undefined && reply.result.sessionId !== session)
                            return r({ error: 'session mismatch' });
                        if (method.startsWith('session/set_')) {
                            if (sentAt === config.revision) config.update(reply.result);
                        } else config.update(config.setupReply(reply.result));
                    }
                    r(reply);
                });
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
            resolve({ text, session, usage, limit: false, ...(selection && { selection }), ...r });
        };
        const toolStop = (what: string) => {
            cancel();
            finish({ text: '', error: 'tool: ' + what.slice(0, 120) });
        };
        const unavailable = (choiceFailure: Msg) => {
            if (prompting) cancel();
            finish({ text: '', modelUnavailable: true, choiceFailure });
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
            if (done) return;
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
                    const no = (Array.isArray(m.params?.options) ? m.params.options : []).find(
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
                    if (prompting || x.tea || x.group)
                        toolStop(
                            String(m.params?.toolCall?.title ?? m.params?.toolCall?.kind ?? 'permission'),
                        );
                } else {
                    write({
                        jsonrpc: '2.0',
                        id: m.id,
                        error: { code: -32601, message: 'Not available in group chat' },
                    });
                    if (x.tea) toolStop('request');
                }
                return;
            }
            const u = m?.method === 'session/update' ? m.params?.update : undefined;
            if (u && session && m.params.sessionId !== session) return;
            if (u?.sessionUpdate === 'config_option_update') {
                if (!session) {
                    if (typeof m.params.sessionId === 'string') early.set(m.params.sessionId, u);
                    return;
                }
                config.update(u);
                if (prompting) selection = config.selection();
                const bad = config.mismatch(want, requiredLevel);
                if (prompting && bad) return unavailable(bad);
                return;
            }
            if ((x.tea || x.strict) && u) {
                if (
                    u.sessionUpdate === 'tool_call_update' ||
                    (u.sessionUpdate === 'tool_call' && !acpChatThinking(u.kind))
                )
                    return toolStop('denied');
            }
            // A loaded session replays its history first; only what comes after this reply's prompt counts.
            if (!u || !prompting) return;
            if (
                u.sessionUpdate === 'agent_message_chunk' &&
                u.content?.type === 'text' &&
                typeof u.content.text === 'string'
            )
                text += u.content.text;
            else if (
                (u.sessionUpdate === 'tool_call' ||
                    (x.group && u.sessionUpdate === 'tool_call_update' && u.kind)) &&
                !acpChatThinking(u.kind)
            )
                toolStop(String(u.title ?? u.kind ?? 'tool'));
            else if (u.sessionUpdate === 'usage_update' && Number.isSafeInteger(u.used))
                used = Math.max(used, u.used);
        });
        void (async () => {
            const init = await rpc('initialize', acpInitialize);
            if (init.error) return finish({ error: failed(init.error) });
            if (init.result?.protocolVersion !== 1) return finish({ error: 'ACP version' });
            const caps = init.result?.agentCapabilities ?? {},
                folder = fs.realpathSync.native(cwd),
                conn = { cwd: folder, mcpServers: [] };
            if (x.images?.length && caps.promptCapabilities?.image !== true)
                return finish({ error: 'image' });
            if (o.resume) {
                const r = caps.sessionCapabilities?.resume
                    ? await rpc('session/resume', { sessionId: o.resume, ...conn })
                    : caps.loadSession
                      ? await rpc('session/load', { sessionId: o.resume, ...conn })
                      : { error: 'no resume' };
                if (r.error) return finish({ error: failed(r.error) });
                if (r.result?.sessionId !== undefined && r.result.sessionId !== session)
                    return finish({ error: 'session mismatch' });
            } else {
                const r = await rpc('session/new', conn);
                if (r.error || typeof session !== 'string' || !session)
                    return finish({ error: failed(r.error ?? 'no session') });
            }
            if (o.model || o.effort || dsh || x.group) await config.settle(() => config.options.has('model'));
            if (done) return;
            // The member's model: dsh needs its account route; others switch only to a model the agent offers.
            const field = config.options.get('model'),
                choices = field?.options ?? [];
            want = dsh
                ? modelForDsh(o.model ?? '', choices, field?.currentValue)
                : o.model || field?.currentValue;
            if (
                x.group &&
                dsh &&
                !o.model &&
                (!choices.some(c => c.group === 'deepseek-account' && c.value === want) ||
                    (x.group.model && x.group.model !== want))
            )
                return finish({ modelUnavailable: true });
            // Never prompt the default account or API route on behalf of an unavailable explicit role.
            // Match the entire wire ID, not just the display name or the last part of the provider pair.
            if (want && !config.offersModel(want)) return unavailable(choiceError('model', want));
            if (dsh && !o.model && o.expectedRole) {
                // An account default can change since the picker was opened. Only legacy speakers
                // follow that change automatically; a pinned Pro must not reply on Flash or vice versa.
                const rows = choices.map(c => ({ model: c.value, name: c.name }));
                if (!want || dshCharacter(want, rows).key !== o.expectedRole)
                    return finish({ modelUnavailable: true });
            }
            const switching = !!want && want !== field?.currentValue;
            if (field && want && switching) {
                const r = await rpc(...optionRequest(session!, field, want));
                if (r.error) return unavailable(choiceError('model', want));
                config.acknowledge(field, want);
                await config.settle(() => !config.mismatch(want), 45);
                if (done) return;
                const bad = config.mismatch(want);
                if (bad) return unavailable(bad);
            }
            // Empty means provider default. Only casual callers omit effort to request a cheap
            // level, and a model switch may have already chosen its own default.
            const requested = o.effort;
            if (requested) {
                await config.settle(() => !!config.offersLevel(requested));
                if (done) return;
                const changed = config.mismatch(want);
                if (changed) return unavailable(changed);
            }
            const thought = config.options.get('thought_level'),
                offered = want
                    ? thought?.options.map(c => c.value).filter(v => config.offersLevel(v))
                    : undefined;
            // Only the group's explicit cost option may request a lower level after a switch.
            // Verify both fields: some providers reset the model when changing the level.
            if (x.group?.lowCost && o.effort === undefined) requiredLevel = budgetEffort(offered);
            const level = requiredLevel ?? (switching ? undefined : chatEffort(offered));
            if (requested && !config.offersLevel(requested))
                return unavailable(choiceError('thought_level', requested));
            if (thought && level && level !== thought.currentValue) {
                const r = await rpc(...optionRequest(session!, thought, level));
                if (requiredLevel && r.error) return unavailable(choiceError('thought_level', requiredLevel));
                if (!r.error) await config.settle(() => !config.mismatch(want, level), 45);
            }
            if (done) return;
            const bad = config.mismatch(want, requiredLevel);
            if (bad) return unavailable(bad);
            selection = config.selection();
            const selected = config.options.get('model');
            if (
                x.images?.length &&
                selected?.options.find(m => m.value === (want || selected.currentValue))?.images === false
            )
                return finish({ error: 'image' });
            const blocked = x.group?.check();
            if (blocked) return finish({ blocked });
            x.beforePrompt?.();
            prompting = true;
            const r = await rpc('session/prompt', {
                sessionId: session,
                prompt: [
                    { type: 'text', text: o.resume || o.patch ? prompt : acpChatOpening(o.system, prompt) },
                    ...(x.images ?? []).map(({ mime, data }) => ({ type: 'image', mimeType: mime, data })),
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
