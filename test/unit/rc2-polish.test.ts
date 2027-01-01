import fs from 'node:fs';
import path from 'node:path';
import { act, createElement, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { canRetryImage, ReplyImage } from '../../src/renderer/reply-image';
import { SettingsPane } from '../../src/renderer/settings';
import { Inspection, TaskPage } from '../../src/renderer/task-page';
import { boardState, boardStates, IslandWaits, RecoveryPanel } from '../../src/renderer/task-recovery';
import { languages, setLanguage, t, tr } from '../../src/shared/i18n';
import { pauseLabel } from '../../src/shared/quota';
import { fresh, type Assignment, type Attempt, type Task } from '../../src/shared/tasks';
import type { Api, Settings, Snapshot, Thread, Update } from '../../src/shared/types';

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

class Host extends EventTarget {
    get ownerDocument() {
        return globalThis.document;
    }
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    clientWidth = 1280;
    clientHeight = 800;
    nodeValue = '';
    value = '';
    checked = false;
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
        if (k === 'value') this.value = String(v);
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
    querySelector(sel: string): Host | null {
        if (sel === 'select') return this.find(n => n.tagName === 'SELECT') ?? null;
        if (sel === '.access-field')
            return this.find(n => (n.attrs.class ?? '').includes('access-field')) ?? null;
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { top: 0, left: 0, width: 100, height: 32 };
    }
    focus() {}
    scrollIntoView() {}
    showModal() {}
    close() {}
    closest() {
        return null;
    }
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
const imageMock = vi.fn<[string, string], Promise<unknown>>();
const settingsMock = vi.fn(async (settings: Settings) => {
    appSnapshot = { ...appSnapshot, settings };
    emit({ index: appSnapshot });
});
const api = {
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
    task: vi.fn(async () => 't1'),
    workAction: vi.fn(async () => ''),
    workProcesses: vi.fn(async () => []),
    settings: settingsMock,
    refreshModels: vi.fn(async () => {}),
    files: async () => [true, true],
    islandExecutable: async () => '',
    shortcut: async () => ({ exists: false, valid: true }),
    detect: async () => '',
    checkpoints: {
        diff: async () => ({ rows: [] }),
        patch: async () => '',
        plan: async () => ({ safety: '', rows: [] }),
        restore: async () => {},
        storage: async () => ({ version: '2.40', projects: [] }),
        prune: async () => ({ removed: 0, freed: 0 }),
        clear: async () => {},
    },
    storage: { info: async () => ({ root: 'X:/data', fixed: true }), usage: async () => ({ total: 0 }) },
    proxySource: async () => ({ mode: 'auto' }),
    shellInfo: async () => null,
    group: { watch() {}, read: async () => ({ groups: [] }), images: async () => [] },
    projectView: {
        image: (thread: string, p: string) => imageMock(thread, p),
        list: async () => ({ files: [], truncated: false }),
        read: async () => ({ text: '', truncated: false }),
        action: async () => false,
        changes: async () => ({ rows: [] }),
        sides: async () => ({}),
    },
    platform: 'win32',
} as unknown as Api;

class FakeIntersectionObserver {
    constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() {
        this.cb([{ isIntersecting: true }]);
    }
    disconnect() {}
}

let realCreateRoot: typeof import('react-dom/client').createRoot;
beforeAll(async () => {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
    }));
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), {
            coop: api,
            HTMLIFrameElement: class {},
            innerWidth: 1280,
            innerHeight: 800,
            confirm: () => true,
        }),
    );
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), {
            nodeType: 9,
            body: element('body'),
            documentElement: Object.assign(element('html'), { dataset: {} }),
            createElement: element,
            createElementNS: (_: string, tag: string) => element(tag),
            createTextNode: (text: string) => {
                const n = new Host('#text', 3);
                n.nodeValue = text;
                return n;
            },
            getElementById: () => element('div'),
            querySelector: () => null,
            querySelectorAll: () => [],
        }),
    );
    vi.stubGlobal('localStorage', {
        getItem: () => null,
        setItem() {},
        removeItem() {},
    });
    await import('../../src/renderer/main');
    realCreateRoot = (await vi.importActual<typeof import('react-dom/client')>('react-dom/client'))
        .createRoot;
});
afterEach(() => {
    while (roots.length) act(() => roots.pop()!.unmount());
    listeners.clear();
    imageMock.mockReset();
    settingsMock.mockClear();
    setLanguage('zh-TW');
});
afterAll(() => {
    vi.unstubAllGlobals();
});

