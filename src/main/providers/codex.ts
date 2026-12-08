import {codexMcp,tools} from '../collab-mcp';
﻿import { version } from '../../../package.json';
import { tr, fields, msg } from '../../shared/i18n';
import { Wire } from './wire';
import { approval, type Hooks, type Run, type ProviderAdapter } from './types';
import type {WorkItem} from '../../shared/work';
import {plus,zero,type Counts} from '../../shared/types';
import { Normalizer,codexCounts,codexRate, mergeRate } from './normalize';
import type { SandboxMode } from './codex/protocol/SandboxMode';
const policies = { read: ['read-only', 'on-request'], ask: ['workspace-write', 'untrusted'], full: ['danger-full-access', 'never'] } as const satisfies Record<string, readonly [
    SandboxMode,
    string
]>;
export class Codex implements ProviderAdapter {
    private children=new Map<string,{r:Run;w:WorkItem;n:Normalizer;turn?:string;base:Counts;total?:Counts}>();
    
    private commands=new Map<string,{r:Run;w:WorkItem;n:Normalizer}>();
    private commandKey(p:any){return JSON.stringify([p.threadId,p.turnId,p.item?.id??p.itemId])}
    private child(id:string,r:Run,origin:string,item:any,at:number,parent?:string){
        let c=this.children.get(id);if(!c||c.r!==r&&item.tool==='spawnAgent'){
            const w:WorkItem={id,type:'subagent',origin,turnId:r.localTurn!,title:item.prompt||id,background:true,startedAt:at,status:'running',parent};
            const n=new Normalizer((k,d)=>{if(k==='tool.started'){w.activity=d.name??d.type;r.n.emit('work.updated',{...w})}if(['call','message.done','message.delta','tool.started','tool.updated','tool.done','tool.output'].includes(k))r.n.emit(k,{...d,parent:id})},r.island.id,zero(),0,r.cwd);
            c={r,w,n,base:c?.total??zero()};this.children.set(id,c);this.byRemote.set(id,r.thread.id);
        }
        if(item.tool==='spawnAgent'){Object.assign(c.w,{origin,title:item.prompt||c.w.title,model:item.model??undefined,effort:item.reasoningEffort??undefined})}
        return c;
    }
    flushOutputs(){for(const {n,w} of this.commands.values())n.flushOutput(w.id)}
    private lose(){this.flushOutputs();for(const {r,w} of [...this.commands.values(),...this.children.values()])if(w.status==='running'&&(w.background||w.type==='subagent'))r.n.emit('work.updated',{...w,status:'lost',endedAt:Date.now()});this.commands.clear();this.children.clear()}
    async steer(r:Run,text:string){if(!this.wire||!r.remoteTurn||this.live.get(r.thread.id)!==r)throw Error(tr('thread.noActiveTurn'));await this.wire.rpc(r.thread.id,'turn/steer',{threadId:r.thread.remote,expectedTurnId:r.remoteTurn,input:[{type:'text',text,text_elements:[]}]})}
    async workAction(thread:string,id:string,action:'stop'|'output'){const c=this.children.get(id);if(action!=='stop'||!this.wire||c?.r.thread.id!==thread||!c.turn||c.w.status!=='running')throw Error(tr('work.refused'));await this.wire.rpc(thread,'turn/interrupt',{threadId:id,turnId:c.turn});return ''}
    forget(id:string){for(const [cid,c] of this.children)if(c.r.thread.id===id)this.children.delete(cid);this.loaded.delete(id);this.models.delete(id);for(const [remote,owner] of this.byRemote)if(owner===id)this.byRemote.delete(remote)}

