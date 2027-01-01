import { current, status } from '../../shared/tasks';
import { removalPending, type Event, type Snapshot, type State, type Thread } from '../../shared/types';
import { deskTurn } from '../../shared/activity';
import { replayWork } from '../../shared/work';
import { t } from '../../shared/i18n';
import { turnFigure, outfits, quotaBand, residentsOf } from '../../shared/island-art';

import { quotaForIsland, quotaLifetime, quotaMeter, quotaRoute } from '../../shared/quota';
import { pose as threadPose, summary, type LongTurn, type Pose } from '../../shared/pose';
export { type LongTurn, type Pose, type Anim, type Habit, type Flair } from '../../shared/pose';
import { awakeHours, pick, type Habit } from './habits';
const empty: Event[] = [];
function turnModel(th: Thread, turn: ReturnType<typeof deskTurn>) {
    // An ACP event can omit the provider part of a [provider, model] pair.
    return turn.preparing || th.options.model.startsWith('[')
        ? th.options.model
        : summary(turn.rows).model || th.options.model;
}
// Rank is a drawing contract. Choose the foreground independently: explicit
// requests and live stalls first, then work, then the most recent outcome.
export function deskPriority(p: Pose, turn: ReturnType<typeof deskTurn>) {
    if (p.rank < 2 || (p.rank === 2 && turn.rows.length && !turn.end)) return p.rank;
    return p.rank === 3 ? 3 : 4;
}

export function pose(
    s: Snapshot,
    th: Thread | undefined,
    now: number,
    idleSince: number,
    missing = false,
    turn = th && deskTurn(s, th),
): Pose {
    if (!th || !turn) return threadPose(s, th, now, idleSince, missing);
    const scoped = { ...s, logs: { [th.id]: turn.rows } };
    // Older/offline snapshots don't have a work index. The foreground slice
    // alone cannot tell whether a background job has already finished.
    const log = s.logs[th.id];
    if (log && log !== turn.rows && !s.work?.[th.id] && turn.end?.data.status === 'completed')
        scoped.work = { [th.id]: replayWork(log) };
    const p = threadPose(scoped, th, now, idleSince, missing || turn.missing);
    if (turn.outcomeAt != null) p.at = turn.outcomeAt;
    if (p.rank < 2 || !turn.code || turn.code === 'arch.missing') return p;
    if (turn.code === 'inbox.failed')
        return {
            ...p,
            rank: 2,
            anim: 'confused',
            sign: '×',
            label: t(s.settings.language, turn.code),
            next: Infinity,
        };
    return {
        thread: th,
        rank: 3,
        anim: turn.verifying ? 'test' : 'think',
        sign: '…',
        at: now,
        next: Infinity,
        label: t(s.settings.language, turn.code),
    };
}

