import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup as html } from 'react-dom/server';
import { FileActivity } from '../../src/renderer/task-result';
import { view, coordinatorRows, toolRows } from '../../src/renderer/view';
import path from 'node:path';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import {
    current,
    currentDecision,
    done,
    fresh,
    parsePlan,
    type Assignment,
    type Task,
} from '../../src/shared/tasks';
import { planInput } from '../../src/shared/task-plan-blocks';
import { planDiff } from '../../src/shared/task-plan-diff';
import { tempDir } from '../fixtures/temp-dir';
import { archive, sample } from './150-final-sample';
import { inboxNow, taskResult } from '../../src/shared/task-result';
import { tr } from '../../src/shared/i18n';
import { taskCatalog } from '../fixtures/effort-catalog';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const product = 'out/release';
const report = 'out/checks.md';
const files = ['out/decoy.zip', report, product, 'out/make-pre.cjs'];
let s: Service, t: Task, root: string, island: string, data: string;
function start() {
    const db = new Store(data);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    taskCatalog(s);
    island = db.settings.islands[0].id;
    s.pool.set(island, { async send() {}, async stop() {}, close() {} });
}
beforeEach(() => {
    data = tempDir(path.resolve('.cache/test/final-product-'));
    vi.stubEnv('COOPLAND_DATA', data);
    vi.stubEnv('COOPLAND_FAKE', '1');
    root = path.join(data, 'project');
    fs.mkdirSync(path.join(root, 'out'), { recursive: true });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 10000);
    start();
    t = s.tasks.task(
        s.tasks.command({
            op: 'create',
            project: s.project(root),
            title: 'Fixture',
            goal: 'Build',
            island,
            permission: 'ask',
        }) as string,
    );
    t.reportToCoordinator = t.autoDispatch = false;
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise<void>(resolve => setImmediate(resolve));
};
const row = () => ({
    ...fresh(island, 'JOIN'),
    effort: '',
    title: 'Publish',
    brief: 'Package',
    writeScope: ['out/'],
    deliverables: files,
});
const parse = (finalProduct: unknown) =>
    parsePlan('```json\n' + JSON.stringify({ assignments: [{ ...row(), finalProduct }] }) + '\n```', [
        island,
    ]);

