import type { Island, Snapshot } from './types';
import type { TurnRow } from './history';
import { current, done } from './tasks';
import { verifyOk } from './verify';
import { outfits, type ModelLists } from './island-art';
import { MessageError, msg } from './i18n';

// F2 生活幣 v1, zero tokens. Coins are derived on demand from the task records, the turn history and the event logs,
// like the work chronicle: nothing earned is stored, so there is nothing to rebuild. life.json keeps only what was
// spent and what it bought (purchases, affinity, decor placements) and announcements kept for a later group chat.
// Coins never appear in the stats, the task board or a report, and none of this goes into a prompt.
export type Reason = 'assignment' | 'deliverables' | 'verify' | 'files';
export const reasons: Reason[] = ['assignment', 'deliverables', 'verify', 'files'];
export const coinRules = { assignment: 10, deliverables: 5, verify: 5, files: 1, filesPerDay: 20 } as const;
export interface Entry {
    key: string;
    reason: Reason;
    amount: number;
    island: string;
    at: number;
}
type Source = Pick<Snapshot, 'state' | 'logs'>;
const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const nextDay = (day: number) => {
    const d = new Date(day);
    d.setDate(d.getDate() + 1);
    return d.getTime();
};
const byTime = <T extends { at: number }>(a: T, b: T) => a.at - b.at;

export function earnings(s: Source, rows: TurnRow[]): Entry[] {
    const out: Entry[] = [],
        threads = new Map(s.state.threads.map(t => [t.id, t]));
    const islandOf = (thread: string, fallback: string) => threads.get(thread)?.island ?? fallback;
    for (const t of s.state.tasks) {
        // Each assignment once, at its first completed attempt whose verification passed (or that had none).
        for (const a of t.assignments) {
            const first = a.attempts
                .filter(x => x.status === 'completed' && x.endedAt != null && verifyOk(x.verify))
                .sort((x, y) => x.endedAt! - y.endedAt!)[0];
            if (first)
                out.push({
                    key: 'assignment:' + a.id,
                    reason: 'assignment',
                    amount: coinRules.assignment,
                    island: islandOf(first.thread, a.island),
                    at: first.endedAt!,
                });
        }
        // Task close with its deliverables complete: every assignment done on a completed attempt (deliverables found
        // at turn end; a 'missing' one passed by hand does not count) and at least one deliverable declared.
        // Credited to the island whose assignment finished last.
        const ends = t.assignments.map(a => ({ a, r: current(a) }));
        if (
            t.phase === 'active' &&
            ends.length &&
            t.assignments.some(a => a.deliverables.length) &&
            ends.every(
                ({ a, r }) => done(a) && r?.status === 'completed' && r.endedAt != null && verifyOk(r.verify),
            )
        ) {
            const last = ends.reduce((x, y) => (y.r!.endedAt! > x.r!.endedAt! ? y : x));
            out.push({
                key: 'deliverables:' + t.id,
                reason: 'deliverables',
                amount: coinRules.deliverables,
                island: islandOf(last.r!.thread, last.a.island),
                at: last.r!.endedAt!,
            });
        }
    }
    // A passed verification counts once per turn, so pressing Verify again on the same work earns nothing more.
    const changed = new Set<string>(),
        verified = new Set<string>();
    for (const th of s.state.threads)
        for (const e of s.logs[th.id] ?? []) {
            if (e.kind === 'tool.started' && e.data?.type === 'fileChange' && e.turnId)
                changed.add(th.id + ':' + e.turnId);
            if (e.kind !== 'verify' || e.data?.status !== 'passed') continue;
            const key = 'verify:' + th.id + ':' + (e.turnId ?? '');
            if (!verified.has(key)) {
                verified.add(key);
                out.push({ key, reason: 'verify', amount: coinRules.verify, island: th.island, at: e.at });
            }
        }
    // Completed turns that changed files: +1 each, at most 20 a local day across all islands.
    const perDay = new Map<number, number>();
    for (const r of rows
        .filter(r => r.status === 'completed' && r.endedAt != null && changed.has(r.thread + ':' + r.turn))
        .sort((a, b) => a.endedAt! - b.endedAt!)) {
        const d = dayStart(r.endedAt!),
            n = perDay.get(d) ?? 0;
        if (n >= coinRules.filesPerDay) continue;
        perDay.set(d, n + 1);
        out.push({
            key: 'files:' + r.thread + ':' + r.turn,
            reason: 'files',
            amount: coinRules.files,
            island: r.island,
            at: r.endedAt!,
        });
    }
    return out.sort(byTime);
}
export const total = (xs: Pick<Entry, 'amount'>[]) => xs.reduce((n, e) => n + e.amount, 0);
// May be negative when work behind earlier coins was deleted; spending needs a balance at least the price.
export const balance = (earned: number, spent: number) => earned - spent;
export const spent = (d: Pick<LifeData, 'purchases'>) => d.purchases.reduce((n, p) => n + p.price, 0);
export const weekStart = (now: number) => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
};
// This week's coins (from Monday 00:00 local) by reason and by island.
export function week(xs: Entry[], now: number) {
    const from = weekStart(now),
        rows = xs.filter(e => e.at >= from && e.at <= now),
        islands = new Map<string, number>();
    for (const e of rows) islands.set(e.island, (islands.get(e.island) ?? 0) + e.amount);
    return {
        from,
        total: total(rows),
        reasons: reasons
            .map(reason => {
                const r = rows.filter(e => e.reason === reason);
                return { reason, n: r.length, coins: total(r) };
            })
            .filter(r => r.n),
        islands: [...islands].map(([island, coins]) => ({ island, coins })).sort((a, b) => b.coins - a.coins),
    };
}

