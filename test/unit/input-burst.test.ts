import { expect, test, vi, afterEach } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import { initialFrame, advance } from '../../src/renderer/perf/history';
import { apply } from '../../src/renderer/snapshot';
import type { Event, Snapshot, Update } from '../../src/shared/types';
import path from 'node:path';
import fs from 'node:fs';

const event = (
    threadId: string,
    seq: number,
    kind: Event['kind'] = 'message.delta',
    data: Event['data'] = { id: 'm', text: String(seq) },
): Event => ({ threadId, seq, turnId: 'one', at: seq, kind, data });
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});
test('five background streams share one ordered IPC burst; visible work uses a shorter window', () => {
    vi.useFakeTimers();
    const frames: Update[] = [];
    const pump = new StreamPump(
        u => frames.push(u),
        id => id === 'visible',
    );
    const rows = Array.from({ length: 80 }, (_, i) => event(String(i % 5), 1 + Math.floor(i / 5)));
    for (const row of rows) pump.push({ event: row });
    vi.advanceTimersByTime(95);
    expect(frames).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(frames).toEqual([{ stream: rows }]);
    pump.push({ event: event('bg', 1) });
    pump.push({ event: event('visible', 1) });
    expect(frames).toHaveLength(2);
    vi.advanceTimersByTime(32);
    expect(frames.at(-1)).toEqual({ event: event('visible', 1) });
});
test('foreground overflow keeps the interleaved tail together without speeding up later background work', async () => {
    vi.useFakeTimers();
    const out: Update[] = [];
    const pump = new StreamPump(
        u => out.push(u),
        id => id === '0',
    );
    const input = Array.from({ length: 160 }, (_, i) => event(String(i % 5), 1 + Math.floor(i / 5)));
    for (const e of input) pump.push({ event: e });
    expect(out).toEqual([{ stream: input.slice(0, 128) }]);
    await Promise.resolve();
    vi.advanceTimersByTime(32);
    expect(out[1]).toEqual({ stream: input.slice(128) });
    const bg = event('1', 33);
    pump.push({ event: bg });
    vi.advanceTimersByTime(95);
    expect(out).toHaveLength(2);
    const stop = event('1', 34, 'turn.ended', { status: 'interrupted' });
    pump.push({ event: stop });
    expect(out.slice(2)).toEqual([{ event: bg }, { event: stop }]);
    expect(vi.getTimerCount()).toBe(0);
});
test.each([
    'approval.requested',
    'approval.resolved',
    'input.resolved',
    'permission.auto',
    'input.requested',
    'error',
    'turn.ended',
    'tool.done',
    'message.done',
    'usage',
] as const)('flush before %s without a timer or double delivery', kind => {
    vi.useFakeTimers();
    const out: Update[] = [];
    const pump = new StreamPump(u => out.push(u));
    const input = [event('a', 1), event('b', 1, 'reasoning.delta'), event('a', 2, kind)];
    input.forEach(e => pump.push({ event: e }));
    expect(out).toEqual([{ stream: input.slice(0, 2) }, { event: input[2] }]);
    vi.advanceTimersByTime(200);
    expect(out).toHaveLength(2);
});
test('index and shutdown keep older rows in order; queue length and output size are bounded', () => {
    const frames: Update[] = [];
    const pump = new StreamPump(u => frames.push(u));
    for (let i = 1; i <= 128; i++) pump.push({ event: event('a', i) });
    expect(frames).toHaveLength(1);
    pump.push({ event: event('a', 129, 'tool.output', { text: 'x'.repeat(65536) }) });
    expect(frames).toHaveLength(2);
    pump.push({ event: event('a', 130) });
    const index = { index: {} as Snapshot };
    pump.push(index);
    expect(frames.at(-1)).toBe(index);
    pump.push({ event: event('a', 131) });
    pump.flush();
    pump.flush();
    expect(frames).toHaveLength(5);
});
test('batch and single-event projections agree on history, cost revisions, work tails and snapshot overlap', () => {
    const start = event('a', 1, 'turn.started');
    const delta = event('a', 2);
    const s = {
        logs: { a: [start, delta], other: [event('other', 1)] },
        work: { b: [{ id: 'tool', turnId: 'one' }] },
    } as unknown as Snapshot;
    const rows = [
        delta,
        event('b', 1, 'tool.output', { id: 'tool', text: 'hello', workOutput: true }),
        event('a', 3, 'usage', { estimated: true, scope: 'live', reported: { input: 20 } }),
        event('b', 2, 'activity'),
        event('a', 4),
        event('b', 3, 'tool.output', { id: 'tool', text: '!', workOutput: true }),
    ];
    const frame = initialFrame(s),
        batch = advance(frame, { stream: rows });
    expect(batch).toEqual(rows.reduce((f, e) => advance(f, { event: e }), frame));
    expect(batch.snapshot.logs.other).toBe(s.logs.other);
    expect(batch.snapshot.work?.b[0].outputTail).toBe('hello!');
    expect(s.logs.a).toEqual([start, delta]);
    expect(s.work?.b[0].outputTail).toBeUndefined();
    expect(advance(batch, { stream: rows })).toBe(batch);
    expect(apply(s, { stream: rows }, true)).toEqual(
        rows.reduce((ss, e) => apply(ss, { event: e }, true), s),
    );
});

