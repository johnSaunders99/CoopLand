import { blockedByIssue } from './task-issues';
import {
    validRequirements,
    assignmentFences,
    completedFences,
    planBlocks,
    planInput,
    sameSource,
    type AppendBaseline,
    type PlanBlock,
    type PlanSource,
} from './task-plan-blocks';
import { effortName, effortChoices, modelCapabilities, modelEntry, modelFast } from './agents';
import { counted, languages, say } from './i18n';
import { tr, t as translate, type Msg, type Lang, msg, concat, MessageError, errorValue } from './i18n';
import { validCap } from './quota';
import { finalVerify, verifyOk, type Verification } from './verify';
import { type ModelList, type Event, type Island, type Options, type Permission, type Thread } from './types';
export interface Input {
    // Optional exact member of deliverables, never an additional path or a grant.
    finalProduct?: string;
    requires?: string[];
    budget?: number | null;
    key: string;
    title: string;
    island: string;
    brief: string;
    writeScope: string[];
    deliverables: string[];
    dependsOn: string[];
    effort: string;
    model?: string;
    // A proposed row preference, never a provider option or permission. Only
    // an approved, supported Codex "true" may become Options.fast.
    fast?: boolean;
    permission: Permission;
    gate: 'auto' | 'review';
    // Run this assignment in its own git worktree; its changes reach the project folder only when you approve the merge.
    isolate?: boolean;
}
// An assignment's own git worktree. root is the worktree, folder the project inside it (a project can be a
// subfolder of its repository), top the repository's main working tree. patch is the merged change, kept to undo it.
export interface Worktree {
    root: string;
    folder: string;
    top: string;
    branch: string;
    base: string;
    createdAt: number;
    linked?: string[];
    state: 'active' | 'merged' | 'removed';
    mergedAt?: number;
    patch?: string;
    files?: string[];
    removedAt?: number;
    // The checkpoint of the project folder taken just before the merge.
    backup?: string;
}
// A gate decision is not a tool permission, a reviewer's reply or a completion flag.
// One attempt can receive several results (follow-up turns or edited deliverables).
export interface ReviewDecision {
    action: 'pass' | 'revise' | 'override';
    by: 'user';
    at: number;
    attempt: string;
    turn?: string;
    version: string;
    files: { path: string; size?: number; mtimeMs?: number }[];
    note?: string;
}
export type CheckMode = 'none' | 'coordinator' | 'reviewer';
export type CollaborationDraft = {
    op: 'collaborate';
    thread: string;
    through: number;
    task?: string;
    revision?: number;
    council?: { id: string; round: number; seat?: number };
    title: string;
    goal: string;
    implementer: string;
    permission: 'ask' | 'full';
    gate: Input['gate'];
    checkMode: CheckMode;
    criteria: string;
    maxRevisions: 1 | 2 | 3;
    reviewer?: string;
    attachments?: import('./attachments').ConfirmedFiles;
};
export interface Collaboration {
    key: string;
    reviewerKey?: string;
    council?: string;
    implementer: string;
    permission: Permission;
    gate: Input['gate'];
    reviewer?: string;
    checkMode: CheckMode;
    criteria: string[];
    maxRevisions: number;
    sharing?: { files: import('./attachments').SharedFile[]; images?: string; confirm: string };
}
export interface ModelCheck {
    version: string;
    thread: string;
    turn?: string;
    state: 'running' | 'pass' | 'revise' | 'invalid' | 'limit' | 'auth' | 'interrupted';
    items?: { pass: boolean; reason: string }[];
}
export interface Attempt {
    // Immutable references per completed turn. A follow-up never inherits a selection or a pass.
    products?: { turn: string; path: string; source: 'plan' | 'reply'; version?: string }[];
    // Exact file events observed under a temporary exception. Never a grant.
    scopeWrites?: string[];
    // Board registration is intake only. The main process also requires its live record.
    scopeCandidate?: { root: string; turn: string; revision: number; binding: string };
    // Evidence from turn.ended, before any outstanding background work drains.
    // A null snapshot is a known absence, not a pre-feature attempt.
    scopeWait?: { request: string; files: string | null };
    checks?: ModelCheck[];
    automaticRevision?: true;
    reviewVersion?: string;
    decisions?: ReviewDecision[];
    failure?: import('./task-recovery').TaskFailure;
    // A stop request wins over a late provider error, including across restart.
    stopRequested?: true;
    stamp?: import('./flow').Stamp;
    // 24b: the project verification after the last completed turn. A failure turns the attempt into failed.
    verify?: Verification;
    id: string;
    n: number;
    thread: string;
    kind: 'dispatch' | 'continue' | 'redispatch' | 'revise' | 'resume' | 'relay';
    since?: number;
    from?: string;
    startedAt: number;
    startTurn?: string;
    turns: string[];
    endedAt?: number;
    error?: string;
    errorMsg?: Msg;
    previousStatus?: 'completed' | 'missing' | 'failed' | 'stopped' | 'paused';
    status: 'running' | 'completed' | 'missing' | 'failed' | 'stopped' | 'superseded' | 'paused';
}
export interface Assignment extends Input {
    // The first dispatch of a locally confirmed MCP batch still needs its live
    // one-shot authorization. A restored marker is never permission to launch.
    executionGrant?: string;
    // Route approved for the first dispatch of a tool proposal, not a grant for retries.
    approvedRoute?: string;
    collaboration?: Collaboration;
    reviewsKey?: string;
    recovery?: import('./task-recovery').RecoveryQueue;
    id: string;
    task: string;
    // Approval batch, not the attempt number. Older tasks predate this field.
    round?: number;
    attempts: Attempt[];
    doneBy?: 'user' | 'auto';
    warnings?: string[];
    warningsMsg?: Msg[];
    worktree?: Worktree;
    // 2a: the attempt whose commands CoopLand allows for you. It ends with that attempt; risky commands still ask.
    allowCommands?: string;
}
// What a merge or undo reports: the files it changed, or the files that stopped it (nothing was changed then).
export type MergeResult = {
    applied?: number;
    undone?: true;
    removed?: true;
    conflicts?: string[];
    detail?: string;
};
export interface WorktreeAPI {
    available(project: string): Promise<boolean>;
    diff(
        task: string,
        assignment: string,
    ): Promise<{ rows: import('./checkpoints').Row[]; merged?: string[]; after?: string[] }>;
    apply(task: string, assignment: string): Promise<MergeResult>;
    undo(task: string, assignment: string): Promise<MergeResult>;
    remove(task: string, assignment: string, discard: boolean): Promise<MergeResult>;
}
/** The assignment a thread works for: its own, or its parent's for a delegated worker. */
export function ownerOf(
    state: { threads: Thread[]; tasks: Task[] },
    t: Thread,
): { task?: Task; a?: Assignment } {
    let root = t;
    for (let i = 0; i < 32 && root.delegatedFrom; i++) {
        const parent = state.threads.find(x => x.id === root.delegatedFrom!.thread);
        if (!parent) break;
        root = parent;
    }
    const task = root.task ? state.tasks.find(x => x.id === root.task) : undefined;
    return { task, a: task?.assignments.find(x => x.id === root.assignment) };
}
/** The key of the folder an assignment's worktree works in. Its checkpoints live in a shadow of that name. */
export const worktreeKey = (project: string, assignment: string) => project + '-wt-' + assignment;
/**
 * Which folder a thread works in, as a key: its assignment's worktree while that exists, else its project.
 * Turns, checkpoints and verification in different keys never touch the same files.
 */
