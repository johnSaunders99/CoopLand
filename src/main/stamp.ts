import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitPath, safeGitEnv } from './shadow';
import type { Stamp } from '../shared/flow';

export function parseStamp(raw: string, at = Date.now()): Stamp {
    const result: Extract<Stamp, { tracked: number }> = { at, tracked: 0, untracked: 0 };
    let skipSource = false;
    for (const row of raw.split('\0')) {
        if (skipSource) {
            skipSource = false;
            continue;
        }
        if (row.startsWith('# branch.oid ')) {
            const oid = row.slice(13);
            if (oid === '(initial)') result.initial = true;
            else if (/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(oid)) result.commit = oid.slice(0, 12);
        } else if (row.startsWith('# branch.head ')) {
            const head = row.slice(14);
            if (head === '(detached)') result.detached = true;
            else result.branch = head;
        } else if (/^[12u] /.test(row)) {
            result.tracked++;
            skipSource = row.startsWith('2 '); // The next NUL field is an opaque pathname, not a record.
        } else if (row.startsWith('? ')) result.untracked++;
    }
    return result;
}

const statusArgs = [
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=normal',
    '--ignore-submodules=all',
];
const exec = promisify(execFile);
type StampOptions = { ceiling?: string };
async function run(cwd: string, git: string, { ceiling }: StampOptions) {
    const { stdout } = await exec(await gitPath(git), statusArgs, {
        cwd,
        env: {
            ...safeGitEnv(),
            ...(ceiling ? { GIT_CEILING_DIRECTORIES: ceiling } : {}),
            GIT_OPTIONAL_LOCKS: '0',
            GIT_NO_LAZY_FETCH: '1',
            GIT_ALLOW_PROTOCOL: '',
        },
        shell: false,
        windowsHide: true,
        timeout: 1000,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
    });
    return stdout;
}
export async function readStamp(
    cwd: string,
    git = '',
    { execute = run, ...options }: StampOptions & { execute?: typeof run } = {},
): Promise<Stamp> {
    try {
        return parseStamp(await execute(cwd, git, options));
    } catch (e) {
        const err = e as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
        const error =
            err.code === 'ENOENT'
                ? 'gitMissing'
                : err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                  ? 'failed'
                  : err.killed
                    ? 'timeout'
                    : /dubious ownership/i.test(err.stderr ?? '')
                      ? 'unsafe'
                      : /not a git repository/i.test(err.stderr ?? '')
                        ? 'notRepo'
                        : 'failed';
        return { at: Date.now(), error };
    }
}
