import {
    festivalOn,
    hostOrder,
    weekKey,
    type Festival,
    type Festivals,
    type HostTheme,
} from '../../shared/festivals';
import {
    canAppend,
    canNoteBreak,
    storyId,
    townDay,
    townEntryId,
    type Encounter,
    type SavedPage,
    type TownItem,
} from '../../shared/town';
import { TownBreaks } from './town-breaks';
import { moment, overlaps, type Beat } from './town-moments';
import { returnVisit } from './town-diary';
import type { Finish } from './town-residents';
import { phase, weather } from './ambience';
import { weights } from './habits';
import type { FestivalStage, TownFigure } from './town-draw';
import {
    parkNorthL,
    parkNorthR,
    parkSeat,
    pierBuddy,
    postBox,
    townNodes,
    townRoute,
    type TownPoint,
} from './town-map';
import { samplePath, type Point } from './wander';

type Action = NonNullable<TownFigure['anim']>;
type Track = {
    home: TownFigure;
    frames: { start: number; end: number; anim: Action; at: TownPoint; path?: Point[]; flip: boolean }[];
};
type Visit = {
    event: Encounter;
    tracks: Track[];
    still: number;
    duration: number;
    furniture?: TownItem;
    sleeper?: TownFigure;
    returning?: boolean;
    record: boolean;
    lastClear?: TownFigure[];
};
const available = (f: TownFigure) => !f.working && f.anim === 'idle' && !f.sign;
const placed = (items: readonly TownItem[], item: TownItem['item']) =>
    items.find(i => i.slot && i.item === item);
const anchor = (items: readonly TownItem[], festival?: Festival) =>
    festival?.chapter === 'moon'
        ? placed(items, 'telescope')
        : (placed(items, 'teaTable') ?? placed(items, 'bench'));

// Beats end at absolute offsets from the start of the visit. Walking and the
// still composition share the very same clock, route and completion gate.
function track(home: TownFigure, left: boolean, beats: Beat[]): Track {
    let at: TownPoint = home,
        start = 0;
    const frames = beats.map(([end, anim, to]) => {
        const path = to && townRoute(at, to).map<Point>(p => [p.x, p.y]);
        if (to) at = to;
        const flip = left && at !== postBox && at !== townNodes.W4;
        const beat = { start, end, anim, at, path, flip };
        start = end;
        return beat;
    });
    return { home, frames };
}
function perform(visit: Visit, homes: TownFigure[], elapsed: number, reduce: boolean): TownFigure[] {
    const time = reduce ? visit.still : elapsed;
    const cast = visit.tracks.map(t => t.home.id);
    const standing = homes.filter(f => !cast.includes(f.id));
    const poses = (time: number) =>
        visit.tracks.map(({ home, frames }): TownFigure => {
            const frame = frames.find(f => f.end > time);
            if (!frame) return home;
            const { at, anim, path, start, end, flip } = frame;
            if (!path) return { ...home, ...at, anim, flip: visit.sleeper ? at.x < visit.sleeper.x : flip };
            const p = samplePath(path, start, end, time, flip);
            return { ...home, ...p, anim };
        });
    // A narrow crossing may be occupied. Hold at the last clear position until
    // the lane opens instead of flashing forward to a later beat of the story.
    const clear = (actors: TownFigure[]) =>
        actors.every(
            (a, i) => !standing.some(b => overlaps(a, b)) && !actors.slice(i + 1).some(b => overlaps(a, b)),
        );
    let actors = poses(time);
    if (!reduce) {
        if (clear(actors)) visit.lastClear = actors;
        else if (visit.lastClear && clear(visit.lastClear)) actors = visit.lastClear;
        else actors = poses(visit.still);
    }
    return homes.map(f => actors.find(a => a.id === f.id) ?? f);
}

