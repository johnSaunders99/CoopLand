import { withMarkers } from '../shared/log-memory';
import { countText } from '../shared/i18n';
import { budgetMessage } from '../shared/quota';
import { statusLabel } from '../shared/tasks';
import {
    tr,
    t as tFallback,
    msg as makeMsg,
    concat,
    say,
    fields,
    listText,
    errorValue,
} from '../shared/i18n';
import { validCap, budgetLabel } from '../shared/quota';
import type { Options } from '../shared/types';
import fs from 'node:fs';
import path from 'node:path';
import type { Service } from './service';
import { check, id, text, uuid } from './store';
import type { Thread } from '../shared/types';
import {
    allDone,
    cleanPath,
    current,
    fresh,
    overlaps,
    parsePlan,
    planTurn,
    renameRound,
    signature,
    status,
    terminal,
    validate,
    warnings,
    type Assignment,
    type Attempt,
    type Command,
    type Input,
    type Task,
} from '../shared/tasks';
// A coordinator only plans and reads, but its island decides what each access means: ACP islands cannot promise
// read-only, and their full access is Turbo (CoopLand answers their permission requests).
export const coordinatorAccess = (i: { provider: string }, p: unknown) =>
    (p === 'ask' || p === 'full' || p === 'read') && !(i.provider === 'acp' && p === 'read');
