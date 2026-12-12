import { BrowserWindow, screen } from 'electron';
import type { Update } from '../shared/types';
import { floatCard } from '../shared/float';
import { floatBounds, floatVisible } from './float-rules';
import type { Service } from './service';
import { fake } from './providers/wire';

// On Windows Electron treats 'floating' (also the default level) as "just behind the taskbar": the window is not
// topmost and drops behind other windows after focus changes (found with a real mouse, 2026-12-07).
// Any level outside Electron's behind-the-taskbar list is plain topmost there. macOS keeps 'floating'.
const topLevel = process.platform === 'win32' ? 'pop-up-menu' : 'floating';
// E2E moves a pretend cursor through this hook; outside fake mode the OS cursor is always used.
const cursor = (): Electron.Point => {
    const pretend = fake() ? (globalThis as { coopCursor?: () => Electron.Point }).coopCursor : undefined;
    return pretend ? pretend() : screen.getCursorScreenPoint();
};

// Owns the native window, never the approval or thread state.
export class FloatWindow {
    window?: BrowserWindow;
    ignoring = true;
    private ready = false;
    private stopped = false;
    private sizeKey = '';
    private shape = '';
    private placed?: { x: number; y: number };
    private moveTimer?: ReturnType<typeof setTimeout>;
    private topTimer?: ReturnType<typeof setTimeout>;
    private dragTimer?: ReturnType<typeof setInterval>;
    constructor(
        private main: BrowserWindow,
        private svc: Service,
        private page: string,
        private preload: string,
    ) {
        main.on('show', this.sync).on('hide', this.sync).on('minimize', this.sync).on('restore', this.sync);
        main.on('focus', this.keepOnTop);
        main.once('closed', () => this.close());
        screen.on('display-removed', this.displaysChanged);
        screen.on('display-metrics-changed', this.displaysChanged);
    }
    private displaysChanged = () => {
        this.sizeKey = '';
        this.sync();
    };
    // Belt and braces: after a show or a focus change, put the float back on top once the window manager settles.
    private keepOnTop = () => {
        clearTimeout(this.topTimer);
        this.topTimer = setTimeout(() => {
            const w = this.window;
            if (w && !w.isDestroyed() && w.isVisible() && !w.isAlwaysOnTop())
                w.setAlwaysOnTop(true, topLevel);
        }, 50);
    };
    private create() {
        const w = (this.window = new BrowserWindow({
            show: false,
            paintWhenInitiallyHidden: false,
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            hasShadow: false,
            resizable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            webPreferences: {
                preload: this.preload,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        }));
        w.removeMenu();
        w.setAlwaysOnTop(true, topLevel);
        // macOS: stay on every Space and over full-screen apps without hiding the Dock icon.
        if (process.platform === 'darwin')
            w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        this.ignoring = true;
        w.setIgnoreMouseEvents(true, { forward: true });
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        w.webContents.on('will-navigate', e => e.preventDefault());
        w.webContents.on('will-attach-webview', e => e.preventDefault());
        w.on('move', () => {
            clearTimeout(this.moveTimer);
            this.moveTimer = setTimeout(() => this.savePosition(), 180);
        });
        w.on('blur', this.keepOnTop);
        w.on('closed', () => {
            this.window = undefined;
            this.ready = false;
            this.sizeKey = '';
            this.placed = undefined;
            clearTimeout(this.moveTimer);
            clearTimeout(this.topTimer);
            this.drag(false);
        });
        void w
            .loadURL(this.page + '#float')
            .then(() => {
                if (this.window === w) {
                    this.ready = true;
                    this.sync();
                }
            })
            .catch(e => {
                if (!w.isDestroyed()) {
                    console.error(e);
                    w.destroy();
                }
            });
        return w;
    }
    private savePosition() {
        const w = this.window;
        if (!w || w.isDestroyed() || !this.placed) return;
        const [x, y] = w.getPosition();
        if (this.placed.x === x && this.placed.y === y) return;
        try {
            this.svc.db.saveFloatPosition(x, y);
        } catch (e) {
            console.error(e);
            return;
        }
        // The window is already where it was saved. Without this the next sync placed it again, and at 125% scaling
        // a position goes through physical pixels and comes back 1px off, so the float crept after every drag.
        this.placed = { x, y };
        this.sizeKey = [this.shape, x, y].join(':');
        if (!this.stopped) this.svc.pushIndex();
    }
    sync = () => {
        if (this.stopped || this.main.isDestroyed()) return;
        const s = this.svc.db.settings;
        if (!floatVisible(s.float, this.main.isVisible(), this.main.isMinimized())) {
            const w = this.window;
            if (w?.isVisible()) {
                w.webContents.send('coop:update', { float: 'hidden' } satisfies Update);
                w.hide();
                this.hit(false);
            }
            return;
        }
        const w = this.window ?? this.create();
        const count = s.islands.length,
            card = !!floatCard(this.svc.monitor.box.items);
        const shape = [count, card].join(':'),
            key = [shape, s.float.x, s.float.y].join(':');
        if (this.sizeKey !== key) {
            this.shape = shape;
            this.sizeKey = key;
            const b = floatBounds(
                s.float,
                count,
                card,
                screen.getPrimaryDisplay().workArea,
                screen.getAllDisplays().map(d => d.workArea),
            );
            this.placed = { x: b.x, y: b.y };
            w.setBounds(b);
        }
        if (this.ready && !w.isVisible()) {
            w.showInactive();
            w.webContents.send('coop:update', { float: 'shown' } satisfies Update);
            this.keepOnTop();
        }
    };
    update(u: Update) {
        if ('index' in u) this.sync();
        if (this.window?.isVisible())
            this.window.webContents.send(
                'coop:update',
                'index' in u ? { index: { ...u.index, removedUsage: undefined } } : u,
            );
    }
    hit(inside: boolean) {
        const w = this.window;
        if (!w) return;
        const ignore = !inside || !w.isVisible();
        if (ignore === this.ignoring) return;
        this.ignoring = ignore;
        if (ignore) {
            this.drag(false);
            w.setIgnoreMouseEvents(true, { forward: true });
        } else w.setIgnoreMouseEvents(false);
    }
    // A CSS drag region did not work on Windows: the page saw mouseleave over it and the float turned click-through
    // before the press landed (found with a real mouse, 2026-12-07). The grip asks the main process to follow the cursor.
    drag(active: boolean) {
        clearInterval(this.dragTimer);
        this.dragTimer = undefined;
        const w = this.window;
        if (!active || !w || w.isDestroyed() || !w.isVisible() || this.ignoring) return;
        const from = cursor(),
            [x, y] = w.getPosition(),
            [width, height] = w.getSize(),
            until = Date.now() + 120_000;
        let [lx, ly] = [x, y];
        this.dragTimer = setInterval(() => {
            if (w.isDestroyed() || !w.isVisible() || Date.now() > until) {
                this.drag(false);
                return;
            }
            const p = cursor(),
                a = screen.getDisplayNearestPoint(p).workArea;
            const nx = Math.round(Math.max(a.x, Math.min(x + p.x - from.x, a.x + a.width - width)));
            const ny = Math.round(Math.max(a.y, Math.min(y + p.y - from.y, a.y + a.height - height)));
            // Compare with the last target, not getPosition(): with display scaling the window can sit 1px away from it,
            // which made every tick set the position again.
            if (lx !== nx || ly !== ny) {
                lx = nx;
                ly = ny;
                w.setPosition(nx, ny);
            }
        }, 16);
    }
    close() {
        if (this.stopped) return;
        this.stopped = true;
        clearTimeout(this.moveTimer);
        clearTimeout(this.topTimer);
        clearInterval(this.dragTimer);
        this.savePosition();
        if (!this.main.isDestroyed()) this.main.off('focus', this.keepOnTop);
        screen.off('display-removed', this.displaysChanged);
        screen.off('display-metrics-changed', this.displaysChanged);
        this.window?.destroy();
    }
}
