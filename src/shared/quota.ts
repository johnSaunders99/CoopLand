import { compact, date, duration } from './i18n/format';
import { tr, concat, language, msg, say, fields, type Msg, t } from './i18n';
import { catalogLifetime, catalogStatus, isAgy, isEndpoint, snapshotCapabilities } from './agents';
import type { CapabilityState, Island, Provider, Snapshot, Thread } from './types';
import { sameProxy } from './cli-proxy';
export interface QuotaWindow {
    inactive?: true;
    locked?: true;
    id: string;
    label: string;
    labelMsg?: Msg;
    usedPct: number;
    resetsAt: number | null;
    // Claude per-window dollar caps, not an account balance or a turn receipt.
    limitUsd?: number;
    usedUsd?: number;
    remainingUsd?: number;
}
interface CodexReading {
    observedAt: number;
    source: 'codex-read' | 'codex-updated';
}
export interface QuotaQuery {
    at: number;
    result: 'confirmed' | 'unconfirmed' | 'failed' | 'measured';
    reason?: 'empty' | 'unavailable' | 'partial' | 'superseded' | 'reset' | 'format' | 'auth' | 'timeout';
}
type HistorySource = Quota['source'] | 'claude-session';
type History = (QuotaWindow & { observedAt: number; source: HistorySource })[];
export type DisplayWindow = History[number] & { remainingPct: number; current: boolean };
export interface Quota {
    island: string;
    provider: Provider;
    windows: QuotaWindow[];
    allowed: boolean | null;
    observedAt: number;
    source:
        | 'codex-read'
        | 'codex-updated'
        | 'claude-event'
        | 'claude-usage'
        | 'agy-usage'
        | 'grok-usage'
        | 'turn-limit';
    // True only when an explicit authentication/revocation error occurred; never inferred from empty windows.
    authRequired?: boolean;
    // Display-only references for the card and sidebar. Never merge them into windows or reservations.
    claudeHistory?: History;
    claudeQuery?: QuotaQuery;
    agyHistory?: History;
    agyQuery?: QuotaQuery;
    grokHistory?: History;
    grokQuery?: QuotaQuery;
    incompleteGroups?: string[];
    // Sparse updates do not renew untouched windows. Keep the legacy window shape.
    windowReadings?: Record<string, { observedAt: number; source: Quota['source'] }>;
    plan?: string;
    // Preserve the protocol's exact decimal strings. Credits have no declared FX rate.
    credits?: CodexReading & { hasCredits?: boolean; unlimited?: boolean; balance?: string };
    individualLimit?: CodexReading & {
        limit?: string;
        used?: string;
        remainingPercent?: number;
        resetsAt: number | null;
    };
    resetCredits?: number;
    resetCreditReading?: CodexReading;
    error?: string;
    errorMsg?: import('./i18n').Msg;
    rejectedReset?: number;
    awaitingRead?: boolean;
    // A previous manual read hit agy's account verification requirement.
    autoPaused?: boolean;
    // Exhausted windows omitted by an incomplete read or a passive update are not cleared.
    unconfirmed?: QuotaWindow[];
    // An agy rejection without a matching usage bucket has no reliable reset time.
    limitedGroups?: string[];
}
export interface QuotaCheck {
    disabled?: boolean;
    cancelled?: number[];
    // Claimed before I/O. A crash cannot replay the same reset.
    through?: number;
    failed?: boolean;
    released?: string[];
}
export type QuotaAction = 'refresh' | { wake: boolean } | { cancelAt: number } | { timedResume: boolean };
export const wakeLabels = {
    scheduled: 'wake.scheduled',
    checking: 'limit.onceChecking',
    disabled: 'wake.disabled',
    cancelled: 'wake.cancelled',
    auth: 'recovery.auth',
    unsupported: 'wake.unsupported',
    unknown: 'limit.unknownResetTime',
    failed: 'wake.failed',
    exhausted: 'wake.exhausted',
    weekly: 'wake.weekly',
} as const;
export interface QuotaWakeup {
    island: string;
    enabled: boolean;
    at: number | null;
    status: keyof typeof wakeLabels;
    manual: 'refresh' | 'dispatch' | 'login';
    weekly: boolean;
    assignments: { task: string; assignment: string; key: string; title: string; model: string }[];
}
const labels: Record<string, string> = { five_hour: 'quota.5Hours', seven_day: 'quota.weekly' };
// Reject millisecond epochs passed to a seconds field, rather than scheduling in year 58000.
const sec = (n: unknown) =>
    typeof n === 'number' && n > 0 && n < 253402300800 ? Math.round(n * 1000) : null;
