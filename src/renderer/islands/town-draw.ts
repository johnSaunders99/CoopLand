import type { FestivalChapter } from '../../shared/festivals';
import { decorPiece } from '../../shared/life';
import { ambience, phase, weather } from './ambience';
import type { TownItem, TownSlot } from '../../shared/town';
import type { Anim } from './model';
import { frames, loadAtlas, manifest, skinImage, type Atlas } from './assets';
import { sign } from './draw';
import { mailBadge, townBuildings, townHeight, townSlotsAt, townWidth, type TownResident } from './town-map';
import island from '../assets/island/town/island-base.png?url';
import shop from '../assets/island/town/bldg-shop.png?url';
import post from '../assets/island/town/bldg-post.png?url';
import cafe from '../assets/island/town/bldg-cafe.png?url';

async function decode(src: string) {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
}
async function load() {
    const [atlas, base, storefront, counter, tea] = await Promise.all([
        loadAtlas(),
        decode(island),
        decode(shop),
        decode(post),
        decode(cafe),
    ]);
    return { atlas, base, shop: storefront, post: counter, cafe: tea };
}
export type TownArt = Awaited<ReturnType<typeof load>>;
let pending: Promise<TownArt> | undefined;
export function loadTownArt() {
    return (pending ??= load().catch(error => {
        pending = undefined;
        throw error;
    }));
}

export type TownFigure = TownResident & {
    skin: string;
    anim?: Anim | keyof typeof manifest.life.anims | keyof typeof manifest.habits.anims;
    flip?: boolean;
};
type Frame = {
    residents: readonly TownFigure[];
    placements: readonly TownItem[];
    mailCount: number;
    now?: number;
    reduce?: boolean;
    selected?: TownSlot;
    festival?: FestivalStage;
    paintResident?: (ctx: CanvasRenderingContext2D, figure: TownFigure) => void;
};

const characters = new Map(manifest.characters.map(c => [c.key, c]));
const skinOf = (f: TownFigure) => characters.get(f.skin) ?? manifest.characters[0];
function drawResident(ctx: CanvasRenderingContext2D, atlas: Atlas, f: TownFigure, now: number) {
    const c = skinOf(f),
        anim = f.anim ?? 'idle';
    let sheet = c.sheet,
        cells: number[];
    if (Object.hasOwn(manifest.life.anims, anim)) {
        const life = manifest.life;
        sheet = life.sheets[c.key as keyof typeof life.sheets].sheet;
        cells = life.anims[anim as keyof typeof life.anims];
    } else if (Object.hasOwn(manifest.habits.anims, anim)) {
        const habits = manifest.habits;
        sheet = habits.sheets[c.key as keyof typeof habits.sheets].sheet;
        cells = habits.anims[anim as keyof typeof habits.anims];
    } else cells = frames(c.meta, anim as Anim);
    const image = skinImage(atlas, c.key, sheet);
    if (!image) return;
    const frame =
        anim === 'idle'
            ? Number(now > 0 && (now + f.x * 83 + f.y * 53) % 4200 > 4000)
            : Math.floor(now / (anim === 'walk' ? 190 : anim === 'tea' ? 820 : 450)) % cells.length;
    const i = cells[frame],
        [w, h] = c.cell;
    ctx.save();
    ctx.translate(Math.round(f.x), Math.round(f.y));
    if (f.flip) ctx.scale(-1, 1);
    ctx.drawImage(image, (i % 4) * w, Math.floor(i / 4) * h, w, h, -c.anchor[0], -c.anchor[1], w, h);
    ctx.restore();
}
function drawMail(ctx: CanvasRenderingContext2D, count: number) {
    const { x, y, w, h } = mailBadge;
    ctx.fillStyle = '#293b52';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#fff6dd';
    ctx.fillRect(x + 1, y + 2, 12, 9);
    ctx.fillStyle = '#814730';
    for (let i = 0; i < 6; i++) {
        ctx.fillRect(x + 1 + i, y + 2 + i, 1, 1);
        ctx.fillRect(x + 12 - i, y + 2 + i, 1, 1);
    }
    ctx.fillStyle = '#fff6dd';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(count > 99 ? '99+' : String(count), x + 21, y + 7, 15);
}

