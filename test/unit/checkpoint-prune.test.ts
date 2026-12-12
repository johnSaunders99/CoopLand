import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { seed } from '../fixtures/shadow';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Shadow } from '../../src/main/shadow';
import { tr } from '../../src/shared/i18n';
import type { Thread } from '../../src/shared/types';
import type { Point } from '../../src/shared/checkpoints';

let root: string, cwd: string, s: Service, t: Thread, g: Shadow;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/prune-'));
    cwd = path.join(root, 'project');
    seed(cwd, false);
    const db = new Store(root);
    s = new Service(db, () => {});
    t = s.thread(s.create(s.project(cwd), db.settings.islands[0].id));
    g = new Shadow(root, t.project, cwd, db.settings.checkpoints);
});
afterEach(() => s.close());
// One finished turn: a before point, a change, an after point. Each turn's refs get their own time, a second apart
// and an hour ago, as real turns are; quick test turns could otherwise tie on Windows' ~15.6 ms file clock. The
// shadow's own refs/coopland/latest keeps the current time: cleanup must never take it for the newest turn.
let tick = 0;
async function turn(content: string) {
    const u = uuid(),
        points: Point[] = [];
    for (const phase of ['before', 'after'] as const) {
        if (phase === 'after') fs.writeFileSync(path.join(cwd, 'README.md'), content);
        const p = await g.snapshot(t.id, u, phase);
        expect(p.skipped, p.detail).toBeUndefined();
        s.record(t.id, u, 'checkpoint', p);
        points.push(p);
    }
    const when = new Date(Date.now() - 3600000 + ++tick * 1000);
    for (const n of fs.readdirSync(refs(u))) fs.utimesSync(path.join(refs(u), n), when, when);
    return { u, points };
}
const refs = (u: string) => path.join(g.dir, 'refs', 'coopland', t.id, u);
const age = (u: string, days: number) => {
    const when = new Date(Date.now() - days * 86400000);
    for (const n of fs.readdirSync(refs(u))) fs.utimesSync(path.join(refs(u), n), when, when);
};
const loose = (sha: string) => path.join(g.dir, 'objects', sha.slice(0, 2), sha.slice(2));
const cleared = tr('restore.checkpointCleared');

test('every snapshot is a root commit, so an expired turn really frees its objects', async () => {
    const a = await turn('a'.repeat(5000)),
        b = await turn('b');
    for (const p of [...a.points, ...b.points])
        expect(inflateSync(fs.readFileSync(loose(p.commit!))).toString('latin1')).not.toMatch(/\nparent /);
    age(a.u, 40);
    expect(await s.checkpoints.prune(t.project, 30, 0)).toMatchObject({ removed: 2 });
    expect(fs.existsSync(refs(a.u))).toBe(false);
    for (const p of a.points) {
        expect(await g.exists(p.commit!)).toBe(false);
        expect(fs.existsSync(path.join(g.dir, 'info', 'large-' + p.commit))).toBe(false);
    }
    expect((await s.checkpoints.diff(t.id, a.u)).reason).toBe(cleared);
    expect((await s.checkpoints.diff(t.id, b.u)).rows.map(r => r.path)).toContain('README.md');
    // Nothing is old enough now; keepDays 0 keeps everything.
    expect(await s.checkpoints.prune(t.project, 30, 0)).toMatchObject({ removed: 0 });
    expect(await s.checkpoints.prune(t.project, 0, 0)).toMatchObject({ removed: 0 });
}, 60000);

test('over the size cap the oldest turns go first and the newest turn always stays', async () => {
    const a = await turn('one'),
        b = await turn('two'),
        c = await turn('three');
    const r = await s.checkpoints.prune(t.project, 0, 0.00001);
    expect(r.removed).toBeGreaterThan(0);
    for (const x of [a, b]) expect((await s.checkpoints.diff(t.id, x.u)).reason).toBe(cleared);
    expect((await s.checkpoints.diff(t.id, c.u)).rows.map(r => r.path)).toContain('README.md');
    // A project with a running turn is skipped, never pruned underneath it.
    s.active.set('busy', { thread: t } as any);
    expect(await s.checkpoints.prune(t.project, 0, 0.00001)).toMatchObject({ skipped: true, removed: 0 });
    s.active.delete('busy');
}, 60000);
