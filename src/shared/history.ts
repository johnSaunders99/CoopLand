import { countText, tokens } from './i18n';
import { language as activeLang } from './i18n';
import { locale, date } from './i18n/format';
import { tr } from './i18n';
import { combine, ledger, tokenSum, usdAmount, type Values } from './ledger';
import type { Snapshot, Provider } from './types';
import { plainModel } from './model-name';
import { amount } from './quota';
export type TurnRow = {
    thread: string;
    turn: string;
    island: string;
    provider: Provider;
    model: string;
    effort: string;
    kind: 'assignment' | 'coordinator' | 'chat' | 'auto';
    task?: string;
    project: string;
    startedAt: number;
    endedAt?: number;
    status: string;
    counts?: Values;
    unreported: boolean;
    cliCostUsd?: number;
    costEstimated?: boolean;
    includesBackground?: boolean;
};
const historyCache = new WeakMap<
    Snapshot['logs'][string],
    {
        seq: number;
        signature: string;
        rows: TurnRow[];
    }
>();
export function history(s: Pick<Snapshot, 'state' | 'settings' | 'logs' | 'removedUsage'>) {
    const rows: TurnRow[] = [];
    for (const t of s.state.threads) {
        const logs = s.logs[t.id] ?? [],
            l = ledger(logs),
            map = new Map<string, TurnRow>(),
            i = s.settings.islands.find(i => i.id === t.island);
        if (!i) continue;
        const signature = JSON.stringify([
            activeLang(),
            t.id,
            t.task,
            t.assignment,
            t.role,
            t.project,
            i.id,
            i.provider,
            t.options.effort,
        ]);
        const cached = historyCache.get(logs);
        if (cached?.seq === (logs.at(-1)?.seq ?? 0) && cached.signature === signature) {
            rows.push(...cached.rows);
            continue;
        }
        for (const e of logs) {
            if (!e.turnId) continue;
            let r = map.get(e.turnId);
            if (e.kind === 'turn.started') {
                const v = l.turns.get(e.turnId);
                r = {
                    thread: t.id,
                    turn: e.turnId,
                    island: i.id,
                    provider: i.provider,
                    model: '',
                    effort: e.data.effort ?? tr('file.unknown'),
                    kind: e.data.kind ?? t.role ?? (t.assignment ? 'assignment' : 'chat'),
                    task: e.data.task ?? t.task,
                    project: t.project,
                    startedAt: e.at,
                    status: 'running',
                    counts: tokenSum(v ?? {}) == null ? undefined : v,
                    unreported: tokenSum(v ?? {}) == null,
                    cliCostUsd: v?.costUsd,
                };
                map.set(e.turnId, r);
                rows.push(r);
            }
            if (!r) continue;
            if (e.kind === 'usage' && e.data.costUsd != null) {
                r.costEstimated = e.data.costEstimated;
                r.includesBackground = e.data.includesBackground;
            }
            if (e.kind === 'model') r.model = plainModel(e.data.name) ?? '';
            if (e.kind === 'turn.ended') {
                r.status = e.data.status;
                r.endedAt = e.at;
            }
        }
        historyCache.set(logs, { seq: logs.at(-1)?.seq ?? 0, signature, rows: [...map.values()] });
    }
    const live = new Set(rows.map(r => r.thread + ':' + r.turn));
    return rows.concat((s.removedUsage ?? []).filter(r => !live.has(r.thread + ':' + r.turn)));
}
const median = (xs: number[]) => {
    xs.sort((a, b) => a - b);
    return (xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2;
};
export function prediction(rows: TurnRow[], island: string, effort: string, kind: TurnRow['kind']) {
    const all = rows
        .filter(r => r.island === island && r.effort === effort && r.status === 'completed' && !r.unreported)
        .sort((a, b) => b.endedAt! - a.endedAt!);
    let set = all.filter(r => r.kind === kind);
    if (set.length < 3) set = all;
    set = set.slice(0, 20);
    if (set.length < 3) return null;
    const ns = set.map(r => tokenSum(r.counts!)!),
        cost = set.map(reportedCost).filter((n): n is number => n !== undefined);
    return {
        n: set.length,
        median: median(ns),
        max: Math.max(...ns),
        usd: cost.length ? median(cost) : null,
    };
}
export function forecast(s: Snapshot, island: string, effort: string, kind: TurnRow['kind']) {
    const p = prediction(history(s), island, effort, kind);
    return p
        ? countText('usage.forecast', p.n, {
              tokens: tokens(p.median, amount(p.median)),
              max: amount(p.max),
          }) + (p.usd == null ? '' : tr('usage.medianCliCostUsValue1', { value1: usdAmount(p.usd) }))
        : tr('task.notEnoughHistoryYet');
}
function reportedCost(r: TurnRow) {
    const n = r.cliCostUsd;
    return !r.costEstimated && n != null && Number.isFinite(n) && n >= 0 ? n : undefined;
}
export function aggregate(rows: TurnRow[]) {
    let cli: number | undefined,
        reported = 0,
        missing = 0;
    for (const r of rows) {
        const cost = reportedCost(r);
        if (cost !== undefined) {
            cli = (cli ?? 0) + cost;
            reported++;
        }
        if (r.unreported) missing++;
    }
    return { n: rows.length, counts: combine(rows.map(r => r.counts ?? {})), cli, reported, missing };
}
export const costText = (a: ReturnType<typeof aggregate>) =>
    a.cli == null
        ? ''
        : usdAmount(a.cli, true, value1 => tr('usage.usValue1ReportedByCli', { value1 })) +
          (a.reported < a.n ? ' · ' + countText('count.costReported', a.reported) : '');
export function book(
    rows: TurnRow[],
    days: number,
    group: 'island' | 'project' | 'task' | 'model' | 'day',
    now = new Date(),
) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - days + 1);
    const xs = rows.filter(r => r.endedAt != null && (!days || r.endedAt >= +start) && r.endedAt <= +now),
        groups = new Map<string, TurnRow[]>();
    for (const r of xs) {
        const k = group === 'day' ? String(new Date(r.endedAt!).setHours(0, 0, 0, 0)) : r[group] || '';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(r);
    }
    return {
        groups: [...groups].map(([key, rs]) => ({
            key,
            label:
                group === 'day'
                    ? date(activeLang(), Number(key), {})
                    : key || tr(group === 'model' ? 'relay.unknownModel' : 'usage.generalThread'),
            ...aggregate(rs),
        })),
        total: aggregate(xs),
    };
}
export function turnCost(r: TurnRow) {
    const cost = reportedCost(r);
    return cost === undefined
        ? ''
        : usdAmount(cost, false, value1 => tr('usage.usValue1CliReported', { value1 })) +
              (r.includesBackground ? ' · ' + tr('work.includesBackground') : '');
}
