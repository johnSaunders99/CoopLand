import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { fresh, type Input, type PanelLimits } from '../../src/shared/tasks';
import { zero } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

let s: Service;
afterEach(() => {
    vi.restoreAllMocks();
    s?.close();
    vi.unstubAllEnvs();
});
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

// Actual host panel, loopback MCP and file commits. Only the provider and stamp are fake.
async function setup(n = 1) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/fix150-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const frame = {};
    s = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    const panel = s.authority.attachPanel();
    s.authority.resetPanel();
    const island = db.settings.islands[0].id;
    s.models[island] = [{ model: 'test', default: true, efforts: ['high'] }];
    s.limits.values[island] = {
        island,
        provider: 'codex',
        source: 'codex-read',
        allowed: true,
        windows: [],
        observedAt: Date.now(),
    };
    const waiting: Run[] = [],
        sent: Run[] = [];
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async run => {
        if (run.thread.council) {
            waiting.push(run);
            return;
        }
        run.beforePrompt!();
        run.thread.remote ??= uuid();
        run.n.known.add('input');
        run.n.set({ ...zero(), input: 10 });
        sent.push(run);
    });
    const options = { permission: 'ask' as const, model: 'test', effort: 'high' };
    const co = s.create(s.project(root), island, options);
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Board',
        goal: 'Check',
    }) as string;
    const t = s.tasks.task(task);
    const row = (key: string): Input => ({
        ...fresh(island, key),
        title: key,
        brief: 'Check',
        model: 'test',
        writeScope: [key + '.ts'],
        budget: 3000,
        gate: 'review',
    });
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = { assignments: Array.from({ length: n }, (_, i) => row('A' + i)) };
    s.tasks.command({ op: 'approve', task });
    await s.interactive(co, 'Coordinate', options);
    const ep = (await s.collab.endpoint(co))!;
    async function call(name: string, args: object) {
        const res = await fetch(ep.url, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + ep.token },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'coopland_' + name, arguments: args },
            }),
        });
        const result = (await res.json()).result;
        if (result.isError) throw Error(result.content[0].text);
        return JSON.parse(result.content[0].text);
    }
    async function approve(limits: PanelLimits) {
        const { review } = await panel.command(frame, {
            action: 'preview',
            task,
            revision: t.planRevision!,
            limits,
        });
        await panel.command(frame, { action: 'start', task, review: review!.id, confirmed: true });
    }
    const file = path.join(root, 'state.json');
    const disk = () => fs.readFileSync(file, 'utf8');
    const council = async () => {
        await approve({ kind: 'council', minutes: 1, maxTokens: 3000, maxRounds: 1, islands: [island] });
        return {
            requestId: uuid(),
            question: 'Compare',
            rounds: 1,
            seats: [0, 1].map(() => ({ island, model: 'test', effort: 'high' })),
        };
    };
    return { db, task, t, co, row, call, approve, council, sent, waiting, disk, file };
}

test.each(['elapsed', 'wall', 'drift', 'route'])(
    'council: %s invalidation is terminal without UI polling',
    async kind => {
        const b = await setup();
        const at = Date.now(),
            start = 8000.006; // A fractional tick where subtracting the origin loses the deadline.
        const wall = vi.spyOn(Date, 'now').mockReturnValue(at);
        const mono = vi.spyOn(performance, 'now').mockReturnValue(start);
        const request = await b.council();
        if (kind === 'elapsed') mono.mockReturnValue(start + 60000);
        if (kind === 'wall') wall.mockReturnValue(at + 61000);
        if (kind === 'drift') b.t.coordinator!.options.permission = 'full';
        const before = b.db.settings.islands[0].home;
        if (kind === 'route') b.db.settings.islands[0].home = path.join(b.db.root, 'another-fake-home');
        expect((await b.call('council_status', {})).grants[0].state).not.toBe('active');
        wall.mockReturnValue(at + 100);
        mono.mockReturnValue(start + 100);
        b.t.coordinator!.options.permission = 'ask';
        b.db.settings.islands[0].home = before;
        expect(await b.call('council_start', request)).toMatchObject({ started: false, approved: false });
        expect(s.council.items).toHaveLength(0);
        expect(s.council.grants.requests).toHaveLength(0);
        expect(b.waiting).toHaveLength(0);
    },
);

