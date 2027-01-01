import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Thumbnail } from '../../src/renderer/attachment-pictures';
import { replyImagePath, replyRoot } from '../../src/renderer/reply-image';
import { Markdown } from '../../src/renderer/markdown';
import { islandPng } from '../../src/main/island-png';
import { checkedImage } from '../../src/main/chat-images';
import { languages, t } from '../../src/shared/i18n';
import { LanguageContext } from '../../src/renderer/language';
import type { Snapshot, Thread } from '../../src/shared/types';

test.each([
    ['art/first%20try.jpg', 'art/first try.jpg'],
    ['./art/sheet.webp', 'art/sheet.webp'],
    ['.\\art\\sheet.webp', 'art/sheet.webp'],
    ['E:\\My App\\art\\%E5%B3%B6.PNG', 'art/島.PNG'],
    ['e:/my%20app/pic%23a.JPEG#preview', 'pic#a.JPEG'],
    ['/E:/My%20App/a.png', 'a.png'],
    ['file:///E:/My%20App/100%25.png', '100%.png'],
    ['E%3A%5CMy%20App%5Cdeep%5Cpic.webp', 'deep/pic.webp'],
])('only a decoded workspace-relative image reaches the bridge: %s', (url, expected) => {
    expect(replyImagePath(url, 'E:\\My App')).toBe(expected);
});

test('POSIX roots use exact path segments, not case folding or sibling prefixes', () => {
    const root = '/Volumes/Art board/';
    expect(replyImagePath('file:///Volumes/Art%20board/a.jpeg', root)).toBe('a.jpeg');
    expect(replyImagePath('/Volumes/Art board/圖.png', root)).toBe('圖.png');
    for (const url of ['/Volumes/art board/a.jpg', '/Volumes/Art board-2/a.png', 'D:/a.png', '/tmp/a.png'])
        expect(replyImagePath(url, root)).toBeUndefined();
});

test('no network, drive-relative, traversal, device, stream, internal, unsupported or ambiguous image', () => {
    for (const url of [
        'E:/My App2/other.png',
        'E:private.png',
        'C:/art.png',
        '/tmp/pic.png',
        '\\\\server\\a.png',
        '//server/share/a.png',
        'file://host/share/a.png',
        'file:////server/share/a.png',
        '%5c%5cserver%5ca.png',
        'E:/My App//host/a.png',
        'http://example.invalid/x.png',
        'https%3A%2F%2Fexample.invalid/x.jpg',
        'data:image/png;base64,a.png',
        'blob:a.png',
        'javascript:x.png',
        'a.lnk/x.png',
        'a.url/x.png',
        'x.txt:y.jpg',
        'con.png',
        'a./x.png',
        'a%20/x.png',
        'a%00.png',
        'a%0a.png',
        '%E2%80%AE.png',
        'a%FF.png',
        '%252e%252e%252fa.png',
        '../x.png',
        'folder\\..\\x.png',
        '%2E.%5cx.png',
        'E:/My App/../a.png',
        '.git/x.png',
        'a.svg',
        'a.html',
        'a.gif',
        'a.png?x.png',
        'a.png.exe',
        'a'.repeat(4096) + '.png',
    ])
        expect(replyImagePath(url, 'E:/My App'), url).toBeUndefined();
    expect(replyImagePath('a.png', '')).toBeUndefined();
    expect(replyImagePath('a.png', '\\\\host\\share')).toBeUndefined();
});

test('the source thread owns its root, including delegated and removed worktrees; no extra folders', () => {
    const parent = { id: 'p', project: 'a', task: 'task', assignment: 'slot' } as Thread;
    const worker = { project: 'a', delegatedFrom: { thread: 'p' } } as Thread;
    const worktree = { folder: '/job', state: 'active' };
    const snapshot = {
        state: {
            threads: [parent, worker],
            projects: [{ id: 'a', path: '/project', extra: ['/extra'] }],
            tasks: [{ id: 'task', assignments: [{ id: 'slot', worktree }] }],
        },
    } as unknown as Snapshot;
    expect(replyRoot(snapshot, { project: 'a' } as Thread)).toBe('/project');
    expect(replyRoot(snapshot, worker)).toBe('/job');
    expect(replyImagePath('/extra/a.png', replyRoot(snapshot, worker))).toBeUndefined();
    worktree.state = 'removed';
    expect(replyRoot(snapshot, parent)).toBe('');
    expect(replyRoot(snapshot, worker)).toBe('');
    expect(replyRoot(snapshot, { project: 'gone' } as Thread)).toBe('');
});

test('only checked bytes become the shared thumbnail source; reply alt stays text', () => {
    const data = islandPng(16).toString('base64');
    const image = checkedImage({ name: 'sample.png', data, mime: 'image/png' });
    const html = renderToStaticMarkup(createElement(Thumbnail, { image, alt: '<sample>', open() {} }));
    expect(html).toContain('src="data:image/png;base64,' + data + '"');
    expect(html).toContain('alt="&lt;sample&gt;"');
    expect(html).not.toContain('<sample>');
});

test('an invalid source has localized feedback in all eight languages', () => {
    for (const lang of languages) {
        const element = createElement(Markdown, {
            thread: 't',
            reply: 'turn:m',
            workspace: '/app',
            text: '![unsafe](file:///tmp/a.png)',
        });
        const html = renderToStaticMarkup(createElement(LanguageContext.Provider, { value: lang }, element));
        expect(html).toContain(t(lang, 'fileAction.unavailable'));
        expect(html).not.toMatch(/<img|<button|\/tmp/);
    }
});
