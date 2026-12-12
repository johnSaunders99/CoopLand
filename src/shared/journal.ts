// 手記: the user's own note for a local day in the work chronicle. It lives only in journal.json in the data folder,
// read and written by its own IPC calls: never in a snapshot, prompt, report, log or anything sent to a CLI.
// The Markdown export is a copy the user chooses to save.
export type Journal = Record<string, string>;
export interface JournalAPI {
    read(): Promise<Journal>;
    write(day: string, text: string): Promise<void>;
    export(): Promise<string | null>;
}
export const journalMax = 20000;
const pad = (n: number) => String(n).padStart(2, '0');
// Local calendar day, so a note written at 23:50 stays on that evening.
export const dayKey = (at: number) => {
    const d = new Date(at);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const validDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
export const validNote = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= journalMax && !v.includes('\0');
const sorted = (j: Journal) =>
    Object.fromEntries(Object.entries(j).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
// A blank note is dropped, so emptying the box leaves nothing behind.
export function setNote(j: Journal, day: string, text: string): Journal {
    const { [day]: _, ...rest } = j;
    return sorted(text.trim() ? { ...rest, [day]: text } : rest);
}
// Keeps every readable day; malformed or blank entries are dropped.
export function cleanJournal(v: Record<string, unknown>): Journal {
    return sorted(
        Object.fromEntries(
            Object.entries(v).filter(
                (e): e is [string, string] => validDay(e[0]) && typeof e[1] === 'string' && !!e[1].trim(),
            ),
        ),
    );
}
// Oldest day first, one heading per day.
export function journalMarkdown(j: Journal, title: string) {
    return (
        [
            '# ' + title,
            ...Object.keys(sorted(j))
                .filter(k => j[k].trim())
                .map(k => `## ${k}\n\n${j[k].trim().replace(/\r\n?/g, '\n')}`),
        ].join('\n\n') + '\n'
    );
}
