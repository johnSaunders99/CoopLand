import fs from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Claude } from '../../src/main/providers/claude';
import { summary, userMessages, tail } from '../../src/main/relay';
import { ledger } from '../../src/shared/ledger';
import { threadWatch } from '../../src/shared/watch';
import type { Endpoint } from '../../src/main/collab-mcp';
import { t, language } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

// B: what a handoff carries, and the read-only tool that lets the next island look back.
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const post = (e: Endpoint, body: unknown) =>
    new Promise<any>((resolve, reject) => {
        const q = request(e.url, { method: 'POST', headers: { Authorization: 'Bearer ' + e.token } }, r => {
            let data = '';
            r.on('data', b => (data += b));
            r.on('end', () => resolve(JSON.parse(data)));
        });
        q.on('error', reject);
        q.end(JSON.stringify(body));
    });
const tr = (k: string, a?: Record<string, string | number>) => t(language(), k, a);
const testOutput =
    Array.from({ length: 60 }, (_, n) => `line ${n + 1}`).join('\n') +
    '\n\x1b[31mFAIL\x1b[0m src/add.test.ts > adds';

function setup() {
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const root = tempDir(path.resolve('.cache/test/handoff-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    const project = s.project(cwd),
        [codex] = db.settings.islands;
    // A turn that never ends on its own, so the destination is the calling turn for the tool.
    s.pool.set(codex.id, { async send() {}, async stop() {}, close() {} } as never);
    return { s, db, project, codex };
}
// A source conversation: eight short messages, a correction while a turn ran, a failed test and a failed verification.
function source(s: Service, id: string) {
    const add = (turn: string, kind: Parameters<Service['db']['add']>[2], data: any) =>
        s.db.add(id, turn, kind, data);
    for (let n = 1; n <= 8; n++) {
        const turn = 'u' + n;
        add(turn, 'turn.started', {});
        add(turn, 'message.done', { role: 'user', id: 'prompt', text: 'message ' + n });
        add(turn, 'message.done', { role: 'assistant', id: 'a' + n, text: 'reply ' + n });
        add(turn, 'turn.ended', { status: 'completed' });
    }
    add('t9', 'turn.started', {});
    add('t9', 'message.done', { role: 'user', id: 'prompt', text: 'do not touch src/legacy.ts' });
    add('t9', 'steer', { id: 's1', text: 'use vitest for the tests', state: 'sent' });
    add('t9', 'steer', { id: 's1', text: 'use vitest for the tests', state: 'accepted' });
    add('t9', 'tool.started', { id: 'c1', type: 'command', target: 'npm run lint' });
    add('t9', 'tool.done', {
        id: 'c1',
        type: 'command',
        target: 'npm run lint',
        exitCode: 2,
        output: 'lint error',
    });
    add('t9', 'tool.started', { id: 'c2', type: 'command', target: 'npm test' });
    add('t9', 'tool.output', { id: 'c2', text: testOutput });
    add('t9', 'tool.done', { id: 'c2', type: 'command', target: 'npm test', exitCode: 1 });
    add('t9', 'tool.started', { id: 'c3', type: 'command', target: 'npm run lint' });
    add('t9', 'tool.done', { id: 'c3', type: 'command', target: 'npm run lint', exitCode: 0 });
    add('t9', 'message.done', { role: 'assistant', id: 'a9', text: 'the add test fails' });
    add('t9', 'verify', {
        id: 'v1',
        status: 'failed',
        command: 'npm test',
        exitCode: 1,
        ms: 2000,
        at: 1,
        auto: true,
        output: 'FAIL from verification',
    });
    add('t9', 'turn.ended', { status: 'failed' });
}

test('B: the handoff carries every message of yours, corrections made mid-turn, and the last lines of failed commands', () => {
    const { s, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id));
    source(s, a.id);
    const text = s.relayDraft(a.id).text;
    for (let n = 1; n <= 8; n++) expect(text).toContain('message ' + n); // the old handoff dropped message 2 and 3
    expect(text).toContain('do not touch src/legacy.ts');
    expect(text).toContain('use vitest for the tests');
    expect(text.split('use vitest for the tests')).toHaveLength(2); // one steer, recorded twice, is listed once
    expect(text).toContain(tr('relay.failedOutput'));
    expect(text).toContain(tr('relay.failedCommand', { command: 'npm test', code: 1 }) + '\n```\nline 22\n');
    expect(text).toContain('FAIL src/add.test.ts > adds\n```');
    expect(text).not.toContain('line 21\n'); // only the last 40 lines
    expect(text).not.toContain('\x1b[');
    expect(text.slice(text.indexOf(tr('relay.failedOutput')))).not.toContain('npm run lint'); // it passed later
    expect(text).toContain('FAIL from verification');
    expect(text).toContain(tr('relay.readSource'));
});

test('B: past the budget the middle messages are left out and counted; a task handoff adds only your mid-turn words', () => {
    const many = Array.from({ length: 30 }, (_, n) => `m${n}:` + 'x'.repeat(900));
    const kept = userMessages(many);
    expect(kept[0]).toBe(many[0]);
    expect(kept.at(-1)).toBe(many[29]);
    expect(kept[1]).toBe(tr('relay.omittedMessages', { count: 31 - kept.length }));
    expect(kept.join('').length).toBeLessThan(13000);
    expect(userMessages(['a', 'b'])).toEqual(['a', 'b']);
    expect(tail('a\n\x1b[32mb\x1b[0m\r\nc\n\n', 2)).toBe('b\nc');
    const { s, project, codex } = setup(),
        th = s.thread(s.create(project, codex.id));
    const rows = [
        ['message.done', { role: 'user', text: 'CoopLand assignment prompt' }],
        ['steer', { id: 's', text: 'keep the API', state: 'accepted' }],
        ['turn.ended', { status: 'failed' }],
    ].map(([kind, data], seq) => ({ kind, data, at: 1, seq, threadId: th.id, turnId: 't' })) as never;
    const text = summary(th, 'island', rows, ['Task goal', 'Assignment brief'], [], '');
    expect(text).toContain('Task goal\nAssignment brief\n' + tr('relay.userNotes') + '\nkeep the API');
    expect(text).not.toContain('CoopLand assignment prompt');
});

test('B: only a relay destination lists coopland_read_source; it reads the source oldest first, in pages, read-only', async () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id)),
        other = s.thread(s.create(project, codex.id));
    source(s, a.id);
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: false } });
    expect(await s.collab.endpoint(a.id)).toBeUndefined(); // collaboration off and not a relay destination: no MCP at all
    const b = s.relay(a.id, codex.id, s.relayDraft(a.id).text, a.options);
    expect(s.active.has(b)).toBe(true);
    const e = (await s.collab.endpoint(b))!,
        rpc = (method: string, params?: unknown) => post(e, { jsonrpc: '2.0', id: 1, method, params });
    expect((await rpc('tools/list')).result.tools.map((x: { name: string }) => x.name)).toEqual([
        'coopland_read_source',
    ]);
    const read = async (args: unknown) =>
        JSON.parse(
            (await rpc('tools/call', { name: 'coopland_read_source', arguments: args })).result.content[0]
                .text,
        );
    const all = await read({ from: 0, count: 50 });
    expect(all.next).toBeNull();
    expect(all.total).toBe(all.entries.length);
    expect(all.entries.slice(0, 4).map((x: any) => [x.kind, x.text])).toEqual([
        ['user', 'message 1'],
        ['assistant', 'reply 1'],
        ['turn', 'completed'],
        ['user', 'message 2'],
    ]);
    const test = all.entries.find((x: any) => x.kind === 'command' && x.text === 'npm test');
    expect(test).toMatchObject({ exitCode: 1 });
    expect(test.output).toContain('FAIL src/add.test.ts > adds');
    expect(all.entries.filter((x: any) => x.text === 'use vitest for the tests')).toHaveLength(1);
    expect(all.entries.find((x: any) => x.kind === 'verify').output).toBe('FAIL from verification');
    const page = await read({ from: 2, count: 2 });
    expect([page.entries.map((x: any) => x.n), page.next]).toEqual([[2, 3], 4]);
    const before = JSON.stringify(s.db.logs[a.id]);
    await read({});
    expect(JSON.stringify(s.db.logs[a.id])).toBe(before);
    expect(
        (await rpc('tools/call', { name: 'coopland_read_source', arguments: { count: 51 } })).result.isError,
    ).toBe(true);
    // A relay destination can read its source but cannot manage formal tasks.
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: true } });
    const workers = [
        'list_islands',
        'start_worker',
        'send_worker',
        'worker_status',
        'wait_worker',
        'worker_result',
        'stop_worker',
        'list_workers',
    ];
    const tasks = [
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
    ];
    const names = (items: { name: string }[]) => items.map(x => x.name).sort();
    const expected = (extra: string[]) => [...workers, ...extra].map(name => 'coopland_' + name).sort();
    expect(names((await rpc('tools/list')).result.tools)).toEqual(expected(['read_source']));
    for (const name of [
        'task_status',
        'task_health',
        'task_deliverables',
        'task_recovery_preview',
        'desktop_status',
    ]) {
        const filtered = await rpc('tools/call', {
            name: 'coopland_' + name,
            arguments: name === 'desktop_status' ? {} : { task: 'any', round: 'current', summary: true },
        });
        expect(filtered.result).toMatchObject({ isError: true });
    }
    const islands = await rpc('tools/call', { name: 'coopland_list_islands', arguments: {} });
    expect(JSON.parse(islands.result.content[0].text)[0]).toMatchObject({ waiting: null, taskSlots: null });
    s.send(other.id, 'Plan', other.options);
    const o = (await s.collab.endpoint(other.id))!,
        list = await post(o, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(names(list.result.tools)).toEqual(expected(tasks));
    const denied = await post(o, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'coopland_read_source', arguments: {} },
    });
    expect(denied.result).toMatchObject({ isError: true });
});

