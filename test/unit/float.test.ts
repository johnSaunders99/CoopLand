import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { FloatWindow } from '../../src/main/float';
import { floatLayout } from '../../src/renderer/islands/layout';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { projectScene } from '../../src/renderer/islands/model';
import { defaults, Store, validSettings } from '../../src/main/store';
import { allowedAction, floatBounds, floatVisible } from '../../src/main/float-rules';
import { floatCard, islandX, rowWidth } from '../../src/shared/float';
import { outfits } from '../../src/shared/island-art';
import type { InboxItem } from '../../src/shared/types';

vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    const display = { workArea: { x: 0, y: 0, width: 1000, height: 800 } };
    return {
        screen: Object.assign(new EventEmitter(), {
            getPrimaryDisplay: () => display,
            getAllDisplays: () => [display],
        }),
        BrowserWindow: class extends EventEmitter {
            visible = false;
            webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), send: vi.fn() });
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
            setIgnoreMouseEvents() {}
            destroy() {
                this.emit('closed');
            }
            loadURL = async () => {};
            pos = [0, 0];
            getPosition = () => this.pos;
            setBounds(b: { x: number; y: number }) {
                this.pos = [b.x, b.y];
            }
        },
    };
});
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
