import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { threadFiles } from '../../src/main/relay';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

const frame = {};
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
});

function setup() {
    const dir = tempDir(path.resolve('.cache/test/reveal-extra-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const folder = (name: string) => {
        const p = path.join(dir, name);
        fs.mkdirSync(p);
        return fs.realpathSync.native(p);
    };
    const root = folder('project'),
        extra = folder('Extra Reports'),
        outside = folder('Extra Reports-old');
    const s = (service = new Service(
        new Store(dir),
        () => {},
        undefined,
        undefined,
        () => frame,
    ));
    taskCatalog(s);
    s.db.settings.checkpoints.enabled = false;
    const project = s.project(root),
        island = s.db.settings.islands[0].id;
    const t = s.thread(s.create(project, island));
    const reveal = (file: string) => threadFiles(s, s.thread(t.id)).reveal(file);
    s.setExtraFolders(project, [extra]);
    const file = path.join(extra, 'report.md');
    fs.writeFileSync(file, 'report');
    return { s, t, project, root, extra, outside, folder, file, reveal };
}

test('Reveal uses only the calling project’s live registrations and keeps missing-file parent fallback', () => {
    const { s, t, project, root, extra, folder, file, reveal } = setup();
    const local = path.join(root, 'local.md');
    fs.writeFileSync(local, 'local');
    expect(reveal('local.md')).toEqual({ path: local, revealed: 'file' });
    expect(reveal(local)).toEqual({ path: local, revealed: 'file' });
    expect(reveal(file.replaceAll('\\', '/'))).toEqual({ path: file, revealed: 'file' });
    expect(reveal(path.join(extra, 'gone', 'file.md'))).toEqual({ path: extra, revealed: 'parent' });
    const other = s.project(folder('other'));
    const th = s.thread(s.create(other, t.island));
    expect(() => threadFiles(s, th).reveal(file)).toThrow();
    s.setExtraFolders(other, [extra]);
    s.setExtraFolders(project, []);
    expect(() => reveal(file)).toThrow();
    expect(threadFiles(s, th).reveal(file).path).toBe(file);
});

test('Reveal refuses sibling prefixes, relative escapes, shortcuts and untrusted path syntax', () => {
    const { extra, outside, reveal } = setup();
    fs.writeFileSync(path.join(outside, 'report.md'), 'outside');
    for (const raw of [
        path.join(outside, 'report.md'),
        '../Extra Reports/report.md',
        extra + '/../Extra Reports/report.md',
        extra + '/file.LNK',
        extra + '/file.lnk/sub',
        extra + '/report.md:stream',
        extra + '/x\0',
        '\\\\host\\share\\file',
        'Z:relative',
        'x'.repeat(4097),
        null as unknown as string,
    ])
        expect(() => reveal(raw)).toThrow();
});

test('Reveal rechecks real paths for files, missing parents and a replaced registered folder', async () => {
    const { extra, outside, file, reveal } = setup();
    fs.writeFileSync(path.join(outside, 'report.md'), 'not granted');
    fs.symlinkSync(outside, path.join(extra, 'exit'), 'junction');
    expect(() => reveal(path.join(extra, 'exit', 'report.md'))).toThrow();
    expect(() => reveal(path.join(extra, 'exit', 'gone.md'))).toThrow();
    // Windows can briefly lock the newly created junction. Retry only fixture
    // setup, never the boundary check, and require the real rename to succeed.
    const replace = () => fs.renameSync(extra, extra + '-previous');
    if (process.platform === 'win32') await vi.waitFor(replace, { timeout: 2000, interval: 100 });
    else replace();
    fs.symlinkSync(outside, extra, 'junction');
    expect(() => reveal(file)).toThrow();
});

test('an isolated assignment resolves relative paths in its worktree, never the main project', async () => {
    const { s, t, project, root, folder, file, reveal } = setup();
    const work = folder('worktree');
    const task = s.tasks.command({ op: 'create', project, title: 'Test', goal: 'Review' }) as string;
    const state = s.tasks.task(task);
    state.autoDispatch = false;
    const input = { ...fresh(t.island, 'A'), title: 'Test', brief: 'Review', isolate: true };
    s.tasks.command({ op: 'draft', task, assignments: [input] });
    await s.authority.attachPanel().command(frame, {
        action: 'environment',
        task: state.id,
        revision: state.planRevision ?? 0,
        capability: 'git',
        state: 'available',
        confirmed: true,
    });
    s.tasks.command({ op: 'approve', task });
    const a = state.assignments[0];
    a.worktree = {
        root: work,
        folder: work,
        top: root,
        branch: 'a',
        base: 'base',
        createdAt: 1,
        state: 'active',
    };
    t.task = task;
    t.assignment = a.id;
    for (const base of [root, work]) fs.writeFileSync(path.join(base, 'local.md'), 'local');
    expect(reveal('local.md').path).toBe(path.join(work, 'local.md'));
    expect(() => reveal(path.join(root, 'local.md'))).toThrow();
    expect(reveal(file).path).toBe(file);
});
