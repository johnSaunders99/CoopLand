import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import type { Update } from '../shared/types';
import { compactStrip, floatCard, strip } from '../shared/float';
import { clampFloatPosition, floatVisible, floatWindowBounds } from './float-rules';
import type { Service } from './service';
import { fake } from './providers/wire';
import { replaceDisposable } from './durable-write';

// On Windows Electron treats 'floating' (also the default level) as "just behind the taskbar": the window is not
// topmost and drops behind other windows after focus changes (found with a real mouse, 2026-12-07).
// Any level outside Electron's behind-the-taskbar list is plain topmost there. macOS keeps 'floating'.
const topLevel = process.platform === 'win32' ? 'pop-up-menu' : 'floating';
// E2E moves a pretend cursor through this hook; outside fake mode the OS cursor is always used.
const cursor = (): Electron.Point => {
    const pretend = fake() ? (globalThis as { coopCursor?: () => Electron.Point }).coopCursor : undefined;
    return pretend ? pretend() : screen.getCursorScreenPoint();
};

export interface FloatPrefs {
    compact: boolean;
}
export const floatPrefsFile = (root: string) => path.join(root, 'float-prefs.json');
// Stored beside settings.json rather than inside it so older releases (strict validSettings) can still open the folder.
export function readFloatPrefs(root?: string): FloatPrefs {
    if (!root) return { compact: false };
    try {
        const raw = JSON.parse(fs.readFileSync(floatPrefsFile(root), 'utf8'));
        return { compact: raw && typeof raw === 'object' && raw.compact === true };
    } catch {
        return { compact: false };
    }
}
// Best effort: never break float usage if disk is locked. Reports whether the file was replaced.
export function saveFloatPrefs(root: string | undefined, prefs: FloatPrefs) {
    if (!root) return false;
    try {
        replaceDisposable(floatPrefsFile(root), JSON.stringify({ compact: !!prefs.compact }, null, 2));
        return true;
    } catch {
        return false;
    }
}

