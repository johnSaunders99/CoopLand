import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { projectScene, resultSnapshot, transitions } from '../../src/renderer/islands/model';
import { subscribeFloat } from '../../src/renderer/islands/FloatBar';
import { newRoom, roomScene } from '../../src/renderer/islands/room-scene';
import { townRoster } from '../../src/renderer/islands/town-residents';
import type { Group } from '../../src/shared/group-chat';
import { newestResults, threadResult } from '../../src/renderer/media/arrivals';
import { assignmentBoard } from '../../src/renderer/task-cards';
import { createProjectTrees } from '../../src/renderer/perf/sidebar';
import { apply } from '../../src/renderer/snapshot';
import { deskTurn } from '../../src/shared/activity';
import { ledger } from '../../src/shared/ledger';
import { floatCard } from '../../src/shared/float';
import { floatSnapshot } from '../../src/shared/log-memory';
import type { Assignment, Task } from '../../src/shared/tasks';
import type { Event, Snapshot, Thread, Update } from '../../src/shared/types';

function fixture(): Snapshot {
    const settings = defaults('en');
    settings.islands = [settings.islands.find(i => i.provider === 'claude')!];
    const threads: Thread[] = ['a', 'b'].map(id => ({
        id,
        island: settings.islands[0].id,
        title: id,
        project: 'p',
        options: { model: '', effort: 'high', permission: 'ask' },
    }));
    return {
        settings,
        state: { threads, projects: [{ id: 'p', path: 'D:/workspace', name: 'p' }], tasks: [] },
        logs: {},
        models: {},
        waits: {},
        minuteMs: 60000,
        inbox: [],
    };
}
function event(
    threadId: string,
    turnId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'] = {},
): Event {
    return { threadId, turnId, at: seq, seq, kind, data };
}
const failed = (id: string) => [
    event(id, 'old', 1, 'turn.started'),
    event(id, 'old', 2, 'error', { category: 'network' }),
    event(id, 'old', 3, 'turn.ended', { status: 'failed' }),
];
const actor = (s: Snapshot, now = 100) => projectScene(s, now, 0).actors[0];
function assign(s: Snapshot) {
    const th = s.state.threads[0];
    th.task = 'task';
    th.assignment = 'row';
    const a: Assignment = {
        task: 'task',
        title: 'R',
        brief: 'Test',
        writeScope: [],
        deliverables: [],
        effort: 'high',
        permission: 'ask',
        id: 'row',
        key: 'R',
        island: th.island,
        gate: 'review',
        dependsOn: [],
        attempts: [
            {
                id: 'first',
                n: 1,
                kind: 'dispatch',
                thread: th.id,
                startedAt: 1,
                turns: ['old'],
                status: 'failed',
            },
            {
                id: 'retry',
                n: 2,
                kind: 'continue',
                thread: th.id,
                startedAt: 4,
                turns: [],
                status: 'running',
            },
        ],
    };
    s.state.tasks.push({ id: 'task', phase: 'active', assignments: [a] } as Task);
    return a;
}

test('a retry owns the desk before the first row; a parallel failure remains on its own thread', () => {
    let s = fixture();
    s.logs = { a: failed('a'), b: failed('b') };
    expect(actor(s).pose.sign).toBe('×');
    const sidebar = createProjectTrees();
    expect(sidebar(s, 'p', '', 10).map(n => n.watch.state)).toEqual(['failed', 'failed']);
    s = { ...s, busyThreads: ['a'] };
    expect(actor(s).pose).toMatchObject({ rank: 3, thread: { id: 'a' } });
    expect(sidebar(s, 'p', 'b', 10).map(n => n.watch.state)).toEqual(['running', 'failed']);
    s = apply(s, {
        stream: [
            event('a', 'new', 4, 'turn.started'),
            event('a', 'new', 5, 'activity', { labelMsg: { code: 'activity.replying' } }),
            event('a', 'old', 6, 'error', { category: 'auth' }),
            event('a', 'old', 7, 'turn.ended', { status: 'failed' }),
        ],
    });
    expect(actor(s).pose).toMatchObject({ anim: 'type', at: 5, thread: { id: 'a' } });
    s = apply(s, { event: event('a', 'new', 8, 'turn.ended', { status: 'completed' }) });
    s = { ...s, busyThreads: [] };
    for (const replay of [s, floatSnapshot(s), structuredClone(s)]) {
        expect(actor(replay).pose).toMatchObject({ anim: 'cheer', thread: { id: 'a' } });
        expect(actor(replay, 3010).pose.anim).toBe('idle');
        expect(sidebar(replay, 'p', 'a', 100).map(n => n.watch.state)).toEqual(['done', 'failed']);
    }
    expect(s.logs.a.slice(0, 3)).toEqual(failed('a'));
});

