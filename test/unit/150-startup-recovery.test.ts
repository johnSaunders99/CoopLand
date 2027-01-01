import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { WindowRecovery } from '../../src/main/window-recovery';
import { initialFrame } from '../../src/renderer/perf/history';
import { BootUpdates } from '../../src/renderer/snapshot';
import { TaskPage } from '../../src/renderer/task-page';
import { view } from '../../src/renderer/view';
import { tr } from '../../src/shared/i18n';
import { packSnapshot, unpackSnapshot } from '../../src/shared/log-memory';
import type { Event, Thread } from '../../src/shared/types';
import { flowP0 } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function shown() {
    const web = Object.assign(new EventEmitter(), {
        invalidate() {},
        isCrashed: vi.fn(() => false),
        send: vi.fn((_channel: string, _data: unknown) => {}),
    });
    let visible = false;
    const win = Object.assign(new EventEmitter(), {
        isVisible: () => visible,
        isDestroyed: () => false,
        isMinimized: () => false,
        webContents: web,
        show() {
            if (visible) return;
            visible = true;
            win.emit('show');
        },
        focus() {},
        loadURL: vi.fn(async (_url: string) => {}),
    });
    const dialogs: { options: MessageBoxOptions; answer: (response: number) => void }[] = [];
    const recovery = new WindowRecovery(
        win as unknown as BrowserWindow,
        'page',
        options =>
            new Promise(resolve => dialogs.push({ options, answer: response => resolve({ response }) })),
    );
    const ready = () => ['entry', 'snapshot', 'rendering', 'ready'].forEach(s => recovery.signal(s, 0));
    await recovery.start();
    win.emit('ready-to-show');
    ready();
    const sent = (channel: string) => web.send.mock.calls.filter(([k]) => k === channel).map(([, v]) => v);
    return { recovery, web, win, ready, sent, dialogs };
}

test('a restore reply queued before unresponsive cannot clear a newer hang or consume navigation', async () => {
    vi.useFakeTimers();
    const { recovery, web, win, sent, dialogs } = await shown();
    try {
        recovery.show({ type: 'inbox' });
        const [old] = sent('coop:window-probe');
        vi.advanceTimersByTime(5000);
        web.emit('unresponsive');
        recovery.signal('present', old);
        vi.advanceTimersByTime(9000);
        web.emit('unresponsive');
        vi.advanceTimersByTime(1000);
        expect(dialogs.map(d => d.options.message)).toEqual([tr('window.stalled')]);
        expect(sent('coop:update')).toEqual([]);
        const probes = sent('coop:window-probe');
        expect(probes).toHaveLength(2);
        recovery.signal('present', probes[1]);
        expect(dialogs[0].options.signal?.aborted).toBe(true);
        dialogs[0].answer(1);
        await Promise.resolve();
        expect(win.loadURL).toHaveBeenCalledOnce();
        expect(sent('coop:update')).toEqual([{ navigate: { type: 'inbox' } }]);
    } finally {
        recovery.close();
    }
});

test.each(['present', 'ready'])(
    'late %s cannot consume the destination after a crash before the exit event',
    async stage => {
        const { recovery, web, win, ready, sent, dialogs } = await shown();
        try {
            recovery.show({ type: 'inbox' });
            const [old] = sent('coop:window-probe');
            if (stage === 'ready') {
                web.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
                for (const phase of ['entry', 'snapshot', 'rendering']) recovery.signal(phase, 0);
            }
            web.isCrashed.mockReturnValue(true);
            recovery.signal(stage, stage === 'ready' ? 0 : old);
            expect(sent('coop:update')).toEqual([]);
            expect(recovery.canReceive).toBe(false);
            web.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 42 });
            expect(dialogs[1].options.detail).toContain(
                tr('window.exitDetails', { reason: 'crashed', exitCode: 42 }),
            );
            dialogs[0].answer(1);
            await Promise.resolve();
            expect(win.loadURL).toHaveBeenCalledOnce();
            dialogs[1].answer(1);
            await Promise.resolve();
            web.isCrashed.mockReturnValue(false);
            ready();
            recovery.signal('present', old);
            expect(win.loadURL.mock.calls).toEqual([['page'], ['page']]);
            expect(sent('coop:update')).toEqual([{ navigate: { type: 'inbox' } }]);
        } finally {
            recovery.close();
        }
    },
);

function projectFixture() {
    const db = new Store(tempDir(path.resolve('.cache/test/150-startup-')));
    const project = uuid();
    const island = db.settings.islands[0].id;
    db.state.projects.push({ id: project, name: 'Fixture', path: db.root });
    function thread(extra: Partial<Thread> = {}) {
        const id = uuid();
        db.state.threads.push({
            id,
            project,
            title: 'Test',
            island,
            options: { model: '', permission: 'ask', effort: 'low' },
            ...extra,
        });
        return id;
    }
    return { db, project, island, thread };
}

