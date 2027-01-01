import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { taskCatalog } from '../fixtures/effort-catalog';
import { fixtureGit, seed } from '../fixtures/shadow';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { inspect } from '../../src/main/task-preflight';
import { ProjectView } from '../../src/main/project-view';
import { branchName, conflicts, gitError, place } from '../../src/main/worktree';
import { blockers, current, fresh, status, workspaceKey } from '../../src/shared/tasks';
import { approval, type Run } from '../../src/main/providers/types';
import { say, t, tr } from '../../src/shared/i18n';
import { maskHome } from '../../src/main/task-engine';

// Separate worktrees with real git in a temp folder. The fake CLI edits README.md, deletes old.txt and adds
// src/fake-new.ts and dist/out.js in whatever folder it runs in.
// These fixtures exercise real Git on isolated repositories. Give the panel the same
// revision-bound observation as a desktop host before approval, not permission to dispatch.
const frame = {};
function desktopFixture(db: Store) {
    const service = new Service(
        db,
        () => {},
        undefined,
        undefined,
        () => frame,
    );
    service.authority.attachPanel();
    return service;
}
async function approveWorktree(s: Service, task: string) {
    const t = s.tasks.task(task);
    const checks = () =>
        inspect(s, t, t.draft!.assignments).flatMap(row =>
            row.findings.filter(f => f.need === 'git' && f.source === 'isolate'),
        );
    expect(checks().length).toBeGreaterThan(0);
    expect(checks().every(f => f.blocking && f.state === 'unknown')).toBe(true);
    await s.authority.panel!.command(frame, {
        task,
        action: 'environment',
        confirmed: true,
        revision: t.planRevision ?? 0,
        capability: 'git',
        state: 'available',
    });
    expect(checks().every(f => !f.blocking && f.state === 'available')).toBe(true);
    expect(t.assignments).toHaveLength(0);
    s.tasks.command({ op: 'approve', task });
}
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const until = async (f: () => unknown, ms = 60000) => {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > ms) throw Error('timeout: ' + f);
        await new Promise(r => setTimeout(r, 20));
    }
};
const read = (f: string) => fs.readFileSync(f, 'utf8');
// deps: the project's node_modules. 'untracked' (a plain install), 'none', or 'tracked': index.js committed and then
// changed, plus an untracked other/x.js beside it. ignored: the project's .gitignore lists node_modules/ (committed).
function setup(
    o: { ignored?: boolean; deps?: 'untracked' | 'none' | 'tracked'; holdDependent?: boolean } = {},
) {
    const root = tempDir(path.resolve('.cache/test/worktree-')),
        cwd = path.join(root, 'project'),
        config = path.join(root, 'gitconfig');
    fs.writeFileSync(config, '');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    seed(cwd, true);
    if (o.ignored) {
        fs.appendFileSync(path.join(cwd, '.gitignore'), 'node_modules/\n');
        // Only this file: the seed's staged change stays staged.
        fixtureGit(cwd, 'commit', '--no-verify', '-qm', 'ignore deps', '--', '.gitignore');
    }
    if (o.deps !== 'none') {
        fs.mkdirSync(path.join(cwd, 'node_modules', 'pkg'), { recursive: true });
        fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'keep');
    }
    if (o.deps === 'tracked') {
        fixtureGit(cwd, 'add', '-f', 'node_modules/pkg/index.js');
        fixtureGit(cwd, 'commit', '--no-verify', '-qm', 'vendored dep', '--', 'node_modules/pkg/index.js');
        fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'changed');
        fs.mkdirSync(path.join(cwd, 'node_modules', 'other'));
        fs.writeFileSync(path.join(cwd, 'node_modules', 'other', 'x.js'), 'extra');
    }
    const db = new Store(root),
        s = desktopFixture(db);
    taskCatalog(s);
    services.push(s);
    const project = s.project(cwd),
        island = db.settings.islands[0].id;
    const key = s.tasks.command({
            op: 'create',
            title: 'T',
            goal: 'G',
            project,
            island: db.settings.islands[1].id,
        }) as string,
        t = s.tasks.task(key);
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [
            { ...fresh(island, 'A'), title: 'A', brief: '[[fake:edit]]', permission: 'full', isolate: true },
            {
                ...fresh(island, 'B'),
                title: 'B',
                brief: o.holdDependent ? '[[fake:worker-command]]' : '[[fake:plain]]',
                dependsOn: ['A'],
            },
        ],
    });
    return { root, cwd, db, s, project, t };
}

