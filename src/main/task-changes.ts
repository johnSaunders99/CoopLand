import { effectiveEffort, modelEntry, snapshotCapabilities } from '../shared/agents';
import { MessageError, msg, tr } from '../shared/i18n';
import { validCap } from '../shared/quota';
import type { AuthorityTool } from '../shared/task-authority';
import {
    appendBaseline,
    fastChange,
    planConfig,
    planInput,
    type AppendBaseline,
    type PatchDiff,
    type PatchPin,
    type PatchState,
    type PatchValues,
} from '../shared/task-plan-blocks';
import { planFields } from '../shared/task-plan-diff';
import { boardCapacity } from '../shared/task-flow';
import {
    startedAssignments,
    assignmentFast,
    validate,
    validationRows,
    type Assignment,
    type Input,
    type Task,
} from '../shared/tasks';
import { publicText, publicValue } from './collab-mcp';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { check } from './store';
import { taskExtras } from './task-reviews';

type PatchOp =
    | { op: 'add'; row: Input; after?: string | null }
    | { op: 'set'; row: string; fields: Partial<Omit<Input, 'key' | 'dependsOn'>> }
    | { op: 'remove'; row: string }
    | { op: 'addDependency' | 'removeDependency'; row: string; key: string };

export type BoardChange = {
    task: string;
    revision: number;
    requestId: string;
    preview?: boolean;
} & (
    | { assignments: Input[] }
    | { proposal: string; ops: PatchOp[] }
    | { assignment: string; island?: string; model?: string; effort?: string; fast?: boolean }
);

const sameInput = (a: Input, b: Input) => JSON.stringify(planInput(a)) === JSON.stringify(planInput(b));
export const planVersion = (rows: Input[]) => fingerprint('rows', JSON.stringify(rows.map(planInput)));

export function proposalEdited(t: Task, rows: Input[]) {
    return (
        !!t.toolPlan &&
        (!!appendBaseline(t)?.patch?.edited || planVersion(rows) !== t.toolPlan.proposed || !!fastChange(t))
    );
}

// Attempts on other rows can finish while the user reads the proposal. Pin the approved
// inputs and identities, not a copy of that moving history. Check eligibility separately.
export function boardVersion(s: Service, t: Task) {
    return fingerprint(
        t.id,
        JSON.stringify([
            t.project,
            s.tasks.root(t),
            taskExtras(s, t),
            t.descriptionRevision,
            t.budget,
            t.codexFast,
            t.coordinator?.island,
            t.coordinator?.options.permission,
            t.assignments.map(a => [a.id, a.round, planInput({ ...a, fast: undefined }), a.fast]),
        ]),
    );
}

// Only the board Fast preference may change during renewed proposal review.
function appendVersion(s: Service, t: Task) {
    return fingerprint(
        boardVersion(s, { ...t, codexFast: undefined }),
        JSON.stringify([t.autoDispatch, t.reportToCoordinator, t.maxParallel]),
    );
}
export function appendContext(s: Service, t: Task, added: Input[]): AppendBaseline {
    return {
        fast: t.codexFast,
        original: appendVersion(s, t),
        routes: added.map(({ key, island, model, effort, fast }) => ({ key, island, model, effort, fast })),
    };
}
export function matchesProposal(s: Service, t: Task) {
    const base = appendBaseline(t);
    if (!base) return boardVersion(s, t) === t.toolPlan?.base;
    return (
        appendVersion(s, t) === base.original &&
        boardVersion(s, { ...t, codexFast: base.fast }) === t.toolPlan?.base
    );
}

// A permission/title edit must not silently accept a different executable,
// default model or budget. Only deliberately edited routes get a new pin.
export function checkProposalRoutes(
    s: Service,
    t: Task,
    rows: Input[],
    routes: Map<string, string>,
    modified: boolean,
) {
    const plan = t.toolPlan!;
    const base = appendBaseline(t);
    if (!modified || !base) {
        check(
            modified || JSON.stringify([...routes.values()]) === JSON.stringify(plan.routes),
            tr('roundTool.expired'),
        );
        return;
    }
    for (const [index, original] of base.routes.entries()) {
        const row = rows.find(a => a.key === original.key);
        if (!row || row.island !== original.island) continue;
        if ((row.model || '') !== (original.model || '') || row.effort !== original.effort) continue;
        // Changing only Fast must not re-pin the executable, budget or model default.
        const pin =
            row.fast === original.fast ? routes.get(row.key) : routePin(s, row, row.fast, original.fast);
        check(pin === plan.routes[index], tr('roundTool.expired'));
    }
}

