// 1.5.0 daily life: what an idle character does with its free time. Pure local code, zero tokens.
// A habit is decoration only: it has no sign and never replaces a real state (approval, question, failure,
// work, quota). It plays only while the island is idle, so a real signal always wins.
import manifest from '../assets/island/island-manifest.json';
import { phase, weather, type Phase, type Weather } from './ambience';
import type { Habit } from '../../shared/pose';
export type { Habit };
export const habitList: Habit[] = [
    'tea',
    'read',
    'stretch',
    'walk',
    'think',
    'wave',
    'hop',
    'look',
    'fish',
    'water',
    'music',
    'stargaze',
    'snack',
    'sweep',
    'garden',
    'snowball',
];
// These need the character's life sheet (characters/<key>_life.png); the rest use the main sheet.
export const lifeHabits: ReadonlySet<Habit> = new Set(['tea', 'read', 'stretch', 'walk']);
// These need a habit sheet (characters/<key>_habit.png, drawn later). Until install.py adds one to
// manifest.habits.sheets, the character simply never picks them.
export const artHabits: ReadonlySet<Habit> = new Set([
    'fish',
    'water',
    'music',
    'stargaze',
    'snack',
    'sweep',
    'garden',
    'snowball',
]);
const lifeSheets: ReadonlySet<string> = new Set(Object.keys(manifest.life.sheets));
const habitSheets: ReadonlySet<string> = new Set(Object.keys(manifest.habits.sheets));
export const hasLife = (character: string) => lifeSheets.has(character);
export const hasHabits = (character: string, sheets: ReadonlySet<string> = habitSheets) =>
    sheets.has(character);