test.each(['command', 'subagent'])(
    'a live %s after preview blocks handoff until it ends, without stopping or sending twice',
    type => {
        const { s, db, project, codex } = setup(),
            a = s.thread(s.create(project, codex.id)),
            other = s.thread(s.create(project, codex.id));
        source(s, a.id);
        const draft = s.relayDraft(a.id),
            commit = () => s.relay(a.id, codex.id, 'edited summary', a.options),
            job = {
                type,
                id: uuid(),
                origin: 'fixture',
                turnId: 't9',
                title: 'compile assets',
                background: true,
                status: 'running',
                startedAt: Date.now(),
            };
        expect(draft.text).toContain('message 1');
        db.add(other.id, 't9', 'work.updated', job);
        db.add(a.id, 't9', 'work.updated', job);
        const reason = tr('relay.waitForWork', { name: job.title });
        expect(() => s.relayDraft(a.id)).toThrow(reason);
        expect(commit).toThrow(reason);
        expect(s.work(a.id)[0].status).toBe('running');
        expect(a.relayTo).toBeUndefined();
        expect(db.state.threads).toHaveLength(2);
        expect(s.deliveries.rows).toHaveLength(0);
        db.add(a.id, 't9', 'work.updated', { ...job, status: 'completed' });
        const dest = commit();
        expect(s.active.get(dest)?.text).toBe('edited summary');
        expect(commit).toThrow();
        expect(db.state.threads).toHaveLength(3);
        expect(s.deliveries.rows).toHaveLength(1);
    },
);

