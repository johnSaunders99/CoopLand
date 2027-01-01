import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Children, createElement as h, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import * as agy from '../../src/main/providers/agy-usage';
import * as claude from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { category } from '../../src/main/providers/normalize';
import { Wire } from '../../src/main/providers/wire';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { IslandQuotaButton, ModelQuota, QuotaNav, UsagePage } from '../../src/renderer/quota';
import { tr, msg, MessageError } from '../../src/shared/i18n';
import * as quotaMod from '../../src/shared/quota';
import { reliableGroup } from '../../src/shared/reset-once';
import { fresh } from '../../src/shared/tasks';
import type { Island, Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const start = Date.parse('2026-12-30T14:50:31Z');
const reset = start + 3600_000;
const weekReset = start + 4 * 86400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const opened = new Set<Service>();
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

function createEnv() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const root = tempDir(path.resolve('.cache/test/150-final-meter-'));
    vi.stubEnv('COOPLAND_DATA', root);
    function open() {
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        db.settings.rawDays = 1;
        const s = new Service(db, () => {});
        opened.add(s);
        return s;
    }
    const s = open();
    const codexIsland = s.db.settings.islands.find(i => i.provider === 'codex')!;
    const claudeIsland = s.db.settings.islands.find(i => i.provider === 'claude')!;
    const agyIsland: Island = {
        ...codexIsland,
        id: uuid(),
        name: 'Antigravity',
        provider: 'acp',
        preset: 'antigravity',
        args: ['acp'],
        model: 'claude-opus-5-5',
    };
    s.db.settings.islands.push(agyIsland);
    s.db.configure(s.db.settings);
    s.models[claudeIsland.id] = [{ model: 'claude-opus-5-5', efforts: ['high'], default: true }];
    s.models[codexIsland.id] = [{ model: 'gpt-5-codex', efforts: ['high'], default: true }];
    s.models[agyIsland.id] = [
        { model: 'gemini-4-neon', efforts: ['high'], default: true },
        { model: 'claude-opus-5-5', efforts: ['high'], default: false },
    ];

    function clickRefresh(service: Service, island: Island) {
        const quota = vi.fn(service.quota.bind(service));
        vi.stubGlobal('window', { coop: { quota } });
        let click!: () => void;
        function inspect(node: ReactNode) {
            Children.forEach(node, child => {
                if (!isValidElement(child)) return;
                if (child.props['data-testid'] === 'quota-refresh') click = child.props.onClick;
                else inspect(child.props.children);
            });
        }
        function Capture() {
            const snap = service.snapshot();
            const page = UsagePage({ s: { ...snap, settings: { ...snap.settings, islands: [island] } } });
            inspect(page);
            return page;
        }
        render(h(Capture));
        expect(click).toBeTypeOf('function');
        click();
        expect(quota.mock.calls).toEqual([[island.id, 'refresh']]);
        return quota.mock.results[0].value as Promise<unknown>;
    }

    function views(service: Service, island: Island, model?: string) {
        const snap = service.snapshot();
        const scoped: Snapshot = { ...snap, settings: { ...snap.settings, islands: [island] } };
        const card = render(h(UsagePage, { s: scoped }))
            .split('<article')[1]
            .split('</article>')[0];
        const nav = render(h(QuotaNav, { s: scoped, open: () => {} }));
        const btn = render(h(IslandQuotaButton, { s: scoped, island, model, open: () => {} }));
        const modelView = render(h(ModelQuota, { s: scoped, island, model }));
        return { card, nav, btn, modelView, snap };
    }

    return { root, open, s, codexIsland, claudeIsland, agyIsland, clickRefresh, views };
}

test('OAuth token revoked is classified as auth, sets authRequired, shows login action, and does not fabricate 0%', async () => {
    expect(category('OAuth token revoked')).toBe('auth');
    expect(category('OAuth token has been revoked by server')).toBe('auth');
    expect(category('invalid_grant: token_revoked')).toBe('auth');

    const { s, claudeIsland, clickRefresh, views } = createEnv();
    const probe = vi
        .spyOn(claude, 'readClaude')
        .mockRejectedValue(new Error('OAuth token has been revoked SECRET_TOKEN'));
    await clickRefresh(s, claudeIsland);
    expect(probe).toHaveBeenCalledOnce();
    const q = s.limits.values[claudeIsland.id];
    expect(q.authRequired).toBe(true);
    expect(q.claudeQuery).toMatchObject({ result: 'failed', reason: 'auth' });
    expect(s.tasks.recovery.held(claudeIsland.id)).toBe(true);
    const { card, nav, snap } = views(s, claudeIsland);
    expect(card).toContain(tr('r7.quotaLogin'));
    expect(card).toContain('data-auth-required="true"');
    expect(card).not.toContain('SECRET_TOKEN');
    expect(card).not.toContain('0%');
    expect(card).not.toContain('<progress');
    expect(nav).not.toContain('0%');
    expect(quotaMod.quotaView(snap, claudeIsland)).toMatchObject({
        state: 'auth_required',
        needsLogin: true,
        primaryRemainingPct: undefined,
    });
});

test('non-auth states (empty, unavailable, transient failure) never show login action or fabricate 0%', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();
    for (const [label, impl, expectedState] of [
        [
            'empty',
            async (i: Island, _: string, hooks: any) =>
                hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null }),
            'empty',
        ],
        [
            'unavailable',
            async (i: Island, _: string, hooks: any) =>
                hooks.quota!(i.id, 'claude-usage', {
                    rate_limits_available: false,
                    rate_limits: null,
                    subscription_type: null,
                }),
            'unavailable',
        ],
        [
            'transient',
            async () => {
                throw new Error('ETIMEDOUT upstream');
            },
            'failed',
        ],
    ] as const) {
        vi.spyOn(claude, 'readClaude').mockImplementationOnce(impl as any);
        await clickRefresh(s, claudeIsland);
        const { card, snap } = views(s, claudeIsland);
        const vm = quotaMod.quotaView(snap, claudeIsland);
        expect(vm.state, label).toBe(expectedState);
        expect(vm.needsLogin, label).toBe(false);
        expect(card, label).not.toContain('data-auth-required="true"');
        expect(card, label).not.toContain('0%');
        expect(card, label).not.toContain('<progress');
        expect(s.tasks.recovery.held(claudeIsland.id), label).toBe(false);
    }
});

