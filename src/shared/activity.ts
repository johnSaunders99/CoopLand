import { msg, concat, type Msg } from './i18n';
import { current, status } from './tasks';
import { categories, type Event, type Snapshot, type Thread } from './types';

// Display projection only. A journal can still receive background output, model
// reports and final accounting for a different turn after the next start.
const empty: Event[] = [];
// Immutable snapshot arrays are shared across renders and unrelated streams.
// Reuse the view for pose, ledger and image lookup; never cache index state.
type TurnSlice = { thread: string; last?: Event; rows: Event[]; meter: Event[]; end?: Event };
const tails = new WeakMap<Event[], TurnSlice>();
function lastTurn(log: Event[], thread: string) {
    const last = log.at(-1),
        cached = tails.get(log);
    if (cached?.thread === thread && cached.last === last) return cached;
    let first = log.length - 1;
    while (first >= 0 && (log[first].kind !== 'turn.started' || log[first].threadId !== thread)) first--;
    const rows: Event[] = [];
    let meter: Event[] | undefined;
    let end: Event | undefined;
    if (first >= 0) {
        for (let i = first; i < log.length; i++) {
            const e = log[i];
            if (e.threadId !== thread || e.turnId !== log[first].turnId) continue;
            if (end && e.kind !== 'verify') {
                // A final accounting correction belongs to the meter, not the
                // foreground clock (it mustn't wake an old result).
                if (e.kind === 'usage') (meter ??= rows.slice()).push(e);
                continue;
            }
            rows.push(e);
            if (e.kind === 'turn.ended') end = e;
        }
    }
    const currentRows = rows.length === log.length ? log : rows;
    const view = { thread, last, rows: currentRows, meter: meter ?? currentRows, end };
    tails.set(log, view);
    return view;
}

// Older journal entries omit some or all ownership fields. An explicit
// contradiction is never equivalent to a missing field.
export function consistentOwner(
    { kind, data }: Event,
    owner: Pick<Thread, 'task' | 'assignment' | 'island' | 'project'>,
    attempt?: string,
) {
    // Work updates and child messages may legitimately name a different island.
    if (kind !== 'turn.started' && kind !== 'turn.ended' && (kind !== 'message.done' || data.parent))
        return true;
    return (
        (data.task == null || data.task === owner.task) &&
        (data.assignment == null || data.assignment === owner.assignment) &&
        (data.attempt == null || data.attempt === attempt) &&
        (data.island == null || data.island === owner.island) &&
        (data.project == null || data.project === owner.project)
    );
}

export function deskTurn(s: Snapshot, th: Thread) {
    const log = s.logs[th.id] ?? empty;
    const tail = lastTurn(log, th.id);
    const start = tail.rows[0];
    const task = th.task ? s.state.tasks.find(q => q.id === th.task) : undefined;
    const row = th.assignment ? task?.assignments.find(a => a.id === th.assignment) : undefined;
    const attempt = row && current(row);
    const prior =
        !!th.assignment &&
        (!attempt ||
            attempt.thread !== th.id ||
            row?.task !== th.task ||
            row?.island !== th.island ||
            (task?.project != null && task.project !== th.project));
    const expected = attempt?.turns?.at(-1) ?? attempt?.startTurn;
    // An event can precede its index. A genuinely new start isn't an old
    // attempt just because the index still lists the preceding turn.
    const displaced =
        (!!start && !consistentOwner(start, th, attempt?.id)) ||
        (!!attempt &&
            !prior &&
            (!start ||
                (expected !== start.turnId &&
                    (start.at < attempt.startedAt ||
                        row.attempts.some(
                            r =>
                                r.thread === th.id &&
                                (r.startTurn === start.turnId || r.turns?.includes(start.turnId!)),
                        )))));
    const rows = displaced ? empty : tail.rows;
    const end = displaced ? undefined : tail.end;
    const matches =
        !prior &&
        !displaced &&
        !!start?.turnId &&
        (!th.assignment || expected === start.turnId) &&
        (!th.task || !!task) &&
        (th.role !== 'coordinator' ||
            (task?.coordinator?.thread === th.id &&
                task.coordinator.island === th.island &&
                start.seq > (task.coordinator.afterSeq ?? -1)));
    const state = task && row && !prior && (matches || displaced) ? status(task, row) : undefined;
    const verifying =
        (!rows.length || !!end) &&
        (s.verifyingThreads?.includes(th.id) ?? (state === 'verifying' && !!attempt?.verify));
    const preparing = !!(
        (!rows.length || end) &&
        (s.busyThreads?.includes(th.id) || (state === 'running' && displaced))
    );
    const missing = state === 'missing' && !preparing && (!rows.length || !!end);
    const failed = state === 'failed' && !preparing && (!rows.length || end?.data.status === 'completed');
    const code = verifying
        ? 'verify.verifying'
        : preparing
          ? 'work.running'
          : missing
            ? 'arch.missing'
            : failed
              ? 'inbox.failed'
              : undefined;
    // Pre-boundary chat fragments have no start or end. Only a single,
    // unambiguous reply stream can be previewed, never an assignment.
    const fragment =
        !start &&
        !th.task &&
        !th.assignment &&
        !!log[0]?.turnId &&
        log.every(
            e =>
                e.threadId === th.id &&
                e.turnId === log[0].turnId &&
                (e.kind === 'message.done' || e.kind === 'message.delta'),
        );
    const completed =
        matches &&
        end?.data.status === 'completed' &&
        (!th.assignment || state === 'done' || state === 'review');
    return {
        attempt: attempt?.id,
        resultRows: code ? undefined : completed ? rows : fragment ? log : undefined,
        rows: preparing ? empty : rows,
        outcomeAt: !rows.length && !prior ? (attempt?.endedAt ?? attempt?.startedAt) : undefined,
        meter: displaced || preparing ? empty : tail.meter,
        end: preparing ? undefined : end,
        prior,
        matches: matches && !preparing,
        preparing,
        verifying,
        missing,
        code,
    };
}

