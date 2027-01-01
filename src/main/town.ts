import { festivalDefaults, festivalOn, isFestivals } from '../shared/festivals';
import { isRoomSlot } from '../shared/life';
import { groupMembers, type Group, type GroupChatData } from '../shared/group-chat';
import type { Settings, Snapshot } from '../shared/types';
import {
    canAppend,
    canNoteBreak,
    extraParkItem,
    inDiary,
    isTownEvent,
    isTownSlot,
    townDay,
    townEntryId,
    townInventory,
    type StoryEntry,
    type TownState,
} from '../shared/town';
import { readDiary, readLife, readTownData, saveDiary, saveTownData } from './life';
import { check } from './store';

// Never read work logs, calculate coins or refresh a provider for the park. Only a purchase can create
// inventory. Stale references to a missing purchase cannot revive it or block a park slot.
function load(root: string) {
    const data = readTownData(root),
        diary = readDiary(root),
        life = readLife(root);
    function project(): TownState {
        const state: TownState = {
            ...townInventory(life, data.positions, diary),
            journal: [...data.journal, ...diary.journal],
        };
        if (data.festivals || diary.lunar)
            state.festivals = { ...festivalDefaults, ...data.festivals, ...diary.lunar };
        return state;
    }
    return { data, diary, project };
}
export function readTown(root: string): TownState {
    return load(root).project();
}
export function setTownFestivals(root: string, settings: unknown) {
    check(isFestivals(settings));
    const { data, diary, project } = load(root);
    const { enabled, christmas, newYear, springFestival, midAutumn } = settings;
    const old = data.festivals ?? festivalDefaults,
        lunar = diary.lunar ?? festivalDefaults;
    const lunarChanged =
        springFestival !== undefined &&
        midAutumn !== undefined &&
        (springFestival !== lunar.springFestival || midAutumn !== lunar.midAutumn);
    // An explicit first save of the defaults must still return a settings object.
    if (
        (!data.festivals && !diary.lunar && !lunarChanged) ||
        enabled !== old.enabled ||
        christmas !== old.christmas ||
        newYear !== old.newYear
    ) {
        data.festivals = { enabled, christmas, newYear };
        saveTownData(root, data);
    }
    if (lunarChanged) {
        diary.lunar = { springFestival, midAutumn };
        saveDiary(root, diary);
    }
    return project();
}

export function placeTown(root: string, id: unknown, slot: unknown): TownState {
    check(
        typeof id === 'string' &&
            id.length > 0 &&
            id.length <= 80 &&
            (slot === null || isTownSlot(slot) || isRoomSlot(slot)),
    );
    const { data, diary, project } = load(root);
    const state = project();
    const roomItem = state.rooms?.find(i => i.id === id);
    const positions = (extra: boolean) =>
        Object.fromEntries(
            state.items.filter(i => i.slot && extraParkItem(i) === extra).map(i => [i.slot, i.id]),
        );
    function saveLocations() {
        diary.rooms = (state.rooms ?? []).flatMap(i => (i.room ? [{ id: i.id, slot: i.room }] : []));
        diary.park = positions(true);
        saveDiary(root, diary);
    }
    // Return to the home island before changing scenes. This keeps ordinary
    // moves and returns to a single atomic write per operation.
    if (isRoomSlot(slot) || (slot === null && roomItem && !roomItem.slot)) {
        check(roomItem && !roomItem.slot);
        if ((roomItem.room ?? null) === slot) return state;
        if (slot) check(!state.rooms?.some(i => i.island === roomItem.island && i.room === slot));
        if (slot) roomItem.room = slot;
        else delete roomItem.room;
        saveLocations();
        return project();
    }
    const object = state.items.find(i => i.id === id);
    check(object && !object.room);
    if ((object.slot ?? null) === slot) return state;
    const collision = object.slot && (diary.park?.[object.slot] || diary.rooms.some(i => i.id === id));
    if (slot) {
        check(!state.items.some(i => i.slot === slot));
        object.slot = slot;
    } else delete object.slot;
    // Retire any conflicting assignment before releasing an older app's claim.
    // A failed second write still leaves the original park authoritative.
    if (extraParkItem(object) || collision) saveLocations();
    if (!extraParkItem(object) || Object.values(data.positions).includes(id)) {
        data.positions = positions(false);
        saveTownData(root, data);
    }
    return project();
}

