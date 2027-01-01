import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { fresh, planTurn, renameRound, type Input } from '../../src/shared/tasks';
import { tr, t as translate, languages } from '../../src/shared/i18n';
import { threadTitle } from '../../src/shared/i18n/legacy';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskPage } from '../../src/renderer/task-page';
import type { Event } from '../../src/shared/types';

// After the first round, a plan the coordinator gives in its conversation can open the task's next round: it is
// offered once, keys that clash are renamed, and nothing joins the task until an edit naming that turn is approved.
let root: string, s: Service, project: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/next-round-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    s = new Service(new Store(root), () => {});
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    s.settings(cfg);
    taskCatalog(s);
    project = s.project(root);
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
});
const claude = () => s.db.settings.islands.find(i => i.provider === 'claude')!.id;
let seq = 0;
const ev = (turnId: string, kind: Event['kind'], data: Event['data'], threadId = 'th'): Event => ({
    seq: ++seq,
    at: Date.now(),
    threadId,
    turnId,
    kind,
    data,
});
const plan = (xs: Partial<Input>[]) =>
    'Here is the plan.\n\n```json\n' + JSON.stringify({ assignments: xs }) + '\n```';
const reply = (turn: string, text: string, status = 'completed', threadId = 'th') => [
    ev(turn, 'turn.started', {}, threadId),
    ev(turn, 'message.done', { role: 'assistant', id: 'm-' + turn, text }, threadId),
    ev(turn, 'turn.ended', { status }, threadId),
];
const row = (key: string, p: Partial<Input> = {}): Input => ({
    ...fresh(claude(), key),
    title: 'Do ' + key,
    brief: 'Brief ' + key,
    writeScope: ['src/' + key.toLowerCase() + '/'],
    ...p,
});

