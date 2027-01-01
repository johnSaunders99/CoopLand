import fs from 'node:fs';
import path from 'node:path';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import * as claude from '../../src/main/providers/claude';
import { UsagePage, QuotaNav } from '../../src/renderer/quota';
import { normalizeQuota, quotaMeter, quotaLifetime, stamp } from '../../src/shared/quota';
import { fresh } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const opened = new Set<Service>();
const start = Date.parse('2026-12-28T02:00:00Z'),
    reset = start + 120000,
    due = reset + 60000;
const usage = (utilization = 12) => ({
    rate_limits_available: true,
    rate_limits: {
        five_hour: { utilization, resets_at: new Date(due + 3600000).toISOString() },
        seven_day: { utilization: 26 },
    },
});
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const dir = tempDir(path.resolve('.cache/test/r5-meter-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    function open() {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        opened.add(s);
        return s;
    }
    const s = open(),
        i = s.db.settings.islands.find(x => x.provider === 'claude')!,
        id = i.id;
    s.models[id] = [{ model: 'claude-opus', efforts: ['high'], default: true }];
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const read = vi
        .spyOn(claude, 'readClaude')
        .mockImplementation(async (i, _, h) => h.quota!(i.id, 'claude-usage', usage()));
    const event = (full = false) =>
        s.hooks.quota!(id, 'claude-event', {
            status: full ? 'rejected' : 'allowed',
            unifiedWindows: {
                five_hour: { utilization: full ? 1 : 0.375, resetsAt: reset / 1000 },
                seven_day: { utilization: 0.61, resetsAt: (due + 86400000) / 1000 },
            },
        });
    function enqueue() {
        const project = s.project(dir);
        const task = s.taskCommand({ op: 'create', project, title: 'test', goal: 'test' }) as string;
        s.taskCommand({ op: 'draft', task, assignments: [{ ...fresh(id), title: 'work', brief: 'work' }] });
        s.taskCommand({ op: 'approve', task });
        return s.tasks.task(task);
    }
    const detail = (service = s) =>
        renderToStaticMarkup(createElement(UsagePage, { s: service.snapshot() }))
            .split('<article')
            .find(x => x.includes(i.name))!
            .split('</article>')[0];
    const card = (service = s) => detail(service).split('data-testid="quota-details"')[0];
    // Capture the real button handler while React renders the page. Only IPC is stubbed.
    const click = () => {
        const quota = vi.fn(s.quota.bind(s));
        vi.stubGlobal('window', { coop: { quota } });
        let press!: () => void;
        function inspect(node: ReactNode) {
            Children.forEach(node, child => {
                if (!isValidElement(child)) return;
                if (child.props['data-testid'] === 'quota-refresh') press = child.props.onClick;
                else inspect(child.props.children);
            });
        }
        function Capture() {
            const snap = s.snapshot();
            const page = UsagePage({ s: { ...snap, settings: { ...snap.settings, islands: [i] } } });
            inspect(page);
            return page;
        }
        renderToStaticMarkup(createElement(Capture));
        press();
        expect(quota.mock.calls).toEqual([[id, 'refresh']]);
        return quota.mock.results[0].value as Promise<void>;
    };
    return { s, i, id, read, send, event, open, detail, card, click, enqueue };
}
const missing = [
    ['missing', undefined],
    ['empty', {}],
    ['flag', { rate_limits_available: true }],
    ['empty windows', { rate_limits_available: true, rate_limits: {} }],
    ['unknown', { rate_limits_available: true, rate_limits: { unexpected: { utilization: 4 } } }],
    ['unavailable', { ...usage(), rate_limits_available: false }],
    ['exception', Error('offline')],
] as const;
for (const scheduled of [false, true]) {
    test.each(missing)(
        'single island ' + (scheduled ? 'due collision' : 'manual') + ': %s',
        async (_, reply) => {
            const { detail, s, id, event, read, send, enqueue, click, card } = setup();
            event(scheduled);
            if (scheduled) enqueue();
            const value = scheduled ? '0%' : '39%';
            expect(card()).toContain(tr('meter.left', { value }));
            expect(detail()).toContain(scheduled ? '0%' : '62.5%');
            vi.setSystemTime(scheduled ? due : start + 60000);
            read.mockImplementationOnce(async (i, _, h) => {
                if (reply instanceof Error) throw reply;
                h.quota!(i.id, 'claude-usage', reply);
            });
            await Promise.all([click(), s.limits.tick(Date.now())]);
            await s.limits.tick(Date.now());
            expect(read).toHaveBeenCalledOnce();
            expect(send).toHaveBeenCalledTimes(scheduled ? 1 : 0);
            const q = s.limits.values[id];
            expect(q.allowed).toBeNull();
            expect(s.collab['quotaSnapshot'](s.island(id), 'claude-opus')).toMatchObject({
                allowed: null,
                known: false,
                observedAt: null,
                source: null,
                windows: [],
                query: { at: Date.now(), result: reply instanceof Error ? 'failed' : 'unconfirmed' },
            });
            expect(s.limits.confirmed(id, q)).toBe(false);
            expect(quotaMeter(q).limits.usedPct).toBeUndefined();
            const html = card();
            expect(q.claudeHistory?.map(w => [w.usedPct, w.source, w.observedAt])).toEqual(
                expect.arrayContaining([
                    [scheduled ? 100 : 37.5, 'claude-event', start],
                    [61, 'claude-event', start],
                ]),
            );
            expect(html).toContain('39%');
            expect(html).toContain(new Date(start).toISOString());
            expect(detail()).toContain(stamp(Date.now()));
            expect(html).toContain('<progress');
            const nav = renderToStaticMarkup(createElement(QuotaNav, { s: s.snapshot(), open: () => {} }));
            expect(nav).toContain('39%');
            expect(nav).not.toContain('q95');
            expect(s.tasks.recovery.held(id)).toBe(false);
            await click();
            expect(card()).toContain('74%');
            expect(detail()).toContain('88%');
            expect(card()).not.toContain(tr('meter.left', { value }));
            expect(s.limits.confirmed(id, s.limits.values[id])).toBe(true);
            await click();
            expect(send).toHaveBeenCalledTimes(scheduled ? 1 : 0);
        },
    );
}

