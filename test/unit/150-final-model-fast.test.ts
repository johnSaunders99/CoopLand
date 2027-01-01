import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import type { Endpoint } from '../../src/main/collab-mcp';
import { proposedPlan } from '../../src/shared/task-plan-diff';
import { appendBaseline } from '../../src/shared/task-plan-blocks';
import { PatchReview, PlanDiff } from '../../src/renderer/task-plan-diff';
import { tr } from '../../src/shared/i18n';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Wire } from '../../src/main/providers/wire';
import { fresh, type Input } from '../../src/shared/tasks';
import { catalogLifetime } from '../../src/shared/agents';
import { zero } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
const astra = 'gpt-6.3-astra';
const frame = {};
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

const methods = (ep: Endpoint) => {
    async function call(name: string, args: object) {
        const response = await fetch(ep.url, {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: 'Bearer ' + ep.token },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'coopland_' + name, arguments: args },
            }),
        });
        const { result } = await response.json();
        if (result.isError) throw Error(result.content[0].text);
        return JSON.parse(result.content[0].text);
    }
    return call;
};
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/mixed-fast-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    const [first, second] = db.settings.islands;
    s.models[first.id] = [
        { model: astra, default: true, efforts: ['high', 'persistent'], fastTier: 'priority' },
        { model: 'standard', default: false, efforts: ['high'] },
    ];
    s.models[second.id] = [{ model: 'opus', default: true, efforts: ['high', 'max'] }];
    for (const i of [first, second])
        s.limits.values[i.id] = {
            island: i.id,
            provider: i.provider,
            source: i === first ? 'codex-read' : 'claude-usage',
            allowed: true,
            observedAt: Date.now(),
            windows:
                i === first
                    ? []
                    : [{ id: 'five_hour', label: '5h', usedPct: 10, resetsAt: Date.now() + 3600000 }],
        };
    const opts = { model: astra, effort: 'high', permission: 'ask' as const };
    const co = s.create(s.project(root), first.id, opts);
    const row = (key: string, fields: Partial<Input> = {}): Input => ({
        ...fresh(first.id, key),
        model: astra,
        effort: 'persistent',
        title: 'Check ' + key,
        brief: 'Check [[fake:plain]]',
        writeScope: ['src/' + key + '.ts'],
        budget: 3000,
        gate: 'review',
        ...fields,
    });
    const codex = row('C'),
        claude = row('L', { island: second.id, model: 'opus', effort: 'max' });
    return { root, co, opts, row, codex, claude };
}

async function board(wire = false, queued = false) {
    const { root, co, opts, row, codex, claude } = setup();
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Board',
        goal: 'Review',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.maxParallel = 3;
    t.codexFast = true;
    t.draft = { assignments: [row('A', { effort: 'high' }), ...(queued ? [claude] : [])] };
    s.tasks.command({ op: 'approve', task });
    t.assignments[0].doneBy = 'user';
    t.autoDispatch = !queued;
    const sent: Run[] = [];
    const native = Codex.prototype.send;
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async function (this: Codex, r) {
        if (r.thread.id === co) return;
        sent.push(r);
        if (wire) return native.call(this, r);
        r.beforePrompt!();
    });
    if (!wire)
        vi.spyOn(Claude.prototype, 'send').mockImplementation(async r => {
            sent.push(r);
            r.beforePrompt!();
        });
    if (wire) {
        // Keep the real request path through both fake provider processes, with a dynamic native catalog.
        fs.writeFileSync(path.join(root, 'fixture-claude-route.jsonl'), '');
        const rpc = Wire.prototype.rpc;
        vi.spyOn(Wire.prototype, 'rpc').mockImplementation(async function (this: Wire, ...args) {
            const result = await rpc.apply(this, args);
            if (args[1] === 'model/list') {
                Object.assign(result.data[0], { model: astra, serviceTiers: [{ id: 'priority' }] });
                result.data[0].supportedReasoningEfforts.push({ reasoningEffort: 'persistent' });
            }
            if (args[1] === 'thread/start') result.model = astra;
            return result;
        });
    }
    await s.interactive(co, 'Coordinate', opts);
    const run = s.active.get(co)!;
    run.n.known.add('input');
    run.n.set({ ...zero(), input: 50 });
    const ep = (await run.getMcp!())!;
    const call = methods(ep);
    const req = () => ({ task, requestId: uuid(), revision: t.planRevision! });
    const allow = (p: { revision: number; token: string }) =>
        s.operations.command(frame, {
            action: 'allow',
            task,
            token: p.token,
            revision: p.revision,
            confirmed: true,
        });
    const confirm = () =>
        s.tasks.command({ op: 'confirmPlan', task, revision: t.planRevision!, phase: 'active', full: [] });
    const finish = () => run.n.end('completed');
    const save = (rows: Input[]) =>
        s.tasks.command({
            op: 'autosave',
            phase: 'active',
            task,
            revision: t.planRevision!,
            excluded: [],
            assignments: rows,
        });
    return { root, t, codex, claude, call, req, sent, allow, confirm, finish, save };
}

