import { execFile } from 'node:child_process';
import { version } from '../../../package.json';
import { isEndpoint } from '../../shared/agents';
import { codexAgentVersion } from '../../shared/cli-versions';
import { tr } from '../../shared/i18n';
import type {
    Counts,
    ExternalActions,
    ExternalChoice,
    ExternalHistory,
    ExternalRow,
    Island,
} from '../../shared/types';
import { acpInitialize, AcpConfig } from '../providers/acp-config';
import { command, Wire } from '../providers/wire';
import {
    acpActions,
    acpCapabilities,
    checkAcpRoute,
    checkCodexAccess,
    checkCodexThread,
    codexActivity,
    codexSessions,
    counter,
    interactive,
    requireSession,
    sameFolder,
    unavailable,
    validRemote,
} from './guards';

export type Candidate = ExternalRow & { page?: string };
export interface Opened {
    remote?: string;
    actualModel?: string;
    baseline?: Counts;
}
const owner = 'external';
const bounded = (s: unknown, max: number) =>
    typeof s === 'string'
        ? s
              .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
              .trim()
              .slice(0, max)
        : '';
function candidate(t: any, cwd: string, codex: boolean): ExternalRow | undefined {
    const id = codex ? t?.id : t?.sessionId;
    if (
        !validRemote(id) ||
        !sameFolder(t.cwd, cwd) ||
        t.parentThreadId ||
        t.parentSessionId ||
        t.origin === 'subagent' ||
        Object.hasOwn(t._meta ?? {}, 'opencode/child-session')
    )
        return;
    if (codex && (t.ephemeral || !interactive.includes(t.source) || t.status?.type === 'systemError')) return;
    const at = codex ? t.updatedAt * 1000 : Date.parse(t.updatedAt);
    return {
        id,
        cwd,
        title: (codex ? bounded(t.name, 120) || bounded(t.preview, 120) : bounded(t.title, 120)) || id,
        updatedAt: Number.isFinite(new Date(at).getTime()) && at > 0 ? at : undefined,
        activity: codex ? codexActivity(t.status) : 'unknown',
        model: codex ? bounded(t.model, 150) || undefined : undefined,
    };
}

// Text only. Neither tools, images, thoughts, links nor provider-defined objects cross the bridge.
class Preview {
    value: ExternalHistory = { messages: [], clipped: false };
    add(role: 'user' | 'assistant', text: unknown, chunk = false) {
        if (typeof text !== 'string' || !text) return;
        const rows = this.value.messages;
        const prev = chunk && rows.at(-1)?.role === role ? rows.pop()!.text : '';
        if (prev.length + text.length > 2400) this.value.clipped = true;
        rows.push({ role, text: prev + text.slice(0, 2400 - prev.length) });
        if (rows.length > 12) {
            rows.shift();
            this.value.clipped = true;
        }
    }
}

// Claude's print-mode CLI has no list/read API. Only accept a known UUID and
// flags advertised by this exact executable. Never look inside its home.
export async function claudeActions(
    island: Island,
    cwd: string,
    signal: AbortSignal,
): Promise<ExternalActions> {
    if (isEndpoint(island)) return unavailable;
    const cmd = command(island, ['--help']);
    const help = await new Promise<string>((resolve, reject) =>
        execFile(
            cmd.exe,
            cmd.args,
            { cwd, env: cmd.env, windowsHide: true, shell: false, signal, timeout: 10000, maxBuffer: 262144 },
            (e, out) => (e ? reject(e) : resolve(out)),
        ),
    );
    const resume = /(?:^|\s)--resume(?:\s|,|$)/m.test(help);
    return { ...unavailable, resume, fork: resume && /(?:^|\s)--fork-session(?:\s|,|$)/m.test(help) };
}

// A picker owns its own short-lived connection, never the live turn pool. In particular,
// a replay cannot reach the journal, raw log, quota, approval UI or model/command caches.
export class PickerConnection {
    private wire?: Wire;
    private capture?: (m: any) => void;
    private canClose = false;
    actions = unavailable;
    version?: string;
    constructor(
        readonly island: Island,
        readonly cwd: string,
        private signal: AbortSignal,
    ) {}

