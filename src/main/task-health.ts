import { issueStatus, blockedByIssue } from '../shared/task-issues';
import fs from 'node:fs';
import path from 'node:path';
import { MessageError } from '../shared/i18n';
import { replayEstimates } from '../shared/log-memory';
import { quotaEvidence, quotaForModel, type QuotaWakeup } from '../shared/quota';
import { resetTarget } from '../shared/reset-once';
import {
    allDone,
    assignmentRounds,
    blockers,
    canFinishStage,
    completionKind,
    current,
    currentDecision,
    done,
    latestCheck,
    pendingScope,
    reported,
    stageFinished,
    status,
    taskPath,
    verifying,
    type Assignment,
    type Task,
    type TaskPath,
} from '../shared/tasks';
import { unsettled } from '../shared/thread-lock';
import type { Thread } from '../shared/types';
import { pendingRequest } from '../shared/watch';
import { runningWork, visibleWork } from '../shared/work';
import { publicText, publicValue } from './collab-mcp';
import { check } from './store';
import { assignmentIdentity, inScope } from './task-scope';
import { fingerprint } from './receipts';
import type { Service } from './service';
import {
    assignmentThread,
    conversations,
    selectTaskRows,
    taskPage,
    taskSummary,
    taskTurn,
    type TaskQuery,
} from './task-observation';
import { inspectTarget, taskExtras } from './task-reviews';

type View = 'task_health' | 'task_deliverables' | 'task_recovery_preview';
type FileState = 'present' | 'missing' | 'stale' | 'withheld' | 'unverified';
const fileCounts = (): Record<FileState, number> => ({
    present: 0,
    missing: 0,
    stale: 0,
    withheld: 0,
    unverified: 0,
});

// inspectTarget enforces the registered root. Within it, check links before
// the leaf too: an alias into an ungranted sibling must give the same result
// whether the requested file exists there or not.
function insideGrant(a: Assignment, root: string, target: TaskPath) {
    if (!inScope(a, target.path)) return false;
    if (!a.writeScope.length) return true;
    let cursor = target.extra ?? root;
    const parts = target.path
        .slice(target.extra?.length ?? 0)
        .split('/')
        .filter(Boolean);
    for (const [index, part] of parts.entries()) {
        cursor = path.join(cursor, part);
        const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
        if (!stat) break;
        if (!stat.isSymbolicLink()) continue;
        cursor = fs.realpathSync.native(cursor);
        const resolved = path.join(cursor, ...parts.slice(index + 1));
        if (!inScope(a, target.extra ? resolved : path.relative(root, resolved))) return false;
    }
    return true;
}

