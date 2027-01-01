// 150-QA: independent acceptance probes for the integrated 1.5.0 night work.
// Fake providers, project-local data and a real loopback MCP endpoint only. No Git,
// Electron or model CLI. Regression probes assert the desired outcomes directly.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { type Endpoint, registeredTools, tools as legacyTools, validate } from '../../src/main/collab-mcp';
import { grantState } from '../../src/shared/council-tools';
import { packSnapshot, unpackSnapshot } from '../../src/shared/log-memory';
import { fresh, type Input, type PanelLimits } from '../../src/shared/tasks';
import { zero, type Snapshot } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

let s: Service | undefined;
afterEach(() => {
    s?.close();
    s = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const evidence = (name: string, value: unknown) =>
    console.log('QA-EVIDENCE ' + JSON.stringify({ name, value }));

async function rpc(ep: Endpoint, method: string, params: unknown = {}) {
    const res = await fetch(ep.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + ep.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    expect(res.status).toBe(200);
    return (await res.json()).result;
}
const list = async (ep: Endpoint) =>
    (await rpc(ep, 'tools/list')).tools.map((t: { name: string }) => t.name.slice(9)) as string[];
async function call(ep: Endpoint, name: string, args: unknown = {}) {
    const result = await rpc(ep, 'tools/call', { name: 'coopland_' + name, arguments: args });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}
const count = (r: Run) => {
    r.n.known.add('input');
    r.n.set({ ...zero(), input: 50 });
};
const answer = (r: Run, text = 'Checked') => {
    r.n.emit('message.done', { id: 'reply', role: 'assistant', text });
    count(r);
    r.n.end('completed');
};

// One Service with the desktop panel attached (as index.ts does), a coordinator
// turn with a live MCP endpoint, and a board of `n` approved rows.
async function fixture(n = 1) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/night-150-qa-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const frame = {};
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const [first, second] = db.settings.islands;
    const sent: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        sent.push(r);
    };
    for (const p of [Codex.prototype, Claude.prototype]) {
        vi.spyOn(p, 'send').mockImplementation(send);
        vi.spyOn(p, 'stop').mockImplementation(async r => {
            r.cancel = true;
        });
    }
    const quota = () => {
        for (const island of [first, second])
            s!.limits.values[island.id] = {
                island: island.id,
                provider: island.provider,
                source: island === first ? 'codex-read' : 'claude-usage',
                observedAt: Date.now(),
                allowed: true,
                windows: [],
            };
    };
    let panel: any;
    const open = (store: Store) => {
        s = new Service(
            store,
            () => {},
            undefined,
            undefined,
            () => frame,
        );
        panel = s.authority.attachPanel();
        s.authority.resetPanel();
        for (const island of [first, second])
            s.models[island.id] = [{ model: 'one', default: true, efforts: ['high'] }];
        quota();
    };
    open(db);
    const svc = () => s!;
    const options = { permission: 'ask' as const, model: 'one', effort: 'high' };
    const project = svc().project(root),
        co = svc().create(project, first.id, options);
    const task = svc().tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const t = svc().tasks.task(task);
    const row = (key: string): Input => ({
        ...fresh(first.id, key),
        title: 'Check ' + key,
        brief: 'Internal brief',
        model: 'one',
        writeScope: ['src/' + key + '.ts'],
        budget: 3000,
        gate: 'review',
    });
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = { assignments: Array.from({ length: n }, (_, i) => row('A' + i)) };
    svc().tasks.command({ op: 'approve', task });
    const a = t.assignments[0];
    const start = async (id = co) => {
        await svc().interactive(id, 'Coordinate', options);
        const run = svc().active.get(id)!;
        count(run);
        return { run, ep: (await run.getMcp!())! };
    };
    const { run, ep } = await start();
    const launch = (assignment = a) => svc().active.get(svc().tasks.launch(t, assignment, 'dispatch'))!;
    const board = (c: any) => panel.command(frame, c);
    const disk = () => fs.readFileSync(path.join(root, 'state.json'), 'utf8');
    return {
        root,
        db,
        t,
        a,
        task,
        co,
        ep,
        run,
        first,
        second,
        project,
        options,
        sent,
        row,
        start,
        launch,
        board,
        disk,
        quota,
        svc,
    };
}

// ---------------------------------------------------------------- old MCP compatibility

test('legacy MCP surface: the 21 RC6 tools keep their names, order and closed schemas; new tools only append', async () => {
    const legacy = [
        'list_islands',
        'read_source',
        'start_worker',
        'send_worker',
        'worker_status',
        'wait_worker',
        'worker_result',
        'stop_worker',
        'list_workers',
    ];
    const names = legacyTools.map(t => t.name.slice(9));
    expect(names).toHaveLength(21);
    expect(names.slice(0, legacy.length)).toEqual(legacy);
    expect(names).toContain('append_task_round');
    expect(names).toContain('update_assignment');
    expect(names).toContain('request_scope');
    expect(registeredTools.slice(0, 21)).toEqual(legacyTools);
    const added = registeredTools.slice(21).map(t => t.name.slice(9));
    evidence('registry', { legacy: 21, total: registeredTools.length, added });
    expect(new Set(registeredTools.map(t => t.name)).size).toBe(registeredTools.length);
    for (const tool of registeredTools) expect(() => validate(tool.name, { unexpected: 1 })).toThrow();
    // No tool can create or widen a grant, approve, or run a generic command.
    expect(registeredTools.some(t => /approve|authorize|grant|command|confirm/.test(t.name))).toBe(false);

    const b = await fixture();
    // An ordinary writable chat (not the coordinator) still sees the legacy proposal tool (RC6 MCP-Q O1)
    // but cannot run it, and never sees the formal execute tools.
    const other = (await b.start(b.svc().create(b.project, b.first.id, b.options))).ep;
    const seen = await list(other);
    expect(seen).not.toContain('execute_task_round');
    expect(seen).not.toContain('execute_task_actions');
    await expect(
        call(other, 'append_task_round', {
            task: b.task,
            revision: b.t.planRevision,
            requestId: uuid(),
            assignments: [b.row('Z')],
        }),
    ).rejects.toThrow();
    // The coordinator's legacy query keeps its RC6 shape and has no side effects.
    const before = b.disk();
    const status = await call(b.ep, 'task_status', { task: b.task });
    expect(status.count).toBe(1);
    expect(b.disk()).toBe(before);
});

// ---------------------------------------------------------------- contract fake cases

const cases = JSON.parse(fs.readFileSync(path.resolve('test/fixtures/night150.json'), 'utf8'));

test('contract fixture board97x26: 97 formal rows in 6 rounds (last 11) and 26 pending rows', () => {
    const b = cases.fixtures.board97x26;
    expect(b.formal.rounds).toEqual([20, 18, 16, 16, 16, 11]);
    expect(b.formal.rounds.reduce((x: number, y: number) => x + y, 0)).toBe(97);
    expect(b.pendingRows).toHaveLength(26);
    expect(cases.cases).toHaveLength(77);
});

test('P1-03: every MCP tool the night150 contract cases call is registered in 1.5.0', () => {
    const called = new Set<string>();
    for (const c of cases.cases)
        for (const step of c.when?.steps ?? []) if (step.call) called.add(step.call.name);
    const registered = new Set(registeredTools.map(t => t.name));
    const missing = [...called].filter(n => !registered.has(n));
    evidence('contract-missing-tools', {
        missing,
        casesUsingMissing: cases.cases
            .filter((c: any) => (c.when?.steps ?? []).some((st: any) => missing.includes(st.call?.name)))
            .map((c: any) => c.id),
    });
    expect(missing).toEqual([]);
});

// ---------------------------------------------------------------- 97-row task

test('97-row board: status, health and previews stay read-only; 97+32 rows is rejected, 97+26 preview is not', async () => {
    const b = await fixture(97);
    expect(b.t.assignments).toHaveLength(97);
    const before = b.disk();
    const saves = vi.spyOn(b.db, 'save');
    const timings: Record<string, number> = {};
    const sizes: Record<string, number> = {};
    const timed = async (name: string, args: unknown) => {
        const t0 = performance.now();
        const out = await call(b.ep, name, args);
        timings[name] = Math.round((performance.now() - t0) * 10) / 10;
        sizes[name] = JSON.stringify(out).length;
        return out;
    };
    const status = await timed('task_status', { task: b.task });
    expect(status.count).toBe(97);
    await timed('list_tasks', {});
    await timed('task_health', { task: b.task });
    await timed('task_recovery_preview', { task: b.task });
    // The tool descriptions ask agents to prefer summary or filters on large boards.
    const summary: Record<string, number> = {};
    for (const name of ['task_status', 'task_health', 'task_deliverables', 'task_recovery_preview']) {
        const out = await call(b.ep, name, { task: b.task, round: 'current', summary: true });
        summary[name] = JSON.stringify(out).length;
    }
    evidence('board97-summary-bytes', summary);
    const rows = (k: number) =>
        Array.from({ length: k }, (_, i) => ({ ...b.row('N' + i), dependsOn: ['A' + (i % 97)] }));
    const append26 = await timed('append_task_round', {
        task: b.task,
        revision: b.t.planRevision,
        requestId: uuid(),
        preview: true,
        assignments: rows(26),
    });
    expect(append26).toMatchObject({ dispatched: false, applied: false });
    let roundPreview: any;
    try {
        roundPreview = await timed('task_round_preview', {
            task: b.task,
            revision: b.t.planRevision,
            requestId: uuid(),
            assignments: rows(26),
        });
    } catch (e) {
        roundPreview = { error: String((e as Error).message).slice(0, 120) };
    }
    if (roundPreview && !roundPreview.error) expect(roundPreview.dispatched).toBe(false);
    await expect(
        call(b.ep, 'append_task_round', {
            task: b.task,
            revision: b.t.planRevision,
            requestId: uuid(),
            preview: true,
            assignments: rows(32),
        }),
    ).rejects.toThrow();
    // I6: queries and previews write nothing, dispatch nothing, start no attempt.
    expect(saves).not.toHaveBeenCalled();
    expect(b.disk()).toBe(before);
    expect(b.t.assignments).toHaveLength(97);
    expect(b.t.assignments.every(a => a.attempts.length === 0)).toBe(true);
    expect(b.sent).toHaveLength(1); // only the coordinator turn itself
    evidence('board97', {
        timingsMs: timings,
        responseBytes: sizes,
        roundPreview: roundPreview?.error ?? 'ok',
    });
});

// ---------------------------------------------------------------- timed revoke / clock

// Board-confirmed task council (PANEL → TABLE grant). The panel measures its window on the
// monotonic clock, but council_start only checks the grant against the wall clock.
async function councilAfterRollback() {
    const b = await fixture();
    const T0 = Date.now(),
        P0 = performance.now();
    let wall = T0,
        mono = P0;
    vi.spyOn(Date, 'now').mockImplementation(() => wall);
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    const limits: PanelLimits = {
        kind: 'council',
        minutes: 10,
        maxTokens: 3000,
        maxRounds: 1,
        islands: [b.first.id],
    };
    const review = (await b.board({ action: 'preview', task: b.task, revision: b.t.planRevision!, limits }))
        .review;
    await b.board({ action: 'start', task: b.task, review: review.id, confirmed: true });
    const g = b.svc().council.grants.grants[0];
    expect(g).toMatchObject({ task: b.task, uses: 1 });
    const ask = (requestId: string) => ({
        question: 'Compare the options',
        seats: [0, 1].map(() => ({ island: b.first.id, model: 'one', effort: 'high' })),
        rounds: 1,
        requestId,
    });
    // Eleven real minutes pass while the board page is not polling (window hidden or in the tray).
    wall = T0 + 11 * 60_000;
    mono = P0 + 11 * 60_000;
    b.quota();
    const expired = await call(b.ep, 'council_start', ask(uuid()));
    // The wall clock is then corrected backwards by six minutes (NTP, manual change, VM resume).
    wall = T0 + 5 * 60_000;
    b.quota();
    const afterRollback = await call(b.ep, 'council_start', ask(uuid()));
    const panel = await b.board({ action: 'status', task: b.task });
    return {
        expired,
        afterRollback,
        panel,
        grant: g,
        state: grantState(g, wall),
        councils: b.svc().council.items.length,
    };
}

test('timed revoke repro: an expired board council grant is refused on time, and the panel sees expiry on the monotonic clock', async () => {
    const r = await councilAfterRollback();
    expect(r.expired.started).toBe(false);
    expect(r.panel.active).toBeUndefined();
    expect(['expired', 'clock']).toContain(r.panel.decision?.state);
    evidence('council-rollback', {
        startedAfterRollback: r.afterRollback.started,
        councilsCreated: r.councils,
        panelDecision: r.panel.decision?.state,
        grantStateOnWallClock: r.state,
    });
});

test('P1-01: a wall-clock rollback must not revive an expired board-confirmed council grant', async () => {
    const r = await councilAfterRollback();
    expect(r.afterRollback.started).toBe(false);
    expect(r.councils).toBe(0);
});

test('board council grants do not survive a process restart; ordinary-chat grants are not reachable from the task panel', async () => {
    const b = await fixture();
    const limits: PanelLimits = {
        kind: 'council',
        minutes: 10,
        maxTokens: 3000,
        maxRounds: 1,
        islands: [b.first.id],
    };
    const review = (await b.board({ action: 'preview', task: b.task, revision: b.t.planRevision!, limits }))
        .review;
    await b.board({ action: 'start', task: b.task, review: review.id, confirmed: true });
    expect(grantState(b.svc().council.grants.grants[0], Date.now())).toBe('active');
    b.svc().close();
    s = undefined;
    const again = new Store(b.root);
    s = new Service(
        again,
        () => {},
        undefined,
        undefined,
        () => ({}),
    );
    s.authority.attachPanel();
    s.authority.resetPanel();
    expect(s.council.grants.grants.every(g => g.revokedAt !== undefined)).toBe(true);
    expect(s.council.items).toEqual([]);
});

// ---------------------------------------------------------------- save failure

async function epermRound() {
    const b = await fixture();
    answer(b.launch(), 'Predecessor result');
    await flush();
    b.svc().tasks.command({ op: 'action', task: b.task, assignment: b.a.id, action: 'pass', message: 'OK' });
    b.t.autoDispatch = true;
    b.db.save();
    const x = {
        task: b.task,
        revision: b.t.planRevision!,
        requestId: uuid(),
        assignments: [{ ...b.row('B'), dependsOn: [b.a.key] }],
    };
    const p = await call(b.ep, 'task_round_preview', x);
    const limits: PanelLimits = {
        kind: 'operations',
        maxTokens: 3000,
        maxRounds: 1,
        maxParallel: 1,
        minutes: 1,
        picks: [{ token: p.token }],
    };
    const review = (await b.board({ action: 'preview', task: b.task, revision: b.t.planRevision!, limits }))
        .review;
    await b.board({ action: 'start', task: b.task, review: review.id, confirmed: true });
    const sentBefore = b.sent.length,
        diskBefore = b.disk();
    const rename = fs.renameSync;
    let blocked = 0;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(to).endsWith('state.json')) {
            blocked++;
            throw Object.assign(Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        }
        return rename(from, to);
    });
    const request = { ...x, token: p.token };
    let first: any;
    try {
        first = await call(b.ep, 'execute_task_round', request);
    } catch (e) {
        first = { error: (e as Error).message };
    }
    const during = {
        blocked,
        rows: b.t.assignments.length,
        sends: b.sent.length - sentBefore,
        diskUnchanged: b.disk() === diskBefore,
        tmpKept: fs.readdirSync(b.root).filter(n => n.startsWith('state.json.') && n.endsWith('.tmp')).length,
        receipt: (() => {
            try {
                return b.svc().thread(b.co).taskRequests?.length ?? 0;
            } catch {
                return -1;
            }
        })(),
    };
    spy.mockRestore();
    let second: any;
    try {
        second = await call(b.ep, 'execute_task_round', request);
    } catch (e) {
        second = { error: (e as Error).message };
    }
    await flush();
    const after = {
        rows: b.t.assignments.length,
        sends: b.sent.length - sentBefore,
        attempts: b.t.assignments.slice(1).map(a => a.attempts.length),
    };
    evidence('eperm-round', { first, during, second: second?.error ?? { replay: second?.replay }, after });
    return { first, during, second, after };
}

