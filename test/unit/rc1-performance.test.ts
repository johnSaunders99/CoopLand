import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setImmediate as nextPass, setTimeout as pause } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { screen, type BrowserWindow } from 'electron';
import { FloatWindow } from '../../src/main/float';
import type { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import { projectScene } from '../../src/renderer/islands/model';
import { advance, initialFrame, threadCosts } from '../../src/renderer/perf/history';
import { apply } from '../../src/renderer/snapshot';
import { createViewSelector } from '../../src/renderer/view';
import { ledger } from '../../src/shared/ledger';
import { floatSnapshot } from '../../src/shared/log-memory';
import type { Event, Snapshot, Update } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

// No native window, pointer or IPC. Keep the production FloatWindow lifecycle and routing.
vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    const display = { workArea: { x: 0, y: 0, width: 1280, height: 800 } };
    return {
        screen: Object.assign(new EventEmitter(), {
            getPrimaryDisplay: () => display,
            getAllDisplays: () => [display],
            getCursorScreenPoint: vi.fn(() => ({ x: 1250, y: 755 })),
        }),
        BrowserWindow: class extends EventEmitter {
            visible = false;
            bounds = display.workArea;
            webContents = Object.assign(new EventEmitter(), {
                setWindowOpenHandler() {},
                getZoomFactor: () => 1,
                send: vi.fn(),
            });
            isVisible = () => this.visible;
            isDestroyed = () => false;
            isAlwaysOnTop = () => true;
            removeMenu() {}
            setAlwaysOnTop() {}
            setIgnoreMouseEvents() {}
            async loadURL() {}
            showInactive() {
                this.visible = true;
            }
            hide() {
                this.visible = false;
            }
            destroy() {
                this.emit('closed');
            }
            setBounds(b: typeof this.bounds) {
                this.bounds = b;
            }
            getContentBounds = () => this.bounds;
            getPosition = () => [this.bounds.x, this.bounds.y];
        },
    };
});

type Scenario = {
    jobs: number;
    pairs: number;
    long: boolean;
    foreground: boolean;
    float: 'never' | 'shown' | 'hidden';
};
const delta = { id: 'm', role: 'assistant', text: 'x'.repeat(80) };
// After an official sample, the normalizer repeats reported counts alongside each live estimate.
const usage = (output: number) => ({ scope: 'live', estimated: true, output, reported: { input: 50 } });
function seed(db: Store, { jobs, long }: Scenario): Snapshot {
    const logs: Snapshot['logs'] = {};
    for (let i = 0; i < jobs; i++) {
        const id = uuid();
        db.state.threads.push({
            id,
            title: '',
            project: 'fixture',
            island: db.settings.islands[i % db.settings.islands.length].id,
            options: { model: '', effort: 'low', permission: 'ask' },
        });
        const rows: Event[] = [];
        const add = (kind: Event['kind'], data: Event['data'], turnId = 'live') =>
            rows.push({ threadId: id, turnId, at: Date.now(), seq: rows.length + 1, kind, data });
        for (let j = 0; j < (long ? 250 : 1); j++) {
            add('turn.started', {}, String(j));
            add('message.done', delta, String(j));
            add('usage', { scope: 'final', output: 20 }, String(j));
            add('turn.ended', { status: 'completed' }, String(j));
        }
        add('turn.started', {});
        if (long)
            for (let j = 1; j <= 2000; j++) {
                add('message.delta', delta);
                add('usage', usage(j * 20));
            }
        logs[id] = rows;
        db.logs[id] = rows.slice();
    }
    return {
        logs,
        state: db.state,
        settings: db.settings,
        waits: {},
        inbox: [],
        models: {},
        minuteMs: 60000,
    };
}

