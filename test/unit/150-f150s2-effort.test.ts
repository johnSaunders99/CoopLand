import fs from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { agyModels } from '../../src/main/model-probe';
import { catalogLifetime } from '../../src/shared/agents';
import { tr } from '../../src/shared/i18n';
import type { Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

const model = 'gemini-4-neon';
const effort = 'xhigh';
const options = { model, effort, permission: 'ask' as const };
const idle = { async send() {}, async stop() {}, close() {} };
const wait = (ready: () => unknown) =>
    vi.waitFor(() => expect(ready()).toBeTruthy(), { interval: 15, timeout: 5000 });
let service: Service;
afterEach(() => {
    service?.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

// Reopen an island with two independent files, including the old session that
// used to overwrite a new CLI matrix. The worker already has an ACP session ID.
async function setup(scenario = 'agy-worker', paired = true) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/f150-effort-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', scenario);
    const db = new Store(root);
    const [native, caller] = db.settings.islands;
    const i = {
        ...native,
        id: uuid(),
        name: 'Antigravity',
        provider: 'acp' as const,
        preset: 'antigravity',
        args: ['acp'],
        model,
    };
    db.settings.checkpoints.enabled = false;
    db.settings.islands.push(i);
    db.settings.collab = {
        enabled: true,
        autoResume: false,
        nested: false,
        maxWorkers: 3,
        pairs: paired ? [caller.id + '>' + i.id] : [],
    };
    db.configure(db.settings);
    const project = uuid();
    const parent = uuid();
    const sid = uuid();
    const child = uuid();
    db.state.projects.push({ id: project, path: root, name: 'fixture' });
    db.state.threads.push(
        {
            id: parent,
            island: caller.id,
            project,
            title: 'Parent',
            options: { model: '', effort: '', permission: 'ask' },
        },
        {
            id: child,
            island: i.id,
            project,
            title: 'Worker',
            remote: sid,
            options: { ...options },
            workerAccess: 'ask',
            delegatedFrom: { thread: parent, turn: uuid(), depth: 1 },
        },
    );
    db.save();
    const at = Date.now() - catalogLifetime - 1;
    const row = {
        agentId: i.preset,
        model,
        default: true,
        efforts: ['high', effort],
        capabilities: { effort: { source: 'acp-combinations', state: 'available', at } },
    };
    const seed = (folder: string, key: string, value: unknown) => {
        fs.mkdirSync(path.join(root, folder), { recursive: true });
        fs.writeFileSync(path.join(root, folder, key + '.json'), JSON.stringify(value));
    };
    seed('models', i.id, { at, list: [row] });
    seed('acp', i.id, { version: '1.5.25', defaults: { model }, modes: [], models: [row] });
    seed('fixture-sessions', 'acp-' + sid, { turn: 1 });
    const s = (service = new Service(new Store(root), () => {}));
    const t = s.thread(child);
    s.pool.set(parent, idle);
    s.send(parent, 'delegate', s.thread(parent).options);
    const ep = await s.collab.endpoint(parent)!;
    function call(name: string, args: object = {}): Promise<any> {
        return new Promise((resolve, reject) => {
            const req = request(
                ep.url,
                { method: 'POST', headers: { Authorization: 'Bearer ' + ep.token } },
                res => {
                    let body = '';
                    res.on('data', chunk => (body += chunk));
                    res.on('end', () => {
                        const result = JSON.parse(body).result;
                        const text = result.content[0].text;
                        resolve(result.isError ? { error: text } : JSON.parse(text));
                    });
                },
            );
            req.on('error', reject);
            req.end(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'coopland_' + name, arguments: args },
                }),
            );
        });
    }
    const file = path.join(root, 'agy-worker.jsonl');
    const events = (method?: string): any[] =>
        fs.existsSync(file)
            ? fs
                  .readFileSync(file, 'utf8')
                  .trim()
                  .split('\n')
                  .map(line => JSON.parse(line))
                  .filter(e => !method || e.method === method)
            : [];
    const send = (prompt = 'continue') => call('send_worker', { worker: child, prompt });
    const start = (prompt = 'new') => call('start_worker', { island: i.id, model, effort, prompt });
    const done = (worker: Thread) => wait(() => !s.active.has(worker.id));
    const list = async () => (await call('list_islands')).find((x: any) => x.id === i.id);
    return { s, i, t, parent, sid, child, call, list, send, start, events, done };
}

