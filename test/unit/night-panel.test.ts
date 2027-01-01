import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import path from 'node:path';
import fs from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { allowedAction } from '../../src/main/float-rules';
import { registeredTools } from '../../src/main/collab-mcp';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import {
    current,
    fresh,
    type PanelCommand,
    type PanelLimits,
    type PanelReview,
    type Input,
} from '../../src/shared/tasks';
import { zero } from '../../src/shared/types';
import { TaskAuthority } from '../../src/renderer/task-authority';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function count(r: Run) {
    r.n.known.add('input');
    r.n.set({ ...zero(), input: 20 });
}
function finish(r: Run) {
    r.n.emit('message.done', { id: 'result', role: 'assistant', text: 'Checked' });
    count(r);
    r.n.end('completed');
}
async function fixture(n = 1) {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/night-panel-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const frame = {};
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const [first, second] = db.settings.islands;
    let defer = false;
    const sent: Run[] = [];
    const send = async (r: Run) => {
        if (defer) return;
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        sent.push(r);
    };
    for (const p of [Codex.prototype, Claude.prototype]) {
        vi.spyOn(p, 'send').mockImplementation(send);
        vi.spyOn(p, 'stop').mockImplementation(async r => {
            r.cancel = true;
        });
    }
    function open(store: Store) {
        s = new Service(
            store,
            () => {},
            undefined,
            undefined,
            () => frame,
        );
        const panel = s.authority.attachPanel();
        s.authority.resetPanel();
        for (const i of [first, second]) {
            s.models[i.id] = [{ model: 'test', default: true, efforts: ['high'] }];
            s.limits.values[i.id] = {
                island: i.id,
                provider: i.provider,
                source: i === first ? 'codex-read' : 'claude-usage',
                observedAt: Date.now(),
                allowed: true,
                windows:
                    i.provider === 'claude'
                        ? [{ id: 'five_hour', label: '5h', usedPct: 10, resetsAt: Date.now() + 3600000 }]
                        : [],
            };
        }
        return panel;
    }
    let panel = open(db);
    const options = { permission: 'ask' as const, model: 'test', effort: 'high' };
    const co = s.create(s.project(root), first.id, options);
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Board',
        goal: 'Check',
    }) as string;
    const t = s.tasks.task(task);
    const row = (key: string): Input => ({
        ...fresh(first.id, key),
        title: key,
        brief: 'Verify',
        model: 'test',
        writeScope: [key + '.ts'],
        budget: 3000,
        gate: 'review',
    });
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = { assignments: Array.from({ length: n }, (_, i) => row('A' + i)) };
    s.tasks.command({ op: 'approve', task });
    await s.interactive(co, 'Coordinate', options);
    const run = s.active.get(co)!;
    count(run);
    const a = t.assignments[0];
    const launch = (x = a) => s.active.get(s.tasks.launch(t, x, 'dispatch'))!;
    const fail = async (x = a) => {
        const r = launch(x);
        count(r);
        r.n.end('failed', 'fixture', 'other');
        await flush();
    };
    const call = (name: string, args: object) => s.operations.call(t, run.thread, run.localTurn!, name, args);
    const base = () => ({ task, revision: t.planRevision!, requestId: uuid() });
    const actions = async (action = 'retry', xs = [a]) => {
        const x = {
            ...base(),
            rows: xs.map(x => ({
                action,
                assignment: x.id,
                attempt: current(x)!.id,
                ...(action === 'relay' && { target: second.id }),
            })),
        };
        const { token } = (await call('task_actions_preview', x)) as { token: string };
        return { token, execute: async () => call('execute_task_actions', { ...x, token }) };
    };
    const round = async () => {
        finish(launch());
        await flush();
        s.tasks.command({ op: 'action', task, assignment: a.id, action: 'pass', message: 'OK' });
        t.autoDispatch = true;
        db.save();
        const x = { ...base(), assignments: [{ ...row('B'), dependsOn: [a.key] }] };
        const { token } = (await call('task_round_preview', x)) as { token: string };
        return { token, execute: async () => call('execute_task_round', { ...x, token }) };
    };
    const board = (c: PanelCommand) => panel.command(frame, c);
    const status = () => board({ action: 'status', task });
    const limits = (token: string, assignments?: string[]): PanelLimits => ({
        kind: 'operations',
        maxTokens: 3000,
        maxRounds: 1,
        maxParallel: 1,
        minutes: 1,
        picks: [assignments ? { token, assignments } : { token }],
    });
    const preview = async (limits: PanelLimits) =>
        (await board({ action: 'preview', task, revision: t.planRevision!, limits })).review!;
    const start = (review: PanelReview) =>
        board({ action: 'start', task, review: review.id, confirmed: true });
    const approve = async (token: string, assignments?: string[]) =>
        start(await preview(limits(token, assignments)));
    const council: PanelLimits = {
        kind: 'council',
        minutes: 10,
        maxTokens: 3000,
        maxRounds: 2,
        islands: [first.id],
    };
    const reopen = () => {
        s.close();
        panel = open(new Store(root));
    };
    return {
        panel,
        t,
        a,
        task,
        frame,
        board,
        first,
        second,
        co,
        run,
        db,
        launch,
        fail,
        actions,
        round,
        sent,
        limits,
        preview,
        start,
        status,
        approve,
        council,
        reopen,
        hold: () => {
            defer = true;
        },
    };
}

