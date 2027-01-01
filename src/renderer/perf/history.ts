import { aggregate, forecast, history, turnCost, type TurnRow } from '../../shared/history';
import { language } from '../../shared/i18n';
import { ledger } from '../../shared/ledger';
import { keys, type Event, type Snapshot, type Thread, type Update } from '../../shared/types';
import { apply } from '../snapshot';
import { appendChanges, indexChanges, retainChanges, type ChangesIndex } from './changes';

// apply() replaces each affected log once per batch. The history ledger only consumes
// turn boundaries, models and reported usage (including late corrections).
// Keep its revisions in the same state update, even when React batches events.
export type Frame = {
    snapshot: Snapshot;
    changes: ChangesIndex;
    historyKeys: Record<string, number>;
    lastHistory: Record<string, Event>;
    forecastRevision: number;
};
export function initialFrame(snapshot: Snapshot): Frame {
    return {
        snapshot,
        changes: indexChanges(snapshot.logs),
        historyKeys: {},
        lastHistory: {},
        forecastRevision: 0,
    };
}

// After an official sample, every estimated delta can carry the same reported
// counts. The live estimate still belongs in the log, but does not change a
// receipt or forecast. Never fold finals, prices, missing data or turn changes.
function plainReport(e: Event) {
    const d = e.data;
    return (
        e.kind === 'usage' &&
        d.scope === 'live' &&
        d.estimated &&
        !d.unreported &&
        !d.costEstimated &&
        d.costUsd == null &&
        d.reported &&
        d.reported.costUsd == null
    );
}
function sameReport(prev: Event | undefined, e: Event) {
    return (
        prev &&
        prev.turnId === e.turnId &&
        plainReport(e) &&
        plainReport(prev) &&
        keys.every(k => prev.data.reported[k] === e.data.reported[k])
    );
}

// The chat meter reads neither the rate series nor the activity ledger. During
// an unchanged official sample, only its live estimate moves. Keep one immutable
// prefix, never a cache of all visited chats or a second accounting algorithm.
type Meter = Pick<ReturnType<typeof ledger>, 'total' | 'turns' | 'live' | 'context' | 'ctx'>;
export function createChatMeter() {
    let previous: { rows: Event[]; lang: string; turn: string; meter: Meter } | undefined;
    return (rows: Event[], turn: string): Meter => {
        const lang = language();
        if (previous && previous.lang === lang && previous.turn === turn) {
            const { rows: prefix, meter } = previous;
            if (rows === prefix) return meter;
            if (
                turn &&
                prefix.length &&
                rows.length > prefix.length &&
                prefix.every((e, i) => rows[i] === e)
            ) {
                let live = meter.live;
                let i = prefix.length;
                for (; i < rows.length; i++) {
                    const e = rows[i];
                    if (
                        e.kind === 'message.delta' ||
                        e.kind === 'reasoning.delta' ||
                        e.kind === 'tool.output' ||
                        e.kind === 'activity'
                    )
                        continue;
                    if (e.turnId !== turn || !sameReport(prefix.at(-1), e)) break;
                    live = e.data;
                }
                if (i === rows.length) {
                    previous = { rows, turn, lang, meter: live === meter.live ? meter : { ...meter, live } };
                    return previous.meter;
                }
            }
        }
        const { total, turns, live, context, ctx } = ledger(rows);
        previous = { rows, turn, lang, meter: { total, turns, live, context, ctx } };
        return previous.meter;
    };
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
    // An index can change thread membership, language, islands and removedUsage.
    if ('index' in update) {
        const changes =
            snapshot.logs === frame.snapshot.logs
                ? frame.changes
                : retainChanges(frame.changes, snapshot.logs);
        return {
            snapshot,
            changes,
            historyKeys: {},
            lastHistory: {},
            forecastRevision: frame.forecastRevision + 1,
        };
    }
    if (!('event' in update || 'stream' in update)) return frame;
    let { changes, historyKeys, lastHistory, forecastRevision } = frame;
    const seen = new Map<string, number>();
    for (const e of 'stream' in update ? update.stream : [update.event]) {
        // A snapshot taken while a burst was queued may already include its prefix.
        if ((seen.get(e.threadId) ?? frame.snapshot.logs[e.threadId]?.at(-1)?.seq ?? 0) >= e.seq) continue;
        seen.set(e.threadId, e.seq);
        changes = appendChanges(changes, e);
        if (!affectsHistory(e) || sameReport(lastHistory[e.threadId], e)) continue;
        if (historyKeys === frame.historyKeys) {
            historyKeys = { ...historyKeys };
            lastHistory = { ...lastHistory };
        }
        lastHistory[e.threadId] = e;
        historyKeys[e.threadId] = e.seq;
        forecastRevision += Number(affectsForecast(snapshot.logs[e.threadId], e));
    }
    return { snapshot, changes, historyKeys, lastHistory, forecastRevision };
}

// Switching between islands used to read and rank every eligible thread
// again, even when the completed history was unchanged. Keep only labels,
// local to this composer, using the same invalidation as the old single hint.
export function createChatForecast() {
    const labels = new Map<string, string>();
    let revision: number | undefined, state: Snapshot['state'] | undefined;
    return ({ snapshot, forecastRevision }: Frame, island: string, effort: string, kind: TurnRow['kind']) => {
        if (revision !== forecastRevision || state !== snapshot.state) {
            labels.clear();
            state = snapshot.state;
            revision = forecastRevision;
        }
        const key = JSON.stringify([language(), island, effort, kind]);
        let label = labels.get(key);
        if (label === undefined) {
            label = forecast(snapshot, island, effort, kind);
            if (labels.size >= 32) labels.clear();
            labels.set(key, label);
        }
        return label;
    };
}

export function threadCosts(s: Snapshot, thread: Thread | undefined) {
    // Use the shared ledger and de-duplication, but never visit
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
        money: aggregate(rows),
        costs: new Map(rows.map(r => [r.turn, turnCost(r)])),
    };
}
