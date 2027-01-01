import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { roomScene, newRoom, sampleFigure } from '../../src/renderer/islands/room-scene';
import {
    FLOOR_POLYGONS,
    findWalkPath,
    floorPolygon,
    pointInPolygon,
    restSpots,
    roomCapacity,
    samplePath,
} from '../../src/renderer/islands/wander';
import {
    artKind,
    providerKind,
    outfits,
    residentsOf,
    roomFor,
    rooms,
    subCharacter,
    characters,
    modelCharacter,
    helperFigure,
    family,
} from '../../src/shared/island-art';
import type { WorkItem } from '../../src/shared/work';
import type { Task } from '../../src/shared/tasks';
import type { Snapshot } from '../../src/shared/types';
import { lifeIsland } from '../../src/shared/group-chat';

function fixture() {
    const settings = defaults('en'),
        id = settings.islands[1].id,
        t = {
            id: 'thread',
            island: id,
            project: 'p',
            title: 'project',
            options: { model: '', effort: 'high', permission: 'ask' as const },
        };
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [t], tasks: [] },
        work: { thread: [] },
        logs: {},
        inbox: [],
        waits: {},
        models: {},
        minuteMs: 60000,
    };
    let memory = newRoom(id, 0);
    return {
        s,
        id,
        t,
        rows: s.work!.thread,
        paint: (now: number, reduce = false) => {
            const r = roomScene(s, id, now, { ...memory, reduce });
            memory = r.memory;
            return r;
        },
    };
}
const job = (n: number, type: WorkItem['type'] = 'subagent'): WorkItem => ({
    id: 'job' + n,
    type,
    background: true,
    origin: 'tool' + n,
    turnId: 'one',
    startedAt: n,
    status: 'running',
    title: 'Task ' + n,
    activity: 'Edit',
});

test('one island shares six stable desks across threads, including colliding provider IDs', () => {
    const { s, t, rows, paint } = fixture();
    rows.push(...Array.from({ length: 6 }, (_, n) => job(n)));
    s.state.threads.push({ ...t, id: 'other' });
    s.work!.other = [job(7)];
    s.work!.other[0].id = rows[2].id;
    let r = paint(100);
    expect(r.overflow).toBe(1);
    expect(r.figures.find(f => f.id === 'job0')).toMatchObject({
        phase: 'enter',
        anim: 'walk',
        flip: true,
        x: r.room.door[0],
    });
    r = paint(6000);
    expect(r.figures.find(f => f.id === 'job1')).toMatchObject({ phase: 'work', anim: 'type' });
    Object.assign(rows[1], { status: 'completed', endedAt: 6000 });
    r = paint(6001);
    expect(r.figures.find(f => f.id === 'job1')?.anim).toBe('deliver');
    expect(r.figures.find(f => f.kind === 'main')?.anim).toBe('highfive');
    expect(paint(7200).figures.find(f => f.id === 'job1')).toMatchObject({
        anim: 'walk',
        phase: 'leave',
        flip: false,
    });
    r = paint(11000);
    expect(r.overflow).toBe(0);
    expect(r.figures.filter(f => f.id === 'job2').map(f => f.seat)).toEqual([2, 1]);
    expect(r.figures.find(f => f.id === 'job1')).toBeUndefined();
});

test.each(['lost', 'failed', 'stopped'])('%s pauses sad for 1500 ms, then leaves, never replays', status => {
    const { rows, paint } = fixture();
    rows.push(job(0));
    paint(0);
    paint(4000);
    Object.assign(rows[0], { endedAt: 4000, status });
    expect(paint(5499).figures.find(f => f.kind === 'sub')?.anim).toBe('sad');
    expect(paint(5500).figures.find(f => f.kind === 'sub')?.anim).toBe('walk');
    expect(paint(14001).figures.filter(f => f.kind === 'sub')).toHaveLength(0);
});

test('no replay beyond cutoff; do not interrupt an approval to celebrate', () => {
    const { s, rows, paint } = fixture();
    rows.push({ ...job(0), endedAt: 5, status: 'completed' });
    expect(paint(10006).figures.filter(f => f.kind === 'sub')).toHaveLength(0);
    s.logs.thread = ['turn.started', 'approval.requested'].map((kind, n) => ({
        kind,
        threadId: 'thread',
        turnId: 'one',
        at: 20000 + n,
        seq: n + 1,
        data: { id: 'req' },
    })) as Snapshot['logs'][string];
    rows.push({ ...job(1), endedAt: 20002, status: 'completed' });
    const main = paint(20003).figures.find(f => f.kind === 'main');
    expect(main).toMatchObject({ anim: 'wave', sign: '!' });
});