test('heartbeat and interruption bypass the stream timer without dropping earlier rows', () => {
    vi.useFakeTimers();
    const frames: Update[] = [];
    const pump = new StreamPump(
        u => frames.push(u),
        () => false,
    );
    const clock = { clock: 3000, lastContact: { a: 2999 } };
    const updates = [
        { event: event('a', 1) },
        clock,
        { event: event('a', 2, 'usage', { scope: 'live' }) },
        { event: event('a', 3, 'turn.ended', { status: 'interrupted' }) },
    ];
    updates.forEach(pump.push);
    expect(frames).toEqual(updates);
    expect(vi.getTimerCount()).toBe(0);
});
test('duplicate live corrections in one batch only update the completed turn forecast once', () => {
    const start = initialFrame({ logs: { a: [event('a', 1, 'turn.ended')] } } as unknown as Snapshot);
    const usage = event('a', 2, 'usage', { scope: 'live', reported: { input: 5 } });
    expect(advance(start, { stream: [usage, usage] })).toEqual(advance(start, { event: usage }));
});

function setup() {
    const root = tempDir(path.resolve('.cache/test/burst-'));
    const db = new Store(root);
    const thread = uuid(),
        turn = uuid();
    db.state.threads.push({
        id: thread,
        title: '',
        island: db.settings.islands[0].id,
        project: uuid(),
        options: { model: '', effort: '', permission: 'ask' },
    });
    return { db, thread, turn, raw: db.file('raw', thread), log: db.file('threads', thread) };
}
const read = (p: string) =>
    fs
        .readFileSync(p, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
test('every event is immediately readable; a burst opens one journal, with bounded redacted diagnostics', () => {
    const { db, thread, turn, raw, log } = setup();
    const open = vi.spyOn(fs, 'openSync');
    for (let j = 0; j < 80; j++) {
        db.raw(thread, 'in', { type: 'stream_event', access_token: 'never-log', j });
        db.add(thread, turn, 'message.delta', { id: 'msg', text: 'sample', j });
    }
    expect(open.mock.calls.filter(([file]) => file === log)).toHaveLength(1);
    expect(read(log).map(x => x.seq)).toEqual(Array.from({ length: 80 }, (_, j) => j + 1));
    db.raw(thread, 'in', { type: 'result', j: 80 });
    db.add(thread, turn, 'turn.ended', { status: 'completed' });
    expect(read(log)).toHaveLength(81);
    expect(read(raw).map(x => x.msg.j)).toEqual(Array.from({ length: 81 }, (_, j) => j));
    expect(fs.readFileSync(raw, 'utf8')).not.toContain('never-log');
});
test('idle flush, service shutdown and expiry cannot resurrect deleted diagnostics', async () => {
    const { db, thread, raw, turn } = setup();
    db.raw(thread, 'in', { method: 'item/agentMessage/delta', v: 1 });
    await new Promise<void>(res => setImmediate(res));
    expect(read(raw)[0].msg.v).toBe(1);
    db.raw(thread, 'in', { type: 'stream_event', v: 2 });
    db.flushLogs();
    db.flushLogs();
    expect(read(raw)).toHaveLength(2);
    db.add(thread, turn, 'reasoning.delta', { count: 1 });
    db.raw(thread, 'in', { type: 'stream_event', v: 3 });
    db.settings.rawDays = 0;
    db.expire();
    await new Promise<void>(res => setImmediate(res));
    expect(fs.existsSync(raw)).toBe(false);
});
test('adjacent bursts share bounded append handles, not deferred conversation or raw data', async () => {
    const { db, thread, turn, raw, log } = setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const open = vi.spyOn(fs, 'openSync'),
        close = vi.spyOn(fs, 'closeSync');
    for (let j = 0; j < 3; j++) {
        db.raw(thread, 'in', { type: 'stream_event', j });
        db.add(thread, turn, 'message.delta', { text: 'x', j });
        await new Promise<void>(resolve => setImmediate(resolve));
        vi.advanceTimersByTime(30);
    }
    expect(
        open.mock.calls.filter(([file, mode]) => mode === 'a' && (file === log || file === raw)),
    ).toHaveLength(2);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6);
    expect(close).toHaveBeenCalledTimes(2);
    expect(read(log).map(e => e.data.j)).toEqual([0, 1, 2]);
    expect(read(raw).map(e => e.msg.j)).toEqual([0, 1, 2]);
    db.add(thread, turn, 'activity', {});
    db.flushLogs();
    expect(read(log)).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
});
test('rotated paths between passes are reopened for both conversation and diagnostic rows', async () => {
    const { db, thread, turn, raw, log } = setup();
    db.raw(thread, 'in', { type: 'stream_event', j: 1 });
    db.add(thread, turn, 'message.delta', { text: 'first' });
    await new Promise<void>(resolve => setImmediate(resolve));
    for (const file of [raw, log]) {
        fs.renameSync(file, file + '.prior');
        fs.writeFileSync(file, '');
    }
    db.raw(thread, 'in', { type: 'stream_event', j: 2 });
    db.add(thread, turn, 'message.delta', { text: 'next' });
    db.flushLogs();
    expect(read(log + '.prior').map(e => e.seq)).toEqual([1]);
    expect(read(log).map(e => e.seq)).toEqual([2]);
    expect(read(raw + '.prior').map(e => e.msg.j)).toEqual([1]);
    expect(read(raw).map(e => e.msg.j)).toEqual([2]);
});
test('metadata failure falls back to reopening; a burst cannot pin more than 32 files', async () => {
    const { db, thread, turn, log } = setup();
    db.add(thread, turn, 'activity', {});
    await new Promise<void>(resolve => setImmediate(resolve));
    const stat = vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
        throw Error('no metadata');
    });
    db.add(thread, turn, 'activity', {});
    expect(stat).toHaveBeenCalled();
    stat.mockRestore();
    const close = vi.spyOn(fs, 'closeSync');
    for (let i = 0; i < 32; i++) db.add(uuid(), turn, 'activity', {});
    expect(close).toHaveBeenCalledTimes(32);
    db.flushLogs();
    expect(close).toHaveBeenCalledTimes(33);
    expect(read(log).map(e => e.seq)).toEqual([1, 2]);
});
test('journal failures propagate before publication; failed debug logging remains best effort', () => {
    const { db, thread, turn } = setup();
    const failure = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {
        throw Error('disk full');
    });
    db.raw(thread, 'in', { type: 'stream_event' });
    expect(() => db.add(thread, turn, 'message.delta', { text: 'fail' })).toThrow('disk full');
    expect(db.logs[thread]).toHaveLength(0);
    failure.mockRestore();
    expect(db.add(thread, turn, 'message.delta', { text: 'ok' }).seq).toBe(1);
    db.flushLogs();
});
test('Codex output and reasoning diagnostics are redacted and combined before an approval', () => {
    const { db, thread, raw } = setup();
    const write = vi.spyOn(fs, 'appendFileSync');
    const methods = [
        'item/agentMessage/delta',
        'item/commandExecution/outputDelta',
        'item/reasoning/textDelta',
        'item/reasoning/summaryTextDelta',
        'item/commandExecution/requestApproval',
    ];
    for (const method of methods) db.raw(thread, 'in', { method, params: { api_key: 'never-log' } });
    expect(write).toHaveBeenCalledTimes(2);
    expect(String(write.mock.calls[0][1]).trim().split('\n')).toHaveLength(4);
    expect(write.mock.calls[1][0]).toBe(raw);
    expect(read(raw).map(row => row.msg.method)).toEqual(methods);
    expect(fs.readFileSync(raw, 'utf8')).not.toContain('never-log');
    db.flushLogs();
});
