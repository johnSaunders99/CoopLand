import { test, expect } from 'vitest';
// @ts-expect-error The fake CLI's JSONL reader is a plain ES module.
import { rows } from '../fakes/tape.mjs';
import { Normalizer } from '../../src/main/providers/normalize';
import { ledger, tokenSum } from '../../src/shared/ledger';
import { watch } from '../../src/shared/watch';
import { view } from '../../src/renderer/view';
import type { Event } from '../../src/shared/types';
type Frame = { t: number; dir: string; msg: any };
function play(name: string, provider: 'codex' | 'claude') {
    const events: Event[] = [],
        src: Frame[] = rows(name);
    let at = 0;
    const n = new Normalizer(
        (kind, data) => events.push({ kind, data, seq: events.length + 1, at, threadId: 't', turnId: 'u' }),
        provider,
    );
    n.start('sample');
    for (const r of src) {
        at = r.t;
        if (r.dir === 'in') n[provider](r.msg);
    }
    return { events, src };
}
function unchanged(events: Event[], expected: number) {
    const old = events.filter(e => e.kind !== 'call');
    expect(ledger(events).total).toEqual(ledger(old).total);
    expect(tokenSum(ledger(events).total)).toBe(expected);
    expect(watch(events, 100000, 60000, true)).toEqual(watch(old, 100000, 60000, true));
    expect(watch(events, 100000, 60000, true).state).toBe('done');
}
test('recorded Agent hand-back, main and child calls and unchanged final accounting', () => {
    const { events } = play('claude-stream-subagent', 'claude');
    const agent = events.find(e => e.kind === 'tool.started' && e.data.type === 'agent')!;
    expect(agent.data.target).toBe('Read notes.txt first line');
    const children = events.filter(e => e.data.parent === agent.data.id);
    expect(children.filter(e => e.kind.startsWith('tool.')).map(e => e.kind)).toEqual([
        'tool.started',
        'tool.output',
        'tool.done',
    ]);
    expect(children.find(e => e.kind === 'tool.started')?.data.type).toBe('read');
    expect(children.find(e => e.kind === 'message.done')?.data.text).toBe('beta');
    expect(events.filter(e => e.kind === 'call' && !e.data.parent)).toHaveLength(2);
    expect(children.filter(e => e.kind === 'call')).toHaveLength(1);
    const cards = view(events).cards;
    expect(cards.filter(c => c.kind === 'message' && c.d.role === 'assistant')).toHaveLength(1);
    expect(cards.find(c => c.kind === 'tool')?.children?.map(c => c.kind)).toEqual(['tool', 'message']);
    unchanged(events, 52651);
});
test('repeated assistant blocks count one child call, Task alias and explicit child reply', () => {
    const events: Event[] = [];
    const n = new Normalizer(
        (kind, data) => events.push({ kind, data, at: 0, seq: events.length, threadId: 't', turnId: 'u' }),
        'claude',
    );
    n.claude({
        type: 'assistant',
        message: {
            id: 'm',
            content: [{ type: 'tool_use', name: 'Task', id: 'a', input: { description: 'inspect' } }],
        },
    });
    const message = {
        type: 'assistant',
        parent_tool_use_id: 'a',
        message: { id: 'child', content: [{ type: 'text', text: 'child only' }] },
    };
    n.claude(message);
    n.claude(message);
    n.claude({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'summary' }] },
        tool_use_result: { content: message.message.content },
    });
    expect(events.filter(e => e.kind === 'call')).toHaveLength(1);
    expect(view(events).cards.map(c => [c.d.type, c.children?.map(i => i.d.text)])).toEqual([
        ['agent', ['child only']],
    ]);
});
test.each([
    ['plain', 63277],
    ['approval', 126802],
] as const)('Codex %s: one call per token update, no extra consumption', (scenario, total) => {
    const { src, events } = play('codex-appserver-' + scenario, 'codex');
    expect(events.filter(e => e.kind === 'call')).toHaveLength(
        src.filter(r => r.dir === 'in' && r.msg.method === 'thread/tokenUsage/updated').length,
    );
    unchanged(events, total);
});
