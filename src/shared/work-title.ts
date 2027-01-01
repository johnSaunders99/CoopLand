import { language, msg, say } from './i18n';
import type { WorkItem } from './work';

// Old journals may contain the job ID itself, a tool/turn ID, or a UID embedded
// in a provider label. Do not put those strings in list text or tooltips.
const uid = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|\b(?:call|toolu)_[\w-]+|^[\da-f]{16,}$/i;
export function workName(w: Partial<WorkItem>, ...values: unknown[]) {
    for (const value of values) {
        if (typeof value !== 'string') continue;
        const line = value
            .trim()
            .split(/[\r\n]/, 1)[0]
            .trim();
        if (!line || uid.test(line)) continue;
        if (
            [w.id, w.nativeId, w.origin, w.parent, w.turnId, w.worker].some(
                id => id && (line === id || (id.length >= 8 && line.includes(id))),
            )
        )
            continue;
        return line;
    }
}

// Carry just the title across sparse legacy snapshots of the same launch.
// This is not a patch merge: status, errors and permissions remain snapshots.
export function keepWorkName<T extends Partial<WorkItem>>(previous: Partial<WorkItem>, next: T): T {
    if (
        next.worker ||
        previous.id !== next.id ||
        previous.turnId !== next.turnId ||
        workName(next, next.title)
    )
        return next;
    const title = workName(previous, previous.title);
    return title ? { ...next, title } : next;
}

export function workTitleMessage(thread: string, w: Partial<WorkItem>) {
    const title = workName(w, w.title, w.command);
    if (title && title !== thread)
        return title.length > 120 ? title.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '') + '…' : title;

    // A display number, not a key. Include the parent and launch, never a
    // list position, a mutable tool origin, or an archived navigation alias.
    const key = JSON.stringify([thread, w.turnId, w.nativeId ?? w.id]);
    let n = 2166136261;
    for (let i = 0; i < key.length; i++) n = Math.imul(n ^ key.charCodeAt(i), 16777619);
    return msg('r61Work.number', { n: ((n >>> 0) % 900000) + 100000 });
}

export const workTitle = (thread: string, w: Partial<WorkItem>, lang = language()) =>
    say(lang, workTitleMessage(thread, w));