test('persistent EPERM while executing a confirmed round: no row, attempt or provider send; release admits at most once', async () => {
    const r = await epermRound();
    expect(r.during.blocked).toBeGreaterThan(0);
    expect(r.first.error).toBeTruthy();
    expect(r.during.rows).toBe(1);
    expect(r.during.sends).toBe(0);
    expect(r.during.diskUnchanged).toBe(true);
    expect(r.during.tmpKept).toBeGreaterThan(0);
    // Whatever the retry answers, the round is admitted at most once and sent at most once.
    expect(r.after.rows).toBeLessThanOrEqual(2);
    expect(r.after.sends).toBeLessThanOrEqual(1);
    expect(r.after.attempts.every(n => n <= 1)).toBe(true);
});

test('P2-01: a storage failure while executing a confirmed round is reported as save_failed', async () => {
    const r = await epermRound();
    expect(r.first.error).toBe('save_failed');
});

// ---------------------------------------------------------------- desktop bridge stand-in

function bridge(env: NodeJS.ProcessEnv, lines: string[], wait = 4000) {
    return new Promise<{ code: number | null; out: string[] }>(resolve => {
        const child = spawn(process.execPath, [path.resolve('src/main/collab-stdio.cjs')], {
            env,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let buf = '';
        const out: string[] = [];
        const timer = setTimeout(() => child.kill(), wait);
        child.stdout.on('data', d => {
            buf += d.toString('utf8');
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                out.push(buf.slice(0, i));
                buf = buf.slice(i + 1);
            }
            if (out.length >= lines.filter(l => /"id"\s*:\s*\d/.test(l) || !l.startsWith('{')).length)
                child.stdin.end();
        });
        child.on('close', code => {
            clearTimeout(timer);
            resolve({ code, out });
        });
        for (const l of lines) child.stdin.write(l + '\n');
        if (!lines.length) child.stdin.end();
    });
}

test('desktop stdio bridge stand-in: forwards to the live endpoint only, refuses other hosts, never echoes the token', async () => {
    const b = await fixture();
    expect(b.ep.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const env = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        COOPLAND_MCP_URL: b.ep.url,
        COOPLAND_MCP_TOKEN: b.ep.token,
    };
    const r = await bridge(env, [
        JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-06-18' },
        }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'coopland_task_status', arguments: { task: b.task } },
        }),
        'not json',
    ]);
    const replies = r.out.map(l => JSON.parse(l));
    const byId = (id: unknown) => replies.find(x => x.id === id);
    expect(byId(1)?.result?.protocolVersion).toBe('2025-06-18');
    expect(byId(2)?.result?.tools?.length).toBeGreaterThan(20);
    expect(JSON.parse(byId(3).result.content[0].text).count).toBe(1);
    expect(byId(null)?.error?.code).toBe(-32603);
    expect(r.out.join('\n')).not.toContain(b.ep.token);
    // A stale or revoked token gets a JSON-RPC error, not a hang or a crash.
    const stale = await bridge({ ...env, COOPLAND_MCP_TOKEN: 'clmcp_stale' }, [
        JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
    ]);
    expect(JSON.parse(stale.out[0])).toMatchObject({ id: 9, error: { code: -32603 } });
    // Only the loopback /mcp URL is accepted.
    for (const url of [
        'http://localhost:1/mcp',
        'http://127.0.0.1:1/other',
        'https://127.0.0.1:1/mcp',
        'http://10.0.0.1:1/mcp',
    ]) {
        const bad = await bridge({ ...env, COOPLAND_MCP_URL: url }, []);
        expect(bad.code).toBe(1);
    }
    evidence('bridge', { replies: replies.length });
});

