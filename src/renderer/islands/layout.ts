import { strip } from '../../shared/float';
import { dock } from '../../shared/island-art';
import manifest from '../assets/island/island-manifest.json';
import { pier, type Actor } from './model';

export type Spot = {
    x: number;
    y: number;
    row: number;
    col: number;
    id: string;
    terrain: typeof dock;
    actor?: Actor;
};
const foreground = manifest.props.clouds.filter((_, n) => n % 3 === 0);
// A lane spans the map, so it must clear every pair of feet in its row
// and the highest possible sign (including floating Zs) in the next row.
function cloudLanes(spots: Spot[]) {
    const rows = new Map<number, Spot[]>();
    for (const s of spots) {
        const row = rows.get(s.y);
        if (row) row.push(s);
        else rows.set(s.y, [s]);
    }
    const ordered = [...rows.values()].sort((a, b) => a[0].y - b[0].y);
    return ordered.flatMap((row, n) => {
        const top = Math.max(...row.map(s => s.y + s.terrain.stand[1])) + 4;
        const next = ordered[n + 1] ?? [];
        const bottom = Math.min(
            ...row.map(s => s.y + s.terrain.size[1] - 2),
            ...next.map(s =>
                s.actor
                    ? s.y +
                      s.terrain.stand[1] -
                      Math.max(s.actor.character.anchor[1], s.actor.character.figureHeight + 22) -
                      2
                    : s.y - 2,
            ),
        );
        for (let j = 0; j < foreground.length; j++) {
            const cloud = foreground[(n + j) % foreground.length];
            if (cloud.size[1] <= bottom - top)
                return [
                    {
                        cloud,
                        y: Math.floor((top + bottom - cloud.size[1]) / 2),
                        phase: (0.21 + n * 0.317) % 1,
                    },
                ];
        }
        return [];
    });
}
export function cloudRect(lane: ReturnType<typeof cloudLanes>[number], mapWidth: number, ms: number) {
    const [width, height] = lane.cloud.size,
        period = mapWidth + width + 60;
    return { x: Math.round(((lane.phase * period + ms * 0.004) % period) - width), y: lane.y, width, height };
}
// All nameplates share the bottom of the tallest terrain (the 1 px gap also clears its bob).
export function floatLayout<T extends Pick<Actor, 'island' | 'terrain'>>(actors: T[]) {
    const y = 70,
        tagTop = y + actors.reduce((height, a) => Math.max(height, a.terrain.size[1]), 0) + 1;
    const spots = actors.map((actor, col) => ({
        actor,
        terrain: actor.terrain,
        id: actor.island.id,
        row: 0,
        col,
        x: col * strip.pitch,
        y,
        tagTop,
    }));
    return { width: actors.length * strip.pitch, height: strip.rowHeight, lanes: [], spots };
}
// F1: `life` adds the life island beside the dock (or below the last row when the map is narrow); it has no actor.
export function layout(
    actors: Actor[],
    viewport: { width: number; height: number },
    scale: number,
    life?: { id: string; terrain: typeof dock },
) {
    const width = Math.max(320, Math.floor(viewport.width / scale));
    const columns = Math.max(2, Math.floor((width - 16) / 156));
    const perRow = Math.min(columns, Math.max(2, Math.ceil(actors.length / 2)));
    const rows = Math.max(2, Math.ceil(actors.length / perRow));
    const stage = Math.max(344, Math.floor(viewport.height / scale));
    const cy = Math.floor((stage - 98) / 2);
    const height = stage + Math.max(0, rows - 2) * 160;
    const spread = Math.min(139, cy - 29);
    const spots: Spot[] = [
        { id: pier, terrain: dock, x: Math.floor((width - 128) / 2), y: cy, row: -1, col: 0 },
    ];
    actors.forEach((actor, n) => {
        const pair = actors.length === 2;
        const row = pair ? n : Math.floor(n / perRow);
        const col = pair ? n : row % 2 ? perRow - 1 - (n % perRow) : n % perRow;
        const pitch = Math.min(203, Math.floor((width - 8) / perRow));
        const x = Math.floor(width / 2 + (col - (perRow - 1) / 2) * pitch - 64);
        const y = row === 0 ? cy - spread : cy + Math.min(127, spread + 2) + (row - 1) * 160;
        spots.push({ actor, terrain: actor.terrain, x, y, row, col, id: actor.island.id });
    });
    const bottom = spots.at(-1)!.y + spots.at(-1)!.terrain.size[1] + 25;
    if (life) {
        const x = spots[0].x + 176,
            beside = x + life.terrain.size[0] <= width - 4;
        spots.push({
            id: life.id,
            terrain: life.terrain,
            x: beside ? x : spots[0].x,
            y: beside ? cy : spots.at(-1)!.y + 160,
            row: -2,
            col: 0,
        });
    }
    return {
        width,
        height: Math.max(height, bottom, life ? spots.at(-1)!.y + spots.at(-1)!.terrain.size[1] + 25 : 0),
        spots,
        lanes: cloudLanes(spots),
    };
}
export const adjacent = (a: Spot, b: Spot) => a.row === b.row && Math.abs(a.col - b.col) === 1;
