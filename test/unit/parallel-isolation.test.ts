import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fresh, parsePlan, validate, warnings, type Input, type Task } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

test('the coordinator sees when to isolate and the manual merge cost', () => {
    const dir = tempDir(path.resolve('.cache/test/isolation-'));
    const s = new Service(new Store(dir), () => {});
    try {
        s.settings({ ...s.db.settings, checkpoints: { ...s.db.settings.checkpoints, enabled: false } });
        const send = vi.spyOn(s, 'send').mockReturnValue(uuid());
        const task = s.tasks.command({
            op: 'create',
            project: s.project(dir),
            title: 'Plan',
            goal: 'Split',
            island: s.db.settings.islands[0].id,
        }) as string;
        s.tasks.command({ op: 'plan', task });
        expect(send.mock.calls[0][1]).toMatch(/同時改程式.*測試或建置.*"isolate": true.*手動合併.*衝突/);
    } finally {
        s.close();
        vi.restoreAllMocks();
    }
});

const islands = [{ id: 'i', provider: 'codex' as const }];
const models = { i: [{ model: 'fixture', default: true, efforts: ['high'] }] };
const a = { ...fresh('i'), title: 'A', brief: 'Edit', writeScope: ['src/a.ts'] };
const b = { ...a, key: 'B', writeScope: ['test/b.ts'] };
const c = { ...a, key: 'C', writeScope: ['src/c.ts'] };
const advice = (xs: Input[], target = xs[0], task?: Task) =>
    warnings(xs, target, task).filter(m => m.code === 'worktree.parallelWarning');

test('parallel disjoint code scopes get one advisory per draft row without validation errors', () => {
    expect(validate([a, b, c], islands, [], undefined, models)).toEqual([]);
    expect(advice([a, b, c])).toHaveLength(1);
    expect(advice([a, b], b)).toHaveLength(1);
    expect(advice([a, b], a, { maxParallel: 1 } as Task)).toEqual([]);
    expect(advice([a, { ...b, permission: 'read' }])).toEqual([]);
});

test('direct and transitive dependencies serialize writes but siblings can run together', () => {
    const second = { ...b, dependsOn: ['A'] };
    const last = { ...c, dependsOn: ['B'] };
    expect(advice([a, second, last])).toEqual([]);
    expect(advice([a, second, last], last)).toEqual([]);
    expect(advice([a, second, { ...c, dependsOn: ['A'] }], second)).toHaveLength(1);
});

test('docs alone do not suggest isolation', () => {
    const docs = { ...b, writeScope: ['docs/b.md'] };
    expect(advice([a, docs])).toEqual([]);
    expect(advice([{ ...a, writeScope: ['docs/a.md'] }, docs])).toEqual([]);
});

test('explicit isolation survives JSON planning and excludes either side without changing defaults', () => {
    const raw = '```json\n' + JSON.stringify({ assignments: [a, { ...b, isolate: true }] }) + '\n```';
    const { assignments, problems } = parsePlan(raw, islands, [], undefined, models);
    expect(problems).toEqual([]);
    expect(assignments[0].isolate).toBeUndefined();
    expect(assignments[1].isolate).toBe(true);
    for (const row of assignments) expect(advice(assignments, row)).toEqual([]);
});
