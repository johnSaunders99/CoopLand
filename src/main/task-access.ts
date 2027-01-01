import { tr } from '../shared/i18n';
import { roundAccess } from '../shared/task-access';
import { planFields } from '../shared/task-plan-diff';
import { current, type Assignment, type Command, type Input } from '../shared/tasks';
import type { Thread } from '../shared/types';
import { runningWork } from '../shared/work';
import type { Service } from './service';
import { check, id } from './store';

type Change = Extract<Command, { op: 'setRoundAccess' }>;

// Never pass a new grant to a different assignment that happens to reuse the key.
// Keep unchanged copies in a staged edit in sync, or that edit could silently undo
// the change (or turn a stopped, locked row into a conflicting duplicate).
function updateCopies(xs: Input[], selected: Map<string, Assignment>, permission: Change['permission']) {
    return xs.map(x => {
        const a = selected.get(x.key);
        if (!a || x.permission === permission) return x;
        if (!planFields.every(k => JSON.stringify(x[k]) === JSON.stringify(a[k]))) return x;
        return { ...x, permission };
    });
}

// The task planner and normal round editor may not mutate started assignments.
// This narrow command changes only permissions, after a separate user confirmation.
export function setRoundAccess(s: Service, c: Change) {
    const task = s.tasks.task(c.task);
    const stale = tr('taskAccess.stale');
    check(task.phase === 'active' && task.halted && !task.coordinator?.planning, stale);
    const { rows, signature } = roundAccess(task, s.db);
    check(c.signature === signature, stale);
    check(
        (c.permission === 'ask' || c.permission === 'full') &&
            typeof c.includeStopped === 'boolean' &&
            Array.isArray(c.ids) &&
            c.ids.length > 0 &&
            c.ids.length <= rows.length &&
            c.ids.every(id) &&
            new Set(c.ids).size === c.ids.length,
    );
    const selected = new Map<string, Assignment>();
    const previous = new Map<Thread, Thread['options']>();
    const byId = new Map(rows.map(row => [row.a.id, row]));
    const verifying = new Set([...s.verifier.live.values()].map(v => v.thread));
    for (const key of c.ids) {
        const row = byId.get(key);
        check(row?.editable && row.permission !== c.permission, stale);
        check(row.editable !== 'stopped' || c.includeStopped, stale);
        const a = row.a;
        check(!s.worktrees.isPreparing(a), tr('worktree.busy'));
        const thread = current(a)?.thread;
        if (thread) {
            const th = s.thread(thread);
            check(
                !s.turnInFlight(th) && !verifying.has(thread) && !s.db.work[thread]?.some(runningWork),
                tr('polish.busy'),
            );
            previous.set(th, th.options);
        }
        selected.set(a.key, a);
    }
    check(selected.size === c.ids.length, stale);

    // Persist both paths together: task unhalt/continue reads the assignment, while
    // the interrupted-turn Continue button uses the conversation's options.
    const old = { ...task };
    try {
        task.assignments = task.assignments.map(a => {
            if (selected.get(a.key) !== a) return a;
            const next = { ...a, permission: c.permission };
            delete next.allowCommands;
            return next;
        });
        if (task.roundDraft) task.roundDraft = updateCopies(task.roundDraft, selected, c.permission);
        if (task.planUndo?.roundDraft)
            task.planUndo = {
                ...task.planUndo,
                roundDraft: updateCopies(task.planUndo.roundDraft, selected, c.permission),
            };
        task.planRevision = (task.planRevision ?? 0) + 1;
        for (const [th, options] of previous) th.options = { ...options, permission: c.permission };
        s.db.save();
    } catch (error) {
        Object.assign(task, old);
        if (old.planRevision === undefined) delete task.planRevision;
        for (const [th, options] of previous) th.options = options;
        throw error;
    }
    s.changed();
}