test('real-shape Codex refresh shows remaining percentage (89%) with progress bar, and details stay collapsed', async () => {
    const { s, codexIsland, clickRefresh, views } = createEnv();
    vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
        s.limits.update(codexIsland.id, 'codex-read', {
            ordinaryUsageAllowed: true,
            rateLimits: {
                limitId: 'codex',
                primary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: weekReset / 1000 },
                secondary: null,
                credits: { hasCredits: false, unlimited: false, balance: '0' },
                planType: 'prolite',
            },
            rateLimitResetCredits: { availableCount: 0 },
        });
    });
    await clickRefresh(s, codexIsland);
    const { card, nav, btn, modelView, snap } = views(s, codexIsland);
    const vm = quotaMod.quotaView(snap, codexIsland);
    expect(vm).toMatchObject({ state: 'available', needsLogin: false, primaryRemainingPct: 89 });
    expect(card).toContain('89%');
    expect(card).toContain('<progress max="100" value="89"');
    expect(card).toContain('data-testid="quota-details"');
    const [primaryPart, detailsPart] = card.split('data-testid="quota-details"');
    expect(primaryPart).toContain('89%');
    expect(primaryPart).not.toContain(tr('meter.balance'));
    expect(detailsPart).toContain(tr('meter.balance'));
    for (const view of [nav, btn, modelView]) expect(view).toContain('89%');
});

test('real-shape Antigravity 100% remaining without reset_time is complete, shows 100%, and releases held work', async () => {
    const { s, agyIsland, clickRefresh, views } = createEnv();
    const realAgyGroups = [
        {
            name: 'Gemini Models',
            buckets: [
                {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: 0.8494009971618652,
                    reset_time: iso(weekReset),
                },
                {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.8327338099479675,
                    reset_time: iso(reset + 3600_000),
                },
            ],
        },
        {
            name: 'Claude and GPT models',
            buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 },
                { id: '3p-5h', window: '5h', remaining_fraction: 1 },
            ],
        },
    ];
    // Establish a 3p hold first
    s.limits.update(agyIsland.id, 'agy-usage', [
        {
            name: 'Claude and GPT models',
            buckets: [
                { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: iso(reset) },
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.5, reset_time: iso(weekReset) },
            ],
        },
    ]);
    expect(s.limits.held(agyIsland.id, 'claude-opus-5-5')).toBe(true);
    // Exhausted 0% remaining is a real truth value!
    expect(views(s, agyIsland, 'claude-opus-5-5').card).toContain('0%');
    expect(views(s, agyIsland, 'claude-opus-5-5').card).toContain('<progress max="100" value="0"');

    // Now agy returns real 1.6.4 payload where 3p is 100% remaining with no reset_time
    vi.spyOn(agy, 'readAgy').mockResolvedValue(realAgyGroups);
    vi.setSystemTime(reset + 60_000);
    await clickRefresh(s, agyIsland);
    const q = s.limits.values[agyIsland.id];
    expect(q.incompleteGroups).not.toContain('3p');
    expect(reliableGroup(q, '3p')).toBe(true);
    expect(s.limits.held(agyIsland.id, 'claude-opus-5-5')).toBe(false);
    expect(quotaMod.queryFor(q)).toMatchObject({ result: 'measured' });

    const { card: card3p, snap } = views(s, agyIsland, 'claude-opus-5-5');
    expect(quotaMod.quotaView(snap, agyIsland, 'claude-opus-5-5')).toMatchObject({
        state: 'available',
        primaryRemainingPct: 100,
    });
    expect(card3p).toContain('100%');
    expect(card3p).toContain('<progress max="100" value="100"');

    const geminiVm = quotaMod.quotaView(snap, agyIsland, 'gemini-4-neon');
    expect(geminiVm.currentWindows.map(w => [w.id, w.remainingPct])).toEqual([
        ['gemini-weekly', 84.9],
        ['gemini-5h', 83.3],
    ]);
});

test('Claude limits[] with is_active:false parses both 5h (0% used -> 100% left) and weekly (22.9% used -> 77.1% left)', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();
    vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                limits: [
                    { kind: 'session', group: 'session', percent: 0, is_active: true, resets_at: iso(reset) },
                    {
                        kind: 'weekly_all',
                        group: 'weekly',
                        percent: 23,
                        percent_precise: 22.9,
                        is_active: false,
                        resets_at: iso(weekReset),
                    },
                ],
            },
        });
    });
    await clickRefresh(s, claudeIsland);
    const { card, snap } = views(s, claudeIsland);
    const vm = quotaMod.quotaView(snap, claudeIsland);
    expect(vm.currentWindows.map(w => [w.id, w.remainingPct])).toEqual([
        ['five_hour', 100],
        ['seven_day', 77.1],
    ]);
    expect(card).toContain('100%');
    expect(card).toContain('77.1%');
    expect(card).toContain('<progress max="100" value="100"');
    expect(card).toContain('<progress max="100" value="77.1"');
});

