import { taskPath, type ScopeRequest } from './tasks';

// night150/1 §4.3. This projection is not a second store or a way to mint grants.
export type GrantKind = 'scope';
export type ReservedGrantKind = 'revise' | 'reverify' | 'continue';
export const PLAN_AUTO_APPLY = false;
export const GRANT_KIND_UNAVAILABLE = 'grant_kind_unavailable';

export type GrantView = Pick<
    ScopeRequest,
    | 'id'
    | 'assignment'
    | 'attempt'
    | 'thread'
    | 'turn'
    | 'revision'
    | 'binding'
    | 'paths'
    | 'createdAt'
    | 'expiresAt'
> & {
    kind: GrantKind;
    source: 'board';
    task: string;
    state: 'preauthorized' | 'used' | 'revoked' | 'expired' | 'invalid';
};

// Project only a verified TaskScope snapshot row, never a pending/approved worker request.
export function scopeGrant(task: string, q: ScopeRequest): GrantView | undefined {
    const { id, assignment, attempt, thread, turn, revision, binding, createdAt, expiresAt, state } = q;
    if (
        q.key !== undefined ||
        q.digest !== undefined ||
        !(
            state === 'preauthorized' ||
            state === 'used' ||
            state === 'revoked' ||
            state === 'expired' ||
            state === 'invalid'
        )
    )
        return;
    return {
        id,
        kind: 'scope',
        source: 'board',
        task,
        assignment,
        attempt,
        thread,
        turn,
        revision,
        binding,
        paths: [...q.paths],
        createdAt,
        expiresAt,
        state,
    };
}

export type GrantMiss = 'none' | 'kind' | 'identity' | 'revision' | 'expired' | 'paths' | 'conflict';
type ScopeCheck = Pick<GrantView, 'assignment' | 'attempt' | 'revision' | 'paths' | 'expiresAt'> &
    Partial<Pick<GrantView, 'task' | 'thread' | 'turn' | 'binding'>> & { kind: string; conflicts: string[] };

// The filesystem and the actual registered extra roots are checked by TaskScope.
// Here compare canonical *files* only, never directory prefixes or wildcard matches.
export function exactGrantPath(p: string, projectOnly = true) {
    if (
        typeof p !== 'string' ||
        p.length > 4096 ||
        /(?:^|\/)(?:\.git|\.cache|\.ssh|\.gnupg|\.env(?:\.[^/]*)?|\.npmrc|\.codex|\.claude)(?:\/|$)|[\u202a-\u202e\u2066-\u2069]/i.test(
            p,
        )
    )
        return false;
    try {
        const root = !projectOnly && p.match(/^(?:[a-z]:)?\//i)?.[0];
        return taskPath(p, true, root ? [root] : []).path === p;
    } catch {
        return false;
    }
}

export function covers(
    g: GrantView | undefined,
    req: ScopeCheck,
    now: number,
): { ok: true } | { ok: false; miss: GrantMiss } {
    if (req.kind !== 'scope' || (g && g.kind !== 'scope')) return { ok: false, miss: 'kind' };
    if (!g) return { ok: false, miss: 'none' };
    if (
        g.source !== 'board' ||
        !g.id ||
        !g.task ||
        !g.thread ||
        !g.turn ||
        !g.binding ||
        !g.assignment ||
        !g.attempt ||
        req.assignment !== g.assignment ||
        req.attempt !== g.attempt ||
        (['task', 'thread', 'turn', 'binding'] as const).some(k => k in req && req[k] !== g[k])
    )
        return { ok: false, miss: 'identity' };
    if (!Number.isSafeInteger(g.revision) || g.revision < 0 || g.revision !== req.revision)
        return { ok: false, miss: 'revision' };
    if (
        g.state === 'expired' ||
        ![now, g.createdAt, g.expiresAt, req.expiresAt].every(Number.isSafeInteger) ||
        g.createdAt < 0 ||
        now < g.createdAt ||
        now >= req.expiresAt ||
        req.expiresAt > g.expiresAt
    )
        return { ok: false, miss: 'expired' };
    if (g.state !== 'preauthorized') return { ok: false, miss: 'none' };
    if (
        ![req.paths, g.paths].every(
            xs =>
                Array.isArray(xs) &&
                xs.length > 0 &&
                xs.length <= 12 &&
                new Set(xs).size === xs.length &&
                [...xs].every(p => exactGrantPath(p, false)),
        ) ||
        !req.paths.every(p => g.paths.includes(p))
    )
        return { ok: false, miss: 'paths' };
    if (!Array.isArray(req.conflicts) || req.conflicts.length) return { ok: false, miss: 'conflict' };
    return { ok: true };
}

// The optional task envelope can only constrain a proposal **before** board review.
// No file approval, execution, continuation, review decision or settings change here.
export const authorityTools = ['append_task_round', 'update_assignment', 'patch_task_round'] as const;
export type AuthorityTool = (typeof authorityTools)[number];
export interface AuthorityPolicy {
    tools: AuthorityTool[];
    routes: { island: string; model: string }[];
    writeScope: string[];
    expiresAt: number;
    maxParallel: number;
    maxRounds: number;
    maxTokens: number;
}

// Separate from the generic task dispatcher and from every model-facing schema.
export type AuthorityCommand =
    | {
          action: 'grant';
          project: string;
          task: string;
          coordinator: string;
          revision: number;
          previous: string | null;
          confirmed: true;
          policy: AuthorityPolicy;
      }
    | { action: 'revoke'; task: string; grant: string };

export interface AuthorityReceipt {
    key: string;
    digest: string;
    turn: string;
    tool: AuthorityTool;
    revision: number;
    slots: number;
    tokens: number;
    reservedAt: number;
    deadline: number;
    state: 'reserved' | 'consumed' | 'released' | 'uncertain';
    settledAt?: number;
}
export type AuthorityStop =
    'expired' | 'clock' | 'revoked' | 'reopened' | 'drift' | 'timeout' | 'save_failed';
export interface TaskGrant {
    version: 1;
    id: string;
    source: 'board';
    project: string;
    task: string;
    coordinator: string;
    revision: number;
    binding: string;
    policy: AuthorityPolicy;
    createdAt: number;
    closed?: { at: number; reason: AuthorityStop };
    receipts: AuthorityReceipt[];
}