function outputs(s: Service, t: Task, a: Assignment) {
    const r = current(a);
    const since = r ? (r.since ?? r.startedAt) : null;
    const root = s.tasks.root(t, a);
    const extra = taskExtras(s, t);
    const workspace = a.worktree && a.worktree.state !== 'removed' ? 'worktree' : 'project';
    const counts = fileCounts();
    const checked = new Map<string, boolean>();
    const registered = (dir: string) => {
        if (!checked.has(dir))
            checked.set(dir, path.isAbsolute(dir) && !path.relative(dir, fs.realpathSync.native(dir)));
        return checked.get(dir);
    };
    // Match TaskReviews.reviewSnapshot without calling checkReviews (which revokes
    // decisions and persists changes). The version and stat details stay local.
    const evidence: object[] = [];
    const files = a.deliverables.map((name, index) => {
        const entry = (state: FileState, location?: string, relative?: string) => {
            counts[state]++;
            return { index, state, location, path: relative && publicText(relative) };
        };
        let target;
        try {
            target = taskPath(name, true, extra);
        } catch {
            return entry('withheld');
        }
        const location = target.extra ? 'extra' : workspace;
        const relative = target.extra
            ? path.relative(target.extra, target.path).replace(/\\/g, '/')
            : target.path;
        try {
            // An isolated launch that never created a workspace has no output root.
            if (!target.extra && a.isolate && !a.worktree) return entry('unverified');
            if (!registered(target.extra ?? root) || !insideGrant(a, root, target)) return entry('withheld');
            const stat = inspectTarget(root, target, true);
            if (!stat) return entry('missing', location, relative);
            if (since !== null && stat.mtimeMs < since) return entry('stale', location, relative);
            const { size, mtimeMs, ctimeMs, ino } = stat;
            evidence.push({ path: name, size, mtimeMs, ctimeMs, ino });
            return entry('present', location, relative);
        } catch (e) {
            if (e instanceof MessageError && e.messageMsg.code === 'plan.expected.file')
                return entry('missing', location, relative);
            return entry(
                e instanceof MessageError && e.messageMsg.code === 'plan.pathCannotEscapeTheProject'
                    ? 'withheld'
                    : 'unverified',
            );
        }
    });
    const reviewChanged =
        r?.reviewVersion && evidence.length === files.length
            ? r.reviewVersion !== fingerprint(r.id, JSON.stringify([r.turns.at(-1), evidence]))
            : null;
    // Even a non-deliverable write grant can be revoked after approval and
    // block launch. Keep path errors separate from observed tool targets.
    let invalidScope = 0;
    let unverifiedScope = 0;
    for (const name of a.writeScope) {
        try {
            const target = taskPath(name, false, extra);
            if (target.extra || !a.isolate || a.worktree) {
                if (!registered(target.extra ?? root)) invalidScope++;
                else inspectTarget(root, target, false);
            }
        } catch (e) {
            if (e instanceof MessageError && e.messageMsg.code !== 'plan.unverifiedPath') invalidScope++;
            else unverifiedScope++;
        }
    }
    return { since, counts, files, reviewChanged, invalidScope, unverifiedScope };
}

// A sequence cursor is scoped to one attempt, never to the project. Only expose
// normalized milestones. Tool arguments, raw output, approvals and logs stay local.
const milestones = new Set([
    'turn.started',
    'message.done',
    'tool.started',
    'tool.done',
    'work.updated',
    'approval.requested',
    'approval.resolved',
    'input.requested',
    'input.resolved',
    'usage',
    'turn.ended',
    'error',
]);
export function taskEvidence(
    s: Service,
    t: Task,
    view: 'task_events' | 'task_result',
    x: { assignment: string; attempt: string; afterSeq?: number; limit?: number },
) {
    const a = s.tasks.assignment(t, x.assignment),
        r = current(a);
    check(
        r && r.id === x.attempt && a.task === t.id && t.assignments.filter(b => b.id === a.id).length === 1,
        'stale_attempt',
    );
    const th = r.thread ? assignmentThread(conversations(s, t), a) : undefined;
    check(
        !r.thread ||
            (th &&
                assignmentIdentity(s, th).a === a &&
                s.db.state.threads.filter(y => y.id === th.id).length === 1),
        'stale_attempt',
    );
    const turn = r.turns.at(-1);
    const header = {
        task: t.id,
        revision: t.planRevision ?? 0,
        assignment: a.id,
        attempt: r.id,
        turn: turn ?? null,
        status: status(t, a),
        attemptStatus: r.status,
        ...issueStatus(t, a.id),
    };
    const turns = new Set(r.turns);
    const rows = th
        ? (s.db.logs[th.id] ?? []).filter(
              e =>
                  e.threadId === th.id &&
                  e.turnId &&
                  turns.has(e.turnId) &&
                  (!e.data.task || e.data.task === t.id),
          )
        : [];
    if (view === 'task_events') {
        const events = [],
            limit = x.limit ?? 40;
        let more = false;
        for (const e of replayEstimates(rows)) {
            if (
                e.seq <= (x.afterSeq ?? 0) ||
                !milestones.has(e.kind) ||
                e.data.parent ||
                (e.kind === 'message.done' && e.data.role !== 'assistant')
            )
                continue;
            if (events.length === limit) {
                more = true;
                break;
            }
            events.push({ seq: e.seq, at: e.at, turn: e.turnId, kind: e.kind });
        }
        return { ...header, events, more, next: events.at(-1)?.seq ?? x.afterSeq ?? 0 };
    }
    const files = outputs(s, t, a),
        decision = currentDecision(a);
    const latest = rows.filter(e => e.turnId === turn);
    const end = latest.find(e => e.kind === 'turn.ended');
    const reply =
        r.status === 'completed' && !r.stopRequested && end?.data.status === 'completed'
            ? latest
                  .filter(
                      e =>
                          e.seq < end.seq &&
                          e.kind === 'message.done' &&
                          e.data.role === 'assistant' &&
                          !e.data.parent,
                  )
                  .at(-1)?.data.text
            : undefined;
    const safe =
        typeof reply === 'string' &&
        publicValue(reply) &&
        !/(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:etc|root|var|tmp|opt|mnt)\/)/i.test(reply);
    return {
        ...header,
        reply: safe ? reply.slice(0, 4000) : null,
        truncated: safe && reply.length > 4000,
        withheld: !!reply && !safe,
        verification: r.verify?.status ?? null,
        modelCheck: blockedByIssue(t, a.id) ? null : (latestCheck(a)?.state ?? null),
        deliverables: files.files,
        reviewChanged: files.reviewChanged,
        decision:
            !blockedByIssue(t, a.id) && decision && files.reviewChanged === false
                ? { action: decision.action, by: decision.by, at: decision.at }
                : null,
        completion:
            !blockedByIssue(t, a.id) && files.reviewChanged === false ? (completionKind(a) ?? null) : null,
        approved: false,
    };
}

