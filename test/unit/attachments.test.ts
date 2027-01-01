import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { checkedImages, readImages, saveImages } from '../../src/main/chat-images';
import { removalFiles } from '../../src/main/thread-files';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { islandPng } from '../../src/main/island-png';
import { Codex } from '../../src/main/providers/codex';
import { imageMax, imageSupport, imageUrl } from '../../src/shared/attachments';
import { createDrafts } from '../../src/renderer/perf/drafts';
import {
    checkBatch,
    codeContext,
    fileParts,
    projectPart,
    withContext,
} from '../../src/renderer/draft-attachments';
import { tempDir } from '../fixtures/temp-dir';

let service: Service | undefined;
const image = { name: 'tile.png', mime: 'image/png', data: islandPng(16).toString('base64') } as const;
const quote = { path: 'src/file.md', start: 2, end: 3, text: '~~~\nline', note: 'edit' };
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
function setup() {
    const root = tempDir(path.resolve('.cache/test/attachments-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const s = (service = new Service(new Store(root), () => {}));
    s.db.settings.checkpoints.enabled = false;
    const island = s.db.settings.islands.find(i => i.provider === 'codex')!;
    const t = s.thread(s.create(s.project(project), island.id));
    return { root, s, island, t };
}
test('attachments move into a fresh thread without overwriting another draft or dropping later edits', () => {
    const d = createDrafts();
    d.attach('new', { image });
    const sent = d.parts('new');
    d.move('new', 'x', true);
    expect(d.parts('x')).toBe(sent);
    expect(d.parts('new')).toHaveLength(0);
    d.attach('x', { quote, thread: 'x' });
    d.write('x', 'second');
    d.attach('y', { image });
    d.move('x', 'y');
    d.remove('x', 'first');
    d.detach('x', sent);
    expect(d.parts('x')).toEqual([{ quote, thread: 'x' }]);
    expect(d.read('x')).toBe('second');
    d.remove('x');
    expect(d.parts('x')).toHaveLength(0);
    expect(d.parts('y')).toHaveLength(1);
});
test('revalidate current lines and whole files before submit; historical quotes stay at their own revision', async () => {
    const read = vi.fn(async () => ({ text: 'a\r\n~~~\r\nline\r\n' }));
    vi.stubGlobal('window', { coop: { projectView: { read } } });
    const part = { quote, thread: 'origin' };
    const whole = projectPart('origin', 'src/file.md', await read());
    const result = await withContext('message', [part, whole]);
    expect(result).toContain('src/file.md:2–3\n~~~~\n~~~\nline\n~~~~\nedit');
    expect(read).toHaveBeenLastCalledWith('origin', quote.path);
    read.mockResolvedValue({ text: 'new' });
    for (const p of [part, whole]) await expect(withContext('', [p])).rejects.toThrow();
    const historical = { ...quote, turn: 'previous' };
    expect(await withContext('', [{ quote: historical, thread: 'origin' }])).toBe(codeContext(historical));
});
test('UTF-8 text sends a snapshot without its local folder; binary and oversized files are marked path-only', async () => {
    const pathFor = (f: File) => 'D:/private/' + f.name;
    vi.stubGlobal('window', { coop: { attachmentPath: pathFor } });
    const file = (name: string, text: string, size = text.length) =>
        ({ name, type: '', size, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as File;
    const [a, b, c] = await fileParts(
        [],
        [file('notes.ts', 'example'), file('scan.pdf', 'binary'), file('big.txt', 'hidden', 150000)],
    );
    const payload = await withContext('question', [a]);
    expect(payload).toContain('example');
    expect(payload).not.toContain('private');
    const refs = await withContext('question', [b, c]);
    expect(refs).toContain('D:/private/scan.pdf');
    expect(refs).toContain('D:/private/big.txt');
    expect(refs).not.toMatch(/binary|hidden/);
    vi.stubGlobal('window', { coop: { attachmentPath: () => '' } });
    await expect(fileParts([], [file('no.bin', '\x00')])).rejects.toThrow();
    expect(() => checkBatch([], [], 9)).toThrow();
});
test('reject bad signatures, dimensions, noncanonical data, fake names and excessive batches at the boundary', () => {
    const bytes = Buffer.from(image.data, 'base64');
    bytes.writeUInt32BE(20000, 16);
    for (const bad of [
        [],
        null,
        [...Array(5)].fill(image),
        [{ ...image, mime: 'image/jpeg' }],
        [{ ...image, data: image.data + ' ' }],
        [{ ...image, data: bytes.toString('base64') }],
        [{ ...image, name: '../file.png' }],
    ])
        expect(() => checkedImages(bad)).toThrow();
    expect(() => checkBatch([], [{ size: imageMax + 1 }])).toThrow();
    expect(() => checkBatch([{ image }], [{ size: imageMax }, { size: imageMax }])).toThrow();
    expect(checkedImages([{ ...image, path: 'extra' }])).toEqual([image]);
});
test('image sidecars cannot overwrite, follow a hard link or escape; thread cleanup visits only its own images', () => {
    const { root, t } = setup();
    const turn = randomUUID(),
        other = randomUUID();
    saveImages(root, t.id, turn, [image]);
    saveImages(root, other, turn, [image]);
    expect(() => saveImages(root, t.id, turn, [image])).toThrow();
    expect(() => readImages(root, '../outside', turn)).toThrow();
    expect(readImages(root, t.id, turn)).toEqual([image]);
    removalFiles(root, t)();
    expect(() => readImages(root, t.id, turn)).toThrow();
    expect(readImages(root, other, turn)).toEqual([image]);
    fs.linkSync(path.join(root, 'attachments', other, turn + '.json'), path.join(root, 'linked'));
    expect(() => readImages(root, other, turn)).toThrow();
});
test('service waits for acceptance, stores only labels in the timeline, and redacts all three wire formats', async () => {
    const { root, s, t } = setup();
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => {
        expect(r.images).toEqual([image]);
        r.accepted?.();
        r.n.end('completed');
    });
    await s.interactive(t.id, 'see attached', t.options, [image]);
    expect(send).toHaveBeenCalledTimes(1);
    const msg = s.db.logs[t.id].find(e => e.kind === 'message.done')!;
    expect(msg.data.images).toEqual([image.name]);
    expect(msg.turnId).toBeDefined();
    expect(readImages(root, t.id, msg.turnId!)).toEqual([image]);
    expect(JSON.stringify(s.snapshot())).not.toContain(image.data);
    s.db.settings.rawDays = 1;
    for (const block of [
        { type: 'image', url: imageUrl(image) },
        { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } },
        { type: 'image', mimeType: image.mime, data: image.data },
    ]) {
        s.db.raw(t.id, 'out', { prompt: [block] });
        s.db.raw(t.id, 'in', JSON.stringify(block));
    }
    const raw = fs.readFileSync(s.db.file('raw', t.id), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(6);
    expect(raw).not.toContain(image.data);
});
test('explicitly text-only models, commands and failed handshakes never acknowledge an image draft', async () => {
    const { s, island, t } = setup();
    const send = vi.spyOn(Codex.prototype, 'send').mockImplementation(async r => r.n.end('failed'));
    s.models[island.id] = [{ model: 'plain', default: true, images: false, efforts: [] }];
    await expect(s.interactive(t.id, 'look', t.options, [image])).rejects.toThrow();
    s.models[island.id] = [];
    await expect(s.interactive(t.id, '/compact', t.options, [image])).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expect(s.interactive(t.id, 'look', t.options, [image])).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    s.acp[island.id] = { images: true, cached: true, defaults: {}, models: [], modes: [] };
    expect(imageSupport(s, { ...island, provider: 'acp' }, '')).toBeUndefined();
});

import { checkedFiles, checkAudience } from '../../src/main/chat-images';
import { audience } from '../../src/shared/attachments';
test('discussion IPC keeps the same file, text and image limits; only explicit references carry paths', () => {
    const file = { name: 'plan.md', text: 'a'.repeat(128 * 1024) },
        ref = { name: 'big.zip', path: 'X:/project/big.zip' };
    expect(checkedFiles({ files: [file, ref], images: [image] }).files).toEqual([file, ref]);
    for (const files of [
        Array(9).fill(file),
        [{ ...file, text: file.text + 'a' }],
        [{ ...file, path: ref.path }],
        [{ ...file, name: '../plan.md' }],
    ])
        expect(() => checkedFiles({ files, images: [] })).toThrow();
    expect(() => checkedFiles({ files: [ref], images: [] }, true)).toThrow();
    expect(() => checkedFiles({ files: [], images: Array(5).fill(image) })).toThrow();
    const rows = [{ key: 'i', name: 'A', model: 'model', images: false }];
    expect(() => checkAudience(rows, true, audience(rows, true))).toThrow();
    expect(() => checkAudience(rows, false, audience(rows, false))).not.toThrow();
});
