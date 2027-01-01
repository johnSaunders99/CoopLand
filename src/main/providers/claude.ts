import { claudeModels, type Models } from '../model-probe';
import { modelRefusesImages } from './image-input';
import { claudeMcp, claudeWorkerEnv, publicText, taskPermission } from '../collab-mcp';
import { staleNativeWork } from '../../shared/work-order';
import { workName, workTitle } from '../../shared/work-title';
import { runningWork, visibleWork, type WorkItem } from '../../shared/work';
import { plus, zero, type Counts } from '../../shared/types';
import { category, clCounts } from './normalize';
import { allowedLevel, isEndpoint, effortChoices } from '../../shared/agents';
import { tr, fields, msg, MessageError } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { safeClaudeRate, pathLabel } from './normalize';
import { preview } from '../preview';
import { Wire, fake } from './wire';
import { approval, commandList, type Hooks, type Run, type ProviderAdapter } from './types';
import { nativeLink, requireSession, sameFolder } from '../external/guards';
import { id as sessionId, sameCatalog } from '../store';
import { sameProxy } from '../../shared/cli-proxy';
import { claudeReportRate, readingState } from '../../shared/quota';

// Even a late response after a timeout must bypass the chat log and send ACK.
const usagePrefix = 'coopland-usage:';
function privateUsage(m: any) {
    const id = m?.type === 'control_response' ? m.response?.request_id : m?.request_id;
    return typeof id === 'string' && id.startsWith(usagePrefix);
}
function instructions(r: Run) {
    if (fake()) return [];
    const paths = [];
    for (let d = fs.realpathSync.native(r.cwd); ;) {
        for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md']) paths.push(path.join(d, name));
        const parent = path.dirname(d);
        if (d === parent) break;
        d = parent;
    }
    paths.push(
        path.join(
            r.island.home || process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
            'CLAUDE.md',
        ),
    );
    return [...new Set(paths)].filter(f => {
        try {
            return fs.statSync(f).isFile();
        } catch {
            return false;
        }
    });
}
// Startup, quota and background updates can precede an image rejection.
function imageAcknowledged(m: any) {
    if (!m || m.parent_tool_use_id || m.request?.parent_tool_use_id || m.error || m.is_error) return false;
    return (
        m.type === 'stream_event' ||
        m.type === 'control_request' ||
        (m.type === 'assistant' && m.message?.model !== '<synthetic>') ||
        (m.type === 'result' && m.subtype === 'success')
    );
}
export class Claude implements ProviderAdapter {
    wire?: Wire;
    run?: Run;
    private awaitingAck?: Run;
    private catalog: Models = [];
    private previous?: Run;
    private usageAt?: number;
    private cancelUsage?: () => void;

    usageReady(i: Run['island']) {
        const last = this.previous;
        return !!(
            last &&
            i.provider === 'claude' &&
            !isEndpoint(i) &&
            last.island.id === i.id &&
            sameCatalog(last.island, i) &&
            sameProxy(last.island, i) &&
            last.remoteTurn &&
            last.remoteTurn === last.thread.remote &&
            !this.run &&
            !this.busy &&
            !this.followup &&
            !this.controls.size &&
            !this.cancelUsage &&
            readingState(undefined, this.usageAt, Date.now()) === 'available' &&
            this.wire &&
            !this.wire.pending.size &&
            this.wire.checkAlive()
        );
    }

