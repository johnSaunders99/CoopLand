import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { BrowserWindow } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';
import { FloatWindow, floatPrefsFile, readFloatPrefs, saveFloatPrefs } from '../../src/main/float';
import { Service } from '../../src/main/service';
import { defaults, Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import {
    advance,
    createChatForecast,
    createChatMeter,
    initialFrame,
    threadCosts,
    type Frame,
} from '../../src/renderer/perf/history';
import { apply, BootUpdates } from '../../src/renderer/snapshot';
import {
    floatSnapshot,
    packSnapshot,
    replayEstimates,
    unpackSnapshot,
    withMarkers,
} from '../../src/shared/log-memory';
import type { Event, Snapshot, Thread, Update } from '../../src/shared/types';
import { flowP0 } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

// Synthetic, single-process measurements: Store, the main window's frame and
// the float's copy share one V8 heap here. Desktop working sets, IPC transport
// and GPU memory are not measured. Token counts are never converted to bytes.
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    const display = { workArea: { x: 0, y: 0, width: 1000, height: 800 } };
    return {
        screen: Object.assign(new EventEmitter(), {
            getCursorScreenPoint: vi.fn(() => ({ x: -2000, y: -2000 })),
            getDisplayNearestPoint: () => ({ ...display, scaleFactor: 1 }),
            getPrimaryDisplay: () => display,
            getAllDisplays: () => [display],
        }),
        BrowserWindow: class extends EventEmitter {
            visible = false;
            webContents = Object.assign(new EventEmitter(), {
                setWindowOpenHandler: vi.fn(),
                send: vi.fn(),
                getZoomFactor: () => 1,
            });
            isVisible = () => this.visible;
            isDestroyed = () => false;
            showInactive = vi.fn(() => {
                this.visible = true;
            });
            hide = vi.fn(() => {
                this.visible = false;
            });
            removeMenu() {}
            setAlwaysOnTop() {}
            setVisibleOnAllWorkspaces() {}
            setIgnoreMouseEvents = vi.fn();
            getContentBounds = vi.fn(() => ({ x: this.pos[0], y: this.pos[1], width: 300, height: 212 }));
            isAlwaysOnTop = () => true;
            destroy() {
                this.emit('closed');
            }
            loadURL = async () => {};
            pos = [0, 0];
            getPosition = () => this.pos;
            getSize = () => [300, 212];
            setPosition(x: number, y: number) {
                this.pos = [x, y];
            }
            setBounds(b: { x: number; y: number }) {
                this.pos = [b.x, b.y];
            }
        },
    };
});

