// 1.5.0 daily life: two idle islands now and then visit each other. The guest rides a small cloud over, the two
// have tea, and the guest rides home. Decoration only: it starts only while both islands are plainly idle, ends the
// moment either gets a real state, and never uses the airship (relays) or the paper plane (reports).
import { weather } from './ambience';
import { awakeHours } from './habits';
import type { Actor } from './model';

export const ride = 3500,
    stay = 8000,
    visitLength = ride * 2 + stay;
export type Visit = { guest: string; host: string; start: number; end: number };
export type VisitBook = { next: number; visit?: Visit };
export const newBook = (opened: number, random: () => number = Math.random): VisitBook => ({
    next: opened + 180000 + random() * 120000,
});
// Between visits: 4-8 minutes. With nobody free, look again in 30 seconds.
const cooldown = (random: () => number) => 240000 + random() * 240000;
const free = (a: Actor) => a.pose.rank === 6 && a.pose.anim === 'idle' && !a.pose.sign;
export function stage(v: Visit, now: number): { part: 'go' | 'stay' | 'back'; k: number } | undefined {
    const age = now - v.start;
    if (age < 0 || now >= v.end) return;
    if (age < ride) return { part: 'go', k: age / ride };
    if (age < ride + stay) return { part: 'stay', k: (age - ride) / stay };
    return { part: 'back', k: (age - ride - stay) / ride };
}
// Updates the book and returns the next deadline. Clears any habit on both sides while they are together.
export function planVisit(actors: Actor[], book: VisitBook, now: number, random: () => number = Math.random) {
    const at = new Date(now),
        byId = new Map(actors.map(a => [a.island.id, a]));
    let v = book.visit;
    if (v) {
        const guest = byId.get(v.guest),
            host = byId.get(v.host);
        if (now >= v.end || !guest || !host || !free(guest) || !free(host)) {
            book.visit = v = undefined;
            book.next = Math.max(book.next, now + cooldown(random));
        }
    }
    if (!v && now >= book.next) {
        const idle = actors.filter(free);
        if (idle.length >= 2 && awakeHours(at) && weather(at) !== 'rain') {
            const guest = idle[Math.floor(random() * idle.length)],
                others = idle.filter(a => a !== guest),
                host = others[Math.floor(random() * others.length)];
            book.visit = v = {
                guest: guest.island.id,
                host: host.island.id,
                start: now,
                end: now + visitLength,
            };
            book.next = v.end + cooldown(random);
        } else book.next = now + 30000;
    }
    if (v) for (const id of [v.guest, v.host]) byId.get(id)!.pose.flair = undefined;
    if (!v) return book.next;
    const s = stage(v, now)!;
    return s.part === 'go' ? v.start + ride : s.part === 'stay' ? v.start + ride + stay : v.end;
}
