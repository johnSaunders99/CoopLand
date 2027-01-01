import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import {
    mergeSummary,
    includeDraft,
    promotionDraft,
    PromoteThread,
    reviewChanges,
} from '../../src/renderer/promote-thread';
import { canPromote, fresh, summaryGoal, taskThreadLog } from '../../src/shared/tasks';
import { history } from '../../src/shared/history';
import { cumulative, overview, tokenSum } from '../../src/shared/ledger';
import { workTime } from '../../src/shared/worktime';
import { tr } from '../../src/shared/i18n';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

let s: Service, chat: Thread;
const promote = (title = 'Build', goal = 'Review first') =>
    s.tasks.task(s.tasks.command({ op: 'fromThread', thread: chat.id, title, goal }) as string);
beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/promote-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    taskCatalog(s);
    s.models[db.settings.islands[0].id].push({ model: 'selected-model', default: false, efforts: ['low'] });
    chat = s.thread(
        s.create(s.project(root), db.settings.islands[0].id, {
            model: 'selected-model',
            effort: 'low',
            permission: 'read',
            budget: 12345,
        }),
    );
    chat.remote = uuid();
    s.rename(chat.id, 'Keep this name');
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function reply(text: string, tokens: number, task?: string) {
    const turn = uuid();
    s.db.add(chat.id, turn, 'turn.started', task ? { task, kind: 'coordinator' } : {});
    s.db.add(chat.id, turn, 'message.done', { id: 'reply', role: 'assistant', text });
    s.db.add(chat.id, turn, 'usage', { input: tokens, scope: 'final' });
    s.db.add(chat.id, turn, 'turn.ended', { status: 'completed' });
    return turn;
}

test('promoting an existing chat binds both sides in one save without a new thread, turn or dispatch', () => {
    reply('Prior discussion', 80);
    const original = structuredClone(chat),
        log = structuredClone(s.db.logs[chat.id]),
        save = vi.spyOn(s.db, 'save'),
        create = vi.spyOn(s, 'create'),
        send = vi.spyOn(s, 'send');
    const task = promote('  Build  ');
    expect(save).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(task).toMatchObject({
        title: 'Build',
        goal: 'Review first',
        project: chat.project,
        phase: 'draft',
        coordinator: { thread: chat.id, island: chat.island, options: original.options },
        draft: { assignments: [] },
        assignments: [],
        reportToCoordinator: false,
    });
    expect(chat).toEqual({ ...original, task: task.id, role: 'coordinator' });
    expect(() => promote()).toThrow();
    expect(s.tasks.tasks).toHaveLength(1);
    s.close();
    s = new Service(new Store(s.db.root), () => {});
    expect(s.tasks.command({ op: 'discuss', task: task.id })).toBe(chat.id);
    expect(s.db.state.threads).toEqual([chat]);
    expect(s.db.logs[chat.id]).toEqual(log);
    expect(s.tasks.task(task.id).reportToCoordinator).toBe(false);
    s.tasks.command({
        op: 'settings',
        task: task.id,
        title: task.title,
        autoDispatch: false,
        reportToCoordinator: true,
        maxParallel: 2,
    });
    expect(s.tasks.task(task.id).reportToCoordinator).toBe(true);
    s.tasks.command({ op: 'delete', task: task.id });
    expect(s.thread(chat.id)).toEqual(original);
    expect(s.db.logs[chat.id]).toEqual(log);
});

