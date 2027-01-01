import { randomUUID } from 'node:crypto';
import { act, type ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { Store } from '../../src/main/store';
import { tr } from '../../src/shared/i18n';
import { fresh, type Assignment, type Task } from '../../src/shared/tasks';
import type { Snapshot, Thread, Update } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';
import { packSnapshot, unpackSnapshot } from '../../src/shared/log-memory';
import { panelCounts, panelWork } from '../../src/renderer/assignment-work';
import { view } from '../../src/renderer/view';
import { Host, click, mount, roots, stubHost } from '../fixtures/renderer-host';
import { tempDir } from '../fixtures/temp-dir';

let app: ReactElement;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
let s: Snapshot, receive: (u: Update) => void;
const api = {
    life: { read: async () => ({ affinity: {}, placements: {}, purchases: [], announcements: [] }) },
    tea: { read: async () => null, on: () => () => {} },
    snapshot: async () => s,
    watch: (f: typeof receive) => {
        receive = f;
        return () => {};
    },
    viewing: vi.fn(async () => {}),
    send: vi.fn(),
    resume: vi.fn(),
    task: vi.fn(),
    workAction: vi.fn(),
    files: async () => [],
    checkpoints: async () => ({}),
    storage: async () => ({}),
    group: { watch() {}, read: async () => ({ groups: [] }) },
    detect: async () => ({}),
    refreshModels: async () => {},
    islandExecutable: async () => '',
};
beforeAll(async () => {
    stubHost(api);
    await import('../../src/renderer/main');
});
const unmount = async () => act(() => roots.splice(0).forEach(r => r.unmount()));
afterEach(async () => {
    await unmount();
    for (const fn of [api.send, api.resume, api.task, api.workAction]) expect(fn).not.toHaveBeenCalled();
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

const snapshot = (db: Store): Snapshot =>
    unpackSnapshot(
        structuredClone(
            packSnapshot({
                settings: { ...db.settings, mode: 'agent', onboarded: true },
                state: db.state,
                logs: db.logs,
                work: db.work,
                models: {},
                inbox: [],
                minuteMs: 60000,
                waits: {},
            }),
        ),
    );
function setup(turn = 'main') {
    const db = new Store(tempDir('.cache/test/r5-work-'));
    const project = randomUUID();
    db.state.projects.push({ id: project, path: db.root, name: 'Project' });
    const parent: Thread = {
        id: randomUUID(),
        island: db.settings.islands[0].id,
        project,
        title: 'Parent',
        options: { model: '', effort: '', permission: 'ask' },
    };
    const child: Thread = {
        ...parent,
        id: randomUUID(),
        island: db.settings.islands[1].id,
        title: 'Remote',
        delegatedFrom: { thread: parent.id, turn, depth: 1 },
        workerAccess: 'ask',
    };
    const other = { ...parent, id: randomUUID(), title: 'Other' };
    db.state.threads.push(parent, child, other);
    db.save();
    db.add(parent.id, turn, 'turn.started', {});
    const native: WorkItem = {
        id: 'job',
        title: 'Native',
        type: 'subagent',
        turnId: turn,
        origin: 'spawn',
        status: 'running',
        startedAt: 1,
        background: true,
    };
    const worker = {
        ...native,
        id: child.id,
        worker: child.id,
        island: child.island,
        origin: child.id,
        title: child.title,
    };
    const job = (w: WorkItem) => db.add(parent.id, w.turnId, 'work.updated', w);
    const remote = (id: string, status?: string) =>
        db.add(child.id, id, status ? 'turn.ended' : 'turn.started', status ? { status } : {});
    return { db, turn, parent, child, other, native, worker, job, remote };
}
const detail = (page: Host) => page.id('panel-detail')!;
const overview = (page: Host) => page.find(n => n.attrs.class === 'work-overview');
const line = (page: Host, title: string) =>
    page.find(n => n.attrs.class === 'work-open' && n.attrs.title === title);
const go = async (t: Thread) => act(async () => receive({ navigate: { type: 'thread', id: t.id } }));

test('cross-island worker → parent → background completion → reload and reopen from closed; native steps stay local', async () => {
    const { db, turn, parent, child, other, job, worker, native, remote } = setup();
    job(worker);
    remote('child');
    job(native);
    db.add(parent.id, turn, 'tool.done', {
        id: 'read',
        parent: native.origin,
        title: 'Recorded read',
        type: 'read',
        output: 'recorded.txt',
    });
    db.add(parent.id, turn, 'turn.ended', { status: 'completed' });
    s = snapshot(db);
    let page = await mount(app);
    await click(line(page, 'Remote'));
    await click(detail(page).button('collab.open'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: child.id });
    expect(page.id('work-panel')).toBeUndefined();
    await click(page.id('back-to-parent'));
    expect(detail(page).textContent).toContain('Remote');
    await go(other);
    await act(async () => {
        Object.assign(document, { visibilityState: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        receive({
            stream: [
                remote('child', 'completed'),
                job({ ...worker, status: 'completed', endedAt: 5 }),
                job({ ...native, status: 'completed', summary: 'Recorded result', endedAt: 6 }),
            ],
        });
    });
    expect(overview(page)).toBeUndefined();
    await act(async () => {
        Object.assign(document, { visibilityState: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await go(parent);
    expect(page.id('work-chip')?.textContent).toContain(tr('work.all', { n: 2 }));
    await unmount();
    db.flushLogs();
    s = snapshot(new Store(db.root));
    page = await mount(app);
    await go(parent);
    await click(page.id('work-chip'));
    await click(page.find(n => n.attrs.class === 'history-toggle'));
    await click(page.find(n => n.attrs['data-work'] === child.id)?.firstChild);
    await click(detail(page).button('collab.open'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: child.id });
    await click(page.id('back-to-parent'));
    await click(line(page, 'Native'));
    expect(detail(page).textContent).toContain('Recorded read');
    expect(detail(page).textContent).toContain('Recorded result');
    expect(detail(page).button('collab.open')).toBeUndefined();
    expect(detail(page).textContent).toContain(tr('r5Work.native'));
    await click(detail(page).button('work.source'));
    expect(page.id('work-panel')).toBeUndefined();
});

test.each(['removed', 'pending', 'wrong parent'])('no dead or misdirected worker action: %s', async mode => {
    const { db, child, other, worker, job } = setup();
    job({ ...worker, status: 'completed', endedAt: 3 });
    if (mode === 'removed') db.state.threads.splice(1, 1);
    else if (mode === 'pending') db.state.pendingRemoval = child.id;
    else child.delegatedFrom!.thread = other.id;
    s = snapshot(db);
    const page = await mount(app);
    await click(line(page, 'Remote'));
    expect(detail(page).button('collab.open')).toBeUndefined();
    expect(page.find(n => n.attrs.class === 'worker-open')).toBeUndefined();
    expect(detail(page).textContent).toContain(tr('r5Work.unavailable'));
    expect(api.viewing).not.toHaveBeenCalledWith({ type: 'thread', id: child.id });
});

test('global work keeps other threads accessible, groups visible panel rows and opens native detail across pages', async () => {
    const { db, turn, parent, other, job, native } = setup();
    job(native);
    db.add(other.id, turn, 'work.updated', { ...native, title: 'Other native' });
    s = snapshot(db);
    const page = await mount(app);
    await click(line(page, 'Native'));
    await click(overview(page)?.firstChild);
    expect(overview(page)?.textContent).toContain(tr('work.overview', { n: 2 }));
    expect(overview(page)?.textContent).not.toContain('Native');
    expect(overview(page)?.textContent).toContain(tr('r5Work.inPanel', { n: 1 }));
    await click(overview(page)?.find(n => n.attrs.title === 'Other native'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: other.id });
    expect(detail(page).textContent).toContain('Other native');
    expect(detail(page).textContent).not.toContain(parent.title);
});

test('same worker retry wins over stale parent failure and late old child end, without copying child text', async () => {
    const { db, parent, child, job, worker, remote } = setup();
    const stale: WorkItem = {
        ...worker,
        status: 'failed',
        workerStatus: 'failed',
        summary: 'Old error',
        controlError: 'Old error',
        verify: { status: 'failed' },
        endedAt: 4,
    };
    remote('first');
    remote('first', 'failed');
    job(stale);
    s = snapshot(db);
    const page = await mount(app);
    await click(line(page, 'Remote'));
    await act(async () => receive({ stream: [remote('second'), remote('first', 'failed')] }));
    expect(page.id('work-line')?.attrs['data-status']).toBe('running');
    expect(overview(page)).toBeDefined();
    expect(detail(page).textContent).not.toContain('Old error');
    const done = remote('second', 'completed');
    await act(async () =>
        receive({ stream: [done, done, job({ ...worker, status: 'completed' }), job(stale)] }),
    );
    expect(page.id('work-line')?.attrs['data-status']).toBe('completed');
    expect(page.id('panel-item')?.attrs['data-status']).toBe('completed');
    expect(overview(page)).toBeUndefined();
    expect(detail(page).textContent).not.toContain('Old error');
    await act(async () =>
        receive({
            stream: [
                remote('third'),
                db.add(child.id, 'third', 'message.done', {
                    role: 'assistant',
                    id: 'reply',
                    text: 'Private worker output',
                }),
                remote('third', 'interrupted'),
                job(worker),
            ],
        }),
    );
    expect(page.id('work-line')?.attrs['data-status']).toBe('stopped');
    expect(page.id('work-chip')?.textContent).toContain(tr('work.all', { n: 1 }));
    expect(page.textContent).not.toContain('Private worker output');
    expect(panelCounts(snapshot(db), parent)).toEqual({ total: 1, running: 0 });
});

test('work snapshots replace old error fields; sibling message IDs are local even with colon turn IDs', () => {
    const { db, parent, turn, job, native } = setup('turn:one');
    job({ ...native, controlError: 'Old error' });
    job({ ...native, id: 'two', origin: 'spawn2' });
    for (const id of ['spawn', 'spawn2'])
        db.add(parent.id, turn, 'message.done', {
            id: 'msg',
            parent: id,
            role: 'assistant',
            text: id + ' report',
        });
    job({ ...native, status: 'completed' });
    const cards = view(db.logs[parent.id]).cards.filter(c => c.kind === 'work');
    expect(cards[0].d.controlError).toBeUndefined();
    expect(cards.map(c => c.children?.map(k => k.d.text))).toEqual([['spawn report'], ['spawn2 report']]);
});

test('assignment recovery follows the latest attempt, ignores stale worker mirrors and keeps stop tied to the board', () => {
    const { db, parent, child, worker, job, remote } = setup();
    parent.task = 'task';
    parent.role = 'coordinator';
    delete child.delegatedFrom;
    child.assignment = 'a';
    child.task = 'task';
    const a: Assignment = {
        attempts: [],
        ...fresh(child.island, 'A'),
        id: 'a',
        task: 'task',
        title: 'Review',
    };
    const task: Task = {
        id: 'task',
        title: 'Task',
        goal: 'Review',
        project: parent.project,
        createdAt: 1,
        phase: 'active',
        autoDispatch: true,
        maxParallel: 1,
        reportToCoordinator: false,
        coordinator: { thread: parent.id, island: parent.island, options: parent.options },
        assignments: [a],
    };
    db.state.tasks.push(task);
    a.attempts.push({
        id: 'first',
        n: 1,
        kind: 'dispatch',
        thread: child.id,
        status: 'failed',
        turns: ['old'],
        startedAt: 1,
        endedAt: 2,
        error: 'Old error',
    });
    remote('old');
    remote('old', 'failed');
    job({ ...worker, status: 'failed' });
    s = snapshot(db);
    s.busyThreads = [child.id];
    expect(panelCounts(s, parent)).toEqual({ total: 1, running: 1 });
    expect(panelWork(s, parent)[0]).toMatchObject({ section: 'running', status: 'running' });
    expect(panelWork(s, parent)[0].summary).toBeUndefined();
    a.attempts.push({
        id: 'second',
        n: 2,
        kind: 'redispatch',
        thread: child.id,
        status: 'completed',
        turns: ['new'],
        startedAt: 3,
        endedAt: 4,
    });
    remote('new');
    remote('new', 'completed');
    remote('old', 'failed');
    s = snapshot(db);
    expect(panelWork(s, parent)).toMatchObject([
        { section: 'closed', status: 'completed', taskRef: { assignment: 'a' } },
    ]);
});

test('a late native running snapshot cannot erase completion on replay or after reopening', () => {
    const { db, job, native, parent, turn } = setup();
    job(native);
    job({ ...native, status: 'completed', endedAt: 9, summary: 'Done' });
    job(native);
    db.add(parent.id, turn, 'turn.ended', { status: 'completed' });
    db.flushLogs();
    const reopened = new Store(db.root);
    for (const store of [db, reopened]) {
        expect(store.work[parent.id]).toMatchObject([{ status: 'completed', summary: 'Done' }]);
        expect(view(store.logs[parent.id]).cards.find(c => c.kind === 'work')?.d.status).toBe('completed');
    }
});

test('adapter boundaries: native retry replaces the failed turn; delayed completion and progress do not revive it', () => {
    const { db, turn, parent } = setup();
    const hooks = { raw: vi.fn(), save: vi.fn(), models: vi.fn() };
    const run: Run = {
        localTurn: turn,
        remoteTurn: 'root',
        thread: parent,
        island: db.settings.islands[0],
        options: parent.options,
        cwd: db.root,
        text: '',
        cancel: false,
        inputs: new Map(),
        approvals: new Map(),
        n: new Normalizer((kind, data) => db.add(parent.id, turn, kind, data), parent.island),
    };
    const codex = new Codex(hooks);
    codex.live.set(parent.id, run);
    const child = (id: string, status?: string) =>
        codex.message({
            method: status ? 'turn/completed' : 'turn/started',
            params: { threadId: 'remote', turn: { id, status, rootTurnId: 'root' } },
        });
    child('a');
    child('a', 'failed');
    child('b');
    child('a', 'failed');
    expect(db.work[parent.id][0].status).toBe('running');
    child('b', 'completed');
    child('b');
    child('a', 'interrupted');
    const claude = new Claude(hooks);
    claude.run = run;
    const task = (subtype: string, status: string) =>
        claude.message({ type: 'system', subtype, task_type: 'local_agent', task_id: 'task', status });
    task('task_started', 'running');
    task('task_notification', 'stopped');
    task('task_progress', 'running');
    expect(db.work[parent.id].map(w => w.status)).toEqual(['completed', 'stopped']);
    expect(
        view(db.logs[parent.id])
            .cards.filter(c => c.kind === 'work')
            .map(c => c.d.status),
    ).toEqual(['completed', 'stopped']);
});

test('older snapshots without a work index still link from the global list to the correct child', async () => {
    const { db, worker, child, job, other } = setup();
    job(worker);
    s = snapshot(db);
    delete s.work;
    const page = await mount(app);
    await go(other);
    await act(async () =>
        receive({
            event: db.add(other.id, 'turn', 'work.updated', {
                ...worker,
                worker: undefined,
                id: 'other',
                turnId: 'turn',
                title: 'Other job',
            }),
        }),
    );
    await click(overview(page)?.firstChild);
    await click(overview(page)?.find(n => n.attrs.title === 'Remote'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: child.id });
    await click(page.id('back-to-parent'));
    expect(detail(page).textContent).toContain('Remote');
});

test('native call IDs reused across turns retain both source locations after late updates', async () => {
    const { db, job, native, parent, turn } = setup();
    const old = { ...native, status: 'completed' as const, endedAt: 2, summary: 'First result' };
    job(native);
    job(old);
    db.add(parent.id, turn, 'turn.ended', { status: 'completed' });
    db.add(parent.id, 'next', 'turn.started', {});
    const next = { ...native, turnId: 'next', startedAt: 3, title: 'Next launch' };
    job(next);
    job({ ...next, status: 'completed', summary: 'Second result', endedAt: 4 });
    job(old);
    db.add(parent.id, 'next', 'turn.ended', { status: 'completed' });
    db.flushLogs();
    s = snapshot(new Store(db.root));
    const page = await mount(app);
    expect(panelCounts(s, parent)).toEqual({ total: 2, running: 0 });
    await click(line(page, 'Next launch'));
    expect(detail(page).textContent).toContain('Second result');
    await click(line(page, 'Native'));
    expect(detail(page).textContent).toContain('First result');
    expect(detail(page).textContent).not.toContain('Second result');
});

test('the worker chat itself stays live after an old end, and keeps the latest receipt after a late failure', () => {
    const { db, child, remote } = setup();
    remote('old');
    remote('old', 'failed');
    remote('retry');
    db.add(child.id, 'retry', 'activity', { label: 'Reviewing' });
    db.add(child.id, 'old', 'activity', { label: 'Late failure' });
    remote('old', 'failed');
    expect(view(db.logs[child.id])).toMatchObject({ busy: true, activity: 'Reviewing' });
    remote('retry', 'completed');
    remote('old', 'failed');
    expect(
        view(db.logs[child.id])
            .cards.filter(c => c.kind === 'end')
            .map(c => c.d.status),
    ).toEqual(['failed', 'completed']);
});
