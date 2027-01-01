import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import * as chat from '../../src/main/chat-cli';
import type { Endpoint } from '../../src/main/collab-mcp';
import { GroupChat } from '../../src/main/group-chat';
import { Service } from '../../src/main/service';
import { defaults, Store } from '../../src/main/store';
import { audience } from '../../src/shared/attachments';
import { groupMembers, replyPlan, textAudience } from '../../src/shared/group-chat';
import { current, fresh, status } from '../../src/shared/tasks';
import type { Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const services: Service[] = [];
afterEach(() => {
    for (const service of services.splice(0)) if (!service.closing) service.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function scratch() {
    const dir = tempDir(path.resolve('.cache/test/rc6-integrated-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_FAKE', '1');
    return dir;
}

// Use real discovery and calls, including cached endpoints after identity changes.
async function rpc(ep: Endpoint, name?: string, args?: object) {
    const response = await fetch(ep.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + ep.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: name ? 'tools/call' : 'tools/list',
            params: name ? { name: 'coopland_' + name, arguments: args } : {},
        }),
    });
    const { result } = await response.json();
    if (!name) return result.tools.map((tool: { name: string }) => tool.name);
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
}

async function board() {
    const dir = scratch();
    const root = path.join(dir, 'work');
    fs.mkdirSync(root);
    const send = vi.fn(async () => {});
    const open = () => {
        const db = new Store(dir);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        services.push(s);
        for (const i of db.settings.islands) s.pool.set(i.id, { send, async stop() {}, close() {} });
        s.models[db.settings.islands[0].id] = [
            { model: 'alpha', default: true, efforts: ['low'], fastTier: 'priority' },
            { model: 'beta', default: false, efforts: ['low'] },
        ];
        return s;
    };
    const s = open();
    const island = s.db.settings.islands[0].id;
    const row = (key: string, model = 'alpha') => ({
        ...fresh(island, key),
        model,
        effort: 'low',
        title: key,
        brief: 'Review ' + key,
        writeScope: ['src/' + key + '/'],
    });
    const thread = s.create(s.project(root), island);
    const task = s.tasks.command({
        op: 'fromThread',
        thread,
        through: 0,
        title: 'Review',
        goal: 'Verify',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.codexFast = true;
    t.draft = { assignments: [row('A'), row('W', 'beta'), { ...row('B'), dependsOn: ['W'] }] };
    s.tasks.command({ op: 'approve', task });
    const [a, w, b] = t.assignments;
    s.active.get(s.tasks.launch(t, a, 'dispatch'))!.n.end('completed');
    const run = s.active.get(s.tasks.launch(t, w, 'dispatch'))!;
    await s.interactive(thread, 'Check', s.thread(thread).options);
    const co = (await s.collab.endpoint(thread))!;
    const worker = (await s.collab.endpoint(run.thread.id))!;
    const revision = t.planRevision!;
    const proposal = { task, revision, requestId: 'append', assignments: [row('N')] };
    const request = {
        task,
        revision,
        assignment: w.id,
        attempt: current(w)!.id,
        requestId: 'edit',
        reason: 'Shared schema',
        paths: ['shared/schema.ts'],
        minutes: 5,
    };
    return { root, open, send, s, task, t, a, w, b, run, thread, co, worker, proposal, request };
}

test('MCP staging and cancellation preserve a live grant, not stale board clicks or authority after apply', async () => {
    const { s, task, t, a, w, b, run, thread, co, worker, proposal, request, root } = await board();
    const ask = () => rpc(worker, 'request_scope', request);
    const grant = await ask();
    const decision = {
        op: 'scope',
        action: 'approve',
        task,
        assignment: w.id,
        request: grant.request,
        revision: t.planRevision!,
    } as const;
    s.taskCommand(decision);
    const approved = await ask();
    expect(approved.approved).toBe(true);
    const more = await rpc(co, 'append_task_round', proposal);
    expect(more).toMatchObject({ state: 'pending_confirmation', dispatched: false });
    expect(t.planRevision).toBe(proposal.revision + 1);
    expect(() => s.taskCommand({ ...decision, action: 'revoke' })).toThrow();
    expect(await rpc(worker)).toContain('coopland_request_scope');
    expect(await ask()).toEqual(approved);
    s.tasks.command({
        op: 'autosave',
        task,
        phase: 'active',
        revision: t.planRevision!,
        assignments: t.roundDraft!,
        excluded: [],
    });
    expect(await ask()).toEqual(approved);
    run.n.emit('tool.started', {
        type: 'fileChange',
        id: 'edit',
        fullPaths: [path.join(root, request.paths[0])],
    });
    expect(current(w)!.scopeWrites).toEqual(request.paths);
    expect((await rpc(co, 'task_health', { task, keys: ['W'] })).assignments[0].outsideScope).toBe(0);
    s.tasks.command({ op: 'cancelRound', task, revision: t.planRevision! });
    expect(await ask()).toEqual(approved);
    expect(await rpc(co, 'append_task_round', proposal)).toMatchObject({ state: 'cancelled' });
    await rpc(co, 'update_assignment', {
        task,
        revision: t.planRevision!,
        requestId: 'move',
        assignment: b.id,
        model: 'beta',
    });
    expect(await ask()).toEqual(approved);
    s.active.get(thread)!.n.end('completed');
    s.tasks.command({ op: 'confirmPlan', task, phase: 'active', revision: t.planRevision!, full: [] });
    expect(t.assignments[2].model).toBe('beta');
    expect(s.tasks.scope.snapshot(t)![0].state).toBe('invalid');
    await expect(ask()).rejects.toThrow();
    expect([a, w, b].map(x => x.attempts.length)).toEqual([1, 1, 0]);
    expect(status(t, a)).toBe('done');
});

test('a proposal cannot extend a scope lease or revive it after expiry', async () => {
    const { s, task, t, w, co, worker, proposal, request } = await board();
    const ask = () => rpc(worker, 'request_scope', request);
    const { request: id, expiresAt } = await ask();
    await rpc(co, 'append_task_round', proposal);
    s.taskCommand({
        op: 'scope',
        task,
        revision: t.planRevision!,
        assignment: w.id,
        request: id,
        action: 'approve',
    });
    expect(await ask()).toMatchObject({ approved: true, expiresAt });
    const time = vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
    expect(await ask()).toMatchObject({ approved: false, state: 'expired' });
    time.mockRestore();
    s.tasks.command({ op: 'cancelRound', task, revision: t.planRevision! });
    expect(await ask()).toMatchObject({ approved: false, state: 'expired' });
});

test('scope approval is a human wait across restart, not a hang or a reason to relaunch completed work', async () => {
    const { s, task, t, run, co, worker, proposal, request, send, open, thread } = await board();
    const grant = await rpc(worker, 'request_scope', request);
    const query = { task, keys: ['W', 'B'] };
    const pending = { reason: 'scope_approval', needsHuman: true, actions: ['review_scope'] };
    const state = JSON.stringify(s.db.state);
    expect((await rpc(co, 'task_health', query)).assignments).toMatchObject([
        pending,
        { reason: 'waiting_dependencies', blockedBy: ['W'] },
    ]);
    expect(JSON.stringify(s.db.state)).toBe(state);
    await rpc(co, 'append_task_round', proposal);
    run.n.end('completed');
    expect(current(t.assignments[1])!.status).toBe('stopped');
    s.active.get(thread)!.n.end('completed');
    s.close();
    send.mockClear();
    const boot = open();
    const restored = boot.tasks.task(task);
    const [a, w] = restored.assignments;
    expect(boot.active.size).toBe(0);
    expect(send).not.toHaveBeenCalled();
    await boot.interactive(thread, 'Check', boot.thread(thread).options);
    const again = (await boot.collab.endpoint(thread))!;
    const result = await rpc(again, 'task_recovery_preview', query);
    expect(result.assignments[0]).toMatchObject({ ...pending, recovery: { newAttemptOn: null } });
    const approve = (revision: number) =>
        boot.taskCommand({
            op: 'scope',
            task,
            revision,
            assignment: w.id,
            request: grant.request,
            action: 'approve',
        });
    expect(() => approve(proposal.revision)).toThrow();
    approve(restored.planRevision!);
    expect((await rpc(again, 'task_health', query)).assignments[0].reason).not.toBe('scope_approval');
    expect(send).toHaveBeenCalledTimes(1);
    const source = current(w)!.thread;
    const draft = boot.relayDraft(source);
    const dest = boot.relay(source, w.island, 'Continue', draft.options);
    expect(boot.active.get(dest)!.text).toContain(w.id);
    expect(restored.scopeRequests![0].state).toBe('invalid');
    expect(await rpc((await boot.collab.endpoint(dest))!)).not.toContain('coopland_read_source');
    expect(() => boot.relay(source, w.island, 'Continue', draft.options)).toThrow();
    expect(status(restored, a)).toBe('done');
    expect(restored.assignments.map(x => x.attempts.length)).toEqual([1, 2, 0]);
});

test('a damaged worker link cannot turn a cached worker endpoint into an ordinary project chat', async () => {
    const { run, task, worker, request, s } = await board();
    expect(await rpc(worker)).toContain('coopland_request_scope');
    const th = run.thread;
    delete th.task;
    delete th.assignment;
    expect(s.assignmentThread(th)).toBe(true);
    expect(await rpc(worker)).not.toContain('coopland_list_tasks');
    await expect(rpc(worker, 'task_status', { task })).rejects.toThrow();
    await expect(rpc(worker, 'request_scope', request)).rejects.toThrow();
});

test('Codex Fast intent, catalog capability and provider evidence remain distinct, including a route preview', async () => {
    const { s, task, t, w, b, co } = await board();
    const read = async () => (await rpc(co, 'task_status', { task })).assignments;
    const [a, live] = await read();
    expect(a.requested).toMatchObject({ fast: true, fastSupported: true });
    expect(live).toMatchObject({
        requested: { model: 'beta', fast: true, fastSupported: false },
        active: { fast: true, fastSupported: false },
        reported: { fast: null },
    });
    const preview = await rpc(co, 'update_assignment', {
        task,
        revision: t.planRevision,
        requestId: 'preview',
        assignment: b.id,
        model: 'beta',
        preview: true,
    });
    expect(preview).toMatchObject({
        before: { fastSupported: true },
        after: { fastSupported: false },
        dispatched: false,
    });
    s.models[w.island] = [];
    expect((await read())[1]).toMatchObject({
        requested: { fastSupported: null },
        active: { fastSupported: null },
    });
    expect(b.model).toBe('alpha');
    expect(t.toolPlan).toBeUndefined();
});

test('reopening a legacy Gemini group preserves the Helium session, not attachment consent or payload', async () => {
    const dir = scratch();
    const settings = defaults('en');
    const [carbon, helium, neon] = ['gemini-4-carbon', 'gemini-helium', 'gemini-4-neon'];
    settings.islands = [
        {
            ...settings.islands[0],
            id: 'bay',
            provider: 'acp',
            preset: 'antigravity',
            args: ['acp'],
            model: carbon,
            character: '',
        },
    ];
    const snap: Snapshot = {
        settings,
        models: { bay: [carbon, helium, neon].map((model, n) => ({ model, default: !n, efforts: [] })) },
        state: { projects: [], threads: [], tasks: [] },
        waits: {},
        logs: {},
        inbox: [],
        minuteMs: 60000,
    };
    const fake = vi.spyOn(chat, 'runAcpChat').mockImplementation(async (_, o) => ({
        text: 'OK',
        session: o.resume ?? 'session-' + o.model,
        limit: false,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    }));
    const open = () => new GroupChat(dir, { snapshot: () => snap });
    let g = open();
    const members = ['bay/carbon', 'bay/gemini', 'bay/neon'];
    const id = g.create({ title: 'Bay', members });
    g.seen();
    function recipients(text: string) {
        const group = g.group(id);
        const seats = groupMembers(settings.islands, 'en', group, g.data, snap.models);
        return replyPlan(snap, group, text, seats, g.data.sleepyPct).recipients;
    }
    const text = '@Gemini @Neon';
    const files = {
        images: [],
        files: [{ name: 'notes.txt', text: 'private-data @Carbon' }],
        confirm: audience(recipients(text), false),
    };
    expect(await g.send(id, text, files)).toBe(true);
    expect(fake.mock.calls.map(([, o]) => o.model)).toEqual([helium, neon]);
    for (const [, , , prompt] of fake.mock.calls) expect(prompt).toContain('private-data');
    g.close();
    g = open();
    expect(g.group(id).members).toEqual(members);
    expect(() => g.send(id, '@Helium', files)).toThrow();
    expect(() => g.send(id, '@Helium @Missing', files)).toThrow();
    g.send(id, '@Helium', textAudience(recipients('@Helium')));
    expect(await g.round).toBe(true);
    expect(fake).toHaveBeenCalledTimes(3);
    expect(fake.mock.calls[2][1]).toMatchObject({ model: helium, resume: 'session-' + helium });
    expect(fake.mock.calls[2][3]).not.toContain('private-data');
    g.close();
});
