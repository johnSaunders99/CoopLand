import { effortChoices } from './agents';
import { counted } from './i18n';
import { tr, t as translate, type Msg, type Lang, msg, concat, MessageError, errorValue } from './i18n';
import { validCap } from './quota';
import { finalVerify, verifyOk, type Verification } from './verify';
import { efforts, type Event, type Island, type Options, type Permission, type Thread } from './types';
export interface Input {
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
export interface Attempt {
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
    id: string;
    task: string;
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
export interface Task {
    budget?: number | null;
    id: string;
    project: string;
    title: string;
    goal: string;
    coordinator?: {
        island: string;
        thread?: string;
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
        problemsMsg?: Msg[];
    };
    assignments: Assignment[];
    draftTurn?: string;
    // The coordinator turn whose later plan was last taken into a next round or set aside, so it is offered once.
    nextFrom?: string;
    reportTurn?: string;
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
export type Action = 'dispatch' | 'stop' | 'continue' | 'revise' | 'redispatch' | 'pass' | 'override';
export type Command =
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
          task: string;
          assignments: Input[];
          // edit only: the coordinator turn whose plan this next round came from (see planTurn).
          from?: string;
      }
    | {
          // The coordinator's later plan is not wanted: it is not offered again.
          op: 'skipPlan';
          task: string;
          turn: string;
      }
    | {
          op: 'plan' | 'repair' | 'approve' | 'report' | 'delete' | 'halt' | 'unhalt';
          task: string;
      }
    | {
          op: 'budget';
          task: string;
          assignment?: string;
          cap: number | null;
      }
    | {
          op: 'action';
          task: string;
          assignment: string;
          action: Action;
          message?: string;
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
// The coordinator's latest finished turn whose reply holds a plan (a json block with assignments): after the first
// round, a plan given in its conversation can open the task's next round.
export function planTurn(events: readonly Event[]): { turn: string; text: string } | undefined {
    const text = new Map<string, string>(),
        done = new Set<string>();
    for (const e of events) {
        if (!e.turnId) continue;
        if (e.kind === 'turn.ended' && e.data.status === 'completed') done.add(e.turnId);
        if (e.kind === 'message.done' && e.data.role === 'assistant' && !e.data.parent)
            text.set(
                e.turnId,
                (text.has(e.turnId) ? text.get(e.turnId)! + '\n\n' : '') + String(e.data.text ?? ''),
            );
    }
    let found: { turn: string; text: string } | undefined;
    for (const [turn, body] of text)
        if (done.has(turn) && /```json[\s\S]*?"assignments"[\s\S]*?```/i.test(body))
            found = { turn, text: body };
    return found;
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
export function cleanPath(s: string, file = false): string {
    if (typeof s !== 'string' || !s.trim() || s !== s.trim())
        throw new MessageError(msg('plan.pathCannotBeEmptyOrHaveSurrounding'));
    const p = s.replace(/\\/g, '/');
    if (/[?*\[\]]/.test(p)) throw new MessageError(msg('plan.wildcardsNotSupported'));
    if (p.startsWith('/') || /[:<>"|\x00-\x1f]/.test(p))
        throw new MessageError(msg('plan.useAProjectRelativePath'));
    const parts: string[] = [];
    for (const bit of p.split('/')) {
        if (!bit || bit === '.') continue;
        if (bit === '..') {
            if (!parts.pop()) throw new MessageError(msg('plan.pathCannotEscapeTheProject'));
            continue;
        }
        if (/[. ]$/.test(bit) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(bit))
            throw new MessageError(msg('plan.unsupportedPathName'));
        parts.push(bit);
    }
    if (!parts.length || (file && p.endsWith('/')))
        throw new MessageError(msg(file ? 'plan.expected.file' : 'plan.expected.item'));
    return parts.join('/') + (p.endsWith('/') ? '/' : '');
}
type PlanIsland = string | Pick<Island, 'id' | 'provider' | 'preset'>;
export function validate(xs: Input[], islands: PlanIsland[]): Msg[] {
    const errors: Msg[] = [];
    if (!Array.isArray(xs) || xs.length > 128) return [msg('plan.invalidListOrMoreThan128Assignments')];
    const graph = new Map<string, string[]>();
    for (const [ix, a] of xs.entries()) {
        const k = a?.key || counted('plan.row', ix + 1);
        const err = (s: Msg) => errors.push(concat(k, msg('punct.colon'), s));
        if (!a || typeof a !== 'object') {
            err(msg('plan.invalidFormat'));
            continue;
        }
        if (![a.key, a.title, a.brief].every(s => typeof s === 'string' && !!s.trim() && s.length <= 32000))
            err(msg('plan.keyTitleAndBriefMustBeNonempty'));
        if (graph.has(a.key)) err(msg('plan.duplicateKey'));
        const target = islands.find(i => (typeof i === 'string' ? i : i.id) === a.island);
        if (!target) err(msg('plan.specifiedIslandNotFound'));
        if (
            (a.effort !== '' &&
                !(
                    target && typeof target !== 'string' && target.provider === 'acp'
                        ? effortChoices(target)
                        : [...efforts, 'minimal', 'none']
                ).includes(a.effort)) ||
            !['read', 'ask', 'full'].includes(a.permission) ||
            !['auto', 'review'].includes(a.gate)
        )
            err(msg('plan.invalidEffortPermissionsOrReviewMethod'));
        if (a.budget !== undefined && !validCap(a.budget)) err(msg('plan.invalidAssignmentLimit'));
        if (a.isolate !== undefined && typeof a.isolate !== 'boolean') err(msg('worktree.invalid'));
        if (a.model !== undefined && (typeof a.model !== 'string' || a.model.length > 150))
            err(msg('plan.invalidModel'));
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
                        cleanPath(p, f === 'deliverables');
                    } catch (e) {
                        err(concat(p, msg('punct.colon'), errorValue(e)));
                    }
        }
        graph.set(a.key, Array.isArray(a.dependsOn) ? a.dependsOn : []);
    }
    const seen = new Set<string>(),
        stack = new Set<string>();
    function visit(k: string) {
        if (stack.has(k)) {
            errors.push(concat(msg('plan.dependencyCycle'), k));
            return;
        }
        if (seen.has(k)) return;
        seen.add(k);
        stack.add(k);
        for (const d of graph.get(k) || [])
            if (!graph.has(d)) errors.push(msg('plan.missingDependency', { assignment: k, key: d }));
            else visit(d);
        stack.delete(k);
    }
    for (const k of graph.keys()) visit(k);
    return errors;
}
export function parsePlan(raw: string, islands: PlanIsland[]) {
    try {
        const m = [...raw.matchAll(/```json\s*([\s\S]*?)```/gi)].at(-1);
        if (!m) return { assignments: [], raw, problems: [msg('plan.jsonBlockNotFound')] };
        const xs = JSON.parse(m[1]).assignments;
        if (!Array.isArray(xs) || !xs.every(x => x && typeof x === 'object')) throw Error();
        const problems = xs.length ? validate(xs, islands) : [msg('plan.draftHasNoAssignments')];
        // Keep valid fields editable even when the model returns malformed values.
        const assignments = xs.slice(0, 128).map(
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
        for (const [i, a] of assignments.entries()) if (validCap(xs[i].budget)) a.budget = xs[i].budget;
        return { assignments, raw, problems };
    } catch {
        return { assignments: [], raw, problems: [msg('plan.invalidJsonOrAssignmentList')] };
    }
}
const norm = (p: string) => cleanPath(p).replace(/\/$/, '').toLowerCase();
export function covers(a: string, b: string) {
    try {
        const x = norm(a),
            y = norm(b);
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
export function warnings(xs: Input[], a: Input) {
    const before = (x: Input, k: string, seen = new Set<Input>()): boolean => {
        if (seen.has(x)) return false;
        seen.add(x);
        return x.dependsOn.some(d => d === k || xs.some(y => y.key === d && before(y, k, seen)));
    };
    return xs
        .filter(b => b !== a && !before(a, b.key) && !before(b, a.key))
        .flatMap(b => overlaps(a, b).map(p => msg('warning.overlap', { other: b.key, path: p })));
}
export const current = (a: Assignment) => a.attempts.at(-1);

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
export const done = (a: Assignment) =>
    !!a.doneBy || (a.gate === 'auto' && current(a)?.status === 'completed' && verifyOk(current(a)?.verify));
// Completed, with the project verification still queued or running.
export const verifying = (a: Assignment) => {
    const r = current(a);
    return r?.status === 'completed' && !!r.verify && !finalVerify(r.verify.status);
};
// A dependency in its own worktree counts once its change is merged (or the worktree removed): until then the files are not here.
export const blockers = (t: Task, a: Assignment) =>
    a.dependsOn.filter(
        k => !t.assignments.some(x => x.key === k && done(x) && x.worktree?.state !== 'active'),
    );
export function status(t: Task, a: Assignment) {
    if (t.phase === 'draft') return 'draft';
    if (done(a)) return 'done';
    if (verifying(a)) return 'verifying';
    const s = current(a)?.status;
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
    JSON.stringify(t.assignments.map(a => [a.id, current(a)?.id, status(t, a)]));
// The coordinator summarizes on its own only when every assignment is done. An assignment you stopped,
// or one that failed, waits for your choice: continue it, or ask for a summary of what is there.
export const allDone = (t: Task) =>
    t.assignments.length > 0 && t.assignments.every(a => status(t, a) === 'done');
// The stored summary value starts with the statuses it covered (the engine appends deliverable times).
export const reported = (t: Task) =>
    !!t.reportedSignature &&
    (t.reportedSignature === signature(t) || t.reportedSignature.startsWith(signature(t) + '\n'));

const statusKeys: Record<string, string> = {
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
    return (
        translate(lang, statusKeys[code]) +
        (code === 'blocked' ? blockers(t, a).join(translate(lang, 'punct.list')) : '')
    );
}
