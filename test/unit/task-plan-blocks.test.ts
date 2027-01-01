import { expect, test } from 'vitest';
import { planBlocks } from '../../src/shared/task-plan-blocks';
import { fresh, planTurn, promotionPlan, reviewBlock } from '../../src/shared/tasks';
import { view } from '../../src/renderer/view';
import type { Event } from '../../src/shared/types';
import { defaults } from '../../src/main/store';

const island = defaults().islands[0];
const a = { ...fresh(island.id), title: 'Title', brief: 'Use ``` inside the brief' };
const fence = (v: unknown, mark = '```') => mark + 'json\n' + JSON.stringify(v) + '\n' + mark;
const raw = fence({ assignments: [a] });
const event = (seq: number, kind: Event['kind'], data: Event['data'], turnId = 'one'): Event => ({
    threadId: 'chat',
    turnId,
    seq,
    at: seq,
    kind,
    data,
});
const end = event(9, 'turn.ended', { status: 'completed' });
const assistant = { role: 'assistant', text: raw, id: 'reply' };
const message = (text: string) => event(2, 'message.done', { ...assistant, text });

test('independent addresses survive repeated content, intervening JSON, messages and history', () => {
    const prefix = '☀️\r\n' + fence({ unrelated: true }) + '\r\n';
    const text = prefix + raw + '\n' + raw + '\n' + fence({ footer: true });
    const later = fence({ title: 'Other', assignments: [a] }, '~~~');
    const events = [
        message(text),
        event(4, 'message.done', { ...assistant, id: 'different', text: later }),
        end,
        event(10, 'message.done', assistant, 'two'),
        event(11, 'turn.ended', end.data, 'two'),
    ];
    const plans = planBlocks(events);
    expect(plans.map(p => p.raw)).toEqual([raw, raw, later, raw]);
    expect(plans.map(p => p.source)).toEqual([
        { thread: 'chat', turn: 'one', seq: 2, offset: prefix.length },
        { thread: 'chat', turn: 'one', seq: 2, offset: prefix.length + raw.length + 1 },
        { thread: 'chat', turn: 'one', seq: 4, offset: 0 },
        { thread: 'chat', turn: 'two', seq: 10, offset: 0 },
    ]);
    expect(view(events).cards.flatMap(c => c.plans ?? [])).toEqual(plans);
    expect(promotionPlan(events)?.source).toEqual(plans[3].source);
    expect(planTurn([message(text), end])?.text).toBe(raw);
});

test('examples, schema placeholders, nested code, malformed or unfinished blocks stay inert', () => {
    for (const text of [
        'Example only:\n' + raw,
        '## 範例\n\n' + raw,
        '~~~md\n' + raw + '\n~~~',
        raw.replace(/^/gm, '> '),
        raw.slice(0, -1),
        JSON.stringify({ assignments: [a] }),
        fence({ assignments: [] }),
        fence({ assignments: [{ title: 'T', brief: 'b' }] }),
        fence({ assignments: [{ ...a, brief: '…' }] }),
        fence({ assignments: [a], example: true }),
        fence({ assignments: Array(129).fill(a) }),
        fence({ assignments: [{ ...a, brief: 'x'.repeat(200000) }] }),
    ]) {
        expect(planBlocks([message(text), end])).toEqual([]);
        expect(promotionPlan([message(text), end])).toBeUndefined();
    }
    expect(planBlocks([message('```json\n{\n```\n' + raw), end])).toHaveLength(1);
});

test('never assemble a proposal across messages, tools, actors, streams or failed turns', () => {
    for (const rows of [
        [message(raw)],
        [event(1, 'message.delta', assistant), end],
        [event(1, 'tool.output', assistant), end],
        [event(1, 'tool.done', assistant), end],
        [event(1, 'message.done', { ...assistant, parent: 'child' }), end],
        [event(1, 'message.done', { ...assistant, role: 'user' }), end],
        [message(raw), event(3, 'message.delta', assistant), end],
        [message(raw), event(4, 'turn.ended', { status: 'failed' })],
        [message(raw), { ...end, threadId: 'other' }],
        [end, event(10, 'message.done', assistant)],
        [
            message(raw.slice(0, -3)),
            event(3, 'message.done', { ...assistant, id: 'other', text: '```' }),
            end,
        ],
    ])
        expect(planBlocks(rows)).toEqual([]);
});

test('dynamic model capabilities are exact; never trust history or attempts in JSON', () => {
    const model = '["route","opaque"]';
    const x = {
        ...a,
        model,
        effort: 'persistent',
        attempts: 'fake',
        doneBy: 'auto',
        worktree: { folder: '/' },
    };
    const [plan] = planBlocks([message(fence({ assignments: [x] })), end]);
    const check = (id: string, efforts: string[]) =>
        reviewBlock(plan, [island], { [island.id]: [{ model: id, default: false, efforts }] }, []);
    expect(check(model, ['persistent']).issues).toEqual([]);
    expect(check('opaque', ['persistent']).issues.length).toBeGreaterThan(0);
    expect(check(model, ['high']).issues.length).toBeGreaterThan(0);
    for (const k of ['attempts', 'doneBy', 'worktree']) expect(plan.assignments[0]).not.toHaveProperty(k);
});

test('legacy messages without provider IDs keep separate done events even with folded streaming text', () => {
    const data = { role: 'assistant', text: raw };
    const events = [
        event(1, 'message.delta', { ...data, text: 'partial' }),
        event(2, 'message.done', data),
        event(3, 'message.done', data),
        end,
    ];
    const cards = view(events).cards.filter(c => c.kind === 'message');
    expect(cards.map(c => c.d.text)).toEqual([raw, raw]);
    expect(cards.map(c => c.plans?.[0].source.seq)).toEqual([2, 3]);
});
