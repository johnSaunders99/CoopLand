import { expect, test } from 'vitest';
import { ambience, phase, weather } from '../../src/renderer/islands/ambience';

// 1.5.0 daily life: the time-of-day tint and decorative weather are pure local code, with no model calls.
test('time of day maps to dawn, day, dusk and night', () => {
    expect([4, 5, 7, 8, 16, 17, 18, 19, 23, 0].map(phase)).toEqual([
        'night',
        'dawn',
        'dawn',
        'day',
        'day',
        'dusk',
        'dusk',
        'night',
        'night',
        'night',
    ]);
});

test('weather stays the same all day and keeps snow and petals in season', () => {
    for (let d = 0; d < 400; d++) {
        const morning = new Date(2026, 0, 1 + d, 6),
            night = new Date(2026, 0, 1 + d, 23),
            w = weather(morning),
            m = morning.getMonth();
        expect(weather(night)).toBe(w);
        if (w === 'snow') expect([11, 0, 1]).toContain(m);
        if (w === 'petals') expect([2, 3]).toContain(m);
    }
    expect([weather(new Date(2026, 11, 1, 12)), weather(new Date(2026, 11, 3, 12))]).toEqual([
        'snow',
        'clear',
    ]);
});

function fake() {
    const calls: string[] = [],
        ctx: any = {
            calls,
            save() {},
            restore() {},
            fillRect(x: number, y: number, w: number, h: number) {
                calls.push([ctx.globalCompositeOperation ?? 'source-over', x, y, w, h].join(' '));
            },
        };
    return ctx;
}
test('night darkens the whole scene; particles only move when motion is allowed', () => {
    const day = fake();
    ambience(day, 320, 200, new Date(2026, 11, 3, 12), 1000, true);
    expect(day.calls).toEqual([]);
    const night = fake();
    ambience(night, 320, 200, new Date(2026, 11, 3, 23), 1000, true);
    expect(night.calls).toEqual(['multiply 0 0 320 200']);
    const still = fake();
    ambience(still, 320, 200, new Date(2026, 11, 1, 12), 1000, false);
    expect(still.calls).toEqual([]);
    const snow = fake();
    ambience(snow, 320, 200, new Date(2026, 11, 1, 12), 1000, true);
    expect(snow.calls.length).toBe(60);
});
