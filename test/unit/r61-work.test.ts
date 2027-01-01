import { randomUUID } from 'node:crypto';
import { act, type ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Claude } from '../../src/main/providers/claude';
import { Codex } from '../../src/main/providers/codex';
import { Normalizer } from '../../src/main/providers/normalize';
import type { Run } from '../../src/main/providers/types';
import { Store } from '../../src/main/store';
import { panelWork } from '../../src/renderer/assignment-work';
import { anchor } from '../../src/renderer/work';
import { tr } from '../../src/shared/i18n';
import { packSnapshot, unpackSnapshot } from '../../src/shared/log-memory';
import type { Event, Snapshot, Thread, Update } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';
import { Host, click, mount, roots, stubHost } from '../fixtures/renderer-host';
import { tempDir } from '../fixtures/temp-dir';

let app: ReactElement, state: Snapshot, receive: (update: Update) => void;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
const api = {
    snapshot: async () => state,
    watch: (on: typeof receive) => {
        receive = on;
        return () => {};
    },
    viewing: vi.fn(async () => {}),
    send: vi.fn(),
    resume: vi.fn(),
    create: vi.fn(),
    task: vi.fn(),
    workAction: vi.fn(async (_thread: string, _id: string, _action: 'stop') => ''),
    workProcesses: async () => [],
    files: async () => [],
    checkpoints: async () => ({}),
    storage: async () => ({}),
    detect: async () => ({}),
    refreshModels: async () => {},
    islandExecutable: async () => '',
    group: { watch() {}, read: async () => ({ groups: [] }) },
    life: { read: async () => ({ affinity: {}, placements: {}, purchases: [], announcements: [] }) },
    tea: { read: async () => null, on: () => () => {} },
};
beforeAll(async () => {
    stubHost(api);
    vi.stubGlobal('HTMLDetailsElement', class {});
    await import('../../src/renderer/main');
});
const unmount = async () => act(() => roots.splice(0).forEach(r => r.unmount()));
afterEach(async () => {
    await unmount();
    for (const fn of [api.send, api.resume, api.create, api.task]) expect(fn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

function snapshot(db: Store): Snapshot {
    return unpackSnapshot(
        structuredClone(
            packSnapshot({
                state: db.state,
                settings: { ...db.settings, mode: 'agent', onboarded: true },
                logs: db.logs,
                work: db.work,
                models: {},
                waits: {},
                inbox: [],
                minuteMs: 60000,
            }),
        ),
    );
}
const ids = { codex: '00000000-0000-7000-8000-000000000012', claude: 'a0b11234567890cde' };
const turn = 'launch-turn';
const name = 'Check the export format';
const hooks = { raw: vi.fn(), save: vi.fn(), models: vi.fn() };
function setup(provider: keyof typeof ids) {
    const db = new Store(tempDir('.cache/test/r61-work-'));
    const project = randomUUID(),
        island = db.settings.islands.find(i => i.provider === provider)!;
    db.state.projects.push({ id: project, path: db.root, name: 'Fixture' });
    const parent: Thread = {
        id: '00000000-0000-4000-8000-000000000001',
        project,
        island: island.id,
        title: 'Release checks',
        options: { permission: 'ask', model: '', effort: '' },
    };
    const other = { ...parent, id: '00000000-0000-4000-8000-000000000002', title: 'Documentation' };
    db.state.threads.push(parent, other);
    db.save();
    db.add(parent.id, turn, 'turn.started', {});
    const stream: Event[] = [];
    const run: Run = {
        thread: parent,
        localTurn: turn,
        remoteTurn: 'root',
        island,
        cwd: db.root,
        options: parent.options,
        text: '',
        cancel: false,
        inputs: new Map(),
        approvals: new Map(),
        n: new Normalizer((kind, data) => stream.push(db.add(parent.id, turn, kind, data)), island.id),
    };
    const codex = new Codex(hooks),
        claude = new Claude(hooks);
    codex.live.set(parent.id, run);
    codex.byRemote.set('main', parent.id);
    claude.run = run;
    const id = ids[provider];
    const system = (subtype: string, extra: object = {}) =>
        claude.message({ type: 'system', subtype, task_id: id, ...extra });
    const spawn = (extra: object) =>
        codex.message({
            method: 'item/completed',
            params: {
                threadId: 'main',
                turnId: 'root',
                item: {
                    id: 'spawn',
                    type: 'collabAgentToolCall',
                    tool: 'spawnAgent',
                    receiverThreadIds: [id],
                    ...extra,
                },
            },
        });
    const start = () =>
        provider === 'codex'
            ? codex.message({
                  method: 'turn/started',
                  params: { threadId: id, turn: { id: 'child', rootTurnId: 'root' } },
              })
            : system('task_started', { task_type: 'local_agent', is_backgrounded: true });
    const describe = () =>
        provider === 'codex'
            ? spawn({ prompt: name })
            : system('task_started', { task_type: 'local_agent', tool_use_id: 'agent', description: name });
    const row = () => db.work[parent.id].find(w => w.id === id)!;
    return { db, parent, other, id, stream, start, describe, system, spawn, row, claude, codex };
}

function legacy(id: string, extra: Partial<WorkItem> = {}): WorkItem {
    return {
        id,
        title: id,
        origin: id,
        type: 'subagent',
        background: true,
        startedAt: 1,
        status: 'running',
        turnId: turn,
        ...extra,
    };
}
const go = async (t: Thread) => act(async () => receive({ navigate: { type: 'thread', id: t.id } }));
const globalList = (page: Host) => page.find(n => n.attrs.class === 'work-overview')!;
const line = (page: Host, t: Thread, id: string) => page.find(n => n.attrs.id === anchor(t.id, id))!;
const picked = (page: Host) => page.find(n => n.attrs.class === 'panel-item on')!;
const label = (page: Host, t: Thread, id: string) => line(page, t, id).firstChild!.attrs.title;
const detail = (page: Host) => page.id('panel-detail')!;
function noId(row: Host, id: string) {
    expect(row.textContent).not.toContain(id);
    expect(row.find(n => [n.attrs.title, n.attrs['aria-label']].some(v => v?.includes(id)))).toBeUndefined();
}

for (const provider of ['codex', 'claude'] as const) {
    test(provider + ': late description wins over ID; blank or transient updates cannot erase it', () => {
        const { start, describe, system, spawn, row, id } = setup(provider);
        start();
        describe();
        if (provider === 'codex') spawn({ prompt: '  ' });
        else system('task_progress', { description: 'Reading', last_tool_name: 'Read' });
        expect(row()).toMatchObject({ id, title: name, status: 'running', turnId: turn });
    });

    test(provider + ': mounted overview → same work after naming → details, stop and locate', async () => {
        const { db, parent, other, id, start, describe, stream, codex, claude } = setup(provider);
        start();
        stream.length = 0;
        db.add(other.id, turn, 'turn.started', {});
        const second = legacy('other-native-id', { title: name });
        db.add(other.id, turn, 'work.updated', second);
        state = snapshot(db);
        const page = await mount(app);
        await go(parent);
        await click(globalList(page).firstChild);
        noId(globalList(page), id);
        noId(line(page, parent, id), id);
        const before = label(page, parent, id);
        expect(before).toMatch(/#\d{1,6}$/);
        expect(globalList(page).textContent).toContain(before);
        await click(globalList(page).find(n => n.attrs.title === before));
        expect(picked(page).attrs['data-work']).toBe(id);
        expect(detail(page).textContent).toContain(id);
        expect(detail(page).textContent).toContain(tr('r5Work.native'));
        expect(detail(page).button('collab.open')).toBeUndefined();
        describe();
        await act(async () => receive({ stream }));
        expect(label(page, parent, id)).toBe(name);
        expect(picked(page).firstChild!.attrs.title).toBe(name);
        noId(picked(page), id);
        expect(detail(page).textContent).toContain(name);
        expect(detail(page).textContent).toContain(id);
        const rpc = vi.fn(async () => ({})),
            ask = vi.fn(async () => ({ response: {} }));
        const adapter = provider === 'codex' ? codex : claude;
        adapter.wire = { rpc, ask } as unknown as typeof adapter.wire;
        api.workAction.mockImplementationOnce((...args: [string, string, 'stop']) =>
            adapter.workAction(...args),
        );
        await click(picked(page).button('chat.stop'));
        expect(api.workAction.mock.calls).toEqual([[parent.id, id, 'stop']]);
        if (provider === 'codex')
            expect(rpc).toHaveBeenCalledWith(parent.id, 'turn/interrupt', { threadId: id, turnId: 'child' });
        else
            expect(ask).toHaveBeenCalledWith(
                parent.id,
                expect.objectContaining({ request: { subtype: 'stop_task', task_id: id } }),
                expect.any(String),
            );
        const source = line(page, parent, id);
        const scroll = vi.spyOn(source, 'scrollIntoView');
        vi.spyOn(document, 'getElementById').mockImplementation(
            key => (page.find(n => n.attrs.id === key) as unknown as HTMLElement) ?? null,
        );
        await click(detail(page).button('work.source'));
        expect(scroll).toHaveBeenCalledWith({ block: 'center' });
        expect(page.id('work-panel')).toBeUndefined();
        const target = globalList(page).find(
            n => n.attrs.title === name && n.textContent.includes(other.title),
        )!;
        await click(target.parentNode!.find(n => n.attrs.class === 'work-stop-icon'));
        expect(api.workAction).toHaveBeenLastCalledWith(other.id, second.id, 'stop');
        await click(target);
        expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: other.id });
        expect(detail(page).textContent).toContain(second.id);
        expect(detail(page).textContent).not.toContain(id);
        expect(detail(page).button('collab.open')).toBeUndefined();
    });

    test(
        provider + ': ID-only launches keep numbers across sorting, switching, legacy replay and restart',
        async () => {
            const { db, parent, other, start, id } = setup(provider);
            start();
            const second = legacy('legacy-opaque-task-123', { title: '   ' });
            db.add(parent.id, turn, 'work.updated', second);
            db.add(other.id, turn, 'work.updated', legacy(id));
            state = snapshot(db);
            const page = await mount(app);
            await go(parent);
            const first = label(page, parent, id),
                next = label(page, parent, second.id);
            expect(first).toMatch(/#\d{1,6}$/);
            expect(next).toMatch(/#\d{1,6}$/);
            expect(next).not.toEqual(first);
            await go(other);
            expect(label(page, other, id)).not.toEqual(first);
            await go(parent);
            expect(label(page, parent, id)).toBe(first);
            await unmount();
            state.work![parent.id].reverse();
            expect(panelWork(state, parent).map(w => w.title)).toEqual([next, first]);
            db.flushLogs();
            const reopened = new Store(db.root);
            state = snapshot(reopened);
            delete state.work;
            const restored = await mount(app);
            await go(parent);
            expect(label(restored, parent, id)).toBe(first);
            expect(label(restored, parent, second.id)).toBe(next);
            await click(line(restored, parent, id).firstChild);
            expect(picked(restored).firstChild!.attrs.title).toBe(first);
            noId(picked(restored), id);
            expect(detail(restored).textContent).toContain(id);
            expect(picked(restored).button('chat.stop')).toBeUndefined();
        },
    );
}

test('Claude patches, known background snapshots and explicit tool IDs supply names, never title joins', () => {
    const { start, system, row, id, claude, db, parent } = setup('claude');
    start();
    system('background_tasks_changed', { tasks: [{ task_id: id, description: 'Read the report' }] });
    expect(row().title).toBe('Read the report');
    system('task_updated', { patch: { description: name } });
    expect(row().title).toBe(name);
    claude.message({
        type: 'assistant',
        message: {
            id: 'tool-message',
            content: [
                { type: 'tool_use', id: 'one', name: 'Agent', input: { description: name } },
                { type: 'tool_use', id: 'two', name: 'Agent', input: { description: name } },
            ],
        },
    });
    system('task_started', { task_id: 'unlinked', task_type: 'local_agent', description: name });
    system('task_started', { task_id: 'linked', task_type: 'local_agent', tool_use_id: 'one' });
    expect(db.work[parent.id].slice(-2)).toMatchObject([
        { id: 'unlinked', origin: 'unlinked', title: name },
        { id: 'linked', origin: 'one', title: name },
    ]);
});

test('Codex takes the registered child name, not a later wait, message or UID', () => {
    const { start, spawn, codex, row, id } = setup('codex');
    start();
    spawn({ prompt: 'Read the file', description: 'Read the report' });
    expect(row().title).toBe('Read the report');
    codex.message({ method: 'thread/name/updated', params: { threadId: id, threadName: name } });
    spawn({
        tool: 'wait',
        prompt: 'Wait for everyone',
        agentsStates: { [id]: { status: 'running', message: 'Progress' } },
    });
    expect(row().title).toBe(name);
    spawn({ prompt: id });
    expect(row().title).toBe(name);
});

test('a Codex spawn prompt can precede the receiver; late running metadata does not restart a completed child', () => {
    const { start, spawn, codex, id, row } = setup('codex');
    codex.message({
        method: 'item/started',
        params: {
            threadId: 'main',
            turnId: 'root',
            item: {
                id: 'spawn',
                type: 'collabAgentToolCall',
                tool: 'spawnAgent',
                receiverThreadIds: [],
                prompt: name,
            },
        },
    });
    start();
    codex.message({
        method: 'turn/completed',
        params: { threadId: id, turn: { id: 'child', status: 'completed' } },
    });
    spawn({ agentsStates: { [id]: { status: 'running' } } });
    expect(row()).toMatchObject({ title: name, status: 'completed', id });
});

test('a late Claude tool input supplies a name only to its own work', () => {
    const { system, claude, row } = setup('claude');
    system('task_started', { task_type: 'local_agent', tool_use_id: 'agent' });
    claude.message({
        type: 'assistant',
        message: {
            id: 'tool-message',
            content: [
                { type: 'tool_use', id: 'other', name: 'Agent', input: { description: 'Different task' } },
                { type: 'tool_use', id: 'agent', name: 'Agent', input: { description: name } },
            ],
        },
    });
    expect(row()).toMatchObject({ title: name, origin: 'agent' });
});

test('a background command keeps its description in every list and its invocation in details', async () => {
    const { db, parent, system, claude, id } = setup('claude');
    const command = 'node verify.mjs';
    claude.message({
        type: 'assistant',
        message: {
            id: 'shell-message',
            content: [{ type: 'tool_use', id: 'shell', name: 'Bash', input: { command, description: name } }],
        },
    });
    system('task_started', {
        task_type: 'local_bash',
        tool_use_id: 'shell',
        is_backgrounded: true,
        description: name,
    });
    state = snapshot(db);
    const page = await mount(app);
    await go(parent);
    await click(globalList(page).firstChild);
    expect(globalList(page).textContent).toContain(name);
    expect(label(page, parent, id)).toBe(name);
    await click(line(page, parent, id).firstChild);
    expect(picked(page).firstChild!.attrs.title).toBe(name);
    expect(detail(page).textContent).toContain(command);
    expect(detail(page).textContent).toContain(tr('r61Work.command'));
    expect(detail(page).button('collab.open')).toBeUndefined();
});

test('old completed rows without a turn header do not leak job or turn IDs in summaries', async () => {
    const { db, other, id } = setup('claude');
    const missing = 'missing-turn-3456';
    for (const key of [id, 'legacy-command-23'])
        db.add(
            other.id,
            missing,
            'work.updated',
            legacy(key, { title: key, summary: key, turnId: missing, status: 'completed', endedAt: 10 }),
        );
    state = snapshot(db);
    const page = await mount(app);
    await go(other);
    const run = page.id('work-run')!;
    noId(run, id);
    noId(run, 'legacy-command-23');
    await click(page.id('work-chip'));
    noId(page.id('work-panel')!, missing);
    noId(page.id('work-panel')!, id);
    await click(page.find(n => n.attrs.class === 'history-toggle'));
    noId(page.id('work-panel')!, 'legacy-command-23');
    await click(page.find(n => n.attrs['data-work'] === id)?.firstChild);
    expect(detail(page).textContent).toContain(id);
});

test('a compacted legacy snapshot cannot erase a late usable name or carry it into a reused ID', async () => {
    const { db, parent, id } = setup('claude');
    const job = (w: WorkItem) => db.add(parent.id, w.turnId, 'work.updated', w);
    job(legacy(id));
    job(legacy(id, { title: name }));
    job(legacy(id, { status: 'completed', endedAt: 10 }));
    db.add(parent.id, turn, 'turn.ended', { status: 'completed' });
    db.add(parent.id, 'next', 'turn.started', {});
    job(legacy(id, { turnId: 'next' }));
    db.flushLogs();
    state = snapshot(new Store(db.root));
    const page = await mount(app);
    await go(parent);
    const archived = JSON.stringify([turn, id]);
    expect(label(page, parent, archived)).toBe(name);
    expect(label(page, parent, id)).toMatch(/#\d+$/);
    await click(line(page, parent, archived).firstChild);
    expect(detail(page).textContent).toContain(id);
    expect(detail(page).textContent).not.toContain(archived);
    expect(picked(page).firstChild!.attrs.title).toBe(name);
});

test('an existing worker chat opens only through the verified relation even with the native ID as its local ID', async () => {
    const { db, parent, other, id } = setup('codex');
    const child: Thread = {
        ...other,
        id,
        title: name,
        delegatedFrom: { thread: parent.id, turn, depth: 1 },
        workerAccess: 'ask',
    };
    db.state.threads.push(child);
    db.add(parent.id, turn, 'work.updated', legacy(id, { worker: id, island: child.island, title: name }));
    db.add(other.id, turn, 'work.updated', legacy(id, { title: name }));
    state = snapshot(db);
    const page = await mount(app);
    await click(globalList(page).firstChild);
    const pick = (t: Thread) =>
        globalList(page).find(n => n.attrs.title === name && n.textContent.includes(t.title));
    await click(pick(other));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: other.id });
    expect(detail(page).button('collab.open')).toBeUndefined();
    await click(pick(parent));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id });
});
