import {
    festivalOn,
    breakThemes,
    hostThemes,
    isFestivals,
    meetingThemes,
    townDay,
    weekOfDay,
    type Chapter,
    type Festivals,
} from './festivals';
import { isMemberKey } from './group-chat';
import { characterKeys } from './island-art';
import { isRoomSlot, item, ownedDecor, type DecorId, type LifeData, type RoomSlot } from './life';
export { townDay } from './festivals';

export const townSlots = ['park-1', 'park-2', 'park-3'] as const;
export type TownSlot = (typeof townSlots)[number];
export const isTownSlot = (v: unknown): v is TownSlot => townSlots.some(slot => slot === v);
export type TownDecor = Exclude<DecorId, 'books'>;
export const extraParkItem = (piece: TownItem) => piece.item === 'campfire' || piece.item === 'flowerPot';

// The loan has no purchase, home island, price or resale value. A real item always keeps its original owner.
export const loanTable = 'loan:teaTable';
export interface TownItem {
    id: string;
    item: TownDecor;
    island?: string;
    slot?: TownSlot;
    room?: RoomSlot;
}
export type RoomItem = Omit<TownItem, 'item' | 'island'> & {
    item: Exclude<DecorId, 'campfire'>;
    island: string;
};
export interface TownEvent {
    kind: 'tea';
    group: string;
    members: [string, string];
    table: string;
    slot: TownSlot;
    at: number;
}
export interface StoryEvent {
    kind: 'festival' | 'host' | 'encounter' | 'afterWork';
    group: string;
    members: string[];
    occasion: string;
    chapter: Chapter;
    at: number;
}
export type Encounter = TownEvent | StoryEvent;
export type StoryChapter = Pick<StoryEvent, 'members' | 'chapter' | 'at'> & {
    day: string;
    characters: string[];
};
export type StoryEntry = Pick<StoryEvent, 'kind' | 'group' | 'occasion' | 'at'> & {
    id: string;
    day: string;
    chapters: StoryChapter[];
};
export type TownEntry = TeaEntry | StoryEntry;
export type SavedPage = TownEntry | { id: string; kind?: undefined; chapters?: readonly StoryChapter[] };
interface TeaEntry extends TownEvent {
    id: string;
    day: string;
    characters: [string, string];
}
export interface TownState {
    items: TownItem[];
    rooms?: RoomItem[];
    journal: TownEntry[];
    festivals?: Festivals;
}
export interface TownAPI {
    read(): Promise<TownState>;
    place(id: string, slot: TownSlot | RoomSlot | null): Promise<TownState>;
    festivals?(settings: Festivals): Promise<TownState>;
    remember(event: Encounter): Promise<TownState>;
}

// town.json is a sidecar. A version that knows only life.json can neither lose a purchase nor erase the diary.
export interface TownData {
    positions: Partial<Record<TownSlot, string>>;
    journal: TownEntry[];
    festivals?: Festivals;
}
export const emptyTown = (): TownData => ({ positions: {}, journal: [] });
// RC5 rejects unknown fields, switches and chapters in town.json. Only the expansion
// goes into town-diary.json; each operation owns one location, never two copies.
export interface TownDiary {
    rooms: { id: string; slot: RoomSlot }[];
    // RC5 rewrites the park from the items it recognises. Keep the two new
    // kinds here so an unrelated move in that version cannot erase them.
    park?: TownData['positions'];
    journal: StoryEntry[];
    lunar?: Required<Pick<Festivals, 'springFestival' | 'midAutumn'>>;
}
export const emptyDiary = (): TownDiary => ({ rooms: [], journal: [] });
export const inDiary = (entry: TownEntry) =>
    entry.kind === 'afterWork' ||
    entry.kind === 'encounter' ||
    (entry.kind === 'festival' && ['reunion', 'moon'].includes(entry.chapters[0].chapter));

