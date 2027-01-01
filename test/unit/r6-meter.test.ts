import fs from 'node:fs';
import path from 'node:path';
import { Children, isValidElement, type ReactNode, createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Wire } from '../../src/main/providers/wire';
import { Acp } from '../../src/main/providers/acp';
import * as agy from '../../src/main/providers/agy-usage';
import * as claude from '../../src/main/providers/claude';
import { Normalizer } from '../../src/main/providers/normalize';
import { IslandQuotaButton, UsagePage, QuotaNav } from '../../src/renderer/quota';
import { projectScene } from '../../src/renderer/islands/model';
import { normalizeQuota, quotaMeter, quotaLifetime, stamp } from '../../src/shared/quota';
import { fresh } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const opened = new Set<Service>();
const start = Date.parse('2026-12-28T02:00:00Z'),
    reset = start + 120000,
    due = reset + 60000,
    later = due + 3600000;
const iso = (at: number) => new Date(at).toISOString();
const usage = (utilization = 12) => ({
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization, resets_at: iso(later) }, seven_day: { utilization: 26 } },
});
const bucket = (id: string, remaining_fraction: number, at = later) => ({
    id,
    window: id.endsWith('weekly') ? 'weekly' : '5h',
    remaining_fraction,
    reset_time: iso(at),
});
const pool = (...buckets: unknown[]) => [{ name: 'Pool', buckets }];
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});
function setup(acp = false) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const dir = tempDir(path.resolve('.cache/test/r6-meter-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    function open() {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        opened.add(s);
        return s;
    }
    const s = open();
    const other = {
        ...s.db.settings.islands[0],
        id: uuid(),
        provider: 'acp' as const,
        preset: 'antigravity',
        args: ['acp'],
        model: 'gemini-4-carbon',
        name: 'Pool',
    };
    if (acp) {
        s.db.settings.islands.push(other);
        s.db.configure(s.db.settings);
    }
    const i = acp ? other : s.db.settings.islands.find(x => x.provider === 'claude')!,
        id = i.id;
    const model = acp ? other.model : 'claude-opus';
    s.models[id] = [{ model, efforts: acp ? [] : ['high'], default: true }];
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const dispatch = vi.spyOn(Acp.prototype, 'send').mockResolvedValue(undefined);
    function enqueue() {
        const task = s.taskCommand({
            op: 'create',
            project: s.project(dir),
            title: 'test',
            goal: 'test',
        }) as string;
        s.taskCommand({
            op: 'draft',
            task,
            assignments: [{ ...fresh(id), title: 'work', brief: 'work', model, effort: acp ? '' : 'high' }],
        });
        s.taskCommand({ op: 'approve', task });
        return s.tasks.task(task);
    }
    const detail = (service = s) =>
        render(h(UsagePage, { s: service.snapshot() }))
            .split('<article')
            .find(x => x.includes('>' + i.name + '</h2>'))!
            .split('</article>')[0];
    const card = (service = s) => detail(service).split('data-testid="quota-details"')[0];
    const compact = () => [
        render(h(QuotaNav, { s: s.snapshot(), open: () => {} })),
        render(h(IslandQuotaButton, { s: s.snapshot(), island: i, open: () => {} })),
    ];
    const mcp = (target = model) => s.collab['quotaSnapshot'](i, target);
    const refresh = () => s.quota(id, 'refresh');
    return { s, i, id, model, send, dispatch, enqueue, open, detail, card, compact, mcp, refresh };
}

