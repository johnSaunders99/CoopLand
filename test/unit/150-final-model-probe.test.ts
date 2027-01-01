import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { claudeModels, probeAcp } from '../../src/main/model-probe';
import { probeOpenCodeRoutes } from '../../src/main/providers/opencode-effort';
import { openCodeAlternatives } from '../../src/shared/opencode-effort';
import { tempDir } from '../fixtures/temp-dir';

import { AcpConfig, optionRequest } from '../../src/main/providers/acp-config';
import {
    grokEffortOption,
    grokModelState,
    grokModels,
    grokSessionState,
} from '../../src/main/providers/grok-effort';
import { catalogLifetime, modelCapabilities, modelEfforts } from '../../src/shared/agents';
import type { Island, ModelList } from '../../src/shared/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/main/providers/wire', async original => ({
    ...(await original<typeof import('../../src/main/providers/wire')>()),
    Wire: class {
        rpc = rpc;
        checkAlive() {
            return true;
        }
        close() {}
        async exited() {}
    },
}));
beforeEach(() => {
    rpc.mockReset();
});

describe('Grok catalog', () => {
    const model = 'grok-4.7';
    const four = ['low', 'medium', 'high', 'xhigh'];
    const island: Island = {
        id: 'fixture',
        name: 'Grok',
        provider: 'acp',
        preset: 'grok',
        exe: '',
        args: ['agent', 'stdio'],
        home: '',
        model,
        effort: '',
        idleMinutes: 15,
        quietMinutes: {},
    };
    const directory = (_meta: object = {}, modelId = model) => ({
        currentModelId: modelId,
        availableModels: [{ modelId, name: 'Grok 4.7', _meta }],
    });
    const hello = (modelState: unknown) => ({ _meta: { grokShell: true, modelState } });
    const advertised = directory({
        supportsReasoningEffort: true,
        reasoningEfforts: [
            'low',
            { id: 'deep_v2', value: 'high', description: null, default: true },
            'xhigh',
        ],
        reasoningEffort: 'high',
    });

    test('Grok Build: Auto is not a selector, and the session-free extension can return an ID only', async () => {
        const auto = {
            protocolVersion: 1,
            _meta: {
                grokShell: false,
                agentVersion: '2.0.25',
                modelState: {
                    currentModelId: 'default',
                    availableModels: [{ modelId: 'default', name: 'Auto' }],
                },
            },
        };
        expect(await grokModelState(auto, rpc)).toBeUndefined();
        expect(rpc).not.toHaveBeenCalled();
        rpc.mockResolvedValueOnce(auto)
            .mockRejectedValueOnce({ code: -32601 })
            .mockResolvedValueOnce({ result: directory() });
        const root = tempDir(path.resolve('.cache/test/menu-auto-'));
        const result = await probeAcp(island, root, new AbortController().signal, model, [], true);
        expect(rpc.mock.calls.map(c => c[1])).toEqual([
            'initialize',
            'x.ai/models/list',
            '_x.ai/models/list',
        ]);
        expect(result.rows).toMatchObject([{ model, efforts: [] }]);
        expect(result.acp.version).toBe('2.0.25');
        rpc.mockClear().mockResolvedValueOnce(auto).mockResolvedValueOnce({ result: advertised });
        const direct = await probeAcp(island, root, new AbortController().signal, model);
        expect(direct.rows[0].efforts).toEqual(['low', 'deep_v2', 'xhigh']);
        expect(rpc.mock.calls.map(c => c[1])).toEqual(['initialize', 'x.ai/models/list']);
    });

    test('Grok ACP maps sampling values to exact selector ids, never model names or other providers', async () => {
        const rpc = vi.fn();
        const state = await grokModelState(hello(advertised), rpc);
        expect(rpc).not.toHaveBeenCalled();
        const [row] = grokModels([], state);
        expect(row).toMatchObject({
            default: true,
            model,
            defaultEffort: 'deep_v2',
            capabilities: { effort: { source: 'grok-models', state: 'available' } },
        });
        expect(modelEfforts(island, row)).toEqual(['low', 'deep_v2', 'xhigh']);
        expect(modelEfforts({ ...island, preset: 'qoder' }, row)).toEqual([]);
        expect(grokEffortOption(state, model, 'high')).toBeUndefined();
        expect(grokEffortOption(state, 'Grok 4.7', 'deep_v2')).toBeUndefined();
        expect(grokEffortOption(state, 'grok-4.6', 'deep_v2')).toBeUndefined();
        const option = grokEffortOption(state, model, 'deep_v2')!;
        expect(option.currentValue).toBe('');
        expect(optionRequest('fixture', option, 'deep_v2')).toEqual([
            'session/set_config_option',
            { sessionId: 'fixture', configId: 'reasoning_effort', value: 'deep_v2' },
        ]);
    });

    test('a permission mode is not a reasoning level; a private menu must match both the session and the model', () => {
        const config = new AcpConfig(island);
        config.update({
            models: directory(),
            sessionId: 'current',
            configOptions: [
                {
                    id: 'mode',
                    category: 'mode',
                    type: 'select',
                    options: [{ value: 'full' }, { value: 'high' }],
                    currentValue: 'full',
                },
            ],
            _meta: {
                'x.ai/sessionDetail': { sessionId: 'other', currentModelId: model },
                'x.ai/sessionConfig': {
                    options: [
                        { id: model, category: 'model', selected: true },
                        { id: 'xhigh', category: 'mode' },
                    ],
                },
            },
        });
        expect(config.catalog().models[0].efforts).toEqual([]);
        expect(config.grokRequest(model, 'xhigh')).toBeUndefined();
        expect(config.options.get('mode')?.currentValue).toBe('full');
        const privateMenu = (other: string) =>
            grokSessionState(undefined, {
                sessionId: 'current',
                models: directory(),
                _meta: {
                    'x.ai/sessionDetail': { sessionId: 'current', currentModelId: other },
                    'x.ai/sessionConfig': {
                        options: [
                            { id: model, category: 'model', selected: true },
                            ...['fast', 'priority', 'turbo', 'full', 'high'].map(id => ({
                                id,
                                category: 'mode',
                            })),
                        ],
                    },
                },
            });
        expect(grokModels([], privateMenu('other'))[0].efforts).toEqual([]);
        expect(grokModels([], privateMenu(model))[0].efforts).toEqual(['high']);
    });

    test('a delayed Grok private menu for A cannot overwrite a fresh selector for B', () => {
        const other = 'grok-other';
        const state = grokSessionState(undefined, {
            sessionId: 'current',
            configOptions: [
                {
                    id: 'model',
                    category: 'model',
                    currentValue: other,
                    options: [{ value: model }, { value: other }],
                },
            ],
            _meta: {
                'x.ai/sessionDetail': { sessionId: 'current', currentModelId: model },
                'x.ai/sessionConfig': {
                    options: [
                        { id: model, category: 'model', selected: true },
                        { id: 'high', category: 'mode' },
                    ],
                },
            },
        });
        expect(grokModels([], state).flatMap(row => row.efforts)).toEqual([]);
    });

    test('discoveries for another model cannot widen a known restricted menu or fabricate defaults', async () => {
        const restricted = directory({ supportsReasoningEffort: true, reasoningEfforts: ['low'] });
        const state = await grokModelState(
            hello({
                ...restricted,
                availableModels: [...restricted.availableModels, ...directory({}, 'empty').availableModels],
            }),
            async () => advertised,
        );
        expect(grokModels([], state)[0].efforts).toEqual(['low']);
        expect(grokEffortOption(state, model, 'xhigh')).toBeUndefined();
        expect(
            grokModels(
                [],
                directory({
                    supportsReasoningEffort: true,
                    reasoningEfforts: [{ id: 'deep_v2', name: 'custom' }],
                }),
            )[0].efforts,
        ).toEqual(['deep_v2']);
    });
    test('an explicit Grok selector works without an optional boolean; neither a flag nor a malformed list invents levels', async () => {
        const published = directory({ reasoningEfforts: ['custom_v3', { id: 'deep', value: 'high' }] });
        const read = vi.fn();
        const state = await grokModelState(hello(published), read);
        expect(read).not.toHaveBeenCalled();
        expect(grokModels([], state)[0].efforts).toEqual(['custom_v3', 'deep']);
        expect(grokEffortOption(state, model, 'deep')?.id).toBe('reasoning_effort');
        for (const _meta of [
            { reasoningEfforts: 'custom_v3' },
            { supportsReasoningEffort: 'false', reasoningEfforts: ['custom_v3'] },
            { supportsReasoningEffort: false, reasoningEfforts: ['custom_v3'] },
        ]) {
            expect(grokModels([], directory(_meta))[0].efforts).toEqual([]);
            expect(grokEffortOption(directory(_meta), model, 'custom_v3')).toBeUndefined();
        }
    });
    test('old extension spelling is tried only on method-not-found, never on timeout or denial', async () => {
        const legacy = vi
            .fn()
            .mockRejectedValueOnce({ code: -32601 })
            .mockResolvedValueOnce({ result: advertised });
        expect(grokModels([], await grokModelState(hello(null), legacy))[0].efforts).toContain('deep_v2');
        expect(legacy.mock.calls[1]).toEqual(['_x.ai/models/list', {}]);
        const denied = vi.fn().mockResolvedValue({ error: 'denied', result: advertised });
        expect(await grokModelState(hello(null), denied)).toBeUndefined();
        expect(denied).toHaveBeenCalledTimes(1);
        vi.useFakeTimers();
        try {
            const pending = vi.fn(() => new Promise<never>(() => {}));
            const result = grokModelState(hello(null), pending);
            await vi.advanceTimersByTimeAsync(2100);
            expect(await result).toBeUndefined();
            expect(pending).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    test('no probing on unrelated hello or explicit opt-out; never widen empty, unknown or rejected menus', async () => {
        const rpc = vi.fn();
        await grokModelState({ agentInfo: { name: 'grok' } }, rpc);
        const denied = directory({ supportsReasoningEffort: false, reasoningEfforts: four });
        await grokModelState(hello(denied), rpc);
        expect(rpc).not.toHaveBeenCalled();
        expect(grokModels([], denied)[0].capabilities?.effort?.state).toBe('unsupported');
        const supported = { supportsReasoningEffort: true };
        expect(grokModels([], directory(supported))[0].efforts).toEqual([]);
        for (const state of [
            denied,
            directory(),
            directory(supported, 'grok-4.7-preview'),
            directory({ ...supported, reasoningEfforts: [] }),
            directory({ ...supported, reasoningEfforts: ['constructor', '--invalid'] }),
        ]) {
            expect(grokModels([], state)[0].efforts).toEqual([]);
        }
        for (const status of ['failed', 'unsupported', 'stale'] as const) {
            const row: ModelList[number] = {
                model,
                default: true,
                efforts: [],
                capabilities: { effort: { source: 'acp-config', state: status } },
            };
            expect(grokModels([row], advertised)[0]).toBe(row);
        }
    });

    test.each([{}, { supportsReasoningEffort: true }])(
        'an empty menu blocks private mode and stale discovery, not a fresh live config: %o',
        async support => {
            const empty = directory({ ...support, reasoningEfforts: [] });
            const rpc = vi.fn().mockResolvedValue({ result: advertised });
            const state = await grokModelState(hello(empty), rpc);
            expect(rpc).not.toHaveBeenCalled();
            const live = new AcpConfig(island);
            live.grokState = advertised;
            live.update({
                models: empty,
                _meta: {
                    'x.ai/sessionConfig': {
                        options: [
                            { id: model, category: 'model', selected: true },
                            { id: 'xhigh', category: 'mode', selected: true },
                        ],
                    },
                },
            });
            for (const row of [grokModels([], state)[0], live.catalog().models[0]]) {
                expect(row.efforts).toEqual([]);
                expect(row.capabilities?.effort?.state).toBe('unsupported');
            }
            expect(live.grokRequest(model, 'xhigh', advertised)).toBeUndefined();
            expect(live.mismatch(model, 'xhigh')).toBeDefined();
            live.update({
                sessionUpdate: 'config_option_update',
                configOptions: [
                    {
                        id: 'reasoning_effort',
                        category: 'thought_level',
                        currentValue: 'medium',
                        options: [{ value: 'medium', name: 'Medium' }],
                    },
                ],
            });
            expect(live.catalog().models[0].efforts).toEqual(['medium']);
            expect(live.mismatch(model, 'medium')).toBeUndefined();
            expect(live.mismatch(model, 'xhigh')).toBeDefined();
        },
    );

    test('connected session inherits by model id; live denial and restricted selectors win', () => {
        const connected = grokSessionState(advertised, { models: directory() });
        expect(grokEffortOption(connected, model, 'deep_v2')?.id).toBe('reasoning_effort');
        const denied = grokSessionState(connected, { models: directory({ supportsReasoningEffort: false }) });
        expect(grokEffortOption(denied, model, 'deep_v2')).toBeUndefined();
        const _meta = {
            'x.ai/sessionDetail': { sessionId: 'fixture', currentModelId: model },
            'x.ai/sessionConfig': {
                options: [
                    { category: 'model', id: model, selected: true },
                    { category: 'mode', id: 'medium', selected: true },
                ],
            },
        };
        const local = grokSessionState(connected, { sessionId: 'fixture', _meta });
        expect(grokModels([], local)[0].efforts).toEqual(['medium']);
        expect(grokEffortOption(local, model, 'xhigh')).toBeUndefined();
        const other = grokSessionState(undefined, { sessionId: 'different', _meta });
        expect(grokEffortOption(other, model, 'medium')).toBeUndefined();
        const fresh = grokSessionState(connected, { models: directory({}, 'grok-4.6') });
        expect(grokEffortOption(fresh, model, 'deep_v2')).toBeUndefined();
    });
});
describe('Scoped ACP routes', () => {
    const mimo = 'opencode/mimo-v2.6-flash-free';
    const deep = 'opencode/deepseek-v4.1-flash-free';
    const island: Island = {
        id: 'oc',
        name: 'OpenCode',
        provider: 'acp',
        preset: 'opencode',
        args: [],
        model: mimo,
        exe: '',
        home: '',
        effort: '',
        quietMinutes: {},
        idleMinutes: 10,
    };
    const version = '2.6.7';
    const levels = ['low', 'high', 'max', 'default'];
    const hello = {
        protocolVersion: 1,
        agentInfo: { name: 'opencode', version },
        agentCapabilities: { sessionCapabilities: { close: {}, resume: {} } },
    };
    const choice = (id: string, currentValue: string, values: string[], category = id) => ({
        id,
        category,
        type: 'select',
        currentValue,
        options: values.map(value => ({ value, name: value })),
    });
    const menu = (model: string, effort = 'default', variants = model === deep ? levels : []) => ({
        configOptions: [
            choice('model', model, [mimo, deep, 'other/route']),
            ...(variants.length ? [choice('effort', effort, variants, 'thought_level')] : []),
            choice('mode', 'build', ['build', 'plan']),
        ],
    });
    const probe = (model: string) =>
        probeAcp(
            island,
            tempDir(path.resolve('.cache/test/open-code-')),
            new AbortController().signal,
            model,
        );

    test('only a complete 2.x selector proves no adjustable variants on the exact model', () => {
        const state = new AcpConfig(island);
        state.update(menu(mimo));
        const status = (v?: string) => state.catalog(v).models.map(row => row.capabilities?.effort?.state);
        expect(status(version)).toEqual(['unsupported', 'unknown', 'unknown']);
        expect(status('1.2.13')[0]).toBe('unknown');
        expect(status()[0]).toBe('unknown');
        const [model, mode] = menu(mimo).configOptions;
        state.update({
            configOptions: [{ ...model, options: [{ group: 'opencode', options: model.options }] }, mode],
        });
        expect(status(version)).toEqual(['unsupported', 'unknown', 'unknown']);
        state.update({ configOptions: menu(mimo).configOptions.slice(0, 1) });
        expect(status(version)[0]).toBe('unknown');
        state.update({ configOptions: [...menu(mimo).configOptions, { id: 'effort', type: 'toggle' }] });
        expect(status(version)[0]).toBe('unknown');
        state.update(menu(mimo, 'low', ['low', 'default']));
        expect(status(version)[0]).toBe('available');
        expect(state.selection()?.effort).toBe('low');
        state.update(menu(mimo));
        expect(state.catalog(version).models[0].efforts).toEqual([]);
        expect(state.selection()).not.toHaveProperty('effort');
        expect(status(version)[0]).toBe('unsupported');
        const other = new AcpConfig({ ...island, preset: 'qoder' });
        other.update(menu(mimo));
        expect(other.catalog(version).models[0].capabilities?.effort?.state).toBe('unknown');
    });

    test('same-route refresh rechecks only the disposable session; no user switch or prompt', async () => {
        rpc.mockResolvedValueOnce(hello)
            .mockResolvedValueOnce({ sessionId: 'scratch', ...menu(mimo) })
            .mockResolvedValueOnce(menu(mimo, 'default', ['custom', 'default']))
            .mockResolvedValueOnce({});
        const { rows } = await probe(mimo);
        expect(rows[0].efforts).toEqual(['custom', 'default']);
        expect(rows[1].efforts).toEqual([]);
        expect(rpc.mock.calls.map(c => c[1])).toEqual([
            'initialize',
            'session/new',
            'session/set_config_option',
            'session/close',
        ]);
        expect(rpc.mock.calls[1][2].mcpServers).toEqual([]);
        expect(rpc.mock.calls[2][2]).toEqual({ sessionId: 'scratch', configId: 'model', value: mimo });
    });

    test('one stale echo is retried, then the original route restored; alternatives use fresh rows only', async () => {
        rpc.mockResolvedValueOnce(hello)
            .mockResolvedValueOnce({ sessionId: 'scratch', ...menu(mimo) })
            .mockResolvedValueOnce(menu(mimo))
            .mockResolvedValueOnce(menu(deep))
            .mockResolvedValueOnce(menu(mimo))
            .mockResolvedValueOnce({});
        const { rows } = await probe(deep);
        expect(rpc.mock.calls.slice(2, -1).map(c => c[2].value)).toEqual([deep, deep, mimo]);
        expect(rows[0].capabilities?.effort?.state).toBe('unsupported');
        expect(rows[1].efforts).toEqual(levels);
        const row = rows[1];
        const stale = { ...row.capabilities!.effort!, at: 0 };
        const list = [
            ...rows,
            { ...row, model: 'a/stale', capabilities: { effort: stale } },
            { ...row, model: 'b/foreign', agentId: 'qoder' },
            { ...row, model: 'c/default', efforts: ['default'] },
        ];
        expect(openCodeAlternatives(island, list, mimo)).toEqual([row]);
        expect(openCodeAlternatives(island, list, deep)).toEqual([]);
        expect(openCodeAlternatives({ ...island, preset: 'grok' }, list, mimo)).toEqual([]);
        expect(rows[0].efforts).toEqual([]);
    });

    test.each(['empty', 'denied', 'stale', 'foreign'])('probe: %s cannot attest to variants', async fault => {
        const state = new AcpConfig(island);
        state.update(menu(mimo));
        const read = vi.fn(async () => {
            if (fault === 'denied') throw Error('denied');
            if (fault === 'stale') return menu(mimo);
            if (fault === 'foreign') return { sessionId: 'another', ...menu(deep) };
            return {};
        });
        await probeOpenCodeRoutes(state, 'scratch', mimo, new AbortController().signal, read, deep);
        expect(read).toHaveBeenCalledTimes(fault === 'stale' ? 2 : 1);
        expect(state.catalog(version).models[1]).toMatchObject({
            efforts: [],
            capabilities: { effort: { state: 'failed' } },
        });
    });

    test('a legacy model-only route never synthesizes a separate effort selector', async () => {
        const state = new AcpConfig(island);
        const models = { currentModelId: mimo, availableModels: [mimo, deep].map(modelId => ({ modelId })) };
        state.update({ models });
        const read = vi.fn(async () => ({}));
        const signal = new AbortController().signal;
        await probeOpenCodeRoutes(state, 'scratch', mimo, signal, read, deep);
        expect(read).not.toHaveBeenCalled();
        state.update({ models, configOptions: [choice('variant', 'low', ['low'])] });
        await probeOpenCodeRoutes(state, 'scratch', mimo, signal, read, deep);
        expect(read).toHaveBeenCalledWith('session/set_model', { sessionId: 'scratch', modelId: deep });
        expect(state.catalog('1.2.13').models[1].efforts).toEqual([]);
    });

    let service: Service;
    afterEach(() => {
        service?.close();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });
    function setup() {
        const root = tempDir(path.resolve('.cache/test/menu-race-'));
        vi.stubEnv('COOPLAND_DATA', root);
        const db = new Store(root);
        const target = {
            ...db.settings.islands[0],
            ...island,
            quietMinutes: db.settings.islands[0].quietMinutes,
            id: uuid(),
            args: ['acp'],
            exe: path.join(root, 'fixture.exe'),
        };
        db.settings.islands.push(target);
        db.settings.checkpoints.enabled = false;
        db.configure(db.settings);
        service = new Service(db, () => {});
        return target;
    }
    test('MiMo → Muse → MiMo: no fabricated levels, distinct wire default, no lost observation', async () => {
        const target = setup();
        const muse = 'opencode/muse-ember-1.1-free';
        const variants = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'default'];
        const route = (model: string) => ({
            configOptions: [
                choice('model', model, [mimo, muse]),
                ...(model === muse ? [choice('variant', 'default', variants, 'thought_level')] : []),
                choice('mode', 'build', ['build', 'plan']),
            ],
        });
        const probe = async (model: string) => {
            rpc.mockResolvedValueOnce(hello).mockResolvedValueOnce({ sessionId: 'scratch', ...route(mimo) });
            if (model === mimo) rpc.mockResolvedValueOnce(route(mimo));
            rpc.mockResolvedValueOnce(route(muse))
                .mockResolvedValueOnce(route(mimo))
                .mockResolvedValueOnce({});
            await service.refreshModels(target.id, true, model);
        };
        for (const selected of [mimo, muse, mimo]) {
            await probe(selected);
            const list = service.models[target.id];
            expect(modelCapabilities(target, list, mimo)).toMatchObject({
                efforts: [],
                capabilities: { effort: { state: 'unsupported' } },
            });
            expect(modelCapabilities(target, list, muse).efforts).toEqual(variants);
            expect(openCodeAlternatives(target, list, mimo).map(m => m.model)).toEqual([muse]);
        }
        expect(rpc.mock.calls.some(c => c[1] === 'session/prompt' || c[2].configId === 'variant')).toBe(
            false,
        );
    });

    test('cold rechecks coalesce, cannot create a session and never refresh a different model’s TTL', async () => {
        const target = setup();
        const load = async (model: string, reply: object) => {
            rpc.mockResolvedValueOnce(hello)
                .mockResolvedValueOnce({ sessionId: 'scratch', ...reply })
                .mockResolvedValueOnce({});
            await service.refreshModels(target.id, true, model);
        };
        await load(deep, menu(deep));
        const entry = () => service.models[target.id].find(m => m.model === deep)!;
        const observed = entry().capabilities!.effort!.at!;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(observed + catalogLifetime + 1);
        rpc.mockClear().mockResolvedValueOnce(hello);
        const opening = service.refreshModels(target.id, false);
        expect(service.refreshModels(target.id, false)).toBe(opening);
        await opening;
        await service.refreshModels(target.id, false);
        expect(rpc.mock.calls.map(c => c[1])).toEqual(['initialize']);
        expect(entry().efforts).toEqual(levels);
        expect(modelEfforts(target, entry())).toEqual([]);
        await load('other/route', menu('other/route', 'low', ['low']));
        expect(entry().efforts).toEqual(levels);
        expect(entry().capabilities!.effort!.at).toBe(observed);
        expect(modelEfforts(target, entry())).toEqual([]);
        clock.mockReturnValue(observed + catalogLifetime + 65_000);
        const single = menu(deep);
        single.configOptions[0] = choice('model', deep, [deep]);
        const existing = service.models[target.id].map(row => [row.model, row.default]);
        rpc.mockClear()
            .mockResolvedValueOnce({
                ...hello,
                agentCapabilities: { sessionCapabilities: { options: {} } },
            })
            .mockResolvedValueOnce(single);
        await service.refreshModels(target.id, false);
        expect(rpc.mock.calls.map(c => c[1])).toEqual(['initialize', 'session/options']);
        expect(service.models[target.id].map(row => [row.model, row.default])).toEqual(existing);
        expect(modelEfforts(target, entry())).toEqual(levels);
    });

    test('target B supersedes a pending A; a new request can proceed without waiting for the old reply', async () => {
        const target = setup();
        let release!: (r: unknown) => void;
        const delayed = new Promise(resolve => {
            release = resolve;
        });
        rpc.mockResolvedValueOnce(hello)
            .mockImplementationOnce(() => delayed)
            .mockResolvedValueOnce(hello)
            .mockResolvedValueOnce({ sessionId: 'b', ...menu(deep) })
            .mockResolvedValueOnce({});
        const slow = service.refreshModels(target.id, true, mimo);
        expect(service.refreshModels(target.id, true, mimo)).toBe(slow);
        await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
        const fresh = service.refreshModels(target.id, true, deep);
        expect(service.snapshot().modelStatus?.[target.id]).toMatchObject({
            loading: true,
            loadingModel: deep,
        });
        await fresh;
        release({ sessionId: 'a', ...menu(mimo, 'low', ['low']) });
        await slow;
        expect(service.models[target.id].map(m => m.efforts)).toEqual([[], levels, []]);
        expect(service.modelStatus[target.id].loading).toBeFalsy();
        expect(rpc.mock.calls.some(c => c[1] === 'session/prompt')).toBe(false);
    });
    test('settings, model catalog and quota are independent; an error keeps the previous data and is recoverable', async () => {
        const target = setup();
        const cached = {
            island: target.id,
            provider: 'acp' as const,
            source: 'turn-limit' as const,
            allowed: null,
            windows: [],
            observedAt: Date.now(),
        };
        service.limits.values[target.id] = { ...cached };
        rpc.mockResolvedValueOnce(hello)
            .mockResolvedValueOnce({ sessionId: 'a', ...menu(deep) })
            .mockResolvedValueOnce({});
        await service.refreshModels(target.id, true, deep);
        const before = service.models[target.id];
        expect(service.limits.values[target.id]).toEqual(cached);
        rpc.mockRejectedValueOnce(Error('read failed'));
        await expect(service.refreshModels(target.id, true, deep)).rejects.toThrow();
        expect(service.modelStatus[target.id].failed).toBe(true);
        expect(service.models[target.id]).toBe(before);
        expect(service.limits.values[target.id]).toEqual(cached);
        expect(modelEfforts(target, before[1])).toEqual([]);
        service.limits.values[target.id].error = 'offline';
        rpc.mockResolvedValueOnce(hello)
            .mockResolvedValueOnce({ sessionId: 'b', ...menu(deep) })
            .mockResolvedValueOnce({});
        await service.refreshModels(target.id, true, deep);
        expect(modelEfforts(target, service.models[target.id][1])).toEqual(levels);
        expect(service.limits.values[target.id].error).toBe('offline');
        expect(service.modelStatus[target.id].failed).toBeFalsy();
    });
    test('route arguments are validated before any side effect', () => {
        const target = setup();
        for (const value of ['', ' ', 'x'.repeat(151), 'a\0b']) {
            expect(() => service.refreshModels(target.id, true, value)).toThrow();
        }
        expect(() => service.refreshModels(target.id, false, deep)).toThrow();
        expect(() => service.refreshModels(service.db.settings.islands[0].id, true, deep)).toThrow();
        expect(rpc).not.toHaveBeenCalled();
    });

    test('an explicitly saved ACP model and effort stay pending rather than falling back when a fresh directory retires a level', async () => {
        const target = setup();
        for (const first of [true, false]) {
            rpc.mockResolvedValueOnce(hello)
                .mockResolvedValueOnce({
                    sessionId: 'scratch',
                    ...(first ? menu(deep) : menu(deep, 'low', ['low'])),
                })
                .mockResolvedValueOnce({});
            await service.refreshModels(target.id, true, deep);
            if (first) {
                const settings = structuredClone(service.db.settings);
                Object.assign(
                    settings.islands.find(i => i.id === target.id)!,
                    { model: deep, effort: 'max' },
                );
                service.settings(settings);
            }
        }
        const actual = service.island(target.id);
        expect(modelEfforts(actual, service.models[target.id][1])).toEqual(['low']);
        const id = service.create(service.project(service.db.root), target.id);
        const saved = service.thread(id).options;
        expect(saved).toMatchObject({ model: deep, effort: 'max' });
        expect(() => service.send(id, 'blocked', saved, 'composer')).toThrow();
        expect(rpc.mock.calls.some(c => c[1] === 'session/prompt')).toBe(false);
    });

    test('reading a second route neither erases nor renews a valid first menu; direct withdrawal and version change win', async () => {
        const target = setup(),
            other = 'other/route';
        const read = async (model: string, controls: ReturnType<typeof menu>, v = version) => {
            rpc.mockResolvedValueOnce({ ...hello, agentInfo: { ...hello.agentInfo, version: v } })
                .mockResolvedValueOnce({ sessionId: 'scratch', ...controls })
                .mockResolvedValueOnce({});
            await service.refreshModels(target.id, true, model);
        };
        await read(deep, menu(deep));
        const at = service.models[target.id][1].capabilities!.effort!.at!;
        const now = vi.spyOn(Date, 'now').mockReturnValue(at + 60000);
        await read(other, menu(other, 'low', ['low']));
        const view = (model: string, time?: number) =>
            modelCapabilities(target, service.models[target.id], model, undefined, time);
        expect(view(deep)).toMatchObject({ efforts: levels, capabilities: { effort: { at } } });
        expect(view(deep, at + catalogLifetime).capabilities.effort?.state).toBe('stale');
        expect(view(other, at + catalogLifetime).efforts).toEqual(['low']);
        await read(deep, {
            configOptions: [...menu(deep, '', []).configOptions, choice('effort', '', [], 'thought_level')],
        });
        expect(view(deep)).toMatchObject({ efforts: [], capabilities: { effort: { state: 'unsupported' } } });
        const deniedAt = view(deep).capabilities.effort!.at;
        now.mockReturnValue(at + 120000);
        await read(other, menu(other, 'high', ['high']));
        expect(view(deep).capabilities.effort).toMatchObject({ state: 'unsupported', at: deniedAt });
        expect(view(deep, deniedAt! + catalogLifetime).capabilities.effort?.state).toBe('stale');
        await read(deep, menu(deep), '2.6.8');
        expect(view(other)).toMatchObject({ efforts: [], capabilities: { effort: { state: 'unknown' } } });
        expect(rpc.mock.calls.some(c => c[1] === 'session/prompt')).toBe(false);
        now.mockRestore();
    });

    test.each(['dsh', 'qoder'])(
        '%s: when options lacks the targeted selector re-read this route once in a disposable session',
        async preset => {
            const selected = preset === 'qoder' ? 'qwen4-max' : '["deepseek-account","deepseek-flash"]';
            const control = preset === 'qoder' ? 'depth' : 'reasoning_effort';
            const model = choice('route', selected, [selected], 'model');
            const configOptions = [model];
            const init = {
                protocolVersion: 1,
                agentInfo: { name: preset, version: '1.0.0' },
                agentCapabilities: { sessionCapabilities: { options: {}, close: {} } },
            };
            rpc.mockResolvedValueOnce(init)
                .mockResolvedValueOnce({ configOptions })
                .mockResolvedValueOnce({ sessionId: 'scratch', configOptions })
                .mockResolvedValueOnce({
                    configOptions: [model, choice(control, 'high', ['low', 'high'], 'thought_level')],
                })
                .mockResolvedValueOnce({});
            const { rows } = await probeAcp(
                { ...island, preset, model: selected },
                tempDir(path.resolve('.cache/test/target-')),
                new AbortController().signal,
                selected,
            );
            expect(rows[0].efforts).toEqual(['low', 'high']);
            expect(rpc.mock.calls.map(c => c[1])).toEqual([
                'initialize',
                'session/options',
                'session/new',
                'session/set_config_option',
                'session/close',
            ]);
            expect(rpc.mock.calls[3][2]).toEqual({
                sessionId: 'scratch',
                configId: 'route',
                value: selected,
            });
        },
    );
});
test('Claude aliases need an exact version, not a marketing name, description or a different family', () => {
    const rows = claudeModels([
        { value: 'opus', displayName: 'Opus 8.1', description: '9.9', supportedEffortLevels: ['max'] },
        { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-opus-5-5' },
        { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-haiku-4-5-20251001' },
        { value: 'claude-opus-4-6', displayName: 'Opus 8.1' },
        { value: 'opusplan', displayName: 'Opus 9.0' },
        { value: 'default', displayName: 'Latest Sonnet 9.1' },
    ]);
    expect(rows.map(r => r.model)).toEqual([
        'opus',
        'sonnet',
        'haiku',
        'claude-opus-4-6',
        'opusplan',
        'default',
    ]);
    expect(rows[0].name).not.toMatch(/\d/);
    expect(rows[0].efforts).toEqual(['max']);
    expect(rows[1].name).not.toMatch(/\d/);
    expect(rows[2].name).toBe('Haiku 4.5');
    expect(rows[3].name).toBe('Opus 4.6');
    expect(rows[4].name).not.toMatch(/\d/);
    expect(rows[5].name).not.toMatch(/\d/);
});
