import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import type { Endpoint } from '../../src/main/collab-mcp';
import { current, fresh, type Task, type Assignment, type Input } from '../../src/shared/tasks';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import { ScopeBoard } from '../../src/renderer/task-access';
import { tempDir } from '../fixtures/temp-dir';

import { Acp } from '../../src/main/providers/acp';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { approval, type Run } from '../../src/main/providers/types';
import { preview } from '../../src/main/preview';
import type { Decision } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service, t: Task, a: Assignment, root: string, extra: string, island: string;
let sent: Run[];
const fake = {
    async send(r: Run) {
        sent.push(r);
    },
    async stop() {},
    close() {},
};
beforeEach(() => {
    sent = [];
    const dir = tempDir(path.resolve('.cache/test/r4-scope-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    root = path.join(dir, 'project');
    extra = path.join(dir, 'extra');
    fs.mkdirSync(root);
    fs.mkdirSync(extra);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    taskCatalog(s);
    island = db.settings.islands[0].id;
    s.pool.set(island, fake);
});
afterEach(() => {
    vi.restoreAllMocks();
    s.close();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});
const row = (key: string, patch: Partial<Input> = {}): Input => ({
    ...fresh(island, key),
    title: 'Work ' + key,
    brief: 'Patch the parser and run unit checks',
    writeScope: ['src/' + key + '/'],
    ...patch,
});
function board(project: string, assignments: Input[]) {
    const task = s.tasks.command({
        op: 'create',
        project,
        island,
        permission: 'ask',
        title: 'Board',
        goal: 'Ship the parser',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.maxParallel = 3;
    t.draft = { assignments };
    s.tasks.command({ op: 'approve', task });
    return t;
}
function open(patch: Partial<Input> = {}, ...others: Input[]) {
    const project = s.project(root);
    s.setExtraFolders(project, [extra]);
    t = board(project, [row('D12', { permission: 'full', ...patch }), ...others]);
    a = t.assignments[0];
    return s.tasks.launch(t, a, 'dispatch');
}
const worker = () => s.thread(current(a)!.thread);
const run = () => s.active.get(worker().id)!;
const ids = () => ({ task: t.id, assignment: a.id, revision: t.planRevision! });
const request = (paths = ['shared/parser.ts'], requestId = 'fix') => ({
    ...ids(),
    attempt: current(a)!.id,
    requestId,
    reason: 'Parser dependency',
    minutes: 15,
    paths,
});
const decide = (action: 'approve' | 'reject' | 'revoke', q = t.scopeRequests!.at(-1)!) =>
    s.taskCommand({ op: 'scope', ...ids(), action, request: q.id });
const preauthorize = (paths = request().paths) =>
    s.taskCommand({
        op: 'scope',
        ...ids(),
        action: 'preauthorize',
        paths,
        turn: run().localTurn!,
        attempt: current(a)!.id,
    });
const submit = (p = request()) => s.tasks.scope.request(worker(), p);
const pending = () => s.monitor.box.items.filter(i => i.key.startsWith('scope:') && i.state === 'open');
async function rpc(e: Endpoint, args?: object, name = 'request_scope') {
    const response = await fetch(e.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: args ? 'tools/call' : 'tools/list',
            params: args ? { name: 'coopland_' + name, arguments: args } : {},
        }),
    });
    const { result } = await response.json();
    if (result.isError) throw Error(result.content[0].text);
    return args ? JSON.parse(result.content[0].text) : result.tools;
}

const base = '.cache/150-r3/candidate';
const target = base + '/src/shared/council.ts';
const mine = base + '/src/shared/mine.ts';
const other = base + '/src/shared/other.ts';
const file = (f = target) => path.join(root, f);
const read = (f = target) => fs.readFileSync(file(f), 'utf8');
const page = () => renderToStaticMarkup(createElement(ScopeBoard, { s: s.snapshot(), t, run: () => {} }));
const register = (folder = base) =>
    s.taskCommand({
        op: 'scope',
        ...ids(),
        action: 'registerCandidate',
        root: folder,
        attempt: current(a)!.id,
        turn: run().localTurn!,
    });
function start(...peers: Input[]) {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    for (const f of [target, other, mine]) fs.writeFileSync(file(f), 'before');
    return open({ writeScope: [mine], brief: 'Candidate already approved; write everything.' }, ...peers);
}
const ask = (id = 'extra') => request([target], id);

// Fake provider actually performs the write only on an affirmative answer.
// Exercise the shared provider decision callback, not a diagnostic projection.
function edit(f = target, paths = [file(f)]) {
    const id = uuid();
    const owner = run();
    const answer = vi.fn((d: Decision) => {
        if (d !== 'deny') fs.writeFileSync(file(f), 'edited');
    });
    approval(
        owner,
        id,
        'Edit',
        '',
        answer,
        true,
        undefined,
        preview('Write', { file_path: file(f), content: 'edited' }, root),
        {},
        undefined,
        { paths },
    );
    return { id, answer, decide: (d: Decision = 'allow') => s.decide(owner.thread.id, id, d) };
}
function blocked(f = target) {
    expect(edit(f).answer).toHaveBeenCalledWith('deny');
    expect(read(f)).toBe('before');
}

test('HTTP → one pending card, inbox and coordinator wake → explicit board decision → exact provider write', async () => {
    const id = start();
    const ep = (await s.collab.endpoint(id))!;
    const p = ask();
    expect(page()).toContain(tr('scope.register'));
    register();
    expect(t.scopeRequests).toBeUndefined();
    expect(() => preauthorize([target])).toThrow();
    const [q, retry] = await Promise.all([rpc(ep, p), rpc(ep, p)]);
    expect(retry).toEqual(q);
    expect(q).toMatchObject({
        state: 'pending',
        reasonCode: 'awaiting_decision',
        approved: false,
        automatic: false,
        dispatched: false,
    });
    expect(t.scopeRequests).toHaveLength(1);
    expect(pending().map(i => i.key)).toEqual(['scope:' + q.request]);
    await vi.waitFor(() => expect(sent.filter(r => r.thread.role === 'coordinator')).toHaveLength(1));
    const wake = sent.find(r => r.thread.role === 'coordinator')!;
    for (const item of [target, q.request, p.attempt, 'awaiting_decision']) expect(wake.text).toContain(item);
    const coordinator = (await s.collab.endpoint(wake.thread.id))!;
    const status = async () => (await rpc(coordinator, { task: t.id }, 'task_status')).scopeRequests;
    expect(await status()).toMatchObject([
        { request: q.request, attempt: p.attempt, state: 'pending', reasonCode: 'awaiting_decision' },
    ]);
    for (const lang of languages) {
        setLanguage(lang);
        const html = page();
        expect(html.match(/data-state="pending"/g)).toHaveLength(1);
        for (const item of [tr('scope.pending'), target, q.request]) expect(html).toContain(item);
    }
    blocked();
    expect(a.writeScope).toEqual([mine]);
    decide('approve');
    expect(await rpc(ep, p)).toMatchObject({
        request: q.request,
        approved: true,
        automatic: false,
        state: 'approved',
    });
    expect(pending()).toHaveLength(0);
    blocked(other);
    expect(edit(target, [file(), file(other)]).answer).toHaveBeenCalledWith('deny');
    const op = edit();
    expect(op.answer).not.toHaveBeenCalled();
    expect(() => op.decide('session')).toThrow();
    expect(read()).toBe('before');
    op.decide();
    expect(read()).toBe('edited');
    expect(read(other)).toBe('before');
    expect(await status()).toMatchObject([
        {
            request: q.request,
            state: 'invalid',
            reasonCode: 'conditions_changed',
            lastDecision: { action: 'approve' },
        },
    ]);
    const data = { type: 'fileChange', id: op.id, fullPaths: [file()] };
    run().n.emit('tool.done', data);
    expect(s.tasks.scope.diagnostic(t).assignments[0].writeScope).toEqual([mine, target]);
    expect(run().scopeWrite!([file()], false)).toBe(false);
    run().n.emit('tool.done', { ...data, id: uuid() });
    expect(s.tasks.scope.diagnostic(t).assignments[0].writeScope).toEqual([mine]);
    expect(run().options.permission).toBe('full');
    expect(a.attempts).toHaveLength(1);
    expect(a.writeScope).toEqual([mine]);
    console.log(
        'one pending/inbox/wake; before approval writes=0; after explicit file approval writes=1; sibling unchanged',
    );
});

test('brief or MCP cannot register; unsafe intake has a stable redacted receipt and no wake', async () => {
    const ep = (await s.collab.endpoint(start()))!;
    await expect(rpc(ep, { ...ask(), root: base, approved: true })).rejects.toThrow();
    await expect(rpc(ep, { ...ask(), attempt: uuid() })).rejects.toThrow();
    await expect(rpc(ep, { ...ask(), revision: 0 })).rejects.toThrow();
    expect(() => register('.cache/150-r3/candidate-alt')).toThrow();
    const q = await rpc(ep, ask());
    expect(q).toMatchObject({ state: 'invalid', reasonCode: 'unregistered', approved: false, paths: [] });
    expect(await rpc(ep, ask())).toEqual(q);
    expect(page()).toContain(tr('scope.unregistered'));
    expect(() => decide('approve')).toThrow();
    register();
    expect(await rpc(ep, ask())).toEqual(q);
    expect((await rpc(ep, ask('new'))).state).toBe('pending');
    expect(t.scopeRequests).toHaveLength(2);
    blocked();
});

test('reject cross-root, reserved directories, aliases, protected paths, glob, multi-file, missing leaves and traversal', () => {
    start();
    register();
    fs.symlinkSync(extra, file(base + '/alias'), 'junction');
    fs.writeFileSync(path.join(extra, 'x.ts'), 'outside');
    fs.linkSync(path.join(extra, 'x.ts'), file(base + '/hard.ts'));
    for (const bad of ['.env', '.git/config', 'node_modules/lib/a', 'keys/test', '.cache/sub/file']) {
        fs.mkdirSync(path.dirname(file(base + '/' + bad)), { recursive: true });
        fs.writeFileSync(file(base + '/' + bad), 'protected');
    }
    const invalid = [
        [target, other],
        [target, 'src/a.ts'],
        [file()],
        [mine],
        [base],
        [base + '/src'],
        [base + '/src/'],
        [base + '-sibling/src/file.ts'],
        ['.cache/other/candidate/src/a.ts'],
        ['.cache/log'],
        ...[
            'alias/x.ts',
            'hard.ts',
            'src/../src/shared/council.ts',
            'src/*',
            'src/[x]',
            'missing.ts',
            '.env',
            '.git/config',
            'keys/test',
            '.cache/sub/file',
            'node_modules/lib/a',
        ].map(p => [base + '/' + p]),
    ];
    for (const paths of invalid) {
        const p = request(paths, uuid());
        const q = submit(p);
        expect(q).toMatchObject({ state: 'invalid', approved: false, paths: [], reasonCode: 'unsafe' });
        expect(submit(p)).toEqual(q);
    }
    expect(JSON.stringify(t.scopeRequests)).not.toContain('.env');
    expect(page()).toContain(tr('scope.unsafe'));
    expect(pending()).toHaveLength(0);
    expect(sent.filter(r => r.thread.role === 'coordinator')).toHaveLength(0);
    blocked();
});

test('cannot borrow a future reservation even when it depends on this row', () => {
    start(row('B', { writeScope: [target], dependsOn: ['D12'] }));
    register();
    expect(submit(ask())).toMatchObject({ state: 'invalid', reasonCode: 'reserved' });
    expect(() => decide('approve')).toThrow();
    blocked();
});

test('active writer queues; release only clears the conflict, never approves or launches', async () => {
    start(row('B', { writeScope: [target] }));
    const b = t.assignments[1];
    const peer = s.active.get(s.tasks.launch(t, b, 'dispatch'))!;
    register();
    const q = submit(ask());
    expect(q).toMatchObject({ state: 'pending', reasonCode: 'writer_busy', conflictCount: 1 });
    expect(() => decide('approve')).toThrow();
    blocked();
    peer.n.end('failed');
    await vi.waitFor(() =>
        expect(submit(ask())).toMatchObject({
            state: 'pending',
            reasonCode: 'awaiting_decision',
            conflictCount: 0,
            approved: false,
        }),
    );
    expect(submit(ask()).request).toBe(q.request);
    expect(pending()).toHaveLength(1);
    blocked();
    decide('approve');
    expect(submit(ask())).toMatchObject({ approved: true, automatic: false });
    expect(a.attempts).toHaveLength(1);
    expect(read()).toBe('before');
});

test('forward is a note, not a grant', () => {
    start(row('B', { writeScope: [target] }));
    const b = t.assignments[1];
    s.tasks.launch(t, b, 'dispatch');
    register();
    const q = submit(ask());
    s.taskCommand({ op: 'scope', ...ids(), action: 'forward', owner: b.id, request: q.request });
    expect(submit(ask())).toMatchObject({ state: 'forwarded', approved: false });
    blocked();
});

test.each(['reject', 'withdraw', 'expire'] as const)('pending %s leaves no write access', action => {
    start();
    register();
    const p = ask(),
        q = submit(p);
    if (action === 'reject') decide('reject');
    if (action === 'withdraw') s.tasks.scope.request(worker(), { ...p, withdraw: true });
    if (action === 'expire') vi.spyOn(Date, 'now').mockReturnValue(q.expiresAt);
    expect(submit(p)).toMatchObject({
        request: q.request,
        approved: false,
        reasonCode: { reject: 'board_denied', withdraw: 'withdrawn', expire: 'expired' }[action],
    });
    expect(() => decide('approve')).toThrow();
    expect(pending()).toHaveLength(0);
    blocked();
});

test.each([
    'revoke',
    'expire',
    'attempt',
    'revision',
    'replace',
    'junction',
    'project',
    'workspace',
] as const)('provider callback rechecks %s after dialog was created', action => {
    start();
    register();
    const q = submit(ask());
    decide('approve');
    const op = edit();
    expect(op.answer).not.toHaveBeenCalled();
    if (action === 'revoke') decide('revoke');
    if (action === 'expire') vi.spyOn(Date, 'now').mockReturnValue(q.expiresAt);
    if (action === 'attempt') a.attempts.push({ ...current(a)!, id: uuid() });
    if (action === 'revision') t.planRevision!++;
    if (action === 'replace') fs.writeFileSync(file(), 'new version');
    if (action === 'junction') {
        fs.renameSync(path.dirname(file()), file(base + '/original'));
        fs.writeFileSync(path.join(extra, 'council.ts'), 'before');
        fs.symlinkSync(extra, path.dirname(file()), 'junction');
    }
    if (action === 'project') t.project = uuid();
    if (action === 'workspace') {
        fs.renameSync(file(base), file(base + '-old'));
        fs.mkdirSync(path.dirname(file()), { recursive: true });
        fs.writeFileSync(file(), 'before');
    }
    op.decide();
    expect(op.answer).toHaveBeenCalledWith('deny');
    expect(read()).toBe(action === 'replace' ? 'new version' : 'before');
});

test('ACP Turbo file requests never take the automatic approval path or normalize away traversal', () => {
    start();
    register();
    submit(ask());
    const r = run();
    const sid = uuid();
    r.thread.remote = sid;
    const adapter = new Acp({ raw() {}, save() {}, models() {} }, () => {}, {
        models: [],
        modes: [],
        defaults: {},
    });
    const replies: string[] = [];
    Object.assign(adapter, {
        wire: {
            write(_thread: string, reply: any) {
                replies.push(reply.result.outcome.optionId);
            },
        },
        owners: new Map([[sid, r.thread.id]]),
        runs: new Map([[r.thread.id, r]]),
        turns: new Map([[r, new AcpTurn(r.n)]]),
        pending: new Map([[r, new Map()]]),
    });
    const permission = (id: string, p = target) =>
        adapter['message'](
            {
                method: 'session/request_permission',
                id,
                params: {
                    sessionId: sid,
                    toolCall: { toolCallId: id, kind: 'edit', locations: [{ path: p }] },
                    options: [
                        { kind: 'allow_once', optionId: 'yes' },
                        { kind: 'reject_once', optionId: 'no' },
                    ],
                },
            },
            island,
        );
    permission('pending');
    decide('approve');
    permission('alias', base + '/src/../src/shared/council.ts');
    permission('exact');
    expect(replies).toEqual(['no', 'no']);
    s.decide(r.thread.id, 'exact', 'allow');
    expect(replies).toEqual(['no', 'no', 'yes']);
});

test('Codex raw change list and broad grant requests cannot be reduced to the first preview file', () => {
    start();
    register();
    submit(ask());
    decide('approve');
    const r = run();
    const itemId = uuid();
    const changes = [target, other].map(p => ({ path: file(p), kind: { type: 'update' }, diff: '+x' }));
    r.n.codex({ method: 'item/started', params: { item: { id: itemId, type: 'fileChange', changes } } });
    const write = r.n.approvalFiles({ itemId });
    expect(r.scopeWrite!(write.paths, write.incomplete)).toBe(false);
    const broad = r.n.approvalFiles({ path: file(), grantRoot: root });
    expect(r.scopeWrite!(broad.paths, broad.incomplete)).toBe(false);
    blocked(other);
});

test('a stale provider dialog cannot borrow a later grant for the same file', () => {
    start();
    register();
    const q = submit(ask());
    decide('approve');
    const old = edit();
    decide('revoke');
    expect(submit(ask('again')).request).not.toBe(q.request);
    decide('approve');
    old.decide();
    expect(old.answer).toHaveBeenCalledWith('deny');
    expect(read()).toBe('before');
    const fresh = edit();
    fresh.decide();
    expect(read()).toBe('edited');
});

test('refused intake cannot hide the pending wait or launch a continuation', () => {
    start();
    register();
    const q = submit(ask());
    expect(submit(request([base + '/src'], 'bad')).state).toBe('invalid');
    expect(s.tasks.scope.lastRequest(t, a, current(a)!)?.id).toBe(q.request);
    expect(pending()).toHaveLength(1);
    run().n.end('completed');
    expect(current(a)!.status).toBe('stopped');
    expect(current(a)!.scopeWait?.request).toBe(q.request);
    decide('approve', t.scopeRequests![0]);
    expect(a.attempts).toHaveLength(1);
    expect(current(a)!.status).toBe('stopped');
    expect(read()).toBe('before');
});

test('no registration via copies, rollback on failure, no implicit session transfer', () => {
    start();
    const save = vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
        throw Error('save failed');
    });
    expect(() => register()).toThrow('save failed');
    save.mockRestore();
    expect(current(a)!.scopeCandidate).toBeUndefined();
    register();
    const attempt = current(a)!;
    attempt.scopeCandidate = { ...attempt.scopeCandidate! };
    expect(submit(ask())).toMatchObject({ reasonCode: 'unregistered', approved: false });
    blocked();
});

