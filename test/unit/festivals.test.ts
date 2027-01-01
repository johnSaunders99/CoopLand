import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults } from '../../src/main/store';
import { lifeFile, townFile } from '../../src/main/life';
import { placeTown, readTown, rememberTown, setTownFestivals } from '../../src/main/town';
import { festivalDefaults, festivalOn, hostOrder, townDay, weekKey } from '../../src/shared/festivals';
import { emptyGroups, type Group, type GroupView } from '../../src/shared/group-chat';
import {
    isTownData,
    isTownEvent,
    loanTable,
    type Encounter,
    type StoryEvent,
    type TownItem,
} from '../../src/shared/town';
import type { Snapshot, Thread } from '../../src/shared/types';
import { JournalPage } from '../../src/renderer/islands/TownPage';
import { TownScene } from '../../src/renderer/islands/town-scene';
import { townHit, townWalkable } from '../../src/renderer/islands/town-map';

const at = (day: string) => new Date(day + 'T12:00:00').getTime();
const table: TownItem = { id: loanTable, item: 'teaTable', slot: 'park-1' };
const pro = '["account","deepseek-pro"]',
    flash = '["account","deepseek-flash"]';
const pair = ['reef/deepseek_pro', 'reef/deepseek_flash'];
type Input = Parameters<TownScene['step']>[0];

function island(n = 2) {
    const settings = defaults('zh-TW');
    const ids = Array.from({ length: n }, (_, i) => pair[i] ?? 'coast' + i);
    settings.islands = [
        {
            ...settings.islands[0],
            id: 'reef',
            provider: 'acp',
            preset: 'dsh',
            model: pro,
            workerModel: flash,
        },
        ...ids.slice(2).map(id => ({ ...settings.islands[0], id })),
    ];
    const group: Group = {
        id: 'g',
        members: ids,
        title: '',
        messages: [],
        createdAt: 0,
        pins: [],
        sessions: {},
        seq: 0,
    };
    const view: GroupView = { ...emptyGroups(), groups: [group], typing: {} };
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        inbox: [],
        waits: {},
        minuteMs: 60000,
        logs: {},
        models: {},
    };
    const scene = new TownScene(() => 0);
    function step(now: number, changes: Partial<Input> = {}) {
        return scene.step({
            s,
            view,
            group,
            items: [],
            now,
            visible: true,
            reduce: false,
            festivals: festivalDefaults,
            ...changes,
        });
    }
    function watch(day: string, changes: Partial<Input> = {}) {
        const events: Encounter[] = [];
        for (let ms = 0; ms <= 12000; ms += 100) {
            const { event } = step(at(day) + ms, changes);
            if (event) events.push(event);
        }
        return events;
    }
    return { step, watch, settings, s, group, view, ids };
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

test('local dates include both ends, with January belonging to the year the gathering started', () => {
    const christmas = 'christmas:2026',
        newYear = 'new-year:2026';
    for (const [day, chapter, occasion] of [
        ['2026-12-23'],
        ['2026-12-24', 'exchange', christmas],
        ['2026-12-25', 'exchange', christmas],
        ['2026-12-26', 'reply', christmas],
        ['2026-12-30', 'reply', christmas],
        ['2026-12-31', 'wish', newYear],
        ['2027-01-01', 'first-tea', newYear],
        ['2027-01-02', 'first-tea', newYear],
        ['2027-01-03'],
    ])
        expect(festivalOn(townDay(at(day)))).toEqual(chapter ? { chapter, occasion } : undefined);
    expect(festivalOn('2026-12-26', { ...festivalDefaults, christmas: false })).toBeUndefined();
    expect(festivalOn('2026-12-31', { ...festivalDefaults, christmas: false })?.chapter).toBe('wish');
    expect(festivalOn('2027-01-01', { ...festivalDefaults, newYear: false })).toBeUndefined();
});

