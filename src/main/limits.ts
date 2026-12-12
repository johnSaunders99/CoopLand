import { isAgy } from '../shared/agents';
import { removalPending } from '../shared/types';
import { readAgy, AgyVerify } from './providers/agy-usage';
import { isEndpoint } from '../shared/agents';
import { legacyQuotaWindow } from '../shared/i18n/legacy';
import { pauseMessage, groupedUsage } from '../shared/quota';
import { tr, errorValue, resumeMessage, fields, msg as makeMsg, concat, type Msg } from '../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { atomic, check } from './store';
import type { Service } from './service';
import { Codex } from './providers/codex';
import { readClaude } from './providers/claude';
import {
    normalizeQuota,
    cycle,
    level,
    stamp,
    resetAt,
    blocked,
    pauseLabel,
    budgetLabel,
    type Budget,
    type Quota,
    resumeText,
} from '../shared/quota';
import type { Thread, Event } from '../shared/types';
import { assignmentUsage, overview, ledger, tokenSum } from '../shared/ledger';
import { current, type Task, type Assignment } from '../shared/tasks';
export class Limits {
    values: Record<string, Quota>;
    private reads = new Map<string, Promise<Quota>>();
    private readAt = new Map<string, number>();
    private due = new Map<string, number>();
    private boot = Date.now();
    private checking = false;
    private holds = new Set<string>();
    private abort = new AbortController();
    private startup?: NodeJS.Timeout;
    close() {
        clearTimeout(this.startup);
        this.abort.abort();
    }
    afterTurn(id: string) {
        if (Date.now() - (this.readAt.get(id) ?? 0) >= 600000) void this.refresh(id).catch(() => {});
    }
    held(id: string, model?: string) {
        if (this.values[id]?.provider === 'acp') {
            const i = this.s.db.settings.islands.find(i => i.id === id);
            return (
                !!i &&
                isAgy(i) &&
                !!groupedUsage(
                    this.values[id],
                    model || i.model || this.s.models[id]?.find(m => m.default)?.model || '',
                )?.blocked
            );
        }
        return this.holds.has(id) || blocked(this.values[id]);
    }
    constructor(private s: Service) {
        if (s.db.settings.islands.some(i => isAgy(i)))
            this.startup = setTimeout(() => {
                for (const i of s.db.settings.islands) if (isAgy(i)) void this.refresh(i.id).catch(() => {});
            }, 30000);
        const f = this.file();
        this.values = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
        for (const q of Object.values(this.values)) {
            q.windows.forEach(legacyQuotaWindow);
            if (s.db.settings.islands.some(i => i.id === q.island && isAgy(i))) {
                q.allowed = null;
                delete q.awaitingRead;
            }
            if (q.source === 'codex-read' || q.source === 'claude-usage' || q.source === 'agy-usage')
                this.readAt.set(q.island, q.observedAt);
            if (q.provider !== 'acp' && (q.awaitingRead || blocked(q))) this.holds.add(q.island);
        }
    }
    forgetTurns(turns: (string | undefined)[]) {
        for (const turn of turns) if (turn) this.due.delete(turn);
    }
    isReading(id: string) {
        return this.reads.has(id);
    }
    forget(id: string) {
        this.readAt.delete(id);
        this.holds.delete(id);
        this.due.delete('queue:' + id);
        delete this.values[id];
        atomic(this.file(), this.values);
        this.s.monitor.box.close(i => i.kind === 'quota' && i.key.startsWith(`quota:${id}:`));
    }
    private file() {
        return path.join(this.s.db.root, 'quota.json');
    }
    update = (id: string, source: Quota['source'], raw: any) => {
        if (this.s.closing || isEndpoint(this.s.db.settings.islands.find(i => i.id === id))) return;
        const wasHeld = this.held(id),
            q = normalizeQuota(id, source, raw, this.values[id]);
        delete q.autoPaused;
        if (source === 'codex-read' || source === 'claude-usage') this.readAt.set(id, q.observedAt);
        if (q.provider !== 'acp' && blocked(q)) this.holds.add(id);
        if ((source === 'codex-read' || source === 'claude-usage') && q.allowed === true)
            this.holds.delete(id);
        if (q.provider === 'acp' || !this.holds.has(id) || (resetAt(q) ?? 0) > q.observedAt)
            this.due.delete('queue:' + id);
        else if (!resetAt(q) && !this.due.has('queue:' + id))
            this.due.set('queue:' + id, q.observedAt + 30 * this.s.monitor.minute);
        if (q.provider !== 'acp' && this.holds.has(id)) q.awaitingRead = true;
        else delete q.awaitingRead;
        this.values[id] = q;
        atomic(this.file(), this.values);
        if (this.s.db.settings.rawDays)
            fs.appendFileSync(
                path.join(this.s.db.root, 'raw', `quota-${id}.jsonl`),
                JSON.stringify({ t: q.observedAt, ...q, source }) + '\n',
            );
        this.alert(q);
        this.s.pushIndex();
        if (
            (source === 'codex-read' || source === 'claude-usage') &&
            wasHeld &&
            q.allowed === true &&
            !this.checking
        )
            queueMicrotask(() => {
                if (!this.s.closing)
                    for (const task of this.s.tasks.tasks)
                        if (task.assignments.some(a => a.island === id) || task.coordinator?.island === id)
                            this.s.tasks.advance(task);
            });
    };
    alert(q: Quota, now = Date.now()) {
        const box = this.s.monitor.box,
            id = q.island;
        let changed = box.close(i => {
            if (i.kind !== 'quota' || !i.key.startsWith(`quota:${id}:`)) return false;
            const parts = i.key.split(':'),
                threshold = Number(parts.pop()),
                reset = parts.pop()!,
                w = q.windows.find(w => w.id === parts.slice(2).join(':'));
            return (
                !!w?.inactive ||
                (i.quotaReset != null && i.quotaReset <= now) ||
                (!!w &&
                    (String(cycle(w.resetsAt)) !== reset
                        ? w.usedPct < threshold
                        : threshold === 80 && w.usedPct >= 95))
            );
        });
        if (this.s.db.settings.quota?.alerts)
            for (const w of q.windows) {
                if (w.inactive) continue;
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
    // manual: the user asked for this read. Only that resumes reads paused by agy's account check.
    refresh(id: string, force = false, manual = false): Promise<Quota> {
        const i = this.s.island(id),
            pending = this.reads.get(id);
        if (this.values[id]?.autoPaused) {
            if (!manual) return Promise.resolve(this.values[id]);
            force = true;
        }
        if (isEndpoint(i) || (i.provider === 'acp' && !isAgy(i)))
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
        if (pending) return pending;
        const old = this.values[id];
        if (!force && old && Date.now() - (this.readAt.get(id) ?? -Infinity) < 30000)
            return Promise.resolve(old);
        const run = async () => {
            if (this.abort.signal.aborted) throw Error('Quota reader closed');
            const cwd = path.join(this.s.db.root, 'quota-cwd');
            fs.mkdirSync(cwd, { recursive: true });
            try {
                if (i.provider === 'acp')
                    this.update(id, 'agy-usage', await readAgy(i, cwd, this.abort.signal));
                else if (i.provider === 'claude') await readClaude(i, cwd, this.s.hooks, this.abort.signal);
                else {
                    let a = this.s.pool.get(id) as Codex | undefined;
                    if (!a) {
                        a = new Codex(this.s.hooks);
                        this.s.pool.set(id, a);
                    }
                    await a.read(i, cwd);
                }
            } catch (e) {
                if (this.s.closing) throw e;
                const q = this.values[id] ?? {
                    island: id,
                    provider: i.provider,
                    windows: [],
                    allowed: null,
                    observedAt: 0,
                    source:
                        i.provider === 'acp'
                            ? 'agy-usage'
                            : i.provider === 'claude'
                              ? 'claude-usage'
                              : 'codex-read',
                };
                this.values[id] = {
                    ...q,
                    errorMsg: undefined,
                    ...fields('error', errorValue(e)),
                    autoPaused: e instanceof AgyVerify || undefined,
                };
                atomic(this.file(), this.values);
                this.s.pushIndex();
            }
            this.readAt.set(id, Date.now());
            return this.values[id];
        };
        const p = run().finally(() => this.reads.delete(id));
        this.reads.set(id, p);
        return p;
    }
    totals(t: Task, a?: Assignment) {
        const snap = this.s.snapshot();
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
        for (const [scope, cap, total, key] of caps) {
            if (!cap) continue;
            const used = total();
            if (used <= cap) continue;
            const b = { scope, cap, used };
            this.s.monitor.add({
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
            if (this.s.db.settings.budgetAction === 'warn') continue;
            if (this.s.island(t.island).provider === 'acp') continue; // Final-only accounting: gate future dispatch, never cancel after the fact.
            for (const r of this.s.active.values()) {
                if (scope === 'turn' && r.localTurn !== turn) continue;
                if ((scope === 'task' ? r.thread.task !== task?.id : r.thread.id !== t.id) || r.budget)
                    continue;
                r.budget = b;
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
        this.s.pushIndex();
    }
    last(t: Thread) {
        const rows = this.s.db.logs[t.id] ?? [];
        for (let i = rows.length - 1; i >= 0; i--)
            if (rows[i].kind === 'turn.ended' || rows[i].kind === 'turn.started') return rows[i];
    }
    waiting(t: Thread) {
        return !removalPending(this.s.db.state, t.id) && !t.relayTo && this.last(t)?.data.status === 'limit';
    }
    detail(t: Thread) {
        if (isEndpoint(this.s.island(t.island)) || this.s.island(t.island).provider === 'acp')
            return makeMsg('limit.quotaUnconfirmedResumeManually');
        return concat(
            pauseMessage(this.values[t.island]),
            ' · ',
            (t.autoResume ?? this.s.db.settings.quota?.autoResume)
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
            check(current(a)?.thread === t.id);
            this.s.tasks.launch(task, a, 'resume', msg, t.options, auto ? 'resume' : undefined);
        } else this.s.sendContinuation(t, msg, t.options, auto ? 'resume' : undefined);
    }
    async tick(now: number) {
        if (this.checking || this.s.closing) return;
        this.checking = true;
        try {
            let dirty = false;
            for (const q of Object.values(this.values))
                if (this.s.db.settings.islands.some(i => i.id === q.island))
                    dirty = this.alert(q, now) || dirty;
            if (dirty) this.s.pushIndex();
            const min = this.s.monitor.minute,
                checked = new Map<string, Quota>();
            const resets = new Map(Object.entries(this.values).map(([id, q]) => [id, resetAt(q)]));
            const read = async (id: string) => {
                let q = checked.get(id);
                if (!q) {
                    q = await this.refresh(id, true);
                    checked.set(id, q);
                }
                return q;
            };
            for (const t of this.s.db.state.threads
                .filter(t => this.waiting(t))
                .sort((a, b) => this.last(a)!.at - this.last(b)!.at)) {
                if (
                    isEndpoint(this.s.island(t.island)) ||
                    this.s.island(t.island).provider === 'acp' ||
                    !(t.autoResume ?? this.s.db.settings.quota?.autoResume)
                )
                    continue;
                const e = this.last(t)!,
                    key = e.turnId!,
                    at = resets.get(t.island),
                    item = this.s.monitor.box.items.find(
                        i => i.kind === 'limit' && i.thread === t.id && i.turn === key,
                    );
                if (t.resumeHold?.turn === key) continue;
                const when = this.due.get(key) ?? Math.max(this.boot + 5000, at ? at + min : e.at + 30 * min);
                if (now < when) continue;
                const manual = (reason: NonNullable<Thread['resumeHold']>['reason'], msg: Msg) => {
                    t.resumeHold = { turn: key, reason };
                    this.s.db.save();
                    this.due.set(key, Infinity);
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
                if (
                    (this.s.db.logs[t.id] ?? []).filter(
                        x => x.kind === 'message.done' && x.data.auto === 'resume' && x.at > now - 86400000,
                    ).length >= 3
                ) {
                    manual('attempts', makeMsg('limit.threeAutomaticResumesReachedResumeManually'));
                    continue;
                }
                const q = await read(t.island);
                if (
                    this.s.db.state.receipts?.some(
                        r =>
                            r.thread === t.id && r.turn === key && ['uncertain', 'notSent'].includes(r.state),
                    ) ||
                    this.s.closing ||
                    !this.waiting(t) ||
                    this.last(t)?.turnId !== key ||
                    !(t.autoResume ?? this.s.db.settings.quota?.autoResume) ||
                    // A task you stopped as a whole stays stopped until you resume it.
                    (!!t.task && !!this.s.db.state.tasks.find(x => x.id === t.task)?.halted)
                )
                    continue;
                if (q.error || q.allowed === null) {
                    manual('unknown', makeMsg('limit.resetTimeReachedButQuotaIsUnconfirmed'));
                    continue;
                }
                if (q.allowed === false) {
                    const next = resetAt(q);
                    this.due.set(key, next && next > now ? next + min : now + 30 * min);
                    continue;
                }
                if (t.task) {
                    const task = this.s.tasks.task(t.task);
                    if (
                        this.s.limits.exhausted(
                            task,
                            task.assignments.find(a => a.id === t.assignment),
                        )
                    ) {
                        manual('blocked', makeMsg('limit.budgetExhaustedRaiseTheLimitAndResume'));
                        continue;
                    }
                    if (
                        t.assignment &&
                        task.assignments.filter(a => current(a)?.status === 'running').length >=
                            task.maxParallel
                    ) {
                        this.due.set(key, now + min);
                        continue;
                    }
                }
                try {
                    this.resume(t, true);
                    this.due.delete(key);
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
            for (const task of this.s.db.state.tasks) {
                if (task.phase !== 'active' || this.exhausted(task)) continue;
                const ids = new Set([
                    ...(task.autoDispatch
                        ? task.assignments.filter(a => !current(a)).map(a => a.island)
                        : []),
                    ...(task.reportToCoordinator && task.coordinator && this.s.tasks.finished(task)
                        ? [task.coordinator.island]
                        : []),
                ]);
                for (const id of ids) {
                    if (isEndpoint(this.s.island(id)) || this.s.island(id).provider === 'acp') continue;
                    const q = this.values[id],
                        at = resetAt(q),
                        key = 'queue:' + id;
                    if (
                        !this.held(id) ||
                        now <
                            Math.max(
                                at ? at + min : 0,
                                this.due.get(key) ?? (at ? 0 : q.observedAt + 30 * min),
                                this.boot + 5000,
                            )
                    )
                        continue;
                    this.due.set(key, now + 30 * min);
                    await read(id);
                }
                if ([...ids].some(id => checked.get(id)?.allowed === true) && !this.s.closing)
                    this.s.tasks.advance(task);
            }
        } catch (e) {
            if (!this.s.closing) throw e;
        } finally {
            this.checking = false;
        }
    }
}