test('handoff waits for preparation, automatic follow-up, worker verification and work in a nested worker', () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id)),
        child = s.thread(s.createWorker(a, codex.id, a.options, 'child', 'parent-turn')),
        nested = s.thread(s.createWorker(child, codex.id, a.options, 'nested', 'child-turn')),
        draft = () => s.relayDraft(a.id),
        commit = () => s.relay(a.id, codex.id, 'edited note', a.options);
    db.settings.collab = { ...s.collab.cfg, autoResume: false };
    s.preparing.set(a.id, new AbortController());
    expect(draft).toThrow();
    expect(commit).toThrow();
    s.preparing.delete(a.id);
    const warm = new Claude(s.hooks);
    warm.followup = Promise.resolve();
    s.pool.set(child.id, warm);
    expect(commit).toThrow(tr('relay.waitForWork', { name: child.title }));
    warm.followup = undefined;
    const turnId = s.send(nested.id, 'compile assets', nested.options);
    expect(commit).toThrow(tr('relay.waitForWork', { name: nested.title }));
    s.active.get(nested.id)!.n.end('completed');
    s.verifier.live.set('v1', { thread: nested.id, auto: true });
    expect(draft).toThrow(tr('relay.waitForVerify'));
    expect(commit).toThrow(tr('relay.waitForVerify'));
    s.verifier.live.clear();
    const job = {
        type: 'command',
        id: uuid(),
        origin: 'fixture',
        turnId,
        title: 'remaining command',
        background: true,
        status: 'running',
        startedAt: Date.now(),
    };
    db.add(nested.id, turnId, 'work.updated', job);
    expect(commit).toThrow(tr('relay.waitForWork', { name: job.title }));
    expect(s.deliveries.rows).toHaveLength(0);
    expect(db.state.threads).toHaveLength(3);
    db.add(nested.id, turnId, 'work.updated', { ...job, status: 'stopped' });
    expect(commit()).toBe(a.relayTo);
});

