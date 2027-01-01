import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Acp } from '../../src/main/providers/acp';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { callTaskTool } from '../../src/main/task-tools';
import { threadResult } from '../../src/renderer/media/arrivals';
import { stageSummaryView } from '../../src/renderer/round-view';
import { planInput, planReview } from '../../src/shared/task-plan-blocks';
import { editorRows } from '../../src/shared/task-plan-diff';
import { current, fresh } from '../../src/shared/tasks';
import { todoProgress } from '../../src/shared/todos';
import type { Event } from '../../src/shared/types';
import { flowMarker, flowP0 } from '../fixtures/flow-p0';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function sandbox() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/150-r2-q-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const sends: Run[] = [];
    for (const adapter of [Codex, Claude, Acp]) {
        vi.spyOn(adapter.prototype, 'send').mockImplementation(async run => {
            run.beforePrompt?.();
            sends.push(run);
            if (run.thread.role !== 'coordinator') run.accepted?.();
        });
    }
    const open = () => {
        service?.close();
        const db = new Store(root);
        db.settings.checkpoints.enabled = false;
        return (service = new Service(db, () => {}));
    };
    const s = open();
    return {
        s,
        sends,
        open,
        project: s.project(root),
        disk: () => readFileSync(path.join(root, 'state.json')),
    };
}

test('automatic mixed dispatch, one five-row report and uncertain restart', async () => {
    const { s, sends, open, project } = sandbox();
    const settings = structuredClone(s.db.settings);
    const [first, second] = settings.islands;
    second.defaultPermission = 'full';
    s.settings(settings);
    s.models[first.id] = [
        { model: 'shared', efforts: ['high'], default: true, fastTier: 'priority' },
        { model: 'basic', efforts: ['low'], default: false },
    ];
    s.models[second.id] = [{ model: 'shared', efforts: ['low'], default: true }];
    const co = s.thread(s.create(project, first.id));
    const task = uuid();
    Object.assign(co, { task, role: 'coordinator' });
    const { task: t, history, latest, logs } = flowP0({ task, project, island: first.id, thread: co.id });
    t.assignments = history;
    t.autoDispatch = t.codexFast = true;
    s.db.state.tasks.push(t);
    for (const a of history) {
        const id = current(a)!.thread;
        s.db.logs[id] = logs[id];
    }
    const batch = latest.map(planInput);
    const options = [
        [first.id, 'basic', 'low', 'read'],
        [second.id, 'shared', 'low', 'ask'],
        [first.id, 'shared', 'high', 'full'],
        [second.id, 'shared', 'low', 'read'],
        [first.id, 'shared', 'high', 'ask'],
    ] as const;
    options.forEach(([island, model, effort, permission], i) => {
        Object.assign(batch[i], { island, model, effort, permission, writeScope: ['src/' + i + '.ts'] });
    });
    batch[4].dependsOn = batch.slice(0, 4).map(a => a.key);
    callTaskTool(s, co, 'round', 'append_task_round', {
        task,
        revision: t.planRevision ?? 0,
        requestId: uuid(),
        assignments: batch,
        preview: false,
    });
    const approve = (full: string[]) =>
        s.tasks.command({
            op: 'confirmPlan',
            task,
            phase: 'active',
            revision: t.planRevision ?? 0,
            full,
            configReview: planReview(s.snapshot(), t, editorRows(t)),
        });
    expect(() => approve([])).toThrow();
    expect(sends).toHaveLength(0);
    expect(t.assignments).toHaveLength(123);
    approve([batch[2].key]);
    for (const [i, [island, model, effort, permission]] of options.entries()) {
        await vi.waitFor(() => expect(sends.length).toBeGreaterThan(i));
        expect(sends.length - i).toBeLessThanOrEqual(2);
        const row = t.assignments[123 + i];
        const run = sends[i];
        expect(run.thread.id).toBe(current(row)!.thread);
        expect(run.island.id).toBe(island);
        expect(run.options).toMatchObject({ model, effort, permission });
        expect(run.options.fast).toBeFalsy();
        expect(!!run.preferFast).toBe(island === first.id);
        run.n.emit('message.done', { role: 'assistant', id: row.key, text: flowMarker(row.key) });
        run.n.end('completed');
    }
    const focus = stageSummaryView(t).focus;
    expect(focus).toMatchObject({ total: 5, done: 4 });
    expect(sends).toHaveLength(5);
    s.tasks.command({ op: 'action', task, assignment: focus.assignments[4].id, action: 'pass' });
    await vi.waitFor(() => expect(sends).toHaveLength(6));
    const report = sends[5];
    expect(report.thread.id).toBe(co.id);
    expect([...report.text.matchAll(/^### (\S+) /gm)].map(m => m[1])).toEqual(batch.map(a => a.key));
    expect(report.text.match(/REPLY\[\w+\]/g)).toEqual(batch.map(a => flowMarker(a.key)));
    for (let i = 0; i < 2; i++) {
        const resumed = open();
        const board = resumed.tasks.task(task);
        resumed.tasks.advance(board);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(board.assignments).toHaveLength(128);
        expect(board.assignments.every(a => a.attempts.length === 1)).toBe(true);
        expect(resumed.deliveries.rows.filter(r => r.kind === 'report').map(r => r.state)).toEqual([
            'uncertain',
        ]);
        expect(sends).toHaveLength(6);
    }
});

test('128 + 1 via the active coordinator: both formal MCP endpoints reject without mutation', async () => {
    const { s, project, sends, disk } = sandbox();
    const first = s.db.settings.islands[0];
    const options = { model: 'one', effort: 'high', permission: 'ask' as const };
    s.models[first.id] = [{ model: 'one', default: true, efforts: ['high'] }];
    const co = s.create(project, first.id, options);
    const task = s.tasks.command({
        op: 'fromThread',
        thread: co,
        through: 0,
        title: 'Capacity',
        goal: 'Check',
    }) as string;
    const t = s.tasks.task(task);
    const row = (key: string) => ({
        ...fresh(first.id, key),
        ...options,
        gate: 'review' as const,
        title: key,
        brief: 'Review',
        budget: 3000,
        writeScope: ['src/' + key + '.ts'],
    });
    t.autoDispatch = t.reportToCoordinator = false;
    t.draft = { assignments: Array.from({ length: 128 }, (_, i) => row('R' + i)) };
    s.tasks.command({ op: 'approve', task });
    await s.interactive(co, 'Check', options);
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0].thread.id).toBe(co);
    const ep = (await sends[0].getMcp!())!;
    const before = disk();
    for (const name of ['task_round_preview', 'execute_task_round']) {
        const args = {
            task,
            revision: t.planRevision ?? 0,
            requestId: uuid(),
            assignments: [row('Extra')],
            ...(name === 'execute_task_round' && { token: uuid() }),
        };
        const res = await fetch(ep.url, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + ep.token },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'coopland_' + name, arguments: args },
            }),
        });
        expect((await res.json()).result).toEqual({
            isError: true,
            content: [{ type: 'text', text: 'row_limit' }],
        });
        expect(disk().equals(before)).toBe(true);
        expect(t.assignments).toHaveLength(128);
        expect(t.toolPlan).toBeUndefined();
    }

    expect(sends).toHaveLength(1);
});

