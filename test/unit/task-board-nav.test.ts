import { act, createElement, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { t } from '../../src/shared/i18n';
import { fresh, type Task } from '../../src/shared/tasks';
import type { FloatTarget, Settings, Snapshot, Update } from '../../src/shared/types';

// Mount the real renderer without Electron. Only intercept the entry point's automatic mount
// so each case gets a fresh App and the float can have its own root.
let app: ReactElement;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
vi.mock('../../src/renderer/islands/assets', async original => ({
    ...(await original<typeof import('../../src/renderer/islands/assets')>()),
    loadAtlas: async () => ({}),
}));

// Minimal ReactDOM host: keep the committed tree and button events, no layout or canvas painting.
class Host extends EventTarget {
    ownerDocument = document;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    clientWidth = 1280;
    clientHeight = 800;
    nodeValue = '';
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
        this.childNodes = [];
        this.nodeValue = text;
    }
    appendChild(n: Host) {
        this.insertBefore(n, null);
    }
    insertBefore(n: Host, before: Host | null) {
        this.removeChild(n);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
    }
    removeChild(n: Host) {
        this.childNodes = this.childNodes.filter(x => x !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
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
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const child of this.childNodes) {
            const hit = child.find(match);
            if (hit) return hit;
        }
    }
    id(id: string) {
        return this.find(n => n.attrs['data-testid'] === id);
    }
    button(key: string) {
        return this.find(n => n.tagName === 'BUTTON' && n.textContent.includes(t('zh-TW', key)));
    }
}

const roots: Root[] = [],
    listeners = new Set<(u: Update) => void>();
const emit = (u: Update) => listeners.forEach(f => f(u));
let s: Snapshot;
const api = {
    snapshot: async () => s,
    watch: (f: (u: Update) => void) => {
        listeners.add(f);
        return () => {
            listeners.delete(f);
        };
    },
    viewing: vi.fn(async () => {}),
    settings: vi.fn(async (settings: Settings) => {
        s = { ...s, settings };
        emit({ index: s });
    }),
    floatOpen: vi.fn(async (navigate: FloatTarget) => emit({ navigate })),
    refreshModels: async () => {},
    files: async () => [],
    group: { watch() {}, read: async () => ({ groups: [] }) },
};
beforeAll(async () => {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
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
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'recent:worker' ? 'other' : null),
        setItem() {},
    });
    await import('../../src/renderer/main');
    await import('../../src/renderer/islands/RoomPage');
});
afterEach(async () => {
    await act(() => roots.splice(0).forEach(root => root.unmount()));
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

async function mount(ui: ReactElement) {
    const { createRoot } = await vi.importActual<typeof import('react-dom/client')>('react-dom/client');
    const host = new Host('DIV'),
        root = createRoot(host as unknown as HTMLElement);
    roots.push(root);
    await act(async () => root.render(ui));
    return host;
}
async function click(button: Host | null | undefined) {
    expect(button?.tagName).toBe('BUTTON');
    await act(async () => Simulate.click(button as unknown as HTMLElement));
}

async function start(mode: Settings['mode'] = 'island') {
    const settings = { ...defaults(), mode, onboarded: true };
    const [worker, planner] = settings.islands;
    worker.id = 'worker';
    planner.id = 'planner';
    const options = { model: '', effort: '', permission: 'ask' as const },
        at = Date.now() - 700000;
    const task: Task = {
        id: 'target',
        title: 'Target board',
        goal: 'Target goal',
        project: 'p',
        createdAt: at,
        phase: 'active',
        maxParallel: 2,
        reportToCoordinator: true,
        autoDispatch: true,
        coordinator: { island: planner.id, thread: 'plan', options },
        assignments: [
            {
                ...fresh(worker.id, 'A'),
                id: 'a',
                task: 'target',
                title: 'Review',
                attempts: [
                    {
                        id: 'attempt',
                        n: 1,
                        kind: 'dispatch',
                        thread: 'work',
                        status: 'completed',
                        startedAt: at,
                        endedAt: at + 650000,
                        turns: ['turn'],
                    },
                ],
            },
        ],
    };
    const common = { project: 'p', task: task.id, options };
    s = {
        settings,
        models: {},
        waits: {},
        work: {},
        minuteMs: 60000,
        inbox: [
            {
                id: 'item',
                key: 'item',
                kind: 'taskDone',
                task: task.id,
                title: task.title,
                detail: '',
                at,
                state: 'open',
            },
        ],
        state: {
            projects: [{ id: 'p', name: 'Project', path: 'X:/project' }],
            tasks: [
                { ...task, id: 'other-task', goal: 'Other goal', coordinator: undefined, assignments: [] },
                task,
            ],
            threads: [
                { ...common, id: 'work', title: 'Review', assignment: 'a', island: worker.id },
                { ...common, id: 'plan', title: 'Plan', role: 'coordinator', island: planner.id },
                { id: 'other', title: 'Notes', project: 'p', options, island: worker.id },
            ],
        },
        logs: {
            other: [],
            plan: [],
            work: [
                { seq: 1, threadId: 'work', turnId: 'turn', at, kind: 'turn.started', data: {} },
                {
                    seq: 2,
                    threadId: 'work',
                    turnId: 'turn',
                    at: at + 650000,
                    kind: 'turn.ended',
                    data: { status: 'completed' },
                },
            ],
        },
    };
    return mount(app);
}
function expectBoard(page: Host) {
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'task', id: 'target' });
    expect({
        goal: page.find(n => n.attrs.class === 'taskgoal')?.textContent,
        chat: !!page.id('island-chat'),
        dock: !!page.id('dock-inbox'),
        modeChanges: api.settings.mock.calls.map(([settings]) => settings.mode),
    }).toEqual({ goal: 'Target goal', chat: false, dock: false, modeChanges: [] });
}

