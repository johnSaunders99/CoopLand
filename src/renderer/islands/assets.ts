import manifest from '../assets/island/island-manifest.json';
import type { Anim } from './model';
const prefix = '../assets/island/';
// Eager URLs let CSS portraits use a single sheet without decoding the full cast.
const outside = import.meta.glob<string>(
    [
        '../assets/island/**/*.png',
        '!../assets/island/characters/rollback/**',
        '!../assets/island/rooms/**',
        '!../assets/island/machines/**',
        '!../assets/island/town/**',
    ],
    { eager: true, import: 'default', query: '?url' },
);
// Appearance only needs the selected room's URL, not decoded room images.
const rooms = import.meta.glob<string>('../assets/island/rooms/*.png', {
    eager: true,
    import: 'default',
    query: '?url',
});
const sheets = import.meta.glob<{ anims: Record<Anim, number[]> }>('../assets/island/characters/*.json', {
    eager: true,
    import: 'default',
});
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
const skins = new Map<string, Record<string, string>>();
// A missing file disappears from a Vite glob. Validate even the optional looks
// before decoding anything, but only send core sprites and scenery to Image.
async function loadOutside() {
    const initial = Object.fromEntries(
        Object.entries(outside).filter(([path]) => !path.startsWith(prefix + 'characters/')),
    );
    const seen = new Set<string>();
    for (const c of manifest.characters) {
        const key = c.key as keyof typeof manifest.life.sheets;
        const urls: Record<string, string> = {};
        for (const table of [c, manifest.life.sheets[key], manifest.habits.sheets[key]]) {
            if (!table || !outside[prefix + table.sheet] || seen.has(table.sheet))
                throw Error('Missing or shared island atlas: ' + c.key);
            if (!sheets[prefix + table.meta] || seen.has(table.meta))
                throw Error('Missing or shared island metadata: ' + c.key);
            seen.add(table.sheet);
            seen.add(table.meta);
            urls[prefix + table.sheet] = outside[prefix + table.sheet];
        }
        if (c.group === 'core') Object.assign(initial, urls);
        else skins.set(c.key, urls);
    }
    return decode(initial);
}
let base: Promise<Atlas> | undefined, interior: Promise<Atlas> | undefined;
export function loadAtlas(room = false): Promise<Atlas> {
    base ??= loadOutside().catch(error => {
        base = undefined;
        throw error;
    });
    if (!room) return base;
    return (interior ??= Promise.all([
        base,
        import('./room-images').then(({ inside }) => decode({ ...rooms, ...inside })),
    ])
        .then(([a, b]) => Object.assign(a, b))
        .catch(error => {
            interior = undefined;
            throw error;
        }));
}

const requests = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
export function subscribeSkins(repaint: () => void) {
    listeners.add(repaint);
    return () => {
        listeners.delete(repaint);
    };
}

// One promise per look, not per scene. Commit all three images together to
// the same atlas used by rooms, including rooms opened before this request.
export async function ensureSkins(keys: Iterable<string>) {
    const atlas = await loadAtlas();
    const pending: Promise<void>[] = [];
    for (const key of new Set(keys)) {
        const urls = skins.get(key);
        if (!urls) continue;
        let request = requests.get(key);
        if (!request) {
            request = decode(urls).then(
                images => {
                    Object.assign(atlas, images);
                    for (const repaint of listeners) repaint();
                },
                error => {
                    requests.delete(key);
                    throw error;
                },
            );
            requests.set(key, request);
        }
        pending.push(request);
    }
    await Promise.all(pending);
}

// Request the actual visible sheet (including visitors and animated poses).
// Don't enqueue a new promise every frame, or spin on a broken file.
const retryAfter = new Map<string, number>();
export function skinImage(atlas: Atlas, key: string, sheet: string): HTMLImageElement | undefined {
    const image = atlas[sheet];
    if (!image && skins.has(key) && !requests.has(key) && Date.now() >= (retryAfter.get(key) ?? 0)) {
        void ensureSkins([key]).catch(() => retryAfter.set(key, Date.now() + 3000));
    }
    return image;
}