test('journal I/O failure is not a blank workspace; reopening distinguishes a genuinely new thread', async () => {
    const { db, thread } = projectFixture();
    const empty = thread();
    const saved = thread();
    db.save();
    db.add(saved, 'old', 'message.done', { role: 'user', text: 'retained' });
    db.flushLogs();
    const read = fs.readFileSync;
    const failure = Object.assign(Error('read failed'), { code: 'EACCES' });
    const stub = vi.spyOn(fs, 'readFileSync').mockImplementation((file, options) => {
        if (file === db.file('threads', saved)) throw failure;
        return read(file, options);
    });
    await expect(Store.open(db.root)).rejects.toBe(failure);
    stub.mockRestore();
    const restored = await Store.open(db.root);
    expect(restored.logs[empty]).toEqual([]);
    expect(restored.logs[saved][0].data.text).toBe('retained');
});

test('an interrupted assignment survives a broken compact snapshot, retry and another restart exactly once', async () => {
    const { db, thread, island, project } = projectFixture();
    const { task, pending } = flowP0({ island, project, task: uuid() });
    task.assignments = [pending];
    task.autoDispatch = true;
    task.reportToCoordinator = false;
    delete task.coordinator;
    delete task.draft;
    db.state.tasks.push(task);
    const id = thread({ task: task.id, assignment: pending.id });
    const attempt = pending.attempts[0];
    attempt.thread = id;
    attempt.status = 'running';
    delete attempt.endedAt;
    delete attempt.reviewVersion;
    const turn = attempt.turns[0];
    db.state.receipts = [
        {
            id: uuid(),
            kind: 'worker',
            thread: id,
            state: 'sending',
            fingerprint: 'test',
            chars: 1,
            createdAt: 1,
            updatedAt: 1,
        },
    ];
    db.save();
    db.add(id, turn, 'turn.started', {});
    db.add(id, turn, 'work.updated', {
        id: 'job',
        turnId: turn,
        type: 'command',
        background: true,
        status: 'running',
    });
    db.flushLogs();
    for (let launch = 0; launch < 2; launch++) {
        const svc = new Service(await Store.open(db.root), () => {});
        try {
            const broken = packSnapshot(svc.snapshot());
            broken.journals[id].pop();
            expect(() => unpackSnapshot(broken)).toThrow();
            const updates = new BootUpdates();
            const retry = structuredClone(svc.snapshot());
            // An overlapping batch cannot duplicate the interruption on retry.
            updates.push({ stream: retry.logs[id] });
            const s = initialFrame(updates.finish(retry)).snapshot;
            expect(s.state.tasks[0].assignments[0].attempts).toMatchObject([
                { id: attempt.id, status: 'stopped', turns: [turn] },
            ]);
            expect(s.logs[id].filter(e => e.kind === 'turn.ended')).toMatchObject([
                { turnId: turn, data: { status: 'interrupted' } },
            ]);
            expect(s.work?.[id]).toMatchObject([{ status: 'lost' }]);
            expect(s.state.receipts).toMatchObject([{ state: 'uncertain' }]);
            expect(s.inbox.filter(i => i.kind === 'delivery' && i.state === 'open')).toHaveLength(1);
            expect(svc.active.size).toBe(0);
            expect(svc.pool.size).toBe(0);
        } finally {
            svc.close();
        }
    }
});

// PERF3 journal shapes. Include the final boundary on disk, not a synthetic
// interrupted turn on every measured launch. Seed creation is outside timing.
function chat(long: boolean) {
    const rows: Event[] = [];
    function add(turnId: string, kind: Event['kind'], data: Event['data']) {
        const seq = rows.length + 1;
        rows.push({ threadId: '', turnId, seq, at: 1700000000000 + seq, kind, data });
    }
    const message = { id: 'm', role: 'assistant', text: 'x'.repeat(80) };
    for (let i = 0; i < (long ? 250 : 20); i++) {
        const turn = 'turn-' + i;
        add(turn, 'turn.started', { effort: 'low' });
        if (!long) add(turn, 'checkpoint', { phase: 'before' });
        add(turn, 'message.done', message);
        add(turn, 'usage', { scope: 'final', output: 20 });
        if (!long) add(turn, 'checkpoint', { phase: 'after' });
        add(turn, 'turn.ended', { status: 'completed' });
    }
    if (long) {
        add('live', 'turn.started', {});
        for (let n = 1; n <= 2000; n++) {
            add('live', 'message.delta', message);
            add('live', 'usage', { scope: 'live', estimated: true, output: n * 20, reported: { input: 50 } });
        }
        add('live', 'turn.ended', { status: 'completed' });
    }
    return rows;
}

