import { applyWork, changesWork, replayWork } from '../shared/work';
import { appendLog } from '../shared/log-memory';
import type { Snapshot, Update } from '../shared/types';

// While IPC is pending there is no base to apply updates to. Never retain an
// unbounded history of whole indexes, or publish a snapshot missing its tail.
export class BootUpdates {
    private queue: Update[] = [];
    private indexes = 0;
    private events = 0;
    private closed = false;

    push(u: Update) {
        if (this.closed) return false;
        if ('index' in u) {
            if (++this.indexes > 32) return this.discard();
            this.queue.push(u);
        } else if ('stream' in u || 'event' in u) {
            const rows = 'stream' in u ? u.stream : [u.event];
            this.events += rows.length;
            if (this.events > 8192) return this.discard();
            // Copy a long log prefix once per burst. Index updates may remove
            // conversations and are ordering barriers, not interchangeable.
            const tail = this.queue.at(-1);
            if (tail && 'stream' in tail) tail.stream.push(...rows);
            else this.queue.push({ stream: [...rows] });
        }
        return true;
    }
    discard() {
        this.closed = true;
        this.queue.length = 0;
        return false;
    }
    finish(base: Snapshot) {
        if (this.closed) throw Error('Stale boot snapshot');
        try {
            return this.queue.reduce((s, u) => apply(s, u), base);
        } finally {
            this.discard();
        }
    }
}

export function apply(s: Snapshot, u: Update, slim = false): Snapshot {
    if ('float' in u || 'navigate' in u || 'clock' in u) return s;
    if ('index' in u) {
        const existing = new Set(u.index.state.threads.map(x => x.id));
        const gone = s.state.threads.filter(t => !existing.has(t.id));
        const logs = gone.length ? Object.assign({}, s.logs) : s.logs;
        for (const t of gone) delete logs[t.id];
        const work = gone.length && s.work ? Object.assign({}, s.work) : s.work;
        for (const t of gone) if (work) delete work[t.id];
        return { ...s, ...u.index, logs, work };
    }
    let logs = s.logs,
        work = s.work;
    // These events only append. Build their short tails first: pushing into a
    // sliced long log can immediately grow it and copy the entire prefix again.
    const tails: string[] | undefined =
        'stream' in u &&
        u.stream.every(
            e =>
                e.kind === 'message.delta' ||
                e.kind === 'usage' ||
                e.kind === 'reasoning.delta' ||
                e.kind === 'activity' ||
                e.kind === 'tool.output',
        )
            ? []
            : undefined;
    for (const e of 'stream' in u ? u.stream : [u.event]) {
        const id = e.threadId,
            rows = logs[id];
        if ((rows?.at(-1)?.seq ?? 0) >= e.seq) continue;
        // These dictionaries have validated thread IDs as keys. Assign into a
        // fresh object: spread builds a costly new shape on the first large batch.
        if (logs === s.logs) logs = Object.assign({}, s.logs);
        // Clone at most once per affected thread, never mutate the preceding snapshot.
        if (slim === true && e.kind === 'turn.started') logs[id] = [];
        else if (rows === s.logs[id]) {
            logs[id] = tails ? [] : (rows?.slice() ?? []);
            if (rows) tails?.push(id);
        }
        appendLog(logs[id], e);
        if (changesWork(e)) {
            if (work === s.work) {
                // Old snapshots may omit the derived index. Seed it once before
                // the first streamed update, not just for the changed thread.
                work = s.work
                    ? Object.assign({}, s.work)
                    : Object.fromEntries(Object.entries(s.logs).map(([id, log]) => [id, replayWork(log)]));
            }
            work![id] = applyWork(work?.[id] ?? [], e);
        }
    }
    if (tails) for (const id of tails) logs[id] = s.logs[id].concat(logs[id]);
    return logs === s.logs ? s : { ...s, logs, ...(work === s.work ? {} : { work }) };
}