export const achievementIds = [
    'firstAssignment',
    'firstVerify',
    'firstRelay',
    'nightOwl',
    'tenInADay',
    'weekStreak',
    'hundredTurns',
] as const;
export type AchievementId = (typeof achievementIds)[number];
export interface Achievement {
    id: AchievementId;
    at: number;
    island?: string;
}
export function achievements(s: Source, rows: TurnRow[], xs = earnings(s, rows)): Achievement[] {
    const out: Achievement[] = [],
        reach = (id: AchievementId, x?: { at: number; island?: string }) => {
            if (x) out.push({ id, at: x.at, ...(x.island ? { island: x.island } : {}) });
        };
    const assignments = xs.filter(e => e.reason === 'assignment');
    reach('firstAssignment', assignments[0]);
    reach(
        'firstVerify',
        xs.find(e => e.reason === 'verify'),
    );
    const relayed = new Set(s.state.threads.filter(t => t.relayFrom).map(t => t.id));
    const turns = rows
        .filter(r => r.status === 'completed' && r.endedAt != null)
        .map(r => ({ at: r.endedAt!, island: r.island, thread: r.thread }))
        .sort(byTime);
    reach(
        'firstRelay',
        turns.find(r => relayed.has(r.thread)),
    );
    // 深夜：a turn completed between 00:00 and 05:00 local time.
    reach(
        'nightOwl',
        turns.find(r => new Date(r.at).getHours() < 5),
    );
    const perDay = new Map<number, number>();
    reach(
        'tenInADay',
        assignments.find(e => {
            const d = dayStart(e.at),
                n = (perDay.get(d) ?? 0) + 1;
            perDay.set(d, n);
            return n === 10;
        }),
    );
    // Seven local days in a row, each with a newly completed assignment and no attempt that failed or missed deliverables.
    const bad = new Set(
        s.state.tasks.flatMap(t =>
            t.assignments.flatMap(a =>
                a.attempts
                    .filter(x => (x.status === 'failed' || x.status === 'missing') && x.endedAt != null)
                    .map(x => dayStart(x.endedAt!)),
            ),
        ),
    );
    const days = new Map<number, Entry>();
    for (const e of assignments) {
        const d = dayStart(e.at);
        if (!days.has(d) && !bad.has(d)) days.set(d, e);
    }
    let run = 0,
        prev = 0;
    reach(
        'weekStreak',
        [...days].find(([d]) => {
            run = prev && nextDay(prev) === d ? run + 1 : 1;
            prev = d;
            return run === 7;
        })?.[1],
    );
    reach('hundredTurns', turns[99]);
    return out.sort(byTime);
}
// An achievement already announced stays reached, even if the work behind it was later deleted.
export function reached(computed: Achievement[], d: Pick<LifeData, 'announcements'>) {
    const out = new Map(computed.map(a => [a.id, a]));
    for (const n of d.announcements)
        if (n.kind === 'achievement' && !out.has(n.achievement))
            out.set(n.achievement, {
                id: n.achievement,
                at: n.at,
                ...(n.island ? { island: n.island } : {}),
            });
    return out;
}

