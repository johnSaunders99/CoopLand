import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { history, aggregate } from '../../src/shared/history';
import { pendingRemovals } from '../../src/shared/types';
import { agyFailure, readAgy } from '../../src/main/providers/agy-usage';
let root: string, s: Service;
const restart = () => {
    s?.close();
    s = new Service(new Store(root), () => {});
};
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/recovery-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    restart();
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function thread() {
    const t = s.thread(s.create(s.project(root), s.db.settings.islands[0].id)),
        u = uuid();
    s.db.add(t.id, u, 'turn.started', { kind: 'chat' });
    s.db.add(t.id, u, 'usage', { input: 16, output: 8 });
    s.db.add(t.id, u, 'turn.ended', { status: 'completed' });
    return t;
}
const totals = () => aggregate(history(s.snapshot()), []);
test('two locked deletions survive repeated restarts; other threads remain usable and each retry preserves totals', () => {
    const [a, b, c] = [thread(), thread(), thread()],
        before = totals();
    const locks = new Set([a, b].map(t => s.db.file('threads', t.id))),
        unlink = fs.unlinkSync;
    vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
        if (locks.has(String(file))) throw Object.assign(new Error('private file path'), { code: 'EBUSY' });
        unlink(file);
    });
    for (const t of [a, b]) expect(() => s.remove(t.id)).toThrow(/EBUSY/);
    for (let n = 0; n < 2; n++) {
        restart();
        expect(pendingRemovals(s.db.state)).toEqual([a.id, b.id]);
        const alerts = s.monitor.box.items.filter(i => i.kind === 'removal');
        expect(alerts).toHaveLength(2);
        expect(alerts[0].detail).toContain('EBUSY');
        expect(JSON.stringify(alerts)).not.toContain('private file path');
        expect(() => s.monitor.viewing({ type: 'thread', id: a.id })).toThrow('THREAD_REMOVAL_PENDING');
        expect(() => s.send(a.id, 'test', a.options)).toThrow('THREAD_REMOVAL_PENDING');
        expect(totals()).toEqual(before);
    }
    const queued = s.monitor.box.items.find(i => i.thread === a.id)!;
    s.archive(c.id, true);
    s.remove(c.id);
    locks.delete(s.db.file('threads', a.id));
    s.remove(a.id);
    expect(queued.state).toBe('closed');
    expect(pendingRemovals(s.db.state)).toEqual([b.id]);
    locks.clear();
    s.remove(b.id);
    restart();
    expect(s.db.state.threads).toHaveLength(0);
    expect(pendingRemovals(s.db.state)).toEqual([]);
    expect(s.monitor.box.items.filter(i => i.kind === 'removal')).toHaveLength(0);
    expect(totals()).toEqual(before);
});
test.each([Buffer.from([0x7b, 0xff, 0x00]), Buffer.from('{"not":"rows"}')])(
    'unreadable ledger is preserved byte-for-byte even after another delete',
    bytes => {
        const file = path.join(root, 'ledger-removed.json');
        fs.writeFileSync(file, bytes);
        restart();
        expect(s.db.removedUsage).toEqual([]);
        const warning = s.monitor.box.items.find(i => i.kind === 'ledgerRecovery')!,
            backup = fs.readdirSync(root).find(f => /^ledger-removed\.bad-\d+\.json$/.test(f))!;
        expect(warning.detail).toContain(backup);
        s.remove(thread().id);
        restart();
        expect(fs.readFileSync(path.join(root, backup))).toEqual(bytes);
        expect(s.db.removedUsage).toHaveLength(1);
    },
);
test('only well-typed accounting rows and count fields are admitted', () => {
    const t = thread();
    s.remove(t.id);
    const [row] = s.db.removedUsage;
    fs.writeFileSync(
        path.join(root, 'ledger-removed.json'),
        JSON.stringify([
            null,
            { ...row, counts: { output: '8' } },
            { ...row, task: 4 },
            { ...row, counts: { prompt: 1 } },
            { ...row, model: 42 },
            { ...row, unreported: 'yes' },
            { ...row, text: 'private' },
            row,
        ]),
    );
    restart();
    expect(s.db.removedUsage).toEqual([row]);
    expect(s.monitor.box.items.some(i => i.kind === 'ledgerRecovery')).toBe(false);
});
test('unavailable backup never permits overwriting the damaged ledger', () => {
    const file = path.join(root, 'ledger-removed.json'),
        original = fs.renameSync;
    fs.writeFileSync(file, '{');
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
        if (a === file) throw Error('locked');
        original(a, b);
    });
    restart();
    expect(() => s.remove(thread().id)).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{');
    expect(s.db.state.threads).toHaveLength(1);
});
test('agy diagnostics distinguish timeout, unsupported command and ordinary stderr; stdout is not copied', () => {
    expect(agyFailure('ignored', '', 'timeout').message).toBe('agy 超過 45 秒沒有回應');
    expect(agyFailure('first line\nsecond line', '', 'exit').message).toBe('first line');
    expect(agyFailure('x'.repeat(300), '', 'exit').message).toHaveLength(200);
    for (const [err, out] of [
        ['Unknown subcommand: usage', ''],
        ['', "error: unrecognized command 'usage'\nprivate output"],
    ]) {
        const m = agyFailure(err, out, 'exit').message;
        expect(m).toContain('需要較新的 agy');
        expect(m).not.toContain('private output');
    }
    expect(agyFailure('', '', 'schema').message).toContain('需要較新的 agy');
    expect(agyFailure('', '{broken', 'exit').message).not.toContain('需要較新的 agy');
});
test('the actual 45-second usage deadline rejects without an upgrade hint', async () => {
    vi.useFakeTimers();
    try {
        const i = {
            ...s.db.settings.islands[0],
            provider: 'acp' as const,
            preset: 'antigravity' as const,
            args: ['acp'],
        };
        const result = readAgy(i, root, new AbortController().signal);
        const rejection = expect(result).rejects.toThrow('agy 超過 45 秒沒有回應');
        vi.advanceTimersByTime(45000);
        await rejection;
    } finally {
        vi.useRealTimers();
    }
});
