import { assignmentFences, planInput } from './task-plan-blocks';
import { startedAssignments, type Task, type Input } from './tasks';

export const planFields: (keyof Input)[] = [
    'title',
    'island',
    'permission',
    'brief',
    'writeScope',
    'deliverables',
    'finalProduct',
    'dependsOn',
    'model',
    'effort',
    'fast',
    'gate',
    'budget',
    'requires',
    'isolate',
];
const equal = (a: Input, b: Input, k: keyof Input) => JSON.stringify(a[k]) === JSON.stringify(b[k]);
export function planDiff(current: Input[], proposed: Input[]) {
    const remaining = [...current];
    const changes = proposed.map(after => {
        const i = remaining.findIndex(b => b.key === after.key);
        const before = i < 0 ? undefined : remaining.splice(i, 1)[0];
        const fields = before
            ? planFields.filter(
                  k => !equal(before, after, k) || (k === 'permission' && before.island !== after.island),
              )
            : planFields;
        return { before, after, fields };
    });
    return {
        added: changes.filter(c => !c.before).map(c => c.after),
        removed: remaining,
        changed: changes.filter(c => c.before && c.fields.length),
        unchanged: changes.filter(c => !c.fields.length).length,
    };
}

export function hasEdits(t: Task) {
    if (t.phase === 'active') return !!t.roundDraft;
    if (t.draftExcluded?.length) return true;
    if (t.draftEdited !== undefined) return t.draftEdited;
    // Old records have no flag. Follow clean revisions only when the original
    // rows can be positively identified, including manual removal of every row.
    const original = [...assignmentFences(t.draft?.raw ?? '')].at(-1)?.value.assignments;
    if (!Array.isArray(original) || original.some(a => !a || typeof a !== 'object'))
        return !!t.draft?.assignments.length;
    return JSON.stringify(original.map(planInput)) !== JSON.stringify(t.draft?.assignments.map(planInput));
}

export function editorRows(t: Task): Input[] {
    if (t.phase === 'draft') return t.draft?.assignments ?? [];
    if (!t.roundDraft) return [...t.assignments, ...(t.roundPreview?.assignments ?? [])];
    // Work can start between two edits. Keep a conflicting local revision visible as a
    // duplicate for the user to rename/remove, never substitute it for the live attempt.
    const locked = startedAssignments(t);
    const rows = t.roundDraft.map(x => {
        const old = locked.get(x.key);
        if (!old) return x;
        if (!planFields.every(k => equal(old, x, k))) return planInput(x);
        locked.delete(x.key);
        return old;
    });
    return [...locked.values(), ...rows];
}

export function pendingRows(t: Task, rows = editorRows(t)) {
    const existing = new Set(t.assignments.map(a => a.key));
    return rows.filter(a => !existing.has(a.key));
}

// Compare the incoming suggestion, not just the safe result. The same merge is used
// for the UI preview and the persisted decision. New keys never inherit a grant.
export function proposedPlan(
    current: Input[],
    incoming: Input[],
    baseline: Input[],
    excluded: string[] = [],
) {
    const skip: string[] = [];
    const assignments = incoming.map(next => {
        const old = current.find(a => a.key === next.key);
        if (!old) return next;
        const same = old.island === next.island;
        const base = baseline.find(a => a.key === old.key && a.island === old.island);
        const manual = (k: keyof Input) => !base || !equal(old, base, k);
        const merged = { ...next };
        // Keep an explicit choice (including clearing an earlier selection).
        // A missing/changed deliverable cannot silently nominate another one.
        if (manual('finalProduct') && (base || old.finalProduct !== undefined)) {
            if (old.finalProduct && next.deliverables.includes(old.finalProduct))
                merged.finalProduct = old.finalProduct;
            else delete merged.finalProduct;
        }
        if (old.requires?.some(k => !next.requires?.includes(k)))
            merged.requires = [...new Set([...old.requires, ...(next.requires ?? [])])];
        if (same) {
            // New suggestions cannot erase a route or explicit opt-out the user edited.
            if (manual('model') && (base || old.model)) merged.model = old.model;
            if (manual('effort') && (base || old.effort)) merged.effort = old.effort;
            if (manual('fast') && (base || old.fast !== undefined)) merged.fast = old.fast;
            if (excluded.includes(old.key)) skip.push(old.key);
            if (manual('gate')) merged.gate = old.gate;
            if (manual('budget')) merged.budget = old.budget;
            if (manual('isolate')) merged.isolate = old.isolate;
            if (
                manual('permission') ||
                old.permission === 'read' ||
                (old.permission === 'ask' && next.permission === 'full')
            )
                merged.permission = old.permission;
        } else {
            // An unsupported read-only choice must fail validation, not silently become writable.
            merged.permission = old.permission === 'read' || next.permission === 'read' ? 'read' : 'ask';
        }
        return merged;
    });
    return { assignments, excluded: skip };
}

export function fullKeys(t: Task, rows: Input[]) {
    const locked = startedAssignments(t);
    const target = t.toolPlan?.assignment;
    const key = target && t.assignments.find(a => a.id === target)?.key;
    return rows
        .filter(a => (!target || a.key === key) && !locked.has(a.key) && a.permission === 'full')
        .map(a => a.key);
}

export type PlanEdit = { assignments: Input[]; excluded: string[] };
export type LocalPlan = PlanEdit & { revision: number; phase: Task['phase'] };

// One writer per open task. A save acknowledges only the object it sent, never
// later keystrokes. The renderer can receive the new snapshot before OR after IPC.
export class PlanWriter {
    local?: LocalPlan;
    saved?: LocalPlan;
    error?: string;
    private flight?: Promise<void>;
    constructor(
        private send: (value: LocalPlan) => Promise<unknown>,
        private persist: () => void,
    ) {}
    private changed() {
        this.persist();
        this.redraw();
    }
    subscribe(notify: () => void) {
        this.redraw = notify;
    }
    private redraw = () => {};
    edit(value: PlanEdit, t: Task) {
        this.local = {
            ...value,
            phase: this.local?.phase ?? t.phase,
            revision: this.local?.revision ?? Math.max(t.planRevision ?? 0, this.saved?.revision ?? 0),
        };
        this.changed();
    }
    view(t: Task) {
        return (
            this.local ??
            (this.saved && this.saved.revision >= (t.planRevision ?? 0) ? this.saved : undefined)
        );
    }
    retry(t: Task) {
        if (!this.local || this.flight || t.phase !== this.local.phase) return;
        this.local = { ...this.local, revision: t.planRevision ?? 0 };
        this.error = undefined;
        this.changed();
    }
    discard() {
        if (this.flight) return;
        this.local = this.saved = undefined;
        this.error = undefined;
        this.changed();
    }
    async flush(revision: number): Promise<number> {
        while (this.local) {
            if (!this.flight) {
                const value = this.local;
                this.error = undefined;
                this.flight = Promise.resolve()
                    .then(() => this.send(value))
                    .then(() => {
                        this.saved = { ...value, revision: value.revision + 1 };
                        this.local =
                            this.local === value
                                ? undefined
                                : { ...this.local!, revision: value.revision + 1 };
                    })
                    .catch(e => {
                        this.error = String(e);
                        throw e;
                    })
                    .finally(() => {
                        this.flight = undefined;
                        this.changed();
                    });
            }
            await this.flight;
        }
        return Math.max(revision, this.saved?.revision ?? 0);
    }
}
