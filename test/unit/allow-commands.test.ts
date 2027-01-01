import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { codexWorkerCommand } from '../../src/main/providers/codex';
import { classify } from '../../src/shared/approval-class';
import { approval, type Run } from '../../src/main/providers/types';
import { current, fresh, status } from '../../src/shared/tasks';
import type { Decision } from '../../src/shared/types';

// 2a with the fake Claude: its [[fake:approval]] turn asks once (a file write); commands go through approval() directly.
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const until = async (f: () => unknown, ms = 30000) => {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > ms) throw Error('timeout: ' + f);
        await new Promise(r => setTimeout(r, 15));
    }
};
function setup() {
    const root = tempDir(path.resolve('.cache/test/allow-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    taskCatalog(s);
    services.push(s);
    const project = s.project(cwd),
        island = db.settings.islands.find(i => i.provider === 'claude')!.id;
    const key = s.tasks.command({
            op: 'create',
            title: 'T',
            goal: 'G',
            project,
            island: db.settings.islands[1].id,
        }) as string,
        t = s.tasks.task(key);
    return { s, db, cwd, project, island, t };
}
// A command approval as each provider raises it, against the real autoAllow of a thread.
function ask(s: Service, thread: string, command: string, cwd?: string) {
    const t = s.thread(thread),
        events: [string, any][] = [],
        answers: Decision[] = [];
    const r = {
        thread: t,
        approvals: new Map(),
        autoAllow: (c: { command: string; cwd?: string }) => s.autoAllow(t, c),
        n: { emit: (k: string, d: any) => events.push([k, d]) },
    } as unknown as Run;
    approval(
        r,
        'req-' + command,
        command,
        '',
        d => answers.push(d),
        true,
        command,
        undefined,
        {},
        { command, ...(cwd ? { cwd } : {}) },
    );
    return {
        auto:
            answers[0] === 'allow' &&
            events.some(([k, d]) => k === 'permission.auto' && d.by === 'assignment'),
        asked: events.some(([k]) => k === 'approval.requested'),
        events,
    };
}

test('2a: the button allows this request and, for this attempt, its ordinary commands; risky ones still ask; it ends with the attempt', async () => {
    const { s, cwd, island, t } = setup();
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [{ ...fresh(island, 'A'), title: 'A', brief: '[[fake:approval]]', permission: 'ask' }],
    });
    s.tasks.command({ op: 'approve', task: t.id });
    const a = t.assignments[0];
    await until(() => current(a) && s.active.get(current(a)!.thread)?.approvals.size, 15000);
    const r = current(a)!,
        item = { thread: r.thread, request: [...s.active.get(r.thread)!.approvals.keys()][0] };
    s.allowCommands(item.thread!, item.request!);
    expect(a.allowCommands).toBe(r.id);
    await until(() =>
        s.db.logs[item.thread!].some(
            e => e.kind === 'approval.resolved' && e.data.id === item.request && e.data.decision === 'allow',
        ),
    );
    // While that attempt runs: ordinary commands are allowed and recorded, risky ones ask.
    r.status = 'running';
    for (const c of ['npm test', 'python a.py', 'git status', 'Get-ChildItem src'])
        expect([c, ask(s, r.thread, c).auto]).toEqual([c, true]);
    for (const c of [
        'rm -rf src',
        'git push',
        'npm install x',
        'curl https://x.test',
        'cat .env',
        'echo x > C:\\elsewhere\\a.txt',
        'sudo ls',
        'Remove-Item .\\a',
    ])
        expect([c, ask(s, r.thread, c).asked]).toEqual([c, true]);
    expect(ask(s, r.thread, 'npm test', path.dirname(cwd)).asked).toBe(true);
    expect(ask(s, r.thread, 'git push').events.find(([k]) => k === 'approval.requested')![1].command).toBe(
        'yes',
    );
    // Its delegated worker counts too, unless read-only.
    const worker = s.thread(
        s.createWorker(s.thread(r.thread), island, s.thread(r.thread).options, 'w', r.turns[0] ?? 'x'),
    );
    expect(ask(s, worker.id, 'npm test').auto).toBe(true);
    worker.workerAccess = 'read';
    expect(ask(s, worker.id, 'npm test').asked).toBe(true);
    // Turned off on the task page, or a new attempt: it asks again.
    s.stopAllowing(t.id, a.id);
    expect(ask(s, r.thread, 'npm test').asked).toBe(true);
    a.allowCommands = r.id;
    r.status = 'completed';
    expect(ask(s, r.thread, 'npm test').asked).toBe(true);
    a.allowCommands = 'another-attempt';
    r.status = 'running';
    expect(ask(s, r.thread, 'npm test').asked).toBe(true);
}, 60000);