function discussion() {
    const task = s.tasks.command({
        op: 'create',
        project,
        title: 'Draft',
        goal: 'Review scope',
        island: claude(),
        permission: 'read',
    }) as string;
    const id = s.tasks.command({ op: 'discuss', task }) as string;
    const th = s.thread(id),
        t = s.tasks.task(task);
    const finish = (turn: string, body: string, status = 'completed') => {
        for (const e of reply(turn, body, status, id)) s.db.add(id, turn, e.kind, e.data);
        s.tasks.event(th, turn, 'turn.ended', { status });
    };
    return { task, id, th, t, finish };
}
test('discussion before planning reuses a coordinator, carries the goal and does not launch work', async () => {
    const { task, id, th, t } = discussion();
    expect(th.options.permission).toBe('read');
    expect(s.active.size).toBe(0);
    expect(s.tasks.command({ op: 'discuss', task })).toBe(id);
    s.pool.set(id, { async send() {}, async stop() {}, close() {} });
    await s.interactive(id, 'Wait for details', th.options);
    const run = s.active.get(id)!;
    expect(run.text).toContain(t.goal);
    expect(run.text).toContain('Wait for details');
    expect(s.db.logs[id].find(e => e.kind === 'message.done')?.data.text).toBe('Wait for details');
    expect(() => s.tasks.command({ op: 'plan', task })).toThrow();
    expect(t.coordinator?.planning).toBeFalsy();
    run.n.end('completed');
    expect(t.draftOffer).toBeUndefined();
    expect(t.assignments).toEqual([]);
});
test('fake CLI: an early plan can be discussed, revised and accepted without creating another thread or dispatching', async () => {
    const task = s.tasks.command({
        op: 'create',
        title: 'Early',
        goal: '[[fake:plan]] Review scope',
        project,
        island: claude(),
    }) as string;
    const t = s.tasks.task(task);
    const wait = () => vi.waitFor(() => expect(s.active.size).toBe(0), { timeout: 10000, interval: 25 });
    s.tasks.command({ op: 'plan', task });
    await wait();
    expect(t.draft?.assignments).toHaveLength(3);
    const id = t.coordinator!.thread!,
        th = s.thread(id),
        session = th.remote;
    expect(session).toBeTruthy();
    expect(s.tasks.command({ op: 'discuss', task })).toBe(id);
    const edits = structuredClone(t.draft!.assignments);
    edits[0].title = 'Manual edit';
    s.tasks.command({ op: 'draft', task, assignments: edits });
    await s.interactive(id, 'Clarify requirements before dispatch.', th.options);
    await wait();
    expect(t.draft!.assignments[0].title).toBe('Manual edit');
    s.tasks.command({ op: 'plan', task });
    await wait();
    expect(th.remote).toBe(session);
    expect(t.draft!.assignments[0].title).toBe('Manual edit');
    const turn = t.draftOffer!.turn;
    expect(turn).not.toBe(t.draftTurn);
    s.tasks.command({ op: 'replaceDraft', task, turn });
    expect(t.draft!.assignments[0].title).not.toBe('Manual edit');
    expect(t.assignments).toHaveLength(0);
    expect(t.phase).toBe('draft');
    expect(s.db.state.threads).toHaveLength(1);
    s.tasks.command({ op: 'delete', task });
    expect(threadTitle('zh-TW', s.db.state, th)).toBe('Early · 協調者');
    // Simulate the detached state written by the previous version, with real fixture events on disk.
    th.title = '';
    delete th.titleMsg;
    s.db.save();
    expect(new Store(root).state.threads[0].title).toBe('Early · 協調者');
});
test('draft revisions require a current explicit choice, preserve edits on failure and dispatch only after approval', () => {
    vi.stubGlobal('window', {});
    try {
        const { task, id, t, finish } = discussion();
        const render = () =>
            renderToStaticMarkup(
                createElement(TaskPage, {
                    t,
                    s: s.snapshot(),
                    now: Date.now(),
                    open: () => {},
                    leave: () => {},
                    answer: () => {},
                    act: async () => {},
                }),
            );
        const send = vi.spyOn(s, 'send').mockReturnValue('turn');
        s.tasks.command({ op: 'plan', task });
        finish('first', plan([row('A')]));
        expect(t.draftTurn).toBe('first');
        s.tasks.command({ op: 'draft', task, assignments: [row('A', { title: 'Manual' })], excluded: ['A'] });
        const original = structuredClone(t.draft);
        s.tasks.command({ op: 'repair', task });
        finish('stop', plan([row('B')]), 'interrupted');
        expect(t.draft).toEqual(original);
        expect(t.draftOffer).toBeUndefined();
        finish('chat', 'Just discussing.');
        expect(t.draftOffer).toBeUndefined();
        s.tasks.command({ op: 'plan', task });
        expect(send.mock.calls.at(-1)![0]).toBe(id);
        expect(send.mock.calls.at(-1)![1]).toContain(tr('task.useDiscussion'));
        finish('bad', 'No plan');
        expect(() => s.tasks.command({ op: 'replaceDraft', task, turn: 'bad' })).toThrow();
        expect(t.draft).toEqual(original);
        s.tasks.command({ op: 'keepDraft', task, turn: 'bad' });
        s.tasks.command({ op: 'plan', task });
        finish('second', plan([row('B')]));
        expect(t.draft).toEqual(original);
        expect(t.draftExcluded).toEqual(['A']);
        expect(() => s.tasks.command({ op: 'approve', task })).toThrow();
        const html = render();
        expect(html).toContain(tr('task.discuss'));
        expect(html).toContain(tr('task.replaceDraft'));
        expect(html).toContain('Manual');
        expect(html).toContain('Do B');
        expect(new Store(root).state.tasks[0].draftOffer?.turn).toBe('second');
        s.tasks.command({ op: 'keepDraft', task, turn: 'second' });
        expect(t.draft).toEqual(original);
        finish('third', plan([row('C')]));
        expect(() => s.tasks.command({ op: 'replaceDraft', task, turn: 'second' })).toThrow();
        s.tasks.command({ op: 'replaceDraft', task, turn: 'third' });
        expect(t.draft?.assignments.map(a => a.key)).toEqual(['C']);
        expect(t.draftExcluded).toBeUndefined();
        expect(t.draftOffer).toBeUndefined();
        expect(t.phase).toBe('draft');
        expect(t.assignments).toEqual([]);
        expect(send).toHaveBeenCalledTimes(4);
        t.autoDispatch = false;
        s.tasks.command({ op: 'approve', task });
        expect(t.assignments.map(a => a.key)).toEqual(['C']);
        expect(() => s.tasks.nextPlan(task)).toThrow();
    } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    }
});
test('deleting a task retains its final localized coordinator name or an explicit rename', () => {
    for (const custom of [false, true]) {
        const { task, th, id, t } = discussion();
        t.title = 'Final';
        if (custom) s.rename(id, 'Chosen');
        s.tasks.command({ op: 'delete', task });
        expect(th.task).toBeUndefined();
        expect(th.role).toBeUndefined();
        const state = new Store(root).state;
        for (const lang of languages)
            expect(
                threadTitle(
                    lang,
                    state,
                    state.threads.find(x => x.id === id)!,
                ),
            ).toBe(custom ? 'Chosen' : 'Final' + translate(lang, 'engine.coordinator'));
    }
});
test('legacy orphan titles require both the planning marker and a matching localized prompt', () => {
    for (const lang of languages) {
        const id = s.create(project, claude());
        s.db.add(id, 'one', 'message.done', {
            role: 'user',
            text: translate(lang, 'prompt.plan', { task: 'Legacy', root: 'folder' }),
        });
        s.db.add(id, 'one', 'turn.ended', { status: 'completed', planning: true });
    }
    const ordinary = s.create(project, claude());
    s.db.add(ordinary, 'two', 'message.done', {
        role: 'user',
        text: tr('prompt.plan', { task: 'Not a task' }),
    });
    s.db.add(ordinary, 'three', 'turn.ended', { planning: true });
    const state = new Store(root).state;
    for (const th of state.threads) expect(th.title).toBe(th.id === ordinary ? '' : 'Legacy · 協調者');
    expect(new Store(root).state.threads).toEqual(state.threads);
});

