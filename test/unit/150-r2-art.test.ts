import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { characters, subCharacter } from '../../src/shared/island-art';
import type { Anim } from '../../src/shared/pose';
import type { Snapshot } from '../../src/shared/types';
import { residents } from '../fixtures/cast-150.json';
import { core as expected, verifySheet, oldArt } from '../fixtures/release-art';
import { Avatar } from '../../src/renderer/chat-chrome';
import { ArtCredits } from '../../src/renderer/islands/Appearance';
import { frames, manifest, url, type Atlas } from '../../src/renderer/islands/assets';
import { draw } from '../../src/renderer/islands/draw';
import { floatLayout } from '../../src/renderer/islands/layout';
import { projectScene } from '../../src/renderer/islands/model';
import { drawRoom } from '../../src/renderer/islands/room-draw';
import { roomScene, newRoom } from '../../src/renderer/islands/room-scene';

const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle') as {
    PNG: { sync: { read(file: Buffer): { width: number; height: number; data: Buffer } } };
};
const core = characters.filter(c => c.group === 'core');
const root = 'src/renderer/assets/island/';
const read = (file: string) => readFileSync(root + file);
const work: Anim[] = ['idle', 'think', 'type', 'test', 'wave', 'confused', 'sleep', 'cheer'];
const tables = (key: keyof typeof manifest.life.sheets) =>
    [characters.find(c => c.key === key)!, manifest.life.sheets[key], manifest.habits.sheets[key]] as const;

test('20 permanent seats, 60 sheets and the exact release filenames', () => {
    const keys = expected.map(c => c.key);
    expect(keys).toHaveLength(20);
    expect(core.map(c => c.key)).toEqual(keys);
    for (const table of [manifest.life.sheets, manifest.habits.sheets, manifest.faceCenters])
        expect(Object.keys(table).sort()).toEqual(characters.map(c => c.key).sort());
    const files = readdirSync(root + 'characters');
    expect(files).toHaveLength(348);
    const images = new Set<string>();
    for (const actor of expected) {
        for (const { name } of actor.images) {
            for (const ext of ['.png', '.json']) verifySheet(name + ext, read('characters/' + name + ext));
            const file = 'characters/' + name + '.png';
            expect(url(file)).toBeTruthy();
            images.add(url(file));
        }
    }
    expect(images.size).toBe(60);
    expect(subCharacter(tables('deepseek')[0]).key).toBe('deepseek_s');
    expect(subCharacter(tables('deepseek_pro')[0]).key).toBe('deepseek_s');
});

test('both MIT notices and repository addresses reach the rendered credits', () => {
    const html = renderToStaticMarkup(React.createElement(ArtCredits, { lang: 'en' }));
    for (const text of [
        'https://github.com/FYJAVA-ai/3D-AIChanModel',
        'https://github.com/chen-006/meow-ai-arena',
        'Copyright (c) 2026 Build &amp; Guess Arena contributors',
        'Copyright (c) 2026 meow-ai-arena contributors',
        'Permission is hereby granted',
        'THE SOFTWARE IS PROVIDED',
    ])
        expect(html).toContain(text);
});

// Inspect each occupied frame, not just the file header. Cells are not necessarily unique across seats.
function cell(data: Buffer, n: number) {
    const x0 = (n % 4) * 48,
        y0 = Math.floor(n / 4) * 48;
    const pixels = new Uint32Array(48 * 48);
    for (let y = 0; y < 48; y++)
        for (let x = 0; x < 48; x++) pixels[y * 48 + x] = data.readUInt32BE(4 * ((y0 + y) * 192 + x0 + x));
    return pixels;
}

test.each(expected)('$key: three tables, occupied A/B pairs, idle height and jump baselines', ref => {
    const key = ref.key as keyof typeof manifest.life.sheets;
    const actor = characters.find(c => c.key === key)!;
    expect(actor.figureHeight).toBe(ref.figureHeight);
    for (const [index, t] of tables(key).entries()) {
        const name = key + ['', '_life', '_habit'][index];
        expect([t.sheet, t.meta]).toEqual(['characters/' + name + '.png', 'characters/' + name + '.json']);
        const meta = JSON.parse(read(t.meta).toString());
        expect(t.anchor).toEqual(ref.images[index].anchor);
        expect(t.cell).toEqual([48, 48]);
        expect(meta).toMatchObject({
            name,
            anchor: t.anchor,
            cell: t.cell,
            grid: [4, 4],
            figureHeight: ref.images[index].height,
        });
        const anims =
            index === 0
                ? Object.fromEntries(work.map(a => [a, frames(actor.meta, a)]))
                : index === 1
                  ? manifest.life.anims
                  : manifest.habits.anims;
        expect(meta.anims).toEqual(anims);
        expect(Object.values(anims).flat()).toEqual([...Array(16).keys()]);
        const { data, width, height } = PNG.sync.read(read(t.sheet));
        expect([width, height]).toEqual([192, 192]);
        const colors = new Set<number>();
        for (const [anim, [a, b]] of Object.entries(anims)) {
            const pair = [cell(data, a), cell(data, b)];
            expect(
                pair[0].some((p, i) => p !== pair[1][i]),
                anim,
            ).toBe(true);
            for (const [i, pixels] of pair.entries()) {
                let edge = 0,
                    top = 48,
                    bottom = -1;
                pixels.forEach((p, j) => {
                    if (!(p & 255)) return;
                    const x = j % 48,
                        y = Math.floor(j / 48);
                    if (!x || !y || x === 47 || y === 47) edge++;
                    if ((p & 255) !== 255)
                        throw Error([name, anim, i, x, y].join('/') + ': clipped or translucent');
                    colors.add(p);
                    top = Math.min(top, y);
                    bottom = y;
                });
                expect(edge).toBe(ref.images[index].stats[i === 0 ? a : b][5]);
                const jump = !oldArt(key) && ((anim === 'cheer' && i === 1) || (anim === 'poke' && i === 0));
                expect(bottom, anim).toBe(jump ? 45 : 46);
                if (anim === 'idle' && i === 0) expect(bottom - top + 1).toBe(actor.figureHeight);
            }
        }
        expect(colors.size).toBe(ref.images[index].colors);
        expect(colors.size).toBeLessThanOrEqual(meta.colors);
        expect(colors.size).toBeLessThanOrEqual(24);
    }
});

