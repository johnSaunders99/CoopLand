import { act, createElement, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { Host, click, mount, roots, stubHost } from '../fixtures/renderer-host';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import type { GroupView } from '../../src/shared/group-chat';
import {
    loanTable,
    townDay,
    townEntryId,
    type TownEvent,
    type TownSlot,
    type TownState,
} from '../../src/shared/town';
import type { TeaDraft, TeaPreview, TeaRound } from '../../src/shared/tea';
import { CliVersion } from '../../src/renderer/cli-version';
import { t } from '../../src/shared/i18n';
import { fresh, type Task } from '../../src/shared/tasks';
import type { CouncilCommand } from '../../src/shared/council';
import type { FloatTarget, Settings, Snapshot, Update } from '../../src/shared/types';

// Mount the real renderer without Electron. Only intercept the entry point's automatic mount
// so each case gets a fresh App and the float can have its own root.
let app: ReactElement;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));
vi.mock('../../src/renderer/islands/assets', async original => ({
    ...(await original<typeof import('../../src/renderer/islands/assets')>()),
    loadAtlas: async () => ({}),
}));
vi.mock('../../src/renderer/islands/town-draw', () => ({ loadTownArt: async () => ({}), drawTown: vi.fn() }));

const listeners = new Set<(u: Update) => void>();
const emit = (u: Update) => listeners.forEach(f => f(u));
let s: Snapshot;
let park: TownState, preview: TeaPreview;
const api = {
    life: { read: async () => ({ affinity: {}, placements: [], purchases: [], announcements: [] }) },
    town: {
        read: async () => park,
        place: vi.fn(async (id: string, slot: TownSlot | null) => {
            park = {
                ...park,
                items: park.items.map(i => (i.id === id ? { ...i, slot: slot ?? undefined } : i)),
            };
            return park;
        }),
        remember: vi.fn(),
    },
    tea: {
        read: vi.fn(async () => null),
        on: () => () => {},
        preview: vi.fn(async (d: TeaDraft) => {
            const { teaChoices } = await import('../../src/shared/tea');
            return (preview = {
                ...d,
                id: 'preview',
                directive: t('zh-TW', 'tea.directive'),
                seats: d.seats.map(k => teaChoices(s).find(c => c.key === k)!),
            });
        }),
        start: vi.fn(async (): Promise<TeaRound> => ({
            ...preview,
            seats: preview.seats.map((c, i) => ({ ...c, status: 'done', text: 'Reply ' + i })),
        })),
    },
    snapshot: async () => s,
    setThreadInSidebar: vi.fn(async (id: string, visible: boolean) => {
        const threads = s.state.threads.map(th =>
            th.id === id ? { ...th, hiddenAttempt: visible ? undefined : 'attempt' } : th,
        );
        s = { ...s, state: { ...s.state, threads } };
        emit({ index: s });
    }),
    previewRecovery: vi.fn(async () => {
        const cfg = { island: 'worker', model: 'test', effort: 'high', access: 'ask', permission: 'ask' };
        return {
            token: 'once',
            islands: ['worker'],
            rows: [
                {
                    task: 'target',
                    assignment: 'a',
                    attempt: 'attempt',
                    turn: 'turn',
                    reason: 'auth',
                    progress: 'partial',
                    action: 'continue',
                    before: cfg,
                    after: cfg,
                },
            ],
        };
    }),
    confirmRecovery: vi.fn(async () => ['a']),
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
    council: vi.fn(async (cmd: CouncilCommand) => {
        if (cmd.op !== 'start') return;
        const c = cmd.setup;
        s = {
            ...s,
            councils: [
                {
                    ...c,
                    id: 'round',
                    round: 1,
                    createdAt: Date.now(),
                    phase: 'deciding',
                    entries: c.seats.map((_, seat) => ({
                        seat,
                        step: 'draft',
                        thread: 'seat' + seat,
                        tokens: 100,
                        round: 1,
                        status: 'completed',
                        text: 'Choice ' + seat,
                    })),
                },
            ],
        };
        emit({ index: s });
        return 'round';
    }),
    task: vi.fn(async () => 'target'),
    workAction: vi.fn(async () => ''),
    settings: vi.fn(async (settings: Settings) => {
        s = { ...s, settings };
        emit({ index: s });
    }),
    floatOpen: vi.fn(async (navigate: FloatTarget) => emit({ navigate })),
    refreshModels: vi.fn(async (_island: string, _force: boolean) => {}),
    reveal: vi.fn(async (_thread: string, _file: string) => ({ revealed: 'file' as const })),
    files: async () => [],
    islandExecutable: async () => '',
    shortcut: async () => ({ exists: false, valid: true }),
    detect: async () => ({}),
    checkpoints: async () => ({}),
    storage: async () => ({}),
    group: { watch() {}, read: async () => ({ groups: [] }) },
};
beforeAll(async () => {
    stubHost(api);
    await import('../../src/renderer/main');
    await import('../../src/renderer/islands/RoomPage');
    await import('../../src/renderer/islands/TownPage');
    await import('../../src/renderer/tea');
});
afterEach(async () => {
    await act(() => roots.splice(0).forEach(root => root.unmount()));
    vi.clearAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

test('ended assignments stay folded until requested, including after the last active card finishes', async () => {
    const page = await start('agent');
    const task = s.state.tasks.find(x => x.id === 'target')!;
    const [a] = task.assignments;
    const toggle = () => page.id('ended-toggle');
    const card = (key: string) => page.find(n => n.attrs['data-key'] === key);
    const update = async () => act(async () => emit({ index: { ...s, state: { ...s.state } } }));
    expect(page.id('tasksummary')).toBeUndefined();
    await click(page.id('board-more'));
    expect(page.id('tasksummary')).toBeDefined();
    expect(toggle()?.attrs['aria-expanded']).toBe('false');
    expect(toggle()?.textContent).toBe(t('zh-TW', 'board.ended') + ' · 1');
    expect(card('A')).toBeUndefined();

    a.round = 1;
    const b = { ...a, id: 'b', key: 'B', attempts: [{ ...a.attempts[0], thread: 'next' }] };
    b.attempts[0].status = 'running';
    task.assignments.push(b);
    await update();
    expect(card('A')).toBeUndefined();
    expect(card('B')?.attrs['data-state']).toBe('running');
    await click(toggle());
    expect(card('A')?.attrs['data-state']).toBe('done');
    b.attempts[0].status = 'completed';
    await update();
    expect(toggle()?.attrs['aria-expanded']).toBe('true');
    expect(toggle()?.textContent).toBe(t('zh-TW', 'board.ended') + ' · 2');
    expect(card('B')?.attrs['data-state']).toBe('done');
    await click(toggle());
    expect(card('A')).toBeUndefined();
    expect(card('B')).toBeUndefined();
    b.attempts[0].status = 'running';
    await update();
    b.attempts[0].status = 'completed';
    await update();
    expect(toggle()?.attrs['aria-expanded']).toBe('false');
    expect(card('B')).toBeUndefined();
    await click(page.id('round-log')?.find(n => n.tagName === 'BUTTON' && n.textContent.startsWith('A')));
    expect(card('A')?.attrs['data-selected']).toBe('true');
    expect(card('B')).toBeUndefined();
    await click(page.button('task.closeDetails'));
    expect(card('A')).toBeUndefined();
    await click(toggle());
    b.round = 2;
    await update();
    expect(page.id('ended-toggle')).toBeUndefined();
    await click(page.id('board-more'));
    expect(toggle()?.attrs['aria-expanded']).toBe('false');
    expect(card('B')).toBeUndefined();
    await click(page.id('round-scope'));
    expect(card('A')).toBeDefined();
    expect(card('B')).toBeDefined();
    await click(toggle());
    // Each completed round now owns its own disclosure, including in the all-rounds view.
    expect(card('A')).toBeDefined();
    expect(card('B')).toBeUndefined();
    await click(
        page.find(
            n =>
                n.attrs['data-testid'] === 'ended-toggle' &&
                n.textContent.includes(t('zh-TW', 'board.round', { n: 1 })),
        ),
    );
    expect(card('A')).toBeUndefined();
    await click(page.id('focus-round-1'));
    expect(page.id('taskline')?.textContent).toContain(t('zh-TW', 'board.round', { n: 1 }));
    expect(card('A')).toBeDefined();
    expect(card('B')).toBeUndefined();
    b.attempts[0].status = 'running';
    await update();
    expect(card('B')?.attrs['data-state']).toBe('running');
    b.round = 3;
    await update();
    expect(page.id('round-delivery')).toBeDefined();
    await click(page.id('board-more'));
    expect(page.id('taskline')?.textContent).toContain(t('zh-TW', 'board.round', { n: 3 }));
    expect(card('A')).toBeUndefined();
    expect(api.task).not.toHaveBeenCalled();
});

test('a collapsed board timeline skips historical SVG, catches up on reopen and resets on task switch', async () => {
    const page = await start('agent');
    await click(page.id('board-more'));
    const chart = () => page.find(n => n.attrs.class === 'timeline');
    const lane = () => chart()?.find(n => n.attrs.class === 'lane-toggle');
    const toggle = async (open: boolean) => {
        const details = page.find(
            n => n.tagName === 'SUMMARY' && n.textContent.startsWith(t('zh-TW', 'board.timeline')),
        )!.parentNode!;
        Object.assign(details, { open });
        await act(async () => Simulate.toggle(details as unknown as HTMLDetailsElement));
    };
    expect(chart()).toBeUndefined();
    await toggle(true);
    expect(lane()?.attrs['aria-expanded']).toBe('false');
    await act(async () => Simulate.click(lane() as unknown as HTMLElement));
    expect(lane()?.attrs['aria-expanded']).toBe('true');
    await toggle(false);
    await act(async () => {
        emit({
            event: {
                threadId: 'work',
                turnId: 'turn',
                seq: 3,
                at: Date.now(),
                kind: 'usage',
                data: { scope: 'final', input: 731 },
            },
        });
        emit({ clock: Date.now() + 2000 });
    });
    expect(chart()).toBeUndefined();
    await toggle(true);
    expect(lane()?.attrs['aria-expanded']).toBe('true');
    expect(page.find(n => n.attrs.class === 'chartkey')?.textContent).toContain('731');
    await act(async () => emit({ navigate: { type: 'task', id: 'other-task' } }));
    expect(chart()).toBeUndefined();
    await toggle(true);
    expect(chart()).toBeDefined();
    expect(lane()).toBeUndefined();
    expect(page.find(n => n.attrs.class === 'chartkey')?.textContent).not.toContain('731');
    expect(api.task).not.toHaveBeenCalled();
});

test('round selection follows board, sidebar and peers; old selected and review threads remain reachable', async () => {
    const page = await start('agent');
    const task = s.state.tasks.find(x => x.id === 'target')!;
    const [a] = task.assignments;
    a.round = 1;
    const second = {
        ...a,
        round: 2,
        id: 'b',
        key: 'B',
        title: 'Next',
        attempts: [{ ...a.attempts[0], thread: 'next' }],
    };
    task.assignments.push(second);
    s.state.threads.push({ ...s.state.threads[0], id: 'next', assignment: 'b', title: 'Next' });
    const update = async () => act(async () => emit({ index: { ...s, state: { ...s.state } } }));
    await update();
    await click(page.id('board-more'));
    const sidebar = () => page.find(n => n.attrs.class === 'tasknav')!;
    const old = () =>
        sidebar().find(n => n.attrs.class?.startsWith('thread') && n.textContent.includes('Review'));
    expect(page.id('taskline')?.textContent).toContain('1/1');
    expect(sidebar().textContent).toContain(t('zh-TW', 'board.round', { n: 2 }));
    expect(old()).toBeUndefined();
    await click(page.id('round-scope'));
    expect(sidebar().textContent).toContain('2/2');
    await act(async () => emit({ navigate: { type: 'task', id: task.id } }));
    expect(page.id('board-more')).toBeDefined();
    expect(page.id('round-log')).toBeUndefined();
    expect(old()).toBeUndefined();
    await click(page.id('board-more'));
    await click(page.id('round-scope'));
    await click(old());
    const peers = () => page.id('peer-switch')!;
    await click(peers().button('board.currentRound'));
    expect(peers().find(n => n.attrs['aria-pressed'] === 'true')?.textContent).toBe('A');
    expect(old()).toBeDefined();
    await click(peers().button('board.coordinatorShort'));
    expect(old()).toBeUndefined();
    a.gate = 'review';
    await update();
    expect(old()?.textContent).toContain(t('zh-TW', 'task.manualReview'));
    expect(old()?.find(n => n.attrs['data-tone'] === 'wait')).toBeDefined();
    a.attempts[0].status = 'missing';
    await update();
    expect(old()?.textContent).toContain(t('zh-TW', 'inbox.missingDeliverables'));
    a.attempts[0].status = 'failed';
    a.attempts[0].failure = { reason: 'auth', progress: 'partial' };
    await update();
    expect(old()?.textContent).toContain(t('zh-TW', 'recovery.auth'));
    expect(old()?.find(n => n.attrs['data-tone'] === 'wait')).toBeDefined();
    a.attempts[0].status = 'completed';
    delete a.attempts[0].failure;
    await update();
    expect(peers()).toBeUndefined(); // Coordinator history lives under Work, not in a peer wall.
    await click(page.id('work-chip'));
    const row = page.id('work-panel')?.find(n => n.attrs['data-work'] === 'assignment-a');
    await click(row?.button('inbox.openTask'));
    expect(page.find(n => n.attrs['data-key'] === 'A')?.attrs['data-selected']).toBe('true');
    expect(api.task).not.toHaveBeenCalled();
});

test('selecting the previous attempt keeps the pending retry accessible without starting a round', async () => {
    const page = await start('agent');
    const task = s.state.tasks.find(x => x.id === 'target')!;
    const [a] = task.assignments;
    a.round = 1;
    a.attempts.push({
        ...a.attempts[0],
        id: 'retry',
        thread: 'again',
        n: 2,
        kind: 'redispatch',
        status: 'running',
    });
    s.state.threads.push({ ...s.state.threads[0], id: 'again' });
    await act(async () => {
        emit({ index: { ...s, state: { ...s.state } } });
        emit({ navigate: { type: 'thread', id: 'work' } });
    });
    const peers = page.id('peer-switch')!;
    expect(peers.find(n => n.attrs['aria-pressed'] === 'true')?.textContent).toContain('A · ');
    expect(peers.button('board.allRounds')).toBeUndefined();
    await click(peers.find(n => n.attrs.title?.includes('A Review')));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'again' });
});