test('automatic MCP round: Fast task is not board_busy; preview and grant are not dispatch', async () => {
    const b = await board();
    const x = { ...b.req(), assignments: [b.codex, b.claude] };
    const p = await b.call('task_round_preview', x);
    expect(p.dispatched).toBe(false);
    const run = { ...x, token: p.token };
    await expect(b.call('execute_task_round', run)).rejects.toThrow('grant_required');
    b.allow(p);
    expect(b.sent).toHaveLength(0);
    expect(b.t.assignments).toHaveLength(1);
    const result = await b.call('execute_task_round', run);
    expect(result.state).toBe('applied');
    expect(b.sent).toHaveLength(2);
    expect(b.sent[0]).toMatchObject({
        preferFast: true,
        options: { model: astra, effort: 'persistent', permission: 'ask' },
    });
    expect(b.sent[1].options).toEqual({ model: 'opus', effort: 'max', permission: 'ask', budget: null });
    expect(b.sent[1].preferFast).toBe(false);
});

test('MCP append: explicit non-Codex off survives review; priority and max reach separate fake processes', async () => {
    const b = await board(true);
    const x = { ...b.req(), assignments: [b.codex, { ...b.claude, fast: false }] };
    const preview = await b.call('append_task_round', { ...x, preview: true });
    expect(preview.routes).toMatchObject([{ fast: true }, { fast: false }]);
    expect(b.t.roundDraft).toBeUndefined();
    const proposal = await b.call('append_task_round', x);
    expect(proposal).toMatchObject({ state: 'pending_confirmation', dispatched: false });
    expect(b.t.roundDraft?.at(-1)).toMatchObject({ fast: false, effort: 'max', model: 'opus' });
    expect(b.sent).toHaveLength(0);
    const read = (name: string) => {
        const f = path.join(b.root, 'fixture-' + name + '.jsonl');
        return fs.existsSync(f)
            ? fs
                  .readFileSync(f, 'utf8')
                  .trim()
                  .split('\n')
                  .filter(Boolean)
                  .map(line => JSON.parse(line))
            : [];
    };
    expect(read('codex-turns')).toEqual([]);
    expect(read('claude-route')).toEqual([]);
    b.finish();
    b.confirm();
    await vi.waitFor(
        () => {
            expect(read('codex-turns')).toMatchObject([
                {
                    model: astra,
                    effort: 'persistent',
                    serviceTierForTurn: 'priority',
                    approvalPolicy: 'untrusted',
                },
            ]);
            expect(read('claude-route')).toEqual([{ model: 'opus', effort: 'max', hasFastFlag: false }]);
        },
        { timeout: 10000 },
    );
    const a = b.t.assignments[2];
    expect(s.thread(a.attempts[0].thread).options).not.toHaveProperty('fast');
    await vi.waitFor(() => expect(s.active.size).toBe(0), { timeout: 9000 });
});

test.each(['append_task_round', 'task_round_preview'])(
    '%s: explicit Fast on unsupported row is a located rejection with no grants',
    async name => {
        const b = await board();
        await expect(
            b.call(name, { ...b.req(), assignments: [b.codex, { ...b.claude, fast: true }] }),
        ).rejects.toThrow('Board row 3: fast.unavailable');
        expect(b.t.assignments).toHaveLength(1);
        expect(b.t.toolPlan).toBeUndefined();
        expect(s.operations.pending(b.t.id)).toHaveLength(0);
        expect(b.sent).toHaveLength(0);
    },
);

