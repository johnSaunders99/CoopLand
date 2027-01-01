import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { CouncilAcp } from '../../src/main/council-acp';
import { runAcpChat } from '../../src/main/group-chat';
import { Acp } from '../../src/main/providers/acp';
import { AcpConfig } from '../../src/main/providers/acp-config';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import type { Store } from '../../src/main/store';
import { StepSummary } from '../../src/renderer/step-summary';
import { todoProgress } from '../../src/shared/todos';
import type { AcpInfo, Event, Options } from '../../src/shared/types';
import { modelCapabilities, snapshotCapabilities } from '../../src/shared/agents';

// Keep both JSONL transports, including the order of several lines from one read.
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn,
}));

const model = (currentValue = 'one', values = ['one', 'two']) => ({
    id: 'route',
    category: 'model',
    currentValue,
    options: values.map(value => ({ value })),
});
const depth = (currentValue = 'high', values = ['high', 'xhigh'], id = 'depth') => ({
    id,
    category: 'thought_level',
    currentValue,
    options: values.map(value => ({ value })),
});
const update = (u: object, sessionId = 's') => ({
    method: 'session/update',
    params: { sessionId, update: u },
});
const menu = (...configOptions: object[]) => update({ sessionUpdate: 'config_option_update', configOptions });
const text = update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } });
const stop = { stopReason: 'end_turn' };

function worker(preset = 'custom-acp', options: Partial<Options> = {}) {
    const events: Event[] = [];
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, threadId: 'worker', turnId: 'turn', seq: events.length + 1, at: 1 });
    }, 'island');
    n.start('test');
    const run = {
        n,
        thread: { id: 'worker' },
        localTurn: 'turn',
        cwd: process.cwd(),
        text: 'test',
        island: { id: 'island', provider: 'acp', preset, args: [], model: '' },
        options: { permission: 'ask', model: 'one', effort: 'xhigh', ...options },
        beforePrompt: vi.fn(),
        approvals: new Map(),
    } as unknown as Run;
    const progress = () => todoProgress(events, 'worker', 'turn');
    const strip = () =>
        renderToStaticMarkup(
            createElement(StepSummary, { progress: progress(), threadId: 'worker', turnId: 'turn' }),
        );
    return { run, n, events, progress, strip };
}

type Reply = (id: number, params: any) => object[];
function fixture(
    seat: boolean,
    opts: Partial<Options> = {},
    preset = 'custom-acp',
    cached: AcpInfo = { models: [], modes: [], defaults: {} },
) {
    const w = worker(preset, opts);
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null,
        signalCode: null,
    });
    const send = (...frames: object[]) =>
        child.stdout.write(frames.map(m => JSON.stringify(m) + '\n').join(''));
    const calls: any[] = [];
    const routes: Record<string, Reply> = {
        initialize: id => [{ id, result: { protocolVersion: 1 } }],
        'session/new': id => [{ id, result: { sessionId: 's', configOptions: [model(), depth()] } }],
        'session/set_config_option': id => [{ id, result: { configOptions: [model(), depth('xhigh')] } }],
        'session/prompt': id => [text, { id, result: stop }],
    };
    child.stdin.on('data', chunk => {
        const request = JSON.parse(String(chunk));
        calls.push(request);
        const reply = routes[request.method];
        if (reply) queueMicrotask(() => send(...reply(request.id, request.params)));
    });
    spawn.mockReturnValue(child);
    if (seat) w.run.thread.council = { id: 'c', origin: 'o' };
    const published: AcpInfo[] = [];
    const adapter = seat
        ? new CouncilAcp({ root: process.env.COOPLAND_DATA, state: { projects: [] } } as unknown as Store)
        : new Acp({ raw() {}, save() {}, models() {} }, info => published.push(info), cached);
    const start = () => adapter.send(w.run);
    const requests = (method: string) => calls.filter(c => c.method === method).map(c => c.params);
    const status = () => w.events.find(e => e.kind === 'turn.ended')?.data.status;
    const error = () => w.events.find(e => e.kind === 'error')?.data.messageMsg;
    return { ...w, calls, requests, send, routes, adapter, start, status, error, published };
}

