import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { setTimeout as realDelay } from 'node:timers/promises';
import path from 'node:path';
import { request } from 'node:http';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { allowedAction } from '../../src/main/float-rules';
import { codexMcp, type Endpoint } from '../../src/main/collab-mcp';
import { Codex } from '../../src/main/providers/codex';
import { Acp } from '../../src/main/providers/acp';
import * as claude from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import type { Permission, Thread } from '../../src/shared/types';
import {
    APPROVAL_TIMEOUT_MS,
    DELEGATION_RETENTION_MS,
    type DelegationConfirmation,
} from '../../src/shared/collab';
import { current, fresh } from '../../src/shared/tasks';
import { taskRemoval } from '../../src/shared/task-removal';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const start = Date.parse('2026-12-27T02:00:00+08:00'),
    minute = 60_000,
    day = 24 * 60 * minute;
const services: Service[] = [];
const runs: Run[] = [];
const notices: string[] = [];
const advance = (ms: number) => vi.advanceTimersByTime(ms);
const immediate = () => new Promise<void>(resolve => setImmediate(resolve));
beforeEach(() => {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(start);
    const send = async (r: Run) => {
        r.beforePrompt?.();
        runs.push(r);
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(claude.Claude.prototype, 'send').mockImplementation(send);
    vi.spyOn(Acp.prototype, 'send').mockImplementation(send);
    vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, h) => {
        h.quota!(i.id, 'claude-usage', usage(5));
    });
});
function scan(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(file);
        else if (/\.jsonl?$/.test(file)) expect(fs.readFileSync(file, 'utf8')).not.toMatch(/clmcp_/i);
    }
}
afterEach(() => {
    try {
        for (const s of services.splice(0)) {
            if (!s.closing) s.close();
            scan(s.db.root);
        }
    } finally {
        runs.length = notices.length = 0;
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    }
});
const usage = (percent: number) => ({
    rate_limits_available: true,
    rate_limits: {
        five_hour: {
            utilization: percent,
            resets_at: new Date(
                percent === 100 ? start + 50 * minute : Date.now() + 300 * minute,
            ).toISOString(),
        },
        seven_day: { utilization: 5, resets_at: new Date(start + 7 * day).toISOString() },
    },
});
function open(root: string) {
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = new Service(
        db,
        () => {},
        () => false,
        i => {
            notices.push(i.key);
        },
    );
    taskCatalog(s);
    services.push(s);
    return s;
}
function setup(permission: Permission = 'ask', source: 'codex' | 'claude' | 'acp' = 'claude') {
    const root = tempDir(path.resolve('.cache/test/delegation-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const s = open(root),
        db = s.db,
        project = s.project(root);
    const [codex, native] = db.settings.islands;
    const acp = { ...codex, id: uuid(), provider: 'acp' as const, args: ['acp'], name: 'ACP' };
    s.settings({ ...db.settings, islands: [codex, native, acp], collab: { ...s.collab.cfg, maxWorkers: 2 } });
    const p = s.thread(
        s.create(project, source === 'claude' ? native.id : source === 'acp' ? acp.id : codex.id, {
            model: '',
            effort: '',
            permission,
        }),
    );
    s.send(p.id, 'parent', p.options);
    const run = s.active.get(p.id)!;
    run.fixtureHold = true;
    const send = (prompt = 'work', extra: Record<string, unknown> = {}) =>
        post(s, p, { island: codex.id, prompt, ...extra });
    const timeout = async (prompt = 'work', extra: Record<string, unknown> = {}) => {
        const call = await send(prompt, extra);
        const row = db.delegations.at(-1)!;
        expect(row?.state).toBe('awaiting_approval');
        advance(600_000);
        expect(await call.result).toMatchObject({
            code: 'approval_timed_out',
            workerCreated: false,
            retainedId: row.id,
            doNotRetryAutomatically: true,
        });
        return row;
    };
    return { s, root, db, p, run, codex, native, acp, project, send, timeout };
}

// Resolve the outer promise at response headers, not at the final JSON. This
// exercises both sides of the loopback transport while the fake clock advances.
async function post(s: Service, p: Thread, args: Record<string, unknown>, tool = 'start_worker') {
    const ep: Endpoint = await s.collab.endpoint(p.id)!;
    return new Promise<{ result: Promise<any>; abort: () => void; bytes: () => number }>(
        (resolve, reject) => {
            const q = request(
                ep.url,
                { method: 'POST', headers: { Authorization: 'Bearer ' + ep.token } },
                res => {
                    let body = '';
                    const result = new Promise<any>((done, fail) => {
                        res.on('data', chunk => {
                            body += chunk;
                        });
                        res.on('end', () => {
                            try {
                                const answer = JSON.parse(body).result;
                                const content = answer.content[0].text;
                                if (answer.isError && content.startsWith('{'))
                                    expect(answer.structuredContent).toEqual(JSON.parse(content));
                                done(
                                    answer.isError && !content.startsWith('{')
                                        ? { error: content }
                                        : JSON.parse(content),
                                );
                            } catch (e) {
                                fail(e);
                            }
                        });
                        res.on('aborted', () => done({ disconnected: true }));
                        res.on('error', fail);
                    });
                    resolve({ result, abort: () => res.destroy(), bytes: () => body.length });
                },
            );
            q.on('error', reject);
            q.end(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'coopland_' + tool, arguments: args },
                }),
            );
        },
    );
}
const inbox = (s: Service) => s.monitor.box.items.filter(i => i.state === 'open' && i.delegationId);
const workers = (s: Service) => s.db.state.threads.filter(t => t.delegatedFrom);
const confirm = (s: Service, token: string, full = false) =>
    s.collab.confirmDelegation({ token, confirmed: true, ...(full ? { confirmFull: true as const } : {}) });
