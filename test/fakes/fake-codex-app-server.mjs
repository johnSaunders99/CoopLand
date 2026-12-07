import {codexQuota,exhaust} from './quota.mjs';
import { uid, send, scenario, rows, listen, Tape, remember, recall } from './tape.mjs';
const base = rows('codex-appserver-plain'), frames = new Map(), approvals = new Map(), sums = new Map();
import {options,finish,editFiles} from './task-turn.mjs';
import {join} from 'node:path';
const dirs=new Map();
let next = 0;
const traceResult = (method) => {
    const id = base.find(r => r.dir === 'out' && r.msg.method === method).msg.id;
    return base.find(r => r.dir === 'in' && r.msg.id === id && !r.msg.method).msg.result;
};
function end(f, status, error = null) {
    clearTimeout(f.burn);f.tape?.stop();
    frames.delete(f.threadId);
    for (const [id, a] of approvals)
        if (a === f)
            approvals.delete(id);
    send({ method: 'turn/completed', params: { threadId: f.threadId, turn: { id: f.turnId, status, error } } });
}
function reportTotal(f) {
    const total = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0, ...sums.get(f.threadId) };
    send({method:'account/rateLimits/updated',params:{rateLimits:codexQuota().rateLimits}});send({ method: 'thread/tokenUsage/updated', params: { threadId: f.threadId, turnId: f.turnId, tokenUsage: { total } } });
}
function play(f) {
    const scenario=f.opt.mode;
    const mode = ['preview','preview-external'].includes(scenario)?'edit':scenario === 'approval' ? 'approval' : scenario === 'interrupt' ? 'interrupt' : 'plain';
    const source = rows('codex-appserver-' + mode);
    const slice = source.slice(source.findIndex(x => x.msg?.method === 'turn/started')).filter(x => x.dir === 'in' && x.msg.method);
    const start = { ...(sums.get(f.threadId) || {}) };
    if(scenario==='slow'){const idx=slice.findIndex(r=>r.msg.method==='item/agentMessage/delta');if(idx>=0)slice.splice(idx,0,...['整理','檢查','交付'].map(delta=>({msg:{...slice[idx].msg,params:{...slice[idx].msg.params,delta}}})));}
    f.tape = new Tape(slice, r => {
        const m = r.msg, p = m.params || {};
        if(['preview','preview-external'].includes(scenario))for(const c of p.item?.changes??[])c.path=join(dirs.get(f.threadId),scenario==='preview-external'?'../outside.txt':'notes.txt');
        if (p.threadId)
            p.threadId = f.threadId;
        if (p.turnId)
            p.turnId = f.turnId;
        if (p.turn)
            p.turn.id = f.turnId;
        if(m.method==='account/rateLimits/updated')p.rateLimits=codexQuota().rateLimits;
        if (m.method === 'turn/completed') {
            if (scenario === 'interrupt')
                return false;
            const plan=finish(f.opt,dirs.get(f.threadId));if(plan)send({method:'item/completed',params:{threadId:f.threadId,item:{type:'agentMessage',id:'plan',text:plan}}});
            end(f, p.turn.status, p.turn.error);
            return false;
        }
        if (m.method.endsWith('/requestApproval')) {
            m.id = ++next;
            approvals.set(m.id, f);
            f.item = p.itemId;
            send(m);
            return false;
        }
        if (m.method === 'thread/tokenUsage/updated') {
            const u = p.tokenUsage.total;
            for (const k in u)
                u[k] += (start[k] || 0);
            sums.set(f.threadId, u);
            remember('codex', f.threadId, u);
        }
        send(m);
        if (m.method === 'turn/started') {
            if(['edit','edit-slow','edit-shell'].includes(scenario)){f.burn=setTimeout(()=>{try{const changes=editFiles(dirs.get(f.threadId)).map(path=>({path}));for(const stage of ['started','completed'])send({method:'item/'+stage,params:{threadId:f.threadId,turnId:f.turnId,item:{id:'edit',...(scenario==='edit-shell'?{type:'commandExecution',command:'fixture edit'}:{type:'fileChange',changes}),status:'completed'}}});f.tape.next()}catch(e){end(f,'failed',{message:e.message})}},scenario==='edit-slow'?1500:0);return false}
            if(scenario==='slow'){f.tape.delay=Math.round(1500/slice.length);reportTotal(f)}
            if (scenario === 'interrupt') reportTotal(f);
            if (scenario === 'crash') {
                setTimeout(() => process.exit(9), 60);
                return false;
            }
            if(exhaust('codex',scenario)){send({method:'account/rateLimits/updated',params:{rateLimits:codexQuota().rateLimits}});send({method:'item/completed',params:{threadId:f.threadId,item:{id:'progress',type:'fileChange',changes:[{path:'draft.md'}],status:'completed'}}});end(f,'failed',{message:'模擬額度用盡',codexErrorInfo:'usageLimitExceeded'});return false}
            if(scenario==='burn'){let n=0;const step=()=>{const u={...start,inputTokens:(start.inputTokens||0)+ ++n*50000,outputTokens:start.outputTokens||0,cachedInputTokens:0,reasoningOutputTokens:0};sums.set(f.threadId,u);remember('codex',f.threadId,u);reportTotal(f);f.burn=setTimeout(()=>n<8?step():end(f,'completed'),300)};step();return false}
            if (scenario === 'limit') {
                end(f, 'failed', { message: '模擬額度用盡', codexErrorInfo: 'usageLimitExceeded' });
                return false;
            }
            if (scenario === 'silent') {
                f.tape.next(Number(process.env.COOPLAND_SILENT_MS) || 60000);
                return false;
            }
            if (scenario === 'repeat') {
                for (let i = 0; i < 3; i++)
                    for (const stage of ['started', 'completed'])
                        send({ method: 'item/' + stage, params: { threadId: f.threadId, turnId: f.turnId, item: { id: 'repeat' + i, type: 'commandExecution', command: 'npm test', aggregatedOutput:'測試失敗',exitCode: 1 } } });
                f.tape.next(8000);return false;
            }
        }
        if (scenario === 'interrupt' && m.method === 'item/agentMessage/delta')
            return false;
        return true;
    });
    f.tape.next();
}
listen(m => {
    const ok = result => send({ id: m.id, result }), bad = () => send({ id: m.id, error: { code: -32601, message: 'Unknown request' } }), p = m.params || {};
    if (!m.method) {
        const f = approvals.get(m.id);
        if (!f)
            return bad();
        approvals.delete(m.id);
        if (['decline', 'cancel'].includes(m.result?.decision)) {
            send({ method: 'item/completed', params: { threadId: f.threadId, turnId: f.turnId, item: { type: 'commandExecution', id: f.item, status: 'declined', aggregatedOutput: '已拒絕執行' } } });
            end(f, 'completed');
        }
        else if (['accept', 'acceptForSession'].includes(m.result?.decision))
            f.tape.next();
        else
            bad();
        return;
    }
    switch (m.method) {
        case 'account/rateLimits/read': if(p.excludeResetCreditDetails!==true)return bad();ok(codexQuota());break;
        case 'initialize':
        case 'account/usage/read':
            ok(traceResult(m.method));
            break;
        case 'initialized': break;
        case 'model/list':
            ok({ data: [{ model: 'fixture', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' },{reasoningEffort:'max'}] }] });
            break;
        case 'thread/start':
        case 'thread/resume': {
            const r = traceResult('thread/start'), id = p.threadId || uid();
            if (p.threadId) {
                const saved = recall('codex', id);
                if (!saved)
                    return send({ id: m.id, error: { code: -32602, message: '找不到模擬對話串' } });
                sums.set(id, saved);
            }
            else
                remember('codex', id, {});
            dirs.set(id,p.cwd);
            ok({ ...r, thread: { ...r.thread, id }, instructionSources: [p.cwd + '\\AGENTS.md'] });
            break;
        }
        case 'turn/start': {
            const f = { threadId: p.threadId, turnId: uid(),opt:options(p.input?.[0]?.text||'',scenario) };
            frames.set(f.threadId, f);
            ok({ turn: { id: f.turnId, status: 'inProgress' } });
            play(f);
            break;
        }
        case 'turn/interrupt': {
            const f = frames.get(p.threadId);
            if (!f || p.turnId !== f.turnId)
                return bad();
            ok({});
            reportTotal(f);
            end(f, 'interrupted');
            break;
        }
        default: bad();
    }
});
