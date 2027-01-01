import { expect, test } from 'vitest';
import { defaults, validSettings } from '../../src/main/store';
import {
    outfits,
    quotaPercent,
    quotaBand,
    residentsOf,
    staleCharacter,
    standCharacter,
} from '../../src/shared/island-art';
import { current, type Task } from '../../src/shared/tasks';
import type { Event, Snapshot, Island, Thread } from '../../src/shared/types';
import { Activity } from '../../src/shared/activity';
import { fields, t } from '../../src/shared/i18n';
import {
    projectScene,
    pose,
    transitions,
    idleFlourishes,
    type IdleTimes,
} from '../../src/renderer/islands/model';
import { adjacent, cloudRect, layout } from '../../src/renderer/islands/layout';
import { habitList, pick, weights } from '../../src/renderer/islands/habits';
import { weather } from '../../src/renderer/islands/ambience';
import { decorSpot } from '../../src/renderer/islands/props';
const s0 = defaults('en');
const island = (p: Partial<Island>): Island => ({
    ...s0.islands[0],
    name: '?',
    provider: 'acp',
    args: [],
    ...p,
});
test('model names pick their family member; unnamed models keep the family face', () => {
    // 2026-12-11: Terra and Luna (Codex), Sonnet and Haiku (Claude), Carbon and Hydrogen (Gemini). Neon falls back to the
    // general Gemini until her sheet is installed, like any Gemini model not named yet.
    const pick = (name: string, model = '') => outfits([island({ id: 'x', name, model })])[0].character.key;
    expect(
        ['Claude Sonnet 5.5', 'Claude Haiku 5.5', 'Claude Opus 5.5', 'Claude Fable 5.2', 'Claude'].map(n =>
            pick(n),
        ),
    ).toEqual(['sonnet', 'haiku', 'opus', 'fable', 'fable']);
    expect([pick('Codex', 'gpt-6-terra'), pick('Codex', 'gpt-6-luna'), pick('Codex', 'gpt-6')]).toEqual([
        'terra',
        'luna',
        'astra',
    ]);
    expect([
        pick('Antigravity', 'gemini-4-carbon'),
        pick('Antigravity', 'gemini-4-hydrogen'),
        pick('Antigravity', 'gemini-4-neon'),
        pick('Antigravity', 'gemini-9-x'),
    ]).toEqual(['carbon', 'gemini_s', 'neon', 'gemini']);
});
test('named characters override family, reserved and custom outfits precede rotation', () => {
    const islands = [
        island({ id: 'a' }),
        island({ id: 'b', name: 'Claude fable 5.2' }),
        island({ id: 'c', name: 'Codex' }),
        island({ id: 'd', args: ['acp'] }),
        island({ id: 'e', model: 'DeepSeek-V4' }),
        island({ id: 'f', character: 'sol', theme: 'glacier' }),
        island({ id: 'g' }),
    ];
    const o = outfits(islands);
    expect(o.map(x => x.character.key)).toEqual([
        'opus',
        'fable',
        'astra',
        'gemini',
        'deepseek',
        'sol',
        'gemini_s',
    ]);
    expect(o.map(x => x.terrain.key)).toEqual([
        'meadow',
        'blossom',
        'dunes',
        'skybridge',
        'oldtown',
        'glacier',
        'forest',
    ]);
    expect(outfits(s0.islands).map(x => [x.character.key, x.terrain.key])).toEqual([
        ['astra', 'stonecircle'],
        ['fable', 'canyon'],
    ]);
    expect(
        outfits([s0.islands[1]], { [s0.islands[1].id]: [{ model: 'claude-fable-5-2', default: true }] })[0]
            .character.key,
    ).toBe('fable');
});
// 12/11: one rule everywhere. Hand-picked > the model the island runs (its own, else the CLI default) > name > provider.
test('the figure follows the model the island runs, its default included; the model outranks the name', () => {
    const [codex, claude] = s0.islands,
        list = (model: string) => [{ model: 'other' }, { model, default: true }];
    const one = (i: Island, rows?: { model: string; default?: boolean }[]) =>
        outfits([i], { [i.id]: rows })[0].character.key;
    expect([
        one(claude),
        one(claude, list('claude-opus-5-5')),
        one({ ...claude, model: 'haiku' }, list('claude-opus-5-5')),
    ]).toEqual(['fable', 'opus', 'haiku']);
    expect([
        one(codex),
        one(codex, list('gpt-6.2-sol')),
        one({ ...codex, model: 'gpt-6.2-astra' }, list('gpt-6.2-sol')),
    ]).toEqual(['astra', 'sol', 'astra']);
    const agy = island({ id: 'agy', name: 'Antigravity', preset: 'antigravity', args: ['acp'] });
    expect([one(agy), one({ ...agy, model: 'claude-opus-5-5' }), one(agy, list('gemini-4-neon'))]).toEqual([
        'gemini',
        'opus',
        'neon',
    ]);
    expect(one({ ...claude, character: 'luna' }, list('claude-opus-5-5'))).toBe('luna');
    expect(
        one(
            island({
                id: 'd',
                name: 'DeepSeek',
                preset: 'dsh',
                args: ['--profile', 'acp'],
                model: '["deepseek-account","deepseek-v4-pro"]',
            }),
        ),
    ).toBe('deepseek_pro');
});
test('a catalog character saved as if picked by hand is offered automatic when the model stands for someone else', () => {
    const claude = { ...s0.islands[1], preset: 'claude', character: 'fable' },
        list = [{ model: 'claude-opus-5-5', default: true }];
    expect([
        staleCharacter({ ...claude, model: 'opus' })?.key,
        staleCharacter(claude, list)?.key,
        staleCharacter({ ...claude, model: 'fable' }, list)?.key,
    ]).toEqual(['opus', 'opus', undefined]);
    // Picked by hand (not the catalog's character), automatic already, or matching: nothing to offer.
    expect([
        staleCharacter({ ...claude, character: 'opus' }, list),
        staleCharacter({ ...claude, character: 'luna' }, list),
        staleCharacter({ ...claude, character: '' }, list),
    ]).toEqual([undefined, undefined, undefined]);
    expect(
        staleCharacter({ ...s0.islands[0], preset: 'codex', character: 'astra', model: 'gpt-6.2-sol' })?.key,
    ).toBe('sol');
});
test('only the first automatic island in each family takes its default terrain', () => {
    const [codex, claude] = s0.islands,
        second = { ...codex, id: 'second' };
    const themes = (islands: Island[]) => outfits(islands).map(o => o.terrain.key);
    expect(themes([codex, second, claude])).toEqual(['stonecircle', 'meadow', 'canyon']);
    expect(themes([{ ...codex, theme: 'forest' }, second])).toEqual(['forest', 'stonecircle']);
    expect(
        themes([
            { ...codex, theme: 'forest' },
            { ...second, theme: 'forest' },
        ]),
    ).toEqual(['forest', 'forest']);
    expect(themes(Array.from({ length: 9 }, (_, n) => ({ ...codex, id: String(n) })))).toEqual([
        'stonecircle',
        'meadow',
        'blossom',
        'glacier',
        'dunes',
        'oldtown',
        'forest',
        'techlab',
        'reef',
    ]);
});
test('settings restrict character/theme/scale; the dock cannot be assigned', () => {
    for (const patch of [
        { theme: 'dock' },
        { theme: 'custom' },
        { room: 'shared' },
        { room: 'unknown' },
        { character: '../../x' },
        { character: null },
    ])
        expect(() => validSettings({ ...s0, islands: [{ ...s0.islands[0], ...patch } as Island] })).toThrow();
    for (const scale of [0, 1.5, 4])
        expect(() => validSettings({ ...s0, islandView: { scale } as any })).toThrow();
    const q = { windows: [{ usedPct: 50 }, { usedPct: 91 }] } as any;
    expect(quotaPercent(island({ args: ['acp'] }), q)).toBe(91);
    expect(quotaPercent(island({}), q)).toBe(0);
    expect([69, 70, 89, 90].map(quotaBand)).toEqual(['normal', 'yellow', 'yellow', 'red']);
});
const opt = { model: '', effort: 'high', permission: 'ask' as const },
    th: Thread = { id: 't', project: 'p', island: s0.islands[0].id, title: '', options: opt };
