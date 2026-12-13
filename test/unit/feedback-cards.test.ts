import { expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { Normalizer } from '../../src/main/providers/normalize';
import { Claude } from '../../src/main/providers/claude';
import { AcpTurn, acpTool } from '../../src/main/providers/acp-turn';
import type { Run } from '../../src/main/providers/types';
import { view } from '../../src/renderer/view';
import { TodoCard } from '../../src/renderer/todo-card';
import { todoList } from '../../src/shared/todos';
import { tr } from '../../src/shared/i18n';
import { zero, type Event } from '../../src/shared/types';

function turn(cwd = 'C:\\work\\project') {
    const events: Event[] = [];
    const n = new Normalizer(
        (kind, data) =>
            events.push({ kind, data, turnId: 't', threadId: 's', at: 1, seq: events.length + 1 }),
        'i',
        zero(),
        0,
        cwd,
    );
    n.start('測試');
    return { n, events };
}
const todos = (rows: Event[]) => view(rows).cards.filter(c => c.kind === 'tool' && Array.isArray(c.d.todos));

test('to-do lists from Claude, ACP tools, ACP plan updates and Codex share one shape', () => {
    expect(
        todoList([
            { content: 'alpha', status: 'completed', activeForm: 'Doing alpha' },
            { content: 'beta', status: 'in_progress' },
            { step: 'gamma', status: 'inProgress' },
            { content: 'delta', status: 'pending', priority: 'high' },
        ]),
    ).toEqual([
        { text: 'alpha', status: 'done' },
        { text: 'beta', status: 'running' },
        { text: 'gamma', status: 'running' },
        { text: 'delta', status: 'pending' },
    ]);
    for (const bad of [undefined, [], 'x', [{ status: 'pending' }], [{ content: '  ' }]])
        expect(todoList(bad), JSON.stringify(bad)).toBeUndefined();
});

test('Claude TodoWrite: only the newest list of a turn is shown, open, with its progress', () => {
    const { n, events } = turn();
    const write = (id: string, done: number) =>
        n.claude({
            type: 'assistant',
            message: {
                content: [
                    {
                        type: 'tool_use',
                        id,
                        name: 'TodoWrite',
                        input: {
                            todos: ['alpha', 'beta', 'gamma'].map((content, i) => ({
                                content,
                                status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
                            })),
                        },
                    },
                ],
            },
        });
    write('a', 0);
    write('b', 2);
    const lists = todos(events);
    expect(lists).toHaveLength(2);
    expect(lists[0].d.todoSuperseded).toBe(true);
    expect(lists[1].d.todoSuperseded).toBeUndefined();
    const html = renderToStaticMarkup(React.createElement(TodoCard, { todos: lists[1].d.todos }));
    expect(html).toContain(tr('todo.title', { done: 2, total: 3 }));
    expect(html).toContain('data-status="done"');
    expect(html).toContain('data-status="running"');
});

test('ACP: a todo_write tool and a plan update both become a to-do list', () => {
    const tool = acpTool('C:\\work\\project', {
        toolCallId: 'x',
        title: 'todo_write',
        kind: 'other',
        rawInput: { todos: [{ content: 'alpha', status: 'in_progress' }] },
    });
    expect(tool.todos).toEqual([{ text: 'alpha', status: 'running' }]);
    const { n, events } = turn();
    const acp = new AcpTurn(n);
    acp.update({
        sessionUpdate: 'plan',
        entries: [{ content: 'one', status: 'pending', priority: 'medium' }],
    });
    acp.update({
        sessionUpdate: 'plan',
        entries: [{ content: 'one', status: 'completed', priority: 'medium' }],
    });
    const lists = todos(events);
    expect(lists).toHaveLength(1);
    expect(lists[0].d.todos).toEqual([{ text: 'one', status: 'done' }]);
});

test('Codex turn/plan/updated becomes the turn to-do list, with its explanation', () => {
    const { n, events } = turn();
    const update = (status: string) =>
        n.codex({
            method: 'turn/plan/updated',
            params: {
                threadId: 'th',
                turnId: 'tu',
                explanation: 'Two steps',
                plan: [
                    { step: 'read', status: 'completed' },
                    { step: 'write', status },
                ],
            },
        });
    update('inProgress');
    update('completed');
    const lists = todos(events);
    expect(lists).toHaveLength(1);
    expect(lists[0].d).toMatchObject({
        todoNote: 'Two steps',
        todos: [
            { text: 'read', status: 'done' },
            { text: 'write', status: 'done' },
        ],
    });
    // Not counted as a tool call of its own.
    expect(events.some(e => e.kind === 'tool.started')).toBe(false);
});

test('Claude ExitPlanMode shows the plan; keep planning tells Claude to wait instead of "denied"', () => {
    const { n, events } = turn();
    const frames: any[] = [];
    const claude = new Claude({ raw() {}, save() {}, models() {} });
    claude.wire = { write: (_id: string, frame: any) => frames.push(frame) } as any;
    const run = {
        cwd: 'C:\\work\\project',
        n,
        approvals: new Map(),
        inputs: new Map(),
        thread: { id: 'th', options: { permission: 'read' } },
    } as unknown as Run;
    claude.run = run;
    const plan = '# Plan\n\n1. Add hello.txt\n2. Check it';
    claude.message({
        type: 'control_request',
        request_id: 'p1',
        request: {
            subtype: 'can_use_tool',
            tool_name: 'ExitPlanMode',
            input: { plan, planFilePath: 'C:\\plans\\x.md' },
            permission_suggestions: [
                {
                    type: 'addRules',
                    destination: 'session',
                    behavior: 'allow',
                    rules: [{ toolName: 'ExitPlanMode' }],
                },
            ],
        },
    });
    const request = events.at(-1)!;
    expect(request.kind).toBe('approval.requested');
    expect(request.data).toMatchObject({ plan, session: false, reason: '' });
    expect(request.data.title).toBe(tr('plan.approvalTitle'));
    run.approvals.get(request.data.id)!('deny');
    expect(frames.at(-1).response.response).toEqual({
        behavior: 'deny',
        message: tr('provider.keepPlanning'),
    });
    // An ordinary request still says "denied".
    claude.message({
        type: 'control_request',
        request_id: 'w1',
        request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' } },
    });
    const write = events.at(-1)!;
    expect(write.data.plan).toBeUndefined();
    run.approvals.get(write.data.id)!('deny');
    expect(frames.at(-1).response.response.message).toBe(tr('provider.userDeniedThisOperation'));
});

test('question cards show each header and every option description; plan approvals use the plan buttons', async () => {
    const { defaults } = await import('../../src/main/store');
    const { RequestForm, ApprovalContent } = await import('../../src/renderer/inbox');
    const { ApprovalButtons } = await import('../../src/renderer/allow-commands');
    const settings = defaults();
    const questions = [
        {
            question: 'Which color?',
            header: 'Color',
            multiSelect: false,
            options: [
                { label: 'Red', description: 'Choose red' },
                { label: 'Blue', description: '' },
            ],
        },
    ];
    const plan = '# Plan\n\n1. Step one';
    const event = (kind: string, data: any) => ({ kind, data, turnId: 'tu', threadId: 'th', at: 1, seq: 1 });
    const s: any = {
        settings,
        state: { threads: [], projects: [], tasks: [] },
        models: {},
        logs: {
            th: [
                event('input.requested', { id: 'q', questions }),
                event('approval.requested', { id: 'a', title: 'x', plan }),
            ],
        },
        work: {},
        inbox: [],
        minuteMs: 60000,
        waits: {},
    };
    const item = (kind: string, request: string) =>
        ({ id: request, kind, thread: 'th', turn: 'tu', request, state: 'open', at: 1 }) as any;
    const form = renderToStaticMarkup(
        React.createElement(RequestForm, { i: item('question', 'q'), s, act: async () => {} }),
    );
    expect(form).toContain('<span class="q-header">Color</span>');
    // The option's name stays its label; the description is attached as its description.
    const hint = /<button aria-pressed="false" aria-describedby="([^"]+)">/.exec(form)?.[1];
    expect(hint).toBeTruthy();
    expect(form).toContain(`<small id="${hint}" aria-hidden="true">Choose red</small>`);
    expect(form.match(/aria-describedby=/g)).toHaveLength(1);
    expect(form).not.toContain('title="Choose red"');
    const content = renderToStaticMarkup(
        React.createElement(ApprovalContent, { i: item('approval', 'a'), s }),
    );
    expect(content).toContain('<h1>Plan</h1>');
    const buttons = renderToStaticMarkup(
        React.createElement(ApprovalButtons, { s, thread: 'th', run: () => {}, data: { id: 'a', plan } }),
    );
    expect(buttons).toContain(tr('plan.go'));
    expect(buttons).toContain(tr('plan.keep'));
    expect(buttons).not.toContain(tr('inbox.allow') + '<');
});