function seed(count: number | 'board') {
    const { db, thread, project, island } = projectFixture();
    function write(id: string, rows: Event[]) {
        const lines = rows.map((e, i) => JSON.stringify({ ...e, threadId: id, seq: i + 1 }));
        fs.writeFileSync(db.file('threads', id), lines.join('\n') + '\n');
    }
    if (count === 'board') {
        const taskId = uuid();
        const coordinator = thread({ task: taskId, role: 'coordinator' });
        const { task, logs } = flowP0({ task: taskId, project, island, thread: coordinator });
        db.state.tasks.push(task);
        for (const a of task.assignments) {
            const attempt = a.attempts[0];
            const [message, end] = logs[attempt.thread];
            attempt.thread = thread({ task: taskId, assignment: a.id });
            const usage = Array.from({ length: 36 }, (_, i): Event => ({
                ...message,
                at: message.at + i,
                kind: 'usage',
                data: { scope: i === 35 ? 'final' : 'live', output: i + 1 },
            }));
            write(attempt.thread, [message, ...usage, end]);
        }
    } else if (count) {
        const short = chat(false),
            long = chat(true);
        for (let i = 0; i < count; i++) write(thread(), i >= count - 5 ? long : short);
    }
    db.save();
    return db.root;
}

function transfer(svc: Service) {
    const start = performance.now();
    const packed = packSnapshot(svc.snapshot());
    const encoded = performance.now();
    const wire = structuredClone(packed);
    const copied = performance.now();
    const snapshot = unpackSnapshot(wire);
    const decoded = performance.now();
    const frame = initialFrame(snapshot);
    const end = performance.now();
    return {
        frame,
        times: {
            pack: encoded - start,
            clone: copied - encoded,
            unpack: decoded - copied,
            index: end - decoded,
        },
    };
}

// Report observations, not wall-clock thresholds. 1.5.0's archived Store
// only has a synchronous constructor; the current desktop uses Store.open.
test.each([
    [0, 0],
    [100, 36410],
    [1000, 144410],
    [1, 5002],
    ['board', 4864],
] as const)('offline startup: %s', async (count, events) => {
    const root = seed(count);
    let beats = 0,
        gap = 0;
    const start = performance.now();
    let previous = start;
    const pulse = () => {
        const now = performance.now();
        gap = Math.max(gap, now - previous);
        previous = now;
        beats++;
        timer = setImmediate(pulse);
    };
    let timer = setImmediate(pulse);
    let db: Store;
    try {
        db = Store.open ? await Store.open(root) : new Store(root);
    } finally {
        clearImmediate(timer);
    }
    const opened = performance.now();
    gap = Math.max(gap, opened - previous);
    const svc = new Service(db, () => {});
    try {
        const built = performance.now();
        const { frame, times } = transfer(svc);
        const indexed = performance.now();
        const s = frame.snapshot;
        const board = s.state.tasks[0];
        const markup =
            board &&
            renderToStaticMarkup(
                createElement(TaskPage, {
                    initialEvidence: true,
                    s,
                    t: board,
                    now: 1700100000000,
                    act: async () => {},
                    open() {},
                    leave() {},
                    answer() {},
                }),
            );
        const cards = !board && count ? view(s.logs[s.state.threads[0].id]).cards : [];
        const projected = performance.now();
        expect(s.state.threads).toHaveLength(count === 'board' ? 129 : count);
        expect(s.state.threads.every(t => Array.isArray(s.logs[t.id]))).toBe(true);
        expect(Object.values(s.logs).reduce((n, rows) => n + rows.length, 0)).toBe(events);
        if (count === 'board') {
            expect(board.assignments).toHaveLength(128);
            expect(markup).toContain('N005');
            expect(markup).not.toContain('class="timeline"');
        } else if (count) {
            expect(cards.filter(c => c.kind === 'message')).toHaveLength(count === 1 ? 251 : 20);
        }
        const { recovery, web, win, sent, dialogs, ready } = await shown();
        try {
            const before = performance.now();
            recovery.show();
            recovery.signal('present', sent('coop:window-probe').at(-1));
            const restored = performance.now();
            web.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 42 });
            const prompted = performance.now();
            dialogs[0].answer(1);
            await Promise.resolve();
            const reload = transfer(svc);
            ready();
            const recovered = performance.now();
            expect(recovery.usable).toBe(true);
            expect(win.loadURL).toHaveBeenCalledTimes(2);
            expect(reload.frame.snapshot.state.tasks).toEqual(s.state.tasks);
            expect(Object.values(reload.frame.snapshot.logs).reduce((n, rows) => n + rows.length, 0)).toBe(
                events,
            );
            expect(svc.active.size).toBe(0);
            const metrics = {
                store: opened - start,
                beats,
                gap,
                service: built - opened,
                ...times,
                total: indexed - start,
                project: projected - indexed,
                restore: restored - before,
                prompt: prompted - restored,
                reload: recovered - prompted,
            };
            console.info(
                'startup',
                count,
                JSON.stringify(metrics, (_, x) => (typeof x === 'number' ? +x.toFixed(3) : x)),
            );
        } finally {
            recovery.close();
        }
    } finally {
        svc.close();
    }
});
