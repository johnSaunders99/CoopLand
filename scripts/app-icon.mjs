// Draws CoopLand's app icon from the app's own island art: Classic Fable (Claude) and Astra (Codex) facing each other on
// the dock island, on a warm rounded tile. Writes build/icon.png (256, the window icon), build/icon.ico
// (Windows, 16–256) and build/icon.icns (macOS, 16–1024). Not resources/: electron-vite would leave files there
// out of the build output instead of copying them. Plain Node, no packages: zlib for PNG.
// For V2 character and island sources, see src/renderer/assets/island/CREDITS.md.
// Usage: node scripts/app-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const art = path.join(root, 'src/renderer/assets/island');
const out = path.join(root, 'build');

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc32 = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

function readPng(file) {
    const b = fs.readFileSync(file);
    const idat = [];
    let o = 8,
        w = 0,
        h = 0,
        type = 0;
    while (o < b.length) {
        const len = b.readUInt32BE(o),
            kind = b.toString('ascii', o + 4, o + 8),
            d = b.subarray(o + 8, o + 8 + len);
        if (kind === 'IHDR') {
            w = d.readUInt32BE(0);
            h = d.readUInt32BE(4);
            type = d[9];
            if (d[8] !== 8 || d[12] !== 0 || (type !== 6 && type !== 2))
                throw Error('unsupported png ' + file);
        }
        if (kind === 'IDAT') idat.push(d);
        o += 12 + len;
    }
    const bpp = type === 6 ? 4 : 3,
        raw = zlib.inflateSync(Buffer.concat(idat)),
        stride = w * bpp,
        px = Buffer.alloc(w * h * 4);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)],
            line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? line[x - bpp] : 0,
                up = prev[x],
                c = x >= bpp ? prev[x - bpp] : 0;
            const p = a + up - c,
                pa = Math.abs(p - a),
                pb = Math.abs(p - up),
                pc = Math.abs(p - c);
            line[x] =
                (line[x] + [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f]) & 255;
        }
        for (let x = 0; x < w; x++) {
            const s = x * bpp,
                t = (y * w + x) * 4;
            px[t] = line[s];
            px[t + 1] = line[s + 1];
            px[t + 2] = line[s + 2];
            px[t + 3] = bpp === 4 ? line[s + 3] : 255;
        }
        prev = line;
    }
    return { w, h, px };
}

