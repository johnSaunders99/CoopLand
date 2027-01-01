import {
    groupMembers,
    memberStatus,
    sleepyDefault,
    type Group,
    type GroupView,
} from '../../shared/group-chat';
import { t } from '../../shared/i18n';
import { dshCharacter, effectiveModel, isDsh, modelCharacter } from '../../shared/island-art';
import { summary, type Anim } from '../../shared/pose';
import { deskTurn } from '../../shared/activity';
import { removalPending, type Snapshot, type Thread } from '../../shared/types';
import { pose, deskPriority } from './model';
import { runningWork } from '../../shared/work';
import { placeTownResidents, townStops } from './town-map';

export interface TownMember {
    id: string;
    name: string;
    skin: string;
    thread?: string;
    label?: string;
}
type Activity = { anim: Anim; sign: string; rank: number; at: number; thread?: string; label: string };
export type Finish = { at: number; long: boolean; sleepy: boolean };

// Keep only the most recent turn boundary. No command, prompt, text, path or task name
// enters a life event. A pending / failed verification isn't a successful finish.
function latestTurn(
    thread: Thread,
    events: Snapshot['logs'][string],
    now: number,
): { at: number; finish?: Finish } | undefined {
    if (!events.length || now - events[events.length - 1].at > 90_000) return;
    let end: (typeof events)[number] | undefined;
    let verified: (typeof events)[number] | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
        const row = events[i];
        if (!verified && row.kind === 'verify') verified = row;
        if (!end && row.kind === 'turn.ended') end = row;
        if (row.kind !== 'turn.started') continue;
        const check = verified?.turnId === row.turnId ? verified : undefined;
        const at = Math.max(row.at, end?.at ?? 0, check?.at ?? 0);
        if (at > now || now - at > 90_000) return;
        if (!end || end.turnId !== row.turnId || end.at < row.at) return { at };
        if (end.data.status === 'limit') return { at, finish: { at, long: false, sleepy: true } };
        if (end.data.status !== 'completed' || (check && check.data.status !== 'passed')) return { at };
        const ms = end.at - row.at;
        if (ms >= 60_000 || thread.assignment || check)
            return { at, finish: { at, long: ms > 600_000, sleepy: false } };
        return { at };
    }
}

