import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { Sidebar, taskViews, useSidebar, type Workspace } from '../../src/renderer/Sidebar';
import { projectScene, resultSnapshot } from '../../src/renderer/islands/model';
import { Arrivals, newestResults, threadResult } from '../../src/renderer/media/arrivals';
import { apply } from '../../src/renderer/snapshot';
import { assignmentBoard } from '../../src/renderer/task-cards';
import { taskWork } from '../../src/renderer/assignment-work';
import { deskTurn } from '../../src/shared/activity';
import { tr } from '../../src/shared/i18n';
import { floatSnapshot } from '../../src/shared/log-memory';
import { fresh, type Assignment, type Task } from '../../src/shared/tasks';
import type { Event, Snapshot, Thread } from '../../src/shared/types';
import { threadWatch } from '../../src/shared/watch';

// The unrelated group navigation subscribes to a desktop-only external store.
vi.mock('../../src/renderer/group-chat', () => ({ GroupNav: () => null }));
vi.mock('../../src/renderer/external/Origin', () => ({ Origin: () => null }));

function fixture() {
    const settings = defaults('zh-TW');
    settings.islands = settings.islands.filter(i => i.provider === 'claude').slice(0, 1);
    const island = settings.islands[0].id;
    const threads: Thread[] = ['a', 'b'].map(id => ({
        id,
        title: id,
        island,
        project: 'p',
        options: { model: '', effort: 'high', permission: 'ask' },
    }));
    const s: Snapshot = {
        settings,
        models: {},
        waits: {},
        minuteMs: 60000,
        inbox: [],
        logs: {},
        state: { projects: [{ id: 'p', name: 'Project', path: 'D:/workspace' }], tasks: [], threads },
    };
    const assign = () => {
        const a: Assignment = {
            ...fresh(island, 'A'),
            id: 'row',
            task: 'task',
            title: 'Work',
            gate: 'review',
            round: 1,
            attempts: [
                {
                    id: 'attempt',
                    n: 1,
                    thread: 'a',
                    startedAt: 1,
                    kind: 'dispatch',
                    turns: ['one'],
                    status: 'completed',
                },
            ],
        };
        const t: Task = {
            id: a.task,
            title: 'Task',
            project: 'p',
            goal: 'Goal',
            phase: 'active',
            createdAt: 1,
            autoDispatch: false,
            maxParallel: 2,
            reportToCoordinator: false,
            assignments: [a],
        };
        Object.assign(threads[0], { task: t.id, assignment: a.id });
        s.state.tasks.push(t);
        return { a, t, r: a.attempts[0] };
    };
    return { s, assign, th: threads[0] };
}
const event = (
    threadId: string,
    turnId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'] = {},
): Event => ({ threadId, turnId, seq, at: seq, kind, data });
const image = '![preview](result.png)';
const reply = (id: string, turn: string, seq: number, text = image) =>
    event(id, turn, seq, 'message.done', { role: 'assistant', id: 'm', text });
const complete = (id: string, turn: string, seq: number, text = image) => [
    event(id, turn, seq, 'turn.started'),
    reply(id, turn, seq + 1, text),
    event(id, turn, seq + 2, 'turn.ended', { status: 'completed' }),
];
function sidebar(s: Snapshot, seenResults = new Map<string, string>()) {
    function Tree() {
        const workspace = {
            s,
            now: 50,
            tid: 'a',
            isl: s.settings.islands[0],
            taskView: taskViews(s, {}),
        } as Workspace;
        return createElement(Sidebar, {
            workspace,
            tree: useSidebar(),
            modes: null,
            pid: 'p',
            taskId: '',
            settings: false,
            lastChat: { current: '' },
            seenResults,
            openResult: vi.fn(),
            enterRoom: vi.fn(),
            setProject: vi.fn(),
            setThread: vi.fn(),
            setPage: vi.fn(),
            setExtraProjectId: vi.fn(),
        });
    }
    return render(createElement(Tree));
}

