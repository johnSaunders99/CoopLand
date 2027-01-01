import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { Changes, restoreBlock } from '../../src/renderer/checkpoints';
import { threadChanges } from '../../src/renderer/perf/changes';
import { advance, initialFrame, type Frame } from '../../src/renderer/perf/history';
import type { CheckpointAPI, Diff, Receipt } from '../../src/shared/checkpoints';
import { tr } from '../../src/shared/i18n';
import { ledger } from '../../src/shared/ledger';
import { workspaceKey, worktreeKey, type Task, type Worktree } from '../../src/shared/tasks';
import type { Event, Snapshot, Thread } from '../../src/shared/types';

function thread(id: string, project = 'p'): Thread {
    return { id, project, title: id, island: 'i', options: { model: '', effort: 'low', permission: 'ask' } };
}
function event(
    seq: number,
    kind: Event['kind'],
    data: Event['data'] = {},
    threadId = 'chat',
    turnId = 'one',
): Event {
    return { seq, at: seq, threadId, turnId: kind === 'restore' ? undefined : turnId, kind, data };
}
const point = (seq: number, turnId = 'one', threadId = 'chat') =>
    event(seq, 'checkpoint', { phase: 'after' }, threadId, turnId);
const receipt: Receipt = {
    turn: 'one',
    source: 'turn',
    safety: 'safe',
    target: 'target',
    done: [{ path: 'x.ts', action: 'write' }],
    failed: [],
    skipped: [],
};
const diff: Diff = { rows: [{ path: 'x.ts', status: 'modified', byTurn: true, restorable: true }] };
function fixture(logs: Snapshot['logs'] = { chat: [point(1)] }): Snapshot {
    return {
        state: { projects: [], threads: [thread('chat'), thread('peer'), thread('other', 'q')], tasks: [] },
        settings: defaults(),
        logs,
        inbox: [],
        models: {},
        waits: {},
        minuteMs: 60000,
        checkpointRevision: 0,
        checkpointQueue: [],
    };
}
function select(f: Frame, id = 'chat') {
    return threadChanges(
        f.snapshot,
        f.snapshot.state.threads.find(t => t.id === id)!,
        f.changes,
    );
}
function refresh(f: Frame, fields: Partial<Omit<Snapshot, 'logs'>>) {
    const { logs, ...index } = f.snapshot;
    return advance(f, { index: { ...index, ...fields } });
}
function markup(f: Frame) {
    return renderToStaticMarkup(createElement(Changes, { ...select(f)('one'), api: {} as CheckpointAPI }));
}

test('224 turns share unchanged projections across streaming, folding, late points and duplicate events', () => {
    const rows = Array.from({ length: 224 }, (_, i) => point(i + 1, String(i)));
    const start = initialFrame(fixture({ chat: rows, peer: [point(1, '0', 'peer')] }));
    let frame = start;
    const message = { role: 'assistant', id: 'm' };
    for (const e of [
        event(225, 'message.delta', { ...message, text: 'a' }),
        event(226, 'message.delta', { ...message, text: 'b' }),
        event(227, 'message.done', { ...message, text: 'ab' }),
        event(228, 'usage', { scope: 'live', estimated: true, output: 1 }),
        event(229, 'tool.output', { id: 'cmd', text: 'line' }),
    ]) {
        frame = advance(frame, { event: e });
        expect(frame.changes).toBe(start.changes);
    }
    expect(frame.snapshot.logs.chat[224].foldedCount).toBe(2);
    frame = advance(frame, { event: point(230, '12') });
    const before = select(start),
        after = select(frame);
    for (const e of rows) {
        const id = e.turnId!;
        if (id !== '12') expect(after(id).turn).toBe(before(id).turn);
    }
    expect(before('12').turn.last).toBe(13);
    expect(after('12').turn.last).toBe(230);
    expect(select(frame, 'peer')('0').turn).toBe(select(start, 'peer')('0').turn);
    expect(advance(frame, { event: point(230, '13') })).toBe(frame);
    expect(advance(frame, { event: event(218, 'turn.started') })).toBe(frame);
});

test('same workspace blocks until its last running thread ends, even with intervening index updates', () => {
    const s = fixture({
        chat: [point(1), event(2, 'restore', receipt)],
        other: [event(1, 'turn.started', {}, 'other')],
    });
    let frame = initialFrame(s);
    const original = select(frame)('one').turn;
    function check(busy: boolean) {
        const { state, logs } = frame.snapshot;
        const props = select(frame)('one');
        expect(props.turn).toBe(original);
        expect(props.busy).toBe(busy);
        expect(props.busy).toBe(
            state.threads.some(t => workspaceKey(state, t) === 'p' && ledger(logs[t.id]).busy),
        );
        expect(restoreBlock(props.busy, props.queued, diff)).toBe(
            busy ? tr('restore.aTurnIsStillRunningInThis') : '',
        );
        expect(markup(frame).includes(tr('restore.aTurnIsStillRunningInThis'))).toBe(busy);
    }
    check(false);
    frame = advance(frame, { event: event(1, 'turn.started', {}, 'peer') });
    check(true);
    frame = advance(frame, { event: event(3, 'turn.started', {}, 'chat', 'next') });
    frame = refresh(frame, { state: structuredClone(s.state) });
    frame = advance(frame, { event: event(2, 'turn.ended', {}, 'peer') });
    check(true);
    frame = advance(frame, { event: event(4, 'turn.ended', { status: 'interrupted' }, 'chat', 'next') });
    check(false);
});