export type FestivalStage = { chapter: FestivalChapter; slot: TownSlot; showProp: boolean };
function glow(ctx: CanvasRenderingContext2D, x: number, y: number, now: number) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#ffc25a';
    for (const r of [16, 12, 8, 5]) {
        ctx.globalAlpha = 0.065 + Math.sin(now / 680) * 0.012;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
}
function drawFestival(
    ctx: CanvasRenderingContext2D,
    atlas: Atlas,
    stage: FestivalStage,
    date: Date,
    now: number,
    occupied: boolean,
) {
    const { chapter, slot, showProp } = stage;
    const { x, y } = townSlotsAt[slot];
    const dusk = ['night', 'dusk'].includes(phase(date.getHours()));
    const lamp = (cx: number, cy: number) => {
        ctx.drawImage(atlas[manifest.daily['lantern-on'].image], cx - 7, cy - 9);
        if (dusk) glow(ctx, cx, cy, now);
    };
    lamp(237, 89);
    if (chapter === 'reunion') lamp(339, 89);
    else if (chapter !== 'reply' && chapter !== 'moon') lamp(x, y - 37);
    let offset = 0;
    const pixel = (color: string, dx: number, dy: number, w: number, h: number) => {
        ctx.fillStyle = color;
        ctx.fillRect(x + dx, y - 19 + dy + offset, w, h);
    };
    if (chapter === 'reply') {
        // A cream paper slip on the left counter, never the inbox's blue badge.
        ctx.fillStyle = '#fff6dd';
        ctx.fillRect(47, 317, 10, 6);
        ctx.fillStyle = '#98553d';
        ctx.fillRect(49, 319, 6, 1);
    }
    if (!showProp) return;
    const dark = '#693f35',
        paper = '#fff6dd',
        ribbon = '#cb4844';
    if (!occupied && (chapter === 'moon' || chapter === 'reunion')) {
        // A folded picnic cloth belongs to the scene, never to the shop inventory.
        pixel(dark, -12, 8, 25, 10);
        pixel(paper, -11, 8, 23, 9);
        for (const i of [-9, -6, 6, 9]) pixel(ribbon, i, 8, 1, 9);
        offset = 11;
    }
    if (chapter === 'reunion') {
        // A covered copper bowl, with tangerines and red paper knots.
        for (const dx of [-8, 8]) {
            pixel(dark, dx - 2, -2, 5, 6);
            pixel('#ffac39', dx - 2, -2, 4, 4);
            pixel('#537d3f', dx, -4, 3, 2);
        }
        pixel(dark, -6, -4, 12, 8);
        pixel(ribbon, -5, -3, 10, 5);
        pixel('#ffd477', -6, -3, 12, 2);
        pixel(dark, -3, -6, 6, 2);
        pixel(paper, -2, -10, 1, 3);
        pixel(paper, 1, -12, 1, 4);
        // Two red knots hang from the eaves, away from the residents' signs.
        for (const cx of [224, 352]) {
            ctx.fillStyle = dark;
            ctx.fillRect(cx - 1, 63, 3, 7);
            ctx.fillRect(cx - 5, 69, 11, 9);
            ctx.fillRect(cx - 4, 68, 9, 11);
            ctx.fillStyle = ribbon;
            ctx.fillRect(cx - 4, 70, 9, 7);
            ctx.fillRect(cx - 2, 78, 5, 5);
            ctx.fillStyle = '#ffd477';
            ctx.fillRect(cx - 3, 69, 7, 1);
            ctx.fillRect(cx - 3, 77, 7, 1);
            ctx.fillRect(cx - 1, 72, 3, 3);
            ctx.fillRect(cx, 78, 1, 6);
        }
    } else if (chapter === 'moon') {
        pixel('#ffe4a3', -9, -1, 18, 2);
        for (const dx of [-7, 1]) {
            pixel(dark, dx, -6, 6, 5);
            pixel('#e89a44', dx, -6, 6, 3);
            pixel('#ffdc86', dx + 2, -6, 2, 2);
        }
        offset = 0;
        // A moon lantern, not a notification. Keep it clear of the telescope.
        if (dusk) glow(ctx, x, y - 41, now);
        for (const [dy, w] of [7, 11, 13, 15, 15, 17, 17, 17, 17, 17, 15, 15, 13, 11, 7].entries()) {
            pixel('#d89a4a', -(w + 1) / 2, dy - 29, w + 2, 2);
            pixel('#ffec9d', -(w - 1) / 2, dy - 29, w, 1);
        }
        pixel(paper, -5, -26, 4, 3);
        pixel('#f6ca74', 2, -20, 3, 3);
        pixel('#f6ca74', -5, -17, 2, 2);
    } else if (chapter === 'exchange') {
        pixel(dark, -6, -4, 12, 10);
        pixel('#f9c254', -5, -3, 10, 8);
        pixel(ribbon, -6, -2, 12, 2);
        pixel(ribbon, -1, -6, 2, 11);
        for (const i of [-4, 1]) pixel(ribbon, i, -7, 3, 3);
    } else if (chapter === 'reply') {
        pixel(dark, -6, -4, 12, 10);
        pixel(paper, -5, -3, 10, 8);
        for (const i of [-1, 1]) pixel(dark, -3, i, 6, 1);
        pixel(ribbon, 2, 3, 5, 2);
    } else {
        pixel(dark, -5, -4, 10, 11);
        pixel('#489284', -4, -3, 8, 9);
        pixel('#ffd57f', -4, 0, 8, 2);
        if (chapter === 'wish') {
            pixel(dark, -6, -6, 12, 3);
            pixel('#ffd57f', -2, -8, 4, 2);
            pixel(paper, -9, 3, 6, 4);
        } else {
            pixel(dark, 6, 4, 7, 3);
            for (const i of [-3, 1]) pixel(paper, i, -9, 2, 4);
        }
    }
}