async function mount(ui: ReactElement) {
    const host = new Host('DIV');
    const root = realCreateRoot(host as unknown as Element);
    roots.push(root);
    await act(async () => {
        root.render(ui);
        await Promise.resolve();
    });
    return {
        host,
        rerender: async (next: ReactElement) => {
            await act(async () => {
                root.render(next);
                await Promise.resolve();
            });
        },
    };
}
const click = async (node?: Host) => {
    expect(node).toBeDefined();
    await act(async () => {
        Simulate.click(node as unknown as Element);
        await Promise.resolve();
    });
};
const changeSelect = async (node: Host | undefined, value: string) => {
    expect(node).toBeDefined();
    await act(async () => {
        node!.value = value;
        Simulate.change(node as unknown as Element, {
            target: { value } as unknown as EventTarget,
        });
        await Promise.resolve();
    });
};

function makeBoardSnapshot() {
    const settings = defaults('zh-TW');
    settings.mode = 'agent';
    settings.onboarded = true;
    const [codex, claude] = settings.islands;
    const agy = {
        ...structuredClone(codex),
        id: 'agy',
        name: 'Antigravity 島',
        provider: 'acp' as const,
        preset: 'antigravity',
        args: ['acp'],
    };
    settings.islands.push(agy);
    const opts = { model: '', effort: 'high', permission: 'ask' as const };
    const item = (key: string, island: string, patch: Partial<Assignment> = {}): Assignment => ({
        ...fresh(island, key),
        id: 't1-' + key,
        task: 't1',
        title: 'Task ' + key,
        attempts: [],
        ...patch,
    });
    const version = 'b7e1c94a2d0f6e1355aa90c1';
    const r = (id: string, status: Attempt['status'], extra: Partial<Attempt> = {}): Attempt => ({
        id: 'r-' + id,
        n: 1,
        thread: 'th-' + id,
        kind: 'dispatch',
        startedAt: 1000,
        endedAt: status === 'running' ? undefined : 2000,
        turns: ['turn-' + id],
        status,
        ...extra,
    });
    const aA = item('A', claude.id, {
        attempts: [r('A', 'failed', { failure: { reason: 'auth', progress: 'partial' } })],
    });
    const aB = item('B', claude.id);
    const aC = item('C', codex.id, { attempts: [r('C', 'paused')] });
    const aE = item('E', codex.id, {
        gate: 'review',
        attempts: [r('E', 'completed', { reviewVersion: version })],
    });
    const aH = item('H', codex.id, {
        attempts: [r('H', 'failed', { failure: { reason: 'work', progress: 'partial' } })],
    });
    const aL = item('L', codex.id, {
        attempts: [r('L', 'failed', { failure: { reason: 'network', progress: 'unknown' } })],
    });
    const aJ = item('J', claude.id, {
        gate: 'review',
        doneBy: 'user',
        deliverables: ['docs/sitting.png', 'docs/tiny.txt'],
        attempts: [
            r('J', 'completed', {
                reviewVersion: version,
                decisions: [
                    {
                        action: 'pass',
                        by: 'user',
                        at: 3000,
                        attempt: 'r-J',
                        turn: 'turn-J',
                        version,
                        files: [
                            { path: 'docs/sitting.png', size: 48213, mtimeMs: 2500 },
                            { path: 'docs/tiny.txt', size: 512, mtimeMs: 2500 },
                        ],
                    },
                ],
            }),
        ],
    });
    const aK = item('K', codex.id, {
        doneBy: 'user',
        attempts: [
            r('K', 'failed', {
                reviewVersion: version,
                decisions: [
                    {
                        action: 'override',
                        by: 'user',
                        at: 3000,
                        attempt: 'r-K',
                        turn: 'turn-K',
                        version,
                        files: [],
                    },
                ],
            }),
        ],
    });
    const t1: Task = {
        id: 't1',
        project: 'p1',
        title: 'RC2 Board',
        goal: 'Goal',
        createdAt: 100,
        phase: 'active',
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 2,
        assignments: [aA, aB, aC, aE, aH, aL, aJ, aK],
        coordinator: { island: claude.id, thread: 'coord', options: opts },
    };
    const t2: Task = {
        id: 't2',
        project: 'p1',
        title: 'Other Task',
        goal: 'Other',
        createdAt: 100,
        phase: 'active',
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 2,
        assignments: [item('Y', codex.id, { id: 't2-Y', task: 't2' })],
    };
    const makeTh = (id: string, island: string, extra: Partial<Thread> = {}): Thread => ({
        id,
        project: 'p1',
        island,
        title: id,
        remote: 'remote-' + id,
        options: opts,
        ...extra,
    });
    const threads: Thread[] = [
        makeTh('coord', claude.id, { task: 't1', role: 'coordinator' }),
        makeTh('th-A', claude.id, { task: 't1', assignment: aA.id }),
        makeTh('th-C', codex.id, {
            task: 't1',
            assignment: aC.id,
            resetOnce: { turn: 'turn-C', at: 1777777777777, state: 'armed' },
        }),
        makeTh('th-E', codex.id, { task: 't1', assignment: aE.id }),
        makeTh('th-H', codex.id, { task: 't1', assignment: aH.id }),
        makeTh('th-L', codex.id, { task: 't1', assignment: aL.id }),
        makeTh('th-J', claude.id, { task: 't1', assignment: aJ.id }),
        makeTh('th-K', codex.id, { task: 't1', assignment: aK.id }),
    ];
    const s = {
        settings,
        state: { projects: [{ id: 'p1', name: 'Demo', path: 'X:/demo' }], tasks: [t1, t2], threads },
        logs: {},
        models: {},
        inbox: [],
        waits: {},
        work: {},
        minuteMs: 60000,
        loginBlocked: [claude.id],
        quotaHolds: [codex.id],
        quotaWakeups: [
            {
                island: codex.id,
                enabled: true,
                at: 1777777777777,
                status: 'scheduled',
                manual: 'refresh',
                weekly: false,
                assignments: [{ task: 't2', assignment: 't2-Y', key: 'Y', title: 'Task Y', model: '' }],
            },
        ],
    } as unknown as Snapshot;
    return { s, t1, codex, claude, agy, aA, aB, aC, aE, aH, aL, aJ, aK };
}

