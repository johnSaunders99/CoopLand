import { execFile } from 'node:child_process';
import path from 'node:path';

// An app opened from Finder or the Dock gets only /usr/bin:/bin:/usr/sbin:/sbin on macOS, so CLIs installed with
// Homebrew, npm or a native installer are not found. Read PATH once from the user's login shell. Only PATH is read;
// no other variable of the shell environment is kept.
const mark = '__COOPLAND_PATH__';
export function parseShellPath(out: string): string | undefined {
    const parts = out.split(mark);
    if (parts.length < 3) return undefined;
    const value = parts[parts.length - 2].trim();
    return value && !/[\r\n\0]/.test(value) ? value : undefined;
}
export function mergePath(current: string, extra: string, delimiter = ':'): string {
    const seen = new Set<string>(),
        out: string[] = [];
    for (const dir of [...extra.split(delimiter), ...current.split(delimiter)])
        if (dir && !seen.has(dir)) {
            seen.add(dir);
            out.push(dir);
        }
    return out.join(delimiter);
}
// Fixed places the official macOS installers and common Node managers use, tried after PATH.
export function macDirs(home: string) {
    return home
        ? [
              path.posix.join(home, '.local', 'bin'),
              '/opt/homebrew/bin',
              '/usr/local/bin',
              path.posix.join(home, '.npm-global', 'bin'),
              path.posix.join(home, '.volta', 'bin'),
              path.posix.join(home, '.bun', 'bin'),
          ]
        : ['/opt/homebrew/bin', '/usr/local/bin'];
}
export function loadShellPath(
    env: NodeJS.ProcessEnv = process.env,
    timeout = 3000,
): Promise<string | undefined> {
    // fish prints PATH as a space-separated list, so only POSIX-style shells are asked.
    const shell =
        env.SHELL &&
        path.posix.isAbsolute(env.SHELL) &&
        /^(?:zsh|bash|sh|ksh|dash)$/.test(path.posix.basename(env.SHELL))
            ? env.SHELL
            : '/bin/zsh';
    return new Promise(resolve => {
        try {
            const child = execFile(
                shell,
                ['-ilc', `printf '%s%s%s' '${mark}' "$PATH" '${mark}'`],
                { timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 20, env },
                (_e, out) => resolve(parseShellPath(String(out ?? ''))),
            );
            child.stdin?.end();
        } catch {
            resolve(undefined);
        }
    });
}