test('sidebar removal switches to the retry; opening history and restoring its row are separate actions', async () => {
    const page = await start('agent');
    const [a] = s.state.tasks.find(x => x.id === 'target')!.assignments;
    const [old] = s.state.threads;
    old.title = 'Old attempt';
    old.titleIsCustom = true;
    a.attempts[0].status = 'failed';
    s.logs.work[1].data.status = 'failed';
    a.attempts.push({
        ...a.attempts[0],
        id: 'retry',
        thread: 'again',
        n: 2,
        kind: 'redispatch',
        status: 'running',
    });
    s.state.threads.push({ ...old, id: 'again', title: 'Current attempt' });
    await act(async () => {
        emit({ index: { ...s, state: { ...s.state } } });
        emit({ navigate: { type: 'thread', id: old.id } });
    });
    const sidebar = () => page.find(n => n.tagName === 'ASIDE')!;
    const row = (name: string) => sidebar().find(n => n.tagName === 'BUTTON' && n.textContent.includes(name));
    vi.stubGlobal('innerWidth', window.innerWidth);
    vi.stubGlobal('innerHeight', window.innerHeight);
    await act(async () => Simulate.contextMenu(row(old.title) as unknown as HTMLElement));
    expect(page.button('polish.delete')).toBeUndefined();
    await click(page.button('polish.hidePrior'));
    expect(api.setThreadInSidebar).toHaveBeenCalledWith(old.id, false);
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'again' });
    expect(row(old.title)).toBeUndefined();
    expect(row('Current attempt')).toBeDefined();
    expect(row('Notes')).toBeDefined();
    await act(async () => emit({ index: { ...s, verifyingThreads: [old.id] } }));
    expect(row(old.title)).toBeDefined();
    await act(async () => emit({ index: { ...s, verifyingThreads: [], checkpointQueue: [old.project] } }));
    expect(row(old.title)).toBeUndefined();
    const details = async () => {
        await click(named(page, 'chat.backToTaskBoard'));
        await click(page.id('board-more'));
        const title = page.find(n => n.attrs['data-key'] === 'A')!.find(n => n.tagName === 'BUTTON')!;
        await click(Object.assign(title, { closest: () => title }));
        return page.find(n => n.attrs.class === 'attempt')!;
    };
    await click((await details()).button('inbox.openThread'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: old.id });
    expect(row(old.title)).toBeUndefined();
    await click((await details()).button('polish.restorePrior'));
    expect(api.setThreadInSidebar).toHaveBeenLastCalledWith(old.id, true);
    expect(row(old.title)).toBeDefined();
    expect(api.task).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
});

