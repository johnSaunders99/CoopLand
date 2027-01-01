import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { townSlots, type TownItem } from '../../src/shared/town';
import { loadAtlas, url } from '../../src/renderer/islands/assets';
import { drawTown, loadTownArt, type TownArt } from '../../src/renderer/islands/town-draw';
import {
    placeTownResidents,
    townApproach,
    parkNorthL,
    parkNorthR,
    postBox,
    pierBuddy,
    parkSeat,
    townRoute,
    townHit,
    townNodes,
    townPoint,
    townSlotsAt,
    townStops,
    townWalkable,
    type TownPoint,
} from '../../src/renderer/islands/town-map';

const names = Array.from({ length: 31 }, (_, i) => 'member-' + i);
const { residents } = placeTownResidents(names);
const intersects = (a: TownPoint, b: TownPoint) => Math.abs(a.x - b.x) < 42 && Math.abs(a.y - b.y) < 46;

test('only production art, loaded once on entering town, never with the overview', async () => {
    const approved: Record<string, string> = {
        'island-base.png': 'e11867ce759eba13f2a80165b86f1a7632b44d6d2bec2d091da2d94db46bca78',
        'bldg-cafe.png': '87b100646aadfd5be07ea5fe0fbdab0d0bb550a5feec0cbce7228669ade652c0',
        'bldg-post.png': 'dc9a74945a8bcfeb0429aebe879b789a62869b52c04f9cd626ac17c5ba59d137',
        'bldg-shop.png': 'c038e6e209bc7a4e9fe24f88b9796951584c2c8c67e70e6b56b1bb409e2edf91',
    };
    const files = Object.keys(approved);
    const folder = 'src/renderer/assets/island/town/';
    expect(fs.readdirSync(folder).sort()).toEqual([...files].sort());
    for (const name of files) {
        expect(
            createHash('sha256')
                .update(fs.readFileSync(folder + name))
                .digest('hex'),
            name,
        ).toBe(approved[name]);
        expect(url('town/' + name)).toBeUndefined();
    }
    const decoded: string[] = [];
    vi.stubGlobal(
        'Image',
        class {
            src = '';
            async decode() {
                decoded.push(this.src);
            }
        },
    );
    try {
        const atlas = await loadAtlas();
        decoded.length = 0;
        const art = await loadTownArt();
        expect(art.atlas).toBe(atlas);
        expect(await loadTownArt()).toBe(art);
        expect(new Set(decoded).size).toBe(4);
        expect(decoded).toHaveLength(4);
    } finally {
        vi.unstubAllGlobals();
    }
});
test('empty, two members of one island, crowded and overflow layouts never invent a resident', () => {
    expect(placeTownResidents([])).toEqual({ residents: [], overflow: [] });
    expect(placeTownResidents(['pro', 'flash', 'pro']).residents.map(r => r.id)).toEqual(['pro', 'flash']);
    expect(placeTownResidents(names.slice(0, 28)).overflow).toEqual([]);
    expect(residents).toHaveLength(28);
    expect(placeTownResidents(names).overflow).toEqual(names.slice(28));
    expect(townStops).toContainEqual(townNodes.W9);
    expect(townStops).not.toContainEqual(townNodes.W10);
    for (const a of residents) {
        expect(townWalkable(a)).toBe(true);
        expect(residents.filter(b => intersects(a, b))).toEqual([a]);
        expect(townHit({ x: a.x, y: a.y - 24 }, residents, 4)).toEqual({ kind: 'resident', id: a.id });
    }
});
test('all routes reach their pair of seats without crossing a building or furnishing', () => {
    for (const slot of townSlots) {
        const table = townSlotsAt[slot];
        expect(townWalkable(table)).toBe(false);
        const seats = ([-1, 1] as const).map(side => {
            const seat = townApproach(townStops[0], slot, side).at(-1)!;
            expect(townStops.some(home => intersects(home, seat))).toBe(false);
            for (const home of townStops) {
                const path = townApproach(home, slot, side);
                expect(path[0]).toEqual(home);
                expect(path.at(-1)).toEqual(seat);
                for (let i = 1; i < path.length; i++) {
                    const a = path[i - 1],
                        b = path[i];
                    const steps = Math.max(1, Math.abs(a.x - b.x), Math.abs(a.y - b.y));
                    for (let j = 0; j <= steps; j++) {
                        const x = a.x + ((b.x - a.x) * j) / steps,
                            y = a.y + ((b.y - a.y) * j) / steps;
                        if (!townWalkable({ x, y })) throw Error('Blocked at ' + x + ',' + y);
                    }
                }
            }
            return { id: String(side), ...seat };
        });
        expect(intersects(seats[0], seats[1])).toBe(false);
        expect(townHit(table, [...residents, ...seats], 1)).toEqual({ kind: 'slot', slot });
    }
});
test('residents win at the door, buildings and a real mail count remain accessible', () => {
    expect(townHit({ x: 288, y: 98 }, residents, 1)?.kind).toBe('resident');
    expect(townHit({ x: 288, y: 52 }, residents, 1)?.kind).toBe('cafe');
    expect(townHit({ x: 71, y: 206 }, residents, 1)?.kind).toBe('shop');
    expect(townHit({ x: 91, y: 315 }, residents, 1)?.kind).toBe('post');
    expect(townHit({ x: 285, y: 174 }, residents, 1)?.kind).toBe('park');
    expect(townHit({ x: 124, y: 280 }, residents, 0)).toBeUndefined();
    expect(townHit({ x: 124, y: 280 }, residents, 1)?.kind).toBe('post');
    expect(townHit({ x: 288, y: 77 }, [{ ...residents[0], sign: '!' }], 0)?.kind).toBe('resident');
    const crossed = [
        { id: 'near', x: 285, y: 108 },
        { id: 'far', x: 289, y: 99 },
    ];
    expect(townHit({ x: 285, y: 85 }, crossed, 0)).toEqual({ kind: 'resident', id: 'near' });
});
test('hit coordinates use actual CSS bounds even with fractional zoom and scroll', () => {
    for (const k of [0.5, 1, 1.25, 2, 3]) {
        const box = { left: 32.75, top: -50, width: k * 576, height: k * 360 };
        expect(townHit(townPoint(box, box.left + k * 124, box.top + k * 280), residents, 2)?.kind).toBe(
            'post',
        );
        expect(townPoint(box, box.left + box.width, box.top)).toBeUndefined();
        expect(townPoint(box, box.left - 1, box.top)).toBeUndefined();
    }
    expect(townPoint({ left: 0, top: 0, width: 0, height: 0 }, 0, 0)).toBeUndefined();
});