// ---------------------------------------------------------------- recovery / council chain + identity

test('council full chain over MCP: board grant → start → seats read-only, no MCP → result is advice only → handback writes nothing', async () => {
    const b = await fixture();
    const limits: PanelLimits = {
        kind: 'council',
        minutes: 10,
        maxTokens: 3000,
        maxRounds: 1,
        islands: [b.first.id, b.second.id],
    };
    const review = (await b.board({ action: 'preview', task: b.task, revision: b.t.planRevision!, limits }))
        .review;
    await b.board({ action: 'start', task: b.task, review: review.id, confirmed: true });
    const before = {
        tasks: b.svc().tasks.tasks.length,
        rows: b.t.assignments.length,
        events: b.svc().db.logs[b.co]?.length,
    };
    const req = {
        question: 'Compare the options',
        seats: [b.first, b.second].map(i => ({ island: i.id, model: 'one', effort: 'high' })),
        rounds: 1,
        requestId: uuid(),
    };
    const started = await call(b.ep, 'council_start', req);
    expect(started.started).toBe(true);
    // Identical resend returns the same council; a second council is not opened.
    expect(await call(b.ep, 'council_start', req)).toMatchObject({ council: started.council });
    const c = b.svc().council.items.find(x => x.id === started.council)!;
    const seats = c.entries.map(e => b.svc().db.state.threads.find(t => t.id === e.thread)!);
    // Cross-family seats: one Codex, one Claude; both read-only and without an MCP endpoint.
    expect(new Set(seats.map(t => b.svc().island(t.island).provider))).toEqual(new Set(['codex', 'claude']));
    for (const e of c.entries) {
        const r = b.svc().active.get(e.thread)!;
        expect(r.options.permission).toBe('read');
        expect(await r.getMcp?.()).toBeFalsy();
    }
    // A worker of the same task and another chat in the project cannot read this council.
    const other = (await b.start(b.svc().create(b.project, b.first.id, b.options))).ep;
    await expect(call(other, 'council_result', { council: started.council })).rejects.toThrow();
    for (const phase of ['draft', 'review']) {
        for (const e of c.entries.filter(e => e.step === phase))
            answer(b.svc().active.get(e.thread)!, 'Option ' + e.seat);
        await flush();
    }
    const result = await call(b.ep, 'council_result', { council: started.council });
    expect(result).toMatchObject({ approved: false });
    expect(JSON.stringify(result)).toMatch(/advice_only/);
    const handback = await call(b.ep, 'council_handback', {
        council: started.council,
        round: result.round,
        version: result.version,
    });
    expect(handback).toMatchObject({ written: false, approved: false, taskCreated: false });
    expect(b.svc().tasks.tasks.length).toBe(before.tasks);
    expect(b.t.assignments.length).toBe(before.rows);
    // The use is spent: a second, different council is refused.
    expect((await call(b.ep, 'council_start', { ...req, requestId: uuid() })).started).toBe(false);
});