test('ordinary append with only task preference already projects per-provider tiers', async () => {
    const b = await board();
    expect(
        await b.call('append_task_round', { ...b.req(), assignments: [b.codex, b.claude], preview: true }),
    ).toMatchObject({
        routes: [
            { fast: true, fastSupported: true },
            { fast: false, fastSupported: false },
        ],
        dispatched: false,
    });
    expect(b.sent).toHaveLength(0);
});

test('explicit Codex off and inherited preference have different grant bindings and do not leak across rows', async () => {
    const b = await board();
    const rows = [{ ...b.codex, fast: false }, b.claude];
    const x = { ...b.req(), assignments: rows };
    const p = await b.call('task_round_preview', x);
    expect(p.routes).toMatchObject([
        { fast: false, fastIntent: 'off', fastOverride: false, effort: 'persistent' },
        { fast: false, fastIntent: 'not_applicable', fastOverride: null, effort: 'max' },
    ]);
    b.allow(p);
    await expect(
        b.call('execute_task_round', { ...x, assignments: [b.codex, b.claude], token: p.token }),
    ).rejects.toThrow();
    expect(b.sent).toHaveLength(0);
    await b.call('execute_task_round', { ...x, token: p.token });
    expect(b.sent.map(r => [r.options.effort, !!r.preferFast, r.options.fast])).toEqual([
        ['persistent', false, undefined],
        ['max', false, undefined],
    ]);
});
test('a Fast requirement is independent of task preference and cannot lose its tier after preview', async () => {
    const b = await board();
    b.t.codexFast = false;
    const rows = [
        { ...b.codex, fast: true },
        { ...b.claude, fast: false },
    ];
    const x = { ...b.req(), assignments: rows };
    const p = await b.call('task_round_preview', x);
    expect(p.routes).toMatchObject([
        { fast: true, fastIntent: 'require' },
        { fast: false, fastIntent: 'off' },
    ]);
    b.allow(p);
    delete s.models[b.codex.island][0].fastTier;
    await expect(b.call('execute_task_round', { ...x, token: p.token })).rejects.toThrow(
        'Board row 2: fast.unavailable',
    );
    expect(b.sent).toHaveLength(0);
    expect(b.t.assignments).toHaveLength(1);
});
test('no grant when inherited capability changes before consent', async () => {
    const b = await board();
    const p = await b.call('task_round_preview', { ...b.req(), assignments: [b.codex, b.claude] });
    delete s.models[b.codex.island][0].fastTier;
    expect(() => b.allow(p)).toThrow();
    expect(b.sent).toHaveLength(0);
    expect(b.t.assignments).toHaveLength(1);
});
test('task preference off: an explicitly reviewed supported row alone requires Fast', async () => {
    const b = await board();
    b.t.codexFast = false;
    const x = {
        ...b.req(),
        assignments: [
            { ...b.codex, fast: true },
            { ...b.claude, fast: false },
        ],
    };
    const p = await b.call('task_round_preview', x);
    expect(b.sent).toHaveLength(0);
    b.allow(p);
    expect(b.sent).toHaveLength(0);
    await b.call('execute_task_round', { ...x, token: p.token });
    expect(b.sent.map(r => [r.options.model, r.options.effort, !!r.preferFast, r.options.fast])).toEqual([
        [astra, 'persistent', false, true],
        ['opus', 'max', false, undefined],
    ]);
    const run = b.sent[0];
    run.n.end('completed');
    b.finish();
    const follow = { model: astra, effort: 'persistent', permission: 'ask' as const };
    s.send(run.thread.id, 'Continue', follow, 'composer');
    expect(b.sent.at(-1)?.options).toMatchObject({ ...follow, fast: true });
    expect(follow).not.toHaveProperty('fast');
});
test('a coordinator can patch explicit off on either row but cannot silently turn it back on', async () => {
    const b = await board();
    await b.call('append_task_round', { ...b.req(), assignments: [b.codex, b.claude] });
    const p = (await b.call('task_status', { task: b.t.id, pending: true, summary: true })).pendingChange;
    const set = (key: string, fast: boolean) => ({
        op: 'set',
        row: p.rows.find((r: { key: string }) => r.key === key).row,
        fields: { fast },
    });
    const patch = (ops: object[]) => b.call('patch_task_round', { ...b.req(), proposal: p.proposal, ops });
    await expect(patch([set('L', true)])).rejects.toThrow('Board row 3: fast.unavailable');
    await patch([set('C', false), set('L', false)]);
    expect(b.t.roundDraft!.slice(-2).map(row => row.fast)).toEqual([false, false]);
    await expect(patch([set('C', true)])).rejects.toThrow('raise_requires_board');
    expect(b.sent).toHaveLength(0);
    b.finish();
    b.confirm();
    expect(b.sent.map(r => [r.options.effort, !!r.preferFast, r.options.fast])).toEqual([
        ['persistent', false, undefined],
        ['max', false, undefined],
    ]);
});
test('update_assignment can explicitly opt a never-started Claude row out, without changing other choices or history', async () => {
    const b = await board(false, true);
    const [history, target] = b.t.assignments;
    const change = { ...b.req(), assignment: target.id, fast: false };
    expect((await b.call('update_assignment', { ...change, preview: true })).after).toMatchObject({
        fast: false,
        fastOverride: false,
        model: 'opus',
        effort: 'max',
    });
    expect(target.fast).toBeUndefined();
    await b.call('update_assignment', change);
    expect(b.sent).toHaveLength(0);
    b.finish();
    b.confirm();
    expect(b.t.assignments[0]).toBe(history);
    expect(b.t.assignments[1]).toMatchObject({
        fast: false,
        model: 'opus',
        effort: 'max',
        permission: 'ask',
    });
    expect(b.t.codexFast).toBe(true);
    expect(b.sent).toHaveLength(0);
    s.tasks.command({ op: 'action', task: b.t.id, assignment: target.id, action: 'dispatch' });
    expect(b.sent[0].options).not.toHaveProperty('fast');
    expect(b.sent[0].preferFast).toBe(false);
});
test('hand-edited Fast, model and effort survive a coordinator patch and a failed approval; deliberate off is allowed after a tier disappears', async () => {
    const b = await board();
    b.t.autoDispatch = false;
    await b.call('append_task_round', { ...b.req(), assignments: [{ ...b.codex, fast: true }, b.claude] });
    const p = (await b.call('task_status', { task: b.t.id, pending: true, summary: true })).pendingChange;
    const set = (key: string, fields: object) => ({
        op: 'set',
        row: p.rows.find((r: { key: string }) => r.key === key).row,
        fields,
    });
    const patch = (ops: object[]) => b.call('patch_task_round', { ...b.req(), proposal: p.proposal, ops });
    b.save(
        b.t.roundDraft!.map(a =>
            a.key === 'L' ? { ...a, fast: false, effort: 'high', title: 'Manual' } : a,
        ),
    );
    await expect(patch([set('L', { effort: 'max' })])).rejects.toThrow('user_edit_protected');
    await patch([set('C', { brief: 'More detail' })]);
    expect(b.t.roundDraft?.at(-1)).toMatchObject({
        model: 'opus',
        effort: 'high',
        fast: false,
        title: 'Manual',
    });
    delete s.models[b.codex.island][0].fastTier;
    b.finish();
    expect(() => b.confirm()).toThrow();
    expect(b.t.assignments).toHaveLength(1);
    b.save(b.t.roundDraft!.map(a => (a.key === 'C' ? { ...a, fast: false } : a)));
    b.confirm();
    expect(b.t.assignments[1]).toMatchObject({
        model: astra,
        effort: 'persistent',
        fast: false,
        brief: 'More detail',
    });
    expect(b.t.assignments[2]).toMatchObject({ model: 'opus', effort: 'high', fast: false, title: 'Manual' });
    expect(b.sent).toHaveLength(0);
});