    async readIdleUsage(i: Run['island'], signal: AbortSignal) {
        const wire = this.wire,
            at = this.usageAt,
            previous = this.previous;
        if (!wire || !at || !previous || signal.aborted || !this.usageReady(i)) return;
        const key = usagePrefix + randomUUID();
        let cancel!: () => void;
        const cancelled = new Promise<undefined>(resolve => {
            cancel = () => {
                wire.pending.delete(key);
                resolve(undefined);
            };
        });
        this.cancelUsage = cancel;
        signal.addEventListener('abort', cancel, { once: true });
        const timer = setTimeout(cancel, 4000);
        try {
            const reply = await Promise.race([
                cancelled,
                wire.ask(
                    previous.thread.id,
                    { type: 'control_request', request_id: key, request: { subtype: 'get_usage' } },
                    key,
                ),
            ]);
            if (
                reply?.subtype !== 'success' ||
                !reply.response ||
                signal.aborted ||
                this.wire !== wire ||
                this.previous !== previous ||
                this.run ||
                this.busy ||
                this.followup ||
                wire.dead ||
                this.usageAt !== at
            )
                return;
            return { at, body: reply.response as object };
        } catch (error) {
            // Don't hide a real loss of login behind "empty", or let a retired
            // connection change the replacement account's status.
            if (
                !signal.aborted &&
                this.wire === wire &&
                this.previous === previous &&
                !this.run &&
                category(
                    error instanceof Error ? [error.message, (error as { code?: unknown }).code] : error,
                ) === 'auth'
            )
                throw error;
            // Supplemental only: the separate query still returned no reading.
            return;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            if (this.cancelUsage === cancel) this.cancelUsage = undefined;
        }
    }
    // A result's modelUsage is session-cumulative (including children); usage is main-only.
    // Child message IDs repeat across split content blocks. Keep provisional counts until a result closes the interval.
    private interval = 0;
    private intervalMessages = new Map<Run, Map<string, Counts>>();
    private countChild(r: Run, id: string, value: Counts) {
        let map = this.intervalMessages.get(r);
        if (!map) this.intervalMessages.set(r, (map = new Map()));
        map.set(id, value);
        r.n.childUsage(
            `child:${this.interval}`,
            [...map.values()].reduce((a, b) => plus(a, b), zero()),
        );
    }
    private reconcile(r: Run, m: any) {
        // The CLI reports one interval cost. Keep it on the result, never price-split it across owners.
        r.n.includesBackground = [...this.intervalMessages.keys()].some(owner => owner !== r);
        const models = Object.values(m.model_usage_since_last_result ?? {}) as any[];
        // A model aggregate can separate the main stream from all children, but not different child owners.
        if (
            this.intervalMessages.size === 1 &&
            m.usage &&
            models.length &&
            models.every(v =>
                [v.inputTokens, v.cacheReadInputTokens, v.cacheCreationInputTokens, v.outputTokens].every(
                    Number.isFinite,
                ),
            )
        ) {
            const sum = models.reduce(
                (c, v) =>
                    plus(c, {
                        input: v.inputTokens,
                        cacheRead: v.cacheReadInputTokens,
                        cacheWrite: v.cacheCreationInputTokens,
                        output: v.outputTokens,
                        reasoning: v.thinkingTokens ?? 0,
                    }),
                zero(),
            ) as Counts;
            const main = clCounts(m.usage),
                residual = plus(sum, { ...main, output: main.output + main.reasoning }, -1);
            residual.reasoning = Math.min(residual.reasoning, residual.output);
            residual.output -= residual.reasoning;
            this.intervalMessages.keys().next().value!.n.childUsage(`child:${this.interval}`, residual);
        }
        this.intervalMessages.clear();
        this.interval++;
    }
    private calls = new Map<string, { title?: string; command?: string; parent?: string; model?: string }>();
    private rememberCalls(r: Run, m: any) {
        if (m.type !== 'assistant' || !Array.isArray(m.message?.content)) return;
        for (const b of m.message.content)
            if (b.type === 'tool_use') {
                this.owners.set(b.id, r);
                const title = workName({ origin: b.id }, b.input?.description);
                this.calls.set(b.id, {
                    title,
                    command: b.input?.command,
                    parent: m.parent_tool_use_id ?? undefined,
                    ...(typeof b.input?.model === 'string' && b.input.model ? { model: b.input.model } : {}),
                });
                // Some tasks arrive before the complete tool input. Match only this launch.
                if (title) {
                    const job = [...this.jobs.values()].find(j => j.r === r && j.w.origin === b.id);
                    if (job && job.w.status === 'running' && !job.w.title && workName(job.w, title))
                        this.update(r, { ...job.w, title });
                }
            }
    }
    private owners = new Map<string, Run>();
    private jobs = new Map<string, { w: WorkItem; r: Run }>();
    // task_notification and the automatic init are separate frames. Do not let an intervening click write stdin first.
    followup?: Promise<void>;
    private releaseFollowup?: () => void;
    private followupTimer?: NodeJS.Timeout;
    private finishHandoff() {
        clearTimeout(this.followupTimer);
        this.releaseFollowup?.();
        this.followup = undefined;
        this.releaseFollowup = undefined;
    }
    private expectHandoff() {
        if (this.followup) return;
        this.followup = new Promise(resolve => (this.releaseFollowup = resolve));
        this.followupTimer = setTimeout(() => this.finishHandoff(), 1000);
    }
    private missing = new Map<string, NodeJS.Timeout>();
    private get busy() {
        return [...this.jobs.values()].some(({ w }) => runningWork(w));
    }
    private idle() {
        clearTimeout(this.timer);
        if (!this.run && !this.busy && this.previous)
            this.timer = setTimeout(() => this.close(), this.previous.island.idleMinutes * 60000);
    }
    private update(r: Run, w: WorkItem) {
        if (w.status !== 'running')
            for (const [key, p] of this.controls) if (p.job === w.id) this.closeControl(key, true);
        this.jobs.set(w.id, { w, r });
        if (visibleWork(w)) r.n.emit('work.updated', w);
        this.idle();
    }
    private task(m: any, r: Run) {
        if (m.type === 'system' && m.subtype === 'stop_task_refused') {
            const job = this.jobs.get(m.task_id);
            if (job)
                this.update(job.r, { ...job.w, controlError: m.reason || m.error || tr('work.refused') });
            return true;
        }
        if (m.type !== 'system') return false;
        if (m.subtype === 'background_tasks_changed') {
            if (!Array.isArray(m.tasks)) return true;
            const ids = new Set(m.tasks.map((t: any) => t.task_id));
            for (const { w, r: owner } of this.jobs.values())
                if (w.status === 'running' && w.background && !ids.has(w.id) && !this.missing.has(w.id)) {
                    this.missing.set(
                        w.id,
                        setTimeout(() => {
                            this.missing.delete(w.id);
                            const current = this.jobs.get(w.id)?.w;
                            if (current?.status === 'running')
                                this.update(owner, { ...current, status: 'lost', endedAt: Date.now() });
                        }, 300),
                    );
                }
            for (const task of m.tasks) {
                clearTimeout(this.missing.get(task.task_id));
                this.missing.delete(task.task_id);
                const known = this.jobs.get(task.task_id);
                if (known) {
                    const title = workName(known.w, task.name, task.description) ?? known.w.title;
                    if (!known.w.background || title !== known.w.title)
                        this.update(known.r, { ...known.w, background: true, title });
                } else
                    this.task({ ...task, type: 'system', subtype: 'task_started', is_backgrounded: true }, r);
            }
            return true;
        }
        if (
            !['task_started', 'task_progress', 'task_updated', 'task_notification'].includes(m.subtype) ||
            !m.task_id
        )
            return false;
        const old = this.jobs.get(m.task_id),
            // Descriptions are not unique. Only join a tool through a provider ID.
            origin = m.tool_use_id ?? old?.w.origin,
            call = this.calls.get(origin);
        const parent =
            this.jobs.get(m.parent_task_id) ??
            (call?.parent ? [...this.jobs.values()].find(j => j.w.origin === call.parent) : undefined);
        const owner = old?.r ?? this.owners.get(origin) ?? parent?.r ?? r,
            patch = m.patch ?? {};
        const status =
            (
                {
                    completed: 'completed',
                    failed: 'failed',
                    killed: 'stopped',
                    stopped: 'stopped',
                    running: 'running',
                } as const
            )[(m.status ?? patch.status) as 'running'] ??
            old?.w.status ??
            'running';
        const w: WorkItem = {
            id: m.task_id,
            type: m.task_type === 'local_agent' || m.subagent_type ? 'subagent' : 'command',
            background: m.is_backgrounded ?? patch.is_backgrounded ?? false,
            title: '',
            startedAt: Date.parse(m.written_at) || Date.now(),
            turnId: owner.localTurn!,
            ...old?.w,
            origin: origin ?? m.task_id,
            status,
        };
        if (old && staleNativeWork(old.w, w)) return true;
        if (parent || m.parent_task_id) w.parent = parent?.w.id ?? m.parent_task_id;
        if (call?.command) w.command = call.command;
        if (m.subagent_type) w.agentType = m.subagent_type;
        if (!w.model && call?.model && w.type === 'subagent') w.model = call.model;
        if (m.is_backgrounded != null || patch.is_backgrounded != null)
            w.background = m.is_backgrounded ?? patch.is_backgrounded;
        // Progress describes the current action, not a rename. Keep the raw command for details.
        w.title =
            workName(
                w,
                patch.name,
                patch.description,
                m.name,
                m.subtype !== 'task_progress' && m.description,
                w.title,
                call?.title,
                w.command,
                m.description,
            ) ?? '';
        if (m.usage) w.usage = { total: m.usage.total_tokens, toolUses: m.usage.tool_uses };
        if (m.last_tool_name || m.subtype === 'task_progress') w.activity = m.last_tool_name ?? m.description;
        if (w.type === 'command' && typeof (m.output ?? patch.output) === 'string')
            w.outputTail = (m.output ?? patch.output).slice(-2000);
        if (m.summary) {
            w.summary = m.summary;
            const code = /exit code (-?\d+)/i.exec(m.summary);
            if (code) w.exitCode = Number(code[1]);
        }
        if (Number.isInteger(m.exit_code ?? patch.exit_code)) w.exitCode = m.exit_code ?? patch.exit_code;
        if (status !== 'running') {
            if (status === 'stopped' || status === 'completed') delete w.controlError;
            w.endedAt ??= patch.end_time ?? (Date.parse(m.written_at) || Date.now());
            clearTimeout(this.missing.get(w.id));
            this.missing.delete(w.id);
        }
        if (!this.run && w.background && w.status === 'completed' && old?.w.status === 'running')
            this.expectHandoff();
        if (m.tool_use_id) this.owners.set(m.tool_use_id, owner);
        this.update(owner, w);
        return true;
    }
    async steer(r: Run, text: string) {
        const wire = this.wire;
        if (this.run !== r || !wire || !r.remoteTurn) throw Error(tr('thread.noActiveTurn'));
        const line = {
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text }] },
            parent_tool_use_id: null,
            session_id: r.thread.remote || '',
        };
        await new Promise<void>((resolve, reject) =>
            wire.write(r.thread.id, line, e => (e ? reject(e) : resolve())),
        );
    }
    async workAction(thread: string, id: string, action: 'stop' | 'output') {
        const key = randomUUID();
        if (!this.wire) throw Error(tr('thread.noActiveTurn'));
        const reply = await this.wire.ask(
            thread,
            {
                type: 'control_request',
                request_id: key,
                request: { subtype: action === 'stop' ? 'stop_task' : 'get_task_output', task_id: id },
            },
            key,
        );
        const data = reply.response;
        if (reply.subtype === 'stop_task_refused' || data?.subtype === 'stop_task_refused' || data?.error)
            throw Error(data?.error ?? tr('work.refused'));
        const output = data?.output ?? data?.text ?? data ?? '';
        return action === 'output'
            ? Buffer.from(typeof output === 'string' ? output : JSON.stringify(output))
                  .subarray(0, 65536)
                  .toString('utf8')
            : '';
    }
    config = '';
    timer?: NodeJS.Timeout;
    alive() {
        return this.wire?.checkAlive() ?? true;
    }
    constructor(
        private h: Hooks,
        private closed: () => void = () => {},
        private canBind: (thread: Run['thread'], remote: string) => boolean = () => true,
    ) {}
    async send(r: Run) {
        this.cancelUsage?.();
        this.usageAt = undefined;
        clearTimeout(this.timer);
        const id = r.thread.id;
        if (r.options.effort && !allowedLevel(r.island, r.options.effort))
            throw new MessageError(msg('relay.selectedModelDoesNotSupportThisEffort'));
        const linked = nativeLink(r.thread);
        const fork = linked?.attachMode === 'fork' && !r.thread.remote;
        const source = fork ? linked.remoteId : r.thread.remote;
        if (linked) requireSession(sessionId(source) && !isEndpoint(r.island));
        const endpoint = r.getMcp?.();
        if (endpoint) {
            r.collab = await endpoint;
            if (r.cancel || r.n.ended) {
                r.n.end('interrupted');
                return;
            }
        }
        const env = claudeWorkerEnv(r.thread, r.island),
            config = JSON.stringify([
                { ...r.options, budget: undefined },
                r.island.exe,
                r.island.home,
                ...(r.collab ? [r.collab.token, r.collab.catalog] : []),
                ...(env ? [env] : []),
                // A changed extra-folder list restarts Claude Code (resuming the session) so --add-dir takes effect.
                ...(r.extraDirs?.length ? [r.extraDirs] : []),
            ]);
        if (this.busy && this.config !== config) throw Error(tr('work.wait'));
        if (this.config !== config) {
            const exit = this.wire?.exited();
            this.close();
            if (exit) {
                r.n.emit('activity', fields('label', msg('provider.connecting')));
                await exit;
                if (r.cancel || r.n.ended) {
                    r.n.end('interrupted');
                    return;
                }
            }
        }
        this.previous = this.run = r;
        const opts = r.options;
        this.config = config;
        r.n.emit('instructions', { sources: linked ? [] : instructions(r) });
        if (!this.wire || this.wire.dead) {
            const args = [
                '-p',
                ...claudeMcp(r.collab),
                '--input-format',
                'stream-json',
                '--output-format',
                'stream-json',
                '--verbose',
                '--include-partial-messages',
                '--permission-prompts',
                'host',
                '--permission-prompt-tool',
                'stdio',
                '--permission-mode',
                { read: 'plan', ask: 'manual', full: 'bypassPermissions' }[opts.permission],
                ...(r.thread.workerAccess === 'read'
                    ? [
                          '--disallowedTools',
                          'Edit',
                          'Write',
                          'NotebookEdit',
                          'Bash',
                          'PowerShell',
                          'Agent',
                          'Task',
                      ]
                    : []),
                ...(opts.model ? ['--model', opts.model] : []),
                ...(opts.effort ? ['--effort', opts.effort] : []),
                ...(source ? ['--resume', source] : []),
                ...(fork ? ['--fork-session'] : []),
                // The project's extra folders: Claude Code treats them as working directories and names them itself.
                ...(r.extraDirs ?? []).flatMap(d => ['--add-dir', d]),
            ];
            const w: Wire = new Wire(
                r.island,
                args,
                r.cwd,
                id,
                (owner, dir, m) => {
                    if (privateUsage(m)) return;
                    if (
                        dir === 'in' &&
                        this.wire === w &&
                        this.awaitingAck === this.run &&
                        this.awaitingAck &&
                        (!linked ||
                            (!m.isReplay &&
                                this.awaitingAck.remoteTurn &&
                                m.session_id === this.awaitingAck.thread.remote)) &&
                        ((!linked && !this.awaitingAck.images?.length) || imageAcknowledged(m))
                    ) {
                        this.awaitingAck.accepted?.();
                        this.awaitingAck = undefined;
                    }
                    this.h.raw(
                        owner,
                        dir,
                        m?.type === 'rate_limit_event'
                            ? { type: m.type, rate_limit_info: safeClaudeRate(m.rate_limit_info) }
                            : m?.usage_report
                              ? { ...m, usage_report: claudeReportRate(m.usage_report) ?? null }
                              : m,
                    );
                },
                () => id,
                m => {
                    if (this.wire === w) this.message(m);
                },
                s => {
                    if (this.wire === w) {
                        if (this.run?.thread.remote && !this.run.remoteTurn)
                            this.run.n.emit('error', {
                                category: 'protocol',
                                ...fields(
                                    'message',
                                    msg('provider.providerExitedBeforeReconnectionCompleted'),
                                ),
                                willRetry: false,
                                resume: true,
                            });
                        this.run?.n.end(
                            'failed',
                            linked && !this.run.remoteTurn ? msg('external.failed') : s,
                            'crash',
                        );
                        this.lost();
                        this.run = undefined;
                        this.wire = undefined;
                        clearTimeout(this.timer);
                        this.closed();
                    }
                },
                undefined,
                env,
            );
            this.wire = w;
            const key = randomUUID();
            const init = await w.ask(
                id,
                { type: 'control_request', request_id: key, request: { subtype: 'initialize', hooks: null } },
                key,
            );
            if (linked) {
                requireSession(this.wire === w && !r.n.ended);
                requireSession(
                    r.options.permission === 'full' ||
                        !['bypassPermissions', 'acceptEdits', 'auto'].includes(
                            init.response?.current_permission_mode,
                        ),
                    'external.unsafeMode',
                );
            }
            const list = claudeModels(init.response?.models);
            this.catalog = list;
            if (list.length) this.h.models(r.island.id, list);
        }
        // A session saved by an older build has no reliable cost checkpoint.
        r.n.costBase = r.thread.remote || linked ? (r.thread.lastCostUsd ?? null) : 0;
        if (r.cancel) {
            r.n.end('interrupted');
            this.close();
            return;
        }
        if (opts.effort && !effortChoices(r.island, this.catalog, opts.model).includes(opts.effort))
            throw new MessageError(msg('relay.selectedModelDoesNotSupportThisEffort'));
        if (r.images?.length && modelRefusesImages(this.catalog, opts.model))
            throw new MessageError(msg('attach.unsupported'));
        r.beforePrompt?.();
        if (linked && r.thread.lastCostUsd !== undefined) {
            delete r.thread.lastCostUsd;
            this.h.save();
        }
        this.wire.write(id, {
            type: 'user',
            message: {
                role: 'user',
                content: [
                    { type: 'text', text: r.text },
                    ...(r.images ?? []).map(({ mime, data }) => ({
                        type: 'image',
                        source: { type: 'base64', media_type: mime, data },
                    })),
                ],
            },
            parent_tool_use_id: null,
            session_id: r.thread.remote || '',
        });
        this.awaitingAck = r;
    }
    private controls = new Map<string, { r: Run; job?: string }>();
    retainsRequest(turn: string, id: string) {
        const p = this.controls.get(id);
        return !!p?.job && p.r.localTurn === turn;
    }
    requestOwner(id: string) {
        const c = this.controls.get(id);
        return c && (c.job || c.r === this.run) ? c.r : undefined;
    }
    private closeControl(key: string, deny: boolean) {
        const pending = this.controls.get(key);
        if (!pending) return;
        this.controls.delete(key);
        const { r } = pending;
        if (deny && this.wire && !this.wire.dead)
            this.wire.write(r.thread.id, {
                type: 'control_response',
                response: {
                    subtype: 'success',
                    request_id: key,
                    response: { behavior: 'deny', message: tr('work.refused') },
                },
            });
        if (r.approvals.delete(key))
            r.n.emit('approval.resolved', { id: key, decision: 'closed', by: 'provider' });
        if (r.inputs.delete(key)) r.n.emit('input.resolved', { id: key, closed: true, by: 'provider' });
    }
    private control(m: any, fallback: Run) {
        const q = m.request ?? {},
            key = m.request_id,
            ref = m.parent_tool_use_id ?? q.parent_tool_use_id ?? this.calls.get(q.tool_use_id)?.parent;
        const live = [...this.jobs.values()].filter(j => runningWork(j.w));
        const job =
            live.find(j => j.w.origin === (ref ?? q.tool_use_id) || j.w.id === (m.task_id ?? q.task_id)) ??
            (!this.run && !ref && !m.task_id && !q.task_id && live.length === 1 ? live[0] : undefined);
        const ambiguous =
            live.some(j => j.r !== this.run) && this.owners.get(ref ?? q.tool_use_id) !== this.run;
        if (
            !job &&
            (!this.run || ambiguous || (ref && this.owners.get(ref) !== this.run) || q.task_id || m.task_id)
        ) {
            this.wire!.write(fallback.thread.id, {
                type: 'control_response',
                response: {
                    subtype: 'success',
                    request_id: key,
                    response: { behavior: 'deny', message: tr('work.refused') },
                },
            });
            this.h.workIssue?.(fallback, ref ?? key);
            return;
        }
        const r = job?.r ?? this.run!,
            wire = this.wire!,
            context = {
                ...(job ? { workId: job.w.id, workTitle: workTitle(r.thread.id, job.w) } : {}),
                ...(q.tool_use_id ? { origin: q.tool_use_id } : {}),
            };
        const reply = (frame: any) => {
            wire.write(r.thread.id, frame);
            this.controls.delete(key);
        };
        if (q.subtype === 'can_use_tool') {
            // These calls already enforce caller ownership and delegation consent at the host.
            const local =
                typeof q.tool_name === 'string' && q.tool_name.startsWith('mcp__coopland__')
                    ? q.tool_name.slice('mcp__coopland__'.length)
                    : '';
            if (
                taskPermission(local) &&
                (!r.collab || job || ref || m.agent_id || m.isReplay || r.collab.allows?.(local) === false)
            ) {
                reply({
                    type: 'control_response',
                    response: {
                        subtype: 'success',
                        request_id: key,
                        response: { behavior: 'deny', message: tr('chat.readOnly') },
                    },
                });
                return;
            }
            if (
                r.collab &&
                (r.collab.allows?.(local) ?? true) &&
                ((!job && !ref && !m.agent_id && !m.isReplay && taskPermission(local) === 'read') ||
                    /^coopland_(list_islands|start_worker|send_worker|worker_status|wait_worker|worker_result|stop_worker|list_workers|read_source)$/.test(
                        local,
                    ))
            ) {
                reply({
                    type: 'control_response',
                    response: {
                        subtype: 'success',
                        request_id: key,
                        response: { behavior: 'allow', updatedInput: q.input },
                    },
                });
                return;
            }
            if (
                r.thread?.workerAccess === 'read' &&
                !['Read', 'Grep', 'Glob', 'LS', 'AskUserQuestion'].includes(q.tool_name)
            ) {
                reply({
                    type: 'control_response',
                    response: {
                        subtype: 'success',
                        request_id: key,
                        response: { behavior: 'deny', message: tr('chat.readOnly') },
                    },
                });
                return;
            }
            if (q.tool_name === 'AskUserQuestion') {
                const questions = q.input?.questions;
                if (
                    !Array.isArray(questions) ||
                    !questions.length ||
                    questions.some(
                        v =>
                            !v ||
                            typeof v.question !== 'string' ||
                            !Array.isArray(v.options) ||
                            v.options.some((o: any) => typeof o?.label !== 'string'),
                    ) ||
                    new Set(questions.map(v => v.question)).size !== questions.length
                ) {
                    reply({
                        type: 'control_response',
                        response: { subtype: 'error', request_id: key, error: 'Invalid questions' },
                    });
                    if (job) this.h.workIssue?.(r, job.w.id);
                    return;
                }
                this.controls.set(key, { r, job: job?.w.id });
                r.inputs.set(key, {
                    questions,
                    answer: answers => {
                        reply({
                            type: 'control_response',
                            response: {
                                subtype: 'success',
                                request_id: key,
                                response:
                                    answers === null
                                        ? {
                                              behavior: 'deny',
                                              message: tr('provider.userSkippedThisQuestion'),
                                          }
                                        : { behavior: 'allow', updatedInput: { ...q.input, answers } },
                            },
                        });
                        r.inputs.delete(key);
                        r.n.emit('input.resolved', {
                            id: key,
                            ...(answers === null ? { skipped: true } : { answers }),
                            by: 'user',
                        });
                    },
                });
                r.n.emit('input.requested', { id: key, questions, ...context });
                return;
            }
            // Never convert a single approval into a broader permission mode. Only session-scoped rules for this tool are eligible.
            const suggestions = (q.permission_suggestions || []).filter(
                (s: any) =>
                    s.type === 'addRules' &&
                    s.destination === 'session' &&
                    s.behavior === 'allow' &&
                    s.rules?.length &&
                    s.rules.every((rule: any) => rule.toolName === q.tool_name),
            );
            // Plan mode: Claude asks to leave it with the whole plan in the request. Show the plan, never a bare tool name.
            const plan =
                q.tool_name === 'ExitPlanMode' && typeof q.input?.plan === 'string' && q.input.plan.trim()
                    ? q.input.plan.slice(0, 100000)
                    : '';
            const file = q.input?.file_path || q.input?.path;
            const title =
                (plan && tr('plan.approvalTitle')) ||
                q.input?.command ||
                (typeof file === 'string' && pathLabel(r.cwd, file)) ||
                q.display_name ||
                q.tool_name;
            this.controls.set(key, { r, job: job?.w.id });
            approval(
                r,
                key,
                title,
                plan ? '' : q.decision_reason || q.description || '',
                d =>
                    reply({
                        type: 'control_response',
                        response: {
                            subtype: 'success',
                            request_id: key,
                            response:
                                d === 'deny'
                                    ? {
                                          behavior: 'deny',
                                          message: tr(
                                              plan
                                                  ? 'provider.keepPlanning'
                                                  : 'provider.userDeniedThisOperation',
                                          ),
                                      }
                                    : {
                                          behavior: 'allow',
                                          updatedInput: q.input,
                                          ...(d === 'session' ? { updatedPermissions: suggestions } : {}),
                                      },
                        },
                    }),
                !plan && !q.suppress_always_allow_rule && suggestions.length > 0,
                undefined,
                preview(q.tool_name, q.input, r.cwd),
                plan ? { ...context, plan } : context,
                ['Bash', 'PowerShell'].includes(q.tool_name) && typeof q.input?.command === 'string'
                    ? { command: q.input.command }
                    : undefined,
                ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(q.tool_name)
                    ? {
                          paths: typeof file === 'string' ? [file] : [],
                          incomplete: !!(job || ref || m.agent_id || m.isReplay),
                      }
                    : undefined,
            );
        } else
            reply({
                type: 'control_response',
                response: { subtype: 'error', request_id: key, error: 'Unsupported request' },
            });
    }
    message(m: any) {
        if (privateUsage(m)) return;
        let r = this.run ?? this.previous;
        if (!r) return;
        const linked = nativeLink(r.thread);
        if (linked) {
            const foreignChild = m.parent_tool_use_id && !this.owners.has(m.parent_tool_use_id);
            const unrelated =
                !m.parent_tool_use_id &&
                (!r.remoteTurn || (m.session_id && m.session_id !== r.thread.remote));
            if (m.type === 'control_request' && (m.isReplay || foreignChild || unrelated)) {
                this.wire?.write(r.thread.id, {
                    type: 'control_response',
                    response: {
                        subtype: 'success',
                        request_id: m.request_id,
                        response: { behavior: 'deny', message: tr('work.refused') },
                    },
                });
                return;
            }
            if (m.isReplay || foreignChild) return;
        }
        if (linked && !m.parent_tool_use_id) {
            const init = m.type === 'system' && m.subtype === 'init';
            const fork = linked.attachMode === 'fork' && !r.thread.remote;
            const unexpected =
                init &&
                (!sessionId(m.session_id) ||
                    (fork ? m.session_id === linked.remoteId : m.session_id !== r.thread.remote) ||
                    !this.canBind(r.thread, m.session_id) ||
                    (m.cwd !== undefined && !sameFolder(m.cwd, linked.sourceCwd)) ||
                    (r.options.permission !== 'full' &&
                        ['bypassPermissions', 'acceptEdits', 'auto'].includes(m.permissionMode)));
            if (unexpected || (m.type === 'result' && (!r.remoteTurn || m.session_id !== r.thread.remote))) {
                this.awaitingAck = undefined;
                this.run = undefined;
                this.previous = undefined;
                this.close();
                r.n.end('failed', msg('external.badSession'), 'protocol');
                return;
            }
            if (!init && (!r.remoteTurn || (m.session_id && m.session_id !== r.thread.remote))) return;
        }
        if (m.type === 'control_request') {
            this.control(m, r);
            return;
        }
        if (m.type === 'control_cancel_request') {
            this.closeControl(m.request_id, false);
            return;
        }
        if (this.task(m, r)) return;
        // A detached Bash or Agent can deliver its original tool result after another turn starts.
        if (
            m.type === 'user' &&
            Array.isArray(m.message?.content) &&
            m.message.content.every((b: any) => b.type === 'tool_result')
        ) {
            for (const b of m.message.content) {
                const owner = this.owners.get(b.tool_use_id) ?? this.owners.get(m.parent_tool_use_id) ?? r;
                // A message has one structured result, which cannot identify several created tasks.
                owner.n.claude(
                    { ...m, message: { ...m.message, content: [b] } },
                    false,
                    m.message.content.length > 1,
                );
            }
            return;
        }
        // A rate update belongs to the account, not the turn's token ledger.
        // It may arrive after result or be attached to a child on this wire.
        if (m.type === 'rate_limit_event') {
            if (m.isReplay || m.is_replay || isEndpoint(r.island)) return;
            if (!m.parent_tool_use_id && m.session_id && r.thread.remote && m.session_id !== r.thread.remote)
                return;
            this.h.quota?.(r.island.id, 'claude-event', m.rate_limit_info);
            if (!this.run && !m.parent_tool_use_id) return;
        }
        if (m.parent_tool_use_id) {
            r = this.owners.get(m.parent_tool_use_id) ?? r;
            this.rememberCalls(r, m);
            // A subagent's own messages name the model it really runs on (the Agent tool's model, or the one it inherits).
            if (m.type === 'assistant') {
                const w = [...this.jobs.values()].find(j => j.w.origin === m.parent_tool_use_id)?.w,
                    last = m.message?.content?.filter((b: any) => b.type === 'tool_use').at(-1),
                    model = m.message?.model;
                const seen =
                    typeof model === 'string' && /^[\w.\[\]:\/-]{1,120}$/.test(model) && model !== w?.model
                        ? model
                        : undefined;
                if (w && (last || seen))
                    this.update(r, {
                        ...w,
                        ...(last ? { activity: last.name } : {}),
                        ...(seen ? { model: seen } : {}),
                    });
            }
            if (m.type === 'assistant' && m.message?.usage && m.message?.id)
                this.countChild(r, m.message.id, clCounts(m.message.usage));
            r.n.claude(m);
            return;
        }
        if (!this.run) {
            if (m.type !== 'system' || m.subtype !== 'init' || !this.h.auto) return;
            this.cancelUsage?.();
            this.usageAt = undefined;
            clearTimeout(this.timer);
            r = this.previous = this.run = this.h.auto(r);
            r.n.costBase = r.thread.lastCostUsd ?? null;
            this.finishHandoff();
        }
        this.rememberCalls(r, m);
        let endpointAuth = false;
        if (isEndpoint(r.island)) {
            if (m.type === 'result') {
                m = { ...m, total_cost_usd: undefined };
                if ((m.is_error || m.subtype !== 'success') && category([m.errors, m.result]) === 'auth')
                    endpointAuth = true;
            }
        }
        if (m.type === 'system' && m.subtype === 'init') {
            const keep = new Set([...this.jobs.values()].filter(j => runningWork(j.w)).map(j => j.r));
            keep.add(r);
            for (const [id, owner] of this.owners)
                if (!keep.has(owner)) {
                    this.owners.delete(id);
                    this.calls.delete(id);
                }
            for (const [id, j] of this.jobs) if (!keep.has(j.r)) this.jobs.delete(id);
            if (Array.isArray(m.slash_commands))
                this.h.commands?.(r.island.id, commandList(m.slash_commands, m.skills));
            if (m.model)
                r.n.emit('model', {
                    name: m.model,
                    ...(allowedLevel(r.island, m.effort) && publicText(m.effort) === m.effort
                        ? { effort: m.effort }
                        : {}),
                });
            if (linked && typeof m.model === 'string') linked.actualModel = m.model;
            if (typeof m.claude_code_version === 'string')
                this.h.version?.(r.island.id, m.claude_code_version);
            if (typeof m.session_id === 'string' && m.session_id) {
                if (m.session_id !== r.thread.remote) {
                    r.n.costBase = linked ? null : 0;
                    delete r.thread.lastCostUsd;
                }
                r.remoteTurn = m.session_id;
                r.thread.remote = m.session_id;
            }
            this.h.save();
        }
        // Main assistant usage, never cumulative modelUsage (which can include
        // children). A speed capability or per_turn_effort_active is not a value.
        if (r.thread.task && m.type === 'assistant' && !m.agent_id && !m.isReplay) {
            const name = m.message?.model,
                speed = m.message?.usage?.speed;
            if (
                typeof name === 'string' &&
                name &&
                name.length <= 150 &&
                name !== '<synthetic>' &&
                publicText(name) === name
            )
                r.n.emit('model', {
                    name,
                    source: 'claude-message',
                    ...(speed === 'fast' || speed === 'standard' ? { fast: speed === 'fast' } : {}),
                });
        }
        if (m.type === 'result' && Number.isFinite(m.total_cost_usd) && m.total_cost_usd >= 0) {
            r.thread.lastCostUsd = m.total_cost_usd;
            this.h.save();
        } else if (linked && m.type === 'result') {
            delete r.thread.lastCostUsd;
            this.h.save();
        }
        if (
            !m.isReplay &&
            !m.is_replay &&
            !m.agent_id &&
            !isEndpoint(r.island) &&
            r.remoteTurn &&
            (!m.session_id || m.session_id === r.remoteTurn)
        ) {
            if (m.type === 'assistant' && m.usage_report && !m.is_error) {
                const rate = claudeReportRate(m.usage_report);
                if (rate) this.h.quota?.(r.island.id, 'claude-event', rate);
            }
            if (
                m.type === 'result' &&
                m.subtype === 'success' &&
                !m.is_error &&
                (m.usage?.output_tokens > 0 || m.usage?.input_tokens > 0)
            )
                this.usageAt = Date.now();
        }
        if (m.type === 'result') this.reconcile(r, m);
        r.n.claude(m, endpointAuth);
        if (r.n.ended && this.run === r) {
            for (const [key, p] of this.controls) if (p.r === r && !p.job) this.closeControl(key, true);
            this.run = undefined;
            this.idle();
        }
    }
    async stop(r: Run) {
        r.cancel = true;
        if (!this.wire || (!r.remoteTurn && this.wire.pending.size)) return;
        const key = randomUUID();
        await this.wire.ask(
            r.thread.id,
            { type: 'control_request', request_id: key, request: { subtype: 'interrupt' } },
            key,
        );
    }
    private lost() {
        this.cancelUsage?.();
        this.usageAt = undefined;
        for (const key of this.controls.keys()) this.closeControl(key, false);
        this.finishHandoff();
        for (const timer of this.missing.values()) clearTimeout(timer);
        this.missing.clear();
        for (const { r, w } of this.jobs.values())
            if (w.status === 'running') this.update(r, { ...w, status: 'lost', endedAt: Date.now() });
        this.jobs.clear();
        this.owners.clear();
        this.calls.clear();
        this.intervalMessages.clear();
    }
    close() {
        this.lost();
        clearTimeout(this.timer);
        const w = this.wire;
        this.wire = undefined;
        this.awaitingAck = undefined;
        w?.close();
        this.closed();
    }
}

