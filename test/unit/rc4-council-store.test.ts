import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { CouncilStore } from '../../src/main/council-store';
import { uuid } from '../../src/main/store';
import type { Council } from '../../src/shared/council';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    vi.restoreAllMocks();
});

function record(acp = false): Council {
    const seat = { island: uuid(), model: '', effort: '' };
    return {
        id: uuid(),
        origin: uuid(),
        createdAt: 1,
        seats: [seat, { ...seat, island: uuid() }],
        ...(acp ? { textOnly: [seat.island] } : {}),
        question: acp ? 'Discuss the supplied text' : 'Read the project',
        rounds: 2,
        round: 1,
        phase: 'deciding',
        entries: [
            {
                thread: uuid(),
                seat: 0,
                step: 'draft',
                round: 1,
                status: 'completed',
                text: uuid(),
                tokens: 20,
            },
        ],
    };
}
function fixture() {
    const root = tempDir(path.resolve('.cache/test/rc4-council-'));
    const main = path.join(root, 'council.json');
    const side = path.join(root, 'council-acp.json');
    const open = () => new CouncilStore(root);
    const invalid = (file: string) =>
        fs
            .readdirSync(root)
            .filter(f => f.startsWith(path.basename(file) + '.invalid-'))
            .map(f => read(path.join(root, f)));
    return { main, side, open, invalid };
}
const read = (file: string) => fs.readFileSync(file, 'utf8');
const put = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2));

// Frozen RC2 saved-record allowlist. Do not derive this from the current setup keys.
function rc2(file: string): Council[] {
    const keys = new Set([
        'mode',
        'stances',
        'origin',
        'question',
        'base',
        'seats',
        'synthesis',
        'rounds',
        'cap',
        'id',
        'createdAt',
        'round',
        'phase',
        'pausedFor',
        'entries',
        'feedback',
        'decision',
        'attachments',
    ]);
    const items: Council[] = JSON.parse(read(file));
    if (!Array.isArray(items) || items.some(c => Object.keys(c).some(k => !keys.has(k)))) throw Error('RC2');
    return items;
}
function failRename(file: string, nth = 1) {
    const rename = fs.renameSync;
    return vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === file && --nth === 0) throw Error('simulated rename failure');
        rename(from, to);
    });
}

test('loading a mixed RC3 array alone migrates whole discussions, including synthesis-only consent', () => {
    const { main, side, open, invalid } = fixture();
    const a = record(),
        b = record(true),
        c = record(),
        d = record();
    d.synthesis = { island: uuid(), model: '', effort: '' };
    d.textOnly = [d.synthesis.island];
    a.attachments = {
        files: [{ name: 'notes', text: 'context' }],
        images: [],
        models: ['', ''],
        receive: [true, false],
    };
    put(main, [b, a, d, c]);
    expect(() => rc2(main)).toThrow('RC2');
    expect(open().items).toEqual([b, a, d, c]);
    expect(rc2(main)).toEqual([a, c]);
    expect(read(main)).not.toContain(b.entries[0].text);
    expect(read(side)).not.toContain(a.entries[0].text);
    const rename = vi.spyOn(fs, 'renameSync');
    expect(open().items).toEqual([b, a, d, c]);
    open().save();
    expect(rename).not.toHaveBeenCalled();
    expect(invalid(main)).toEqual([]);
    expect(invalid(side)).toEqual([]);
});

test('RC2 edits, deletions and additions are authoritative; returning to RC3 can add another ACP item', () => {
    const { main, open } = fixture();
    const a = record(),
        b = record(true),
        c = record(),
        d = record(),
        e = record(true);
    const s = open();
    s.items = [a, b, c];
    s.save();
    const [updated] = rc2(main);
    updated.phase = 'adopted';
    updated.decision = { seat: 0, at: 10 };
    put(main, [updated, d]);
    const next = open();
    expect(next.items).toEqual([updated, b, d]);
    next.items[1].phase = 'set-aside';
    next.save();
    put(main, [...rc2(main), e]);
    expect(open().items).toEqual([updated, { ...b, phase: 'set-aside' }, d, e]);
    expect(rc2(main)).toEqual([updated, d]);
    put(main, []);
    const only = open();
    expect(only.items.map(c => c.id)).toEqual([b.id, e.id]);
    only.items = [];
    only.save();
    put(main, [d]);
    expect(open().items).toEqual([d]);
});

test('ACP-only save exposes an empty RC2 array and cannot be downgraded or rebound in place', () => {
    const { main, side, open } = fixture();
    const c = record(true);
    const s = open();
    s.items = [c];
    s.save();
    expect(rc2(main)).toEqual([]);
    const original = read(side);
    for (const patch of [
        { textOnly: undefined },
        { textOnly: [] },
        { textOnly: [uuid()] },
        { textOnly: [c.seats[1].island] },
        { origin: uuid() },
        { question: 'Other context' },
        { attachments: { images: ['x'], files: [], models: ['', ''], receive: [true, true] } },
    ]) {
        s.items = [{ ...c, ...patch }];
        expect(() => s.save()).toThrow();
    }
    s.items = [c, { ...record(), id: c.id }];
    expect(() => s.save()).toThrow();
    expect(read(side)).toBe(original);
    expect(open().items).toEqual([c]);
});

test('an ID collision never grants consent to the RC2 replacement or revives the old side copy', () => {
    const { main, side, open, invalid } = fixture();
    const a = record(true),
        b = record(true);
    put(main, [a, b]);
    open();
    const before = read(side);
    const replacement = { ...record(), id: a.id };
    put(main, [replacement]);
    expect(open().items).toEqual([replacement, b]);
    expect(invalid(side)).toEqual([before]);
    put(main, []);
    expect(open().items).toEqual([b]);
});

