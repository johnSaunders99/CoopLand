import { replayEstimates, withMarkers } from './log-memory';
import { deskTurn } from './activity';
import { counted } from './i18n';
import { say } from './i18n';
import { t as translate, tr, msg, concat, text, type Msg } from './i18n';
import { budgetMessage, pauseLabel } from './quota';
import { categories, quietDefaults, type Event, type Snapshot, type Thread } from './types';
import { threadWork } from './work-state';
import { replayWork, workCounts, type WorkItem } from './work';
export interface WatchOptions {
    contactAt?: number;
    work?: WorkItem[];
    effort?: string;
    quietMinutes?: Record<string, number>;
    loopRepeats?: number;
    waitUntil?: number;
}
export const normalizeTarget = (s: string) => s.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
export const compactDeadline = (since: number, minute: number) => since + 15 * minute + 1;
// Snapshots replace an earlier value. Repeating a status, accounting sample or tool
// preview is evidence of contact, not another unit of work.
function turnProgress() {
    const peaks = new Map<string, number>();
    const snapshots = new Map<string, string>();
    const increased = (key: string, n: number) => {
        if (!Number.isFinite(n) || n <= (peaks.get(key) ?? 0)) return false;
        peaks.set(key, n);
        return true;
    };
    return ({ kind, data: d }: Event) => {
        switch (kind) {
            case 'approval.requested':
            case 'input.requested':
            case 'compaction':
                return true;
            case 'message.delta':
            case 'tool.output':
                return typeof d.text === 'string' && !!d.text.trim();
            case 'reasoning.delta':
                return d.count > 0 || !!d.text?.trim();
            case 'usage': {
                const output = increased('output', d.output);
                return increased('reasoning', d.reasoning) || output;
            }
            case 'context':
                return increased('context', d.used);
            case 'tool.updated':
            case 'message.done':
            case 'plan': {
                if (d.role === 'user') return false;
                const value = d.output || d.preview || d.todos || d.text || d.plan;
                if (!value || (typeof value === 'string' && !value.trim())) return false;
                const key = kind + ':' + d.id,
                    next = JSON.stringify(value);
                if (snapshots.get(key) === next) return false;
                snapshots.set(key, next);
                return true;
            }
            case 'tool.started':
            case 'tool.done':
            case 'work.updated':
                // log-memory retains only the first and latest work rows. Count
                // lifecycle edges, not refreshed running rows with a new timestamp.
                return (
                    !!d.id &&
                    increased(kind + ':' + d.id, kind === 'work.updated' && d.status !== 'running' ? 2 : 1)
                );
            default:
                return false;
        }
    };
}
export function watch(rows: Event[], now: number, minute: number, alive: boolean, o: WatchOptions = {}) {
    let lastContactAt = 0,
        lastProgressAt = 0,
        progressSeq = 0;
    const activityCode = (value: string | Msg): string | undefined =>
        typeof value === 'string'
            ? undefined
            : value.code === 'message.concat' && typeof value.args?.first === 'object'
              ? activityCode(value.args.first)
              : value.code;
    const state = (state: string, m: string | Msg, since: number, signature = '') => ({
        state,
        label: m,
        since,
        signature,
        lastContactAt,
        lastProgressAt,
        progressSeq,
        code: activityCode(m),
    });
    let start = rows.length - 1;
    while (start >= 0 && rows[start].kind !== 'turn.started') start--;
    if (start < 0) return state('idle', msg('activity.idle'), 0);
    let markers: Set<number> | undefined;
    const turnRows = rows.slice(start);
    if (!turnRows.some(e => e.kind === 'turn.ended' && e.turnId === rows[start].turnId)) {
        rows = withMarkers(turnRows, true);
        // Folded text deltas have empty synthetic markers. They are not empty
        // heartbeat frames: the final message/tool row owns their actual text.
        if (rows !== turnRows) {
            markers = new Set();
            for (const e of turnRows)
                if (e.folded) for (let i = 0; i < e.folded.length; i += 2) markers.add(e.folded[i]);
        }
        start = 0;
    }
    const first = rows[start],
        approvals = new Map<string, Event>(),
        questions = new Map<string, Event>();
    const tools = new Map<
            string,
            {
                type: string;
                target: string;
                output: string;
            }
        >(),
        counts = new Map<string, number>();
    const progress = turnProgress();
    lastContactAt = Math.max(first.at, o.contactAt ?? 0);
    lastProgressAt = first.at;
    progressSeq = first.seq;
    let compactingSince: number | undefined,
        signal: Msg | string = msg('provider.waitingForResponse'),
        runningSince = first.at,
        category = 'other',
        loop: ReturnType<typeof state> | undefined;
    for (const e of replayEstimates(rows, start + 1)) {
        const d = e.data;
        // rateLimit is account news, not this turn's progress: Codex sends it to every conversation on the island
        // whenever any of them uses quota, so it must not keep a stalled turn from counting as stuck.
        if (
            e.turnId !== first.turnId ||
            e.kind === 'call' ||
            e.kind === 'checkpoint' ||
            e.kind === 'restore' ||
            e.kind === 'rateLimit'
        )
            continue;
        lastContactAt = Math.max(lastContactAt, e.at);
        const edge = e.kind === 'work.updated' && d.status === 'running' ? d.workProgress : undefined;
        if (
            edge
                ? edge.seq > progressSeq
                : markers?.has(e.seq) ||
                  progress(e) ||
                  (e.kind === 'approval.resolved' && approvals.has(d.id)) ||
                  (e.kind === 'input.resolved' && questions.has(d.id)) ||
                  (e.kind === 'activity' &&
                      d.labelMsg?.code === 'activity.compacting' &&
                      compactingSince == null)
        ) {
            const at = edge?.at ?? e.at;
            if (at - lastProgressAt >= minute && !approvals.size && !questions.size) runningSince = at;
            lastProgressAt = at;
            progressSeq = edge?.seq ?? e.seq;
        }
        switch (e.kind) {
            case 'activity':
                signal = d.labelMsg ?? d.label;
                if (activityCode(signal) === 'activity.compacting') {
                    compactingSince ??= e.at;
                }
                break;
            case 'compaction':
                compactingSince = undefined;
                signal = msg('provider.waitingForResponse');
                break;
            case 'error':
                category = d.category;
                break;
            case 'approval.requested':
                approvals.set(d.id, e);
                break;
            case 'input.requested':
                questions.set(d.id, e);
                break;
            case 'approval.resolved':
                if (approvals.delete(d.id) && !approvals.size && !questions.size) runningSince = e.at;
                break;
            case 'input.resolved':
                if (questions.delete(d.id) && !approvals.size && !questions.size) runningSince = e.at;
                break;
            case 'tool.started':
                tools.set(d.id, { type: d.type, target: d.target || d.title || '', output: '' });
                break;
            case 'tool.output': {
                const t = tools.get(d.id);
                if (t) t.output = (t.output + d.text).slice(-2000);
                break;
            }
            case 'tool.done': {
                const t = tools.get(d.id);
                tools.delete(d.id);
                const type = d.type || t?.type,
                    target = d.target || t?.target || d.title || '';
                if (d.status === 'failed' || (typeof d.exitCode === 'number' && d.exitCode !== 0)) {
                    const sig = JSON.stringify([
                        type,
                        normalizeTarget(target || 'tool'),
                        normalizeTarget(String(d.output ?? t?.output ?? '').slice(-2000)),
                    ]);
                    const n = (counts.get(sig) || 0) + 1;
                    counts.set(sig, n);
                    if (n >= (o.loopRepeats ?? 3))
                        loop = state(
                            'loop',
                            counted('watch.loopFailures', n, { target: target || msg('checkpoint.tool') }),
                            loop?.signature === sig ? loop.since : e.at,
                            sig,
                        );
                }
                break;
            }
            case 'turn.ended': {
                const n = workCounts(o.work ?? replayWork(rows)).n;
                if (d.status === 'completed' && n)
                    return state('running', msg('watch.background', { n }), e.at);
                return d.status === 'completed'
                    ? state('done', msg('chat.done'), e.at)
                    : d.status === 'limit'
                      ? state('limit', msg('relay.quotaExhausted'), e.at)
                      : d.status === 'failed'
                        ? state(
                              'failed',
                              concat(msg('watch.unexpectedExit'), {
                                  code:
                                      category === 'crash'
                                          ? 'watch.processCrashed'
                                          : categories[category] || categories.other,
                              }),
                              e.at,
                          )
                        : state(
                              'stopped',
                              d.reason === 'budget'
                                  ? budgetMessage(d.budget)
                                  : (d.reasonMsg ?? msg('inbox.stopped')),
                              e.at,
                          );
            }
        }
    }
    const a = approvals.values().next().value,
        q = questions.values().next().value;
    if (a)
        return state(
            'approval',
            concat(msg('activity.awaitingYourApproval'), a.data.titleMsg ?? a.data.title),
            a.at,
        );
    if (q)
        return state(
            'question',
            concat(
                msg('activity.awaitingYourAnswer'),
                q.data.questions[0].header || q.data.questions[0].question,
            ),
            q.at,
        );
    const last = lastProgressAt;
    if (!alive) return state('failed', msg('watch.unexpectedExitProviderProcessEnded'), last);
    if (compactingSince != null && now < compactDeadline(compactingSince, minute))
        return state('running', signal, compactingSince);
    if (loop) return state('loop', loop.label, Math.max(loop.since, runningSince), loop.signature);
    const minutes = Math.floor((now - last) / minute),
        threshold =
            (o.quietMinutes || (quietDefaults as Record<string, number>))[o.effort || 'high'] ??
            o.quietMinutes?.high ??
            8;
    const starting = activityCode(signal) === 'dsh.starting';
    if (starting && now - last < 120000) return state('running', signal, last);
    const due = Math.max(last + threshold * minute, o.waitUntil || 0, starting ? last + 120000 : 0);
    const tool = [...tools.values()].at(-1);
    if (now >= due) {
        const target =
            tool && (tool.target ? Array.from(tool.target).slice(0, 40).join('') : msg('checkpoint.tool'));
        const label = target
            ? msg('watch.possiblyStuckTargetHasHadNoOutput', { target: target, minutes: minutes })
            : msg('watch.possiblyStuckQuietForMinutesMin', { minutes: minutes });
        return state(
            'stuck',
            lastContactAt > last && now - lastContactAt < minute
                ? concat(label, msg('watch.contactOnly'))
                : label,
            due,
        );
    }
    if (minutes >= 1)
        return state(
            'quiet',
            tool
                ? msg('watch.value1RunningNoOutputForMinutesMin', { value1: tool.target, minutes: minutes })
                : msg('watch.thinkingQuietForMinutesMin', { minutes: minutes }),
            Math.max(last + minute, (o.waitUntil || 0) - threshold * minute),
        );
    return state('running', signal, runningSince);
}
export function threadWatch(s: Snapshot, t: Thread, now: number) {
    const { rows, code, end, prior, attempt } = deskTurn(s, t);
    const log = s.logs[t.id];
    const w = watch(rows, now, s.minuteMs, true, {
        effort: t.options.effort,
        quietMinutes: s.settings.islands.find(i => i.id === t.island)?.quietMinutes,
        loopRepeats: s.settings.loopRepeats,
        waitUntil: s.waits[t.id],
        work:
            (s.work?.[t.id] && threadWork(s, t)) ??
            (log && log !== rows && end?.data.status === 'completed' ? replayWork(log) : undefined),
        contactAt: s.lastContact?.[t.id],
    });
    if (t.relayTo) {
        const dest = s.state.threads.find(x => x.id === t.relayTo);
        const island = s.settings.islands.find(i => i.id === dest?.island);
        return {
            ...w,
            state: 'relayed',
            label: tr('watch.relayedToValue1', { value1: island?.name ?? tr('watch.anotherIsland') }),
        };
    }
    const pending = pendingRequest(s.inbox, prior ? t.id : t, attempt);
    if (pending)
        return {
            ...w,
            state: pending.kind,
            // The header chip: the state alone; the row, the status line and the card carry the detail.
            short: tr(
                pending.kind === 'approval' ? 'activity.awaitingYourApproval' : 'activity.awaitingYourAnswer',
            ).replace(/[\s:\uFF1A]+$/u, ''),
            label: brief(
                tr(
                    pending.kind === 'approval'
                        ? 'activity.awaitingYourApproval'
                        : 'activity.awaitingYourAnswer',
                ) + text(s.settings.language, pending, 'detail'),
            ),
        };
    // A reservation has no journal yet. It supersedes the preceding outcome,
    // never an actionable request (including one from a background worker).
    if (code && w.state !== 'approval' && w.state !== 'question')
        return {
            ...w,
            code,
            short: undefined,
            state: code === 'arch.missing' ? 'missing' : code === 'inbox.failed' ? 'failed' : 'running',
            label: translate(s.settings.language, code),
        };
    return {
        ...w,
        ...(w.code === 'activity.compacting' ? { short: tr('compact.short') } : {}),
        label: brief(
            w.state === 'limit' ? pauseLabel(s.quota?.[t.island], now) : say(s.settings.language, w.label),
        ),
    };
}
// Locks and the monitor still use all open requests. Bound displays reject
// explicit owner conflicts but allow untagged cross-turn background requests.
export function pendingRequest(
    inbox: Snapshot['inbox'] | undefined,
    thread: string | Thread,
    attempt?: string,
) {
    const id = typeof thread === 'string' ? thread : thread.id;
    const find = (kind: 'approval' | 'question') =>
        inbox?.find(
            i =>
                i.thread === id &&
                i.state === 'open' &&
                i.kind === kind &&
                (typeof thread === 'string' ||
                    ((!i.task || i.task === thread.task) &&
                        (!i.assignment || i.assignment === thread.assignment) &&
                        (!i.attempt || i.attempt === attempt))),
        );
    return find('approval') ?? find('question');
}
// Status lines sit in one-line chips, room headers and task cards. The full command stays in the approval card.
export const statusChars = 90;
export function brief(label: string) {
    const chars = Array.from(label.replace(/\s+/g, ' ').trim());
    return chars.length > statusChars ? chars.slice(0, statusChars - 1).join('') + '…' : chars.join('');
}
