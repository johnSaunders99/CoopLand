import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tr } from '../shared/i18n';
import { current, ownerOf, worktreeKey, type Assignment, type Task, type Worktree } from '../shared/tasks';
import type { Row } from '../shared/checkpoints';
import type { Thread } from '../shared/types';
import type { Service } from './service';
import { check, id } from './store';
import { gitPath } from './shadow';

// Assignment worktrees. They live in CoopLand's data folder; git records them in the repository's
// .git/worktrees. Their changes reach the project folder only through apply(), which you start:
// git apply to the working files only, no index, no commit, nothing applied when any file conflicts.

/** The assignment a thread works for: its own, or its parent's for a delegated worker. */
export const owner = (s: Service, t: Thread) => ownerOf(s.db.state, t);
/**
 * Where a thread works: its assignment's worktree (a delegated worker follows its parent), else the project folder.
 * key is the same as workspaceKey() in shared/tasks.ts, which the renderer uses.
 */
export function place(
    s: Service,
    t: Thread,
): { key: string; cwd: string; worktree?: { task: Task; a: Assignment; w: Worktree } } {
    const { task, a } = owner(s, t),
        w = a?.worktree;
    if (task && a && w && w.state !== 'removed')
        return { key: worktreeKey(t.project, a.id), cwd: w.folder, worktree: { task, a, w } };
    return { key: t.project, cwd: s.db.state.projects.find(p => p.id === t.project)?.path ?? '' };
}

const slash = (p: string) => p.split(path.sep).join('/');
// git's stderr as a short message: line-ending notices and hints dropped; the error and fatal lines, which come last, kept.
export function gitError(err: string, fallback = '') {
    const text = (
        err
            .split(/\r?\n/)
            .filter(
                l =>
                    l.trim() &&
                    !/^warning: (LF|CRLF) will be replaced by (CRLF|LF)/.test(l) &&
                    !/^The file will have its original line endings/.test(l) &&
                    !/^hint: /.test(l),
            )
            .join('\n') || fallback
    ).trim();
    return text.length > 600 ? '…' + text.slice(-600) : text;
}
const fields = (s: string) => (s ? s.split('\0').slice(0, s.endsWith('\0') ? -1 : undefined) : []);
/** Files git apply refused, from its error lines. */
export function conflicts(err: string) {
    const out = new Set<string>();
    for (const line of err.split(/\r?\n/)) {
        const m =
            /^error: (?:patch failed: (.+):\d+$|(.+): (?:already exists in working directory|does not exist in index|does not exist in working directory|patch does not apply|No such file or directory|wrong type)$)/.exec(
                line,
            );
        if (m) out.add(m[1] ?? m[2]);
    }
    return [...out];
}
/** A branch name from the assignment key: letters, digits, - and _ only. */
export const branchName = (key: string, assignment: string, n = 0) =>
    `coopland/${key.replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 24) || 'work'}-${assignment.slice(0, 8)}${n ? '-' + (n + 1) : ''}`;

