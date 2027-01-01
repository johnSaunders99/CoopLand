import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inside, revealTarget } from '../../src/main/reveal';
import { openProjectFolder } from '../../src/main/project-folder';
import { allowedAction } from '../../src/main/float-rules';
import { tempDir } from '../fixtures/temp-dir';
test('path boundaries are component-based, local and case insensitive, including the real target', () => {
    const root = 'C:\\Work';
    for (const p of ['C:\\WORK\\x', 'c:\\work']) expect(inside(root, p)).toBe(true);
    for (const p of [
        'C:\\work2\\x',
        'C:\\work\\..\\x',
        'D:\\work',
        '\\\\host\\share',
        'C:\\external\\linked-file',
    ])
        expect(inside(root, p)).toBe(false);
});
test('select existing file or nearest existing directory, fail closed on external junction', () => {
    const dir = tempDir(path.resolve('.cache/test/flow-path-')),
        root = path.join(dir, 'project'),
        other = path.join(dir, 'other');
    fs.mkdirSync(root);
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(root, 'ok'), '');
    expect(revealTarget(root, 'ok')).toEqual({
        revealed: 'file',
        path: fs.realpathSync.native(path.join(root, 'ok')),
    });
    expect(revealTarget(root, 'removed/deeper/file')).toEqual({
        revealed: 'parent',
        path: fs.realpathSync.native(root),
    });
    fs.symlinkSync(other, path.join(root, 'junction'), 'junction');
    for (const raw of ['../other', 'junction/missing', '\\\\host\\share', 'x'.repeat(4097)])
        expect(() => revealTarget(root, raw)).toThrow();
});
test('open only a registered, still local project directory, never a file, bundle or redirected path', async () => {
    const dir = fs.realpathSync.native(tempDir(path.resolve('.cache/test/project-folder-'))),
        target = path.join(dir, 'project one'),
        file = path.join(dir, 'run.cmd'),
        bundle = path.join(dir, 'test.app'),
        link = path.join(dir, 'link'),
        project = { id: randomUUID(), path: target, name: 'project one' },
        shell = { openPath: vi.fn(async (_path: string) => '') };
    fs.mkdirSync(target);
    fs.mkdirSync(bundle);
    fs.writeFileSync(file, '');
    fs.symlinkSync(target, link, 'junction');
    for (const key of [null, target, randomUUID(), { id: project.id }])
        await expect(openProjectFolder([project], key, shell)).rejects.toThrow();
    for (const p of [file, bundle, link, path.join(dir, 'missing'), '.', '\\\\host\\share'])
        await expect(openProjectFolder([{ ...project, path: p }], project.id, shell)).rejects.toThrow();
    const simulate = vi.fn();
    await openProjectFolder([project], project.id, shell, simulate);
    expect(simulate).toHaveBeenCalledWith(target);
    expect(shell.openPath).not.toHaveBeenCalled();
    await openProjectFolder([project], project.id, shell);
    expect(shell.openPath).toHaveBeenCalledWith(target + path.sep);
    shell.openPath.mockResolvedValueOnce('failed');
    await expect(openProjectFolder([project], project.id, shell)).rejects.toThrow();
});
test('only the project folder and checked document openers may use openPath and no file IPC is authorized for float', () => {
    const openers: string[] = [];
    const scan = (dir: string) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, f.name);
            if (f.isDirectory()) scan(file);
            else if (/\.[jt]sx?$/.test(f.name))
                for (const _ of fs.readFileSync(file, 'utf8').matchAll(/\bopenPath\s*\(/g))
                    openers.push(file);
        }
    };
    scan('src');
    // ProjectView.action enforces canOpenFile before handing off to project-file-actions.
    expect(openers.sort()).toEqual(
        ['project-file-actions.ts', 'project-folder.ts'].map(f => path.join('src', 'main', f)),
    );
    for (const k of ['reveal', 'receipt', 'openProjectFolder', 'projectExtra', 'files.action']) {
        expect(allowedAction('float', true, 'page#float', 'page', k)).toBe(false);
        expect(allowedAction('main', true, 'page', 'page', k)).toBe(true);
    }
});