export function projectScene(
    s: Snapshot,
    now: number,
    opened: number,
    firstSeen?: ReadonlyMap<string, number>,
) {
    const winners = new Map<string, { pose: Pose; priority: number }>(),
        models: Record<string, string> = {},
        cards = new Map<string, LongTurn[]>();
    let next = Infinity;
    for (const th of s.state.threads) {
        if (th.archivedAt || removalPending(s.state, th.id)) continue;
        const turn = deskTurn(s, th);
        const p = pose(s, th, now, firstSeen?.get(th.island) ?? opened, false, turn),
            prev = winners.get(th.island);
        if ((turn.prior || th.relayTo) && p.rank > 1) continue;
        next = Math.min(next, p.next);
        const priority = deskPriority(p, turn);
        if (!prev || priority < prev.priority || (priority === prev.priority && p.at > prev.pose.at)) {
            winners.set(th.island, { pose: p, priority });
            models[th.island] = turnModel(th, turn);
        }
        const long = summary(s.logs[th.id] ?? empty).cards;
        if (long.length) cards.set(th.island, [...(cards.get(th.island) ?? []), ...long]);
    }
    // Separate "who stands on the exterior / float bar when idle" (standCharacter) from "who lives in the room"
    // (residents). While working, the character for the active conversation's model shows the work status unless pinned.
    const actors = outfits(s.settings.islands, s.models).map(o => {
        const p =
            winners.get(o.island.id)?.pose ?? pose(s, undefined, now, firstSeen?.get(o.island.id) ?? opened);
        next = Math.min(next, p.next);
        const workingModel = p.rank < 6 && p.thread ? models[o.island.id] : '';
        const character = turnFigure(o.island, workingModel, s.models?.[o.island.id]) ?? o.character;
        const residents = residentsOf(o.island, o.character, s.models);
        // The art band is a reading, not a retained dispatch hold.
        const route = quotaRoute(
            s,
            o.island,
            p.thread && (p.rank === 3 || summary(s.logs[p.thread.id] ?? empty).busy)
                ? models[o.island.id]
                : undefined,
            now,
        );
        const { limits } = quotaMeter(quotaForIsland(o.island, s.quota?.[o.island.id]), route.model, now);
        for (const row of limits.windows)
            if (row.current)
                next = Math.min(
                    next,
                    row.observedAt + quotaLifetime,
                    row.resetsAt ?? Infinity,
                    route.expires,
                );
        return {
            ...o,
            character,
            standCharacter: o.character,
            residents,
            pose: p,
            cards: cards.get(o.island.id) ?? [],
            band: limits.usedPct == null ? ('normal' as const) : quotaBand(limits.usedPct),
        };
    });
    return { actors, next };
}
// Cosmetic idle deadlines share the semantic scheduler. No per-island timeout.
// 1.5.0: the flourish is one of the character's habits (habits.ts), picked by its taste, the hour and the weather.
// Only a rank-6 pose qualifies: plain idle, or the cosmetic long-idle sleep during waking hours. A quota sleep
// (rank 4, sign z) and every real state keep their own picture.
export type IdleTimes = Map<string, { at: number; start: number; end: number; habit: Habit }>;
export function idleFlourishes(
    scene: ReturnType<typeof projectScene>,
    times: IdleTimes,
    now: number,
    random: () => number = Math.random,
) {
    for (const a of scene.actors) {
        const id = a.island.id,
            p = a.pose,
            dozing = p.anim === 'sleep';
        if (p.rank !== 6 || p.sign || (dozing && !awakeHours(new Date(now)))) {
            times.delete(id);
            continue;
        }
        let f = times.get(id);
        if (!f || f.at !== p.at || now >= f.end) {
            // Awake: every 20-35 s. Dozing: wakes for a habit every 45-90 s.
            const start = now + (dozing ? 45000 + random() * 45000 : 20000 + random() * 15000),
                { habit, ms } = pick(a.character.key, new Date(start), random);
            f = { at: p.at, start, end: start + ms, habit };
            times.set(id, f);
        }
        if (now >= f.start) p.flair = { habit: f.habit, start: f.start, end: f.end };
        scene.next = Math.min(scene.next, now < f.start ? f.start : f.end);
    }
    return scene;
}
export type Actor = ReturnType<typeof projectScene>['actors'][number];

// Restrict only the automatic result badges. Keep the complete state for
// worktree lookup, and never change the journal or a manually opened preview.
export function resultSnapshot(s: Snapshot, actors: Actor[]) {
    const logs: Snapshot['logs'] = {};
    const resultThreads: Thread[] = [];
    let resultDeadline = Infinity;
    for (const { island, character, pose: p } of actors) {
        const th = p.thread;
        if (!th || th.island !== island.id || (p.anim !== 'cheer' && p.anim !== 'idle')) continue;
        const turn = deskTurn(s, th);
        if (!turn.resultRows) continue;
        const producer = turnFigure(island, turnModel(th, turn), s.models[island.id]);
        if (!producer || producer.key === character.key) {
            logs[th.id] = turn.resultRows;
            resultThreads.push(th);
            resultDeadline = Math.min(resultDeadline, p.next);
        }
    }
    return { ...s, logs, resultThreads, resultDeadline };
}

export type Route = { kind: 'report' | 'relay'; from: string; to: string };
export const pier = 'dock'; // island IDs are UUIDs
export function transitions(before: State, after: State): Route[] {
    const routes: Route[] = [];
    for (const task of after.tasks) {
        const prev = before.tasks.find(t => t.id === task.id);
        if (!prev) continue;
        for (const a of task.assignments) {
            const old = prev.assignments.find(x => x.id === a.id);
            if (
                old &&
                current(old)?.id === current(a)?.id &&
                status(prev, old) === 'running' &&
                ['review', 'done', 'missing'].includes(status(task, a))
            )
                routes.push({ kind: 'report', from: a.island, to: pier });
        }
        if (task.reportTurn && task.reportTurn !== prev.reportTurn && task.coordinator)
            routes.push({ kind: 'report', from: pier, to: task.coordinator.island });
    }
    for (const th of after.threads) {
        if (
            th.delegatedFrom &&
            th.workerEndedTurn &&
            th.workerEndedTurn !== before.threads.find(t => t.id === th.id)?.workerEndedTurn
        ) {
            const p = after.threads.find(t => t.id === th.delegatedFrom!.thread);
            if (p && p.island !== th.island) routes.push({ kind: 'report', from: th.island, to: p.island });
        }
        if (!th.relayTo || !before.threads.some(t => t.id === th.id && !t.relayTo)) continue;
        const dest = after.threads.find(t => t.id === th.relayTo);
        if (dest && dest.island !== th.island)
            routes.push({ kind: 'relay', from: th.island, to: dest.island });
    }
    return routes;
}
export function shorten(label: string) {
    const chars = Array.from(label);
    return chars.length > 28 ? chars.slice(0, 27).join('') + '…' : label;
}
