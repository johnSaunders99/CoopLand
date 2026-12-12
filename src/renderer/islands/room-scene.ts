import type { Snapshot, Thread, State } from '../../shared/types';
import { rooms, roomFor, helperFigure } from '../../shared/island-art';
import { workers, type WorkItem } from '../../shared/work';
import { pier, projectScene, transitions, type Pose } from './model';
import { weights } from './habits';

export type Phase = 'enter' | 'work' | 'leave';
type Point = number[];
type Slot = { seat: number; since: number; serial: number };
type Walk = { from: Point; to: Point; start: number; end: number };
export interface Figure {
    key: string;
    id: string;
    kind: 'main' | 'sub' | 'machine' | 'guest';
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
    serial: number;
    seed: number;
    leisure?: { at: number; end: number; anim: string };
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
    return { opened: now, retired: {}, seats: {}, serial: 0, seed: seed >>> 0, reports: {}, reduce };
}
const travel = (a: Point, b: Point) => Math.ceil(25 * Math.hypot(a[0] - b[0], a[1] - b[1]));
const position = (w: Walk, now: number) => {
    const k = Math.min(1, Math.max(0, (now - w.start) / Math.max(1, w.end - w.start)));
    return w.from.map((x, i) => Math.round(x + (w.to[i] - x) * k));
};
export function sampleFigure(f: Figure, now: number) {
    const [x, y] = f.walk ? position(f.walk, now) : [f.x, f.y];
    return { x, y, frame: f.period === Infinity ? 0 : Math.floor(Math.max(0, now - f.since) / f.period) % 2 };
}
const stride = (from: Point, to: Point, start: number): Walk => ({
    from,
    to,
    start,
    end: start + travel(from, to),
});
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
    const memory: RoomMemory = {
        ...previous,
        seats: {},
        retired: Object.fromEntries(Object.entries(previous.retired).filter(([, until]) => until > now)),
        reports: { ...previous.reports },
        prev: s.state,
    };
    const projected = projectScene(
        s,
        now,
        memory.opened,
        memory.firstSeen ?? new Map(Object.entries(s.islandFirstSeen ?? {})),
    );
    const actor = projected.actors.find(a => a.island.id === id),
        lounge = id === pier;
    const room = actor ? roomFor(actor.island, actor.terrain.key) : rooms.find(r => r.key === 'shared')!;
    const figures: Figure[] = [],
        reduce = memory.reduce;
    let next = projected.next,
        overflow = 0;
    const add = (f: Figure) => {
        const poke = memory.poke;
        if (
            poke?.key === f.key &&
            (!f.job || f.job.status === 'running') &&
            now < poke.at + (f.kind === 'machine' ? 1000 : 800)
        ) {
            f.since = poke.at;
            f.period = f.kind === 'machine' ? 105 : 300;
            f.next = Math.min(f.next, poke.at + (f.kind === 'machine' ? 1000 : 800));
            if (f.kind !== 'machine') {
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
    if (lounge) {
        if (previous.prev && previous.prev !== s.state)
            for (const r of transitions(previous.prev, s.state))
                if (r.kind === 'report' && r.to === pier) memory.reports[r.from] = now;
        const used = new Set<number>();
        // The delivery table is separate from the six resting places: a full lounge can still receive a report.
        const ordered = [...projected.actors].sort(
            (a, b) => Number(!previous.seats[a.island.id]) - Number(!previous.seats[b.island.id]),
        );
        for (const a of ordered) {
            const key = a.island.id,
                at = memory.reports[key];
            if (at != null) {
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
                    add(f);
                    continue;
                }
            }
            if (!['idle', 'sleep'].includes(a.pose.anim)) continue;
            const seat = previous.seats[key]?.seat ?? room.subs.findIndex((_, i) => !used.has(i));
            if (seat < 0) continue;
            const f = base(key, 'guest', a.character.key, room.subs[seat], seat, seat % 2 ? 'read' : 'tea');
            f.period = 900;
            f.label = a.island.name;
            f.thread = a.pose.thread;
            used.add(seat);
            memory.seats[key] = { seat, since: previous.seats[key]?.since ?? now, serial: 0 };
            add(f);
        }
    } else if (memory.life) {
        memory.life.forEach((m, seat) => {
            const a = projected.actors.find(x => x.island.id === m.island);
            if (!a) return;
            if (seat >= room.subs.length) {
                overflow++;
                return;
            }
            const f = base(
                m.id ?? m.island,
                'guest',
                m.character ?? a.character.key,
                room.subs[seat],
                seat,
                m.anim,
            );
            f.period = 900;
            f.label = m.name ?? a.island.name;
            add(f);
        });
    } else if (actor) {
        const p: Pose = actor.pose,
            main = base('main', 'main', actor.character.key, room.main, -1, p.anim);
        main.thread = p.thread;
        main.label = p.label;
        main.sign = p.sign;
        memory.greeting = !previous.prev
            ? p.anim === 'idle' && !p.sign
            : previous.greeting && p.anim === 'idle' && !p.sign;
        if (p.anim === 'idle' && !p.sign) {
            const idle = leisure(memory, now, actor.character.key);
            main.period = Infinity;
            main.next = idle.at;
            if (memory.greeting && now < memory.opened + 1500) {
                main.anim = 'wave';
                main.period = 450;
                main.next = memory.opened + 1500;
            } else if (now >= idle.at) {
                main.anim = idle.anim;
                main.period = 900;
                main.since = idle.at;
                main.next = idle.end;
            }
        } else {
            memory.leisure = undefined;
            if (p.anim === 'sleep') main.period = 900;
        }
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
            const f = base(
                key,
                kind,
                machine
                    ? ['computer', 'engine', 'server', 'boiler'][slot.serial % 4]
                    : (projected.actors.find(a => a.island.id === w.island)?.character.key ??
                          helperFigure(actor.character, w.model).key),
                pos,
                seat,
                machine ? 'run' : 'action' in w ? String(w.action) : 'think',
            );
            f.id = w.id;
            f.thread = thread;
            f.job = w;
            f.label = w.title;
            f.since = slot.since;
            if (machine) {
                f.period = end == null ? 333 : Infinity;
                if (end != null) {
                    f.phase = 'leave';
                    f.next = end + 2000;
                    if (w.exitCode != null && w.exitCode !== 0) f.sign = '×';
                }
            } else {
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
                        if (success && p.rank > 1) {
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
            add(f);
        }
        add(main);
    }
    return {
        room,
        actor,
        figures,
        overflow,
        next,
        memory,
        loop: !reduce && figures.some(f => !!f.walk || f.period !== Infinity),
        pending: memory.life ? 0 : s.inbox.filter(i => i.state === 'open' && i.kind !== 'delivery').length,
    };
}
export type RoomScene = ReturnType<typeof roomScene>;
