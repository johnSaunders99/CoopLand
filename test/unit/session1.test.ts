import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OriginCard } from '../../src/renderer/external/Origin';
import type { Workspace } from '../../src/renderer/Sidebar';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Wire } from '../../src/main/providers/wire';
import { sameFolder } from '../../src/main/external/guards';
import { history } from '../../src/shared/history';
import { tr } from '../../src/shared/i18n';
import { ledger, tokenSum } from '../../src/shared/ledger';
import type { ExternalMode, Island, Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

// Use the real stdio decoder, routes, adapters, dispatcher, store and billing. Only the
// process boundary is fake. Never resolve an installed CLI, use a real profile or launch Git.
const pipes = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock('node:child_process', async original => ({
    ...(await original<typeof import('node:child_process')>()),
    ...pipes,
}));

type Call = { method: string; params: any; args: string[]; cwd: string };
type Reply = (value: any) => void;
type Notify = (method: string, params: any) => void;
type Respond = (call: Call, reply: Reply, notify: Notify, fail: (code: number) => void) => void;
let respond: Respond;
let calls: Call[];
let help: string;
let s: Service;
let root: string, cwd: string, project: string;
let cx: Island, cl: Island, acp: Island;
let launches: string[][];
const forMethod = (method: string) => calls.filter(c => c.method === method);
const prompts = () => calls.filter(c => ['turn/start', 'session/prompt', 'user'].includes(c.method));
const row = (id = 'cx-01', extra: object = {}) => ({
    id,
    source: 'cli',
    cwd,
    name: null,
    preview: 'Add tests',
    updatedAt: 1700000000,
    status: { type: 'notLoaded' },
    ...extra,
});
const list = (sessionId = 'acp-01', extra: object = {}) => ({
    sessionId,
    cwd,
    title: 'Notes',
    updatedAt: '2026-01-01T01:23:00Z',
    ...extra,
});
const cxHello = { userAgent: 'coopland/0.169.0-alpha.11.1' };
const cxAccess = () => ({
    cwd,
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    sandbox: { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false },
});
const agyHello = (
    sessionCapabilities: object = { list: {}, resume: {}, fork: {}, close: {} },
    loadSession = true,
) => ({
    protocolVersion: 1,
    agentInfo: { version: '1.5.27' },
    agentCapabilities: { loadSession, sessionCapabilities },
});
const token = (
    inputTokens: number,
    outputTokens: number,
    cachedInputTokens: number,
    reasoningOutputTokens: number,
) => ({
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens: 0,
    outputTokens,
    reasoningOutputTokens,
    totalTokens: inputTokens + outputTokens,
});
const base = token(120000, 25000, 40000, 5000);
const first = token(122000, 25300, 41000, 5100);
const second = token(123500, 25500, 41500, 5150);
const zero = token(0, 0, 0, 0);
const plusOne = token(124400, 25600, 41500, 5150);
const usage = (notify: Notify, threadId: string, total: unknown, turnId = 'old') =>
    notify('thread/tokenUsage/updated', {
        threadId,
        turnId,
        tokenUsage: { total, last: { totalTokens: 42 }, modelContextWindow: 300000 },
    });
function complete(reply: Reply, notify: Notify, threadId: string, total?: unknown) {
    const turn = { id: 'turn-' + forMethod('turn/start').length, status: 'completed' };
    // The result and notifications share a read; no microtasks between these lines.
    reply({ turn });
    notify('turn/started', { threadId, turn });
    usage(notify, threadId, plusOne, 'unrelated-turn');
    if (total) usage(notify, threadId, total, turn.id);
    notify('turn/completed', { threadId, turn });
}
function codex(initial: typeof base | undefined, totals: unknown[] = []): Respond {
    return ({ method, params: p }, reply, notify, fail) => {
        switch (method) {
            case 'initialize':
                return reply(cxHello);
            case 'initialized':
                return;
            case 'model/list':
            case 'collaborationMode/list':
                return reply({ data: [] });
            case 'thread/list':
                return reply({ data: [row()] });
            case 'thread/read':
                return reply({ thread: row(p.threadId) });
            case 'thread/resume':
            case 'thread/fork': {
                const t =
                    method === 'thread/fork'
                        ? row(p.threadId + '-f' + forMethod(method).length, { forkedFromId: p.threadId })
                        : row(p.threadId);
                reply({ thread: t, model: p.model || 'gpt-6.3-terra', ...cxAccess() });
                if (initial) usage(notify, t.id, initial);
                return;
            }
            case 'thread/unsubscribe':
                return reply({ status: 'unsubscribed' });
            case 'turn/start':
                return complete(reply, notify, p.threadId, totals.shift());
            default:
                fail(-32601);
        }
    };
}
function transport() {
    pipes.spawn.mockImplementation((file: string, args: string[], options: { cwd: string }) => {
        if (file !== process.execPath || !path.basename(args[0]).startsWith('fake-'))
            throw Error('Not a fixture');
        launches.push(args);
        const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            exitCode: null,
            signalCode: null,
        });
        const emit = (v: any) => {
            child.stdout.write(JSON.stringify(v) + '\n');
        };
        child.stdin.on('data', line => {
            const m = JSON.parse(line.toString());
            const call = {
                method: m.method ?? m.type ?? 'response',
                params: m.params ?? m,
                args,
                cwd: options.cwd,
            };
            calls.push(call);
            const reply = (result: any) =>
                m.type === 'control_request'
                    ? emit({
                          type: 'control_response',
                          response: { subtype: 'success', request_id: m.request_id, response: result },
                      })
                    : emit({ id: m.id, result });
            const notify = (method: string, params: object) => emit(method ? { method, params } : params);
            const fail = (code: number) =>
                emit({ id: m.id, error: { code, message: 'Do not surface raw data' } });
            queueMicrotask(() => respond(call, reply, notify, fail));
        });
        return child;
    });
    pipes.execFile.mockImplementation((file, args, _options, done) => {
        if (file !== process.execPath || args.at(-1) !== '--help') throw Error('Unexpected capability probe');
        done(null, help);
    });
    vi.spyOn(Wire.prototype, 'close').mockImplementation(function (this: Wire) {
        this.child.emit('close', 0, null);
    });
}
function service(on = true) {
    if (s && !s.closing) s.close();
    vi.stubEnv('COOPLAND_EXTERNAL_SESSIONS', on ? '1' : '');
    s = new Service(new Store(root), () => {});
    [cx, cl] = s.db.settings.islands;
    return s;
}
beforeEach(() => {
    vi.stubEnv('COOPLAND_FAKE', '1');
    const dir = tempDir(path.resolve('.cache/test/session1-'));
    root = path.join(dir, 'data');
    cwd = path.join(dir, 'project');
    fs.mkdirSync(root);
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('CODEX_HOME', path.join(root, 'fake-codex'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'fake-claude'));
    help = '--resume ID --fork-session';
    calls = [];
    launches = [];
    transport();
    respond = codex(base);
    service();
    s.db.settings.checkpoints.enabled = false;
    s.db.configure(s.db.settings);
    [cx, cl] = s.db.settings.islands;
    acp = { ...cx, id: uuid(), provider: 'acp', preset: 'antigravity', args: ['acp'] };
    s.db.settings.islands.push(acp);
    project = s.project(cwd);
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    pipes.spawn.mockReset();
    pipes.execFile.mockReset();
});
const choose = (mode: ExternalMode = 'resume', remoteId = 'cx-01') => ({
    mode,
    remoteId,
    confirmed: true as const,
});
async function open(i = cx) {
    const ticket = uuid();
    const page = await s.external.open(ticket, project, i.id);
    return { page, ticket };
}
async function attach(i = cx, mode: ExternalMode = 'resume', id = i === acp ? 'acp-01' : 'cx-01') {
    const { ticket } = await open(i);
    if (i.provider === 'claude') await s.external.identify(ticket, id);
    return s.external.attach(ticket, choose(mode, id));
}
async function send(t: Thread) {
    await s.interactive(t.id, 'Check the result', t.options);
    await vi.waitFor(() => expect(s.active.has(t.id)).toBe(false), { interval: 5 });
    const logs = s.db.logs[t.id];
    expect(logs.filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('completed');
    return ledger(logs);
}

test('S1-01 · off by default, no discovery on startup, snapshots or ordinary conversation creation', async () => {
    service(false);
    expect(s.snapshot(false).externalSessions).toBeUndefined();
    s.create(project, cx.id);
    await expect(open()).rejects.toThrow(tr('external.disabled'));
    await expect(s.external.handoff(project, '', cx.id)).rejects.toThrow(tr('external.disabled'));
    service();
    expect(s.snapshot(false).externalSessions).toBe(true);
    await expect(s.external.open(uuid(), project, uuid())).rejects.toThrow(tr('external.mismatch'));
    expect(launches).toHaveLength(0);
    expect(pipes.execFile).not.toHaveBeenCalled();
    expect(s.db.state.threads).toHaveLength(1);
});
test('S1-01 · scoped ordered pages de-duplicate, reject unrelated folders and stop on repeated cursor', async () => {
    respond = ({ method, params }, reply) => {
        if (method === 'initialize') reply(cxHello);
        if (method === 'thread/list')
            reply(
                params.cursor
                    ? { data: [row('ext-02'), row('ext-03')], nextCursor: params.cursor === 'A' ? 'B' : 'A' }
                    : {
                          data: [
                              row('ext-01'),
                              row('ext-02'),
                              row('wrong', { cwd: root }),
                              row('nested', { cwd: path.join(cwd, 'child') }),
                              row('agent', { source: 'subAgent' }),
                              row('parent', { parentThreadId: 'p' }),
                              row('bad/id'),
                          ],
                          nextCursor: 'A',
                      },
            );
    };
    const { page, ticket } = await open();
    expect(page.rows.map(r => r.id)).toEqual(['ext-01', 'ext-02']);
    expect(page.rows[0]).toMatchObject({ title: 'Add tests', activity: 'unknown' });
    expect(forMethod('thread/list')[0].params).toMatchObject({
        cwd: fs.realpathSync.native(cwd),
        limit: 30,
        archived: false,
        sourceKinds: ['cli', 'vscode', 'appServer'],
        currentAccountOnly: true,
        useStateDbOnly: true,
    });
    expect((await s.external.more(ticket)).rows.map(r => r.id)).toEqual(['ext-01', 'ext-02', 'ext-03']);
    await expect(s.external.more(ticket)).rejects.toThrow(tr('external.badPage'));
    await expect(s.external.more(ticket)).rejects.toThrow(tr('external.badPage'));
    expect(forMethod('thread/list')).toHaveLength(3);
    expect(sameFolder(path.join(cwd, 'child') + path.sep + '..', cwd)).toBe(false);
    if (process.platform === 'win32') {
        expect(sameFolder('/' + cwd.replaceAll('\\', '/').toUpperCase() + '/', cwd)).toBe(true);
        expect(sameFolder('C:\\PROJEC~1', 'C:\\PROJEC~1')).toBe(false);
    }
});
test('S1-02 · more than 100 linked IDs are matched locally, never truncated or sent to the provider', async () => {
    const all = Array.from({ length: 110 }, (_, n) => row('ext-' + n));
    for (const x of all.slice(0, 105))
        s.db.state.threads.push({
            id: uuid(),
            project,
            island: cx.id,
            remote: x.id,
            title: x.id,
            options: { model: '', permission: 'ask', effort: '' },
        });
    respond = ({ method, params }, reply) => {
        if (method === 'initialize') reply(cxHello);
        if (method === 'thread/list') {
            const n = Number(params.cursor || 0);
            reply({ data: all.slice(n, n + 30), nextCursor: n + 30 < all.length ? String(n + 30) : null });
        }
    };
    const { page, ticket } = await open();
    let latest = page;
    while (latest.more) latest = await s.external.more(ticket);
    expect(latest.rows.filter(r => !r.linked)).toHaveLength(5);
    for (const c of forMethod('thread/list')) expect(c.params).not.toHaveProperty('excludedThreadIds');
});
test('S1-03 · conservative capabilities for an older Codex, Claude without SDK, endpoints and minimal ACP', async () => {
    const summaryOnly = { list: false, view: false, resume: false, fork: false, handoff: true };
    respond = ({ method }, reply) => {
        if (method === 'initialize') reply({ userAgent: 'app/0.1.0', ...agyHello({}, false) });
    };
    expect((await open()).page.actions).toEqual(summaryOnly);
    expect((await open(acp)).page.actions).toEqual(summaryOnly);
    const { ticket, page } = await open(cl);
    expect(page.actions).toEqual({ ...summaryOnly, resume: true, fork: true });
    await expect(s.external.identify(ticket, '--resume')).rejects.toThrow();
    await expect(s.external.view(ticket, uuid())).rejects.toThrow();
    help = '--resume ID';
    expect((await open(cl)).page.actions.fork).toBe(false);
    help = 'no flags';
    expect((await open(cl)).page.actions).toEqual(summaryOnly);
    cl.preset = 'deepseek';
    expect((await open(cl)).page.actions).toEqual(summaryOnly);
    expect(pipes.execFile).toHaveBeenCalledTimes(3);
    expect(calls.filter(c => c.method.endsWith('/list'))).toHaveLength(0);
    const t = await s.external.handoff(project, cl.id, cx.id);
    expect(t.remote).toBeUndefined();
    expect(t.externalOrigin).toMatchObject({
        attachMode: 'handoff',
        island: cl.id,
        usageBaselineState: 'not_applicable',
    });
    expect(prompts()).toHaveLength(0);
});
test('S1-03 · actual ACP flags, not a preset or a cache, govern load/resume/fork, and child sessions are hidden', async () => {
    acp.preset = 'dsh';
    let caps = agyHello({ list: {}, resume: {} }, false);
    respond = ({ method }, reply) => {
        if (method === 'initialize') reply(caps);
        if (method === 'session/list')
            reply({
                sessions: [
                    list(),
                    list('child', { _meta: { 'opencode/child-session': {} } }),
                    list('other', { cwd: root }),
                ],
            });
    };
    const { page, ticket } = await open(acp);
    expect(page.actions).toEqual({ list: true, view: false, resume: true, fork: false, handoff: true });
    expect(page.rows.map(r => r.id)).toEqual(['acp-01']);
    await expect(s.external.view(ticket, 'acp-01')).rejects.toThrow();
    await expect(s.external.attach(ticket, choose('fork', 'acp-01'))).rejects.toThrow();
    acp.preset = 'opencode';
    caps = agyHello({ list: {}, fork: {} });
    expect((await open(acp)).page.actions).toMatchObject({ view: true, resume: false, fork: false });
    expect(calls.filter(c => c.method === 'session/fork' || c.method === 'session/load')).toHaveLength(0);
});
test('S1-04 · read-only text preview scopes items to their turn, bounds output and never journals provider history', async () => {
    const raw = vi.spyOn(s.db, 'raw');
    const normal = codex(base);
    respond = (c, reply, notify, fail) => {
        if (c.method === 'thread/turns/list') return reply({ data: [{ id: 'old' }], nextCursor: 'older' });
        if (c.method === 'thread/items/list')
            return reply({
                data: [
                    { turnId: 'old', item: { type: 'agentMessage', text: 'a'.repeat(2500) } },
                    { turnId: 'foreign', item: { type: 'agentMessage', text: 'wrong turn' } },
                    { turnId: 'old', item: { type: 'commandExecution', command: 'ignore' } },
                    {
                        turnId: 'old',
                        item: {
                            type: 'userMessage',
                            content: [
                                { type: 'text', text: 'preview only' },
                                { type: 'image', url: 'ignore' },
                            ],
                        },
                    },
                ],
            });
        normal(c, reply, notify, fail);
    };
    const { ticket } = await open();
    await expect(s.external.view(ticket, 'not-listed')).rejects.toThrow();
    expect(await s.external.view(ticket, 'cx-01')).toEqual({
        messages: [
            { role: 'user', text: 'preview only' },
            { role: 'assistant', text: 'a'.repeat(2400) },
        ],
        clipped: true,
    });
    expect(forMethod('thread/read')[0].params.includeTurns).toBe(false);
    expect(s.db.state.threads).toHaveLength(0);
    expect(forMethod('thread/resume')).toHaveLength(0);
    const t = await s.external.attach(ticket, choose());
    expect(t.externalOrigin?.historyMode).toBe('truncated');
    expect(raw).not.toHaveBeenCalled();
    expect(s.db.logs[t.id] ?? []).toHaveLength(0);
    expect(JSON.stringify(s.snapshot(false))).not.toContain('preview only');
    expect(prompts()).toHaveLength(0);
});
test('S1-04 · ACP preview rejects permissions, discards unrelated chunks and closes only its isolated handle', async () => {
    respond = ({ method }, reply, notify) => {
        if (method === 'initialize') reply(agyHello());
        if (method === 'session/list') reply({ sessions: [list()] });
        if (method === 'session/load') {
            const chunk = (sessionId: string, sessionUpdate: string, text: string) =>
                notify('session/update', {
                    sessionId,
                    update: { sessionUpdate, content: { type: 'text', text } },
                });
            chunk('another', 'user_message_chunk', 'hidden');
            chunk('acp-01', 'agent_thought_chunk', 'hidden');
            chunk('acp-01', 'agent_message_chunk', 'first ');
            chunk('acp-01', 'agent_message_chunk', 'second');
            notify('', { id: 100, method: 'session/request_permission', params: { sessionId: 'acp-01' } });
            reply({});
        }
        if (method === 'session/close') reply({});
    };
    const { ticket } = await open(acp);
    expect((await s.external.view(ticket, 'acp-01')).messages).toEqual([
        { role: 'assistant', text: 'first second' },
    ]);
    expect(forMethod('response')[0].params.result.outcome.outcome).toBe('cancelled');
    expect(forMethod('session/close').map(c => c.params)).toEqual([{ sessionId: 'acp-01' }]);
    expect(prompts()).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(0);
    expect(s.pool.size).toBe(0);
});
test('S1-05 · origin survives restart but contains no replay or pre-attach journal/checkpoint', async () => {
    const t = await attach();
    expect(t.externalOrigin).toMatchObject({
        provider: 'codex',
        sourceCwd: fs.realpathSync.native(cwd),
        sourceTitle: 'Add tests',
        remoteId: 'cx-01',
        historyMode: 'unavailable',
        checkpointStartSeq: 1,
        usageBaselineState: 'captured',
        attachMode: 'resume',
    });
    expect(s.db.logs[t.id] ?? []).toEqual([]);
    expect(history(s.db)).toEqual([]);
    service(false);
    expect(s.thread(t.id).externalOrigin).toEqual(t.externalOrigin);
    await expect(s.interactive(t.id, 'Do not send', t.options)).rejects.toThrow(tr('external.disabled'));
    expect(prompts()).toHaveLength(0);
    s.remove(t.id);
    expect(s.db.state.threads).toHaveLength(0);
});
test.each([
    ['waitingOnApproval', 'approval'],
    ['waitingOnUserInput', 'input'],
    ['', 'active'],
])(
    'S1-06 · active flags (%s) block both takeover paths, including a flip on recheck',
    async (flag, activity) => {
        let active = true;
        const live = row('cx-01', { status: { type: 'active', activeFlags: flag ? [flag] : [] } });
        respond = ({ method }, reply) => {
            if (method === 'initialize') reply(cxHello);
            if (method === 'thread/list') reply({ data: [active ? live : row()] });
            if (method === 'thread/read') reply({ thread: live });
        };
        const a = await open();
        expect(a.page.rows[0].activity).toBe(activity);
        await expect(s.external.attach(a.ticket, choose())).rejects.toThrow(tr('external.externalBusy'));
        active = false;
        const b = await open();
        await expect(s.external.attach(b.ticket, choose('fork'))).rejects.toThrow(
            tr('external.externalBusy'),
        );
        expect(forMethod('thread/read')).toHaveLength(1);
        expect(calls.some(c => /interrupt|resume|fork/.test(c.method))).toBe(false);
        expect(s.db.state.threads).toEqual([]);
    },
);
test('S1-07 · confirmation is bound to the observed project, home, remote ID, options and working directory', async () => {
    const { ticket } = await open();
    await expect(s.external.attach(ticket, { ...choose(), confirmed: false as true })).rejects.toThrow(
        tr('external.ackRequired'),
    );
    await expect(s.external.attach(ticket, { ...choose(), permission: 'full' } as any)).rejects.toThrow();
    await expect(s.external.attach(ticket, { ...choose(), model: 'not-offered' })).rejects.toThrow(
        tr('external.wrongModel'),
    );
    await expect(s.external.attach(ticket, choose('resume', 'invented'))).rejects.toThrow();
    cx.home = path.join(root, 'changed');
    await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.mismatch'));
    cx.home = '';
    const normal = respond;
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/read'
            ? reply({ thread: row('cx-01', { cwd: root }) })
            : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose())).rejects.toThrow();
    expect(forMethod('thread/resume')).toHaveLength(0);
    respond = normal;
    const t = await attach();
    cx.args = ['changed'];
    await expect(s.interactive(t.id, 'Stop', t.options)).rejects.toThrow(tr('external.mismatch'));
    expect(prompts()).toHaveLength(0);
});
test('S1-08 · double click locks, aliases of one home and archives reuse the same thread, but forks are distinct', async () => {
    const { ticket } = await open();
    const pending = s.external.attach(ticket, choose());
    await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.busy'));
    const t = await pending;
    expect(s.db.state.threads).toHaveLength(1);
    const alias = { ...cx, id: uuid() };
    s.db.settings.islands.push(alias);
    const live = await open(alias);
    expect(live.page.rows[0].linked).toMatchObject({ id: t.id, archived: false });
    await expect(s.external.attach(live.ticket, choose())).rejects.toThrow(tr('external.linked'));
    alias.home = path.join(root, 'other');
    expect((await open(alias)).page.rows[0].linked).toBeUndefined();
    s.archive(t.id, true);
    const archived = await open();
    expect(archived.page.rows[0].linked).toMatchObject({ id: t.id, archived: true });
    await expect(s.external.attach(archived.ticket, choose())).rejects.toThrow(tr('external.archived'));
    s.archive(t.id, false);
    const forks = [await attach(cx, 'fork'), await attach(cx, 'fork')];
    expect(forks.map(f => f.remote)).toEqual(['cx-01-f1', 'cx-01-f2']);
    for (const f of forks) expect(f.externalOrigin?.forkedFromId).toBe('cx-01');
    expect(forMethod('thread/resume')).toHaveLength(1);
});
test('S1-09/10 · native model is not replaced by island defaults, extra roots, automatic access or MCP', async () => {
    respond = codex(base, [first]);
    cx.defaultPermission = 'full';
    cx.model = 'island-default';
    s.db.state.projects[0].extra = [root];
    const t = await attach();
    expect(t.options).toEqual({ model: '', permission: 'ask', effort: '' });
    expect(t.externalOrigin?.actualModel).toBe('gpt-6.3-terra');
    expect(t.allowCommands).toBeUndefined();
    expect(t.autoResume).toBe(false);
    expect(s.extraDirs(t)).toEqual([]);
    await send(t);
    for (const { params: p } of forMethod('thread/resume')) {
        expect(p).toMatchObject({
            excludeTurns: true,
            approvalPolicy: 'untrusted',
            sandbox: 'workspace-write',
        });
        expect(p).not.toHaveProperty('model');
        expect(JSON.stringify(p)).not.toContain('mcp_servers');
    }
    const p = forMethod('turn/start')[0].params;
    expect(p).not.toHaveProperty('model');
    expect(p.sandboxPolicy.writableRoots).toEqual([cwd]);
    expect(p.input).toHaveLength(1);
    expect(s.db.logs[t.id].some(e => e.kind === 'model' && e.data.name === 'gpt-6.3-terra')).toBe(true);
    expect(cx.model).toBe('island-default');
    expect(s.db.state.threads).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'raw', t.id + '.jsonl'))).toBe(false);
});
test('S1-09 · explicit model must exist and be acknowledged; a reported permission escalation fails closed', async () => {
    s.models[cx.id] = [{ model: 'choice', default: false, efforts: [] }];
    const { ticket } = await open();
    const normal = respond;
    const choice = { ...choose(), model: 'choice' };
    let override: object = { model: 'other' };
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/resume'
            ? reply({ thread: row(), model: 'choice', ...cxAccess(), ...override })
            : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choice)).rejects.toThrow(tr('external.wrongModel'));
    override = { sandbox: { type: 'dangerFullAccess' } };
    await expect(s.external.attach(ticket, choice)).rejects.toThrow(tr('external.unsafeMode'));
    override = { sandbox: { ...cxAccess().sandbox, writableRoots: [cwd, root] } };
    await expect(s.external.attach(ticket, choice)).rejects.toThrow(tr('external.unsafeMode'));
    override = { approvalsReviewer: 'auto_review' };
    await expect(s.external.attach(ticket, choice)).rejects.toThrow(tr('external.unsafeMode'));
    expect(s.db.state.threads).toHaveLength(0);
    respond = normal;
    expect((await s.external.attach(ticket, choice)).options.model).toBe('choice');
});
test('S1-11/16 · 145000 → 147300 → restart → 149000 bills 4000; unlink and reattach add only 1000', async () => {
    const file = path.join(cwd, 'keep.txt');
    fs.writeFileSync(file, 'keep');
    respond = codex(base, [first]);
    let t = await attach();
    expect(tokenSum(t.baseline!)).toBe(145000);
    const one = await send(t);
    expect(tokenSum(one.total)).toBe(2300);
    expect(one.total).toMatchObject({ input: 1000, cacheRead: 1000, output: 200, reasoning: 100 });
    expect(one.context.used).toBe(42);
    service();
    t = s.thread(t.id);
    expect(tokenSum(t.baseline!)).toBe(147300);
    respond = codex(undefined, [second]);
    const two = await send(t);
    expect(tokenSum(two.live)).toBe(1700);
    expect(tokenSum(two.total)).toBe(4000);
    expect(tokenSum(t.externalOrigin!.originBaselineTokens!)).toBe(145000);
    s.remove(t.id);
    expect(s.db.removedUsage.map(r => tokenSum(r.counts!)).sort()).toEqual([1700, 2300]);
    respond = codex(second, [plusOne]);
    const again = await attach();
    expect(again.id).not.toBe(t.id);
    expect(tokenSum(again.baseline!)).toBe(149000);
    expect(tokenSum((await send(again)).total)).toBe(1000);
    await s.removeProject(project);
    expect(history(s.db).reduce((sum, r) => sum + tokenSum(r.counts!)!, 0)).toBe(5000);
    expect(calls.some(c => /delete|archive|interrupt/.test(c.method))).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('keep');
});
test('S1-11 · a missing initial counter marks turn 1 unreported, not 147300; no stale totals across a gap', async () => {
    respond = codex(undefined, [first, second, undefined, plusOne]);
    const t = await attach();
    expect(t.externalOrigin?.usageBaselineState).toBe('unknown');
    const one = await send(t);
    expect(one.missing).toBe(1);
    expect(tokenSum(one.total)).toBeUndefined();
    expect(tokenSum((await send(t)).total)).toBe(1700);
    await send(t);
    expect(t.baseline).toBeUndefined();
    const last = await send(t);
    expect(last.missing).toBe(3);
    expect(tokenSum(last.total)).toBe(1700);
});
test.each([true, false])(
    'S1-11 · fork zeroed=%s and malformed/reversed counters do not import parent tokens',
    async reset => {
        respond = codex(reset ? zero : base, [
            reset ? token(2000, 300, 1000, 100) : first,
            zero,
            { inputTokens: 999999 },
        ]);
        const t = await attach(cx, 'fork');
        expect(tokenSum((await send(t)).total)).toBe(2300);
        expect((await send(t)).missing).toBe(1);
        expect((await send(t)).missing).toBe(2);
        expect(tokenSum(ledger(s.db.logs[t.id]).total)).toBe(2300);
    },
);
function claude(remote: string, costs: number[]): Respond {
    return ({ method }, reply, notify) => {
        if (method === 'control_request') reply({ models: [], current_permission_mode: 'manual' });
        if (method === 'user') {
            notify('', {
                type: 'system',
                subtype: 'init',
                session_id: remote,
                cwd,
                model: 'claude-sonnet-5-5',
                permissionMode: 'manual',
            });
            notify('', {
                type: 'result',
                subtype: 'success',
                session_id: remote,
                is_error: false,
                total_cost_usd: costs.shift(),
                usage: { input_tokens: 10, cache_read_input_tokens: 12000, output_tokens: 250 },
            });
        }
    };
}
test.each(['resume', 'fork'] as const)(
    'S1-12 · Claude %s via UUID only; per-turn tokens, cost unknown → 0.04 → restart → 0.03',
    async mode => {
        cl.defaultPermission = 'full';
        cl.model = 'island-default';
        const source = uuid(),
            remote = mode === 'fork' ? uuid() : source;
        respond = claude(remote, [1.25, 1.29, 1.32]);
        let t = await attach(cl, mode, source);
        expect(t.remote).toBe(mode === 'fork' ? undefined : source);
        expect(prompts()).toEqual([]);
        const one = await send(t);
        expect(t.remote).toBe(remote);
        expect(t.externalOrigin?.actualModel).toBe('claude-sonnet-5-5');
        expect(tokenSum(one.total)).toBe(12260);
        expect(one.total.costUsd).toBeUndefined();
        expect(t.lastCostUsd).toBe(1.25);
        const args = forMethod('user')[0].args;
        expect(args.includes('--fork-session')).toBe(mode === 'fork');
        expect(args[args.indexOf('--resume') + 1]).toBe(source);
        expect(args[args.indexOf('--permission-mode') + 1]).toBe('manual');
        for (const key of ['--model', '--add-dir', '--mcp-config']) expect(args).not.toContain(key);
        expect((await send(t)).live.costUsd).toBeCloseTo(0.04);
        service();
        t = s.thread(t.id);
        expect(t.lastCostUsd).toBe(1.29);
        const last = await send(t);
        expect(last.live.costUsd).toBeCloseTo(0.03);
        expect(last.total.costUsd).toBeCloseTo(0.07);
        const resumed = forMethod('user')[2].args;
        expect(resumed[resumed.indexOf('--resume') + 1]).toBe(remote);
        expect(resumed).not.toContain('--fork-session');
    },
);
test('S1-12/15 · Claude returning the parent instead of a branch never binds it or silently retries', async () => {
    const source = uuid();
    respond = claude(source, [1.25]);
    const t = await attach(cl, 'fork', source);
    await expect(s.interactive(t.id, 'Keep this draft', t.options)).rejects.toThrow(tr('external.retained'));
    expect(t.remote).toBeUndefined();
    expect(t.lastCostUsd).toBeUndefined();
    expect(forMethod('user')).toHaveLength(1);
});
function acpServer(model: string, group?: string): Respond {
    let access = 'accept-edits';
    const config = () => ({
        configOptions: [
            {
                id: 'model',
                currentValue: model,
                options: group ? [{ group, options: [{ value: model }] }] : [{ value: model }],
            },
            { id: 'mode', currentValue: access, options: [{ value: 'default' }, { value: 'accept-edits' }] },
        ],
    });
    return ({ method, params: p }, reply, notify, fail) => {
        switch (method) {
            case 'initialize':
                return reply(agyHello());
            case 'session/list':
                return reply({ sessions: [list()] });
            case 'session/resume':
                return reply(config());
            case 'session/fork':
                return reply({ ...config(), sessionId: 'acp-02' });
            case 'session/set_config_option':
                access = p.value;
                return reply(config());
            case 'session/prompt':
                notify('session/update', {
                    sessionId: p.sessionId,
                    update: {
                        sessionUpdate: 'usage_update',
                        used: group ? 18000 : 42000,
                        size: 1048576,
                        cost: { currency: 'EUR', amount: 0.85 },
                    },
                });
                return reply({
                    stopReason: 'end_turn',
                    usage: group
                        ? undefined
                        : {
                              inputTokens: 3000,
                              cachedReadTokens: 38000,
                              cachedWriteTokens: 0,
                              outputTokens: 450,
                              thoughtTokens: 300,
                              totalTokens: 41450,
                          },
                });
            default:
                fail(-32601);
        }
    };
}
test.each([true, false])(
    'S1-09/10/13 · ACP preserves reported model, switches only access to default and separates context from spend (DSH=%s)',
    async dsh => {
        acp.defaultMode = 'turbo';
        acp.preset = dsh ? 'dsh' : 'antigravity';
        const model = dsh ? '["deepseek-account","deepseek-v4-pro"]' : 'gemini-4-carbon';
        acp.model = dsh ? '["deepseek-account","deepseek-v4-flash"]' : 'gemini-4-neon';
        const initial = acp.model;
        respond = acpServer(model, dsh ? 'deepseek-account' : undefined);
        const t = await attach(acp, dsh ? 'resume' : 'fork');
        expect(t.externalOrigin?.actualModel).toBe(model);
        if (dsh) {
            const card = renderToStaticMarkup(
                createElement(OriginCard, {
                    thread: t,
                    workspace: { s: s.snapshot(false) } as Workspace,
                }),
            );
            expect(card).toContain('deepseek-v4-pro');
            expect(card).not.toContain('[&quot;deepseek-account');
        }
        expect(t.options).toEqual({ permission: 'ask', model: '', effort: '' });
        expect(t.autoResume).toBe(false);
        expect(forMethod('session/set_config_option')).toHaveLength(0);
        const bill = await send(t);
        expect(acp.model).toBe(initial);
        expect(s.acp[acp.id].sessionCapabilities).toMatchObject({ list: true, resume: true, load: true });
        expect(forMethod('session/set_config_option').map(c => c.params)).toEqual([
            { sessionId: t.remote, configId: 'mode', value: 'default' },
        ]);
        expect(forMethod('session/prompt')).toHaveLength(1);
        for (const c of forMethod('session/resume')) {
            expect(c.params.mcpServers).toEqual([]);
            expect(c.params).not.toHaveProperty('model');
        }
        expect(bill.context.used).toBe(dsh ? 18000 : 42000);
        expect(tokenSum(bill.total)).toBe(dsh ? undefined : 41450);
        expect(bill.missing).toBe(dsh ? 1 : 0);
        expect(bill.estimatedInput).toBe(dsh ? 18000 : 0);
        expect(bill.total.costUsd).toBeUndefined();
        expect(
            s.db.logs[t.id].some(e => e.kind === 'model' && e.data.name.includes(dsh ? 'pro' : 'carbon')),
        ).toBe(true);
    },
);
test('S1-13 · DSH does not silently change a route to the island default', async () => {
    acp.preset = 'dsh';
    respond = acpServer('not-an-account', 'other');
    await expect(attach(acp)).rejects.toThrow(tr('external.chooseRoute'));
    expect(forMethod('session/set_config_option')).toHaveLength(0);
    expect(prompts()).toHaveLength(0);
});
test('S1-10 · an explicit default ACP mode cannot drift to accept-edits during a turn', async () => {
    const normal = acpServer('carbon');
    respond = (c, reply, notify, fail) => {
        if (c.method === 'session/prompt') {
            notify('session/update', {
                sessionId: c.params.sessionId,
                update: {
                    sessionUpdate: 'current_mode_update',
                    currentModeId: 'accept-edits',
                },
            });
            return reply({ stopReason: 'cancelled' });
        }
        return normal(c, reply, notify, fail);
    };
    const t = await attach(acp);
    await expect(s.interactive(t.id, 'Retain', { ...t.options, mode: 'default' })).rejects.toThrow(
        tr('external.retained'),
    );
    expect(forMethod('session/cancel')).toHaveLength(1);
    expect(s.db.logs[t.id].find(e => e.kind === 'turn.ended')?.data.status).toBe('failed');
});
test('S1-10 · unsafe mode after a setup reply in the same read cannot be dropped or cancel somebody else’s work', async () => {
    const normal = acpServer('carbon');
    respond = normal;
    const t = await attach(acp);
    respond = (c, reply, notify, fail) => {
        if (c.method !== 'session/resume') return normal(c, reply, notify, fail);
        reply({});
        notify('session/update', {
            sessionId: 'other',
            update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
        });
        notify('session/update', {
            sessionId: c.params.sessionId,
            update: {
                sessionUpdate: 'current_mode_update',
                currentModeId: 'accept-edits',
            },
        });
    };
    await expect(s.interactive(t.id, 'Retain', t.options)).rejects.toThrow(tr('external.retained'));
    expect(forMethod('session/prompt')).toHaveLength(0);
    expect(forMethod('session/cancel')).toHaveLength(0);
    s.remove(t.id);
    await expect(attach(acp)).rejects.toThrow(tr('external.unsafeMode'));
});
test('S1-09 · an ACP route leaving the verified account group stops its own prompt, even if the model ID is unchanged', async () => {
    acp.preset = 'dsh';
    const model = '["deepseek-account","deepseek-v4-pro"]';
    const normal = acpServer(model, 'deepseek-account');
    respond = (c, reply, notify, fail) => {
        if (c.method !== 'session/prompt') return normal(c, reply, notify, fail);
        notify('session/update', {
            sessionId: c.params.sessionId,
            update: {
                sessionUpdate: 'config_option_update',
                configOptions: [
                    {
                        id: 'model',
                        currentValue: model,
                        options: [{ group: 'other', options: [{ value: model }] }],
                    },
                ],
            },
        });
        reply({ stopReason: 'cancelled' });
    };
    const t = await attach(acp);
    await expect(s.interactive(t.id, 'Retain', t.options)).rejects.toThrow(tr('external.retained'));
    expect(forMethod('session/cancel').map(c => c.params)).toEqual([{ sessionId: t.remote }]);
});
test('S1-14 · switching projects aborts a stale list; closing during a fork cannot create or revive a thread', async () => {
    const other = path.join(root, 'beta');
    fs.mkdirSync(other);
    const beta = s.project(other);
    const normal = respond;
    let late: Reply | undefined;
    respond = (c, reply, notify, fail) => {
        if (c.method === 'thread/list' && c.cwd === other)
            return reply({ data: [row('beta', { cwd: other })] });
        if (c.method === 'thread/list' || c.method === 'thread/fork') {
            late = reply;
            return;
        }
        normal(c, reply, notify, fail);
    };
    const a = uuid(),
        b = uuid();
    const stale = expect(s.external.open(a, project, cx.id)).rejects.toThrow(tr('external.cancelled'));
    await vi.waitFor(() => expect(late).toBeDefined(), { interval: 5 });
    const page = await s.external.open(b, beta, cx.id);
    await stale;
    late!({ data: [row()] });
    await s.external.cancel(a);
    expect(page.rows.map(r => r.id)).toEqual(['beta']);
    expect(Wire.prototype.close).toHaveBeenCalledTimes(2);
    respond = normal;
    const { ticket } = await open();
    late = undefined;
    respond = (c, reply, notify, fail) => {
        if (c.method === 'thread/fork') {
            late = reply;
            return;
        }
        normal(c, reply, notify, fail);
    };
    const pending = expect(s.external.attach(ticket, choose('fork'))).rejects.toThrow(
        tr('external.cancelled'),
    );
    await vi.waitFor(() => expect(late).toBeDefined(), { interval: 5 });
    await s.external.cancel(ticket);
    await pending;
    (late as Reply | undefined)?.({ thread: row('fork', { forkedFromId: 'cx-01' }) });
    expect(s.db.state.threads).toHaveLength(0);
    expect(prompts()).toHaveLength(0);
});
test.each([
    [-32601, 'external.methodMissing'],
    [-32002, 'external.wrongSurface'],
    [-32603, 'external.notFound'],
] as const)(
    'S1-15 · ACP fork error %i is localized, with no automatic resume, load or new session',
    async (code, key) => {
        const normal = acpServer('carbon');
        respond = (c, reply, notify, fail) =>
            c.method === 'session/fork' ? fail(code) : normal(c, reply, notify, fail);
        await expect(attach(acp, 'fork')).rejects.toThrow(tr(key));
        expect(calls.some(c => /resume|load|new|prompt/.test(c.method))).toBe(false);
        expect(s.db.state.threads).toHaveLength(0);
    },
);
test.each(['codex', 'acp'])(
    'S1-15 · %s live reconnect failure rejects composer acknowledgement and cannot auto-create or replay',
    async provider => {
        const isAcp = provider === 'acp';
        const normal = isAcp ? acpServer('carbon') : respond;
        respond = normal;
        const t = await attach(isAcp ? acp : cx);
        respond = (c, reply, notify, fail) =>
            c.method.endsWith('/resume') ? fail(-32603) : normal(c, reply, notify, fail);
        await expect(s.interactive(t.id, 'Retain', t.options)).rejects.toThrow(tr('external.retained'));
        expect(calls.some(c => ['session/load', 'session/new', 'thread/start'].includes(c.method))).toBe(
            false,
        );
        expect(prompts()).toHaveLength(0);
        expect(t.remote).toBe(isAcp ? 'acp-01' : 'cx-01');
    },
);
test('S1-16 · zero-turn unlink and busy refusal use normal mutation locks, never an external delete', async () => {
    const empty = await attach();
    s.remove(empty.id);
    expect(s.db.removedUsage).toEqual([]);
    const t = await attach();
    let release: (() => void) | undefined;
    const normal = respond;
    respond = (c, reply, notify, fail) => {
        if (c.method === 'turn/start') {
            release = () => complete(reply, notify, c.params.threadId, first);
            return;
        }
        normal(c, reply, notify, fail);
    };
    const turn = s.interactive(t.id, 'First', t.options);
    await vi.waitFor(() => expect(release).toBeDefined(), { interval: 5 });
    await expect(s.interactive(t.id, 'Second', t.options)).rejects.toThrow();
    expect(() => s.remove(t.id)).toThrow('THREAD_BUSY');
    await expect(s.removeProject(project)).rejects.toThrow();
    expect(prompts()).toHaveLength(1);
    release!();
    await turn;
    s.remove(t.id);
    expect(calls.some(c => /delete|archive|interrupt/.test(c.method))).toBe(false);
});
test('S1-15 · an invalid Codex turn ID cannot acknowledge or clear a staged draft', async () => {
    const normal = respond;
    const t = await attach();
    respond = (c, reply, notify, fail) =>
        c.method === 'turn/start' ? reply({ turn: { id: '' } }) : normal(c, reply, notify, fail);
    await expect(s.interactive(t.id, 'Retain', t.options)).rejects.toThrow(tr('external.retained'));
    expect(forMethod('turn/start')).toHaveLength(1);
    expect(t.remote).toBe('cx-01');
});

