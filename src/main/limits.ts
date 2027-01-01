import { conversationIsland, isAgy, isEndpoint } from '../shared/agents';
import { sameProxy } from '../shared/cli-proxy';
import {
    activeRead,
    applicable,
    dispatchCheckAt,
    exhaustedWindow,
    reliableRead,
    reliableGroup,
    retainRestrictions,
    resetCheckAt,
    resetTarget,
} from '../shared/reset-once';
import { pendingDelivery } from '../shared/thread-lock';
import { QuotaWakeup } from './quota-wakeup';
import { category } from './providers/normalize';
import { removalPending } from '../shared/types';
import { readAgy, AgyVerify } from './providers/agy-usage';
import { readGrokUsage } from './providers/grok-usage';
import { legacyQuotaWindow } from '../shared/i18n/legacy';
import { agyGroup, pauseMessage, groupedUsage, type QuotaWakeup as WaitingGroup } from '../shared/quota';
import {
    tr,
    MessageError,
    errorValue,
    resumeMessage,
    fields,
    msg as makeMsg,
    concat,
    type Msg,
} from '../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { atomic, check, sameCatalog, validOptions } from './store';
import type { Service } from './service';
import { Codex } from './providers/codex';
import { readClaude } from './providers/claude';
import {
    normalizeQuota,
    addClaudeSessionHistory,
    canRefresh,
    quotaForIsland,
    quotaForModel,
    quotaRoute,
    readingState,
    readingHistory,
    reservationQuota,
    islandSource,
    isGrokUsage,
    windowRows,
    cycle,
    level,
    stamp,
    resetAt,
    blocked,
    pauseLabel,
    budgetLabel,
    type Budget,
    type Quota,
    type QuotaQuery,
    type QuotaWindow,
    resumeText,
    resumeOnRefresh,
} from '../shared/quota';
import type { Thread, Event } from '../shared/types';
import { assignmentUsage, overview, ledger, tokenSum } from '../shared/ledger';
import { blockers, current, type Task, type Assignment } from '../shared/tasks';

// Only windows that were current when received can establish a hold. Once
// established, neither clock expiry nor a failed re-read can release it.
function restrictions(q: Quota): Quota {
    const windows = q.windows.filter(w => {
        const at = q.windowReadings?.[w.id]?.observedAt ?? q.observedAt;
        return readingState(undefined, at, q.observedAt, w.resetsAt) === 'available';
    });
    return { ...q, windows };
}

function isQuotaTimeout(e: unknown) {
    if (
        e instanceof MessageError &&
        ['provider.quotaReadTimedOut', 'polish.agyTimeout'].includes(e.messageMsg.code)
    )
        return true;
    const text = e instanceof Error ? e.message : String(e ?? '');
    return /\bETIMEDOUT\b|timed?\s*out/i.test(text);
}

// Only retain known diagnostics. Raw provider errors may include
// request content, credentials or paths.
function quotaFailure(e: unknown, agy: boolean): Msg {
    if (e instanceof MessageError) {
        const { code, args } = e.messageMsg;
        if (
            [
                'polish.agyVerify',
                'polish.agySilent',
                'polish.agyTimeout',
                'provider.quotaReadTimedOut',
            ].includes(code)
        )
            return { code };
        if (code === 'polish.agyError') {
            const detail = args?.detail;
            return makeMsg('polish.agyError', {
                detail: detail === 'Unsupported usage command' ? detail : 'agy',
            });
        }
    }
    if (isQuotaTimeout(e)) return makeMsg(agy ? 'polish.agyTimeout' : 'provider.quotaReadTimedOut');
    return makeMsg(agy ? 'r6Meter.agyFailed' : 'r6Meter.failed');
}