test('machine capacity, chronological rotation, failed exit and two-second cooling period', () => {
    const { rows, paint } = fixture();
    rows.push(...Array.from({ length: 5 }, (_, n) => job(n, 'command')), {
        ...job(6, 'command'),
        background: false,
    });
    let r = paint(100);
    expect(r.figures.filter(f => f.kind === 'machine').map(f => f.skin)).toEqual([
        'computer',
        'engine',
        'server',
        'boiler',
    ]);
    Object.assign(rows[1], { endedAt: 300, status: 'failed', exitCode: 2 });
    r = paint(2299);
    expect(r.figures.find(f => f.id === 'job1')).toMatchObject({ sign: '×', period: Infinity, frame: 0 });
    r = paint(2300);
    expect(r.figures.find(f => f.id === 'job1')).toBeUndefined();
    expect(r.figures.find(f => f.id === 'job4')).toMatchObject({ skin: 'computer', seat: 1 });
    expect(r.figures.find(f => f.id === 'job6')).toBeUndefined();
});

test('reduced motion teleports on arrival, removes on departure, freezes frames and loop', () => {
    const { paint, rows } = fixture();
    rows.push(job(1));
    const r = paint(100, true);
    expect(r.loop).toBe(false);
    expect(r.figures.find(f => f.kind === 'sub')).toMatchObject({
        phase: 'work',
        frame: 0,
        x: r.room.subs[0][0],
    });
    Object.assign(rows[0], { status: 'completed', endedAt: 150 });
    expect(paint(151, true).figures.filter(f => f.kind === 'sub')).toHaveLength(0);
});

test('greetings only when idle; sleep survives visiting; busy clears leisure', () => {
    const { s, id } = fixture();
    const first = roomScene(s, id, 0, newRoom(id, 0));
    expect(first.figures.find(f => f.kind === 'main')?.anim).toBe('wave');
    expect(first.figures.find(f => f.kind === 'main')?.next).toBe(1500);

    s.islandFirstSeen = { [id]: 0 };
    const sleeping = roomScene(s, id, 600001, newRoom(id, 600001));
    expect(sleeping.figures.find(f => f.kind === 'main')?.anim).toBe('sleep');

    s.logs.thread = [{ kind: 'turn.started', at: 42, seq: 1, threadId: 'thread', turnId: 'one', data: {} }];
    expect(roomScene(s, id, 44, newRoom(id, 40)).memory.leisure).toBeUndefined();
});

test('dock hosts idle islands; a busy reporter enters, delivers and leaves', () => {
    const { s, id } = fixture();
    s.logs.thread = [{ kind: 'turn.started', at: 1, seq: 1, threadId: 'thread', turnId: 'one', data: {} }];
    const task = {
        id: 'task',
        phase: 'active',
        assignments: [
            { id: 'a', island: id, gate: 'review', attempts: [{ status: 'running', thread: 'thread' }] },
        ],
    } as Task;
    s.state.tasks = [task];
    let r = roomScene(s, 'dock', 50, newRoom('dock', 50));
    expect(r.figures.map(f => f.id)).not.toContain(id);
    expect(r.figures).toHaveLength(1);
    s.state = structuredClone(s.state);
    s.state.tasks[0].assignments[0].attempts[0].status = 'missing';
    r = roomScene(s, 'dock', 100, r.memory);
    let guest = r.figures.find(f => f.id === id)!;
    expect(guest.phase).toBe('enter');
    r = roomScene(s, 'dock', guest.next, r.memory);
    guest = r.figures.find(f => f.id === id)!;
    expect(guest.anim).toBe('deliver');
    r = roomScene(s, 'dock', guest.next, r.memory);
    guest = r.figures.find(f => f.id === id)!;
    expect(guest.phase).toBe('leave');
    expect(roomScene(s, 'dock', guest.next, r.memory).figures.find(f => f.id === id)).toBeUndefined();
});

