import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { setLanguage, t } from '../../src/shared/i18n';
import { cleanJournal, dayKey, journalMarkdown, journalMax, setNote } from '../../src/shared/journal';
import { exportJournal, journalFile, readJournal, writeJournal } from '../../src/main/journal';

// 手記: the user's own day notes in the work chronicle. Stored only in journal.json in the data folder.
const folder = () => {
    fs.mkdirSync(path.resolve('.cache/test'), { recursive: true });
    return tempDir(path.resolve('.cache/test/journal-'));
};

test('notes round-trip through journal.json in the data folder; a blank note is dropped', () => {
    const root = folder();
    expect(readJournal(root)).toEqual({});
    writeJournal(root, '2026-12-11', '今天把手記做好了。');
    writeJournal(root, '2026-12-03', 'first\nsecond line');
    expect(journalFile(root)).toBe(path.join(root, 'journal.json'));
    expect(readJournal(root)).toEqual({
        '2026-12-03': 'first\nsecond line',
        '2026-12-11': '今天把手記做好了。',
    });
    expect(Object.keys(JSON.parse(fs.readFileSync(journalFile(root), 'utf8')))).toEqual([
        '2026-12-03',
        '2026-12-11',
    ]);
    writeJournal(root, '2026-12-03', '  \n ');
    expect(readJournal(root)).toEqual({ '2026-12-11': '今天把手記做好了。' });
    for (const [day, text] of [
        ['12/03', 'x'],
        ['2026-12-03', 1],
        ['2026-12-03', 'a\0b'],
        ['2026-12-03', 'x'.repeat(journalMax + 1)],
    ])
        expect(() => writeJournal(root, day, text)).toThrow();
    expect(readJournal(root)).toEqual({ '2026-12-11': '今天把手記做好了。' });
});

test('an unreadable journal is set aside, never overwritten', () => {
    const root = folder();
    fs.writeFileSync(journalFile(root), '{"2026-12-03": "kept bytes"');
    expect(readJournal(root)).toEqual({});
    const aside = fs.readdirSync(root).filter(n => /^journal\.bad-\d+\.json$/.test(n));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, aside[0]), 'utf8')).toBe('{"2026-12-03": "kept bytes"');
    expect(cleanJournal({ '2026-12-03': 'ok', '2026-12-04': ' ', bad: 'x', '2026-12-05': 3 })).toEqual({
        '2026-12-03': 'ok',
    });
});

test('Markdown export: title, oldest day first, trimmed notes, blank days left out', () => {
    let j = setNote({}, '2026-12-11', '  newest  ');
    j = setNote(j, '2026-12-01', 'oldest\r\nline two');
    j = setNote(j, '2026-12-05', '');
    expect(journalMarkdown({ ...j, '2026-12-07': '   ' }, 'My journal')).toBe(
        '# My journal\n\n## 2026-12-01\n\noldest\nline two\n\n## 2026-12-11\n\nnewest\n',
    );
    expect(journalMarkdown({}, 'My journal')).toBe('# My journal\n');
    const root = folder(),
        out = path.join(root, 'copy.md');
    setLanguage('zh-TW');
    writeJournal(root, '2026-12-11', 'note');
    exportJournal(root, out);
    expect(fs.readFileSync(out, 'utf8')).toBe(
        `# ${t('zh-TW', 'journal.fileName')}\n\n## 2026-12-11\n\nnote\n`,
    );
    // The export is a copy: the note stays in journal.json.
    expect(readJournal(root)).toEqual({ '2026-12-11': 'note' });
});

test('day keys are local calendar days', () => {
    expect(dayKey(new Date(2026, 11, 3, 23, 50).getTime())).toBe('2026-12-03');
    expect(dayKey(new Date(2026, 0, 9, 0, 5).getTime())).toBe('2026-01-09');
});

test('only the main-process journal IPC touches journal.json', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, f.name);
            if (f.isDirectory()) {
                if (!p.replaceAll('\\', '/').startsWith('src/renderer/assets')) walk(p);
                continue;
            }
            if (!/\.tsx?$/.test(p)) continue;
            const s = fs.readFileSync(p, 'utf8');
            if (/\b(readJournal|writeJournal|exportJournal|journalFile)\b/.test(s))
                hits.push(p.replaceAll('\\', '/'));
        }
    };
    walk('src');
    expect(hits.sort()).toEqual(['src/main/index.ts', 'src/main/journal.ts']);
});