// The host supplies the canvas transform (including any pixel ratio) and clock.
// No extra timer, work queries or model calls while drawing.
export function drawTown(ctx: CanvasRenderingContext2D, art: TownArt, scene: Frame) {
    const now = scene.reduce ? 0 : (scene.now ?? 0);
    const date = new Date(scene.now ?? 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, townWidth, townHeight);
    ctx.drawImage(art.base, 0, 0);
    if (scene.selected) {
        const { x, y } = townSlotsAt[scene.selected];
        for (const dx of [-1, 1])
            for (const dy of [-1, 1]) {
                ctx.fillStyle = '#293b52';
                ctx.fillRect(x + dx * 14 - 2, y - 10 + dy * 13 - 2, 5, 5);
                ctx.fillStyle = '#fff6dd';
                ctx.fillRect(x + dx * 14 - 1, y - 10 + dy * 13 - 1, 3, 3);
            }
    }
    const layers: { y: number; draw: () => void }[] = townBuildings.map(b => ({
        y: b.feet,
        draw: () => ctx.drawImage(art[b.kind], b.x, b.y),
    }));
    const lit = ['dusk', 'night'].includes(phase(date.getHours())) && weather(date) !== 'rain';
    const fire = lit ? (Math.floor(now / 260) % 2 ? 'fire-2' : 'fire-1') : 'fire-off';
    for (const { item, slot } of scene.placements) {
        if (!slot) continue;
        const piece = manifest.daily[item === 'campfire' ? fire : decorPiece[item]];
        const { x, y } = townSlotsAt[slot];
        layers.push({
            y,
            draw: () => {
                if (item === 'campfire' && lit) glow(ctx, x, y - 5, now);
                ctx.drawImage(art.atlas[piece.image], Math.round(x - piece.size[0] / 2), y - piece.size[1]);
            },
        });
    }
    if (scene.festival) {
        const stage = scene.festival;
        const occupied = scene.placements.some(item => item.slot === stage.slot);
        layers.push({
            y: 210,
            draw: () => drawFestival(ctx, art.atlas, stage, date, now, occupied),
        });
    }
    for (const f of scene.residents)
        layers.push({
            y: f.working ? townHeight + f.y : f.y,
            draw: () =>
                scene.paintResident ? scene.paintResident(ctx, f) : drawResident(ctx, art.atlas, f, now),
        });
    for (const layer of layers.sort((a, b) => a.y - b.y)) layer.draw();
    ambience(ctx, townWidth, townHeight, date, now, now > 0);
    // Work indicators and real inbox totals must not disappear behind a roof or a guest.
    for (const f of scene.residents)
        if (f.sign)
            sign(
                ctx,
                f.sign,
                Math.round(f.x),
                Math.round(f.y) - skinOf(f).figureHeight - 10,
                now,
                !scene.reduce,
            );
    if (scene.mailCount > 0) drawMail(ctx, scene.mailCount);
    ctx.restore();
}
