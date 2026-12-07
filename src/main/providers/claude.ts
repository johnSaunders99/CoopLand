import {isEndpoint} from '../../shared/agents';
import { tr,fields,msg } from '../../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { safeClaudeRate,pathLabel } from './normalize';
import {preview} from '../preview';
import { Wire, fake } from './wire';
import { approval, type Hooks, type Run, type ProviderAdapter } from './types';
function instructions(r: Run) {
    if (fake())
        return [];
    const paths = [];
    for (let d = fs.realpathSync.native(r.cwd);;) {
        for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md'])
            paths.push(path.join(d, name));
        const parent = path.dirname(d);
        if (d === parent)
            break;
        d = parent;
    }
    paths.push(path.join(r.island.home || process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'CLAUDE.md'));
    return [...new Set(paths)].filter(f => { try {
        return fs.statSync(f).isFile();
    }
    catch {
        return false;
    } });
}
export class Claude implements ProviderAdapter {
    wire?: Wire;
    run?: Run;
    private awaitingAck?:Run;
    config = '';
    timer?: NodeJS.Timeout;
    alive(){return this.wire?.checkAlive()??true}
    constructor(private h: Hooks, private closed:()=>void=()=>{}) { }
    async send(r: Run) {
        clearTimeout(this.timer);
        const id = r.thread.id;
        const config = JSON.stringify([{...r.options,budget:undefined}, r.island.exe, r.island.home]);
        if (this.config !== config)
            this.close();
        this.run = r;
        const opts = r.options;
        this.config = config;
        r.n.emit('instructions', { sources: instructions(r) });
        if (!this.wire || this.wire.dead) {
            const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--permission-mode', ({ read: 'plan', ask: 'manual', full: 'bypassPermissions' })[opts.permission], ...(opts.model ? ['--model', opts.model] : []), ...(opts.effort ? ['--effort', opts.effort] : []), ...(r.thread.remote ? ['--resume', r.thread.remote] : [])];
            const w: Wire = new Wire(r.island, args, r.cwd, id, (owner,dir,m)=>{if(dir==='in'&&this.wire===w&&this.awaitingAck===this.run&&this.awaitingAck){this.awaitingAck.accepted?.();this.awaitingAck=undefined}this.h.raw(owner,dir,m?.type==='rate_limit_event'?{type:m.type,rate_limit_info:safeClaudeRate(m.rate_limit_info)}:m)}, () => id, m => { if (this.wire === w)
                this.message(m); }, s => {
                if (this.wire === w) {
                    if (this.run?.thread.remote && !this.run.remoteTurn)
                        this.run.n.emit('error', { category: 'protocol', ...fields("message",msg("provider.providerExitedBeforeReconnectionCompleted")), willRetry: false, resume: true });
                    this.run?.n.end('failed', s, 'crash');
                    this.run = undefined;this.wire=undefined;clearTimeout(this.timer);this.closed();
                }
            });
            this.wire = w;
            const key = randomUUID();
            await w.ask(id, { type: 'control_request', request_id: key, request: { subtype: 'initialize', hooks: null } }, key);
        }
        // A session saved by an older build has no reliable cost checkpoint.
        r.n.costBase = r.thread.lastCostUsd ?? (r.thread.remote ? null : 0);
        if (r.cancel) {
            r.n.end('interrupted');
            this.close();
            return;
        }
        this.wire.write(id, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: r.text }] }, parent_tool_use_id: null, session_id: r.thread.remote || '' });
        this.awaitingAck=r;
    }
    message(m: any) {
        const r = this.run;
        if (!r)
            return;
        let endpointAuth=false;
        if(isEndpoint(r.island)){
            if(m.type==='rate_limit_event')return;
            if(m.type==='result'){
                m={...m,total_cost_usd:undefined};
                if((m.is_error||m.subtype!=='success')&&/auth|unauthori[sz]ed|401|invalid.api.key/i.test(JSON.stringify([m.errors,m.result])))endpointAuth=true;
            }
        }
        if(m.type==='rate_limit_event')this.h.quota?.(r.island.id,'claude-event',m.rate_limit_info);
        if (m.type === 'system' && m.subtype === 'init') {
            if(m.model)r.n.emit('model',{name:m.model});
            r.remoteTurn = m.session_id;
            r.thread.remote = m.session_id;
            this.h.save();
        }
        if (m.type === 'control_request') {
            const q = m.request, key = m.request_id;
            if (q.subtype === 'can_use_tool') {
                if(q.tool_name==='AskUserQuestion'){
                    const questions=q.input?.questions;
                    if(!Array.isArray(questions)||!questions.length||questions.some(v=>!v||typeof v.question!=='string'||!Array.isArray(v.options)||v.options.some((o:any)=>typeof o?.label!=='string'))||new Set(questions.map(v=>v.question)).size!==questions.length){
                        this.wire!.write(r.thread.id,{type:'control_response',response:{subtype:'error',request_id:key,error:'Invalid questions'}});return;
                    }
                    r.inputs.set(key,{questions,answer:answers=>{
                        this.wire!.write(r.thread.id,{type:'control_response',response:{subtype:'success',request_id:key,response:answers===null?{behavior:'deny',message:tr("provider.userSkippedThisQuestion")}:{behavior:'allow',updatedInput:{...q.input,answers}}}});
                        r.inputs.delete(key);r.n.emit('input.resolved',{id:key,...(answers===null?{skipped:true}:{answers}),by:'user'});
                    }});r.n.emit('input.requested',{id:key,questions});return;
                }
                // Never convert a single approval into a broader permission mode. Only session-scoped rules for this tool are eligible.
                const suggestions = (q.permission_suggestions || []).filter((s: any) => s.type === 'addRules' && s.destination === 'session' && s.behavior === 'allow' && s.rules?.length && s.rules.every((rule: any) => rule.toolName === q.tool_name));
                const file = q.input?.file_path || q.input?.path;
                const title = q.input?.command || (typeof file === 'string' && pathLabel(r.cwd, file)) || q.display_name || q.tool_name;
                approval(r, key, title, q.decision_reason || q.description || '', d => this.wire!.write(r.thread.id, { type: 'control_response', response: { subtype: 'success', request_id: key, response: d === 'deny' ? { behavior: 'deny', message: tr("provider.userDeniedThisOperation") } : { behavior: 'allow', updatedInput: q.input, ...(d === 'session' ? { updatedPermissions: suggestions } : {}) } } }), !q.suppress_always_allow_rule && suggestions.length > 0,undefined,preview(q.tool_name,q.input,r.cwd));
            }
            else
                this.wire!.write(r.thread.id, { type: 'control_response', response: { subtype: 'error', request_id: key, error: 'Unsupported request' } });
            return;
        }
        if(m.type==='control_cancel_request'&&r.inputs?.delete(m.request_id))r.n.emit('input.resolved',{id:m.request_id,closed:true,by:'provider'});
        if (m.type === 'control_cancel_request' && r.approvals.delete(m.request_id))
            r.n.emit('approval.resolved', { id: m.request_id, decision: 'closed', by: 'provider' });
        if (m.type === 'result' && typeof m.total_cost_usd === 'number') {
            r.thread.lastCostUsd = m.total_cost_usd;
            this.h.save();
        }
        r.n.claude(m,endpointAuth);
        if (r.n.ended && this.run===r) {
            this.run = undefined;
            this.timer = setTimeout(() => this.close(), r.island.idleMinutes * 60000);
        }
    }
    async stop(r: Run) {
        r.cancel = true;
        if (!this.wire || this.wire.pending.size)
            return;
        const key = randomUUID();
        await this.wire.ask(r.thread.id, { type: 'control_request', request_id: key, request: { subtype: 'interrupt' } }, key);
    }
    close() {
        clearTimeout(this.timer);
        const w = this.wire;
        this.wire = undefined;
        this.awaitingAck=undefined;w?.close();this.closed();
    }
}

export async function readClaude(i:Run['island'],cwd:string,h:Hooks,signal?:AbortSignal){
 if(isEndpoint(i))return;
 const w=new Wire(i,['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence'],cwd,'quota',()=>{},()=>undefined,()=>{},()=>{});
 const ask=(subtype:string)=>{const key=randomUUID();return w.ask('quota',{type:'control_request',request_id:key,request:{subtype,...(subtype==='initialize'?{hooks:null}:{})}},key)};
 const cancel=()=>w.close();signal?.addEventListener('abort',cancel,{once:true});
 let timer:NodeJS.Timeout|undefined;try{const response=await Promise.race([(async()=>{await ask('initialize');return await ask('get_usage')})(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(tr("provider.quotaReadTimedOut"))),30000)})]);h.quota?.(i.id,'claude-usage',response.response)}finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);w.child.stdin.end();w.close()}
}
