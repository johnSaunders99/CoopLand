import { blockedByIssue } from './task-issues';
import { effectiveEffort } from './agents';
import type { Diff } from './checkpoints';
import { extraNote, extraSignature } from './extra';
import { aggregate, history } from './history';
import { assignmentUsage, combine, ledger, overview, tokenSum, type Values } from './ledger';
import type { ProjectFiles } from './project-view';
import { remainingPct, type Quota } from './quota';
import {
    allDone,
    blockers,
    completionKind,
    current,
    currentDecision,
    done,
    latestCheck,
    needsCheck,
    ownerOf,
    reported,
    revisionCount,
    revisionLimit,
    stageFinished,
    status,
    verifying,
    workspaceKey,
    type Assignment,
    type Attempt,
    type Task,
    type Worktree,
} from './tasks';
import {
    estimate,
    keys,
    removalPending,
    type Counts,
    type Event,
    type ExternalOrigin,
    type Island,
    type Options,
    type Provider,
    type Snapshot,
    type Thread,
} from './types';
import { finalVerify, type Verification } from './verify';

// ---------------------------------------------------------------------------
// 1. GOAL: status, completion criteria, attempts and budget limits
// ---------------------------------------------------------------------------

export type GoalRole = 'assignment' | 'coordinator' | 'delegated' | 'council' | 'chat';

export type CriterionKind =
    | 'approval_gate'
    | 'model_check'
    | 'custom_criterion'
    | 'deliverables'
    | 'verification'
    | 'dependencies'
    | 'worktree_merge'
    | 'task_phase'
    | 'task_assignments'
    | 'task_reviews'
    | 'task_summary';

export type CriterionStatus = 'met' | 'pending' | 'failed' | 'unknown' | 'not_applicable';

export interface GoalCriterion {
    kind: CriterionKind;
    status: CriterionStatus;
    /** Safe concise label (never raw full prompts or absolute user paths). */
    label?: string;
    count?: number;
    total?: number;
    detailCode?: string;
}

export interface AttemptSummary {
    currentAttempt: number | null;
    totalAttempts: number;
    attemptKind?: Attempt['kind'];
    attemptStatus?: Attempt['status'];
    revisionsUsed: number | null;
    revisionsCap: number | null;
    revisionLimitReached: boolean;
    autoResumes24h: number;
    autoResumeCap: number;
    autoResumeHold?: NonNullable<Thread['resumeHold']>['reason'];
    parallelRunning: number | null;
    parallelCap: number | null;
    turns: number;
}

export interface BudgetLimitInsight {
    scope: 'turn' | 'assignment' | 'task';
    /** Official CLI-reported token sum; null when unreported (never fabricated 0). */
    used: number | null;
    /** Configured token cap; null when unlimited. */
    cap: number | null;
    pct: number | null;
    exceeded: boolean;
    action: 'warn' | 'stop';
    /** ACP only reports final usage after a turn ends, so turn limits cannot abort mid-turn. */
    finalOnly: boolean;
    unreportedTurns: number;
}

export interface GoalInsights {
    role: GoalRole;
    hasGoal: boolean;
    taskId?: string;
    taskTitle?: string;
    assignmentKey?: string;
    assignmentTitle?: string;
    statusCode: string;
    halted: boolean;
    stageEnded: boolean;
    completionKind?: ReturnType<typeof completionKind>;
    criteria: GoalCriterion[];
    attempts: AttemptSummary;
    budgets: BudgetLimitInsight[];
}

// ---------------------------------------------------------------------------
// 2. CONTEXT: occupancy and redacted CoopLand-attached categories + estimates
// ---------------------------------------------------------------------------

export type RuleSourceCategory = 'project_rule' | 'parent_rule' | 'user_config_rule' | 'other_rule';

export interface RuleCategoryGroup {
    category: RuleSourceCategory;
    count: number;
    /** Sanitized project-relative paths or basenames only. Never private home paths or raw file contents. */
    names: string[];
}

export type ContextAttachmentCategory =
    | 'rule_files'
    | 'extra_folders'
    | 'write_scope'
    | 'deliverables'
    | 'task_prompt'
    | 'relay_handoff'
    | 'worker_reports'
    | 'draft_attachments'
    | 'mcp_bridge';

export type ContextAttachmentStatus = 'attached' | 'pending' | 'excluded' | 'unreported' | 'none';
export type EstimateBasis = 'coopland_estimate' | 'provider_owned' | 'not_applicable';

export type AttachmentDelivery =
    | 'cli_flag'
    | 'writable_root_and_notice'
    | 'prompt_notice'
    | 'provider_reported'
    | 'inline_wrapper'
    | 'external_excluded'
    | 'council_excluded'
    | 'acp_unreported';

export interface ContextAttachmentItem {
    category: ContextAttachmentCategory;
    status: ContextAttachmentStatus;
    count: number;
    ruleGroups?: RuleCategoryGroup[];
    delivery?: AttachmentDelivery;
    /** Local character estimate only; null when provider-owned, excluded, or binary/image. Never billing. */
    estimatedTokens: number | null;
    basis: EstimateBasis;
}

export interface DraftAttachmentSummary {
    textFiles: number;
    pathOnlyFiles: number;
    codeQuotes: number;
    images: number;
    /** Character-based estimate of text files and code quotes only; null if none or images-only. */
    estimatedTokens: number | null;
}

export interface ContextInsights {
    occupancy: {
        used: number | null;
        size: number | null;
        percent: number | null;
        model?: string;
        compactions: number;
        lastCompactionSeq: number;
    };
    attachments: ContextAttachmentItem[];
    /** Sum of locally estimated active/pending CoopLand-attached categories; null if none estimated. */
    knownEstimateTokens: number | null;
    /** True when any attached/pending category has unknown/provider-owned size (e.g. rule files, MCP, images). */
    hasUnknownSizes: boolean;
    /** Estimates are local character approximations only, never exact tokenizer counts or billing. */
    estimateOnly: true;
    /** Raw file contents, prompt bodies, secrets, and personal home directories are never included. */
    redacted: true;
}

// ---------------------------------------------------------------------------
// 3. USAGE: official totals, external split, unknown markers, non-billing estimates
// ---------------------------------------------------------------------------

export type CostStatus = 'reported' | 'partial' | 'unknown' | 'not_applicable';

export interface UsageBucketSummary {
    /** Official CLI-reported (or explicitly flagged live-estimated) token sum; null when unknown/unreported. */
    tokens: number | null;
    counts: Partial<Counts>;
    estimated: boolean;
    /** Official CLI-reported USD cost; null when unknown or not reported. Never price-table guesses. */
    cliCostUsd: number | null;
    costStatus: CostStatus;
    unreportedTurns: number;
    unknownCostTurns: number;
}

export interface ExternalUsageSplit {
    attachMode: ExternalOrigin['attachMode'];
    provider: Provider;
    baselineState: ExternalOrigin['usageBaselineState'];
    /** External usage before CoopLand attached. Never added into CoopLand spend. */
    beforeAttach: {
        state: 'captured' | 'unknown' | 'not_applicable';
        tokens: number | null;
        counts?: Counts;
        costStatus: 'unknown' | 'not_applicable';
    };
    /** Official usage accumulated inside CoopLand after attachment. */
    sinceAttach: UsageBucketSummary;
    /** Latest/current turn inside CoopLand. */
    currentTurn: UsageBucketSummary;
}