test('an index for a new attempt does not inherit the prior attempt failure', () => {
    const s = fixture();
    s.logs.a = failed('a');
    assign(s);
    expect(actor(s).pose).toMatchObject({ rank: 3, thread: { id: 'a' } });
});

test('a reservation overrides an old board failure without granting actions or hiding a request', () => {
    const s = fixture();
    const a = assign(s),
        task = s.state.tasks[0];
    a.attempts.pop();
    s.logs.a = failed('a');
    const board = () => assignmentBoard(s, task, 10);
    expect(board().states.get(a.id)?.tone.tone).toBe('error');
    s.busyThreads = ['a'];
    const reserved = board();
    expect(reserved.resuming.has(a.id)).toBe(true);
    expect(reserved.states.get(a.id)).toMatchObject({ st: 'failed', column: 1, tone: { tone: 'busy' } });
    expect(a.attempts[0].status).toBe('failed');
    s.inbox = [
        {
            id: 'i',
            key: 'i',
            thread: 'a',
            kind: 'question',
            turn: 'old',
            request: 'q',
            title: '',
            detail: '',
            at: 4,
            state: 'open',
        },
    ];
    expect(board().states.get(a.id)).toMatchObject({ column: 2, tone: { tone: 'wait' } });
    expect(actor(s).pose.rank).toBe(1);
});

test('a historical attempt and an archived conversation cannot displace current work', () => {
    const s = fixture();
    s.logs.a = failed('a');
    s.logs.b = [event('b', 'current', 4, 'turn.started')];
    const a = assign(s);
    Object.assign(s.state.threads[1], { task: 'task', assignment: 'row' });
    Object.assign(a.attempts[1], { thread: 'b', turns: ['current'] });
    expect(actor(s).pose.thread?.id).toBe('b');
    s.state.threads[0].archivedAt = 7;
    expect(actor(s).pose.thread?.id).toBe('b');
});

const picture = (id: string, turn: string, seq: number) =>
    event(id, turn, seq, 'message.done', { role: 'assistant', id: 'm', text: '![preview](result.png)' });
const completed = (id: string, turn: string, seq: number) =>
    event(id, turn, seq, 'turn.ended', { status: 'completed' });
const results = (s: Snapshot, now = 100) => newestResults(resultSnapshot(s, projectScene(s, now, 0).actors));

test('late accounting corrects only its own meter and does not refresh an idle image', () => {
    const s = fixture();
    s.logs.a = [
        event('a', 'now', 1, 'turn.started'),
        picture('a', 'now', 2),
        completed('a', 'now', 3),
        event('a', 'now', 610000, 'usage', { scope: 'final', output: 10 }),
        event('a', 'old', 610001, 'usage', { scope: 'final', output: 99 }),
    ];
    expect(ledger(deskTurn(s, s.state.threads[0]).meter).live.output).toBe(10);
    expect(actor(s, 610002).pose.at).toBe(3);
    expect(results(s, 610002)).toEqual([]);
});

test('the badge moves with the desk, not the latest image anywhere on that island', () => {
    let s = fixture();
    s.logs.a = [event('a', 'old', 1, 'turn.started'), picture('a', 'old', 2), completed('a', 'old', 3)];
    const pinned = results(s)[0].source;
    expect(pinned).toMatchObject({ thread: 'a', path: 'result.png' });
    expect(results(s, 600004)).toEqual([]);
    s = apply(s, { event: event('b', 'other', 4, 'turn.started') });
    expect(results(s)).toEqual([]);
    s = apply(s, { event: completed('b', 'other', 5) });
    for (const view of [s, floatSnapshot(s), structuredClone(s)]) {
        expect(results(view, 4000)).toEqual([]);
        expect(threadResult(view, view.state.threads[0])?.source).toEqual(pinned);
    }
    s = apply(s, {
        stream: [
            event('a', 'fresh', 6, 'turn.started'),
            picture('a', 'fresh', 7),
            completed('a', 'fresh', 8),
            picture('a', 'old', 9),
        ],
    });
    expect(results(s)[0].message).toBe('fresh:m');
    expect(results(s)[0].source.identity).not.toBe(pinned.identity);
    expect(pinned).toMatchObject({ thread: 'a', path: 'result.png' });
    s = apply(s, {
        stream: [
            event('a', 'silent', 10, 'turn.started'),
            picture('a', 'fresh', 11),
            completed('a', 'silent', 12),
        ],
    });
    expect(results(s)).toEqual([]);
    expect(s.logs.a.filter(e => e.kind === 'message.done')).toHaveLength(4);
});