const preview = (s: Service, id: string) => s.collab.previewDelegation(id);
const decisions = (s: Service, p: Thread) =>
    s.db.logs[p.id].filter(e => e.kind === 'approval.resolved').map(e => e.data);

test('DL-01 two independent 600-second waits release slots immediately and retain separate reminders', async () => {
    const { s, p, db, run, timeout } = setup();
    expect(APPROVAL_TIMEOUT_MS).toBe(600_000);
    expect(DELEGATION_RETENTION_MS).toBe(day);
    const first = await timeout('one');
    expect(s.collab.freeSlots(p.id)).toBe(2);
    expect(() => s.decide(p.id, first.id, 'allow')).toThrow();
    advance(minute);
    const second = await timeout('two');
    expect(Date.now()).toBe(start + 21 * minute);
    expect(db.state.threads).toEqual([p]);
    expect(db.delegations.map(r => r.state)).toEqual(['expired_retained', 'expired_retained']);
    expect(run.approvals.size).toBe(0);
    expect(s.collab.freeSlots(p.id)).toBe(2);
    expect(inbox(s).map(i => i.delegationId)).toEqual([first.id, second.id]);
    expect(s.monitor.box.items.filter(i => i.kind === 'approval').map(i => i.state)).toEqual([
        'expired',
        'expired',
    ]);
    expect(decisions(s, p).map(x => [x.decision, x.reason])).toEqual([
        ['expired', 'timeout'],
        ['expired', 'timeout'],
    ]);
    expect(runs).toHaveLength(1);
    expect(s.work(p.id)).toEqual([]);
});

test('DL-02 preview is a copy, a single confirmation launches the stored prompt and delivers once', async () => {
    const { s, p, run, timeout } = setup();
    const r = await timeout();
    run.n.end('completed');
    advance(2 * minute);
    const v = preview(s, r.id);
    v.prompt = 'edited';
    v.options.permission = 'full';
    expect(() => s.collab.confirmDelegation({ ...v, confirmed: true } as DelegationConfirmation)).toThrow();
    const { worker } = confirm(s, v.token!);
    expect(r).toMatchObject({ state: 'launched', workerThreadId: worker });
    expect(s.thread(worker)).toMatchObject({
        delegationId: r.id,
        workerAccess: 'ask',
        delegatedFrom: { thread: p.id, turn: r.parentTurn },
    });
    expect(s.active.get(worker)?.text).toBe('work');
    expect(s.work(p.id).some(w => w.id === worker)).toBe(true);
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(inbox(s)).toHaveLength(0);
    s.active.get(worker)!.n.end('completed');
    advance(100);
    expect(s.deliveries.rows).toMatchObject([{ kind: 'worker', source: worker, state: 'sending' }]);
    s.active.get(p.id)!.accepted!();
    s.active.get(p.id)!.n.end('completed');
    advance(1000);
    expect(s.deliveries.rows).toMatchObject([{ state: 'accepted' }]);
    expect(p.workerReports).toEqual([]);
    expect(s.active.size).toBe(0);
});

test('DL-03 full and ACP Turbo always require separate explicit consent, never session or pairs', async () => {
    const { s, p, db, codex, acp, send } = setup('full');
    const pairs = [codex, acp].map(i => p.island + '>' + i.id);
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs } });
    const calls = await Promise.all([codex, acp].map(i => send('work', { island: i.id, access: 'full' })));
    expect(s.collab.freeSlots(p.id)).toBe(0);
    for (const r of db.delegations) {
        expect(
            db.logs[p.id].find(e => e.kind === 'approval.requested' && e.data.id === r.id)?.data.session,
        ).toBe(false);
        expect(() => s.decide(p.id, r.id, 'session')).toThrow();
    }
    advance(10 * minute);
    for (const call of calls) expect(await call.result).toMatchObject({ code: 'approval_timed_out' });
    advance(5 * minute);
    for (const r of db.delegations) {
        const v = preview(s, r.id);
        expect(v.requiresFullConfirm).toBe(true);
        expect(() => confirm(s, v.token!)).toThrow();
        const child = confirm(s, v.token!, true);
        expect(s.thread(child.worker)).toMatchObject({ island: r.toIsland, workerAccess: 'full' });
    }
    expect(workers(s)).toHaveLength(2);
    expect(s.collab.cfg.pairs).toEqual(pairs);
});

