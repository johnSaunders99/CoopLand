import { townDay, type StoryEvent, type TownItem } from '../../shared/town';
import { phase, weather } from './ambience';
import type { TownFigure } from './town-draw';
import type { Finish } from './town-residents';

export type BreakPlan = {
    event: StoryEvent;
    guests: TownFigure[];
    furniture?: TownItem;
    record: boolean;
    sleeper?: TownFigure;
};

// Transient scheduling only. The diary receives the life scene, not the timing,
// result, thread, quota or identifier of any work that preceded it.
export class TownBreaks {
    private since = -Infinity;
    private cool = new Map<string, number>();

    interrupt(now: number) {
        this.since = now;
        for (const [id, until] of this.cool) if (until <= now || until > now + 300_000) this.cool.delete(id);
    }

    choose(
        group: string,
        now: number,
        homes: TownFigure[],
        free: TownFigure[],
        finishes: ReadonlyMap<string, Finish>,
        items: readonly TownItem[],
    ): BreakPlan | 'wait' | undefined {
        if (!finishes.size) return;
        const day = townDay(now);
        const recent = homes
            .flatMap(actor => {
                const finish = finishes.get(actor.id);
                if (
                    !finish ||
                    finish.at <= this.since ||
                    finish.at > now ||
                    now - finish.at > 90_000 ||
                    (this.cool.get(actor.id) ?? 0) > now ||
                    townDay(finish.at) !== day
                )
                    return [];
                return [{ actor, ...finish }];
            })
            .sort((a, b) => b.at - a.at);
        if (!recent.length) return;
        // Don't send the only neighbour on a long trip during the three-second work cheer.
        if (recent.some(r => r.actor.anim === 'cheer' && now - r.at < 3000)) return 'wait';
        const finished = recent.filter(r => !r.sleepy && free.includes(r.actor));
        const sleeper = recent.find(r => r.actor.anim === 'sleep' && r.actor.sign === 'z');
        const first = finished[0] ?? sleeper;
        if (!first || now - first.at > 60_000 || !free.length) return;
        const actor = first.actor;
        const distance = (g: TownFigure) => Math.hypot(g.x - actor.x, g.y - actor.y);
        const neighbour =
            finished[1]?.actor ?? free.filter(g => g !== actor).sort((a, b) => distance(a) - distance(b))[0];
        const guests = first === sleeper ? [neighbour] : neighbour ? [actor, neighbour] : [actor];
        const date = new Date(now);
        const chapter =
            finished.length > 1
                ? 'highfive'
                : first !== sleeper && phase(date.getHours()) === 'night' && weather(date) !== 'rain'
                  ? 'nightSky'
                  : 'breathe';
        const furniture = items.find(
            i => i.slot && i.item === (chapter === 'nightSky' ? 'telescope' : 'teaTable'),
        );
        for (const r of first === sleeper ? [first] : finished.slice(0, 2))
            this.cool.set(r.actor.id, now + 300_000);
        return {
            event: {
                kind: 'afterWork',
                chapter,
                group,
                members: guests.map(g => g.id),
                occasion: 'D:' + day,
                at: now,
            },
            guests,
            furniture: first === sleeper ? undefined : furniture,
            record: first !== sleeper && (first.long || chapter === 'highfive'),
            sleeper: first === sleeper ? actor : undefined,
        };
    }
}
