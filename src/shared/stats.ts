import { aggregate, type TurnRow } from './history';
import { tokenSum } from './ledger';
import type { Price } from './quota';
import type { InboxItem, Thread } from './types';
import type { Lang } from './i18n';

export type Period = 7 | 30 | 365;
type Scope = { days: Period; project: string; lang: Lang; now: number };
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
function offset(start: number, days: number) {
    const d = new Date(start);
    return d.setDate(d.getDate() + days);
}
function groups<T>(rows: T[], key: (r: T) => string) {
    const result = new Map<string, T[]>();
    for (const r of rows) {
        const k = key(r),
            list = result.get(k);
        if (list) list.push(r);
        else result.set(k, [r]);
    }
    return result;
}
function median(values: number[]) {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}
export function stats(
    rows: TurnRow[],
    prices: Price[],
    inbox: InboxItem[],
    threads: Pick<Thread, 'id' | 'project' | 'island'>[],
    islandIds: string[],
    scope: Scope,
) {
    const { now, days, project, lang } = scope,
        today = midnight(now),
        first = offset(today, -364),
        start = offset(today, 1 - days);
    const year = rows.filter(
        r =>
            (!project || r.project === project) &&
            r.endedAt != null &&
            r.endedAt >= first &&
            r.endedAt <= now,
    );
    const selected = year.filter(r => r.endedAt! >= start);
    const total = aggregate(selected, prices);
    const grouped = (key: 'island' | 'model') =>
        [...groups(selected, r => r[key])]
            .map(([key, list]) => ({ key, ...aggregate(list, prices) }))
            .sort((a, b) => (tokenSum(b.counts) ?? -1) - (tokenSum(a.counts) ?? -1));
    const byDay = groups(year, r => String(midnight(r.endedAt!)));
    const weekStart = lang === 'en' || lang === 'ja' || lang === 'ko' ? 0 : 1,
        inset = (new Date(first).getDay() - weekStart + 7) % 7;
    const heat = Array.from({ length: 365 }, (_, i) => {
        const at = offset(first, i),
            a = aggregate(byDay.get(String(at)) ?? [], prices);
        return {
            at,
            ...a,
            tokens: a.n ? tokenSum(a.counts) : 0,
            selected: at >= start,
            column: Math.floor((i + inset) / 7),
            row: (i + inset) % 7,
            level: 0,
        };
    });
    const positives = heat
        .map(d => d.tokens ?? 0)
        .filter(n => n > 0)
        .sort((a, b) => a - b);
    const cut = [0.25, 0.5, 0.75].map(q => positives[Math.ceil(positives.length * q) - 1]);
    for (const d of heat) if (d.tokens) d.level = 1 + cut.filter(n => d.tokens! > n).length;
    const active = heat.filter(d => d.selected && d.tokens),
        peak = active.reduce<(typeof active)[number] | undefined>(
            (p, d) => (!p || d.tokens! > p.tokens! ? d : p),
            undefined,
        );
    const byEffort = [
        ...groups(
            selected.filter(r => r.status === 'completed' && !r.unreported && r.counts),
            r => JSON.stringify([r.island, r.effort]),
        ),
    ].map(([, rs]) => {
        const ns = rs.map(r => tokenSum(r.counts!)!);
        return {
            island: rs[0].island,
            effort: rs[0].effort,
            median: median(ns),
            mean: ns.reduce((a, b) => a + b, 0) / ns.length,
            duration: median(rs.map(r => r.endedAt! - r.startedAt)),
            ...aggregate(rs, prices),
        };
    });
    const comparisons = islandIds.map(island => {
        const pair = byEffort.filter(r => r.island === island && r.n >= 3),
            high = pair.find(r => r.effort === 'high'),
            max = pair.find(r => r.effort === 'max');
        return {
            island,
            ratio: high && max && high.median > 0 ? max.median / high.median : null,
            zeroBase: !!(high && max && high.median === 0),
        };
    });
    const incidents = new Map(
        islandIds.map(id => [id, { island: id, limit: 0, failed: 0, stuck: 0, loop: 0, budget: 0 }]),
    );
    for (const r of selected) {
        const i = incidents.get(r.island);
        if (i && (r.status === 'limit' || r.status === 'failed')) i[r.status]++;
    }
    const byThread = new Map(threads.map(t => [t.id, t]));
    let oldest = Infinity;
    for (const item of inbox) {
        oldest = Math.min(oldest, item.at);
        if (item.at < start || item.at > now || !item.thread) continue;
        const th = byThread.get(item.thread),
            k = item.kind;
        if (!th || (project && th.project !== project)) continue;
        const i = incidents.get(th.island);
        if (i && (k === 'stuck' || k === 'loop' || k === 'budget')) i[k]++;
    }
    return {
        total,
        heat,
        activeDays: active.length,
        peak,
        islands: grouped('island'),
        models: grouped('model'),
        byEffort,
        comparisons,
        incidents: [...incidents.values()],
        retention: oldest !== Infinity && start < oldest,
    };
}