test.each([
    ['2026-12-24', 'exchange', 8600, 10200],
    ['2026-12-27', 'reply', 6800, 7800],
    ['2026-12-31', 'wish', 6400, 8600],
    ['2027-01-02', 'first-tea', 6000, 6600],
] as const)(
    '%s: empty, busy, solo, pair and full island keep the full observed duration',
    (day, chapter, solo, duo) => {
        const start = at(day);
        expect(island(0).watch(day)).toEqual([]);
        const busy = island();
        expect(busy.watch(day, { view: { ...busy.view, typing: { a: pair[0], b: pair[1] } } })).toEqual([]);
        expect(busy.step(start, { group: undefined })).toMatchObject({
            residents: [],
            festival: { chapter },
        });
        for (const n of [1, 2, 28])
            for (const reduce of [false, true]) {
                const { step, ids } = island(n);
                const duration = n === 1 ? solo : duo;
                const tick = (ms: number) => step(start + ms, { reduce });
                expect(tick(0).story).toBeUndefined();
                const first = tick(1200);
                expect(first.story).toMatchObject({ kind: 'festival', chapter, members: ids.slice(0, 2) });
                for (let ms = 0; ms < duration; ms += 100) {
                    const frame = tick(1200 + ms);
                    expect(frame.event).toBeUndefined();
                    if (reduce) expect(frame.residents).toEqual(first.residents);
                    expect(frame.residents).toHaveLength(n);
                    for (const actor of frame.residents) {
                        if (!townWalkable(actor)) throw Error(JSON.stringify(actor));
                        const hit = townHit({ x: actor.x, y: actor.y - 20 }, frame.residents, 0);
                        if (hit?.kind !== 'resident' || hit.id !== actor.id)
                            throw Error('Obscured ' + actor.id);
                        if (
                            frame.residents.some(
                                b =>
                                    b !== actor &&
                                    Math.abs(actor.x - b.x) < 42 &&
                                    Math.abs(actor.y - b.y) < 46,
                            )
                        )
                            throw Error('Overlap ' + actor.id);
                    }
                }
                const end = tick(1200 + duration);
                expect(end.event).toMatchObject({ kind: 'festival', chapter, at: start + 1200 + duration });
                expect(isTownEvent(end.event)).toBe(true);
                expect(tick(1200 + duration).event).toBeUndefined();
            }
    },
);

test('closing, moving, pausing, changing groups, going backwards or waking never finishes a stale scene', () => {
    const start = at('2026-12-27');
    for (const stop of [
        { visible: false },
        { items: [] },
        { group: undefined },
        { now: start },
        { now: start + 60000 },
        { festivals: { ...festivalDefaults, enabled: false } },
        { festivals: { ...festivalDefaults, christmas: false } },
    ]) {
        const { step } = island();
        for (const t of [0, 1200, 4100, 8900]) step(start + t, { items: [table] });
        const frame = step(start + 9000, { items: [table], ...stop });
        expect(frame.event).toBeUndefined();
        expect(frame.story).toBeUndefined();
        if ('festivals' in stop) expect(frame.festival).toBeUndefined();
    }
    const { step, group } = island();
    const midnight = new Date('2026-12-31T00:00:00').getTime();
    for (const ms of [-9000, -7800, -4900, -100]) expect(step(midnight + ms).festival?.chapter).toBe('reply');
    const next = step(midnight);
    expect(next.event).toBeUndefined();
    expect(next.festival?.chapter).toBe('wish');
    expect(step(midnight + 1200).story?.group).toBe(group.id);
    expect(step(midnight + 1300, { group: { ...group, id: 'second' } }).story).toBeUndefined();
    expect(step(at('2027-01-01')).festival?.chapter).toBe('first-tea');
    expect(step(at('2027-01-03')).festival).toBeUndefined();
});