test('stop all targets execution, including an approval but not a paused or archived result', async () => {
    const page = await start('agent');
    const task = s.state.tasks.find(x => x.id === 'target')!;
    const [a] = task.assignments;
    a.round = 1;
    a.attempts[0].status = 'running';
    task.assignments.push({
        ...a,
        id: 'b',
        key: 'B',
        round: 2,
        attempts: [{ ...a.attempts[0], thread: 'paused', status: 'paused' }],
    });
    s.inbox.push({
        id: 'approval',
        key: 'approval',
        thread: 'work',
        title: 'Ask',
        detail: '',
        at: 1,
        kind: 'approval',
        state: 'open',
    });
    await act(async () => {
        emit({ index: { ...s, state: { ...s.state } } });
        emit({
            stream: ['running', 'completed'].map((status, i) => ({
                seq: i + 1,
                at: i + 1,
                threadId: 'plan',
                turnId: 't',
                kind: 'work.updated' as const,
                data: {
                    id: 'native' + i,
                    turnId: 't',
                    origin: 'native' + i,
                    type: 'subagent',
                    title: 'Native',
                    status,
                    background: true,
                    startedAt: i,
                },
            })),
        });
        emit({ navigate: { type: 'thread', id: 'plan' } });
    });
    await click(page.id('work-chip'));
    const panel = page.id('work-panel')!;
    expect(panel.find(n => n.attrs['data-section'] === 'attention')?.textContent).toContain(
        t('zh-TW', 'task.awaitingApproval'),
    );
    await click(panel.find(n => n.attrs.class === 'history-toggle'));
    expect(api.workAction).not.toHaveBeenCalled();
    expect(api.task).not.toHaveBeenCalled();
    await click(panel.button('work.stopAll'));
    expect(api.workAction.mock.calls).toEqual([['plan', 'native0', 'stop']]);
    expect(api.task.mock.calls).toEqual([
        [{ op: 'action', task: 'target', assignment: 'a', action: 'stop' }],
    ]);
});