export interface QuotaSummaryInsight {
    /** Read-only view of Snapshot.quota[islandId]. Never queries CLI or accounts. */
    available: boolean;
    observedAt: number | null;
    source?: Quota['source'];
    allowed: boolean | null;
    plan?: string;
    windows: {
        id: string;
        label: string;
        usedPct: number;
        remainingPct: number;
        resetsAt: number | null;
        inactive?: true;
    }[];
    error: boolean;
}

export interface LedgerGroupSplit {
    threads: number;
    turns: number;
    tokens: number | null;
    cliCostUsd: number | null;
    costStatus: CostStatus;
    unreportedTurns: number;
    unknownCostTurns: number;
    /** Character estimates from unreported turns, kept strictly separate from official tokens and billing. */
    estimatedOnlyTokens: number | null;
}

export interface ProjectUsageSplit {
    projectId?: string;
    native: LedgerGroupSplit;
    externalPostAttach: LedgerGroupSplit;
    /** Pre-attach baselines tracked separately; never added to native or post-attach totals. */
    externalPreAttach: {
        capturedThreads: number;
        unknownThreads: number;
        notApplicableThreads: number;
        capturedTokens: number | null;
    };
}

export interface UsageInsights {
    isExternal: boolean;
    currentTurn: UsageBucketSummary;
    threadTotal: UsageBucketSummary;
    /** Local character estimates from unreported turns (e.g. DSH/ACP). Never added to official totals or billing. */
    localEstimateOnlyTokens: number | null;
    billingDisclaimer: 'estimate_not_bill';
    external?: ExternalUsageSplit;
    quota: QuotaSummaryInsight;
    projectSplit: ProjectUsageSplit;
}

// ---------------------------------------------------------------------------
// 4. WORKSPACE: read-only branch and change counts (no active Git execution)
// ---------------------------------------------------------------------------

export type WorkspaceKind = 'worktree' | 'project' | 'none';
export type BranchSource = 'worktree_state' | 'passive_git_head' | 'unknown';
export type ChangeCountSource = 'checkpoint_diff' | 'worktree_merged' | 'tool_events' | 'none';

export interface PassiveGitHead {
    kind: 'branch' | 'detached' | 'none';
    branch?: string;
    detached?: string;
}

export interface ChangeBreakdown {
    source: ChangeCountSource;
    scope: 'whole_thread' | 'turn' | 'merged_worktree' | 'recorded_tools';
    turnId?: string;
    total: number | null;
    added: number | null;
    modified: number | null;
    deleted: number | null;
    renamed: number | null;
    other: number | null;
    reason?: string;
}

export interface WorkspaceInsights {
    kind: WorkspaceKind;
    projectName?: string;
    branch: string | null;
    branchSource: BranchSource;
    detachedHead?: string;
    worktreeBase?: string;
    worktreeState?: Worktree['state'];
    worktreeMergedAt?: number;
    worktreeLinkedCount: number;
    changes: ChangeBreakdown;
    checkpointTurns: number;
    checkpointsEnabled: boolean;
    checkpointQueued: boolean;
    checkpointSkipped?: string;
    restoreCount: number;
    extraFoldersCount: number;
    extraFoldersExcluded: boolean;
    concurrentThreads: number;
    diffOverlapNames: string[];
    listedFilesCount: number | null;
    listedFilesTruncated: boolean;
    /** Invariant: workspace insights never execute git. */
    gitExecuted: false;
}

export interface ThreadInsights {
    threadId: string;
    goal: GoalInsights;
    context: ContextInsights;
    usage: UsageInsights;
    workspace: WorkspaceInsights;
}

export interface ThreadInsightsInput {
    /** Current live options from composer (if open); falls back to thread.options. */
    options?: Options;
    /** Redacted summary of staged composer attachments (counts & estimates only). */
    draft?: DraftAttachmentSummary;
    /** Already-loaded read-only Diff (e.g. from FilesPanel). Never triggers a fetch. */
    diff?: Diff;
    /** Scope of the already-loaded Diff ('' for whole thread, or a turnId). */
    diffScope?: string;
    /** Files hidden from live FilesPanel view after moving to recycle bin. */
    trashedPaths?: ReadonlySet<string>;
    /** Already-loaded read-only file list (e.g. from FilesPanel). */
    files?: ProjectFiles;
    /** Optional passive .git/HEAD read from main process (never from executing git). */
    passiveGitHead?: PassiveGitHead;
    /** Clock timestamp in ms for 24h auto-resume window. */
    now?: number;
}

// ---------------------------------------------------------------------------
// Sanitization and classification helpers (zero raw sensitive text or home paths)
// ---------------------------------------------------------------------------

const CONTROL_CHARS = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
const AUTO_RESUME_WINDOW_MS = 86_400_000;
const AUTO_RESUME_CAP = 3;

const cleanInline = (raw: string, max = 140) =>
    raw.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const posix = (p: string) => p.replace(/\\/g, '/').replace(CONTROL_CHARS, '').trim();