test('MCP reports a stale per-model observation without granting a worker its old effort', async () => {
    const b = await board();
    const id = uuid();
    const model = 'opencode/muse';
    const at = Date.now() - catalogLifetime;
    s.db.settings.islands.push({
        ...s.db.settings.islands[0],
        id,
        model,
        name: 'Variants',
        provider: 'acp',
        preset: 'opencode',
        effort: '',
        args: ['acp'],
    });
    s.hooks.models(id, [
        {
            agentId: 'opencode',
            model,
            default: true,
            efforts: ['high', 'max'],
            acpCatalog: true,
            capabilities: { effort: { state: 'available', source: 'acp-variant', at } },
        },
    ]);
    const listing = (await b.call('list_islands', {})).find((item: { id: string }) => item.id === id);
    const observation = {
        efforts: [],
        lastKnownEfforts: ['high', 'max'],
        effortState: 'stale',
        effortCheckedAt: at,
    };
    expect(listing).toMatchObject({ ...observation, effort: '' });
    expect(listing.models[0]).toMatchObject(observation);
    expect(() => s.create(b.t.project, id, { model, effort: 'max', permission: 'ask' })).toThrow();
    expect(b.sent).toHaveLength(0);
});

test('MCP distinguishes an expired route from a removed model, then honors fresh capability evidence', async () => {
    const b = await board();
    const id = b.codex.island;
    const models = structuredClone(s.models[id]);
    s.hooks.models(id, models);
    const at = Date.now() - catalogLifetime;
    s.modelStatus[id] = { at };
    const read = async () => (await b.call('list_islands', {})).find((row: { id: string }) => row.id === id);
    const pending = await read();
    expect(pending).toMatchObject({ modelAvailable: true, modelState: 'stale', catalogAt: at, efforts: [] });
    expect(pending.models[0]).toMatchObject({
        model: astra,
        modelState: 'stale',
        effortState: 'stale',
        efforts: [],
    });
    expect(pending.models[0]).not.toHaveProperty('fastTier');
    await expect(
        b.call('task_round_preview', { ...b.req(), assignments: [b.codex, b.claude] }),
    ).rejects.toThrow('Board row 2: roundTool.catalog');
    expect(b.sent).toHaveLength(0);
    s.hooks.models(id, models);
    const fresh = await read();
    expect(fresh.models[0]).toMatchObject({
        model: astra,
        fastTier: 'priority',
        modelState: 'available',
        efforts: ['high', 'persistent'],
    });
    const p = await b.call('task_round_preview', { ...b.req(), assignments: [b.codex, b.claude] });
    expect(p.routes[0]).toMatchObject({ fast: true, effort: 'persistent' });
    expect(b.sent).toHaveLength(0);
});
test('explicit off does not permit a change of the reviewed executable or model default', async () => {
    const b = await board();
    b.t.autoDispatch = false;
    await b.call('append_task_round', { ...b.req(), assignments: [{ ...b.codex, fast: true }] });
    b.save(b.t.roundDraft!.map(a => (a.key === 'C' ? { ...a, fast: false } : a)));
    b.finish();
    s.island(b.codex.island).exe = path.join(b.root, 'changed.exe');
    expect(() => b.confirm()).toThrow();
    expect(b.t.assignments).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
});

