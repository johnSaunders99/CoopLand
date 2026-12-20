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
