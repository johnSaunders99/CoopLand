import {
    buildThreadInsights,
    buildWorkspaceInsightsOnly,
    classifyRuleSource,
    summarizeProjectUsageSplit,
    type PassiveGitHead,
    type ProjectUsageSplit,
    type ThreadInsights,
    type ThreadInsightsInput,
    type WorkspaceInsights,
} from '../../shared/insights';
import { removalPending, type Snapshot, type Thread } from '../../shared/types';
import { readPassiveGitHead } from './git-head';

export {
    buildThreadInsights,
    buildWorkspaceInsightsOnly,
    classifyRuleSource,
    readPassiveGitHead,
    summarizeProjectUsageSplit,
};
export type { PassiveGitHead, ProjectUsageSplit, ThreadInsights, ThreadInsightsInput, WorkspaceInsights };

export interface MainInsightsOptions extends Omit<ThreadInsightsInput, 'passiveGitHead'> {
    /**
     * Opt-in passive `.git/HEAD` read (pure bounded file read, never spawns `git`).
     * Defaults to `false` so zero filesystem access occurs unless explicitly requested.
     */
    readGitHead?: boolean;
}

/**
 * Main-process read-only thread insights builder.
 * Never executes Git, CLI binaries, quota reads, or private directory scans.
 */
export function inspectThreadInsights(
    snapshot: Snapshot,
    threadId: string,
    options: MainInsightsOptions = {},
): ThreadInsights | undefined {
    const thread = snapshot.state.threads.find(
        t => t.id === threadId && !removalPending(snapshot.state, t.id),
    );
    if (!thread) return undefined;
    const project = snapshot.state.projects.find(p => p.id === thread.project);
    const passiveGitHead =
        options.readGitHead && project?.path ? readPassiveGitHead(project.path) : undefined;
    return buildThreadInsights(snapshot, thread, { ...options, passiveGitHead });
}

export interface ProjectInsightsSummary {
    projectId: string;
    projectName: string;
    usageSplit: ProjectUsageSplit;
    activeWorktrees: number;
    mergedWorktrees: number;
    extraFoldersCount: number;
    threads: number;
    externalThreads: number;
    branch: string | null;
    branchSource: WorkspaceInsights['branchSource'];
    detachedHead?: string;
    gitExecuted: false;
}

/**
 * Main-process read-only project summary combining native/external usage split
 * and existing read-only workspace metadata without spawning Git or probing accounts.
 */
export function inspectProjectInsights(
    snapshot: Snapshot,
    projectId: string,
    options: { readGitHead?: boolean } = {},
): ProjectInsightsSummary | undefined {
    const project = snapshot.state.projects.find(p => p.id === projectId);
    if (!project) return undefined;
    const threads = snapshot.state.threads.filter(
        t => t.project === projectId && !removalPending(snapshot.state, t.id),
    );
    const tasks = snapshot.state.tasks.filter(t => t.project === projectId);
    let activeWorktrees = 0;
    let mergedWorktrees = 0;
    for (const task of tasks) {
        for (const a of task.assignments) {
            if (a.worktree?.state === 'active') activeWorktrees++;
            else if (a.worktree?.state === 'merged') mergedWorktrees++;
        }
    }
    const head = options.readGitHead ? readPassiveGitHead(project.path) : undefined;
    return {
        projectId: project.id,
        projectName: project.name,
        usageSplit: summarizeProjectUsageSplit(snapshot, projectId),
        activeWorktrees,
        mergedWorktrees,
        extraFoldersCount: project.extra?.filter(Boolean).length ?? 0,
        threads: threads.length,
        externalThreads: threads.filter(t => !!t.externalOrigin).length,
        branch: head?.kind === 'branch' ? (head.branch ?? null) : null,
        branchSource: head && head.kind !== 'none' ? 'passive_git_head' : 'unknown',
        detachedHead: head?.kind === 'detached' ? head.detached : undefined,
        gitExecuted: false,
    };
}

/**
 * Audits a serialized insight object to ensure none of the given raw sensitive substrings
 * (file contents, secrets, prompt text, usernames, private paths) appear in output fields.
 */
export function findSensitiveLeaks(value: unknown, forbidden: readonly string[]): string[] {
    const needles = forbidden.filter(s => typeof s === 'string' && s.length > 0);
    if (!needles.length) return [];
    const hits = new Set<string>();
    const visit = (node: unknown) => {
        if (typeof node === 'string') {
            const lower = node.toLowerCase();
            for (const needle of needles) {
                if (lower.includes(needle.toLowerCase())) hits.add(needle);
            }
            return;
        }
        if (Array.isArray(node)) {
            for (const item of node) visit(item);
            return;
        }
        if (node && typeof node === 'object') {
            for (const val of Object.values(node)) visit(val);
        }
    };
    visit(value);
    return [...hits];
}

export function summarizeThreadList(
    snapshot: Snapshot,
    threads: readonly Thread[],
    options: MainInsightsOptions = {},
): ThreadInsights[] {
    return threads
        .filter(t => !removalPending(snapshot.state, t.id))
        .map(t => buildThreadInsights(snapshot, t, options));
}
