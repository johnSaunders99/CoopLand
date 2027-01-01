import { createElement as h, act, type ReactElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { AcpConfig, acpFeatures } from '../../src/main/providers/acp-config';
import { defaults, validOptions } from '../../src/main/store';
import { turnOptions } from '../../src/main/task-recovery';
import { SettingsPane } from '../../src/renderer/settings';
import { ModelFields } from '../../src/renderer/model-fields';
import { ThreadReadings } from '../../src/renderer/ChatWorkspace';
import { AcpSetupGuide } from '../../src/renderer/setup-guides';
import { LanguageContext } from '../../src/renderer/language';
import { IslandQuotaButton, ModelQuota, QuotaNav, UsagePage } from '../../src/renderer/quota';
import { agents, catalogLifetime, islandOptions } from '../../src/shared/agents';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import { normalizeQuota, stamp } from '../../src/shared/quota';
import type { Api, Event, Island, Snapshot, Thread } from '../../src/shared/types';

afterEach(() => {
    setLanguage('zh-TW');
    vi.unstubAllGlobals();
});

function fixture(preset = 'opencode') {
    const settings = defaults();
    const provider = preset === 'codex' || preset === 'claude' ? preset : 'acp';
    const island: Island = {
        ...settings.islands[0],
        provider,
        id: 'i',
        preset,
        name: 'Island',
        args: [],
        model: '',
        effort: '',
    };
    settings.islands = [island];
    const s: Snapshot = {
        settings,
        models: { i: [] },
        logs: {},
        state: { threads: [], projects: [], tasks: [] },
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
    const picker = (model = '', effort = '') =>
        render(h(ModelFields, { s, island, model, effort, settings: true, onChange: () => {} }));
    const account = () => render(h(ModelQuota, { s, island }));
    const usage = () => render(h(UsagePage, { s }));
    const nav = () => render(h(QuotaNav, { s, open: () => {} }));
    return { s, island, picker, account, usage, nav };
}
const effortField = (html: string) =>
    html.match(/<select[^>]+data-testid="effort-picker"[\s\S]*?<\/select>/)?.[0] ?? '';
function mixed(i: Island) {
    const cfg = new AcpConfig(i);
    for (const [currentValue, values] of [
        ['deep', ['low', 'high']],
        ['basic', []],
        ['other', ['medium']],
    ] as const) {
        cfg.update({
            configOptions: [
                {
                    id: 'model',
                    currentValue,
                    options: ['deep', 'basic', 'other', 'unread'].map(value => ({ value, name: 'Same' })),
                },
                { id: 'variant', currentValue: values[0], options: values.map(value => ({ value })) },
            ],
        });
    }
    return cfg.catalog();
}

test.each(agents.filter(a => a.kind !== 'claude-endpoint').map(a => a.id))(
    '%s: empty native catalogs distinguish compatibility from failed, expired or renewed evidence',
    preset => {
        const { s, island, picker } = fixture(preset);
        const now = Date.now();
        expect(picker()).toContain(tr('ledger.notReadYet'));
        s.modelStatus = { i: { at: now } };
        expect(picker()).toContain(tr('models.empty'));
        if (island.provider === 'acp') {
            expect(effortField(picker())).toContain('disabled=""');
            expect(effortField(picker())).not.toMatch(/value="[^"]+"/);
        } else {
            expect(effortField(picker())).toContain('data-state="unknown"');
            expect(effortField(picker())).toContain('value="high"');
            expect(effortField(picker())).not.toContain('disabled=""');
            expect(picker()).toContain(tr('r6Cap.pending'));
        }
        s.models.i = [
            {
                model: 'one',
                default: true,
                efforts: ['low'],
                agentId: preset,
                capabilities: { effort: { state: 'available', source: 'provider-event' } },
            },
        ];
        s.modelStatus.i = { at: now, failed: true };
        const failed = picker('one', 'low');
        expect(failed).toContain(tr('models.failed'));
        expect(failed).toContain('data-state="failed"');
        expect(effortField(failed)).toMatch(/value="low" disabled="" selected=""/);
        expect(failed).not.toContain(tr('relay.selectedModelDoesNotSupportThisEffort'));
        s.modelStatus.i = { at: now - catalogLifetime };
        expect(effortField(picker())).toContain('data-state="stale" disabled=""');
        s.modelStatus.i = { at: now };
        expect(effortField(picker())).toContain('value="low"');
        expect(effortField(picker())).not.toContain('disabled=""');
        expect(islandOptions(island, [], s.models.i).permission).toBe('ask');
    },
);

test('old, foreign, flag-only and withdrawn ACP menus do not offer saved levels', () => {
    const { s, picker } = fixture();
    s.models.i = [
        { model: 'old', default: true, efforts: ['high'] },
        { model: 'foreign', default: false, agentId: 'grok', efforts: ['high'] },
        {
            model: 'flag',
            default: false,
            efforts: ['high'],
            capabilities: { effort: { source: 'cli-flag', state: 'available' } },
        },
    ];
    expect(picker()).not.toContain('foreign');
    for (const model of ['old', 'flag', 'manual']) expect(effortField(picker(model))).not.toContain('high');
    s.acp = {
        i: {
            defaults: {},
            models: [],
            modes: [],
            capabilities: { model: { state: 'stale', at: Date.now() } },
        },
    };
    expect(picker()).toContain('data-state="stale"');
});

test.each(languages)(
    '%s: per-model effort, cached handshake, guide and zero cost use localized evidence',
    lang => {
        setLanguage(lang);
        const { s, island, picker } = fixture();
        s.settings.language = lang;
        const info = mixed(island);
        s.models.i = info.models;
        s.acp = {
            i: {
                ...info,
                cached: true,
                capabilities: acpFeatures({
                    promptCapabilities: { image: true },
                    sessionCapabilities: { resume: {} },
                    mcpCapabilities: { http: true },
                }),
            },
        };
        expect(effortField(picker('deep'))).toContain('value="high"');
        expect(effortField(picker('deep'))).not.toContain('medium');
        expect(effortField(picker('other'))).toContain('value="medium"');
        expect(effortField(picker('basic'))).toContain('data-state="unsupported" disabled=""');
        expect(picker('basic')).toContain(tr('evidence.unsupported'));
        expect(picker('unread')).toContain(tr('evidence.unknown'));
        expect(picker('deep')).toContain(tr('models.images') + tr('punct.colon') + tr('evidence.stale'));
        const dsh = fixture('dsh');
        const guide = render(
            h(AcpSetupGuide, {
                input: { snapshot: dsh.s, island: dsh.island, target: 'dsh', platform: 'win32' },
            }),
        );
        expect(guide).toContain(tr('models.setupHint'));
        expect(guide).toContain(tr('models.capabilities'));
        const thread = chat(s, island);
        emit(s, 'context', {
            used: 0,
            sessionCost: { source: 'acp-usage-update', amount: 0, currency: 'credits' },
        });
        const html = render(h(LanguageContext.Provider, { value: lang }, h(UsagePage, { s })));
        expect(html).toContain(tr('meter.sessionCost'));
        expect(html).toContain('0 credits · ACP');
        expect(html).toContain(tr('r61Meter.notConnected'));
        expect(html).not.toContain('account-credits');
        expect(html).not.toMatch(/\b(?:evidence|meter|models)\.\w+/);
        const pop = thread();
        expect(pop).toContain('data-testid="session-cost"');
        expect(pop).not.toContain(tr('meter.noSource'));
        expect(pop).not.toContain('data-testid="model-quota"');
    },
);

function chat(s: Snapshot, island: Island) {
    const thread: Thread = {
        id: 't',
        project: 'p',
        title: 'Chat',
        island: island.id,
        options: islandOptions(island),
    };
    s.state.threads = [thread];
    s.state.projects = [{ id: 'p', name: 'Project', path: 'D:/fixture' }];
    s.logs.t = [];
    emit(s, 'turn.started', {});
    return () =>
        render(
            h(ThreadReadings, {
                island,
                s,
                thread,
                turn: 'a',
                parts: [],
                options: { ...thread.options, model: 'sonnet' },
                now: Date.now(),
            }),
        );
}
function emit(s: Snapshot, kind: Event['kind'], data: Event['data']) {
    s.logs.t.push({
        threadId: 't',
        turnId: 'a',
        kind,
        data,
        at: Date.now() - 1000,
        seq: s.logs.t.length + 1,
    });
}

test('session observations replace one another; no unit is invented, and unverified or withdrawn cost is absent', () => {
    const { s, island, usage } = fixture();
    const pop = chat(s, island);
    for (const sessionCost of [{ amount: 44, currency: 'XYZ', source: 'unknown' }, null]) {
        emit(s, 'context', { sessionCost });
        expect(usage()).not.toContain('session-costs');
        expect(pop()).not.toContain('data-testid="session-cost"');
    }
    emit(s, 'context', { sessionCost: { source: 'acp-usage-update', amount: 19, currency: 'XYZ' } });
    emit(s, 'context', { sessionCost: { source: 'acp-usage-update', amount: 0 } });
    expect(usage()).not.toContain('19 XYZ');
    expect(pop()).toContain('0 ' + tr('meter.unitUnknown'));
    emit(s, 'context', { sessionCost: null });
    expect(usage()).not.toContain('session-costs');
});

test('Codex: decimal zero, individual cap, reset count and independent update times survive only while fresh', () => {
    const { s, usage, account, nav } = fixture('codex');
    const now = Date.now();
    const q = normalizeQuota(
        'i',
        'codex-read',
        {
            ordinaryUsageAllowed: true,
            rateLimits: {
                credits: { balance: '0', hasCredits: false },
                individualLimit: { limit: '120.50', used: '0', remainingPercent: 100 },
                primary: { usedPercent: 85, windowDurationMins: 300 },
                secondary: { usedPercent: 42.5, windowDurationMins: 10080 },
            },
            rateLimitResetCredits: { availableCount: 0 },
        },
        undefined,
        now,
    );
    s.quota = { i: q };
    expect(usage()).toContain(tr('meter.balance') + tr('punct.colon') + '0');
    expect(usage()).toContain('120.50');
    expect(usage()).toContain(stamp(now));
    expect(nav().split('<details')[0]).toContain('15%');
    expect(account()).toContain('15%');
    expect(account()).not.toContain('57.5%');
    expect(usage().split('data-testid="quota-details"')[1]).toContain('57.5%');
    const partial = normalizeQuota(
        'i',
        'codex-updated',
        { rateLimits: { primary: { usedPercent: 0 } } },
        q,
        now,
    );
    partial.windowReadings!.secondary.observedAt -= 1800000;
    partial.credits!.observedAt -= 1800000;
    s.quota.i = partial;
    expect(account()).toContain('100%');
    expect(account()).not.toContain('57.5%');
    expect(usage()).not.toContain(tr('evidence.stale'));
    expect(usage()).not.toContain(tr('meter.balance') + tr('punct.colon') + '0');
    s.quota.i = { ...q, error: 'offline' };
    expect(usage()).toContain(tr('delivery.queryError'));
    expect(usage()).not.toContain('120.50');
    expect(nav()).toContain('15%');
    expect(nav()).toContain(new Date(now).toISOString());
    expect(usage()).toContain(tr('delivery.checkQuota', { name: 'Island' }));
    s.quota.i = normalizeQuota('i', 'codex-read', { rateLimits: { credits: { balance: '17.003' } } });
    expect(account()).toContain('17.003');
    s.quota.i = normalizeQuota('i', 'codex-read', {
        rateLimits: { credits: { balance: null, hasCredits: false } },
    });
    expect(account()).not.toContain('account-credits');
});

test('Claude: actual model, shared window and per-window USD are separate from draft, account balance and session cost', () => {
    const { s, island, usage, account } = fixture('claude');
    const pop = chat(s, island);
    emit(s, 'model', { name: 'opus', effort: 'high' });
    emit(s, 'context', { sessionCost: { source: 'claude-result', currency: 'USD', amount: 0.015 } });
    s.quota = {
        i: normalizeQuota('i', 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 29, limit_dollars: 100, remaining_dollars: 0 },
                seven_day_opus: { utilization: 57 },
                seven_day_sonnet: { utilization: 81 },
            },
        }),
    };
    expect(usage()).toContain(tr('meter.left', { value: 'USD 0' }));
    expect(pop()).toContain('0.015 USD');
    expect(pop()).toContain('high');
    expect(usage()).toContain('71%');
    expect(pop()).not.toContain('71%');
    expect(pop()).toContain('43%');
    expect(pop()).not.toContain('19%');
    island.model = 'sonnet';
    expect(account()).toContain('19%');
    expect(account()).not.toContain('43%');
    expect(account()).not.toContain('USD');
});

