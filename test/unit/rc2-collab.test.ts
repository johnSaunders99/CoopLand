import fs from 'node:fs';
import { writeFixture } from '../fixtures/write-fixture';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { CouncilStore, checkSetup } from '../../src/main/council-store';
import { parseInspection } from '../../src/main/task-drafts';
import { councilEstimate, type CouncilSetup } from '../../src/shared/council';
import { workRecipients } from '../../src/shared/collab';
import { audience } from '../../src/shared/attachments';
import {
    current,
    done,
    latestCheck,
    revisionCount,
    blockers,
    type CollaborationDraft,
} from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
function fixture() {
    const root = tempDir(path.resolve('.cache/test/rc2-c-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const one = db.settings.islands[0],
        two = { ...one, id: uuid(), name: 'Second' };
    db.settings.islands = [one, two, { ...one, id: uuid(), provider: 'acp', preset: 'antigravity' }];
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    for (const i of [one, two])
        s.pool.set(i.id, {
            async send() {},
            async stop(r) {
                r.n.end('interrupted');
            },
            close() {},
        });
    const thread = s.create(s.project(root), one.id, { permission: 'ask', model: '', effort: '' });
    const seat = { island: one.id, model: '', effort: '' };
    const setup: CouncilSetup = {
        mode: 'single',
        origin: thread,
        rounds: 1,
        seats: [seat],
        question: 'Options?',
    };
    const work: CollaborationDraft = {
        op: 'collaborate',
        thread,
        through: 0,
        goal: 'Do it',
        title: 'Work',
        permission: 'ask',
        gate: 'review',
        implementer: one.id,
        reviewer: two.id,
        checkMode: 'reviewer',
        criteria: 'keep this\nfix that',
        maxRevisions: 1,
    };
    const finish = async (id: string, answer = 'result', state = 'completed') => {
        const run = s.active.get(id)!;
        run.n.emit('message.done', { role: 'assistant', id: 'result', text: answer });
        run.n.end(
            state,
            state === 'failed' ? 'Authentication required' : undefined,
            state === 'failed' ? 'auth' : undefined,
        );
        await Promise.resolve();
    };
    const approve = (c = work) => {
        const task = s.taskCommand(c) as string;
        const t = s.tasks.task(task);
        expect(t.phase).toBe('draft');
        expect(s.active.size).toBe(0);
        expect(t.coordinator?.thread).toBe(thread);
        s.taskCommand({ op: 'approve', task });
        const [a, b] = t.assignments;
        return {
            t,
            a,
            b,
            task,
            pass: () => s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass' }),
        };
    };
    return { s, thread, root, setup, seat, work, finish, approve };
}
const result = (version?: string, pass = true) =>
    JSON.stringify({
        version,
        items: [
            { index: 1, pass: true, reason: 'good' },
            { index: 2, pass, reason: 'evidence' },
        ],
    });

test('single seat retries only itself, then stops at the decision without a review', async () => {
    const { s, setup, seat, root, finish } = fixture();
    expect(councilEstimate(setup, s.snapshot()).turns).toBe(1);
    for (const v of [
        { rounds: 2 },
        { mode: undefined },
        { synthesis: seat },
        { stances: ['x'] },
        { seats: [seat, seat] },
    ])
        expect(() => checkSetup({ ...setup, ...v } as CouncilSetup)).toThrow();
    await s.council.command({ op: 'start', setup });
    const c = s.council.items[0];
    expect(s.thread(c.entries[0].thread).workerAccess).toBe('read');
    await finish(c.entries[0].thread, '', 'interrupted');
    expect(c.phase).toBe('paused');
    await s.council.command({ op: 'retry', id: c.id });
    await finish(c.entries[1].thread);
    expect(c.entries.map(e => [e.seat, e.step])).toEqual([
        [0, 'draft'],
        [0, 'draft'],
    ]);
    expect(new CouncilStore(root).items[0].phase).toBe('deciding');
    await s.council.command({ op: 'adopt', id: c.id, seat: 0 });
    await expect(s.council.command({ op: 'adopt', id: c.id, seat: 0 })).rejects.toThrow();
    expect(s.active.size).toBe(0);
});
test.each([true, false])(
    'comparison retains successful seats and only adds requested host synthesis: %s',
    async summary => {
        const { s, setup, seat, finish, thread } = fixture();
        const { model, effort } = s.thread(thread).options;
        Object.assign(setup, {
            mode: 'compare',
            seats: [seat, seat],
            stances: ['pro', 'con'],
            synthesis: summary ? { ...seat, model, effort } : undefined,
        });
        expect(councilEstimate(setup, s.snapshot()).turns).toBe(summary ? 3 : 2);
        await s.council.command({ op: 'start', setup });
        const c = s.council.items[0];
        await finish(c.entries[0].thread);
        await finish(c.entries[1].thread, '', 'interrupted');
        await s.council.command({ op: 'retry', id: c.id });
        await finish(c.entries[2].thread);
        if (summary) await finish(c.entries[3].thread);
        expect(c.entries.map(e => e.seat)).toEqual(summary ? [0, 1, 1, -1] : [0, 1, 1]);
        expect(c.phase).toBe('deciding');
    },
);
test('cancelled advice cannot be retried or converted', async () => {
    const { s, setup, work } = fixture();
    const id = (await s.council.command({ op: 'start', setup })) as string;
    await s.council.command({ op: 'stop', id });
    await expect(s.council.command({ op: 'retry', id })).rejects.toThrow();
    expect(() => s.taskCommand({ ...work, council: { id, round: 1 } })).toThrow();
    expect(s.db.state.tasks).toHaveLength(0);
});
test('reviewer sees the delivery before human approval; revision invalidates the old version and never signs for a user', async () => {
    const { s, finish, approve } = fixture();
    const { a, b, t, pass } = approve();
    expect(blockers(t, b)).toEqual([a.key]);
    await finish(current(a)!.thread);
    expect(pass).toThrow();
    expect(s.monitor.box.items.some(x => x.kind === 'review' && x.state === 'open')).toBe(false);
    const v = current(a)!.reviewVersion;
    expect(s.thread(current(b)!.thread).workerAccess).toBe('read');
    await finish(current(b)!.thread, result(v, false));
    expect(revisionCount(a)).toBe(1);
    expect(current(a)!.kind).toBe('revise');
    expect(a.attempts[0].decisions).toBeUndefined();
    const prompt = s.active.get(current(a)!.thread)!.text;
    expect(prompt).toContain('fix that');
    expect(prompt).not.toContain('keep this');
    expect(latestCheck(a)).toBeUndefined();
    await finish(current(a)!.thread);
    expect(current(a)!.reviewVersion).not.toBe(v);
    await finish(current(b)!.thread, result(current(a)!.reviewVersion));
    expect(latestCheck(a)?.state).toBe('pass');
    expect(done(a)).toBe(false);
    expect(a.doneBy).toBeUndefined();
    pass();
    expect(done(a)).toBe(true);
    expect(current(a)?.decisions?.[0].by).toBe('user');
});
test('coordinator uses original conversation and stops at the cap even under automatic completion', async () => {
    const { thread, finish, approve, work, s } = fixture();
    const { a } = approve({ ...work, checkMode: 'coordinator', reviewer: undefined, gate: 'auto' });
    for (let n = 0; n < 2; n++) {
        await finish(current(a)!.thread);
        expect(done(a)).toBe(false);
        expect(latestCheck(a)?.thread).toBe(thread);
        await finish(thread, result(current(a)?.reviewVersion, false));
    }
    expect(revisionCount(a)).toBe(1);
    expect(done(a)).toBe(false);
    expect(s.active.size).toBe(0);
});
test.each(['limit', 'interrupted', 'failed', 'completed'])(
    'non-verdict %s cannot authorize work or trigger revision',
    async state => {
        const { finish, approve, work } = fixture();
        const { a, b, pass } = approve(work);
        await finish(current(a)!.thread);
        await finish(current(b)!.thread, result('stale'), state);
        expect(revisionCount(a)).toBe(0);
        expect(latestCheck(a)?.state).toBe(
            state === 'failed' ? 'auth' : state === 'completed' ? 'invalid' : state,
        );
        expect(pass).toThrow();
        expect(parseInspection(result('stale'), 'current', 2)).toBeUndefined();
    },
);
test('existing coordinator stages exactly one next round without dispatch or overwriting the approved list', async () => {
    const { s, thread, setup, work, finish } = fixture();
    await s.council.command({ op: 'start', setup });
    const c = s.council.items[0];
    await finish(c.entries[0].thread, 'selected');
    const id = s.taskCommand({ op: 'fromThread', thread, title: 'Existing', goal: 'Original' }) as string;
    const t = s.tasks.task(id);
    const command = {
        ...work,
        task: id,
        revision: 0,
        council: { id: c.id, round: 1, seat: 0 },
        goal: 'selected',
    };
    s.taskCommand(command);
    expect(() => s.taskCommand({ ...command, revision: t.planRevision })).toThrow();
    t.autoDispatch = false;
    s.taskCommand({ op: 'approve', task: id });
    const previous = t.assignments;
    const next = { ...work, task: id, revision: t.planRevision };
    s.taskCommand(next);
    expect(t.roundDraft).toHaveLength(4);
    expect(t.roundDraft![3].dependsOn).toEqual(['A2']);
    expect(t.assignments).toBe(previous);
    expect(() => s.taskCommand(next)).toThrow();
    expect(s.db.state.tasks).toHaveLength(1);
    expect(s.active.size).toBe(0);
    s.taskCommand({ op: 'cancelRound', task: id, revision: t.planRevision! });
    expect(t.roundDraft).toBeUndefined();
    expect(s.active.size).toBe(0);
});
test('no privilege escalation, self-review, ACP review, changed audience or forged reviewer edits', () => {
    const { s, work, thread } = fixture();
    const attachments = {
        files: [{ name: 'a', text: 'private' }],
        images: [],
        confirm: audience(workRecipients(s.index(), 'reviewer', work.implementer, work.reviewer), false),
    };
    for (const command of [
        { ...work, reviewer: work.implementer },
        { ...work, permission: 'full' as const },
        { ...work, reviewer: s.db.settings.islands[2].id },
        { ...work, attachments, checkMode: 'none' as const, reviewer: undefined },
    ])
        expect(() => s.taskCommand(command)).toThrow();
    s.thread(thread).options.permission = 'read';
    expect(() => s.taskCommand(work)).toThrow();
    expect(s.db.state.tasks).toHaveLength(0);
    s.thread(thread).options.permission = 'ask';
    const task = s.taskCommand({ ...work, attachments }) as string;
    const t = s.tasks.task(task);
    t.draft!.assignments[1].permission = 'ask';
    expect(() => s.taskCommand({ op: 'approve', task })).toThrow();
    expect(s.active.size).toBe(0);
});

test('edits to a deliverable invalidate a recommendation before approval, retry checks only the new version', async () => {
    const { s, root, work, finish } = fixture();
    const task = s.taskCommand(work) as string;
    const t = s.tasks.task(task);
    t.draft!.assignments[0].deliverables = ['out.txt'];
    s.taskCommand({ op: 'approve', task });
    const [a, b] = t.assignments;
    const file = path.join(root, 'out.txt');
    fs.writeFileSync(file, 'first version');
    // Windows can round creation times below the dispatch millisecond.
    const stamp = new Date(current(a)!.startedAt + 1000);
    fs.utimesSync(file, stamp, stamp);
    await finish(current(a)!.thread);
    const version = current(a)!.reviewVersion!;
    await finish(current(b)!.thread, result(version));
    expect(latestCheck(a)?.state).toBe('pass');
    writeFixture(file, 'new');
    fs.utimesSync(file, stamp, stamp);
    expect(() => s.taskCommand({ op: 'action', task, assignment: a.id, action: 'pass' })).toThrow();
    expect(latestCheck(a)).toBeUndefined();
    expect(() => s.taskCommand({ op: 'retryCheck', task, assignment: a.id, version })).toThrow();
    s.taskCommand({ op: 'retryCheck', task, assignment: a.id, version: current(a)!.reviewVersion! });
    expect(a.attempts).toHaveLength(1);
    expect(b.attempts).toHaveLength(2);
    await finish(current(b)!.thread, result(version));
    expect(latestCheck(a)?.state).toBe('invalid');
    expect(done(b)).toBe(false);
    expect(done(a)).toBe(false);
});

test('a new task can carry selected council text and confirmed files only; later rounds still require explicit confirmation', async () => {
    const { s, setup, finish, work, thread } = fixture();
    const id = (await s.council.command({ op: 'start', setup })) as string;
    await finish(s.council.items[0].entries[0].thread, 'selected answer');
    const command = {
        ...work,
        council: { id, round: 1, seat: 0 },
        goal: 'selected answer',
        attachments: {
            files: [{ name: 'review.txt', text: 'shared sample' }],
            images: [],
            confirm: audience(workRecipients(s.index(), 'reviewer', work.implementer, work.reviewer), false),
        },
    };
    const task = s.taskCommand(command) as string;
    const t = s.tasks.task(task);
    expect(t.goal).toBe('selected answer');
    expect(s.active.size).toBe(0);
    expect(t.coordinator?.thread).toBe(thread);
    expect(() => s.taskCommand(command)).toThrow();
    expect(() => s.taskCommand({ ...command, task, revision: t.planRevision })).toThrow();
    s.taskCommand({ op: 'approve', task });
    const [a, b] = t.assignments;
    expect(s.active.get(current(a)!.thread)?.text).toContain('shared sample');
    await finish(current(a)!.thread);
    expect(s.active.get(current(b)!.thread)?.text).toContain('shared sample');
    await finish(current(b)!.thread, result(current(a)?.reviewVersion));
    const second = (await s.council.command({ op: 'start', setup })) as string;
    await finish(s.council.items[1].entries[0].thread, 'next answer');
    const next = {
        ...work,
        checkMode: 'none' as const,
        reviewer: undefined,
        task,
        revision: t.planRevision,
        council: { id: second, round: 1, seat: 0 },
        goal: 'next answer',
    };
    s.taskCommand(next);
    expect(t.assignments).toHaveLength(2);
    expect(s.active.size).toBe(0);
    s.taskCommand({ op: 'confirmPlan', phase: 'active', task, revision: t.planRevision!, full: [] });
    expect(t.assignments[2].round).toBe(2);
    expect(t.assignments[2].brief).toBe('next answer');
    expect(() => s.taskCommand({ ...next, revision: t.planRevision })).toThrow();
    expect(t.assignments[2].attempts).toHaveLength(1);
    expect(s.db.state.tasks).toHaveLength(1);
});
test('discarding a staged pair leaves the conversation and remaining draft intact', () => {
    const { s, work } = fixture();
    const task = s.taskCommand(work) as string;
    const t = s.tasks.task(task);
    s.taskCommand({ op: 'discardWork', task, revision: t.planRevision!, key: t.stagedWork![0].key });
    expect(t.draft?.assignments).toEqual([]);
    expect(t.stagedWork).toEqual([]);
    expect(s.active.size).toBe(0);
});