export const shop = [
    { id: 'tea', kind: 'gift', price: 10, affinity: 1 },
    { id: 'riceBall', kind: 'gift', price: 15, affinity: 1 },
    { id: 'carrot', kind: 'gift', price: 20, affinity: 2 },
    { id: 'flower', kind: 'gift', price: 25, affinity: 3 },
    { id: 'books', kind: 'decor', price: 30 },
    { id: 'flowerPot', kind: 'decor', price: 40 },
    { id: 'teaTable', kind: 'decor', price: 50 },
    { id: 'bench', kind: 'decor', price: 60 },
    { id: 'campfire', kind: 'decor', price: 70 },
    { id: 'telescope', kind: 'decor', price: 80 },
] as const;
export type Item = (typeof shop)[number];
export type ItemId = Item['id'];
export type GiftId = Extract<Item, { kind: 'gift' }>['id'];
export type DecorId = Extract<Item, { kind: 'decor' }>['id'];
export const roomSlots = ['room-left', 'room-right'] as const;
export type RoomSlot = (typeof roomSlots)[number];
export const isRoomSlot = (value: unknown): value is RoomSlot => roomSlots.some(slot => slot === value);
export const item = (id: unknown) => shop.find(i => i.id === id);
// The Codex chat prop sheet piece (manifest.daily) that pictures each decor item, for the island drawing.
export const decorPiece = {
    books: 'books',
    flowerPot: 'pot-bloom',
    teaTable: 'teatable',
    bench: 'bench',
    campfire: 'fire-1',
    telescope: 'telescope',
} as const satisfies Record<DecorId, string>;

export interface Purchase {
    id: string;
    item: ItemId;
    price: number;
    at: number;
    character?: string;
    island?: string;
}
// A decor item set on an island. Only the placement is stored; where on the island it stands is up to the drawing.
export interface Placement {
    item: DecorId;
    island: string;
    at: number;
    // Projected only in the island index, never part of life.json or the purchase price.
    room?: RoomSlot;
}
// Structured, text-free records for a later group chat. No model call makes or reads them here.
export type Announcement =
    | { id: string; at: number; kind: 'gift'; item: GiftId; character: string; island?: string }
    | { id: string; at: number; kind: 'achievement'; achievement: AchievementId; island?: string };
export interface LifeData {
    purchases: Purchase[];
    affinity: Record<string, number>;
    placements: Placement[];
    announcements: Announcement[];
}
export interface LifeAPI {
    read(): Promise<LifeData>;
    buy(item: ItemId, target: string): Promise<LifeData>;
}
export const emptyLife = (): LifeData => ({ purchases: [], affinity: {}, placements: [], announcements: [] });
// Old saves can have a receipt but no display placement, or the reverse. Show either as
// owned, but don't mint a receipt for a legacy display-only object or change the ledger.
export function ownedDecor(life: LifeData): Placement[] {
    const placements = [...life.placements];
    const known = new Set(placements.map(p => p.item + ':' + p.island));
    for (const { item: id, island, character, at } of life.purchases) {
        const piece = item(id);
        if (!island || character || piece?.kind !== 'decor') continue;
        const key = id + ':' + island;
        if (!known.has(key)) placements.push({ item: piece.id, island, at });
        known.add(key);
    }
    return placements;
}
export const announcementCap = 500;
// Small hearts on the 生活 page: one per 3 points of affinity, at most 5.
export const hearts = (points: number) => Math.min(5, Math.floor(Math.max(0, points) / 3));

// The character each island shows now (the same outfit the chat and the islands draw), one row per island.
export const lifeCharacters = (islands: Island[], models?: ModelLists) =>
    outfits(islands, models).map(o => ({
        island: o.island.id,
        name: o.island.name,
        character: o.character.key,
    }));