const child = { _meta: { 'opencode/child-session': {} } };
const entries = [{ content: 'Child', status: 'completed' }];
test.each([
    { sessionUpdate: 'plan', entries },
    { sessionUpdate: 'plan', entries: [] },
    { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p', entries } },
    { sessionUpdate: 'tool_call', title: 'todo_write', toolCallId: 'b', rawInput: { todos: entries } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'b', rawInput: { todos: entries } },
    { sessionUpdate: 'tool_call', title: 'todo_write', toolCallId: 'a', rawInput: { todos: entries } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'a', rawInput: { todos: entries } },
])('OpenCode child frame %# ($sessionUpdate) must not replace the parent checklist', update => {
    const events: Event[] = [];
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, threadId: 'w', turnId: 't', seq: events.length + 1, at: 1 });
    }, 'island');
    const acp = new AcpTurn(n);
    const main = [{ content: 'Main', status: 'in_progress' }];
    acp.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'a',
        title: 'todo_write',
        rawInput: { todos: main },
    });
    acp.update({ sessionUpdate: 'plan', entries: main });
    const progress = () => todoProgress(events, 'w', 't')?.todos.map(item => item.text);
    expect(progress()).toEqual(['Main']);
    acp.update({ ...child, ...update });
    expect(progress()).toEqual(['Main']);
});

test('sidebar image indicator must expire on a later completed text-only turn without losing history', () => {
    const { s, project } = sandbox();
    const id = s.create(project, s.db.settings.islands[0].id);
    const thread = s.thread(id);
    const snapshot = s.snapshot();
    const log = (snapshot.logs[id] = [] as Event[]);
    const add = (turnId: string, kind: Event['kind'], data: Event['data']) => {
        const seq = log.length + 1;
        log.push({ threadId: id, turnId, kind, data, seq, at: seq });
    };
    for (const [turn, text] of [
        ['first', '![preview](result.png)'],
        ['next', 'Text only'],
    ]) {
        add(turn, 'turn.started', {});
        add(turn, 'message.done', { role: 'assistant', id: turn, text });
        add(turn, 'turn.ended', { status: 'completed' });
        if (turn === 'first')
            expect(threadResult(snapshot, thread)?.source).toMatchObject({ path: 'result.png' });
    }
    expect(log.filter(e => e.kind === 'message.done')).toHaveLength(2);
    expect(threadResult(structuredClone(snapshot), thread)).toBeUndefined();
});
