import path from 'node:path';
import fs from 'node:fs';
import { act, type ReactElement, createElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { tr } from '../../src/shared/i18n';
import { catalogLifetime } from '../../src/shared/agents';
import { ModelFields } from '../../src/renderer/model-fields';
import { AssignmentEditor } from '../../src/renderer/task-draft';
import { fresh, validate, type Input } from '../../src/shared/tasks';
import { SettingsPane } from '../../src/renderer/settings';
import type { Api, Island, Options, Settings, Update } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';
import { click, Host, mount, roots, stubHost } from '../fixtures/renderer-host';

let app: ReactElement, service: Service, receive: (u: Update) => void;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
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
    shortcut: async () => ({ exists: false, valid: false }),
    settings: vi.fn(async (s: Settings) => service.settings(s)),
    refreshModels: vi.fn(async (id: string, force: boolean) => service.refreshModels(id, force)),
    quota: vi.fn(),
    refreshRouteModels: vi.fn(async (id: string, model: string) => service.refreshModels(id, true, model)),
    refreshThreadModels: vi.fn(async (id: string, model: string) => service.refreshThreadModels(id, model)),
    send: vi.fn(async (id: string, text: string, options: Options) => service.interactive(id, text, options)),
};
beforeAll(async () => {
    stubHost(api);
    await import('../../src/renderer/main');
});
afterEach(async () => {
    await act(() => roots.splice(0).forEach(r => r.unmount()));
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});
const grok = 'grok-4.7',
    mimo = 'opencode/mimo-v2.6-flash-free',
    deep = 'opencode/deepseek-v4.1-flash-free';
const levels = (page: Host) =>
    page
        .id('effort-picker')!
        .options.map(o => o.attrs.value)
        .filter(Boolean);
const idle = async (id: string) =>
    vi.waitFor(() => expect(service.active.has(id)).toBe(false), { timeout: 4500 });
const change = async (n: Host | undefined, value: string) => {
    const field = n as unknown as HTMLSelectElement;
    field.value = value;
    await act(async () => Simulate.change(field));
};
const sync = async () => act(async () => receive({ index: structuredClone(service.snapshot()) }));
const dsh = '["deepseek-account","deepseek-flash"]',
    qwen = 'qwen4-max';
