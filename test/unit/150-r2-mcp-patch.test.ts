import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Endpoint, taskPermission, validate } from '../../src/main/collab-mcp';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { scopeRevision } from '../../src/main/task-scope';
import type { PatchTask } from '../../src/main/task-changes';
import { fresh, type Input } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';
import { languages, t as translate } from '../../src/shared/i18n';
import { LanguageContext } from '../../src/renderer/language';
import { TaskPage } from '../../src/renderer/task-page';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const patch = 'patch_task_round',
    append = 'append_task_round';
const frame = {};
let s: Service, t: PatchTask, owner: Thread, ep: Endpoint, island: string, other: string;
let sends = 0;
function connect(db: Store) {
    s = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    [island, other] = db.settings.islands.map(i => i.id);
    s.models[island] = [
        { model: 'alpha', default: true, efforts: ['low', 'high'], fastTier: 'priority' },
        { model: 'beta', default: false, efforts: ['low', 'high'] },
    ];
    s.models[other] = [{ model: 'gamma', default: true, efforts: ['high'] }];
}
beforeEach(() => {
    const root = tempDir(path.resolve('.cache/test/150-r2-mcp-patch-'));
    vi.stubEnv('COOPLAND_DATA', root);
    expect(process.env.COOPLAND_FAKE).toBe('1');
    sends = 0;
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        r.beforePrompt!();
        r.thread.remote ??= uuid();
        sends++;
    });
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    connect(db);
    owner = s.thread(
        s.create(s.project(root), island, { model: 'alpha', effort: 'high', permission: 'ask' }),
    );
});
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const row = (key: string, fields: Partial<Input> = {}): Input => ({
    ...fresh(island, key),
    title: 'Check ' + key,
    brief: 'Synthetic brief',
    model: 'alpha',
    budget: 3000,
    gate: 'review',
    writeScope: ['src/' + key + '.ts'],
    ...fields,
});
async function start(th = owner) {
    await s.interactive(th.id, 'Coordinate', th.options);
    return (await s.collab.endpoint(th.id))!;
}
async function rpc(e: Endpoint, method: string, params = {}) {
    const res = await fetch(e.url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + e.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const { result } = await res.json();
    if (result.isError) throw Error(result.content[0].text);
    return result;
}
async function call(name: string, args: object, e = ep) {
    const res = await rpc(e, 'tools/call', { name: 'coopland_' + name, arguments: args });
    return JSON.parse(res.content[0].text);
}
const list = async (e: Endpoint) => (await rpc(e, 'tools/list')).tools.map((x: { name: string }) => x.name);
const status = async (keys?: string[]) =>
    (await call('task_status', { task: t.id, pending: true, summary: true, keys })).pendingChange;
const req = () => ({ task: t.id, revision: t.planRevision!, requestId: uuid() });
const request = (ops: object[]) => ({ ...req(), proposal, ops });
const save = (assignments: Input[]) =>
    s.tasks.command({
        op: 'autosave',
        phase: 'active',
        task: t.id,
        revision: t.planRevision!,
        excluded: [],
        assignments,
    });
const cancel = () => s.tasks.command({ op: 'cancelRound', task: t.id, revision: t.planRevision! });
const finish = () => s.active.get(owner.id)!.n.end('completed');
const confirm = (revision = t.planRevision!, full: string[] = []) =>
    s.tasks.command({ op: 'confirmPlan', task: t.id, phase: 'active', revision, full });
const disk = () => fs.readFileSync(path.join(s.db.root, 'state.json'), 'utf8');
let proposal: string, ids: Record<string, string>;
async function board(count = 1, done = false) {
    const task = s.tasks.command({
        op: 'fromThread',
        thread: owner.id,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.codexFast = true;
    t.draft = {
        assignments: Array.from({ length: count }, (_, i) => row('F' + String(i + 1).padStart(3, '0'))),
    };
    s.tasks.command({ op: 'approve', task });
    if (done) {
        for (const a of t.assignments) {
            a.attempts.push({
                id: uuid(),
                n: 1,
                thread: '',
                kind: 'dispatch',
                status: 'completed',
                startedAt: 1,
                endedAt: 2,
                turns: [],
            });
            a.doneBy = 'auto';
        }
        t.autoDispatch = true;
    }
    ep = await start();
}
async function stage(assignments = [row('A'), row('B', { dependsOn: ['A'] })]) {
    await call(append, { ...req(), assignments });
    const p = await status();
    expect(p.patchable).toBe(true);
    proposal = p.proposal;
    ids = Object.fromEntries(p.rows.map((r: { key: string; row: string }) => [r.key, r.row]));
}
const set = (key: string, fields: object) => ({ op: 'set', row: ids[key], fields });
const remove = (key: string) => ({ op: 'remove', row: ids[key] });
const dependency = (target: string, key: string, add = true) => ({
    op: add ? 'addDependency' : 'removeDependency',
    row: ids[target],
    key,
});

test('TABLE-01 / REC: 97 finished + 26 pending, insert SUM and change only QA; preview, concurrent retry, restart, cancel', async () => {
    await board(97, true);
    const fixture = JSON.parse(fs.readFileSync('test/fixtures/night150.json', 'utf8')).fixtures.board97x26;
    t.planRevision = 39;
    await stage(
        fixture.pendingRows.map((a: { key: string; dependsOn: string[]; baselineDependsOn?: string[] }) =>
            row(a.key, { dependsOn: a.baselineDependsOn ?? a.dependsOn }),
        ),
    );
    save(
        t.roundDraft!.map(a => {
            if (a.key === 'P03') return { ...a, title: 'Retain title' };
            if (a.key === 'P07') return { ...a, brief: 'Board edit' };
            if (a.key === '151-QA')
                return { ...a, permission: 'read', effort: 'low', dependsOn: [...a.dependsOn, 'P23'] };
            return a;
        }),
    );
    expect(t.planRevision).toBe(41);
    const previous = disk(),
        original = JSON.stringify(t.assignments),
        current = structuredClone(t.roundDraft!);
    const saves = vi.spyOn(s.db, 'save');
    const pending = await status();
    expect(pending).toMatchObject({ proposal, formalCount: 97, rowCount: 26, revision: 41 });
    expect(proposal).toMatch(/^pp_[0-9a-f]{24}$/);
    expect(pending.rows.at(-1)).toMatchObject({
        row: ids['151-QA'],
        brief: { length: 15 },
        userEdited: ['permission', 'dependsOn', 'effort'],
    });
    expect((await status(['P07'])).rows[0].brief).toBe('Board edit');
    const sum = row('151-SUM', { dependsOn: ['151-RESULT'] });
    const x = request([{ op: 'add', after: ids['151-RESULT'], row: sum }, dependency('151-QA', '151-SUM')]);
    const preview = await call(patch, { ...x, preview: true });
    expect(preview).toMatchObject({
        state: 'proposed',
        pendingConfirmation: false,
        applied: false,
        dispatched: false,
        diff: {
            unchanged: 25,
            removed: [],
            added: [{ key: '151-SUM' }],
            changed: [
                { key: '151-QA', fields: ['dependsOn'], dependsOn: { added: ['151-SUM'], removed: [] } },
            ],
        },
    });
    expect(saves).not.toHaveBeenCalled();
    expect(t.roundDraft).toEqual(current);
    expect(disk()).toBe(previous);
    const [one, two] = await Promise.all([call(patch, x), call(patch, x)]);
    expect(two).toEqual(one);
    expect(one.diff).toEqual(preview.diff);
    expect(one).toMatchObject({
        operation: patch,
        state: 'pending_confirmation',
        revision: 42,
        proposal,
        rows: preview.rows,
        pendingConfirmation: true,
        applied: false,
        dispatched: false,
    });
    expect(one.rows[0]).toMatch(/^dr_[0-9a-f]{24}$/);
    expect(saves).toHaveBeenCalledTimes(1);
    expect(owner.taskRequests).toHaveLength(2);
    expect(scopeRevision(t)).toBe(39);
    expect(JSON.stringify(t.assignments)).toBe(original);
    expect(t.roundDraft).toHaveLength(124);
    expect(t.roundDraft!.slice(-3).map(a => a.key)).toEqual(['151-RESULT', '151-SUM', '151-QA']);
    expect(JSON.stringify(t.roundDraft!.slice(97, -2))).toBe(JSON.stringify(current.slice(97, -1)));
    expect(t.roundDraft!.at(-1)).toEqual({ ...current.at(-1), dependsOn: ['151-RESULT', 'P23', '151-SUM'] });
    expect(sends).toBe(1);
    expect(s.db.state.threads).toHaveLength(1);
    expect((await call('task_status', { task: t.id, summary: true })).lastChange).toMatchObject({
        operation: patch,
        revision: 42,
    });
    await expect(call(patch, { ...x, ops: [remove('P01')] })).rejects.toThrow('Request ID already used');
    finish();
    const root = s.db.root;
    s.close();
    connect(new Store(root));
    owner = s.thread(owner.id);
    t = s.tasks.task(t.id);
    expect(sends).toBe(1);
    ep = await start();
    expect(await call(patch, x)).toEqual(one);
    expect(await call('task_receipt', { task: t.id, requestId: x.requestId })).toMatchObject({
        operation: patch,
        rows: one.rows,
    });
    expect(t.roundDraftIds).toHaveLength(124);
    expect(t.assignments.flatMap(a => a.attempts)).toHaveLength(97);
    cancel();
    expect(scopeRevision(t)).toBe(39);
    expect(owner.taskRequests!.map(r => r.state)).toEqual(['cancelled', 'cancelled']);
    expect(await call(patch, x)).toMatchObject({ state: 'cancelled', revision: 42, currentRevision: 43 });
    await expect(call(patch, { ...x, requestId: uuid() })).rejects.toThrow('plan_decided');
    expect(t.roundDraft).toBeUndefined();
    expect(t.roundDraftIds).toBeUndefined();
    expect(sends).toBe(2);
});

test('Manual fields, manual dependencies and stale board versions cannot be overwritten, even after another patch', async () => {
    await board();
    await stage();
    const stale = request([set('A', { title: 'New' })]);
    save(
        t.roundDraft!.map(a =>
            a.key === 'A' ? { ...a, permission: 'read', title: 'Manual', dependsOn: ['F001'] } : a,
        ),
    );
    await expect(call(patch, stale)).rejects.toThrow('stale_revision');
    const x = request([set('A', { brief: 'Specific' })]);
    await call(patch, x);
    for (const op of [remove('A'), set('A', { title: 'Overwrite' }), dependency('A', 'F001', false)]) {
        await expect(call(patch, request([op]))).rejects.toThrow('user_edit_protected');
    }
    const next = request([remove('B')]);
    await expect(call(patch, { ...next, proposal: 'other' })).rejects.toThrow('proposal_mismatch');
    t.codexFast = false;
    await expect(call(patch, next)).rejects.toThrow('stale_board');
    t.codexFast = true;
    finish();
    expect(() => confirm(x.revision)).toThrow();
    confirm();
    expect(owner.taskRequests!.map(r => r.state)).toEqual(['modified', 'modified']);
    expect(t.assignments[1]).toMatchObject({
        permission: 'read',
        title: 'Manual',
        brief: 'Specific',
        dependsOn: ['F001'],
    });
    expect(t.scopeDraft).toBeUndefined();
    ep = await start();
    await expect(call(patch, next)).rejects.toThrow('plan_decided');
});

test('Atomic graph edits, closed fields, route, permission, budget and path validation', async () => {
    await board();
    await stage();
    const before = disk();
    const invalid: [object[], string][] = [
        [[remove('A')], 'dependency_orphan'],
        [[remove('B'), remove('B')], 'row_not_found'],
        [[dependency('A', 'B')], 'dependency_cycle'],
        [[dependency('A', 'missing')], 'dependency_missing'],
        [[dependency('B', 'A')], 'dependency_exists'],
        [[{ op: 'add', row: row('F001') }], 'duplicate_key'],
        [[{ op: 'remove', row: t.assignments[0].id }], 'formal_row_immutable'],
        [[{ op: 'remove', row: 'A' }], 'row_not_found'],
        [[set('B', { permission: 'full' })], 'raise_requires_board'],
        [[set('B', { budget: 4000 })], 'raise_requires_board'],
        [[set('B', { budget: null })], 'raise_requires_board'],
        [[set('A', { model: 'unknown' })], 'roundTool.catalog'],
        [[set('A', { writeScope: ['../outside'] })], 'plan.pathCannotEscapeTheProject'],
        [[set('A', { dependsOn: [] })], 'Invalid tool argument'],
        [[set('A', { key: 'renamed' })], 'Invalid tool argument'],
        [[set('A', { fast: 'false' })], 'Invalid tool argument'],
        [[set('A', { fast: true })], 'raise_requires_board'],
        [[set('A', { approved: true })], 'Invalid tool argument'],
        [[set('A', {})], 'empty_patch'],
    ];
    for (const [ops, error] of invalid) await expect(call(patch, request(ops))).rejects.toThrow(error);
    expect(disk()).toBe(before);
    expect(owner.taskRequests).toHaveLength(1);
    expect(
        (await call(patch, request([dependency('B', 'A', false), dependency('B', 'A')]))).diff.unchanged,
    ).toBe(2);
    const result = await call(patch, request([remove('A'), dependency('B', 'A', false)]));
    expect(result.diff).toMatchObject({
        removed: [{ key: 'A' }],
        changed: [{ key: 'B', dependsOn: { removed: ['A'] } }],
    });
    expect(t.roundDraft!.map(a => a.key)).toEqual(['F001', 'B']);
    finish();
    confirm();
    expect(owner.taskRequests!.map(r => r.state)).toEqual(['applied', 'applied', 'applied']);
});

test('Fast, model, permission, gate and downstream changes survive as localized review deltas without granting access', async () => {
    await board();
    await stage([
        row('A', { permission: 'full' }),
        row('B', { dependsOn: ['A'] }),
        row('C', { dependsOn: ['B'] }),
    ]);
    const x = request([
        set('A', { island: other, budget: 2000, gate: 'auto' }),
        set('B', { model: 'beta', brief: 'New brief' }),
    ]);
    const result = await call(patch, x);
    expect(result.diff.changed[0]).toMatchObject({
        before: { model: 'alpha', fast: true, permission: 'full', effort: 'high', gate: 'review' },
        after: {
            model: '',
            effectiveModel: 'gamma',
            fast: false,
            permission: 'ask',
            effort: '',
            budget: 2000,
            gate: 'auto',
        },
    });
    expect(result.diff.downstream.map((a: { key: string }) => a.key)).toContain('C');
    expect(t.authority).toBeUndefined();
    expect(t.assignments).toHaveLength(1);
    expect(sends).toBe(1);
    const snapshot = s.snapshot();
    expect(JSON.stringify(result.diff)).not.toContain('New brief');
    for (const lang of languages) {
        snapshot.settings.language = lang;
        const html = renderToStaticMarkup(
            createElement(
                LanguageContext.Provider,
                { value: lang },
                createElement(TaskPage, {
                    t,
                    s: snapshot,
                    now: Date.now(),
                    act: async () => {},
                    open: () => {},
                    leave: () => {},
                    answer: () => {},
                }),
            ),
        );
        expect(html).toContain('data-testid="patch-review"');
        expect(html).toContain('class="brief-changes"');
        expect(html).toContain(translate(lang, 'task.pendingPlan'));
        for (const key of [
            'chat.permissions',
            'task.reviewMethod',
            'roundTool.on',
            'roundTool.off',
            'chat.model',
        ])
            expect(html).toContain(translate(lang, key));
        expect(html).not.toContain(x.requestId);
    }
    expect(() => confirm()).toThrow();
    finish();
    confirm();
    expect(t.assignments[1].permission).toBe('ask');
});

test('save_failed restores state, receipt and ID alignment; legacy reads never persist IDs', async () => {
    await board();
    await stage();
    delete t.roundDraftIds;
    delete t.toolPlan!.baseline!.patch;
    const saves = vi.spyOn(s.db, 'save');
    const p = await status();
    expect(await status()).toEqual(p);
    expect(saves).not.toHaveBeenCalled();
    expect(t.roundDraftIds).toBeUndefined();
    const x = request([{ op: 'add', row: row('C'), after: t.assignments[0].id }]);
    const before = JSON.stringify([t, owner.taskRequests]),
        stored = disk();
    saves.mockImplementationOnce(() => {
        throw Error('private storage detail');
    });
    await expect(call(patch, x)).rejects.toThrow('save_failed');
    expect(JSON.stringify([t, owner.taskRequests])).toBe(before);
    expect(disk()).toBe(stored);
    const result = await call(patch, x);
    expect(t.roundDraftIds).toEqual([t.assignments[0].id, result.rows[0], ids.A, ids.B]);
    save([t.roundDraft![0], t.roundDraft![3], t.roundDraft![2], t.roundDraft![1]]);
    expect(t.roundDraftIds).toEqual([t.assignments[0].id, ids.B, ids.A, result.rows[0]]);
    expect(await call(patch, x)).toMatchObject({
        revision: result.revision,
        currentRevision: result.revision + 1,
    });
});

test('128 fits; row 129 rejects the entire patch, legacy append stays blocked', async () => {
    await board(97, true);
    await stage(Array.from({ length: 26 }, (_, i) => row('P' + i)));
    const ops = Array.from({ length: 6 }, (_, i) => ({ op: 'add', row: row('N' + i) }));
    const stored = disk();
    await expect(call(patch, request(ops))).rejects.toThrow('row_limit');
    await expect(call(append, { ...req(), assignments: [row('Z')] })).rejects.toThrow(
        'A board plan is already pending',
    );
    expect(disk()).toBe(stored);
    await call(patch, request(ops.slice(0, 5)));
    expect(t.roundDraft).toHaveLength(128);
    expect(sends).toBe(1);
});

test('WIRE-03/04/05/06: cached calls check live identity, read-only, catch-up and worker boundaries', async () => {
    await board();
    await stage();
    const name = 'coopland_' + patch,
        x = request([remove('B')]);
    expect(taskPermission(name)).toBe('write');
    expect(await list(ep)).toContain(name);
    const alt = await start(s.thread(s.create(t.project, island, owner.options)));
    await expect(call(patch, x, alt)).rejects.toThrow('Task not found for this coordinator');
    await expect(call('task_status', { task: t.id, pending: true }, alt)).rejects.toThrow('Task not found');
    const worker = s.active.get(s.tasks.launch(t, t.assignments[0], 'dispatch'))!;
    const workerEp = (await worker.getMcp!())!;
    expect((await list(workerEp)).filter((n: string) => taskPermission(n))).toEqual([
        'coopland_request_scope',
    ]);
    await expect(call(patch, x, workerEp)).rejects.toThrow(
        'Task tools require an original project conversation',
    );
    const run = s.active.get(owner.id)!;
    s.collab.coordinationTurns.add(run);
    await expect(call(patch, x)).rejects.toThrow('Status only');
    s.collab.coordinationTurns.delete(run);
    run.options = { ...run.options, permission: 'read' };
    expect(await list(ep)).not.toContain(name);
    await expect(call(patch, x)).rejects.toThrow('Read-only turn');
    expect(owner.taskRequests).toHaveLength(1);
});

test.each(['active', 'revoked', 'expired'])(
    'A patch neither consumes nor revives a worker scope policy: %s',
    async state => {
        await board();
        const a = t.assignments[0];
        const run = s.active.get(s.tasks.launch(t, a, 'dispatch'))!;
        const identity = s.tasks.scope.caller(run.thread)!;
        const paths = ['shared/item.ts'];
        await s.taskCommand({
            op: 'scope',
            ...identity,
            action: 'preauthorize',
            paths,
            turn: run.localTurn!,
        });
        const grant = t.scopeRequests![0];
        if (state === 'revoked')
            await s.taskCommand({
                op: 'scope',
                task: t.id,
                assignment: a.id,
                revision: t.planRevision!,
                action: 'revoke',
                request: grant.id,
            });
        if (state === 'expired') {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(grant.expiresAt + 1);
            s.tasks.scope.refresh(t);
            clock.mockRestore();
        }
        const prior = structuredClone(t.scopeRequests);
        await stage();
        await call(patch, request([set('A', { permission: 'read' })]));
        cancel();
        expect(t.scopeRequests).toEqual(prior);
        expect(s.tasks.scope.caller(run.thread)).toEqual(identity);
        expect(
            s.tasks.scope.request(run.thread, {
                ...identity,
                paths,
                requestId: uuid(),
                reason: 'Shared item',
                minutes: 1,
            }).state,
        ).toBe(state === 'active' ? 'approved' : 'pending');
        expect(sends).toBe(2);
    },
);

test('A new full row is only a proposal and needs a fresh explicit board decision', async () => {
    await board();
    await stage();
    const x = request([{ op: 'add', row: row('C', { permission: 'full' }) }]);
    expect(await call(patch, x)).toMatchObject({
        pendingConfirmation: true,
        applied: false,
        dispatched: false,
    });
    finish();
    expect(() => confirm()).toThrow();
    expect(() => confirm(x.revision, ['C'])).toThrow();
    expect(t.assignments).toHaveLength(1);
    confirm(t.planRevision!, ['C']);
    expect(t.assignments.at(-1)).toMatchObject({ key: 'C', permission: 'full', attempts: [] });
    expect(sends).toBe(1);
});

test('Only original append proposals are patchable; registration cannot enable a new grant', async () => {
    await board();
    const x = { ...req(), proposal: 'unknown', ops: [{ op: 'add', row: row('A') }] };
    for (const extra of [
        { grant: 'x' },
        { approved: true },
        { preauthorized: true },
        { ops: Array(33).fill(x.ops[0]) },
    ])
        expect(() => validate('coopland_' + patch, { ...x, ...extra })).toThrow('Invalid tool argument');
    expect(() =>
        s.authority.command(frame, {
            action: 'grant',
            task: t.id,
            project: t.project,
            coordinator: owner.id,
            confirmed: true,
            revision: t.planRevision!,
            previous: null,
            policy: {
                tools: ['patch_task_round'],
                routes: [{ island, model: 'alpha' }],
                writeScope: ['src/A.ts'],
                maxParallel: 2,
                maxRounds: 1,
                maxTokens: 3000,
                expiresAt: Date.now() + 60000,
            },
        }),
    ).toThrow('grant_kind_unavailable');
    await call('update_assignment', { ...req(), assignment: t.assignments[0].id, effort: 'low' });
    expect(await status()).toMatchObject({ patchable: false, reason: 'not_appendable' });
    await expect(call(patch, x)).rejects.toThrow('not_appendable');
    cancel();
    save([...t.assignments, row('A')]);
    await expect(call(patch, x)).rejects.toThrow('legacy_owner');
    expect(t.authority).toBeUndefined();
});
