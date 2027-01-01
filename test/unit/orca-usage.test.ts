import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import * as agy from '../../src/main/providers/agy-usage';
import * as grok from '../../src/main/providers/grok-usage';
import { Acp } from '../../src/main/providers/acp';
import { canRefresh, normalizeQuota, quotaForIsland, quotaLifetime, quotaView } from '../../src/shared/quota';
import type { Island } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const start = Date.parse('2026-12-31T08:13:35Z');
const reset = Date.parse('2027-01-27T10:16:11Z');
const iso = (at: number) => new Date(at).toISOString();
const opened = new Set<Service>();
afterEach(() => {
    for (const service of opened) if (!service.closing) service.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const root = tempDir(path.resolve('.cache/test/orca-usage-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    const island: Island = {
        ...db.settings.islands[0],
        provider: 'acp',
        preset: 'grok',
        id: uuid(),
        args: ['agent', 'stdio'],
        exe: '',
        model: '',
        effort: '',
    };
    const other: Island = { ...island, id: uuid(), preset: 'antigravity', args: ['acp'] };
    db.settings.islands.push(island, other);
    db.configure(db.settings);
    const open = () => {
        const service = new Service(new Store(root), () => {});
        opened.add(service);
        return service;
    };
    const s = open();
    const view = (i: Island = island, model?: string) => quotaView(s.snapshot(), i, model);
    return { root, s, island, other, open, view };
}

test('Grok 2: exact CLI-only account usage, redacted receipt, no conversation or balance', async () => {
    const { s, root, island, view, open } = setup();
    const send = vi.spyOn(Acp.prototype, 'send');
    const other = vi.spyOn(agy, 'readAgy');
    const read = vi.spyOn(grok, 'readGrokUsage');
    await Promise.all([s.quota(island.id, 'refresh'), s.quota(island.id, 'refresh')]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(s.db.state.threads).toHaveLength(0);
    expect(view()).toMatchObject({
        source: 'grok-usage',
        allowed: null,
        displayRemainingPct: 98,
        displayWindows: [
            { id: 'grok-usage', usedPct: 2, remainingPct: 98, resetsAt: reset, observedAt: start },
        ],
    });
    const file = fs.readFileSync(path.join(root, 'quota.json'), 'utf8');
    expect(file).not.toMatch(/private field|credits|weekly|accountInfo/);
    expect(s.limits.confirmed(island.id, s.limits.values[island.id])).toBe(false);
    expect(s.limits.executionHeld(island.id)).toBe(false);
    vi.stubEnv('COOPLAND_SCENARIO', 'grok-usage-error');
    vi.setSystemTime(start + quotaLifetime);
    await s.quota(island.id, 'refresh');
    expect(view()).toMatchObject({
        state: 'failed',
        displayRemainingPct: 98,
        displayWindows: [{ current: false, observedAt: start }],
    });
    expect(fs.readFileSync(path.join(root, 'quota.json'), 'utf8')).not.toContain('private diagnostic');
    s.close();
    const next = open();
    expect(quotaView(next.snapshot(), island).displayRemainingPct).toBe(98);
    vi.setSystemTime(reset);
    expect(quotaView(next.snapshot(), island).displayWindows).toEqual([]);
});

test('only built-in Grok 2 uses the account subcommand; a 1.x binary cannot be given a prompt', async () => {
    const { s, island } = setup();
    vi.stubEnv('COOPLAND_SCENARIO', 'grok-old');
    await s.quota(island.id, 'refresh');
    expect(s.limits.values[island.id]).toMatchObject({
        source: 'grok-usage',
        windows: [],
        grokQuery: { result: 'failed' },
    });
    expect(canRefresh({ ...island, args: ['agent', 'stdio', '--custom'] })).toBe(false);
    expect(canRefresh({ ...island, preset: 'opencode' })).toBe(false);
});

test.each([reset, reset / 1000, iso(reset)])(
    'Grok validates percentage points and explicit reset %s',
    resetsAt => {
        const q = normalizeQuota('g', 'grok-usage', { usedPercent: 0.2, resetsAt }, undefined, start);
        expect(q.windows).toMatchObject([{ usedPct: 0.2, resetsAt: reset }]);
        for (const raw of [
            { usedPercent: 8, partialFailure: {} },
            { usedPercent: '8' },
            { usedPercent: 102 },
            { usage: { usedPercent: 4 } },
            { usedPercent: 1, resetsAt: 'not-a-date' },
        ]) {
            const next = normalizeQuota('g', 'grok-usage', raw, q, start + 1);
            expect(next.windows).toEqual([]);
            expect(next.grokHistory).toMatchObject([{ usedPct: 0.2, observedAt: start }]);
            expect(next.allowed).toBeNull();
        }
    },
);

test('agy without any known default shows both families; selected model and ACP identity stay isolated', () => {
    const { s, island, other, view } = setup();
    const groups = [
        {
            name: 'models',
            buckets: [
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.87, reset_time: iso(reset) },
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.33, reset_time: iso(reset) },
            ],
        },
    ];
    s.limits.update(other.id, 'agy-usage', groups);
    expect(view(other).displayWindows.map(w => w.remainingPct)).toEqual([87, 33]);
    expect(view(other, 'gemini-4-carbon').displayRemainingPct).toBe(87);
    expect(view(other, 'claude-opus').displayRemainingPct).toBe(33);
    expect(view(other, 'unmapped').displayWindows).toEqual([]);
    s.limits.update(island.id, 'agy-usage', groups);
    expect(view().displayWindows).toEqual([]);
    expect(quotaForIsland(island, { ...s.limits.values[other.id], island: island.id })).toBeUndefined();
    s.limits.update(other.id, 'grok-usage', { usedPercent: 98 });
    expect(view(other).displayRemainingPct).toBe(33);
});

test('empty read keeps each true timestamp as display-only; no cross-account, family, login or reset leakage', () => {
    const { s, open } = setup();
    const i = s.db.settings.islands.find(i => i.provider === 'claude')!;
    const firstReset = start + 2 * quotaLifetime;
    s.limits.update(i.id, 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: 45, resets_at: iso(firstReset) },
            seven_day_opus: { utilization: 95, resets_at: iso(reset) },
            seven_day_sonnet: { utilization: 90, resets_at: iso(reset) },
        },
    });
    vi.setSystemTime(start + quotaLifetime);
    s.limits.update(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null });
    const q = s.limits.values[i.id];
    expect(q.windows).toEqual([]);
    expect(q.allowed).toBeNull();
    expect(s.limits.confirmed(i.id, q)).toBe(false);
    const snap = s.snapshot();
    const v = quotaView(snap, i, 'opus');
    expect(v.currentWindows).toEqual([]);
    expect(v.displayWindows.map(w => [w.remainingPct, w.observedAt, w.current])).toEqual([
        [55, start, false],
        [5, start, false],
    ]);
    expect(quotaView(snap, { ...i, home: 'other' }).displayWindows).toEqual([]);
    expect(quotaView({ ...snap, loginBlocked: [i.id] }, i).displayWindows).toEqual([]);
    s.close();
    vi.setSystemTime(firstReset);
    const next = open();
    expect(quotaView(next.snapshot(), i, 'sonnet').displayWindows.map(w => w.remainingPct)).toEqual([10]);
    vi.setSystemTime(reset);
    expect(quotaView(next.snapshot(), i, 'opus').displayWindows).toEqual([]);
});