test('parallel island work cannot consume a result from the other island', () => {
    const s = fixture();
    const island = defaults('en').islands.find(i => i.provider === 'codex')!;
    s.settings.islands.push(island);
    s.state.threads[1].island = island.id;
    s.logs.a = [event('a', 'old', 1, 'turn.started'), picture('a', 'old', 2), completed('a', 'old', 3)];
    s.logs.b = [event('b', 'old', 4, 'turn.started')];
    expect(results(s).map(r => r.thread.id)).toEqual(['a']);
    const next = apply(s, { stream: [picture('b', 'old', 5), completed('b', 'old', 6)] });
    expect(results(next).map(r => r.thread.id)).toEqual(['b', 'a']);
});

test('an idle stand-in does not inherit the work model’s image', () => {
    const s = fixture();
    s.logs.a = [
        event('a', 'one', 1, 'turn.started'),
        event('a', 'one', 2, 'model', { name: 'claude-sonnet-5' }),
        picture('a', 'one', 3),
        completed('a', 'one', 4),
    ];
    expect(actor(s).character.key).toBe('sonnet');
    expect(results(s)).toHaveLength(1);
    expect(actor(s, 4000).character.key).not.toBe('sonnet');
    expect(results(s, 4000)).toEqual([]);
});

test('town and desk agree on a live worker, an older open failure, idle and a fresh failure', () => {
    let s = fixture();
    const members = [s.settings.islands[0].id];
    const group: Group = {
        id: 'g',
        title: '',
        members,
        createdAt: 0,
        messages: [],
        pins: [],
        seq: 0,
        sessions: {},
    };
    const roster = (now: number) => townRoster(s, group, undefined, now);
    s.logs.b = failed('b');
    s.inbox.push({
        id: 'failure',
        key: 'failure',
        kind: 'failed',
        thread: 'b',
        turn: 'old',
        state: 'open',
        at: 3,
        title: 'Failure',
        detail: 'Test',
    });
    expect(roster(4).homes[0].sign).toBe('×');
    s = apply(s, { event: event('a', 'new', 5, 'turn.started') });
    expect(roster(6).members[0].thread).toBe('a');
    s = apply(s, { event: completed('a', 'new', 7) });
    expect(roster(8).homes[0].anim).toBe('cheer');
    expect(roster(4000).homes[0].anim).toBe('idle');
    expect(s.inbox[0].state).toBe('open');
    s = apply(s, {
        stream: [
            event('a', 'failed', 4001, 'turn.started'),
            event('a', 'failed', 4002, 'turn.ended', { status: 'failed' }),
        ],
    });
    s.inbox = [...s.inbox, { ...s.inbox[0], id: 'f', key: 'f', thread: 'a', turn: 'failed', at: 4002 }];
    expect(roster(4003).homes[0].sign).toBe('×');
    expect(actor(s, 4003).pose.sign).toBe('×');
});

test('a current assignment reply is preserved; a new assignment on the island has its own source', () => {
    const s = fixture();
    const a = assign(s),
        task = s.state.tasks[0];
    a.attempts[1].turns = ['art'];
    a.attempts[1].status = 'completed';
    s.logs.a = [event('a', 'art', 5, 'turn.started'), picture('a', 'art', 6), completed('a', 'art', 7)];
    expect(assignmentBoard(s, task, 8).works.get(a.id)?.reply).toBe('![preview](result.png)');
    expect(results(s)[0].source.thread).toBe('a');
    const b: Assignment = {
        ...a,
        id: 'other',
        key: 'B',
        attempts: [
            {
                id: 'other-attempt',
                thread: 'b',
                n: 1,
                kind: 'dispatch',
                startedAt: 8,
                turns: ['other'],
                status: 'running',
            },
        ],
    };
    task.assignments.push(b);
    Object.assign(s.state.threads[1], { task: task.id, assignment: b.id });
    s.logs.b = [event('b', 'other', 8, 'turn.started')];
    expect(results(s)).toEqual([]);
    b.attempts[0].status = 'completed';
    s.logs.b = [...s.logs.b, completed('b', 'other', 9)];
    expect(results(floatSnapshot(s))).toEqual([]);
    expect(assignmentBoard(s, task, 10).works.get(b.id)?.reply).toBe('');
    expect(assignmentBoard(s, task, 10).works.get(a.id)?.reply).toBe('![preview](result.png)');
});