test('inactive, expired and separate Antigravity pools do not supply a current cross-model limit', () => {
    const { s, island, account, usage } = fixture('antigravity');
    s.quota = {
        i: normalizeQuota('i', 'agy-usage', [
            {
                name: 'Pool',
                buckets: [
                    { id: 'gemini-5h', window: '5h', remaining_fraction: 0.0001 },
                    { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.55 },
                    {
                        id: 'gemini-weekly',
                        window: 'weekly',
                        remaining_fraction: 0,
                        reset_time: new Date(Date.now() - 1000).toISOString(),
                    },
                    { id: 'gemini-hidden', window: 'weekly', remaining_fraction: 0.25, disabled: true },
                ],
            },
        ]),
    };
    island.model = 'gemini';
    expect(account()).toContain('&lt; 0.1%');
    expect(account()).not.toContain(tr('evidence.stale'));
    expect(usage()).not.toContain(tr('polish.inactive'));
    expect(account()).not.toMatch(/55%|25%/);
    island.model = 'opus';
    expect(account()).toContain('55%');
    expect(account()).not.toContain('100%');
});

test('foreign provider, foreign island or unknown source cannot supply a balance or usage window', () => {
    const { s, usage, nav } = fixture('codex');
    const q = normalizeQuota('i', 'codex-read', {
        rateLimits: { credits: { balance: '123.45' }, primary: { usedPercent: 98 } },
    });
    for (const invalid of [{ provider: 'claude' as const }, { island: 'other' }, { source: undefined }]) {
        s.quota = { i: { ...q, ...invalid } as typeof q };
        expect(usage()).not.toMatch(/123\.45|2%/);
        expect(nav()).not.toMatch(/<progress|%/);
    }
});