type Out = { out: string; err: string; code: number };
export class Worktrees {
    private running = new Set<string>();
    private preparing = new Map<string, Promise<void>>();
    // One worktree is made at a time per repository (its shared object store). Several git add runs writing the same new
    // objects at once fail on Windows with "Permission denied": three isolated assignments dispatched together did.
    private serial = new Map<string, Promise<unknown>>();
    private one<T>(key: string, fn: () => Promise<T>) {
        const run = (this.serial.get(key) ?? Promise.resolve()).catch(() => {}).then(fn),
            tail = run.catch(() => {});
        this.serial.set(key, tail);
        void tail.then(() => {
            if (this.serial.get(key) === tail) this.serial.delete(key);
        });
        return run;
    }
    constructor(private s: Service) {}
    private get base() {
        return path.join(this.s.db.root, 'worktrees');
    }
    // The user's own git with their own config, so line endings and filters match their checkout,
    // but without hooks, fsmonitor, prompts or inherited GIT_* variables.
    private async git(
        args: string[],
        cwd: string,
        o: { env?: Record<string, string>; ok?: number[] } = {},
    ): Promise<Out> {
        const exe = await gitPath(this.s.db.settings.checkpoints.git),
            env: NodeJS.ProcessEnv = { ...process.env };
        for (const k of Object.keys(env))
            if (/^git_/i.test(k) && !/^GIT_(CONFIG_GLOBAL|CONFIG_NOSYSTEM|CEILING_DIRECTORIES)$/.test(k))
                delete env[k];
        const a = [
            '-c',
            'core.hooksPath=' + path.join(this.base, '.no-hooks'),
            '-c',
            'core.fsmonitor=false',
            '-c',
            'core.longpaths=true',
            '-c',
            'core.quotepath=false',
            // Only the line-ending notices: they would bury the real error, and conversion itself is unchanged.
            '-c',
            'core.safecrlf=false',
            '-c',
            'advice.detachedHead=false',
            ...args,
        ];
        return new Promise((resolve, reject) =>
            execFile(
                exe,
                a,
                {
                    cwd,
                    env: { ...env, ...o.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
                    shell: false,
                    windowsHide: true,
                    timeout: 300000,
                    maxBuffer: 256 * 1024 * 1024,
                    encoding: 'utf8',
                },
                (e, out, err) => {
                    const code = e ? (typeof e.code === 'number' ? e.code : -1) : 0;
                    if (code && !(o.ok ?? []).includes(code))
                        reject(
                            Object.assign(Error(gitError(String(err ?? ''), String(e?.message ?? ''))), {
                                code,
                            }),
                        );
                    else resolve({ out, err, code });
                },
            ),
        );
    }
    private project(t: Task) {
        const p = this.s.db.state.projects.find(x => x.id === t.project);
        check(p, tr('restore.projectNotFound'));
        return p;
    }
    private find(task: string, assignment: string) {
        const t = this.s.tasks.task(task),
            a = this.s.tasks.assignment(t, assignment);
        return { t, a };
    }
    private idle(t: Task, a: Assignment) {
        check(current(a)?.status !== 'running', tr('worktree.busy'));
        check(
            ![...this.s.active.values()].some(r => place(this.s, r.thread).worktree?.a === a),
            tr('worktree.busy'),
        );
        check(
            ![...this.s.verifier.live.values()].some(v => {
                const th = this.s.db.state.threads.find(x => x.id === v.thread);
                return !!th && place(this.s, th).worktree?.a === a;
            }),
            tr('worktree.busy'),
        );
        check(!this.running.has(a.id), tr('worktree.busy'));
    }
    private async exclusive<T>(a: Assignment, fn: () => Promise<T>) {
        this.running.add(a.id);
        try {
            return await fn();
        } finally {
            this.running.delete(a.id);
            this.s.changed();
        }
    }
    /** Whether the project is inside a git repository with at least one commit. */
    async available(project: string) {
        check(id(project));
        const p = this.s.db.state.projects.find(x => x.id === project);
        if (!p) return false;
        try {
            await this.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], p.path);
            return !(await this.ignored(p.path));
        } catch {
            return false;
        }
    }
    // A project folder git ignores (inside a bigger repository) would not exist in a worktree.
    private async ignored(dir: string) {
        return (await this.git(['check-ignore', '-q', '--no-index', '.'], dir, { ok: [1] })).code === 0;
    }
    /** The worktree an isolated assignment runs in, made once before its first attempt. */
    ready(t: Task, a: Assignment) {
        return !a.isolate || (!!a.worktree && a.worktree.state !== 'removed');
    }
    prepare(t: Task, a: Assignment): Promise<void> {
        const pending = this.preparing.get(a.id);
        if (pending) return pending;
        const run = this.create(t, a).finally(() => this.preparing.delete(a.id));
        this.preparing.set(a.id, run);
        return run;
    }
    isPreparing(a: Assignment) {
        return this.preparing.has(a.id);
    }
    private async create(t: Task, a: Assignment) {
        if (this.ready(t, a)) return;
        const p = this.project(t),
            real = fs.realpathSync.native(p.path);
        const top = fs.realpathSync.native(
            path.resolve(
                (
                    await this.git(['rev-parse', '--show-toplevel'], p.path).catch(() => {
                        throw Error(tr('worktree.notGit'));
                    })
                ).out.trim(),
            ),
        );
        const prefix = path.relative(top, real);
        check(
            !prefix.startsWith('..') && !path.isAbsolute(prefix) && !(await this.ignored(p.path)),
            tr('worktree.notGit'),
        );
        const head = (
            await this.git(['rev-parse', '--verify', 'HEAD^{commit}'], top).catch(() => {
                throw Error(tr('worktree.noCommit'));
            })
        ).out.trim();
        fs.mkdirSync(this.base, { recursive: true });
        const common = path.resolve(top, (await this.git(['rev-parse', '--git-common-dir'], top)).out.trim());
        const { root, branch, base } = await this.one(
            process.platform === 'win32' ? common.toLowerCase() : common,
            async () => {
                let root = '';
                for (let n = 0; !root || fs.existsSync(root); n++)
                    root = path.join(
                        this.base,
                        t.project.slice(0, 8) + '-' + a.id.slice(0, 8) + (n ? '-' + n : ''),
                    );
                let branch = '';
                for (let n = 0; n < 50; n++) {
                    const name = branchName(a.key, a.id, n);
                    if (
                        (
                            await this.git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + name], top, {
                                ok: [1],
                            })
                        ).code
                    ) {
                        branch = name;
                        break;
                    }
                }
                check(branch, tr('worktree.noBranch'));
                // Starts from the project folder as it is now, so an earlier assignment's merge and your uncommitted work are there.
                const base = await this.snapshot(top, prefix, head);
                await this.git(['worktree', 'add', '-b', branch, root, base], top);
                return { root, branch, base };
            },
        );
        const folder = path.join(root, prefix),
            linked: string[] = [];
        if (!fs.existsSync(folder)) {
            await this.git(['worktree', 'remove', '--force', root], top, { ok: [128] });
            await this.git(['branch', '-D', branch], top, { ok: [1] });
            throw Error(tr('worktree.notGit'));
        }
        // Shared dependencies: a directory link to the project's node_modules instead of a copy.
        const modules = path.join(real, 'node_modules');
        if (
            this.s.db.settings.checkpoints.worktreeLinks !== false &&
            fs.lstatSync(modules, { throwIfNoEntry: false })?.isDirectory() &&
            !fs.existsSync(path.join(folder, 'node_modules'))
        ) {
            try {
                fs.symlinkSync(
                    modules,
                    path.join(folder, 'node_modules'),
                    process.platform === 'win32' ? 'junction' : 'dir',
                );
                linked.push('node_modules');
            } catch {
                /* the agent can install its own */
            }
        }
        a.worktree = {
            root,
            folder,
            top,
            branch,
            base,
            createdAt: Date.now(),
            state: 'active',
            ...(linked.length ? { linked } : {}),
        };
        this.s.db.save();
        this.s.changed();
    }
    // The project folder as it is now (staged, unstaged and new files, not ignored ones or node_modules) as a commit
    // on top of HEAD. It is written with a temporary index and only CoopLand's new branch points to it, so your index,
    // branches and files stay as they are. Outside the project folder the worktree matches HEAD.
    // How a git add treats a dependency folder (dir, from the repository root), decided by git's own rules rather than by
    // reading .gitignore here. Ignored by the project's rules: no pathspec at all. git leaves the untracked part out by
    // itself and still records changes to files the commit tracks, while an exclude pathspec naming an ignored path makes
    // git 2.30 refuse the whole add ("The following paths are ignored…"). Not ignored: kept out with an exclude pathspec,
    // and files that commit tracks inside it still have their changes recorded (add -u), so none are dropped.
    private async depsSpec(root: string, commit: string, dir: string) {
        if (!fs.existsSync(path.join(root, dir))) return { exclude: [] as string[] };
        const ignored =
            (await this.git(['check-ignore', '-q', '--no-index', '--', dir], root, { ok: [1] })).code === 0;
        if (ignored) return { exclude: [] as string[] };
        const tracked =
            (await this.git(['ls-tree', '--name-only', commit, '--', dir], root)).out.trim() !== '';
        return { exclude: [':(top,exclude)' + dir], ...(tracked ? { update: ':(top,literal)' + dir } : {}) };
    }
    // git add -A of scope into the temporary index, dependency folders handled by depsSpec.
    private async addAll(
        root: string,
        commit: string,
        scope: string[],
        deps: string[],
        env: Record<string, string>,
    ) {
        const specs = await Promise.all(deps.map(d => this.depsSpec(root, commit, d)));
        await this.git(['add', '-A', '--', ...scope, ...specs.flatMap(s => s.exclude)], root, { env });
        const update = specs.flatMap(s => (s.update ? [s.update] : []));
        if (update.length) await this.git(['add', '-u', '--', ...update], root, { env });
    }
    private async snapshot(top: string, prefix: string, head: string) {
        const index = path.join(this.base, '.index-' + randomUUID()),
            env = { GIT_INDEX_FILE: index },
            folder = slash(prefix);
        try {
            await this.git(['read-tree', head], top, { env });
            // Another program writing the same objects at that moment can make one add fail; it is tried twice more.
            for (let k = 0; ; k++)
                try {
                    await this.addAll(
                        top,
                        head,
                        [folder ? ':(top)' + folder : '.'],
                        [(folder ? folder + '/' : '') + 'node_modules'],
                        env,
                    );
                    break;
                } catch (e) {
                    if (k >= 2 || !/failed to insert into database|unable to write file/i.test(String(e)))
                        throw e;
                    await new Promise(r => setTimeout(r, 300 * (k + 1)));
                }
            const tree = (await this.git(['write-tree'], top, { env })).out.trim();
            if (tree === (await this.git(['rev-parse', head + '^{tree}'], top)).out.trim()) return head;
            const who = { GIT_AUTHOR_NAME: 'CoopLand', GIT_AUTHOR_EMAIL: 'coopland@localhost' };
            return (
                await this.git(
                    [
                        '-c',
                        'commit.gpgSign=false',
                        'commit-tree',
                        tree,
                        '-p',
                        head,
                        '-m',
                        'CoopLand: project folder',
                    ],
                    top,
                    {
                        env: {
                            ...who,
                            GIT_COMMITTER_NAME: who.GIT_AUTHOR_NAME,
                            GIT_COMMITTER_EMAIL: who.GIT_AUTHOR_EMAIL,
                        },
                    },
                )
            ).out.trim();
        } finally {
            fs.rmSync(index, { force: true });
        }
    }
    // Everything the worktree holds against its base, committed or not, new files included, inside the project folder.
    private async patch(w: Worktree): Promise<{ text: string; rows: Row[] }> {
        const index = path.join(this.base, '.index-' + randomUUID()),
            env = { GIT_INDEX_FILE: index },
            prefix = slash(path.relative(w.root, w.folder));
        const scope = prefix ? [':(top)' + prefix] : ['.'],
            // node_modules always (linked from the project, or installed in the worktree), plus anything else linked.
            deps = [...new Set(['node_modules', ...(w.linked ?? [])])].map(
                l => (prefix ? prefix + '/' : '') + l,
            );
        try {
            await this.git(['read-tree', w.base], w.root, { env });
            await this.addAll(w.root, w.base, scope, deps, env);
            const range = [
                'diff',
                '--cached',
                '--no-renames',
                '--no-ext-diff',
                '--no-textconv',
                w.base,
                '--',
                ...scope,
            ];
            const text = (
                await this.git(
                    [...range.slice(0, 3), '--binary', '--full-index', ...range.slice(3)],
                    w.root,
                    { env },
                )
            ).out;
            const names = fields(
                (
                    await this.git([...range.slice(0, 3), '--name-status', '-z', ...range.slice(3)], w.root, {
                        env,
                    })
                ).out,
            );
            const counts = new Map<string, [string, string]>();
            for (const row of fields(
                (
                    await this.git([...range.slice(0, 3), '--numstat', '-z', ...range.slice(3)], w.root, {
                        env,
                    })
                ).out,
            )) {
                const [added, removed, ...rest] = row.split('\t');
                counts.set(rest.join('\t'), [added, removed]);
            }
            const rows: Row[] = [];
            for (let i = 0; i + 1 < names.length; i += 2) {
                const code = names[i][0],
                    file = names[i + 1],
                    [added, removed] = counts.get(file) ?? ['0', '0'];
                rows.push({
                    path: prefix && file.startsWith(prefix + '/') ? file.slice(prefix.length + 1) : file,
                    status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified',
                    byTurn: false,
                    restorable: false,
                    ...(added === '-' ? { binary: true } : { added: +added, removed: +removed }),
                });
            }
            return { text, rows };
        } finally {
            for (const f of [index, index + '.lock']) fs.rmSync(f, { force: true });
        }
    }
    private async changedAfterMerge(w: Worktree) {
        if (!fs.existsSync(w.root)) return [];
        const { text, rows } = await this.patch(w),
            files = rows.map(r => r.path);
        if (!w.patch || !files.length) return files;
        let saved: string;
        try {
            saved = await fs.promises.readFile(w.patch, 'utf8');
        } catch {
            return files;
        }
        if (saved === text) return [];
        // The same index and --no-renames give the current sections and rows the same order.
        // Compare whole headers, not parsed paths: git may quote names or include the project prefix.
        const sections = (patch: string) => patch.split(/^diff --git /m).slice(1),
            key = (part: string) => part.slice(0, part.indexOf('\n')),
            now = sections(text),
            merged = new Map(sections(saved).map(part => [key(part), part]));
        if (now.length !== files.length) return files;
        return files.filter((_, i) => merged.get(key(now[i])) !== now[i]);
    }
    async diff(task: string, assignment: string) {
        const { a } = this.find(task, assignment),
            w = a.worktree;
        check(w && w.state !== 'removed', tr('worktree.none'));
        if (w.state === 'merged')
            return { rows: [], merged: w.files ?? [], after: await this.changedAfterMerge(w) };
        return { rows: (await this.patch(w)).rows };
    }
    /** Your approval: the worktree's change onto the project's working files. Nothing changes when any file conflicts. */
    apply(task: string, assignment: string) {
        const { t, a } = this.find(task, assignment),
            w = a.worktree;
        check(w?.state === 'active', tr('worktree.none'));
        this.idle(t, a);
        return this.exclusive(a, async () => {
            const { text, rows } = await this.patch(w);
            check(text.trim(), tr('worktree.nothing'));
            const file = w.root + '.patch';
            fs.writeFileSync(file, text);
            const tried = await this.git(['apply', '--check', '--whitespace=nowarn', file], w.top, {
                ok: [1, 128],
            });
            if (tried.code) {
                fs.rmSync(file, { force: true });
                return { conflicts: conflicts(tried.err), detail: tried.err.trim().slice(0, 600) };
            }
            const backup = await this.s.checkpoints.backup(t.project, t.id, a.id).catch(() => undefined);
            await this.git(['apply', '--whitespace=nowarn', file], w.top);
            Object.assign(w, {
                state: 'merged',
                mergedAt: Date.now(),
                patch: file,
                files: rows.map(r => r.path),
                ...(backup?.commit ? { backup: backup.commit } : {}),
            });
            this.s.db.save();
            this.s.changed();
            // Assignments that waited for this merge can start now.
            this.s.tasks.advance(t);
            return { applied: rows.length };
        });
    }
    /** Takes a merge back out of the project folder, if those lines are still as the merge left them. */
    undo(task: string, assignment: string) {
        const { t, a } = this.find(task, assignment),
            w = a.worktree;
        check(w?.state === 'merged' && w.patch && fs.existsSync(w.patch), tr('worktree.none'));
        this.idle(t, a);
        return this.exclusive(a, async () => {
            const tried = await this.git(['apply', '-R', '--check', '--whitespace=nowarn', w.patch!], w.top, {
                ok: [1, 128],
            });
            if (tried.code)
                return { conflicts: conflicts(tried.err), detail: tried.err.trim().slice(0, 600) };
            await this.git(['apply', '-R', '--whitespace=nowarn', w.patch!], w.top);
            fs.rmSync(w.patch!, { force: true });
            w.state = 'active';
            delete w.mergedAt;
            delete w.patch;
            delete w.files;
            this.s.db.save();
            return { undone: true };
        });
    }
    /** Removes the worktree and its branch. Unmerged changes need discard = true. */
    remove(task: string, assignment: string, discard: unknown) {
        check(typeof discard === 'boolean');
        const { t, a } = this.find(task, assignment),
            w = a.worktree;
        check(w && w.state !== 'removed', tr('worktree.none'));
        this.idle(t, a);
        return this.exclusive(a, async () => {
            if (!discard && fs.existsSync(w.root)) {
                const unmerged =
                    w.state === 'merged'
                        ? (await this.changedAfterMerge(w)).length > 0
                        : !!(await this.patch(w)).text.trim();
                check(!unmerged, 'WORKTREE_UNMERGED: ' + tr('worktree.unmerged'));
            }
            await this.s.releaseFolder(w.root);
            // Links first, by themselves: removing the folder must never reach the project's own node_modules.
            for (const l of w.linked ?? []) {
                const link = path.join(w.folder, l);
                if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
                check(
                    !fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink(),
                    tr('worktree.linkLeft'),
                );
            }
            try {
                const { err } = await this.git(['worktree', 'remove', '--force', w.root], w.top, {
                    ok: [128],
                });
                check(
                    !fs.existsSync(w.root),
                    err.trim().slice(0, 600) || 'EEXIST: worktree directory still exists',
                );
            } catch (e) {
                // Something else still holds the folder: put the links back so the worktree keeps working.
                for (const l of w.linked ?? [])
                    try {
                        fs.symlinkSync(
                            path.join(fs.realpathSync.native(this.project(t).path), l),
                            path.join(w.folder, l),
                            process.platform === 'win32' ? 'junction' : 'dir',
                        );
                    } catch {
                        /* left without it */
                    }
                throw Error(
                    tr('worktree.removeFailed', { detail: e instanceof Error ? e.message : String(e) }),
                );
            }
            await this.git(['worktree', 'prune'], w.top, { ok: [128] });
            await this.git(['branch', '-D', w.branch], w.top, { ok: [1] });
            fs.rmSync(path.join(this.s.db.root, 'shadow', t.project + '-wt-' + a.id + '.git'), {
                recursive: true,
                force: true,
            });
            if (w.patch) fs.rmSync(w.patch, { force: true });
            Object.assign(w, { state: 'removed', removedAt: Date.now() });
            delete w.patch;
            this.s.db.save();
            this.s.changed();
            // A removed worktree no longer holds up the assignments that depend on it.
            this.s.tasks.advance(t);
            return { removed: true };
        });
    }
}