test('helpers: branch names are plain, and git apply errors name the refused files', () => {
    expect(branchName('前端 A/1', '0123456789ab')).toBe('coopland/A1-01234567');
    expect(branchName('中文', '0123456789ab', 2)).toBe('coopland/work-01234567-3');
    expect(
        conflicts(
            'error: patch failed: README.md:1\nerror: README.md: patch does not apply\nerror: src/x.ts: already exists in working directory\nerror: old.txt: does not exist in working directory\nwarning: x',
        ),
    ).toEqual(['README.md', 'src/x.ts', 'old.txt']);
});

test('an isolated assignment works in its own worktree; you merge, undo, see conflicts and remove it', async () => {
    const { root, cwd, s, project, t } = setup({ holdDependent: true });
    expect(await s.worktrees.available(project)).toBe(true);
    const head = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim(),
        readme = read(path.join(cwd, 'README.md')),
        staged = fixtureGit(cwd, 'diff', '--cached', '--name-only').toString(),
        porcelain = fixtureGit(cwd, 'status', '--porcelain').toString();
    await approveWorktree(s, t.id);
    const [a, b] = t.assignments;
    await until(() => status(t, a) === 'done');
    const w = a.worktree!,
        thread = s.thread(current(a)!.thread);
    // Worked in the worktree; the project folder is untouched.
    expect(path.relative(path.join(root, 'worktrees'), w.root)).not.toMatch(/^\.\./);
    expect(w).toMatchObject({
        state: 'active',
        branch: 'coopland/A-' + a.id.slice(0, 8),
        linked: ['node_modules'],
    });
    // It starts from the project folder as it was, uncommitted work included, on top of HEAD; ignored files stay out.
    expect(w.base).not.toBe(head);
    expect(
        fixtureGit(cwd, 'rev-parse', w.base + '^')
            .toString()
            .trim(),
    ).toBe(head);
    expect([read(path.join(w.folder, 'stage')), read(path.join(w.folder, 'dirty'))]).toEqual([
        'staged',
        'changed',
    ]);
    expect(read(path.join(w.folder, 'untracked'))).toBe('new');
    expect(fs.existsSync(path.join(w.folder, 'ignored.txt'))).toBe(false);
    // An untracked node_modules the project does not ignore stays out of the snapshot; the worktree links it instead.
    expect(fixtureGit(cwd, 'ls-tree', '-r', '--name-only', w.base).toString()).not.toContain('node_modules/');
    // Your index, HEAD and folder are as they were.
    expect(fixtureGit(cwd, 'status', '--porcelain').toString()).toBe(porcelain);
    expect(fixtureGit(cwd, 'diff', '--cached', '--name-only').toString()).toBe(staged);
    expect(place(s, thread).cwd).toBe(w.folder);
    expect(read(path.join(w.folder, 'README.md'))).toContain('fake edit');
    expect(read(path.join(cwd, 'README.md'))).toBe(readme);
    expect(fs.existsSync(path.join(cwd, 'src', 'fake-new.ts'))).toBe(false);
    expect(fs.lstatSync(path.join(w.folder, 'node_modules')).isSymbolicLink()).toBe(true);
    await until(
        () => (s.db.logs[thread.id] ?? []).filter(e => e.kind === 'checkpoint' && e.data.commit).length === 2,
    );
    expect(fs.existsSync(path.join(root, 'shadow', project + '-wt-' + a.id + '.git'))).toBe(true);
    expect((await new ProjectView(s).read(thread.id, 'README.md')).text).toContain('fake edit');
    // A worker it starts works there too.
    const worker = s.thread(s.createWorker(thread, thread.island, thread.options, 'w', current(a)!.turns[0]));
    expect(place(s, worker).cwd).toBe(w.folder);
    // Waits for you; B waits for the merge.
    expect(
        s.monitor.box.items.some(i => i.kind === 'merge' && i.assignment === a.id && i.state === 'open'),
    ).toBe(true);
    expect(blockers(t, b)).toEqual(['A']);
    const rows = (await s.worktrees.diff(t.id, a.id)).rows;
    expect(Object.fromEntries(rows.map(r => [r.path, r.status]))).toEqual({
        'README.md': 'modified',
        'old.txt': 'deleted',
        'src/fake-new.ts': 'added',
        'dist/out.js': 'added',
    });
    const server = s.pool.get(s.key(thread));
    const commands = vi.spyOn(s, 'sharedModules');
    // Merge: working files only, no index change, no commit.
    expect(await s.worktrees.apply(t.id, a.id)).toEqual({ applied: 4 });
    expect(read(path.join(cwd, 'README.md'))).toContain('fake edit');
    expect(fs.existsSync(path.join(cwd, 'src', 'fake-new.ts'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, 'old.txt'))).toBe(false);
    expect(fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim()).toBe(head);
    expect(fixtureGit(cwd, 'diff', '--cached', '--name-only').toString()).toBe(staged);
    expect(a.worktree).toMatchObject({
        state: 'merged',
        files: ['README.md', 'dist/out.js', 'old.txt', 'src/fake-new.ts'],
    });
    expect(a.worktree!.backup).toMatch(/^[0-9a-f]{40}$/);
    expect(blockers(t, b)).toEqual([]);
    expect((await s.worktrees.diff(t.id, a.id)).merged).toHaveLength(4);
    // Applying A starts B on the same island. The CLI still owns A's folder
    // even though B's thread/start specifies the project. The fake echoes that
    // per-thread cwd when it requests approval; hold there instead of racing Git.
    await until(() => {
        const run = current(b);
        return run && s.active.get(run.thread)?.approvals.size;
    });
    const next = s.active.get(current(b)!.thread)!;
    expect(s.pool.get(s.key(next.thread))).toBe(server);
    expect(server).toHaveProperty('wire.folder', w.folder);
    expect(next.cwd).toBe(cwd);
    expect(commands.mock.calls.find(([th]) => th.id === next.thread.id)?.[1].cwd).toBe(cwd);
    commands.mockRestore();
    await expect(s.worktrees.remove(t.id, a.id, true)).rejects.toThrow(tr('worktree.processBusy'));
    expect(w.state).toBe('merged');
    expect(fs.existsSync(w.root)).toBe(true);
    expect(fs.lstatSync(path.join(w.folder, 'node_modules')).isSymbolicLink()).toBe(true);
    s.decide(next.thread.id, [...next.approvals.keys()][0], 'allow');
    await until(() => status(t, b) === 'done' && !s.active.has(next.thread.id));
    // Undo puts the project folder back.
    expect(await s.worktrees.undo(t.id, a.id)).toEqual({ undone: true });
    expect(read(path.join(cwd, 'README.md'))).toBe(readme);
    expect(fs.existsSync(path.join(cwd, 'src', 'fake-new.ts'))).toBe(false);
    expect(read(path.join(cwd, 'old.txt'))).toBe('old\n');
    // A file changed meanwhile: nothing is applied, and it is named.
    fs.writeFileSync(path.join(cwd, 'README.md'), 'changed meanwhile\n');
    const refused = await s.worktrees.apply(t.id, a.id);
    expect(refused.conflicts).toEqual(['README.md']);
    expect(fs.existsSync(path.join(cwd, 'src', 'fake-new.ts'))).toBe(false);
    expect(a.worktree!.state).toBe('active');
    // Removing unmerged work needs your yes; the shared node_modules stays.
    await expect(s.worktrees.remove(t.id, a.id, false)).rejects.toThrow(/WORKTREE_UNMERGED/);
    expect(await s.worktrees.remove(t.id, a.id, true)).toEqual({ removed: true });
    expect(fs.existsSync(w.root)).toBe(false);
    expect(read(path.join(cwd, 'node_modules', 'pkg', 'index.js'))).toBe('keep');
    expect(fixtureGit(cwd, 'branch', '--list', w.branch).toString().trim()).toBe('');
    expect(fs.existsSync(path.join(root, 'shadow', project + '-wt-' + a.id + '.git'))).toBe(false);
    expect(a.worktree!.state).toBe('removed');
    expect(place(s, thread).cwd).toBe(cwd);
    expect(s.monitor.box.items.some(i => i.kind === 'merge' && i.state === 'open')).toBe(false);
}, 120000);

