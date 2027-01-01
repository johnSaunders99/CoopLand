import { act, createElement, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { InboxPage, groupCompletedInbox } from '../../src/renderer/inbox';
import { LanguageContext } from '../../src/renderer/language';
import { RelaySegment, Tear } from '../../src/renderer/relay-view';
import { StepSummary } from '../../src/renderer/step-summary';
import { PlanContext, TaskPlanCard, adoptedRoundLabel } from '../../src/renderer/task-plan-card';
import { ThreadList, threadTree } from '../../src/renderer/thread-tree';
import { TodoCard } from '../../src/renderer/todo-card';
import { view, workDetailRows, workRows, type Card } from '../../src/renderer/view';
import { WorkRow, WorkRun } from '../../src/renderer/work-panel';
import { countText, languages, setLanguage, t, tr } from '../../src/shared/i18n';
import { planBlocks } from '../../src/shared/task-plan-blocks';
import { fresh, type Task } from '../../src/shared/tasks';
import { todoProgress } from '../../src/shared/todos';
import type { Event, InboxItem, Settings, Snapshot, Thread, Update } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';

// Intercept only main.tsx's entry-point auto-mount so we can mount App on demand without Electron.
let appElement: ReactElement;
vi.mock('react-dom/client', () => ({
    createRoot: () => ({ render: (ui: ReactElement) => (appElement = ui) }),
}));
vi.mock('../../src/renderer/islands/assets', async original => ({
    ...(await original<typeof import('../../src/renderer/islands/assets')>()),
    loadAtlas: async () => ({}),
}));
vi.mock('../../src/renderer/islands/town-draw', () => ({ loadTownArt: async () => ({}), drawTown: vi.fn() }));

// Minimal ReactDOM host for interactive toggle / reveal / App integration checks without Electron.
class Host extends EventTarget {
    ownerDocument = document;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    clientWidth = 1280;
    clientHeight = 800;
    nodeValue = '';
    open = false;
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
    ) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    get firstChild(): Host | null {
        return this.childNodes[0] ?? null;
    }
    get lastChild(): Host | null {
        return this.childNodes.at(-1) ?? null;
    }
    get textContent(): string {
        return this.nodeValue + this.childNodes.map(n => n.textContent).join('');
    }
    set textContent(text: string) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.nodeValue = text;
    }
    appendChild(n: Host) {
        this.insertBefore(n, null);
    }
    insertBefore(n: Host, before: Host | null) {
        n.parentNode?.removeChild(n);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
        n.parentNode = this;
    }
    removeChild(n: Host) {
        if (n.parentNode === this) n.parentNode = null;
        this.childNodes = this.childNodes.filter(x => x !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
        if (k === 'open') this.open = true;
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
        if (k === 'open') this.open = false;
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    getContext() {
        return null;
    }
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return {};
    }
    focus() {}
    scrollIntoView() {}
    showModal() {}
    close() {}
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const child of this.childNodes) {
            const hit = child.find(match);
            if (hit) return hit;
        }
    }
    findAll(match: (n: Host) => boolean, out: Host[] = []): Host[] {
        if (match(this)) out.push(this);
        for (const child of this.childNodes) child.findAll(match, out);
        return out;
    }
    id(id: string) {
        return this.find(n => n.attrs['data-testid'] === id);
    }
}

const roots: Root[] = [];
const listeners = new Set<(u: Update) => void>();
const emit = (u: Update) => listeners.forEach(f => f(u));
let appSnapshot: Snapshot;
const coopInbox = vi.fn(async () => {});
const api = {
    inbox: coopInbox,
    snapshot: async () => appSnapshot,
    watch: (f: (u: Update) => void) => {
        listeners.add(f);
        return () => {
            listeners.delete(f);
        };
    },
    viewing: vi.fn(async () => {}),
    quota: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    task: vi.fn(async () => 'task-1'),
    workAction: vi.fn(async () => ''),
    workProcesses: vi.fn(async () => []),
    settings: vi.fn(async (settings: Settings) => {
        appSnapshot = { ...appSnapshot, settings };
        emit({ index: appSnapshot });
    }),
    refreshModels: vi.fn(async () => {}),
    files: async () => [],
    islandExecutable: async () => '',
    shortcut: async () => ({ exists: false, valid: true }),
    detect: async () => ({}),
    checkpoints: async () => ({}),
    storage: async () => ({}),
    life: { read: async () => ({ affinity: {}, placements: [], purchases: [], announcements: [] }) },
    town: { read: async () => ({ items: [], journal: [] }), place: vi.fn(), remember: vi.fn() },
    tea: { read: async () => null, on: () => () => {} },
    group: { watch() {}, read: async () => ({ groups: [] }) },
};