test('true zero (0% remaining) vs partial window vs late empty vs account switch and restart', async () => {
    const { s, open, claudeIsland, clickRefresh, views } = createEnv();
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);

    // 1. Exhausted 100% used -> 0% remaining is real truth
    s.limits.update(claudeIsland.id, 'claude-event', {
        status: 'rejected',
        unifiedWindows: { five_hour: { utilization: 1, resetsAt: reset / 1000 } },
    });
    let v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({
        state: 'exhausted',
        primaryRemainingPct: 0,
        needsLogin: false,
    });
    expect(v.card).toContain('0%');
    expect(v.card).toContain('<progress max="100" value="0"');

    // 2. Late empty during in-flight refresh does NOT overwrite newer live event
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        vi.setSystemTime(start + 10_000);
        s.limits.update(i.id, 'claude-event', {
            status: 'allowed',
            unifiedWindows: {
                five_hour: { utilization: 0.2, resetsAt: reset / 1000 },
                seven_day: { utilization: 0.35, resetsAt: weekReset / 1000 },
            },
        });
        vi.setSystemTime(start + 12_000);
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
    });
    await clickRefresh(s, claudeIsland);
    v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({
        state: 'available',
        primaryRemainingPct: 65,
        observedAt: start + 10_000,
    });
    expect(v.card).toContain('80%');
    expect(v.card).toContain('65%');

    // 3. Partial window (only seven_day) shows remaining % without fabricating five_hour or releasing holds
    vi.setSystemTime(start + 20_000);
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { seven_day: { utilization: 40, resets_at: iso(weekReset) } },
        });
    });
    await clickRefresh(s, claudeIsland);
    v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland).currentWindows.map(w => [w.id, w.remainingPct])).toEqual([
        ['seven_day', 60],
    ]);
    expect(s.limits.confirmed(claudeIsland.id, s.limits.values[claudeIsland.id])).toBe(false);
    const [partialPrimary, partialDetails] = v.card.split('data-testid="quota-details"');
    expect(partialPrimary).toContain('60%');
    expect(partialPrimary).not.toContain(tr('quota.5Hours'));
    expect(partialDetails).toContain(iso(start + 10_000));
    expect(partialDetails).toContain('80%');

    // 4. Restart preserves state and original timestamp, does not auto-resume
    s.close();
    const reopened = open();
    const v2 = views(reopened, claudeIsland);
    expect(quotaMod.quotaView(v2.snap, claudeIsland)).toMatchObject({
        observedAt: start + 20_000,
        primaryRemainingPct: 60,
    });
    expect(send).not.toHaveBeenCalled();

    // 5. Account switch (changing home) clears previous account quota completely
    const cfg = structuredClone(reopened.db.settings);
    cfg.islands.find(x => x.id === claudeIsland.id)!.home = path.join(reopened.db.root, 'acct-b');
    reopened.settings(cfg);
    expect(reopened.limits.values[claudeIsland.id]).toBeUndefined();
    expect(quotaMod.quotaView(reopened.snapshot(), reopened.island(claudeIsland.id))).toMatchObject({
        state: 'unread',
        needsLogin: false,
        primaryRemainingPct: undefined,
    });
});

test('proxy change during in-flight Codex read discards stale result', async () => {
    const { s, codexIsland, clickRefresh } = createEnv();
    vi.spyOn(Codex.prototype, 'read').mockImplementation(async (island, _cwd, onQuota?: any) => {
        const cfg = structuredClone(s.db.settings);
        cfg.islands.find(x => x.id === codexIsland.id)!.proxyMode = 'off';
        s.db.configure(cfg, s.models);
        const raw = {
            ordinaryUsageAllowed: true,
            rateLimits: {
                primary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: weekReset / 1000 },
            },
        };
        if (onQuota) onQuota(island.id, 'codex-read', raw);
        else s.limits.update(island.id, 'codex-read', raw);
    });
    await expect(clickRefresh(s, codexIsland)).rejects.toThrow();
    expect(s.limits.values[codexIsland.id]).toBeUndefined();
});

test('warm idle Claude process supplies session-cache history on empty manual refresh without becoming live or resuming', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();
    const adapter = new claude.Claude(s.hooks);
    expect(typeof (adapter as any).readIdleUsage).toBe('function');
    expect(typeof (s as any).idleClaudeForUsage).toBe('function');

    // Mock idle wire responding to get_usage with limits[]
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        signalCode: null,
        exitCode: null,
    });
    const fakeWire = {
        dead: false,
        pending: new Map(),
        checkAlive: () => true,
        ask: vi.fn(async () => ({
            subtype: 'success',
            response: {
                rate_limits_available: true,
                rate_limits: {
                    limits: [
                        {
                            kind: 'session',
                            group: 'session',
                            percent: 25,
                            is_active: true,
                            resets_at: iso(reset),
                        },
                        {
                            kind: 'weekly_all',
                            group: 'weekly',
                            percent: 60,
                            is_active: false,
                            resets_at: iso(weekReset),
                        },
                    ],
                },
            },
        })),
        close: vi.fn(),
        child,
    };
    const threadId = s.create(s.project(s.db.root), claudeIsland.id);
    const thread = s.thread(threadId);
    thread.remote = 'sess-warm';
    (adapter as any).wire = fakeWire;
    (adapter as any).previous = { island: claudeIsland, thread, remoteTurn: 'sess-warm' };
    (adapter as any).usageAt = start;
    (s as any).pool.set(threadId, adapter);
    (s as any).idleClaude.set(threadId, claudeIsland.id);

    vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
    });
    vi.setSystemTime(start + 5000);
    await clickRefresh(s, claudeIsland);

    const q = s.limits.values[claudeIsland.id];
    expect(q.windows).toEqual([]);
    expect(q.allowed).toBeNull();
    expect(q.claudeHistory).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                id: 'five_hour',
                usedPct: 25,
                source: 'claude-session',
                observedAt: start,
            }),
            expect.objectContaining({
                id: 'seven_day',
                usedPct: 60,
                source: 'claude-session',
                observedAt: start,
            }),
        ]),
    );
    const { card, snap } = views(s, claudeIsland);
    expect(quotaMod.quotaView(snap, claudeIsland)).toMatchObject({
        state: 'empty',
        needsLogin: false,
        primaryRemainingPct: undefined,
    });
    // Session history retains its observation time and remains display-only.
    expect(card).toContain('75%');
    expect(card).toContain('40%');
    expect(card).toContain(iso(start));
    expect(card).toContain('<progress');
    expect(s.limits.confirmed(claudeIsland.id, q)).toBe(false);
});