test('a silent retry has no old card reply, cumulative time stays intact and verification can fail', () => {
    const s = fixture();
    const a = assign(s),
        task = s.state.tasks[0],
        retry = a.attempts[1];
    s.logs.a = [event('a', 'old', 1, 'turn.started'), picture('a', 'old', 2), completed('a', 'old', 3)];
    const board = () => assignmentBoard(s, task, 10);
    expect(results(s)).toEqual([]);
    expect(board().works.get(a.id)).toMatchObject({ reply: '', turns: 1 });
    retry.turns.push('new');
    retry.status = 'completed';
    s.logs.a = [
        ...s.logs.a,
        event('a', 'new', 5, 'turn.started'),
        completed('a', 'new', 6),
        picture('a', 'old', 7),
    ];
    expect(board().works.get(a.id)).toMatchObject({ reply: '', turns: 2, work: 3 });
    expect(board().states.get(a.id)?.st).toBe('review');
    s.verifyingThreads = ['a'];
    const tree = createProjectTrees();
    expect(tree(s, 'p', '', 10)[0].watch.state).toBe('running');
    expect(actor(s).pose).toMatchObject({ rank: 3, anim: 'test' });
    expect(tree({ ...s, verifyingThreads: [] }, 'p', '', 10)[0].watch.state).toBe('done');
    s.verifyingThreads = [];
    retry.status = 'failed';
    retry.verify = { id: 'v', status: 'failed', command: 'check', at: 9 };
    expect(actor(s).pose.sign).toBe('×');
    expect(board().states.get(a.id)?.st).toBe('failed');
});

test('an open background approval still points to its source; a late model and error do not win', () => {
    const s = fixture();
    s.logs.a = [
        ...failed('a'),
        event('a', 'new', 4, 'turn.started'),
        event('a', 'new', 5, 'model', { name: 'claude-sonnet-5' }),
        event('a', 'old', 6, 'model', { name: 'claude-haiku-5' }),
        event('a', 'old', 7, 'error', { category: 'auth' }),
    ];
    s.inbox = [
        {
            id: 'req',
            key: 'req',
            kind: 'approval',
            thread: 'b',
            request: 'r',
            turn: 'prior',
            state: 'open',
            at: 1,
            title: 'Review',
            detail: 'Test',
        },
    ];
    expect(actor(s).pose).toMatchObject({ rank: 0, thread: { id: 'b' } });
    expect(floatCard(s.inbox)?.item).toBe(s.inbox[0]);
    const island = s.settings.islands[0].id;
    const room = roomScene(s, island, 100, newRoom(island, 0));
    expect(room.actor?.pose.thread?.id).toBe('b');
    const cleared: Snapshot = { ...s, inbox: [{ ...s.inbox[0], state: 'closed' }] };
    expect(actor(cleared).character.key).toBe('sonnet');
    expect(roomScene(cleared, island, 101, room.memory).actor?.pose).toMatchObject({
        rank: 3,
        at: 5,
        thread: { id: 'a' },
    });
});

test('the index can advance to a follow-up before its start; an old attempt cannot send a report flight', () => {
    const s = fixture();
    const a = assign(s);
    a.attempts[1].turns = ['one', 'two'];
    s.logs.a = [event('a', 'one', 5, 'turn.started'), picture('a', 'one', 6), completed('a', 'one', 7)];
    expect(deskTurn(s, s.state.threads[0]).preparing).toBe(true);
    expect(results(s)).toEqual([]);
    const after = structuredClone(s.state);
    const row = after.tasks[0].assignments[0];
    row.attempts.push({ ...row.attempts[1], id: 'third', status: 'completed' });
    expect(transitions(s.state, after)).toEqual([]);
});

test('hide, reopen and release isolate reads, replay queued rows once and detach listeners', async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    const off = vi.fn(),
        error = vi.fn();
    const reads: ((s: Snapshot) => void)[] = [];
    let emit!: (u: Update) => void, visible: Snapshot | undefined;
    const release = subscribeFloat(
        {
            watch(handler) {
                emit = handler;
                return off;
            },
            snapshot: () => new Promise<Snapshot>(resolve => reads.push(resolve)),
        },
        page,
        change => {
            visible = typeof change === 'function' ? change(visible) : change;
        },
        error,
    );
    const stale = fixture();
    stale.logs.a = failed('a');
    emit({ float: 'shown' });
    emit({ float: 'hidden' });
    emit({ float: 'shown' });
    emit({ float: 'shown' });
    const next = event('a', 'live', 4, 'turn.started');
    emit({ event: next });
    emit({ clock: 6, lastContact: { a: 6 } });
    expect(reads).toHaveLength(2);
    reads[1](floatSnapshot(apply(stale, { event: next })));
    await Promise.resolve();
    reads[0](stale);
    await Promise.resolve();
    expect(visible!.logs.a).toEqual([next]);
    expect(visible!.lastContact).toEqual({ a: 6 });
    emit({ event: completed('a', 'live', 7) });
    expect(actor(visible!).pose.anim).toBe('cheer');
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(visible).toBeUndefined();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    release();
    reads[2](stale);
    await Promise.resolve();
    page.dispatchEvent(new Event('visibilitychange'));
    expect(visible).toBeUndefined();
    expect(reads).toHaveLength(3);
    expect(off).toHaveBeenCalledTimes(1);
    expect(error.mock.calls).toEqual([[''], ['']]); // clear on each hide, no stale error
});
