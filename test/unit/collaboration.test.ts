import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkCard } from '../../src/renderer/work';
import { acpEffort } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import {
    McpServer,
    tools,
    validate,
    firstObject,
    claudeMcp,
    codexMcp,
    codexThreadConfig,
    claudeWorkerEnv,
    acpMcp,
    type Endpoint,
} from '../../src/main/collab-mcp';
import { command } from '../../src/main/providers/wire';
import { defaults } from '../../src/main/store';
import { history, aggregate } from '../../src/shared/history';
import { tokenSum } from '../../src/shared/ledger';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { workerPermission } from '../../src/main/collaboration';
import { delegationAccess } from '../../src/shared/collab';
import { workflowTargets } from '../../src/renderer/collaboration';
import { workRecipients, supportsReadonly } from '../../src/shared/collab';
import { tempDir } from '../fixtures/temp-dir';
import type { Thread } from '../../src/shared/types';
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});
const until = async (f: () => unknown) => {
    for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 15));
    expect(!!f()).toBe(true);
};
const post = (e: Endpoint, body: any, headers: Record<string, string> = {}, method = 'POST') =>
    new Promise<{
        code: number;
        body: any;
    }>((resolve, reject) => {
        const q = request(
            e.url,
            { method, headers: { Authorization: 'Bearer ' + e.token, ...headers } },
            r => {
                let data = '';
                r.on('data', b => (data += b));
                r.on('end', () => resolve({ code: r.statusCode!, body: data ? JSON.parse(data) : null }));
            },
        );
        q.on('error', reject);
        q.end(JSON.stringify(body));
    });
