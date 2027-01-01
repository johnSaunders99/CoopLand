import { EventEmitter } from 'node:events';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';
import { tr } from '../../src/shared/i18n';
import type { Api } from '../../src/shared/types';
import { allowedAction } from '../../src/main/float-rules';
import { WindowRecovery } from '../../src/main/window-recovery';
import { tempDir } from '../fixtures/temp-dir';

function windowStub() {
    let visible = false,
        minimized = false,
        destroyed = false;
    const web = Object.assign(new EventEmitter(), {
        invalidate: vi.fn(),
        send: vi.fn(),
        isCrashed: vi.fn(() => false),
    });
    const win = Object.assign(new EventEmitter(), {
        webContents: web,
        isVisible: () => visible,
        isMinimized: () => minimized,
        isDestroyed: () => destroyed,
        show: vi.fn(() => {
            if (visible) return;
            visible = true;
            win.emit('show');
        }),
        focus: vi.fn(),
        hide() {
            visible = false;
            win.emit('hide');
        },
        minimize() {
            minimized = true;
            win.emit('minimize');
        },
        restore() {
            minimized = false;
            win.emit('restore');
        },
        destroy() {
            destroyed = true;
            web.emit('destroyed');
            win.emit('closed');
        },
        loadURL: vi.fn(async (_url: string) => {}),
    });
    return { win, web };
}
function fixture() {
    vi.useFakeTimers();
    const { win, web } = windowStub();
    const dialogs: { options: MessageBoxOptions; answer: (response: number) => void }[] = [];
    const recovery = new WindowRecovery(
        win as unknown as BrowserWindow,
        'page',
        options =>
            new Promise(resolve => dialogs.push({ options, answer: response => resolve({ response }) })),
    );
    const probe = () => web.send.mock.calls.filter(([k]) => k === 'coop:window-probe').at(-1)?.[1];
    const navigation = () => web.send.mock.calls.filter(([k]) => k === 'coop:update');
    const signal = (stage: string) => recovery.signal(stage, 0);
    const ready = () => ['entry', 'snapshot', 'rendering', 'ready'].forEach(signal);
    const start = async () => {
        await recovery.start();
        win.emit('ready-to-show');
        ready();
    };
    return { win, web, recovery, dialogs, probe, navigation, signal, ready, start };
}
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock('electron');
});

test.each(['paint', 'snapshot'])(
    'cold activation waits for the loading UI and paint (%s first)',
    async first => {
        const { recovery, win, signal, web, navigation, dialogs } = fixture();
        await recovery.start();
        recovery.show();
        recovery.show({ type: 'inbox' });
        expect(win.show).not.toHaveBeenCalled();
        signal('entry');
        const paint = () => win.emit('ready-to-show');
        if (first === 'paint') paint();
        else signal('snapshot');
        expect(win.show).not.toHaveBeenCalled();
        if (first === 'paint') signal('snapshot');
        else paint();
        expect(win.show).toHaveBeenCalledOnce();
        expect(win.focus).toHaveBeenCalledOnce();
        expect(web.invalidate).toHaveBeenCalledOnce();
        // This first paint is not a restore. Slow data alone is not a hang.
        vi.advanceTimersByTime(16_000);
        expect(web.send).not.toHaveBeenCalled();
        expect(dialogs).toHaveLength(0);
        signal('rendering');
        signal('ready');
        expect(navigation()).toEqual([['coop:update', { navigate: { type: 'inbox' } }]]);
        expect(win.loadURL).toHaveBeenCalledOnce();
    },
);

test.each([false, true])(
    'a real unresponsive signal at cold snapshot still probes (hidden: %s)',
    async hidden => {
        const { recovery, win, web, signal, dialogs, probe } = fixture();
        await recovery.start();
        signal('entry');
        signal('snapshot');
        if (!hidden) win.emit('ready-to-show');
        web.emit('unresponsive');
        if (hidden) win.emit('ready-to-show');
        vi.advanceTimersByTime(15_000);
        expect(dialogs).toHaveLength(1);
        expect(dialogs[0].options.message).toBe(tr('window.stalled'));
        recovery.signal('present', probe());
        expect(dialogs[0].options.signal?.aborted).toBe(true);
        expect(win.loadURL).toHaveBeenCalledOnce();
    },
);

