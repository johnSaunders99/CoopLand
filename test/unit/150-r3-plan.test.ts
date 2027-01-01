import { expect, test } from 'vitest';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { view } from '../../src/renderer/view';
import { ledger } from '../../src/shared/ledger';
import { todoProgress } from '../../src/shared/todos';
import type { Event } from '../../src/shared/types';

const main = { content: 'Main', status: 'in_progress' };
const done = { content: 'Read', status: 'completed' };
const other = { content: 'Child', status: 'completed' };
const child = { _meta: { 'opencode/child-session': {} } };
const call = { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'todo_write' };
const update = { sessionUpdate: 'tool_call_update', toolCallId: 'a' };
const list = (...todos: object[]) => ({ rawInput: { todos } });
const plan = (...entries: object[]) => ({ sessionUpdate: 'plan', entries });

function worker() {
    const events: Event[] = [];
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, threadId: 'w', turnId: 't', seq: events.length + 1, at: 1 });
    }, 'island');
    n.start('test');
    const turn = new AcpTurn(n, false, { turnId: 't' });
    const replay = (): Event[] => JSON.parse(JSON.stringify(events));
    const history = () =>
        view(replay()).cards.filter(c => c.kind === 'tool' && c.d.todos && !c.d.todoSuperseded);
    return { turn, events, replay, history, progress: () => todoProgress(events, 'w', 't') };
}

test('OpenCode: child snapshots and clears never reach the main event log, even without a child ID', () => {
    const w = worker();
    w.turn.update(plan(done, main));
    const before = w.events.length;
    for (const frame of [
        plan(other),
        plan(),
        { ...call, ...list(other) },
        { ...update, ...list() },
        { ...update, toolCallId: 'b', ...list(other) },
        { ...update, toolCallId: 'acp-plan', status: 'failed' },
        { sessionUpdate: 'tool_call', ...list() },
        { sessionUpdate: 'tool_call_update', ...list(other) },
    ]) {
        w.turn.update({ ...frame, ...child });
        expect(w.events).toHaveLength(before);
        expect(w.progress()).toMatchObject({ done: 1, total: 2, current: 'Main' });
    }
    expect(w.history().map(c => c.d.todos)).toEqual([w.progress()!.todos]);
    w.turn.update(plan(done, { ...main, status: 'deleted' }));
    expect(w.progress()).toMatchObject({ done: 1, total: 1 });
    w.turn.update(plan());
    w.turn.update({ ...child, ...plan(other) });
    expect(w.progress()).toBeUndefined();
    expect(w.history()).toEqual([]);
});

test('OpenCode: a colliding child cannot merge input, fail or seal a live parent tool', () => {
    const w = worker();
    w.turn.update({ ...call, ...list(main) });
    const before = w.events.length;
    w.turn.update({ ...child, ...call, title: 'subagent', ...list(other) });
    w.turn.update({ ...child, ...update, status: 'failed', rawOutput: { output: 'Child' } });
    expect(w.events).toHaveLength(before);
    expect(w.progress()?.current).toBe('Main');
    expect(w.turn.permissionTool({ toolCallId: 'a' })).toMatchObject({
        target: 'todo_write',
        todos: [{ text: 'Main' }],
    });
    expect(w.turn.permissionTool({ ...child, toolCallId: 'a' }).todos).toBeUndefined();
    w.turn.update({ ...update, ...list(done, main) });
    expect(w.progress()).toMatchObject({ done: 1, total: 2, current: 'Main' });
    w.turn.update({ ...update, status: 'completed' });
    w.turn.update({ ...child, ...update, status: 'failed', ...list() });
    expect(w.history().map(c => c.d)).toMatchObject([{ target: 'todo_write', status: 'completed' }]);
    expect(w.progress()?.total).toBe(2);
});

