import { tr, msg, concat, fields } from '../../shared/i18n';
import fs from 'node:fs';
import { win32 } from 'node:path';
import { pathFor } from '../path-for';
import { preview } from '../preview';
import { type Counts, zero } from '../../shared/types';
import { Normalizer, pathLabel } from './normalize';
import { acpSubagent } from './acp-subagent';
import { todoList } from '../../shared/todos';
import type { WorkItem } from '../../shared/work';
export function acpCounts(u: any): Partial<Counts> {
    const result: Partial<Counts> = {};
    for (const [k, v] of Object.entries({
        input: u.inputTokens,
        cacheRead: u.cachedReadTokens,
        cacheWrite: u.cachedWriteTokens,
        reasoning: u.thoughtTokens,
        output:
            Number.isFinite(u.outputTokens) && Number.isFinite(u.thoughtTokens)
                ? Math.max(0, u.outputTokens - u.thoughtTokens)
                : undefined,
    }))
        if (Number.isFinite(v)) result[k as keyof Counts] = v as number;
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

export function acpTool(cwd: string, u: any) {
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
    const todos = todoList(u.rawInput?.todos);
    return {
        id: u.toolCallId,
        ...(change ? { preview: change } : {}),
        ...(todos ? { todos } : {}),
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
    // 6a: dsh reports only the context size, once per model call. Each call sends about that much input, so the sum is
    // an estimate of the turn's input tokens. It is shown as an estimate and never counted as reported usage.
    // Subagents opened in this turn (see acp-subagent.ts): shown as work until the turn ends, which is when they close.
    private subagents = new Map<string, WorkItem>();
    constructor(
        readonly n: Normalizer,
        private estimateInput = false,
        private ctx: { turnId?: string; model?: () => string | undefined } = {},
    ) {}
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
        return acpTool(this.n.cwd, { ...this.tools.get(u.toolCallId), ...u });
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
                const todos = todoList(u.entries);
                if (todos)
                    this.n.emit('tool.updated', { id: 'acp-plan', type: 'other', target: 'plan', todos });
                break;
            }
            case 'usage_update':
                this.n.emit('context', { used: u.used, size: u.size, source: 'cli-live' });
                if (this.estimateInput && Number.isFinite(u.used) && u.used > 0)
                    this.n.inputEstimate += u.used;
                break;
            case 'tool_call':
            case 'tool_call_update': {
                const old = this.tools.get(u.toolCallId),
                    merged = { ...old, ...u };
                this.tools.set(u.toolCallId, merged);
                const tool = acpTool(this.n.cwd, merged);
                const done = ['completed', 'failed'].includes(merged.status);
                if (!old) this.n.emit('tool.started', tool);
                // Content updates are snapshots, not deltas to append to the card.
                const output = done || u.content || u.rawOutput ? acpToolOutput(merged) : '';
                if (!done && output) this.n.emit('tool.updated', { ...tool, output });
                else if (old && tool.preview && u.content) this.n.emit('tool.updated', tool);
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
        if (result.usage) {
            const counts = acpCounts(result.usage);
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