test('only the new coordinator turns count against the task, even after late usage or a restart', () => {
    const old = reply('```json\n{"assignments":[]}\n```', 5000);
    const task = promote();
    task.budget = 1000;
    task.autoDispatch = false;
    expect(s.limits.totals(task)).toBe(0);
    expect(s.limits.exhausted(task)).toBe(false);
    s.tasks.command({
        op: 'draft',
        task: task.id,
        assignments: [{ ...fresh(chat.island), title: 'Review', brief: 'Check the result' }],
    });
    s.tasks.command({ op: 'approve', task: task.id });
    expect(s.db.state.threads).toHaveLength(1);
    expect(() => s.tasks.nextPlan(task.id)).toThrow(tr('engine.noNewPlan'));
    const current = reply('Coordinator reply', 35, task.id);
    s.db.add(chat.id, old, 'usage', { input: 5100, scope: 'final' });
    expect(s.limits.totals(task)).toBe(35);
    const restarted = new Store(s.db.root);
    const next = restarted.state.tasks[0],
        snap = { ...s.snapshot(), state: restarted.state, logs: restarted.logs };
    expect(history(snap).map(r => [r.turn, r.kind, r.task, r.counts?.input])).toEqual([
        [old, 'chat', undefined, 5100],
        [current, 'coordinator', task.id, 35],
    ]);
    expect(tokenSum(overview(next, snap).at(-1)!.counts)).toBe(35);
    expect(cumulative(next, snap).series.find(g => g.id === 'coordinator')!.total).toBe(35);
    expect(workTime(taskThreadLog(next, chat.id, restarted.logs[chat.id]), undefined, Date.now()).turns).toBe(
        1,
    );
    // No boundary on older tasks: their untagged coordinator turns still belong to them.
    delete next.coordinator!.afterSeq;
    expect(tokenSum(overview(next, snap).at(-1)!.counts)).toBe(5135);
    expect(history(snap)[0]).toMatchObject({ task: task.id, kind: 'coordinator' });
});

test('a failed save does not leave a coordinator link or publish a phantom task', () => {
    const changed = vi.spyOn(s, 'changed');
    vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('write failed');
    });
    expect(() => promote()).toThrow('write failed');
    expect(s.tasks.tasks).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(canPromote(chat)).toBe(true);
    expect(promote().coordinator?.thread).toBe(chat.id);
});

test('refuse non-chat roles and recheck busy, council, removal and input constraints at submission', () => {
    for (const patch of [
        { task: uuid() },
        { assignment: uuid() },
        { role: 'coordinator' },
        { archivedAt: 0 },
        { relayTo: uuid() },
        { workerAccess: 'read' },
        { delegatedFrom: { thread: uuid(), turn: uuid(), depth: 1 } },
        { council: { id: uuid(), origin: uuid() } },
    ] satisfies Partial<Thread>[]) {
        Object.assign(chat, patch);
        expect(canPromote(chat)).toBe(false);
        expect(() => promote()).toThrow();
        for (const key of Object.keys(patch)) Reflect.deleteProperty(chat, key);
    }
    s.preparing.set(chat.id, new AbortController());
    expect(() => promote()).toThrow('THREAD_BUSY');
    s.preparing.clear();
    vi.spyOn(s.council, 'running').mockReturnValueOnce(true);
    expect(() => promote()).toThrow(tr('promote.unavailable'));
    s.db.state.pendingRemoval = chat.id;
    expect(() => promote()).toThrow('THREAD_REMOVAL_PENDING');
    delete s.db.state.pendingRemoval;
    s.db.state.receipts = [
        {
            id: uuid(),
            kind: 'worker',
            thread: chat.id,
            fingerprint: 'pending',
            chars: 1,
            state: 'uncertain',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        },
    ];
    expect(() => promote()).toThrow('DELIVERY_PENDING');
    s.db.state.receipts[0].state = 'dismissed';
    for (const [title, goal] of [
        [' ', 'ok'],
        ['ok', ' '],
        ['x'.repeat(101), 'ok'],
        ['ok', 'x'.repeat(32001)],
    ])
        expect(() => promote(title, goal)).toThrow();
    expect(s.tasks.tasks).toHaveLength(0);
    expect(canPromote(chat)).toBe(true);
    expect(promote().coordinator?.thread).toBe(chat.id);
});