test('R6.1 counterexample 1 (limits.ts:456, 510-528, 1059): manual refresh while background query is pending is not swallowed, obtains fresh reading on empty, and avoids unbounded retries', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();

    // Case 1A: background read is pending and returns empty; two manual clicks arrive while pending.
    // Must NOT swallow manual refresh; must coalesce into exactly 1 follow-up manual read that gets fresh numbers.
    let releaseBg!: () => void;
    let calls = 0;
    const probe = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
        calls++;
        if (calls === 1) {
            await new Promise<void>(resolve => {
                releaseBg = resolve;
            });
            hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
            return;
        }
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 15, resets_at: iso(reset) },
                seven_day: { utilization: 25, resets_at: iso(weekReset) },
            },
        });
    });

    const bg = s.limits.refresh(claudeIsland.id, true, false);
    const manual1 = clickRefresh(s, claudeIsland);
    const manual2 = clickRefresh(s, claudeIsland);
    vi.setSystemTime(start + 2000);
    releaseBg();
    await Promise.all([bg, manual1, manual2]);

    expect(probe).toHaveBeenCalledTimes(2);
    const v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({
        state: 'available',
        primaryRemainingPct: 75,
        needsLogin: false,
    });
    expect(v.card).toContain('85%');
    expect(v.card).toContain('75%');

    // Case 1B: both background AND follow-up manual return empty -> stops after 1 follow-up (no infinite loop).
    probe.mockClear();
    let releaseBg2!: () => void;
    let calls2 = 0;
    probe.mockImplementation(async (i, _, hooks) => {
        calls2++;
        if (calls2 === 1) {
            await new Promise<void>(resolve => {
                releaseBg2 = resolve;
            });
        }
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
    });
    vi.setSystemTime(start + 60_000);
    const bg2 = s.limits.refresh(claudeIsland.id, true, false);
    const manual3 = clickRefresh(s, claudeIsland);
    vi.setSystemTime(start + 62_000);
    releaseBg2();
    await Promise.all([bg2, manual3]);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(quotaMod.quotaView(s.snapshot(), claudeIsland)).toMatchObject({
        state: 'empty',
        needsLogin: false,
    });

    // Case 1C: background scheduled checkOnce (via tick(), hitting due() line 1059) is pending and returns empty ->
    // manual refresh clicked during checkOnce is NOT swallowed and gets the new reading without looping.
    probe.mockClear();
    s.limits.update(claudeIsland.id, 'claude-event', {
        status: 'rejected',
        unifiedWindows: { five_hour: { utilization: 1, resetsAt: (start + 90_000) / 1000 } },
    });
    const taskId = s.taskCommand({
        op: 'create',
        project: s.project(s.db.root),
        title: 'bg-tick',
        goal: 'bg-tick',
    }) as string;
    s.taskCommand({
        op: 'draft',
        task: taskId,
        assignments: [
            { ...fresh(claudeIsland.id), title: 'w', brief: 'w', model: 'claude-opus-5-5', effort: 'high' },
        ],
    });
    s.taskCommand({ op: 'approve', task: taskId });
    let releaseTick!: () => void;
    let tickCalls = 0;
    probe.mockImplementation(async (i, _, hooks) => {
        tickCalls++;
        if (tickCalls === 1) {
            await new Promise<void>(resolve => {
                releaseTick = resolve;
            });
            hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
            return;
        }
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 20, resets_at: iso(reset) },
                seven_day: { utilization: 30, resets_at: iso(weekReset) },
            },
        });
    });
    vi.setSystemTime(start + 150_000);
    const tickRun = s.limits.tick(start + 150_000);
    const manualDuringTick = clickRefresh(s, claudeIsland);
    vi.setSystemTime(start + 151_000);
    releaseTick();
    await Promise.all([tickRun, manualDuringTick]);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(quotaMod.quotaView(s.snapshot(), claudeIsland)).toMatchObject({
        state: 'available',
        primaryRemainingPct: 70,
        needsLogin: false,
    });

    // Case 1D: background read fails with auth revocation -> manual click queued behind it MUST NOT retry.
    probe.mockClear();
    let releaseBg3!: () => void;
    probe.mockImplementationOnce(async () => {
        await new Promise<void>(resolve => {
            releaseBg3 = resolve;
        });
        throw new Error('OAuth token revoked');
    });
    vi.setSystemTime(start + 200_000);
    const bg3 = s.limits.refresh(claudeIsland.id, true, false);
    const manual4 = clickRefresh(s, claudeIsland);
    releaseBg3();
    await Promise.all([bg3, manual4]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(s.limits.values[claudeIsland.id].authRequired).toBe(true);
});