const isoTime = (v: unknown) => {
    if (
        typeof v !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)
    )
        return null;
    // Date.parse silently rolls e.g. February 30 into March.
    if (
        new Date(v.slice(0, 10) + 'T00:00:00Z').getUTCDate() !== Number(v.slice(8, 10)) ||
        Number(v.slice(11, 13)) > 23
    )
        return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
};
// Explicit compact offsets are unambiguous for display. They do not
// broaden the protocol accepted by the automatic release gate.
const displayTime = (v: unknown) =>
    typeof v === 'string' ? isoTime(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : null;
const decimal = (value: unknown) =>
    typeof value === 'string' && value.length <= 64 && /^-?\d+(?:\.\d+)?$/.test(value) ? value : undefined;

function accountReading(q: Quota, raw: any, reading: CodexReading) {
    const c = raw.credits;
    const balance = decimal(c?.balance);
    if (balance != null || typeof c?.hasCredits === 'boolean' || typeof c?.unlimited === 'boolean') {
        q.credits = {
            ...reading,
            ...(balance != null ? { balance } : {}),
            ...(typeof c.hasCredits === 'boolean' ? { hasCredits: c.hasCredits } : {}),
            ...(typeof c.unlimited === 'boolean' ? { unlimited: c.unlimited } : {}),
        };
    }
    const cap = raw.individualLimit;
    const limit = decimal(cap?.limit),
        used = decimal(cap?.used);
    if (limit != null || used != null || Number.isFinite(cap?.remainingPercent))
        q.individualLimit = {
            ...reading,
            ...(limit != null ? { limit } : {}),
            ...(used != null ? { used } : {}),
            ...(Number.isFinite(cap.remainingPercent) ? { remainingPercent: cap.remainingPercent } : {}),
            resetsAt: sec(cap.resetsAt),
        };
}

function windowReading(q: Quota, id: string) {
    return q.windowReadings?.[id] ?? { observedAt: q.observedAt, source: q.source };
}
// Only the built-in CLI route has the same login/profile as the command below.
export const isGrokUsage = (i: Island) =>
    i.provider === 'acp' &&
    i.preset === 'grok' &&
    i.args?.length === 2 &&
    i.args[0] === 'agent' &&
    i.args[1] === 'stdio';
export const canRefresh = (i: Island) =>
    !isEndpoint(i) && (i.provider !== 'acp' || isAgy(i) || isGrokUsage(i));
export function islandSource(i: Island, source: Quota['source']) {
    if (!canRefresh(i) || !sourceMatches(i.provider, source)) return false;
    return i.provider !== 'acp' || source === (isGrokUsage(i) ? 'grok-usage' : 'agy-usage');
}
export function sourceMatches(provider: Provider, source: Quota['source']) {
    return provider === 'codex'
        ? source === 'codex-read' || source === 'codex-updated'
        : provider === 'claude'
          ? source === 'claude-usage' || source === 'claude-event'
          : provider === 'acp' && (source === 'agy-usage' || source === 'grok-usage');
}
function historySource(provider: Provider, source: HistorySource) {
    return source === 'claude-session' ? provider === 'claude' : sourceMatches(provider, source);
}
// Convert 0..100 usedPct to 0..100 remainingPct without rounding a small positive
// remainder down to 0% or a slightly used window up to 100%.
export function remainingPct(usedPct: number): number {
    if (!Number.isFinite(usedPct)) return 0;
    if (usedPct >= 100) return 0;
    if (usedPct <= 0) return 100;
    const raw = 100 - usedPct;
    const rounded = Math.round(raw * 10) / 10;
    if (rounded <= 0 && raw > 0) return raw;
    if (rounded >= 100 && raw < 100) return raw;
    return rounded;
}
// A turn rejection is a restriction, not a reading. Only independently sourced
// fields survive it. Never carry data across the island/account boundary.
export function quotaForIsland(i: Island, q?: Quota): Quota | undefined {
    if (!q || q.island !== i.id || q.provider !== i.provider || !Array.isArray(q.windows)) return;
    if (q.source !== 'turn-limit' && !islandSource(i, q.source)) return;
    const codex = i.provider === 'codex';
    return {
        ...q,
        credits: codex && q.credits && sourceMatches('codex', q.credits.source) ? q.credits : undefined,
        individualLimit:
            codex && q.individualLimit && sourceMatches('codex', q.individualLimit.source)
                ? q.individualLimit
                : undefined,
        resetCreditReading:
            codex && q.resetCreditReading && sourceMatches('codex', q.resetCreditReading.source)
                ? q.resetCreditReading
                : undefined,
        windows: q.windows.filter(w => validWindow(q, w) && islandSource(i, windowReading(q, w.id).source)),
        ...(i.provider === 'acp' &&
            (isGrokUsage(i)
                ? { agyHistory: undefined, agyQuery: undefined }
                : { grokHistory: undefined, grokQuery: undefined })),
    };
}
function validWindow(q: Quota, w: QuotaWindow) {
    return (
        typeof w?.id === 'string' &&
        Number.isFinite(w.usedPct) &&
        w.usedPct >= 0 &&
        sourceMatches(q.provider, windowReading(q, w.id).source)
    );
}
// An explicit target is not a claim that the server executed that model.
// With no target, only a live catalog default can select a family.
export function quotaRoute(
    s: Pick<Snapshot, 'models' | 'modelStatus' | 'acp'>,
    i: Island,
    model?: string,
    now = Date.now(),
) {
    if (model || i.model || !s.models) return { model: model || i.model || '', expires: Infinity };
    const entry = snapshotCapabilities(s, i, undefined, now);
    const evidence = entry.capabilities.model;
    if (evidence?.state !== 'available') return { model: '', expires: Infinity };
    const at = Math.min(evidence.at ?? Infinity, catalogStatus(s, i.id)?.at ?? Infinity);
    return { model: entry.model ?? '', expires: at + catalogLifetime };
}
function retainedReadings(prev: Quota) {
    return Object.fromEntries(prev.windows.map(w => [w.id, windowReading(prev, w.id)]));
}
const claudeWindow = (id: string) => /^(five_hour|seven_day(_(opus|sonnet|haiku))?)$/.test(id);

// One last good observation per known window. Validate at receipt, not at display time:
// a later expiry is useful history, a response already stale on arrival is not.
export function readingHistory(prev: Quota | undefined, q: Quota) {
    const grok = q.source === 'grok-usage';
    const agy = q.provider === 'acp' && !grok;
    const known = (id: string) =>
        grok ? id === 'grok-usage' : agy ? /^(gemini|3p)-(5h|weekly)$/.test(id) : claudeWindow(id);
    const history = grok ? prev?.grokHistory : agy ? prev?.agyHistory : prev?.claudeHistory;
    const last = new Map<string, History[number]>();
    for (const w of history ?? [])
        if (
            known(w.id) &&
            (q.provider === 'acp' ? w.source === q.source : historySource(q.provider, w.source)) &&
            Number.isFinite(w.usedPct) &&
            w.usedPct >= 0 &&
            readingState(undefined, w.observedAt, w.observedAt, w.resetsAt) === 'available'
        )
            last.set(w.id, w);
    for (const data of [prev, q]) {
        if (!data) continue;
        for (const w of windowRows(data, data.observedAt)) {
            if (!w.current || !known(w.id) || (q.provider === 'acp' && w.source !== q.source)) continue;
            const { remainingPct, state, current, ...sample } = w;
            if (!last.has(w.id) || last.get(w.id)!.observedAt <= w.observedAt) last.set(w.id, sample);
        }
    }
    return [...last.values()];
}

// A warm process may only know what its previous turn saw. It can fill a
// missing reference, never current windows, limits, or a grant to resume.
export function addClaudeSessionHistory(q: Quota, sample: { at: number; body: object }) {
    if (q.provider !== 'claude' || readingState(undefined, sample.at, q.observedAt) !== 'available') return;
    const seen = normalizeQuota(q.island, 'claude-usage', sample.body, undefined, sample.at);
    const history = new Map(q.claudeHistory?.map(w => [w.id, w]));
    for (const w of windowRows(seen, q.observedAt)) {
        if (!w.current || w.usedPct > 100) continue;
        const previous = history.get(w.id);
        if (
            previous &&
            (previous.observedAt >= sample.at ||
                (previous.source !== 'claude-session' &&
                    readingState(undefined, previous.observedAt, q.observedAt, previous.resetsAt) ===
                        'available'))
        )
            continue;
        const { id, label, labelMsg, usedPct, resetsAt } = w;
        history.set(id, {
            id,
            label,
            labelMsg,
            usedPct,
            resetsAt,
            observedAt: sample.at,
            source: 'claude-session',
        });
    }
    q.claudeHistory = [...history.values()];
}

// SDKUsageReport.is_active chooses a single-value indicator, not which
// rows contain data. Never infer a model family from a localized scope.
function reportRows(rows: unknown) {
    const result = new Map<string, { utilization: number; resets_at: string | null }>();
    if (!Array.isArray(rows)) return result;
    for (const row of rows) {
        const id =
            row?.kind === 'session' && row.group === 'session'
                ? 'five_hour'
                : row?.kind === 'weekly_all' && row.group === 'weekly'
                  ? 'seven_day'
                  : undefined;
        const pct = row?.percent_precise ?? row?.percent;
        if (!id || row.scope != null || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
        if (row.resets_at != null && displayTime(row.resets_at) == null) continue;
        result.set(id, { utilization: pct, resets_at: row.resets_at ?? null });
    }
    return result;
}

// A user's own /usage response is a passive reading, not a control check.
export function claudeReportRate(report: any) {
    const rows = reportRows(report?.rate_limits?.limits);
    if (!rows.size) return;
    const unifiedWindows = Object.fromEntries(
        [...rows].map(([id, row]) => {
            const reset = displayTime(row.resets_at);
            return [
                id,
                { utilization: row.utilization / 100, resetsAt: reset == null ? null : reset / 1000 },
            ];
        }),
    );
    return { status: 'unknown', unifiedWindows };
}
// One allowlist for the journal and the meter. Event ratios/Unix seconds
// are never interpreted as get_usage percentages/ISO timestamps.
export function claudeRate(raw: any) {
    const status = (s: unknown) =>
        s === 'allowed' || s === 'allowed_warning' || s === 'rejected' ? s : 'unknown';
    const time = raw?.resetsAt ?? raw?.resets_at;
    const kind = raw?.rateLimitType ?? raw?.rate_limit_type;
    const rows = raw?.unifiedWindows ?? raw?.unified_windows;
    const data = rows ?? (typeof kind === 'string' && claudeWindow(kind) ? { [kind]: raw } : {});
    const unifiedWindows = Object.fromEntries(
        Object.entries(data).flatMap(([id, row]: [string, any]) => {
            const pct = row?.utilization;
            const at = row?.resetsAt ?? row?.resets_at;
            if (
                !claudeWindow(id) ||
                !Number.isFinite(pct) ||
                pct < 0 ||
                pct > 1 ||
                (at != null && sec(at) == null)
            )
                return [];
            return [[id, { utilization: pct, resetsAt: at, status: status(row.status) }] as const];
        }),
    );
    return {
        status: status(raw?.status),
        resetsAt: sec(time) == null ? undefined : time,
        rateLimitType: typeof kind === 'string' && claudeWindow(kind) ? kind : undefined,
        unifiedWindows,
    };
}

// Only unwrap a single, unambiguous success payload. Never search nested
// session_usage, behaviors, error objects or arbitrary arrays for percentages.
function usagePayload(raw: any) {
    const failed = (v: any) =>
        v?.error != null || v?.is_error === true || (v?.subtype != null && v.subtype !== 'success');
    const direct = (v: any) =>
        v != null &&
        ['rate_limits_available', 'rate_limits', 'rateLimits', 'rateLimitsAvailable'].some(key =>
            Object.hasOwn(v, key),
        );
    if (failed(raw)) return { value: {}, alternate: true };
    if (direct(raw))
        return { value: raw, alternate: raw.rateLimits != null || raw.rateLimitsAvailable != null };
    const bodies = [raw.response, raw.usage, raw.data].filter(direct);
    return { value: bodies.length === 1 && !failed(bodies[0]) ? bodies[0] : {}, alternate: true };
}
export function normalizeQuota(
    island: string,
    source: Quota['source'],
    v: any,
    prev?: Quota,
    observedAt = Date.now(),
): Quota {
    if (
        prev &&
        (prev.island !== island ||
            (prev.source !== 'turn-limit' && !sourceMatches(prev.provider, prev.source)))
    )
        prev = undefined;
    v ??= {};
    if (source === 'grok-usage') {
        // Unified Grok 2 reports a top-level percentage, not a 0..1
        // fraction, monetary balance, quota group, or named period.
        const usedPct = v.usedPercent;
        const reset = v.resetsAt;
        const resetsAt =
            typeof reset === 'number' && Number.isFinite(reset)
                ? reset >= 1e12 && reset < 253402300800000
                    ? Math.round(reset)
                    : sec(reset)
                : displayTime(reset);
        const valid =
            v.partialFailure == null &&
            Number.isFinite(usedPct) &&
            usedPct >= 0 &&
            usedPct <= 100 &&
            (reset == null || resetsAt != null);
        const q: Quota = {
            island,
            provider: 'acp',
            source,
            allowed: null,
            observedAt,
            windows: valid
                ? [{ id: 'grok-usage', ...fields('label', msg('quota.grokUsage')), usedPct, resetsAt }]
                : [],
            grokQuery:
                valid && (resetsAt == null || resetsAt > observedAt)
                    ? { at: observedAt, result: 'measured' }
                    : {
                          at: observedAt,
                          result: 'unconfirmed',
                          reason: valid
                              ? 'reset'
                              : v.partialFailure != null
                                ? 'partial'
                                : usedPct == null
                                  ? 'empty'
                                  : 'format',
                      },
        };
        q.grokHistory = readingHistory(prev, q);
        return q;
    }
    if (source === 'agy-usage') {
        const windows = new Map<string, QuotaWindow>();
        if (prev?.provider !== 'acp') prev = undefined;
        const incomplete = new Set<string>();
        const seen = new Set<string>();
        for (const g of Array.isArray(v) ? v : []) {
            if (typeof g?.name !== 'string' || !Array.isArray(g.buckets)) continue;
            for (const b of g.buckets) {
                const family = typeof b?.id === 'string' && b.id.match(/^(gemini|3p)-/)?.[1];
                if (family && seen.has(b.id)) {
                    windows.delete(b.id);
                    incomplete.add(family);
                    continue;
                }
                if (family) seen.add(b.id);
                if (
                    typeof b?.id !== 'string' ||
                    !/^[a-z0-9-]{1,64}$/.test(b.id) ||
                    !['weekly', '5h'].includes(b.window) ||
                    !Number.isFinite(b.remaining_fraction) ||
                    b.remaining_fraction < 0 ||
                    b.remaining_fraction > 1 ||
                    (b.disabled !== undefined && typeof b.disabled !== 'boolean')
                ) {
                    if (family) incomplete.add(family);
                    continue;
                }
                const resetsAt = displayTime(b.reset_time);
                const untouchedFull = b.remaining_fraction === 1 && b.reset_time == null;
                if (
                    family &&
                    !b.disabled &&
                    (b.id !== family + '-' + b.window ||
                        (!untouchedFull && (!isoTime(b.reset_time) || !resetsAt || resetsAt <= observedAt)))
                )
                    incomplete.add(family);
                if (b.reset_time != null && resetsAt === null) continue;
                if (family && /-(5h|weekly)$/.test(b.id) && !b.id.endsWith('-' + b.window)) continue;
                const pct = (1 - b.remaining_fraction) * 100;
                const rounded = Math.round(pct * 10) / 10;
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
                    // Rounding a non-empty bucket to 100 would suspend work and arm a wakeup.
                    usedPct:
                        rounded === 100 && b.remaining_fraction > 0
                            ? Math.min(pct, 100 - Number.EPSILON * 100)
                            : rounded === 0 && pct > 0
                              ? pct
                              : rounded,
                    resetsAt,
                    ...(b.disabled ? { inactive: true as const } : {}),
                });
            }
        }
        // A partial family cannot clear a previous refusal. Remember missing
        // buckets across repeated partial reads; another family remains independent.
        for (const w of [...(prev?.agyHistory ?? []), ...(prev?.windows ?? [])]) {
            const family = w.id.match(/^(gemini|3p)-/)?.[1];
            if (family && !w.inactive && !windows.has(w.id)) incomplete.add(family);
        }
        const q: Quota = {
            island,
            provider: 'acp',
            source,
            allowed: null,
            observedAt,
            windows: [...windows.values()],
            incompleteGroups: [...incomplete],
        };
        q.agyHistory = readingHistory(prev, q);
        q.agyQuery = { at: observedAt, result: 'measured' };
        return q;
    }
    const provider =
        source === 'turn-limit'
            ? (prev?.provider ?? v.provider)
            : source.startsWith('codex')
              ? 'codex'
              : 'claude';
    if (prev?.provider !== provider) prev = undefined;
    if (source === 'turn-limit')
        return {
            ...prev,
            island,
            provider,
            windows: prev?.windows ?? [],
            ...(prev && { windowReadings: retainedReadings(prev) }),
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
    delete q.authRequired;
    if (updated && prev?.source === 'turn-limit') q.source = 'turn-limit';
    if (updated && prev) q.windowReadings = retainedReadings(prev);
    if (provider === 'codex') {
        const primary = v.rateLimits ?? {},
            main = v.mainId ?? (updated ? 'codex' : primary.limitId) ?? 'codex';
        for (const [bucket, b] of [
            [primary.limitId ?? main, primary],
            ...Object.entries(v.rateLimitsByLimitId ?? {}),
        ] as [string, any][]) {
            if (!b) continue;
            if (bucket === main)
                accountReading(q, b, { source: updated ? 'codex-updated' : 'codex-read', observedAt });
            for (const k of ['primary', 'secondary']) {
                const x = b[k];
                if (!x) continue;
                const extra = bucket !== main,
                    id = extra ? `${bucket}:${k}` : k,
                    old = w.get(id),
                    n = x.windowDurationMins,
                    pct = x.usedPercent ?? old?.usedPct;
                if (!Number.isFinite(pct) || pct < 0) continue;
                const label =
                    n === 10080
                        ? msg('quota.weekly')
                        : n > 0 && n % 1440 === 0
                          ? msg('quota.value1D', { value1: n / 1440 })
                          : n > 0
                            ? msg('quota.value1H', { value1: n / 60 })
                            : null;
                if (updated && x.usedPercent != null) (q.windowReadings ??= {})[id] = { source, observedAt };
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
                    // A reset-only patch must not transplant a percentage into a new cycle.
                    resetsAt:
                        x.usedPercent == null && old?.resetsAt != null && old.resetsAt <= observedAt
                            ? old.resetsAt
                            : (sec(x.resetsAt) ?? old?.resetsAt ?? null),
                });
            }
        }
        q.allowed = updated
            ? (prev?.allowed ?? null)
            : typeof v.ordinaryUsageAllowed === 'boolean'
              ? v.ordinaryUsageAllowed
              : null;
        if ((primary.limitId ?? main) === main && typeof primary.planType === 'string')
            q.plan = primary.planType;
        if (
            Number.isSafeInteger(v.rateLimitResetCredits?.availableCount) &&
            v.rateLimitResetCredits.availableCount >= 0
        ) {
            q.resetCredits = v.rateLimitResetCredits.availableCount;
            q.resetCreditReading = { source: updated ? 'codex-updated' : 'codex-read', observedAt };
        }
    } else {
        const event = source === 'claude-event';
        const payload = event ? { value: claudeRate(v), alternate: false } : usagePayload(v);
        v = payload.value;
        let locked = false,
            invalid = payload.alternate;
        const data = event
            ? v.unifiedWindows
            : Object.hasOwn(v, 'rate_limits')
              ? v.rate_limits
              : v.rateLimits;
        const available = Object.hasOwn(v, 'rate_limits_available')
            ? v.rate_limits_available
            : v.rateLimitsAvailable;
        if (!event && v.rate_limits_available == null && available === true)
            v = { ...v, rate_limits_available: true };
        const entries = new Map<string, any>(Object.entries(data ?? {}));
        if (!event) {
            for (const [alias, id] of Object.entries({
                fiveHour: 'five_hour',
                sevenDay: 'seven_day',
                sevenDayOpus: 'seven_day_opus',
                sevenDaySonnet: 'seven_day_sonnet',
                sevenDayHaiku: 'seven_day_haiku',
            })) {
                if (!entries.has(alias)) continue;
                invalid = true;
                if (!entries.has(id)) entries.set(id, entries.get(alias));
                entries.delete(alias);
            }
        }
        // The list lacks the named windows' lock information. It can supply a
        // reading, never permission to resume. Prefer the named representation,
        // unless the named slot lacks any utilization value (e.g. null with resets_at).
        if (!event && Array.isArray(data?.limits)) {
            for (const [id, row] of reportRows(data.limits)) {
                const named = entries.get(id);
                const namedObj =
                    named != null && typeof named === 'object' && !Array.isArray(named) ? named : undefined;
                const namedPct = namedObj
                    ? (namedObj.utilization_precise ?? namedObj.utilizationPrecise ?? namedObj.utilization)
                    : undefined;
                if (named != null && (!namedObj || namedPct != null)) continue;
                invalid = true;
                entries.set(
                    id,
                    namedObj
                        ? {
                              ...namedObj,
                              utilization: row.utilization,
                              resets_at: row.resets_at ?? namedObj.resets_at ?? namedObj.resetsAt ?? null,
                          }
                        : row,
                );
            }
        }
        for (const [id, x] of entries) {
            if (
                x == null ||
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
            if (!claudeWindow(id)) {
                if (
                    x.utilization != null ||
                    x.utilization_precise != null ||
                    x.locked_reason != null ||
                    x.utilizationPrecise != null ||
                    x.lockedReason != null
                )
                    invalid = true;
                continue;
            }
            if (!event && (x.utilizationPrecise != null || x.lockedReason != null || x.resetsAt != null))
                invalid = true;
            if (x.locked_reason != null || x.lockedReason != null) locked = true;
            const pct = event
                ? x.utilization
                : (x.utilization_precise ?? x.utilizationPrecise ?? x.utilization);
            const rawTime = event ? x.resetsAt : (x.resets_at ?? x.resetsAt);
            const ts = event ? sec(rawTime) : displayTime(rawTime);
            if (!event && rawTime != null && !isoTime(rawTime)) invalid = true;
            if (
                !Number.isFinite(pct) ||
                pct < 0 ||
                !Number.isFinite(pct * (event ? 100 : 1)) ||
                (rawTime != null && ts == null)
            ) {
                invalid = true;
                continue;
            }
            w.set(id, {
                id,
                ...(!event && Number.isFinite(x.limit_dollars) ? { limitUsd: x.limit_dollars } : {}),
                ...(!event && Number.isFinite(x.used_dollars) ? { usedUsd: x.used_dollars } : {}),
                ...(!event && Number.isFinite(x.remaining_dollars)
                    ? { remainingUsd: x.remaining_dollars }
                    : {}),
                ...(x.locked_reason != null || x.lockedReason != null ? { locked: true as const } : {}),
                ...fields('label', labels[id] ? { code: labels[id] } : id),
                usedPct: event ? pct * 100 : pct,
                resetsAt: ts,
            });
        }
        q.allowed = event
            ? v.status === 'rejected'
                ? false
                : w.size && ['allowed', 'allowed_warning'].includes(v.status)
                  ? true
                  : null
            : v.rate_limits_available !== true || !w.has('five_hour') || invalid
              ? null
              : !(locked || [...w.values()].some(x => x.usedPct >= 100));
        if (event && v.status === 'rejected' && sec(v.resetsAt) != null) q.rejectedReset = sec(v.resetsAt)!;
        if (event && q.allowed === false && !q.rejectedReset && prev?.rejectedReset)
            q.rejectedReset = prev.rejectedReset;
        if (typeof v.subscription_type === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(v.subscription_type))
            q.plan = v.subscription_type;
        else if (prev?.plan) q.plan = prev.plan;
    }
    if (updated && (prev?.error || prev?.errorMsg)) {
        q.error = prev.error;
        if (prev.errorMsg) q.errorMsg = prev.errorMsg;
    }
    q.windows = source === 'claude-usage' && v.rate_limits_available !== true ? [] : [...w.values()];
    if (provider === 'claude') {
        // One event can straddle a reset. Accept the new sibling, but
        // never replace a live window with an already expired cycle.
        // Only event-to-event: a check must stand on its own for release.
        if (
            source === 'claude-event' &&
            prev?.source === 'claude-event' &&
            windowRows(q, observedAt).some(w => w.current)
        ) {
            q.windows = q.windows.map(row => {
                if (row.resetsAt == null || row.resetsAt > observedAt) return row;
                const retained = prev.windows.find(w => w.id === row.id && validWindow(prev, w));
                const reading = windowReading(prev, row.id);
                if (
                    !retained ||
                    readingState(prev, reading.observedAt, observedAt, retained.resetsAt) !== 'available'
                )
                    return row;
                (q.windowReadings ??= {})[row.id] = reading;
                return retained;
            });
        }
        q.claudeHistory = readingHistory(prev, q);
        if (source === 'claude-usage') {
            const stale = windowRows(q, observedAt).some(w => !w.current);
            if (stale) q.allowed = null;
            const rawLimits = v.rate_limits ?? v.rateLimits;
            const formatError =
                rawLimits != null &&
                (typeof rawLimits !== 'object' ||
                    Array.isArray(rawLimits) ||
                    Object.entries(rawLimits).some(([k, x]) =>
                        x == null ? false : !(k === 'limits' && Array.isArray(x) && x.length === 0),
                    ));
            const reason = stale
                ? 'reset'
                : v.rate_limits_available !== true
                  ? 'unavailable'
                  : q.windows.length
                    ? 'partial'
                    : formatError
                      ? 'format'
                      : 'empty';
            q.claudeQuery =
                q.allowed == null
                    ? { at: observedAt, result: 'unconfirmed', reason }
                    : { at: observedAt, result: 'confirmed' };
        } else q.claudeQuery = prev?.claudeQuery;
    }
    return q;
}
// An agy window limits its model family, not every model on the island.
export function agyGroup(model: string) {
    return /gemini/i.test(model) ? 'gemini' : /claude|gpt|opus|sonnet/i.test(model) ? '3p' : undefined;
}

