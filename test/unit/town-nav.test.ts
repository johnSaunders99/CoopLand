import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults } from '../../src/main/store';
import { allowedAction } from '../../src/main/float-rules';
import { readTown, placeTown, rememberTown } from '../../src/main/town';
import { loanTable } from '../../src/shared/town';
import { TownScene } from '../../src/renderer/islands/town-scene';
import type { Api, Snapshot } from '../../src/shared/types';
import type { GroupView } from '../../src/shared/group-chat';

const bridge = vi.hoisted(() => ({
    exposeInMainWorld: vi.fn(),
    invoke: vi.fn(async (..._args: unknown[]) => undefined),
    on: vi.fn(),
    removeListener: vi.fn(),
}));
vi.mock('electron', () => ({ contextBridge: bridge, ipcRenderer: bridge }));

test('only the main page can place, remember, or invite; preload sends exact arguments and removes listeners', async () => {
    await import('../../src/preload/index');
    const [name, api] = bridge.exposeInMainWorld.mock.calls[0] as [string, Api];
    expect(name).toBe('coop');
    const event = {
        kind: 'tea' as const,
        group: 'g',
        members: ['a', 'b'] as [string, string],
        table: loanTable,
        slot: 'park-2' as const,
        at: 1,
    };
    const draft = { topic: 'Which season?', background: '', seats: ['a', 'b'] },
        consent = { id: 'p', consent: true as const };
    await api.town.read();
    await api.town.place(loanTable, 'park-2');
    await api.town.remember(event);
    const festivals = { enabled: true, christmas: false, newYear: true };
    await api.town.festivals!(festivals);
    await api.tea.read();
    await api.tea.preview(draft);
    await api.tea.start(consent);
    await api.tea.stop('p');
    expect(bridge.invoke.mock.calls).toEqual([
        ['coop:town.read'],
        ['coop:town.place', loanTable, 'park-2'],
        ['coop:town.remember', event],
        ['coop:town.festivals', festivals],
        ['coop:tea.read'],
        ['coop:tea.preview', draft],
        ['coop:tea.start', consent],
        ['coop:tea.stop', 'p'],
    ]);
    for (const [channel] of bridge.invoke.mock.calls) {
        const key = String(channel).slice(5);
        expect(allowedAction('float', true, 'page#float', 'page', key)).toBe(false);
        expect(allowedAction('main', false, 'page', 'page', key)).toBe(false);
        expect(allowedAction('main', true, 'page', 'page', key)).toBe(true);
    }
    const callback = vi.fn(),
        unsubscribe = api.tea.on(callback);
    const [topic, handler] = bridge.on.mock.calls[0];
    expect(topic).toBe('coop:tea');
    handler({ sender: 'private' }, { id: 'p' });
    expect(callback).toHaveBeenCalledWith({ id: 'p' });
    unsubscribe();
    expect(bridge.removeListener).toHaveBeenCalledWith(topic, handler);
});

test('the quiet park goes from an empty wallet to an illustrated diary, without opening a chat', () => {
    const root = tempDir(path.resolve('.cache/test/town-nav-'));
    const settings = defaults('zh-TW');
    // Keep the simulated scene and disk validation on the same local day. Never report a future visit.
    const start = Date.now() - 18_000;
    const s: Snapshot = {
        settings,
        models: {},
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        waits: {},
        inbox: [],
        work: {},
        minuteMs: 60000,
    };
    const group = {
        id: 'g',
        title: 'Park',
        createdAt: start,
        members: settings.islands.map(i => i.id),
        messages: [],
        pins: [],
        seq: 0,
        sessions: {},
    };
    const view: GroupView = {
        groups: [group],
        typing: {},
        family: {},
        noticeSeen: true,
        sleepyPct: 75,
        personas: {},
    };
    const visit = () => {
        const scene = new TownScene();
        const { items, journal } = readTown(root);
        const events = [];
        for (let elapsed = 0; elapsed < 16000; elapsed += 250) {
            const { event } = scene.step({
                s,
                group,
                view,
                items,
                journal,
                now: start + elapsed,
                visible: true,
                reduce: false,
            });
            if (event) {
                events.push(event);
                rememberTown(root, event, settings, s.models, view);
            }
        }
        return events;
    };
    expect(readTown(root).journal).toHaveLength(0);
    placeTown(root, loanTable, 'park-2');
    expect(visit()).toHaveLength(1);
    expect(visit()).toHaveLength(0);
    expect(readTown(root).journal).toMatchObject([
        { group: 'g', table: loanTable, characters: expect.arrayContaining(['fable', 'astra']) },
    ]);
    expect(view.groups[0].messages).toHaveLength(0);
    expect(s.state.threads).toHaveLength(0);
});
