import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { Acp } from '../../src/main/providers/acp';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { StepSummary } from '../../src/renderer/step-summary';
import { view } from '../../src/renderer/view';
import { agents } from '../../src/shared/agents';
import { todoProgress } from '../../src/shared/todos';
import type { Event } from '../../src/shared/types';

// Replace transport only: exercise initialize, session routing and the actual prompt lifetime.
const rpc = vi.fn();
let receive: (message: unknown) => void;
vi.mock('../../src/main/providers/wire', () => ({
    fake: () => true,
    Wire: class {
        rpc = rpc;
        constructor(...args: any[]) {
            receive = args[6];
        }
    },
}));

const hooks = { raw() {}, save() {}, models() {} };
const labels = ['Read', 'Test', 'Review', 'Report'];
const entries = (done: number) =>
    labels.map((content, i) => ({
        content,
        priority: 'medium',
        status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
    }));
const items = (planId: string, rows: unknown) => ({
    sessionUpdate: 'plan_update',
    plan: { type: 'items', planId, entries: rows },
});
const remove = (planId: string) => ({ sessionUpdate: 'plan_removed', planId });

function worker(threadId = 'worker', turnId = 'turn', events: Event[] = []) {
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, threadId, turnId, seq: events.length + 1, at: 1 });
    }, 'island');
    n.start('test');
    const run = {
        n,
        thread: { id: threadId },
        localTurn: turnId,
        text: 'test',
        cwd: process.cwd(),
        island: { id: 'island', args: [] },
        options: { permission: 'ask' },
    } as unknown as Run;
    return { n, run, events, progress: () => todoProgress(events, threadId, turnId) };
}

function claudeWorker(threadId?: string, turnId?: string, events?: Event[]) {
    const w = worker(threadId, turnId, events);
    const adapter = new Claude(hooks);
    adapter.run = w.run;
    const call = (id: string, name: string, input: unknown, parent?: string) =>
        adapter.message({
            type: 'assistant',
            parent_tool_use_id: parent,
            message: { content: [{ type: 'tool_use', id, name, input }] },
        });
    const result = (id: string, output: unknown, is_error = false, parent?: string) =>
        adapter.message({
            type: 'user',
            parent_tool_use_id: parent,
            tool_use_result: output,
            message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'result', is_error }] },
        });
    const create = (id: string, subject: string) => {
        call('new-' + id, 'TaskCreate', { subject, description: subject });
        result('new-' + id, { task: { id, subject } });
    };
    const patch = (id: string, taskId: string, fields: Record<string, string>) => {
        call(id, 'TaskUpdate', { taskId, ...fields });
        result(id, { success: true, taskId, updatedFields: Object.keys(fields) });
    };
    return { ...w, adapter, call, result, create, patch };
}

test('Claude: use returned IDs, not call order or subject; replay, rename and delete replace immutable snapshots', () => {
    const w = claudeWorker();
    w.call('a', 'TaskCreate', { subject: 'Read' });
    w.call('b', 'TaskCreate', { subject: 'Read' });
    expect(w.progress()).toBeUndefined();
    w.result('b', { task: { id: '42', subject: 'Read' } });
    w.result('a', { task: { id: '8', subject: 'Read' } });
    w.create('5', 'Review');
    w.create('6', 'Report');
    const before = w.progress();
    expect(before).toMatchObject({ done: 0, total: 4, todoSource: 'claude-tasks' });
    w.patch('finish', '42', { status: 'completed' });
    w.patch('start', '8', { status: 'in_progress', subject: 'Test', activeForm: 'Testing' });
    w.patch('finish', '42', { status: 'completed' });
    w.result('b', { task: { id: '42', subject: 'Read' } });
    expect(w.progress()).toMatchObject({ done: 1, total: 4, current: 'Testing' });
    expect(w.progress()?.todos[1]).toMatchObject({ taskId: '8', text: 'Test', status: 'running' });
    expect(before?.todos.every(t => t.status === 'pending')).toBe(true);
    w.patch('remove', '42', { status: 'deleted' });
    w.patch('late', '42', { status: 'completed' });
    expect(w.progress()).toMatchObject({ done: 0, total: 3 });
    for (const id of ['8', '5', '6']) w.patch('remove-' + id, id, { status: 'deleted' });
    expect(w.progress()).toBeUndefined();
    expect(view(w.events).cards.find(c => c.d.todos)?.d.todoSuperseded).toBe(true);
    w.create('7', 'Again');
    expect(view(w.events).cards.find(c => c.d.todos)?.d.todoSuperseded).toBe(false);
});

