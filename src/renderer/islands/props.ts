// 1.5.0 props drawn in code (no new art yet): a lantern lit at dusk and night, a snowman that grows over a
// snowy day, and a parasol planted beside the character on a rainy day. Decoration only, never a state:
// props have no symbols and stay off the float, which has no sky. Points are feet positions in island pixels.
import { phase, weather } from './ambience';
import type { Spot } from './layout';
import { manifest, type Atlas } from './assets';
import type { Habit } from './habits';

// 2026-12-11: once install.py adds the Codex chat props sheet (manifest.daily), its pieces replace the code drawings
// below; until then, or for a piece it lacks, the code drawing stands in.
type Piece = { image: string; size: [number, number] };
const daily = (manifest as unknown as { daily?: Record<string, Piece> }).daily;
function art(ctx: CanvasRenderingContext2D, img: Atlas, name: string, x: number, feet: number) {
    const d = daily?.[name],
        im = d && img[d.image];
    if (!im) return false;
    ctx.drawImage(im, Math.round(x - d.size[0] / 2), feet - d.size[1]);
    return true;
}
// Set down beside the character while a habit runs (sheet only): dx from the feet, + is to the right.
const kit: Partial<Record<Habit, { name: string; dx: number }>> = {
    fish: { name: 'bucket', dx: 18 },
    read: { name: 'books', dx: 16 },
    tea: { name: 'teatable', dx: 19 },
    water: { name: 'pot-bloom', dx: -20 },
};
const lampTop = () => daily?.['lantern-on']?.size[1] ?? lantern.length;
// F2 decor bought in the 生活 shop (snapshot.placements), sheet art only. dx,dy from the feet: the pot and the tea table
// stand where the water and tea habits set theirs down, so she tends her own pot; the rest keep to the island's corners.
// Overrides are island pixels for terrains whose ground runs out there. Pieces in front of the feet draw after the sprite.
const decorAt: Record<string, [number, number]> = {
    flowerPot: [-20, 0],
    teaTable: [19, 0],
    bench: [-38, -16],
    telescope: [38, -18],
    campfire: [-42, 8],
    books: [40, 8],
};
const decorFixed: Record<string, Record<string, [number, number]>> = {
    dock: { bench: [88, 64], campfire: [24, 64], books: [112, 44] },
};
export function decorSpot(
    terrain: string,
    [fx, fy]: readonly number[],
    item: string,
): [number, number] | undefined {
    const o = decorFixed[terrain]?.[item];
    if (o) return o;
    const d = decorAt[item];
    return d && [fx + d[0], fy + d[1]];
}
const decorArt = (item: string, lit: boolean, t: number, moving: boolean) =>
    item === 'campfire'
        ? lit
            ? moving && Math.floor(t / 260) % 2
                ? 'fire-2'
                : 'fire-1'
            : 'fire-off'
        : (
              {
                  books: 'books',
                  flowerPot: 'pot-bloom',
                  teaTable: 'teatable',
                  bench: 'bench',
                  telescope: 'telescope',
              } as Record<string, string>
          )[item];

