// 1.5.0 daily life, zero tokens: a time-of-day tint and decorative weather drawn in code, no new art.
// Decoration only: no labels or symbols, so it never reads as real state. Particles stop with reduced motion
// and when the page is hidden (the paint loop already stops then).
export type Phase = 'dawn' | 'day' | 'dusk' | 'night';
export type Weather = 'clear' | 'rain' | 'snow' | 'petals';
export function phase(hour: number): Phase {
    return hour >= 5 && hour < 8
        ? 'dawn'
        : hour >= 8 && hour < 17
          ? 'day'
          : hour >= 17 && hour < 19
            ? 'dusk'
            : 'night';
}
// One weather per local day, the same all day: snow and petals only in their season, rain now and then.
export function weather(date: Date): Weather {
    const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 864e5);
    let h = (day * 2654435761) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 2246822519) >>> 0;
    h ^= h >>> 13;
    const r = (h >>> 0) / 4294967296,
        m = date.getMonth();
    if (m === 11 || m <= 1) return r < 0.35 ? 'snow' : r < 0.45 ? 'rain' : 'clear';
    if (m === 2 || m === 3) return r < 0.3 ? 'petals' : r < 0.45 ? 'rain' : 'clear';
    return r < 0.2 ? 'rain' : 'clear';
}
const tints: Record<Phase, { color: string; alpha: number; mode: GlobalCompositeOperation } | undefined> = {
    dawn: { color: '#ffb48a', alpha: 0.3, mode: 'soft-light' },
    day: undefined,
    dusk: { color: '#ff7a3c', alpha: 0.42, mode: 'soft-light' },
    night: { color: '#1d2a5a', alpha: 0.36, mode: 'multiply' },
};
// Draws over the finished scene, in scene units (the canvas is already scaled). t is the frame time in ms.
export function ambience(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    at: Date,
    t: number,
    moving: boolean,
) {
    const tint = tints[phase(at.getHours())];
    if (tint) {
        ctx.save();
        ctx.globalCompositeOperation = tint.mode;
        ctx.globalAlpha = tint.alpha;
        ctx.fillStyle = tint.color;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    }
    const kind = weather(at);
    if (!moving || kind === 'clear') return;
    ctx.save();
    const n = kind === 'rain' ? 90 : kind === 'snow' ? 60 : 28;
    for (let i = 0; i < n; i++) {
        // R2 low-discrepancy sequence: two independent coordinates, so the particles do not line up in streaks.
        const a = (0.5 + i * 0.7548776662) % 1,
            b = (0.5 + i * 0.569840291) % 1;
        if (kind === 'rain') {
            const y = ((b * h + t * 0.32) % (h + 12)) - 12,
                x = ((a * (w + 40) - y * 0.25 + w) % (w + 40)) - 20;
            ctx.globalAlpha = 0.42;
            ctx.fillStyle = '#d8e6f2';
            ctx.fillRect(Math.round(x), Math.round(y), 1, 4);
        } else if (kind === 'snow') {
            const y = ((b * h + t * 0.025 * (1 + a)) % (h + 4)) - 4,
                x = (a * w + Math.sin(t * 0.0012 + i) * 6 + w) % w;
            ctx.globalAlpha = 0.85;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(Math.round(x), Math.round(y), a < 0.3 ? 2 : 1, a < 0.3 ? 2 : 1);
        } else {
            const y = ((b * h + t * 0.03) % (h + 4)) - 4,
                x = (a * w + t * 0.012 + Math.sin(t * 0.002 + i) * 10 + w) % w;
            ctx.globalAlpha = 0.8;
            ctx.fillStyle = i % 2 ? '#f6b8c8' : '#ffd6e0';
            ctx.fillRect(Math.round(x), Math.round(y), 2, 1);
        }
    }
    ctx.restore();
}