test.each(['IslandsPage', 'RoomPage', 'FloatBar'])('%s → assignment → its board → islands', async entry => {
    const page = await start();
    if (entry === 'IslandsPage') {
        await click(page.find(n => n.attrs.class === 'arch-cards')?.firstChild);
    } else if (entry === 'RoomPage') {
        await click(page.id('island-worker'));
        expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'other' });
        await click(page.id('room-main'));
        await click(page.find(n => n.attrs.class === 'room-bubble')?.button('inbox.openThread'));
    } else {
        const { FloatBar } = await import('../../src/renderer/islands/FloatBar');
        const bar = await mount(createElement(FloatBar));
        await act(async () => emit({ float: 'shown' }));
        await click(bar.id('float-island-worker'));
        expect(api.floatOpen).toHaveBeenCalledWith({ type: 'thread', id: 'work' });
    }
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'work' });
    await click(page.button('chat.backToTaskBoard'));
    expectBoard(page);
    await click(page.button('room.back'));
    expect(page.id('archipelago')).toBeDefined();
});

test.each(['notification', 'inbox'])('%s → board → coordinator in its room → board', async entry => {
    const page = await start();
    if (entry === 'inbox') {
        await click(page.id('island-dock'));
        await click(page.button('inbox.openTask'));
    } else await act(async () => emit({ navigate: { type: 'task', id: 'target' } }));
    expectBoard(page);
    await click(page.button('board.keepTalking'));
    expect(page.id('room')?.attrs['data-room']).toBe('claude');
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'plan' });
    await click(page.button('chat.backToTaskBoard'));
    expectBoard(page);
});

test('work mode: standalone room → assignment → board', async () => {
    const page = await start('agent');
    await click(page.id('open-islands'));
    await click(page.id('island-worker'));
    await click(page.id('room-open'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'work' });
    await click(page.button('chat.backToTaskBoard'));
    expectBoard(page);
    expect(page.id('mode-agent')?.attrs['aria-pressed']).toBe('true');
});

test('switching peers follows the coordinator; focus ends on the board and switching to work keeps it', async () => {
    const page = await start();
    await act(async () => emit({ navigate: { type: 'thread', id: 'work' } }));
    await click(page.id('peer-switch')?.button('board.coordinatorShort'));
    expect(page.id('room')?.attrs['data-room']).toBe('claude');
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'plan' });
    await click(page.button('chat.focus'));
    expect(page.firstChild?.attrs.class).toContain('focus-mode');
    await click(page.button('chat.backToTaskBoard'));
    expectBoard(page);
    expect(page.firstChild?.attrs.class).not.toContain('focus-mode');
    await click(page.id('mode-agent'));
    expect(page.id('mode-agent')?.attrs['aria-pressed']).toBe('true');
    expect(page.find(n => n.attrs.class === 'taskgoal')?.textContent).toBe('Target goal');
});
