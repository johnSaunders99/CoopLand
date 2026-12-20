import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Claude } from '../../src/main/providers/claude';
import type { ProviderAdapter, Run } from '../../src/main/providers/types';
import { aggregate, book, history, prediction } from '../../src/shared/history';
import { stats } from '../../src/shared/stats';
import { normalizeQuota, resetAt } from '../../src/shared/quota';
import type { Island } from '../../src/shared/types';
let root: string, s: Service, project: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/polish-'));
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_DATA', root);
    s = new Service(new Store(root), () => {});
    s.db.settings.checkpoints.enabled = false;
    project = s.project(root);
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const thread = (i = s.db.settings.islands[1]) => s.thread(s.create(project, i.id));
function agy() {
    const cfg = structuredClone(s.db.settings),
        i: Island = { ...cfg.islands[0], id: uuid(), preset: 'antigravity', provider: 'acp', args: ['acp'] };
    cfg.islands.push(i);
    s.settings(cfg);
    return i;
}
const until = async (fn: () => boolean) => {
    for (let k = 0; k < 250 && !fn(); k++) await new Promise(r => setTimeout(r, 20));
    expect(fn()).toBe(true);
};
test('remove preserves statistics, cost and forecast across a restart, without retaining text', () => {
    const t = thread(),
        other = thread(),
        i = t.island;
    t.title = 'private content';
    other.relayFrom = { thread: t.id, turn: uuid() };
    other.relayTo = t.id;
    for (let k = 0; k < 3; k++) {
        const u = uuid();
        s.db.add(t.id, u, 'turn.started', { kind: 'chat', effort: 'high' });
        s.db.add(t.id, u, 'model', { name: 'fixture-model' });
        s.db.add(t.id, u, 'message.done', { id: 'reply', role: 'assistant', text: 'private content' });
        s.db.add(t.id, u, 'usage', { input: 84, output: 16, costUsd: 0.25, includesBackground: true });
        s.db.add(t.id, u, 'turn.ended', { status: 'completed' });
    }
    s.db.raw(t.id, 'in', { text: 'private content' });
    const ref = path.join(root, 'shadow', project + '.git', 'refs', 'coopland', t.id, uuid(), 'before');
    fs.mkdirSync(path.dirname(ref), { recursive: true });
    fs.writeFileSync(ref, 'fixture');
    s.archive(t.id, true);
    expect(t.archivedAt).toBeGreaterThan(0);
    s.monitor.waits[t.id] = 42;
    const at = Date.now(),
        totals = () => {
            const snap = s.snapshot(),
                r = history(snap);
            return [
                stats(r, snap.inbox, snap.state.threads, [i], { now: at, days: 30, lang: 'en', project })
                    .total,
                aggregate(r),
                book(r, 30, 'island', new Date(at)),
                prediction(r, i, 'high', 'chat'),
            ];
        };
    const before = totals();
    s.remove(t.id);
    expect(totals()).toEqual(before);
    expect(other.relayTo ?? other.relayFrom).toBeUndefined();
    expect(s.monitor.waits[t.id]).toBeUndefined();
    expect(s.db.logs[t.id]).toBeUndefined();
    for (const p of [ref, s.db.file('raw', t.id), s.db.file('threads', t.id)])
        expect(fs.existsSync(p)).toBe(false);
    expect(fs.readFileSync(path.join(root, 'ledger-removed.json'), 'utf8')).not.toContain('private content');
    s.close();
    s = new Service(new Store(root), () => {});
    expect(totals()).toEqual(before);
});
test('unsafe file or junction aborts before any unlink; a committed intent resumes after restart', () => {
    const t = thread();
    s.db.raw(t.id, 'in', {});
    const raw = s.db.file('raw', t.id),
        f = s.db.file('threads', t.id);
    fs.mkdirSync(f);
    expect(() => s.remove(t.id)).toThrow();
    expect(fs.existsSync(raw)).toBe(true);
    fs.rmdirSync(f);
    s.db.add(t.id, 'turn', 'turn.started', {});
    s.db.purgeThread(t);
    expect(s.db.state.pendingRemoval).toBe(t.id);
    s.close();
    s = new Service(new Store(root), () => {});
    expect(s.db.state.pendingRemoval).toBeUndefined();
    expect(s.db.state.threads).toHaveLength(0);
});
test('directory link in checkpoint ancestry is not traversed', () => {
    const t = thread();
    s.db.raw(t.id, 'in', {});
    const outside = path.join(root, 'other');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'shadow'), 'junction');
    expect(() => s.remove(t.id)).toThrow();
    expect(fs.existsSync(s.db.file('raw', t.id))).toBe(true);
});
test('archive/remove validate ids, task membership, checkpoint work and unresolved deliveries', () => {
    const t = thread();
    expect(() => s.remove('../escape')).toThrow('INVALID_THREAD_ID');
    expect(() => s.archive(uuid(), true)).toThrow('THREAD_NOT_FOUND');
    expect(() => s.archive(t.id, 2 as any)).toThrow('INVALID_ARCHIVE_FLAG');
    t.task = uuid();
    expect(() => s.remove(t.id)).toThrow('TASK_THREAD');
    delete t.task;
    s.preparing.set(t.id, new AbortController());
    expect(() => s.remove(t.id)).toThrow('THREAD_BUSY');
    s.preparing.clear();
    s.deliveries.rows.push({ kind: 'relay', thread: uuid(), source: t.id, state: 'uncertain' } as any);
    expect(() => s.remove(t.id)).toThrow('DELIVERY_PENDING');
});
test('per-island idle LRU protects an active adapter, stop still finds it, send unarchives', async () => {
    const ts = Array.from({ length: 5 }, () => thread()),
        runs = new Map<string, Run>();
    const adapters = ts.map(t => {
        const a: ProviderAdapter = {
            send: async r => {
                runs.set(t.id, r);
            },
            stop: async r => {
                r.n.end('interrupted');
            },
            close: vi.fn(),
        };
        s.pool.set(t.id, a);
        return a;
    });
    s.archive(ts[0].id, true);
    for (let k = 0; k < ts.length; k++) {
        const t = ts[k];
        s.send(t.id, 'fixture', t.options);
        if (k) {
            runs.get(t.id)!.n.end('completed');
            await Promise.resolve();
        }
    }
    expect(ts[0].archivedAt).toBeUndefined();
    expect(() => s.remove(ts[0].id)).toThrow('THREAD_BUSY');
    expect([...s.pool.keys()]).toEqual([ts[0].id, ts[3].id, ts[4].id]);
    expect(adapters[0].close).not.toHaveBeenCalled();
    await s.stop(ts[0].id);
    await Promise.resolve();
    expect(s.active.size).toBe(0);
    expect(s.pool.size).toBe(2);
});
test('idle close and spontaneous process exit remove the pool entry; next send resumes', async () => {
    const t = thread();
    s.send(t.id, 'fixture', t.options);
    await until(() => !s.active.has(t.id));
    const remote = t.remote;
    expect(remote).toBeTruthy();
    (s.pool.get(t.id) as Claude).close();
    expect(s.pool.has(t.id)).toBe(false);
    s.send(t.id, 'fixture', t.options);
    await until(() => !s.active.has(t.id));
    expect(t.remote).toBe(remote);
    const a = s.pool.get(t.id) as Claude;
    a.wire!.child.kill();
    await until(() => !s.pool.has(t.id));
});
test('agy: deduplicated manual reads, isolated windows and inactive alerts', async () => {
    const i = agy();
    const promise = s.limits.refresh(i.id);
    expect(s.limits.refresh(i.id)).toBe(promise);
    const q = await promise;
    expect(q).toMatchObject({ provider: 'acp', source: 'agy-usage', allowed: null });
    expect(q.windows.map(w => w.usedPct)).toEqual([20.8, 0.1, 100, 0]);
    expect(q.windows.at(-1)?.inactive).toBe(true);
    expect(await s.limits.refresh(i.id)).toBe(q);
    const raw = JSON.stringify(q);
    expect(raw).not.toContain('response');
    expect(raw).not.toContain('description');
    expect(s.limits.held(i.id)).toBe(false);
    const disabled = normalizeQuota(i.id, 'agy-usage', [
        {
            name: 'group',
            buckets: [
                {
                    id: 'disabled',
                    window: '5h',
                    disabled: true,
                    remaining_fraction: 0,
                    reset_time: '2090-01-01T00:00:00Z',
                },
            ],
        },
    ]);
    s.limits.alert(disabled);
    expect(resetAt(disabled)).toBeNull();
    expect(s.monitor.box.items.some(x => x.key.includes(':disabled:'))).toBe(false);
});
test.each(['usage-error', 'usage-json', 'usage-large', 'usage-invalid'])('agy fixture %s', async scenario => {
    const i = agy();
    const old = await s.limits.refresh(i.id);
    vi.stubEnv('COOPLAND_SCENARIO', scenario);
    const q = await s.limits.refresh(i.id, true);
    if (scenario === 'usage-invalid') {
        expect(q.windows.map(w => w.id)).not.toContain('gemini-weekly');
        expect(q.windows).toHaveLength(3);
    } else {
        expect(q.windows).toEqual(old.windows);
        expect(q.observedAt).toBe(old.observedAt);
        expect(q.error).toContain('agy');
        if (scenario === 'usage-error') expect(q.error).toContain('Unsupported usage command');
    }
});
test('agy: an account check pauses automatic reads until a manual refresh', async () => {
    const i = agy(),
        scenario = process.env.COOPLAND_SCENARIO ?? '';
    await s.limits.refresh(i.id);
    vi.stubEnv('COOPLAND_SCENARIO', 'usage-verify');
    const q = await s.limits.refresh(i.id, true);
    expect(q.autoPaused).toBe(true);
    expect(q.error).toContain('HTTP 403');
    vi.stubEnv('COOPLAND_SCENARIO', scenario);
    expect(await s.limits.refresh(i.id, true)).toBe(q);
    const r = await s.limits.refresh(i.id, false, true);
    expect(r.autoPaused).toBeUndefined();
    expect(r.error).toBeUndefined();
    expect(r.windows.length).toBeGreaterThan(0);
});
test('real fixture processes: 4 distinct sessions, then a resumed turn, bounded live children and clean shutdown', async () => {
    const trace = path.join(root, 'fixture-claude-starts.jsonl');
    fs.writeFileSync(trace, '');
    const ts = Array.from({ length: 4 }, () => thread());
    let remote: string | undefined;
    const live = () =>
        fs
            .readFileSync(trace, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(l => JSON.parse(l).pid)
            .filter(pid => {
                try {
                    process.kill(pid, 0);
                    return true;
                } catch {
                    return false;
                }
            }).length;
    // taskkill is asynchronous on Windows: wait for the evicted process to exit before the next turn starts.
    for (const t of [...ts, ts[0]]) {
        s.send(t.id, 'fixture', t.options);
        await until(() => !s.active.has(t.id));
        expect(s.limits.last(t)?.data.status).toBe('completed');
        remote ??= t.remote;
        expect(s.pool.size).toBeLessThanOrEqual(2);
        await until(() => live() <= 2);
    }
    const starts = fs
        .readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l));
    expect(starts).toHaveLength(5);
    expect(starts.at(-1).args).toEqual(['--resume', remote]);
    expect(Math.max(...starts.map(x => x.alive))).toBeLessThanOrEqual(3);
    s.close();
    await until(() =>
        starts.every(x => {
            try {
                process.kill(x.pid, 0);
                return false;
            } catch {
                return true;
            }
        }),
    );
    console.log('fixture starts / live at startup:', starts.map(x => x.alive).join(', '));
});
test('startup refresh waits 30 seconds, then post-turn reads wait 10 minutes', async () => {
    const i = agy(),
        q = await s.limits.refresh(i.id);
    s.close();
    vi.useFakeTimers();
    try {
        s = new Service(new Store(root), () => {});
        const read = vi.spyOn(s.limits, 'refresh').mockResolvedValue(q);
        vi.advanceTimersByTime(29999);
        expect(read).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(read.mock.calls).toEqual([[i.id]]);
        read.mockClear();
        vi.setSystemTime(q.observedAt + 599999);
        s.limits.afterTurn(i.id);
        expect(read).not.toHaveBeenCalled();
        vi.setSystemTime(q.observedAt + 600000);
        s.limits.afterTurn(i.id);
        expect(read).toHaveBeenCalledTimes(1);
    } finally {
        s.close();
        vi.useRealTimers();
    }
});
test('removing a relay source clears the destination receipt link, not its conversation', () => {
    const a = thread(),
        b = thread(),
        rid = uuid();
    s.deliveries.rows.push({
        id: rid,
        kind: 'relay',
        source: a.id,
        thread: b.id,
        state: 'dismissed',
        fingerprint: 'fixture',
        chars: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
    s.monitor.box.add({
        kind: 'delivery',
        key: 'delivery:' + rid,
        thread: b.id,
        receipt: rid,
        title: 'fixture',
        detail: 'fixture',
    });
    s.remove(a.id);
    expect(s.deliveries.rows).toHaveLength(0);
    expect(s.monitor.box.items.some(i => i.receipt === rid)).toBe(false);
    expect(s.thread(b.id).id).toBe(b.id);
});
test('island removal counts archived threads and succeeds after the last one is deleted', () => {
    const t = thread(),
        cfg = structuredClone(s.db.settings);
    cfg.islands = cfg.islands.filter(i => i.id !== t.island);
    s.archive(t.id, true);
    expect(() => s.settings(cfg)).toThrow(/1/);
    s.remove(t.id);
    s.settings(cfg);
    expect(s.db.settings.islands.some(i => i.id === t.island)).toBe(false);
});
test('raw bounds large strings and aggregate payloads after masking without changing the source', () => {
    const t = thread(),
        file = s.db.file('raw', t.id);
    const data = 'a'.repeat(2 * 1024 * 1024);
    const msg = {
        type: 'tool_result',
        id: 'call',
        content: [{ data, api_key: 'secret' }],
        usage: { output: 7 },
    };
    s.db.raw(t.id, 'in', msg);
    s.db.raw(t.id, 'out', { authorization: 'secret', parts: Array(400).fill('b'.repeat(1024)) });
    const body = fs.readFileSync(file, 'utf8');
    expect(body).not.toContain('secret');
    const lines = body.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(256 * 1024);
    expect(JSON.parse(lines[0])).toMatchObject({
        dir: 'in',
        msg: {
            type: 'tool_result',
            id: 'call',
            content: [{ data: expect.stringContaining('[truncated:'), api_key: expect.any(String) }],
            usage: { output: 7 },
        },
    });
    expect(JSON.parse(lines[1])).toMatchObject({ dir: 'out', msg: { truncated: true } });
    expect(msg.content[0]).toEqual({ data, api_key: 'secret' });
});
test('expire evicts oversized diagnostics before reading and filters adjacent files by age', () => {
    const big = s.db.file('raw', thread().id),
        other = s.db.file('raw', thread().id);
    fs.writeFileSync(big, '');
    fs.truncateSync(big, 9 * 1024 * 1024);
    const fresh = JSON.stringify({ t: Date.now(), msg: 'keep' });
    fs.writeFileSync(other, '{"t":0}\nbroken\n' + fresh + '\n');
    const read = vi.spyOn(fs, 'readFileSync');
    s.db.expire();
    expect(read.mock.calls.some(([file]) => file === big)).toBe(false);
    expect(fs.existsSync(big)).toBe(false);
    expect(fs.readFileSync(other, 'utf8')).toBe(fresh + '\n');
});
test('a raw log that cannot be written does not throw: raw logs are best effort', () => {
    const t = thread();
    s.db.raw(t.id, 'in', { n: 1 });
    const file = s.db.file('raw', t.id);
    expect(fs.readFileSync(file, 'utf8')).toContain('"n":1');
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
    expect(() => s.db.raw(t.id, 'out', { n: 2 })).not.toThrow();
    expect(fs.existsSync(file)).toBe(false);
});
