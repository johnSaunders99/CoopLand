import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as claude from '../../src/main/providers/claude';
import { createDrafts } from '../../src/renderer/perf/drafts';
import { QuotaNav } from '../../src/renderer/quota';
import { countdown } from '../../src/shared/quota';
import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Endpoint } from '../../src/main/collab-mcp';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';

import type { PatchTask } from '../../src/main/task-changes';
import { fresh, type Input } from '../../src/shared/tasks';
import type { Thread } from '../../src/shared/types';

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
    const root = tempDir(path.resolve('.cache/test/r5-join-'));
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
    vi.useRealTimers();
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

const finish = () => s.active.get(owner.id)!.n.end('completed');
const disk = () => fs.readFileSync(path.join(s.db.root, 'state.json'), 'utf8');
let proposal: string, ids: Record<string, string>;
async function board() {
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
        assignments: [row('F001')],
    };
    s.tasks.command({ op: 'approve', task });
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
async function reopen() {
    finish();
    const root = s.db.root;
    s.close();
    connect(new Store(root));
    owner = s.thread(owner.id);
    t = s.tasks.task(t.id);
    ep = await start();
}
async function legacy() {
    await board();
    await stage([
        row('A'),
        row('B', { dependsOn: ['A'] }),
        row('C', { dependsOn: ['A'] }),
        row('D', { dependsOn: ['B', 'C'] }),
    ]);
    const patchState = t.toolPlan!.baseline!.patch!;
    expect(patchState).toMatchObject({ edited: false, userEdited: [] });
    // Pin the historical schema, not today's schema minus one field.
    // Both preflight requirements and Fast were added after this save.
    const legacyFields = new Set([
        'title',
        'island',
        'permission',
        'brief',
        'writeScope',
        'deliverables',
        'model',
        'effort',
        'gate',
        'budget',
        'isolate',
    ]);
    for (const pin of Object.values(patchState.pins)) {
        expect(pin.fields.requires).toBeTruthy();
        pin.fields = Object.fromEntries(Object.entries(pin.fields).filter(([k]) => legacyFields.has(k)));
        expect(Object.keys(pin.fields)).toHaveLength(legacyFields.size);
    }
    s.db.save();
    await reopen();
    const pending = await status();
    expect(pending).toMatchObject({ proposal, patchable: true, rowCount: 4 });
    expect(pending.rows.map((r: { userEdited: string[] }) => r.userEdited)).toEqual([[], [], [], []]);
    expect(t.toolPlan!.baseline!.patch!.pins[ids.D].fields).not.toHaveProperty('requires');
}
const need = { requires: ['desktop'] };
const output = { deliverables: ['src/D.ts'] };
test('legacy append: opting out of Fast first does not invent a manual edit on requirements', async () => {
    await legacy();
    await call(patch, request([set('D', { fast: false })]));
    await reopen();
    expect((await status(['D'])).rows[0]).toMatchObject({ userEdited: [], fields: { fast: false } });
    await call(patch, request([set('D', need)]));
    expect(t.roundDraft!.at(-1)).toMatchObject({ fast: false, ...need });
    expect(t.assignments).toHaveLength(1);
});
const unknown = {
    key: 'D',
    blocked: true,
    findings: expect.arrayContaining([
        expect.objectContaining({ need: 'desktop', state: 'unknown', blocking: true }),
    ]),
};

test('legacy append: first requires alone and combined preview are read-only; apply stays pending across reopen', async () => {
    await legacy();
    const old = disk(),
        rows = structuredClone(t.roundDraft!),
        rowIds = [...t.roundDraftIds!];
    const saves = vi.spyOn(s.db, 'save');
    for (const fields of [need, { ...need, ...output }]) {
        const preview = await call(patch, { ...request([set('D', fields)]), preview: true });
        expect(preview).toMatchObject({
            state: 'proposed',
            applied: false,
            dispatched: false,
            diff: { unchanged: 3, changed: [{ key: 'D', row: ids.D, after: fields }] },
            preflight: expect.arrayContaining([expect.objectContaining(unknown)]),
        });
        expect(t.roundDraft).toEqual(rows);
        expect(disk()).toEqual(old);
        expect(saves).not.toHaveBeenCalled();
        expect(sends).toBe(2);
    }
    const x = request([set('D', { ...need, ...output })]);
    expect(await call(patch, x)).toMatchObject({
        state: 'pending_confirmation',
        applied: false,
        dispatched: false,
        revision: x.revision + 1,
    });
    expect(sends).toBe(2);
    expect(saves).toHaveBeenCalledTimes(1);
    await reopen();
    expect(t.roundDraftIds).toEqual(rowIds);
    expect(t.roundDraft).toEqual(rows.map(a => (a.key === 'D' ? { ...a, ...need, ...output } : a)));
    expect(t.toolPlan!.baseline!.patch!.pins[ids.D].fields.requires).toBeTruthy();
    expect(await status(['D'])).toMatchObject({
        proposal,
        patchable: true,
        rows: [{ row: ids.D, userEdited: [] }],
        preflight: [unknown],
    });
    expect(t.assignments).toHaveLength(1);
    expect(t.assignments.flatMap(a => a.attempts)).toEqual([]);
    expect(sends).toBe(3);
});