test('no history, partial windows, expiry and re-open keep observations separate', async () => {
    const { s, id, event, read, open, click, card, detail } = setup();
    read.mockImplementationOnce(async (i, _, h) => h.quota!(i.id, 'claude-usage', {}));
    await click();
    expect(card()).toContain(tr('delivery.noReading'));
    expect(card()).not.toContain('0%');
    event();
    vi.setSystemTime(start + 60000);
    read.mockImplementationOnce(async (i, _, h) =>
        h.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { seven_day: { utilization: 0 } },
        }),
    );
    await click();
    expect(s.limits.values[id].allowed).toBeNull();
    expect(quotaMeter(s.limits.values[id]).limits.usedPct).toBe(0);
    expect(card()).toContain('62.5%');
    expect(detail()).toContain('100%');
    expect(card()).not.toContain('39%');
    vi.setSystemTime(start + 60000 + quotaLifetime);
    s.close();
    const next = open();
    const html = card(next);
    expect(html).not.toContain('%');
    expect(next.limits.values[id].claudeHistory?.some(w => w.observedAt === start)).toBe(true);
    expect(html).not.toContain('<progress');
    expect(quotaMeter(next.limits.values[id]).limits.usedPct).toBeUndefined();
});
test('a malformed second window cannot clear a hold or dispatch', async () => {
    const { s, id, event, enqueue, click, send, read } = setup();
    event(true);
    enqueue();
    read.mockImplementationOnce(async (i, _, h) =>
        h.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 2 }, seven_day: { utilization: '?' } },
        }),
    );
    await click();
    expect(send).not.toHaveBeenCalled();
    expect(s.limits.held(id)).toBe(true);
    expect(s.limits.values[id].allowed).toBeNull();
});
test('known limits list is display evidence only; never guess an unknown bucket', () => {
    const q = normalizeQuota('i', 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            limits: [
                { kind: 'session', group: 'session', percent_precise: 42.5, is_active: true },
                { kind: 'weekly_all', group: 'weekly', percent: 27, is_active: true },
                { kind: 'other', percent: 87, is_active: true },
            ],
        },
    });
    expect(q.windows.map(w => [w.id, w.usedPct])).toEqual([
        ['five_hour', 42.5],
        ['seven_day', 27],
    ]);
    expect(q.allowed).toBeNull();
});
test('a late usage reply cannot override a newer refusal', async () => {
    const { s, id, event, read, click, enqueue, send } = setup();
    event();
    let deliver!: () => void;
    read.mockImplementationOnce(
        (i, _, h) =>
            new Promise<void>(resolve => {
                deliver = () => {
                    h.quota!(i.id, 'claude-usage', usage());
                    resolve();
                };
            }),
    );
    const pending = click();
    event(true);
    enqueue();
    deliver();
    await pending;
    expect(s.limits.held(id)).toBe(true);
    expect(send).not.toHaveBeenCalled();
});
test('profile change forgets history, ignores callbacks after completion and never crosses providers', async () => {
    const { s, id, event, read, click, card, open } = setup();
    event();
    let late!: () => void;
    read.mockImplementationOnce(async (i, _, h) => {
        late = () => h.quota!(i.id, 'claude-usage', usage(45));
        h.quota!(i.id, 'claude-usage', {});
    });
    await click();
    const config = structuredClone(s.db.settings);
    config.islands.find(x => x.id === id)!.home = path.join(s.db.root, 'other-profile');
    s.settings(config);
    late();
    expect(s.limits.values[id]).toBeUndefined();
    expect(card()).not.toMatch(/37.5%|45%/);
    s.close();
    const next = open();
    expect(next.limits.values[id]).toBeUndefined();
    const other = normalizeQuota(id, 'codex-read', { ordinaryUsageAllowed: true });
    expect(normalizeQuota(id, 'claude-usage', {}, other).windows).toEqual([]);
});