test('queued follow-ups block only an imminent wake, not a hold after an app interruption', () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id));
    db.settings.collab = { ...s.collab.cfg, enabled: true, autoResume: true };
    a.workerQueue = ['waiting'];
    s.collab.recover();
    expect(() => s.relayDraft(a.id)).toThrow(tr('relay.waitForWork', { name: tr('thread.new') }));
    db.add(a.id, 'old', 'turn.started', {});
    db.add(a.id, 'old', 'turn.ended', { status: 'interrupted', reasonMsg: { code: 'appClosed' } });
    expect(s.relay(a.id, codex.id, 'resume manually', a.options)).toBe(a.relayTo);
    expect(a.workerQueue).toEqual(['waiting']);
});

test('an interrupted source can be removed without resuming it or deleting the recipient', async () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id));
    s.send(a.id, 'source', a.options);
    s.active.get(a.id)!.n.end('interrupted');
    const b = s.relay(a.id, codex.id, 'handoff note', a.options);
    expect(() => s.remove(b)).toThrow('THREAD_BUSY');
    expect(() => s.remove(a.id)).toThrow('DELIVERY_PENDING');
    const run = s.active.get(b)!;
    run.accepted!();
    run.n.end('interrupted');
    const e = (await s.collab.endpoint(b))!,
        listed = async () =>
            (await post(e, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map(
                (x: { name: string }) => x.name,
            );
    expect(await listed()).toContain('coopland_read_source');
    // A journalled deletion can be waiting on an OS file lock. Do not expose the source in the meantime.
    db.state.pendingRemoval = a.id;
    expect(await listed()).not.toContain('coopland_read_source');
    delete db.state.pendingRemoval;
    s.remove(a.id);
    expect(s.thread(b).relayFrom).toBeUndefined();
    expect(await listed()).not.toContain('coopland_read_source');
    const reopened = new Store(db.root);
    expect(reopened.state.threads.map(x => x.id)).toEqual([b]);
    expect(reopened.logs[b].some(x => x.kind === 'message.done' && x.data.text === 'handoff note')).toBe(
        true,
    );
});

test.each(['accepted', 'unconfirmed'])(
    'an unclosed turn with a running command is removable after restart and %s handoff',
    state => {
        const { s, db, project, codex } = setup(),
            id = s.create(project, codex.id),
            turnId = s.send(id, 'unfinished source', s.thread(id).options);
        const active = s.active.get(id)!;
        active.n.emit('usage', { output: 10 });
        active.n.emit('usage', { output: 10 });
        s.monitor.tick(Date.now() + 60 * s.monitor.minute);
        expect(s.monitor.box.items.some(i => i.kind === 'stuck' && i.state === 'open')).toBe(true);
        expect(() => s.relayDraft(id)).toThrow();
        expect(() => s.relay(id, codex.id, 'duplicate', active.options)).toThrow();
        expect(s.active.get(id)).toBe(active);
        db.add(id, turnId, 'work.updated', {
            id: uuid(),
            origin: 'codex',
            type: 'command',
            turnId,
            title: 'unfinished command',
            startedAt: Date.now(),
            background: true,
            status: 'running',
        });
        // Persist a real unfinished turn: no stop, turn.ended or command completion.
        s.close();
        expect(ledger(db.logs[id]).busy).toBe(true);
        const send = vi.fn(async () => {}),
            stop = vi.fn(async () => {});
        const restart = () => {
            const next = new Service(new Store(db.root), () => {});
            services.push(next);
            next.pool.set(codex.id, { send, stop, close() {} });
            return next;
        };
        let next = restart();
        expect(next.db.logs[id].filter(e => e.kind === 'turn.ended')).toMatchObject([
            { turnId, data: { status: 'interrupted', reasonMsg: { code: 'appClosed' } } },
        ]);
        expect(ledger(next.db.logs[id]).busy).toBe(false);
        expect(threadWatch(next.snapshot(), next.thread(id), Date.now())).toMatchObject({
            state: 'stopped',
            code: 'appClosed',
        });
        expect(next.monitor.box.items.some(i => i.kind === 'stuck' && i.state === 'open')).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(next.work(id)).toMatchObject([{ status: 'lost' }]);
        const summary = next.relayDraft(id).text;
        expect(summary).toContain('unfinished source');
        const recipient = next.relay(id, codex.id, summary, next.thread(id).options);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ thread: next.thread(recipient) }));
        const run = next.active.get(recipient)!;
        if (state === 'accepted') {
            run.accepted!();
            run.n.end('completed');
        } else {
            expect(next.deliveries.rows[0].state).toBe('sending');
            next.close();
            next = restart();
            const r = next.deliveries.rows[0];
            expect(r).toMatchObject({ source: id, thread: recipient, state: 'uncertain' });
            expect(next.monitor.box.items.some(i => i.receipt === r.id && i.state === 'open')).toBe(true);
            for (const key of [id, recipient]) expect(() => next.remove(key)).toThrow('DELIVERY_PENDING');
            next.deliveries.action(r.id, { action: 'dismiss' });
            next.close();
            next = restart();
            expect(next.deliveries.rows[0].state).toBe('dismissed');
        }
        next.remove(id);
        expect(send).toHaveBeenCalledTimes(1);
        expect(stop).not.toHaveBeenCalled();
        next.close();
        const final = new Store(db.root);
        expect(final.state.threads.map(t => t.id)).toEqual([recipient]);
        expect(final.state.threads[0].relayFrom).toBeUndefined();
        expect(final.logs[recipient].filter(e => e.kind === 'turn.started')).toHaveLength(1);
        expect(final.originalPrompt(recipient, run.localTurn)).toBe(summary);
    },
);

