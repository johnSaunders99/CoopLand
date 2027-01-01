import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { CouncilAcp } from '../../src/main/council-acp';
import { Codex } from '../../src/main/providers/codex';
import * as claude from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import type { Council } from '../../src/shared/council';
import { current, fresh, status, type Input } from '../../src/shared/tasks';
import { taskRemoval } from '../../src/shared/task-removal';
import { roundAccess } from '../../src/shared/task-access';
import { tr } from '../../src/shared/i18n';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const minute = 60_000;
const start = Date.parse('2026-12-26T00:00:00Z');
const reset = start + 5 * 60 * minute;
const due = reset + minute;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) if (!s.closing) s.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(start);
    const root = tempDir(path.resolve('.cache/test/rc4-integrated-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        r.thread.remote ??= uuid();
        r.accepted?.();
        runs.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(claude.Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(CouncilAcp.prototype, 'send').mockImplementation(send);
    const open = () => {
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        const service = new Service(db, () => {});
        taskCatalog(service, ['high', 'xhigh']);
        services.push(service);
        return service;
    };
    const s = open(),
        project = s.project(root);
    const [codex, native] = s.db.settings.islands;
    const row = (key: string, changes: Partial<Input> = {}): Input => ({
        ...fresh(native.id, key),
        title: key,
        brief: 'Check ' + key,
        writeScope: [key + '.md'],
        effort: 'xhigh',
        ...changes,
    });
    const plan = (assignments: Input[]) => {
        const task = s.taskCommand({
            op: 'create',
            project,
            island: codex.id,
            title: 'Plan',
            goal: 'Verify',
        }) as string;
        s.taskCommand({
            op: 'settings',
            task,
            title: 'Plan',
            autoDispatch: true,
            reportToCoordinator: false,
            maxParallel: 1,
        });
        s.taskCommand({ op: 'draft', task, assignments });
        s.taskCommand({ op: 'approve', task });
        return s.tasks.task(task);
    };
    return { root, s, open, runs, project, codex, native, row, plan };
}

// Use the loopback endpoint: a catch-up turn has a real MCP connection but no dispatch rights.
async function call(run: Run, tool: string, args: unknown) {
    const endpoint = await run.getMcp?.();
    if (!endpoint) throw Error('Missing local endpoint');
    const response = await fetch(endpoint.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + endpoint.token },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'coopland_' + tool, arguments: args },
        }),
    });
    expect(response.status).toBe(200);
    return response;
}

test('two 600 s timeouts survive restart; late clicks and a revoked preview cannot launch either request', async () => {
    const { s, open, runs, project, codex, native } = setup();
    const parent = s.create(project, native.id);
    s.send(parent, 'Consider two alternatives', s.thread(parent).options);
    const slots = s.collab.freeSlots(parent);
    for (const prompt of ['Check first', 'Check second']) {
        const response = await call(runs[0], 'start_worker', {
            island: codex.id,
            prompt,
            access: 'readonly',
        });
        const pending = s.db.delegations.at(-1)!;
        expect(s.collab.freeSlots(parent)).toBe(slots - 1);
        // Wake just before the deadline. Jump wall time, not the HTTP client's idle timer.
        vi.setSystemTime(pending.createdAt + 600_000 - 1);
        s.collab.delegations.tick();
        expect(pending.state).toBe('awaiting_approval');
        vi.advanceTimersByTime(1);
        expect((await response.json()).result).toMatchObject({
            isError: true,
            structuredContent: {
                code: 'approval_timed_out',
                workerCreated: false,
                retainedId: pending.id,
                doNotRetryAutomatically: true,
            },
        });
        expect(s.collab.freeSlots(parent)).toBe(slots);
        expect(() => s.decide(parent, pending.id, 'allow')).toThrow();
        vi.advanceTimersByTime(minute);
    }
    runs[0].n.end('completed');
    await flush();
    const ids = s.db.delegations.map(r => r.id);
    expect(new Set(ids).size).toBe(2);
    const old = s.taskCommand({ op: 'queue', action: 'previewWorker', id: ids[0] });
    expect(old.token).toBeTruthy();
    s.close();
    const next = open();
    const confirm = (token: string) =>
        next.taskCommand({ op: 'queue', action: 'confirmWorker', confirmation: { token, confirmed: true } });
    expect(next.index().delegationQueue.map(r => r.id)).toEqual(ids);
    expect(next.db.delegations.map(r => r.state)).toEqual(['expired_retained', 'expired_retained']);
    expect(() => confirm(old.token!)).toThrow();
    const [first, second] = ids.map(id => next.taskCommand({ op: 'queue', action: 'previewWorker', id }));
    expect([first.prompt, second.prompt]).toEqual(['Check first', 'Check second']);
    expect(second.token).toBeTruthy();
    next.taskCommand({ op: 'queue', action: 'cancelWorker', id: second.id });
    expect(() => confirm(second.token!)).toThrow();
    expect(next.db.state.threads).toHaveLength(1);
    expect(runs).toHaveLength(1);
    const { worker } = confirm(first.token!);
    expect(() => confirm(first.token!)).toThrow();
    expect(runs).toHaveLength(2);
    expect(runs[1].thread).toMatchObject({
        id: worker,
        delegatedFrom: { thread: parent },
        workerAccess: 'read',
        island: codex.id,
    });
    expect(runs[1].text).toContain(first.prompt);
    expect(next.index().delegationQueue).toEqual([]);
    expect(next.collab.cfg.pairs).toEqual([]);
});