test('failed startup retries only the snapshot and retains pending tray navigation', async () => {
    appSnapshot = makeBoardSnapshot().s;
    const get = vi.spyOn(api, 'snapshot').mockRejectedValueOnce(new Error('private path'));
    vi.mocked(api.send).mockClear();
    vi.mocked(api.task).mockClear();
    vi.mocked(api.resume).mockClear();
    try {
        const { host } = await mount(appElement);
        expect(host.id('boot-status')?.textContent).toBe(tr('app.cooplandCouldNotOpen'));
        expect(host.textContent).not.toContain('private path');
        await act(async () => emit({ navigate: { type: 'inbox' } }));
        await click(host.id('boot-retry'));
        expect(host.id('boot-status')).toBeUndefined();
        expect(get).toHaveBeenCalledTimes(2);
        expect(listeners.size).toBe(1);
        expect(api.viewing).toHaveBeenLastCalledWith({ type: 'inbox' });
        for (const action of [api.send, api.resume]) expect(action).not.toHaveBeenCalled();
        // The regular task view may check existing reviews as it mounts, but must never start work.
        for (const [command] of vi.mocked(api.task).mock.calls)
            expect(command).toEqual({ op: 'checkReviews', task: 't1' });
    } finally {
        get.mockRestore();
    }
});