test('single island button and fake wire: event, empty get_usage, wrapped reading, then canonical zero; no prompt', async () => {
    const { detail, s, i, id, card, compact, send, mcp } = setup();
    // Capture the actual one-island handler. Only the desktop IPC bridge is replaced.
    function refresh() {
        const quota = vi.fn(s.quota.bind(s));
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
            const snap = s.snapshot();
            const page = UsagePage({ s: { ...snap, settings: { ...snap.settings, islands: [i] } } });
            inspect(page);
            return page;
        }
        render(h(Capture));
        click();
        expect(quota.mock.calls).toEqual([[id, 'refresh']]);
        return quota.mock.results[0].value;
    }
    const file = path.join(s.db.root, 'fake-quota.json');
    function reply(getUsage: unknown) {
        fs.writeFileSync(file, JSON.stringify({ claude: { getUsage } }));
    }
    s.hooks.quota!(id, 'claude-event', {
        status: 'allowed',
        unifiedWindows: { five_hour: { utilization: 0.375, resetsAt: reset / 1000 } },
    });
    expect(card()).toContain('62.5%');
    expect(card()).not.toContain(tr('r6Meter.noResume'));
    vi.setSystemTime(start + 30000);
    reply({ rate_limits_available: true, rate_limits: {} });
    await refresh();
    expect(card()).toContain('62.5%');
    expect(s.limits.values[id].claudeHistory?.[0]).toMatchObject({ usedPct: 37.5, observedAt: start });
    expect(card()).toContain(iso(start));
    expect(detail()).toContain(stamp(Date.now()));
    expect(card()).toContain('<progress');
    expect(mcp()).toMatchObject({ known: false, source: null, observedAt: null, query: { reason: 'empty' } });
    vi.setSystemTime(start + 60000);
    reply({ response: { ...usage(46), session_usage: 'PRIVATE', behaviors: 'PRIVATE' } });
    await refresh();
    for (const view of [card(), ...compact()]) expect(view).toContain('54%');
    expect(mcp()).toMatchObject({ query: { reason: 'partial' } });
    expect(mcp()).toMatchObject({ known: true, allowed: null, observedAt: Date.now() });
    expect(JSON.stringify(s.limits.values[id])).not.toContain('PRIVATE');
    vi.setSystemTime(start + 90000);
    reply(usage(0));
    await refresh();
    expect(card()).toContain('74%');
    expect(detail()).toContain('100%');
    expect(card()).not.toContain('54%');
    expect(mcp()).toMatchObject({ known: true, allowed: true, query: { result: 'confirmed' } });
    expect(send).not.toHaveBeenCalled();
});

test.each([
    [{ usage: usage(0.5) }, 0.5],
    [
        {
            rateLimitsAvailable: true,
            rateLimits: { fiveHour: { utilizationPrecise: 37.1, resetsAt: iso(later) } },
        },
        37.1,
    ],
    [
        {
            rate_limits_available: true,
            rate_limits: {
                five_hour: {},
                limits: [{ kind: 'session', group: 'session', is_active: true, percent_precise: 48.5 }],
            },
        },
        48.5,
    ],
    [
        {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 5, resets_at: '2026-12-28T12:00:00+0800' } },
        },
        5,
    ],
] as const)('compatibility readings do not lift a hold %#', async (raw, pct) => {
    const { s, id, refresh, send, enqueue } = setup();
    s.limits.update(id, 'claude-event', { status: 'rejected', resetsAt: reset / 1000 });
    enqueue();
    vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) =>
        hooks.quota!(i.id, 'claude-usage', raw),
    );
    await refresh();
    expect(
        quotaMeter(s.limits.values[id]).limits.windows.find(w => w.id === 'five_hour' && w.current)?.usedPct,
    ).toBe(pct);
    expect(s.limits.held(id)).toBe(true);
    expect(send).not.toHaveBeenCalled();
});
test.each([
    { rate_limits_available: false, usage: usage() },
    { rate_limits_available: null, data: usage() },
    { subtype: 'error', response: usage() },
    {
        rate_limits_available: true,
        rate_limits: { five_hour: { utilization: 12, resets_at: '2027-02-30T00:00:00Z' } },
    },
    {
        rate_limits_available: true,
        rate_limits: { five_hour: { utilization: 12, resets_at: '2027-01-01T00:00:00' } },
    },
    { session_usage: usage(), behaviors: usage() },
])('no ambiguous or invalid readings %#', raw => {
    const q = normalizeQuota('i', 'claude-usage', raw, undefined, start);
    expect(q.allowed).toBeNull();
    expect(q.windows).toEqual([]);
});
test('a partial rate event uses ratios, skips nulls, never records private fields', () => {
    const { s, id, card } = setup();
    const out: any[] = [];
    const n = new Normalizer((k, d) => out.push([k, d]), id);
    const info = {
        status: 'allowed',
        unified_windows: {
            five_hour: { utilization: 0.375, resets_at: reset / 1000 },
            seven_day: null,
            PRIVATE: { utilization: 1 },
        },
    };
    n.claude({ type: 'rate_limit_event', rate_limit_info: info });
    n.claude({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: null } } });
    n.claude({ type: 'rate_limit_event' });
    expect(out[0][1].windows).toEqual([{ name: 'five_hour', usedPct: 37.5, resetsAt: reset / 1000 }]);
    expect(JSON.stringify(out)).not.toContain('PRIVATE');
    s.hooks.quota!(id, 'claude-event', info);
    expect(card()).toContain('62.5%');
    expect(s.limits.confirmed(id, s.limits.values[id])).toBe(false);
});
test('late exception cannot hide a more recent event or persist raw errors', async () => {
    const { s, id, card, refresh, mcp } = setup();
    vi.spyOn(claude, 'readClaude').mockImplementation(async () => {
        s.limits.update(id, 'claude-event', {
            status: 'allowed',
            unifiedWindows: { five_hour: { utilization: 0.84 } },
        });
        vi.setSystemTime(start + 2000);
        throw Error('PRIVATE');
    });
    await refresh();
    expect(card()).toContain('<progress');
    expect(mcp()).toMatchObject({
        known: true,
        source: 'claude-event',
        query: { result: 'failed', at: start + 2000 },
    });
    expect(fs.readFileSync(path.join(s.db.root, 'quota.json'), 'utf8')).not.toContain('PRIVATE');
});
test('no borrowing history across a changed home or island', async () => {
    const { s, id, card, open, refresh } = setup();
    s.limits.update(id, 'claude-usage', usage(79));
    const cfg = structuredClone(s.db.settings);
    cfg.islands.find(x => x.id === id)!.home = path.join(s.db.root, 'profile');
    s.settings(cfg);
    vi.spyOn(claude, 'readClaude').mockRejectedValue(Error('PRIVATE'));
    await refresh();
    expect(card()).not.toMatch(/79%|PRIVATE/);
    expect(normalizeQuota('different', 'claude-usage', {}, s.limits.values[id]).claudeHistory).toEqual([]);
    s.close();
    expect(card(open())).not.toMatch(/79%|PRIVATE/);
});