test('interactive: delayed OpenCode variant after model acknowledgement, then switch back to default', async () => {
    const f = fixture(false, { model: 'two', effort: 'deep' }, 'opencode');
    const variant = (currentValue: string) => ({
        id: 'variant',
        currentValue,
        options: [{ value: 'light' }, { value: 'deep' }],
    });
    f.routes['session/new'] = id => [{ id, result: { sessionId: 's', configOptions: [model()] } }];
    f.routes['session/set_config_option'] = (id, p) => {
        if (p.value === 'two') {
            setTimeout(() => f.send(menu(model('two'), variant('light'))), 70);
            return [{ id, result: { configOptions: [model('two')] } }];
        }
        if (p.value === 'one') return [{ id, result: { configOptions: [model()] } }];
        setTimeout(() => f.send(menu(model('two'), variant(p.value))), 15);
        return [{ id, result: {} }];
    };
    await f.start();
    expect(f.status()).toBe('completed');
    expect(f.events.find(e => e.kind === 'model')?.data).toMatchObject({ name: 'two', effort: 'deep' });
    const back = worker('opencode', { model: '', effort: '' });
    back.run.thread.remote = 's';
    await f.adapter.send(back.run);
    expect(f.requests('session/set_config_option').map(p => [p.configId, p.value])).toEqual([
        ['route', 'two'],
        ['variant', 'deep'],
        ['route', 'one'],
    ]);
    expect(f.requests('session/prompt')).toHaveLength(2);
    const info = f.published.at(-1)!;
    expect(info.defaults).toEqual({ model: 'one' });
    expect(info.models[0].efforts).toEqual([]);
    expect(modelCapabilities(f.run.island, info.models, 'two')).toMatchObject({
        defaultEffort: 'light',
        efforts: ['light', 'deep'],
        capabilities: { effort: { state: 'available', source: 'acp-variant' } },
    });
});

test('interactive: delayed removal of a confirmed option prevents delivery', async () => {
    const f = fixture(false);
    f.routes['session/set_config_option'] = id => {
        setTimeout(() => f.send(menu(model())), 10);
        return [{ id, result: { configOptions: [model(), depth('xhigh')] } }];
    };
    await f.start();
    expect(f.status()).toBe('failed');
    expect(f.requests('session/prompt')).toEqual([]);
    expect(f.published.at(-1)?.models[0].efforts).toEqual([]);
});

test('interactive: a full clear supersedes retained model rows, including on reopen', async () => {
    const f = fixture(false);
    f.routes['session/prompt'] = id => [menu(), { id, result: stop }];
    await f.start();
    expect(f.status()).toBe('failed');
    const last = f.published.at(-1)!;
    const prior = f.published.at(-2)!;
    expect(last.models).toEqual([]);
    expect(prior.models[0].efforts).toContain('xhigh');
    const s = { models: { island: prior.models }, acp: { island: { ...last, cached: true } } };
    expect(snapshotCapabilities(JSON.parse(JSON.stringify(s)), f.run.island, 'one')).toMatchObject({
        efforts: [],
        capabilities: { model: { state: 'stale' }, effort: { state: 'stale' } },
    });
});

test('interactive: resume never writes another session’s cached default over its currentValue', async () => {
    const config = new AcpConfig(worker().run.island);
    config.update({ configOptions: [model(), depth()] });
    const f = fixture(false, { model: '', effort: '' }, 'custom-acp', config.catalog());
    f.run.thread.remote = 's';
    f.routes.initialize = id => [
        {
            id,
            result: {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {} } },
            },
        },
    ];
    f.routes['session/resume'] = id => [{ id, result: { configOptions: [model(), depth('xhigh')] } }];
    f.routes['session/set_config_option'] = id => [{ id, result: { configOptions: [model(), depth()] } }];
    await f.start();
    expect(f.requests('session/set_config_option')).toEqual([]);
    expect(f.status()).toBe('completed');
    expect(f.events.find(e => e.kind === 'model')?.data.effort).toBe('xhigh');
});

test('interactive: explicit effort cannot move a provider-default model to another route', async () => {
    const f = fixture(false, { model: '' });
    f.routes['session/set_config_option'] = id => [
        { id, result: { configOptions: [model('two'), depth('xhigh')] } },
    ];
    await f.start();
    expect(f.status()).toBe('failed');
    expect(f.requests('session/prompt')).toEqual([]);
});