test.each(residents)(
    '$key: real 32/48 px Avatar offsets stay in-cell and match the measured eye windows',
    ref => {
        const key = ref.key as keyof typeof manifest.faceCenters;
        const character = characters.find(c => c.key === key)!;
        expect(manifest.faceCenters[key]).toEqual(ref.center);
        for (const size of ['sm', 'md'] as const) {
            const scale = size === 'sm' ? 1 : 2,
                side = size === 'sm' ? 32 : 24;
            for (const anim of work) {
                const html = renderToStaticMarkup(React.createElement(Avatar, { character, anim, size }));
                expect(html).toContain(url(character.sheet));
                expect(html).toContain('background-size:' + 192 * scale + 'px');
                const offsets = [...html.matchAll(/--f[01]:(-?\d+)px (-?\d+)px/g)];
                expect(offsets).toHaveLength(2);
                for (const [i, n] of frames(character.meta, anim).entries()) {
                    const x = -Number(offsets[i][1]) / scale - (n % 4) * 48;
                    const y = -Number(offsets[i][2]) / scale - Math.floor(n / 4) * 48;
                    for (const v of [x, y])
                        expect(Number.isInteger(v) && v >= 0 && v + side <= 48).toBe(true);
                    // Both halves of each pair share the reviewed idle window plus the pose dip.
                    const [idleX, idleY] = ref.windows.idleA[size];
                    const dip = anim === 'sleep' ? 5 : anim === 'type' ? 2 : 0;
                    expect([x, y], anim).toEqual([idleX, idleY + dip]);
                    const win =
                        anim === 'idle' && !i
                            ? ref.windows.idleA
                            : anim === 'type'
                              ? i
                                  ? ref.windows.typeB
                                  : ref.windows.typeA
                              : undefined;
                    if (!win) continue;
                    expect([x, y, side, side]).toEqual(win[size]);
                    expect(win.eyes).toHaveLength(2);
                    for (const [left, top, right, bottom] of win.eyes)
                        expect(left >= x && top >= y && right < x + side && bottom < y + side).toBe(true);
                }
            }
        }
    },
);

test('room and floating painters use all 960 core rectangles with the original foot anchor', () => {
    const settings = defaults('en');
    const s: Snapshot = {
        settings,
        models: {},
        logs: {},
        waits: {},
        inbox: [],
        minuteMs: 60000,
        state: { threads: [], projects: [], tasks: [] },
    };
    const actor = projectScene(s, 0, 0).actors[0];
    const id = actor.island.id;
    const room = roomScene(s, id, 0, newRoom(id, 0, true));
    const main = room.figures.find(f => f.kind === 'main')!;
    const blits: unknown[][] = [];
    const ctx = new Proxy(
        {
            drawImage(sheet: string, ...args: number[]) {
                if (sheet.startsWith('characters/')) blits.push([sheet, ...args]);
            },
        },
        { get: (o, k) => Reflect.get(o, k) ?? (() => {}) },
    ) as unknown as CanvasRenderingContext2D;
    const images = new Proxy({}, { get: (_, key) => key }) as Atlas;
    let count = 0;
    for (const character of core) {
        const key = character.key as keyof typeof manifest.life.sheets;
        for (const [kind, table] of tables(key).entries()) {
            const anims: Record<string, number[]> = JSON.parse(read(table.meta).toString()).anims;
            for (const [anim, pair] of Object.entries(anims))
                for (const [i, n] of pair.entries()) {
                    blits.length = 0;
                    if (kind < 2) {
                        const f = { ...main, skin: key, anim, since: 0, period: 450, flip: !!i };
                        drawRoom(ctx, images, { ...room, figures: [f] }, 1, 1, i * 450);
                    } else {
                        const habit = anim as keyof typeof manifest.habits.anims;
                        const pose = { ...actor.pose, flair: { habit, start: 0, end: 4000 } };
                        const strip = floatLayout([{ ...actor, character, pose }]);
                        const at = i * (habit === 'fish' ? 1100 : 600);
                        draw(
                            ctx,
                            images,
                            strip,
                            { width: 320, height: 240 },
                            1,
                            1,
                            { x: 0, y: 0 },
                            at,
                            true,
                            new Map(),
                            [],
                            at,
                            { sky: false },
                        );
                    }
                    expect(blits, [key, anim, i].join('/')).toEqual([
                        [
                            table.sheet,
                            (n % 4) * 48,
                            Math.floor(n / 4) * 48,
                            48,
                            48,
                            -character.anchor[0],
                            -character.anchor[1],
                            48,
                            48,
                        ],
                    ]);
                    count++;
                }
        }
    }
    expect(count).toBe(960);
});
