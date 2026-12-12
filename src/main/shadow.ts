import { counted } from '../shared/i18n';
import { msg, fields as messageFields, concat, errorValue, MessageError } from '../shared/i18n';
import { tr } from '../shared/i18n';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { exclusions, type Config, type Point, type Row } from '../shared/checkpoints';
import type { FileText } from '../shared/project-view';
import { textOf } from './file-text';
type Large = { path: string; size: number; mtimeMs: number };
const bigPath = (v: Large | string) => (typeof v === 'string' ? v : v.path);
const sizeLabel = (v?: number) =>
    v === undefined
        ? tr('thread.noData')
        : v < 1048576
          ? `${Math.round(v / 1024)} KB`
          : `${+(v / 1048576).toFixed(1)} MB`;
const MB = 1024 * 1024;
const fields = (b: Buffer) => (b.length ? b.toString('utf8').split('\0').slice(0, -1) : []);
const scalar = (b: Buffer) => b.toString().trim();
export const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
export const stat = (f: string) =>
    fs.lstat(f).catch(e => {
        if (!missing(e)) throw e;
    });
// On a Mac without the Command Line Tools, /usr/bin/git is a stub that opens an install dialog when run.
// xcode-select -p only prints the active developer folder and never opens that dialog.
export const macStub = (candidate: string, platform: string = process.platform) =>
    platform === 'darwin' && candidate === '/usr/bin/git';
const xcodeGit = () =>
    new Promise<boolean>(resolve => {
        try {
            execFile('/usr/bin/xcode-select', ['-p'], { timeout: 3000, killSignal: 'SIGKILL' }, (e, out) => {
                const dir = String(out ?? '').trim();
                if (e || !path.posix.isAbsolute(dir)) return resolve(false);
                fs.stat(path.posix.join(dir, 'usr', 'bin', 'git')).then(
                    s => resolve(s.isFile()),
                    () => resolve(false),
                );
            });
        } catch {
            resolve(false);
        }
    });