const grokLevels = ['low', 'medium', 'high', 'xhigh'];
const variants = ['low', 'high', 'max', 'default'];
type Kind = 'new' | 'live' | 'cold';
const open = async (id: string) => {
    const page = await mount(app);
    await act(async () => receive({ navigate: { type: 'thread', id } }));
    await click(page.id('access-toggle'));
    return page;
};
const restart = async (root: string) => {
    await act(() => roots.splice(0).forEach(r => r.unmount()));
    service.close();
    service = new Service(new Store(root), () => {});
};
const send = async (page: Host, id: string) => {
    const call = api.send.mock.calls.length;
    const before = service.db.logs[id]?.at(-1)?.seq ?? 0;
    await change(
        page.find(n => n.tagName === 'TEXTAREA'),
        'test',
    );
    await click(page.button('chat.send'));
    // The thread is also idle while the picker is rechecking a route. Wait for
    // this click to reach the service before looking for its completed turn.
    await act(async () => {
        await vi.waitFor(() => expect(api.send.mock.calls[call]?.[0]).toBe(id), { timeout: 6000 });
        await api.send.mock.results[call].value;
    });
    await idle(id);
    expect(api.send).toHaveBeenCalledTimes(call + 1);
    expect(service.db.logs[id].some(e => e.seq > before && e.kind === 'turn.ended')).toBe(true);
};
async function setup(scenario: string, kind: Kind = 'new') {
    const root = tempDir(path.resolve('.cache/test/model-picker-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'menu-' + scenario);
    const db = new Store(root);
    const preset = scenario.split('-')[0];
    const island: Island = {
        ...db.settings.islands[0],
        provider: 'acp',
        preset,
        id: uuid(),
        model: '',
        effort: '',
        args:
            preset === 'grok'
                ? ['agent', 'stdio']
                : preset === 'dsh'
                  ? ['--profile', 'acp']
                  : preset === 'qoder'
                    ? ['--acp']
                    : ['acp'],
        exe: path.join(root, 'fixture.exe'),
    };
    db.settings.checkpoints.enabled = false;
    db.settings.islands.push(island);
    db.settings.onboarded = true;
    db.settings.mode = 'agent';
    db.configure(db.settings);
    service = new Service(db, () => {});
    const options: Options = {
        model: { grok, opencode: mimo, dsh, qoder: qwen }[preset]!,
        effort: '',
        permission: 'ask',
    };
    const id = service.create(service.project(root), island.id, options);
    if (kind === 'live') {
        service.send(id, 'setup', options);
        await idle(id);
        expect(db.logs[id].find(e => e.kind === 'turn.ended')?.data.status).toBe('completed');
    } else if (kind === 'cold') {
        const sid = uuid();
        service.thread(id).remote = sid;
        db.save();
        await restart(root);
        expect(service.thread(id).remote).toBe(sid);
        expect(service.pool.size).toBe(0);
    }
    const logFile = path.join(root, 'menu.jsonl');
    const log = () =>
        fs.existsSync(logFile)
            ? fs
                  .readFileSync(logFile, 'utf8')
                  .trim()
                  .split('\n')
                  .map(s => JSON.parse(s))
            : [];
    const page = await open(id);
    const refresh = async (button = 'model-refresh') => {
        const from = log().length,
            calls = api.send.mock.calls.length;
        await click(page.id(button));
        const request = [api.refreshThreadModels, api.refreshRouteModels, api.refreshModels].find(
            v => v.mock.calls.length,
        );
        await act(async () => {
            await request?.mock.results.at(-1)?.value;
        });
        await sync();
        const wire = log().slice(from);
        expect(
            wire.some(
                r =>
                    !r.scratch ||
                    r.servers ||
                    ['session/prompt', 'session/resume', 'session/load'].includes(r.method),
            ),
        ).toBe(false);
        expect(api.send).toHaveBeenCalledTimes(calls);
        expect(api.quota).not.toHaveBeenCalled();
        return wire;
    };
    const fields = async (model: string) =>
        mount(
            createElement(ModelFields, {
                s: service.snapshot(),
                island,
                model,
                effort: '',
                verifiedOnly: true,
                onChange: vi.fn(),
            }),
        );
    return { id, root, island, options, page, refresh, log, fields };
}

test.each(['new', 'live', 'cold'] as const)(
    'Grok 4.7 %s: one click, exact selector, readback, persisted value and real resume on an isolated peer',
    async kind => {
        const { id, root, island, page, refresh, log, fields } = await setup('grok-' + kind, kind);
        expect(levels(page)).toEqual([]);
        const read = await refresh();
        expect(read.filter(r => r.method === 'initialize').map(r => r.args)).toEqual([['agent', 'stdio']]);
        expect(levels(page)).toEqual(grokLevels);
        if (kind !== 'live') {
            expect(api.refreshRouteModels).toHaveBeenCalledWith(island.id, grok);
            expect(levels(await fields(grok))).toEqual(grokLevels);
        }
        const start = log().length;
        await change(page.id('effort-picker'), 'xhigh');
        await send(page, id);
        const trace = () =>
            log()
                .slice(start)
                .filter(r => !r.scratch);
        expect(
            trace()
                .filter(r => r.configId)
                .map(r => [r.configId, r.value]),
        ).toEqual([['reasoning_effort', 'xhigh']]);
        expect(trace().filter(r => r.method === 'session/prompt')).toHaveLength(1);
        const reported = () => service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data;
        expect(reported()).toMatchObject({ name: grok, effort: 'xhigh', source: 'acp-selection' });
        if (kind === 'cold') {
            const sid = service.thread(id).remote;
            await restart(root);
            expect(service.thread(id).options).toMatchObject({ model: grok, effort: 'xhigh' });
            const again = await open(id);
            expect(levels(again)).toContain('xhigh');
            await send(again, id);
            expect(
                trace()
                    .filter(r => r.method === 'session/resume')
                    .map(r => r.sessionId),
            ).toEqual([sid, sid]);
            expect(
                trace()
                    .filter(r => r.configId === 'reasoning_effort')
                    .map(r => r.value),
            ).toEqual(['xhigh', 'xhigh']);
            expect(trace().filter(r => r.method === 'session/prompt')).toHaveLength(2);
            expect(reported()).toMatchObject({ name: grok, effort: 'xhigh' });
        }
    },
);

test.each(['new', 'live', 'cold'] as const)(
    'OpenCode %s: no MiMo variants; only an explicit model switch and exact DeepSeek effort change the wire',
    async kind => {
        const { id, island, page, refresh, log, fields } = await setup('opencode', kind);
        const read = await refresh();
        expect(levels(page)).toEqual([]);
        expect(page.id('effort-picker')?.attrs['data-state']).toBe('unsupported');
        expect(page.id('effort-picker')?.parentNode?.attrs.hidden).toBeDefined();
        expect(read.filter(r => r.method === 'session/new')).toHaveLength(1);
        expect(read.filter(r => r.value === deep)).toHaveLength(1);
        expect(() =>
            service.send(id, 'reject', { permission: 'ask', model: mimo, effort: 'max' }, 'composer'),
        ).toThrow();
        const start = log().length;
        await click(page.id('effort-alternatives'));
        expect(page.id('effort-choices')?.textContent).toContain(deep);
        expect(log()).toHaveLength(start);
        expect(service.thread(id).options.model).toBe(mimo);
        expect(service.island(island.id).model).toBe('');
        await change(page.id('model-picker'), deep);
        expect(levels(page)).toEqual(variants);
        if (kind !== 'live') expect(levels(await fields(deep))).toEqual(variants);
        await change(page.id('effort-picker'), 'max');
        await send(page, id);
        const trace = log().slice(start);
        expect(trace.filter(r => r.configId).map(r => [r.configId, r.value])).toEqual([
            ['model', deep],
            ['effort', 'max'],
        ]);
        expect(trace.filter(r => r.method === 'session/prompt')).toHaveLength(1);
        expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
            name: deep,
            effort: 'max',
        });
    },
);
test.each(['new', 'cold', 'live'] as const)(
    'a stale OpenCode menu in a %s chat rechecks and confirms one send without another click',
    async kind => {
        const { id, page, refresh, log } = await setup('opencode', kind);
        await refresh();
        await change(page.id('model-picker'), deep);
        const now = Date.now;
        vi.spyOn(Date, 'now').mockImplementation(() => now() + catalogLifetime + 100);
        await sync();
        expect(levels(page)).toEqual(variants);
        expect(page.id('effort-observation')?.attrs.title).toBe(tr('effortFix.lastKnown'));
        const cursor = log().length;
        await change(page.id('effort-picker'), 'high');
        await send(page, id);
        expect(api.send).toHaveBeenCalledTimes(1);
        const trace = log().slice(cursor);
        expect(trace.filter(r => r.scratch && r.method === 'session/new')).toHaveLength(1);
        expect(trace.filter(r => r.method === 'session/prompt')).toHaveLength(1);
        expect(trace.filter(r => !r.scratch && r.configId === 'effort').map(r => r.value)).toEqual(['high']);
        expect(service.thread(id).options).toMatchObject({ model: deep, effort: 'high' });
    },
);