test('explicit designation survives parse, review, edit and approval; it cannot invent a path', () => {
    const plan = parse(product);
    expect(plan.problems).toEqual([]);
    expect(plan.assignments[0]).toHaveProperty('finalProduct', product);
    expect(planInput(plan.assignments[0])).toHaveProperty('finalProduct', product);
    expect(planDiff([row()], plan.assignments).changed[0].fields).toEqual(['finalProduct']);
    t.draft = { assignments: plan.assignments };
    s.tasks.command({ op: 'approve', task: t.id });
    expect(t.assignments[0]).toHaveProperty('finalProduct', product);
    for (const p of ['out/missing', '', null, [product], '../release', 1])
        expect(parse(p).problems.length).toBeGreaterThan(0);
});
async function finish(review = false, declaration?: string, integrator = false) {
    const entry = {
        ...row(),
        ...(!declaration && { finalProduct: product }),
        gate: review ? ('review' as const) : ('auto' as const),
        dependsOn: integrator ? ['A'] : [],
    };
    t.draft = {
        assignments: integrator
            ? [{ ...fresh(island), title: 'Base', brief: 'Build', writeScope: ['src/'] }, entry]
            : [entry],
    };
    s.tasks.command({ op: 'approve', task: t.id });
    if (integrator) {
        const start = s.tasks.launch(t, t.assignments[0], 'dispatch');
        s.active.get(start)!.n.end('completed');
        await flush();
    }
    const a = t.assignments.at(-1)!;
    const run = s.active.get(s.tasks.launch(t, a, 'dispatch'))!;
    for (const f of files) fs.writeFileSync(path.join(root, f), f);
    if (declaration) run.n.emit('message.done', { role: 'assistant', id: 'reply', text: declaration });
    run.n.end('completed');
    await flush();
    return a;
}
const show = (key: string) => {
    const paths: string[] = [];
    s.tasks.revealProduct(t.id, key, p => paths.push(p));
    return paths;
};
const list = () => s.tasks.roundProducts(t.id);
function accept(a: Assignment) {
    const r = current(a)!;
    s.tasks.command({
        op: 'action',
        task: t.id,
        action: 'pass',
        assignment: a.id,
        expected: { attempt: r.id, turn: r.turns.at(-1), version: r.reviewVersion },
    });
}
test('only an explicit product is listed, no extension or order heuristic; no raw path accepted for reveal', async () => {
    const a = await finish();
    expect(a).toHaveProperty('finalProduct', product);
    expect(list().items).toMatchObject([{ path: product, assignment: a.id }]);
    const { key } = list().items[0];
    expect(show(key)).toEqual([path.join(root, product)]);
    expect(show(product)).toEqual([]);
    expect(show(report)).toEqual([]);
    expect(show('out/decoy.zip')).toEqual([]);
    const id = t.id;
    s.close();
    start();
    t = s.tasks.task(id);
    expect(list().items[0].key).toBe(key);
    t.assignments.push({ ...t.assignments[0], id: 'other', key: 'Next', round: 2, attempts: [] });
    expect(list().items).toEqual([]);
    expect(show(key)).toEqual([]);
});
test('separate evidence version: editing a report cannot hide the product or reuse a whole-row pass', async () => {
    const a = await finish(true);
    expect(a).toHaveProperty('finalProduct', product);
    const { key } = list().items[0];
    accept(a);
    const pass = currentDecision(a)!;
    expect(pass.action).toBe('pass');
    s.monitor.tasks();
    expect(inboxNow(s.snapshot()).filter(i => i.assignment === a.id)).toHaveLength(0);
    fs.appendFileSync(path.join(root, report), ' evidence');
    s.tasks.checkReviews(t);
    s.monitor.tasks();
    expect(inboxNow(s.snapshot()).filter(i => i.assignment === a.id && i.kind === 'review')).toHaveLength(1);
    expect(currentDecision(a)).toBeUndefined();
    expect(list().items[0].key).toBe(key);
    expect(show(key)).toEqual([path.join(root, product)]);
    expect(current(a)!.decisions).toContain(pass);
    accept(a);
    const newer = currentDecision(a)!;
    expect(newer.version).not.toBe(pass.version);
    const full = path.join(root, product);
    const original = fs.statSync(full);
    fs.renameSync(full, full + '.old');
    fs.writeFileSync(full, product);
    fs.utimesSync(full, original.atime, original.mtime);
    expect(show(key)).toEqual([]);
    expect(list()).toMatchObject({ items: [], unavailable: [a.id] });
    expect(done(a)).toBe(false);
    expect(currentDecision(a)).toBeUndefined();
    expect(current(a)!.decisions).toContain(newer);
});
test('no designated result on old records, untrusted prose, non-integrators or a different path', async () => {
    const a = await finish(false, JSON.stringify({ finalProduct: product }));
    expect(a.finalProduct).toBeUndefined();
    expect(list()).toMatchObject({ items: [], unavailable: [] });
    a.finalProduct = product;
    expect(list().items).toEqual([]);
});
test.each([
    ['Ready\n' + JSON.stringify({ finalProduct: product }), [product]],
    ['Ready ' + JSON.stringify({ finalProduct: product }), []],
    [JSON.stringify({ finalProduct: 'out/elsewhere' }), []],
    [JSON.stringify({ finalProduct: product, another: true }), []],
    [JSON.stringify({ finalProduct: product }) + '\nMore text', []],
] as const)('only an exact declaration on the integrator’s final line: %s', async (declaration, expected) => {
    const a = await finish(false, declaration, true);
    expect(current(a)?.products?.map(f => f.path) ?? []).toEqual(expected);
    expect(list().items).toEqual([]);
});
test.each([
    'valid',
    'none',
    'prose',
    'path-only',
    'delta',
    'child',
    'failed',
    'competing',
    'twoMessages',
    'unacknowledged',
    'changed',
    'replayed',
] as const)('only the original report turn can confirm an offered, unchanged product: %s', async mode => {
    const coordinator = s.tasks.command({ op: 'discuss', task: t.id }) as string;
    const a = await finish(false, JSON.stringify({ finalProduct: product }), true);
    const version = current(a)!.products![0].version!;
    expect(version).toMatch(/^[0-9a-f]{64}$/);
    expect(show(version)).toEqual([]);
    const record = () => html(h(FileActivity, { t, s: s.snapshot(), select: () => {} }));
    expect(record()).toContain(tr('evidence.unknown') + ' · <bdi');
    expect(record()).not.toContain(tr('delivery.product') + ' · <bdi');
    await s.taskCommand({ op: 'report', task: t.id });
    await flush();
    const run = s.active.get(coordinator)!;
    if (mode !== 'unacknowledged') run.accepted?.();
    expect(s.deliveries.rows.find(r => r.turn === t.reportTurn)?.state).toBe(
        mode === 'unacknowledged' ? 'sending' : 'accepted',
    );
    const line = JSON.stringify({ finalProduct: product, version });
    expect(run.text).toContain(tr('delivery.confirm'));
    expect(run.text).toContain(line);
    expect(list().items).toEqual([]);
    if (mode === 'changed') fs.appendFileSync(path.join(root, product), 'changed');
    if (mode === 'twoMessages')
        run.n.emit('message.done', {
            role: 'assistant',
            id: 'previous',
            text: JSON.stringify({ finalProduct: report, version }),
        });
    if (mode !== 'none' && mode !== 'replayed') {
        const text =
            mode === 'prose'
                ? 'Maybe ' + line
                : mode === 'path-only'
                  ? JSON.stringify({ finalProduct: product })
                  : mode === 'competing'
                    ? line + '\n' + line
                    : 'Checked\n' + line;
        run.n.emit(mode === 'delta' ? 'message.delta' : 'message.done', {
            role: 'assistant',
            id: 'summary',
            text,
            ...(mode === 'child' && { parent: 'native' }),
        });
    }
    run.n.end(mode === 'failed' ? 'failed' : 'completed');
    await flush();
    expect(t.productOffer).toBeUndefined();
    if (mode === 'replayed') {
        const th = s.thread(coordinator);
        await s.interactive(th.id, 'Progress', th.options);
        const next = s.active.get(coordinator)!;
        next.n.emit('message.done', { role: 'assistant', id: 'not-report', text: line });
        next.n.end('completed');
        await flush();
    }
    if (mode !== 'valid') {
        expect(t.productConfirmation).toBeUndefined();
        expect(show(version)).toEqual([]);
        expect(list().items).toEqual([]);
        return;
    }
    expect(t.productConfirmation).toMatchObject({
        thread: coordinator,
        turn: t.reportTurn,
        assignment: a.id,
        version,
    });
    expect(record()).toContain(tr('delivery.product') + ' · <bdi');
    const cards = toolRows(view(s.db.logs[coordinator]).cards);
    const receipts = new Map(
        (s.db.state.receipts ?? []).filter(x => x.thread === coordinator && x.turn).map(x => [x.turn!, x]),
    );
    const projected = coordinatorRows(cards, receipts, t.reportTurn);
    expect(projected.some(c => c.d.text?.includes(version))).toBe(false);
    expect(
        projected.some(c => c.kind === 'turn-evidence' && c.children?.some(x => x.d.text?.includes(version))),
    ).toBe(true);
    expect(show(version)).toEqual([path.join(root, product)]);
    s.close();
    start();
    t = s.tasks.task(t.id);
    expect(list().items.map(f => f.path)).toEqual([product]);
    fs.appendFileSync(path.join(root, product), 'new version');
    expect(show(version)).toEqual([]);
    expect(list().unavailable).toEqual([a.id]);
});

