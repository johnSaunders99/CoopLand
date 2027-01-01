import fs from 'node:fs';
import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { Wire } from '../../src/main/providers/wire';
import * as claude from '../../src/main/providers/claude';
import { ModelQuota, QuotaNav, UsagePage } from '../../src/renderer/quota';
import { tr } from '../../src/shared/i18n';
import { canRefresh, normalizeQuota, quotaLifetime, quotaMeter, stamp } from '../../src/shared/quota';
import { fresh } from '../../src/shared/tasks';
import type { Island, Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const start = Date.parse('2026-12-29T08:13:35Z');
const reset = start + 600000;
const iso = (n: number) => new Date(n).toISOString();
const empty = { rate_limits_available: true, rate_limits: null };
const usage = (utilization: number, at = reset) => ({
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization, resets_at: iso(at) } },
});
const windowAt = (utilization: number, at = reset) => ({ utilization, resetsAt: at / 1000 });
const live = {
    status: 'allowed',
    unifiedWindows: { five_hour: windowAt(0), seven_day: windowAt(0.375, reset + 3600000) },
};
const opened = new Set<Service>();
afterEach(() => {
    for (const s of opened) if (!s.closing) s.close();
    opened.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});
function views(snapshot: Snapshot, island: Island) {
    const s = { ...snapshot, settings: { ...snapshot.settings, islands: [island] } };
    const page = render(h(UsagePage, { s }));
    const html = page.split('<article')[1]?.split('</article>')[0] ?? page;
    const card = island.provider === 'codex' ? html : html.split('data-testid="quota-details"')[0];
    const nav = render(h(QuotaNav, { s, open: () => {} }));
    return {
        card,
        detail: html,
        nav,
        model: render(h(ModelQuota, { s, island })),
    };
}
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const root = tempDir(path.resolve('.cache/test/r61-meter-'));
    vi.stubEnv('COOPLAND_DATA', root);
    function open() {
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        opened.add(s);
        return s;
    }
    const s = open(),
        island = s.db.settings.islands.find(i => i.provider === 'claude')!,
        id = island.id;
    const model = 'claude-opus';
    s.models[id] = [{ model, efforts: ['high'], default: true }];
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const read = vi
        .spyOn(claude, 'readClaude')
        .mockImplementation(async (i, _, hooks) => hooks.quota!(i.id, 'claude-usage', empty));
    const refresh = () => s.quota(id, 'refresh');
    const event = (raw: unknown = live) => s.hooks.quota!(id, 'claude-event', raw);
    const show = (service = s) => views(service.snapshot(), service.island(id));
    const mcp = () => s.collab['quotaSnapshot'](island, model);
    function enqueue() {
        const task = s.taskCommand({
            op: 'create',
            project: s.project(root),
            title: 'test',
            goal: 'test',
        }) as string;
        s.taskCommand({
            op: 'draft',
            task,
            assignments: [{ ...fresh(id), title: 'work', brief: 'work', model, effort: 'high' }],
        });
        s.taskCommand({ op: 'approve', task });
        return s.tasks.task(task);
    }
    return { s, id, island, send, read, open, refresh, event, show, mcp, enqueue, root };
}
function checkLive(view: ReturnType<typeof views>, at: number) {
    const { card, nav } = view;
    for (const html of [card, nav]) {
        expect(html).toContain('62.5%');
        expect(html).toContain('<progress');
        expect(html).not.toContain(tr('r5Meter.unconfirmed'));
    }
    expect(view.detail).toContain('100%');
    expect(card).toContain(tr('quota.updatedDuringTurn'));
    expect(card).toContain(iso(at));
    expect(card).not.toContain(tr('r6Meter.noResume'));
    expect(card).not.toContain('role="alert"');
    expect(nav).not.toContain('100%');
}
test('empty fake-wire check then live zero and weekly: only details retain the old diagnostic', async () => {
    const { read, refresh, event, show, mcp, send, root, open, s } = setup();
    read.mockRestore();
    fs.writeFileSync(path.join(root, 'fake-quota.json'), JSON.stringify({ claude: { getUsage: empty } }));
    await refresh();
    expect(show().card).toContain(tr('delivery.noReading'));
    expect(show().card).not.toMatch(/核對模型|0%/);
    expect(show().nav).not.toMatch(/<progress|%/);
    vi.setSystemTime(start + 1000);
    event();
    checkLive(show(), Date.now());
    expect(show().detail).toContain(stamp(start));
    expect(mcp()).toMatchObject({
        known: true,
        source: 'claude-event',
        allowed: null,
        query: { at: start, result: 'unconfirmed', reason: 'empty' },
    });
    s.close();
    checkLive(show(open()), Date.now());
    expect(send).not.toHaveBeenCalled();
});
test('live then empty: retain original display and timestamp, not a fresh warning or permission', async () => {
    const { s, id, refresh, event, show, open, mcp, send } = setup();
    event({ status: 'allowed_warning', unifiedWindows: { five_hour: windowAt(0.98) } });
    vi.setSystemTime(start + 30000);
    await refresh();
    const check = (service: Service) => {
        const { card, detail, nav } = show(service);
        expect(service.limits.values[id].claudeHistory?.[0]).toMatchObject({
            source: 'claude-event',
            observedAt: start,
            usedPct: 98,
        });
        for (const html of [card, nav]) {
            expect(html).toContain('2%');
            expect(html).not.toContain('q95');
        }
        expect(detail).toContain(stamp(start + 30000));
        expect(card).toContain(iso(start));
        expect(service.limits.confirmed(id, service.limits.values[id])).toBe(false);
    };
    check(s);
    expect(mcp()).toMatchObject({ known: false, source: null, observedAt: null, allowed: null, windows: [] });
    s.close();
    const next = open();
    check(next);
    const config = structuredClone(next.db.settings);
    config.islands.find(i => i.id === id)!.home = path.join(next.db.root, 'next');
    next.settings(config);
    next.close();
    const reopened = open();
    expect(reopened.limits.values[id]).toBeUndefined();
    expect(show(reopened).nav + show(reopened).card).not.toContain('98%');
    expect(send).not.toHaveBeenCalled();
});
test.each(['empty', 'reset', 'positive', 'exception'] as const)(
    'read in flight, new event, late %s: keep event and never advance a held job',
    async mode => {
        const { s, id, event, refresh, read, show, mcp, send, enqueue } = setup();
        event({ status: 'rejected', unifiedWindows: { five_hour: windowAt(1) } });
        const task = enqueue();
        read.mockImplementationOnce(async (i, _, hooks) => {
            vi.setSystemTime(start + 1000);
            event();
            vi.setSystemTime(start + 2000);
            if (mode === 'exception') throw Error('PRIVATE');
            hooks.quota!(
                i.id,
                'claude-usage',
                mode === 'empty' ? empty : usage(83, mode === 'reset' ? start : reset),
            );
        });
        await Promise.all([refresh(), refresh()]);
        expect(read).toHaveBeenCalledOnce();
        expect(mcp()).toMatchObject({
            known: true,
            allowed: null,
            source: 'claude-event',
            observedAt: start + 1000,
            query: {
                at: start + 2000,
                result: mode === 'exception' ? 'failed' : 'unconfirmed',
                reason: mode === 'empty' || mode === 'reset' ? mode : 'superseded',
            },
        });
        checkLive(show(), start + 1000);
        expect(show().card).not.toMatch(/PRIVATE|83%/);
        expect(s.limits.held(id)).toBe(true);
        s.tasks.advance(task);
        expect(send).not.toHaveBeenCalled();
        await s.taskCommand({ op: 'halt', task: task.id });
        read.mockImplementationOnce(async (i, _, hooks) => hooks.quota!(i.id, 'claude-usage', usage(0)));
        await refresh();
        expect(task.halted?.at).toBe(start + 2000);
        expect(send).not.toHaveBeenCalled();
    },
);
test('dedicated get_usage wire forwards live packets, never replay or private fields', async () => {
    const { read, refresh, mcp, show, send, root } = setup();
    read.mockRestore();
    const ask = vi.spyOn(Wire.prototype, 'ask').mockImplementation(async function (this: Wire, _, body) {
        if (body.request.subtype === 'initialize') return { response: {} };
        for (const data of [
            { rate_limit_info: { ...live, session_usage: 'PRIVATE' } },
            { is_replay: true, rate_limit_info: { status: 'rejected' } },
            { isReplay: true, rate_limit_info: { status: 'rejected' } },
        ])
            this.child.stdout.emit('data', JSON.stringify({ type: 'rate_limit_event', ...data }) + '\n');
        return { subtype: 'success', response: { ...empty, behaviors: 'PRIVATE' } };
    });
    await refresh();
    expect(ask.mock.calls.map(([, p]) => p.request.subtype)).toEqual(['initialize', 'get_usage']);
    expect(mcp()).toMatchObject({
        known: true,
        source: 'claude-event',
        blocked: false,
        query: { reason: 'empty' },
    });
    checkLive(show(), start);
    expect(fs.readFileSync(path.join(root, 'quota.json'), 'utf8')).not.toContain('PRIVATE');
    expect(send).not.toHaveBeenCalled();
});
test('already expired event and get_usage cannot replace a current observation or extend it', async () => {
    const { event, show, refresh, read, mcp } = setup();
    event();
    vi.setSystemTime(start + 2000);
    event({ status: 'allowed', unifiedWindows: { five_hour: windowAt(0.66, start) } });
    expect(mcp()).toMatchObject({ known: true, source: 'claude-event', observedAt: start });
    read.mockImplementationOnce(async (i, _, hooks) => hooks.quota!(i.id, 'claude-usage', usage(80, start)));
    await refresh();
    checkLive(show(), start);
    expect(show().card).not.toMatch(/66%|80%/);
    vi.setSystemTime(reset);
    expect(mcp().windows.map(w => w.id)).toEqual(['seven_day']);
    expect(show().nav).not.toContain('0%');
    vi.setSystemTime(start + quotaLifetime);
    expect(mcp()).toMatchObject({ known: false, allowed: null });
    expect(show().nav).toContain('62.5%');
    vi.setSystemTime(reset + 3600000);
    expect(show().nav).not.toContain('62.5%');
    expect(show().card).not.toContain('<progress');
});
test('last active sample is not re-dated by repeated nulls; expiry and family apply independently', async () => {
    const { s, id, island, refresh, show, mcp } = setup();
    island.model = 'claude-opus';
    s.limits.update(id, 'claude-usage', {
        rate_limits_available: true,
        rate_limits: {
            five_hour: { utilization: 0, resets_at: iso(reset) },
            seven_day_opus: { utilization: 41 },
            seven_day_sonnet: { utilization: 75 },
        },
    });
    vi.setSystemTime(start + 30000);
    await refresh();
    vi.setSystemTime(start + 60000);
    await refresh();
    expect(s.limits.values[id].claudeHistory?.map(w => [w.usedPct, w.observedAt])).toEqual(
        expect.arrayContaining([
            [0, start],
            [41, start],
            [75, start],
        ]),
    );
    for (const html of [show().card, show().nav]) {
        expect(html).toContain('59%');
        expect(html).not.toContain('25%');
        expect(html).not.toContain(iso(start + 30000));
    }
    expect(mcp().known).toBe(false);
    island.model = 'claude-sonnet';
    vi.setSystemTime(reset);
    expect(show().nav).toContain('25%');
    expect(show().card).not.toContain(tr('evidence.stale'));
    vi.setSystemTime(start + quotaLifetime);
    expect(show().nav).not.toContain('75%');
    expect(show().card).not.toContain('<progress');
});
test('a lone current weekly zero is measurable but never a release or a fabricated five-hour window', async () => {
    const { read, refresh, mcp, show } = setup();
    read.mockImplementationOnce(async (i, _, hooks) =>
        hooks.quota!(i.id, 'claude-usage', {
            rate_limits_available: true,
            rate_limits: { seven_day: { utilization: 0 } },
        }),
    );
    await refresh();
    expect(mcp()).toMatchObject({ known: true, allowed: null, query: { reason: 'partial' } });
    for (const html of [show().card, show().nav]) {
        expect(html).toContain('100%');
        expect(html).not.toContain(tr('r5Meter.unconfirmed'));
        expect(html).not.toContain(tr('quota.5Hours'));
    }
});
test.each(['dsh', 'grok', 'opencode', 'qoder'])(
    '%s: no connected account balance; never infer one from a foreign snapshot',
    preset => {
        const { s, island } = setup();
        const fixed = {
            ...island,
            provider: 'acp' as const,
            preset,
            args: ['acp'],
            model: 'gemini',
            id: 'fixed',
        };
        expect(canRefresh(fixed)).toBe(false);
        const snap = s.snapshot();
        expect(views(snap, fixed).card).toContain('data-testid="quota-others"');
        snap.quota = {
            fixed: normalizeQuota('fixed', 'codex-read', { rateLimits: { credits: { balance: '0' } } }),
        };
        for (const html of Object.values(views(snap, fixed))) {
            expect(html).not.toContain('account-credits');
            expect(html).not.toContain(tr('evidence.unknown'));
            expect(html).not.toContain(tr('evidence.failed'));
            expect(html).not.toMatch(/quota-refresh|quota-timers|<progress|0%/);
        }
    },
);
test('only a connected balance can be missing, failed, expired, or genuinely zero', () => {
    const { s } = setup();
    const i = s.db.settings.islands.find(x => x.provider === 'codex')!;
    const snap = s.snapshot();
    const q = normalizeQuota(i.id, 'codex-read', { rateLimits: { credits: { balance: '0' } } });
    const check = (state: typeof q, expected: string) => {
        snap.quota = { [i.id]: state };
        expect(quotaMeter(state).credits.state).toBe(expected);
        const result = views(snap, i);
        for (const html of [result.card, result.model]) {
            if (expected === 'available')
                expect(html).toContain(tr('meter.balance') + tr('punct.colon') + '0');
            else expect(html).not.toContain('account-credits');
        }
    };
    check(normalizeQuota(i.id, 'codex-read', { rateLimits: {} }), 'unknown');
    check(q, 'available');
    check({ ...q, error: 'offline' }, 'failed');
    vi.setSystemTime(start + quotaLifetime);
    check(q, 'stale');
    expect(quotaMeter(q).credits.balance).toBeUndefined();
});
test('an event for a different family cannot assert availability or surface its percentage', async () => {
    const { island, event, show, refresh, mcp } = setup();
    island.model = 'claude-opus';
    event({ status: 'allowed', unifiedWindows: { seven_day_opus: windowAt(0.46) } });
    await refresh();
    event({ status: 'allowed', unifiedWindows: { seven_day_sonnet: windowAt(0.84) } });
    expect(mcp()).toMatchObject({ known: false, allowed: null, windows: [] });
    const { card, nav } = show();
    expect(card).not.toContain('>' + tr('ledger.available') + '<');
    for (const html of [card, nav]) {
        expect(html).toContain('54%');
        expect(html).not.toMatch(/16%|84%|q80/);
        expect(html).not.toContain(tr('r61Meter.live'));
    }
});
test('a current sibling does not transplant a stale cycle over a newer event', () => {
    const { event, mcp, show } = setup();
    event();
    vi.setSystemTime(start + 5000);
    event({
        status: 'allowed',
        unifiedWindows: { five_hour: windowAt(0.99, start), seven_day: windowAt(0.5, reset + 3600000) },
    });
    const rows = mcp().windows;
    expect(rows.map(w => [w.id, w.usedPct])).toEqual([
        ['five_hour', 0],
        ['seven_day', 50],
    ]);
    const { card, nav, detail } = show();
    expect(detail).toContain('100%');
    expect(detail).toContain(iso(start));
    expect(card).toContain(iso(start + 5000));
    expect(nav).not.toContain('100%');
    for (const html of [card, nav]) {
        expect(html).toContain('50%');
        expect(html).not.toMatch(/99%|q95|37.5%/);
    }
    vi.setSystemTime(reset);
    expect(mcp().windows.map(w => w.id)).toEqual(['seven_day']);
});
test('events on the same Claude wire after result update only the meter; replay and foreign session are ignored', () => {
    const { s, enqueue, send, mcp } = setup();
    enqueue();
    const r = send.mock.calls[0][0];
    r.thread.remote = 'session';
    r.n.end('completed');
    const adapter = new claude.Claude(s.hooks);
    adapter['previous'] = r;
    const count = s.db.logs[r.thread.id].length;
    const packet = { type: 'rate_limit_event', rate_limit_info: live, session_id: 'session' };
    adapter.message({ ...packet, is_replay: true });
    adapter.message({ ...packet, session_id: 'other' });
    expect(mcp().known).toBe(false);
    adapter.message(packet);
    expect(mcp()).toMatchObject({ known: true, allowed: null, source: 'claude-event' });
    expect(s.db.logs[r.thread.id]).toHaveLength(count);
    expect(send).toHaveBeenCalledOnce();
});
test('a detached event and reply are ignored after the profile is replaced', async () => {
    const { s, id, root, refresh, read } = setup();
    read.mockImplementationOnce(async (i, _, hooks) => {
        s.island(id).home = path.join(root, 'next');
        hooks.quota!(i.id, 'claude-event', live);
        hooks.quota!(i.id, 'claude-usage', usage(0));
    });
    await expect(refresh()).rejects.toThrow();
    expect(s.limits.values[id]).toBeUndefined();
});
