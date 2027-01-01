import { expect, test } from 'vitest';
import { pwshCandidates, shellInfo } from '../../src/main/shell-info';

const env = { ProgramFiles: 'C:\\Program Files' };
const deps = (files: string[], extra: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = 'win32') => ({
    platform,
    env: { ...env, ...extra },
    exists: (f: string) => files.includes(f),
    version: async (exe: string) => (exe.includes('preview') ? '7.6.0-preview.4' : '7.5.1'),
});

test('PowerShell 7 is looked for where Codex and Claude Code look for it, in their order', () => {
    expect(pwshCandidates({ ...env, CODEX_POWERSHELL_PATH: 'D:\\tools\\pwsh.exe' })).toEqual([
        'D:\\tools\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
    ]);
    // Only a pwsh path is honored; anything else in the variable is ignored.
    expect(pwshCandidates({ ...env, CODEX_POWERSHELL_PATH: 'C:\\Windows\\cmd.exe' })).toHaveLength(2);
});

test('shell info: Windows reports PowerShell 7 with its version, or only 5.1; other systems report nothing', async () => {
    expect(await shellInfo(deps(['C:\\Program Files\\PowerShell\\7\\pwsh.exe']))).toEqual({
        pwsh: { path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', version: '7.5.1' },
    });
    expect(await shellInfo(deps(['C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe']))).toEqual({
        pwsh: { path: 'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe', version: '7.6.0-preview.4' },
    });
    expect(await shellInfo(deps([]))).toEqual({ pwsh: null });
    expect(await shellInfo(deps(['C:\\Program Files\\PowerShell\\7\\pwsh.exe'], {}, 'darwin'))).toBeNull();
    expect(await shellInfo(deps([], {}, 'linux'))).toBeNull();
});