test('R6.1 counterexample 2 (limits.ts:482-499): single-window event during query + late query with another window at true 0% merges without overwriting event or releasing holds with stale data', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);

    // Case 2A: mid-query single-window five_hour event (80% left), then query returns five_hour (45% left, older)
    // + seven_day (0% left / 100% used, future reset) + expired seven_day_opus.
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        vi.setSystemTime(start + 1000);
        s.limits.update(i.id, 'claude-event', {
            status: 'allowed',
            unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: reset / 1000 } },
        });
        vi.setSystemTime(start + 2000);
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 55, resets_at: iso(reset) },
                seven_day: { utilization: 100, resets_at: iso(weekReset) },
                seven_day_opus: { utilization: 0, resets_at: iso(start - 60_000) },
            },
        });
    });

    await clickRefresh(s, claudeIsland);
    const v = views(s, claudeIsland);
    const vm = quotaMod.quotaView(v.snap, claudeIsland);
    expect(vm.state).toBe('exhausted');
    expect(vm.primaryRemainingPct).toBe(0);
    expect(vm.needsLogin).toBe(false);
    expect(vm.currentWindows.map(w => [w.id, w.remainingPct])).toEqual([
        ['five_hour', 80],
        ['seven_day', 0],
    ]);
    expect(v.card).toContain('80%');
    expect(v.card).toContain('0%');
    expect(v.card).toContain('<progress max="100" value="0"');
    expect(v.card).not.toContain('45%');
    expect(s.limits.held(claudeIsland.id)).toBe(true);
    expect(s.limits.confirmed(claudeIsland.id, s.limits.values[claudeIsland.id])).toBe(false);

    // Case 2B: active hold + mid-query single-window event + late query returning non-exhausted other window
    // and expired five_hour MUST NOT release the hold or resume queued tasks.
    const taskId = s.taskCommand({
        op: 'create',
        project: s.project(s.db.root),
        title: 'hold-check',
        goal: 'hold-check',
    }) as string;
    s.taskCommand({
        op: 'draft',
        task: taskId,
        assignments: [
            { ...fresh(claudeIsland.id), title: 'w', brief: 'w', model: 'claude-opus-5-5', effort: 'high' },
        ],
    });
    s.taskCommand({ op: 'approve', task: taskId });
    const task = s.tasks.task(taskId);

    vi.setSystemTime(start + 10_000);
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        vi.setSystemTime(start + 11_000);
        s.limits.update(i.id, 'claude-event', {
            status: 'allowed',
            unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: (reset + 3600_000) / 1000 } },
        });
        vi.setSystemTime(start + 12_000);
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 0, resets_at: iso(start - 60_000) },
                seven_day: { utilization: 0, resets_at: iso(weekReset) },
            },
        });
    });

    await clickRefresh(s, claudeIsland);
    expect(s.limits.held(claudeIsland.id)).toBe(true);
    expect(s.limits.confirmed(claudeIsland.id, s.limits.values[claudeIsland.id])).toBe(false);
    s.tasks.advance(task);
    expect(send).not.toHaveBeenCalled();
    const v2 = views(s, claudeIsland);
    // Newer five_hour (90% remaining) must stay intact; expired query five_hour must not overwrite it.
    expect(v2.card).toContain('90%');
});

test('R6.1 counterexample 3 (limits.ts:539-571): distinguishes login revocation, timeout, and success-but-empty; only true auth emits authRequired', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();

    // 1. Timeout via MessageError('provider.quotaReadTimedOut')
    vi.spyOn(claude, 'readClaude').mockRejectedValueOnce(new MessageError(msg('provider.quotaReadTimedOut')));
    await clickRefresh(s, claudeIsland);
    let q = s.limits.values[claudeIsland.id];
    expect(q.authRequired).toBeUndefined();
    expect(q.claudeQuery).toMatchObject({ result: 'failed', reason: 'timeout' });
    expect(s.tasks.recovery.held(claudeIsland.id)).toBe(false);
    let v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({ state: 'failed', needsLogin: false });
    expect(v.card).toContain(tr('provider.quotaReadTimedOut'));
    expect(v.card).not.toContain('data-auth-required="true"');

    // 2. Timeout via raw ETIMEDOUT
    vi.setSystemTime(start + 10_000);
    vi.spyOn(claude, 'readClaude').mockRejectedValueOnce(new Error('ETIMEDOUT socket hang up'));
    await clickRefresh(s, claudeIsland);
    q = s.limits.values[claudeIsland.id];
    expect(q.authRequired).toBeUndefined();
    expect(q.claudeQuery).toMatchObject({ result: 'failed', reason: 'timeout' });
    expect(s.tasks.recovery.held(claudeIsland.id)).toBe(false);
    v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({ state: 'failed', needsLogin: false });
    expect(v.card).toContain(tr('provider.quotaReadTimedOut'));
    expect(v.card).not.toContain('data-auth-required="true"');

    // 3. Success-but-empty
    vi.setSystemTime(start + 20_000);
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
    });
    await clickRefresh(s, claudeIsland);
    q = s.limits.values[claudeIsland.id];
    expect(q.authRequired).toBeUndefined();
    expect(q.claudeQuery).toMatchObject({ result: 'unconfirmed', reason: 'empty' });
    expect(s.tasks.recovery.held(claudeIsland.id)).toBe(false);
    v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({ state: 'empty', needsLogin: false });
    expect(v.card).not.toContain('data-auth-required="true"');

    // 4. Localized MessageError('recovery.auth') -> true login required
    vi.setSystemTime(start + 30_000);
    vi.spyOn(claude, 'readClaude').mockRejectedValueOnce(new MessageError(msg('recovery.auth')));
    await clickRefresh(s, claudeIsland);
    q = s.limits.values[claudeIsland.id];
    expect(q.authRequired).toBe(true);
    expect(q.claudeQuery).toMatchObject({ result: 'failed', reason: 'auth' });
    expect(s.tasks.recovery.held(claudeIsland.id)).toBe(true);
    v = views(s, claudeIsland);
    expect(quotaMod.quotaView(v.snap, claudeIsland)).toMatchObject({
        state: 'auth_required',
        needsLogin: true,
    });
    expect(v.card).toContain('data-auth-required="true"');
});

