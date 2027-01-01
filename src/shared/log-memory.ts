import { staleNativeWork } from './work-order';
import { keepWorkName } from './work-title';
import { keys, type BootSnapshot, type Event, type Snapshot } from './types';

// Ordinary rows share their thread key and repeat the same six property names.
// Copy a dense sequence of [seq, at, kind, turnId, data] instead. A non-number
// at a record boundary is a whole event (folds, legacy rows, future fields).
// Keep data as structured values: no stringify, second JSON parse or disk cache.
export function packSnapshot({ logs, ...index }: Snapshot): BootSnapshot {
    const journals: BootSnapshot['journals'] = {};
    for (const [id, rows] of Object.entries(logs)) {
        const cells: BootSnapshot['journals'][string] = [];
        for (const e of rows) {
            if (
                e.threadId === id &&
                typeof e.seq === 'number' &&
                typeof e.at === 'number' &&
                typeof e.kind === 'string' &&
                e.data &&
                typeof e.data === 'object' &&
                (typeof e.turnId === 'string' || e.turnId === undefined) &&
                Object.hasOwn(e, 'turnId') &&
                Object.keys(e).length === 6
            )
                cells.push(e.seq, e.at, e.kind, e.turnId, e.data);
            else cells.push(e);
        }
        journals[id] = cells;
    }
    return { ...index, journals };
}

export function unpackSnapshot({ journals, ...index }: BootSnapshot): Snapshot {
    const logs: Snapshot['logs'] = {};
    for (const [threadId, cells] of Object.entries(journals)) {
        const rows: Event[] = [];
        for (let i = 0; i < cells.length;) {
            const first = cells[i++];
            if (typeof first !== 'number') {
                if (!first || typeof first !== 'object') throw Error('Invalid journal entry');
                rows.push(first as Event);
                continue;
            }
            const at = cells[i++],
                kind = cells[i++],
                turnId = cells[i++],
                data = cells[i++];
            if (
                typeof at !== 'number' ||
                typeof kind !== 'string' ||
                (turnId !== undefined && typeof turnId !== 'string') ||
                !data ||
                typeof data !== 'object'
            )
                throw Error('Invalid journal fields');
            rows.push({ seq: first, at, threadId, turnId, kind: kind as Event['kind'], data });
        }
        logs[threadId] = rows;
    }
    return { ...index, logs };
}

const estimateFields = new Set<string>(['scope', 'estimated', 'source', 'reported', ...keys]);
const counts = new Set<string>(keys);
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const thought = -1;
const width = 4;
function plain(e: Event, end: Event) {
    return (
        e.turnId === end.turnId &&
        e.threadId === end.threadId &&
        Number.isSafeInteger(e.seq) &&
        Number.isSafeInteger(e.at) &&
        Object.keys(e).length === 6
    );
}
function estimate(e: Event, end: Event) {
    const d = e.data;
    return (
        e.kind === 'usage' &&
        d.scope === 'live' &&
        d.source === 'estimate' &&
        d.estimated === true &&
        plain(e, end) &&
        Object.keys(d).every(k => estimateFields.has(k) && (!counts.has(k) || count(d[k]))) &&
        (!Object.hasOwn(d, 'reported') ||
            (d.reported &&
                typeof d.reported === 'object' &&
                !Array.isArray(d.reported) &&
                Object.keys(d.reported).every(k => counts.has(k) && count(d.reported[k]))))
    );
}
function sameMeter(a: Event['data'], b: Event['data']) {
    return (
        a.input === b.input &&
        a.cacheRead === b.cacheRead &&
        a.cacheWrite === b.cacheWrite &&
        (a.output == null) === (b.output == null) &&
        (a.reasoning == null) === (b.reasoning == null) &&
        !!a.reported === !!b.reported &&
        (!a.reported || keys.every(k => a.reported[k] === b.reported[k]))
    );
}

// The normalizer emits a full live estimate after EACH text/thought delta.
// Once a turn closes, retain both endpoints and store only varying fields
// between them. Never cross a change of reported counts, a price or any
// other event. Keep the last thought as well (failure/recovery evidence).
function compactEstimates(rows: Event[], start: number, end: Event) {
    let out = start;
    for (let i = start; i < rows.length; i++) {
        const first = rows[i];
        rows[out++] = first;
        if (!estimate(first, end)) continue;
        const thoughts = rows[i + 1]?.kind === 'reasoning.delta';
        const step = thoughts ? 2 : 1;
        let last = i;
        while (last + step < rows.length) {
            if (thoughts) {
                const r = rows[last + 1];
                if (
                    r.kind !== 'reasoning.delta' ||
                    !plain(r, end) ||
                    Object.keys(r.data).length !== 1 ||
                    !count(r.data.count)
                )
                    break;
            }
            const next = rows[last + step];
            if (
                !estimate(next, end) ||
                !sameMeter(first.data, next.data) ||
                next.data.output < rows[last].data.output
            )
                break;
            last += step;
        }
        if (last - i < 3 * step) continue;
        // [seq, at, output, reasoning]; -1 in the last cell tags a count-only
        // thought. Presence of either optional bucket is fixed by the first row.
        const estimateSamples: number[] = [];
        for (let j = i + 1; j <= last - step; j++) {
            const e = rows[j];
            if (e.kind === 'reasoning.delta') estimateSamples.push(e.seq, e.at, e.data.count, thought);
            else estimateSamples.push(e.seq, e.at, e.data.output ?? 0, e.data.reasoning ?? 0);
        }
        rows[out - 1] = { ...first, estimateSamples, foldedCount: estimateSamples.length / width };
        i = last - step;
    }
    rows.length = out;
}