test('MCP submission and reopened coordinator cannot dispatch before approval or smuggle work through catch-up', async () => {
    const { s, open, runs, project, codex, native, row } = setup();
    const origin = s.create(project, codex.id);
    s.send(origin, 'Do not replay this instruction', s.thread(origin).options);
    const draft = await call(runs[0], 'create_task_draft', {
        requestId: 'plan',
        revision: 0,
        title: 'Review',
        goal: 'Review',
        assignments: [row('A')],
    });
    const task = s.thread(origin).task!;
    expect(JSON.parse((await draft.json()).result.content[0].text)).toEqual({
        task,
        revision: 1,
        submitted: false,
        approved: false,
        dispatched: false,
    });
    const submit = await call(runs[0], 'submit_task_draft', { requestId: 'submit', revision: 1, task });
    expect(JSON.parse((await submit.json()).result.content[0].text)).toEqual({
        task,
        revision: 2,
        submitted: true,
        approved: false,
        dispatched: false,
    });
    const args = { island: native.id, prompt: 'Unapproved work', access: 'ask' };
    const denied = await call(runs[0], 'start_worker', args);
    expect((await denied.json()).result.structuredContent.code).toBe('task_not_approved');
    runs[0].n.end('completed');
    await flush();
    expect(s.tasks.task(task)).toMatchObject({ phase: 'draft', assignments: [] });
    s.taskCommand({
        op: 'settings',
        task,
        title: 'Review',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 1,
    });
    s.taskCommand({ op: 'approve', task });
    const preview = (host: Service) => host.taskCommand({ op: 'queue', action: 'previewCoordinator', task });
    const old = preview(s);
    s.close();
    const next = open();
    const confirm = (token: string) =>
        next.taskCommand({ op: 'queue', action: 'confirmCoordinator', confirmed: true, token });
    expect(() => confirm(old.token)).toThrow();
    const renewed = preview(next);
    const [a] = next.tasks.task(task).assignments;
    expect(renewed.assignments).toEqual([a.id]);
    expect(runs).toHaveLength(1);
    confirm(renewed.token);
    expect(runs[1].thread.id).toBe(origin);
    expect(runs[1].text).not.toContain('Do not replay this instruction');
    const read = await call(runs[1], 'task_status', { task });
    expect(JSON.parse((await read.json()).result.content[0].text)).toMatchObject({
        task,
        phase: 'active',
        coordinator: true,
    });
    const write = await call(runs[1], 'start_worker', args);
    expect((await write.json()).result).toMatchObject({ isError: true, content: [{ text: 'Status only' }] });
    runs[1].n.end('completed');
    await flush();
    expect(() => confirm(renewed.token)).toThrow();
    expect(next.db.delegations).toEqual([]);
    expect(a.attempts).toHaveLength(0);
    expect(runs).toHaveLength(2);
});

