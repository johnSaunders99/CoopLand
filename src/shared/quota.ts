import { compact, date, duration } from './i18n/format';
import { tr, concat, language, msg, say, fields, type Msg, t } from './i18n';
import type { Provider } from './types';
export interface QuotaWindow {
    inactive?: true;
    id: string;
    label: string;
    labelMsg?: Msg;
    usedPct: number;
    resetsAt: number | null;
}
export interface Quota {
    island: string;
    provider: Provider;
    windows: QuotaWindow[];
    allowed: boolean | null;
    observedAt: number;
    source: 'codex-read' | 'codex-updated' | 'claude-event' | 'claude-usage' | 'agy-usage' | 'turn-limit';
    plan?: string;
    resetCredits?: number;
    error?: string;
    errorMsg?: import('./i18n').Msg;
    rejectedReset?: number;
    awaitingRead?: boolean;
    // agy asked to verify the account: automatic reads wait for a manual refresh.
    autoPaused?: boolean;
}
const labels: Record<string, string> = { five_hour: 'quota.5Hours', seven_day: 'quota.weekly' };
const sec = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n * 1000 : null);
export function normalizeQuota(
    island: string,
    source: Quota['source'],
    v: any,
    prev?: Quota,
    observedAt = Date.now(),
): Quota {
    if (source === 'agy-usage') {
        const windows = new Map<string, QuotaWindow>();
        for (const g of Array.isArray(v) ? v : []) {
            if (typeof g?.name !== 'string' || !Array.isArray(g.buckets)) continue;
            for (const b of g.buckets) {
                if (
                    typeof b?.id !== 'string' ||
                    !/^[a-z0-9-]{1,64}$/.test(b.id) ||
                    !['weekly', '5h'].includes(b.window) ||
                    !Number.isFinite(b.remaining_fraction) ||
                    b.remaining_fraction < 0 ||
                    b.remaining_fraction > 1 ||
                    (b.disabled !== undefined && typeof b.disabled !== 'boolean')
                )
                    continue;
                let resetsAt: number | null = null;
                if (b.reset_time !== undefined) {
                    if (
                        typeof b.reset_time !== 'string' ||
                        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
                            b.reset_time,
                        ) ||
                        !Number.isFinite((resetsAt = Date.parse(b.reset_time)))
                    )
                        continue;
                }
                windows.set(b.id, {
                    id: b.id,
                    ...fields(
                        'label',
                        concat(
                            g.name.slice(0, 64),
                            msg('polish.groupDot'),
                            msg(b.window === 'weekly' ? 'quota.weekly' : 'quota.5Hours'),
                        ),
                    ),
                    usedPct: Math.round((1 - b.remaining_fraction) * 1000) / 10,
                    resetsAt,
                    ...(b.disabled ? { inactive: true as const } : {}),
                });
            }
        }
        return { island, provider: 'acp', source, allowed: null, observedAt, windows: [...windows.values()] };
    }
    const provider =
        source === 'turn-limit'
            ? (prev?.provider ?? v.provider)
            : source.startsWith('codex')
              ? 'codex'
              : 'claude';
    if (source === 'turn-limit')
        return {
            ...prev,
            island,
            provider,
            windows: prev?.windows ?? [],
            source,
            observedAt,
            allowed: prev?.source === 'agy-usage' ? null : false,
        };
    const updated = source === 'codex-updated',
        w = new Map<string, QuotaWindow>(updated ? prev?.windows.map(x => [x.id, x]) : []);
    const q: Quota = {
        ...(updated ? prev : {}),
        island,
        provider,
        observedAt,
        source,
        allowed: null,
        windows: [],
    };
    delete q.error;
    delete q.errorMsg;
    if (updated && prev?.source === 'turn-limit') q.source = 'turn-limit';
    if (provider === 'codex') {
        const primary = v.rateLimits ?? {},
            main = v.mainId ?? (updated ? 'codex' : primary.limitId) ?? 'codex';
        for (const [bucket, b] of [
            [primary.limitId ?? main, primary],
            ...Object.entries(v.rateLimitsByLimitId ?? {}),
        ] as [string, any][]) {
            if (!b) continue;
            for (const k of ['primary', 'secondary']) {
                const x = b[k];
                if (!x) continue;
                const extra = bucket !== main,
                    id = extra ? `${bucket}:${k}` : k,
                    old = w.get(id),
                    n = x.windowDurationMins,
                    pct = x.usedPercent ?? old?.usedPct;
                if (!Number.isFinite(pct)) continue;
                const label =
                    n === 10080
                        ? msg('quota.weekly')
                        : n > 0 && n % 1440 === 0
                          ? msg('quota.value1D', { value1: n / 1440 })
                          : n > 0
                            ? msg('quota.value1H', { value1: n / 60 })
                            : null;
                w.set(id, {
                    id,
                    ...fields(
                        'label',
                        label
                            ? extra
                                ? concat(String(b.limitName || bucket), ' ', label)
                                : label
                            : (old?.labelMsg ?? old?.label ?? id),
                    ),
                    usedPct: pct,
                    resetsAt: sec(x.resetsAt) ?? old?.resetsAt ?? null,
                });
            }
        }
        q.allowed = updated
            ? (prev?.allowed ?? null)
            : typeof v.ordinaryUsageAllowed === 'boolean'
              ? v.ordinaryUsageAllowed
              : null;
        if (primary.planType) q.plan = primary.planType;
        if (Number.isInteger(v.rateLimitResetCredits?.availableCount))
            q.resetCredits = v.rateLimitResetCredits.availableCount;
    } else {
        const event = source === 'claude-event';
        let locked = false;
        for (const [id, x] of Object.entries(event ? (v.unifiedWindows ?? {}) : (v.rate_limits ?? {})) as [
            string,
            any,
        ][]) {
            if (
                !x ||
                [
                    'behaviors',
                    'session_usage',
                    'seven_day_breakdown',
                    'spend',
                    'extra_usage',
                    'limits',
                ].includes(id)
            )
                continue;
            if (x.locked_reason != null) locked = true;
            const pct = event ? x.utilization : (x.utilization_precise ?? x.utilization);
            if (!Number.isFinite(pct)) continue;
            const ts = event ? sec(x.resetsAt) : Date.parse(x.resets_at);
            w.set(id, {
                id,
                ...fields('label', labels[id] ? { code: labels[id] } : id),
                usedPct: event ? pct * 100 : pct,
                resetsAt: ts != null && Number.isFinite(ts) ? ts : null,
            });
        }
        q.allowed = event
            ? v.status === 'rejected'
                ? false
                : ['allowed', 'allowed_warning'].includes(v.status)
                  ? true
                  : null
            : v.rate_limits_available !== true
              ? null
              : !(locked || [...w.values()].some(x => x.usedPct >= 100));
        if (event && v.status === 'rejected' && sec(v.resetsAt) != null) q.rejectedReset = sec(v.resetsAt)!;
        if (q.allowed === false && !q.rejectedReset && prev?.rejectedReset)
            q.rejectedReset = prev.rejectedReset;
        if (v.subscription_type ?? prev?.plan) q.plan = v.subscription_type ?? prev?.plan;
    }
    if ((updated || source === 'claude-event') && prev?.error) q.error = prev.error;
    q.windows = [...w.values()];
    return q;
}
// An agy window limits its model family, not every model on the island.
export function agyGroup(model: string) {
    return /gemini/i.test(model) ? 'gemini' : /claude|gpt|opus|sonnet/i.test(model) ? '3p' : undefined;
}
export function groupedUsage(q: Quota | undefined, model: string, now = Date.now()) {
    if (q?.provider !== 'acp') return;
    const groups = ['gemini', '3p'].flatMap(id => {
        const windows = q.windows.filter(w => !w.inactive && w.id.startsWith(id + '-'));
        if (!windows.length) return [];
        // A reset crossed since the observation expires that window, not its siblings.
        const current = windows.filter(w => !w.resetsAt || w.resetsAt <= q.observedAt || w.resetsAt > now);
        const usedPct = Math.max(0, ...current.map(w => w.usedPct));
        const full = current.filter(w => w.usedPct >= 100);
        const resetsAt =
            full.length && full.every(w => w.resetsAt && w.resetsAt > now)
                ? Math.max(...full.map(w => w.resetsAt!))
                : null;
        return [{ id, windows, usedPct, blocked: full.length > 0, resetsAt }];
    });
    if (!groups.length) return;
    const family = agyGroup(model),
        chosen = groups.find(g => g.id === family),
        blockedGroups = groups.filter(g => g.blocked).map(g => g.id);
    const blocked = family ? !!chosen?.blocked : groups.every(g => g.blocked);
    const resets = groups.flatMap(g => (g.resetsAt ? [g.resetsAt] : []));
    return {
        groups,
        blockedGroups,
        blocked,
        usedPct: family ? (chosen?.usedPct ?? 0) : Math.min(...groups.map(g => g.usedPct)),
        resetsAt: chosen ? chosen.resetsAt : blocked && resets.length ? Math.min(...resets) : null,
    };
}
export const resetAt = (q?: Quota) =>
    Math.max(
        0,
        q?.rejectedReset ?? 0,
        ...(q?.windows ?? []).filter(w => !w.inactive && w.usedPct >= 100).map(w => w.resetsAt ?? 0),
    ) || null;