test('editable title and goal are prefetched; an overlong initial message requires acknowledgment', () => {
    const render = (initialGoal: string) =>
        renderToStaticMarkup(
            createElement(PromoteThread, {
                thread: chat,
                islandName: 'fixture',
                draftRef: { current: promotionDraft(chat, [], initialGoal) },
                events: [],
                close() {},
                created() {},
            }),
        );
    const short = render('Review first');
    expect(short).toContain('Keep this name');
    expect(short).toContain('Review first');
    expect(short).toContain(tr('promote.hint'));
    expect(short).toContain(tr('promote.generate'));
    expect(short).toContain(tr('promote.usage', { island: 'fixture', model: chat.options.model }));
    expect(short).not.toContain('<dialog');
    expect(short).not.toContain('disabled=""');
    const long = render('q'.repeat(31999) + '🌊end');
    expect(long).toContain(tr('promote.shortened'));
    expect(long).toContain('type="checkbox"');
    expect(long).toContain('disabled=""');
    expect(long).toContain('q'.repeat(31999) + '</textarea>');
});

test('manual review includes earlier requirements; retries never replace edits, including cleared fields', () => {
    const request = 'Restore the access selector for every island';
    for (const text of [request, 'Keep explicit overrides', 'OK'])
        s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text });
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', auto: 'resume', text: 'not a requirement' });
    delete chat.titleIsCustom;
    const draft = promotionDraft(chat, s.db.logs[chat.id]);
    expect(draft.fields.title).toBe(request.slice(0, 40));
    expect(draft.fields.goal).toBe(request + '\n\nKeep explicit overrides\n\nOK');
    const fields = {
        title: 'Controls',
        goal: 'Restore access',
        completed: 'Tested',
        pending: 'Desktop',
        acceptance: 'Visible',
    };
    const first = mergeSummary(draft, fields);
    first.fields.title = 'Edited';
    first.fields.pending = '';
    first.edited = { title: true, pending: true };
    const latest = mergeSummary(first, { ...fields, goal: 'New goal' });
    expect(latest.fields).toEqual({ ...fields, goal: 'New goal', title: 'Edited', pending: '' });
    expect(summaryGoal(latest.fields)).toBe(
        'New goal\n\n' + tr('promote.completed') + '\nTested\n\n' + tr('promote.acceptance') + '\nVisible',
    );
    const unsent = promotionDraft(chat, [], 'Selected proposal');
    expect(mergeSummary(unsent, fields).fields.goal).toBe('Selected proposal');
});

test('an unsent message is optional, appended only once and never silently truncated', () => {
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'Original request' });
    const draft = { ...promotionDraft(chat, s.db.logs[chat.id]), unsent: 'Optional details' };
    expect(draft.fields.goal).toBe('Original request');
    expect(draft.edited.goal).toBeUndefined();
    const added = includeDraft(draft);
    expect(added.fields.goal).toBe('Original request\n\nOptional details');
    expect(added.edited.goal).toBe(true);
    expect(includeDraft(added)).toBe(added);
    const long = includeDraft({ ...draft, unsent: 'a'.repeat(32000) });
    expect(long.shortened).toBe(true);
    expect(long.fields.goal).toHaveLength(32000);
});