test('planTurn finds the latest finished plan, not an unfinished turn, a subagent or a plain reply', () => {
    const events = [
        ...reply('first', plan([{ key: 'A' }])),
        ...reply('summary', 'All done. Next I would fix the output.'),
        ...reply('stopped', plan([{ key: 'X' }]), 'interrupted'),
        ev('sub', 'message.done', {
            role: 'assistant',
            id: 's',
            parent: 'tool-1',
            text: plan([{ key: 'Y' }]),
        }),
        ev('sub', 'turn.ended', { status: 'completed' }),
    ];
    expect(planTurn(events)?.turn).toBe('first');
    expect(planTurn([...events, ...reply('second', plan([{ key: 'B' }]))])?.turn).toBe('second');
    expect(planTurn(reply('only', 'No json here.'))).toBeUndefined();
});

test('renameRound renames keys the task already uses and the round’s own dependencies follow', () => {
    const xs = renameRound(
        [row('A'), row('B', { dependsOn: ['A', 'D'] }), row('C', { dependsOn: ['B'] })],
        ['A', 'A2', 'B', 'D'],
    );
    expect(xs.map(x => x.key)).toEqual(['A3', 'B2', 'C']);
    // B depended on the round's own A (now A3) and on the earlier round's D, which stays.
    expect(xs[1].dependsOn).toEqual(['A3', 'D']);
    expect(xs[2].dependsOn).toEqual(['B2']);
});