function stripTrailingSlash(p: string) {
    return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function samePrefix(full: string, root: string) {
    const cleanRoot = stripTrailingSlash(posix(root));
    if (!cleanRoot) return false;
    const fold = (s: string) => (s.startsWith('/') ? s : s.toLowerCase());
    return (
        fold(full) === fold(cleanRoot) ||
        (fold(full).startsWith(fold(cleanRoot) + '/') && full.length > cleanRoot.length + 1)
    );
}

function safeBasename(raw: string) {
    const normalized = stripTrailingSlash(posix(raw));
    const idx = normalized.lastIndexOf('/');
    const name = idx >= 0 ? normalized.slice(idx + 1) : normalized;
    return cleanInline(name || 'rule', 64);
}

const USER_CONFIG_MARKER =
    /(?:^|\/)(?:\.claude|\.codex|claude-home|codex-home|\.config|appdata|\.agents|\.gemini)(?:\/|$)/i;

/**
 * Classifies a provider-reported instruction file path into a safe category and redacted label.
 * Inside projectRoot (or active worktree root) -> project-relative path (no drive or user home prefix).
 * Outside projectRoot -> basename ONLY, never leaking personal directory segments or usernames.
 */
export function classifyRuleSource(
    rawPath: string,
    projectRoot?: string | readonly (string | undefined)[],
    islandHome?: string,
): { category: RuleSourceCategory; name: string } {
    const norm = posix(rawPath);
    if (!norm) return { category: 'other_rule', name: 'rule' };
    const roots = (Array.isArray(projectRoot) ? projectRoot : [projectRoot]).filter(
        (r): r is string => typeof r === 'string' && r.trim().length > 0,
    );
    for (const root of roots) {
        if (samePrefix(norm, root)) {
            const cleanRoot = stripTrailingSlash(posix(root));
            const rel = norm.slice(cleanRoot.length).replace(/^\/+/, '');
            const safeRel = rel
                .split('/')
                .filter(part => part && part !== '.' && part !== '..')
                .join('/');
            return { category: 'project_rule', name: cleanInline(safeRel || safeBasename(norm), 80) };
        }
    }
    const base = safeBasename(norm);
    if ((islandHome && samePrefix(norm, islandHome)) || USER_CONFIG_MARKER.test(norm)) {
        return { category: 'user_config_rule', name: base };
    }
    for (const root of roots) {
        const normRoot = stripTrailingSlash(posix(root));
        const slash = norm.lastIndexOf('/');
        const parentDir = slash > 0 ? norm.slice(0, slash) : '';
        if (parentDir && samePrefix(normRoot, parentDir)) {
            return { category: 'parent_rule', name: base };
        }
    }
    return { category: 'other_rule', name: base };
}

function groupRuleSources(
    sources: readonly string[],
    projectRoots: readonly (string | undefined)[],
    islandHome?: string,
): RuleCategoryGroup[] {
    const order: RuleSourceCategory[] = ['project_rule', 'parent_rule', 'user_config_rule', 'other_rule'];
    const map = new Map<RuleSourceCategory, { count: number; names: Set<string> }>();
    const seen = new Set<string>();
    for (const raw of sources) {
        if (typeof raw !== 'string' || !raw.trim() || seen.has(raw)) continue;
        seen.add(raw);
        const { category, name } = classifyRuleSource(raw, projectRoots, islandHome);
        let bucket = map.get(category);
        if (!bucket) map.set(category, (bucket = { count: 0, names: new Set() }));
        bucket.count++;
        if (bucket.names.size < 12) bucket.names.add(name);
    }
    return order
        .filter(c => map.has(c))
        .map(category => ({
            category,
            count: map.get(category)!.count,
            names: [...map.get(category)!.names],
        }));
}

function isNativeExternalLink(t: Thread) {
    return !!t.externalOrigin && t.externalOrigin.attachMode !== 'handoff';
}

function activeWorktree(s: Pick<Snapshot, 'state'>, t: Thread): Worktree | undefined {
    const { a } = ownerOf(s.state, t);
    const w = a?.worktree;
    return w && w.state !== 'removed' ? w : undefined;
}

function latestInstructions(rows: readonly Event[]): string[] {
    for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].kind === 'instructions' && Array.isArray(rows[i].data.sources))
            return rows[i].data.sources.filter((x: unknown): x is string => typeof x === 'string');
    }
    return [];
}

function latestTurnInfo(rows: readonly Event[]) {
    let turnId = '';
    let turns = 0;
    let live: Event['data'] | undefined;
    let latestVerify: Verification | undefined;
    let compactions = 0;
    let restoreCount = 0;
    let checkpointSkipped: string | undefined;
    const toolWrites = new Set<string>();
    const turnPhases = new Map<string, Set<string>>();
    for (const e of rows) {
        if (e.kind === 'turn.started' && e.turnId) {
            turnId = e.turnId;
            turns++;
            live = undefined;
        } else if (e.kind === 'usage' && e.turnId && e.turnId === turnId) {
            live = e.data;
        } else if (e.kind === 'verify') {
            latestVerify = e.data as Verification;
        } else if (e.kind === 'compaction') {
            compactions++;
        } else if (e.kind === 'restore') {
            restoreCount++;
        } else if (e.kind === 'checkpoint') {
            if (e.data.skipped) checkpointSkipped = String(e.data.skipped);
            else if (e.data.commit) checkpointSkipped = undefined;
            if (e.turnId && e.data.commit && typeof e.data.phase === 'string') {
                let set = turnPhases.get(e.turnId);
                if (!set) turnPhases.set(e.turnId, (set = new Set()));
                set.add(e.data.phase);
            }
        } else if (
            (e.kind === 'tool.started' || e.kind === 'tool.updated' || e.kind === 'tool.done') &&
            e.data.type === 'fileChange'
        ) {
            const list = Array.isArray(e.data.relativePaths)
                ? e.data.relativePaths
                : Array.isArray(e.data.fullPaths)
                  ? e.data.fullPaths
                  : [];
            for (const p of list) if (typeof p === 'string' && p.trim()) toolWrites.add(p);
            if (!list.length && typeof e.data.target === 'string' && e.data.target.trim())
                toolWrites.add(e.data.target);
        }
    }
    let checkpointTurns = 0;
    for (const set of turnPhases.values()) if (set.has('before') && set.has('after')) checkpointTurns++;
    return {
        turnId,
        turns,
        live,
        latestVerify,
        compactions,
        restoreCount,
        checkpointSkipped,
        toolWrites,
        checkpointTurns,
    };
}

function reportsUsd(provider: Provider | undefined, external?: ExternalOrigin) {
    if (external) return external.provider === 'claude' && external.attachMode !== 'handoff';
    return provider === 'claude';
}

function costStatusOf(
    expectsUsd: boolean,
    turnCount: number,
    reportedCount: number,
    cliCostUsd: number | null,
): CostStatus {
    if (!expectsUsd) return cliCostUsd != null ? 'reported' : 'not_applicable';
    if (turnCount === 0) return cliCostUsd != null ? 'reported' : 'unknown';
    if (reportedCount >= turnCount && cliCostUsd != null) return 'reported';
    if (reportedCount > 0 && cliCostUsd != null) return 'partial';
    return 'unknown';
}

function makeBudget(
    scope: BudgetLimitInsight['scope'],
    used: number | undefined,
    cap: number | null | undefined,
    action: 'warn' | 'stop',
    finalOnly: boolean,
    unreportedTurns: number,
): BudgetLimitInsight {
    const cleanUsed = used != null && Number.isFinite(used) ? used : null;
    const cleanCap = cap != null && Number.isFinite(cap) && cap > 0 ? cap : null;
    const pct =
        cleanUsed != null && cleanCap != null
            ? Math.min(999, Math.round((cleanUsed / cleanCap) * 100))
            : null;
    return {
        scope,
        used: cleanUsed,
        cap: cleanCap,
        pct,
        exceeded: cleanUsed != null && cleanCap != null && cleanUsed > cleanCap,
        action,
        finalOnly,
        unreportedTurns,
    };
}

