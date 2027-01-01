import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import * as transport from '../../src/main/group-chat';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { planBlocks, type PlanBlock } from '../../src/shared/task-plan-blocks';
import {
    fresh,
    signature,
    stageFinished,
    taskThreadLog,
    type Task,
    type AdoptPlan,
    type Input,
} from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import type { Thread } from '../../src/shared/types';
import {
    quickPromotion,
    PromotionBar,
    StageSummary,
    withRoundMarkers,
} from '../../src/renderer/promote-thread';
import { adoptedRoundLabel, PlanContext, TaskPlanCard } from '../../src/renderer/task-plan-card';
import { view } from '../../src/renderer/view';
import { tempDir } from '../fixtures/temp-dir';

let s: Service, chat: Thread, root: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/promotion-v2-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    taskCatalog(s);
    const folder = tempDir(path.resolve('.cache/test/promotion-v2-work-'));
    chat = s.thread(
        s.create(s.project(folder), db.settings.islands.find(i => i.provider === 'claude')!.id, {
            model: '',
            effort: 'high',
            permission: 'read',
        }),
    );
    vi.spyOn(s, 'send').mockImplementation(() => {
        throw Error('Unexpected model request');
    });
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const log = () => s.db.logs[chat.id] ?? [];
const row = (key: string, changes: Partial<Input> = {}) => ({
    ...fresh(chat.island, key),
    title: 'Work ' + key,
    brief: 'Review ' + key,
    ...changes,
});
const plan = (name: string, rows: Input[] = [row(name)]) =>
    '~~~json\n' + JSON.stringify({ title: name, goal: 'Goal ' + name, assignments: rows }) + '\n~~~';
