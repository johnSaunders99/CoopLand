import { inboxNow } from '../../shared/task-result';
import type { Snapshot, Thread, State } from '../../shared/types';
import { rooms, roomFor, helperFigure, delegatedFigure, turnFigure } from '../../shared/island-art';
import { t } from '../../shared/i18n';
import { townDay } from '../../shared/festivals';
import { workers, type WorkItem } from '../../shared/work';
import { workTitle } from '../../shared/work-title';
import { pier, projectScene, transitions, type Pose } from './model';
import { weights } from './habits';
import { roomDecor } from './room-decor';
import {
    restSpots,
    roomCapacity,
    samplePath,
    separationFor,
    stepWanderer,
    type Point as GeoPoint,
    type RestAnim,
    type WanderState,
} from './wander';

export type Phase = 'enter' | 'work' | 'leave';
type Point = number[];
type Slot = { seat: number; since: number; serial: number };
type Walk = { from: Point; to: Point; path?: GeoPoint[]; start: number; end: number };
export interface Figure {
    key: string;
    id: string;
    kind: 'main' | 'sub' | 'machine' | 'guest' | 'resident';
    skin: string;
    seat: number;
    phase: Phase;
    anim: string;
    x: number;
    y: number;
    frame: number;
    sign: string;
    flip: boolean;
    since: number;
    period: number;
    next: number;
    walk?: Walk;
    thread?: Thread;
    job?: WorkItem;
    label: string;
}
export interface RoomMemory {
    opened: number;
    greeting?: boolean;
    retired: Record<string, number>;
    seats: Record<string, Slot>;
    wander?: Record<string, WanderState>;
    serial: number;
    seed: number;
    leisure?: { at: number; end: number; anim: string };
    working?: string;
    rest?: { skin: string; since: number };
    observed?: number;
    prev?: State;
    reports: Record<string, number>;
    reduce: boolean;
    poke?: { key: string; at: number };
    firstSeen?: ReadonlyMap<string, number>;
    // F1 life island: the group chat members seated in the shared lounge, in seat order.
    life?: { island: string; anim: string; id?: string; character?: string; name?: string }[];
}
export function newRoom(id: string, now: number, reduce = false): RoomMemory {
    let seed = 2166136261;
    for (const ch of id) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
    return {
        opened: now,
        retired: {},
        seats: {},
        wander: {},
        serial: 0,
        seed: seed >>> 0,
        reports: {},
        reduce,
    };
}
const travel = (a: Point, b: Point) => Math.ceil(25 * Math.hypot(a[0] - b[0], a[1] - b[1]));
const position = (w: Walk, now: number) => {
    const k = Math.min(1, Math.max(0, (now - w.start) / Math.max(1, w.end - w.start)));
    return w.from.map((x, i) => Math.round(x + (w.to[i] - x) * k));
};
export function sampleFigure(f: Figure, now: number) {
    let x = f.x,
        y = f.y,
        flip = f.flip;
    if (f.walk) {
        if (f.walk.path?.length) {
            const sampled = samplePath(f.walk.path, f.walk.start, f.walk.end, now, f.flip);
            x = sampled.x;
            y = sampled.y;
            flip = sampled.flip;
        } else {
            const p = position(f.walk, now);
            x = p[0];
            y = p[1];
        }
    }
    return {
        x,
        y,
        flip,
        frame: f.period === Infinity ? 0 : Math.floor(Math.max(0, now - f.since) / f.period) % 2,
    };
}
const stride = (from: Point, to: Point, start: number): Walk => ({
    from,
    to,
    start,
    end: start + travel(from, to),
});
const isRestAnim = (a: string): a is RestAnim =>
    a === 'idle' || a === 'tea' || a === 'read' || a === 'stretch';
