import { decorPiece, type Placement, type RoomSlot } from '../../shared/life';
import { manifest } from './assets';

// Back corners on each original room painting, outside the walking floor.
// Use identical pixel bounds for the shelf preview and the live room.
const ledges: Record<string, [[number, number], [number, number]]> = {
    claude: [
        [65, 104],
        [200, 104],
    ],
    codex: [
        [108, 92],
        [207, 100],
    ],
    antigravity: [
        [68, 104],
        [174, 104],
    ],
    forest: [
        [98, 118],
        [183, 118],
    ],
    glacier: [
        [75, 120],
        [208, 120],
    ],
    blossom: [
        [65, 112],
        [177, 112],
    ],
    reef: [
        [70, 108],
        [206, 108],
    ],
    shared: [
        [83, 94],
        [214, 94],
    ],
    techlab: [
        [56, 105],
        [216, 105],
    ],
};
export function roomSpot(room: string, slot: RoomSlot) {
    return (ledges[room] ?? ledges.shared)[slot === 'room-left' ? 0 : 1];
}
export function roomDecor(room: string, placements: readonly Pick<Placement, 'item' | 'room'>[]) {
    return placements.flatMap(({ item, room: slot }) => {
        if (!slot || item === 'campfire') return [];
        const [x, y] = roomSpot(room, slot);
        const {
            image,
            size: [width, height],
        } = manifest.daily[decorPiece[item]];
        return [{ slot, image, left: x - Math.floor(width / 2), top: y - height, width, height }];
    });
}