const live = new Set<Service>();
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const s of live) if (!s.closing) s.close();
    live.clear();
});

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;
async function settle() {
    for (let i = 0; i < 3; i++) {
        gc();
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    return process.memoryUsage().heapUsed;
}
const MiB = (n: number) => +(n / 1048576).toFixed(2);
const bytes = (v: unknown) => v8.serialize(v).length;
const report = (label: string, metrics: object) =>
    console.info(
        label,
        JSON.stringify(metrics, (_, x) => (typeof x === 'number' ? +x.toFixed(2) : x)),
    );

function service(db: Store, notify: (u: Update) => void = () => {}) {
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, notify);
    live.add(s);
    return s;
}
function fixture() {
    const db = new Store(tempDir(path.resolve('.cache/test/150-memory-')));
    const project = uuid(),
        island = db.settings.islands[0].id;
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
function increasing(rows: Iterable<Event>) {
    let last = 0;
    for (const e of rows) {
        if (!(e.seq > last)) return false;
        last = e.seq;
    }
    return true;
}
function toolChars(rows: Event[] = [], id = 'tool') {
    let n = 0;
    for (const e of rows)
        if (e.data.id === id)
            n +=
                (typeof e.data.text === 'string' ? e.data.text.length : 0) +
                (typeof e.data.output === 'string' ? e.data.output.length : 0);
    return n;
}

// Normalizer shapes: an estimate after each text delta, a streamed command and
// its aggregated output, then the reply, final usage and boundary.
const DELTAS = 32,
    CHUNKS = 8,
    EVENTS_PER_TURN = 7 + 2 * DELTAS + CHUNKS,
    RETAINED_PER_TURN = 9;
type Row = Pick<Event, 'turnId' | 'kind' | 'data'>;
function conversation(turns: number, last: string) {
    const rows: Row[] = [];
    for (let n = 0; n < turns; n++) {
        const turnId = n === turns - 1 ? last : 'turn-' + n;
        const add = (kind: Event['kind'], data: Event['data']) => rows.push({ turnId, kind, data });
        const piece = 'r'.repeat(40),
            chunk = 'o'.repeat(511) + '\n';
        add('turn.started', { effort: 'low' });
        add('message.done', { id: 'user-' + n, role: 'user', text: 'Check the fixture. '.repeat(10) });
        for (let k = 1; k <= DELTAS; k++) {
            add('message.delta', { id: 'reply-' + n, role: 'assistant', text: piece });
            add('usage', {
                estimated: true,
                scope: 'live',
                source: 'estimate',
                output: k * 10,
                reported: { input: 1200, output: 0 },
            });
        }
        add('tool.started', { id: 'tool-' + n, type: 'command', target: 'npm test' });
        for (let k = 0; k < CHUNKS; k++) add('tool.output', { id: 'tool-' + n, text: chunk });
        add('tool.done', {
            id: 'tool-' + n,
            type: 'command',
            target: 'npm test',
            output: chunk.repeat(CHUNKS),
            exitCode: 0,
            status: 'completed',
        });
        add('message.done', { id: 'reply-' + n, role: 'assistant', text: piece.repeat(DELTAS) });
        add('usage', { scope: 'final', input: 1200, output: DELTAS * 10 });
        add('turn.ended', { status: 'completed' });
    }
    return rows;
}
function journal(threadId: string, rows: Row[]) {
    return rows
        .map(({ turnId, kind, data }, i) =>
            JSON.stringify({ seq: i + 1, at: 1_700_000_000_000 + i * 7, threadId, turnId, kind, data }),
        )
        .join('\n')
        .concat('\n');
}

// A board of N assignments plus its coordinator; every conversation has the same turns.
function seedBoard(assignments: number, turns: number) {
    const { db, thread, project, island } = fixture();
    const taskId = uuid();
    const coordinator = thread({ task: taskId, role: 'coordinator' });
    const { task } = flowP0({ task: taskId, project, island, thread: coordinator });
    task.assignments = task.assignments.slice(0, assignments);
    db.state.tasks.push(task);
    const disk: Record<string, string> = {};
    disk[coordinator] = journal(coordinator, conversation(turns, 'plan'));
    for (const a of task.assignments) {
        const attempt = a.attempts[0];
        attempt.thread = thread({ task: taskId, assignment: a.id });
        disk[attempt.thread] = journal(attempt.thread, conversation(turns, attempt.turns[0]));
    }
    for (const [id, body] of Object.entries(disk)) fs.writeFileSync(db.file('threads', id), body);
    db.save();
    return { root: db.root, disk, threads: assignments + 1 };
}

async function openBoard(root: string) {
    let peak = 0;
    const sample = () => {
        peak = Math.max(peak, process.memoryUsage().heapUsed);
    };
    const base = await settle();
    let pulse = setImmediate(function beat() {
        sample();
        pulse = setImmediate(beat);
    });
    const started = performance.now();
    let db: Store;
    try {
        db = await Store.open(root);
    } finally {
        clearImmediate(pulse);
    }
    const openMs = performance.now() - started;
    sample();
    const notified: Update[] = [];
    const svc = service(db, u => notified.push(u));
    sample();
    // The index the service pushed most recently, as the windows would receive it.
    const index = () => {
        for (let n = notified.length - 1; n >= 0; n--) {
            const u = notified[n];
            if ('index' in u) return structuredClone(u);
        }
        throw Error('No index update');
    };
    return { db, svc, notified, index, base, sample, peak: () => peak, openMs };
}
function transfer(svc: Service) {
    const packed = packSnapshot(svc.snapshot());
    const wire = structuredClone(packed);
    return { frame: initialFrame(unpackSnapshot(wire)), wireBytes: bytes(packed) };
}
const rowsOf = (logs: Snapshot['logs']) => Object.values(logs).reduce((n, rows) => n + rows.length, 0);
const foldedOf = (logs: Snapshot['logs']) =>
    Object.values(logs).reduce((n, rows) => n + rows.reduce((k, e) => k + (e.foldedCount ?? 0), 0), 0);

// Fixed conversation length with more assignments; then fixed assignments with longer conversations.
test.each([
    ['assignments', 8, 4],
    ['assignments', 32, 4],
    ['assignments', 128, 4],
    ['conversation', 32, 1],
    ['conversation', 32, 4],
    ['conversation', 32, 16],
] as const)('retention sweep (%s): %i assignments x %i turns', async (sweep, assignments, turns) => {
    const { root, disk, threads } = seedBoard(assignments, turns);
    const run = await openBoard(root);
    const { db, svc } = run;
    const storeHeap = (await settle()) - run.base;
    const diskEvents = Object.values(disk).reduce((n, body) => n + body.split('\n').length - 1, 0);
    expect(diskEvents).toBe(threads * turns * EVENTS_PER_TURN);
    // Linear in both directions: each closed turn keeps the same rows, whatever the board size.
    expect(rowsOf(db.logs)).toBe(threads * turns * RETAINED_PER_TURN);
    for (const [id, rows] of Object.entries(db.logs)) {
        // Every row on disk is either held or counted by the row that folded it.
        expect(rows.length + rows.reduce((k, e) => k + (e.foldedCount ?? 0), 0)).toBe(
            disk[id].split('\n').length - 1,
        );
        expect(increasing(rows)).toBe(true);
        expect(increasing(replayEstimates(rows))).toBe(true);
        expect(rows.filter(e => e.kind === 'tool.done' || e.kind === 'tool.output')).toHaveLength(turns);
        expect(toolChars(rows, 'tool-0')).toBe(512 * CHUNKS);
    }
    const before = performance.now();
    const { frame, wireBytes } = transfer(svc);
    const transferMs = performance.now() - before;
    run.sample();
    const rendererHeap = (await settle()) - run.base - storeHeap;
    expect(rowsOf(frame.snapshot.logs)).toBe(rowsOf(db.logs));
    expect(frame.snapshot.logs).toEqual(db.logs);
    // A boot burst overlapping the snapshot changes nothing.
    const updates = new BootUpdates();
    for (const rows of Object.values(db.logs)) updates.push({ stream: structuredClone(rows) });
    const replayed = updates.finish(frame.snapshot);
    expect(replayed).toBe(frame.snapshot);
    const float = structuredClone(floatSnapshot(svc.snapshot()));
    run.sample();
    const floatHeap = (await settle()) - run.base - storeHeap - rendererHeap;
    // The float keeps the latest turn only: independent of conversation length.
    expect(rowsOf(float.logs)).toBe(threads * RETAINED_PER_TURN);
    svc.pushIndex();
    const index = run.index();
    // History stays traceable: the journals are the original records, byte for byte.
    for (const [id, body] of Object.entries(disk))
        expect(fs.readFileSync(db.file('threads', id), 'utf8')).toBe(body);
    report('150-memory sweep', {
        sweep,
        assignments,
        turns,
        threads,
        diskEvents,
        diskMiB: MiB(Object.values(disk).reduce((n, body) => n + Buffer.byteLength(body), 0)),
        storeRows: rowsOf(db.logs),
        folded: foldedOf(db.logs),
        storeLogsMiB: MiB(bytes(db.logs)),
        mainWireMiB: MiB(wireBytes),
        floatWireMiB: MiB(bytes(float)),
        floatRows: rowsOf(float.logs),
        indexKiB: +(bytes(index) / 1024).toFixed(1),
        heapStoreMiB: MiB(storeHeap),
        heapRendererMiB: MiB(rendererHeap),
        heapFloatMiB: MiB(floatHeap),
        heapPeakMiB: MiB(run.peak() - run.base),
        openMs: run.openMs,
        transferMs,
    });
});

test('long tool output: the main process, window and float each keep one copy; the journal keeps every chunk', async () => {
    const { db, thread } = fixture();
    const id = thread(),
        stuck = thread();
    db.save();
    const chunk = 'x'.repeat(4095) + '\n',
        count = 512,
        output = chunk.repeat(count);
    const notified: Update[] = [];
    const svc = service(db);
    const pump = new StreamPump(u => notified.push(u));
    const record = (t: string, kind: Event['kind'], data: Event['data'], turn = 'u') =>
        pump.push({ event: db.add(t, turn, kind, data) });
    record(id, 'turn.started', {});
    record(id, 'message.done', { id: 'prompt', role: 'user', text: 'Build it.' });
    record(id, 'tool.started', { id: 'tool', type: 'command', target: 'build' });
    pump.flush();
    let frame: Frame = transfer(svc).frame;
    let float: Snapshot = structuredClone(floatSnapshot(svc.snapshot()));
    notified.length = 0;
    const base = await settle();
    const peak = { store: 0, window: 0, float: 0, heap: 0 };
    const deliver = () => {
        for (const u of notified.splice(0)) {
            frame = advance(frame, structuredClone(u));
            float = apply(float, structuredClone(u), true);
        }
        peak.store = Math.max(peak.store, toolChars(db.logs[id]));
        peak.window = Math.max(peak.window, toolChars(frame.snapshot.logs[id]));
        peak.float = Math.max(peak.float, toolChars(float.logs[id]));
        peak.heap = Math.max(peak.heap, process.memoryUsage().heapUsed - base);
    };
    for (let n = 0; n < count; n++) {
        record(id, 'tool.output', { id: 'tool', text: chunk });
        deliver();
    }
    pump.flush();
    deliver();
    record(id, 'tool.done', {
        id: 'tool',
        type: 'command',
        target: 'build',
        output,
        exitCode: 0,
        status: 'completed',
    });
    deliver();
    const done = db.logs[id].at(-1)!;
    expect(done).toMatchObject({ kind: 'tool.done', foldedCount: count });
    // Each chunk keeps its order marker until the turn closes.
    expect(withMarkers(db.logs[id], true).filter(e => e.kind === 'tool.output')).toHaveLength(count);
    record(id, 'message.done', { id: 'reply', role: 'assistant', text: 'Done.' });
    record(id, 'turn.ended', { status: 'completed' });
    deliver();
    const retained = (await settle()) - base;
    for (const rows of [db.logs[id], frame.snapshot.logs[id], float.logs[id]]) {
        expect(toolChars(rows)).toBe(output.length);
        expect(increasing(rows)).toBe(true);
        expect(rows.find(e => e.kind === 'tool.done')).toMatchObject({ foldedCount: count });
    }
    expect(frame.snapshot.logs[id]).toEqual(db.logs[id]);
    expect(peak).toMatchObject({ store: output.length, window: output.length, float: output.length });
    // The original record keeps every chunk and the aggregated output.
    const lines = fs
        .readFileSync(db.file('threads', id), 'utf8')
        .trimEnd()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(lines.filter(e => e.kind === 'tool.output')).toHaveLength(count);
    expect(toolChars(lines)).toBe(2 * output.length);

    // An interrupted command keeps its chunks once and is closed exactly once.
    for (let n = 0; n < 64; n++)
        db.add(stuck, 'w', n ? 'tool.output' : 'turn.started', n ? { id: 'tool', text: chunk } : {});
    db.flushLogs();
    svc.close();
    const counts: number[] = [];
    for (let launch = 0; launch < 2; launch++) {
        const again = await Store.open(db.root);
        expect(again.logs[id]).toEqual(db.logs[id]);
        expect(toolChars(again.logs[stuck])).toBe(63 * chunk.length);
        expect(again.logs[stuck].filter(e => e.kind === 'turn.ended')).toMatchObject([
            { turnId: 'w', data: { status: 'interrupted' } },
        ]);
        expect(again.logs[stuck].filter(e => e.kind === 'turn.started')).toHaveLength(1);
        expect(increasing(again.logs[stuck])).toBe(true);
        counts.push(again.logs[stuck].length);
        again.flushLogs();
    }
    expect(counts[1]).toBe(counts[0]);
    report('150-memory long-output', {
        outputMiB: MiB(output.length),
        chunks: count,
        peakCopies: {
            store: peak.store / output.length,
            window: peak.window / output.length,
            float: peak.float / output.length,
        },
        journalMiB: MiB(fs.statSync(db.file('threads', id)).size),
        heapPeakMiB: MiB(peak.heap),
        heapRetainedMiB: MiB(retained),
    });
});

test('switching chats across a large board pins neither a removed log nor a growing cache', async () => {
    const { root } = seedBoard(128, 2);
    const run = await openBoard(root);
    let frame: Frame | undefined = transfer(run.svc).frame;
    const meter = createChatMeter(),
        predict = createChatForecast();
    const visit = (t: Thread) => {
        const rows = frame!.snapshot.logs[t.id];
        const m = meter(rows, '');
        expect(meter(rows, '')).toBe(m);
        threadCosts(frame!.snapshot, t);
        predict(frame!, t.island, 'low', t.role === 'coordinator' ? 'coordinator' : 'assignment');
    };
    const threads = frame.snapshot.state.threads;
    let snapshot: Snapshot | undefined = frame.snapshot;
    for (const t of threads) visit(t);
    const before = await settle();
    for (let round = 0; round < 20; round++) for (const t of threads) visit(t);
    const growth = (await settle()) - before;
    expect(frame.snapshot).toBe(snapshot);
    snapshot = undefined;
    // Remove the chat that was viewed last, switch away, and let it go.
    const victim = threads.at(-1)!;
    const ref = new WeakRef(frame.snapshot.logs[victim.id]);
    visit(victim);
    run.db.state.threads = run.db.state.threads.filter(t => t.id !== victim.id);
    run.svc.pushIndex();
    frame = advance(frame, run.index());
    visit(frame.snapshot.state.threads[0]);
    await settle();
    expect(ref.deref()).toBeUndefined();
    expect(Object.hasOwn(frame.snapshot.logs, victim.id)).toBe(false);
    report('150-memory switching', {
        threads: threads.length,
        visits: 21 * threads.length,
        heapGrowthMiB: MiB(growth),
    });
});

test('idle index and clock updates neither copy logs nor grow retained state', async () => {
    const { root } = seedBoard(128, 2);
    const run = await openBoard(root);
    let frame = transfer(run.svc).frame;
    const { logs } = frame.snapshot,
        changes = frame.changes;
    run.svc.pushIndex();
    const index = run.index();
    frame = advance(frame, structuredClone(index));
    const before = await settle();
    for (let n = 0; n < 600; n++) {
        frame = advance(frame, structuredClone(index));
        frame = advance(frame, { clock: n });
    }
    const growth = (await settle()) - before;
    expect(frame.snapshot.logs).toBe(logs);
    expect(frame.changes).toBe(changes);
    expect(frame.historyKeys).toEqual({});
    report('150-memory idle', {
        updates: 1200,
        indexKiB: +(bytes(index) / 1024).toFixed(1),
        heapGrowthMiB: MiB(growth),
    });
});

test.runIf(process.platform === 'win32')('idle float: probing stops when the float is hidden', async () => {
    const { screen } = await import('electron');
    vi.useFakeTimers();
    let visible = false;
    const main = Object.assign(new EventEmitter(), {
        isVisible: () => visible,
        isMinimized: () => false,
        isDestroyed: () => false,
    });
    const settings = defaults();
    settings.float.enabled = true;
    const f = new FloatWindow(
        main as unknown as BrowserWindow,
        { db: { settings }, monitor: { box: { items: [] } }, pushIndex: vi.fn() } as unknown as Service,
        'file:///index.html',
        '',
    );
    try {
        f.sync();
        await Promise.resolve();
        const w = f.window!,
            mouse = vi.mocked(screen.getCursorScreenPoint),
            send = vi.mocked(w.webContents.send);
        const minute = () => {
            mouse.mockClear();
            send.mockClear();
            vi.advanceTimersByTime(60_000);
            return { polls: mouse.mock.calls.length, sends: send.mock.calls.length };
        };
        mouse.mockReturnValue({ x: -2000, y: -2000 });
        const outside = minute();
        // Resting over a transparent spot: the renderer never reports a hit here.
        const b = w.getContentBounds();
        mouse.mockReturnValue({ x: b.x + 5, y: b.y + 5 });
        const resting = minute();
        visible = true;
        main.emit('show');
        const hidden = minute();
        expect(outside.sends).toBe(0);
        expect(hidden).toEqual({ polls: 0, sends: 0 });
        report('150-memory float-idle', { perMinute: { outside, resting, hidden } });
    } finally {
        f.close();
    }
});

// A large board with several assignments running when the app stopped. Reopening
// twice and a refused state commit must not dispatch, duplicate or lose anything.
test('large board: refused save rolls back, and two reopens close running work once without dispatching', async () => {
    const { db, thread, project, island } = fixture();
    const { task, latest } = flowP0({ island, project, task: uuid() });
    task.autoDispatch = true;
    task.reportToCoordinator = false;
    delete task.coordinator;
    delete task.draft;
    db.state.tasks.push(task);
    const running = latest.slice(1);
    for (const a of task.assignments) {
        const attempt = a.attempts[0];
        attempt.thread = thread({ task: task.id, assignment: a.id });
        const busy = running.includes(a);
        fs.writeFileSync(
            db.file('threads', attempt.thread),
            journal(
                attempt.thread,
                conversation(busy ? 1 : 2, attempt.turns[0]).slice(0, busy ? 40 : undefined),
            ),
        );
        if (!busy) continue;
        attempt.status = 'running';
        delete attempt.endedAt;
        delete attempt.reviewVersion;
    }
    db.state.receipts = running.map(a => ({
        id: uuid(),
        kind: 'worker' as const,
        thread: a.attempts[0].thread,
        state: 'sending' as const,
        fingerprint: 'test',
        chars: 1,
        createdAt: 1,
        updatedAt: 1,
    }));
    db.save();
    const threadIds = task.assignments.map(a => a.attempts[0].thread);
    const starts = (s: Store) => threadIds.map(t => s.logs[t].filter(e => e.kind === 'turn.started').length);
    const file = path.join(db.root, 'state.json');
    // Recovery itself can hit the lock. Never start from the uncommitted settlement.
    const sending = fs.readFileSync(file, 'utf8');
    const replace = fs.renameSync;
    const blocked = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === file) throw Object.assign(Error('recovery denied'), { code: 'EIO' });
        replace(from, to);
    });
    for (let retry = 0; retry < 3; retry++) {
        await expect(Store.open(db.root)).rejects.toThrow('recovery denied');
        expect(fs.readFileSync(file, 'utf8')).toBe(sending);
    }
    blocked.mockRestore();
    let first: number[] | undefined;
    for (let launch = 0; launch < 3; launch++) {
        const svc = service(await Store.open(db.root));
        const s = svc.db;
        const t = s.state.tasks[0];
        expect(t.assignments.map(a => a.attempts.length)).toEqual(task.assignments.map(() => 1));
        for (const a of t.assignments.filter(a => running.some(r => r.id === a.id))) {
            expect(a.attempts[0].status).toBe('stopped');
            expect(s.logs[a.attempts[0].thread].filter(e => e.kind === 'turn.ended')).toMatchObject([
                { data: { status: 'interrupted' } },
            ]);
        }
        expect(s.state.receipts).toHaveLength(running.length);
        expect(s.state.receipts!.every(r => r.state === 'uncertain')).toBe(true);
        expect(svc.active.size).toBe(0);
        expect(svc.pool.size).toBe(0);
        first ??= starts(s);
        expect(starts(s)).toEqual(first);
        for (const rows of Object.values(s.logs)) expect(increasing(rows)).toBe(true);
        if (launch === 0) {
            // Persistently refused commit: the live objects return to the committed state.
            const committed = fs.readFileSync(file, 'utf8');
            const rename = fs.renameSync;
            const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
                if (to === file) throw Object.assign(Error('injected EPERM'), { code: 'EPERM' });
                rename(from, to);
            });
            t.title = 'Renamed';
            t.assignments[0].title = 'Renamed result';
            expect(() => s.save()).toThrow('injected EPERM');
            spy.mockRestore();
            expect(t.title).toBe(task.title);
            expect(t.assignments[0].title).toBe(task.assignments[0].title);
            expect(fs.readFileSync(file, 'utf8')).toBe(committed);
            const leftovers = fs
                .readdirSync(s.root)
                .filter(n => n.startsWith('state.json.') && n.endsWith('.tmp'));
            expect(leftovers).toHaveLength(1);
            report('150-memory refused-save', {
                stateKiB: +(committed.length / 1024).toFixed(1),
                leftoverTemps: leftovers.length,
                leftoverKiB: +(
                    leftovers.reduce((n, f) => n + fs.statSync(path.join(s.root, f)).size, 0) / 1024
                ).toFixed(1),
            });
            t.title = 'Renamed';
            s.save();
        } else expect(t.title).toBe('Renamed');
        svc.close();
    }
});