for (const seat of [false, true]) {
    const path = seat ? 'text seat' : 'interactive';
    test.each([
        ['missing selector', [model()], 'xhigh'],
        ['stale currentValue', [model(), depth('xhigh', ['high'])], 'xhigh'],
        ['missing model', [depth('xhigh')], 'one'],
        ['delisted model', [model('one', ['two']), depth('xhigh')], 'one'],
    ] as const)(path + ': reject %s before sending', async (_, configOptions, value) => {
        const f = fixture(seat);
        f.routes['session/new'] = id => [{ id, result: { sessionId: 's', configOptions } }];
        await f.start();
        expect(f.status()).toBe('failed');
        expect(f.run.beforePrompt).not.toHaveBeenCalled();
        expect(f.requests('session/prompt')).toEqual([]);
        expect(f.error()?.args.value).toBe(value);
    });

    test.each([
        ['empty acknowledgement', (id: number) => [{ id, result: {} }]],
        ['wrong readback', (id: number) => [{ id, result: { configOptions: [model(), depth()] } }]],
        [
            'model reset by effort',
            (id: number) => [{ id, result: { configOptions: [model('two'), depth('xhigh')] } }],
        ],
        [
            'later clear in same chunk',
            (id: number) => [{ id, result: { configOptions: [model(), depth('xhigh')] } }, menu()],
        ],
    ] as const)(path + ': %s is not confirmation', async (_, reply) => {
        const f = fixture(seat);
        f.routes['session/set_config_option'] = reply;
        await f.start();
        expect(f.requests('session/set_config_option')).toEqual([
            { sessionId: 's', configId: 'depth', value: 'xhigh' },
        ]);
        expect(f.requests('session/prompt')).toHaveLength(0);
        expect(f.status()).toBe('failed');
    });

    test(path + ': new and setter notifications, opaque dsh route and changed effort ID', async () => {
        const account = '["deepseek-account","same"]',
            api = '["deepseek-official","same"]';
        const row = (currentValue: string) => ({
            ...model(currentValue),
            options: [
                { group: 'deepseek-account', options: [{ value: account }] },
                { group: 'deepseek-official', options: [{ value: api }] },
            ],
        });
        const f = fixture(seat, { model: account, effort: 'max' }, 'dsh');
        f.routes['session/new'] = id => [menu(row(api), depth()), { id, result: { sessionId: 's' } }];
        f.routes['session/set_config_option'] = (id, p) => [
            menu(
                row(account),
                depth(p.configId === 'route' ? 'high' : 'max', ['high', 'max'], 'reasoning_effort'),
            ),
            { id, result: {} },
        ];
        await f.start();
        expect(f.requests('session/set_config_option')).toEqual([
            { sessionId: 's', configId: 'route', value: account },
            { sessionId: 's', configId: 'reasoning_effort', value: 'max' },
        ]);
        expect(f.run.beforePrompt).toHaveBeenCalledOnce();
        expect(f.status()).toBe('completed');
    });

    test(path + ': no explicit effort, model switch removes the effort menu', async () => {
        const f = fixture(seat, { model: 'two', effort: '' });
        f.routes['session/set_config_option'] = id => [{ id, result: { configOptions: [model('two')] } }];
        await f.start();
        expect(f.requests('session/set_config_option')).toHaveLength(1);
        expect(f.status()).toBe('completed');
    });

    test(path + ': pinned effort must survive a model switch', async () => {
        const f = fixture(seat, { model: 'two' });
        f.routes['session/set_config_option'] = id => [{ id, result: { configOptions: [model('two')] } }];
        await f.start();
        expect(f.error()).toMatchObject({ code: 'provider.acpEffort', args: { value: 'xhigh' } });
        expect(f.requests('session/prompt')).toHaveLength(0);
    });

    test.each([menu(), menu(model(), depth()), menu(model('two'), depth('xhigh'))])(
        path + ': stop on live drift %#',
        async change => {
            const f = fixture(seat);
            f.routes['session/prompt'] = id => [text, change, text, { id, result: stop }];
            await f.start();
            expect(f.requests('session/cancel')).toEqual([{ sessionId: 's' }]);
            expect(f.status()).toBe('failed');
            expect(f.events.some(e => e.kind === 'message.done' && e.data.role === 'assistant')).toBe(false);
        },
    );

    test(path + ': ignore another session and updates after the result', async () => {
        const f = fixture(seat);
        f.routes['session/prompt'] = id => [
            update({ sessionUpdate: 'config_option_update', configOptions: [] }, 'other'),
            text,
            { id, result: stop },
            menu(),
        ];
        await f.start();
        expect(f.status()).toBe('completed');
        expect(f.requests('session/cancel')).toEqual([]);
    });

    test(path + ': use the new model default instead of setting the previous level', async () => {
        const f = fixture(seat, { model: 'two', effort: '' });
        f.routes['session/set_config_option'] = id => [
            { id, result: { configOptions: [model('two'), depth('low', ['low', 'high'])] } },
        ];
        await f.start();
        expect(f.requests('session/set_config_option')).toEqual([
            { sessionId: 's', configId: 'route', value: 'two' },
        ]);
        expect(f.status()).toBe('completed');
    });

    test(path + ': an update after session/new supersedes the initial menu', async () => {
        const f = fixture(seat);
        f.routes['session/new'] = id => [
            { id, result: { sessionId: 's', configOptions: [model(), depth('xhigh')] } },
            menu(model()),
        ];
        await f.start();
        expect(f.requests('session/prompt')).toEqual([]);
        expect(f.error()?.args.value).toBe('xhigh');
    });

    test(path + ': allow a default-only agent', async () => {
        const f = fixture(seat, { model: '', effort: '' });
        f.routes['session/new'] = id => [{ id, result: { sessionId: 's' } }];
        f.routes['session/prompt'] = id => [menu(), text, { id, result: stop }];
        await f.start();
        expect(f.requests('session/set_config_option')).toEqual([]);
        expect(f.status()).toBe('completed');
    });
}