test('S1-05 · source and local checkpoint boundary are explicit; no checkpoint work is scheduled on view or attach', async () => {
    s.db.settings.checkpoints.enabled = true;
    const capture = vi
        .spyOn(s.checkpoints, 'capture')
        .mockImplementation(async (_thread, turn, phase) => ({ phase, commit: turn + ':' + phase, ms: 2 }));
    respond = codex(base, [first]);
    const t = await attach(cx, 'fork');
    expect(capture).not.toHaveBeenCalled();
    const card = renderToStaticMarkup(
        createElement(OriginCard, { thread: t, workspace: { s: s.snapshot(false) } as Workspace }),
    );
    for (const value of [
        'cx-01',
        'cx-01-f1',
        'Add tests',
        'gpt-6.3-terra',
        tr('external.notViewed'),
        tr('external.checkpoint'),
        tr('external.forkWarn'),
    ])
        expect(card).toContain(value);
    await send(t);
    await vi.waitFor(() => expect(capture.mock.calls.map(x => x[2])).toEqual(['before', 'after']), {
        interval: 5,
    });
    const events = s.db.logs[t.id].filter(e => e.kind === 'checkpoint');
    expect(events.map(e => e.data.phase)).toEqual(['before', 'after']);
    expect(events[0].seq).toBeGreaterThanOrEqual(t.externalOrigin!.checkpointStartSeq);
});