test('manual recovery shares the read and follows the pause setting, never repeats', async () => {
    const { s, id, event, send, enqueue, click, read } = setup();
    const on = enqueue(),
        off = enqueue();
    const [a, b] = send.mock.calls.map(([r]) => r);
    event(true);
    for (const r of [a, b]) r.n.end('limit');
    s.resume(a.thread.id, { auto: true });
    s.resume(b.thread.id, { auto: false });
    vi.setSystemTime(due);
    await Promise.all([click(), click()]);
    expect(read).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0].thread.id).toBe(a.thread.id);
    expect(s.limits.waiting(b.thread)).toBe(true);
    expect(on.assignments[0].attempts).toHaveLength(2);
    expect(off.assignments[0].attempts).toHaveLength(1);
    await s.quota(id, 'refresh');
    expect(send).toHaveBeenCalledTimes(3);
});
test('an empty query spends both pre-existing reservations once even when a click joins the clock', async () => {
    const { detail, s, id, event, send, enqueue, click, read, card } = setup();
    enqueue();
    const r = send.mock.calls[0][0];
    event(true);
    r.n.end('limit');
    s.resume(r.thread.id, { resetOnce: { turn: s.limits.last(r.thread)!.turnId!, at: due } });
    enqueue();
    vi.setSystemTime(due);
    let reply!: () => void;
    read.mockImplementationOnce(
        (i, _, h) =>
            new Promise<void>(resolve => {
                reply = () => {
                    h.quota!(i.id, 'claude-usage', {});
                    resolve();
                };
            }),
    );
    const clock = s.limits.tick(due),
        manual = click();
    reply();
    await Promise.all([clock, manual]);
    await s.limits.tick(due + 60000);
    expect(read).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(3);
    expect(r.thread.resetOnce).toBeUndefined();
    expect(r.thread.resumeHold).toBeUndefined();
    expect(card()).toContain('39%');
    expect(detail()).toContain(stamp(due));
    await click();
    await click();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[1][0].thread.id).toBe(r.thread.id);
    expect(send.mock.calls[2][0].thread.id).not.toBe(r.thread.id);
    expect(s.limits.held(id)).toBe(false);
});
test('a late response still reports this check and cannot replace a newer event', async () => {
    const { detail, s, id, event, read, click, card } = setup();
    read.mockImplementationOnce(async (i, _, h) => {
        event();
        vi.setSystemTime(start + 30000);
        h.quota!(i.id, 'claude-usage', usage(81));
    });
    await click();
    const html = card();
    expect(html).toContain('39%');
    expect(detail()).toContain('62.5%');
    expect(html).not.toContain('19%');
    expect(html).not.toContain(tr('r5Meter.unconfirmed'));
    expect(detail()).toContain(stamp(start + 30000));
    expect(s.limits.confirmed(id, s.limits.values[id])).toBe(false);
});
test('expired 5h plus live weekly does not report available', async () => {
    const { s, id, card } = setup();
    const v = usage();
    v.rate_limits.five_hour.resets_at = new Date(reset).toISOString();
    s.limits.update(id, 'claude-usage', v);
    vi.setSystemTime(reset);
    expect(card()).not.toContain(tr('evidence.stale'));
    expect(card()).toContain('74%');
    expect(card()).not.toContain(tr('r5Meter.history'));
    expect(s.limits.confirmed(id, s.limits.values[id])).toBe(false);
});
test('the fake wire returns an empty get_usage without opening a turn, then normal percentages', async () => {
    const { s, id, event, read, click, card, send } = setup();
    read.mockRestore();
    event();
    const f = path.join(s.db.root, 'fake-quota.json');
    fs.writeFileSync(f, JSON.stringify({ claude: { getUsage: { rate_limits_available: true } } }));
    await click();
    expect(card()).toContain('39%');
    expect(card()).toContain(new Date(start).toISOString());
    vi.useRealTimers();
    fs.writeFileSync(f, '{}');
    await click();
    expect(card()).toContain('57.5%');
    expect(s.limits.values[id].allowed).toBe(true);
    expect(send).not.toHaveBeenCalled();
});