test('a plan given after the first round opens the next round once, and only joins when approved', () => {
    const t = s.tasks.task(
        s.tasks.command({ op: 'create', project, title: 'T', goal: 'Plan it', island: claude() }) as string,
    );
    s.tasks.command({
        op: 'settings',
        task: t.id,
        title: t.title,
        autoDispatch: false,
        reportToCoordinator: true,
        maxParallel: 3,
    });
    s.tasks.command({ op: 'draft', task: t.id, assignments: [row('A'), row('B')] });
    s.tasks.command({ op: 'approve', task: t.id });
    const th = t.coordinator!.thread!;
    // The planning turn that made the first round is never offered again.
    t.draftTurn = 'first';
    s.db.logs[th] = reply('first', plan([row('A'), row('B')]), 'completed', th);
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));

    s.db.logs[th].push(
        ...reply(
            'later',
            plan([
                row('A', { title: 'Fix output' }),
                row('B', { dependsOn: ['A'] }),
                row('C', { deliverables: ['E:\\elsewhere\\report.md'] }),
            ]),
            'completed',
            th,
        ),
    );
    const next = s.tasks.nextPlan(t.id);
    expect(next.turn).toBe('later');
    expect(next.assignments.map(a => a.key)).toEqual(['A2', 'B2', 'C']);
    expect(next.assignments[1].dependsOn).toEqual(['A2']);
    // The path outside the project is shown, not fixed or dropped.
    expect(next.problems.length).toBeGreaterThan(0);
    // Nothing has joined the task yet.
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B']);

    const edit = (xs: Input[]) =>
        s.tasks.command({ op: 'edit', task: t.id, assignments: [...t.assignments, ...xs], from: next.turn });
    expect(() => edit(next.assignments)).toThrow();
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B']);
    expect(t.nextFrom).toBeUndefined();

    edit(next.assignments.map(a => (a.key === 'C' ? { ...a, deliverables: ['docs/report.md'] } : a)));
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'B', 'A2', 'B2', 'C']);
    expect(t.assignments.find(a => a.key === 'A2')!.title).toBe('Fix output');
    expect(t.nextFrom).toBe('later');
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));

    // A later plan is offered again; "not needed" sets it aside without touching the assignments.
    s.db.logs[th].push(...reply('third', plan([row('E')]), 'completed', th));
    expect(s.tasks.nextPlan(t.id).turn).toBe('third');
    s.tasks.command({ op: 'skipPlan', task: t.id, turn: 'third' });
    expect(() => s.tasks.nextPlan(t.id)).toThrow(tr('engine.noNewPlan'));
    expect(t.assignments).toHaveLength(5);
});

test('a task still in draft or without a coordinator has no next round', () => {
    const draft = s.tasks.task(
        s.tasks.command({ op: 'create', project, title: 'D', goal: 'g', island: claude() }) as string,
    );
    expect(() => s.tasks.nextPlan(draft.id)).toThrow(tr('engine.noNewPlan'));
    expect(() => s.tasks.command({ op: 'skipPlan', task: draft.id, turn: 'x' })).toThrow();
    const plain = s.tasks.task(s.tasks.command({ op: 'create', project, title: 'P', goal: 'g' }) as string);
    expect(() => s.tasks.nextPlan(plain.id)).toThrow(tr('engine.noNewPlan'));
});

import { planBlocks, type PlanBlock } from '../../src/shared/task-plan-blocks';
import { planAction, type AdoptPlan } from '../../src/shared/tasks';

