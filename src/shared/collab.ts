import { recipient } from './attachments';
import type { Snapshot } from './types';
import type { Island, ModelList, Options, Permission } from './types';
import { isAgy } from './agents';
import { tr } from './i18n';
export function workRecipients(
    s: Pick<Snapshot, 'models' | 'acp' | 'settings'>,
    mode: string,
    impl: string,
    reviewer?: string,
    coordinator?: string,
    coordinatorModel?: string,
) {
    return [impl, mode === 'reviewer' ? reviewer : mode === 'coordinator' ? coordinator : undefined].flatMap(
        (id, index) => {
            const i = s.settings.islands.find(i => i.id === id);
            if (!i) return [];
            const model = index && mode === 'coordinator' ? coordinatorModel : i.workerModel;
            return [recipient(s, i, model || '', mode + ':' + index + ':' + id, i.name)];
        },
    );
}
export const collabDefaults = {
    enabled: true,
    maxWorkers: 3,
    nested: false,
    autoResume: true,
    pairs: [] as string[],
};
export type CollabSettings = typeof collabDefaults;
// An empty catalog may simply be waiting for the CLI. Never replace a saved route with a
// similarly named model from another provider, or silently fall back to the main model.
export const workerModelMissing = (i: Island, models?: ModelList) =>
    !!i.workerModel && !!models?.length && !models.some(m => m.model === i.workerModel);

// An ACP mode name or a promise to ask for permission is not a filesystem restriction.
export const supportsReadonly = (i: Pick<Island, 'provider'>) =>
    i.provider === 'codex' || i.provider === 'claude';

// Codex saves the user's normal permission for after Plan mode, not for delegation during it.
export function delegationAccess(
    provider: Island['provider'],
    options: Pick<Options, 'permission' | 'mode'>,
    ceiling?: Permission,
): Permission {
    if (
        (provider === 'codex' && options.mode === 'plan') ||
        options.permission === 'read' ||
        ceiling === 'read'
    )
        return 'read';
    return options.permission === 'full' && (!ceiling || ceiling === 'full') ? 'full' : 'ask';
}

export const workerAccessLabel = (permission: Permission, provider?: Island['provider']) =>
    permission === 'full'
        ? provider === 'acp'
            ? 'models.turbo'
            : 'chat.fullAccess'
        : permission === 'read'
          ? 'collab.read'
          : 'collab.ask';
export const islandPurpose = (i: Island) =>
    i.purpose ??
    (i.provider === 'acp' && i.preset !== 'dsh' && !isAgy(i)
        ? ''
        : tr('collab.purpose.' + (['dsh', 'deepseek'].includes(i.preset ?? '') ? 'deepseek' : i.provider)));

export const APPROVAL_TIMEOUT_MS = 600_000;
export const DELEGATION_RETENTION_MS = 86_400_000;
export type DelegationState =
    | 'awaiting_approval'
    | 'expired_retained'
    | 'interrupted_retained'
    | 'stale'
    | 'launching'
    | 'launched'
    | 'denied'
    | 'superseded'
    | 'cancelled'
    | 'archived_expired';
export type DelegationInterruption = 'app_closed' | 'transport_aborted' | 'parent_stopped' | 'parent_ended';
export interface DelegationRequest {
    id: string;
    approvalId: string;
    parentThread: string;
    parentTurn: string;
    project: string;
    task?: string;
    assignment?: string;
    depth: number;
    fromIsland: string;
    toIsland: string;
    title: string;
    options: Options;
    prompt: string;
    promptHash: string;
    dedupKey: string;
    revision: string;
    state: DelegationState;
    reason?:
        | DelegationInterruption
        | 'timeout'
        | 'changed'
        | 'cancelled'
        | 'task_removed'
        | 'collab_disabled'
        | 'island_removed';
    staleReason?: string;
    createdAt: number;
    expiresAt: number;
    expiredAt?: number;
    reconfirmedAt?: number;
    launchedAt?: number;
    workerThreadId?: string;
    supersededBy?: string;
    closedAt?: number;
    closedBy?: 'auto' | 'user';
}
export const retainedDelegation = (r: DelegationRequest) =>
    r.state === 'expired_retained' || r.state === 'interrupted_retained' || r.state === 'stale';

export type DelegationBlock = 'quota' | 'auth' | 'budget' | 'halted' | 'slots' | 'duplicate' | 'workspace';
export interface DelegationPreview extends DelegationRequest {
    requiresFullConfirm: boolean;
    blocked?: DelegationBlock;
    resetsAt?: number | null;
    token?: string;
}
export interface DelegationConfirmation {
    token: string;
    confirmed: true;
    confirmFull?: true;
}

// A proposal is not permission to approve a task, run a command or skip a worker approval.
export interface LimitedDelegationScope {
    task: string;
    assignment: string;
    island: string;
    model: string;
    paths: string[];
    ceiling: 'read' | 'ask';
    expiresAt: number;
}
export interface LimitedDelegation extends LimitedDelegationScope {
    id: string;
    enabled: false;
    state: 'pending' | 'expired' | 'revoked' | 'stale';
    revokedAt?: number;
}