// Adds an announcement for each reached achievement not announced yet. Returns the same object when nothing changed.
export function withAchievements(d: LifeData, xs: Achievement[], id: () => string): LifeData {
    const known = new Set(d.announcements.flatMap(n => (n.kind === 'achievement' ? [n.achievement] : [])));
    const fresh = xs.filter(a => !known.has(a.id));
    if (!fresh.length) return d;
    return {
        ...d,
        announcements: [
            ...d.announcements,
            ...fresh.map(a => ({
                id: id(),
                at: a.at,
                kind: 'achievement' as const,
                achievement: a.id,
                ...(a.island ? { island: a.island } : {}),
            })),
        ]
            .sort(byTime)
            .slice(-announcementCap),
    };
}
// Gift: target is a character shown on one of the islands now; affinity rises. Decor: target is an island id; the
// item is placed there, once per island. Throws when the item, the target or the balance does not allow it.
export function purchase(
    d: LifeData,
    id: unknown,
    target: unknown,
    ctx: { balance: number; islands: Island[]; models?: ModelLists; now: number; id: string },
): LifeData {
    const it = item(id),
        fail = (code: 'life.invalid' | 'life.notEnough' | 'life.alreadyPlaced') => {
            throw new MessageError(msg(code));
        };
    if (!it || typeof target !== 'string') return fail('life.invalid');
    const shown = lifeCharacters(ctx.islands, ctx.models),
        at = ctx.now;
    if (it.kind === 'gift') {
        const on = shown.find(c => c.character === target);
        if (!on) return fail('life.invalid');
        if (ctx.balance < it.price) return fail('life.notEnough');
        return {
            ...d,
            purchases: [
                ...d.purchases,
                { id: ctx.id, item: it.id, price: it.price, at, character: target, island: on.island },
            ],
            affinity: { ...d.affinity, [target]: (d.affinity[target] ?? 0) + it.affinity },
            announcements: [
                ...d.announcements,
                { id: ctx.id, at, kind: 'gift' as const, item: it.id, character: target, island: on.island },
            ].slice(-announcementCap),
        };
    }
    if (!ctx.islands.some(i => i.id === target)) return fail('life.invalid');
    // An item on loan to the park still belongs to the island that paid for it. Respect older placements
    // without a matching purchase too, but never charge a second time if the projection is missing.
    const here = (p: Purchase | Placement) => p.item === it.id && p.island === target;
    if (d.placements.some(here) || d.purchases.some(here)) return fail('life.alreadyPlaced');
    if (ctx.balance < it.price) return fail('life.notEnough');
    return {
        ...d,
        purchases: [...d.purchases, { id: ctx.id, item: it.id, price: it.price, at, island: target }],
        placements: [...d.placements, { item: it.id, island: target, at }],
    };
}

// Reads whatever life.json holds and keeps only well-formed records.
const key = (v: unknown, max = 80): v is string =>
    typeof v === 'string' && !!v && v.length <= max && !v.includes('\0');
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown) => (Array.isArray(v) ? v.filter(record) : []);
export function cleanLife(v: unknown): LifeData {
    if (!record(v)) return emptyLife();
    const purchases = list(v.purchases)
        .filter(
            p =>
                key(p.id) &&
                item(p.item) &&
                Number.isSafeInteger(p.price) &&
                (p.price as number) >= 0 &&
                time(p.at) &&
                (p.character === undefined || key(p.character)) &&
                (p.island === undefined || key(p.island)),
        )
        .map(
            p =>
                ({
                    id: p.id,
                    item: p.item,
                    price: p.price,
                    at: p.at,
                    ...(p.character !== undefined ? { character: p.character } : {}),
                    ...(p.island !== undefined ? { island: p.island } : {}),
                }) as Purchase,
        );
    const affinity = Object.fromEntries(
        Object.entries(record(v.affinity) ? v.affinity : {}).filter(
            (e): e is [string, number] => key(e[0]) && Number.isSafeInteger(e[1]) && (e[1] as number) > 0,
        ),
    );
    const placements = list(v.placements)
        .filter(p => item(p.item)?.kind === 'decor' && key(p.island) && time(p.at))
        .map(p => ({ item: p.item, island: p.island, at: p.at }) as Placement);
    const announcements = list(v.announcements)
        .filter(
            n =>
                key(n.id) &&
                time(n.at) &&
                (n.island === undefined || key(n.island)) &&
                (n.kind === 'gift'
                    ? item(n.item)?.kind === 'gift' && key(n.character)
                    : n.kind === 'achievement' && achievementIds.includes(n.achievement as AchievementId)),
        )
        .map(
            n =>
                ({
                    id: n.id,
                    at: n.at,
                    kind: n.kind,
                    ...(n.kind === 'gift'
                        ? { item: n.item, character: n.character }
                        : { achievement: n.achievement }),
                    ...(n.island !== undefined ? { island: n.island } : {}),
                }) as Announcement,
        )
        .slice(-announcementCap);
    return { purchases, affinity, placements, announcements };
}