test('reuse only the reviewed completed plan as a draft, never as approved work or a billable planning turn', () => {
    const assignment = { ...fresh(chat.island), key: 'A', title: 'Check access', brief: 'Inspect settings' };
    const block = (goal: string) =>
        '```json\n' + JSON.stringify({ title: 'Controls', goal, assignments: [assignment] }) + '\n```';
    const old = reply(block('Obsolete'), 1);
    const previous = promotionDraft(chat, s.db.logs[chat.id]);
    const latest = reply(block('Restore overrides') + '\n```json\n{"sample":1}\n```', 2);
    expect(reviewChanges(previous, s.db.logs[chat.id])).toMatchObject({
        fields: previous.fields,
        plan: { turn: latest },
        reuse: false,
    });
    const draft = promotionDraft(chat, s.db.logs[chat.id]);
    expect(draft).toMatchObject({
        fields: { title: 'Controls', goal: 'Restore overrides', pending: assignment.title },
        reuse: true,
        plan: { turn: latest, count: 1 },
    });
    const cmd = {
        op: 'fromThread' as const,
        thread: chat.id,
        title: draft.fields.title,
        goal: summaryGoal(draft.fields),
        through: draft.through,
        plan: latest,
    };
    expect(() => s.tasks.command({ ...cmd, plan: old })).toThrow(tr('promote.changed'));
    expect(() => s.tasks.command({ ...cmd, through: 0 })).toThrow(tr('promote.changed'));
    const generate = vi.spyOn(s.summaries, 'generate');
    const send = vi.spyOn(s, 'send');
    const task = s.tasks.task(s.tasks.command(cmd) as string);
    expect(task).toMatchObject({
        draftTurn: latest,
        phase: 'draft',
        assignments: [],
        draft: { assignments: [assignment], problems: [] },
    });
    expect(s.limits.totals(task)).toBe(0);
    expect(generate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(() => s.tasks.command(cmd)).toThrow();
    expect(s.tasks.tasks).toHaveLength(1);
    delete chat.task;
    delete chat.role;
    expect(() => promote()).toThrow(tr('promote.unavailable'));
});

import { planBlocks } from '../../src/shared/task-plan-blocks';
import { planAction, type AdoptPlan } from '../../src/shared/tasks';

test('an older exact block becomes the only pending draft and keeps the original coordinator boundary on restart', () => {
    const raw = (title: string) =>
        '```json\n' +
        JSON.stringify({
            title,
            goal: 'Inspect',
            assignments: [
                { ...fresh(chat.island), title, brief: 'Review', permission: 'full', doneBy: 'auto' },
            ],
        }) +
        '\n```';
    const turn = reply(raw('First') + '\n' + raw('Second'), 80);
    reply(raw('Later'), 40);
    const logs = s.db.logs[chat.id],
        through = logs.at(-1)!.seq;
    const [one, two, later] = planBlocks(logs);
    const cmd: AdoptPlan = { op: 'adoptPlan', source: one.source, through, raw: one.raw };
    const send = vi.spyOn(s, 'send');
    for (const source of [
        { ...one.source, turn: later.source.turn },
        { ...one.source, seq: later.source.seq },
        { ...one.source, offset: two.source.offset },
        { ...one.source, thread: uuid() },
    ])
        expect(() => s.tasks.command({ ...cmd, source })).toThrow();
    expect(() => s.tasks.command({ ...cmd, through: through - 1 })).toThrow();
    expect(() => s.tasks.command({ ...cmd, raw: two.raw })).toThrow();
    expect(s.tasks.tasks).toEqual([]);
    const id = s.tasks.command(cmd) as string;
    const task = s.tasks.task(id);
    expect(task).toMatchObject({
        phase: 'draft',
        title: 'First',
        draftTurn: turn,
        draftSource: one.source,
        assignments: [],
        coordinator: { thread: chat.id, afterSeq: through },
        draft: { raw: one.raw, assignments: [{ title: 'First', permission: 'full' }] },
    });
    expect(task.draft!.assignments[0]).not.toHaveProperty('doneBy');
    expect(task.coordinator?.options.permission).toBe('read');
    expect(planAction(one, task)).toBe('open');
    expect(planAction(two, task)).toBe('adopt');
    expect(() => s.tasks.command(cmd)).toThrow();
    expect(s.tasks.tasks).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
    expect(s.limits.totals(task)).toBe(0);
    const store = new Store(s.db.root);
    expect(store.state.tasks[0].draftSource).toEqual(one.source);
    expect(store.state.threads[0].task).toBe(id);
    expect(taskThreadLog(store.state.tasks[0], chat.id, store.logs[chat.id])).toEqual([]);
});

test('card adoption rejects unsafe rows and rechecks current catalog, paths, role and log version', () => {
    const row = { ...fresh(chat.island), title: 'Title', brief: 'Inspect' };
    const block = (patch: object) =>
        '```json\n' + JSON.stringify({ assignments: [{ ...row, ...patch }] }) + '\n```';
    // The malformed rows must each fail even when the default effort is available.
    s.models[chat.island] = [{ model: 'available', default: true, efforts: ['high'] }];
    const bad = [
        { permission: 'admin' },
        { effort: 'impossible' },
        { island: uuid() },
        { model: 'missing' },
        { writeScope: ['../outside'] },
        { deliverables: ['../no'] },
        { dependsOn: ['A'] },
        { dependsOn: ['unknown'] },
        { gate: 'skip' },
        { isolate: 'yes' },
    ];
    reply([...bad.map(block), block({ model: 'fixture' })].join('\n'), 30);
    const logs = s.db.logs[chat.id];
    const plans = planBlocks(logs);
    expect(plans.length).toBe(bad.length + 1);
    const cmds = plans.map(({ source, raw }): AdoptPlan => ({
        op: 'adoptPlan',
        source,
        raw,
        through: logs.at(-1)!.seq,
    }));
    for (const cmd of cmds) expect(() => s.tasks.command(cmd)).toThrow();
    const cmd = cmds.at(-1)!;
    delete s.models[chat.island];
    expect(() => s.tasks.command(cmd)).toThrow();
    s.models[chat.island] = [{ model: 'fixture', default: false, efforts: ['low'] }];
    expect(() => s.tasks.command(cmd)).toThrow();
    s.models[chat.island][0].efforts.push('high');
    chat.archivedAt = 1;
    expect(() => s.tasks.command(cmd)).toThrow();
    delete chat.archivedAt;
    reply('Revised', 1);
    expect(() => s.tasks.command(cmd)).toThrow();
    expect(s.tasks.tasks).toHaveLength(0);
    expect(s.tasks.command({ ...cmd, through: logs.at(-1)!.seq })).toBeTruthy();
});

test('card confirmation uses the user request; selected council points never import unrelated work', () => {
    const assignment = { ...fresh(chat.island), key: 'A', title: 'Small step', brief: 'Check it' };
    s.db.add(chat.id, uuid(), 'message.done', { role: 'user', text: 'Review the whole project' });
    reply('```json\n' + JSON.stringify({ assignments: [assignment] }) + '\n```', 1);
    const events = s.db.logs[chat.id],
        block = planBlocks(events)[0];
    const card: AdoptPlan = {
        op: 'adoptPlan',
        source: block.source,
        raw: block.raw,
        through: events.at(-1)!.seq,
    };
    const draft = promotionDraft(chat, events, '', false, card);
    expect(draft.fields.goal).toContain('Review the whole project');
    expect(draft.reuse).toBe(true);
    expect(() => promotionDraft(chat, events, '', false, { ...card, raw: 'changed' })).toThrow();
    const partial = promotionDraft(chat, events, '[A] Selected step', true);
    expect(partial.reuse).toBe(false);
    expect(summaryGoal(partial.fields)).toBe('[A] Selected step');
    expect(reviewChanges(partial, events).plan).toBeUndefined();
    expect(chat.task).toBeUndefined();
});
test('an editable card is rechecked by block offset, raw text and turn before any task exists', () => {
    const a = { ...fresh(chat.island), key: 'A', title: 'First', brief: 'One' };
    const fence = (title: string) =>
        '```json\n' + JSON.stringify({ assignments: [{ ...a, title }] }) + '\n```';
    reply(fence('First') + '\n' + fence('Second'), 1);
    const events = s.db.logs[chat.id],
        [first, last] = planBlocks(events);
    const command = {
        op: 'fromThread' as const,
        thread: chat.id,
        through: events.at(-1)!.seq,
        plan: last.source.turn,
        title: 'Chosen title',
        goal: 'Edited goal',
    };
    const selection = {
        op: 'adoptPlan' as const,
        source: first.source,
        raw: first.raw,
        through: command.through,
    };
    expect(() => s.taskCommand({ ...command, selection: { ...selection, raw: last.raw } })).toThrow(
        tr('cardPlan.stale'),
    );
    expect(() => s.taskCommand({ ...command, selection: { ...selection, through: 0 } })).toThrow(
        tr('cardPlan.stale'),
    );
    expect(chat.task).toBeUndefined();
    s.taskCommand({ ...command, selection });
    expect(s.tasks.task(chat.task!)).toMatchObject({
        goal: 'Edited goal',
        phase: 'draft',
        draftSource: first.source,
        title: command.title,
        draft: { assignments: [{ title: 'First' }] },
        assignments: [],
    });
});
