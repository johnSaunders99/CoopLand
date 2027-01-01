import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Council } from '../shared/council';
import { atomic, check, uuid } from './store';

// Only complete text-only discussions live here. Native IDs are display order hints,
// never a second source of records or a way of looking up consent.
export type Discussions = { items: Council[]; order: string[] };
type Pending = { before: string; after: string; next: Discussions };

const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const encode = (value: unknown) => JSON.stringify(value, null, 2); // store.atomic

function read(file: string) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

class File {
    raw: string | undefined;
    constructor(readonly name: string) {
        this.raw = read(name);
    }
    unchanged() {
        check(read(this.name) === this.raw);
    }
    load<T>(parse: (data: unknown) => T): T | undefined {
        if (this.raw === undefined) return;
        try {
            return parse(JSON.parse(this.raw));
        } catch {
            // I/O failures are not format errors. Never overwrite an unreadable file.
            this.unchanged();
            fs.renameSync(this.name, this.name + '.invalid-' + uuid());
            this.raw = undefined;
        }
    }
    preserve() {
        this.unchanged();
        fs.copyFileSync(this.name, this.name + '.invalid-' + uuid(), fs.constants.COPYFILE_EXCL);
    }
    write(value: unknown) {
        const raw = encode(value);
        if (raw === this.raw) return;
        atomic(this.name, value);
        this.raw = raw;
    }
}

export class CouncilFiles {
    readonly legacy: File;
    readonly side: File;
    // Do not retain references to the runner's mutable entries.
    private current: Discussions = { items: [], order: [] };
    private prepared = false;
    constructor(root: string) {
        this.legacy = new File(path.join(root, 'council.json'));
        this.side = new File(path.join(root, 'council-acp.json'));
    }
    private publish(current: Discussions, pending?: Pending) {
        const body = { version: 1, current, pending };
        this.side.write({ ...body, checksum: digest(JSON.stringify(body)) });
        this.prepared = !!pending;
        this.current = current;
    }
    discussions(validate: (value: Discussions) => void) {
        const data = this.side.load(value => {
            const { checksum, ...body } = value as {
                version: number;
                current: Discussions;
                pending?: Pending;
                checksum: string;
            };
            check(body.version === 1 && checksum === digest(JSON.stringify(body)));
            validate(body.current);
            if (body.pending !== undefined) validate(body.pending.next);
            return body;
        });
        if (data) this.current = data.current;
        const p = data?.pending;
        if (p) {
            const actual = this.fingerprint();
            if (actual === p.after) this.publish(p.next);
            else if (actual === p.before) this.publish(this.current);
            else {
                // An intervening legacy edit makes the commit ambiguous. Keep both
                // snapshots for recovery and expose only unchanged discussions.
                this.side.preserve();
                const same = new Set(p.next.items.map(c => JSON.stringify(c)));
                const items = this.current.items.filter(c => same.has(JSON.stringify(c)));
                this.publish({ items, order: this.current.order });
            }
        }
        return structuredClone(this.current);
    }
    private fingerprint() {
        return this.legacy.raw === undefined ? 'missing' : digest(this.legacy.raw);
    }
    save(native: Council[], next: Discussions, migrating = false) {
        this.legacy.unchanged();
        this.side.unchanged();
        if (this.prepared) this.publish(this.current);
        const changeSide = JSON.stringify(next.items) !== JSON.stringify(this.current.items);
        if (!changeSide) {
            this.legacy.write(native);
            return;
        }
        next = structuredClone(next);
        const after = digest(encode(native));
        const before = this.fingerprint();
        if (migrating || before === after) {
            // RC3 already contains the full records. Copy first, then remove the inline
            // copies. A crash leaves identical IDs which the loader coalesces.
            this.publish(next);
            this.side.unchanged();
            this.legacy.write(native);
            return;
        }
        // Both partitions changed (e.g. forgetting an origin). The legacy rename
        // commits the pair. Neither snapshot contains native data that could undo RC2.
        this.publish(this.current, { before, after, next });
        this.side.unchanged();
        this.legacy.write(native);
        this.current = next;
        this.publish(next);
    }
}