const spots: Record<string, { lamp: [number, number]; snow: [number, number] }> = {
    canyon: { lamp: [38, 47], snow: [86, 48] },
    stonecircle: { lamp: [40, 55], snow: [88, 56] },
    skybridge: { lamp: [40, 60], snow: [88, 60] },
    dock: { lamp: [24, 46], snow: [70, 46] },
    meadow: { lamp: [38, 54], snow: [86, 54] },
    blossom: { lamp: [44, 58], snow: [92, 58] },
    glacier: { lamp: [40, 52], snow: [88, 52] },
    dunes: { lamp: [40, 52], snow: [88, 52] },
    oldtown: { lamp: [42, 52], snow: [90, 52] },
    forest: { lamp: [44, 58], snow: [92, 58] },
    reef: { lamp: [34, 72], snow: [78, 80] },
    techlab: { lamp: [40, 58], snow: [88, 58] },
};
export const propSpots = spots;
function pixels(
    ctx: CanvasRenderingContext2D,
    rows: string[],
    x: number,
    y: number,
    colors: Record<string, string>,
) {
    rows.forEach((row, dy) => {
        for (let dx = 0; dx < row.length; dx++) {
            const c = colors[row[dx]];
            if (c) {
                ctx.fillStyle = c;
                ctx.fillRect(x + dx, y + dy, 1, 1);
            }
        }
    });
}
// Feet at the bottom centre of each sprite.
const lantern = [
    '..666..',
    '.66666.',
    '6666666',
    '.54445.',
    '.54445.',
    '.54445.',
    '.55555.',
    '...2...',
    '...2...',
    '...2...',
    '...3...',
    '...2...',
    '...2...',
    '..323..',
    '.33333.',
];
const lanternColors = (lit: boolean) => ({
    '2': '#8a5a3a',
    '3': '#5e3b2a',
    '4': lit ? '#ffe9a0' : '#efe0bd',
    '5': '#b8463b',
    '6': '#4a3a36',
});
const snowHead = [
    '.....666.....',
    '....66666....',
    '....67776....',
    '...6666666...',
    '....11111....',
    '...1222221...',
    '...1242421...',
    '...1225531...',
    '...1322231...',
    '....11111....',
];
const snowBody = [
    '8...1111111...8',
    '.8.122222221.8.',
    '..12222422221..',
    '..12222222231..',
    '..12222222231..',
    '..13222422231..',
    '..13222222331..',
    '...133333331...',
    '....1111111....',
];
const snowColors = {
    '1': '#4e6178',
    '2': '#fbfdff',
    '3': '#cfdcea',
    '4': '#2b2f3a',
    '5': '#ef8a35',
    '6': '#343a4a',
    '7': '#c64551',
    '8': '#7b5532',
};
// Morning: one ball. Late morning: two. From noon: hat, face and arms.
export function snowStage(hour: number) {
    return hour < 9 ? 1 : hour < 12 ? 2 : 3;
}
function snowman(ctx: CanvasRenderingContext2D, x: number, y: number, stage: number) {
    const body = stage < 3 ? snowBody.map(r => r.replace(/8/g, '.').replace(/4/g, '2')) : snowBody;
    pixels(ctx, body, x - 7, y - body.length, snowColors);
    if (stage < 2) return;
    const head = stage < 3 ? snowHead.slice(4).map(r => r.replace(/[45]/g, '2')) : snowHead;
    pixels(ctx, head, x - 6, y - body.length - head.length + 1, snowColors);
}
function parasol(ctx: CanvasRenderingContext2D, x: number, feet: number, top: number) {
    // Canopy: a shallow dome 33 px wide with red and cream gores. The pole slants down to the ground clear of
    // the character's right side, so it reads as planted, not floating.
    const cx = x + 6,
        ground = x + 21,
        rows = 7;
    ctx.fillStyle = '#6b5444';
    for (let y = top + rows; y < feet; y++)
        ctx.fillRect(
            Math.round(cx + ((ground - cx) * (y - top - rows)) / Math.max(1, feet - top - rows)),
            y,
            1,
            1,
        );
    ctx.fillStyle = '#4c3a30';
    ctx.fillRect(ground - 1, feet - 1, 3, 1);
    for (let j = 0; j < rows; j++) {
        const half = Math.round(16 * Math.sqrt(1 - ((rows - 1 - j) / rows) ** 2));
        for (let i = -half; i <= half; i++) {
            const edge = i === -half || i === half || j === 0;
            ctx.fillStyle = edge ? '#7a2c33' : Math.floor((i + 16) / 5) % 2 ? '#fff1df' : '#d9534f';
            ctx.fillRect(cx + i, top + j, 1, 1);
        }
    }
    // Scalloped hem.
    ctx.fillStyle = '#7a2c33';
    for (let i = -15; i <= 15; i += 5) ctx.fillRect(cx + i, top + rows, 3, 1);
    ctx.fillStyle = '#6b5444';
    ctx.fillRect(cx, top - 2, 1, 2);
}
export function drawProps(
    ctx: CanvasRenderingContext2D,
    img: Atlas,
    s: Spot,
    at: Date,
    t: number,
    moving: boolean,
    layer: 'back' | 'front',
    decor: readonly string[] = [],
) {
    const p = spots[s.terrain.key];
    if (!p || !s.actor) return;
    const sky = weather(at),
        time = phase(at.getHours()),
        [fx, fy] = s.terrain.stand,
        lx = s.x + p.lamp[0],
        ly = s.y + p.lamp[1];
    const lit = time === 'dusk' || time === 'night',
        mine = decor.flatMap(item => {
            const at = decorSpot(s.terrain.key, s.terrain.stand, item),
                name = decorArt(item, lit, t, moving);
            return at && name ? [{ name, x: s.x + at[0], y: s.y + at[1] }] : [];
        });
    if (layer === 'front') {
        for (const d of mine) if (d.y > s.y + fy) art(ctx, img, d.name, d.x, d.y);
        return;
    }
    // Back layer, painted far to near so a bench behind the lantern stays behind it.
    const behind = mine.filter(d => d.y <= s.y + fy).sort((a, b) => a.y - b.y);
    for (const d of behind) if (d.y < ly) art(ctx, img, d.name, d.x, d.y);
    if ((time === 'dusk' || time === 'night') && !art(ctx, img, 'lantern-on', lx, ly))
        pixels(ctx, lantern, lx - 3, ly - lantern.length, lanternColors(true));
    const stage = snowStage(at.getHours());
    if (sky === 'snow' && !art(ctx, img, 'snow-' + stage, s.x + p.snow[0], s.y + p.snow[1]))
        snowman(ctx, s.x + p.snow[0], s.y + p.snow[1], stage);
    // Rain only shows while particles fall; a parasol under a dry sky would look odd with reduced motion.
    if (
        sky === 'rain' &&
        moving &&
        !s.actor.pose.sign &&
        !art(ctx, img, 'parasol', s.x + fx + 19, s.y + fy + 1)
    )
        parasol(ctx, s.x + fx, s.y + fy, s.y + fy - s.actor.character.figureHeight - 10);
    const f = s.actor.pose.flair,
        w = at.getTime(),
        k = f && kit[f.habit];
    for (const d of behind) if (d.y >= ly) art(ctx, img, d.name, d.x, d.y);
    // A habit's own piece, unless the same piece already stands on that spot as decor.
    if (
        moving &&
        k &&
        w >= f.start &&
        w < f.end &&
        !behind.some(d => d.name === k.name && d.x === s.x + fx + k.dx && d.y === s.y + fy)
    )
        art(ctx, img, k.name, s.x + fx + k.dx, s.y + fy);
}
// After the tint: a warm glow around each lit lantern, flickering only when motion is allowed.
export function lights(
    ctx: CanvasRenderingContext2D,
    live: Spot[],
    at: Date,
    t: number,
    moving: boolean,
    decor?: ReadonlyMap<string, readonly string[]>,
) {
    const time = phase(at.getHours());
    if (time !== 'dusk' && time !== 'night') return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    live.forEach((s, n) => {
        const p = spots[s.terrain.key];
        if (!p || !s.actor) return;
        const top = lampTop(),
            x = s.x + p.lamp[0] + 0.5,
            y = s.y + p.lamp[1] - top + (daily?.['lantern-on'] ? Math.round(top * 0.35) : 4.5),
            r = time === 'night' ? 16 : 11;
        const flicker = moving ? 0.06 * Math.sin(t * 0.011 + n * 2.3) + 0.04 * Math.sin(t * 0.027 + n) : 0;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(255,214,120,${(time === 'night' ? 0.55 : 0.32) + flicker})`);
        g.addColorStop(0.45, 'rgba(255,170,80,.16)');
        g.addColorStop(1, 'rgba(255,150,60,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        // A bought campfire glows lower and warmer than the lantern.
        const fire =
            decor?.get(s.id)?.includes('campfire') && daily?.['fire-1']
                ? decorSpot(s.terrain.key, s.terrain.stand, 'campfire')
                : undefined;
        if (fire) {
            const fx = s.x + fire[0] + 0.5,
                fy = s.y + fire[1] - 5,
                fr = time === 'night' ? 20 : 14,
                fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, fr);
            fg.addColorStop(0, `rgba(255,180,90,${(time === 'night' ? 0.5 : 0.3) + flicker * 1.5})`);
            fg.addColorStop(0.5, 'rgba(255,120,50,.14)');
            fg.addColorStop(1, 'rgba(255,100,40,0)');
            ctx.fillStyle = fg;
            ctx.fillRect(fx - fr, fy - fr, 2 * fr, 2 * fr);
        }
    });
    ctx.restore();
}
