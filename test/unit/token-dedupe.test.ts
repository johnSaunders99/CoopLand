import { expect, test } from 'vitest';
// @ts-expect-error The fake CLI's JSONL reader is a plain ES module.
import { rows } from '../fakes/tape.mjs';
import { Normalizer } from '../../src/main/providers/normalize';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { ledger, tokenSum } from '../../src/shared/ledger';
import type { Event } from '../../src/shared/types';

// ccusage #313: Claude can write one API call as several assistant lines (thinking, text, tool_use) that repeat the
// same message id and usage. A subagent's tokens must count once, and after the result they match Claude's total.
type Frame = { t: number; dir: string; msg: any };
const sample: Frame[] = rows('claude-stream-subagent');
function split(frames: Frame[]) {
    return frames.flatMap(f => {
        const m = f.msg;
        if (f.dir !== 'in' || m.type !== 'assistant' || !m.parent_tool_use_id) return [f];
        const blocks = [
            { type: 'thinking', thinking: 'Reading the file first.', signature: '' },
            { type: 'text', text: 'Let me read it.' },
            ...m.message.content,
        ];
        return blocks.map(b => ({ ...f, msg: { ...m, message: { ...m.message, content: [b] } } }));
    });
}
function play(frames: Frame[]) {
    const events: Event[] = [];
    let at = 0,
        beforeResult = 0;
    const n = new Normalizer(
        (kind, data) => events.push({ kind, data, seq: events.length + 1, at, threadId: 't', turnId: 'u' }),
        'claude',
    );
    n.start('sample');
    const claude = new Claude({ raw() {}, save() {}, models() {} });
    claude.run = {
        cwd: '.',
        n,
        approvals: new Map(),
        inputs: new Map(),
        thread: {
            id: 't',
            project: 'p',
            island: 'i',
            title: '',
            options: { model: '', effort: '', permission: 'ask' },
        },
        island: { id: 'i', provider: 'claude', name: 'Claude' },
        localTurn: 'u',
    } as unknown as Run;
    for (const f of frames) {
        at = f.t;
        if (f.dir !== 'in') continue;
        if (f.msg.type === 'result') beforeResult = tokenSum(ledger(events).total) ?? 0;
        claude.message(f.msg);
    }
    return { events, beforeResult, total: tokenSum(ledger(events).total) };
}
test("a subagent call split into thinking, text and tool_use lines counts once, then matches Claude's reported total", () => {
    const once = play(sample),
        repeated = split(sample),
        child = repeated.filter(
            f => f.dir === 'in' && f.msg.type === 'assistant' && f.msg.parent_tool_use_id,
        );
    expect(child).toHaveLength(3);
    expect(new Set(child.map(f => f.msg.message.id)).size).toBe(1);
    const twice = play(repeated);
    // While the turn runs: the same provisional count as the one-line recording, not three times the child call.
    expect(twice.beforeResult).toBe(once.beforeResult);
    const usage = child[0].msg.message.usage,
        childTokens =
            usage.input_tokens +
            usage.cache_read_input_tokens +
            usage.cache_creation_input_tokens +
            usage.output_tokens;
    expect(once.beforeResult).toBeGreaterThanOrEqual(childTokens);
    // After the result: Claude's own total for the turn, main and subagent together.
    const result = sample.find(f => f.msg.type === 'result')!.msg,
        reported = Object.values(result.model_usage_since_last_result as Record<string, any>).reduce(
            (a, v) =>
                a + v.inputTokens + v.outputTokens + v.cacheReadInputTokens + v.cacheCreationInputTokens,
            0,
        );
    expect([once.total, twice.total]).toEqual([reported, reported]);
    expect(twice.events.filter(e => e.kind === 'call' && e.data.parent)).toHaveLength(1);
});
