import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { tr } from '../../src/shared/i18n';
import { allowedAction } from '../../src/main/float-rules';
import {
    cancelMove,
    completeMove,
    currentFolder,
    dismissFailure,
    forgetOld,
    locationFile,
    planMove,
    readLocation,
    removeOld,
    usage,
    writeLocation,
} from '../../src/main/data-folder';

afterEach(() => {
    vi.restoreAllMocks();
});
// A default folder (home) and a separate drive-like area for targets, both under .cache/test.
function setup() {
    const base = tempDir(path.resolve('.cache/test/data-folder-')),
        home = path.join(base, 'home'),
        other = path.join(base, 'other');
    fs.mkdirSync(home);
    fs.mkdirSync(other);
    const data = (dir: string) => {
        fs.mkdirSync(path.join(dir, 'threads'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'shadow', 'p', 'objects'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
        fs.writeFileSync(path.join(dir, 'state.json'), '{"threads":[]}');
        fs.writeFileSync(path.join(dir, 'threads', 't.jsonl'), 'x'.repeat(1000));
        fs.writeFileSync(path.join(dir, 'shadow', 'p', 'objects', 'ab'), 'y'.repeat(300));
        fs.writeFileSync(path.join(dir, 'lockfile'), 'held');
    };
    return { base, home, other, data };
}
const err = (key: string) => tr(key);

test('a move is only recorded: target rules, then the pointer names source and target', () => {
    const { base, home, other, data } = setup();
    data(home);
    expect(currentFolder(home)).toEqual({ root: home });
    // An empty folder is used as is; a used one gets a CoopLand folder inside it.
    const empty = path.join(other, 'empty');
    fs.mkdirSync(empty);
    expect(planMove(home, home, empty)).toEqual({ path: empty, moveFrom: home });
    expect(currentFolder(home)).toEqual({ root: home });
    fs.writeFileSync(path.join(other, 'note.txt'), 'mine');
    expect(planMove(home, home, other)).toEqual({ path: path.join(other, 'CoopLand'), moveFrom: home });
    // The writable probe leaves nothing behind.
    expect(fs.existsSync(path.join(other, 'CoopLand'))).toBe(false);
    // Picking the drive that already holds this CoopLand folder names the current folder again.
    const drive = path.join(base, 'drive'),
        moved = path.join(drive, 'CoopLand');
    data(moved);
    expect(() => planMove(home, moved, drive)).toThrow(err('storage.err.same'));
    expect(() => planMove(home, home, home)).toThrow(err('storage.err.nested'));
    expect(() => planMove(home, home, path.join(home, 'threads'))).toThrow(err('storage.err.nested'));
    expect(() => planMove(home, path.join(other, 'deep', 'root'), path.join(other, 'deep'))).toThrow(
        err('storage.err.nested'),
    );
    for (const bad of ['relative/dir', '\\\\host\\share', '//host/share'])
        expect(() => planMove(home, home, bad)).toThrow(err('storage.err.invalid'));
    fs.mkdirSync(path.join(other, 'CoopLand'));
    fs.writeFileSync(path.join(other, 'CoopLand', 'x'), '');
    expect(() => planMove(home, home, other)).toThrow(err('storage.err.notEmpty'));
    writeLocation(home, { previous: other });
    expect(() => planMove(home, home, empty)).toThrow(err('storage.err.previous'));
    expect(forgetOld(home)).toEqual({});
    expect(fs.existsSync(locationFile(home))).toBe(false);
});

test('the next start copies everything but the lock, keeps file times and remembers the old folder', () => {
    const { home, other, data } = setup();
    data(home);
    const old = new Date('2026-01-02T03:04:05Z');
    fs.utimesSync(path.join(home, 'threads', 't.jsonl'), old, old);
    fs.writeFileSync(path.join(home, 'SingletonLock'), 'mac lock');
    const to = path.join(other, 'data');
    planMove(home, home, to);
    const done = completeMove(home);
    expect(done).toMatchObject({ root: to, moved: true, location: { path: to, previous: home } });
    expect(fs.readFileSync(path.join(to, 'threads', 't.jsonl'), 'utf8')).toBe('x'.repeat(1000));
    expect(fs.statSync(path.join(to, 'threads', 't.jsonl')).mtimeMs).toBe(old.getTime());
    for (const n of ['lockfile', 'SingletonLock', 'location.json'])
        expect(fs.existsSync(path.join(to, n))).toBe(false);
    expect(currentFolder(home)).toEqual({ root: to });
    // A later start with nothing pending opens the moved folder.
    expect(completeMove(home).root).toBe(to);
    // The old data stays until the user deletes it; the default folder keeps its pointer.
    expect(removeOld(home, to)).toBe(1000 + 300 + 2 + 14);
    expect(fs.readdirSync(home)).toEqual(['location.json']);
    expect(readLocation(home)).toEqual({ path: to });
});

test('moving back into the default folder, which may hold only its pointer', () => {
    const { home, other, data } = setup();
    const away = path.join(other, 'away');
    data(away);
    writeLocation(home, { path: away });
    expect(currentFolder(home)).toEqual({ root: away });
    planMove(home, away, home);
    expect(completeMove(home)).toMatchObject({ root: home, moved: true, location: { previous: away } });
    expect(readLocation(home)).toEqual({ previous: away });
    expect(fs.existsSync(path.join(home, 'settings.json'))).toBe(true);
    removeOld(home, home);
    expect(fs.existsSync(away)).toBe(false);
});

test('a failed copy removes only what it wrote and keeps the data where it was', () => {
    const { home, other, data } = setup();
    data(home);
    const to = path.join(other, 'fresh');
    planMove(home, home, to);
    const real = fs.cpSync;
    let n = 0;
    vi.spyOn(fs, 'cpSync').mockImplementation((...a: Parameters<typeof fs.cpSync>) => {
        if (++n === 2) throw Error('disk full');
        return real(...a);
    });
    const r = completeMove(home);
    expect(r.root).toBe(home);
    expect(r.location).toEqual({ failed: { to, reason: 'error', detail: 'disk full' } });
    expect(fs.existsSync(to)).toBe(false);
    expect(fs.existsSync(path.join(home, 'threads', 't.jsonl'))).toBe(true);
    expect(dismissFailure(home)).toEqual({});
});

test('a target that filled up before the start is left alone', () => {
    const { home, other, data } = setup();
    data(home);
    const to = path.join(other, 'later');
    planMove(home, home, to);
    fs.mkdirSync(to);
    fs.writeFileSync(path.join(to, 'someone-else.txt'), 'keep');
    expect(completeMove(home)).toMatchObject({
        root: home,
        location: { failed: { to, reason: 'notEmpty' } },
    });
    expect(fs.readFileSync(path.join(to, 'someone-else.txt'), 'utf8')).toBe('keep');
});

test('a pending move can be cancelled, and a missing folder is reported instead of recreated', () => {
    const { home, other, data } = setup();
    const away = path.join(other, 'away');
    data(away);
    writeLocation(home, { path: away });
    planMove(home, away, path.join(other, 'next'));
    expect(currentFolder(home)).toEqual({ root: away });
    expect(cancelMove(home)).toEqual({ path: away });
    fs.rmSync(away, { recursive: true });
    expect(currentFolder(home)).toEqual({ root: away, missing: away });
    expect(fs.existsSync(away)).toBe(false);
});

test('old data is deleted only when it looks like CoopLand data and is apart from the current folder', () => {
    const { home, other } = setup();
    const stranger = path.join(other, 'photos');
    fs.mkdirSync(stranger);
    fs.writeFileSync(path.join(stranger, 'a.jpg'), '');
    writeLocation(home, { previous: stranger });
    expect(() => removeOld(home, home)).toThrow(err('storage.err.notData'));
    expect(fs.existsSync(path.join(stranger, 'a.jpg'))).toBe(true);
    writeLocation(home, { previous: path.join(home, 'inner') });
    expect(() => removeOld(home, home)).toThrow(err('storage.err.nested'));
    // A pointer with unusable values is read as empty instead of trusted.
    fs.writeFileSync(
        locationFile(home),
        JSON.stringify({
            path: 'relative',
            previous: '\\\\host\\share',
            failed: { to: 'x', reason: 'boom' },
        }),
    );
    expect(readLocation(home)).toEqual({});
});

test('usage groups the data folder by what it holds', async () => {
    const { home, data } = setup();
    data(home);
    fs.mkdirSync(path.join(home, 'session', 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(home, 'session', 'Cache', 'c'), 'z'.repeat(50));
    expect(await usage(home)).toEqual({
        checkpoints: 300,
        conversations: 1000,
        raw: 0,
        cache: 50,
        other: 2 + 14 + 4,
        total: 1370,
    });
});

test('the float window can call none of the storage actions', () => {
    for (const name of [
        'storage.info',
        'storage.move',
        'storage.cancelMove',
        'storage.restart',
        'storage.removeOld',
        'storage.forgetOld',
        'storage.dismissFailure',
        'storage.clearCache',
        'storage.reveal',
    ]) {
        expect(allowedAction('float', true, 'page#float', 'page', name)).toBe(false);
        expect(allowedAction('main', true, 'page', 'page', name)).toBe(true);
    }
});
