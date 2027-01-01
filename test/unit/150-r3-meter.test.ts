import path from 'node:path';
import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Codex } from '../../src/main/providers/codex';
import { Acp } from '../../src/main/providers/acp';
import * as claude from '../../src/main/providers/claude';
import * as agy from '../../src/main/providers/agy-usage';
import { catalogLifetime } from '../../src/shared/agents';
import { tr } from '../../src/shared/i18n';
import { fresh } from '../../src/shared/tasks';
import { normalizeQuota, quotaLifetime, quotaMeter, type Quota } from '../../src/shared/quota';
import type { Island, Snapshot } from '../../src/shared/types';
import { IslandQuotaButton, ModelQuota, QuotaNav, UsagePage, islandQuota } from '../../src/renderer/quota';
import { threadMeter } from '../../src/renderer/ledger';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const now = Date.parse('2026-12-28T02:00:00Z');
const reset = now + 60000;
const opened = new Set<Service>();
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
});
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});
function sample(preset = 'codex') {
    const settings = defaults('zh-TW');
    const island: Island = {
        ...settings.islands[0],
        id: 'i',
        preset,
        model: '',
        provider: preset === 'codex' || preset === 'claude' ? preset : 'acp',
    };
    settings.islands = [island];
    const s: Snapshot = {
        settings,
        models: { i: [] },
        logs: {},
        state: { projects: [], threads: [], tasks: [] },
        quota: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
    const views = () => [
        render(h(IslandQuotaButton, { s, island, open: () => {} })),
        render(h(ModelQuota, { s, island })),
        render(h(QuotaNav, { s, open: () => {} })),
        render(h(UsagePage, { s })),
    ];
    return { s, island, views, meter: () => threadMeter([], islandQuota(s, island), island.model) };
}
const read = (usedPercent: number, resetsAt = reset, ordinaryUsageAllowed = true) => ({
    ordinaryUsageAllowed,
    rateLimits: {
        primary: { usedPercent, resetsAt: resetsAt / 1000, windowDurationMins: 300 },
        credits: { balance: '0' },
    },
});
test('same account: header, model, nav, ledger and thread distinguish unread, 29%, reset, failure, 0% and 30 minutes', () => {
    const { s, views, meter } = sample();
    for (const view of views()) expect(view).not.toMatch(/<progress|%|data-login/);
    s.quota!.i = normalizeQuota('i', 'codex-read', read(29));
    for (const view of views()) expect(view).toContain('71%');
    expect(meter()).toMatchObject({ credits: { balance: '0' }, limits: { usedPct: 29 } });
    vi.setSystemTime(reset);
    for (const view of views()) {
        expect(view).not.toContain('71%');
        expect(view).not.toMatch(/<progress|%|data-login/);
    }
    expect(meter().limits.usedPct).toBeUndefined();
    expect(meter().credits.balance).toBe('0');
    s.quota!.i = { ...s.quota!.i, error: 'offline' };
    for (const view of views()) {
        expect(view).not.toMatch(/<progress|%|data-login/);
        expect(view).not.toContain('71%');
    }
    expect(views()[3]).toContain(tr('delivery.queryError'));
    expect(meter().credits.balance).toBeUndefined();
    s.quota!.i = normalizeQuota('i', 'codex-read', read(0, reset + 3600000));
    vi.setSystemTime(reset + quotaLifetime - 1);
    for (const view of views()) expect(view).toContain('100%');
    vi.setSystemTime(reset + quotaLifetime);
    for (const view of views()) {
        expect(view).toContain('100%');
        expect(view).not.toContain('data-login');
    }
    expect(meter().credits.state).toBe('stale');
});
test('wrong island, home, provider, nested source and failed reads never lend a warning or credit', async () => {
    const { s, island, views, meter } = sample();
    const q = normalizeQuota('i', 'codex-read', read(98));
    s.quota!.i = q;
    expect(islandQuota(s, { ...island, home: 'other' })).toBeUndefined();
    for (const change of [
        { island: 'other' },
        { provider: 'claude' },
        { source: 'claude-event' },
        { source: undefined },
        { error: 'offline' },
        {
            windowReadings: { primary: { source: 'claude-event', observedAt: now } },
            credits: { ...q.credits, source: 'agy-usage' },
        },
        { observedAt: now + 1, credits: { ...q.credits, observedAt: now + 1 } },
    ]) {
        s.quota!.i = { ...q, ...change } as Quota;
        for (const view of views()) {
            expect(view).not.toContain('q95');
            if ('error' in change) expect(view).toContain('2%');
            else expect(view).not.toContain('2%');
        }
        expect(meter().limits.usedPct).toBeUndefined();
        expect(meter().credits.balance).toBeUndefined();
        expect(views().join('')).not.toContain(tr('chat.confirmBeforeSending'));
    }
});
test('Codex alias and sparse reset cannot renew an expired window or resurrect a warning', async () => {
    const { s, views, meter } = sample();
    const q = normalizeQuota('i', 'codex-read', {
        ...read(98),
        rateLimitsByLimitId: { other: { primary: { usedPercent: 110 } } },
    });
    vi.setSystemTime(reset);
    s.quota!.i = normalizeQuota(
        'i',
        'codex-updated',
        { rateLimits: { primary: { resetsAt: (reset + 3600000) / 1000 } } },
        q,
    );
    expect(meter().limits.state).toBe('stale');
    for (const view of views()) expect(view).not.toMatch(/2%|0%|q95/);
    expect(views().join('')).not.toContain(tr('chat.confirmBeforeSending'));
});
test('Claude: shared, selected and other family never merge; stale, failed and absent defaults do not guess', async () => {
    const { s, island, views } = sample('claude');
    s.quota!.i = normalizeQuota('i', 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: 29 },
            seven_day_opus: { utilization: 57 },
            seven_day_sonnet: { utilization: 100 },
        },
    });
    s.models.i = [{ model: 'claude-opus', efforts: [], default: true }];
    expect(views()[1]).not.toContain('71%');
    expect(views()[3]).toContain('71%');
    for (const view of views()) {
        expect(view).toContain('43%');
        expect(view).not.toMatch(/0%|q95/);
    }
    expect(views().join('')).not.toContain(tr('chat.confirmBeforeSending'));
    for (const status of [{ at: now, failed: true }, { at: now - catalogLifetime }]) {
        s.modelStatus = { i: status };
        for (const view of views()) {
            expect(view).toContain('71%');
            expect(view).not.toMatch(/43%|0%/);
        }
    }
    s.models.i = [];
    for (const view of views()) expect(view).not.toMatch(/43%|0%/);
    island.model = 'claude-sonnet';
    for (const view of views()) expect(view).toContain('0%');
    const target = { island, model: 'claude-opus' };
    expect(render(h(UsagePage, { s, target }))).not.toContain('0%');
    expect(render(h(IslandQuotaButton, { s, ...target, open: () => {} }))).toContain('43%');
});
test('Qoder without an account source has no balance, timer, refresh, percentage or inferred limit', async () => {
    const { s, views, meter } = sample('qoder');
    for (const view of views()) expect(view).not.toMatch(/<progress|%|data-login/);
    s.quota!.i = normalizeQuota('i', 'agy-usage', [
        { name: 'other', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0 }] },
    ]);
    for (const view of views()) {
        expect(view).not.toContain('account-credits');
        expect(view).not.toMatch(/100%|quota-refresh|quota-timers|q95/);
    }
    expect(views()[3]).toContain(tr('r61Meter.notConnected'));
    expect(meter()).toMatchObject({ credits: { state: 'unknown' }, limits: { state: 'unknown' }, total: {} });
    const service = open();
    const i = {
        ...service.db.settings.islands[0],
        id: uuid(),
        provider: 'acp' as const,
        preset: 'qoder',
        args: ['--acp'],
    };
    service.db.settings.islands.push(i);
    const probe = vi.spyOn(agy, 'readAgy').mockRejectedValue(Error('unexpected'));
    service.limits.update(i.id, 'agy-usage', []);
    await service.limits.manualRefresh(i.id);
    expect(probe).not.toHaveBeenCalled();
    expect(service.limits.values[i.id]).toBeUndefined();
    expect(service.limits.held(i.id)).toBe(false);
});
test('an explicit refusal is not a percentage, and a missing window is not zero', () => {
    const { s, views } = sample();
    s.quota!.i = normalizeQuota('i', 'turn-limit', { provider: 'codex' });
    expect(views()[3]).toContain(tr('relay.quotaExhausted'));
    for (const view of views()) {
        expect(view).not.toContain('<progress');
        expect(view).not.toContain('%');
    }
    s.quota!.i = normalizeQuota('i', 'codex-read', { ordinaryUsageAllowed: null });
    for (const view of views()) {
        expect(view).not.toContain(tr('relay.quotaExhausted'));
        expect(view).not.toContain(tr('evidence.unknown'));
        expect(view).not.toContain('0%');
    }
});
function open(dir = tempDir(path.resolve('.cache/test/r3-meter-'))) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    opened.add(s);
    const id = db.settings.islands[0].id;
    s.models[id] = [{ model: 'fixture', default: true, efforts: ['high'] }];
    return s;
}
test('read failure, retry, reset boundary, restart and wrong-key storage', async () => {
    const s = open();
    const id = s.db.settings.islands[0].id;
    const probe = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
        s.limits.update(id, 'codex-read', read(Date.now() === now ? 98 : 0, Date.now() + 60000));
    });
    await s.limits.refresh(id);
    expect(s.monitor.box.items.some(i => i.kind === 'quota' && i.state === 'open')).toBe(true);
    vi.setSystemTime(reset);
    await s.limits.tick(reset);
    expect(s.monitor.box.items.some(i => i.kind === 'quota' && i.state === 'open')).toBe(false);
    probe.mockRejectedValueOnce(Error('offline'));
    const failed = await s.limits.refresh(id);
    expect(quotaMeter(failed).limits.state).toBe('failed');
    expect(quotaMeter(await s.limits.refresh(id)).limits.usedPct).toBe(0);
    expect(probe).toHaveBeenCalledTimes(3);
    const dir = s.db.root;
    const t = s.create(s.project(dir), id);
    const turn = uuid();
    s.db.add(t, turn, 'turn.started', {});
    s.db.add(t, turn, 'context', { used: 700, size: 1000 });
    for (const input of [20, 27, 27])
        s.db.add(t, turn, 'usage', { scope: 'final', source: 'cli-final', input });
    s.db.add(t, turn, 'turn.ended', { status: 'completed' });
    s.close();
    const next = open(dir);
    expect(threadMeter(next.db.logs[t], await next.limits.refresh(id))).toMatchObject({
        context: { used: 700, size: 1000 },
        total: { input: 27 },
        limits: { usedPct: 0 },
        credits: { balance: '0' },
    });
    expect(probe).toHaveBeenCalledTimes(3);
    next.close();
    const other = normalizeQuota('other', 'codex-read', read(100, reset + 60000, false));
    fs.writeFileSync(
        path.join(dir, 'quota.json'),
        JSON.stringify({ [id]: { ...other, awaitingRead: true } }),
    );
    const again = open(dir);
    expect(again.limits.values[id]).toBeUndefined();
    expect(again.limits.held(id)).toBe(false);
    again.limits.update(id, 'turn-limit', { provider: 'claude' });
    expect(again.limits.values[id]).toBeUndefined();
});
test.each(['cached', 'failed', 'passive', 'expired', 'fresh'] as const)(
    'manual refresh after a real pause: %s',
    async mode => {
        const s = open();
        const id = s.db.settings.islands[0].id;
        const t = s.create(s.project(s.db.root), id);
        const send = vi.spyOn(Codex.prototype, 'send').mockResolvedValue(undefined);
        s.send(t, 'test', s.thread(t).options);
        s.active.get(t)!.n.end('limit');
        vi.setSystemTime(reset);
        vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
            if (mode === 'failed') throw Error('offline');
            if (mode === 'cached') return;
            s.limits.update(
                id,
                mode === 'passive' ? 'codex-updated' : 'codex-read',
                read(0, mode === 'expired' ? reset : reset + 3600000),
            );
        });
        await s.limits.manualRefresh(id);
        expect(send).toHaveBeenCalledTimes(2);
        expect(s.db.logs[t].filter(e => e.data.auto === 'resume')).toHaveLength(1);
        s.active.get(t)!.n.end('limit');
        await s.limits.manualRefresh(id);
        expect(send).toHaveBeenCalledTimes(2);
        expect(s.limits.waiting(s.thread(t))).toBe(true);
    },
);
test.each(['ordinary', 'complete', 'disabled', 'stopped', 'inherited-off', 'opt-in', 'opt-out'] as const)(
    'refresh only honors an existing eligible pause and its actual preference: %s',
    async mode => {
        const s = open();
        const id = s.db.settings.islands[0].id;
        const t = s.create(s.project(s.db.root), id);
        const send = vi.spyOn(Codex.prototype, 'send').mockResolvedValue(undefined);
        vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
            s.limits.update(id, 'codex-read', { ordinaryUsageAllowed: null });
        });
        if (mode !== 'ordinary') {
            s.send(t, 'test', s.thread(t).options);
            s.active
                .get(t)!
                .n.end(mode === 'complete' ? 'completed' : mode === 'stopped' ? 'interrupted' : 'limit');
        }
        if (mode === 'inherited-off' || mode === 'opt-in') s.db.settings.quota!.autoResume = false;
        if (mode === 'opt-in' || mode === 'opt-out') s.resume(t, { auto: mode === 'opt-in' });
        if (mode === 'disabled') s.resume(t, { auto: false });
        send.mockClear();
        await Promise.all([s.limits.manualRefresh(id), s.limits.manualRefresh(id)]);
        expect(send).toHaveBeenCalledTimes(mode === 'opt-in' ? 1 : 0);
    },
);
test.each(['fresh', 'stale', 'failed'] as const)(
    'one due reservation, one active read, no repeated dispatch: %s',
    async mode => {
        const s = open();
        const id = s.db.settings.islands[0].id;
        const project = s.project(s.db.root);
        const send = vi.spyOn(Codex.prototype, 'send').mockResolvedValue(undefined);
        const task = s.taskCommand({ op: 'create', project, title: 'test', goal: 'test' }) as string;
        const a = { ...fresh(id), title: 'test', brief: 'test' };
        s.taskCommand({ op: 'draft', task, assignments: [a] });
        s.taskCommand({ op: 'approve', task });
        const first = [...s.active.values()][0];
        await s.quota(id, { timedResume: true });
        s.limits.update(id, 'codex-read', read(100, reset, false));
        first.n.end('limit');
        const due = reset + 60000;
        expect(first.thread.resetOnce).toMatchObject({ at: due, state: 'armed' });
        const probe = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
            if (mode === 'failed') throw Error('offline');
            s.limits.update(id, 'codex-read', read(0, due + 3600000));
            if (mode === 'stale') vi.setSystemTime(due + quotaLifetime);
        });
        vi.setSystemTime(reset);
        await s.limits.tick(reset);
        expect(probe).not.toHaveBeenCalled();
        expect(s.limits.held(id)).toBe(true);
        vi.setSystemTime(due);
        await Promise.all([s.limits.tick(due), s.limits.tick(due)]);
        await s.limits.tick(Date.now());
        expect(probe).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledTimes(2);
        expect(first.thread.resetOnce).toBeUndefined();
    },
);

