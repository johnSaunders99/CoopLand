import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { callTaskTool } from '../../src/main/task-tools';
import { Continuation, TaskPage, continuationPreview } from '../../src/renderer/task-page';
import { planInput, planReview, planConfig } from '../../src/shared/task-plan-blocks';
import { editorRows } from '../../src/shared/task-plan-diff';
import { type Task, type Input, current } from '../../src/shared/tasks';
import { type Thread } from '../../src/shared/types';
import { flowP0, flowNote } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

let s: Service, t: Task, th: Thread, added: Input[];
const revision = () => t.planRevision ?? 0;
const rows = () => editorRows(t);
const review = () => planReview(s.snapshot(), t, rows());
const save = (xs: Input[]) =>
    s.tasks.command({
        op: 'autosave',
        task: t.id,
        phase: 'active',
        revision: revision(),
        assignments: xs,
        excluded: [],
    });
const confirm = (rev = revision(), configReview?: string) =>
    s.tasks.command({
        op: 'confirmPlan',
        task: t.id,
        phase: 'active',
        revision: rev,
        full: [],
        configReview,
    });
const append = (assignments = added, preview = false, requestId = 'batch') =>
    callTaskTool(s, th, 'proposal', 'append_task_round', {
        task: t.id,
        revision: revision(),
        assignments,
        preview,
        requestId,
    });
const render = () =>
    renderToStaticMarkup(
        h(TaskPage, {
            initialEvidence: true,
            t,
            s: s.snapshot(),
            now: Date.now(),
            act: async () => {},
            open: () => {},
            leave: () => {},
            answer: () => {},
        }),
    );
const toggle = () =>
    s.tasks.command({
        op: 'settings',
        task: t.id,
        title: t.title,
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: t.maxParallel,
        codexFast: true,
    });

beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/flow-d-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const [i, j] = db.settings.islands;
    i.model = 'alpha';
    s = new Service(db, () => {});
    s.models[i.id] = [
        { model: 'alpha', default: true, efforts: ['high'], fastTier: 'priority' },
        { model: 'beta', default: false, efforts: ['high'] },
    ];
    s.models[j.id] = [{ model: 'other', default: true, efforts: ['high'] }];
    const project = s.project(root);
    th = s.thread(s.create(project, i.id));
    const flow = flowP0({ project, thread: th.id, island: i.id, task: uuid() });
    t = flow.task;
    th.task = t.id;
    th.role = 'coordinator';
    t.reportToCoordinator = false;
    t.assignments = flow.history;
    db.state.tasks.push(t);
    added = flow.latest.map(planInput);
    added[1].model = 'beta';
    added[2].island = j.id;
    added[2].model = 'other';
    vi.spyOn(s, 'send').mockImplementation(() => {
        throw Error('Unexpected provider send');
    });
    vi.spyOn(s.tasks, 'launch').mockImplementation(() => {
        throw Error('Unexpected dispatch');
    });
});
afterEach(() => {
    try {
        expect(s.send).not.toHaveBeenCalled();
        expect(s.tasks.launch).not.toHaveBeenCalled();
    } finally {
        s.close();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    }
});

test('123+5: permission edits survive board Fast, require current diff and approval', () => {
    const history = t.assignments.slice();
    expect(append(added, true)).toMatchObject({
        capacity: { used: 123, remaining: 5, added: 5, fits: true },
        dispatched: false,
    });
    expect(th.taskRequests).toBeUndefined();
    append();
    const xs = rows();
    xs[123] = { ...xs[123], title: 'Edited', brief: 'Manual text', permission: 'read' };
    save(xs);
    const before = revision(),
        old = review();
    toggle();
    const html = render();
    expect(html).toContain('data-testid="fast-change"');
    const diff = html.split('data-testid="fast-change"')[1].split('</section>')[0];
    expect(diff).toContain('N001');
    expect(diff).not.toMatch(/N002|N003|H001/);
    expect(rows()).toHaveLength(128);
    expect(rows()[123]).toMatchObject({ title: 'Edited', brief: 'Manual text', permission: 'read' });
    expect(() => confirm(before, old)).toThrow();
    expect(() => confirm(revision(), old)).toThrow();
    expect(() => confirm()).toThrow();
    const latest = review();
    delete s.models[th.island][0].fastTier;
    expect(() => confirm(revision(), latest)).toThrow();
    s.models[th.island][0].fastTier = 'priority';
    expect(t.assignments).toHaveLength(123);
    expect(th.taskRequests?.[0].state).toBe('pending_confirmation');
    confirm(revision(), review());
    expect(t.assignments.slice(123).map(a => planConfig(s.snapshot(), t, a).fast)).toEqual([
        true,
        false,
        false,
        true,
        true,
    ]);
    expect(t.assignments[123]).toMatchObject({
        permission: 'read',
        title: 'Edited',
        round: 8,
        attempts: [],
    });
    expect(t.assignments.slice(123).every(a => a.fast === undefined)).toBe(true);
    expect(t.assignments.slice(0, 123).every((a, n) => a === history[n])).toBe(true);
    expect(th.taskRequests?.[0].state).toBe('modified');
});

test('returning Fast to off after an unset preference preserves the unchanged proposal', () => {
    delete t.codexFast;
    append();
    toggle();
    const stale = review();
    s.tasks.command({
        op: 'settings',
        task: t.id,
        title: t.title,
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: t.maxParallel,
        codexFast: false,
    });
    expect(() => confirm(revision(), stale)).toThrow();
    confirm();
    expect(t.assignments).toHaveLength(128);
    expect(t.assignments.slice(123).every(a => !a.fast)).toBe(true);
});