test('source, frame and channel: no float, child, foreign URL, forged decision or MCP entry', async () => {
    const page = 'file:///offline/index.html';
    for (const name of ['taskAuthority', 'council']) {
        expect(allowedAction('main', true, page, page, name)).toBe(true);
        expect(allowedAction('float', true, page + '#float', page, name)).toBe(false);
        expect(allowedAction('main', false, page, page, name)).toBe(false);
        expect(allowedAction('main', true, page + '#float', page, name)).toBe(false);
        expect(allowedAction('unknown', true, page, page, name)).toBe(false);
    }
    const source = fs.readFileSync('src/main/index.ts', 'utf8');
    expect(source).toContain('frame === event.sender.mainFrame');
    expect(source).toContain('panel.command(frame, args[0])');
    expect(JSON.stringify(registeredTools.map(x => x.name))).not.toMatch(
        /authorize|taskAuthority|grant|approve/i,
    );
    const b = await fixture();
    for (const action of ['status', 'start', 'preview', 'pause', 'revoke', 'reject'])
        await expect(b.panel.command({}, { action, task: b.task } as PanelCommand)).rejects.toThrow(
            'board_only',
        );
    await expect(
        b.board({ task: b.task, action: 'status', frame: b.frame } as PanelCommand),
    ).rejects.toThrow();
    expect((await b.status()).active).toBeUndefined();
    expect(s.council.grants.grants).toHaveLength(0);
});

test('offline rendering: all locales, no grants inferred from messages or stored active markers', async () => {
    const b = await fixture();
    b.t.panelDecision = { at: 1, state: 'active' };
    for (const lang of languages) {
        setLanguage(lang);
        const html = renderToStaticMarkup(
            createElement(TaskAuthority, { s: s.snapshot(), t: b.t, blocked: false }),
        );
        expect(html).toContain(tr('panel.title'));
        expect(html).toContain('aria-haspopup="dialog"');
        expect(html).not.toContain('authority-start');
        expect(html).not.toContain(tr('panel.pause'));
    }
    expect(b.t.authority).toBeUndefined();
});

test('no grant, preview alone and rejection never start work; delayed confirmation fails', async () => {
    const b = await fixture();
    await b.fail();
    const x = await b.actions();
    const preview = await b.preview(b.limits(x.token, [b.a.id]));
    expect(preview.batches[0].rows[0]).not.toHaveProperty('subject');
    expect((await b.status()).pending).toHaveLength(1);
    expect(await x.execute()).toMatchObject({ receipt: null });
    await expect(b.start(preview)).rejects.toThrow();
    const y = await b.actions(),
        review = await b.preview(b.limits(y.token, [b.a.id]));
    const result = await b.board({ task: b.task, action: 'reject', token: y.token });
    expect(result).toMatchObject({ pending: [], decision: { state: 'rejected' } });
    await expect(b.start(review)).rejects.toThrow();
    expect(await y.execute()).toMatchObject({ receipt: null });
    expect(b.a.attempts).toHaveLength(1);
});

test('only selected rows; token, round and parallel caps apply across batches, not to each in isolation', async () => {
    const b = await fixture(2);
    const other = b.t.assignments[1];
    await b.fail();
    await b.fail(other);
    const x = await b.actions('retry', [b.a, other]);
    const y = await b.actions('relay', [other]);
    const l = b.limits(x.token, [b.a.id]);
    if (l.kind !== 'operations') throw Error();
    const picks = [...l.picks, { token: y.token, assignments: [other.id] }];
    const policy = { ...l, picks, maxParallel: 2, maxTokens: 6000, maxRounds: 2 };
    for (const change of [
        { minutes: 0 },
        { minutes: 6 },
        { minutes: 1.5 },
        { maxTokens: 5999 },
        { maxTokens: null },
        { maxRounds: 1 },
        { maxParallel: 1 },
        { maxParallel: 999 },
        { grant: true },
        { picks: [...picks, picks[0]] },
    ]) {
        await expect(b.preview({ ...policy, ...change } as PanelLimits)).rejects.toThrow();
    }
    const p = await b.preview(policy);
    expect(p.batches[1].rows[0].after?.island).toBe(b.second.id);
    expect(p.batches[0].rows).toHaveLength(1);
    p.batches[0].rows[0].assignment = other.id;
    const status = await b.start(p);
    expect(status.active?.batches[0].rows[0].assignment).toBe(b.a.id);
    expect(b.sent).toHaveLength(3);
    await expect(b.start(p)).rejects.toThrow();
    expect(await x.execute()).toMatchObject({ rows: [{ admission: 'queued' }, { admission: 'blocked' }] });
    expect(other.attempts).toHaveLength(1);
    expect(await y.execute()).toMatchObject({ rows: [{ admission: 'queued' }] });
});