test.each(['expired', 'missing', 'renewed'] as const)(
    'Antigravity: only a new cycle for this family releases the waiting job (%s)',
    async mode => {
        const s = open();
        const i: Island = {
            ...s.db.settings.islands[0],
            id: uuid(),
            provider: 'acp',
            preset: 'antigravity',
            args: ['acp'],
        };
        s.db.settings.islands.push(i);
        const send = vi.spyOn(Acp.prototype, 'send').mockResolvedValue(undefined);
        const project = s.project(s.db.root);
        const model = 'gemini-4-carbon';
        const bucket = (id: string, remaining_fraction: number, at: number) => ({
            id,
            window: 'weekly',
            remaining_fraction,
            reset_time: new Date(at).toISOString(),
        });
        const later = reset + 3600000;
        const other = bucket('3p-weekly', 0, later);
        s.limits.update(i.id, 'agy-usage', [
            { name: 'pool', buckets: [bucket('gemini-weekly', 0, reset), other] },
        ]);
        const task = s.taskCommand({ op: 'create', project, title: 'test', goal: 'test' }) as string;
        s.taskCommand({
            op: 'draft',
            task,
            assignments: [{ ...fresh(i.id), title: 'test', brief: 'test', model, effort: '' }],
        });
        s.taskCommand({ op: 'approve', task });
        const probe = vi.spyOn(agy, 'readAgy').mockResolvedValue([
            {
                name: 'pool',
                buckets:
                    mode === 'missing'
                        ? [other]
                        : [other, bucket('gemini-weekly', 0.8, mode === 'expired' ? reset : later)],
            },
        ]);
        expect(send).not.toHaveBeenCalled();
        vi.setSystemTime(reset + 60000);
        await s.limits.tick(Date.now());
        await s.limits.tick(Date.now());
        expect(probe).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledOnce();
        expect(s.limits.held(i.id, model)).toBe(mode !== 'renewed');
        expect(s.limits.held(i.id, 'claude-opus')).toBe(true);
    },
);
test('Claude: an expired full window cannot block an authorized dispatch after a failed due read', async () => {
    const s = open();
    const id = s.db.settings.islands[1].id;
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const project = s.project(s.db.root);
    s.models[id] = [{ model: 'claude-opus', efforts: ['high'], default: true }];
    const update = (utilization: number, at: number) =>
        s.limits.update(id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization, resets_at: new Date(at).toISOString() } },
        });
    update(100, now);
    expect(s.limits.held(id)).toBe(false);
    update(100, reset);
    expect(s.limits.held(id)).toBe(true);
    const task = s.taskCommand({ op: 'create', project, title: 'test', goal: 'test' }) as string;
    s.taskCommand({ op: 'draft', task, assignments: [{ ...fresh(id), title: 'test', brief: 'test' }] });
    s.taskCommand({ op: 'approve', task });
    const probe = vi
        .spyOn(claude, 'readClaude')
        .mockRejectedValueOnce(Error('offline'))
        .mockImplementation(async () => update(0, reset + 3600000));
    vi.setSystemTime(reset + 60000);
    await s.limits.tick(Date.now());
    await s.limits.tick(Date.now());
    expect(s.snapshot().quotaWakeups).toHaveLength(0);
    expect(probe).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    await s.quota(id, 'refresh');
    expect(probe).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
    expect(s.limits.held(id)).toBe(false);
});