test('coordinator cards select independently, stage the next round and never advance work on selection', () => {
    const { task, t, id, finish } = discussion();
    const send = vi.spyOn(s, 'send');
    finish(
        'choose',
        [plan([row('A')]), plan([row('B')]), plan([row('A'), row('C', { dependsOn: ['A', 'B'] })])].join(
            '\n',
        ),
    );
    const logs = s.db.logs[id];
    const [one, two, three] = planBlocks(logs);
    const command = (b: PlanBlock): AdoptPlan => ({
        op: 'adoptPlan',
        task,
        raw: b.raw,
        source: b.source,
        revision: t.planRevision ?? 0,
        through: logs.at(-1)!.seq,
    });
    const stale = command(two);
    expect(s.tasks.command(command(one))).toBe(task);
    expect(t.draftOffer).toBeUndefined();
    expect(t.draft!.assignments.map(a => a.key)).toEqual(['A']);
    expect(() => s.tasks.command(stale)).toThrow();
    expect(() => s.tasks.command(command(one))).toThrow();
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk full');
    });
    expect(() => s.tasks.command(command(two))).toThrow('disk full');
    expect(t.draftSource).toEqual(one.source);
    expect(s.tasks.command(command(two))).toBe(task);
    expect(t.draft!.assignments.map(a => a.key)).toEqual(['B']);
    expect(t.phase).toBe('draft');
    expect(t.assignments).toEqual([]);
    t.autoDispatch = false;
    s.tasks.command({ op: 'approve', task });
    expect(planAction(two, t)).toBe('open');
    const legacy = {
        ...t,
        draftSource: undefined,
        draft: { ...t.draft!, raw: 'Earlier planner reply\n' + two.raw },
    };
    expect(planAction(two, legacy)).toBe('open');
    expect(planAction(one, legacy)).toBe('next');
    expect(planAction(three, t)).toBe('next');
    s.preparing.set(id, new AbortController());
    expect(() => s.tasks.command(command(three))).toThrow();
    s.preparing.clear();
    const next = command(three);
    s.tasks.command(next);
    expect(() => s.tasks.command(next)).toThrow();
    expect(t.assignments.map(a => a.key)).toEqual(['B']);
    expect(t.roundPreview?.source).toEqual(three.source);
    expect(new Store(root).state.tasks[0].roundPreview).toEqual(t.roundPreview);
    const rev = t.planRevision!;
    const edit = {
        op: 'edit' as const,
        task,
        assignments: [...t.assignments, ...t.roundPreview!.assignments],
        from: three.source.turn,
        revision: rev,
    };
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk full');
    });
    expect(() => s.tasks.command({ op: 'cancelRound', task, revision: rev })).toThrow('disk full');
    expect(t.roundPreview?.source).toEqual(three.source);
    s.tasks.command({ op: 'cancelRound', task, revision: rev });
    expect(t.roundPreview).toBeUndefined();
    expect(() => s.tasks.command(edit)).toThrow();
    s.tasks.command(command(three));
    expect(() => s.tasks.command(edit)).toThrow();
    s.tasks.command({ ...edit, revision: t.planRevision });
    expect(t.assignments.map(a => a.key)).toEqual(['B', 'A', 'C']);
    expect(t.roundPreview).toBeUndefined();
    expect(planAction(three, t)).toBe('open');
    expect(() => s.tasks.command(command(three))).toThrow();
    for (const a of t.assignments) a.doneBy = 'user';
    expect(planAction(one, t)).toBe('continue');
    expect(() => s.tasks.command(command(one))).toThrow();
    expect(t.roundPreview).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
    expect(s.db.state.threads).toHaveLength(1);
});

test('active confirmation opens directly on the selected round and links the selected reply, not the latest plan', () => {
    const { task, t, id, finish } = discussion();
    t.autoDispatch = false;
    s.tasks.command({ op: 'draft', task, assignments: [row('A')] });
    s.tasks.command({ op: 'approve', task });
    finish(
        'two',
        [plan([row('A', { title: 'Selected' }), row('D', { dependsOn: ['A'] })]), plan([row('Other')])].join(
            '\n',
        ),
    );
    const logs = s.db.logs[id];
    const [selected] = planBlocks(logs);
    s.tasks.command({
        op: 'adoptPlan',
        task,
        raw: selected.raw,
        source: selected.source,
        revision: t.planRevision,
        through: logs.at(-1)!.seq,
    });
    expect(t.roundPreview!.assignments[1].dependsOn).toEqual(['A2']);
    vi.stubGlobal('window', {});
    try {
        const html = renderToStaticMarkup(
            createElement(TaskPage, {
                t,
                s: s.snapshot(),
                now: Date.now(),
                open() {},
                leave() {},
                answer() {},
                act: async () => {},
            }),
        );
        expect(html).toContain(tr('task.nextRoundTitle'));
        expect(html).toContain(tr('cardPlan.source'));
        expect(html).toContain('Selected');
        expect(html).not.toContain('Do Other');
        expect(html).not.toContain(tr('task.nextPlanOpen'));
    } finally {
        vi.unstubAllGlobals();
    }
});