// The ledger and chat need every rate sample, but repeated reports change
// neither the receipt nor the plot. Don't allocate full events on that path.
export function estimateOutputs(e: Event, emit: (at: number, output: number) => void) {
    const a = e.estimateSamples!;
    for (let j = 0; j < a.length; j += width) if (a[j + 3] !== thought) emit(a[j + 1], a[j + 2]);
}

// Sequence-sensitive readers replay one row at a time. No second log is cached.
export function* replayEstimates(rows: Event[], start = 0): Generator<Event> {
    for (let i = start; i < rows.length; i++) {
        const e = rows[i];
        if (!e.estimateSamples) {
            yield e;
            continue;
        }
        const { estimateSamples: a, foldedCount: _, ...first } = e;
        yield first;
        const { threadId, turnId } = e;
        for (let j = 0; j < a.length; j += width) {
            const seq = a[j],
                at = a[j + 1];
            if (a[j + 3] === thought)
                yield { seq, at, threadId, turnId, kind: 'reasoning.delta', data: { count: a[j + 2] } };
            else {
                const data = { ...first.data };
                if (data.output != null) data.output = a[j + 2];
                if (data.reasoning != null) data.reasoning = a[j + 3];
                yield { seq, at, threadId, turnId, kind: 'usage', data };
            }
        }
    }
}

// Only the final event owns the text. Preserve where the card first appeared and
// the heartbeat times needed by an unfinished turn; neither is written to JSONL.
export function appendLog(rows: Event[], event: Event) {
    if (event.kind === 'work.updated') {
        // Keep the first location and last accepted state per launch turn.
        // A stale tail still owns its sequence number, never the result.
        let first = -1,
            accepted = -1;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row.kind !== 'work.updated' || row.turnId !== event.turnId || row.data.id !== event.data.id)
                continue;
            if (first < 0) first = accepted = i;
            else if (staleNativeWork(rows[accepted].data, row.data)) {
                rows.splice(i, 1);
                break;
            } else accepted = i;
        }
        if (accepted > first && !staleNativeWork(rows[accepted].data, event.data)) {
            // Preserve a name learned between the first and last snapshot without changing the journal.
            const data = keepWorkName(rows[accepted].data, event.data);
            if (data !== event.data) event = { ...event, data };
            rows.splice(accepted, 1);
        }
    }
    const msg = event.kind === 'message.done' && event.data.text?.trim();
    const tool = event.kind === 'tool.done' && typeof event.data.output === 'string';
    if ((msg || tool) && event.turnId && event.data.id) {
        const hits: number[] = [];
        let text = '';
        for (let n = rows.length - 1; n >= 0; n--) {
            const e = rows[n];
            if (e.turnId !== event.turnId) continue;
            if (e.kind === 'turn.started') break;
            if (e.data.id !== event.data.id || e.data.parent !== event.data.parent) continue;
            if (e.kind === event.kind) break;
            if (
                e.kind === (msg ? 'message.delta' : 'tool.output') &&
                (!msg || e.data.role === event.data.role)
            )
                hits.push(n);
        }
        hits.reverse();
        text = hits.map(n => rows[n].data.text).join('');
        if (hits.length && (tool ? text === event.data.output : event.data.text.includes(text))) {
            const marks = hits.flatMap(n => [rows[n].seq, rows[n].at]);
            event = { ...event, folded: marks, foldedCount: hits.length };
            let k = 0,
                out = hits[0];
            for (let j = out; j < rows.length; j++) {
                if (j === hits[k]) k++;
                else rows[out++] = rows[j];
            }
            rows.length = out;
        }
    }
    if (event.kind === 'turn.ended') {
        for (let j = rows.length - 1; j >= 0; j--) {
            const e = rows[j];
            if (e.kind === 'turn.started') {
                if (event.turnId && e.turnId === event.turnId && e.threadId === event.threadId)
                    compactEstimates(rows, j + 1, event);
                break;
            }
            if (e.folded && e.folded.length > 2) rows[j] = { ...e, folded: e.folded.slice(0, 2) };
        }
    }
    rows.push(event);
}
// Reconstruct empty ordering markers, never token text. The view and report use
// only the first marker; watch also needs intermediate beats while a turn runs.
export function withMarkers(rows: Event[], heartbeat = false) {
    const extra: Event[] = [];
    for (const e of rows)
        if (e.folded) {
            const a = e.folded;
            for (let n = 0; n < (heartbeat ? a.length : 2); n += 2)
                extra.push({
                    seq: a[n],
                    at: a[n + 1],
                    threadId: e.threadId,
                    turnId: e.turnId,
                    kind: e.kind === 'tool.done' ? 'tool.output' : 'message.delta',
                    data: { id: e.data.id, role: e.data.role, parent: e.data.parent, text: '' },
                });
        }
    if (!extra.length) return rows;
    const order = new Map([...new Set(rows.map(e => e.threadId))].map((id, n) => [id, n]));
    return [...rows, ...extra].sort(
        (a, b) => order.get(a.threadId)! - order.get(b.threadId)! || a.seq - b.seq,
    );
}
export function floatSnapshot(s: Snapshot): Snapshot {
    const logs: Snapshot['logs'] = {};
    for (const [id, rows] of Object.entries(s.logs)) {
        let n = rows.length - 1;
        while (n > 0 && rows[n].kind !== 'turn.started') n--;
        logs[id] = rows.slice(Math.max(0, n));
    }
    return { ...s, removedUsage: undefined, councils: undefined, logs };
}