test('only the settled explicit switch rechecks an unknown live option, without changing that session', async () => {
    const { id, page, log } = await setup('opencode', 'live');
    const cursor = log().length;
    for (const model of [deep, mimo, deep]) await change(page.id('model-picker'), model);
    await act(async () => {
        await vi.waitFor(() => expect(api.refreshThreadModels).toHaveBeenCalledTimes(1));
        await api.refreshThreadModels.mock.results[0].value;
    });
    await sync();
    expect(api.refreshThreadModels).toHaveBeenCalledWith(id, deep);
    expect(levels(page)).toEqual(variants);
    expect(service.thread(id).options.model).toBe(mimo);
    const trace = log().slice(cursor);
    expect(trace.filter(r => r.method === 'session/new')).toHaveLength(1);
    expect(trace.every(r => r.scratch && r.method !== 'session/prompt')).toBe(true);
});

test('mounted live switch: a late error for MiMo must neither lock DeepSeek nor replace its refreshed controls', async () => {
    const { id, page, refresh, log } = await setup('opencode', 'live');
    const start = log().length;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
        release = resolve;
    });
    api.refreshThreadModels.mockImplementationOnce(async () => {
        await waiting;
        throw Error('late error on previous route');
    });
    await click(page.id('model-refresh'));
    expect(page.id('model-refresh')!.attrs['aria-busy']).toBe('true');
    expect(page.id('model-picker')!.attrs.disabled).toBeUndefined();
    await change(page.id('model-picker'), deep);
    expect(page.id('model-refresh')!.attrs.disabled).toBeUndefined();
    expect(page.id('model-refresh')!.attrs['aria-label']).toBe(tr('r7.refresh'));
    expect(page.id('effort-refresh')).toBeUndefined();
    await refresh();
    expect(api.refreshThreadModels.mock.calls).toEqual([
        [id, mimo],
        [id, deep],
    ]);
    expect(levels(page)).toEqual(variants);
    await act(async () => {
        release();
        await api.refreshThreadModels.mock.results[0].value.catch(() => {});
    });
    await sync();
    expect(page.textContent).not.toContain(tr('models.failed'));
    expect(page.id('model-refresh')!.attrs['aria-busy']).toBe('false');
    expect(levels(page)).toEqual(variants);
    expect(
        log()
            .slice(start)
            .every(r => r.scratch && r.method !== 'session/prompt'),
    ).toBe(true);
});