test('boundary 1 (quota.ts + limits.ts): rate_limits_available:true with valid empty limits:[] is empty (not format) and triggers warm-session fallback; malformed limits stays format', async () => {
    const { s, claudeIsland, clickRefresh } = createEnv();

    // Valid empty collection -> reason: 'empty'
    const emptyLimits = quotaMod.normalizeQuota(
        claudeIsland.id,
        'claude-usage',
        { rate_limits_available: true, rate_limits: { limits: [] } },
        undefined,
        start,
    );
    expect(emptyLimits.claudeQuery).toMatchObject({ result: 'unconfirmed', reason: 'empty' });

    // Malformed limits -> still reason: 'format'
    for (const bad of [
        { rate_limits_available: true, rate_limits: { limits: [{ kind: 'session', percent: 'oops' }] } },
        { rate_limits_available: true, rate_limits: { limits: 'not-an-array' } },
        { rate_limits_available: true, rate_limits: [] },
    ]) {
        const parsed = quotaMod.normalizeQuota(claudeIsland.id, 'claude-usage', bad, undefined, start);
        expect(parsed.claudeQuery).toMatchObject({ result: 'unconfirmed', reason: 'format' });
    }

    // End-to-end: manual refresh receiving { limits: [] } triggers warm idle Claude session lookup
    const adapter = new claude.Claude(s.hooks);
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        signalCode: null,
        exitCode: null,
    });
    const fakeWire = {
        dead: false,
        pending: new Map(),
        checkAlive: () => true,
        ask: vi.fn(async () => ({
            subtype: 'success',
            response: {
                rate_limits_available: true,
                rate_limits: {
                    limits: [
                        {
                            kind: 'session',
                            group: 'session',
                            percent: 18,
                            is_active: true,
                            resets_at: iso(reset),
                        },
                    ],
                },
            },
        })),
        close: vi.fn(),
        child,
    };
    const threadId = s.create(s.project(s.db.root), claudeIsland.id);
    const thread = s.thread(threadId);
    thread.remote = 'sess-empty-limits';
    (adapter as any).wire = fakeWire;
    (adapter as any).previous = { island: claudeIsland, thread, remoteTurn: 'sess-empty-limits' };
    (adapter as any).usageAt = start;
    (s as any).pool.set(threadId, adapter);
    (s as any).idleClaude.set(threadId, claudeIsland.id);

    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: { limits: [] } });
    });
    vi.setSystemTime(start + 3000);
    await clickRefresh(s, claudeIsland);

    expect(fakeWire.ask).toHaveBeenCalledOnce();
    const q = s.limits.values[claudeIsland.id];
    expect(q.claudeQuery).toMatchObject({ result: 'unconfirmed', reason: 'empty' });
    expect(q.claudeHistory).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ id: 'five_hour', usedPct: 18, source: 'claude-session' }),
        ]),
    );
});

test('boundary 2 (quota.ts): five_hour with null utilization and resets_at does not drop valid 0 from limits[] on same window', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();

    // Named five_hour has utilization: null + resets_at; limits[] has valid 0 on session/five_hour.
    vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: null, resets_at: iso(reset) },
                limits: [
                    { kind: 'session', group: 'session', percent: 0, is_active: true, resets_at: iso(reset) },
                ],
            },
        });
    });
    await clickRefresh(s, claudeIsland);
    const { card, snap } = views(s, claudeIsland);
    const vm = quotaMod.quotaView(snap, claudeIsland);
    expect(vm.currentWindows.map(w => [w.id, w.usedPct, w.remainingPct, w.resetsAt])).toEqual([
        ['five_hour', 0, 100, reset],
    ]);
    expect(s.limits.values[claudeIsland.id].allowed).toBeNull();
    expect(card).toContain('100%');

    // Named five_hour with null utilization + locked_reason + resets_at retains lock and resets_at when limits[] lacks resets_at
    const lockedParsed = quotaMod.normalizeQuota(
        claudeIsland.id,
        'claude-usage',
        {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: null, locked_reason: 'cap', resets_at: iso(reset) },
                limits: [{ kind: 'session', group: 'session', percent: 0, is_active: true }],
            },
        },
        undefined,
        start,
    );
    expect(lockedParsed.windows).toEqual([
        expect.objectContaining({ id: 'five_hour', usedPct: 0, locked: true, resetsAt: reset }),
    ]);

    // Named five_hour with a real numeric utilization still wins over limits[]
    const namedWins = quotaMod.normalizeQuota(
        claudeIsland.id,
        'claude-usage',
        {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 35, resets_at: iso(reset) },
                limits: [
                    { kind: 'session', group: 'session', percent: 0, is_active: true, resets_at: iso(reset) },
                ],
            },
        },
        undefined,
        start,
    );
    expect(namedWins.windows).toEqual([expect.objectContaining({ id: 'five_hour', usedPct: 35 })]);
    expect(namedWins.allowed).toBe(true);
});

