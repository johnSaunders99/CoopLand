import { expect, test, vi } from 'vitest';
import {
    PlanWriter,
    editorRows,
    planDiff,
    proposedPlan,
    type LocalPlan,
} from '../../src/shared/task-plan-diff';
import { fresh, type Task, type Input } from '../../src/shared/tasks';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { PlanDiff } from '../../src/renderer/task-plan-diff';
import type { Snapshot } from '../../src/shared/types';
import { tr } from '../../src/shared/i18n';

const row = (key: string, p: Partial<Input> = {}) => ({
    ...fresh('one', key),
    title: key,
    brief: 'Build',
    ...p,
});
const task = { phase: 'draft', id: 'task', planRevision: 4, assignments: [] } as unknown as Task;
const edit = (title: string) => ({ assignments: [row('A', { title })], excluded: [] });

test('diff separates edits from additions and removals, showing both access modes and retained policy', () => {
    const current = [row('A', { permission: 'read' }), row('B'), row('D')];
    const incoming = [row('A', { permission: 'full', brief: 'Verify' }), row('C'), row('D')];
    const diff = planDiff(current, incoming);
    expect(diff.added).toEqual([row('C')]);
    expect(diff.removed).toEqual([row('B')]);
    expect(diff.unchanged).toBe(1);
    expect(diff.changed[0].fields).toEqual(['permission', 'brief']);
    const html = renderToStaticMarkup(
        createElement(PlanDiff, {
            current,
            incoming,
            baseline: [],
            s: { settings: { islands: [] } } as unknown as Snapshot,
        }),
    );
    for (const key of ['chat.readOnly', 'chat.fullAccess', 'task.protectedField', 'task.manualField'])
        expect(html).toContain(tr(key));
    expect(html).toContain('Verify');
});
test('same island keeps edited limits, review, isolation and exclusion, and changing islands never carries full access', () => {
    const old = [
        row('A', { permission: 'full', gate: 'review', budget: 4000, isolate: true }),
        row('B', { permission: 'read' }),
        row('C'),
    ];
    const next = [row('A', { title: 'Next' }), row('B', { island: 'two' }), row('C', { permission: 'full' })];
    const result = proposedPlan(old, next, [row('A'), row('B'), row('C')], ['A', 'B']);
    expect(result.excluded).toEqual(['A']);
    expect(result.assignments[0]).toEqual({ ...old[0], title: 'Next' });
    expect(result.assignments.map(a => a.permission)).toEqual(['full', 'read', 'ask']);
    expect(
        proposedPlan(old, [row('A', { island: 'two', permission: 'full' })], []).assignments[0].permission,
    ).toBe('ask');
    expect(next[2].permission).toBe('full');
});
test('one writer serializes blur and submit, coalesces keystrokes and ignores delayed snapshots', async () => {
    const writes: LocalPlan[] = [];
    let release!: () => void;
    const writer = new PlanWriter(
        async v => {
            writes.push(v);
            if (writes.length === 1)
                await new Promise<void>(resolve => {
                    release = resolve;
                });
        },
        () => {},
    );
    writer.edit(edit('a'), task);
    const blur = writer.flush(4);
    await Promise.resolve();
    writer.edit(edit('ab'), task);
    writer.edit(edit('abc'), { ...task, planRevision: 5 });
    const submit = writer.flush(5);
    expect(writes).toHaveLength(1);
    expect(writer.view(task)?.assignments[0].title).toBe('abc');
    release();
    expect(await Promise.all([blur, submit])).toEqual([6, 6]);
    expect(writes.map(v => [v.revision, v.assignments[0].title])).toEqual([
        [4, 'a'],
        [5, 'abc'],
    ]);
    expect(writer.local).toBeUndefined();
    expect(writer.view({ ...task, planRevision: 5 })?.assignments[0].title).toBe('abc');
    expect(writer.view({ ...task, planRevision: 7 })).toBeUndefined();
});
test('failure retains the most recent changes and retry explicitly targets the reviewed revision', async () => {
    const send = vi.fn().mockRejectedValueOnce(Error('write')).mockResolvedValueOnce(undefined);
    const w = new PlanWriter(send, () => {});
    w.edit(edit('before'), task);
    const first = w.flush(4);
    w.edit(edit('after'), task);
    await expect(first).rejects.toThrow('write');
    expect(w.error).toContain('write');
    expect(w.view({ ...task, planRevision: 9 })?.assignments[0].title).toBe('after');
    w.retry({ ...task, planRevision: 9 });
    expect(await w.flush(9)).toBe(10);
    expect(send.mock.calls[1][0]).toMatchObject({ ...edit('after'), revision: 9 });
});
test('an assignment starting mid-edit becomes immutable without hiding conflicting local work', () => {
    const a = { ...row('A'), attempts: [{}], id: 'old' };
    const active = {
        ...task,
        phase: 'active',
        assignments: [a],
        roundDraft: [row('A', { title: 'Change' }), row('B')],
    } as Task;
    expect(editorRows(active).map(a => a.title)).toEqual(['A', 'Change', 'B']);
    expect(editorRows({ ...active, roundDraft: [row('A'), row('B')] })[0]).toBe(a);
});
