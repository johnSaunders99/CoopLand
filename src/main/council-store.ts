import fs from 'node:fs';
import path from 'node:path';
import { peerReview } from '../shared/council';
import { grantLimits, grantState, type CouncilGrant, type CouncilRequest } from '../shared/council-tools';
import { checkedFiles } from './chat-images';
import { CouncilFiles, type Discussions } from './council-files';
import { atomic, check, id, text, uuid } from './store';
import { validCap } from '../shared/quota';
import type { Council, CouncilSetup, Entry, Seat } from '../shared/council';

function only(v: unknown, allowed: string[]) {
    return (
        !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => allowed.includes(k))
    );
}
const seat = (v: Seat) =>
    only(v, ['island', 'model', 'effort']) && id(v.island) && text(v.model, 150) && text(v.effort, 24);
const setupKeys = [
    'mode',
    'stances',
    'origin',
    'question',
    'base',
    'seats',
    'synthesis',
    'rounds',
    'cap',
    'textOnly',
];
export function checkSetup(v: CouncilSetup, saved = false) {
    check(
        only(
            v,
            saved
                ? [
                      ...setupKeys,
                      'id',
                      'createdAt',
                      'round',
                      'phase',
                      'pausedFor',
                      'entries',
                      'feedback',
                      'decision',
                      'attachments',
                  ]
                : setupKeys,
        ) &&
            id(v.origin) &&
            text(v.question, 32000) &&
            v.question.trim() &&
            (v.base === undefined || text(v.base, 8000)) &&
            Array.isArray(v.seats) &&
            (v.mode === 'single'
                ? v.seats.length === 1 && v.rounds === 1 && v.synthesis === undefined
                : v.mode === 'compare'
                  ? v.seats.length === 2 && v.rounds === 1
                  : (v.mode === undefined || v.mode === 'council') && [2, 3].includes(v.seats.length)) &&
            (v.stances === undefined ||
                (v.mode === 'compare' &&
                    Array.isArray(v.stances) &&
                    v.stances.length === 2 &&
                    Array.from(v.stances).every(x => text(x, 500)))) &&
            Array.from(v.seats).every(seat) &&
            (v.textOnly === undefined ||
                (Array.isArray(v.textOnly) &&
                    v.textOnly.length > 0 &&
                    v.textOnly.length <= 4 &&
                    new Set(v.textOnly).size === v.textOnly.length &&
                    Array.from(v.textOnly).every(
                        k => id(k) && (v.seats.some(s => s.island === k) || v.synthesis?.island === k),
                    ))) &&
            (!('synthesis' in v) || v.synthesis === undefined || seat(v.synthesis)) &&
            (v.rounds === 1 || v.rounds === 2) &&
            (v.cap === undefined || validCap(v.cap)),
    );
}
export function validSeat(c: Council, n: number) {
    return Number.isInteger(n) && (n === -1 ? !!c.synthesis : n >= 0 && n < c.seats.length);
}
function entry(c: Council, v: Entry) {
    return (
        only(v, ['thread', 'seat', 'round', 'step', 'status', 'text', 'tokens', 'labels']) &&
        id(v.thread) &&
        validSeat(c, v.seat) &&
        Number.isInteger(v.round) &&
        v.round > 0 &&
        v.round <= c.round &&
        ['draft', 'review', 'synthesis'].includes(v.step) &&
        (v.step !== 'review' || peerReview(c)) &&
        (v.step === 'synthesis') === (v.seat === -1) &&
        ['running', 'completed', 'failed'].includes(v.status) &&
        typeof v.text === 'string' &&
        Number.isSafeInteger(v.tokens) &&
        v.tokens >= 0 &&
        (v.step === 'review'
            ? Array.isArray(v.labels) &&
              v.labels.length === c.seats.length - 1 &&
              new Set(v.labels).size === v.labels.length &&
              v.labels.every(n => n !== v.seat && n >= 0 && validSeat(c, n))
            : v.labels === undefined)
    );
}
function validate(c: Council) {
    checkSetup(c, true);
    if (c.attachments !== undefined) {
        check(!c.textOnly);
        const a = c.attachments,
            count = c.seats.length + Number(!!c.synthesis);
        check(
            only(a, ['files', 'images', 'models', 'receive']) &&
                Array.isArray(a.images) &&
                a.images.length <= 4 &&
                a.images.every(name => text(name, 255)) &&
                Array.isArray(a.files) &&
                a.images.length + a.files.length <= 8 &&
                a.images.length + a.files.length > 0 &&
                Array.isArray(a.models) &&
                a.models.length === count &&
                a.models.every(m => text(m, 150)) &&
                Array.isArray(a.receive) &&
                a.receive.length === count &&
                a.receive.every(v => typeof v === 'boolean'),
        );
        if (a.files.length) a.files = checkedFiles({ files: a.files, images: [] }).files;
    }
    check(
        id(c.id) &&
            Number.isSafeInteger(c.createdAt) &&
            c.createdAt > 0 &&
            (c.round === 1 || c.round === 2) &&
            c.round <= c.rounds &&
            (peerReview(c) || c.phase !== 'reviewing') &&
            (c.synthesis || c.phase !== 'synthesizing') &&
            [
                'drafting',
                'reviewing',
                'synthesizing',
                'deciding',
                'paused',
                'adopted',
                'set-aside',
                'stopped',
            ].includes(c.phase) &&
            (c.phase === 'paused'
                ? ['budget', 'interrupted', 'quota'].includes(c.pausedFor!)
                : c.pausedFor === undefined) &&
            (c.feedback === undefined || text(c.feedback, 8000)) &&
            Array.isArray(c.entries) &&
            c.entries.every(v => entry(c, v)) &&
            (c.phase === 'adopted'
                ? only(c.decision, ['seat', 'at']) &&
                  validSeat(c, c.decision!.seat) &&
                  Number.isSafeInteger(c.decision!.at)
                : c.decision === undefined),
    );
}

