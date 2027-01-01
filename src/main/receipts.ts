import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { actionable, type Receipt, type ReceiptAction } from '../shared/flow';
import { tr, msg, fields } from '../shared/i18n';
import type { Options, State, Thread, WorkerReport } from '../shared/types';
import type { Service } from './service';
import { check } from './store';

export const fingerprint = (thread: string, text: string) =>
    createHash('sha256')
        .update(thread + '\n' + text)
        .digest('hex');
export const blocks = (r: Receipt, thread: string, hash: string) =>
    r.thread === thread &&
    r.fingerprint === hash &&
    ['queued', 'sending', 'accepted', 'uncertain', 'notSent'].includes(r.state);
export function settle(r: Receipt) {
    if (r.state !== 'queued' && r.state !== 'sending') return false;
    r.state = r.state === 'queued' ? 'notSent' : 'uncertain';
    r.updatedAt = Date.now();
    return true;
}
// A closing instance and a reopening one may settle the same reservations.
// A stale close is a no-op only if its entire change is already durable. It
// must not overwrite newer work (e.g. the recovered report signature).
export function alreadySettled(previous: State, next: State, disk: State) {
    let changed = false;
    for (const [i, r] of (previous.receipts ?? []).entries()) {
        if (!settle(r)) continue;
        const local = next.receipts?.[i];
        const saved = disk.receipts?.find(x => x.id === r.id);
        if (!local || !saved || !isDeepStrictEqual({ ...r, updatedAt: saved.updatedAt }, saved)) return false;
        r.updatedAt = local.updatedAt;
        changed = true;
    }
    return changed && isDeepStrictEqual(previous, next);
}
const finished = (r: Receipt) => ['accepted', 'resent', 'dismissed'].includes(r.state);
export function retain(rows: Receipt[], threads: Set<string>, now = Date.now()) {
    const alive = rows.filter(
        r => threads.has(r.thread) && (!finished(r) || now - r.updatedAt <= 30 * 86400000),
    );
    if (alive.length <= 500) return alive;
    // Discard completed history first. Preserve insertion order for the latest-receipt UI.
    const kept = new Set([...alive.filter(finished), ...alive.filter(r => !finished(r))].slice(-500));
    return alive.filter(r => kept.has(r));
}
type Destination = Pick<Receipt, 'kind' | 'thread' | 'source' | 'task'>;
export class Deliveries {
    constructor(private s: Service) {}
    get rows() {
        return this.s.db.state.receipts!;
    }
    syncInbox() {
        const box = this.s.monitor.box;
        box.close(i => i.kind === 'delivery' && !this.rows.some(r => r.id === i.receipt && actionable(r)));
        for (const r of this.rows)
            if (actionable(r))
                box.add({
                    key: 'delivery:' + r.id,
                    kind: 'delivery',
                    receipt: r.id,
                    thread: r.thread,
                    task: r.task,
                    turn: r.turn,
                    ...fields(
                        'title',
                        msg(
                            r.kind === 'report'
                                ? 'flow.report'
                                : r.kind === 'worker'
                                  ? 'flow.worker'
                                  : 'flow.relay',
                        ),
                    ),
                    ...fields(
                        'detail',
                        msg(
                            r.state === 'failed'
                                ? 'flow.failed'
                                : r.state === 'notSent'
                                  ? 'flow.notSent'
                                  : 'flow.uncertain',
                        ),
                    ),
                });
    }
    // Worker reports ride on the parent's next turn. Each one gets a receipt for that turn;
    // legacy string reports cannot be tracked and leave the queue as before.
    carry(t: Thread, turn: string, reports: WorkerReport[]) {
        const out: Receipt[] = [],
            now = Date.now();
        for (const report of reports) {
            if (typeof report === 'string') {
                const i = t.workerReports?.indexOf(report) ?? -1;
                if (i >= 0) t.workerReports!.splice(i, 1);
                continue;
            }
            const r: Receipt = {
                id: randomUUID(),
                kind: 'worker',
                thread: t.id,
                source: report.worker,
                turn,
                state: 'queued',
                fingerprint: fingerprint(t.id, report.text),
                chars: report.text.length,
                createdAt: now,
                updatedAt: now,
            };
            report.receipt = r.id;
            this.rows.push(r);
            out.push(r);
        }
        if (reports.length) this.s.db.save();
        return out;
    }
    private accept(t: Thread, done: Receipt[]) {
        for (const r of done) {
            r.state = 'accepted';
            r.updatedAt = Date.now();
        }
        const ids = new Set(done.map(r => r.id));
        t.workerReports = t.workerReports?.filter(
            x => typeof x === 'string' || !x.receipt || !ids.has(x.receipt),
        );
    }
    // The CLI accepted the turn: those reports reached the parent and leave its queue.
    delivered(t: Thread, rows: Receipt[]) {
        const done = rows.filter(r => r.state === 'queued' || r.state === 'sending');
        if (!done.length) return;
        this.accept(t, done);
        this.s.db.save();
        this.s.pushIndex();
    }
    // A coordinator tool returned the reply itself, so an open delivery for it no longer needs you.
    read(ids: string[]) {
        const done = this.rows.filter(r => ids.includes(r.id) && !finished(r));
        if (!done.length) return;
        for (const thread of new Set(done.map(r => r.thread)))
            this.accept(
                this.s.thread(thread),
                done.filter(r => r.thread === thread),
            );
        // Never retire the reminder before the read and its queue removal commit.
        this.s.db.save();
        this.syncInbox();
    }
    private worker(r: Receipt, p: ReceiptAction) {
        const th = this.s.thread(r.thread),
            linked = (th.workerReports ?? []).filter(x => typeof x !== 'string' && x.receipt === r.id);
        if (p.action === 'dismiss') {
            th.workerReports = th.workerReports?.filter(x => !linked.includes(x));
            this.change(r, 'dismissed');
            return;
        }
        check(p.action === 'resend' && p.confirmed === true, tr('flow.confirmRequired'));
        // Back in the queue: it rides on the next parent turn, now if the parent is idle.
        const prior = { state: r.state, updatedAt: r.updatedAt };
        for (const x of linked) if (typeof x !== 'string') delete x.receipt;
        if (!linked.length || this.s.active.has(th.id)) return this.change(r, 'resent');
        // For an idle parent, carry() commits the replacement and consumes the
        // original together. Never persist an unbound auto-wake between the two.
        r.state = 'resent';
        r.updatedAt = Date.now();
        try {
            this.s.send(th.id, '', th.options, 'worker');
        } catch (e) {
            // Validation may reject before carry(). After reservation the new
            // receipt owns the report, even if a later step throws.
            if (linked.every(x => typeof x !== 'string' && !x.receipt)) {
                for (const x of linked) if (typeof x !== 'string') x.receipt = r.id;
                Object.assign(r, prior);
            }
            throw e;
        }
    }
    change(r: Receipt, state: Receipt['state']) {
        r.state = state;
        r.updatedAt = Date.now();
        // All carried reports share a single provider write. The dispatcher
        // checks for queued rows before each call, so commit the batch at once.
        if (state === 'sending' && r.kind === 'worker' && r.turn) {
            for (const other of this.rows)
                if (
                    other.kind === 'worker' &&
                    other.thread === r.thread &&
                    other.turn === r.turn &&
                    other.state === 'queued'
                ) {
                    other.state = state;
                    other.updatedAt = r.updatedAt;
                }
        }
        this.s.db.save();
        this.s.pushIndex();
    }
    send(dest: Destination, text: string, o: Options, old?: Receipt) {
        const now = Date.now(),
            r: Receipt = {
                ...dest,
                id: randomUUID(),
                turn: randomUUID(),
                state: 'queued',
                fingerprint: fingerprint(dest.thread, text),
                chars: text.length,
                createdAt: now,
                updatedAt: now,
                ...(old ? { resendOf: old.id } : {}),
            };
        // Reserve the turn before logging the message: a hard kill cannot orphan a logged original.
        const prior = old?.state;
        if (old) {
            old.state = 'resent';
            old.updatedAt = now;
        }
        this.rows.push(r);
        this.s.db.save();
        let turn: string;
        try {
            turn = this.s.send(dest.thread, text, o, dest.kind === 'relay' ? 'relay' : undefined, r);
        } catch (e) {
            // Only a pre-handoff rejection is known not to have reached the CLI.
            if (r.state !== 'queued') throw e;
            if (old && prior) old.state = prior;
            this.change(r, 'failed');
            // An early rejection can have no logged turn. Keep its receipt reachable
            // from the inbox so neither end of the handoff stays locked forever.
            this.syncInbox();
            this.s.pushIndex();
            throw e;
        }
        // TurnDispatch uses the reserved id. A redundant write after handoff
        // could make a successful relay look like an early send failure.
        if (r.turn !== turn) {
            r.turn = turn;
            this.s.db.save();
        }
        return turn;
    }
    action(id: string, p: ReceiptAction) {
        const r = this.rows.find(x => x.id === id);
        check(r && actionable(r) && p && typeof p === 'object', tr('flow.unavailable'));
        if (r.kind === 'worker') this.worker(r, p);
        else if (p.action === 'dismiss') this.change(r, 'dismissed');
        else {
            check(p.action === 'resend' && p.confirmed === true, tr('flow.confirmRequired'));
            const th = this.s.thread(r.thread),
                task = r.task ? this.s.tasks.tasks.find(t => t.id === r.task) : undefined;
            check(
                !this.s.active.has(th.id) && (r.kind !== 'report' || task?.coordinator?.thread === th.id),
                tr('flow.unavailable'),
            );
            const text = this.s.db.originalPrompt(th.id, r.turn);
            check(
                typeof text === 'string' && fingerprint(th.id, text) === r.fingerprint,
                tr('flow.noOriginal'),
            );
            const turn = this.send(
                { thread: th.id, task: r.task, source: r.source, kind: r.kind },
                text,
                task?.coordinator?.options ?? th.options,
                r,
            );
            if (task) {
                task.reportTurn = turn;
                delete task.reportError;
                delete task.reportErrorMsg;
                this.s.db.save();
            }
        }
        this.syncInbox();
        this.s.changed();
    }
}