test('R2-07: addAssignment is non-primary, uncertain card promotes bordered openThread, card confirms use primary without duplicating board.keep', async () => {
    const { s, t1 } = makeBoardSnapshot();
    const { host } = await mount(
        createElement(TaskPage, {
            s,
            t: t1,
            now: 5000,
            act: async fn => void (await fn()),
            open: () => {},
            leave: () => {},
            answer: () => {},
        }),
    );

    expect(host.id('show-result')).toBeDefined();
    await click(host.id('board-more'));
    const addBtn = host.find(
        n => n.tagName === 'BUTTON' && n.attrs['aria-label'] === tr('task.addAssignment'),
    );
    expect(addBtn).toBeDefined();
    expect(addBtn?.attrs.class ?? '').not.toContain('primary');
    expect(host.findAll(n => n.tagName === 'BUTTON' && (n.attrs.class ?? '').includes('primary'))).toEqual(
        [],
    );

    // Uncertain card L promotes bordered Open Thread as main, not borderless .work-link, and does not duplicate it.
    const cardL = host.find(n => n.attrs['data-key'] === 'L')!;
    const lOpenBtns = cardL.findAll(n => n.tagName === 'BUTTON' && n.textContent === tr('inbox.openThread'));
    expect(lOpenBtns).toHaveLength(1);
    expect(lOpenBtns[0].attrs.class ?? '').not.toContain('work-link');

    // Expanding pass on E results in exactly one primary button on the whole board.
    const cardE = host.find(n => n.attrs['data-key'] === 'E')!;
    await click(cardE.find(n => n.tagName === 'BUTTON' && n.textContent === tr('task.approve')));
    const primariesE = host.findAll(n => n.tagName === 'BUTTON' && (n.attrs.class ?? '').includes('primary'));
    expect(primariesE.map(b => b.textContent)).toEqual([tr('task.approve') + ' E']);
    await click(cardE.find(n => n.tagName === 'BUTTON' && n.textContent === tr('tray.cancel')));

    // Expanding continue on H uses primary for confirm button and avoids repeating board.keep inside .confirm.
    const cardH = host.find(n => n.attrs['data-key'] === 'H')!;
    await click(cardH.find(n => n.tagName === 'BUTTON' && n.textContent === tr('task.continueWork')));
    const confirmBtns = cardH
        .find(n => (n.attrs.class ?? '').includes('confirm'))!
        .findAll(n => n.tagName === 'BUTTON');
    expect(confirmBtns[0].attrs.class).toBe('primary');
    expect(confirmBtns[1].attrs.class ?? '').not.toContain('primary');
    const keepOccurrences = cardH.textContent.split(tr('board.keep')).length - 1;
    expect(keepOccurrences).toBe(1);
});

test('R2-08: settings distinguish immediate vs manual save, provider switch resets safely with notice, composer jumps to island default', async () => {
    const { s, claude } = makeBoardSnapshot();
    const { host } = await mount(
        createElement(SettingsPane, {
            snapshot: s,
            initial: s.settings,
            islandId: claude.id,
            api,
            done: () => {},
        }),
    );

    // Select full access on Claude, then switch provider to ACP -> resets safely (not turbo) with soft notice.
    await changeSelect(host.id('default-permission'), 'full');
    const providerSelect = host.find(
        n =>
            n.tagName === 'SELECT' &&
            n.find(o => o.tagName === 'OPTION' && o.attrs.value === 'acp') !== undefined,
    );
    await changeSelect(providerSelect, 'acp');
    const note = host.id('provider-access-note');
    expect(note?.textContent).toContain(tr('chat.fullAccess'));
    expect(note?.textContent).toContain(tr('chat.useDefaultMode'));
    const accessBox = host.find(n => (n.attrs.class ?? '').includes('island-access'));
    expect(accessBox?.attrs['data-elevated']).toBe('false');

    // Quota tab clearly separates immediate QuotaTimers from manual budget settings.
    await click(host.id('settings-tab-quota'));
    const immediate = host.id('settings-immediate-quota');
    const manual = host.id('settings-manual-quota');
    expect(immediate?.textContent).toContain(tr('settings.saveImmediate'));
    expect(manual?.textContent).toContain(tr('settings.saveManual'));

    // Notify tab separates immediate float settings from manual notification settings.
    await click(host.id('settings-tab-notify'));
    expect(host.id('float-settings')?.textContent).toContain(tr('settings.saveImmediate'));
    expect(host.textContent).toContain(tr('settings.saveManual'));

    // General tab marks island scale as manual save.
    await click(host.id('settings-tab-general'));
    expect(host.find(n => (n.attrs.class ?? '').includes('arch-global-scale'))?.textContent).toContain(
        tr('settings.saveManual'),
    );

    // Mounted App composer shows source (島預設 -> 這串改過) and Edit Island Default opens Settings with highlight.
    const appS = makeBoardSnapshot().s;
    appS.state.threads.push({
        id: 'plain',
        project: 'p1',
        island: claude.id,
        title: 'Plain Chat',
        options: { model: '', effort: '', permission: 'ask' },
    });
    appSnapshot = appS;
    const mounted = await mount(appElement);
    await act(async () => emit({ navigate: { type: 'thread', id: 'plain' } }));
    await click(mounted.host.id('access-toggle'));
    expect(mounted.host.id('access-source')?.textContent).toBe(tr('chat.islandDefault'));
    expect(mounted.host.id('access-toggle')?.textContent).toBe(tr('chat.askEachTime'));
    expect(mounted.host.id('access-toggle')?.attrs.title).toContain(tr('chat.islandDefault'));
    await changeSelect(mounted.host.id('permission'), 'read');
    expect(mounted.host.id('access-source')?.textContent).toBe(tr('chat.threadOverride'));

    await click(mounted.host.id('edit-island-default'));
    const jumpedAccess = mounted.host.find(n => (n.attrs.class ?? '').includes('island-access'));
    expect(jumpedAccess?.attrs['data-highlight']).toBe('true');
    expect(settingsMock).not.toHaveBeenCalled();
});

