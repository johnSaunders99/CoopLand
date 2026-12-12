import { expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fresh } from '../../src/shared/tasks';
import type { Receipt } from '../../src/shared/flow';
import { blocks, fingerprint, retain } from '../../src/main/receipts';
import { NoticeQueue } from '../../src/main/inbox';
import { tempDir } from '../fixtures/temp-dir';
function fixture() {
    const root = tempDir(path.resolve('.cache/test/flow-delivery-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    const db = new Store(root),
        s = new Service(db, () => {}),
        project = s.project(cwd),
        island = db.settings.islands[0].id;
    const task = s.tasks.task(
        s.tasks.command({ op: 'create', project, island, title: 'Dispatch', goal: 'read' }) as string,
    );
    const co = task.coordinator!,
        thread = s.create(project, island);
    Object.assign(s.thread(thread), { task: task.id, role: 'coordinator' });
    co.thread = thread;
    task.phase = 'active';
    task.assignments = [
        { ...fresh(island), id: uuid(), task: task.id, title: 'Work', doneBy: 'user', attempts: [] },
    ];
    db.save();
    s.pool.set(island, { async send() {}, async stop() {}, close() {} });
    return { root, cwd, db, s, task, thread, co };
}
const userCount = (s: Service, id: string) =>
    s.db.logs[id]?.filter(e => e.kind === 'message.done' && e.data.role === 'user').length ?? 0;
test.each([
    ['queued', 'notSent'],
    ['sending', 'uncertain'],
    ['accepted', 'accepted'],
] as const)('restart from durable %s never repeats the report', async (phase, state) => {
    const { root, db, s, task, thread } = fixture();
    db.settings.checkpoints.enabled = phase === 'queued';
    vi.spyOn(s.checkpoints, 'capture').mockImplementation(() => new Promise(() => {}));
    await s.tasks.report(task);
    const r = s.deliveries.rows[0],
        run = s.active.get(thread)!;
    if (phase === 'accepted') run.accepted!();
    expect(r.state).toBe(phase);
    // Remove the redundant signature to exercise fingerprint recovery, not just the legacy guard.
    delete task.reportedSignature;
    db.save();
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
    expect(saved.receipts[0]).toMatchObject({ state: phase, turn: run.localTurn });
    expect(Object.keys(saved.receipts[0])).not.toContain('text');
    const boot = new Service(new Store(root), () => {});
    const q = boot.tasks.task(task.id);
    boot.tasks.advance(q);
    expect(boot.deliveries.rows).toHaveLength(1);
    expect(boot.deliveries.rows[0].state).toBe(state);
    expect(q.reportedSignature).toBeDefined();
    expect(userCount(boot, thread)).toBe(1);
    boot.changed();
    expect(boot.monitor.box.items.filter(i => i.kind === 'delivery' && i.state === 'open')).toHaveLength(
        phase === 'accepted' ? 0 : 1,
    );
    boot.close();
    s.close();
});
test('stopping on either side of handoff, late ack, rejection, explicit dismissal and clean shutdown', async () => {
    const { s, db, task, thread, co } = fixture();
    const dest = { thread, kind: 'report' as const, task: task.id };
    db.settings.checkpoints.enabled = false;
    let turn = s.deliveries.send(dest, 'one', co.options);
    let r = s.deliveries.rows[0];
    s.active.get(thread)!.n.end('failed');
    expect(r.state).toBe('uncertain');
    expect(() => s.deliveries.action(r.id, { action: 'resend', confirmed: false } as never)).toThrow();
    s.deliveries.action(r.id, { action: 'dismiss' });
    expect(r.state).toBe('dismissed');
    expect(() => s.deliveries.action(r.id, { action: 'resend', confirmed: true })).toThrow();
    expect(() => s.deliveries.send(dest, '', co.options)).toThrow();
    expect(s.deliveries.rows.at(-1)?.state).toBe('failed');
    expect(blocks(s.deliveries.rows.at(-1)!, thread, fingerprint(thread, ''))).toBe(false);
    expect(() =>
        s.deliveries.action(s.deliveries.rows.at(-1)!.id, { action: 'resend', confirmed: true }),
    ).toThrow();
    db.settings.checkpoints.enabled = true;
    vi.spyOn(s.checkpoints, 'capture').mockImplementation(() => new Promise(() => {}));
    turn = s.deliveries.send(dest, 'two', co.options);
    r = s.deliveries.rows.at(-1)!;
    const run = s.active.get(thread)!;
    expect(r.turn).toBe(turn);
    expect(r.state).toBe('queued');
    run.n.end('interrupted');
    run.accepted!();
    expect(r.state).toBe('notSent');
    s.deliveries.send(dest, 'three', co.options);
    s.close();
    expect(s.deliveries.rows.at(-1)?.state).toBe('notSent');
});
test('explicit resend requires a free, still-current coordinator and exact logged bytes', async () => {
    const { s, db, task, thread, co } = fixture();
    db.settings.checkpoints.enabled = false;
    const text = '  x\r\n🙂\n ',
        dest = { thread, kind: 'report' as const, task: task.id };
    s.deliveries.send(dest, text, co.options);
    const old = s.deliveries.rows[0];
    s.active.get(thread)!.n.end('failed');
    task.reportToCoordinator = false;
    const resend = () => s.deliveries.action(old.id, { action: 'resend', confirmed: true });
    co.thread = undefined;
    expect(resend).toThrow();
    co.thread = thread;
    const file = db.file('threads', thread),
        log = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, log.replace(JSON.stringify(text), JSON.stringify(text.trim())));
    expect(resend).toThrow();
    fs.writeFileSync(file, log);
    resend();
    const r = s.deliveries.rows.at(-1)!;
    expect(r).toMatchObject({ resendOf: old.id, fingerprint: fingerprint(thread, text) });
    expect(db.logs[thread].find(e => e.turnId === r.turn && e.kind === 'message.done')?.data.text).toBe(text);
    expect(old.state).toBe('resent');
    expect(s.monitor.box.items.find(i => i.receipt === old.id)?.state).toBe('closed');
    expect(() => resend()).toThrow();
    s.active.get(thread)!.accepted!();
    s.close();
    expect(r.state).toBe('accepted');
});
test('unchanged text is blocked, different report text is delivered, a synchronous failure can be retried', async () => {
    const { s, db, task, thread } = fixture();
    db.settings.checkpoints.enabled = false;
    const fail = vi.spyOn(s, 'send').mockImplementationOnce(() => {
        throw Error('rejected');
    });
    await expect(s.tasks.report(task)).rejects.toThrow();
    expect(task.reportError).toBeTruthy();
    await s.tasks.report(task);
    expect(s.deliveries.rows.map(r => r.state)).toEqual(['failed', 'sending']);
    s.active.get(thread)!.accepted!();
    s.active.get(thread)!.n.end('completed');
    delete task.reportedSignature;
    await s.tasks.report(task);
    expect(userCount(s, thread)).toBe(1);
    task.assignments[0].title = 'Changed outcome';
    delete task.reportedSignature;
    await s.tasks.report(task);
    expect(userCount(s, thread)).toBe(2);
    fail.mockRestore();
    s.close();
});
test('retention, missing thread cleanup, legacy migration and one restart notification respecting DND', () => {
    const { s, db, root, thread } = fixture(),
        now = Date.now(),
        old = now - 31 * 86400000;
    const row: Receipt = {
        id: uuid(),
        thread,
        kind: 'relay',
        state: 'accepted',
        createdAt: old,
        updatedAt: old,
        chars: 1,
        fingerprint: 'x',
    };
    expect(retain([row, { ...row, state: 'uncertain' }], new Set([thread]), now).map(x => x.state)).toEqual([
        'uncertain',
    ]);
    expect(retain([{ ...row, state: 'notSent' }], new Set())).toEqual([]);
    expect(
        retain(
            Array.from({ length: 501 }, () => ({ ...row, updatedAt: now })),
            new Set([thread]),
        ),
    ).toHaveLength(500);
    db.state.receipts = [
        { ...row, state: 'sending' },
        { ...row, id: uuid(), state: 'queued' },
    ];
    s.close();
    const boot = new Service(new Store(root), () => {}),
        items = boot.monitor.box.items.filter(i => i.kind === 'delivery'),
        emit = vi.fn(),
        prefs = { ...db.settings.notify, dnd: true },
        q = new NoticeQueue(
            () => prefs,
            () => true,
            emit,
            () => {},
        );
    q.recovered(items);
    expect(emit).not.toHaveBeenCalled();
    prefs.dnd = false;
    q.recovered(items);
    q.recovered(items);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({ target: { type: 'inbox' }, keys: items.map(i => i.key) });
    boot.close();
    const oldState = { ...db.state };
    delete oldState.receipts;
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(oldState));
    expect(new Store(root).state.receipts).toEqual([]);
});

test.each(['codex', 'claude', 'acp'] as const)(
    'actual %s adapter acknowledges the isolated fake CLI',
    async provider => {
        const root = tempDir(path.resolve('.cache/test/flow-adapter-'));
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_SCENARIO', 'plain');
        const db = new Store(root),
            s = new Service(db, () => {});
        try {
            db.settings.checkpoints.enabled = false;
            const cfg = structuredClone(db.settings);
            if (provider === 'acp')
                cfg.islands.push({ ...cfg.islands[0], id: uuid(), provider, args: ['acp'], name: 'ACP' });
            s.settings(cfg);
            const island = cfg.islands.find(i => i.provider === provider)!,
                project = s.project(root),
                src = s.thread(s.create(project, island.id)),
                dest = s.thread(s.create(project, island.id));
            s.sendRelay(src, dest, '[[fake:plain]]', dest.options);
            await vi.waitFor(() => expect(s.active.has(dest.id)).toBe(false), { timeout: 15000 });
            expect(s.deliveries.rows[0]).toMatchObject({
                state: 'accepted',
                source: src.id,
                thread: dest.id,
            });
        } finally {
            s.close();
            vi.unstubAllEnvs();
        }
    },
);