test('message deep link past 40, paging, child return and a selected job finishing keep the row in view', async () => {
    const page = await start('agent');
    const child = {
        ...s.state.threads[2],
        id: 'child',
        title: 'Child',
        delegatedFrom: { thread: 'other', turn: 'base', depth: 1 },
    };
    s.state.threads.push(child);
    const job = (i: number, status = 'completed') => ({
        seq: i + 1,
        at: i + 1,
        threadId: 'other',
        turnId: 'base',
        kind: 'work.updated' as const,
        data: {
            id: 'w' + i,
            turnId: 'base',
            origin: 'w' + i,
            type: 'subagent',
            background: true,
            startedAt: i,
            endedAt: i + 1,
            title: 'Job ' + i,
            status,
            ...(i === 0 ? { worker: 'child' } : {}),
        },
    });
    await act(async () => {
        emit({ index: { ...s, state: { ...s.state } } });
        emit({ stream: Array.from({ length: 57 }, (_, i) => job(i, i === 56 ? 'running' : 'completed')) });
        emit({ navigate: { type: 'thread', id: 'other' } });
    });
    const panel = () => page.id('work-panel')!;
    const row = (id: string) => panel().find(n => n.attrs['data-work'] === id);
    const scroll = vi.spyOn(Host.prototype, 'scrollIntoView');
    try {
        await click(page.find(n => n.attrs.class === 'work-open' && n.attrs.title === 'Job 0'));
        expect(row('w0')?.attrs.class).toBe('panel-item on');
        expect(scroll.mock.instances).toContain(row('w0')!.firstChild);
        expect(row('w1')).toBeUndefined();
        await click(panel().button('work.earlier'));
        await click(panel().button('work.earlier'));
        expect(row('w1')).toBeDefined();
        await click(panel().id('panel-detail')?.button('collab.open'));
        await click(page.id('back-to-parent'));
        expect(row('w0')?.attrs.class).toBe('panel-item on');
        expect(row('w1')).toBeDefined();
        await click(row('w56')?.firstChild);
        await act(async () => emit({ event: { ...job(56), seq: 58 } }));
        expect(row('w56')?.attrs.class).toBe('panel-item on');
        expect(panel().button('work.latest')).toBeDefined();
        expect(
            panel()
                .id('panel-detail')
                ?.find(n => n.tagName === 'CODE'),
        ).toBeUndefined();
        expect(api.task).not.toHaveBeenCalled();
    } finally {
        scroll.mockRestore();
    }
});

const named = (page: Host, key: string) =>
    page.find(n => n.tagName === 'BUTTON' && n.attrs['aria-label'] === t('zh-TW', key));