function script(
    event: Encounter,
    guests: TownFigure[],
    homes: TownFigure[],
    furniture?: TownItem,
    record = true,
    sleeper?: TownFigure,
): Visit {
    const [a, b, c] = guests;
    const chapter = event.kind === 'tea' ? 'tea' : event.chapter;
    const slot = furniture?.slot ?? (chapter === 'shop' ? 'park-1' : 'park-2');
    const shop = homes.some(h => h.id !== a.id && overlaps(h, townNodes.W4))
        ? parkSeat('park-1', -1)
        : townNodes.W4;
    const left = chapter === 'pier' ? pierBuddy : chapter === 'music' ? parkNorthL : parkSeat(slot, -1);
    const right = chapter === 'pier' ? postBox : chapter === 'music' ? parkNorthR : parkSeat(slot, 1);
    function play(still: number, first: Beat[], second: Beat[] = [], third: Beat[] = []): Visit {
        const tracks = [track(a, !!b || chapter === 'music', first)];
        if (b) tracks.push(track(b, false, second));
        if (c) tracks.push(track(c, slot === 'park-3', third));
        const duration = Math.max(...tracks.map(t => t.frames.at(-1)!.end));
        return { event, tracks, still, duration, furniture, record, sleeper };
    }
    const score = moment({ chapter, at: event.at, slot, guests, homes, furniture, sleeper });
    if (score) return play(...score);
    if (!b && (chapter === 'shop' || chapter === 'pier' || chapter === 'music'))
        return play(3000, [
            [1600, 'walk', left],
            [4900, chapter === 'shop' ? 'snack' : chapter === 'music' ? 'music' : 'fish'],
            [5400, 'wave'],
            [6800, 'walk', a],
        ]);
    switch (chapter) {
        case 'exchange':
            if (!b)
                return play(3200, [
                    [1000, 'walk', shop],
                    [1400, 'think'],
                    [1800, 'deliver'],
                    [2800, 'walk', right],
                    [4000, 'tea'],
                    [5000, 'snack'],
                    [6200, 'walk', postBox],
                    [6900, 'read'],
                    [7600, 'deliver'],
                    [8600, 'walk', a],
                ]);
            return play(
                5800,
                [
                    [1200, 'walk', shop],
                    [1700, 'think'],
                    [2200, 'deliver'],
                    [3400, 'walk', left],
                    [4000, 'deliver'],
                    [4600, 'walk', a],
                    [6200, 'wave'],
                ],
                [
                    [4600, 'idle'],
                    [5600, 'walk', right],
                    [6200, 'poke'],
                    [6800, 'tea'],
                    [8200, 'walk', postBox],
                    [8700, 'read'],
                    [9200, 'deliver'],
                    [10200, 'walk', b],
                ],
            );
        case 'reply':
            if (!b)
                return play(3800, [
                    [1100, 'walk', postBox],
                    [1500, 'deliver'],
                    [2200, 'read'],
                    [3400, 'walk', right],
                    [4600, 'read'],
                    [5800, 'tea'],
                    [6800, 'walk', a],
                ]);
            return play(
                4900,
                [
                    [1200, 'walk', postBox],
                    [1700, 'deliver'],
                    [2600, 'read'],
                    [4000, 'walk', left],
                    [4600, 'deliver'],
                    [5500, 'read'],
                    [6400, 'tea'],
                    [7800, 'walk', a],
                ],
                [
                    [1200, 'walk', right],
                    [4600, 'idle'],
                    [5500, 'read'],
                    [6400, 'tea'],
                    [7800, 'walk', b],
                ],
            );
        case 'wish':
            if (!b)
                return play(2900, [
                    [1200, 'walk', right],
                    [2600, 'read'],
                    [3600, 'deliver'],
                    [5400, 'tea'],
                    [6400, 'walk', a],
                ]);
            return play(
                3400,
                [
                    [1600, 'walk', left],
                    [2600, 'read'],
                    [3200, 'think'],
                    [4600, 'deliver'],
                    [6600, 'tea'],
                    [7200, 'wave'],
                    [8600, 'walk', a],
                ],
                [
                    [1600, 'walk', right],
                    [3900, 'read'],
                    [4600, 'deliver'],
                    [6600, 'tea'],
                    [7200, 'wave'],
                    [8600, 'walk', b],
                ],
            );
        case 'first-tea':
            if (!b)
                return play(3000, [
                    [1200, 'walk', right],
                    [2200, 'deliver'],
                    [4200, 'tea'],
                    [5000, 'stretch'],
                    [6000, 'walk', a],
                ]);
            return play(
                3200,
                [
                    [1400, 'walk', left],
                    [2400, 'deliver'],
                    [4400, 'tea'],
                    [5200, 'wave'],
                    [6600, 'walk', a],
                ],
                [
                    [1400, 'walk', right],
                    [2400, 'wave'],
                    [4400, 'tea'],
                    [5200, 'cheer'],
                    [6600, 'walk', b],
                ],
            );
        case 'shop':
            return play(
                4000,
                [
                    [1000, 'walk', shop],
                    [1400, 'think'],
                    [1800, 'deliver'],
                    [2600, 'walk', left],
                    [3400, 'deliver'],
                    [4800, 'snack'],
                    [5600, 'highfive'],
                    [7000, 'walk', a],
                ],
                [
                    [1000, 'idle'],
                    [2600, 'walk', right],
                    [3400, 'wave'],
                    [4800, 'snack'],
                    [5600, 'highfive'],
                    [7000, 'walk', b],
                ],
            );
        case 'music':
            return play(
                3200,
                [
                    [1400, 'walk', left],
                    [4400, 'music'],
                    [5600, 'highfive'],
                    [7000, 'walk', a],
                ],
                [
                    [1400, 'walk', right],
                    [2900, 'idle'],
                    [4400, 'cheer'],
                    [5600, 'highfive'],
                    [7000, 'walk', b],
                ],
            );
        case 'pier':
            return play(
                2600,
                [
                    [1800, 'walk', left],
                    [4200, 'fish'],
                    [5200, 'snack'],
                    [5800, 'wave'],
                    [7400, 'walk', a],
                ],
                [
                    [1800, 'walk', right],
                    [4200, 'idle'],
                    [5200, 'snack'],
                    [5800, 'wave'],
                    [7400, 'walk', b],
                ],
            );
        default: {
            const sky = chapter === 'stars' || chapter === 'clouds';
            const anim = sky ? 'stargaze' : chapter === 'bench' ? 'read' : 'tea';
            const seated = (actor: TownFigure, seat: TownPoint): Beat[] => [
                [1800, 'walk', seat],
                [4600, anim],
                [
                    sky ? 6000 : 5400,
                    event.kind === 'tea' ? 'tea' : sky ? 'wave' : chapter === 'bench' ? 'stretch' : 'snack',
                ],
                [sky ? 7400 : 7200, 'walk', actor],
            ];
            return play(2500, seated(a, b ? left : right), b ? seated(b, right) : []);
        }
    }
}

