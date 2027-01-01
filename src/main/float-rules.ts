import type { Settings } from '../shared/types';
import { cardOpensBelow, compactRowWidth, compactStrip, rowWidth, strip } from '../shared/float';

export const floatVisible = (s: Settings['float'], visible: boolean, minimized: boolean) =>
    s.enabled && (s.when === 'always' || !visible || minimized);

export type Rect = { x: number; y: number; width: number; height: number };
type Position = Pick<Settings['float'], 'x' | 'y'>;
export type FloatBoundsOptions = { compact?: boolean };

const overlapX = (a: Rect, b: Rect) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
const overlapY = (a: Rect, b: Rect) =>
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

function mergedHorizontalCoverage(rect: Rect, areas: readonly Rect[], minY: number): number {
    const spans: [number, number][] = [];
    for (const a of areas) {
        if (overlapY(rect, a) < minY) continue;
        const l = Math.max(rect.x, a.x),
            r = Math.min(rect.x + rect.width, a.x + a.width);
        if (r > l) spans.push([l, r]);
    }
    if (!spans.length) return 0;
    spans.sort((p, q) => p[0] - q[0]);
    let total = 0,
        [curL, curR] = spans[0];
    for (let i = 1; i < spans.length; i++) {
        const [l, r] = spans[i];
        if (l <= curR) curR = Math.max(curR, r);
        else {
            total += curR - curL;
            curL = l;
            curR = r;
        }
    }
    return total + (curR - curL);
}

function nearestArea(cx: number, cy: number, areas: readonly Rect[], fallback: Rect): Rect {
    let best = areas[0] ?? fallback,
        bestDist = Infinity;
    for (const a of areas) {
        const dx = cx < a.x ? a.x - cx : cx > a.x + a.width ? cx - (a.x + a.width) : 0;
        const dy = cy < a.y ? a.y - cy : cy > a.y + a.height ? cy - (a.y + a.height) : 0;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
            bestDist = d;
            best = a;
        }
    }
    return best;
}

// Relaxed drag clamp across single or multiple displays (in DIP coordinates):
// - Allows docking flush against the top edge (y === workArea.y) of any display.
// - Allows smoothly gliding across monitor seams without jumping.
// - Prevents moving the bar completely off all displays (keeps a reachable grip strip on screen).
export function clampFloatPosition(
    x: number,
    y: number,
    width: number,
    height: number,
    areas: readonly Rect[],
    fallback: Rect,
): { x: number; y: number } {
    const list = areas.length ? areas : [fallback];
    if (list.length === 1) {
        const a = list[0];
        return {
            x: Math.round(Math.max(a.x, Math.min(x, a.x + Math.max(0, a.width - width)))),
            y: Math.round(Math.max(a.y, Math.min(y, a.y + Math.max(0, a.height - height)))),
        };
    }
    const cand: Rect = { x: Math.round(x), y: Math.round(y), width, height };
    const minX = Math.min(width, 64),
        minY = Math.min(height, 36);
    const coveredX = mergedHorizontalCoverage(cand, list, minY);
    const hAreas = list.filter(a => overlapX(cand, a) > 0);
    if (coveredX >= minX && hAreas.length > 0) {
        const minTop = Math.min(...hAreas.map(a => a.y)),
            maxBottom = Math.max(...hAreas.map(a => a.y + a.height));
        if (cand.y >= minTop && cand.y + height <= maxBottom) return { x: cand.x, y: cand.y };
        // Clamp vertically against the overlapping monitors' vertical span while keeping horizontal position.
        const ny = Math.round(Math.max(minTop, Math.min(cand.y, Math.max(minTop, maxBottom - height))));
        if (mergedHorizontalCoverage({ ...cand, y: ny }, list, minY) >= minX) return { x: cand.x, y: ny };
    }
    const a = nearestArea(x + width / 2, y + height / 2, list, fallback);
    return {
        x: Math.round(Math.max(a.x, Math.min(x, a.x + Math.max(0, a.width - width)))),
        y: Math.round(Math.max(a.y, Math.min(y, a.y + Math.max(0, a.height - height)))),
    };
}