test('map follows the desk, unread is per thread, even with identical image names and a cold reload', () => {
    const { s } = fixture();
    s.logs.a = complete('a', 'one', 1);
    s.logs.b = complete('b', 'one', 4);
    const [a, b] = s.state.threads.map(th => threadResult(s, th)!.source);
    expect(a.identity).not.toBe(b.identity);
    expect(sidebar(s).match(/class="thread-result"/g)).toHaveLength(2);
    expect(newestResults(s, 8).map(r => r.source)).toEqual([b]);
    const read = new Map([['b', b.identity]]);
    expect(sidebar(s, read).match(/class="thread-result"/g)).toHaveLength(1);
    const live = apply(s, { event: event('b', 'two', 9, 'turn.started') });
    expect(newestResults(live, 10)).toEqual([]);
    expect(threadResult(live, s.state.threads[1])).toBeUndefined();
    const done = apply(live, {
        stream: [
            reply('b', 'one', 10),
            reply('b', 'two', 11, 'Text only'),
            event('b', 'two', 12, 'turn.ended', { status: 'completed' }),
            reply('b', 'two', 13),
            reply('b', 'one', 14),
        ],
    });
    for (const view of [done, structuredClone(done), floatSnapshot(done)]) {
        expect(newestResults(view, 20)).toEqual([]);
        expect(threadResult(view, view.state.threads[0])?.source).toEqual(a);
        expect(threadResult(view, view.state.threads[1])).toBeUndefined();
        expect(sidebar(view).match(/class="thread-result"/g)).toHaveLength(1);
    }
    expect(done.logs.b.filter(e => e.data.text === image)).toHaveLength(4);
    expect(b).toMatchObject({ thread: 'b', path: 'result.png' });
});

test('map component uses the actor clock, not the age of a late message or the unread clock', () => {
    const { s, th } = fixture();
    s.logs.a = complete('a', 'one', 1);
    const at = vi.spyOn(Date, 'now');
    const map = () => render(createElement(Arrivals, { s, open: vi.fn() }));
    try {
        at.mockReturnValue(4);
        expect(map()).toContain('arrival-strip');
        expect(resultSnapshot(s, projectScene(s, 4, 0).actors).resultDeadline).toBe(3003);
        s.logs.b = complete('b', 'two', 5, 'Text');
        at.mockReturnValue(8);
        expect(map()).toBe('');
        s.logs.a = [...s.logs.a, ...complete('a', 'three', 9)];
        at.mockReturnValue(4000);
        expect(map()).toContain('arrival-strip');
        at.mockReturnValue(600011);
        expect(map()).toBe('');
        expect(threadResult(s, th)?.message).toBe('three:m');
    } finally {
        at.mockRestore();
    }
});

test('reservation and early start replace the failed display without replacing the durable action state', () => {
    const { s, th, assign } = fixture();
    const { a, t, r } = assign();
    r.status = 'failed';
    r.error = 'Old error';
    s.logs.a = [
        event('a', 'one', 1, 'turn.started'),
        event('a', 'one', 2, 'error', { category: 'network' }),
        event('a', 'one', 3, 'turn.ended', { status: 'failed' }),
    ];
    expect(threadWatch(s, th, 4).state).toBe('failed');
    s.busyThreads = ['a'];
    expect(threadWatch(s, th, 5)).toMatchObject({ state: 'running', code: 'work.running' });
    expect(deskTurn(s, th).meter).toEqual([]);
    expect(sidebar(s)).toContain(tr('work.running'));
    const started = apply(s, {
        stream: [
            event('a', 'two', 6, 'turn.started', { task: t.id }),
            event('a', 'two', 7, 'activity', { labelMsg: { code: 'activity.replying' } }),
            event('a', 'one', 8, 'turn.ended', { status: 'failed' }),
        ],
    });
    expect(sidebar(started)).toContain(tr('activity.replying'));
    const waiting = apply(started, {
        event: event('a', 'two', 9, 'approval.requested', { id: 'q', title: 'Inspect' }),
    });
    expect(taskViews(waiting, {})(t).states.get(a.id)).toMatchObject({
        column: 2,
        label: tr('task.awaitingApproval'),
    });
    expect(threadWatch(waiting, th, 10).state).toBe('approval');
    expect(projectScene(waiting, 10, 0).actors[0].pose.rank).toBe(0);
    const answered = apply(waiting, { event: event('a', 'two', 10, 'approval.resolved', { id: 'q' }) });
    expect(taskViews(answered, {})(t).states.get(a.id)?.column).toBe(1);
    for (const view of [s, started, structuredClone(started)]) {
        const state = taskViews(view, {})(view.state.tasks[0]).states.get(a.id)!;
        expect(state).toMatchObject({ st: 'failed', resuming: true, column: 1, tone: { tone: 'busy' } });
        expect(assignmentBoard(view, view.state.tasks[0], 10).states.get(a.id)).toEqual(state);
        expect(projectScene(view, 10, 0).actors[0].pose.rank).toBe(3);
    }
    t.coordinator = { thread: 'b', island: th.island, options: th.options };
    const worker = taskWork(s, s.state.threads[1])[0];
    expect(worker.section).toBe('running');
    expect(worker.summary).toBeUndefined();
    s.inbox.push({
        id: 'req',
        key: 'req',
        kind: 'approval',
        thread: 'a',
        turn: 'one',
        request: 'q',
        at: 4,
        title: 'Review',
        detail: 'Inspect',
        state: 'open',
    });
    expect(threadWatch(s, th, 10).state).toBe('approval');
    expect(taskViews(s, {})(t).states.get(a.id)).toMatchObject({
        column: 2,
        label: tr('task.awaitingApproval'),
    });
    expect(sidebar(s)).toContain(tr('task.awaitingApproval'));
    expect(projectScene(s, 10, 0).actors[0].pose.rank).toBe(0);
    const unrelated = structuredClone(s);
    unrelated.inbox[0].attempt = 'other';
    expect(threadWatch(unrelated, th, 10).state).toBe('running');
    expect(taskViews(unrelated, {})(unrelated.state.tasks[0]).states.get(a.id)?.column).toBe(1);
    expect(unrelated.inbox[0].state).toBe('open');
    expect(r.status).toBe('failed');
});

