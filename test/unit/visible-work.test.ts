import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { type Event } from '../../src/shared/types';
import { ledger, tokenSum } from '../../src/shared/ledger';
import { appendLog } from '../../src/shared/log-memory';
import { workCounts, replayWork, workers, type WorkItem } from '../../src/shared/work';
import { threadWatch } from '../../src/shared/watch';
import { view } from '../../src/renderer/view';
import { tempDir } from '../fixtures/temp-dir';
import type { Run } from '../../src/main/providers/types';
const services: Service[] = [];
function setup(provider = 'claude') {
    const root = tempDir(path.resolve('.cache/test/work-'));
    const s = new Service(new Store(root), () => {});
    services.push(s);
    s.db.settings.checkpoints.enabled = false;
    const t = s.thread(
        s.create(s.project(root), s.db.settings.islands.find(i => i.provider === provider)!.id),
    );
    return { root, s, t };
}
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const sample = (name: string) =>
    fs
        .readFileSync(path.join('test/fixtures/cli-samples', name + '.jsonl'), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => JSON.parse(line) as { dir: string; msg: any });
// Intercept only transport. The real Service owns the turns, subscriptions, ledger and approvals.
async function replay(name: string, priced = false, resume?: { switched?: boolean; totals: number[] }) {
    const cl = name.startsWith('claude'),
        { s, t } = setup(cl ? 'claude' : 'codex'),
        tape = sample(name),
        start = tape.findIndex(
            r => r.dir === 'out' && (cl ? r.msg.type === 'user' : r.msg.method === 'turn/start'),
        );
    if (resume) {
        t.remote = resume.switched
            ? 'previous-session'
            : tape.find(v => v.msg.subtype === 'init')!.msg.session_id;
        t.lastCostUsd = 5.4756;
        tape.filter(v => v.msg.type === 'result').forEach((v, i) => {
            v.msg.total_cost_usd = resume.totals[i];
        });
    }
    // The recorded wire predates MCP; replay it with injection disabled.
    s.settings({ ...s.db.settings, collab: { ...s.collab.cfg, enabled: false } });
    if (priced)
        s.db.settings.prices = [
            {
                id: 'fixture',
                model: 'claude-opus-5-5',
                provider: 'claude',
                input: 5,
                cacheRead: 0.5,
                cacheWrite: 6.25,
                output: 25,
            },
        ];
    const main = tape[start].msg.params?.threadId,
        remote = tape.find(r => r.msg.method === 'turn/started')?.msg.params.turn.id;
    const adapter = cl ? new Claude(s.hooks) : new Codex(s.hooks),
        wire = {
            write: vi.fn((_owner: string, _msg: any, flushed?: () => void) => flushed?.()),
            rpc: vi.fn(async (_t: string, method: string, _p: any) =>
                method === 'thread/start'
                    ? { thread: { id: main } }
                    : method === 'turn/start'
                      ? { turn: { id: remote } }
                      : { turnId: remote },
            ),
            close: vi.fn(),
            checkAlive: () => true,
        };
    adapter.wire = wire as any;
    s.pool.set(s.key(t), adapter);
    if (adapter instanceof Claude) {
        adapter.config = JSON.stringify([
            { ...t.options, budget: undefined },
            s.island(t.island).exe,
            s.island(t.island).home,
        ]);
    }
    const turn = s.send(t.id, 'fixture', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    if (adapter instanceof Codex) {
        expect(adapter.byRemote.get(main)).toBe(t.id);
        expect(adapter.live.get(t.id)?.remoteTurn).toBe(remote);
    }
    let afterEnd = false;
    const childApproval = () => {
        const child = tape.find(
            v =>
                v.msg.params?.turn?.rootTurnId &&
                v.msg.params.threadId !== main &&
                v.msg.method === 'turn/started',
        )?.msg.params;
        if (!child) return;
        return {
            id: 705,
            method: 'item/commandExecution/requestApproval',
            params: {
                threadId: child.threadId,
                turnId: child.turn.id,
                itemId: 'fixture',
                command: 'fixture command',
            },
        };
    };
    for (const { dir, msg: m } of tape.slice(start + 1)) {
        if (dir === 'out') {
            if (m.type === 'user' || m.method === 'turn/steer') {
                const text = m.params?.input[0].text ?? m.message.content[0].text;
                await s.steer(t.id, turn, text);
                if (cl)
                    expect(wire.write.mock.calls.at(-1)?.[1]).toMatchObject({
                        type: 'user',
                        message: m.message,
                        parent_tool_use_id: null,
                    });
                else expect(wire.rpc).toHaveBeenCalledWith(t.id, 'turn/steer', m.params);
            }
            continue;
        }
        if (dir !== 'in') continue;
        adapter.message(m);
        if (m.method === 'turn/started' && m.params.threadId !== main && childApproval()) {
            adapter.message(childApproval());
            expect(s.active.get(t.id)?.approvals.size).toBe(1);
            s.decide(t.id, turn + ':705', 'deny');
        }
        if (m.method === 'turn/completed' && m.params.threadId === main && name.endsWith('bgleave')) {
            expect(s.work(t.id)).toContainEqual(
                expect.objectContaining({ status: 'running', background: true }),
            );
            afterEnd = true;
        }
    }
    if (childApproval()) {
        adapter.message(childApproval());
        expect(wire.write.mock.calls.at(-1)?.[1]).toEqual({ id: 705, result: { decision: 'decline' } });
        expect(s.monitor.box.items.some(i => i.key.endsWith(':approval'))).toBe(true);
    }
    return { s, t, turn, rows: s.db.logs[t.id], work: s.work(t.id), afterEnd };
}
for (const family of [
    'claude-stream-background',
    'claude-stream-bgagent',
    'claude-stream-steer',
    'codex-appserver-subagent',
    'codex-appserver-background',
    'codex-appserver-bgleave',
    'codex-appserver-steer',
])
    test('recorded adapter: ' + family, async () => {
        const { rows, work, turn, afterEnd } = await replay(family, family.endsWith('bgagent')),
            started = rows.filter(e => e.kind === 'turn.started'),
            balance = ledger(rows).turns;
        expect(rows.filter(e => e.kind === 'turn.ended')).toHaveLength(started.length);
        if (family.endsWith('steer')) {
            expect(work).toHaveLength(0);
            const cards = view(rows).cards.filter(c => c.kind === 'tool');
            expect(cards.some(c => c.d.output)).toBe(true);
            if (family.startsWith('codex'))
                for (const { msg } of sample(family)) {
                    const item = msg.params?.item;
                    if (msg.method === 'item/completed' && item.type === 'commandExecution')
                        expect(
                            rows.find(e => e.kind === 'tool.done' && e.data.id === item.id)?.data.output,
                        ).toBe(item.aggregatedOutput);
                }
            expect(started).toHaveLength(1);
            expect(rows.filter(e => e.kind === 'steer').map(e => e.data.state)).toEqual(['sent', 'accepted']);
            expect(view(rows).cards.some(c => c.d.role === 'assistant' && c.d.text.includes('STEERED'))).toBe(
                true,
            );
            return;
        }
        if (family === 'codex-appserver-background') {
            expect(work).toHaveLength(0);
            expect(rows.some(e => e.kind === 'tool.done' && e.data.output)).toBe(true);
            return;
        }
        expect(work.length).toBeGreaterThan(0);
        for (const w of work) {
            expect(w.status).toBe('completed');
            expect(w.turnId).toBe(turn);
            expect(rows.find(e => e.kind === 'work.updated' && e.data.id === w.id)?.data.status).toBe(
                'running',
            );
        }
        if (family.startsWith('claude')) {
            expect(started.map(e => e.data.kind)).toEqual(['chat', 'auto']);
            expect(started[1].data.trigger).toBe('background');
            expect(work[0].origin).toMatch(/^toolu_/);
            const results = sample(family)
                .filter(r => r.msg.type === 'result')
                .map(r => r.msg);
            expect(balance.get(started[1].turnId!)?.costUsd).toBeCloseTo(
                results[1].total_cost_usd - results[0].total_cost_usd,
                8,
            );
            expect(balance.get(started[1].turnId!)?.cacheWrite).toBe(
                results[1].usage.cache_creation_input_tokens,
            );
            if (family.endsWith('bgagent')) {
                expect(work.find(w => w.type === 'command')).toBeUndefined();
                const second = balance.get(started[1].turnId!)!;
                expect(tokenSum(second)).toBe(28097);
                expect(balance.get(turn)?.costUsd).toBeCloseTo(0.1861418, 10);
                expect(second.costUsd! + balance.get(turn)!.costUsd!).toBeCloseTo(0.2100658, 10);
                expect(rows.some(e => e.kind === 'usage' && e.data.costEstimated)).toBe(false);
                expect(work[0].usage?.total).toBe(19910);
                expect(tokenSum(balance.get(turn)!)).toBe(52829 + 37891);
                const cards = view(rows).cards;
                expect(
                    cards
                        .find(c => c.kind === 'work' && c.d.type === 'subagent')
                        ?.children?.some(c => c.kind === 'tool' && c.d.output),
                ).toBe(true);
            }
        } else if (family.endsWith('subagent')) {
            const child = work.find(w => w.type === 'subagent')!;
            expect(child.usage?.total).toBe(61273);
            expect(child.origin).toMatch(/^call_/);
            expect(tokenSum(balance.get(turn)!)).toBe(246948);
            const childCard = view(rows).cards.find(c => c.kind === 'work')!;
            expect(childCard.children?.some(c => c.d.text === 'beta')).toBe(true);
            const parentIds = sample(family)
                .filter(
                    v =>
                        v.msg.method === 'item/completed' &&
                        v.msg.params.item.type === 'agentMessage' &&
                        v.msg.params.threadId !== child.id,
                )
                .map(v => v.msg.params.item.id);
            expect(
                view(rows)
                    .cards.filter(c => c.d.role === 'assistant')
                    .map(c => c.key),
            ).toEqual(parentIds.map(id => turn + ':' + id));
            expect(started).toHaveLength(1);
        } else {
            expect(work[0].exitCode).toBe(0);
            expect(work[0].origin).toBe(work[0].id);
            expect(work[0].outputTail?.length).toBeGreaterThan(0);
            expect(work[0].outputTail!.length).toBeLessThanOrEqual(2000);
            if (family.endsWith('bgleave')) expect(afterEnd).toBe(true);
        }
    });
const job = (id: string): WorkItem => ({
    id,
    turnId: 'turn',
    type: 'command',
    origin: id,
    title: id,
    status: 'running',
    background: true,
    startedAt: 20,
});
test('only first and latest work snapshots survive compaction; deterministic worker projection', () => {
    const { s, t } = setup(),
        full: Event[] = [],
        small: Event[] = [];
    for (let i = 0; i < 200; i++) {
        const e: Event = {
            kind: 'work.updated',
            seq: i + 1,
            at: 30 + i,
            turnId: 'turn',
            threadId: t.id,
            data: { ...job('a'), type: 'subagent', activity: 'PowerShell', title: String(i) },
        };
        full.push(e);
        appendLog(small, e);
    }
    expect(small).toEqual([full[0], full[199]]);
    expect(replayWork(small)).toEqual(replayWork(full));
    const projection = (rows: Event[]) =>
        workers({ ...s.snapshot(), work: undefined, logs: { [t.id]: rows } }, t, 250);
    expect(projection(small)).toEqual(projection(full));
    expect(projection(small).agents[0].action).toBe('test');
});
test('結束後背景工作獨立於主回合，最後一項結束才顯示完成', () => {
    const { s, t } = setup();
    const record = (w: WorkItem) => s.record(t.id, 'turn', 'work.updated', w);
    s.record(t.id, 'turn', 'turn.started', {});
    record(job('background'));
    record({ ...job('foreground'), background: false });
    s.record(t.id, 'turn', 'turn.ended', { status: 'completed' });
    const now = Date.now() + 6000000;
    expect(threadWatch(s.snapshot(), t, now)).toMatchObject({
        code: 'watch.background',
        label: '回合結束，仍有 1 項背景工作',
    });
    expect(s.monitor.derived(t, now).code).toBe('watch.background');
    expect(() => s.archive(t.id, true)).toThrow('THREAD_BUSY');
    record({ ...job('background'), status: 'completed' });
    expect(threadWatch(s.snapshot(), t, now).state).toBe('done');
});
test('restart journals loss once; counts, archive guard, issue survive reopening', () => {
    const { s, t, root } = setup();
    s.db.add(t.id, 'turn', 'work.updated', job('machine'));
    s.db.add(t.id, 'turn', 'work.updated', { ...job('child'), type: 'subagent' });
    expect(workCounts(s.work())).toEqual({ agents: 1, commands: 1, n: 2 });
    expect(() => s.archive(t.id, true)).toThrow('THREAD_BUSY');
    s.close();
    const reopened = new Service(new Store(root), () => {});
    services.push(reopened);
    expect(reopened.work().map(w => w.status)).toEqual(['lost', 'lost']);
    expect(reopened.monitor.box.items.filter(i => i.key.startsWith('work:'))).toHaveLength(2);
    expect(new Store(root).logs[t.id].filter(e => e.data.status === 'lost')).toHaveLength(2);
});
test('two working processes plus two idle slots; when work ends only idle processes are evicted', async () => {
    const { s, t } = setup(),
        threads = [t, ...Array.from({ length: 3 }, () => s.thread(s.create(t.project, t.island)))];
    for (const [i, th] of threads.entries()) {
        let run!: Run;
        s.pool.set(th.id, {
            send: async r => {
                run = r;
            },
            stop: async () => {},
            close: vi.fn(),
        });
        s.send(th.id, 'fixture', th.options);
        if (i < 2) run.n.emit('work.updated', { ...job(th.id), turnId: run.localTurn });
        run.n.end('completed');
        await Promise.resolve();
    }
    expect(s.pool.size).toBe(4);
    const [a, b] = threads;
    const terminal = s.work(a.id)[0];
    s.db.add(a.id, terminal.turnId, 'work.updated', { ...terminal, status: 'completed' });
    (s as any).settleClaude(a);
    expect(s.pool.has(b.id)).toBe(true);
    expect(s.pool.has(threads[2].id)).toBe(false);
    expect(s.pool.size).toBe(3);
});
const until = async (fn: () => boolean) => {
    for (let i = 0; i < 220 && !fn(); i++) await new Promise(r => setTimeout(r, 15));
    expect(fn()).toBe(true);
};
test('fake Claude: output on demand, no idle timer while running, auto follow-up serializes a user send', async () => {
    const { s, t, root } = setup();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_MINUTE_MS', '160');
    s.send(t.id, '[[fake:bg]]', t.options);
    await until(() => !s.active.has(t.id) && workCounts(s.work()).n === 1);
    const w = s.work()[0],
        a = s.pool.get(t.id) as Claude;
    expect(a.wire!.dead).toBeFalsy();
    expect(await s.workAction(t.id, w.id, 'output')).toBe('fixture output');
    await until(() => s.active.get(t.id)?.backgroundAuto === true);
    const sending = s.interactive(t.id, '[[fake:plain]]', t.options);
    expect(s.db.logs[t.id].filter(e => e.kind === 'turn.started')).toHaveLength(2);
    await sending;
    await until(() => !s.active.has(t.id));
    expect(
        s.db.logs[t.id].filter(e => e.kind === 'turn.started' || e.kind === 'turn.ended').map(e => e.kind),
    ).toEqual(Array.from({ length: 3 }, () => ['turn.started', 'turn.ended']).flat());
    expect(s.pool.get(t.id)).toBe(a);
    s.remove(t.id);
    expect(new Store(root).removedUsage.some(r => r.kind === 'auto')).toBe(true);
});
test('fake controls: Claude confirms stopped, Codex command survives parent, settings cannot close without consent', async () => {
    const { s, t, root } = setup();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_MINUTE_MS', '500');
    s.send(t.id, '[[fake:bgagent]]', t.options);
    await until(() => !s.active.has(t.id) && workCounts(s.work()).n === 1);
    await s.workAction(t.id, s.work()[0].id, 'stop');
    await until(() => s.work()[0].status === 'stopped');
    const c = s.thread(s.create(t.project, s.db.settings.islands.find(i => i.provider === 'codex')!.id));
    s.send(c.id, '[[fake:bgleave]]', c.options);
    await until(() => !s.active.has(c.id) && s.work(c.id).some(w => w.background));
    const cfg = structuredClone(s.db.settings);
    cfg.islands.find(i => i.id === c.island)!.idleMinutes++;
    const ids = s.affectedWork(cfg);
    expect(ids).toHaveLength(1);
    expect(() => s.settings(cfg)).toThrow();
    await expect(s.workAction(c.id, s.work(c.id)[0].id, 'output')).resolves.toBeTypeOf('string');
    await s.workAction(c.id, s.work(c.id)[0].id, 'stop');
    await until(() => s.work(c.id)[0].status === 'stopped');
    expect(s.affectedWork(cfg)).toEqual([]);
});
test('late or refused steer retains one failed bubble and never dispatches a new turn', async () => {
    const { s, t } = setup();
    let r!: Run;
    s.pool.set(t.id, {
        send: async run => {
            r = run;
        },
        stop: async () => {},
        close: () => {},
        steer: async () => {
            throw Error('fixture mismatch');
        },
    });
    const turn = s.send(t.id, 'fixture', t.options);
    await expect(s.steer(t.id, turn, 'first')).rejects.toThrow();
    r.n.end('completed');
    await expect(s.steer(t.id, turn, 'late')).rejects.toThrow();
    const rows = s.db.logs[t.id];
    expect(rows.filter(e => e.kind === 'turn.started')).toHaveLength(1);
    expect(
        view(rows)
            .cards.filter(c => c.d.steer)
            .map(c => [c.d.text, c.d.state]),
    ).toEqual([
        ['first', 'failed'],
        ['late', 'failed'],
    ]);
});
test('an automatic init during the next before-checkpoint cannot swallow or interleave the reserved user turn', async () => {
    const { s, t, root } = setup();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_MINUTE_MS', '200');
    const project = s.db.state.projects[0];
    project.path = path.join(root, 'project');
    fs.mkdirSync(project.path);
    s.send(t.id, '[[fake:bg]]', t.options);
    await until(() => !s.active.has(t.id) && workCounts(s.work()).n === 1);
    let ready!: () => void;
    vi.spyOn(s.checkpoints, 'capture').mockImplementation(async (_t, _u, phase) => {
        if (phase === 'before') await new Promise<void>(r => (ready = r));
        return { phase, skipped: 'disabled', ms: 0 } as any;
    });
    s.db.settings.checkpoints.enabled = true;
    const reserved = s.send(t.id, '[[fake:plain]]', t.options);
    await until(() => s.active.get(t.id)?.backgroundAuto === true);
    ready();
    await until(() => s.db.logs[t.id].some(e => e.turnId === reserved && e.kind === 'turn.ended'));
    const transitions = s.db.logs[t.id].filter(e => e.kind === 'turn.started' || e.kind === 'turn.ended');
    expect(transitions.map(e => e.kind)).toEqual(
        Array.from({ length: 3 }, () => ['turn.started', 'turn.ended']).flat(),
    );
    expect(transitions[2].data.kind).toBe('auto');
    expect(transitions[4].turnId).toBe(reserved);
});
test('rootTurnId fallback nests a child tool; a later wait cannot steal the spawn or end the newer turn', async () => {
    const { s, t, turn } = await replay('codex-appserver-subagent'),
        a = s.pool.get(t.island) as Codex,
        old = s.work(t.id)[0],
        second = s.send(t.id, 'next', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    const r = s.active.get(t.id)!,
        main = t.remote!,
        cid = 'other-child';
    const event = (method: string, params: any) => a.message({ method, params });
    event('turn/started', { threadId: cid, turn: { id: 'child-turn', rootTurnId: r.remoteTurn } });
    event('item/started', {
        threadId: cid,
        turnId: 'child-turn',
        item: { id: 'machine', type: 'commandExecution', processId: 'test', command: 'verify' },
    });
    event('item/completed', {
        threadId: main,
        turnId: r.remoteTurn,
        item: {
            type: 'collabAgentToolCall',
            tool: 'spawnAgent',
            id: 'spawn',
            receiverThreadIds: [cid],
            prompt: 'nested',
        },
    });
    event('item/completed', {
        threadId: main,
        turnId: r.remoteTurn,
        item: {
            type: 'collabAgentToolCall',
            tool: 'wait',
            id: 'next-wait',
            receiverThreadIds: [old.id],
            agentsStates: { [old.id]: { status: 'completed' } },
        },
    });
    expect(s.work(t.id).find(w => w.id === old.id)).toMatchObject({ turnId: turn, origin: old.origin });
    event('turn/completed', { threadId: cid, turn: { id: 'child-turn', status: 'completed' } });
    expect(r.n.ended).toBe(false);
    expect(s.work(t.id).find(w => w.id === cid)).toMatchObject({ origin: 'spawn', turnId: second });
    expect(
        view(s.db.logs[t.id])
            .cards.find(c => c.d.id === cid)
            ?.children?.map(c => c.d.id),
    ).toContain('machine');
});
test('four fake Claude sessions: running work survives, then the idle pool drains to two', async () => {
    const { s, t, root } = setup();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_MINUTE_MS', '7000');
    const ts = [t, ...Array.from({ length: 3 }, () => s.thread(s.create(t.project, t.island)))];
    for (const [i, th] of ts.entries()) {
        s.send(th.id, i < 2 ? '[[fake:bg]]' : '[[fake:plain]]', th.options);
        await until(() => !s.active.has(th.id));
    }
    expect(s.pool.size).toBe(4);
    for (const th of ts.slice(0, 2)) {
        expect((s.pool.get(th.id) as Claude).alive()).toBe(true);
        await s.workAction(th.id, s.work(th.id)[0].id, 'stop');
        await until(() => s.work(th.id)[0].status === 'stopped');
    }
    await until(() => s.pool.size === 2);
    expect(ts.slice(2).every(th => !s.pool.has(th.id))).toBe(true);
}, 12000);

test('same-session resume rollback skips cost and restores the next interval', async () => {
    const { rows, turn, t } = await replay('claude-stream-bgagent', false, { totals: [5.1833, 5.2833] });
    const balance = ledger(rows).turns;
    expect(balance.get(turn)!.costUsd).toBeUndefined();
    expect(tokenSum(balance.get(turn)!)).toBeGreaterThan(0);
    const next = rows.filter(e => e.kind === 'turn.started')[1].turnId!;
    expect(balance.get(next)!.costUsd).toBeCloseTo(0.1, 10);
    expect(t.lastCostUsd).toBe(5.2833);
});
test('changed session starts at zero; later rollback allocates no historical cost to the child owner', async () => {
    const { rows, turn, t } = await replay('claude-stream-bgagent', true, {
        switched: true,
        totals: [5.1833, 4.9292],
    });
    const balance = ledger(rows).turns;
    expect(balance.get(turn)!.costUsd).toBe(5.1833);
    const next = rows.filter(e => e.kind === 'turn.started')[1].turnId!;
    expect(balance.get(next)!.costUsd).toBeUndefined();
    expect(tokenSum(balance.get(next)!)).toBe(28097);
    expect(t.lastCostUsd).toBe(4.9292);
});
test('mixed interval keeps child tokens with owner and reports cost once on follow-up', async () => {
    const { rows, turn } = await replay('claude-stream-bgagent');
    const balances = ledger(rows).turns;
    expect(tokenSum(balances.get(turn)!)).toBe(52829 + 37891);
    const e = rows.filter(e => e.kind === 'usage').at(-1)!;
    expect(e.data.includesBackground).toBe(true);
    expect(e.data.costUsd).toBeCloseTo(0.023924, 10);
    expect(tokenSum(balances.get(e.turnId!)!)).toBe(28097);
});
for (const mode of ['allow', 'deny', 'answer'] as const)
    test('detached Claude control: ' + mode, async () => {
        const { s, t, root } = setup();
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_MINUTE_MS', '150');
        const turn = s.send(
            t.id,
            mode === 'answer' ? '[[fake:bgquestion]]' : '[[fake:bgapprove]]',
            t.options,
        );
        const entry = () =>
            s.monitor.box.items.find(
                i =>
                    i.turn === turn &&
                    i.state === 'open' &&
                    i.kind === (mode === 'answer' ? 'question' : 'approval'),
            );
        await until(() => !!entry());
        expect(s.active.has(t.id)).toBe(false);
        expect(entry()!.title).toContain('inspect fixture');
        const req = entry()!.request!;
        expect(
            view(s.db.logs[t.id])
                .cards.find(c => c.kind === 'work')
                ?.children?.some(c => c.d.id === req),
        ).toBe(true);
        if (mode === 'answer') s.answer(t.id, req, { 'Continue?': 'Yes' });
        else s.decide(t.id, req, mode);
        await until(() => s.work(t.id)[0].status === (mode === 'deny' ? 'stopped' : 'completed'));
        await until(() => !s.active.has(t.id));
        expect(entry()).toBeUndefined();
        expect((s.pool.get(t.id) as Claude)?.requestOwner(req)).toBeUndefined();
        expect((s.pool.get(t.id) as Claude)?.timer).toBeTruthy();
        for (let i = 0; i < 2; i++) {
            const th = s.thread(s.create(t.project, t.island));
            s.send(th.id, '[[fake:plain]]', th.options);
            await until(() => !s.active.has(th.id));
        }
        await until(() => !s.pool.has(t.id));
    });
for (const status of ['crash', 'interrupted', 'completed'])
    test('end dispatches final events before late-event guards: ' + status, () => {
        const { s, t } = setup();
        s.pool.set(t.id, { send: async () => {}, stop: async () => {}, close: () => {} });
        const spy = vi.spyOn(s.limits, 'usage'),
            turn = s.send(t.id, 'fixture', t.options);
        s.active
            .get(t.id)!
            .n.end(
                status === 'crash' ? 'failed' : status,
                status === 'crash' ? 'fixture exit' : undefined,
                'crash',
            );
        expect(spy).toHaveBeenCalledWith(
            t,
            turn,
            expect.objectContaining({ scope: 'final', unreported: true }),
        );
        if (status === 'crash')
            expect(s.db.logs[t.id].filter(e => e.kind === 'activity').at(-1)?.data.label).toContain(
                '異常結束',
            );
    });
test('1,000 background deltas have bounded journal and UI traffic; restart retains exact exit and tail', async () => {
    const { s, t } = await replay('codex-appserver-steer'),
        a = s.pool.get(t.island) as Codex;
    s.send(t.id, 'fixture', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    const r = s.active.get(t.id)!,
        item = {
            id: 'lines',
            type: 'commandExecution',
            command: 'wrapped',
            commandActions: [{ command: 'verify' }],
        },
        params = { threadId: t.remote, turnId: r.remoteTurn };
    const event = (method: string, p: any) => a.message({ method, params: { ...params, ...p } });
    event('item/started', { item });
    expect(s.work(t.id)).toHaveLength(0);
    event('turn/completed', { turn: { id: r.remoteTurn, status: 'completed' } });
    const file = s.db.file('threads', t.id),
        bytes = fs.statSync(file).size,
        offset = s.db.logs[t.id].at(-1)!.seq;
    let full = '';
    for (let i = 0; i < 1000; i++) {
        const delta = `line ${i}\n`;
        full += delta;
        event('item/commandExecution/outputDelta', { itemId: item.id, delta });
    }
    expect(s.db.logs[t.id].at(-1)!.seq).toBe(offset);
    await new Promise(resolve => setTimeout(resolve, 1050));
    expect(
        s.db.logs[t.id].filter(e => e.seq > offset && e.kind === 'tool.output').map(e => e.data.text),
    ).toEqual([full]);
    expect(s.db.logs[t.id].filter(e => e.seq > offset && e.kind === 'work.updated')).toHaveLength(0);
    expect(s.work(t.id).at(-1)?.outputTail).toBe(full.slice(-2000));
    event('item/completed', { item: { ...item, exitCode: 7, status: 'failed', aggregatedOutput: full } });
    expect(fs.statSync(file).size - bytes).toBeLessThan(200000);
    const db = new Store(s.db.root);
    expect(db.work[t.id].at(-1)).toMatchObject({
        outputTail: full.slice(-2000),
        exitCode: 7,
        title: 'verify',
    });
    expect(
        view(db.logs[t.id])
            .cards.find(c => c.d.id === 'lines' && c.kind === 'work')
            ?.children?.find(c => c.kind === 'tool')?.d.output,
    ).toBe(full);
});

for (const trigger of ['background_tasks_changed', 'task_updated'])
    test('known foreground job is promoted by ' + trigger, async () => {
        const { s, t } = await replay('claude-stream-steer'),
            a = s.pool.get(t.id) as Claude;
        const send = (subtype: string, data: any) => a.message({ type: 'system', subtype, ...data });
        send('task_started', {
            task_id: 'late',
            task_type: 'local_bash',
            is_backgrounded: false,
            description: 'verify',
        });
        expect(s.work(t.id)).toHaveLength(0);
        send(
            trigger,
            trigger === 'task_updated'
                ? { task_id: 'late', patch: { is_backgrounded: true } }
                : { tasks: [{ task_id: 'late' }] },
        );
        expect(workCounts(s.work(t.id))).toEqual({ agents: 0, commands: 1, n: 1 });
        send('task_notification', { task_id: 'late', status: 'completed' });
        expect(workCounts(s.work(t.id)).n).toBe(0);
    });
test('automatic follow-up restores file edits made between the two turns', async () => {
    const { s, t, root } = setup();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_MINUTE_MS', '700');
    s.db.settings.checkpoints.enabled = true;
    const cwd = path.join(root, 'project');
    s.db.state.projects[0].path = cwd;
    fs.mkdirSync(cwd);
    const file = path.join(cwd, 'note.txt');
    fs.writeFileSync(file, 'before');
    const first = s.send(t.id, '[[fake:bg]]', t.options),
        rows = s.db.logs[t.id];
    await until(() =>
        rows.some(
            e => e.turnId === first && e.kind === 'checkpoint' && e.data.phase === 'after' && e.data.commit,
        ),
    );
    fs.writeFileSync(file, 'background edit');
    await until(() => rows.some(e => e.kind === 'turn.started' && e.data.kind === 'auto'));
    const next = rows.find(e => e.kind === 'turn.started' && e.data.kind === 'auto')!.turnId!;
    await until(() =>
        rows.some(
            e => e.turnId === next && e.kind === 'checkpoint' && e.data.phase === 'after' && e.data.commit,
        ),
    );
    const diff = await s.checkpoints.diff(t.id, next);
    expect(diff.rows).toContainEqual(expect.objectContaining({ path: 'note.txt', restorable: true }));
    const plan = await s.checkpoints.plan(t.id, next);
    await s.checkpoints.restore(t.id, next, plan.safety!, ['note.txt']);
    expect(fs.readFileSync(file, 'utf8')).toBe('before');
}, 20000);

test('closing during the batching window preserves all received background output', async () => {
    const { s, t } = await replay('codex-appserver-steer'),
        a = s.pool.get(t.island) as Codex;
    s.send(t.id, 'fixture', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    const id = 'terminal',
        r = s.active.get(t.id)!,
        event = (method: string, data: any) =>
            a.message({ method, params: { threadId: t.remote, turnId: r.remoteTurn, ...data } });
    event('item/started', { item: { id, type: 'commandExecution', command: 'verify' } });
    event('turn/completed', { turn: { id: r.remoteTurn, status: 'completed' } });
    event('item/commandExecution/outputDelta', { itemId: id, delta: 'last line' });
    s.close();
    const db = new Store(s.db.root);
    expect(db.work[t.id].at(-1)).toMatchObject({ id, status: 'lost', outputTail: 'last line' });
});
test('ambiguous detached Claude request is denied on the wire and recorded, never attached to a guessed job', async () => {
    const { s, t } = await replay('claude-stream-steer'),
        a = s.pool.get(t.id) as Claude;
    for (const task_id of ['one', 'two'])
        a.message({
            type: 'system',
            subtype: 'task_started',
            is_backgrounded: true,
            task_type: 'local_agent',
            task_id,
        });
    a.message({
        type: 'control_request',
        request_id: 'unknown',
        request: { subtype: 'can_use_tool', tool_name: 'Read', input: {} },
    });
    expect(a.wire!.write).toHaveBeenCalledWith(
        t.id,
        expect.objectContaining({
            response: expect.objectContaining({
                request_id: 'unknown',
                response: expect.objectContaining({ behavior: 'deny' }),
            }),
        }),
    );
    expect(s.monitor.box.items.some(i => i.key.endsWith('unknown:approval'))).toBe(true);
    expect(a.requestOwner('unknown')).toBeUndefined();
});

test('only a routable Claude job retains its open request across result', async () => {
    const { s, t } = await replay('claude-stream-steer'),
        a = s.pool.get(t.id) as Claude;
    const turn = s.send(t.id, 'fixture', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    a.message({
        type: 'system',
        subtype: 'task_started',
        task_type: 'local_agent',
        is_backgrounded: true,
        task_id: 'agent',
        tool_use_id: 'origin',
        description: 'review',
    });
    a.message({
        type: 'control_request',
        parent_tool_use_id: 'origin',
        request_id: 'pending',
        request: { subtype: 'can_use_tool', tool_name: 'Read', input: {} },
    });
    a.message({ type: 'result', subtype: 'success', usage: { input_tokens: 2, output_tokens: 1 } });
    expect(s.retainsRequest(t.id, turn, 'pending')).toBe(true);
    expect(threadWatch(s.snapshot(), t, Date.now()).state).toBe('approval');
    expect(s.monitor.box.items.find(i => i.request === 'pending')?.state).toBe('open');
    s.decide(t.id, 'pending', 'deny');
    expect(s.retainsRequest(t.id, turn, 'pending')).toBe(false);
    const cx = await replay('codex-appserver-steer'),
        ca = cx.s.pool.get(cx.t.island) as Codex,
        ct = cx.s.send(cx.t.id, 'fixture', cx.t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    const cr = cx.s.active.get(cx.t.id)!,
        params = { threadId: cx.t.remote, turnId: cr.remoteTurn };
    ca.message({
        method: 'turn/started',
        params: { threadId: 'review-child', turn: { id: 'child-turn', rootTurnId: cr.remoteTurn } },
    });
    ca.message({
        id: 801,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'review-child', turnId: 'child-turn', itemId: 'check', command: 'verify' },
    });
    ca.message({
        method: 'turn/completed',
        params: { ...params, turn: { id: cr.remoteTurn, status: 'completed' } },
    });
    expect(cx.s.monitor.box.items.find(i => i.request === ct + ':801')?.state).toBe('closed');
    expect(() => cx.s.decide(cx.t.id, ct + ':801', 'allow')).toThrow();
});
test('Codex background terminals: stop ends one, an interrupted turn reconciles to unknown, dismiss frees the thread', async () => {
    const { s, t, root } = setup('codex');
    vi.stubEnv('COOPLAND_DATA', root);
    s.send(t.id, '[[fake:bghold]]', t.options);
    await until(() => !s.active.has(t.id) && s.work(t.id).some(w => w.background && w.status === 'running'));
    const held = s.work(t.id).find(w => w.background)!;
    expect(await s.workProcesses(t.id)).toEqual([
        expect.objectContaining({ id: held.id, cpu: 3.5, rssKb: 2048 }),
    ]);
    expect(() => s.remove(t.id)).toThrow();
    await expect(s.workAction(t.id, held.id, 'output')).resolves.toContain('started');
    await s.workAction(t.id, held.id, 'stop');
    await until(() => s.work(t.id).find(w => w.id === held.id)?.status === 'stopped');
    expect(await s.workProcesses(t.id)).toEqual([]);
    const b = s.thread(s.create(t.project, t.island));
    s.send(b.id, '[[fake:bgint]]', b.options);
    await until(
        () => s.active.has(b.id) && JSON.stringify(s.db.logs[b.id] ?? []).includes('fixture command'),
    );
    await s.stop(b.id);
    await until(() => !s.active.has(b.id) && s.work(b.id).some(w => w.background));
    await s.workProcesses(b.id);
    await until(() => s.work(b.id).every(w => w.status !== 'running'));
    expect(s.work(b.id).find(w => w.background)?.status).toBe('unknown');
    expect(workCounts(s.work(b.id)).n).toBe(0);
    s.remove(b.id);
});
test('without the terminal API a Codex stop explains itself and dismiss stops tracking without touching the process', async () => {
    const { s, t, root } = setup('codex');
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE_NO_TERMINALS', '1');
    s.send(t.id, '[[fake:bghold]]', t.options);
    await until(() => !s.active.has(t.id) && s.work(t.id).some(w => w.background && w.status === 'running'));
    const held = s.work(t.id).find(w => w.background)!;
    await expect(s.workAction(t.id, held.id, 'stop')).rejects.toThrow(/Codex/);
    await expect(s.workProcesses(t.id)).rejects.toThrow(/Codex/);
    expect(() => s.remove(t.id)).toThrow();
    await s.workAction(t.id, held.id, 'dismiss');
    expect(s.work(t.id).find(w => w.id === held.id)).toMatchObject({ status: 'unknown', dismissed: true });
    await expect(s.workAction(t.id, held.id, 'dismiss')).rejects.toThrow();
    s.remove(t.id);
});

// 12/11: the room draws a subagent as the character of the model it runs on, so the Claude adapter records that model:
// the Agent tool's model first, then the model the subagent's own messages name (never a synthetic placeholder).
test('a Claude subagent records its model from the Agent tool, then from its own messages', async () => {
    const { s, t } = await replay('claude-stream-steer'),
        a = s.pool.get(t.id) as Claude;
    s.send(t.id, 'fixture', t.options);
    await new Promise<void>(resolve => setImmediate(resolve));
    const job = () => s.work(t.id).find(w => w.id === 'scout');
    a.message({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
            id: 'main-1',
            content: [
                {
                    type: 'tool_use',
                    id: 'agent-call',
                    name: 'Agent',
                    input: {
                        description: 'Look around',
                        subagent_type: 'Explore',
                        model: 'haiku',
                        prompt: 'x',
                    },
                },
            ],
        },
    });
    a.message({
        type: 'system',
        subtype: 'task_started',
        task_type: 'local_agent',
        task_id: 'scout',
        tool_use_id: 'agent-call',
        subagent_type: 'Explore',
        description: 'Look around',
    });
    expect(job()).toMatchObject({ type: 'subagent', agentType: 'Explore', model: 'haiku' });
    a.message({
        type: 'assistant',
        parent_tool_use_id: 'agent-call',
        message: { id: 'sub-1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'looking' }] },
    });
    expect(job()?.model).toBe('claude-haiku-5-5');
    a.message({
        type: 'assistant',
        parent_tool_use_id: 'agent-call',
        message: { id: 'sub-2', model: '<synthetic>', content: [{ type: 'text', text: 'x' }] },
    });
    expect(job()?.model).toBe('claude-haiku-5-5');
});
