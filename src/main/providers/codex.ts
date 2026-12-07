import { version } from '../../../package.json';
import { tr, fields, msg } from '../../shared/i18n';
import { Wire } from './wire';
import { approval, type Hooks, type Run, type ProviderAdapter } from './types';
import { codexRate, mergeRate } from './normalize';
import type { SandboxMode } from './codex/protocol/SandboxMode';
const policies = { read: ['read-only', 'on-request'], ask: ['workspace-write', 'untrusted'], full: ['danger-full-access', 'never'] } as const satisfies Record<string, readonly [
    SandboxMode,
    string
]>;
export class Codex implements ProviderAdapter {
    forget(id:string){this.loaded.delete(id);this.models.delete(id);for(const [remote,owner] of this.byRemote)if(owner===id)this.byRemote.delete(remote)}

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
            this.live.clear();
        });
        this.initializing = true;
        this.ready = (async () => {
            await w.rpc(id, 'initialize', { clientInfo: { name: 'coopland', title: tr("provider.coopland"), version }, capabilities: { experimentalApi: false, requestAttestation: false } });
            w.write(id, { method: 'initialized' });

            void w.rpc(id, 'model/list').then(v => this.h.models(island.id, (v.data || []).map((m: any) => ({ model: m.model, default: !!m.isDefault, efforts: (m.supportedReasoningEfforts || []).map((x: any) => x.reasoningEffort) })))).catch(() => { });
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
        const local = this.byRemote.get(p.threadId) || '', r = this.live.get(local);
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
                // JSON-RPC IDs belong to a process, not to a persisted conversation.
                approval(r, `${r.localTurn}:${m.id}`, r.n.approvalTarget(p), p.reason || msg("provider.providerAsksYouToConfirmThisOperation"), d => this.wire!.write(local, { id: m.id, result: { decision: { allow: 'accept', session: 'acceptForSession', deny: Array.isArray(p.availableDecisions) && !p.availableDecisions.includes('decline') ? 'cancel' : 'decline' }[d] } }), !p.availableDecisions || p.availableDecisions.includes('acceptForSession'),r.n.approvalCommand(p),r.n.approvalPreview(p.itemId));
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
        if (r.n.ended)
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
            const conf = JSON.stringify([sandbox, r.options.model]);
            if (this.loaded.get(id) !== conf) {
                const res = await w.rpc(id, r.thread.remote ? 'thread/resume' : 'thread/start', { ...(r.thread.remote ? { threadId: r.thread.remote } : { ephemeral: false }), cwd: r.cwd, sandbox, approvalPolicy, ...(r.options.model ? { model: r.options.model } : {}) });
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
    close() { this.wire?.close(); }
}
