import type { Chapter } from '../../shared/festivals';
import type { TownItem, TownSlot } from '../../shared/town';
import { phase } from './ambience';
import type { TownFigure } from './town-draw';
import {
    parkNorthL,
    parkNorthR,
    parkSeat,
    pierBuddy,
    postBox,
    townStops,
    townSlotsAt,
    type TownPoint,
} from './town-map';

export type Beat = [until: number, action: NonNullable<TownFigure['anim']>, walkTo?: TownPoint];
type Score = [still: number, first: Beat[], second?: Beat[], third?: Beat[]];
type Stage = {
    chapter: Chapter;
    at: number;
    slot: TownSlot;
    guests: TownFigure[];
    homes: TownFigure[];
    furniture?: TownItem;
    sleeper?: TownFigure;
};
export const overlaps = (a: TownPoint, b: TownPoint) => Math.abs(a.x - b.x) < 42 && Math.abs(a.y - b.y) < 46;

// Daily scenes specify the action beats and one still composition. Route sampling,
// interruptions and the final receipt use the same engine as the original tea table.
export function moment({ chapter, at, slot, guests, homes, furniture, sleeper }: Stage): Score | undefined {
    const [a, b, c] = guests,
        left = parkSeat(slot, -1),
        right = parkSeat(slot, 1);
    if (sleeper) {
        // Leave the sleeper and their real work glyph in place. Approach only an
        // unoccupied stage mark; these marks have safe routes from all 28 homes.
        const distance = (p: TownPoint) => Math.hypot(p.x - sleeper.x, p.y - sleeper.y);
        const spot = [
            ...townStops,
            parkNorthL,
            parkNorthR,
            pierBuddy,
            postBox,
            left,
            right,
            parkSeat('park-1', -1),
            parkSeat('park-3', 1),
        ]
            .filter(p => distance(p) >= 46 && !homes.some(h => overlaps(h, p)))
            .sort((p, q) => distance(p) - distance(q))[0];
        return [
            1800,
            [
                [1400, 'walk', spot],
                [2200, 'deliver'],
                [2800, 'wave'],
                [3600, 'idle'],
                [5000, 'walk', a],
            ],
        ];
    }
    switch (chapter) {
        case 'reunion': {
            // Let three guests face the pot. Leave the path to an existing
            // bystander or worker if their hit box would touch the third seat.
            const centre = townSlotsAt[slot];
            const behind = { x: centre.x, y: centre.y - 48 };
            const extra = homes.some(h => !guests.includes(h) && overlaps(h, behind))
                ? slot === 'park-3'
                    ? parkSeat('park-2', -1)
                    : parkSeat('park-3', slot === 'park-1' ? -1 : 1)
                : behind;
            const feast = (guest: TownFigure, arrival: Beat[]): Beat[] => [
                ...arrival,
                [4800, 'tea'],
                [6200, 'snack'],
                [7000, 'cheer'],
                [8600, 'walk', guest],
            ];
            return [
                4100,
                feast(a, [
                    [1500, 'walk', b ? left : right],
                    [2400, 'sweep'],
                    [3400, b ? 'wave' : 'deliver'],
                ]),
                b
                    ? feast(b, [
                          [1600, 'walk', right],
                          [2500, 'deliver'],
                          [3400, 'wave'],
                      ])
                    : [],
                c
                    ? feast(c, [
                          [1800, 'idle'],
                          [3400, 'walk', extra],
                      ])
                    : [],
            ];
        }
        case 'moon': {
            const night = ['dusk', 'night'].includes(phase(new Date(at).getHours()));
            // During the day the host prepares snacks before looking through
            // the telescope. After sunset they get the first look.
            const picnic = (guest: TownFigure, seat: TownPoint, first: boolean): Beat[] => [
                [1600, 'walk', seat],
                [3100, first === night ? 'stargaze' : first ? 'deliver' : 'wave'],
                [4600, first !== night ? 'stargaze' : b ? 'deliver' : 'snack'],
                [6000, first && b ? 'snack' : 'tea'],
                [7600, 'walk', guest],
            ];
            return [night ? 2300 : 3750, picnic(a, b ? left : right, true), b ? picnic(b, right, false) : []];
        }
        case 'highfive':
            return [
                2200,
                [
                    [1600, 'walk', left],
                    [2800, 'highfive'],
                    [3600, 'cheer'],
                    [5400, 'tea'],
                    [6800, 'walk', a],
                ],
                [
                    [1600, 'walk', right],
                    [2800, 'highfive'],
                    [3600, 'cheer'],
                    [5400, 'snack'],
                    [6800, 'walk', b],
                ],
            ];
        case 'breathe':
            if (!b)
                return [
                    2200,
                    [
                        [1400, 'stretch'],
                        [3400, 'tea'],
                        [5000, 'snack'],
                    ],
                ];
            return [
                3700,
                [
                    [900, 'stretch'],
                    [2200, 'walk', furniture ? left : parkNorthL],
                    [4400, 'tea'],
                    [5200, 'snack'],
                    [6400, 'walk', a],
                ],
                [
                    [1400, 'walk', furniture ? right : parkNorthR],
                    [1900, 'wave'],
                    [2600, 'deliver'],
                    [5200, 'tea'],
                    [6400, 'walk', b],
                ],
            ];
        case 'nightSky':
            return [
                2400,
                [
                    [900, 'stretch'],
                    [1900, 'walk', furniture ? left : parkNorthL],
                    [4200, 'stargaze'],
                    [5200, 'walk', a],
                ],
                b
                    ? [
                          [1800, 'walk', furniture ? right : parkNorthR],
                          [4200, 'stargaze'],
                          [5200, 'walk', b],
                      ]
                    : [],
            ];
        case 'garden':
        case 'fireside':
        case 'stroll': {
            const plant = chapter === 'garden',
                fire = chapter === 'fireside';
            return [
                3650,
                [
                    [800, 'wave'],
                    [2400, 'walk', furniture ? left : parkNorthL],
                    [4400, plant ? 'water' : fire ? 'snack' : 'highfive'],
                    [5400, plant ? 'garden' : 'wave'],
                    [7000, 'walk', a],
                ],
                [
                    [1400, 'walk', furniture ? right : parkNorthR],
                    [2400, 'wave'],
                    [4400, plant ? 'garden' : fire ? 'tea' : 'highfive'],
                    [5400, 'cheer'],
                    [7000, 'walk', b],
                ],
            ];
        }
    }
}