test('R2-09: reply images only offer refresh for retryable errors, never for tooLarge or badImage', async () => {
    expect(canRetryImage('replyImage.unavailable')).toBe(true);
    expect(canRetryImage('restore.fileChanged')).toBe(true);
    expect(canRetryImage('attach.tooLarge')).toBe(false);
    expect(canRetryImage('panel.badImage')).toBe(false);
    expect(canRetryImage('replyImage.blocked')).toBe(false);

    vi.useFakeTimers();
    try {
        for (const [key, shouldHaveRefresh] of [
            ['attach.tooLarge', false],
            ['panel.badImage', false],
            ['fileAction.unavailable', true],
            ['restore.fileChanged', true],
        ] as const) {
            imageMock.mockRejectedValueOnce(new Error('IPC: ' + tr(key)));
            const { host } = await mount(
                createElement(ReplyImage, {
                    thread: 't1',
                    path: 'art/' + key + '.png',
                    identity: 'id-' + key,
                    alt: key,
                }),
            );
            await act(async () => {
                vi.advanceTimersByTime(100);
                await Promise.resolve();
            });
            const refreshBtn = host.find(
                n => n.tagName === 'BUTTON' && n.textContent.includes(tr('files.refresh')),
            );
            expect(Boolean(refreshBtn), key).toBe(shouldHaveRefresh);
        }
    } finally {
        vi.useRealTimers();
    }
});

test('R2-12: login cards include next-step guide, IslandWaits separates turn vs queue quota badges, zh pause strings have space', () => {
    const { s, t1, aA, aB, aC } = makeBoardSnapshot();
    const stateA = boardState(s, t1, aA);
    const stateB = boardState(s, t1, aB);
    expect(stateA.next).toContain(tr('board.partial'));
    expect(stateA.next).toContain(tr('board.loginGuide', { action: tr('board.login') }));
    expect(stateB.next).toContain(tr('board.notStarted'));
    expect(stateB.next).toContain(tr('board.loginGuide', { action: tr('board.login') }));

    const html = renderToStaticMarkup(
        createElement(IslandWaits, {
            s,
            t: t1,
            choose: () => {},
            states: boardStates(s, t1),
        }),
    );
    expect(html).toContain(tr('board.waitTurnArmed') + ' · 1');
    expect(html).toContain(tr('board.waitQueue') + ' · 1');

    // Without resetOnce armed, paused thread uses board.waitTurn rather than waitTurnArmed.
    delete s.state.threads.find(x => x.id === 'th-C')!.resetOnce;
    const htmlManual = renderToStaticMarkup(
        createElement(IslandWaits, {
            s,
            t: t1,
            choose: () => {},
            states: boardStates(s, t1),
        }),
    );
    expect(htmlManual).toContain(tr('board.waitTurn') + ' · 1');
    expect(htmlManual).not.toContain(tr('board.waitTurnArmed'));

    // Space after {value1} in zh-TW and zh-CN paused quota label.
    const quota = {
        island: 'codex',
        provider: 'codex' as const,
        observedAt: 1000,
        allowed: false,
        source: 'codex-read' as const,
        windows: [{ id: 'p', label: '5 h', usedPct: 100, resetsAt: 61000 }],
    };
    setLanguage('zh-TW');
    expect(pauseLabel(quota, 1000)).toContain('5 h 額度用盡');
    setLanguage('zh-CN');
    expect(pauseLabel(quota, 1000)).toContain('5 h 额度用尽');
});

