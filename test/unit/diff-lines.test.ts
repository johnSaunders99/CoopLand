import { expect, test } from 'vitest';
import { lineDiff, splitLines } from '../../src/shared/diff-lines';

const lines = (...xs: string[]) => xs.join('\n') + '\n';

test('splitLines drops the final newline and normalizes CRLF', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\r\nb\r\n')).toEqual(['a', 'b']);
    expect(splitLines('a\n\nb')).toEqual(['a', '', 'b']);
});

test('added, modified and removed lines are marked on the after text', () => {
    const d = lineDiff(
        lines('one', 'two', 'three', 'four', 'five'),
        lines('one', 'TWO', 'three', 'new', 'four'),
    );
    expect(d.marks).toEqual([undefined, 'modified', undefined, 'added', undefined]);
    expect(d.removed).toEqual([
        { at: 1, lines: ['two'], replaced: true },
        { at: 5, lines: ['five'], replaced: false },
    ]);
    expect([d.added, d.deleted, d.first, d.coarse]).toEqual([2, 2, 1, undefined]);
});

test('a new file is all added; an unchanged file has no marks', () => {
    const fresh = lineDiff(null, lines('a', 'b'));
    expect([fresh.marks, fresh.removed, fresh.added, fresh.first]).toEqual([['added', 'added'], [], 2, 0]);
    const same = lineDiff(lines('a', 'b'), 'a\r\nb\r\n');
    expect([same.marks, same.removed, same.first]).toEqual([[undefined, undefined], [], undefined]);
});

test('removing everything leaves one removal at the start', () => {
    const d = lineDiff(lines('x', 'y'), '');
    expect([d.marks, d.removed, d.deleted]).toEqual([[], [{ at: 0, lines: ['x', 'y'], replaced: false }], 2]);
});

test('interleaved edits keep the shared lines unmarked', () => {
    const before = Array.from({ length: 200 }, (_, i) => 'line ' + i),
        after = before.map((l, i) => (i % 10 === 3 ? l + ' changed' : l));
    after.splice(50, 0, 'inserted');
    const d = lineDiff(before.join('\n'), after.join('\n'));
    expect(d.marks.filter(Boolean).length).toBe(21);
    expect(d.marks[50]).toBe('added');
    expect(d.marks[3]).toBe('modified');
    expect(d.removed.every(r => r.replaced && r.lines.length === 1)).toBe(true);
    expect([d.added, d.deleted]).toEqual([21, 20]);
});

test('too many differences fall back to one replaced block', () => {
    const a = Array.from({ length: 60 }, (_, i) => 'a' + i).join('\n'),
        b = Array.from({ length: 60 }, (_, i) => 'b' + i).join('\n');
    const d = lineDiff('keep\n' + a + '\nend', 'keep\n' + b + '\nend', 10);
    expect(d.coarse).toBe(true);
    expect(d.marks[0]).toBeUndefined();
    expect(d.marks.slice(1, 61).every(m => m === 'modified')).toBe(true);
    expect(d.removed).toEqual([{ at: 1, lines: a.split('\n'), replaced: true }]);
});