test.each(['ack', 'reject', 'foreign', 'drift', 'upgrade', 'locked', 'denied'])(
    'cold Grok: %s cannot claim a selection or start a prompt',
    async fault => {
        const { id, page, refresh, log } = await setup('grok-' + fault, 'cold');
        await refresh();
        expect(levels(page)).toContain('xhigh');
        await change(page.id('effort-picker'), 'xhigh');
        await send(page, id);
        const wire = log().filter(r => !r.scratch);
        expect(wire.filter(r => r.configId === 'reasoning_effort' && r.value === 'xhigh')).toHaveLength(
            ['ack', 'reject', 'drift', 'foreign'].includes(fault) ? 1 : 0,
        );
        expect(wire.some(r => r.method === 'session/prompt')).toBe(false);
        expect(service.db.logs[id].find(e => e.kind === 'turn.ended')?.data.status).toBe('failed');
        expect(service.db.logs[id].some(e => e.kind === 'model' && e.data.effort === 'xhigh')).toBe(false);
    },
);
async function grokAfterRestart(expired: boolean) {
    const { id, log, page, refresh } = await setup('grok-flaglive', 'cold');
    const sid = service.thread(id).remote;
    await refresh();
    expect(levels(page)).toEqual(grokLevels);
    if (expired) {
        const now = Date.now;
        vi.spyOn(Date, 'now').mockImplementation(() => now() + catalogLifetime + 1);
        await sync();
        expect(page.id('effort-picker')?.attrs['data-state']).toBe('stale');
        expect(levels(page)).toEqual(grokLevels);
    }
    await change(page.id('effort-picker'), 'xhigh');
    await send(page, id);
    const actual = log().filter(r => !r.scratch);
    expect(actual.filter(r => r.configId).map(r => [r.configId, r.value])).toEqual([
        ['reasoning_effort', 'xhigh'],
    ]);
    expect(api.refreshRouteModels).toHaveBeenCalledTimes(expired ? 2 : 1);
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(actual.filter(r => r.method === 'session/resume').map(r => r.sessionId)).toEqual([sid]);
    expect(actual.filter(r => r.method === 'session/prompt')).toHaveLength(1);
    expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
        name: grok,
        effort: 'xhigh',
        source: 'acp-selection',
    });
    expect(service.db.logs[id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('completed');
}
test('Grok after restart: an affirmative flag alone is not a menu but does not revoke the exact refreshed list', () =>
    grokAfterRestart(false));
test('Grok after restart: an expired menu must finish its recheck before resuming the same session', () =>
    grokAfterRestart(true));

test.each(['buildlive', 'buildid'])(
    'Grok Build %s: Auto and a nested ID-only list never invent or mask a same-model session selector',
    async kind => {
        const { page, refresh, log, id } = await setup('grok-' + kind, 'live');
        const offered = kind === 'buildlive' ? grokLevels : [];
        expect(levels(page)).toEqual(offered);
        const sid = service.thread(id).remote;
        const wire = await refresh();
        expect(wire.map(r => r.method)).toEqual([
            'initialize',
            'x.ai/models/list',
            '_x.ai/models/list',
            'session/new',
            'session/close',
        ]);
        expect(service.thread(id).remote).toBe(sid);
        expect(wire.some(r => r.sessionId === sid)).toBe(false);
        expect(levels(page)).toEqual(offered);
        if (!offered.length) return;
        await change(page.id('effort-picker'), 'xhigh');
        const before = log().length;
        await send(page, id);
        const actual = log().slice(before);
        expect(actual.filter(r => r.configId).map(r => [r.sessionId, r.configId, r.value])).toEqual([
            [sid, 'reasoning_effort', 'xhigh'],
        ]);
        expect(actual.filter(r => r.method === 'session/prompt' && r.sessionId === sid)).toHaveLength(1);
    },
);
test.each(['flag', 'list', 'missing'])(
    'Grok %s: only explicit selector IDs, not a model name or supports=true',
    async kind => {
        const { page, refresh } = await setup('grok-' + kind);
        const wire = await refresh();
        expect(wire.filter(r => r.method === 'x.ai/models/list')).toHaveLength(1);
        expect(levels(page)).toEqual(kind === 'list' ? grokLevels : []);
        expect(page.id('effort-picker')?.attrs['data-state']).toBe(kind === 'list' ? 'available' : 'unknown');
    },
);
test.each(['late', 'options', 'drift'])(
    'OpenCode %s: one click after choosing DeepSeek, never trust an old route or downgrade',
    async variant => {
        const { id, page, refresh, log } = await setup('opencode-' + variant, 'live');
        await change(page.id('model-picker'), deep);
        const read = await refresh();
        expect(read.filter(r => r.value === deep)).toHaveLength(variant === 'late' ? 2 : 1);
        expect(levels(page)).toEqual(variants);
        const before = log().length;
        await change(page.id('effort-picker'), 'max');
        await send(page, id);
        const wire = log().slice(before);
        expect(wire.filter(r => r.configId).map(r => [r.configId, r.value])).toEqual([
            ['model', deep],
            ['effort', 'max'],
        ]);
        expect(wire.filter(r => r.method === 'session/prompt')).toHaveLength(variant === 'drift' ? 0 : 1);
    },
);
test.each([
    ['dsh', dsh, ['off', 'low', 'high', 'max'], 'reasoning_effort', 'off'],
    ['qoder', qwen, ['xhigh', 'high', 'low', 'none'], 'depth', 'none'],
] as const)(
    '%s: exact per-model wire token including off/none',
    async (preset, model, choices, control, value) => {
        const { page, refresh, id, log } = await setup(preset, 'cold');
        await refresh();
        expect(levels(page)).toEqual(choices);
        const start = log().length;
        await change(page.id('effort-picker'), value);
        await send(page, id);
        const wire = log().slice(start);
        expect(wire.filter(r => r.configId === control).map(r => r.value)).toEqual([value]);
        expect(wire.filter(r => r.method === 'session/prompt')).toHaveLength(1);
        expect(wire.filter(r => r.configId === 'model').map(r => r.value)).toEqual([model]);
        expect(service.thread(id).options).toMatchObject({ model, effort: value, permission: 'ask' });
        expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
            name: preset === 'dsh' ? 'deepseek-flash' : model,
            effort: value,
        });
    },
);
test.each([
    ['dsh', dsh, ['off', 'low', 'high', 'max'], 'reasoning_effort', 'max'],
    ['qoder', qwen, ['xhigh', 'high', 'low', 'none'], 'depth', 'xhigh'],
] as const)(
    '%s live: a single combined refresh preserves a selection without touching the remote thread',
    async (preset, model, choices, control, value) => {
        const { page, refresh, id, log } = await setup(preset, 'live');
        const remote = service.thread(id).remote;
        const reads = await refresh();
        expect(reads.some(r => r.method === 'session/new')).toBe(true);
        expect(levels(page)).toEqual(choices);
        await change(page.id('effort-picker'), value);
        await refresh();
        expect(api.refreshThreadModels.mock.calls).toEqual([
            [id, model],
            [id, model],
        ]);
        expect(levels(page)).toEqual(choices);
        expect(page.id('effort-picker')!.attrs['data-state']).toBe('available');
        expect(service.thread(id).remote).toBe(remote);
        const cursor = log().length;
        await send(page, id);
        expect(api.send.mock.calls.at(-1)?.[2]).toMatchObject({ model, effort: value });
        const wire = log().slice(cursor);
        expect(wire.filter(r => r.configId === control).map(r => r.value)).toEqual([value]);
        expect(wire.filter(r => r.method === 'session/prompt')).toHaveLength(1);
        expect(service.thread(id).options).toMatchObject({ model, effort: value, permission: 'ask' });
    },
);
test('expired directory is not withdrawal: keep the saved route and effort visible, recheck without prompting', async () => {
    const { page, island, refresh, id, log } = await setup('grok-new');
    await refresh();
    await change(page.id('effort-picker'), 'xhigh');
    const at = service.modelStatus[island.id].at!;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at + catalogLifetime);
    await sync();
    expect(page.id('model-picker')?.options.some(o => o.attrs.value === grok)).toBe(true);
    expect(page.id('model-missing')).toBeUndefined();
    expect(page.id('effort-picker')?.attrs['data-state']).toBe('stale');
    expect(page.textContent).not.toContain(tr('evidence.stale'));
    expect(levels(page)).toEqual(grokLevels);
    expect(page.id('effort-observation')?.attrs.title).toBe(tr('effortFix.lastKnown'));
    expect(() =>
        service.send(id, 'reject', { model: grok, effort: 'xhigh', permission: 'ask' }, 'composer'),
    ).toThrow();
    clock.mockRestore();
    await refresh();
    expect(levels(page)).toEqual(grokLevels);
    expect(log().every(r => r.scratch)).toBe(true);
});

