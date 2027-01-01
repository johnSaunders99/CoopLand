import type { RecoveryIntent, RecoverySettings } from './task-recovery';

// A retry starts a fresh conversation. Continue never falls back to retry or relay.
export type TaskAction = { assignment: string; attempt: string | null } & (
    | { action: 'stop' | 'continue' | 'retry' }
    | { action: 'relay'; target: string; model?: string; effort?: string }
);

export interface TaskActionRequest {
    requestId: string;
    task: string;
    revision: number;
    rows: TaskAction[];
}
export interface TaskActionConfirmation extends TaskActionRequest {
    token: string;
}

// Main-process lookup key, NOT authority. The binding also covers the reviewed
// destination, effective options, prerequisites, workspace and original request.
export interface TaskActionSubject {
    task: string;
    revision: number;
    scopeRevision: number;
    coordinator: string;
    coordinatorTurn: string;
    requestKey: string;
    assignment: string;
    attempt: string | null;
    turn: string | null;
    action: TaskAction['action'];
    binding: string;
}
export interface TaskActionPin {
    subject: TaskActionSubject;
    grantId: string;
    expiresAt: number;
}

// Main window only. The preview payload is held by the host, never supplied
// back by the window. A selection cannot change its rows, route or deadline.
export type OperationDecision =
    | {
          action: 'allow';
          task: string;
          revision: number;
          token: string;
          confirmed: true;
          assignments?: string[];
      }
    | { action: 'revoke'; task: string; grant: string };

export interface RoundExecution {
    grant: string;
    at: number;
    turn: string;
    assignments: string[];
    round: number;
}

export type TaskActionBlock =
    | NonNullable<RecoveryIntent['blocked']>
    | 'not_found'
    | 'stale_attempt'
    | 'stale_preview'
    | 'closed'
    | 'review'
    | 'manual_stop'
    | 'unknown_progress'
    | 'already_queued'
    | 'not_running'
    | 'not_recoverable'
    | 'no_session'
    | 'dependencies'
    | 'budget'
    | 'quota'
    | 'permission'
    | 'scope'
    | 'grant_required'
    | 'grant_expired'
    | 'grant_revoked';

export interface TaskActionView {
    assignment: string;
    attempt: string | null;
    action: TaskAction['action'];
    turn: string | null;
    status: string;
    blocked?: TaskActionBlock;
    before?: RecoverySettings;
    after?: RecoverySettings;
    next?: RecoveryIntent['action'];
    preserves: string[];
    risks: string[];
    affectedKeys: string[];
    blockedBy: string[];
}

export interface TaskActionPreview {
    task: string;
    revision: number;
    token: string;
    expiresAt: number;
    dispatched: false;
    requiresBoardGrant: true;
    rows: (TaskActionView & { subject?: TaskActionSubject })[];
}

// Admission is durable. Live progress is a separate observation; a later
// manual launch on the same assignment must not rewrite an earlier receipt.
export interface TaskActionReceipt {
    at: number;
    rows: (TaskActionView & { admission: 'blocked' | 'queued' | 'stop_requested'; grantId?: string })[];
}
export interface TaskActionResult {
    task: string;
    revision: number;
    currentRevision: number;
    receipt: string | null;
    replay: boolean;
    at: number;
    rows: (TaskActionReceipt['rows'][number] & {
        currentAttempt: string | null;
        currentStatus: string | null;
        queued: boolean;
        // Only a new journalled turn observed during THIS call. Not a provider ACK.
        started: boolean;
        startedTurn: string | null;
    })[];
}