// Deterministic 7-event AcpTurn replay fixture matching C2-S's worker-steps contract.
const workerStepsFixture: Event[] = [
    { kind: 'turn.started', data: {}, threadId: 'worker', turnId: 'turn', seq: 1, at: 1 },
    {
        kind: 'message.done',
        data: { role: 'user', text: 'Review changes', id: 'prompt' },
        threadId: 'worker',
        turnId: 'turn',
        seq: 2,
        at: 2,
    },
    {
        kind: 'usage',
        data: { input: 4, source: 'estimate', estimated: true, scope: 'live' },
        threadId: 'worker',
        turnId: 'turn',
        seq: 3,
        at: 3,
    },
    {
        kind: 'tool.updated',
        data: {
            id: 'acp-items',
            type: 'other',
            target: 'plan',
            todos: [
                { text: 'Read', status: 'running' },
                { text: 'Test', status: 'pending' },
                { text: 'Review', status: 'pending' },
                { text: 'Report', status: 'pending' },
            ],
            todoSource: 'acp-items',
            todoSuperseded: false,
            todoPlans: [{ planId: 'a', count: 4 }],
        },
        threadId: 'worker',
        turnId: 'turn',
        seq: 4,
        at: 4,
    },
    {
        kind: 'tool.updated',
        data: {
            id: 'acp-items',
            type: 'other',
            target: 'plan',
            todos: [
                { text: 'Read', status: 'done' },
                { text: 'Test', status: 'running' },
                { text: 'Review', status: 'pending' },
                { text: 'Report', status: 'pending' },
            ],
            todoSource: 'acp-items',
            todoSuperseded: false,
            todoPlans: [{ planId: 'a', count: 4 }],
        },
        threadId: 'worker',
        turnId: 'turn',
        seq: 5,
        at: 5,
    },
    {
        kind: 'tool.updated',
        data: {
            id: 'acp-items',
            type: 'other',
            target: 'plan',
            todos: [
                { text: 'Read', status: 'done' },
                { text: 'Test', status: 'running' },
                { text: 'Review', status: 'pending' },
                { text: 'Report', status: 'pending' },
            ],
            todoSource: 'acp-items',
            todoSuperseded: false,
            todoPlans: [{ planId: 'a', count: 4 }],
        },
        threadId: 'worker',
        turnId: 'turn',
        seq: 6,
        at: 6,
    },
    {
        kind: 'tool.updated',
        data: {
            id: 'acp-items',
            type: 'other',
            target: 'plan',
            todos: [],
            todoSource: 'acp-items',
            todoSuperseded: true,
            todoPlans: [],
        },
        threadId: 'worker',
        turnId: 'turn',
        seq: 7,
        at: 7,
    },
];

beforeAll(async () => {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), {
            coop: api,
            HTMLIFrameElement: class {},
            innerWidth: 1280,
            innerHeight: 800,
        }),
    );
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), {
            nodeType: 9,
            visibilityState: 'visible',
            getElementById: () => null,
            querySelector: () => null,
            createElement: element,
            createElementNS: (_: string, tag: string) => element(tag),
            createTextNode: (nodeValue: string) => Object.assign(new Host('#text', 3), { nodeValue }),
        }),
    );
    Object.assign(document, { documentElement: element('html'), body: element('body') });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    for (const name of ['ResizeObserver', 'IntersectionObserver'])
        vi.stubGlobal(
            name,
            class {
                observe() {}
                disconnect() {}
            },
        );
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    await import('../../src/renderer/main');
});

afterEach(async () => {
    setLanguage('zh-TW');
    await act(() => roots.splice(0).forEach(root => root.unmount()));
    vi.clearAllMocks();
});

afterAll(() => {
    vi.unstubAllGlobals();
});

async function mount(ui: ReactElement) {
    const { createRoot } = await vi.importActual<typeof import('react-dom/client')>('react-dom/client');
    const host = new Host('DIV');
    const root = createRoot(host as unknown as HTMLElement);
    roots.push(root);
    await act(async () => root.render(ui));
    return {
        host,
        rerender: async (next: ReactElement) => act(async () => root.render(next)),
    };
}

async function click(node: Host | undefined) {
    expect(node).toBeDefined();
    await act(async () => Simulate.click(node as unknown as HTMLElement));
}

function baseSnapshot(): Snapshot {
    const settings = { ...defaults('zh-TW'), mode: 'agent' as const, onboarded: true };
    return {
        settings,
        models: {},
        waits: {},
        logs: {},
        inbox: [],
        work: {},
        minuteMs: 60000,
        state: {
            projects: [{ id: 'p1', name: 'CoopLand', path: 'X:/coopland' }],
            threads: [],
            tasks: [],
        },
    };
}

const workCard = (id: string, turnId: string, patch: Partial<WorkItem> = {}, children?: Card[]): Card => ({
    key: `${turnId}:${id}:work`,
    kind: 'work',
    turnId,
    d: {
        id,
        turn: turnId,
        turnId,
        origin: id,
        type: 'subagent',
        title: 'Job ' + id,
        status: 'completed',
        background: true,
        startedAt: 1,
        endedAt: 5,
        ...patch,
    },
    ...(children ? { children } : {}),
});

