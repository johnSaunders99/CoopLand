import { writeFixture } from '../fixtures/write-fixture';
import { taskCatalog } from '../fixtures/effort-catalog';
import { afterEach, expect, test, vi } from 'vitest';
import * as transport from '../../src/main/chat-cli';
import * as chat from '../../src/main/group-chat';
import * as taskPage from '../../src/renderer/task-page';
import * as draft from '../../src/renderer/task-draft';
import * as cards from '../../src/renderer/task-cards';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import * as engine from '../../src/main/task-engine';
import * as plans from '../../src/main/task-plans';
import * as reviews from '../../src/main/task-reviews';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { currentDecision, fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';
import { approval, type Run } from '../../src/main/providers/types';

test('tea, summaries and the ACP council keep the same discussion transport as chat', () => {
    for (const key of [
        'chatArgs',
        'chatEffort',
        'chatEnv',
        'codexMcpNames',
        'runChat',
        'runCodexChat',
        'runAcpChat',
    ] as const) {
        expect(chat[key], key).toBe(transport[key]);
    }
    // Group-only cost settings must not opt the other callers into a different effort.
    expect(chat.chatEffort(['off', 'low'])).toBe('low');
    expect(transport.budgetEffort(['off', 'low'])).toBe('off');
});

test('the board, chat and standalone editors use the same task views', () => {
    expect(taskPage.NewTask).toBe(draft.NewTask);
    expect(taskPage.AssignmentEditor).toBe(draft.AssignmentEditor);
    expect(taskPage.Inspection).toBe(cards.Inspection);
    expect(taskPage.UsageLines).toBe(cards.UsageLines);
    expect(taskPage.UsageDetails).toBe(cards.UsageDetails);
});

// Check executable edges, not comments, formatting or type-only references.
const edges = new Map<string, string[]>();
function dependencies(file: string) {
    const cached = edges.get(file);
    if (cached) return cached;
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        fileName: file,
        compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
        },
    });
    const imports = ts
        .preProcessFile(outputText, true, true)
        .importedFiles.map(({ fileName }) =>
            fileName.startsWith('.')
                ? path.posix.join(path.posix.dirname(file), fileName).replace(/\.[jt]sx?$/, '')
                : fileName,
        );
    edges.set(file, imports);
    return imports;
}

test.each([
    ['main/group-chat.ts', ['chat-cli']],
    ['renderer/task-page.tsx', ['task-draft', 'task-cards']],
    ['renderer/main.tsx', ['Sidebar', 'ChatWorkspace']],
    ['main/task-engine.ts', ['task-plans', 'task-reviews']],
    ['main/service.ts', ['command-permissions', 'turn-dispatch']],
] as const)('%s owns the entry point; its helpers never load it back', (file, helpers) => {
    const entry = 'src/' + file;
    const imports = dependencies(entry);
    for (const name of helpers) {
        const module = path.posix.join(path.posix.dirname(entry), name);
        expect(imports, name).toContain(module);
        const deps = dependencies(module + path.extname(entry));
        expect(deps, name).not.toContain(entry.replace(/\.tsx?$/, ''));
        expect(deps, name).not.toContain('electron');
        expect(deps, name).not.toContain('src/main/service');
        if (file.startsWith('renderer/'))
            expect(
                deps.filter(id => /^(node:|src\/main\/|react-dom\/client$)/.test(id)),
                name,
            ).toEqual([]);
    }
});

test('only group orchestration handles chat storage, and only the transport launches the CLI', () => {
    const cli = dependencies('src/main/chat-cli.ts');
    expect(cli).toContain('node:child_process');
    expect(cli).not.toContain('src/main/store');
    expect(dependencies('src/main/group-chat.ts')).not.toContain('node:child_process');
});

test('task entry points still share path checks, replay and the collaboration draft helpers', () => {
    expect(engine.coordinatorAccess).toBe(plans.coordinatorAccess);
    expect(engine.inspectFile).toBe(reviews.inspectFile);
    expect(engine.replies).toBe(reviews.replies);
    for (const file of ['task-plans', 'task-reviews']) {
        expect(dependencies('src/main/' + file + '.ts')).toContain('src/main/task-drafts');
    }
});

