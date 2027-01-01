import { imageBytes, imageMax, type ChatImage } from '../../shared/attachments';
import { actionPath } from '../../shared/project-view';
import { tr } from '../../shared/i18n';
import { canvas, type Box, type Size } from './compare';
import type { DraftPart } from '../perf/drafts';

export type Source =
    | { identity: string; thread: string; path: string; turn?: never }
    | { identity: string; thread: string; turn: string; index: number; name: string };
export const labelOf = (s: Source) => ('path' in s ? s.path : s.name);
export function sentSource(thread: string, turn: string, name: string, index: number): Source {
    return { thread, turn, name, index, identity: JSON.stringify(['sent', thread, turn, index, name]) };
}
export type Original = { source: Source; version: string; image: ChatImage };
export type Loaded = Original & { bitmap: ImageBitmap };
export type Delivery = 'reference' | 'original' | 'crop';
type Metadata = Size & {
    source: Source;
    version: string;
    bytes: number;
    box?: Box;
    note: string;
    delivery: Delivery;
};
export type MediaPart = DraftPart & { media: Metadata };

export function mediaError(error: unknown) {
    const message = error instanceof Error ? error.message : '';
    return (
        [
            'attach.tooLarge',
            'panel.badImage',
            'restore.fileChanged',
            'attach.fileLimit',
            'attach.limit',
            'attach.unsupported',
            'panel.changed',
        ].find(key => message.endsWith(tr(key))) ?? 'replyImage.unavailable'
    );
}

async function digest(data: Uint8Array) {
    const result = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(result), n => n.toString(16).padStart(2, '0')).join('');
}
const storageKey = 'media:versions:1';
// No workspace names or image bytes in storage. Persist a bounded index of
// first-seen fingerprints so remounting history doesn't silently rebase it.
function previousVersions() {
    try {
        const rows = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
        if (Array.isArray(rows))
            return new Map<string, string>(
                rows
                    .slice(-512)
                    .filter(
                        row =>
                            Array.isArray(row) &&
                            row.length === 2 &&
                            row.every(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)),
                    ),
            );
    } catch {
        /* A session-only index still protects live drafts. */
    }
    return new Map<string, string>();
}
let versions: Map<string, string> | undefined;
function imageData(image: ChatImage) {
    const raw = atob(image.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

export function imageBase64(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reader.onabort = () => reject(Error(tr('panel.badImage')));
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.readAsDataURL(blob);
    });
}

export async function readOriginal(source: Source, expected?: string, refresh = false): Promise<Original> {
    let image: ChatImage;
    try {
        if ('path' in source) {
            if (actionPath(source.path) !== source.path || !/\.(png|jpe?g|webp)$/i.test(source.path))
                throw Error();
            image = await window.coop.projectView.image(source.thread, source.path);
        } else {
            const images = await window.coop.chatImages(source.thread, source.turn);
            image = images[source.index];
            if (image?.name !== source.name) throw Error();
        }
        const [key, version] = await Promise.all([
            digest(new TextEncoder().encode(source.identity)),
            digest(imageData(image)),
        ]);
        const index = (versions ??= previousVersions());
        const last = index.get(key);
        if ((expected && expected !== version) || (!refresh && last && last !== version))
            throw Error(tr('restore.fileChanged'));
        if (last !== version) {
            index.set(key, version);
            if (index.size > 512) index.delete(index.keys().next().value!);
            try {
                localStorage.setItem(storageKey, JSON.stringify([...index]));
            } catch {
                /* session only */
            }
        }
        return { source, image, version };
    } catch (e) {
        throw Error(tr(mediaError(e)));
    }
}

export async function loadOriginal(source: Source, expected?: string) {
    const original = await readOriginal(source, expected);
    try {
        const bitmap = await createImageBitmap(
            new Blob([imageData(original.image)], { type: original.image.mime }),
        );
        return { ...original, bitmap };
    } catch {
        throw Error(tr('panel.badImage'));
    }
}

function checkArea(bitmap: Size, box: Box) {
    const { x, y, width, height } = box;
    if (
        ![x, y, width, height].every(Number.isInteger) ||
        x < 0 ||
        y < 0 ||
        width < 1 ||
        height < 1 ||
        x + width > bitmap.width ||
        y + height > bitmap.height
    )
        throw Error(tr('panel.badImage'));
}

async function crop(bitmap: ImageBitmap, box: Box, version: string): Promise<ChatImage> {
    const { x, y, width, height } = box;
    const ctx = canvas(box);
    ctx.drawImage(bitmap, -x, -y);
    // Reject oversized PNGs before allocating their base64 representation.
    const blob = await new Promise<Blob | null>(resolve => ctx.canvas.toBlob(resolve, 'image/png'));
    if (!blob?.size || blob.type !== 'image/png') throw Error(tr('panel.badImage'));
    if (blob.size > imageMax) throw Error(tr('attach.tooLarge'));
    return {
        name: 'crop-' + version.slice(0, 12) + '-' + [x, y, width, height].join('-') + '.png',
        mime: 'image/png' as const,
        data: await imageBase64(blob),
    };
}

export async function mediaPart(
    item: Loaded,
    delivery: Delivery,
    note: string,
    box?: Box,
): Promise<MediaPart> {
    const { source, version, image, bitmap } = item;
    if (box) checkArea(bitmap, box);
    const media = {
        source,
        version,
        delivery,
        note: note.trim(),
        box,
        bytes: imageBytes(image),
        width: bitmap.width,
        height: bitmap.height,
    };
    if (delivery === 'reference') return { media, file: { name: labelOf(source), text: mediaText(media) } };
    if (delivery === 'original') return { media, image };
    if (!box) throw Error(tr('panel.badImage'));
    return { media, image: await crop(bitmap, box, version) };
}

export function mediaText(m: Metadata) {
    const { box } = m;
    return [
        tr('media.' + m.delivery),
        JSON.stringify(m.delivery === 'reference' ? labelOf(m.source) : labelOf(m.source).split('/').at(-1)) +
            ' · SHA-256 ' +
            m.version,
        m.width + ' × ' + m.height + ' px · ' + m.bytes + ' B',
        box && `x=${box.x}, y=${box.y}, w=${box.width}, h=${box.height} px (0,0 ${tr('media.origin')})`,
        m.note,
    ]
        .filter(Boolean)
        .join('\n');
}
