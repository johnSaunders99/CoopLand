import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults } from '../../src/main/store';
import { lifeFile, lifePlacements, readLife, saveLife, townFile } from '../../src/main/life';
import { placeTown, readTown, rememberTown } from '../../src/main/town';
import { emptyLife, purchase, spent } from '../../src/shared/life';
import { loanTable, townEntryId, type TownEvent } from '../../src/shared/town';

const folder = () => tempDir(path.resolve('.cache/test/town-store-'));
afterEach(() => {
    vi.restoreAllMocks();
});

test('the single loan moves, returns and reopens at zero balance without a purchase or a reward', () => {
    const root = folder();
    const initial = { items: [{ id: loanTable, item: 'teaTable' }], journal: [] };
    expect(readTown(root)).toEqual(initial);
    placeTown(root, loanTable, 'park-1');
    const moved = placeTown(root, loanTable, 'park-3');
    expect(moved.items).toEqual([{ id: loanTable, item: 'teaTable', slot: 'park-3' }]);
    expect(placeTown(root, loanTable, 'park-3')).toEqual(moved);
    expect(readTown(root)).toEqual(moved);
    expect(placeTown(root, loanTable, null)).toEqual(initial);
    expect(placeTown(root, loanTable, null)).toEqual(initial);
    placeTown(root, loanTable, 'park-2');
    expect(readLife(root)).toEqual(emptyLife());
    expect(fs.readdirSync(root)).toEqual(['town.json']);
});

test('only purchased decor can travel; ownership and spent coins survive moves, gifts and restarts', () => {
    const root = folder(),
        { islands } = defaults(),
        [a, b] = islands,
        ctx = (id: string) => ({ id, islands, balance: 500, now: 1 });
    let life = purchase(emptyLife(), 'bench', a.id, ctx('a'));
    life = purchase(life, 'bench', b.id, ctx('b'));
    life = purchase(life, 'teaTable', a.id, ctx('tea'));
    life = purchase(life, 'telescope', a.id, ctx('scope'));
    life = purchase(life, 'books', a.id, ctx('books'));
    life = purchase(life, 'tea', 'astra', ctx('gift'));
    life.placements.push({ island: b.id, item: 'teaTable', at: 2 });
    // Existing life.json, including a legacy placement without a purchase.
    fs.writeFileSync(lifeFile(root), JSON.stringify(life));
    expect(lifePlacements(root)).toEqual(life.placements);
    expect(readTown(root).items.map(i => i.id)).toEqual([loanTable, 'a', 'b', 'tea', 'scope']);
    for (const id of ['books', 'gift', b.id, 'teaTable', 'unknown']) {
        expect(() => placeTown(root, id, 'park-1')).toThrow();
    }
    placeTown(root, 'a', 'park-1');
    placeTown(root, 'tea', 'park-2');
    placeTown(root, 'scope', 'park-3');
    const home = life.placements.filter(p => p.island === b.id || p.item === 'books');
    expect(lifePlacements(root)).toEqual(home);
    expect(fs.readFileSync(lifeFile(root), 'utf8')).toBe(JSON.stringify(life));
    expect(() => purchase(readLife(root), 'bench', a.id, ctx('duplicate'))).toThrow();
    const fresh = purchase(readLife(root), 'tea', 'astra', ctx('another'));
    saveLife(root, fresh);
    expect(lifePlacements(root)).toEqual(home);
    const next = folder();
    for (const file of [lifeFile, townFile]) fs.copyFileSync(file(root), file(next));
    expect(lifePlacements(next)).toEqual(home);
    expect(readTown(next)).toEqual(readTown(root));
    placeTown(next, 'tea', null);
    placeTown(next, 'a', 'park-2');
    placeTown(next, 'a', null);
    placeTown(next, 'scope', null);
    expect(lifePlacements(next)).toEqual(life.placements);
    expect(readLife(next)).toEqual(fresh);
    expect(spent(readLife(next))).toBe(spent(life) + 10);
});

