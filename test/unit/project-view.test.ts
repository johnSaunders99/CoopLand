import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { seed } from '../fixtures/shadow';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Shadow } from '../../src/main/shadow';
import { ProjectView, walkFiles } from '../../src/main/project-view';
import { buildTree, parents, relativePath } from '../../src/shared/project-view';
import { lineDiff } from '../../src/shared/diff-lines';
import type { Thread } from '../../src/shared/types';
import type { Point } from '../../src/shared/checkpoints';

let root: string, cwd: string, s: Service, t: Thread, g: Shadow, view: ProjectView;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/files-'));
    cwd = path.join(root, 'project');
    seed(cwd, true);
    const db = new Store(root);
    s = new Service(db, () => {});
    t = s.thread(s.create(s.project(cwd), db.settings.islands[0].id));
    g = new Shadow(root, t.project, cwd, db.settings.checkpoints);
    view = new ProjectView(s);
}, 30000);
afterEach(() => s.close());
const write = (n: string, v: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(cwd, n)), { recursive: true });
    fs.writeFileSync(path.join(cwd, n), v);
};
async function turn(change: () => void) {
    const u = uuid();
    for (const phase of ['before', 'after'] as const) {
        if (phase === 'after') change();
        const p: Point = await g.snapshot(t.id, u, phase);
        expect(p.skipped, p.detail).toBeUndefined();
        s.record(t.id, u, 'checkpoint', p);
    }
    return u;
}

test('paths and the tree: only plain relative paths, folders first', () => {
    expect(
        ['a/b.ts', 'a\\b.ts', '../x', '/etc/passwd', 'C:/x', 'a//b', 'a/./b', '', 3].map(relativePath),
    ).toEqual([
        'a/b.ts',
        'a/b.ts',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
    const tree = buildTree(['src/z.ts', 'README.md', 'src/a/b.ts', 'Src2.txt']);
    expect(tree.children.map(n => n.name)).toEqual(['src', 'README.md', 'Src2.txt']);
    expect(tree.children[0].children.map(n => [n.name, n.dir])).toEqual([
        ['a', true],
        ['z.ts', false],
    ]);
    expect(parents('a/b/c.ts')).toEqual(['a', 'a/b']);
}, 30000);

test('the listing follows git (ignored files hidden, untracked shown); a plain folder is walked without links or node_modules', async () => {
    write('ignored.txt', 'x');
    write('src/new.ts', 'export {}\n');
    const listed = await view.list(t.id);
    expect(listed.truncated).toBe(false);
    expect(listed.files).toEqual(
        expect.arrayContaining(['README.md', 'old.txt', '中文 名稱.txt', 'src/new.ts', '.gitignore']),
    );
    expect(listed.files).not.toContain('ignored.txt');
    const plain = path.join(root, 'plain');
    fs.mkdirSync(path.join(plain, 'node_modules/pkg'), { recursive: true });
    fs.mkdirSync(path.join(plain, 'docs'));
    fs.writeFileSync(path.join(plain, 'node_modules/pkg/index.js'), '');
    fs.writeFileSync(path.join(plain, 'docs/a.md'), '');
    fs.writeFileSync(path.join(plain, 'b.txt'), '');
    try {
        fs.symlinkSync(path.join(root, 'project'), path.join(plain, 'link'), 'junction');
    } catch {
        /* links may be unavailable */
    }
    expect(await walkFiles(plain)).toEqual({ files: ['b.txt', 'docs/a.md'], truncated: false });
    expect((await walkFiles(plain, 1)).truncated).toBe(true);
}, 30000);

test('reading stays inside the project and never shows binary, huge or outside files', async () => {
    write('bin.dat', Buffer.from([1, 0, 2]));
    write('big.txt', 'x'.repeat(1024 * 1024 + 1));
    write('bom.txt', '\uFEFFhi\r\n');
    expect(await view.read(t.id, 'bom.txt')).toEqual({ text: 'hi\r\n' });
    expect(await view.read(t.id, 'bin.dat')).toEqual({ binary: true });
    expect(await view.read(t.id, 'big.txt')).toEqual({ tooBig: 1024 * 1024 + 1 });
    expect(await view.read(t.id, 'gone.txt')).toEqual({ missing: true });
    expect(await view.read(t.id, 'src')).toEqual({ missing: true });
    for (const bad of ['../outside.txt', 'C:/Windows/win.ini', '/etc/hosts', 'a/../../x'])
        await expect(view.read(t.id, bad)).rejects.toThrow();
    const outside = path.join(root, 'secret.txt');
    fs.writeFileSync(outside, 'secret');
    let linked = true;
    try {
        fs.symlinkSync(root, path.join(cwd, 'out'), 'junction');
    } catch {
        linked = false;
    }
    if (linked) expect(await view.read(t.id, 'out/secret.txt')).toEqual({ link: true });
}, 30000);

test('changed files and both sides come from the shadow checkpoints, not the project .git', async () => {
    expect((await s.checkpoints.changes(t.id)).reason).toBeTruthy();
    const head = fs.readFileSync(path.join(cwd, '.git', 'HEAD'), 'utf8');
    const u1 = await turn(() => {
        write('README.md', 'one\r\nTWO\r\nthree\r\n');
        write('src/new.ts', 'a\nb\n');
    });
    const u2 = await turn(() => {
        fs.unlinkSync(path.join(cwd, 'old.txt'));
        write('src/new.ts', 'a\nb\nc\n');
    });
    const all = await s.checkpoints.changes(t.id);
    expect(Object.fromEntries(all.rows.map(r => [r.path, r.status]))).toEqual({
        'README.md': 'modified',
        'old.txt': 'deleted',
        'src/new.ts': 'added',
    });
    expect(all.overlap).toEqual([]);
    // Whole conversation: the first checkpoint only; the view diffs it against the file now.
    const start = await s.checkpoints.sides(t.id, '', 'README.md');
    expect(start).toEqual({ before: { text: 'one\r\ntwo\r\n' } });
    expect(lineDiff(start.before.text!, 'one\r\nTWO\r\nthree\r\n').marks).toEqual([
        undefined,
        'modified',
        'added',
    ]);
    expect(await s.checkpoints.sides(t.id, '', 'src/new.ts')).toEqual({ before: { missing: true } });
    // One turn: its own before and after.
    expect(await s.checkpoints.sides(t.id, u2, 'src/new.ts')).toEqual({
        before: { text: 'a\nb\n' },
        after: { text: 'a\nb\nc\n' },
    });
    expect(await s.checkpoints.sides(t.id, u1, 'old.txt')).toEqual({
        before: { text: 'old\n' },
        after: { text: 'old\n' },
    });
    expect(await s.checkpoints.sides(t.id, u2, 'old.txt')).toEqual({
        before: { text: 'old\n' },
        after: { missing: true },
    });
    await expect(s.checkpoints.sides(t.id, u1, '../x')).rejects.toThrow();
    await expect(s.checkpoints.sides(t.id, 'not a turn', 'README.md')).rejects.toThrow();
    expect(fs.readFileSync(path.join(cwd, '.git', 'HEAD'), 'utf8')).toBe(head);
}, 30000);

test('another conversation working in the same span is named', async () => {
    const other = s.thread(s.create(t.project, s.db.settings.islands[0].id)),
        u = uuid();
    s.record(other.id, u, 'turn.started', {});
    await turn(() => write('README.md', 'x\n'));
    s.record(other.id, u, 'turn.ended', { status: 'completed' });
    expect((await s.checkpoints.changes(t.id)).overlap).toEqual([s.island(other.island).name]);
}, 30000);
