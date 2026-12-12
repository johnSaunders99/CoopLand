import { test, expect } from 'vitest';
import { stats, type Period } from '../../src/shared/stats';
import { aggregate, book, type TurnRow } from '../../src/shared/history';
import { tokenSum } from '../../src/shared/ledger';
import type { InboxItem } from '../../src/shared/types';
import type { Price } from '../../src/shared/quota';
const now = new Date(2026, 11, 7, 15, 30).getTime();
function day(ago: number) {
    const d = new Date(now);
    d.setDate(d.getDate() - ago);
    return d.setHours(0, 0, 0, 0);
}
const prices: Price[] = [
    { id: 'price', model: 'm*', provider: 'codex', input: 2, cacheRead: 1, cacheWrite: 3, output: 4 },
];
const threads = [
    { id: 't1', island: 'a', project: 'p' },
    { id: 't2', island: 'b', project: 'q' },
];
function row(n: number, ago: number, over: Partial<TurnRow> = {}): TurnRow {
    return {
        thread: 't1',
        turn: 't' + n,
        island: 'a',
        project: 'p',
        provider: 'codex',
        model: 'm1',
        effort: 'high',
        kind: 'assignment',
        status: 'completed',
        startedAt: day(ago) - 1000 * n,
        endedAt: day(ago),
        counts: { input: n },
        unreported: false,
        ...over,
    };
}
const rows = [
    row(10, 0),
    row(30, 1),
    row(80, 2),
    ...[110, 200, 440].map((n, i) => row(n, i, { effort: 'max' })),
    row(11, 3, { thread: 't2', provider: 'claude', project: 'q', island: 'b', cliCostUsd: 0.15, model: '' }),
    row(6, 6, { status: 'failed' }),
    row(4, 7, { status: 'limit' }),
    row(0, 7, { counts: undefined, unreported: true }),
    row(7, 30),
    row(8, 364),
    row(9, 365),
    row(2, 0, { endedAt: undefined }),
    row(3, 0, { endedAt: now + 1 }),
];
const item = (
    kind: InboxItem['kind'],
    ago: number,
    thread: string,
    state: InboxItem['state'],
): InboxItem => ({ kind, at: day(ago), thread, state, key: 'k', id: 'i', title: '', detail: '' });
const inbox = [
    item('stuck', 0, 't1', 'open'),
    item('loop', 8, 't1', 'closed'),
    item('budget', 2, 't2', 'closed'),
    item('failed', 0, 't1', 'closed'),
];
function run(days: Period = 30, project = '', src = rows, items = inbox, lang: 'en' | 'fr' = 'fr') {
    return stats(src, prices, items, threads, ['a', 'b'], { now, days, project, lang });
}
test('local end dates, project scopes, full-year cells and bucket totals match the usage book', () => {
    for (const days of [7, 30, 365] as const)
        for (const project of ['', 'p', 'q']) {
            const s = run(days, project),
                scoped = rows.filter(r => !project || r.project === project);
            expect(s.total).toEqual(book(scoped, prices, days, 'day', new Date(now)).total);
            for (const group of ['island', 'model'] as const) {
                const actual = group === 'island' ? s.islands : s.models;
                expect(actual.map(x => tokenSum(x.counts) ?? 0)).toEqual(
                    actual.map(x => tokenSum(x.counts) ?? 0).sort((a, b) => b - a),
                );
                for (const { key, label, ...v } of book(scoped, prices, days, group, new Date(now)).groups)
                    expect(actual.find(x => x.key === key)).toEqual({ key, ...v });
            }
            expect(s.heat).toHaveLength(365);
            expect(s.heat.filter(d => d.selected)).toHaveLength(days);
            for (const d of s.heat) {
                const rs = scoped.filter(
                    r =>
                        r.endedAt != null &&
                        r.endedAt <= now &&
                        new Date(r.endedAt).setHours(0, 0, 0, 0) === d.at,
                );
                const a = aggregate(rs, prices);
                expect(d).toMatchObject({ ...a, tokens: rs.length ? tokenSum(a.counts) : 0 });
            }
        }
    expect(run(7, 'p').total.n).toBe(7);
    expect(run(30).total.missing).toBe(1);
    expect(run(30).total.cli).toBe(0.15);
});
test('nearest rank quartiles, zero days and locale-aligned weeks', () => {
    const data = [1, 2, 3, 4, 5, 6, 7, 8].map(n => row(n, n));
    const r = run(7, '', data),
        en = run(7, '', data, [], 'en');
    expect(r.heat.slice(-9).map(d => d.level)).toEqual([4, 4, 3, 3, 2, 2, 1, 1, 0]);
    for (const d of r.heat) expect(d.row).toBe((new Date(d.at).getDay() + 6) % 7);
    for (const d of en.heat) expect(d.row).toBe(new Date(d.at).getDay());
    expect(r.peak?.tokens).toBe(6);
    expect(r.activeDays).toBe(6);
    expect(r.heat.find(d => d.at === day(7))?.selected).toBe(false);
});
test('effort excludes failed, missing and running turns, compares only within each island', () => {
    const a = run(7);
    expect(a.byEffort.find(x => x.island === 'a' && x.effort === 'high')).toMatchObject({
        n: 3,
        median: 30,
        mean: 40,
        duration: 30000,
    });
    expect(a.comparisons[0].ratio).toBeCloseTo(200 / 30);
    expect(a.comparisons[1].ratio).toBeNull();
    for (const index of [0, 3])
        expect(
            run(
                7,
                '',
                rows.filter((_, i) => i !== index),
            ).comparisons[0].ratio,
        ).toBeNull();
    const zero = run(
        7,
        '',
        rows.map(r => (r.effort === 'high' ? { ...r, counts: { input: 0 } } : r)),
    );
    expect(zero.comparisons[0]).toMatchObject({ ratio: null, zeroBase: true });
});
test('both inbox states count at creation time, with a global retention boundary', () => {
    expect(run().incidents).toEqual([
        { island: 'a', limit: 1, failed: 1, stuck: 1, loop: 1, budget: 0 },
        { island: 'b', limit: 0, failed: 0, stuck: 0, loop: 0, budget: 1 },
    ]);
    expect(run(7, 'p').incidents[0].loop).toBe(0);
    expect(run(30, 'p').incidents[1].budget).toBe(0);
    expect(run().retention).toBe(true);
    expect(run(7).retention).toBe(false);
    expect(run(30, '', rows, []).retention).toBe(false);
});
test('5000 completed turns over one local year fit the 300 ms budget', () => {
    const src = Array.from({ length: 5000 }, (_, i) =>
        row(i + 1, i % 365, {
            ...threads[i % 2],
            thread: threads[i % 2].id,
            model: 'm' + (i % 5),
            effort: i % 3 ? 'max' : 'high',
            counts: { input: i, cacheRead: 75, cacheWrite: 10, output: 200, reasoning: 5 },
        }),
    );
    const start = performance.now(),
        result = run(365, '', src),
        elapsed = performance.now() - start;
    console.info('stats(5000, 365 days): ' + elapsed.toFixed(2) + ' ms');
    expect(result.total.n).toBe(5000);
    expect(elapsed).toBeLessThan(300);
});