    wire?: Wire;
    ready?: Promise<void>;
    private reading?:Promise<void>;initializing = false;
    live = new Map<string, Run>();
    byRemote = new Map<string, string>();
    loaded = new Map<string, string>();
    rates: any = {};
    alive(){return this.wire?.checkAlive()??true}
    constructor(private h: Hooks) { }
    private islandId='';private mainId='codex';private models=new Map<string,string>();
    open(island:Run['island'],cwd:string,id:string) {
        if (this.wire && !this.wire.dead)
            return this.ready!;
        this.islandId=island.id;this.models.clear();this.loaded.clear();
        this.byRemote.clear();
        const w = this.wire = new Wire(island, ['app-server'], cwd, id, (owner, dir, m) => {
            if (dir === 'in' && m?.result?.thread?.id)
                this.byRemote.set(m.result.thread.id, owner);
            if(owner!=='quota' && m?.method!=='account/rateLimits/updated' && m?.method!=='account/rateLimits/read' && !m?.result?.rateLimits)this.h.raw(owner, dir, m);
        }, m => this.byRemote.get(m.params?.threadId || m.params?.thread?.id), m => this.message(m), s => {
            for (const t of this.live.values())
                t.n.end('failed', s, 'crash');
            this.lose();this.live.clear();
        });
        this.initializing = true;
        this.ready = (async () => {
            await w.rpc(id, 'initialize', { clientInfo: { name: 'coopland', title: tr("provider.coopland"), version }, capabilities: { experimentalApi: false, requestAttestation: false } });
            w.write(id, { method: 'initialized' });

            void w.rpc(id, 'model/list').then(v => this.h.models(island.id, (v.data || []).map((m: any) => ({ model: m.model, default: !!m.isDefault, ...(typeof m.defaultReasoningEffort==='string'?{defaultEffort:m.defaultReasoningEffort}:{}), efforts: (m.supportedReasoningEfforts || []).map((x: any) => x.reasoningEffort) })))).catch(() => { });
        })().catch(e => {
            w.close();
            throw e;
        }).finally(() => { if (this.wire === w) this.initializing = false; });
        return this.ready;
    }
    read(island:Run['island'],cwd:string){if(this.reading)return this.reading;let expired=false,timer:NodeJS.Timeout;const query=async()=>{await this.open(island,cwd,'quota');if(expired)return;const v=await this.wire!.rpc('quota','account/rateLimits/read',{excludeResetCreditDetails:true});if(expired)return;this.mainId=v.rateLimits?.limitId??'codex';this.h.quota?.(island.id,'codex-read',v);this.rates={};this.rate(v.rateLimits)};
        this.reading=Promise.race([query(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error(tr("provider.quotaReadTimedOut")))},30000)})]).finally(()=>{clearTimeout(timer);this.reading=undefined});return this.reading}
    rate(raw: any) {
        this.rates = mergeRate(this.rates, raw);
        for (const t of this.live.values())
            t.n.emit('rateLimit', codexRate(t.island.id, this.rates));
    }
    message(m: any) {
        const p = m.params || {};
        if (m.method === 'account/rateLimits/updated') {
            this.h.quota?.(this.islandId,'codex-updated',{...p,mainId:this.mainId});if(!p.rateLimits?.limitId||p.rateLimits.limitId===this.mainId)this.rate(p.rateLimits);
            return;
        }
        const method=m.method,item=p.item??{},at=m.emittedAtMs??Date.now();let child=this.children.get(p.threadId);
        if(method==='turn/started'&&p.turn?.rootTurnId&&p.turn.rootTurnId!==p.turn.id){const root=[...this.live.values()].find(v=>v.remoteTurn===p.turn.rootTurnId);if(root)child=this.child(p.threadId,root,child?.w.origin??p.threadId,{},at)}
        const key=this.commandKey(p),command=this.commands.get(key),local=child?.r.thread.id??this.byRemote.get(p.threadId)??'',active=this.live.get(local),r=command?.r??child?.r??active;
        if(method==='mcpServer/elicitation/request'&&m.id!=null){
            const meta=p._meta, schema=p.requestedSchema, tool=meta?.tool_name, server=p.serverName;
            const wire=this.wire!,reply=(allow:boolean)=>wire.write(local||wire.first,{id:m.id,result:{action:allow?'accept':'decline',content:allow?{}:null,_meta:null}});
            const owner=active&&active===r&&!r.cancel&&!r.n.ended&&typeof p.turnId==='string'&&!!p.turnId&&p.turnId===(child?.turn??r.remoteTurn);
            const empty=p.mode==='form'&&schema?.type==='object'&&(schema.properties===undefined||schema.properties&&typeof schema.properties==='object'&&!Array.isArray(schema.properties)&&!Object.keys(schema.properties).length)&&!schema.required?.length;
            if(!owner||!empty||meta?.codex_approval_kind!=='mcp_tool_call'||typeof server!=='string'||!server||typeof tool!=='string'||!tool){reply(false);return}
            if(server==='coopland'){reply(!!r.collab&&tools.some(t=>t.name===tool));return}
            if(r.thread.workerAccess==='read'){reply(false);return}
            const params=JSON.stringify(meta.tool_params??{},(k,v)=>/^(authorization|cookie|password|secret|api[_-]?key|(?:access|refresh|id)[_-]?token)$/i.test(k)?'[redacted]':v,2);
            approval(r,`${r.localTurn}:${m.id}`,msg('collab.mcpRequest',{server,tool}),params,d=>reply(d==='allow'&&this.live.get(local)===r&&!r.cancel&&!r.n.ended),false);
            return;
        }
        if(r&&item.type==='collabAgentToolCall')for(const cid of item.receiverThreadIds??[]){
            const c=this.child(cid,r,item.id,item,item.startedAtMs??at,child?.w.id),state=item.agentsStates?.[cid];
            if(state){const status=({completed:'completed',errored:'failed',failed:'failed',shutdown:'stopped',interrupted:'stopped',running:'running'} as const)[state.status as 'running'];if(status){c.w.status=status;if(status!=='running')c.w.endedAt??=at}if(state.message)c.w.summary=state.message}
            c.r.n.emit('work.updated',{...c.w});
        }
        if(r&&method==='item/started'&&item.type==='commandExecution'){
            const w:WorkItem={id:item.id,type:'command',origin:item.id,parent:child?.w.id,turnId:r.localTurn!,title:(child?.n??r.n).approvalTarget({...item,itemId:item.id}),background:false,status:'running',startedAt:at};this.commands.set(key,{r,w,n:child?.n??r.n});
        }
        if(command&&(method==='item/commandExecution/outputDelta'||method==='item/completed')){
            const {w,n}=command;
            if(method==='item/completed'){
                n.flushOutput(w.id);this.commands.delete(key);
                Object.assign(w,{status:item.status==='failed'||item.exitCode?'failed':'completed',endedAt:at,exitCode:item.exitCode});
                if(typeof item.aggregatedOutput==='string')w.outputTail=item.aggregatedOutput.slice(-2000);
                if(w.background)r!.n.emit('work.updated',{...w});
            }else w.outputTail=((w.outputTail??'')+(p.delta??'')).slice(-2000);
            n.codex(m);return;
        }
        if(r&&method==='turn/completed')for(const c of this.commands.values())if(c.r===r&&c.w.parent===child?.w.id&&!c.w.background){
            c.w.background=true;r.n.emit('work.updated',{...c.w});
            c.n.batchOutput(c.w.id);
        }
        if(child&&r){
            if(m.id!=null&&method?.endsWith('/requestApproval')&&active!==r){this.wire!.write(local,{id:m.id,result:{decision:p.availableDecisions&&!p.availableDecisions.includes('decline')?'cancel':'decline'}});this.h.workIssue?.(r,child.w.id);return}
            if(method==='turn/started'||method==='turn/completed'){const ended=method==='turn/completed';child.turn=p.turn.id;Object.assign(child.w,{status:!ended?'running':p.turn.status==='completed'?'completed':p.turn.status==='interrupted'?'stopped':'failed',endedAt:ended?at:undefined});r.n.emit('work.updated',{...child.w});return}
            if(method==='thread/tokenUsage/updated'){child.total=codexCounts(p.tokenUsage.total);const counts=plus(child.total,child.base,-1);child.w.usage={total:Object.values(counts).reduce((a,b)=>a+b,0)};r.n.childUsage(child.w.id,counts);r.n.emit('work.updated',{...child.w});r.n.emit('call',{parent:child.w.id});return}
            if(m.id==null&&method!=='serverRequest/resolved'){child.n.codex(m);return}
        }
        if (!r) {
            if (m.method && m.id != null)
                this.wire!.write(this.wire!.first, { id: m.id, error: { code: -32601, message: 'Unsupported request' } });
            return;
        }
        if (m.method === 'turn/started') {
            r.remoteTurn = p.turn.id;
            return;
        }
        if (m.id != null && m.method) {
            if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(m.method)) {
                if(r.thread.workerAccess==='read'){this.wire!.write(local,{id:m.id,result:{decision:p.availableDecisions&&!p.availableDecisions.includes('decline')?'cancel':'decline'}});return}
                // JSON-RPC IDs belong to a process, not to a persisted conversation.
                approval(r, `${r.localTurn}:${m.id}`, child?`${child.w.title} · ${child.n.approvalTarget(p)}`:r.n.approvalTarget(p), p.reason || msg("provider.providerAsksYouToConfirmThisOperation"), d => this.wire!.write(local, { id: m.id, result: { decision: { allow: 'accept', session: 'acceptForSession', deny: Array.isArray(p.availableDecisions) && !p.availableDecisions.includes('decline') ? 'cancel' : 'decline' }[d] } }), !p.availableDecisions || p.availableDecisions.includes('acceptForSession'),(child?.n??r.n).approvalCommand(p),(child?.n??r.n).approvalPreview(p.itemId),{origin:p.itemId,...(child?{workId:child.w.id}:{})});
            }
            else
                this.wire!.write(local, { id: m.id, error: { code: -32601, message: 'Unsupported request' } });
            return;
        }
        if (m.method === 'serverRequest/resolved') {
            const k = `${r.localTurn}:${p.requestId}`;
            if (r.approvals.delete(k))
                r.n.emit('approval.resolved', { id: k, decision: 'closed', by: 'provider' });
        }
        r.n.codex(m);
        if (m.method === 'thread/tokenUsage/updated' && r.n.lastTotal) {
            r.thread.baseline = r.n.lastTotal;
            this.h.save();
        }
        if (r.n.ended&&this.live.get(local)===r)
            this.live.delete(local);
    }
    async send(r: Run) {
        const id = r.thread.id;
        this.live.set(id, r);
        try {
            const starting = !this.wire || this.wire.dead || this.initializing;
            if (starting) r.n.emit('activity', { ...fields('label',msg("provider.startingCodex")) });
            await this.open(r.island,r.cwd,id);if(starting)void (this.h.refresh?.(r.island.id)??this.read(r.island,r.cwd)).catch(()=>{});
            if (starting && !r.n.ended) r.n.emit('activity', { ...fields('label',msg("provider.waitingForResponse")) });
            const w = this.wire!, [sandbox, approvalPolicy] = policies[r.options.permission];
            if(r.getMcp)r.collab=await r.getMcp();if(r.cancel||r.n.ended){r.n.end('interrupted');if(this.live.get(id)===r)this.live.delete(id);return}
            const conf = JSON.stringify([sandbox, r.options.model,r.collab?.token]);
            if (this.loaded.get(id) !== conf) {
                const res = await w.rpc(id, r.thread.remote ? 'thread/resume' : 'thread/start', { ...(r.thread.remote ? { threadId: r.thread.remote } : { ephemeral: false }), ...codexMcp(r.collab),cwd: r.cwd, sandbox, approvalPolicy, ...(r.options.model ? { model: r.options.model } : {}) });
                r.thread.remote = res.thread.id;
                this.byRemote.set(res.thread.id, id);
                this.loaded.set(id, conf);this.models.set(id,res.model??'');
                this.h.save();
                r.n.emit('instructions', { sources: res.instructionSources || [] });
            }
            if (r.cancel) {
                r.n.end('interrupted');
                this.live.delete(id);
                return;
            }
            r.n.emit('rateLimit', codexRate(r.island.id, this.rates));
            const model=r.options.model||this.models.get(id);if(model)r.n.emit('model',{name:model});
            const res = await w.rpc(id, 'turn/start', { threadId: r.thread.remote, approvalPolicy, sandboxPolicy: sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' } : sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', writableRoots: [r.cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }, input: [{ type: 'text', text: r.text, text_elements: [] }], ...(r.options.effort ? { effort: r.options.effort } : {}), ...(r.options.model ? { model: r.options.model } : {}) },success=>{if(success)r.accepted?.()});
            r.remoteTurn = res.turn.id;
            if (r.cancel && !r.n.ended)
                await this.stop(r);
        }
        catch (e) {
            this.live.delete(id);
            throw e;
        }
    }
    async stop(r: Run) {
        r.cancel = true;
        if (r.remoteTurn && !r.n.ended)
            await (r.interrupting ??= this.wire!.rpc(r.thread.id, 'turn/interrupt', { threadId: r.thread.remote, turnId: r.remoteTurn }).then(() => undefined).catch(e => {r.interrupting = undefined; throw e}));
    }
    close() { this.lose();this.wire?.close(); }
}
