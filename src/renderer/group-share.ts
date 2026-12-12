import { frames, url } from './islands/assets';
import type { characters } from '../shared/island-art';

// Share as PNG, drawn locally on an offscreen canvas: no token, no upload. The caller masks the text first.
export interface ShareRow {
    name: string;
    character?: (typeof characters)[number];
    text: string;
    mine: boolean;
    meta: string;
}
const W = 640,
    pad = 24,
    avatar = 44,
    gap = 10,
    font =
        '"Segoe UI","Microsoft JhengHei UI","Microsoft YaHei UI","Yu Gothic UI","Malgun Gothic",sans-serif';
const wide = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
// Greedy wrapping: words stay whole where they fit; CJK breaks between characters; an overlong word is split.
export function wrap(measure: (s: string) => number, text: string, width: number) {
    const out: string[] = [];
    for (const para of text.split(/\r?\n/)) {
        let line = '';
        for (const token of para.match(
            /\s+|[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+/g,
        ) ?? ['']) {
            if (measure(line + token) <= width) {
                line += token;
                continue;
            }
            if (line.trim()) out.push(line.trimEnd());
            line = '';
            if (/^\s+$/.test(token)) continue;
            if (measure(token) <= width || wide.test(token)) {
                line = token;
                continue;
            }
            for (const c of token) {
                if (measure(line + c) > width && line) {
                    out.push(line);
                    line = '';
                }
                line += c;
            }
        }
        out.push(line.trimEnd());
    }
    return out;
}
const image = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = src;
    });
export async function renderShare(o: {
    title: string;
    subtitle: string;
    rows: ShareRow[];
    credit: string[];
}): Promise<string> {
    const scale = 2,
        c = document.createElement('canvas'),
        ctx = c.getContext('2d')!;
    const set = (size: number, weight = 400) => {
        ctx.font = `${weight} ${size}px ${font}`;
    };
    const sheets = new Map<string, HTMLImageElement>();
    for (const r of o.rows)
        if (r.character && !sheets.has(r.character.key))
            try {
                sheets.set(r.character.key, await image(url(r.character.sheet)));
            } catch {
                /* the bubble is drawn without a face */
            }
    const bubbleMax = W - pad * 2 - avatar - gap - 40,
        line = 21;
    // First pass measures, second draws.
    const measure =
        (size: number, weight = 400) =>
        (v: string) => {
            set(size, weight);
            return ctx.measureText(v).width;
        };
    const layout = o.rows.map(r => {
        const text = wrap(measure(15), r.text, bubbleMax - 24),
            meta = r.meta ? wrap(measure(12), r.meta, bubbleMax - 24) : [];
        const width = Math.min(
            bubbleMax,
            24 +
                Math.max(
                    ...text.map(measure(15)),
                    ...meta.map(measure(12)),
                    r.mine ? 0 : measure(13, 700)(r.name),
                ),
        );
        return {
            r,
            text,
            meta,
            width,
            height: 12 + (r.mine ? 0 : 19) + text.length * line + meta.length * 17 + 10,
        };
    });
    const credit = o.credit.flatMap(v => wrap(measure(12), v, W - pad * 2));
    const head = 70,
        body = layout.reduce((n, x) => n + Math.max(x.height, x.r.mine ? 0 : avatar) + 12, 0),
        height = head + body + 24 + credit.length * 17 + pad;
    c.width = W * scale;
    c.height = height * scale;
    ctx.scale(scale, scale);
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#efe6d6';
    ctx.fillRect(0, 0, W, height);
    ctx.fillStyle = '#244052';
    ctx.fillRect(0, 0, W, head - 12);
    set(18, 700);
    ctx.fillStyle = '#fffced';
    ctx.fillText(o.title, pad, 14, W - pad * 2);
    set(12);
    ctx.fillStyle = '#cfe0d6';
    ctx.fillText(o.subtitle, pad, 40, W - pad * 2);
    let y = head;
    for (const { r, text, meta, width, height: h } of layout) {
        const x = r.mine ? W - pad - width : pad + avatar + gap;
        if (!r.mine && r.character) {
            const sheet = sheets.get(r.character.key);
            ctx.fillStyle = '#fffdf5';
            ctx.fillRect(pad, y, avatar, avatar);
            if (sheet) {
                const n = frames(r.character.meta, 'idle')[0];
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(
                    sheet,
                    (n % 4) * 48 + 11,
                    Math.floor(n / 4) * 48 + 9,
                    22,
                    22,
                    pad,
                    y,
                    avatar,
                    avatar,
                );
            }
        }
        ctx.fillStyle = r.mine ? '#d9f2c4' : '#fffdf5';
        ctx.beginPath();
        ctx.roundRect(x, y, width, h, 10);
        ctx.fill();
        ctx.strokeStyle = '#00000018';
        ctx.stroke();
        let ty = y + 10;
        if (!r.mine) {
            set(13, 700);
            ctx.fillStyle = '#28684b';
            ctx.fillText(r.name, x + 12, ty);
            ty += 19;
        }
        set(15);
        ctx.fillStyle = '#20362d';
        for (const s of text) {
            ctx.fillText(s, x + 12, ty);
            ty += line;
        }
        set(12);
        ctx.fillStyle = '#6b7c72';
        for (const s of meta) {
            ctx.fillText(s, x + 12, ty + 2);
            ty += 17;
        }
        y += Math.max(h, r.mine ? 0 : avatar) + 12;
    }
    y += 12;
    ctx.fillStyle = '#00000022';
    ctx.fillRect(pad, y - 6, W - pad * 2, 1);
    set(12);
    ctx.fillStyle = '#5d7065';
    for (const s of credit) {
        ctx.fillText(s, pad, y);
        y += 17;
    }
    return c.toDataURL('image/png');
}