export function floatWindowBounds(
    pos: Position,
    count: number,
    card: boolean,
    primary: Rect,
    areas: Rect[],
    opts: FloatBoundsOptions = {},
): { bounds: Rect; rowY: number; cardAbove: boolean } {
    const { x, y } = pos;
    const compact = opts.compact === true;
    const rowHeight = compact ? compactStrip.rowHeight : strip.rowHeight;
    const baseWidth = compact ? compactRowWidth(count) : rowWidth(count);
    const list = areas.length ? areas : [primary];

    let area: Rect | undefined,
        straddling = false;
    if (x !== undefined && y !== undefined) {
        area = list.find(a => x >= a.x && y >= a.y && x < a.x + a.width && y < a.y + a.height);
        if (!area && list.length > 1) {
            const probe: Rect = { x, y, width: baseWidth, height: rowHeight };
            const minX = Math.min(baseWidth, 64),
                minY = Math.min(rowHeight, 36);
            if (mergedHorizontalCoverage(probe, list, minY) >= minX) {
                let bestOverlap = 0;
                for (const a of list) {
                    const ov = overlapX(probe, a) * overlapY(probe, a);
                    if (ov > bestOverlap) {
                        bestOverlap = ov;
                        area = a;
                    }
                }
                if (area && y >= area.y) straddling = true;
                else area = undefined;
            }
        }
    }

    const a = area ?? primary;
    const width = Math.min(a.width, Math.max(baseWidth, card ? strip.cardWidth + 12 : 0));
    const height = Math.min(a.height, rowHeight + (card ? strip.cardRoom : 0));
    const right = a.x + Math.max(0, a.width - width);

    if (!area) {
        const defaultRowY = Math.max(a.y, a.y + a.height - rowHeight - 16);
        const wy = card ? Math.max(a.y, defaultRowY - strip.cardRoom) : defaultRowY;
        const clampedY = Math.min(wy, a.y + Math.max(0, a.height - height));
        return {
            bounds: { width, height, x: Math.max(a.x, right - 16), y: clampedY },
            rowY: defaultRowY,
            cardAbove: card && clampedY < defaultRowY,
        };
    }

    const rowY = Math.max(a.y, Math.min(y!, a.y + Math.max(0, a.height - rowHeight)));
    const below = card && cardOpensBelow(rowY, a.y, strip.cardRoom);
    const wy = card
        ? below
            ? Math.min(rowY, a.y + Math.max(0, a.height - height))
            : Math.max(a.y, rowY - strip.cardRoom)
        : rowY;
    const canStraddle =
        straddling ||
        (list.length > 1 &&
            (x! + width > a.x + a.width || x! < a.x) &&
            list.filter(
                d =>
                    overlapX({ x: x!, y: wy, width, height }, d) > 0 &&
                    overlapY({ x: x!, y: wy, width, height }, d) > 0,
            ).length > 1);
    const wx = canStraddle
        ? clampFloatPosition(x!, wy, width, height, list, a).x
        : Math.max(a.x, Math.min(x!, right));

    return {
        bounds: { width, height, x: wx, y: wy },
        rowY,
        cardAbove: card && !below,
    };
}

export function floatBounds(
    pos: Position,
    count: number,
    card: boolean,
    primary: Rect,
    areas: Rect[],
    opts: FloatBoundsOptions = {},
): Rect {
    return floatWindowBounds(pos, count, card, primary, areas, opts).bounds;
}

export function allowedAction(
    sender: 'main' | 'float' | 'unknown',
    top: boolean,
    url: string,
    page: string,
    name: string,
) {
    if (!top || sender === 'unknown') return false;
    const exclusive = name === 'floatHit' || name === 'floatOpen' || name === 'floatDrag';
    return sender === 'main'
        ? url === page && !exclusive
        : url === page + '#float' && (exclusive || name === 'decide' || name === 'snapshot');
}