test('MCP create, update and submit keep independent row requirements until explicit board consent', async () => {
    const { co, opts, codex, claude } = setup();
    const chat = s.thread(co),
        send = vi.fn(async () => {});
    s.pool.set(s.key(chat), { send, async stop() {}, close() {} });
    await s.interactive(co, 'Coordinate', opts);
    send.mockClear();
    const call = methods((await s.collab.endpoint(co))!);
    const mixed = [
        { ...codex, fast: true },
        { ...claude, fast: false },
    ];
    const create = { requestId: uuid(), revision: 0, title: 'Mixed', goal: 'Check', assignments: mixed };
    await expect(
        call('create_task_draft', {
            ...create,
            requestId: uuid(),
            assignments: [codex, { ...claude, fast: true }],
        }),
    ).rejects.toThrow('Board row 2: fast.unavailable');
    expect(s.db.state.tasks).toHaveLength(0);
    const { task } = await call('create_task_draft', create);
    const t = s.tasks.task(task);
    t.codexFast = true;
    t.autoDispatch = false;
    const next = [
        { ...codex, fast: false },
        { ...claude, fast: false },
    ];
    const update = { task, requestId: uuid(), revision: 1, assignments: next };
    expect(await call('update_task_draft', update)).toMatchObject({ revision: 2, submitted: false });
    const submit = { task, requestId: uuid(), revision: 2 };
    expect(await call('submit_task_draft', submit)).toEqual({
        task,
        revision: 3,
        submitted: true,
        approved: false,
        dispatched: false,
    });
    expect(
        (await call('task_status', { task })).assignments.map((a: { requested: unknown }) => a.requested),
    ).toMatchObject([
        { model: astra, effort: 'persistent', fast: false, fastOverride: false, fastIntent: 'off' },
        { model: 'opus', effort: 'max', fast: false, fastOverride: false, fastIntent: 'off' },
    ]);
    expect(t.assignments).toHaveLength(0);
    expect(s.db.state.threads).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
    s.active.get(co)!.n.end('completed');
    s.tasks.command({ op: 'confirmPlan', task, phase: 'draft', revision: 3, full: [] });
    expect(t.assignments.map(a => [a.fast, a.effort])).toEqual([
        [false, 'persistent'],
        [false, 'max'],
    ]);
    expect(send).not.toHaveBeenCalled();
});
test('a new suggestion does not overwrite hand-edited model, effort or explicit off on the same row', () => {
    const { codex, claude } = setup();
    const edit = { ...codex, model: 'standard', effort: 'high', fast: false };
    const update = { ...codex, title: 'Updated', fast: true };
    expect(proposedPlan([edit], [update], [codex]).assignments).toEqual([{ ...edit, title: 'Updated' }]);
    expect(proposedPlan([edit], [update], []).assignments).toEqual([{ ...edit, title: 'Updated' }]);
    const empty = { ...edit, model: '', effort: '' };
    expect(proposedPlan([empty], [update], []).assignments[0]).toMatchObject({
        model: astra,
        effort: 'persistent',
        fast: false,
    });
    const move = { ...claude, key: codex.key };
    expect(proposedPlan([{ ...codex, fast: true }], [move], [codex]).assignments[0]).not.toHaveProperty(
        'fast',
    );
});

