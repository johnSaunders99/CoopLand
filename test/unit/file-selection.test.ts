import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { changeStarts, Code, lineQuote } from '../../src/renderer/files-code';
import { ImageView } from '../../src/renderer/files-actions';
import { lineDiff, splitLines } from '../../src/shared/diff-lines';

test('reverse drag and keyboard selections quote full original lines, without the gutter or CRLF', () => {
    const lines = splitLines('one\r\n\tsecond\r\n\r\n  fourth\r\n');
    expect(lineQuote(lines, { anchor: 4, cursor: 2 })).toEqual({
        start: 2,
        end: 4,
        text: '\tsecond\n\n  fourth',
    });
    expect(lineQuote(lines, { anchor: 1, cursor: 1 })).toEqual({ start: 1, end: 1, text: 'one' });
    expect(lineQuote(lines, { anchor: 0, cursor: 3 })).toBeUndefined();
    expect(lineQuote(lines, { anchor: 2, cursor: 5 })).toBeUndefined();
    expect(lineQuote(lines, { anchor: 2.1, cursor: 4 })).toBeUndefined();
    expect(lineQuote([], { anchor: 1, cursor: 1 })).toBeUndefined();
});

test('diff navigation treats a replacement with additional lines as one stop and keeps trailing deletions', () => {
    const diff = lineDiff('same\nold\nkeep\ngone\n', 'same\nnew\nanother\nkeep\n');
    expect(changeStarts(diff)).toEqual([1, 4]);
    expect(changeStarts(lineDiff(null, 'a\nb\nc\n'))).toEqual([0]);
    expect(changeStarts(lineDiff('a\n', 'a\n'))).toEqual([]);
    expect(changeStarts()).toEqual([]);
});

test('a file citation can target a numbered line before any annotation is started', () => {
    const text = 'alpha\nbeta\n';
    const markup = renderToStaticMarkup(
        createElement(Code, {
            thread: 't',
            path: 'a.ts',
            scope: '',
            text,
            wrap: false,
            focus: { line: 2 },
            diff: lineDiff('alpha\nold\n', text),
            quote: () => {},
        }),
    );
    expect(markup).toContain('data-line="2" data-mark="modified" data-target="true"');
    expect(markup).toContain('data-testid="removed-lines"');
    expect(markup).not.toContain('data-testid="file-quote"');
});

test('image view uses embedded image data, not a disk or network URL, and waits for decode before attaching', () => {
    const image = { name: 'picture.png', mime: 'image/png' as const, data: 'AA==' };
    const markup = renderToStaticMarkup(
        createElement(ImageView, { image, path: 'art/picture.png', attachImage: () => {} }),
    );
    expect(markup).toContain('src="data:image/png;base64,AA=="');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*data-testid="file-attach"/);
    expect(markup).not.toContain('file://');
});
