import { workspaceKey } from '../../shared/tasks';
import type { Event, Snapshot, Thread } from '../../shared/types';

type Turn = {
    last?: number;
    after: boolean;
    off: boolean;
    records: readonly Event[];
    undone: ReadonlySet<number>;
};
const empty: Turn = { after: false, off: false, records: [], undone: new Set() };
export type ChangesIndex = {
    byThread: ReadonlyMap<string, ReadonlyMap<string, Turn>>;
    running: ReadonlySet<string>;
};

// Restore events have no turnId: the receipt names the turn, and "of" identifies
// a restore within that turn. Only mutate a fresh map, never an earlier frame.
function record(turns: Map<string, Turn>, e: Event) {
    const id = e.kind === 'restore' ? e.data.turn : e.turnId;
    if (typeof id !== 'string') return;
    const prev = turns.get(id) ?? empty;
    if (e.kind === 'restore') {
        turns.set(id, {
            ...prev,
            off: false,
            records: [...prev.records, e],
            undone: e.data.of == null ? prev.undone : new Set(prev.undone).add(e.data.of),
        });
    } else {
        turns.set(id, {
            last: e.seq,
            after: prev.after || e.data.phase === 'after',
            off: !prev.records.length && (prev.last == null || prev.off) && e.data.skipped === 'disabled',
            records: prev.records,
            undone: prev.undone,
        });
    }
}

export function indexChanges(logs: Snapshot['logs']): ChangesIndex {
    const byThread = new Map<string, Map<string, Turn>>(),
        running = new Set<string>();
    for (const [id, rows] of Object.entries(logs)) {
        const turns = new Map<string, Turn>();
        let busy = false;
        for (const e of rows) {
            if (e.kind === 'turn.started' || e.kind === 'turn.ended') busy = e.kind === 'turn.started';
            else if (e.kind === 'checkpoint' || e.kind === 'restore') record(turns, e);
        }
        if (busy) running.add(id);
        if (turns.size) byThread.set(id, turns);
    }
    return { byThread, running };
}

// apply() rejects duplicates first. appendLog's folding never removes a
// checkpoint, restore or turn boundary, even when it shortens a log.
export function appendChanges(index: ChangesIndex, e: Event): ChangesIndex {
    const id = e.threadId;
    if (e.kind === 'turn.started' || e.kind === 'turn.ended') {
        const busy = e.kind === 'turn.started';
        if (index.running.has(id) === busy) return index;
        const running = new Set(index.running);
        if (busy) running.add(id);
        else running.delete(id);
        return { ...index, running };
    }
    if (e.kind !== 'checkpoint' && e.kind !== 'restore') return index;
    const turns = new Map(index.byThread.get(id));
    record(turns, e);
    return { ...index, byThread: new Map(index.byThread).set(id, turns) };
}

export function retainChanges(index: ChangesIndex, logs: Snapshot['logs']): ChangesIndex {
    return {
        byThread: new Map([...index.byThread].filter(([id]) => Object.hasOwn(logs, id))),
        running: new Set([...index.running].filter(id => Object.hasOwn(logs, id))),
    };
}

// Resolve membership against the latest state: a delegated worker can change
// workspace when its parent's worktree is removed, without a new log event.
// Reuse the accessor when the resolved inputs are unchanged so a turn boundary
// in another workspace does not invalidate every receipt in this conversation.
type Change = {
    thread: string;
    u: string;
    turn: Turn;
    busy: boolean;
    queued: boolean;
    revision: number | undefined;
};
type ChangeCache = {
    thread: string;
    turns: ReadonlyMap<string, Turn> | undefined;
    busy: boolean;
    queued: boolean;
    revision: number | undefined;
    fn: (u: string) => Change;
};
const changeCache: ChangeCache[] = [];
const changeNeeds = new WeakMap<ReadonlyMap<string, Turn>, { busy: boolean; revision: boolean }>();
function needs(turns: ReadonlyMap<string, Turn> | undefined) {
    if (!turns) return { busy: false, revision: false };
    let value = changeNeeds.get(turns);
    if (!value) {
        let busy = false,
            revision = false;
        for (const turn of turns.values()) {
            if (turn.off) continue;
            if (turn.after) revision = true;
            if (turn.after || turn.records.length > 0) busy = true;
            if (busy && revision) break;
        }
        value = { busy, revision };
        changeNeeds.set(turns, value);
    }
    return value;
}
export function threadChanges(
    {
        state,
        checkpointQueue,
        checkpointRevision,
    }: Pick<Snapshot, 'state' | 'checkpointQueue' | 'checkpointRevision'>,
    t: Thread,
    index: ChangesIndex,
) {
    const turns = index.byThread.get(t.id),
        key = workspaceKey(state, t),
        busy = state.threads.some(x => index.running.has(x.id) && workspaceKey(state, x) === key),
        queued = !!checkpointQueue?.includes(key);
    const required = needs(turns),
        effectiveBusy = required.busy && busy,
        effectiveRevision = required.revision ? checkpointRevision : undefined;
    const cached = changeCache.find(
        entry =>
            entry.thread === t.id &&
            entry.turns === turns &&
            entry.busy === effectiveBusy &&
            entry.queued === queued &&
            entry.revision === effectiveRevision,
    );
    if (cached) return cached.fn;
    const fn = (u: string) => {
        const turn = turns?.get(u) ?? empty;
        // Without an after-point or receipt there are no restore controls.
        // The queue still affects the summary while waiting for the first point.
        return {
            thread: t.id,
            u,
            turn,
            busy: !turn.off && (turn.after || turn.records.length > 0) && effectiveBusy,
            queued: !turn.off && queued,
            revision: !turn.off && turn.after ? effectiveRevision : undefined,
        };
    };
    changeCache.unshift({
        thread: t.id,
        turns,
        busy: effectiveBusy,
        queued,
        revision: effectiveRevision,
        fn,
    });
    if (changeCache.length > 64) changeCache.pop();
    return fn;
}
export type ChangeProps = Change;