function reply(body: string) {
    const turn = uuid();
    s.db.add(chat.id, turn, 'turn.started', {});
    s.db.add(chat.id, turn, 'message.done', { role: 'assistant', id: 'response', text: body });
    s.db.add(chat.id, turn, 'turn.ended', { status: 'completed' });
    if (chat.task) s.tasks.event(chat, turn, 'turn.ended', { status: 'completed' });
    return turn;
}
const through = () => log().at(-1)?.seq ?? 0;
function choose(block: PlanBlock, t?: Task): AdoptPlan {
    return {
        op: 'adoptPlan',
        raw: block.raw,
        source: block.source,
        through: through(),
        ...(t && { task: t.id, revision: t.planRevision ?? 0 }),
    };
}
function create() {
    reply(plan('A'));
    const cmd = quickPromotion(chat, log(), choose(planBlocks(log())[0]))!;
    return s.tasks.task(s.taskCommand(cmd) as string);
}
const undo = (t: Task) => ({
    op: 'undoPromotion' as const,
    task: t.id,
    thread: chat.id,
    through: through(),
    revision: t.planRevision ?? 0,
    descriptionRevision: t.descriptionRevision ?? 0,
});
const approve = (t: Task) => ({
    op: 'confirmPlan' as const,
    task: t.id,
    phase: t.phase,
    revision: t.planRevision ?? 0,
    descriptionRevision: t.descriptionRevision ?? 0,
    full: [],
});
const end = (t: Task) => ({
    op: 'finishStage' as const,
    task: t.id,
    revision: t.planRevision ?? 0,
    signature: signature(t),
});
function uncertain(task?: string) {
    const receipt = {
        id: uuid(),
        kind: 'report' as const,
        thread: chat.id,
        task,
        fingerprint: 'sample',
        chars: 3,
        state: 'uncertain' as const,
        createdAt: 1,
        updatedAt: 1,
    };
    s.db.state.receipts = [receipt];
}
test('explicit old block carries its own description and rows; no new turn and no duplicate conversion', () => {
    reply(plan('A') + '\n' + plan('B'));
    reply(plan('C'));
    const [a, b, c] = planBlocks(log());
    expect([a.version, b.version, c.version]).toEqual([1, 2, 3]);
    const selected = choose(b),
        events = structuredClone(log());
    const cmd = quickPromotion(chat, log(), selected)!;
    expect(cmd).toMatchObject({ title: 'B', selection: selected, through: through() });
    expect(cmd.goal).toBe('Goal B');
    expect(cmd.goal).not.toContain('Goal C');
    expect(() => s.taskCommand({ ...cmd, selection: { ...selected, source: a.source } })).toThrow();
    const task = s.tasks.task(s.taskCommand(cmd) as string);
    expect(() => s.taskCommand(cmd)).toThrow();
    expect(s.tasks.tasks).toHaveLength(1);
    expect(task).toMatchObject({
        title: 'B',
        goal: cmd.goal,
        phase: 'draft',
        draftSource: b.source,
        draft: { assignments: [{ key: 'B' }] },
        assignments: [],
    });
    expect(taskThreadLog(task, chat.id, log())).toEqual([]);
    const html = renderToStaticMarkup(
        createElement(
            PlanContext.Provider,
            { value: { s: s.snapshot(), thread: chat, task, open() {}, async adopt() {} } },
            createElement(TaskPlanCard, { plan: b }),
        ),
    );
    expect(html).toContain(tr('review.version', { version: 2 }));
    expect(html).toContain(tr('promote.selected'));
    expect(log()).toEqual(events);
    expect(s.send).not.toHaveBeenCalled();
});
test('menu conversion starts empty; no implicit approval or fallback to an empty fence', () => {
    reply(plan('Existing'));
    reply(plan('Empty', []));
    expect(planBlocks(log())).toHaveLength(1);
    const command = quickPromotion(chat, log())!;
    expect(command.selection).toBeUndefined();
    const t = s.tasks.task(s.taskCommand(command) as string);
    expect(t.draft?.assignments).toEqual([]);
    expect(() => s.taskCommand(approve(t))).toThrow();
    const html = renderToStaticMarkup(
        createElement(PromotionBar, {
            task: t,
            thread: chat,
            s: s.snapshot(),
            open() {},
            async adopt() {},
            plans: planBlocks(log()),
            unsent: () => '',
        }),
    );
    expect(html).toContain(tr('promote.latest'));
    expect(html).toContain(tr('promote.undo'));
    expect(t.phase).toBe('draft');
    expect(s.send).not.toHaveBeenCalled();
});
test('description writes use a separate revision; stale approval cannot use an unseen goal', () => {
    const t = create(),
        old = approve(t);
    const cmd = {
        op: 'describe' as const,
        task: t.id,
        title: 'New title',
        goal: 'New scope',
        descriptionRevision: 0,
    };
    for (const goal of [' ', 'x'.repeat(32001), 'x\0'])
        expect(() => s.taskCommand({ ...cmd, goal })).toThrow();
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    expect(() => s.taskCommand(cmd)).toThrow('disk');
    expect(t.title).toBe('A');
    s.taskCommand(cmd);
    expect(() => s.taskCommand({ ...cmd, goal: 'Stale' })).toThrow();
    expect(() => s.taskCommand(old)).toThrow();
    expect(new Store(root).state.tasks[0].goal).toBe('New scope');
    t.autoDispatch = false;
    s.taskCommand(approve(t));
    expect(s.tasks.prompt(t, t.assignments[0])).toContain('New scope');
    expect(() => s.taskCommand(undo(t))).toThrow();
    expect(s.send).not.toHaveBeenCalled();
});
test('oversize goals remain marked through restart until the goal is edited', () => {
    reply(plan('Long').replace('Goal Long', 'x'.repeat(31999) + '🌱'));
    const cmd = quickPromotion(chat, log(), choose(planBlocks(log())[0]))!;
    expect(cmd.goal).toHaveLength(31999);
    const t = s.tasks.task(s.taskCommand(cmd) as string);
    expect(new Store(root).state.tasks[0].goalShortened).toBe(true);
    s.taskCommand({
        op: 'settings',
        task: t.id,
        title: t.title,
        goal: 'Short',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 1,
    });
    expect(t.goalShortened).toBeUndefined();
    expect(s.send).not.toHaveBeenCalled();
});
test('complete withdrawal works even after edits, preserves the original unnamed thread and rolls back disk failure', () => {
    chat.title = '';
    delete chat.titleMsg;
    const before = structuredClone(chat);
    const t = create(),
        stale = undo(t);
    s.taskCommand({ op: 'draft', task: t.id, assignments: [row('M')] });
    expect(() => s.taskCommand(stale)).toThrow();
    const cmd = undo(t),
        events = structuredClone(log());
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    expect(() => s.taskCommand(cmd)).toThrow('disk');
    expect(chat.task).toBe(t.id);
    expect(s.tasks.task(t.id)).toBe(t);
    s.taskCommand(cmd);
    expect(() => s.taskCommand(cmd)).toThrow();
    expect(chat).toEqual(before);
    expect(log()).toEqual(events);
    const store = new Store(root);
    expect(store.state.tasks).toEqual([]);
    expect(store.state.threads[0].task).toBeUndefined();
    expect(store.state.threads[0].role).toBeUndefined();
    expect(s.send).not.toHaveBeenCalled();
});
test('uncertain delivery, in-flight changes and late events block conversion or withdrawal', () => {
    reply(plan('A'));
    const cmd = quickPromotion(chat, log(), choose(planBlocks(log())[0]))!;
    uncertain();
    expect(() => s.taskCommand(cmd)).toThrow('DELIVERY_PENDING');
    s.db.state.receipts = [];
    const t = s.tasks.task(s.taskCommand(cmd) as string),
        cancel = undo(t);
    uncertain(t.id);
    for (const action of [cancel, approve(t)])
        expect(() => s.taskCommand(action)).toThrow(tr('polish.pending'));
    s.db.state.receipts = [];
    s.preparing.set(chat.id, new AbortController());
    expect(() => s.taskCommand(cancel)).toThrow();
    s.preparing.clear();
    reply('More context');
    expect(() => s.taskCommand(cancel)).toThrow();
    expect(s.tasks.task(t.id)).toBe(t);
    expect(s.send).not.toHaveBeenCalled();
});
test('new replies never replace a clean or edited draft, and empty offers cannot erase work', () => {
    const t = create();
    const revision = t.planRevision;
    const turn = reply(plan('B'));
    expect(t.draft?.assignments[0].key).toBe('A');
    expect(t.draftOffer?.turn).toBe(turn);
    expect(() => s.taskCommand({ ...approve(t), revision: revision! })).toThrow();
    s.taskCommand({ op: 'keepDraft', task: t.id, turn, revision: t.planRevision });
    const edited = row('A', { brief: 'Local', permission: 'read', budget: 2000 });
    s.taskCommand({ op: 'draft', task: t.id, assignments: [edited] });
    const empty = reply(plan('Empty', []));
    expect(() =>
        s.taskCommand({ op: 'replaceDraft', task: t.id, turn: empty, revision: t.planRevision }),
    ).toThrow();
    expect(t.draft?.assignments).toEqual([edited]);
    const next = reply(plan('Next', [row('A', { permission: 'full' })]));
    expect(t.draft?.assignments).toEqual([edited]);
    s.taskCommand({ op: 'replaceDraft', task: t.id, turn: next, revision: t.planRevision });
    expect(t.draft?.assignments[0]).toMatchObject({ permission: 'read', budget: 2000 });
    s.taskCommand({ op: 'undoPlan', task: t.id, revision: t.planRevision! });
    expect(t.draft?.assignments).toEqual([edited]);
    expect(s.send).not.toHaveBeenCalled();
});
test('explicit replacement and undo survive reload, including a previously pending alternative', () => {
    const t = create();
    reply(plan('B') + '\n' + plan('C'));
    const b = planBlocks(log())[1];
    const command = choose(b, t);
    s.taskCommand(command);
    expect(() => s.taskCommand(command)).toThrow();
    expect(t.draft?.assignments[0].key).toBe('B');
    t.planUndo = new Store(root).state.tasks[0].planUndo;
    const action = { op: 'undoPlan' as const, task: t.id, revision: t.planRevision! };
    s.taskCommand(action);
    expect(() => s.taskCommand(action)).toThrow();
    expect(t.draft?.assignments[0].key).toBe('A');
    expect(t.draftOffer?.raw).toContain('Goal C');
    expect(s.send).not.toHaveBeenCalled();
});
test('stage closure requires terminal work and settled delivery; append stays a draft and can be undone', () => {
    const t = create();
    t.autoDispatch = false;
    s.taskCommand(approve(t));
    expect(() => s.taskCommand(end(t))).toThrow();
    const first = t.assignments[0];
    first.doneBy = 'user';
    const finish = end(t);
    uncertain(t.id);
    expect(() => s.taskCommand(finish)).toThrow(tr('polish.pending'));
    s.db.state.receipts = [];
    s.taskCommand(finish);
    expect(() => s.taskCommand(finish)).toThrow();
    expect(stageFinished(new Store(root).state.tasks[0])).toBe(true);
    const html = renderToStaticMarkup(createElement(StageSummary, { t, finish() {} }));
    expect(html).toContain(tr('promote.ended'));
    expect(html).toContain('Work A');
    reply(plan('Same', [row('A')]));
    expect(() => s.taskCommand(choose(planBlocks(log())[1], t))).toThrow();
    reply(plan('Changed', [row('A', { brief: 'New work' })]));
    const changed = planBlocks(log())[2],
        pick = choose(changed, t);
    s.taskCommand(pick);
    expect(() => s.taskCommand(pick)).toThrow();
    expect(t.roundPreview?.assignments[0].key).toBe('A2');
    expect(t.assignments).toEqual([first]);
    s.taskCommand({ op: 'undoPlan', task: t.id, revision: t.planRevision! });
    expect(t.roundPreview).toBeUndefined();
    expect(stageFinished(t)).toBe(true);
    s.taskCommand(choose(changed, t));
    const confirm = approve(t);
    s.taskCommand(confirm);
    expect(() => s.taskCommand(confirm)).toThrow();
    expect(stageFinished(t)).toBe(false);
    expect(t.assignments[0]).toBe(first);
    expect(t.assignments[1]).toMatchObject({ round: 2, key: 'A2', attempts: [] });
    expect(s.send).not.toHaveBeenCalled();
});
test('card round follows the actual approval after manual batches; markers remain local and chronological', () => {
    const t = create();
    t.autoDispatch = false;
    s.taskCommand(approve(t));
    const first = t.assignments[0];
    first.doneBy = 'user';
    s.taskCommand({ op: 'edit', task: t.id, assignments: [first, row('B')] });
    t.assignments[1].doneBy = 'user';
    reply(plan('C'));
    const block = planBlocks(log())[1];
    s.taskCommand(choose(block, t));
    s.taskCommand(approve(t));
    expect(adoptedRoundLabel(block, new Store(root).state.tasks[0])).toBe(tr('board.round', { n: 3 }));
    const events = structuredClone(log());
    events.forEach((e, n) => (e.at = n < 3 ? 10 + n : 50 + n));
    t.roundStarts = { 1: 15, 2: 30, 3: 70 };
    t.stageEnds = { 1: { at: 20, signature: '' }, 2: { at: 40, signature: '' } };
    const before = structuredClone(events),
        cards = view(events).cards;
    const result = withRoundMarkers(cards, events, t);
    expect(result.map(c => (c.kind === 'round' ? c.key : c.kind))).toEqual([
        'message',
        'end',
        'round:1:start',
        'round:1:end',
        'round:2:start',
        'round:2:end',
        'message',
        'end',
        'round:3:start',
    ]);
    expect(events).toEqual(before);
    expect(result.filter(c => c.kind !== 'round')).toEqual(cards);
    expect(s.send).not.toHaveBeenCalled();
});

