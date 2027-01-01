import { languages, t, tr } from './i18n';
import type { boardCapacity } from './task-flow';
import type { Event, Snapshot } from './types';
import type { Input, Task, TaskSummary } from './tasks';
import { modelEntry, modelFast } from './agents';

type Catalog = Pick<Snapshot, 'models'> & { settings: Pick<Snapshot['settings'], 'islands'> };

export function capacityLabel({ used, limit, remaining, added }: ReturnType<typeof boardCapacity>) {
    return [
        tr('task.assignmentTotal') + ' ' + used + '/' + limit,
        tr('ledger.available') + ' ' + remaining,
        tr('flow.kind.add') + ' +' + added,
    ].join(' · ');
}

export type PatchPin = {
    key: string;
    fields: Partial<Record<keyof Input, string>>;
    dependsOn: string[];
};
export type PatchRow = { row: string; key: string };
export type PatchValues = Partial<Input> & { fastOverride?: boolean | null; effectiveModel?: string };
export type PatchDiff = {
    added: (PatchRow & { after: string | null; values: PatchValues })[];
    removed: (PatchRow & { values: PatchValues })[];
    changed: (PatchRow & {
        fields: (keyof Input)[];
        before: PatchValues;
        after: PatchValues;
        dependsOn?: { added: string[]; removed: string[] };
    })[];
    unchanged: number;
    userEdited: { row: string; fields: (keyof Input)[] }[];
    permission: (PatchRow & { before: string; after: string })[];
    downstream: (PatchRow & { affectedKeys: string[] })[];
};
export type PatchState = {
    pins: Record<string, PatchPin>;
    userEdited: (PatchRow & { fields: (keyof Input)[] })[];
    edited: boolean;
    reviews: {
        revision: number;
        at: number;
        diff: PatchDiff;
        // Local board only. The unfiltered wire diff carries brief fingerprints.
        briefs?: Record<string, { before: string; after: string }>;
    }[];
};

// The board owns this metadata; a proposed row cannot change the task preference.
export type AppendBaseline = {
    patch?: PatchState;
    fast?: boolean;
    original: string;
    routes: Pick<Input, 'key' | 'island' | 'model' | 'effort' | 'fast'>[];
};
export function appendBaseline(t: Task) {
    const plan = t.toolPlan;
    return !plan?.assignment ? plan?.baseline : undefined;
}

export function fastChange(t: Task) {
    const base = appendBaseline(t);
    if (!base || !!base.fast === !!t.codexFast) return;
    return { before: !!base.fast, after: !!t.codexFast };
}

export function planCapability(c: Catalog, island: string, model?: string) {
    const i = c.settings.islands.find(x => x.id === island);
    return modelFast(i, modelEntry(i, c.models[island], model));
}

// A projection for the board, never a mandatory tier or proof of provider service.
export function planConfig(c: Catalog, t: Task, row: Input) {
    const i = c.settings.islands.find(x => x.id === row.island);
    const model = row.model || i?.model || modelEntry(i, c.models[row.island])?.model || '';
    const supported = planCapability(c, row.island, model);
    const fast = (row.fast ?? !!t.codexFast) && supported === true;
    const intent =
        row.fast === true
            ? 'require'
            : row.fast === false
              ? 'off'
              : i?.provider === 'codex'
                ? 'inherit'
                : 'not_applicable';
    return { model, supported, fast, intent, fastOverride: row.fast ?? null };
}

export function planReview(c: Catalog, t: Task, rows: Input[]) {
    const change = fastChange(t);
    if (!change) return;
    const existing = new Set(t.assignments.map(a => a.key));
    return JSON.stringify([
        t.toolPlan?.key,
        t.planRevision,
        change,
        rows.filter(a => !existing.has(a.key)).map(a => [a.key, a.island, planConfig(c, t, a)]),
    ]);
}

// seq identifies a particular message.done (provider IDs may repeat or be absent).
// offset is the first fence character's UTF-16 position, the coordinate used by Markdown.
export interface PlanSource {
    thread: string;
    turn: string;
    seq: number;
    offset: number;
}
export interface PlanBlock {
    // Display order only; selection always revalidates the full source address and raw block.
    version?: number;
    inferredPending?: true;
    source: PlanSource;
    raw: string;
    fields: TaskSummary;
    assignments: Input[];
}
export const planAnchor = (s: PlanSource) => 'plan:' + s.thread + ':' + s.seq + ':' + s.offset;
export const sameSource = (a: PlanSource | undefined, b: PlanSource) =>
    !!a && a.thread === b.thread && a.turn === b.turn && a.seq === b.seq && a.offset === b.offset;

