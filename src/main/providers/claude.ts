import { claudeModels } from '../model-probe';
import { claudeMcp, claudeWorkerEnv } from '../collab-mcp';
import { runningWork, visibleWork, type WorkItem } from '../../shared/work';
import { plus, zero, type Counts } from '../../shared/types';
import { priceFor } from '../../shared/history';
import { clCounts } from './normalize';
import { isEndpoint } from '../../shared/agents';
import { tr, fields, msg } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { safeClaudeRate, pathLabel } from './normalize';
import { preview } from '../preview';
import { Wire, fake } from './wire';
import { approval, commandList, type Hooks, type Run, type ProviderAdapter } from './types';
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
export class Claude implements ProviderAdapter {
    wire?: Wire;
    run?: Run;
    private awaitingAck?: Run;
    private previous?: Run;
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
        const models = Object.values(m.model_usage_since_last_result ?? {}) as any[];
        // A model aggregate can separate the main stream from all children, but not different child owners.
        if (
            this.intervalMessages.size &&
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
            const owner = this.intervalMessages.keys().next().value!,
                key = `child:${this.interval}`;
            if (this.intervalMessages.size > 1 && Number.isFinite(m.total_cost_usd)) {
                for (const th of this.intervalMessages.keys()) if (th !== r) th.n.childUsage(key, zero());
                r.n.includesBackground = true;
                r.n.childUsage(key, residual);
            } else if (this.intervalMessages.size > 1) {
                /* No reported money to align; retain message attribution. */
            } else if (owner !== r && Number.isFinite(m.total_cost_usd) && r.n.costBase !== null) {
                const model = Object.keys(m.model_usage_since_last_result)[0],
                    price =
                        models.length === 1 ? priceFor(this.h.prices?.() ?? [], model, 'claude') : undefined;
                const weight = (v: Counts) =>
                    price
                        ? v.input * price.input +
                          v.cacheRead * price.cacheRead +
                          v.cacheWrite * price.cacheWrite +
                          (v.output + v.reasoning) * price.output
                        : 0;
                const total = weight(main) + weight(residual),
                    period = m.total_cost_usd - (m.total_cost_usd < r.n.costBase ? 0 : r.n.costBase);
                if (total > 0 && owner.n.hasFinalCost()) {
                    const share = (period * weight(residual)) / total;
                    owner.n.allocateCost(share);
                    r.n.costShare = share;
                    r.n.costEstimated = true;
                    owner.n.childUsage(key, residual);
                } else {
                    owner.n.childUsage(key, zero());
                    r.n.includesBackground = true;
                    r.n.childUsage(key, residual);
                }
            } else owner.n.childUsage(key, residual);
        } else if (
            Number.isFinite(m.total_cost_usd) &&
            [...this.intervalMessages.keys()].some(owner => owner !== r)
        ) {
            const key = `child:${this.interval}`;
            let all = zero();
            for (const [owner, messages] of this.intervalMessages) {
                for (const value of messages.values()) all = plus(all, value);
                if (owner !== r) owner.n.childUsage(key, zero());
            }
            r.n.includesBackground = true;
            r.n.childUsage(key, all);
        }
        this.intervalMessages.clear();
        this.interval++;
    }
    private calls = new Map<string, { title: string; command?: string; parent?: string; model?: string }>();
    private rememberCalls(r: Run, m: any) {
        if (m.type !== 'assistant' || !Array.isArray(m.message?.content)) return;
        for (const b of m.message.content)
            if (b.type === 'tool_use') {
                this.owners.set(b.id, r);
                this.calls.set(b.id, {
                    title: b.input?.description ?? b.input?.command ?? b.name,
                    command: b.input?.command,
                    parent: m.parent_tool_use_id ?? undefined,
                    ...(typeof b.input?.model === 'string' && b.input.model ? { model: b.input.model } : {}),
                });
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
                if (known && !known.w.background) this.update(known.r, { ...known.w, background: true });
                if (!known)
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
            origin =
                m.tool_use_id ??
                old?.w.origin ??
                [...this.calls]
                    .reverse()
                    .find(([id, c]) => this.owners.get(id) === r && c.title === m.description)?.[0],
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
            title: m.description ?? m.task_id,
            startedAt: Date.parse(m.written_at) || Date.now(),
            turnId: owner.localTurn!,
            ...old?.w,
            origin: origin ?? m.task_id,
            status,
        };
        if (parent || m.parent_task_id) w.parent = parent?.w.id ?? m.parent_task_id;
        if (call?.command) w.command = call.command;
        if (m.subagent_type) w.agentType = m.subagent_type;
        if (!w.model && call?.model && w.type === 'subagent') w.model = call.model;
        if (m.is_backgrounded != null || patch.is_backgrounded != null)
            w.background = m.is_backgrounded ?? patch.is_backgrounded;
        if (w.type === 'command' && w.command) w.title = w.command;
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
    ) {}
    async send(r: Run) {
        clearTimeout(this.timer);
        const id = r.thread.id;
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
                ...(r.collab ? [r.collab.token] : []),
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
        r.n.emit('instructions', { sources: instructions(r) });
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
                ...(r.thread.remote ? ['--resume', r.thread.remote] : []),
                // The project's extra folders: Claude Code treats them as working directories and names them itself.
                ...(r.extraDirs ?? []).flatMap(d => ['--add-dir', d]),
            ];
            const w: Wire = new Wire(
                r.island,
                args,
                r.cwd,
                id,
                (owner, dir, m) => {
                    if (
                        dir === 'in' &&
                        this.wire === w &&
                        this.awaitingAck === this.run &&
                        this.awaitingAck
                    ) {
                        this.awaitingAck.accepted?.();
                        this.awaitingAck = undefined;
                    }
                    this.h.raw(
                        owner,
                        dir,
                        m?.type === 'rate_limit_event'
                            ? { type: m.type, rate_limit_info: safeClaudeRate(m.rate_limit_info) }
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
                        this.run?.n.end('failed', s, 'crash');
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
            const list = claudeModels(init.response?.models);
            if (list.length) this.h.models(r.island.id, list);
        }
        // A session saved by an older build has no reliable cost checkpoint.
        r.n.costBase = r.thread.lastCostUsd ?? (r.thread.remote ? null : 0);
        if (r.cancel) {
            r.n.end('interrupted');
            this.close();
            return;
        }
        this.wire.write(id, {
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text: r.text }] },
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
                ...(job ? { workId: job.w.id, workTitle: job.w.title } : {}),
                ...(q.tool_use_id ? { origin: q.tool_use_id } : {}),
            };
        const reply = (frame: any) => {
            wire.write(r.thread.id, frame);
            this.controls.delete(key);
        };
        if (q.subtype === 'can_use_tool') {
            // These calls already enforce caller ownership and delegation consent at the host.
            if (
                r.collab &&
                /^mcp__coopland__coopland_(list_islands|start_worker|send_worker|worker_status|wait_worker|worker_result|stop_worker|list_workers|read_source)$/.test(
                    q.tool_name,
                )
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
            );
        } else
            reply({
                type: 'control_response',
                response: { subtype: 'error', request_id: key, error: 'Unsupported request' },
            });
    }
    message(m: any) {
        let r = this.run ?? this.previous;
        if (!r) return;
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
                owner.n.claude({ ...m, message: { ...m.message, content: [b] } });
            }
            return;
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
            clearTimeout(this.timer);
            r = this.previous = this.run = this.h.auto(r);
            r.n.costBase = r.thread.lastCostUsd ?? null;
            this.finishHandoff();
        }
        this.rememberCalls(r, m);
        let endpointAuth = false;
        if (isEndpoint(r.island)) {
            if (m.type === 'rate_limit_event') return;
            if (m.type === 'result') {
                m = { ...m, total_cost_usd: undefined };
                if (
                    (m.is_error || m.subtype !== 'success') &&
                    /auth|unauthori[sz]ed|401|invalid.api.key/i.test(JSON.stringify([m.errors, m.result]))
                )
                    endpointAuth = true;
            }
        }
        if (m.type === 'rate_limit_event') this.h.quota?.(r.island.id, 'claude-event', m.rate_limit_info);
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
            if (m.model) r.n.emit('model', { name: m.model });
            if (typeof m.claude_code_version === 'string')
                this.h.version?.(r.island.id, m.claude_code_version);
            r.remoteTurn = m.session_id;
            r.thread.remote = m.session_id;
            this.h.save();
        }
        if (m.type === 'result' && typeof m.total_cost_usd === 'number') {
            r.thread.lastCostUsd = m.total_cost_usd;
            this.h.save();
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
        () => {},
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
                timer = setTimeout(() => reject(Error(tr('provider.quotaReadTimedOut'))), 30000);
            }),
        ]);
        h.quota?.(i.id, 'claude-usage', response.response);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        w.child.stdin.end();
        w.close();
    }
}
