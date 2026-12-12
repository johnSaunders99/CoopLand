// How a habit looks on the island map at a given wall-clock time. Shared by the islands page and the float.
import { manifest } from './assets';
import type { Anim, Flair } from './model';
import { artHabits, lifeHabits } from './habits';

type Life = keyof typeof manifest.life.anims;
export type HabitPose = {
    anim: Anim;
    frame: number;
    sheet?: string;
    cell: number;
    dx: number;
    dy: number;
    flip: boolean;
};
const sheets = manifest.life.sheets as Record<string, { sheet: string } | undefined>;
const habitSheets = manifest.habits.sheets as Record<string, { sheet: string } | undefined>;
const habitCells = manifest.habits.anims as Record<string, number[]>;
// A stroll goes this many art pixels to the left (the walk frames face left) and back.
export const strollReach = 16;
export function habitPose(character: string, f: Flair, wall: number): HabitPose {
    const age = Math.max(0, wall - f.start),
        k = Math.min(1, age / Math.max(1, f.end - f.start)),
        life = sheets[character];
    const still = { anim: 'idle' as Anim, frame: 0, cell: 0, dx: 0, dy: 0, flip: false },
        art = habitSheets[character];
    if (artHabits.has(f.habit) && art)
        return {
            ...still,
            sheet: art.sheet,
            cell: habitCells[f.habit][Math.floor(age / (f.habit === 'fish' ? 1100 : 600)) % 2],
        };
    if (lifeHabits.has(f.habit) && life) {
        const cells = manifest.life.anims[f.habit as Life];
        if (f.habit === 'walk') {
            // Out (0-38 %), a look around at the far end, then back facing right.
            const out = 0.38,
                back = 0.62;
            if (k < out)
                return {
                    ...still,
                    sheet: life.sheet,
                    cell: cells[Math.floor(age / 250) % 2],
                    dx: -Math.round((strollReach * k) / out),
                };
            if (k < back) return { ...still, dx: -strollReach, flip: k > 0.5 };
            return {
                ...still,
                sheet: life.sheet,
                cell: cells[Math.floor(age / 250) % 2],
                dx: -Math.round(strollReach * (1 - (k - back) / (1 - back))),
                flip: true,
            };
        }
        return {
            ...still,
            sheet: life.sheet,
            cell: cells[Math.floor(age / (f.habit === 'stretch' ? 450 : 900)) % 2],
        };
    }
    if (f.habit === 'hop') return { ...still, dy: -Math.round(5 * Math.abs(Math.sin(Math.PI * k * 3))) };
    if (f.habit === 'look') return { ...still, flip: k > 0.3 && k < 0.7 };
    // think and wave come from the main sheet; a habit whose sheet is missing falls back to think.
    return { ...still, anim: f.habit === 'wave' ? 'wave' : 'think', frame: Math.floor(age / 450) % 2 };
}