test('delegated work follows the parent worktree, rekeys on removal, and never leaks across deleted threads', () => {
    const s = fixture({
        chat: [point(1)],
        peer: [point(1, 'one', 'peer')],
        child: [point(1, 'one', 'child'), event(2, 'turn.started', {}, 'child')],
    });
    const worktree: Worktree = {
        root: 'w',
        folder: 'w',
        top: 'p',
        branch: 'b',
        base: 'base',
        createdAt: 1,
        state: 'active',
    };
    const task: Task = {
        id: 'task',
        project: 'p',
        title: 'task',
        goal: '',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 1,
        phase: 'active',
        createdAt: 1,
        assignments: [
            {
                id: 'job',
                task: 'task',
                key: 'job',
                title: 'job',
                island: 'i',
                brief: '',
                writeScope: [],
                deliverables: [],
                dependsOn: [],
                effort: 'low',
                permission: 'ask',
                gate: 'review',
                attempts: [],
                worktree,
            },
        ],
    };
    s.state.tasks.push(task);
    s.state.threads[1] = { ...thread('peer'), task: 'task', assignment: 'job' };
    s.state.threads.push({ ...thread('child'), delegatedFrom: { thread: 'peer', turn: 'one', depth: 1 } });
    s.checkpointQueue = [worktreeKey('p', 'job')];
    let frame = initialFrame(s);
    expect(select(frame)('one')).toMatchObject({ busy: false, queued: false });
    expect(select(frame, 'peer')('one')).toMatchObject({ busy: true, queued: true });
    const state = structuredClone(s.state);
    state.tasks[0].assignments[0].worktree!.state = 'removed';
    frame = refresh(frame, { state });
    expect(select(frame)('one')).toMatchObject({ busy: true, queued: false });
    expect(select(frame, 'peer')('one')).toMatchObject({ busy: true, queued: false });
    frame = refresh(frame, { state: { ...state, threads: state.threads.filter(t => t.id !== 'child') } });
    frame = refresh(frame, { state });
    expect(select(frame)('one').busy).toBe(false);
    expect(select(frame, 'child')('one').turn.last).toBeUndefined();
});

test('queued operations, cleanup revisions and unavailable files keep their separate restore restrictions', () => {
    let frame = initialFrame(fixture({ chat: [point(1), event(2, 'restore', receipt)] }));
    const original = select(frame)('one');
    frame = refresh(frame, { checkpointQueue: ['p'] });
    const queued = select(frame)('one');
    expect(queued.turn).toBe(original.turn);
    expect(queued.queued).toBe(true);
    // No diff on the first render: show only the collecting summary, but lock both actions.
    const loading = markup(frame);
    expect(loading).toContain(tr('checkpoint.collectingFileChanges'));
    expect(loading).toContain(`<button disabled="">${tr('checkpoint.restoreThisTurn')}</button>`);
    expect(loading).toContain(`<button disabled="">${tr('checkpoint.undoThisRestore')}</button>`);
    expect(restoreBlock(false, queued.queued, diff)).toBe(tr('restore.aCheckpointOperationIsInProgressIn'));
    expect(restoreBlock(true, queued.queued, diff)).toBe(tr('restore.aTurnIsStillRunningInThis'));
    expect(select(frame)('waiting').queued).toBe(true);
    frame = refresh(frame, { checkpointQueue: ['q'], checkpointRevision: 1 });
    expect(select(frame)('one')).toMatchObject({ queued: false, revision: 1 });
    expect(select(frame)('waiting').revision).toBeUndefined();
    expect(restoreBlock(false, false, diff)).toBe('');
    expect(restoreBlock(false, false, { ...diff, reason: 'stale' })).toBe('stale');
    expect(restoreBlock(false, false, { rows: [{ ...diff.rows[0], restorable: false }] })).toBe(
        tr('restore.noFilesToRestore'),
    );
    expect(restoreBlock(false, false)).toBe(tr('restore.noFilesToRestore'));
});

test('checkpoint and restore projections agree with a full scan after each update, including undo without turnId', () => {
    let frame = initialFrame(fixture({}));
    const skipped = { phase: 'before', skipped: 'disabled' };
    for (const e of [
        event(1, 'checkpoint', skipped),
        event(2, 'checkpoint', { ...skipped, phase: 'after' }),
        event(3, 'checkpoint', { phase: 'before' }, 'chat', 'two'),
        event(4, 'checkpoint', skipped, 'chat', 'two'),
        event(5, 'restore', receipt),
        event(6, 'restore', { ...receipt, turn: 'two' }),
        event(7, 'restore', { ...receipt, source: 'undo', of: 5 }),
        point(8, 'two'),
    ]) {
        const old = select(frame)('one').turn;
        frame = advance(frame, { event: e });
        const log = frame.snapshot.logs.chat;
        for (const u of ['one', 'two', 'missing']) {
            const points = log.filter(x => x.kind === 'checkpoint' && x.turnId === u);
            const records = log.filter(x => x.kind === 'restore' && x.data.turn === u);
            const { turn } = select(frame)(u);
            expect(turn.records).toEqual(records);
            expect(turn.last).toBe(points.at(-1)?.seq);
            expect(turn.after).toBe(points.some(x => x.data.phase === 'after'));
            expect(turn.off).toBe(
                points.length > 0 && points.every(x => x.data.skipped === 'disabled') && !records.length,
            );
            for (const r of records)
                expect(turn.undone.has(r.seq)).toBe(records.some(x => x.data.of === r.seq));
        }
        if (e.seq === 2) expect(markup(frame)).toBe('');
        if (e.seq === 7) {
            expect(old.undone.has(5)).toBe(false);
            expect(markup(frame)).toContain(tr('restore.undone'));
        }
    }
});
