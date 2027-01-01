import { t as translate, type Lang } from './i18n';
import { boardCapacity } from './task-flow';
import { planInput } from './task-plan-blocks';
import {
    assignmentRounds,
    current,
    done,
    signature,
    status,
    terminal,
    warnings,
    type Task,
    type Assignment,
    type Command,
    type Input,
} from './tasks';

export type Selection = { fix: string[]; recheck: string[]; reason: string; version: string };
export type ReworkTask = Task & {
    reworkDraft?: Selection & { lang: Lang; evidence: string };
    reworkLinks?: {
        key: string;
        round: number;
        source: string;
        attempt: string;
        turn?: string;
        version?: string;
        recheck: boolean;
        route: string;
    }[];
};

// The autosave carries intent only. TaskEngine derives the entire append from live history.
export function stageRework(t: Task, rework: Selection) {
    return {
        op: 'autosave',
        task: t.id,
        phase: 'active',
        revision: t.planRevision ?? 0,
        assignments: [],
        excluded: [],
        rework,
    } satisfies Extract<Command, { op: 'autosave' }> & { rework: Selection };
}

export function reworkVersion(t: Task) {
    return JSON.stringify([
        t.id,
        t.descriptionRevision,
        signature(t),
        t.assignments.map(a => [
            a.key,
            a.round,
            a.dependsOn,
            current(a)?.turns.at(-1),
            current(a)?.reviewVersion,
            a.doneBy,
        ]),
    ]);
}

export function repairable(a: Assignment) {
    return (
        done(a) &&
        current(a)?.status === 'completed' &&
        !a.recovery &&
        !a.collaboration &&
        !a.reviewsKey &&
        a.worktree?.state !== 'active'
    );
}

// Compare simultaneous writers, including required outputs. Sequential dependencies
// may deliberately share a path. Other active tasks are checked against live reservations.
export function reworkConflicts(t: Task, rows: Input[]) {
    const writers = rows.map(x => ({ ...x, writeScope: [...new Set([...x.writeScope, ...x.deliverables])] }));
    return writers.map(x => warnings(writers, x, t).find(w => w.code === 'warning.overlap'));
}

export function settledBoard(t: Task) {
    return (
        t.phase === 'active' &&
        !t.coordinator?.planning &&
        !t.stagedWork?.length &&
        !t.toolPlan &&
        !t.roundPreview &&
        t.assignments.every(a => terminal(status(t, a)) && !a.recovery && !!current(a))
    );
}

export function downstream(t: Task, fixes: string[]) {
    const keys = new Set(t.assignments.filter(a => fixes.includes(a.id)).map(a => a.key));
    for (let size = -1; size !== keys.size;) {
        size = keys.size;
        for (const a of t.assignments) if (a.dependsOn.some(k => keys.has(k))) keys.add(a.key);
    }
    return t.assignments.filter(a => keys.has(a.key) && !fixes.includes(a.id));
}

export function reworkRows(t: Task, pick: Selection, lang: Lang) {
    const { fix, recheck, reason } = pick;
    if (
        !Array.isArray(fix) ||
        !fix.length ||
        !Array.isArray(recheck) ||
        !boardCapacity(t, fix.length + recheck.length).fits ||
        typeof reason !== 'string' ||
        reason.length > 4000 ||
        reason.includes('\0')
    )
        return;
    const ids = [...fix, ...recheck];
    const selected = t.assignments.filter(a => ids.includes(a.id));
    const impacted = downstream(t, fix);
    if (
        new Set(ids).size !== ids.length ||
        selected.length !== ids.length ||
        !selected.every(repairable) ||
        recheck.some(id => !impacted.some(a => a.id === id))
    )
        return;
    const round = (assignmentRounds(t)[0]?.round ?? 0) + 1;
    const used = new Set(t.assignments.map(a => a.key));
    const next = new Map<string, string>();
    for (const a of selected) {
        const suffix = (fix.includes(a.id) ? '-R' : '-Q') + round;
        const base = a.key.slice(0, 140).replace(/[\uD800-\uDBFF]$/, '') + suffix;
        let key = base;
        for (let n = 2; used.has(key); n++) key = base + '-' + n;
        used.add(key);
        next.set(a.key, key);
    }
    const byKey = new Map(t.assignments.map(a => [a.key, a]));
    return selected.map(source => {
        const attempt = current(source)!;
        const check = recheck.includes(source.id);
        // Keep unselected direct prerequisites. Also pin selected ancestors across
        // skipped intermediates; an old green intermediate is not a new result.
        const deps = new Set(source.dependsOn.map(k => next.get(k) ?? k));
        const ancestors = new Set(source.dependsOn);
        for (const key of ancestors) {
            if (next.has(key)) deps.add(next.get(key)!);
            for (const parent of byKey.get(key)?.dependsOn ?? []) ancestors.add(parent);
        }
        const ref = [source.key, source.id, attempt.id, attempt.turns.at(-1), attempt.reviewVersion]
            .filter(Boolean)
            .join(' · ');
        const label = translate(lang, check ? 'rework.check' : 'rework.title');
        const row: Input = {
            ...planInput(source),
            key: next.get(source.key)!,
            dependsOn: [...deps],
            permission: source.permission === 'full' ? 'ask' : source.permission,
            brief: [
                label + ' · ' + translate(lang, 'rework.source') + ' · ' + ref,
                source.title,
                translate(lang, 'rework.reason') + translate(lang, 'punct.colon') + reason.trim(),
            ].join('\n'),
        };
        return { source, row, check, round };
    });
}