test('DL-04 deny is final, not interruption or expiry', async () => {
    const { s, db, p, send } = setup();
    const call = await send(),
        r = db.delegations[0];
    advance(2 * minute);
    s.decide(p.id, r.id, 'deny');
    expect(s.collab.freeSlots(p.id)).toBe(2);
    expect(await call.result).toMatchObject({ code: 'user_denied', workerCreated: false });
    advance(13 * minute);
    expect(r.state).toBe('denied');
    expect(decisions(s, p)).toMatchObject([{ decision: 'deny', by: 'user' }]);
    expect(() => preview(s, r.id)).toThrow();
    expect(inbox(s)).toEqual([]);
    expect(workers(s)).toEqual([]);
});

test('DL-05 stop invalidates the live response, explicit cancellation invalidates the preview across restart', async () => {
    const { s, db, p, send, timeout, root } = setup();
    const a = await timeout('a'),
        token = preview(s, a.id).token!;
    const call = await send('b'),
        b = db.delegations[1];
    advance(4 * minute);
    await s.stop(p.id);
    expect(() => s.decide(p.id, b.id, 'allow')).toThrow();
    expect(() => confirm(s, token)).toThrow();
    expect(await call.result).toMatchObject({ code: 'approval_interrupted', retainedId: b.id });
    expect(b).toMatchObject({ state: 'interrupted_retained', reason: 'parent_stopped' });
    expect(s.collab.freeSlots(p.id)).toBe(2);
    advance(minute);
    const freshToken = preview(s, a.id).token!;
    s.collab.cancelDelegation(a.id);
    expect(() => confirm(s, freshToken)).toThrow();
    s.close();
    advance(5 * minute);
    const next = open(root);
    expect(next.db.delegations[0].state).toBe('cancelled');
    expect(() => preview(next, a.id)).toThrow();
    expect(inbox(next).map(i => i.delegationId)).toEqual([b.id]);
    expect(workers(next)).toEqual([]);
});

test('DL-06 close pending, reopen without notifications, quota reads or dispatch until re-confirmation', async () => {
    const { s, db, p, send, root } = setup();
    const call = await send(),
        r = db.delegations[0];
    advance(3 * minute);
    s.close();
    await call.result;
    const count = notices.length;
    advance(12 * minute);
    const next = open(root);
    advance(5 * minute);
    expect(next.db.delegations[0]).toMatchObject({ state: 'interrupted_retained', reason: 'app_closed' });
    expect(decisions(next, p)).toMatchObject([{ decision: 'interrupted', reason: 'app_closed' }]);
    expect(workers(next)).toEqual([]);
    expect(inbox(next)).toHaveLength(1);
    expect(notices).toHaveLength(count);
    expect(claude.readClaude).not.toHaveBeenCalled();
    advance(2 * minute);
    confirm(next, preview(next, r.id).token!);
    expect(workers(next)).toHaveLength(1);
});

test('DL-07 TTL starts at request creation, survives restart, rejects a stale preview at the deadline', async () => {
    const { s, timeout, root } = setup();
    const r = await timeout('original request');
    expect(r.expiresAt).toBe(start + day);
    const old = preview(s, r.id).token!;
    s.close();
    vi.setSystemTime(start + 6 * 60 * minute);
    const next = open(root);
    expect(() => confirm(next, old)).toThrow();
    const v = preview(next, r.id);
    expect(v.prompt).toBe('original request');
    advance(18 * 60 * minute - 1);
    expect(inbox(next)).toHaveLength(1);
    advance(1);
    expect(next.db.delegations[0].state).toBe('archived_expired');
    expect(next.monitor.box.items.find(i => i.delegationId === r.id)?.state).toBe('expired');
    expect(() => confirm(next, v.token!)).toThrow();
    expect(workers(next)).toEqual([]);
});

test('DL-07 sleep skips timer callbacks: the original decision and the preview still fail closed', async () => {
    const { s, p, db, send } = setup();
    const call = await send(),
        r = db.delegations[0];
    vi.setSystemTime(start + 600_000);
    expect(() => s.decide(p.id, r.id, 'session')).toThrow();
    expect(await call.result).toMatchObject({ code: 'approval_timed_out' });
    const v = preview(s, r.id);
    vi.setSystemTime(start + day + 1);
    expect(() => confirm(s, v.token!)).toThrow();
    expect(r.state).toBe('archived_expired');
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(workers(s)).toEqual([]);
});