function buildGoalInsights(
    s: Snapshot,
    t: Thread,
    island: Island | undefined,
    opts: Options,
    rows: readonly Event[],
    l: ReturnType<typeof ledger>,
    info: ReturnType<typeof latestTurnInfo>,
    now: number,
): GoalInsights {
    const project = s.state.projects.find(p => p.id === t.project);
    const ownTask = t.task ? s.state.tasks.find(q => q.id === t.task) : undefined;
    const directAssignment = ownTask?.assignments.find(a => a.id === t.assignment);
    const owned = ownerOf(s.state, t);
    const isCoordinator = t.role === 'coordinator' && ownTask?.coordinator?.thread === t.id;
    const isDirectAssignment = !!ownTask && !!directAssignment;
    const isDelegated = !!t.delegatedFrom && !isDirectAssignment && !isCoordinator;
    const council = t.council ? s.councils?.find(c => c.id === t.council!.id) : undefined;

    const role: GoalRole = isDirectAssignment
        ? 'assignment'
        : isCoordinator
          ? 'coordinator'
          : t.council
            ? 'council'
            : isDelegated
              ? 'delegated'
              : 'chat';

    const budgetAction: 'warn' | 'stop' = s.settings.budgetAction === 'warn' ? 'warn' : 'stop';
    const finalOnly = island?.provider === 'acp';
    const modelList = island ? (s.models[island.id] ?? []) : [];
    const effort = island ? effectiveEffort(island, modelList, opts.model, opts.effort) : opts.effort;
    const turnCap = opts.budget !== undefined ? opts.budget : (island?.turnBudget?.[effort] ?? null);
    const turnOfficial = info.turnId ? tokenSum(l.turns.get(info.turnId) ?? {}) : undefined;
    const turnMissing = info.turnId && turnOfficial == null && info.turns > 0 ? 1 : 0;

    const autoResumes24h = rows.filter(
        e => e.kind === 'message.done' && e.data.auto === 'resume' && e.at > now - AUTO_RESUME_WINDOW_MS,
    ).length;

    const criteria: GoalCriterion[] = [];
    const budgets: BudgetLimitInsight[] = [
        makeBudget('turn', turnOfficial, turnCap, budgetAction, finalOnly, turnMissing),
    ];

    if (isDirectAssignment && ownTask && directAssignment) {
        const a = directAssignment;
        const st = status(ownTask, a);
        const cur = current(a);
        const issueOpen = blockedByIssue(ownTask, a.id);
        const decision = currentDecision(a);
        const check = latestCheck(a);
        const waitDeps = blockers(ownTask, a);
        const revUsed = a.collaboration ? revisionCount(a) : null;
        const revCap = a.collaboration ? a.collaboration.maxRevisions : null;

        // 1. Approval gate criterion
        if (a.gate === 'review' || revisionLimit(a)) {
            criteria.push({
                kind: 'approval_gate',
                status: issueOpen
                    ? 'pending'
                    : decision?.action === 'pass'
                      ? 'met'
                      : st === 'done'
                        ? 'met'
                        : 'pending',
                detailCode: issueOpen ? 'review' : (decision?.action ?? 'review'),
            });
        } else {
            criteria.push({
                kind: 'approval_gate',
                status: !issueOpen && done(a) ? 'met' : 'pending',
                detailCode: 'auto',
            });
        }

        // 2. Model/independent review criterion
        if (needsCheck(a)) {
            const checkState = check?.state;
            criteria.push({
                kind: 'model_check',
                status:
                    checkState === 'pass'
                        ? 'met'
                        : checkState === 'revise' || checkState === 'invalid'
                          ? 'failed'
                          : 'pending',
                detailCode: checkState ?? a.collaboration?.checkMode ?? 'pending',
            });
        }

        // 3. Explicit user-authored collaboration criteria (clipped, sanitized)
        for (const item of a.collaboration?.criteria ?? []) {
            const text = cleanInline(item, 160);
            if (!text) continue;
            criteria.push({
                kind: 'custom_criterion',
                status:
                    done(a) || check?.state === 'pass'
                        ? 'met'
                        : check?.state === 'revise'
                          ? 'failed'
                          : 'pending',
                label: text,
            });
        }

        // 4. Deliverables criterion (count only, no raw external absolute paths)
        if (a.deliverables.length) {
            const verifiedFiles = decision?.files?.length;
            criteria.push({
                kind: 'deliverables',
                status:
                    cur?.status === 'missing'
                        ? 'failed'
                        : done(a) || cur?.status === 'completed'
                          ? 'met'
                          : 'pending',
                count: verifiedFiles ?? (cur?.status === 'missing' ? 0 : undefined),
                total: a.deliverables.length,
            });
        }

        // 5. Project verification criterion
        if (project?.verify || cur?.verify) {
            const vs = cur?.verify?.status;
            criteria.push({
                kind: 'verification',
                status:
                    vs === 'passed' ? 'met' : vs && finalVerify(vs) ? 'failed' : vs ? 'pending' : 'unknown',
                detailCode: vs ?? 'configured',
            });
        }

        // 6. Dependencies criterion
        if (a.dependsOn.length) {
            criteria.push({
                kind: 'dependencies',
                status: waitDeps.length ? 'pending' : 'met',
                count: a.dependsOn.length - waitDeps.length,
                total: a.dependsOn.length,
            });
        }

        // 7. Worktree merge criterion
        if (a.worktree && a.worktree.state !== 'removed') {
            criteria.push({
                kind: 'worktree_merge',
                status: a.worktree.state === 'merged' ? 'met' : 'pending',
                label: cleanInline(a.worktree.branch, 64),
                detailCode: a.worktree.state,
            });
        }

        const aUsage = assignmentUsage(a, s);
        const taskTotals = overview(ownTask, s).at(-1)!;
        budgets.push(
            makeBudget(
                'assignment',
                tokenSum(aUsage.total),
                a.budget,
                budgetAction,
                finalOnly,
                aUsage.missing,
            ),
            makeBudget(
                'task',
                tokenSum(taskTotals.counts),
                ownTask.budget,
                budgetAction,
                finalOnly,
                taskTotals.missing,
            ),
        );

        return {
            role,
            hasGoal: true,
            taskId: ownTask.id,
            taskTitle: cleanInline(ownTask.title, 100),
            assignmentKey: cleanInline(a.key, 32),
            assignmentTitle: cleanInline(a.title, 100),
            statusCode: ownTask.halted ? 'halted' : st,
            halted: !!ownTask.halted,
            stageEnded: stageFinished(ownTask),
            completionKind: issueOpen ? undefined : completionKind(a),
            criteria,
            attempts: {
                currentAttempt: cur?.n ?? null,
                totalAttempts: a.attempts.length,
                attemptKind: cur?.kind,
                attemptStatus: cur?.status,
                revisionsUsed: revUsed,
                revisionsCap: revCap,
                revisionLimitReached: revisionLimit(a),
                autoResumes24h,
                autoResumeCap: AUTO_RESUME_CAP,
                autoResumeHold: t.resumeHold?.reason,
                parallelRunning: ownTask.assignments.filter(x => current(x)?.status === 'running').length,
                parallelCap: ownTask.maxParallel,
                turns: info.turns,
            },
            budgets,
        };
    }

    if (isCoordinator && ownTask) {
        const total = ownTask.assignments.length;
        const doneCount = ownTask.assignments.filter(a => done(a)).length;
        const reviewCount = ownTask.assignments.filter(a => status(ownTask, a) === 'review').length;
        const failedCount = ownTask.assignments.filter(a =>
            ['failed', 'missing'].includes(status(ownTask, a)),
        ).length;
        const activeWorktrees = ownTask.assignments.filter(a => a.worktree?.state === 'active').length;
        const totalAttempts = ownTask.assignments.reduce((n, a) => n + a.attempts.length, 0);
        const runningCount = ownTask.assignments.filter(a => current(a)?.status === 'running').length;

        criteria.push({
            kind: 'task_phase',
            status: ownTask.phase === 'active' ? 'met' : 'pending',
            detailCode: ownTask.phase,
        });
        if (total > 0) {
            criteria.push({
                kind: 'task_assignments',
                status:
                    !blockedByIssue(ownTask) && doneCount === total
                        ? 'met'
                        : failedCount > 0
                          ? 'failed'
                          : 'pending',
                count: doneCount,
                total,
            });
        }
        if (reviewCount > 0) {
            criteria.push({
                kind: 'task_reviews',
                status: 'pending',
                count: reviewCount,
            });
        }
        if (activeWorktrees > 0) {
            criteria.push({
                kind: 'worktree_merge',
                status: 'pending',
                count: activeWorktrees,
            });
        }
        if (ownTask.phase === 'active' && total > 0) {
            criteria.push({
                kind: 'task_summary',
                status: reported(ownTask) || stageFinished(ownTask) ? 'met' : 'pending',
            });
        }

        const taskTotals = overview(ownTask, s).at(-1)!;
        budgets.push(
            makeBudget(
                'task',
                tokenSum(taskTotals.counts),
                ownTask.budget,
                budgetAction,
                finalOnly,
                taskTotals.missing,
            ),
        );

        const taskStatus = ownTask.halted
            ? 'halted'
            : ownTask.phase === 'draft'
              ? 'draft'
              : allDone(ownTask)
                ? 'done'
                : runningCount > 0
                  ? 'running'
                  : reviewCount > 0
                    ? 'review'
                    : failedCount > 0
                      ? 'failed'
                      : 'active';

        return {
            role,
            hasGoal: true,
            taskId: ownTask.id,
            taskTitle: cleanInline(ownTask.title, 100),
            statusCode: taskStatus,
            halted: !!ownTask.halted,
            stageEnded: stageFinished(ownTask),
            criteria,
            attempts: {
                currentAttempt: null,
                totalAttempts,
                revisionsUsed: null,
                revisionsCap: null,
                revisionLimitReached: false,
                autoResumes24h,
                autoResumeCap: AUTO_RESUME_CAP,
                autoResumeHold: t.resumeHold?.reason,
                parallelRunning: runningCount,
                parallelCap: ownTask.maxParallel,
                turns: info.turns,
            },
            budgets,
        };
    }

    // Delegated worker, council, or ordinary chat thread
    if (project?.verify || info.latestVerify) {
        const vs = info.latestVerify?.status;
        criteria.push({
            kind: 'verification',
            status: vs === 'passed' ? 'met' : vs && finalVerify(vs) ? 'failed' : vs ? 'pending' : 'unknown',
            detailCode: vs ?? 'configured',
        });
    }
    if (isDelegated && owned.task && owned.a) {
        const aUsage = assignmentUsage(owned.a, s);
        budgets.push(
            makeBudget(
                'assignment',
                tokenSum(aUsage.total),
                owned.a.budget,
                budgetAction,
                finalOnly,
                aUsage.missing,
            ),
        );
    }

    return {
        role,
        hasGoal: false,
        taskId: owned.task?.id,
        taskTitle: owned.task ? cleanInline(owned.task.title, 100) : undefined,
        assignmentKey: owned.a ? cleanInline(owned.a.key, 32) : undefined,
        assignmentTitle: owned.a ? cleanInline(owned.a.title, 100) : undefined,
        statusCode: council ? council.phase : l.busy ? 'running' : 'idle',
        halted: !!owned.task?.halted,
        stageEnded: owned.task ? stageFinished(owned.task) : false,
        criteria,
        attempts: {
            currentAttempt: null,
            totalAttempts: info.turns,
            revisionsUsed: null,
            revisionsCap: null,
            revisionLimitReached: false,
            autoResumes24h,
            autoResumeCap: AUTO_RESUME_CAP,
            autoResumeHold: t.resumeHold?.reason,
            parallelRunning: null,
            parallelCap: null,
            turns: info.turns,
        },
        budgets,
    };
}

