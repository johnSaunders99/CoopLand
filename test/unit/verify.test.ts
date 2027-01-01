import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { tools, type Endpoint } from '../../src/main/collab-mcp';
import { verifyReport } from '../../src/main/verify';
import { current, fresh, status } from '../../src/shared/tasks';
import { OUTPUT_CHARS, plainOutput, validVerify, type Verification } from '../../src/shared/verify';
import { view } from '../../src/renderer/view';
import { tempDir } from '../fixtures/temp-dir';

// 24b: the project verification command. Every command here is a small local script, never a model.
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const until = async (f: () => unknown, ms = 30000) => {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > ms) throw Error('timeout: ' + f);
        await new Promise(r => setTimeout(r, 15));
    }
};
const post = (e: Endpoint, body: unknown) =>
    new Promise<any>((resolve, reject) => {
        const q = request(e.url, { method: 'POST', headers: { Authorization: 'Bearer ' + e.token } }, r => {
            let data = '';
            r.on('data', b => (data += b));
            r.on('end', () => resolve(data ? JSON.parse(data) : null));
        });
        q.on('error', reject);
        q.end(JSON.stringify(body));
    });
// A script in the project folder, so the commands need no shell quoting on Windows or macOS.
const fixture = `const [mode,n]=process.argv.slice(2);
if(mode==='pass'){console.log('all good');process.exit(0)}
if(mode==='fail'){console.log('running 2 tests');console.error('\\x1b[31mFAIL\\x1b[0m src/a.test.ts > adds');process.exit(3)}
if(mode==='slow'){setTimeout(()=>{console.log('slow done');process.exit(0)},Number(n)||10000)}
if(mode==='long'){process.stdout.write('x'.repeat(9000)+'END',()=>process.exit(1))}`;
function setup(minute = '60000') {
    vi.stubEnv('COOPLAND_MINUTE_MS', minute);
    vi.stubEnv('COOPLAND_COLLAB_DELAY', '300');
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const root = tempDir(path.resolve('.cache/test/verify-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, 'check.cjs'), fixture);
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    taskCatalog(s);
    services.push(s);
    const project = s.project(cwd),
        set = (mode: string, timeoutMin = 10) =>
            s.verifier.configure(project, { command: 'node check.cjs ' + mode, timeoutMin });
    return { s, db, root, project, set };
}
const rows = (s: Service, t: string) => (s.db.logs[t] ?? []).filter(e => e.kind === 'verify');
const final = (s: Service, t: string) =>
    rows(s, t)
        .map(e => e.data as Verification)
        .filter(v => v.status !== 'queued' && v.status !== 'running');

test('24b: only one line and 1–240 minutes are accepted, clearing removes it, and no agent tool can change it', () => {
    const { s, db, project, set } = setup();
    for (const bad of [
        { command: 'a\nb', timeoutMin: 10 },
        { command: ' npm test', timeoutMin: 10 },
        { command: '', timeoutMin: 10 },
        { command: 'npm test', timeoutMin: 0 },
        { command: 'npm test', timeoutMin: 241 },
        { command: 'npm test', timeoutMin: 1.5 },
        { command: 'npm test', timeoutMin: 10, extra: 1 },
    ])
        expect(() => s.verifier.configure(project, bad as never)).toThrow();
    set('pass', 5);
    expect(db.state.projects[0].verify).toEqual({ command: 'node check.cjs pass', timeoutMin: 5 });
    s.verifier.configure(project, null);
    expect(db.state.projects[0].verify).toBeUndefined();
    expect(validVerify({ command: 'npm test', timeoutMin: 10 })).toBe(true);
    // A requirements description can mention verification. No tool may expose a configuration field.
    expect(
        tools.some(t =>
            /verif/i.test(
                t.name +
                    JSON.stringify(t.inputSchema, (k, v) =>
                        k === 'description' &&
                        typeof v === 'string' &&
                        v.startsWith('Required capabilities, not permissions:')
                            ? undefined
                            : v,
                    ),
            ),
        ),
    ).toBe(false);
    expect(plainOutput('\x1b[31mred\x1b[0m\r\nnext')).toBe('red\nnext');
});

test('24b: the Verify button records a pass, a failure with its exit code and plain output, and the last 4000 characters', async () => {
    const { s, db, project, set } = setup(),
        t = s.thread(s.create(project, db.settings.islands[0].id));
    expect(() => s.verifier.manual(t.id)).toThrow();
    set('pass');
    s.verifier.manual(t.id);
    expect(() => s.verifier.manual(t.id)).toThrow();
    expect(s.index().verifying).toHaveLength(1);
    await until(() => final(s, t.id).length === 1);
    expect(final(s, t.id)[0]).toMatchObject({
        status: 'passed',
        exitCode: 0,
        command: 'node check.cjs pass',
    });
    expect(final(s, t.id)[0].output).toContain('all good');
    expect(final(s, t.id)[0].auto).toBeUndefined();
    expect(s.index().verifying).toEqual([]);
    set('fail');
    s.verifier.manual(t.id);
    await until(() => final(s, t.id).length === 2);
    const failed = final(s, t.id)[1];
    expect(failed).toMatchObject({ status: 'failed', exitCode: 3 });
    expect(failed.output).toContain('FAIL src/a.test.ts > adds');
    expect(failed.output).not.toContain('\x1b');
    set('long');
    s.verifier.manual(t.id);
    await until(() => final(s, t.id).length === 3);
    expect(final(s, t.id)[2].output).toHaveLength(OUTPUT_CHARS);
    expect(final(s, t.id)[2].output!.endsWith('END')).toBe(true);
    // Each verification's states share one id, so the conversation shows one row each.
    expect(
        view(s.db.logs[t.id])
            .cards.filter(c => c.kind === 'verify')
            .map(c => c.d.status),
    ).toEqual(['passed', 'failed', 'failed']);
});

test('verification queue: a single completed run releases its folder', async () => {
    const { s, db, project, set } = setup(),
        t = s.thread(s.create(project, db.settings.islands[0].id));
    set('pass');
    expect(await s.verifier.run(t, undefined, false)).toMatchObject({ status: 'passed' });
    expect(s.verifier['queues'].size).toBe(0);
});

test('verification queue: same-folder runs wait their turn and only the last releases the folder', async () => {
    const { s, db, project, set } = setup(),
        t = s.thread(s.create(project, db.settings.islands[0].id));
    set('pass');
    const first = s.verifier.run(t, undefined, false),
        second = s.verifier.run(t, undefined, false);
    await first;
    expect(s.verifier['queues'].has(project)).toBe(true);
    await second;
    expect(rows(s, t.id).map(e => e.data.status)).toEqual([
        'queued',
        'queued',
        'running',
        'passed',
        'running',
        'passed',
    ]);
    expect(s.verifier['queues'].size).toBe(0);
});

test('24b: one verification per project at a time across islands', async () => {
    const { s, db, project, set } = setup(),
        [codex, claude] = db.settings.islands;
    const a = s.thread(s.create(project, codex.id)),
        b = s.thread(s.create(project, claude.id));
    set('slow 300');
    s.verifier.manual(a.id);
    // This must pass even when the command alone exceeds the old 1 s fixture
    // budget. The project queue is being tested, not shell startup speed.
    set('slow 1200');
    s.verifier.manual(b.id);
    await until(() => final(s, a.id).length && final(s, b.id).length);
    for (const [thread, command] of [
        [a.id, 'node check.cjs slow 300'],
        [b.id, 'node check.cjs slow 1200'],
    ]) {
        expect(rows(s, thread).map(e => e.data.status)).toEqual(['queued', 'running', 'passed']);
        expect(final(s, thread)[0]).toMatchObject({ command, status: 'passed', exitCode: 0 });
    }
    expect(rows(s, b.id).find(e => e.data.status === 'running')!.at).toBeGreaterThanOrEqual(
        rows(s, a.id).at(-1)!.at,
    );
});

test('24b: a command over its time limit is stopped and releases the project', async () => {
    // Only this negative case needs the fake clock: one minute is 100 ms.
    const { s, db, project, set } = setup('100'),
        thread = s.thread(s.create(project, db.settings.islands[0].id));
    set('slow 20000', 1);
    s.verifier.manual(thread.id);
    await until(() => final(s, thread.id).length === 1);
    const [result] = final(s, thread.id);
    expect(result).toMatchObject({ status: 'timeout', timeoutMin: 1 });
    expect(result.ms!).toBeLessThan(10000);
    expect(result.output).not.toContain('slow done');
    expect(s.verifier.live.size).toBe(0);
    expect(s.verifier['queues'].size).toBe(0);
});

test('24b: a completed worker is verified before its report; a failure says so with the output, and wait_worker waits for it', async () => {
    const { s, db, project, set } = setup(),
        [codex] = db.settings.islands,
        p = s.thread(s.create(project, codex.id));
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} } as never);
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [codex.id + '>' + codex.id] } });
    s.send(p.id, 'Plan', p.options);
    const e = (await s.collab.endpoint(p.id))!,
        call = async (name: string, a: unknown) =>
            JSON.parse(
                (
                    await post(e, {
                        jsonrpc: '2.0',
                        id: 1,
                        method: 'tools/call',
                        params: { name: 'coopland_' + name, arguments: a },
                    })
                ).result.content[0].text,
            );
    set('fail');
    const { worker } = await call('start_worker', { island: codex.id, prompt: 'Fix it' }),
        w = s.thread(worker);
    s.active.get(worker)!.n.emit('message.done', { role: 'assistant', id: 'x', text: 'fixed it' });
    s.active.get(worker)!.n.end('completed');
    expect((await call('worker_status', { worker })).status).toBe('verifying');
    expect(p.workerReports ?? []).toHaveLength(0);
    await until(() => (p.workerReports ?? []).length === 1);
    const v = final(s, worker)[0],
        report = p.workerReports![0];
    expect(v).toMatchObject({ status: 'failed', exitCode: 3, auto: true });
    expect(typeof report !== 'string' && report.text).toContain(verifyReport(v));
    expect(verifyReport(v)).toContain('FAIL src/a.test.ts > adds');
    expect(s.work(p.id).find(x => x.worker === worker)?.verify).toEqual({ status: 'failed', exitCode: 3 });
    expect((await call('worker_status', { worker })).verification).toMatchObject({
        status: 'failed',
        exitCode: 3,
    });
    // A second worker: wait_worker returns only after its verification, with the result.
    set('slow 600');
    const second = (await call('start_worker', { island: codex.id, prompt: 'Again' })).worker;
    s.active.get(second)!.n.end('completed');
    const waited = await call('wait_worker', { worker: second, seconds: 30 });
    expect(waited.status).toBe('completed');
    expect(waited.stillRunning).toBeUndefined();
    expect(waited.verification).toMatchObject({ status: 'passed', exitCode: 0 });
    // A stopped or failed turn is not verified.
    const third = (await call('start_worker', { island: codex.id, prompt: 'Stop' })).worker;
    s.active.get(third)!.n.end('interrupted');
    await new Promise(r => setTimeout(r, 200));
    expect(rows(s, third)).toHaveLength(0);
    expect(w.workerEndedTurn).toBeTruthy();
});