test.each(['approval', 'question', 'failed', 'running', 'typing'] as const)(
    'real %s interrupts on the last frame; the worker keeps the hit target',
    kind => {
        const { step, s, view } = island();
        const start = at('2026-12-27');
        for (const ms of [0, 1200, 5000, 8900]) step(start + ms);
        const thread: Thread = {
            id: 't',
            title: '',
            project: 'p',
            island: 'reef',
            options: { permission: 'ask', effort: 'high', model: flash },
        };
        const active: Snapshot = {
            ...s,
            state: { ...s.state, threads: [thread] },
            busyThreads: kind === 'running' ? ['t'] : [],
            logs:
                kind === 'failed'
                    ? {
                          t: [
                              {
                                  threadId: 't',
                                  turnId: 'one',
                                  seq: 1,
                                  at: start,
                                  kind: 'turn.started',
                                  data: {},
                              },
                              {
                                  threadId: 't',
                                  turnId: 'one',
                                  seq: 2,
                                  at: start + 8999,
                                  kind: 'turn.ended',
                                  data: { status: 'failed' },
                              },
                          ],
                      }
                    : {},
            inbox:
                kind === 'running' || kind === 'typing'
                    ? []
                    : [
                          {
                              kind,
                              thread: 't',
                              id: 'i',
                              key: 'k',
                              title: '',
                              detail: '',
                              at: start + 8999,
                              state: 'open',
                          },
                      ],
        };
        const changed = { s: active, view: kind === 'typing' ? { ...view, typing: { g: pair[1] } } : view };
        const frame = step(start + 9000, changed);
        expect(frame.event).toBeUndefined();
        const worker = frame.residents[1];
        expect(worker.working).toBe(true);
        expect(worker.sign).toBe(
            kind === 'approval' ? '!' : kind === 'question' ? '?' : kind === 'failed' ? '×' : '…',
        );
        expect(townHit({ x: worker.x, y: worker.y - 57 }, frame.residents, 0)).toEqual({
            kind: 'resident',
            id: pair[1],
        });
        if (kind !== 'typing') expect(frame.members[1].thread).toBe('t');
        expect(step(start + 10000, changed).story?.members).toEqual([pair[0]]);
    },
);

test('Monday rotation is fair, stable on restart and falls through to the next free resident', () => {
    const { ids, view } = island(4);
    const seats = ids.map(id => ({ id }));
    const monday = at('2027-01-04');
    const order = hostOrder(seats, 'g', monday);
    expect(weekKey(monday)).toBe('W:2027-01-04');
    expect(hostOrder([...seats].reverse(), 'g', at('2027-01-10'))).toEqual(order);
    expect(
        new Set(
            [4, 11, 18, 25].map(
                n => hostOrder(seats, 'g', at('2027-01-' + String(n).padStart(2, '0')))[0].id,
            ),
        ),
    ).toEqual(new Set(ids));
    const [event] = island(4).watch('2027-01-06', { view: { ...view, typing: { g: order[0].id } } });
    expect(event).toMatchObject({
        kind: 'host',
        occasion: 'W:2027-01-04',
        members: [order[1].id, expect.any(String)],
    });
    expect(island(1).watch('2027-01-06')).toEqual([]);
    expect(island(1).watch('2027-01-06', { items: [table] })).toMatchObject([
        { kind: 'host', chapter: 'tea' },
    ]);
    expect(
        island().watch('2026-12-25', { festivals: { ...festivalDefaults, enabled: false } }),
    ).toMatchObject([{ kind: 'host' }]);
});