function buildContextInsights(
    s: Snapshot,
    t: Thread,
    island: Island | undefined,
    rows: readonly Event[],
    l: ReturnType<typeof ledger>,
    info: ReturnType<typeof latestTurnInfo>,
    draft?: DraftAttachmentSummary,
): ContextInsights {
    const project = s.state.projects.find(p => p.id === t.project);
    const worktree = activeWorktree(s, t);
    const workspaceRoots = [worktree?.folder, project?.path];
    const provider = island?.provider;
    const linkedExternal = isNativeExternalLink(t);
    const acpCouncil = !!t.council && provider === 'acp';
    const ownTask = t.task ? s.state.tasks.find(q => q.id === t.task) : undefined;
    const assignment = ownTask?.assignments.find(a => a.id === t.assignment);

    const attachments: ContextAttachmentItem[] = [];

    // 1. Rule / instruction files (categories + sanitized basenames ONLY; never read or expose contents/home dirs)
    const rawRules = latestInstructions(rows);
    if (provider === 'acp') {
        attachments.push({
            category: 'rule_files',
            status: 'unreported',
            count: 0,
            delivery: 'acp_unreported',
            estimatedTokens: null,
            basis: 'provider_owned',
        });
    } else if (linkedExternal && !rawRules.length) {
        attachments.push({
            category: 'rule_files',
            status: 'unreported',
            count: 0,
            delivery: 'external_excluded',
            estimatedTokens: null,
            basis: 'provider_owned',
        });
    } else if (rawRules.length) {
        const groups = groupRuleSources(rawRules, workspaceRoots, island?.home);
        const count = groups.reduce((n, g) => n + g.count, 0);
        attachments.push({
            category: 'rule_files',
            status: 'attached',
            count,
            ruleGroups: groups,
            delivery: 'provider_reported',
            estimatedTokens: null,
            basis: 'provider_owned',
        });
    } else {
        attachments.push({
            category: 'rule_files',
            status: 'none',
            count: 0,
            delivery: 'provider_reported',
            estimatedTokens: null,
            basis: 'not_applicable',
        });
    }

    // 2. Project extra folders (count, delivery mechanism and local note estimate; never store raw paths)
    const extraDirs = project?.extra?.filter(Boolean) ?? [];
    if (extraDirs.length) {
        if (linkedExternal || acpCouncil) {
            attachments.push({
                category: 'extra_folders',
                status: 'excluded',
                count: extraDirs.length,
                delivery: acpCouncil ? 'council_excluded' : 'external_excluded',
                estimatedTokens: null,
                basis: 'not_applicable',
            });
        } else if (provider === 'claude') {
            attachments.push({
                category: 'extra_folders',
                status: 'attached',
                count: extraDirs.length,
                delivery: 'cli_flag',
                estimatedTokens: null,
                basis: 'provider_owned',
            });
        } else {
            const sig = extraSignature(extraDirs);
            const told = t.extraTold === sig;
            attachments.push({
                category: 'extra_folders',
                status: told ? 'attached' : 'pending',
                count: extraDirs.length,
                delivery: provider === 'codex' ? 'writable_root_and_notice' : 'prompt_notice',
                estimatedTokens: estimate(extraNote(extraDirs)),
                basis: 'coopland_estimate',
            });
        }
    }

    // 3. Assignment write scope and deliverables paths (counts + local character estimates; never raw absolute paths)
    if (assignment?.writeScope.length) {
        attachments.push({
            category: 'write_scope',
            status: 'attached',
            count: assignment.writeScope.length,
            delivery: 'inline_wrapper',
            estimatedTokens: estimate(assignment.writeScope.join('\n')),
            basis: 'coopland_estimate',
        });
    }
    if (assignment?.deliverables.length) {
        attachments.push({
            category: 'deliverables',
            status: 'attached',
            count: assignment.deliverables.length,
            delivery: 'inline_wrapper',
            estimatedTokens: estimate(assignment.deliverables.join('\n')),
            basis: 'coopland_estimate',
        });
    }

    // 4. CoopLand task prompt wrapper (goal + brief + collaboration criteria estimated locally; zero raw text retained)
    if (ownTask && assignment) {
        const parts = [ownTask.title, ownTask.goal, assignment.title, assignment.brief];
        if (assignment.collaboration?.criteria.length)
            parts.push(assignment.collaboration.criteria.join('\n'));
        const est = estimate(parts.filter(Boolean).join('\n'));
        attachments.push({
            category: 'task_prompt',
            status: assignment.attempts.length ? 'attached' : 'pending',
            count: 1,
            delivery: 'inline_wrapper',
            estimatedTokens: est > 0 ? est : null,
            basis: est > 0 ? 'coopland_estimate' : 'not_applicable',
        });
    } else if (ownTask && t.role === 'coordinator' && ownTask.phase === 'draft') {
        const est = estimate([ownTask.title, ownTask.goal].filter(Boolean).join('\n'));
        attachments.push({
            category: 'task_prompt',
            status: 'pending',
            count: 1,
            delivery: 'inline_wrapper',
            estimatedTokens: est > 0 ? est : null,
            basis: est > 0 ? 'coopland_estimate' : 'not_applicable',
        });
    }

    // 5. Relay or manual handoff summary (estimate from recorded auto relay text; zero raw text retained)
    if (t.relayFrom || t.externalOrigin?.attachMode === 'handoff') {
        const relayEvent = rows.find(
            e =>
                e.kind === 'message.done' &&
                e.data.role === 'user' &&
                (e.data.auto === 'relay' || t.externalOrigin?.attachMode === 'handoff') &&
                typeof e.data.text === 'string' &&
                e.data.text.trim(),
        );
        const est = relayEvent ? estimate(String(relayEvent.data.text)) : null;
        attachments.push({
            category: 'relay_handoff',
            status: relayEvent ? 'attached' : 'pending',
            count: 1,
            delivery: 'inline_wrapper',
            estimatedTokens: est,
            basis: est != null ? 'coopland_estimate' : 'not_applicable',
        });
    }

    // 6. Pending worker reports queued for next turn (count + local estimate; zero raw report text retained)
    const pendingReports = (t.workerReports ?? []).filter(r => typeof r === 'string' || !r.receipt);
    if (pendingReports.length) {
        const combined = pendingReports.map(r => (typeof r === 'string' ? r : r.text)).join('\n\n');
        attachments.push({
            category: 'worker_reports',
            status: 'pending',
            count: pendingReports.length,
            delivery: 'inline_wrapper',
            estimatedTokens: estimate(combined),
            basis: 'coopland_estimate',
        });
    }

    // 7. Currently staged composer attachments (counts + local estimate; zero raw contents retained)
    if (draft) {
        const total = draft.textFiles + draft.pathOnlyFiles + draft.codeQuotes + draft.images;
        if (total > 0) {
            attachments.push({
                category: 'draft_attachments',
                status: 'pending',
                count: total,
                delivery: 'inline_wrapper',
                estimatedTokens: draft.estimatedTokens,
                basis: draft.estimatedTokens != null ? 'coopland_estimate' : 'provider_owned',
            });
        }
    }

    // 8. CoopLand collaboration MCP bridge (matches Collaboration.endpoint and ExternalSessions.prepare)
    const collabRequested = !!(s.settings.collab?.enabled || t.relayFrom);
    if (collabRequested) {
        if (t.council || linkedExternal) {
            attachments.push({
                category: 'mcp_bridge',
                status: 'excluded',
                count: 1,
                delivery: t.council ? 'council_excluded' : 'external_excluded',
                estimatedTokens: null,
                basis: 'not_applicable',
            });
        } else {
            attachments.push({
                category: 'mcp_bridge',
                status: 'attached',
                count: 1,
                delivery: 'provider_reported',
                estimatedTokens: null,
                basis: 'provider_owned',
            });
        }
    }

    let knownSum = 0;
    let hasKnown = false;
    let hasUnknownSizes = false;
    for (const item of attachments) {
        if (item.status !== 'attached' && item.status !== 'pending') continue;
        if (item.estimatedTokens != null) {
            knownSum += item.estimatedTokens;
            hasKnown = true;
        } else if (item.basis === 'provider_owned' || item.category === 'draft_attachments') {
            hasUnknownSizes = true;
        }
    }
    if (draft && draft.images > 0) hasUnknownSizes = true;

    const used = l.context.used != null && Number.isFinite(l.context.used) ? l.context.used : null;
    const size =
        l.context.size != null && Number.isFinite(l.context.size) && l.context.size > 0
            ? l.context.size
            : null;
    const percent = used != null && size != null ? Math.min(100, (used / size) * 100) : null;

    return {
        occupancy: {
            used,
            size,
            percent,
            model: l.context.model,
            compactions: info.compactions,
            lastCompactionSeq: l.context.boundary,
        },
        attachments,
        knownEstimateTokens: hasKnown ? knownSum : null,
        hasUnknownSizes,
        estimateOnly: true,
        redacted: true,
    };
}