export function workspaceKey(state: { threads: Thread[]; tasks: Task[] }, t: Thread) {
    const { task, a } = ownerOf(state, t);
    return task && a?.worktree && a.worktree.state !== 'removed' ? worktreeKey(t.project, a.id) : t.project;
}
// Suggestions only. Neither an approved subpath nor a brief registers a root.
export function candidateRoots(a: Assignment) {
    if (a.isolate || a.worktree || a.reviewsKey || a.permission === 'read') return [];
    const roots = new Set<string>();
    for (const p of a.writeScope) {
        const match = /^(\.cache\/([a-z0-9][a-z0-9_-]*)\/candidate)\/.+/i.exec(p);
        if (match && !/^(test|dev|e2e|vite|electron|npm|node_modules)$/i.test(match[2])) roots.add(match[1]);
    }
    return [...roots];
}

export interface ScopeRequest {
    candidate?: string;
    refusal?: 'unregistered' | 'unsafe' | 'reserved';
    // Audit only; expiry or a changed version invalidates the current state.
    lastDecision?: { action: 'approve' | 'reject' | 'revoke' | 'forward' | 'withdraw'; at: number };
    id: string;
    assignment: string;
    attempt: string;
    thread: string;
    turn: string;
    revision: number;
    binding: string;
    paths: string[];
    reason: string;
    createdAt: number;
    expiresAt: number;
    state:
        | 'pending'
        | 'approved'
        | 'rejected'
        | 'revoked'
        | 'forwarded'
        | 'expired'
        | 'invalid'
        | 'preauthorized'
        | 'used';
    key?: string;
    digest?: string;
    conflicts: string[];
    owners: string[];
    owner?: string;
    automatic?: boolean;
    withdrawnByWorker?: true;
    unresolvedAtExpiry?: true;
}
// Stable machine reasons, independent of the current display language.
export function scopeReason(q: ScopeRequest) {
    if (q.refusal) return q.refusal;
    if (q.withdrawnByWorker) return 'withdrawn';
    if (q.state === 'pending') return q.conflicts.length ? 'writer_busy' : 'awaiting_decision';
    if (q.state === 'rejected') return 'board_denied';
    if (q.state === 'invalid') return 'conditions_changed';
    return q.state;
}

export function pendingScope(t: Task, a: Assignment, now = Date.now()): ScopeRequest | undefined {
    const r = current(a);
    if (
        t.phase !== 'active' ||
        t.halted ||
        a.doneBy ||
        a.recovery ||
        !r ||
        r.stopRequested ||
        (r.status !== 'running' && r.status !== 'stopped')
    )
        return;
    const revision = t.planRevision ?? 0;
    const base = t.scopeDraft?.editor === revision ? t.scopeDraft.base : revision;
    return t.scopeRequests?.find(
        q =>
            q.state === 'pending' &&
            q.assignment === a.id &&
            q.attempt === r.id &&
            q.thread === r.thread &&
            q.turn === r.turns.at(-1) &&
            q.revision === base &&
            q.createdAt <= now &&
            now < q.expiresAt,
    );
}
export type ScopeCommand = { op: 'scope'; task: string; revision: number; assignment: string } & (
    | { action: 'registerCandidate'; root: string; attempt: string; turn: string }
    | { action: 'preauthorize'; paths: string[]; attempt: string; turn: string }
    | { action: 'approve' | 'reject' | 'revoke'; request: string }
    | { action: 'forward'; request: string; owner: string }
);
// Only the trusted board sees these projections. Never put preview tokens or
// review handles in Task, generic Command, or the model-facing tool schemas.
export interface PanelBatch {
    preflight?: import('./task-preflight').Preflight[];
    token: string;
    expiresAt: number;
    rows: (import('./task-actions').TaskActionView & {
        eligible: boolean;
        input?: Input;
        folder?: string;
    })[];
    round?: Input[];
    // Frozen at preview; an inherited tier can also affect cost.
    roundFast?: boolean[];
}
export type PanelLimits = { minutes: number; maxTokens: number; maxRounds: number } & (
    | { kind: 'council'; islands: string[] }
    | { kind: 'operations'; maxParallel: number; picks: { token: string; assignments?: string[] }[] }
);
export interface PanelReview {
    id: string;
    revision: number;
    reviewBy: number;
    limits: PanelLimits;
    batches: PanelBatch[];
    folder: string;
    extra: string[];
    expiresAt?: number;
}
export type PanelCommand = { task: string } & (
    | {
          action: 'environment';
          revision: number;
          capability: import('./task-preflight').Capability;
          state: (typeof import('./task-preflight').evidence)[number];
          confirmed: true;
      }
    | { action: 'status' }
    | { action: 'preview'; revision: number; limits: PanelLimits }
    | { action: 'start'; review: string; confirmed: true }
    | { action: 'reject'; token: string }
    | { action: 'pause' | 'revoke'; session: string }
);
export type PanelDecision = {
    at: number;
    state: 'active' | 'paused' | 'rejected' | 'ended' | import('./task-authority').AuthorityStop;
};
export interface PanelStatus {
    pending: PanelBatch[];
    review?: PanelReview;
    active?: PanelReview;
    admitted?: number;
    decision?: PanelDecision;
    councilAvailable: boolean;
}
export interface Task {
    // A last decision is display history, never an authorization.
    panelDecision?: PanelDecision;
    // Audit only. A saved policy never confers authority on a new process.
    authority?: import('./task-authority').TaskGrant[];
    // Independent of CLI permission, the approved plan and temporary command allowances.
    issues?: import('./task-issues').TaskIssue[];
    scopeRequests?: ScopeRequest[];
    codexFast?: boolean;
    stagedWork?: Collaboration[];
    councilSources?: string[];
    budget?: number | null;
    id: string;
    project: string;
    title: string;
    goal: string;
    coordinator?: {
        island: string;
        thread?: string;
        // A promoted chat keeps its history. Only turns started beyond this sequence belong to the task.
        afterSeq?: number;
        options: Options;
        planning?: boolean;
    };
    autoDispatch: boolean;
    reportToCoordinator: boolean;
    maxParallel: number;
    phase: 'active' | 'draft';
    draft?: {
        assignments: Input[];
        raw?: string;
        problems?: string[];
        problemsMsg?: PlanIssue[];
    };
    assignments: Assignment[];
    // Only receipts containing explicit passes. The journal text itself stays immutable.
    reviewReceipts?: Record<string, string>;
    draftTurn?: string;
    draftSource?: PlanSource;
    roundSources?: (PlanSource & { round?: number })[];
    roundStarts?: Record<number, number>;
    // Explicit local milestones, not approvals, delivery receipts or model summaries.
    stageEnds?: Record<number, { at: number; signature: string }>;
    goalShortened?: true;
    promotionPermission?: Permission;
    descriptionRevision?: number;
    // A selected next round is not part of the dispatch list until explicit approval.
    roundPreview?: { source: PlanSource; assignments: Input[] };
    // Active edits are a complete proposed list, never read by the scheduler.
    roundDraft?: Input[];
    // A board proposal, never a dispatch intent. Fast is attached to a stable ID, not a display key.
    toolPlan?: {
        key: string;
        turn: string;
        source: string;
        base: string;
        proposed: string;
        baseline?: AppendBaseline;
        routes: string[];
        assignment?: string;
        fast?: boolean;
    };
    draftEdited?: boolean;
    planRevision?: number;
    // Only an uncommitted MCP proposal can advance the editor without changing worker authority.
    scopeDraft?: { editor: number; base: number };
    planUndo?: Pick<
        Task,
        | 'draft'
        | 'draftEdited'
        | 'draftExcluded'
        | 'draftTurn'
        | 'draftSource'
        | 'draftOffer'
        | 'roundDraft'
        | 'roundPreview'
    >;
    // A replacement is a proposal, never the approved work list.
    draftOffer?: { turn: string; raw: string; source?: PlanSource; invalid?: true };
    draftExcluded?: string[];
    // The coordinator turn whose later plan was last taken into a next round or set aside, so it is offered once.
    nextFrom?: string;
    // A proposal already visible when the user approved a round is not new work.
    reviewedTurn?: string;
    reportTurn?: string;
    // Worker replies suggest a version only. The original coordinator must
    // select one of the offered versions on its own completed report turn.
    productOffer?: { thread: string; turn: string; versions: string[] };
    productConfirmation?: {
        thread: string;
        turn: string;
        version: string;
        assignment: string;
        attempt: string;
        round: number;
    };
    finishedReport?: string;
    reportedSignature?: string;
    // Stopped as a whole: no automatic dispatch, resume or summary until the user resumes it.
    // stopped lists the assignments this stop interrupted; resuming continues them.
    halted?: { at: number; stopped: string[] };
    reportError?: string;
    reportErrorMsg?: Msg;
    createdAt: number;
    approvedAt?: number;
}

