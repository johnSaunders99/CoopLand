import type { Band } from '../shared/island-art';
import { deflateSync } from 'node:zlib';
function chunk(name: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(name), bytes]),
        out = Buffer.alloc(12 + bytes.length);
    out.writeUInt32BE(bytes.length);
    data.copy(out, 4);
    let crc = 0xffffffff;
    for (const b of data) {
        crc ^= b;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    out.writeUInt32BE(~crc >>> 0, out.length - 4);
    return out;
}
export function islandPng(size: 16 | 32, badge = false, dotOnly = false, band: Band = 'normal') {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size);
    header.writeUInt32BE(size, 4);
    header[8] = 8;
    header[9] = 6;
    const stride = 1 + size * 4,
        pixels = Buffer.alloc(size * stride);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const u = Math.floor((x * 16) / size),
                v = Math.floor((y * 16) / size);
            let c = 0;
            if (!dotOnly && v >= 4 && v <= 13 && Math.abs(u - 7) <= Math.min(7, v - 3, 15 - v + 2))
                c = v >= 11 ? 0x8cbaacff : u + v < 16 ? 0xa1c897ff : 0x36755bff;
            if (!dotOnly && y >= size - (2 * size) / 16 && band !== 'normal')
                c = band === 'red' ? 0xef654aff : 0xe9bd45ff;
            if (badge && (u - (dotOnly ? 8 : 12)) ** 2 + (v - (dotOnly ? 8 : 3)) ** 2 <= (dotOnly ? 25 : 9))
                c = 0xd53c3cff;
            pixels.writeUInt32BE(c, y * stride + 1 + x * 4);
        }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