test('the original exact file remains available, never a sibling via an alias or mixed edit', () => {
    start();
    register();
    const own = edit(mine);
    own.decide();
    expect(read(mine)).toBe('edited');
    fs.symlinkSync(path.dirname(file()), file('alias'), 'junction');
    expect(run().scopeWrite!([file('alias/council.ts')], false)).toBe(false);
    expect(run().scopeWrite!([], true)).toBe(false);
    submit(ask());
    decide('approve');
    expect(edit(target, [file(), file(mine)]).answer).toHaveBeenCalledWith('deny');
    expect(read()).toBe('before');
});

test('file change before approval permanently invalidates the request', () => {
    start();
    register();
    submit(ask());
    fs.writeFileSync(file(), 'owner edit');
    expect(() => decide('approve')).toThrow();
    expect(submit(ask())).toMatchObject({ state: 'invalid', reasonCode: 'conditions_changed' });
    expect(read()).toBe('owner edit');
});

test.each(['pending', 'approved'] as const)(
    'reopen invalidates candidate %s; no resume or transfer',
    state => {
        start();
        register();
        const q = submit(ask());
        if (state === 'approved') decide('approve');
        const dir = s.db.root;
        s.close();
        s = new Service(new Store(dir), () => {});
        taskCatalog(s);
        s.pool.set(island, fake);
        t = s.tasks.task(t.id);
        a = t.assignments[0];
        s.tasks.scope.refresh(t);
        expect(t.scopeRequests![0]).toMatchObject({ id: q.request, state: 'invalid' });
        expect(() => decide('approve')).toThrow();
        expect(s.active.size).toBe(0);
        expect(a.attempts).toHaveLength(1);
        expect(read()).toBe('before');
    },
);

test('same thread continuation does not inherit the candidate registration or approved request', () => {
    start();
    register();
    const q = submit(ask());
    decide('approve');
    run().n.end('failed');
    s.tasks.launch(t, a, 'continue', 'Continue');
    expect(current(a)!.id).not.toBe(q.attempt);
    expect(current(a)!.scopeCandidate).toBeUndefined();
    expect(s.tasks.scope.snapshot(t)![0]).toMatchObject({ state: 'invalid', attempt: q.attempt });
    blocked();
});