// Replay after stopping the main-thread probe. One projection per delivery is a workload
// model, not a count of React commits, browser long tasks or physical input latency.
function project(
    s: Snapshot,
    batches: Update[],
    float: Update[],
    foreground: boolean,
    expected: Snapshot['logs'],
) {
    let frame = initialFrame(s),
        slim = floatSnapshot(s);
    const costs: number[] = [];
    const select = createViewSelector(),
        first = s.state.threads[0];
    let copies = 0,
        slots = 0,
        bills = 0,
        advanceMs = 0,
        ledgerMs = 0,
        viewMs = 0,
        billMs = 0;
    if (foreground) select(s.logs[first.id]);
    for (const u of batches) {
        const prev = frame,
            start = performance.now();
        frame = advance(prev, u);
        advanceMs += performance.now() - start;
        for (const { id } of s.state.threads) {
            const before = prev.snapshot.logs[id],
                after = frame.snapshot.logs[id];
            if (before === after) continue;
            copies++;
            slots += before.length;
            const t = performance.now();
            ledger(after);
            ledgerMs += performance.now() - t;
        }
        if (foreground) {
            const t = performance.now();
            select(frame.snapshot.logs[first.id]);
            viewMs += performance.now() - t;
            if (frame.historyKeys[first.id] !== prev.historyKeys[first.id]) {
                const b = performance.now();
                threadCosts(frame.snapshot, first);
                billMs += performance.now() - b;
                bills++;
            }
        }
        costs.push(performance.now() - start);
    }
    const t = performance.now();
    for (const u of float) {
        slim = apply(slim, u, true);
        for (const a of projectScene(slim, Date.now(), Date.now()).actors)
            if (a.pose.thread) ledger(slim.logs[a.pose.thread.id]);
    }
    const floatMs = performance.now() - t;
    expect(frame.snapshot.logs).toEqual(expected);
    if (float.length) expect(slim.logs).toEqual(floatSnapshot(frame.snapshot).logs);
    return {
        copies,
        slots,
        bills,
        advanceMs,
        ledgerMs,
        viewMs,
        billMs,
        floatMs,
        projection95: percentile(costs, 0.95),
        projectionMax: Math.max(...costs),
        over50: costs.filter(ms => ms >= 50).length,
    };
}

