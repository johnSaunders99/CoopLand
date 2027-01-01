import { taskCatalog, acpEffort } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { McpServer } from '../../src/main/collab-mcp';
import { Acp } from '../../src/main/providers/acp';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { callTaskTool } from '../../src/main/task-tools';
import { stageSummaryView } from '../../src/renderer/round-view';
import { continuationPreview } from '../../src/renderer/task-page';
import { boardCapacity } from '../../src/shared/task-flow';
import { planInput, planReview, planConfig } from '../../src/shared/task-plan-blocks';
import { editorRows } from '../../src/shared/task-plan-diff';
import { current, fresh, status } from '../../src/shared/tasks';
import { flowMarker, flowNote, flowP0 } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) if (!s.closing) s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function sandbox() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/150-integration-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const runs: Run[] = [];
    const send = async (r: Run) => {
        r.beforePrompt?.();
        // Leave the report unacknowledged to exercise uncertain delivery on reopen.
        if (r.thread.role !== 'coordinator') r.accepted?.();
        runs.push(r);
    };
    for (const adapter of [Codex, Claude, Acp]) vi.spyOn(adapter.prototype, 'send').mockImplementation(send);
    function open() {
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        const s = new Service(db, () => {});
        taskCatalog(s);
        services.push(s);
        return s;
    }
    const s = open();
    return { s, runs, open, project: s.project(root) };
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('formal round errors expose the capacity code but not the draft details or unrelated errors', async () => {
    const details = 'row_limit: ' + JSON.stringify(boardCapacity(flowP0().task, 1));
    const server = new McpServer(
        () => [],
        async (_, _name, args) => {
            throw Error(args.requestId === 'overflow' ? details : 'grant_required: internal detail');
        },
    );
    try {
        const { url, token } = await server.endpoint(uuid());
        const call = async (name: string, requestId = 'overflow') => {
            const args = {
                task: uuid(),
                requestId,
                ...(name !== 'task_receipt' && {
                    revision: 1,
                    assignments: [{ ...fresh(uuid()), title: 'Check', brief: 'Check capacity' }],
                }),
                ...(name === 'execute_task_round' && { token: uuid() }),
            };
            const response = await fetch(url, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + token },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'coopland_' + name, arguments: args },
                }),
            });
            return (await response.json()).result;
        };
        const rejected = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });
        expect(await call('task_round_preview')).toEqual(rejected('row_limit'));
        expect(await call('execute_task_round')).toEqual(rejected('row_limit'));
        expect(await call('task_receipt')).toEqual(rejected('operation_rejected'));
        expect(await call('task_round_preview', 'unrelated')).toEqual(rejected('operation_rejected'));
    } finally {
        server.close();
    }
});

