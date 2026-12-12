import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tr } from '../shared/i18n';
import type { StorageUsage } from '../shared/types';

// The default folder (%APPDATA%\CoopLand, ~/Library/Application Support/CoopLand) always holds location.json, which
// may point to a data folder elsewhere. A move is only recorded while the app runs. The copy happens at the next
// start, before any file in the data folder is open, and the old folder is kept until the user deletes it.
export type MoveFailure = {
    to: string;
    reason: 'source' | 'nested' | 'notEmpty' | 'incomplete' | 'error';
    detail?: string;
};
export type Location = { path?: string; moveFrom?: string; previous?: string; failed?: MoveFailure };
export const locationFile = (home: string) => path.join(home, 'location.json');
// Never copied or measured as data: the single-instance lock (lockfile on Windows, Singleton* links on macOS)
// belongs to the running instance, and the pointer belongs to the default folder.
const reserved = new Set([
    'lockfile',
    'SingletonLock',
    'SingletonSocket',
    'SingletonCookie',
    'location.json',
]);
const reasons = new Set<MoveFailure['reason']>(['source', 'nested', 'notEmpty', 'incomplete', 'error']);
const fail = (key: string) => {
    throw Error(tr(key));
};

export const usable = (p: unknown): p is string =>
    typeof p === 'string' &&
    p.length > 0 &&
    p.length <= 1024 &&
    !p.includes('\0') &&
    path.isAbsolute(p) &&
    !/^[\\/]{2}/.test(p);
export const same = (a: string, b: string) => path.relative(a, b) === '';
// True when child is parent itself or lies beneath it.
export const within = (parent: string, child: string) => {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};
const isDir = (p: string) => {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
};
// Entries that make a folder count as used; the default folder may hold only its pointer and still be empty.
const entries = (dir: string, home: string) =>
    fs.readdirSync(dir).filter(n => !(n === 'location.json' && same(dir, home)));
const empty = (dir: string, home: string) =>
    !fs.existsSync(dir) || (isDir(dir) && !entries(dir, home).length);

export function readLocation(home: string): Location {
    let raw: any;
    try {
        raw = JSON.parse(fs.readFileSync(locationFile(home), 'utf8'));
    } catch {
        return {};
    }
    const out: Location = {};
    for (const k of ['path', 'moveFrom', 'previous'] as const)
        if (usable(raw?.[k])) out[k] = path.resolve(raw[k]);
    const f = raw?.failed;
    if (f && usable(f.to) && reasons.has(f.reason))
        out.failed = {
            to: path.resolve(f.to),
            reason: f.reason,
            ...(typeof f.detail === 'string' ? { detail: f.detail.slice(0, 300) } : {}),
        };
    return out;
}
export function writeLocation(home: string, v: Location) {
    const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)),
        file = locationFile(home);
    if (!Object.keys(clean).length) {
        fs.rmSync(file, { force: true });
        return;
    }
    fs.mkdirSync(home, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n');
    fs.renameSync(tmp, file);
}
// Where the data is right now. A pending move still reads from its source until the copy succeeds.
export function currentFolder(home: string): { root: string; missing?: string } {
    const loc = readLocation(home),
        root = loc.moveFrom ?? loc.path ?? home;
    return !same(root, home) && !isDir(root) ? { root, missing: root } : { root };
}

// Files and bytes beneath dir without following links; reserved top-level names are skipped.
export function measure(dir: string) {
    let files = 0,
        bytes = 0;
    const walk = (d: string, top: boolean) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (top && reserved.has(e.name)) continue;
            const f = path.join(d, e.name);
            if (e.isDirectory()) walk(f, false);
            else {
                files++;
                bytes += fs.lstatSync(f).size;
            }
        }
    };
    walk(dir, true);
    return { files, bytes };
}
class MoveError extends Error {
    constructor(
        readonly reason: MoveFailure['reason'],
        detail = '',
    ) {
        super(detail || reason);
    }
}
export function copyData(from: string, to: string, home: string) {
    if (!isDir(from)) throw new MoveError('source');
    if (within(from, to) || within(to, from)) throw new MoveError('nested');
    const existed = fs.existsSync(to);
    if (!empty(to, home)) throw new MoveError('notEmpty');
    fs.mkdirSync(to, { recursive: true });
    const names = fs.readdirSync(from).filter(n => !reserved.has(n));
    try {
        // Timestamps matter: raw-log expiry and checkpoint cleanup read file ages.
        for (const n of names)
            fs.cpSync(path.join(from, n), path.join(to, n), {
                recursive: true,
                errorOnExist: true,
                force: false,
                verbatimSymlinks: true,
                preserveTimestamps: true,
            });
        const a = measure(from),
            b = measure(to);
        if (a.files !== b.files || a.bytes !== b.bytes)
            throw new MoveError('incomplete', `${b.files}/${a.files} files, ${b.bytes}/${a.bytes} bytes`);
    } catch (e) {
        // Remove only what this copy wrote into the folder that was empty before it.
        for (const n of names) fs.rmSync(path.join(to, n), { recursive: true, force: true });
        if (!existed) fs.rmSync(to, { recursive: true, force: true });
        throw e;
    }
}
// Runs once at startup, after the single-instance lock is held on the current folder.
export function completeMove(home: string): { root: string; location: Location; moved?: boolean } {
    const loc = readLocation(home),
        keep = (p: string) => (same(p, home) ? undefined : p);
    if (!loc.moveFrom) return { root: loc.path ?? home, location: loc };
    const from = loc.moveFrom,
        to = loc.path;
    if (!to || same(from, to)) {
        const next = { path: keep(from), previous: loc.previous };
        writeLocation(home, next);
        return { root: from, location: next };
    }
    try {
        copyData(from, to, home);
        const next: Location = { path: keep(to), previous: from };
        writeLocation(home, next);
        return { root: to, location: next, moved: true };
    } catch (e) {
        const reason = e instanceof MoveError ? e.reason : 'error',
            detail =
                e instanceof MoveError
                    ? reason === 'incomplete'
                        ? e.message
                        : undefined
                    : String((e as Error)?.message ?? e).slice(0, 300);
        const next: Location = {
            path: keep(from),
            previous: loc.previous,
            failed: { to, reason, ...(detail ? { detail } : {}) },
        };
        writeLocation(home, next);
        return { root: from, location: next };
    }
}