function leisure(m: RoomMemory, now: number, character: string) {
    const random = () => {
        m.seed = (Math.imul(m.seed, 1664525) + 1013904223) >>> 0;
        return m.seed / 4294967296;
    };
    if (!m.leisure || now >= m.leisure.end) {
        // Measure between starts, rather than adding the duration to each interval.
        // A suspended window starts a fresh interval instead of replaying missed leisure.
        const base = m.leisure && now - m.leisure.at < 20000 ? m.leisure.at : now;
        // 1.5.0: the same taste table as the island map (habits.ts), limited to the three room pastimes.
        const at = base + 20000 + Math.floor(random() * 20001),
            w = weights(character, new Date(at)),
            kinds = ['tea', 'read', 'stretch'] as const;
        const total = kinds.reduce((sum, k) => sum + w[k], 0);
        let r = random() * (total || kinds.length),
            anim: string = kinds[0];
        for (const k of kinds) {
            const n = total ? w[k] : 1;
            if (n <= 0) continue;
            anim = k;
            r -= n;
            if (r < 0) break;
        }
        m.leisure = { at, end: at + 4000 + Math.floor(random() * 2001), anim };
    }
    return m.leisure;
}
export function roomScene(s: Snapshot, id: string, now: number, previous: RoomMemory) {
    const prevWander = previous.wander ?? {};
    const nextWander: Record<string, WanderState> = {};
    const memory: RoomMemory = {
        ...previous,
        seats: {},
        wander: nextWander,
        retired: Object.fromEntries(Object.entries(previous.retired).filter(([, until]) => until > now)),
        reports: { ...previous.reports },
        prev: s.state,
    };
    const rand = () => {
        memory.seed = (Math.imul(memory.seed, 1664525) + 1013904223) >>> 0;
        return memory.seed / 4294967296;
    };
    const projected = projectScene(
        s,
        now,
        memory.opened,
        memory.firstSeen ?? new Map(Object.entries(s.islandFirstSeen ?? {})),
    );
    const actor = projected.actors.find(a => a.island.id === id),
        lounge = id === pier;
    // Verification and the first busy index can arrive before the next log row.
    // Keep the desk (and its click target) reserved even during this gap.
    if (actor && actor.pose.rank > 3 && (s.verifyingThreads?.length || s.busyThreads?.length)) {
        const local = s.state.threads.filter(th => th.island === id && !th.archivedAt);
        const verifying = local.find(th => s.verifyingThreads?.includes(th.id));
        const thread = verifying ?? local.find(th => s.busyThreads?.includes(th.id));
        if (thread) {
            actor.pose = {
                ...actor.pose,
                rank: 3,
                sign: '…',
                anim: verifying ? 'test' : 'think',
                thread,
                label: t(s.settings.language, verifying ? 'verify.verifying' : 'work.running'),
            };
            actor.character = turnFigure(actor.island, thread.options.model, s.models[id]) ?? actor.character;
        }
    }
    const room = actor ? roomFor(actor.island, actor.terrain.key) : rooms.find(r => r.key === 'shared')!;
    const furniture = actor ? (s.placements ?? []).filter(p => p.island === id && p.room) : [];
    const figures: Figure[] = [],
        reduce = memory.reduce;
    let next = projected.next,
        overflow = 0;
    const add = (f: Figure) => {
        const poke = memory.poke;
        if (
            poke?.key === f.key &&
            !(f.kind === 'main' && actor && actor.pose.rank < 6) &&
            (!f.job || f.job.status === 'running') &&
            now < poke.at + (f.kind === 'machine' ? 1000 : 800)
        ) {
            f.since = poke.at;
            f.period = f.kind === 'machine' ? 105 : 300;
            f.next = Math.min(f.next, poke.at + (f.kind === 'machine' ? 1000 : 800));
            if (f.kind !== 'machine') {
                const here = sampleFigure(f, now);
                f.x = here.x;
                f.y = here.y;
                f.walk = undefined;
                f.anim = 'poke';
                f.sign = '♥';
            }
        }
        if (reduce) f.period = Infinity;
        Object.assign(f, sampleFigure(f, now));
        figures.push(f);
        next = Math.min(next, f.next);
    };
    const base = (
        key: string,
        kind: Figure['kind'],
        skin: string,
        pos: Point,
        seat: number,
        anim: string,
    ): Figure => ({
        key,
        id: key,
        kind,
        skin,
        x: pos[0],
        y: pos[1],
        seat,
        anim,
        phase: 'work',
        frame: 0,
        sign: '',
        flip: false,
        since: memory.opened,
        period: 450,
        next: Infinity,
        label: '',
    });
    const walk = (f: Figure, w: Walk, phase: Phase) =>
        Object.assign(f, {
            walk: w,
            anim: 'walk',
            since: w.start,
            next: w.end,
            phase,
            flip: w.to[0] > w.from[0],
            period: 250,
        });
    const applyWander = (f: Figure, w: WanderState) => {
        f.flip = w.flip;
        if (w.mode === 'walk' && w.path?.length) {
            f.walk = {
                from: [...w.path[0]],
                to: [...w.path[w.path.length - 1]],
                path: w.path,
                start: w.start,
                end: w.end,
            };
            f.anim = 'walk';
            f.since = w.start;
            f.period = 250;
            f.next = w.end;
        } else {
            f.x = w.pos[0];
            f.y = w.pos[1];
            f.walk = undefined;
            f.anim = w.restAnim;
            f.since = w.start;
            f.period = w.restAnim === 'idle' ? Infinity : 900;
            f.next = w.end;
        }
    };

    if (lounge) {
        if (previous.prev && previous.prev !== s.state)
            for (const r of transitions(previous.prev, s.state))
                if (r.kind === 'report' && r.to === pier) memory.reports[r.from] = now;
        const cap = roomCapacity(room);
        const ordered = [...projected.actors].sort(
            (a, b) => Number(!previous.seats[a.island.id]) - Number(!previous.seats[b.island.id]),
        );
        const idleGuests = ordered.filter(
            a => memory.reports[a.island.id] == null && ['idle', 'sleep'].includes(a.pose.anim),
        );
        const spots = restSpots(room, idleGuests.length),
            minSep = separationFor(room, idleGuests.length);
        const staticReserved: GeoPoint[] = [];
        let hasDelivery = false;

        // The delivery table is separate from resting places: a full lounge can still receive a report.
        for (const a of ordered) {
            const key = a.island.id,
                at = memory.reports[key];
            if (at == null) continue;
            const enter = stride(room.door, room.main, at),
                delivery = reduce ? at : enter.end,
                leave = stride(room.main, room.door, delivery + 1200);
            const f = base(key, 'guest', a.character.key, room.main, -1, 'deliver');
            f.label = a.island.name;
            f.thread = a.pose.thread;
            f.since = delivery;
            if (!reduce && now < enter.end) walk(f, enter, 'enter');
            else if (now < delivery + 1200) f.next = delivery + 1200;
            else if (!reduce && now < leave.end) walk(f, leave, 'leave');
            else delete memory.reports[key];
            if (memory.reports[key] != null) {
                hasDelivery = true;
                add(f);
            }
        }
        if (hasDelivery) staticReserved.push([room.main[0], room.main[1]]);

        const occupiedMap = new Map<string, GeoPoint>();
        for (const a of idleGuests) {
            const prevPos = prevWander[a.island.id]?.pos;
            if (prevPos) occupiedMap.set(a.island.id, prevPos);
        }
        const reservedFor = (self: string): GeoPoint[] => [
            ...staticReserved,
            ...[...occupiedMap.entries()].filter(([k]) => k !== self).map(([, p]) => p),
        ];

        const used = new Set<number>();
        for (const a of ordered) {
            const key = a.island.id;
            if (memory.reports[key] != null) continue;
            if (!['idle', 'sleep'].includes(a.pose.anim)) continue;
            const prevSeat = previous.seats[key]?.seat;
            let seat =
                prevSeat != null && prevSeat >= 0 && prevSeat < cap && !used.has(prevSeat) ? prevSeat : -1;
            if (seat < 0) {
                for (let i = 0; i < cap; i++) {
                    if (!used.has(i)) {
                        seat = i;
                        break;
                    }
                }
            }
            if (seat < 0) {
                overflow++;
                continue;
            }
            used.add(seat);
            memory.seats[key] = { seat, since: previous.seats[key]?.since ?? now, serial: 0 };
            const preferred = spots[seat] ?? spots[seat % spots.length];
            const sleeping = a.pose.anim === 'sleep';
            if (sleeping) {
                const pos = prevWander[key]?.pos ?? [preferred[0], preferred[1]];
                nextWander[key] = {
                    pos: [pos[0], pos[1]],
                    start: now,
                    end: Infinity,
                    mode: 'rest',
                    restAnim: 'idle',
                    flip: prevWander[key]?.flip ?? false,
                };
                occupiedMap.set(key, nextWander[key].pos);
                const f = base(key, 'guest', a.character.key, nextWander[key].pos, seat, 'sleep');
                f.period = 900;
                f.label = a.island.name;
                f.thread = a.pose.thread;
                add(f);
            } else {
                const w = stepWanderer({
                    prev: prevWander[key],
                    room,
                    character: a.character.key,
                    now,
                    spots,
                    reserved: reservedFor(key),
                    minSep,
                    rand,
                    initialAnim: seat % 2 ? 'read' : 'tea',
                    preferredStart: preferred,
                    reduce,
                });
                nextWander[key] = w;
                occupiedMap.set(key, w.pos);
                const f = base(key, 'guest', a.character.key, w.pos, seat, w.restAnim);
                f.label = a.island.name;
                f.thread = a.pose.thread;
                applyWander(f, w);
                add(f);
            }
        }
    } else if (memory.life) {
        const cap = roomCapacity(room);
        const valid = memory.life.filter(m => projected.actors.some(x => x.island.id === m.island));
        const spots = restSpots(room, valid.length),
            minSep = separationFor(room, valid.length);
        const occupiedMap = new Map<string, GeoPoint>();
        for (const m of valid) {
            const key = m.id ?? m.island;
            const prevPos = prevWander[key]?.pos;
            if (prevPos) occupiedMap.set(key, prevPos);
        }
        const reservedFor = (self: string): GeoPoint[] =>
            [...occupiedMap.entries()].filter(([k]) => k !== self).map(([, p]) => p);

        memory.life.forEach((m, seat) => {
            const a = projected.actors.find(x => x.island.id === m.island);
            if (!a) return;
            if (seat >= cap) {
                overflow++;
                return;
            }
            const key = m.id ?? m.island,
                skin = m.character ?? a.character.key,
                preferred = spots[seat] ?? spots[seat % spots.length];
            const still = m.anim === 'think' || m.anim === 'sleep';
            if (still) {
                const pos = prevWander[key]?.pos ?? [preferred[0], preferred[1]];
                nextWander[key] = {
                    pos: [pos[0], pos[1]],
                    start: now,
                    end: Infinity,
                    mode: 'rest',
                    restAnim: 'idle',
                    flip: prevWander[key]?.flip ?? false,
                };
                occupiedMap.set(key, nextWander[key].pos);
                const f = base(key, 'guest', skin, nextWander[key].pos, seat, m.anim);
                f.period = 900;
                f.label = m.name ?? a.island.name;
                add(f);
            } else {
                const w = stepWanderer({
                    prev: prevWander[key],
                    room,
                    character: skin,
                    now,
                    spots,
                    reserved: reservedFor(key),
                    minSep,
                    rand,
                    initialAnim: isRestAnim(m.anim) ? m.anim : seat % 2 ? 'read' : 'tea',
                    preferredStart: preferred,
                    reduce,
                });
                nextWander[key] = w;
                occupiedMap.set(key, w.pos);
                const f = base(key, 'guest', skin, w.pos, seat, w.restAnim);
                f.label = m.name ?? a.island.name;
                applyWander(f, w);
                add(f);
            }
        });
    } else if (actor) {
        const p: Pose = actor.pose,
            main = base('main', 'main', actor.character.key, room.main, -1, p.anim);
        main.thread = p.thread;
        main.label = p.label;
        main.sign = p.sign;
        const isIdle = p.rank === 6 && p.anim === 'idle' && !p.sign;
        // A short, local wind-down at the desk. A new job immediately reclaims it.
        // Never resume a stale transition on waking or switch it to a different resident.
        const last = previous.observed ?? now;
        const continuous = now >= last && now - last <= 5000 && townDay(last) === townDay(now);
        memory.observed = now;
        memory.working = p.rank === 3 || p.anim === 'cheer' ? main.skin : undefined;
        if (!isIdle || !continuous || memory.rest?.skin !== main.skin) memory.rest = undefined;
        if (isIdle && previous.working === main.skin && continuous)
            memory.rest = { skin: main.skin, since: now };
        if (memory.rest && now >= memory.rest.since + 5000) memory.rest = undefined;
        memory.greeting = !previous.prev ? isIdle : previous.greeting && isIdle;

        const rows = s.state.threads
            .filter(t => t.island === id)
            .flatMap(thread => {
                const w = workers(s, thread, now);
                return [...w.agents, ...w.commands, ...w.departures].map(job => ({
                    job,
                    thread,
                    key: JSON.stringify([thread.id, job.turnId, job.id]),
                }));
            })
            .filter(({ job: w }) => w.status === 'running' || (w.endedAt != null && now - w.endedAt < 10000));
        rows.sort(
            (a, b) =>
                Number(!previous.seats[a.key]) - Number(!previous.seats[b.key]) ||
                a.job.startedAt - b.job.startedAt ||
                a.key.localeCompare(b.key),
        );
        const occupied = { sub: new Set<number>(), machine: new Set<number>() };
        const workPoints: GeoPoint[] = [],
            workingSkins = new Set<string>();
        let highfive = false;

        for (const { job: w, thread, key } of rows) {
            const machine = w.type === 'command',
                kind = machine ? 'machine' : 'sub',
                points = machine ? room.machines : room.subs,
                end = w.endedAt;
            if (memory.retired[key]) {
                if (w.status === 'running') delete memory.retired[key];
                else continue;
            }
            if (end != null && (machine ? now >= end + 2000 : reduce)) {
                memory.retired[key] = end + 10000;
                continue;
            }
            const old = previous.seats[key],
                seat =
                    old?.seat != null && old.seat < points.length && !occupied[kind].has(old.seat)
                        ? old.seat
                        : points.findIndex((_, i) => !occupied[kind].has(i));
            if (seat < 0) {
                if (!machine && w.status === 'running') overflow++;
                continue;
            }
            const slot = old ?? {
                    seat,
                    since: end == null ? now : Math.min(w.startedAt, end),
                    serial: memory.serial,
                },
                pos = points[seat];
            const worker = w.island && projected.actors.find(a => a.island.id === w.island);
            const skin = machine
                ? ['computer', 'engine', 'server', 'boiler'][slot.serial % 4]
                : worker
                  ? (delegatedFigure(worker.island, w.model, s.models) ?? worker.character).key
                  : helperFigure(actor.character, w.model).key;
            const f = base(
                key,
                kind,
                skin,
                pos,
                seat,
                machine ? 'run' : 'action' in w ? String(w.action) : 'think',
            );
            f.id = w.id;
            f.thread = thread;
            f.job = w;
            f.label = workTitle(thread.id, w, s.settings.language);
            f.since = slot.since;
            if (machine) {
                f.period = end == null ? 333 : Infinity;
                if (end != null) {
                    f.phase = 'leave';
                    f.next = end + 2000;
                    if (w.exitCode != null && w.exitCode !== 0) f.sign = '×';
                }
            } else {
                workingSkins.add(skin);
                const enter = stride(room.door, pos, slot.since);
                if (end != null) {
                    const success = w.status === 'completed',
                        from = position(enter, end),
                        leave = stride(from, room.door, end + (success ? 1200 : 1500));
                    if (now >= leave.end) {
                        memory.retired[key] = end + 10000;
                        continue;
                    }
                    if (now >= leave.start) walk(f, leave, 'leave');
                    else {
                        f.x = from[0];
                        f.y = from[1];
                        f.phase = 'leave';
                        f.anim = success ? 'deliver' : 'sad';
                        f.flip = success && room.main[0] > from[0];
                        f.since = end;
                        f.next = leave.start;
                        if (success && p.rank >= 5 && !p.sign) {
                            highfive = true;
                            main.anim = 'highfive';
                            main.since = end;
                            main.period = 450;
                            main.next = Math.min(main.next, leave.start);
                        }
                    }
                } else if (!reduce && now < enter.end) walk(f, enter, 'enter');
            }
            occupied[kind].add(seat);
            memory.seats[key] = { ...slot, seat };
            if (machine && !old) memory.serial++;
            workPoints.push([pos[0], pos[1]]);
            add(f);
        }

        // Island residents: every family sister not currently acting as main or an active subagent lives and wanders here.
        const sisters = actor.residents.filter(
            c => c.key !== actor.character.key && !workingSkins.has(c.key),
        );
        const totalFree = sisters.length + (isIdle ? 1 : 0);
        const spots = restSpots(room, totalFree + workPoints.length);
        const minSep = separationFor(room, totalFree + workPoints.length);
        const occupiedMap = new Map<string, GeoPoint>();
        if (isIdle && prevWander['main']?.pos) occupiedMap.set('main', prevWander['main'].pos);
        for (const sister of sisters) {
            const k = 'resident:' + sister.key;
            if (prevWander[k]?.pos) occupiedMap.set(k, prevWander[k].pos);
        }
        const reservedFor = (self: string): GeoPoint[] => [
            ...workPoints,
            ...[...occupiedMap.entries()].filter(([k]) => k !== self).map(([, p]) => p),
        ];

        if (isIdle && !highfive) {
            const idle = leisure(memory, now, actor.character.key);
            if (memory.rest) {
                const stretch = !reduce && now < memory.rest.since + 1400;
                main.anim = stretch ? 'stretch' : furniture.some(p => p.item === 'books') ? 'read' : 'tea';
                main.since = memory.rest.since;
                main.next = memory.rest.since + (stretch ? 1400 : 5000);
                occupiedMap.set('main', [room.main[0], room.main[1]]);
            } else if (memory.greeting && now < memory.opened + 1500) {
                main.anim = 'wave';
                main.period = 450;
                main.next = memory.opened + 1500;
                occupiedMap.set('main', [room.main[0], room.main[1]]);
            } else if (reduce) {
                main.period = Infinity;
                main.next = idle.at;
                occupiedMap.set('main', [room.main[0], room.main[1]]);
            } else {
                const w = stepWanderer({
                    prev: prevWander['main'],
                    room,
                    character: actor.character.key,
                    now,
                    spots,
                    reserved: reservedFor('main'),
                    minSep,
                    rand,
                    initialAnim: now >= idle.at && now < idle.end ? (idle.anim as RestAnim) : 'idle',
                    preferredStart: [room.main[0], room.main[1]],
                    reduce,
                });
                nextWander['main'] = w;
                occupiedMap.set('main', w.pos);
                applyWander(main, w);
            }
        } else {
            if (!isIdle) memory.leisure = undefined;
            if (p.anim === 'sleep') main.period = 900;
            occupiedMap.set('main', [room.main[0], room.main[1]]);
        }

        const cap = Math.max(roomCapacity(room) - 1, 0);
        sisters.forEach((sister, idx) => {
            if (idx >= cap) {
                overflow++;
                return;
            }
            const key = 'resident:' + sister.key;
            const w = stepWanderer({
                prev: prevWander[key],
                room,
                character: sister.key,
                now,
                spots,
                reserved: reservedFor(key),
                minSep,
                rand,
                reduce,
            });
            nextWander[key] = w;
            occupiedMap.set(key, w.pos);
            const f = base(key, 'resident', sister.key, w.pos, idx, w.restAnim);
            f.id = sister.key;
            f.label = actor.island.name;
            applyWander(f, w);
            add(f);
        });

        add(main);
    }
    return {
        room,
        decor: roomDecor(room.key, furniture),
        actor,
        figures,
        overflow,
        next,
        memory,
        loop: !reduce && figures.some(f => !!f.walk || f.period !== Infinity),
        pending: memory.life ? 0 : inboxNow(s).filter(i => i.kind !== 'delivery').length,
    };
}
export type RoomScene = ReturnType<typeof roomScene>;