// Resolve PATH ourselves: Windows otherwise searches the project directory before PATH.
export async function gitPath(configured: string) {
    if (configured) return configured;
    const exe = process.platform === 'win32' ? 'git.exe' : 'git';
    for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
        const dir = entry.replace(/^"|"$/g, '');
        if (path.isAbsolute(dir)) {
            const candidate = path.join(dir, exe);
            try {
                if ((await fs.stat(candidate)).isFile() && (!macStub(candidate) || (await xcodeGit())))
                    return candidate;
            } catch {
                /* not on this PATH entry */
            }
        }
    }
    throw Object.assign(Error(tr('restore.gitNotFoundCheckpointsDisabled')), { code: 'ENOENT' });
}
export const safeGitEnv = () => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^git_/i.test(k)) delete env[k];
    return {
        ...env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
    };
};
export type Entry = {
    mode: string;
    size?: number;
    sha: string;
};
export const regular = (e?: Entry) => !e || ['100644', '100755'].includes(e.mode);
export class Shadow {
    readonly dir: string;
    readonly base: string;
    readonly defaults: string;
    constructor(
        readonly data: string,
        readonly project: string,
        readonly cwd: string,
        readonly cfg: Config,
        readonly timeout = 30000,
    ) {
        if (!/^[\w-]+$/.test(project)) throw new MessageError(msg('snapshot.invalidProjectId'));
        this.base = path.join(data, 'shadow');
        this.dir = path.join(this.base, project + '.git');
        this.defaults = path.join(this.base, 'default-excludes');
    }
    private executable?: Promise<string>;
    private async git(
        args: string[],
        o: {
            signal?: AbortSignal;
            max?: number;
            emptyIndex?: boolean;
            tolerate?: boolean;
        } = {},
    ) {
        const exe = await (this.executable ??= gitPath(this.cfg.git));
        return new Promise<{
            out: Buffer;
            warn: string;
        }>((resolve, reject) => {
            const opts = [
                'diff.ignoreSubmodules=dirty',
                'core.autocrlf=false',
                'core.safecrlf=false',
                'core.fsmonitor=false',
                'core.quotepath=false',
                'core.longpaths=true',
                'gc.auto=0',
                'core.logAllRefUpdates=false',
                'commit.gpgSign=false',
                'advice.addEmbeddedRepo=false',
                'core.hooksPath=' + path.join(this.dir, 'disabled-hooks'),
                'core.excludesFile=' + this.defaults,
                'user.name=CoopLand',
                'user.email=coopland@localhost',
            ];
            const a = [
                ...opts.flatMap(x => ['-c', x]),
                '--no-optional-locks',
                '--literal-pathspecs',
                ...(args[0] === 'init' ? [] : ['--git-dir=' + this.dir, '--work-tree=' + this.cwd]),
                ...args,
            ];
            const signal = o.signal;
            signal?.throwIfAborted();
            // Wait for the child's close callback before releasing the project queue or its index lock.
            const child = execFile(
                exe,
                a,
                {
                    env: {
                        ...safeGitEnv(),
                        ...(o.emptyIndex
                            ? { GIT_INDEX_FILE: path.join(this.dir, 'info', 'empty-inventory-index') }
                            : {}),
                    },
                    cwd: this.cwd,
                    shell: false,
                    windowsHide: true,
                    encoding: 'buffer',
                    timeout: this.timeout,
                    maxBuffer: o.max ?? 64 * MB,
                },
                (err, out, stderr) => {
                    signal?.removeEventListener('abort', stop);
                    const warn = stderr.toString().trim().slice(0, 300);
                    if (
                        signal?.aborted ||
                        (err?.killed && String(err.code) !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
                    ) {
                        reject(
                            Object.assign(Error(tr('snapshot.checkpointCreationTimedOut')), {
                                killed: true,
                                indexWrite: ['add', 'rm'].includes(args[0]),
                            }),
                        );
                        return;
                    }
                    if (err && !(o.tolerate && err.code === 1 && warn)) {
                        reject(Object.assign(Error(warn || err.message.slice(0, 300)), { code: err.code }));
                        return;
                    }
                    resolve({ out, warn });
                },
            );
            const stop = () => {
                child.kill();
            };
            signal?.addEventListener('abort', stop, { once: true });
        });
    }
    async verifyLocation() {
        for (const dir of [this.base, this.dir, path.join(this.dir, 'info')]) {
            const entry = await stat(dir);
            if (entry && (!entry.isDirectory() || entry.isSymbolicLink()))
                throw new MessageError(msg('snapshot.shadowRepositoryPathIsNotARegular'));
        }
    }
    async version() {
        return scalar((await this.git(['--version'])).out);
    }
    // Snapshot refs, oldest first. They are loose files under refs/coopland (this shadow never packs refs);
    // group is the turn folder, so all phases of one turn share it. Only turn refs
    // (refs/coopland/<thread>/<turn>/<phase>) count: refs/coopland/latest is where each commit lands before its
    // turn ref is written, so on Windows' ~15.6 ms file clock it could share the newest turn's time and be taken
    // for the newest turn; cleanup then removed every real turn.
    async snapshotRefs() {
        const out: { file: string; group: string; mtimeMs: number }[] = [];
        const walk = async (dir: string, depth: number) => {
            for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
                const f = path.join(dir, e.name);
                if (e.isDirectory() && !e.isSymbolicLink()) {
                    if (depth < 2) await walk(f, depth + 1);
                } else if (depth === 2 && e.isFile() && !e.name.endsWith('.lock'))
                    out.push({ file: f, group: dir, mtimeMs: (await fs.lstat(f)).mtimeMs });
            }
        };
        await walk(path.join(this.dir, 'refs', 'coopland'), 0);
        return out.sort((a, b) => a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file));
    }
    // Deletes the given snapshot refs, then every object no ref or the index still reaches, and the size
    // sidecars of commits that are gone. Callers hold the project's checkpoint queue.
    async expire(files: string[]) {
        const refs = path.join(this.dir, 'refs', 'coopland');
        for (const f of files) {
            const rel = path.relative(refs, f);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
                throw new MessageError(msg('snapshot.invalidSnapshotReference'));
            await fs.rm(f, { force: true });
            // Drop the turn and thread folders once they are empty.
            for (
                let d = path.dirname(f);
                d !== refs && path.relative(refs, d) && !path.relative(refs, d).startsWith('..');
                d = path.dirname(d)
            )
                if (!(await fs.readdir(d).catch(() => ['?'])).length) await fs.rmdir(d).catch(() => {});
                else break;
        }
        // Reflogs (written before 1.2.1) would keep every expired commit reachable. Nothing reads them.
        await fs.rm(path.join(this.dir, 'logs'), { recursive: true, force: true });
        await this.git(['prune', '--expire=now']);
        const info = path.join(this.dir, 'info');
        for (const n of await fs.readdir(info).catch(() => [] as string[])) {
            const m = /^large-([a-f0-9]{40,64})$/.exec(n);
            if (m && !(await stat(path.join(this.dir, 'objects', m[1].slice(0, 2), m[1].slice(2)))))
                await fs.rm(path.join(info, n), { force: true });
        }
    }
    async exists(commit: string) {
        if (!/^[a-f0-9]{40,64}$/.test(commit) || !(await stat(this.dir))) return false;
        try {
            await this.git(['cat-file', '-e', commit + '^{commit}']);
            return true;
        } catch (e) {
            if ((e as any).code === 128) return false;
            throw e;
        }
    }
    async tree(commit: string, signal?: AbortSignal) {
        const entries = new Map<string, Entry>();
        for (const s of fields((await this.git(['ls-tree', '-rlz', commit], { signal })).out)) {
            const tab = s.indexOf('\t'),
                [mode, , sha, size] = s.slice(0, tab).split(/ +/);
            entries.set(s.slice(tab + 1), { mode, sha, size: Number.isFinite(+size) ? +size : undefined });
        }
        return entries;
    }
    async blob(sha: string) {
        return (await this.git(['cat-file', 'blob', sha], { max: 101 * MB })).out;
    }
    // One file of a snapshot for the read-only project view: regular files only, size-capped, no textconv.
    async file(commit: string, rel: string, max: number): Promise<FileText> {
        const row = fields((await this.git(['ls-tree', '-l', '-z', commit, '--', rel])).out).find(
            s => s.slice(s.indexOf('\t') + 1) === rel,
        );
        if (!row) return { missing: true };
        const [mode, type, sha, size] = row.slice(0, row.indexOf('\t')).split(/ +/);
        if (type !== 'blob') return { missing: true };
        if (mode === '120000') return { link: true };
        if (+size > max) return { tooBig: +size };
        return textOf(await this.blob(sha), max);
    }
    private async large(commit: string): Promise<(Large | string)[]> {
        return JSON.parse(await fs.readFile(path.join(this.dir, 'info', 'large-' + commit), 'utf8'));
    }
    async sizes(commit: string) {
        return (await this.large(commit)).map(bigPath);
    }
    async snapshot(thread: string, turn: string, phase: string, cancel?: AbortSignal): Promise<Point> {
        const start = Date.now(),
            p: Point = { phase, ms: 0 },
            ctl = new AbortController(),
            abort = () => ctl.abort(),
            timer = setTimeout(abort, this.timeout);
        cancel?.addEventListener('abort', abort);
        if (cancel?.aborted) abort();
        let ownsLock = false;
        const git = async (...args: string[]) => (await this.git(args, { signal: ctl.signal })).out;
        try {
            if (!this.cfg.enabled)
                return Object.assign(p, {
                    skipped: 'disabled',
                    ...messageFields('detail', msg('thread.checkpointsDisabled')),
                } as const);
            if (this.cwd.split(/[\\/]/).some(n => /^\.git$/i.test(n)))
                throw new MessageError(msg('snapshot.cannotCreateCheckpointsInsideGit'));
            const relative = path.relative(this.cwd, this.dir);
            if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
                throw new MessageError(msg('thread.cooplandSFolderCannotBeInsideThe'));
            await this.verifyLocation();
            if (!(await stat(path.join(this.dir, 'HEAD')))) {
                await fs.mkdir(this.base, { recursive: true });
                await git('init', '--bare', '--template=', '-q', this.dir);
            }
            const info = path.join(this.dir, 'info');
            await fs.mkdir(info, { recursive: true });
            // Publish complete shared defaults atomically, even when projects start together.
            if (!(await stat(this.defaults))) {
                const tmp = this.defaults + '.' + randomUUID();
                await fs.writeFile(tmp, exclusions);
                await fs.rename(tmp, this.defaults);
            }
            const lock = path.join(this.dir, 'index.lock');
            for (;;) {
                ctl.signal.throwIfAborted();
                const l = await stat(lock);
                if (!l) break;
                if (Date.now() - l.mtimeMs > 120000) {
                    await fs.unlink(lock);
                    break;
                }
                await new Promise(r => setTimeout(r, 40));
            }
            ownsLock = true;
            const user = path.join(info, 'user-excludes');
            await fs.writeFile(user, this.cfg.exclude);
            await fs.writeFile(
                path.join(info, 'attributes'),
                '* -text -crlf !eol -ident -filter -working-tree-encoding\n',
            );
            const flags = [
                '--exclude-per-directory=.gitignore',
                '--exclude-from=' + this.defaults,
                '--exclude-from=' + user,
            ];
            // Read the index and an independent empty-index inventory concurrently. The latter
            // applies current ignore rules even to files that used to be tracked by the shadow.
            const [cached, inventory] = await Promise.all([
                (await stat(path.join(this.dir, 'index')))
                    ? git('ls-files', '--cached', '-z')
                    : Buffer.alloc(0),
                this.git(['ls-files', '--others', '-z', ...flags], { signal: ctl.signal, emptyIndex: true }),
            ]);
            const tracked = new Set(fields(cached)),
                names = new Set(fields(inventory.out).map(n => n.replace(/\/$/, '')));
            const ignored = [...tracked].filter(n => !names.has(n));
            const big: string[] = [],
                metadata: Large[] = [],
                all = [...names];
            let hasDirectory = false;
            let bytes = 0,
                count = 0;
            for (let i = 0; i < all.length; i += 64) {
                ctl.signal.throwIfAborted();
                await Promise.all(
                    all.slice(i, i + 64).map(async n => {
                        const s = await stat(path.join(this.cwd, n));
                        if (!s) return;
                        hasDirectory ||= s.isDirectory();
                        if (s.size > this.cfg.maxFileMB * MB) {
                            big.push(n);
                            metadata.push({ path: n, size: s.size, mtimeMs: s.mtimeMs });
                        } else {
                            bytes += s.size;
                            count++;
                        }
                    }),
                );
            }
            Object.assign(p, {
                files: count,
                bytes,
                tooBig: big.sort().slice(0, 50),
                tooBigCount: big.length,
            });
            if (count > this.cfg.maxFiles || bytes > this.cfg.maxTotalMB * MB) {
                const many = count > this.cfg.maxFiles;
                return Object.assign(p, {
                    skipped: many ? 'too-many' : 'too-large',
                    ...messageFields(
                        'detail',
                        msg('snapshot.projectSizeValue1ExceedsValue2AddExclusions', {
                            value1: many
                                ? counted('count.files', count, {
                                      value: msg('format.number', { value: count }),
                                  })
                                : (bytes / MB).toFixed(1) + ' MB',
                            value2: many
                                ? msg('format.number', { value: this.cfg.maxFiles })
                                : this.cfg.maxTotalMB + ' MB',
                        }),
                    ),
                } as const);
            }
            const escape = (s: string) => s.replace(/([\\*?\[\] ])/g, '\\$1');
            await fs.writeFile(
                path.join(info, 'exclude'),
                this.cfg.exclude + '\n' + big.map(n => '/' + escape(n)).join('\n') + '\n',
            );
            const drop = [...new Set([...big.filter(n => tracked.has(n)), ...ignored])];
            for (let i = 0; i < drop.length; i += 10)
                await git('rm', '--cached', '-f', '-q', '--ignore-unmatch', '--', ...drop.slice(i, i + 10));
            // Stage only inventoried candidates. A negation in a lower .gitignore cannot re-add an oversized file.
            const omitted = new Set(big),
                args = [...names].filter(n => !omitted.has(n));
            // Use a NUL pathspec file to avoid command-line limits. Include cached deletions.
            const trackedOnly = args.length > 0 && !hasDirectory && args.every(n => tracked.has(n));
            if (args.length && !trackedOnly) {
                const spec = path.join(info, 'candidates');
                await fs.writeFile(spec, args.join('\0') + '\0');
                const a = await this.git(
                    ['add', '-A', '--ignore-errors', '--pathspec-from-file=' + spec, '--pathspec-file-nul'],
                    { signal: ctl.signal, tolerate: true },
                );
                if (a.warn) p.detail = a.warn;
            }
            // HEAD belongs exclusively to this bare shadow. A single commit writes the
            // index tree and advances latest under Git's lock.
            const head = path.join(this.dir, 'HEAD'),
                latest = 'refs/coopland/latest';
            if ((await fs.readFile(head, 'utf8')).trim() !== 'ref: ' + latest) {
                const tmp = head + '.' + randomUUID();
                await fs.writeFile(tmp, 'ref: ' + latest + '\n', { flag: 'wx' });
                await fs.rename(tmp, head);
            }
            // Since 1.2.1 every snapshot is a root commit: with latest gone HEAD is unborn, so the commit has no
            // parent. Nothing reads the parent chain, and an expired snapshot then frees its objects (expire()).
            await fs.rm(path.join(this.dir, 'refs', 'coopland', 'latest'), { force: true });
            await git(
                'commit',
                '--quiet',
                '--allow-empty',
                '--no-verify',
                '--no-gpg-sign',
                ...(trackedOnly ? ['-a'] : []),
                '-m',
                `${thread}/${turn}/${phase}`,
            );
            const commit = (await fs.readFile(path.join(this.dir, latest), 'utf8')).trim();
            if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
                throw new MessageError(msg('snapshot.cannotVerifySnapshotRevision'));
            // Newly written commits are loose. Retain a Git fallback for packed objects.
            let tree: string;
            try {
                const data = inflateSync(
                    await fs.readFile(path.join(this.dir, 'objects', commit.slice(0, 2), commit.slice(2))),
                    { maxOutputLength: 65536 },
                );
                tree = /^commit \d+\x00tree ([a-f0-9]+)\n/.exec(data.toString('ascii'))![1];
            } catch {
                tree = scalar(await git('rev-parse', commit + '^{tree}'));
            }
            const nested = hasDirectory
                ? fields(await git('ls-files', '-sz'))
                      .filter(s => s.startsWith('160000 '))
                      .map(s => s.slice(s.indexOf('\t') + 1))
                : [];
            await fs.writeFile(path.join(info, 'large-' + commit), JSON.stringify(metadata));
            // This namespace is private, loose-only, and serialized by project. Publish
            // the receipt with an atomic rename only after its sidecar is durable to readers.
            if (![thread, turn, phase].every(k => /^[a-zA-Z0-9_-]+$/.test(k)))
                throw new MessageError(msg('snapshot.invalidSnapshotReference'));
            let refs = this.dir;
            for (const part of ['refs', 'coopland', thread, turn]) {
                refs = path.join(refs, part);
                await fs.mkdir(refs).catch(e => {
                    if (e.code !== 'EEXIST') throw e;
                });
                const d = await fs.lstat(refs);
                if (!d.isDirectory() || d.isSymbolicLink())
                    throw new MessageError(msg('snapshot.invalidShadowRepositoryReferencePath'));
            }
            const tmp = path.join(refs, phase + '.' + randomUUID() + '.lock');
            await fs.writeFile(tmp, commit + '\n', { flag: 'wx' });
            await fs.rename(tmp, path.join(refs, phase));
            Object.assign(p, { tree, commit, nested: nested.slice(0, 50) });
        } catch (e) {
            const timeout = ctl.signal.aborted || (e as any).killed;
            p.skipped = timeout ? 'timeout' : missing(e) ? 'no-git' : 'error';
            Object.assign(
                p,
                messageFields(
                    'detail',
                    cancel?.aborted
                        ? msg('snapshot.checkpointCreationStopped')
                        : timeout
                          ? msg('snapshot.checkpointCreationTimedOut')
                          : missing(e)
                            ? msg('restore.gitNotFoundCheckpointsDisabled')
                            : e instanceof MessageError
                              ? e.messageMsg
                              : String((e as Error).message).slice(0, 300),
                ),
            );
            if (timeout && ownsLock && (e as any).indexWrite)
                await fs.unlink(path.join(this.dir, 'index.lock')).catch(() => {});
        } finally {
            clearTimeout(timer);
            cancel?.removeEventListener('abort', abort);
            p.ms = Date.now() - start;
        }
        return p;
    }
    async rows(a: string, b: string, tools: Set<string>): Promise<Row[]> {
        const args = ['diff-tree', '--no-textconv', '--no-ext-diff', '-r', '-z', '-M', '--no-commit-id'];
        const [status, num, A, B, largeA, largeB] = await Promise.all([
            this.git([...args, '--name-status', a, b]),
            this.git([...args, '--numstat', a, b]),
            this.tree(a),
            this.tree(b),
            this.large(a),
            this.large(b),
        ]);
        const before = new Map(largeA.map(v => [bigPath(v), v])),
            after = new Map(largeB.map(v => [bigPath(v), v]));
        const big = new Set([...before.keys(), ...after.keys()]),
            stats = new Map<string, Partial<Row>>(),
            ns = fields(num.out);
        for (let i = 0; i < ns.length;) {
            const s = ns[i++],
                m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(s)!;
            let name = m[3];
            if (!name) {
                i++;
                name = ns[i++];
            }
            stats.set(name, m[1] === '-' ? { binary: true } : { added: +m[1], removed: +m[2] });
        }
        const ss = fields(status.out),
            rows: Row[] = [];
        const put = (n: string, kind: Row['status'], old?: string) => {
            const x = A.get(old ?? n),
                y = B.get(n),
                modes = [x?.mode, y?.mode];
            const status =
                big.has(n) || big.has(old ?? n)
                    ? 'tooBig'
                    : modes.includes('160000')
                      ? 'nested'
                      : modes.includes('120000')
                        ? 'symlink'
                        : kind;
            const l = before.get(old ?? n),
                r = after.get(n);
            const detail =
                status === 'tooBig'
                    ? tr('snapshot.tooLargeToCompareValue1Value2', {
                          value1: sizeLabel(typeof l === 'object' ? l.size : x?.size),
                          value2: sizeLabel(typeof r === 'object' ? r.size : y?.size),
                      })
                    : undefined;
            rows.push({
                path: n,
                oldPath: old,
                status,
                detail,
                ...stats.get(n),
                byTurn: [n, old].some(k => k && tools.has(k.toLowerCase())),
                restorable: regular(x) && regular(y) && status !== 'tooBig',
            });
        };
        for (let i = 0; i < ss.length;) {
            const k = ss[i++],
                n = ss[i++];
            if (k.startsWith('R')) put(ss[i++], 'renamed', n);
            else put(n, k === 'D' ? 'deleted' : k === 'A' ? 'added' : 'modified');
        }
        const seen = new Set(rows.flatMap(r => [r.path, r.oldPath]));
        for (const n of big) {
            const l = before.get(n),
                r = after.get(n);
            if (
                !seen.has(n) &&
                (!l ||
                    !r ||
                    typeof l === 'string' ||
                    typeof r === 'string' ||
                    l.size !== r.size ||
                    l.mtimeMs !== r.mtimeMs)
            )
                put(n, 'tooBig');
        }
        return rows;
    }
    async patch(a: string, b: string, r: Row) {
        if (!r.restorable) return tr('snapshot.contentsNotCompared');
        if (r.binary) return tr('snapshot.binaryFile');
        try {
            return (
                await this.git(
                    [
                        'diff',
                        '--no-color',
                        '--no-ext-diff',
                        '--no-textconv',
                        '-M',
                        a,
                        b,
                        '--',
                        ...(r.oldPath ? [r.oldPath] : []),
                        r.path,
                    ],
                    { max: 500 * 1024 },
                )
            ).out
                .toString()
                .replace(/\r\n/g, '\n');
        } catch (e) {
            if ((e as any).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
                return tr('snapshot.diffTooLargeToDisplayValue1Value2', {
                    value1: String(r.added),
                    value2: String(r.removed),
                });
            throw e;
        }
    }
}