// Only project the selected group's members. A visible background worker can belong
// to a different island or be a second speaker on the same island as the lead.
export function townRoster(s: Snapshot, group: Group | undefined, view: GroupView | undefined, now: number) {
    const { islands, language: lang } = s.settings;
    const list = groupMembers(islands, lang, group, view, s.models).filter(m => !m.modelUnavailable);
    const family = new Map<string, typeof list>();
    for (const m of list) {
        const peers = family.get(m.island.id);
        if (peers) peers.push(m);
        else family.set(m.island.id, [m]);
    }
    const busy = new Map<string, Activity>();
    const outcomes = new Map<string, { at: number; action?: Activity }>();
    const finishes = new Map<string, Finish>(),
        latest = new Map<string, number>();
    let next = Infinity;
    function speaker(island: string, model?: string) {
        const candidates = family.get(island);
        if (!candidates) return;
        const owner = candidates[0].island,
            rows = s.models[island];
        const route = model || effectiveModel(owner, rows);
        if (owner.residents) return candidates.find(m => (m.model || effectiveModel(owner, rows)) === route);
        if (isDsh(owner)) {
            const key = dshCharacter(route, rows).key;
            return candidates.find(m => m.character === key);
        }
        const key = modelCharacter(route)?.key;
        return (
            candidates.find(m => route && m.model === route) ??
            candidates.find(m => m.character === key) ??
            candidates.find(m => !m.extra) ??
            candidates[0]
        );
    }
    function mark(id: string, activity: Activity) {
        const old = busy.get(id);
        if (!old || old.rank > activity.rank || (old.rank === activity.rank && old.at < activity.at))
            busy.set(id, activity);
    }
    if (list.length)
        for (const th of s.state.threads) {
            if (th.archivedAt || removalPending(s.state, th.id)) continue;
            const source = family.has(th.island) ? deskTurn(s, th) : undefined;
            const info = source && !source.preparing ? summary(source.rows) : undefined;
            const route = family.get(th.island)?.[0].island.residents
                ? th.options.model || info?.model
                : info?.model || th.options.model;
            const owner = speaker(th.island, route);
            if (owner && source) {
                const p = pose(s, th, now, now, false, source);
                if ((source.prior || th.relayTo) && p.rank > 1) continue;
                next = Math.min(next, p.next);
                const turn = source.code ? { at: p.at } : latestTurn(th, source.rows, now);
                // A later stop or short turn in another thread supersedes an
                // earlier long turn for the same resident, not their housemates.
                if (turn && turn.at >= (latest.get(owner.id) ?? -1)) {
                    latest.set(owner.id, turn.at);
                    if (turn.finish) finishes.set(owner.id, turn.finish);
                    else finishes.delete(owner.id);
                }
                // An acknowledged past failure or limit is not a permanent reservation.
                const settled =
                    (p.rank === 2 || p.rank === 4) &&
                    !source.code &&
                    !info?.busy &&
                    !s.inbox.some(
                        i =>
                            i.thread === th.id &&
                            (!i.turn || i.turn === source.rows[0]?.turnId) &&
                            i.state === 'open' &&
                            (i.kind === 'limit' || i.kind === 'failed'),
                    );
                const action = { ...p, rank: deskPriority(p, source), thread: th.id };
                if (action.rank < 4) mark(owner.id, action);
                else if (p.at > (outcomes.get(owner.id)?.at ?? -Infinity))
                    outcomes.set(owner.id, {
                        at: p.at,
                        action: settled || p.rank === 6 ? undefined : action,
                    });
            }
            for (const work of s.work?.[th.id] ?? []) {
                if (!runningWork(work) && work.workerStatus !== 'verifying') continue;
                const member = speaker(work.island ?? th.island, work.model || (work.island ? '' : route));
                if (!member) continue;
                const verifying = work.workerStatus === 'verifying';
                const worker = work.worker && s.state.threads.some(t => t.id === work.worker);
                mark(member.id, {
                    anim: work.type === 'command' || verifying ? 'test' : 'think',
                    sign: '…',
                    rank: 3,
                    at: work.startedAt,
                    thread: worker ? work.worker : th.id,
                    label: t(lang, verifying ? 'verify.verifying' : 'work.running'),
                });
            }
        }
    for (const [id, outcome] of outcomes) if (outcome.action) mark(id, outcome.action);
    const typing = new Set([
        ...Object.values(view?.typing ?? {}),
        ...Object.values(view?.speakers ?? {}).flat(),
    ]);
    const members: TownMember[] = list.map(m => {
        const { id, name, character: skin } = m;
        if (typing.has(id))
            mark(id, { anim: 'think', sign: '…', rank: 4, at: now, label: t(lang, 'group.typingShort') });
        const status = memberStatus(
            m.island,
            s.quota?.[m.island.id],
            view?.sleepyPct ?? sleepyDefault,
            m.model,
        );
        if (status.sleepy)
            mark(id, {
                anim: 'sleep',
                sign: 'z',
                rank: 5,
                at: now,
                label: t(lang, 'group.sleepy', { pct: status.pct }),
            });
        const action = busy.get(id);
        return action ? { id, name, skin, thread: action.thread, label: action.label } : { id, name, skin };
    });
    // Do not reshuffle a normal-sized group when someone starts working. In a large
    // group, reserve space for actionable states first; the full list stays available.
    const rank = (m: TownMember) => busy.get(m.id)?.rank ?? 6;
    const shown =
        members.length <= townStops.length
            ? members
            : [...members].sort((a, b) => rank(a) - rank(b)).slice(0, townStops.length);
    const { residents } = placeTownResidents(shown.map(m => m.id));
    const homes = residents.map((r, i) => {
        const a = busy.get(r.id);
        return { ...r, skin: shown[i].skin, anim: a?.anim ?? 'idle', sign: a?.sign };
    });
    return { homes, members, next, finishes };
}
