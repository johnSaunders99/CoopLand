import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';
import { AcpConfig } from '../../src/main/providers/acp-config';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, defaults, validOptions } from '../../src/main/store';
import { threadResult } from '../../src/renderer/media/arrivals';
import { assignmentBoard } from '../../src/renderer/task-cards';
import { agentFor, islandOptions } from '../../src/shared/agents';
import { normalizeQuota, quotaForIsland, quotaMeter } from '../../src/shared/quota';
import { boardCapacity } from '../../src/shared/task-flow';
import { reworkRows, reworkVersion } from '../../src/shared/task-rework';
import { current, fresh, planChoices, status } from '../../src/shared/tasks';
import { todoProgress } from '../../src/shared/todos';
import type { Event, Island } from '../../src/shared/types';
import { flowP0, flowMarker } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';
import manifest from '../../src/renderer/assets/island/island-manifest.json';
import { core as approved, oldArt } from '../fixtures/release-art';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function local() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/150-r3-q-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const sent: Run[] = [];
    vi.spyOn(Codex.prototype, 'send').mockImplementation(async run => {
        run.beforePrompt?.();
        run.accepted?.();
        sent.push(run);
    });
    const open = () => {
        service?.close();
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        return (service = new Service(db, () => {}));
    };
    const s = open();
    const settings = structuredClone(s.db.settings);
    const i = settings.islands[0];
    Object.assign(i, { model: 'initial', effort: 'high', defaultPermission: 'full' });
    const models = [
        { model: 'other', default: true, efforts: ['high'] },
        { model: 'initial', default: false, efforts: ['low', 'high'] },
    ];
    s.models[i.id] = models;
    s.settings(settings);
    s.hooks.models(i.id, models);
    return { s, root, project: s.project(root), island: i.id, sent, open };
}

test('initial model and hand-edited access survive a login pause; absent proof never starts the dependent', async () => {
    const { s, project, island, sent, open } = local();
    expect(s.thread(s.create(project, island)).options).toMatchObject({
        model: 'initial',
        effort: 'high',
        permission: 'full',
    });
    const task = s.taskCommand({ op: 'create', project, title: 'Review', goal: 'Check' }) as string;
    const board = s.tasks.task(task);
    board.reportToCoordinator = false;
    const row = (key: string) => ({
        ...fresh(island, key),
        title: key,
        brief: key,
        permission: 'ask' as const,
        model: 'initial',
        effort: 'low',
        writeScope: [key],
    });
    s.taskCommand({
        op: 'draft',
        task,
        assignments: [
            { ...row('QA'), permission: 'full', deliverables: ['QA/proof.json'] },
            { ...row('PACK'), dependsOn: ['QA'] },
        ],
    });
    expect(sent).toHaveLength(0);
    expect(board.draft!.assignments[0].permission).toBe('full');
    s.taskCommand({
        op: 'autosave',
        task,
        phase: board.phase,
        revision: board.planRevision ?? 0,
        excluded: [],
        assignments: board.draft!.assignments.map(a => ({ ...a, permission: 'ask' as const })),
    });
    expect(board.draft!.assignments[0].permission).toBe('ask');
    expect(sent).toHaveLength(0);
    s.taskCommand({
        op: 'confirmPlan',
        task,
        phase: board.phase,
        revision: board.planRevision ?? 0,
        full: [],
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const first = sent[0];
    first.thread.remote = 'synthetic';
    first.n.emit('message.delta', { id: 'm', role: 'assistant', text: 'partial' });
    first.n.end('failed', '401 Authentication required', 'auth');
    await vi.waitFor(() => expect(s.tasks.recovery.held(island)).toBe(true));
    const { token, rows } = s.tasks.recovery.preview({ island });
    expect(rows.map(r => r.action)).toContain('continue');
    expect(sent).toHaveLength(1);
    const consent = () => s.tasks.recovery.confirm({ token, confirmed: true });
    consent();
    expect(() => consent()).toThrow();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].thread.id).toBe(first.thread.id);
    for (const run of sent)
        expect(run.options).toMatchObject({ model: 'initial', effort: 'low', permission: 'ask' });
    sent[1].n.end('completed');
    await vi.waitFor(() => expect(status(board, board.assignments[0])).toBe('missing'));
    const boot = open();
    const saved = boot.tasks.task(task);
    boot.tasks.advance(saved);
    expect(saved.assignments.map(a => status(saved, a))).toEqual(['missing', 'blocked']);
    expect(saved.assignments.map(a => a.attempts.length)).toEqual([2, 0]);
    expect(sent).toHaveLength(2);
});