// File-change events include proposals and unsuccessful tools. Count distinct
// targets, not successful writes. Never stat event paths or return them to MCP.
function scopeEvidence(s: Service, t: Task, a: Assignment, th?: Thread) {
    const extra = taskExtras(s, t);
    const root = s.tasks.root(t, a);
    const outside = new Set<string>();
    const turns = new Set(current(a)?.turns);
    function observe(name: unknown) {
        if (typeof name !== 'string' || !name) return;
        const absolute = path.resolve(root, name);
        const relative = path.relative(root, absolute);
        try {
            const target = taskPath(
                relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ? absolute : relative,
                true,
                extra,
            );
            if (inScope(a, target.path)) return;
        } catch {
            // Includes unregistered paths.
        }
        outside.add(process.platform === 'win32' ? absolute.toLowerCase() : absolute);
    }
    for (const e of th ? (s.db.logs[th.id] ?? []) : []) {
        if (e.threadId !== th?.id || !e.turnId || !turns.has(e.turnId)) continue;
        const d = e.data;
        if (d.type === 'fileChange' && e.kind.startsWith('tool.')) {
            const paths = d.fullPaths ?? d.relativePaths;
            if (Array.isArray(paths)) paths.forEach(observe);
        }
        if ((d.type === 'fileChange' || e.kind === 'approval.requested') && Array.isArray(d.preview?.files))
            for (const file of d.preview.files) {
                observe(file?.path);
                observe(file?.movePath);
            }
    }
    return outside.size;
}

// Use unresolved edges, not every historical dependency. Follow them beyond
// the query filter so an upstream row can explain later rounds too.
export function impact(t: Task) {
    const waiting = new Map<string, string[]>();
    for (const a of t.assignments) {
        if (done(a) || current(a)?.status === 'running') continue;
        for (const key of blockers(t, a)) {
            const list = waiting.get(key) ?? [];
            list.push(a.key);
            waiting.set(key, list);
        }
    }
    return (key: string) => {
        const reached = new Set([key]);
        for (const k of reached) for (const next of waiting.get(k) ?? []) reached.add(next);
        reached.delete(key);
        return [...reached].map(publicText);
    };
}