export function changeTarget(s: Service, t: Task, id: string) {
    const a = s.tasks.assignment(t, id);
    check(
        a.task === t.id &&
            t.assignments.filter(x => x.id === id).length === 1 &&
            !startedAssignments(t).has(a.key) &&
            !a.worktree &&
            !s.worktrees.isPreparing(a) &&
            !s.db.state.threads.some(th => th.assignment === id),
        tr('engine.startedAssignmentsCannotBeChanged'),
    );
    return a;
}

export function proposedRoute(a: Assignment, change: Extract<BoardChange, { assignment: string }>) {
    const island = change.island ?? a.island;
    const moving = island !== a.island;
    const row: Input = {
        ...planInput(a),
        island,
        permission: moving && a.permission === 'full' ? 'ask' : a.permission,
        model: change.model ?? (moving ? '' : a.model),
        effort: change.effort ?? (moving ? '' : a.effort),
    };
    const fast = change.fast ?? (moving ? undefined : a.fast);
    if (fast === undefined) delete row.fast;
    else row.fast = fast;
    check(!sameInput(a, row) || fast !== a.fast, 'No assignment change');
    return { row, fast };
}

// Unlike a hand-edited plan, a tool may not guess provider options or use a stale
// configured default as evidence. Even an inherited default must resolve on this island.
export function checkedRoute(s: Service, row: Pick<Input, 'island' | 'model' | 'effort'>, fast?: boolean) {
    return routePin(s, row, fast, fast);
}

// Validate today's request. Only comparison with an earlier review uses its old
// override; disabling an unavailable tier must not require enabling that tier first.
function routePin(
    s: Service,
    row: Pick<Input, 'island' | 'model' | 'effort'>,
    fast: boolean | undefined,
    reviewedFast: boolean | undefined,
) {
    const i = s.island(row.island);
    const models = s.models[i.id];
    const entry = modelEntry(i, models, row.model);
    const view = snapshotCapabilities(s, i, row.model);
    if (
        !entry ||
        view.capabilities.model?.state !== 'available' ||
        (row.effort && !view.efforts.includes(row.effort))
    )
        throw new MessageError(msg('roundTool.catalog'));
    if (assignmentFast({}, { island: i.id, model: entry.model, fast }, i, models) === 'invalid')
        throw new MessageError(msg('fast.unavailable'));
    const effort = effectiveEffort(i, models, row.model, row.effort);
    // A refreshed catalog may still have a valid but different default. Do not
    // silently transfer the reviewed settings to a new route while queued.
    return fingerprint(
        i.id,
        JSON.stringify([
            i.provider,
            i.preset,
            i.exe,
            i.args,
            i.home,
            entry.model,
            effort,
            reviewedFast,
            i.turnBudget?.[effort],
        ]),
    );
}

export function checkBoardRows(s: Service, t: Task, rows: Input[], assignment?: string, fast?: boolean) {
    check(t.budget === undefined || validCap(t.budget), tr('plan.invalidAssignmentLimit'));
    const target = assignment ? changeTarget(s, t, assignment) : undefined;
    s.limits.preflight(t, target);
    const routes = new Map<string, string>();
    for (const row of rows) {
        const old = t.assignments.find(a => a.key === row.key);
        if (old && old !== target && sameInput(old, row)) continue;
        const override = target && target.key === row.key ? fast : row.fast;
        routes.set(row.key, checkedRoute(s, row, override));
    }
    return routes;
}

// Internal, after schema/patch checks. rows = ALL proposed new rows, or exactly
// the one proposed replacement. Never accept rows or patchDigest as sideband MCP arguments.
export interface AuthorityProposal {
    tool: AuthorityTool;
    task: string;
    revision: number;
    requestId: string;
    rows: Input[];
    assignment?: string;
    fast?: boolean;
    patchDigest?: string;
}

