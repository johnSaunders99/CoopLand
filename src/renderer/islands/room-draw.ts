import { manifest, frames, skinImage, type Atlas } from './assets';
import { sign } from './draw';
import { sampleFigure, type Figure, type RoomScene } from './room-scene';
import type { Anim } from './model';
const life = manifest.life;
const characters = new Map(manifest.characters.map(c => [c.key, c]));
const machines = new Map(manifest.machines.map(m => [m.key, m]));
const fallback: Record<string, Anim> = {
    walk: 'idle',
    tea: 'idle',
    read: 'think',
    stretch: 'wave',
    poke: 'wave',
    highfive: 'cheer',
    sad: 'confused',
    deliver: 'wave',
};
function badge(ctx: CanvasRenderingContext2D, x: number, y: number, text: string) {
    ctx.font = 'bold 8px sans-serif';
    const w = Math.ceil(ctx.measureText(text).width) + 8;
    ctx.fillStyle = '#324959';
    ctx.fillRect(x - w / 2, y - 10, w, 13);
    ctx.fillStyle = '#fff8dc';
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y);
}
// The dock lounge letter sits on its red wall mailbox (pixels 232-250, 38-48 of rooms/shared.png).
// It used to sit on the main seat, where a delivering guest stands, and covered that guest.
const mailbox: Record<string, [number, number]> = { shared: [250, 37] };
export function drawRoom(
    ctx: CanvasRenderingContext2D,
    img: Atlas,
    scene: RoomScene,
    scale: number,
    dpr: number,
    now: number,
    place?: (f: Figure, x: number, y: number) => void,
) {
    const { room } = scene;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, ...(room.size as [number, number]));
    ctx.drawImage(img[room.image], 0, 0);
    // A real worker, a status glyph or a delivery always paints in front of decor.
    for (const { image, left, top } of scene.decor) ctx.drawImage(img[image], left, top);
    const sprites = scene.figures.map(f => ({ f, ...sampleFigure(f, now) })).sort((a, b) => a.y - b.y);
    for (const { f, x, y, frame, flip } of sprites) {
        place?.(f, x, y);
        ctx.save();
        ctx.translate(x, y);
        const m = machines.get(f.skin);
        let height = 0;
        if (m) {
            let dy = 0;
            if (scene.memory.poke?.key === f.key && !scene.memory.reduce) {
                const age = now - scene.memory.poke.at;
                if (age >= 0 && age < 240) dy = -Math.round(4 * Math.sin((age * Math.PI) / 240));
            }
            ctx.drawImage(img[m.frames[frame]], -m.anchor[0], -m.anchor[1] + dy);
            height = m.size[1];
        } else {
            const c = characters.get(f.skin)!;
            const l = life.sheets[f.skin as keyof typeof life.sheets],
                row = life.anims[f.anim as keyof typeof life.anims],
                useLife = l && row;
            const sheet = useLife ? l.sheet : c.sheet,
                idx = (useLife ? row : frames(c.meta, fallback[f.anim] ?? (f.anim as Anim)))[frame];
            const image = skinImage(img, c.key, sheet);
            if (!image) {
                ctx.restore();
                continue;
            }
            const [w, h] = c.cell;
            ctx.save();
            if (flip) ctx.scale(-1, 1);
            ctx.drawImage(
                image,
                (idx % 4) * w,
                Math.floor(idx / 4) * h,
                w,
                h,
                -c.anchor[0],
                -c.anchor[1],
                w,
                h,
            );
            ctx.restore();
            height = c.figureHeight;
        }
        if (f.sign === '♥') {
            ctx.fillStyle = '#b53e59';
            ['0110110', '1111111', '1111111', '0111110', '0011100', '0001000'].forEach((r, j) =>
                [...r].forEach((b, i) => {
                    if (b === '1') ctx.fillRect(i - 3, -height - 9 + j, 1, 1);
                }),
            );
        } else sign(ctx, f.sign, 0, -height - 10, now, !scene.memory.reduce);
        ctx.restore();
    }
    if (scene.overflow) badge(ctx, room.door[0], room.door[1] - 18, '+' + scene.overflow);
    if (!scene.actor && scene.pending) {
        const [x, y] = mailbox[room.key] ?? room.main;
        ctx.fillStyle = '#fff6dd';
        ctx.fillRect(x - 16, y - 11, 14, 9);
        ctx.strokeStyle = '#66593f';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - 16, y - 11);
        ctx.lineTo(x - 9, y - 6);
        ctx.lineTo(x - 2, y - 11);
        ctx.stroke();
        badge(ctx, x + 6, y - 3, String(scene.pending));
    }
}