let opened: Service | undefined;
function setup() {
    const root = tempDir(path.resolve('.cache/test/boundaries-'));
    const dir = path.join(root, 'project');
    fs.mkdirSync(dir);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    opened = new Service(db, () => {});
    return { s: opened, dir, project: opened.project(dir), island: db.settings.islands[0].id };
}
afterEach(() => {
    opened?.close();
    opened = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test('the service, planner and review guard follow the same assignment across approval and file changes', () => {
    const { s, dir, project, island } = setup();
    taskCatalog(s);
    const task = s.taskCommand({ op: 'create', project, title: 'Board', goal: 'Review' }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = false;
    const assignment = {
        ...fresh(island, 'A'),
        title: 'Review',
        brief: 'Inspect',
        gate: 'review' as const,
        permission: 'ask' as const,
        deliverables: ['report.md'],
    };
    s.taskCommand({ op: 'draft', task, assignments: [assignment] });
    const confirm = {
        op: 'confirmPlan' as const,
        task,
        phase: 'draft' as const,
        revision: t.planRevision!,
        full: [],
    };
    expect(() => s.taskCommand({ ...confirm, revision: confirm.revision - 1 })).toThrow();
    expect(t.phase).toBe('draft');
    s.taskCommand(confirm);
    const [a] = t.assignments;
    expect(s.tasks.assignment(s.tasks.task(task), a.id)).toBe(a);
    const file = path.join(dir, 'report.md');
    fs.writeFileSync(file, 'ready');
    a.attempts.push({
        id: 'attempt',
        n: 1,
        thread: 'worker',
        kind: 'dispatch',
        startedAt: 1,
        turns: ['turn'],
        status: 'completed',
    });
    s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass', message: 'Checked' });
    expect(currentDecision(a)?.note).toBe('Checked');
    const guard = s.tasks.guardReviews(t);
    expect(guard).toBeTypeOf('function');
    guard!();
    writeFixture(file, 'updated content');
    expect(guard).toThrow();
    expect(currentDecision(a)).toBeUndefined();
});

test('classification and dispatch live behind the service, not in each other', () => {
    const service = dependencies('src/main/service.ts');
    const permissions = dependencies('src/main/command-permissions.ts');
    const dispatch = dependencies('src/main/turn-dispatch.ts');
    expect(permissions).toContain('src/shared/approval-class');
    expect(dispatch).toContain('src/main/providers/normalize');
    expect(permissions).not.toContain('src/main/turn-dispatch');
    expect(dispatch).not.toContain('src/shared/approval-class');
    expect(service).not.toContain('src/shared/approval-class');
    expect(service).not.toContain('src/main/providers/normalize');
});

test('a dispatched worker observes live grants, revocation and turn-specific stop through Service', async () => {
    const { s, project, island } = setup();
    const parent = s.thread(s.create(project, island));
    const id = s.createWorker(
        parent,
        island,
        { ...parent.options, permission: 'ask' },
        'Worker',
        'parent-turn',
    );
    const child = s.thread(id);
    const send = vi.fn(async (run: Run) => {
        run.beforePrompt?.();
        run.accepted?.();
    });
    const stop = vi.fn(async (run: Run) => {
        run.n.end('interrupted');
    });
    s.pool.set(s.key(child), { send, stop, close() {} });
    const turn = s.send(id, 'Inspect', child.options, 'worker');
    const run = s.active.get(id)!;
    expect(run.localTurn).toBe(turn);
    expect(send.mock.calls[0][0]).toBe(run);
    const ordinary = { command: 'echo ready' };
    expect(run.autoAllow!(ordinary)).toBe(false);
    expect(() => s.allowCommands(id, 'expired')).toThrow();
    expect(child.allowCommands).toBeUndefined();
    const resolve = vi.fn();
    approval(run, 'pending', 'Echo', '', resolve, false, undefined, undefined, {}, ordinary);
    s.allowCommands(id, 'pending');
    expect(resolve).toHaveBeenCalledWith('allow');
    expect(run.autoAllow!(ordinary)).toBe(true);
    expect(run.autoAllow!({ ...ordinary, cwd: path.dirname(run.cwd) })).toBe(false);
    expect(s.autoAllow(parent, ordinary)).toBe(false);
    s.stopWorkerCommands(id);
    expect(run.autoAllow!(ordinary)).toBe(false);

    await expect(s.stopTurn(id, 'old-turn')).rejects.toThrow();
    expect(stop).not.toHaveBeenCalled();
    await s.stopTurn(id, turn);
    expect(stop.mock.calls[0][0]).toBe(run);
    expect(s.active.has(id)).toBe(false);
});

test('an automatic continuation uses the previous after-point as its before-point without sending twice', async () => {
    const { s, project } = setup();
    const island = s.db.settings.islands.find(i => i.provider === 'claude')!;
    const t = s.thread(s.create(project, island.id));
    s.db.settings.checkpoints.enabled = true;
    const capture = vi.spyOn(s.checkpoints, 'capture').mockImplementation(async (_t, turn, phase) => ({
        phase,
        commit: turn + ':' + phase,
        ms: 2,
    }));
    const send = vi.fn(async (run: Run) => run.beforePrompt?.());
    s.pool.set(s.key(t), { send, async stop() {}, close() {} });
    const first = s.send(t.id, 'First', t.options);
    const previous = s.active.get(t.id)!;
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    previous.n.end('completed');
    const next = s.hooks.auto!(previous);
    const point = await previous.afterPoint!;
    expect(next.backgroundAuto).toBe(true);
    expect(s.active.get(t.id)).toBe(next);
    expect(
        s.db.logs[t.id].find(e => e.turnId === next.localTurn && e.kind === 'checkpoint')?.data,
    ).toMatchObject({
        phase: 'before',
        commit: first + ':after',
        sourceAt: point.at,
        ms: 0,
    });
    next.n.end('completed');
    await next.afterPoint;
    expect(send).toHaveBeenCalledOnce();
    expect(capture.mock.calls.map(([, turn, phase]) => [turn, phase])).toEqual([
        [first, 'before'],
        [first, 'after'],
        [next.localTurn, 'after'],
    ]);
});