test('a first paint landing during snapshot transfer must not start a restore timeout', async () => {
    const { recovery, win, signal, dialogs } = fixture();
    await recovery.start();
    signal('entry');
    signal('snapshot');
    win.emit('ready-to-show');
    vi.advanceTimersByTime(15_000);
    expect(dialogs.map(d => d.options.message)).toEqual([]);
    signal('rendering');
    signal('ready');
    expect(recovery.usable).toBe(true);
});

test('no first commit after snapshot: a preload probe alone does not prove the workspace mounted', async () => {
    const { win, recovery, signal, dialogs, probe } = fixture();
    await recovery.start();
    signal('ready');
    expect(recovery.usable).toBe(false);
    signal('entry');
    signal('snapshot');
    win.emit('ready-to-show');
    recovery.show();
    signal('rendering');
    vi.advanceTimersByTime(20_000);
    expect(win.isVisible()).toBe(true);
    recovery.signal('present', probe());
    expect(dialogs[0].options.message).toBe(tr('window.no-frame'));
    expect(dialogs[0].options.signal?.aborted).toBe(false);
    signal('ready');
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('a stall during rendering has only one deadline, without stacked prompts or a reload loop', async () => {
    const { win, web, recovery, signal, dialogs } = fixture();
    await recovery.start();
    win.emit('ready-to-show');
    signal('entry');
    signal('snapshot');
    signal('rendering');
    web.emit('unresponsive');
    vi.advanceTimersByTime(15_000);
    expect(dialogs).toHaveLength(0);
    vi.advanceTimersByTime(120_000);
    expect(dialogs).toHaveLength(1);
    signal('ready');
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('cold start: no entry is distinct from a slow or failed snapshot; late progress voids consent', async () => {
    const { win, recovery, dialogs, signal, navigation } = fixture();
    await recovery.start();
    vi.advanceTimersByTime(19_999);
    expect(win.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(win.show).toHaveBeenCalledOnce();
    expect(dialogs[0].options).toMatchObject({
        message: tr('window.no-entry'),
        defaultId: 0,
        cancelId: 0,
    });
    signal('entry');
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    dialogs[0].answer(1);
    await Promise.resolve();
    signal('snapshot');
    signal('slow');
    vi.advanceTimersByTime(120_000);
    signal('snapshot-failed');
    recovery.show({ type: 'inbox' });
    recovery.signal('present', 1);
    expect(dialogs).toHaveLength(1);
    expect(navigation()).toEqual([]);
    signal('snapshot');
    signal('rendering');
    signal('ready');
    signal('slow');
    expect(recovery.usable).toBe(true);
    expect(navigation()).toEqual([['coop:update', { navigate: { type: 'inbox' } }]]);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('restore, tray, and already visible re-entry redraw; only an explicit destination navigates once', async () => {
    const { win, web, start, probe, navigation, recovery, dialogs } = fixture();
    await start();
    win.minimize();
    win.restore();
    const first = probe();
    recovery.signal('present', first);
    expect(navigation()).toEqual([]);
    win.hide();
    recovery.show({ type: 'thread', id: 'private' });
    recovery.show({ type: 'inbox' });
    recovery.show();
    expect(probe()).toBe(first + 1);
    recovery.signal('empty', first);
    expect(navigation()).toEqual([]);
    recovery.signal('present', probe());
    recovery.signal('present', probe());
    vi.advanceTimersByTime(30_000);
    expect(navigation()).toEqual([['coop:update', { navigate: { type: 'inbox' } }]]);
    expect(dialogs).toHaveLength(0);
    recovery.show(undefined, true);
    recovery.signal('present', probe());
    expect(dialogs[0].options.message).toBe(tr('window.ready'));
    expect(dialogs[0].options.buttons).toEqual([tr('tray.cancel'), tr('window.reload')]);
    expect(dialogs[0].options.defaultId).toBe(0);
    expect(dialogs[0].options.detail).toContain(tr('window.warning'));
    expect(dialogs[0].options.detail).not.toContain('private');
    expect(web.invalidate.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('a brief hang, late probe and responsive event cancel stale dialog actions; re-entry cannot stack prompts', async () => {
    const { start, web, win, recovery, dialogs, probe } = fixture();
    await start();
    web.emit('unresponsive');
    vi.advanceTimersByTime(14_999);
    web.emit('responsive');
    recovery.signal('present', probe());
    vi.advanceTimersByTime(50_000);
    expect(dialogs).toHaveLength(0);
    web.emit('unresponsive');
    vi.advanceTimersByTime(15_000);
    recovery.show();
    recovery.show(undefined, true);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].options.message).toBe(tr('window.stalled'));
    dialogs[0].answer(0);
    await vi.advanceTimersByTimeAsync(1);
    recovery.show(undefined, true);
    expect(dialogs).toHaveLength(2);
    recovery.signal('present', probe());
    dialogs[1].answer(1);
    await Promise.resolve();
    expect(recovery.usable).toBe(true);
    web.emit('unresponsive');
    vi.advanceTimersByTime(15_000);
    web.emit('responsive');
    dialogs[2].answer(1);
    await Promise.resolve();
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('empty DOM and a React failure are not a renderer exit; recovering in place cancels manual reload', async () => {
    const { start, recovery, dialogs, probe, signal, win } = fixture();
    await start();
    recovery.show();
    recovery.signal('empty', probe());
    expect(dialogs[0].options.message).toBe(tr('window.empty'));
    recovery.show();
    recovery.signal('present', probe());
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    signal('render-failed');
    expect(recovery.usable).toBe(false);
    recovery.show(undefined, true);
    recovery.signal('present', probe());
    expect(dialogs[1].options.message).toBe(tr('window.render-failed'));
    signal('ready');
    dialogs[1].answer(1);
    await Promise.resolve();
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('renderer exit in tray: no popup until return; one confirmation loads only the fixed page and preserves inbox', async () => {
    const { start, web, win, recovery, ready, dialogs, navigation } = fixture();
    await start();
    win.hide();
    web.emit('render-process-gone', {}, { reason: 'private', exitCode: 23 });
    web.emit('responsive');
    ready();
    vi.advanceTimersByTime(60_000);
    expect(dialogs).toHaveLength(0);
    expect(recovery.canReceive).toBe(false);
    expect(win.isVisible()).toBe(false);
    recovery.show({ type: 'inbox' });
    recovery.show();
    web.emit('render-process-gone');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].options.message).toBe(tr('window.gone'));
    expect(dialogs[0].options.detail).not.toContain('private');
    expect(win.loadURL).toHaveBeenCalledOnce();
    dialogs[0].answer(1);
    await Promise.resolve();
    recovery.show();
    expect(navigation()).toEqual([]);
    ready();
    vi.advanceTimersByTime(120_000);
    expect(win.loadURL.mock.calls).toEqual([['page'], ['page']]);
    expect(web.listenerCount('render-process-gone')).toBe(1);
    expect(navigation()).toEqual([['coop:update', { navigate: { type: 'inbox' } }]]);
});

test('a crash during IPC preserves the destination, stops probes and waits for manual reload', async () => {
    const { start, web, win, dialogs, recovery, probe, ready } = fixture();
    await start();
    recovery.show({ type: 'inbox' });
    web.send.mockImplementationOnce(() => {
        web.isCrashed.mockReturnValue(true);
        throw Error('frame disconnected');
    });
    expect(() => recovery.signal('present', probe())).not.toThrow();
    expect(recovery.canReceive).toBe(false);
    expect(recovery.send('coop:update', {})).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].options.message).toBe(tr('window.gone'));
    expect(win.loadURL).toHaveBeenCalledOnce();
    web.isCrashed.mockReturnValue(false);
    dialogs[0].answer(1);
    await Promise.resolve();
    ready();
    expect(web.send).toHaveBeenLastCalledWith('coop:update', { navigate: { type: 'inbox' } });
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    web.send.mockImplementationOnce(() => {
        throw Error('clone');
    });
    expect(() => recovery.send('coop:update', {})).toThrow('clone');
});

test('an exit replaces a stall, invalidates its reload, and reports only the current Electron details', async () => {
    const { start, web, win, dialogs, ready, recovery } = fixture();
    await start();
    web.emit('unresponsive');
    vi.advanceTimersByTime(15_000);
    expect(dialogs[0].options.message).toBe(tr('window.stalled'));
    web.emit('render-process-gone', {}, { reason: 'oom', exitCode: -1073741819, url: 'private' });
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    dialogs[0].answer(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(win.loadURL).toHaveBeenCalledOnce();
    expect(dialogs).toHaveLength(2);
    expect(dialogs[1].options.message).toBe(tr('window.gone'));
    expect(dialogs[1].options.detail).toContain('oom');
    expect(dialogs[1].options.detail).toContain('-1073741819');
    expect(dialogs[1].options.detail).not.toContain('private');
    dialogs[1].answer(1);
    await Promise.resolve();
    ready();
    web.emit('unresponsive');
    vi.advanceTimersByTime(15_000);
    expect(dialogs[2].options.detail).not.toContain('oom');
    web.emit('render-process-gone', {}, { reason: 'killed', exitCode: 9 });
    expect(dialogs[3].options.detail).toContain('killed');
    expect(dialogs[3].options.detail).not.toContain('-1073741819');
    dialogs[3].answer(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    expect(recovery.canReceive).toBe(false);
});

test('a crash detected on restore can receive details later without reloading or stacking prompts', async () => {
    const { start, win, web, dialogs, recovery } = fixture();
    await start();
    web.isCrashed.mockReturnValue(true);
    recovery.show();
    expect(dialogs[0].options.message).toBe(tr('window.gone'));
    const details = { reason: 'clean-exit', exitCode: 0 };
    web.emit('render-process-gone', {}, details);
    web.emit('render-process-gone', {}, details);
    expect(dialogs[0].options.signal?.aborted).toBe(true);
    expect(dialogs).toHaveLength(2);
    expect(dialogs[1].options.detail).toContain(tr('window.exitDetails', details));
    dialogs[0].answer(1);
    dialogs[1].answer(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('late exit details after Cancel stay available for the next explicit inspection only', async () => {
    const { start, win, web, dialogs, recovery } = fixture();
    await start();
    web.isCrashed.mockReturnValue(true);
    recovery.show();
    dialogs[0].answer(0);
    await vi.advanceTimersByTimeAsync(1);
    web.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 42 });
    recovery.show();
    expect(dialogs).toHaveLength(1);
    recovery.show(undefined, true);
    expect(dialogs[1].options.detail).toContain(
        tr('window.exitDetails', { reason: 'crashed', exitCode: 42 }),
    );
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('load failure before first frame: subframes ignored, later old rejection cannot undo retry', async () => {
    const { win, web, dialogs, recovery, ready } = fixture();
    let fail!: () => void;
    win.loadURL.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                fail = () => reject(Error('private'));
            }),
    );
    const pending = recovery.start();
    void recovery.start();
    expect(win.loadURL).toHaveBeenCalledOnce();
    web.emit('did-fail-load', {}, -2, 'private', 'private', false);
    web.emit('did-fail-load', {}, -3, 'private', 'private', true);
    expect(dialogs).toHaveLength(0);
    web.emit('did-fail-load', {}, -2, 'private', 'private', true);
    expect(dialogs[0].options.message).toBe(tr('window.load-failed'));
    expect(dialogs[0].options.detail).not.toContain('private');
    dialogs[0].answer(1);
    await Promise.resolve();
    fail();
    await pending;
    ready();
    expect(recovery.usable).toBe(true);
    expect(dialogs).toHaveLength(1);
});

test('close to tray defeats late reveal, rejected load and outstanding consent; shutdown stops all timers', async () => {
    const { recovery, win, dialogs, web } = fixture();
    win.loadURL.mockRejectedValueOnce(Error('private'));
    const pending = recovery.start();
    win.emit('close');
    win.hide();
    await pending;
    win.emit('ready-to-show');
    vi.advanceTimersByTime(60_000);
    expect(win.show).not.toHaveBeenCalled();
    expect(dialogs).toHaveLength(0);
    recovery.show();
    win.hide();
    dialogs[0].answer(1);
    await Promise.resolve();
    web.emit('render-process-gone');
    recovery.show();
    win.destroy();
    dialogs[1].answer(1);
    await Promise.resolve();
    recovery.show();
    expect(vi.getTimerCount()).toBe(0);
    expect(win.loadURL).toHaveBeenCalledOnce();
});

test('window IPC rejects unknown stages, wrong arguments, subframes and float; preload only probes the main root', async () => {
    const { recovery } = fixture();
    for (const [stage, arg] of [
        ['private', 0],
        ['ready', 1],
        ['present', 0],
        ['empty', {}],
        [{}, 0],
    ])
        expect(() => recovery.signal(stage, arg)).toThrow('Invalid window stage');
    expect(allowedAction('main', true, 'page', 'page', 'windowStage')).toBe(true);
    expect(allowedAction('main', false, 'page', 'page', 'windowStage')).toBe(false);
    expect(allowedAction('float', true, 'page#float', 'page', 'windowStage')).toBe(false);
    const bridge = {
        exposeInMainWorld: vi.fn(),
        on: vi.fn(),
        invoke: vi.fn(async (..._args: unknown[]) => {}),
    };
    vi.doMock('electron', () => ({ contextBridge: bridge, ipcRenderer: bridge }));
    const root = { firstElementChild: null as unknown };
    vi.stubGlobal('document', { addEventListener: vi.fn(), getElementById: () => root });
    const argv: string[] = [];
    vi.stubGlobal('process', Object.assign(Object.create(process), { argv }));
    for (const main of [false, true]) {
        if (main) argv.push('--coopland-ui=en:light');
        vi.resetModules();
        await import('../../src/preload/index');
        const api = bridge.exposeInMainWorld.mock.calls.at(-1)![1] as Api;
        expect(!!api.windowStage).toBe(main);
        expect(bridge.on).toHaveBeenCalledTimes(main ? 1 : 0);
        if (main) await api.windowStage!('entry');
    }
    const [channel, check] = bridge.on.mock.calls[0];
    expect(channel).toBe('coop:window-probe');
    check({}, 7);
    root.firstElementChild = { textContent: 'private' };
    check({}, 8);
    expect(bridge.invoke.mock.calls).toEqual([
        ['coop:windowStage', 'entry', 0],
        ['coop:windowStage', 'empty', 7],
        ['coop:windowStage', 'present', 8],
    ]);
});

test('real main and tray wiring: failed initial load does not quit; second instance, inbox and check share one window', () =>
    mainStartup(false));
test('quit during warm-up drops pending activation and never opens a late window', () => mainStartup(true));

async function mainStartup(quit: boolean) {
    vi.resetModules();
    const root = tempDir(path.resolve('.cache/test/night-window-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubGlobal('coopTest', undefined);
    vi.stubGlobal('coopTestTrayQuit', undefined);
    const { win, web } = windowStub();
    const frame = { parent: null, url: '' };
    Object.assign(web, { setWindowOpenHandler() {}, mainFrame: frame });
    Object.assign(win, {
        removeMenu() {},
        setTitle() {},
        setOverlayIcon() {},
        flashFrame() {},
        isFocused: () => true,
    });
    win.loadURL.mockRejectedValueOnce(Error('private'));
    const app = Object.assign(new EventEmitter(), {
        getPath: () => root,
        setPath() {},
        requestSingleInstanceLock: () => true,
        setAppUserModelId() {},
        getPreferredSystemLanguages: () => ['zh-TW'],
        whenReady: async () => {},
        quit: vi.fn(),
    });
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const prompt = vi.fn(async () => ({ response: 0 }));
    const fatal = vi.fn();
    let menu: { label: string; click(): void }[] = [];
    vi.doMock('electron', () => ({
        app,
        shell: {},
        dialog: { showMessageBox: prompt, showErrorBox: fatal },
        powerMonitor: new EventEmitter(),
        screen: new EventEmitter(),
        nativeTheme: {},
        nativeImage: { createFromBuffer: () => ({ addRepresentation() {} }) },
        session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
        ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => handlers.set(key, fn) },
        Menu: { buildFromTemplate: (items: typeof menu) => items, setApplicationMenu() {} },
        Tray: class extends EventEmitter {
            setImage() {}
            setContextMenu(items: typeof menu) {
                menu = items;
            }
            setToolTip() {}
            destroy() {}
        },
        BrowserWindow: function () {
            return win;
        },
    }));
    const { Store } = await import('../../src/main/store');
    const open = Store.open;
    let resume!: () => void;
    const pause = new Promise<void>(resolve => (resume = resolve));
    const opening = vi.spyOn(Store, 'open').mockImplementation(async (...args) => {
        await pause;
        return open(...args);
    });
    try {
        await import('../../src/main/index');
        expect(opening).toHaveBeenCalledOnce();
        app.emit('second-instance');
        app.emit('activate');
        expect(win.show).not.toHaveBeenCalled();
        if (quit) app.emit('before-quit');
        resume();
        if (quit) {
            await expect(opening.mock.results[0].value).rejects.toMatchObject({ name: 'AbortError' });
            expect(win.loadURL).not.toHaveBeenCalled();
            expect(fatal).not.toHaveBeenCalled();
            expect(prompt).not.toHaveBeenCalled();
            return;
        }
        await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
        expect(win.focus).toHaveBeenCalledOnce();
        expect(win.show).toHaveBeenCalledOnce();
        expect(fatal).not.toHaveBeenCalled();
        expect(app.quit).not.toHaveBeenCalled();
        expect(prompt).toHaveBeenCalledOnce();
        frame.url = win.loadURL.mock.calls[0][0];
        const stage = handlers.get('coop:windowStage')!;
        const event = { sender: web, senderFrame: frame };
        expect(() => stage({ ...event, senderFrame: { ...frame } }, 'entry', 0)).toThrow();
        expect(() => stage(event, 'entry', 0, 'extra')).toThrow();
        expect(() => stage({ ...event, sender: {} }, 'entry', 0)).toThrow();
        prompt.mockResolvedValueOnce({ response: 1 });
        menu.find(i => i.label === tr('window.check'))!.click();
        expect(prompt).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(win.loadURL).toHaveBeenCalledTimes(2));
        expect(win.loadURL.mock.calls).toEqual([[frame.url], [frame.url]]);
        win.hide();
        menu[1].click();
        for (const s of ['entry', 'snapshot', 'rendering', 'ready']) stage(event, s, 0);
        expect(web.send).toHaveBeenCalledWith('coop:update', { navigate: { type: 'inbox' } });
        web.send.mockClear();
        win.minimize();
        app.emit('second-instance');
        expect(win.isMinimized()).toBe(false);
        const [channel, serial] = web.send.mock.calls[0];
        expect(channel).toBe('coop:window-probe');
        stage(event, 'present', serial);
        expect(web.send).toHaveBeenCalledOnce();
        expect(win.loadURL).toHaveBeenCalledTimes(2);
        expect(app.listenerCount('second-instance')).toBe(1);
    } finally {
        if (!quit) app.emit('before-quit');
    }
}