// Match labels in any response language, independently of the current UI language.
const normalizeLabel = (s: string) =>
    s
        .toLowerCase()
        .replace(/^#{1,6}\s+/, '')
        .replace(/[*_]/g, '')
        .replace(/[\uFF1A:]$/, '')
        .trim();
const examples = new Set(
    languages.flatMap(lang => t(lang, 'cardPlan.examples').split('|').map(normalizeLabel)),
);
const illustration = (line: string) => {
    const label = normalizeLabel(line);
    return examples.has(label) || examples.has(label.replace(/ only$/, ''));
};
const field = (s: unknown) => (typeof s === 'string' && !s.includes('\0') ? s.trim() : '');

// Track all fences: JSON nested in a Markdown tutorial, quoted, indented as
// code or missing its closing line isn't an offer.
export function* assignmentFences(text: string) {
    if (!text.includes('"assignments"')) return;
    let fence: { mark: string; start: number; body: number; json: boolean } | undefined;
    let previous = '',
        exampleSection = false;
    for (const m of text.matchAll(/^([^\r\n]*)(?:\r?\n|\r|$)/gm)) {
        const line = m[1],
            start = m.index!;
        if (!fence) {
            const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
            if (open) {
                fence = {
                    mark: open[1],
                    start: start + line.indexOf(open[1]),
                    body: start + m[0].length,
                    json: /^json$/i.test(open[2].trim()) && !exampleSection && !illustration(previous),
                };
            } else if (line.trim()) {
                previous = line.trim();
                if (/^#{1,6}\s/.test(previous)) exampleSection = illustration(previous);
            }
            continue;
        }
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
        if (!close || !close[1].startsWith(fence.mark)) continue;
        const block = fence;
        fence = undefined;
        const end = start + line.length;
        if (!block.json || end - block.start > 200000) continue;
        try {
            const value = JSON.parse(text.slice(block.body, start));
            if (!Array.isArray(value?.assignments) || value.example || value.sample || value.template)
                continue;
            yield { raw: text.slice(block.start, end), offset: block.start, value };
        } catch {
            // An unrelated malformed block cannot hide later alternatives.
        }
    }
}

export function validRequirements(value: unknown): value is string[] {
    return (
        Array.isArray(value) &&
        value.length <= 16 &&
        value.every(k => typeof k === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(k)) &&
        new Set(value).size === value.length
    );
}

// Strip properties such as attempts, worktree, task or doneBy before even
// computing display warnings. Never treat a proposed row as assignment history.
export function planInput({
    requires,
    finalProduct,
    key,
    island,
    title,
    brief,
    permission,
    gate,
    effort,
    writeScope,
    deliverables,
    dependsOn,
    model,
    fast,
    isolate,
    budget,
}: Input): Input {
    return {
        key,
        island,
        title,
        brief,
        permission,
        gate,
        effort,
        writeScope,
        deliverables,
        dependsOn,
        model,
        ...(fast !== undefined && { fast }),
        isolate,
        ...(requires !== undefined && { requires }),
        ...(finalProduct !== undefined && { finalProduct }),
        budget,
    };
}

function row(a: any): a is Input {
    return (
        !!a &&
        (a.fast === undefined || typeof a.fast === 'boolean') &&
        (a.requires === undefined || validRequirements(a.requires)) &&
        (a.finalProduct === undefined || !!field(a.finalProduct)) &&
        ['key', 'island', 'title', 'brief'].every(
            k => field(a[k]) && !/^(?:…|\.{3}|<[^>]+>)$/.test(a[k].trim()),
        ) &&
        ['permission', 'gate', 'effort'].every(k => typeof a[k] === 'string') &&
        ['writeScope', 'deliverables', 'dependsOn'].every(
            k =>
                Array.isArray(a[k]) &&
                a[k].length <= 256 &&
                a[k].every((p: unknown) => typeof p === 'string'),
        ) &&
        (a.model === undefined || typeof a.model === 'string')
    );
}

// Never join messages to form a fence. A later delta or replacement with the
// same provider ID supersedes the original, as in the conversation projection.
export function* completedFences(events: readonly Event[]) {
    const ends = new Map<string, number>(),
        last = new Map<string, Event>();
    for (const e of events) {
        if (!e.turnId) continue;
        const turn = e.threadId + ':' + e.turnId;
        if (e.kind === 'turn.ended') ends.set(turn, e.data.status === 'completed' ? e.seq : -1);
        if ((e.kind === 'message.done' || e.kind === 'message.delta') && !e.data.parent && e.data.id)
            last.set(turn + ':' + e.data.id, e);
    }
    for (const e of events) {
        if (e.kind !== 'message.done') continue;
        const { data, turnId: turn, threadId: thread, seq } = e;
        const key = thread + ':' + turn;
        if (
            !turn ||
            !(seq < (ends.get(key) ?? -1)) ||
            (data.id && last.get(key + ':' + data.id) !== e) ||
            data.role !== 'assistant' ||
            data.parent ||
            data.auto ||
            data.questions?.length ||
            typeof data.text !== 'string'
        )
            continue;
        for (const { raw, offset, value } of assignmentFences(data.text))
            yield { raw, source: { thread, turn, seq, offset }, value };
    }
}

export function planBlocks(events: readonly Event[]): PlanBlock[] {
    const plans: PlanBlock[] = [];
    for (const { source, raw, value } of completedFences(events)) {
        const xs = value.assignments;
        if (!xs.length || xs.length > 128 || !xs.every(row)) continue;
        plans.push({
            version: plans.length + 1,
            ...(!field(value.pending) && { inferredPending: true as const }),
            source,
            raw,
            assignments: xs.map(planInput),
            fields: {
                title: field(value.title) || field(value.name),
                goal: field(value.goal),
                completed: field(value.completed),
                pending: field(value.pending) || xs.map((a: Input) => field(a.title)).join('\n'),
                acceptance: field(value.acceptance),
            },
        });
    }
    return plans;
}
