import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { locate } from '../../src/main/providers/wire';
import { pathFor, escapes, windowsPath } from '../../src/main/path-for';
import { inside } from '../../src/main/reveal';
import { pathLabel } from '../../src/main/providers/normalize';
import { acpPath } from '../../src/main/providers/acp-turn';
import { parseShellPath, mergePath, macDirs } from '../../src/main/providers/shell-path';
import { macStub } from '../../src/main/shadow';
import { agents, agentFor, installCommand, isAgy } from '../../src/shared/agents';
import { defaults, validIsland } from '../../src/main/store';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const pretend = (value: string) => Object.defineProperty(process, 'platform', { ...platform, value });
afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    vi.unstubAllEnvs();
});

test('a path keeps the rules of the system that wrote it', () => {
    expect(pathFor('C:\\Work', 'darwin')).toBe(path.win32);
    expect(pathFor('\\\\host\\share', 'darwin')).toBe(path.win32);
    expect(pathFor('/Users/me/work', 'win32')).toBe(path.posix);
    expect(pathFor('src/x.ts', 'win32')).toBe(path.win32);
    expect(pathFor('src/x.ts', 'darwin')).toBe(path.posix);
    expect([
        windowsPath('c:/x'),
        windowsPath('//host/share'),
        windowsPath('/Users/me'),
        windowsPath('C:'),
    ]).toEqual([true, true, false, false]);
    expect([
        escapes(path.posix, '..'),
        escapes(path.posix, '../x'),
        escapes(path.posix, '..x'),
        escapes(path.posix, 'a/../b'),
        escapes(path.win32, '..\\x'),
        escapes(path.win32, 'D:\\x'),
    ]).toEqual([true, true, false, false, true, true]);
});

test('macOS project paths stay inside their folder by whole components', () => {
    const root = '/Users/me/work';
    for (const p of ['/Users/me/work', '/Users/me/work/src/x.ts']) expect(inside(root, p)).toBe(true);
    for (const p of [
        '/Users/me/work2/x',
        '/Users/me/work/../x',
        '/Users/me',
        '//host/share',
        'relative/x',
        '/Users/me/work/\0',
    ])
        expect(inside(root, p)).toBe(false);
    // Windows fixtures still replay with Windows rules on any system.
    expect(inside('C:\\Work', 'c:\\work\\x')).toBe(true);
});

test('tool paths on macOS are shown relative to the project', () => {
    const cwd = '/Users/me/work';
    expect(pathLabel(cwd, '/Users/me/work/src/a.ts')).toBe('src/a.ts');
    expect(pathLabel(cwd, 'src/a.ts')).toBe('src/a.ts');
    expect(pathLabel(cwd, '/Users/me/work')).toBe('.');
    expect(pathLabel(cwd, '/etc/hosts')).toBe('/etc/hosts');
    expect(pathLabel(cwd, '../other/b.ts')).toBe('/Users/me/other/b.ts');
    expect(pathLabel('C:\\Work', 'C:\\Work\\src\\a.ts')).toBe('src\\a.ts');
    // macOS reports /var paths that really live under /private/var: map them back into the project.
    const project = '/private/var/x/work',
        real = (p: string) => {
            if (p === '/var/x/work/src') return '/private/var/x/work/src';
            throw Error('missing');
        };
    expect(acpPath(project, '/var/x/work/src/new.ts', real)).toBe('/private/var/x/work/src/new.ts');
    expect(acpPath(project, 'src/new.ts', real)).toBe('/private/var/x/work/src/new.ts');
    expect(acpPath(project, '/etc/hosts', real)).toBe('/etc/hosts');
});