// Neither expiry nor fresh credit authorizes a retry.
export const quotaLifetime = 30 * 60_000;
export function readingState(
    q: Quota | undefined,
    at: number | undefined,
    now: number,
    reset?: number | null,
): CapabilityState {
    if (q?.error || q?.errorMsg) return 'failed';
    if (at == null) return 'unknown';
    if (
        (q && (!Number.isFinite(q.observedAt) || q.observedAt > now || at > q.observedAt)) ||
        !Number.isFinite(at) ||
        at <= 0 ||
        at > now ||
        !Number.isFinite(now) ||
        now - at >= quotaLifetime ||
        (reset != null && (!Number.isFinite(reset) || reset <= now))
    )
        return 'stale';
    return 'available';
}

// A model can draw on both a shared and a family-specific window. Do not sum
// percentages, use another family's balance, or treat an alias as ordinary Codex.
export function quotaForModel(q: Quota | undefined, model: string): Quota | undefined {
    if (!q || (q.source !== 'turn-limit' && !sourceMatches(q.provider, q.source))) return;
    const family = model.match(/opus|sonnet|haiku/i)?.[0].toLowerCase();
    const group = agyGroup(model);
    const selected = (w: QuotaWindow) => {
        if (q.provider === 'codex') return w.id === 'primary' || w.id === 'secondary';
        if (q.provider === 'acp') {
            if (w.id === 'grok-usage') return windowReading(q, w.id).source === 'grok-usage';
            return !!group && w.id.startsWith(group + '-');
        }
        return w.id === 'five_hour' || w.id === 'seven_day' || (!!family && w.id === 'seven_day_' + family);
    };
    const windows = q.windows.filter(w => validWindow(q, w) && selected(w));
    // Claude's aggregate false may refer solely to another model's weekly cap.
    const full = (w: QuotaWindow) => !w.inactive && (w.usedPct >= 100 || w.locked);
    const other =
        q.source === 'claude-usage' && q.allowed === false && q.windows.some(full) && !windows.some(full);
    return {
        ...q,
        windows,
        allowed:
            other || (q.source === 'claude-event' && q.allowed === true && !windows.length)
                ? null
                : q.allowed,
        ...(q.provider === 'acp' && {
            agyHistory: q.agyHistory?.filter(
                w => selected(w) && w.source === 'agy-usage' && Number.isFinite(w.usedPct) && w.usedPct >= 0,
            ),
            incompleteGroups: q.incompleteGroups?.filter(g => g === group),
        }),
        ...(q.provider === 'claude' &&
            q.claudeHistory && {
                claudeHistory: q.claudeHistory.filter(
                    w =>
                        selected(w) &&
                        historySource('claude', w.source) &&
                        Number.isFinite(w.usedPct) &&
                        w.usedPct >= 0,
                ),
            }),
    };
}