test('invalid slots, missing ownership and collisions cannot displace or copy a park item', () => {
    const root = folder(),
        { islands } = defaults();
    saveLife(
        root,
        purchase(emptyLife(), 'teaTable', islands[0].id, { islands, balance: 50, now: 1, id: 't' }),
    );
    placeTown(root, loanTable, 'park-1');
    const state = placeTown(root, 't', 'park-2');
    for (const slot of ['park-4', 'park-1', '__proto__', '', ['park-3'], { x: 1 }, undefined]) {
        expect(() => placeTown(root, 't', slot)).toThrow();
    }
    expect(() => placeTown(root, { id: 't' }, null)).toThrow();
    expect(readTown(root)).toEqual(state);
    saveLife(root, emptyLife());
    expect(() => placeTown(root, 't', null)).toThrow();
    expect(placeTown(root, loanTable, 'park-2').items).toEqual([
        { id: loanTable, item: 'teaTable', slot: 'park-2' },
    ]);
});

function tea() {
    const root = folder(),
        settings = defaults(),
        members = settings.islands.map(i => i.id) as [string, string],
        chat = {
            family: {},
            groups: [{ id: 'one', members }, { id: 'empty', members: [] }, { id: 'legacy' }],
        };
    const event: TownEvent = {
        kind: 'tea',
        group: 'one',
        members,
        table: loanTable,
        slot: 'park-2',
        at: Date.now(),
    };
    placeTown(root, event.table, event.slot);
    return { root, event, send: (value: unknown) => rememberTown(root, value, settings, {}, chat) };
}

test('a pair keeps one illustrated page per local day and group, independent of order, table moves and retries', () => {
    const midnight = new Date(2027, 0, 1).getTime();
    const now = vi.spyOn(Date, 'now').mockReturnValue(midnight - 1000);
    const { root, event, send } = tea();
    now.mockReturnValue(midnight + 1000);
    const first = send(event);
    expect(first.journal).toEqual([
        {
            ...event,
            id: expect.any(String),
            characters: ['astra', 'fable'],
            day: '2026-12-31',
        },
    ]);
    expect(send({ ...event, members: [...event.members].reverse() })).toEqual(first);
    const today = send({ ...event, at: Date.now() });
    expect(today.journal.map(e => e.day)).toEqual(['2026-12-31', '2027-01-01']);
    expect(send({ ...event, group: 'legacy', at: Date.now() }).journal).toHaveLength(3);
    placeTown(root, loanTable, 'park-1');
    now.mockReturnValue(midnight + 120000);
    expect(send(event).journal).toHaveLength(3);
    expect(readTown(root).journal[0]).toEqual(first.journal[0]);
    expect(fs.existsSync(lifeFile(root))).toBe(false);
});

test('old tea pages and paid gifts survive new stories, independently keyed by group', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 23, 10).getTime());
    const { root, event, send } = tea();
    const { islands } = defaults();
    const gift = purchase(emptyLife(), 'tea', 'astra', { id: 'gift', islands, balance: 50, now: Date.now() });
    saveLife(root, gift);
    const original = fs.readFileSync(lifeFile(root));
    const [old] = send(event).journal;
    now.mockReturnValue(new Date(2026, 11, 24, 10).getTime());
    const exchange = {
        kind: 'festival',
        occasion: 'christmas:2026',
        group: event.group,
        members: event.members,
        chapter: 'exchange',
        at: Date.now(),
    };
    send(exchange);
    send({ ...exchange, group: 'legacy' });
    now.mockReturnValue(new Date(2026, 11, 28, 10).getTime());
    const reply = { ...exchange, chapter: 'reply', at: Date.now() };
    send(reply);
    send(reply);
    const reopened = readTown(root);
    expect(reopened.journal).toMatchObject([
        old,
        { group: event.group, chapters: [{ chapter: 'exchange' }, { chapter: 'reply' }] },
        { group: 'legacy', chapters: [{ chapter: 'exchange' }] },
    ]);
    expect(reopened.items[0].slot).toBe(event.slot);
    expect(fs.readFileSync(lifeFile(root))).toEqual(original);
    expect(readLife(root)).toEqual(gift);
});