test('reject conflicting product designations before launching any row; never choose the first', () => {
    t.draft = {
        assignments: [
            { ...row(), finalProduct: product },
            {
                ...row(),
                key: 'B',
                finalProduct: 'other/file',
                writeScope: ['other/'],
                deliverables: ['other/file'],
            },
        ],
    };
    expect(() => s.tasks.command({ op: 'approve', task: t.id })).toThrow(tr('delivery.single'));
    expect(t.assignments).toEqual([]);
    expect(s.active.size).toBe(0);
});
test('a new directory link may not substitute for an approved project folder', async () => {
    const file = 'package/release';
    t.draft = {
        assignments: [{ ...row(), writeScope: ['package/'], deliverables: [file], finalProduct: file }],
    };
    s.tasks.command({ op: 'approve', task: t.id });
    const a = t.assignments[0];
    const run = s.active.get(s.tasks.launch(t, a, 'dispatch'))!;
    const other = path.join(data, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'release'), 'other');
    fs.symlinkSync(other, path.join(root, 'package'), 'junction');
    run.n.end('completed');
    await flush();
    expect(list().items).toEqual([]);
    expect(done(a)).toBe(false);
});
test('a second hard link revokes even an automatic product at use time', async () => {
    const a = await finish();
    const { key } = list().items[0];
    fs.linkSync(path.join(root, product), path.join(data, 'also'));
    expect(show(key)).toEqual([]);
    expect(list().items).toEqual([]);
    expect(done(a)).toBe(false);
});

