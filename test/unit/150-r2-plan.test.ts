import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { StepSummary } from '../../src/renderer/step-summary';
import { ToolCard } from '../../src/renderer/tool-card';
import { createViewSelector, view } from '../../src/renderer/view';
import { todoProgress } from '../../src/shared/todos';
import type { Event } from '../../src/shared/types';

const done = { content: 'Read', status: 'completed' };
const running = { content: 'Check', status: 'in_progress' };
const pending = { content: 'Report', status: 'pending' };

function worker() {
    const events: Event[] = [];
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, threadId: 'chat', turnId: 'turn', seq: events.length + 1, at: 1 });
    }, 'island');
    n.start('test');
    const progress = () => todoProgress(events, 'chat', 'turn');
    const strip = () => renderToStaticMarkup(createElement(StepSummary, { progress: progress() }));
    const history = () =>
        view(events)
            .cards.filter(c => c.kind === 'tool')
            .map(card => renderToStaticMarkup(createElement(ToolCard, { card, thread: 'chat', lang: 'en' })))
            .join('');
    return { n, events, progress, strip, history };
}

test('Codex: native steps render checked, running and pending; remove, reorder and clear really replace', () => {
    const w = worker();
    const plan = (rows: (typeof done)[]) =>
        w.n.codex({
            method: 'turn/plan/updated',
            params: {
                threadId: 'remote',
                turnId: 't',
                plan: rows.map(({ content, status }) => ({
                    step: content,
                    status: status === 'in_progress' ? 'inProgress' : status,
                })),
            },
        });
    w.n.codex({
        method: 'item/completed',
        params: { item: { type: 'plan', id: 'doc', text: '- [x] Draft' } },
    });
    expect(w.strip()).toBe('');
    plan([done, running, pending]);
    expect(w.strip()).toContain('1/3');
    const html = w.history();
    expect(html).toContain('☑');
    expect(html).toContain('<s>Read</s>');
    expect(html).toContain('aria-current="step"');
    expect(html).toContain('☐');
    const css = readFileSync('src/renderer/chat.css', 'utf8');
    expect(css).toMatch(
        /\.todo-card li\[data-status='done'\] > span:last-child\s*\{[^}]*text-decoration: line-through/,
    );
    expect(css).toMatch(/\.todo-card li\[data-status='running'\]\s*\{[^}]*font-weight: 700/);
    plan([pending, running]);
    expect(w.progress()?.todos.map(t => t.text)).toEqual(['Report', 'Check']);
    expect(w.strip()).toContain('0/2');
    expect(w.history()).not.toContain('Read');
    plan([done]);
    expect(w.strip()).toContain('1/1');
    expect(view(w.events).busy).toBe(true);
    expect(w.events.some(e => e.kind === 'turn.ended' || e.kind === 'approval.resolved')).toBe(false);
    plan([]);
    expect(w.history()).toBe('');
    expect(w.strip()).toBe('');
    expect(view(w.events).cards.find(c => c.kind === 'plan')?.d.text).toBe('- [x] Draft');
});

function claude() {
    const w = worker();
    const call = (id: string, name: string, input: object) =>
        w.n.claude({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const result = (tool_use_id: string, output: object, is_error = false) =>
        w.n.claude({
            type: 'user',
            tool_use_result: output,
            message: { content: [{ type: 'tool_result', tool_use_id, is_error, content: 'result' }] },
        });
    return { ...w, call, result };
}

test('Claude TodoWrite: failed preview leaves a failure record, never a checked list or an older card', () => {
    const w = claude();
    w.call('a', 'TodoWrite', { todos: [pending] });
    w.call('b', 'TodoWrite', { todos: [done] });
    w.result('b', {}, true);
    w.result('a', {});
    expect(w.strip()).toBe('');
    expect(w.history()).not.toContain('todo-card');
    expect(w.history()).toContain('data-tool-state="failed"');
    w.call('c', 'TodoWrite', { todos: [{ ...running, activeForm: 'Checking' }] });
    expect(w.progress()?.current).toBe('Checking');
    w.call('d', 'TodoWrite', { todos: [] });
    w.result('c', {});
    expect(w.strip()).toBe('');
    expect(w.history()).not.toContain('Checking');
});

test('Claude Tasks: older successful replies cannot undo a newer status, deletion or full replacement', () => {
    const w = claude();
    w.call('create', 'TaskCreate', { subject: 'Read' });
    w.result('create', { task: { id: '1' } });
    const patch = (call: string, status: string) => w.call(call, 'TaskUpdate', { taskId: '1', status });
    const success = { taskId: '1', success: true, updatedFields: ['status'] };
    patch('stale-delete', 'deleted');
    w.call('slow', 'TaskUpdate', { taskId: '1', subject: 'Read again', status: 'in_progress' });
    patch('fast', 'completed');
    w.result('fast', success);
    w.result('slow', { ...success, updatedFields: ['subject', 'status'] });
    w.result('stale-delete', success);
    expect(w.progress()).toMatchObject({ done: 1, total: 1 });
    expect(w.progress()?.todos[0].text).toBe('Read again');
    patch('remove', 'deleted');
    w.result('remove', success);
    w.call('duplicate', 'TaskCreate', { subject: 'Read' });
    w.result('duplicate', { task: { id: '1' } });
    expect(w.progress()).toBeUndefined();
    w.call('new', 'TaskCreate', { subject: 'Check' });
    w.call('clear', 'TodoWrite', { todos: [] });
    w.result('new', { task: { id: '2' } });
    expect(w.progress()).toBeUndefined();
    expect(w.history()).not.toContain('todo-card');
});

test('ACP: item and document conversions preserve siblings and group boundaries in historical ToolCard', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    const items = (planId: string, entries: object[]) =>
        acp.update({ sessionUpdate: 'plan_update', plan: { planId, type: 'items', entries } });
    const markdown = () =>
        acp.update({
            sessionUpdate: 'plan_update',
            plan: { planId: 'a', type: 'markdown', content: '- [x] Read' },
        });
    const docs = () => view(w.events).cards.filter(c => c.kind === 'plan' && !c.d.removed);
    acp.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '- [x] Test' } });
    expect(w.progress()).toBeUndefined();
    items('a', [done, pending]);
    items('b', [running]);
    expect(w.history()).toContain('data-plan-break="true"');
    markdown();
    expect(w.progress()).toMatchObject({ done: 0, total: 1, current: 'Check' });
    expect(docs()).toHaveLength(1);
    items('a', [pending, done]);
    expect(docs()).toHaveLength(0);
    expect(w.progress()?.todos.map(t => t.text)).toEqual(['Check', 'Report', 'Read']);
    acp.update({ sessionUpdate: 'plan_removed', planId: 'b' });
    expect(w.progress()).toMatchObject({ done: 1, total: 2 });
    markdown();
    acp.update({ sessionUpdate: 'plan_removed', planId: 'a' });
    expect(docs()).toHaveLength(0);
    expect(w.strip()).toBe('');
    expect(w.history()).toBe('');
});