test('OpenCode: a partial continuation of a child-only ID stays isolated until a parent call starts', () => {
    const w = worker();
    w.turn.update(plan(main));
    w.turn.update({ ...child, ...call, status: 'in_progress' });
    w.turn.update({ ...update, ...list(other) });
    w.turn.update({ ...update, status: 'failed', ...list() });
    expect(w.progress()?.current).toBe('Main');
    w.turn.update(call);
    w.turn.update({ ...update, ...list(done, main) });
    expect(w.progress()).toMatchObject({ done: 1, total: 2 });
    w.turn.update({ ...update, ...list() });
    w.turn.update({ ...update, status: 'completed', ...list(done) });
    w.turn.update({ ...child, ...call, ...list(other) });
    expect(w.progress()).toBeUndefined();
    expect(w.history()).toEqual([]);
});

test('ACP: invalid tool IDs cannot create a shared anonymous checklist; legacy plans need no ID', () => {
    const w = worker();
    w.turn.update(plan(main));
    for (const toolCallId of [undefined, null, '', '  ', 1]) {
        w.turn.update({ ...call, toolCallId, ...list(other) });
        w.turn.update({ ...update, toolCallId, ...list() });
        expect(w.progress()?.current).toBe('Main');
    }
    w.turn.update({ ...update, ...list(done) });
    expect(w.progress()).toMatchObject({ done: 1, total: 1 });
    w.turn.update(plan());
    expect(w.history()).toEqual([]);
});

test('OpenCode: child removals, replacements and documents cannot change the parent plan collection', () => {
    const w = worker();
    const items = { type: 'items', planId: 'p', entries: [main] };
    const remove = { sessionUpdate: 'plan_removed', planId: 'p' };
    w.turn.update({ sessionUpdate: 'plan_update', plan: items });
    const before = w.events.length;
    w.turn.update({ ...child, ...remove });
    w.turn.update({ sessionUpdate: 'plan_update', plan: { ...items, ...child, entries: [] } });
    w.turn.update({ ...child, sessionUpdate: 'plan_update', plan: { ...items, entries: [other] } });
    w.turn.update({
        sessionUpdate: 'plan_update',
        plan: { ...child, type: 'markdown', planId: 'p', content: '- [x] Child' },
    });
    expect(w.events).toHaveLength(before);
    w.turn.update({ sessionUpdate: 'plan_update', plan: { ...items, planId: 'q', entries: [done] } });
    expect(w.progress()).toMatchObject({ current: 'Main', total: 2, done: 1 });
    w.turn.update(remove);
    expect(w.progress()).toMatchObject({ total: 1, done: 1 });
    w.turn.update({ ...remove, planId: 'q' });
    expect(w.history()).toEqual([]);
});

test('OpenCode: replay keeps only the parent cost and checklist, including after turn close', () => {
    const w = worker();
    const usage = { sessionUpdate: 'usage_update', used: 23, cost: { amount: 0.5, currency: 'USD' } };
    w.turn.update(usage);
    w.turn.update({ ...call, ...list(main) });
    w.turn.update({ ...child, ...usage, used: 99, cost: { amount: 9 } });
    w.turn.update({ ...plan(), _meta: { 'opencode/child-session': null } });
    w.turn.update({ ...child, ...update, status: 'failed' });
    expect(todoProgress(w.replay(), 'w', 't')?.current).toBe('Main');
    w.turn.finish({ stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 } });
    const before = w.events.length;
    w.turn.update({ ...child, ...plan(other) });
    w.turn.update({ ...update, ...list() });
    expect(w.events).toHaveLength(before);
    expect(w.history().map(c => c.d.todos)).toEqual([[{ text: 'Main', status: 'running' }]]);
    const rows = w.replay();
    const bill = ledger([...rows, ...rows]);
    expect(bill.total).toEqual({ input: 20, output: 3 });
    expect(bill.context.used).toBe(23);
    expect(bill.sessionCost).toMatchObject({ amount: 0.5, currency: 'USD' });
});