test('the login shell PATH is read between markers and merged in front once', () => {
    const m = '__COOPLAND_PATH__';
    expect(parseShellPath(`Last login: today\n${m}/opt/homebrew/bin:/usr/bin${m}`)).toBe(
        '/opt/homebrew/bin:/usr/bin',
    );
    expect(parseShellPath(`${m}a${m} noise ${m}/x/bin${m}`)).toBe('/x/bin');
    for (const out of ['', `${m}/x`, `${m}${m}`, `${m}/a\n/b${m}`, `${m}/a\0${m}`])
        expect(parseShellPath(out)).toBeUndefined();
    expect(mergePath('/usr/bin:/bin', '/opt/homebrew/bin:/usr/bin')).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    expect(mergePath('', '/a::/b')).toBe('/a:/b');
    expect(macDirs('/Users/me')[0]).toBe('/Users/me/.local/bin');
    expect(macDirs('/Users/me')).toEqual(expect.arrayContaining(['/opt/homebrew/bin', '/usr/local/bin']));
    expect(macDirs('')).toEqual(['/opt/homebrew/bin', '/usr/local/bin']);
});

test('each system copies its own install command, and only verified ones', () => {
    const claude = agentFor('claude')!;
    expect(installCommand(claude, 'win32')).toBe(claude.command);
    expect(installCommand(claude, 'darwin')).toBe('curl -fsSL https://claude.ai/install.sh | bash');
    for (const a of agents) {
        const mac = installCommand(a, 'darwin');
        if (a.command?.startsWith('npm ')) expect(mac).toBe(a.command);
        if (mac) expect(mac).toMatch(/^(?:npm |curl -fsSL https:\/\/)/);
        expect(mac ?? '').not.toMatch(/powershell|irm |iex|\.exe|\.cmd/i);
    }
});

test('Antigravity is recognised by its macOS binary name too', () => {
    const i = { provider: 'acp' as const, args: ['acp'], preset: undefined };
    expect(isAgy({ ...i, exe: '/Users/me/.local/bin/agy' })).toBe(true);
    expect(isAgy({ ...i, exe: 'C:\\tools\\agy.exe' })).toBe(true);
    expect(isAgy({ ...i, exe: '/Users/me/.local/bin/agyx' })).toBe(false);
});

test('island executables need a Windows extension only on Windows', () => {
    const i = { ...defaults().islands[0], exe: '/Users/me/.local/bin/claude' };
    pretend('darwin');
    expect(() => validIsland(i)).not.toThrow();
    pretend('win32');
    expect(() => validIsland(i)).toThrow();
    // store.ts checks that a path is absolute with the rules of the system it runs on.
    expect(() =>
        validIsland({
            ...i,
            exe: platform.value === 'win32' ? 'C:\\tools\\claude.exe' : '/opt/tools/claude.exe',
        }),
    ).not.toThrow();
});

test('the macOS git stub is only trusted when developer tools are installed', () => {
    expect(macStub('/usr/bin/git', 'darwin')).toBe(true);
    expect(macStub('/opt/homebrew/bin/git', 'darwin')).toBe(false);
    expect(macStub('/usr/bin/git', 'linux')).toBe(false);
    expect(macStub('C:\\Program Files\\Git\\cmd\\git.exe', 'win32')).toBe(false);
});

test('macOS finds agent CLIs in the installer folders even when PATH is minimal', () => {
    const home = tempDir(path.resolve('.cache/test/mac-home-')),
        bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    for (const name of ['agy', 'claude']) fs.writeFileSync(path.join(bin, name), '');
    vi.stubEnv('PATH', '');
    vi.stubEnv('LOCALAPPDATA', '');
    vi.stubEnv('USERPROFILE', '');
    vi.stubEnv('HOME', home);
    pretend('darwin');
    const i = defaults().islands[0];
    expect(locate({ ...i, provider: 'acp', args: ['acp'], preset: 'antigravity' })).toBe(
        path.join(bin, 'agy'),
    );
    expect(locate({ ...i, provider: 'claude', args: [], preset: 'claude' })).toBe(path.join(bin, 'claude'));
    expect(locate({ ...i, provider: 'acp', args: ['acp'], preset: 'kiro' })).toBeNull();
});