// Activity, pending removals and open deliveries are checked against live state at submission.
export function canPromote(t: Thread): boolean {
    return !(
        t.task ||
        t.assignment ||
        t.role ||
        t.delegatedFrom ||
        t.workerAccess ||
        t.relayTo ||
        t.archivedAt != null ||
        t.council
    );
}

export interface TaskSummary {
    title: string;
    goal: string;
    completed: string;
    pending: string;
    acceptance: string;
}
export type SummaryRequest = {
    request: string;
    thread: string;
    island: string;
    model: string;
    through: number;
    consent: true;
};

// Keep the existing task goal contract: the coordinator and every worker see the same reviewed text.
export function summaryGoal(fields: TaskSummary) {
    return [
        fields.goal,
        ...(['completed', 'pending', 'acceptance'] as const)
            .filter(key => fields[key].trim())
            .map(key => tr(`promote.${key}`) + '\n' + fields[key].trim()),
    ].join('\n\n');
}

// Preserve the original array for ordinary tasks and reuse the projection for ledger and timeline reads.
const taskLogCache = new WeakMap<Event[], { after: number; last: number; rows: Event[] }>();
export function taskThreadLog(t: Task, thread: string, events: Event[] = []) {
    const co = t.coordinator;
    if (co?.thread !== thread || co.afterSeq == null) return events;
    const after = co.afterSeq,
        last = events.at(-1)?.seq ?? 0,
        cached = taskLogCache.get(events);
    if (cached?.after === after && cached.last === last) return cached.rows;
    // Late usage corrections can belong to a turn before promotion. Sequence alone isn't sufficient.
    const turns = new Set<string>();
    const rows = events.filter(e => {
        if (e.seq <= after || !e.turnId) return false;
        if (e.kind === 'turn.started') turns.add(e.turnId);
        return turns.has(e.turnId);
    });
    taskLogCache.set(events, { after, last, rows });
    return rows;
}

export type Action = 'dispatch' | 'stop' | 'continue' | 'revise' | 'redispatch' | 'pass' | 'override';
export type AdoptPlan = {
    op: 'adoptPlan';
    source: PlanSource;
    raw: string;
    through: number;
    task?: string;
    revision?: number;
};
export type Command =
    | import('./task-issues').IssueCommand
    | ScopeCommand
    | CollaborationDraft
    | {
          // Board-only permission change. Never part of a generated plan, dispatch, or MCP request.
          op: 'setRoundAccess';
          task: string;
          signature: string;
          ids: string[];
          permission: 'ask' | 'full';
          includeStopped: boolean;
      }
    | {
          op: 'undoPromotion';
          task: string;
          thread: string;
          revision: number;
          descriptionRevision: number;
          through: number;
      }
    | { op: 'finishStage'; task: string; revision: number; signature: string }
    | { op: 'describe'; task: string; title: string; goal: string; descriptionRevision: number }
    | { op: 'discardWork'; task: string; revision: number; key: string }
    | { op: 'retryCheck'; task: string; assignment: string; version: string }
    | AdoptPlan
    | {
          op: 'autosave';
          task: string;
          revision: number;
          phase: Task['phase'];
          assignments: Input[];
          excluded: string[];
      }
    | {
          op: 'confirmPlan';
          configReview?: string;
          task: string;
          descriptionRevision?: number;
          revision: number;
          phase: Task['phase'];
          full: string[];
      }
    | { op: 'undoPlan'; task: string; revision: number }
    | { op: 'stageRound'; task: string; revision: number; turn: string }
    | { op: 'cancelRound'; task: string; revision: number }
    | {
          op: 'fromThread';
          thread: string;
          title: string;
          goal: string;
          plan?: string;
          through?: number;
          selection?: AdoptPlan;
          goalShortened?: true;
          council?: CollaborationDraft['council'];
      }
    | {
          op: 'create';
          project: string;
          title: string;
          goal: string;
          island?: string;
          // The coordinator's access; ACP islands take ask or full (Turbo: CoopLand answers their requests).
          permission?: import('./types').Permission;
      }
    | {
          op: 'settings';
          goal?: string;
          codexFast?: boolean;
          budget?: number | null;
          task: string;
          title: string;
          autoDispatch: boolean;
          reportToCoordinator: boolean;
          maxParallel: number;
          coordinatorPermission?: import('./types').Permission;
      }
    | {
          op: 'draft' | 'edit';
          excluded?: string[];
          task: string;
          assignments: Input[];
          // edit only: the coordinator turn whose plan this next round came from (see planTurn).
          from?: string;
          revision?: number;
      }
    | {
          // The coordinator's later plan is not wanted: it is not offered again.
          op: 'skipPlan';
          revision?: number;
          task: string;
          turn: string;
      }
    | {
          op: 'replaceDraft' | 'keepDraft';
          revision?: number;
          task: string;
          turn: string;
      }
    | {
          op: 'discuss' | 'plan' | 'repair' | 'approve' | 'report' | 'delete' | 'halt' | 'unhalt';
          task: string;
      }
    | {
          op: 'cancelAndRemove';
          task: string;
          haltedAt: number;
          revision: number;
          signature: string;
      }
    | {
          op: 'budget';
          task: string;
          assignment?: string;
          cap: number | null;
      }
    | {
          op: 'checkReviews';
          task: string;
      }
    | {
          op: 'action';
          task: string;
          assignment: string;
          action: Action;
          message?: string;
          // The card the user actually saw. Older callers may omit this guard.
          expected?: { attempt: string; turn?: string; version?: string };
      };