// Reuse the board's actual target, catalog, budget and whole-table checks. This
// additional fence is not a substitute for TaskPlans or the patch editor.
export function checkAuthorityProposal(s: Service, t: Task, p: AuthorityProposal) {
    const rows = t.assignments.map(planInput);
    const invalid = 'invalid_proposal';
    if (p.tool === 'patch_task_round') {
        const plan = t.toolPlan;
        check(
            plan &&
                !plan.assignment &&
                plan.source === t.coordinator?.thread &&
                plan.base === boardVersion(s, t) &&
                t.roundDraft &&
                /^[0-9a-f]{64}$/.test(p.patchDigest ?? ''),
            invalid,
        );
    } else check(!t.toolPlan && !t.roundDraft && !t.roundPreview && !t.draftOffer, invalid);
    if (p.tool === 'update_assignment') {
        check(
            p.assignment && p.rows.length === 1 && (p.fast === undefined || typeof p.fast === 'boolean'),
            invalid,
        );
        const old = changeTarget(s, t, p.assignment);
        const { island, model, effort } = p.rows[0];
        const next = proposedRoute(old, { ...p, assignment: p.assignment, island, model, effort });
        check(sameInput(p.rows[0], next.row) && next.fast === p.fast, invalid);
        rows[t.assignments.indexOf(old)] = next.row;
    } else {
        check(boardCapacity(t, p.rows.length).fits, 'row_limit');
        rows.push(...p.rows);
    }
    check(
        !validate(
            validationRows(rows, startedAssignments(t)),
            s.db.settings.islands,
            taskExtras(s, t),
            undefined,
            s.models,
            t,
        ).length,
        invalid,
    );
    return checkBoardRows(s, t, rows, p.assignment, p.fast);
}

function routeSummary(s: Service, t: Task, row: Input, fast?: boolean) {
    const provider = s.db.settings.islands.find(i => i.id === row.island)?.provider;
    const speed = planConfig({ settings: s.db.settings, models: s.models }, t, { ...row, fast });
    return {
        island: publicText(row.island),
        model: publicText(row.model ?? ''),
        effort: publicText(row.effort),
        permission: row.permission,
        access: provider === 'acp' && row.permission === 'full' ? 'turbo' : row.permission,
        fast: speed.fast,
        fastSupported: speed.supported,
        fastIntent: speed.intent,
        fastOverride: speed.fastOverride,
    };
}

// IDs are parallel to roundDraft, never part of Input or a dispatch payload.
export type PatchTask = Task & { roundDraftIds?: string[] };
export const proposalId = (t: Task) => 'pp_' + fingerprint(t.id, t.toolPlan!.key).slice(0, 24);
const rowId = (t: Task, ...parts: (string | number)[]) =>
    'dr_' + fingerprint(t.id, JSON.stringify([proposalId(t), ...parts])).slice(0, 24);
const mark = (a: Input, f: keyof Input) =>
    fingerprint(f, JSON.stringify(a[f] ?? (f === 'isolate' ? false : f === 'model' ? '' : null))).slice(
        0,
        16,
    );
const sameKeys = (a: string[], b: string[]) =>
    a.length === b.length && a.every(k => b.includes(k)) && b.every(k => a.includes(k));
function pin(a: Input): PatchPin {
    const fields: PatchPin['fields'] = {};
    for (const f of planFields) if (f !== 'dependsOn') fields[f] = mark(a, f);
    return { key: a.key, fields, dependsOn: [...a.dependsOn] };
}
function unchanged(a: Input, base: PatchPin, f: keyof Input) {
    if (f === 'dependsOn') return sameKeys(a.dependsOn, base.dependsOn);
    if ((f !== 'requires' && f !== 'fast' && f !== 'finalProduct') || Object.hasOwn(base.fields, f))
        return mark(a, f) === base.fields[f];
    // Older proposals predate requirements and/or row Fast. Empty/partial pins
    // (manual additions or unattributable edits) are not legacy evidence.
    return (
        a[f] === undefined &&
        (f !== 'requires' ||
            (!Object.hasOwn(base.fields, 'fast') && !Object.hasOwn(base.fields, 'finalProduct'))) &&
        planFields.every(
            k =>
                k === 'requires' ||
                k === 'fast' ||
                k === 'finalProduct' ||
                k === 'dependsOn' ||
                /^[a-f0-9]{16}$/.test(base.fields[k] ?? ''),
        )
    );
}
function manualFields(a: Input, base: PatchPin) {
    return planFields.filter(f => !unchanged(a, base, f));
}

type Entry = { id: string; value: Input; base?: PatchPin };
function patchState(entries: Entry[], edited: boolean, reviews: PatchState['reviews']): PatchState {
    const pins: PatchState['pins'] = {};
    const userEdited: PatchState['userEdited'] = [];
    for (const { id, value, base } of entries) {
        if (!base) continue;
        pins[id] = base;
        const fields = manualFields(value, base);
        if (fields.length) userEdited.push({ row: id, key: value.key, fields });
    }
    return { pins, userEdited, edited, reviews };
}

