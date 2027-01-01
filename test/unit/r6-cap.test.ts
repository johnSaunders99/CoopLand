import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelFields } from '../../src/renderer/model-fields';
import { AcpConfig } from '../../src/main/providers/acp-config';
import { Acp } from '../../src/main/providers/acp';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { defaults, validOptions } from '../../src/main/store';
import { claudeModels, codexModels } from '../../src/main/model-probe';
import {
    effortChoices,
    modelCapabilities,
    snapshotCapabilities,
    catalogLifetime,
} from '../../src/shared/agents';
import { planChoices } from '../../src/shared/tasks';
import type { Island, ModelList, Snapshot } from '../../src/shared/types';
import { tr } from '../../src/shared/i18n';
import { Wire } from '../../src/main/providers/wire';

const peer = vi.hoisted(() => ({
    rpc: vi.fn(),
    init: vi.fn(),
    write: vi.fn(),
    argv: [] as string[][],
    notify: (_m: object) => {},
}));
vi.mock('../../src/main/providers/wire', async original => ({
    ...(await original<typeof import('../../src/main/providers/wire')>()),
    Wire: class {
        constructor(
            _i: Island,
            args: string[],
            _cwd: string,
            _id: string,
            _raw: unknown,
            _route: unknown,
            on: (m: object) => void,
        ) {
            peer.argv.push(args);
            peer.notify = on;
        }
        rpc = peer.rpc;
        write = peer.write;
        ask = peer.init;
        checkAlive() {
            return true;
        }
        close() {}
    },
}));
beforeEach(() => {
    peer.argv.length = 0;
    peer.rpc.mockReset();
    peer.write.mockReset();
    peer.init.mockReset();
});
afterEach(() => {
    vi.unstubAllEnvs();
});
const [codex, claude] = defaults().islands;
const island = (preset: string): Island => ({
    ...codex,
    preset,
    provider: 'acp',
    args: [],
    model: '',
    effort: '',
});
const hooks = { raw() {}, save() {}, models() {} };
const events = (i: Island, model: string, effort: string, id = 'local') => {
    const log: { kind: string; data: any }[] = [];
    const n = new Normalizer((kind, data) => log.push({ kind, data }), i.id);
    n.start('test');
    const run = {
        n,
        island: i,
        thread: { id },
        options: { permission: 'ask', model, effort },
        localTurn: 'turn',
        cwd: process.cwd(),
        text: 'test',
        approvals: new Map(),
        beforePrompt: vi.fn(),
    } as unknown as Run;
    return { run, log };
};
function html(i: Island, list: ModelList, model: string) {
    const s = { settings: defaults(), models: { [i.id]: list } } as unknown as Snapshot;
    return renderToStaticMarkup(
        createElement(ModelFields, { island: i, s, model, effort: '', onChange() {} }),
    );
}
test.each([codex, claude])('$provider: cold, missing, refusal, explicit menu, expiry and switch', i => {
    const o = { model: 'm', effort: 'high', permission: 'ask' as const };
    for (const rows of [[], [{ model: 'm', default: true, efforts: [] }]]) {
        expect(planChoices(i, rows, 'm').efforts).toContain('high');
        expect(modelCapabilities(i, rows, 'm').capabilities.effort.state).toBe('unknown');
        expect(html(i, rows, 'm')).toContain(tr('r6Cap.pending'));
        expect(() => validOptions(o, i.provider, i.preset, rows)).not.toThrow();
        expect(effortChoices(island('grok'), rows, 'm')).toEqual([]);
    }
    const list: ModelList = [
        { model: 'm', default: true, efforts: [], capabilities: { effort: { state: 'unsupported' } } },
        { model: 'other', default: false, efforts: ['low'] },
    ];
    expect(() => validOptions(o, i.provider, i.preset, list)).toThrow();
    expect(effortChoices(i, list, 'other')).toEqual(['low']);
    expect(
        snapshotCapabilities(
            { models: { [i.id]: list }, modelStatus: { [i.id]: { at: Date.now() - catalogLifetime } } },
            i,
            'other',
        ).efforts,
    ).toEqual([]);
    for (const effort of ['ultracode', 'fast', 'ultrafast'])
        expect(() =>
            validOptions({ ...o, effort }, i.provider, i.preset, [
                { model: 'm', default: true, efforts: [effort] },
            ]),
        ).toThrow();
});

