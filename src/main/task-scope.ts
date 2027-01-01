import { linkScope } from './task-issues';
import fs from 'node:fs';
import path from 'node:path';
import { tr } from '../shared/i18n';
import { planInput } from '../shared/task-plan-blocks';
import {
    candidateRoots,
    covers,
    current,
    done,
    scopeReason,
    pendingScope,
    startedAssignments,
    taskPath,
    type Assignment,
    type Attempt,
    type ScopeCommand,
    type ScopeRequest,
    type Task,
} from '../shared/tasks';
import { removalPending, type Thread } from '../shared/types';
import { runningWork } from '../shared/work';
import { publicText, validate } from './collab-mcp';
import type { Run } from './providers/types';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check, uuid } from './store';
import { inspectTarget, taskExtras } from './task-reviews';

interface Request {
    task: string;
    assignment: string;
    attempt: string;
    revision: number;
    requestId: string;
    paths: string[];
    reason: string;
    minutes: number;
    withdraw?: boolean;
}
const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (dir: string, file: string) => {
    const relative = path.relative(dir, file);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
// A non-existent name cannot prove that a volume distinguishes case. Use
// possible aliases only to refuse overlaps, never to grant access or ownership.
function sameEntry(a: string, b: string) {
    if (fold(a) === fold(b)) return true;
    if (a.normalize().toLowerCase() !== b.normalize().toLowerCase()) return false;
    try {
        const x = fs.lstatSync(a, { bigint: true, throwIfNoEntry: false });
        const y = fs.lstatSync(b, { bigint: true, throwIfNoEntry: false });
        return !x || !y || (x.dev === y.dev && x.ino === y.ino);
    } catch {
        return true;
    }
}
function possibleInside(dir: string, file: string) {
    if (inside(dir, file)) return true;
    const depth = dir.split(path.sep).length;
    const parts = file.split(path.sep);
    return depth <= parts.length && sameEntry(dir, parts.slice(0, depth).join(path.sep));
}
const intersects = (a: string, b: string) => possibleInside(a, b) || possibleInside(b, a);
const stale = () => tr('cardPlan.stale');
const live = (q: ScopeRequest) => ['pending', 'approved', 'preauthorized', 'forwarded'].includes(q.state);
const unsafe = /(?:^|\/)(?:\.git|\.cache|\.ssh|\.gnupg|\.env(?:\.[^/]*)?|\.npmrc|\.codex|\.claude)(?:\/|$)/i;

const candidatePath = /(?:^|[\\/])\.cache[\\/][^\\/]+[\\/]candidate(?:[\\/]|$)/i;
const protectedPart =
    /^(?:\.|(?:node_modules|credentials?|secrets?|private|keys?|config\.gypi|id_(?:rsa|ed25519|ecdsa|dsa))(?:$|\.)|.*\.(?:pem|key|pfx|p12|kdbx)$)/i;

class CandidateRefusal extends Error {
    constructor(readonly code: NonNullable<ScopeRequest['refusal']>) {
        super(tr('scope.invalidFile'));
    }
}

// No fallback by task title, display key, island or "last conversation".
export function assignmentIdentity(s: Service, th: Thread) {
    const { state } = s.db;
    const t = state.tasks.find(x => x.id === th.task);
    const a = t?.assignments.find(x => x.id === th.assignment);
    const r = a && current(a);
    check(
        t &&
            a &&
            r &&
            th.task &&
            th.assignment &&
            a.task === t.id &&
            t.phase === 'active' &&
            t.project === th.project &&
            th.island === a.island &&
            r.id &&
            r.thread === th.id &&
            !th.role &&
            !th.delegatedFrom &&
            !th.externalOrigin &&
            !th.council &&
            !th.relayTo &&
            !th.archivedAt &&
            !removalPending(state, th.id) &&
            state.threads.find(x => x.id === th.id) === th &&
            state.tasks.filter(x => x.id === t.id).length === 1 &&
            a.attempts.filter(x => x.id === r.id).length === 1 &&
            t.assignments.filter(x => x.id === a.id || current(x)?.thread === th.id).length === 1 &&
            state.projects.some(p => p.id === th.project),
        tr('relay.relayOnlyFromTheCurrentAssignment'),
    );
    return { t, a, r };
}

function rootIdentity(dir: string) {
    check(path.isAbsolute(dir) && !path.relative(dir, fs.realpathSync.native(dir)), stale());
    const stat = fs.statSync(dir, { bigint: true });
    check(stat.isDirectory(), stale());
    return [dir, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

// A pending proposal has its own optimistic lock, not a new approved plan.
// Any other revision change (including apply) breaks the association. Older
// tasks without this marker keep their original version and binding.
export function scopeRevision(t: Task) {
    const revision = t.planRevision ?? 0;
    return t.scopeDraft?.editor === revision ? t.scopeDraft.base : revision;
}

// The version also covers changes outside the plan editor (workspace, login,
// extra folders, in-place route changes). Never retain the raw configuration.
function binding(s: Service, t: Task, a: Assignment, th: Thread) {
    const i = s.island(a.island);
    return fingerprint(
        t.id,
        JSON.stringify([
            scopeRevision(t),
            t.project,
            t.goal,
            a.id,
            a.round,
            // Preserve the binding of saved grants: Fast was already pinned separately.
            planInput({ ...a, fast: undefined }),
            a.fast,
            rootIdentity(s.tasks.root(t)),
            a.worktree?.state,
            a.worktree?.createdAt,
            a.isolate && rootIdentity(s.tasks.root(t, a)),
            taskExtras(s, t),
            th.id,
            th.workerAccess,
            th.options.permission,
            th.options.mode,
            th.options.model,
            th.options.effort,
            i.provider,
            i.home,
            i.exe,
            i.args,
            i.preset,
        ]),
    );
}

// Directory identity is part of the registration, not merely a path prefix.
function candidateBinding(s: Service, t: Task, a: Assignment, r: Attempt, root: string) {
    check(t.approvedAt && candidateRoots(a).includes(root) && taskPath(root, false).path === root, stale());
    check(s.db.state.projects.filter(p => p.id === t.project).length === 1, stale());
    const project = s.tasks.root(t);
    check(s.tasks.root(t, a) === project && !a.worktree && !a.isolate, stale());
    const th = s.thread(r.thread);
    let dir = project;
    const chain = root.split('/').map(part => {
        dir = path.join(dir, part);
        check(!fs.lstatSync(dir).isSymbolicLink() && inside(project, dir), stale());
        return rootIdentity(dir);
    });
    return fingerprint(binding(s, t, a, th), JSON.stringify([r.id, r.turns.at(-1), root, chain]));
}

// The board treats an empty scope as unrestricted within the registered roots.
// An output declaration is not an additional grant.
export function inScope(a: Assignment, name: string) {
    return (
        !a.writeScope.length ||
        a.writeScope.some(p => {
            if (!covers(p, name)) return false;
            if (process.platform === 'win32') return true;
            // covers folds relative names for board warnings. Do not widen a
            // case-sensitive filesystem grant on the strength of that comparison.
            const prefix = p.replace(/\/$/, '');
            return prefix === name || name.startsWith(prefix + '/');
        })
    );
}

// Only the registered prefix can contain a home-directory marker. Keep the
// rest of the privacy check (including secrets in the root itself) intact.
const registeredPrefix = (root: string) => root.replace(/\/(?:Users|home)(?=\/[^/]+)/gi, '/~');

// The worker already has the ordered extra folders. Keep absolute paths in
// local bindings, not in receipts, coordinator events or continuation notes.
export function scopePaths(q: ScopeRequest, t: Task, s?: Service) {
    let dirs: string[] | undefined;
    return q.paths.map(name => {
        if (!/\/(?:Users|home)\/[^/]+\//i.test(name)) return name;
        try {
            dirs ??= s?.extraDirs(t).map(p => p.replaceAll('\\', '/')) ?? [];
            const target = taskPath(name, true, dirs);
            const index = target.extra ? dirs.indexOf(target.extra) : -1;
            if (target.extra && index >= 0 && registeredPrefix(target.extra) !== target.extra) {
                const tail = target.path.slice(target.extra.length);
                if (publicText(tail) === tail) return 'extra[' + (index + 1) + ']' + tail;
            }
        } catch {
            // A revoked root is not a reason to re-expose its original path.
        }
        return '[redacted]';
    });
}

function exactFile(s: Service, t: Task, a: Assignment, name: string, scratch = false, candidate?: string) {
    const bad = tr('scope.invalidFile');
    check(
        typeof name === 'string' &&
            name.length <= 4096 &&
            !/(?:^|[\\/])\.\.?(?:[\\/]|$)|[\u202a-\u202e\u2066-\u2069]/.test(name),
        bad,
    );
    const target = taskPath(name, true, taskExtras(s, t));
    const root = target.extra ?? s.tasks.root(t, a);
    const rel = target.path.slice(target.extra?.length ?? 0).replace(/^\//, '');
    const checkedName = target.extra ? registeredPrefix(target.extra) + '/' + rel : name;
    check(publicText(checkedName) === checkedName, bad);
    if (candidate) {
        check(!target.extra && rel === name.replaceAll('\\', '/') && rel.startsWith(candidate + '/'), bad);
        const tail = rel.slice(candidate.length + 1);
        check(
            !unsafe.test(tail) && !/[{}]/.test(tail) && !tail.split('/').some(p => protectedPart.test(p)),
            bad,
        );
    } else check(!unsafe.test(scratch ? rel.slice('.cache/'.length) : rel), bad);
    const identity = rootIdentity(root);
    const absolute = path.resolve(root, rel);
    check(inside(root, absolute) && absolute !== root, bad);
    // An extra folder can be an ancestor of the project. Do not let that
    // spelling bypass isolation or the protected paths under the original.
    if (target.extra) {
        const original = s.tasks.root(t);
        if (inside(original, absolute))
            check(!a.isolate && !unsafe.test(path.relative(original, absolute).replaceAll('\\', '/')), bad);
    }
    // Reject even in-root aliases: a link into a sibling grant, a dangling
    // junction, an alternate short name or a multiply linked file is not exact.
    let cursor = root;
    for (const part of rel.split('/')) {
        cursor = path.join(cursor, part);
        const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
        if (!stat) break;
        check(!stat.isSymbolicLink() && !path.relative(cursor, fs.realpathSync.native(cursor)), bad);
        check(cursor === absolute ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(), bad);
    }
    if (candidate) {
        // Existing single files only. Pin replacement and in-place edits as well
        // as plan changes; a new version needs a new decision.
        const file = fs.lstatSync(absolute, { bigint: true });
        check(file.isFile() && file.nlink === 1n, bad);
        identity.push(
            ...[file.dev, file.ino, file.birthtimeNs, file.ctimeNs, file.mtimeNs, file.size].map(String),
        );
    }
    return { name: target.path, absolute, identity };
}

function files(s: Service, t: Task, a: Assignment, paths: string[], candidate?: string) {
    try {
        check(Array.isArray(paths) && paths.length > 0 && paths.length <= 12);
        const checked = paths.map(p => exactFile(s, t, a, p, false, candidate));
        check(checked.every((p, i) => !checked.slice(0, i).some(x => sameEntry(x.absolute, p.absolute))));
        return checked;
    } catch {
        throw Error(tr('scope.invalidFile'));
    }
}

// Compare actual workspaces, including extra folders shared by different projects.
// Missing leaves still conflict. Resolve a peer's existing symlink ancestors too.
function boundary(s: Service, t: Task, a: Assignment, p: string) {
    const target = taskPath(p, false, taskExtras(s, t));
    const root = target.extra ?? s.tasks.root(t, a);
    rootIdentity(root);
    inspectTarget(root, target, false);
    let dir = path.resolve(root, target.path);
    const tail: string[] = [];
    while (dir !== path.dirname(dir) && !fs.lstatSync(dir, { throwIfNoEntry: false })) {
        tail.unshift(path.basename(dir));
        dir = path.dirname(dir);
    }
    return path.join(fs.realpathSync.native(dir), ...tail);
}

// A writer can still touch its scope now or after an automatic resume: an active
// attempt, background work, a queued recovery or a never-started reservation.
// Finished, failed, stopped, explicitly stopped or reviewing rows are not active
// writers; a halted task also releases its rows so queued requests can move.
// A later continuation is rechecked by guard() before it may write again.
export function reservesWriteScope(s: Service, t: Task, b: Assignment) {
    if (b.permission === 'read' || b.doneBy) return false;
    const r = current(b);
    if (t.halted || r?.stopRequested) return false;
    if (r?.thread && (s.active.has(r.thread) || s.db.work[r.thread]?.some(runningWork))) return true;
    if (b.recovery && !b.recovery.stale) return true;
    if (!r) return true;
    if (r.status === 'running' || r.status === 'paused') return true;
    return r.status === 'stopped' && r.errorMsg?.code === 'scope.pending' && !r.stopRequested;
}

// A future writer cannot launch until the requester finishes (launch checks
// blockers). Only follow unstarted links: an old attempt may resume or already
// have satisfied its dependents. A malformed graph grants no exceptions.
function futureReservations(s: Service, t: Task, a: Assignment) {
    const future = new Set<Assignment>();
    const rows = new Map(t.assignments.map(b => [b.key, b]));
    if (rows.size !== t.assignments.length || new Set(t.assignments.map(b => b.id)).size !== rows.size)
        return future;
    const started = startedAssignments(t);
    const linked = new Set(t.scopeRequests?.filter(live).map(q => q.assignment));
    for (const th of s.db.state.threads) if (th.task === t.id && th.assignment) linked.add(th.assignment);
    const seen = new Set<Assignment>();
    const visiting = new Set<Assignment>();
    const visit = (b: Assignment): boolean => {
        if (seen.has(b)) return true;
        if (visiting.has(b) || b.task !== t.id) return false;
        visiting.add(b);
        let waits = false;
        for (const key of b.dependsOn) {
            const dep = rows.get(key);
            if (!dep || !visit(dep)) return false;
            if (dep === a || future.has(dep)) waits = true;
        }
        visiting.delete(b);
        seen.add(b);
        if (waits && !started.has(b.key) && !linked.has(b.id) && !b.worktree && !s.worktrees.isPreparing(b))
            future.add(b);
        return true;
    };
    if (!t.assignments.every(visit)) future.clear();
    return future;
}

function peers(
    s: Service,
    t: Task,
    a: Assignment,
    targets: string[],
    owner?: string,
    scheduledTogether?: (b: Assignment) => boolean,
    candidate = false,
) {
    // Once handed off, only the named owner's continued coverage matters.
    // There is no writable grant to recheck against every other workspace.
    const future = owner || candidate ? undefined : futureReservations(s, t, a);
    const conflicts: string[] = [],
        owners: string[] = [];
    const now = Date.now();
    for (const other of owner ? [t] : s.db.state.tasks) {
        if (other.phase !== 'active') continue;
        for (const b of other.assignments) {
            if (b === a || b.permission === 'read' || (owner && b.id !== owner)) continue;
            const turn = current(b);
            // A stop flag is intent, not proof that the writer drained.
            const draining =
                candidate && turn && (s.active.has(turn.thread) || s.db.work[turn.thread]?.some(runningWork));
            const busy = draining || reservesWriteScope(s, other, b);
            if (other === t && scheduledTogether?.(b)) continue;
            const project = s.db.state.projects.find(p => p.id === other.project);
            if (!project) continue;
            const root = s.tasks.root(other, b);
            const roots = [root, ...taskExtras(s, other)];
            if (!roots.some(dir => targets.some(p => intersects(dir, p)))) continue;
            try {
                const base = b.writeScope.map(p => boundary(s, other, b, p));
                const covers = base.length > 0 && targets.every(p => base.some(dir => inside(dir, p)));
                if (other === t && covers && (owner || (!done(b) && !b.doneBy))) owners.push(b.id);
                if (owner || !busy || (other === t && future?.has(b))) continue;
                const grants =
                    other.scopeRequests
                        ?.filter(
                            q =>
                                q.assignment === b.id &&
                                q.state === 'approved' &&
                                q.expiresAt > now &&
                                q.revision === scopeRevision(other),
                        )
                        .flatMap(q => q.paths) ?? [];
                const scopes = base.length
                    ? [...base, ...[...b.deliverables, ...grants].map(p => boundary(s, other, b, p))]
                    : roots;
                if (!targets.some(p => scopes.some(dir => intersects(dir, p)))) continue;
            } catch {
                if (owner || !busy) continue; // An unverifiable active writer is not clearance.
            }
            // A future reservation cannot be borrowed, even downstream of this row.
            if (candidate && (!turn || b.recovery)) throw new CandidateRefusal('reserved');
            conflicts.push(other === t ? b.key : other.title + ' · ' + b.key);
        }
    }
    return { conflicts, owners };
}

// Login restores the board's original scheduling, not a new grant. A later
// reservation in this same queue cannot overtake the earlier row. Once launched
// it is a writer again. Never apply this ordering to a scope request or MCP grant.
function loginOrder(s: Service, t: Task, a: Assignment, sameQueue: (b: Assignment) => boolean) {
    const plain = (x: Assignment) =>
        x.permission === 'ask' &&
        !x.writeScope.length &&
        !x.deliverables.length &&
        !x.isolate &&
        !x.worktree &&
        !t.scopeRequests?.some(q => q.assignment === x.id && live(q));
    const prior = current(a);
    return (b: Assignment) => {
        if (b.executionGrant || b.recovery?.command || s.worktrees.isPreparing(b)) return false;
        const r = current(b);
        if (!r && t.autoDispatch && sameQueue(b))
            return !!prior || !b.recovery || t.assignments.indexOf(a) < t.assignments.indexOf(b);
        // Two previously started retries can also be queued together. Use
        // advanceQueue's stable order, but never pass a live turn or lease.
        if (prior && r?.status === 'failed' && b.recovery && sameQueue(b))
            return (
                t.assignments.indexOf(a) < t.assignments.indexOf(b) &&
                !s.active.has(r.thread) &&
                !s.db.work[r.thread]?.some(runningWork) &&
                !t.scopeRequests?.some(q => q.assignment === b.id && live(q))
            );
        // Empty scopes are not read-only. Only restore parallel ask rows from
        // this approved board, with no concrete target, lease or background job.
        if (
            t.maxParallel < 2 ||
            r?.status !== 'running' ||
            !s.active.has(r.thread) ||
            s.db.work[r.thread]?.some(runningWork) ||
            !plain(a) ||
            !plain(b)
        )
            return false;
        // The peer must have been live at interruption or itself just resumed.
        // A cold login alone is not evidence of previous parallel work.
        if (prior) return r.startedAt <= (prior.endedAt ?? prior.startedAt);
        return (
            b.attempts.at(-2)?.failure?.reason === 'auth' ||
            t.assignments.some(x => {
                const interrupted = current(x);
                return (
                    interrupted?.status === 'failed' &&
                    interrupted.failure?.reason === 'auth' &&
                    r.startedAt <= (interrupted.endedAt ?? interrupted.startedAt) &&
                    plain(x) &&
                    sameQueue(x)
                );
            })
        );
    };
}

export function writeConflicts(
    s: Service,
    t: Task,
    a: Assignment,
    paths = a.writeScope,
    sameQueue?: (b: Assignment) => boolean,
) {
    if (a.permission === 'read') return [];
    try {
        const grants =
            t.scopeRequests
                ?.filter(q => q.assignment === a.id && q.state === 'approved' && q.expiresAt > Date.now())
                .flatMap(q => q.paths) ?? [];
        const targets = paths.length
            ? [...new Set([...paths, ...a.deliverables, ...grants])].map(p => boundary(s, t, a, p))
            : [s.tasks.root(t, a), ...taskExtras(s, t)];
        return peers(s, t, a, targets, undefined, sameQueue && loginOrder(s, t, a, sameQueue)).conflicts;
    } catch {
        return ['*'];
    }
}

function inspect(s: Service, th: Thread, paths: string[], owner?: string, candidate?: string) {
    const { t, a } = assignmentIdentity(s, th);
    check(
        s.collab.cfg.enabled &&
            !t.halted &&
            (owner || !a.recovery) &&
            !a.reviewsKey &&
            (owner || !done(a)) &&
            a.permission !== 'read' &&
            th.options.permission !== 'read' &&
            th.options.mode !== 'plan' &&
            th.workerAccess !== 'read' &&
            (!a.isolate || a.worktree?.state === 'active') &&
            a.writeScope.length,
        stale(),
    );
    if (candidate) check(paths.length === 1, tr('scope.invalidFile'));
    const checked = files(s, t, a, paths, candidate);
    const targets = checked.map(p => p.absolute);
    const existing = a.writeScope.map(p => boundary(s, t, a, p));
    check(
        targets.every(p => !existing.some(dir => possibleInside(dir, p))),
        tr('scope.invalidFile'),
    );
    return {
        paths: checked.map(p => p.name),
        binding: fingerprint(binding(s, t, a, th), JSON.stringify(checked)),
        ...(candidate && { candidate }),
        ...peers(s, t, a, targets, owner, undefined, !!candidate),
    };
}

function scopeResult(q: ScopeRequest, t: Task, s: Service) {
    return {
        request: q.id,
        attempt: q.attempt,
        revision: q.revision,
        reasonCode: scopeReason(q),
        ...(q.lastDecision && { lastDecision: q.lastDecision }),
        state: q.state,
        approved: q.state === 'approved',
        paths: scopePaths(q, t, s),
        expiresAt: q.expiresAt,
        conflictCount: q.conflicts.length,
        automatic: !!q.automatic,
        ...(q.withdrawnByWorker ? { withdrawn: true } : {}),
        dispatched: false,
    };
}

export class TaskScope {
    private sessions = new WeakMap<Run, { binding: string; attempt: Attempt }>();
    private refreshing = false;
    // A serialized record is evidence only. A replacement attempt or a new
    // service cannot resurrect it (including a same-thread continuation).
    private registrations = new WeakSet<NonNullable<Attempt['scopeCandidate']>>();

    // Read-only target for a declared output. Never issue a ticket, consume a
    // temporary grant or turn a saved grant into permission to run anything.
    declaredFile(t: Task, a: Assignment, name: string) {
        if (
            a.reviewsKey ||
            a.permission === 'read' ||
            a.worktree?.state === 'removed' ||
            a.deliverables.filter(p => p === name).length !== 1
        )
            return;
        const scratch = !!a.writeScope.length && fold(name).startsWith('.cache/');
        const target = exactFile(this.s, t, a, name, scratch);
        if (inScope(a, target.name)) return target;
    }

    private candidate(t: Task, a: Assignment, r: Attempt) {
        const record = r.scopeCandidate;
        if (!record || !this.registrations.has(record)) throw new CandidateRefusal('unregistered');
        check(
            !r.stopRequested &&
                record.turn === r.turns.at(-1) &&
                record.revision === scopeRevision(t) &&
                record.binding === candidateBinding(this.s, t, a, r, record.root),
            stale(),
        );
        return record.root;
    }
    constructor(private s: Service) {}
    private startWake(t: Task, q: ScopeRequest) {
        try {
            this.s.tasks.recovery.scopeWake(t, q);
        } catch {
            /* Notification is best effort; the inbox still holds the decision. */
        }
    }
    private cancelWake(t: Task, request: string) {
        try {
            this.s.tasks.recovery.cancelScopeWake(t, request);
        } catch {
            /* The request state and inbox remain authoritative. */
        }
    }
    // This is the last application-controlled file approval, not a sandbox for
    // commands or CLIs that write without requesting permission. Pin the same
    // request across the user dialog. No grant for moves, batches or aliases.
    private writeTicket(t: Task, a: Assignment, run: Run, paths: string[], incomplete: boolean) {
        try {
            const root = this.s.tasks.root(t, a);
            const files = paths.map(name => {
                const full = path.resolve(run.cwd, name);
                return { name, full, rel: path.relative(root, full).replaceAll('\\', '/') };
            });
            const scoped = candidateRoots(a).length > 0 || !!current(a)?.scopeCandidate;
            const involved = files.some(
                f => candidatePath.test(f.rel) || (!inside(root, f.full) && candidatePath.test(f.name)),
            );
            if (!involved && !scoped) return undefined;
            if (incomplete || !files.length || path.relative(root, run.cwd)) return false;
            const original = a.writeScope.map(p => boundary(this.s, t, a, p));
            const requested = new Set<string>();
            for (const { name, full, rel } of files) {
                if (/(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(name)) return false;
                const local = inside(root, full);
                const p = local ? rel : full.replaceAll('\\', '/');
                if (candidatePath.test(rel) && !local) return false;
                // Do not let another spelling of the candidate enter via an
                // ordinary project file, a short name, scratch or an extra root.
                const checked = exactFile(this.s, t, a, p, local && fold(rel).startsWith('.cache/'));
                if (original.some(dir => inside(dir, checked.absolute)) || this.scratch(t, a, p)) continue;
                requested.add(checked.name);
            }
            if (!requested.size) return undefined;
            if (!this.caller(run.thread) || this.s.active.get(run.thread.id) !== run) return false;
            if (this.refresh(t)) this.s.changed();
            if (!involved) return [...requested].every(p => this.authorized(t, a, p)) ? undefined : false;
            if (requested.size !== 1 || new Set(files.map(f => f.rel)).size !== 1) return false;
            const q = t.scopeRequests?.find(
                q =>
                    q.assignment === a.id &&
                    q.candidate &&
                    q.state === 'approved' &&
                    q.turn === run.localTurn &&
                    q.paths.length === 1 &&
                    requested.has(q.paths[0]),
            );
            return q && this.updated(t, q, Date.now()).state === 'approved' ? q.id : false;
        } catch {
            return false;
        }
    }

    started(t: Task, a: Assignment, run: Run) {
        if (a.writeScope.length)
            run.scopeWrite = (paths, incomplete) => this.writeTicket(t, a, run, paths, incomplete);
        for (const q of t.scopeRequests ?? []) {
            if (
                q.assignment === a.id &&
                q.state === 'approved' &&
                q.attempt === current(a)?.id &&
                q.thread === run.thread.id &&
                !q.candidate &&
                run.localTurn
            )
                q.turn = run.localTurn;
        }
        if (!a.writeScope.length || a.permission === 'read' || a.reviewsKey) return;
        try {
            this.sessions.set(run, { binding: binding(this.s, t, a, run.thread), attempt: current(a)! });
        } catch {
            /* No verified workspace, no tool. */
        }
    }
    caller(th: Thread) {
        const s = this.s,
            run = s.active.get(th.id);
        if (
            !run ||
            !this.sessions.has(run) ||
            !s.collab.cfg.enabled ||
            s.closing ||
            run.cancel ||
            run.n.ended ||
            !run.dispatching ||
            !run.localTurn ||
            run.thread !== th ||
            run.island.id !== th.island ||
            run.backgroundAuto ||
            run.compact ||
            run.options.permission === 'read' ||
            run.options.mode === 'plan' ||
            s.collab.coordinationTurns.has(run) ||
            s.db.work[th.id]?.some(w => w.type === 'subagent' && runningWork(w))
        )
            return;
        try {
            const { t, a, r } = assignmentIdentity(s, th);
            if (
                t.halted ||
                a.recovery ||
                r.status !== 'running' ||
                r.stopRequested ||
                r.turns.at(-1) !== run.localTurn ||
                th.workerAccess === 'read' ||
                th.options.permission === 'read' ||
                th.options.mode === 'plan' ||
                this.sessions.get(run)?.attempt !== r ||
                this.sessions.get(run)?.binding !== binding(s, t, a, th)
            )
                return;
            return { task: t.id, assignment: a.id, attempt: r.id, revision: scopeRevision(t) };
        } catch {
            return;
        }
    }

    // Single synchronous commit; board commands and model requests cannot race
    // across a dialog, an await or a failed save.
    private commit(t: Task, rows: ScopeRequest[], publish = true) {
        const previous = t.scopeRequests,
            issues = t.issues;
        t.scopeRequests = rows;
        try {
            linkScope(t, previous ?? [], rows);
            this.s.db.save();
        } catch (error) {
            if (issues) t.issues = issues;
            else delete t.issues;
            if (previous) t.scopeRequests = previous;
            else delete t.scopeRequests;
            throw error;
        }
        if (publish) this.s.changed();
    }

    request(th: Thread, input: Request) {
        validate('coopland_request_scope', input);
        const actor = this.caller(th);
        check(
            actor && Object.entries(actor).every(([k, v]) => input[k as keyof Request] === v),
            'No current assignment or stale revision',
        );
        const { t, a, r } = assignmentIdentity(this.s, th);
        const { reason, requestId, minutes, paths } = input;
        const result = (q: ScopeRequest) => scopeResult(q, t, this.s);
        check(publicText(reason) === reason && publicText(requestId) === requestId, 'Remove private data');
        const key = fingerprint(th.id, requestId);
        const digest = fingerprint(key, JSON.stringify([actor, paths, reason, minutes]));
        if (this.refresh(t)) this.s.changed();
        const rows = t.scopeRequests ?? [];
        const prior = rows.find(q => q.key === key);
        if (prior) {
            check(prior.digest === digest, 'Request ID already used');
            if (input.withdraw) {
                check(
                    prior.assignment === a.id &&
                        prior.thread === th.id &&
                        prior.attempt === r.id &&
                        prior.turn === r.turns.at(-1),
                    stale(),
                );
                if (prior.withdrawnByWorker && prior.state === 'revoked') return result(prior);
                check(prior.state === 'pending', stale());
                const next: ScopeRequest = {
                    ...prior,
                    state: 'revoked',
                    withdrawnByWorker: true,
                    lastDecision: { action: 'withdraw', at: Date.now() },
                };
                this.commit(
                    t,
                    rows.map(q => (q === prior ? next : q)),
                );
                this.cancelWake(t, prior.id);
                return result(next);
            }
            return result(prior);
        }
        check(!input.withdraw, stale());
        const candidateRequest = paths.some(
            p => candidatePath.test(p) || (r.scopeCandidate && /(?:^|[\\/])\.cache[\\/]/i.test(p)),
        );
        const now = Date.now();
        const expiresAt = now + minutes * 60000;
        const receipt = {
            id: uuid(),
            assignment: a.id,
            attempt: r.id,
            thread: th.id,
            turn: r.turns.at(-1)!,
            revision: actor.revision,
            createdAt: now,
            expiresAt,
            key,
            digest,
        };
        let info: ReturnType<typeof inspect>;
        try {
            info = inspect(
                this.s,
                th,
                paths,
                undefined,
                candidateRequest ? this.candidate(t, a, r) : undefined,
            );
        } catch (error) {
            if (!candidateRequest) throw error;
            // Make failed intake visible without keeping raw filenames, reasons,
            // filesystem errors or a row that could be approved or wake a worker.
            check(rows.length < 512, 'Request limit reached');
            const denied: ScopeRequest = {
                ...receipt,
                state: 'invalid',
                binding: '',
                paths: [],
                reason: '',
                conflicts: [],
                owners: [],
                refusal: error instanceof CandidateRefusal ? error.code : 'unsafe',
            };
            this.commit(t, [...rows, denied]);
            return result(denied);
        }
        check(
            rows.length < 512 && !rows.some(q => q.assignment === a.id && q.state === 'pending'),
            'Resolve the previous request first',
        );
        const policy = rows.find(q => q.assignment === a.id && q.state === 'preauthorized');
        const automatic =
            !info.candidate &&
            !!policy &&
            policy.expiresAt >= expiresAt &&
            info.paths.every(p => policy.paths.includes(p)) &&
            !info.conflicts.length;
        // Once the user must decide a request, an older preauthorization
        // must not override a later denial by retrying with a shorter TTL.
        const root = this.s.tasks.root(t, a);
        const overlaps = (q: ScopeRequest) =>
            info.paths.some(p => q.paths.some(x => sameEntry(path.resolve(root, x), path.resolve(root, p))));
        const consume = policy && overlaps(policy);
        check(
            !rows.some(q => q.assignment === a.id && q.state === 'approved' && overlaps(q)),
            tr('scope.invalidFile'),
        );
        const q: ScopeRequest = {
            ...info,
            ...receipt,
            reason,
            state: automatic ? 'approved' : 'pending',
            automatic,
        };
        this.commit(t, [
            ...rows.map(x =>
                consume && x === policy
                    ? { ...x, state: automatic ? ('used' as const) : ('revoked' as const) }
                    : x,
            ),
            q,
        ]);
        const created = t.scopeRequests!.at(-1)!;
        if (created.state === 'pending') this.startWake(t, created);
        return result(created);
    }

    command(t: Task, c: ScopeCommand, settle?: () => boolean) {
        const s = this.s;
        const keys = [
            'op',
            'task',
            'revision',
            'assignment',
            'action',
            ...(c.action === 'registerCandidate'
                ? ['attempt', 'turn', 'root']
                : c.action === 'preauthorize'
                  ? ['attempt', 'turn', 'paths']
                  : c.action === 'forward'
                    ? ['request', 'owner']
                    : ['request']),
        ];
        check(
            !s.closing &&
                c.revision === (t.planRevision ?? 0) &&
                Object.keys(c).every(k => keys.includes(k)) &&
                keys.every(k => Object.hasOwn(c, k)),
            stale(),
        );
        if (this.refresh(t)) s.changed();
        const rows = t.scopeRequests ?? [];
        const a = s.tasks.assignment(t, c.assignment);
        const r = current(a);
        if (c.action === 'registerCandidate') {
            const actor = r && this.caller(s.thread(r.thread));
            check(
                r &&
                    actor &&
                    actor.task === t.id &&
                    actor.assignment === a.id &&
                    actor.attempt === c.attempt &&
                    r.id === c.attempt &&
                    r.turns.at(-1) === c.turn &&
                    actor.revision === c.revision &&
                    r.scopeCandidate?.turn !== c.turn &&
                    !rows.some(q => q.assignment === a.id && live(q)),
                stale(),
            );
            let signature: string;
            try {
                signature = candidateBinding(s, t, a, r, c.root);
            } catch {
                throw Error(tr('scope.invalidFile'));
            }
            const previous = r.scopeCandidate;
            const record = { root: c.root, turn: c.turn, revision: c.revision, binding: signature };
            r.scopeCandidate = record;
            try {
                s.db.save();
            } catch (error) {
                r.scopeCandidate = previous;
                throw error;
            }
            this.registrations.add(record);
            s.changed();
            return;
        }
        if (c.action === 'preauthorize') {
            check(
                r &&
                    r.id === c.attempt &&
                    r.turns.at(-1) === c.turn &&
                    r.status === 'running' &&
                    !r.stopRequested &&
                    rows.length < 512 &&
                    !rows.some(q => q.assignment === a.id && live(q)),
                stale(),
            );
            const th = s.thread(r.thread);
            check(this.caller(th), stale());
            const info = inspect(s, th, c.paths);
            check(!info.conflicts.length, tr('scope.conflict'));
            const now = Date.now();
            this.commit(t, [
                ...rows,
                {
                    ...info,
                    id: uuid(),
                    assignment: a.id,
                    attempt: r.id,
                    thread: r.thread,
                    turn: c.turn,
                    state: 'preauthorized',
                    revision: scopeRevision(t),
                    reason: '',
                    createdAt: now,
                    expiresAt: now + 3600000,
                },
            ]);
            return;
        }
        const q = rows.find(q => q.id === c.request && q.assignment === a.id);
        check(q && live(q) && q.expiresAt > Date.now() && q.revision === scopeRevision(t), stale());
        const next = { ...q };
        if (c.action === 'revoke') {
            check(q.state !== 'pending', stale());
            next.state = 'revoked';
        } else {
            check(q.state === 'pending', stale());
            if (c.action === 'reject') next.state = 'rejected';
            else if (c.action === 'forward') {
                check(q.owners.includes(c.owner), stale());
                next.state = 'forwarded';
                next.owner = c.owner;
            } else {
                check(c.action === 'approve' && !q.conflicts.length, tr('scope.conflict'));
                next.state = 'approved';
            }
        }
        next.lastDecision = { action: c.action, at: Date.now() };
        // Save the board decision first. Delay publishing a handoff until the
        // original result has had a chance to settle, to avoid a false alert.
        const reconcile = c.action === 'forward' && settle;
        this.commit(
            t,
            rows.map(x => (x === q ? next : x)),
            !reconcile,
        );
        this.cancelWake(t, q.id);
        if (t.scopeRequests?.includes(next)) this.notify(t, next);
        if (reconcile && !reconcile()) this.s.changed();
    }

    private notify(t: Task, q: ScopeRequest) {
        // Never send(), wake or queue a turn. Re-reading the receipt also works
        // for providers without mid-turn updates.
        const notify = (thread: string, turn: string, note: string) => {
            const run = this.s.active.get(thread);
            if (
                run?.localTurn === turn &&
                !run.n.ended &&
                !run.cancel &&
                this.s.pool.get(this.s.key(run.thread))?.steer
            )
                void this.s.steer(thread, turn, note).catch(() => {});
        };
        const note = '[coopland:scope] ' + scopeNote(q, t, this.s);
        notify(q.thread, q.turn, note);
        if (q.owner) {
            const owner = t.assignments.find(a => a.id === q.owner);
            const r = owner && current(owner);
            const th = r && this.s.db.state.threads.find(th => th.id === r.thread);
            if (
                r?.status === 'running' &&
                r.turns.length &&
                th &&
                th.assignment === q.owner &&
                th.task === t.id &&
                th.project === t.project &&
                th.island === owner?.island &&
                !th.relayTo
            )
                notify(r.thread, r.turns.at(-1)!, note);
        }
    }

    private updated(t: Task, q: ScopeRequest, now: number): ScopeRequest {
        if (!live(q)) return q;
        if (q.expiresAt <= now || now < q.createdAt)
            return {
                ...q,
                state: 'expired',
                ...((q.state === 'pending' || q.state === 'forwarded') && { unresolvedAtExpiry: true }),
            };
        try {
            const th = this.s.thread(q.thread);
            const { t: task, a, r } = assignmentIdentity(this.s, th);
            check(
                task === t &&
                    a.id === q.assignment &&
                    r.id === q.attempt &&
                    q.revision === scopeRevision(t) &&
                    (q.state === 'approved' || q.state === 'forwarded' || r.turns.at(-1) === q.turn),
            );
            // Forwarding is a note for the owner, not a grant to the requester.
            // It must survive the requester finishing before that owner starts.
            check(q.state !== 'forwarded' || q.owner);
            const candidate = q.candidate ? this.candidate(t, a, r) : undefined;
            if (candidate)
                check(
                    candidate === q.candidate &&
                        q.turn === r.turns.at(-1) &&
                        !q.automatic &&
                        q.state !== 'preauthorized' &&
                        !!q.key &&
                        (q.state !== 'approved' || q.lastDecision?.action === 'approve'),
                );
            const info = inspect(
                this.s,
                th,
                q.paths,
                q.state === 'forwarded' ? q.owner : undefined,
                candidate,
            );
            check(info.binding === q.binding && (!q.owner || info.owners.includes(q.owner)));
            if (q.state === 'approved') check(!info.conflicts.length);
            if (JSON.stringify([q.conflicts, q.owners]) !== JSON.stringify([info.conflicts, info.owners]))
                return { ...q, ...info };
            return q;
        } catch {
            return { ...q, state: 'invalid' };
        }
    }

    refresh(t: Task, now = Date.now()) {
        const rows = t.scopeRequests;
        if (!rows?.some(live)) return false;
        const next = rows.map(q => this.updated(t, q, now));
        if (next.every((q, i) => q === rows[i])) return false;
        t.scopeRequests = next;
        try {
            this.s.db.save();
        } catch (error) {
            t.scopeRequests = rows;
            throw error;
        }
        for (const [i, q] of next.entries()) {
            if (rows[i].state === 'approved' && q.state !== 'approved') this.notify(t, q);
            if (rows[i].state === 'pending' && q.state !== 'pending') this.cancelWake(t, q.id);
        }
        for (const q of next) {
            if (q.state !== 'pending') continue;
            const a = t.assignments.find(x => x.id === q.assignment);
            if (!a || !pendingScope(t, a, now)) this.cancelWake(t, q.id);
        }
        return true;
    }
    snapshot(t: Task) {
        return t.scopeRequests?.map(q => this.updated(t, q, Date.now()));
    }
    // The last actual request (not a preauthorization) owns the wait. A prior
    // handoff must never settle a different request on the same turn.
    lastRequest(t: Task, a: Assignment, r: Attempt) {
        const turn = r.turns.at(-1);
        const rows = t.scopeRequests ?? [];
        for (let i = rows.length - 1; i >= 0; i--) {
            const x = rows[i];
            if (
                x.assignment === a.id &&
                x.attempt === r.id &&
                x.thread === r.thread &&
                x.turn === turn &&
                !x.refusal &&
                x.key
            )
                return x;
        }
    }

    // A stopped attempt alone says nothing about delivery. Require both the
    // engine's wait marker and the final provider event for this exact turn.
    endedWait(t: Task, a: Assignment, queued?: import('../shared/task-recovery').RecoveryIntent) {
        const r = current(a);
        const turn = r?.turns.at(-1);
        if (
            !r ||
            !turn ||
            r.status !== 'stopped' ||
            r.errorMsg?.code !== 'scope.pending' ||
            r.failure ||
            r.stopRequested ||
            r.verify ||
            !r.endedAt ||
            a.doneBy ||
            (a.recovery && (!a.recovery.command || a.recovery.row !== queued)) ||
            a.reviewsKey ||
            t.phase !== 'active' ||
            t.halted
        )
            return;
        const q = this.lastRequest(t, a, r);
        if (!q || q.revision !== scopeRevision(t) || (r.scopeWait && r.scopeWait.request !== q.id)) return;
        const log = this.s.db.logs[r.thread] ?? [];
        let end, start;
        for (let i = log.length - 1; i >= 0; i--) {
            const e = log[i];
            if (e.kind === 'error' && e.turnId === turn && !e.data.willRetry) return;
            if (e.kind !== 'turn.started' && e.kind !== 'turn.ended') continue;
            if (e.threadId !== r.thread || e.turnId !== turn) return;
            if (e.kind === 'turn.started') {
                start = e;
                break;
            }
            if (end) return;
            end = e;
        }
        if (
            !start ||
            !end ||
            !(
                r.startedAt <= start.at &&
                start.at <= q.createdAt &&
                q.createdAt <= end.at &&
                end.at <= r.endedAt
            ) ||
            end.data.status !== 'completed' ||
            end.data.failure ||
            end.data.reason === 'budget' ||
            this.s
                .work(r.thread)
                .some(
                    w =>
                        r.turns.includes(w.turnId) &&
                        (runningWork(w) ||
                            w.status === 'lost' ||
                            w.status === 'unknown' ||
                            (w.background && w.status !== 'completed')),
                )
        )
            return;
        const th = this.s.db.state.threads.find(x => x.id === r.thread);
        if (!th || th.assignment !== a.id || th.task !== t.id || th.project !== t.project || th.relayTo)
            return;
        return { r, turn, th, start: start.at, end: end.at, request: this.updated(t, q, Date.now()) };
    }
    refreshAll() {
        if (this.refreshing) return false;
        this.refreshing = true;
        try {
            let changed = false;
            for (const t of this.s.db.state.tasks) {
                if (this.refresh(t)) changed = true;
                if (t.issues?.length && this.s.tasks.refreshIssues(t)) changed = true;
            }
            try {
                const recovery = this.s.tasks.recovery;
                recovery.flushScopeWakes();
                recovery.flushConflictWaiters();
            } catch {
                /* Recovery is optional while the service is closing. */
            }
            return changed;
        } finally {
            this.refreshing = false;
        }
    }

    // A user continuation on the same thread can use the remaining lease.
    // Never transfer it to a new route, redispatch or relay.
    carry(t: Task, a: Assignment, next: Attempt) {
        if (!t.scopeRequests) return;
        for (const q of t.scopeRequests) {
            if (
                q.assignment === a.id &&
                q.attempt === current(a)?.id &&
                q.thread === next.thread &&
                !q.candidate &&
                (next.kind === 'continue' || next.kind === 'resume') &&
                q.state === 'approved'
            ) {
                q.attempt = next.id;
            }
        }
    }

    // Recheck between allocating the run and actually sending the prompt.
    guard(t: Task, a: Assignment) {
        const grants = t.scopeRequests?.filter(q => q.assignment === a.id && q.state === 'approved');
        if (a.permission === 'read') return;
        const watched =
            !!grants?.length ||
            this.s.db.state.tasks.some(x => x.scopeRequests?.some(q => q.state === 'approved'));
        if (!watched) return;
        return () => {
            for (const x of this.s.db.state.tasks) if (x.scopeRequests?.some(live)) this.refresh(x);
            check(
                (grants ?? []).every(
                    q => t.scopeRequests?.includes(q) && q.state === 'approved' && q.expiresAt > Date.now(),
                ),
                stale(),
            );
            const targets = (paths: string[]) =>
                paths.length
                    ? paths.map(p => boundary(this.s, t, a, p))
                    : [this.s.tasks.root(t, a), ...taskExtras(this.s, t)];
            if (grants?.length) {
                const wanted = [...new Set(grants.flatMap(q => q.paths))];
                check(!peers(this.s, t, a, targets(wanted)).conflicts.length, tr('scope.conflict'));
            }
            const own = targets(a.writeScope);
            const blockedByGrant = (owner: Task, b: Assignment) => {
                if (b === a || b.permission === 'read' || !reservesWriteScope(this.s, owner, b)) return false;
                const granted =
                    owner.scopeRequests
                        ?.filter(
                            q =>
                                q.assignment === b.id &&
                                q.state === 'approved' &&
                                q.expiresAt > Date.now() &&
                                q.revision === scopeRevision(owner),
                        )
                        .flatMap(q => q.paths.map(p => boundary(this.s, owner, b, p))) ?? [];
                return granted.some(dir => own.some(p => intersects(dir, p)));
            };
            for (const other of this.s.db.state.tasks) {
                if (other.phase !== 'active') continue;
                check(!other.assignments.some(b => blockedByGrant(other, b)), tr('scope.conflict'));
            }
        };
    }

    // Retain evidence, not a directory exemption. The same path outside a
    // grant is not retrospectively cleared when a worker asks for it later.
    observe(th: Thread, turn: string, data: Record<string, any>, finished = false) {
        const t = this.s.db.state.tasks.find(x => x.id === th.task);
        const a = t?.assignments.find(x => x.id === th.assignment);
        const r = a && current(a);
        if (!t || !a || !r || !a.writeScope.length || r.thread !== th.id || !r.turns.includes(turn)) return;
        // A successful edit changes the file version. Attribute only that tool
        // event to the decision already sent; never reuse it on another edit.
        const run = this.s.active.get(th.id);
        const decisions =
            run?.localTurn === turn && data.type === 'fileChange' ? run.scopeFileDecisions : undefined;
        const request = decisions?.get(data.id);
        if (finished) decisions?.delete(data.id);
        const sent =
            request &&
            t.scopeRequests?.find(
                q =>
                    q.id === request &&
                    q.assignment === a.id &&
                    q.attempt === r.id &&
                    q.turn === turn &&
                    q.candidate,
            );
        const names = data.fullPaths ?? data.relativePaths;
        const paths = [
            ...(Array.isArray(names) ? names : []),
            ...(Array.isArray(data.preview?.files)
                ? data.preview.files.flatMap((f: { path: string; movePath?: string }) => [
                      f?.path,
                      f?.movePath,
                  ])
                : []),
        ];
        if (!paths.length) return;
        const root = this.s.tasks.root(t, a);
        for (const name of paths) {
            if (typeof name !== 'string') continue;
            const absolute = path.resolve(root, name);
            const p = (inside(root, absolute) ? path.relative(root, absolute) : absolute).replaceAll(
                '\\',
                '/',
            );
            if (!(sent && sent.paths[0] === p) && !this.scratch(t, a, p) && !this.authorized(t, a, p)) {
                // A later out-of-scope edit to the same file must remain visible.
                if (r.scopeWrites?.includes(p)) r.scopeWrites = r.scopeWrites.filter(x => x !== p);
                continue;
            }
            const seen = (r.scopeWrites ??= []);
            if (seen.length < 512 && !seen.includes(p)) seen.push(p);
        }
    }
    private authorized(t: Task, a: Assignment, p: string) {
        return t.scopeRequests?.some(
            q =>
                q.assignment === a.id &&
                q.state === 'approved' &&
                q.paths.some(x => fold(x) === fold(p)) &&
                this.updated(t, q, Date.now()).state === 'approved',
        );
    }
    private scratch(t: Task, a: Assignment, p: string) {
        const tag = a.key.toLowerCase();
        if (!fold(p).startsWith('.cache/')) return false;
        // Some rounds prefix the key with a release name. Require the exact,
        // board-approved report stem as well; never derive a tag from prose.
        if (candidatePath.test(p)) return false;
        const folder = p.split('/')[1];
        const report =
            folder &&
            folder.toLowerCase().endsWith('-' + tag) &&
            a.writeScope.some(x => fold(x) === fold('docs/reports/' + folder + '.md'));
        if (
            !/^[a-z0-9][a-z0-9_-]*$/.test(tag) ||
            !folder ||
            !/^[a-z0-9][a-z0-9_-]*$/i.test(folder) ||
            p.split('/').length < 3 ||
            (!report && fold(folder) !== fold(tag)) ||
            ['test', 'dev', 'e2e', 'vite', 'electron'].includes(tag) ||
            a.permission === 'read'
        )
            return false;
        if (
            this.s.db.state.tasks.some(
                other =>
                    other.project === t.project &&
                    other.phase === 'active' &&
                    other.assignments.some(
                        b =>
                            b !== a &&
                            (b.key.toLowerCase() === tag || b.key.toLowerCase() === folder.toLowerCase()) &&
                            !done(b) &&
                            this.s.tasks.root(other, b) === this.s.tasks.root(t, a),
                    ),
            )
        )
            return false;
        try {
            exactFile(this.s, t, a, p, true);
            return true;
        } catch {
            return false;
        }
    }
    // Diagnostics consumes a read-only projection. Do not put temporary files
    // into the plan, edit history, delegation scopes or delivery checklist.
    diagnostic(t: Task): Task {
        const scopeRequests = this.snapshot(t);
        return {
            ...t,
            scopeRequests,
            assignments: t.assignments.map(a => {
                if (!a.writeScope.length) return a;
                const r = current(a);
                const extra = new Set(
                    r?.scopeWrites?.filter(p => {
                        if (fold(p).startsWith('.cache/') && !candidatePath.test(p))
                            return this.scratch(t, a, p);
                        try {
                            const historical = scopeRequests?.find(
                                q =>
                                    q.assignment === a.id &&
                                    q.attempt === r.id &&
                                    q.candidate &&
                                    q.paths[0] === p,
                            );
                            exactFile(this.s, t, a, p, false, historical?.candidate);
                            return true;
                        } catch {
                            return false;
                        }
                    }),
                );
                for (const q of scopeRequests ?? []) {
                    if (q.assignment === a.id && q.state === 'approved')
                        for (const p of q.paths) extra.add(p);
                }
                return extra.size ? { ...a, writeScope: [...a.writeScope, ...extra] } : a;
            }),
        };
    }
}

function scopeNote(q: ScopeRequest, t: Task, s?: Service) {
    return [
        tr('scope.title'),
        q.id,
        tr('scope.' + q.state),
        scopeReason(q),
        JSON.stringify(scopePaths(q, t, s)),
        new Date(q.expiresAt).toISOString(),
        q.state === 'forwarded' && JSON.stringify(q.reason),
    ]
        .filter(Boolean)
        .join(' · ');
}

export function scopeNotes(t: Task, a: Assignment, move = false, s?: Service) {
    return (t.scopeRequests ?? [])
        .filter(
            q =>
                !move &&
                !t.issues?.some(
                    i =>
                        i.request === q.id &&
                        (i.state === 'pending' || i.state === 'closed' || i.owner !== q.owner),
                ) &&
                ((q.assignment === a.id &&
                    ((q.state === 'approved' && !q.candidate) ||
                        (q.attempt === current(a)?.id &&
                            (q.state === 'forwarded' || q.state === 'rejected')))) ||
                    (q.owner === a.id && q.state === 'forwarded')) &&
                q.expiresAt > Date.now(),
        )
        .map(q => scopeNote(q, t, s))
        .join('\n');
}
