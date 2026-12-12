import type { Event, Snapshot } from './types';
// Only the final event owns the text. Preserve where the card first appeared and
// the heartbeat times needed by an unfinished turn; neither is written to JSONL.
export function appendLog(rows: Event[], event: Event) {
    if (event.kind === 'work.updated') {
        let first = false;
        for (let i = 0; i < rows.length; i++)
            if (rows[i].kind === 'work.updated' && rows[i].data.id === event.data.id) {
                if (first) {
                    rows.splice(i, 1);
                    break;
                }
                first = true;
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
    rows.push(event);
    if (event.kind === 'turn.ended') {
        for (let j = rows.length - 2; j >= 0; j--) {
            const e = rows[j];
            if (e.kind === 'turn.started') break;
            if (e.folded && e.folded.length > 2) rows[j] = { ...e, folded: e.folded.slice(0, 2) };
        }
    }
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
    return { ...s, removedUsage: undefined, logs };
}