// Old saves have only a whole-plan digest. If it no longer matches we cannot
// attribute individual fields: protect them all, still allow additive edges.
function table(t: PatchTask): Entry[] {
    const formal = new Map(t.assignments.map(a => [a.key, a.id]));
    const old = appendBaseline(t)?.patch;
    const rows = t.roundDraft!;
    const pristine = !old && planVersion(rows) === t.toolPlan!.proposed;
    return rows.map((value, i) => {
        const assignment = formal.get(value.key);
        if (assignment) return { id: assignment, value };
        const id = t.roundDraftIds?.[i] ?? rowId(t, value.key);
        const saved = old?.pins[id];
        const base =
            saved?.key === value.key
                ? saved
                : pristine
                  ? pin(value)
                  : { key: value.key, fields: {}, dependsOn: [] };
        return { id, value, base };
    });
}

// Inside the same board transaction as append or a human edit. Realign by exact
// key, not position; never attribute new manual rows to the coordinator.
export function alignDraft(t: PatchTask, previous?: PatchTask) {
    const plan = t.toolPlan;
    if (!plan || plan.assignment || !t.roundDraft) return;
    const old = previous && table(previous);
    const entries = table(t);
    if (old) {
        const byKey = new Map(old.filter(x => x.base).map(x => [x.value.key, x]));
        for (const [i, entry] of entries.entries()) {
            if (!entry.base) continue;
            const key = entry.value.key;
            const match = byKey.get(key);
            byKey.delete(key);
            entry.id = match?.id ?? rowId(t, 'board', t.planRevision ?? 0, i, key);
            entry.base = match?.base ?? { key, fields: {}, dependsOn: [] };
        }
    }
    t.roundDraftIds = entries.map(e => e.id);
    if (plan.baseline) {
        const patch = patchState(entries, !!previous, plan.baseline.patch?.reviews ?? []);
        t.toolPlan = { ...plan, baseline: { ...plan.baseline, patch } };
    }
}

export function pendingDetails(s: Service, t: Task, keys?: string[]) {
    const plan = t.toolPlan;
    if (!t.roundDraft || !plan || plan.assignment || plan.source !== t.coordinator?.thread)
        return {
            patchable: false,
            reason: !t.roundDraft ? 'plan_decided' : plan?.assignment ? 'not_appendable' : 'legacy_owner',
        };
    const entries = table(t);
    const rows = entries.flatMap(({ id, value, base }, i) => {
        if (!base || (keys && !keys.includes(value.key))) return [];
        const { brief, key, ...fields } = planInput(value);
        return [
            {
                row: id,
                key,
                after: entries[i - 1]?.id ?? null,
                fields: {
                    ...fields,
                    model: fields.model ?? '',
                    budget: fields.budget ?? null,
                    isolate: !!fields.isolate,
                },
                brief:
                    keys && keys.length <= 8 ? brief : { length: brief.length, digest: mark(value, 'brief') },
                userEdited: manualFields(value, base),
            },
        ];
    });
    check(publicValue(rows), 'sensitive_result');
    const reason = patchBlock(s, t);
    return {
        proposal: proposalId(t),
        revision: t.planRevision ?? 0,
        formalCount: t.assignments.length,
        rowCount: entries.filter(e => e.base).length,
        patchable: !reason,
        reason,
        rows,
    };
}

export function patchBlock(s: Service, t: Task) {
    if (t.toolPlan?.base !== boardVersion(s, t) || !matchesProposal(s, t)) return 'stale_board';
    if (
        t.halted ||
        t.coordinator?.planning ||
        t.roundPreview ||
        t.draftOffer ||
        t.planUndo ||
        t.stagedWork?.length ||
        t.draftExcluded?.length
    )
        return 'board_busy';
    // A board editor can also modify unstarted formal rows. Never absorb such
    // edits into an MCP patch or let a renamed formal row become a new target.
    if (
        t.assignments.some(a => {
            const b = t.roundDraft?.find(x => x.key === a.key);
            return !b || !sameInput(a, b);
        })
    )
        return 'formal_row_immutable';
}