function daily(host: TownFigure, items: readonly TownItem[], now: number, solo: boolean) {
    const date = new Date(now),
        w = weights(host.skin, date);
    const rain = weather(date) === 'rain';
    const night = ['dusk', 'night'].includes(phase(date.getHours()));
    type Option = { chapter: HostTheme; score: number; furniture?: TownItem };
    const options: Option[] = [];
    function add(chapter: HostTheme, score: number, item: TownItem['item']) {
        const furniture = placed(items, item);
        if (furniture) options.push({ chapter, score, furniture });
    }
    add('tea', w.tea + w.stretch, 'teaTable');
    add('bench', w.read + w.think, 'bench');
    if (!rain) add(night ? 'stars' : 'clouds', w.stargaze + w.look, 'telescope');
    if (!solo || !options.length) {
        if (!rain) options.push({ chapter: 'pier', score: w.fish + w.walk });
        options.push(
            { chapter: 'music', score: w.music + w.hop },
            { chapter: 'shop', score: w.snack + w.water + w.garden },
        );
    }
    return options.sort((a, b) => b.score - a.score)[0];
}

export interface TownLife {
    now: number;
    items: readonly TownItem[];
    journal?: readonly SavedPage[];
    // Legacy tea-only scenes have no calendar. The page supplies defaults even for old files.
    festivals?: Festivals;
    visible: boolean;
    reduce: boolean;
}
type Frame = {
    residents: TownFigure[];
    host?: string;
    event?: Encounter;
    festival?: FestivalStage;
    story?: Encounter;
    returning?: boolean;
};
const receipt = (event: Encounter) =>
    townEntryId(event) + (event.kind === 'festival' ? ':' + event.chapter : '');

// One focus at a time. Never resume an incomplete trip across a day, interruption,
// group change or suspend. Only the final observed frame can emit a receipt.
export class TownMemory {
    private visit?: Visit;
    private last?: number;
    private context?: string;
    private ready = 0;
    private festivalSeen = false;
    private ordinary = false;
    private meetAt = Infinity;
    private invitations = 0;
    private breaks = new TownBreaks();
    private rotation?: { homes: TownFigure[]; free: TownFigure[] };
    private emitted = new Set<string>();
    constructor(private random: () => number) {}