test('a retry cannot receive late data from a drifted session awaiting cancellation', async () => {
    const f = fixture(false);
    let prompt: number | undefined;
    f.routes['session/prompt'] = id => {
        prompt = id;
        return [menu()];
    };
    const pending = f.start();
    await vi.waitFor(() => expect(f.status()).toBe('failed'));
    const retry = worker();
    retry.run.thread.remote = 's';
    await f.adapter.send(retry.run);
    f.send(text, { id: prompt, result: stop });
    await pending;
    expect(f.requests('session/prompt')).toHaveLength(1);
    expect(retry.events.find(e => e.kind === 'error')?.data.messageMsg.code).toBe(
        'provider.waitForOtherTurnsOnThisIsland',
    );
    expect(retry.events.some(e => e.kind === 'message.delta')).toBe(false);
});

test('Antigravity: intersect live levels with per-model combinations, never downgrade', async () => {
    const f = fixture(false, {}, 'antigravity');
    const options = {
        models: { availableModels: [{ modelId: 'one-high' }, { modelId: 'two-xhigh' }] },
        configOptions: [model(), depth('xhigh')],
    };
    f.routes['session/new'] = id => [{ id, result: { sessionId: 's', ...options } }];
    await f.start();
    expect(f.requests('session/prompt')).toHaveLength(0);
    expect(f.error()?.args.value).toBe('xhigh');
    const config = new AcpConfig(f.run.island);
    config.update(options);
    config.update({ configOptions: [model(), depth('high', ['high'])] });
    expect(config.catalog().models.map(m => m.efforts)).toEqual([['high'], []]);
    config.update({ configOptions: [] });
    expect(config.catalog().models).toEqual([]);
});

test('a mode acknowledgement must not silently reset the effort', async () => {
    const f = fixture(false, { mode: 'review' });
    const rows = (currentValue: string, effort: string) => [
        model(),
        depth(effort),
        { id: 'mode', currentValue, options: [{ value: 'default' }, { value: 'review' }] },
    ];
    f.routes['session/new'] = id => [
        { id, result: { sessionId: 's', configOptions: rows('default', 'xhigh') } },
    ];
    f.routes['session/set_config_option'] = id => [{ id, result: { configOptions: rows('review', 'high') } }];
    await f.start();
    expect(f.error()?.args.value).toBe('xhigh');
    expect(f.requests('session/prompt')).toEqual([]);
});