test('Claude: do not count failed, unpaired, unrelated or child calls; accept only confirmed patches', () => {
    const w = claudeWorker();
    w.call('x', 'TaskCreate', { subject: 'X' });
    w.result('x', { task: { id: '1', subject: 'X' } }, true);
    w.call('y', 'TaskCreate', { subject: 'Y' });
    w.result('y', 'Task #2 created successfully: Y');
    w.call('one', 'TaskCreate', { subject: 'One' });
    w.call('two', 'TaskCreate', { subject: 'Two' });
    w.adapter.message({
        type: 'user',
        tool_use_result: { task: { id: 'ambiguous', subject: 'One' } },
        message: {
            content: ['one', 'two'].map(tool_use_id => ({ type: 'tool_result', tool_use_id, content: '' })),
        },
    });
    w.call('child', 'TaskCreate', { subject: 'Child' }, 'sub');
    w.result('child', { task: { id: '3', subject: 'Child' } }, false, 'sub');
    w.call('child-list', 'TodoWrite', { todos: entries(1) }, 'sub');
    w.call('other', 'ExitPlanMode', { todos: entries(1), plan: '- [x] Draft' });
    expect(w.progress()).toBeUndefined();
    w.create('1', 'Read');
    w.call('no', 'TaskUpdate', { taskId: '1', status: 'completed' });
    w.result('no', { success: false, taskId: '1', updatedFields: [] });
    w.call('wrong', 'TaskUpdate', { taskId: '1', status: 'completed' });
    w.result('wrong', { success: true, taskId: '2', updatedFields: ['status'] });
    expect(w.progress()).toMatchObject({ done: 0, total: 1 });
    w.call('ok', 'TaskUpdate', { task_id: '1', status: 'completed' });
    expect(w.progress()?.done).toBe(0);
    w.result('ok', {
        success: true,
        taskId: '1',
        updatedFields: ['status'],
        statusChange: { from: 'pending', to: 'completed' },
    });
    expect(w.progress()?.done).toBe(1);
});

test('Claude: de-identified background notifications remain work, not task-list progress', () => {
    const w = claudeWorker();
    const lines = fs.readFileSync('test/fixtures/cli-samples/claude-stream-background.jsonl', 'utf8');
    for (const line of lines.trim().split(/\r?\n/)) {
        const { dir, msg } = JSON.parse(line);
        if (dir === 'in' && msg.type === 'system' && msg.subtype.startsWith('task_')) w.adapter.message(msg);
    }
    expect(w.events.some(e => e.kind === 'work.updated' && e.data.status === 'completed')).toBe(true);
    expect(w.progress()).toBeUndefined();
});

test('Claude: reused IDs across workers and turns do not share rows; interruption never checks a box', () => {
    const a = claudeWorker('a', 't');
    const b = claudeWorker('b', 't', a.events);
    a.create('1', 'A');
    b.create('1', 'B');
    b.patch('done', '1', { status: 'completed' });
    expect(a.progress()).toMatchObject({ done: 0, total: 1 });
    expect(b.progress()).toMatchObject({ done: 1, total: 1 });
    a.n.end('interrupted');
    expect(a.progress()).toBeUndefined();
    expect(a.events.find(e => e.threadId === 'a' && e.data.todos)?.data.todos[0].status).toBe('pending');
    const next = claudeWorker('a', 'next', a.events);
    next.patch('late', '1', { status: 'completed' });
    expect(next.progress()).toBeUndefined();
    next.call('todo', 'TodoWrite', { todos: entries(0) });
    expect(next.progress()).toMatchObject({ todoSource: 'claude-todo', done: 0, total: 4 });
    next.call('clear', 'TodoWrite', { todos: [] });
    expect(next.progress()).toBeUndefined();
    expect(b.progress()?.done).toBe(1);
});