test.each(['model', 'environment', 'plan', 'extra', 'permission', 'prompt'] as const)(
    'DL-08 %s drift invalidates the preview without silently changing the request',
    async change => {
        const { s, db, p, codex, timeout } = setup('ask', 'codex');
        codex.workerModel = 'M1';
        s.models[codex.id] = [{ model: 'M1', default: true, efforts: ['high'] }];
        const r = await timeout();
        const token = preview(s, r.id).token!;
        switch (change) {
            case 'model':
                s.models[codex.id] = [{ model: 'M2', default: true, efforts: ['high'] }];
                break;
            case 'environment':
                codex.home = db.root;
                break;
            case 'extra':
                db.state.projects[0].extra = [path.join(db.root, 'raw')];
                break;
            case 'plan':
                p.options.mode = 'plan';
                break;
            case 'permission':
                p.options.permission = 'read';
                break;
            case 'prompt':
                r.prompt = 'forged';
                break;
        }
        expect(() => confirm(s, token)).toThrow();
        expect(preview(s, r.id)).toMatchObject({ state: 'stale', staleReason: expect.any(String) });
        expect(preview(s, r.id).token).toBeUndefined();
        expect(workers(s)).toHaveLength(0);
        s.collab.cancelDelegation(r.id);
        expect(inbox(s)).toEqual([]);
    },
);

test('DL-08 session consent revalidates before writing pairs; disabling collaboration cancels live and retained requests', async () => {
    const { s, db, codex, p, send } = setup();
    const call = await send(),
        r = db.delegations[0];
    codex.workerMemory = false;
    s.decide(p.id, r.id, 'session');
    expect(await call.result).toMatchObject({ workerCreated: false });
    expect(s.collab.cfg.pairs).toEqual([]);
    expect(decisions(s, p)).toMatchObject([{ decision: 'expired', reason: 'changed' }]);
    const next = await send('second');
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, enabled: false } });
    expect(await next.result).toMatchObject({ code: 'collab_disabled' });
    expect(db.delegations.map(x => x.state)).toEqual(['cancelled', 'cancelled']);
    expect(inbox(s)).toHaveLength(0);
    expect(s.collab.freeSlots(p.id)).toBe(2);
    expect(workers(s)).toHaveLength(0);
});

test.each(['archive', 'relay', 'remove island'] as const)(
    'DL-08 %s permanently cancels an outstanding request',
    async action => {
        const { s, db, p, run, timeout, codex } = setup();
        const r = await timeout();
        const token = preview(s, r.id).token!;
        run.n.end('completed');
        if (action === 'archive') {
            s.archive(p.id, true);
            s.archive(p.id, false);
        }
        if (action === 'relay') {
            p.relayTo = uuid();
            db.save();
        }
        if (action === 'remove island')
            s.settings({ ...db.settings, islands: db.settings.islands.filter(i => i.id !== codex.id) });
        expect(r.state).toBe('cancelled');
        expect(() => confirm(s, token)).toThrow();
        expect(inbox(s)).toHaveLength(0);
    },
);

test('DL-09 auth and quota holds block launch, no automatic check at reset, fresh manual confirmation required', async () => {
    const { s, native, timeout, send } = setup('ask', 'codex');
    const r = await timeout('review', { island: native.id });
    const v = preview(s, r.id);
    s.limits.update(native.id, 'claude-usage', usage(100));
    expect(() => confirm(s, v.token!)).toThrow();
    expect(preview(s, r.id).blocked).toBe('quota');
    s.tasks.recovery.hold(native);
    expect(preview(s, r.id).blocked).toBe('auth');
    expect(await (await send('new', { island: native.id })).result).toMatchObject({ code: 'auth_required' });
    expect(s.db.delegations).toHaveLength(1);
    delete s.db.state.loginHolds;
    for (const m of [51, 60]) {
        vi.setSystemTime(start + m * minute);
        await s.limits.tick(Date.now());
    }
    expect(claude.readClaude).not.toHaveBeenCalled();
    expect(workers(s)).toHaveLength(0);
    s.limits.update(native.id, 'claude-usage', usage(5));
    expect(() => confirm(s, v.token!)).toThrow();
    confirm(s, preview(s, r.id).token!);
    expect(workers(s)).toHaveLength(1);
});

test('DL-09 live reservations and running workers count against re-confirmation, no background queue', async () => {
    const { s, db, p, send, timeout } = setup();
    const r = await timeout();
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, maxWorkers: 1 } });
    const v = preview(s, r.id);
    const next = await send('second');
    expect(() => confirm(s, v.token!)).toThrow();
    expect(preview(s, r.id).blocked).toBe('slots');
    s.decide(p.id, db.delegations[1].id, 'allow');
    const child = await next.result;
    expect(preview(s, r.id).blocked).toBe('slots');
    s.active.get(child.worker)!.n.end('completed');
    advance(minute);
    expect(r.state).toBe('expired_retained');
    expect(preview(s, r.id).token).toBeTruthy();
});

