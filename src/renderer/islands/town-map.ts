import type { TownSlot } from '../../shared/town';

// Artwork coordinates, never CSS pixels. Residents are anchored at their feet.
export const townWidth = 576,
    townHeight = 360;
export type TownPoint = { x: number; y: number };
export type TownResident = TownPoint & { id: string; sign?: string; working?: boolean };
type Rect = TownPoint & { w: number; h: number };
const point = (x: number, y: number) => ({ x, y });
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const inside = ({ x, y }: TownPoint, r: Rect) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;

// Transparent margins belong to the image, not the hit area or the footprint.
export const townBuildings = [
    { kind: 'cafe', x: 216, y: 24, feet: 108, bounds: rect(223, 25, 130, 83) },
    { kind: 'shop', x: 24, y: 168, feet: 248, bounds: rect(33, 181, 99, 82) },
    { kind: 'post', x: 24, y: 288, feet: 336, bounds: rect(26, 290, 118, 46) },
] as const;
const park = rect(192, 168, 192, 72);
export const mailBadge = rect(111, 275, 29, 13);
export const townSlotsAt: Record<TownSlot, TownPoint> = {
    'park-1': point(228, 209),
    'park-2': point(288, 209),
    'park-3': point(348, 209),
};
const plots = (Object.keys(townSlotsAt) as TownSlot[]).map(slot => {
    const { x, y } = townSlotsAt[slot];
    return { slot, bounds: rect(x - 14, y - 23, 28, 27) };
});

export const townNodes = {
    W0: point(48, 336),
    W1: point(108, 132),
    W2: point(288, 132),
    W3: point(432, 132),
    W4: point(144, 248),
    W5: point(216, 204),
    W6: point(360, 204),
    W7: point(192, 260),
    W8: point(288, 252),
    W9: point(384, 268),
    W10: point(408, 248),
};
// The inner ledge is deliberately conservative. Always reserve all three plots, even
// when empty, so furnishing the park never puts furniture underneath a bystander.
const ground = [rect(36, 44, 504, 256), rect(32, 288, 136, 60), rect(414, 288, 110, 60)];
export function townWalkable(p: TownPoint) {
    return (
        ground.some(r => inside(p, r)) &&
        !townBuildings.some(b => inside(p, b.bounds)) &&
        !plots.some(s => inside(p, s.bounds))
    );
}

// W9 and W10 overlap: only W9 can be a resting stop. Keep the approach to the
// park clear for a seated pair, even at capacity. Never shrink residents to fit.
const { W0, W1, W2, W3, W4, W7, W9 } = townNodes;
export const townStops = [
    W2,
    W7,
    W4,
    W3,
    W0,
    W9,
    W1,
    point(480, 215),
    point(183, 76),
    point(384, 74),
    point(161, 134),
    point(214, 147),
    point(349, 147),
    point(54, 138),
    point(483, 145),
    point(532, 136),
    point(515, 78),
    point(72, 75),
    point(154, 191),
    point(427, 196),
    point(251, 273),
    point(315, 262),
    point(514, 281),
    point(446, 274),
    point(458, 339),
    point(528, 203),
    point(125, 72),
    point(455, 72),
] as const;
export function placeTownResidents(ids: readonly string[]) {
    const roster = [...new Set(ids)];
    return {
        residents: roster.slice(0, townStops.length).map((id, i) => ({ id, ...townStops[i] })),
        overflow: roster.slice(townStops.length),
    };
}

export const postBox = point(156, 336),
    pierBuddy = point(96, 336),
    parkNorthL = point(258, 178),
    parkNorthR = point(304, 178);
export function parkSeat(slot: TownSlot, side: -1 | 1) {
    const { x, y } = townSlotsAt[slot];
    return point(x + 30 * side, y);
}

// Take the dogleg from the western pier. Use the gap beside the western plot
// when changing lanes; never cut through the furniture even on an empty island.
function toLane(p: TownPoint) {
    if (p.y === 336) return [p, point(166, 336), point(166, 276), point(192, 276), W7, point(192, 231)];
    return [p, point(p.x, p.y <= 178 ? 158 : 231)];
}
export function townRoute(from: TownPoint, to: TownPoint): TownPoint[] {
    if (from.x === to.x && from.y === to.y) return [from];
    const a = toLane(from),
        b = toLane(to);
    const start = a.at(-1)!,
        end = b.at(-1)!;
    if (start.y !== end.y) {
        const x = to.y === 209 ? to.x : from.y === 209 ? from.x : to === W4 || from === W4 ? W4.x : 198;
        a.push(point(x, start.y), point(x, end.y));
    }
    return [...a, ...b.reverse()];
}
export function townApproach(home: TownPoint, slot: TownSlot, side: -1 | 1): TownPoint[] {
    return townRoute(home, parkSeat(slot, side));
}

export function townPoint(
    bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
    clientX: number,
    clientY: number,
): TownPoint | undefined {
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const x = Math.floor(((clientX - bounds.left) * townWidth) / bounds.width),
        y = Math.floor(((clientY - bounds.top) * townHeight) / bounds.height);
    if (x >= 0 && x < townWidth && y >= 0 && y < townHeight) return { x, y };
}
export type TownHit =
    | { kind: 'resident'; id: string }
    | { kind: 'slot'; slot: TownSlot }
    | { kind: 'shop' | 'cafe' | 'post' | 'park' };
export function townHit(
    p: TownPoint | undefined,
    residents: readonly TownResident[],
    mailCount: number,
): TownHit | undefined {
    if (!p) return;
    if (mailCount > 0 && inside(p, mailBadge)) return { kind: 'post' };
    // Work glyphs are painted on top of the entire scene, not part of the body sprite.
    for (let i = residents.length - 1; i >= 0; i--) {
        const r = residents[i];
        if (r.sign && inside(p, rect(r.x - 7, r.y - 64, 17, 17))) return { kind: 'resident', id: r.id };
    }
    // Pick the nearest visible figure first, matching the stable depth order used to draw.
    let front: TownResident | undefined;
    for (const r of residents)
        if (
            inside(p, rect(r.x - 21, r.y - 45, 42, 46)) &&
            (!front || (!!r.working === !!front.working ? r.y >= front.y : r.working))
        )
            front = r;
    if (front) return { kind: 'resident', id: front.id };
    const building = townBuildings.find(b => inside(p, b.bounds));
    if (building) return { kind: building.kind };
    const plot = plots.find(s => inside(p, s.bounds));
    if (plot) return { kind: 'slot', slot: plot.slot };
    if (inside(p, park)) return { kind: 'park' };
}