test('isolated store replay: 10 rounds, 59 rows, eight declared files, 100 helpers and exactly one current ZIP after restart', async () => {
    const state = sample('complete'),
        history = state.state.tasks[0];
    t.draft = { assignments: history.assignments.map(a => ({ ...planInput(a), island, effort: '' })) };
    s.tasks.command({ op: 'approve', task: t.id });
    const owner = t.assignments[58];
    for (const [i, a] of t.assignments.entries()) {
        const before = history.assignments[i];
        a.round = before.round;
        if (a === owner) continue;
        a.attempts = structuredClone(before.attempts);
        const th = state.state.threads.find(th => th.id === current(a)!.thread)!;
        const thread = uuid(),
            turn = uuid();
        Object.assign(current(a)!, { id: uuid(), thread, turns: [turn] });
        s.db.state.threads.push({
            ...th,
            id: thread,
            task: t.id,
            assignment: a.id,
            island,
            project: t.project,
        });
        for (const e of state.logs[th.id]) s.db.add(thread, turn, e.kind, e.data);
    }
    const first = current(t.assignments[0])!;
    t.scopeRequests = history.scopeRequests!.map(q => ({
        ...q,
        id: uuid(),
        assignment: t.assignments[0].id,
        thread: first.thread,
        turn: first.turns[0],
        attempt: first.id,
    }));
    const run = s.active.get(s.tasks.launch(t, owner, 'dispatch'))!;
    fs.mkdirSync(path.join(root, 'out', 'work'), { recursive: true });
    for (const f of owner.deliverables) fs.writeFileSync(path.join(root, f), 'synthetic fixture ' + f);
    const helpers = Array.from({ length: 100 }, (_, i) => 'out/work/helper-' + i + '.cjs');
    for (const f of helpers) fs.writeFileSync(path.join(root, f), '// proof');
    const data = {
        id: 'helpers',
        type: 'fileChange',
        relativePaths: helpers,
        fullPaths: helpers.map(f => path.join(root, f)),
    };
    run.n.emit('tool.started', data);
    run.n.emit('tool.done', { ...data, status: 'completed' });
    run.n.end('completed');
    await flush();
    const key = list().items[0]?.key;
    const check = () => {
        const snap = s.snapshot();
        const visible = snap.state.tasks.find(task => task.id === t.id)!;
        expect(current(visible.assignments[58])?.products?.at(-1)).toMatchObject({
            path: archive,
            version: key,
            source: 'plan',
        });
        const state = taskResult(visible, snap);
        expect(t.assignments).toHaveLength(59);
        expect(t.scopeRequests).toHaveLength(4);
        expect(state.scope).toBeUndefined();
        expect(state.problem).toBeUndefined();
        expect(inboxNow(snap).filter(i => i.task === t.id)).toEqual([]);
        expect(state.latest).toMatchObject({ round: 10, done: 2, total: 2 });
        expect(list().items.map(item => item.path)).toEqual([archive]);
        expect(show(key)).toEqual([path.join(root, archive)]);
        expect(t.assignments[58].deliverables).toHaveLength(8);
        expect(current(t.assignments[0])?.scopeWrites).toEqual(['extra/checked.cjs']);
        expect(t.assignments[0].deliverables).toContain('old/make-pre.cjs');
        expect(s.db.logs[run.thread.id].find(e => e.kind === 'tool.done')?.data.relativePaths).toHaveLength(
            100,
        );
    };
    check();
    const id = t.id;
    s.db.save();
    s.close();
    start();
    t = s.tasks.task(id);
    check();
});