test('legacy append: keep unrelated manual title, reject stale revision and mixed batch targeting manual requirements', async () => {
    await legacy();
    const stale = request([set('C', need)]);
    save(
        t.roundDraft!.map(a =>
            a.key === 'D' ? { ...a, requires: ['command'] } : a.key === 'B' ? { ...a, title: 'Manual' } : a,
        ),
    );
    await reopen();
    const old = disk(),
        rows = structuredClone(t.roundDraft!);
    await expect(call(patch, stale)).rejects.toThrow('stale_revision');
    for (const preview of [true, false]) {
        const x = request([set('A', { title: 'Legal' }), set('D', { requires: ['command', 'desktop'] })]);
        await expect(call(patch, { ...x, preview })).rejects.toThrow('user_edit_protected');
        expect(disk()).toEqual(old);
        expect(t.roundDraft).toEqual(rows);
    }
    await call(patch, request([set('B', need)]));
    expect(t.roundDraft).toEqual(rows.map(a => (a.key === 'B' ? { ...a, ...need } : a)));
    expect((await status(['B', 'D'])).rows).toMatchObject([
        { key: 'B', userEdited: ['title'] },
        { key: 'D', userEdited: ['requires'] },
    ]);
    await expect(call(patch, request([set('B', { title: 'Replace' })]))).rejects.toThrow(
        'user_edit_protected',
    );
    expect(sends).toBe(3);
});

test('legacy proposal: the first explicit product survives reopening without overwriting a manual choice', async () => {
    await board();
    const [first, other] = ['out/package', 'out/release'];
    await stage([row('A', { writeScope: ['out/'], deliverables: [first, other] })]);
    const pin = t.toolPlan!.baseline!.patch!.pins[ids.A];
    // A pre-requirement save also predates per-row Fast. Keeping a newer
    // pin while removing an older one is a partial record, not this fixture.
    delete pin.fields.requires;
    delete pin.fields.fast;
    delete pin.fields.finalProduct;
    s.db.save();
    await reopen();
    expect((await status(['A'])).rows[0].userEdited).toEqual([]);
    await call(patch, request([set('A', { finalProduct: first })]));
    await reopen();
    expect(t.roundDraft!.find(a => a.key === 'A')!.finalProduct).toBe(first);
    expect((await status(['A'])).rows[0].userEdited).toEqual([]);
    save(t.roundDraft!.map(a => (a.key === 'A' ? { ...a, finalProduct: other } : a)));
    await reopen();
    expect((await status(['A'])).rows[0].userEdited).toEqual(['finalProduct']);
    await expect(call(patch, request([set('A', { finalProduct: first })]))).rejects.toThrow(
        'user_edit_protected',
    );
    expect(t.roundDraft!.find(a => a.key === 'A')!.finalProduct).toBe(other);
    expect(t.assignments.some(a => a.key === 'A')).toBe(false);
});

test('a partial modern pin cannot be upgraded as a pre-requirement proposal', async () => {
    await board();
    await stage([row('A')]);
    const pin = t.toolPlan!.baseline!.patch!.pins[ids.A];
    delete pin.fields.requires;
    s.db.save();
    await reopen();
    expect((await status(['A'])).rows[0].userEdited).toContain('requires');
    await expect(call(patch, request([set('A', need)]))).rejects.toThrow('user_edit_protected');
});

test('manual row with no field history is not a legacy pin', async () => {
    await legacy();
    save([...t.roundDraft!, row('E')]);
    const [manual] = (await status(['E'])).rows;
    await expect(call(patch, request([{ op: 'set', row: manual.row, fields: need }]))).rejects.toThrow(
        'user_edit_protected',
    );
    expect(manual.userEdited).toContain('requires');
});

