import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { panelCounts, panelSections, panelWork } from '../../src/renderer/assignment-work';
import { roundView } from '../../src/renderer/round-view';
import { TaskPage } from '../../src/renderer/task-page';
import { WorkPanel, workPage } from '../../src/renderer/work-panel';
import { tr } from '../../src/shared/i18n';
import { stamp } from '../../src/shared/quota';
import { fresh, type Assignment, type Task } from '../../src/shared/tasks';
import type { Snapshot, Thread } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';

function fixture(n: number) {
    const settings = defaults('zh-TW');
    const island = settings.islands[0].id;
    const options = { permission: 'ask' as const, model: '', effort: '' };
    const parent: Thread = {
        id: 'parent',
        island,
        options,
        title: 'Plan',
        project: 'project',
        task: 'task',
        role: 'coordinator',
    };
    const assignments = Array.from({ length: n }, (_, i): Assignment => ({
        ...fresh(island, 'K' + i),
        id: 'a' + i,
        task: 'task',
        title: 'Title ' + i,
        round: i < 12 ? 1 : 2,
        attempts: [
            {
                id: 'r' + i,
                kind: 'dispatch',
                n: 1,
                thread: 'th' + i,
                turns: ['one'],
                status: 'completed',
                startedAt: i + 1,
                endedAt: i + 2,
            },
        ],
    }));
    const task: Task = {
        id: 'task',
        project: parent.project,
        title: 'Task',
        goal: 'Goal',
        phase: 'active',
        createdAt: 1,
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 5,
        assignments,
        coordinator: { thread: parent.id, island, options },
    };
    const s: Snapshot = {
        settings,
        models: {},
        waits: {},
        logs: {},
        inbox: [],
        minuteMs: 60000,
        work: {},
        state: {
            tasks: [task],
            projects: [{ id: parent.project, path: './', name: 'Project' }],
            threads: [
                parent,
                ...assignments.map(a => ({
                    project: parent.project,
                    id: a.attempts[0].thread,
                    title: a.title,
                    task: task.id,
                    assignment: a.id,
                    island,
                    options,
                })),
            ],
        },
    };
    const sections = () => panelSections(panelWork(s, parent), s.logs.parent ?? []);
    return { s, task, parent, assignments, sections };
}
const noop = () => {};

test('12/12 then 1/4: scope changes the cards, not the history or the round denominator', () => {
    const { s, task, assignments } = fixture(16);
    for (const a of assignments.slice(13)) a.attempts = [];
    const view = roundView(s, task);
    expect(view.progress).toBe(
        tr('board.round', { n: 2 }) + ' · ' + tr('board.roundProgress', { done: 1, total: 4 }),
    );
    expect(view.assignments).toEqual(assignments.slice(12));
    expect(roundView(s, task, undefined, 'a0').assignments).toHaveLength(5);
    const all = roundView(s, task, view.next);
    expect(all.progress).toBe(tr('board.cumulative', { done: 13, total: 16 }));
    expect(all.assignments).toHaveLength(16);
    const render = (allThrough?: number) =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                s,
                t: task,
                now: 1000,
                open: noop,
                act: async () => {},
                leave: noop,
                answer: noop,
                changeScope: noop,
                allThrough,
            }),
        );
    const html = render();
    expect(html).toContain(view.progress);
    expect(html).toContain(tr('board.round', { n: 1 }) + ' · 12/12');
    expect(html).not.toContain('data-key="K0"');
    expect(html).not.toContain('data-key="K12"');
    expect(html).toContain('data-testid="ended-toggle" aria-expanded="false"');
    expect(html).toContain('data-key="K13"');
    expect(render(view.next)).toContain('data-key="K0"');
    expect(render(view.next)).toContain(all.progress);
    task.roundDraft = [fresh(assignments[0].island, 'Draft')];
    assignments[0].attempts.push({
        ...assignments[0].attempts[0],
        id: 'retry',
        n: 2,
        kind: 'redispatch',
        status: 'running',
        startedAt: 9000000,
    });
    expect(roundView(s, task).progress).toBe(view.progress);
    expect(roundView(s, task).assignments).toContain(assignments[0]);
    expect(roundView(s, task, view.next).all).toBe(true);
    assignments[15].round = 3;
    expect(roundView(s, task, view.next).all).toBe(false);
    delete assignments[0].round;
    expect(roundView(s, task).byId.get('a0')?.label).toBe(tr('board.estimatedRound', { n: 1 }));
});

