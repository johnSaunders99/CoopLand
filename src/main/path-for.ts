import path from 'node:path';
// A path follows the rules of the machine that produced it. Drive and UNC paths use Windows rules,
// rooted '/' paths use POSIX rules, so Windows fixtures still replay on macOS and macOS paths work there.
export const windowsPath = (p: string) => /^[a-z]:[\\/]|^[\\/]{2}[^\\/]/i.test(p);
export function pathFor(p: string, platform: string = process.platform): typeof path.win32 {
    if (windowsPath(p)) return path.win32;
    if (p.startsWith('/')) return path.posix;
    return platform === 'win32' ? path.win32 : path.posix;
}
// True when rel (from P.relative) leaves its base.
export const escapes = (P: typeof path.win32, rel: string) =>
    rel === '..' || rel.startsWith('..' + P.sep) || P.isAbsolute(rel);
