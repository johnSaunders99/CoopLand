import type { SavedPage, TownEntry } from '../../shared/town';

export const pageTime = (entry: TownEntry) => (entry.kind === 'tea' ? entry.at : entry.chapters.at(-1)!.at);

// A resident remembers a seat in this group, not everyone who wears the same portrait.
// Keep the old journal intact; a personal reading shows only the chapters they attended.
export function residentPages(journal: readonly TownEntry[], group: string, member: string) {
    const pages: TownEntry[] = [];
    const companions = new Map<string, { skin: string; visits: number }>();
    for (const entry of journal) {
        if (entry.group !== group) continue;
        const page =
            entry.kind === 'tea'
                ? entry
                : { ...entry, chapters: entry.chapters.filter(p => p.members.includes(member)) };
        if (page.kind === 'tea' ? !page.members.includes(member) : !page.chapters.length) continue;
        for (const part of page.kind === 'tea' ? [page] : page.chapters)
            part.members.forEach((id, index) => {
                if (id !== member)
                    companions.set(id, {
                        skin: part.characters[index],
                        visits: (companions.get(id)?.visits ?? 0) + 1,
                    });
            });
        pages.push(page);
    }
    const friend = [...companions.entries()].sort(([, a], [, b]) => b.visits - a.visits)[0];
    return { pages, friend };
}

// On another day, let a guest return an invitation. Missing/busy actors are never
// summoned. Only recorded scenes in the same group count, never a future page on rollback.
export function returnVisit<T extends { id: string }>(
    journal: readonly SavedPage[],
    group: string,
    day: string,
    free: readonly T[],
) {
    const present = new Map(free.map(m => [m.id, m]));
    let latest = -1,
        pair: [T, T] | undefined;
    for (const page of journal) {
        if (!page.kind || page.group !== group) continue;
        for (const part of page.kind === 'tea' ? [page] : page.chapters) {
            if (part.day >= day || part.at <= latest || part.members.length < 2) continue;
            const host = present.get(part.members[0]),
                guest = present.get(part.members[1]);
            if (!host || !guest) continue;
            latest = part.at;
            pair = [guest, host];
        }
    }
    return pair;
}