async function start(mode: Settings['mode'] = 'island', pausedUntil?: number) {
    park = { items: [{ id: loanTable, item: 'teaTable' }], journal: [] };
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
    if (pausedUntil) {
        worker.provider = 'claude';
        s.state.threads[0].options = { ...options, model: 'claude-opus-5-5' };
        task.assignments[0].attempts[0].status = 'paused';
        s.logs.work[1].data.status = 'limit';
        s.quota = {
            worker: {
                provider: 'claude',
                island: 'worker',
                allowed: false,
                source: 'claude-event',
                observedAt: at,
                windows: [
                    { id: 'five_hour', label: '5h', usedPct: 102, resetsAt: pausedUntil },
                    {
                        id: 'seven_day_sonnet',
                        label: 'Sonnet',
                        usedPct: 100,
                        resetsAt: pausedUntil + 86400000,
                    },
                ],
            },
        };
    }
    return mount(app);
}
test.each(['agent', 'island'] as const)('quota actions stay with the paused composer in %s', async mode => {
    const end = Date.now() + 120000;
    const page = await start(mode, end);
    await act(async () => emit({ navigate: { type: 'thread', id: 'work' } }));
    const panel = () => page.find(n => n.attrs.id === 'chat-options');
    const toggle = () => page.find(n => n.attrs.class === 'pause-toggle');
    expect(page.id('peer-switch')).toBeDefined();
    expect(page.find(n => n.attrs.class === 'chat-notices')?.button('quota.refreshQuota')).toBeUndefined();
    expect(toggle()?.attrs['aria-expanded']).toBe('false');
    await click(toggle());
    expect(panel()?.firstChild?.attrs.class).toBe('pause');
    expect(panel()?.button('inbox.relay')).toBeDefined();
    await click(page.find(n => n.attrs.class === 'chip options-toggle'));
    expect(toggle()?.attrs['aria-expanded']).toBe('false');
    await click(page.find(n => n.attrs.class === 'chip options-toggle'));
    expect(api.quota).not.toHaveBeenCalled();
    expect(api.resume).not.toHaveBeenCalled();
    await click(panel()?.button('quota.refreshQuota'));
    expect(api.quota).toHaveBeenCalledWith('worker', 'refresh');
    await click(panel()?.firstChild?.find(n => n.attrs.class === 'primary'));
    expect(api.resume).toHaveBeenCalledWith('work', { resetOnce: { turn: 'turn', at: end + 60000 } });
    await click(page.id('peer-switch')?.button('board.coordinatorShort'));
    expect(toggle()).toBeUndefined();
    expect(page.find(n => n.attrs.class === 'pause')).toBeUndefined();
});
test('clicking an assistant file label reveals its decoded path in the active thread', async () => {
    const page = await start('agent');
    await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
    await act(async () =>
        emit({
            event: {
                threadId: 'other',
                turnId: 'turn',
                at: Date.now(),
                seq: 1,
                kind: 'message.done',
                data: { role: 'assistant', id: 'm', text: '[art](<E:/demo/art%20pack.zip>)' },
            },
        }),
    );
    await click(page.find(n => n.attrs.class === 'md-local-file'));
    expect(api.reveal).toHaveBeenCalledWith('other', 'E:/demo/art pack.zip');
});

test.each(['island', 'agent'] as const)(
    'park, shop and post office in %s never open a paid discussion',
    async mode => {
        const page = await start(mode);
        if (mode === 'agent') await click(page.id('open-islands'));
        await click(page.id('open-town'));
        expect(api.viewing).toHaveBeenLastCalledWith({ type: 'other' });
        await click(page.id('town-loan'));
        expect(api.town.place).toHaveBeenCalledWith(loanTable, 'park-2');
        await click(page.id('town-park-1'));
        await click(page.id('town-loan'));
        expect(api.town.place).toHaveBeenLastCalledWith(loanTable, 'park-1');
        await click(page.id('town-journal'));
        expect(page.textContent).toContain(t('zh-TW', 'town.noPages'));
        await click(page.id('town-shop'));
        expect(page.id('life-page')).toBeDefined();
        await click(page.id('open-town'));
        await click(page.id('town-tea'));
        expect(page.id('tea-panel')).toBeDefined();
        await click(page.id('tea-close'));
        await click(page.id('town-post'));
        expect(api.viewing).toHaveBeenLastCalledWith({ type: 'inbox' });
        expect(api.tea.start).not.toHaveBeenCalled();
        expect(api.tea.preview).not.toHaveBeenCalled();
        expect(api.send).not.toHaveBeenCalled();
        expect(api.task).not.toHaveBeenCalled();
    },
);

test('the mounted park writes a single local page after a visible visit, not while a modal is open', async () => {
    const { TownPage } = await import('../../src/renderer/islands/TownPage');
    const settings = defaults();
    const view: GroupView = {
        groups: [
            {
                id: 'group',
                title: 'Test',
                createdAt: 0,
                members: settings.islands.map(i => i.id),
                messages: [],
                seq: 0,
                pins: [],
                sessions: {},
            },
        ],
        typing: {},
        personas: {},
        family: {},
        sleepyPct: 75,
        noticeSeen: true,
    };
    const store: TownState = { items: [{ id: loanTable, item: 'teaTable', slot: 'park-2' }], journal: [] };
    const remember = vi.fn(async (e: TownEvent): Promise<TownState> => ({
        ...store,
        journal: [{ ...e, id: townEntryId(e), day: townDay(e.at), characters: ['astra', 'fable'] }],
    }));
    const props = {
        s: {
            settings,
            models: {},
            state: { projects: [], threads: [], tasks: [] },
            inbox: [],
            minuteMs: 60000,
            waits: {},
            logs: {},
        },
        view,
        api: { read: async () => store, place: vi.fn(), remember },
        back: vi.fn(),
        lounge: vi.fn(),
        shop: vi.fn(),
        tea: vi.fn(),
        inbox: vi.fn(),
        openThread: vi.fn(),
    };
    vi.useFakeTimers();
    try {
        const page = await mount(createElement(TownPage, { ...props, paused: true }));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(12000);
        });
        expect(remember).not.toHaveBeenCalled();
        await act(async () => roots.at(-1)!.render(createElement(TownPage, { ...props, paused: false })));
        await click(page.id('town-journal'));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(12000);
        });
        expect(remember).toHaveBeenCalledTimes(1);
        expect(page.id('town-entry')).toBeDefined();
        expect(props.tea).not.toHaveBeenCalled();
    } finally {
        vi.useRealTimers();
    }
});