test.each(['message.delta', 'message.done'] as const)(
    'a torn %s append cannot swallow the next committed event on reopen',
    async kind => {
        const { db, thread } = fixture();
        const id = thread();
        db.save();
        db.add(id, 'u', 'turn.started', {});
        db.add(id, 'u', 'message.done', { id: 'prompt', role: 'user', text: 'Go.' });
        const append = fs.appendFileSync;
        vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((target, data, options) => {
            append(target, String(data).slice(0, 25), options as fs.WriteFileOptions);
            throw Object.assign(Error('injected ENOSPC'), { code: 'ENOSPC' });
        });
        const part = (text: string) => ({ id: 'reply', role: 'assistant', text });
        expect(() => db.add(id, 'u', kind, part('lost'))).toThrow('injected ENOSPC');
        vi.restoreAllMocks();
        // The next committed row is the reply itself, written after the failure was reported.
        db.add(id, 'u', 'message.done', part('kept reply'));
        db.add(id, 'u', 'message.delta', { id: 'next', role: 'assistant', text: 'more ' });
        db.add(id, 'u', 'message.done', { id: 'next', role: 'assistant', text: 'more text' });
        db.add(id, 'u', 'turn.ended', { status: 'completed' });
        db.flushLogs();
        expect(db.logs[id].filter(e => e.kind === 'message.done').map(e => e.data.text)).toEqual([
            'Go.',
            'kept reply',
            'more text',
        ]);
        for (let launch = 0; launch < 2; launch++) {
            const again = await Store.open(db.root);
            const rows = again.logs[id];
            // Same events, same order; the damaged fragment is reported once.
            expect(rows.filter(e => e.kind !== 'error')).toEqual(db.logs[id]);
            expect(rows.filter(e => e.kind === 'error')).toMatchObject([
                { data: { code: 'unreadable-log-lines' } },
            ]);
            expect(rows.some(e => e.kind === 'turn.ended' && e.data.status === 'interrupted')).toBe(false);
            expect(increasing(rows)).toBe(true);
            again.flushLogs();
        }
    },
);