// Owns the native window, never the approval or thread state.
export class FloatWindow {
    window?: BrowserWindow;
    ignoring = true;
    compact = false;
    // The live choice stays authoritative; a refused write is tried again at exit.
    private prefsSaved = true;
    private ready = false;
    private stopped = false;
    private sizeKey = '';
    private shape = '';
    private cardAbove = false;
    private placed?: { x: number; y: number };
    private moveTimer?: ReturnType<typeof setTimeout>;
    private topTimer?: ReturnType<typeof setTimeout>;
    private dragTimer?: ReturnType<typeof setInterval>;
    private probeTimer?: ReturnType<typeof setInterval>;
    // On Windows, { forward: true } installs a desktop-wide WH_MOUSE_LL hook on
    // Electron's UI thread. Never ask Windows to wait for us on the input path.
    private passThrough(w: BrowserWindow) {
        if (process.platform === 'win32') w.setIgnoreMouseEvents(true);
        else w.setIgnoreMouseEvents(true, { forward: true });
    }
    private stopProbing() {
        clearInterval(this.probeTimer);
        this.probeTimer = undefined;
    }
    private probeWhenVisible(w: BrowserWindow) {
        if (
            process.platform !== 'win32' ||
            this.probeTimer ||
            this.stopped ||
            !this.ignoring ||
            w.isDestroyed() ||
            !w.isVisible()
        )
            return;
        let last: Electron.Point | undefined,
            seen: Electron.Point | undefined,
            sent = 0;
        // Only request a hit test while the visible window ignores input. Once a
        // painted point is hit, normal native events handle gestures and capture.
        this.probeTimer = setInterval(() => {
            if (this.stopped || this.window !== w || w.isDestroyed() || !this.ignoring || !w.isVisible()) {
                this.stopProbing();
                return;
            }
            const p = cursor();
            if (seen?.x === p.x && seen.y === p.y && Date.now() - sent < 250) return;
            seen = p;
            sent = Date.now();
            const b = w.getContentBounds();
            if (p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) {
                if (last) w.webContents.send('coop:float-point', null);
                last = undefined;
                return;
            }
            const zoom = w.webContents.getZoomFactor();
            const x = (p.x - b.x) / zoom,
                y = (p.y - b.y) / zoom;
            // Retry a stationary point after mount, a change of layout or an animation.
            last = { x, y };
            w.webContents.send('coop:float-point', last);
        }, 20);
    }
    constructor(
        private main: BrowserWindow,
        private svc: Service,
        private page: string,
        private preload: string,
    ) {
        this.compact = readFloatPrefs(svc.db?.root).compact;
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
    setCompact(next: boolean) {
        if (next === this.compact) return;
        const oldH = this.compact ? compactStrip.rowHeight : strip.rowHeight,
            newH = next ? compactStrip.rowHeight : strip.rowHeight;
        const s = this.svc.db.settings;
        if (s.float.x !== undefined && s.float.y !== undefined && this.svc.db.saveFloatPosition) {
            const areas = screen.getAllDisplays().map(d => d.workArea),
                primary = screen.getPrimaryDisplay().workArea;
            const area =
                areas.find(
                    a =>
                        s.float.x! >= a.x &&
                        s.float.y! >= a.y &&
                        s.float.x! < a.x + a.width &&
                        s.float.y! < a.y + a.height,
                ) ?? primary;
            // Keep the bottom edge anchored when in the lower half of the display; keep top edge when near top.
            if (s.float.y + oldH / 2 >= area.y + area.height / 2) {
                const ny = Math.round(
                    Math.max(
                        area.y,
                        Math.min(s.float.y + (oldH - newH), area.y + Math.max(0, area.height - newH)),
                    ),
                );
                if (ny !== s.float.y) {
                    try {
                        this.svc.db.saveFloatPosition(s.float.x, ny);
                        if (!this.stopped) this.svc.pushIndex?.();
                    } catch {
                        /* ignore */
                    }
                }
            }
        }
        this.compact = next;
        this.prefsSaved = saveFloatPrefs(this.svc.db?.root, { compact: next });
        this.sizeKey = '';
        this.sync();
    }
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
        this.passThrough(w);
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        w.webContents.on('will-navigate', e => e.preventDefault());
        w.webContents.on('will-attach-webview', e => e.preventDefault());
        w.on('page-title-updated', (_e, title) => {
            if (title === 'CoopLand Float [compact]') this.setCompact(true);
            else if (title === 'CoopLand Float [full]') this.setCompact(false);
        });
        w.on('move', () => {
            if (this.dragTimer) return;
            clearTimeout(this.moveTimer);
            this.moveTimer = setTimeout(() => this.savePosition(), 180);
        });
        w.on('blur', this.keepOnTop);
        w.on('closed', () => {
            this.stopProbing();
            this.window = undefined;
            this.ready = false;
            this.sizeKey = '';
            this.placed = undefined;
            this.cardAbove = false;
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
        const [x, wy] = w.getPosition();
        if (this.placed.x === x && this.placed.y === wy) return;
        const rowY = this.cardAbove ? wy + strip.cardRoom : wy;
        try {
            this.svc.db.saveFloatPosition(x, rowY);
        } catch (e) {
            console.error(e);
            return;
        }
        // The window is already where it was saved. Without this the next sync placed it again, and at 125% scaling
        // a position goes through physical pixels and comes back 1px off, so the float crept after every drag.
        this.placed = { x, y: wy };
        this.sizeKey = [this.shape, x, rowY].join(':');
        if (!this.stopped) this.svc.pushIndex();
    }
    sync = () => {
        if (this.stopped || this.main.isDestroyed()) return;
        const s = this.svc.db.settings;
        if (!floatVisible(s.float, this.main.isVisible(), this.main.isMinimized())) {
            this.stopProbing();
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
        const shape = [count, card, this.compact].join(':'),
            key = [shape, s.float.x, s.float.y].join(':');
        if (this.sizeKey !== key) {
            this.shape = shape;
            this.sizeKey = key;
            const primary = screen.getPrimaryDisplay().workArea,
                allAreas = screen.getAllDisplays().map(d => d.workArea);
            const { bounds: b, cardAbove } = floatWindowBounds(s.float, count, card, primary, allAreas, {
                compact: this.compact,
            });
            this.cardAbove = cardAbove;
            this.placed = { x: b.x, y: b.y };
            w.setBounds(b);
        }
        if (this.ready && !w.isVisible()) {
            w.showInactive();
            w.webContents.send('coop:update', { float: 'shown' } satisfies Update);
            this.keepOnTop();
        }
        if (this.ready) this.probeWhenVisible(w);
    };
    update(u: Update) {
        if ('index' in u) this.sync();
        if (this.window?.isVisible())
            this.window.webContents.send(
                'coop:update',
                'index' in u ? { index: { ...u.index, removedUsage: undefined, councils: undefined } } : u,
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
            this.passThrough(w);
            this.probeWhenVisible(w);
        } else {
            this.stopProbing();
            w.setIgnoreMouseEvents(false);
        }
    }
    // A CSS drag region did not work on Windows: the page saw mouseleave over it and the float turned click-through
    // before the press landed (found with a real mouse, 2026-12-07). The grip asks the main process to follow the cursor.
    drag(active: boolean) {
        const wasDragging = !!this.dragTimer;
        clearInterval(this.dragTimer);
        this.dragTimer = undefined;
        if (!active) {
            if (wasDragging) {
                clearTimeout(this.moveTimer);
                this.moveTimer = setTimeout(() => this.savePosition(), 180);
            }
            return;
        }
        const w = this.window;
        if (!w || w.isDestroyed() || !w.isVisible() || this.ignoring) return;
        const from = cursor(),
            [x, y] = w.getPosition(),
            [width, height] = w.getSize(),
            until = Date.now() + 120_000;
        let [lx, ly] = [x, y];
        let lastScale = screen.getDisplayNearestPoint(from).scaleFactor ?? 1;
        this.dragTimer = setInterval(() => {
            if (w.isDestroyed() || !w.isVisible() || Date.now() > until) {
                this.drag(false);
                return;
            }
            const p = cursor(),
                nearest = screen.getDisplayNearestPoint(p),
                allAreas = screen.getAllDisplays().map(d => d.workArea);
            const { x: nx, y: ny } = clampFloatPosition(
                x + p.x - from.x,
                y + p.y - from.y,
                width,
                height,
                allAreas,
                nearest.workArea,
            );
            const nextScale = nearest.scaleFactor ?? 1;
            // Compare with the last target, not getPosition(): with display scaling the window can sit 1px away from it,
            // which made every tick set the position again. Re-apply explicit DIP size when crossing DPI scales.
            if (lx !== nx || ly !== ny || nextScale !== lastScale) {
                lx = nx;
                ly = ny;
                if (nextScale !== lastScale) {
                    lastScale = nextScale;
                    w.setBounds({ x: nx, y: ny, width, height });
                } else {
                    w.setPosition(nx, ny);
                }
            }
        }, 16);
    }
    close() {
        if (this.stopped) return;
        this.stopped = true;
        this.stopProbing();
        clearTimeout(this.moveTimer);
        clearTimeout(this.topTimer);
        clearInterval(this.dragTimer);
        this.savePosition();
        if (!this.prefsSaved) this.prefsSaved = saveFloatPrefs(this.svc.db?.root, { compact: this.compact });
        if (!this.main.isDestroyed()) this.main.off('focus', this.keepOnTop);
        screen.off('display-removed', this.displaysChanged);
        screen.off('display-metrics-changed', this.displaysChanged);
        this.window?.destroy();
    }
}