test.each(['empty', 'stale', 'missing', 'invalid', 'duplicate', 'fresh'] as const)(
    'Antigravity due + manual, same-family week %s',
    async mode => {
        const { detail, s, id, model, dispatch, enqueue, refresh, mcp, card, open } = setup(true);
        const week = bucket('gemini-weekly', 0.7);
        const sibling = bucket('3p-weekly', 0.66);
        s.limits.update(id, 'agy-usage', pool(bucket('gemini-5h', 0, reset), week, sibling));
        enqueue();
        const rows =
            mode === 'empty'
                ? []
                : pool(
                      bucket('gemini-5h', 0.8),
                      sibling,
                      ...(mode === 'missing'
                          ? []
                          : mode === 'duplicate'
                            ? [week, { ...week, remaining_fraction: 0.1 }]
                            : [
                                  mode === 'stale'
                                      ? bucket('gemini-weekly', 0.8, reset)
                                      : mode === 'invalid'
                                        ? { ...week, remaining_fraction: -1 }
                                        : week,
                              ]),
                  );
        const read = vi.spyOn(agy, 'readAgy').mockResolvedValue(rows);
        vi.setSystemTime(due);
        await Promise.all([s.limits.tick(due), refresh()]);
        await s.limits.tick(due + 1);
        expect(read).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledOnce();
        expect(s.limits.held(id, model)).toBe(mode !== 'fresh');
        expect(mcp()).toMatchObject({ query: { at: due }, allowed: null });
        expect(detail()).toContain(stamp(due));
        if (mode === 'empty') {
            expect(mcp()).toMatchObject({ observedAt: null, windows: [], known: false });
            expect(card()).toContain('70%');
            expect(card()).toContain(iso(start));
            expect(card()).not.toContain('>0%<');
            s.close();
            const next = open();
            await next.limits.tick(due + 100);
            expect(detail(next)).toContain(stamp(due));
            expect(next.limits.held(id, model)).toBe(true);
            expect(read).toHaveBeenCalledOnce();
        } else if (mode !== 'fresh') {
            read.mockResolvedValue(pool(bucket('gemini-5h', 0.7), week, sibling));
            await refresh();
            await refresh();
            expect(dispatch).toHaveBeenCalledOnce();
        }
    },
);
test('a late agy success cannot clear a newer turn refusal', async () => {
    const { s, id, model, refresh, dispatch, enqueue, card } = setup(true);
    vi.spyOn(agy, 'readAgy').mockImplementation(async () => {
        s.limits.update(id, 'turn-limit', { provider: 'acp', model });
        enqueue();
        return pool(bucket('gemini-5h', 0.6));
    });
    await refresh();
    expect(dispatch).not.toHaveBeenCalled();
    expect(s.limits.held(id, model)).toBe(true);
    expect(s.limits.values[id].agyQuery?.reason).toBe('superseded');
    expect(card()).not.toContain('<progress');
});
test('Antigravity expiry is per window and per family across views and reopen', async () => {
    const { s, id, i, card, compact, open, mcp } = setup(true);
    const read = vi.spyOn(agy, 'readAgy').mockResolvedValue([]);
    s.limits.update(
        id,
        'agy-usage',
        pool(bucket('gemini-5h', 0.01, reset), bucket('gemini-weekly', 1), bucket('3p-weekly', 0.5)),
    );
    const scene = () => projectScene(s.snapshot(), Date.now(), start);
    const band = () => scene().actors.find(x => x.island.id === i.id)!.band;
    expect(band()).toBe('red');
    expect(scene().next).toBeLessThanOrEqual(reset);
    vi.setSystemTime(reset);
    expect(band()).toBe('normal');
    for (const view of compact()) {
        expect(view).not.toContain('99%');
        expect(view).toContain('100%');
    }
    expect(card()).toContain('100%');
    expect(card()).not.toContain(tr('r5Meter.history'));
    expect(card()).not.toContain('50%');
    expect(mcp().windows.map(w => w.id)).toEqual(['gemini-weekly']);
    expect(mcp('claude-opus')).toMatchObject({ usedPct: 50 });
    vi.setSystemTime(start + quotaLifetime);
    expect(mcp()).toMatchObject({ known: false, observedAt: null, source: null, windows: [] });
    expect(mcp().groups.every(g => !g.windows.length)).toBe(true);
    s.close();
    const next = open();
    expect(card(next)).toContain('100%');
    expect(card(next)).toContain(iso(start));
    await next.limits.tick(Date.now());
    expect(read).not.toHaveBeenCalled();
});
test('exception after agy success keeps only history and a separate attempt time', async () => {
    const { s, id, card, detail, mcp, refresh } = setup(true);
    s.limits.update(id, 'agy-usage', pool(bucket('gemini-5h', 0.27)));
    vi.setSystemTime(start + 40000);
    vi.spyOn(agy, 'readAgy').mockRejectedValue(Error('PRIVATE'));
    await refresh();
    expect(detail()).toContain(tr('delivery.queryError'));
    expect(card()).toContain('27%');
    expect(card()).toContain(iso(start));
    expect(detail()).not.toContain('PRIVATE');
    expect(mcp()).toMatchObject({
        known: false,
        observedAt: null,
        query: { result: 'failed', at: Date.now() },
    });
});

