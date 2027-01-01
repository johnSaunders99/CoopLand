import { applicable, dispatchCheckAt, supportsTimedResume } from '../shared/reset-once';
import { current, type Assignment } from '../shared/tasks';
import {
    agyGroup,
    canRefresh,
    type Quota,
    type QuotaAction,
    type QuotaCheck,
    type QuotaWakeup as Group,
} from '../shared/quota';
import type { Service } from './service';
import { check } from './store';

// One local projection for the board and the clock. No stored copy of a task, prompt or
// grant: the last waiter leaving simply removes the deadline from the next projection.
export class QuotaWakeup {
    private checking = new Map<string, number[]>();
    constructor(private s: Service) {}

    private record(id: string): QuotaCheck {
        return (this.s.db.quotaChecks[id] ??= {});
    }
    configure(id: string, action: Exclude<QuotaAction, 'refresh'>) {
        this.s.island(id);
        check(
            !this.s.closing &&
                action &&
                typeof action === 'object' &&
                !Array.isArray(action) &&
                Object.keys(action).length === 1,
        );
        if ('timedResume' in action && Object.hasOwn(action, 'timedResume')) {
            check(typeof action.timedResume === 'boolean' && supportsTimedResume(this.s.island(id)));
            this.s.limits.setTimedResume(id, action.timedResume);
            return;
        } else if ('wake' in action && Object.hasOwn(action, 'wake')) {
            check(typeof action.wake === 'boolean');
            this.record(id).disabled = !action.wake;
        } else {
            check(
                'cancelAt' in action &&
                    Object.hasOwn(action, 'cancelAt') &&
                    Number.isSafeInteger(action.cancelAt) &&
                    this.groups().some(
                        g =>
                            g.island === id &&
                            g.at === action.cancelAt &&
                            (g.status === 'scheduled' || g.status === 'checking'),
                    ),
            );
            const state = this.record(id);
            (state.cancelled ??= []).push(action.cancelAt);
        }
        this.s.db.saveQuotaChecks();
        this.s.pushIndex();
    }
    forget(id: string) {
        this.checking.delete(id);
        const states = this.s.db.quotaChecks;
        if (!states[id]) return;
        if (states[id].disabled && this.s.db.settings.islands.some(i => i.id === id))
            states[id] = { disabled: true };
        else delete states[id];
        this.s.db.saveQuotaChecks();
    }
    private status(
        q: Quota,
        at: number | null,
        supported: boolean,
        weekly: boolean,
        missing: boolean,
    ): Group['status'] {
        const id = q.island,
            state = this.s.db.quotaChecks[id];
        if (this.s.tasks.recovery.held(id) || q.authRequired || q.autoPaused) return 'auth';
        if (!supported) return 'unsupported';
        if (state?.disabled) return 'disabled';
        if (at && state?.cancelled?.includes(at)) return 'cancelled';
        if (at && this.checking.get(id)?.includes(at)) return 'checking';
        if (at && at > (state?.through ?? 0)) return 'scheduled';
        if (q.error || q.errorMsg || state?.failed || missing) return 'failed';
        if (!at) return 'unknown';
        return weekly ? 'weekly' : 'exhausted';
    }
    groups() {
        const groups = new Map<string, Group>();
        const { limits, tasks, db } = this.s;
        if (!tasks || this.s.closing) return [];
        for (const t of tasks.tasks) {
            if (
                t.phase !== 'active' ||
                t.halted ||
                !t.autoDispatch ||
                t.assignments.filter(a => current(a)?.status === 'running').length >= t.maxParallel
            )
                continue;
            // Never-started assignments have no usage. Evaluate the shared task cap once.
            let overBudget: boolean | undefined;
            for (const a of t.assignments) {
                if (current(a)) continue;
                const dest = a.recovery?.row.after ?? a;
                const id = dest.island;
                if (!limits.held(id, dest.model) || this.released(a) || !tasks.quotaCandidate(t, a)) continue;
                const q = limits.restrictions(id);
                if (!q) continue;
                if ((overBudget ??= limits.exhausted(t))) break;
                const i = this.s.island(id);
                const model = limits.model(id, dest.model);
                const supported = canRefresh(i) && (i.provider !== 'acp' || !!agyGroup(model));
                const at = supported ? dispatchCheckAt(q, model) : null;
                const state = db.quotaChecks[id];
                const windows = applicable(q, model);
                const weekly = windows.some(
                    w =>
                        w.id.startsWith('seven_day') ||
                        w.id.endsWith('-weekly') ||
                        w.labelMsg?.code === 'quota.weekly',
                );
                const status = this.status(
                    q,
                    at,
                    supported,
                    weekly,
                    windows.some(w => q.unconfirmed?.includes(w)),
                );
                const key = [id, at, status].join(':');
                const group: Group = groups.get(key) ?? {
                    island: id,
                    enabled: !state?.disabled,
                    at,
                    status,
                    weekly,
                    assignments: [],
                    manual: status === 'auth' ? 'login' : supported ? 'refresh' : 'dispatch',
                };
                group.weekly ||= weekly;
                group.assignments.push({ task: t.id, assignment: a.id, key: a.key, title: a.title, model });
                groups.set(key, group);
            }
        }
        return [...groups.values()];
    }
    // A successful manual check can lift a failed check, even with no ready assignments.
    manual(id: string, started: number) {
        const state = this.record(id);
        state.through = Math.max(state.through ?? 0, started);
        state.cancelled = state.cancelled?.filter(at => at > started);
        delete state.failed;
        this.s.db.saveQuotaChecks();
    }
    // Claim durably before asking the provider. One island read covers all overdue windows.
    begin(id: string, groups: Group[], now: number) {
        const state = this.record(id);
        state.through = Math.max(state.through ?? 0, now);
        state.failed = true;
        const claim = groups.map(g => g.at!);
        this.checking.set(id, claim);
        this.s.db.saveQuotaChecks();
        this.s.pushIndex();
        return () => this.checking.get(id) === claim;
    }
    authorized(id: string) {
        const state = this.s.db.quotaChecks[id];
        return !state?.disabled && !this.checking.get(id)?.some(at => state?.cancelled?.includes(at));
    }
    finish(id: string, groups: Group[], confirmed: boolean) {
        this.checking.delete(id);
        if (this.s.closing) return;
        const state = this.record(id);
        state.failed = !confirmed;
        // A read may reveal a later restriction. It does not grant execution.
        // Only the exact, still-approved rows which owned the elapsed deadline
        // may keep their place if a slot was taken during I/O.
        const queued = new Set(state.released);
        const live = new Set<string>();
        for (const task of this.s.tasks.tasks) {
            if (task.halted || !task.autoDispatch || task.phase !== 'active') continue;
            for (const a of task.assignments) {
                const dest = a.recovery?.row.after ?? a;
                if (current(a) || dest.island !== id) continue;
                live.add(a.id);
                if (
                    !groups.some(g =>
                        g.assignments.some(
                            x =>
                                x.task === task.id &&
                                x.assignment === a.id &&
                                x.model === this.s.limits.model(id, dest.model),
                        ),
                    )
                )
                    continue;
                if (!this.s.limits.executionHeld(id, dest.model) && this.s.tasks.quotaCandidate(task, a))
                    queued.add(a.id);
            }
        }
        state.released = [...queued].filter(a => live.has(a));
        this.s.db.saveQuotaChecks();
        this.s.pushIndex();
    }
    released(a: Assignment) {
        const dest = a.recovery?.row.after ?? a;
        const state = this.s.db.quotaChecks[dest.island];
        return (
            !current(a) &&
            !state?.disabled &&
            !!state?.released?.includes(a.id) &&
            !this.s.limits.executionHeld(dest.island, dest.model)
        );
    }
}