test('F04: first MCP send rechecks an expired AGY matrix and resumes the same worker exactly once', async () => {
    const { s, t, i, sid, send, list, events, done } = await setup();
    expect(await list()).toMatchObject({ modelAvailable: true, effortState: 'stale', efforts: [] });
    expect(events()).toEqual([]);
    expect(await send()).toMatchObject({ worker: t.id, status: 'running' });
    await done(t);
    expect(s.limits.last(t)?.data.status).toBe('completed');
    expect(events().map(e => e.method)).toEqual([
        'models',
        'initialize',
        'session/resume',
        'session/set_config_option',
        'session/prompt',
    ]);
    expect(events('session/set_config_option')[0]).toMatchObject({
        sid,
        configId: 'thought_level',
        value: effort,
    });
    expect(events('session/prompt')[0]).toMatchObject({ sid, model, effort, prompt: 'continue' });
    expect(await list()).toMatchObject({ effortState: 'available', efforts: ['high', effort] });
    expect(s.models[i.id].find(m => m.model === model)?.capabilities?.effort?.source).toBe('agy-models');
});

test('F04: concurrent starts and one existing worker share a probe; duplicate intent still launches once', async () => {
    const { s, t, send, start, events, done } = await setup();
    const [fresh, duplicate, old] = await Promise.all([start(), start(), send()]);
    expect(fresh.worker).toBeTruthy();
    expect(duplicate).toEqual(fresh);
    expect(old.worker).toBe(t.id);
    await Promise.all([done(t), done(s.thread(fresh.worker))]);
    expect(s.db.delegations).toHaveLength(1);
    expect(events('models')).toHaveLength(1);
    expect(events('usage')).toEqual([]);
    expect(events('session/new')).toHaveLength(1);
    expect(
        events('session/prompt')
            .map(e => [e.prompt, e.model, e.effort])
            .sort(),
    ).toEqual([
        ['continue', model, effort],
        ['new', model, effort],
    ]);
});

test.each(['fail', 'removed', 'high'])(
    'F04: recheck %s never borrows old or other model levels',
    async kind => {
        const { s, t, send, start, events, list } = await setup('agy-worker-' + kind);
        const reply = await send();
        expect(reply.error).toBeTruthy();
        if (kind === 'fail') {
            expect(reply.error).toBe(tr('models.empty'));
            expect(await list()).toMatchObject({ effortState: 'failed', efforts: [] });
        } else {
            const target = await list();
            if (kind === 'removed') expect(target.models.some((m: any) => m.model === model)).toBe(false);
            else expect(target.efforts).toEqual(['high']);
            expect((await start()).error).toBeTruthy();
        }
        expect(events()).toEqual([{ method: 'models' }]);
        expect(t.options).toMatchObject(options);
        expect(s.db.delegations).toHaveLength(0);
    },
);

test('F04: a successful setter with a different live readback never receives a prompt', async () => {
    const { s, t, send, events, done } = await setup('agy-worker-mismatch');
    expect((await send()).worker).toBe(t.id);
    await done(t);
    expect(s.limits.last(t)?.data.status).toBe('failed');
    expect(events('session/set_config_option')).toHaveLength(1);
    expect(events('session/prompt')).toEqual([]);
    expect(t.options.effort).toBe(effort);
});

test.each([true, false])(
    'F04: an owned live menu wins over stale island data (offers xhigh: %s)',
    async offered => {
        const { s, i, t, send, events, done } = await setup(offered ? 'agy-worker' : 'agy-worker-narrow');
        s.send(t.id, 'open', { ...options, effort: '' });
        await done(t);
        t.options.effort = effort;
        s.modelStatus[i.id].at = Date.now() - catalogLifetime;
        const result = await send();
        if (offered) expect(result.worker).toBe(t.id);
        else expect(result.error).toBeTruthy();
        await done(t);
        expect(events('models')).toEqual([]);
        expect(events('session/prompt').map(e => e.effort)).toEqual(offered ? ['high', effort] : ['high']);
    },
);

test('F04: a busy worker defers recheck until dequeue; a recovered queue is not dispatched twice', async () => {
    const { s, t, i, send, events, done } = await setup();
    s.pool.set(i.id, idle);
    s.hooks.models(i.id, agyModels(model + '-xhigh\tNeon'));
    s.send(t.id, 'busy', t.options);
    s.modelStatus[i.id].at = Date.now() - catalogLifetime;
    await send('queued');
    expect(t.workerQueue).toEqual(['queued']);
    expect(events()).toEqual([]);
    s.pool.delete(i.id);
    s.active.get(t.id)!.n.end('completed');
    s.collab.recover();
    await wait(() => events('session/prompt').length);
    await done(t);
    expect(events('models')).toHaveLength(1);
    expect(events('session/prompt')).toMatchObject([{ model, effort, prompt: 'queued' }]);
    expect(t.workerQueue).toEqual([]);
});

test('F04: rechecking a new worker does not replace approval; rejection sends nothing', async () => {
    const { s, parent, start, events } = await setup('agy-worker', false);
    const pending = start();
    const run = s.active.get(parent)!;
    await wait(() => run.approvals.size);
    expect(events()).toEqual([{ method: 'models' }]);
    s.decide(parent, [...run.approvals.keys()][0], 'deny');
    expect((await pending).error).toContain('user_denied');
    expect(events()).toEqual([{ method: 'models' }]);
});

