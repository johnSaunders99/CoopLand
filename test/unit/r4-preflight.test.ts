import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { validate } from '../../src/main/collab-mcp';
import { callTaskTool } from '../../src/main/task-tools';
import { fresh, parsePlan, type Input } from '../../src/shared/tasks';
import { planInput } from '../../src/shared/task-plan-blocks';
import { preflight, type Capability, type Environment } from '../../src/shared/task-preflight';
import { PlanChecks } from '../../src/renderer/task-preflight';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function fixture() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/r4-preflight-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const frame = {};
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
    });
    const s = (service = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    ));
    const panel = s.authority.attachPanel();
    const prepare = vi.spyOn(s.worktrees, 'prepare').mockImplementation(async () => {
        throw Error('Unexpected preparation');
    });
    const island = db.settings.islands[0].id;
    s.models[island] = [{ model: 'one', default: true, efforts: ['high'] }];
    const options = { permission: 'ask' as const, model: 'one', effort: 'high' };
    const owner = s.thread(s.create(s.project(root), island, options));
    const task = s.tasks.command({
        op: 'fromThread',
        thread: owner.id,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    const row = (key: string, props: Partial<Input> = {}): Input => ({
        ...fresh(island, key),
        title: key,
        brief: 'Synthetic brief',
        model: 'one',
        writeScope: [key + '/'],
        ...props,
    });
    const declare = (capability: Capability, state: NonNullable<Environment[Capability]>) =>
        panel.command(frame, {
            task,
            action: 'environment',
            confirmed: true,
            capability,
            state,
            revision: t.planRevision ?? 0,
        });
    const approve = () => s.tasks.command({ op: 'approve', task });
    const dispatch = () =>
        s.tasks.command({ op: 'action', action: 'dispatch', task, assignment: t.assignments[0].id });
    return { s, db, t, task, row, options, owner, panel, frame, send, prepare, approve, dispatch, declare };
}
test('a new task revision invalidates availability, not prohibitions or acceptance criteria', async () => {
    const { t, row, approve, declare, panel, dispatch, send } = fixture();
    t.draft = { assignments: [row('A', { requires: ['desktop'] })] };
    await declare('desktop', 'available');
    await declare('git', 'forbidden');
    approve();
    expect(panel.facts(t)).toEqual({ desktop: 'available', git: 'forbidden' });
    t.planRevision!++;
    expect(panel.facts(t)).toEqual({ git: 'forbidden' });
    expect(dispatch).toThrow(/desktop/);
    expect(send).not.toHaveBeenCalled();
    expect(t.assignments[0].requires).toEqual(['desktop']);
});
test('a delayed first prompt checks the live environment again before writing', async () => {
    const { t, row, approve, declare, dispatch, send } = fixture();
    t.draft = { assignments: [row('A', { requires: ['isolatedData'] })] };
    await declare('isolatedData', 'available');
    approve();
    send.mockImplementationOnce(async () => {});
    dispatch();
    const run = send.mock.calls[0][0];
    await declare('isolatedData', 'unsupported');
    expect(() => run.beforePrompt!()).toThrow(/isolatedData/);
});
test('manual acceptance cannot be silently replaced by automatic approval', () => {
    const a = { ...fresh('fixture'), requires: ['manual'] };
    expect(preflight([a])[0].blocked).toBe(true);
    expect(preflight([{ ...a, gate: 'review' }])[0]).toMatchObject({
        blocked: false,
        findings: [{ state: 'manual' }],
    });
});
test('immediate MCP round preview and board grant re-evaluate without starting a worker', async () => {
    const { t, task, row, s, owner, options, declare, send, approve, frame, db } = fixture();
    t.draft = { assignments: [row('A')] };
    approve();
    t.assignments[0].doneBy = 'user';
    t.autoDispatch = true;
    db.settings.budgetAction = 'stop';
    await s.interactive(owner.id, 'Coordinate', options);
    const turn = s.active.get(owner.id)!.localTurn!;
    await declare('desktop', 'available');
    const args = {
        task,
        revision: t.planRevision!,
        requestId: uuid(),
        assignments: [
            row('B', { gate: 'review', budget: 3000, requires: ['desktop'], writeScope: ['out.txt'] }),
        ],
    };
    const preview = s.operations.call(t, owner, turn, 'task_round_preview', args) as {
        token: string;
        preflight: { blocked: boolean }[];
    };
    expect(preview.preflight[0].blocked).toBe(false);
    await declare('desktop', 'unsupported');
    expect(() =>
        s.operations.command(frame, {
            action: 'allow',
            task,
            revision: args.revision,
            token: preview.token,
            confirmed: true,
        }),
    ).toThrow(/desktop/);
    expect(t.authority ?? []).toHaveLength(0);
    expect(t.assignments).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
});

test('opening a draft does not request a repository probe', () => {
    const source = readFileSync('src/renderer/task-draft.tsx', 'utf8');
    expect(source).not.toContain('worktree.available');
    expect(source).toContain('<PlanChecks');
});
test('changing the configured verifier withdraws positive evidence; path aliases still collide', async () => {
    const { db, t, row, approve, declare, dispatch, send } = fixture();
    const project = db.state.projects[0];
    project.verify = { command: 'node check.cjs', timeoutMin: 5 };
    await declare('command', 'available');
    t.draft = { assignments: [row('A', { requires: ['verify'] })] };
    approve();
    project.verify = { command: 'node other.cjs', timeoutMin: 5 };
    expect(dispatch).toThrow(/command/);
    expect(send).not.toHaveBeenCalled();
    const rows = preflight([
        row('X', { writeScope: ['out'], deliverables: ['out/tmp/../report'] }),
        row('Y', { writeScope: ['out'], deliverables: ['out/report'] }),
    ]);
    expect(rows.every(r => r.findings.some(f => f.state === 'collision'))).toBe(true);
});
test('pure matrix: required facts, unsupported desktop, manual evidence and unchanged gates', () => {
    const base = {
        ...fresh('fixture'),
        permission: 'full' as const,
        brief: 'Full Access. Git allowed.',
        allowCommands: true,
        environment: { git: 'available' },
    };
    const rows = [
        { ...base, requires: ['git'] },
        { ...base, key: 'B', requires: ['desktop', 'isolatedData'] },
        { ...base, key: 'C', requires: ['other'] },
        { ...base, key: 'D', gate: 'review' as const },
    ];
    const original = structuredClone(rows);
    const result = preflight(rows, { git: 'forbidden', desktop: 'unsupported' });
    expect(result.map(x => x.blocked)).toEqual([true, true, true, false]);
    expect(result.map(x => x.findings[0].state)).toEqual(['forbidden', 'unsupported', 'unknown', 'manual']);
    expect(preflight(rows, { git: 'available', desktop: 'available' }).map(x => x.blocked)).toEqual([
        false,
        true,
        true,
        false,
    ]);
    expect(
        preflight(rows, { git: 'available', desktop: 'available', isolatedData: 'available' }).map(
            x => x.blocked,
        ),
    ).toEqual([false, false, true, false]);
    expect(rows).toEqual(original);
});
test('configured commands are inputs only; absence, indirect hints and opaque scripts are distinct', () => {
    const a = { ...fresh('fixture'), requires: ['verify'] };
    expect(preflight([a])[0].findings).toContainEqual(
        expect.objectContaining({ blocking: true, state: 'missing' }),
    );
    const cfg = (command: string) => ({ command, timeoutMin: 10 });
    expect(preflight([fresh('fixture')], { git: 'forbidden' }, cfg('echo git'))[0].blocked).toBe(false);
    expect(
        preflight([fresh('fixture')], { git: 'forbidden' }, cfg('node test && git status'))[0].blocked,
    ).toBe(true);
    expect(
        preflight([a], { command: 'available', desktop: 'unsupported' }, cfg('npm run test:e2e'))[0].blocked,
    ).toBe(true);
    expect(preflight([a], { command: 'available', git: 'forbidden' }, cfg('git.exe status'))[0].blocked).toBe(
        true,
    );
    expect(
        preflight([a], { command: 'available', desktop: 'unsupported' }, cfg('npm run e2e'))[0].blocked,
    ).toBe(true);
    expect(preflight([a], {}, cfg('npm test'))[0].blocked).toBe(true);
    expect(preflight([a], { command: 'available' }, cfg('npm test'))[0].blocked).toBe(false);
    expect(preflight([fresh('fixture')], {}, cfg('npm test'))[0].findings).toContainEqual(
        expect.objectContaining({ state: 'unknown', blocking: false }),
    );
});
test('component boundaries, readonly, duplicate outputs, explicit ordering, transitive blockers', () => {
    const a = { ...fresh('fixture'), writeScope: ['out/'], deliverables: ['OUT\\one'] };
    const b = { ...a, key: 'B', deliverables: ['out/one'] };
    expect(preflight([a, b]).every(x => x.blocked)).toBe(true);
    expect(preflight([a, { ...b, dependsOn: ['A'] }]).every(x => !x.blocked)).toBe(true);
    const rows = preflight([
        { ...a, deliverables: ['outside/one'] },
        { ...b, dependsOn: ['A'] },
        { ...a, key: 'C', dependsOn: ['B'], deliverables: [] },
        { ...a, key: 'D', permission: 'read', deliverables: ['out/other'] },
    ]);
    expect(rows.map(x => x.findings.find(f => f.blocking)?.state)).toEqual([
        'scope',
        'dependency',
        'dependency',
        'read',
    ]);
});
test('JSON import keeps prerequisites, rejects malformed ones and ignores forged evidence', async () => {
    const { t, row, approve, send, declare, s } = fixture();
    const a = { ...row('A', { requires: ['git'] }), environment: { git: 'available' } };
    const parse = (x: unknown) =>
        parsePlan('```json\n' + JSON.stringify({ assignments: [x] }) + '\n```', s.db.settings.islands);
    expect(parse({ ...a, requires: 'git' }).assignments).toHaveLength(0);
    const draft = parse(a);
    expect(draft.assignments[0]).toEqual(planInput(a));
    expect(draft.assignments[0]).not.toHaveProperty('environment');
    t.draft = { assignments: draft.assignments };
    await declare('git', 'forbidden');
    const html = renderToStaticMarkup(
        createElement(PlanChecks, { s: s.snapshot(), t, rows: draft.assignments }),
    );
    expect(html).toContain('task-preflight');
    expect(html).toContain('git');
    expect(() => approve()).toThrow(/A.*git/);
    expect(t.phase).toBe('draft');
    expect(send).not.toHaveBeenCalled();
});
test('live denial after approval stops both manual and auto dispatch before worktree or provider', async () => {
    const { t, row, declare, approve, dispatch, s, prepare, send, db } = fixture();
    t.draft = { assignments: [row('G', { isolate: true })] };
    await declare('git', 'available');
    approve();
    const before = db.state.threads.length;
    await declare('git', 'forbidden');
    expect(dispatch).toThrow(/G.*git/);
    t.autoDispatch = true;
    s.tasks.advance(t);
    expect(t.assignments[0].attempts).toEqual([]);
    expect(db.state.threads.length).toBe(before);
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
});
test('manual approval parks only incompatible rows; ordinary legacy row starts once', async () => {
    const { t, row, declare, approve, send, s } = fixture();
    await declare('desktop', 'unsupported');
    t.draft = {
        assignments: [
            row('A', { requires: ['desktop'] }),
            row('B', { dependsOn: ['A'] }),
            row('C'),
            row('D', { deliverables: ['elsewhere/d'] }),
        ],
    };
    t.autoDispatch = true;
    approve();
    s.tasks.advance(t);
    expect(t.assignments.map(x => x.attempts.length)).toEqual([0, 0, 1, 0]);
    expect(send).toHaveBeenCalledTimes(1);
});
test('only a current main frame can declare facts; reset loses availability; recheck retains requirements', async () => {
    const { s, t, task, row, declare, approve, dispatch, send, frame, panel } = fixture();
    const c = {
        action: 'environment' as const,
        confirmed: true as const,
        task,
        revision: 0,
        capability: 'desktop' as const,
        state: 'available' as const,
    };
    await expect(panel.command({}, c)).rejects.toThrow('board_only');
    await expect(panel.command(frame, { ...c, revision: 99 })).rejects.toThrow();
    t.draft = { assignments: [row('A', { requires: ['desktop'] })] };
    expect(approve).toThrow(/desktop/);
    await declare('desktop', 'available');
    approve();
    s.authority.resetPanel();
    expect(dispatch).toThrow(/desktop/);
    expect(send).not.toHaveBeenCalled();
    await declare('desktop', 'available');
    dispatch();
    expect(send).toHaveBeenCalledTimes(1);
    expect(t.assignments[0].requires).toEqual(['desktop']);
});
test('verification configuration and effective permission are rechecked at launch', async () => {
    const { t, row, approve, dispatch, send, db, declare, s } = fixture();
    t.draft = { assignments: [row('A', { deliverables: ['A/report'] })] };
    approve();
    await declare('git', 'forbidden');
    db.state.projects[0].verify = { command: 'git status', timeoutMin: 5 };
    expect(dispatch).toThrow(/git/);
    delete db.state.projects[0].verify;
    expect(() =>
        s.tasks.launch(t, t.assignments[0], 'dispatch', undefined, {
            permission: 'read',
            model: 'one',
            effort: 'high',
        }),
    ).toThrow(/write/);
    expect(send).not.toHaveBeenCalled();
});
test('MCP append preview reports scoped blockers without leaked paths, stored proposal or dispatch', async () => {
    const { t, task, row, owner, s, approve, send, options, declare } = fixture();
    t.draft = { assignments: [row('A')] };
    approve();
    await declare('desktop', 'unsupported');
    await s.interactive(owner.id, 'Coordinate', options);
    const args = {
        requestId: uuid(),
        task,
        revision: t.planRevision!,
        preview: true,
        assignments: [row('B', { requires: ['desktop'], deliverables: ['private/output'] })],
    };
    validate('coopland_append_task_round', args);
    expect(() =>
        validate('coopland_append_task_round', { ...args, environment: { desktop: 'available' } }),
    ).toThrow();
    const before = JSON.stringify(s.db.state);
    const preview = callTaskTool(s, owner, s.active.get(owner.id)!.localTurn!, 'append_task_round', args);
    expect(preview).toMatchObject({
        dispatched: false,
        preflight: [
            {
                key: 'B',
                blocked: true,
                findings: expect.arrayContaining([
                    expect.objectContaining({
                        need: 'desktop',
                        state: 'unsupported',
                        remedy: 'use_supported_host',
                    }),
                ]),
            },
        ],
    });
    expect(JSON.stringify(preview)).not.toContain('private/output');
    expect(JSON.stringify(s.db.state)).toEqual(before);
    expect(send).toHaveBeenCalledTimes(1);
});