test('S1-06 · active on first send, missing capability or a changed source at confirmation never starts a turn', async () => {
    const normal = respond;
    const { ticket } = await open();
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/read'
            ? reply({ thread: row('cx-01', { updatedAt: 1700000001 }) })
            : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.changed'));
    respond = (c, reply, notify, fail) =>
        c.method === 'initialize' ? reply({ userAgent: 'old' }) : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.unavailable'));
    expect(forMethod('thread/resume')).toHaveLength(0);
    respond = normal;
    const t = await attach();
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/read'
            ? reply({ thread: row('cx-01', { status: { type: 'active' } }) })
            : normal(c, reply, notify, fail);
    await expect(s.interactive(t.id, 'Review first', t.options)).rejects.toThrow(tr('external.retained'));
    expect(forMethod('thread/resume')).toHaveLength(1);
    expect(calls.some(c => c.method === 'turn/interrupt' || c.method === 'turn/start')).toBe(false);
});

test('S1-07 · ACP scope changes cannot leak replays and a retracted capability cannot become an automatic load', async () => {
    const normal = acpServer('carbon');
    respond = normal;
    const { ticket } = await open(acp);
    respond = (c, reply, notify, fail) =>
        c.method === 'session/load' ? reply({ sessionId: 'other' }) : normal(c, reply, notify, fail);
    await expect(s.external.view(ticket, 'acp-01')).rejects.toThrow(tr('external.badSession'));
    expect(forMethod('session/close')).toHaveLength(0);
    respond = (c, reply, notify, fail) =>
        c.method === 'initialize' ? reply(agyHello({ list: {} })) : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose('resume', 'acp-01'))).rejects.toThrow(
        tr('external.unavailable'),
    );
    expect(s.db.state.threads).toHaveLength(0);
    expect(forMethod('session/resume')).toHaveLength(0);
    expect(forMethod('session/load')).toHaveLength(1);
});