test('24b: an assignment is not done until verification passes; a failure marks it failed; a restart runs an unfinished one again', async () => {
    const { s, db, root, project, set } = setup(),
        island = db.settings.islands[0].id;
    set('fail');
    const key = s.tasks.command({
            op: 'create',
            title: 'T',
            goal: 'G',
            project,
            island: db.settings.islands[1].id,
        }) as string,
        t = s.tasks.task(key);
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [{ ...fresh(island, 'A'), title: 'A', brief: '[[fake:plain]]' }],
    });
    s.tasks.command({ op: 'approve', task: t.id });
    const a = t.assignments[0];
    await until(() => status(t, a) === 'failed');
    const r = current(a)!;
    expect(rows(s, r.thread).map(e => e.data.status)).toEqual(['queued', 'running', 'failed']);
    expect(r.verify).toMatchObject({ status: 'failed', exitCode: 3, auto: true });
    expect(r.errorMsg?.code).toBe('verify.attemptFailed');
    expect(s.tasks.result(t, a, true)).toContain('FAIL src/a.test.ts > adds');
    set('pass');
    s.tasks.command({
        op: 'action',
        task: t.id,
        assignment: a.id,
        action: 'continue',
        message: '[[fake:plain]]',
    });
    await until(() => status(t, a) === 'done');
    expect(current(a)!.verify?.status).toBe('passed');
    // Closed while a completed turn was still being verified: the next start runs it again.
    current(a)!.verify = { ...current(a)!.verify!, status: 'running' };
    db.save();
    s.close();
    services.splice(services.indexOf(s), 1);
    const again = new Service(new Store(root), () => {});
    services.push(again);
    const t2 = again.tasks.task(key),
        a2 = t2.assignments[0];
    expect(status(t2, a2)).toBe('verifying');
    await until(() => current(a2)!.verify?.status === 'passed');
    expect(status(t2, a2)).toBe('done');
});
