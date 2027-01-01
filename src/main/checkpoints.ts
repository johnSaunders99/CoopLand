import {
    fields,
    msg,
    text as fieldText,
    language,
    errorValue,
    type Msg,
    concat,
    MessageError,
} from '../shared/i18n';
import { tr } from '../shared/i18n';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import type { Service } from './service';
import { check, id } from './store';
import { Shadow, stat, regular, type Entry } from './shadow';
import {
    statusText,
    type Receipt,
    type Point,
    type Plan,
    type PlanRow,
    type Row,
    type Diff,
    type Action,
} from '../shared/checkpoints';
import type { Thread } from '../shared/types';
import { fileMax, relativePath, type FileSides } from '../shared/project-view';
import { place } from './worktree';
import { workspaceKey } from '../shared/tasks';
const same = (a?: Entry, b?: Entry) => a?.sha === b?.sha && a?.mode === b?.mode;
const operation = {
    modified: 'restore.restoreOriginalContents',
    added: 'restore.moveToRecycleBin',
    deleted: 'restore.reCreate',
    renamed: 'restore.restoreTheOldNameAndMoveThe',
};
const names = (r: Row) => (r.oldPath ? [r.oldPath, r.path] : [r.path]);
const cleared = () => tr('restore.checkpointCleared');
async function dirSize(dir: string): Promise<number> {
    let n = 0;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
        n += e.isDirectory()
            ? await dirSize(path.join(dir, e.name))
            : ((await stat(path.join(dir, e.name)))?.size ?? 0);
    return n;
}
async function guarded(root: string, n: string) {
    const parts = n.split('/');
    check(
        parts.every(
            s =>
                s &&
                !/[\\:\x00-\x1f<>"|?*]/.test(s) &&
                !/[. ]$/.test(s) &&
                !/^\.git$|^git~\d+$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
        ),
        tr('restore.unsafeRestorePath'),
    );
    let at = root;
    check(
        path.resolve(await fs.realpath(root)).toLowerCase() === path.resolve(root).toLowerCase(),
        tr('restore.projectPathChanged'),
    );
    for (let i = 0; i < parts.length; i++) {
        at = path.join(at, parts[i]);
        const s = await stat(at);
        if (!s) continue;
        check(
            !s.isSymbolicLink() && (i === parts.length - 1 ? s.isFile() && s.nlink === 1 : s.isDirectory()),
            tr('restore.cannotRestoreALinkOrFolder'),
        );
        if (i < parts.length - 1)
            check(!(await stat(path.join(at, '.git'))), tr('restore.cannotRestoreANestedRepository'));
    }
    return at;
}
async function unchanged(root: string, n: string, e?: Entry) {
    const f = await guarded(root, n),
        s = await stat(f);
    if (!e) return !s;
    if (!s || !regular(e)) return false;
    const h = createHash(e.sha.length === 40 ? 'sha1' : 'sha256').update(`blob ${s.size}\0`);
    const fd = await fs.open(f, 'r');
    try {
        for await (const chunk of fd.createReadStream({ autoClose: false })) h.update(chunk);
    } finally {
        await fd.close();
    }
    return h.digest('hex') === e.sha;
}
export class Checkpoints {
    constructor(private s: Service) {}
    private queue = new Map<string, Promise<unknown>>();
    readonly exclusive = new Set<string>();
    revision = 0;
    private plans = new Map<
        string,
        {
            thread: string;
            turn: string;
            of?: number;
            target: string;
            plan: Plan;
        }
    >();
    forget(thread: string) {
        for (const [k, p] of this.plans) if (p.thread === thread) this.plans.delete(k);
    }
    pending() {
        return [...new Set([...this.queue.keys(), ...this.exclusive])];
    }
    // A restore/clear outlives its queued job until the outer finally releases the exclusive lock.
    // Publish the unlocked workspace only once both protections are gone, including on failure.
    private publishIdle(key: string) {
        if (!this.s.closing && !this.queue.has(key) && !this.exclusive.has(key)) this.s.pushIndex();
    }
    // A project, or one of its assignments' worktrees, with a turn, running work or a checkpoint in progress.
    projectBusy(project: string) {
        const mine = (k: string) => k === project || k.startsWith(project + '-wt-');
        return (
            [...this.queue.keys()].some(mine) ||
            [...this.s.active.values()].some(r => mine(this.key(r.thread))) ||
            this.s.db.state.threads.some(
                t => mine(this.key(t)) && this.s.work(t.id).some(w => w.status === 'running'),
            )
        );
    }
    // Deletes a removed project's shadow repositories: its own and its worktrees'. Never touches the project folder.
    async dropProject(project: string) {
        check(id(project));
        const base = path.join(this.s.db.root, 'shadow');
        for (const name of await fs.readdir(base).catch(() => [] as string[]))
            if (name === project + '.git' || (name.startsWith(project + '-wt-') && name.endsWith('.git')))
                await fs.rm(path.join(base, name), { recursive: true, force: true });
    }
    // Which folder a thread's turns change: the project folder, or its assignment's worktree. Queues, restores and
    // the "other conversations changed files meanwhile" notes go by this key, so two worktrees never hold each other up.
    private key(t: Thread) {
        return workspaceKey(this.s.db.state, t);
    }
    // A turn or running work in this folder. key is a project id for the project folder itself.
    private busy(key: string) {
        return (
            [...this.s.active.values()].some(r => this.key(r.thread) === key) ||
            this.s.db.state.threads.some(
                t => this.key(t) === key && this.s.work(t.id).some(w => w.status === 'running'),
            )
        );
    }
    private idle(p: string) {
        check(!this.busy(p), tr('restore.aTurnIsStillRunningInThis'));
        check(!this.queue.has(p), tr('restore.aCheckpointOperationIsInProgressIn'));
    }
    private serial<T>(p: string, fn: () => Promise<T>) {
        const task = (this.queue.get(p) ?? Promise.resolve()).catch(() => {}).then(fn);
        this.queue.set(p, task);
        this.s.pushIndex();
        return task.finally(() => {
            if (this.queue.get(p) === task) {
                this.queue.delete(p);
                this.publishIdle(p);
            }
        });
    }
    private shadow(p: string, timeout?: number) {
        const project = this.s.db.state.projects.find(x => x.id === p);
        check(project && id(p), tr('restore.projectNotFound'));
        return new Shadow(this.s.db.root, p, project.path, this.s.db.settings.checkpoints, timeout);
    }
    // A thread working in its assignment's worktree keeps its checkpoints in that worktree's own shadow.
    private shadowOf(t: Thread) {
        const w = place(this.s, t);
        return w.key === t.project
            ? this.shadow(t.project)
            : new Shadow(this.s.db.root, w.key, w.cwd, this.s.db.settings.checkpoints);
    }
    // Before a worktree merge: the project folder as it was, under the task and assignment.
    backup(project: string, task: string, assignment: string) {
        check(id(task) && id(assignment));
        return this.serial(project, () => this.shadow(project).snapshot(task, assignment, 'before'));
    }
    capture(t: Thread, u: string, phase: 'before' | 'after', signal?: AbortSignal) {
        return this.serial(this.key(t), () => this.shadowOf(t).snapshot(t.id, u, phase, signal));
    }
    private async pair(t: Thread, u: string, g: Shadow) {
        check(id(u));
        await g.verifyLocation();
        const rows = (this.s.db.logs[t.id] ?? []).filter(e => e.turnId === u),
            points = rows.filter(e => e.kind === 'checkpoint').map(e => e.data as Point);
        const a = points.find(p => p.phase === 'before'),
            b = points.find(p => p.phase === 'after');
        if (!a?.commit || !b?.commit) {
            const skipped = [a, b].find(p => p?.skipped);
            throw new MessageError(
                concat(
                    msg('restore.noCompleteCheckpointForThisTurn'),
                    skipped?.detail ? concat(msg('punct.colon'), skipped.detailMsg ?? skipped.detail) : '',
                ),
            );
        }
        check((await g.exists(a.commit)) && (await g.exists(b.commit)), cleared());
        const tools = new Set<string>();
        for (const e of rows)
            if ((e.kind === 'tool.started' || e.kind === 'tool.done') && e.data.type === 'fileChange')
                for (const n of e.data.relativePaths ??
                    (e.data.fullPaths ?? []).map((p: string) => path.relative(g.cwd, p)))
                    tools.add(n.replace(/\\/g, '/').toLowerCase());
        const before = rows.find(e => e.kind === 'checkpoint' && e.data.phase === 'before')!,
            since = before.data.sourceAt ?? before.at,
            until = rows.find(e => e.kind === 'checkpoint' && e.data.phase === 'after')!.at;
        const overlap = new Set<string>(),
            key = this.key(t);
        for (const other of this.s.db.state.threads.filter(x => this.key(x) === key)) {
            const events = this.s.db.logs[other.id] || [],
                name = this.s.island(other.island).name,
                ends = new Map(events.filter(e => e.kind === 'turn.ended').map(e => [e.turnId, e.at]));
            for (const e of events) {
                if (
                    e.kind === 'turn.started' &&
                    e.turnId !== u &&
                    e.at <= until &&
                    (ends.get(e.turnId) ?? Infinity) >= since
                )
                    overlap.add(name);
                if (e.kind === 'restore' && e.at >= since && e.at <= until)
                    overlap.add(name + tr('restore.restore'));
            }
        }
        return { a: a.commit, b: b.commit, tools, overlap: [...overlap] };
    }
    // The project view: turns with both checkpoints, oldest first, and other conversations' turns in the same span.
    private complete(t: Thread) {
        type Span = { before?: Point; after?: Point; since: number; until: number };
        const turns = new Map<string, Span>();
        for (const e of this.s.db.logs[t.id] ?? []) {
            if (e.kind !== 'checkpoint' || !e.turnId) continue;
            const p = e.data as Point,
                x: Span = turns.get(e.turnId) ?? { since: e.data.sourceAt ?? e.at, until: e.at };
            if (p.phase === 'before') {
                x.before = p;
                x.since = e.data.sourceAt ?? e.at;
            }
            if (p.phase === 'after') {
                x.after = p;
                x.until = e.at;
            }
            turns.set(e.turnId, x);
        }
        return [...turns]
            .filter(([, x]) => x.before?.commit && x.after?.commit)
            .map(([turn, x]) => ({
                turn,
                a: x.before!.commit!,
                b: x.after!.commit!,
                since: x.since,
                until: x.until,
            }));
    }
    private others(t: Thread, since: number, until: number) {
        const names = new Set<string>(),
            key = this.key(t);
        for (const other of this.s.db.state.threads.filter(x => x.id !== t.id && this.key(x) === key)) {
            const events = this.s.db.logs[other.id] || [],
                name = this.s.island(other.island).name,
                ends = new Map(events.filter(e => e.kind === 'turn.ended').map(e => [e.turnId, e.at]));
            for (const e of events)
                if (e.kind === 'turn.started' && e.at <= until && (ends.get(e.turnId) ?? Infinity) >= since)
                    names.add(name);
        }
        return [...names];
    }
    /** Files the conversation changed: its first complete checkpoint against its last. */
    async changes(thread: string): Promise<Diff> {
        const t = this.s.thread(thread),
            g = this.shadowOf(t),
            turns = this.complete(t);
        if (!turns.length) return { rows: [], reason: tr('files.noCheckpoint') };
        try {
            await g.verifyLocation();
            const a = turns[0].a,
                b = turns[turns.length - 1].b;
            check((await g.exists(a)) && (await g.exists(b)), cleared());
            const tools = new Set<string>();
            for (const e of this.s.db.logs[t.id] ?? [])
                if ((e.kind === 'tool.started' || e.kind === 'tool.done') && e.data.type === 'fileChange')
                    for (const n of e.data.relativePaths ??
                        (e.data.fullPaths ?? []).map((p: string) => path.relative(g.cwd, p)))
                        tools.add(n.replace(/\\/g, '/').toLowerCase());
            return {
                rows: await g.rows(a, b, tools),
                overlap: this.others(t, turns[0].since, turns[turns.length - 1].until),
            };
        } catch (e) {
            return { rows: [], reason: (e as Error).message };
        }
    }
    /** Both sides of one file: a turn's before and after, or (turn '') the conversation's first checkpoint only. */
    async sides(thread: string, turn: string, rel: string): Promise<FileSides> {
        const t = this.s.thread(thread),
            p = relativePath(rel),
            g = this.shadowOf(t),
            turns = this.complete(t);
        check(p && typeof turn === 'string' && (!turn || id(turn)));
        const hit = turn ? turns.find(x => x.turn === turn) : turns[0];
        check(hit, tr('files.noCheckpoint'));
        await g.verifyLocation();
        check((await g.exists(hit.a)) && (!turn || (await g.exists(hit.b))), cleared());
        const before = await g.file(hit.a, p, fileMax);
        return turn ? { before, after: await g.file(hit.b, p, fileMax) } : { before };
    }
    async diff(thread: string, u: string): Promise<Diff> {
        const t = this.s.thread(thread),
            g = this.shadowOf(t);
        try {
            const { a, b, tools, overlap } = await this.pair(t, u, g);
            return { rows: await g.rows(a, b, tools), overlap };
        } catch (e) {
            return { rows: [], reason: (e as Error).message };
        }
    }
    async patch(thread: string, u: string, n: string) {
        const t = this.s.thread(thread),
            g = this.shadowOf(t),
            { a, b, tools } = await this.pair(t, u, g),
            r = (await g.rows(a, b, tools)).find(r => r.path === n);
        check(r);
        return g.patch(a, b, r);
    }
    private receipt(t: Thread, u: string, of: number) {
        const log = this.s.db.logs[t.id],
            e = log.find(e => e.seq === of && e.kind === 'restore' && e.data.turn === u);
        check(e, tr('restore.restoreRecordNotFound'));
        check(!log.some(x => x.kind === 'restore' && x.data.of === of), tr('restore.undone'));
        return e.data as Receipt;
    }
    async plan(thread: string, u: string, of?: number): Promise<Plan> {
        const t = this.s.thread(thread),
            key = this.key(t);
        this.idle(key);
        return this.serial(key, async () => {
            const g = this.shadowOf(t),
                { a, b, tools, overlap } = await this.pair(t, u, g),
                receipt = of == null ? undefined : this.receipt(t, u, of),
                target = receipt?.safety ?? a,
                expected = receipt?.target ?? b;
            check((await g.exists(target)) && (await g.exists(expected)), cleared());
            const base = await g.rows(a, b, tools);
            check(
                base.some(r => r.restorable),
                tr('restore.noFilesToRestore'),
            );
            // This folder's queue also serializes reservations for canceled previews.
            const refs = await fs.readdir(path.join(g.dir, 'refs', 'coopland', t.id, u));
            const next =
                refs.reduce(
                    (n, ref) => (/^safety-\d+$/.test(ref) ? Math.max(n, Number(ref.slice(7))) : n),
                    0,
                ) + 1;
            const safety = await g.snapshot(t.id, u, 'safety-' + next);
            check(
                safety.commit,
                fieldText(language(), safety, 'detail') || tr('restore.cannotCreateASafetySnapshot'),
            );
            const [S, E, T, large] = await Promise.all([
                    g.tree(safety.commit),
                    g.tree(expected),
                    g.tree(target),
                    g.sizes(safety.commit),
                ]),
                oversized = new Set(large);
            const rows: PlanRow[] = [];
            const candidates: Row[] = receipt
                ? receipt.done.map(({ path }) => ({
                      path,
                      status: T.has(path) ? (S.has(path) ? 'modified' : 'deleted') : 'added',
                      byTurn: true,
                      restorable: true,
                  }))
                : base;
            for (const r of candidates) {
                const paths = names(r),
                    conflict = paths.some(n => !same(S.get(n), E.get(n)));
                let restorable = r.restorable,
                    reason: string | Msg = '';
                if (restorable)
                    for (const n of paths) {
                        const live = S.get(n);
                        if (oversized.has(n) || !regular(live) || !regular(T.get(n))) {
                            reason = msg('restore.safetySnapshotContainsNoRegularFile');
                            break;
                        }
                        try {
                            if (!(await unchanged(g.cwd, n, live)))
                                reason = msg('restore.cannotVerifyTheSnapshotAgainstCurrentFiles');
                        } catch (e) {
                            reason = errorValue(e);
                        }
                        if (reason) break;
                    }
                restorable = restorable && !reason;
                rows.push({
                    ...r,
                    restorable,
                    conflict,
                    selected: restorable && (!overlap.length || r.byTurn) && !conflict,
                    ...fields(
                        'operation',
                        reason ||
                            r.detailMsg ||
                            r.detail || {
                                code: operation[r.status as keyof typeof operation] || statusText[r.status],
                            },
                    ),
                });
            }
            const plan = {
                safety: safety.commit,
                rows: rows.sort((a, b) => Number(b.restorable) - Number(a.restorable)),
            };
            this.plans.set(key, { thread, turn: u, of, target, plan });
            return plan;
        });
    }
    async restore(thread: string, u: string, safety: string, paths: string[]) {
        const t = this.s.thread(thread),
            key = this.key(t);
        this.idle(key);
        const g = this.shadowOf(t);
        this.exclusive.add(key);
        try {
            await this.serial(key, async () => {
                await this.pair(t, u, g);
                const p = this.plans.get(key);
                check(
                    p?.thread === thread && p.turn === u && p.plan.safety === safety,
                    tr('restore.reviewTheRestorePlanAgain'),
                );
                if (p.of != null) this.receipt(t, u, p.of);
                check((await g.exists(safety)) && (await g.exists(p.target)), cleared());
                check(
                    Array.isArray(paths) &&
                        paths.length &&
                        paths.length === new Set(paths).size &&
                        paths.every(n => p.plan.rows.some(r => r.restorable && r.path === n)),
                    tr('restore.pathIsNotInTheRestorePlan'),
                );
                const selected = p.plan.rows.filter(r => paths.includes(r.path)),
                    [T, S] = await Promise.all([g.tree(p.target), g.tree(safety)]);
                for (const r of selected)
                    for (const n of names(r)) {
                        try {
                            check(
                                await unchanged(g.cwd, n, S.get(n)),
                                tr('restore.aFileChangedAfterPreviewReviewThe'),
                            );
                        } catch (e) {
                            if (
                                !['EPERM', 'EACCES', 'EBUSY'].includes(
                                    (e as NodeJS.ErrnoException).code ?? '',
                                )
                            )
                                throw e;
                        }
                    }
                const event: Receipt = {
                    turn: u,
                    source: p.of == null ? 'turn' : 'undo',
                    of: p.of,
                    safety,
                    target: p.target,
                    done: [],
                    failed: [],
                    skipped: p.plan.rows
                        .filter(r => !paths.includes(r.path))
                        .map(r => ({
                            path: r.path,
                            ...fields(
                                'reason',
                                r.restorable ? msg('restore.notSelected') : (r.operationMsg ?? r.operation),
                            ),
                        })),
                };
                this.plans.delete(key);
                const bin = path.join(g.data, 'fake-trash', Date.now() + '-' + randomUUID());
                for (const r of selected)
                    for (const n of names(r)) {
                        try {
                            const file = await guarded(g.cwd, n),
                                entry = T.get(n);
                            let action: Action;
                            check(await unchanged(g.cwd, n, S.get(n)), tr('restore.fileChanged'));
                            if (entry) {
                                check(regular(entry));
                                const bytes = await g.blob(entry.sha);
                                action = S.has(n) ? 'write' : 'create';
                                await fs.mkdir(path.dirname(file), { recursive: true });
                                await guarded(g.cwd, n);
                                const tmp = path.join(path.dirname(file), '.coopland-' + randomUUID());
                                await fs.writeFile(tmp, bytes, {
                                    flag: 'wx',
                                    mode: entry.mode === '100755' ? 0o755 : 0o644,
                                });
                                try {
                                    check(await unchanged(g.cwd, n, S.get(n)), tr('restore.fileChanged'));
                                    await fs.rename(tmp, file);
                                } finally {
                                    await fs.unlink(tmp).catch(() => {});
                                }
                            } else {
                                if (!S.has(n)) {
                                    event.skipped.push({
                                        path: n,
                                        ...fields('reason', msg('restore.fileNoLongerExists')),
                                    });
                                    continue;
                                }
                                action = 'trash';
                                if (process.env.COOPLAND_FAKE === '1') {
                                    const dest = path.join(bin, n);
                                    await fs.mkdir(path.dirname(dest), { recursive: true });
                                    await fs.rename(file, dest);
                                } else await (await import('electron')).shell.trashItem(file);
                            }
                            event.done.push({ path: n, action });
                        } catch (e) {
                            event.failed.push({ path: n, ...fields('message', errorValue(e)) });
                        }
                    }
                this.s.record(thread, undefined, 'restore', event);
            });
        } finally {
            this.exclusive.delete(key);
            this.publishIdle(key);
        }
    }
    async storage() {
        let version: string;
        const cfg = this.s.db.settings.checkpoints;
        try {
            version = await new Shadow(this.s.db.root, 'version', this.s.db.root, cfg).version();
        } catch {
            version = tr('restore.gitNotFoundCheckpointsDisabled');
        }
        async function size(dir: string): Promise<number> {
            let n = 0;
            for (const e of await fs.readdir(dir, { withFileTypes: true })) {
                const f = path.join(dir, e.name);
                n += e.isDirectory() ? await size(f) : ((await stat(f))?.size ?? 0);
            }
            return n;
        }
        const projects = [];
        for (const p of this.s.db.state.projects) {
            const g = this.shadow(p.id);
            await g.verifyLocation();
            if (await stat(g.dir))
                projects.push({
                    id: p.id,
                    name: p.name,
                    mb: (await size(g.dir)) / 1048576,
                    busy: this.busy(p.id) || this.queue.has(p.id),
                });
        }
        return { version, projects };
    }
    // Removes snapshots older than keepDays, then, while the shadow is over capMB, the oldest turns in steps.
    // The newest turn always stays. 0 turns a limit off. A project with a turn or checkpoint running is skipped.
    async prune(
        p: string,
        keepDays: number,
        capMB: number,
    ): Promise<{ removed: number; freed: number; skipped?: true }> {
        if (this.busy(p) || this.queue.has(p) || this.exclusive.has(p))
            return { removed: 0, freed: 0, skipped: true };
        const g = this.shadow(p, 300000);
        return this.serial(p, async () => {
            await g.verifyLocation();
            if (!(await stat(g.dir))) return { removed: 0, freed: 0 };
            const before = await dirSize(g.dir);
            let refs = await g.snapshotRefs(),
                removed = 0,
                size = before;
            const newest = refs.at(-1)?.group,
                older = () => refs.filter(r => r.group !== newest);
            const cutoff = keepDays > 0 ? Date.now() - keepDays * 86400000 : -Infinity;
            let drop = older().filter(r => r.mtimeMs < cutoff);
            for (let round = 0; round < 8; round++) {
                if (drop.length) {
                    await g.expire(drop.map(r => r.file));
                    removed += drop.length;
                    refs = refs.filter(r => !drop.includes(r));
                    size = await dirSize(g.dir);
                }
                const rest = older();
                if (!(capMB > 0) || size <= capMB * 1048576 || !rest.length) break;
                drop = rest.slice(0, Math.ceil(rest.length / 2));
            }
            if (removed) {
                this.plans.delete(p);
                this.revision++;
            }
            return { removed, freed: Math.max(0, before - size) };
        });
    }
    // Cleans every idle project with the saved limits. Errors stay per project so one bad shadow does not stop the rest.
    async pruneAll(
        keepDays = this.s.db.settings.checkpoints.keepDays,
        capMB = this.s.db.settings.checkpoints.capMB,
    ) {
        let removed = 0,
            freed = 0;
        if (!(keepDays > 0) && !(capMB > 0)) return { removed, freed };
        for (const p of this.s.db.state.projects.map(x => x.id)) {
            try {
                const r = await this.prune(p, keepDays, capMB);
                removed += r.removed;
                freed += r.freed;
            } catch (e) {
                console.error('checkpoint cleanup', p, (e as Error)?.message ?? e);
            }
        }
        return { removed, freed };
    }
    async clear(p: string) {
        const g = this.shadow(p);
        this.idle(p);
        this.exclusive.add(p);
        try {
            await this.serial(p, async () => {
                await g.verifyLocation();
                await fs.rm(g.dir, { recursive: true, force: true });
                this.plans.delete(p);
                this.revision++;
            });
        } finally {
            this.exclusive.delete(p);
            this.publishIdle(p);
        }
    }
}