test('clean revisions require explicit adoption; stale saves and duplicate cards cannot replace hand edits', () => {
    const { task, id, t, finish } = discussion();
    finish('one', plan([row('A')]));
    const revision = t.planRevision!;
    finish('two', plan([row('A', { title: 'Second' })]));
    expect(t.draft?.assignments[0].title).toBe('Do A');
    expect(t.draftOffer?.turn).toBe('two');
    expect(() => s.tasks.command({ op: 'approve', task })).toThrow();
    s.tasks.command({ op: 'replaceDraft', task, turn: 'two', revision: t.planRevision });
    expect(t.draft?.assignments[0].title).toBe('Second');
    expect(t.draftOffer).toBeUndefined();
    const manual = {
        op: 'autosave' as const,
        phase: 'draft' as const,
        task,
        revision,
        assignments: [row('A', { permission: 'read', title: 'Mine', budget: 9000 })],
        excluded: ['A'],
    };
    expect(() => s.tasks.command(manual)).toThrow(tr('cardPlan.stale'));
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    const save = { ...manual, revision: t.planRevision! };
    expect(() => s.tasks.command(save)).toThrow('disk');
    expect(t.planRevision).toBe(save.revision);
    expect(t.draft?.assignments[0].title).toBe('Second');
    s.tasks.command(save);
    expect(() => s.tasks.command(save)).toThrow();
    const stored = new Store(root).state.tasks[0];
    expect(stored.draft?.assignments).toEqual(manual.assignments);
    expect(stored.draftExcluded).toEqual(['A']);
    finish('three', plan([row('A', { permission: 'full', title: 'Third' }), row('C')]));
    s.tasks.event(s.thread(id), 'one', 'turn.ended', { status: 'completed' });
    expect(t.draftOffer?.turn).toBe('three');
    expect(t.draft?.assignments).toEqual(manual.assignments);
    const first = planBlocks(s.db.logs[id])[0];
    const card: AdoptPlan = {
        op: 'adoptPlan',
        task,
        source: first.source,
        raw: first.raw,
        through: s.db.logs[id].at(-1)!.seq,
        revision: t.planRevision,
    };
    s.tasks.command(card);
    expect(t.draft?.assignments).toEqual(manual.assignments);
    expect(() => s.tasks.command({ ...card, revision: t.planRevision })).toThrow();
    finish('four', plan([row('A', { permission: 'full', title: 'Fourth' }), row('C')]));
    const choose = { op: 'replaceDraft' as const, task, turn: 'four', revision: t.planRevision };
    s.tasks.command(choose);
    expect(() => s.tasks.command(choose)).toThrow();
    expect(t.draft?.assignments[0]).toMatchObject({ title: 'Fourth', permission: 'read', budget: 9000 });
    expect(t.draftExcluded).toEqual(['A']);
    t.planUndo = new Store(root).state.tasks[0].planUndo;
    s.tasks.command({ op: 'undoPlan', task, revision: t.planRevision! });
    expect(t.draft?.assignments).toEqual(manual.assignments);
    expect(t.draftOffer?.turn).toBe('four');
    s.tasks.command({ op: 'keepDraft', task, turn: 'four', revision: t.planRevision });
    expect(t.assignments).toEqual([]);
    expect(s.active.size).toBe(0);
});

