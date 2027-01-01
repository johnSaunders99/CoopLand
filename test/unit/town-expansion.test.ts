import { flowP0 } from '../fixtures/flow-p0';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import {
    buyLife,
    diaryFile,
    lifeFile,
    lifePlacements,
    lifeState,
    readDiary,
    readLife,
    saveLife,
    townFile,
} from '../../src/main/life';
import { defaults } from '../../src/main/store';
import { placeTown, readTown, rememberTown, setTownFestivals } from '../../src/main/town';
import { festivalDefaults, festivalOn, isFestivals, townDay } from '../../src/shared/festivals';
import { emptyGroups, type Group, type GroupView } from '../../src/shared/group-chat';
import { languages } from '../../src/shared/i18n';
import { rooms } from '../../src/shared/island-art';
import { emptyLife, ownedDecor, purchase, roomSlots, shop, spent } from '../../src/shared/life';
import {
    isTownDiary,
    isTownEvent,
    loanTable,
    townSlots,
    type Encounter,
    type StoryEvent,
    type TownEntry,
    type TownItem,
} from '../../src/shared/town';
import type { Snapshot, Thread } from '../../src/shared/types';
import { LanguageContext } from '../../src/renderer/language';
import { Thumb } from '../../src/renderer/life';
import { JournalPage } from '../../src/renderer/islands/TownPage';
import { weather } from '../../src/renderer/islands/ambience';
import { roomDecor, roomSpot } from '../../src/renderer/islands/room-decor';
import { newRoom, roomScene } from '../../src/renderer/islands/room-scene';
import { residentPages, returnVisit } from '../../src/renderer/islands/town-diary';
import { townHit, townWalkable } from '../../src/renderer/islands/town-map';
import { townRoster } from '../../src/renderer/islands/town-residents';
import { TownScene } from '../../src/renderer/islands/town-scene';
import { floorPolygon, pointInPolygon } from '../../src/renderer/islands/wander';

const at = (day: string, hour = 12) =>
    new Date(day + 'T' + String(hour).padStart(2, '0') + ':00:00').getTime();
const noon = at('2027-05-03'),
    spring = at('2027-02-06'),
    moon = at('2027-09-15');
const evening = Array.from({ length: 20 }, (_, i) => at('2027-05-' + String(i + 1).padStart(2, '0'), 23));
const dry = evening.find(n => weather(new Date(n)) !== 'rain')!;
const wet = evening.find(n => weather(new Date(n)) === 'rain')!;
const folder = () => tempDir(path.resolve('.cache/test/town-expansion-'));
const table: TownItem = { id: loanTable, item: 'teaTable', slot: 'park-2' };
const scope: TownItem = { id: 'scope', item: 'telescope', slot: 'park-1' };
const pot: TownItem = { id: 'pot', item: 'flowerPot', slot: 'park-2' };
const fire: TownItem = { id: 'fire', item: 'campfire', slot: 'park-3' };
type Input = Parameters<TownScene['step']>[0];

function town(count = 2) {
    const settings = defaults('zh-TW');
    const ids = Array.from({ length: count }, (_, i) => 'isle' + i);
    settings.islands = ids.map((id, i) => ({ ...settings.islands[i % 2], id }));
    const group: Group = {
        id: 'g',
        title: '',
        members: ids,
        createdAt: 0,
        messages: [],
        pins: [],
        seq: 0,
        sessions: {},
    };
    const view: GroupView = { ...emptyGroups(), groups: [group], typing: {} };
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        waits: {},
        inbox: [],
        minuteMs: 60000,
        models: {},
    };
    const scene = new TownScene(() => 0);
    const step = (now: number, changes: Partial<Input> = {}) =>
        scene.step({
            s,
            view,
            group,
            now,
            visible: true,
            items: [],
            reduce: false,
            festivals: festivalDefaults,
            ...changes,
        });
    function watch(start: number, duration: number, changes?: Partial<Input>) {
        const events: Encounter[] = [];
        for (let ms = 0; ms <= duration; ms += 100) {
            const { event } = step(start + ms, changes);
            if (event) events.push(event);
        }
        return events;
    }
    const save = (root: string, event: Encounter, current = view) => {
        vi.spyOn(Date, 'now').mockReturnValue(event.at);
        return rememberTown(root, event, settings, {}, current);
    };
    return { ids, s, view, group, step, watch, save };
}