function summarizeLedgerGroup(
    s: Pick<Snapshot, 'state' | 'settings' | 'logs' | 'removedUsage'>,
    threads: readonly Thread[],
    removedRows: Snapshot['removedUsage'],
): LedgerGroupSplit {
    const rows = history({
        state: { ...s.state, threads: [...threads] },
        settings: s.settings,
        logs: s.logs,
        removedUsage: removedRows,
    });
    const agg = aggregate(rows);
    let estimatedOnly = 0;
    let unknownCostTurns = 0;
    let expectsAnyUsd = false;
    const byThread = new Map(threads.map(t => [t.id, t]));
    for (const t of threads) {
        const l = ledger(s.logs[t.id]);
        estimatedOnly += l.estimatedInput;
        const isl = s.settings.islands.find(i => i.id === t.island);
        if (reportsUsd(isl?.provider, t.externalOrigin)) expectsAnyUsd = true;
    }
    let usdTurns = 0;
    for (const r of rows) {
        const t = byThread.get(r.thread);
        const expectsUsd = reportsUsd(r.provider, t?.externalOrigin);
        if (expectsUsd) {
            expectsAnyUsd = true;
            usdTurns++;
            if (r.costEstimated || r.cliCostUsd == null || !Number.isFinite(r.cliCostUsd)) unknownCostTurns++;
        }
    }
    const tokens = tokenSum(agg.counts) ?? null;
    const cliCostUsd = agg.cli ?? null;
    return {
        threads: threads.length,
        turns: agg.n,
        tokens,
        cliCostUsd,
        costStatus: costStatusOf(expectsAnyUsd, usdTurns, agg.reported, cliCostUsd),
        unreportedTurns: agg.missing,
        unknownCostTurns,
        estimatedOnlyTokens: estimatedOnly > 0 ? estimatedOnly : null,
    };
}

