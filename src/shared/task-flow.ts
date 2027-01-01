import {
    assignmentLimit,
    assignmentRounds,
    blockers,
    current,
    currentDecision,
    done,
    status,
    type Assignment,
    type Task,
} from './tasks';

// Count approved rows, not attempts, open slots or pending proposals. Pass the
// actual append delta after reuse/rename; edits and retries add zero.
export function boardCapacity(t: Pick<Task, 'assignments'>, added = 0) {
    const used = t.assignments.length;
    return {
        limit: assignmentLimit,
        used,
        remaining: Math.max(0, assignmentLimit - used),
        added,
        fits: Number.isSafeInteger(added) && added >= 0 && used + added <= assignmentLimit,
    };
}

export function flowRounds(t: Pick<Task, 'draft' | 'assignments'>) {
    return assignmentRounds(t).map(group => ({
        ...group,
        inferred: group.assignments.some(a => a.round == null),
        done: group.assignments.filter(done).length,
        total: group.assignments.length,
    }));
}

// Only carry traceable facts across rounds, not old replies, file contents or grants.
// The caller must refresh delivery versions before using these facts for a report.
function reference(a: Assignment, round: number) {
    const attempt = current(a);
    const decision = currentDecision(a);
    return {
        task: a.task,
        id: a.id,
        key: a.key,
        round,
        inferred: a.round == null,
        attempt: attempt?.id,
        turn: attempt?.turns.at(-1),
        version: attempt?.reviewVersion,
        decision: decision && {
            action: decision.action,
            at: decision.at,
            version: decision.version,
            note: decision.note,
        },
    };
}

// Projection only. Never substitute latest.assignments for the whole-board
// readiness, signature, delivery or receipt checks.
export function taskFlow(t: Task) {
    const groups = flowRounds(t);
    const latest = groups.at(0);
    const previous = new Map<string, ReturnType<typeof reference>>();
    const unresolved = [];
    for (const { round, assignments } of groups.slice(1)) {
        for (const a of assignments) {
            const source = reference(a, round);
            previous.set(a.key, source);
            const state = status(t, a);
            if (a.recovery) unresolved.push({ source, reason: 'recovery' });
            else if (state !== 'done') unresolved.push({ source, reason: state });
            if (a.worktree?.state === 'active') unresolved.push({ source, reason: 'unmerged' });
        }
    }

    const members = new Set(latest?.assignments.map(a => a.key));
    const dependencies = [];
    for (const a of latest?.assignments ?? []) {
        const blocked = new Set(blockers(t, a));
        for (const key of a.dependsOn) {
            if (members.has(key)) continue;
            // Keep dangling references visible instead of treating them as delivered.
            const source = previous.get(key);
            dependencies.push({ key, requiredBy: a.key, source, blocked: !source || blocked.has(key) });
        }
    }
    return { latest, dependencies, unresolved };
}
