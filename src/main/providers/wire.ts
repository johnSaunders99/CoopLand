import { tr,msg,concat,MessageError,type Msg } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Island } from '../../shared/types';
const file = (p: string) => { try {
    return fs.statSync(p).isFile();
}
catch {
    return false;
} };
// Ported from jiechi/server/providers/cli.mjs: locate().
export function locate(i: Island) {
    if (i.exe)
        return file(i.exe) ? i.exe : null;
    if (i.provider === 'acp') {
        if(i.args[0] !== 'acp') return null;
        const dirs=[path.join(process.env.LOCALAPPDATA||'', 'agy','bin'), ...(process.env.PATH||'').split(path.delimiter)];
        return dirs.map(d=>d.replace(/^"|"$/g,'')).filter(d=>path.isAbsolute(d)).map(d=>path.join(d,'agy.exe')).find(file)||null;
    }
    if (i.provider === 'claude') {
        const dirs = [path.join(process.env.USERPROFILE || '', '.local', 'bin'), ...(process.env.PATH || '').split(path.delimiter)].map(d => d.replace(/^"|"$/g, '')).filter(d => path.isAbsolute(d));
        return dirs.map(d => path.join(d, 'claude.exe')).find(file) || null;
    }
    const base = path.join(process.env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin');
    if (!fs.existsSync(base))
        return null;
    return fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(base, d.name)).filter(d => file(path.join(d, 'codex-code-mode-host.exe')) && file(path.join(d, 'codex.exe'))).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || a.localeCompare(b)).map(d => path.join(d, 'codex.exe'))[0] || null;
}
// Ported from jiechi/server/providers/process.mjs: stopTree(), using only our live child.
function stopTree(c: ChildProcessWithoutNullStreams) {
    if (!c.pid || c.exitCode !== null || c.signalCode !== null)
        return;
    if (process.platform === 'win32') {
        const killer = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(c.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
        const fallback = () => { if (c.exitCode === null && c.signalCode === null)
            c.kill(); };
        killer.on('error', fallback);
        killer.on('exit', code => { if (code)
            fallback(); });
    }
    else
        try {
            process.kill(-c.pid, 'SIGKILL');
        }
        catch {
            c.kill();
        }
}
export const fake = () => process.env.COOPLAND_FAKE === '1';
function command(i: Island, args: string[], fixtureScenario?:string) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    if (i.provider === 'claude')
        for (const k of Object.keys(env))
            if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_)/i.test(k))
                delete env[k];
    if (i.home)
        env[i.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'] = i.home;
    if (fake()) {
        if (!env.COOPLAND_DATA)
            throw Error(tr("app.simulationRequiresAnIsolatedFolder"));
        env.ELECTRON_RUN_AS_NODE = '1';
        env.CODEX_HOME = path.join(env.COOPLAND_DATA, 'fake-codex');
        env.CLAUDE_CONFIG_DIR = path.join(env.COOPLAND_DATA, 'fake-claude');
        return { exe: process.execPath, args: [path.resolve(__dirname, path.basename(__dirname)==='providers'?'../../../test/fakes':'../../test/fakes', i.provider === 'codex' ? 'fake-codex-app-server.mjs' : i.provider==='acp'?'fake-acp.mjs':'fake-claude.mjs'), '--scenario', fixtureScenario || env.COOPLAND_SCENARIO || 'plain', ...args], env };
    }
    const exe = locate(i);
    if (!exe)
        throw Error(tr("provider.executableNotFoundSetItsPathIn"));
    return { exe, args, env };
}
export async function detect(i: Island) {
    const { exe, args, env } = command(i, ['--version']);
    return new Promise<string>((resolve, reject) => execFile(exe, args, { env, timeout: 10000, maxBuffer: 65536, windowsHide: true }, (e, out) => e ? reject(e) : resolve(`${fake() ? tr("provider.simulatedProvider") : exe} · ${out.trim()}`)));
}
export class Wire {
    child: ChildProcessWithoutNullStreams;
    dead = false;
    private finish:(reason:string|Msg)=>void;
    checkAlive(){
        // A descendant may still hold the pipe: exitCode can precede close.
        if(!this.dead&&(this.child.exitCode!==null||this.child.signalCode!==null))this.finish(msg("inbox.providerExitedWithoutEndingTheTurn"));
        return !this.dead;
    }
    pending = new Map<string, {
        resolve: (x: any) => void;
        reject: (e: Error) => void;
        owner: string;
        onReply?:(success:boolean)=>void;
    }>();
    seq = 0;
    constructor(private i: Island, args: string[], cwd: string, public first: string, public raw: (id: string, dir: string, msg: any) => void, route: (m: any) => string | undefined, onMsg: (m: any) => void, onExit: (reason: string|Msg) => void, fixtureScenario?:string) {
        const cmd = command(i, args,fixtureScenario);
        this.child = spawn(cmd.exe, cmd.args, { cwd: fs.realpathSync.native(cwd), env: cmd.env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: 'pipe' });
        let stderr = '';
        const die = this.finish = (s: string|Msg) => {
            if (this.dead)
                return;
            this.dead = true;
            for (const p of this.pending.values())
                p.reject(typeof s==='string'?Error(s):new MessageError(s));
            this.pending.clear();
            onExit(s);
        };
        this.child.once('error', e => die(e.message));
        this.child.once('close', (code, signal) => die(msg("provider.providerExitedUnexpectedlyValue1Value2", {value1: String(code ?? signal), value2: stderr ? concat(msg("punct.colon"),stderr) : ''})));
        this.child.stdin.on('error', e => {
            die(e.message);
            stopTree(this.child);
        });
        createInterface({ input: this.child.stderr }).on('line', line => {
            raw(first, 'stderr', line);
            if (line.trim())
                stderr = line.slice(-400);
        });
        createInterface({ input: this.child.stdout }).on('line', line => {
            if (this.dead)
                return;
            try {
                const m = JSON.parse(line);
                const key = m.type === 'control_response' ? m.response?.request_id : !m.method ? m.id : undefined;
                const p = this.pending.get(String(key));
                raw(p?.owner || route(m) || first, 'in', m);
                if (p) {
                    p.onReply?.(!m.error&&m.response?.subtype!=='error');
                    this.pending.delete(String(key));
                    if (m.error || m.response?.subtype === 'error')
                        p.reject(Object.assign(m.error?.message || m.response?.error ? Error(m.error?.message || m.response?.error) : new MessageError(msg("provider.providerRejectedRequest")),{code:m.error?.code}));
                    else
                        p.resolve(m.result ?? m.response);
                    return;
                }
                onMsg(m);
            }
            catch (e) {
                raw(first, 'invalid', line);
                die(concat(msg("provider.cannotProcessProtocolData"),String(e)));
                stopTree(this.child);
            }
        });
    }
    write(owner: string, m: any) {
        if (this.dead)
            throw new MessageError(msg("provider.processExited"));
        if(this.i.provider==='acp') m={jsonrpc:'2.0',...m};
        this.raw(owner, 'out', m);
        this.child.stdin.write(JSON.stringify(m) + '\n');
    }
    ask(owner: string, m: any, key = m.id,onReply?:(success:boolean)=>void) {
        return new Promise<any>((resolve, reject) => {
            this.pending.set(String(key), { owner, resolve, reject,onReply });
            try {
                this.write(owner, m);
            }
            catch (e) {
                this.pending.delete(String(key));
                reject(e);
            }
        });
    }
    rpc(owner: string, method: string, params: any = {},onReply?:(success:boolean)=>void) { return this.ask(owner, { id: ++this.seq, method, params },this.seq,onReply); }
    close() { stopTree(this.child); }
}