// How long one go lasts, in ms: [shortest, longest].
const lengths: Record<Habit, [number, number]> = {
    tea: [6000, 9000],
    read: [8000, 12000],
    stretch: [1800, 2400],
    walk: [5600, 7200],
    think: [2500, 3500],
    wave: [1500, 1500],
    hop: [1300, 1300],
    look: [2200, 3000],
    fish: [10000, 15000],
    water: [4000, 6000],
    music: [6000, 9000],
    stargaze: [6000, 9000],
    snack: [4000, 6000],
    sweep: [4000, 6000],
    garden: [5000, 7000],
    snowball: [4000, 6000],
};
type Weights = Partial<Record<Habit, number>>;
// Each character's taste. A character missing here uses `base`.
const base: Weights = {
    think: 3,
    look: 3,
    hop: 1,
    wave: 1,
    tea: 2,
    read: 2,
    stretch: 2,
    walk: 2,
    fish: 2,
    water: 2,
    music: 2,
    stargaze: 2,
    snack: 2,
    sweep: 1,
    garden: 2,
    snowball: 2,
};
// Pastimes from the habit sheets, by character; merged over each taste below.
const pastimes: Record<string, Weights> = {
    fable: { garden: 3, music: 2, stargaze: 3, snack: 1, water: 2, fish: 1, sweep: 1, snowball: 1 },
    opus: { snack: 3, fish: 3, garden: 2, water: 2, music: 1, stargaze: 1, sweep: 1, snowball: 1 },
    astra: { stargaze: 3, fish: 2, sweep: 2, music: 2, snack: 1, water: 1, garden: 1, snowball: 2 },
    sol: { snowball: 4, snack: 3, music: 3, sweep: 1, fish: 1, water: 1 },
    gemini: { stargaze: 4, water: 2, garden: 2, music: 1, fish: 1, snack: 1, snowball: 2 },
    gemini_s: { snowball: 4, snack: 3, water: 2, music: 2, sweep: 1 },
    deepseek: { fish: 4, stargaze: 2, music: 1, garden: 1, snack: 2, snowball: 1 },
    deepseek_pro: { fish: 2, stargaze: 4, music: 1, garden: 2, snack: 1, snowball: 1 },
    deepseek_s: { fish: 3, snack: 3, snowball: 3, water: 1, sweep: 1 },
    glm: { stargaze: 2, garden: 2, sweep: 2, music: 1 },
    grok: { snack: 3, snowball: 3, fish: 2, music: 1 },
    kimi: { stargaze: 3, music: 2, fish: 2, snack: 1 },
    mimo: { music: 3, snack: 3, snowball: 2, water: 1 },
    qwen: { garden: 3, water: 3, sweep: 2, snack: 1 },
    // 2026-12-11 new family members, by the meaning of their names: Terra (the Earth) tends the garden, Luna (the Moon)
    // watches the stars, Sonnet (a lyric poem) plays music, Haiku (a short seasonal poem) follows the seasons.
    terra: { garden: 5, water: 4, sweep: 2, fish: 1, snack: 1, snowball: 1 },
    luna: { stargaze: 6, music: 3, fish: 1, snack: 1, snowball: 1 },
    sonnet: { music: 4, stargaze: 2, garden: 2, snack: 1, water: 1, fish: 1 },
    haiku: { garden: 3, stargaze: 2, fish: 2, snowball: 2, sweep: 2, music: 1, snack: 1 },
    // Carbon shares the general Gemini's sheets and habits; Neon (the gas in neon signs) likes music and the night sky.
    carbon: { stargaze: 4, water: 2, garden: 2, music: 1, fish: 1, snack: 1, snowball: 2 },
    neon: { music: 5, stargaze: 3, snack: 2, snowball: 2, sweep: 1 },
};
const taste: Record<string, Weights> = {
    fable: { read: 5, tea: 3, think: 2, look: 1, stretch: 1, walk: 1, wave: 1 },
    opus: { tea: 5, read: 3, think: 2, look: 1, stretch: 1, walk: 1, wave: 1 },
    astra: { think: 4, stretch: 3, walk: 2, look: 2, tea: 1, read: 1, wave: 1 },
    sol: { walk: 4, hop: 3, wave: 2, stretch: 2, look: 1, tea: 1 },
    gemini: { walk: 3, look: 3, stretch: 2, think: 2, read: 1, tea: 1, wave: 1 },
    gemini_s: { hop: 4, walk: 3, wave: 2, look: 2, tea: 1, stretch: 1 },
    deepseek: { read: 4, think: 3, tea: 2, look: 1, walk: 1, stretch: 1 },
    deepseek_pro: { read: 3, think: 4, tea: 3, walk: 1, stretch: 1 },
    deepseek_s: { walk: 3, hop: 3, tea: 2, look: 2, wave: 1, read: 1 },
    glm: { think: 4, look: 3, wave: 1, hop: 1 },
    grok: { hop: 3, look: 3, wave: 2, think: 1 },
    kimi: { think: 3, look: 3, hop: 2, wave: 1 },
    mimo: { hop: 3, wave: 3, look: 2, think: 1 },
    qwen: { look: 3, think: 3, wave: 2, hop: 1 },
    terra: { walk: 3, stretch: 3, look: 2, tea: 1, think: 1, hop: 1 },
    luna: { think: 3, read: 3, tea: 2, look: 2, stretch: 1 },
    sonnet: { read: 5, think: 3, tea: 2, look: 1, walk: 1, wave: 1 },
    haiku: { tea: 4, look: 3, stretch: 2, walk: 2, read: 1, think: 1 },
    carbon: { walk: 3, look: 3, stretch: 2, think: 2, read: 1, tea: 1, wave: 1 },
    neon: { hop: 4, wave: 3, look: 2, walk: 2, tea: 1 },
};
// Time of day and the day's weather shift the odds: a morning stretch, tea at dusk, no strolls in the rain.
// Stars only after dark, snowballs only on a snow day, no gardening in the rain or the dark.
const moods: Record<Phase, Weights> = {
    dawn: { stretch: 3, tea: 1.5, water: 2, stargaze: 0 },
    day: { stargaze: 0 },
    dusk: { tea: 2, read: 1.5, walk: 0.6, fish: 1.5, stargaze: 0.5, garden: 0.5 },
    night: {
        read: 2,
        tea: 1.5,
        walk: 0.3,
        hop: 0.3,
        stretch: 0.5,
        stargaze: 3,
        water: 0,
        garden: 0,
        sweep: 0,
    },
};
const skies: Record<Weather, Weights> = {
    clear: { snowball: 0 },
    rain: { walk: 0, hop: 0, tea: 1.5, read: 1.5, water: 0, garden: 0, sweep: 0, stargaze: 0, snowball: 0 },
    snow: { hop: 2, look: 1.5, snowball: 4, water: 0, garden: 0, fish: 0.5 },
    petals: { walk: 2, look: 2, garden: 2, snowball: 0 },
};
export function weights(character: string, at: Date, sheets?: ReadonlySet<string>): Record<Habit, number> {
    const own = { ...(taste[character] ?? base), ...(taste[character] ? pastimes[character] : {}) },
        life = hasLife(character),
        art = hasHabits(character, sheets);
    const mood = moods[phase(at.getHours())],
        sky = skies[weather(at)];
    const usable = (h: Habit) => (lifeHabits.has(h) ? life : artHabits.has(h) ? art : true);
    return Object.fromEntries(
        habitList.map(h => [h, usable(h) ? (own[h] ?? 0) * (mood[h] ?? 1) * (sky[h] ?? 1) : 0]),
    ) as Record<Habit, number>;
}
export function pick(
    character: string,
    at: Date,
    random: () => number,
    sheets?: ReadonlySet<string>,
): { habit: Habit; ms: number } {
    const w = weights(character, at, sheets),
        total = habitList.reduce((sum, h) => sum + w[h], 0);
    let r = random() * total,
        habit: Habit = 'think';
    for (const h of habitList) {
        if (w[h] <= 0) continue;
        habit = h;
        r -= w[h];
        if (r < 0) break;
    }
    const [min, max] = lengths[habit];
    return { habit, ms: Math.round(min + random() * (max - min)) };
}
// A character asleep after a long idle still gets up now and then during the day, and sleeps through the night.
export const awakeHours = (at: Date) => {
    const h = at.getHours();
    return h >= 7 && h < 23;
};
