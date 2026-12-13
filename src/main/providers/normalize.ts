import { tr, msg, fields, concat, type Msg, isAuthored } from '../../shared/i18n';
import { pathFor, escapes } from '../path-for';
import { estimate, zero, plus, type Counts, type Emit } from '../../shared/types';
import type { ContextUsage } from '../../shared/ledger';
import { todoList } from '../../shared/todos';
import type { TokenUsageBreakdown } from './codex/protocol/TokenUsageBreakdown';
import type { RateLimitWindow } from './codex/protocol/RateLimitWindow';
// Cached input and reasoning are subsets of Codex's input/output. Store disjoint buckets.
export const codexCounts = (v: TokenUsageBreakdown): Counts => ({
    input: Math.max(0, (v.inputTokens || 0) - (v.cachedInputTokens || 0) - (v.cacheWriteInputTokens || 0)),
    cacheRead: v.cachedInputTokens,
    cacheWrite: v.cacheWriteInputTokens || 0,
    output: Math.max(0, (v.outputTokens || 0) - (v.reasoningOutputTokens || 0)),
    reasoning: v.reasoningOutputTokens,
});
export const clCounts = (v: any): Counts => ({
    input: v?.input_tokens || 0,
    cacheRead: v?.cache_read_input_tokens || 0,
    cacheWrite: v?.cache_creation_input_tokens || 0,
    output: Math.max(0, (v?.output_tokens || 0) - (v?.output_tokens_details?.thinking_tokens || 0)),
    reasoning: v?.output_tokens_details?.thinking_tokens || 0,
});
export function mergeRate(prev: any, next: any): any {
    const r = { ...prev };
    for (const [k, v] of Object.entries(next || {})) {
        if (v != null) r[k] = typeof v === 'object' && !Array.isArray(v) ? mergeRate(r[k], v) : v;
    }
    return r;
}
export function safeCodexRate(raw: any) {
    const out: any = {};
    for (const k of ['limitId', 'limitName', 'planType']) if (typeof raw?.[k] === 'string') out[k] = raw[k];
    for (const k of ['primary', 'secondary'])
        if (raw?.[k])
            out[k] = Object.fromEntries(
                ['usedPercent', 'windowDurationMins', 'resetsAt']
                    .filter(n => Number.isFinite(raw[k][n]))
                    .map(n => [n, raw[k][n]]),
            );
    return out;
}
export function safeClaudeRate(raw: any) {
    return {
        status: raw.status,
        resetsAt: raw.resetsAt,
        rateLimitType: raw.rateLimitType,
        unifiedWindows: Object.fromEntries(
            Object.entries(raw.unifiedWindows ?? {}).map(([k, v]: [string, any]) => [
                k,
                { utilization: v?.utilization, resetsAt: v?.resetsAt, status: v?.status },
            ]),
        ),
    };
}
export function codexRate(island: string, raw: any) {
    return {
        island,
        status: 'unknown',
        raw: safeCodexRate(raw),
        windows: ['primary', 'secondary']
            .filter(k => raw[k])
            .map(k => {
                const w: RateLimitWindow = raw[k];
                return {
                    name: String(w.windowDurationMins ?? k),
                    usedPct: w.usedPercent,
                    resetsAt: w.resetsAt,
                };
            }),
    };
}
export function category(info: unknown) {
    const s = JSON.stringify(info) ?? '';
    return /usageLimitExceeded|rateLimitExceeded|sessionBudgetExceeded|rate.limit|quota/i.test(s)
        ? 'limit'
        : /auth|unauthorized|login/i.test(s)
          ? 'auth'
          : /network|connection/i.test(s)
            ? 'network'
            : 'other';
}
function commands(input: any): string {
    return Array.isArray(input?.commandActions)
        ? input.commandActions
              .map((a: any) => a?.command)
              .filter((s: unknown) => typeof s === 'string' && s.trim())
              .join(tr('punct.list'))
        : '';
}
// Compare path components, not text prefixes; leave provider inputs untouched.
export function pathLabel(cwd: string, file: string) {
    if (!cwd) return file;
    const P = pathFor(cwd),
        full = P.resolve(cwd, file),
        rel = P.relative(cwd, full);
    return escapes(P, rel) ? (P.isAbsolute(file) ? file : full) : rel || '.';
}
import { preview } from '../preview';
function tool(id: string, name: string, input: any, cwd: string) {
    const type =
        (
            {
                Agent: 'agent',
                Task: 'agent',
                commandExecution: 'command',
                Bash: 'command',
                Write: 'fileChange',
                Edit: 'fileChange',
                MultiEdit: 'fileChange',
                NotebookEdit: 'fileChange',
                fileChange: 'fileChange',
                Read: 'read',
                Grep: 'search',
                Glob: 'search',
                webSearch: 'web',
                WebSearch: 'web',
                WebFetch: 'web',
                mcpToolCall: 'mcp',
            } as Record<string, string>
        )[name] || (name.startsWith('mcp__') ? 'mcp' : 'other');
    const candidates =
        input?.file_path || input?.notebook_path
            ? [input.file_path || input.notebook_path]
            : Array.isArray(input?.changes)
              ? input.changes.map((c: any) => c?.path)
              : [input?.path];
    const paths: string[] = candidates.filter((p: unknown) => typeof p === 'string' && p.length > 0);
    const target =
        (type === 'agent' && input?.description) ||
        commands(input) ||
        input?.command ||
        paths.map(p => pathLabel(cwd, p)).join(tr('punct.list')) ||
        input?.pattern ||
        input?.url ||
        input?.tool ||
        name;
    const change = preview(name, input, cwd),
        todos = todoList(input?.todos);
    return {
        id,
        type,
        target,
        ...(todos ? { todos } : {}),
        ...(type === 'agent' && typeof input?.prompt === 'string' ? { prompt: input.prompt } : {}),
        ...(change ? { preview: change } : {}),
        ...(paths.length
            ? {
                  fullPaths: paths.map(p => (cwd ? pathFor(cwd).resolve(cwd, p) : p)),
                  ...(cwd
                      ? {
                            relativePaths: paths.map(p =>
                                pathFor(cwd).relative(cwd, pathFor(cwd).resolve(cwd, p)).replace(/\\/g, '/'),
                            ),
                        }
                      : {}),
              }
            : {}),
        ...(name === 'commandExecution' && input.command ? { rawCommand: input.command } : {}),
        ...fields(
            'title',
            msg(
                `tool.${type}` as `tool.${'command' | 'fileChange' | 'read' | 'search' | 'web' | 'mcp' | 'agent' | 'other'}`,
                { target },
            ),
        ),
    };
}
// All usage events are replacement snapshots for one turn, never increments.
export class Normalizer {
    counts = zero();
    known = new Set<keyof Counts>();
    track(v: any, codex = false, reset = false) {
        if (reset) this.known.clear();
        const names = codex
            ? [
                  v?.inputTokens,
                  v?.cachedInputTokens,
                  v?.cacheWriteInputTokens,
                  v?.outputTokens,
                  v?.reasoningOutputTokens,
              ]
            : [
                  v?.input_tokens,
                  v?.cache_read_input_tokens,
                  v?.cache_creation_input_tokens,
                  v?.output_tokens,
                  v?.output_tokens_details?.thinking_tokens,
              ];
        (Object.keys(zero()) as (keyof Counts)[]).forEach((k, i) => {
            if (Number.isFinite(names[i])) this.known.add(k);
        });
    }
    private extra = new Map<string, Counts>();
    private finalCost?: number;
    costEstimated = false;
    includesBackground = false;
    costShare = 0;
    hasFinalCost() {
        return this.finalCost !== undefined;
    }
    allocateCost(share: number) {
        this.finalCost = (this.finalCost ?? 0) + share;
        this.costEstimated = true;
    }
    childUsage(id: string, value: Counts) {
        this.extra.set(id, value);
        this.usage(!this.official, this.ended, this.ended ? this.finalCost : undefined);
    }
    steer(text: string) {
        this.steerEstimate += estimate(text);
        this.usage(true);
    }
    private steerEstimate = 0;
    // 6a: an input estimate from context sizes, kept apart from reported counts (see AcpTurn).
    inputEstimate = 0;
    official = false;
    tail = '';
    thought = '';
    private partial?: { output: number; reasoning: number };
    claudePrevious = zero();
    claudeMessage: any = {};
    messageId = '';
    limit = false;
    lastTotal?: Counts;
    ended = false;
    private finishing = false;
    seenTools = new Set<string>();
    private childStreams = new Map<string, string>();
    private childCalls = new Set<string>();
    private agents = new Set<string>();
    private childLastText = new Map<string, string>();
    private startedItems = new Map<string, any>();
    private batches = new Map<string, { chunks: string[]; timer?: NodeJS.Timeout }>();
    batchOutput(id: string) {
        this.batches.set(id, { chunks: [] });
    }
    private output(id: string, text: string) {
        const b = this.batches.get(id);
        if (!b) {
            this.emit('tool.output', { id, text });
            return;
        }
        b.chunks.push(text);
        b.timer ??= setTimeout(() => {
            b.timer = undefined;
            this.emit('tool.output', { id, text: b.chunks.join(''), workOutput: true });
            b.chunks = [];
        }, 1000);
    }
    flushOutput(id: string) {
        const b = this.batches.get(id);
        if (!b) return;
        clearTimeout(b.timer);
        this.batches.delete(id);
        if (b.chunks.length) this.emit('tool.output', { id, text: b.chunks.join(''), workOutput: true });
    }
    approvalCommand(p: any): string | undefined {
        const command = p.command ?? this.startedItems.get(p.itemId)?.command;
        return typeof command === 'string' ? command : undefined;
    }
    approvalPreview(id: string) {
        const item = this.startedItems.get(id);
        return preview(item?.type, item, this.cwd);
    }
    approvalTarget(p: any) {
        const item = this.startedItems.get(p.itemId);
        return (
            commands(p) ||
            commands(item) ||
            p.command ||
            item?.command ||
            (p.grantRoot && pathLabel(this.cwd, p.grantRoot)) ||
            (p.path && pathLabel(this.cwd, p.path)) ||
            item?.changes?.map((c: any) => pathLabel(this.cwd, c.path)).join(tr('punct.list')) ||
            p.itemId
        );
    }
    constructor(
        public emit: Emit,
        public island: string,
        public baseline = zero(),
        public costBase: number | null = 0,
        public cwd = '',
    ) {}
    start(prompt: string) {
        this.emit('turn.started', {});
        this.emit('message.done', { role: 'user', text: prompt, id: 'prompt' });
        this.counts.input = estimate(prompt);
        this.usage(true);
    }
    usage(estimated: boolean, final = false, costUsd?: number) {
        const extra = [...this.extra.values()].reduce((a, b) => plus(a, b), zero());
        const live = plus(this.liveCounts(), extra);
        live.input += this.steerEstimate;
        const select = (c: Counts, isLive: boolean) =>
            Object.fromEntries(
                (Object.keys(c) as (keyof Counts)[])
                    .filter(
                        k =>
                            this.known.has(k) ||
                            extra[k] > 0 ||
                            (isLive &&
                                ((!this.official && k === 'input') ||
                                    (k === 'output' && this.tail) ||
                                    (k === 'reasoning' && this.thought))),
                    )
                    .map(k => [k, c[k]]),
            );
        const approximate = estimated || !!this.partial || this.steerEstimate > 0;
        // A child can report exact counts before the parent has reported any. Keep the estimate out of the ledger.
        const reported = this.official
            ? select(plus(this.counts, extra), false)
            : this.extra.size
              ? extra
              : undefined;
        this.emit('usage', {
            ...select(live, true),
            source: approximate ? 'estimate' : final ? 'cli-final' : 'cli-live',
            ...(approximate && reported ? { reported } : {}),
            estimated: approximate,
            scope: final ? 'final' : 'live',
            ...(costUsd === undefined
                ? {}
                : {
                      costUsd,
                      ...(this.costEstimated ? { costEstimated: true } : {}),
                      ...(this.includesBackground ? { includesBackground: true } : {}),
                  }),
        });
    }
    private liveCounts() {
        return plus(this.counts, {
            ...zero(),
            output: (this.partial?.output || 0) + estimate(this.tail),
            reasoning: (this.partial?.reasoning || 0) + estimate(this.thought),
        });
    }
    delta(id: string, s: string, reason = false) {
        if (!s) return;
        if (reason) {
            this.thought += s;
            this.emit('reasoning.delta', { count: [...s].length });
        } else {
            this.tail += s;
            this.emit('message.delta', { id, role: 'assistant', text: s });
        }
        this.usage(true);
    }
    set(c: Counts, partial = false) {
        const live = this.liveCounts();
        // Keep only the estimate not already covered by the new snapshot.
        this.partial = partial
            ? {
                  output: Math.max(0, live.output - c.output),
                  reasoning: Math.max(0, live.reasoning - c.reasoning),
              }
            : undefined;
        this.steerEstimate = 0;
        this.counts = c;
        this.official = true;
        this.tail = this.thought = '';
        this.usage(false);
    }
    end(status: string, err?: any, cat?: string, cost?: number, approximate = false, reason?: string | Msg) {
        if (this.ended || this.finishing) return;
        this.finishing = true;
        this.finalCost = cost;
        if (err)
            this.emit('error', {
                ...fields('message', isAuthored(err) ? err : String(err.message ?? err)),
                category: cat || category(err),
                willRetry: false,
            });
        if (!this.official && this.extra.size) this.usage(true, true, cost);
        else if (!this.official)
            this.emit('usage', {
                scope: 'final',
                unreported: true,
                ...(cost === undefined ? {} : { costUsd: cost }),
                ...(this.inputEstimate > 0 ? { estimatedInput: this.inputEstimate } : {}),
            });
        else this.usage(approximate || !!(this.tail || this.thought), true, cost);
        this.ended = true;
        this.emit('turn.ended', { status, ...(reason ? fields('reason', reason) : {}) });
    }
    // Context occupancy is a snapshot, never a delta in the turn's usage buckets.
    private used?: number;
    private size?: number;
    private contextModel?: string;
    private compacting = false;
    private codexBoundary?: { before?: number; after?: number };
    private awaitingAfter = false;
    private awaitingSummary = false;
    previousContext(c: ContextUsage) {
        this.used = c.used;
        this.size = c.size;
        this.contextModel = c.model;
    }
    private context(used: number, source = 'cli-live') {
        if (!Number.isFinite(used) || used < 0) return;
        this.used = used;
        this.emit('context', {
            used,
            source,
            ...(this.size ? { size: this.size } : {}),
            ...(this.contextModel ? { model: this.contextModel } : {}),
        });
    }
    private compactStatus(active: boolean) {
        if (this.compacting === active) return;
        this.compacting = active;
        this.emit(
            'activity',
            fields('label', msg(active ? 'activity.compacting' : 'provider.waitingForResponse')),
        );
    }
    private boundary(trigger: 'manual' | 'auto', before?: number, after?: number) {
        this.compacting = false;
        this.used = Number.isFinite(after) ? after : undefined;
        this.emit('compaction', {
            trigger,
            ...(Number.isFinite(before) ? { before } : {}),
            ...(this.used != null ? { after: this.used } : {}),
        });
    }
    codex(m: any, manual = false) {
        const p = m.params || {},
            i = p.item || {},
            k = m.method;
        if (i.type === 'contextCompaction') {
            if (k === 'item/started') {
                this.awaitingAfter = false;
                this.codexBoundary = { before: this.used };
                this.compactStatus(true);
            } else if (k === 'item/completed') {
                const { before, after } = this.codexBoundary ?? { before: this.used };
                this.codexBoundary = undefined;
                this.boundary(manual ? 'manual' : 'auto', before, after);
                this.awaitingAfter = after == null;
            }
            return;
        }
        // Codex's own to-do list (update_plan). Each update is the whole list; it is not a tool call of its own.
        if (k === 'turn/plan/updated') {
            const todos = todoList(p.plan);
            if (todos)
                this.emit('tool.updated', {
                    id: 'codex-plan',
                    type: 'other',
                    target: 'plan',
                    todos,
                    ...(typeof p.explanation === 'string' && p.explanation.trim()
                        ? { todoNote: p.explanation.trim().slice(0, 2000) }
                        : {}),
                });
            return;
        }
        if (k === 'item/agentMessage/delta') this.delta(p.itemId, p.delta);
        else if (/^item\/reasoning\/.*Delta$/i.test(k)) this.delta(p.itemId, p.delta, true);
        else if (
            k === 'item/started' &&
            !['userMessage', 'agentMessage', 'reasoning', 'plan'].includes(i.type)
        ) {
            this.startedItems.set(i.id, i);
            this.emit('tool.started', tool(i.id, i.type, i, this.cwd));
        } else if (k === 'item/completed') {
            const started = this.startedItems.get(i.id),
                item = { ...started, ...i };
            this.startedItems.delete(i.id);
            if (i.type === 'agentMessage') {
                if (i.text?.trim()) this.emit('message.done', { role: 'assistant', id: i.id, text: i.text });
            }
            // Plan mode's proposed plan: the completed item, not its deltas, is the plan.
            else if (i.type === 'plan') {
                if (typeof i.text === 'string' && i.text.trim())
                    this.emit('plan', { id: i.id, text: i.text });
            } else if (!['userMessage', 'reasoning', 'plan'].includes(i.type)) {
                const data = tool(i.id, i.type, item, this.cwd);
                if (data.preview && !started?.changes?.length) this.emit('tool.updated', data);
                this.emit('tool.done', {
                    ...data,
                    output: i.aggregatedOutput,
                    exitCode: i.exitCode,
                    status: i.status,
                });
            }
        } else if (/\/outputDelta$/.test(k)) this.output(p.itemId, p.delta);
        else if (k === 'thread/tokenUsage/updated') {
            this.emit('call', {});
            const { last, modelContextWindow: size } = p.tokenUsage;
            const used = last?.totalTokens ?? last?.inputTokens + last?.outputTokens;
            if (Number.isFinite(size) && size > 0) this.size = size;
            // The recorded app-server reports last *inside* the item. Some send it just after completion.
            if (Number.isFinite(last?.totalTokens)) {
                if (this.codexBoundary) this.codexBoundary.after ??= last.totalTokens;
                else if (this.awaitingAfter) {
                    this.emit('compaction.detail', { after: last.totalTokens });
                    this.awaitingAfter = false;
                }
            }
            this.context(used);
            if (!p.tokenUsage.total) return;
            this.track(p.tokenUsage.total, true, true);
            this.lastTotal = codexCounts(p.tokenUsage.total);
            const increment = plus(this.lastTotal, this.baseline, -1);
            if (Object.values(increment).some(n => n > 0)) this.set(increment);
        } else if (k === 'error')
            this.emit('error', {
                message: p.error.message,
                category: category(p.error),
                willRetry: !!p.willRetry,
            });
        else if (k === 'turn/completed') {
            const err = p.turn.error,
                c = category(err);
            this.end(err?.codexErrorInfo === 'usageLimitExceeded' ? 'limit' : p.turn.status, err, c);
        }
    }
    private claudeModel(model: unknown) {
        if (typeof model === 'string' && model && model !== this.contextModel) {
            this.contextModel = model;
            this.size = undefined;
        }
    }
    private claudeContext(message: any) {
        this.claudeModel(message?.model);
        const u = message?.usage;
        if (Number.isFinite(u?.input_tokens))
            this.context(
                u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
            );
    }
    claude(m: any, endpointAuth = false) {
        const e = m.event || {},
            d = e.delta || {};
        const parent = typeof m.parent_tool_use_id === 'string' ? m.parent_tool_use_id : undefined;
        const owner = parent ? { parent } : {};
        if (!parent && m.type === 'system') {
            if (m.subtype === 'init') this.claudeModel(m.model);
            if (m.subtype === 'status') {
                if (m.status === 'compacting') this.compactStatus(true);
                else if (m.compact_result || m.status === null) this.compactStatus(false);
            }
            if (m.subtype === 'compact_boundary') {
                const meta = m.compact_metadata ?? {};
                this.boundary(
                    meta.trigger === 'manual' ? 'manual' : 'auto',
                    meta.pre_tokens,
                    meta.post_tokens,
                );
                this.awaitingSummary = true;
                if (this.used != null) this.context(this.used);
            }
            return;
        }
        if (!parent && m.type === 'user' && typeof m.message?.content === 'string') {
            const text = m.message.content;
            if (
                this.awaitingSummary &&
                text.startsWith('This session is being continued from a previous conversation')
            ) {
                this.emit('compaction.detail', { summary: text });
                this.awaitingSummary = false;
            }
            // Replayed CLI summaries and local-command-stdout are not prompts.
            return;
        }
        if (m.type === 'stream_event') {
            if (parent) {
                if (e.type === 'message_start') this.childStreams.set(parent, e.message.id);
                const id = this.childStreams.get(parent);
                if (id && d.type === 'text_delta')
                    this.emit('message.delta', { ...owner, role: 'assistant', id, text: d.text });
                return;
            }
            if (e.type === 'message_start') {
                this.emit('call', owner);
                this.messageId = e.message.id;
                this.claudePrevious = this.official ? this.counts : zero();
                this.claudeMessage = e.message.usage;
                this.track(this.claudeMessage);
                this.claudeContext(e.message);
                this.set(plus(this.claudePrevious, clCounts(this.claudeMessage)));
            } else if (d.type === 'text_delta') this.delta(this.messageId, d.text);
            else if (d.type === 'thinking_delta') this.delta(this.messageId, d.thinking, true);
            else if (e.type === 'message_delta') {
                this.claudeMessage = { ...this.claudeMessage, ...e.usage };
                this.track(this.claudeMessage);
                this.set(plus(this.claudePrevious, clCounts(this.claudeMessage)), d.stop_reason === null);
            }
        } else if (m.type === 'assistant') {
            // Without partial messages Claude supplies occupancy only on the complete assistant frame.
            if (!parent && (!this.messageId || m.message.id !== this.messageId))
                this.claudeContext(m.message);
            const blocks = m.message.content || [],
                txt = blocks
                    .filter((b: any) => b.type === 'text')
                    .map((b: any) => b.text)
                    .join('');
            if (parent && m.message.id && !this.childCalls.has(m.message.id)) {
                this.childCalls.add(m.message.id);
                this.emit('call', owner);
            }
            if (txt) {
                this.emit('message.done', { ...owner, role: 'assistant', id: m.message.id, text: txt });
                if (parent) this.childLastText.set(parent, txt);
            }
            for (const b of blocks)
                if (b.type === 'tool_use' && !this.seenTools.has(b.id)) {
                    this.seenTools.add(b.id);
                    const data = tool(b.id, b.name, b.input, this.cwd);
                    if (data.type === 'agent') this.agents.add(b.id);
                    this.emit('tool.started', { ...data, ...owner });
                }
        } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
            for (const b of m.message.content)
                if (b.type === 'tool_result') {
                    const output = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
                    // Some versions return the child's final text only in the structured hand-back.
                    if (this.agents.has(b.tool_use_id) && Array.isArray(m.tool_use_result?.content)) {
                        const reply = m.tool_use_result.content
                            .filter((v: any) => v.type === 'text')
                            .map((v: any) => v.text)
                            .join('');
                        if (reply && reply !== this.childLastText.get(b.tool_use_id))
                            this.emit('message.done', {
                                parent: b.tool_use_id,
                                role: 'assistant',
                                id: b.tool_use_id + ':reply',
                                text: reply,
                            });
                    }
                    this.emit('tool.output', { ...owner, id: b.tool_use_id, text: output });
                    this.emit('tool.done', {
                        ...owner,
                        id: b.tool_use_id,
                        status: b.is_error ? 'failed' : 'completed',
                    });
                }
        } else if (m.type === 'rate_limit_event') {
            const r = m.rate_limit_info;
            this.limit ||= r.status === 'rejected';
            this.emit('rateLimit', {
                island: this.island,
                raw: safeClaudeRate(r),
                status: r.status,
                windows: Object.entries(r.unifiedWindows || {}).map(([name, w]: [string, any]) => ({
                    name,
                    usedPct: w.utilization * 100,
                    resetsAt: w.resetsAt,
                })),
            });
        } else if (m.type === 'result') {
            const models = m.modelUsage ?? {},
                names = Object.keys(models);
            const main =
                (this.contextModel && models[this.contextModel]) ||
                (names.length === 1 ? models[names[0]] : undefined);
            const size = main?.contextWindow;
            if (Number.isFinite(size) && size > 0 && size !== this.size) {
                this.size = size;
                if (this.used != null) this.context(this.used, 'cli-final');
            }
            const stopped =
                m.terminal_reason === 'aborted_streaming' || m.terminal_reason?.type === 'aborted_streaming';
            if (!stopped && m.usage) {
                this.track(m.usage, false, true);
                this.set(clCounts(m.usage));
            }
            const failed = !stopped && (m.is_error || m.subtype !== 'success');
            const cumulative = m.total_cost_usd;
            const cost =
                typeof cumulative === 'number' && this.costBase !== null
                    ? cumulative - (cumulative < this.costBase ? 0 : this.costBase) - this.costShare
                    : undefined;
            this.end(
                stopped ? 'interrupted' : failed ? (this.limit ? 'limit' : 'failed') : 'completed',
                failed
                    ? endpointAuth
                        ? msg('agents.checkKey')
                        : m.errors?.join(tr('provider.separator')) ||
                          m.result ||
                          msg('provider.providerReportedAFailure')
                    : undefined,
                this.limit ? 'limit' : endpointAuth ? 'auth' : category(m.errors),
                cost,
                stopped,
            );
        }
    }
}
