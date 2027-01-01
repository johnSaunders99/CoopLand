import { recordIssue, refreshIssues } from './task-issues';
import { inspect, requireStart, checkStart } from './task-preflight';
import { validateWork, sharedMaterial } from './task-drafts';
import { changeRework, reworkRoute } from './task-rework';
import type { ReworkTask } from '../shared/task-rework';
import {
    latestCheck,
    revisionLimit,
    canRelease,
    allDone,
    blockers,
    stageFinished,
    current,
    extraWarnings,
    signature,
    status,
    taskPath,
    terminal,
    warnings,
    workspaceKey,
    type Assignment,
    type Attempt,
    type Command,
    type Task,
} from '../shared/tasks';
import { taskRemoval, type Removal } from '../shared/task-removal';
import { budgetMessage, validCap } from '../shared/quota';
import {
    tr,
    t as tFallback,
    msg as makeMsg,
    concat,
    say,
    fields,
    errorValue,
    MessageError,
    type Msg,
} from '../shared/i18n';
import type { Options, Thread } from '../shared/types';
import { effortChoices } from '../shared/agents';
import { TaskRecovery, options } from './task-recovery';
import { runningWork } from '../shared/work';
import { assignmentHandoff, assignmentContext, assignmentHeader, assignmentProgress } from './tasks-relay';
import { TaskScope, assignmentIdentity, scopeNotes, scopeRevision } from './task-scope';
import { workerAccessLabel } from '../shared/collab';
import fs from 'node:fs';
import path from 'node:path';
import type { Service } from './service';
import type { DraftChange, DraftSource } from './task-tools';
import { checkedRoute, type BoardChange } from './task-changes';
import { publicValue } from './collab-mcp';
import { planInput } from '../shared/task-plan-blocks';
import { check, id, text, uuid, validOptions } from './store';
import { blocks, fingerprint } from './receipts';
import type { Receipt } from '../shared/flow';
import { readStamp } from './stamp';
import { fake } from './providers/wire';
import { finalVerify } from '../shared/verify';

import { coordinatorAccess, TaskPlans } from './task-plans';
import { fileStat, inspectTarget, inspectFile, taskExtras, TaskReviews } from './task-reviews';
import { canDeclare, confirmProduct, productOptions, productPrompt, roundProducts } from './round-products';

export { coordinatorAccess } from './task-plans';
export { inspectFile, replies } from './task-reviews';

