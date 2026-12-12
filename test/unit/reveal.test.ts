import { expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { inside, revealTarget } from '../../src/main/reveal';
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
test('no openPath invocation anywhere in src and neither IPC method is authorized for float', () => {
    const scan = (dir: string) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, f.name);
            if (f.isDirectory()) scan(file);
            else if (/\.[jt]sx?$/.test(f.name))
                expect(fs.readFileSync(file, 'utf8')).not.toMatch(/\bopenPath\s*\(/);
        }
    };
    scan('src');
    for (const k of ['reveal', 'receipt']) {
        expect(allowedAction('float', true, 'page#float', 'page', k)).toBe(false);
        expect(allowedAction('main', true, 'page', 'page', k)).toBe(true);
    }
});
