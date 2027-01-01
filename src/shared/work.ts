import type { Event, Snapshot, Thread } from './types';
import { staleNativeWork } from './work-order';
import { keepWorkName } from './work-title';
import { pose } from './pose';
export interface WorkItem {
    // Task board assignment workers shown in the coordinator's panel: the board's own status label and where to stop it.
    stateLabel?: string;
    taskRef?: { task: string; assignment: string };
    workerStatus?: string;
    workAttempt?: number;
    workerTurn?: string;
    verify?: { status: import('./verify').VerifyStatus; exitCode?: number | null };
    worker?: string;
    island?: string;
    id: string;
    // Display projection only: the original ID when an archived row needs a navigation alias.
    nativeId?: string;
    type: 'command' | 'subagent';
    origin: string;
    turnId: string;
    parent?: string;
    background: boolean;
    title: string;
    status: 'running' | 'completed' | 'failed' | 'stopped' | 'lost' | 'unknown';
    dismissed?: boolean;
    startedAt: number;
    endedAt?: number;
    model?: string;
    effort?: string;
    agentType?: string;
    usage?: { total: number; toolUses?: number };
    activity?: string;
    summary?: string;
    outputTail?: string;
    command?: string;
    controlError?: string;
    exitCode?: number;
}
// Live process figures for a running command; Codex reports them, other providers may not.
export interface WorkProcess {
    id: string;
    osPid: number | null;
    cpu: number | null;
    rssKb: number | null;
}
export function replaceWork(rows: WorkItem[], w: WorkItem) {
    const named = rows.find(i => i.id === w.id);
    if (!named) return [...rows, w];
    // Provider call IDs may restart at each turn (notably ACP). Keep the
    // active launch first for the provider's existing id-only controls.
    let previous = named;
    if (!w.worker && w.type === 'subagent' && named.turnId !== w.turnId) {
        const exact = rows.find(i => i.id === w.id && i.turnId === w.turnId);
        if (!exact) return [w, ...rows];
        previous = exact;
    }
    if (staleNativeWork(previous, w)) return rows;
    const item = keepWorkName(previous, w);
    return rows.map(i => (i === previous ? item : i));
}
export const changesWork = (e: Event) =>
    e.kind === 'work.updated' || (e.kind === 'tool.output' && e.data.workOutput === true);
export function applyWork(rows: WorkItem[], e: Event) {
    if (e.kind === 'work.updated') {
        const w = e.data as WorkItem;
        return replaceWork(rows, !w.turnId && e.turnId ? { ...w, turnId: e.turnId } : w);
    }
    return rows.map(w =>
        w.id === e.data.id && w.turnId === e.turnId
            ? { ...w, outputTail: ((w.outputTail ?? '') + e.data.text).slice(-2000) }
            : w,
    );
}
export function replayWork(events: Event[]) {
    return events
        .filter(changesWork)
        .reduce(applyWork, [] as WorkItem[])
        .filter(visibleWork);
}
export const visibleWork = (w: WorkItem) => w.type === 'subagent' || w.background;
export const runningWork = (w: WorkItem) => visibleWork(w) && w.status === 'running';
export function workCounts(items: WorkItem[]) {
    let agents = 0,
        commands = 0;
    for (const w of items)
        if (runningWork(w)) {
            if (w.type === 'subagent') agents++;
            else commands++;
        }
    return { agents, commands, n: agents + commands };
}
export function workers(s: Snapshot, t: Thread, now: number) {
    const rows = s.logs[t.id] ?? [],
        work = s.work?.[t.id] ?? replayWork(rows),
        main = pose(s, t, now, s.islandFirstSeen?.[t.island] ?? 0);
    return {
        main: { ...main, action: main.anim },
        agents: work
            .filter(w => w.type === 'subagent' && w.status === 'running')
            .map(w => ({
                ...w,
                action: /bash|powershell|command|test/i.test(w.activity ?? '')
                    ? 'test'
                    : /edit|write|patch|fileChange/i.test(w.activity ?? '')
                      ? 'type'
                      : 'think',
            })),
        commands: work.filter(w => w.type === 'command' && runningWork(w)),
        departures: work.filter(w => visibleWork(w) && w.endedAt != null),
    };
}
