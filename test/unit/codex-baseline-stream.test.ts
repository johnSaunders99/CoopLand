import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Codex } from '../../src/main/providers/codex';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { StreamPump } from '../../src/main/stream-pump';
import { advance, initialFrame } from '../../src/renderer/perf/history';
import { ledger } from '../../src/shared/ledger';
import { zero, type Update } from '../../src/shared/types';

const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) if (!s.closing) s.close();
    vi.restoreAllMocks();
});

function start(dir = tempDir(path.resolve('.cache/test/codex-baseline-')), resume?: string) {
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.settings.budgetAction = 'warn';
    const frames: Update[] = [];
    const pump = new StreamPump(
        u => frames.push(structuredClone(u)),
        () => false,
    );
    const s = new Service(db, pump.push);
    services.push(s);
    const island = db.settings.islands[0].id;
    const project = s.project(dir);
    const front = db.state.threads[0]?.id ?? s.create(project, island);
    s.monitor.viewing({ type: 'thread', id: front });
    const thread = s.thread(resume ?? s.create(project, island));
    const codex = new Codex(s.hooks);
    // Exercise the actual inbound protocol and dispatcher without opening a wire.
    codex.send = async run => {
        codex.live.set(thread.id, run);
        codex.byRemote.set('remote', thread.id);
    };
    s.pool.set(island, codex);
    const turn = s.send(thread.id, 'fixture', { ...thread.options, budget: 1000 });
    pump.flush();
    frames.length = 0;
    const initial = initialFrame(structuredClone(s.snapshot()));
    const save = vi.spyOn(db, 'save');
    const report = (inputTokens: number, used = inputTokens) => {
        const total = {
            inputTokens,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
        };
        codex.message({
            method: 'thread/tokenUsage/updated',
            params: { threadId: 'remote', turnId: turn, tokenUsage: { total, last: { totalTokens: used } } },
        });
        pump.flush();
    };
    const read = () => frames.reduce(advance, initial);
    const end = () =>
        codex.message({
            method: 'turn/completed',
            params: { threadId: 'remote', turn: { id: turn, status: 'completed' } },
        });
    return { s, db, dir, thread, turn, frames, save, report, read, end };
}

test('Codex counters commit without invalidating the foreground chat; context and corrections still flow', () => {
    const { db, thread, frames, save, report, read, end } = start();
    report(0);
    expect(thread.baseline).toEqual(zero());
    report(90);
    report(90, 42);
    expect(save).toHaveBeenCalledTimes(2);
    expect(ledger(read().snapshot.logs[thread.id]).context.used).toBe(42);
    report(80);
    expect(save).toHaveBeenCalledTimes(3);
    expect(frames.some(u => 'index' in u)).toBe(false);
    expect(read().forecastRevision).toBe(0);
    const rows = read().snapshot.logs[thread.id];
    expect(rows).toEqual(db.logs[thread.id]);
    expect(rows.filter(e => e.kind === 'call')).toHaveLength(4);
    expect(ledger(rows).total.input).toBe(80);
    end();
    const final = read().snapshot;
    expect(final.state.threads.find(t => t.id === thread.id)?.baseline?.input).toBe(80);
    expect(ledger(final.logs[thread.id]).busy).toBe(false);
    expect(final.logs[thread.id]).toEqual(db.logs[thread.id]);
});

test('a failed counter commit retries on the same reading; restart bills only the next increment', () => {
    const { s, dir, thread, report } = start();
    report(20);
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
        throw Error('fixture write failure');
    });
    expect(() => report(30)).toThrow('fixture write failure');
    expect(thread.baseline?.input).toBe(20);
    report(30);
    s.close(); // No turn end or unrelated index save to rescue a lost baseline.
    const next = start(dir, thread.id);
    expect(next.thread.baseline?.input).toBe(30);
    next.report(37);
    next.end();
    const bill = ledger(next.read().snapshot.logs[thread.id]);
    expect(bill.turns.get(next.turn)?.input).toBe(7);
    expect(bill.total.input).toBe(37);
});

test('budget alerts, receipt expiry and providers without the optional counter hook still publish', () => {
    const { s, thread, frames, report, read } = start();
    report(1001);
    expect(read().snapshot.inbox.filter(i => i.kind === 'budget')).toHaveLength(1);
    s.deliveries.rows.push({
        id: uuid(),
        thread: thread.id,
        kind: 'report',
        state: 'accepted',
        fingerprint: 'fixture',
        chars: 1,
        createdAt: 1,
        updatedAt: 1,
    });
    frames.length = 0;
    report(1001);
    expect(s.deliveries.rows).toHaveLength(0);
    expect(frames.filter(u => 'index' in u)).toHaveLength(1);
    delete s.hooks.saveBaseline;
    frames.length = 0;
    report(1002);
    expect(thread.baseline?.input).toBe(1002);
    expect(frames.filter(u => 'index' in u)).toHaveLength(1);
});