    retry(event: Encounter) {
        this.emitted.delete(receipt(event));
    }

    private start(homes: TownFigure[], group: string, life: TownLife, festival?: Festival) {
        const { items, now, festivals } = life;
        const free = homes.filter(available);
        if (!free.length) return;
        const take = () => free.splice(Math.floor(this.random() * free.length), 1)[0];
        const table = placed(items, 'teaTable');
        if (festival) {
            const guests = free.length > 1 ? [take(), take()] : [take()];
            if (festival.chapter === 'reunion' && free.length) guests.push(take());
            return script(
                { kind: 'festival', group, ...festival, members: guests.map(g => g.id), at: now },
                guests,
                homes,
                anchor(items, festival),
            );
        }
        if (free.length >= 2 && table?.slot && (!festivals || this.ordinary)) {
            const [a, b] = [take(), take()].sort((a, b) => a.x - b.x);
            return script(
                { kind: 'tea', group, table: table.id, slot: table.slot, members: [a.id, b.id], at: now },
                [a, b],
                homes,
                table,
            );
        }
        if (!this.rotation) return;
        const [host, ...others] = this.rotation.free;
        const guest = others.find(g => g.id.split('/')[0] !== host.id.split('/')[0]) ?? others[0];
        const guests = guest ? [host, guest] : [host];
        const { chapter, furniture } = daily(host, items, now, !guest);
        return script(
            { kind: 'host', group, occasion: weekKey(now), chapter, members: guests.map(g => g.id), at: now },
            guests,
            homes,
            furniture,
            !!guest || (homes.length === 1 && !!furniture),
        );
    }

    private meet(homes: TownFigure[], group: string, life: TownLife, free: TownFigure[]) {
        const { now, items, journal } = life,
            day = townDay(now);
        // One return visit, then vary the pair so a familiar duo does not
        // monopolise every meeting while the page remains open.
        const repeat = this.invitations === 0 ? returnVisit(journal ?? [], group, day, free) : undefined;
        const index = this.invitations++;
        const guests = repeat ?? [free[(index + 1) % free.length], free[index % free.length]];
        const date = new Date(now);
        const night = ['dusk', 'night'].includes(phase(date.getHours()));
        const fire = night && weather(date) !== 'rain' ? placed(items, 'campfire') : undefined;
        const pot = placed(items, 'flowerPot');
        const visit = script(
            {
                kind: 'encounter',
                group,
                members: guests.map(g => g.id),
                at: now,
                occasion: 'D:' + day,
                chapter: fire ? 'fireside' : pot ? 'garden' : 'stroll',
            },
            guests,
            homes,
            fire ?? pot,
        );
        visit.returning = !!repeat;
        return visit;
    }