// ---------------------------------------------------------------- render path / perf evidence

test('boot snapshot transport is lossless for adversarial journal rows', () => {
    const id = 'th-1';
    const rows: any[] = [
        { seq: 1, at: 10, threadId: id, turnId: 't1', kind: 'turn.started', data: {} },
        { seq: 2, at: 11, threadId: id, turnId: undefined, kind: 'activity', data: { label: 'x' } },
        { seq: 3, at: 12, threadId: id, kind: 'message.delta', data: { text: 'no turnId key' } },
        {
            seq: 4,
            at: 13,
            threadId: id,
            turnId: 't1',
            kind: 'message.done',
            data: { text: 'f' },
            folded: [2, 11],
            foldedCount: 1,
        },
        { seq: 5, at: 14, threadId: 'other', turnId: 't1', kind: 'usage', data: { input: 1 } },
        { seq: '6', at: 15, threadId: id, turnId: 't1', kind: 'usage', data: {} },
        { seq: 7, at: 16, threadId: id, turnId: 't1', kind: 'tool.done', data: [1, 2] },
        { seq: 8, at: 17, threadId: id, turnId: 't1', kind: 'error', data: null },
        { seq: 9, at: 18, threadId: id, turnId: 't1', kind: 7, data: {} },
        {
            seq: NaN,
            at: 19,
            threadId: id,
            turnId: 't1',
            kind: 'turn.ended',
            data: { status: 'completed', nested: { a: [undefined, null] } },
        },
    ];
    const snap = { logs: { [id]: rows, empty: [] }, state: { threads: [] } } as unknown as Snapshot;
    const wire = structuredClone(packSnapshot(structuredClone(snap)));
    const back = unpackSnapshot(wire);
    expect(back.logs[id]).toHaveLength(rows.length);
    back.logs[id].forEach((e: any, i: number) => {
        expect(e).toStrictEqual(rows[i]);
        expect(Object.hasOwn(e, 'turnId')).toBe(Object.hasOwn(rows[i], 'turnId'));
    });
    expect(back.logs.empty).toEqual([]);
});