test('R2-13 & R2-15: override card adds unverified badge, Details uses byteSize, move form avoids fieldset/legend', async () => {
    const { s, t1, aA, aJ, aK } = makeBoardSnapshot();
    const html = renderToStaticMarkup(
        createElement(TaskPage, {
            s,
            t: t1,
            now: 5000,
            initialDetail: aJ.id,
            act: async () => {},
            open: () => {},
            leave: () => {},
            answer: () => {},
        }),
    );
    expect(html).toContain('work-unverified');
    expect(html).toContain(tr('review.unverified'));
    expect(html).toContain('review-record override');
    expect(html).toContain('docs/sitting.png · 47 KB · ');
    expect(html).toContain('docs/tiny.txt · 512 B · ');
    expect(html).not.toContain('48213 B');
    expect(aK.doneBy).toBe('user');

    // R2-15: RecoveryPanel move form renders div.recovery-destination + p.recovery-hint instead of fieldset/legend.
    const panelHtml = renderToStaticMarkup(
        createElement(RecoveryPanel, {
            s,
            t: t1,
            choice: { island: aA.island, assignment: aA.id, move: true },
            close: () => {},
            open: () => {},
        }),
    );
    expect(panelHtml).toContain('<div class="recovery-destination"><p class="recovery-hint">');
    expect(panelHtml).not.toContain('<fieldset');
    expect(panelHtml).not.toContain('<legend');
});

test('C2-H & C2-C integration: live StepSummary suppresses duplicate inline TodoCard, co-thread does not duplicate back button, Inspection omits duplicate key on cards', async () => {
    const { s, t1, claude, codex } = makeBoardSnapshot();
    const aLive: Assignment = {
        ...fresh(codex.id, 'Z'),
        id: 't1-Z',
        task: 't1',
        title: 'Inspected Work',
        attempts: [
            {
                id: 'r-Z',
                n: 1,
                thread: 'th-Z',
                kind: 'dispatch',
                startedAt: 1000,
                turns: ['turn-Z'],
                status: 'running',
            },
        ],
        collaboration: {
            key: 'Z',
            implementer: codex.id,
            permission: 'ask',
            gate: 'auto',
            checkMode: 'reviewer',
            reviewer: claude.id,
            reviewerKey: 'R',
            criteria: ['Clean layout'],
            maxRevisions: 2,
        },
    };
    t1.assignments.push(aLive);
    s.state.threads.push({
        id: 'th-Z',
        project: 'p1',
        island: codex.id,
        title: 'Z · Inspected Work',
        task: 't1',
        assignment: aLive.id,
        options: { model: '', effort: 'high', permission: 'ask' },
    });
    s.logs['th-Z'] = [
        { seq: 1, at: 1, threadId: 'th-Z', turnId: 'turn-Z', kind: 'turn.started', data: {} },
        {
            seq: 2,
            at: 2,
            threadId: 'th-Z',
            turnId: 'turn-Z',
            kind: 'tool.started',
            data: {
                id: 'todo-1',
                type: 'other',
                title: 'TodoWrite',
                todos: [
                    { text: 'Step 1', status: 'done' },
                    { text: 'Step 2', status: 'running' },
                ],
            },
        },
    ];
    appSnapshot = s;
    const { host } = await mount(appElement);

    // Live turn on th-Z: StepSummary visible, duplicate inline .todo-card suppressed inside .conversation.
    await act(async () => emit({ navigate: { type: 'thread', id: 'th-Z' } }));
    expect(host.id('step-summary')?.textContent).toContain('Step 2');
    const conv = host.find(n => (n.attrs.class ?? '').includes('conversation'))!;
    expect(conv.find(n => (n.attrs.class ?? '').includes('todo-card'))).toBeUndefined();

    // Ending turn hides StepSummary and restores historical .todo-card inside .conversation.
    await act(async () =>
        emit({
            event: {
                seq: 3,
                at: 3,
                threadId: 'th-Z',
                turnId: 'turn-Z',
                kind: 'turn.ended',
                data: { status: 'completed' },
            },
        }),
    );
    expect(host.id('step-summary')).toBeUndefined();
    expect(conv.find(n => (n.attrs.class ?? '').includes('todo-card'))).toBeDefined();

    // The compact coordinator strip has one named back icon and no permanent label.
    await act(async () => emit({ navigate: { type: 'thread', id: 'coord' } }));
    const backBtns = host.findAll(
        n => n.tagName === 'BUTTON' && n.attrs['aria-label'] === tr('chat.backToTaskBoard'),
    );
    expect(backBtns).toHaveLength(1);

    // Inspection omits duplicate key prefix on cards (compact=false) and keeps it in compact strip.
    const cardHtml = renderToStaticMarkup(createElement(Inspection, { s, a: aLive }));
    const stripHtml = renderToStaticMarkup(createElement(Inspection, { s, a: aLive, compact: true }));
    expect(cardHtml).not.toContain('<b>Z · ');
    expect(stripHtml).toContain('<b>Z · ');
});