    step(
        homes: TownFigure[],
        group: string | undefined,
        life: TownLife,
        finishes: ReadonlyMap<string, Finish>,
    ): Frame {
        const { items, journal, now, visible, reduce, festivals } = life;
        const first = this.last === undefined;
        const gap = this.last === undefined ? 0 : now - this.last;
        this.last = now;
        const day = townDay(now);
        const active = festivals && festivalOn(day, festivals);
        const context = JSON.stringify([group, day, active?.chapter, !!festivals]);
        if (!visible || this.context !== context || gap < 0 || gap > 5000) {
            if (!first || !visible) this.breaks.interrupt(now);
            this.context = visible ? context : undefined;
            this.visit = undefined;
            this.ready = now + (festivals ? 1200 : 0);
            this.ordinary = false;
            this.festivalSeen = false;
            this.meetAt = now + 18_000;
            this.invitations = 0;
            this.rotation = undefined;
            if (active && group && visible) {
                const id = storyId({ kind: 'festival', group, occasion: active.occasion });
                const page = journal?.find(page => page.id === id);
                const last = page?.kind !== 'tea' ? page?.chapters?.at(-1) : undefined;
                if (last && !canAppend(last, { chapter: active.chapter, at: now })) {
                    this.festivalSeen = true;
                    this.ready = Math.max(this.ready, Math.min(now, last.at) + 90000);
                }
            }
        }
        const festival: FestivalStage | undefined =
            visible && active
                ? {
                      chapter: active.chapter,
                      slot: anchor(items, active)?.slot ?? 'park-2',
                      showProp: true,
                  }
                : undefined;
        if (!visible || !group) return { residents: homes, festival };
        if (festivals && !active && this.rotation?.homes !== homes)
            this.rotation = { homes, free: hostOrder(homes, group, now).filter(available) };
        const free = this.rotation?.free;
        const host = free && free.length > 1 ? free[0].id : undefined;
        const idle = { residents: homes, festival, host };
        if (this.visit) {
            const { tracks, furniture, event, sleeper } = this.visit;
            const moved =
                event.kind === 'festival'
                    ? anchor(items, active)?.id !== furniture?.id
                    : event.kind === 'host' &&
                      event.members.length === 1 &&
                      this.visit.record &&
                      homes.length !== 1;
            if (
                moved ||
                (sleeper &&
                    !homes.some(
                        f =>
                            f.id === sleeper.id &&
                            f.anim === 'sleep' &&
                            f.sign === 'z' &&
                            f.x === sleeper.x &&
                            f.y === sleeper.y,
                    )) ||
                (furniture && !items.some(i => i.id === furniture.id && i.slot === furniture.slot)) ||
                !tracks.every(({ home }) =>
                    homes.some(
                        f =>
                            f.id === home.id &&
                            f.skin === home.skin &&
                            f.x === home.x &&
                            f.y === home.y &&
                            available(f),
                    ),
                )
            ) {
                this.visit = undefined;
                this.ready = now + 1000;
                return idle;
            }
        }
        if (!this.visit && festivals && (!active || (this.festivalSeen && now < this.ready))) {
            const pause = this.breaks.choose(
                group,
                now,
                homes,
                free ?? homes.filter(available),
                finishes,
                items,
            );
            if (pause === 'wait') return idle;
            if (pause) {
                const { event, guests, furniture, record, sleeper } = pause;
                this.visit = script(event, guests, homes, furniture, record, sleeper);
            } else if (free && free.length >= 2 && now >= this.meetAt) {
                this.visit = this.meet(homes, group, life, free);
                this.meetAt = now + 90_000;
            }
        }
        if (!this.visit && now >= this.ready) {
            this.visit = this.start(homes, group, life, active);
            if (!this.visit) this.ready = now + 500;
        }
        const visit = this.visit;
        if (!visit) {
            if (!festivals && homes.length === 1 && available(homes[0]))
                return { residents: [{ ...homes[0], anim: 'read' }] };
            return idle;
        }
        const elapsed = now - visit.event.at;
        if (elapsed < visit.duration) {
            if (festival && !reduce && festival.chapter === 'exchange')
                festival.showProp =
                    visit.tracks.length === 1
                        ? elapsed >= 2800 && elapsed < 5000
                        : elapsed >= 3400 && elapsed < 6200;
            return {
                festival,
                host:
                    visit.event.kind === 'host' && visit.event.members.length > 1
                        ? visit.event.members[0]
                        : host,
                story: visit.sleeper ? undefined : visit.event,
                returning: visit.returning,
                residents: perform(visit, homes, elapsed, reduce),
            };
        }
        this.visit = undefined;
        const event = { ...visit.event, at: now };
        if (event.kind === 'festival') this.festivalSeen = true;
        if (event.kind === 'encounter' || event.kind === 'afterWork') {
            this.ready = Math.max(this.ready, now + 8000);
            this.meetAt = Math.max(this.meetAt, now + 12000);
        } else {
            this.ordinary = event.kind === 'host';
            this.ready = now + (active ? 90000 : event.members.length === 1 ? 22000 : 45000);
        }
        if (!visit.record) return idle;
        if (event.kind === 'afterWork' && !canNoteBreak(event, journal ?? [], homes.length)) return idle;
        const key = receipt(event),
            id = townEntryId(event);
        const page = journal?.find(e => e.id === id);
        if (
            this.emitted.has(key) ||
            (page &&
                (event.kind !== 'festival' ||
                    page.kind === 'tea' ||
                    !canAppend(page.chapters?.at(-1), event)))
        )
            return idle;
        this.emitted.add(key);
        return { ...idle, event };
    }
}