test('123 + 5: the approved mixed batch, saved stage and single delivered summary agree', async () => {
    const { s, project, runs, open } = sandbox();
    const settings = structuredClone(s.db.settings);
    const [codex, claude] = settings.islands;
    claude.defaultPermission = 'full';
    const acp = uuid();
    settings.islands.push({
        ...claude,
        id: acp,
        name: 'Fixture ACP',
        provider: 'acp',
        preset: 'antigravity',
        args: ['acp'],
        defaultPermission: undefined,
        defaultMode: 'turbo',
    });
    s.settings(settings);
    const common = { default: true, efforts: ['high'] };
    s.models[codex.id] = [
        { ...common, model: 'quick', fastTier: 'priority' },
        { ...common, model: 'standard', default: false },
    ];
    s.models[claude.id] = [{ ...common, model: 'quick', fastTier: 'priority' }];
    s.models[acp] = [{ ...common, model: 'agent', capabilities: acpEffort }];
    expect(s.thread(s.create(project, acp)).options.permission).toBe('full');
    const co = s.thread(s.create(project, codex.id));
    const task = uuid();
    Object.assign(co, { task, role: 'coordinator' });
    const { task: t, history, latest, logs } = flowP0({ task, project, island: codex.id, thread: co.id });
    t.assignments = history;
    t.codexFast = true;
    s.db.state.tasks.push(t);
    for (const a of history) {
        const thread = current(a)!.thread;
        s.db.logs[thread] = logs[thread];
    }
    const batch = latest.map(planInput);
    Object.assign(batch[0], { model: 'quick', permission: 'read' });
    Object.assign(batch[1], { model: 'standard', permission: 'full' });
    Object.assign(batch[2], { island: claude.id, model: 'quick' });
    Object.assign(batch[3], { island: acp, model: 'agent', permission: 'full' });
    batch[4].dependsOn = batch.slice(0, 4).map(a => a.key);
    const append = (preview: boolean) =>
        callTaskTool(s, co, 'proposal', 'append_task_round', {
            task,
            revision: t.planRevision ?? 0,
            assignments: batch,
            requestId: 'final-batch',
            preview,
        });
    expect(append(true)).toMatchObject({ capacity: { remaining: 5, fits: true }, dispatched: false });
    append(false);
    const approve = (full: string[]) =>
        s.tasks.command({
            op: 'confirmPlan',
            task,
            phase: 'active',
            revision: t.planRevision ?? 0,
            full,
            configReview: planReview(s.snapshot(), t, editorRows(t)),
        });
    expect(() => approve(['N002'])).toThrow();
    expect(t.assignments).toHaveLength(123);
    approve(['N002', 'N004']);
    expect(boardCapacity(t, 1)).toMatchObject({ used: 128, remaining: 0, fits: false });
    expect(runs).toHaveLength(0);
    const rows = t.assignments.slice(123);
    expect(rows.map(a => planConfig(s.snapshot(), t, a).fast)).toEqual([true, false, false, false, true]);
    expect(rows.map(a => a.gate)).toEqual(['auto', 'auto', 'auto', 'auto', 'review']);
    for (const [i, a] of rows.entries()) {
        const thread = s.tasks.launch(t, a, 'dispatch');
        await flush();
        const run = runs[i];
        expect(run.thread.id).toBe(thread);
        expect(run.island.id).toBe(batch[i].island);
        expect(run.options).toMatchObject({ permission: batch[i].permission, effort: 'high' });
        expect(run.options.fast).toBeFalsy();
        // 1.5.0 forwards intent on all Codex rows. The adapter checks its own catalog.
        expect(!!run.preferFast).toBe(i === 0 || i === 1 || i === 4);
        const model = s.models[run.island.id].find(m =>
            run.options.model ? m.model === run.options.model : m.default,
        );
        expect(!!(run.preferFast && model?.fastTier)).toBe(i === 0 || i === 4);
        run.n.emit('message.done', { role: 'assistant', id: a.key, text: flowMarker(a.key) });
        run.n.end('completed');
        await flush();
    }
    expect(runs).toHaveLength(5);
    expect(stageSummaryView(t).focus).toMatchObject({ round: 8, done: 4, total: 5 });
    s.close();

    // The five replies and review version must come from disk, not the fixture.
    const resumed = open();
    const saved = resumed.tasks.task(task);
    const stage = stageSummaryView(saved);
    expect(stage.focus).toMatchObject({ round: 8, done: 4, total: 5 });
    const keys = stage.focus.assignments.map(a => a.key);
    expect(keys).toEqual(batch.map(a => a.key));
    expect(stageSummaryView(saved, 1).focus.total).toBe(18);
    const last = stage.focus.assignments[4];
    expect(status(saved, last)).toBe('review');
    resumed.tasks.advance(saved);
    expect(runs).toHaveLength(5);
    resumed.tasks.command({ op: 'action', task, assignment: last.id, action: 'pass' });
    await vi.waitFor(() => expect(runs).toHaveLength(6));
    const report = runs[5];
    expect(report.thread.id).toBe(co.id);
    expect([...report.text.matchAll(/^### (\S+) /gm)].map(m => m[1])).toEqual(keys);
    expect(report.text.match(/REPLY\[\w+\]/g)).toEqual(keys.map(flowMarker));
    expect(report.text).toContain(flowNote);
    expect(stageSummaryView(saved).focus.done).toBe(5);
    resumed.close();
    const again = open();
    const board = again.tasks.task(task);
    again.tasks.advance(board);
    await flush();
    expect(again.deliveries.rows.filter(r => r.kind === 'report').map(r => r.state)).toEqual(['uncertain']);
    expect(continuationPreview(board, again.snapshot()).receipts).toContainEqual(
        expect.objectContaining({ pending: true }),
    );
    expect(board.assignments.every(a => a.attempts.length === 1)).toBe(true);
    expect(runs).toHaveLength(6);
});

test.each([true, false])(
    'login recovery respects an active writer: overlapping paths = %s',
    async overlap => {
        const { s, project, runs } = sandbox();
        const [other, island] = s.db.settings.islands;
        const task = s.tasks.command({ op: 'create', project, title: 'Recovery', goal: 'Resume' }) as string;
        const t = s.tasks.task(task);
        t.reportToCoordinator = false;
        t.draft = {
            assignments: [
                { ...fresh(island.id, 'A'), title: 'A', brief: 'Resume', writeScope: ['src/a.ts'] },
                {
                    ...fresh(other.id, 'B'),
                    title: 'B',
                    brief: 'Write',
                    writeScope: [overlap ? 'src/' : 'src/b.ts'],
                },
            ],
        };
        s.tasks.command({ op: 'approve', task });
        await flush();
        expect(runs).toHaveLength(2);
        const [a, b] = t.assignments;
        runs[0].thread.remote = uuid();
        runs[0].n.emit('message.delta', { role: 'assistant', id: 'part', text: 'partial' });
        runs[0].n.end('failed', '401 Authentication required', 'auth');
        await flush();
        const recovery = s.tasks.recovery;
        const preview = () => recovery.preview({ island: island.id });
        if (overlap) {
            expect(preview().rows).toMatchObject([{ assignment: a.id, blocked: 'busy' }]);
            expect(runs).toHaveLength(2);
            runs[1].n.end('completed');
            await flush();
        }
        const plan = preview();
        expect(plan.rows.map(r => r.action)).toEqual(['continue']);
        expect(recovery.confirm({ token: plan.token, confirmed: true })).toEqual([a.id]);
        s.tasks.advance(t);
        await flush();
        expect(runs).toHaveLength(3);
        expect(runs[2].thread.id).toBe(runs[0].thread.id);
        expect(b.attempts).toHaveLength(1);
    },
);