test.each(['raw', 'float'])('a %s temp name collision cannot delete an existing file', target => {
    const { db, thread } = fixture();
    const id = thread();
    db.save();
    const file = target === 'raw' ? db.file('raw', id) : floatPrefsFile(db.root);
    const original = [1, Date.now()].map(t => JSON.stringify({ t })).join('\n') + '\n';
    fs.writeFileSync(file, original);
    const open = fs.openSync;
    let sibling = '';
    vi.spyOn(fs, 'openSync').mockImplementation((name, flags, mode) => {
        if (flags === 'wx' && String(name).startsWith(file + '.')) {
            sibling = String(name);
            const fd = open(name, 'wx');
            fs.writeFileSync(fd, 'existing');
            fs.closeSync(fd);
        }
        return open(name, flags, mode);
    });
    if (target === 'raw') db.expire();
    else expect(saveFloatPrefs(db.root, { compact: true })).toBe(false);
    expect(sibling).not.toBe('');
    expect(fs.readFileSync(sibling, 'utf8')).toBe('existing');
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
});

test('raw retention leaves no uncommitted copy when the rewrite is refused', () => {
    const { db, thread } = fixture();
    const id = thread();
    db.save();
    const file = db.file('raw', id);
    const old = JSON.stringify({ t: Date.now() - 30 * 86400000, dir: 'in', msg: 'old' }),
        kept = JSON.stringify({ t: Date.now(), dir: 'in', msg: 'new' });
    fs.writeFileSync(file, old + '\n' + kept + '\n');
    const original = fs.readFileSync(file, 'utf8');
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === file) throw Object.assign(Error('injected EPERM'), { code: 'EPERM' });
        rename(from, to);
    });
    db.expire();
    db.expire();
    spy.mockRestore();
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    db.expire();
    expect(fs.readFileSync(file, 'utf8')).toBe(kept + '\n');
});

test('float preference: a refused commit leaves no temp file and is written again on close', () => {
    const dir = tempDir(path.resolve('.cache/test/150-float-'));
    const file = floatPrefsFile(dir);
    const rename = fs.renameSync;
    let refuse = true;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (refuse && to === file) throw Object.assign(Error('injected EPERM'), { code: 'EPERM' });
        rename(from, to);
    });
    expect(saveFloatPrefs(dir, { compact: true })).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(readFloatPrefs(dir)).toEqual({ compact: false });
    const main = Object.assign(new EventEmitter(), {
        isVisible: () => true,
        isMinimized: () => false,
        isDestroyed: () => false,
    });
    const f = new FloatWindow(
        main as unknown as BrowserWindow,
        {
            db: { root: dir, settings: defaults() },
            monitor: { box: { items: [] } },
            pushIndex: vi.fn(),
        } as unknown as Service,
        'file:///index.html',
        '',
    );
    f.setCompact(true);
    expect(f.compact).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
    refuse = false;
    f.close();
    expect(readFloatPrefs(dir)).toEqual({ compact: true });
    expect(fs.readdirSync(dir)).toEqual([path.basename(file)]);
});