// Home folders in an error shown or stored (Users or home, then an account name) keep the folder, not the name.
export const maskHome = (s: string) => s.replace(/([\\/](?:Users|home)[\\/])[^\\/\s'"]+/gi, '$1…');
export class TaskEngine {
    readonly recovery: TaskRecovery;
    readonly scope: TaskScope;
    private readonly plans: TaskPlans;
    private readonly reviews: TaskReviews;
    private pending = new Map<Attempt, Promise<void>>();
    private advancing = new Set<Task>();
    private promptGuards = new WeakMap<Attempt, () => void>();
    private draining = new Map<string, { attempt: Attempt; status: Attempt['status'] }>();
    constructor(private s: Service) {
        this.scope = new TaskScope(s);
        this.recovery = new TaskRecovery(s);
        this.plans = new TaskPlans(s, this);
        this.reviews = new TaskReviews(s, this);
        let changed = false;
        for (const t of this.tasks) {
            if (t.coordinator?.planning) {
                t.coordinator.planning = false;
                changed = true;
            }
            for (const a of t.assignments) {
                const r = current(a);
                const last = r?.checks?.at(-1);
                if (last?.state === 'running') {
                    last.state = 'interrupted';
                    changed = true;
                }
                if (r?.status === 'running') {
                    r.status = 'stopped';
                    r.failure = { reason: 'cli', progress: 'unknown' };
                    delete a.recovery;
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
    // Only project-relative paths follow the worktree. Never store a copy of grants on an assignment.
    root(t: Task, a?: Assignment) {
        return a?.worktree && a.worktree.state !== 'removed'
            ? a.worktree.folder
            : this.s.db.state.projects.find(p => p.id === t.project)!.path;
    }
    private products(tid: string, reveal?: { key: string; show: (path: string) => void }) {
        const t = this.task(tid);
        const result = roundProducts(this.s, t, reveal);
        if (result.unavailable.length) {
            const lost = new Set(result.unavailable);
            this.checkReviews(
                t,
                t.assignments.filter(a => lost.has(a.id)),
            );
        }
        return result;
    }
    roundProducts(tid: string) {
        return this.products(tid);
    }
    revealProduct(tid: string, key: string, show: (path: string) => void) {
        if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return false;
        return this.products(tid, { key, show }).items.some(f => f.key === key);
    }
    files(tid: string, aid: string) {
        const t = this.task(tid),
            a = this.assignment(t, aid);
        const extra = taskExtras(this.s, t);
        return a.deliverables.map(p => inspectFile(this.root(t, a), p, 0, extra));
    }
    save() {
        this.s.db.save();
        this.s.changed();
    }

    private issueSnapshot(t: Task) {
        return (a: Assignment, r: Attempt) => {
            const snapshot = this.reviews.reviewSnapshot(t, a, r);
            return snapshot.files.some(f => f.size === undefined) ? undefined : snapshot.version;
        };
    }
    refreshIssues(t: Task) {
        return refreshIssues(this.s, t, this.issueSnapshot(t));
    }
    checkReviews(t: Task, rows = t.assignments) {
        if (this.refreshIssues(t)) this.s.changed();
        this.reviews.checkReviews(t, rows);
    }
    guardReviews(t: Task, recipient?: Assignment, receipt?: Receipt) {
        const attempt = recipient && current(recipient);
        const operation = attempt && !attempt.turns.length ? this.promptGuards.get(attempt) : undefined;
        const scope = recipient && this.scope.guard(t, recipient);
        const reviews = this.reviews.guardReviews(t, recipient, receipt);
        const first = recipient && attempt && !attempt.turns.length;
        if (scope || reviews || operation || first)
            return () => {
                if (first && recipient) {
                    const o = this.s.active.get(attempt.thread)?.options;
                    requireStart(this.s, t, recipient, o?.mode === 'plan' ? 'read' : o?.permission);
                }
                scope?.();
                reviews?.();
                if (operation && attempt && recipient) {
                    const run = this.s.active.get(attempt.thread);
                    if (
                        current(recipient) !== attempt ||
                        attempt.stopRequested ||
                        attempt.status !== 'running' ||
                        !run ||
                        run.n.ended ||
                        run.cancel ||
                        run.localTurn !== attempt.startTurn ||
                        run.island.id !== recipient.island ||
                        run.options.permission !== recipient.permission ||
                        run.thread.task !== t.id ||
                        run.thread.assignment !== recipient.id ||
                        !publicValue(run.text)
                    )
                        throw new MessageError(makeMsg('cardPlan.stale'));
                    operation();
                }
            };
    }
    coordinationNotes(t: Task, open: Assignment[]) {
        return this.reviews.coordinationNotes(t, open);
    }
    result(t: Task, a: Assignment, summary: boolean) {
        return this.reviews.result(t, a, summary);
    }
    relayNotes(t: Task, a: Assignment) {
        const present = this.files(t.id, a.id);
        return [
            this.reviews.handoff(t, a, false),
            assignmentProgress(this.s, a),
            ...a.deliverables.flatMap((name, i) =>
                present[i] ? [tr('prompt.file', { path: name, status: tr('engine.present') })] : [],
            ),
        ]
            .filter(Boolean)
            .join('\n\n');
    }
    // Composer follow-ups go through this path too, without changing their user-visible text.
    handoff(t: Task, a: Assignment, full = false) {
        if (full) return this.reviews.handoff(t, a, true);
        this.scope.refresh(t);
        return [this.reviews.handoff(t, a), this.continuation(t, a), scopeNotes(t, a, false, this.s)]
            .filter(Boolean)
            .join('\n\n');
    }
    private continuation(t: Task, a: Assignment, permission?: string, automaticRevision = false) {
        const prev = current(a);
        const files = this.files(t.id, a.id);
        // A fake-provider directive belongs to the original dispatch. Quoting
        // the brief on a follow-up must not replay a simulated failure or approval.
        const context = fake() ? { ...a, brief: a.brief.replaceAll('[[fake:', '[ [fake:') } : a;
        return [
            tr('prompt.assignment', { task: t.title, key: a.key, title: a.title }),
            tr('engine.taskGoal') + t.goal,
            // TaskReviews already supplies just the failed criteria for an automatic revision.
            // Do not put the full checklist back into that turn via the continuation header.
            assignmentContext(context, permission, automaticRevision),
            assignmentProgress(this.s, a),
            tr('task.writablePaths') +
                tr('punct.colon') +
                (a.writeScope.length ? JSON.stringify(a.writeScope) : tr('task.unrestricted')),
            ...a.deliverables.map((name, i) =>
                tr('prompt.file', {
                    path: name,
                    status: files[i] ? tr('engine.present') : tr('relay.missing'),
                }),
            ),
            prev?.verify?.status === 'failed' && tr('verify.attemptFailed', { command: prev.verify.command }),
        ]
            .filter(Boolean)
            .join('\n\n');
    }
    prompt(t: Task, a: Assignment, handoff = this.handoff(t, a, true)) {
        const list = (title: string, x: string[]) =>
            x.length ? title + tr('engine.separator212') + x.map(v => '- ' + v).join('\n') : '';
        return [
            tr('prompt.assignment', { task: t.title, key: a.key, title: a.title }),
            JSON.stringify({
                task: t.id,
                assignment: a.id,
                revision: scopeRevision(t),
                CLI:
                    a.permission === 'full' && this.s.island(a.island).provider === 'acp'
                        ? 'turbo'
                        : a.permission,
            }),
            tr('scope.guide'),
            !(a.collaboration?.council && t.goal === a.brief) && tr('engine.taskGoal') + t.goal,
            tr('engine.yourAssignment') + a.brief,
            a.collaboration && list(tr('promote.acceptance'), a.collaboration.criteria),
            list(tr('engine.onlyChangeThesePaths'), a.writeScope) ||
                tr('engine.noPathRestrictionsDoNotChangeUnrelated'),
            list(tr('engine.theseFilesMustExistOnCompletion'), a.deliverables),
            a.finalProduct
                ? tr('delivery.product') + tr('punct.colon') + a.finalProduct
                : canDeclare(t, a) && tr('delivery.declare'),
            ...extraWarnings(a).map(m => say(this.s.db.settings.language, m)),
            handoff,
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
        automaticRevision = false,
    ) {
        requireStart(this.s, t, a, options?.mode === 'plan' ? 'read' : options?.permission);
        // A worktree completion may race another dispatch or replacement of a queued row.
        if (kind === 'dispatch')
            check(
                this.tasks.includes(t) &&
                    t.assignments.includes(a) &&
                    !a.doneBy &&
                    (!current(a) ||
                        (a.recovery?.row.action === 'dispatch' && current(a)?.id === a.recovery.row.attempt)),
                tr('engine.actionNotAvailableInThisState'),
            );
        const impl = a.reviewsKey ? t.assignments.find(x => x.key === a.reviewsKey) : undefined;
        const policy = impl?.collaboration ?? a.collaboration;
        if (policy) {
            validateWork(this.s, t, policy, t.assignments);
            if (options) {
                check(options.permission === a.permission, tr('co.changed'));
                if (policy.sharing)
                    check(
                        !options.model || options.model === (a.model || this.s.island(a.island).model),
                        tr('tea.previewChanged'),
                    );
            }
        }
        if (a.reviewsKey) {
            check(
                impl &&
                    policy?.reviewerKey === a.key &&
                    kind !== 'relay' &&
                    (!options || options.permission === 'read'),
                tr('co.changed'),
            );
            check(!this.s.limits.executionHeld(a.island, a.model), tr('task.pausedForQuota'));
            this.checkReviews(t, [impl]);
            check(
                current(impl)?.reviewVersion && latestCheck(impl)?.state !== 'running',
                tr('review.changed'),
            );
        }
        const material = policy ? sharedMaterial(this.s, t, policy, impl ? 1 : 0) : undefined;
        check(
            this.tasks.includes(t) &&
                t.assignments.includes(a) &&
                a.task === t.id &&
                a.id &&
                t.phase === 'active',
            tr('engine.assignmentNotFound'),
        );
        const handoff =
            kind === 'relay'
                ? this.relayNotes(t, a)
                : this.reviews.handoff(t, a, kind === 'dispatch' || kind === 'redispatch');
        check(!t.halted && !blockers(t, a).length, tr('engine.actionNotAvailableInThisState'));
        check(!this.recovery.held(a.island), tr('recovery.auth'));
        this.s.limits.preflight(t, a);
        const route = a.approvedRoute ?? (!current(a) && reworkRoute(t, a.key, a.round));
        if (kind === 'dispatch' && !a.recovery && route && checkedRoute(this.s, a, a.fast) !== route)
            throw new MessageError(makeMsg('roundTool.catalog'));
        // Queued work, retries and handoffs may outlive a registration or a change of worktree.
        const extra = taskExtras(this.s, t);
        for (const key of ['writeScope', 'deliverables'] as const) {
            const file = key === 'deliverables';
            for (const p of a[key])
                try {
                    inspectTarget(this.root(t, a), taskPath(p, file, extra), file);
                } catch (e) {
                    throw new MessageError(concat(p, makeMsg('punct.colon'), errorValue(e)));
                }
        }
        const prev = current(a),
            reuse = ['continue', 'revise', 'resume'].includes(kind);
        check(
            t.assignments.filter(x => current(x)?.status === 'running').length < t.maxParallel,
            tr('relay.parallelTurnLimitReached'),
        );
        if (reuse) {
            check(
                prev?.thread &&
                    !['running', 'superseded'].includes(prev.status) &&
                    assignmentIdentity(this.s, this.s.thread(prev.thread)).a === a,
                tr('relay.relayOnlyFromTheCurrentAssignment'),
            );
        }
        if (kind === 'relay')
            check(
                source &&
                    prev &&
                    !['running', 'superseded'].includes(prev.status) &&
                    prev?.thread === source.id &&
                    source.task === t.id &&
                    source.assignment === a.id &&
                    source.project === t.project,
                tr('relay.relayOnlyFromTheCurrentAssignment'),
            );
        this.scope.refresh(t);
        const attemptID = uuid();
        const cli = options?.mode === 'plan' ? 'read' : (options?.permission ?? a.permission);
        const carry = (kind === 'continue' || kind === 'resume') && cli === a.permission;
        const context = scopeNotes(t, a, !carry && !!prev, this.s);
        let prompt = reuse
            ? [
                  handoff,
                  this.continuation(
                      t,
                      a,
                      tr(workerAccessLabel(cli, this.s.island(a.island).provider)),
                      automaticRevision,
                  ),
                  JSON.stringify({ attempt: attemptID, revision: scopeRevision(t) }),
                  message,
                  context,
              ]
                  .filter(Boolean)
                  .join('\n\n')
            : kind === 'relay'
              ? assignmentHandoff(a, [handoff, message].filter(Boolean).join('\n\n'))
              : [this.prompt(t, a, handoff), context].filter(Boolean).join('\n\n');
        if (impl) prompt = this.reviews.inspection(t, impl);
        if (material?.context) prompt += '\n\n' + material.context;
        const extraContext =
            kind === 'relay' && !assignmentHandoff(a, '') ? '\n\n' + assignmentContext(a) : '';
        check(text(prompt + extraContext, 200000), tr('thread.messageIsEmptyOrTooLong'));
        const moved =
            (kind === 'relay' && source?.island !== a.island) ||
            (a.recovery && a.recovery.row.before.island !== a.island);
        const opts = {
            ...(options ?? { model: a.model || '', effort: a.effort, permission: a.permission }),
            ...(!moved && a.fast && { fast: true as const }),
        };
        check(moved || a.fast !== false || !opts.fast, tr('store.invalidTurnSettings'));
        requireStart(this.s, t, a, opts.mode === 'plan' ? 'read' : opts.permission);
        const pin = a.recovery?.command;
        const batch = kind === 'dispatch' && a.executionGrant;
        let guard: (() => void) | undefined;
        if (pin || batch) {
            const revision = t.planRevision;
            const model = opts.model;
            const binding = () =>
                fingerprint(
                    t.id,
                    JSON.stringify([
                        t.project,
                        t.goal,
                        t.coordinator,
                        t.maxParallel,
                        t.budget,
                        t.codexFast,
                        t.autoDispatch,
                        this.root(t, a),
                        taskExtras(this.s, t),
                        a.id,
                        planInput({ ...a, fast: undefined }),
                        moved ? undefined : a.fast,
                        checkedRoute(this.s, { island: a.island, model, effort: opts.effort }, opts.fast),
                        a.dependsOn.map(k => {
                            const b = t.assignments.find(x => x.key === k);
                            const r = b && current(b);
                            return [b?.id, r?.id, r?.turns.at(-1), r?.reviewVersion, b?.doneBy];
                        }),
                    ]),
                );
            const expected = binding();
            guard = () => {
                try {
                    if (
                        revision === t.planRevision &&
                        binding() === expected &&
                        (!pin || this.recovery.actions.checkPin(pin, opts.permission === 'full')) &&
                        this.s.operations.allowed(t, a, model, batch || undefined)
                    )
                        return;
                } catch {
                    /* Changed route, project or authorization. */
                }
                throw new MessageError(makeMsg('cardPlan.stale'));
            };
            if (!publicValue(prompt + extraContext)) throw new MessageError(makeMsg('cardPlan.stale'));
            guard();
        }
        // Keep catalog validation in send, where a failed launch is recorded as an attempt.
        const thread = reuse
            ? this.s.thread(prev!.thread)
            : this.s.thread(
                  this.s.create(t.project, a.island, { model: '', effort: '', permission: opts.permission }),
              );
        thread.task = t.id;
        thread.assignment = a.id;
        if (!reuse) thread.title = t.title + ' · ' + a.key + ' ' + a.title;
        if (impl) thread.workerAccess = 'read';
        if (kind === 'revise' && prev && !automaticRevision)
            this.reviews.decide(t, a, prev, 'revise', message);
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
            id: attemptID,
            n: a.attempts.length + 1,
            thread: thread.id,
            startedAt: Date.now(),
            status: 'running',
            turns: [],
            kind,
        };
        if (automaticRevision) r.automaticRevision = true;
        r.since =
            prev && ['continue', 'revise', 'resume', 'relay'].includes(kind)
                ? (prev.since ?? prev.startedAt)
                : r.startedAt;
        if (kind === 'relay') r.from = prev?.id;
        // Persist consumption with the new running attempt, before any prompt or receipt.
        if (guard) this.promptGuards.set(r, guard);
        delete a.executionGrant;
        delete a.approvedRoute;
        if (moved) delete a.fast;
        delete a.recovery;
        if (carry) this.scope.carry(t, a, r);
        a.attempts.push(r);
        delete a.doneBy;
        // A retry is live now, even when the previous attempt had already ended.
        a.warningsMsg = warnings(t.assignments, a, t, this.tasks);
        a.warnings = a.warningsMsg.map(m => say('zh-TW', m));
        try {
            if (kind === 'relay' && source) this.s.sendRelay(source, thread, prompt, opts);
            else {
                const turn = this.s.send(
                    thread.id,
                    prompt,
                    opts,
                    auto,
                    undefined,
                    undefined,
                    material?.pictures,
                );
                if (impl) this.reviews.trackCheck(impl, thread.id, turn);
            }
            return thread.id;
        } catch (e) {
            r.status = 'failed';
            r.failure = {
                reason:
                    opts.effort &&
                    !effortChoices(this.s.island(a.island), this.s.models[a.island], opts.model).includes(
                        opts.effort,
                    )
                        ? 'model'
                        : 'work',
                progress: 'notStarted',
            };
            Object.assign(r, fields('error', errorValue(e)));
            r.endedAt = Date.now();
            this.save();
            throw e;
        }
    }
    event(th: Thread, turn: string, kind: string, data: Record<string, any>) {
        if (
            th.assignment &&
            ((kind.startsWith('tool.') && data.type === 'fileChange') || kind === 'approval.requested')
        )
            this.scope.observe(th, turn, data, kind === 'tool.done');
        if (!th.task || !['turn.started', 'turn.ended'].includes(kind)) return;
        const t = this.task(th.task);
        if (kind === 'turn.ended') this.reviews.finishCheck(t, th, turn, data);
        if (th.role === 'coordinator') {
            // A delayed completion must not end a newer planning turn.
            if (kind === 'turn.ended' && t.coordinator?.thread === th.id && t.coordinator.planning) {
                const latest = this.s.db.logs[th.id]?.filter(e => e.kind === 'turn.started').at(-1);
                if (latest?.turnId && latest.turnId !== turn) return;
            }
            if (kind === 'turn.ended' && t.phase === 'draft' && t.coordinator?.thread === th.id) {
                const co = t.coordinator,
                    planning = co.planning;
                co.planning = false;
                if (data.status !== 'completed' || !this.plans.receivePlan(t, th.id, turn, !!planning))
                    this.save();
            } else if (kind === 'turn.ended' && t.phase === 'active') {
                if (
                    data.status === 'completed' &&
                    t.coordinator?.thread === th.id &&
                    (t.roundPreview || t.roundDraft)
                )
                    this.plans.receivePlan(t, th.id, turn, false);
                if (t.reportTurn === turn && t.coordinator?.thread === th.id) {
                    if (
                        data.status === 'completed' &&
                        data.reason !== 'budget' &&
                        t.productOffer &&
                        t.reportedSignature === this.outcome(t)
                    )
                        confirmProduct(this.s, t, th.id, turn);
                    delete t.productOffer;
                    if (data.status !== 'limit' && data.reason !== 'budget')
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
            const run = this.s.active.get(th.id);
            if (run && run.localTurn === turn && r === current(a)) {
                this.scope.started(t, a, run);
                // With no path appendix the journal and receipt keep only the
                // editable relay text. Supply the assignment to the provider too.
                if (r.kind === 'relay' && !r.turns.length && !assignmentHandoff(a, '')) {
                    const previous = { ...a, attempts: a.attempts.slice(0, -1) };
                    run.text += '\n\n' + assignmentContext(previous);
                }
                // Composer context is assembled before the dispatcher resolves
                // this turn's permission (including /plan). Replace only the
                // generated header, not the brief or the journaled user text.
                if (r.turns.length || (r.kind === 'relay' && run.options.mode === 'plan')) {
                    const mode = run.options.mode === 'plan' ? 'read' : run.options.permission;
                    const guide = '\n' + tr('scope.guide');
                    run.text = run.text.replace(
                        assignmentHeader(a) + guide,
                        () => assignmentHeader(a, tr(workerAccessLabel(mode, run.island.provider))) + guide,
                    );
                }
            }
            // A follow-up keeps the attempt ID. outcome() still notices when it changes a status or a deliverable;
            // a follow-up that only talks does not send the summary again.
            r.turns.push(turn);
            delete r.scopeWait;
            delete r.reviewVersion;
            delete r.stamp;
            delete r.verify;
            r.startTurn ??= turn;
            if (r === current(a)) {
                delete a.doneBy;
                delete a.recovery;
                delete r.failure;
                delete r.stopRequested;
                this.draining.delete(th.id);
                r.status = 'running';
                delete r.endedAt;
                delete r.error;
                delete r.errorMsg;
            }
            try {
                this.save();
            } catch (error) {
                // The dispatcher installed this run before starting the journal.
                // A failed start commit aborts before an adapter can end it.
                if (run?.localTurn === turn && !run.dispatching && !run.backgroundAuto) {
                    run.cancel = true;
                    try {
                        run.n.end('failed');
                    } catch {
                        // Even the final journal write may fail. Do not replace
                        // the start error, reuse this run or release a newer one.
                        console.warn('Could not journal failed assignment start');
                    } finally {
                        if (this.s.active.get(th.id) === run) this.s.active.delete(th.id);
                    }
                }
                throw error;
            }
            return;
        } else {
            if (r.status !== 'running' || this.draining.has(th.id)) return;
            // Ending a turn to wait for a path decision isn't a completed assignment.
            const request = this.scope.lastRequest(t, a, r);
            const waiting =
                request &&
                (request.state === 'pending' || request.state === 'forwarded' || request.unresolvedAtExpiry);
            if (r.stopRequested) r.status = 'stopped';
            else if (data.status === 'completed' && request && waiting) {
                r.status = 'stopped';
                Object.assign(r, fields('error', makeMsg('scope.pending')));
                r.scopeWait = { request: request.id, files: this.waitFiles(t, a, r) };
            } else if (data.status === 'completed') this.reviews.recordResult(t, a, r);
            else
                r.status =
                    data.status === 'limit' ? 'paused' : data.status === 'interrupted' ? 'stopped' : 'failed';
            if (data.failure) r.failure = data.failure;
            if (!r.stopRequested && a.reviewsKey && data.status === 'completed') {
                const impl = t.assignments.find(x => x.key === a.reviewsKey);
                const check = impl && latestCheck(impl);
                if (check?.turn === turn && check.state === 'invalid') {
                    r.status = 'failed';
                    r.failure = { reason: 'work', progress: 'unknown' };
                    Object.assign(r, fields('error', makeMsg('co.incomplete')));
                }
            }
            // A protocol error isn't a stop. Even after turn.ended a background command can
            // still write files. Keep the slot until its last live projection has ended.
            if (
                (r.stopRequested || waiting || data.status !== 'completed') &&
                this.s.work(th.id).some(runningWork)
            ) {
                this.draining.set(th.id, { attempt: r, status: r.status });
                r.status = 'running';
            }
            if (data.reason === 'budget') Object.assign(r, fields('error', budgetMessage(data.budget)));
            if (r.status !== 'running') r.endedAt = Date.now();
            // The implementation has already run project verification. A read-only inspection must not run a second, potentially mutating build.
            if (
                !a.reviewsKey &&
                !r.stopRequested &&
                !waiting &&
                data.status === 'completed' &&
                this.s.verifier.config(th)
            )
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
                .catch(() => {
                    // Optional metadata arrives after the turn commit. Store rolls
                    // back a failed save; never retry the completed assignment.
                    console.warn('Could not record assignment stamp');
                })
                .finally(() => {
                    if (this.pending.get(r) === p) this.pending.delete(r);
                });
            this.pending.set(r, p);
        }
        if (r !== current(a) || !this.settleHandoff(t, a)) this.save();
        if (r === current(a))
            queueMicrotask(() => {
                if (this.tasks.includes(t)) this.advance(t);
            });
    }
    workEnded(thread: string) {
        const pending = this.draining.get(thread);
        if (!pending || this.s.closing || this.s.work(thread).some(runningWork)) return;
        this.draining.delete(thread);
        const t = this.tasks.find(t => t.assignments.some(a => current(a) === pending.attempt));
        const a = t?.assignments.find(a => current(a) === pending.attempt);
        if (!t || !a || pending.attempt.status !== 'running') return;
        pending.attempt.status = pending.status;
        pending.attempt.endedAt = Date.now();
        if (pending.status === 'paused') this.s.limits.planPaused(this.s.thread(thread));
        if (!this.settleHandoff(t, a)) this.save();
        this.advance(t);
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
                    r.failure = { reason: 'work', progress: 'partial' };
                    Object.assign(
                        r,
                        fields('error', makeMsg('verify.attemptFailed', { command: v.command })),
                    );
                }
            }
            // Verification can outlive a file it was checking.
            if (r.status === 'completed') this.reviews.recordResult(t, this.assignment(t, th.assignment!), r);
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
    // Capture the same file identity as a review, even on auto-gated work.
    // Missing or empty at turn end is final for this turn. Old saves have no
    // snapshot, so reject any post-turn metadata change as well as late writes.
    private waitFiles(t: Task, a: Assignment, r: Attempt, start = r.startedAt, end = Infinity) {
        if (!a.deliverables.length) return null;
        const root = this.root(t, a);
        const extra = taskExtras(this.s, t);
        const files = [];
        for (const p of a.deliverables) {
            const stat = fileStat(root, p, extra);
            if (
                !stat?.size ||
                stat.mtimeMs < start ||
                Math.floor(stat.mtimeMs) > end ||
                (!r.scopeWait && Math.floor(stat.ctimeMs) > end)
            )
                return null;
            files.push([p, stat.size, stat.mtimeMs, stat.ctimeMs, stat.dev, stat.ino]);
        }
        return fingerprint(r.id, JSON.stringify([r.turns.at(-1), files]));
    }

    // A board handoff may arrive after turn.ended, while background work
    // drains, or just before shutdown. Finish the same result, never resend it.
    private settleHandoff(t: Task, a: Assignment) {
        const mark = current(a);
        if (mark?.errorMsg?.code !== 'scope.pending' || mark.scopeWait?.files === null) return false;
        const wait = this.scope.endedWait(t, a);
        if (!wait || wait.request.state !== 'forwarded' || !wait.request.owner) return false;
        const { r, th, turn } = wait;
        if (
            blockers(t, a).length ||
            this.recovery.threadBlock(a) ||
            th.resetOnce ||
            this.s.checkpoints.exclusive.has(workspaceKey(this.s.db.state, th)) ||
            this.s.limits.exhausted(t, a) ||
            stageFinished(t)
        )
            return false;
        const files = this.waitFiles(t, a, r, wait.start, wait.end);
        if (!files || (r.scopeWait && files !== r.scopeWait.files)) return false;
        this.reviews.recordResult(t, a, r);
        delete r.scopeWait;
        delete r.error;
        delete r.errorMsg;
        if (r.status === 'completed' && this.s.verifier.config(th)) this.verify(t, r, th, turn);
        this.save();
        return true;
    }
    recoverHandoffs(t: Task) {
        if (this.s.closing || t.phase !== 'active' || t.halted || !t.scopeRequests?.length) return false;
        const forwarded = new Set(
            t.scopeRequests.filter(q => q.state === 'forwarded').map(q => q.assignment),
        );
        if (!forwarded.size) return false;
        let changed = false;
        for (const a of t.assignments) if (forwarded.has(a.id) && this.settleHandoff(t, a)) changed = true;
        return changed;
    }
    // Same readiness as advance(), without preparing a worktree, creating a thread or
    // consuming a recovery intent. An approved reassignment waits on its destination.
    quotaCandidate(t: Task, a: Assignment) {
        if (current(a) || a.doneBy || blockers(t, a).length || this.s.worktrees.isPreparing(a)) return false;
        if (checkStart(this.s, t, a, a.recovery?.row.after.permission)?.blocked) return false;
        if (a.recovery && !this.recovery.waitingForQuota(t, a)) return false;
        const after = a.recovery?.row.after ?? a;
        const i = this.s.island(after.island);
        try {
            validOptions(
                { model: after.model || '', permission: after.permission, effort: after.effort },
                i.provider,
                i.preset,
                this.s.models[i.id],
                i.model,
            );
        } catch {
            return false;
        }
        return true;
    }
    isAdvancing(t: Task) {
        return this.advancing.has(t);
    }
    advance(t: Task) {
        if (this.s.closing || t.phase !== 'active' || t.halted || this.s.limits.exhausted(t)) return;
        // Creating a thread publishes a change before launch consumes the intent.
        // Scope refresh can synchronously re-enter this same queue in that window.
        if (this.isAdvancing(t)) return;
        this.advancing.add(t);
        try {
            this.advanceQueue(t);
        } finally {
            this.advancing.delete(t);
        }
    }
    private advanceQueue(t: Task) {
        this.recoverHandoffs(t);
        this.s.limits.drain(t);
        // Resume the existing work first. Never exceed this task's parallelism, even
        // when several tasks share a login or two callers drain in one event loop tick.
        const parked = new Set(
            inspect(this.s, t)
                .filter(r => r.blocked)
                .map(r => r.key),
        );
        const waiting = t.assignments
            .filter(a => a.recovery)
            .sort((a, b) => Number(!!current(b)) - Number(!!current(a)));
        for (const a of waiting) {
            if (
                !a.recovery ||
                a.doneBy ||
                blockers(t, a).length ||
                (!current(a) && (!t.autoDispatch || this.recovery.waitsForLogin(t, a))) ||
                this.s.limits.exhausted(t, a)
            )
                continue;
            if (t.assignments.filter(x => current(x)?.status === 'running').length >= t.maxParallel) break;
            if (parked.has(a.key) || !this.recovery.ready(t, a)) continue;
            if (!this.s.worktrees.ready(t, a)) {
                if (!this.s.worktrees.isPreparing(a)) this.isolate(t, a);
                continue;
            }
            this.runRecovery(t, a);
        }
        this.reviews.advanceChecks(t);
        if (t.autoDispatch)
            for (const a of [...t.assignments].sort((a, b) => a.key.localeCompare(b.key)))
                if (
                    !a.reviewsKey &&
                    !parked.has(a.key) &&
                    status(t, a) === 'ready' &&
                    !this.recovery.held(a.island) &&
                    !this.recovery.waitsForLogin(t, a) &&
                    (!this.s.limits.held(a.island, a.model) ||
                        this.s.limits.wakeup.released(a) ||
                        (a.executionGrant && !this.s.limits.executionHeld(a.island, a.model))) &&
                    !this.s.limits.exhausted(t, a)
                ) {
                    // An isolated assignment gets its worktree first; advance runs again once it is there.
                    if (!this.s.worktrees.ready(t, a)) {
                        if (!this.s.worktrees.isPreparing(a)) this.isolate(t, a);
                        continue;
                    }
                    try {
                        this.launch(t, a, 'dispatch');
                    } catch (e) {
                        // A path rejected before a thread exists must not silently stay in the auto queue.
                        if (!current(a) && e instanceof MessageError)
                            this.failedStart(a, 'dispatch', e.messageMsg);
                    }
                }
        if (
            t.reportToCoordinator &&
            !stageFinished(t) &&
            t.coordinator?.thread &&
            !this.recovery.held(t.coordinator.island) &&
            !this.s.limits.executionHeld(t.coordinator.island, t.coordinator.options.model) &&
            !this.s.active.has(t.coordinator.thread) &&
            allDone(t) &&
            !this.same(t, t.reportedSignature)
        )
            void this.report(t, true).catch(() => {}); // Report errors are persisted for manual retry.
    }
    private runRecovery(t: Task, a: Assignment) {
        const q = a.recovery!,
            { after, action } = q.row,
            o = options(after);
        const prev = current(a);
        const original = { island: a.island, model: a.model, effort: a.effort };
        try {
            if (action === 'resume') {
                this.s.limits.resume(this.s.thread(prev!.thread), q.resumeAt !== undefined);
            } else if (action === 'relay') {
                const draft = this.s.relayDraft(prev!.thread);
                if (q.command && !publicValue(draft.text)) throw new MessageError(makeMsg('cardPlan.stale'));
                this.s.relay(prev!.thread, after.island, draft.text, o);
            } else {
                if (after.island !== a.island)
                    Object.assign(a, { island: after.island, model: o.model, effort: o.effort });
                this.launch(
                    t,
                    a,
                    action,
                    action === 'continue' ? tr('thread.resumeTheOriginalTaskWhereItStopped') : undefined,
                    o,
                );
            }
        } catch (e) {
            if (current(a) === prev) {
                Object.assign(a, original);
                q.stale = true;
                if (prev) Object.assign(prev, fields('error', errorValue(e)));
                this.save();
            }
        }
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
    private failedStart(a: Assignment, kind: Attempt['kind'], reason: Msg) {
        delete a.recovery;
        a.attempts.push({
            failure: { reason: 'work', progress: 'notStarted' },
            id: uuid(),
            n: a.attempts.length + 1,
            thread: '',
            startedAt: Date.now(),
            endedAt: Date.now(),
            status: 'failed',
            turns: [],
            kind,
            ...fields('error', reason),
        });
        this.save();
    }
    private prepareWorktree(t: Task, a: Assignment, kind: Attempt['kind']) {
        if (checkStart(this.s, t, a, a.recovery?.row.after.permission)?.blocked)
            return Promise.resolve(false);
        const pending = this.worktreeRuns.get(a.id);
        if (pending) return pending;
        const run = this.s.worktrees
            .prepare(t, a)
            .then(
                () => true,
                (e: unknown) => {
                    const reason = errorValue(e);
                    this.failedStart(
                        a,
                        kind,
                        concat(
                            makeMsg('worktree.prepareFailed'),
                            typeof reason === 'string' ? maskHome(reason) : reason,
                        ),
                    );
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
    removal(t: Task): Removal {
        if (t.assignments.some(a => this.worktreeRuns.has(a.id) || this.s.worktrees.isPreparing(a)))
            return { kind: 'blocked', reason: 'worktree.busy' };
        return taskRemoval(
            {
                state: this.s.db.state,
                work: this.s.db.work,
                councils: this.s.council.items,
                verifyingThreads: [...this.s.verifier.live.values()].map(v => v.thread),
            },
            t,
            th => this.s.turnInFlight(th),
        );
    }
    // What a summary covers: each assignment's status plus its deliverables' modification times.
    outcome(t: Task) {
        const extra = taskExtras(this.s, t);
        return (
            signature(t) +
            '\n' +
            JSON.stringify(
                t.assignments.map(a =>
                    a.deliverables.map(p => fileStat(this.root(t, a), p, extra)?.mtimeMs ?? 0),
                ),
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
        this.checkReviews(t);
        if (
            automatic &&
            (!t.reportToCoordinator ||
                !t.coordinator?.thread ||
                this.s.active.has(t.coordinator.thread) ||
                this.recovery.held(t.coordinator.island) ||
                this.s.limits.executionHeld(t.coordinator.island, t.coordinator.options.model) ||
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
        // Whole-board eligibility, signature and receipts above; only the automatic text is
        // scoped to the latest round. A manual summary still quotes every assignment.
        const summary = (results: string) => tr('prompt.summary', { task: t.title, results });
        const whole = summary(this.reviews.results(t, t.assignments, true));
        const round = automatic ? this.reviews.roundResults(t) : undefined;
        const msg = round === undefined ? whole : summary(round);
        // A summary sent manually, by an older version or before a halt cleared the signature
        // carried the whole board for this same outcome. Never deliver it again as a round slice.
        const thread = t.coordinator.thread;
        const options = productOptions(this.s, t);
        const prompt = productPrompt(options);
        const hashes = [...new Set([msg, whole, msg + prompt, whole + prompt])].map(text =>
            fingerprint(thread, text),
        );
        // Reserve the signature in the same state snapshot as the outgoing turn.
        t.reportedSignature = sig;
        delete t.productOffer;
        delete t.reportError;
        delete t.reportErrorMsg;
        try {
            if (this.s.deliveries.rows.some(r => hashes.some(hash => blocks(r, thread, hash)))) {
                this.save();
                return;
            }
            t.reportTurn = this.s.deliveries.send(
                { kind: 'report', task: t.id, thread },
                msg + prompt,
                t.coordinator.options,
            );
            if (options.length)
                t.productOffer = { thread, turn: t.reportTurn, versions: options.map(o => o.version) };
            this.save();
        } catch (e) {
            delete t.reportedSignature;
            Object.assign(t, fields('reportError', concat(makeMsg('engine.summaryNotSent'), errorValue(e))));
            this.save();
            throw e;
        }
    }

    promotionSource(key: string, through?: number, creating = false) {
        return this.plans.promotionSource(key, through, creating);
    }
    writeToolDraft(source: DraftSource, turn: string, change: DraftChange, key: string, digest: string) {
        return this.plans.writeToolDraft(source, turn, change, key, digest);
    }
    writeToolPlan(source: Thread, turn: string, change: BoardChange, key: string, digest: string) {
        return this.plans.writeToolPlan(source, turn, change, key, digest);
    }
    executeRound(t: Task, commit: import('./task-operations').RoundCommit) {
        this.plans.executeRound(t, commit);
    }
    nextPlan(task: string) {
        return this.plans.nextPlan(task);
    }
    command(c: Command): string | void | Promise<void> {
        check(c && typeof c === 'object');
        if ((c.op === 'adoptPlan' || c.op === 'collaborate') && c.task)
            check(!(this.task(c.task) as ReworkTask).reworkDraft, tr('task.reviewDraft'));

        if (c.op === 'collaborate' || c.op === 'adoptPlan' || c.op === 'create' || c.op === 'fromThread')
            return this.plans.start(c);
        const t = this.task(c.task);
        if (c.op === 'scope') {
            this.scope.command(t, c, () => {
                if (!this.settleHandoff(t, this.assignment(t, c.assignment))) return false;
                this.advance(t);
                return true;
            });
            return;
        }
        if (c.op === 'retryCheck') return this.reviews.retry(t, c);
        if (c.op === 'checkReviews') return this.checkReviews(t);
        const revision = t.planRevision ?? 0;
        if ('revision' in c && c.revision !== undefined) check(c.revision === revision, tr('cardPlan.stale'));
        if (c.op === 'issue') {
            // Board attestations must reference real current workers; never
            // trust a client-provided thread or a row key as an identity.
            const worker = (id: string) => {
                const a = this.assignment(t, id);
                const r = current(a);
                check(r && assignmentIdentity(this.s, this.s.thread(r.thread)).a === a, tr('track.invalid'));
            };
            if (c.action === 'report') worker(c.source);
            else if (c.action === 'accept' || c.action === 'reject' || c.action === 'fix') worker(c.owner);
            else if (c.action === 'pass' || c.action === 'fail') {
                const issue = t.issues?.find(i => i.id === c.id);
                check(issue, tr('track.invalid'));
                worker(issue.owner);
                const reviewer = t.assignments.find(a => c.attempt && current(a)?.id === c.attempt);
                check(
                    reviewer && (c.reviewer === 'human' || c.reviewer === reviewer.id),
                    tr('track.invalid'),
                );
                worker(reviewer.id);
            }
            return recordIssue(this.s, t, c, this.issueSnapshot(t));
        }
        if (c.op === 'budget') {
            check(validCap(c.cap));
            const owner = c.assignment === undefined ? t : this.assignment(t, c.assignment);
            if (t.phase === 'active' && owner.budget !== c.cap) {
                this.s.authority.panel?.invalidate(t);
                t.planRevision = revision + 1;
            }
            owner.budget = c.cap;
            this.save();
            this.advance(t);
            return;
        }
        if (c.op === 'settings') {
            check(c.goal === undefined || (text(c.goal, 32000) && c.goal.trim()));
            if (c.budget !== undefined) check(validCap(c.budget));
            check(c.codexFast === undefined || typeof c.codexFast === 'boolean');
            check(
                text(c.title, 100) &&
                    c.title.trim() &&
                    typeof c.autoDispatch === 'boolean' &&
                    typeof c.reportToCoordinator === 'boolean' &&
                    Number.isInteger(c.maxParallel) &&
                    c.maxParallel >= 1 &&
                    c.maxParallel <= 128,
            );
            const changed =
                (c.coordinatorPermission !== undefined &&
                    c.coordinatorPermission !== t.coordinator?.options.permission) ||
                c.title !== t.title ||
                (c.goal !== undefined && c.goal !== t.goal) ||
                (c.budget !== undefined && c.budget !== t.budget) ||
                (c.codexFast !== undefined && c.codexFast !== t.codexFast) ||
                c.autoDispatch !== t.autoDispatch ||
                c.maxParallel !== t.maxParallel ||
                c.reportToCoordinator !== t.reportToCoordinator;
            if (c.coordinatorPermission !== undefined) {
                const co = t.coordinator;
                check(
                    co && coordinatorAccess(this.s.island(co.island), c.coordinatorPermission),
                    tr('engine.coordinatorAccess'),
                );
                // Takes effect from the coordinator's next turn; a running turn keeps the access it started with.
                if (t.phase === 'draft' && co.afterSeq != null)
                    t.promotionPermission ??= co.options.permission;
                co.options = { ...co.options, permission: c.coordinatorPermission };
                const th = co.thread && this.s.db.state.threads.find(x => x.id === co.thread);
                if (th) th.options = { ...th.options, permission: c.coordinatorPermission };
            }
            if (c.title !== t.title || (c.goal !== undefined && c.goal !== t.goal))
                t.descriptionRevision = (t.descriptionRevision ?? 0) + 1;
            if (t.phase === 'active' && changed) {
                this.s.authority.panel?.invalidate(t);
                t.planRevision = revision + 1;
            }
            if (c.goal !== undefined && c.goal !== t.goal) {
                t.goal = c.goal;
                delete t.goalShortened;
            }
            Object.assign(t, {
                ...(c.budget === undefined ? {} : { budget: c.budget }),
                ...(c.codexFast === undefined ? {} : { codexFast: c.codexFast }),
                title: c.title,
                autoDispatch: c.autoDispatch,
                reportToCoordinator: c.reportToCoordinator,
                maxParallel: c.maxParallel,
            });
            this.save();
            this.advance(t);
            return;
        }
        if (c.op === 'delete' || c.op === 'cancelAndRemove') {
            const removal = this.removal(t);
            if (removal.kind === 'blocked') throw Error(tr(removal.reason));
            if (c.op === 'cancelAndRemove')
                check(
                    removal.kind === 'cancel' &&
                        c.haltedAt === removal.command.haltedAt &&
                        c.revision === revision &&
                        c.signature === removal.command.signature,
                    tr('cardPlan.stale'),
                );
            else check(removal.kind === 'delete', tr('engine.onlyDraftsOrFinishedTasksCanBe'));
            this.s.authority.panel?.invalidate(t);
            this.s.limits.cancelScheduled(t);
            this.tasks.splice(this.tasks.indexOf(t), 1);
            for (const th of this.s.db.state.threads.filter(th => th.task === t.id)) {
                // Detached quota pauses must not resume as ordinary conversations on the next refresh.
                if (this.s.limits.waiting(th)) th.autoResume = false;
                if (th.role === 'coordinator' && !th.title && !th.titleMsg && !th.titleIsCustom)
                    Object.assign(th, fields('title', concat(t.title, makeMsg('engine.coordinator'))));
                delete th.task;
                delete th.assignment;
                delete th.role;
            }
            this.save();
            return;
        }
        if (c.op === 'report') return this.report(t);
        if (c.op === 'halt') {
            check(t.phase === 'active' && !t.halted, tr('engine.actionNotAvailableInThisState'));
            const running = t.assignments.filter(a => current(a)?.status === 'running'),
                co = t.coordinator?.thread,
                summarizing = !!co && this.s.active.has(co);
            this.s.authority.panel?.invalidate(t);
            t.halted = { at: Date.now(), stopped: running.map(a => a.id) };
            this.recovery.invalidate(t);
            this.s.limits.cancelScheduled(t);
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
            if (c.expected !== undefined) {
                const expected = c.expected;
                check(
                    expected &&
                        r &&
                        expected.attempt === r.id &&
                        expected.turn === r.turns.at(-1) &&
                        expected.version === r.reviewVersion,
                    tr('review.changed'),
                );
            }
            if (c.action === 'stop') {
                if (a.recovery) {
                    delete a.recovery;
                    if (r) {
                        r.status = 'stopped';
                        r.stopRequested = true;
                    } else {
                        a.attempts.push({
                            id: uuid(),
                            n: 1,
                            thread: '',
                            kind: 'dispatch',
                            turns: [],
                            startedAt: Date.now(),
                            endedAt: Date.now(),
                            status: 'stopped',
                            stopRequested: true,
                        });
                    }
                    this.save();
                    return;
                }
                check(s === 'running');
                return this.s.stop(r!.thread);
            }
            const retry = ['failed', 'stopped', 'missing', 'auth'].includes(s);
            if (c.action === 'pass' || c.action === 'override') {
                check(!a.reviewsKey && canRelease(a), tr('co.pending'));
                check(
                    r &&
                        (c.action === 'pass'
                            ? s === 'review' && (a.gate === 'review' || revisionLimit(a))
                            : retry),
                );
                const { decisions, reviewVersion } = r;
                this.reviews.decide(t, a, r, c.action, c.message);
                a.doneBy = 'user';
                try {
                    this.s.db.save();
                } catch (e) {
                    delete a.doneBy;
                    Object.assign(r, { decisions, reviewVersion });
                    throw e;
                }
                this.s.changed();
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
            requireStart(this.s, t, a);
            if (!this.s.worktrees.ready(t, a))
                return this.prepareWorktree(t, a, c.action as Attempt['kind']).then(ok => {
                    if (ok) this.launch(t, a, c.action as Attempt['kind'], c.message);
                });
            this.launch(t, a, c.action, c.message);
            return;
        }

        const pinned = (t as ReworkTask).reworkDraft;
        if (pinned)
            check(!['edit', 'replaceDraft', 'stageRound', 'undoPlan'].includes(c.op), tr('task.reviewDraft'));
        if (
            (c.op === 'autosave' && ('rework' in c || pinned)) ||
            (pinned && (c.op === 'confirmPlan' || c.op === 'cancelRound'))
        )
            return changeRework(this.s, t, this.reviews, c, command =>
                this.plans.change(t, command, revision),
            );
        return this.plans.change(t, c, revision);
    }
}