// Minimal DOM for React's actual controlled selects and refresh button, with a fake bridge.
class NodeStub extends EventTarget {
    get ownerDocument() {
        return document;
    }
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    nodeType = 1;
    style = { setProperty() {} };
    scrollIntoView = vi.fn();
    querySelector() {
        return null;
    }
    getAttribute(key: string) {
        return this.attrs[key] ?? null;
    }
    get firstChild() {
        return this.childNodes[0] ?? null;
    }
    attrs: Record<string, string> = {};
    childNodes: NodeStub[] = [];
    parentNode?: NodeStub;
    value = '';
    selected = false;
    nodeValue = '';
    textContent = '';
    constructor(readonly tagName: string) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
        if (k === 'value') this.value = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    appendChild(n: NodeStub) {
        this.insertBefore(n, null);
    }
    insertBefore(n: NodeStub, ref: NodeStub | null) {
        this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, n);
        n.parentNode = this;
    }
    removeChild(n: NodeStub) {
        this.childNodes.splice(this.childNodes.indexOf(n), 1);
    }
    find(id: string): NodeStub | undefined {
        if (this.attrs['data-testid'] === id) return this;
        for (const child of this.childNodes) {
            const hit = child.find(id);
            if (hit) return hit;
        }
    }
}
async function mount(ui: () => ReactElement, refreshModels: () => Promise<void>) {
    const node = (tag: string) => new NodeStub(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, coop: { refreshModels } }),
    );
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), {
            nodeType: 9,
            body: node('body'),
            documentElement: node('html'),
            createElement: node,
            createElementNS: (_: string, tag: string) => node(tag),
            createTextNode: (value: string) =>
                Object.assign(node('#text'), { nodeType: 3, nodeValue: value }),
        }),
    );
    const host = node('div');
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(host as unknown as Element);
    const draw = async () => act(async () => root.render(ui()));
    await draw();
    const field = (id: string) => host.find(id) as unknown as Element;
    return {
        draw,
        host,
        close: () => act(() => root.unmount()),
        click: (id: string) => act(async () => Simulate.click(field(id))),
        select: async (id: string, value: string) => {
            await act(async () =>
                Simulate.change(field(id), { target: { value } as unknown as EventTarget }),
            );
            await draw();
        },
    };
}
test.each(['', 'turbo'])(
    'mixed route selection and a failed refresh preserve access mode "%s" and keep the effective effort honest',
    async mode => {
        const { s, island } = fixture();
        island.defaultMode = mode || undefined;
        island.effort = 'high';
        island.model = 'deep';
        s.models.i = mixed(island).models;
        const initial = islandOptions(island, [], s.models.i);
        let draft = initial;
        const effective = () => turnOptions(island, draft, s.models.i);
        const bridge = vi.fn(async () => {});
        const page = await mount(
            () =>
                h(ModelFields, {
                    island,
                    s,
                    model: draft.model,
                    effort: draft.effort,
                    onChange: (model, effort) => {
                        draft = { ...draft, model, effort };
                    },
                }),
            bridge,
        );
        try {
            const check = (model: string, effort: string) => {
                expect(effective()).toMatchObject({ model, effort, permission: mode ? 'full' : 'ask' });
                validOptions(effective(), island.provider, island.preset, s.models.i);
            };
            check('deep', 'high');
            await page.select('model-picker', 'basic');
            check('basic', '');
            expect(page.host.find('effort-picker')!.attrs.disabled).toBeDefined();
            await page.select('model-picker', 'deep');
            check('deep', 'high');
            expect(draft.effort).toBe('high');
            await page.select('model-picker', 'other');
            check('other', '');
            await page.select('effort-picker', 'medium');
            check('other', 'medium');
            s.modelStatus = { i: { failed: true } };
            await page.draw();
            expect(page.host.find('effort-picker')!.attrs['data-state']).toBe('failed');
            expect(draft.effort).toBe('medium');
            await page.click('model-refresh');
            expect(bridge).toHaveBeenLastCalledWith('i', true);
            s.modelStatus.i = { at: Date.now() };
            await page.draw();
            expect(page.host.find('effort-picker')!.attrs['data-state']).toBe('available');
            check('other', 'medium');
            expect(islandOptions(island, [], s.models.i)).toEqual(initial);
        } finally {
            page.close();
        }
    },
);