test('ordinary full-access chat still has no patch writer; a denied state rename does not change the saved thread', async () => {
    const { s, project, island, sent, root } = local();
    const thread = s.thread(s.create(project, island));
    await s.interactive(thread.id, 'Check', thread.options);
    const api = (await sent[0].getMcp!())!;
    expect(thread.options.permission).toBe('full');
    expect(api.catalog!.split(',')).not.toContain('coopland_patch_task_round');
    expect(api.allows!('coopland_patch_task_round')).toBe(false);
    const file = path.join(root, 'state.json');
    const before = fs.readFileSync(file);
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
        if (b === file) throw Object.assign(Error('denied'), { code: 'EPERM' });
        rename(a, b);
    });
    thread.title = 'uncommitted';
    expect(() => s.db.save()).toThrow('denied');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(new Store(root).state.threads.find(t => t.id === thread.id)?.title).toBe(
        JSON.parse(before.toString()).threads[0].title,
    );
    expect(sent).toHaveLength(1);
});

test('123 + 5: transitive recheck skips an old green middle row but still waits for the new repair; no 129th row', () => {
    const { s, project, island } = local();
    const { task, history, latest, logs } = flowP0({ project, island });
    const old = history[1],
        middle = history[55],
        end = history[110];
    middle.dependsOn = [old.key];
    end.dependsOn = [middle.key];
    old.permission = 'full';
    task.assignments = history;
    expect(history).toHaveLength(123);
    const selection = {
        fix: [old.id, ...history.slice(2, 5).map(a => a.id)],
        recheck: [end.id],
        reason: 'Recheck',
        version: reworkVersion(task),
    };
    const before = structuredClone(history);
    const next = reworkRows(task, selection, 'en')!;
    expect(next).toHaveLength(5);
    expect(next[0].row.permission).toBe('ask');
    expect(next[4].row.dependsOn).toEqual([middle.key, next[0].row.key]);
    expect(next[4].row.brief).toContain(current(end)!.id);
    expect(history).toEqual(before);
    task.assignments = [...history, ...latest];
    expect(boardCapacity(task, 1).fits).toBe(false);
    expect(
        reworkRows(task, { ...selection, fix: [old.id], recheck: [], version: reworkVersion(task) }, 'en'),
    ).toBeUndefined();
    const snap = s.snapshot();
    snap.logs = logs;
    snap.state.tasks = [task];
    const reply = () => assignmentBoard(snap, task, Date.now()).works.get(old.id)?.reply;
    expect(reply()).toBe(flowMarker(old.key));
    logs[current(old)!.thread][0].data.attempt = current(end)!.id;
    expect(reply()).toBe('');
});

test('Qoder initial selection, explicit model switch, effort evidence and foreign account stay separate', () => {
    const preset = agentFor('qoder')!;
    expect(preset).toMatchObject({ kind: 'acp', bin: 'qoder', args: ['--acp'] });
    const i: Island = {
        ...defaults().islands[0],
        provider: 'acp',
        preset: 'qoder',
        args: preset.args,
        model: '',
        effort: 'high',
    };
    const acp = new AcpConfig(i);
    const model = (currentValue: string) => ({
        id: 'model',
        currentValue,
        options: [{ value: 'plain' }, { value: 'think' }],
    });
    const effort = {
        id: 'thought_level',
        currentValue: 'low',
        options: [{ value: 'low' }, { value: 'high' }],
    };
    acp.update({ configOptions: [model('think'), effort] });
    expect(acp.selection()).toEqual({ name: 'think', effort: 'low' });
    const list = acp.catalog().models;
    expect(islandOptions(i, [], list).effort).toBe('high');
    expect(planChoices(i, list, '').efforts).toEqual(['low', 'high']);
    const noDefault = list.map(m => ({ ...m, default: false }));
    expect(planChoices(i, noDefault, '').efforts).toEqual([]);
    expect(islandOptions(i, [], noDefault).effort).toBe('');
    const choose = () =>
        validOptions(
            { model: 'think', effort: 'high', permission: 'ask' },
            i.provider,
            i.preset,
            acp.catalog().models,
        );
    expect(choose).not.toThrow();
    acp.update({ configOptions: [model('plain')] });
    expect(acp.selection()).toEqual({ name: 'plain' });
    expect(acp.catalog().defaults.model).toBe('think');
    expect(planChoices(i, acp.catalog().models, 'plain').efforts).toEqual([]);
    acp.update({ configOptions: [model('think')] });
    expect(choose).toThrow();
    expect(acp.selection()).toEqual({ name: 'think' });
    expect(
        quotaForIsland(i, normalizeQuota(i.id, 'codex-read', { ordinaryUsageAllowed: true })),
    ).toBeUndefined();
});

test('same island: wrong source, future reset, expired reset, failure and fresh zero', () => {
    const i = defaults().islands[0],
        reset = Math.ceil(Date.now() / 1000) + 60;
    const read = (usedPercent: number) =>
        normalizeQuota(i.id, 'codex-read', {
            rateLimits: { primary: { usedPercent, resetsAt: reset, windowDurationMins: 300 } },
        });
    const q = read(98);
    expect(quotaForIsland(i, { ...q, source: 'claude-event' })).toBeUndefined();
    const known = quotaForIsland(i, q);
    expect(quotaMeter(known, '', reset * 1000 - 1).limits.usedPct).toBe(98);
    expect(quotaMeter(known, '', reset * 1000).limits.usedPct).toBeUndefined();
    expect(quotaMeter(quotaForIsland(i, { ...q, error: 'offline' })).limits.usedPct).toBeUndefined();
    expect(quotaMeter(quotaForIsland(i, read(0))).limits.usedPct).toBe(0);
});