test('worktree: a dependent isolated assignment starts from what its prerequisite merged', async () => {
    const { cwd, s, t, db } = setup();
    const island = db.settings.islands[0].id,
        head = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim();
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [
            { ...fresh(island, 'A'), title: 'A', brief: '[[fake:edit]]', permission: 'full', isolate: true },
            {
                ...fresh(island, 'B'),
                title: 'B',
                brief: '[[fake:plain]]',
                permission: 'full',
                isolate: true,
                dependsOn: ['A'],
            },
        ],
    });
    await approveWorktree(s, t.id);
    const [a, b] = t.assignments;
    await until(() => status(t, a) === 'done');
    expect(b.worktree).toBeUndefined();
    // Merged into your folder without a commit; B then starts from that.
    expect(await s.worktrees.apply(t.id, a.id)).toEqual({ applied: 4 });
    await until(() => b.worktree?.state === 'active' && status(t, b) === 'done');
    const w = b.worktree!;
    expect(read(path.join(w.folder, 'README.md'))).toContain('fake edit');
    expect(fs.existsSync(path.join(w.folder, 'src', 'fake-new.ts'))).toBe(true);
    expect(fs.existsSync(path.join(w.folder, 'old.txt'))).toBe(false);
    expect(
        fixtureGit(cwd, 'rev-parse', w.base + '^')
            .toString()
            .trim(),
    ).toBe(head);
    // B changed nothing, so it has nothing to merge, and A's work is not offered twice.
    expect((await s.worktrees.diff(t.id, b.id)).rows).toEqual([]);
    expect(fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim()).toBe(head);
}, 120000);