test('removing the interrupted receiver preserves the source and requires resolving an uncertain receipt', () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id));
    s.send(a.id, 'unfinished message', a.options);
    s.active.get(a.id)!.n.end('interrupted');
    const b = s.relay(a.id, codex.id, 'handoff note', a.options);
    s.active.get(b)!.n.end('interrupted');
    const r = s.deliveries.rows[0];
    expect(r.state).toBe('uncertain');
    for (const id of [a.id, b]) expect(() => s.remove(id)).toThrow('DELIVERY_PENDING');
    expect(() => s.relayDraft(b)).toThrow(tr('polish.pending'));
    expect(() => s.relay(b, codex.id, 'duplicate', a.options)).toThrow(tr('polish.pending'));
    expect(db.state.threads).toHaveLength(2);
    expect(s.deliveries.rows).toHaveLength(1);
    s.deliveries.action(r.id, { action: 'dismiss' });
    s.remove(b);
    expect(s.thread(a.id).relayTo).toBeUndefined();
    expect(db.logs[a.id].some(x => x.data.text === 'unfinished message')).toBe(true);
    expect(s.relayDraft(a.id).text).toContain('unfinished message');
});

test('a rejected handoff stays locked until its failed receipt is explicitly resolved, including on restart', () => {
    const { s, db, project, codex } = setup(),
        a = s.thread(s.create(project, codex.id)),
        b = s.thread(s.create(project, codex.id));
    s.send(a.id, 'source', a.options);
    s.active.get(a.id)!.n.end('interrupted');
    const updates: unknown[] = [];
    vi.spyOn(s, 'pushIndex').mockImplementation(() => updates.push(structuredClone(s.index().state)));
    expect(() => s.sendRelay(a, b, '', b.options)).toThrow();
    expect(updates.at(-1)).toEqual(db.state);
    expect(a.relayTo).toBeUndefined();
    expect(b.relayFrom).toBeUndefined();
    const r = s.deliveries.rows[0];
    expect(r.state).toBe('failed');
    expect(() => s.relay(a.id, codex.id, 'retry', a.options)).toThrow(tr('polish.pending'));
    expect(s.deliveries.rows).toHaveLength(1);
    expect(s.monitor.box.items.some(i => i.receipt === r.id && i.state === 'open')).toBe(true);
    s.close();
    const reopened = new Service(new Store(db.root), () => {});
    services.push(reopened);
    expect(reopened.monitor.box.items.filter(i => i.receipt === r.id && i.state === 'open')).toHaveLength(1);
    for (const id of [a.id, b.id]) expect(() => reopened.remove(id)).toThrow('DELIVERY_PENDING');
    reopened.deliveries.action(r.id, { action: 'dismiss' });
    reopened.remove(b.id);
    expect(reopened.thread(a.id).id).toBe(a.id);
    reopened.remove(a.id);
});
