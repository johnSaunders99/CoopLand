// Room floor geometry, dynamic capacity, furniture-safe pathfinding, and overlap-free wandering.
// Pure local math (zero tokens, deterministic with seeded PRNG, O(1) per character tick).
import { weights } from './habits';

export type Point = readonly [number, number];
export type MutablePoint = [number, number];
export interface RoomGeometry {
    key: string;
    size: readonly number[];
    door: readonly number[];
    main: readonly number[];
    subs: readonly (readonly number[])[];
}
export type RestAnim = 'idle' | 'tea' | 'read' | 'stretch';
export interface WanderState {
    pos: MutablePoint;
    path?: MutablePoint[];
    start: number;
    end: number;
    mode: 'walk' | 'rest';
    restAnim: RestAnim;
    flip: boolean;
}

// Walkable floor polygons in room pixel coordinates (feet anchor positions), traced around furniture
// and walls for all nine pixel-art rooms in src/renderer/assets/island/rooms/.
export const FLOOR_POLYGONS: Record<string, readonly Point[]> = {
    shared: [
        [66, 96],
        [218, 96],
        [220, 126],
        [232, 170],
        [44, 170],
    ],
    claude: [
        [64, 112],
        [200, 112],
        [200, 150],
        [214, 176],
        [44, 176],
    ],
    codex: [
        [96, 102],
        [214, 102],
        [214, 156],
        [242, 176],
        [48, 176],
        [48, 156],
        [96, 146],
    ],
    antigravity: [
        [66, 108],
        [194, 108],
        [220, 138],
        [260, 148],
        [266, 174],
        [44, 174],
    ],
    forest: [
        [78, 120],
        [202, 120],
        [202, 142],
        [254, 148],
        [262, 182],
        [46, 182],
    ],
    glacier: [
        [72, 122],
        [212, 122],
        [212, 156],
        [264, 162],
        [268, 186],
        [48, 186],
    ],
    blossom: [
        [68, 114],
        [188, 114],
        [188, 150],
        [258, 156],
        [262, 178],
        [48, 178],
    ],
    reef: [
        [68, 112],
        [208, 112],
        [208, 134],
        [254, 138],
        [262, 172],
        [46, 172],
    ],
    techlab: [
        [58, 108],
        [216, 108],
        [216, 156],
        [260, 160],
        [262, 170],
        [46, 170],
    ],
};

// Central open hub point inside each room polygon with clear line-of-sight to every corner.
export const FLOOR_HUBS: Record<string, Point> = {
    shared: [142, 142],
    claude: [132, 148],
    codex: [148, 152],
    antigravity: [142, 148],
    forest: [146, 156],
    glacier: [144, 158],
    blossom: [136, 154],
    reef: [144, 146],
    techlab: [138, 146],
};

export function floorPolygon(room: RoomGeometry): readonly Point[] {
    const known = FLOOR_POLYGONS[room.key];
    if (known) return known;
    const pts = [...room.subs, room.main];
    const xs = pts.map(p => p[0]),
        ys = pts.map(p => p[1]);
    const minX = Math.max(24, Math.min(...xs) - 16),
        maxX = Math.min(room.size[0] - 24, Math.max(...xs) + 16);
    const minY = Math.max(60, Math.min(...ys) - 10),
        maxY = Math.min(room.size[1] - 14, Math.max(...ys) + 10);
    return [
        [minX, minY],
        [maxX, minY],
        [maxX, maxY],
        [minX, maxY],
    ];
}

export function floorHub(room: RoomGeometry): Point {
    const known = FLOOR_HUBS[room.key];
    if (known) return known;
    const poly = floorPolygon(room);
    const x = Math.round(poly.reduce((s, p) => s + p[0], 0) / poly.length);
    const y = Math.round(poly.reduce((s, p) => s + p[1], 0) / poly.length);
    return [x, y];
}

export function polygonArea(poly: readonly Point[]): number {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i],
            b = poly[(i + 1) % poly.length];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) / 2;
}

