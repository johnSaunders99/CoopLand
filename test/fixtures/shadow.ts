import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
// No automatic maintenance or gc: newer git on macOS runs it in the background after a commit, and its
// objects/maintenance.lock can vanish while fingerprint() reads .git.
export function fixtureGit(cwd: string, ...args: string[]) {
    const rel = path.relative(path.resolve('.cache/test'), fs.realpathSync(cwd));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw Error('只允許測試資料夾');
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^git_/i.test(k)) delete env[k];
    return execFileSync(
        'git',
        [
            '--no-optional-locks',
            '-c',
            'core.hooksPath=',
            '-c',
            'core.autocrlf=false',
            '-c',
            'maintenance.auto=false',
            '-c',
            'gc.auto=0',
            '-c',
            'user.name=CoopLand',
            '-c',
            'user.email=coopland@localhost',
            ...args,
        ],
        {
            cwd,
            env: {
                ...env,
                GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
                GIT_CONFIG_NOSYSTEM: '1',
            },
            windowsHide: true,
        },
    );
}
export function seed(cwd: string, rich: boolean) {
    fs.mkdirSync(cwd, { recursive: true });
    const write = (n: string, v: string | Buffer) => fs.writeFileSync(path.join(cwd, n), v);
    fixtureGit(cwd, 'init', '-q', '--template=');
    write('README.md', 'one\r\ntwo\r\n');
    write('old.txt', 'old\n');
    if (rich) {
        write('.gitignore', 'ignored.txt\n');
        write('中文 名稱.txt', '可以改名\n');
        write('stage', 'original');
        write('dirty', 'original');
    }
    fixtureGit(cwd, 'add', '.');
    fixtureGit(cwd, 'commit', '--no-verify', '-qm', 'fixture');
    if (rich) {
        write('stage', 'staged');
        fixtureGit(cwd, 'add', 'stage');
        write('dirty', 'changed');
        write('untracked', 'new');
        write('ignored.txt', 'ignored');
        write('big', Buffer.alloc(3 * 1048576));
        seed(path.join(cwd, 'nested'), false);
    }
}
export function fingerprint(dir: string) {
    const result: Record<string, unknown> = {};
    function walk(rel: string) {
        for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
            const n = path.join(rel, e.name);
            if (e.isDirectory()) walk(n);
            else {
                const f = path.join(dir, n),
                    s = fs.statSync(f, { bigint: true });
                result[n] = [
                    Number(s.size),
                    createHash('sha256').update(fs.readFileSync(f)).digest('hex'),
                    ['HEAD', 'index'].includes(n) ? String(s.mtimeNs) : null,
                ];
            }
        }
    }
    walk('');
    return result;
}
