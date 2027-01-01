import type { Event, Snapshot } from './types';
import { replayEstimates } from './log-memory';
import type { Attempt } from './tasks';

export type Span = { start: number; end: number }; // Infinity denotes an interval still running.
export type ToolSpan = Span & { key: string; parent?: string; data: Event['data']; row: number };
type Call = { at: number; parent?: string };
type Turn = Span & { thread: string; id: string; status: string };
export function stackTools(tools: ToolSpan[]) {
    const ends: number[] = [];
    for (const tool of tools.sort((a, b) => a.start - b.start)) {
        let row = ends.findIndex(end => end <= tool.start);
        if (row < 0) row = ends.length;
        tool.row = row;
        ends[row] = tool.end;
    }
    return ends.length;
}
export function timelineDetail(
    logs: Snapshot['logs'],
    runs: Pick<Attempt, 'thread' | 'turns'>[],
    acpThreads: ReadonlySet<string>,
) {
    const turns: Turn[] = [],
        calls: Call[] = [],
        pauses: Span[] = [],
        approvals: Span[] = [],
        tools: ToolSpan[] = [];
    const wanted = new Map<string, Set<string>>();
    for (const run of runs) {
        const ids = wanted.get(run.thread) ?? new Set<string>();
        for (const id of run.turns) ids.add(id);
        wanted.set(run.thread, ids);
    }
    for (const [thread, ids] of wanted) {
        const grouped = new Map<string, Event[]>();
        for (const e of logs[thread] ?? [])
            if (e.turnId && ids.has(e.turnId)) {
                const list = grouped.get(e.turnId);
                if (list) list.push(e);
                else grouped.set(e.turnId, [e]);
            }
        for (const [id, events] of grouped) {
            const start = events.find(e => e.kind === 'turn.started');
            if (!start) continue;
            const ended = events.find(e => e.kind === 'turn.ended'),
                end = ended?.at ?? Infinity;
            turns.push({ id, thread, start: start.at, end, status: ended?.data.status ?? 'running' });
            const fallback = !acpThreads.has(thread) && !events.some(e => e.kind === 'call');
            const pending = new Map<string, Span>(),
                running = new Map<string, ToolSpan>();
            const key = (id: string) => JSON.stringify([thread, start.turnId, id]);
            let previous = start.at;
            for (const e of replayEstimates(events)) {
                if (e.seq < start.seq) continue;
                if (e.at - previous >= 15000) pauses.push({ start: previous, end: e.at });
                previous = e.at;
                const d = e.data,
                    parent = d.parent ? key(d.parent) : undefined;
                if (e.kind === 'call' || (fallback && e.kind === 'context')) calls.push({ at: e.at, parent });
                if (e.kind === 'tool.started') {
                    const item = { key: key(d.id), parent, data: d, start: e.at, end, row: 0 };
                    running.set(d.id, item);
                    tools.push(item);
                }
                if (e.kind === 'tool.done') {
                    const item = running.get(d.id);
                    if (item) item.end = e.at;
                    running.delete(d.id);
                }
                if (e.kind === 'approval.requested') {
                    const span = { start: e.at, end };
                    pending.set(d.id, span);
                    approvals.push(span);
                }
                if (e.kind === 'approval.resolved') {
                    const span = pending.get(d.id);
                    if (span) span.end = e.at;
                    pending.delete(d.id);
                }
                if (e.kind === 'turn.ended') break;
            }
        }
    }
    const tracks = new Map<string, ToolSpan[]>(),
        marks = new Map<string, number[]>();
    for (const tool of tools) {
        const owner = tool.parent ?? '';
        if (!tracks.has(owner)) tracks.set(owner, []);
        tracks.get(owner)!.push(tool);
    }
    // Runs may come from different threads in registration order, not wall-clock order.
    for (const c of calls.sort((a, b) => a.at - b.at)) {
        const owner = c.parent ?? '';
        if (!marks.has(owner)) marks.set(owner, []);
        marks.get(owner)!.push(c.at);
    }
    const track = (id: string) => {
        const list = tracks.get(id) ?? [];
        return { tools: list, rows: Math.max(1, stackTools(list)), calls: marks.get(id) ?? [] };
    };
    return {
        turns: turns.sort((a, b) => a.start - b.start),
        pauses: pauses.sort((a, b) => a.start - b.start),
        approvals: approvals.sort((a, b) => a.start - b.start),
        main: track(''),
        agents: tools
            .filter(t => t.data.type === 'agent')
            .sort((a, b) => a.start - b.start)
            .map(t => ({ key: t.key, name: String(t.data.target), ...track(t.key) })),
    };
}
export function mergeMarks(times: number[], view: Span, width: number) {
    const columns = new Map<number, number>();
    for (const t of times)
        if (t >= view.start && t <= view.end) {
            const x = Math.min(width - 1, Math.floor((width * (t - view.start)) / (view.end - view.start)));
            columns.set(x, (columns.get(x) ?? 0) + 1);
        }
    return [...columns].map(([x, n]) => ({ x, n }));
}
export function viewport(full: Span, width: number, start: number, length: number): Span {
    const duration = full.end - full.start;
    const span = Math.min(duration, Math.max((width * 1000) / 40, length));
    const left = Math.max(full.start, Math.min(full.end - span, start));
    return { start: left, end: left + span };
}