// The query records what happened at read time. Expiry is evaluated
// independently at display time and never upgrades a partial reading.
export function queryFor(q: Quota) {
    if (q.provider === 'claude') return q.claudeQuery;
    if (q.grokQuery) return q.grokQuery;
    const query = q.agyQuery;
    if (!query || query.result !== 'measured') return query;
    const rows = windowRows({ ...q, observedAt: query.at }, query.at).filter(w => !w.inactive);
    if (!rows.length || rows.some(w => !w.current) || q.incompleteGroups?.length) {
        const reason = !rows.length ? 'empty' : rows.some(w => !w.current) ? 'reset' : 'partial';
        return { at: query.at, result: 'unconfirmed', reason } as const;
    }
    return query;
}

export function quotaEvidence(q?: Quota) {
    if (!q || q.provider === 'codex')
        return { observedAt: q?.observedAt || null, source: q?.observedAt ? q.source : null };
    const latest = windowRows(q)
        .filter(w => w.current)
        .sort((a, b) => b.observedAt - a.observedAt)[0];
    const query = queryFor(q);
    return {
        observedAt: latest?.observedAt ?? null,
        source: latest?.source ?? null,
        ...(query && {
            query: { at: query.at, result: query.result, ...(query.reason && { reason: query.reason }) },
        }),
    };
}