export class Activity {
    pending = new Map<string, string | Msg>();
    questions = new Map<string, string>();
    tools = new Map<string, any>();
    signal: Msg | string = msg('activity.idle');
    private get compacting() {
        return typeof this.signal !== 'string' && this.signal.code === 'activity.compacting';
    }
    category = 'other';
    apply(kind: Event['kind'], d: Event['data']) {
        switch (kind) {
            case 'turn.started':
                this.pending.clear();
                this.questions.clear();
                this.tools.clear();
                this.signal = msg('provider.waitingForResponse');
                this.category = 'other';
                break;
            case 'activity':
                this.signal = d.labelMsg ?? d.label;
                break;
            case 'compaction':
                this.signal = msg('provider.waitingForResponse');
                break;
            case 'input.requested':
                this.questions.set(d.id, d.questions[0].header || d.questions[0].question);
                break;
            case 'input.resolved':
                this.questions.delete(d.id);
                break;
            case 'approval.requested':
                this.pending.set(d.id, d.titleMsg ?? d.title);
                break;
            case 'approval.resolved':
                this.pending.delete(d.id);
                break;
            case 'tool.started':
                this.tools.set(d.id, d);
                break;
            case 'tool.done':
                this.tools.delete(d.id);
                break;
            case 'message.delta':
                if (!this.compacting) this.signal = msg('activity.replying');
                break;
            case 'reasoning.delta':
                if (!this.compacting) this.signal = msg('activity.thinking');
                break;
            case 'error':
                this.category = d.category;
                break;
            case 'turn.ended':
                this.pending.clear();
                this.questions.clear();
                this.tools.clear();
                this.signal =
                    d.reasonMsg ||
                    d.reason ||
                    (d.status === 'completed'
                        ? msg('chat.done')
                        : d.status === 'interrupted'
                          ? msg('inbox.stopped')
                          : concat(msg('chat.error'), {
                                code:
                                    categories[d.status === 'limit' ? 'limit' : this.category] ??
                                    categories.other,
                            }));
                break;
        }
        if (this.pending.size)
            return concat(msg('activity.awaitingYourApproval'), [...this.pending.values()][0]);
        if (this.questions.size)
            return concat(msg('activity.awaitingYourAnswer'), [...this.questions.values()][0]);
        if (this.compacting) return this.signal;
        const t = [...this.tools.values()].at(-1);
        if (!t) return this.signal;
        const s = String(t.target || t.title);
        switch (t.type) {
            case 'command':
                return /test|jest/i.test(s)
                    ? msg('activity.runningTests')
                    : concat(msg('activity.running'), s.slice(0, 40));
            case 'fileChange':
                return concat(msg('activity.editing'), s);
            case 'read':
                return concat(msg('activity.reading'), s);
            case 'search':
                return msg('activity.searching');
            case 'web':
                return msg('activity.lookingUpInformation');
            default:
                return t.titleMsg ?? t.title;
        }
    }
}
