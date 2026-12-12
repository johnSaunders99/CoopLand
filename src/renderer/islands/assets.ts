import manifest from '../assets/island/island-manifest.json';
import type { Anim } from './model';
const prefix = '../assets/island/';
// 1.5.0: the life sheets (tea, read, stretch, walk) now also play on the island map, so they load with the base atlas.
const outside = import.meta.glob<string>(
    ['../assets/island/**/*.png', '!../assets/island/rooms/**', '!../assets/island/machines/**'],
    { eager: true, import: 'default', query: '?url' },
);
// Appearance only needs the selected room's URL, not decoded room images.
const rooms = import.meta.glob<string>('../assets/island/rooms/*.png', {
    eager: true,
    import: 'default',
    query: '?url',
});
const sheets = import.meta.glob<{ anims: Record<Anim, number[]> }>(
    [
        '../assets/island/characters/*.json',
        '!../assets/island/characters/*_life.json',
        '!../assets/island/characters/*_habit.json',
    ],
    { eager: true, import: 'default' },
);
export const url = (path: string) => outside[prefix + path] ?? rooms[prefix + path];
export const frames = (meta: string, anim: Anim) => sheets[prefix + meta].anims[anim];
export { manifest };
export type Atlas = Record<string, HTMLImageElement>;
async function decode(urls: Record<string, string>): Promise<Atlas> {
    return Object.fromEntries(
        await Promise.all(
            Object.entries(urls).map(async ([key, src]) => {
                const image = new Image();
                image.src = src;
                await image.decode();
                return [key.slice(prefix.length), image];
            }),
        ),
    );
}
let base: Promise<Atlas> | undefined, interior: Promise<Atlas> | undefined;
export function loadAtlas(room = false): Promise<Atlas> {
    base ??= decode(outside).catch(error => {
        base = undefined;
        throw error;
    });
    if (!room) return base;
    return (interior ??= Promise.all([
        base,
        import('./room-images').then(({ inside }) => decode({ ...rooms, ...inside })),
    ])
        .then(([a, b]) => ({ ...a, ...b }))
        .catch(error => {
            interior = undefined;
            throw error;
        }));
}