test('the provider shortcut returns to the access field without altering permissions', async () => {
    const { s, island } = fixture('codex');
    const api = {
        platform: 'win32',
        islandExecutable: async () => '',
        shortcut: async () => ({ exists: false, valid: true }),
    } as unknown as Api;
    const page = await mount(
        () => h(SettingsPane, { snapshot: s, initial: s.settings, islandId: island.id, api, done: () => {} }),
        async () => {},
    );
    try {
        const box = page.host.find('default-permission')!.parentNode!.parentNode!;
        expect(box.attrs['data-elevated']).toBe('false');
        await page.click('provider-access-link');
        expect(box.scrollIntoView).toHaveBeenCalled();
        expect(box.attrs['data-highlight']).toBe('true');
        expect(box.attrs['data-elevated']).toBe('false');
    } finally {
        page.close();
    }
});
test('idle map: the quota button expires without a snapshot or a provider call and still opens the ledger', async () => {
    const { s, island } = fixture('codex');
    const open = vi.fn();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const now = Date.now();
    s.quota = {
        i: normalizeQuota('i', 'codex-read', {
            rateLimits: {
                primary: { usedPercent: 98, resetsAt: (now + 5000) / 1000 },
                secondary: { usedPercent: 0 },
            },
        }),
    };
    try {
        const page = await mount(
            () => h(IslandQuotaButton, { s, island, open }),
            async () => {},
        );
        try {
            const title = () => page.host.find('island-quota')!.attrs.title;
            expect(title()).toContain(tr('meter.left', { value: '2%' }));
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(title()).toBe(tr('kind.quota') + ' · ' + tr('meter.left', { value: '100%' }));
            act(() => {
                vi.advanceTimersByTime(1800000 - 5000);
            });
            expect(title()).toBe(tr('kind.quota') + ' · ' + tr('delivery.noReading'));
            expect(title()).not.toContain('%');
            await page.click('island-quota');
            expect(open).toHaveBeenCalledOnce();
        } finally {
            page.close();
        }
    } finally {
        vi.useRealTimers();
    }
});
test('failed account read: manual refresh requests only the selected island and the new snapshot replaces the error', async () => {
    const { s } = fixture('codex');
    const q = normalizeQuota('i', 'codex-read', { rateLimits: { credits: { balance: '4.25' } } });
    s.quota = { i: { ...q, error: 'offline' } };
    const page = await mount(
        () => h(UsagePage, { s }),
        async () => {},
    );
    const refresh = vi.fn(async () => {
        s.quota = { i: q };
    });
    try {
        Object.assign(window.coop, { quota: refresh });
        expect(refresh).not.toHaveBeenCalled();
        await page.click('quota-refresh');
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith('i', 'refresh');
        await page.draw();
        expect(
            page.host.find('account-credits')!.childNodes[0].childNodes.some(n => n.nodeValue === '4.25'),
        ).toBe(true);
    } finally {
        page.close();
    }
});

