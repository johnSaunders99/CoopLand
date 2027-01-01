import path from 'node:path';
import { act, createElement, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Store, defaults, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { claudeModels } from '../../src/main/model-probe';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Normalizer } from '../../src/main/providers/normalize';
import { ModelFields } from '../../src/renderer/model-fields';
import { tr } from '../../src/shared/i18n';
import type { Island, Options, Snapshot, Update } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';
import { click, Host, mount, roots, stubHost } from '../fixtures/renderer-host';

let app: ReactElement, service: Service, receive: (u: Update) => void;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const peer = vi.hoisted(() => ({
    rpc: vi.fn(),
    args: [] as string[],
    write: vi.fn(),
    notify: (_event: object) => {},
}));
vi.mock('../../src/main/providers/wire', async original => ({
    ...(await original<typeof import('../../src/main/providers/wire')>()),
    Wire: class {
        constructor(
            _i: Island,
            _args: string[],
            _cwd: string,
            id: string,
            _raw: unknown,
            _route: unknown,
            on: (m: object) => void,
        ) {
            if (id !== 'models') peer.notify = on;
            peer.args = _args;
        }
        ask = async () => ({
            response: { models: [{ value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-6' }] },
        });
        write = peer.write;
        rpc = peer.rpc;
        checkAlive() {
            return true;
        }
        close() {}
        async exited() {}
    },
}));
const api = {
    life: { read: async () => ({ affinity: {}, placements: {}, purchases: [], announcements: [] }) },
    tea: { read: async () => null, on: () => () => {} },
    snapshot: async () => structuredClone(service.snapshot()),
    watch: (f: typeof receive) => {
        receive = f;
        return () => {};
    },
    viewing: vi.fn(async () => {}),
    files: async () => [],
    checkpoints: async () => ({}),
    storage: async () => ({}),
    group: { watch() {}, read: async () => ({ groups: [] }) },
    detect: async () => ({}),
    islandExecutable: async () => '',
    refreshModels: vi.fn(async () => {}),
    refreshThreadModels: vi.fn(async (id: string, model: string) => service.refreshThreadModels(id, model)),
    send: vi.fn(async (id: string, text: string, o: Options) => service.interactive(id, text, o)),
};
beforeAll(async () => {
    stubHost(api);
    await import('../../src/renderer/main');
});
afterEach(async () => {
    await act(() => roots.splice(0).forEach(r => r.unmount()));
    service?.close();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

const providers = [
    {
        preset: 'dsh',
        id: 'reasoning_effort',
        category: 'thought_level',
        model: '["deepseek-account","deepseek-flash"]',
        levels: ['off', 'low', 'high', 'max'],
        choose: 'max',
    },
    {
        preset: 'qoder',
        id: 'depth',
        category: 'thought_level',
        model: 'qwen4-max',
        levels: ['xhigh', 'high', 'low', 'none'],
        choose: 'none',
    },
    {
        preset: 'opencode',
        id: 'variant',
        category: 'other',
        model: 'ds/free',
        levels: ['low', 'high', 'max', 'default'],
        choose: 'default',
    },
    { preset: 'grok', id: 'reasoningEffort', category: undefined, model: 'grok-4.7', levels: [], choose: '' },
];
async function connected(p: (typeof providers)[number], live = false) {
    const root = tempDir(path.resolve('.cache/test/r61-cap-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    const i: Island = {
        ...db.settings.islands[0],
        provider: 'acp',
        preset: p.preset,
        id: uuid(),
        model: '',
        effort: '',
        args: [],
        exe: path.join(root, 'fixture.exe'),
    };
    db.settings.checkpoints.enabled = false;
    db.settings.islands.push(i);
    db.settings.onboarded = true;
    db.settings.mode = 'agent';
    db.configure(db.settings);
    service = new Service(db, () => {});
    const opts = { model: p.model, effort: '', permission: 'ask' as const };
    const menu = (show: boolean, currentValue = 'low', model = p.model, levels = p.levels) => ({
        configOptions: [
            {
                id: 'route',
                category: 'model',
                currentValue: model,
                options: [{ group: 'deepseek-account', options: [{ value: p.model }, { value: 'other' }] }],
            },
            ...(show
                ? [
                      {
                          id: p.id,
                          category: p.category,
                          currentValue,
                          options: levels.map(value => ({ value })),
                      },
                  ]
                : []),
        ],
    });
    let probe = async () => menu(!!p.levels.length);
    let refuse = false;
    peer.rpc.mockImplementation(async (local, method, params) => {
        if (method === 'initialize')
            return {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { close: {}, resume: {} } },
            };
        if (method === 'session/new' || method === 'session/resume') {
            if (local === 'models') return { sessionId: 'scratch', ...(await probe()) };
            return { sessionId: local, ...menu(live) };
        }
        if (method === 'session/set_config_option')
            return menu(true, params.configId === 'route' || refuse ? 'low' : params.value);
        if (method === 'session/prompt') return { stopReason: 'end_turn' };
        if (method === 'session/close') return {};
        throw Error(method);
    });
    const start = async () => {
        const id = service.create(service.project(root), i.id, opts);
        service.send(id, 'seed', opts);
        await idle(id);
        expect(service.db.logs[id].find(e => e.kind === 'turn.ended')?.data.status).toBe('completed');
        expect(service.snapshot().acpSessions?.[id]?.models[0].model).toBe(p.model);
        return id;
    };
    const id = await start();
    peer.rpc.mockClear();
    const update = (sessionId: string, config: object) =>
        peer.notify({
            method: 'session/update',
            params: { sessionId, update: { sessionUpdate: 'config_option_update', ...config } },
        });
    return {
        id,
        i,
        opts,
        start,
        menu,
        update,
        root,
        read: (f: typeof probe) => {
            probe = f;
        },
        refuse: () => {
            refuse = true;
        },
    };
}
const idle = async (id: string) => vi.waitFor(() => expect(service.active.has(id)).toBe(false));
const go = async (id: string) => act(async () => receive({ navigate: { type: 'thread', id } }));
const sync = async () => act(async () => receive({ index: structuredClone(service.snapshot()) }));
const change = async (n: Host | undefined, value: string) => {
    const field = n as unknown as HTMLSelectElement;
    field.value = value;
    await act(async () => Simulate.change(field));
};
const values = (page: Host) =>
    page
        .id('effort-picker')!
        .options.map(n => n.attrs.value)
        .filter(Boolean);
const menuFor = (id: string) => service.snapshot().acpSessions![id].models[0];
const prompts = () => peer.rpc.mock.calls.filter(c => c[1] === 'session/prompt');

test.each(providers)(
    '$preset: mounted old chat refresh is isolated; only Send may use the live selector',
    async p => {
        const { id } = await connected(p, p.preset === 'opencode');
        const page = await mount(app);
        await go(id);
        await click(page.id('access-toggle'));
        expect(values(page)).toEqual(p.preset === 'opencode' ? p.levels : []);
        await click(page.id('model-refresh'));
        await act(async () => {
            await api.refreshThreadModels.mock.results.at(-1)?.value;
        });
        await sync();
        expect(api.refreshThreadModels).toHaveBeenCalledWith(id, p.model);
        expect(api.send).not.toHaveBeenCalled();
        expect(peer.rpc.mock.calls.map(c => [c[0], c[1]])).toEqual([
            ['models', 'initialize'],
            ['models', 'session/new'],
            ['models', 'session/close'],
        ]);
        expect(peer.rpc.mock.calls[1][2].mcpServers).toEqual([]);
        expect(values(page)).toEqual(p.levels);
        if (p.choose) {
            expect(page.id('effort-picker')?.attrs.title).toBe(tr('r61Cap.catalog'));
            expect(page.textContent).not.toContain(tr('r61Cap.catalog'));
            await change(page.id('effort-picker'), p.choose);
        } else {
            expect(page.textContent).toContain(tr('r6Cap.missing'));
            expect(page.textContent).not.toContain(tr('r6Cap.empty'));
        }
        await change(
            page.find(n => n.tagName === 'TEXTAREA'),
            'deliberate',
        );
        await click(page.button('chat.send'));
        await idle(id);
        expect(api.send).toHaveBeenCalledWith(
            id,
            'deliberate',
            expect.objectContaining({ model: p.model, effort: p.choose }),
        );
        const setters = peer.rpc.mock.calls.filter(c => c[1] === 'session/set_config_option').map(c => c[2]);
        if (p.choose) {
            expect(setters.at(-1)).toEqual({ sessionId: id, configId: p.id, value: p.choose });
            expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
                source: 'acp-selection',
                effort: p.choose,
            });
        } else expect(setters).toEqual([]);
        expect(prompts()).toHaveLength(1);
    },
);
const claude = defaults().islands[1];
function fields(model: string, version?: string) {
    const models = claudeModels([
        { value: 'default', displayName: 'Default', resolvedModel: version },
        { value: 'opus', displayName: 'Opus', resolvedModel: version },
        { value: 'claude-opus-4-5', displayName: 'Opus' },
        { value: 'claude-opus-4-6', displayName: 'Opus' },
    ]);
    const s = { settings: defaults(), models: { [claude.id]: models } } as unknown as Snapshot;
    return createElement(ModelFields, { s, island: claude, model, effort: '', onChange: vi.fn() });
}
test('Claude: version belongs to an exact alias; saved fixed IDs do not move', async () => {
    const page = await mount(fields('opus', 'claude-opus-5-5'));
    const label = (id: string) =>
        page.id('model-picker')!.options.find(x => x.attrs.value === id)?.textContent;
    expect(label('opus')).toContain('5.5');
    expect(label('')).toContain(tr('r61Cap.cli'));
    expect(label('opus')).toContain(tr('r61Cap.alias'));
    expect(label('claude-opus-4-5')).toContain('4.5');
    expect(label('claude-opus-4-6')).toContain('4.6');
    await act(() => roots[0].render(fields('claude-opus-4-5', 'claude-opus-5-6')));
    expect(label('opus')).toContain('5.6');
    expect(label('claude-opus-4-5')).toContain('4.5');
    expect(label('claude-opus-4-5')).toContain(tr('r61Cap.fixed'));
    await act(() => roots[0].render(fields('opus')));
    expect(label('opus')).not.toMatch(/\d/);
    expect(label('opus')).toContain(tr('r61Cap.alias'));
    expect(label('')).toContain(tr('r61Cap.cli'));
});

test('same island, two conversations: switch while waiting, then switch model without exposing foreign values', async () => {
    const p = providers[1];
    const { id, start, menu, read, update } = await connected(p);
    const second = await start();
    update(second, menu(true, 'low', p.model, ['low']));
    let release!: () => void;
    read(async () => {
        await new Promise<void>(resolve => {
            release = resolve;
        });
        return menu(true);
    });
    const page = await mount(app);
    await go(id);
    await click(page.id('access-toggle'));
    await click(page.id('model-refresh'));
    await go(second);
    if (!page.id('model-picker')) await click(page.id('access-toggle'));
    expect(values(page)).toEqual(['low']);
    await act(async () => {
        release();
        await api.refreshThreadModels.mock.results[0].value;
    });
    await sync();
    expect(values(page)).toEqual(['low']);
    expect(menuFor(second).acpCatalog).toBeUndefined();
    await go(id);
    if (!page.id('model-picker')) await click(page.id('access-toggle'));
    expect(values(page)).toEqual(p.levels);
    await change(page.id('effort-picker'), 'xhigh');
    await change(page.id('model-picker'), 'other');
    expect(values(page)).toEqual([]);
    expect(page.textContent).not.toContain(tr('r61Cap.catalog'));
    expect(api.send).not.toHaveBeenCalled();
});

test('new live update beats an in-flight directory read even on A → B → A', async () => {
    const p = providers[0];
    const { id, update, menu, read } = await connected(p);
    let release!: () => void;
    read(async () => {
        await new Promise<void>(resolve => {
            release = resolve;
        });
        return menu(true);
    });
    const pending = service.refreshThreadModels(id, p.model);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    update(id, menu(false, 'low', 'other'));
    update(id, menu(true, 'low', p.model, ['low']));
    release();
    expect(await pending).toBe(false);
    expect(menuFor(id)).toMatchObject({ efforts: ['low'] });
    expect(menuFor(id).acpCatalog).toBeUndefined();
    expect(prompts()).toEqual([]);
});

test('a refreshed directory cannot supply a live control ID, mode, or success on refusal', async () => {
    const p = providers[1];
    const { id, opts, refuse, read, menu } = await connected(p);
    read(async () => {
        const row = menu(true);
        row.configOptions[1].id = 'scratch-depth';
        return row;
    });
    await service.refreshThreadModels(id, p.model);
    refuse();
    service.send(id, 'withheld', { ...opts, effort: 'xhigh' });
    await idle(id);
    expect(peer.rpc.mock.calls.filter(c => c[0] === id).map(c => [c[2].configId, c[2].value])).toEqual([
        ['route', p.model],
        ['depth', 'xhigh'],
    ]);
    expect(prompts()).toEqual([]);
    expect(service.db.logs[id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('failed');
    expect(menuFor(id).acpCatalog).toBeUndefined();
});

test('reopen does not promote another conversation’s menu or the volatile query; manual catalog and resume are separate', async () => {
    const p = providers[1];
    const { id, root, i, start, update, menu, opts } = await connected(p, true);
    await service.refreshThreadModels(id, p.model);
    const second = await start();
    update(second, menu(true, 'high', p.model, ['high']));
    service.close();
    service = new Service(new Store(root), () => {});
    expect(service.snapshot().acpSessions).toEqual({});
    const page = await mount(app);
    await go(id);
    await click(page.id('access-toggle'));
    expect(values(page)).toEqual([]);
    expect(() => service.send(id, 'blocked', { ...opts, effort: 'high' })).toThrow();
    peer.rpc.mockClear();
    await service.refreshModels(i.id, true);
    await sync();
    expect(values(page)).toEqual(p.levels);
    expect(prompts()).toEqual([]);
    service.send(id, 'resume', { ...opts, effort: 'xhigh' });
    await idle(id);
    expect(peer.rpc.mock.calls.filter(c => c[0] === id).map(c => c[1])).toEqual([
        'initialize',
        'session/resume',
        'session/set_config_option',
        'session/prompt',
    ]);
    expect(menuFor(id).acpCatalog).toBeUndefined();
});
test('OpenCode thought_level and its literal default value survive session/options and live readback', async () => {
    const p = { ...providers[2], id: 'thought_level', category: 'thought_level' };
    const { id, opts, menu } = await connected(p);
    peer.rpc
        .mockResolvedValueOnce({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { options: {} } },
        })
        .mockResolvedValueOnce(menu(true));
    expect(await service.refreshThreadModels(id, p.model)).toBe(true);
    expect(menuFor(id).efforts).toEqual(['low', 'high', 'max', 'default']);
    expect(peer.rpc.mock.calls.map(c => c[1])).toEqual(['initialize', 'session/options']);
    service.send(id, 'send', { ...opts, effort: 'default' });
    await idle(id);
    expect(peer.rpc.mock.calls.at(-2)?.[2]).toEqual({
        sessionId: id,
        configId: 'thought_level',
        value: 'default',
    });
    expect(prompts()).toHaveLength(1);
    expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data.effort).toBe('default');
});

test('an explicit empty selector is different from malformed data or a failed read; no blind live retry', async () => {
    const p = providers[3];
    const { id, read, menu } = await connected(p);
    read(async () => menu(true));
    await service.refreshThreadModels(id, p.model);
    expect(menuFor(id).capabilities?.effort?.state).toBe('unsupported');
    read(async () => menu(true, 'constructor', p.model, ['constructor']));
    await service.refreshThreadModels(id, p.model);
    expect(menuFor(id).capabilities?.effort).toMatchObject({ state: 'unknown', reason: 'unrecognized' });
    read(async () => {
        throw Error('unavailable');
    });
    await expect(service.refreshThreadModels(id, p.model)).rejects.toThrow();
    expect(menuFor(id).acpCatalog).toBeUndefined();
    expect(menuFor(id).efforts).toEqual([]);
    expect(peer.rpc.mock.calls.some(c => c[0] === id)).toBe(false);
});
test('no blind query of unknown models, a busy thread, or a legacy-only session', async () => {
    const { id, opts, update } = await connected(providers[0]);
    await expect(service.refreshThreadModels(id, 'not-listed')).resolves.toBe(false);
    await expect(service.refreshThreadModels(id, 1 as unknown as string)).rejects.toThrow();
    service.preparing.set(id, new AbortController());
    expect(await service.refreshThreadModels(id, opts.model)).toBe(false);
    service.preparing.delete(id);
    update(id, {
        configOptions: [],
        models: { currentModelId: opts.model, availableModels: [{ modelId: opts.model }] },
    });
    const page = await mount(app);
    await go(id);
    await click(page.id('access-toggle'));
    await click(page.id('model-refresh'));
    expect(page.textContent).toContain(tr('r61Cap.noRoute'));
    expect(peer.rpc).not.toHaveBeenCalled();
});
test.each(['', 'opus', 'claude-opus-4-5'])(
    'Claude selection "%s" reaches the native argument list unchanged',
    async model => {
        const n = new Normalizer(() => {}, claude.id);
        n.start('test');
        const run = {
            n,
            island: claude,
            thread: { id: 'local' },
            options: { model, effort: '', permission: 'ask' },
            localTurn: 'turn',
            cwd: process.cwd(),
            text: 'fixture',
            approvals: new Map(),
        } as unknown as Run;
        const adapter = new Claude({ raw() {}, save() {}, models() {} });
        await adapter.send(run);
        const args = peer.args;
        if (model) expect(args[args.indexOf('--model') + 1]).toBe(model);
        else expect(args).not.toContain('--model');
        expect(args).not.toContain('--effort');
        expect(peer.write).toHaveBeenCalledOnce();
    },
);

test('same-level directory selection needs a fresh response: empty ACK never proves a readback', async () => {
    const p = providers[2];
    const { id, opts } = await connected(p, true);
    expect(await service.refreshThreadModels(id, p.model)).toBe(true);
    peer.rpc.mockClear().mockResolvedValueOnce({});
    service.send(id, 'withheld', { ...opts, effort: 'low' });
    await idle(id);
    expect(peer.rpc.mock.calls.map(c => c[1])).toEqual(['session/set_config_option']);
    expect(service.db.logs[id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('failed');
});

test('a mode change during revalidation cannot silently grant access or submit a message', async () => {
    const p = providers[1];
    const { id, opts, menu } = await connected(p);
    await service.refreshThreadModels(id, p.model);
    const unsafe = {
        configOptions: [
            ...menu(true, 'xhigh').configOptions,
            { id: 'mode', currentValue: 'accept-edits', options: [{ value: 'accept-edits' }] },
        ],
    };
    peer.rpc.mockClear().mockResolvedValueOnce(unsafe);
    service.send(id, 'withheld', { ...opts, effort: 'xhigh' });
    await idle(id);
    expect(peer.rpc.mock.calls.map(c => c[1])).toEqual(['session/set_config_option']);
    expect(prompts()).toEqual([]);
    expect(service.db.logs[id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('failed');
});

test('an island refresh, a different session ID and a different route cannot vouch for this chat', async () => {
    const p = providers[2];
    const { id, i, opts, update, menu } = await connected(p);
    await service.refreshModels(i.id, true);
    expect(service.models[i.id][0].efforts).toEqual(p.levels);
    update('unbound', menu(true));
    expect(menuFor(id).efforts).toEqual([]);
    peer.rpc
        .mockResolvedValueOnce({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { options: {} } },
        })
        .mockResolvedValueOnce(menu(true, 'low', 'other'));
    expect(await service.refreshThreadModels(id, p.model)).toBe(false);
    expect(menuFor(id).efforts).toEqual([]);
    expect(() => service.send(id, 'blocked', { ...opts, effort: 'high' })).toThrow();
    expect(await service.refreshThreadModels(id, p.model)).toBe(true);
    expect(menuFor(id).efforts).toEqual(p.levels);
    expect(() => service.send(id, 'automatic', { ...opts, effort: 'high' }, 'resume')).toThrow();
    expect(prompts()).toEqual([]);
});

test.each([true, false])(
    'cold exact saved choice is retained but must pass resume (offered: %s)',
    async offered => {
        const p = providers[1];
        const { id, opts, root, menu } = await connected(p, true);
        service.send(id, 'original', { ...opts, effort: 'xhigh' });
        await idle(id);
        service.close();
        service = new Service(new Store(root), () => {});
        const saved = service.thread(id).options;
        expect(saved.effort).toBe('xhigh');
        peer.rpc.mockClear();
        expect(() => service.send(id, 'different', { ...saved, effort: 'high' }, 'composer')).toThrow();
        peer.rpc
            .mockResolvedValueOnce({
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {} } },
            })
            .mockResolvedValueOnce({ sessionId: id, ...menu(offered) });
        service.send(id, 'unchanged', saved, 'composer');
        await idle(id);
        expect(prompts()).toHaveLength(offered ? 1 : 0);
        expect(peer.rpc.mock.calls[1][1]).toBe('session/resume');
        if (offered)
            expect(peer.rpc.mock.calls[2][2]).toEqual({ sessionId: id, configId: p.id, value: 'xhigh' });
    },
);

test('newly selected route only: no unrelated probe, then the live model and effort in order', async () => {
    const p = providers[2];
    const { id, opts, menu } = await connected(p);
    const catalog = (model: string, level: string) => ({
        configOptions: [
            {
                id: 'catalog-model',
                category: 'model',
                currentValue: model,
                options: [p.model, 'unrelated', 'other'].map(value => ({ value })),
            },
            {
                id: 'catalog-depth',
                category: 'thought_level',
                currentValue: level,
                options: [{ value: level }],
            },
        ],
    });
    peer.rpc
        .mockResolvedValueOnce({ protocolVersion: 1 })
        .mockResolvedValueOnce({ sessionId: 'scratch', ...catalog(p.model, 'low') })
        .mockResolvedValueOnce(catalog('other', 'high'))
        .mockResolvedValueOnce(catalog(p.model, 'low'));
    const page = await mount(app);
    await go(id);
    await click(page.id('access-toggle'));
    await change(page.id('model-picker'), 'other');
    await click(page.id('model-refresh'));
    await act(async () => {
        await api.refreshThreadModels.mock.results.at(-1)?.value;
    });
    await sync();
    expect(values(page)).toEqual(['high']);
    expect(menuFor(id).efforts).toEqual([]);
    expect(peer.rpc.mock.calls.slice(2).map(c => c[2])).toEqual(
        ['other', p.model].map(value => ({ sessionId: 'scratch', configId: 'catalog-model', value })),
    );
    expect(prompts()).toEqual([]);
    peer.rpc
        .mockClear()
        .mockResolvedValueOnce(menu(true, 'low', 'other'))
        .mockResolvedValueOnce(menu(true, 'high', 'other'));
    service.send(id, 'switch', { ...opts, model: 'other', effort: 'high' }, 'composer');
    await idle(id);
    expect(peer.rpc.mock.calls.slice(0, 2).map(c => c[2])).toEqual([
        { sessionId: id, configId: 'route', value: 'other' },
        { sessionId: id, configId: 'variant', value: 'high' },
    ]);
    expect(prompts()).toHaveLength(1);
    expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
        name: 'other',
        effort: 'high',
    });
});