test('settings: one refresh, choose a dynamic OpenCode default and keep it through an expired restart and an unrelated save', async () => {
    const { root, id, island, log } = await setup('opencode');
    const openSettings = () => {
        const snapshot = structuredClone(service.snapshot());
        return createElement(SettingsPane, {
            snapshot,
            initial: snapshot.settings,
            islandId: island.id,
            api: api as unknown as Api,
            done: () => {},
        });
    };
    const settings = await mount(openSettings());
    await click(settings.id('model-refresh'));
    await act(async () => {
        await api.refreshModels.mock.results.at(-1)!.value;
        roots.at(-1)!.render(openSettings());
    });
    expect(levels(settings)).toEqual([]);
    await change(settings.id('model-picker'), deep);
    expect(levels(settings)).toEqual(variants);
    await change(settings.id('effort-picker'), 'max');
    await click(settings.button('settings.saveSettings'));
    expect(api.settings).toHaveBeenCalledTimes(1);
    expect(service.island(island.id)).toMatchObject({ model: deep, effort: 'max' });
    expect(service.thread(id).options).toMatchObject({ model: mimo, effort: '', permission: 'ask' });
    const now = service.modelStatus[island.id].at! + catalogLifetime + 500;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    await restart(root);
    expect(service.island(island.id)).toMatchObject({ model: deep, effort: 'max' });
    expect(() =>
        service.send(id, 'no', { model: deep, effort: 'max', permission: 'ask' }, 'composer'),
    ).toThrow();
    const created = service.create(service.thread(id).project, island.id);
    const selected = service.thread(created).options;
    expect(selected).toMatchObject({ model: deep, effort: 'max', permission: 'ask' });
    expect(() => service.send(created, 'no', selected, 'composer')).toThrow();
    service.settings({ ...service.db.settings, rawDays: 2 });
    await restart(root);
    const again = await mount(openSettings());
    expect(again.id('effort-picker')?.attrs['data-state']).toBe('stale');
    expect(levels(again)).toEqual(variants);
    expect(again.id('effort-observation')?.attrs.title).toBe(tr('effortFix.lastKnown'));
    await click(again.id('model-refresh'));
    await act(async () => {
        await api.refreshRouteModels.mock.results.at(-1)!.value;
        roots.at(-1)!.render(openSettings());
    });
    expect(api.refreshRouteModels).toHaveBeenLastCalledWith(island.id, deep);
    expect(again.id('effort-picker')?.attrs['data-state']).toBe('available');
    expect(levels(again)).toEqual(variants);
    expect(service.island(island.id).effort).toBe('max');
    expect(api.quota).not.toHaveBeenCalled();
    expect(log().every(r => r.scratch && r.method !== 'session/prompt')).toBe(true);
    clock.mockRestore();
});
test('unspecified effort keeps the session default without sending the literal OpenCode default', async () => {
    const { id, page, refresh, log } = await setup('opencode-literal', 'live');
    await change(page.id('model-picker'), deep);
    await refresh();
    const options = page.id('effort-picker')!.options;
    expect(options[0].attrs.value).toBe('');
    expect(options[0].textContent).toBe(tr('r61Cap.cli'));
    expect(options.at(-1)?.attrs.value).toBe('default');
    const before = log().length;
    await send(page, id);
    const sent = log().slice(before);
    expect(sent.filter(r => r.configId).map(r => [r.configId, r.value])).toEqual([['model', deep]]);
    expect(sent.filter(r => r.method === 'session/prompt')).toHaveLength(1);
});
test('literal OpenCode default is a sent selector value, not the empty inherit option', async () => {
    const { id, page, refresh, log } = await setup('opencode-literal', 'live');
    await change(page.id('model-picker'), deep);
    await refresh();
    await change(page.id('effort-picker'), 'default');
    const before = log().length;
    await send(page, id);
    expect(
        log()
            .slice(before)
            .filter(r => r.configId)
            .map(r => [r.configId, r.value]),
    ).toEqual([
        ['model', deep],
        ['effort', 'default'],
    ]);
    expect(service.thread(id).options.effort).toBe('default');
});
test('a legacy Grok model selector can use a matching directory on an old session, but never as proof of application', async () => {
    const { id, page, refresh, log } = await setup('grok-legacy', 'live');
    await refresh();
    expect(levels(page)).toEqual(grokLevels);
    const before = log().length;
    await change(page.id('effort-picker'), 'xhigh');
    await send(page, id);
    const wire = log().slice(before);
    expect(wire.filter(r => r.configId).map(r => [r.configId, r.value])).toEqual([
        ['reasoning_effort', 'xhigh'],
    ]);
    expect(wire.filter(r => r.method === 'session/prompt')).toHaveLength(1);
    expect(service.db.logs[id].filter(e => e.kind === 'model').at(-1)?.data).toMatchObject({
        name: grok,
        effort: 'xhigh',
    });
});
test('a different Grok binary version cannot attach levels to a live chat', async () => {
    const { page, refresh, log } = await setup('grok-upgrade', 'live');
    await refresh();
    expect(await api.refreshThreadModels.mock.results[0].value).toBe(false);
    expect(levels(page)).toEqual([]);
    expect(page.textContent).toContain(tr('r61Cap.noRoute'));
    expect(log().filter(r => r.method === 'session/prompt')).toHaveLength(1); // setup only
});

