// 2a: which commands "allow this assignment's commands" may approve by itself. Everything risky still asks you.
// This reads only the command text: a script it runs (npm run x, python a.py, a PowerShell function) is not opened,
// so those count as "other" and are allowed. That is the point of 2a, and the button says so.
// F3's leader decisions reuse this table.
export type CommandClass =
    'delete' | 'push' | 'credential' | 'install' | 'download' | 'outside' | 'hidden' | 'elevate' | 'other';
export const askAlways: CommandClass[] = [
    'delete',
    'push',
    'credential',
    'install',
    'download',
    'outside',
    'hidden',
    'elevate',
];

const w = (s: string) => new RegExp('(^|[\\s;&|(`{"\'])(' + s + ')(?=$|[\\s;&|)`}"\'])', 'i');
// Order matters only for the label: the first class that matches is the one shown.
const rules: [CommandClass, RegExp[]][] = [
    [
        'hidden',
        [
            w('iex|invoke-expression|eval'),
            /-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{16,}/i,
            /\b(bash|sh|zsh|cmd(\.exe)?|pwsh|powershell(\.exe)?)\s+(-c|\/c|\/k|-command)\b[^|;&]*\$\(/i,
            /frombase64string/i,
            /\bbase64\s+(-d|--decode)\b/i,
        ],
    ],
    ['elevate', [w('sudo|doas|runas|su'), /-verb\s+runas/i, /\bstart-process\b[^|;]*-verb/i]],
    [
        'push',
        [
            /\bgit\b[^|;&]*\s(push|send-email)\b/i,
            /\bgh\s+(pr\s+(merge|create)|release|repo\s+(create|delete|edit)|api\b[^|;&]*-X\s*(POST|PUT|PATCH|DELETE))/i,
            /\b(npm|pnpm|yarn|bun)\s+publish\b/i,
            /\b(cargo|dotnet\s+nuget|gem|twine|poetry|flit)\s+(publish|push|upload)\b/i,
            /\bdocker\s+push\b/i,
            /\bvsce\s+publish\b/i,
        ],
    ],
    [
        'credential',
        [
            /(^|[\\/\s"'])\.(ssh|aws|gnupg|azure|kube|docker)([\\/\s"']|$)/i,
            /\bid_(rsa|ed25519|ecdsa|dsa)\b/i,
            /(^|[\\/\s"'])\.(env(\.[\w.-]+)?|npmrc|netrc|pypirc|git-credentials)\b/i,
            /\b(credentials?|passwords?|passwd|secrets?|api[_-]?keys?|access[_-]?tokens?|auth[_-]?tokens?|private[_-]?keys?)\b/i,
            /\bgh\s+auth\b/i,
            /\bgit\s+config\b[^|;&]*credential/i,
            /\b(cmdkey|vaultcmd|get-credential|get-storedcredential)\b/i,
            /\bsecurity\s+(find|dump|add)-/i,
            /\b(ssh-keygen|ssh-add|gpg)\b/i,
            /\b(aws|gcloud|az)\s+(configure|auth|login)\b/i,
            /\bnpm\s+(login|adduser|token)\b/i,
            /\bdocker\s+login\b/i,
            /\$env:\w*(key|token|secret|pass)/i,
            /%\w*(key|token|secret|pass)\w*%/i,
        ],
    ],
    [
        'install',
        [
            /\b(npm|pnpm|bun)\s+(i|install|ci|add|update|upgrade|link)\b/i,
            /\byarn(\s+(add|install|upgrade|up)\b|\s*$|\s*[;&|])/i,
            /\b(npx|bunx|pnpx|uvx|pipx)\b/i,
            /\b(pnpm|yarn)\s+dlx\b/i,
            /\b(pip3?|python3?\s+-m\s+pip|py\s+-m\s+pip|uv\s+pip)\s+(install|download)\b/i,
            /\buv\s+(add|sync|tool\s+install)\b/i,
            /\b(poetry|pdm|pipenv)\s+(add|install|sync)\b/i,
            /\bconda\s+(install|create|update)\b/i,
            /\b(winget|choco|scoop|brew|apt|apt-get|yum|dnf|pacman|zypper|apk|port|snap|flatpak)\s+(install|upgrade|update|add|-S)\b/i,
            /\b(cargo|go|gem|dotnet\s+tool|rustup|nvm|volta|fnm)\s+(install|add|use)\b/i,
            /\b(install-module|install-package|install-script|update-module|add-appxpackage|msiexec)\b/i,
            /\bcorepack\s+(enable|prepare|install)\b/i,
        ],
    ],
    [
        'download',
        [
            /\b(curl|wget|aria2c|invoke-webrequest|iwr|invoke-restmethod|irm|start-bitstransfer|scp|sftp|ftp|rsync|ssh|telnet|nc|ncat)\b/i,
            /\bnew-object\s+(system\.)?net\.webclient\b/i,
            /\bcertutil\b[^|;&]*-urlcache/i,
            /\bgit\b[^|;&]*\s(clone|pull|fetch|remote\s+add|submodule\s+(update|add))\b/i,
            /\bgit\s+lfs\s+(pull|fetch)\b/i,
            /\b(https?|ftp|ssh):\/\//i,
            /\bdocker\s+pull\b/i,
            /\bgh\s+(repo\s+clone|release\s+download|run\s+download)\b/i,
        ],
    ],
    [
        'delete',
        [
            w('rm|rmdir|del|erase|rd|ri|shred|unlink|rimraf|del-tree|trash'),
            /\bremove-item\b/i,
            /\bclear-(content|recyclebin)\b/i,
            /\bgit\s+(clean|rm)\b/i,
            /\bgit\s+reset\b[^|;&]*--hard/i,
            /\bgit\s+restore\b/i,
            /\bgit\s+checkout\b[^|;&]*(\s--(\s|$)|\s\.(\s|$)|\s-f\b)/i,
            /\bgit\s+branch\b[^|;&]*\s-(D|d|-delete)\b/i,
            /\bgit\s+(stash\s+(drop|clear)|tag\s+-d|worktree\s+remove|update-ref\s+-d|filter-branch|filter-repo)\b/i,
            /\bgit\s+push\b[^|;&]*(--force|-f\b|--delete)/i,
            /\bfind\b[^|;&]*-delete\b/i,
            /\bformat(\.com)?\s+[a-z]:/i,
            /\b(diskpart|mkfs(\.\w+)?)\b/i,
            /\bdd\s+[^|;&]*\bof=/i,
            /\btruncate\s+-s\s*0/i,
            /\[system\.io\.(file|directory)\]::delete/i,
            /\bfs\.(rm|rmdir|unlink)(sync)?\b/i,
            /\bshutil\.rmtree\b/i,
            /\bos\.(remove|unlink|rmdir)\b/i,
        ],
    ],
];

const tokens = (command: string) =>
    command.match(/"[^"]*"|'[^']*'|[^\s;&|<>()]+/g)?.map(t => t.replace(/^["']|["']$/g, '')) ?? [];
const sys =
    '(home|userprofile|homepath|homedrive|appdata|localappdata|programdata|programfiles(\\(x86\\))?|systemroot|windir|public|tmp|temp|tmpdir|onedrive|xdg_\\w+)';
const home = new RegExp(
    '^(~([\\\\/]|$)|~\\w|\\$env:' + sys + '\\b|%' + sys + '%|\\$\\{?' + sys + '\\}?([\\\\/]|$))',
    'i',
);
const drive = /^[a-z]:[\\/]?/i,
    unc = /^\\\\[^\\]/,
    posixAbs = /^\/[^/\s]/;
const lower = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
function inside(root: string, full: string) {
    const r = lower(root),
        f = lower(full);
    return f === r || f.startsWith(r + '/');
}
// Resolves a relative path with ./ and ../ against a folder, using / only.
function join(base: string, rel: string) {
    const parts = lower(base).split('/'),
        out = [...parts];
    for (const seg of rel.replace(/\\/g, '/').split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (out.length > 1) out.pop();
            else return undefined;
        } else out.push(seg.toLowerCase());
    }
    return out.join('/');
}
/** A path in the command that leaves the folder: absolute elsewhere, home or environment folders, or ../ climbing out. */
export function outsidePath(
    command: string,
    cwd: string,
    roots: string | readonly string[],
): string | undefined {
    const all = typeof roots === 'string' ? [roots] : roots,
        root = all[0] ?? '',
        within = (p: string) => all.some(r => inside(r, p));
    const base = lower(cwd || root);
    for (const raw of tokens(command)) {
        // --out=C:/x and PowerShell's -Path:C:\x carry the path after the switch.
        const t = raw.replace(/^-{1,2}[\w-]+[=:](?=[a-z]:|[\\/~.$%])/i, '');
        if (
            !t ||
            t === '/dev/null' ||
            /^\/dev\/(stdout|stderr|stdin)$/.test(t) ||
            /^nul$/i.test(t) ||
            /^[a-z]+:\/\//i.test(t)
        )
            continue;
        if (home.test(t)) return raw;
        if (drive.test(t) || unc.test(t)) {
            if (!within(t)) return raw;
            continue;
        }
        // A lone /x or /xy is a Windows switch (dir /s, cmd /c), not a path.
        if (posixAbs.test(t) && !/^\/[a-z?]{1,2}$/i.test(t) && !/^\/[a-z]+:/i.test(t)) {
            if (!within(t)) return raw;
            continue;
        }
        if (/(^|[\\/])\.\.([\\/]|$)/.test(t)) {
            const full = join(base, t);
            if (!full || !within(full)) return raw;
        }
    }
    return undefined;
}
/**
 * Commands that change a JavaScript project's node_modules. An assignment worktree links the project's own
 * node_modules (see worktree.ts), so there they change the project's packages too; the approval card says so.
 */
export function changesNodeModules(command: string) {
    return (
        /\b(npm|pnpm|bun)\s+(i|install|ci|add|remove|rm|uninstall|un|update|upgrade|up|link|unlink|prune|dedupe|rebuild)\b/i.test(
            command,
        ) || /\byarn(\s+(add|install|remove|upgrade|up|link|unlink)\b|\s*$|\s*[;&|])/i.test(command)
    );
}
/**
 * The class of a command for 2a. cwd is where it runs; roots are the folders it may write: the project or its worktree
 * first, then the project's extra folders.
 */
export function classify(command: string, cwd: string, roots: string | readonly string[]): CommandClass {
    const text = command.trim(),
        all = typeof roots === 'string' ? [roots] : roots;
    if (!text) return 'other';
    for (const [k, xs] of rules) if (xs.some(x => x.test(text))) return k;
    if (cwd && !all.some(r => inside(r, cwd))) return 'outside';
    if (outsidePath(text, cwd, all)) return 'outside';
    return 'other';
}

// Unlike an assignment, an ordinary chat grants no scripts. "other" alone also
// includes unknown programs, shell wrappers and unrecognised path syntax.
export function limitedCommand(command: string, cwd: string, root: string) {
    return (
        !!root &&
        cwd === root &&
        classify(command, cwd, root) === 'other' &&
        /^(?:pwd|Get-Location|dir(?: \.)?|ls(?: -l| \.)?|Get-ChildItem(?: -Name| \.)?)$/i.test(command)
    );
}
