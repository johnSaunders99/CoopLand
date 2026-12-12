import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { approval, type Run } from '../../src/main/providers/types';
import { current, fresh, status } from '../../src/shared/tasks';
import type { Decision } from '../../src/shared/types';

// 2a with the fake Claude: its [[fake:approval]] turn asks once (a file write); commands go through approval() directly.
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
