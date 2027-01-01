import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Store, uuid } from '../../src/main/store';
import { afterStartupPaint } from '../../src/renderer/startup';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

test('initial snapshot allows a paint, falls back when frames stop and cancels cleanly', () => {
    vi.useFakeTimers();
    let frame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        frames.set(++frame, cb);
        return frame;
    });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => frames.delete(n));
    const paint = () => {
        const callback = frames.get(frame)!;
        frames.delete(frame);
        callback(performance.now());
    };
    const read = vi.fn();
    afterStartupPaint(read);
    paint();
    expect(read).not.toHaveBeenCalled();
    paint();
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    afterStartupPaint(read);
    vi.runAllTimers();
    expect(read).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(0);
    const cancel = afterStartupPaint(read);
    paint();
    cancel?.();
    expect(frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);
});

function fixture() {
    const root = tempDir(path.resolve('.cache/test/boot-replay-'));
    const db = new Store(root);
    const ids = [uuid(), uuid(), uuid()];
    for (const id of ids)
        db.state.threads.push({
            id,
            title: 'Test',
            project: 'p',
            island: db.settings.islands[0].id,
            options: { model: '', permission: 'ask', effort: 'low' },
        });
    db.save();
    const [a, b] = ids;
    db.add(a, 't', 'turn.started', {});
    db.add(a, 't', 'work.updated', {
        id: 'w',
        turnId: 't',
        type: 'command',
        background: true,
        status: 'running',
    });
    db.add(a, 't', 'usage', { scope: 'final', output: 7 });
    fs.appendFileSync(db.file('threads', a), 'invalid');
    const events = Array.from({ length: 2048 }, (_, n) =>
        JSON.stringify({ threadId: b, seq: n + 1, at: n, kind: 'activity', data: {} }),
    );
    fs.writeFileSync(db.file('threads', b), events.join('\n') + '\n');
    for (const id of ids)
        fs.writeFileSync(
            db.file('raw', id),
            JSON.stringify({ t: 1 }) + '\n' + JSON.stringify({ t: Date.now() }) + '\n',
        );
    return { root, ids };
}

// Simulate an expensive slice without assertions on CPU speed or wall time.
function slowSlices() {
    let elapsed = 0;
    vi.stubGlobal('performance', { now: () => (elapsed += 15) });
}

test('desktop replay yields during a long journal and cleanup without exposing a partial store', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const { root, ids } = fixture();
    const copy = tempDir(path.resolve('.cache/test/boot-copy-'));
    fs.cpSync(root, copy, { recursive: true });
    const expected = new Store(copy);
    const reads = vi.spyOn(fs, 'readFileSync');
    const beats: string[][] = [];
    slowSlices();
    const pulse = () => {
        beats.push(reads.mock.calls.map(([file]) => String(file)));
        timer = setImmediate(pulse);
    };
    let timer = setImmediate(pulse);
    const actual = await Store.open(root).finally(() => clearImmediate(timer));
    const [a, b, c] = ids;
    expect(
        beats.filter(
            files => files.includes(actual.file('threads', b)) && !files.includes(actual.file('threads', c)),
        ).length,
    ).toBeGreaterThan(1);
    expect(
        beats.some(files => files.filter(f => path.dirname(f) === path.join(root, 'raw')).length === 1),
    ).toBe(true);
    expect(actual.state).toStrictEqual(expected.state);
    expect(actual.logs).toStrictEqual(expected.logs);
    expect(actual.work).toStrictEqual(expected.work);
    expect(actual.startup.journals).toBe(2);
    expect(actual.work[a][0].status).toBe('lost');
    expect(actual.logs[a].some(e => e.data.code === 'unreadable-log-lines')).toBe(true);
    expect(actual.logs[a].some(e => e.kind === 'turn.ended' && e.data.status === 'interrupted')).toBe(true);
    expect(actual.logs[b]).toHaveLength(2048);
    expect(actual.logs[c]).toEqual([]);
    for (const id of ids)
        expect(fs.readFileSync(actual.file('raw', id), 'utf8')).toBe(
            JSON.stringify({ t: Date.now() }) + '\n',
        );
    expect((await Store.open(root)).logs[a].length).toBe(actual.logs[a].length);
});

test('quitting at a recovery boundary stops startup before the next journal and allows a clean reopen', async () => {
    const { root, ids } = fixture();
    const stop = new AbortController();
    const reads = vi.spyOn(fs, 'readFileSync');
    slowSlices();
    setImmediate(() => stop.abort());
    await expect(Store.open(root, undefined, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(reads.mock.calls.some(([file]) => String(file).endsWith('.jsonl'))).toBe(false);
    expect((await Store.open(root)).logs[ids[1]]).toHaveLength(2048);
});