export function townInventory(
    life: Pick<LifeData, 'purchases'>,
    positions: TownData['positions'],
    diary?: Pick<TownDiary, 'rooms' | 'park'>,
): Pick<TownState, 'items' | 'rooms'> {
    const items: TownItem[] = [{ id: loanTable, item: 'teaTable' }];
    const rooms: RoomItem[] = [];
    const ids = new Set([loanTable]),
        homes = new Set<string>(),
        reserved = new Set<string>();
    const roomById = new Map(diary?.rooms.map(a => [a.id, a.slot]));
    const parkSlot = (id: string) => townSlots.find(slot => positions[slot] === id);
    const loan = parkSlot(loanTable);
    if (loan) items[0].slot = loan;
    for (const { id, item: key, island, character } of life.purchases) {
        const piece = item(key);
        if (!island || character || piece?.kind !== 'decor') continue;
        const home = key + ':' + island;
        if (ids.has(id) || homes.has(home)) continue;
        ids.add(id);
        homes.add(home);
        const location: Pick<TownItem, 'slot' | 'room'> = {};
        const slot = parkSlot(id),
            room = roomById.get(id);
        // A park move made by a previous version wins over a stale room assignment.
        if (slot && piece.id !== 'books') location.slot = slot;
        else if (room && piece.id !== 'campfire' && !reserved.has(room + ':' + island)) {
            location.room = room;
            reserved.add(room + ':' + island);
        }
        if (piece.id !== 'books') items.push({ id, item: piece.id, island, ...location });
        if (piece.id !== 'campfire') rooms.push({ id, item: piece.id, island, ...location });
    }
    // First grant the original slots to valid owners. If an older version
    // used the same plot, the displaced piece appears at home, never twice.
    if (diary?.park)
        for (const slot of townSlots) {
            const id = diary.park[slot];
            if (!id || items.some(i => i.slot === slot)) continue;
            const piece = items.find(i => i.id === id);
            if (!piece || piece.room || piece.slot || !extraParkItem(piece)) continue;
            piece.slot = slot;
            const indoor = rooms.find(i => i.id === id);
            if (indoor) indoor.slot = slot;
        }
    return rooms.length ? { items, rooms } : { items };
}
export function townItems(life: Pick<LifeData, 'purchases'>, positions: TownData['positions']) {
    return townInventory(life, positions).items;
}
// Only the map projection changes. The shop must still know this island owns an item while it is in the park.
export function homePlacements(
    life: LifeData,
    positions: TownData['positions'],
    diary?: Pick<TownDiary, 'rooms' | 'park'>,
) {
    const { items, rooms } = townInventory(life, positions, diary);
    const away = new Set(items.filter(i => i.slot && i.island).map(i => i.item + ':' + i.island));
    const inside = new Map(rooms?.map(i => [i.item + ':' + i.island, i.room]));
    return ownedDecor(life).flatMap(p => {
        const key = p.item + ':' + p.island;
        if (away.has(key)) return [];
        const room = inside.get(key);
        return [room ? { ...p, room } : p];
    });
}

export const storyId = (event: Pick<StoryEvent, 'kind' | 'occasion' | 'group'>) =>
    JSON.stringify([event.kind, event.occasion, event.group]);
export const townEntryId = (event: Encounter, day = townDay(event.at)) =>
    event.kind === 'tea'
        ? JSON.stringify([event.kind, day, event.group, ...[...event.members].sort()])
        : storyId(event);

// The scene can still play if a festival already has the day. Don't fill the
// journal with the same solo break, or treat a busy group as a solo island.
export function canNoteBreak(event: StoryEvent, journal: readonly SavedPage[], size: number) {
    const solo = event.members.length === 1;
    if (solo && size !== 1) return false;
    const day = townDay(event.at);
    return !journal.some(page => {
        if (!page.kind || page.group !== event.group || page.kind === 'tea') return false;
        if (page.kind === 'afterWork')
            return (
                page.day === day ||
                (solo && page.chapters[0].members.length === 1 && weekOfDay(page.day) === weekOfDay(day))
            );
        return (
            (page.kind === 'festival' || (page.kind === 'host' && event.chapter === 'highfive')) &&
            page.chapters.some(c => c.day === day)
        );
    });
}

// Only the forward transition is writable. A late first visit is a complete page on its own.
export function canAppend(
    last: Pick<StoryChapter, 'chapter' | 'at'> | undefined,
    event: Pick<StoryEvent, 'chapter' | 'at'>,
) {
    return (
        !!last &&
        event.at > last.at &&
        ((last.chapter === 'exchange' && event.chapter === 'reply') ||
            (last.chapter === 'wish' && event.chapter === 'first-tea'))
    );
}
// A saved local day may differ from the current time zone. Accept any valid offset, not an arbitrary date.
function possibleDay(day: string, at: number) {
    const start = Date.parse(day + 'T00:00:00Z');
    const hour = 3_600_000;
    return (
        Number.isFinite(start) &&
        new Date(start).toISOString().slice(0, 10) === day &&
        at >= start - 14 * hour &&
        at < start + (24 + 12) * hour
    );
}

const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const key = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= 80 && !v.includes('\0');
const pair = (v: unknown, valid: (s: unknown) => boolean) =>
    Array.isArray(v) && v.length === 2 && valid(v[0]) && valid(v[1]);
