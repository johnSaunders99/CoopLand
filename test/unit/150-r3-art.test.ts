import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import { core, oldArt, verifySheet } from '../fixtures/release-art';
import ledger from '../fixtures/cast-150.json';
import { manifest } from '../../src/renderer/islands/assets';

const load = createRequire(import.meta.url);
const { PNG } = load('playwright-core/lib/utilsBundle') as {
    PNG: { sync: { read: (bytes: Buffer) => { data: Buffer; width: number; height: number } } };
};
const root = path.resolve('src/renderer/assets/island');
const read = (file: string, dir = root) => fs.readFileSync(path.join(dir, file));
// Exercise physical PNGs, not a checkout-specific staging helper. No source files are rewritten.
test.each([
    'deepseek_s.png',
    'fable_life.png',
    'deepseek.json',
    'carbon_habit.json',
    'mimo.png',
    'deepseek_pro_life.png',
    'astra.json',
    'terra.png',
])('reject accidental sheet substitution: %s', file => {
    const source = read('characters/' + file);
    verifySheet(file, source);
    expect(() => verifySheet(file, read('characters/sol.png'))).toThrow('Unexpected content');
});
test('no unlisted costume or archive entry can qualify as an approved image', () => {
    for (const name of ['unused.png', 'rollback/private.zip', '../astra.png'])
        expect(() => verifySheet(name, read('characters/astra.png'))).toThrow('Unexpected file');
});
const cast = {
    residents: core
        .filter(row => !oldArt(row.key))
        .map(row => ({
            key: row.key,
            base: row.faceCenter[1] === 28 ? 'compact' : 'standard',
            sheets: row.images.map(({ name, stats }) => {
                const actions = Object.keys(
                    JSON.parse(read('characters/' + name + '.json').toString()).anims,
                );
                return {
                    name,
                    frames: Object.fromEntries(
                        stats.map((r, i) => [
                            actions[i >> 1] + (i % 2 ? 'B' : 'A'),
                            { bbox: r.slice(1, 5), soles: r[6] },
                        ]),
                    ),
                };
            }),
        })),
    pairs: ledger.pairs.map(([l, r, gap, a, b, y, n]) => ({
        l: String(l),
        r: String(r),
        gap,
        A: { gap: a, touch: [] },
        B: { gap: b, touch: Array.from({ length: Number(n) }, (_, i) => Number(y) + i) },
    })),
};
function decode(name: string, dir = root) {
    const { data } = PNG.sync.read(read('characters/' + name + '.png', dir));
    return Array.from({ length: 16 }, (_, n) => {
        const pixels = new Uint32Array(48 * 48);
        const lo = new Int16Array(48).fill(48),
            hi = new Int16Array(48).fill(-1);
        let top = 48,
            bottom = -1,
            area = 0;
        for (let y = 0; y < 48; y++)
            for (let x = 0; x < 48; x++) {
                const p = data.readUInt32BE(4 * ((Math.floor(n / 4) * 48 + y) * 192 + (n % 4) * 48 + x));
                if (!(p & 255)) continue;
                if (
                    (p & 255) !== 255 ||
                    (!oldArt(name.replace(/_(life|habit)$/, '')) && (!x || !y || x === 47 || y === 47))
                )
                    throw Error(name + ' edge/alpha #' + n);
                pixels[y * 48 + x] = p;
                lo[y] = Math.min(x, lo[y]);
                hi[y] = x;
                top = Math.min(y, top);
                bottom = y;
                area++;
            }
        const bbox = [Math.min(...lo), top, Math.max(...hi), bottom];
        return { pixels, bbox, area, lo, hi };
    });
}
type Frame = ReturnType<typeof decode>[number];
const actors = Object.fromEntries(
    cast.residents.map(({ key, sheets }) => [
        key,
        Object.fromEntries(
            sheets.flatMap(sheet => {
                const cells = decode(sheet.name);
                return Object.keys(sheet.frames).map((id, i) => [id, cells[i]]);
            }),
        ) as Record<string, Frame>,
    ]),
);

const inks: Record<string, number> = {
    astra: 0x212039,
    sol: 0x212039,
    terra: 0x212039,
    luna: 0x212039,
    fable: 0x311e32,
    opus: 0x311e32,
    sonnet: 0x311e32,
    haiku: 0x311e32,
    neon: 0x150b30,
    carbon: 0x130e24,
    gemini: 0x29204f,
    gemini_s: 0x112c59,
    deepseek_pro: 0x131530,
    deepseek: 0x101735,
    deepseek_s: 0x101735,
    grok: 0x190f27,
    glm: 0x170f26,
    kimi: 0x1c143c,
    qwen: 0x291342,
    mimo: 0x211626,
};
const typeArea: Record<string, number[]> = {
    deepseek_pro: [941, 926],
    terra: [849, 840],
    luna: [944, 933],
    sonnet: [885, 876],
    haiku: [883, 873],
};

