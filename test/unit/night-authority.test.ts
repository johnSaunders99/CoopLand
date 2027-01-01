import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { validate } from '../../src/main/collab-mcp';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { TaskAuthority } from '../../src/main/task-authority';
import type { AuthorityProposal } from '../../src/main/task-changes';
import { callTaskTool } from '../../src/main/task-tools';
import { scopeRevision } from '../../src/main/task-scope';
import {
    covers,
    PLAN_AUTO_APPLY,
    scopeGrant,
    type AuthorityCommand,
    type AuthorityPolicy,
} from '../../src/shared/task-authority';
import { fresh, type Input, type ScopeRequest, type Task } from '../../src/shared/tasks';
import { zero, type Thread } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

describe('night150/1 §4.3: already inspected exact scope requests', () => {
    const q: ScopeRequest = {
        id: 'G',
        assignment: 'A',
        attempt: 'attempt',
        thread: 'W',
        turn: 'turn',
        revision: 12,
        binding: 'bound',
        paths: ['docs/b.md', 'docs/c.md'],
        reason: '',
        createdAt: 1,
        expiresAt: 100,
        state: 'preauthorized',
        conflicts: [],
        owners: [],
    };
    const g = scopeGrant('T', q)!;
    const req = {
        kind: 'scope',
        assignment: 'A',
        attempt: 'attempt',
        revision: 12,
        paths: ['docs/c.md'],
        conflicts: [] as string[],
        expiresAt: 100,
    };
    test('GRANT-01/02/03: no policy, one exact subset, no upgrade of a worker receipt', () => {
        expect(covers(undefined, req, 50)).toEqual({ ok: false, miss: 'none' });
        expect(covers(g, req, 50)).toEqual({ ok: true });
        expect(g.paths).not.toBe(q.paths);
        expect(scopeGrant('T', { ...q, state: 'approved', automatic: true })).toBeUndefined();
        expect(scopeGrant('T', { ...q, key: 'model' })).toBeUndefined();
        expect(covers({ ...g, source: 'model' as 'board' }, req, 50)).toMatchObject({ miss: 'identity' });
    });
    test('GRANT-04/05/06/07: no expiry extension, conflict, stale owner or revision', () => {
        for (const now of [0, 100, NaN, Infinity])
            expect(covers(g, req, now)).toMatchObject({ miss: 'expired' });
        expect(covers(g, { ...req, expiresAt: 101 }, 50)).toMatchObject({ miss: 'expired' });
        expect(covers(g, { ...req, expiresAt: 50 }, 50)).toMatchObject({ miss: 'expired' });
        expect(covers(g, { ...req, conflicts: ['busy'] }, 50)).toMatchObject({ miss: 'conflict' });
        expect(covers(g, { ...req, revision: 13 }, 50)).toMatchObject({ miss: 'revision' });
        for (const k of ['task', 'assignment', 'attempt', 'thread', 'turn', 'binding'])
            expect(covers(g, { ...req, [k]: 'other' }, 50)).toMatchObject({ miss: 'identity' });
    });
    test('GRANT-08/09/10/11: never a plan grant, never a wildcard, never resurrect a used or revoked row', () => {
        expect(PLAN_AUTO_APPLY).toBe(false);
        for (const kind of ['revise', 'reverify', 'continue', 'approve', 'apply', 'task_action'])
            expect(covers(g, { ...req, kind }, 50)).toEqual({ ok: false, miss: 'kind' });
        for (const state of ['expired', 'invalid', 'used', 'revoked'] as const)
            expect(covers({ ...g, state }, { ...req, expiresAt: 51 }, 50).ok).toBe(false);
        for (const paths of [
            [],
            ['docs/'],
            ['docs/*.md'],
            ['../bad'],
            ['docs/b.md', 'other'],
            ['.cache'],
            ['.cache/job'],
        ])
            expect(covers(g, { ...req, paths }, 50)).toMatchObject({ miss: 'paths' });
        for (const file of ['D:/extra/f.md', '/extra/f.md'])
            expect(covers({ ...g, paths: [file] }, { ...req, paths: [file] }, 50)).toEqual({ ok: true });
    });
});