export const fresh = (island: string, key = 'A'): Input => ({
    key,
    title: '',
    island,
    brief: '',
    writeScope: [],
    deliverables: [],
    dependsOn: [],
    effort: 'high',
    permission: 'ask',
    gate: 'auto',
});
// Legacy board actions have a single default. Keep that default tied to an actual
// assignment block, never an unrelated trailing JSON object or a concatenation.
export function planTurn(events: readonly Event[]) {
    const last = [...completedFences(events)].at(-1);
    if (last) return { turn: last.source.turn, text: last.raw, source: last.source };
}

// The board has one automatic offer. Chat cards can still explicitly choose
// any other block, including a sibling of an already reviewed proposal.
export function nextPlanOffer(t: Task, events: readonly Event[]) {
    if (t.phase !== 'active' || t.roundPreview || t.roundDraft || t.draftOffer) return;
    const offer = planTurn(events);
    if (
        offer &&
        offer.turn !== t.draftTurn &&
        offer.turn !== t.nextFrom &&
        offer.turn !== t.reviewedTurn &&
        !t.roundSources?.some(s => sameSource(s, offer.source))
    )
        return offer;
}

export function promotionPlan(events: readonly Event[]) {
    const plan = planBlocks(events).at(-1);
    if (plan) return { ...plan, turn: plan.source.turn, count: plan.assignments.length };
}