export function windowRows(q?: Quota, now = Date.now()) {
    if (!q) return [];
    return q.windows
        .filter(w => validWindow(q, w))
        .map(w => {
            const { source, observedAt } = windowReading(q, w.id);
            const state = readingState(q, observedAt, now, w.resetsAt);
            return {
                ...w,
                remainingPct: remainingPct(w.usedPct),
                source,
                observedAt,
                state,
                current: !w.inactive && state === 'available',
            };
        });
}
// For creating a new reservation, never recycle an old countdown. An existing
// hold or armed job survives expiry; the deadline can request a read, not a retry.
export function reservationQuota(q: Quota | undefined, now = Date.now()): Quota | undefined {
    if (!q || readingState(q, q.observedAt, now) !== 'available') return;
    return {
        ...q,
        windows: windowRows(q, now).filter(w => w.current),
        unconfirmed: undefined,
        rejectedReset: q.rejectedReset && q.rejectedReset > now ? q.rejectedReset : undefined,
    };
}
function windowMeter(q: Quota | undefined, now: number) {
    const windows = windowRows(q, now).filter(w => !w.inactive);
    const current = windows.filter(w => w.current);
    const state: CapabilityState = current.length
        ? 'available'
        : (windows[0]?.state ?? readingState(q, undefined, now));
    const usedPct = current.length ? Math.max(...current.map(w => w.usedPct)) : undefined;
    return {
        state,
        windows,
        ...(usedPct != null ? { usedPct, remainingPct: remainingPct(usedPct) } : {}),
    };
}