test('room precedence, saved overrides and subagent identities across all 58 looks', () => {
    const { s } = fixture(),
        i = s.settings.islands[1];
    const deep = { ...i, preset: 'deepseek', name: 'Custom' };
    expect(artKind(deep)).toBe('deepseek');
    expect(providerKind(deep)).toBe('claude');
    const [{ character, terrain }] = outfits([deep]);
    expect([character.key, terrain.key, roomFor(deep, terrain.key).key]).toEqual([
        'deepseek',
        'reef',
        'reef',
    ]);
    expect(
        [
            roomFor({ ...i, room: 'techlab' }, 'forest'),
            roomFor(i, 'forest'),
            roomFor(i, 'meadow'),
            roomFor({ ...i, provider: 'acp', args: [] }, 'dunes'),
        ].map(r => r.key),
    ).toEqual(['techlab', 'forest', 'claude', 'shared']);
    expect(characters).toHaveLength(58);
    expect(characters.filter(c => c.group === 'core')).toHaveLength(20);
    for (const c of characters) {
        const [o] = outfits([{ ...i, character: c.key }]);
        expect(o.character.key).toBe(c.key);
        expect(subCharacter(o.character).key).toBe(
            (
                {
                    deepseek: 'deepseek_s',
                    deepseek_pro: 'deepseek_s',
                    gemini: 'gemini_s',
                    carbon: 'gemini_s',
                    astra: 'sol',
                    fable: 'opus',
                } as Record<string, string>
            )[c.key] ?? c.key,
        );
    }
});

test('lounge scales beyond 6 seats and still keeps guests while a report reaches the delivery table', () => {
    const { s, id } = fixture();
    // 12 idle islands total (+ 1 busy Claude island reporting).
    s.settings.islands.push(
        ...Array.from({ length: 11 }, (_, n) => ({ ...s.settings.islands[0], id: 'guest' + n })),
    );
    s.logs.thread = [{ kind: 'turn.started', at: 1, seq: 1, threadId: 'thread', turnId: 'one', data: {} }];
    const m = newRoom('dock', 0),
        waiting = roomScene(s, 'dock', 20, m);
    expect(waiting.figures).toHaveLength(12);
    expect(waiting.overflow).toBe(0);
    const visit = roomScene(s, 'dock', 100, { ...waiting.memory, reports: { [id]: 100 } });
    expect(visit.figures).toHaveLength(13);
    expect(visit.figures.find(f => f.id === id)).toMatchObject({ phase: 'enter', seat: -1 });
    expect(visit.figures.filter(f => f.seat >= 0).map(f => f.seat)).toEqual(waiting.figures.map(f => f.seat));
});

test('life island lounge scales beyond 6 members and idle members wander while typing/sleeping stay still', () => {
    const { s } = fixture();
    const claude = s.settings.islands[1];
    const seats = Array.from({ length: 12 }, (_, n) => ({
        island: claude.id,
        id: `${claude.id}/m${n}`,
        character: ['fable', 'opus', 'sonnet', 'haiku'][n % 4],
        name: `Member ${n}`,
        anim: n === 0 ? 'think' : n === 1 ? 'sleep' : 'tea',
    }));
    let r = roomScene(s, lifeIsland, 10, { ...newRoom(lifeIsland, 0), life: seats });
    expect(r.figures).toHaveLength(12);
    expect(r.overflow).toBe(0);

    const startPositions = new Map(r.figures.map(f => [f.key, [f.x, f.y]]));
    let sawWalk = false,
        now = 10;
    for (let step = 0; step < 30; step++) {
        now = Number.isFinite(r.next) ? r.next : now + 2000;
        r = roomScene(s, lifeIsland, now, r.memory);
        // Typing (seat 0) and sleeping (seat 1) never wander.
        expect(r.figures.find(f => f.id === `${claude.id}/m0`)?.walk).toBeUndefined();
        expect(r.figures.find(f => f.id === `${claude.id}/m1`)?.walk).toBeUndefined();
        if (r.figures.some(f => !!f.walk && f.anim === 'walk')) sawWalk = true;
    }
    expect(sawWalk).toBe(true);
    // At least one idle member actually moved to a different coordinate.
    expect(
        r.figures.some(f => {
            const p = startPositions.get(f.key);
            return p && (p[0] !== f.x || p[1] !== f.y);
        }),
    ).toBe(true);
});

