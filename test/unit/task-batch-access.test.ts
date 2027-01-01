import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid, validOptions } from '../../src/main/store';
import { TaskPage } from '../../src/renderer/task-page';
import { countText, setLanguage, tr } from '../../src/shared/i18n';
import {
    batchAccess,
    fresh,
    planChoices,
    startedAssignments,
    validate,
    type Input,
} from '../../src/shared/tasks';
import type { Island, Permission } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

function setup() {
    const root = tempDir(path.resolve('.cache/test/task-batch-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const s = (service = new Service(new Store(root), () => {}));
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    const [codex, claude] = cfg.islands;
    const acp: Island = { ...codex, id: uuid(), name: 'A', provider: 'acp', args: ['acp'] };
    const dsh = { ...acp, id: uuid(), name: 'B', preset: 'dsh', args: ['--profile', 'acp'] };
    const islands = [codex, claude, acp, dsh];
    s.settings({ ...cfg, islands });
    taskCatalog(s);
    for (const i of islands) s.pool.set(i.id, { async send() {}, async stop() {}, close() {} });
    const task = s.tasks.command({
        op: 'create',
        project: s.project(root),
        title: 'Round',
        goal: 'Check',
        island: codex.id,
        permission: 'ask',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const save = (assignments: Input[]) =>
        s.tasks.command({ op: t.phase === 'draft' ? 'draft' : 'edit', task, assignments });
    const approve = () => s.tasks.command({ op: 'approve', task });
    const batch = (xs: Input[], permission: 'ask' | 'full', skip: string[] = []) =>
        batchAccess(xs, islands, startedAssignments(t), new Set(skip), permission);
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                t,
                s: s.snapshot(),
                now: Date.now(),
                open: () => {},
                act: async () => {},
                answer: () => {},
                leave: () => {},
            }),
        );
    return { s, t, root, islands, codex, claude, acp, dsh, save, approve, batch, render };
}
const row = (key: string, island: Island, permission: Permission = 'ask'): Input => ({
    ...fresh(island.id, key),
    title: key,
    brief: 'Check',
    permission,
});
const access = (xs: Input[]) => xs.map(x => x.permission);

test('preview counts only changes; cancel leaves the draft alone and neither direction upgrades read', () => {
    const { codex, acp, claude, dsh, batch } = setup();
    const xs = [
        row('A', acp),
        { ...row('B', codex), dependsOn: ['A'], model: 'model', budget: 4500, isolate: true },
        row('C', claude, 'read'),
        row('D', dsh, 'full'),
        row('E', claude),
    ];
    const original = structuredClone(xs);
    const preview = batch(xs, 'full', ['E']);
    expect(preview).toMatchObject({ changed: 2, acp: 1 });
    expect(xs).toEqual(original);
    expect(preview.assignments).toEqual(xs.map((x, i) => (i < 2 ? { ...x, permission: 'full' } : x)));
    expect(batch(preview.assignments, 'full', ['E']).changed).toBe(0);
    const ask = batch(preview.assignments, 'ask', ['A']);
    expect(ask.changed).toBe(2);
    expect(access(ask.assignments)).toEqual(['full', 'ask', 'read', 'ask', 'ask']);
});

test('the real draft starts on keep; the confirmation separates ACP Turbo from native full access', () => {
    const { save, render, codex, acp, claude, dsh } = setup();
    save([row('A', acp), row('B', codex), row('C', claude), row('D', codex, 'read'), row('E', dsh, 'full')]);
    const html = render();
    expect(html.split('<fieldset')[0]).toContain(tr('task.batchAccess'));
    expect(html).toContain('data-testid="batch-access"><option value="keep" selected=""');
    const dialog = html.split('<dialog')[1].split('</dialog>')[0];
    expect(dialog).not.toMatch(/\bopen=/);
    expect(dialog).toContain(countText('task.batchConfirm', 3));
    expect(dialog).toContain(tr('models.turbo') + ' × 1');
    expect(dialog).toContain(tr('chat.fullAccess') + ' × 2');
    expect(dialog).toContain('會自動批准檔案修改和指令');
    const cards = html.split('<fieldset').slice(1);
    expect(cards[0]).toContain(tr('models.turboOption'));
    expect(cards[0]).not.toContain('value="read"');
    expect(cards[1]).toContain(tr('chat.fullAccess'));
    expect(cards[3]).toContain('value="read" selected=""');
    expect(cards[3]).toContain('value="' + acp.id + '" disabled=""');
});

test('manual exceptions survive saving, reopening and approval; dispatch sends full, never a Turbo mode', () => {
    const { s, t, root, codex, claude, acp, dsh, batch, save, approve } = setup();
    const xs = [row('A', acp), row('B', codex), row('C', claude), row('D', dsh), row('E', codex, 'read')];
    const edited = batch(xs, 'full').assignments;
    edited[2] = { ...edited[2], permission: 'ask' };
    save(edited);
    const saved = new Store(root).state.tasks.find(x => x.id === t.id)!;
    expect(access(saved.draft!.assignments)).toEqual(['full', 'full', 'ask', 'full', 'read']);
    expect(t.assignments).toHaveLength(0);
    approve();
    expect(access(t.assignments)).toEqual(access(saved.draft!.assignments));
    expect(t.coordinator?.options.permission).toBe('ask');
    for (const a of t.assignments) {
        const id = s.tasks.launch(t, a, 'dispatch');
        expect(s.thread(id).options.permission).toBe(a.permission);
        expect(s.thread(id).options.mode).not.toBe('turbo');
        s.active.get(id)!.n.end('completed');
    }
    expect(fresh(acp.id, 'F').permission).toBe('ask');
});

test('active editing uses current attempts, not a stale copy; history cannot be changed through the engine', () => {
    const { s, t, codex, claude, acp, save, approve, batch } = setup();
    const xs = [row('A', acp), row('B', claude), row('C', codex), row('D', acp)];
    save(xs);
    approve();
    const stale = structuredClone(t.assignments);
    const first = s.tasks.launch(t, t.assignments[0], 'dispatch');
    s.active.get(first)!.n.end('failed');
    s.tasks.launch(t, t.assignments[1], 'dispatch');
    const next = batch(stale, 'full', ['C']);
    expect(next.changed).toBe(1);
    expect(access(next.assignments)).toEqual(['ask', 'ask', 'ask', 'full']);
    expect(() => save(xs.map(x => ({ ...x, permission: 'full' })))).toThrow(
        tr('engine.startedAssignmentsCannotBeChanged'),
    );
    save(next.assignments);
    expect(access(t.assignments)).toEqual(['ask', 'ask', 'ask', 'full']);
    expect(t.assignments.map(a => a.attempts.length)).toEqual([1, 1, 0, 0]);
});

test('batch edits obey planChoices and do not hide missing islands, bad efforts or planner permissions', () => {
    const { s, t, islands, acp, batch, save, approve } = setup();
    for (const island of islands) {
        const a = row('A', island);
        for (const permission of ['full', 'ask'] as const) {
            const xs = batch(
                [{ ...a, permission: permission === 'full' ? 'ask' : 'full' }],
                permission,
            ).assignments;
            expect(access(xs)).toEqual([permission]);
            expect(planChoices(island).permissions).toContain(permission);
            expect(validate(xs, islands, [], undefined, s.models)).toEqual([]);
            expect(() =>
                validOptions(
                    { permission, model: '', effort: a.effort },
                    island.provider,
                    island.preset,
                    s.models[island.id],
                ),
            ).not.toThrow();
        }
    }
    const bad = [
        row('A', acp, 'read'),
        { ...row('B', acp), island: 'missing' },
        { ...row('C', acp), effort: 'max' },
        { ...row('D', acp), permission: 'turbo' as Permission },
    ];
    const { assignments } = batch(bad, 'full');
    expect(access(assignments)).toEqual(['read', 'ask', 'full', 'turbo']);
    const errors = validate(assignments, islands, [], undefined, s.models);
    expect(errors).toHaveLength(4);
    save(assignments);
    expect(t.draft?.problemsMsg).toEqual(errors);
    expect(approve).toThrow();
    expect(t.phase).toBe('draft');
});

test('live validation accepts registered paths only, even before saving or receiving engine diagnostics', () => {
    const { s, t, codex, render } = setup();
    vi.stubGlobal('window', {});
    const project = s.db.state.projects.find(p => p.id === t.project)!;
    const a = row('A', codex);
    t.draft = { assignments: [a] };
    const file = 'E:/Shared/log.md';
    for (const key of ['writeScope', 'deliverables'] as const) {
        a[key] = [file];
        project.extra = ['E:/Shared'];
        expect(render()).not.toContain('role="alert"');
        project.extra = ['E:/Shared-backup'];
        expect(render()).toContain(tr('plan.useAProjectRelativePath'));
        delete project.extra;
        expect(render()).toContain('role="alert"');
        a[key] = [];
    }
});

test('confirmation binds the exact selected access keys and the saved revision', () => {
    const { s, t, codex, acp, render } = setup();
    const assignments = [row('A', codex, 'full'), row('B', acp, 'full'), row('C', codex, 'read')];
    s.tasks.command({
        op: 'autosave',
        task: t.id,
        revision: 0,
        phase: 'draft',
        assignments,
        excluded: ['B'],
    });
    const confirm = {
        op: 'confirmPlan' as const,
        phase: 'draft' as const,
        task: t.id,
        revision: t.planRevision!,
        full: ['A'],
    };
    expect(render()).toContain(tr('task.confirmAccess', { keys: 'A' }));
    expect(() => s.tasks.command({ ...confirm, full: [] })).toThrow();
    expect(() => s.tasks.command({ ...confirm, full: ['A', 'B'] })).toThrow();
    s.tasks.command({
        op: 'autosave',
        task: t.id,
        revision: confirm.revision,
        phase: 'draft',
        assignments,
        excluded: ['A'],
    });
    expect(() => s.tasks.command(confirm)).toThrow();
    s.tasks.command({ ...confirm, revision: t.planRevision!, full: ['B'] });
    expect(t.assignments.map(a => a.key)).toEqual(['B', 'C']);
    expect(access(t.assignments)).toEqual(['full', 'read']);
});
