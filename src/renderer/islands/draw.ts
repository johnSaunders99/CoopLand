import { manifest, frames, skinImage, type Atlas } from './assets';
import { adjacent, cloudRect, type layout, type Spot } from './layout';
import type { Anim, Route } from './model';
import { ambience } from './ambience';
import { habitPose } from './habit-draw';
import { drawProps, lights } from './props';
import { ride, stay, stage, type Visit } from './visits';
import type { Flair } from './model';
import { hasLife } from './habits';

type Motion = { anim: Anim; since: number; blink: number };
export type Motions = Map<string, Motion>;
export type Flight = Route & { at: number; ongoing?: boolean };
type Point = { x: number; y: number };
const round = Math.round,
    mix = (a: number, b: number, k: number) => round(a + (b - a) * k);
const between = (min: number, max: number) => min + Math.random() * (max - min);
const bob = (n: number, t: number) => round(Math.sin((t * Math.PI) / 1000 + n * 1.87));
const head = (s: Spot): Point =>
    s.actor
        ? { x: s.x + s.terrain.stand[0], y: s.y + s.terrain.stand[1] - s.actor.character.figureHeight - 6 }
        : { x: s.x + 88, y: s.y + 19 };
const ink = '#293b52';
const shapes: Record<string, string[]> = {
    '!': ['11', '11', '11', '11', '00', '11'],
    '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
    '×': ['10001', '01010', '00100', '01010', '10001'],
    '…': ['10101'],
    '⧗': ['11111', '01010', '00100', '01010', '11111'],
    z: ['1111', '0010', '0100', '1111'],
};
const plane = [
    '0000000000011',
    '0000000011121',
    '0000011122210',
    '0011122222310',
    '1122222333100',
    '0112233323100',
    '0001133221000',
    '0000131110000',
    '0000110000000',
];
function pixels(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, colors: string[]) {
    lines.forEach((line, dy) => {
        for (let dx = 0; dx < line.length; dx++) {
            const color = colors[Number(line[dx])];
            if (color) {
                ctx.fillStyle = color;
                ctx.fillRect(x + dx, y + dy, 1, 1);
            }
        }
    });
}
export function sign(
    ctx: CanvasRenderingContext2D,
    mark: string,
    x: number,
    y: number,
    time: number,
    moving: boolean,
) {
    const glyph = shapes[mark];
    if (!glyph) return;
    if (mark === 'z') {
        if (moving) y -= Math.floor(time / 280) % 5;
        pixels(ctx, ['111', '010', '111'], x + 5, y - 3, ['', '#314a64']);
        pixels(ctx, ['11', '10', '11'], x + 9, y - 5, ['', '#314a64']);
    }
    x -= Math.floor(glyph[0].length / 2);
    ctx.fillStyle = '#fffcf3';
    ctx.fillRect(x - 2, y - 2, glyph[0].length + 4, glyph.length + 4);
    pixels(ctx, glyph, x, y, ['', mark === '×' ? '#b73a41' : ink]);
}
function sprite(
    ctx: CanvasRenderingContext2D,
    img: Atlas,
    s: Spot,
    t: number,
    moving: boolean,
    motions: Motions,
    wall: number,
    override?: Flair,
) {
    const { actor: a } = s;
    if (!a) return;
    const flair = override ?? a.pose.flair;
    let m = motions.get(s.id);
    if (!m || m.anim !== a.pose.anim) {
        m = { anim: a.pose.anim, since: t, blink: t + between(3000, 5000) };
        motions.set(s.id, m);
    }
    let anim = m.anim,
        frame = moving ? Math.floor((t - m.since) / 450) % 2 : 0;
    const habit =
        moving && flair && wall >= flair.start && wall < flair.end
            ? habitPose(a.character.key, flair, wall)
            : undefined;
    if (anim === 'idle') {
        frame = 0;
        if (moving) {
            if (t >= m.blink + 150) m.blink = t + between(3000, 5000);
            if (!habit && t >= m.blink) frame = 1;
        }
    }
    const [fx, fy] = s.terrain.stand,
        [ax, ay] = a.character.anchor,
        dx = habit?.dx ?? 0,
        dy = habit?.dy ?? 0;
    // Mark 70% with an outline and 90% with a filled ring using the sprite palette.
    // The band names belong to the shared model, not the UI colours.
    ctx.fillStyle = a.band === 'red' ? ink : '#ffffff99';
    ctx.beginPath();
    ctx.ellipse(s.x + fx + dx, s.y + fy, 11, 3.5, 0, 0, 2 * Math.PI);
    ctx.fill();
    if (a.band !== 'normal') {
        ctx.strokeStyle = a.band === 'red' ? '#fffcf3' : ink;
        ctx.lineWidth = 1;
        ctx.stroke();
    }
    const [w, h] = a.character.cell;
    let sheet = a.character.sheet,
        index = frames(a.character.meta, anim)[frame];
    if (habit) {
        sheet = habit.sheet ?? sheet;
        index = habit.sheet ? habit.cell : frames(a.character.meta, habit.anim)[habit.frame];
    }
    const image = skinImage(img, a.character.key, sheet);
    if (!image) return;
    ctx.save();
    ctx.translate(s.x + fx + dx, s.y + fy + dy);
    if (habit?.flip) ctx.scale(-1, 1);
    ctx.drawImage(image, (index % 4) * w, Math.floor(index / 4) * h, w, h, -ax, -ay, w, h);
    ctx.restore();
    const p = head(s);
    sign(ctx, a.pose.sign, p.x, p.y - 6, t, moving);
    if (anim === 'cheer') {
        ['#f4bd55', '#ff795f', '#9bd3fb', '#bda1fc', '#fffbe8', '#67e1ca'].forEach((c, n) => {
            ctx.fillStyle = c;
            ctx.fillRect(
                p.x - 17 + n * 6,
                p.y - 9 + (((moving ? Math.floor(t / 110) : 0) + n * 7) % 17),
                2,
                2,
            );
        });
    }
}

