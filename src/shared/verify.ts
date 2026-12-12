// 24b: one verification command per project, set only by you in Settings › Projects.
// CoopLand runs it in the project folder when a worker turn completes, and on request.
export interface VerifyConfig {
    command: string;
    timeoutMin: number;
}
export type VerifyStatus = 'queued' | 'running' | 'passed' | 'failed' | 'timeout' | 'error' | 'interrupted';
export interface Verification {
    id: string;
    status: VerifyStatus;
    command: string;
    // Started by CoopLand after a worker turn completed, not by the Verify button.
    auto?: boolean;
    at: number;
    exitCode?: number | null;
    ms?: number;
    timeoutMin?: number;
    // The last OUTPUT_CHARS characters of stdout and stderr, without terminal colors.
    output?: string;
    // Another conversation in the same project ran during the verification.
    others?: boolean;
    error?: string;
}
export const verifyDefaults = { timeoutMin: 10 };
export const OUTPUT_CHARS = 4000;
export const finalVerify = (s?: VerifyStatus) =>
    s === 'passed' || s === 'failed' || s === 'timeout' || s === 'error' || s === 'interrupted';
// Not verified (no command set) counts as fine; anything but a pass does not.
export const verifyOk = (v?: Pick<Verification, 'status'>) => !v || v.status === 'passed';
export function validVerify(v: unknown): v is VerifyConfig {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const x = v as Record<string, unknown>;
    return (
        Object.keys(x).every(k => k === 'command' || k === 'timeoutMin') &&
        typeof x.command === 'string' &&
        !!x.command.trim() &&
        x.command === x.command.trim() &&
        x.command.length <= 2000 &&
        !/[\r\n\0]/.test(x.command) &&
        Number.isInteger(x.timeoutMin) &&
        (x.timeoutMin as number) >= 1 &&
        (x.timeoutMin as number) <= 240
    );
}
// Terminal colors and cursor codes from test runners.
export const plainOutput = (s: string) =>
    s
        .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
        .replace(/\x1b\][^\x07]*\x07/g, '')
        .replace(/\r\n?/g, '\n');