test('save path cost evidence: full state.json write, fsync and read-back per save on a 97-row board with 1,000 chats', async () => {
    const b = await fixture(97);
    const proto = b.svc().db.state.threads.find(t => t.id === b.co)!;
    for (let i = 0; i < 1000; i++)
        b.db.state.threads.push({
            ...structuredClone(proto),
            id: uuid(),
            title: 'chat ' + i,
            task: undefined,
        });
    b.db.save();
    const bytes = fs.statSync(path.join(b.root, 'state.json')).size;
    const reads = vi.spyOn(fs, 'readFileSync');
    const fsyncs = vi.spyOn(fs, 'fsyncSync');
    const samples: number[] = [];
    for (let i = 0; i < 15; i++) {
        b.db.state.threads[1].title = 'chat ' + i;
        const t0 = performance.now();
        b.db.save();
        samples.push(performance.now() - t0);
    }
    const sorted = [...samples].sort((x, y) => x - y);
    const readBack = reads.mock.calls.filter(c => String(c[0]).endsWith('state.json')).length;
    // How many full-state commits one ordinary fake turn causes.
    reads.mockClear();
    const saves = vi.spyOn(b.db, 'save');
    const chat = b.svc().create(b.project, b.first.id, b.options);
    await b.svc().interactive(chat, 'Hello', b.options);
    const r = b.svc().active.get(chat)!;
    for (let i = 0; i < 40; i++) r.n.emit('message.delta', { id: 'm', role: 'assistant', text: 'x' });
    answer(r);
    await flush();
    evidence('save-cost', {
        stateBytes: bytes,
        saveMsMedian: Math.round(sorted[7] * 10) / 10,
        saveMsMax: Math.round(sorted.at(-1)! * 10) / 10,
        fsyncPerSave: fsyncs.mock.calls.length / 15,
        stateReadBackPerSave: readBack / 15,
        savesPerShortTurn: saves.mock.calls.length,
    });
    // Evidence only: no assertion pins SAVE's read-back or fsync policy. Each save must still land.
    expect(samples).toHaveLength(15);
    expect(JSON.parse(fs.readFileSync(path.join(b.root, 'state.json'), 'utf8')).threads[1].title).toBe(
        'chat 14',
    );
});