// A completed provider turn does not imply that its commands, delegated
// children, approvals, verification or delivery receipts have settled.
function activity(s: Service, t: Task, th?: Thread) {
    const family = th
        ? [...s.collab.relayFamily(th)].filter(x => x.project === t.project && (!x.task || x.task === t.id))
        : [];
    const ids = new Set(family.map(x => x.id));
    const receipts = (s.db.state.receipts ?? []).filter(
        r =>
            unsettled(r) &&
            (!r.task || r.task === t.id) &&
            (ids.has(r.thread) || (r.source && ids.has(r.source))),
    );
    const delivery =
        ['uncertain', 'notSent', 'failed', 'sending', 'queued'].find(state =>
            receipts.some(r => r.state === state),
        ) ?? null;
    const approval = family.some(
        x =>
            s.active.get(x.id)?.approvals.size ||
            pendingRequest(s.monitor.box.items, x.id)?.kind === 'approval',
    );
    const question = family.some(
        x =>
            s.active.get(x.id)?.inputs.size || pendingRequest(s.monitor.box.items, x.id)?.kind === 'question',
    );
    const delegation = s.collab.queue().some(d => ids.has(d.parentThread) && d.project === t.project);
    return {
        foreground: !!th && s.turnInFlight(th) && !s.active.get(th.id)?.backgroundAuto,
        delivery,
        approval,
        question,
        delegation,
        background: family.some(
            x =>
                s.work(x.id).some(w => runningWork(w) && (w.background || !s.turnInFlight(x))) ||
                (x !== th && s.turnInFlight(x)) ||
                s.active.get(x.id)?.backgroundAuto ||
                s.collab.scheduledTurn(x),
        ),
        verifying: [...s.verifier.live.values()].some(v => ids.has(v.thread)),
    };
}

// The dispatch wake-up and a paused turn's one-shot reservation are separate.
// A window reset, a passive usage broadcast or autoResume is not a scheduled read.
function scheduling(
    s: Service,
    t: Task,
    a: Assignment,
    th: Thread | undefined,
    state: string,
    wake?: QuotaWakeup,
) {
    const r = current(a);
    const review = state === 'verifying' && !verifying(a) && !latestCheck(a);
    const reviewer = review ? t.assignments.find(x => x.key === a.collaboration?.reviewerKey) : undefined;
    const co = review && !reviewer ? t.coordinator : undefined;
    const target =
        reviewer ?? (co && { island: co.island, model: co.options.model }) ?? a.recovery?.row.after ?? a;
    const island = s.db.settings.islands.find(i => i.id === target.island);
    const q = island && s.limits.values[island.id];
    const loginHeld = !!island && s.tasks.recovery.held(island.id);
    const job = th?.resetOnce;
    const valid =
        job &&
        !loginHeld &&
        !s.turnInFlight(th) &&
        s.limits.waiting(th) &&
        s.limits.last(th)?.turnId === job.turn &&
        resetTarget(s.db.state, th, island)?.turn === job.turn;
    const check = valid ? job.state : (wake?.status ?? null);
    const nextCheckAt =
        valid && job.state === 'armed' ? job.at : wake?.status === 'scheduled' ? wake.at : null;
    const model = state === 'paused' ? th?.options.model || a.model : target.model;
    const confirmResume =
        a.recovery?.row.action === 'resume' && !!island && s.limits.executionHeld(target.island, model);
    return {
        island: publicText(target.island),
        loginHeld,
        confirmResume,
        budgetHeld: s.limits.exhausted(t, a),
        quotaHeld:
            !!island &&
            (valid || a.recovery || s.limits.wakeup.released(a)
                ? s.limits.executionHeld(island.id, model)
                : s.limits.held(island.id, model)),
        awaitingRead: !!q?.awaitingRead,
        ...quotaEvidence(quotaForModel(q, island ? s.limits.model(island.id, model) : (model ?? ''))),
        readFailed: !!(q?.error || q?.errorMsg),
        resumeHold: th?.resumeHold && th.resumeHold.turn === r?.turns.at(-1) ? th.resumeHold.reason : null,
        check,
        nextCheckAt,
    };
}