test.each(['main', 'side'] as const)(
    'broken JSON in %s is preserved without isolating the other file',
    part => {
        const files = fixture();
        const { main, open, invalid } = files;
        const a = record(),
            b = record(true);
        put(main, [a, b]);
        open();
        fs.writeFileSync(files[part], '[{');
        const store = open();
        const good = part === 'main' ? b : a;
        expect(store.items).toEqual([good]);
        expect(invalid(files[part])).toEqual(['[{']);
        store.save();
        expect(open().items).toEqual([good]);
    },
);

test.each(['changed', 'missing', 'duplicate', 'foreign', 'attachments'])(
    'rejects %s consent in a side file',
    kind => {
        const { main, side, open, invalid } = fixture();
        const a = record(),
            b = record(true);
        put(main, [a, b]);
        open();
        const { checksum, ...body } = JSON.parse(read(side));
        const [c] = body.current.items;
        if (kind === 'changed') c.origin = uuid();
        if (kind === 'missing') delete c.textOnly;
        if (kind === 'duplicate') c.textOnly.push(...c.textOnly);
        if (kind === 'foreign') c.textOnly = [uuid()];
        if (kind === 'attachments')
            c.attachments = { images: ['x'], files: [], models: ['', ''], receive: [true, true] };
        // Reach the schema checks independently of the accidental corruption check.
        put(side, {
            ...body,
            checksum:
                kind === 'changed'
                    ? checksum
                    : createHash('sha256').update(JSON.stringify(body)).digest('hex'),
        });
        const bad = read(side);
        expect(open().items).toEqual([a]);
        expect(invalid(side)).toEqual([bad]);
        expect(rc2(main)).toEqual([a]);
    },
);

test.each(['main', 'side'] as const)('RC3 migration interrupted at %s rename is idempotent', part => {
    const files = fixture();
    const { main, open, invalid } = files;
    const items = [record(), record(true)];
    put(main, items);
    const before = read(main);
    const fault = failRename(files[part]);
    expect(open).toThrow('simulated');
    fault.mockRestore();
    expect(read(main)).toBe(before);
    expect(open().items).toEqual(items);
    expect(rc2(main)).toEqual([items[0]]);
    expect(open().items).toEqual(items);
    expect(invalid(main)).toEqual([]);
    expect(invalid(files.side)).toEqual([]);
});

test.each(['prepare', 'commit', 'finish'])(
    'forgetting mixed records interrupted at %s resolves to one snapshot',
    step => {
        const { main, side, open } = fixture();
        const a = record(),
            b = record(true),
            keep = record(true);
        put(main, [a, b, keep]);
        const s = open();
        s.items = [s.items[2]];
        s.items[0].phase = 'set-aside';
        const fault = failRename(step === 'commit' ? main : side, step === 'finish' ? 2 : 1);
        expect(() => s.save()).toThrow('simulated');
        fault.mockRestore();
        const expected = step === 'finish' ? [{ ...keep, phase: 'set-aside' }] : [a, b, keep];
        expect(open().items).toEqual(expected);
        expect(open().items).toEqual(expected);
        expect(rc2(main)).toEqual(step === 'finish' ? [] : [a]);
    },
);

test('a stale store cannot overwrite an intervening RC2 deletion', () => {
    const { main, open } = fixture();
    const a = record(),
        b = record(true);
    put(main, [a, b]);
    const s = open();
    put(main, []);
    s.items[1].phase = 'stopped';
    expect(() => s.save()).toThrow();
    expect(open().items).toEqual([b]);
});

test('a partially damaged RC3 array keeps unique rows and preserves the original before repair', () => {
    const { main, open, invalid } = fixture();
    const a = record(),
        b = record(true),
        duplicate = record(true);
    put(main, [a, null, b, { ...record(true), textOnly: [] }, duplicate, { ...record(), id: duplicate.id }]);
    const original = read(main);
    const fault = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce(() => {
        throw Error('no backup space');
    });
    expect(open).toThrow('no backup space');
    fault.mockRestore();
    expect(read(main)).toBe(original);
    expect(open().items).toEqual([a, b]);
    expect(invalid(main)).toEqual([original]);
    expect(rc2(main)).toEqual([a]);
    expect(open().items).toEqual([a, b]);
});

test('an RC2 edit between an interrupted commit and recovery never replays either proposed change', () => {
    const { main, side, open, invalid } = fixture();
    const a = record(),
        b = record(true),
        keep = record(true),
        replacement = record();
    put(main, [a, b, keep]);
    const s = open();
    s.items = [keep, record(true)];
    const fault = failRename(main);
    expect(() => s.save()).toThrow('simulated');
    fault.mockRestore();
    const both = read(side);
    put(main, [replacement]);
    expect(open().items).toEqual([keep, replacement]);
    expect(invalid(side)).toEqual([both]);
    put(main, []);
    expect(open().items).toEqual([keep]);
});

test('retrying in the same process does not promote a failed prepare on a later native save', () => {
    const { main, open } = fixture();
    const a = record(),
        b = record(true);
    put(main, [a, b]);
    const s = open();
    s.items = [];
    const fault = failRename(main);
    expect(() => s.save()).toThrow('simulated');
    fault.mockRestore();
    s.items = [b];
    s.save();
    expect(rc2(main)).toEqual([]);
    expect(open().items).toEqual([b]);
});

test('native-only RC2 records are not rewritten or given a side file on load', () => {
    const { main, side, open } = fixture();
    const a = record();
    const raw = JSON.stringify([a]);
    fs.writeFileSync(main, raw);
    expect(open().items).toEqual([a]);
    expect(read(main)).toBe(raw);
    expect(fs.existsSync(side)).toBe(false);
});