test.each(['pause', 'revoke'] as const)(
    '%s blocks first send and stale retry, including after provider startup',
    async action => {
        const b = await fixture();
        await b.fail();
        const x = await b.actions();
        const { active } = await b.approve(x.token, [b.a.id]);
        await b.board({ action, task: b.task, session: active!.id });
        expect(await x.execute()).toMatchObject({ receipt: null });
        await expect(x.execute()).rejects.toThrow();
        const y = await b.actions('continue');
        const next = await b.approve(y.token, [b.a.id]);
        await expect(b.board({ action, task: b.task, session: active!.id })).rejects.toThrow();
        b.hold();
        await y.execute();
        const r = s.active.get(current(b.a)!.thread)!;
        await b.board({ action, task: b.task, session: next.active!.id });
        expect(() => r.beforePrompt!()).toThrow();
        expect(await y.execute()).toMatchObject({ replay: true });
        expect(b.sent).toHaveLength(2);
    },
);

test('one-minute deadline enforced without renderer polling or a second approval', async () => {
    const b = await fixture();
    await b.fail();
    const x = await b.actions();
    const { active } = await b.approve(x.token, [b.a.id]);
    vi.spyOn(Date, 'now').mockReturnValue(active!.expiresAt!);
    expect(await x.execute()).toMatchObject({ receipt: null });
    expect(await b.status()).toMatchObject({ decision: { state: 'expired' } });
    expect(b.a.attempts).toHaveLength(1);
});

test('stop is an interruption, not approval of the late reply, even on replay', async () => {
    const b = await fixture();
    const running = b.launch();
    const x = await b.actions('stop');
    const { active } = await b.approve(x.token, [b.a.id]);
    expect(await x.execute()).toMatchObject({ rows: [{ admission: 'stop_requested' }] });
    await b.board({ task: b.task, action: 'revoke', session: active!.id });
    finish(running);
    await flush();
    expect(current(b.a)?.status).toBe('stopped');
    expect(b.a.doneBy).toBeUndefined();
    expect(await x.execute()).toMatchObject({ replay: true });
});

test('GRANT: reviewed batch is immutable; a stale board or unconfirmed click cannot authorize it', async () => {
    const b = await fixture();
    const x = await b.round();
    const p = await b.preview(b.limits(x.token));
    await expect(
        b.board({ task: b.task, action: 'start', review: p.id, confirmed: false } as unknown as PanelCommand),
    ).rejects.toThrow();
    b.t.title = 'Changed';
    await expect(b.start(p)).rejects.toThrow();
    expect(b.t.authority).toBeUndefined();
    const review = await b.preview(b.limits(x.token));
    b.t.planRevision!++;
    await expect(b.start(review)).rejects.toThrow();
    expect(b.t.assignments).toHaveLength(1);
});

test('GRANT: one batch, one charge, revoke before final provider write and replay receipt only', async () => {
    const b = await fixture();
    const x = await b.round();
    await expect(x.execute()).rejects.toThrow('grant_required');
    const { active } = await b.approve(x.token);
    expect(b.t.assignments).toHaveLength(1);
    b.hold();
    await x.execute();
    expect(b.t.authority?.[0].receipts[0].state).toBe('consumed');
    expect(await b.status()).toMatchObject({ active: { id: active!.id }, admitted: 1 });
    const r = s.active.get(current(b.t.assignments[1])!.thread)!;
    await b.board({ task: b.task, action: 'revoke', session: active!.id });
    expect(() => r.beforePrompt!()).toThrow();
    expect(await x.execute()).toMatchObject({ replay: true });
    expect(b.t.assignments).toHaveLength(2);
    expect(b.sent).toHaveLength(2);
});

test('original coordinator turn ends: close unused authorization and do not start a new job', async () => {
    const b = await fixture();
    const x = await b.round();
    await b.approve(x.token);
    finish(b.run);
    await flush();
    expect(await b.status()).toMatchObject({ decision: { state: 'ended' } });
    expect(b.t.assignments).toHaveLength(1);
});