test('halt interrupts delegation; changing one stopped row invalidates the old request without dispatching its sibling', async () => {
    const { s, open, row, plan, runs, codex } = setup();
    const t = plan([row('A'), row('B', { dependsOn: ['A'] })]);
    const parent = runs[0].thread;
    runs[0].fixtureHold = true;
    const response = await call(runs[0], 'start_worker', {
        island: codex.id,
        prompt: 'Check pending files',
        access: 'ask',
    });
    const request = s.db.delegations[0];
    expect(request.state).toBe('awaiting_approval');
    await s.taskCommand({ op: 'halt', task: t.id });
    await flush();
    expect((await response.json()).result.structuredContent).toMatchObject({
        code: 'approval_interrupted',
        retainedId: request.id,
        workerCreated: false,
    });
    expect(() => s.decide(parent.id, request.id, 'allow')).toThrow();
    const scope = roundAccess(t, s.snapshot());
    expect(scope.rows.map(r => r.editable)).toEqual(['stopped', 'pending']);
    const edit = (includeStopped: boolean) =>
        s.taskCommand({
            op: 'setRoundAccess',
            task: t.id,
            ids: [t.assignments[0].id],
            permission: 'full',
            includeStopped,
            signature: scope.signature,
        });
    expect(() => edit(false)).toThrow(tr('taskAccess.stale'));
    edit(true);
    expect(t.assignments.map(a => a.permission)).toEqual(['full', 'ask']);
    expect(parent.options.permission).toBe('full');
    expect(s.active.size).toBe(0);
    s.close();
    const next = open();
    expect(next.thread(parent.id).options.permission).toBe('full');
    expect(runs).toHaveLength(1);
    await next.taskCommand({ op: 'unhalt', task: t.id });
    const preview = next.taskCommand({ op: 'queue', action: 'previewWorker', id: request.id });
    expect(preview.state).toBe('stale');
    expect(preview.token).toBeUndefined();
    expect(runs).toHaveLength(2);
    expect(runs[1].thread.id).toBe(parent.id);
    expect(runs[1].options).toMatchObject({ permission: 'full', effort: 'xhigh' });
    const [a, b] = next.tasks.task(t.id).assignments;
    expect(a.attempts.map(r => r.kind)).toEqual(['dispatch', 'continue']);
    expect(b.attempts).toHaveLength(0);
    expect(next.db.state.threads.filter(th => th.delegatedFrom)).toHaveLength(0);
});