test('staged round survives reopening, compares later plans and keeps the original coordinator and history', () => {
    const { task, t, id, finish } = discussion();
    t.autoDispatch = false;
    t.budget = 12000;
    s.tasks.command({
        op: 'draft',
        task,
        assignments: [row('A', { deliverables: ['docs/a.md'] }), row('B')],
    });
    s.tasks.command({ op: 'approve', task });
    const [first, second] = t.assignments;
    first.doneBy = second.doneBy = 'user';
    const approved = t.approvedAt;
    finish('new', plan([row('A'), row('C', { dependsOn: ['B', 'A'] })]));
    s.tasks.command({ op: 'stageRound', task, revision: t.planRevision!, turn: 'new' });
    expect(t.roundPreview?.assignments[1].dependsOn).toEqual(['B', 'A2']);
    const xs = [first, second, ...t.roundPreview!.assignments];
    xs[2] = { ...xs[2], title: 'My revision', permission: 'read' };
    s.tasks.command({
        op: 'autosave',
        phase: 'active',
        task,
        revision: t.planRevision!,
        assignments: xs,
        excluded: [],
    });
    const confirm = {
        op: 'confirmPlan' as const,
        phase: 'active' as const,
        task,
        revision: t.planRevision!,
        full: [],
    };
    expect(new Store(root).state.tasks[0].roundDraft?.[2].title).toBe('My revision');
    finish('later', plan([row('A', { permission: 'full' }), row('D', { dependsOn: ['B', 'A'] })]));
    expect(t.draftOffer?.turn).toBe('later');
    expect(t.assignments).toHaveLength(2);
    expect(() => s.tasks.command(confirm)).toThrow();
    s.tasks.command({ op: 'replaceDraft', task, revision: t.planRevision, turn: 'later' });
    expect(t.roundDraft?.[2].permission).toBe('read');
    const next = { ...confirm, revision: t.planRevision! };
    s.tasks.command(next);
    expect(() => s.tasks.command(next)).toThrow();
    expect(t.assignments[0]).toBe(first);
    expect(t.assignments[1]).toBe(second);
    expect(t.assignments[0].deliverables).toEqual(['docs/a.md']);
    expect(t.assignments.map(a => [a.key, a.round])).toEqual([
        ['A', 1],
        ['B', 1],
        ['A2', 2],
        ['D', 2],
    ]);
    expect(t.assignments[3].dependsOn).toEqual(['B', 'A2']);
    expect(t).toMatchObject({ approvedAt: approved, budget: 12000, coordinator: { thread: id } });
    expect(s.db.state.threads).toHaveLength(1);
    expect(s.active.size).toBe(0);
    expect(() => s.tasks.nextPlan(task)).toThrow();
});

test('a delayed completion cannot end a new planning turn and an older card selection does not recycle unused drafts as another round', () => {
    const { task, t, id, finish, th } = discussion();
    finish('first', plan([row('A')]));
    t.coordinator!.planning = true;
    s.db.add(id, 'second', 'turn.started', {});
    s.tasks.event(th, 'first', 'turn.ended', { status: 'completed' });
    expect(t.coordinator?.planning).toBe(true);
    s.db.add(id, 'second', 'message.done', { id: 'two', role: 'assistant', text: plan([row('B')]) });
    s.db.add(id, 'second', 'turn.ended', { status: 'completed' });
    s.tasks.event(th, 'second', 'turn.ended', { status: 'completed' });
    expect(t.draftTurn).toBe('first');
    expect(t.draftOffer?.turn).toBe('second');
    s.tasks.command({ op: 'replaceDraft', task, turn: 'second', revision: t.planRevision });
    expect(t.draftTurn).toBe('second');
    const one = planBlocks(s.db.logs[id])[0];
    s.tasks.command({
        op: 'adoptPlan',
        task,
        source: one.source,
        raw: one.raw,
        through: s.db.logs[id].at(-1)!.seq,
        revision: t.planRevision,
    });
    t.autoDispatch = false;
    s.tasks.command({ op: 'confirmPlan', task, phase: 'draft', full: [], revision: t.planRevision! });
    expect(t.assignments.map(a => a.key)).toEqual(['A']);
    expect(() => s.tasks.nextPlan(task)).toThrow(tr('engine.noNewPlan'));
    finish('third', plan([row('C')]));
    expect(s.tasks.nextPlan(task).turn).toBe('third');
});

