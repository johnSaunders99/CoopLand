import { expect, test, vi } from 'vitest';
import { AcpConfig, acpFeatures } from '../../src/main/providers/acp-config';
import { claudeModels, codexModels, probeModels } from '../../src/main/model-probe';
import type { Wire } from '../../src/main/providers/wire';
import { validOptions } from '../../src/main/store';
import { turnOptions } from '../../src/main/task-recovery';
import {
    agents,
    effortChoices,
    modelCapabilities,
    modelEntry,
    snapshotCapabilities,
} from '../../src/shared/agents';
import { planChoices } from '../../src/shared/tasks';
import type { Island, ModelList } from '../../src/shared/types';

const island = (preset: string): Island => ({
    provider: preset === 'claude' || preset === 'codex' ? preset : 'acp',
    preset,
    id: 'fixture',
    args: [],
    name: 'Fixture',
    exe: '',
    home: '',
    model: '',
    effort: '',
    quietMinutes: {},
    idleMinutes: 15,
});
const route = (currentValue: string) => ({
    id: 'routing',
    category: 'model',
    currentValue,
    options: ['basic', 'reasoning', 'offline'].map(value => ({ value, name: 'Same' })),
});
const variant = (values: string[]) => ({
    id: 'variant',
    currentValue: values[0],
    options: values.map(value => ({ value })),
});
const probe = vi.hoisted(() => ({ requests: [] as [string, any][] }));
vi.mock('../../src/main/providers/wire', () => ({
    Wire: class {
        constructor(
            _i: unknown,
            _args: unknown,
            _cwd: string,
            _id: string,
            _raw: unknown,
            _route: unknown,
            private notify: (m: object) => void,
        ) {}
        close() {}
        async exited() {}
        async rpc(_id: string, method: string, params: any, received?: () => void) {
            probe.requests.push([method, params]);
            received?.();
            if (method === 'initialize')
                return {
                    protocolVersion: 1,
                    agentCapabilities: { sessionCapabilities: { close: {} } },
                };
            if (method === 'session/new') return { sessionId: 'probe', configOptions: [route('basic')] };
            if (method === 'session/close') return {};
            if (params.value === 'offline') throw Error('probe failure');
            const update = (sessionId: string, configOptions: object[]) =>
                this.notify({
                    method: 'session/update',
                    params: {
                        sessionId,
                        update: { sessionUpdate: 'config_option_update', configOptions },
                    },
                });
            if (params.value === 'reasoning') {
                setTimeout(() => {
                    update('probe', [route('reasoning'), variant(['small', 'large'])]);
                    update('unrelated', [route('reasoning'), variant(['xhigh'])]);
                }, 10);
                return {};
            }
            update('probe', [route('basic')]);
            return { configOptions: [route('basic'), variant(['obsolete'])] };
        }
    },
}));

test('isolated ACP refresh: delayed variants, wrong session, partial error, return and clear in wire order', async () => {
    const i = island('opencode');
    const { rows } = await probeModels(i, process.env.COOPLAND_DATA!, new AbortController().signal);
    expect(probe.requests.map(([method, p]) => [method, p.configId, p.value])).toEqual([
        ['initialize', undefined, undefined],
        ['session/new', undefined, undefined],
        ['session/set_config_option', 'routing', 'reasoning'],
        ['session/set_config_option', 'routing', 'offline'],
        ['session/set_config_option', 'routing', 'basic'],
        ['session/close', undefined, undefined],
    ]);
    expect(rows.map(row => row.capabilities?.effort?.state)).toEqual(['unknown', 'available', 'failed']);
    expect(rows.map(row => row.efforts)).toEqual([[], ['small', 'large'], []]);
    expect(modelEntry(i, rows)?.model).toBe('basic');
    const o = { model: 'reasoning', effort: 'large', permission: 'ask' as const };
    expect(planChoices(i, rows, o.model).efforts).toEqual(effortChoices(i, rows, o.model));
    expect(modelCapabilities(i, rows, o.model)).toMatchObject({
        efforts: ['small', 'large'],
        defaultEffort: 'small',
    });
    expect(turnOptions(i, o, rows)).toMatchObject(o);
    expect(() => validOptions(o, i.provider, i.preset, rows)).not.toThrow();
    for (const bad of [
        { ...o, effort: 'xhigh' },
        { ...o, model: 'basic' },
        { ...o, model: 'offline' },
    ])
        expect(() => validOptions(bad, i.provider, i.preset, rows)).toThrow();
    expect(effortChoices(island('grok'), rows, 'reasoning')).toEqual([]);
});

test.each(agents.filter(a => a.kind !== 'claude-endpoint').map(a => a.id))(
    '%s: no report, failed probe and expiry never become a verified fallback',
    preset => {
        const i = island(preset);
        const read = (rows: ModelList, failed = false, now = 1) =>
            modelCapabilities(i, rows, '', { at: 1, failed }, now);
        expect(read([])).toMatchObject({ efforts: [], capabilities: { effort: { state: 'unknown' } } });
        expect(read([], true).capabilities.effort.state).toBe('failed');
        const rows: ModelList = [
            {
                model: 'high-128k',
                efforts: ['high'],
                default: true,
                capabilities: { effort: { state: 'available', source: 'provider-event' } },
            },
        ];
        expect(read(rows, true).efforts).toEqual([]);
        expect(read(rows, false, 43200001)).toMatchObject({
            efforts: [],
            capabilities: { effort: { state: 'stale' } },
        });
        expect(read(rows).efforts).toEqual(['high']);
    },
);

