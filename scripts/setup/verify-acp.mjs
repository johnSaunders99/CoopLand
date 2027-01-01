#!/usr/bin/env node
// Read-only CoopLand ACP environment & stdio handshake check (Windows & macOS).
// Never installs packages, never reads or writes credentials, never sends prompts or enables tools.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const HELP = `Usage: node scripts/setup/verify-acp.mjs --target <dsh|antigravity> [options]

Options:
  --target <dsh|antigravity|agy>  Target ACP CLI to inspect
  --exe <path>                    Explicit executable path (optional)
  --arg <value>                   ACP argument (repeatable; overrides default args)
  --version-arg <value>           Version probe argument (repeatable; default: --version)
  --node-exe <path>               Node executable to inspect for dsh (default: PATH node)
  --timeout-ms <ms>               Handshake timeout in ms (default: 35000 dsh, 15000 agy)
  --platform <win32|darwin>       Override platform checks for diagnostics
  --check-only                    Run environment & version checks only; skip ACP initialize
  --json                          Print machine-readable JSON output
  --help                          Show this help text

Safety:
  - Read-only: does not install, download, update, elevate, or touch credentials.
  - Sends at most one JSON-RPC 2.0 "initialize" request (protocolVersion: 1, fs/terminal disabled).
  - Never marks a live model connection as succeeded; send a real prompt in CoopLand to confirm.
