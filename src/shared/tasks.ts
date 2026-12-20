import { effortName, effortChoices } from './agents';
import { counted, languages, say } from './i18n';
import { tr, t as translate, type Msg, type Lang, msg, concat, MessageError, errorValue } from './i18n';
import { validCap } from './quota';
import { finalVerify, verifyOk, type Verification } from './verify';
import { type ModelList, type Event, type Island, type Options, type Permission, type Thread } from './types';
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
        problemsMsg?: PlanIssue[];
    };
    assignments: Assignment[];
    draftTurn?: string;
    // A replacement is a proposal, never the approved work list.
    draftOffer?: { turn: string; raw: string };
    draftExcluded?: string[];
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
          excluded?: string[];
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
          op: 'replaceDraft' | 'keepDraft';
          task: string;
          turn: string;
      }
    | {
          op: 'discuss' | 'plan' | 'repair' | 'approve' | 'report' | 'delete' | 'halt' | 'unhalt';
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
): { permissions: Permission[]; efforts: string[] } {
    const target = typeof island === 'object' ? island : undefined;
    return {
        permissions: target?.provider === 'acp' ? ['ask', 'full'] : ['read', 'ask', 'full'],
        efforts: effortChoices(target, list, model),
    };
}
export function startedAssignments(t: Task) {
    return new Map(t.assignments.filter(a => a.attempts.length).map(a => [a.key, a]));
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
    return xs.map(x => (started.has(x.key) ? { ...x, effort: '', writeScope: [], deliverables: [] } : x));
}
export const validPlanModel = (id: unknown): id is string =>
    typeof id === 'string' && id.length <= 150 && !id.includes('\0');
export function catalogIssue(m: Msg) {
    const cause = m.args?.second;
    return (
        m.code === 'message.concat' &&
        typeof cause === 'object' &&
        cause.code === 'relay.selectedModelDoesNotSupportThisEffort'
    );
}
type CheckPath = (target: TaskPath, file: boolean) => void;
// Keep the zero-based input position even for blank and duplicate keys. Whole-plan
// errors and messages from older saves may not have a row.
export type PlanIssue = Msg & { row?: number };
export function validate(
    xs: Input[],
    islands: PlanIsland[],
    extra: readonly string[] = [],
    checkPath?: CheckPath,
    models?: Record<string, ModelList>,
): PlanIssue[] {
    const errors: PlanIssue[] = [];
    if (!Array.isArray(xs) || xs.length > 128) return [msg('plan.invalidListOrMoreThan128Assignments')];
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
        const badOptions =
            (a.effort !== '' && !effortName(a.effort)) || !choices.permissions.includes(a.permission);
        if (badOptions && typeof target === 'object' && target.provider === 'acp')
            add(ix, concat(k, msg('engine.acpAssignmentsRequireDefaultPermissionsAndEffort')));
        else if (badOptions || !['auto', 'review'].includes(a.gate))
            err(msg('plan.invalidEffortPermissionsOrReviewMethod'));
        else if (a.effort && !choices.efforts.includes(a.effort))
            err(msg('relay.selectedModelDoesNotSupportThisEffort'));
        if (a.budget !== undefined && !validCap(a.budget)) err(msg('plan.invalidAssignmentLimit'));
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
export function parsePlan(
    raw: string,
    islands: PlanIsland[],
    extra: readonly string[] = [],
    checkPath?: CheckPath,
    models?: Record<string, ModelList>,
) {
    try {
        const m = [...raw.matchAll(/```json\s*([\s\S]*?)```/gi)].at(-1);
        if (!m) return { assignments: [], raw, problems: [msg('plan.jsonBlockNotFound')] };
        const xs = JSON.parse(m[1]).assignments;
        if (!Array.isArray(xs) || !xs.every(x => x && typeof x === 'object')) throw Error();
        const problems = xs.length
            ? validate(xs, islands, extra, checkPath, models)
            : [msg('plan.draftHasNoAssignments')];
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
        for (const [i, a] of assignments.entries()) {
            if (validCap(xs[i].budget)) a.budget = xs[i].budget;
            if (xs[i].isolate === true) a.isolate = true;
        }
        return { assignments, raw, problems };
    } catch {
        return { assignments: [], raw, problems: [msg('plan.invalidJsonOrAssignmentList')] };
    }
}
// Normalization here is only for comparison, not authorization.
function norm(p: string) {
    const value = parsePath(p, false, null).path.replace(/\/$/, '');
    return value.startsWith('/') ? value : value.toLowerCase();
}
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