test('DL-10 float cannot preview, confirm or cancel, and concurrent consumption succeeds exactly once', async () => {
    const { s, timeout } = setup();
    const r = await timeout();
    for (const op of ['previewDelegation', 'confirmDelegation', 'cancelDelegation'])
        expect(allowedAction('float', true, 'app#float', 'app', op)).toBe(false);
    const v = preview(s, r.id);
    const results = await Promise.allSettled([0, 1].map(async () => confirm(s, v.token!)));
    expect(results.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(workers(s)).toHaveLength(1);
    expect(() => s.collab.cancelDelegation(r.id)).toThrow();
});

test.each(['approved', 'timed out'])(
    'DL-11 identical pending retries merge when the newest request is %s',
    async outcome => {
        const { s, p, db, send, timeout } = setup();
        const first = await timeout('same');
        const v = preview(s, first.id);
        advance(minute);
        const call = await send('same', { title: 'different title' }),
            second = db.delegations[1];
        expect(await (await send('same')).result).toMatchObject({ code: 'duplicate' });
        expect(db.delegations).toHaveLength(2);
        expect(() => confirm(s, v.token!)).toThrow();
        expect(preview(s, first.id).blocked).toBe('duplicate');
        if (outcome === 'approved') {
            s.decide(p.id, second.id, 'allow');
            expect(first.supersededBy).toBe((await call.result).worker);
            expect(inbox(s)).toHaveLength(0);
        } else {
            advance(600_000);
            expect(await call.result).toMatchObject({ code: 'approval_timed_out' });
            expect(first.supersededBy).toBe(second.id);
            expect(inbox(s).map(i => i.delegationId)).toEqual([second.id]);
            confirm(s, preview(s, second.id).token!);
        }
        expect(first.state).toBe('superseded');
        expect(() => preview(s, first.id)).toThrow();
        expect(workers(s)).toHaveLength(1);
    },
);

test('DL-12 crash after launching marker, before atomic creation, cannot replay a worker', async () => {
    const { s, root, db, timeout, p } = setup();
    const r = await timeout();
    const token = preview(s, r.id).token!;
    const save = db.save.bind(db);
    const persist = vi.spyOn(db, 'save').mockImplementation(() => {
        if (r.state === 'launching') save();
        else throw Error('crash');
    });
    expect(() => confirm(s, token)).toThrow();
    persist.mockRestore();
    expect(db.state.threads).toEqual([p]);
    expect(s.collab.freeSlots(p.id)).toBe(2);
    const next = open(root);
    expect(preview(next, r.id)).toMatchObject({ state: 'stale', staleReason: 'interrupted_during_launch' });
    expect(() => confirm(next, token)).toThrow();
    expect(workers(next)).toEqual([]);
});

test('DL-12 failed first send after commit leaves one linked worker, never a replayable request', async () => {
    const { s, root, timeout } = setup();
    const r = await timeout(),
        token = preview(s, r.id).token!;
    vi.spyOn(s, 'send').mockImplementationOnce(() => {
        throw Error('send failed');
    });
    expect(() => confirm(s, token)).toThrow(/worker_send_failed/);
    const next = open(root);
    expect(workers(next)).toMatchObject([{ delegationId: r.id }]);
    expect(next.db.delegations[0]).toMatchObject({ state: 'launched', workerThreadId: workers(next)[0].id });
    expect(() => preview(next, r.id)).toThrow();
});

test('DL-12 uncertain worker receipt never wakes automatically; confirmed resend delivers just once', async () => {
    const { s, p, run, root, timeout } = setup();
    const r = await timeout();
    run.n.end('completed');
    const { worker } = confirm(s, preview(s, r.id).token!);
    s.active.get(worker)!.n.end('completed');
    advance(100);
    expect(s.deliveries.rows[0].state).toBe('sending');
    s.close();
    const next = open(root);
    const receipt = next.deliveries.rows[0];
    expect(receipt).toMatchObject({ kind: 'worker', state: 'uncertain' });
    expect(next.monitor.box.items.some(i => i.receipt === receipt.id && i.state === 'open')).toBe(true);
    advance(5 * minute);
    expect(next.active.size).toBe(0);
    next.deliveries.action(receipt.id, { action: 'resend', confirmed: true });
    expect(() => next.deliveries.action(receipt.id, { action: 'resend', confirmed: true })).toThrow();
    next.active.get(p.id)!.accepted!();
    next.active.get(p.id)!.n.end('completed');
    advance(100);
    expect(next.deliveries.rows.map(x => x.state)).toEqual(['resent', 'accepted']);
    expect(next.active.size).toBe(0);
});

test('DL-12 explicit worker_result acknowledges a completed turn before auto-resume', async () => {
    const { s, p, run, timeout } = setup();
    const r = await timeout();
    const child = confirm(s, preview(s, r.id).token!);
    s.active.get(child.worker)!.n.end('completed');
    expect(p.workerReports).toHaveLength(1);
    await (
        await post(s, p, child, 'worker_result')
    ).result;
    run.n.end('completed');
    advance(1000);
    expect(p.workerReports).toEqual([]);
    expect(s.deliveries.rows).toEqual([]);
    expect(s.active.size).toBe(0);
});

function board(s: Service, project: string, island: string, dispatch = false) {
    const task = s.taskCommand({ op: 'create', project, title: 'Plan', goal: 'Goal' }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = dispatch;
    t.reportToCoordinator = false;
    t.maxParallel = 1;
    s.taskCommand({
        op: 'draft',
        task,
        assignments: [{ ...fresh(island), title: 'A', brief: 'review', writeScope: ['src/check.ts'] }],
    });
    return t;
}

test('DL-13 drafts, halted tasks, budgets and confirmed removal govern retained coordinator requests', async () => {
    const { s, p, db, run, native, send, timeout } = setup();
    const creation = await post(
        s,
        p,
        {
            requestId: 'board',
            revision: 0,
            title: 'Plan',
            goal: 'review',
            assignments: [{ ...fresh(native.id), title: 'A', brief: 'review' }],
        },
        'create_task_draft',
    );
    const { task } = await creation.result;
    const t = s.tasks.task(task);
    expect(t.coordinator?.thread).toBe(p.id);
    expect(await (await send()).result).toMatchObject({ code: 'task_not_approved' });
    expect(db.delegations).toHaveLength(0);
    run.n.end('completed');
    t.autoDispatch = false;
    s.taskCommand({ op: 'approve', task: t.id });
    const turn = s.send(p.id, 'coordinate', p.options);
    const r = await timeout(),
        token = preview(s, r.id).token!;
    db.add(p.id, turn, 'usage', { scope: 'final', source: 'cli-final', input: 1200 });
    t.budget = 1000;
    expect(s.limits.exhausted(t)).toBe(true);
    expect(() => confirm(s, token)).toThrow();
    expect(preview(s, r.id).blocked).toBe('budget');
    expect(await (await send('extra')).result).toMatchObject({ code: 'budget_exhausted' });
    t.budget = null;
    const resumed = preview(s, r.id).token!;
    s.active.get(p.id)!.n.end('completed');
    await s.taskCommand({ op: 'halt', task: t.id });
    expect(() => confirm(s, resumed)).toThrow();
    expect(preview(s, r.id).blocked).toBe('halted');
    const removal = taskRemoval(s.snapshot(), t);
    if (removal.kind !== 'cancel') throw Error('expected cancel');
    s.taskCommand(removal.command);
    expect(r).toMatchObject({ state: 'cancelled', reason: 'task_removed' });
    expect(inbox(s)).toEqual([]);
    expect(workers(s)).toEqual([]);
});

test('DL-14 only the formal assignment wakes after reset on the same island', async () => {
    const { s, p, project, native, timeout } = setup('ask', 'codex');
    const r = await timeout('review', { island: native.id });
    s.limits.update(native.id, 'claude-usage', usage(100));
    const t = board(s, project, native.id, true);
    s.taskCommand({ op: 'approve', task: t.id });
    const a = t.assignments[0];
    expect(current(a)).toBeUndefined();
    expect(s.snapshot().quotaWakeups?.[0].assignments.map(x => x.key)).toEqual(['A']);
    vi.setSystemTime(start + 51 * minute);
    await s.limits.tick(Date.now());
    await s.limits.tick(Date.now() + 1000);
    expect(claude.readClaude).toHaveBeenCalledTimes(1);
    expect(current(a)?.status).toBe('running');
    expect(a.attempts).toHaveLength(1);
    expect(r.state).toBe('expired_retained');
    expect(workers(s)).toEqual([]);
    expect(s.collab.freeSlots(p.id)).toBe(2);
});

test('DL-15 ACP gets early headers and heartbeat bytes past five minutes, then a real disconnect releases the slot', async () => {
    const { s, p, db, run, send } = setup('ask', 'acp');
    const endpoint = await s.collab.endpoint(p.id)!;
    expect(codexMcp(endpoint)).toMatchObject({
        config: { 'mcp_servers.coopland': { tool_timeout_sec: 660 } },
    });
    const call = await send();
    const r = db.delegations[0];
    advance(305_000);
    for (let n = 0; n < 100 && call.bytes() < 5; n++) await immediate();
    expect(call.bytes()).toBeGreaterThanOrEqual(5);
    expect(r.state).toBe('awaiting_approval');
    expect(s.collab.freeSlots(p.id)).toBe(1);
    call.abort();
    await call.result;
    for (let n = 0; n < 100 && run.approvals.size; n++) await immediate();
    expect(run.approvals.size).toBe(0);
    expect(s.collab.freeSlots(p.id)).toBe(2);
    expect(r).toMatchObject({ state: 'interrupted_retained', reason: 'transport_aborted' });
    expect(() => s.decide(p.id, r.id, 'allow')).toThrow();
    expect(inbox(s)).toHaveLength(1);
    expect(workers(s)).toHaveLength(0);
});

test('DL-16 no credentials on disk, no delegation bodies in the index, no unexpected settings mutations', async () => {
    const { s, db, root, p, send, timeout } = setup();
    const settings = () => fs.readFileSync(path.join(root, 'settings.json'), 'utf8');
    const before = settings();
    const ep = await s.collab.endpoint(p.id)!;
    for (const secret of [ep.token, 'sk-' + 'x'.repeat(40), 'Bearer ' + 'z'.repeat(32)]) {
        expect(await (await send(secret)).result).toHaveProperty('error');
    }
    expect(db.delegations).toHaveLength(0);
    const r = await timeout('private payload');
    const v = preview(s, r.id);
    expect(JSON.stringify(s.index())).not.toContain('private payload');
    expect(JSON.stringify(inbox(s))).not.toContain('private payload');
    expect(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).not.toContain(v.token!);
    s.collab.cancelDelegation(r.id);
    expect(settings()).toBe(before);
    expect(s.collab.cfg.pairs).toEqual([]);
    scan(root);
});

test('limited delegation is a revocable, expiring proposal only; task ownership, route and path must match', async () => {
    const { s, root, p, project, codex, send } = setup('full');
    codex.model = 'M1';
    s.models[codex.id] = [{ model: 'M1', default: true, efforts: ['high'] }];
    const t = board(s, project, codex.id);
    s.taskCommand({ op: 'approve', task: t.id });
    const a = t.assignments[0],
        limited = s.collab.limited;
    const scope = {
        task: t.id,
        assignment: a.id,
        island: a.island,
        model: 'M1',
        ceiling: 'ask' as const,
        paths: ['src/check.ts'],
        expiresAt: Date.now() + minute,
    };
    for (const change of [
        { task: uuid() },
        { assignment: uuid() },
        { island: p.island },
        { model: 'M2' },
        { model: '' },
        { paths: [] },
        { paths: ['../outside'] },
        { paths: ['src'] },
        { paths: ['src/check.ts', 'more'] },
        { ceiling: 'full' },
        { expiresAt: Date.now() },
        { enabled: true },
    ])
        expect(() => limited.preview({ ...scope, ...change } as typeof scope)).toThrow();
    const revoke = limited.preview(scope);
    expect(revoke).toMatchObject({ ...scope, state: 'pending', enabled: false });
    expect(() => confirm(s, revoke.id, true)).toThrow();
    expect(limited.revoke(revoke.id)).toMatchObject({ state: 'revoked', enabled: false });
    expect(() => limited.revoke(revoke.id)).toThrow();
    const expires = limited.preview(scope);
    advance(minute);
    expect(limited.status(expires.id)).toMatchObject({ state: 'expired', enabled: false });
    const pending = limited.preview({ ...scope, expiresAt: Date.now() + minute });
    const call = await send('work');
    const r = s.db.delegations[0];
    expect(r.state).toBe('awaiting_approval');
    expect(await (await send('work', { grant: pending.id })).result).toHaveProperty('error');
    s.decide(p.id, r.id, 'deny');
    await call.result;
    expect(s.collab.cfg.pairs).toEqual([]);
    a.writeScope = [];
    expect(limited.status(pending.id).state).toBe('stale');
    s.close();
    const next = open(root);
    expect(() => next.collab.limited.status(pending.id)).toThrow();
    expect(workers(next)).toEqual([]);
});

test('DL-06/11 abrupt exit during an identical retry recovers only the newest reminder and never launches', async () => {
    const { s, db, p, root, timeout, send } = setup();
    const first = await timeout();
    const call = await send();
    const second = db.delegations[1];
    // Freeze the on-disk image before any graceful shutdown callbacks run.
    db.flushLogs();
    const image = tempDir(path.resolve('.cache/test/delegation-image-'));
    fs.cpSync(root, image, { recursive: true });
    s.close();
    await call.result;
    vi.stubEnv('COOPLAND_DATA', image);
    const next = open(image);
    expect(next.db.delegations).toMatchObject([
        { id: first.id, state: 'superseded', supersededBy: second.id },
        { id: second.id, state: 'interrupted_retained', reason: 'app_closed' },
    ]);
    expect(inbox(next).map(i => i.delegationId)).toEqual([second.id]);
    expect(decisions(next, p).at(-1)).toMatchObject({ decision: 'interrupted', reason: 'app_closed' });
    expect(workers(next)).toEqual([]);
    expect(preview(next, second.id).prompt).toBe('work');
});

test('DL-11 adding a pair cannot silently start the retry of a timed-out request', async () => {
    const { s, db, p, codex, timeout, send } = setup();
    const old = await timeout();
    const pairs = [p.island + '>' + codex.id];
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs } });
    const next = await send();
    expect(workers(s)).toHaveLength(0);
    expect(db.delegations[1].state).toBe('awaiting_approval');
    s.decide(p.id, db.delegations[1].id, 'allow');
    const result = await next.result;
    expect(old.supersededBy).toBe(result.worker);
    expect(db.delegations[1].closedBy).toBe('user');
    expect(s.collab.cfg.pairs).toEqual(pairs);
});

