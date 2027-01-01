import { redact } from '../collab-mcp';
import { isAgy } from '../../shared/agents';
import { imageDiagnostic } from './image-input';
import { tr, msg, concat, MessageError, type Msg } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Island } from '../../shared/types';
import { agentFor, isEndpoint } from '../../shared/agents';
import { launchArgs, pathDirs, regular as file } from './shim';
import { macDirs } from './shell-path';
import { applyCliProxy } from './system-proxy';
import { compareVersions, type Version as CodexVersion } from '../../shared/cli-versions';
export { compareVersions };
// "codex-cli 0.175.0" or "codex-cli 0.169.0-alpha.11.1"; null when the output is not a Codex version.
export function codexVersion(text: string): CodexVersion | null {
    const m = /\bcodex(?:-cli)?\s+v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(text);
    return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ?? '' } : null;
}
const probed = new Map<string, CodexVersion | null>();
// Runs only `--version`, once per file state.
function probeCodex(file: string) {
    let key: string;
    try {
        const s = fs.statSync(file);
        key = `${file}|${s.size}|${s.mtimeMs}`;
    } catch {
        return null;
    }
    if (probed.has(key)) return probed.get(key)!;
    let v: CodexVersion | null = null;
    try {
        const c = launchArgs(file, ['--version']);
        v = codexVersion(
            execFileSync(c.exe, c.args, {
                encoding: 'utf8',
                timeout: 5000,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            }),
        );
    } catch {
        v = null;
    }
    probed.set(key, v);
    return v;
}
// Several Codex installs can share one CODEX_HOME. An older one rejects the model cache the others wrote and, when the
// refresh times out, runs a model it does not know on generic fallback metadata: no model prompt and the full tool list,
// about three times the first-request tokens (found 2026-12-09). So the newest install wins. Versions that cannot be
// read keep the old order: the desktop app first, then PATH.
export function pickCodex(candidates: string[], version: (file: string) => CodexVersion | null = probeCodex) {
    let best: string | null = null,
        top: CodexVersion | null = null;
    for (const c of candidates) {
        const v = version(c);
        if (best === null || (v && (!top || compareVersions(v, top) > 0))) {
            best = c;
            top = v;
        }
    }
    return best;
}
export function locate(i: Pick<Island, 'exe' | 'provider' | 'args' | 'preset'>) {
    if (i.exe) return file(i.exe) ? i.exe : null;
    const preset = agentFor(i.preset);
    const name = preset?.bin ?? (i.provider === 'acp' ? (i.args[0] === 'acp' ? 'agy' : '') : i.provider);
    if (!name) return null;
    const dirs = pathDirs(),
        local = process.env.LOCALAPPDATA,
        home = process.env.USERPROFILE || process.env.HOME;
    const lookup = preset?.lookup ?? name;
    if (lookup === 'codex') {
        const found: string[] = [],
            base = local ? path.join(local, 'OpenAI', 'Codex', 'bin') : '';
        if (base && fs.existsSync(base))
            found.push(
                ...fs
                    .readdirSync(base, { withFileTypes: true })
                    .filter(d => d.isDirectory())
                    .map(d => path.join(base, d.name))
                    .filter(
                        d =>
                            file(path.join(d, 'codex-code-mode-host.exe')) && file(path.join(d, 'codex.exe')),
                    )
                    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || a.localeCompare(b))
                    .map(d => path.join(d, 'codex.exe')),
            );
        // Existing Windows islands (no preset) used to see only the desktop app's copy; they now compare it with PATH too.
        if (process.platform === 'darwin') dirs.push(...macDirs(home ?? ''));
        for (const d of dirs)
            for (const ext of process.platform === 'win32' ? ['.exe', '.cmd'] : [''])
                if (file(path.join(d, name + ext))) found.push(path.join(d, name + ext));
        return pickCodex([...new Set(found)]);
    }
    if ((lookup === 'agy' || lookup === 'claude') && home) dirs.unshift(path.join(home, '.local', 'bin'));
    if (lookup === 'agy' && local) dirs.unshift(path.join(local, 'agy', 'bin'));
    if (process.platform === 'darwin') dirs.push(...macDirs(home ?? ''));
    return (
        dirs
            .flatMap(d =>
                (process.platform === 'win32'
                    ? !preset && i.provider === 'claude'
                        ? ['.exe']
                        : ['.exe', '.cmd', '.bat']
                    : ['']
                ).map(ext => path.join(d, name + ext)),
            )
            .find(file) || null
    );
}
// Ported from jiechi/server/providers/process.mjs: stopTree(), using only our live child.
export function stopTree(c: ChildProcessWithoutNullStreams) {
    if (!c.pid || c.exitCode !== null || c.signalCode !== null) return;
    if (process.platform === 'win32') {
        const killer = spawn(
            path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/PID', String(c.pid), '/T', '/F'],
            { shell: false, windowsHide: true, stdio: 'ignore' },
        );
        const fallback = () => {
            if (c.exitCode === null && c.signalCode === null) c.kill();
        };
        killer.on('error', fallback);
        killer.on('exit', code => {
            if (code) fallback();
        });
    } else
        try {
            process.kill(-c.pid, 'SIGKILL');
        } catch {
            c.kill();
        }
}
export const fake = () => process.env.COOPLAND_FAKE === '1';
export function command(
    i: Island,
    args: string[],
    fixtureScenario?: string,
    extraEnv?: Record<string, string>,
) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    if (i.provider === 'claude')
        for (const k of Object.keys(env))
            if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_)/i.test(k)) delete env[k];
    if (i.home) env[i.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'] = i.home;
    Object.assign(env, extraEnv);
    if (fake()) {
        if (!env.COOPLAND_DATA) throw Error(tr('app.simulationRequiresAnIsolatedFolder'));
        env.ELECTRON_RUN_AS_NODE = '1';
        env.CODEX_HOME = path.join(env.COOPLAND_DATA, 'fake-codex');
        env.CLAUDE_CONFIG_DIR = path.join(env.COOPLAND_DATA, 'fake-claude');
        return {
            exe: process.execPath,
            args: [
                path.resolve(
                    __dirname,
                    path.basename(__dirname) === 'providers' ? '../../../test/fakes' : '../../test/fakes',
                    i.provider === 'codex'
                        ? fixtureScenario === 'chat'
                            ? 'fake-codex-chat.mjs'
                            : 'fake-codex-app-server.mjs'
                        : fixtureScenario === 'chat'
                          ? i.provider === 'acp'
                              ? 'fake-acp-chat.mjs'
                              : 'fake-chat.mjs'
                          : i.preset === 'dsh'
                            ? 'fake-dsh.mjs'
                            : i.provider === 'acp'
                              ? 'fake-acp.mjs'
                              : 'fake-claude.mjs',
                ),
                '--scenario',
                fixtureScenario || env.COOPLAND_SCENARIO || 'plain',
                ...args,
            ],
            env,
        };
    }
    const exe = locate(i);
    if (!exe) throw new MessageError(msg('provider.executableNotFoundSetItsPathIn'));
    if (isAgy(i)) env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
    if (isEndpoint(i))
        for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_OAUTH_TOKEN$/i.test(k)) delete env[k];
    applyCliProxy(i, env);
    return { ...launchArgs(exe, args), env };
}
export async function detect(i: Island) {
    const { exe, args, env } = command(i, ['--version']);
    return new Promise<string>((resolve, reject) =>
        execFile(
            exe,
            args,
            { env, shell: false, timeout: 5000, maxBuffer: 65536, windowsHide: true },
            (e, out) =>
                e ? reject(e) : resolve(`${fake() ? tr('provider.simulatedProvider') : exe} · ${out.trim()}`),
        ),
    );
}
function wireErrorMessage(m: any): { text?: string; code?: unknown } {
    const src = m.error ?? m.response?.error;
    const obj = src && typeof src === 'object' && !Array.isArray(src) ? src : undefined;
    const code = m.error?.code ?? obj?.code ?? obj?.type;
    const raw =
        typeof m.error?.message === 'string'
            ? m.error.message
            : typeof src === 'string'
              ? src
              : obj
                ? typeof obj.message === 'string'
                    ? obj.message
                    : typeof obj.error === 'string'
                      ? obj.error
                      : typeof obj.error?.message === 'string'
                        ? obj.error.message
                        : typeof code === 'string'
                          ? code
                          : undefined
                : undefined;
    if (!raw) return { code };
    const cleaned = imageDiagnostic(
        redact(raw)
            .replace(/\b(?:sk-[\w-]{20,}|gh[pousr]_[\w]{20,}|Bearer\s+[\w.+/=-]{12,})/gi, '[redacted]')
            .replace(
                /-----BEGIN [^\n-]*PRIVATE KEY-----[\s\S]*?-----END [^\n-]*PRIVATE KEY-----/gi,
                '[redacted]',
            )
            .replace(/[\\/](?:Users|home)[\\/][^\\/\s]+/gi, '/[redacted]')
            .replace(/[\w.+-]+@[\w.-]{1,253}\.[a-z]{2,}/gi, '[redacted]')
            .replace(
                /\b(api[_-]?key|password|secret|authorization|(?:access_|refresh_|oauth_|id_)?token)["']?\s*[:=]\s*[^\s,;}"']+/gi,
                '$1=[redacted]',
            ),
    ).trim();
    return { text: cleaned ? cleaned.slice(0, 400) : undefined, code };
}

type OnReply = (success: boolean, result?: unknown) => void;
export class Wire {
    child: ChildProcessWithoutNullStreams;
    dead = false;
    private finish: (reason: string | Msg) => void;
    exited() {
        const c = this.child;
        if (c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
        return new Promise<void>(resolve => {
            const done = () => {
                    clearTimeout(timer);
                    c.off('exit', done);
                    c.off('error', done);
                    resolve();
                },
                timer = setTimeout(done, 3000);
            c.once('exit', done);
            c.once('error', done);
        });
    }
    checkAlive() {
        // A descendant may still hold the pipe: exitCode can precede close.
        if (!this.dead && (this.child.exitCode !== null || this.child.signalCode !== null))
            this.finish(msg('inbox.providerExitedWithoutEndingTheTurn'));
        return !this.dead;
    }
    pending = new Map<
        string,
        {
            resolve: (x: any) => void;
            reject: (e: Error) => void;
            owner: string;
            onReply?: OnReply;
        }
    >();
    seq = 0;
    // The folder the process was started in: on Windows it cannot be deleted while the process lives.
    readonly folder: string;
    constructor(
        private i: Island,
        args: string[],
        cwd: string,
        public first: string,
        public raw: (id: string, dir: string, msg: any) => void,
        route: (m: any) => string | undefined,
        onMsg: (m: any) => void,
        onExit: (reason: string | Msg) => void,
        fixtureScenario?: string,
        extraEnv?: Record<string, string>,
    ) {
        const cmd = command(i, args, fixtureScenario, extraEnv);
        this.folder = cwd;
        this.child = spawn(cmd.exe, cmd.args, {
            cwd: fs.realpathSync.native(cwd),
            env: cmd.env,
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: 'pipe',
        });
        // The reason shown is the last stderr line that reads like an error. A CLI's closing info log (24d: dsh ended with
        // "[llm-…] model listing … loaded 2 model(s)") explains nothing, so a bare tagged log line is left to the raw log.
        let stderr = '',
            lastError = '';
        const reason = () => lastError || (/^\s*\[[\w.:-]+\]\s/.test(stderr) ? '' : stderr);
        const die = (this.finish = (s: string | Msg) => {
            if (this.dead) return;
            this.dead = true;
            for (const p of this.pending.values())
                p.reject(typeof s === 'string' ? Error(s) : new MessageError(s));
            this.pending.clear();
            onExit(s);
        });
        this.child.once('error', e => die(e.message));
        this.child.once('close', (code, signal) =>
            die(
                msg('provider.providerExitedUnexpectedlyValue1Value2', {
                    value1: String(code ?? signal),
                    value2: reason() ? concat(msg('punct.colon'), reason()) : '',
                }),
            ),
        );
        this.child.stdin.on('error', e => {
            die(e.message);
            stopTree(this.child);
        });
        createInterface({ input: this.child.stderr }).on('line', line => {
            line = imageDiagnostic(redact(line));
            raw(first, 'stderr', line);
            if (line.trim()) {
                stderr = line.slice(-400);
                if (
                    /error|fail|fatal|exception|panic|denied|forbidden|unauthori[sz]ed|refused|invalid|cannot|can't|not found|expired|log ?in|limit/i.test(
                        line,
                    )
                )
                    lastError = stderr;
            }
        });
        createInterface({ input: this.child.stdout }).on('line', line => {
            if (this.dead) return;
            try {
                line = redact(line);
                const m = JSON.parse(line, (_key, v) =>
                    typeof v === 'string' && v.includes('clmcp_') ? redact(v) : v,
                );
                const key =
                    m.type === 'control_response' ? m.response?.request_id : !m.method ? m.id : undefined;
                const p = this.pending.get(String(key));
                // Elicitations can carry provider-defined input (including redundant display values).
                // The approval UI uses the sanitized tool arguments; don't archive arbitrary form data.
                raw(
                    p?.owner || route(m) || first,
                    'in',
                    m.method === 'mcpServer/elicitation/request'
                        ? {
                              id: m.id,
                              method: m.method,
                              params: {
                                  threadId: m.params?.threadId,
                                  turnId: m.params?.turnId,
                                  mode: m.params?.mode,
                                  serverName: m.params?.serverName,
                              },
                          }
                        : m,
                );
                if (p) {
                    p.onReply?.(!m.error && m.response?.subtype !== 'error', m.result);
                    this.pending.delete(String(key));
                    if (m.error || m.response?.subtype === 'error') {
                        const err = wireErrorMessage(m);
                        p.reject(
                            Object.assign(
                                err.text
                                    ? Error(err.text)
                                    : new MessageError(msg('provider.providerRejectedRequest')),
                                { code: err.code },
                            ),
                        );
                    } else p.resolve(m.result ?? m.response);
                    return;
                }
                onMsg(m);
            } catch (e) {
                const safe = imageDiagnostic(line);
                raw(first, 'invalid', safe);
                die(concat(msg('provider.cannotProcessProtocolData'), safe === line ? String(e) : safe));
                stopTree(this.child);
            }
        });
    }
    write(owner: string, m: any, flushed?: (error?: Error | null) => void) {
        if (this.dead) throw new MessageError(msg('provider.processExited'));
        if (this.i.provider === 'acp') m = { jsonrpc: '2.0', ...m };
        this.raw(owner, 'out', JSON.parse(redact(JSON.stringify(m))));
        this.child.stdin.write(JSON.stringify(m) + '\n', flushed);
    }
    ask(owner: string, m: any, key = m.id, onReply?: OnReply) {
        return new Promise<any>((resolve, reject) => {
            this.pending.set(String(key), { owner, resolve, reject, onReply });
            try {
                this.write(owner, m);
            } catch (e) {
                this.pending.delete(String(key));
                reject(e);
            }
        });
    }
    rpc(owner: string, method: string, params: any = {}, onReply?: OnReply) {
        return this.ask(owner, { id: ++this.seq, method, params }, this.seq, onReply);
    }
    close() {
        stopTree(this.child);
    }
}