function setFields(a: Input, fields: Extract<PatchOp, { op: 'set' }>['fields'], base: PatchPin) {
    check(Object.keys(fields).length, 'empty_patch');
    const next = { ...a, ...fields };
    if (fields.isolate === false) delete next.isolate;
    check(!a.requires?.some(k => !next.requires?.includes(k)), 'user_edit_protected');
    if (next.island !== a.island) {
        next.model = fields.model ?? '';
        next.effort = fields.effort ?? '';
        if (a.permission === 'full' && next.permission === 'full') next.permission = 'ask';
    }
    const rank = { read: 0, ask: 1, full: 2 };
    check(
        rank[next.permission] <= rank[a.permission] &&
            (a.budget == null || (next.budget != null && next.budget <= a.budget)),
        'raise_requires_board',
    );
    const hashes = { ...base.fields };
    for (const f of planFields) {
        if (f === 'dependsOn' || mark(a, f) === mark(next, f)) continue;
        check(unchanged(a, base, f), 'user_edit_protected');
        // A first Fast or product pin upgrades a pre-preflight row. Carry forward only
        // a proven untouched absence, never overwrite a manual requirement.
        if (
            (f === 'fast' || f === 'finalProduct') &&
            !Object.hasOwn(hashes, 'requires') &&
            unchanged(a, base, 'requires')
        )
            hashes.requires = mark(a, 'requires');
        hashes[f] = mark(next, f);
    }
    return { value: next, base: { ...base, fields: hashes } };
}

export function patchRows(t: Task, ops: PatchOp[], request: string) {
    const original = table(t);
    const entries = original.slice();
    const keys = new Set(entries.map(e => e.value.key));
    check(keys.size === entries.length, 'duplicate_key');
    check(new Set(entries.map(e => e.id)).size === entries.length, 'row_not_found');
    const added: string[] = [];
    let raisesFast = false;
    const removed = new Set<string>();
    for (const [i, op] of ops.entries()) {
        if (op.op === 'add') {
            const a = planInput(op.row);
            if (!a.isolate) delete a.isolate;
            check(!keys.has(a.key), 'duplicate_key');
            keys.add(a.key);
            const pos =
                op.after === undefined
                    ? entries.length
                    : op.after === null
                      ? 0
                      : entries.findIndex(e => e.id === op.after) + 1;
            check(!op.after || pos > 0, 'row_not_found');
            const id = rowId(t, request, i, a.key);
            entries.splice(pos, 0, { id, value: a, base: pin(a) });
            added.push(id);
            continue;
        }
        const pos = entries.findIndex(e => e.id === op.row);
        check(pos >= 0, 'row_not_found');
        const { id, value: a, base } = entries[pos];
        check(base, 'formal_row_immutable');
        if (op.op === 'remove') {
            check(!manualFields(a, base).length, 'user_edit_protected');
            removed.add(a.key);
            entries.splice(pos, 1);
        } else if (op.op === 'set') {
            // Report an incompatible row before the generic cost-increase
            // rejection. This function only stages edits, never publishes them.
            if (op.fields.fast === true && a.fast !== true) raisesFast = true;
            entries[pos] = { id, ...setFields(a, op.fields, base) };
        } else {
            const adding = op.op === 'addDependency';
            check(
                a.dependsOn.includes(op.key) !== adding,
                adding ? 'dependency_exists' : 'dependency_missing',
            );
            check(base.dependsOn.includes(op.key) !== adding, 'user_edit_protected');
            const update = (deps: string[]) =>
                adding ? [...new Set([...deps, op.key])] : deps.filter(k => k !== op.key);
            entries[pos] = {
                id,
                value: { ...a, dependsOn: update(a.dependsOn) },
                base: { ...base, dependsOn: update(base.dependsOn) },
            };
        }
    }
    for (const { value, id } of entries) {
        check(!value.dependsOn.some(k => removed.has(k)), 'dependency_orphan');
        const previous = original.find(e => e.id === id)?.value;
        if (
            previous &&
            previous.dependsOn !== value.dependsOn &&
            sameKeys(previous.dependsOn, value.dependsOn)
        )
            value.dependsOn = previous.dependsOn;
    }
    const rows = entries.map(e => e.value);
    const ids = entries.map(e => e.id);
    const old = appendBaseline(t)?.patch;
    const state = patchState(entries, proposalEdited(t, t.roundDraft!), old?.reviews ?? []);
    return { rows, ids, added, state, original, entries, raisesFast };
}