test('the board editor keeps an incompatible requirement visible until the user explicitly changes it', async () => {
    const { id, log } = await setup('grok-new');
    const project = service.thread(id).project;
    const [codex, claude] = service.db.settings.islands;
    const task = service.tasks.command({
        op: 'create',
        project,
        island: codex.id,
        title: 'Dispatch',
        goal: 'Check',
    }) as string;
    const t = service.tasks.task(task);
    t.codexFast = true;
    const s = structuredClone(service.snapshot());
    s.models[codex.id] = [{ model: 'astra', default: true, efforts: ['persistent'], fastTier: 'priority' }];
    s.models[claude.id] = [{ model: 'opus', default: true, efforts: ['max'] }];
    let xs: Input[] = [
        {
            ...fresh(codex.id, 'A'),
            title: 'A',
            brief: 'Work',
            model: 'astra',
            effort: 'persistent',
            fast: true,
        },
    ];
    const view = () =>
        createElement(AssignmentEditor, {
            xs,
            s,
            t,
            started: new Map(),
            issues: new Map(),
            set: next => {
                xs = next;
                roots.at(-1)!.render(view());
            },
        });
    api.refreshModels.mockResolvedValue(undefined);
    try {
        const host = await mount(view());
        Object.assign(
            host.find(n => n.attrs.class === 'assignment-editor')!,
            { closest: () => null },
        );
        await click(host.find(n => n.attrs.class === 'assignment-toggle'));
        const island = host
            .find(n => n.attrs.class === 'assignment-editor')!
            .find(n => n.tagName === 'SELECT');
        await change(island, claude.id);
        expect(xs[0]).toMatchObject({
            island: claude.id,
            model: 'astra',
            effort: 'persistent',
            fast: true,
            permission: 'ask',
        });
        expect(host.id('draft-fast')?.textContent).toContain(tr('fast.unavailable'));
        expect(
            host.id('draft-fast-choice')!.options.find(o => o.attrs.value === 'true')?.attrs.disabled,
        ).toBeDefined();
        await change(host.id('draft-fast-choice'), 'false');
        expect(host.id('draft-fast')?.textContent).toContain(tr('roundTool.off'));
        await change(host.id('model-picker'), 'opus');
        expect(xs[0].effort).toBe('persistent');
        expect(validate(xs, s.settings.islands, [], undefined, s.models).length).toBeGreaterThan(0);
        await change(host.id('effort-picker'), 'max');
        expect(xs[0]).toMatchObject({
            island: claude.id,
            model: 'opus',
            effort: 'max',
            fast: false,
            permission: 'ask',
        });
        expect(validate(xs, s.settings.islands, [], undefined, s.models)).toEqual([]);
        await change(host.id('draft-fast-choice'), '');
        expect(host.id('draft-fast')?.textContent).toContain(tr('fast.na'));
        expect(xs[0].fast).toBeUndefined();
        expect(api.send).not.toHaveBeenCalled();
        expect(log()).toEqual([]);
    } finally {
        api.refreshModels.mockImplementation(async (id: string, force: boolean) =>
            service.refreshModels(id, force),
        );
    }
});