test('a council that expires during provider startup cannot send, retry or use a receipt as authority', async () => {
    const b = await setup();
    const request = await b.council();
    const { council } = await b.call('council_start', request);
    expect(b.waiting).toHaveLength(2);
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 61000);
    for (const r of b.waiting) {
        expect(() => r.beforePrompt!()).toThrow();
        r.n.end('failed');
    }
    await tick();
    const { version, phase } = await b.call('council_status', { council });
    expect(phase).toBe('paused');
    await expect(b.call('council_retry', { council, version, requestId: uuid() })).rejects.toThrow(
        'grant_expired',
    );
    expect(await b.call('council_start', request)).toMatchObject({ council, resent: true });
    expect(s.council.grants.requests).toHaveLength(1);
    expect(b.waiting).toHaveLength(2);
});

test.each(['reservation', 'commit'])(
    'EPERM on %s: no dispatch or retry from the old confirmation',
    async step => {
        const b = await setup();
        const a = b.t.assignments[0];
        const worker = s.tasks.launch(b.t, a, 'dispatch');
        s.active.get(worker)!.n.end('completed');
        await tick();
        s.tasks.command({ op: 'action', task: b.task, assignment: a.id, action: 'pass', message: 'Checked' });
        b.t.autoDispatch = true;
        b.db.save();
        const req = {
            task: b.task,
            revision: b.t.planRevision!,
            requestId: uuid(),
            assignments: [{ ...b.row('B'), dependsOn: [a.key] }],
        };
        const { token } = await b.call('task_round_preview', req);
        await b.approve({
            kind: 'operations',
            minutes: 1,
            maxTokens: 3000,
            maxRounds: 1,
            maxParallel: 1,
            picks: [{ token }],
        });
        const execute = () => b.call('execute_task_round', { ...req, token });
        const before = b.disk();
        const rename = fs.renameSync;
        let blocked = 0;
        const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (to === b.file && (step === 'reservation' || b.t.assignments.length === 2)) {
                blocked++;
                throw Object.assign(Error('private file'), { code: 'EPERM' });
            }
            rename(from, to);
        });
        await expect(execute()).rejects.toThrow(/^save_failed$/);
        failure.mockRestore();
        expect(blocked).toBe(process.platform === 'win32' ? 5 : 1);
        if (step === 'reservation') expect(b.disk()).toBe(before);
        else {
            expect(JSON.parse(b.disk()).tasks[0].authority[0].receipts[0].state).toBe('reserved');
            expect(await b.call('task_receipt', { task: b.task, requestId: req.requestId })).toMatchObject({
                state: 'uncertain',
                doNotRetryAutomatically: true,
            });
        }
        await expect(execute()).rejects.toThrow(step === 'reservation' ? 'stale_preview' : 'request_reused');
        s.tasks.advance(b.t);
        b.db.save();
        expect(JSON.parse(b.disk()).tasks[0].assignments).toHaveLength(1);
        expect(s.thread(b.co).taskRequests ?? []).toHaveLength(0);
        expect(b.sent).toHaveLength(2);
    },
);

test('97 rows: bounded detail pages preserve all matches, totals and legacy unfiltered order without writes', async () => {
    const b = await setup(97);
    const before = b.disk();
    const save = vi.spyOn(b.db, 'save');
    for (const name of ['task_status', 'task_health', 'task_deliverables', 'task_recovery_preview']) {
        const read = (args = {}) => b.call(name, { task: b.task, ...args });
        const full = await read();
        expect(full.assignments).toHaveLength(97);
        const rows = [];
        let peak = 0;
        for (let page = 1; page <= 7; page++) {
            const part = await read({ page });
            peak = Math.max(peak, Buffer.byteLength(JSON.stringify(part)));
            expect(part).toMatchObject({
                matchedCount: 97,
                counts: full.counts,
                page,
                nextPage: page === 7 ? null : page + 1,
            });
            expect(part.assignments.length).toBeLessThanOrEqual(16);
            rows.push(...part.assignments);
        }
        expect(rows).toEqual(full.assignments);
        expect(peak).toBeLessThan(24000);
        console.log(name, 'full bytes', Buffer.byteLength(JSON.stringify(full)), 'max page bytes', peak);
        expect(await read({ page: 2, keys: ['A1'] })).toMatchObject({
            matchedCount: 1,
            assignments: [],
            nextPage: null,
        });
        await expect(read({ page: 0 })).rejects.toThrow(/Invalid/);
        await expect(read({ page: 1, summary: true })).rejects.toThrow(/Invalid/);
    }
    expect(save).not.toHaveBeenCalled();
    expect(b.disk()).toBe(before);
    expect(b.sent).toHaveLength(1);
});
