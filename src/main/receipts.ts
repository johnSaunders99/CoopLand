import { createHash, randomUUID } from 'node:crypto';
import { actionable, type Receipt, type ReceiptAction } from '../shared/flow';
import { tr, msg, fields } from '../shared/i18n';
import type { Options, Thread, WorkerReport } from '../shared/types';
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
            if (r.state === 'notSent' || r.state === 'uncertain')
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
                    ...fields('detail', msg(r.state === 'notSent' ? 'flow.notSent' : 'flow.uncertain')),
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
    // The CLI accepted the turn: those reports reached the parent and leave its queue.
    delivered(t: Thread, rows: Receipt[]) {
        const done = rows.filter(r => r.state === 'queued' || r.state === 'sending');
        if (!done.length) return;
        for (const r of done) {
            r.state = 'accepted';
            r.updatedAt = Date.now();
        }
        const ids = new Set(done.map(r => r.id));
        t.workerReports = t.workerReports?.filter(
            x => typeof x === 'string' || !x.receipt || !ids.has(x.receipt),
        );
        this.s.db.save();
        this.s.pushIndex();
    }
    // A coordinator tool returned the reply itself, so an open delivery for it no longer needs you.
    read(ids: string[]) {
        let n = 0;
        for (const r of this.rows)
            if (ids.includes(r.id) && !['accepted', 'resent', 'dismissed'].includes(r.state)) {
                r.state = 'accepted';
                r.updatedAt = Date.now();
                n++;
            }
        if (n) this.syncInbox();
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
        const prior = r.state;
        for (const x of linked) if (typeof x !== 'string') delete x.receipt;
        this.change(r, 'resent');
        if (!linked.length || this.s.active.has(th.id)) return;
        try {
            this.s.send(th.id, '', th.options, 'worker');
        } catch (e) {
            for (const x of linked) if (typeof x !== 'string') x.receipt = r.id;
            this.change(r, prior);
            throw e;
        }
    }
    change(r: Receipt, state: Receipt['state']) {
        r.state = state;
        r.updatedAt = Date.now();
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
            if (old && prior) old.state = prior;
            this.change(r, 'failed');
            throw e;
        }
        r.turn = turn;
        this.s.db.save();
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
            }
        }
        this.syncInbox();
        this.s.db.save();
        this.s.changed();
    }
}