// Only the boundaries of a turn and optional verification should affect the local scene.
function finish(s: Snapshot, island: string, end = noon, duration = 601000, status = 'completed') {
    const id = 'worker-' + island;
    const th: Thread = {
        id,
        island,
        title: 'not-for-diary',
        project: 'p',
        options: { permission: 'ask', effort: 'high', model: '' },
    };
    const row = { threadId: id, turnId: 'not-for-diary' };
    s.state.threads.push(th);
    s.logs[id] = [
        { ...row, seq: 1, kind: 'turn.started', at: end - duration, data: {} },
        { ...row, seq: 2, kind: 'turn.ended', at: end, data: { status } },
    ];
    return th;
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

test('only the checked local year has lunar dates; legacy, global and individual switches stay independent', () => {
    const old = { enabled: true, christmas: false, newYear: true };
    expect(isFestivals(old)).toBe(true);
    for (const bad of [
        { ...old, springFestival: true },
        { ...festivalDefaults, moon: true },
        { ...festivalDefaults, midAutumn: 1 },
        { ...old, enabled: null },
    ])
        expect(isFestivals(bad)).toBe(false);
    for (const date of ['2026-02-06', '2027-02-05', '2027-02-09', '2027-09-14', '2027-09-16', '2028-09-15'])
        expect(festivalOn(date)).toBeUndefined();
    for (const date of ['2027-02-06', '2027-02-07', '2027-02-08']) {
        expect(festivalOn(date, old)).toEqual({ chapter: 'reunion', occasion: 'spring-festival:2027' });
        expect(festivalOn(date, { ...festivalDefaults, springFestival: false })).toBeUndefined();
    }
    expect(festivalOn(townDay(moon), { ...festivalDefaults, springFestival: false })).toEqual({
        chapter: 'moon',
        occasion: 'mid-autumn:2027',
    });
    expect(festivalOn(townDay(moon), { ...festivalDefaults, midAutumn: false })).toBeUndefined();
    expect(festivalOn(townDay(moon), { ...festivalDefaults, enabled: false })).toBeUndefined();
    const root = folder();
    expect(setTownFestivals(root, festivalDefaults).festivals).toEqual(festivalDefaults);
    expect(readTown(root).festivals).toEqual(festivalDefaults);
    setTownFestivals(root, old);
    const legacy = fs.readFileSync(townFile(root), 'utf8');
    const off = { ...festivalDefaults, ...old, midAutumn: false };
    expect(setTownFestivals(root, off).festivals).toEqual(off);
    expect(fs.readFileSync(townFile(root), 'utf8')).toBe(legacy);
    expect(JSON.parse(legacy).festivals).toEqual(old);
    setTownFestivals(root, { ...old, enabled: false });
    expect(readTown(root).festivals).toEqual({ ...off, enabled: false });
    expect(readDiary(root).lunar).toEqual({ springFestival: true, midAutumn: false });
});

function checkPositions(residents: ReturnType<TownScene['step']>['residents']) {
    for (const actor of residents) {
        const hit = townHit({ x: actor.x, y: actor.y - 20 }, residents, 0);
        if (!townWalkable(actor) || hit?.kind !== 'resident' || hit.id !== actor.id)
            throw Error('Inaccessible: ' + actor.id);
        if (residents.some(b => b !== actor && Math.abs(actor.x - b.x) < 42 && Math.abs(actor.y - b.y) < 46))
            throw Error('Overlap: ' + actor.id);
    }
}

test.each([
    [spring, 'reunion', table, 8600, 3],
    [moon, 'moon', scope, 7600, 2],
] as const)(
    '%s: empty, solo, pair and full casts share one completion gate with reduced motion',
    (start, chapter, item, duration, cap) => {
        const empty = town(0);
        expect(empty.step(start)).toMatchObject({ residents: [], festival: { chapter } });
        expect(empty.watch(start, 11000)).toEqual([]);
        const busy = town();
        expect(busy.watch(start, 11000, { view: { ...busy.view, speakers: { g: busy.ids } } })).toEqual([]);
        for (const n of [1, 2, 3, 28])
            for (const reduce of [false, true]) {
                for (const slot of n === 28 ? townSlots : [undefined]) {
                    const { step, ids } = town(n);
                    const tick = (ms: number) =>
                        step(start + ms, { items: slot ? [{ ...item, slot }] : [], reduce });
                    expect(tick(0).story).toBeUndefined();
                    const first = tick(1200);
                    expect(first.story).toMatchObject({ chapter, members: ids.slice(0, cap) });
                    expect(first.festival?.slot).toBe(slot ?? 'park-2');
                    for (let ms = 0; ms < duration; ms += 100) {
                        const frame = tick(1200 + ms);
                        if (reduce) expect(frame.residents).toEqual(first.residents);
                        expect(frame.event).toBeUndefined();
                        checkPositions(frame.residents);
                    }
                    const end = tick(1200 + duration);
                    expect(end.event).toMatchObject({
                        chapter,
                        kind: 'festival',
                        at: start + 1200 + duration,
                    });
                    expect(isTownEvent(end.event)).toBe(true);
                    expect(tick(1200 + duration).event).toBeUndefined();
                }
            }
    },
);

test('a late reunion never invents a prior day, repeats after rollback or modifies the old journal', () => {
    const root = folder(),
        { ids, save } = town(3);
    placeTown(root, loanTable, 'park-2');
    const [legacy] = town(3).watch(at('2026-12-25'), 12000, { items: [table] });
    save(root, legacy);
    const original = fs.readFileSync(townFile(root), 'utf8');
    const [event] = town(3).watch(at('2027-02-08'), 10000);
    const first = save(root, event);
    expect(first.journal[1]).toMatchObject({
        day: '2027-02-08',
        chapters: [{ chapter: 'reunion', members: ids }],
    });
    expect(save(root, { ...event, at: spring })).toEqual(first);
    expect(save(root, event)).toEqual(first);
    const [solo] = town(1).watch(moon, 9000);
    expect(save(root, solo).journal).toHaveLength(3);
    setTownFestivals(root, { ...festivalDefaults, midAutumn: false });
    expect(readTown(root).journal).toHaveLength(3);
    expect(fs.readFileSync(townFile(root), 'utf8')).toBe(original);
    expect(readDiary(root).journal.map(e => e.occasion)).toEqual(['spring-festival:2027', 'mid-autumn:2027']);
    expect(town(3).watch(at('2027-02-08'), 11000, first)).toEqual([]);
});

test('a full park can host three people around a working bystander; a festival has first choice of free guests', () => {
    const { step, s, ids, view } = town(28);
    finish(s, ids[1], spring - 5000);
    const busy = { ...view, speakers: { g: [ids[0]] } };
    const tick = (ms: number) => step(spring + ms, { items: [table], view: busy });
    const initial = tick(0);
    expect(initial.story).toBeUndefined();
    expect(initial.residents[0]).toMatchObject({ sign: '…', working: true });
    for (let ms = 1200; ms < 9800; ms += 80) {
        const frame = tick(ms);
        expect(frame.story).toMatchObject({ kind: 'festival', members: ids.slice(1, 4) });
        expect(frame.residents[0]).toEqual(initial.residents[0]);
        checkPositions(frame.residents);
    }
    expect(tick(9800).event).toMatchObject({ chapter: 'reunion' });
});

test('no settlement on the last frame after moving the telescope, closing, changing group, clock jumps or disabling', () => {
    for (const change of [
        { visible: false },
        { items: [] },
        { group: undefined },
        { now: moon - 1 },
        { now: moon + 50000 },
        { now: at('2027-09-16') },
        { festivals: { ...festivalDefaults, midAutumn: false } },
    ]) {
        const { step } = town();
        for (const ms of [0, 1200, 5200, 8700]) step(moon + ms, { items: [scope] });
        const frame = step(moon + 8800, { items: [scope], ...change });
        expect(frame.event).toBeUndefined();
        expect(frame.story).toBeUndefined();
    }
    const { step } = town(3);
    const midnight = at('2027-02-07', 0);
    for (const ms of [-9800, -8600, -4500, -1]) step(midnight + ms);
    expect(step(midnight).event).toBeUndefined();
    expect(step(midnight + 1200).story).toMatchObject({ chapter: 'reunion', at: midnight + 1200 });
});

test.each([false, true])('work victory, stretch, tea and just one local page (reduced: %s)', reduce => {
    const { step, s, ids, group, save } = town();
    const root = folder();
    const fail = vi.fn(() => {
        throw Error('A local story cannot send anything');
    });
    vi.stubGlobal('fetch', fail);
    vi.stubGlobal('window', { coop: new Proxy({}, { get: fail }) });
    Object.defineProperty(group, 'messages', { get: fail });
    finish(s, ids[0]);
    const tick = (ms: number) => step(noon + ms, { reduce });
    expect(tick(0).residents[0]).toMatchObject({ anim: 'cheer', working: true });
    expect(tick(2000).story).toBeUndefined();
    const pause = tick(3000);
    expect(pause.story).toMatchObject({ kind: 'afterWork', chapter: 'breathe', members: ids });
    expect(pause.residents[0].anim).toBe(reduce ? 'tea' : 'stretch');
    const tea = tick(6500);
    expect(tea.residents.map(a => a.anim)).toEqual(['tea', 'tea']);
    if (reduce) expect(tea.residents).toEqual(pause.residents);
    expect(tick(9399).event).toBeUndefined();
    const event = tick(9400).event!;
    expect(event).toMatchObject({ kind: 'afterWork', occasion: 'D:2027-05-03' });
    const state = save(root, event);
    expect(save(root, { ...event, at: event.at + 600000 })).toEqual(state);
    const raw = fs.readFileSync(diaryFile(root), 'utf8');
    expect(raw).not.toMatch(
        /not-for-diary|worker-|thread|title|text|status|model|prompt|quota|message|project|turnId/,
    );
    expect(fs.readdirSync(root)).toEqual(['town-diary.json']);
    expect(fail).not.toHaveBeenCalled();
    expect(tick(9800).story).toBeUndefined();
});

test.each(['approval', 'question', 'busy', 'verify', 'typing', 'speaker', 'running', 'failed'] as const)(
    '%s overrides a rest on its final tick even with reduced motion',
    kind => {
        const { step, s, ids, view } = town();
        const thread = finish(s, ids[0]),
            id = thread.id;
        for (const ms of [0, 3000, 6000, 9399]) step(noon + ms, { reduce: true });
        const active: Snapshot = { ...s };
        const next = { ...view };
        if (kind === 'typing') next.typing = { g: ids[0] };
        else if (kind === 'speaker') next.speakers = { other: [ids[0]] };
        else if (kind === 'busy') active.busyThreads = [id];
        else if (kind === 'verify') active.verifyingThreads = [id];
        else if (kind === 'running') active.logs = { [id]: [{ ...s.logs[id][0], at: noon + 9399 }] };
        else {
            if (kind === 'failed')
                active.logs = { [id]: [s.logs[id][0], { ...s.logs[id][1], data: { status: 'failed' } }] };
            active.inbox = [
                {
                    kind,
                    id: 'i',
                    key: 'k',
                    thread: id,
                    title: '',
                    at: noon + 9399,
                    detail: '',
                    state: 'open',
                },
            ];
        }
        const frame = step(noon + 9400, { s: active, view: next, reduce: true });
        expect(frame.event).toBeUndefined();
        expect(frame.story).toBeUndefined();
        const [worker] = frame.residents;
        expect(worker.working).toBe(true);
        if (kind !== 'running')
            expect(worker.sign).toBe(
                kind === 'approval' ? '!' : kind === 'question' ? '?' : kind === 'failed' ? '×' : '…',
            );
        expect(townHit({ x: worker.x, y: worker.y - 20 }, frame.residents, 0)).toEqual({
            kind: 'resident',
            id: ids[0],
        });
        if (kind !== 'typing' && kind !== 'speaker') expect(frame.members[0].thread).toBe(id);
    },
);

test('only fresh matching completions qualify: short assignment and verified turns can rest, not write', () => {
    const completion = (duration: number, status = 'completed') => {
        const t = town(1);
        const th = finish(t.s, t.ids[0], noon, duration, status);
        const rows = t.s.logs[th.id];
        const eligible = (now = noon + 3000) => townRoster(t.s, t.group, t.view, now).finishes.get(t.ids[0]);
        return { ...t, th, rows, eligible };
    };
    expect(completion(59999).eligible()).toBeUndefined();
    expect(completion(60000).eligible()).toMatchObject({ long: false });
    expect(completion(600000).eligible()).toMatchObject({ long: false });
    expect(completion(600001).eligible()).toMatchObject({ long: true });
    for (const status of ['stopped', 'failed']) expect(completion(610000, status).eligible()).toBeUndefined();
    const a = completion(1000);
    a.th.assignment = 'a';
    expect(a.eligible()).toBeUndefined();
    const { task, history } = flowP0({ island: a.th.island, project: a.th.project });
    a.th.task = task.id;
    const row = history[1];
    row.id = a.th.assignment;
    Object.assign(row.attempts[0], {
        thread: a.th.id,
        turns: [a.rows[0].turnId],
        startedAt: a.rows[0].at,
        endedAt: noon,
    });
    a.s.state.tasks.push(task);
    expect(a.eligible()).toMatchObject({ long: false });
    expect(a.step(noon + 3000).story).toMatchObject({ chapter: 'breathe', members: a.ids });
    expect(a.step(noon + 8000).event).toBeUndefined();
    const b = completion(500);
    b.rows.push({ ...b.rows[1], seq: 3, kind: 'verify', at: noon + 2000, data: { status: 'passed' } });
    expect(b.eligible()?.at).toBe(noon + 2000);
    expect(b.eligible(noon + 93000)).toBeUndefined();
    b.rows[2].data = { status: 'failed' };
    expect(b.eligible()).toBeUndefined();
    b.rows[1].turnId = 'mismatch';
    expect(b.eligible()).toBeUndefined();
    const c = completion(601000);
    expect(c.step(noon + 61000).story).toBeUndefined();
    const d = completion(601000);
    expect(d.step(noon + 3000).story?.kind).toBe('afterWork');
    expect(d.step(noon + 20000).story).toBeUndefined();
    expect(d.step(noon + 20100).event).toBeUndefined();
});

test('solo rest is visible every time but only a solo group keeps one page per civil week', () => {
    const root = folder();
    function rest(day: string, count = 1) {
        const t = town(count),
            start = at(day);
        if (count > 1) t.view.typing.g = t.ids[1];
        finish(t.s, t.ids[0], start);
        const input = { journal: readTown(root).journal };
        expect(t.step(start + 3000, input).story).toMatchObject({
            kind: 'afterWork',
            chapter: 'breathe',
            members: [t.ids[0]],
        });
        return { ...t, event: t.step(start + 8000, input).event };
    }
    const first = rest('2027-05-03');
    const state = first.save(root, first.event!);
    expect(state.journal).toHaveLength(1);
    const again = rest('2027-05-09');
    expect(again.event).toBeUndefined();
    const replay: StoryEvent = {
        kind: 'afterWork',
        group: 'g',
        members: again.ids,
        chapter: 'breathe',
        occasion: 'D:2027-05-09',
        at: at('2027-05-09'),
    };
    expect(again.save(root, replay)).toEqual(state);
    const busy = rest('2027-05-10', 2);
    expect(busy.event).toBeUndefined();
    expect(busy.save(root, { ...replay, occasion: 'D:2027-05-10', at: at('2027-05-10') })).toEqual(state);
    const next = rest('2027-05-10');
    expect(next.save(root, next.event!).journal).toHaveLength(2);
});

test('two finishes within 90 s, a clear late night and a wet evening choose distinct quiet endings', () => {
    const duo = town(3);
    finish(duo.s, duo.ids[1], noon - 80000, 60000);
    finish(duo.s, duo.ids[0], noon, 60100);
    const high = duo.step(noon + 3000, { reduce: true });
    expect(high.story).toMatchObject({ chapter: 'highfive', members: duo.ids.slice(0, 2) });
    expect(high.residents.map(a => a.anim)).toEqual(['highfive', 'highfive', 'idle']);
    expect(duo.step(noon + 7800).event).toBeUndefined();
    expect(duo.step(noon + 9800).event).toMatchObject({ chapter: 'highfive' });
    for (const start of [dry, wet]) {
        const t = town(1);
        finish(t.s, t.ids[0], start);
        const frame = t.step(start + 3000, { reduce: true, items: [scope] });
        expect(frame.residents[0].anim).toBe(start === dry ? 'stargaze' : 'tea');
        expect(frame.story).toMatchObject({ chapter: start === dry ? 'nightSky' : 'breathe' });
    }
});

test('newer stops supersede an older success, and a hidden interval does not reset the five-minute cooldown', () => {
    const t = town();
    const old = finish(t.s, t.ids[0], noon - 23000);
    const newer = finish(t.s, t.ids[1], noon, 3000, 'stopped');
    newer.island = old.island;
    for (const threads of [
        [old, newer],
        [newer, old],
    ]) {
        const s = { ...t.s, state: { ...t.s.state, threads } };
        expect(townRoster(s, t.group, t.view, noon + 3000).finishes.size).toBe(0);
    }
    const solo = town(1);
    finish(solo.s, solo.ids[0], noon, 60000);
    expect(solo.step(noon + 3000).story?.kind).toBe('afterWork');
    expect(solo.step(noon + 4000, { visible: false }).event).toBeUndefined();
    solo.step(noon + 90000);
    const again = town(1);
    finish(again.s, again.ids[0], noon + 90100, 60000);
    expect(solo.step(noon + 93100, { s: again.s }).story?.kind).not.toBe('afterWork');
    solo.step(noon + 310000);
    const later = town(1);
    finish(later.s, later.ids[0], noon + 310100, 60000);
    expect(solo.step(noon + 313100, { s: later.s }).story?.kind).toBe('afterWork');
});

test('moving a plant during a meeting or resuming on a new day never creates an unseen daily page', () => {
    for (const change of [{ items: [] }, { visible: false }, { now: at('2027-05-04') }]) {
        const t = town();
        const events = t.watch(noon, 24900, { items: [pot] });
        expect(events.find(e => e.kind === 'encounter')).toBeUndefined();
        expect(t.step(noon + 24900, { items: [pot] }).story).toMatchObject({ chapter: 'garden' });
        const last = t.step(noon + 25000, { items: [pot], ...change });
        expect(last.event).toBeUndefined();
        expect(last.story).toBeUndefined();
    }
});

test('reading off-screen cancels the last frame, and returning starts a full new stay', () => {
    const t = town();
    const input = { items: [pot], reduce: true };
    t.watch(noon, 24900, input);
    expect(t.step(noon + 24999, input).story).toMatchObject({ chapter: 'garden' });
    expect(t.watch(noon + 25000, 25000, { ...input, visible: false })).toEqual([]);
    const start = noon + 50000;
    expect(t.watch(start, 24900, input)).toEqual([]);
    expect(t.step(start + 24999, input).event).toBeUndefined();
    expect(t.step(start + 25000, input).event).toMatchObject({ chapter: 'garden', at: start + 25000 });
});

test('a visitor leaves tea without displacing a sleeping resident, obscuring the sign or making a record', () => {
    const { s, ids, step } = town(28);
    const th = finish(s, ids[0], noon, 1000, 'limit');
    s.inbox = [
        { id: 'i', key: 'k', thread: th.id, kind: 'limit', at: noon, state: 'open', detail: '', title: '' },
    ];
    const first = step(noon);
    expect(first.residents[0]).toMatchObject({ working: true, sign: 'z', anim: 'sleep' });
    for (let ms = 0; ms <= 5000; ms += 100) {
        const tick = step(noon + ms);
        expect(tick.residents[0]).toEqual(first.residents[0]);
        checkPositions(tick.residents);
        if (ms === 1800) expect(tick.residents.some(a => a.anim === 'deliver')).toBe(true);
        expect(tick.event).toBeUndefined();
        expect(tick.story).toBeUndefined();
    }
});

test.each([
    [noon, [], 'stroll'],
    [noon, [pot], 'garden'],
    [dry, [fire, pot], 'fireside'],
    [wet, [fire, pot], 'garden'],
] as const)(
    'neighbours initiate one meeting after the weekly welcome at %i with %j',
    (start, items, chapter) => {
        const { step } = town(4);
        const tick = (ms: number) => step(start + ms, { items, reduce: true });
        for (let ms = 0; ms < 18000; ms += 1000) tick(ms);
        const greeting = tick(18000);
        expect(greeting.story).toMatchObject({ chapter, kind: 'encounter' });
        expect(tick(22000).residents).toEqual(greeting.residents);
        expect(tick(24999).event).toBeUndefined();
        const visit = tick(25000).event;
        expect(visit).toMatchObject({ chapter, kind: 'encounter' });
        expect(isTownEvent(visit)).toBe(true);
        for (let ms = 26000; ms <= 130000; ms += 1000) expect(tick(ms).event?.kind).not.toBe('encounter');
    },
);

test('only prior, same-group guests can return an invitation; a resident sees only their own chapters', () => {
    const root = folder(),
        { save, ids } = town(3);
    const pair = ids.slice(0, 2);
    for (const [day, members] of [
        ['2026-12-24', pair],
        ['2026-12-26', ids.slice(1)],
    ] as const) {
        const [e] = town(2).watch(at(day), 12000);
        save(root, { ...(e as StoryEvent), members });
    }
    const { journal } = readTown(root);
    const { pages, friend } = residentPages(journal, 'g', ids[0]);
    expect(pages).toMatchObject([{ chapters: [{ chapter: 'exchange' }] }]);
    expect(friend).toMatchObject([ids[1], { visits: 1 }]);
    expect(residentPages(journal, 'g', ids[1]).pages).toMatchObject([
        { chapters: [{ chapter: 'exchange' }, { chapter: 'reply' }] },
    ]);
    expect(residentPages(journal, 'elsewhere', ids[1]).pages).toEqual([]);
    const free = ids.map(id => ({ id }));
    expect(returnVisit(journal, 'g', '2026-12-24', free)).toBeUndefined();
    expect(returnVisit(journal, 'g', '2026-12-25', free)).toEqual([free[1], free[0]]);
    expect(returnVisit(journal, 'other', '2027-05-03', free)).toBeUndefined();
    expect(returnVisit(journal, 'g', '2027-05-03', free.slice(0, 1))).toBeUndefined();
    const next = town(3);
    next.watch(noon, 17900, { journal });
    const greeting = next.step(noon + 18000, { journal });
    expect(greeting.returning).toBe(true);
    expect(greeting.story?.members).toEqual([ids[2], ids[1]]);
    next.step(noon + 22000, { journal });
    const event = next.step(noon + 25000, { journal }).event!;
    expect(event.kind).toBe('encounter');
    expect(event).not.toHaveProperty('returning');
    const updated = save(root, event);
    expect(residentPages(updated.journal, 'g', ids[2]).friend).toMatchObject([ids[1], { visits: 2 }]);
});

function furnished() {
    const root = folder(),
        { ids, s } = town();
    const ctx = (id: string) => ({ id, islands: s.settings.islands, balance: 500, now: 1 });
    let life = purchase(emptyLife(), 'books', ids[0], ctx('book'));
    life = purchase(life, 'books', ids[1], ctx('another'));
    life = purchase(life, 'flowerPot', ids[0], ctx('pot'));
    life = purchase(life, 'campfire', ids[0], ctx('fire'));
    life = purchase(life, 'telescope', ids[0], ctx('scope'));
    life = purchase(life, 'tea', 'astra', ctx('gift'));
    // Receipt with no display row, plus a legacy display without a receipt.
    life.placements = life.placements.filter(p => p.item !== 'telescope');
    life.placements.push({ item: 'bench', island: ids[1], at: 5 });
    saveLife(root, life);
    return { root, ids, life, ctx, s };
}

test('the real buying path rejects a duplicate even with ample balance while a new purchase still works', () => {
    const { root, ids, s } = furnished();
    const owner = finish(s, ids[0]);
    for (let i = 0; i < 100; i++)
        s.logs[owner.id].push({
            threadId: owner.id,
            turnId: 'credit' + i,
            seq: i + 3,
            at: noon + i + 1,
            kind: 'verify',
            data: { status: 'passed' },
        });
    const balanceBefore = spent(lifeState(root, s));
    placeTown(root, 'scope', 'park-2');
    placeTown(root, 'book', 'room-right');
    const before = fs.readFileSync(lifeFile(root), 'utf8');
    for (const key of ['telescope', 'books']) expect(() => buyLife(root, s, key, ids[0])).toThrow();
    expect(fs.readFileSync(lifeFile(root), 'utf8')).toBe(before);
    const bought = buyLife(root, s, 'teaTable', ids[0]);
    expect(spent(bought)).toBe(balanceBefore + 50);
    expect(readTown(root).rooms?.find(i => i.id === 'book')?.room).toBe('room-right');
    expect(lifePlacements(root).some(p => p.item === 'telescope')).toBe(false);
});

test('old purchases and placement-only pieces are never charged twice or duplicated when furnishing either scene', () => {
    const { root, ids, life, ctx } = furnished();
    const before = fs.readFileSync(lifeFile(root), 'utf8');
    expect(lifePlacements(root)).toEqual(ownedDecor(life));
    expect(readTown(root).rooms?.map(i => i.id)).toEqual(['book', 'another', 'pot', 'scope']);
    placeTown(root, 'book', 'room-left');
    placeTown(root, 'another', 'room-left');
    placeTown(root, 'pot', 'room-right');
    placeTown(root, 'fire', 'park-3');
    const state = placeTown(root, 'scope', 'park-2');
    expect(placeTown(root, 'pot', 'room-right')).toEqual(state);
    expect(lifePlacements(root)).toEqual([
        { item: 'books', island: ids[0], at: 1, room: 'room-left' },
        { item: 'books', island: ids[1], at: 1, room: 'room-left' },
        { item: 'flowerPot', island: ids[0], at: 1, room: 'room-right' },
        { item: 'bench', island: ids[1], at: 5 },
    ]);
    for (const [id, slot] of [
        ['book', 'park-1'],
        ['book', 'room-right'],
        ['pot', 'park-1'],
        ['fire', 'room-left'],
        [loanTable, 'room-right'],
        ['gift', 'room-right'],
        ['scope', 'room-left'],
        ['bench', 'room-right'],
        ['pot', 'room-middle'],
        ['pot', '__proto__'],
    ])
        expect(() => placeTown(root, id, slot)).toThrow();
    expect(readTown(root)).toEqual(state);
    for (const p of ownedDecor(life))
        expect(() => purchase(readLife(root), p.item, p.island, ctx('duplicate'))).toThrow();
    const next = folder();
    for (const file of [lifeFile, townFile, diaryFile]) fs.copyFileSync(file(root), file(next));
    expect(readTown(next)).toEqual(state);
    expect(lifePlacements(next)).toEqual(lifePlacements(root));
    placeTown(next, 'pot', null);
    placeTown(next, 'pot', 'park-1');
    placeTown(next, 'scope', null);
    placeTown(next, 'scope', 'room-right');
    expect(lifePlacements(next).filter(p => p.item === 'telescope')).toMatchObject([{ room: 'room-right' }]);
    for (const id of ['book', 'another', 'pot', 'scope', 'fire']) placeTown(next, id, null);
    expect(lifePlacements(next)).toEqual(ownedDecor(life));
    expect(spent(readLife(next))).toBe(spent(life));
    expect(fs.readFileSync(lifeFile(next), 'utf8')).toBe(before);
});

test('an older park move wins over a stale room and a damaged sidecar never damages the original ledger', () => {
    const { root, life } = furnished();
    placeTown(root, 'scope', 'room-left');
    fs.writeFileSync(townFile(root), JSON.stringify({ positions: { 'park-3': 'scope' }, journal: [] }));
    const state = readTown(root);
    expect(state.rooms?.find(i => i.id === 'scope')?.room).toBeUndefined();
    expect(state.items.find(i => i.id === 'scope')?.slot).toBe('park-3');
    placeTown(root, 'scope', null);
    expect(lifePlacements(root)).toEqual(ownedDecor(life));
    expect(readDiary(root).rooms).toEqual([]);
    const damaged = JSON.stringify({ rooms: [{ id: loanTable, slot: 'room-left' }], journal: [] });
    fs.writeFileSync(diaryFile(root), damaged);
    expect(readDiary(root)).toEqual({ rooms: [], journal: [] });
    const backup = fs.readdirSync(root).find(name => /^town-diary\.bad-/.test(name));
    expect(fs.readFileSync(path.join(root, backup!), 'utf8')).toEqual(damaged);
    expect(readLife(root)).toEqual(life);
    expect(fs.existsSync(townFile(root))).toBe(true);
});

test('an RC5 park edit preserves new furnishings outside the conflicting plot and never duplicates a receipt', () => {
    const { root, life } = furnished();
    placeTown(root, loanTable, 'park-2');
    const original = fs.readFileSync(townFile(root), 'utf8');
    placeTown(root, 'fire', 'park-1');
    placeTown(root, 'pot', 'park-3');
    expect(fs.readFileSync(townFile(root), 'utf8')).toBe(original);
    expect(readDiary(root).park).toEqual({ 'park-1': 'fire', 'park-3': 'pot' });
    const older = { positions: { 'park-2': loanTable, 'park-1': 'scope' }, journal: [] };
    fs.writeFileSync(townFile(root), JSON.stringify(older));
    expect(
        readTown(root)
            .items.filter(i => i.slot)
            .map(i => i.id),
    ).toEqual([loanTable, 'pot', 'scope']);
    expect(lifePlacements(root).some(p => p.item === 'campfire')).toBe(true);
    expect(lifePlacements(root).some(p => p.item === 'flowerPot')).toBe(false);
    expect(() => placeTown(root, 'fire', 'park-3')).toThrow();
    placeTown(root, 'scope', null);
    expect(readDiary(root).park).toEqual({ 'park-3': 'pot' });
    placeTown(root, 'fire', 'park-1');
    expect(readLife(root)).toEqual(life);
    expect(isTownDiary({ ...readDiary(root), rooms: [{ id: 'pot', slot: 'room-right' }] })).toBe(false);
    expect(isTownDiary({ ...readDiary(root), park: { 'park-2': loanTable } })).toBe(false);
});

test('the store checks the roster, speaking seats, furniture, civil day and exact record shape again', () => {
    const { root } = furnished(),
        { ids, save, view } = town();
    const event: StoryEvent = {
        kind: 'encounter',
        chapter: 'garden',
        group: 'g',
        members: ids,
        occasion: 'D:2027-05-03',
        at: noon,
    };
    for (const value of [
        { ...event, text: 'ignored' },
        { ...event, members: ids.slice(0, 1) },
        { ...event, occasion: 'D:2027-05-04' },
        { ...event, chapter: 'moon' },
        { ...event, members: [...ids, 'extra'] },
        { ...event, members: [ids[0], ids[0]] },
        { ...event, kind: 'afterWork', chapter: 'highfive', members: [ids[0]] },
    ])
        expect(isTownEvent(value)).toBe(false);
    expect(() => save(root, event)).toThrow();
    placeTown(root, 'pot', 'park-2');
    expect(() => save(root, { ...event, members: [ids[0], 'absent'] })).toThrow();
    expect(() => save(root, event, { ...view, typing: { g: ids[1] } })).toThrow();
    expect(() => save(root, event, { ...view, speakers: { g: ids } })).toThrow();
    expect(save(root, event).journal).toHaveLength(1);
    const diary = readDiary(root);
    expect(isTownDiary(diary)).toBe(true);
    expect(isTownDiary({ ...diary, messages: [] })).toBe(false);
    expect(isTownDiary({ ...diary, journal: [...diary.journal, ...diary.journal] })).toBe(false);
    expect(isTownDiary({ ...diary, rooms: [{ id: 'pot', slot: 'room-left', label: 'extra' }] })).toBe(false);
    setTownFestivals(root, { ...festivalDefaults, midAutumn: false });
    const [festival] = town().watch(moon, 9000);
    expect(() => save(root, festival)).toThrow();
});

test.each([false, true])(
    'room wind-down uses its actual books, yields to work and never resumes across sleep (reduced: %s)',
    reduce => {
        const {
            ids: [id],
            s,
        } = town(1);
        const th = finish(s, id);
        s.placements = [
            { item: 'books', island: id, room: 'room-right', at: 1 },
            { item: 'flowerPot', island: 'away', room: 'room-left', at: 1 },
        ];
        const first = roomScene(s, id, noon, newRoom(id, noon, reduce));
        expect(first.decor).toHaveLength(1);
        const calm = roomScene(s, id, noon + 3000, first.memory);
        const figure = (scene: typeof calm) => scene.figures.find(f => f.kind === 'main')!;
        expect(figure(calm).anim).toBe(reduce ? 'read' : 'stretch');
        const reading = roomScene(s, id, noon + 4500, calm.memory);
        expect(figure(reading).anim).toBe('read');
        if (reduce) expect(reading.loop).toBe(false);
        for (const flag of ['verifyingThreads', 'busyThreads']) {
            const next = roomScene({ ...s, [flag]: [th.id] }, id, noon + 4600, {
                ...reading.memory,
                poke: { key: 'main', at: noon + 4550 },
            });
            expect(figure(next)).toMatchObject({
                sign: '…',
                thread: th,
                anim: flag === 'verifyingThreads' ? 'test' : 'think',
            });
            expect(next.memory.rest).toBeUndefined();
        }
        expect(roomScene(s, id, noon + 23000, first.memory).memory.rest).toBeUndefined();
        expect(
            roomScene(s, id, noon + 3000, { ...first.memory, observed: noon + 3010 }).memory.rest,
        ).toBeUndefined();
    },
);

test('the room shelf and actual room use the same two ledges off every walking floor', () => {
    for (const room of rooms)
        for (const slot of roomSlots) {
            const [x, y] = roomSpot(room.key, slot);
            expect(pointInPolygon([x, y], floorPolygon(room)), room.key + slot).toBe(false);
            for (const piece of shop) {
                if (piece.kind !== 'decor') continue;
                const [art] = roomDecor(room.key, [{ item: piece.id, room: slot }]);
                if (piece.id === 'campfire') expect(art).toBeUndefined();
                else {
                    expect(art.left).toBeGreaterThanOrEqual(0);
                    expect(art.top).toBeGreaterThanOrEqual(0);
                    expect(art.left + art.width).toBeLessThanOrEqual(room.size[0]);
                    expect(art.top + art.height).toBe(y);
                    expect(art.image).toBeTruthy();
                }
            }
        }
});

test('ten independent shop thumbnails and all new journal variants render in eight languages', () => {
    const html = shop.map(i => renderToStaticMarkup(createElement(Thumb, { id: i.id })));
    expect(new Set(html).size).toBe(shop.length);
    expect(html.filter(s => s.includes('<svg'))).toHaveLength(4);
    expect(html.filter(s => s.includes('<img'))).toHaveLength(6);
    for (const [chapter, sizes] of [
        ['reunion', [1, 2, 3]],
        ['moon', [1, 2]],
        ['breathe', [1, 2]],
        ['nightSky', [1, 2]],
        ['highfive', [2]],
        ['garden', [2]],
        ['fireside', [2]],
        ['stroll', [2]],
    ] as const)
        for (const size of sizes) {
            const day = '2027-05-03';
            const entry: TownEntry = {
                id: 'entry',
                group: 'g',
                day,
                at: noon,
                occasion: 'D:' + day,
                kind:
                    chapter === 'reunion' || chapter === 'moon'
                        ? 'festival'
                        : ['breathe', 'nightSky', 'highfive'].includes(chapter)
                          ? 'afterWork'
                          : 'encounter',
                chapters: [
                    {
                        chapter,
                        day,
                        at: noon,
                        members: ['a', 'b', 'c'].slice(0, size),
                        characters: ['astra', 'opus', 'sol'].slice(0, size),
                    },
                ],
            };
            for (const lang of languages) {
                const output = renderToStaticMarkup(
                    createElement(
                        LanguageContext.Provider,
                        { value: lang },
                        createElement(JournalPage, { entry, lang }),
                    ),
                );
                expect(output).not.toMatch(/town\.|undefined|\{(first|second|third)\}/);
                expect(output).toMatch(/<p>[^<]+<\/p>/);
            }
        }
});
