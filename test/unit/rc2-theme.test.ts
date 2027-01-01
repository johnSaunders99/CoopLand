import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import type { Settings, Theme } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/desktop-shell', () => ({
    DesktopShell: class {
        notices = { recovered() {} };
        shortcut() {}
        update() {}
        close() {}
    },
}));

let app: EventEmitter;
afterEach(() => {
    app?.emit('before-quit');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.doUnmock('electron');
});

// Run the real startup and settings IPC against an isolated Store, without starting Electron.
async function start(root: string, systemDark: boolean) {
    vi.resetModules();
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const nativeTheme = {
        themeSource: 'system' as Electron.NativeTheme['themeSource'],
        get shouldUseDarkColors(): boolean {
            return this.themeSource === 'system' ? systemDark : this.themeSource === 'dark';
        },
    };
    const show = vi.fn();
    const invalidate = vi.fn();
    let window!: EventEmitter;
    const frame = { parent: null, url: '' };
    const webContents = Object.assign(new EventEmitter(), {
        mainFrame: frame,
        send() {},
        setWindowOpenHandler() {},
        invalidate,
    });
    const created = vi.fn();
    const showErrorBox = vi.fn();
    let save: (event: unknown, value: Settings) => Promise<void>;
    let signal: (event: unknown, stage: string, serial: number) => void;
    app = Object.assign(new EventEmitter(), {
        getPath: () => root,
        setPath() {},
        setAppUserModelId() {},
        requestSingleInstanceLock: () => true,
        getPreferredSystemLanguages: () => ['zh-TW'],
        whenReady: async () => {},
        quit() {},
    });
    vi.doMock('electron', () => ({
        app,
        nativeTheme,
        shell: {},
        dialog: { showErrorBox },
        powerMonitor: new EventEmitter(),
        screen: new EventEmitter(),
        session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
        ipcMain: {
            handle(name: string, fn: typeof save & typeof signal) {
                if (name === 'coop:settings') save = fn;
                if (name === 'coop:windowStage') signal = fn;
            },
        },
        BrowserWindow: class extends EventEmitter {
            webContents = webContents;
            constructor(options: Electron.BrowserWindowConstructorOptions) {
                super();
                window = this;
                created(nativeTheme.themeSource, options);
            }
            isDestroyed = () => false;
            isVisible = () => show.mock.calls.length > 0;
            show = show;
            isMinimized = () => false;
            isFocused = () => true;
            removeMenu() {}
            async loadURL(page: string) {
                frame.url = page;
            }
        },
    }));
    await import('../../src/main/index');
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(showErrorBox).not.toHaveBeenCalled();
    const [source, options] = created.mock.calls[0];
    expect(options.frame).not.toBe(false);
    expect(options.titleBarStyle ?? 'default').toBe('default');
    return {
        window,
        show,
        invalidate,
        options,
        nativeTheme,
        source,
        background: options.backgroundColor,
        stage: (name: string) => signal({ sender: webContents, senderFrame: frame }, name, 0),
        change: (theme: Theme) =>
            save(
                { sender: webContents, senderFrame: frame },
                { ...defaults(), appearance: { theme, textSize: 14 } },
            ),
    };
}

test('wait for the first frame, repaint after restore and never undo a close to tray', async () => {
    const root = tempDir(path.resolve('.cache/test/rc2-theme-'));
    const first = await start(root, false);
    expect(first.options.show).toBe(false);
    expect(first.options.webPreferences.additionalArguments[0]).toMatch(/^--coopland-ui=zh-TW:/);
    expect(first.show).not.toHaveBeenCalled();
    first.window.emit('ready-to-show');
    expect(first.show).not.toHaveBeenCalled();
    first.stage('entry');
    first.stage('snapshot');
    expect(first.show).toHaveBeenCalledOnce();
    first.window.emit('show');
    first.window.emit('restore');
    expect(first.invalidate).toHaveBeenCalledTimes(2);
    app.emit('before-quit');
    const next = await start(root, false);
    next.window.emit('close');
    next.window.emit('ready-to-show');
    expect(next.show).not.toHaveBeenCalled();
});

test.each([
    ['light', 'dark', false, 'dark', '#121212'],
    ['dark', 'light', true, 'light', '#ffffff'],
    ['light', 'system', true, 'system', '#121212'],
    ['dark', 'system', false, 'system', '#ffffff'],
    ['light', 'island', true, 'system', '#18231e'],
    ['dark', 'island', false, 'system', '#f8f8f3'],
] as const)(
    'switch from %s to %s and restore the native theme before constructing the next window',
    async (previous, theme, dark, source, background) => {
        const root = tempDir(path.resolve('.cache/test/rc2-theme-'));
        const first = await start(root, dark);
        await first.change(previous);
        expect(first.nativeTheme.themeSource).toBe(previous);
        await first.change(theme);
        expect(first.nativeTheme.themeSource).toBe(source);
        app.emit('before-quit');
        const next = await start(root, dark);
        expect(next.source).toBe(source);
        expect(next.background).toBe(background);
    },
);

test('legacy settings default to light; a failed save never applies dark', async () => {
    const root = tempDir(path.resolve('.cache/test/rc2-theme-'));
    const file = path.join(root, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ ...defaults(), appearance: undefined }));
    const { source, nativeTheme, change } = await start(root, true);
    expect(source).toBe('light');
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
        throw Error('write failed');
    });
    await expect(change('dark')).rejects.toThrow('write failed');
    expect(nativeTheme.themeSource).toBe('light');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).appearance).toBeUndefined();
});
