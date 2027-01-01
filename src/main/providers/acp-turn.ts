import { tr, msg, concat, fields } from '../../shared/i18n';
import fs from 'node:fs';
import { win32 } from 'node:path';
import { pathFor } from '../path-for';
import { preview } from '../preview';
import { type Counts, zero } from '../../shared/types';
import type { SessionCost } from '../../shared/ledger';
import { Normalizer, pathLabel } from './normalize';
import { acpSubagent } from './acp-subagent';
import { AcpPlans, checklist, snapshot } from './plan-tracker';
import type { WorkItem } from '../../shared/work';
const tokens = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
// A relayed OpenCode frame need not identify the child. Match AcpPlans by key presence.
const childSession = (u: any) => Object.hasOwn(u._meta ?? {}, 'opencode/child-session');

// The unit may be non-monetary (e.g. credits). Never assume USD or preserve arbitrary metadata.
function acpCost(cost: any): SessionCost | null {
    if (!Number.isFinite(cost?.amount) || cost.amount < 0) return null;
    const currency = typeof cost.currency === 'string' ? cost.currency.trim() : '';
    return {
        source: 'acp-usage-update',
        amount: cost.amount,
        ...(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(currency) ? { currency } : {}),
    };
}

export function acpCounts(u: any): Partial<Counts> {
    const result: Partial<Counts> = {};
    // agy includes thoughtTokens in output. OpenCode can supply only input, output and a
    // matching total. Keep that complete output bucket without inventing a reasoning split.
    let output: number | undefined;
    if (tokens(u.outputTokens)) {
        if (tokens(u.thoughtTokens)) output = u.outputTokens - u.thoughtTokens;
        else if (
            u.thoughtTokens == null &&
            tokens(u.inputTokens) &&
            tokens(u.totalTokens) &&
            tokens(u.cachedReadTokens ?? 0) &&
            tokens(u.cachedWriteTokens ?? 0) &&
            u.inputTokens + (u.cachedReadTokens ?? 0) + (u.cachedWriteTokens ?? 0) + u.outputTokens ===
                u.totalTokens
        )
            output = u.outputTokens;
    }
    for (const [k, v] of Object.entries({
        input: u.inputTokens,
        cacheRead: u.cachedReadTokens,
        cacheWrite: u.cachedWriteTokens,
        reasoning: tokens(u.outputTokens) && u.thoughtTokens > u.outputTokens ? undefined : u.thoughtTokens,
        output,
    }))
        if (tokens(v)) result[k as keyof Counts] = v;
    return result;
}
export function acpPath(
    cwd: string,
    raw: string,
    real: (p: string) => string = fs.realpathSync.native,
): string {
    const path = pathFor(cwd || raw);
    const full =
        path === win32
            ? path.resolve(cwd, raw.replace(/^\/(?=[A-Za-z]:\/)/, '').replace(/\//g, '\\'))
            : path.resolve(cwd, raw);
    // Do not probe a different drive or a network share supplied by the agent.
    if (
        !cwd ||
        path.parse(full).root.toLowerCase() !== path.parse(cwd).root.toLowerCase() ||
        !path.isAbsolute(pathLabel(cwd, full))
    )
        return full;
    let dir = full;
    while (true) {
        try {
            return path.join(real(dir), path.relative(dir, full));
        } catch {
            const parent = path.dirname(dir);
            if (dir === parent) return full;
            dir = parent;
        }
    }
}
// ACP wraps text in a content block; some harnesses send the text block directly.
// A terminal reference alone is not output, and diffs belong to the file preview.
function acpToolOutput(u: any): string {
    const raw = String(u.rawOutput?.output ?? '');
    if (raw) return raw.slice(0, 64000);
    const lines: string[] = [];
    for (const item of u.content ?? []) {
        const block = item?.type === 'content' ? item.content : item;
        if (block?.type !== 'text' && block?.type !== 'terminal') continue;
        if (typeof block.text === 'string' && block.text) lines.push(block.text);
    }
    return lines.join('\n').slice(0, 64000);
}

export function acpTool(cwd: string, u: any, update = u) {
    const change = preview('acp', u, cwd);
    const type =
        (
            {
                execute: 'command',
                edit: 'fileChange',
                delete: 'fileChange',
                move: 'fileChange',
                read: 'read',
                search: 'search',
                fetch: 'web',
            } as Record<string, string>
        )[u.kind] || 'other';
    if (u.locations?.length || u.content?.some((c: any) => c.type === 'diff')) {
        try {
            cwd = fs.realpathSync.native(cwd);
        } catch {
            /* Offline fixture or removed project. */
        }
    }
    const fullPaths = [
        ...new Set<string>(
            [...(u.locations || []), ...(u.content || []).filter((c: any) => c.type === 'diff')]
                .filter(c => typeof c.path === 'string')
                .map(c => acpPath(cwd, c.path)),
        ),
    ];
    const target =
        (type === 'command'
            ? u.rawInput?.CommandLine
            : type === 'fileChange'
              ? fullPaths.map(p => pathLabel(cwd, p)).join(tr('punct.list'))
              : null) ||
        u.title ||
        u.toolCallId;
    const title = fields(
        'title',
        msg(`tool.${type}` as `tool.${'command' | 'fileChange' | 'read' | 'search' | 'web' | 'other'}`, {
            target,
        }),
    );
    // A later output/status-only frame must not replay a cached list over newer progress.
    const todos = !childSession(update) && checklist(update.rawInput?.todos);
    return {
        id: u.toolCallId,
        ...(change ? { preview: change } : {}),
        ...(todos ? snapshot(todos, 'acp-tool') : {}),
        type,
        target,
        ...title,
        fullPaths,
        relativePaths: fullPaths.map(p => pathFor(cwd).relative(cwd, p).replace(/\\/g, '/')),
    };
}
export class AcpTurn {
    private text = '';
    private tools = new Map<string, any>();
    private childOnlyTools = new Set<string>();
    private plans: AcpPlans;
    // 6a: dsh reports only the context size, once per model call. Each call sends about that much input, so the sum is
    // an estimate of the turn's input tokens. It is shown as an estimate and never counted as reported usage.
    private lastEstimatedContext?: number;
    // Subagents opened in this turn (see acp-subagent.ts): shown as work until the turn ends, which is when they close.
    private subagents = new Map<string, WorkItem>();
    constructor(
        readonly n: Normalizer,
        private estimateInput = false,
        private ctx: { turnId?: string; model?: () => string | undefined } = {},
    ) {
        this.plans = new AcpPlans(n.emit);
    }
    private subagent(u: any) {
        if (this.subagents.has(u.toolCallId) || !this.ctx.turnId) return;
        const sub = acpSubagent(u, this.ctx.model?.());
        if (!sub) return;
        const w: WorkItem = {
            id: 'acp-' + u.toolCallId,
            type: 'subagent',
            origin: u.toolCallId,
            turnId: this.ctx.turnId,
            background: true,
            startedAt: Date.now(),
            status: 'running',
            ...sub,
        };
        this.subagents.set(u.toolCallId, w);
        this.n.emit('work.updated', { ...w });
    }
    close(status: WorkItem['status']) {
        for (const w of this.subagents.values())
            if (w.status === 'running') {
                w.status = status;
                w.endedAt = Date.now();
                this.n.emit('work.updated', { ...w });
            }
    }
    permissionTool(u: any) {
        const child = childSession(u);
        const call = child ? u : { ...this.tools.get(u.toolCallId), ...u };
        const tool = acpTool(this.n.cwd, call);
        // Keep raw spellings for the approval check; display paths may have
        // already resolved a traversal, junction or short name.
        const raw = [
            ...(call.locations ?? []),
            ...(call.content ?? []).filter((c: any) => c.type === 'diff'),
        ];
        const write =
            tool.type === 'fileChange' || tool.preview
                ? {
                      paths: [
                          ...tool.fullPaths,
                          ...raw.flatMap(c =>
                              typeof c?.path === 'string' ? [c.path.replace(/^\/(?=[A-Za-z]:\/)/, '')] : [],
                          ),
                      ],
                      incomplete:
                          child ||
                          call.kind === 'move' ||
                          !!tool.preview?.truncated ||
                          !tool.fullPaths.length ||
                          raw.some(c => typeof c?.path !== 'string'),
                  }
                : undefined;
        return { ...tool, write };
    }
    update(u: any) {
        if (this.n.ended) return;
        switch (u.sessionUpdate) {
            case 'agent_message_chunk':
            case 'agent_thought_chunk': {
                if (u.content?.type !== 'text') return;
                const thought = u.sessionUpdate === 'agent_thought_chunk';
                if (!thought) this.text += u.content.text;
                this.n.delta('reply', u.content.text, thought);
                break;
            }
            // ACP's own plan update: the agent's whole to-do list, replaced each time.
            case 'plan': {
                if (childSession(u)) break;
                const todos = checklist(u.entries);
                if (todos)
                    this.n.emit('tool.updated', {
                        id: 'acp-plan',
                        type: 'other',
                        target: 'plan',
                        ...snapshot(todos, 'acp-plan'),
                    });
                break;
            }
            case 'plan_update':
            case 'plan_removed':
                this.plans.update(u);
                break;
            case 'usage_update': {
                // OpenCode relays child notifications on the parent's session. The parent's
                // cumulative cost already covers those children; their context isn't ours.
                if (childSession(u)) break;
                const used = tokens(u.used) ? u.used : undefined;
                const sessionCost = u.cost === undefined ? undefined : acpCost(u.cost);
                if (used === undefined && sessionCost === undefined) break;
                this.n.emit('context', {
                    source: 'cli-live',
                    ...(used !== undefined
                        ? { used, ...(tokens(u.size) && u.size > 0 ? { size: u.size } : {}) }
                        : {}),
                    ...(sessionCost !== undefined ? { sessionCost } : {}),
                });
                if (this.estimateInput && used !== undefined && used !== this.lastEstimatedContext) {
                    this.lastEstimatedContext = used;
                    this.n.inputEstimate += used;
                }
                break;
            }
            case 'tool_call':
            case 'tool_call_update': {
                const id = u.toolCallId;
                if (typeof id !== 'string' || !id.trim()) break;
                // Filter before merging: even a status-only child failure could close a
                // parent's checklist. A sparse continuation of a child-only call can
                // omit _meta, but an explicit parent call can reuse the same ID.
                if (childSession(u)) {
                    if (!this.tools.has(id)) this.childOnlyTools.add(id);
                    break;
                }
                if (u.sessionUpdate === 'tool_call') this.childOnlyTools.delete(id);
                else if (this.childOnlyTools.has(id)) break;
                const old = this.tools.get(id),
                    merged = { ...old, ...u };
                this.tools.set(id, merged);
                const tool = acpTool(this.n.cwd, merged, u);
                const done = ['completed', 'failed'].includes(merged.status);
                if (!old) this.n.emit('tool.started', tool);
                // Content updates are snapshots, not deltas to append to the card.
                const output = done || u.content || u.rawOutput ? acpToolOutput(merged) : '';
                if (!done && output) this.n.emit('tool.updated', { ...tool, output });
                else if (old && (tool.todos || (tool.preview && u.content)))
                    this.n.emit('tool.updated', tool);
                this.subagent(merged);
                if (done)
                    this.n.emit('tool.done', {
                        ...tool,
                        status: merged.status,
                        exitCode: merged.rawOutput?.exit_code,
                        output,
                    });
                break;
            }
        }
    }
    finish(result: any) {
        const n = this.n;
        if (n.ended) return;
        if (this.text) n.emit('message.done', { role: 'assistant', id: 'reply', text: this.text });
        const counts = acpCounts(result.usage ?? {});
        if (Object.keys(counts).length) {
            n.known = new Set(Object.keys(counts) as (keyof Counts)[]);
            n.counts = { ...zero(), ...counts };
            n.official = true;
            n.tail = n.thought = '';
        }
        const reason = result.stopReason;
        this.close(
            reason === 'cancelled'
                ? 'stopped'
                : ['end_turn', 'max_tokens', 'max_turn_requests'].includes(reason)
                  ? 'completed'
                  : 'unknown',
        );
        if (reason === 'refusal') n.end('failed', msg('provider.theAgentDeclinedThisRequest'), 'other');
        else if (reason === 'cancelled') n.end('interrupted');
        else if (['end_turn', 'max_tokens', 'max_turn_requests'].includes(reason))
            n.end(
                'completed',
                undefined,
                undefined,
                undefined,
                false,
                reason === 'max_tokens'
                    ? msg('provider.agentOutputLimitReached')
                    : reason === 'max_turn_requests'
                      ? msg('provider.agentRequestLimitReachedForThisTurn')
                      : undefined,
            );
        else n.end('failed', concat(msg('provider.unknownStopReason'), reason), 'protocol');
    }
}
