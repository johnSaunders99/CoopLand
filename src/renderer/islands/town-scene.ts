import type { Encounter } from '../../shared/town';
import type { Group, GroupView } from '../../shared/group-chat';
import type { Snapshot } from '../../shared/types';
import { TownMemory, type TownLife } from './town-memory';
import { townRoster } from './town-residents';

type Source = { s: Snapshot; group?: Group; view?: GroupView };

// One instance per mounted page. No IPC or timers: the page provides the clock,
// foreground state and selected group, and can persist an event after a full visit.
export class TownScene {
    private memory: TownMemory;
    private previous?: Source & { roster: ReturnType<typeof townRoster> };
    constructor(random: () => number = Math.random) {
        this.memory = new TownMemory(random);
    }
    private last?: number;
    retry(event: Encounter) {
        this.memory.retry(event);
    }
    step(input: Source & TownLife) {
        const { s, group, view, now } = input;
        const prev = this.previous;
        // The renderer replaces snapshots on each update. Reuse projections on
        // animation frames, unless a work pose has reached its next deadline.
        if (
            !prev ||
            now < (this.last ?? now) ||
            s !== prev.s ||
            group !== prev.group ||
            view !== prev.view ||
            now >= prev.roster.next
        ) {
            const roster = townRoster(s, group, view, now);
            roster.homes = roster.homes.map(f =>
                f.anim === 'idle' && !f.sign ? f : { ...f, working: true },
            );
            this.previous = { s, group, view, roster };
        }
        this.last = now;
        const { homes, members, finishes } = this.previous!.roster;
        return { members, ...this.memory.step(homes, group?.id, input, finishes) };
    }
}