test('tea opens from the work thread, shares only typed text, appends one answer, and never sends or promotes it', async () => {
    const page = await start('agent');
    await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
    const box = page.find(
        n => n.attrs['aria-label'] === t('zh-TW', 'chat.message'),
    ) as unknown as HTMLTextAreaElement;
    box.value = 'Private notes';
    await act(async () => Simulate.change(box));
    await click(page.id('collab-menu'));
    await click(page.id('open-tea'));
    const field = page.id('tea-topic') as unknown as HTMLTextAreaElement;
    expect(field.value ?? '').toBe('');
    field.value = 'Tea?';
    await act(async () => Simulate.change(field));
    const seats: Host[] = [];
    page.find(n => {
        if (n.attrs['data-testid'] === 'tea-seat') seats.push(n);
        return false;
    });
    expect(seats.length).toBeGreaterThanOrEqual(2);
    for (const seat of seats.slice(0, 2))
        await act(async () => Simulate.change(seat as unknown as HTMLInputElement));
    await click(page.id('tea-preview'));
    expect(api.tea.preview).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'other', topic: 'Tea?', background: '' }),
    );
    expect(api.tea.start).not.toHaveBeenCalled();
    const check = page.id('tea-consent') as unknown as HTMLInputElement;
    check.checked = true;
    await act(async () => Simulate.change(check));
    await click(page.id('tea-start'));
    expect(api.tea.start).toHaveBeenCalledWith({ id: 'preview', consent: true });
    await act(async () => Simulate.change(page.id('tea-quote') as unknown as HTMLInputElement));
    await click(page.id('tea-append'));
    expect(box.value).toMatch(/^Private notes\n\n.*\nReply 0$/);
    expect(api.task).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    await click(page.id('collab-menu'));
    await click(page.id('promote-thread-open'));
    expect(page.id('promote-thread')).toBeDefined();
    await click(page.id('promote-thread')?.button('tray.cancel'));
    expect(api.task).not.toHaveBeenCalled();
});

function expectBoard(page: Host) {
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'task', id: 'target' });
    expect({
        title: page.find(n => n.attrs.class === 'delivery-head')?.textContent,
        results: !!page.id('show-result'),
        chat: !!page.id('island-chat'),
        dock: !!page.id('dock-inbox'),
        modeChanges: api.settings.mock.calls.map(([settings]) => settings.mode),
    }).toEqual({ title: 'Target board', results: true, chat: false, dock: false, modeChanges: [] });
}

test.each(['agent', 'island'] as const)(
    'a newer CLI appears only in island settings, not %s chat',
    async mode => {
        const page = await start(mode);
        const island = s.settings.islands[0];
        const version = '9.1.0';
        s = { ...s, cliVersions: { [island.id]: { version, at: 1 } } };
        await act(async () => {
            emit({ index: s });
            emit({ navigate: { type: 'thread', id: 'other' } });
        });
        expect(page.id('collab-menu')).toBeDefined();
        expect(page.textContent).not.toContain(version);
        const settings = await mount(createElement(CliVersion, { s, island }));
        expect(settings.id('cli-version')?.textContent).toContain(version);
        expect(settings.id('cli-version')?.attrs.class).toContain('is-newer');
    },
);

test.each(['agent', 'island'] as const)(
    'a discussion in %s can use a second proposal or go directly to a task without sending',
    async mode => {
        const page = await start(mode);
        await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
        const box = page.find(
            n => n.attrs['aria-label'] === t('zh-TW', 'chat.message'),
        ) as unknown as HTMLTextAreaElement;
        box.value = 'Keep my notes';
        await act(async () => Simulate.change(box));
        await click(page.id('collab-menu'));
        await click(page.id('open-council'));
        await click(page.id('council-start'));
        expect(api.council).toHaveBeenCalledWith(
            expect.objectContaining({
                op: 'start',
                setup: expect.objectContaining({ origin: 'other', question: 'Keep my notes' }),
            }),
        );
        await click(page.id('council-select-1'));
        const direct = mode === 'agent';
        if (!direct) {
            await click(page.id('council-adopt'));
            expect(box.value).toMatch(/^Keep my notes\n\n.*\nChoice 1$/);
            await click(page.id('collab-menu'));
            await click(page.id('promote-thread-open'));
        } else {
            await click(page.id('council-promote'));
            await click(page.id('promote-thread')?.button('tray.cancel'));
            expect(api.council).toHaveBeenCalledTimes(1);
            expect(api.task).not.toHaveBeenCalled();
            await click(page.id('council-promote'));
        }
        const form = page.id('promote-thread')?.find(n => n.tagName === 'FORM');
        expect(form).toBeDefined();
        await act(async () => Simulate.submit(form as unknown as HTMLFormElement));
        expect(api.task).toHaveBeenCalledWith({
            op: 'fromThread',
            thread: 'other',
            title: 'Notes',
            goal: direct ? 'Choice 1' : box.value,
        });
        expect(api.council).toHaveBeenLastCalledWith({ op: 'adopt', id: 'round', seat: 1, round: 1 });
        expect(api.send).not.toHaveBeenCalled();
        expectBoard(page);
    },
);