const human = (reason: string, ...actions: string[]) => ({ reason, needsHuman: true, actions });
const wait = (reason: string, ...actions: string[]) => ({ reason, needsHuman: false, actions });
function pending(live: ReturnType<typeof activity>) {
    if (live.delivery === 'uncertain') return human('delivery_uncertain', 'reconcile_delivery');
    if (live.delivery === 'failed' || live.delivery === 'notSent')
        return human('delivery_failed', 'review_delivery');
    if (live.approval) return human('approval', 'review_permission');
    if (live.question) return human('question', 'answer');
    if (live.delegation) return human('worker_approval', 'review_delegation');
    if (live.delivery) return wait('delivering', 'wait');
    if (live.background) return wait('background', 'wait');
    if (live.verifying) return wait('verifying', 'wait');
}

function diagnose(
    t: Task,
    a: Assignment,
    state: string,
    th: Thread | undefined,
    facts: {
        live: ReturnType<typeof activity>;
        turn: ReturnType<typeof taskTurn>;
        schedule: ReturnType<typeof scheduling>;
        files: ReturnType<typeof outputs>;
        outsideScope: number;
        blockedBy: string[];
        preparing: boolean;
        lost: boolean;
        full: boolean;
    },
) {
    const { live, turn, schedule, files, outsideScope, blockedBy, preparing, lost, full } = facts;
    const r = current(a);
    const outstanding = pending(live);
    if (outstanding) return outstanding;
    // Scope decisions live on the board, not in the provider approval queue.
    // The worker can already have stopped to wait for a human decision.
    if (th && pendingScope(t, a)) return human('scope_approval', 'review_scope');
    if (preparing) return wait('preparing_workspace', 'wait');
    if (turn.live) {
        const symptom = turn.progress?.state;
        if (symptom === 'approval') return human('approval', 'review_permission');
        if (symptom === 'question') return human('question', 'answer');
        if (r?.stopRequested || turn.live.cancel) return wait('stopping', 'wait');
        if (symptom === 'stuck' || symptom === 'loop')
            return human('possible_' + symptom, 'inspect_progress');
        return wait(symptom === 'quiet' ? 'quiet' : 'running', 'wait');
    }
    if (live.foreground) return wait('busy', 'wait');
    if (state === 'running') return human('liveness_unknown', 'inspect_progress');
    if (verifying(a)) return wait('verifying', 'wait');
    if (lost) return human('work_unknown', 'inspect_prior_work');
    if (state === 'stale') return human('stale_recovery', 'review_recovery');
    if (t.halted && state !== 'done') return human('halted', 'review_halt');
    if (state === 'blocked') return wait('waiting_dependencies', 'check_prerequisites');
    if (state === 'stopped' && r?.stopRequested) return human('stopped', 'review_stop');
    if (state === 'done' && blockedByIssue(t, a.id)) return human('issue_pending', 'review_issues');
    if (state === 'done' && completionKind(a) === 'override') return wait('overridden', 'inspect_result');
    if (files.counts.withheld || files.invalidScope || outsideScope)
        return human('scope_mismatch', 'review_scope');
    if (files.unverifiedScope || (files.counts.unverified && r))
        return human('unverified_outputs', 'inspect_workspace');
    if (
        (state === 'done' || r?.status === 'completed' || state === 'missing') &&
        (files.counts.missing || files.counts.stale)
    )
        return human('missing_deliverables', 'inspect_outputs');
    if (state === 'missing') return human('result_not_rechecked', 'inspect_outputs');
    if (files.reviewChanged) return human('review_changed', 'recheck_review');
    if (state === 'done') {
        if (a.worktree?.state === 'active') return human('awaiting_merge', 'review_worktree');
        return wait('done');
    }
    if (state === 'review') {
        const canRevise =
            !full &&
            !blockedBy.length &&
            !schedule.loginHeld &&
            !schedule.budgetHeld &&
            !schedule.quotaHeld &&
            th;
        return canRevise ? human('human_review', 'pass', 'revise') : human('human_review', 'pass');
    }
    if (state === 'verifying') {
        const check = latestCheck(a);
        if (check?.state === 'auth') return human('auth', 'sign_in', 'review_check');
        if (check?.state === 'limit') return human('quota', 'review_quota', 'review_check');
        if (check?.state === 'interrupted' || check?.state === 'invalid')
            return human('check_interrupted', 'review_check');
        if (check?.state === 'running') return wait('model_review', 'wait');
        if (schedule.loginHeld) return human('auth', 'sign_in');
        if (schedule.budgetHeld) return human('budget', 'review_budget');
        if (full && (a.collaboration?.reviewerKey || check?.state === 'revise'))
            return wait('waiting_slot', 'wait');
        if (schedule.quotaHeld) return human('quota', 'review_quota');
        return wait('model_review', 'wait');
    }
    if (state === 'stopped' && r?.errorMsg?.code === 'appClosed')
        return human('interrupted', 'inspect_prior_work');
    if (schedule.loginHeld) return human('auth', 'sign_in');
    if (schedule.check === 'auth') return human('account_verification', 'verify_account');
    if (schedule.budgetHeld || turn.rows.some(e => e.kind === 'turn.ended' && e.data.reason === 'budget'))
        return human('budget', 'review_budget');
    if (blockedBy.length) return wait('waiting_dependencies', 'check_prerequisites');
    if (state === 'stopped' && r?.errorMsg?.code === 'scope.pending')
        return human('scope_followup', 'inspect_prior_work', 'review_recovery');
    if (!a.recovery && state === 'auth') return human('auth', 'review_recovery');
    if (state === 'stopped') return human('interrupted', 'inspect_prior_work');
    if (!a.recovery && r?.failure?.progress === 'unknown')
        return human('progress_unknown', 'inspect_prior_work');
    if (schedule.check === 'queued' || (full && (state === 'queued' || state === 'ready')))
        return wait('waiting_slot', 'wait');
    if (schedule.check === 'checking' || schedule.nextCheckAt !== null) return wait('quota', 'wait');
    if (schedule.quotaHeld || schedule.confirmResume || state === 'paused')
        return human('quota', 'review_quota');
    if (!r && !t.autoDispatch && !a.reviewsKey)
        return human('manual_dispatch', a.recovery ? 'review_recovery' : 'dispatch');
    if (a.recovery) return wait('recovery_queued', 'wait', 'review_recovery');
    if (state === 'ready') return wait('ready', 'wait');
    if (state === 'failed') {
        if (r?.verify && r.verify.status !== 'passed')
            return human('verification_failed', 'inspect_verification');
        if (a.reviewsKey) return human('check_interrupted', 'review_check');
        if (full || (r?.thread && !th)) return human('failed', 'inspect_prior_work');
        if (r?.failure?.reason === 'model') return human('failed', 'review_model');
        if (!th) return human('failed', 'redispatch');
        return human('failed', th.remote ? 'continue' : 'review_handoff');
    }
    return human('unknown', 'inspect_result');
}