test('R6: focus and visibility re-evaluate the local clock; no provider read on return', async () => {
    const { s, island } = fixture('antigravity');
    island.model = 'gemini';
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const now = Date.now();
    const quota = vi.fn();
    s.quota = {
        i: normalizeQuota('i', 'agy-usage', [
            {
                name: 'Pool',
                buckets: [
                    {
                        id: 'gemini-5h',
                        window: '5h',
                        remaining_fraction: 0.02,
                        reset_time: new Date(now + 5000).toISOString(),
                    },
                    {
                        id: 'gemini-weekly',
                        window: 'weekly',
                        remaining_fraction: 1,
                        reset_time: new Date(now + 3600000).toISOString(),
                    },
                ],
            },
        ]),
    };
    try {
        const page = await mount(
            () => h(IslandQuotaButton, { s, island, open: () => {} }),
            async () => {},
        );
        try {
            Object.assign(window.coop, { quota });
            const title = () => page.host.find('island-quota')!.attrs.title;
            expect(title()).toContain(tr('meter.left', { value: '2%' }));
            vi.setSystemTime(now + 6000);
            act(() => {
                window.dispatchEvent(new Event('focus'));
            });
            expect(title()).toBe(tr('kind.quota') + ' · ' + tr('meter.left', { value: '100%' }));
            vi.setSystemTime(now + 1800000);
            act(() => {
                document.dispatchEvent(new Event('visibilitychange'));
            });
            expect(title()).toContain('100%'); // Still inside its original weekly cycle.
            vi.setSystemTime(now + 3600000);
            act(() => {
                document.dispatchEvent(new Event('visibilitychange'));
            });
            expect(title()).toBe(tr('kind.quota') + ' · ' + tr('delivery.noReading'));
            expect(quota).not.toHaveBeenCalled();
        } finally {
            page.close();
        }
    } finally {
        vi.useRealTimers();
    }
});