test('boundary 3 (wire.ts:331-338 + readIdleUsage): object control_response.error extracts sanitized auth message instead of [object Object] so idle fallback catches revocation without leaking secrets', async () => {
    const { s, claudeIsland, clickRefresh, views } = createEnv();

    // Create a real Wire (using fake-claude under COOPLAND_FAKE=1) and emit an object control_response.error
    const cwd = path.join(s.db.root, 'wire-cwd');
    fs.mkdirSync(cwd, { recursive: true });
    const wire = new Wire(
        claudeIsland,
        ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
        cwd,
        'idle-test',
        () => {},
        () => undefined,
        () => {},
        () => {},
    );
    try {
        // 1. Direct Wire test: object error with secrets + empty object error
        const origWrite = wire.write.bind(wire);
        vi.spyOn(wire, 'write').mockImplementation((_owner, m) => {
            const reqId = m.request_id;
            queueMicrotask(() => {
                if (m.request?.subtype === 'empty_obj') {
                    wire.child.stdout.emit(
                        'data',
                        JSON.stringify({
                            type: 'control_response',
                            response: { subtype: 'error', request_id: reqId, error: {} },
                        }) + '\n',
                    );
                } else {
                    wire.child.stdout.emit(
                        'data',
                        JSON.stringify({
                            type: 'control_response',
                            response: {
                                subtype: 'error',
                                request_id: reqId,
                                error: {
                                    message:
                                        'token revoked for alice@example.com Bearer eyJhbGciOiJIUzI1NiJ9.secret123 token=RAW_SECRET_999 at C:\\Users\\alice\\cfg',
                                    code: 'token_revoked',
                                },
                            },
                        }) + '\n',
                    );
                }
            });
        });

        await expect(
            wire.ask(
                't',
                { type: 'control_request', request_id: 'req-empty', request: { subtype: 'empty_obj' } },
                'req-empty',
            ),
        ).rejects.toThrow(tr('provider.providerRejectedRequest'));

        let directErr: any;
        try {
            await wire.ask(
                't',
                { type: 'control_request', request_id: 'req-auth', request: { subtype: 'get_usage' } },
                'req-auth',
            );
        } catch (e) {
            directErr = e;
        }
        expect(directErr).toBeInstanceOf(Error);
        expect(directErr.message).not.toContain('[object Object]');
        expect(directErr.message).toContain('token revoked');
        expect(directErr.message).not.toMatch(
            /alice@example\.com|eyJhbGciOiJIUzI1NiJ9|RAW_SECRET_999|Users\\alice/i,
        );
        expect(directErr.code).toBe('token_revoked');

        // 2. End-to-end idle warm-session fallback on manual refresh with empty { limits: [] }
        const adapter = new claude.Claude(s.hooks);
        const threadId = s.create(s.project(s.db.root), claudeIsland.id);
        const thread = s.thread(threadId);
        thread.remote = 'sess-wire-auth';
        (adapter as any).wire = wire;
        (adapter as any).previous = { island: claudeIsland, thread, remoteTurn: 'sess-wire-auth' };
        (adapter as any).usageAt = start;
        (s as any).pool.set(threadId, adapter);
        (s as any).idleClaude.set(threadId, claudeIsland.id);

        vi.spyOn(claude, 'readClaude').mockImplementationOnce(async (i, _, hooks) => {
            hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: { limits: [] } });
        });
        vi.setSystemTime(start + 4000);
        await clickRefresh(s, claudeIsland);

        const q = s.limits.values[claudeIsland.id];
        expect(q.authRequired).toBe(true);
        expect(q.claudeQuery).toMatchObject({ result: 'failed', reason: 'auth' });
        expect(s.tasks.recovery.held(claudeIsland.id)).toBe(true);
        const { card, snap } = views(s, claudeIsland);
        expect(quotaMod.quotaView(snap, claudeIsland)).toMatchObject({
            state: 'auth_required',
            needsLogin: true,
        });
        expect(card).toContain('data-auth-required="true"');
        expect(card).not.toMatch(/alice@example\.com|eyJhbGciOiJIUzI1NiJ9|RAW_SECRET_999|\[object Object\]/i);
        void origWrite;
    } finally {
        wire.close();
    }
});

