import fs from 'node:fs';
import path from 'node:path';
import { atomic, check } from './store';
import { tr } from '../shared/i18n';
import { cleanJournal, journalMarkdown, setNote, validDay, validNote, type Journal } from '../shared/journal';

// journal.json sits beside settings.json, so it moves and is measured with the data folder. Errors never quote a note.
export const journalFile = (root: string) => path.join(root, 'journal.json');
export function readJournal(root: string): Journal {
    const file = journalFile(root);
    let data: string;
    try {
        data = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw e;
    }
    try {
        const v: unknown = JSON.parse(data);
        if (v && typeof v === 'object' && !Array.isArray(v))
            return cleanJournal(v as Record<string, unknown>);
    } catch {
        /* set aside below */
    }
    // An unreadable file is renamed, never overwritten, so the user's own words can still be recovered by hand.
    let stamp = Date.now(),
        backup: string;
    do {
        backup = path.join(root, `journal.bad-${stamp++}.json`);
    } while (fs.existsSync(backup));
    fs.renameSync(file, backup);
    return {};
}
export function writeJournal(root: string, day: unknown, text: unknown) {
    check(validDay(day) && validNote(text));
    atomic(journalFile(root), setNote(readJournal(root), day, text));
}
export function exportJournal(root: string, file: string) {
    fs.writeFileSync(file, journalMarkdown(readJournal(root), tr('journal.fileName')), 'utf8');
}