const onSegment = (p: Point, a: Point, b: Point) => {
    const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
    if (Math.abs(cross) > 1e-6) return false;
    return (
        p[0] >= Math.min(a[0], b[0]) - 1e-6 &&
        p[0] <= Math.max(a[0], b[0]) + 1e-6 &&
        p[1] >= Math.min(a[1], b[1]) - 1e-6 &&
        p[1] <= Math.max(a[1], b[1]) + 1e-6
    );
};

export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i],
            b = poly[j];
        if (onSegment(p, a, b)) return true;
        const intersect =
            a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0];
        if (intersect) inside = !inside;
    }
    return inside;
}

function segmentsProperlyCross(a: Point, b: Point, c: Point, d: Point): boolean {
    const ccw = (p: Point, q: Point, r: Point) =>
        (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = ccw(a, b, c),
        d2 = ccw(a, b, d),
        d3 = ccw(c, d, a),
        d4 = ccw(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function segmentInsidePolygon(a: Point, b: Point, poly: readonly Point[]): boolean {
    if (!pointInPolygon(a, poly) || !pointInPolygon(b, poly)) return false;
    for (let i = 0; i < poly.length; i++) {
        const c = poly[i],
            d = poly[(i + 1) % poly.length];
        if (segmentsProperlyCross(a, b, c, d)) return false;
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]),
        steps = Math.max(2, Math.ceil(len / 5));
    for (let i = 1; i < steps; i++) {
        const k = i / steps;
        if (!pointInPolygon([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], poly)) return false;
    }
    return true;
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function nearestInside(p: Point, poly: readonly Point[], hub: Point): MutablePoint {
    if (pointInPolygon(p, poly)) return [Math.round(p[0]), Math.round(p[1])];
    // Pull toward hub until safely inside the floor polygon.
    for (let i = 1; i <= 20; i++) {
        const k = i / 20;
        const cand: Point = [p[0] + (hub[0] - p[0]) * k, p[1] + (hub[1] - p[1]) * k];
        if (pointInPolygon(cand, poly)) return [Math.round(cand[0]), Math.round(cand[1])];
    }
    return [hub[0], hub[1]];
}

// Furniture-safe polyline path between two points in the room.
export function findWalkPath(from: Point, to: Point, room: RoomGeometry): MutablePoint[] {
    const poly = floorPolygon(room),
        hub = floorHub(room);
    const a = nearestInside(from, poly, hub),
        b = nearestInside(to, poly, hub);
    if (dist(a, b) < 1) return [a, b];
    if (segmentInsidePolygon(a, b, poly)) return [a, b];
    const h: MutablePoint = [hub[0], hub[1]];
    if (segmentInsidePolygon(a, h, poly) && segmentInsidePolygon(h, b, poly)) return [a, h, b];
    // Secondary fallback: try interior candidate waypoints minimizing total length.
    let best: MutablePoint[] | undefined,
        bestLen = Infinity;
    for (const s of room.subs) {
        const w: MutablePoint = [s[0], s[1]];
        if (segmentInsidePolygon(a, w, poly) && segmentInsidePolygon(w, b, poly)) {
            const len = dist(a, w) + dist(w, b);
            if (len < bestLen) {
                bestLen = len;
                best = [a, w, b];
            }
        }
    }
    return best ?? [a, h, b];
}

export function pathLength(path: readonly Point[]): number {
    let total = 0;
    for (let i = 1; i < path.length; i++) total += dist(path[i - 1], path[i]);
    return total;
}

export function walkDuration(path: readonly Point[], msPerPx = 28): number {
    return Math.max(200, Math.ceil(pathLength(path) * msPerPx));
}

export function samplePath(
    path: readonly Point[],
    start: number,
    end: number,
    now: number,
    defaultFlip = false,
): { x: number; y: number; flip: boolean } {
    if (path.length === 0) return { x: 0, y: 0, flip: defaultFlip };
    if (path.length === 1) return { x: Math.round(path[0][0]), y: Math.round(path[0][1]), flip: defaultFlip };
    const k = Math.min(1, Math.max(0, (now - start) / Math.max(1, end - start)));
    const total = pathLength(path);
    if (total <= 0) return { x: Math.round(path[0][0]), y: Math.round(path[0][1]), flip: defaultFlip };
    let target = k * total;
    for (let i = 1; i < path.length; i++) {
        const a = path[i - 1],
            b = path[i],
            seg = dist(a, b);
        if (target <= seg || i === path.length - 1) {
            const t = seg > 0 ? Math.min(1, Math.max(0, target / seg)) : 1;
            const dx = b[0] - a[0];
            return {
                x: Math.round(a[0] + dx * t),
                y: Math.round(a[1] + (b[1] - a[1]) * t),
                flip: dx > 0 ? true : dx < 0 ? false : defaultFlip,
            };
        }
        target -= seg;
    }
    const last = path[path.length - 1];
    return { x: Math.round(last[0]), y: Math.round(last[1]), flip: defaultFlip };
}

// Capacity scales with each room's open walkable floor area (far beyond the legacy 6-seat cap).
export function roomCapacity(room: RoomGeometry): number {
    const area = polygonArea(floorPolygon(room));
    return Math.max(room.subs.length, Math.min(36, Math.floor(area / 450)));
}

const spotCache = new Map<string, MutablePoint[]>();
// Generate walkable rest/wander spots scaled by room area and resident count.
export function restSpots(room: RoomGeometry, needed = 0): MutablePoint[] {
    const cap = roomCapacity(room),
        target = Math.min(cap, Math.max(12, needed + 6));
    const cacheKey = `${room.key}:${room.size[0]}x${room.size[1]}:${target}`;
    const cached = spotCache.get(cacheKey);
    if (cached) return cached;

    const poly = floorPolygon(room),
        area = polygonArea(poly);
    const minX = Math.min(...poly.map(p => p[0])),
        maxX = Math.max(...poly.map(p => p[0]));
    const minY = Math.min(...poly.map(p => p[1])),
        maxY = Math.max(...poly.map(p => p[1]));

    const points: MutablePoint[] = [];
    const add = (p: Point, minGap: number) => {
        if (!pointInPolygon(p, poly)) return false;
        if (points.some(q => dist(p, q) < minGap)) return false;
        points.push([Math.round(p[0]), Math.round(p[1])]);
        return true;
    };

    // Start with familiar sub positions that fall cleanly inside the floor polygon.
    const baseGap = Math.max(15, Math.min(26, Math.floor(Math.sqrt(area / Math.max(1, target)) * 0.78)));
    for (const s of room.subs) add([s[0], s[1]], Math.min(18, baseGap));

    // Fill with a staggered interior grid, relaxing step slightly if needed to meet target count.
    for (const step of [baseGap + 4, baseGap, Math.max(14, baseGap - 4), 13]) {
        if (points.length >= target) break;
        const rowStep = Math.max(12, Math.round(step * 0.78));
        let row = 0;
        for (let y = minY + 6; y <= maxY - 4 && points.length < target; y += rowStep, row++) {
            const offset = row % 2 ? Math.round(step / 2) : 0;
            for (let x = minX + 8 + offset; x <= maxX - 8 && points.length < target; x += step) {
                add([x, y], Math.max(13, step - 3));
            }
        }
    }

    if (!points.length) {
        const hub = floorHub(room);
        points.push([hub[0], hub[1]]);
    }
    spotCache.set(cacheKey, points);
    return points;
}

export function pickRestAnim(character: string, now: number, rand: () => number): RestAnim {
    if (rand() < 0.45) return 'idle';
    const w = weights(character, new Date(now)),
        kinds: readonly ('tea' | 'read' | 'stretch')[] = ['tea', 'read', 'stretch'];
    const total = kinds.reduce((sum, k) => sum + w[k], 0);
    let r = rand() * (total || kinds.length),
        chosen: RestAnim = kinds[0];
    for (const k of kinds) {
        const n = total ? w[k] : 1;
        if (n <= 0) continue;
        chosen = k;
        r -= n;
        if (r < 0) break;
    }
    return chosen;
}

// Minimum comfortable spacing between two resting/target feet positions, adapting smoothly to crowd size.
export function separationFor(room: RoomGeometry, count: number): number {
    const area = polygonArea(floorPolygon(room));
    return Math.max(15, Math.min(26, Math.floor(Math.sqrt(area / Math.max(1, count * 1.4)) * 0.72)));
}

function pickStartSpot(spots: readonly Point[], reserved: readonly Point[], minSep: number): MutablePoint {
    for (const p of spots) {
        if (reserved.every(r => dist(p, r) >= minSep)) return [p[0], p[1]];
    }
    // Anti-overlap fallback: maximize distance to closest occupied position.
    let best = spots[0],
        bestMin = -1;
    for (const p of spots) {
        const d = reserved.length ? Math.min(...reserved.map(r => dist(p, r))) : Infinity;
        if (d > bestMin) {
            bestMin = d;
            best = p;
        }
    }
    return [best[0], best[1]];
}

export function stepWanderer(o: {
    prev?: WanderState;
    room: RoomGeometry;
    character: string;
    now: number;
    spots: readonly Point[];
    reserved: readonly Point[];
    minSep: number;
    rand: () => number;
    initialAnim?: RestAnim;
    preferredStart?: Point;
    reduce?: boolean;
}): WanderState {
    const { prev, room, character, now, spots, reserved, minSep, rand, reduce } = o;
    const poly = floorPolygon(room),
        hub = floorHub(room);

    if (!prev) {
        const startPos =
            o.preferredStart &&
            pointInPolygon(o.preferredStart, poly) &&
            reserved.every(r => dist(o.preferredStart!, r) >= minSep)
                ? ([Math.round(o.preferredStart[0]), Math.round(o.preferredStart[1])] as MutablePoint)
                : pickStartSpot(spots, reserved, minSep);
        return {
            pos: startPos,
            start: now,
            end: reduce ? Infinity : now + 3000 + Math.floor(rand() * 5000),
            mode: 'rest',
            restAnim: o.initialAnim ?? pickRestAnim(character, now, rand),
            flip: rand() < 0.5,
        };
    }

    if (reduce) {
        const pos = prev.mode === 'walk' && prev.path?.length ? prev.path[prev.path.length - 1] : prev.pos;
        return { ...prev, pos: [pos[0], pos[1]], path: undefined, mode: 'rest', end: Infinity };
    }

    // Still inside current rest or walk window: keep exact state (no extra work).
    if (now < prev.end) return prev;

    // Finished a walk (or woke up after window was hidden): land cleanly at destination, never replay missed walks.
    if (prev.mode === 'walk') {
        const dest = prev.path?.length ? prev.path[prev.path.length - 1] : prev.pos;
        const pos = nearestInside(dest, poly, hub);
        return {
            pos,
            start: now,
            end: now + 4000 + Math.floor(rand() * 6000),
            mode: 'rest',
            restAnim: pickRestAnim(character, now, rand),
            flip: prev.flip,
        };
    }

    // Finished resting: pick a new walkable target avoiding furniture and other characters' reserved positions.
    const here = nearestInside(prev.pos, poly, hub);
    const pickFrom = (sep: number) =>
        spots.filter(p => dist(p, here) >= 18 && reserved.every(r => dist(p, r) >= sep));
    let choices = pickFrom(minSep);
    if (!choices.length) choices = pickFrom(Math.max(12, Math.floor(minSep * 0.72)));

    if (!choices.length) {
        // Crowded deadlock guard: stay resting peacefully instead of colliding or spinning.
        return {
            pos: here,
            start: now,
            end: now + 3000 + Math.floor(rand() * 3000),
            mode: 'rest',
            restAnim: pickRestAnim(character, now, rand),
            flip: prev.flip,
        };
    }

    const dest = choices[Math.floor(rand() * choices.length)];
    const path = findWalkPath(here, dest, room),
        dur = walkDuration(path);
    const dx = path.length > 1 ? path[1][0] - path[0][0] : 0;
    return {
        pos: [path[path.length - 1][0], path[path.length - 1][1]],
        path,
        start: now,
        end: now + dur,
        mode: 'walk',
        restAnim: prev.restAnim,
        flip: dx > 0 ? true : dx < 0 ? false : prev.flip,
    };
}
