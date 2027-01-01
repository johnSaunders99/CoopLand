import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { scopePaths } from '../../src/main/task-scope';
import type { Endpoint } from '../../src/main/collab-mcp';
import { current, fresh, type Task, type Assignment, type Input } from '../../src/shared/tasks';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import { ScopeBoard } from '../../src/renderer/task-access';
import { inboxNow, scopeDecision } from '../../src/shared/task-result';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service, t: Task, a: Assignment, root: string, extra: string, island: string;
const fake = { async send() {}, async stop() {}, close() {} };
beforeEach(() => {
    const dir = tempDir(path.resolve('.cache/test/mcp-scope-'));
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

test('only the current worker can request via HTTP; full CLI is not preauthorization or board approval', async () => {
    const id = open({}, row('other'));
    const e = (await s.collab.endpoint(id))!;
    const tools = await rpc(e);
    const tool = tools.find((x: any) => x.name === 'coopland_request_scope');
    expect(tool.description).toContain(current(a)!.id);
    expect(tools.map((x: any) => x.name)).not.toContain('coopland_update_assignment');
    const p = request();
    for (const patch of [
        { action: 'approve' },
        { approved: true },
        { permission: 'full' },
        { paths: [] },
        { reason: '' },
        { minutes: 0 },
        { minutes: 61 },
        { minutes: 1.5 },
        { requestId: '' },
        { attempt: uuid() },
        { task: uuid() },
        { revision: 0 },
        { assignment: t.assignments[1].id },
        { assignment: a.key },
    ]) {
        await expect(rpc(e, { ...p, ...patch })).rejects.toThrow();
    }
    expect(t.scopeRequests).toBeUndefined();
    const [q, retry] = await Promise.all([rpc(e, p), rpc(e, p)]);
    expect(retry).toEqual(q);
    expect(q).toMatchObject({ state: 'pending', approved: false, conflictCount: 0, dispatched: false });
    expect(pending()).toHaveLength(1);
    await expect(rpc(e, { ...p, reason: 'Different' })).rejects.toThrow();
    for (const lang of languages) {
        setLanguage(lang);
        const html = renderToStaticMarkup(createElement(ScopeBoard, { s: s.snapshot(), t, run: () => {} }));
        for (const text of [p.reason, p.paths[0], tr('scope.title'), tr('inbox.deny'), tr('task.approve')])
            expect(html).toContain(text);
    }
    decide('approve');
    expect(await rpc(e, p)).toMatchObject({ approved: true, automatic: false });
    expect(pending()).toHaveLength(0);
    expect(a.writeScope).toEqual(['src/D12/']);
    expect(run().options.permission).toBe('full');
    decide('revoke');
    expect(await rpc(e, p)).toMatchObject({ approved: false, state: 'revoked' });
    expect(a.attempts).toHaveLength(1);
    run().n.end('interrupted');
    await expect(rpc(e, p)).rejects.toThrow();
});

test('ordinary chats, stale calls, read-only, plan, delegation and cancelled turns have no cached authority', async () => {
    const id = open();
    const other = s.thread(s.create(t.project, island));
    await s.interactive(other.id, 'hello', other.options);
    const e = (await s.collab.endpoint(other.id))!;
    expect(JSON.stringify(await rpc(e))).not.toContain('coopland_request_scope');
    await expect(rpc(e, request())).rejects.toThrow();
    const th = worker(),
        r = run();
    for (const patch of [
        { role: 'coordinator' },
        { assignment: undefined },
        { task: undefined },
        { delegatedFrom: { thread: other.id, depth: 1 } },
        { project: uuid() },
        { workerAccess: 'read' },
        { relayTo: uuid() },
    ]) {
        const previous = { ...th };
        Object.assign(th, patch);
        expect(s.tasks.scope.caller(th)).toBeUndefined();
        for (const k of Object.keys(patch)) Reflect.deleteProperty(th, k);
        Object.assign(th, previous);
    }
    for (const patch of [
        { backgroundAuto: true },
        { compact: true },
        { cancel: true },
        { dispatching: false },
        { options: { ...r.options, mode: 'plan' } },
        { options: { ...r.options, permission: 'read' } },
    ]) {
        const old = { ...r };
        Object.assign(r, patch);
        expect(() => submit()).toThrow();
        Object.assign(r, old);
    }
    expect(worker().id).toBe(id);
    expect(t.scopeRequests).toBeUndefined();
});

test('one-use explicit preauthorization is bounded, durable and not inferred from a prior denial', () => {
    open({ permission: 'ask' });
    preauthorize(['shared/parser.ts', 'extra.ts']);
    const q = submit();
    expect(q).toMatchObject({ state: 'approved', automatic: true });
    expect(submit()).toEqual(q);
    expect(t.scopeRequests![0].state).toBe('used');
    expect(submit(request(['extra.ts'], 'second')).state).toBe('pending');
    decide('reject');
    expect(submit(request(['extra.ts'], 'second')).state).toBe('rejected');
    expect(run().options.permission).toBe('ask');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(q.expiresAt + 1);
    expect(submit().state).toBe('expired');
    clock.mockRestore();
    expect(submit().state).toBe('expired');
});

test('a conflict arriving after preauthorization cannot be auto-approved, even across projects', () => {
    open();
    const file = path.join(extra, 'file.ts');
    preauthorize([file]);
    const b = board(s.project(extra), [row('B', { writeScope: ['file.ts'] })]);
    s.tasks.launch(b, b.assignments[0], 'dispatch');
    expect(submit(request([file]))).toMatchObject({ state: 'pending', conflictCount: 1 });
    expect(() => decide('approve')).toThrow();
    expect(t.scopeRequests!.at(-1)!.owners).toEqual([]);
});

test('a direct and a transitive future owner do not veto the current writer’s file request', () => {
    const file = 'test/unit/collaboration.test.ts';
    open(
        { permission: 'ask' },
        row('150-FIX', { dependsOn: ['D12'], writeScope: [file] }),
        row('150-Q', { permission: 'read', dependsOn: ['150-FIX'] }),
        row('151-FIX', { dependsOn: ['150-Q'], writeScope: ['test/unit/'] }),
    );
    const [, first, , last] = t.assignments;
    const p = request([file]);
    expect(submit(p)).toMatchObject({ state: 'pending', approved: false, conflictCount: 0 });
    expect(t.scopeRequests![0].owners).toEqual([first.id, last.id]);
    decide('approve');
    expect(submit(p)).toMatchObject({ approved: true, automatic: false });
    expect(run().options.permission).toBe('ask');
    for (const b of [first, last]) {
        expect(() => s.tasks.launch(t, b, 'dispatch')).toThrow();
        expect(b.attempts).toHaveLength(0);
    }
    last.dependsOn = [];
    expect(submit(p).state).toBe('invalid');
});

test('a blocked sibling and a matching dependency key on another board are still concurrent writers', () => {
    open(
        {},
        row('other'),
        row('sibling', { dependsOn: ['other'], writeScope: ['shared/'] }),
        row('future', { dependsOn: ['D12'], writeScope: ['shared/'] }),
    );
    board(t.project, [row('D12'), row('future', { dependsOn: ['D12'], writeScope: ['shared/'] })]);
    expect(submit()).toMatchObject({ state: 'pending', conflictCount: 2 });
    expect(t.scopeRequests![0].conflicts).toEqual(['sibling', 'Board · future']);
    expect(() => decide('approve')).toThrow();
});

test('a dependency cycle cannot waive a conflict or consume preauthorization as approval', () => {
    open({}, row('B', { dependsOn: ['D12'], writeScope: ['shared/'] }), row('C', { dependsOn: ['B'] }));
    preauthorize();
    t.assignments[1].dependsOn.push('C');
    expect(submit()).toMatchObject({ state: 'pending', automatic: false, conflictCount: 1 });
    expect(() => decide('approve')).toThrow();
});

test('queued recovery and prior attempts are not future reservations, even with a dependent key', () => {
    open({}, row('B', { dependsOn: ['D12'], writeScope: ['shared/'] }));
    const b = t.assignments[1];
    submit();
    const route = { ...run().options, island, access: b.permission };
    b.recovery = {
        revision: uuid(),
        row: {
            task: t.id,
            assignment: b.id,
            reason: 'auth',
            progress: 'notStarted',
            action: 'dispatch',
            before: route,
            after: route,
        },
    };
    expect(s.tasks.scope.snapshot(t)![0].conflicts).toEqual(['B']);
    delete b.recovery;
    b.attempts.push({ ...current(a)!, id: uuid(), thread: uuid(), status: 'paused' });
    expect(() => decide('approve')).toThrow();
    expect(t.scopeRequests![0].conflicts).toEqual(['B']);
});

test('the owner can receive a request, not another worker’s CLI access or a new attempt', () => {
    open({}, row('B', { writeScope: ['shared/'] }));
    const b = t.assignments[1];
    const q = submit();
    expect(q.conflictCount).toBe(1);
    expect(() => decide('approve')).toThrow();
    const forward = (owner: string) =>
        s.taskCommand({ op: 'scope', ...ids(), action: 'forward', request: q.request, owner });
    expect(() => forward(a.id)).toThrow();
    forward(b.id);
    expect(submit().state).toBe('forwarded');
    expect(b.attempts).toHaveLength(0);
    expect(b.permission).toBe('ask');
    const dest = s.tasks.launch(t, b, 'dispatch');
    expect(s.active.get(dest)!.text).toContain(request().reason);
    decide('revoke');
    expect(submit().state).toBe('revoked');
});

test('attempts racing for the same unowned file cannot both get it', () => {
    open({}, row('B'));
    const x = submit();
    const b = t.assignments[1];
    const dest = s.tasks.launch(t, b, 'dispatch');
    const y = s.tasks.scope.request(s.thread(dest), {
        ...request(),
        assignment: b.id,
        attempt: current(b)!.id,
    });
    expect(y.conflictCount).toBe(0);
    decide('approve', t.scopeRequests![0]);
    expect(() =>
        s.taskCommand({ op: 'scope', ...ids(), assignment: b.id, action: 'approve', request: y.request }),
    ).toThrow();
    expect(submit().request).toBe(x.request);
    expect(submit().approved).toBe(true);
});

test('file authorization rejects traversal, directories, sibling prefixes, aliases and link swaps', () => {
    open();
    fs.mkdirSync(path.join(root, 'folder'));
    fs.symlinkSync(extra, path.join(root, 'alias'), 'junction');
    fs.writeFileSync(path.join(extra, 'f'), 'ok');
    fs.linkSync(path.join(extra, 'f'), path.join(root, 'linked'));
    for (const p of [
        '../escape',
        'a/../x',
        '.',
        '*',
        'a:b',
        '\\\\host\\x',
        'aux.txt',
        '.git/config',
        '.cache/other/log',
        'folder',
        'new/',
        'alias/new',
        'linked',
        path.join(extra + 'x', 'bad'),
        path.join(root, 'other.txt'),
        'src/D12/x',
    ]) {
        expect(() => submit(request([p]))).toThrow();
    }
    expect(t.scopeRequests).toBeUndefined();
    submit();
    fs.symlinkSync(extra, path.join(root, 'shared'), 'junction');
    expect(() => decide('approve')).toThrow();
    expect(t.scopeRequests![0].state).toBe('invalid');
});

test.each(['Users', 'home'])('registered %s roots stay private in scope receipts and notices', async base => {
    extra = path.join(extra, base, 'fixture-opaque', 'project');
    fs.mkdirSync(extra, { recursive: true });
    const id = open();
    const e = (await s.collab.endpoint(id))!;
    const steer = vi.fn(async (_run: unknown, _note: string) => {});
    s.pool.set(island, { ...fake, steer });
    const file = path.join(extra, 'src', 'fix.ts');
    const p = request([file, 'relative.ts']);
    for (const bad of [
        path.join(extra + '-other', 'fix.ts'),
        path.join(extra, '.git', 'HEAD'),
        path.join(extra, 'src', 'home', 'fixture-member', 'file.ts'),
        path.join(extra, 'src', 'clmcp_private.ts'),
    ]) {
        await expect(rpc(e, request([bad]))).rejects.toThrow(tr('scope.invalidFile'));
    }
    expect(t.scopeRequests).toBeUndefined();
    const pending = await rpc(e, p);
    const paths = ['extra[1]/src/fix.ts', 'relative.ts'];
    expect(pending).toMatchObject({ approved: false, paths });
    expect(t.scopeRequests![0].paths).toEqual([file.replaceAll('\\', '/'), 'relative.ts']);
    decide('approve');
    const approved = await rpc(e, p);
    expect(approved).toMatchObject({ approved: true, paths });
    const notice = steer.mock.calls[0][1];
    const handoff = s.tasks.handoff(t, a);
    const log = s.db.logs[id].filter(event => event.kind === 'steer').map(event => event.data.text);
    expect(notice).toContain(paths[0]);
    expect(handoff).toContain(paths[0]);
    expect(log).toContain(notice);
    expect(JSON.stringify([pending, approved, notice, handoff, log])).not.toContain('fixture-opaque');
    await expect(rpc(e, request(paths, 'display-only'))).rejects.toThrow(tr('scope.invalidFile'));
    s.setExtraFolders(t.project, []);
    expect(t.scopeRequests![0].state).toBe('invalid');
    expect(scopePaths(t.scopeRequests![0], t, s)).toEqual(['[redacted]', 'relative.ts']);
    await expect(rpc(e, p)).rejects.toThrow('No current assignment or stale revision');
});

test('missing case variants conflict, but an existing distinct file on a sensitive volume is independent', () => {
    open();
    expect(() => submit(request(['SRC/d12/unknown.ts']))).toThrow();
    expect(() => submit(request(['new/one.ts', 'New/ONE.ts']))).toThrow();
    const names = ['case.ts', 'CASE.ts'];
    fs.writeFileSync(path.join(root, names[0]), 'first');
    if (fs.existsSync(path.join(root, names[1]))) {
        expect(() => submit(request(names))).toThrow();
    } else {
        fs.writeFileSync(path.join(root, names[1]), 'second');
        expect(submit(request(names))).toMatchObject({ paths: names, approved: false });
    }
});

test('a case alias cannot spend an exact preauthorization or obtain an overlapping grant', () => {
    open();
    preauthorize(['shared/one.ts']);
    expect(submit(request(['SHARED/one.ts']))).toMatchObject({ approved: false, automatic: false });
    decide('reject');
    expect(submit(request(['shared/one.ts'], 'exact'))).toMatchObject({ approved: false, automatic: false });
    decide('approve');
    expect(() => submit(request(['shared/ONE.ts'], 'duplicate'))).toThrow(tr('scope.invalidFile'));
    const paths = ['src/home/file.ts', '/workspace/docs/fix.ts'];
    expect(scopePaths({ ...t.scopeRequests![0], paths }, t, s)).toEqual(paths);
});

test('revoking an extra folder invalidates a grant even when registered again', () => {
    open();
    const p = request([path.join(extra, 'fix.ts')]);
    submit(p);
    decide('approve');
    s.setExtraFolders(t.project, []);
    expect(t.scopeRequests![0].state).toBe('invalid');
    s.setExtraFolders(t.project, [extra]);
    expect(submit(p).approved).toBe(false);
});

test('same-attempt stale decisions and preapprovals never survive a revision change', () => {
    open();
    const p = request();
    submit();
    t.planRevision!++;
    expect(() => decide('approve')).toThrow();
    expect(() => submit({ ...p, revision: t.planRevision! })).toThrow();
    expect(t.scopeRequests![0].state).toBe('invalid');
});

test.each(['pending', 'approved'] as const)(
    'restart retains %s, approval does not launch; explicit continuation carries the remaining lease only',
    state => {
        open({ deliverables: ['src/D12/result.md'] });
        submit();
        if (state === 'approved') decide('approve');
        const task = t.id,
            dir = s.db.root;
        s.close();
        s = new Service(new Store(dir), () => {});
        taskCatalog(s);
        s.pool.set(island, fake);
        t = s.tasks.task(task);
        a = t.assignments[0];
        expect(current(a)!.status).toBe('stopped');
        expect(t.scopeRequests![0].state).toBe(state);
        if (state === 'pending') decide('approve');
        expect(s.active.size).toBe(0);
        expect(a.attempts).toHaveLength(1);
        s.tasks.command({ op: 'action', task, assignment: a.id, action: 'continue' });
        for (const text of [
            a.id,
            a.task,
            a.key,
            a.brief,
            t.goal,
            'result.md',
            'shared/parser.ts',
            tr('relay.workCompleted'),
            tr('relay.nextSteps'),
            tr('scope.approved'),
        ])
            expect(run().text).toContain(text);
        expect(current(a)!.id).toBe(t.scopeRequests![0].attempt);
        decide('revoke');
        expect(() => run().beforePrompt?.()).toThrow();
    },
);

test('stopping to wait cannot auto-complete; reassignment to a new chat invalidates the pending board click', async () => {
    open({ deliverables: ['src/D12/result.md'] });
    submit();
    const source = worker().id;
    run().n.end('completed');
    expect(current(a)!.status).toBe('stopped');
    expect(pending()).toHaveLength(1);
    const copy = { ...s.island(island), id: uuid(), name: 'Next' };
    s.db.settings.islands.push(copy);
    s.pool.set(copy.id, fake);
    const draft = s.relayDraft(source);
    const dest = s.relay(source, copy.id, 'Continue', draft.options);
    expect(() => decide('approve')).toThrow();
    expect(a.island).toBe(copy.id);
    expect(t.scopeRequests![0].state).toBe('invalid');
    expect(pending()).toHaveLength(0);
    for (const text of [a.id, t.id, a.key, a.brief, 'result.md', tr('scope.guide'), tr('relay.nextSteps')])
        expect(run().text).toContain(text);
    const ep = (await s.collab.endpoint(dest))!;
    expect(JSON.stringify(await rpc(ep))).not.toContain('coopland_read_source');
    await expect(rpc(ep, {}, 'read_source')).rejects.toThrow();
});

test('manual stop and an approved scope never auto-restart; replacing a parent with a junction revokes on use', () => {
    open();
    submit();
    run().n.end('interrupted');
    decide('approve');
    expect(s.active.size).toBe(0);
    fs.symlinkSync(extra, path.join(root, 'shared'), 'junction');
    s.tasks.command({ op: 'action', task: t.id, assignment: a.id, action: 'continue' });
    expect(t.scopeRequests![0].state).toBe('invalid');
    expect(run().text).not.toContain('shared/parser.ts');
});

test('missing identity cannot fall through to ordinary relay or take ownership of another conversation', () => {
    open();
    const th = worker();
    run().n.end('failed');
    delete th.assignment;
    delete th.task;
    expect(() => s.sendContinuation(th, 'Continue', th.options)).toThrow();
    expect(() => s.send(th.id, 'Continue', th.options, 'composer')).toThrow();
    expect(() => s.relayDraft(th.id)).toThrow();
    expect(() => s.relay(th.id, island, 'go', th.options)).toThrow();
    expect(() => s.tasks.launch(t, a, 'continue')).toThrow();
    expect(a.attempts).toHaveLength(1);
});

test('100 child files need no prompt; a genuine new path still needs a scoped, revocable decision', async () => {
    open({ writeScope: ['out/'] });
    const folder = path.join(root, 'out', 'work');
    fs.mkdirSync(folder, { recursive: true });
    const helpers = Array.from({ length: 100 }, (_, i) => 'out/work/helper-' + i + '.cjs');
    const names = helpers.map(p => path.join(root, p));
    for (const [i, p] of names.entries()) {
        fs.writeFileSync(p, '// proof ' + i);
        // The provider can already work there. Even redundant request_scope
        // calls may neither manufacture a new grant nor prompt the user.
        expect(() => submit(request([helpers[i]], 'covered-' + i))).toThrow();
    }
    const data = { id: 'helpers', type: 'fileChange', relativePaths: helpers, fullPaths: names };
    run().n.emit('tool.started', data);
    run().n.emit('tool.done', { ...data, status: 'completed' });
    expect(t.scopeRequests ?? []).toEqual([]);
    expect(current(a)?.scopeWrites ?? []).toEqual([]);
    expect(pending()).toHaveLength(0);
    expect(inboxNow(s.snapshot())).toHaveLength(0);
    const reader = s.thread(s.create(t.project, island));
    await s.interactive(reader.id, 'Status', reader.options);
    const ep = (await s.collab.endpoint(reader.id))!;
    const health = () => rpc(ep, { task: t.id }, 'task_health');
    expect((await health()).assignments[0].outsideScope).toBe(0);

    const other = 'outside/helper-1.cjs';
    expect(submit(request([other], 'new')).state).toBe('pending');
    expect(scopeDecision(t, a)?.paths).toEqual([other]);
    expect(pending()).toHaveLength(1);
    expect(inboxNow(s.snapshot()).filter(i => i.key.startsWith('scope:'))).toHaveLength(1);
    decide('approve');
    expect(scopeDecision(t, a)).toBeUndefined();
    expect(pending()).toHaveLength(0);
    expect(() => submit(request([other], 'duplicate'))).toThrow();
    expect(t.scopeRequests).toHaveLength(1);
    run().n.emit('tool.done', {
        ...data,
        id: 'extra',
        fullPaths: [path.join(root, other)],
        status: 'completed',
    });
    expect(current(a)?.scopeWrites).toEqual([other]);
    expect((await health()).assignments[0].outsideScope).toBe(0);
    decide('revoke');
    run().n.emit('tool.done', {
        ...data,
        id: 'outside',
        fullPaths: [path.join(root, other)],
        status: 'completed',
    });
    expect((await health()).assignments[0].outsideScope).toBe(1);
    expect(a.writeScope).toEqual(['out/']);
    expect(submit(request([other], 'again')).state).toBe('pending');
    expect(pending()).toHaveLength(1);
    decide('reject');
    expect(pending()).toHaveLength(0);
    expect(t.scopeRequests?.map(q => q.state)).toEqual(['revoked', 'rejected']);
    fs.symlinkSync(extra, path.join(folder, 'redirect'), 'junction');
    expect(() => submit(request(['out/work/redirect/helper-2.cjs'], 'link'))).toThrow();
    expect(t.scopeRequests).toHaveLength(2);
});

test('scope evidence is exact: verified own scratch, not another tag, a link or the entire cache', async () => {
    open();
    const tag = path.join(root, '.cache', 'd12');
    fs.mkdirSync(tag, { recursive: true });
    fs.symlinkSync(extra, path.join(tag, 'redirect'), 'junction');
    submit();
    decide('approve');
    const names = [
        '.cache/d12/work.log',
        '.cache/d12-other/work.log',
        '.cache/d12/redirect/file',
        '.cache/d13/work.log',
        '.cache/pool',
        'shared/parser.ts',
    ];
    const data = { type: 'fileChange', id: 'change', fullPaths: names.map(p => path.join(root, p)) };
    run().n.emit('tool.started', data);
    expect(current(a)!.scopeWrites).toEqual([names[0], names[5]]);
    const projection = s.tasks.scope.diagnostic(t);
    expect(projection.assignments[0].writeScope).toEqual(['src/D12/', names[0], names[5]]);
    const reader = s.thread(s.create(t.project, island));
    await s.interactive(reader.id, 'Status', reader.options);
    const ep = (await s.collab.endpoint(reader.id))!;
    const health = () => rpc(ep, { task: t.id }, 'task_health');
    expect((await health()).assignments[0].outsideScope).toBe(4);
    decide('revoke');
    run().n.emit('tool.done', { ...data, fullPaths: [data.fullPaths[5]] });
    expect((await health()).assignments[0].outsideScope).toBe(5);
    expect(a.writeScope).toEqual(['src/D12/']);
});

test('new concurrent assignment invalidates an existing grant; version changes cannot be undone by renaming the new owner', () => {
    open();
    submit();
    decide('approve');
    const other = board(t.project, [row('B', { writeScope: ['shared/'] })]);
    expect(submit().state).toBe('invalid');
    other.assignments[0].writeScope = ['different/'];
    expect(submit().state).toBe('invalid');
});

test('a scope decision invalidates a reassignment preview without starting either route', () => {
    open({ permission: 'ask' });
    submit();
    run().n.end('failed', 'connection lost', 'network');
    const target = s.db.settings.islands[1].id;
    const preview = s.tasks.recovery.preview({ island, target, assignments: [a.id] });
    expect(preview.rows).toHaveLength(1);
    decide('approve');
    expect(() => s.tasks.recovery.confirm({ token: preview.token, confirmed: true })).toThrow();
    expect(a.island).toBe(island);
    expect(a.attempts).toHaveLength(1);
});

test('D12 continuation and edited relay preserve accepted constraints and observed changes, not unrelated chat', () => {
    const id = open({ deliverables: ['src/D12/result.md'] });
    const turn = run().localTurn!;
    s.db.add(id, turn, 'steer', { id: uuid(), state: 'accepted', text: 'Keep the CLI stable' });
    s.db.add(id, turn, 'tool.done', {
        type: 'fileChange',
        relativePaths: ['src/D12/parser.ts'],
        status: 'completed',
    });
    s.db.add(id, 'unrelated', 'message.done', { role: 'assistant', text: 'private-transcript' });
    s.db.add(id, 'unrelated', 'steer', { id: uuid(), state: 'accepted', text: 'private-steer' });
    run().n.end('failed');
    s.tasks.launch(t, a, 'continue', 'Continue');
    const verify = (text: string) => {
        for (const needed of [
            t.id,
            a.id,
            a.key,
            a.brief,
            'Keep the CLI stable',
            'src/D12/parser.ts',
            'result.md',
            tr('relay.nextSteps'),
        ])
            expect(text).toContain(needed);
        expect(text).not.toMatch(/private-|coopland_read_source/);
    };
    verify(run().text);
    run().n.end('failed');
    const draft = s.relayDraft(id);
    verify(draft.text);
    s.relay(id, island, 'Continue', worker().options);
    verify(run().text);
});

test('manual follow-up uses this turn’s reduced permission, not the full-access assignment default', async () => {
    const id = open();
    run().n.end('failed');
    await s.interactive(id, 'Continue', { ...worker().options, permission: 'read' });
    expect(run().text).toContain(a.id);
    expect(run().text).toContain('"CLI":' + JSON.stringify(tr('collab.read')));
    expect(run().text).not.toContain('"CLI":"full"');
    expect(s.tasks.scope.caller(worker())).toBeUndefined();
    expect(a.permission).toBe('full');
});

test('board decisions steer only the live requester, and cannot smuggle extra paths', () => {
    open();
    const steer = vi.fn(async () => {});
    s.pool.set(island, { ...fake, steer });
    const q = submit();
    expect(() =>
        s.taskCommand({
            op: 'scope',
            ...ids(),
            action: 'approve',
            request: q.request,
            paths: ['unsafe'],
        } as any),
    ).toThrow();
    expect(steer).not.toHaveBeenCalled();
    decide('approve');
    expect(steer).toHaveBeenCalledWith(run(), expect.stringContaining(tr('scope.approved')));
    decide('revoke');
    expect(steer).toHaveBeenCalledWith(run(), expect.stringContaining(tr('scope.revoked')));
    expect(a.attempts).toHaveLength(1);
});

test('a release-qualified scratch tag must match an approved report stem exactly', () => {
    open({ writeScope: ['docs/reports/rc6-d12.md'] });
    const names = ['.cache/rc6-d12/run.log', '.cache/rc7-d12/run.log', '.cache/rc6-d12/.env'];
    run().n.emit('tool.started', {
        id: 'report',
        type: 'fileChange',
        fullPaths: names.map(p => path.join(root, p)),
    });
    expect(current(a)!.scopeWrites).toEqual([names[0]]);
});

test('declining a larger request closes an overlapping preauthorization, even with a fresh request ID', () => {
    open();
    preauthorize();
    expect(submit(request(['shared/parser.ts', 'unlisted.ts'])).state).toBe('pending');
    decide('reject');
    expect(submit(request(undefined, 'fresh')).state).toBe('pending');
});

test('a path in a worktree is distinct from the original, but extra folders are shared', () => {
    open();
    const folder = path.join(s.db.root, 'workspace');
    fs.mkdirSync(folder);
    const other = board(t.project, [row('B', { writeScope: ['shared/', path.join(extra, 'extra.ts')] })]);
    const b = other.assignments[0];
    b.isolate = true;
    b.worktree = {
        state: 'active',
        root: folder,
        folder,
        top: root,
        createdAt: 1,
        base: 'base',
        branch: 'work',
    };
    expect(submit().conflictCount).toBe(0);
    decide('approve');
    expect(submit(request([path.join(extra, 'extra.ts')], 'extra')).conflictCount).toBe(1);
    expect(() => decide('approve')).toThrow();
});

test('save failures roll back requests and decisions', () => {
    open();
    const save = vi.spyOn(s.db, 'save');
    save.mockImplementationOnce(() => {
        throw Error('write failed');
    });
    expect(() => submit()).toThrow('write failed');
    expect(t.scopeRequests).toBeUndefined();
    submit();
    save.mockImplementationOnce(() => {
        throw Error('write failed');
    });
    expect(() => decide('approve')).toThrow('write failed');
    expect(submit().state).toBe('pending');
});