test('DL-13 running assignment cannot lend a worker after its budget is exhausted or its attempt changes', async () => {
    const { s, db, project, codex, native } = setup();
    const t = board(s, project, native.id, true);
    s.taskCommand({ op: 'approve', task: t.id });
    const a = t.assignments[0],
        attempt = current(a)!,
        parent = s.thread(attempt.thread);
    const call = await post(s, parent, { island: codex.id, prompt: 'check' });
    advance(600_000);
    const { retainedId } = await call.result;
    const v = preview(s, retainedId);
    expect(v.assignment).toBe(a.id);
    db.add(parent.id, attempt.turns.at(-1), 'usage', { scope: 'final', source: 'cli-final', input: 2000 });
    a.budget = 1000;
    expect(s.limits.exhausted(t, a)).toBe(true);
    expect(() => confirm(s, v.token!)).toThrow();
    expect(preview(s, v.id).blocked).toBe('budget');
    a.budget = null;
    a.attempts.push({ ...attempt, id: uuid(), n: 2 });
    expect(preview(s, v.id).state).toBe('stale');
    expect(workers(s)).toEqual([]);
});

test('DL-15 the existing ACP stdio bridge parses the streamed timeout as one MCP error', async () => {
    const { s, p, run, codex } = setup('ask', 'acp');
    const { url, token } = await s.collab.endpoint(p.id)!;
    const result = new Promise<string>((resolve, reject) => {
        const child = execFile(
            process.execPath,
            [path.resolve('src/main/collab-stdio.cjs')],
            {
                windowsHide: true,
                timeout: 10_000,
                env: { ...process.env, COOPLAND_MCP_URL: url, COOPLAND_MCP_TOKEN: token },
            },
            (error, out) => (error ? reject(error) : resolve(out)),
        );
        child.stdin!.end(
            JSON.stringify({
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: { name: 'coopland_start_worker', arguments: { island: codex.id, prompt: 'check' } },
            }) + '\n',
        );
    });
    for (let n = 0; n < 400 && !run.approvals.size; n++) await realDelay(10);
    expect(run.approvals.size).toBe(1);
    advance(305_000);
    expect(run.approvals.size).toBe(1);
    advance(295_000);
    const response = JSON.parse(await result);
    expect(response).toMatchObject({
        id: 4,
        result: {
            isError: true,
            structuredContent: {
                code: 'approval_timed_out',
                workerCreated: false,
                doNotRetryAutomatically: true,
            },
        },
    });
    expect(response.result.content).toHaveLength(1);
    expect(JSON.parse(response.result.content[0].text)).toEqual(response.result.structuredContent);
    expect(workers(s)).toEqual([]);
});

