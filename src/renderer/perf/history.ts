import { aggregate, history, turnCost } from '../../shared/history';
import type { Event, Snapshot, Thread, Update } from '../../shared/types';
import { apply } from '../snapshot';
import { appendChanges, indexChanges, retainChanges, type ChangesIndex } from './changes';

// apply() replaces the log on every delta. The history ledger only consumes
// turn boundaries, models and reported usage (including late corrections).
// Keep its revisions in the same state update, even when React batches events.
export type Frame = {
    snapshot: Snapshot;
    changes: ChangesIndex;
    historyKeys: Record<string, number>;
    forecastRevision: number;
};
export function initialFrame(snapshot: Snapshot): Frame {
    return { snapshot, changes: indexChanges(snapshot.logs), historyKeys: {}, forecastRevision: 0 };
}
function affectsHistory(e: Event) {
    if (e.kind !== 'usage') return e.kind === 'turn.started' || e.kind === 'turn.ended' || e.kind === 'model';
    const d = e.data;
    return !d.estimated || !!d.reported || !!d.unreported || d.costUsd != null;
}

// prediction() only ranks completed rows. A final or revised usage can still
// arrive *after* turn.ended (e.g. background work), including for an older turn.
function affectsForecast(rows: Event[], e: Event) {
    if (e.kind !== 'usage') return e.kind === 'turn.ended';
    for (let i = rows.length - 2; i >= 0; i--) {
        const row = rows[i];
        if (row.turnId !== e.turnId) continue;
        if (row.kind === 'turn.ended') return true;
        if (row.kind === 'turn.started') return false;
    }
    return false;
}

export function advance(frame: Frame, update: Update): Frame {
    const snapshot = apply(frame.snapshot, update);
    if (snapshot === frame.snapshot) return frame;
    // An index can change thread membership, language, islands, prices and removedUsage.
    if ('index' in update) {
        const changes =
            snapshot.logs === frame.snapshot.logs
                ? frame.changes
                : retainChanges(frame.changes, snapshot.logs);
        return { snapshot, changes, historyKeys: {}, forecastRevision: frame.forecastRevision + 1 };
    }
    if (!('event' in update)) return frame;
    const e = update.event,
        changes = appendChanges(frame.changes, e);
    if (!affectsHistory(e)) return { ...frame, snapshot, changes };
    return {
        snapshot,
        changes,
        historyKeys: { ...frame.historyKeys, [e.threadId]: e.seq },
        forecastRevision: frame.forecastRevision + Number(affectsForecast(snapshot.logs[e.threadId], e)),
    };
}

export function threadCosts(s: Snapshot, thread: Thread | undefined) {
    const prices = s.settings.prices ?? [];
    // Keep the shared ledger, de-duplication and price rules, but never visit
    // a different thread's log to draw the current thread's receipts.
    const rows = thread
        ? history({
              state: { ...s.state, threads: [thread] },
              settings: s.settings,
              logs: s.logs,
              removedUsage: s.removedUsage?.filter(r => r.thread === thread.id),
          })
        : [];
    return {
        money: aggregate(rows, prices),
        costNotReported: new Set(rows.filter(r => r.cliCostUsd == null && !r.counts).map(r => r.turn)),
        costs: new Map(rows.map(r => [r.turn, turnCost(r, prices)])),
    };
}