function records(items: unknown): Council[] {
    check(Array.isArray(items));
    for (const item of items) validate(item);
    check(new Set(items.map(c => c.id)).size === items.length);
    return items;
}

// A parseable RC3 array may have one damaged row. Keep independent records, but
// never guess which version of a duplicate ID (even an invalid one) was intended.
function legacyRecords(value: unknown) {
    check(Array.isArray(value));
    const unique = new Map<string, Council | undefined>();
    for (const row of value) {
        if (!id(row?.id)) continue;
        try {
            validate(row);
            unique.set(row.id, unique.has(row.id) ? undefined : row);
        } catch {
            unique.set(row.id, undefined);
        }
    }
    const items = [...unique.values()].filter((c): c is Council => !!c);
    check(items.length || !value.length);
    return { items, damaged: items.length !== value.length };
}

function discussions(d: Discussions) {
    check(only(d, ['items', 'order']) && records(d.items).every(c => c.textOnly));
    check(Array.isArray(d.order) && d.order.every(id));
    const ids = new Set(d.order);
    check(ids.size === d.order.length && d.items.every(c => ids.has(c.id)));
}

// A retry can change the budget and progress, not who consented to what discussion.
function binding(c: Council) {
    if (!c.textOnly) return;
    const { origin, createdAt, mode, stances, question, base, seats, synthesis, textOnly, rounds } = c;
    return JSON.stringify([
        origin,
        createdAt,
        mode,
        stances,
        question,
        base,
        seats,
        synthesis,
        textOnly,
        rounds,
    ]);
}

export class CouncilStore {
    private files: CouncilFiles;
    private bindings: Map<string, string | undefined>;
    items: Council[];
    constructor(root: string) {
        this.files = new CouncilFiles(root);
        const { legacy, side } = this.files;
        const extra = this.files.discussions(discussions);
        const { items: main, damaged } = legacy.load(legacyRecords) ?? { items: [], damaged: false };
        if (damaged) legacy.preserve();
        const byId = new Map(main.map(c => [c.id, c]));
        let conflict = false;
        const separate = extra.items.filter(c => {
            const existing = byId.get(c.id);
            if (existing && JSON.stringify(existing) !== JSON.stringify(c)) conflict = true;
            return !existing;
        });
        // Never attach an old consent by ID. The entire inline record wins. Retire
        // conflicting side copies on disk too, so deleting the winner cannot revive them.
        if (conflict) side.preserve();
        // Interleave without ever reordering the legacy file (even after an RC2 edit).
        const order = new Map(extra.order.map((key, i) => [key, i]));
        this.items = [];
        let n = 0;
        for (const c of main) {
            const position = order.get(c.id) ?? Infinity;
            while (n < separate.length && order.get(separate[n].id)! < position)
                this.items.push(separate[n++]);
            this.items.push(c);
        }
        this.items.push(...separate.slice(n));
        this.bindings = new Map(this.items.map(c => [c.id, binding(c)]));
        if (damaged || conflict || main.some(c => c.textOnly)) this.persist(true);
    }
    private persist(migrating: boolean) {
        const items = this.items.filter(c => c.textOnly);
        const order = items.length ? this.items.map(c => c.id) : [];
        this.files.save(
            this.items.filter(c => !c.textOnly),
            { items, order },
            migrating,
        );
    }
    save() {
        const bindings = new Map<string, string | undefined>();
        for (const c of records(this.items)) {
            const key = binding(c);
            check(!this.bindings.has(c.id) || this.bindings.get(c.id) === key);
            bindings.set(c.id, key);
        }
        this.persist(false);
        this.bindings = bindings;
    }
}

// 150-TABLE: grants and MCP request receipts live beside, not inside, council.json and
// council-acp.json. Older builds ignore this file, so their council records stay readable.
const hex = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const ids = (v: unknown, max: number) =>
    Array.isArray(v) && v.length <= max && v.every(x => id(x)) && new Set(v).size === v.length;
