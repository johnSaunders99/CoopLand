import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { FloatWindow, floatPrefsFile, readFloatPrefs, saveFloatPrefs } from '../../src/main/float';
import { floatLayout } from '../../src/renderer/islands/layout';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { projectScene } from '../../src/renderer/islands/model';
import { defaults, Store, validSettings } from '../../src/main/store';
import {
    allowedAction,
    clampFloatPosition,
    floatBounds,
    floatVisible,
    floatWindowBounds,
} from '../../src/main/float-rules';
import {
    cardOpensBelow,
    compactRowWidth,
    compactStrip,
    floatCard,
    islandX,
    rowWidth,
    strip,
} from '../../src/shared/float';
import { outfits } from '../../src/shared/island-art';
import type { InboxItem } from '../../src/shared/types';

vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    const display = { workArea: { x: 0, y: 0, width: 1000, height: 800 } };
    return {
        screen: Object.assign(new EventEmitter(), {
            getCursorScreenPoint: vi.fn(() => ({ x: -2000, y: -2000 })),
            getDisplayNearestPoint: () => ({ ...display, scaleFactor: 1 }),
            getPrimaryDisplay: () => display,
            getAllDisplays: () => [display],
        }),
        BrowserWindow: class extends EventEmitter {
            visible = false;
            webContents = Object.assign(new EventEmitter(), {
                setWindowOpenHandler: vi.fn(),
                send: vi.fn(),
                getZoomFactor: () => 1.25,
            });
            isVisible = () => this.visible;
            isDestroyed = () => false;
            showInactive = vi.fn(() => {
                this.visible = true;
            });
            hide = vi.fn(() => {
                this.visible = false;
            });
            removeMenu() {}
            setAlwaysOnTop() {}
            setVisibleOnAllWorkspaces() {}
            setIgnoreMouseEvents = vi.fn();
            getContentBounds = () => ({
                x: this.pos[0],
                y: this.pos[1],
                width: this.size[0],
                height: this.size[1],
            });
            isAlwaysOnTop = () => true;
            setPosition = (x: number, y: number) => {
                this.pos = [x, y];
            };
            destroy() {
                this.emit('closed');
            }
            loadURL = async () => {};
            pos = [0, 0];
            size = [300, 212];
            getPosition = () => this.pos;
            getSize = () => this.size;
            setBounds(b: { x: number; y: number; width?: number; height?: number }) {
                this.pos = [b.x, b.y];
                if (b.width != null && b.height != null) this.size = [b.width, b.height];
            }
        },
    };
});
test.each(['win32', 'darwin'])(
    'native pointer path: passthrough, drag, hide, restore and cleanup (%s)',
    async platform => {
        const { screen } = await import('electron');
        vi.useFakeTimers();
        vi.stubGlobal('process', { ...process, platform });
        let visible = false;
        const main = Object.assign(new EventEmitter(), {
            isVisible: () => visible,
            isMinimized: () => false,
            isDestroyed: () => false,
        });
        const settings = defaults();
        settings.float.enabled = true;
        const svc = {
            db: { settings, saveFloatPosition: vi.fn() },
            monitor: { box: { items: [] } },
            pushIndex: vi.fn(),
        };
        const f = new FloatWindow(
            main as unknown as BrowserWindow,
            svc as unknown as Service,
            'file:///index.html',
            '',
        );
        try {
            f.sync();
            await Promise.resolve();
            const w = f.window!,
                ignore = vi.mocked(w.setIgnoreMouseEvents),
                send = vi.mocked(w.webContents.send);
            const mouse = vi.mocked(screen.getCursorScreenPoint);
            mouse.mockClear();
            vi.advanceTimersByTime(80);
            expect(send).not.toHaveBeenCalledWith('coop:float-point', expect.anything());
            const b = w.getContentBounds();
            mouse.mockReturnValue({ x: b.x + 25, y: b.y + 15 });
            vi.advanceTimersByTime(25);
            if (platform === 'win32') {
                expect(ignore.mock.calls).toEqual([[true]]);
                expect(send).toHaveBeenCalledWith('coop:float-point', { x: 20, y: 12 });
                send.mockClear();
                vi.advanceTimersByTime(200);
                expect(send).not.toHaveBeenCalled();
                vi.advanceTimersByTime(60);
                expect(send).toHaveBeenCalledTimes(1);
                mouse.mockReturnValue({ x: b.x - 2, y: b.y });
                vi.advanceTimersByTime(25);
                expect(send).toHaveBeenCalledWith('coop:float-point', null);
            } else {
                expect(ignore.mock.calls).toEqual([[true, { forward: true }]]);
                expect(mouse).not.toHaveBeenCalled();
            }
            mouse.mockReturnValue({ x: b.x + 25, y: b.y + 15 });
            vi.advanceTimersByTime(25);
            f.hit(true);
            expect(ignore).toHaveBeenLastCalledWith(false);
            mouse.mockClear();
            vi.advanceTimersByTime(60);
            expect(mouse).not.toHaveBeenCalled();
            f.drag(true);
            mouse.mockReturnValue({ x: b.x + 15, y: b.y + 5 });
            vi.advanceTimersByTime(40);
            expect(w.getPosition()).not.toEqual([b.x, b.y]);
            f.drag(false);
            f.hit(false);
            visible = true;
            main.emit('show');
            mouse.mockClear();
            vi.advanceTimersByTime(500);
            expect(mouse).not.toHaveBeenCalled();
            visible = false;
            main.emit('hide');
            vi.advanceTimersByTime(50);
            if (platform === 'win32') {
                expect(mouse).toHaveBeenCalled();
                expect(ignore.mock.calls.every(call => call.length === 1)).toBe(true);
            }
            // Hiding mid-drag also cancels native cursor sampling; ignore any late hit response.
            f.hit(true);
            f.drag(true);
            visible = true;
            main.emit('show');
            f.hit(true);
            mouse.mockClear();
            vi.advanceTimersByTime(300);
            expect(mouse).not.toHaveBeenCalled();
            expect(f.ignoring).toBe(true);
            visible = false;
            main.emit('hide');
            f.close();
            mouse.mockClear();
            vi.advanceTimersByTime(500);
            expect(mouse).not.toHaveBeenCalled();
        } finally {
            f.close();
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    },
);
test('each native show/hide sends exactly one float-only notification in native order', async () => {
    let mainVisible = false;
    const main = Object.assign(new EventEmitter(), {
        isVisible: () => mainVisible,
        isMinimized: () => false,
        isDestroyed: () => false,
        webContents: { send: vi.fn() },
    });
    const settings = defaults();
    settings.float.enabled = true;
    const f = new FloatWindow(
        main as unknown as BrowserWindow,
        { db: { settings }, monitor: { box: { items: [] } } } as unknown as Service,
        'file:///index.html',
        '',
    );
    try {
        f.sync();
        const w = f.window!,
            sent = vi.mocked(w.webContents.send);
        expect(sent).not.toHaveBeenCalled();
        await Promise.resolve();
        f.sync();
        mainVisible = true;
        main.emit('show');
        f.sync();
        mainVisible = false;
        main.emit('hide');
        f.sync();
        expect(sent.mock.calls).toEqual(
            ['shown', 'hidden', 'shown'].map(float => ['coop:update', { float }]),
        );
        const [shown, hidden, reshown] = sent.mock.invocationCallOrder,
            shows = vi.mocked(w.showInactive).mock.invocationCallOrder;
        expect(shows[0]).toBeLessThan(shown);
        expect(hidden).toBeLessThan(vi.mocked(w.hide).mock.invocationCallOrder[0]);
        expect(shows[1]).toBeLessThan(reshown);
        expect(main.webContents.send).not.toHaveBeenCalled();
    } finally {
        f.close();
    }
});
const primary = { x: 10, y: 20, width: 1500, height: 880 },
    left = { x: -1280, y: 0, width: 1280, height: 930 };
test('restore in DIP, including a negative display; fall back to primary work area after unplug', () => {
    const b = floatBounds({}, 2, false, primary, [primary, left]);
    expect(b.x + b.width).toBe(1510 - 16);
    expect(b.y + b.height).toBe(900 - 16);
    expect(floatBounds({ x: -1200, y: 24 }, 2, false, primary, [left, primary])).toEqual({
        ...b,
        x: -1200,
        y: 24,
    });
    expect(floatBounds({ x: -1200, y: 24 }, 2, false, primary, [primary])).toEqual(b);
    const wide = floatBounds({}, 64, true, primary, [primary]);
    expect(wide.width).toBe(primary.width);
    expect(wide.x).toBe(primary.x);
    expect(floatBounds({}, 1, true, primary, [primary]).width).toBeGreaterThan(
        floatBounds({}, 1, false, primary, [primary]).width,
    );
});
test.each([
    [true, false, false],
    [false, false, true],
    [true, true, true],
    [false, true, true],
])('visibility: visible=%s minimized=%s', (visible, minimized, hidden) => {
    for (const when of ['always', 'hidden'] as const) {
        expect(floatVisible({ when, enabled: false }, visible, minimized)).toBe(false);
        expect(floatVisible({ when, enabled: true }, visible, minimized)).toBe(when === 'always' || hidden);
    }
});
test('IPC requires both the registered webContents and its exact top-level document', () => {
    for (const page of ['file:///app/index.html', 'http://localhost:5123/']) {
        for (const name of [
            'snapshot',
            'decide',
            'floatOpen',
            'floatHit',
            'floatDrag',
            'send',
            'answer',
            'settings',
            'task',
            'checkpoints.restore',
        ]) {
            const exclusive = name.startsWith('float');
            expect(allowedAction('main', true, page, page, name)).toBe(!exclusive);
            expect(allowedAction('float', true, page + '#float', page, name)).toBe(
                exclusive || ['snapshot', 'decide'].includes(name),
            );
            for (const top of [false, true]) {
                expect(allowedAction('unknown', top, page, page, name)).toBe(false);
                expect(allowedAction('float', top, page, page, name)).toBe(false);
                expect(allowedAction('main', top, page + '#float', page, name)).toBe(false);
                expect(allowedAction('float', top, page + 'other#float', page, name)).toBe(false);
            }
            expect(allowedAction('float', false, page + '#float', page, name)).toBe(false);
            expect(allowedAction('main', false, page, page, name)).toBe(false);
        }
    }
});
test('legacy settings acquire a disabled float on disk; malformed incoming settings are not repaired', () => {
    const dir = fs.mkdtempSync(path.join(process.env.COOPLAND_DATA!, 'float-'));
    try {
        const { float, ...legacy } = defaults(),
            file = path.join(dir, 'settings.json');
        fs.writeFileSync(file, JSON.stringify(legacy));
        const db = new Store(dir);
        expect(float).toEqual({ enabled: false, when: 'hidden' });
        expect(db.settings.float).toEqual(float);
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).float).toEqual(float);
        for (const bad of [
            { enabled: 1 },
            { when: 'sometimes' },
            { x: NaN },
            { x: Infinity },
            { x: 2.5 },
            { y: '12' },
            { extra: true },
        ])
            expect(() =>
                validSettings({ ...db.settings, float: { ...float, ...bad } as typeof float }),
            ).toThrow();
        db.saveFloatPosition(-860, 22);
        expect(new Store(dir).settings.float).toEqual({ ...float, x: -860, y: 22 });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test.each([1, 3, 10])('single-row geometry for %i islands keeps sprite cells separate', n => {
    const seed = defaults().islands[0],
        actors = outfits(Array.from({ length: n }, (_, i) => ({ ...seed, id: String(i) })));
    expect(rowWidth(n)).toBe(78 + 128 * n);
    let previousRight = 0;
    actors.forEach((a, i) => {
        expect(islandX(i)).toBe(32 + i * 128);
        const left = islandX(i) + a.terrain.stand[0] - a.character.anchor[0];
        expect(left).toBeGreaterThanOrEqual(previousRight);
        previousRight = left + a.character.cell[0];
        expect(previousRight).toBeLessThan(rowWidth(n));
    });
});
test.each([3, 10])('%i nameplates use one baseline a pixel below the lowest terrain', n => {
    const seed = defaults().islands[0];
    const { spots } = floatLayout(outfits(Array.from({ length: n }, (_, i) => ({ ...seed, id: String(i) }))));
    const bottoms = spots.map(s => s.y + s.terrain.size[1]);
    expect(new Set(bottoms).size).toBeGreaterThan(1);
    expect(spots.map(s => s.tagTop)).toEqual(Array(n).fill(Math.max(...bottoms) + 1));
});
test('a late-opening renderer keeps eventless islands on the same idle clock as the main window', () => {
    const dir = fs.mkdtempSync(path.join(process.env.COOPLAND_DATA!, 'float-clock-'));
    const time = vi.spyOn(Date, 'now').mockReturnValue(10000);
    let svc: Service | undefined;
    try {
        const db = new Store(dir);
        svc = new Service(db, () => {});
        time.mockReturnValue(610001);
        svc.settings({ ...db.settings, islands: [...db.settings.islands, defaults().islands[0]] });
        const s = svc.snapshot(),
            map = new Map(Object.entries(s.islandFirstSeen));
        expect(projectScene(s, Date.now(), Date.now(), map).actors.map(a => a.pose.anim)).toEqual([
            'sleep',
            'sleep',
            'idle',
        ]);
    } finally {
        svc?.close();
        time.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test('oldest open approval wins across islands; a question has only an open action', () => {
    const item = (kind: InboxItem['kind'], at: number, state: InboxItem['state'] = 'open'): InboxItem => ({
        kind,
        at,
        state,
        thread: 'thread' + at,
        request: 'request' + at,
        id: String(at),
        key: String(at),
        title: '',
        detail: '',
    });
    const q = item('question', 1),
        a = item('approval', 4);
    expect(floatCard([item('approval', 7), q, item('approval', 0, 'expired'), a])).toEqual({
        item: a,
        more: 1,
        action: 'decide',
    });
    expect(floatCard([item('done', 0), q])).toEqual({ item: q, more: 0, action: 'open' });
    expect(floatCard([item('approval', 1, 'closed')])).toBeUndefined();
});

test('compact mode shrinks dimensions and persists in float-prefs.json without breaking legacy settings', () => {
    const dir = fs.mkdtempSync(path.join(process.env.COOPLAND_DATA!, 'float-compact-'));
    try {
        expect(compactRowWidth(6)).toBeLessThan(rowWidth(6));
        expect(compactStrip.rowHeight).toBeLessThan(strip.rowHeight);
        expect(readFloatPrefs(dir)).toEqual({ compact: false });
        saveFloatPrefs(dir, { compact: true });
        expect(readFloatPrefs(dir)).toEqual({ compact: true });

        // settings.json stays untouched and valid for older versions.
        const db = new Store(dir);
        expect(() => validSettings(db.settings)).not.toThrow();

        // Corrupt float-prefs.json degrades safely to compact: false.
        fs.writeFileSync(floatPrefsFile(dir), '{broken json');
        expect(readFloatPrefs(dir)).toEqual({ compact: false });

        // FloatWindow remembers compact mode across instances and resizes bounds accordingly.
        const main = Object.assign(new EventEmitter(), {
            isVisible: () => false,
            isMinimized: () => false,
            isDestroyed: () => false,
            webContents: { send: vi.fn() },
        });
        db.settings.float.enabled = true;
        const f1 = new FloatWindow(
            main as unknown as BrowserWindow,
            { db, monitor: { box: { items: [] } }, pushIndex: vi.fn() } as unknown as Service,
            'file:///index.html',
            '',
        );
        try {
            f1.sync();
            expect((f1.window as any).size[1]).toBe(strip.rowHeight);
            f1.setCompact(true);
            expect(f1.compact).toBe(true);
            expect((f1.window as any).size[1]).toBe(compactStrip.rowHeight);
            expect(readFloatPrefs(dir)).toEqual({ compact: true });
        } finally {
            f1.close();
        }
        const f2 = new FloatWindow(
            main as unknown as BrowserWindow,
            { db, monitor: { box: { items: [] } }, pushIndex: vi.fn() } as unknown as Service,
            'file:///index.html',
            '',
        );
        try {
            expect(f2.compact).toBe(true);
            f2.sync();
            expect((f2.window as any).size[1]).toBe(compactStrip.rowHeight);
        } finally {
            f2.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('top-edge docking, card-below flip, multi-monitor seam straddling, and high-DPI clamping', () => {
    const mainMon = { x: 0, y: 0, width: 1500, height: 880 };
    const leftMon = { x: -1280, y: 0, width: 1280, height: 930 };
    const topMon = { x: 0, y: -900, width: 1600, height: 900 };

    // Without a card, window height has no unused cardRoom so it can dock flush at the top edge (y === 0).
    const topCompact = floatWindowBounds({ x: 100, y: 0 }, 4, false, mainMon, [mainMon], { compact: true });
    expect(topCompact.bounds).toEqual({
        x: 100,
        y: 0,
        width: compactRowWidth(4),
        height: compactStrip.rowHeight,
    });
    expect(topCompact.cardAbove).toBe(false);

    // When a card opens while docked near the top, cardOpensBelow is true so the window stays anchored at y === 0.
    expect(cardOpensBelow(0, mainMon.y)).toBe(true);
    expect(cardOpensBelow(600, mainMon.y)).toBe(false);
    const topWithCard = floatWindowBounds({ x: 100, y: 0 }, 4, true, mainMon, [mainMon], { compact: true });
    expect(topWithCard.bounds.y).toBe(0);
    expect(topWithCard.bounds.height).toBe(compactStrip.rowHeight + strip.cardRoom);
    expect(topWithCard.cardAbove).toBe(false);

    // Near the bottom, a card opens above the bar so the row stays anchored at the bottom.
    const bottomWithCard = floatWindowBounds({ x: 100, y: 700 }, 4, true, mainMon, [mainMon], {
        compact: true,
    });
    expect(bottomWithCard.bounds.y).toBe(700 - strip.cardRoom);
    expect(bottomWithCard.cardAbove).toBe(true);

    // Multi-monitor: can glide smoothly across the seam between leftMon and mainMon without jumping.
    const straddle = clampFloatPosition(-100, 0, 300, 52, [leftMon, mainMon], mainMon);
    expect(straddle).toEqual({ x: -100, y: 0 });
    // Saved straddling position restores cleanly across restarts.
    expect(floatBounds({ x: -100, y: 0 }, 4, false, mainMon, [leftMon, mainMon], { compact: true }).x).toBe(
        -100,
    );

    // Vertically stacked monitor: can dock flush to the top of topMon (y === -900).
    expect(clampFloatPosition(200, -900, 300, 52, [topMon, mainMon], topMon)).toEqual({ x: 200, y: -900 });

    // Dragging way off all screens is clamped back on-screen so it can never be lost.
    const offLeft = clampFloatPosition(-9999, -9999, 300, 52, [leftMon, mainMon], leftMon);
    expect(offLeft).toEqual({ x: -1280, y: 0 });
    const offRight = clampFloatPosition(9999, 9999, 300, 52, [leftMon, mainMon], mainMon);
    expect(offRight).toEqual({ x: 1500 - 300, y: 880 - 52 });

    // High-DPI scaled small workArea (e.g. 200% scaling -> 800x450 DIP): clamps width & height safely.
    const hiDpi = { x: 0, y: 0, width: 800, height: 450 };
    const scaled = floatBounds({}, 20, true, hiDpi, [hiDpi], { compact: true });
    expect(scaled.width).toBeLessThanOrEqual(hiDpi.width);
    expect(scaled.height).toBeLessThanOrEqual(hiDpi.height);
    expect(scaled.x).toBeGreaterThanOrEqual(hiDpi.x);
    expect(scaled.y).toBeGreaterThanOrEqual(hiDpi.y);
});