function png(img) {
    const { w, h, px } = img,
        rows = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) px.copy(rows, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    const chunk = (kind, d) => {
        const len = Buffer.alloc(4),
            body = Buffer.concat([Buffer.from(kind, 'ascii'), d]),
            crc = Buffer.alloc(4);
        len.writeUInt32BE(d.length);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const canvas = (w, h) => ({ w, h, px: Buffer.alloc(w * h * 4) });
function put(c, x, y, r, g, b, a = 255) {
    if (x < 0 || y < 0 || x >= c.w || y >= c.h || !a) return;
    const i = (y * c.w + x) * 4,
        A = a / 255,
        B = c.px[i + 3] / 255,
        o = A + B * (1 - A);
    c.px[i] = Math.round((r * A + c.px[i] * B * (1 - A)) / o);
    c.px[i + 1] = Math.round((g * A + c.px[i + 1] * B * (1 - A)) / o);
    c.px[i + 2] = Math.round((b * A + c.px[i + 2] * B * (1 - A)) / o);
    c.px[i + 3] = Math.round(o * 255);
}
// Copies a source rectangle onto the canvas, enlarged by a whole number and optionally mirrored.
function blit(c, img, src, dx, dy, k = 1, flip = false) {
    for (let y = 0; y < src.h * k; y++)
        for (let x = 0; x < src.w * k; x++) {
            const X = src.x + (flip ? src.w - 1 - Math.floor(x / k) : Math.floor(x / k)),
                i = ((src.y + Math.floor(y / k)) * img.w + X) * 4;
            put(c, dx + x, dy + y, img.px[i], img.px[i + 1], img.px[i + 2], img.px[i + 3]);
        }
}
// The visible box of a sprite region, without its transparent margins.
function box(img, sx, sy, sw, sh) {
    let x0 = sw,
        y0 = sh,
        x1 = -1,
        y1 = -1;
    for (let y = 0; y < sh; y++)
        for (let x = 0; x < sw; x++)
            if (img.px[((sy + y) * img.w + sx + x) * 4 + 3] > 8) {
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x);
                y1 = Math.max(y1, y);
            }
    return { x: sx + x0, y: sy + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
// A rounded square with a vertical gradient and a one-pixel rim.
function tile(c, top, bottom, rim, m, r) {
    for (let y = m; y < c.h - m; y++)
        for (let x = m; x < c.w - m; x++) {
            const dx = Math.max(m + r - x, x - (c.w - m - 1 - r), 0),
                dy = Math.max(m + r - y, y - (c.h - m - 1 - r), 0),
                d = Math.hypot(dx, dy);
            if (d > r) continue;
            const t = (y - m) / (c.h - 2 * m),
                edge = d > r - 1.2 || x === m || y === m || x === c.w - m - 1 || y === c.h - m - 1;
            put(c, x, y, ...(edge ? rim : top.map((v, i) => Math.round(v + (bottom[i] - v) * t))));
        }
}
function scale(img, k) {
    const c = canvas(img.w * k, img.h * k);
    for (let y = 0; y < c.h; y++)
        for (let x = 0; x < c.w; x++) {
            const s = (Math.floor(y / k) * img.w + Math.floor(x / k)) * 4;
            img.px.copy(c.px, (y * c.w + x) * 4, s, s + 4);
        }
    return c;
}
// Averages k×k blocks (weighted by alpha) for a smooth smaller size.
function shrink(img, k) {
    const c = canvas(img.w / k, img.h / k);
    for (let y = 0; y < c.h; y++)
        for (let x = 0; x < c.w; x++) {
            let r = 0,
                g = 0,
                b = 0,
                a = 0;
            for (let j = 0; j < k; j++)
                for (let i = 0; i < k; i++) {
                    const t = ((y * k + j) * img.w + x * k + i) * 4,
                        A = img.px[t + 3];
                    r += img.px[t] * A;
                    g += img.px[t + 1] * A;
                    b += img.px[t + 2] * A;
                    a += A;
                }
            const o = (y * c.w + x) * 4;
            if (a) {
                c.px[o] = Math.round(r / a);
                c.px[o + 1] = Math.round(g / a);
                c.px[o + 2] = Math.round(b / a);
            }
            c.px[o + 3] = Math.round(a / (k * k));
        }
    return c;
}

// The drawing, on a 192 grid.
const N = 192,
    icon = canvas(N, N);
tile(icon, [250, 232, 196], [232, 184, 136], [150, 98, 60], 8, 34);
const dock = readPng(path.join(art, 'islands/dock.png')),
    db = box(dock, 0, 0, dock.w, dock.h),
    top = N - 22 - db.h,
    ground = top + Math.round(db.h * 0.4);
blit(icon, dock, db, Math.round((N - db.w) / 2), top);
for (const [key, side] of [
    ['fable_classic', -1],
    ['astra', 1],
]) {
    const sheet = readPng(path.join(art, 'characters', key + '.png')),
        fb = box(sheet, 0, 0, 48, 48);
    blit(icon, sheet, fb, N / 2 - 3 + side * 34 - fb.w, ground - fb.h * 2 + 6, 2, side < 0);
}

// Every size comes from the 192 grid enlarged 16× (3072) and averaged down, so all sizes match.
const big = scale(icon, 16),
    sized = new Map();
const at = px => {
    if (!sized.has(px)) sized.set(px, shrink(big, 3072 / px));
    return sized.get(px);
};

// Windows .ico: 32-bit bitmaps below 256 (every Windows reads those), PNG at 256.
function ico(sizes) {
    const images = sizes.map(s => {
        if (s === 256) return png(at(s));
        const img = at(s),
            maskRow = Math.ceil(s / 32) * 4,
            head = Buffer.alloc(40),
            pixels = Buffer.alloc(s * s * 4),
            mask = Buffer.alloc(maskRow * s);
        head.writeUInt32LE(40, 0);
        head.writeInt32LE(s, 4);
        head.writeInt32LE(s * 2, 8);
        head.writeUInt16LE(1, 12);
        head.writeUInt16LE(32, 14);
        head.writeUInt32LE(pixels.length + mask.length, 20);
        for (let y = 0; y < s; y++)
            for (let x = 0; x < s; x++) {
                const from = (y * s + x) * 4,
                    row = s - 1 - y,
                    to = (row * s + x) * 4;
                pixels[to] = img.px[from + 2];
                pixels[to + 1] = img.px[from + 1];
                pixels[to + 2] = img.px[from];
                pixels[to + 3] = img.px[from + 3];
                if (!img.px[from + 3]) mask[row * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
            }
        return Buffer.concat([head, pixels, mask]);
    });
    const dir = Buffer.alloc(6 + 16 * sizes.length);
    dir.writeUInt16LE(1, 2);
    dir.writeUInt16LE(sizes.length, 4);
    let offset = dir.length;
    sizes.forEach((s, i) => {
        const e = 6 + 16 * i;
        dir[e] = s & 255;
        dir[e + 1] = s & 255;
        dir.writeUInt16LE(1, e + 4);
        dir.writeUInt16LE(32, e + 6);
        dir.writeUInt32LE(images[i].length, e + 8);
        dir.writeUInt32LE(offset, e + 12);
        offset += images[i].length;
    });
    return Buffer.concat([dir, ...images]);
}

// macOS .icns: PNG entries (macOS 10.7 and later), including the @2x ones.
function icns(entries) {
    const parts = entries.map(([type, s]) => {
        const data = png(at(s)),
            head = Buffer.alloc(8);
        head.write(type, 0, 'ascii');
        head.writeUInt32BE(data.length + 8, 4);
        return Buffer.concat([head, data]);
    });
    const head = Buffer.alloc(8);
    head.write('icns', 0, 'ascii');
    head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
    return Buffer.concat([head, ...parts]);
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon.png'), png(at(256)));
fs.writeFileSync(path.join(out, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
fs.writeFileSync(
    path.join(out, 'icon.icns'),
    icns([
        ['icp4', 16],
        ['icp5', 32],
        ['ic11', 32],
        ['ic12', 64],
        ['ic07', 128],
        ['ic13', 256],
        ['ic08', 256],
        ['ic14', 512],
        ['ic09', 512],
        ['ic10', 1024],
    ]),
);
for (const f of ['icon.png', 'icon.ico', 'icon.icns'])
    console.log(f, fs.statSync(path.join(out, f)).size, 'bytes');
