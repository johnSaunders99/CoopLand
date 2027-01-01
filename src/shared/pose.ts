import { t } from './i18n';
import { duration } from './i18n/format';
import { resetAt, quotaForIsland, quotaForModel, quotaRoute, reservationQuota } from './quota';
import { plainModel } from './model-name';
import { compactDeadline, threadWatch } from './watch';
import { categories, type Snapshot, type Thread, type Event } from './types';
export type Anim = 'idle' | 'wave' | 'test' | 'type' | 'think' | 'sleep' | 'confused' | 'cheer';
// 1.5.0: a cosmetic idle habit (renderer/islands/habits.ts). It never carries a sign or changes rank.
// The last eight need a habit sheet (characters/<key>_habit.png); without one their weight is zero.
export type Habit =
    | 'tea'
    | 'read'
    | 'stretch'
    | 'walk'
    | 'think'
    | 'wave'
    | 'hop'
    | 'look'
    | 'fish'
    | 'water'
    | 'music'
    | 'stargaze'
    | 'snack'
    | 'sweep'
    | 'garden'
    | 'snowball';
export type Flair = { habit: Habit; start: number; end: number };
export type Pose = {
    anim: Anim;
    sign: string;
    rank: number;
    label: string;
    next: number;
    at: number;
    thread?: Thread;
    hint?: 'dsh.auth';
    flair?: Flair;
};
export type LongTurn = { key: string; thread: string; ms: number };
const empty: Event[] = [];
function summarize(rows: Event[]) {
    let busy = false,
        start: Event | undefined,
        model = '',
        category = 'other',
        activityAt = 0;
    const cards: LongTurn[] = [],
        commands = new Map<string, number>();
    for (const e of rows) {
        if (e.kind === 'turn.ended' && e.turnId === start?.turnId) busy = false;
        if (e.kind === 'turn.started') {
            busy = true;
            start = e;
            commands.clear();
            model = '';
            category = 'other';
        }
        if (e.kind === 'model' && e.data.name) model = plainModel(e.data.name) ?? '';
        if (e.turnId !== start?.turnId) continue;
        if (!['activity', 'checkpoint', 'restore'].includes(e.kind)) activityAt = e.at;
        if (e.kind === 'tool.started' && e.data.type === 'command') commands.set(e.data.id, e.at);
        if (e.kind === 'error') category = e.data.category;
        if (e.kind === 'tool.done') commands.delete(e.data.id);
        if (e.kind === 'turn.ended' && start && e.data.status === 'completed' && e.at - start.at > 600000)
            cards.push({ key: e.threadId + ':' + e.seq, thread: e.threadId, ms: e.at - start.at });
    }
    return { busy, cards, category, command: [...commands.values()].at(-1), activityAt, model };
}
const summaries = new WeakMap<Event[], { seq: number; info: ReturnType<typeof summarize> }>();
export function summary(rows: Event[]) {
    const seq = rows.at(-1)?.seq ?? 0;
    let entry = summaries.get(rows);
    if (entry?.seq !== seq) {
        entry = { seq, info: summarize(rows) };
        summaries.set(rows, entry);
    }
    return entry.info;
}

export function pose(
    s: Snapshot,
    th: Thread | undefined,
    now: number,
    idleSince: number,
    missing = false,
): Pose {
    const rows = th ? (s.logs[th.id] ?? empty) : empty,
        info = summary(rows),
        lang = s.settings.language;
    const at = rows.at(-1)?.at ?? idleSince,
        w = th ? threadWatch(s, th, now) : undefined;
    let next = Infinity;
    const due = (ts: number) => {
        if (ts > now) next = Math.min(next, ts);
    };
    const result = (
        rank: number,
        anim: Anim,
        sign = '',
        label = w?.label ?? t(lang, 'activity.idle'),
    ): Pose => ({
        rank,
        anim,
        sign,
        label:
            th?.options.permission === 'full' &&
            s.settings.islands.find(i => i.id === th.island)?.provider === 'acp'
                ? t(lang, 'models.turbo') + ' · ' + label
                : label,
        next,
        at: rows.at(-1)?.at ?? -Infinity,
        thread: th,
    });
    if (w?.state === 'approval') return result(0, 'wave', '!');
    if (w?.state === 'question') return result(1, 'wave', '?');
    if (missing) return result(2, 'confused', '!', t(lang, 'arch.missing'));
    const dsh = s.settings.islands.find(i => i.id === th?.island)?.preset === 'dsh';
    if (dsh && w?.state === 'failed' && info.category === 'auth')
        return { ...result(2, 'wave', '!', t(lang, 'dsh.auth')), hint: 'dsh.auth' };
    if (
        w?.state === 'failed' &&
        info.category === 'auth' &&
        s.settings.islands.find(i => i.id === th?.island)?.preset === 'deepseek'
    )
        return result(2, 'wave', '!', t(lang, 'modes.keyNeeded'));
    if (w?.state === 'failed')
        return result(
            2,
            'confused',
            '×',
            t(lang, 'chat.error') + t(lang, categories[info.category] ?? categories.other),
        );
    if (w?.state === 'stuck')
        due(info.activityAt + (Math.floor((now - info.activityAt) / s.minuteMs) + 1) * s.minuteMs);
    if (w && ['stuck', 'loop'].includes(w.state)) return result(2, 'confused', '!');
    if (w && th && ['running', 'quiet'].includes(w.state)) {
        const i = s.settings.islands.find(i => i.id === th.island)!;
        if (w.code === 'dsh.starting') due(info.activityAt + 120000);
        if (w.code === 'activity.compacting') due(compactDeadline(w.since, s.minuteMs));
        due(info.activityAt + s.minuteMs);
        due(
            Math.max(
                info.activityAt + (i.quietMinutes[th.options.effort] ?? i.quietMinutes.high) * s.minuteMs,
                s.waits[th.id] ?? 0,
            ),
        );
        if (w.state === 'quiet') return result(3, 'think', '…', t(lang, 'activity.thinking'));
        switch (w.code) {
            case 'activity.running':
            case 'activity.runningTests': {
                const slow = (info.command ?? Infinity) + 30000;
                due(slow);
                return result(3, 'test', now >= slow ? '⧗' : '');
            }
            case 'activity.thinking':
            case 'provider.waitingForResponse':
            case 'activity.checkpoint':
                return result(3, 'think', '…', t(lang, 'activity.thinking'));
            case 'activity.editing':
            case 'activity.replying':
                return result(3, 'type');
            default:
                return result(3, 'think');
        }
    }
    if (w?.state === 'limit' && th) {
        const q = s.quota?.[th.island];
        const island = s.settings.islands.find(i => i.id === th.island);
        const scope =
            island &&
            quotaForModel(quotaForIsland(island, q), quotaRoute(s, island, th.options.model, now).model);
        const reset = q?.source ? resetAt(reservationQuota(scope, now)) : q?.rejectedReset;
        if (reset && reset > now) {
            due(reset);
            due(reset - (Math.ceil((reset - now) / 60000) - 1) * 60000);
            return result(4, 'sleep', 'z', t(lang, 'arch.reset', { remaining: duration(lang, reset - now) }));
        }
        return result(4, 'sleep', 'z');
    }
    if (w?.state === 'done' && now < w.since + 3000) {
        due(w.since + 3000);
        return result(5, 'cheer');
    }
    due(at + 600000);
    return result(6, now >= at + 600000 ? 'sleep' : 'idle', '', t(lang, 'activity.idle'));
}