describe('task policy: coordinator proposals, not dispatch', () => {
    let s: Service, th: Thread, t: Task, turn: string, island: string, root: string;
    let now: number, tick: number, authority: TaskAuthority;
    const frame = {};
    const create = () => new TaskAuthority(s, () => frame, { now: () => now, tick: () => tick });
    const row = (key = 'B', patch: Partial<Input> = {}): Input => ({
        ...fresh(island, key),
        title: 'Check',
        brief: 'Synthetic work',
        writeScope: ['src/file.ts'],
        model: 'alpha',
        gate: 'review',
        budget: 1000,
        ...patch,
    });
    const proposal = (
        requestId = 'opaque-id',
        change: Partial<AuthorityProposal> = {},
    ): AuthorityProposal => ({
        tool: 'append_task_round',
        task: t.id,
        revision: t.planRevision!,
        requestId,
        rows: [row()],
        ...change,
    });
    const policy = (): AuthorityPolicy => ({
        tools: ['append_task_round', 'update_assignment'],
        routes: [{ island, model: 'alpha' }],
        writeScope: ['src/file.ts'],
        maxParallel: 2,
        maxRounds: 3,
        maxTokens: 3000,
        expiresAt: now + 60_000,
    });
    const command = (
        patch: Partial<AuthorityPolicy> = {},
    ): Extract<AuthorityCommand, { action: 'grant' }> => ({
        action: 'grant',
        task: t.id,
        project: t.project,
        coordinator: th.id,
        confirmed: true,
        revision: t.planRevision!,
        previous: t.authority?.at(-1)?.id ?? null,
        policy: { ...policy(), ...patch },
    });
    const issue = (patch?: Partial<AuthorityPolicy>) => authority.command(frame, command(patch))!;
    const revoke = (grant: string) => authority.command(frame, { action: 'revoke', task: t.id, grant });
    const reserve = (p = proposal()) => authority.reserve(th, turn, p);
    const hold = (p = proposal()) => {
        const ticket = reserve(p);
        if (ticket.state !== 'reserved') throw Error('not a fresh ticket');
        return ticket;
    };
    const stored = (): Task => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).tasks[0];
    const current = () => authority.snapshot(t)!;
    const diskFailure = () =>
        vi.spyOn(s.db, 'save').mockImplementationOnce(() => {
            throw Error('disk');
        });
    beforeEach(async () => {
        now = 1_700_000_000_000;
        tick = 10;
        root = tempDir(path.resolve('.cache/test/night-authority-'));
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_FAKE', '1');
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        db.configure(db.settings);
        s = new Service(db, () => {});
        island = db.settings.islands[0].id;
        s.models[island] = [
            { model: 'alpha', default: true, efforts: ['low', 'high'] },
            { model: 'beta', default: false, efforts: ['low', 'high'] },
        ];
        th = s.thread(
            s.create(s.project(root), island, { model: 'alpha', effort: 'high', permission: 'ask' }),
        );
        const task = s.tasks.command({
            op: 'fromThread',
            thread: th.id,
            through: 0,
            title: 'Board',
            goal: 'Checks',
        }) as string;
        t = s.tasks.task(task);
        t.autoDispatch = t.reportToCoordinator = false;
        t.draft = { assignments: [row('A')] };
        s.tasks.command({ op: 'approve', task });
        s.pool.set(s.key(th), { async send() {}, async stop() {}, close() {} });
        await s.interactive(th.id, 'Coordinate', th.options);
        const run = s.active.get(th.id)!;
        turn = run.localTurn!;
        run.n.known.add('input');
        run.n.set({ ...zero(), input: 100 });
        s.limits.values[island] = {
            island,
            provider: 'codex',
            allowed: true,
            windows: [],
            source: 'codex-read',
            observedAt: now,
        };
        authority = create();
    });
    afterEach(() => {
        vi.restoreAllMocks();
        s?.close();
        vi.unstubAllEnvs();
    });

    test('old task remains byte-for-byte unextended on read; legacy preview, submission and cancellation still work', () => {
        const old = stored();
        expect(old).not.toHaveProperty('authority');
        expect(authority.snapshot(t)).toBeUndefined();
        expect(authority.recover(t)).toBe(false);
        expect(() => reserve()).toThrow('authority_off');
        const args = { requestId: 'old', task: t.id, revision: t.planRevision!, assignments: [row()] };
        expect(callTaskTool(s, th, turn, 'append_task_round', { ...args, preview: true })).toMatchObject({
            state: 'proposed',
            applied: false,
            dispatched: false,
        });
        expect(stored()).toEqual(old);
        expect(callTaskTool(s, th, turn, 'append_task_round', args)).toMatchObject({
            state: 'pending_confirmation',
            applied: false,
            dispatched: false,
        });
        s.tasks.command({ op: 'cancelRound', task: t.id, revision: t.planRevision! });
        expect(stored()).not.toHaveProperty('authority');
        expect(t.assignments).toHaveLength(1);
    });

    test('only a confirmed command from the actual main frame; no IPC flags, MCP grant or replacement', () => {
        const c = command();
        expect(() => authority.command({}, c)).toThrow('board_only');
        expect(() => authority.command({ source: 'board' }, c)).toThrow('board_only');
        for (const delta of [
            { confirmed: false },
            { revision: 0 },
            { project: uuid() },
            { coordinator: uuid() },
            { approved: true },
        ])
            expect(() => authority.command(frame, { ...c, ...delta } as AuthorityCommand)).toThrow();
        for (const field of ['approved', 'grant', 'preauthorized', 'authority'])
            expect(() =>
                validate('coopland_append_task_round', {
                    requestId: 'a',
                    task: t.id,
                    revision: t.planRevision,
                    assignments: [row()],
                    [field]: true,
                }),
            ).toThrow('Invalid tool argument');
        expect(() => validate('coopland_grant', c)).toThrow();
        expect(t.authority).toBeUndefined();
        const grant = authority.command(frame, c)!;
        c.policy.maxTokens = 999999;
        current().policy.routes.length = 0;
        expect(current().policy).toEqual(policy());
        expect(() => authority.command(frame, c)).toThrow('stale_grant');
        expect(() => revoke(uuid())).toThrow('stale_grant');
        revoke(grant);
        expect(() => authority.command(frame, c)).toThrow('stale_grant');
        expect(current().closed?.reason).toBe('revoked');
    });

    test('closed list of tools, paired routes, exact files and finite policy caps', () => {
        for (const tools of [
            'approve',
            'confirmPlan',
            'pass',
            'full',
            'turbo',
            'settings',
            'release',
            'delete',
            'revise',
            'continue',
            'request_scope',
            'reverify',
            'grant',
            'start_worker',
        ])
            expect(() => issue({ tools: [tools as never] })).toThrow('grant_kind_unavailable');
        for (const p of [
            { routes: [] },
            { routes: [{ island, model: '' }] },
            { routes: [{ island, model: 'missing' }] },
            { tools: [] },
            { maxRounds: 0 },
            { maxParallel: 4 },
            { maxTokens: NaN },
            { maxTokens: null },
            { maxTokens: 0 },
            { expiresAt: now },
            { expiresAt: now + 3_600_001 },
            { maxRounds: 1.1 },
            { full: true },
        ])
            expect(() => issue(p as Partial<AuthorityPolicy>)).toThrow();
        fs.mkdirSync(path.join(root, 'folder'));
        for (const name of [
            'folder',
            'docs/',
            '../outside',
            'dir/../f',
            'f*',
            '.cache/t/f',
            '.git/config',
            'src/file.ts:stream',
            '/x/f',
        ])
            expect(() => issue({ writeScope: [name] })).toThrow();
        expect(stored()).not.toHaveProperty('authority');
    });

    test('the whole request must be covered; no sideband permissions or forged assignment history', () => {
        issue({ tools: ['append_task_round'] });
        for (const patch of [
            { model: 'beta' },
            { model: '' },
            { isolate: true },
            { permission: 'full' },
            { gate: 'auto' },
            { budget: null },
            { writeScope: [] },
            { writeScope: ['src/file.ts', 'src/another.ts'] },
            { deliverables: ['other'] },
            { doneBy: 'user' },
            { grant: true },
        ] as Partial<Input>[])
            expect(() => reserve(proposal('bad', { rows: [row('B', patch)] }))).toThrow();
        expect(() => reserve({ ...proposal(), approved: true } as AuthorityProposal)).toThrow();
        expect(() => reserve(proposal('bad', { tool: 'update_assignment' }))).toThrow(
            'grant_kind_unavailable',
        );
        expect(() => reserve(proposal('bad', { revision: 0 }))).toThrow('stale_revision');
        expect(() => authority.reserve({ ...th }, turn, proposal())).toThrow('invalid_caller');
        expect(() => authority.reserve(th, uuid(), proposal())).toThrow('invalid_caller');
        expect(current().receipts).toEqual([]);
    });

    test('update fences preserve write scope, never target running work or change approval state', () => {
        const a = t.assignments[0];
        const change = (patch: Partial<Input>) =>
            proposal('edit', {
                tool: 'update_assignment',
                assignment: a.id,
                rows: [row('A', { effort: 'low', ...patch })],
            });
        issue();
        expect(() => reserve(change({ title: 'replaced' }))).toThrow('invalid_proposal');
        expect(() => reserve(change({ permission: 'full' }))).toThrow();
        const r = hold(change({}));
        r.stage(change({}));
        s.db.save();
        expect(stored().authority![0].receipts[0].state).toBe('consumed');
        expect(a.effort).toBe('high');
        expect(a.attempts).toEqual([]);
        expect(a.doneBy).toBeUndefined();
        expect(t.roundDraft).toBeUndefined();
    });

    test('concurrent retry returns no capability; consume once, no request ID or prompt retained', async () => {
        issue({ maxParallel: 1, maxRounds: 1 });
        const [a, b] = await Promise.all([0, 1].map(async () => reserve()));
        expect(b).toMatchObject({ state: 'replay', receipt: { state: 'reserved' } });
        expect(b).not.toHaveProperty('stage');
        expect(stored().authority![0].receipts).toHaveLength(1);
        expect(() => reserve(proposal('other'))).toThrow('parallel_limit');
        expect(() => reserve(proposal(undefined, { rows: [row('C')] }))).toThrow('request_reused');
        if (a.state !== 'reserved') throw Error('expected reservation');
        expect(() => a.stage(proposal('changed'))).toThrow('request_reused');
        a.stage(proposal());
        s.db.save();
        expect(() => a.stage(proposal())).toThrow('stale_reservation');
        expect(() => a.release()).toThrow('stale_reservation');
        expect(reserve()).toMatchObject({ state: 'replay', receipt: { state: 'consumed', tokens: 1000 } });
        expect(() => reserve(proposal('new'))).toThrow('round_limit');
        expect(JSON.stringify(stored().authority)).not.toMatch(/opaque-id|Synthetic work/);
        expect(t.assignments[0].attempts).toEqual([]);
        expect(th.options.permission).toBe('ask');
    });

    test('reserve worst-case tokens and rows, release only a definite pre-commit failure, never recycle a key', () => {
        issue({ maxTokens: 2000 });
        const a = hold(proposal('first', { rows: [row('B', { budget: 2000 })] }));
        expect(() => reserve(proposal('other'))).toThrow('token_limit');
        a.release();
        expect(() => a.release()).toThrow('stale_reservation');
        expect(reserve(proposal('first', { rows: [row('B', { budget: 2000 })] }))).toMatchObject({
            state: 'replay',
            receipt: { state: 'released' },
        });
        hold(proposal('second'));
        const b = hold(proposal('third'));
        expect(() => reserve(proposal('fourth'))).toThrow('parallel_limit');
        b.stage(proposal('third'));
        s.db.save();
        expect(() => reserve(proposal('fourth'))).toThrow('token_limit');
    });

    test.each(['absent', 'unknown', 'stale', 'future', 'passive', 'wrong-source', 'no-reset'])(
        'a real grant is independent of meter evidence: %s',
        mode => {
            issue();
            const q = s.limits.values[island];
            if (mode === 'absent') delete s.limits.values[island];
            if (mode === 'unknown') Object.assign(q, { allowed: null, awaitingRead: true });
            if (mode === 'stale') q.observedAt = now - 300001;
            if (mode === 'future') q.observedAt = now + 1;
            if (mode === 'passive') q.source = 'codex-updated';
            if (mode === 'wrong-source') q.source = 'claude-usage';
            if (mode === 'no-reset')
                q.windows = [{ id: 'primary', label: 'primary', usedPct: 100, resetsAt: null }];
            expect(reserve()).toMatchObject({ state: 'reserved' });
        },
    );

    test('future provider limit, authentication, reduced budget and missing ledger usage still stop dispatch', () => {
        const q = s.limits.values[island];
        t.budget = 2000;
        issue();
        for (const patch of [
            { authRequired: true },
            { windows: [{ id: 'primary', label: 'primary', usedPct: 100, resetsAt: now + 60000 }] },
        ] as Partial<typeof q>[]) {
            s.limits.values[island] = { ...q, ...patch };
            expect(() => reserve()).toThrow('quota_unconfirmed');
        }
        s.limits.values[island] = q;
        expect(() => reserve(proposal('large', { rows: [row('B', { budget: 2000 })] }))).toThrow(
            'task_budget',
        );
        const a = hold();
        const run = s.active.get(th.id)!;
        run.n.set({ ...zero(), input: 1001 });
        expect(() => a.stage(proposal())).toThrow('task_budget');
        s.db.logs[th.id] = [];
        expect(() => a.stage(proposal())).toThrow('unknown_usage');
        expect(s.limits.values[island]).toEqual(q);
        expect(current().receipts[0].state).toBe('reserved');
    });

    test('a pending reservation cannot outlive its monotonic deadline or be staged without the exact change', () => {
        issue();
        const ticket = hold();
        expect(() => ticket.stage(undefined as never)).toThrow('invalid_proposal');
        expect(() => ticket.stage(proposal(undefined, { rows: [row('B', { brief: 'different' })] }))).toThrow(
            'request_reused',
        );
        tick += 30_000;
        expect(() => ticket.stage(proposal())).toThrow('authority_timeout');
        expect(current().receipts[0].state).toBe('uncertain');
    });

    test('an on-disk file that becomes an alias loses eligibility, as does a missing usage report', () => {
        fs.mkdirSync(path.join(root, 'src'));
        const name = path.join(root, 'src', 'file.ts');
        fs.writeFileSync(name, 'synthetic');
        issue();
        const ticket = hold();
        s.active.get(th.id)!.n.emit('usage', { scope: 'final', unreported: true });
        expect(() => ticket.stage(proposal())).toThrow('unknown_usage');
        fs.linkSync(name, path.join(root, 'alias.ts'));
        expect(() => ticket.stage(proposal())).toThrow('authority_drift');
    });

    test('a previous non-policy board receipt cannot be spent again', () => {
        const p = proposal();
        callTaskTool(s, th, turn, p.tool, {
            requestId: p.requestId,
            task: p.task,
            revision: p.revision,
            assignments: p.rows,
        });
        s.tasks.command({ op: 'cancelRound', task: t.id, revision: t.planRevision! });
        issue();
        expect(() => reserve()).toThrow('request_reused');
        expect(current().receipts).toEqual([]);
    });

    test.each([
        'read',
        'full',
        'plan',
        'cancel',
        'automatic',
        'delegation',
        'disabled',
        'stopped',
        'catalog',
        'profile',
        'version',
        'attempt',
        'project',
        'coordinator',
        'model',
        'tamper',
        'route',
        'quota',
    ])('recheck %s after reservation', change => {
        issue();
        const a = hold();
        const run = s.active.get(th.id)!;
        switch (change) {
            case 'read':
                run.options.permission = 'read';
                break;
            case 'full':
                run.options.permission = 'full';
                break;
            case 'plan':
                run.options.mode = 'plan';
                break;
            case 'cancel':
                run.cancel = true;
                break;
            case 'automatic':
                s.collab.coordinationTurns.add(run);
                break;
            case 'delegation':
                vi.spyOn(s.collab.delegations, 'reservations').mockReturnValue(1);
                break;
            case 'disabled':
                s.db.settings.collab = { ...s.collab.cfg, enabled: false };
                break;
            case 'stopped':
                t.halted = { at: now, stopped: [] };
                break;
            case 'catalog':
                s.models[island] = [];
                break;
            case 'profile':
                s.island(island).home = 'different';
                break;
            case 'version':
                t.planRevision!++;
                break;
            case 'attempt':
                t.assignments[0].attempts.push({
                    id: uuid(),
                    n: 1,
                    status: 'running',
                    thread: uuid(),
                    turns: [],
                    kind: 'dispatch',
                    startedAt: now,
                });
                break;
            case 'project':
                t.project = uuid();
                break;
            case 'coordinator':
                t.coordinator!.thread = uuid();
                break;
            case 'model':
                run.options.model = 'beta';
                break;
            case 'tamper':
                t.authority![0].policy.maxTokens++;
                break;
            case 'route':
                t.assignments[0].model = 'beta';
                break;
            case 'quota':
                s.limits.values[island].rejectedReset = now + 60000;
                break;
        }
        expect(() => a.stage(proposal())).toThrow();
        expect(stored().authority![0].receipts[0].state).toBe('reserved');
    });

    test('pending MCP proposal changes the editor lock only, never applies or consumes file scope', () => {
        issue();
        const old = proposal();
        const a = hold(old);
        const args = {
            task: t.id,
            requestId: 'separate',
            revision: t.planRevision!,
            assignments: [row('C')],
        };
        const result = callTaskTool(s, th, turn, 'append_task_round', args);
        expect(result).toMatchObject({ state: 'pending_confirmation', dispatched: false });
        expect(scopeRevision(t)).toBe(old.revision);
        expect(current().closed).toBeUndefined();
        expect(() => a.stage(old)).toThrow('stale_revision');
        a.release();
        s.tasks.command({ op: 'cancelRound', task: t.id, revision: t.planRevision! });
        expect(current().closed).toBeUndefined();
        expect(t.scopeRequests).toBeUndefined();
        expect(t.assignments).toHaveLength(1);
    });

    test.each(['clock', 'expired', 'timeout', 'monotonic', 'bad clock'])(
        'closed forever on %s even if the clock later returns',
        why => {
            issue();
            const a = hold();
            now += 500;
            expect(current().closed).toBeUndefined();
            if (why === 'clock') now--;
            if (why === 'expired') now += 59500;
            if (why === 'timeout') now += 29500;
            if (why === 'monotonic') tick += 60_000;
            if (why === 'bad clock') now = NaN;
            expect(current().closed?.reason).toBe(
                why === 'monotonic' ? 'expired' : why === 'bad clock' ? 'clock' : why,
            );
            expect(stored().authority![0].closed).toBeUndefined();
            now = 1_700_000_001_000;
            expect(() => a.stage(proposal())).toThrow();
            expect(authority.recover(t)).toBe(true);
            expect(authority.recover(t)).toBe(false);
            expect(stored().authority![0].receipts[0].state).toBe('uncertain');
            expect(() => reserve()).toThrow('authority_off');
        },
    );

    test('revocation is immediate, explicit replacement cannot revive an old reservation or retry', () => {
        const id = issue();
        const a = hold();
        revoke(id);
        expect(() => a.stage(proposal())).toThrow('authority_off');
        expect(stored().authority![0]).toMatchObject({
            closed: { reason: 'revoked' },
            receipts: [{ state: 'uncertain' }],
        });
        expect(issue()).not.toBe(id);
        expect(reserve()).toMatchObject({ state: 'replay', receipt: { state: 'uncertain' } });
        expect(() => a.stage(proposal())).toThrow('stale_reservation');
        expect(current().receipts).toEqual([]);
    });

    test('real Store reopen: inert even before recovery, no replay or new attempt', () => {
        issue();
        hold();
        s.close();
        s = new Service(new Store(root), () => {});
        authority = create();
        t = s.tasks.task(t.id);
        expect(current()).toMatchObject({
            closed: { reason: 'reopened' },
            receipts: [{ state: 'uncertain' }],
        });
        expect(authority.recover(t)).toBe(true);
        expect(stored().authority![0].closed?.reason).toBe('reopened');
        expect(stored().assignments[0].attempts).toEqual([]);
    });

    test('save failures: no phantom grant or reservation; no recovery by stale state', () => {
        diskFailure();
        expect(() => issue()).toThrow('disk');
        expect(t).not.toHaveProperty('authority');
        issue();
        diskFailure();
        expect(() => reserve()).toThrow('disk');
        expect(t.authority).toEqual(stored().authority);
        expect(current().closed?.reason).toBe('save_failed');
        expect(() => reserve()).toThrow();
        authority.recover(t);
        const id = issue();
        hold();
        diskFailure();
        expect(() => revoke(id)).toThrow('disk');
        expect(current().closed?.reason).toBe('revoked');
        expect(() => reserve()).toThrow();
        authority.recover(t);
        expect(stored().authority![1].closed?.reason).toBe('revoked');
    });

    test.each([true, false])('real board commit with an injected policy stage (save failure: %s)', fail => {
        issue();
        const p = proposal(),
            a = hold(p);
        // Test-only seam for WIRE: keep the real selection, rollback and persistence.
        const plans = s.tasks['plans'];
        const commit = plans['commitSelection'].bind(plans);
        plans['commitSelection'] = (board, change, rollback) => {
            plans['commitSelection'] = commit;
            commit(
                board,
                () => {
                    a.stage(p);
                    change();
                },
                rollback,
            );
        };
        const submit = () =>
            callTaskTool(s, th, turn, p.tool, {
                task: p.task,
                revision: p.revision,
                requestId: p.requestId,
                assignments: p.rows,
            });
        if (!fail) {
            expect(submit()).toMatchObject({
                state: 'pending_confirmation',
                dispatched: false,
                applied: false,
            });
            const saved = stored();
            expect(saved.authority![0].receipts[0]).toMatchObject({
                state: 'consumed',
                key: saved.toolPlan!.key,
            });
            expect(saved.roundDraft).toHaveLength(2);
            expect(saved.assignments).toHaveLength(1);
            expect(saved.assignments[0].attempts).toEqual([]);
            expect(reserve(p)).toMatchObject({ state: 'replay', receipt: { state: 'consumed' } });
            return;
        }
        diskFailure();
        expect(submit).toThrow('disk');
        expect(t.authority).toEqual(stored().authority);
        expect(t.roundDraft).toBeUndefined();
        expect(t.toolPlan).toBeUndefined();
        expect(th.taskRequests).toBeUndefined();
        expect(current().closed?.reason).toBe('drift');
        expect(() => a.stage(proposal())).toThrow();
        expect(authority.recover(t)).toBe(true);
        expect(stored().authority![0].receipts[0].state).toBe('uncertain');
    });
});