test('F04: unpinned starts and read-only parents never probe a stale AGY catalog', async () => {
    const { s, i, parent, call, start, events, done } = await setup();
    const result = await call('start_worker', { island: i.id, model, prompt: 'defaults' });
    expect(result.worker).toBeTruthy();
    await done(s.thread(result.worker));
    s.active.get(parent)!.options.permission = 'read';
    s.modelStatus[i.id].at = Date.now() - catalogLifetime;
    expect((await start()).error).toBeTruthy();
    expect(events('models')).toEqual([]);
    expect(events('session/prompt')).toMatchObject([{ model, effort: 'high', prompt: 'defaults' }]);
});

test('F04: an aged list can predate the requested model; only the new exact ID admits it', async () => {
    const { s, i, t, send, start, events, done } = await setup();
    s.models[i.id][0].model = 'gemini-4-carbon';
    const [continued, created] = await Promise.all([send(), start()]);
    expect(continued.worker).toBe(t.id);
    expect(created.worker).toBeTruthy();
    await Promise.all([done(t), done(s.thread(created.worker))]);
    expect(events('models')).toHaveLength(1);
    expect(events('session/prompt')).toMatchObject([
        { model, effort },
        { model, effort },
    ]);
});

test('F04: a fresh file time and a label saying XHigh cannot replace per-model evidence', async () => {
    const { s, i, send, events } = await setup('agy-worker-unreported');
    s.modelStatus[i.id].at = Date.now();
    expect((await send()).error).toBe(tr('provider.acpEffort', { value: effort }));
    expect(events()).toEqual([{ method: 'models' }]);
});

test('F04: another thread offering xhigh cannot override the CLI denial', async () => {
    const { s, i, send, events } = await setup('agy-worker-high');
    s.hooks.models(i.id, [
        {
            ...s.models[i.id][0],
            capabilities: { effort: { source: 'acp-config', state: 'available', at: Date.now() } },
        },
    ]);
    expect((await send()).error).toBe(tr('relay.selectedModelDoesNotSupportThisEffort'));
    expect(events()).toEqual([{ method: 'models' }]);
});

test('F04: a long-idle live session uses a fresh CLI preflight and its own ACP setter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { s, t, sid, send, events, done } = await setup();
    s.send(t.id, 'open', { ...options, effort: '' });
    await done(t);
    t.options.effort = effort;
    vi.setSystemTime(Date.now() + catalogLifetime + 1);
    expect((await send()).worker).toBe(t.id);
    await done(t);
    expect(events('models')).toHaveLength(1);
    expect(events('session/set_config_option')).toMatchObject([{ sid, value: effort }]);
    expect(events('session/prompt')).toMatchObject([
        { sid, effort: 'high' },
        { sid, effort },
    ]);
});

test.each(['stop', 'relay', 'parent', 'access'])('F04: %s during recheck cancels admission', async action => {
    const { s, t, parent, send, call, events } = await setup();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => (release = resolve));
    const refresh = s.refreshModels.bind(s);
    vi.spyOn(s, 'refreshModels').mockImplementationOnce(async (...args) => {
        await refresh(...args);
        await barrier;
    });
    const pending = send();
    try {
        await wait(() => events('models').length);
        if (action === 'stop') await call('stop_worker', { worker: t.id });
        if (action === 'relay') t.relayTo = uuid();
        if (action === 'parent') s.active.get(parent)!.n.end('interrupted');
        if (action === 'access') s.active.get(parent)!.options.permission = 'read';
    } finally {
        release();
    }
    expect((await pending).error).toBeTruthy();
    expect(events()).toEqual([{ method: 'models' }]);
    expect(s.active.has(t.id)).toBe(false);
});

test.each(['fail', 'high'])(
    'F04: queue keeps a blocked instruction with one actionable notice (%s)',
    async kind => {
        const { s, t, call, events } = await setup('agy-worker-' + kind);
        t.workerQueue = ['queued instruction'];
        s.db.save();
        const notices = () => s.monitor.box.items.filter(n => n.thread === t.id && n.state === 'open');
        s.collab.recover();
        s.collab.recover();
        await wait(() => notices().length);
        const reason = kind === 'fail' ? 'models.empty' : 'relay.selectedModelDoesNotSupportThisEffort';
        expect(notices()).toMatchObject([{ kind: 'failed', detail: tr('flow.queued') + ' · ' + tr(reason) }]);
        expect(t.workerQueue).toEqual(['queued instruction']);
        expect(events()).toEqual([{ method: 'models' }]);
        await call('stop_worker', { worker: t.id });
        expect(t.workerQueue).toBeUndefined();
        expect(notices()).toEqual([]);
    },
);
