import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { test, expect } from 'vitest';
import m from '../../src/renderer/assets/island/island-manifest.json';
import { islandPng } from '../../src/main/island-png';
const root = 'src/renderer/assets/island';
// The frozen PNGs are non-interlaced 8-bit RGBA. Unfilter rows before inspecting pixels.
function rgba(buf: Buffer) {
    const w = buf.readUInt32BE(16),
        h = buf.readUInt32BE(20);
    expect([...buf.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);
    const chunks: Buffer[] = [];
    for (let i = 8; i < buf.length;) {
        const n = buf.readUInt32BE(i);
        if (buf.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(buf.subarray(i + 8, i + 8 + n));
        i += 12 + n;
    }
    const raw = inflateSync(Buffer.concat(chunks)),
        stride = w * 4,
        bytes = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const i = y * stride + x,
                a = x >= 4 ? bytes[i - 4] : 0,
                b = y ? bytes[i - stride] : 0,
                c = y && x >= 4 ? bytes[i - stride - 4] : 0,
                p = a + b - c;
            const da = Math.abs(p - a),
                db = Math.abs(p - b),
                dc = Math.abs(p - c);
            const base = [0, a, b, Math.floor((a + b) / 2), da <= db && da <= dc ? a : db <= dc ? b : c][
                filter
            ];
            bytes[i] = raw[y * (stride + 1) + 1 + x] + base;
        }
    }
    return { size: [w, h], pixel: (x: number, y: number) => bytes.readUInt32BE(4 * (y * w + x)), bytes };
}
const png = (file: string) => rgba(fs.readFileSync(path.join(root, file)));
test.each(m.characters)('character $key: all frames, anchor, colors and size', c => {
    const meta = JSON.parse(fs.readFileSync(path.join(root, c.meta), 'utf8')),
        image = png(c.sheet);
    expect(image.size).toEqual([192, 192]);
    expect(c.cell).toEqual([48, 48]);
    expect(meta.grid).toEqual([4, 4]);
    expect(meta.anchor).toEqual(c.anchor);
    expect(c.anchor.every(x => Number.isInteger(x) && x >= 0 && x < 48)).toBe(true);
    expect(
        Object.values(meta.anims)
            .flat()
            .sort((a, b) => Number(a) - Number(b)),
    ).toEqual([...Array(16).keys()]);
    const colors = new Set<number>();
    for (let n = 0; n < image.bytes.length; n += 4)
        if (image.bytes[n + 3]) colors.add(image.bytes.readUInt32BE(n));
    expect(colors.size).toBeLessThanOrEqual(24);
});
test.each(m.islands)('terrain $key: dimensions and opaque footing', i => {
    const img = png(i.image);
    expect(img.size).toEqual(i.size);
    expect(img.pixel(i.stand[0], i.stand[1]) & 255).toBe(255);
});
test('all props including uncut bridge section exist', () => {
    for (const c of m.props.clouds) expect(png(c.image).size).toEqual(c.size);
    m.props.airship.frames.forEach((f, i) => expect(png(f).size).toEqual(m.props.airship.sizes[i]));
    const b = m.props.bridge;
    expect(png(b.tile).size).toEqual(b.tileSize);
    expect(png(b.section).size).toEqual([64, 21]);
    for (const f of [b.headLeft, b.headRight]) expect(png(f).size).toEqual([35, 30]);
});
test('tray warning stripe and pending dot coexist at both resolutions', () => {
    for (const n of [16, 32] as const)
        for (const [band, color] of [
            ['yellow', 0xe9bd45ff],
            ['red', 0xef654aff],
        ] as const) {
            const img = rgba(islandPng(n, true, false, band));
            expect(img.pixel(0, n - 1)).toBe(color);
            expect(img.pixel((12 * n) / 16, (3 * n) / 16)).toBe(0xd53c3cff);
        }
});
