import { relevantRows } from '../shared/task-result';
import { taskFlow } from '../shared/task-flow';
import { tr } from '../shared/i18n';
import { assignmentRounds, current, done, type Assignment, type Task } from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { pendingRequest } from '../shared/watch';
import { runningWork } from '../shared/work';

export function roundGroups(t: Task) {
    return assignmentRounds(t).map(({ round, assignments }) => ({
        round,
        assignments,
        label: tr(assignments.some(a => a.round == null) ? 'board.estimatedRound' : 'board.round', {
            n: round,
        }),
        done: assignments.filter(done).length,
        total: assignments.length,
    }));
}

// StageSummary uses one selected round for both its title and its assignment detail.
// The latest round is the default; earlier rounds are chosen explicitly. Old unresolved
// items come from the shared flow projection and are listed separately, never hidden.
export function stageSummaryView(t: Task, selectedRound?: number) {
    const groups = roundGroups(t);
    const latest = groups[0];
    const focus = selectedRound == null ? latest : (groups.find(g => g.round === selectedRound) ?? latest);
    const { unresolved } = taskFlow(t);
    return {
        groups,
        latest,
        focus,
        past: !!focus && focus !== latest,
        history: groups.slice(1),
        unresolved,
    };
}

// A completed assignment may still have a live conversation or an unmerged worktree.
// Such exceptions are visible but never change the denominator of the current round.
export function liveThread(s: Snapshot, id: string) {
    return !!(s.busyThreads?.includes(id) || pendingRequest(s.inbox, id) || s.work?.[id]?.some(runningWork));
}

export function settledAssignment(s: Snapshot, a: Assignment) {
    if (!done(a) || a.worktree?.state === 'active') return false;
    const id = current(a)?.thread;
    return !id || !liveThread(s, id);
}

// A number means all rounds through that approval (the original toggle). A pinned round is
// bound to the same approval, so both views reset on approval but survive edits and retries.
export type RoundScope = number | { through: number; round: number };
export function roundView(s: Snapshot, t: Task, allThrough?: RoundScope, selected?: string) {
    const groups = roundGroups(t);
    const latest = groups[0];
    const multiple = groups.length > 1;
    const all = multiple && latest.round === allThrough;
    const pinned =
        multiple && typeof allThrough === 'object' && latest.round === allThrough.through
            ? groups.find(g => g.round === allThrough.round)
            : undefined;
    const focus = pinned ?? latest;
    const past = focus !== latest;
    const byId = new Map<string, (typeof groups)[number]>();
    for (const group of groups) for (const a of group.assignments) byId.set(a.id, group);
    const { rows } = relevantRows(t, latest?.assignments ?? [], s);
    const visible = (a: Assignment) =>
        !multiple ||
        all ||
        byId.get(a.id) === focus ||
        selected === a.id ||
        (rows.has(a) && (!past || byId.get(a.id) !== latest || !settledAssignment(s, a)));
    const previous = groups.slice(1).map(g => g.label + ' · ' + g.done + '/' + g.total);
    const progressOf = (g?: (typeof groups)[number]) =>
        g ? g.label + ' · ' + tr('board.roundProgress', { done: g.done, total: g.total }) : '';
    const progress = all
        ? tr('board.cumulative', { done: t.assignments.filter(done).length, total: t.assignments.length })
        : progressOf(focus);
    return {
        groups,
        byId,
        latest,
        focus,
        past,
        multiple,
        all,
        progress,
        currentProgress: progressOf(latest),
        relevant: rows,
        visible,
        previous,
        assignments: t.assignments.filter(visible),
        toggle: tr(all || past ? 'board.currentRound' : 'board.allRounds'),
        next: all || past ? undefined : latest?.round,
    };
}