test('planner prose mentioning examples or templates is not an example label', () => {
    for (const lead of [
        'Here is the plan in the requested schema:',
        '以下是分工，例如 A 先做：',
        '依照上面的模板輸出：',
        '### 分工方案（依範例格式）',
    ]) {
        const { id, t, finish } = discussion();
        t.coordinator!.planning = true;
        finish('plan', lead + '\n' + plan([row('A')]).slice('Here is the plan.'.length));
        expect(t.draft?.assignments[0].key).toBe('A');
        expect(planBlocks(s.db.logs[id])).toHaveLength(1);
    }
});
test('replacing a proposal validates the retained manual budget', () => {
    const { task, t, finish } = discussion();
    t.autoDispatch = false;
    finish('one', plan([row('A')]));
    s.tasks.command({ op: 'draft', task, assignments: [row('A', { budget: 9000 })] });
    finish('two', plan([row('A', { title: 'New', budget: 123 })]).replace('"budget":123', '"budget":"lots"'));
    s.tasks.command({ op: 'replaceDraft', task, turn: 'two', revision: t.planRevision });
    expect(t.draft?.assignments[0]).toMatchObject({ title: 'New', budget: 9000 });
    expect(t.draft?.problems).toEqual([]);
    s.tasks.command({ op: 'confirmPlan', task, phase: 'draft', revision: t.planRevision!, full: [] });
    expect(t.phase).toBe('active');
});
test('board staging and replacement reject dangling dependencies and preserve the selected round', () => {
    const { task, t, finish } = discussion();
    t.autoDispatch = false;
    s.tasks.command({ op: 'draft', task, assignments: [row('A')] });
    s.tasks.command({ op: 'approve', task });
    t.assignments[0].doneBy = 'user';
    const invalid = plan([row('A', { brief: 'Different' }), row('B', { dependsOn: ['A2'] })]);
    finish('bad', invalid);
    const stage = (turn: string) =>
        s.tasks.command({ op: 'stageRound', task, revision: t.planRevision!, turn });
    expect(() => stage('bad')).toThrow(/A2/);
    expect(t.roundPreview).toBeUndefined();
    finish('good', plan([row('A'), row('C', { dependsOn: ['A'] })]));
    stage('good');
    expect(t.roundPreview?.assignments).toMatchObject([{ key: 'C', dependsOn: ['A'] }]);
    finish('changed', plan([row('D')]));
    expect(t.roundPreview?.source.turn).toBe('good');
    expect(t.draftOffer?.turn).toBe('changed');
    finish('bad2', invalid);
    expect(() =>
        s.tasks.command({ op: 'replaceDraft', task, revision: t.planRevision, turn: 'bad2' }),
    ).toThrow(/A2/);
    expect(t.roundPreview?.source.turn).toBe('good');
    s.tasks.command({ op: 'keepDraft', task, turn: 'bad2' });
    s.tasks.command({ op: 'confirmPlan', task, phase: 'active', revision: t.planRevision!, full: [] });
    expect(t.assignments.map(a => a.key)).toEqual(['A', 'C']);
    expect(t.assignments[1].dependsOn).toEqual(['A']);
    expect(s.active.size).toBe(0);
});

test('identical completed rows follow a changed prerequisite into a new round', () => {
    const { task, t, finish } = discussion();
    t.autoDispatch = false;
    const dependent = row('B', { dependsOn: ['A'] });
    s.tasks.command({ op: 'draft', task, assignments: [row('A'), dependent, row('Z')] });
    s.tasks.command({ op: 'approve', task });
    for (const a of t.assignments) a.doneBy = 'user';
    finish('new', plan([row('A', { brief: 'Recheck' }), dependent, row('Z', { isolate: false })]));
    s.tasks.command({ op: 'stageRound', task, revision: t.planRevision!, turn: 'new' });
    expect(t.roundPreview?.assignments).toMatchObject([{ key: 'A2' }, { key: 'B2', dependsOn: ['A2'] }]);
});
