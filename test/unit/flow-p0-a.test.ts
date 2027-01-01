import { expect, test } from 'vitest';
import { boardCapacity, flowRounds, taskFlow } from '../../src/shared/task-flow';
import { planInput } from '../../src/shared/task-plan-blocks';
import {
    allDone,
    assignmentRounds,
    current,
    currentDecision,
    parsePlan,
    roundDelta,
    signature,
    validate,
} from '../../src/shared/tasks';
import { flowMarker, flowNote, flowP0, passFlowReview } from '../fixtures/flow-p0';

test.each([
    { size: 128, rounds: 8, count: 5, legacy: false },
    { size: 97, rounds: 6, count: 11, legacy: false },
    { size: 128, rounds: 8, count: 5, legacy: true },
] as const)('round membership and progress: $size, inferred=$legacy', options => {
    const { size, count, rounds, legacy } = options;
    const { task, history, latest, pending, logs } = flowP0(options);
    const before = structuredClone(task);
    expect(history).toHaveLength(size - count);
    expect(flowRounds(task)).toHaveLength(rounds);
    expect(taskFlow(task).latest).toEqual({
        round: rounds,
        assignments: latest,
        inferred: legacy,
        total: count,
        done: count - 1,
    });
    expect(flowRounds(task).map(r => r.assignments)).toEqual(assignmentRounds(task).map(r => r.assignments));
    expect(task.assignments.map(a => logs[current(a)!.thread][0].data.text)).toEqual(
        task.assignments.map(a => flowMarker(a.key)),
    );
    expect(allDone(task)).toBe(false);
    expect(task).toEqual(before);
    passFlowReview(pending);
    expect(taskFlow(task).latest?.done).toBe(count);
    expect(allDone(task)).toBe(true);
    expect(signature(task)).not.toBe(signature(before));
});

test('cross-round decisions bind to the actual attempt, turn and version; old replies stay out', () => {
    const { task, latest, dependency, workspace, pending } = flowP0({ unmerged: true });
    passFlowReview(pending);
    const attempt = current(dependency)!;
    const { dependencies, unresolved } = taskFlow(task);
    expect(dependencies).toHaveLength(1);
    expect(dependencies[0]).toMatchObject({
        key: dependency.key,
        requiredBy: latest[0].key,
        blocked: false,
        source: {
            id: dependency.id,
            task: task.id,
            round: 1,
            attempt: attempt.id,
            turn: attempt.turns[0],
            decision: { action: 'pass', version: attempt.reviewVersion, note: flowNote },
        },
    });
    expect(unresolved).toMatchObject([{ source: { key: workspace.key }, reason: 'unmerged' }]);
    expect(JSON.stringify({ dependencies, unresolved })).not.toContain('REPLY[');
    expect(allDone(task)).toBe(true);
    const prior = signature(task);
    attempt.reviewVersion = 'v2';
    expect(currentDecision(dependency)).toBeUndefined();
    expect(taskFlow(task).dependencies[0]).toMatchObject({
        blocked: true,
        source: { version: 'v2', decision: undefined },
    });
    expect(allDone(task)).toBe(false);
    expect(signature(task)).not.toBe(prior);
    expect(taskFlow(task).latest?.done).toBe(5);
});

test('a missing or unmerged prerequisite cannot masquerade as a completed dependency', () => {
    const { task, latest, workspace } = flowP0({ legacy: true, unmerged: true });
    latest[1].dependsOn = [workspace.key, latest[0].key, 'missing'];
    expect(taskFlow(task).dependencies).toMatchObject([
        { blocked: false, source: { inferred: true } },
        { key: workspace.key, blocked: true },
        { key: 'missing', source: undefined, blocked: true },
    ]);
    workspace.worktree!.state = 'merged';
    expect(taskFlow(task).dependencies[1].blocked).toBe(false);
    expect(taskFlow(task).unresolved).toEqual([]);
});

test.each(['failed', 'stopped', 'review', 'verifying'] as const)(
    'history still gates reporting: %s',
    state => {
        const { task, workspace, pending } = flowP0();
        passFlowReview(pending);
        const r = current(workspace)!;
        if (state === 'review') workspace.gate = 'review';
        else if (state === 'verifying')
            r.verify = { id: 'check', command: 'fixture', at: 1, status: 'running' };
        else r.status = state;
        expect(taskFlow(task).unresolved).toMatchObject([{ reason: state, source: { key: workspace.key } }]);
        expect(taskFlow(task).latest?.done).toBe(5);
        expect(allDone(task)).toBe(false);
    },
);

test('capacity counts the net batch, not concurrency, retries or edits', () => {
    const { task, history, latest } = flowP0();
    const before = { assignments: history };
    expect(boardCapacity(before, 5)).toEqual({ used: 123, remaining: 5, added: 5, limit: 128, fits: true });
    expect(boardCapacity(before, 6).fits).toBe(false);
    expect(boardCapacity(task, 1).fits).toBe(false);
    expect(boardCapacity(task, -1).fits).toBe(false);
    const delta = roundDelta([planInput(history[0]), ...latest.map(planInput)], history);
    expect(boardCapacity(before, delta.assignments.length).fits).toBe(true);
    expect(delta.assignments).toHaveLength(5);
    latest[0].title = 'Edit';
    latest[0].attempts.push({ ...current(latest[0])!, id: 'retry', n: 2 });
    expect(boardCapacity(task)).toMatchObject({ used: 128, remaining: 0, fits: true });
    expect(taskFlow(task).latest?.total).toBe(5);
    expect(taskFlow({ ...task, assignments: [] })).toEqual({
        latest: undefined,
        dependencies: [],
        unresolved: [],
    });
});

test('oversized JSON keeps the original but cannot be approved as a 128-row prefix', () => {
    const { task } = flowP0();
    const rows = task.assignments.map(planInput);
    const islands = [{ id: rows[0].island, provider: 'codex' as const }];
    const models = { [rows[0].island]: [{ model: 'fixture', default: true, efforts: ['high'] }] };
    const block = () => '```json\n' + JSON.stringify({ assignments: rows }) + '\n```';
    expect(parsePlan(block(), islands, [], undefined, models).assignments).toHaveLength(128);
    expect(validate(rows, islands, [], undefined, models)).toEqual([]);
    rows.push({ ...rows[0], key: 'EXCESS' });
    const raw = block();
    expect(parsePlan(raw, islands, [], undefined, models)).toEqual({
        raw,
        assignments: [],
        problems: [{ code: 'plan.invalidListOrMoreThan128Assignments' }],
    });
});