test('S1-08 · a local thread created during the remote recheck wins; no second binding or prompt', async () => {
    const normal = respond;
    const { ticket } = await open();
    respond = (c, reply, notify, fail) => {
        if (c.method === 'thread/read') s.thread(s.create(project, cx.id)).remote = 'cx-01';
        normal(c, reply, notify, fail);
    };
    await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.linked'));
    expect(s.db.state.threads).toHaveLength(1);
    expect(forMethod('thread/resume')).toHaveLength(0);
    expect(prompts()).toHaveLength(0);
});

test('S1-08 · until a Claude branch has its own ID, concurrent use of the same parent is blocked', async () => {
    const source = uuid(),
        branch = uuid();
    const a = await attach(cl, 'fork', source),
        b = await attach(cl, 'fork', source);
    const normal = claude(branch, [1.25]);
    let finish: (() => void) | undefined;
    respond = (...args) => {
        if (args[0].method === 'user') finish = () => normal(...args);
        else normal(...args);
    };
    const sent = s.interactive(a.id, 'Branch A', a.options);
    await vi.waitFor(() => expect(finish).toBeDefined(), { interval: 5 });
    await expect(s.interactive(b.id, 'Branch B', b.options)).rejects.toThrow(tr('external.busy'));
    await expect(attach(cl, 'resume', source)).rejects.toThrow(tr('external.busy'));
    expect(prompts()).toHaveLength(1);
    finish!();
    await sent;
    expect(a.remote).toBe(branch);
    expect(b.remote).toBeUndefined();
});