test('reopening from disk after an image then a text turn preserves history but not an old result badge', async () => {
    const { s, open, sent, island, project } = local();
    const thread = s.thread(s.create(project, island));
    for (const text of ['![image](output.png)', 'No image']) {
        await s.interactive(thread.id, 'Check', thread.options);
        const r = sent.at(-1)!;
        r.n.emit('message.done', { role: 'assistant', id: r.localTurn, text });
        r.n.end('completed');
        await vi.waitFor(() => expect(s.active.has(thread.id)).toBe(false));
        if (sent.length === 1)
            expect(threadResult(s.snapshot(), thread)?.source).toMatchObject({ path: 'output.png' });
    }
    const boot = open();
    const snap = boot.snapshot();
    expect(
        snap.logs[thread.id]
            .filter(e => e.kind === 'message.done' && e.data.role === 'assistant')
            .map(e => e.data.text),
    ).toEqual(['![image](output.png)', 'No image']);
    expect(threadResult(snap, boot.thread(thread.id))).toBeUndefined();
    expect(sent).toHaveLength(2);
});

test('four OpenCode child mutations in sequence cannot poison the next parent update or clear', () => {
    const events: Event[] = [];
    const n = new Normalizer(
        (kind, data) =>
            events.push({ threadId: 'w', turnId: 't', kind, data, seq: events.length + 1, at: 1 }),
        'i',
    );
    const turn = new AcpTurn(n);
    const main = { content: 'Main', status: 'in_progress' },
        entries = [{ content: 'Child', status: 'completed' }];
    const plan = (entries: object[]) => ({ sessionUpdate: 'plan', entries });
    turn.update(plan([main]));
    const progress = () => todoProgress(structuredClone(events), 'w', 't');
    expect(progress()?.current).toBe('Main');
    const before = structuredClone(events);
    for (const frame of [
        plan(entries),
        plan([]),
        ...['tool_call', 'tool_call_update'].map(sessionUpdate => ({
            sessionUpdate,
            title: 'todo_write',
            toolCallId: 'child',
            rawInput: { todos: entries },
        })),
    ]) {
        turn.update({ ...frame, _meta: { 'opencode/child-session': {} } });
        expect(events).toEqual(before);
        expect(progress()?.current).toBe('Main');
    }
    turn.update(plan([{ ...main, status: 'completed' }]));
    expect(progress()?.done).toBe(1);
    turn.update(plan([]));
    expect(progress()).toBeUndefined();
});

const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle') as {
    PNG: { sync: { read: (b: Buffer) => { width: number; height: number; data: Buffer } } };
};
const core = manifest.characters.filter(c => c.group === 'core');
test.each(core)('core $key: actual anchor, portrait and 16 main-sheet foot lines', actor => {
    const folder = 'src/renderer/assets/island/';
    const meta = JSON.parse(fs.readFileSync(folder + actor.meta, 'utf8'));
    const ref = approved.find(r => r.key === actor.key)!;
    expect(meta.anchor).toEqual(ref.images[0].anchor);
    expect(actor.anchor).toEqual(meta.anchor);
    expect(manifest.faceCenters[actor.key as keyof typeof manifest.faceCenters]).toEqual(ref.faceCenter);
    const { width, height, data } = PNG.sync.read(fs.readFileSync(folder + actor.sheet));
    expect([width, height]).toEqual([192, 192]);
    const bottoms: number[] = [];
    for (let cell = 0; cell < 16; cell++) {
        const offset = 4 * ((cell % 4) * 48 + Math.floor(cell / 4) * 48 * width);
        const solid = (x: number, y: number) => data[offset + 4 * (y * width + x) + 3] !== 0;
        const rim = new Set<number>();
        let top = 48,
            bottom = -1;
        for (let y = 0; y < 48; y++)
            for (let x = 0; x < 48; x++)
                if (solid(x, y)) {
                    top = Math.min(top, y);
                    bottom = y;
                    if (!solid(x - 1, y) || !solid(x + 1, y) || !solid(x, y - 1) || !solid(x, y + 1))
                        rim.add(data.readUInt32BE(offset + 4 * (y * width + x)));
                }
        if (oldArt(actor.key)) expect(rim.size).toBeGreaterThan(1);
        else expect(rim.size).toBe(1);
        if (cell === 0) expect(bottom - top + 1).toBe(actor.figureHeight);
        bottoms.push(bottom);
    }
    expect(bottoms).toEqual([...Array(15).fill(46), oldArt(actor.key) ? 46 : 45]);
});
