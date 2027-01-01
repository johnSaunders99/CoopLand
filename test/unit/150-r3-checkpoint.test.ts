import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Claude } from '../../src/main/providers/claude';
import type { Entry } from '../../src/main/shadow';
import { tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

// Exercise the real adapter's result -> idle -> init transition, without a CLI or timers driving it.
const write = vi.fn();
vi.mock('../../src/main/providers/wire', () => ({
    fake: () => true,
    Wire: class {
        write = write;
        async ask() {
            return { response: {} };
        }
        checkAlive() {
            return true;
        }
        close() {}
    },
}));
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

// A one-file Shadow double, not a Git test. Only refs needed by plan() live on disk.
// Content IDs must describe the actual bytes: Checkpoints independently verifies the live file.
const note = 'note.txt';
const snapshots = new Map<string, Entry>();
const blobs = new Map<string, Buffer>();
let rejectSafety = false;
class MemoryShadow {
    readonly dir: string;
    constructor(
        readonly data: string,
        project: string,
        readonly cwd: string,
    ) {
        this.dir = path.join(data, 'fake-shadow', project);
    }
    async verifyLocation() {}
    async snapshot(thread: string, turn: string, phase: string) {
        if (rejectSafety && phase.startsWith('safety-')) return { phase, ms: 0, skipped: 'error' };
        const bytes = fs.readFileSync(path.join(this.cwd, note));
        const sha = createHash('sha256')
            .update('blob ' + bytes.length + '\0')
            .update(bytes)
            .digest('hex');
        const commit = uuid();
        blobs.set(sha, bytes);
        snapshots.set(commit, { mode: '100644', sha, size: bytes.length });
        const refs = path.join(this.dir, 'refs', 'coopland', thread, turn);
        fs.mkdirSync(refs, { recursive: true });
        fs.writeFileSync(path.join(refs, phase), commit, { flag: 'wx' });
        return { phase, ms: 0, commit };
    }
    async exists(commit: string) {
        return snapshots.has(commit);
    }
    async sizes() {
        return [];
    }
    async tree(commit: string) {
        return new Map([[note, snapshots.get(commit)!]]);
    }
    async blob(sha: string) {
        return blobs.get(sha)!;
    }
    async rows(a: string, b: string, tools: Set<string>) {
        return snapshots.get(a)!.sha === snapshots.get(b)!.sha
            ? []
            : [{ path: note, status: 'modified', restorable: true, byTurn: tools.has(note) }];
    }
}
vi.mock('../../src/main/shadow', async importOriginal => ({
    ...(await importOriginal<typeof import('../../src/main/shadow')>()),
    get Shadow() {
        return MemoryShadow;
    },
    gitPath: async () => {
        throw Error('Unexpected Git lookup');
    },
}));

let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    snapshots.clear();
    blobs.clear();
    rejectSafety = false;
    write.mockClear();
    vi.unstubAllEnvs();
});

