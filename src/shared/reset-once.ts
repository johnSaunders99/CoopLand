import { isEndpoint } from './agents';
import { windowRows, agyGroup, type Quota, type QuotaWindow } from './quota';
import { blockers, current, status } from './tasks';
import { pendingDelivery } from './thread-lock';
import { removalPending, type Island, type State, type Thread } from './types';

export const exhaustedWindow = (w: QuotaWindow) => !w.inactive && (w.usedPct >= 100 || !!w.locked);

export const activeRead = (q: Quota) =>
    q.source === 'codex-read' || q.source === 'claude-usage' || q.source === 'agy-usage';

// A live weekly bucket in a different family cannot validate this
// family's five-hour bucket (or vice versa).
export function reliableGroup(q: Quota, group: string, now = Date.now()) {
    if (q.source !== 'agy-usage' || !['gemini', '3p'].includes(group) || q.incompleteGroups?.includes(group))
        return false;
    const rows = windowRows(q, now).filter(w => !w.inactive && w.id.startsWith(group + '-'));
    return rows.length > 0 && rows.every(w => w.current && (w.resetsAt != null || w.usedPct === 0));
}
export function reliableRead(q: Quota, now = Date.now()) {
    if (q.source === 'claude-usage') {
        const rows = windowRows(q, now);
        return q.allowed !== null && rows.some(w => w.id === 'five_hour') && rows.every(w => w.current);
    }
    return (
        !q.error &&
        activeRead(q) &&
        (q.source === 'agy-usage'
            ? ['gemini', '3p'].some(group => reliableGroup(q, group, now))
            : q.allowed !== null)
    );
}

// A passive update may add a restriction but cannot remove one. A partial read
// for a different family also cannot erase a previously exhausted bucket.
export function retainRestrictions(q: Quota, prev?: Quota) {
    if (!prev) return;
    const read = reliableRead(q);
    const missing = [...prev.windows, ...(prev.unconfirmed ?? [])].filter(
        w =>
            exhaustedWindow(w) &&
            !q.windows.some(x => x.id === w.id && (exhaustedWindow(x) || (read && !x.inactive))),
    );
    if (missing.length) q.unconfirmed = missing;
    else delete q.unconfirmed;
    if (!read && prev.rejectedReset) q.rejectedReset = Math.max(q.rejectedReset ?? 0, prev.rejectedReset);
}

// Codex's other limit IDs are not evidence about ordinary usage. agy reports per family.
// For an unknown Claude model keep all restrictions, but never guess a family deadline.
export function applicable(q: Quota, model: string) {
    const family = model.match(/opus|sonnet|haiku/i)?.[0].toLowerCase();
    return [...q.windows, ...(q.unconfirmed ?? [])].filter(w => {
        if (!exhaustedWindow(w)) return false;
        if (q.provider === 'codex') return w.id === 'primary' || w.id === 'secondary';
        if (q.provider === 'acp') return w.id.startsWith(agyGroup(model) + '-');
        const scope = w.id.match(/^seven_day_(opus|sonnet|haiku)$/)?.[1];
        return !scope || !family || family === scope;
    });
}
export function dispatchCheckAt(q: Quota, model: string) {
    const windows = applicable(q, model);
    if (windows.some(w => !w.resetsAt || w.resetsAt <= 0)) return null;
    if (q.provider === 'acp' && (!agyGroup(model) || !windows.length)) return null;
    if (
        q.provider === 'claude' &&
        windows.some(
            w =>
                !['five_hour', 'seven_day'].includes(w.id) &&
                !(/^seven_day_(opus|sonnet|haiku)$/.test(w.id) && /opus|sonnet|haiku/i.test(model)),
        )
    )
        return null;
    const reset = Math.max(q.rejectedReset ?? 0, ...windows.map(w => w.resetsAt!));
    return reset > 0 && Number.isSafeInteger(reset + 60_000) && reset < 8.64e15 - 60_000
        ? reset + 60_000
        : null;
}
// ACP does not expose a reliable signal that a paused conversation may resume.
export function supportsTimedResume(island?: Island) {
    return !!island && !isEndpoint(island) && (island.provider === 'claude' || island.provider === 'codex');
}
export function resetCheckAt(q?: Quota, model = '') {
    return q && (q.provider === 'claude' || q.provider === 'codex') ? dispatchCheckAt(q, model) : null;
}

export function resetTarget(state: State, t: Thread, island?: Island) {
    if (
        !t.assignment ||
        !t.task ||
        t.council ||
        t.relayTo ||
        t.archivedAt ||
        !supportsTimedResume(island) ||
        removalPending(state, t.id) ||
        pendingDelivery(state, t.id)
    )
        return;
    const task = state.tasks.find(x => x.id === t.task);
    if (!task || task.halted || task.phase !== 'active') return;
    const a = task.assignments.find(x => x.id === t.assignment);
    if (
        !a ||
        a.island !== t.island ||
        status(task, a) !== 'paused' ||
        blockers(task, a).length ||
        current(a)?.stopRequested ||
        current(a)?.failure?.progress === 'unknown' ||
        (a.isolate && a.worktree?.state !== 'active')
    )
        return;
    const attempt = current(a)!;
    const turn = attempt.turns.at(-1);
    if (turn && attempt.thread === t.id && t.resumeHold?.turn !== turn) return { task, a, turn };
}