// The renderer reports the residents it animated, never their names, chat, model routes or diary text.
// Resolve them against the current group again, using the same rules as the lounge (including legacy IDs).
export function rememberTown(
    root: string,
    event: unknown,
    settings: Pick<Settings, 'islands' | 'language'>,
    models: Snapshot['models'],
    chat: Pick<GroupChatData, 'family'> & {
        groups: Pick<Group, 'id' | 'members'>[];
        typing?: Record<string, string>;
        speakers?: Record<string, string[]>;
    },
): TownState {
    check(isTownEvent(event));
    const { data, diary, project } = load(root);
    const state = project();
    const { items, journal, festivals } = state;
    const day = townDay(event.at);
    const id = townEntryId(event);
    const previous = journal.find(entry => entry.id === id);
    if (event.kind === 'tea') {
        if (
            previous ||
            journal.some(entry => entry.at === event.at && entry.id === townEntryId(event, entry.day))
        )
            return state;
        check(items.some(i => i.id === event.table && i.item === 'teaTable' && i.slot === event.slot));
    } else {
        if (previous && (previous.kind === 'tea' || !canAppend(previous.chapters.at(-1), event)))
            return state;
        const current = festivalOn(day, festivals);
        if (event.kind === 'festival') check(current?.chapter === event.chapter);
        else if (event.kind !== 'afterWork') check(!current);
        if (event.kind === 'encounter' && event.chapter !== 'stroll') {
            const target = event.chapter === 'garden' ? 'flowerPot' : 'campfire';
            check(items.some(i => i.item === target && i.slot));
        }
        if (event.kind === 'host') {
            const decor =
                event.chapter === 'stars' || event.chapter === 'clouds'
                    ? 'telescope'
                    : event.chapter === 'tea'
                      ? 'teaTable'
                      : event.chapter === 'bench'
                        ? 'bench'
                        : undefined;
            if (decor) check(items.some(i => i.item === decor && i.slot));
        }
    }
    // Permit a brief IPC delay across midnight, not an invented or replayed date.
    const age = Date.now() - event.at;
    check(age >= 0 && age <= 60_000);
    const group = chat.groups.find(g => g.id === event.group);
    check(group);
    const speaking = new Set([
        ...Object.values(chat.typing ?? {}),
        ...Object.values(chat.speakers ?? {}).flat(),
    ]);
    check(!event.members.some(member => speaking.has(member)));
    const roster = groupMembers(settings.islands, settings.language, group, chat, models).filter(
        m => !m.modelUnavailable,
    );
    const characters = event.members.map(key => {
        const actor = roster.find(m => m.id === key);
        check(actor);
        return actor.character;
    });
    if (event.kind === 'tea') {
        data.journal.push({ ...event, id, day, characters: [characters[0], characters[1]] });
    } else {
        if (event.kind === 'host' && event.members.length === 1) check(roster.length === 1);
        if (event.kind === 'afterWork' && !canNoteBreak(event, journal, roster.length)) return state;
        const { kind, occasion, at, chapter, members } = event;
        const part = { chapter, day, at, members, characters };
        if (previous) previous.chapters.push(part);
        else {
            const entry: StoryEntry = { kind, id, group: group.id, day, at, occasion, chapters: [part] };
            if (inDiary(entry)) {
                diary.journal.push(entry);
                saveDiary(root, diary);
                return project();
            }
            data.journal.push(entry);
        }
    }
    saveTownData(root, data);
    return project();
}