const route = (currentValue = 'a') => ({
    id: 'route',
    category: 'model',
    currentValue,
    options: ['a', 'b'].map(value => ({ value })),
});
const levels = (id: string, currentValue: string, category?: string) => ({
    id,
    currentValue,
    category,
    type: 'select',
    options: [{ group: 'group', options: [{ value: 'low' }, { value: 'deep_v2' }, { value: 'medium' }] }],
});
const config = (...configOptions: object[]) => ({ configOptions });
const adapters = [
    ['dsh', 'reasoning_effort', 'thought_level', 'medium'],
    ['grok', 'reasoningEffort', undefined, 'deep_v2'],
    ['opencode', 'variant', 'other', 'deep_v2'],
    ['qoder', 'depth', 'thought_level', 'medium'],
] as const;
test.each(adapters)(
    '%s: grouped selector, picker, task validation, stale reply, setter and readback',
    async (preset, id, category, value) => {
        const i = island(preset);
        const menu = (level: string) => config(route('b'), levels(id, level, category));
        const c = new AcpConfig(i);
        c.update(menu('low'));
        const rows = c.catalog().models;
        expect(plainOptions(html(i, rows, 'b'))).toContain(value);
        expect(planChoices(i, rows, 'b').efforts).toContain(value);
        const { run, log } = events(i, 'b', value);
        expect(() => validOptions(run.options, 'acp', preset, rows)).not.toThrow();
        const sent: any[] = [];
        peer.rpc.mockImplementation(async (_id, method, p, received) => {
            if (method === 'initialize') return { protocolVersion: 1 };
            if (method === 'session/new')
                return { sessionId: 's', ...config(route(), levels('old', 'low', 'thought_level')) };
            if (method === 'session/set_config_option') {
                sent.push(p);
                if (p.configId === 'route') return config(route('b'), levels(id, 'low', category));
                peer.notify({
                    method: 'session/update',
                    params: {
                        sessionId: 's',
                        update: { sessionUpdate: 'config_option_update', ...menu(value) },
                    },
                });
                received?.();
                return menu('low');
            }
            if (method === 'session/prompt') return { stopReason: 'end_turn' };
        });
        const a = new Acp(hooks, () => {}, { models: [], modes: [], defaults: {} });
        await a.send(run);
        expect(sent).toEqual([
            { sessionId: 's', configId: 'route', value: 'b' },
            { sessionId: 's', configId: id, value },
        ]);
        expect(log.find(e => e.kind === 'model')?.data).toEqual({
            name: 'b',
            effort: value,
            source: 'acp-selection',
        });
        expect(run.beforePrompt).toHaveBeenCalledOnce();
        a.close();
    },
);
function plainOptions(markup: string) {
    return markup.split('data-testid="effort-picker"')[1].split('</select>')[0];
}
test.each(adapters)(
    '%s: missing, unrecognized, empty, A→B→A, removal and provider default',
    async (preset, id, category) => {
        const i = island(preset),
            c = new AcpConfig(i);
        const read = () => c.catalog().models;
        c.update(config(route(), levels(id, 'low', category)));
        expect(read()[0].efforts).toContain('low');
        c.update(config(route('b'), levels('new', 'medium', 'thought_level')));
        c.update(config(route(), { id: 'style', name: 'Reasoning', options: [{ value: 'high' }] }));
        expect(read()[0].efforts).toEqual([]);
        expect(html(i, read(), 'a')).toContain(tr('r6Cap.missing'));
        c.update(config(route(), { id, category, options: [{ value: 'constructor' }] }));
        expect(html(i, read(), 'a')).toContain(tr('r6Cap.unrecognized'));
        c.update(config(route(), { id, category, options: [] }));
        expect(html(i, read(), 'a')).toContain(tr('r6Cap.empty'));
        c.update(config());
        expect(read()).toEqual([]);
        const a = new Acp(hooks, () => {}, { models: [], modes: [], defaults: {} });
        peer.rpc.mockImplementation(async (_id, method) =>
            method === 'initialize'
                ? { protocolVersion: 1 }
                : method === 'session/new'
                  ? { sessionId: 's', ...config(route()) }
                  : { stopReason: 'end_turn' },
        );
        const { run } = events(i, 'a', '');
        await a.send(run);
        expect(peer.rpc.mock.calls.map(call => call[1])).toEqual([
            'initialize',
            'session/new',
            'session/prompt',
        ]);
        a.close();
    },
);
test('same island sessions keep separate menus and a late withdrawal only clears its owner', async () => {
    const i = island('qoder'),
        a = new Acp(hooks, () => {}, { models: [], modes: [], defaults: {} });
    peer.rpc.mockImplementation(async (id, method) =>
        method === 'initialize'
            ? { protocolVersion: 1 }
            : method === 'session/new'
              ? {
                    sessionId: id,
                    ...config(route(), { id: 'effort', currentValue: id, options: [{ value: id }] }),
                }
              : { stopReason: 'end_turn' },
    );
    for (const id of ['low', 'high']) await a.send(events(i, 'a', id, id).run);
    expect(a.sessionMenus.map(([id, m]) => [id, m.models[0].efforts])).toEqual([
        ['low', ['low']],
        ['high', ['high']],
    ]);
    peer.notify({
        method: 'session/update',
        params: { sessionId: 'low', update: { sessionUpdate: 'config_option_update', ...config(route()) } },
    });
    expect(a.sessionMenus.map(([, m]) => m.models[0].efforts)).toEqual([[], ['high']]);
    a.close();
});

