import { withMarkers } from './log-memory';
import { counted } from './i18n';
import { say } from './i18n';
import { tr, msg, concat, language, text, type Msg, fields } from './i18n';
import { budgetMessage, pauseLabel } from './quota';
import { categories, quietDefaults, type Event, type Snapshot, type Thread } from './types';
export interface WatchOptions {
    effort?: string;
    quietMinutes?: Record<string, number>;
    loopRepeats?: number;
    waitUntil?: number;
}
export const normalizeTarget = (s: string) => s.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
export const compactDeadline = (since: number, minute: number) => since + 15 * minute + 1;
export function watch(rows: Event[], now: number, minute: number, alive: boolean, o: WatchOptions = {}) {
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
        code: activityCode(m),
    });
    let start = rows.length - 1;
    while (start >= 0 && rows[start].kind !== 'turn.started') start--;
    if (start < 0) return state('idle', msg('activity.idle'), 0);
    if (!rows.slice(start).some(e => e.kind === 'turn.ended' && e.turnId === rows[start].turnId)) {
        rows = withMarkers(rows.slice(start), true);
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
    let last = first.at,
        compactingSince: number | undefined,
        signal: Msg | string = msg('provider.waitingForResponse'),
        runningSince = first.at,
        category = 'other',
        loop: ReturnType<typeof state> | undefined;
    for (let i = start + 1; i < rows.length; i++) {
        const e = rows[i],
            d = e.data;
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
        if (e.kind !== 'activity') {
            if (e.at - last >= minute && !approvals.size && !questions.size) runningSince = e.at;
            last = e.at;
        }
        switch (e.kind) {
            case 'activity':
                signal = d.labelMsg ?? d.label;
                if (activityCode(signal) === 'activity.compacting') {
                    if (compactingSince == null) last = compactingSince = e.at;
                } else if (compactingSince != null) {
                    compactingSince = undefined;
                    last = e.at;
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
            case 'turn.ended':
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
    if (typeof signal !== 'string' && signal.code === 'activity.checkpoint')
        return state('running', signal, last);
    if (!alive) return state('failed', msg('watch.unexpectedExitProviderProcessEnded'), last);
    if (compactingSince != null && now < compactDeadline(compactingSince, minute))
        return state('running', signal, compactingSince);
    if (loop) return { ...loop, since: Math.max(loop.since, runningSince) };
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
        return state(
            'stuck',
            target
                ? msg('watch.possiblyStuckTargetHasHadNoOutput', { target: target, minutes: minutes })
                : msg('watch.possiblyStuckQuietForMinutesMin', { minutes: minutes }),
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
    const w = watch(s.logs[t.id] || [], now, s.minuteMs, true, {
        effort: t.options.effort,
        quietMinutes: s.settings.islands.find(i => i.id === t.island)?.quietMinutes,
        loopRepeats: s.settings.loopRepeats,
        waitUntil: s.waits[t.id],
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
    const pending = s.inbox?.find(
        i => i.thread === t.id && i.state === 'open' && (i.kind === 'approval' || i.kind === 'question'),
    );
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
    return {
        ...w,
        ...(w.code === 'activity.compacting' ? { short: tr('compact.short') } : {}),
        label: brief(
            w.state === 'limit' ? pauseLabel(s.quota?.[t.island], now) : say(s.settings.language, w.label),
        ),
    };
}
// Status lines sit in one-line chips, room headers and task cards. The full command stays in the approval card.
export const statusChars = 90;
export function brief(label: string) {
    const chars = Array.from(label.replace(/\s+/g, ' ').trim());
    return chars.length > statusChars ? chars.slice(0, statusChars - 1).join('') + '…' : chars.join('');
}