// Keep review history proportional to the touched fields. No duplicate briefs
// in receipts, and no executable, account or provider configuration in the diff.
export function patchDiff(s: Service, t: Task, before: Entry[], after: Entry[], state: PatchState) {
    const catalog = { settings: s.db.settings, models: s.models };
    function values(a: Input, fields: (keyof Input)[]): PatchValues {
        const config = planConfig(catalog, t, a);
        const out: PatchValues = {
            island: a.island,
            fast: config.fast,
            fastOverride: config.fastOverride,
            effectiveModel: config.model,
        };
        for (const f of fields)
            if (f !== 'fast') Object.assign(out, { [f]: f === 'brief' ? mark(a, f) : a[f] });
        return out;
    }
    const diff: PatchDiff = {
        added: [],
        removed: [],
        changed: [],
        unchanged: 0,
        permission: [],
        downstream: [],
        userEdited: state.userEdited.map(({ row, fields }) => ({ row, fields })),
    };
    const briefs: Record<string, { before: string; after: string }> = {};
    const old = new Map(before.map(e => [e.id, e.value]));
    const impact = new Map<string, Set<string>>();
    for (const [i, { id: row, value: a, base }] of after.entries()) {
        if (!base) continue;
        const key = a.key;
        const b = old.get(row);
        if (!b) {
            diff.added.push({ row, key, after: after[i - 1]?.id ?? null, values: values(a, planFields) });
            impact.set(key, new Set());
            continue;
        }
        const fields = planFields.filter(f =>
            f === 'dependsOn' ? !sameKeys(a.dependsOn, b.dependsOn) : mark(a, f) !== mark(b, f),
        );
        if (!fields.length) {
            diff.unchanged++;
            continue;
        }
        const dependsOn = fields.includes('dependsOn')
            ? {
                  added: a.dependsOn.filter(k => !b.dependsOn.includes(k)),
                  removed: b.dependsOn.filter(k => !a.dependsOn.includes(k)),
              }
            : undefined;
        diff.changed.push({
            row,
            key,
            fields,
            before: values(b, fields),
            after: values(a, fields),
            dependsOn,
        });
        if (fields.includes('brief')) briefs[row] = { before: b.brief, after: a.brief };
        if (fields.includes('permission'))
            diff.permission.push({ row, key, before: b.permission, after: a.permission });
        impact.set(key, new Set([...(dependsOn?.added ?? []), ...(dependsOn?.removed ?? [])]));
    }
    for (const { id: row, value, base } of before)
        if (base && !after.some(e => e.id === row))
            diff.removed.push({ row, key: value.key, values: values(value, planFields) });
    const queue = [...impact.keys()];
    for (const key of queue) {
        for (const { value, base } of after) {
            if (!base || !value.dependsOn.includes(key)) continue;
            if (!impact.has(value.key)) {
                impact.set(value.key, new Set());
                queue.push(value.key);
            }
            impact.get(value.key)!.add(key);
        }
    }
    for (const {
        id: row,
        value: { key },
    } of after) {
        const affected = impact.get(key);
        if (affected?.size) diff.downstream.push({ row, key, affectedKeys: [...affected] });
    }
    check(publicValue(diff), 'sensitive_result');
    return { diff, briefs };
}

export function pendingChange(s: Service, t: Task) {
    const plan = t.toolPlan;
    if (!plan || !t.roundDraft) return null;
    const rows = t.roundDraft;
    const edited = proposalEdited(t, rows);
    const state = 'pending_confirmation';
    if (!plan.assignment) {
        const keys = new Set(t.assignments.map(a => a.key));
        const added = rows.filter(a => !keys.has(a.key));
        return {
            state,
            operation: 'append_task_round',
            edited,
            keys: added.map(a => publicText(a.key)),
            capacity: boardCapacity(t, added.length),
            fastChange: fastChange(t),
            stale: !matchesProposal(s, t),
            routes: added.map(a => {
                const v = planConfig({ settings: s.db.settings, models: s.models }, t, a);
                return {
                    key: publicText(a.key),
                    model: publicText(v.model),
                    fast: v.fast,
                    fastIntent: v.intent,
                    fastOverride: v.fastOverride,
                    effort: publicText(a.effort),
                    fastSupported: v.supported,
                };
            }),
        };
    }
    const before = t.assignments.find(a => a.id === plan.assignment);
    const after = before && rows.find(a => a.key === before.key);
    return {
        state,
        operation: 'update_assignment',
        capacity: boardCapacity(t),
        assignment: plan.assignment,
        edited,
        before: before && routeSummary(s, t, before, before.fast),
        after: after && routeSummary(s, t, after, plan.fast),
        stale:
            !before ||
            !after ||
            !!(
                before.attempts.length ||
                before.doneBy ||
                before.recovery ||
                before.worktree ||
                s.worktrees.isPreparing(before)
            ) ||
            boardVersion(s, t) !== plan.base,
    };
}