test('Grok flags, generic labels, unscoped ACP caches and unsupported selectors do not grant effort', () => {
    const i = island('grok');
    const config = new AcpConfig(i);
    config.update({ configOptions: [route('basic'), { ...variant(['high']), name: 'Effort' }] });
    const rows = config.catalog().models;
    expect(effortChoices(i, rows)).toEqual([]);
    expect(effortChoices(i, [])).toEqual([]);
    const legacy = { model: 'basic', default: true, efforts: ['high'] };
    expect(modelCapabilities(i, [legacy]).efforts).toEqual([]);
    expect(
        modelCapabilities(i, [
            {
                ...legacy,
                capabilities: {
                    effort: { state: 'available', source: 'cli-flag' },
                },
            },
        ]).efforts,
    ).toEqual([]);
    config.update({ configOptions: [route('basic'), { id: 'effort', options: [] }] });
    expect(modelCapabilities(i, config.catalog().models).capabilities.effort.state).toBe('unsupported');
    config.update({ configOptions: [route('basic')] });
    expect(modelCapabilities(i, config.catalog().models).capabilities.effort.state).toBe('unknown');
    expect(modelCapabilities(island('qwen'), []).capabilities.model.state).toBe('unknown');
});

test('DSh account and API groups never share levels, including after snapshot serialization', () => {
    const i = island('dsh');
    const cfg = new AcpConfig(i);
    const groups = ['deepseek-official', 'deepseek-account'].map(group => ({
        group,
        options: [{ value: JSON.stringify([group, 'same']) }],
    }));
    const [api, account] = groups.map(g => g.options[0].value);
    const select = (currentValue: string) => ({ id: 'model', options: groups, currentValue });
    cfg.update({
        configOptions: [select(api), { id: 'effort', currentValue: 'high', options: [{ value: 'high' }] }],
    });
    expect(effortChoices(i, cfg.catalog().models)).toEqual([]);
    cfg.update({
        configOptions: [
            select(account),
            { id: 'reasoning_effort', currentValue: 'off', options: [{ value: 'off' }] },
        ],
    });
    expect(effortChoices(i, JSON.parse(JSON.stringify(cfg.catalog())).models)).toEqual(['off']);
    const reopened = new AcpConfig(i, JSON.parse(JSON.stringify(cfg.catalog())), true);
    reopened.update({ configOptions: [select(api)] });
    const rows = reopened.catalog().models;
    expect(effortChoices(i, rows)).toEqual([]);
    expect(effortChoices(i, rows, api)).toEqual([]);
    expect(reopened.offersLevel('off')).toBeFalsy();
    expect(rows[0].defaultEffort).toBeUndefined();
});

test('an ACP image override can narrow a live handshake but cannot reactivate a cached one', () => {
    const i = island('gemini');
    const config = new AcpConfig(i);
    config.update({ configOptions: [route('basic')] });
    const info = { ...config.catalog(), capabilities: acpFeatures({ promptCapabilities: { image: true } }) };
    const read = (images: boolean, cached: boolean) =>
        snapshotCapabilities(
            {
                models: { fixture: [{ ...info.models[0], images }] },
                acp: { fixture: { ...info, cached } },
            },
            i,
        ).capabilities.images?.state;
    expect(read(false, false)).toBe('unsupported');
    expect(read(true, true)).toBe('stale');
    expect(read(true, false)).toBe('available');
});

test('native lists: explicit denial, missing selectors and supported values are distinct', async () => {
    const claude = claudeModels([
        { value: 'a', supportsEffort: false, supportedEffortLevels: ['max'], defaultEffort: 'max' },
        { value: 'b', supportsEffort: true },
        { value: 'c', supportedEffortLevels: ['medium'] },
    ]);
    const codex = await codexModels(
        {
            rpc: async () => ({
                data: [
                    { model: 'a', supportedReasoningEfforts: [], defaultReasoningEffort: 'max' },
                    { model: 'b' },
                    { model: 'c', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
                ],
            }),
        } as unknown as Wire,
        'fixture',
    );
    for (const [preset, rows] of [
        ['claude', claude],
        ['codex', codex],
    ] as const) {
        expect(
            rows.map(r => modelCapabilities(island(preset), rows, r.model).capabilities.effort.state),
        ).toEqual(['unsupported', 'unknown', 'available']);
        expect(rows[0].defaultEffort).toBeUndefined();
    }
    expect(
        acpFeatures({ promptCapabilities: { image: false }, sessionCapabilities: { resume: {} } }),
    ).toMatchObject({
        images: { state: 'unsupported' },
        resume: { state: 'available' },
        mcp: { state: 'unknown' },
    });
});