test('R2-10, R2-11, R2-15 CSS rules and all 8 languages cover the polish additions', () => {
    const read = (f: string) => fs.readFileSync(path.join(process.cwd(), 'src/renderer', f), 'utf8');
    const tasksCss = read('tasks.css');
    const chatCss = read('chat.css');
    const modesCss = read('modes.css');
    const recoveryCss = read('task-recovery.css');
    const replyCss = read('reply-image.css');

    expect(tasksCss).toMatch(/\.taskhead\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(tasksCss).toMatch(/\.card-more summary\s*\{[^}]*min-height:\s*28px/);
    expect(tasksCss).toMatch(
        /@container task \(max-width:\s*460px\)[\s\S]*\.workcard > \.work-model\s*\{\s*display:\s*none/,
    );
    expect(recoveryCss).toMatch(/\.wait-tools summary\s*\{[^}]*min-height:\s*28px/);
    expect(chatCss).toMatch(/\.reveal-file\s*\{[^}]*min-width:\s*var\(--ctl-md\)/);
    expect(chatCss).toMatch(/\.cp > \.cp-summary[\s\S]*min-height:\s*26px/);
    expect(chatCss).toMatch(
        /@container chat \(max-width:\s*760px\)[\s\S]*\.send-hint\s*\{[^}]*white-space:\s*normal/,
    );
    expect(modesCss).toMatch(/\.agent-mode \.quota-nav\s*\{[^}]*overflow-y:\s*auto/);
    expect(replyCss).toMatch(/\.reply-image-note\s*\{[^}]*display:\s*inline-flex/);

    const newKeys = [
        'settings.saveImmediate',
        'settings.saveManual',
        'chat.islandDefault',
        'chat.threadOverride',
        'chat.editIslandDefault',
        'board.waitTurnArmed',
        'board.waitTurn',
        'board.waitQueue',
        'review.unverified',
    ] as const;
    for (const lang of languages) {
        for (const k of newKeys) expect(t(lang, k).trim().length, `${lang}:${k}`).toBeGreaterThan(0);
        expect(t(lang, 'board.loginGuide', { action: t(lang, 'board.login') })).toContain(
            t(lang, 'board.login'),
        );
        const reset = t(lang, 'settings.providerAccessReset', { prev: 'A', next: 'B' });
        expect(reset).toContain('A');
        expect(reset).toContain('B');
    }
});