function localStore() {
    const root = tempDir(path.resolve('.cache/test/festivals-'));
    const { settings, view } = island();
    const clock = vi.spyOn(Date, 'now');
    const send = (event: { at: number }) => {
        clock.mockReturnValue(event.at);
        return rememberTown(root, event, settings, {}, view);
    };
    const visit = (day: string, n = 2) => {
        const state = readTown(root);
        return island(n).watch(day, {
            journal: state.journal,
            items: state.items,
            festivals: state.festivals ?? festivalDefaults,
        });
    };
    return { root, send, visit };
}
test.each([
    ['2026-12-24', '2026-12-27', 'christmas:2026', 'exchange', 'reply'],
    ['2026-12-31', '2027-01-01', 'new-year:2026', 'wish', 'first-tea'],
])(
    'one page for %s and %s keeps the real days and actors; replay and rollback are read-only',
    (a, b, occasion, first, second) => {
        const rpc = vi.fn(() => {
            throw Error('Unexpected request');
        });
        vi.stubGlobal('fetch', rpc);
        vi.stubGlobal('window', { coop: new Proxy({}, { get: rpc }) });
        const { root, visit, send } = localStore();
        const [opening] = visit(a, 1);
        send(opening);
        const [follow] = visit(b);
        const saved = send(follow);
        expect(saved.journal).toMatchObject([
            {
                kind: 'festival',
                id: JSON.stringify(['festival', occasion, 'g']),
                day: a,
                chapters: [
                    { chapter: first, day: a, members: [pair[0]], characters: ['deepseek_pro'] },
                    { chapter: second, day: b, members: pair, characters: ['deepseek_pro', 'deepseek'] },
                ],
            },
        ]);
        const html = renderToStaticMarkup(
            createElement(JournalPage, { entry: saved.journal[0], lang: 'zh-TW' }),
        );
        expect(html.match(/<time /g)).toHaveLength(2);
        expect(html.match(/data-testid="town-entry"/g)).toHaveLength(1);
        expect(html).not.toMatch(/town\.tale|\{first\}|\{second\}/);
        const writes = vi.spyOn(fs, 'writeFileSync');
        expect(visit(a)).toEqual([]);
        expect(visit(b)).toEqual([]);
        expect(send(follow)).toEqual(saved);
        expect(send(opening)).toEqual(saved);
        expect(writes).not.toHaveBeenCalled();
        expect(readTown(root)).toEqual(saved);
        expect(fs.readdirSync(root)).toEqual(['town.json']);
        expect(rpc).not.toHaveBeenCalled();
    },
);
test.each([
    ['2026-12-27', '2026-12-25', 'reply'],
    ['2027-01-01', '2026-12-31', 'first-tea'],
])('arriving on %s never writes an earlier chapter', (day, missed, chapter) => {
    const { root, send, visit } = localStore();
    const [event] = visit(day, 1);
    const state = send(event);
    expect(state.journal).toMatchObject([{ day, chapters: [{ day, chapter, members: [pair[0]] }] }]);
    const [earlier] = island().watch(missed);
    expect(send(earlier)).toEqual(state);
    expect(visit(missed)).toEqual([]);
    const html = renderToStaticMarkup(createElement(JournalPage, { entry: state.journal[0], lang: 'zh-TW' }));
    expect(html).toContain(day);
    expect(html).not.toMatch(/心願|禮物/);
    expect(fs.readFileSync(townFile(root), 'utf8')).not.toContain(missed);
});
test('switches survive moving a table and reopening, block stale writes, keep history and leave the wallet alone', () => {
    const { root, visit, send } = localStore();
    const [exchange] = visit('2026-12-24');
    const saved = send(exchange);
    const [reply] = visit('2026-12-28');
    for (const settings of [
        false,
        null,
        { enabled: true },
        { ...festivalDefaults, extra: 'bad' },
        { ...festivalDefaults, newYear: 0 },
    ])
        expect(() => setTownFestivals(root, settings)).toThrow();
    const off = { ...festivalDefaults, christmas: false };
    setTownFestivals(root, off);
    expect(() => send(reply)).toThrow();
    expect(placeTown(root, loanTable, 'park-3').festivals).toEqual(off);
    expect(readTown(root)).toMatchObject({ festivals: off, journal: saved.journal });
    const [weekly] = visit('2026-12-28');
    expect(weekly.kind).toBe('host');
    send(weekly);
    expect(visit('2026-12-29')).toEqual([]);
    const [ny] = visit('2026-12-31');
    expect(ny.kind).toBe('festival');
    setTownFestivals(root, { ...off, enabled: false });
    expect(() => send(ny)).toThrow();
    expect(readTown(root).journal).toHaveLength(2);
    expect(fs.existsSync(lifeFile(root))).toBe(false);
});

test('IPC cannot invent a chapter, copy free text, reuse unknown residents or forge a stored day', () => {
    const { root, send, visit } = localStore();
    const event = visit('2026-12-27')[0] as StoryEvent;
    for (const patch of [
        { chapter: 'exchange' },
        { chapter: 'other' },
        { occasion: 'christmas:2025' },
        { members: [] },
        { members: [pair[0], pair[0]] },
        { members: ['absent'] },
        { members: [...pair, 'extra'] },
        { text: 'message' },
        { characters: ['astra'] },
        { kind: 'host' },
        { at: NaN },
    ])
        expect(() => send({ ...event, ...patch })).toThrow();
    expect(readTown(root).journal).toEqual([]);
    const [page] = send(event).journal;
    if (page.kind === 'tea') throw Error('unexpected tea');
    const [part] = page.chapters;
    for (const chapters of [
        [],
        [part, part],
        [{ ...part, day: '2026-12-24' }],
        [{ ...part, characters: [] }],
        [{ ...part, text: 'x' }],
    ])
        expect(isTownData({ positions: {}, journal: [{ ...page, chapters }] })).toBe(false);
});