test('git errors keep the error and fatal lines, not the line-ending notices in front of them', () => {
    const notices = Array.from(
        { length: 12 },
        (_, i) =>
            `warning: LF will be replaced by CRLF in src/file${i}.ts.\nThe file will have its original line endings in your working directory`,
    ).join('\n');
    const message = gitError(
        notices +
            "\nerror: unable to write file .git/objects/a9/ed05: Permission denied\nerror: unable to index file 'src/a.ts'\nfatal: updating files failed\n",
    );
    expect(message).not.toMatch(/LF will be replaced|original line endings/);
    expect(message).toContain('Permission denied');
    expect(message).toContain('fatal: updating files failed');
    expect(gitError('', 'exit 1')).toBe('exit 1');
    expect(
        gitError(
            'The following paths are ignored by one of your .gitignore files:\nnode_modules\nhint: Use -f if you really want to add them.\nhint: Turn this message off by running\n',
        ),
    ).toBe('The following paths are ignored by one of your .gitignore files:\nnode_modules');
    expect(gitError('x'.repeat(900))).toHaveLength(601);
});

for (const ignored of [false, true])
    test(`worktree: three isolated assignments dispatched together each get their worktree${ignored ? ' (node_modules ignored)' : ''}`, async () => {
        const { cwd, s, t, db } = setup({ ignored });
        const island = db.settings.islands[0].id,
            staged = fixtureGit(cwd, 'diff', '--cached', '--name-only').toString();
        // Many new files: each worktree's snapshot writes them all to the shared object store.
        fs.mkdirSync(path.join(cwd, 'gen'));
        for (let i = 0; i < 300; i++)
            fs.writeFileSync(path.join(cwd, 'gen', `f${i}.txt`), `new ${i} ${Math.random()}\n`);
        s.tasks.command({
            op: 'draft',
            task: t.id,
            assignments: ['A', 'B', 'C'].map(key => ({
                ...fresh(island, key),
                title: key,
                brief: '[[fake:plain]]',
                permission: 'full' as const,
                isolate: true,
            })),
        });
        t.autoDispatch = false;
        await approveWorktree(s, t.id);
        await Promise.all(t.assignments.map(a => s.worktrees.prepare(t, a)));
        for (const a of t.assignments) {
            expect(a.worktree?.state).toBe('active');
            expect(read(path.join(a.worktree!.folder, 'gen', 'f150.txt'))).toBe(
                read(path.join(cwd, 'gen', 'f150.txt')),
            );
        }
        // Each snapshot is its own commit (they differ by time), with the same files.
        expect(
            new Set(
                t.assignments.map(a =>
                    fixtureGit(cwd, 'rev-parse', a.worktree!.base + '^{tree}')
                        .toString()
                        .trim(),
                ),
            ).size,
        ).toBe(1);
        expect(fixtureGit(cwd, 'diff', '--cached', '--name-only').toString()).toBe(staged);
    }, 120000);

async function mergedWorktree() {
    const { s, t } = setup();
    t.autoDispatch = false;
    await approveWorktree(s, t.id);
    const [a] = t.assignments;
    await s.worktrees.prepare(t, a);
    const w = a.worktree!,
        file = path.join(w.folder, 'old.txt');
    fs.writeFileSync(file, 'merged\n');
    fs.writeFileSync(path.join(w.folder, '中文 名稱.txt'), 'also merged\n');
    expect(await s.worktrees.apply(t.id, a.id)).toEqual({ applied: 2 });
    return { s, t, a, w, file };
}