test('a local date survives a time-zone change and retries, but an impossible date is set aside', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 1, 1));
    const { root, event, send } = tea();
    const [entry] = send(event).journal;
    const day = entry.day === '2027-01-01' ? '2026-12-31' : '2027-01-01';
    function savedIn(date: string) {
        const journal = [{ ...entry, day: date, id: townEntryId(event, date) }];
        fs.writeFileSync(townFile(root), JSON.stringify({ positions: { 'park-2': loanTable }, journal }));
        return journal;
    }
    const earlier = savedIn(day);
    expect(send(event).journal).toEqual(earlier);
    savedIn('2027-02-30');
    expect(readTown(root).journal).toEqual([]);
    expect(fs.readdirSync(root).some(f => f.startsWith('town.bad-'))).toBe(true);
});

test('a single island can host both configured DeepSeek residents; only IDs and figures survive', () => {
    const root = folder(),
        settings = defaults();
    const model = '["deepseek-account","deepseek-v4-pro"]',
        workerModel = '["deepseek-account","deepseek-flash"]';
    settings.islands = [
        { ...settings.islands[0], id: 'reef', provider: 'acp', preset: 'dsh', model, workerModel },
    ];
    const members = ['reef/deepseek_pro', 'reef/deepseek_flash'],
        groups = [
            {
                id: 'one',
                members,
                get messages(): never {
                    throw Error('must not read chat');
                },
            },
        ];
    placeTown(root, loanTable, 'park-1');
    const event = { kind: 'tea', group: 'one', members, table: loanTable, slot: 'park-1', at: Date.now() };
    const chat = { groups, family: {} };
    expect(() =>
        rememberTown(
            root,
            event,
            settings,
            {
                reef: [{ model, default: true, efforts: [] }],
            },
            chat,
        ),
    ).toThrow();
    const state = rememberTown(root, event, settings, {}, chat);
    expect(state.journal[0]).toMatchObject({ kind: 'tea', characters: ['deepseek_pro', 'deepseek'] });
    expect(readTown(root)).toEqual(state);
    expect(fs.readFileSync(townFile(root), 'utf8')).not.toContain('deepseek-account');
});

test('an incomplete, stale, unseated, fabricated or text-bearing encounter cannot write the diary', () => {
    const { root, event, send } = tea(),
        [a, b] = event.members;
    for (const fields of [
        { kind: 'meeting' },
        { slot: 'park-1' },
        { slot: 'bad' },
        { table: 'unknown' },
        { group: 'removed' },
        { group: 'empty' },
        { members: [a, 'removed'] },
        { members: [a, a] },
        { members: [a] },
        { members: [a, b, a] },
        { members: [] },
        { at: Date.now() - 100000 },
        { at: Date.now() + 100000 },
        { at: NaN },
        { text: 'anything' },
        { id: 'forged' },
        { characters: ['astra', 'fable'] },
    ])
        expect(() => send({ ...event, ...fields })).toThrow();
    placeTown(root, loanTable, null);
    expect(() => send(event)).toThrow();
    expect(readTown(root).journal).toEqual([]);
});

test('corrupt and structurally invalid park files are preserved, never charged against the old file', () => {
    const { root, event, send } = tea();
    send(event);
    const good = JSON.parse(fs.readFileSync(townFile(root), 'utf8'));
    const files = [
        '{broken',
        JSON.stringify({ ...good, positions: { 'park-1': loanTable, 'park-2': loanTable } }),
        JSON.stringify({ ...good, positions: { unknown: loanTable } }),
        JSON.stringify({ ...good, journal: [...good.journal, ...good.journal] }),
        JSON.stringify({ ...good, journal: [{ ...good.journal[0], text: 'unexpected' }] }),
    ];
    for (const file of files) {
        fs.writeFileSync(townFile(root), file);
        expect(readTown(root)).toEqual({ items: [{ id: loanTable, item: 'teaTable' }], journal: [] });
    }
    expect(
        fs
            .readdirSync(root)
            .filter(f => f.startsWith('town.bad-'))
            .map(f => fs.readFileSync(path.join(root, f), 'utf8'))
            .sort(),
    ).toEqual(files.sort());
    expect(fs.existsSync(lifeFile(root))).toBe(false);
});