const e = (kind: Event['kind'], at: number, data: Event['data'] = {}): Event => ({
    kind,
    at,
    seq: at,
    threadId: 't',
    turnId: 'one',
    data,
});
const start = e('turn.started', 100);
const snap = (rows: Event[]): Snapshot => ({
    settings: s0,
    state: { threads: [th], tasks: [], projects: [] },
    inbox: [],
    minuteMs: 60000,
    logs: { t: rows },
    waits: {},
    models: {},
});
function action(kind: Event['kind'], data: Event['data']) {
    const a = new Activity();
    return [start, e(kind, 101, data), e('activity', 102, fields('label', a.apply(kind, data)))];
}
test.each([
    ['command', 'echo x', 'test'],
    ['command', 'npm test', 'test'],
    ['fileChange', 'one.ts', 'type'],
    ['read', 'one.ts', 'think'],
    ['search', 'file', 'think'],
    ['web', 'query', 'think'],
])('normalized %s %s -> %s', (type, target, anim) => {
    const rows = action('tool.started', { id: 'tool', type, target });
    expect(pose(snap(rows), th, 120, 0)).toMatchObject({ anim, sign: '' });
    if (type === 'command') {
        expect(pose(snap(rows), th, 120, 0).next).toBe(30101);
        expect(pose(snap(rows), th, 30101, 0).sign).toBe('⧗');
        expect(pose(snap([...rows, e('tool.done', 30102, { id: 'tool' })]), th, 30103, 0).sign).toBe('');
    }
});
test('running fallback, quiet, loop, crash, waits, missing and deadlines', () => {
    const p = (rows: Event[], now = 200, missing = false) => pose(snap(rows), th, now, 0, missing);
    expect(p([], 2)).toMatchObject({ anim: 'idle', sign: '', next: 600000 });
    expect(p([], 600000)).toMatchObject({ anim: 'sleep', sign: '' });
    for (const k of ['activity.checkpoint', 'provider.waitingForResponse', 'activity.thinking'])
        expect(p([start, e('activity', 110, { labelMsg: { code: k } })])).toMatchObject({
            anim: 'think',
            sign: '…',
        });
    expect(p(action('reasoning.delta', {})).anim).toBe('think');
    expect(p(action('message.delta', {})).anim).toBe('type');
    expect(p([start, e('activity', 101, { label: 'legacy' })])).toMatchObject({
        anim: 'think',
        sign: '',
        label: 'legacy',
    });
    expect(p([start], 60100)).toMatchObject({ anim: 'think', sign: '…', next: 480100 });
    expect(p([start], 480100)).toMatchObject({ anim: 'confused', sign: '!' });
    const loop = [...Array(3)].map((_, i) =>
        e('tool.done', 103 + i, { type: 'command', exitCode: 1, target: 'bad' }),
    );
    expect(p([start, ...loop])).toMatchObject({ anim: 'confused', sign: '!' });
    expect(p([start, e('turn.ended', 110, { status: 'failed' })])).toMatchObject({
        anim: 'confused',
        sign: '×',
    });
    expect(p([start, e('approval.requested', 110, { id: 'a', title: 'npm run build' })])).toMatchObject({
        anim: 'wave',
        sign: '!',
    });
    expect(
        p([start, e('input.requested', 110, { id: 'a', questions: [{ question: 'Which?' }] })]),
    ).toMatchObject({ anim: 'wave', sign: '?' });
    const done = [start, e('turn.ended', 110, { status: 'completed' })];
    expect(p(done)).toMatchObject({ anim: 'cheer', next: 3110 });
    expect(p(done, 3110).anim).toBe('idle');
    expect(p(done, 3110, true)).toMatchObject({ anim: 'confused', rank: 2 });
    const s = snap([start, e('turn.ended', 110, { status: 'limit' })]);
    s.quota = { [th.island]: { windows: [], rejectedReset: 15000 } as any };
    expect(pose(s, th, 110, 0)).toMatchObject({ anim: 'sleep', sign: 'z', next: 15000 });
    expect(p([start, e('turn.ended', 110, { status: 'interrupted' })]).anim).toBe('idle');
});
test.each(['provider.startingCodex', 'provider.connecting', 'unknown.activity'])(
    'unmapped activity %s thinks without replacing the label',
    code => {
        const rows = [start, e('activity', 101, { labelMsg: { code } })];
        expect(pose(snap(rows), th, 120, 0)).toMatchObject({ anim: 'think', sign: '', label: t('en', code) });
    },
);
test.each([2, 3])(
    'foreground clouds clear all ten character cells and signs for a full drift at %sx',
    scale => {
        const s = snap([]);
        s.settings = {
            ...s.settings,
            islands: Array.from({ length: 10 }, (_, n) => island({ id: String(n) })),
        };
        const map = layout(projectScene(s, 0, 0).actors, { width: 1000, height: 720 }, scale);
        expect(map.lanes.length).toBeGreaterThan(1);
        for (const lane of map.lanes) {
            const period = (map.width + lane.cloud.size[0] + 60) / 0.004;
            for (let step = 0; step <= 128; step++) {
                const r = cloudRect(lane, map.width, (period * step) / 128);
                for (const spot of map.spots) {
                    if (!spot.actor) continue;
                    const { cell, anchor, figureHeight } = spot.actor.character;
                    const foot = spot.y + spot.terrain.stand[1],
                        left = spot.x + spot.terrain.stand[0] - anchor[0];
                    const top = foot - Math.max(anchor[1], figureHeight + 22) - 1,
                        bottom = foot - anchor[1] + cell[1] + 1;
                    // Include the bob in both directions and the highest sleeping sign.
                    if (r.x < left + cell[0] && r.x + r.width > left)
                        expect(r.y + r.height <= top || r.y >= bottom).toBe(true);
                }
            }
        }
    },
);
test('attention wins over newer activity; a long-turn card survives the next turn', () => {
    const s = snap([start, e('approval.requested', 103, { id: 'a', title: 'Read' })]);
    s.state.threads.push({ ...th, id: 'b' });
    s.logs.b = [
        start,
        e('turn.ended', 700000, { status: 'completed' }),
        { ...e('turn.started', 710000), turnId: 'two' },
    ].map(v => ({ ...v, threadId: 'b' }));
    const a = projectScene(s, 710001, 100).actors[0];
    expect(a.pose.thread?.id).toBe('t');
    expect(a.cards).toEqual([{ thread: 'b', key: 'b:700000', ms: 699900 }]);
});
test('idle habits share a deadline, end on time, and sleep survives navigation', () => {
    // Local noon on a clear day, so the test does not depend on the runner's time zone.
    const noon = new Date(2026, 11, 3, 12).getTime(),
        s = snap([]),
        times: IdleTimes = new Map(),
        seen = new Map(s0.islands.map(i => [i.id, noon]));
    const scene = (now: number) => idleFlourishes(projectScene(s, now, now, seen), times, now);
    const first = scene(noon),
        deadline = first.next;
    expect(deadline - noon).toBeGreaterThanOrEqual(20000);
    expect(deadline - noon).toBeLessThanOrEqual(35000);
    const id = first.actors.find(a => times.get(a.island.id)?.start === deadline)!.island.id,
        end = times.get(id)!.end;
    const flair = scene(deadline).actors.find(a => a.island.id === id)!.pose.flair!;
    expect(habitList).toContain(flair.habit);
    expect(flair).toMatchObject({ start: deadline, end });
    expect(end - deadline).toBeGreaterThanOrEqual(1300);
    expect(scene(end).actors.find(a => a.island.id === id)!.pose.flair).toBeUndefined();
    const asleep = scene(noon + 600000);
    expect(asleep.actors.every(a => a.pose.anim === 'sleep' && !a.pose.sign)).toBe(true);
    // A long-idle nap is cosmetic, so by day the character still gets up for a habit, 45-90 s apart.
    const wake = Math.min(...[...times.values()].map(f => f.start));
    expect(wake - (noon + 600000)).toBeGreaterThanOrEqual(45000);
    expect(scene(wake).actors.some(a => a.pose.anim === 'sleep' && a.pose.flair)).toBe(true);
    // At night it sleeps through, and a quota sleep (rank 4, sign z) never gets a habit.
    const night = new Date(2026, 11, 4, 2).getTime(),
        late = new Map(s0.islands.map(i => [i.id, night - 700000]));
    const dark = idleFlourishes(projectScene(s, night, night, late), new Map(), night);
    expect(dark.actors.every(a => a.pose.anim === 'sleep')).toBe(true);
    expect(dark.next).toBe(Infinity);
});
test('habit tastes: life habits need a life sheet, rain keeps everyone under the parasol, picks are reproducible', () => {
    const noon = new Date(2026, 11, 3, 12);
    // A character without a life sheet (here a made-up key) never picks the life habits.
    for (const h of ['tea', 'read', 'stretch', 'walk'] as const) expect(weights('nobody', noon)[h]).toBe(0);
    expect(weights('fable', noon).read).toBeGreaterThan(weights('fable', noon).hop);
    expect(weights('astra', new Date(2026, 11, 3, 6)).stretch).toBe(3 * weights('astra', noon).stretch);
    let rainy = new Date(2026, 11, 1, 12);
    while (weather(rainy) !== 'rain') rainy = new Date(rainy.getTime() + 864e5);
    expect([weights('sol', rainy).walk, weights('sol', rainy).hop]).toEqual([0, 0]);
    const seq = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const run = () => {
            const r = seq(42);
            return Array.from({ length: 40 }, () => pick('gemini_s', noon, r));
        },
        a = run(),
        b = run();
    expect(a).toEqual(b);
    expect(new Set(a.map(x => x.habit)).size).toBeGreaterThan(3);
    for (const x of a) expect(weights('gemini_s', noon)[x.habit]).toBeGreaterThan(0);
    // Pastimes from a habit sheet stay off until install.py adds the sheet; then they follow the sky.
    for (const h of ['fish', 'water', 'music', 'stargaze', 'snack', 'sweep', 'garden', 'snowball'] as const)
        expect(weights('deepseek', noon, new Set())[h]).toBe(0);
    const drawn = new Set(['deepseek', 'qwen']),
        snowy = new Date(2026, 11, 1, 12),
        night = new Date(2026, 11, 3, 22);
    expect(weights('deepseek', noon, drawn).fish).toBeGreaterThan(0);
    expect(weights('deepseek', noon, drawn).stargaze).toBe(0);
    expect(weights('deepseek', night, drawn).stargaze).toBeGreaterThan(0);
    expect(weights('deepseek', noon, drawn).snowball).toBe(0);
    expect(weights('deepseek', snowy, drawn).snowball).toBeGreaterThan(0);
    expect([weights('qwen', rainy, drawn).garden, weights('qwen', night, drawn).water]).toEqual([0, 0]);
});
test('adjacency and deliveries derive from actual row and index transitions', () => {
    const s = snap([]);
    const a = projectScene(s, 0, 0).actors;
    const { spots } = layout([...a, ...a], { width: 740, height: 650 }, 2);
    expect(adjacent(spots[1], spots[2])).toBe(true);
    expect(adjacent(spots[1], spots[3])).toBe(false);
    expect(adjacent(spots[1], { ...spots[2], col: 2 })).toBe(false);
    const task = {
        id: 'task',
        phase: 'active',
        assignments: [
            { id: 'a', island: 'A', gate: 'review', attempts: [{ status: 'running', thread: 't' }] },
        ],
        coordinator: { island: 'B' },
    } as Task;
    s.state.tasks = [task];
    s.state.threads = [
        { ...th, island: 'A' },
        { ...th, id: 'next', island: 'B' },
    ];
    const after = structuredClone(s.state);
    current(after.tasks[0].assignments[0])!.status = 'missing';
    after.tasks[0].reportTurn = 'new';
    after.threads[0].relayTo = 'next';
    expect(transitions(s.state, after)).toEqual([
        { kind: 'report', from: 'A', to: 'dock' },
        { kind: 'report', from: 'dock', to: 'B' },
        { kind: 'relay', from: 'A', to: 'B' },
    ]);
    expect(transitions(after, after)).toEqual([]);
});
// F2 decor: every shop piece has a spot beside the feet; the pot and tea table share the water and tea habit spots.
test('bought decor has a fixed spot on every terrain', () => {
    const items = ['books', 'flowerPot', 'teaTable', 'bench', 'campfire', 'telescope'];
    for (const t of ['meadow', 'glacier', 'reef'])
        for (const it of items) expect(decorSpot(t, [64, 56], it)).toBeDefined();
    expect(decorSpot('meadow', [62, 58], 'flowerPot')).toEqual([42, 58]);
    expect(decorSpot('meadow', [62, 58], 'teaTable')).toEqual([81, 58]);
    expect(decorSpot('dock', [46, 50], 'bench')).toEqual([88, 64]);
    expect(decorSpot('meadow', [62, 58], 'rocket')).toBeUndefined();
    const spots = items.map(it => decorSpot('meadow', [62, 58], it)!.join());
    expect(new Set(spots).size).toBe(items.length);
});