test('permission alone is accepted without an extra Fast review', () => {
    append();
    const xs = rows();
    xs[124] = { ...xs[124], permission: 'read' };
    save(xs);
    confirm();
    expect(t.assignments[124].permission).toBe('read');
    expect(t.assignments).toHaveLength(128);
});

test('editing a permission cannot repin a different island default during Fast review', () => {
    append();
    const xs = rows();
    xs[123] = {
        ...xs[123],
        permission: 'read',
    };
    save(xs);
    toggle();
    s.island(th.island).model = 'beta';
    expect(() => confirm(revision(), review())).toThrow();
    expect(t.roundDraft?.[123].permission).toBe('read');
    expect(t.assignments).toHaveLength(123);
});

test('a filled slot after manual staging rejects the batch and retains the original edits', () => {
    save([...rows(), ...added]);
    const original = JSON.stringify(t.roundDraft);
    const [other] = flowP0({ task: t.id, island: th.island }).latest;
    t.assignments.push({ ...other, key: 'elsewhere', id: 'other-row', attempts: [] });
    t.planRevision = revision() + 1;
    expect(() => confirm()).toThrow('124/128');
    expect(JSON.stringify(t.roundDraft)).toBe(original);
    expect(t.assignments).toHaveLength(124);
});

test('changed board is not covered by a Fast review, cancellation never dispatches', () => {
    append();
    toggle();
    s.tasks.command({ op: 'budget', task: t.id, cap: 20000 });
    expect(() => confirm(revision(), review())).toThrow();
    expect(t.roundDraft).toHaveLength(128);
    s.tasks.command({ op: 'cancelRound', task: t.id, revision: revision() });
    expect(th.taskRequests?.[0].state).toBe('cancelled');
    expect(t.assignments).toHaveLength(123);
});

test.each([123, 128])(
    '%i cumulative: manual, JSON and MCP reject the entire overflow with no receipt',
    used => {
        if (used === 128) t.assignments.push(...flowP0({ task: t.id, island: th.island }).latest);
        const extra = { ...added[1], key: 'EXTRA' };
        const batch = used === 123 ? [...added, extra] : [extra];
        const before = JSON.stringify(t);
        expect(() => append(batch, true)).toThrow(/row_limit/);
        expect(() => append(batch)).toThrow(/row_limit/);
        expect(() => save([...rows(), ...batch])).toThrow(used + '/128');
        const offer = (xs: Input[]) => {
            const text = '```json\n' + JSON.stringify({ assignments: xs }) + '\n```';
            s.db.logs[th.id] = [
                {
                    threadId: th.id,
                    seq: 1,
                    turnId: 'next',
                    at: 1,
                    kind: 'message.done',
                    data: { id: 'message', role: 'assistant', text },
                },
                {
                    threadId: th.id,
                    seq: 2,
                    turnId: 'next',
                    at: 2,
                    kind: 'turn.ended',
                    data: { status: 'completed' },
                },
            ];
            return s.tasks.command({ op: 'stageRound', turn: 'next', task: t.id, revision: revision() });
        };
        expect(() => offer(batch)).toThrow(used + '/128');
        expect(JSON.stringify(t)).toBe(before);
        expect(th.taskRequests).toBeUndefined();
        if (used === 123) {
            offer([planInput(t.assignments[0]), ...added]);
            expect(t.roundPreview?.assignments).toHaveLength(5);
            expect(render()).toContain('123/128');
        } else {
            expect(render()).toContain('128/128');
            save(rows());
            expect(t.roundDraft).toHaveLength(128);
        }
    },
);

test('full-board handoff is a repeatable read-only index; unresolved dependencies and receipts stay open', () => {
    const flow = flowP0({ task: t.id, island: th.island, project: t.project, thread: th.id, unmerged: true });
    t = flow.task;
    flow.latest[0].dependsOn.push(flow.workspace.key);
    t.draftOffer = {
        turn: 'next',
        raw:
            '```json\n' +
            JSON.stringify({ assignments: [{ ...added[0], key: 'FOLLOW', title: 'Follow up' }] }) +
            '\n```',
    };
    t.budget = 12345;
    const receipt = {
        id: 'receipt-1',
        thread: th.id,
        task: t.id,
        kind: 'report' as const,
        state: 'uncertain' as const,
        createdAt: 1,
        updatedAt: 2,
        fingerprint: 'binding',
        chars: 10,
    };
    s.db.state.receipts = [receipt];
    t.reviewReceipts = { [receipt.id]: 'review-link' };
    const before = JSON.stringify([t, s.db.state.receipts]);
    const snapshot = s.snapshot();
    const preview = continuationPreview(t, snapshot);
    expect(preview.history).toHaveLength(125);
    expect(preview.pending.map(x => x.key)).toEqual(expect.arrayContaining(['H002', 'N001', 'N005']));
    expect(preview.history.find(x => x.key === 'H001')).toMatchObject({
        task: t.id,
        id: flow.dependency.id,
        round: 1,
        note: flowNote,
        attempts: [
            { id: 'attempt-H001', turn: 'turn-H001', version: current(flow.dependency)?.reviewVersion },
        ],
    });
    expect(preview.receipts[0]).toMatchObject({ pending: true, id: 'receipt-1', review: 'review-link' });
    expect(JSON.stringify(preview)).not.toMatch(/"budget"|"permission"|"writeScope"|"authority"/);
    const open = () => renderToStaticMarkup(h(Continuation, { t, s: snapshot }));
    const html = open();
    expect(html).toContain(flowNote);
    expect(html).toContain('Follow up');
    expect(html).toContain('receipt-1');
    expect(html).not.toContain('<button');
    expect(open()).toEqual(html);
    expect(JSON.stringify([t, s.db.state.receipts])).toBe(before);
});
