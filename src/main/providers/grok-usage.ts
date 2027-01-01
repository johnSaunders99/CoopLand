import { execFile } from 'node:child_process';
import { findVersion, parseVersion } from '../../shared/cli-versions';
import { MessageError, msg } from '../../shared/i18n';
import { isGrokUsage } from '../../shared/quota';
import type { Island } from '../../shared/types';
import { category } from './normalize';
import { command } from './wire';

// Only the unified CLI's account subcommand. Never route text through
// the prompt, ACP, a session ID, or custom conversation arguments.
export async function readGrokUsage(i: Island, cwd: string, signal: AbortSignal, version?: string) {
    const failure = () => new MessageError(msg('r6Meter.failed'));
    if (!isGrokUsage(i)) throw failure();
    const read = (args: string[]) =>
        new Promise<string>((resolve, reject) => {
            if (signal.aborted) return reject(failure());
            const cmd = command(i, ['--no-auto-update', ...args]);
            const child = execFile(
                cmd.exe,
                cmd.args,
                {
                    cwd,
                    env: cmd.env,
                    signal,
                    shell: false,
                    windowsHide: true,
                    timeout: 15000,
                    maxBuffer: 262144,
                },
                (error, stdout, stderr) => {
                    if (!error) return resolve(stdout);
                    if (error.killed && !signal.aborted)
                        return reject(new MessageError(msg('provider.quotaReadTimedOut')));
                    reject(category(stderr) === 'auth' ? new MessageError(msg('recovery.auth')) : failure());
                },
            );
            child.stdin?.on('error', () => {}).end();
        });
    const reported = version ?? findVersion(await read(['--version']));
    if (!reported || parseVersion(reported)?.core[0] !== 2) throw failure();
    const out = await read(['usage', '--json']);
    try {
        const data: unknown = JSON.parse(out);
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch {
        // The provider may include private diagnostics. Return only a local error.
    }
    throw failure();
}