test('57 jobs: oldest review and prior-round scheduled quota stay above all 54 closed results', () => {
    const { s, task, parent, assignments, sections } = fixture(57);
    assignments[0].gate = 'review';
    assignments[1].attempts[0].status = 'paused';
    assignments[56].attempts[0].status = 'running';
    const at = 1777777777777;
    const th = s.state.threads.find(x => x.id === 'th1')!;
    th.resetOnce = { at, turn: 'one', state: 'armed' };
    const list = sections();
    expect(panelCounts(s, parent)).toEqual({ total: 57, running: 1 });
    expect(list.attention.map(w => w.id)).toEqual(['assignment-a0']);
    expect(list.running.map(w => w.id)).toEqual(['assignment-a56']);
    expect(list.waiting.map(w => w.id)).toEqual(['assignment-a1']);
    expect(list.waiting[0].activity).toContain(stamp(at));
    expect(list.closed).toHaveLength(54);
    expect(list.history.map(g => [g.key, g.items.length])).toEqual([
        ['round:2', 44],
        ['round:1', 10],
    ]);
    const scope = roundView(s, task);
    expect(scope.assignments).toHaveLength(47);
    expect(scope.progress).toContain('44/45');
    const render = (selected?: string) =>
        renderToStaticMarkup(
            createElement(WorkPanel, {
                s,
                thread: parent,
                provider: 'claude',
                now: 1000,
                select: noop,
                close: noop,
                detail: () => null,
                openThread: noop,
                setHistory: noop,
                openTask: noop,
                answer: noop,
                reveal: noop,
                selected,
            }),
        );
    const html = render();
    expect(html.match(/data-testid="panel-item"/g)).toHaveLength(3);
    expect(html).toContain(tr('work.closed') + ' · 54');
    expect(html).toContain(stamp(at));
    expect(html).toContain(tr('task.manualReview'));
    expect(render('assignment-a12')).toContain('data-work="assignment-a12"');
    delete th.resetOnce;
    expect(sections().attention.map(w => w.id)).toContain('assignment-a1');
});

const work = (id: string, turnId: string): WorkItem => ({
    id,
    turnId,
    origin: id,
    title: id,
    background: true,
    type: 'subagent',
    status: 'completed',
    startedAt: 1,
    endedAt: 10,
});
test('only settled cards fold: exceptions keep their actions even when the task is terminal', () => {
    const { s, task, assignments } = fixture(10);
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                s,
                t: task,
                now: 1000,
                open: noop,
                act: async () => {},
                leave: noop,
                answer: noop,
            }),
        );
    assignments[1].attempts[0].status = 'stopped';
    assignments[2].attempts[0].status = 'failed';
    assignments[3].attempts[0].status = 'missing';
    assignments[4].gate = 'review';
    assignments[9].reviewsKey = assignments[4].key;
    assignments[5].worktree = {
        state: 'active',
        base: 'base',
        branch: 'feature',
        root: 'root',
        folder: 'folder',
        top: 'top',
        createdAt: 1,
    };
    s.busyThreads = ['th6'];
    s.work = { th7: [{ ...work('job', 'one'), status: 'running', endedAt: undefined }] };
    s.inbox.push({
        id: 'ask',
        key: 'ask',
        kind: 'question',
        thread: 'th8',
        title: 'Question',
        state: 'open',
        at: 1,
        detail: '',
    });
    const html = render();
    expect(html).not.toContain('data-key="K0"');
    for (const a of assignments.slice(1)) expect(html).toContain('data-key="' + a.key + '"');
    expect(html).toContain(tr('task.manualReview'));
    expect(html).toContain(tr('task.answer'));
    assignments[4].doneBy = 'user';
    expect(render()).not.toContain('data-key="K9"');
    task.assignments = assignments.slice(0, 2);
    const terminal = render();
    expect(terminal).toContain('data-key="K1"');
    expect(terminal).not.toContain('data-key="K0"');
    expect(terminal).toContain('data-testid="ended-toggle" aria-expanded="false"');
});

test('ordinary work groups by originating turn, with requests, verification and receipts resolved first', () => {
    const { s, parent, sections } = fixture(0);
    const rows = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].map((id, i) =>
        work(id, i < 7 ? 'a' : 'b'),
    );
    s.work!.parent = rows;
    rows[0].worker = 'child';
    rows[1].verify = { status: 'failed', exitCode: 1 };
    rows[2].verify = { status: 'queued' };
    rows[3].status = 'unknown';
    rows[4].status = 'failed';
    s.state.receipts = [
        {
            id: 'report',
            thread: parent.id,
            kind: 'worker',
            source: 'child',
            fingerprint: '',
            chars: 1,
            createdAt: 1,
            updatedAt: 1,
            state: 'uncertain',
        },
    ];
    s.inbox.push({
        id: 'q',
        key: 'q',
        kind: 'question',
        state: 'open',
        at: 1,
        thread: parent.id,
        turn: 'a',
        request: 'req',
        title: '',
        detail: '',
    });
    s.logs.parent = [
        { seq: 1, threadId: parent.id, at: 1, turnId: 'a', kind: 'turn.started', data: {} },
        {
            seq: 2,
            threadId: parent.id,
            at: 2,
            turnId: 'a',
            kind: 'input.requested',
            data: { workId: 'six', id: 'req' },
        },
        { seq: 3, threadId: parent.id, at: 3, turnId: 'b', kind: 'turn.started', data: {} },
    ];
    expect(sections().attention.map(w => w.id)).toEqual(['one', 'two', 'four', 'five', 'six']);
    expect(sections().waiting.map(w => w.id)).toEqual(['three']);
    expect(sections().history.map(g => [g.label, g.items.length])).toEqual([
        [tr('work.turn', { n: 1 }), 1],
        [tr('work.turn', { n: 2 }), 2],
    ]);
    s.state.receipts[0].state = 'accepted';
    s.inbox[0].state = 'closed';
    expect(sections().closed.map(w => w.id)).toEqual(['one', 'six', 'seven', 'eight', 'nine']);
    expect(workPage(rows, 2, rows[8])).toEqual([rows[0], rows[1], rows[8]]);
    expect(workPage(rows, 9, rows[8])).toEqual(rows);
});