function fakeCodex(tiers: string[], efforts = ['ultra']) {
    peer.rpc.mockImplementation(async (_id, method) => {
        if (method === 'model/list')
            return {
                data: [
                    {
                        model: 'm',
                        isDefault: true,
                        serviceTiers: tiers.map(id => ({ id })),
                        supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })),
                    },
                ],
            };
        if (method === 'thread/start') return { model: 'm', thread: { id: 's' } };
        if (method === 'turn/start') return { turn: { id: 't' } };
        return {};
    });
}
test('Codex: explicit refusal after cold start prevents a prompt', async () => {
    fakeCodex([], []);
    await expect(new Codex(hooks).send(events(codex, 'm', 'high').run)).rejects.toThrow();
    expect(peer.rpc.mock.calls.some(call => call[1] === 'turn/start')).toBe(false);
});
test('Claude: no workflow as effort and no prompt on a live refusal', async () => {
    const models = [{ value: 'm', supportsEffort: false, supportedEffortLevels: ['high'] }];
    peer.init.mockResolvedValue({ response: { models } });
    expect(claudeModels([{ value: 'm', supportedEffortLevels: ['ultracode', 'high'] }])[0].efforts).toEqual([
        'high',
    ]);
    await expect(new Claude(hooks).send(events(claude, 'm', 'high').run)).rejects.toThrow();
    expect(peer.write).not.toHaveBeenCalled();
});

test('an implicit native thread may return an unlisted default; compatibility is not a custom grant', async () => {
    for (const level of ['low', 'ultra']) {
        fakeCodex([], ['low', 'ultra']);
        const { run } = events(codex, '', level);
        const base = peer.rpc.getMockImplementation()!;
        peer.rpc.mockImplementation(async (...args) =>
            args[1] === 'thread/start' ? { model: 'unlisted', thread: { id: 's' } } : base(...args),
        );
        const send = new Codex(hooks).send(run);
        if (level === 'low') {
            await send;
            expect(run.beforePrompt).toHaveBeenCalledOnce();
        } else {
            await expect(send).rejects.toThrow();
            expect(run.beforePrompt).not.toHaveBeenCalled();
        }
    }
});