test('OpenCode child-session metadata cannot change matching parent items or documents', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    const child = { 'opencode/child-session': { sessionId: 'child' } };
    const plan = { planId: 'p', type: 'items', entries: [running] };
    acp.update({ sessionUpdate: 'plan_update', plan });
    acp.update({ sessionUpdate: 'plan_removed', planId: 'p', _meta: child });
    acp.update({ sessionUpdate: 'plan_update', plan: { ...plan, _meta: child, entries: [done] } });
    expect(w.progress()).toMatchObject({ current: 'Check', done: 0, total: 1 });
    const doc = { planId: 'p', type: 'markdown', content: 'Draft' };
    acp.update({ sessionUpdate: 'plan_update', plan: doc });
    acp.update({ sessionUpdate: 'plan_update', plan, _meta: child });
    expect(w.progress()).toBeUndefined();
    expect(view(w.events).cards.find(c => c.kind === 'plan')?.d.text).toBe('Draft');
    acp.update({ sessionUpdate: 'plan_update', plan: { ...doc, content: ' ' } });
    expect(view(w.events).cards.some(c => c.kind === 'plan' && !c.d.removed)).toBe(false);
});

test('Structured deletion excludes the row; a malformed snapshot cannot clear or complete it', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    const write = (todos: object[]) =>
        acp.update({
            sessionUpdate: 'tool_call',
            toolCallId: String(w.events.length),
            title: 'todo_write',
            rawInput: { todos },
        });
    const removed = { ...pending, status: 'deleted' };
    write([done, pending]);
    expect(w.strip()).toContain('1/2');
    write([done, removed]);
    expect(w.strip()).toContain('1/1');
    expect(w.history()).not.toContain('Report');
    write([{ status: 'deleted' }]);
    expect(w.strip()).toContain('1/1');
    write([removed]);
    // The malformed call still has an ordinary tool audit row, not a checklist.
    expect(w.history()).toContain('todo_write');
    expect(w.history()).not.toContain('todo-card');
    expect(w.strip()).toBe('');
});

test('ACP: failed or closed calls and delayed first input behind a clear are not progress', () => {
    const w = worker();
    const acp = new AcpTurn(w.n);
    const start = (toolCallId: string) =>
        acp.update({ sessionUpdate: 'tool_call', toolCallId, title: 'todo_write' });
    const input = (toolCallId: string, status: string) =>
        acp.update({ sessionUpdate: 'tool_call_update', toolCallId, status, rawInput: { todos: [done] } });
    start('old');
    acp.update({ sessionUpdate: 'plan', entries: [running] });
    acp.update({ sessionUpdate: 'plan', entries: [] });
    input('old', 'completed');
    expect(w.progress()).toBeUndefined();
    start('failed');
    input('failed', 'in_progress');
    expect(w.strip()).toContain('1/1');
    input('failed', 'failed');
    input('failed', 'completed');
    expect(w.strip()).toBe('');
    expect(w.history()).not.toContain('todo-card');
    expect(w.history()).toContain('data-tool-state="failed"');
});

test('Replay: identical IDs across child and parent; late events cannot reopen closed turns', () => {
    const w = worker();
    const select = createViewSelector();
    const list = { id: 'same', todos: [{ text: 'Main', status: 'running' }] };
    w.n.emit('tool.updated', list);
    w.n.emit('tool.updated', { ...list, parent: 'child', todos: [] });
    const before = select([...w.events]);
    expect(before.cards.find(c => c.d.todos)?.d.todos).toEqual(list.todos);
    expect(w.progress()?.current).toBe('Main');
    w.n.emit('tool.updated', { id: 'clear', todos: [] });
    w.n.end('failed');
    w.n.emit('tool.updated', list);
    w.n.emit('plan', { id: 'late', text: 'late' });
    expect(w.progress()).toBeUndefined();
    const after = select([...w.events]);
    expect(after.cards.filter(c => c.kind === 'plan' || (c.d.todos && !c.d.todoSuperseded))).toEqual([]);
    expect(before.cards.find(c => c.d.todos)?.d.todoSuperseded).toBeFalsy();
});