const args = (name: string, args: any = {}) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'coopland_' + name, arguments: args },
});
const text = (name: string, args: any = {}) => '[[coop-tool]] ' + JSON.stringify({ name, args });
function setup() {
    vi.stubEnv('COOPLAND_COLLAB_DELAY', '300');
    const root = tempDir(path.resolve('.cache/test/collab-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root),
        s = new Service(db, () => {});
    services.push(s);
    db.settings.checkpoints.enabled = false;
    const project = s.project(root),
        [codex, claude] = db.settings.islands,
        acp = { ...codex, id: uuid(), provider: 'acp' as const, name: 'ACP', args: ['acp'] };
    s.settings({ ...db.settings, islands: [codex, claude, acp] });
    return { s, db, project, codex, claude, acp, root };
}
const reply = (s: Service, t: Thread) =>
    s.db.logs[t.id]
        ?.slice()
        .reverse()
        .find(e => e.kind === 'message.done' && e.data.role === 'assistant')?.data.text;
test('draft discussion cannot delegate through an already approved worker pair', async () => {
    const { s, db, project, claude, codex } = setup();
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, enabled: true, pairs: [claude.id + '>' + codex.id] },
    });
    const task = s.tasks.command({
        op: 'create',
        title: 'Plan',
        goal: 'Discuss',
        project,
        island: claude.id,
    }) as string;
    const id = s.tasks.command({ op: 'discuss', task }) as string;
    s.pool.set(id, { async send() {}, async stop() {}, close() {} });
    await s.interactive(id, 'Discuss', s.thread(id).options);
    const endpoint = await s.collab.endpoint(id)!;
    const result = (await post(endpoint, args('start_worker', { island: codex.id, prompt: 'work' }))).body
        .result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Approve the task');
    expect(db.state.threads).toHaveLength(1);
    s.active.get(id)!.n.end('completed');
});
test('loopback transport rejects forged identities, Origin (even empty), Host and GET; revoke one conversation', async () => {
    const m = new McpServer(
        () => tools,
        async id => id,
    );
    try {
        const e = await m.endpoint('a'),
            b = await m.endpoint('b');
        expect(e.token).not.toBe(b.token);
        const req = args('list_workers');
        for (const headers of [
            { Authorization: '' },
            { Authorization: 'Bearer wrong' },
            { Origin: '' },
            { Origin: 'null' },
            { Host: 'localhost' },
        ])
            expect((await post(e, req, headers as unknown as Record<string, string>)).code).toBe(403);
        expect((await post(e, req, {}, 'GET')).code).toBe(405);
        expect((await post(e, { jsonrpc: '2.0', method: 'notifications/initialized' })).code).toBe(202);
        expect(
            (await post(e, { id: 1, jsonrpc: '2.0', method: 'initialize' })).body.result.capabilities.tools,
        ).toEqual({});
        expect((await post(e, req)).body.result.content[0].text).toBe('"a"');
        m.forget('a');
        expect((await post(e, req)).code).toBe(403);
        expect((await post(b, req)).code).toBe(200);
    } finally {
        m.close();
    }
});
test('all registered schemas reject unknown keys, missing fields and out-of-range values; first JSON object handles fences and nested strings', () => {
    const expected = [
        'list_islands',
        'start_worker',
        'send_worker',
        'worker_status',
        'wait_worker',
        'worker_result',
        'stop_worker',
        'list_workers',
        'read_source',
        'list_tasks',
        'task_status',
        'task_health',
        'task_deliverables',
        'task_recovery_preview',
        'desktop_status',
        'create_task_draft',
        'update_task_draft',
        'submit_task_draft',
        'append_task_round',
        'update_assignment',
        'request_scope',
    ].map(name => 'coopland_' + name);
    expect(tools.map(t => t.name).sort()).toEqual(expected.sort());
    for (const t of tools) {
        expect(() => validate(t.name, { extra: 1 })).toThrow();
        if (t.inputSchema.required.length) expect(() => validate(t.name, {})).toThrow();
    }
    for (const [name, a] of [
        ['start_worker', { island: 'i', prompt: ' ', access: 'full' }],
        ['wait_worker', { worker: 'id', seconds: 51 }],
        ['worker_result', { worker: 'id', json: 1 }],
        ['send_worker', { worker: 'id', prompt: 'p', behavior: 'overwrite' }],
    ] as const)
        expect(() => validate('coopland_' + name, a)).toThrow();
    expect(firstObject('text ```json\n{"a":{"s":"escaped \\\" }"}}\n```{}')).toEqual({
        a: { s: 'escaped " }' },
    });
    expect(firstObject('plain')).toBeUndefined();
});
test('Codex workers keep the user memory unless the island turns it off; other threads always keep it', () => {
    const e = { url: 'http://127.0.0.1:54321/mcp', token: 'fixture' },
        off = { 'memories.use_memories': false, 'memories.generate_memories': false },
        noMemory = { workerMemory: false };
    // Default (switch absent or on): no override, the user's own Codex memory applies.
    expect(codexThreadConfig({ assignment: 'a' })).toEqual({});
    expect(codexThreadConfig({ assignment: 'a' }, undefined, { workerMemory: true })).toEqual({});
    expect(codexThreadConfig({})).toEqual({});
    expect(codexThreadConfig({ role: 'coordinator' } as object, undefined, noMemory)).toEqual({});
    expect(codexThreadConfig({ assignment: 'a' }, undefined, noMemory)).toEqual({ config: off });
    expect(codexThreadConfig({ delegatedFrom: { thread: 't', turn: 'u', depth: 1 } }, e, noMemory)).toEqual({
        config: { ...codexMcp(e).config, ...off },
    });
    expect(codexThreadConfig({}, e, noMemory)).toEqual(codexMcp(e));
});
test('adapter configuration includes only the session endpoint; stdio keeps authorization off argv', () => {
    const e = { url: 'http://127.0.0.1:54321/mcp', token: 'fixture' };
    expect(JSON.parse(claudeMcp(e)[1]).mcpServers.coopland.headers.Authorization).toBe('Bearer fixture');
    expect(codexMcp(e).config?.['mcp_servers.coopland'].tool_timeout_sec).toBeGreaterThan(600);
    const http = acpMcp(e, true)[0],
        stdio = acpMcp(e, false)[0];
    expect('headers' in http && http.headers[0].value).toBe('Bearer fixture');
    expect('args' in stdio && stdio.args.join(' ')).not.toContain('fixture');
    expect('env' in stdio && stdio.env).toContainEqual({ name: 'COOPLAND_MCP_TOKEN', value: 'fixture' });
    expect([claudeMcp(), codexMcp(), acpMcp()]).toEqual([[], {}, []]);
});
test.each(['claude', 'codex', 'acp', 'dsh'] as const)(
    'fake %s uses its negotiated transport to discover islands; no token on disk',
    async family => {
        const f = setup(),
            { s, db, project, root } = f,
            i =
                family === 'dsh'
                    ? { ...f.acp, id: uuid(), preset: 'dsh', args: ['--profile', 'acp'] }
                    : f[family];
        if (family === 'dsh') s.settings({ ...db.settings, islands: [f.codex, f.claude, i] });
        const t = s.thread(s.create(project, i.id));
        s.send(t.id, text('list_islands'), t.options);
        await until(() => !s.active.has(t.id));
        const islands = JSON.parse(reply(s, t));
        expect(islands).toHaveLength(3);
        expect(islands.map((x: any) => x.supportsReadonly)).toEqual([true, true, false]);
        expect(islands.every((x: any) => x.inheritedAccess === 'ask')).toBe(true);
        expect(
            islands.every((x: any) => x.waiting === 0 && x.workerSlots.limit === s.collab.cfg.maxWorkers),
        ).toBe(true);
        const task = s.tasks.command({ op: 'create', project, title: 'Check', goal: 'Private' }) as string;
        s.send(t.id, text('task_status', { task, round: 'current', summary: true }), t.options);
        await until(() => !s.active.has(t.id));
        expect(JSON.parse(reply(s, t))).toMatchObject({
            task,
            phase: 'draft',
            coordinator: false,
            assignments: [],
            matchedCount: 0,
        });
        const ep = await s.collab.endpoint(t.id)!;
        expect(JSON.stringify(s.snapshot())).not.toContain(ep.token);
        const walk = (p: string) => {
            for (const d of fs.readdirSync(p, { withFileTypes: true })) {
                const name = path.join(p, d.name);
                if (d.isDirectory()) walk(name);
                else expect(fs.readFileSync(name, 'utf8').includes(ep.token)).toBe(false);
            }
        };
        walk(root);
        expect(db.logs[t.id].at(-1)).toBeTruthy();
    },
);
test('delegation requires human consent; parent resumes, worker access and checkpoint relationship survive restart', async () => {
    const { s, db, root, project, codex, claude } = setup(),
        p = s.thread(s.create(project, claude.id));
    await s.limits.refresh(codex.id, true);
    s.send(
        p.id,
        text('start_worker', { island: codex.id, prompt: '[[coop-review]]', access: 'readonly' }),
        p.options,
    );
    await until(() => s.active.get(p.id)?.approvals.size);
    expect(db.state.threads).toHaveLength(1);
    expect(db.logs[p.id].find(e => e.kind === 'approval.requested')!.data.reason).toContain('fixture · high');
    const approval = [...s.active.get(p.id)!.approvals.keys()][0];
    s.decide(p.id, approval, 'session');
    await until(() => db.logs[p.id].filter(e => e.kind === 'turn.ended').length === 2);
    const w = db.state.threads[1];
    expect(w.delegatedFrom).toMatchObject({ thread: p.id, depth: 1 });
    expect(w.options.permission).toBe('read');
    expect(w.project).toBe(p.project);
    expect(
        db.logs[p.id].some(
            e => e.kind === 'message.done' && e.data.role === 'user' && e.data.text.includes('criteria_met'),
        ),
    ).toBe(true);
    expect(s.work(p.id).at(-1)).toMatchObject({ worker: w.id, status: 'completed' });
    expect(db.settings.collab?.pairs).toContain(claude.id + '>' + codex.id);
    expect(new Store(root).state.threads[1].delegatedFrom).toEqual(w.delegatedFrom);
});
test('deny, foreign worker, quota, depth, concurrent reservation, bounded wait and stop over HTTP', async () => {
    const { s, db, project, codex, claude } = setup(),
        p = s.thread(s.create(project, claude.id));
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, maxWorkers: 1, autoResume: false } });
    const turn = s.send(
        p.id,
        text('start_worker', { island: codex.name, prompt: '[[coop-review]]' }),
        p.options,
    );
    const ep = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any) => (await post(ep, args(name, a))).body.result;
    await until(() => s.active.get(p.id)?.approvals.size);
    expect((await call('start_worker', { island: codex.id, prompt: 'next' })).content[0].text).toMatch(
        /limit/,
    );
    s.decide(p.id, [...s.active.get(p.id)!.approvals.keys()][0], 'deny');
    await until(() => !s.active.has(p.id));
    expect(reply(s, p)).toMatch(/denied/);
    expect(db.state.threads).toHaveLength(1);
    // Keep a real parent turn open while exercising multiple protocol calls.
    s.send(p.id, '[[fake:approval]]', p.options);
    await until(() => s.active.get(p.id)?.approvals.size);
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [claude.id + '>' + codex.id] } });
    const res = await call('start_worker', { island: codex.id, prompt: '[[coop-review]]' }),
        { worker } = JSON.parse(res.content[0].text),
        child = await s.collab.endpoint(worker)!;
    expect(
        (await post(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools.map(
            (t: any) => t.name,
        ),
    ).not.toContain('coopland_start_worker');
    expect(
        (await post(child, args('start_worker', { island: claude.id, prompt: 'nested' }))).body.result
            .isError,
    ).toBe(true);
    for (const name of ['worker_status', 'worker_result', 'wait_worker', 'send_worker', 'stop_worker'])
        expect(
            (await call(name, { worker: p.id, ...(name === 'send_worker' ? { prompt: 'x' } : {}) })).isError,
        ).toBe(true);
    expect(JSON.parse((await call('wait_worker', { worker, seconds: 0 })).content[0].text).status).toBe(
        'running',
    );
    await call('stop_worker', { worker });
    await until(() => !s.active.has(worker));
    // Finish the startup read before injecting the quota rejection.
    await s.limits.refresh(codex.id);
    s.limits.update(codex.id, 'codex-read', {
        ordinaryUsageAllowed: false,
        rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 600 } },
    });
    expect((await call('start_worker', { island: codex.id, prompt: 'q' })).content[0].text).toMatch(/quota/);
    expect(db.state.threads).toHaveLength(2);
    expect(turn).toBeTruthy();
});
test('worker delivery modes, parsed result, inheritance and opt-out reports use the same service rules', async () => {
    const { s, db, project, codex, claude } = setup(),
        p = s.thread(s.create(project, claude.id, { effort: '', model: '', permission: 'read' }));
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, autoResume: false, pairs: [claude.id + '>' + codex.id] },
    });
    s.send(p.id, '[[fake:approval]]', p.options);
    await until(() => s.active.get(p.id)?.approvals.size);
    const ep = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any) => {
            const v = (await post(ep, args(name, a))).body.result;
            expect(v.isError).not.toBe(true);
            return JSON.parse(v.content[0].text);
        };
    const { worker } = await call('start_worker', {
        island: codex.id,
        prompt: '[[coop-review]]',
        access: 'ask',
        wait: true,
    });
    expect(s.thread(worker).options.permission).toBe('read');
    expect((await call('worker_result', { worker, json: true })).json).toEqual({
        criteria_met: true,
        reasons: [],
    });
    await call('send_worker', { worker, prompt: '[[fake:steer]]' });
    await until(() => s.active.get(worker)?.remoteTurn);
    await call('send_worker', { worker, prompt: 'review the edge cases', behavior: 'steer' });
    await until(() => !s.active.has(worker));
    expect(reply(s, s.thread(worker))).toContain('edge cases');
    await call('send_worker', { worker, prompt: '[[fake:interrupt]]' });
    await until(() => s.active.get(worker)?.remoteTurn);
    await call('send_worker', { worker, prompt: 'queued follow-up', behavior: 'queue' });
    await call('send_worker', { worker, prompt: 'urgent correction', behavior: 'interrupt' });
    await until(() =>
        db.logs[worker].some(e => e.kind === 'message.done' && e.data.text === 'queued follow-up'),
    );
    const requests = db.logs[worker]
        .filter(e => e.kind === 'message.done' && e.data.role === 'user')
        .map(e => e.data.text);
    expect(requests.indexOf('urgent correction')).toBeLessThan(requests.indexOf('queued follow-up'));
    await until(() => !s.active.has(worker));
    expect((await call('list_workers', {}))[0].worker).toBe(worker);
    expect(p.workerReports!.length).toBeGreaterThan(1);
    s.decide(p.id, [...s.active.get(p.id)!.approvals.keys()][0], 'deny');
    await until(() => !s.active.has(p.id));
    s.send(p.id, 'summarize', p.options);
    expect(
        s.db.logs[p.id].filter(e => e.kind === 'message.done' && e.data.role === 'user').at(-1)?.data.text,
    ).not.toContain('criteria_met');
    await until(() => !(p.workerReports ?? []).length);
}, 15000);
test('disable expires approval and revokes the active endpoint; requester cannot grant itself access', async () => {
    const { s, db, project, claude, codex } = setup(),
        p = s.thread(s.create(project, claude.id));
    s.send(p.id, text('start_worker', { island: codex.id, prompt: 'review' }), p.options);
    await until(() => s.active.get(p.id)?.approvals.size);
    const request = [...s.active.get(p.id)!.approvals.keys()][0],
        ep = await s.collab.endpoint(p.id)!;
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: false } });
    expect((await post(ep, args('list_workers'))).code).toBe(403);
    expect(() => s.decide(p.id, request, 'allow')).toThrow();
    await until(() => !s.active.has(p.id));
    expect(db.state.threads).toHaveLength(1);
    expect(s.collab.endpoint(p.id)).toBeUndefined();
});
test('approved nested work stops at depth two; concurrent reports merge, and approvals expire without creating a thread', async () => {
    const { s, db, project, claude, codex } = setup(),
        p = s.thread(s.create(project, codex.id));
    // Isolate provider timing but exercise the real HTTP boundary, consent and persistence.
    const adapter = { async send() {}, async stop() {}, close() {} };
    s.pool.set(codex.id, adapter);
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, nested: true, pairs: [codex.id + '>' + codex.id] },
    });
    s.send(p.id, 'Plan', p.options);
    const ep = await s.collab.endpoint(p.id)!;
    const start = async (e: Endpoint, prompt: string) =>
        JSON.parse(
            (await post(e, args('start_worker', { island: codex.id, prompt }))).body.result.content[0].text,
        ).worker;
    const w1 = await start(ep, 'One'),
        w2 = await start(ep, 'Two'),
        w3 = await start((await s.collab.endpoint(w1))!, 'Nested');
    expect(s.thread(w3).delegatedFrom?.depth).toBe(2);
    expect(
        (
            await post(
                (await s.collab.endpoint(w3))!,
                args('start_worker', { island: codex.id, prompt: 'Too far' }),
            )
        ).body.result.isError,
    ).toBe(true);
    const pending = post(ep, args('start_worker', { island: claude.id, prompt: 'Needs consent' }));
    await until(() => s.active.get(p.id)?.approvals.size);
    s.active.get(p.id)!.n.end('completed');
    expect((await pending).body.result.content[0].text).toContain('No response');
    expect(db.state.threads).toHaveLength(4);
    for (const w of [w1, w2]) {
        s.active.get(w)!.n.emit('message.done', { role: 'assistant', id: 'answer', text: 'v'.repeat(1600) });
        s.active.get(w)!.n.end('completed');
    }
    await until(() => s.active.has(p.id));
    const notices = db.logs[p.id].filter(e => e.data.auto === 'worker');
    expect(notices).toHaveLength(1);
    expect(notices[0].data.text).toContain(w1);
    expect(notices[0].data.text).toContain(w2);
    expect(notices[0].data.text).not.toContain('v'.repeat(1501));
    expect(notices[0].data.text).toContain('coopland_worker_result');
});
test.each(['builtin', 'external-allow', 'external-deny', 'fields', 'url'])(
    'Codex MCP elicitation: %s',
    async kind => {
        const { s, db, project, codex } = setup(),
            t = s.thread(s.create(project, codex.id));
        const external = kind.startsWith('external');
        s.send(t.id, '[[fake:elicit-' + (external ? 'external' : kind) + ']]', t.options);
        if (external) {
            await until(() => s.active.get(t.id)?.approvals.size);
            const card = db.logs[t.id].find(e => e.kind === 'approval.requested')!;
            expect(card.data.title).toContain('fixture_server');
            expect(card.data.reason).toContain('"topic": "fixture"');
            expect(card.data.session).toBe(false);
            s.decide(t.id, card.data.id, kind === 'external-allow' ? 'allow' : 'deny');
        }
        await until(() => !s.active.has(t.id));
        const accept = kind === 'builtin' || kind === 'external-allow';
        expect(JSON.parse(reply(s, t))).toEqual({
            action: accept ? 'accept' : 'decline',
            content: accept ? {} : null,
            _meta: null,
        });
        expect(db.logs[t.id].filter(e => e.kind === 'approval.requested')).toHaveLength(external ? 1 : 0);
    },
);
test('waiting Claude receives a context-only dsh result once, without a synthetic zero or a continuation', async () => {
    const { s, db, project, claude, acp } = setup(),
        target = { ...acp, preset: 'dsh', args: ['--profile', 'acp'] };
    s.settings({
        ...db.settings,
        islands: db.settings.islands.map(i => (i.id === acp.id ? target : i)),
        collab: { ...s.collab.cfg, pairs: [claude.id + '>' + acp.id] },
    });
    const parent = s.thread(s.create(project, claude.id));
    s.send(parent.id, text('start_worker', { island: acp.id, prompt: 'hi', wait: true }), parent.options);
    await until(() => !s.active.has(parent.id));
    const result = JSON.parse(reply(s, parent));
    expect(result.status).toBe('completed');
    expect(result.tokens).toBeNull();
    expect(result.reply).toBeTruthy();
    const worker = s.work(parent.id).find(w => w.worker === result.worker)!;
    expect(worker.usage).toBeUndefined();
    const card = renderToStaticMarkup(
        createElement(WorkCard, {
            s: s.snapshot(),
            w: worker,
            thread: parent.id,
            provider: 'claude',
            now: Date.now(),
            openWorker: () => {},
        }),
    );
    expect(card.split('</summary>')[0]).toContain('· —');
    expect(card).not.toMatch(/\b0 tokens?\b/i);
    expect(parent.workerReports ?? []).toHaveLength(0);
    const totals = aggregate(history(s.snapshot()).filter(row => row.thread === result.worker));
    expect(totals.missing).toBe(1);
    expect(tokenSum(totals.counts)).toBeUndefined();
    await new Promise(r => setTimeout(r, 160));
    expect(db.logs[parent.id].filter(e => e.kind === 'turn.started')).toHaveLength(1);
});
test('only unread worker completions are delivered, including acknowledgment before ended()', async () => {
    const { s, db, project, codex } = setup(),
        p = s.thread(s.create(project, codex.id));
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} });
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [codex.id + '>' + codex.id] } });
    s.send(p.id, 'Plan', p.options);
    const e = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any) =>
            JSON.parse((await post(e, args(name, a))).body.result.content[0].text);
    const { worker: a } = await call('start_worker', { island: codex.id, prompt: 'First' }),
        { worker: b } = await call('start_worker', { island: codex.id, prompt: 'Second' });
    const deferred = vi.spyOn(s.collab, 'ended').mockImplementationOnce(() => {});
    s.active.get(a)!.n.end('completed');
    // 24a: reading the reply is what counts as received; a status check alone is not.
    expect((await call('worker_result', { worker: a })).reply).toBeDefined();
    deferred.mockRestore();
    s.collab.ended(s.thread(a));
    s.active.get(b)!.n.end('completed');
    s.active.get(p.id)!.n.end('completed');
    await until(() => s.active.has(p.id));
    const reports = db.logs[p.id].filter(e => e.data.auto === 'worker');
    expect(reports).toHaveLength(1);
    expect(reports[0].data.text).toContain(b);
    expect(reports[0].data.text).not.toContain(a);
});
test('24a: a status check keeps the report; it leaves the queue only when the parent CLI accepts the turn', async () => {
    const { s, db, project, codex } = setup(),
        p = s.thread(s.create(project, codex.id)),
        runs: any[] = [];
    s.pool.set(codex.id, {
        async send(r: any) {
            runs.push(r);
        },
        async stop() {},
        close() {},
    });
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [codex.id + '>' + codex.id] } });
    s.send(p.id, 'Plan', p.options);
    const e = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any) =>
            JSON.parse((await post(e, args(name, a))).body.result.content[0].text);
    const { worker: a } = await call('start_worker', { island: codex.id, prompt: 'First' });
    s.active.get(a)!.n.emit('message.done', { role: 'assistant', id: 'x', text: 'found it' });
    s.active.get(a)!.n.end('completed');
    expect((await call('worker_status', { worker: a })).status).toBe('completed');
    expect(p.workerReports).toHaveLength(1);
    s.active.get(p.id)!.n.end('completed');
    await until(() => s.active.has(p.id));
    const receipt = () => db.state.receipts!.filter(r => r.kind === 'worker' && r.source === a);
    expect(receipt()).toHaveLength(1);
    expect(receipt()[0].state).toBe('sending');
    expect(p.workerReports).toHaveLength(1);
    runs.at(-1).accepted();
    expect(receipt()[0].state).toBe('accepted');
    expect(p.workerReports ?? []).toHaveLength(0);
    s.active.get(p.id)!.n.end('completed');
    await new Promise(r => setTimeout(r, 200));
    expect(db.logs[p.id].filter(e => e.kind === 'turn.started')).toHaveLength(2);
});
test('24a: a parent turn that fails before acceptance keeps the report, asks you once, and resend or dismiss resolves it', async () => {
    const { s, db, project, codex } = setup(),
        p = s.thread(s.create(project, codex.id));
    let fail = true,
        a = '';
    s.pool.set(codex.id, {
        async send(r: any) {
            if (fail && a && r.thread.id === p.id && r.text.includes(a)) throw Error('cli down');
        },
        async stop() {},
        close() {},
    });
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [codex.id + '>' + codex.id] } });
    s.send(p.id, 'Plan', p.options);
    const e = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any) =>
            JSON.parse((await post(e, args(name, a))).body.result.content[0].text);
    a = (await call('start_worker', { island: codex.id, prompt: 'First' })).worker;
    s.active.get(a)!.n.end('completed');
    s.active.get(p.id)!.n.end('completed');
    await until(() => db.state.receipts!.some(r => r.kind === 'worker' && r.state === 'uncertain'));
    await new Promise(r => setTimeout(r, 250));
    // The failed delivery waits for you instead of waking the parent again.
    expect(db.logs[p.id].filter(e => e.kind === 'turn.started')).toHaveLength(2);
    expect(p.workerReports).toHaveLength(1);
    const first = db.state.receipts!.find(r => r.kind === 'worker')!;
    expect(s.snapshot().inbox.some(i => i.receipt === first.id && i.state === 'open')).toBe(true);
    fail = false;
    s.deliveries.action(first.id, { action: 'resend', confirmed: true });
    expect(first.state).toBe('resent');
    await until(() => db.logs[p.id].filter(e => e.kind === 'turn.started').length === 3);
    const second = db.state.receipts!.filter(r => r.kind === 'worker').at(-1)!;
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe('sending');
    s.active.get(p.id)!.n.end('completed');
    await until(() => second.state === 'uncertain');
    s.deliveries.action(second.id, { action: 'dismiss' });
    expect(second.state).toBe('dismissed');
    expect(p.workerReports ?? []).toHaveLength(0);
    expect(s.snapshot().inbox.some(i => i.receipt === second.id && i.state === 'open')).toBe(false);
});
test('24a: an open worker delivery reads back as uncertain after a restart', () => {
    const root = tempDir(path.resolve('.cache/test/collab-')),
        db = new Store(root),
        now = Date.now(),
        thread = uuid();
    db.state.threads.push({
        id: thread,
        project: uuid(),
        island: db.settings.islands[0].id,
        title: 'p',
        options: { permission: 'ask', model: '', effort: '' },
        workerReports: [
            { worker: uuid(), turn: uuid(), text: 'r', receipt: '00000000-0000-4000-8000-000000000001' },
        ],
    } as Thread);
    db.state.receipts!.push({
        id: '00000000-0000-4000-8000-000000000001',
        kind: 'worker',
        thread,
        source: uuid(),
        turn: uuid(),
        fingerprint: 'f',
        chars: 1,
        state: 'sending',
        createdAt: now,
        updatedAt: now,
    });
    db.save();
    const again = new Store(root);
    expect(again.state.receipts![0].state).toBe('uncertain');
    expect(again.state.threads[0].workerReports).toHaveLength(1);
});
test('same-island workers use the exact DeepSeek route and recheck its availability after approval', async () => {
    const { s, db, project, acp, codex, claude } = setup(),
        pro = '["deepseek-account","deepseek-pro"]',
        flash = '["deepseek-account","deepseek-flash"]',
        other = '["deepseek-official","deepseek-flash"]',
        dsh = { ...acp, preset: 'dsh', args: ['--profile', 'acp'], model: pro, effort: 'high' };
    s.settings({ ...db.settings, islands: [codex, claude, dsh] });
    const catalog = [
        { model: pro, default: true, capabilities: acpEffort, efforts: ['high'] },
        { model: flash, default: false, capabilities: acpEffort, efforts: ['low'] },
        { model: other, default: false, capabilities: acpEffort, efforts: ['low'] },
    ];
    s.models[dsh.id] = catalog;
    s.settings({ ...db.settings, islands: [codex, claude, { ...dsh, workerModel: flash }] });
    const p = s.thread(s.create(project, dsh.id));
    s.pool.set(s.key(p), { async send() {}, async stop() {}, close() {} });
    await s.interactive(p.id, 'work', p.options);
    const endpoint = await s.collab.endpoint(p.id)!,
        start = async (model?: string) =>
            (await post(endpoint, args('start_worker', { island: dsh.id, prompt: 'check', model }))).body
                .result,
        row = async () =>
            JSON.parse((await post(endpoint, args('list_islands'))).body.result.content[0].text).find(
                (i: any) => i.id === dsh.id,
            );
    expect(await row()).toMatchObject({
        model: flash,
        modelAvailable: true,
        efforts: ['low'],
        effort: '',
        models: [{ default: false }, { default: true }, { default: false }],
    });
    const pending = start();
    await until(() => s.active.get(p.id)?.approvals.size);
    s.models[dsh.id] = catalog.filter(m => m.model !== flash);
    s.decide(p.id, [...s.active.get(p.id)!.approvals.keys()][0], 'allow');
    expect((await pending).isError).toBe(true);
    expect(await row()).toMatchObject({ model: flash, modelAvailable: false, efforts: [] });
    expect((await start()).isError).toBe(true);
    expect(db.state.threads).toHaveLength(1);

    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [dsh.id + '>' + dsh.id] } });
    const explicit = JSON.parse((await start(pro)).content[0].text).worker;
    expect(s.thread(explicit).options).toMatchObject({ model: pro, effort: 'high' });
    s.models[dsh.id] = catalog;
    const worker = JSON.parse((await start()).content[0].text).worker;
    expect(s.thread(worker).options).toMatchObject({ model: flash, effort: '' });
    expect(p.options).toMatchObject({ model: pro, effort: 'high' });
});
test('agy delegation uses the worker model family and lists default effort, including an unknown model', async () => {
    // The recorded fake ACP usage windows reset on Dec 7–13.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T13:00:00Z'));
    const { s, db, project, claude, acp } = setup(),
        p = s.thread(s.create(project, claude.id));
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [claude.id + '>' + acp.id] } });
    s.models[acp.id] = [
        {
            model: 'gemini-fixture',
            default: true,
            capabilities: acpEffort,
            efforts: ['high'],
            defaultEffort: 'high',
        },
    ];
    s.db.settings.islands.find(i => i.id === acp.id)!.preset = 'antigravity';
    await s.limits.refresh(acp.id, true);
    // Use a still-active family restriction, not the fixture's previous cycle.
    s.limits.values[acp.id].windows.find(w => w.id === '3p-weekly')!.resetsAt = Date.now() + 600000;
    s.send(p.id, '[[fake:approval]]', p.options);
    await until(() => s.active.get(p.id)?.approvals.size);
    const e = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any = {}) => (await post(e, args(name, a))).body.result;
    const row = JSON.parse((await call('list_islands')).content[0].text).find((x: any) => x.id === acp.id);
    expect(row).toMatchObject({
        model: 'gemini-fixture',
        defaultEffort: 'high',
        quota: { blocked: false, blockedGroups: ['3p'] },
    });
    expect(row.quota.groups).toHaveLength(2);
    s.models[acp.id].push({
        model: 'claude-fixture',
        default: false,
        capabilities: acpEffort,
        efforts: ['low'],
        defaultEffort: 'low',
    });
    const target = s.island(acp.id);
    target.workerModel = 'claude-fixture';
    const blocked = JSON.parse((await call('list_islands')).content[0].text).find(
        (x: any) => x.id === acp.id,
    );
    expect(blocked).toMatchObject({
        model: 'claude-fixture',
        defaultEffort: 'low',
        efforts: ['low'],
        quota: { blocked: true },
    });
    expect((await call('start_worker', { island: acp.id, prompt: 'hello' })).isError).toBe(true);
    delete target.workerModel;
    expect(
        (await call('start_worker', { island: acp.id, prompt: 'hello', model: 'claude-fixture' })).isError,
    ).toBe(true);
    expect((await call('start_worker', { island: acp.id, prompt: 'hello' })).isError).not.toBe(true);
    expect(s.limits.held(acp.id, 'other')).toBe(false);
    s.limits.values[acp.id].windows.find(w => w.id === 'gemini-weekly')!.usedPct = 100;
    expect(s.limits.held(acp.id, 'other')).toBe(true);
    expect((await call('start_worker', { island: acp.id, prompt: 'hello', model: 'other' })).isError).toBe(
        true,
    );
});
test('review slots require distinct read-only capable islands and never silently replace a chosen ACP reviewer', () => {
    const [codex, claude] = defaults().islands;
    const acp = { ...codex, id: uuid(), provider: 'acp' as const, preset: 'antigravity' };
    const all = [acp, claude, codex];
    expect(workflowTargets(all, 'panel', 'full')).toMatchObject({
        first: claude,
        second: codex,
        blocked: undefined,
    });
    expect(workflowTargets(all, 'opinion', 'full', acp.id)).toMatchObject({
        first: undefined,
        blocked: 'collab.pickReviewer',
    });
    expect(workflowTargets(all, 'panel', 'ask', claude.id, acp.id).blocked).toBeTruthy();
    expect(workflowTargets(all, 'panel', 'ask', claude.id, claude.id).blocked).toBeTruthy();
    expect(workflowTargets([acp], 'opinion', 'ask').blocked).toBeTruthy();
    expect(workflowTargets([acp, codex], 'panel', 'read').blocked).toBe('collab.needTwo');
    expect(workflowTargets([codex, acp], 'until', 'ask')).toMatchObject({
        first: acp,
        second: codex,
        blocked: undefined,
    });
    expect(workflowTargets(all, 'handoff', 'ask', acp.id).first).toBe(acp);
    expect(workflowTargets(all, 'handoff', 'read').blocked).toBe('collab.readParent');
    expect(workflowTargets(all, 'until', 'read').blocked).toBe('collab.readParent');
    expect(workflowTargets(all, 'panel', 'read').blocked).toBeUndefined();
    const settings = defaults();
    settings.islands = [acp, claude, codex];
    expect(supportsReadonly(acp)).toBe(false);
    expect(workRecipients({ settings, models: {} }, 'reviewer', acp.id, codex.id).map(x => x.name)).toEqual([
        acp.name,
        codex.name,
    ]);
    expect(workRecipients({ settings, models: {} }, 'reviewer', acp.id, uuid())).toHaveLength(1);
    expect(delegationAccess('acp', { permission: 'ask', mode: 'plan' })).toBe('ask');
    expect(delegationAccess('claude', { permission: 'full' }, 'read')).toBe('read');
});
test('Codex Plan cannot lend saved full access through MCP, even to approved pairs or earlier workers', async () => {
    const { s, db, project, codex, acp } = setup();
    const p = s.thread(s.create(project, codex.id));
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, pairs: [codex.id + '>' + codex.id, codex.id + '>' + acp.id] },
    });
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} });
    const old = s.createWorker(p, codex.id, { ...p.options, permission: 'full' }, 'old', uuid());
    s.send(p.id, 'plan', { ...p.options, permission: 'full', mode: 'plan' });
    const e = await s.collab.endpoint(p.id)!,
        call = async (name: string, a: any = {}) => (await post(e, args(name, a))).body.result;
    const rows = JSON.parse((await call('list_islands')).content[0].text);
    expect(rows.map((x: any) => x.inheritedAccess)).toEqual(['readonly', 'readonly', null]);
    const rejected = await call('start_worker', { island: acp.id, prompt: 'review', access: 'readonly' });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain('supportsReadonly');
    expect((await call('start_worker', { island: acp.id, prompt: 'review' })).isError).toBe(true);
    expect((await call('start_worker', { island: codex.id, prompt: 'write', access: 'full' })).isError).toBe(
        true,
    );
    expect((await call('send_worker', { worker: old, prompt: 'write' })).isError).toBe(true);
    expect(s.active.has(old)).toBe(false);
    expect(db.state.threads).toHaveLength(2);
    expect(s.active.get(p.id)?.approvals.size).toBe(0);
    const child = JSON.parse(
        (await call('start_worker', { island: codex.id, prompt: 'review' })).content[0].text,
    );
    expect(s.thread(child.worker)).toMatchObject({ workerAccess: 'read', options: { permission: 'read' } });
    expect(s.active.get(p.id)!.options.permission).toBe('full');
});
// Columns: omitted, ask, readonly, full. ACP cannot honor a read-only ceiling, including on dsh; its full access
// is Turbo, which dsh gets too.
for (const island of [
    { provider: 'codex' },
    { provider: 'claude' },
    { provider: 'acp' },
    { provider: 'acp', preset: 'dsh' },
] as const) {
    const dsh = 'preset' in island && island.preset === 'dsh',
        read = island.provider === 'acp' ? /cannot guarantee read-only/ : 'read',
        denied = /full-access or Turbo parent/;
    const table = {
        full: ['full', 'full', read, 'full'],
        read: [read, read, read, denied],
        ask: ['ask', 'ask', read, denied],
    };
    for (const parent of ['full', 'read', 'ask'] as const)
        test(`worker access: ${parent} parent to ${dsh ? 'dsh' : island.provider}`, () => {
            ([undefined, 'ask', 'readonly', 'full'] as const).forEach((access, index) => {
                const expected = table[parent][index],
                    resolve = () => workerPermission(parent, undefined, island, access);
                if (expected instanceof RegExp) expect(resolve).toThrow(expected);
                else expect(resolve(), String(access)).toBe(expected);
            });
        });
}
test('delegated parents do not escape their own worker ceiling', () => {
    const target = { provider: 'codex' } as const;
    expect(workerPermission('full', 'ask', target)).toBe('ask');
    expect(workerPermission('full', 'ask', target, 'ask')).toBe('ask');
    expect(() => workerPermission('full', 'ask', target, 'full')).toThrow(/full-access/);
    expect(workerPermission('read', 'read', target, 'ask')).toBe('read');
    expect(workerPermission('full', 'full', target, 'ask')).toBe('full');
});
test('a full parent delegating with ask confirms full access once and creates a full Codex worker', async () => {
    const { s, db, project, claude, codex } = setup(),
        p = s.thread(s.create(project, claude.id));
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, autoResume: false, pairs: [claude.id + '>' + codex.id] },
    });
    s.send(p.id, text('start_worker', { island: codex.id, prompt: '[[fake:plain]]', access: 'ask' }), {
        ...p.options,
        permission: 'full',
    });
    await until(() => s.active.get(p.id)?.approvals.size);
    const request = db.logs[p.id].find(e => e.kind === 'approval.requested')!.data;
    expect(request.session).toBe(false);
    s.decide(p.id, request.id, 'allow');
    await until(() => db.state.threads.length === 2 && !s.active.size);
    expect(db.state.threads.find(t => t.delegatedFrom)).toMatchObject({
        workerAccess: 'full',
        options: { permission: 'full' },
    });
});
test.each(['claude', 'codex', 'acp'] as const)(
    'worker command grant through fake %s: allow once, auto, then stop',
    async provider => {
        const fixture = setup(),
            { s, db, project, claude } = fixture,
            p = s.thread(s.create(project, claude.id)),
            id = s.createWorker(
                p,
                fixture[provider].id,
                { ...p.options, permission: 'ask' },
                'Worker',
                'turn',
            ),
            w = s.thread(id);
        s.settings({ ...db.settings, collab: { ...s.collab.cfg, autoResume: false } });
        if (provider === 'claude') vi.stubEnv('COOPLAND_FAKE_COMMAND', 'npm test');
        const prompt = {
            claude: '[[fake:approval]]',
            codex: '[[fake:worker-command]]',
            acp: '[[fake:twice]]',
        }[provider];
        const pending = () => s.active.get(id)?.approvals.size;
        const send = () => s.send(id, prompt, w.options);
        send();
        await until(pending);
        const first = db.logs[id].find(e => e.kind === 'approval.requested')!.data;
        expect(first.command).toBe('yes');
        expect(() => s.allowCommands(id, 'expired')).toThrow();
        expect(w.allowCommands).toBeUndefined();
        s.allowCommands(id, first.id);
        expect(w.allowCommands).toBe(true);
        expect(db.logs[id].find(e => e.kind === 'approval.resolved')?.data).toMatchObject({
            id: first.id,
            decision: 'allow',
        });
        await until(() => pending() || !s.active.has(id));
        if (provider !== 'acp') {
            send();
            await until(() => pending() || !s.active.has(id));
        }
        expect(db.logs[id].filter(e => e.kind === 'permission.auto' && e.data.by === 'worker')).toHaveLength(
            1,
        );
        expect(db.logs[id].filter(e => e.kind === 'approval.requested')).toHaveLength(1);
        s.stopWorkerCommands(id);
        expect(() => s.allowCommands(id, first.id)).toThrow();
        send();
        await until(pending);
        expect(db.logs[id].filter(e => e.kind === 'approval.requested')).toHaveLength(2);
        s.decide(id, [...s.active.get(id)!.approvals.keys()][0], 'deny');
        await until(() => !s.active.has(id));
    },
);
test('worker grants cannot be created by file approvals or by a missing allow-once decision', async () => {
    const { s, db, project, claude, acp } = setup(),
        p = s.thread(s.create(project, claude.id));
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, autoResume: false } });
    for (const [island, prompt] of [
        [claude.id, '[[fake:approval]]'],
        [acp.id, '[[fake:no-once]]'],
    ]) {
        const id = s.createWorker(p, island, p.options, 'Worker', 'turn');
        s.send(id, prompt, p.options);
        await until(() => s.active.get(id)?.approvals.size);
        const request = [...s.active.get(id)!.approvals.keys()][0];
        expect(() => s.allowCommands(id, request)).toThrow();
        expect(s.thread(id).allowCommands).toBeUndefined();
        s.decide(id, request, 'deny');
        await until(() => !s.active.has(id));
    }
});
test('explicit Turbo requires a full parent and consent even for a previously approved pair', async () => {
    const { s, db, project, claude, acp } = setup(),
        p = s.thread(s.create(project, claude.id)),
        request = text('start_worker', { island: acp.id, prompt: '[[fake:twice]]', access: 'full' });
    s.settings({
        ...db.settings,
        collab: { ...s.collab.cfg, autoResume: false, pairs: [claude.id + '>' + acp.id] },
    });
    s.send(p.id, request, p.options);
    await until(() => !s.active.has(p.id));
    expect(reply(s, p)).toMatch(/full-access or Turbo parent/);
    expect(db.state.threads).toHaveLength(1);
    s.send(p.id, request, { ...p.options, permission: 'full' });
    await until(() => s.active.get(p.id)?.approvals.size);
    expect(db.logs[p.id].filter(e => e.kind === 'approval.requested').at(-1)?.data.reason).toContain('Turbo');
    s.decide(p.id, [...s.active.get(p.id)!.approvals.keys()][0], 'allow');
    await until(() => db.state.threads.length === 2 && !s.active.size);
    const w = db.state.threads[1];
    expect(w.workerAccess).toBe('full');
    expect(db.logs[w.id].filter(e => e.kind === 'permission.auto')).toHaveLength(2);
});
// The same switch on a Claude island turns off Claude Code auto memory for workers only, through the process environment.
test('Claude workers get CLAUDE_CODE_DISABLE_AUTO_MEMORY only when their island turns worker memory off', () => {
    const off = { workerMemory: false },
        on = { workerMemory: true };
    expect(claudeWorkerEnv({ assignment: 'a' }, off)).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
    expect(claudeWorkerEnv({ delegatedFrom: { thread: 'p' } }, off)).toEqual({
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect([
        claudeWorkerEnv({}, off),
        claudeWorkerEnv({ assignment: 'a' }, on),
        claudeWorkerEnv({ assignment: 'a' }),
    ]).toEqual([undefined, undefined, undefined]);
    vi.stubEnv('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0');
    vi.stubEnv('COOPLAND_DATA', path.resolve('.cache/test'));
    try {
        const island = { ...defaults('en').islands[1] };
        expect(island.provider).toBe('claude');
        expect(command(island, ['-p']).env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined(); // the parent's own CLAUDE_CODE_* never leaks in
        expect(
            command(island, ['-p'], undefined, claudeWorkerEnv({ assignment: 'a' }, off)).env
                .CLAUDE_CODE_DISABLE_AUTO_MEMORY,
        ).toBe('1');
    } finally {
        vi.unstubAllEnvs();
    }
});