// Task.phase describes approval, not completion. A stage end is an explicit
// milestone; neither a receipt nor a successful last row sets it.
function board(s: Service, t: Task, coordinator?: Thread) {
    const complete = allDone(t);
    const finished = stageFinished(t);
    const proposed = !!(t.roundDraft || t.roundPreview || t.draftOffer || t.stagedWork?.length);
    const taskState =
        t.phase === 'draft'
            ? 'draft'
            : t.halted
              ? 'halted'
              : proposed
                ? 'next_round_pending'
                : finished
                  ? 'stage_finished'
                  : complete
                    ? 'all_done_open'
                    : 'active';
    const live = activity(s, t, coordinator);
    const report = s.db.state.receipts
        ?.filter(r => r.task === t.id && r.kind === 'report' && r.thread === t.coordinator?.thread)
        .at(-1);
    const actions: string[] = [];
    const outstanding = pending(live);
    if (outstanding) actions.push(...outstanding.actions);
    if (blockedByIssue(t)) actions.push('review_issues');
    if (t.reportError || t.reportErrorMsg) actions.push('review_report');
    if (t.halted) actions.push('review_halt');
    else if (t.phase === 'draft' && t.draftTurn) actions.push('review_draft');
    else if (proposed) actions.push('review_round');
    const awaitingReport =
        complete &&
        !finished &&
        !t.halted &&
        t.reportToCoordinator &&
        !!coordinator &&
        !reported(t) &&
        !t.reportError &&
        !t.reportErrorMsg;
    if (awaitingReport && coordinator && !outstanding) {
        if (s.tasks.recovery.held(coordinator.island)) actions.push('sign_in');
        else if (s.limits.exhausted(t)) actions.push('review_budget');
        else if (s.limits.executionHeld(coordinator.island, t.coordinator?.options.model))
            actions.push('review_quota');
        else actions.push('wait');
    }
    const needsHuman = actions.some(action => action !== 'wait');
    return {
        taskState,
        allDone: complete,
        stageFinished: finished,
        nextRoundPending: proposed,
        autoDispatch: t.autoDispatch,
        actions,
        needsHuman,
        coordinatorActivity: coordinator ? live : null,
        reportDelivery: report?.state ?? null,
        reportUpdatedAt: report?.updatedAt ?? null,
        awaitingReport,
    };
}

