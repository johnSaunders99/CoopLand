import { expect, test } from 'vitest';
import {
    newBook,
    planVisit,
    ride,
    stage,
    stay,
    visitLength,
    type VisitBook,
} from '../../src/renderer/islands/visits';
import { weather } from '../../src/renderer/islands/ambience';
import type { Actor } from '../../src/renderer/islands/model';

// 1.5.0 daily life: cloud-ride visits between idle islands are decoration and must yield to any real state.
const actor = (id: string, pose: Partial<Actor['pose']> = {}) =>
    ({
        island: { id },
        character: { key: id },
        pose: { anim: 'idle', sign: '', rank: 6, label: '', next: Infinity, at: 0, ...pose },
    }) as unknown as Actor;
const noon = new Date(2026, 11, 3, 12).getTime();
const once =
    (seed = 0.5) =>
    () =>
        seed;
test('a visit waits a few minutes, needs two idle islands, and clears their habits', () => {
    const book = newBook(noon, once(0));
    expect(book.next).toBe(noon + 180000);
    const a = actor('a', { flair: { habit: 'tea', start: noon, end: noon + 9000 } }),
        b = actor('b');
    expect(planVisit([a, b], book, noon + 1000)).toBe(noon + 180000);
    expect(book.visit).toBeUndefined();
    // One island working: nobody is free to host, so look again in 30 s.
    const busy = actor('b', { anim: 'type', rank: 3 });
    expect(planVisit([a, busy], book, noon + 180000)).toBe(noon + 210000);
    expect(book.visit).toBeUndefined();
    const at = noon + 210000,
        next = planVisit([a, b], book, at, once(0));
    expect(book.visit).toEqual({ guest: 'a', host: 'b', start: at, end: at + visitLength });
    expect(next).toBe(at + ride);
    expect([a.pose.flair, b.pose.flair]).toEqual([undefined, undefined]);
    expect(stage(book.visit!, at + ride)).toEqual({ part: 'stay', k: 0 });
    expect(stage(book.visit!, at + ride + stay)).toEqual({ part: 'back', k: 0 });
    expect(stage(book.visit!, at + visitLength)).toBeUndefined();
    // 4-8 minutes after it ends before the next one.
    expect(book.next - book.visit!.end).toBeGreaterThanOrEqual(240000);
    expect(book.next - book.visit!.end).toBeLessThanOrEqual(480000);
});
test('a real state ends the visit at once; no visits at night or in the rain', () => {
    const book = newBook(noon, once(0)),
        at = noon + 180000;
    planVisit([actor('a'), actor('b')], book, at, once(0));
    expect(book.visit).toBeDefined();
    planVisit([actor('a'), actor('b', { anim: 'wave', sign: '!', rank: 0 })], book, at + 5000);
    expect(book.visit).toBeUndefined();
    const night = new Date(2026, 11, 4, 2).getTime(),
        late = { next: night };
    planVisit([actor('a'), actor('b')], late, night);
    expect(late).toEqual({ next: night + 30000 });
    let rainy = new Date(2026, 11, 1, 12);
    while (weather(rainy) !== 'rain') rainy = new Date(rainy.getTime() + 864e5);
    const wet: VisitBook = { next: rainy.getTime() };
    planVisit([actor('a'), actor('b')], wet, rainy.getTime());
    expect(wet.visit).toBeUndefined();
    // A long-idle nap (sleep) is not free either.
    const nap: VisitBook = { next: noon };
    planVisit([actor('a', { anim: 'sleep' }), actor('b')], nap, noon);
    expect(nap.visit).toBeUndefined();
});