// Home folders in an error shown or stored (Users or home, then an account name) keep the folder, not the name.
export const maskHome = (s: string) => s.replace(/([\\/](?:Users|home)[\\/])[^\\/\s'"]+/gi, '$1…');
function fileStat(root: string, p: string) {
    try {
        const safe = cleanPath(p, true),
            base = fs.realpathSync.native(root),
            file = fs.realpathSync.native(path.resolve(base, safe));
        const rel = path.relative(base, file);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return undefined;
        const stat = fs.statSync(file);
        return stat.isFile() ? stat : undefined;
    } catch {
        return undefined;
    }
}
export function inspectFile(root: string, p: string, since = 0) {
    const stat = fileStat(root, p);
    return !!stat && stat.mtimeMs >= since;
}
function editable(xs: Input[]) {
    check(Array.isArray(xs) && xs.length <= 128, tr('engine.tooManyAssignments'));
    return xs.map(a => {
        check(a && typeof a === 'object');
        const out = { ...fresh('') };
        for (const k of [
            'key',
            'title',
            'island',
            'brief',
            'effort',
            'permission',
            'gate',
            'model',
        ] as const) {
            if (k === 'model' && a[k] === undefined) continue;
            check(text(a[k], k === 'brief' ? 32000 : k === 'title' ? 512 : 150));
            Object.assign(out, { [k]: a[k] });
        }
        for (const k of ['dependsOn', 'deliverables', 'writeScope'] as const) {
            check(Array.isArray(a[k]) && a[k].length <= 256 && a[k].every(p => text(p, 4096)));
            out[k] = a[k];
        }
        if (a.budget !== undefined) {
            check(validCap(a.budget));
            out.budget = a.budget;
        }
        if (a.isolate !== undefined) {
            check(typeof a.isolate === 'boolean');
            if (a.isolate) out.isolate = true;
        }
        return out;
    });
}
import { blocks, fingerprint } from './receipts';
import { readStamp } from './stamp';
import { fake } from './providers/wire';
import { stampLabel } from '../shared/stamp-label';
import { verifyReport } from './verify';
import { finalVerify } from '../shared/verify';
export class TaskEngine {
    private pending = new Map<Attempt, Promise<void>>();
    constructor(private s: Service) {
        let changed = false;
        for (const t of this.tasks) {
            if (t.coordinator?.planning) {
                t.coordinator.planning = false;
                changed = true;
            }
            for (const a of t.assignments) {
                const r = current(a);
                if (r?.status === 'running') {
                    r.status = 'stopped';
                    r.errorMsg = { code: 'appClosed' };
                    r.error = tFallback('zh-TW', 'appClosed');
                    r.endedAt =
                        this.s.db.logs[r.thread]?.filter(e => e.kind === 'turn.ended').at(-1)?.at ??
                        Date.now();
                    changed = true;
                }
            }
        }
        if (changed) s.db.save();
    }
    get tasks() {
        return this.s.db.state.tasks;
    }
    get islands() {
        return this.s.db.settings.islands.map(i => i.id);
    }
    task(id_: string) {
        const t = this.tasks.find(t => t.id === id_);
        check(id(id_) && t, tr('engine.taskNotFound'));
        return t;
    }
    assignment(t: Task, key: string) {
        const a = t.assignments.find(a => a.id === key);
        check(id(key) && a, tr('engine.assignmentNotFound'));
        return a;
    }
    // An assignment in its own worktree delivers there; everything else is the project folder.
    root(t: Task, a?: Assignment) {
        return a?.worktree && a.worktree.state !== 'removed'
            ? a.worktree.folder
            : this.s.db.state.projects.find(p => p.id === t.project)!.path;
    }
    files(tid: string, aid: string) {
        const t = this.task(tid),
            a = this.assignment(t, aid);
        return a.deliverables.map(p => inspectFile(this.root(t, a), p));
    }
    save() {
        this.s.db.save();
        this.s.changed();
    }
    result(t: Task, a: Assignment, summary: boolean) {
        const r = current(a),
            rows = this.s.db.logs[r?.thread || ''] || [];
        const reply = lastReply(rows.filter(e => r?.turns.includes(e.turnId!)));
        return (
            tr('prompt.result', {
                key: a.key,
                title: a.title,
                status: statusLabel(this.s.db.settings.language, t, a),
                attempt: summary && r ? countText('count.summaryAttempt', r.n) : '',
                island: this.s.island(a.island).name,
            }) +
            (a.deliverables.length
                ? tr('engine.deliverables') +
                  a.deliverables
                      .map(p =>
                          tr('prompt.file', {
                              path: p,
                              status: inspectFile(this.root(t, a), p)
                                  ? tr('engine.present')
                                  : tr('relay.missing'),
                          }),
                      )
                      .join(tr('punct.list')) +
                  '\n'
                : '') +
            (summary && r?.stamp && !('error' in r.stamp)
                ? tr('flow.reportStamp', { stamp: stampLabel(this.s.db.settings.language, r.stamp) }) + '\n'
                : '') +
            (r?.verify && finalVerify(r.verify.status) ? verifyReport(r.verify) + '\n' : '') +
            (reply
                ? tr('engine.lastResponse') +
                  (reply.length > 2000 ? reply.slice(0, 2000) + tr('provider.truncated') : reply)
                : '')
        );
    }
    prompt(t: Task, a: Assignment) {
        const list = (title: string, x: string[]) =>
            x.length ? title + tr('engine.separator212') + x.map(v => '- ' + v).join('\n') : '';
        return [
            tr('prompt.assignment', { task: t.title, key: a.key, title: a.title }),
            tr('engine.taskGoal') + t.goal,
            tr('engine.yourAssignment') + a.brief,
            list(tr('engine.onlyChangeThesePaths'), a.writeScope) ||
                tr('engine.noPathRestrictionsDoNotChangeUnrelated'),
            list(tr('engine.theseFilesMustExistOnCompletion'), a.deliverables),
            a.dependsOn.length
                ? tr('engine.prerequisiteAssignmentResults') +
                  a.dependsOn
                      .map(k =>
                          this.result(
                              t,
                              t.assignments.find(x => x.key === k)!,
                              false,
                          ),
                      )
                      .join('\n\n')
                : '',
            tr('engine.stopWhenFinishedDoNotWorkOutside'),
        ]
            .filter(Boolean)
            .join('\n\n');
    }
    launch(
        t: Task,
        a: Assignment,
        kind: Attempt['kind'],
        message?: string,
        options?: Options,
        auto?: 'resume' | 'relay',
        source?: Thread,
    ) {
        this.s.limits.preflight(t, a);
        const prev = current(a),
            reuse = ['continue', 'revise', 'resume'].includes(kind);
        check(
            t.assignments.filter(x => current(x)?.status === 'running').length < t.maxParallel,
            tr('relay.parallelTurnLimitReached'),
        );
        const prompt =
            reuse || kind === 'relay'
                ? message || tr('engine.pleaseContinueThisAssignment')
                : this.prompt(t, a);
        const thread = reuse
            ? this.s.thread(prev!.thread)
            : this.s.thread(this.s.create(t.project, a.island));
        thread.task = t.id;
        thread.assignment = a.id;
        if (!reuse) thread.title = t.title + ' · ' + a.key + ' ' + a.title;
        a.warningsMsg = [
            ...warnings(t.assignments, a),
            ...this.tasks
                .filter(x => x !== t && x.project === t.project)
                .flatMap(x =>
                    x.assignments
                        .filter(y => current(y)?.status === 'running')
                        .flatMap(y =>
                            overlaps(a, y).map(p =>
                                makeMsg('warning.overlap', {
                                    other: concat(x.title, makeMsg('engine.separator226'), y.key),
                                    path: p,
                                }),
                            ),
                        ),
                ),
        ];
        a.warnings = a.warningsMsg.map(m => say('zh-TW', m));
        if (
            (reuse || kind === 'relay') &&
            prev &&
            prev.status !== 'running' &&
            prev.status !== 'superseded'
        ) {
            prev.previousStatus = prev.status;
            prev.status = 'superseded';
        }
        if (prev?.previousStatus === 'paused' && prev.status === 'superseded')
            this.s.monitor.box.close(
                i => i.kind === 'limit' && i.attempt === prev.id,
                auto === 'resume' ? 'auto' : 'user',
            );
        const r: Attempt = {
            id: uuid(),
            n: a.attempts.length + 1,
            thread: thread.id,
            startedAt: Date.now(),
            status: 'running',
            turns: [],
            kind,
        };
        r.since =
            prev && ['continue', 'revise', 'resume', 'relay'].includes(kind)
                ? (prev.since ?? prev.startedAt)
                : r.startedAt;
        if (kind === 'relay') r.from = prev?.id;
        a.attempts.push(r);
        delete a.doneBy;
        try {
            const opts = options ?? { model: a.model || '', effort: a.effort, permission: a.permission };
            if (kind === 'relay' && source) this.s.sendRelay(source, thread, prompt, opts);
            else this.s.send(thread.id, prompt, opts, auto);
            return thread.id;
        } catch (e) {
            r.status = 'failed';
            Object.assign(r, fields('error', errorValue(e)));
            r.endedAt = Date.now();
            this.save();
            throw e;
        }
    }
    event(th: Thread, turn: string, kind: string, data: Record<string, any>) {
        if (!th.task || !['turn.started', 'turn.ended'].includes(kind)) return;
        const t = this.task(th.task);
        if (th.role === 'coordinator') {
            if (kind === 'turn.ended' && t.phase === 'draft' && t.coordinator?.planning) {
                t.coordinator.planning = false;
                if (data.status === 'completed') t.draftTurn = turn;
                const parsed = parsePlan(
                    replies((this.s.db.logs[th.id] || []).filter(e => e.turnId === turn)).join('\n\n'),
                    this.s.db.settings.islands,
                );
                t.draft = {
                    ...parsed,
                    problemsMsg: parsed.problems,
                    problems: parsed.problems.map(m => say('zh-TW', m)),
                };
                this.save();
            } else if (kind === 'turn.ended' && t.phase === 'active') {
                if (t.reportTurn === turn && data.status !== 'limit' && data.reason !== 'budget') {
                    t.finishedReport = t.reportedSignature;
                    this.save();
                }
                queueMicrotask(() => {
                    if (this.tasks.includes(t)) this.advance(t);
                });
            }
            return;
        }
        const a = this.assignment(t, th.assignment!),
            r =
                kind === 'turn.started'
                    ? [...a.attempts].reverse().find(r => r.thread === th.id)
                    : a.attempts.find(r => r.turns.includes(turn));
        if (!r || (kind === 'turn.ended' && r.turns.at(-1) !== turn)) return;
        if (kind === 'turn.started') {
            // A follow-up keeps the attempt ID. outcome() still notices when it changes a status or a deliverable;
            // a follow-up that only talks does not send the summary again.
            r.turns.push(turn);
            delete r.stamp;
            delete r.verify;
            r.startTurn ??= turn;
            if (r === current(a)) {
                delete a.doneBy;
                r.status = 'running';
                delete r.endedAt;
                delete r.error;
                delete r.errorMsg;
            }
        } else {
            if (r.status !== 'superseded')
                r.status =
                    data.status === 'completed'
                        ? a.deliverables.every(p => inspectFile(this.root(t, a), p, r.since ?? r.startedAt))
                            ? 'completed'
                            : 'missing'
                        : data.status === 'limit'
                          ? 'paused'
                          : data.status === 'interrupted'
                            ? 'stopped'
                            : 'failed';
            if (data.reason === 'budget') Object.assign(r, fields('error', budgetMessage(data.budget)));
            r.endedAt = Date.now();
            if (data.status === 'completed' && r.status !== 'superseded' && this.s.verifier.config(th))
                this.verify(t, r, th, turn);
            const testProject = fake() && process.env.COOPLAND_TEST_PROJECT;
            const p = readStamp(
                this.root(t, a),
                this.s.db.settings.checkpoints.git,
                testProject ? { ceiling: path.dirname(testProject) } : undefined,
            )
                .then(stamp => {
                    if (!this.s.closing && this.tasks.includes(t) && r.turns.at(-1) === turn) {
                        r.stamp = stamp;
                        this.save();
                    }
                })
                .finally(() => {
                    if (this.pending.get(r) === p) this.pending.delete(r);
                });
            this.pending.set(r, p);
        }
        this.save();
        if (kind === 'turn.ended' && r === current(a))
            queueMicrotask(() => {
                if (this.tasks.includes(t)) this.advance(t);
            });
    }
    // 24b: verify a completed turn in the project folder. Until it passes the assignment is not done;
    // a failure, timeout or a command that could not run marks the attempt failed.
    private verify(t: Task, r: Attempt, th: Thread, turn: string) {
        const keep = (v: NonNullable<Attempt['verify']>) => {
            if (this.tasks.includes(t) && r.turns.at(-1) === turn) {
                r.verify = v;
                this.save();
            }
        };
        void this.s.verifier.run(th, turn, true, keep).then(v => {
            if (this.s.closing || !this.tasks.includes(t) || r.turns.at(-1) !== turn) return;
            if (!v) delete r.verify;
            else {
                r.verify = v;
                if (v.status !== 'passed' && r.status === 'completed') {
                    r.status = 'failed';
                    Object.assign(
                        r,
                        fields('error', makeMsg('verify.attemptFailed', { command: v.command })),
                    );
                }
            }
            this.save();
            this.advance(t);
        });
    }
    // After a restart: verifications that had not finished run again.
    recoverVerify() {
        for (const t of this.tasks)
            for (const a of t.assignments) {
                const r = current(a),
                    th = r && this.s.db.state.threads.find(x => x.id === r.thread),
                    turn = r?.turns.at(-1);
                if (!r?.verify || finalVerify(r.verify.status)) continue;
                if (th && turn && r.status === 'completed') this.verify(t, r, th, turn);
                else {
                    delete r.verify;
                    this.s.db.save();
                }
            }
    }
    advance(t: Task) {
        if (this.s.closing || t.phase !== 'active' || t.halted || this.s.limits.exhausted(t)) return;
        if (t.autoDispatch)
            for (const a of [...t.assignments].sort((a, b) => a.key.localeCompare(b.key)))
                if (
                    status(t, a) === 'ready' &&
                    !this.s.limits.held(a.island, a.model) &&
                    !this.s.limits.exhausted(t, a)
                ) {
                    // An isolated assignment gets its worktree first; advance runs again once it is there.
                    if (!this.s.worktrees.ready(t, a)) {
                        if (!this.s.worktrees.isPreparing(a)) this.isolate(t, a);
                        continue;
                    }
                    try {
                        this.launch(t, a, 'dispatch');
                    } catch {
                        /* attempt records rejected sends */
                    }
                }
        if (
            t.reportToCoordinator &&
            t.coordinator?.thread &&
            !this.s.limits.held(t.coordinator.island, t.coordinator.options.model) &&
            !this.s.active.has(t.coordinator.thread) &&
            allDone(t) &&
            !this.same(t, t.reportedSignature)
        )
            void this.report(t, true).catch(() => {}); // Report errors are persisted for manual retry.
    }
    private isolate(t: Task, a: Assignment) {
        void this.prepareWorktree(t, a, 'dispatch').then(ok => {
            if (ok) this.advance(t);
        });
    }
    // An isolated assignment's worktree, made once even when the automatic and the manual dispatch ask at the same time.
    // A failure is one failed attempt that started no agent (no conversation, no tokens). It says the worktree failed,
    // carries git's own reason with home folders masked, survives a restart, and is not retried automatically: a failed
    // attempt is not `ready`, and without a conversation it offers only redispatch.
    private worktreeRuns = new Map<string, Promise<boolean>>();
    private prepareWorktree(t: Task, a: Assignment, kind: Attempt['kind']) {
        const pending = this.worktreeRuns.get(a.id);
        if (pending) return pending;
        const run = this.s.worktrees
            .prepare(t, a)
            .then(
                () => true,
                (e: unknown) => {
                    const reason = errorValue(e);
                    a.attempts.push({
                        id: uuid(),
                        n: a.attempts.length + 1,
                        thread: '',
                        startedAt: Date.now(),
                        endedAt: Date.now(),
                        status: 'failed',
                        turns: [],
                        kind,
                        ...fields(
                            'error',
                            concat(
                                makeMsg('worktree.prepareFailed'),
                                typeof reason === 'string' ? maskHome(reason) : reason,
                            ),
                        ),
                    });
                    this.save();
                    return false;
                },
            )
            .finally(() => this.worktreeRuns.delete(a.id));
        this.worktreeRuns.set(a.id, run);
        return run;
    }
    finished(t: Task) {
        return t.assignments.length > 0 && t.assignments.every(a => terminal(status(t, a)));
    }
    // What a summary covers: each assignment's status plus its deliverables' modification times.
    outcome(t: Task) {
        const root = this.root(t);
        return (
            signature(t) +
            '\n' +
            JSON.stringify(
                t.assignments.map(a => a.deliverables.map(p => fileStat(this.root(t, a), p)?.mtimeMs ?? 0)),
            )
        );
    }
    // Values stored before deliverable times were added hold the statuses only.
    same(t: Task, value?: string) {
        return !!value && (value === signature(t) || value === this.outcome(t));
    }
    async report(t: Task, automatic = false) {
        const pending = t.assignments.flatMap(a => this.pending.get(current(a)!) ?? []);
        // A folder without its own worktree marker need not delay dispatch. Its status
        // still resolves asynchronously (including projects nested inside a worktree).
        if (pending.length && fs.existsSync(path.join(this.root(t), '.git'))) {
            let timer: NodeJS.Timeout | undefined;
            try {
                await Promise.race([
                    Promise.all(pending),
                    new Promise(resolve => {
                        timer = setTimeout(resolve, 1000);
                    }),
                ]);
            } finally {
                clearTimeout(timer);
            }
        }
        if (this.s.closing || !this.tasks.includes(t)) return;
        if (
            automatic &&
            (!t.reportToCoordinator ||
                !t.coordinator?.thread ||
                this.s.active.has(t.coordinator.thread) ||
                this.s.limits.held(t.coordinator.island, t.coordinator.options.model) ||
                this.s.limits.exhausted(t) ||
                t.halted ||
                !allDone(t))
        )
            return;
        check(
            t.coordinator?.thread && this.finished(t),
            tr('engine.assignmentsAreUnfinishedOrTheCoordinatorThread'),
        );
        // The same statuses and deliverables are never summarized twice, even on request.
        if (this.same(t, t.reportedSignature)) return;
        const sig = this.outcome(t);
        const msg = tr('prompt.summary', {
            task: t.title,
            results: t.assignments.map(a => this.result(t, a, true)).join('\n\n'),
        });
        // Reserve the signature in the same state snapshot as the outgoing turn.
        t.reportedSignature = sig;
        delete t.reportError;
        delete t.reportErrorMsg;
        try {
            const hash = fingerprint(t.coordinator.thread, msg);
            if (this.s.deliveries.rows.some(r => blocks(r, t.coordinator!.thread!, hash))) {
                this.save();
                return;
            }
            t.reportTurn = this.s.deliveries.send(
                { kind: 'report', task: t.id, thread: t.coordinator.thread },
                msg,
                t.coordinator.options,
            );
            this.save();
        } catch (e) {
            delete t.reportedSignature;
            Object.assign(t, fields('reportError', concat(makeMsg('engine.summaryNotSent'), errorValue(e))));
            this.save();
            throw e;
        }
    }
    command(c: Command): string | void | Promise<void> {
        check(c && typeof c === 'object');
        if (c.op === 'create') {
            check(
                id(c.project) &&
                    this.s.db.state.projects.some(p => p.id === c.project) &&
                    text(c.title, 100) &&
                    c.title.trim() &&
                    text(c.goal, 32000) &&
                    c.goal.trim(),
            );
            const i = c.island === undefined ? undefined : this.s.island(c.island);
            const permission = c.permission ?? 'ask';
            if (i) check(coordinatorAccess(i, permission), tr('engine.coordinatorAccess'));
            const t: Task = {
                id: uuid(),
                project: c.project,
                title: c.title.trim(),
                goal: c.goal,
                createdAt: Date.now(),
                phase: 'draft',
                draft: { assignments: [] },
                assignments: [],
                autoDispatch: true,
                reportToCoordinator: true,
                maxParallel: 3,
                ...(i
                    ? {
                          coordinator: {
                              island: i.id,
                              options: { model: i.model, effort: i.effort, permission },
                          },
                      }
                    : {}),
            };
            this.tasks.push(t);
            this.save();
            return t.id;
        }
        const t = this.task(c.task);
        if (c.op === 'budget') {
            check(validCap(c.cap));
            (c.assignment === undefined ? t : this.assignment(t, c.assignment)).budget = c.cap;
            this.save();
            this.advance(t);
            return;
        }
        if (c.op === 'settings') {
            if (c.budget !== undefined) check(validCap(c.budget));
            check(
                text(c.title, 100) &&
                    c.title.trim() &&
                    typeof c.autoDispatch === 'boolean' &&
                    typeof c.reportToCoordinator === 'boolean' &&
                    Number.isInteger(c.maxParallel) &&
                    c.maxParallel >= 1 &&
                    c.maxParallel <= 128,
            );
            if (c.coordinatorPermission !== undefined) {
                const co = t.coordinator;
                check(
                    co && coordinatorAccess(this.s.island(co.island), c.coordinatorPermission),
                    tr('engine.coordinatorAccess'),
                );
                // Takes effect from the coordinator's next turn; a running turn keeps the access it started with.
                co.options = { ...co.options, permission: c.coordinatorPermission };
                const th = co.thread && this.s.db.state.threads.find(x => x.id === co.thread);
                if (th) th.options = { ...th.options, permission: c.coordinatorPermission };
            }
            Object.assign(t, {
                ...(c.budget === undefined ? {} : { budget: c.budget }),
                title: c.title,
                autoDispatch: c.autoDispatch,
                reportToCoordinator: c.reportToCoordinator,
                maxParallel: c.maxParallel,
            });
            this.save();
            this.advance(t);
            return;
        }
        if (c.op === 'delete') {
            check(
                (t.phase === 'draft' || this.finished(t)) &&
                    !this.s.db.state.threads.some(th => th.task === t.id && this.s.active.has(th.id)),
                tr('engine.onlyDraftsOrFinishedTasksCanBe'),
            );
            this.tasks.splice(this.tasks.indexOf(t), 1);
            for (const th of this.s.db.state.threads.filter(th => th.task === t.id)) {
                delete th.task;
                delete th.assignment;
                delete th.role;
            }
            this.save();
            return;
        }
        if (c.op === 'skipPlan') {
            check(t.phase === 'active' && text(c.turn, 200));
            t.nextFrom = c.turn;
            this.save();
            return;
        }
        if (c.op === 'plan' || c.op === 'repair') {
            const co = t.coordinator;
            check(t.phase === 'draft' && co && !co.planning);
            const th = this.s.thread((co.thread ??= this.s.create(t.project, co.island)));
            th.task = t.id;
            th.role = 'coordinator';
            // create() leaves new titles empty. Keep any explicit user rename.
            const prompt =
                c.op === 'repair'
                    ? tr('engine.planOnlyDoNotChangeFilesCorrect') +
                      (listText(this.s.db.settings.language, t.draft ?? {}, 'problems').join('\n') ||
                          tr('engine.reviewTheAssignmentsAgain'))
                    : tr('prompt.plan', {
                          task: t.title,
                          root: this.root(t),
                          goal: t.goal,
                          islands: this.s.db.settings.islands
                              .map(
                                  i =>
                                      tr('prompt.island', { id: i.id, name: i.name, provider: i.provider }) +
                                      (i.provider === 'acp' ? tr('prompt.islandAsksEveryCommand') : ''),
                              )
                              .join('\n'),
                          schema: JSON.stringify({
                              assignments: [
                                  {
                                      ...fresh(tr('engine.islandId')),
                                      title: tr('plan.exampleTitle'),
                                      brief: tr('plan.exampleBrief'),
                                      writeScope: ['src/a/'],
                                      deliverables: ['docs/a-report.md'],
                                  },
                              ],
                          }),
                      });
            co.planning = true;
            try {
                this.s.send(th.id, prompt, co.options);
            } catch (e) {
                co.planning = false;
                this.save();
                throw e;
            }
            return;
        }
        if (c.op === 'report') return this.report(t);
        if (c.op === 'halt') {
            check(t.phase === 'active' && !t.halted, tr('engine.actionNotAvailableInThisState'));
            const running = t.assignments.filter(a => current(a)?.status === 'running'),
                co = t.coordinator?.thread,
                summarizing = !!co && this.s.active.has(co);
            t.halted = { at: Date.now(), stopped: running.map(a => a.id) };
            // A summary cut short is sent again once the task resumes and every assignment is done.
            if (summarizing) {
                delete t.reportedSignature;
                delete t.finishedReport;
            }
            this.save();
            const threads = [...running.map(a => current(a)!.thread), ...(summarizing ? [co!] : [])];
            return Promise.all(
                threads.map(id =>
                    this.s.stop(id).catch(() => {
                        /* already ended */
                    }),
                ),
            ).then(() => {
                if (summarizing) {
                    delete t.finishedReport;
                    this.save();
                }
            });
        }
        if (c.op === 'unhalt') {
            check(t.phase === 'active' && t.halted, tr('engine.actionNotAvailableInThisState'));
            const ids = t.halted!.stopped;
            delete t.halted;
            this.save();
            for (const a of t.assignments.filter(a => ids.includes(a.id) && current(a)?.status === 'stopped'))
                try {
                    this.launch(t, a, 'continue', tr('thread.resumeTheOriginalTaskWhereItStopped'));
                } catch {
                    /* the card keeps its continue button */
                }
            this.advance(t);
            return;
        }
        if (c.op === 'action') {
            const a = this.assignment(t, c.assignment),
                s = status(t, a),
                r = current(a);
            check(t.phase === 'active' && (c.message === undefined || text(c.message, 32000)));
            if (c.action === 'stop') {
                check(s === 'running');
                return this.s.stop(r!.thread);
            }
            const retry = ['failed', 'stopped', 'missing'].includes(s);
            if (c.action === 'pass' || c.action === 'override') {
                check(c.action === 'pass' ? s === 'review' : retry);
                a.doneBy = 'user';
                this.save();
                this.advance(t);
                return;
            }
            check(
                c.action === 'dispatch'
                    ? s === 'ready'
                    : c.action === 'revise'
                      ? s === 'review' && c.message?.trim()
                      : // Continue needs the conversation a previous attempt started; a failed worktree start has none.
                        ['continue', 'redispatch'].includes(c.action) &&
                        retry &&
                        (c.action !== 'continue' || !!r?.thread),
                tr('engine.actionNotAvailableInThisState'),
            );
            if (!this.s.worktrees.ready(t, a))
                return this.prepareWorktree(t, a, c.action as Attempt['kind']).then(ok => {
                    if (ok) this.launch(t, a, c.action as Attempt['kind'], c.message);
                });
            this.launch(t, a, c.action, c.message);
            return;
        }
        check(c.op === 'draft' || c.op === 'approve' || c.op === 'edit');
        check(!t.coordinator?.planning);
        if (c.op === 'approve') check(!t.draft?.problems?.length, tr('engine.fixTheDraftIssuesFirst'));
        const xs = editable(
                c.op === 'approve' ? t.draft?.assignments || [] : 'assignments' in c ? c.assignments : [],
            ),
            issues = validate(xs, this.s.db.settings.islands);
        for (const a of xs) {
            const i = this.s.db.settings.islands.find(i => i.id === a.island);
            if (
                i?.provider === 'acp' &&
                (a.permission === 'read' || (a.effort === 'max' && i.preset !== 'dsh'))
            )
                issues.push(
                    concat(a.key, makeMsg('engine.acpAssignmentsRequireDefaultPermissionsAndEffort')),
                );
        }
        if (c.op === 'draft') {
            check(t.phase === 'draft');
            t.draft = {
                ...t.draft,
                assignments: xs,
                ...(!xs.length && t.draft?.raw && t.draft.problems?.length
                    ? { problems: t.draft.problems, problemsMsg: t.draft.problemsMsg }
                    : { problemsMsg: issues, problems: issues.map(m => say('zh-TW', m)) }),
            };
            this.save();
            return;
        }
        check(c.op === 'edit' ? t.phase === 'active' : t.phase === 'draft' && xs.length > 0);
        check(!issues.length, issues.map(m => say(this.s.db.settings.language, m)).join('\n'));
        for (const a of t.assignments.filter(x => x.attempts.length)) {
            const x = xs.find(y => y.key === a.key);
            check(
                x &&
                    Object.entries(x).every(
                        ([k, v]) => JSON.stringify(v) === JSON.stringify(a[k as keyof Input]),
                    ) &&
                    x.model === a.model,
                tr('engine.startedAssignmentsCannotBeChanged'),
            );
        }
        for (const x of xs) {
            x.writeScope = x.writeScope.map(p => cleanPath(p));
            x.deliverables = x.deliverables.map(p => cleanPath(p, true));
        }
        t.assignments = xs.map(x => {
            const old = t.assignments.find(y => y.key === x.key);
            return {
                ...x,
                id: old?.id || uuid(),
                task: t.id,
                attempts: old?.attempts || [],
                doneBy: old?.doneBy,
                warningsMsg: old?.warningsMsg,
                warnings: old?.warnings,
                ...(old?.worktree ? { worktree: old.worktree } : {}),
            };
        });
        if (t.coordinator && !t.coordinator.thread) {
            const th = this.s.thread(this.s.create(t.project, t.coordinator.island));
            th.role = 'coordinator';
            th.task = t.id;
            t.coordinator.thread = th.id;
        }
        if (c.op === 'edit' && 'from' in c && c.from !== undefined) {
            check(text(c.from, 200));
            t.nextFrom = c.from;
        }
        t.phase = 'active';
        t.approvedAt ??= Date.now();
        this.save();
        this.advance(t);
    }
    // The next round from a plan the coordinator gave in its conversation after the first round. Nothing is stored here:
    // the task page shows these with the task's assignments for review, and they are added only when you approve
    // (an edit that names this turn). Keys that collide are renamed; problems are listed, never fixed silently.
    nextPlan(task: string) {
        const t = this.task(task);
        check(t.phase === 'active' && !!t.coordinator?.thread, tr('engine.noNewPlan'));
        const found = planTurn(this.s.db.logs[t.coordinator!.thread!] ?? []);
        check(found && found.turn !== t.draftTurn && found.turn !== t.nextFrom, tr('engine.noNewPlan'));
        const parsed = parsePlan(found!.text, this.s.db.settings.islands),
            assignments = renameRound(
                parsed.assignments,
                t.assignments.map(a => a.key),
            );
        return {
            turn: found!.turn,
            assignments,
            problems: parsed.problems.map(m => say(this.s.db.settings.language, m)),
        };
    }
}
import type { Event } from '../shared/types';
function lastReply(rows: Event[]) {
    return replies(rows).at(-1) || '';
}
export function replies(rows: Event[]) {
    const messages = new Map<string, string>();
    for (const e of withMarkers(rows))
        if (
            !e.data.parent &&
            e.data.role === 'assistant' &&
            ['message.done', 'message.delta'].includes(e.kind)
        ) {
            const k = e.turnId + ':' + e.data.id;
            messages.set(k, (e.kind === 'message.done' ? '' : messages.get(k) || '') + e.data.text);
        }
    return [...messages.values()];
}