test('DL-11 replay after success returns the existing worker only for the same parent turn', async () => {
    const { s, db, p, run, send } = setup();
    const first = await send();
    advance(599_999);
    s.decide(p.id, db.delegations[0].id, 'session');
    const worker = await first.result;
    expect(worker.worker).toBeTruthy();
    expect(await (await send()).result).toEqual(worker);
    expect(db.delegations).toHaveLength(1);
    expect(workers(s)).toHaveLength(1);
    expect(decisions(s, p)).toMatchObject([{ decision: 'session', by: 'user' }]);
    run.n.end('completed');
    s.send(p.id, 'new turn', p.options);
    const next = await (await send()).result;
    expect(next.worker).not.toBe(worker.worker);
    expect(workers(s)).toHaveLength(2);
});

test('DL-05 normal parent completion interrupts consent without classifying a refusal', async () => {
    const { s, p, db, run, send } = setup();
    const call = await send(),
        r = db.delegations[0];
    run.n.end('completed');
    expect(await call.result).toMatchObject({
        code: 'approval_interrupted',
        workerCreated: false,
        retainedId: r.id,
    });
    expect(decisions(s, p)).toMatchObject([{ decision: 'interrupted', reason: 'parent_ended' }]);
    expect(s.monitor.box.items.find(x => x.request === r.id)?.state).toBe('expired');
    expect(inbox(s)).toHaveLength(1);
    expect(s.collab.freeSlots(p.id)).toBe(2);
});
