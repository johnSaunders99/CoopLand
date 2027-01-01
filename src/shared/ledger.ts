import { activityMessage } from './i18n/legacy';
import { say } from './i18n';
import { language as activeLang } from './i18n';
import { locale, date } from './i18n/format';
import { tr, text } from './i18n';
import { keys, type Event, type Snapshot } from './types';
import { estimateOutputs } from './log-memory';
import { current, taskThreadLog, type Assignment, type Task } from './tasks';
export const fields = [...keys, 'costUsd'] as const;
export type Values = Partial<Record<(typeof fields)[number], number>>;
// A provider session can include pre-attachment history and child sessions. This
// snapshot deliberately does not participate in Values, combine or task budgets.
export interface SessionCost {
    source: 'acp-usage-update' | 'claude-result';
    amount: number;
    currency?: string;
}
export interface ContextUsage {
    model?: string;
    used?: number;
    size?: number;
    // Sequence of the last successful boundary, independently of turn number.
    boundary: number;
}
export function combine(xs: Values[]): Values {
    const out: Values = {};
    for (const x of xs) for (const k of fields) if (x[k] != null) out[k] = (out[k] ?? 0) + x[k]!;
    return out;
}
const cache = new WeakMap<Event[], { seq: number; value: ReturnType<typeof read> }>();
function read(rows: Event[]) {
    // 6a: input estimates for turns whose CLI reported no usage (dsh). Never added to the totals.
    const estimates = new Map<string, number>();
    const turns = new Map<string, Values>(),
        missing = new Set<string>(),
        points: {
            at: number;
            delta: number;
        }[] = [];
    const context: ContextUsage = { boundary: 0 };
    let sessionCost: (SessionCost & { at: number; turnId?: string }) | undefined;
    let costSeq = -1;
    let latestTurn: string | undefined,
        live: Values = {},
        estimated = false,
        activity = tr('activity.idle'),
        changedAt = 0;
    const changes: Event[] = [],
        writes = new Set<string>();
    let busy = false;
    const ticks: {
        at: number;
        turn: string;
        out: number;
    }[] = [];
    let length = rows.length;
    for (const e of rows) {
        length += e.foldedCount ?? 0;
        const d = e.data,
            k = e.turnId!;
        if (['turn.started', 'turn.ended', 'approval.requested', 'approval.resolved'].includes(e.kind))
            changes.push(e);
        if (e.kind === 'turn.started' || e.kind === 'turn.ended') busy = e.kind === 'turn.started';
        if (d.type === 'fileChange' && Array.isArray(d.fullPaths))
            for (const p of d.relativePaths ?? d.fullPaths) writes.add(p);
        if (e.kind === 'context' || e.kind === 'usage') {
            if (d.parent) continue;
            if (d.sessionCost !== undefined && e.seq > costSeq) {
                costSeq = e.seq;
                sessionCost = d.sessionCost == null ? undefined : { ...d.sessionCost, at: e.at, turnId: k };
            }
        }
        if (e.kind === 'context' && d.used != null) {
            context.model = d.model;
            context.used = d.used;
            context.size = d.size;
        }
        if (e.kind === 'compaction') {
            context.boundary = e.seq;
            context.used = d.after;
        }
        if (e.kind === 'activity')
            activity = say(activeLang(), activityMessage({ label: d.label, labelMsg: d.labelMsg }));
        if (e.kind === 'turn.started') {
            latestTurn = k;
            live = {};
            estimated = false;
        }
        if (e.kind === 'turn.ended' && !turns.has(k)) {
            missing.add(k);
            live = {};
            estimated = false;
        }
        if (e.kind !== 'usage') continue;
        // Historical price-weighted allocations are not CLI-reported amounts.
        const usage = d.costEstimated ? { ...d, costUsd: undefined } : d;
        if (!latestTurn || k === latestTurn) {
            live = d.unreported ? (usage.costUsd == null ? {} : { costUsd: usage.costUsd }) : usage;
            estimated = !!d.estimated;
            changedAt = e.at;
        }
        if (d.output != null) {
            ticks.push({ at: e.at, turn: k, out: d.output });
            if (e.estimateSamples) estimateOutputs(e, (at, out) => ticks.push({ at, turn: k, out }));
        }
        const v = d.reported ?? (!d.estimated && !d.unreported ? d : undefined);
        if (v || d.unreported || d.costUsd != null) {
            const prev = turns.get(k) || {},
                next: Values = {};
            if (!d.unreported) for (const f of fields) if ((v ?? prev)[f] != null) next[f] = (v ?? prev)[f];
            if (d.costEstimated) delete next.costUsd;
            else if (d.costUsd != null) next.costUsd = d.costUsd;
            if (d.unreported) {
                missing.add(k);
                if (Number.isFinite(d.estimatedInput) && d.estimatedInput > 0)
                    estimates.set(k, d.estimatedInput);
                else estimates.delete(k);
                if (next.costUsd == null) turns.delete(k);
                else turns.set(k, next);
            } else {
                missing.delete(k);
                estimates.delete(k);
                turns.set(k, next);
            }
            const delta = keys.reduce((s, f) => s + (next[f] || 0) - (prev[f] || 0), 0);
            if (delta) points.push({ at: e.at, delta });
        }
    }
    return {
        lang: activeLang(),
        length,
        total: combine([...turns.values()]),
        turns,
        missing: missing.size,
        estimatedInput: [...estimates.values()].reduce((n, v) => n + v, 0),
        points,
        context,
        sessionCost,
        ctx:
            context.used == null
                ? ''
                : tr('usage.context') +
                  context.used.toLocaleString(locale(activeLang())) +
                  (context.size == null
                      ? ''
                      : tr('engine.separator226') + context.size.toLocaleString(locale(activeLang()))),
        live,
        estimated,
        activity,
        changedAt,
        ticks,
        changes,
        writes,
        busy,
    };
}
const empty: Event[] = [];
export function ledger(rows = empty) {
    const seq = rows.at(-1)?.seq ?? 0;
    let cached = cache.get(rows);
    if (!cached || cached.seq !== seq || cached.value.lang !== activeLang()) {
        cached = { seq, value: read(rows) };
        cache.set(rows, cached);
    }
    return cached.value;
}
export function rate(l: ReturnType<typeof ledger>, now: number) {
    const base = new Map<string, number>(),
        end = new Map<string, number>();
    for (const e of l.ticks) {
        end.set(e.turn, e.out);
        if (e.at < now - 60000) base.set(e.turn, e.out);
    }
    return [...end].reduce((n, [k, v]) => n + Math.max(0, v - (base.get(k) || 0)), 0);
}
export function tokenSum(values: Values): number | undefined {
    return keys.some(k => values[k] != null) ? keys.reduce((n, k) => n + (values[k] ?? 0), 0) : undefined;
}
export function assignmentUsage(a: Assignment, s: Snapshot) {
    const ledgers = [...new Set(a.attempts.map(r => r.thread))].map(id => ledger(s.logs[id]));
    return {
        ledgers,
        latest: ledger(s.logs[current(a)?.thread ?? '']),
        total: combine(ledgers.map(l => l.total)),
        missing: ledgers.reduce((n, l) => n + l.missing, 0),
        estimatedInput: ledgers.reduce((n, l) => n + l.estimatedInput, 0),
    };
}
function taskGroups(t: Task, s: Snapshot) {
    const threads = s.state.threads.filter(th => th.task === t.id);
    const groups = s.settings.islands
        .filter(
            i =>
                threads.some(th => !th.role && th.island === i.id) ||
                t.assignments.some(a => !a.attempts.length && a.island === i.id),
        )
        .map(i => ({
            id: i.id,
            name: i.name,
            threads: threads.filter(th => !th.role && th.island === i.id),
        }));
    if (t.coordinator)
        groups.push({
            id: 'coordinator',
            name: tr('inbox.coordinator'),
            threads: threads.filter(th => th.role === 'coordinator'),
        });
    return { groups, threads };
}
export function overview(t: Task, s: Snapshot) {
    const { groups, threads } = taskGroups(t, s);
    return [...groups, { name: tr('ledger.total'), threads }].map(g => {
        const ls = g.threads.map(th => ledger(taskThreadLog(t, th.id, s.logs[th.id])));
        return {
            name: g.name,
            counts: combine(ls.map(l => l.total)),
            missing: ls.reduce((n, l) => n + l.missing, 0),
            estimatedInput: ls.reduce((n, l) => n + l.estimatedInput, 0),
        };
    });
}
export function cumulative(t: Task, s: Snapshot) {
    const { groups } = taskGroups(t, s);
    const series = groups.map(({ id, name, threads }) => {
        const ls = threads.map(th => ledger(taskThreadLog(t, th.id, s.logs[th.id])));
        return {
            id,
            name,
            total: tokenSum(combine(ls.map(l => l.total))),
            points: ls.flatMap(l => l.points),
        };
    });
    const values = new Map<string, number>();
    const steps = series
        .flatMap(g => g.points.map(p => ({ ...p, id: g.id })))
        .sort((a, b) => a.at - b.at)
        .map(p => {
            values.set(p.id, (values.get(p.id) ?? 0) + p.delta);
            return { at: p.at, values: new Map(values) };
        });
    return { series, steps };
}
export function usdAmount(n: number, total = false, label = (value: string) => value) {
    const tiny = n > 0 && n < 0.0001;
    const amount = (tiny ? 0.0001 : n).toLocaleString(locale(activeLang()), {
        minimumFractionDigits: total ? 2 : 0,
        maximumFractionDigits: total && (n === 0 || n >= 0.01) ? 2 : 4,
    });
    return (tiny ? '< ' : '') + label(amount);
}
export const display = (n: number | undefined, usd: boolean | 'total' = false) =>
    n == null ? '—' : usd ? usdAmount(n, usd === 'total') : n.toLocaleString(locale(activeLang()));