test('S1-09 · ACP receives grouped selectors in a notification and rejects another session’s or an unsafe mode', async () => {
    acp.preset = 'dsh';
    const model = '["deepseek-account","deepseek-v4-pro"]';
    const config = {
        sessionUpdate: 'config_option_update',
        configOptions: [
            {
                id: 'model',
                currentValue: model,
                options: [{ group: 'deepseek-account', options: [{ value: model }] }],
            },
        ],
    };
    const normal = acpServer(model, 'deepseek-account');
    let remote = 'other',
        unsafe = false;
    respond = (c, reply, notify, fail) => {
        if (c.method !== 'session/resume') return normal(c, reply, notify, fail);
        notify('session/update', { sessionId: remote, update: config });
        if (unsafe)
            reply({ modes: { availableModes: [{ id: 'accept-edits' }], currentModeId: 'accept-edits' } });
        else reply({});
    };
    await expect(attach(acp)).rejects.toThrow(tr('external.chooseRoute'));
    remote = 'acp-01';
    unsafe = true;
    await expect(attach(acp)).rejects.toThrow(tr('external.unsafeMode'));
    unsafe = false;
    const t = await attach(acp);
    expect(t.externalOrigin?.actualModel).toBe(model);
    expect((await send(t)).missing).toBe(1);
    expect(forMethod('session/set_config_option')).toHaveLength(0);
});
test('S1-11 · fresh pre-prompt counter after reconnect supersedes an old snapshot without billing the gap', async () => {
    const t = await attach();
    respond = codex(second, [plusOne]);
    const l = await send(t);
    expect(tokenSum(t.externalOrigin!.originBaselineTokens!)).toBe(145000);
    expect(tokenSum(l.total)).toBe(1000);
    expect(tokenSum(l.live)).toBe(1000);
});
test('S1-12 · Claude replay and foreign chunks never enter the journal, native parent history cannot set a cost base', async () => {
    const source = uuid();
    const normal = claude(source, [1.25]);
    respond = (c, reply, notify, fail) => {
        if (c.method === 'user') {
            notify('', {
                type: 'assistant',
                session_id: source,
                message: { content: [{ type: 'text', text: 'pre-init' }] },
            });
            notify('', { type: 'system', subtype: 'init', session_id: source, cwd, model: 'local' });
            notify('', {
                type: 'control_request',
                request_id: 'not-this-turn',
                session_id: source,
                parent_tool_use_id: 'old',
                request: { subtype: 'can_use_tool', tool_name: 'Write', input: {} },
            });
            for (const fields of [
                { session_id: source, isReplay: true },
                { session_id: uuid() },
                { session_id: source, parent_tool_use_id: 'old' },
            ])
                notify('', {
                    ...fields,
                    type: 'assistant',
                    message: {
                        id: 'previous',
                        model: 'old',
                        usage: { input_tokens: 555555 },
                        content: [{ type: 'text', text: 'historical message' }],
                    },
                });
            notify('', {
                type: 'result',
                session_id: source,
                isReplay: true,
                total_cost_usd: 1.2,
                subtype: 'success',
            });
            notify('', {
                type: 'result',
                session_id: source,
                subtype: 'success',
                total_cost_usd: 1.25,
                usage: { input_tokens: 10, output_tokens: 8 },
            });
        } else normal(c, reply, notify, fail);
    };
    const t = await attach(cl, 'resume', source);
    const l = await send(t);
    expect(l.total.costUsd).toBeUndefined();
    expect(tokenSum(l.total)).toBe(18);
    expect(forMethod('control_response').map(c => c.params.response)).toContainEqual(
        expect.objectContaining({
            request_id: 'not-this-turn',
            response: expect.objectContaining({ behavior: 'deny' }),
        }),
    );
    expect(JSON.stringify(s.db.logs[t.id])).not.toMatch(/pre-init|historical message|555555/);
});
test('S1-12 · an endpoint can only start fresh via a manual summary; no inherited dollar amounts', async () => {
    cl.preset = 'deepseek';
    const t = await s.external.handoff(project, cl.id, cl.id);
    respond = claude(uuid(), [1.25]);
    const l = await send(t);
    expect(tokenSum(l.total)).toBe(12260);
    expect(l.total.costUsd).toBeUndefined();
    expect(t.lastCostUsd).toBeUndefined();
    expect(forMethod('user')[0].args).not.toContain('--resume');
});
test('S1-14 · a timeout invalidates the ticket and late history cannot be committed', async () => {
    const { ticket } = await open();
    const normal = respond;
    let late: Reply | undefined;
    respond = (c, reply, notify, fail) => {
        if (c.method === 'thread/turns/list') {
            late = reply;
            return;
        }
        normal(c, reply, notify, fail);
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const rejected = expect(s.external.view(ticket, 'cx-01')).rejects.toThrow(tr('external.timedOut'));
        await vi.advanceTimersByTimeAsync(60001);
        await rejected;
        expect(late).toBeDefined();
        late!({ data: [{ id: 'old' }] });
        await expect(s.external.attach(ticket, choose())).rejects.toThrow(tr('external.cancelled'));
        expect(forMethod('thread/items/list')).toHaveLength(0);
        expect(Wire.prototype.close).toHaveBeenCalledTimes(2);
    } finally {
        vi.useRealTimers();
    }
});
test('S1-15 · a bad fork response is not an original, and a method rejected by the peer stays unavailable', async () => {
    const { ticket } = await open();
    const normal = respond;
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/fork' ? reply({ thread: row(), ...cxAccess() }) : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose('fork'))).rejects.toThrow(tr('external.badSession'));
    respond = (c, reply, notify, fail) =>
        c.method === 'thread/fork' ? fail(-32601) : normal(c, reply, notify, fail);
    await expect(s.external.attach(ticket, choose('fork'))).rejects.toThrow(tr('external.methodMissing'));
    await expect(s.external.attach(ticket, choose('fork'))).rejects.toThrow(tr('external.unavailable'));
    expect(forMethod('thread/fork')).toHaveLength(2);
    expect(forMethod('thread/resume')).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(0);
});