const firstResult = '第一回合\r\n';
const background = 'between turns\r\n';
async function followUp() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/150-r3-checkpoint-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    const file = path.join(cwd, note);
    fs.writeFileSync(file, 'initial');
    const db = new Store(root);
    db.settings.checkpoints.enabled = true;
    const s = (service = new Service(db, () => {}));
    db.settings.collab = { ...s.collab.cfg, enabled: false };
    const island = db.settings.islands.find(i => i.provider === 'claude')!;
    const t = s.thread(s.create(s.project(cwd), island.id));
    const first = s.send(t.id, 'fixture', t.options);
    const previous = s.active.get(t.id)!;
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    const adapter = s.pool.get(s.key(t)) as Claude;
    const init = { type: 'system', subtype: 'init', session_id: uuid() };
    const result = { type: 'result', subtype: 'success', session_id: init.session_id };
    adapter.message(init);
    fs.writeFileSync(file, firstResult);
    adapter.message(result);
    const point = await previous.afterPoint!;
    expect(point.data.commit).toBeTruthy();
    fs.writeFileSync(file, background);
    adapter.message(init);
    const next = s.active.get(t.id)!;
    expect(next.backgroundAuto).toBe(true);
    const turn = next.localTurn!;
    expect(turn).not.toBe(first);
    adapter.message(result);
    await next.afterPoint;
    expect(write).toHaveBeenCalledOnce();
    const events = db.logs[t.id];
    expect(events.filter(e => e.kind === 'turn.started')).toMatchObject([
        { turnId: first },
        { turnId: turn, data: { kind: 'auto', trigger: 'background' } },
    ]);
    expect(events.filter(e => e.kind === 'checkpoint' && e.turnId === turn).map(e => e.data)).toMatchObject([
        { phase: 'before', commit: point.data.commit, sourceAt: point.at },
        { phase: 'after', commit: expect.any(String) },
    ]);
    const cp = s.checkpoints;
    expect((await cp.diff(t.id, turn)).rows).toMatchObject([{ path: note, restorable: true }]);
    return {
        cp,
        file,
        target: point.data.commit,
        plan: () => cp.plan(t.id, turn),
        restore: (safety: string, paths = [note]) => cp.restore(t.id, turn, safety, paths),
        receipts: () => events.filter(e => e.kind === 'restore').map(e => e.data),
    };
}

test('fake Shadow: auto restore keeps the first turn and removes only the intervening edit', async () => {
    const { file, plan, restore, receipts, target } = await followUp();
    const preview = await plan();
    expect(preview.rows).toMatchObject([{ path: note, restorable: true, conflict: false }]);
    expect(fs.readFileSync(file, 'utf8')).toBe(background);
    expect(blobs.get(snapshots.get(preview.safety)!.sha)).toEqual(Buffer.from(background));
    await restore(preview.safety);
    expect(fs.readFileSync(file)).toEqual(Buffer.from(firstResult));
    expect(receipts()).toMatchObject([
        { target, safety: preview.safety, done: [{ path: note, action: 'write' }], failed: [], skipped: [] },
    ]);
    await expect(restore(preview.safety)).rejects.toThrow(tr('restore.reviewTheRestorePlanAgain'));
    expect(receipts()).toHaveLength(1);
});

test('fake Shadow: no safety snapshot means no plan or write', async () => {
    const { cp, file, plan, receipts } = await followUp();
    rejectSafety = true;
    await expect(plan()).rejects.toThrow(tr('restore.cannotCreateASafetySnapshot'));
    expect(fs.readFileSync(file, 'utf8')).toBe(background);
    expect(receipts()).toEqual([]);
    expect(cp.pending()).toEqual([]);
});

test('fake Shadow: superseded safety or an unlisted path rejects the entire selection', async () => {
    const { cp, file, plan, restore, receipts } = await followUp();
    const old = await plan();
    const current = await plan();
    expect(current.safety).not.toBe(old.safety);
    await expect(restore(old.safety)).rejects.toThrow(tr('restore.reviewTheRestorePlanAgain'));
    await expect(restore(current.safety, [note, '../outside.txt'])).rejects.toThrow(
        tr('restore.pathIsNotInTheRestorePlan'),
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(background);
    expect(receipts()).toEqual([]);
    expect(cp.pending()).toEqual([]);
});

test('fake Shadow: a post-preview edit survives refusal and is not selected on re-preview', async () => {
    const { cp, file, plan, restore, receipts } = await followUp();
    const preview = await plan();
    fs.writeFileSync(file, 'later edit');
    await expect(restore(preview.safety)).rejects.toThrow(tr('restore.aFileChangedAfterPreviewReviewThe'));
    expect(cp.pending()).toEqual([]);
    expect((await plan()).rows).toMatchObject([{ path: note, conflict: true, selected: false }]);
    expect(fs.readFileSync(file, 'utf8')).toBe('later edit');
    expect(receipts()).toEqual([]);
});
