import { applyWork, changesWork } from '../shared/work';
import { appendLog } from '../shared/log-memory';
import type { Snapshot, Update } from '../shared/types';
export function apply(s: Snapshot, u: Update, slim = false): Snapshot {
    if ('float' in u || 'navigate' in u || 'clock' in u) return s;
    if ('index' in u) {
        const existing = new Set(u.index.state.threads.map(x => x.id));
        const gone = s.state.threads.filter(t => !existing.has(t.id));
        const logs = gone.length ? { ...s.logs } : s.logs;
        for (const t of gone) delete logs[t.id];
        const work = gone.length ? { ...s.work } : s.work;
        for (const t of gone) if (work) delete work[t.id];
        return { ...s, ...u.index, logs, work };
    }
    const e = u.event,
        rows = s.logs[e.threadId] || [];
    if ((rows.at(-1)?.seq ?? 0) >= e.seq) return s;
    const next = slim === true && e.kind === 'turn.started' ? [] : rows.slice();
    appendLog(next, e);
    return {
        ...s,
        ...(changesWork(e)
            ? { work: { ...s.work, [e.threadId]: applyWork(s.work?.[e.threadId] ?? [], e) } }
            : {}),
        logs: { ...s.logs, [e.threadId]: next },
    };
}