test('an omitted exhausted weekly window remains a restriction, not a live reading', async () => {
    const { s, id, card, detail, click, read, send, enqueue } = setup();
    const v = usage();
    v.rate_limits.seven_day.utilization = 100;
    s.limits.update(id, 'claude-usage', v);
    enqueue();
    read.mockImplementationOnce(async (i, _, h) =>
        h.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization_precise: 4.5 } },
        }),
    );
    await click();
    expect(s.limits.held(id)).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(detail()).toContain('95.5%');
    expect(card()).toContain('0%');
    expect(card()).not.toContain(tr('r5Meter.unconfirmed'));
    expect(quotaMeter(s.limits.values[id]).limits.usedPct).toBe(4.5);
    await click();
    expect(send).toHaveBeenCalledOnce();
});
test('switching provider clears the old reading and a new failed query has no history', async () => {
    const { s, id, event, click, read } = setup();
    event();
    await click();
    const original = structuredClone(s.db.settings);
    const config = structuredClone(original);
    const target = config.islands.findIndex(x => x.id === id);
    config.islands[target] = { ...config.islands[0], id, name: config.islands[target].name };
    s.settings(config);
    expect(s.limits.values[id]).toBeUndefined();
    s.settings(original);
    read.mockRejectedValueOnce(Error('offline'));
    await click();
    expect(s.limits.values[id].claudeHistory).toEqual([]);
});
