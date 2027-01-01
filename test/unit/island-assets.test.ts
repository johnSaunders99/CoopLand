import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { oldArt } from '../fixtures/release-art';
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
    return { size: [w, h], pixel: (x: number, y: number) => bytes.readUInt32BE(4 * (y * w + x)) };
}
const png = (file: string) => rgba(fs.readFileSync(path.join(root, file)));
function silhouettes(file: string) {
    const image = png(file);
    expect(image.size).toEqual([192, 192]);
    const colors = new Set<number>();
    const frames = Array.from({ length: 16 }, (_, frame) => {
        let top = 48,
            bottom = -1;
        for (let y = 0; y < 48; y++)
            for (let x = 0; x < 48; x++) {
                const color = image.pixel((frame % 4) * 48 + x, Math.floor(frame / 4) * 48 + y);
                if (!(color & 255)) continue;
                if ((color & 255) !== 255) throw Error(file + ' translucent pixel in frame ' + frame);
                colors.add(color);
                top = Math.min(top, y);
                bottom = y;
            }
        return { bottom, height: bottom - top + 1 };
    });
    expect(colors.size).toBeLessThanOrEqual(24);
    return frames;
}
test('DeepSeek Pro has 48 occupied frames on the same grid as Flash and a matching standing height', () => {
    const pro = m.characters.find(c => c.key === 'deepseek_pro')!;
    const bounds = (file: string) => {
        const frames = silhouettes(file);
        for (const frame of frames) expect(frame.height).toBeGreaterThan(30);
        return frames[0].height;
    };
    const standing = bounds(pro.sheet);
    expect(standing).toBe(pro.figureHeight);
    expect(standing).toBe(bounds(m.characters.find(c => c.key === 'deepseek')!.sheet));
    for (const x of [m.life.sheets.deepseek_pro, m.habits.sheets.deepseek_pro]) {
        expect(x.cell).toEqual(pro.cell);
        bounds(x.sheet);
    }
});
test.each(['deepseek_pro', 'terra', 'luna', 'sonnet', 'haiku'] as const)(
    '%s: work, life and habit sheets keep animated pairs and the correct pose baseline',
    key => {
        const actor = m.characters.find(c => c.key === key)!;
        for (const sheet of [actor, m.life.sheets[key], m.habits.sheets[key]]) {
            const { size, pixel } = png(sheet.sheet);
            const meta = JSON.parse(fs.readFileSync(path.join(root, sheet.meta), 'utf8'));
            const anims: Record<string, number[]> = meta.anims;
            expect(size).toEqual([192, 192]);
            expect(sheet.cell).toEqual([48, 48]);
            expect(meta.cell).toEqual(sheet.cell);
            expect(meta.grid).toEqual([4, 4]);
            expect(sheet.anchor).toEqual([24, 47]);
            expect(meta.anchor).toEqual(sheet.anchor);
            if (sheet === m.life.sheets[key]) expect(anims).toEqual(m.life.anims);
            if (sheet === m.habits.sheets[key]) expect(anims).toEqual(m.habits.anims);
            const colors = new Set<number>();
            const frames = Array.from({ length: 16 }, (_, frame) => {
                const visible = new Uint32Array(48 * 48);
                const id = sheet.sheet + ' frame ' + frame;
                for (let y = 0; y < 48; y++)
                    for (let x = 0; x < 48; x++) {
                        const color = pixel((frame % 4) * 48 + x, Math.floor(frame / 4) * 48 + y);
                        if (color & 255) {
                            if ((color & 255) !== 255 || !x || !y || x === 47 || y === 47)
                                throw new Error(id + ' soft alpha or clipped edge at ' + x + ',' + y);
                            visible[y * 48 + x] = color;
                            colors.add(color);
                        }
                    }
                // The anchor is a boundary, not the last opaque pixel.
                const sole =
                    (sheet === actor && frame === 15) || (sheet === m.life.sheets[key] && frame === 0)
                        ? 45
                        : 46;
                expect(visible.subarray(sole * 48, (sole + 1) * 48).some(Boolean), id).toBe(true);
                const rim = new Set<number>();
                visible.forEach((color, i) => {
                    if (color && (!visible[i - 1] || !visible[i + 1] || !visible[i - 48] || !visible[i + 48]))
                        rim.add(color);
                });
                expect(rim.size, id).toBe(1);
                return visible;
            });
            expect(colors.size, sheet.sheet).toBeLessThanOrEqual(24);
            expect(
                Object.values(anims)
                    .flat()
                    .sort((a, b) => a - b),
            ).toEqual([...frames.keys()]);
            for (const [action, pair] of Object.entries(anims)) {
                expect(pair).toHaveLength(2);
                const [a, b] = pair.map(n => frames[n]);
                expect(
                    a.some((p, i) => p !== b[i]),
                    sheet.sheet + ' ' + action,
                ).toBe(true);
            }
            if (sheet === actor) {
                expect(anims.idle[0]).toBe(0);
                expect(47 - Math.floor(frames[0].findIndex(Boolean) / 48)).toBe(actor.figureHeight);
                const left = (frame: Uint32Array) =>
                    frame.reduce((min, color, i) => (color ? Math.min(min, i % 48) : min), 48);
                expect(left(frames[anims.wave[0]])).toBeLessThanOrEqual(left(frames[0]) - 3);
                for (const index of anims.type) {
                    const top = Math.floor(frames[index].findIndex(Boolean) / 48);
                    expect(top).toBeLessThanOrEqual(47 - actor.figureHeight + 2);
                    expect(frames[index].filter(Boolean).length).toBeGreaterThanOrEqual(
                        { deepseek_pro: 926, terra: 840, luna: 933, sonnet: 876, haiku: 873 }[key],
                    );
                }
            }
        }
    },
);
const core = m.characters.filter(c => c.group === 'core');
test.each(core)('character $key: all frames, anchor, colors and size', ({ key }) => {
    const c = m.characters.find(c => c.key === key)!;
    const meta = JSON.parse(fs.readFileSync(path.join(root, c.meta), 'utf8'));
    expect(c.cell).toEqual([48, 48]);
    expect(meta.grid).toEqual([4, 4]);
    expect(meta.anchor).toEqual(c.anchor);
    expect(c.anchor).toEqual(c.key === 'deepseek' ? [20, 47] : [24, 47]);
    expect(c.anchor.every(x => Number.isInteger(x) && x >= 0 && x < 48)).toBe(true);
    expect(
        Object.values(meta.anims)
            .flat()
            .sort((a, b) => Number(a) - Number(b)),
    ).toEqual([...Array(16).keys()]);
    const frames = silhouettes(c.sheet);
    // The manifest positions signs above the actual idle silhouette, not a legacy nominal height.
    expect(frames[0].height).toBe(c.figureHeight);
    for (const [n, frame] of frames.entries())
        expect(frame.bottom, c.key + ' #' + n).toBe(!oldArt(c.key) && n === 15 ? 45 : 46);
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