// A next round's keys: one the task already uses gets the first free number after it (A becomes A2), and the round's
// own dependencies follow the rename; a dependency on a key the round does not define stays on the existing assignment.
export function renameRound(xs: Input[], taken: Iterable<string>): Input[] {
    const used = new Set(taken),
        own = new Set(xs.map(x => x.key)),
        names = new Map<string, string>();
    for (const x of xs) {
        if (!used.has(x.key)) {
            used.add(x.key);
            continue;
        }
        let n = 2;
        while (used.has(x.key + n) || own.has(x.key + n)) n++;
        names.set(x.key, x.key + n);
        used.add(x.key + n);
    }
    return xs.map(x => ({
        ...x,
        key: names.get(x.key) ?? x.key,
        dependsOn: x.dependsOn.map(k => (own.has(k) ? (names.get(k) ?? k) : k)),
    }));
}
export interface TaskPath {
    path: string;
    extra?: string;
}
// Match the longest registered root on a component boundary. Keep POSIX paths case sensitive.
const slashes = (p: string) => p.replace(/\\/g, '/');
const absolute = /^(?:[a-z]:)?\//i;
function extraRoot(p: string, dirs: readonly string[]) {
    const fold = (s: string) => (p.startsWith('/') ? s : s.toLowerCase());
    let best: string | undefined;
    for (const dir of dirs) {
        const folder = slashes(dir);
        if (!absolute.test(folder) || folder.startsWith('//')) continue;
        const root = folder.replace(/\/+$/, '');
        if (
            (best === undefined || root.length > best.length) &&
            fold(p.slice(0, root.length)) === fold(root) &&
            (p.length === root.length || p[root.length] === '/')
        )
            best = root;
    }
    if (best === undefined) throw new MessageError(msg('plan.useAProjectRelativePath'));
    return best;
}
function parsePath(s: string, file: boolean, dirs: readonly string[] | null): TaskPath {
    if (typeof s !== 'string' || !s.trim() || s !== s.trim())
        throw new MessageError(msg('plan.pathCannotBeEmptyOrHaveSurrounding'));
    const p = slashes(s);
    if (/[?*\[\]]/.test(p)) throw new MessageError(msg('plan.wildcardsNotSupported'));
    const prefix = p.match(absolute)?.[0] ?? '';
    if (p.startsWith('//') || /[:<>"|\x00-\x1f]/.test(p.slice(prefix.length)))
        throw new MessageError(msg('plan.useAProjectRelativePath'));
    const bits = p
        .slice(prefix.length)
        .split('/')
        .filter(b => b && b !== '.');
    const extra = prefix && dirs ? extraRoot(prefix + bits.join('/'), dirs) : undefined;
    const floor = extra === undefined ? 0 : extra.slice(prefix.length).split('/').filter(Boolean).length;
    const parts: string[] = [];
    for (const bit of bits) {
        if (bit === '..') {
            if (parts.length <= floor) throw new MessageError(msg('plan.pathCannotEscapeTheProject'));
            parts.pop();
            continue;
        }
        if (
            /[. ]$/.test(bit) ||
            /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(bit)
        )
            throw new MessageError(msg('plan.unsupportedPathName'));
        parts.push(bit);
    }
    if ((!parts.length && !prefix) || (file && (parts.length === floor || /\/(?:\.|\.\.)?$/.test(p))))
        throw new MessageError(msg(file ? 'plan.expected.file' : 'plan.expected.item'));
    const path = prefix + parts.join('/') + (parts.length && p.endsWith('/') ? '/' : '');
    if (extra === undefined) return { path };
    return { path: extra + path.slice(extra.length), extra: floor ? extra : prefix };
}
export function taskPath(s: string, file: boolean, extra: readonly string[] = []) {
    return parsePath(s, file, extra);
}
export function cleanPath(s: string, file = false, extra: readonly string[] = []) {
    return taskPath(s, file, extra).path;
}
type PlanIsland = string | (Pick<Island, 'id' | 'provider' | 'preset'> & { model?: string });
export function planChoices(
    island?: PlanIsland,
    list?: ModelList,
    model?: string,
): { permissions: Permission[]; efforts: string[]; fastSupported: boolean | null } {
    const target = typeof island === 'object' ? island : undefined;
    const entry = modelEntry(target, list, model);
    return {
        permissions: target?.provider === 'acp' ? ['ask', 'full'] : ['read', 'ask', 'full'],
        efforts: effortChoices(target, list, model ?? ''),
        fastSupported: modelFast(target, entry),
    };
}
// A task preference applies only when supported. An explicit off is valid on
// any island; an explicit on must be proven for this exact Codex route.
export function assignmentFast(
    task: Pick<Task, 'codexFast'>,
    row: Pick<Assignment, 'island' | 'model' | 'fast'>,
    island: Island | undefined,
    list?: ModelList,
) {
    const target = island?.id === row.island ? island : undefined;
    const { fastSupported } = planChoices(target, list, row.model);
    if (row.fast !== undefined) {
        if (target && row.fast === false) return 'off';
        return row.fast === true && fastSupported ? 'require' : 'invalid';
    }
    return task.codexFast === true && fastSupported ? 'prefer' : 'off';
}
export function startedAssignments(t: Task) {
    return new Map(
        t.assignments.filter(a => a.attempts.length || a.doneBy || a.recovery).map(a => [a.key, a]),
    );
}
// Old saves retain the approved draft but only one task-level approval time. Beyond
// that first batch, a long break between first starts is a hint, not a new attempt.
export function assignmentRounds(t: Pick<Task, 'draft' | 'assignments'>) {
    const first = new Set(t.draft?.assignments.map(a => a.key));
    const groups = new Map<number, Assignment[]>();
    let inferred = 1,
        lastStart: number | undefined;
    for (const a of t.assignments) {
        const start = a.attempts[0]?.startedAt;
        if (!a.round && !first.has(a.key)) {
            if (first.size && inferred === 1) inferred++;
            else if (start != null && lastStart != null && start - lastStart >= 30 * 60_000) inferred++;
        }
        const round = a.round ?? (first.has(a.key) ? 1 : inferred);
        if (!a.round && start != null) lastStart = start;
        if (!groups.has(round)) groups.set(round, []);
        groups.get(round)!.push(a);
    }
    return [...groups].sort(([a], [b]) => b - a).map(([round, assignments]) => ({ round, assignments }));
}
export function batchAccess(
    xs: Input[],
    islands: Island[],
    started: ReadonlyMap<string, Assignment>,
    skip: ReadonlySet<string>,
    permission: 'ask' | 'full',
) {
    let changed = 0,
        acp = 0;
    const assignments = xs.map(a => {
        if (skip.has(a.key) || started.has(a.key) || a.permission === 'read' || a.permission === permission)
            return a;
        const island = islands.find(i => i.id === a.island);
        if (!island) return a;
        const { permissions } = planChoices(island);
        if (!permissions.includes(a.permission) || !permissions.includes(permission)) return a;
        changed++;
        if (island.provider === 'acp') acp++;
        return { ...a, permission };
    });
    return { assignments, changed, acp };
}
// Immutable history does not need current model declarations or a new folder grant.
export function validationRows(xs: Input[], started: ReadonlyMap<string, Assignment>) {
    return xs.map(x =>
        started.has(x.key)
            ? { ...x, effort: '', fast: undefined, writeScope: [], deliverables: [], finalProduct: undefined }
            : x,
    );
}
export const validPlanModel = (id: unknown): id is string =>
    typeof id === 'string' && id.length <= 150 && !id.includes('\0');
export function catalogIssue(m: Msg) {
    const cause = m.args?.second;
    return (
        m.code === 'message.concat' &&
        typeof cause === 'object' &&
        (cause.code === 'relay.selectedModelDoesNotSupportThisEffort' ||
            cause.code === 'fast.unavailable' ||
            cause.code === 'roundTool.catalog')
    );
}
type CheckPath = (target: TaskPath, file: boolean) => void;
// Keep the zero-based input position even for blank and duplicate keys. Whole-plan
// errors and messages from older saves may not have a row.
export type PlanIssue = Msg & { row?: number };
export const assignmentLimit = 128;
export function validate(
    xs: Input[],
    islands: PlanIsland[],
    extra: readonly string[] = [],
    checkPath?: CheckPath,
    models?: Record<string, ModelList>,
    history?: Pick<Task, 'assignments' | 'draft'>,
): PlanIssue[] {
    const errors: PlanIssue[] = [];
    if (!Array.isArray(xs) || xs.length > assignmentLimit)
        return [msg('plan.invalidListOrMoreThan128Assignments')];
    // Round numbers are derived from trusted assignments, never from an input
    // row. An older, already dispatched product must not veto the next round.
    const approved = history ? assignmentRounds(history) : [];
    const batch = new Map(approved.flatMap(b => b.assignments.map(a => [a.key, b.round] as const)));
    const designated = new Set(
        approved
            .filter(b =>
                b.assignments.some(a => a.finalProduct && (a.attempts.length || a.doneBy || a.recovery)),
            )
            .map(b => b.round),
    );
    const graph = new Map<string, { row: number; deps: string[] }>();
    const add = (row: number, issue: Msg) => errors.push(Object.assign(issue, { row }));
    const validText = (s: string, max: number) =>
        typeof s === 'string' && !!s.trim() && !s.includes('\0') && s.length <= max;
    for (const [ix, a] of xs.entries()) {
        const k = a?.key || counted('plan.row', ix + 1);
        const err = (s: Msg) => add(ix, concat(k, msg('punct.colon'), s));
        if (!a || typeof a !== 'object') {
            err(msg('plan.invalidFormat'));
            continue;
        }
        if (!validText(a.key, 150) || !validText(a.title, 512) || !validText(a.brief, 32000))
            err(msg('plan.keyTitleAndBriefMustBeNonempty'));
        if (graph.has(a.key)) err(msg('plan.duplicateKey'));
        const target = islands.find(i => (typeof i === 'string' ? i : i.id) === a.island);
        if (!target) err(msg('plan.specifiedIslandNotFound'));
        const choices = planChoices(target, target ? models?.[a.island] : undefined, a.model);
        const evidence =
            typeof target === 'object' && (a.fast || a.effort)
                ? modelCapabilities(target, models?.[a.island], a.model).capabilities
                : undefined;
        const unverified = (state?: string) => state === 'failed' || state === 'stale' || state === 'unknown';
        if (a.fast !== undefined && typeof a.fast !== 'boolean') err(msg('plan.invalidFormat'));
        else if (
            a.fast &&
            typeof target === 'object' &&
            (target.provider !== 'codex' || (models && choices.fastSupported !== true))
        )
            err(
                msg(
                    target.provider === 'codex' && unverified(evidence?.model?.state)
                        ? 'roundTool.catalog'
                        : 'fast.unavailable',
                ),
            );
        const badOptions =
            (a.effort !== '' && !effortName(a.effort)) || !choices.permissions.includes(a.permission);
        if (badOptions && typeof target === 'object' && target.provider === 'acp')
            add(ix, concat(k, msg('engine.acpAssignmentsRequireDefaultPermissionsAndEffort')));
        else if (badOptions || !['auto', 'review'].includes(a.gate))
            err(msg('plan.invalidEffortPermissionsOrReviewMethod'));
        // A missing island or invalid model has its own diagnostic; it cannot establish a route for effort validation.
        else if (
            target &&
            (a.model === undefined || validPlanModel(a.model)) &&
            a.effort &&
            !choices.efforts.includes(a.effort)
        )
            err(
                msg(
                    unverified(evidence?.effort?.state)
                        ? 'roundTool.catalog'
                        : 'relay.selectedModelDoesNotSupportThisEffort',
                ),
            );
        if (a.budget !== undefined && !validCap(a.budget)) err(msg('plan.invalidAssignmentLimit'));
        if (a.requires !== undefined && !validRequirements(a.requires)) err(msg('plan.invalidListFormat'));
        if (a.finalProduct !== undefined) {
            const group = batch.get(a.key) ?? 0;
            if (designated.has(group)) err(msg('delivery.single'));
            designated.add(group);
        }
        if (
            a.finalProduct !== undefined &&
            (typeof a.finalProduct !== 'string' ||
                !a.finalProduct ||
                a.permission === 'read' ||
                !Array.isArray(a.writeScope) ||
                (a.writeScope.length > 0 &&
                    !a.writeScope.some(p => typeof p === 'string' && covers(p, a.finalProduct!))) ||
                !Array.isArray(a.deliverables) ||
                a.deliverables.filter(p => p === a.finalProduct).length !== 1)
        )
            err(msg('delivery.invalid'));
        if (a.isolate !== undefined && typeof a.isolate !== 'boolean') err(msg('worktree.invalid'));
        if (a.model !== undefined && !validPlanModel(a.model)) err(msg('plan.invalidModel'));
        for (const f of ['writeScope', 'deliverables', 'dependsOn'] as const) {
            if (
                !Array.isArray(a[f]) ||
                a[f].length > 256 ||
                !a[f].every(s => typeof s === 'string' && s.length <= 4096)
            ) {
                err(msg('plan.invalidListFormat'));
                continue;
            }
            if (f !== 'dependsOn')
                for (const p of a[f])
                    try {
                        const file = f === 'deliverables';
                        const target = taskPath(p, file, extra);
                        checkPath?.(target, file);
                    } catch (e) {
                        err(concat(p, msg('punct.colon'), errorValue(e)));
                    }
        }
        graph.set(a.key, { row: ix, deps: Array.isArray(a.dependsOn) ? a.dependsOn : [] });
    }
    const seen = new Set<string>(),
        stack = new Set<string>();
    function visit(k: string) {
        const { row, deps } = graph.get(k)!;
        if (stack.has(k)) {
            add(row, concat(msg('plan.dependencyCycle'), k));
            return;
        }
        if (seen.has(k)) return;
        seen.add(k);
        stack.add(k);
        for (const d of deps)
            if (!graph.has(d)) add(row, msg('plan.missingDependency', { assignment: k, key: d }));
            else visit(d);
        stack.delete(k);
    }
    for (const k of graph.keys()) visit(k);
    return errors;
}
export function planFence(raw: string) {
    // Older planner records may use adjoining fences with no separating newline.
    const fenced = raw.replace(/^( {0,3}```)(?=```json\s*$)/gim, '$1\n');
    const fence = [...assignmentFences(fenced)].at(-1);
    return fence;
}
export function parsePlan(
    raw: string,
    islands: PlanIsland[],
    extra: readonly string[] = [],
    checkPath?: CheckPath,
    models?: Record<string, ModelList>,
) {
    try {
        const fence = planFence(raw);
        if (!fence) return { assignments: [], raw, problems: [msg('plan.jsonBlockNotFound')] };
        const xs: unknown = fence.value.assignments;
        if (!Array.isArray(xs) || !xs.every(x => x && typeof x === 'object')) throw Error();
        const problems = xs.length
            ? validate(xs, islands, extra, checkPath, models)
            : [msg('plan.draftHasNoAssignments')];
        // Preserve the full raw proposal and its error, never expose an approvable prefix.
        if (xs.length > assignmentLimit) return { assignments: [], raw, problems };
        // Keep valid fields editable even when the model returns malformed values.
        const assignments = xs.map(
            x =>
                Object.fromEntries(
                    Object.entries(fresh(''))
                        .map(([k, v]) => [
                            k,
                            Array.isArray(v)
                                ? Array.isArray(x[k])
                                    ? x[k].filter((s: unknown) => typeof s === 'string')
                                    : []
                                : typeof x[k] === 'string'
                                  ? x[k]
                                  : '',
                        ])
                        .concat(typeof x.model === 'string' ? [['model', x.model]] : []),
                ) as unknown as Input,
        );
        for (const [i, a] of assignments.entries()) {
            if (typeof xs[i].finalProduct === 'string') a.finalProduct = xs[i].finalProduct;
            if (typeof xs[i].fast === 'boolean') a.fast = xs[i].fast;
            if (validCap(xs[i].budget)) a.budget = xs[i].budget;
            if (xs[i].requires !== undefined) {
                if (!validRequirements(xs[i].requires)) throw Error();
                a.requires = xs[i].requires;
            }
            if (xs[i].isolate === true) a.isolate = true;
        }
        return { assignments, raw, problems };
    } catch {
        return { assignments: [], raw, problems: [msg('plan.invalidJsonOrAssignmentList')] };
    }
}
export function planAction(plan: PlanBlock, task?: Task) {
    if (!task) return 'create';
    const { source } = plan;
    if (
        sameSource(task.draftSource, source) ||
        sameSource(task.draftOffer?.source, source) ||
        sameSource(task.roundPreview?.source, source) ||
        task.roundSources?.some(s => sameSource(s, source)) ||
        // Older drafts kept the entire planner reply, including prose.
        (!task.draftSource &&
            task.draftTurn === source.turn &&
            [...assignmentFences(task.draft?.raw ?? '')].at(-1)?.raw === plan.raw)
    )
        return 'open';
    if (task.phase === 'draft') return 'adopt';
    return task.assignments.length && task.assignments.every(a => terminal(status(task, a)))
        ? 'continue'
        : 'next';
}

// Only a complete, identical, already finished assignment can satisfy a repeated
// request. A changed prerequisite makes its dependents new work too.
export function roundDelta(xs: Input[], previous: Assignment[]) {
    const signature = (a: Input) => JSON.stringify({ ...planInput(a), isolate: a.isolate ?? false });
    const existing = new Map(previous.map(a => [a.key, a]));
    const own = new Set(xs.map(a => a.key));
    const reused = new Set<string>();
    if (own.size === xs.length) {
        for (const a of xs) {
            const old = existing.get(a.key);
            if (old && done(old) && signature(old) === signature(a)) reused.add(a.key);
        }
        let changed;
        do {
            changed = false;
            for (const a of xs)
                if (reused.has(a.key) && a.dependsOn.some(k => own.has(k) && !reused.has(k))) {
                    reused.delete(a.key);
                    changed = true;
                }
        } while (changed);
    }
    const original = xs.filter(a => !reused.has(a.key));
    return { original, reused: [...reused], assignments: renameRound(original, existing.keys()) };
}

// Card and main use the same live choices. Unlike the manual editor, model-supplied
// overrides must be known locally. An opaque ACP model ID must match in full.
export function reviewBlock(
    plan: PlanBlock,
    islands: Island[],
    models: Record<string, ModelList>,
    extra: readonly string[],
    task?: Task,
    checkPath?: CheckPath,
) {
    const previous = task?.phase === 'active' ? task.assignments : [];
    const keys = new Set(plan.assignments.map(a => a.key));
    const { assignments, original, reused } = roundDelta(plan.assignments, previous);
    const renamed = new Set(assignments.map(a => a.key));
    const issues: PlanIssue[] = [];
    for (const a of original) {
        const island = islands.find(i => i.id === a.island);
        if (
            island &&
            a.model &&
            a.model !== island.model &&
            !models[island.id]?.some(m => m.model === a.model)
        )
            issues.push(concat(a.key, msg('punct.colon'), msg('plan.invalidModel')));
        // A dangling name must not accidentally become valid because of a rename.
        for (const key of a.dependsOn)
            if (!keys.has(key) && renamed.has(key))
                issues.push(msg('plan.missingDependency', { assignment: a.key, key }));
    }
    const rows = [...previous, ...assignments];
    issues.push(
        ...validate(
            task ? validationRows(rows, startedAssignments(task)) : rows,
            islands,
            extra,
            checkPath,
            models,
            task,
        ),
    );
    return { assignments, issues, rows, original, reused };
}

// Normalization here is only for comparison, not authorization.
export function comparisonPath(p: string) {
    const value = parsePath(p, false, null).path.replace(/\/$/, '');
    return value.startsWith('/') ? value : value.toLowerCase();
}
export function covers(a: string, b: string) {
    try {
        const x = comparisonPath(a),
            y = comparisonPath(b);
        return x === y || y.startsWith(x + '/');
    } catch {
        return false;
    }
}
export function overlaps(a: Input, b: Input) {
    return a.writeScope.flatMap(x =>
        b.writeScope.filter(y => covers(x, y) || covers(y, x)).map(y => (covers(x, y) ? x : y)),
    );
}
export function extraWarnings(a: Input) {
    const path = [...a.writeScope, ...a.deliverables].find(p => absolute.test(slashes(p)));
    return path ? [msg('warning.extraOriginal', { path })] : [];
}
// A paused attempt may resume automatically. Failed, stopped, missing and
// review-only attempts cannot write again without a new action.
type Writer = Input & Partial<Pick<Assignment, 'attempts' | 'doneBy'>>;
function mayWrite(a: Writer) {
    const r = a.attempts?.at(-1);
    return a.permission !== 'read' && !a.doneBy && (!r || r.status === 'running' || r.status === 'paused');
}
function sharedCode(a: Writer) {
    return !a.isolate && a.writeScope.some(p => covers('src', p) || covers('test', p));
}
export function warnings(xs: Writer[], a: Writer, task?: Task, tasks: Task[] = []) {
    const notices = extraWarnings(a);
    if (!mayWrite(a) || !a.writeScope.length) return notices;
    const byKey = new Map(xs.map(x => [x.key, x]));
    const before = (x: Input, k: string, seen = new Set<Input>()): boolean => {
        if (seen.has(x)) return false;
        seen.add(x);
        return x.dependsOn.some(d => d === k || (byKey.has(d) && before(byKey.get(d)!, k, seen)));
    };
    const compare = (b: Input, other: string | Msg) => {
        for (const path of new Set(overlaps(a, b))) notices.push(msg('warning.overlap', { other, path }));
    };
    // Draft advice only: once dispatched, the workspace has already been chosen.
    let suggestIsolation = !a.attempts?.length && sharedCode(a);
    for (const b of xs) {
        if (b === a || !mayWrite(b) || !b.writeScope.length) continue;
        // Lowering the limit does not interrupt work already running in parallel.
        const running = a.attempts?.at(-1)?.status === 'running' && b.attempts?.at(-1)?.status === 'running';
        if (!running && (task?.maxParallel === 1 || before(a, b.key) || before(b, a.key))) continue;
        compare(b, b.key);
        if (suggestIsolation && sharedCode(b)) {
            notices.push(msg('worktree.parallelWarning', { other: b.key }));
            suggestIsolation = false;
        }
    }
    if (task)
        for (const q of tasks) {
            if (q.id === task.id || q.project !== task.project) continue;
            for (const b of q.assignments)
                if (current(b)?.status === 'running' && mayWrite(b))
                    compare(b, concat(q.title, msg('engine.separator226'), b.key));
        }
    return notices;
}
// Pre-message saves only have strings. Recognize the old overlap template without
// interpreting assignment names (which can contain slashes) as identifiers.
const legacyOverlap = languages.map(lang => translate(lang, 'warning.overlap').split(/\{other\}|\{path\}/));
export function cardWarnings(lang: Lang, t: Task, a: Assignment, tasks: Task[]) {
    const saved =
        a.warningsMsg?.filter(m => m.code !== 'warning.overlap').map(m => say(lang, m)) ??
        (a.warnings ?? []).filter(
            s =>
                !legacyOverlap.some(
                    ([start, mid, end]) => s.startsWith(start) && s.includes(mid) && s.endsWith(end),
                ),
        );
    // Re-evaluate rather than replaying launch-time conflicts. This also handles
    // changed scopes, renamed tasks, new attempts and deleted peers.
    if (mayWrite(a) && (current(a) || saved.length < (a.warningsMsg ?? a.warnings ?? []).length))
        for (const m of warnings(t.assignments, a, t, tasks))
            if (m.code === 'warning.overlap') saved.push(say(lang, m));
    return saved;
}
export const current = (a: Assignment) => a.attempts.at(-1);
// A reply proposes a file. Only the original coordinator may confirm its exact pinned version.
export function confirmedProduct(
    t: Task,
    a: Assignment,
    r: Attempt,
    ref: NonNullable<Attempt['products']>[number],
) {
    const c = t.productConfirmation;
    return (
        ref.source === 'reply' &&
        !!c?.turn &&
        !!ref.version &&
        c.thread === t.coordinator?.thread &&
        c.assignment === a.id &&
        c.attempt === r.id &&
        c.round === a.round &&
        c.version === ref.version
    );
}

// UI and service must agree on the scope. An assignment never falls back to a longer-lived worker grant.
export function commandTarget(state: { threads: Thread[]; tasks: Task[] }, t: Thread) {
    if (t.archivedAt || t.workerAccess === 'read' || (t.delegatedFrom && t.options.permission === 'read'))
        return;
    const { a } = ownerOf(state, t);
    if (a) {
        const attempt = current(a);
        if (attempt?.status === 'running' && a.permission !== 'read')
            return { kind: 'assignment' as const, a, attempt, on: a.allowCommands === attempt.id };
        return;
    }
    if (t.delegatedFrom) return { kind: 'worker' as const, on: t.allowCommands === true };
}
export function currentDecision(a: Assignment) {
    const r = current(a),
        d = r?.decisions?.at(-1);
    if (
        !r ||
        !d ||
        a.doneBy !== 'user' ||
        d.by !== 'user' ||
        d.attempt !== r.id ||
        d.turn !== r.turns.at(-1) ||
        !d.version ||
        d.version !== r.reviewVersion
    )
        return;
    if (
        d.action === 'pass' &&
        (a.gate === 'review' || revisionLimit(a)) &&
        canRelease(a) &&
        r.status === 'completed' &&
        verifyOk(r.verify)
    )
        return d;
    if (d.action === 'override' && ['failed', 'stopped', 'missing'].includes(r.status)) return d;
}
export function latestCheck(a: Assignment) {
    const r = current(a),
        check = r?.checks?.at(-1);
    if (check && check.version === r?.reviewVersion) return check;
}
export const revisionCount = (a: Assignment) =>
    a.attempts.filter(
        r =>
            r.automaticRevision &&
            !['stopped', 'paused'].includes(r.previousStatus ?? r.status) &&
            r.failure?.reason !== 'auth',
    ).length;
export const revisionLimit = (a: Assignment) =>
    !!a.collaboration &&
    latestCheck(a)?.state === 'revise' &&
    revisionCount(a) >= a.collaboration.maxRevisions;
export const canRelease = (a: Assignment) =>
    !needsCheck(a) || latestCheck(a)?.state === 'pass' || revisionLimit(a);
export const needsCheck = (a: Assignment) => !!a.collaboration && a.collaboration.checkMode !== 'none';
export function done(a: Assignment) {
    const r = current(a);
    // Keep pre-decision tasks closed without inferring which button was used.
    if (a.doneBy) return !r?.decisions?.length || !!currentDecision(a);
    return (
        (!needsCheck(a) || latestCheck(a)?.state === 'pass') &&
        a.gate === 'auto' &&
        r?.status === 'completed' &&
        verifyOk(r.verify)
    );
}
export function completionKind(a: Assignment) {
    if (!done(a)) return;
    return currentDecision(a)?.action ?? (a.doneBy === 'user' ? 'legacy' : 'auto');
}
// Completed, with the project verification still queued or running.
export const verifying = (a: Assignment) => {
    const r = current(a);
    return r?.status === 'completed' && !!r.verify && !finalVerify(r.verify.status);
};
// A dependency in its own worktree counts once its change is merged (or the worktree removed): until then the files are not here.
export const blockers = (t: Task, a: Assignment) =>
    a.dependsOn.filter(
        k =>
            !t.assignments.some(x => {
                if (x.key !== k || x.worktree?.state === 'active') return false;
                // Only the linked inspector may see an implementation before human release.
                if (a.reviewsKey === k)
                    return current(x)?.status === 'completed' && !verifying(x) && !x.doneBy;
                if (x.reviewsKey && !t.assignments.some(impl => impl.key === x.reviewsKey && done(impl)))
                    return false;
                return done(x);
            }),
    );
export function status(t: Task, a: Assignment) {
    if (t.phase === 'draft') return 'draft';
    if (done(a)) return 'done';
    if (verifying(a)) return 'verifying';
    if (a.recovery) return a.recovery.stale ? 'stale' : blockers(t, a).length ? 'blocked' : 'queued';
    const r = current(a);
    if (r?.status === 'failed' && r.failure?.reason === 'auth') return 'auth';
    // Keep the human review inbox closed until a verdict (or the revision cap) requires a decision.
    if (r?.status === 'completed' && needsCheck(a) && !canRelease(a)) return 'verifying';
    const s = r?.status;
    if (s)
        return {
            paused: 'paused',
            running: 'running',
            completed: 'review',
            missing: 'missing',
            failed: 'failed',
            stopped: 'stopped',
            superseded: 'stopped',
        }[s];
    const wait = blockers(t, a);
    return wait.length
        ? 'blocked'
        : t.assignments.filter(x => current(x)?.status === 'running').length >= t.maxParallel
          ? 'queued'
          : 'ready';
}
export const terminal = (s: string) => ['done', 'failed', 'stopped', 'missing'].includes(s);
export const signature = (t: Task) =>
    JSON.stringify([
        ...t.assignments.map(a => {
            const d = currentDecision(a);
            return [a.id, current(a)?.id, status(t, a), ...(d ? [d.action, d.version, d.at] : [])];
        }),
        ...(t.issues ?? []).map(i => [i.id, i.state, i.history.length]),
    ]);
export function stageFinished(t: Task) {
    const latest = assignmentRounds(t)[0];
    return !blockedByIssue(t) && !!latest && t.stageEnds?.[latest.round]?.signature === signature(t);
}
export function canFinishStage(t: Task) {
    return (
        t.phase === 'active' &&
        !t.halted &&
        !t.roundPreview &&
        !t.roundDraft &&
        !t.draftOffer &&
        !t.stagedWork?.length &&
        t.assignments.length > 0 &&
        t.assignments.every(a => terminal(status(t, a)) && !a.recovery) &&
        !blockedByIssue(t) &&
        !stageFinished(t)
    );
}
// The coordinator summarizes on its own only when every assignment is done. An assignment you stopped,
// or one that failed, waits for your choice: continue it, or ask for a summary of what is there.
export const allDone = (t: Task) =>
    !blockedByIssue(t) && t.assignments.length > 0 && t.assignments.every(a => status(t, a) === 'done');
// The stored summary value starts with the statuses it covered (the engine appends deliverable times).
export const reported = (t: Task) =>
    !blockedByIssue(t) &&
    !!t.reportedSignature &&
    (t.reportedSignature === signature(t) || t.reportedSignature.startsWith(signature(t) + '\n'));

const statusKeys: Record<string, string> = {
    auth: 'recovery.auth',
    stale: 'recovery.stale',
    verifying: 'verify.verifying',
    draft: 'plan.draft',
    done: 'chat.done',
    paused: 'task.pausedForQuota',
    running: 'engine.running',
    review: 'inbox.awaitingReview',
    missing: 'inbox.missingDeliverables',
    failed: 'inbox.failed',
    stopped: 'inbox.stopped',
    blocked: 'plan.waitingFor',
    queued: 'plan.queued',
    ready: 'engine.readyToDispatch',
};
export function statusLabel(lang: Lang, t: Task, a: Assignment) {
    const code = status(t, a);
    if (code === 'verifying' && !verifying(a)) {
        const state = latestCheck(a)?.state;
        return translate(
            lang,
            state === 'running'
                ? 'collab.checking'
                : state === 'limit'
                  ? 'task.pausedForQuota'
                  : state === 'auth'
                    ? 'recovery.auth'
                    : state === 'invalid' || state === 'interrupted'
                      ? 'co.incomplete'
                      : 'co.pending',
        );
    }
    return (
        translate(lang, statusKeys[code]) +
        (code === 'blocked' ? blockers(t, a).join(translate(lang, 'punct.list')) : '')
    );
}