export type QuotaViewState =
    | 'available'
    | 'exhausted'
    | 'auth_required'
    | 'unavailable'
    | 'empty'
    | 'stale'
    | 'failed'
    | 'unread'
    | 'unsupported';

// Never show an old account under another edit of the same island.
export function islandReading(s: Pick<Snapshot, 'settings' | 'quota'>, i: Island) {
    const saved = s.settings.islands.find(x => x.id === i.id);
    if (
        !saved ||
        !canRefresh(i) ||
        saved.provider !== i.provider ||
        saved.preset !== i.preset ||
        saved.home !== i.home ||
        saved.exe !== i.exe ||
        !sameProxy(saved, i) ||
        JSON.stringify(saved.args) !== JSON.stringify(i.args)
    )
        return;
    return quotaForIsland(i, s.quota?.[i.id]);
}

// Canonical view model for cards, sidebar and island button.
// Keeps remaining percentage, genuine 0%, history separation and auth-only login gating consistent.
export function quotaView(
    s: Pick<Snapshot, 'settings' | 'quota' | 'models' | 'modelStatus' | 'acp' | 'loginBlocked'>,
    island: Island,
    model?: string,
    now = Date.now(),
) {
    if (!canRefresh(island)) {
        return {
            state: 'unsupported' as QuotaViewState,
            canRefresh: false,
            needsLogin: false,
            windows: [] as ReturnType<typeof windowRows>,
            currentWindows: [] as ReturnType<typeof windowRows>,
            displayWindows: [] as DisplayWindow[],
            displayRemainingPct: undefined as number | undefined,
            primaryRemainingPct: undefined as number | undefined,
            history: [] as (History[number] & { remainingPct: number; expired: boolean })[],
            query: undefined as QuotaQuery | undefined,
            observedAt: null as number | null,
            source: null as Quota['source'] | null,
            plan: undefined as string | undefined,
            allowed: null as boolean | null,
            isLiveEvent: false,
            error: undefined as string | undefined,
            errorMsg: undefined as Msg | undefined,
        };
    }
    const raw = islandReading(s, island);
    const route = quotaRoute(s, island, model, now).model;
    // With no default, show both agy model families without pretending
    // either of them has been chosen for dispatch.
    const selected =
        raw && !route && isAgy(island)
            ? {
                  ...raw,
                  windows: raw.windows.filter(w => /^(gemini|3p)-(5h|weekly)$/.test(w.id)),
                  agyHistory: raw.agyHistory?.filter(
                      w => w.source === 'agy-usage' && /^(gemini|3p)-(5h|weekly)$/.test(w.id),
                  ),
              }
            : quotaForModel(raw, route);
    const windows = windowRows(selected, now);
    const currentWindows = windows.filter(w => w.current);
    const query = selected ? queryFor(selected) : undefined;
    const rawHistory =
        selected?.provider === 'claude'
            ? selected.claudeHistory
            : isGrokUsage(island)
              ? selected?.grokHistory?.filter(w => w.id === 'grok-usage' && w.source === 'grok-usage')
              : selected?.agyHistory;
    const history = (rawHistory ?? [])
        .filter(
            w =>
                !w.inactive &&
                Number.isFinite(w.usedPct) &&
                w.usedPct >= 0 &&
                w.observedAt <= now &&
                readingState(undefined, w.observedAt, w.observedAt, w.resetsAt) === 'available' &&
                !currentWindows.some(row => row.id === w.id),
        )
        .map(w => ({
            ...w,
            remainingPct: remainingPct(w.usedPct),
            expired: readingState(undefined, w.observedAt, now, w.resetsAt) !== 'available',
        }));
    const needsLogin =
        !currentWindows.length &&
        !selected?.autoPaused &&
        !!(selected?.authRequired || query?.reason === 'auth' || s.loginBlocked?.includes(island.id));
    const avail = availability(selected, now);
    const exhausted =
        avail === 'relay.quotaExhausted' || currentWindows.some(w => w.usedPct >= 100 || !!w.locked);
    let state: QuotaViewState;
    if (needsLogin) state = 'auth_required';
    else if (!selected) state = s.quota?.[island.id] ? 'unavailable' : 'unread';
    else if (selected.error || selected.errorMsg) state = 'failed';
    else if (exhausted) state = 'exhausted';
    else if (currentWindows.length) state = 'available';
    else if (query?.result === 'failed') state = query.reason === 'auth' ? 'auth_required' : 'failed';
    else if (query?.reason === 'unavailable') state = 'unavailable';
    else if (query?.reason === 'empty') state = 'empty';
    else if (
        query?.reason === 'reset' ||
        windows.some(w => !w.inactive && w.state === 'stale') ||
        avail === 'evidence.stale'
    )
        state = 'stale';
    else state = 'empty';

    // References never become current windows, a query success or an authorization.
    // Old measurements can outlive the freshness TTL but not a known reset.
    const rows = new Map<string, DisplayWindow>();
    if (
        !needsLogin &&
        !selected?.authRequired &&
        !selected?.autoPaused &&
        !s.loginBlocked?.includes(island.id)
    ) {
        for (const w of [...history, ...windows]) {
            const liveCycle =
                w.resetsAt == null
                    ? now - w.observedAt < quotaLifetime
                    : Number.isFinite(w.resetsAt) && w.resetsAt > now;
            if (
                !liveCycle ||
                w.inactive ||
                w.observedAt > now ||
                w.observedAt <= 0 ||
                !Number.isFinite(w.observedAt) ||
                !Number.isFinite(w.remainingPct) ||
                !selected ||
                selected.observedAt > now ||
                w.observedAt > selected.observedAt ||
                (rows.get(w.id)?.observedAt ?? 0) > w.observedAt
            )
                continue;
            rows.set(w.id, { ...w, current: 'current' in w && w.current });
        }
    }
    const displayWindows = [...rows.values()];
    const displayRemainingPct = displayWindows.length
        ? Math.min(...displayWindows.map(w => w.remainingPct))
        : undefined;
    const latest = [...currentWindows].sort((a, b) => b.observedAt - a.observedAt)[0];
    const primaryRemainingPct = currentWindows.length
        ? Math.min(...currentWindows.map(w => w.remainingPct))
        : undefined;
    return {
        state,
        canRefresh: true,
        needsLogin,
        windows,
        currentWindows,
        displayWindows,
        displayRemainingPct,
        primaryRemainingPct,
        history,
        query,
        observedAt: latest?.observedAt ?? null,
        source: latest?.source ?? null,
        plan: selected?.plan,
        allowed: selected?.allowed ?? null,
        isLiveEvent: currentWindows.some(w => w.source === 'claude-event' || w.source === 'codex-updated'),
        error: selected?.error,
        errorMsg: selected?.errorMsg,
    };
}