test('read-only council: no chat grants, no access to another island or a capped board; reload and restart are inert', async () => {
    const b = await fixture();
    expect(s.council.grants.grants).toEqual([]);
    const c = b.council;
    for (const change of [
        { islands: [uuid()] },
        { islands: [] },
        { maxRounds: 3 },
        { minutes: 61 },
        { uses: 2 },
    ]) {
        await expect(b.preview({ ...c, ...change } as PanelLimits)).rejects.toThrow();
    }
    b.t.budget = 30000;
    await expect(b.preview(c)).rejects.toThrow();
    delete b.t.budget;
    const p = await b.preview(c);
    expect(s.council.grants.grants).toEqual([]);
    const result = await b.start(p);
    expect(result.active?.limits).toEqual(c);
    expect(s.council.grants.grants[0]).toMatchObject({
        task: b.task,
        origin: b.co,
        cap: 3000,
        rounds: 2,
        uses: 1,
        islands: [b.first.id],
    });
    s.authority.resetPanel();
    expect(s.council.grants.grants[0].revokedAt).toBeDefined();
    expect((await b.status()).active).toBeUndefined();
    await b.start(await b.preview(c));
    b.reopen();
    expect((await b.status()).decision?.state).toBe('reopened');
    expect(s.council.grants.grants.every(g => g.revokedAt !== undefined)).toBe(true);
    expect(s.council.items).toEqual([]);
});

test('new process cannot use a saved task policy or an old review handle', async () => {
    const b = await fixture();
    const x = await b.round();
    const p = await b.preview(b.limits(x.token));
    await b.start(p);
    b.reopen();
    expect((await b.status()).active).toBeUndefined();
    expect(s.tasks.task(b.task).authority?.at(-1)?.closed?.reason).toBe('reopened');
    await expect(b.start(p)).rejects.toThrow();
});

test('a failed save cannot leave any approval live', async () => {
    const b = await fixture();
    await b.fail();
    const x = await b.actions();
    const p = await b.preview(b.limits(x.token, [b.a.id]));
    vi.spyOn(b.db, 'save').mockImplementationOnce(() => {
        throw Error('offline');
    });
    await expect(b.start(p)).rejects.toThrow();
    expect((await b.status()).active).toBeUndefined();
    expect(await x.execute()).toMatchObject({ receipt: null });
});

test('task edits revoke a council even without a renderer status poll', async () => {
    const b = await fixture();
    await b.start(await b.preview(b.council));
    s.tasks.command({ op: 'budget', task: b.task, cap: 30000 });
    expect(s.council.grants.grants[0].revokedAt).toBeDefined();
    s.tasks.command({ op: 'budget', task: b.task, cap: null });
    expect((await b.status()).active).toBeUndefined();
});

test('late board confirmation expires even if the upstream preview still exists', async () => {
    const b = await fixture();
    await b.fail();
    const x = await b.actions();
    const p = await b.preview({ ...b.limits(x.token, [b.a.id]), minutes: 5 });
    vi.spyOn(Date, 'now').mockReturnValue(p.reviewBy);
    await expect(b.start(p)).rejects.toThrow('stale_preview');
    expect((await b.status()).pending).toHaveLength(1);
    expect(await x.execute()).toMatchObject({ receipt: null });
});

test('the board cannot grant full access or silently include an unrestricted retry', async () => {
    const b = await fixture();
    await b.fail();
    b.a.permission = 'full';
    let x = await b.actions();
    await expect(b.approve(x.token, [b.a.id])).rejects.toThrow();
    b.a.permission = 'ask';
    b.a.writeScope = [];
    x = await b.actions();
    await expect(b.approve(x.token, [b.a.id])).rejects.toThrow();
    expect(b.a.attempts).toHaveLength(1);
});

test('preload exposes only the typed command on the main document, not the float', async () => {
    const bridge = { exposeInMainWorld: vi.fn(), on: vi.fn(), invoke: vi.fn() };
    vi.doMock('electron', () => ({ contextBridge: bridge, ipcRenderer: bridge }));
    vi.stubGlobal('document', { addEventListener: vi.fn() });
    const argv: string[] = [];
    vi.stubGlobal('process', Object.assign(Object.create(process), { argv }));
    try {
        const request = { action: 'status' as const, task: uuid() };
        for (const main of [false, true]) {
            if (main) argv.push('--coopland-ui=en:light');
            vi.resetModules();
            await import('../../src/preload/index');
            const api = bridge.exposeInMainWorld.mock.calls.at(
                -1,
            )![1] as import('../../src/shared/types').Api;
            expect(!!api.taskAuthority).toBe(main);
            await api.taskAuthority?.(request);
        }
        expect(bridge.invoke.mock.calls).toEqual([['coop:taskAuthority', request]]);
    } finally {
        vi.unstubAllGlobals();
        vi.doUnmock('electron');
    }
});
