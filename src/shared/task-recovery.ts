import { current, status, type Task, type Assignment } from './tasks';
import type { Options, RelayAccess } from './types';

export type FailureReason = 'auth' | 'quota' | 'network' | 'proxy' | 'cli' | 'model' | 'work';
export interface TaskFailure {
    reason: FailureReason;
    progress: 'notStarted' | 'partial' | 'unknown';
}
export const recoveryLabels = {
    auth: 'recovery.auth',
    quota: 'task.pausedForQuota',
    network: 'kind.network',
    proxy: 'recovery.proxy',
    cli: 'recovery.cli',
    model: 'recovery.model',
    work: 'inbox.failed',
    unknown: 'recovery.unknown',
    queued: 'plan.queued',
    stale: 'recovery.stale',
    full: 'recovery.full',
} as const;

// No prompt, grant or provider configuration comes from the renderer.
export interface RecoveryRequest {
    island: string;
    // Omit both target and assignments to confirm sign-in for the whole source.
    // An explicit list retries only those failures and cannot release a login hold.
    target?: string;
    assignments?: string[];
    // Only explicit substitutions on reassignment; otherwise preserve the effective settings.
    model?: string;
    effort?: string;
}
export interface RecoverySettings extends Options {
    island: string;
    access: RelayAccess;
}
export interface RecoveryRow extends TaskFailure {
    task: string;
    assignment: string;
    attempt?: string;
    turn?: string;
    before: RecoverySettings;
    after: RecoverySettings;
    action: 'dispatch' | 'continue' | 'relay' | 'resume';
    // A pending receipt must be resolved separately, even with individual confirmation.
    blocked?: 'receipt' | 'approval' | 'busy' | 'capability' | 'halted' | 'manual' | 'auth';
}
export interface RecoveryPreview {
    token: string;
    islands: string[];
    rows: RecoveryRow[];
}
export interface RecoveryConfirmation {
    token: string;
    confirmed: true;
    // Separate acknowledgement for every high-access destination and uncertain attempt.
    full?: string[];
    uncertain?: string[];
}
// Only a separately reviewed formal retry can request the board's fresh
// redispatch. Never offer it implicitly in the existing login preview.
export type RecoveryIntent = Omit<RecoveryRow, 'action'> & { action: RecoveryRow['action'] | 'redispatch' };
export interface RecoveryQueue {
    // A scheduled recovery stays distinguishable from an immediate manual
    // retry, even while it waits for a free worker after the deadline.
    resumeAt?: number | 'queued';
    row: RecoveryIntent;
    revision: string;
    stale?: true;
    // Only for a formal command. This reference cannot authorize a launch.
    command?: import('./task-actions').TaskActionPin;
}

// Never put prompts, confirmation tokens or scope proposals in the shared index.
export type QueueEntry = Pick<
    import('./collab').DelegationRequest,
    | 'id'
    | 'project'
    | 'task'
    | 'assignment'
    | 'parentThread'
    | 'fromIsland'
    | 'toIsland'
    | 'state'
    | 'createdAt'
    | 'expiresAt'
    | 'options'
>;

// Exclude terminal, inspection-only and undecided attempts even if a prerequisite
// makes a downstream row visible in the queue. Never treat an old attempt as work.
export function coordinationCandidate(t: Task, a: Assignment) {
    const r = current(a);
    return (
        !a.doneBy &&
        !r?.stopRequested &&
        r?.failure?.progress !== 'unknown' &&
        !a.recovery?.stale &&
        !a.reviewsKey &&
        ['ready', 'queued', 'blocked', 'running', 'paused', 'auth', 'failed', 'missing'].includes(
            status(t, a),
        )
    );
}
// Explicit resends can resolve uncertainty, but never revive a prior owner or attempt.
export function canRetryDelivery(t: Task, th: import('./types').Thread) {
    if (t.halted || th.task !== t.id || th.relayTo || t.phase !== 'active') return false;
    if (!th.assignment)
        return t.coordinator?.thread === th.id && t.assignments.some(a => coordinationCandidate(t, a));
    const a = t.assignments.find(x => x.id === th.assignment);
    if (!a || a.recovery || a.doneBy) return false;
    const r = current(a);
    return (
        !!r &&
        r.thread === th.id &&
        !r.stopRequested &&
        (r.status === 'failed' ||
            (r.status === 'stopped' && r.errorMsg?.code === 'appClosed') ||
            coordinationCandidate(t, a))
    );
}
export interface CoordinatorPreview {
    token: string;
    prompt: string;
    settings: RecoverySettings;
    assignments: string[];
}

// Main-window task IPC only. No new provider tool or float action.
export type QueueCommand = { op: 'queue' } & (
    | { action: 'previewWorker'; id: string }
    | { action: 'confirmWorker'; confirmation: import('./collab').DelegationConfirmation }
    | { action: 'cancelWorker'; id: string }
    | { action: 'previewCoordinator'; task: string }
    | { action: 'confirmCoordinator'; token: string; confirmed: true; confirmFull?: true }
    | { action: 'previewScope'; scope: import('./collab').LimitedDelegationScope }
    | { action: 'scopeStatus' | 'revokeScope'; id: string }
    | { action: 'revokeRecovery'; task: string; assignment: string; revision: string }
);
export interface QueueResults {
    previewWorker: import('./collab').DelegationPreview;
    confirmWorker: { worker: string };
    cancelWorker: void;
    previewCoordinator: CoordinatorPreview;
    confirmCoordinator: string;
    previewScope: import('./collab').LimitedDelegation;
    scopeStatus: import('./collab').LimitedDelegation;
    revokeScope: import('./collab').LimitedDelegation;
    revokeRecovery: void;
}