test('an expired Claude catalog can still identify a fixed ID, not a previously resolved alias', async () => {
    const { log } = await setup('grok-new');
    const s = structuredClone(service.snapshot());
    const island = s.settings.islands[1];
    s.models[island.id] = [
        {
            model: 'opus',
            resolvedModel: 'claude-opus-5-5',
            name: 'Opus 5.5',
            default: true,
            efforts: ['max'],
        },
        { model: 'claude-opus-4-6', name: 'Opus 4.6', default: false, efforts: ['high'] },
    ];
    s.modelStatus = { [island.id]: { at: Date.now() - catalogLifetime } };
    api.refreshModels.mockResolvedValue(undefined);
    try {
        const fields = await mount(
            createElement(ModelFields, { s, island, model: 'opus', effort: 'max', onChange: vi.fn() }),
        );
        const label = (id: string) =>
            fields.id('model-picker')!.options.find(o => o.attrs.value === id)?.textContent;
        expect(label('opus')).not.toMatch(/\d/);
        expect(label('opus')).toContain(tr('r61Cap.alias'));
        expect(label('claude-opus-4-6')).toContain('4.6');
        expect(levels(fields)).toEqual(['max']);
        expect(log()).toEqual([]);
    } finally {
        api.refreshModels.mockImplementation(async (id: string, force: boolean) =>
            service.refreshModels(id, force),
        );
    }
});