test('Codex: a proposal is not a checklist; replace, clear, restart and reject other turns', () => {
    const w = worker();
    const adapter = new Codex(hooks);
    adapter.live.set('worker', w.run);
    adapter.byRemote.set('remote', 'worker');
    const send = (method: string, params: object) =>
        adapter.message({ method, params: { threadId: 'remote', turnId: 't', ...params } });
    send('turn/started', { turn: { id: 't' } });
    send('item/started', { item: { type: 'userMessage', id: 'user' } });
    send('item/completed', { item: { id: 'p', type: 'plan', text: '- [x] Just a proposal' } });
    expect(w.events.at(-1)?.kind).toBe('plan');
    send('turn/plan/updated', { turnId: 'old', plan: [{ step: 'Old', status: 'completed' }] });
    expect(w.progress()).toBeUndefined();
    const plan = [{ step: 'Check', status: 'inProgress' }];
    send('turn/plan/updated', { plan, explanation: 'First' });
    send('turn/plan/updated', { plan: [], turnId: 'other' });
    send('turn/started', { threadId: 'child', turn: { id: 'sub', rootTurnId: 't' } });
    send('turn/plan/updated', { threadId: 'child', turnId: 'sub', plan: [] });
    expect(view(w.events).cards.filter(c => c.d.todos && !c.d.todoSuperseded)).toHaveLength(1);
    expect(w.progress()).toMatchObject({ current: 'Check', todoNote: 'First', todoSource: 'codex-plan' });
    send('turn/plan/updated', { plan: [] });
    expect(w.progress()).toBeUndefined();
    send('turn/plan/updated', { plan, explanation: null });
    const cards = view(w.events).cards.filter(c => c.d.todos && !c.d.todoSuperseded);
    expect(cards).toHaveLength(1);
    expect(cards[0].d.todoNote).toBeFalsy();
});

test('ACP: replace one ID in place, keep siblings, ignore malformed input, remove only known plans', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    acp.update(items('a', entries(0).slice(0, 2)));
    acp.update(items('b', entries(0).slice(2)));
    expect(w.progress()).toMatchObject({ done: 0, total: 4, current: 'Read' });
    const reordered = items('a', entries(1).slice(0, 2).reverse());
    acp.update(reordered);
    acp.update(reordered);
    acp.update(items('a', [{}]));
    acp.update(remove('missing'));
    expect(w.progress()).toMatchObject({
        done: 1,
        total: 4,
        current: 'Test',
        todoSource: 'acp-items',
        todoPlans: [
            { planId: 'a', count: 2 },
            { planId: 'b', count: 2 },
        ],
    });
    expect(w.progress()?.todos.map(t => t.text)).toEqual(['Test', 'Read', 'Review', 'Report']);
    acp.update(remove('a'));
    acp.update(remove('a'));
    expect(w.progress()).toMatchObject({ done: 0, total: 2 });
    acp.update(items('b', []));
    expect(w.progress()).toBeUndefined();
    expect(view(w.events).cards.filter(c => c.d.todos && !c.d.todoSuperseded)).toHaveLength(0);
});

test('ACP: switching a plan between Markdown and items retires only its previous representation', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    const markdown = {
        sessionUpdate: 'plan_update',
        plan: { type: 'markdown', planId: 'doc', content: '- [x] Draft' },
    };
    acp.update(markdown);
    expect(w.progress()).toBeUndefined();
    expect(w.events.at(-1)).toMatchObject({ kind: 'plan', data: { text: '- [x] Draft' } });
    acp.update(items('a', entries(1)));
    acp.update(items('doc', entries(0)));
    expect(w.progress()?.total).toBe(8);
    expect(view(w.events).cards.find(c => c.kind === 'plan')?.d.removed).toBe(true);
    acp.update(markdown);
    expect(w.progress()).toMatchObject({ done: 1, total: 4 });
    acp.update(remove('doc'));
    expect(w.progress()?.total).toBe(4);
    expect(w.events.at(-1)).toMatchObject({ kind: 'plan', data: { removed: true } });
});

