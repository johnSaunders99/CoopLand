import { weekStart } from './life';

export const lunarDefaults = { springFestival: true, midAutumn: true };
export const festivalDefaults = { enabled: true, christmas: true, newYear: true, ...lunarDefaults };
// Three switches were already in town.json and are still accepted by the existing IPC.
export type Festivals = Omit<typeof festivalDefaults, keyof typeof lunarDefaults> &
    Partial<typeof lunarDefaults>;
export function isFestivals(value: unknown): value is Festivals {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    return (
        (keys.length === 3 || keys.length === 5) &&
        keys.every(
            k =>
                Object.hasOwn(festivalDefaults, k) &&
                typeof (value as Record<string, unknown>)[k] === 'boolean',
        ) &&
        ['enabled', 'christmas', 'newYear'].every(k => keys.includes(k))
    );
}

export type FestivalChapter = 'exchange' | 'reply' | 'wish' | 'first-tea' | 'reunion' | 'moon';
export type Festival = { occasion: string; chapter: FestivalChapter };
export const hostThemes = ['tea', 'bench', 'stars', 'clouds', 'pier', 'music', 'shop'] as const;
export type HostTheme = (typeof hostThemes)[number];
export const meetingThemes = ['stroll', 'garden', 'fireside'] as const;
export const breakThemes = ['breathe', 'highfive', 'nightSky'] as const;
export type Chapter =
    FestivalChapter | HostTheme | (typeof meetingThemes)[number] | (typeof breakThemes)[number];

export function townDay(at: number) {
    const d = new Date(at);
    return [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
    ].join('-');
}

// Verified civil days only (docs/plans/1.5.0-festivals.md). Never extrapolate a lunar
// date to another year or use the language / a UTC offset to choose a celebration.
export const lunarCalendar = [
    { year: 2027, springFestival: ['2027-02-06', '2027-02-07', '2027-02-08'], midAutumn: ['2027-09-15'] },
] as const;

// Also used for saved local dates: never reinterpret an old page in the current time zone.
export function festivalOn(day: string, settings: Festivals = festivalDefaults): Festival | undefined {
    if (!settings.enabled) return;
    const [year, month, date] = day.split('-').map(Number);
    if (settings.christmas && month === 12 && date >= 24 && date <= 30)
        return { occasion: 'christmas:' + year, chapter: date <= 25 ? 'exchange' : 'reply' };
    if (settings.newYear) {
        if (month === 12 && date === 31) return { occasion: 'new-year:' + year, chapter: 'wish' };
        if (month === 1 && (date === 1 || date === 2))
            return { occasion: 'new-year:' + (year - 1), chapter: 'first-tea' };
    }
    const dates = lunarCalendar.find(row => row.year === year);
    if (!dates) return;
    if (
        (settings.springFestival ?? lunarDefaults.springFestival) &&
        dates.springFestival.some(d => d === day)
    )
        return { occasion: 'spring-festival:' + year, chapter: 'reunion' };
    if ((settings.midAutumn ?? lunarDefaults.midAutumn) && dates.midAutumn.some(d => d === day))
        return { occasion: 'mid-autumn:' + year, chapter: 'moon' };
}

export const weekKey = (now: number) => 'W:' + townDay(weekStart(now));
export function weekOfDay(day: string) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return 'W:' + d.toISOString().slice(0, 10);
}

function hash(key: string) {
    let n = 2166136261;
    for (let i = 0; i < key.length; ++i) n = Math.imul(n ^ key.charCodeAt(i), 16777619);
    return n >>> 0;
}

// Rotate a stable group-specific ring, rather than reshuffling each Monday (which can
// repeat the same host indefinitely). Count civil Mondays, not elapsed local hours.
export function hostOrder<T extends { id: string }>(members: readonly T[], group: string, now: number) {
    if (!members.length) return [];
    const rank = (m: T) => hash(group + ':' + m.id);
    const ring = [...members].sort((a, b) => rank(a) - rank(b) || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
    const monday = weekKey(now).slice(2);
    const offset = Math.floor(Date.parse(monday + 'T00:00:00Z') / 604800000) % ring.length;
    return ring.slice(offset).concat(ring.slice(0, offset));
}