test('text seat denies permission, tool updates, images and MCP', async () => {
    for (const frame of [
        update({ sessionUpdate: 'tool_call_update', toolCallId: 't' }),
        {
            id: 'ask',
            method: 'session/request_permission',
            params: { sessionId: 's', options: [{ kind: 'reject_once', optionId: 'no' }] },
        },
    ]) {
        const f = fixture(true);
        f.routes['session/prompt'] = id => [text, frame, { id, result: stop }];
        await f.start();
        expect(f.error()?.code).toBe('tea.tool');
        expect(f.requests('session/new')[0].mcpServers).toEqual([]);
        expect(f.requests('session/cancel')).toHaveLength(1);
        if ('id' in frame) expect(f.calls.find(c => c.id === 'ask').result.outcome.optionId).toBe('no');
    }
    const f = fixture(true);
    f.run.images = [{} as never];
    await expect(f.start()).rejects.toThrow();
    delete f.run.images;
    f.run.getMcp = () => undefined;
    await expect(f.start()).rejects.toThrow();
    expect(f.calls).toEqual([]);
});

test('old casual chat without effort accepts an absent menu, but not a different model', async () => {
    const f = fixture(false);
    f.routes['session/new'] = id => [{ id, result: { sessionId: 's', configOptions: [model()] } }];
    const chat = (model: string) =>
        runAcpChat(f.run.island, { system: 'chat', model }, process.cwd(), 'test', { timeoutMs: 1000 });
    expect(await chat('one')).toMatchObject({ text: 'reply' });
    const g = fixture(false);
    expect(await chat('absent')).toMatchObject({ modelUnavailable: true });
    expect(g.requests('session/prompt')).toHaveLength(0);
});

const rows = [
    { content: 'Read', status: 'completed' },
    { content: 'Check', status: 'in_progress' },
];
test.each(['antigravity', 'dsh', 'custom-acp'])(
    '%s: live snapshots, per-plan changes, clear and stop',
    async preset => {
        const f = fixture(false, { model: '', effort: '' }, preset);
        let prompt: number | undefined;
        f.routes['session/prompt'] = id => {
            prompt = id;
            return [];
        };
        const pending = f.start();
        await vi.waitFor(() => expect(prompt).toBeDefined());
        const plan = (planId: string, entries: unknown[]) =>
            update({ sessionUpdate: 'plan_update', plan: { type: 'items', planId, entries } });
        f.send(text, update({ sessionUpdate: 'usage_update', used: 20 }));
        expect(f.strip()).toBe('');
        f.send(update({ sessionUpdate: 'plan', entries: rows }));
        expect(f.strip()).toContain('1/2');
        expect(f.strip()).toContain('Check');
        f.send(update({ sessionUpdate: 'plan', entries: [] }));
        expect(f.strip()).toBe('');
        f.send(plan('a', rows), plan('b', rows.slice(0, 1)), plan('a', rows.slice(1)));
        expect(f.progress()).toMatchObject({ done: 1, total: 2, current: 'Check' });
        f.send(update({ sessionUpdate: 'plan_removed', planId: 'b' }), plan('a', []));
        expect(f.strip()).toBe('');
        f.send(plan('a', rows));
        const before = f.progress();
        await f.adapter.stop(f.run);
        f.send(plan('a', rows.slice(0, 1)), { id: prompt, result: { stopReason: 'cancelled' } });
        await pending;
        expect(f.status()).toBe('interrupted');
        expect(f.strip()).toBe('');
        expect(f.events.filter(e => e.data.todos).at(-1)?.data.todos).toEqual(before?.todos);
    },
);

test.each(['codex', 'claude'])(
    '%s: replace and clear only from reported checklists, stop is not completion',
    provider => {
        const w = worker();
        let next = 0;
        const list = (todos: typeof rows) =>
            provider === 'codex'
                ? w.n.codex({
                      method: 'turn/plan/updated',
                      params: { turnId: 't', plan: todos.map(t => ({ step: t.content, status: t.status })) },
                  })
                : w.n.claude({
                      type: 'assistant',
                      message: {
                          content: [
                              { type: 'tool_use', id: String(++next), name: 'TodoWrite', input: { todos } },
                          ],
                      },
                  });
        w.n.emit('message.delta', { text: '- [x] not a checklist' });
        expect(w.strip()).toBe('');
        list(rows);
        expect(w.strip()).toContain('1/2');
        list(rows.slice(1));
        expect(w.strip()).toContain('0/1');
        list([]);
        expect(w.strip()).toBe('');
        list(rows);
        w.n.end('interrupted');
        list(rows.slice(0, 1));
        expect(w.strip()).toBe('');
        expect(w.events.filter(e => e.data.todos).at(-1)?.data.todos[1].status).toBe('running');
    },
);

