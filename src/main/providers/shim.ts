import fs from 'node:fs';
import path from 'node:path';
import { tr } from '../../shared/i18n';
export function regular(p: string) {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}
export const pathDirs = (value = process.env.PATH || '') =>
    value
        .split(path.delimiter)
        .map(s => s.replace(/^"|"$/g, ''))
        .filter(s => path.isAbsolute(s));
// Only the final quoted path is variable. Compare the remaining file byte-for-byte
// with cmd-shim's Windows output; never evaluate a batch command or expand a variable.
const lines = (...s: string[]) => s.join('\r\n') + '\r\n';
const head = lines(
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
);
const branch = lines(
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
);
const jump = 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ';
const tail = '"%_prog%"  "%dp0%\\TARGET" %*';
const patterns = [
    lines(
        '@SETLOCAL',
        '',
        '@IF EXIST "%~dp0\\node.exe" (',
        '  @SET "_prog=%~dp0\\node.exe"',
        ') ELSE (',
        '  @SET "_prog=node"',
        '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        '',
        '"%_prog%"  "%~dp0\\TARGET" %*',
        '@ENDLOCAL',
    ),
    head + branch + lines('  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', jump + tail),
    head + branch + lines(')', '', jump + 'set PATHEXT=%PATHEXT:;.JS;=;% & ' + tail),
];
const direct = [lines('@"%~dp0\\TARGET"   %*'), head + lines('"%dp0%\\TARGET"   %*')];
const invalid = () => Error(tr('agents.badShim'));
function parseShim(source: string) {
    const match = /"(%dp0%|%~dp0)\\([a-z\d@_. +\\-]+)"( +)%\*/i.exec(source);
    if (!match) throw invalid();
    const [, base, target, spaces] = match,
        template = source.replace(match[0], `"${base}\\TARGET"${spaces}%*`);
    const ext = path.win32.extname(target).toLowerCase();
    if (direct.includes(template) && ext === '.exe') return { target, native: true };
    if (patterns.includes(template) && ['', '.js', '.mjs', '.cjs'].includes(ext))
        return { target, native: false };
    throw invalid();
}
export const shimTarget = (source: string) => parseShim(source).target;
function nodeShebang(file: string) {
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(512),
            size = fs.readSync(fd, buf, 0, buf.length, 0),
            end = buf.subarray(0, size).indexOf(10);
        if (end < 0 && size === buf.length) return false;
        return /^#![ \t]*(?:\/usr\/bin\/env[ \t]+node|(?:\/[\w.+-]+)*\/node)[ \t]*\r?$/.test(
            buf.toString('utf8', 0, end < 0 ? size : end),
        );
    } finally {
        fs.closeSync(fd);
    }
}
export function launchArgs(exe: string, args: string[], dirs = pathDirs()) {
    if (/\.bat$/i.test(exe)) throw invalid();
    if (!/\.cmd$/i.test(exe)) return { exe, args };
    if (fs.statSync(exe).size > 16384) throw invalid();
    const { target, native } = parseShim(fs.readFileSync(exe, 'utf8'));
    const relative = target.split('\\');
    const dir = path.dirname(fs.realpathSync(exe));
    // Local npm binaries live in node_modules/.bin with one parent hop; global ones are beside node_modules.
    if (relative[0] === '.') relative.shift();
    let root = dir;
    if (
        relative[0] === '..' &&
        path.basename(dir) === '.bin' &&
        path.basename(path.dirname(dir)) === 'node_modules'
    ) {
        root = path.dirname(dir);
        relative.shift();
    }
    if (relative.some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) throw invalid();
    const script = path.resolve(root, ...relative);
    if (!regular(script)) throw invalid();
    const real = fs.realpathSync(script),
        rel = path.relative(root, real);
    if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') throw invalid();
    const ext = path.extname(real).toLowerCase();
    if (native) {
        if (ext !== '.exe') throw invalid();
        return { exe: real, args };
    }
    if (!['', '.js', '.mjs', '.cjs'].includes(ext) || ((!ext || !path.extname(script)) && !nodeShebang(real)))
        throw invalid();
    const node = [dir, ...dirs].map(d => path.join(d, 'node.exe')).find(regular);
    if (!node) throw Error(tr('agents.node'));
    return { exe: node, args: [real, ...args] };
}