const eventFields = ['kind', 'group', 'members', 'table', 'slot', 'at'];
const entryFields = [...eventFields, 'id', 'day', 'characters'];
const timestamp = (v: unknown): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
const character = (v: unknown) => typeof v === 'string' && characterKeys.includes(v);
const storyFields = ['kind', 'group', 'members', 'occasion', 'chapter', 'at'];
const pageFields = ['kind', 'group', 'occasion', 'id', 'day', 'at', 'chapters'];
const chapterFields = ['chapter', 'members', 'characters', 'day', 'at'];
function validStory(kind: unknown, occasion: unknown, chapter: unknown, members: unknown, day: string) {
    if (
        day.length !== 10 ||
        !Array.isArray(members) ||
        members.length < 1 ||
        members.length > (kind === 'festival' && chapter === 'reunion' ? 3 : 2) ||
        !Array.from(members).every(isMemberKey) ||
        new Set(members).size !== members.length
    )
        return false;
    if (kind === 'festival') {
        const current = festivalOn(day);
        return !!current && current.occasion === occasion && current.chapter === chapter;
    }
    if (kind === 'encounter')
        return (
            occasion === 'D:' + day && members.length === 2 && meetingThemes.some(theme => theme === chapter)
        );
    if (kind === 'afterWork')
        return (
            occasion === 'D:' + day &&
            (chapter !== 'highfive' || members.length === 2) &&
            breakThemes.some(theme => theme === chapter)
        );
    return (
        kind === 'host' &&
        hostThemes.some(theme => theme === chapter) &&
        (members.length === 2 || ['tea', 'bench', 'stars', 'clouds'].some(theme => theme === chapter)) &&
        weekOfDay(day) === occasion
    );
}

export function isTownEvent(v: unknown, stored = false): v is Encounter {
    if (!record(v) || !key(v.group) || !timestamp(v.at)) return false;
    if (v.kind !== 'tea')
        return (
            !stored &&
            Object.keys(v).every(k => storyFields.includes(k)) &&
            validStory(v.kind, v.occasion, v.chapter, v.members, townDay(v.at))
        );
    return (
        Object.keys(v).every(k => (stored ? entryFields : eventFields).includes(k)) &&
        key(v.table) &&
        isTownSlot(v.slot) &&
        Array.isArray(v.members) &&
        pair(v.members, isMemberKey) &&
        v.members[0] !== v.members[1]
    );
}
function isStoryEntry(v: Record<string, unknown>) {
    if (
        !Object.keys(v).every(k => pageFields.includes(k)) ||
        !key(v.group) ||
        !key(v.occasion) ||
        (v.kind !== 'festival' && v.kind !== 'host' && v.kind !== 'afterWork' && v.kind !== 'encounter') ||
        v.id !== storyId({ kind: v.kind, group: v.group, occasion: v.occasion }) ||
        !Array.isArray(v.chapters) ||
        ![1, 2].includes(v.chapters.length)
    )
        return false;
    for (const part of v.chapters) {
        if (
            !record(part) ||
            !Object.keys(part).every(k => chapterFields.includes(k)) ||
            !timestamp(part.at) ||
            typeof part.day !== 'string' ||
            !possibleDay(part.day, part.at) ||
            !validStory(v.kind, v.occasion, part.chapter, part.members, part.day) ||
            !Array.isArray(part.members) ||
            !Array.isArray(part.characters) ||
            part.characters.length !== part.members.length ||
            !Array.from(part.characters).every(character)
        )
            return false;
    }
    const [first, next] = v.chapters;
    return (
        first.day === v.day &&
        first.at === v.at &&
        (!next || (v.kind === 'festival' && first.day < next.day && canAppend(first, next)))
    );
}
function isEntry(v: unknown): v is TownEntry {
    if (record(v) && v.kind !== 'tea') return isStoryEntry(v);
    return (
        record(v) &&
        isTownEvent(v, true) &&
        pair(v.characters, character) &&
        typeof v.day === 'string' &&
        possibleDay(v.day, v.at) &&
        v.id === townEntryId(v, v.day)
    );
}
export function isTownData(v: unknown): v is TownData {
    if (!record(v) || !record(v.positions) || !Array.isArray(v.journal)) return false;
    const ids = Object.values(v.positions);
    return (
        Object.keys(v).every(k => k === 'positions' || k === 'journal' || k === 'festivals') &&
        (v.festivals === undefined || isFestivals(v.festivals)) &&
        Object.keys(v.positions).every(isTownSlot) &&
        ids.every(key) &&
        ids.length === new Set(ids).size &&
        v.journal.every(isEntry) &&
        v.journal.length === new Set(v.journal.map(e => e.id)).size
    );
}
export function isTownDiary(v: unknown): v is TownDiary {
    if (!record(v) || !Array.isArray(v.rooms) || !Array.isArray(v.journal)) return false;
    const { rooms, journal, lunar, park = {} } = v;
    if (!record(park) || !isTownData({ positions: park, journal })) return false;
    const outdoors = Object.values(park);
    return (
        Object.keys(v).every(k => k === 'rooms' || k === 'park' || k === 'journal' || k === 'lunar') &&
        !outdoors.includes(loanTable) &&
        (lunar === undefined ||
            (record(lunar) &&
                Object.keys(lunar).length === 2 &&
                typeof lunar.springFestival === 'boolean' &&
                typeof lunar.midAutumn === 'boolean')) &&
        rooms.every(
            p =>
                record(p) &&
                Object.keys(p).length === 2 &&
                key(p.id) &&
                p.id !== loanTable &&
                !outdoors.includes(p.id) &&
                isRoomSlot(p.slot),
        ) &&
        new Set(rooms.map(p => p.id)).size === rooms.length &&
        journal.every(inDiary)
    );
}
