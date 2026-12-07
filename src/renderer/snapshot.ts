import type {Snapshot,Update} from '../shared/types';
export function apply(s: Snapshot, u: Update): Snapshot {
    if('float' in u||'navigate' in u||'clock' in u)return s;
    if ('index' in u)
        return { ...s, ...u.index };
    const e = u.event, rows = s.logs[e.threadId] || [];
    if ((rows.at(-1)?.seq ?? 0) >= e.seq)
        return s;
    return { ...s, logs: { ...s.logs, [e.threadId]: [...rows, e] } };
}