`;

const DSH_NODE_MIN = '24.9.0';
const AGY_MIN = '1.5.1';
const AGY_RECOMMENDED = '1.5.16';

const MAC_STANDARD_DIRS = home =>
    home
        ? [
              path.posix.join(home, '.local', 'bin'),
              '/opt/homebrew/bin',
              '/usr/local/bin',
              path.posix.join(home, '.npm-global', 'bin'),
              path.posix.join(home, '.volta', 'bin'),
              path.posix.join(home, '.bun', 'bin'),
          ]
        : ['/opt/homebrew/bin', '/usr/local/bin'];

function parseArgs(argv) {
    const out = {
        target: '',
        exe: '',
        args: [],
        versionArgs: [],
        nodeExe: '',
        nodeArgs: [],
        timeoutMs: 0,
        platform: process.platform,
        checkOnly: false,
        json: false,
        help: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--help' || a === '-h') out.help = true;
        else if (a === '--check-only') out.checkOnly = true;
        else if (a === '--json') out.json = true;
        else if (a === '--target' && argv[i + 1]) out.target = argv[++i];
        else if (a === '--exe' && argv[i + 1]) out.exe = argv[++i];
        else if (a === '--arg' && argv[i + 1]) out.args.push(argv[++i]);
        else if (a === '--version-arg' && argv[i + 1]) out.versionArgs.push(argv[++i]);
        else if (a === '--node-exe' && argv[i + 1]) out.nodeExe = argv[++i];
        else if (a === '--node-arg' && argv[i + 1]) out.nodeArgs.push(argv[++i]);
        else if (a === '--timeout-ms' && argv[i + 1]) out.timeoutMs = Number(argv[++i]);
        else if (a === '--platform' && argv[i + 1]) out.platform = argv[++i];
        else throw new Error(`Unknown or incomplete option: ${a}`);
    }
    return out;
}

function isFile(p) {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}

function parseSemver(text) {
    const m = /(?:^|[\s/v])(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?=$|[\s(),;+])/.exec(String(text));
    if (!m) return null;
    return {
        raw: `${m[1]}.${m[2]}.${m[3]}${m[4] ? '-' + m[4] : ''}`,
        core: [+m[1], +m[2], +m[3]],
        pre: m[4] ?? '',
    };
}

function compareSemver(a, b) {
    for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
    if (a.pre === b.pre) return 0;
    if (!a.pre || !b.pre) return a.pre ? -1 : 1;
    const x = a.pre.split('.'),
        y = b.pre.split('.');
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if (x[i] === undefined || y[i] === undefined) return x[i] === undefined ? -1 : 1;
        if (x[i] === y[i]) continue;
        const n = /^\d+$/.test(x[i]),
            m = /^\d+$/.test(y[i]);
        return n && m ? +x[i] - +y[i] : n !== m ? (n ? -1 : 1) : x[i] < y[i] ? -1 : 1;
    }
    return 0;
}

function pathDirs(env = process.env) {
    return (env.PATH || '')
        .split(path.delimiter)
        .map(s => s.replace(/^"|"$/g, ''))
        .filter(s => s && path.isAbsolute(s));
}

// Mirror CoopLand's strict npm cmd-shim parser so .cmd wrappers never invoke cmd.exe / shell:true.
const crlf = (...s) => s.join('\r\n') + '\r\n';
const shimHead = crlf(
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
);
const shimBranch = crlf(
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
);
const shimJump = 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ';
const shimTail = '"%_prog%"  "%dp0%\\TARGET" %*';
const shimNodeTemplates = [
    crlf(
        '@SETLOCAL',
        '',
        '@IF EXIST "%~dp0\\node.exe" (',
        '  @SET "_prog=%~dp0\\node.exe"',
        ') ELSE (',
        '  @SET "_prog=node"',
        '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        '',
        '"%_prog%"  "%~dp0\\TARGET" %*',
        '@ENDLOCAL',
    ),
    shimHead + shimBranch + crlf('  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', shimJump + shimTail),
    shimHead + shimBranch + crlf(')', '', shimJump + 'set PATHEXT=%PATHEXT:;.JS;=;% & ' + shimTail),
];
const shimDirectTemplates = [crlf('@"%~dp0\\TARGET"   %*'), shimHead + crlf('"%dp0%\\TARGET"   %*')];

function resolveLaunch(exe, args, dirs, fallbackNodeExe) {
    if (/\.bat$/i.test(exe)) {
        const err = new Error('Unsupported batch launcher (.bat); use native executable or npm .cmd shim.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    if (!/\.cmd$/i.test(exe)) return { exe, args };
    if (fs.statSync(exe).size > 16384) {
        const err = new Error('Unsupported .cmd shim size.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    const source = fs.readFileSync(exe, 'utf8');
    const match = /"(%dp0%|%~dp0)\\([a-z\d@_. +\\-]+)"( +)%\*/i.exec(source);
    if (!match) {
        const err = new Error('Unrecognized .cmd shim format.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    const [, base, target, spaces] = match;
    const template = source.replace(match[0], `"${base}\\TARGET"${spaces}%*`);
    const ext = path.win32.extname(target).toLowerCase();
    const isDirect = shimDirectTemplates.includes(template) && ext === '.exe';
    const isNode = shimNodeTemplates.includes(template) && ['', '.js', '.mjs', '.cjs'].includes(ext);
    if (!isDirect && !isNode) {
        const err = new Error('Unsupported .cmd shim template.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    const relative = target.split('\\');
    const dir = path.dirname(fs.realpathSync(exe));
    if (relative[0] === '.') relative.shift();
    let root = dir;
    if (
        relative[0] === '..' &&
        path.basename(dir) === '.bin' &&
        path.basename(path.dirname(dir)) === 'node_modules'
    ) {
        root = path.dirname(dir);
        relative.shift();
    }
    if (relative.some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) {
        const err = new Error('Unsafe relative target in .cmd shim.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    const script = path.resolve(root, ...relative);
    if (!isFile(script)) {
        const err = new Error('Target referenced by .cmd shim does not exist.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    const real = fs.realpathSync(script);
    const rel = path.relative(root, real);
    if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') {
        const err = new Error('Target escapes shim directory.');
        err.code = 'BAD_SHIM';
        throw err;
    }
    if (isDirect) return { exe: real, args };
    const node =
        (fallbackNodeExe && isFile(fallbackNodeExe) ? fallbackNodeExe : null) ||
        [dir, ...dirs].map(d => path.join(d, 'node.exe')).find(isFile);
    if (!node) {
        const err = new Error('Node.js executable not found for npm .cmd shim.');
        err.code = 'NODE_MISSING';
        throw err;
    }
    return { exe: node, args: [real, ...args], node };
}

function locateBinary(bin, platform, env = process.env) {
    const dirs = pathDirs(env);
    const home = env.USERPROFILE || env.HOME || os.homedir();
    const local = env.LOCALAPPDATA;
    if (bin === 'agy') {
        if (home) dirs.unshift(path.join(home, '.local', 'bin'));
        if (platform === 'win32' && local) dirs.unshift(path.join(local, 'agy', 'bin'));
    }
    if (platform === 'darwin') dirs.push(...MAC_STANDARD_DIRS(home));
    const exts = platform === 'win32' ? ['.exe', '.cmd'] : [''];
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, bin + ext);
            if (isFile(candidate)) return candidate;
        }
    }
    return null;
}

function isMacFinderPathWarning(exe, platform, env = process.env) {
    if (platform !== 'darwin' || !exe) return false;
    const home = env.HOME || os.homedir();
    const dir = path.posix.dirname(exe.replaceAll('\\', '/'));
    const minimal = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', ...MAC_STANDARD_DIRS(home)];
    return !minimal.includes(dir);
}

function classifyError(err, text = '') {
    const combined = `${err?.code || ''} ${err?.message || ''} ${text}`.toLowerCase();
    if (/eacces|eperm|access is denied|permission denied/.test(combined)) return 'permission_denied';
    if (
        /enotfound|eai_again|econnrefused|enetunreach|offline|network|fetch failed|getaddrinfo/.test(combined)
    )
        return 'offline';
    if (/-32000|authentication required|no api key|not signed in|unauthorized/.test(combined))
        return 'auth_required';
    return 'failed';
}

function runQuick(exe, args, env, timeout = 8000) {
    return new Promise((resolve, reject) => {
        const child = execFile(
            exe,
            args,
            { env, timeout, maxBuffer: 65536, shell: false, windowsHide: true, encoding: 'utf8' },
            (err, stdout, stderr) => {
                if (err) {
                    err.stdout = stdout;
                    err.stderr = stderr;
                    reject(err);
                } else {
                    resolve(`${stdout || ''}\n${stderr || ''}`.trim());
                }
            },
        );
        child.stdin?.end();
    });
}

async function checkNode(nodeExe, nodeArgs, platform, env) {
    const exe =
        nodeExe ||
        locateBinary('node', platform, env) ||
        (isFile(process.execPath) && /node(\.exe)?$/i.test(path.basename(process.execPath))
            ? process.execPath
            : null);
    if (!exe) return { status: 'missing', minimum: DSH_NODE_MIN };
    const args = nodeArgs.length ? nodeArgs : ['--version'];
    try {
        const out = await runQuick(exe, args, env, 5000);
        const parsed = parseSemver(out);
        if (!parsed) return { status: 'unknown_version', exe, minimum: DSH_NODE_MIN, raw: out };
        const min = parseSemver(DSH_NODE_MIN);
        if (compareSemver(parsed, min) < 0) {
            return { status: 'old', exe, version: parsed.raw, minimum: DSH_NODE_MIN };
        }
        return { status: 'ok', exe, version: parsed.raw, minimum: DSH_NODE_MIN };
    } catch (err) {
        const kind = classifyError(err, err.stderr || '');
        return {
            status: kind === 'permission_denied' ? 'permission_denied' : 'unknown_version',
            exe,
            minimum: DSH_NODE_MIN,
            detail: err.message,
        };
    }
}

function verifyHandshake(launch, env, timeoutMs, commandLabel) {
    return new Promise(resolve => {
        const stdinNote =
            'ACP servers communicate over JSON-RPC on stdin/stdout. Running them directly in a terminal waits quietly for stdin; waiting for input is normal and not a hang.';
        let settled = false;
        let stderr = '';
        let timer;
        let child;
        const finish = payload => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            process.off('SIGINT', onCancel);
            process.off('SIGTERM', onCancel);
            try {
                child?.stdin?.end();
                child?.kill();
            } catch {
                /* Ignore cleanup errors on already-exited child. */
            }
            resolve({ command: commandLabel, stdinNote, ...payload });
        };
        const onCancel = () => finish({ status: 'cancelled', detail: 'Cancelled by user signal.' });
        process.once('SIGINT', onCancel);
        process.once('SIGTERM', onCancel);

        try {
            child = spawn(launch.exe, launch.args, {
                env,
                shell: false,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (err) {
            finish({ status: classifyError(err), detail: err.message });
            return;
        }

        child.stderr.on('data', chunk => {
            stderr = (stderr + chunk.toString('utf8')).slice(-4096);
        });
        child.once('error', err => {
            finish({ status: classifyError(err, stderr), detail: err.message });
        });
        child.once('close', (code, signal) => {
            if (settled) return;
            const kind = classifyError(null, stderr);
            finish({
                status: kind !== 'failed' ? kind : 'failed',
                detail:
                    stderr.trim() ||
                    `Process exited before ACP initialize reply (code=${code}, signal=${signal}).`,
            });
        });

        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', line => {
            if (settled) return;
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) return;
            let msg;
            try {
                msg = JSON.parse(trimmed);
            } catch {
                return;
            }
            if (msg.id !== 1) return;
            if (msg.error) {
                const detail = `${msg.error.code ?? ''} ${msg.error.message ?? ''}`.trim();
                const status = msg.error.code === -32000 ? 'auth_required' : classifyError(null, detail);
                finish({ status, detail });
                return;
            }
            const res = msg.result;
            if (!res || res.protocolVersion !== 1) {
                finish({
                    status: 'unsupported_protocol',
                    protocolVersion: res?.protocolVersion,
                    detail: `Expected ACP protocolVersion 1, received ${String(res?.protocolVersion)}.`,
                });
                return;
            }
            finish({
                status: 'verified',
                protocolVersion: res.protocolVersion,
                agentInfo: res.agentInfo,
                sessionCapabilities: res.agentCapabilities?.sessionCapabilities ?? null,
            });
        });

        timer = setTimeout(() => {
            const kind = classifyError(null, stderr);
            finish({
                status: kind === 'offline' || kind === 'auth_required' ? kind : 'timeout_waiting_stdin',
                detail:
                    stderr.trim() ||
                    `No ACP initialize response within ${timeoutMs} ms. Ensure the CLI supports ACP over stdio and is not waiting on interactive prompts.`,
            });
        }, timeoutMs);

        const request = {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: 1,
                clientInfo: { name: 'coopland-setup', title: 'CoopLand Setup', version: '1.5.0' },
                clientCapabilities: {
                    fs: { readTextFile: false, writeTextFile: false },
                    terminal: false,
                },
            },
        };
        child.stdin.write(JSON.stringify(request) + '\n');
    });
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || (!opts.target && !opts.exe)) {
        process.stdout.write(HELP);
        process.exit(opts.help ? 0 : 2);
    }

    const normalizedTarget = opts.target === 'agy' ? 'antigravity' : opts.target || 'antigravity';
    if (!['dsh', 'antigravity'].includes(normalizedTarget)) {
        throw new Error(`Unsupported target: ${opts.target}. Expected dsh or antigravity.`);
    }

    const isDsh = normalizedTarget === 'dsh';
    const bin = isDsh ? 'dsh' : 'agy';
    const acpArgs = opts.args.length ? opts.args : isDsh ? ['--profile', 'acp'] : ['acp'];
    const versionArgs = opts.versionArgs.length ? opts.versionArgs : ['--version'];
    const timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : isDsh ? 35000 : 15000;
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    if (!isDsh) env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';

    const result = {
        target: normalizedTarget,
        platform: opts.platform,
        readOnly: true,
        checks: {
            ...(isDsh ? { node: await checkNode(opts.nodeExe, opts.nodeArgs, opts.platform, env) } : {}),
            cli: { status: 'missing' },
            login: {
                status: 'not_checked',
                command: isDsh ? 'dsh web' : 'agy',
                note: 'Credentials are never read or stored by CoopLand or this script.',
            },
            acp: {
                status: 'skipped',
                command: `${bin} ${acpArgs.join(' ')}`,
                stdinNote:
                    'ACP servers wait for JSON-RPC on stdin. Running them directly in a terminal without input waits quietly and is not a hang.',
            },
            liveConnection: {
                status: 'not_verified',
                note: 'ACP initialize proves stdio handshake only. Send a real message in CoopLand to confirm login and first live connection.',
            },
        },
    };

    const exe = opts.exe || locateBinary(bin, opts.platform, env);
    if (!exe || !isFile(exe)) {
        result.checks.cli = {
            status: 'missing',
            bin,
            installCommand: isDsh
                ? 'npm install -g @deepseek-ai/dsh'
                : opts.platform === 'win32'
                  ? 'irm https://antigravity.google/cli/install.ps1 | iex'
                  : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        };
        emit(result, opts.json);
        process.exit(1);
    }

    let versionLaunch;
    let acpLaunch;
    try {
        const dirs = pathDirs(env);
        versionLaunch = resolveLaunch(exe, versionArgs, dirs, opts.nodeExe);
        acpLaunch = resolveLaunch(exe, acpArgs, dirs, opts.nodeExe);
    } catch (err) {
        result.checks.cli = {
            status:
                err.code === 'NODE_MISSING'
                    ? 'missing_node'
                    : err.code === 'BAD_SHIM'
                      ? 'bad_shim'
                      : classifyError(err),
            exe,
            detail: err.message,
        };
        emit(result, opts.json);
        process.exit(1);
    }

    const macWarning = isMacFinderPathWarning(exe, opts.platform, env);
    try {
        const out = await runQuick(versionLaunch.exe, versionLaunch.args, env, 8000);
        const parsed = parseSemver(out);
        if (!parsed) {
            result.checks.cli = {
                status: 'unknown_version',
                exe,
                raw: out.slice(0, 200),
                macFinderPathWarning: macWarning,
                note: 'Executable ran, but version output could not be parsed. Never treated as verified.',
            };
        } else if (!isDsh && compareSemver(parsed, parseSemver(AGY_MIN)) < 0) {
            result.checks.cli = {
                status: 'old',
                exe,
                version: parsed.raw,
                minimum: AGY_MIN,
                recommended: AGY_RECOMMENDED,
                updateCommand: 'agy update',
                macFinderPathWarning: macWarning,
            };
        } else if (!isDsh && compareSemver(parsed, parseSemver(AGY_RECOMMENDED)) < 0) {
            result.checks.cli = {
                status: 'warn_old',
                exe,
                version: parsed.raw,
                minimum: AGY_MIN,
                recommended: AGY_RECOMMENDED,
                updateCommand: 'agy update',
                macFinderPathWarning: macWarning,
            };
        } else {
            result.checks.cli = {
                status: 'installed',
                exe,
                version: parsed.raw,
                ...(isDsh ? {} : { minimum: AGY_MIN, recommended: AGY_RECOMMENDED }),
                macFinderPathWarning: macWarning,
                note: 'CLI version detected; installation alone does not prove login or ACP handshake.',
            };
        }
    } catch (err) {
        const kind = classifyError(err, err.stderr || '');
        result.checks.cli = {
            status:
                kind === 'permission_denied'
                    ? 'permission_denied'
                    : kind === 'offline'
                      ? 'offline'
                      : 'unknown_version',
            exe,
            detail: (err.stderr || err.message || '').trim().slice(0, 240),
            macFinderPathWarning: macWarning,
        };
    }

    const nodeBlocked = isDsh && result.checks.node && result.checks.node.status !== 'ok';
    const cliBlocked = !['installed', 'warn_old'].includes(result.checks.cli.status);

    if (!opts.checkOnly && !nodeBlocked && !cliBlocked) {
        result.checks.acp = await verifyHandshake(acpLaunch, env, timeoutMs, `${bin} ${acpArgs.join(' ')}`);
    } else if (opts.checkOnly) {
        result.checks.acp.status = 'skipped';
    }

    emit(result, opts.json);
    const ok = !nodeBlocked && !cliBlocked && (opts.checkOnly || result.checks.acp.status === 'verified');
    process.exit(ok ? 0 : result.checks.acp.status === 'cancelled' ? 130 : 1);
}

function emit(result, asJson) {
    if (asJson) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
        return;
    }
    const lines = [
        `CoopLand ACP Check (${result.target} · ${result.platform} · read-only)`,
        '----------------------------------------------------------------------',
    ];
    if (result.checks.node) {
        const n = result.checks.node;
        lines.push(`1. Node.js (>= ${n.minimum}): ${n.status}${n.version ? ' · v' + n.version : ''}`);
    }
    const c = result.checks.cli;
    lines.push(
        `2. CLI (${result.target === 'dsh' ? 'dsh' : 'agy'}): ${c.status}${c.version ? ' · ' + c.version : ''}${c.exe ? ' (' + c.exe + ')' : ''}`,
    );
    if (c.macFinderPathWarning) {
        lines.push(
            '   [macOS Finder/Dock PATH] Binary is outside standard Finder/Dock folders. Add its folder to login shell PATH or paste the path into Island Settings.',
        );
    }
    lines.push(`3. Sign-in / Account (${result.checks.login.command}): ${result.checks.login.status}`);
    const a = result.checks.acp;
    lines.push(
        `4. ACP Handshake (${a.command}): ${a.status}${a.protocolVersion ? ' · protocolVersion=' + a.protocolVersion : ''}`,
    );
    if (a.detail) lines.push(`   Detail: ${a.detail}`);
    lines.push(`   Note: ${a.stdinNote}`);
    lines.push(`5. First Live Connection: ${result.checks.liveConnection.status}`);
    lines.push(`   Note: ${result.checks.liveConnection.note}`);
    process.stdout.write(lines.join('\n') + '\n');
}

main().catch(err => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
});