function validGrant(g: CouncilGrant) {
    return (
        only(g, [
            'id',
            'source',
            'origin',
            'project',
            'task',
            'islands',
            'textOnly',
            'rounds',
            'cap',
            'uses',
            'councils',
            'createdAt',
            'expiresAt',
            'revokedAt',
        ]) &&
        id(g.id) &&
        g.source === 'local' &&
        id(g.origin) &&
        (g.project === undefined || id(g.project)) &&
        (g.task === undefined || (id(g.project) && id(g.task))) &&
        ids(g.islands, grantLimits.islands) &&
        g.islands.length > 0 &&
        ids(g.textOnly, grantLimits.textOnly) &&
        g.textOnly.every(i => g.islands.includes(i)) &&
        (g.rounds === 1 || g.rounds === 2) &&
        g.cap !== null &&
        validCap(g.cap) &&
        Number.isInteger(g.uses) &&
        g.uses >= 1 &&
        g.uses <= grantLimits.uses &&
        ids(g.councils, g.uses) &&
        time(g.createdAt) &&
        time(g.expiresAt) &&
        g.expiresAt > g.createdAt &&
        g.expiresAt - g.createdAt <= grantLimits.minutes * 60000 &&
        (g.revokedAt === undefined || time(g.revokedAt))
    );
}
function validRequest(r: CouncilRequest) {
    return (
        only(r, ['key', 'digest', 'op', 'thread', 'council', 'grant', 'at', 'pinned', 'version']) &&
        (r.pinned === undefined || r.pinned === true) &&
        (r.version === undefined || text(r.version, 64)) &&
        hex(r.key) &&
        hex(r.digest) &&
        (r.op === 'start' || r.op === 'retry') &&
        id(r.thread) &&
        id(r.council) &&
        id(r.grant) &&
        time(r.at)
    );
}
type GrantFile = { version: 1; grants: CouncilGrant[]; requests: CouncilRequest[] };
function validGrantFile(v: GrantFile) {
    check(
        only(v, ['version', 'grants', 'requests']) &&
            v.version === 1 &&
            Array.isArray(v.grants) &&
            v.grants.length <= grantLimits.grants &&
            v.grants.every(validGrant) &&
            new Set(v.grants.map(g => g.id)).size === v.grants.length &&
            Array.isArray(v.requests) &&
            v.requests.length <= grantLimits.requests &&
            v.requests.every(validRequest) &&
            new Set(v.requests.map(r => r.key)).size === v.requests.length,
    );
}
const keep = 7 * 86400000;
export class CouncilGrants {
    private file: string;
    // An unreadable file (not a malformed one) is never overwritten; grants stay unavailable.
    private broken = false;
    grants: CouncilGrant[] = [];
    requests: CouncilRequest[] = [];
    constructor(root: string) {
        this.file = path.join(root, 'council-mcp.json');
        let raw: string | undefined;
        try {
            raw = fs.readFileSync(this.file, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.broken = true;
        }
        if (raw === undefined) return;
        try {
            const value = JSON.parse(raw) as GrantFile;
            validGrantFile(value);
            this.grants = value.grants;
            this.requests = value.requests;
        } catch {
            // Keep the original for recovery. Never guess at a damaged grant.
            fs.renameSync(this.file, this.file + '.invalid-' + uuid());
        }
    }
    get available() {
        return !this.broken;
    }
    // Drop long-finished grants, but retain wire request keys until the chat is removed.
    retain(threads: Set<string>, now = Date.now()) {
        const before = this.grants.length + this.requests.length;
        this.grants = this.grants.filter(
            g =>
                threads.has(g.origin) &&
                (grantState(g, now) === 'active' ||
                    grantState(g, now) === 'used' ||
                    now - Math.min(g.revokedAt ?? Infinity, g.expiresAt) < keep),
        );
        const live = new Set(this.grants.map(g => g.id));
        this.requests = this.requests.filter(r => (r.pinned || live.has(r.grant)) && threads.has(r.thread));
        return before !== this.grants.length + this.requests.length;
    }
    // Only the legacy pre-registration reservations are releasable. A missing
    // council after an actual MCP call is not proof that nothing was sent.
    reconcile(councils: Set<string>) {
        let changed = false;
        for (const r of this.requests.filter(
            r => !r.pinned && r.op === 'start' && !councils.has(r.council),
        )) {
            const g = this.grants.find(g => g.id === r.grant);
            if (g) g.councils = g.councils.filter(c => c !== r.council);
            this.requests = this.requests.filter(x => x !== r);
            changed = true;
        }
        return changed;
    }
    save() {
        check(!this.broken, 'grants_unavailable');
        const value: GrantFile = { version: 1, grants: this.grants, requests: this.requests };
        validGrantFile(value);
        atomic(this.file, value);
    }
}