export function quotaMeter(q: Quota | undefined, model = '', now = Date.now()) {
    q = quotaForModel(q, model);
    const account = q?.provider === 'codex' ? q : undefined;
    function field<T extends CodexReading>(value: T | undefined, reset?: number | null) {
        const state = readingState(
            account,
            value && sourceMatches('codex', value.source) ? value.observedAt : undefined,
            now,
            reset,
        );
        const current: Partial<T> = state === 'available' && value ? value : {};
        return { ...current, state };
    }
    const resets =
        account?.resetCreditReading && account.resetCredits != null
            ? { ...account.resetCreditReading, count: account.resetCredits }
            : undefined;
    return {
        limits: windowMeter(q, now),
        availability: availability(q, now),
        creditRead: account?.source === 'codex-read' || account?.source === 'codex-updated',
        credits: field(account?.credits),
        individualLimit: field(account?.individualLimit, account?.individualLimit?.resetsAt),
        resetCredits: field(resets),
    };
}
export function groupedUsage(q: Quota | undefined, model: string, now = Date.now()) {
    if (q?.provider !== 'acp') return;
    const groups = ['gemini', '3p'].flatMap(id => {
        const windows = [...q.windows, ...(q.unconfirmed ?? [])].filter(
            w => !w.inactive && w.id.startsWith(id + '-'),
        );
        if (!windows.length) return [];
        // A deadline is not evidence of availability. Only a new read releases a full bucket.
        const current = windows.filter(
            w => w.usedPct >= 100 || !w.resetsAt || w.resetsAt <= q.observedAt || w.resetsAt > now,
        );
        const usedPct = Math.max(0, ...current.map(w => w.usedPct));
        const full = current.filter(w => w.usedPct >= 100);
        const resetsAt =
            full.length && full.every(w => w.resetsAt && w.resetsAt > now)
                ? Math.max(...full.map(w => w.resetsAt!))
                : null;
        // Keep the existing numeric art signal independent from the current measured value.
        const meter = windowMeter({ ...q, windows: q.windows.filter(w => w.id.startsWith(id + '-')) }, now);
        return [
            {
                id,
                windows,
                usedPct,
                state: meter.state,
                currentPct: meter.usedPct,
                blocked: full.length > 0,
                resetsAt,
            },
        ];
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
export function availability(q?: Quota, now = Date.now()) {
    if (!q) return 'ledger.notReadYet';
    if (q.source !== 'turn-limit' && !sourceMatches(q.provider, q.source)) return 'meter.noSource';
    const state = readingState(q, q.observedAt, now, q.rejectedReset);
    if (state === 'failed') return 'evidence.failed';
    const rows = windowRows(q, now).filter(w => !w.inactive);
    if (!rows.length && (q.source === 'agy-usage' || q.source === 'claude-usage') && q.allowed == null)
        return 'ledger.notConfirmed';
    if (state !== 'available' || (rows.length && !rows.some(w => w.current))) return 'evidence.stale';
    if (q.source === 'claude-usage' && q.allowed === true && rows.some(w => !w.current))
        return 'evidence.stale';
    if (q.source === 'codex-updated') return 'ledger.notConfirmed';
    if (q.allowed === false) return 'relay.quotaExhausted';
    return q.allowed === true && !q.awaitingRead ? 'ledger.available' : 'ledger.notConfirmed';
}
export const confirmNeeded = (q: Quota | undefined, effort: string, now = Date.now()) =>
    availability(q, now) === 'relay.quotaExhausted' ||
    (['xhigh', 'max'].includes(effort) && windowRows(q, now).some(w => w.current && w.usedPct >= 80));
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
export const quotaSource: Record<HistorySource, string> = {
    'claude-session': 'r61Meter.sessionCache',
    'agy-usage': 'quota.manualRead',
    'grok-usage': 'quota.manualRead',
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
// Use the thread override when present; otherwise retain the existing
// user preference. Callers must also verify the original paused turn.
export const resumeOnRefresh = (t: Pick<Thread, 'autoResume'>, global?: boolean) =>
    t.autoResume ?? global ?? false;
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
