// RC1 R1 independent acceptance regression for MEDIA1-A + the TASK2-D media split.
// Checks the reply-image path gate (renderer), the main-process ProjectView.image
// boundary with a real Service, and the Markdown "blocked vs unavailable" feedback
// split. Product code is not modified.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { ProjectView } from '../../src/main/project-view';
import { islandPng } from '../../src/main/island-png';
import { actionPath } from '../../src/shared/project-view';
import { imageMax } from '../../src/shared/attachments';
import { replyImagePath } from '../../src/renderer/reply-image';
import { Markdown } from '../../src/renderer/markdown';
import { LanguageContext } from '../../src/renderer/language';
import { t, tr } from '../../src/shared/i18n';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const live = new Set<Service>();
afterEach(() => {
    for (const s of live) if (!s.closing) s.close();
    live.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function mediaSetup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/rc1-media-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    live.add(s);
    const project = s.project(dir);
    const [codex, native] = db.settings.islands;
    const thread = s.create(project, native.id);
    const view = new ProjectView(s);
    return { s, dir, project, thread, view };
}

test('replyImagePath：解碼一次後只在工作區邊界內放行，額外反例與跨層契約', () => {
    const root = 'E:\\My App';
    // Accepted: hash fragments, drive-letter case, percent-encoded segments, backslashes.
    expect(replyImagePath('E:/My App/a.png#preview', root)).toBe('a.png');
    expect(replyImagePath('e:/my app/art/%E5%9C%96.PNG', root)).toBe('art/圖.PNG');
    expect(replyImagePath('E:\\My App\\art\\b.jpeg', root)).toBe('art/b.jpeg');
    // Rejected: dot segments even inside an absolute path, trailing slashes, sibling roots,
    // case-sensitivity on POSIX, devices, streams, UNC, and the oversized-url cap.
    for (const url of [
        'E:/My App/./art/a.png',
        'E:/My App/art/a.png/',
        'E:/My App2/a.png',
        'E:private.png',
        '//host/share/a.png',
        '\\\\host\\share\\a.png',
        'con.png',
        'a.png:stream',
        'a'.repeat(4096 * 12 + 1) + '.png',
    ])
        expect(replyImagePath(url, root), url).toBeUndefined();
    const posix = '/Volumes/Art board/';
    expect(replyImagePath('/Volumes/Art%20board/a.png', posix)).toBe('a.png');
    expect(replyImagePath('/volumes/art board/a.png', posix)).toBeUndefined();
    // Cross-layer contract: every accepted output is a safe actionPath (relative, no
    // dot/device parts) that main-process projectFile will accept verbatim.
    const accepted = ['a.png', 'art/島.PNG', 'deep/pic.webp', '100%.png'];
    for (const out of accepted) {
        const safe = actionPath(out);
        expect(safe, out).toBeDefined();
        expect(safe).not.toContain('..');
    }
});

test('ProjectView.image：缺檔、越界、外連、偽裝與超限皆拒，合法 PNG 完整往返', async () => {
    const { s, dir, thread, view } = mediaSetup();
    const png = islandPng(16);
    const target = (name: string) => path.join(dir, name);
    fs.mkdirSync(target('art'), { recursive: true });
    fs.writeFileSync(target('art/圖 1.png'), png);
    expect(await view.image(thread, 'art/圖 1.png')).toEqual({
        name: '圖 1.png',
        mime: 'image/png',
        data: png.toString('base64'),
    });
    // Missing files merge into the shared unavailable message (no path echo).
    await expect(view.image(thread, 'gone.png')).rejects.toThrow(tr('fileAction.unavailable'));
    for (const bad of [
        '../outside.png',
        path.join(dir, '..', 'outside.png'),
        'https://example.invalid/x.png',
        'data:image/png;base64,x.png',
        'art/../../x.png',
    ])
        await expect(view.image(thread, bad), String(bad)).rejects.toThrow(tr('fileAction.unavailable'));
    // Extension gate and size gate.
    fs.writeFileSync(target('notes.txt'), 'text');
    await expect(view.image(thread, 'notes.txt')).rejects.toThrow(tr('fileAction.noOpen'));
    fs.writeFileSync(target('big.png'), Buffer.alloc(imageMax + 1));
    await expect(view.image(thread, 'big.png')).rejects.toThrow(tr('attach.tooLarge'));
    // Forged content never renders: the mime must match the extension and the bytes.
    fs.writeFileSync(target('page.png'), '<img src="file:///private.png">');
    await expect(view.image(thread, 'page.png')).rejects.toThrow(tr('panel.badImage'));
    fs.writeFileSync(target('fake.jpg'), png);
    await expect(view.image(thread, 'fake.jpg')).rejects.toThrow(tr('panel.badImage'));
    // The shared view instance stays usable after every rejection.
    expect(await view.image(thread, 'art/圖 1.png')).toMatchObject({ name: '圖 1.png' });
    s.close();
    live.delete(s);
});

test('Markdown 回覆：受阻圖片顯示 blocked、無重新整理按鈕，可讀路徑顯示縮圖佔位', () => {
    const languages = ['zh-TW', 'en', 'ja'] as const;
    for (const lang of languages) {
        const element = createElement(Markdown, {
            thread: 't',
            reply: 'turn:m',
            workspace: '/app',
            text: '![x](https://example.invalid/a.png)',
        });
        const html = renderToStaticMarkup(createElement(LanguageContext.Provider, { value: lang }, element));
        expect(html).toContain(t(lang, 'replyImage.blocked'));
        expect(html).toContain(t(lang, 'fileAction.unavailable'));
        expect(html).not.toContain('example.invalid');
        expect(html).not.toContain(t(lang, 'files.refresh'));
        expect(html).not.toMatch(/<img/i);
    }
    // Mixed reply: the readable image renders a placeholder, the blocked one a note.
    const html = renderToStaticMarkup(
        createElement(
            LanguageContext.Provider,
            { value: 'zh-TW' },
            createElement(Markdown, {
                thread: 't',
                reply: 'turn:m',
                workspace: '/app',
                text: '![ok](art/a.png)\n\n![bad](https://example.invalid/x.png)',
            }),
        ),
    );
    expect(html).toContain('picture-placeholder');
    expect(html).toContain('ok');
    expect(html).toContain(tr('replyImage.blocked'));
    expect(html).not.toContain('example.invalid');
});

test('Markdown：使用者文字與無來源內容不自動讀圖，一般連結不洩漏路徑', () => {
    // User text (no reply) keeps the plain alt text and never asks for an image.
    const userHtml = renderToStaticMarkup(
        createElement(Markdown, {
            thread: 't',
            text: '![a](x.png)',
        }),
    );
    expect(userHtml).toContain('a');
    expect(userHtml).not.toContain('picture-placeholder');
    expect(userHtml).not.toMatch(/<img/i);
    // A workspace-relative image without a reply context also renders nothing.
    const plainHtml = renderToStaticMarkup(
        createElement(Markdown, {
            thread: 't',
            reply: 'turn:m',
            workspace: '',
            text: '![a](art/a.png)',
        }),
    );
    expect(plainHtml).not.toContain('picture-placeholder');
});
