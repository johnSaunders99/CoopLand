import { EventEmitter } from 'node:events';
import { Menu, type BrowserWindow, type MenuItem, type KeyboardEvent } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';
import { DesktopShell, currentShortcut } from '../../src/main/desktop-shell';
import type { Service } from '../../src/main/service';
import type { InboxItem } from '../../src/shared/types';

// Only the native UI is simulated; no Electron process, shortcut or system notification.
vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    return {
        Tray: class extends EventEmitter {
            setImage() {}
            setContextMenu() {}
            setToolTip() {}
            destroy() {}
        },
        app: { dock: { setBadge() {} }, quit() {}, name: 'CoopLand' },
        Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
        nativeImage: { createFromBuffer: () => ({ addRepresentation() {} }) },
        Notification: class extends EventEmitter {
            static isSupported() {
                return true;
            }
            show() {}
        },
    };
});
vi.mock('../../src/main/providers/wire', () => ({ fake: () => false }));
function fixture() {
    const win = Object.assign(new EventEmitter(), {
        setTitle: vi.fn(),
        setOverlayIcon: vi.fn(),
        hide: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        flashFrame: vi.fn(),
        isMinimized: () => false,
        webContents: { send: vi.fn() },
    });
    const service = {
        db: {
            state: { threads: [{ id: 'thread-2' }] },
            settings: {
                float: { enabled: false, when: 'hidden' },
                islands: [],
                language: 'zh-TW',
                notify: { closeToTray: true, trayHintShown: true },
            },
        },
        active: new Map(),
        monitor: { minute: 60000, box: { items: [], save: vi.fn() }, notificationTitle: () => '測試' },
        pushIndex: vi.fn(),
    };
    return {
        win,
        service,
        desktop: new DesktopShell(
            service as unknown as Service,
            win as unknown as BrowserWindow,
            () => false,
        ),
    };
}
afterEach(() => {
    vi.restoreAllMocks();
});
test('tray desktop-islands checkbox follows settings and invalidates the menu cache', () => {
    const menu = vi.spyOn(Menu, 'buildFromTemplate');
    const { service, desktop } = fixture();
    try {
        // On macOS the application menu is built too; it is the one with roles.
        const trays = () =>
            menu.mock.calls.filter(([items]) => !items.some(i => 'role' in i || 'submenu' in i));
        const checkbox = () => trays().at(-1)![0][2];
        expect(checkbox()).toMatchObject({ label: '桌面小島', type: 'checkbox', checked: false });
        const settings = vi.fn((s: typeof service.db.settings) => {
            service.db.settings = s;
        });
        Object.assign(service, { settings });
        checkbox().click!({ checked: true } as MenuItem, undefined, {} as KeyboardEvent);
        expect(settings).toHaveBeenCalledOnce();
        expect(service.db.settings.float).toEqual({ enabled: true, when: 'hidden' });
        desktop.update();
        expect(checkbox().checked).toBe(true);
        desktop.update();
        expect(trays()).toHaveLength(2);
    } finally {
        desktop.close();
    }
});
test('原生通知：最多保留最近 50 則，點擊、關閉及失敗都釋放', () => {
    const { desktop, win } = fixture(),
        shown = desktop['shown'];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = (id: number) => {
        desktop.notices.add({
            kind: 'done',
            key: `done:${id}`,
            thread: `thread-${id}`,
            state: 'open',
            detail: '完成',
        } as InboxItem);
        desktop.notices.flush();
        return [...shown].at(-1)!;
    };
    try {
        const first = send(1),
            second = send(2);
        for (let id = 3; id <= 51; id++) send(id);
        expect(shown.size).toBe(50);
        expect(shown.has(first)).toBe(false);
        expect(shown.has(second)).toBe(true);
        const [clicked, closed, failed] = shown;
        clicked.emit('click');
        expect(win.webContents.send).toHaveBeenCalledWith('coop:update', {
            navigate: { type: 'thread', id: 'thread-2' },
        });
        closed.emit('close');
        failed.emit('failed', {}, '模擬錯誤');
        expect(error).toHaveBeenCalledWith('系統通知顯示失敗：', '模擬錯誤');
        expect([clicked, closed, failed].some(n => shown.has(n))).toBe(false);
        expect(shown.size).toBe(47);
    } finally {
        desktop.close();
    }
});
test.skipIf(process.platform !== 'win32').each(['query-session-end', 'session-end'])(
    '%s 之後不再攔截關窗',
    event => {
        const { desktop, win } = fixture(),
            before = { preventDefault: vi.fn() },
            ending = { preventDefault: vi.fn() };
        try {
            win.emit('close', before);
            expect(before.preventDefault).toHaveBeenCalledOnce();
            expect(win.hide).toHaveBeenCalledOnce();
            win.emit(event, ending);
            win.emit('close', ending);
            expect(ending.preventDefault).not.toHaveBeenCalled();
            expect(win.hide).toHaveBeenCalledOnce();
        } finally {
            desktop.close();
        }
    },
);

test('shortcut status requires this executable and this app folder, not just the notification ID', () => {
    const exe = 'X:/preview/CoopLand.exe',
        root = 'X:/preview/resources/app';
    const link = { appUserModelId: 'CoopLand', target: exe, args: '"' + root + '"' };
    expect(currentShortcut(link, exe.toUpperCase(), root)).toBe(true);
    expect(currentShortcut(link, 'X:/old/CoopLand.exe', root)).toBe(false);
    expect(currentShortcut(link, exe, 'X:/old/resources/app')).toBe(false);
    expect(currentShortcut({ ...link, appUserModelId: 'Else' }, exe, root)).toBe(false);
});