const percentile = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
async function run(root: string, scenario: Scenario, waves: number) {
    const db = new Store(fs.mkdtempSync(path.join(root, 'case-')));
    const s = seed(db, scenario),
        ids = Object.keys(s.logs);
    const main = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isVisible: () => scenario.foreground,
        isMinimized: () => false,
    });
    const f = new FloatWindow(
        main as unknown as BrowserWindow,
        { db, monitor: { box: { items: [] } } } as unknown as Service,
        'file:///index.html',
        '',
    );
    const batches: Update[] = [],
        sent: Event[] = [];
    const pump = new StreamPump(
        u => {
            batches.push(u);
            f.update(u);
        },
        id => scenario.foreground && id === ids[0],
    );
    const loop = monitorEventLoopDelay({ resolution: 2 });
    const { appendFileSync, openSync, closeSync, statSync, fstatSync } = fs;
    const original = { appendFileSync, openSync, closeSync, statSync, fstatSync };
    let writeMs = 0,
        opens = 0,
        openMs = 0,
        closeMs = 0,
        statMs = 0,
        depth = 0,
        writes = 0;
    const waits: number[] = [],
        sync: number[] = [];
    try {
        db.settings.float = { enabled: scenario.float !== 'never', when: 'always' };
        f.sync();
        await Promise.resolve();
        if (scenario.float === 'hidden') {
            expect(f.window?.isVisible()).toBe(true);
            db.settings.float.enabled = false;
            f.sync();
        }
        const send = f.window && vi.mocked(f.window.webContents.send);
        send?.mockClear();
        const mouse = vi.mocked(screen.getCursorScreenPoint).mockClear();
        // Node may open/close a path inside appendFileSync. Count that time only once.
        for (const [name, fn] of Object.entries(original)) {
            Object.assign(fs, {
                [name]: new Proxy(fn, {
                    apply(target, self, args) {
                        const start = performance.now();
                        depth++;
                        try {
                            return Reflect.apply(target, self, args);
                        } finally {
                            const ms = performance.now() - start;
                            if (!--depth) writeMs += ms;
                            if (name === 'openSync') {
                                opens++;
                                openMs += ms;
                            } else if (name === 'closeSync') closeMs += ms;
                            else if (name === 'appendFileSync') writes++;
                            else statMs += ms;
                        }
                    },
                }),
            });
        }
        loop.enable();
        for (let n = 0; n < waves; n++) {
            // Real loop, setImmediate and disk; timeout/interval deadlines use a fixed clock.
            if (stress) await pause(8);
            const start = performance.now(),
                prev = writeMs;
            const probe = nextPass().then(() => waits.push(performance.now() - start));
            for (let j = 0; j < scenario.pairs; j++) {
                const id = ids[j % ids.length],
                    index = n * scenario.pairs + j;
                db.raw(id, 'in', { type: 'stream_event', index, delta: delta.text });
                const output = ((scenario.long ? 2000 : 0) + Math.floor(index / ids.length) + 1) * 20;
                for (const e of [
                    db.add(id, 'live', 'message.delta', delta),
                    db.add(id, 'live', 'usage', usage(output)),
                ]) {
                    sent.push(e);
                    pump.push({ event: e });
                }
            }
            vi.advanceTimersByTime(16);
            await probe;
            await nextPass(); // include the journal's own end-of-pass diagnostic append
            sync.push(writeMs - prev);
        }
        loop.disable();
        db.flushLogs();
        Object.assign(fs, original);
        pump.flush();
        const routed =
            send?.mock.calls.filter(([key]) => key === 'coop:update').map(([, u]) => u as Update) ?? [];
        expect(routed).toEqual(scenario.float === 'shown' ? batches : []);
        expect(mouse.mock.calls.length > 0).toBe(scenario.float === 'shown');
        expect(batches.flatMap(u => ('stream' in u ? u.stream : 'event' in u ? [u.event] : []))).toEqual(
            sent,
        );
        for (const id of ids) {
            const read = (dir: string) =>
                fs
                    .readFileSync(db.file(dir, id), 'utf8')
                    .trim()
                    .split('\n')
                    .map(x => JSON.parse(x));
            expect(read('threads')).toEqual(sent.filter(e => e.threadId === id));
            expect(read('raw').map(x => x.msg.index)).toEqual(
                Array.from(
                    { length: (waves * scenario.pairs) / ids.length },
                    (_, i) => i * ids.length + ids.indexOf(id),
                ),
            );
        }
        return {
            ...scenario,
            waves,
            events: sent.length,
            ipc: batches.length,
            streams: batches.filter(u => 'stream' in u).length,
            floatIPC: routed.length,
            probes: mouse.mock.calls.length,
            loop95: loop.percentile(95) / 1e6,
            loopMax: loop.max / 1e6,
            wait95: percentile(waits, 0.95),
            waitMax: Math.max(...waits),
            writes,
            opens,
            openMs,
            closeMs,
            statMs,
            writeMs,
            sync95: percentile(sync, 0.95),
            ...project(s, batches, routed, scenario.foreground, db.logs),
        };
    } finally {
        Object.assign(fs, original);
        loop.disable();
        db.flushLogs();
        pump.flush();
        f.close();
    }
}

const stress = process.env.COOPLAND_PERF1 === '1';
test(
    'isolated ordered replay: Windows float lifecycle, stream IPC, disk and renderer work',
    async () => {
        const base = path.resolve('.cache/rc1-perf1');
        if (stress) fs.mkdirSync(base, { recursive: true });
        const root = stress
            ? fs.mkdtempSync(path.join(base, 'replay-'))
            : tempDir(path.resolve('.cache/test/perf1-'));
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        try {
            const results = [];
            if (stress)
                await run(root, { jobs: 5, pairs: 40, long: true, foreground: true, float: 'shown' }, 12);
            for (const jobs of [1, 2, 5])
                for (const pairs of new Set(stress ? [8 * jobs, 40] : [jobs * 2]))
                    for (const long of stress ? [false, true] : [false])
                        for (const foreground of [false, true])
                            for (const float of ['never', 'shown', 'hidden'] as const) {
                                const result = await run(
                                    root,
                                    { jobs, pairs, long, foreground, float },
                                    stress ? 24 : 6,
                                );
                                expect(result.ipc).toBeLessThan(result.events);
                                expect(result.copies).toBeLessThanOrEqual(result.ipc * jobs);
                                results.push(result);
                            }
            if (stress) {
                fs.writeFileSync(path.join(root, 'matrix.json'), JSON.stringify(results, null, 2));
                console.log(path.relative(process.cwd(), root));
            }
        } finally {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    },
    stress ? 180000 : 20000,
);