test.each(cast.residents)(
    '$key: R4 bounds, solid ink, sole runs, work poses and visible eyes',
    ({ key, base, sheets }) => {
        const frames = actors[key];
        expect(Object.keys(frames)).toHaveLength(48);
        for (const sheet of Object.values(sheets))
            for (const [id, ref] of Object.entries(sheet.frames)) {
                const { pixels, bbox } = frames[id];
                expect(bbox, id).toEqual(ref.bbox);
                const bottom = id === 'cheerB' || id === 'pokeA' ? 45 : 46;
                expect(bbox[3], id).toBe(bottom);
                let soles = 0;
                for (let i = 0; i < pixels.length; i++) {
                    const p = pixels[i];
                    if (!p) continue;
                    if (Math.floor(i / 48) === bottom && !pixels[i - 1]) soles++;
                    if (
                        (!pixels[i - 1] || !pixels[i + 1] || !pixels[i - 48] || !pixels[i + 48]) &&
                        p >>> 8 !== inks[key]
                    )
                        throw Error(key + '/' + id + ' broken rim at ' + i);
                }
                expect(soles, id).toBe(ref.soles);
                expect(soles).toBeGreaterThan(0);
            }
        const ref = ledger.residents.find(r => r.key === key)!;
        expect(ref.center).toEqual([21, base === 'compact' ? 28 : 23]);
        expect(manifest.characters.find(c => c.key === key)?.figureHeight).toBe(47 - frames.idleA.bbox[1]);
        for (const [id, win] of Object.entries(ref.windows)) {
            for (const [l, t, r, b] of win.eyes) {
                const colors = new Set<number>();
                for (let y = t; y <= b; y++)
                    for (let x = l; x <= r; x++) colors.add(frames[id].pixels[y * 48 + x]);
                expect(colors.has(0)).toBe(false);
                expect(colors.size).toBeGreaterThanOrEqual(2);
            }
        }
        if (typeArea[key]) {
            expect(frames.waveA.bbox[0]).toBeLessThanOrEqual(frames.idleA.bbox[0] - 3);
            expect([frames.typeA.area, frames.typeB.area]).toEqual(typeArea[key]);
            for (const f of [frames.typeA, frames.typeB])
                expect(f.bbox[1]).toBeLessThanOrEqual(frames.idleA.bbox[1] + 2);
        }
    },
);

test('18 modern core rigs: 864 distinct occupied cells; at pitch 42 only mirrored high-five B touches', () => {
    const cells = Object.values(actors).flatMap(a => Object.values(a));
    expect(new Set(cells.map(c => Buffer.from(c.pixels.buffer).toString('latin1'))).size).toBe(864);
    const { pairs } = cast;
    expect(new Set(pairs.map(p => p.l + '/' + p.r)).size).toBe(324);
    let minimum = Infinity,
        count = 0;
    for (const pair of pairs) {
        const left = actors[pair.l],
            right = actors[pair.r];
        let gap = Infinity;
        for (const a of Object.values(left))
            for (const b of Object.values(right)) {
                for (let y = 0; y < 48; y++)
                    if (a.hi[y] >= 0 && b.lo[y] < 48) gap = Math.min(gap, 42 + b.lo[y] - a.hi[y] - 1);
                count++;
            }
        expect(gap).toBe(pair.gap);
        minimum = Math.min(minimum, gap);
        for (const step of ['A', 'B'] as const) {
            const a = left['highfive' + step],
                b = right['highfive' + step],
                touch = [];
            let nearest = Infinity;
            for (let y = 0; y < 48; y++) {
                if (a.lo[y] === 48 || b.lo[y] === 48) continue;
                const space = 42 + b.lo[y] - (47 - a.lo[y]) - 1;
                nearest = Math.min(nearest, space);
                if (space === 0) touch.push(y);
            }
            expect(nearest).toBe(pair[step].gap);
            expect(nearest).toBeGreaterThanOrEqual(step === 'A' ? 1 : 0);
            expect(touch).toEqual(pair[step].touch);
            if (step === 'B') expect(touch.length).toBeGreaterThan(0);
        }
    }
    expect([count, minimum]).toEqual([746496, 1]);
});

function difference(a: Frame, b: Frame) {
    return a.pixels.reduce((n, p, i) => n + Number(p !== b.pixels[i]), 0);
}
test('active Flash vs small DeepSeek: all 48 poses including the six occlusion cases', () => {
    const expected = [
        1290, 1270, 1274, 1279, 1394, 1389, 1353, 1356, 1340, 1342, 1304, 1276, 1266, 1177, 1307, 1309, 1197,
        1236, 1275, 1253, 1233, 1248, 1286, 1297, 1263, 1269, 1255, 1272, 1152, 1124, 1228, 1274, 1232, 1229,
        1197, 1221, 1168, 1162, 1249, 1233, 1148, 1125, 1236, 1205, 1189, 1190, 1188, 1215,
    ];
    const differences = ['', '_life', '_habit'].flatMap(suffix => {
        const flash = decode('deepseek' + suffix);
        return decode('deepseek_s' + suffix).map((f, n) => difference(f, flash[n]));
    });
    expect(differences).toEqual(expected);
    expect(Math.min(...differences)).toBeGreaterThan(1100);
});

test('active Fable life 13/14: six lip pixels, uninterrupted skin and no diagonal rim contact', () => {
    const mouth = 0xae435cff,
        bronze = 0xb67235ff,
        skin = 0xffe0c5ff;

    let visible = 0;
    for (const [id, { pixels }] of Object.entries(actors.fable)) {
        const lips: number[] = [];
        pixels.forEach((p, i) => {
            if (p !== mouth) return;
            lips.push(i);
            for (const d of [-49, -48, -47, -1, 1, 47, 48, 49]) expect(pixels[i + d], id).not.toBe(bronze);
        });
        if (lips.length) visible++;
        if (id === 'sadA' || id === 'sadB') {
            const n = id === 'sadA' ? 12 : 13,
                top = 27 + n - 12;
            const row = (p: Uint32Array, y: number) => Array.from(p.slice(48 * y + 19, 48 * y + 23));

            expect(lips).toEqual([19, 20, 21, 22, 67, 70].map(x => 48 * top + x));
            expect(row(pixels, top - 1)).toEqual(Array(4).fill(skin));
            expect(pixels.slice(48 * (top - 2) + 14, 48 * (top - 2) + 27)).toContain(bronze);
        }
    }
    expect(visible).toBe(44);
});
