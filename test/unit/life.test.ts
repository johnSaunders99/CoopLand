import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import {
    achievements,
    balance,
    earnings,
    emptyLife,
    hearts,
    purchase,
    reached,
    spent,
    total,
    week,
    withAchievements,
    type LifeData,
} from '../../src/shared/life';
import type { TurnRow } from '../../src/shared/history';
import { tr } from '../../src/shared/i18n';
import { defaults } from '../../src/main/store';
import { buyLife, lifeFile, lifePlacements, lifeState, readLife, saveLife } from '../../src/main/life';

// F2 生活幣: coins come from history on demand; life.json only keeps what was spent and bought.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const row = (thread: string, turn: string, end: number, status = 'completed', island = 'i1'): TurnRow => ({
    thread,
    turn,
    island,
    provider: 'codex',
    model: 'm',
    effort: 'high',
    kind: 'chat',
    project: 'p',
    startedAt: end - 60000,
    endedAt: end,
    status,
    unreported: true,
});
const attempt = (thread: string, endedAt: number, status = 'completed', verify?: { status: string }) => ({
    id: 'r' + endedAt,
    n: 1,
    thread,
    kind: 'dispatch',
    startedAt: endedAt - 1000,
    turns: [],
    endedAt,
    status,
    ...(verify ? { verify } : {}),
});
const assignment = (id: string, island: string, attempts: any[], deliverables: string[] = []) => ({
    id,
    key: id,
    task: 't',
    title: id,
    island,
    brief: '',
    writeScope: [],
    deliverables,
    dependsOn: [],
    effort: 'high',
    permission: 'ask',
    gate: 'auto',
    attempts,
});
const fileTurn = (turn: string, end: number) => ({
    seq: end,
    at: end - 1000,
    threadId: 'a',
    turnId: turn,
    kind: 'tool.started',
    data: { type: 'fileChange', relativePaths: ['src/x.ts'] },
});

