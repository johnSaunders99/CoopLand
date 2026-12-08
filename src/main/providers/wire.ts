import {redact} from '../collab-mcp';
import {isAgy} from '../../shared/agents';
import { tr,msg,concat,MessageError,type Msg } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Island } from '../../shared/types';
import {agentFor,isEndpoint} from '../../shared/agents';
import {launchArgs,pathDirs,regular as file} from './shim';
import {macDirs} from './shell-path';
export function locate(i:Pick<Island,'exe'|'provider'|'args'|'preset'>) {
    if(i.exe)return file(i.exe)?i.exe:null;
    const preset=agentFor(i.preset);
    const name=preset?.bin ?? (i.provider==='acp'?(i.args[0]==='acp'?'agy':''):i.provider);
    if(!name)return null;
    const dirs=pathDirs(),local=process.env.LOCALAPPDATA,home=process.env.USERPROFILE||process.env.HOME;
    const lookup=preset?.lookup??name;
    if(lookup==='codex'&&local){
        const base=path.join(local,'OpenAI','Codex','bin');
        if(fs.existsSync(base)){
            const found=fs.readdirSync(base,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>path.join(base,d.name)).filter(d=>file(path.join(d,'codex-code-mode-host.exe'))&&file(path.join(d,'codex.exe'))).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs||a.localeCompare(b))[0];
            if(found)return path.join(found,'codex.exe');
        }
    }
    // Preserve the native desktop discovery contract for existing Windows islands.
    if(!preset&&i.provider==='codex'&&process.platform==='win32')return null;
    if((lookup==='agy'||lookup==='claude')&&home)dirs.unshift(path.join(home,'.local','bin'));
    if(lookup==='agy'&&local)dirs.unshift(path.join(local,'agy','bin'));
    if(process.platform==='darwin')dirs.push(...macDirs(home??''));
    return dirs.flatMap(d=>(process.platform==='win32'?(!preset&&i.provider==='claude'?['.exe']:['.exe','.cmd','.bat']):['']).map(ext=>path.join(d,name+ext))).find(file)||null;
}
// Ported from jiechi/server/providers/process.mjs: stopTree(), using only our live child.
export function stopTree(c: ChildProcessWithoutNullStreams) {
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
export function command(i: Island, args: string[], fixtureScenario?:string) {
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
        return { exe: process.execPath, args: [path.resolve(__dirname, path.basename(__dirname)==='providers'?'../../../test/fakes':'../../test/fakes', i.provider === 'codex' ? 'fake-codex-app-server.mjs' : i.preset==='dsh'?'fake-dsh.mjs':i.provider==='acp'?'fake-acp.mjs':'fake-claude.mjs'), '--scenario', fixtureScenario || env.COOPLAND_SCENARIO || 'plain', ...args], env };
    }
    const exe = locate(i);
    if (!exe)
        throw Error(tr("provider.executableNotFoundSetItsPathIn"));
    if(isAgy(i))env.AGY_CLI_DISABLE_AUTO_UPDATE='true';
    if(isEndpoint(i))for(const k of Object.keys(env))if(/^ANTHROPIC_|^CLAUDE_CODE_OAUTH_TOKEN$/i.test(k))delete env[k];
    return { ...launchArgs(exe,args), env };
}
export async function detect(i: Island) {
    const { exe, args, env } = command(i, ['--version']);
    return new Promise<string>((resolve, reject) => execFile(exe, args, { env, shell:false, timeout: 5000, maxBuffer: 65536, windowsHide: true }, (e, out) => e ? reject(e) : resolve(`${fake() ? tr("provider.simulatedProvider") : exe} · ${out.trim()}`)));
}
export class Wire {
    child: ChildProcessWithoutNullStreams;
    dead = false;
    private finish:(reason:string|Msg)=>void;
    exited(){const c=this.child;if(c.exitCode!==null||c.signalCode!==null)return Promise.resolve();return new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);c.off('exit',done);c.off('error',done);resolve()},timer=setTimeout(done,3000);c.once('exit',done);c.once('error',done)})}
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
            line=redact(line);raw(first, 'stderr', line);
            if (line.trim())
                stderr = line.slice(-400);
        });
        createInterface({ input: this.child.stdout }).on('line', line => {
            if (this.dead)
                return;
            try {
                line=redact(line);const m=JSON.parse(line,(_key,v)=>typeof v==='string'&&v.includes('clmcp_')?redact(v):v);
                const key = m.type === 'control_response' ? m.response?.request_id : !m.method ? m.id : undefined;
                const p = this.pending.get(String(key));
                // Elicitations can carry provider-defined input (including redundant display values).
                // The approval UI uses the sanitized tool arguments; don't archive arbitrary form data.
                raw(p?.owner || route(m) || first, 'in', m.method==='mcpServer/elicitation/request'?{id:m.id,method:m.method,params:{threadId:m.params?.threadId,turnId:m.params?.turnId,mode:m.params?.mode,serverName:m.params?.serverName}}:m);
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
    write(owner: string, m: any,flushed?:(error?:Error|null)=>void) {
        if (this.dead)
            throw new MessageError(msg("provider.processExited"));
        if(this.i.provider==='acp') m={jsonrpc:'2.0',...m};
        this.raw(owner, 'out', JSON.parse(redact(JSON.stringify(m))));
        this.child.stdin.write(JSON.stringify(m) + '\n',flushed);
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