test('ACP: tool input may arrive late; output or completion must not resurrect cached todos', () => {
    const w = worker();
    const acp = new AcpTurn(w.n, true);
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'x' };
    acp.update({ ...update, sessionUpdate: 'tool_call', title: 'todo_write', kind: 'other' });
    acp.update({ ...update, rawInput: { todos: entries(0) } });
    expect(w.progress()).toMatchObject({ todoSource: 'acp-tool', done: 0, total: 4 });
    acp.update({ sessionUpdate: 'plan', entries: entries(1) });
    acp.update({ ...update, rawOutput: { output: 'ok' } });
    acp.update({ ...update, status: 'completed' });
    expect(w.progress()).toMatchObject({ todoSource: 'acp-plan', done: 1, total: 4 });
    acp.update({ sessionUpdate: 'plan', entries: [] });
    expect(w.progress()).toBeUndefined();
    expect(view(w.events).cards.some(c => c.d.todos && !c.d.todoSuperseded)).toBe(false);
});

test.each(agents.filter(a => a.kind === 'acp'))(
    '$id: advertise plan operations only, isolate sessions and discard late updates',
    async agent => {
        const adapter = new Acp(hooks, () => {}, { models: [], modes: [], defaults: {} });
        const a = worker('a'),
            b = worker('b', 'turn', a.events);
        const prompt = new Map<string, () => void>();
        rpc.mockReset().mockImplementation(async (id, method) => {
            if (method === 'initialize') return { protocolVersion: 1 };
            if (method === 'session/new') return { sessionId: 'session-' + id, configOptions: [] };
            if (method === 'session/prompt') {
                await new Promise<void>(resolve => prompt.set(id, resolve));
                return { stopReason: 'end_turn' };
            }
            throw new Error(method);
        });
        const send = (run: Run) => {
            Object.assign(run.island, { preset: agent.id, provider: agent.kind, args: agent.args });
            return adapter.send(run);
        };
        const sends = [send(a.run), send(b.run)];
        await vi.waitFor(() => expect(prompt.size).toBe(2));
        expect(rpc.mock.calls[0][2].clientCapabilities).toEqual({
            plan: {},
            terminal: false,
            fs: { readTextFile: false, writeTextFile: false },
        });
        const update = (id: string, update: unknown) =>
            receive({ method: 'session/update', params: { sessionId: 'session-' + id, update } });
        const strip = () => renderToStaticMarkup(createElement(StepSummary, { progress: a.progress() }));
        update('a', { sessionUpdate: 'plan', entries: entries(2) });
        expect(a.progress()).toMatchObject({ todoSource: 'acp-plan', done: 2, total: 4 });
        expect(strip()).toContain('2/4');
        update('a', { sessionUpdate: 'plan', entries: [] });
        expect(a.progress()).toBeUndefined();
        update('a', {
            sessionUpdate: 'tool_call',
            toolCallId: 'call',
            kind: 'other',
            title: 'todo_write',
            rawInput: { todos: entries(3) },
        });
        expect(a.progress()).toMatchObject({ todoSource: 'acp-tool', done: 3, total: 4 });
        expect(strip()).toContain('3/4');
        update('a', items('same', entries(0)));
        update('b', items('same', entries(1)));
        update('unknown', remove('same'));
        expect(a.progress()).toMatchObject({ done: 0, total: 4 });
        expect(strip()).toContain('0/4');
        expect(b.progress()).toMatchObject({ done: 1, total: 4 });
        update('a', remove('same'));
        update('a', {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call',
            status: 'completed',
            rawInput: { todos: entries(4) },
        });
        expect(a.progress()).toBeUndefined();
        expect(strip()).toBe('');
        const visible = view(a.events).cards.filter(c => c.d.todos && !c.d.todoSuperseded);
        expect(visible.map(c => c.d.todos[1].status)).toEqual(['running']);
        expect(b.progress()?.done).toBe(1);
        for (const finish of prompt.values()) finish();
        await Promise.all(sends);
        const count = a.events.length;
        update('a', items('same', entries(4)));
        expect(a.events).toHaveLength(count);
        expect(b.progress()).toBeUndefined();
    },
);

test('legacy event logs need no source tag, and child events cannot take over the live strip', () => {
    const w = worker();
    w.n.emit('tool.started', { id: 'old', todos: [{ text: 'Old', status: 'running' }] });
    w.n.emit('tool.updated', { id: 'child', parent: 'sub', todos: [] });
    expect(w.progress()).toMatchObject({ current: 'Old', done: 0, total: 1 });
    w.n.end('completed');
    expect(w.progress()).toBeUndefined();
});