test('island residents and idle stand-in character are separate; working threads display the active model character', () => {
    const [codex, claude] = s0.islands;
    expect(standCharacter(s0.islands, claude.id)?.key).toBe('fable');
    expect(residentsOf(claude).map(c => c.key)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(residentsOf(codex).map(c => c.key)).toEqual(['astra', 'sol', 'terra', 'luna']);

    // Idle: default stand-in character (Fable) stands on the island/float bar, while all 4 sisters live in the room.
    const idleSnap: Snapshot = {
        ...snap([]),
        state: { threads: [{ ...th, island: claude.id }], tasks: [], projects: [] },
        logs: {},
    };
    const idleActor = projectScene(idleSnap, 200, 0).actors.find(a => a.island.id === claude.id)!;
    expect(idleActor.character.key).toBe('fable');
    expect(idleActor.standCharacter.key).toBe('fable');
    expect(idleActor.residents.map(c => c.key)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);

    // Working on another model in the family (Haiku): Haiku displays the work status, standCharacter stays Fable.
    const workThread: Thread = {
        ...th,
        island: claude.id,
        options: { ...opt, model: 'claude-haiku-5-5' },
    };
    const workSnap: Snapshot = {
        ...snap([start, e('model', 101, { name: 'claude-haiku-5-5' })]),
        state: { threads: [workThread], tasks: [], projects: [] },
    };
    const busyActor = projectScene(workSnap, 200, 0).actors.find(a => a.island.id === claude.id)!;
    expect(busyActor.character.key).toBe('haiku');
    expect(busyActor.standCharacter.key).toBe('fable');
    expect(busyActor.residents.map(c => c.key)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);

    // When the work finishes and returns to idle, the default stand-in character (Fable) stands again.
    const doneSnap: Snapshot = {
        ...workSnap,
        logs: {
            t: [
                start,
                e('model', 101, { name: 'claude-haiku-5-5' }),
                e('turn.ended', 110, { status: 'completed' }),
            ],
        },
    };
    const afterDone = projectScene(doneSnap, 5000, 0).actors.find(a => a.island.id === claude.id)!;
    expect(afterDone.character.key).toBe('fable');

    // Hand-pinned default character stays respected during work while still keeping family sisters as residents.
    const pinnedSnap: Snapshot = {
        ...workSnap,
        settings: {
            ...s0,
            islands: s0.islands.map(i => (i.id === claude.id ? { ...i, character: 'sonnet' } : i)),
        },
    };
    const pinnedActor = projectScene(pinnedSnap, 200, 0).actors.find(a => a.island.id === claude.id)!;
    expect(pinnedActor.character.key).toBe('sonnet');
    expect(pinnedActor.standCharacter.key).toBe('sonnet');
    expect(pinnedActor.residents.map(c => c.key)).toEqual(['sonnet', 'fable', 'opus', 'haiku']);
});
