import { expect, test, vi, afterEach } from 'vitest';
import { createDrafts } from '../../src/renderer/perf/drafts';
import fs from 'node:fs';
import path from 'node:path';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { tempDir } from '../fixtures/temp-dir';
import type { Run } from '../../src/main/providers/types';
import { summary, sourceLog } from '../../src/main/relay';
import type { Thread, Event } from '../../src/shared/types';
import { tr } from '../../src/shared/i18n';

function disk() {
    const rows = new Map<string, string>();
    return {
        rows,
        getItem: (key: string) => rows.get(key) ?? null,
        setItem: vi.fn((key: string, text: string) => {
            rows.set(key, text);
        }),
    };
}
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test('B012: reopen restores each saved text without attachments or a send', () => {
    vi.useFakeTimers();
    const local = disk(),
        d = createDrafts(local);
    d.write('a', '第一串');
    d.attach('a', { file: { name: 'file.txt', text: 'hidden-data', path: 'D:/external' } });
    d.write('b', '第二串');
    vi.advanceTimersByTime(799);
    expect(local.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    const again = createDrafts(local);
    expect(again.read('a')).toBe('第一串');
    expect(again.read('b')).toBe('第二串');
    expect(again.parts('a')).toEqual([]);
    expect([...local.rows.values()].join('')).not.toMatch(/hidden-data|external/);
});

test('ordinary handoff separates an interrupted request and never promotes a delta', () => {
    const th = { title: 'Test', options: { effort: 'high' } } as Thread;
    const rows = [
        ['turn.started', {}],
        ['message.done', { role: 'user', text: 'keep this' }],
        ['message.delta', { role: 'assistant', id: 'm', text: 'unfinished fragment' }],
        ['turn.ended', { status: 'interrupted' }],
    ].map(([kind, data], seq) => ({ threadId: 'a', turnId: 'x', at: 1, seq, kind, data })) as Event[];
    const body = summary(th, 'Test', rows, [], [], '');
    expect(body).not.toContain('unfinished fragment');
    expect(body).toContain(tr('r5Draft.unfinished') + '\nkeep this');
});

test('composition survives B029 migration and never persists uncommitted text; late same-text ACK cannot clear it', () => {
    vi.useFakeTimers();
    const local = disk(),
        d = createDrafts(local),
        from = 'new:project:island';
    d.write(from, 'draft');
    const old = d.revision(from);
    d.compose(from, true);
    d.write(from, 'draft ㄓ');
    vi.advanceTimersByTime(7000);
    d.flushAll();
    expect(createDrafts(local).read(from)).toBe('draft');
    d.move(from, 'new-id', true);
    d.leave(from);
    expect(createDrafts(local).read('new-id')).toBe('draft');
    d.write('new-id', 'draft 中');
    d.compose('new-id', false);
    d.remove('new-id', 'draft', old);
    const reopen = createDrafts(local);
    expect(reopen.read(from)).toBe('');
    expect(reopen.read('new-id')).toBe('draft 中');
    d.write('new-id', 'draft');
    d.remove('new-id', 'draft', old);
    expect(d.read('new-id')).toBe('draft');
    d.write('new-id', '');
    vi.runAllTimers();
    expect(createDrafts(local).read('new-id')).toBe('');
});

test('migration retries without losing the last saved copy or erasing a reused provisional key', () => {
    const local = disk(),
        d = createDrafts(local);
    d.write('new:p:i', 'before');
    d.flushAll();
    local.setItem.mockImplementationOnce(() => {
        throw Error('quota');
    });
    d.move('new:p:i', 'thread', true);
    expect(createDrafts(local).read('new:p:i')).toBe('before');
    expect(d.issue('thread')).toBe('saveError');
    d.write('new:p:i', 'another');
    d.flushAll();
    const again = createDrafts(local);
    expect(again.read('new:p:i')).toBe('another');
    expect(again.read('thread')).toBe('before');
});

test('deadline, blur, unchanged writes, failed storage, retry and a stale writer after clear', () => {
    vi.useFakeTimers();
    const local = disk(),
        d = createDrafts(local),
        stale = createDrafts(local);
    stale.read('a');
    for (let i = 0; i < 10; i++) {
        d.write('a', String(i));
        vi.advanceTimersByTime(500);
    }
    expect(local.setItem).toHaveBeenCalledTimes(1);
    d.write('a', '9');
    d.flushAll();
    expect(local.setItem).toHaveBeenCalledTimes(1);
    local.setItem.mockImplementationOnce(() => {
        throw Error('quota');
    });
    d.write('a', 'ten');
    d.leave('a');
    expect(d.issue('a')).toBe('saveError');
    expect(d.read('a')).toBe('ten');
    expect(createDrafts(local).read('a')).toBe('9');
    d.flushAll();
    expect(d.issue('a')).toBeUndefined();
    expect(createDrafts(local).read('a')).toBe('ten');
    d.remove('a');
    stale.write('a', 'obsolete');
    vi.advanceTimersByTime(1000);
    expect(stale.issue('a')).toBe('saveError');
    expect(createDrafts(local).read('a')).toBe('');
});

test('recognizable credentials and absolute file references stay memory-only, including recovery', () => {
    const local = disk(),
        d = createDrafts(local);
    for (const value of ['token=example', 'D:/outside/file', '/tmp/fixture/test.txt']) {
        d.write('a', value);
        d.begin('a', 'token', value, d.revision('a'));
        d.reject('a', 'token');
        expect(d.issue('a')).toBe('private');
        expect(d.read('a')).toBe(value);
        expect([...local.rows.values()].join('')).not.toContain(value);
    }
});

test('an IPC loss, a late terminal event and a later clear cannot revive or replace text', () => {
    const d = createDrafts(disk());
    d.write('a', 'original');
    d.begin('a', 'attempt', 'original', d.revision('a'));
    d.reject('a', 'attempt', true);
    expect(d.recovery('a')?.state).toBe('unknown');
    d.write('a', 'newer');
    const completion = {
        threadId: 'a',
        turnId: 'x',
        kind: 'turn.ended',
        at: 1,
        seq: 2,
        data: { draftId: 'attempt', status: 'completed' },
    } as Event;
    d.ended(completion);
    expect(d.recovery('a')).toBeUndefined();
    expect(d.read('a')).toBe('newer');
    d.begin('a', 'another', 'newer', d.revision('a'));
    d.remove('a');
    d.ended({ ...completion, data: { draftId: 'another', status: 'failed' } });
    expect(d.recovery('a')).toBeUndefined();
    expect(d.read('a')).toBe('');
});

test('restart after an interrupted application matches local correlation via turn.started only', () => {
    const local = disk(),
        d = createDrafts(local);
    d.write('a', 'before quit');
    d.begin('a', 'attempt', 'before quit', d.revision('a'));
    d.remove('a', 'before quit');
    const boot = createDrafts(local);
    boot.replay('a', [
        { threadId: 'a', turnId: 'turn', seq: 1, at: 1, kind: 'turn.started', data: { draftId: 'attempt' } },
        { threadId: 'a', turnId: 'turn', seq: 2, at: 2, kind: 'turn.ended', data: { status: 'interrupted' } },
    ]);
    expect(boot.recovery('a')).toMatchObject({ state: 'interrupted', text: 'before quit' });
    expect(boot.read('a')).toBe('');
});

test.each(['rejected', 'unsent', 'unknown', 'failed', 'interrupted', 'completed'] as const)(
    'actual composer dispatch: %s, recovery after reopen, next provider input and handoff',
    async outcome => {
        const root = tempDir(path.resolve('.cache/test/r5-draft-')),
            cwd = path.join(root, 'project');
        fs.mkdirSync(cwd);
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_FAKE', '1');
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        db.configure(db.settings);
        const s = new Service(db, () => {});
        try {
            const island = db.settings.islands[0],
                th = s.thread(s.create(s.project(cwd), island.id));
            const key = th.id,
                local = disk(),
                drafts = createDrafts(local);
            const requests: string[] = [];
            const send = vi.fn(async (r: Run) => {
                if (outcome === 'unsent' && send.mock.calls.length === 1) throw Error('handshake');
                r.beforePrompt?.();
                requests.push(r.text);
                if (outcome !== 'unknown' || requests.length > 1) r.accepted?.();
            });
            s.pool.set(island.id, { send, close() {}, async stop() {} } as never);
            const original = 'original request',
                token = uuid();
            drafts.write(key, original);
            const revision = drafts.revision(key);
            drafts.begin(key, token, original, revision);
            const error = await s.sendDraft(
                key,
                original,
                outcome === 'rejected' ? { ...th.options, permission: 'invalid' as never } : th.options,
                undefined,
                token,
            );
            if (outcome === 'rejected') {
                expect(error).toBeTruthy();
                expect(send).not.toHaveBeenCalled();
                drafts.reject(key, token);
            } else {
                expect(error).toBeNull();
                drafts.remove(key, original, revision);
                if (outcome !== 'unsent') {
                    const r = s.active.get(key)!;
                    r.n.emit('message.delta', { role: 'assistant', id: 'reply', text: 'partial fragment' });
                    if (outcome === 'completed')
                        r.n.emit('message.done', { role: 'assistant', id: 'reply', text: 'complete answer' });
                    r.n.end(outcome === 'completed' || outcome === 'interrupted' ? outcome : 'failed');
                }
            }
            drafts.write(key, 'private next draft');
            drafts.flushAll();
            const restored = createDrafts(local);
            restored.replay(key, db.logs[key] ?? []);
            expect(restored.read(key)).toBe('private next draft');
            if (outcome === 'completed') expect(restored.recovery(key)).toBeUndefined();
            else {
                expect(restored.recovery(key)?.state).toBe(outcome === 'rejected' ? 'unsent' : outcome);
                restored.restore(key);
                expect(restored.read(key)).toBe(original);
                restored.restore(key);
                expect(restored.read(key)).toBe('private next draft');
            }
            const preview = s.relayDraft(key).text,
                source = JSON.stringify(sourceLog(s, th, 0, 50));
            expect(source + preview).not.toMatch(/partial fragment|private next draft/);
            if (outcome === 'rejected' || outcome === 'unsent') {
                expect(JSON.stringify(db.logs[key] ?? []) + preview + source).not.toContain(original);
                expect(requests).toEqual([]);
            } else {
                expect(requests).toEqual([original]);
                if (outcome === 'completed') expect(preview).toContain('complete answer');
                else expect(preview).toContain(tr('r5Draft.unfinished') + '\n' + original);
            }
            expect(JSON.stringify(db.logs[key] ?? [])).not.toContain('private next draft');
            const next = uuid();
            restored.begin(key, next, 'explicit next', -1);
            expect(await s.sendDraft(key, 'explicit next', th.options, undefined, next)).toBeNull();
            expect(requests.at(-1)).toBe('explicit next');
            const old = db.logs[key].find(e => e.kind === 'turn.ended');
            if (old) restored.ended(old);
            s.active.get(key)!.n.end('failed');
            restored.ended(db.logs[key].filter(e => e.kind === 'turn.ended').at(-1)!);
            expect(restored.recovery(key)?.text).toBe('explicit next');
            expect(restored.read(key)).toBe('private next draft');
        } finally {
            s.close();
        }
    },
);
