import { act, createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { mount, stubHost, roots } from '../fixtures/renderer-host';
import { defaults } from '../../src/main/store';
import { QuotaNav, UsagePage } from '../../src/renderer/quota';
import { tr } from '../../src/shared/i18n';
import { quotaLifetime, type Quota } from '../../src/shared/quota';
import type { Snapshot } from '../../src/shared/types';

function seven() {
    const settings = defaults('zh-TW');
    const now = Date.now();
    const base = settings.islands.find(i => i.provider === 'codex')!;
    settings.islands = ['Ocean', 'Pine', 'Cloud', 'Dusk', 'Reef', 'Sand', 'Dawn'].map((name, i) => ({
        ...base,
        id: String(i),
        name,
        provider: i === 0 ? 'claude' : i === 5 ? 'acp' : 'codex',
        preset: i === 0 ? 'claude' : i === 5 ? 'dsh' : 'codex',
    }));
    const window = (id: string, usedPct: number) => ({ id, usedPct, label: id, resetsAt: now + 200000 });
    const quota = (island: string, usedPct: number): Quota => ({
        island,
        provider: 'codex',
        source: 'codex-read',
        observedAt: now,
        allowed: null,
        windows: [window('primary', usedPct)],
    });
    const s: Snapshot = {
        settings,
        models: {},
        logs: {},
        state: { threads: [], tasks: [], projects: [] },
        inbox: [],
        waits: {},
        minuteMs: 60000,
        loginBlocked: ['6'],
        quota: {
            '0': {
                ...quota('0', 0),
                provider: 'claude',
                source: 'claude-event',
                windows: [window('five_hour', 0), window('seven_day', 72.5), window('seven_day_opus', 100)],
                claudeHistory: [{ ...window('seven_day', 99), source: 'claude-event', observedAt: now - 20 }],
            },
            '1': quota('1', 100),
            '2': quota('2', 0),
            '3': { ...quota('3', 88), observedAt: now - quotaLifetime },
            '4': { ...quota('4', 35), error: 'offline' },
            '5': quota('5', 63),
            '6': { ...quota('6', 94), error: 'login' },
        },
    };
    return s;
}
const nav = (s: Snapshot) => render(h(QuotaNav, { s, open: () => {} }));
const row = (html: string, id: string) =>
    html.match(new RegExp('<button[^>]*data-quota-island="' + id + '"[^>]*>.*?</button>'))?.[0] || '';

test('one row per connected island, unconnected islands fold away and real zero keeps a meter', () => {
    const s = seven();
    const html = nav(s);
    expect(html.match(/data-quota-island=/g)).toHaveLength(6);
    expect(html).not.toMatch(/five_hour|seven_day|99%|72.5%/);
    expect(html).toContain(tr('quota.otherIslands', { n: 1 }));
    expect(html.split('data-testid="quota-others"')[1]).toContain('Sand');
    expect(row(html, '5')).toBe('');
    expect(row(html, '0')).toContain('27.5%');
    expect(row(html, '1')).toMatch(/value="0".*>0%/);
    expect(row(html, '2')).toContain('100%');
    expect(row(html, '3')).toContain('12%');
    expect(row(html, '3')).toContain(new Date(s.quota!['3'].observedAt).toISOString());
    expect(row(html, '4')).toContain('65%');
    expect(row(html, '6')).not.toMatch(/<progress|%/);
    expect(row(html, '6')).toContain('data-login');
    expect((html.match(/<progress/g) || []).length).toBe(5);
});
test('no fabricated zero for a tiny positive remainder, no carry over on mismatched or revoked readings', () => {
    const s = seven(),
        q = s.quota!['1'];
    q.windows[0].usedPct = 99.999;
    expect(row(nav(s), '1')).toContain('&lt; 0.1%');
    for (const value of [NaN, -1, Infinity]) {
        q.windows[0].usedPct = value;
        expect(row(nav(s), '1')).not.toMatch(/%|progress/);
    }
    q.windows[0].usedPct = 90;
    q.windows[0].inactive = true;
    expect(row(nav(s), '1')).not.toMatch(/%|progress/);
    s.loginBlocked = [];
    expect(nav(s)).not.toContain('data-login');
});
test('usage detail shows actual current windows, absolute reset and source without a diagnostic wall', () => {
    const s = seven();
    const page = render(h(UsagePage, { s }));
    const card = page.split('<article')[1].split('</article>')[0];
    for (const label of ['five_hour', 'seven_day', '100%', '27.5%', tr('quota.updatedDuringTurn')])
        expect(card).toContain(label);
    expect(card).not.toContain('seven_day_opus');
    expect(card).toMatch(/<time/);
    const [primary, details] = card.split('data-testid="quota-details"');
    expect(primary).toContain('27.5%');
    expect(primary).not.toContain('100%');
    expect(details).toContain('100%');
    expect(page).toContain(tr('ledger.empty'));
    expect(page).not.toContain('<table');
    for (const key of [
        'r61Meter.previous',
        'r6Meter.noResume',
        'r5Meter.history',
        'r5Meter.unconfirmed',
        'ledger.manualQuota',
        'evidence.stale',
        'evidence.unknown',
    ])
        expect(page).not.toContain(tr(key));
    expect(page).not.toContain('99%');
});

test('idle sidebar expires one real zero independently without issuing a quota read', async () => {
    const quota = vi.fn();
    stubHost({ quota });
    vi.useFakeTimers();
    try {
        const s = seven();
        const hud = s.quota!['1'];
        hud.windows[0].resetsAt = Date.now() + 1000;
        const page = await mount(h(QuotaNav, { s, open: () => {} }));
        const find = (id: string) => page.find(n => n.attrs['data-quota-island'] === id)!;
        expect(find('1').textContent).toContain('0%');
        await act(async () => vi.advanceTimersByTimeAsync(1001));
        expect(find('1').textContent).not.toMatch(/%/);
        expect(find('1').find(n => n.tagName === 'PROGRESS')).toBeUndefined();
        expect(find('0').textContent).toContain('27.5%');
        expect(quota).not.toHaveBeenCalled();
    } finally {
        await act(async () => roots.splice(0).forEach(root => root.unmount()));
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});