// Unlike the interactive recovery preview, this issues no token and registers
// no plan. Surface only existing intent and the consequences of a board action.
function preview(a: Assignment, decision: ReturnType<typeof diagnose>) {
    const r = current(a);
    const queued = a.recovery?.row;
    const launch = decision.actions.find(x => ['dispatch', 'continue', 'redispatch', 'revise'].includes(x));
    return {
        queued: queued
            ? {
                  action: queued.action,
                  island: publicText(queued.after.island),
                  access: queued.after.access,
                  stale: !!a.recovery?.stale,
              }
            : null,
        newAttemptOn: launch ?? null,
        reusesConversation: launch ? launch === 'continue' || launch === 'revise' : null,
        manualStop: !!r?.stopRequested,
        uncertainProgress: r?.failure?.progress === 'unknown',
        requiresPriorInspection: r?.failure?.progress === 'unknown' || (decision.needsHuman && !launch),
    };
}

export function taskDiagnostics(s: Service, t: Task, caller: Thread, query: TaskQuery, view: View) {
    const rounds = assignmentRounds(t);
    const header = taskSummary(t, caller, Date.now(), rounds);
    const selected = selectTaskRows(t, query, rounds);
    const page = taskPage(query, selected.length);
    const linked = conversations(s, t);
    const detail = view === 'task_deliverables';
    const recovery = view === 'task_recovery_preview';
    const affected = impact(t);
    const wakeups = new Map<string, QuotaWakeup>();
    if (selected.some(row => row.approved && !current(row.approved)))
        for (const group of s.limits.wakeup.groups())
            for (const row of group.assignments) if (row.task === t.id) wakeups.set(row.assignment, group);
    const task = board(s, t, t.coordinator?.thread ? linked.get(t.coordinator.thread) : undefined);
    const counts: Record<string, number> = {};
    const totals = fileCounts();
    let nextCheckAt: number | null = null;
    let lastProgressAt: number | null = null;
    const assignments = selected.map(({ input, approved: a, round, state }, index) => {
        const r = a && current(a);
        const base = {
            assignment: a?.id ?? null,
            key: publicText(input.key),
            island: publicText(input.island),
            round,
            status: state,
            attempt: r?.id ?? null,
            attemptStatus: r?.status ?? null,
        };
        if (!a) return { ...base, ...wait(state), lastProgressAt: null, nextCheckAt: null };
        const th = assignmentThread(linked, a);
        const turn = taskTurn(s, th, r?.turns.at(-1), header.asOf);
        const files = outputs(s, t, a);
        for (const key of Object.keys(totals) as FileState[]) totals[key] += files.counts[key];
        const outsideScope = scopeEvidence(s, t, a, th);
        const live = activity(s, t, th);
        const schedule = scheduling(s, t, a, th, state, wakeups.get(a.id));
        const blockedBy = blockers(t, a).map(publicText);
        const lost =
            !!th &&
            s
                .work(th.id)
                .some(
                    w =>
                        visibleWork(w) &&
                        r?.turns.includes(w.turnId) &&
                        (w.status === 'lost' || w.status === 'unknown'),
                );
        const decision = diagnose(t, a, state, th, {
            live,
            turn,
            schedule,
            files,
            outsideScope,
            blockedBy,
            lost,
            preparing: s.worktrees.isPreparing(a),
            full: header.slots.available === 0,
        });
        const { nextCheckAt, ...queue } = schedule;
        if (index < page.start || index >= page.end)
            return {
                reason: decision.reason,
                needsHuman: decision.needsHuman,
                lastProgressAt: turn.lastProgressAt,
                nextCheckAt,
            };
        return {
            ...base,
            ...decision,
            blockedBy,
            affectedKeys: affected(a.key),
            lastProgressAt: turn.lastProgressAt,
            lastProgressKind: turn.lastProgressKind,
            nextCheckAt,
            schedule: queue,
            live,
            failure: r?.failure ? { reason: r.failure.reason, progress: r.failure.progress } : null,
            verification: r?.verify?.status ?? null,
            modelCheck: blockedByIssue(t, a.id) ? null : (latestCheck(a)?.state ?? null),
            completion: blockedByIssue(t, a.id) ? null : (completionKind(a) ?? null),
            ...issueStatus(t, a.id),
            worktree: a.worktree?.state ?? null,
            outsideScope,
            invalidScope: files.invalidScope,
            unverifiedScope: files.unverifiedScope,
            outputs: files.counts,
            reviewChanged: files.reviewChanged,
            ...(detail ? { since: files.since, deliverables: files.files } : {}),
            ...(recovery ? { recovery: preview(a, decision) } : {}),
        };
    });
    for (const row of assignments) {
        counts[row.reason] = (counts[row.reason] ?? 0) + 1;
        if (row.nextCheckAt !== null) nextCheckAt = Math.min(nextCheckAt ?? Infinity, row.nextCheckAt);
        if (row.lastProgressAt !== null) lastProgressAt = Math.max(lastProgressAt ?? 0, row.lastProgressAt);
    }
    // Never recommend ending a stage based on a filtered subset or on
    // approved status alone (e.g. a background command can still be writing).
    if (
        task.allDone &&
        !task.actions.length &&
        assignments.length === header.count &&
        assignments.every(a => a.reason === 'done') &&
        canFinishStage(t) &&
        s.tasks.removal(t).kind !== 'blocked'
    )
        task.actions.push('finish_stage');
    return {
        ...header,
        ...task,
        ...(recovery ? { previewOnly: true } : {}),
        matchedCount: assignments.length,
        ...page.info,
        counts,
        outputs: totals,
        needsHuman: task.needsHuman || assignments.some(a => a.needsHuman),
        lastProgressAt,
        nextCheckAt,
        assignments: assignments.slice(page.start, page.end),
    };
}