test.each(['agent', 'island'] as const)('access is visible before opening options in %s', async mode => {
    const page = await start(mode);
    await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
    expect(page.id('access-toggle')?.textContent).toBe(t('zh-TW', 'chat.askEachTime'));
    expect(page.id('access-toggle')?.attrs['aria-expanded']).toBe('false');
    expect(page.id('model-picker')).toBeUndefined();
    await click(page.id('access-toggle'));
    expect(page.id('access-toggle')?.attrs['aria-expanded']).toBe('true');
    expect(page.id('model-picker')).toBeDefined();
    expect(page.id('permission')?.attrs.class).toBe('access-field');
    const field = page.id('permission') as unknown as HTMLSelectElement;
    field.value = 'full';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        await act(async () => Simulate.change(field));
        expect(page.textContent).toContain(t('zh-TW', 'chat.fullAccessWarning'));
        await act(async () => {
            vi.advanceTimersByTime(4000);
        });
        expect(page.textContent).not.toContain(t('zh-TW', 'chat.fullAccessWarning'));
    } finally {
        vi.useRealTimers();
    }
    await click(page.button('modes.options'));
    expect(page.id('access-toggle')?.textContent).toBe(t('zh-TW', 'chat.fullAccess'));
    expect(page.id('access-toggle')?.attrs['data-mode']).toBe('full');
    expect(page.id('access-toggle')?.attrs['aria-expanded']).toBe('false');
    expect(api.settings).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
});

test('the default access shortcut edits only the chosen island draft and keeps the native selector', async () => {
    await start();
    const { SettingsPane } = await import('../../src/renderer/settings');
    const [native] = s.settings.islands;
    const acp = { ...native, id: 'dsh', provider: 'acp' as const, preset: 'dsh', args: ['--profile', 'acp'] };
    const initial = { ...s.settings, islands: [native, acp] };
    for (const island of initial.islands) {
        const pane = await mount(
            createElement(SettingsPane, {
                snapshot: { ...s, settings: initial },
                initial,
                islandId: island.id,
                api: {
                    ...api,
                    islandExecutable: async () => '',
                    shortcut: async () => ({}),
                } as unknown as import('../../src/shared/types').Api,
                done: () => {},
            }),
        );
        const shortcut = () => pane.find(n => n.attrs.class === 'access-shortcut');
        const label = t('zh-TW', 'settings.switchAccess', {
            mode: t('zh-TW', island === native ? 'chat.fullAccess' : 'models.turbo'),
        });
        expect(shortcut()?.textContent).toBe(label);
        await click(shortcut());
        expect(pane.find(n => n.attrs.class === 'island-access')?.attrs['data-elevated']).toBe('true');
        expect(pane.textContent).toContain(t('zh-TW', 'models.autoDefault'));
        expect(pane.id('model-picker')).toBeDefined();
        expect(pane.id('island-proxy')).toBeDefined();
        await click(shortcut());
        expect(shortcut()?.textContent).toBe(label);
    }
    expect(api.settings).not.toHaveBeenCalled();
});

test('the manual refresh stays next to the model list and only forces that island', async () => {
    await start();
    const { ModelFields } = await import('../../src/renderer/model-fields');
    const island = s.settings.islands[0];
    const pane = await mount(
        createElement(ModelFields, { s, island, model: '', effort: '', settings: true, onChange: () => {} }),
    );
    const refresh = pane.id('model-refresh');
    expect(refresh?.parentNode).toBe(pane.id('model-picker')?.parentNode);
    expect(refresh?.attrs['aria-label']).toBe(t('zh-TW', 'models.refresh'));
    await click(refresh);
    expect(api.refreshModels).toHaveBeenLastCalledWith(island.id, true);
});

test('float details follow normal turns, clear stale counts, and distinguish estimates and missing usage', async () => {
    await start();
    const { FloatBar } = await import('../../src/renderer/islands/FloatBar');
    const at = Date.now();
    const row = { threadId: 'other', at, turnId: 'one' };
    s.logs.other = [
        { ...row, seq: 1, kind: 'turn.started', data: {} },
        { ...row, seq: 2, kind: 'usage', data: { input: 23500, output: 1500 } },
    ];
    const bar = await mount(createElement(FloatBar));
    await act(async () => emit({ float: 'shown' }));
    const detail = () => bar.id('float-island-worker')?.attrs.title;
    expect(detail()).toContain('25,000 token');
    expect(bar.find(n => n.attrs.class === 'float-tag')?.textContent).toContain(
        '2.5 ' + t('zh-TW', 'unit.tenThousand'),
    );
    await click(bar.id('float-compact-toggle'));
    expect(detail()).toContain('25,000 token');
    const next = { ...row, turnId: 'two' };
    await act(async () => emit({ event: { ...next, seq: 3, kind: 'turn.started', data: {} } }));
    expect(detail()).not.toContain('25,000');
    await act(async () =>
        emit({ event: { ...next, seq: 4, kind: 'usage', data: { estimated: true, output: 23 } } }),
    );
    expect(detail()).toContain('≈23');
    await act(async () =>
        emit({ event: { ...next, seq: 5, kind: 'usage', data: { unreported: true, estimatedInput: 42 } } }),
    );
    expect(detail()).toContain(t('zh-TW', 'usage.estimatedInput', { n: '42' }));
    await act(async () => emit({ event: { ...next, seq: 6, kind: 'usage', data: { unreported: true } } }));
    expect(detail()).toContain(t('zh-TW', 'chat.cliDidNotReportUsage'));
    expect(detail()).not.toContain('0 token');
});

