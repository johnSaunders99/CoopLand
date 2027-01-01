import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { checkedRoute } from '../../src/main/task-changes';
import { taskStatus } from '../../src/main/task-observation';
import { AssignmentEditor } from '../../src/renderer/task-draft';
import { planConfig, planReview } from '../../src/shared/task-plan-blocks';
import { fresh, type Task } from '../../src/shared/tasks';
import type { Input } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

let s: Service, t: Task, rows: Input[];
beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/fast-plan-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const [i, j] = db.settings.islands;
    const acp = {
        ...j,
        provider: 'acp' as const,
        id: uuid(),
        name: 'Fixture',
        args: ['acp'],
        model: 'agent',
    };
    db.settings.islands.push(acp);
    s = new Service(db, () => {});
    s.models[i.id] = [
        { model: 'supported', default: true, efforts: ['high'], fastTier: 'priority' },
        { model: 'standard', default: false, efforts: ['high'] },
    ];
    s.models[j.id] = [{ model: 'supported', default: true, efforts: ['high'], fastTier: 'priority' }];
    s.models[acp.id] = [{ model: 'agent', default: true, efforts: ['high'] }];
    const task = s.tasks.command({
        op: 'create',
        project: s.project(root),
        island: i.id,
        title: 'Test',
        goal: 'Plan',
    }) as string;
    t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const row = (island: string, model: string, key: string): Input => ({
        ...fresh(island, key),
        model,
        title: key,
        brief: 'Test',
    });
    rows = [
        row(i.id, 'supported', 'A'),
        row(i.id, 'standard', 'B'),
        row(j.id, 'supported', 'C'),
        row(acp.id, 'agent', 'D'),
    ];
    t.draft = { assignments: rows };
    vi.spyOn(s, 'send').mockReturnValue(uuid());
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
test('plan and repair describe Fast per exact model, not by provider name or a foreign tier', () => {
    for (const op of ['plan', 'repair'] as const) {
        s.tasks.command({ op, task: t.id });
        const prompt = vi.mocked(s.send).mock.calls.at(-1)![1];
        expect(prompt).toContain('fastSupported={"supported":true,"standard":false}');
        expect(prompt).toContain('fastSupported={"supported":false}');
        expect(prompt).toContain('fastSupported={"agent":false}');
        expect(JSON.parse(prompt.split('\n').at(-1)!).assignments[0]).not.toHaveProperty('fast');
        t.coordinator!.planning = false;
    }
});

test('board preference only selects supported Codex; no settings transferred', () => {
    t.codexFast = true;
    const snapshot = s.snapshot();
    const caller = s.thread(s.create(t.project, rows[0].island));
    const flags = taskStatus(s, t, caller, { task: t.id }).assignments.map(a => [
        a.requested.fast,
        a.requested.fastSupported,
    ]);
    expect(flags).toEqual([
        [true, true],
        [false, false],
        [false, false],
        [false, false],
    ]);
    const html = renderToStaticMarkup(
        h(AssignmentEditor, {
            s: snapshot,
            t,
            xs: rows,
            started: new Map(),
            issues: new Map(),
            set: () => {},
        }),
    );
    expect(html.match(/data-testid="draft-fast"/g)).toHaveLength(4);
    expect(html).not.toContain('config-risk');
    s.tasks.command({
        op: 'confirmPlan',
        task: t.id,
        phase: 'draft',
        revision: 0,
        full: [],
        configReview: planReview(snapshot, t, rows),
    });
    expect(t.assignments.map(a => planConfig(snapshot, t, a).fast)).toEqual([true, false, false, false]);
    for (const a of t.assignments) {
        expect(a.fast).toBeUndefined();
        expect(a).toMatchObject({ gate: 'auto', permission: 'ask', effort: 'high', attempts: [] });
    }
    expect(s.send).not.toHaveBeenCalled();
});

test('explicit Fast blocks unsupported and unknown models; off is allowed for Codex', () => {
    t.codexFast = true;
    expect(() => checkedRoute(s, rows[1], false)).not.toThrow();
    for (const row of rows.slice(1)) expect(() => checkedRoute(s, row, true)).toThrow();
    s.models[rows[0].island] = [];
    expect(planConfig(s.snapshot(), t, rows[0]).fast).toBe(false);
    expect(() => checkedRoute(s, rows[0], true)).toThrow();
    expect(s.send).not.toHaveBeenCalled();
});