test('after a replacement only the explicit coordinator action sends a repair request, once and without re-approval', async () => {
    const coordinator = s.tasks.command({ op: 'discuss', task: t.id }) as string;
    const a = await finish(true);
    const { key } = list().items[0];
    accept(a);
    const prior = currentDecision(a);
    fs.writeFileSync(path.join(root, product), 'replacement without a worker turn');
    expect(show(key)).toEqual([]);
    expect(list()).toMatchObject({ items: [], unavailable: [a.id] });
    expect(s.active.has(coordinator)).toBe(false);
    expect(currentDecision(a)).toBeUndefined();
    await s.taskCommand({ op: 'report', task: t.id });
    await flush();
    const target = s.active.get(coordinator)!;
    expect(target.text).toContain(tr('delivery.repair', { path: product }));
    expect(s.thread(coordinator).options.permission).toBe('ask');
    target.n.end('completed');
    await flush();
    const turn = t.reportTurn;
    expect(turn).toBeTruthy();
    await s.taskCommand({ op: 'report', task: t.id });
    await flush();
    expect(s.active.has(coordinator)).toBe(false);
    expect(t.reportTurn).toBe(turn);
    expect(current(a)!.decisions).toEqual([prior]);
    expect(done(a)).toBe(false);
    expect(show(key)).toEqual([]);
});

test('a report-only follow-up cannot accept a replacement from before the new turn', async () => {
    const a = await finish(true);
    const { key } = list().items[0];
    accept(a);
    const previous = currentDecision(a)!;
    const r = current(a)!;
    fs.writeFileSync(path.join(root, product), 'external');
    vi.spyOn(Date, 'now').mockReturnValue(fs.statSync(path.join(root, product)).mtimeMs + 2000);
    const th = s.thread(r.thread);
    await s.interactive(th.id, 'Check the report', th.options);
    const active = s.active.get(th.id)!;
    expect(show(key)).toEqual([]);
    active.n.end('completed');
    await flush();
    expect(currentDecision(a)).toBeUndefined();
    expect(r.decisions).toContain(previous);
    expect(list().items).toEqual([]);
    expect(show(key)).toEqual([]);
    expect(() =>
        s.tasks.command({
            op: 'action',
            task: t.id,
            assignment: a.id,
            action: 'pass',
            expected: { attempt: r.id, turn: previous.turn, version: previous.version },
        }),
    ).toThrow();
});

test.each([false, true])(
    'a separate revision can reuse the exact file but never a replacement or the previous acceptance key (replacement: %s)',
    async replace => {
        const a = await finish(true);
        const first = current(a)!;
        const { key } = list().items[0];
        const target = path.join(root, product),
            stat = fs.statSync(target);
        vi.spyOn(Date, 'now').mockReturnValue(Math.ceil(stat.mtimeMs) + 2000);
        s.tasks.command({
            op: 'action',
            task: t.id,
            assignment: a.id,
            action: 'revise',
            message: 'Correct the supporting report',
        });
        const revision = current(a)!;
        expect(revision.kind).toBe('revise');
        expect(revision.id).not.toBe(first.id);
        expect(show(key)).toEqual([]);
        fs.appendFileSync(path.join(root, report), ' corrected evidence');
        if (replace) {
            fs.renameSync(target, target + '.original');
            fs.writeFileSync(target, product);
            fs.utimesSync(target, stat.atime, stat.mtime);
        }
        s.active.get(revision.thread)!.n.end('completed');
        await flush();
        expect(show(key)).toEqual([]);
        expect(currentDecision(a)).toBeUndefined();
        expect(revision.reviewVersion).not.toBe(first.reviewVersion);
        expect(() =>
            s.tasks.command({
                op: 'action',
                task: t.id,
                assignment: a.id,
                action: 'pass',
                expected: {
                    attempt: first.id,
                    turn: first.turns.at(-1),
                    version: first.reviewVersion,
                },
            }),
        ).toThrow();
        if (replace) {
            expect(list()).toMatchObject({ items: [], unavailable: [a.id] });
            expect(revision.status).toBe('missing');
        } else {
            expect(list().items.map(f => f.path)).toEqual([product]);
            const next = list().items[0];
            expect(next.key).not.toBe(key);
            expect(show(next.key)).toEqual([target]);
            expect(done(a)).toBe(false);
            accept(a);
            expect(currentDecision(a)?.attempt).toBe(revision.id);
        }
    },
);
