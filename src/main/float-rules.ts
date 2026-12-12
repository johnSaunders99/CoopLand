import type { Settings } from '../shared/types';
import { rowWidth, strip } from '../shared/float';

export const floatVisible = (s: Settings['float'], visible: boolean, minimized: boolean) =>
    s.enabled && (s.when === 'always' || !visible || minimized);

type Rect = { x: number; y: number; width: number; height: number };
type Position = Pick<Settings['float'], 'x' | 'y'>;
export function floatBounds(pos: Position, count: number, card: boolean, primary: Rect, areas: Rect[]): Rect {
    const { x, y } = pos;
    const area =
        x !== undefined && y !== undefined
            ? areas.find(a => x >= a.x && y >= a.y && x < a.x + a.width && y < a.y + a.height)
            : undefined;
    const a = area ?? primary,
        width = Math.min(a.width, Math.max(rowWidth(count), card ? strip.cardWidth + 12 : 0));
    const height = Math.min(a.height, strip.rowHeight + strip.cardRoom);
    const right = a.x + a.width - width,
        bottom = a.y + a.height - height;
    return {
        width,
        height,
        x: area ? Math.min(x!, right) : Math.max(a.x, right - 16),
        y: area ? Math.min(y!, bottom) : Math.max(a.y, bottom - 16),
    };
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