export async function readClaude(i: Run['island'], cwd: string, h: Hooks, signal?: AbortSignal) {
    if (isEndpoint(i)) return;
    const w = new Wire(
        i,
        [
            '-p',
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--verbose',
            '--no-session-persistence',
        ],
        cwd,
        'quota',
        () => {},
        () => undefined,
        m => {
            if (m?.type === 'rate_limit_event' && !m.isReplay && !m.is_replay && !signal?.aborted)
                h.quota?.(i.id, 'claude-event', m.rate_limit_info);
        },
        () => {},
    );
    const ask = (subtype: string) => {
        const key = randomUUID();
        return w.ask(
            'quota',
            {
                type: 'control_request',
                request_id: key,
                request: { subtype, ...(subtype === 'initialize' ? { hooks: null } : {}) },
            },
            key,
        );
    };
    const cancel = () => w.close();
    signal?.addEventListener('abort', cancel, { once: true });
    let timer: NodeJS.Timeout | undefined;
    try {
        const response = await Promise.race([
            (async () => {
                const init = await ask('initialize'),
                    rows = claudeModels(init.response?.models);
                if (rows.length) h.models(i.id, rows);
                return await ask('get_usage');
            })(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new MessageError(msg('provider.quotaReadTimedOut'))), 30000);
            }),
        ]);
        // Wire normally resolves the success envelope. A flattened body
        // is compatibility evidence only, never new permission to resume.
        h.quota?.(i.id, 'claude-usage', response?.response ?? { response });
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        w.child.stdin.end();
        w.close();
    }
}