test('deadlock regression (limits.ts:498-499, 1174, 1245-1293): due reservation + non-checkOnce bg refresh + manual refresh terminates, releases checking/locks, reads at most once more, and never double-dispatches', async () => {
    const withTimeout = <T>(p: Promise<T>, label: string, ms = 1500) =>
        Promise.race([
            p,
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`DEADLOCK_TIMEOUT:${label}`)), ms),
            ),
        ]);

    // Subcase A: due armed reservation + non-checkOnce bg refresh (returns empty) + manual refresh (follow-up also empty)
    // Must terminate, clear checking/resetReads/resetRuns/isReading, call readClaude <= 2 times, and NOT dispatch.
    {
        const { s, claudeIsland, clickRefresh } = createEnv();
        const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
        const taskId = s.taskCommand({
            op: 'create',
            project: s.project(s.db.root),
            title: 'deadlock-a',
            goal: 'deadlock-a',
        }) as string;
        s.taskCommand({
            op: 'draft',
            task: taskId,
            assignments: [
                {
                    ...fresh(claudeIsland.id, 'A'),
                    title: 'A',
                    brief: 'A',
                    model: 'claude-opus-5-5',
                    effort: 'high',
                },
            ],
        });
        s.taskCommand({ op: 'approve', task: taskId });
        const task = s.tasks.task(taskId);
        const t = s.db.state.threads.find(x => x.task === task.id)!;
        s.limits.update(claudeIsland.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 100, resets_at: iso(reset) },
                seven_day: { utilization: 20, resets_at: iso(weekReset) },
            },
        });
        s.active.get(t.id)!.n.end('limit');
        const due = reset + 60_000;
        const turn = s.limits.last(t)!.turnId!;
        s.resume(t.id, { resetOnce: { turn, at: due } });
        expect(t.resetOnce).toMatchObject({ state: 'armed', at: due });
        send.mockClear();

        let releaseBg!: () => void;
        let calls = 0;
        const probe = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
            calls++;
            if (calls === 1) {
                await new Promise<void>(resolve => {
                    releaseBg = resolve;
                });
            }
            hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
        });

        vi.setSystemTime(due + 1000);
        const bg = s.limits.refresh(claudeIsland.id, true, false);
        expect(s.limits.isReading(claudeIsland.id)).toBe(true);
        expect((s.limits as any).resetReads.has(claudeIsland.id)).toBe(false);

        const manual = clickRefresh(s, claudeIsland);
        // Entered manual checkOnce -> job is checking and resetReads/resetRuns hold the current task
        expect(t.resetOnce?.state).toBe('checking');
        expect((s.limits as any).resetReads.has(claudeIsland.id)).toBe(true);
        expect((s.limits as any).resetRuns.has(claudeIsland.id)).toBe(true);

        vi.setSystemTime(due + 2000);
        releaseBg();
        await withTimeout(Promise.all([bg, manual]), 'subcase-A-empty');

        expect(probe).toHaveBeenCalledTimes(2);
        expect(t.resetOnce?.state).not.toBe('checking');
        expect((s.limits as any).resetReads.has(claudeIsland.id)).toBe(false);
        expect((s.limits as any).resetRuns.has(claudeIsland.id)).toBe(false);
        expect(s.limits.isReading(claudeIsland.id)).toBe(false);
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0].thread.id).toBe(t.id);
    }

    // Subcase B: due armed reservation + non-checkOnce bg refresh (returns empty) + manual refresh (follow-up returns fresh confirmed)
    // Must terminate, release locks, call readClaude exactly 2 times, and resume ONCE without double-dispatch.
    {
        const { s, claudeIsland, clickRefresh } = createEnv();
        const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
        const taskId = s.taskCommand({
            op: 'create',
            project: s.project(s.db.root),
            title: 'deadlock-b',
            goal: 'deadlock-b',
        }) as string;
        s.taskCommand({
            op: 'draft',
            task: taskId,
            assignments: [
                {
                    ...fresh(claudeIsland.id, 'B'),
                    title: 'B',
                    brief: 'B',
                    model: 'claude-opus-5-5',
                    effort: 'high',
                },
            ],
        });
        s.taskCommand({ op: 'approve', task: taskId });
        const task = s.tasks.task(taskId);
        const t = s.db.state.threads.find(x => x.task === task.id)!;
        s.limits.update(claudeIsland.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: {
                five_hour: { utilization: 100, resets_at: iso(reset) },
                seven_day: { utilization: 20, resets_at: iso(weekReset) },
            },
        });
        s.active.get(t.id)!.n.end('limit');
        const due = reset + 60_000;
        const turn = s.limits.last(t)!.turnId!;
        s.resume(t.id, { resetOnce: { turn, at: due } });
        send.mockClear();

        let releaseBg!: () => void;
        let calls = 0;
        const probe = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
            calls++;
            if (calls === 1) {
                await new Promise<void>(resolve => {
                    releaseBg = resolve;
                });
                hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
                return;
            }
            hooks.quota!(i.id, 'claude-usage', {
                rate_limits_available: true,
                rate_limits: {
                    five_hour: { utilization: 10, resets_at: iso(due + 3600_000) },
                    seven_day: { utilization: 20, resets_at: iso(weekReset) },
                },
            });
        });

        vi.setSystemTime(due + 1000);
        const bg = s.limits.refresh(claudeIsland.id, true, false);
        const manual = clickRefresh(s, claudeIsland);
        vi.setSystemTime(due + 2000);
        releaseBg();
        await withTimeout(Promise.all([bg, manual]), 'subcase-B-fresh');
        await new Promise(r => setImmediate(r));

        expect(probe).toHaveBeenCalledTimes(2);
        expect(t.resetOnce?.state).not.toBe('checking');
        expect((s.limits as any).resetReads.has(claudeIsland.id)).toBe(false);
        expect((s.limits as any).resetRuns.has(claudeIsland.id)).toBe(false);
        expect(s.limits.isReading(claudeIsland.id)).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
    }

    // Subcase C: pre-existing scheduled background checkOnce (via tick) + manual refresh arriving mid-flight
    // Preserves waiting for the pre-existing non-self resetRun, terminates cleanly, releases locks, and gets fresh reading.
    {
        const { s, claudeIsland, clickRefresh } = createEnv();
        vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
        s.limits.update(claudeIsland.id, 'claude-event', {
            status: 'rejected',
            unifiedWindows: { five_hour: { utilization: 1, resetsAt: reset / 1000 } },
        });
        const taskId = s.taskCommand({
            op: 'create',
            project: s.project(s.db.root),
            title: 'deadlock-c',
            goal: 'deadlock-c',
        }) as string;
        s.taskCommand({
            op: 'draft',
            task: taskId,
            assignments: [
                {
                    ...fresh(claudeIsland.id, 'C'),
                    title: 'C',
                    brief: 'C',
                    model: 'claude-opus-5-5',
                    effort: 'high',
                },
            ],
        });
        s.taskCommand({ op: 'approve', task: taskId });
        const due = reset + 60_000;
        let releaseTick!: () => void;
        let calls = 0;
        const probe = vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) => {
            calls++;
            if (calls === 1) {
                await new Promise<void>(resolve => {
                    releaseTick = resolve;
                });
                hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
                return;
            }
            hooks.quota!(i.id, 'claude-usage', {
                rate_limits_available: true,
                rate_limits: {
                    five_hour: { utilization: 15, resets_at: iso(due + 3600_000) },
                    seven_day: { utilization: 25, resets_at: iso(weekReset) },
                },
            });
        });

        vi.setSystemTime(due);
        const tickRun = s.limits.tick(due);
        const manual = clickRefresh(s, claudeIsland);
        vi.setSystemTime(due + 1000);
        releaseTick();
        await withTimeout(Promise.all([tickRun, manual]), 'subcase-C-scheduled');

        expect(probe).toHaveBeenCalledTimes(2);
        expect((s.limits as any).resetReads.has(claudeIsland.id)).toBe(false);
        expect((s.limits as any).resetRuns.has(claudeIsland.id)).toBe(false);
        expect(s.limits.isReading(claudeIsland.id)).toBe(false);
        expect(quotaMod.quotaView(s.snapshot(), claudeIsland)).toMatchObject({
            state: 'available',
            primaryRemainingPct: 75,
        });
    }
});
