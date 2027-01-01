import { islandPng } from '../../src/main/island-png';
import { webcrypto, createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { checkedImage } from '../../src/main/chat-images';
import { highlight, sameSize, selection, viewport } from '../../src/renderer/media/compare';
import {
    mediaPart,
    readOriginal,
    sentSource,
    type Loaded,
    type Source,
} from '../../src/renderer/media/source';
import { createDrafts } from '../../src/renderer/perf/drafts';
import { checkBatch, imagesIn, withContext } from '../../src/renderer/draft-attachments';
import { AttachmentTray } from '../../src/renderer/attachments';
import { tr } from '../../src/shared/i18n';

// Packaging stages include src and test, not the historical comparison HTML.
// Use two valid, same-named local PNGs here; the five original V2/V3 pairs
// are exercised against the actual browser decoder in the offline review.
function fixture(badge: boolean) {
    return checkedImage({
        name: 'sheet.png',
        mime: 'image/png',
        data: islandPng(32, badge).toString('base64'),
    });
}
const v2 = fixture(false),
    v3 = fixture(true);
const bitmap = { width: 32, height: 32 } as ImageBitmap;
const size = { width: 192, height: 192 };
const zero = { x: 0, y: 0 };
const box = { x: 48, y: 0, width: 48, height: 48 };
const source = (identity: string): Source => ({ identity, thread: 'old', path: 'art/sheet.png' });
const image = vi.fn(),
    chatImages = vi.fn(),
    send = vi.fn(),
    approve = vi.fn();
const archive = vi.fn();
beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: archive });
    vi.stubGlobal('window', { coop: { projectView: { image }, chatImages, send, approve } });
    image.mockResolvedValue(v2);
    chatImages.mockResolvedValue([v2, v3]);
});
afterEach(() => {
    expect(send).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
});

test('same name and size, different bytes: content versions are stable and the index contains no paths or originals', async () => {
    const results = [];
    for (const [i, img] of [v2, v3].entries()) {
        image.mockResolvedValueOnce(img);
        const { version } = await readOriginal(source('art/sheet.png:' + i));
        results.push(version);
        expect(version).toBe(createHash('sha256').update(Buffer.from(img.data, 'base64')).digest('hex'));
        expect(archive.mock.calls.at(-1)![1]).not.toContain(img.data);
        expect(archive.mock.calls.at(-1)![1]).not.toContain('sheet');
    }
    expect(results[0]).not.toEqual(results[1]);
});