test('RC3 mixed discussion and RC2 native edits survive service recovery without borrowing consent', async () => {
    const { s, open, root, project, codex, runs } = setup();
    const guest = {
        ...codex,
        id: uuid(),
        provider: 'acp' as const,
        name: 'Guest',
        args: ['acp'],
    };
    s.settings({ ...s.db.settings, islands: [...s.db.settings.islands, guest] });
    const origin = s.create(project, codex.id);
    const seat = { island: codex.id, model: '', effort: '' };
    const native: Council = {
        id: uuid(),
        origin,
        createdAt: start,
        mode: 'single',
        question: 'Original question',
        rounds: 1,
        round: 1,
        phase: 'set-aside',
        seats: [seat],
        entries: [],
        attachments: {
            files: [{ name: 'context.txt', text: 'Local context' }],
            images: [],
            models: [''],
            receive: [true],
        },
    };
    const mixed: Council = {
        id: uuid(),
        origin,
        createdAt: start + 1,
        mode: 'compare',
        question: 'Compare approaches',
        rounds: 1,
        round: 1,
        phase: 'paused',
        pausedFor: 'interrupted',
        seats: [seat, { ...seat, island: guest.id }],
        entries: [],
        stances: ['For', 'Against'],
        textOnly: [guest.id],
    };
    const unconfirmed = { ...mixed, id: uuid(), question: 'Not approved', textOnly: undefined };
    s.close();
    const main = path.join(root, 'council.json');
    const side = path.join(root, 'council-acp.json');
    const damaged = { ...mixed, id: uuid(), textOnly: [uuid()] };
    const raw = JSON.stringify([native, mixed, damaged, unconfirmed]);
    fs.writeFileSync(main, raw);
    const next = open();
    expect(next.snapshot().councils).toEqual([native, mixed, unconfirmed]);
    const invalid = fs.readdirSync(root).filter(name => name.startsWith('council.json.invalid-'));
    expect(invalid).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, invalid[0]), 'utf8')).toBe(raw);
    const legacy = () => JSON.parse(fs.readFileSync(main, 'utf8')) as Council[];
    expect(legacy()).toEqual([native, unconfirmed]);
    expect(fs.readFileSync(side, 'utf8')).not.toContain('Local context');
    await expect(next.council.command({ op: 'retry', id: unconfirmed.id })).rejects.toThrow(
        tr('council.acpConsent'),
    );
    expect(next.db.state.threads).toHaveLength(1);
    expect(runs).toHaveLength(0);
    await next.council.command({ op: 'retry', id: mixed.id });
    expect(runs.map(r => [r.island.id, r.options.permission])).toEqual([
        [codex.id, 'read'],
        [guest.id, 'ask'],
    ]);
    expect(runs[1].getMcp).toBeUndefined();
    for (const [index, run] of runs.entries()) {
        run.n.emit('message.done', { role: 'assistant', id: 'reply', text: 'Proposal ' + index });
        run.n.end('completed');
    }
    await flush();
    await next.council.command({ op: 'adopt', id: mixed.id, seat: 1 });
    const adopted = structuredClone(next.council.items.find(c => c.id === mixed.id)!);
    expect(adopted.entries.map(e => e.text)).toEqual(['Proposal 0', 'Proposal 1']);
    expect(adopted.decision?.seat).toBe(1);
    next.close();
    // An old client can only see and change the legacy array.
    const [old, other] = legacy();
    old.question = 'Edited on RC2';
    fs.writeFileSync(main, JSON.stringify([old, other]));
    const back = open();
    expect(back.snapshot().councils).toEqual([old, adopted, other]);
    expect(back.db.state.threads).toHaveLength(3);
    for (const entry of adopted.entries)
        expect(back.thread(entry.thread).council).toEqual({ origin, id: mixed.id });
    await expect(back.council.command({ op: 'retry', id: other.id })).rejects.toThrow(
        tr('council.acpConsent'),
    );
    expect(legacy()).toEqual([old, other]);
    expect(runs).toHaveLength(2);
});

const usage = (percent: number) => ({
    rate_limits_available: true,
    rate_limits: {
        five_hour: {
            utilization: percent,
            resets_at: new Date(percent === 100 ? reset : reset + 300 * minute).toISOString(),
        },
        seven_day: { utilization: 5, resets_at: new Date(start + 7 * 86400000).toISOString() },
    },
});