test('review distinguishes an absent non-Codex setting from explicit off, including patch additions', async () => {
    const b = await board();
    const draw = (row: Input) =>
        renderToStaticMarkup(createElement(PlanDiff, { s: s.snapshot(), current: [], incoming: [row] }));
    expect(draw(b.claude)).toContain(tr('fast.na'));
    expect(draw({ ...b.claude, fast: false })).toContain(tr('roundTool.off'));
    expect(draw(b.codex)).toContain(tr('roundTool.inherit'));
    await b.call('append_task_round', { ...b.req(), assignments: [b.codex] });
    const pending = (await b.call('task_status', { task: b.t.id, pending: true, summary: true }))
        .pendingChange;
    await b.call('patch_task_round', {
        ...b.req(),
        proposal: pending.proposal,
        ops: [{ op: 'add', row: b.claude }],
    });
    const patch = appendBaseline(b.t)!.patch!;
    const html = renderToStaticMarkup(createElement(PatchReview, { patch, s: s.snapshot() }));
    expect(html).toContain(tr('fast.row'));
    expect(html).toContain(tr('fast.na'));
    expect(html).not.toContain(tr('roundTool.off'));
    expect(b.sent).toHaveLength(0);
});

test('a partial modern pin with row Fast is not evidence of a pre-preflight proposal', async () => {
    const b = await board();
    await b.call('append_task_round', { ...b.req(), assignments: [b.codex, b.claude] });
    const status = async () =>
        (await b.call('task_status', { task: b.t.id, pending: true, summary: true })).pendingChange;
    const pending = await status();
    const modern = pending.rows[0].row;
    const pins = appendBaseline(b.t)!.patch!.pins;
    expect(pins[modern].fields.fast).toBeTruthy();
    delete pins[modern].fields.requires;
    const patch = (row: string, fields: object) =>
        b.call('patch_task_round', {
            ...b.req(),
            proposal: pending.proposal,
            ops: [{ op: 'set', row, fields }],
        });
    await expect(patch(modern, { requires: ['desktop'] })).rejects.toThrow('user_edit_protected');
    expect((await status()).rows[0].userEdited).toContain('requires');
    expect(b.sent).toHaveLength(0);
});