test('worktree: changes after a merge need confirmation before removal', async () => {
    const { s, t, a, w, file } = await mergedWorktree(),
        extra = path.join(w.folder, 'new file.txt');
    fs.writeFileSync(file, 'edited again\n');
    fs.writeFileSync(extra, 'added\n');
    expect.soft(await s.worktrees.diff(t.id, a.id)).toEqual({
        rows: [],
        merged: ['old.txt', '中文 名稱.txt'],
        after: ['new file.txt', 'old.txt'],
    });
    await expect(s.worktrees.remove(t.id, a.id, false)).rejects.toThrow(
        'WORKTREE_UNMERGED: ' + tr('worktree.unmerged'),
    );
    expect(fs.existsSync(w.root)).toBe(true);
    expect(read(file)).toBe('edited again\n');
    expect(read(extra)).toBe('added\n');
    expect(await s.worktrees.remove(t.id, a.id, true)).toEqual({ removed: true });
    expect(fs.existsSync(w.root)).toBe(false);
}, 60000);

test('worktree: an unchanged merge can be removed without discarding anything', async () => {
    const { s, t, a } = await mergedWorktree();
    expect((await s.worktrees.diff(t.id, a.id)).after).toEqual([]);
    expect(await s.worktrees.remove(t.id, a.id, false)).toEqual({ removed: true });
}, 60000);

test('worktree: a merged file restored to its base is not a new change', async () => {
    const { s, t, a, file } = await mergedWorktree();
    fs.writeFileSync(file, 'old\n');
    expect((await s.worktrees.diff(t.id, a.id)).after).toEqual([]);
    expect(await s.worktrees.remove(t.id, a.id, false)).toEqual({ removed: true });
}, 60000);

test('worktree: a missing merge patch leaves all current changes unconfirmed', async () => {
    const { s, t, a, w } = await mergedWorktree();
    w.patch = w.root + '.missing';
    expect((await s.worktrees.diff(t.id, a.id)).after).toEqual(['old.txt', '中文 名稱.txt']);
    await expect(s.worktrees.remove(t.id, a.id, false)).rejects.toThrow(tr('worktree.unmerged'));
}, 60000);

test('worktree: remove returning 128 keeps a surviving folder usable but accepts a missing folder', async () => {
    const { s, t, cwd, root, project } = setup();
    t.autoDispatch = false;
    await approveWorktree(s, t.id);
    const [a] = t.assignments;
    await s.worktrees.prepare(t, a);
    const w = a.worktree!,
        link = path.join(w.folder, 'node_modules'),
        shadow = path.join(root, 'shadow', project + '-wt-' + a.id + '.git'),
        git = s.worktrees['git'].bind(s.worktrees),
        detail = 'fatal: directory is in use';
    fs.mkdirSync(shadow, { recursive: true });
    const calls: string[] = [];
    s.worktrees['git'] = async (args, ...rest) => {
        calls.push(args.slice(0, 2).join(' '));
        if (args[0] === 'worktree' && args[1] === 'remove') return { code: 128, out: '', err: detail + '\n' };
        return git(args, ...rest);
    };
    await expect(s.worktrees.remove(t.id, a.id, true)).rejects.toThrow(
        tr('worktree.removeFailed', { detail }),
    );
    expect(calls).toEqual(['worktree remove']);
    expect(w.state).toBe('active');
    expect(fixtureGit(cwd, 'branch', '--list', w.branch).toString()).toContain(w.branch);
    expect(fs.existsSync(shadow)).toBe(true);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(read(path.join(link, 'pkg', 'index.js'))).toBe('keep');

    // The same exit code is harmless if the folder was already removed by hand.
    fs.unlinkSync(link);
    fs.rmSync(w.root, { recursive: true });
    expect(await s.worktrees.remove(t.id, a.id, false)).toEqual({ removed: true });
    expect(w.state).toBe('removed');
    expect(fixtureGit(cwd, 'branch', '--list', w.branch).toString().trim()).toBe('');
    expect(fs.existsSync(shadow)).toBe(false);
    expect(read(path.join(cwd, 'node_modules', 'pkg', 'index.js'))).toBe('keep');
}, 60000);