/**
 * Splits project (or workspace-wide) usage strictly into:
 * 1. Native CoopLand threads
 * 2. Externally-linked/handoff threads (post-attach CoopLand usage ONLY)
 * 3. External pre-attach baselines (tracked separately, never summed into CoopLand spend)
 */
export function summarizeProjectUsageSplit(
    s: Pick<Snapshot, 'state' | 'settings' | 'logs' | 'removedUsage'>,
    projectId?: string,
): ProjectUsageSplit {
    const scopeThreads = s.state.threads.filter(
        t => !removalPending(s.state, t.id) && (!projectId || t.project === projectId),
    );
    const liveIds = new Set(scopeThreads.map(t => t.id));
    const nativeThreads = scopeThreads.filter(t => !t.externalOrigin);
    const externalThreads = scopeThreads.filter(t => !!t.externalOrigin);

    const nativeRemoved = s.removedUsage?.filter(
        r => (!projectId || r.project === projectId) && !liveIds.has(r.thread),
    );

    let capturedThreads = 0;
    let unknownThreads = 0;
    let notApplicableThreads = 0;
    const capturedCounts: Values[] = [];
    for (const t of externalThreads) {
        const o = t.externalOrigin!;
        if (o.attachMode === 'handoff' || o.usageBaselineState === 'not_applicable') {
            notApplicableThreads++;
        } else if (o.usageBaselineState === 'captured' && o.originBaselineTokens) {
            capturedThreads++;
            capturedCounts.push(o.originBaselineTokens);
        } else {
            unknownThreads++;
        }
    }

    return {
        projectId,
        native: summarizeLedgerGroup(s, nativeThreads, nativeRemoved),
        externalPostAttach: summarizeLedgerGroup(s, externalThreads, undefined),
        externalPreAttach: {
            capturedThreads,
            unknownThreads,
            notApplicableThreads,
            capturedTokens: capturedCounts.length ? (tokenSum(combine(capturedCounts)) ?? null) : null,
        },
    };
}

function buildQuotaSummary(s: Snapshot, islandId: string): QuotaSummaryInsight {
    const q = s.quota?.[islandId];
    if (!q) {
        return {
            available: false,
            observedAt: null,
            allowed: null,
            windows: [],
            error: false,
        };
    }
    return {
        available: q.observedAt > 0 || q.windows.length > 0 || !!q.error,
        observedAt: q.observedAt > 0 ? q.observedAt : null,
        source: q.source,
        allowed: q.allowed,
        plan: q.plan,
        windows: q.windows.map(w => ({
            id: w.id,
            label: w.label,
            usedPct: w.usedPct,
            remainingPct: remainingPct(w.usedPct),
            resetsAt: w.resetsAt,
            ...(w.inactive ? { inactive: true as const } : {}),
        })),
        error: !!q.error,
    };
}

function buildUsageInsights(
    s: Snapshot,
    t: Thread,
    island: Island | undefined,
    l: ReturnType<typeof ledger>,
    info: ReturnType<typeof latestTurnInfo>,
): UsageInsights {
    const o = t.externalOrigin;
    const expectsUsd = reportsUsd(island?.provider, o);

    // Compute per-thread history without visiting other threads' logs.
    const threadRows = history({
        state: { ...s.state, threads: [t] },
        settings: s.settings,
        logs: s.logs,
        removedUsage: s.removedUsage?.filter(r => r.thread === t.id),
    });
    const agg = aggregate(threadRows);
    const totalTokens = tokenSum(l.total) ?? null;
    const totalCost = agg.cli ?? null;
    const unknownCostTurns = expectsUsd
        ? threadRows.filter(r => r.costEstimated || r.cliCostUsd == null || !Number.isFinite(r.cliCostUsd))
              .length
        : 0;

    const threadTotal: UsageBucketSummary = {
        tokens: totalTokens,
        counts: Object.fromEntries(keys.filter(k => l.total[k] != null).map(k => [k, l.total[k]!])),
        estimated: false,
        cliCostUsd: totalCost,
        costStatus: costStatusOf(expectsUsd, threadRows.length, agg.reported, totalCost),
        unreportedTurns: l.missing,
        unknownCostTurns,
    };

    const currentOfficial = info.turnId ? l.turns.get(info.turnId) : undefined;
    const liveData = info.live;
    const currentEstimated = !!l.estimated && !currentOfficial;
    const currentSource: Values = currentOfficial ?? (liveData?.unreported ? {} : l.live);
    const currentTokens = liveData?.unreported && !currentOfficial ? null : (tokenSum(currentSource) ?? null);
    const currentRow = info.turnId ? threadRows.find(r => r.turn === info.turnId) : undefined;
    const currentCost =
        currentRow &&
        !currentRow.costEstimated &&
        currentRow.cliCostUsd != null &&
        Number.isFinite(currentRow.cliCostUsd) &&
        currentRow.cliCostUsd >= 0
            ? currentRow.cliCostUsd
            : !liveData?.costEstimated &&
                typeof liveData?.costUsd === 'number' &&
                Number.isFinite(liveData.costUsd) &&
                liveData.costUsd >= 0
              ? liveData.costUsd
              : null;

    const currentTurn: UsageBucketSummary = {
        tokens: currentTokens,
        counts: Object.fromEntries(
            keys.filter(k => currentSource[k] != null).map(k => [k, currentSource[k]!]),
        ),
        estimated: currentEstimated,
        cliCostUsd: currentCost,
        costStatus: costStatusOf(
            expectsUsd,
            info.turns > 0 ? 1 : 0,
            currentCost != null ? 1 : 0,
            currentCost,
        ),
        unreportedTurns: info.turns > 0 && currentTokens == null ? 1 : 0,
        unknownCostTurns: expectsUsd && info.turns > 0 && currentCost == null ? 1 : 0,
    };

    let external: ExternalUsageSplit | undefined;
    if (o) {
        const handoff = o.attachMode === 'handoff';
        const captured = !handoff && o.usageBaselineState === 'captured' && !!o.originBaselineTokens;
        external = {
            attachMode: o.attachMode,
            provider: o.provider,
            baselineState: o.usageBaselineState,
            beforeAttach: {
                state:
                    handoff || o.usageBaselineState === 'not_applicable'
                        ? 'not_applicable'
                        : captured
                          ? 'captured'
                          : 'unknown',
                tokens: captured ? (tokenSum(o.originBaselineTokens!) ?? null) : null,
                counts: captured ? { ...o.originBaselineTokens! } : undefined,
                costStatus: handoff ? 'not_applicable' : 'unknown',
            },
            sinceAttach: threadTotal,
            currentTurn,
        };
    }

    return {
        isExternal: !!o,
        currentTurn,
        threadTotal,
        localEstimateOnlyTokens: l.estimatedInput > 0 ? l.estimatedInput : null,
        billingDisclaimer: 'estimate_not_bill',
        external,
        quota: buildQuotaSummary(s, t.island),
        projectSplit: summarizeProjectUsageSplit(s, t.project),
    };
}