test('flattened success from the control channel is display-only, and no user message is probed', async () => {
    const { refresh, mcp, card, send } = setup();
    const ask = vi
        .spyOn(Wire.prototype, 'ask')
        .mockResolvedValueOnce({ response: {} })
        .mockResolvedValueOnce({ subtype: 'success', ...usage(34) });
    await refresh();
    expect(ask.mock.calls.map(([, p]) => p.request.subtype)).toEqual(['initialize', 'get_usage']);
    expect(card()).toContain('66%');
    expect(mcp()).toMatchObject({ known: true, allowed: null, query: { reason: 'partial' } });
    expect(send).not.toHaveBeenCalled();
});
test('an empty passive packet cannot erase or re-date a valid event', () => {
    const { s, id, card, mcp } = setup();
    s.limits.update(id, 'claude-event', {
        status: 'allowed',
        rateLimitType: 'five_hour',
        utilization: 0.4,
        resetsAt: reset / 1000,
    });
    vi.setSystemTime(start + 60000);
    s.limits.update(id, 'claude-event', { status: 'allowed', unifiedWindows: { five_hour: null } });
    expect(mcp()).toMatchObject({ observedAt: start, known: true, allowed: null });
    expect(card()).toContain('60%');
    vi.setSystemTime(reset);
    expect(mcp()).toMatchObject({ observedAt: null, known: false });
    expect(card()).not.toContain('<progress');
});
test('the fixture agy command returns independent fractions, then past resets are not auto-extended', async () => {
    const { refresh, card, detail, mcp, dispatch } = setup(true);
    vi.setSystemTime(Date.parse('2026-12-07T13:00:00Z'));
    await refresh();
    expect(card()).toContain('79.2%');
    expect(detail()).toContain('99.9%');
    expect(mcp('claude-opus')).toMatchObject({ known: true, usedPct: 100 });
    vi.setSystemTime(start);
    await refresh();
    expect(card()).not.toContain('%');
    expect(card()).not.toContain(tr('r5Meter.history'));
    expect(card()).not.toContain('<progress');
    expect(mcp()).toMatchObject({ known: false, observedAt: null, query: { at: start, reason: 'reset' } });
    expect(dispatch).not.toHaveBeenCalled();
});
test.each(['close', 'stop', 'cancel'] as const)('agy success during %s cannot dispatch', async mode => {
    const { s, id, enqueue, dispatch } = setup(true);
    s.limits.update(id, 'agy-usage', pool(bucket('gemini-5h', 0, reset)));
    const t = enqueue();
    let reply!: () => void;
    const read = vi.spyOn(agy, 'readAgy').mockImplementation(
        () =>
            new Promise(resolve => {
                reply = () => resolve(pool(bucket('gemini-5h', 1)));
            }),
    );
    vi.setSystemTime(due);
    const pending = s.limits.tick(due);
    if (mode === 'close') s.close();
    else if (mode === 'stop') await s.taskCommand({ op: 'halt', task: t.id });
    else await s.quota(id, { cancelAt: due });
    reply();
    await pending;
    if (!s.closing) {
        s.tasks.advance(t);
        await s.limits.tick(due + 60000);
    }
    expect(read).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
});
test('a released row outlives refresh TTL, but not a new hold for its own family', () => {
    const { s, id, model } = setup(true);
    const a = { ...fresh(id), id: 'row', task: 'task', model, attempts: [] };
    s.db.quotaChecks[id] = { released: ['row'] };
    s.limits.update(id, 'agy-usage', pool(bucket('gemini-5h', 1, reset), bucket('3p-weekly', 0.8)));
    expect(s.limits.wakeup.released(a)).toBe(true);
    vi.setSystemTime(reset);
    expect(s.limits.wakeup.released(a)).toBe(true);
    s.limits.update(id, 'agy-usage', pool(bucket('gemini-5h', 0), bucket('3p-weekly', 0.8)));
    expect(s.limits.wakeup.released(a)).toBe(false);
});
test('foreign profile replies are ignored, including exceptions', async () => {
    const { s, id, model, refresh } = setup(true);
    vi.spyOn(agy, 'readAgy').mockImplementation(async () => {
        s.island(id).home = path.join(s.db.root, 'new');
        return pool(bucket('gemini-5h', 1));
    });
    await expect(refresh()).rejects.toThrow();
    expect(s.limits.values[id]).toBeUndefined();
    expect(s.limits.held(id, model)).toBe(false);
});

test('a later turn limit cannot bypass an agy verification pause', async () => {
    const { s, id, model, refresh, detail } = setup(true);
    const read = vi.spyOn(agy, 'readAgy').mockImplementation(async () => {
        s.limits.update(id, 'turn-limit', { provider: 'acp', model });
        throw agy.agyFailure('HTTP 403', '', 'exit');
    });
    await refresh();
    expect(s.limits.values[id].autoPaused).toBe(true);
    expect(detail()).toContain(tr('polish.agyVerify'));
    await s.limits.refresh(id, true);
    expect(read).toHaveBeenCalledOnce();
    expect(s.limits.held(id, model)).toBe(true);
});