test('the float keeps delegated totals separate from the latest turn', async () => {
    await start();
    const { FloatBar } = await import('../../src/renderer/islands/FloatBar');
    const th = s.state.threads.find(t => t.id === 'other')!;
    th.delegatedFrom = { thread: 'plan', turn: 'parent', depth: 1 };
    const at = Date.now(),
        row = { threadId: th.id, turnId: 'one', at };
    s.logs[th.id] = [
        { ...row, seq: 1, kind: 'turn.started', data: {} },
        { ...row, seq: 2, kind: 'usage', data: { input: 230 } },
    ];
    s.work = {
        plan: [
            {
                id: 'job',
                turnId: 'parent',
                origin: 'worker',
                type: 'subagent',
                title: 'Job',
                status: 'running',
                background: true,
                startedAt: at,
                worker: th.id,
                usage: { total: 100000000 },
            },
        ],
    };
    const bar = await mount(createElement(FloatBar));
    await act(async () => emit({ float: 'shown' }));
    const label = bar.id('float-island-worker')?.attrs.title;
    expect(label).toContain(t('zh-TW', 'chat.threadTotal'));
    expect(label).toContain('100,000,000 token');
    expect(label).not.toContain('230');
});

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
    await click(named(page, 'chat.backToTaskBoard'));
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
    await click(named(page, 'board.keepTalking'));
    expect(page.id('room')?.attrs['data-room']).toBe('claude');
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'plan' });
    await click(named(page, 'chat.backToTaskBoard'));
    expectBoard(page);
});

test('work mode: standalone room → assignment → board', async () => {
    const page = await start('agent');
    await click(page.id('open-islands'));
    await click(page.id('island-worker'));
    await click(page.id('room-open'));
    expect(api.viewing).toHaveBeenLastCalledWith({ type: 'thread', id: 'work' });
    await click(named(page, 'chat.backToTaskBoard'));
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
    await click(named(page, 'chat.backToTaskBoard'));
    expectBoard(page);
    expect(page.firstChild?.attrs.class).not.toContain('focus-mode');
    await click(page.id('mode-agent'));
    expect(page.id('mode-agent')?.attrs['aria-pressed']).toBe('true');
    await click(page.id('board-more'));
    expect(page.find(n => n.attrs.class === 'taskgoal')?.textContent).toBe('Target goal');
});

test.each(['agent', 'island'] as const)(
    'settings retain unsaved access until explicit discard or save in %s',
    async mode => {
        const page = await start(mode);
        const prefs = () => page.find(n => n.tagName === 'BUTTON' && n.attrs.class === 'prefs');
        const elevated = () => page.find(n => n.attrs.class === 'island-access')?.attrs['data-elevated'];
        const confirm = vi.fn(() => false);
        window.confirm = confirm;
        await click(prefs());
        await click(page.find(n => n.attrs.class === 'access-shortcut'));
        expect(elevated()).toBe('true');
        expect(page.textContent).toContain(t('zh-TW', 'settings.unsaved'));
        await act(async () => emit({ navigate: { type: 'thread', id: 'other' } }));
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(elevated()).toBe('true');
        expect(api.settings).not.toHaveBeenCalled();
        confirm.mockReturnValueOnce(true);
        await click(prefs());
        expect(page.id('default-permission')).toBeUndefined();
        await click(prefs());
        expect(elevated()).toBe('false');
        await click(page.find(n => n.attrs.class === 'access-shortcut'));
        await click(page.button('settings.saveSettings'));
        expect(api.settings).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledTimes(2);
        await click(prefs());
        expect(elevated()).toBe('true');
    },
);

test('board: one source preview, one confirmation, then no recovery for the completed assignment', async () => {
    const page = await start();
    const task = s.state.tasks.find(t => t.id === 'target')!;
    const r = task.assignments[0].attempts[0];
    r.status = 'failed';
    r.failure = { reason: 'auth', progress: 'partial' };
    s = { ...s, loginBlocked: ['worker'] };
    await act(async () => {
        emit({ index: s });
        emit({ navigate: { type: 'task', id: task.id } });
    });
    await click(page.id('board-more'));
    await click(page.button('board.login'));
    expect(api.previewRecovery).toHaveBeenCalledWith({ island: 'worker' });
    expect(api.confirmRecovery).not.toHaveBeenCalled();
    const panel = () => page.find(n => n.attrs.class === 'recovery-panel panel');
    const confirm = panel()?.find(n => n.attrs.class === 'primary')!;
    expect(confirm.textContent).toBe(t('zh-TW', 'board.retry', { n: 1 }));
    await act(async () => {
        Simulate.click(confirm as unknown as HTMLElement);
        Simulate.click(confirm as unknown as HTMLElement);
    });
    expect(api.confirmRecovery).toHaveBeenCalledTimes(1);
    expect(api.confirmRecovery).toHaveBeenCalledWith({
        token: 'once',
        confirmed: true,
        uncertain: [],
        full: [],
    });
    await click(panel()?.button('chat.close'));
    r.status = 'completed';
    s = { ...s, state: { ...s.state } };
    await act(async () => emit({ index: s }));
    expect(page.button('board.login')).toBeUndefined();
    expect(page.button('task.redispatch')).toBeUndefined();
    expect(api.task).not.toHaveBeenCalled();
});

test('board: a resumed worker invalidates the delete confirmation; stopped tasks retain threads', async () => {
    const page = await start();
    const task = s.state.tasks.find(t => t.id === 'target')!;
    task.assignments[0].attempts[0].status = 'stopped';
    task.halted = { at: 10, stopped: ['a'] };
    await act(async () => {
        emit({ index: s });
        emit({ navigate: { type: 'task', id: task.id } });
    });
    await click(page.id('board-more'));
    await click(page.button('task.deleteTask'));
    expect(page.textContent).toContain(t('zh-TW', 'board.filesStay'));
    s = { ...s, busyThreads: ['work'] };
    await act(async () => emit({ index: s }));
    expect(page.button('task.confirmDeletion')).toBeUndefined();
    expect(page.button('task.deleteTask')).toBeUndefined();
    s = { ...s, busyThreads: [] };
    await act(async () => emit({ index: s }));
    expect(page.button('task.confirmDeletion')).toBeUndefined();
    await click(page.button('task.deleteTask'));
    await click(page.button('task.confirmDeletion'));
    expect(api.task).toHaveBeenCalledWith({ op: 'delete', task: task.id });
});