export const blocked = (q?: Quota) => q?.allowed === false;
export const confirmNeeded = (q: Quota | undefined, effort: string) =>
    blocked(q) ||
    (['xhigh', 'max'].includes(effort) && !!q?.windows.some(w => !w.inactive && w.usedPct >= 80));
export const stamp = (n: number) =>
    date(language(), n, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
export function countdown(at: number, now = Date.now()) {
    return duration(language(), at - now);
}
export function observedAge(at: number, now = Date.now()) {
    if (!at) return tr('ledger.notReadYet');
    const m = Math.floor((now - at) / 60000);
    return m < 1
        ? tr('inbox.justNow')
        : m < 60
          ? tr('quota.mMinAgo', { m: m })
          : m < 1440
            ? tr('quota.value1HAgo', { value1: Math.floor(m / 60) })
            : tr('quota.value1DAgo', { value1: Math.floor(m / 1440) });
}
export const quotaSource: Record<Quota['source'], string> = {
    'agy-usage': 'quota.manualRead',
    'codex-read': 'quota.manualRead',
    'claude-usage': 'quota.manualRead',
    'codex-updated': 'quota.updatedDuringTurn',
    'claude-event': 'quota.updatedDuringTurn',
    'turn-limit': 'quota.quotaHit',
};
export function pauseMessage(q?: Quota, now = Date.now()) {
    const at = resetAt(q);
    if (!at) return msg('quota.pausedForQuotaResetTimeUnknown');
    const window = q?.windows.find(w => w.usedPct >= 100 && w.resetsAt === at);
    return msg('quota.pausedValue1QuotaExhaustedResetsValue2In', {
        value1: window?.labelMsg ?? window?.label ?? '',
        value2: msg('format.date', { value: at }),
        value3: msg('format.duration', { value: Math.max(0, at - now) }),
    });
}
export const pauseLabel = (q?: Quota, now = Date.now()) => say(language(), pauseMessage(q, now));
export const level = (pct: number) => (pct >= 95 ? 95 : pct >= 80 ? 80 : null);
export const cycle = (at: number | null) => (at == null ? 'na' : Math.round(at / 60000) * 60000);
export const validCap = (v: unknown) =>
    v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1000 && v <= 100000000);
export const resumeText = tr('quota.resumeText');
export const quotaDefaults = { alerts: true, autoResume: true, resumeText };
export const budgets = () => ({ low: null, medium: null, high: null, xhigh: null, max: null });
export interface Price {
    id: string;
    provider: Provider | 'any';
    model: string;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
}
export interface Budget {
    scope: 'turn' | 'assignment' | 'task';
    used: number;
    cap: number;
}
export const amount = (n: number) => compact(language(), n);
export const budgetMessage = (b: Budget) =>
    msg('quota.stoppedValue1LimitExceededValue2Value3', {
        value1: {
            code: { turn: 'budget.turn', assignment: 'task.assignment', task: 'ledger.task' }[b.scope],
        },
        value2: msg('format.compact', { value: b.used }),
        value3: msg('format.compact', { value: b.cap }),
    });
export const budgetLabel = (b: Budget) => say(language(), budgetMessage(b));
