// Which PowerShell the coding CLIs will use on Windows. Codex and Claude Code both prefer PowerShell 7 when it is
// installed in its standard place (Codex also honors CODEX_POWERSHELL_PATH) and fall back to the built-in Windows
// PowerShell 5.1, whose syntax gaps (no &&, no ?:, ANSI Set-Content) cost extra turns. CoopLand only reports this;
// it never installs anything or changes a CLI's settings. Other systems need nothing, so they get null.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ShellInfo } from '../shared/types';

type Deps = {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    exists: (file: string) => boolean;
    version: (exe: string) => Promise<string | undefined>;
};

export function pwshCandidates(env: NodeJS.ProcessEnv) {
    const programs = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    return [
        env.CODEX_POWERSHELL_PATH,
        path.win32.join(programs, 'PowerShell', '7', 'pwsh.exe'),
        path.win32.join(programs, 'PowerShell', '7-preview', 'pwsh.exe'),
    ].filter((p): p is string => !!p && /pwsh(\.exe)?$/i.test(p));
}

const readVersion = (exe: string) =>
    new Promise<string | undefined>(resolve =>
        execFile(exe, ['--version'], { timeout: 8000, windowsHide: true, encoding: 'utf8' }, (e, out) =>
            resolve(e ? undefined : /(\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)/.exec(out)?.[1]),
        ),
    );

export async function shellInfo(
    deps: Deps = {
        platform: process.platform,
        env: process.env,
        exists: fs.existsSync,
        version: readVersion,
    },
): Promise<ShellInfo | null> {
    if (deps.platform !== 'win32') return null;
    const found = pwshCandidates(deps.env).find(p => deps.exists(p));
    if (!found) return { pwsh: null };
    return { pwsh: { path: found, version: await deps.version(found) } };
}