    private async rpc(method: string, params: object, onReply?: () => void) {
        requireSession(!this.signal.aborted && this.wire, 'external.cancelled');
        const result = await this.wire.rpc(owner, method, params, onReply);
        requireSession(!this.signal.aborted, 'external.cancelled');
        return result;
    }
    close = () => {
        this.signal.removeEventListener('abort', this.close);
        this.capture = undefined;
        this.wire?.close();
        this.wire = undefined;
    };
    async connect() {
        const { island, cwd, signal } = this;
        requireSession(!signal.aborted, 'external.cancelled');
        if (island.provider === 'claude') {
            this.actions = await claudeActions(island, cwd, signal);
            return;
        }
        const codex = island.provider === 'codex';
        const wire: Wire = (this.wire = new Wire(
            island,
            codex ? ['app-server'] : island.args,
            cwd,
            owner,
            () => {},
            () => undefined,
            m => {
                if (signal.aborted || this.wire !== wire) return;
                if (m.method && m.id != null) {
                    wire.write(owner, {
                        id: m.id,
                        ...(m.method === 'session/request_permission'
                            ? { result: { outcome: { outcome: 'cancelled' } } }
                            : { error: { code: -32601, message: 'Unsupported request' } }),
                    });
                } else this.capture?.(m);
            },
            () => {},
        ));
        signal.addEventListener('abort', this.close, { once: true });
        if (codex) {
            const v = await this.rpc('initialize', {
                clientInfo: { name: 'coopland', title: tr('provider.coopland'), version },
                capabilities: { experimentalApi: true, requestAttestation: false },
            });
            this.version = codexAgentVersion(v?.userAgent);
            wire.write(owner, { method: 'initialized' });
            // App Server does not advertise individual routes. Require the schema version
            // we know, then disable a rejected method rather than trying an older fallback.
            if (codexSessions(this.version))
                this.actions = { list: true, view: true, resume: true, fork: true, handoff: true };
        } else {
            const v = await this.rpc('initialize', acpInitialize);
            if (v?.protocolVersion !== 1) return;
            this.version = bounded(v.agentInfo?.version, 60) || undefined;
            const caps = acpCapabilities(v.agentCapabilities);
            this.actions = acpActions(caps);
            this.canClose = caps.close;
        }
    }
    async list(cursor?: string) {
        requireSession(this.actions.list, 'external.noList');
        const codex = this.island.provider === 'codex';
        const params = { cwd: this.cwd, ...(cursor ? { cursor } : {}) };
        const page = codex
            ? await this.rpc('thread/list', {
                  ...params,
                  limit: 30,
                  archived: false,
                  sortKey: 'updated_at',
                  sortDirection: 'desc',
                  sourceKinds: interactive,
                  currentAccountOnly: true,
                  useStateDbOnly: true,
              })
            : await this.rpc('session/list', params);
        const rows = codex ? page?.data : page?.sessions;
        requireSession(Array.isArray(rows) && rows.length <= 500, 'external.badPage');
        const next = page.nextCursor;
        requireSession(
            next == null || (typeof next === 'string' && next.length > 0 && next.length <= 4096),
            'external.badPage',
        );
        return {
            rows: rows.flatMap(t => candidate(t, this.cwd, codex) ?? []),
            next: next as string | undefined,
        };
    }
    async inspect(row: Candidate) {
        if (this.island.provider === 'claude') return row;
        let next: ExternalRow | undefined;
        if (this.island.provider === 'codex') {
            const thread = (await this.rpc('thread/read', { threadId: row.id, includeTurns: false }))?.thread;
            requireSession(!thread || sameFolder(thread.cwd, this.cwd), 'external.mismatch');
            next = candidate(thread, this.cwd, true);
        } else next = (await this.list(row.page)).rows.find(r => r.id === row.id);
        requireSession(next && next.id === row.id, 'external.notFound');
        return next;
    }
    async view(row: Candidate) {
        requireSession(this.actions.view, 'external.noView');
        const preview = new Preview();
        if (this.island.provider === 'codex') {
            const threadId = row.id;
            const page = await this.rpc('thread/turns/list', {
                threadId,
                limit: 6,
                sortDirection: 'desc',
                itemsView: 'notLoaded',
            });
            requireSession(Array.isArray(page?.data));
            if (page.nextCursor || page.data.length > 6) preview.value.clipped = true;
            for (const turn of page.data.slice(0, 6).reverse()) {
                const turnId = turn?.id;
                requireSession(validRemote(turnId));
                const items = await this.rpc('thread/items/list', {
                    threadId,
                    turnId,
                    limit: 12,
                    sortDirection: 'desc',
                    deferOutput: {},
                });
                requireSession(Array.isArray(items?.data));
                if (items.nextCursor || items.data.length > 12) preview.value.clipped = true;
                for (const e of items.data.slice(0, 12).reverse()) {
                    if (e?.turnId !== turnId) continue;
                    const i = e.item;
                    if (i?.type === 'agentMessage') preview.add('assistant', i.text);
                    if (i?.type === 'userMessage' && Array.isArray(i.content))
                        preview.add(
                            'user',
                            i.content
                                .filter((c: any) => c?.type === 'text' && typeof c.text === 'string')
                                .map((c: any) => c.text)
                                .join('\n'),
                        );
                }
            }
        } else {
            const sessionId = row.id;
            this.capture = m => {
                if (m.method !== 'session/update' || m.params?.sessionId !== sessionId) return;
                const u = m.params.update;
                if (u?.content?.type !== 'text') return;
                if (u.sessionUpdate === 'user_message_chunk') preview.add('user', u.content.text, true);
                if (u.sessionUpdate === 'agent_message_chunk') preview.add('assistant', u.content.text, true);
            };
            const loaded = await this.rpc('session/load', { sessionId, cwd: this.cwd, mcpServers: [] });
            this.capture = undefined;
            requireSession(loaded && (loaded.sessionId === undefined || loaded.sessionId === sessionId));
            requireSession(loaded.cwd === undefined || sameFolder(loaded.cwd, this.cwd), 'external.mismatch');
            if (this.canClose) await this.rpc('session/close', { sessionId });
        }
        return preview.value;
    }
    async link({ mode, remoteId, model }: ExternalChoice): Promise<Opened> {
        requireSession(this.actions[mode], 'external.unavailable');
        const fork = mode === 'fork';
        if (this.island.provider === 'claude') return { remote: fork ? undefined : remoteId }; // --fork-session returns the new ID on the first turn.
        if (this.island.provider === 'codex') {
            const counters = new Map<string, Counts | undefined>();
            this.capture = m => {
                const id = m.params?.threadId;
                if (m.method === 'thread/tokenUsage/updated' && validRemote(id))
                    counters.set(id, counter(m.params.tokenUsage?.total));
            };
            const result = await this.rpc(fork ? 'thread/fork' : 'thread/resume', {
                threadId: remoteId,
                cwd: this.cwd,
                excludeTurns: true,
                ...(fork ? { ephemeral: false } : {}),
                approvalPolicy: 'untrusted',
                approvalsReviewer: 'user',
                sandbox: 'workspace-write',
                ...(model ? { model } : {}),
            });
            const remote = result?.thread?.id;
            checkCodexThread(result?.thread, fork ? remote : remoteId, this.cwd);
            if (fork) requireSession(remote !== remoteId && result.thread.forkedFromId === remoteId);
            checkCodexAccess(result, this.cwd, 'untrusted', 'workspace-write');
            requireSession(!model || model === result.model, 'external.wrongModel');
            // Keep collecting the immediate counter through this RPC boundary, even if
            // the notification arrives one stdout chunk after the resume response.
            await this.rpc('thread/unsubscribe', { threadId: remote });
            return {
                remote,
                actualModel: bounded(result.model, 150) || undefined,
                baseline: counters.get(remote),
            };
        }
        // ACP peers can publish selectors in an update just before the setup reply
        // instead of returning them inline. Do not accept another session's choices.
        const early: { id: string; update: any }[] = [];
        let atReply = 0;
        this.capture = m => {
            const id = m.params?.sessionId,
                update = m.params?.update;
            if (
                m.method === 'session/update' &&
                validRemote(id) &&
                ['config_option_update', 'current_mode_update'].includes(update?.sessionUpdate) &&
                early.length <= 32
            )
                early.push({ id, update });
        };
        const v = await this.rpc(
            fork ? 'session/fork' : 'session/resume',
            {
                sessionId: remoteId,
                cwd: this.cwd,
                mcpServers: [],
            },
            () => {
                atReply = early.length;
            },
        );
        this.capture = undefined;
        requireSession(v && typeof v === 'object' && !Array.isArray(v) && early.length <= 32);
        const remote = v.sessionId ?? (fork ? undefined : remoteId);
        requireSession(validRemote(remote) && (fork ? remote !== remoteId : remote === remoteId));
        requireSession(v.cwd === undefined || sameFolder(v.cwd, this.cwd), 'external.mismatch');
        const config = new AcpConfig(this.island);
        for (const { id, update } of early.slice(0, atReply)) if (id === remote) config.update(update);
        config.update(v);
        for (const { id, update } of early.slice(atReply)) if (id === remote) config.update(update);
        const access = config.options.get('mode');
        const reportedMode = early
            .filter(e => e.id === remote && e.update.sessionUpdate === 'current_mode_update')
            .at(-1)?.update.currentModeId;
        requireSession(
            access
                ? access.options.some(o => o.value === 'default')
                : !reportedMode || reportedMode === 'default',
            'external.unsafeMode',
        );
        if (model) requireSession(config.offersModel(model), 'external.wrongModel');
        checkAcpRoute(config, this.island.preset, model);
        // Changing config can mutate the session. Defer setters to the actual Send.
        return { remote, actualModel: config.options.get('model')?.currentValue };
    }
}