test('relay, manual release and a five-hour reset only wake the successor; crash and redispatch preserve the decision', async () => {
    const { s, open, runs, codex, native, row, plan } = setup();
    const read = vi.spyOn(claude, 'readClaude').mockImplementation(async (island, _, hooks) => {
        hooks.quota!(island.id, 'claude-usage', usage(5));
    });
    const t = plan([row('A', { gate: 'review' }), row('B', { dependsOn: ['A'] })]);
    const source = runs[0].thread;
    s.limits.update(native.id, 'claude-usage', usage(100));
    runs[0].n.end('limit');
    const previous = current(t.assignments[0])!;
    s.resume(source.id, { resetOnce: { turn: previous.turns.at(-1)!, at: due } });
    const dest = s.relay(source.id, codex.id, 'Review here', {
        permission: 'ask',
        effort: 'xhigh',
        model: '',
    });
    expect(source.resetOnce).toBeUndefined();
    runs[1].n.end('completed');
    await flush();
    s.close();
    const next = open(),
        restored = next.tasks.task(t.id);
    const [a, b] = restored.assignments;
    expect(status(restored, a)).toBe('review');
    expect(status(restored, b)).toBe('blocked');
    const note = 'Keep only the accepted variant.';
    const pass = { op: 'action', task: t.id, assignment: a.id, action: 'pass', message: note } as const;
    expect(() =>
        next.taskCommand({ ...pass, expected: { attempt: previous.id, turn: previous.turns.at(-1) } }),
    ).toThrow(tr('review.changed'));
    expect(b.attempts).toHaveLength(0);
    next.taskCommand(pass);
    expect(() => next.taskCommand(pass)).toThrow();
    expect(next.snapshot().quotaWakeups).toMatchObject([
        { island: native.id, at: due, assignments: [{ key: 'B' }] },
    ]);
    vi.setSystemTime(due - 1);
    await next.limits.tick(Date.now());
    expect(read).not.toHaveBeenCalled();
    expect(runs).toHaveLength(2);
    vi.setSystemTime(due);
    await Promise.all([next.limits.tick(due), next.limits.tick(due)]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(3);
    runs[2].n.end('failed', 'Unexpected exit', 'crash');
    await flush();
    next.tasks.advance(restored);
    await next.limits.tick(due + minute);
    expect(status(restored, b)).toBe('failed');
    expect(runs).toHaveLength(3);
    const retry = { op: 'action', task: t.id, assignment: b.id, action: 'redispatch' } as const;
    next.taskCommand(retry);
    expect(() => next.taskCommand(retry)).toThrow();
    expect(runs).toHaveLength(4);
    for (const run of runs.slice(2)) {
        expect(run.thread.assignment).toBe(b.id);
        expect(run.island.id).toBe(native.id);
        expect(run.options).toMatchObject({ effort: 'xhigh', permission: 'ask' });
        expect(run.text.split(note)).toHaveLength(2);
    }
    expect(b.attempts.map(r => r.kind)).toEqual(['dispatch', 'redispatch']);
    expect(runs[3].thread.id).not.toBe(runs[2].thread.id);
    expect(a.attempts.map(r => r.thread)).toEqual([source.id, dest]);
    runs[3].n.end('completed');
    await flush();
    expect(status(restored, b)).toBe('done');
    expect(next.snapshot().quotaWakeups).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
});

test('a crashed assignment is not removable with a live sibling or an uncertain delivery; removal never invents success', async () => {
    const { s, open, runs, row, plan } = setup();
    const t = plan([row('A'), row('B')]);
    runs[0].n.end('failed', 'Unexpected exit', 'crash');
    await flush();
    const remove = () => s.taskCommand({ op: 'delete', task: t.id });
    expect(runs[1].thread.assignment).toBe(t.assignments[1].id);
    expect(() => s.remove(runs[0].thread.id)).toThrow();
    expect(remove).toThrow();
    runs[1].n.end('completed');
    await flush();
    const receipt = {
        id: uuid(),
        kind: 'relay' as const,
        source: runs[0].thread.id,
        thread: runs[1].thread.id,
        task: t.id,
        state: 'uncertain' as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        fingerprint: 'unknown',
        chars: 1,
    };
    s.deliveries.rows.push(receipt);
    expect(taskRemoval(s.snapshot(), t).kind).toBe('blocked');
    expect(remove).toThrow();
    s.receipt(receipt.id, { action: 'dismiss' });
    expect(taskRemoval(s.snapshot(), t).kind).toBe('delete');
    const history = runs.map(r => s.db.logs[r.thread.id].filter(e => e.kind === 'turn.ended'));
    remove();
    expect(remove).toThrow();
    expect(t.assignments[0].doneBy).toBeUndefined();
    s.close();
    const next = open();
    expect(next.db.state.tasks).toEqual([]);
    for (const [i, run] of runs.entries()) {
        expect(next.thread(run.thread.id).task).toBeUndefined();
        expect(next.db.logs[run.thread.id].filter(e => e.kind === 'turn.ended')).toEqual(history[i]);
    }
    await next.limits.tick(due);
    expect(runs).toHaveLength(2);
});
