import { spawn } from 'node:child_process';
import type { Island } from '../../shared/types';
import { MessageError, msg } from '../../shared/i18n';
import { command, stopTree } from './wire';

// Match CLI diagnostics, not incidental words in a model group's description.
const unsupported =
    /(?:unknown|unrecognized|unrecognised|unsupported|invalid|unexpected|no such)\s+(?:(?:sub)?commands?|arguments?)?[:\s'"`-]*usage\b|\busage['"`]?\s+(?:is\s+)?(?:not (?:a |an )?(?:recognized |valid )?(?:sub)?command|(?:sub)?command not found)/i;
// agy answers HTTP 403 "Verify your account to continue" when Google wants the account checked. Reading again keeps
// hitting the account, so automatic reads pause until the user refreshes by hand.
export class AgyVerify extends MessageError {}
const verify = /verify your account|\b403\b/i;
export function agyFailure(
    stderr: string,
    stdout = '',
    reason: 'exit' | 'schema' | 'timeout' | 'other' = 'other',
) {
    const detail = stderr.split(/[\r\n]/, 1)[0].slice(0, 200);
    if (reason === 'timeout') return new MessageError(msg('polish.agyTimeout'));
    if (reason === 'exit' && (verify.test(stderr) || verify.test(stdout)))
        return new AgyVerify(msg('polish.agyVerify'));
    if (
        reason === 'schema' ||
        (reason === 'exit' &&
            (unsupported.test(stderr) || (!/^\s*[\[{]/.test(stdout) && unsupported.test(stdout))))
    )
        return new MessageError(msg('polish.agyError', { detail }));
    return detail ? new Error(detail) : new MessageError(msg('polish.agySilent'));
}
export function readAgy(island: Island, cwd: string, signal: AbortSignal) {
    const cmd = command(island, ['usage', '--json']);
    return new Promise<unknown>((resolve, reject) => {
        const child = spawn(cmd.exe, cmd.args, {
            cwd,
            env: { ...cmd.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: 'pipe',
        });
        const chunks: Buffer[] = [];
        let size = 0,
            stderr = '',
            done = false;
        const cleanup = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
        };
        const fail = (reason: 'exit' | 'schema' | 'timeout' | 'other', stdout = '') => {
            if (done) return;
            done = true;
            cleanup();
            stopTree(child);
            reject(agyFailure(stderr, stdout, reason));
        };
        const abort = () => fail('other'),
            timer = setTimeout(() => fail('timeout'), 45000);
        signal.addEventListener('abort', abort, { once: true });
        child.once('error', abort);
        child.stdin.on('error', abort);
        child.stdin.end();
        child.stderr.setEncoding('utf8').on('data', s => {
            if (stderr.length < 8192) stderr = (stderr + s).slice(0, 8192);
        });
        child.stdout.on('data', (b: Buffer) => {
            if (done) return;
            size += b.length;
            if (size > 262144) abort();
            else chunks.push(b);
        });
        child.once('close', code => {
            if (done) return;
            const out = Buffer.concat(chunks).toString('utf8');
            if (code !== 0) return fail('exit', out);
            let v;
            try {
                v = JSON.parse(out);
            } catch {
                return fail('exit', out);
            }
            if (!Array.isArray(v?.command?.data?.groups)) return fail('schema');
            if (v.command.name !== 'usage') return fail('other');
            done = true;
            cleanup();
            resolve(v.command.data.groups);
        });
        if (signal.aborted) abort();
    });
}