function flightPoint(a: Point, b: Point, k: number, lift: number) {
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * lift };
}
function planeTrail(ctx: CanvasRenderingContext2D, a: Point, b: Point, k: number) {
    // Walk backwards on the same arc. Spacing is in art pixels, not time.
    let prev = flightPoint(a, b, k, 35),
        length = 0,
        dot = 0;
    while (k > 0 && dot < 4) {
        k = Math.max(0, k - 0.02);
        const point = flightPoint(a, b, k, 35),
            segment = Math.hypot(point.x - prev.x, point.y - prev.y);
        while (dot < 4 && 9 + 4 * dot <= length + segment) {
            const fraction = (9 + 4 * dot - length) / segment;
            ctx.globalAlpha = 0.7 - 0.16 * dot++;
            ctx.fillStyle = '#fffdf0';
            ctx.fillRect(mix(prev.x, point.x, fraction), mix(prev.y, point.y, fraction), 2, 2);
        }
        length += segment;
        prev = point;
    }
}
function route(ctx: CanvasRenderingContext2D, img: Atlas, f: Flight, a: Spot, b: Spot, age: number) {
    if (f.kind === 'relay' && adjacent(a, b)) {
        if (age >= 7200) return;
        const right = a.x < b.x,
            aEnd = right ? a.terrain.bridgeRight : a.terrain.bridgeLeft,
            bEnd = right ? b.terrain.bridgeLeft : b.terrain.bridgeRight;
        const ax = a.x + aEnd[0],
            ay = a.y + aEnd[1],
            bx = b.x + bEnd[0],
            by = b.y + bEnd[1],
            len = Math.abs(bx - ax),
            dir = right ? 1 : -1;
        const amount = Math.min(1, age / 600, (7200 - age) / 600);
        const bridge = manifest.props.bridge,
            tile = img[bridge.tile];
        for (let j = 0; j <= len * amount; j++) {
            const k = j / len,
                x = ax + j * dir,
                y = mix(ay, by, k) + round(7 * 4 * k * (1 - k));
            ctx.drawImage(
                tile,
                ((x % tile.width) + tile.width) % tile.width,
                0,
                1,
                tile.height,
                x,
                y - 12,
                1,
                tile.height,
            );
        }
        const post = (x: number, y: number, left: boolean) => {
            const h = img[left ? bridge.headLeft : bridge.headRight];
            ctx.drawImage(h, x - (left ? h.width - 6 : 6), y - 18);
        };
        post(ax, ay, right);
        if (amount === 1) post(bx, by, !right);
        return;
    }
    const airplane = f.kind === 'report',
        progress = age / (airplane ? 1200 : 2000);
    if (progress >= 1) return;
    const start = head(a),
        end = head(b),
        point = flightPoint(start, end, progress, airplane ? 35 : 48);
    ctx.save();
    if (airplane) {
        planeTrail(ctx, start, end, progress);
        ctx.globalAlpha = 1;
    }
    ctx.translate(round(point.x), round(point.y));
    if (end.x < start.x) ctx.scale(-1, 1);
    if (airplane) pixels(ctx, plane, -6, -4, ['', ink, '#fffdf5', '#b8c9d4']);
    else {
        const ship = img[manifest.props.airship.frames[Math.floor(age / 120) % 2]];
        ctx.drawImage(ship, -32, -46);
    }
    ctx.restore();
}
// The guest of a visit: rides a small cloud from its island to a seat beside the host, has tea, and rides back.
function visitor(ctx: CanvasRenderingContext2D, img: Atlas, live: Spot[], v: Visit, wall: number) {
    const st = stage(v, wall),
        from = live.find(s => s.id === v.guest),
        to = live.find(s => s.id === v.host);
    if (!st || !from?.actor || !to?.actor) return;
    const c = from.actor.character,
        home = { x: from.x + from.terrain.stand[0], y: from.y + from.terrain.stand[1] };
    const side = home.x < to.x + to.terrain.stand[0] ? -1 : 1,
        seat = { x: to.x + to.terrain.stand[0] + side * 22, y: to.y + to.terrain.stand[1] + 2 };
    const [w, h] = c.cell,
        [ax, ay] = c.anchor;
    let p = seat,
        flip = side < 0,
        sheet = c.sheet,
        index = frames(c.meta, 'idle')[0];
    if (st.part === 'stay') {
        const f: Flair = {
                habit: hasLife(c.key) ? 'tea' : 'wave',
                start: v.start + ride,
                end: v.start + ride + stay,
            },
            pose = habitPose(c.key, f, wall);
        if (pose.sheet) {
            sheet = pose.sheet;
            index = pose.cell;
        } else index = frames(c.meta, pose.anim)[pose.frame];
        ctx.fillStyle = '#ffffff99';
        ctx.beginPath();
        ctx.ellipse(seat.x, seat.y, 11, 3.5, 0, 0, 2 * Math.PI);
        ctx.fill();
    } else {
        const k = st.k < 0.5 ? 2 * st.k * st.k : 1 - 2 * (1 - st.k) ** 2,
            a = st.part === 'go' ? home : seat,
            b = st.part === 'go' ? seat : home;
        const q = flightPoint(a, b, k, 34);
        p = { x: round(q.x), y: round(q.y + Math.sin(wall / 300)) };
        flip = b.x > a.x;
        const cloud = img[manifest.props.clouds[6].image];
        ctx.drawImage(cloud, p.x - 15, p.y - 7);
    }
    const image = skinImage(img, c.key, sheet);
    if (!image) return;
    ctx.save();
    ctx.translate(p.x, p.y);
    if (flip) ctx.scale(-1, 1);
    ctx.drawImage(image, (index % 4) * w, Math.floor(index / 4) * h, w, h, -ax, -ay, w, h);
    ctx.restore();
}
export function draw(
    ctx: CanvasRenderingContext2D,
    img: Atlas,
    map: ReturnType<typeof layout>,
    view: { width: number; height: number },
    scale: number,
    dpr: number,
    scroll: Point,
    t: number,
    moving: boolean,
    motions: Motions,
    flights: Flight[],
    wall: number,
    {
        sky: showSky = true,
        arrivals,
        visit,
        decor,
    }: {
        sky?: boolean;
        arrivals?: ReadonlyMap<string, number>;
        visit?: Visit;
        decor?: ReadonlyMap<string, readonly string[]>;
    } = {},
) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    if (!showSky) ctx.clearRect(0, 0, view.width, view.height);
    else {
        const sky = ctx.createLinearGradient(0, 0, 0, view.height);
        sky.addColorStop(0, '#577caf');
        sky.addColorStop(0.55, '#a2c9db');
        sky.addColorStop(1, '#e9efdc');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, view.width, view.height);
    }
    ctx.scale(scale, scale);
    const w = view.width / scale,
        h = view.height / scale;
    ctx.globalAlpha = 0.52;
    if (showSky)
        manifest.props.clouds.forEach((c, n) => {
            if (n % 3 === 0) return;
            const period = w + c.size[0] + 60,
                drift = moving ? t * 0.0018 : 0;
            const x = round((((n * 0.317 + 0.21) * period + drift) % period) - c.size[0]);
            const y = round(h * ((n * 0.237 + 0.08) % 1));
            ctx.drawImage(img[c.image], x, y);
        });
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(-round(scroll.x / scale), -round(scroll.y / scale));
    const live = map.spots.map((s, n) => (moving ? { ...s, y: s.y + bob(n, t) } : s));
    for (const s of live) {
        if (s.y + 130 < scroll.y / scale || s.y - 44 > (scroll.y + view.height) / scale) continue;
        const birth = arrivals?.get(s.id);
        ctx.globalAlpha = moving && birth !== undefined ? Math.max(0, Math.min(1, (wall - birth) / 600)) : 1;
        ctx.drawImage(img[s.terrain.image], s.x, s.y);
        if (showSky) drawProps(ctx, img, s, new Date(wall), t, moving, 'back', decor?.get(s.id));
        const together = moving && visit ? stage(visit, wall) : undefined;
        // While a guest is away its island stands empty; the host has tea with the guest during the stay.
        if (!(together && s.id === visit!.guest))
            sprite(
                ctx,
                img,
                s,
                t,
                moving,
                motions,
                wall,
                together?.part === 'stay' && s.id === visit!.host && s.actor && hasLife(s.actor.character.key)
                    ? { habit: 'tea', start: visit!.start + ride, end: visit!.start + ride + stay }
                    : undefined,
            );
        if (showSky) drawProps(ctx, img, s, new Date(wall), t, moving, 'front', decor?.get(s.id));
    }
    ctx.globalAlpha = 0.32;
    if (showSky)
        for (const lane of map.lanes) {
            const r = cloudRect(lane, map.width, moving ? t : 0);
            if (r.y + r.height >= scroll.y / scale && r.y <= scroll.y / scale + h)
                ctx.drawImage(img[lane.cloud.image], r.x, r.y);
        }
    ctx.globalAlpha = 1;
    if (moving && visit && showSky) visitor(ctx, img, live, visit, wall);
    for (const f of flights) {
        if (!moving && !f.ongoing) continue;
        const a = live.find(s => s.id === f.from),
            b = live.find(s => s.id === f.to);
        if (a && b)
            route(
                ctx,
                img,
                f,
                a,
                b,
                f.ongoing
                    ? adjacent(a, b)
                        ? 1000
                        : moving
                          ? (wall - f.at) % 2000
                          : 1000
                    : Math.max(0, wall - f.at),
            );
    }
    ctx.restore();
    // The floating strip has no sky: it sits over your desktop, so it gets neither tint nor weather.
    if (showSky) {
        ambience(ctx, w, h, new Date(wall), t, moving);
        // Lantern light goes on after the night tint, so it glows instead of being dimmed with the scene.
        ctx.save();
        ctx.translate(-round(scroll.x / scale), -round(scroll.y / scale));
        lights(ctx, live, new Date(wall), t, moving, decor);
        ctx.restore();
    }
}