function buildWorkspaceInsights(
    s: Snapshot,
    t: Thread,
    island: Island | undefined,
    info: ReturnType<typeof latestTurnInfo>,
    input: ThreadInsightsInput,
): WorkspaceInsights {
    const project = s.state.projects.find(p => p.id === t.project);
    const worktree = activeWorktree(s, t);
    const kind: WorkspaceKind = worktree ? 'worktree' : project ? 'project' : 'none';
    const key = workspaceKey(s.state, t);
    const busyIds = new Set(s.busyThreads ?? []);
    const concurrentThreads = s.state.threads.filter(
        other =>
            other.id !== t.id &&
            !removalPending(s.state, other.id) &&
            (busyIds.has(other.id) || ledger(s.logs[other.id]).busy) &&
            workspaceKey(s.state, other) === key,
    ).length;

    let branch: string | null = null;
    let branchSource: BranchSource = 'unknown';
    let detachedHead: string | undefined;
    if (worktree?.branch) {
        branch = cleanInline(worktree.branch, 120);
        branchSource = 'worktree_state';
    } else if (input.passiveGitHead?.kind === 'branch' && input.passiveGitHead.branch) {
        branch = cleanInline(input.passiveGitHead.branch, 120);
        branchSource = 'passive_git_head';
    } else if (input.passiveGitHead?.kind === 'detached' && input.passiveGitHead.detached) {
        branchSource = 'passive_git_head';
        detachedHead = cleanInline(input.passiveGitHead.detached, 32);
    }

    const scope = input.diffScope ? 'turn' : 'whole_thread';
    let changes: ChangeBreakdown;
    const diffOverlapNames = input.diff?.overlap ? [...input.diff.overlap] : [];

    if (input.diff) {
        if (input.diff.reason) {
            changes = {
                source: 'checkpoint_diff',
                scope,
                turnId: input.diffScope || undefined,
                total: null,
                added: null,
                modified: null,
                deleted: null,
                renamed: null,
                other: null,
                reason: input.diff.reason,
            };
        } else {
            const visibleRows = input.diff.rows.filter(
                r => !!input.diffScope || !input.trashedPaths?.has(r.path),
            );
            let added = 0;
            let modified = 0;
            let deleted = 0;
            let renamed = 0;
            let other = 0;
            for (const r of visibleRows) {
                if (r.status === 'added') added++;
                else if (r.status === 'modified') modified++;
                else if (r.status === 'deleted') deleted++;
                else if (r.status === 'renamed') renamed++;
                else other++;
            }
            changes = {
                source: 'checkpoint_diff',
                scope,
                turnId: input.diffScope || undefined,
                total: visibleRows.length,
                added,
                modified,
                deleted,
                renamed,
                other,
            };
        }
    } else if (worktree?.state === 'merged' && Array.isArray(worktree.files)) {
        changes = {
            source: 'worktree_merged',
            scope: 'merged_worktree',
            total: worktree.files.length,
            added: null,
            modified: null,
            deleted: null,
            renamed: null,
            other: null,
        };
    } else if (info.toolWrites.size > 0) {
        changes = {
            source: 'tool_events',
            scope: 'recorded_tools',
            total: info.toolWrites.size,
            added: null,
            modified: null,
            deleted: null,
            renamed: null,
            other: null,
        };
    } else {
        changes = {
            source: 'none',
            scope: 'recorded_tools',
            total: null,
            added: null,
            modified: null,
            deleted: null,
            renamed: null,
            other: null,
        };
    }

    const extraDirs = project?.extra?.filter(Boolean) ?? [];
    const extraFoldersExcluded = isNativeExternalLink(t) || (!!t.council && island?.provider === 'acp');

    let listedFilesCount: number | null = null;
    if (input.files) {
        const trashedCount =
            !input.diffScope && input.trashedPaths?.size
                ? input.files.files.filter(f => input.trashedPaths!.has(f)).length
                : 0;
        listedFilesCount = Math.max(0, input.files.files.length - trashedCount);
    }

    return {
        kind,
        projectName: project ? cleanInline(project.name, 100) : undefined,
        branch,
        branchSource,
        detachedHead,
        worktreeBase: worktree?.base ? cleanInline(worktree.base, 64) : undefined,
        worktreeState: worktree?.state,
        worktreeMergedAt: worktree?.mergedAt,
        worktreeLinkedCount: worktree?.linked?.length ?? 0,
        changes,
        checkpointTurns: info.checkpointTurns,
        checkpointsEnabled: !!s.settings.checkpoints.enabled,
        checkpointQueued: !!s.checkpointQueue?.includes(key),
        checkpointSkipped: info.checkpointSkipped,
        restoreCount: info.restoreCount,
        extraFoldersCount: extraDirs.length,
        extraFoldersExcluded,
        concurrentThreads,
        diffOverlapNames,
        listedFilesCount,
        listedFilesTruncated: !!input.files?.truncated,
        gitExecuted: false,
    };
}

/**
 * Pure read-only insight builder for a single thread.
 * Uses only existing in-memory Snapshot/Diff/ProjectFiles data: never runs Git, CLI, or account queries.
 */
export function buildThreadInsights(s: Snapshot, t: Thread, input: ThreadInsightsInput = {}): ThreadInsights {
    const island = s.settings.islands.find(i => i.id === t.island);
    const rows = s.logs[t.id] ?? [];
    const l = ledger(rows);
    const info = latestTurnInfo(rows);
    const opts = input.options ?? t.options;
    const now = input.now ?? Date.now();

    return {
        threadId: t.id,
        goal: buildGoalInsights(s, t, island, opts, rows, l, info, now),
        context: buildContextInsights(s, t, island, rows, l, info, input.draft),
        usage: buildUsageInsights(s, t, island, l, info),
        workspace: buildWorkspaceInsights(s, t, island, info, input),
    };
}

/**
 * Convenience read-only workspace summary builder for FilesPanel and other workspace views.
 */
export function buildWorkspaceInsightsOnly(
    s: Snapshot,
    t: Thread,
    input: Pick<ThreadInsightsInput, 'diff' | 'diffScope' | 'trashedPaths' | 'files' | 'passiveGitHead'> = {},
): WorkspaceInsights {
    const island = s.settings.islands.find(i => i.id === t.island);
    const rows = s.logs[t.id] ?? [];
    const info = latestTurnInfo(rows);
    return buildWorkspaceInsights(s, t, island, info, input);
}