test('UI-HISTORY workRows folds adjacent completed works in the same turn and never crosses replies, previews, errors, approvals, questions or turns', () => {
    const cards: Card[] = [
        workCard('1', 't1'),
        workCard('2', 't1'),
        workCard('3', 't1'),
        workCard('4', 't1'),
        workCard('5', 't1', { summary: 'All checks passed' }),
        { key: 't1:m1', kind: 'message', turnId: 't1', d: { role: 'assistant', text: 'Summary reply' } },
        workCard('6', 't1'),
        {
            key: 't1:p1',
            kind: 'tool',
            turnId: 't1',
            d: { id: 'p1', type: 'fileChange', preview: { files: [] } },
        },
        workCard('7', 't1'),
        { key: 'error:1', kind: 'error', turnId: 't1', d: { message: 'boom' } },
        workCard('8', 't1'),
        { key: 't1:a1:approval', kind: 'approval', turnId: 't1', d: { id: 'a1' } },
        workCard('9', 't1'),
        { key: 't1:q1:input', kind: 'input', turnId: 't1', d: { id: 'q1' } },
        workCard('10', 't1'),
        workCard('11', 't1', { status: 'failed' }),
        workCard('12', 't1', { status: 'running' }),
        workCard('13', 't1'),
        workCard('14', 't2'),
        workCard('15', 't2'),
    ];
    const grouped = workRows(cards);
    expect(grouped.map(c => c.kind)).toEqual([
        'work-run',
        'message',
        'work',
        'tool',
        'work',
        'error',
        'work',
        'approval',
        'work',
        'input',
        'work',
        'work',
        'work',
        'work',
        'work-run',
    ]);
    expect(grouped[0].children?.map(c => c.d.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(grouped.at(-1)?.children?.map(c => c.d.id)).toEqual(['14', '15']);

    // A completed parent work containing a non-completed nested child or unresolved request must not collapse.
    const unsafe = [
        workCard('ok', 't1'),
        workCard('nested-running', 't1', {}, [workCard('child', 't1', { status: 'running' })]),
        workCard('open-approval', 't1', {}, [{ key: 't1:ap:approval', kind: 'approval', d: { id: 'ap' } }]),
        workCard('bad-verify', 't1', { verify: { status: 'failed', exitCode: 1 } }),
    ];
    expect(workRows(unsafe).map(c => c.kind)).toEqual(['work', 'work', 'work', 'work']);
});

test('UI-HISTORY WorkRun stays collapsed by default, preserves anchors, and opens on deep-link reveal', async () => {
    const s = baseSnapshot();
    const thread: Thread = {
        id: 'main',
        project: 'p1',
        island: s.settings.islands[0].id,
        title: 'Main',
        options: { model: '', effort: '', permission: 'ask' },
    };
    const jobs = [
        workCard('w1', 't1', { title: 'Scan docs' }),
        workCard('w2', 't1', { title: 'Check tests', summary: '14 passed' }),
    ];
    const renderWork = (c: Card) =>
        createElement(WorkRow, {
            key: c.key,
            w: c.d as WorkItem,
            s,
            thread,
            now: 10,
            provider: 'claude',
            open: () => {},
            openWorker: () => {},
        });
    const { host, rerender } = await mount(createElement(WorkRun, { jobs, threadId: thread.id, renderWork }));
    const details = () => host.id('work-run')!;
    expect(details().open).toBe(false);
    expect(details().find(n => n.tagName === 'SUMMARY')?.textContent).toContain(
        countText('work.completedGroup', 2),
    );
    expect(details().find(n => n.tagName === 'SUMMARY')?.textContent).toContain('14 passed');
    expect(details().find(n => n.attrs.id === 'work-main-w1')).toBeDefined();

    // Revealing a work anchor opens the group and keeps it open after revealAnchor clears.
    await rerender(
        createElement(WorkRun, { jobs, threadId: thread.id, revealAnchor: 'work-main-w1', renderWork }),
    );
    expect(details().open).toBe(true);
    await rerender(createElement(WorkRun, { jobs, threadId: thread.id, renderWork }));
    expect(details().open).toBe(true);
});

test('UI-HISTORY workDetailRows groups subagent inner tools while keeping launch call, replies, previews and approvals intact', () => {
    const ev = (seq: number, kind: Event['kind'], data: Record<string, any>): Event => ({
        seq,
        at: seq,
        threadId: 'main',
        turnId: 't1',
        kind,
        data,
    });
    const events: Event[] = [
        ev(1, 'turn.started', {}),
        ev(2, 'tool.started', { id: 'call-1', type: 'other', title: 'Spawn subagent' }),
        ev(3, 'work.updated', {
            id: 'sub-1',
            origin: 'call-1',
            type: 'subagent',
            title: 'Audit',
            status: 'completed',
            background: true,
            startedAt: 1,
        }),
        ev(4, 'tool.done', { id: 'r1', parent: 'call-1', type: 'read', title: 'Read a.ts' }),
        ev(5, 'tool.done', { id: 'r2', parent: 'call-1', type: 'read', title: 'Read b.ts' }),
        ev(6, 'tool.done', { id: 'r3', parent: 'call-1', type: 'read', title: 'Read c.ts' }),
        ev(7, 'message.done', { id: 'm1', parent: 'call-1', role: 'assistant', text: 'Found 2 issues' }),
        ev(8, 'tool.done', { id: 'c1', parent: 'call-1', type: 'command', title: 'npm test' }),
        ev(9, 'tool.done', { id: 'c2', parent: 'call-1', type: 'command', title: 'npm run build' }),
        ev(10, 'approval.requested', { id: 'ap1', workId: 'sub-1', title: 'git status' }),
        ev(11, 'tool.done', { id: 'r4', parent: 'call-1', type: 'read', title: 'Read d.ts' }),
    ];
    const work = view(events).cards.find(c => c.kind === 'work')!;
    const rows = workDetailRows(work);
    expect(rows.map(c => c.kind)).toEqual(['tool', 'tool-run', 'message', 'tool-run', 'approval', 'tool']);
    expect(rows[0].d.id).toBe('call-1');
    expect(rows[1].children?.map(c => c.d.id)).toEqual(['r1', 'r2', 'r3']);
    expect(rows[3].children?.map(c => c.d.id)).toEqual(['c1', 'c2']);
});

test('UI-HISTORY sidebar PriorWorkers collapses settled siblings, keeps keyboard button accessible and expands on demand', async () => {
    const s = baseSnapshot();
    const island = s.settings.islands[0].id;
    const options = { model: '', effort: '', permission: 'ask' as const };
    const parent: Thread = { id: 'parent', project: 'p1', island, title: 'Parent', options };
    const active: Thread = {
        id: 'active',
        project: 'p1',
        island,
        title: 'Active worker',
        options,
        delegatedFrom: { thread: parent.id, turn: 't1', depth: 1 },
    };
    const oldWorkers: Thread[] = Array.from({ length: 12 }, (_, i) => ({
        id: 'old-' + i,
        project: 'p1',
        island,
        title: 'Worker ' + i,
        options,
        delegatedFrom: { thread: parent.id, turn: 't1', depth: 1 },
    }));
    s.state.threads = [active, ...oldWorkers, parent];
    s.logs.active = [{ seq: 1, at: 1, threadId: 'active', turnId: 't1', kind: 'turn.started', data: {} }];
    const tree = threadTree(s, 'p1', '', 10);
    const { host } = await mount(
        createElement(ThreadList, {
            nodes: tree,
            render: n => createElement('button', { className: 'thread' }, n.thread.title),
        }),
    );
    expect(host.textContent).toContain('Active worker');
    expect(host.textContent).not.toContain('Worker 0');
    const toggle = host.find(n => n.attrs.class === 'prior-workers-toggle');
    expect(toggle?.tagName).toBe('BUTTON');
    expect(toggle?.attrs['aria-expanded']).toBe('false');
    expect(toggle?.textContent).toContain(tr('collab.previousWorkers', { n: 12 }));

    await click(toggle);
    expect(toggle?.attrs['aria-expanded']).toBe('true');
    expect(host.textContent).toContain('Worker 0');
    expect(host.textContent).toContain('Worker 11');
});

test('UI-HISTORY TaskPlanCard collapses adopted history to title, round, count and open button, keeping candidates, comparisons and risks visible', async () => {
    const s = baseSnapshot();
    const island = s.settings.islands[0];
    const thread: Thread = {
        id: 'coord',
        project: 'p1',
        island: island.id,
        title: 'Coordinator',
        role: 'coordinator',
        task: 'task-1',
        options: { model: '', effort: '', permission: 'ask' },
    };
    const makeBlock = (title: string, turnId: string, seq: number, permission: 'ask' | 'full' = 'ask') => {
        const a1 = {
            ...fresh(island.id, 'A'),
            title: 'Step A',
            brief: 'Do A',
            permission,
            writeScope: ['src/'],
        };
        const a2 = { ...fresh(island.id, 'B'), title: 'Step B', brief: 'Do B', permission, writeScope: [] };
        const raw = '```json\n' + JSON.stringify({ title, assignments: [a1, a2] }) + '\n```';
        const events: Event[] = [
            {
                seq,
                at: seq,
                threadId: thread.id,
                turnId,
                kind: 'message.done',
                data: { id: 'm' + seq, role: 'assistant', text: raw },
            },
            {
                seq: seq + 1,
                at: seq + 1,
                threadId: thread.id,
                turnId,
                kind: 'turn.ended',
                data: { status: 'completed' },
            },
        ];
        return planBlocks(events)[0];
    };
    const round1 = makeBlock('First batch', 't1', 1);
    const round2 = makeBlock('Second batch', 't2', 3);
    const candidate = makeBlock('Third candidate', 't3', 5, 'full');
    const task: Task = {
        id: 'task-1',
        project: 'p1',
        title: 'Main Task',
        goal: 'Goal',
        phase: 'active',
        createdAt: 1,
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 2,
        draftSource: round1.source,
        roundSources: [round2.source],
        assignments: [
            { ...round1.assignments[0], id: 'x1', task: 'task-1', round: 1, attempts: [] },
            { ...round2.assignments[0], id: 'x2', task: 'task-1', key: 'A2', round: 2, attempts: [] },
        ],
    };
    s.state.threads = [thread];
    s.state.tasks = [task];
    const open = vi.fn();
    const wrap = (plan: ReturnType<typeof makeBlock>, overrideTask: Task | undefined = task) =>
        createElement(
            LanguageContext.Provider,
            { value: 'zh-TW' },
            createElement(
                PlanContext.Provider,
                { value: { s, thread, task: overrideTask, open, adopt: async () => {} } },
                createElement(TaskPlanCard, { plan }, createElement('pre', null, plan.raw)),
            ),
        );

    expect(adoptedRoundLabel(round1, task)).toBe(tr('board.round', { n: 1 }));
    expect(adoptedRoundLabel(round2, task)).toBe(tr('board.round', { n: 2 }));

    // Adopted Round 1 renders compactly with title, round, count, open button, anchor and details toggle.
    const { host } = await mount(wrap(round1));
    const card = () => host.id('task-plan-card')!;
    expect(card().attrs['data-compact']).toBe('true');
    expect(card().attrs['data-turn']).toBe('plan:coord:1:0');
    expect(card().textContent).toContain('First batch');
    expect(card().textContent).toContain(tr('board.round', { n: 1 }));
    expect(card().textContent).toContain(countText('cardPlan.count', 2));
    expect(card().textContent).toContain(tr('cardPlan.open'));
    expect(card().textContent).not.toContain('Step A');

    await click(card().find(n => n.attrs.class === 'primary'));
    expect(open).toHaveBeenCalledWith('task-1');

    // Expanding shows full assignments and raw JSON.
    const toggle = () => host.id('task-plan-toggle')!;
    await click(toggle());
    expect(card().attrs['data-compact']).toBeUndefined();
    expect(card().textContent).toContain('Step A');
    expect(card().textContent).toContain(tr('cardPlan.raw'));
    await click(toggle());
    expect(card().attrs['data-compact']).toBe('true');

    // New candidate with risk warnings stays fully visible.
    const candidateHtml = renderToStaticMarkup(wrap(candidate));
    expect(candidateHtml).not.toContain('data-compact="true"');
    expect(candidateHtml).toContain('Step A');
    expect(candidateHtml).toContain(tr('task.batchWarning'));
    expect(candidateHtml).toContain(tr('task.unrestricted'));

    // Unresolved draft or pending comparison stays fully visible.
    const draftHtml = renderToStaticMarkup(wrap(round1, { ...task, phase: 'draft' }));
    expect(draftHtml).not.toContain('data-compact="true"');
    expect(draftHtml).toContain(tr('task.pendingPlan'));
    const compareHtml = renderToStaticMarkup(
        wrap(round2, { ...task, draftOffer: { turn: 't2', raw: round2.raw, source: round2.source } }),
    );
    expect(compareHtml).not.toContain('data-compact="true"');
    expect(compareHtml).toContain(tr('task.comparePlan'));
});

test('UI-HISTORY RelaySegment collapses multi-relay history while preserving tears, anchors, menu, verbatim text and skipping removed plans', async () => {
    const s = baseSnapshot();
    const [codex, claude] = s.settings.islands;
    const options = { model: '', effort: '', permission: 'ask' as const };
    const a: Thread = { id: 'a', project: 'p1', island: claude.id, title: 'Seg A', options, relayTo: 'b' };
    const b: Thread = {
        id: 'b',
        project: 'p1',
        island: codex.id,
        title: 'Seg B',
        options,
        relayFrom: { thread: 'a', turn: 't1' },
        relayTo: 'c',
    };
    const c: Thread = {
        id: 'c',
        project: 'p1',
        island: claude.id,
        title: 'Seg C',
        options,
        relayFrom: { thread: 'b', turn: 't2' },
    };
    s.state.threads = [a, b, c];
    s.logs.a = [
        { seq: 1, at: 1, threadId: 'a', turnId: 't1', kind: 'turn.started', data: {} },
        {
            seq: 2,
            at: 2,
            threadId: 'a',
            turnId: 't1',
            kind: 'message.done',
            data: { id: 'u1', role: 'user', text: 'Original user text verbatim' },
        },
        {
            seq: 3,
            at: 3,
            threadId: 'a',
            turnId: 't1',
            kind: 'plan',
            data: { id: 'doc', text: '', removed: true },
        },
        {
            seq: 4,
            at: 4,
            threadId: 'a',
            turnId: 't1',
            kind: 'message.done',
            data: { id: 'a1', role: 'assistant', text: 'Original reply verbatim' },
        },
        { seq: 5, at: 5, threadId: 'a', turnId: 't1', kind: 'turn.ended', data: { status: 'completed' } },
    ];
    s.logs.b = [
        {
            seq: 1,
            at: 1,
            threadId: 'b',
            turnId: 't2',
            kind: 'message.done',
            data: { id: 'u2', role: 'user', auto: 'relay', text: 'Handoff note A->B' },
        },
        {
            seq: 2,
            at: 2,
            threadId: 'b',
            turnId: 't2',
            kind: 'message.done',
            data: { id: 'a2', role: 'assistant', text: 'Middle reply' },
        },
    ];

    const menu = vi.fn();
    const { host, rerender } = await mount(
        createElement(
            'div',
            null,
            createElement(RelaySegment, {
                s,
                t: a,
                first: true,
                defaultCollapsed: true,
                menu,
                tool: () => null,
            }),
            createElement(Tear, { s, from: a, to: b }),
        ),
    );
    const seg = () => host.id('relay-segment')!;
    expect(seg().attrs['data-collapsed']).toBe('true');
    expect(seg().find(n => n.attrs['data-turn'] === 'seg:a')).toBeDefined();
    expect(host.id('relay-segment-menu')).toBeDefined();
    expect(host.id('relay-tear')?.textContent).toContain(claude.name + ' → ' + codex.name);
    expect(seg().textContent).not.toContain('Original user text verbatim');

    // Manual expand restores verbatim original text and skips removed Markdown plan docs.
    await click(host.id('relay-segment-toggle'));
    expect(seg().attrs['data-collapsed']).toBe('false');
    expect(seg().textContent).toContain('Original user text verbatim');
    expect(seg().textContent).toContain('Original reply verbatim');
    expect(seg().find(n => n.attrs.class?.includes('plan-card'))).toBeUndefined();

    // Collapse again, then verify deep-link forceOpen opens the segment automatically.
    await click(host.id('relay-segment-toggle'));
    expect(seg().attrs['data-collapsed']).toBe('true');
    await rerender(
        createElement(RelaySegment, {
            s,
            t: a,
            first: true,
            defaultCollapsed: true,
            forceOpen: true,
            menu,
            tool: () => null,
        }),
    );
    expect(seg().attrs['data-collapsed']).toBe('false');
    expect(seg().textContent).toContain('Original user text verbatim');
});

test('UI-HISTORY InboxPage groups multi pure completion notices by task or project without marking read, keeping unresolved and background items separate', async () => {
    const s = baseSnapshot();
    const island = s.settings.islands[0].id;
    const options = { model: '', effort: '', permission: 'ask' as const };
    s.state.tasks = [
        {
            id: 'task-1',
            project: 'p1',
            title: 'Release v2',
            goal: 'Ship',
            phase: 'active',
            createdAt: 1,
            autoDispatch: true,
            reportToCoordinator: false,
            maxParallel: 2,
            assignments: [],
        },
    ];
    s.state.threads = [
        { id: 't-done-1', project: 'p1', island, title: 'Chat 1', options },
        { id: 't-done-2', project: 'p1', island, title: 'Chat 2', options },
        { id: 't-bg', project: 'p1', island, title: 'Still working', options },
        { id: 't-task-1', project: 'p1', task: 'task-1', island, title: 'Task A', options },
        { id: 't-task-2', project: 'p1', task: 'task-1', island, title: 'Task B', options },
    ];
    s.work = {
        't-bg': [
            {
                id: 'cmd',
                turnId: 'turn',
                origin: 'cmd',
                type: 'command',
                title: 'npm test',
                status: 'running',
                background: true,
                startedAt: 1,
            },
        ],
    };
    const item = (id: string, kind: InboxItem['kind'], patch: Partial<InboxItem>): InboxItem => ({
        id,
        key: id,
        kind,
        at: 1000,
        title: 'Title ' + id,
        detail: 'Detail ' + id,
        state: 'open',
        ...patch,
    });
    s.inbox = [
        item('ap', 'approval', { thread: 't-done-1' }),
        item('p-done-1', 'done', { thread: 't-done-1' }),
        item('p-done-2', 'done', { thread: 't-done-2' }),
        item('bg-done', 'done', { thread: 't-bg' }),
        item('task-done-1', 'done', { thread: 't-task-1', task: 'task-1' }),
        item('task-done-2', 'taskDone', { task: 'task-1' }),
    ];

    // t-done-1 has an open approval so its done item stays standalone; p-done-2 is then the sole pure project item.
    const splitWithIssue = groupCompletedInbox(
        s.inbox.filter(i => i.kind === 'done' || i.kind === 'taskDone'),
        s,
    );
    expect(splitWithIssue.standalone.map(i => i.id)).toEqual(['p-done-1', 'bg-done', 'p-done-2']);
    expect(splitWithIssue.folded.map(g => [g.key, g.items.map(i => i.id)])).toEqual([
        ['task:task-1', ['task-done-1', 'task-done-2']],
    ]);

    // Move approval to another thread so both project pure completions group together while bg-done stays separate.
    s.inbox[0].thread = 'unrelated';
    const { host } = await mount(
        createElement(
            LanguageContext.Provider,
            { value: 'zh-TW' },
            createElement(InboxPage, {
                s,
                act: async f => void (await f()),
                go: () => {},
                focus: '',
                now: 61000,
            }),
        ),
    );
    const groups = host.findAll(n => n.attrs['data-testid'] === 'inbox-done-group');
    expect(groups.map(g => g.attrs['data-group'])).toEqual(['task:task-1', 'project:p1']);
    expect(host.find(n => n.attrs.id === 'inbox-ap')).toBeDefined();
    expect(host.find(n => n.attrs.id === 'inbox-bg-done')).toBeDefined();
    expect(host.find(n => n.attrs.id === 'inbox-p-done-1')).toBeUndefined();

    // Expanding and collapsing never dismisses or marks items as read.
    const toggle = groups[1].find(n => n.attrs.class === 'inbox-group-toggle');
    expect(toggle?.attrs['aria-expanded']).toBe('false');
    await click(toggle);
    expect(toggle?.attrs['aria-expanded']).toBe('true');
    expect(host.find(n => n.attrs.id === 'inbox-p-done-1')).toBeDefined();
    expect(host.find(n => n.attrs.id === 'inbox-p-done-2')).toBeDefined();
    expect(coopInbox).not.toHaveBeenCalled();
    expect(s.inbox.every(i => i.state === 'open')).toBe(true);
});

test('UI-STEPS StepSummary replays worker steps, expands struck-through list, hides on clear/end/interrupt and never guesses', async () => {
    const at = (n: number) => todoProgress(workerStepsFixture.slice(0, n), 'worker', 'turn');

    // No model checklist yet -> render nothing, never guess progress.
    expect(at(3)).toBeUndefined();
    const { host, rerender } = await mount(
        createElement(StepSummary, { progress: at(3), threadId: 'worker', turnId: 'turn' }),
    );
    expect(host.id('step-summary')).toBeUndefined();

    // n=4 -> Read · 0/4; n=5 -> Test · 1/4; n=6 duplicate stays Test · 1/4.
    await rerender(createElement(StepSummary, { progress: at(4), threadId: 'worker', turnId: 'turn' }));
    expect(host.id('step-summary')?.textContent).toBe('Read · 0/4');
    await rerender(createElement(StepSummary, { progress: at(5), threadId: 'worker', turnId: 'turn' }));
    expect(host.id('step-summary')?.textContent).toBe('Test · 1/4');
    await rerender(createElement(StepSummary, { progress: at(6), threadId: 'worker', turnId: 'turn' }));
    expect(host.id('step-summary')?.textContent).toBe('Test · 1/4');

    // Click expands checklist with done item marked done (struck through in CSS) and running item marked running.
    await click(host.find(n => n.attrs.class === 'step-summary-toggle'));
    const list = host.id('step-summary-list')!;
    expect(list).toBeDefined();
    const statuses = list
        .findAll(n => n.tagName === 'LI')
        .map(li => [li.attrs['data-status'], li.textContent]);
    expect(statuses).toEqual([
        ['done', '☑Read'],
        ['running', '◐Test'],
        ['pending', '☐Review'],
        ['pending', '☐Report'],
    ]);

    // Clearing the checklist hides the live bar.
    await rerender(createElement(StepSummary, { progress: at(7), threadId: 'worker', turnId: 'turn' }));
    expect(host.id('step-summary')).toBeUndefined();

    // Interruption hides the live bar and leaves historical TodoCard unchecked (never auto-checks pending/running steps).
    const interrupted: Event[] = [
        ...workerStepsFixture.slice(0, 5),
        {
            seq: 8,
            at: 8,
            threadId: 'worker',
            turnId: 'turn',
            kind: 'turn.ended',
            data: { status: 'interrupted' },
        },
    ];
    expect(todoProgress(interrupted, 'worker', 'turn')).toBeUndefined();
    const historical = view(interrupted).cards.find(c => Array.isArray(c.d.todos))!;
    expect(historical.d.todos.map((x: { status: string }) => x.status)).toEqual([
        'done',
        'running',
        'pending',
        'pending',
    ]);

    // Switching thread or starting a new turn resets open state and never leaks previous progress.
    const activeForm = {
        ...at(5)!,
        current: '執行測試',
        todoPlans: [
            { planId: 'a', count: 2 },
            { planId: 'b', count: 2 },
        ],
    };
    await rerender(
        createElement(StepSummary, { progress: activeForm, threadId: 'worker', turnId: 'turn-2' }),
    );
    expect(host.id('step-summary-list')).toBeUndefined();
    expect(host.id('step-summary')?.textContent).toBe('執行測試 · 1/4');
    await click(host.find(n => n.attrs.class === 'step-summary-toggle'));
    expect(host.id('step-summary-list')?.findAll(n => n.attrs['data-plan-break'] === 'true')).toHaveLength(1);

    // Reaching all steps checked (4/4) collapses the expanded list automatically; no running step never guesses next item.
    const allChecked = {
        ...activeForm,
        current: undefined,
        done: 4,
        total: 4,
        todos: activeForm.todos.map(x => ({ ...x, status: 'done' as const })),
    };
    await rerender(
        createElement(StepSummary, { progress: allChecked, threadId: 'worker', turnId: 'turn-2' }),
    );
    expect(host.id('step-summary-list')).toBeUndefined();
    expect(host.id('step-summary')?.textContent).toBe(tr('steps.heading') + ' · 4/4');

    // Empty TodoCard renders nothing.
    expect(renderToStaticMarkup(createElement(TodoCard, { todos: [] }))).toBe('');
});

test('mounted App integrates live StepSummary, removed plan suppression, grouped work runs, WorkPanel tool runs and multi-relay collapse', async () => {
    const s = baseSnapshot();
    const [codex, claude] = s.settings.islands;
    const options = { model: '', effort: '', permission: 'ask' as const };
    const worker: Thread = { id: 'worker', project: 'p1', island: claude.id, title: 'Worker', options };
    const other: Thread = { id: 'other', project: 'p1', island: codex.id, title: 'Other', options };
    const segA: Thread = {
        id: 'seg-a',
        project: 'p1',
        island: claude.id,
        title: 'Seg A',
        options,
        relayTo: 'seg-b',
    };
    const segB: Thread = {
        id: 'seg-b',
        project: 'p1',
        island: codex.id,
        title: 'Seg B',
        options,
        relayFrom: { thread: 'seg-a', turn: 't1' },
        relayTo: 'seg-c',
    };
    const segC: Thread = {
        id: 'seg-c',
        project: 'p1',
        island: claude.id,
        title: 'Seg C',
        options,
        relayFrom: { thread: 'seg-b', turn: 't2' },
    };
    s.state.threads = [worker, other, segA, segB, segC];
    s.logs = {
        worker: [
            ...workerStepsFixture.slice(0, 5),
            {
                seq: 6,
                at: 6,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'plan',
                data: { id: 'doc', text: '', removed: true },
            },
            {
                seq: 7,
                at: 7,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'work.updated',
                data: {
                    id: 'j1',
                    origin: 'j1',
                    turnId: 'turn',
                    type: 'subagent',
                    title: 'First job',
                    status: 'completed',
                    background: true,
                    startedAt: 1,
                    endedAt: 2,
                },
            },
            {
                seq: 8,
                at: 8,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'tool.done',
                data: { id: 'r1', parent: 'j1', type: 'read', title: 'Read 1' },
            },
            {
                seq: 9,
                at: 9,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'tool.done',
                data: { id: 'r2', parent: 'j1', type: 'read', title: 'Read 2' },
            },
            {
                seq: 10,
                at: 10,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'work.updated',
                data: {
                    id: 'j2',
                    origin: 'j2',
                    turnId: 'turn',
                    type: 'subagent',
                    title: 'Second job',
                    status: 'completed',
                    background: true,
                    startedAt: 2,
                    endedAt: 3,
                },
            },
        ],
        other: [{ seq: 1, at: 1, threadId: 'other', turnId: 't1', kind: 'turn.started', data: {} }],
        'seg-a': [
            {
                seq: 1,
                at: 1,
                threadId: 'seg-a',
                turnId: 't1',
                kind: 'message.done',
                data: { id: 'm1', role: 'user', text: 'Alpha verbatim' },
            },
        ],
        'seg-b': [
            {
                seq: 1,
                at: 1,
                threadId: 'seg-b',
                turnId: 't2',
                kind: 'message.done',
                data: { id: 'm2', role: 'assistant', text: 'Beta verbatim' },
            },
        ],
        'seg-c': [
            {
                seq: 1,
                at: 1,
                threadId: 'seg-c',
                turnId: 't3',
                kind: 'message.done',
                data: { id: 'm3', role: 'assistant', text: 'Gamma live' },
            },
        ],
    };
    s.work = {
        worker: [
            {
                id: 'j1',
                origin: 'j1',
                turnId: 'turn',
                type: 'subagent',
                title: 'First job',
                status: 'completed',
                background: true,
                startedAt: 1,
                endedAt: 2,
            },
            {
                id: 'j2',
                origin: 'j2',
                turnId: 'turn',
                type: 'subagent',
                title: 'Second job',
                status: 'completed',
                background: true,
                startedAt: 2,
                endedAt: 3,
            },
        ],
    };
    appSnapshot = s;
    const { host } = await mount(appElement);

    // Live StepSummary shows Test · 1/4; removed plan card is not rendered; 2 adjacent completed works fold into work-run.
    expect(host.id('step-summary')?.textContent).toBe('Test · 1/4');
    expect(host.id('plan-card')).toBeUndefined();
    expect(host.id('work-run')).toBeDefined();

    // Opening j1 in WorkPanel groups its 2 inner read tools into a tool-run inside panel-steps.
    await click(host.find(n => n.attrs.class === 'work-open' && n.attrs.title === 'First job'));
    expect(host.id('panel-detail')?.find(n => n.attrs.class === 'tool tool-run')).toBeDefined();

    // Switching to another thread hides stale steps immediately.
    await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
    expect(host.id('step-summary')).toBeUndefined();

    // Switching back and ending the turn hides StepSummary.
    await act(async () => emit({ navigate: { type: 'thread', id: 'worker' } }));
    expect(host.id('step-summary')?.textContent).toBe('Test · 1/4');
    await act(async () =>
        emit({
            event: {
                seq: 11,
                at: 11,
                threadId: 'worker',
                turnId: 'turn',
                kind: 'turn.ended',
                data: { status: 'completed' },
            },
        }),
    );
    expect(host.id('step-summary')).toBeUndefined();

    // Multi-relay seg-c starts with both earlier segments collapsed and both tears visible.
    await act(async () => emit({ navigate: { type: 'thread', id: 'seg-c' } }));
    const segments = host.findAll(n => n.attrs['data-testid'] === 'relay-segment');
    expect(segments.map(seg => [seg.attrs['data-thread'], seg.attrs['data-collapsed']])).toEqual([
        ['seg-a', 'true'],
        ['seg-b', 'true'],
    ]);
    expect(host.findAll(n => n.attrs['data-testid'] === 'relay-tear')).toHaveLength(2);
    expect(host.textContent).not.toContain('Alpha verbatim');

    // Navigating directly to earlier segment seg-a opens head seg-c and expands seg-a automatically.
    await act(async () => emit({ navigate: { type: 'thread', id: 'seg-a' } }));
    const afterJump = host.findAll(n => n.attrs['data-testid'] === 'relay-segment');
    expect(afterJump.map(seg => [seg.attrs['data-thread'], seg.attrs['data-collapsed']])).toEqual([
        ['seg-a', 'false'],
        ['seg-b', 'true'],
    ]);
    expect(host.textContent).toContain('Alpha verbatim');
});

test('all 8 languages render the new UI-HISTORY and UI-STEPS labels cleanly', () => {
    for (const lang of languages) {
        setLanguage(lang);
        expect(countText('work.completedGroup', 5)).toContain('5');
        expect(t(lang, 'collab.previousWorkers', { n: 12 })).toContain('12');
        expect(countText('cardPlan.count', 4)).toContain('4');
        expect(t(lang, 'cardPlan.details').trim().length).toBeGreaterThan(0);
        expect(t(lang, 'cardPlan.collapse').trim().length).toBeGreaterThan(0);
        expect(countText('relay.segmentMessages', 3)).toContain('3');
        expect(countText('inbox.completedGroup', 2)).toContain('2');
        expect(t(lang, 'steps.heading').trim().length).toBeGreaterThan(0);
        expect(t(lang, 'steps.summary', { step: 'Test', done: 1, total: 4 })).toContain('1/4');
    }
});
