import { randomUUID } from 'node:crypto';
import fs from 'node:fs';

// Store callers require a synchronous commit barrier before provider handoff.
// Bound the main-thread pause to 120 ms of backoff; never retry the transaction.
const delays = [8, 16, 32, 64];
const sleeper = new Int32Array(new SharedArrayBuffer(4));

// Process-local ownership only: never scan for, promote or prune old backups.
// Keep the last synced but uncommitted version for manual recovery. If cleanup
// itself is locked, retry it before allocating another sibling for this target.
type Sibling = { name: string; identity: fs.BigIntStats };
const recovery = new Map<string, Sibling>();
const pendingCleanup = new Map<string, Sibling>();

function identify(fd: number, name: string) {
    try {
        return fs.fstatSync(fd, { bigint: true });
    } catch {
        return fs.lstatSync(name, { bigint: true });
    }
}

function stillOwned(prior: Sibling) {
    const current = fs.lstatSync(prior.name, { bigint: true, throwIfNoEntry: false });
    const { dev, ino, birthtimeNs } = prior.identity;
    return (
        current?.isFile() &&
        current.nlink === 1n &&
        ino !== 0n &&
        current.ino === ino &&
        current.dev === dev &&
        current.birthtimeNs === birthtimeNs
    );
}

function cleanup(file: string) {
    const prior = pendingCleanup.get(file);
    if (!prior) return;
    if (stillOwned(prior)) fs.unlinkSync(prior.name);
    pendingCleanup.delete(file);
}

function retain(file: string, sibling: Sibling, raw: string) {
    const prior = recovery.get(file);
    // A failed rename doesn't prove that its source is still intact. Never
    // displace the previous recovery point without reading back the new one.
    try {
        if (!stillOwned(sibling) || !fs.readFileSync(sibling.name).equals(Buffer.from(raw))) return sibling;
    } catch {
        if (prior) return sibling;
        // No other recovery point: leave the synced file for manual inspection.
    }
    recovery.set(file, sibling);
    return prior;
}

function replace(file: string, raw: string, durable?: { previous?: string | null }) {
    cleanup(file);
    const tmp = file + '.' + randomUUID() + '.tmp';
    // An exclusive open failure conveys no ownership, even of this exact name.
    const fd = fs.openSync(tmp, 'wx');
    let sibling: Sibling | undefined;
    let synced = false;
    try {
        try {
            sibling = { name: tmp, identity: identify(fd, tmp) };
            fs.writeFileSync(fd, raw, 'utf8');
            if (durable) fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        if (!durable) return fs.renameSync(tmp, file);
        synced = true;
        commit(tmp, file, durable.previous);
    } catch (error) {
        const discard =
            sibling && synced && (error as NodeJS.ErrnoException).code !== 'ESTALE'
                ? retain(file, sibling, raw)
                : sibling;
        if (discard) {
            pendingCleanup.set(file, discard);
            try {
                cleanup(file);
            } catch {
                // Preserve the original write error; the next attempt retries cleanup.
            }
        }
        throw error;
    }
}

// Regenerable raw-log subsets and preferences need no recovery copy or backoff.
export function replaceDisposable(file: string, raw: string) {
    replace(file, raw);
}

// undefined: unconditional replacement; null: first creation; string: exact bytes read.
export function writeJson(file: string, value: unknown, previous?: string | null) {
    const raw = JSON.stringify(value, null, 2);
    replace(file, raw, { previous });
    return raw;
}

function commit(tmp: string, file: string, previous?: string | null) {
    // The app owns a single-instance lock. Also reject stale Store snapshots,
    // including a replacement during backoff. Never promote a leftover temp on boot.
    for (let n = 0; ; n++) {
        if (
            previous === null
                ? fs.statSync(file, { throwIfNoEntry: false })
                : previous !== undefined && fs.readFileSync(file, 'utf8') !== previous
        )
            throw Object.assign(Error('ESTALE'), { code: 'ESTALE' });
        try {
            fs.renameSync(tmp, file);
            return;
        } catch (e) {
            if (
                process.platform !== 'win32' ||
                n >= delays.length ||
                !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')
            )
                throw e;
            Atomics.wait(sleeper, 0, 0, delays[n]);
        }
    }
}