function trace(art: TownArt, now: number, reduce: boolean) {
    const calls: unknown[][] = [];
    const ctx = {
        save() {},
        restore() {},
        clearRect() {},
        translate() {},
        scale() {},
        drawImage(...args: unknown[]) {
            calls.push(['image', ...args]);
        },
        fillText(...args: unknown[]) {
            calls.push(['text', ...args]);
        },
        fillRect(...args: unknown[]) {
            calls.push(['rect', ...args]);
        },
    } as unknown as CanvasRenderingContext2D;
    const placements: TownItem[] = [
        { id: 'loan', item: 'teaTable', slot: 'park-2' },
        { id: 'stored', item: 'bench' },
    ];
    drawTown(ctx, art, {
        residents: [
            { id: 'guest', x: 48, y: 336, skin: 'deepseek', anim: 'walk', sign: '!' },
            { id: 'host', x: 288, y: 132, skin: 'deepseek_pro', anim: 'tea' },
        ],
        placements,
        mailCount: 3,
        now,
        reduce,
    });
    return calls;
}
test('threshold and feet depth, real atlas cells, still frame and live inbox painted last', () => {
    const art = {
        base: 'base',
        cafe: 'cafe',
        post: 'post',
        shop: 'shop',
        atlas: new Proxy({}, { get: (_, k) => k }),
    } as unknown as TownArt;
    const calls = trace(art, 0, false);
    expect(calls.filter(c => c[0] === 'image').map(c => c[1])).toEqual([
        'base',
        'cafe',
        'characters/deepseek_pro_life.png',
        'props/daily-teatable.png',
        'shop',
        'post',
        'characters/deepseek_life.png',
    ]);
    expect(calls.at(-2)?.[0]).toBe('rect');
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['text', '3']);
    expect(trace(art, 850, false)).not.toEqual(calls);
    expect(trace(art, 850, true)).toEqual(calls);
});

test('post, pier, north lawn and park seats have safe return paths for all 28 residents', () => {
    const targets = [
        postBox,
        pierBuddy,
        parkNorthL,
        parkNorthR,
        ...townSlots.flatMap(slot => [parkSeat(slot, 1), parkSeat(slot, -1)]),
    ];
    for (const point of targets) {
        expect(townStops.some(p => intersects(p, point))).toBe(false);
        for (const start of [...townStops, ...targets]) {
            const route = townRoute(start, point);
            expect(route[0]).toEqual(start);
            expect(route.at(-1)).toEqual(point);
            for (let i = 1; i < route.length; i++) {
                const a = route[i - 1],
                    b = route[i];
                const dx = b.x - a.x,
                    dy = b.y - a.y;
                if (dx && dy) throw Error('non-orthogonal path');
                for (let j = 0; j <= Math.abs(dx + dy); j++) {
                    const p = { x: a.x + Math.sign(dx) * j, y: a.y + Math.sign(dy) * j };
                    if (!townWalkable(p)) throw Error(JSON.stringify({ p, route }));
                }
            }
        }
    }
});
test('decorations never paint mail totals; the two existing art sheets and the real inbox remain distinct', () => {
    const images: string[] = [],
        text = vi.fn();
    const ctx = {
        save() {},
        restore() {},
        clearRect() {},
        translate() {},
        scale() {},
        fillRect() {},
        fillText: text,
        drawImage(image: string) {
            images.push(image);
        },
    } as unknown as CanvasRenderingContext2D;
    const art = { atlas: new Proxy({}, { get: (_, k) => k }) } as unknown as TownArt;
    const scene = {
        residents: [
            { id: 'a', skin: 'astra', anim: 'deliver' as const, ...postBox },
            { id: 'b', skin: 'fable', anim: 'snack' as const, ...pierBuddy },
        ],
        placements: [],
        mailCount: 0,
        reduce: true,
        now: new Date(2026, 11, 27, 20).getTime(),
    };
    for (const chapter of ['exchange', 'reply', 'wish', 'first-tea'] as const)
        drawTown(ctx, art, { ...scene, festival: { chapter, slot: 'park-2', showProp: true } });
    expect(text).not.toHaveBeenCalled();
    expect(images).toEqual(
        expect.arrayContaining([
            'characters/astra_life.png',
            'characters/fable_habit.png',
            'props/daily-lantern-on.png',
        ]),
    );
    images.length = 0;
    drawTown(ctx, art, { ...scene, mailCount: 4 });
    expect(images).not.toContain('props/daily-lantern-on.png');
    expect(text).toHaveBeenCalledTimes(1);
    expect(text.mock.calls[0][0]).toBe('4');
    expect(townHit({ x: 124, y: 280 }, scene.residents, 0)).toBeUndefined();
    expect(townHit({ x: 124, y: 280 }, scene.residents, 4)).toEqual({ kind: 'post' });
});