test('replacement, verification and a silent continuation revoke only automatic results', () => {
    const { s, th, assign } = fixture();
    const { a, t, r } = assign();
    s.logs.a = complete('a', 'one', 1);
    expect(threadResult(s, th)?.message).toBe('one:m');
    const orphan = structuredClone(s);
    orphan.state.threads = [];
    expect(threadResult(orphan, th)).toBeUndefined();
    const conflict = structuredClone(s);
    conflict.logs.a[1].data.attempt = 'other';
    expect(threadResult(conflict, th)).toBeUndefined();
    expect(assignmentBoard(conflict, conflict.state.tasks[0], 4).works.get(a.id)?.reply).toBe('');
    s.verifyingThreads = ['a'];
    expect(threadResult(s, th)).toBeUndefined();
    s.verifyingThreads = [];
    a.attempts.push({ ...r, id: 'next', n: 2, startedAt: 4, turns: [], status: 'running' });
    expect(threadWatch(s, th, 5).state).toBe('running');
    expect(threadResult(s, th)).toBeUndefined();
    expect(assignmentBoard(s, t, 5).works.get(a.id)?.reply).toBe('');
    a.attempts[1].thread = 'b';
    expect(threadResult(s, th)).toBeUndefined();
    expect(s.logs.a[1].data.text).toBe(image);
});

test('missing thread: require a unique latest attempt/turn, without a child or unrelated fallback', () => {
    const { s, assign, th } = fixture();
    const { t, a, r } = assign();
    s.state.threads = [];
    s.logs.a = [
        reply('a', 'one', 1, 'Result A'),
        {
            ...reply('a', 'one', 2, 'Child'),
            data: { role: 'assistant', parent: 'child', island: 'elsewhere', text: 'Child' },
        },
    ];
    const result = () => assignmentBoard(s, t, 10).works.get(a.id)?.reply;
    expect(result()).toBe('Result A');
    r.turns.push('silent');
    expect(result()).toBe('');
    r.turns = ['one'];
    a.attempts.unshift({ ...r, id: 'conflict' });
    expect(result()).toBe('');
    a.attempts.shift();
    t.assignments.push({ ...a, id: 'other' });
    expect(result()).toBe('');
    t.assignments.pop();
    for (const conflict of [
        { task: 'elsewhere' },
        { assignment: 'other' },
        { island: 'other' },
        { project: 'other' },
    ]) {
        s.state.threads = [{ ...th, ...conflict }];
        expect(result()).toBe('');
    }
    s.state.threads = [];
    for (const conflict of [
        { task: 'other' },
        { assignment: 'other' },
        { island: 'other' },
        { attempt: 'old' },
    ]) {
        s.logs.a = [event('a', 'one', 1, 'turn.started', conflict), reply('a', 'one', 2, 'Wrong')];
        expect(result()).toBe('');
    }
    s.logs.a = [reply('b', 'one', 1, 'Wrong')];
    expect(result()).toBe('');
});
