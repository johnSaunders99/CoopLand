import type { Island, Snapshot } from './types';
import { effectiveModel } from './island-art';
export type ChatImage = { name: string; mime: 'image/png' | 'image/jpeg' | 'image/webp'; data: string };
export type CodeQuote = {
    path: string;
    start: number;
    end: number;
    text: string;
    note: string;
    turn?: string;
};
export const imageMax = 5 * 1024 * 1024;
export const maxImages = 4;
export const imageTotal = 10 * 1024 * 1024;
export const imageBytes = (image: ChatImage) =>
    (image.data.length * 3) / 4 - (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0);
export const imageUrl = (image: ChatImage) => 'data:' + image.mime + ';base64,' + image.data;

// A cached positive response is not permission to transmit. ACP always checks the live handshake again.
export function imageSupport(source: Pick<Snapshot, 'acp' | 'models'>, island: Island, model: string) {
    const list = source.models[island.id] ?? [],
        id = model || effectiveModel(island, list);
    const row = id ? list.find(m => m.model === id) : list.find(m => m.default);
    if (row?.images === false) return false;
    if (island.provider !== 'acp') return row?.images;
    const info = source.acp?.[island.id];
    return info?.cached ? undefined : info?.images;
}

// Validate the container before decoding a clipboard file or an untrusted project image.
export function imageMime(buf: Uint8Array): ChatImage['mime'] | undefined {
    const u = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const fits = (w: number, h: number) => w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 25000000;
    if (buf.length < 24) return;
    if (u.getUint32(0) === 0x89504e47 && u.getUint32(4) === 0x0d0a1a0a && u.getUint32(12) === 0x49484452)
        return fits(u.getUint32(16), u.getUint32(20)) ? 'image/png' : undefined;
    if (u.getUint32(0) === 0x52494646 && u.getUint32(8) === 0x57454250 && buf.length >= 30) {
        const header = u.getUint32(12);
        if (
            header === 0x56503858 &&
            fits((u.getUint32(24, true) & 0xffffff) + 1, (u.getUint32(26, true) >>> 8) + 1)
        )
            return 'image/webp';
        if (
            header === 0x5650384c &&
            buf[20] === 47 &&
            fits((u.getUint16(21, true) & 16383) + 1, ((u.getUint32(21, true) >>> 14) & 16383) + 1)
        )
            return 'image/webp';
        if (header === 0x56503820 && fits(u.getUint16(26, true) & 16383, u.getUint16(28, true) & 16383))
            return 'image/webp';
    }
    if (u.getUint16(0) === 0xffd8) {
        let p = 2;
        while (p + 9 < buf.length && buf[p] === 255) {
            while (buf[p] === 255) p++;
            if (p + 8 >= buf.length) return;
            const marker = buf[p++],
                len = u.getUint16(p);
            if (len < 2 || p + len > buf.length || marker === 0xda) return;
            if ([0xc0, 0xc1, 0xc2].includes(marker))
                return fits(u.getUint16(p + 3), u.getUint16(p + 5)) ? 'image/jpeg' : undefined;
            p += len;
        }
    }
}

// Only explicit references include a local path. Never carry the source path of a text file or picture.
export type SharedFile = { name: string; text: string } | { name: string; path: string };
export type DiscussionFiles = { files: SharedFile[]; images: ChatImage[] };
export type ConfirmedFiles = DiscussionFiles & { confirm: string };
export interface Recipient {
    key: string;
    name: string;
    model: string;
    images?: boolean;
}
export function recipient(
    source: Pick<Snapshot, 'models' | 'acp'>,
    island: Island,
    model: string,
    key: string,
    name: string,
): Recipient {
    const actual = model || effectiveModel(island, source.models[island.id] ?? []);
    return { key, name, model: actual, images: imageSupport(source, island, actual) };
}
export const audience = (rows: Recipient[], pictures: boolean) =>
    JSON.stringify(rows.map(r => [r.key, r.name, r.model, pictures ? r.images : null]));