test('island rooms host the whole family as wandering residents; working subagents are not duplicated', () => {
    const { s, id, rows } = fixture();
    const claude = s.settings.islands[1],
        codex = s.settings.islands[0];
    expect(residentsOf(claude).map(c => c.key)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(residentsOf(codex).map(c => c.key)).toEqual(['astra', 'sol', 'terra', 'luna']);

    let r = roomScene(s, id, 0, newRoom(id, 0));
    expect(r.figures.find(f => f.kind === 'main')?.skin).toBe('fable');
    expect(r.figures.filter(f => f.kind === 'resident').map(f => f.skin)).toEqual([
        'opus',
        'sonnet',
        'haiku',
    ]);

    // When Opus starts working as a subagent, she moves to the sub desk rather than being cloned as a resident.
    rows.push({ ...job(0), model: 'claude-opus-5-5' });
    r = roomScene(s, id, 100, r.memory);
    expect(r.figures.filter(f => f.kind === 'sub').map(f => f.skin)).toEqual(['opus']);
    expect(r.figures.filter(f => f.kind === 'resident').map(f => f.skin)).toEqual(['sonnet', 'haiku']);

    // Once the subagent finishes and leaves, Opus returns to live and wander as a resident.
    Object.assign(rows[0], { status: 'completed', endedAt: 4000 });
    r = roomScene(s, id, 15000, r.memory);
    expect(r.figures.filter(f => f.kind === 'sub')).toHaveLength(0);
    expect(r.figures.filter(f => f.kind === 'resident').map(f => f.skin)).toEqual([
        'opus',
        'sonnet',
        'haiku',
    ]);
});

test('idle residents wander, pause, and recover cleanly after a hidden window resumes', () => {
    const { s, id } = fixture();
    let r = roomScene(s, id, 0, newRoom(id, 0));
    let sawWalk = false,
        sawRestAfterWalk = false,
        now = 0;
    const walkedKeys = new Set<string>();
    for (let i = 0; i < 40; i++) {
        now = Number.isFinite(r.next) ? r.next : now + 2000;
        r = roomScene(s, id, now, r.memory);
        for (const f of r.figures) {
            if (f.walk && f.anim === 'walk') {
                sawWalk = true;
                walkedKeys.add(f.key);
                // Mid-walk sampling interpolates cleanly along the path.
                const mid = sampleFigure(f, Math.floor((f.walk.start + f.walk.end) / 2));
                expect(pointInPolygon([mid.x, mid.y], floorPolygon(r.room))).toBe(true);
            } else if (walkedKeys.has(f.key) && f.anim !== 'walk') {
                sawRestAfterWalk = true;
            }
        }
        if (sawWalk && sawRestAfterWalk) break;
    }
    expect(sawWalk).toBe(true);
    expect(sawRestAfterWalk).toBe(true);

    // Suspended window (10 minutes later): lands cleanly without replaying missed walks.
    const resumed = roomScene(s, id, now + 600_000, r.memory);
    expect(resumed.next).toBeGreaterThan(now + 600_000);
});

test('all nine rooms expand capacity, keep every walk path clear of furniture, and avoid target overlap', () => {
    expect(Object.keys(FLOOR_POLYGONS).sort()).toEqual(rooms.map(r => r.key).sort());
    for (const room of rooms) {
        const poly = floorPolygon(room);
        const cap = roomCapacity(room);
        expect(cap, room.key).toBeGreaterThan(6);
        const spots = restSpots(room, 16);
        expect(spots.length, room.key).toBeGreaterThanOrEqual(12);
        for (const p of spots) expect(pointInPolygon(p, poly), `${room.key} spot ${p}`).toBe(true);
        // Every pairwise furniture-avoiding path stays strictly inside the walkable floor polygon.
        for (let i = 0; i < spots.length; i++) {
            for (let j = i + 1; j < spots.length; j++) {
                const path = findWalkPath(spots[i], spots[j], room);
                for (let k = 0; k <= 16; k++) {
                    const pt = samplePath(path, 0, 16, k);
                    expect(
                        pointInPolygon([pt.x, pt.y], poly),
                        `${room.key} path ${spots[i]}->${spots[j]} at ${k}: ${pt.x},${pt.y}`,
                    ).toBe(true);
                }
            }
        }
    }

    // 14 guests in the shared lounge never stack onto identical target coordinates or deadlock.
    const { s } = fixture();
    const claude = s.settings.islands[1];
    const seats = Array.from({ length: 14 }, (_, n) => ({
        island: claude.id,
        id: `g${n}`,
        character: ['fable', 'opus', 'sonnet', 'haiku'][n % 4],
        name: `G${n}`,
        anim: 'tea',
    }));
    let r = roomScene(s, lifeIsland, 0, { ...newRoom(lifeIsland, 0), life: seats });
    let now = 0;
    for (let step = 0; step < 25; step++) {
        now = Number.isFinite(r.next) ? r.next : now + 1500;
        r = roomScene(s, lifeIsland, now, r.memory);
        const targets = Object.values(r.memory.wander ?? {}).map(w => w.pos);
        for (let i = 0; i < targets.length; i++) {
            for (let j = i + 1; j < targets.length; j++) {
                const d = Math.hypot(targets[i][0] - targets[j][0], targets[i][1] - targets[j][1]);
                expect(d).toBeGreaterThanOrEqual(11);
            }
        }
    }
});

test('poke lasts 800 ms and input memory is not mutated', () => {
    const { s, id } = fixture(),
        entry = roomScene(s, id, 0, newRoom(id, 0));
    const before = structuredClone(entry.memory);
    const quiet = roomScene(s, id, 1600, entry.memory);
    expect(entry.memory).toEqual(before);
    expect(quiet.next).toBeGreaterThan(1600);
    const poke = roomScene(s, id, 1800, { ...quiet.memory, poke: { key: 'main', at: 1800 } });
    expect(poke.figures.find(f => f.kind === 'main')).toMatchObject({ anim: 'poke', sign: '♥', next: 2600 });
    expect(roomScene(s, id, 2600, poke.memory).figures.find(f => f.kind === 'main')?.anim).not.toBe('poke');
});

// 12/11: a subagent is drawn as the character its model names; for the parent's own model a pure helper figure (little
// DeepSeek) stays, and an unknown model keeps the parent's helper figure. Sol is a Codex model too (gpt-6.2-sol).
test('subagents are drawn by their model, falling back to the helper figure', () => {
    const c = (k: string) => characters.find(x => x.key === k)!;
    expect(
        [
            'claude-haiku-5-5',
            'opus',
            'claude-fable-5-2',
            'gpt-terra',
            'gpt-6.2-sol',
            'GPT-6.2-Sol',
            'gpt-6.2-astra',
            'console-tool',
            '<synthetic>',
            '',
        ].map(m => modelCharacter(m)?.key ?? null),
    ).toEqual(['haiku', 'opus', 'fable', 'terra', 'sol', 'sol', 'astra', null, null, null]);
    expect(
        [
            helperFigure(c('fable'), 'claude-haiku-5-5'),
            helperFigure(c('fable'), 'claude-fable-5-2'),
            helperFigure(c('fable')),
            helperFigure(c('fable'), 'inherit'),
            helperFigure(c('opus'), 'sonnet'),
        ].map(x => x.key),
    ).toEqual(['haiku', 'fable', 'opus', 'opus', 'sonnet']);
    expect(
        [
            helperFigure(c('astra'), 'gpt-6.2-astra'),
            helperFigure(c('astra'), 'gpt-6.2-sol'),
            helperFigure(c('astra')),
            helperFigure(c('astra'), 'gpt-terra'),
            helperFigure(c('deepseek'), 'deepseek-chat'),
            helperFigure(c('gemini'), 'gemini-3-pro'),
        ].map(x => x.key),
    ).toEqual(['astra', 'sol', 'sol', 'terra', 'deepseek_s', 'gemini']);
    const { s, rows, paint } = fixture(),
        [codex, claude] = s.settings.islands;
    expect(family(claude).map(x => x.key)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(family(codex).map(x => x.key)).toEqual(['astra', 'sol', 'terra', 'luna']);
    rows.push({ ...job(0), model: 'claude-haiku-5-5' }, job(1), { ...job(2), model: 'claude-sonnet-5-5' });
    expect(
        paint(100)
            .figures.filter(f => f.kind === 'sub')
            .map(f => [f.id, f.skin]),
    ).toEqual([
        ['job0', 'haiku'],
        ['job1', 'opus'],
        ['job2', 'sonnet'],
    ]);
});
