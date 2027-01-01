import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { taskRemoval } from '../../src/shared/task-removal';
import { fresh, type Assignment, type Attempt } from '../../src/shared/tasks';

let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
});

function fixture() {
    const root = tempDir(path.resolve('.cache/test/rc3-removal-'));
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_DATA', root);
    const s = (service = new Service(new Store(root), () => {}));
    s.db.settings.checkpoints.enabled = false;
    const project = s.project(root);
    const island = s.db.settings.islands[0].id;
    const task = s.taskCommand({ op: 'create', project, title: 'Plan', goal: 'Goal' }) as string;
    const t = s.tasks.task(task);
    const th = s.thread(s.create(project, island));
    const attempt: Attempt = {
        id: uuid(),
        n: 1,
        thread: th.id,
        kind: 'dispatch',
        startedAt: 1,
        turns: [],
        status: 'stopped',
    };
    const a: Assignment = { ...fresh(island), id: uuid(), task, attempts: [attempt] };
    t.phase = 'active';
    t.assignments = [a];
    Object.assign(th, { task, assignment: a.id, role: 'worker' });
    const remove = () => s.taskCommand({ op: 'delete', task });
    const blocked = () => {
        expect(taskRemoval(s.snapshot(), t).kind).toBe('blocked');
        expect(remove).toThrow();
        expect(s.tasks.task(task)).toBe(t);
        expect(th.task).toBe(task);
    };
    return { s, t, th, a, attempt, task, remove, blocked, root, project, island };
}

test('main process and board both wait for background jobs, delegated jobs and manual verification', () => {
    const { s, th, blocked, remove, island } = fixture();
    const worker = s.createWorker(th, island, th.options, 'Worker', uuid());
    const job = {
        type: 'command',
        id: 'bg',
        origin: 'run',
        turnId: uuid(),
        status: 'running',
        title: 'Background',
        startedAt: 1,
        background: true,
    } as const;
    for (const id of [th.id, worker]) {
        s.db.work[id] = [job];
        blocked();
        s.db.work[id] = [];
        s.verifier.live.set('manual', { thread: id, auto: false });
        blocked();
        s.verifier.live.clear();
    }
    remove();
    expect(th.task).toBeUndefined();
    expect(s.thread(worker).delegatedFrom?.thread).toBe(th.id);
});

test('unsettled delivery, retained worktree and queued verification cannot be removed', () => {
    const { s, th, a, attempt, blocked, remove } = fixture();
    s.deliveries.rows.push({
        kind: 'relay',
        thread: uuid(),
        source: th.id,
        id: uuid(),
        createdAt: 1,
        updatedAt: 1,
        fingerprint: 'draft',
        state: 'uncertain',
        chars: 1,
    });
    blocked();
    s.deliveries.rows[0].state = 'dismissed';
    a.worktree = { root: '', folder: '', top: '', branch: '', base: '', createdAt: 1, state: 'merged' };
    blocked();
    a.worktree.state = 'removed';
    attempt.status = 'completed';
    attempt.verify = { id: uuid(), command: 'check', status: 'queued', at: 1 };
    blocked();
    attempt.verify.status = 'passed';
    remove();
    expect(th.assignment).toBeUndefined();
});

test('stopping is reversible; explicit cancellation releases all rounds without waiving review or rearming quota', async () => {
    const { s, root, task, t, th, a, attempt, remove, project, island } = fixture();
    const keep = path.join(root, 'keep.txt');
    fs.writeFileSync(keep, 'content');
    const other = s.thread(s.create(project, island));
    other.autoResume = true;
    attempt.status = 'paused';
    a.round = 1;
    t.assignments.push({ ...fresh(island, 'B'), id: uuid(), task, round: 2, attempts: [], dependsOn: ['A'] });
    const turn = uuid();
    th.autoResume = true;
    s.record(th.id, turn, 'turn.ended', { status: 'limit' });
    th.resetOnce = { turn, at: 20, state: 'armed' };
    expect(remove).toThrow();
    await s.taskCommand({ op: 'halt', task });
    expect(th.resetOnce).toBeUndefined();
    expect(remove).toThrow();
    const choice = taskRemoval(s.snapshot(), t);
    if (choice.kind !== 'cancel') throw Error('Missing cancellation');
    const { command } = choice;
    expect(() => s.taskCommand({ ...command, haltedAt: 0 })).toThrow();
    expect(() => s.taskCommand({ ...command, revision: 8 })).toThrow();
    expect(() => s.taskCommand({ ...command, signature: 'stale' })).toThrow();
    s.verifier.live.set('after-confirm', { thread: th.id, auto: false });
    expect(() => s.taskCommand(command)).toThrow();
    s.verifier.live.clear();
    const events = s.db.logs[th.id].slice();
    const usage = s.db.removedUsage.slice();
    s.taskCommand(command);
    expect(s.db.state.tasks).not.toContain(t);
    expect(s.thread(th.id).task).toBeUndefined();
    expect(th.autoResume).toBe(false);
    expect(other.autoResume).toBe(true);
    expect(attempt.status).toBe('paused');
    expect(a.doneBy).toBeUndefined();
    expect(s.db.logs[th.id]).toEqual(events);
    expect(s.db.removedUsage).toEqual(usage);
    expect(fs.readFileSync(keep, 'utf8')).toBe('content');
    await s.limits.tick(Date.now() + 60000);
    expect(s.active.size).toBe(0);
});

test('failed project preflight leaves all earlier tasks and conversations in place', async () => {
    const { s, project, island, t, th } = fixture();
    const other = s.thread(s.create(project, island));
    s.verifier.live.set('manual', { thread: other.id, auto: false });
    await expect(s.removeProject(project)).rejects.toThrow();
    expect(s.tasks.task(t.id)).toBe(t);
    expect(s.thread(th.id).task).toBe(t.id);
    expect(s.thread(other.id)).toBe(other);
    s.verifier.live.clear();
});
