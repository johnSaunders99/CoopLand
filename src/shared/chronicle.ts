import type { Snapshot } from './types';
import type { TurnRow } from './history';
import { tokenSum } from './ledger';

// 1.5.0 work chronicle, zero tokens: one local day's summary, derived on demand from the turn history and the event
// logs. Nothing is stored, so there is nothing to rebuild or delete; it never goes into any prompt.
export interface Chronicle {
    turns: number;
    completed: number;
    failed: number;
    limit: number;
    tokens: number;
    assignments: number;
    files: number;
    workers: number;
    relays: number;
    longest?: { thread: string; ms: number };
    first?: number;
    last?: number;
}
export function chronicle(s: Pick<Snapshot, 'state' | 'logs'>, rows: TurnRow[], day: number): Chronicle {
    const start = new Date(day).setHours(0, 0, 0, 0),
        next = new Date(start);
    next.setDate(next.getDate() + 1);
    const end = next.getTime(),
        inDay = (at?: number) => at != null && at >= start && at < end;
    const ended = rows.filter(r => inDay(r.endedAt)),
        threads = new Set(rows.map(r => r.thread));
    let longest: Chronicle['longest'],
        first: number | undefined,
        last: number | undefined,
        tokens = 0;
    for (const r of ended) {
        const ms = r.endedAt! - r.startedAt;
        if (!longest || ms > longest.ms) longest = { thread: r.thread, ms };
        tokens += tokenSum(r.counts ?? {}) ?? 0;
    }
    for (const r of rows) {
        if (inDay(r.startedAt)) first = Math.min(first ?? Infinity, r.startedAt);
        if (inDay(r.endedAt)) {
            last = Math.max(last ?? 0, r.endedAt!);
            first = Math.min(first ?? Infinity, Math.max(start, r.startedAt));
        }
    }
    const files = new Set<string>();
    for (const id of threads)
        for (const e of s.logs[id] ?? [])
            if (inDay(e.at) && e.kind === 'tool.started' && e.data?.type === 'fileChange')
                for (const p of e.data.relativePaths ?? e.data.fullPaths ?? []) files.add(p);
    const started = (id: string) => s.logs[id]?.[0]?.at;
    const assignments = new Set(
        s.state.tasks.flatMap(t =>
            t.assignments
                .filter(a =>
                    a.attempts.some(
                        x => x.status === 'completed' && inDay(x.endedAt) && threads.has(x.thread),
                    ),
                )
                .map(a => a.id),
        ),
    );
    return {
        turns: ended.length,
        completed: ended.filter(r => r.status === 'completed').length,
        failed: ended.filter(r => r.status === 'failed').length,
        limit: ended.filter(r => r.status === 'limit').length,
        tokens,
        assignments: assignments.size,
        files: files.size,
        workers: s.state.threads.filter(t => t.delegatedFrom && threads.has(t.id) && inDay(started(t.id)))
            .length,
        relays: s.state.threads.filter(t => t.relayFrom && threads.has(t.id) && inDay(started(t.id))).length,
        ...(longest ? { longest } : {}),
        ...(first != null ? { first } : {}),
        ...(last != null ? { last } : {}),
    };
}