test('shared transform maps a reversed selection through zoom and pan to native pixels', () => {
    const view = viewport({ width: 240, height: 220 }, size, 2, { x: 32, y: 22 });
    expect(view).toEqual({ x: -40, y: -60, scale: 2 });
    expect(selection({ x: 152, y: 36 }, { x: 56, y: -60 }, view, size)).toEqual(box);
    expect(viewport({ width: 400, height: 192 }, size, undefined, zero)).toEqual({ x: 104, y: 0, scale: 1 });
    expect(viewport({ width: 96, height: 96 }, size, 1, { x: 200, y: -200 })).toEqual({
        x: 0,
        y: -96,
        scale: 1,
    });
});
test('selection clips to image boundaries, preserves partial pixels and rejects empty drags', () => {
    const v = { x: 50, y: 0, scale: 0.5 };
    expect(selection({ x: 49, y: 0 }, { x: 51.2, y: 999 }, v, size)).toEqual({
        x: 0,
        y: 0,
        width: 3,
        height: 192,
    });
    expect(selection(zero, { x: 30, y: 99 }, v, size)).toBeUndefined();
    expect(selection({ x: 61.1, y: 9 }, { x: 61.1, y: 100 }, v, size)).toBeUndefined();
});
test('difference highlights alpha and visible color, not invisible RGB; dimensions must match', () => {
    const a = Uint8ClampedArray.from([0, 0, 0, 0, 1, 1, 1, 255, 1, 1, 1, 255]);
    const b = Uint8ClampedArray.from([20, 20, 20, 0, 1, 1, 1, 254, 1, 2, 1, 255]);
    expect(highlight(a, b)).toBe(2);
    expect(a.slice(4, 8)).toEqual(a.slice(8));
    expect(a.slice(0, 4)).not.toEqual(a.slice(4, 8));
    expect(sameSize(size, { ...size, height: 191 })).toBe(false);
});
test('reject remote, device and traversal sources without touching the bridge', async () => {
    for (const path of [
        'https://invalid.test/p.png',
        '//host/p.png',
        '../p.png',
        'x/../p.png',
        'file:///p.png',
        'NUL.png',
        'data:image/png,abc',
        'x.svg',
    ]) {
        await expect(readOriginal({ ...source('blocked'), path } as Source)).rejects.toThrow(
            tr('replyImage.unavailable'),
        );
    }
    expect(image).not.toHaveBeenCalled();
    expect(chatImages).not.toHaveBeenCalled();
});
test('archived image from an earlier relay: text only by default, no history replay, removable as one item', async () => {
    const drafts = createDrafts();
    const s = sentSource('old', 'turn', 'sheet.png', 1);
    const loaded = { ...(await readOriginal(s)), bitmap };
    expect(loaded.image).toBe(v3);
    drafts.write('new', 'continue');
    const ref = await mediaPart(loaded, 'reference', 'review ~~~ only', { x: 8, y: 0, width: 8, height: 8 });
    drafts.attach('new', ref);
    const parts = drafts.parts('new');
    expect(imagesIn(parts)).toEqual([]);
    const payload = await withContext(drafts.read('new'), parts);
    expect(payload).toContain('x=8, y=0, w=8, h=8 px');
    expect(payload).toContain(loaded.version);
    expect(payload).toContain('review ~~~ only');
    expect(payload).not.toContain(v3.data);
    expect(chatImages).toHaveBeenLastCalledWith('old', 'turn');
    expect(image).not.toHaveBeenCalled();
    drafts.detach('new', [ref]);
    expect(drafts.parts('new')).toHaveLength(0);
    expect(drafts.read('new')).toBe('continue');
});
test('explicit original is byte-identical; its text has no project directory and no second copy of the bytes', async () => {
    const original = { ...(await readOriginal(source('explicit'))), bitmap };
    const part = await mediaPart(original, 'original', 'compare');
    expect(imagesIn([part])).toEqual([v2]);
    const payload = await withContext('', [part]);
    expect(payload).toContain(original.version);
    expect(payload).not.toContain('art/');
    expect(payload).not.toContain(v2.data);
    expect(() => checkBatch([part, part, part, part], [{ size: 1 }])).toThrow(tr('attach.limit'));
});
test.each(['reference', 'original'] as const)(
    'stale %s does not follow a replacement or a later explicit refresh',
    async delivery => {
        const s = source('replace:' + delivery);
        const original = { ...(await readOriginal(s)), bitmap };
        const part = await mediaPart(original, delivery, '');
        image.mockResolvedValue(v3);
        await expect(withContext('draft', [part])).rejects.toThrow(tr('restore.fileChanged'));
        await expect(readOriginal(s)).rejects.toThrow(tr('restore.fileChanged'));
        expect((await readOriginal(s, undefined, true)).version).not.toEqual(original.version);
        await expect(withContext('', [part])).rejects.toThrow(tr('restore.fileChanged'));
    },
);
test('missing archive or mismatched attachment name never falls back to a project file', async () => {
    const s = sentSource('history', 't', 'sheet.png', 0);
    const original = { ...(await readOriginal(s)), bitmap };
    const part = await mediaPart(original, 'original', '');
    chatImages.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...v2, name: 'other.png' }]);
    for (let i = 0; i < 2; i++)
        await expect(withContext('', [part])).rejects.toThrow(tr('replyImage.unavailable'));
    expect(image).not.toHaveBeenCalled();
});
test('crop cannot fall back to sending the original when the selection is missing or invalid', async () => {
    const original: Loaded = { ...(await readOriginal(source('invalid-crop'))), bitmap };
    const small = { x: 8, y: 0, width: 8, height: 8 };
    for (const area of [
        undefined,
        { ...small, width: 0 },
        { ...small, x: -1 },
        { ...small, height: 193 },
        { ...small, y: 1.2 },
    ]) {
        await expect(mediaPart(original, 'crop', '', area)).rejects.toThrow(tr('panel.badImage'));
    }
});
test('tray shows the actual target, version and support without calling a provider', async () => {
    const item = { ...(await readOriginal(source('tray'))), bitmap };
    for (const delivery of ['reference', 'original'] as const) {
        const html = renderToStaticMarkup(
            createElement(AttachmentTray, {
                parts: [await mediaPart(item, delivery, 'note', { x: 8, y: 0, width: 8, height: 8 })],
                recipient: 'seat-2',
                support: false,
                busy: false,
                remove() {},
                reference() {},
                revisit() {},
            }),
        );
        expect(html).toContain('seat-2');
        expect(html).toContain(item.version);
        expect(html).toContain(tr(delivery === 'reference' ? 'media.textOnly' : 'attach.unsupported'));
        expect(html.includes('data:image/')).toBe(delivery === 'original');
    }
});

test('a failed or oversized crop never creates an attachment or allocates base64', async () => {
    const original = { ...(await readOriginal(source('crop-size'))), bitmap };
    const area = { x: 2, y: 4, width: 7, height: 11 };
    const drawImage = vi.fn();
    const read = vi.fn();
    vi.stubGlobal('FileReader', read);
    for (const blob of [null, { type: 'image/png', size: 0 }, { type: 'image/png', size: 6 * 1024 * 1024 }]) {
        const canvas = {
            width: 0,
            height: 0,
            toBlob: (callback: (b: unknown) => void) => callback(blob),
            getContext: () => ({ drawImage, canvas }),
        };
        vi.stubGlobal('document', { createElement: () => canvas });
        await expect(mediaPart(original, 'crop', '', area)).rejects.toThrow(
            tr(blob?.size ? 'attach.tooLarge' : 'panel.badImage'),
        );
        expect(canvas).toMatchObject({ width: 7, height: 11 });
        expect(drawImage).toHaveBeenCalledWith(bitmap, -2, -4);
        expect(read).not.toHaveBeenCalled();
    }
});

test('the same project path in different replies can name different versions without rebasing old drafts', async () => {
    const first = await readOriginal(source('first'));
    image.mockResolvedValue(v3);
    const second = await readOriginal(source('second'));
    expect(first.version).not.toBe(second.version);
    await expect(readOriginal(source('first'))).rejects.toThrow(tr('restore.fileChanged'));
    const current = await mediaPart({ ...second, bitmap }, 'reference', 'new');
    const text = await withContext('review', [current]);
    expect(text).toContain('art/sheet.png');
    expect(text).toContain(second.version);
    expect(text).not.toContain(first.version);
});