test('Claude incremental tasks: wait for confirmed ID and update, delete clears the strip', () => {
    const w = worker();
    const call = (id: string, name: string, input: object) =>
        w.n.claude({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const result = (tool_use_id: string, tool_use_result: object) =>
        w.n.claude({
            type: 'user',
            tool_use_result,
            message: { content: [{ type: 'tool_result', tool_use_id, content: 'ok' }] },
        });
    call('a', 'TaskCreate', { subject: 'Check' });
    expect(w.strip()).toBe('');
    result('a', { task: { id: '42' } });
    call('b', 'TaskUpdate', { taskId: '42', status: 'completed' });
    expect(w.strip()).toContain('0/1');
    result('b', { taskId: '42', success: true, updatedFields: ['status'] });
    expect(w.strip()).toContain('1/1');
    call('c', 'TaskUpdate', { taskId: '42', status: 'deleted' });
    result('c', { taskId: '42', success: true, updatedFields: ['status'] });
    expect(w.strip()).toBe('');
});

for (const seat of [false, true]) {
    test.each(['dsh', 'grok', 'opencode', 'qoder'])(
        'R6: %s ' + (seat ? 'council' : 'interactive') + ' notification before a stale setter response',
        async preset => {
            const f = fixture(seat, { model: 'one', effort: 'medium' }, preset);
            const id = preset === 'opencode' ? 'variant' : 'reasoning-effort';
            const selector = (currentValue: string) => ({
                id,
                category: 'other',
                currentValue,
                options: [{ group: 'g', options: [{ value: 'low' }, { value: 'medium' }] }],
            });
            f.routes['session/new'] = n => [
                { id: n, result: { sessionId: 's', configOptions: [model(), selector('low')] } },
            ];
            f.routes['session/set_config_option'] = n => [
                menu(model(), selector('medium')),
                { id: n, result: { configOptions: [model(), selector('low')] } },
            ];
            await f.start();
            expect(f.requests('session/set_config_option')).toEqual([
                { sessionId: 's', configId: id, value: 'medium' },
            ]);
            expect(f.requests('session/prompt')).toHaveLength(1);
            expect(f.events.find(e => e.kind === 'model')?.data).toMatchObject({
                name: 'one',
                effort: 'medium',
            });
        },
    );
}
test.each(['dsh', 'grok', 'opencode', 'qoder'])(
    'R6: %s tea selects only a live low level; missing menu is not a refusal',
    async preset => {
        for (const offered of [true, false]) {
            const f = fixture(false, {}, preset);
            const entries = (v: string) => [
                model(),
                ...(offered ? [depth(v, ['high', 'low'], 'fresh')] : []),
            ];
            f.routes['session/new'] = id => [
                { id, result: { sessionId: 's', configOptions: entries('high') } },
            ];
            f.routes['session/set_config_option'] = id => [{ id, result: { configOptions: entries('low') } }];
            const result = await runAcpChat(
                f.run.island,
                { system: 'chat', model: 'one' },
                process.cwd(),
                'test',
                { tea: true, timeoutMs: 2000 },
            );
            expect(f.requests('session/set_config_option')).toEqual(
                offered ? [{ sessionId: 's', configId: 'fresh', value: 'low' }] : [],
            );
            expect(result.selection).toEqual(offered ? { name: 'one', effort: 'low' } : { name: 'one' });
            expect(result.text).toBe('reply');
        }
    },
);

test.each([false, true])('R6: setup reply cannot roll back an earlier notification (seat %s)', async seat => {
    const f = fixture(seat, { model: 'one', effort: 'xhigh' }, 'grok');
    f.routes['session/new'] = id => [
        menu(model(), depth('xhigh')),
        { id, result: { sessionId: 's', configOptions: [model()] } },
    ];
    await f.start();
    expect(f.requests('session/set_config_option')).toEqual([]);
    expect(f.requests('session/prompt')).toHaveLength(1);
    expect(f.status()).toBe('completed');
});