test('Codex worker checks the exact Windows action, not just a friendly display label', () => {
    const root = 'E:/project',
        wrap = (c: string) =>
            '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'' + c + "'",
        check = (raw: string, command: string) =>
            classify(codexWorkerCommand(raw, [{ command }]), root, root);
    const ordinary = 'Get-Content src/a.ts';
    expect(check(wrap(ordinary), ordinary)).toBe('other');
    for (const c of ['git push', 'rm a', 'cat .env', 'echo x > ../a', 'iex $code', 'echo $(whoami)'])
        expect(check(wrap(c), c), c).not.toBe('other');
    expect(check(wrap(ordinary) + ' ; echo x', ordinary)).not.toBe('other');
    expect(check(wrap(ordinary), 'echo x')).not.toBe('other');
    expect(codexWorkerCommand(wrap(ordinary), [])).toBe(wrap(ordinary));
});

test('worker commands: ordinary only, scoped to that worker, never read-only; stop, archive and removal revoke', () => {
    const { s, db, cwd, project, island } = setup(),
        parent = s.thread(s.create(project, island)),
        w = s.thread(s.createWorker(parent, island, parent.options, 'Review', 'turn')),
        other = s.thread(s.createWorker(parent, island, parent.options, 'Other', 'turn'));
    const ordinary = { command: 'Get-Content src/a.ts' };
    expect(s.autoAllow(w, ordinary)).toBe(false);
    w.allowCommands = true;
    expect(s.autoAllow(w, ordinary)).toBe(true);
    expect(s.autoAllow(parent, ordinary)).toBe(false);
    expect(s.autoAllow(other, ordinary)).toBe(false);
    for (const c of [
        'Remove-Item a',
        'git push',
        'cat .env',
        'npm install x',
        'curl https://example.test',
        'echo a > ../a',
        'iex $code',
        'sudo ls',
    ])
        expect(ask(s, w.id, c).asked, c).toBe(true);
    expect(ask(s, w.id, 'npm test', path.dirname(cwd)).asked).toBe(true);
    w.workerAccess = 'read';
    expect(s.autoAllow(w, ordinary)).toBe(false);
    w.workerAccess = 'ask';
    s.stopWorkerCommands(w.id);
    expect(s.autoAllow(w, ordinary)).toBe(false);
    expect(() => s.stopWorkerCommands(parent.id)).toThrow();
    w.allowCommands = true;
    s.archive(w.id, true);
    s.archive(w.id, false);
    expect(s.autoAllow(w, ordinary)).toBe(false);
    expect(new Store(db.root).state.threads.find(x => x.id === w.id)?.allowCommands).toBeUndefined();
    w.allowCommands = true;
    s.remove(w.id);
    expect(s.autoAllow(w, ordinary)).toBe(false);
    expect(() => s.thread(w.id)).toThrow();
});

test('2a: not for a chat outside a task, nor a read-only assignment', async () => {
    const { s, project, island, t } = setup();
    const chat = s.thread(s.create(project, island));
    expect(() => s.allowCommands(chat.id, 'x')).toThrow();
    expect(ask(s, chat.id, 'npm test').asked).toBe(true);
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [{ ...fresh(island, 'A'), title: 'A', brief: '[[fake:plain]]', permission: 'read' }],
    });
    s.tasks.command({ op: 'approve', task: t.id });
    const a = t.assignments[0];
    await until(() => current(a));
    expect(() => s.allowCommands(current(a)!.thread, 'x')).toThrow();
    a.allowCommands = current(a)!.id;
    current(a)!.status = 'running';
    expect(ask(s, current(a)!.thread, 'npm test').asked).toBe(true);
}, 60000);