test('withdrawal reverses draft permission elevation but never restores a higher permission', () => {
    const t = create();
    const settings = {
        op: 'settings' as const,
        task: t.id,
        title: t.title,
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 2,
    };
    s.taskCommand({ ...settings, coordinatorPermission: 'full' });
    expect(chat.options.permission).toBe('full');
    const cancel = undo(t);
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('disk');
    });
    expect(() => s.taskCommand(cancel)).toThrow('disk');
    expect(chat.options.permission).toBe('full');
    s.taskCommand(cancel);
    expect(chat.options.permission).toBe('read');
    chat.options.permission = 'full';
    const next = create();
    s.taskCommand({ ...settings, task: next.id, coordinatorPermission: 'ask' });
    s.taskCommand(undo(next));
    expect(chat.options.permission).toBe('ask');
});
test('summary after conversion remains opt-in and cannot mutate the description or unlock a second conversion', async () => {
    const fields = { title: 'New', goal: 'New scope', pending: '', completed: '', acceptance: '' };
    const run = vi.spyOn(transport, 'runChat').mockResolvedValue({
        text: JSON.stringify(fields),
        limit: false,
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
    });
    const t = create(),
        before = structuredClone(t);
    expect(run).not.toHaveBeenCalled();
    const req = {
        request: uuid(),
        thread: chat.id,
        island: chat.island,
        model: chat.options.model,
        through: through(),
        consent: true as const,
    };
    expect(() => s.taskCommand(quickPromotion(chat, log())!)).toThrow();
    uncertain(t.id);
    await expect(s.summaries.generate(req)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    s.db.state.receipts = [];
    await expect(s.summaries.generate(req)).resolves.toEqual(fields);
    expect(run).toHaveBeenCalledTimes(1);
    expect(t).toEqual(before);
    t.autoDispatch = false;
    s.taskCommand(approve(t));
    await expect(s.summaries.generate(req)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
});
test('a later request must not leak into the goal of an older card without a goal', () => {
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'First request' });
    reply('~~~json\n' + JSON.stringify({ assignments: [row('A')] }) + '\n~~~');
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'Different scope' });
    const cmd = quickPromotion(chat, log(), choose(planBlocks(log())[0]))!;
    expect(cmd.goal).toContain('First request');
    expect(cmd.goal).not.toContain('Different scope');
});