// The chosen folder is used as is when empty, otherwise a CoopLand folder is made inside it.
export function moveTarget(home: string, chosen: string) {
    if (!usable(chosen)) fail('storage.err.invalid');
    const c = path.resolve(chosen);
    return empty(c, home) ? c : path.join(c, 'CoopLand');
}
function probe(to: string) {
    let made = '';
    try {
        if (!fs.existsSync(to)) {
            fs.mkdirSync(to, { recursive: true });
            made = to;
        }
        const f = path.join(to, `.coopland-write-test-${process.pid}`);
        fs.writeFileSync(f, '');
        fs.rmSync(f);
    } catch {
        fail('storage.err.notWritable');
    } finally {
        if (made) fs.rmSync(made, { recursive: true, force: true });
    }
}
export function planMove(home: string, root: string, chosen: string): Location {
    const loc = readLocation(home);
    if (loc.previous) fail('storage.err.previous');
    const to = moveTarget(home, chosen);
    if (same(to, root)) fail('storage.err.same');
    if (within(root, to) || within(to, root)) fail('storage.err.nested');
    if (!empty(to, home)) fail('storage.err.notEmpty');
    probe(to);
    const next: Location = { path: to, moveFrom: root };
    writeLocation(home, next);
    return next;
}
export function cancelMove(home: string) {
    const loc = readLocation(home);
    if (loc.moveFrom)
        writeLocation(home, {
            path: same(loc.moveFrom, home) ? undefined : loc.moveFrom,
            previous: loc.previous,
        });
    return readLocation(home);
}
export function dismissFailure(home: string) {
    writeLocation(home, { ...readLocation(home), failed: undefined });
    return readLocation(home);
}
export function forgetOld(home: string) {
    writeLocation(home, { ...readLocation(home), previous: undefined });
    return readLocation(home);
}
// Deletes the folder the data was copied from. It must still look like CoopLand data and be apart from the root.
export function removeOld(home: string, root: string) {
    const loc = readLocation(home),
        old = loc.previous;
    if (!old) return 0;
    if (within(old, root) || within(root, old)) fail('storage.err.nested');
    let bytes = 0;
    if (isDir(old)) {
        if (!['settings.json', 'state.json'].some(f => fs.existsSync(path.join(old, f))))
            fail('storage.err.notData');
        bytes = measure(old).bytes;
        for (const n of fs.readdirSync(old)) {
            if (n === 'location.json' && same(old, home)) continue;
            fs.rmSync(path.join(old, n), { recursive: true, force: true });
        }
        if (!same(old, home))
            try {
                fs.rmdirSync(old);
            } catch {
                /* Something else was added there: keep the folder. */
            }
    }
    writeLocation(home, { ...loc, previous: undefined });
    return bytes;
}

async function size(p: string): Promise<number> {
    try {
        const s = await fsp.lstat(p);
        if (!s.isDirectory()) return s.size;
        let n = 0;
        for (const e of await fsp.readdir(p)) n += await size(path.join(p, e));
        return n;
    } catch {
        return 0;
    } // A file can disappear while a turn is running.
}
export async function usage(root: string): Promise<StorageUsage> {
    const out: StorageUsage = { checkpoints: 0, conversations: 0, raw: 0, cache: 0, other: 0, total: 0 };
    const group: Record<string, keyof StorageUsage> = {
        shadow: 'checkpoints',
        threads: 'conversations',
        raw: 'raw',
        session: 'cache',
    };
    let names: string[] = [];
    try {
        names = await fsp.readdir(root);
    } catch {
        /* reported as empty */
    }
    for (const n of names) {
        const b = await size(path.join(root, n));
        out[group[n] ?? 'other'] += b;
        out.total += b;
    }
    return out;
}
export const folderSize = size;