test('B012/B029/B111: IME draft, late background result and empty manual refresh at reset survive reconstruction with one approved dispatch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const root = s.db.root;
    const reset = Date.now() + 120000;
    const local = () => ({
        getItem(key: string) {
            const f = path.join(root, encodeURIComponent(key));
            return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
        },
        setItem(key: string, data: string) {
            fs.writeFileSync(path.join(root, encodeURIComponent(key)), data);
        },
    });
    const drafts = createDrafts(local());
    drafts.write('new', 'First');
    const revision = drafts.revision('new');
    drafts.compose('new', true);
    drafts.write('new', 'First ㄓ');
    drafts.move('new', owner.id, true);
    drafts.write(owner.id, 'First 中文');
    drafts.compose(owner.id, false);
    drafts.remove(owner.id, 'First', revision);
    const work = {
        id: 'background',
        title: 'Check',
        type: 'subagent',
        turnId: 'previous',
        origin: 'tool',
        startedAt: Date.now(),
        background: true,
    } as const;
    s.db.add(owner.id, work.turnId, 'turn.started', {});
    s.db.add(owner.id, work.turnId, 'work.updated', { ...work, status: 'running' });
    s.db.add(owner.id, work.turnId, 'turn.ended', { status: 'completed' });
    const id = s.db.settings.islands.find(i => i.provider === 'claude')!.id;
    s.models[id] = [{ model: 'claude-opus', efforts: ['high'], default: true }];
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const read = vi
        .spyOn(claude, 'readClaude')
        .mockImplementation(async (i, _, h) => h.quota!(i.id, 'claude-usage', {}));
    s.hooks.quota!(id, 'claude-event', {
        status: 'rejected',
        unifiedWindows: { five_hour: { utilization: 1, resetsAt: reset / 1000 } },
    });
    const task = s.taskCommand({
        op: 'create',
        project: owner.project,
        title: 'Check',
        goal: 'Check',
    }) as string;
    s.taskCommand({ op: 'draft', task, assignments: [{ ...fresh(id), title: 'Wait', brief: 'Wait' }] });
    s.taskCommand({ op: 'approve', task });
    const nav = () => renderToStaticMarkup(createElement(QuotaNav, { s: s.snapshot(), open: () => {} }));
    expect(nav()).toMatch(/<progress[^>]*value="0"/);
    expect(nav()).not.toContain(countdown(reset));
    vi.setSystemTime(reset + 60000);
    const reading = s.quota(id, 'refresh');
    s.db.add(owner.id, work.turnId, 'work.updated', {
        ...work,
        status: 'completed',
        summary: 'Saved result',
        endedAt: Date.now(),
    });
    drafts.flushAll();
    await Promise.all([reading, s.limits.tick(Date.now())]);
    expect(read).toHaveBeenCalledOnce();
    expect(s.limits.values[id].allowed).toBeNull();
    expect(nav()).not.toContain('<progress');
    expect(nav()).not.toContain(countdown(reset));
    expect(s.tasks.task(task).assignments[0].attempts).toHaveLength(1);
    s.close();
    connect(new Store(root));
    await s.limits.tick(Date.now());
    expect(createDrafts(local()).read(owner.id)).toBe('First 中文');
    expect(s.work(owner.id)).toMatchObject([
        { id: 'background', status: 'completed', summary: 'Saved result' },
    ]);
    expect(s.tasks.task(task).assignments[0].attempts).toHaveLength(1);
    expect(s.db.logs[owner.id].filter(e => e.kind === 'turn.started')).toHaveLength(1);
    expect(send).toHaveBeenCalledOnce();
    expect(sends).toBe(0);
});

test('B097: failed raw write inside a fake turn still permits completion', async () => {
    s.db.settings.rawDays = 1;
    const file = s.db.file('raw', owner.id);
    const appendFile = fs.appendFileSync;
    let failed = false;
    vi.spyOn(fs, 'appendFileSync').mockImplementation((f, data, opts) => {
        if (f === file) {
            failed = true;
            throw Error('offline');
        }
        appendFile(f, data, opts);
    });
    await start();
    s.hooks.raw(owner.id, 'in', { type: 'result' });
    expect(failed).toBe(true);
    finish();
    expect(s.db.logs[owner.id].filter(e => e.kind === 'turn.ended')).toMatchObject([
        { data: { status: 'completed' } },
    ]);
});