function fixture() {
    const turns = Array.from({ length: 25 }, (_, i) => row('a', 'f' + i, at(3, 13, i)));
    const rows = [
        ...turns,
        row('a', 'failed', at(3, 14), 'failed'),
        row('a', 'talk', at(3, 15)),
        row('b', 'relay', at(3, 16), 'completed', 'i2'),
    ];
    const s: any = {
        state: {
            threads: [
                { id: 'a', island: 'i1' },
                { id: 'b', island: 'i2', relayFrom: { thread: 'a', turn: 'f0' } },
            ],
            tasks: [
                {
                    id: 'T1',
                    phase: 'active',
                    assignments: [
                        assignment('A1', 'i1', [attempt('a', at(3, 10))], ['out.md']),
                        assignment('A2', 'i1', [attempt('b', at(3, 11), 'completed', { status: 'passed' })]),
                    ],
                },
                {
                    id: 'T2',
                    phase: 'active',
                    assignments: [
                        assignment(
                            'A3',
                            'i1',
                            [attempt('a', at(3, 12), 'completed', { status: 'running' })],
                            ['x.md'],
                        ),
                        assignment('A4', 'i1', [attempt('a', at(3, 12, 30), 'failed')]),
                    ],
                },
            ],
        },
        logs: {
            a: [
                ...turns.map(r => fileTurn(r.turn, r.endedAt!)),
                fileTurn('failed', at(3, 14)),
                {
                    seq: 1,
                    at: at(3, 9),
                    threadId: 'a',
                    turnId: 'f0',
                    kind: 'verify',
                    data: { id: 'v1', status: 'passed' },
                },
                {
                    seq: 2,
                    at: at(3, 9, 5),
                    threadId: 'a',
                    turnId: 'f0',
                    kind: 'verify',
                    data: { id: 'v2', status: 'passed' },
                },
                {
                    seq: 3,
                    at: at(3, 9, 10),
                    threadId: 'a',
                    turnId: 'f1',
                    kind: 'verify',
                    data: { id: 'v3', status: 'failed' },
                },
                {
                    seq: 4,
                    at: at(3, 9, 20),
                    threadId: 'a',
                    turnId: 'f2',
                    kind: 'verify',
                    data: { id: 'v4', status: 'passed' },
                },
            ],
            b: [],
        },
    };
    return { s, rows };
}
test('earnings: assignment +10, deliverables at task close +5, verification +5 once per turn, file-change turns +1 capped at 20 a day', () => {
    const { s, rows } = fixture(),
        xs = earnings(s, rows);
    const by = (reason: string) => xs.filter(e => e.reason === reason);
    // A1 and A2 count; A3 waits for its verification and A4 failed. A2 is credited to the island of the thread that did it.
    expect(by('assignment').map(e => [e.key, e.amount, e.island, e.at])).toEqual([
        ['assignment:A1', 10, 'i1', at(3, 10)],
        ['assignment:A2', 10, 'i2', at(3, 11)],
    ]);
    // T1 closed with its deliverables; T2 did not. Credited to the island that finished last.
    expect(by('deliverables').map(e => [e.key, e.amount, e.island, e.at])).toEqual([
        ['deliverables:T1', 5, 'i2', at(3, 11)],
    ]);
    expect(by('verify').map(e => [e.key, e.amount, e.at])).toEqual([
        ['verify:a:f0', 5, at(3, 9)],
        ['verify:a:f2', 5, at(3, 9, 20)],
    ]);
    const files = by('files');
    expect(files).toHaveLength(20);
    expect(files.every(e => e.amount === 1 && e.island === 'i1')).toBe(true);
    expect(files.at(-1)!.key).toBe('files:a:f19');
    expect(total(xs)).toBe(20 + 5 + 10 + 20);
    // The cap is per local day: file-change turns on the next day earn again.
    s.logs.a.push(fileTurn('next', at(4, 9)));
    expect(earnings(s, [...rows, row('a', 'next', at(4, 9))]).filter(e => e.reason === 'files')).toHaveLength(
        21,
    );
    // This week starts on Monday 30 November; coins from the Sunday before are not in it.
    const w = week(
        [...xs, { key: 'old', reason: 'assignment', amount: 10, island: 'i1', at: at(3, 0) - 4 * 86400000 }],
        at(3, 23),
    );
    expect(w.total).toBe(55);
    expect(w.reasons).toEqual([
        { reason: 'assignment', n: 2, coins: 20 },
        { reason: 'deliverables', n: 1, coins: 5 },
        { reason: 'verify', n: 2, coins: 10 },
        { reason: 'files', n: 20, coins: 20 },
    ]);
    expect(w.islands).toEqual([
        { island: 'i1', coins: 40 },
        { island: 'i2', coins: 15 },
    ]);
});
test('achievements carry the date they were reached', () => {
    const { s, rows } = fixture();
    const got = new Map(achievements(s, [...rows, row('a', 'late', at(4, 2, 30))]).map(a => [a.id, a]));
    expect(got.get('firstAssignment')).toEqual({ id: 'firstAssignment', at: at(3, 10), island: 'i1' });
    expect(got.get('firstVerify')).toEqual({ id: 'firstVerify', at: at(3, 9), island: 'i1' });
    expect(got.get('firstRelay')).toEqual({ id: 'firstRelay', at: at(3, 16), island: 'i2' });
    expect(got.get('nightOwl')).toEqual({ id: 'nightOwl', at: at(4, 2, 30), island: 'i1' });
    expect(got.has('tenInADay')).toBe(false);
    expect(got.has('weekStreak')).toBe(false);
    expect(got.has('hundredTurns')).toBe(false);
    // Ten assignments in one day, a 7-day streak, and a hundred completed turns.
    const ten = Array.from({ length: 12 }, (_, i) => assignment('D' + i, 'i1', [attempt('a', at(10, 8, i))]));
    const streak = Array.from({ length: 8 }, (_, i) =>
        assignment('S' + i, 'i1', [attempt('a', at(20 + i, 9))]),
    );
    const busy: any = {
        state: {
            threads: s.state.threads,
            tasks: [{ id: 'X', phase: 'active', assignments: [...ten, ...streak] }],
        },
        logs: {},
    };
    const many = Array.from({ length: 120 }, (_, i) => row('a', 'm' + i, at(12, 10) + i * 60000));
    const more = new Map(achievements(busy, many).map(a => [a.id, a.at]));
    expect(more.get('tenInADay')).toBe(at(10, 8, 9));
    expect(more.get('weekStreak')).toBe(at(26, 9));
    expect(more.get('hundredTurns')).toBe(at(12, 10) + 99 * 60000);
    // A failed delivery inside the run breaks the streak: days 24 to 27 are only four.
    busy.state.tasks[0].assignments.push(assignment('F', 'i1', [attempt('a', at(23, 18), 'missing')]));
    expect(achievements(busy, many).some(a => a.id === 'weekStreak')).toBe(false);
    // Once announced, an achievement stays reached even when the history behind it is gone.
    const d = withAchievements(emptyLife(), achievements(s, rows), () => 'n');
    expect(d.announcements.map(n => n.kind === 'achievement' && n.achievement)).toEqual([
        'firstVerify',
        'firstAssignment',
        'firstRelay',
    ]);
    expect(withAchievements(d, achievements(s, rows), () => 'n')).toBe(d);
    expect(reached([], d).get('firstRelay')).toEqual({ id: 'firstRelay', at: at(3, 16), island: 'i2' });
});
test('purchases: never past the balance; a gift raises affinity, decor stores a placement', () => {
    const islands = defaults('zh-TW').islands,
        [codex, claude] = islands,
        ctx = (b: number) => ({ balance: b, islands, now: at(5, 12), id: 'p' + b });
    let d = purchase(emptyLife(), 'tea', 'astra', ctx(30));
    expect(d.affinity).toEqual({ astra: 1 });
    expect(d.purchases).toEqual([
        { id: 'p30', item: 'tea', price: 10, at: at(5, 12), character: 'astra', island: codex.id },
    ]);
    expect(d.announcements).toEqual([
        { id: 'p30', at: at(5, 12), kind: 'gift', item: 'tea', character: 'astra', island: codex.id },
    ]);
    d = purchase(d, 'flower', 'astra', ctx(25));
    expect(d.affinity.astra).toBe(4);
    d = purchase(d, 'carrot', 'fable', ctx(20));
    expect(d.affinity).toEqual({ astra: 4, fable: 2 });
    expect(spent(d)).toBe(55);
    expect(() => purchase(d, 'flower', 'fable', ctx(24))).toThrow(tr('life.notEnough'));
    expect(() => purchase(d, 'tea', 'grok', ctx(99))).toThrow(tr('life.invalid'));
    expect(() => purchase(d, 'gold', 'astra', ctx(99))).toThrow(tr('life.invalid'));
    d = purchase(d, 'books', claude.id, ctx(30));
    expect(d.placements).toEqual([{ item: 'books', island: claude.id, at: at(5, 12) }]);
    expect(d.announcements).toHaveLength(3);
    expect(() => purchase(d, 'books', claude.id, ctx(99))).toThrow(tr('life.alreadyPlaced'));
    expect(() => purchase({ ...d, placements: [] }, 'books', claude.id, ctx(99))).toThrow(
        tr('life.alreadyPlaced'),
    );
    expect(() => purchase(d, 'bench', 'nowhere', ctx(99))).toThrow(tr('life.invalid'));
    expect(() => purchase(d, 'telescope', codex.id, ctx(79))).toThrow(tr('life.notEnough'));
    expect(balance(10, spent(d))).toBe(-75);
    expect([0, 2, 3, 9, 40].map(hearts)).toEqual([0, 0, 1, 3, 5]);
});
const folder = () => {
    fs.mkdirSync(path.resolve('.cache/test'), { recursive: true });
    return tempDir(path.resolve('.cache/test/life-'));
};
test('life.json round-trips in the data folder; a damaged file is set aside', () => {
    const root = folder(),
        d: LifeData = {
            purchases: [{ id: 'p', item: 'bench', price: 60, at: 1, island: 'i' }],
            affinity: { astra: 3 },
            placements: [{ item: 'bench', island: 'i', at: 1 }],
            announcements: [{ id: 'n', at: 2, kind: 'achievement', achievement: 'nightOwl', island: 'i' }],
        };
    expect(readLife(root)).toEqual(emptyLife());
    saveLife(root, d);
    expect(readLife(root)).toEqual(d);
    expect(lifePlacements(root)).toEqual(d.placements);
    // Unknown items and malformed records are dropped on read.
    fs.writeFileSync(
        lifeFile(root),
        JSON.stringify({
            ...d,
            purchases: [...d.purchases, { id: 'x', item: 'gold', price: 1, at: 1 }],
            affinity: { astra: 3, bad: -1 },
            placements: [...d.placements, { item: 'tea', island: 'i', at: 1 }],
        }),
    );
    expect(readLife(root)).toEqual(d);
    fs.writeFileSync(lifeFile(root), '{broken');
    expect(readLife(root)).toEqual(emptyLife());
    expect(fs.existsSync(lifeFile(root))).toBe(false);
    expect(fs.readdirSync(root).filter(f => f.startsWith('life.bad-'))).toHaveLength(1);
});
test('main re-checks the balance from history before a purchase', () => {
    const root = folder(),
        settings = defaults('zh-TW'),
        [codex] = settings.islands;
    const thread = {
        id: 'a',
        project: 'p',
        island: codex.id,
        title: '',
        options: { model: '', effort: 'high', permission: 'ask' },
    };
    const done = Array.from({ length: 3 }, (_, i) =>
        assignment('A' + i, codex.id, [attempt('a', at(3, 10 + i))]),
    );
    const s: any = {
        settings,
        state: { projects: [], threads: [thread], tasks: [{ id: 'T', phase: 'active', assignments: done }] },
        logs: { a: [] },
        removedUsage: [],
        inbox: [],
        minuteMs: 60000,
        waits: {},
        models: {},
    };
    // Reading records the reached achievement as an announcement in life.json.
    expect(lifeState(root, s).announcements).toEqual([
        expect.objectContaining({
            kind: 'achievement',
            achievement: 'firstAssignment',
            at: at(3, 10),
            island: codex.id,
        }),
    ]);
    expect(readLife(root).announcements).toHaveLength(1);
    const d = buyLife(root, s, 'books', codex.id);
    expect(d.placements).toEqual([expect.objectContaining({ item: 'books', island: codex.id })]);
    expect(lifePlacements(root)).toEqual(d.placements);
    expect(() => buyLife(root, s, 'tea', 'astra')).toThrow(tr('life.notEnough'));
    expect(() => buyLife(root, s, { item: 'tea' }, 'astra')).toThrow();
    expect(readLife(root).purchases).toHaveLength(1);
});