test('a folder that is not a git repository offers no worktree, and an isolated assignment there fails with the reason', async () => {
    const root = tempDir(path.resolve('.cache/test/worktree-plain-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root),
        s = desktopFixture(db);
    taskCatalog(s);
    services.push(s);
    const project = s.project(cwd),
        island = db.settings.islands[0].id;
    expect(await s.worktrees.available(project)).toBe(false);
    // Inside a bigger repository that ignores it: no worktree either, since the worktree would not hold it.
    const outer = path.join(root, 'outer'),
        inner = path.join(outer, 'inner');
    fs.mkdirSync(inner, { recursive: true });
    fixtureGit(outer, 'init', '-q', '--template=');
    fs.writeFileSync(path.join(outer, '.gitignore'), 'inner/\n');
    fixtureGit(outer, 'add', '.');
    fixtureGit(outer, 'commit', '--no-verify', '-qm', 'outer');
    expect(await s.worktrees.available(s.project(inner))).toBe(false);
    const key = s.tasks.command({
            op: 'create',
            title: 'T',
            goal: 'G',
            project,
            island: db.settings.islands[1].id,
        }) as string,
        t = s.tasks.task(key);
    s.tasks.command({
        op: 'draft',
        task: t.id,
        assignments: [{ ...fresh(island, 'A'), title: 'A', brief: '[[fake:plain]]', isolate: true }],
    });
    await approveWorktree(s, t.id);
    const a = t.assignments[0];
    await until(() => current(a)?.status === 'failed');
    expect(current(a)!.errorMsg ?? current(a)!.error).toBeTruthy();
    expect(a.worktree).toBeUndefined();
    expect(() =>
        s.tasks.command({
            op: 'draft',
            task: t.id,
            assignments: [
                { ...fresh(island, 'A'), title: 'A', brief: 'x', isolate: 'yes' as unknown as boolean },
            ],
        }),
    ).toThrow();
}, 60000);

// A worktree is its own folder. A conversation running in the project folder meanwhile is no overlap for it and
// holds none of its restores or verifications up; work in the same worktree still does.
test('a worktree goes by its own folder for restores, verification and the shared node_modules note', async () => {
    const { s, project, t } = setup();
    await approveWorktree(s, t.id);
    const [a] = t.assignments;
    await until(() => status(t, a) === 'done');
    const thread = s.thread(current(a)!.thread);
    await until(
        () => (s.db.logs[thread.id] ?? []).filter(e => e.kind === 'checkpoint' && e.data.commit).length === 2,
    );
    const before = s.db.logs[thread.id].find(e => e.kind === 'checkpoint' && e.data.phase === 'before')!,
        turn = before.turnId!;
    // A project-folder conversation whose turn started inside the worktree turn and is still running.
    const chat = s.thread(s.create(project, s.db.settings.islands[0].id));
    s.record(chat.id, 'chat-turn', 'turn.started', {});
    s.db.logs[chat.id].at(-1)!.at = before.data.sourceAt ?? before.at;
    const worker = s.thread(s.createWorker(thread, thread.island, thread.options, 'w', current(a)!.turns[0]));
    expect(workspaceKey(s.db.state, thread)).toBe(project + '-wt-' + a.id);
    expect(workspaceKey(s.db.state, worker)).toBe(workspaceKey(s.db.state, thread));
    expect(workspaceKey(s.db.state, chat)).toBe(project);
    s.verifier.configure(project, { command: 'node -e \"process.exit(0)\"', timeoutMin: 5 });
    try {
        s.active.set(chat.id, { thread: chat } as unknown as Run);
        expect((await s.checkpoints.diff(thread.id, turn)).overlap).toEqual([]);
        expect((await s.checkpoints.changes(thread.id)).overlap).toEqual([]);
        const plan = await s.checkpoints.plan(thread.id, turn),
            restorable = plan.rows.filter(r => r.restorable);
        expect(restorable.length).toBeGreaterThan(0);
        expect(restorable.every(r => r.selected)).toBe(true);
        const alone = await s.verifier.run(thread, turn, false);
        expect(alone).toMatchObject({ status: 'passed' });
        expect(alone!.others).toBeUndefined();
        // Work in the same worktree: it holds the restore up, and the verification says others may have changed files.
        s.active.set(worker.id, { thread: worker } as unknown as Run);
        await expect(s.checkpoints.plan(thread.id, turn)).rejects.toThrow(
            tr('restore.aTurnIsStillRunningInThis'),
        );
        expect((await s.verifier.run(thread, turn, false))!.others).toBe(true);
    } finally {
        s.active.delete(chat.id);
        s.active.delete(worker.id);
    }
    // The approval card notes an install that reaches the project's node_modules through the worktree's link.
    const flags = (who: typeof thread, command: string) => {
        const events: [string, any][] = [];
        approval(
            {
                thread: who,
                approvals: new Map(),
                sharedModules: (c: { command: string }) => s.sharedModules(who, c),
                n: { emit: (k: string, d: any) => events.push([k, d]) },
            } as unknown as Run,
            'req',
            command,
            '',
            () => {},
            true,
            command,
            undefined,
            {},
            { command },
        );
        return events.find(([k]) => k === 'approval.requested')![1].sharedModules;
    };
    expect(flags(thread, 'npm install left-pad')).toBe('yes');
    expect(flags(thread, 'npm test')).toBeUndefined();
    expect(flags(chat, 'npm install left-pad')).toBeUndefined();
}, 120000);

// 12/14: a normal Node.js project ignores node_modules/ and has one on disk. Naming it in an exclude pathspec made
// git 2.30 refuse the snapshot's add ("The following paths are ignored…"), so no worktree could be made at all.
const tree = (cwd: string, commit: string) =>
    fixtureGit(cwd, 'ls-tree', '-r', '--name-only', commit).toString();
const show = (cwd: string, spec: string) => fixtureGit(cwd, 'show', spec).toString();
async function prepared(o: Parameters<typeof setup>[0]) {
    const ctx = setup(o);
    ctx.t.autoDispatch = false;
    await approveWorktree(ctx.s, ctx.t.id);
    const a = ctx.t.assignments[0],
        head = fixtureGit(ctx.cwd, 'rev-parse', 'HEAD').toString().trim(),
        staged = fixtureGit(ctx.cwd, 'diff', '--cached', '--name-only').toString();
    await ctx.s.worktrees.prepare(ctx.t, a);
    // The user's own HEAD and index are as they were.
    expect(fixtureGit(ctx.cwd, 'rev-parse', 'HEAD').toString().trim()).toBe(head);
    expect(fixtureGit(ctx.cwd, 'diff', '--cached', '--name-only').toString()).toBe(staged);
    return { ...ctx, a, w: a.worktree! };
}

test('dependency folders: an ignored node_modules gets a worktree; diff, merge, undo and removal work', async () => {
    const { cwd, s, t, a, w } = await prepared({ ignored: true });
    expect(w).toMatchObject({ state: 'active', linked: ['node_modules'] });
    expect(fs.lstatSync(path.join(w.folder, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(tree(cwd, w.base)).not.toContain('node_modules/');
    // The snapshot still holds the staged, unstaged and untracked work.
    expect([read(path.join(w.folder, 'stage')), read(path.join(w.folder, 'dirty'))]).toEqual([
        'staged',
        'changed',
    ]);
    expect(read(path.join(w.folder, 'untracked'))).toBe('new');
    fs.writeFileSync(path.join(w.folder, 'README.md'), 'worktree change\n');
    expect((await s.worktrees.diff(t.id, a.id)).rows.map(r => r.path)).toEqual(['README.md']);
    expect(await s.worktrees.apply(t.id, a.id)).toEqual({ applied: 1 });
    expect(read(path.join(cwd, 'README.md'))).toBe('worktree change\n');
    expect(await s.worktrees.undo(t.id, a.id)).toEqual({ undone: true });
    expect(await s.worktrees.remove(t.id, a.id, true)).toEqual({ removed: true });
    expect(fs.existsSync(w.root)).toBe(false);
    expect(read(path.join(cwd, 'node_modules', 'pkg', 'index.js'))).toBe('keep');
}, 120000);

test('dependency folders: a project without node_modules gets a worktree and no link', async () => {
    for (const ignored of [false, true]) {
        const { w } = await prepared({ ignored, deps: 'none' });
        expect(w.state).toBe('active');
        expect(w.linked).toBeUndefined();
        expect(fs.existsSync(path.join(w.folder, 'node_modules'))).toBe(false);
    }
}, 120000);

test('dependency folders: tracked files inside keep their changes; untracked dependencies stay out', async () => {
    for (const ignored of [false, true]) {
        const { cwd, s, t, a, w } = await prepared({ ignored, deps: 'tracked' });
        // The committed dependency file's uncommitted change is in the snapshot and the worktree, nothing else of it.
        expect(show(cwd, w.base + ':node_modules/pkg/index.js')).toBe('changed');
        expect(tree(cwd, w.base)).not.toContain('node_modules/other/');
        expect(read(path.join(w.folder, 'node_modules', 'pkg', 'index.js'))).toBe('changed');
        expect(w.linked).toBeUndefined();
        // The project folder is untouched.
        expect(read(path.join(cwd, 'node_modules', 'pkg', 'index.js'))).toBe('changed');
        expect(read(path.join(cwd, 'node_modules', 'other', 'x.js'))).toBe('extra');
        // A change the assignment makes to the tracked file is a real change; nothing else from node_modules is.
        expect((await s.worktrees.diff(t.id, a.id)).rows).toEqual([]);
        fs.writeFileSync(path.join(w.folder, 'node_modules', 'pkg', 'index.js'), 'patched');
        fs.mkdirSync(path.join(w.folder, 'node_modules', 'fresh'));
        fs.writeFileSync(path.join(w.folder, 'node_modules', 'fresh', 'y.js'), 'installed');
        expect((await s.worktrees.diff(t.id, a.id)).rows.map(r => r.path)).toEqual([
            'node_modules/pkg/index.js',
        ]);
    }
}, 120000);

test('worktree preparation failures: recorded once, kept after a restart, redispatch only, no agent started', async () => {
    const root = tempDir(path.resolve('.cache/test/worktree-fail-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    let s = desktopFixture(new Store(root));
    taskCatalog(s);
    services.push(s);
    const project = s.project(cwd),
        island = s.db.settings.islands[0].id;
    const make = async (auto: boolean) => {
        const t = s.tasks.task(
            s.tasks.command({ op: 'create', title: 'T', goal: 'G', project, island }) as string,
        );
        s.tasks.command({
            op: 'draft',
            task: t.id,
            assignments: [{ ...fresh(island, 'A'), title: 'A', brief: '[[fake:plain]]', isolate: true }],
        });
        t.autoDispatch = auto;
        await approveWorktree(s, t.id);
        return t;
    };
    const why = (a: { attempts: { errorMsg?: import('../../src/shared/i18n').Msg }[] }) =>
        say('zh-TW', current(a as never)!.errorMsg!);
    // Automatic dispatch: one failed attempt saying it was the worktree, with git's reason.
    const auto = await make(true),
        a = auto.assignments[0];
    await until(() => current(a)?.status === 'failed');
    expect(why(a).startsWith(t('zh-TW', 'worktree.prepareFailed'))).toBe(true);
    expect(why(a)).toContain(t('zh-TW', 'worktree.notGit'));
    expect(current(a)!.thread).toBe('');
    await new Promise(r => setTimeout(r, 400));
    expect(a.attempts).toHaveLength(1);
    // No agent ran: the task's coordinator conversation exists but has no turn, and no assignment has a conversation.
    expect(s.db.state.threads.filter(x => x.role !== 'coordinator')).toHaveLength(0);
    expect(s.db.state.threads.every(x => !s.db.logs[x.id]?.length)).toBe(true);
    // Nothing to continue; redispatch is allowed and records its own failure without throwing.
    expect(() =>
        s.tasks.command({ op: 'action', task: auto.id, assignment: a.id, action: 'continue' }),
    ).toThrow(t('zh-TW', 'engine.actionNotAvailableInThisState'));
    await s.tasks.command({ op: 'action', task: auto.id, assignment: a.id, action: 'redispatch' });
    expect(a.attempts.map(x => [x.kind, x.status])).toEqual([
        ['dispatch', 'failed'],
        ['redispatch', 'failed'],
    ]);
    // Manual dispatch, pressed twice at once: one preparation, one record.
    const manual = await make(false),
        b = manual.assignments[0];
    await Promise.all([
        s.tasks.command({ op: 'action', task: manual.id, assignment: b.id, action: 'dispatch' }),
        s.tasks.command({ op: 'action', task: manual.id, assignment: b.id, action: 'dispatch' }),
    ]);
    expect(b.attempts).toHaveLength(1);
    expect(why(b).startsWith(t('zh-TW', 'worktree.prepareFailed'))).toBe(true);
    // No agent ran: the task's coordinator conversation exists but has no turn, and no assignment has a conversation.
    expect(s.db.state.threads.filter(x => x.role !== 'coordinator')).toHaveLength(0);
    expect(s.db.state.threads.every(x => !s.db.logs[x.id]?.length)).toBe(true);
    // After a restart the reason is still there.
    s.close();
    services.splice(services.indexOf(s), 1);
    s = new Service(new Store(root), () => {});
    services.push(s);
    const again = s.tasks.task(manual.id).assignments[0];
    expect(why(again)).toContain(t('zh-TW', 'worktree.notGit'));
}, 60000);

test('a home folder in a stored error keeps the folder, not the name', () => {
    // Built from parts, so no account path is written out in the source.
    const win = (name: string) => ['C:', 'Users', name, 'repo'].join('\\'),
        posix = (name: string) => ['', 'home', name, 'x'].join('/'),
        fwd = (name: string) => ['C:', 'Users', name, 'y'].join('/');
    expect(maskHome(`fatal: ${win('someone')} is locked; ${posix('someone')}; '${fwd('me')}'`)).toBe(
        `fatal: ${win('…')} is locked; ${posix('…')}; '${fwd('…')}'`,
    );
});