export class Limits {
    values: Record<string, Quota>;
    readonly wakeup: QuotaWakeup;
    private readonly resetReads = new Set<string>();
    private readonly resetRuns = new Map<string, { promise: Promise<unknown>; manual: boolean }>();
    private readonly readStarted = new Map<string, number>();
    private reads = new Map<
        string,
        {
            promise: Promise<Quota>;
            manual: boolean;
            originallyManual: boolean;
            startedAt: number;
            sessionFilled: boolean;
        }
    >();
    private manualFollowups = new Map<string, Promise<Quota>>();
    private readAt = new Map<string, number>();
    private holds = new Set<string>();
    private abort = new AbortController();
    close() {
        this.abort.abort();
    }
    model(id: string, model?: string) {
        return quotaRoute(this.s, this.s.island(id), model).model;
    }
    private pausedModel(t: Thread) {
        return quotaRoute(this.s, conversationIsland(this.s.island(t.island), t.options), t.options.model)
            .model;
    }
    private reservation(t: Thread, now = Date.now()) {
        const i = this.s.island(t.island);
        return reservationQuota(
            quotaForModel(quotaForIsland(i, this.values[i.id]), this.pausedModel(t)),
            now,
        );
    }
    // This validates a reading, never an execution grant.
    confirmed(id: string, q: Quota, now = Date.now()) {
        const island = this.s.island(id);
        if (
            q !== this.values[id] ||
            q.island !== id ||
            q.provider !== island.provider ||
            !islandSource(island, q.source) ||
            !reliableRead(q, now) ||
            readingState(q, q.observedAt, now) !== 'available'
        )
            return false;
        if (q.source === 'claude-usage') return true; // reliableRead already checked every window.
        // The explicit Codex permission can stand alone. A quota inferred from
        // windows cannot outlive those windows while a slot is unavailable.
        const rows = windowRows(q, now).filter(w => !w.inactive);
        if (q.source === 'agy-usage') return rows.some(w => w.current);
        return !rows.some(
            w => !w.current && (q.provider !== 'codex' || ['primary', 'secondary'].includes(w.id)),
        );
    }
    restrictions(id: string) {
        const q = this.values[id] && quotaForIsland(this.s.island(id), this.values[id]);
        return q && restrictions(q);
    }
    held(id: string, model?: string): boolean {
        return !!this.values[id] && this.routeHeld(id, this.model(id, model));
    }
    // Positive meter evidence is not a prerequisite for an already authorized action.
    // Keep login holds and route-specific, unelapsed provider limits independent
    // of the display TTL. Do not infer a new deadline from a stale percentage.
    executionHeld(id: string, model?: string, now = Date.now()): boolean {
        const q = this.restrictions(id);
        if (this.s.tasks.recovery.held(id) || q?.authRequired || q?.autoPaused) return true;
        if (!q) return false;
        if (q.rejectedReset && q.rejectedReset > now) return true;
        const windows = applicable(q, this.model(id, model));
        if (windows.some(w => w.resetsAt && w.resetsAt > now)) return true;
        // A live, explicit refusal with no reset is different from an absent reading.
        return q.source === 'claude-event' && q.allowed === false && !q.rejectedReset && !windows.length;
    }
    private routeHeld(id: string, actual: string): boolean {
        const q = this.restrictions(id);
        if (!q) return false;
        if (
            !q.awaitingRead &&
            !q.unconfirmed?.length &&
            !q.limitedGroups?.length &&
            q.source !== 'turn-limit' &&
            readingState(q, q.observedAt, Date.now()) !== 'available' &&
            q.provider !== 'acp'
        )
            return false;
        if (q.provider === 'acp') {
            if (!isAgy(this.s.island(id))) return blocked(q);
            const group = agyGroup(actual);
            return (
                !!q.limitedGroups?.some(g => g === '*' || !group || g === group) ||
                (group ? !!applicable(q, actual).length : !!groupedUsage(q, actual)?.blocked)
            );
        }
        if (q.provider === 'claude') {
            const windows = [...q.windows, ...(q.unconfirmed ?? [])].filter(exhaustedWindow);
            if (windows.length && !q.rejectedReset) return !!applicable(q, actual).length;
        }
        return this.holds.has(id) || blocked(q);
    }
    constructor(private s: Service) {
        this.wakeup = new QuotaWakeup(s);
        const f = this.file();
        const saved = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
        this.values = {};
        for (const i of s.db.settings.islands) {
            const q = quotaForIsland(i, saved[i.id]);
            if (!q) continue;
            this.values[i.id] = q;
            q.windows.forEach(legacyQuotaWindow);
            if (isAgy(i)) {
                if (q.source === 'agy-usage' && !q.agyHistory) {
                    // Migrate only readings valid on receipt, without re-dating them.
                    q.agyHistory = readingHistory(undefined, q);
                }
                q.allowed = null;
                delete q.awaitingRead;
            }
            if ((activeRead(q) || q.source === 'grok-usage') && !q.error && !q.errorMsg)
                this.readAt.set(q.island, q.observedAt);
            if (
                q.provider !== 'acp' &&
                (q.awaitingRead || (blocked(q) && readingState(q, q.observedAt, Date.now()) === 'available'))
            )
                this.holds.add(q.island);
        }
    }
    isReading(id: string) {
        return this.reads.has(id) || this.manualFollowups.has(id);
    }
    forget(id: string) {
        this.s.db.setTimedResume(id, false);
        this.wakeup.forget(id);
        this.readAt.delete(id);
        this.holds.delete(id);
        delete this.values[id];
        atomic(this.file(), this.values);
        this.s.monitor.box.close(i => i.kind === 'quota' && i.key.startsWith(`quota:${id}:`));
    }
    private file() {
        return path.join(this.s.db.root, 'quota.json');
    }
    // Receipt of a query result is not a new observation. Never re-date
    // the event, renew a reservation, or allow this path to release work.
    private recordCheck(current: Quota, check: QuotaQuery) {
        if (current.provider !== 'claude' && current.provider !== 'acp') return;
        const key = current.provider === 'claude' ? 'claudeQuery' : 'agyQuery';
        this.values[current.island] = {
            ...current,
            allowed: current.allowed === false ? false : null,
            [key]: check,
        };
        atomic(this.file(), this.values);
        this.s.pushIndex();
    }
    update = (id: string, source: Quota['source'], raw: any, session?: { at: number; body: object }) => {
        const island = this.s.db.settings.islands.find(i => i.id === id);
        if (this.s.closing || !island) return;
        if (source === 'turn-limit' ? raw?.provider !== island.provider : !islandSource(island, source))
            return;
        const prev = quotaForIsland(island, this.values[id]),
            wasHeld =
                this.held(id) ||
                !!prev?.awaitingRead ||
                !!prev?.limitedGroups?.length ||
                !!prev?.windows.some(exhaustedWindow) ||
                !!prev?.unconfirmed?.length;
        // A bare Claude heartbeat supplies no window. Keep the preceding active
        // reading, including its original expiry, rather than replacing it with
        // a passive authorization or revoking a still-valid queue reservation.
        if (
            source === 'claude-event' &&
            raw?.status === 'allowed' &&
            Object.keys(raw).length === 1 &&
            prev?.source === 'claude-usage' &&
            prev.allowed === true &&
            this.confirmed(id, this.values[id])
        )
            return;
        const q = normalizeQuota(id, source, raw, prev);
        if (q.provider === 'claude' && this.s.tasks.recovery.held(id))
            q.claudeHistory = q.claudeHistory?.filter(w => w.source !== 'claude-session');
        else if (session && source === 'claude-usage' && q.claudeQuery?.reason === 'empty')
            addClaudeSessionHistory(q, session);
        // Empty passive packets are not new observations. In particular
        // they cannot renew a countdown or hide a still-current event.
        if (
            source === 'claude-event' &&
            !q.windows.length &&
            q.allowed !== false &&
            (!prev || prev.source === 'claude-event')
        )
            return;
        // A reply containing only past cycles cannot supersede a newer,
        // still-current event. A refusal must still establish its hold.
        if (
            prev?.source === 'claude-event' &&
            q.windows.length &&
            q.allowed !== false &&
            !windowRows(q).some(w => w.current) &&
            windowRows(prev).some(w => w.current)
        ) {
            if (source === 'claude-usage' && q.claudeQuery) this.recordCheck(prev, q.claudeQuery);
            return;
        }
        const read = activeRead(q);
        if (q.provider === 'claude' || isAgy(island)) {
            // Keep stale rows for the UI, but don't let one create or clear
            // a restriction. Missing exhausted windows still need confirmation.
            const live = restrictions(q);
            if (source === 'agy-usage') {
                // Keep new restrictions, but only a complete matching group
                // may remove an old restriction.
                live.windows = live.windows.filter(
                    w => exhaustedWindow(w) || reliableGroup(q, w.id.split('-')[0]),
                );
            }
            retainRestrictions(live, prev && restrictions(prev));
            q.unconfirmed = live.unconfirmed;
            q.rejectedReset = live.rejectedReset;
        }
        if (q.provider === 'claude' && q.allowed === true && q.unconfirmed?.length) q.allowed = null;
        if (source === 'claude-usage' && q.claudeQuery && q.allowed === null)
            q.claudeQuery = {
                ...q.claudeQuery,
                result: 'unconfirmed',
                reason: q.claudeQuery.reason ?? 'partial',
            };
        if (isAgy(island)) {
            q.allowed = null;
            if (source === 'turn-limit') {
                const group = agyGroup(this.model(id, raw.model)) ?? '*';
                q.limitedGroups = [...new Set([...(prev?.limitedGroups ?? []), group])];
            } else if (prev?.limitedGroups) {
                q.limitedGroups = prev.limitedGroups.filter(g => g === '*' || !reliableGroup(q, g));
            }
        }
        if (source === 'codex-read' && q.allowed === true) {
            const ordinary = windowRows(quotaForModel(q, ''));
            if (ordinary.some(w => w.current && exhaustedWindow(w))) q.allowed = false;
            else if (ordinary.some(w => !w.current)) q.allowed = null;
        }
        if (read) {
            delete q.autoPaused;
            this.readAt.set(id, q.observedAt);
            const started = this.readStarted.get(id);
            if (
                started &&
                !this.resetReads.has(id) &&
                reliableRead(q) &&
                (wasHeld || this.s.db.quotaChecks[id]?.failed)
            )
                this.wakeup.manual(id, started);
        }
        if (q.provider !== 'acp' && blocked(q)) this.holds.add(id);
        if ((source === 'codex-read' || source === 'claude-usage') && q.allowed === true)
            this.holds.delete(id);
        if (q.provider !== 'acp' && this.holds.has(id)) q.awaitingRead = true;
        else delete q.awaitingRead;
        this.values[id] = q;
        atomic(this.file(), this.values);
        // A provider may revise the deadline. Never move a checking/confirmed job or
        // create a new reservation from a passive usage event.
        if (wasHeld && !q.error) {
            const changed: Thread[] = [];
            for (const t of this.s.db.state.threads) {
                const job = t.resetOnce;
                if (t.island !== id || job?.state !== 'armed') continue;
                const at = resetCheckAt(this.reservation(t), this.pausedModel(t));
                if (at && at !== job.at && at > q.observedAt) {
                    job.at = at;
                    changed.push(t);
                }
            }
            if (changed.length) this.saveSchedule(...changed);
        }
        if (this.s.db.settings.rawDays)
            fs.appendFileSync(
                path.join(this.s.db.root, 'raw', `quota-${id}.jsonl`),
                JSON.stringify({ t: q.observedAt, ...q, source }) + '\n',
            );
        this.alert(q);
        this.s.pushIndex();
        // A changing reading is not a dispatch event. Manual refresh and the
        // scheduler advance their own pre-existing work after the read settles.
    };
    private advanceIsland(id: string) {
        for (const task of this.s.tasks.tasks) {
            const affected = task.assignments.some(a => {
                const dest = a.recovery?.row.after ?? a;
                return dest.island === id && !this.held(id, dest.model);
            });
            const co = task.coordinator;
            if (affected || (co?.island === id && !this.held(id, co.options.model)))
                this.s.tasks.advance(task);
        }
    }
    alert(q: Quota, now = Date.now()) {
        const i = this.s.db.settings.islands.find(i => i.id === q.island);
        if (!i || !canRefresh(i)) return false;
        const rows = windowRows(quotaForModel(quotaForIsland(i, q), this.model(i.id)), now);
        const box = this.s.monitor.box,
            id = q.island;
        let changed = box.close(i => {
            if (i.kind !== 'quota' || !i.key.startsWith(`quota:${id}:`)) return false;
            const parts = i.key.split(':'),
                threshold = Number(parts.pop()),
                reset = parts.pop()!,
                w = rows.find(w => w.id === parts.slice(2).join(':'));
            return (
                !w?.current ||
                (i.quotaReset != null && i.quotaReset <= now) ||
                (!!w &&
                    (String(cycle(w.resetsAt)) !== reset
                        ? w.usedPct < threshold
                        : threshold === 80 && w.usedPct >= 95))
            );
        });
        if (this.s.db.settings.quota?.alerts)
            for (const w of rows) {
                if (!w.current) continue;
                const n = level(w.usedPct);
                if (
                    n &&
                    (!w.resetsAt || w.resetsAt > now) &&
                    !(n === 80 && box.has(`quota:${id}:${w.id}:${cycle(w.resetsAt)}:95`))
                )
                    changed =
                        box.add({
                            kind: 'quota',
                            quotaReset: w.resetsAt,
                            key: `quota:${id}:${w.id}:${cycle(w.resetsAt)}:${n}`,
                            ...fields(
                                'title',
                                makeMsg('limit.value1Value2QuotaValue3Used', {
                                    value1: this.s.island(id).name,
                                    value2: w.labelMsg ?? w.label,
                                    value3: Number(w.usedPct.toFixed(1)),
                                }),
                            ),
                            ...fields(
                                'detail',
                                w.resetsAt
                                    ? makeMsg('limit.resetsValue1', {
                                          value1: makeMsg('format.date', { value: w.resetsAt }),
                                      })
                                    : makeMsg('limit.unknownResetTime'),
                            ),
                        }) || changed;
            }
        return changed;
    }
    // Only the explicit UI action below bypasses the short cache and a prior account-verification error.
    refresh(id: string, force = false, manual = false): Promise<Quota> {
        const i = this.s.island(id),
            pending = this.reads.get(id);
        if (this.values[id]?.autoPaused) {
            if (!manual) return Promise.resolve(this.values[id]);
            force = true;
        }
        if (!canRefresh(i))
            return Promise.resolve(
                this.values[id] ?? {
                    island: id,
                    provider: i.provider,
                    windows: [],
                    allowed: null,
                    observedAt: 0,
                    source: 'turn-limit',
                },
            );
        const resetRun = this.resetRuns.get(id);
        if (pending || (manual && resetRun && !resetRun.manual)) {
            if (!manual || pending?.originallyManual) return pending!.promise;
            // Promote the in-flight background read / checkOnce so warm-session fallback
            // runs if Claude returns empty and checkOnce does not roll back a fresh reading.
            if (pending) pending.manual = true;
            if (resetRun) resetRun.manual = true;
            const queued = this.manualFollowups.get(id);
            if (queued) return queued;
            const beforeWait = this.values[id];
            const waitStarted = pending?.startedAt ?? Date.now();
            const followup = (async () => {
                await pending?.promise.catch(() => undefined);
                // Only wait for a pre-existing resetRun captured on entry; never dynamically await
                // a manual checkOnce registered after this refresh() call started (self-deadlock).
                await (resetRun?.promise.catch(() => undefined) ?? Promise.resolve());
                if (this.s.closing) return this.values[id];
                const after = this.values[id];
                // Never retry explicit auth revocation, verification pause, or unavailable account.
                if (after?.authRequired || after?.autoPaused || after?.claudeQuery?.reason === 'unavailable')
                    return after;
                const rolledBack = !after || after === beforeWait || after.observedAt < waitStarted;
                const transientError = !!(after?.error || after?.errorMsg);
                const claudeStillEmpty =
                    i.provider === 'claude' &&
                    after?.claudeQuery?.reason === 'empty' &&
                    !windowRows(after).some(w => w.current) &&
                    !pending?.sessionFilled;
                if (!rolledBack && !transientError && !claudeStillEmpty) return after;
                return this.refresh(id, true, true);
            })().finally(() => {
                if (this.manualFollowups.get(id) === followup) this.manualFollowups.delete(id);
            });
            this.manualFollowups.set(id, followup);
            return followup;
        }
        const old = this.values[id];
        const now = Date.now(),
            lastRead = this.readAt.get(id);
        if (
            !force &&
            old &&
            !old.error &&
            !old.errorMsg &&
            readingState(old, old.observedAt, now) === 'available' &&
            lastRead != null &&
            now >= lastRead &&
            now - lastRead < 30000 &&
            !old.windows.some(
                w => !w.inactive && w.resetsAt != null && w.resetsAt > lastRead && w.resetsAt <= now,
            )
        )
            return Promise.resolve(old);
        const profile = { ...i, args: i.args?.slice() };
        const sameProfile = () => {
            const current = this.s.db.settings.islands.find(x => x.id === id);
            return !!(current && sameCatalog(profile, current) && sameProxy(profile, current));
        };
        const startedAt = Date.now();
        const grok = isGrokUsage(i);
        // A late success or error describes the query, not the newer
        // observation. Keep its receipt time, merge non-overlapping live
        // windows (e.g. a sibling at 0% remaining), never overwrite the newer
        // event, and never release an existing hold with superseded data.
        const superseded = (failed = false, response?: unknown, timedOut = false) => {
            const current = this.values[id];
            if (current === old) return false;
            if (grok) return true; // A late account result cannot replace a newer turn refusal.
            if (current && !activeRead(current)) {
                const at = Date.now();
                const querySource: Quota['source'] =
                    i.provider === 'acp'
                        ? 'agy-usage'
                        : i.provider === 'claude'
                          ? 'claude-usage'
                          : 'codex-read';
                const incoming =
                    !failed && response !== undefined
                        ? normalizeQuota(id, querySource, response, undefined, at)
                        : undefined;
                const reason: QuotaQuery['reason'] = timedOut
                    ? 'timeout'
                    : !failed && i.provider === 'claude'
                      ? incoming?.claudeQuery?.reason && incoming.claudeQuery.reason !== 'partial'
                          ? incoming.claudeQuery.reason
                          : 'superseded'
                      : 'superseded';
                const check: QuotaQuery = {
                    at,
                    result: failed ? 'failed' : 'unconfirmed',
                    reason,
                };
                const sampleAt = Math.min(startedAt, current.observedAt > 0 ? current.observedAt : at);
                const currentLiveIds = new Set(
                    windowRows(current, at)
                        .filter(w => w.current)
                        .map(w => w.id),
                );
                const missing = incoming
                    ? windowRows(incoming, at).filter(
                          w =>
                              w.current &&
                              readingState(undefined, sampleAt, at, w.resetsAt) === 'available' &&
                              !currentLiveIds.has(w.id) &&
                              !(
                                  current.unconfirmed?.some(u => u.id === w.id && exhaustedWindow(u)) &&
                                  !exhaustedWindow(w)
                              ) &&
                              !(
                                  i.provider === 'acp' &&
                                  current.limitedGroups?.some(g => g === '*' || w.id.startsWith(g + '-')) &&
                                  !exhaustedWindow(w)
                              ),
                      )
                    : [];
                if (missing.length) {
                    const readings: NonNullable<Quota['windowReadings']> = {};
                    const mergedIds = new Set(missing.map(w => w.id));
                    const keptWindows = current.windows.filter(w => !mergedIds.has(w.id));
                    for (const w of keptWindows) {
                        readings[w.id] = current.windowReadings?.[w.id] ?? {
                            observedAt: current.observedAt,
                            source: current.source,
                        };
                    }
                    const addedWindows: QuotaWindow[] = missing.map(w => {
                        readings[w.id] = { observedAt: sampleAt, source: querySource };
                        const row: QuotaWindow = {
                            id: w.id,
                            label: w.label,
                            ...(w.labelMsg ? { labelMsg: w.labelMsg } : {}),
                            usedPct: w.usedPct,
                            resetsAt: w.resetsAt,
                            ...(w.inactive ? { inactive: w.inactive } : {}),
                            ...(w.locked ? { locked: w.locked } : {}),
                            ...(w.limitUsd != null ? { limitUsd: w.limitUsd } : {}),
                            ...(w.usedUsd != null ? { usedUsd: w.usedUsd } : {}),
                            ...(w.remainingUsd != null ? { remainingUsd: w.remainingUsd } : {}),
                        };
                        return row;
                    });
                    const newlyExhausted = missing.some(exhaustedWindow);
                    const merged: Quota = {
                        ...current,
                        observedAt: current.observedAt > 0 ? current.observedAt : sampleAt,
                        windows: [...keptWindows, ...addedWindows],
                        windowReadings: readings,
                        allowed:
                            i.provider === 'acp'
                                ? null
                                : newlyExhausted || current.allowed === false
                                  ? false
                                  : null,
                        ...(i.provider === 'claude' ? { claudeQuery: check } : {}),
                        ...(i.provider === 'acp' ? { agyQuery: check } : {}),
                    };
                    if (newlyExhausted && i.provider !== 'acp') {
                        this.holds.add(id);
                        merged.awaitingRead = true;
                    }
                    if (i.provider === 'claude') {
                        merged.claudeHistory = readingHistory(current, merged);
                        if (this.s.tasks.recovery.held(id))
                            merged.claudeHistory = merged.claudeHistory?.filter(
                                w => w.source !== 'claude-session',
                            );
                    } else if (i.provider === 'acp') {
                        merged.agyHistory = readingHistory(current, merged);
                    }
                    this.values[id] = merged;
                    atomic(this.file(), this.values);
                    this.alert(merged);
                    this.s.pushIndex();
                } else {
                    this.recordCheck(current, check);
                }
            }
            return true;
        };
        const run = async () => {
            if (this.abort.signal.aborted) throw Error('Quota reader closed');
            const cwd = path.join(this.s.db.root, 'quota-cwd');
            fs.mkdirSync(cwd, { recursive: true });
            try {
                if (grok) {
                    const account = await readGrokUsage(
                        i,
                        cwd,
                        this.abort.signal,
                        this.s.cliVersions[id]?.version,
                    );
                    if (this.s.closing || !sameProfile()) throw Error('Quota reader closed');
                    if (!superseded()) this.update(id, 'grok-usage', account);
                } else if (i.provider === 'acp') {
                    const groups = await readAgy(i, cwd, this.abort.signal);
                    if (this.s.closing || !sameProfile()) throw Error('Quota reader closed');
                    if (!superseded(false, groups)) this.update(id, 'agy-usage', groups);
                } else if (i.provider === 'claude') {
                    // A callback belongs to one request. Do not let a delayed success
                    // undo a newer refusal, or publish into a replacement profile.
                    let response: unknown;
                    await readClaude(
                        i,
                        cwd,
                        {
                            ...this.s.hooks,
                            quota: (key, source, raw) => {
                                if (key !== id || this.s.closing || !sameProfile()) return;
                                if (source === 'claude-usage') response = raw;
                                else if (source === 'claude-event') this.update(id, source, raw);
                            },
                        },
                        this.abort.signal,
                    );
                    if (this.s.closing || !sameProfile()) throw Error('Quota reader closed');
                    // Only fill an empty manual check (including a background check promoted by a manual click).
                    // Never use a session's remembered numbers to release work or displace a live event.
                    const effectiveManual = this.reads.get(id)?.manual ?? manual;
                    const candidate =
                        effectiveManual &&
                        old === this.values[id] &&
                        !this.s.tasks.recovery.held(id) &&
                        response != null &&
                        normalizeQuota(id, 'claude-usage', response).claudeQuery?.reason === 'empty'
                            ? this.s.idleClaudeForUsage(id)
                            : undefined;
                    const session = await candidate?.readIdleUsage(profile, this.abort.signal);
                    if (
                        session &&
                        windowRows(
                            normalizeQuota(id, 'claude-usage', session.body, undefined, session.at),
                            Date.now(),
                        ).some(w => w.current)
                    ) {
                        const active = this.reads.get(id);
                        if (active) active.sessionFilled = true;
                    }
                    if (this.s.closing || !sameProfile()) throw Error('Quota reader closed');
                    if (!superseded(false, response)) this.update(id, 'claude-usage', response, session);
                } else {
                    let a = this.s.pool.get(id) as Codex | undefined;
                    if (!a) {
                        a = new Codex(this.s.hooks);
                        this.s.pool.set(id, a);
                    }
                    let response: unknown;
                    let captured = false;
                    await a.read(i, cwd, (key, source, raw) => {
                        if (key !== id || this.s.closing || !sameProfile()) return;
                        if (source === 'codex-read') {
                            captured = true;
                            response = raw;
                        }
                    });
                    if (this.s.closing || !sameProfile()) throw Error('Quota reader closed');
                    if (captured && !superseded(false, response)) this.update(id, 'codex-read', response);
                }
            } catch (e) {
                if (this.s.closing || !sameProfile()) throw e;
                const authInput =
                    e instanceof MessageError
                        ? [e.messageMsg.code, e.message]
                        : e instanceof Error
                          ? [e.message, (e as { code?: unknown }).code]
                          : e;
                const login = category(authInput) === 'auth';
                const authNeeded = login || e instanceof AgyVerify;
                const timedOut = !authNeeded && isQuotaTimeout(e);
                if (login) {
                    this.s.tasks.recovery.hold(i);
                    this.s.db.save();
                }
                // A late diagnostic must not bypass an explicit auth requirement or verification pause.
                if (i.provider !== 'codex' && !authNeeded && superseded(true, undefined, timedOut))
                    return this.values[id];
                let q = this.values[id] ?? {
                    island: id,
                    provider: i.provider,
                    windows: [],
                    allowed: null,
                    observedAt: 0,
                    source:
                        i.provider === 'acp'
                            ? grok
                                ? 'grok-usage'
                                : 'agy-usage'
                            : i.provider === 'claude'
                              ? 'claude-usage'
                              : 'codex-read',
                };
                if (i.provider === 'claude') {
                    const prev = quotaForIsland(i, this.values[id]);
                    q = normalizeQuota(id, 'claude-usage', {}, prev);
                    if (this.s.tasks.recovery.held(id))
                        q.claudeHistory = q.claudeHistory?.filter(w => w.source !== 'claude-session');
                    retainRestrictions(q, prev && restrictions(prev));
                    if (this.holds.has(id)) q.awaitingRead = true;
                    q.claudeQuery = {
                        at: q.observedAt,
                        result: 'failed',
                        ...(login ? { reason: 'auth' } : timedOut ? { reason: 'timeout' } : {}),
                    };
                }
                if (i.provider === 'acp')
                    q = {
                        ...q,
                        [grok ? 'grokQuery' : 'agyQuery']: {
                            at: Date.now(),
                            result: 'failed',
                            ...(authNeeded ? { reason: 'auth' } : timedOut ? { reason: 'timeout' } : {}),
                        },
                    };
                const safe =
                    i.provider === 'codex'
                        ? login
                            ? makeMsg('quota.loginCodex')
                            : errorValue(e)
                        : login && i.provider === 'claude'
                          ? makeMsg('r7.quotaLogin')
                          : login && i.provider === 'acp' && !(e instanceof AgyVerify)
                            ? makeMsg(grok ? 'recovery.auth' : 'provider.antigravityIsNotSignedInRunAgy')
                            : quotaFailure(e, isAgy(i));
                this.values[id] = {
                    ...q,
                    errorMsg: undefined,
                    ...fields('error', safe),
                    ...(authNeeded ? { authRequired: true } : { authRequired: undefined }),
                    autoPaused: e instanceof AgyVerify || undefined,
                };
                atomic(this.file(), this.values);
                this.s.pushIndex();
            }
            this.readAt.set(id, Date.now());
            return this.values[id];
        };
        this.readStarted.set(id, startedAt);
        const entry = {
            promise: undefined as unknown as Promise<Quota>,
            manual,
            originallyManual: manual,
            startedAt,
            sessionFilled: false,
        };
        const p = run().finally(() => {
            if (this.reads.get(id) === entry) this.reads.delete(id);
            this.readStarted.delete(id);
        });
        entry.promise = p;
        this.reads.set(id, entry);
        return p;
    }
    totals(t: Task, a?: Assignment) {
        // The board projection itself checks budgets.
        const snap = this.s.snapshot(false);
        return tokenSum(a ? assignmentUsage(a, snap).total : overview(t, snap).at(-1)!.counts) ?? 0;
    }
    exhausted(t: Task, a?: Assignment) {
        return (
            this.s.db.settings.budgetAction === 'stop' &&
            !!((t.budget && this.totals(t) > t.budget) || (a?.budget && this.totals(t, a) > a.budget))
        );
    }
    preflight(t: Task, a?: Assignment) {
        check(!this.exhausted(t, a), tr('limit.budgetExhaustedRaiseTheLimitFirst'));
    }
    usage(t: Thread, turn: string, d: Event['data']) {
        if (((!['cli-final', 'cli-live'].includes(d.source) || d.estimated) && !d.reported) || d.unreported)
            return;
        const task = t.task ? this.s.tasks.task(t.task) : undefined,
            a = task?.assignments.find(a => a.id === t.assignment);
        if (!task?.budget && !a?.budget && !t.options.budget) return;
        const caps: [Budget['scope'], number | null | undefined, () => number, string][] = [
            ['task', task?.budget, () => this.totals(task!), String(task?.id)],
            ['assignment', a?.budget, () => this.totals(task!, a), String(a?.id)],
            [
                'turn',
                t.options.budget,
                () => tokenSum(ledger(this.s.db.logs[t.id]).turns.get(turn) ?? {}) ?? 0,
                t.id + ':' + turn,
            ],
        ];
        let changed = false;
        for (const [scope, cap, total, key] of caps) {
            if (!cap) continue;
            const used = total();
            if (used <= cap) continue;
            const b = { scope, cap, used };
            const created = this.s.monitor.add({
                kind: 'budget',
                key: `budget:${scope}:${key}` + (scope === 'turn' ? '' : ':' + cap),
                thread: t.id,
                turn,
                task: task?.id,
                assignment: a?.id,
                budget: b,
                ...(scope === 'task' ? { title: task!.title } : this.s.monitor.titleFields(t)),
                ...fields(
                    'detail',
                    makeMsg('budget.over', {
                        scope: {
                            code: { turn: 'budget.turn', assignment: 'task.assignment', task: 'ledger.task' }[
                                b.scope
                            ],
                        },
                        used: makeMsg('format.compact', { value: b.used }),
                        cap: makeMsg('format.compact', { value: b.cap }),
                    }),
                ),
            });
            if (created) changed = true;
            if (this.s.db.settings.budgetAction === 'warn') continue;
            if (this.s.island(t.island).provider === 'acp') continue; // Final-only accounting: gate future dispatch, never cancel after the fact.
            for (const r of this.s.active.values()) {
                if (scope === 'turn' && r.localTurn !== turn) continue;
                if ((scope === 'task' ? r.thread.task !== task?.id : r.thread.id !== t.id) || r.budget)
                    continue;
                r.budget = b;
                changed = true;
                if (!r.n.ended)
                    void this.s.stop(r.thread.id).catch(e => {
                        if (!r.n.ended)
                            r.n.emit('error', {
                                category: 'protocol',
                                ...fields(
                                    'message',
                                    makeMsg('limit.budgetStopFailedValue1', { value1: errorValue(e) }),
                                ),
                            });
                    });
            }
        }
        // Usage is already in the journal stream. Publish the index for new alerts
        // and stop requests; task-cap corrections can also change scheduled work.
        if (changed) this.s.pushIndex();
        else if (task?.budget && this.s.db.settings.budgetAction === 'stop') this.s.refreshWakeups();
    }
    last(t: Thread) {
        const rows = this.s.db.logs[t.id] ?? [];
        for (let i = rows.length - 1; i >= 0; i--)
            if (rows[i].kind === 'turn.ended' || rows[i].kind === 'turn.started') return rows[i];
    }
    waiting(t: Thread) {
        return (
            !t.council &&
            !removalPending(this.s.db.state, t.id) &&
            !t.relayTo &&
            this.last(t)?.data.status === 'limit'
        );
    }
    detail(t: Thread) {
        const job = t.resetOnce;
        if (job) {
            if (job.state === 'checking') return makeMsg('limit.onceChecking');
            if (job.state === 'queued') return makeMsg('limit.onceQueued');
            return makeMsg('limit.onceArmed', { time: makeMsg('format.date', { value: job.at }) });
        }
        if (isEndpoint(this.s.island(t.island)) || this.s.island(t.island).provider === 'acp')
            return makeMsg('limit.quotaUnconfirmedResumeManually');
        return concat(
            pauseMessage(this.reservation(t)),
            ' · ',
            resumeOnRefresh(t, this.s.db.settings.quota?.autoResume)
                ? makeMsg('limit.resumeAutomaticallyAtReset')
                : makeMsg('limit.autoResumeIsOff'),
        );
    }
    resume(t: Thread, auto = false) {
        check(this.waiting(t) && !this.s.active.has(t.id), tr('limit.thisThreadIsNotPausedForQuota'));
        const msg = resumeMessage(
            this.s.db.settings.language,
            this.s.db.settings.quota?.resumeText ?? resumeText,
        );
        if (t.assignment) {
            const task = this.s.tasks.task(t.task!),
                a = this.s.tasks.assignment(task, t.assignment);
            check(
                current(a)?.thread === t.id && current(a)?.status === 'paused' && !current(a)?.stopRequested,
            );
            this.s.tasks.launch(task, a, 'resume', msg, t.options, auto ? 'resume' : undefined);
        } else this.s.sendContinuation(t, msg, t.options, auto ? 'resume' : undefined);
    }
    private tryAutomatic(t: Thread, key: string, now: number) {
        if (t.task && t.assignment) {
            const task = this.s.tasks.task(t.task);
            const a = this.s.tasks.assignment(task, t.assignment);
            if (
                task.halted ||
                a.recovery ||
                blockers(task, a).length ||
                current(a)?.failure?.progress === 'unknown' ||
                current(a)?.status !== 'paused' ||
                current(a)?.stopRequested ||
                current(a)?.thread !== t.id
            )
                return;
        }
        const manual = (reason: NonNullable<Thread['resumeHold']>['reason'], msg: Msg) => {
            delete t.resetOnce;
            t.resumeHold = { turn: key, reason };
            this.s.db.save();
            const item = this.s.monitor.box.items.find(
                i => i.kind === 'limit' && i.thread === t.id && i.turn === key,
            );
            if (item) this.s.monitor.box.revise(item, msg);
            else
                this.s.monitor.box.add({
                    key: 'limit:' + t.id + ':' + key,
                    kind: 'limit',
                    thread: t.id,
                    turn: key,
                    ...this.s.monitor.titleFields(t),
                    ...fields('detail', msg),
                });
            this.s.pushIndex();
        };
        if (this.s.tasks.recovery.held(t.island)) {
            if (t.resetOnce) manual('blocked', makeMsg('recovery.auth'));
            return;
        }
        if (
            (this.s.db.logs[t.id] ?? []).filter(
                x => x.kind === 'message.done' && x.data.auto === 'resume' && x.at > now - 86400000,
            ).length >= 3
        ) {
            manual('attempts', makeMsg('limit.threeAutomaticResumesReachedResumeManually'));
            return;
        }
        // The original reservation or refresh preference authorizes this
        // specific paused turn. Missing readings grant nothing and veto nothing.
        if (this.executionHeld(t.island, this.pausedModel(t), now)) {
            manual('unknown', makeMsg('limit.resetTimeReachedButQuotaIsUnconfirmed'));
            return;
        }
        if (t.task) {
            const task = this.s.tasks.task(t.task);
            if (
                this.exhausted(
                    task,
                    task.assignments.find(a => a.id === t.assignment),
                )
            ) {
                manual('blocked', makeMsg('limit.budgetExhaustedRaiseTheLimitAndResume'));
                return;
            }
            if (
                t.assignment &&
                task.assignments.filter(a => current(a)?.status === 'running').length >= task.maxParallel
            )
                return;
        }
        try {
            if (t.resetOnce) {
                const i = conversationIsland(this.s.island(t.island), t.options);
                validOptions(t.options, i.provider, i.preset, this.s.models[i.id], i.model);
                delete t.resetOnce;
                this.s.db.save();
            }
            this.resume(t, true);
        } catch (e) {
            manual(
                'blocked',
                concat(
                    makeMsg('limit.cannotResumeAutomatically'),
                    (e as Error).message,
                    makeMsg('limit.resumeManually'),
                ),
            );
        }
    }
    private target(t: Thread, turn: string) {
        const db = this.s.db;
        if (
            this.s.closing ||
            this.s.active.has(t.id) ||
            this.s.preparing.has(t.id) ||
            !db.state.threads.includes(t) ||
            !this.waiting(t) ||
            this.last(t)?.turnId !== turn
        )
            return;
        const target = resetTarget(
            db.state,
            t,
            db.settings.islands.find(i => i.id === t.island),
        );
        return target?.turn === turn ? target : undefined;
    }
    private syncDetail(t: Thread) {
        const turn = this.last(t)?.turnId;
        const item = this.s.monitor.box.items.find(
            i => i.kind === 'limit' && i.thread === t.id && i.turn === turn && i.state === 'open',
        );
        if (!item || t.resumeHold) return false;
        Object.assign(item, fields('detail', this.detail(t)));
        return true;
    }
    saveSchedule(...threads: Thread[]) {
        if (threads.length) this.s.db.save();
        let dirty = false;
        for (const t of threads) dirty = this.syncDetail(t) || dirty;
        if (dirty) this.s.monitor.box.save();
        this.s.pushIndex();
    }
    // The task engine saves the halt and cancellations together. Inbox.add never revises an existing key.
    cancelScheduled(task: Task) {
        let dirty = false;
        for (const t of this.s.db.state.threads) {
            if (t.task !== task.id || !t.resetOnce) continue;
            delete t.resetOnce;
            dirty = this.syncDetail(t) || dirty;
        }
        if (dirty) this.s.monitor.box.save();
    }
    // Only the pause event and a deliberate opt-in can arm a turn. Cancellation,
    // relay or a task stop cannot be undone by the clock or a later quota update.
    planPaused(t: Thread) {
        if (this.armTimed(t)) this.saveSchedule(t);
    }
    private armTimed(t: Thread) {
        const db = this.s.db;
        // autoResume controls manual refresh only. An explicit timer is separate.
        if (!t.assignment || !db.timedResumeIslands.has(t.island) || t.resetOnce) return;
        const pause = this.last(t);
        const turn = pause?.turnId;
        if (!turn || !this.target(t, turn) || this.s.tasks.recovery.held(t.island)) return;
        const q = this.reservation(t, Math.max(pause.at, this.values[t.island]?.observedAt ?? 0));
        if (!q || readingState(q, q.observedAt, Date.now()) !== 'available') return;
        const at = resetCheckAt(q, this.pausedModel(t));
        // Catch up an existing pause on opt-in, but never reuse an expired
        // reading for a new failure or retry an already observed deadline.
        if (!at || at <= pause.at || at <= q.observedAt) return;
        t.resetOnce = { turn, at, state: 'armed', timed: true };
        return true;
    }
    setTimedResume(id: string, enabled: boolean) {
        const db = this.s.db;
        if (db.timedResumeIslands.has(id) === enabled) return;
        db.setTimedResume(id, enabled);
        const changed: Thread[] = [];
        for (const t of db.state.threads) {
            if (t.island !== id || !t.assignment) continue;
            if (enabled) {
                if (this.armTimed(t)) changed.push(t);
            } else if (t.resetOnce?.timed) {
                delete t.resetOnce;
                changed.push(t);
            }
        }
        this.saveSchedule(...changed);
    }
    schedule(t: Thread, turn: string, at: number | null) {
        if (at === null) {
            check(t.resetOnce?.turn === turn);
            delete t.resetOnce;
        } else {
            check(!t.resetOnce && this.target(t, turn), tr('limit.thisThreadIsNotPausedForQuota'));
            check(
                at === resetCheckAt(this.reservation(t), this.pausedModel(t)) && at > Date.now(),
                tr('limit.unknownResetTime'),
            );
            t.resetOnce = { turn, at, state: 'armed' };
        }
        this.saveSchedule(t);
    }
    private validJob(t: Thread, job: NonNullable<Thread['resetOnce']>) {
        if (this.s.closing || job !== t.resetOnce) return;
        const target = this.target(t, job.turn);
        if (!target) {
            delete t.resetOnce;
            if (this.s.db.state.threads.includes(t)) this.saveSchedule(t);
            return;
        }
        return target;
    }
    // The reservation, not a reading, keeps the turn's place across restarts.
    drain(task: Task) {
        const waiting = this.s.db.state.threads
            .filter(t => t.task === task.id && t.resetOnce?.state === 'queued')
            .sort((a, b) => a.resetOnce!.at - b.resetOnce!.at);
        for (const t of waiting) {
            const job = t.resetOnce!;
            if (!this.validJob(t, job)) continue;
            if (job.at <= Date.now()) this.tryAutomatic(t, job.turn, Date.now());
        }
    }
    private checkOnce(id: string, threads: Thread[], groups: WaitingGroup[], now: number, manual = false) {
        const jobs = threads.map(t => ({ t, job: t.resetOnce! }));
        this.resetReads.add(id);
        const state = { promise: undefined as unknown as Promise<unknown>, manual };
        const task = (async () => {
            try {
                const stillOwned = this.wakeup.begin(id, groups, now);
                for (const { job } of jobs) job.state = 'checking';
                if (jobs.length) this.saveSchedule(...threads);
                const before = this.values[id];
                const q = await this.refresh(id, true, manual).catch(() => undefined);
                if (this.s.closing || !stillOwned()) return;
                const deadline = Math.max(...jobs.map(x => x.job.at), ...groups.map(g => g.at!));
                const fresh = q && q !== before && q.observedAt >= deadline && this.confirmed(id, q);
                const authorized = state.manual || this.wakeup.authorized(id);
                if (
                    q &&
                    q === this.values[id] &&
                    before &&
                    activeRead(q) &&
                    !q.error &&
                    !authorized &&
                    !jobs.length
                ) {
                    // A cancelled response must not silently free the queue on the next advance.
                    this.values[id] = before;
                    if (before.awaitingRead || blocked(before)) this.holds.add(id);
                    atomic(this.file(), this.values);
                }
                this.wakeup.finish(id, authorized ? groups : [], !!fresh);
                const queued = new Set<Task>();
                const changed: Thread[] = [];
                for (const { t, job } of jobs) {
                    const target = this.validJob(t, job);
                    if (!target) continue;
                    const source = this.s.island(id).provider === 'codex' ? 'codex-read' : 'claude-usage';
                    if (
                        job.timed &&
                        fresh &&
                        q?.source === source &&
                        q.allowed === false &&
                        this.routeHeld(id, this.pausedModel(t))
                    ) {
                        // Only a newly confirmed, later reset can extend an island timer.
                        // A one-off reservation, failed check or the same deadline never retries.
                        const next = resetCheckAt(this.reservation(t), this.pausedModel(t));
                        if (next && next > job.at && next - 60000 > Date.now()) {
                            job.at = next;
                            job.state = 'armed';
                            changed.push(t);
                            continue;
                        }
                    }
                    // Claim the same authorized turn even after a missing, stale
                    // or failed query. drain() rechecks all live guards before send.
                    job.state = 'queued';
                    changed.push(t);
                    queued.add(target.task);
                }
                if (changed.length) this.saveSchedule(...changed);
                for (const t of queued) this.drain(t);
                if (authorized && groups.length) {
                    const ids = new Set(groups.flatMap(g => g.assignments.map(a => a.task)));
                    for (const task of this.s.tasks.tasks)
                        if (ids.has(task.id) && task.assignments.some(a => this.wakeup.released(a)))
                            this.s.tasks.advance(task);
                }
                return q;
            } finally {
                this.resetReads.delete(id);
                if (this.resetRuns.get(id) === state) this.resetRuns.delete(id);
            }
        })();
        state.promise = task;
        this.resetRuns.set(id, state);
        return task;
    }
    // An explicitly approved recovery has a durable row. Only the
    // original deadline, not a new reading, may wake it on the clock.
    recoveryAt(id: string, model?: string) {
        const q = this.restrictions(id);
        if (!q || !this.executionHeld(id, model)) return;
        const at = dispatchCheckAt(q, this.model(id, model));
        return at && at > Date.now() ? at : undefined;
    }
    private wakeRecoveries(now: number) {
        for (const task of this.s.tasks.tasks) {
            if (task.halted || task.phase !== 'active') continue;
            let due = false;
            for (const a of task.assignments) {
                const job = a.recovery;
                if (
                    !job ||
                    job.stale ||
                    typeof job.resumeAt !== 'number' ||
                    job.resumeAt > now ||
                    job.row.action !== 'resume'
                )
                    continue;
                const dest = job.row.after;
                const next = this.recoveryAt(dest.island, dest.model);
                job.resumeAt = next && next > now ? next : 'queued';
                due ||= job.resumeAt === 'queued';
            }
            if (due) this.s.tasks.advance(task);
        }
    }
    async tick(now: number) {
        if (this.s.closing) return;
        let dirty = false;
        for (const q of Object.values(this.values))
            if (this.s.db.settings.islands.some(i => i.id === q.island)) dirty = this.alert(q, now) || dirty;
        if (dirty) this.s.pushIndex();
        this.wakeRecoveries(now);
        await this.due(now);
    }
    private async due(now: number, manualId?: string) {
        const due = new Map<string, { threads: Thread[]; groups: WaitingGroup[] }>();
        const bucket = (id: string, at: number) => {
            if ((manualId && manualId !== id) || this.resetReads.has(id)) return;
            if (this.isReading(id) && (this.readStarted.get(id) ?? -Infinity) < at) return;
            const batch = due.get(id) ?? { threads: [], groups: [] };
            due.set(id, batch);
            return batch;
        };
        const tasks = new Set<Task>();
        for (const t of this.s.db.state.threads) {
            const job = t.resetOnce;
            if (!job || this.resetReads.has(t.island) || (manualId && manualId !== t.island)) continue;
            const target = this.validJob(t, job);
            if (!target) continue;
            if (job.at > now) continue;
            if (job.state === 'checking') {
                // The persisted claim predates any send; the request itself is
                // consumed before launch. Recover the place, never replay a read.
                job.state = 'queued';
                this.saveSchedule(t);
            }
            if (job.state === 'armed') {
                // refresh() shares in-flight reads. A manual read started before the deadline
                // cannot confirm this reservation; leave it armed for the next tick.
                if (this.s.tasks.recovery.held(t.island)) {
                    this.tryAutomatic(t, job.turn, now);
                    continue;
                }
                bucket(t.island, job.at)?.threads.push(t);
            } else tasks.add(target.task);
        }
        for (const task of tasks) this.drain(task);
        for (const g of this.wakeup.groups())
            if (g.status === 'scheduled' && g.at && g.at <= now) bucket(g.island, g.at)?.groups.push(g);
        const reads = [...due].map(([id, b]) => this.checkOnce(id, b.threads, b.groups, now, !!manualId));
        if (manualId && !reads.length) return this.refresh(manualId, true, true);
        const results = await Promise.all(reads);
        return results[0];
    }
    async manualRefresh(id: string) {
        const island = this.s.island(id);
        const now = Date.now();
        // A cached observation, a passive usage event, or a read predating a new pause
        // must never auto-resume a conversation. Snapshot only the waiting turns.
        const before = this.values[id];
        const wasHeld =
            this.held(id) ||
            !!before?.awaitingRead ||
            !!before?.limitedGroups?.length ||
            !!before?.unconfirmed?.length ||
            !!before?.windows.some(exhaustedWindow);
        const started = this.readStarted.get(id) ?? now;
        const pending =
            island.provider === 'acp' || isEndpoint(island)
                ? []
                : this.s.db.state.threads
                      .filter(
                          t =>
                              t.island === id &&
                              !t.resetOnce &&
                              this.waiting(t) &&
                              this.last(t)!.at <= started &&
                              !resetAt(this.reservation(t, now)) &&
                              !t.archivedAt &&
                              resumeOnRefresh(t, this.s.db.settings.quota?.autoResume),
                      )
                      .map(t => ({ t, last: this.last(t)! }))
                      .sort((a, b) => a.last.at - b.last.at);
        const q = await this.due(now, id);
        if (this.s.closing) return;
        if (q && q !== before && this.confirmed(id, q) && wasHeld) this.advanceIsland(id);
        for (const { t, last } of pending) {
            const key = last.turnId!;
            if (
                !this.s.db.state.threads.includes(t) ||
                t.archivedAt ||
                this.s.preparing.has(t.id) ||
                this.executionHeld(id, this.pausedModel(t)) ||
                t.resetOnce ||
                t.resumeHold?.turn === key ||
                this.s.active.has(t.id) ||
                !this.waiting(t) ||
                this.last(t)?.turnId !== key ||
                !resumeOnRefresh(t, this.s.db.settings.quota?.autoResume) ||
                pendingDelivery(this.s.db.state, t.id) ||
                (!!t.task && !!this.s.db.state.tasks.find(x => x.id === t.task)?.halted)
            )
                continue;
            this.tryAutomatic(t, key, Date.now());
        }
    }
}
