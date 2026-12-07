import {claudeQuota,claudeEvent,exhaust} from './quota.mjs';
import {join} from 'node:path';
import fs from 'node:fs';
let burn;
import {options,finish,editFiles} from './task-turn.mjs';
let scenario;
import { uid, send, scenario as fallback, rows, listen, Tape, remember, recall } from './tape.mjs';
// Opt-in, isolated process census for the desktop lifecycle test. No production IPC.
const traceRoot=process.env.COOPLAND_DATA, trace=traceRoot&&join(traceRoot,'fixture-claude-starts.jsonl');
if(trace&&fs.existsSync(trace)&&!process.argv.includes('--no-session-persistence')){
    const prior=fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s).pid);
    const alive=prior.filter(pid=>{try{process.kill(pid,0);return true}catch{return false}}).length+1;
    fs.appendFileSync(trace,JSON.stringify({pid:process.pid,alive,args:process.argv.includes('--resume')?['--resume',process.argv[process.argv.indexOf('--resume')+1]]:[]})+'\n');
}
const session = process.argv.includes('--resume') ? process.argv[process.argv.indexOf('--resume') + 1] : uid();
const saved = recall('claude', session);
let tape, approval, interruptId, waitingForInterrupt = false, calls = saved?.calls ?? 0, cost = saved?.cost ?? 0;
const reply = (id, success, data = {}) => send({ type: 'control_response', response: { request_id: id, subtype: success ? 'success' : 'error', ...(success ? { response: data } : { error: 'Unknown request' }) } });
const terminal = (stop, failed = false) => {
    tape?.stop();
    approval = null;
    send({ type: 'result', session_id: session, subtype: failed ? 'error_during_execution' : 'success', is_error: failed, terminal_reason: stop, total_cost_usd: cost, usage: { input_tokens: 2, output_tokens: 1 } });
};
function play(prompt) {
    const opt=options(prompt,fallback);scenario=opt.mode;
    if(scenario==='endpoint-auth'){send({type:'result',subtype:'error_during_execution',is_error:true,errors:['401 Authentication required'],usage:{input_tokens:1,output_tokens:0},total_cost_usd:1});return}
    const name = scenario==='preview'?'edit':scenario==='subagent'?'subagent':scenario==='ask'?'ask':scenario === 'approval' ? 'approvalWrite' : scenario === 'tool' ? 'approval' : 'plain', src = rows(scenario === 'interrupt' ? 'claude-app-interrupt-late' : 'claude-stream-' + name);
    interruptId = undefined;
    waitingForInterrupt = false;
    const starts = src.map((x, i) => x.dir === 'out' && x.msg.type === 'user' ? i : -1).filter(i => i >= 0), idx = (calls++) % starts.length;
    const batch = src.slice(starts[idx] + 1, starts[idx + 1]).filter(x => scenario === 'interrupt' || (x.dir === 'in' && x.msg.type !== 'control_response'));
    if(scenario==='slow'){const i=batch.findIndex(r=>r.msg.event?.delta?.type==='text_delta');if(i>=0){const row=batch[i];batch.splice(i,0,...['整理','檢查','交付'].map(text=>({...row,msg:{...row.msg,event:{...row.msg.event,delta:{type:'text_delta',text}}}})))}}
    tape = new Tape(batch, ({ dir, msg: m }) => {
        if (dir === 'out') {
            // At the recorded interrupt boundary, wait for the actual request.
            waitingForInterrupt = !interruptId;
            return !waitingForInterrupt;
        }
        if(scenario==='preview'){for(const b of m.message?.content??[])if(b?.input?.file_path)b.input.file_path=join(process.cwd(),'notes.txt');if(m.request?.input?.file_path)m.request.input.file_path=join(process.cwd(),'notes.txt')}
        if (m.type === 'control_response') m.response.request_id = interruptId;
        if ('session_id' in m)
            m.session_id = session;
        if (m.type === 'control_request') {
            m.request_id=uid();approval = m;
            send(m);
            return false;
        }
        if (m.type === 'result') {
            const plan=finish(opt,process.cwd());if(plan)send({type:'assistant',message:{id:'plan',content:[{type:'text',text:plan}]}});
            cost += Math.max(0, m.total_cost_usd - (idx === 0 ? 0 : src.slice(0, starts[idx]).filter(x => x.msg.type === 'result').at(-1)?.msg.total_cost_usd || 0));
            m.total_cost_usd = cost;
            remember('claude', session, { calls, cost });
        }
        send(m.type==='rate_limit_event'?claudeEvent():m);
        if (m.type === 'system' && m.subtype === 'init') {
            if (scenario==='edit'||scenario==='edit-slow'){burn=setTimeout(()=>{try{for(const file_path of editFiles(process.cwd())){const id=uid();send({type:'assistant',message:{id:uid(),content:[{type:'tool_use',id,name:'Edit',input:{file_path}}]}});send({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:'完成'}]}})}tape.next()}catch{terminal('error',true)}},scenario==='edit-slow'?1500:0);return false}
            if (scenario === 'crash') {
                setTimeout(() => process.exit(9), 40);
                return false;
            }
            if(exhaust('claude',scenario)){send(claudeEvent());terminal('error',true);return false}
            if(scenario==='burn'){let n=0;const step=()=>{send({type:'stream_event',event:{type:'message_start',message:{id:uid(),usage:{input_tokens:50000,output_tokens:0}}}});send(claudeEvent());burn=setTimeout(()=>++n<8?step():send({type:'result',subtype:'success',is_error:false,total_cost_usd:cost,usage:{input_tokens:400000,output_tokens:0}}),300)};step();return false}
            if (scenario === 'limit') {
                send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', unifiedWindows: {} } });
                terminal('error', true);
                return false;
            }
            if (scenario === 'silent') {
                tape.next(Number(process.env.COOPLAND_SILENT_MS) || 60000);
                return false;
            }
            if (scenario === 'repeat'){
                for (let j = 0; j < 3; j++) {
                    const id = uid();
                    send({ type: 'assistant', message: { id: uid(), content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }] } });
                    send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: '測試失敗', is_error: true }] } });
                }
                tape.next(8000);return false;
            }
        }
        return true;
    });
    if(scenario==='slow')tape.delay=Math.round(1500/batch.length);
    tape.next();
}
listen(m => {
    if (m.type === 'control_request') {
        if(m.request.subtype==='get_usage')return reply(m.request_id,true,claudeQuota());
        if (m.request.subtype === 'initialize')
            return reply(m.request_id, true);
        if (m.request.subtype === 'interrupt') {
            clearTimeout(burn);if (scenario === 'interrupt') {
                interruptId = m.request_id;
                if (waitingForInterrupt) {
                    waitingForInterrupt = false;
                    tape.next();
                }
                return;
            }
            reply(m.request_id, true);
            send({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
            tape?.stop();
            approval = null;
            const result = rows('claude-stream-interrupt').find(x => x.msg.type === 'result').msg;
            cost += result.total_cost_usd;
            remember('claude', session, { calls, cost });
            send({ ...result, session_id: session, total_cost_usd: cost });
            return;
        }
        return reply(m.request_id, false);
    }
    if (m.type === 'user')
        return play(typeof m.message.content==='string'?m.message.content:(m.message.content||[]).map(x=>x.text||'').join('\n'));
    if (m.type === 'control_response' && approval && m.response.request_id === approval.request_id) {
        const a = approval;
        approval = null;
        if(a.request.tool_name==='AskUserQuestion'){const text=m.response.response?.behavior==='allow'?Object.values(m.response.response.updatedInput.answers).join('、'):'（略過）';send({type:'assistant',message:{id:uid(),content:[{type:'text',text}]}});terminal('completed');return}
        if (m.response.response?.behavior === 'allow') {
            if(scenario==='preview')fs.writeFileSync(join(process.cwd(),'notes.txt'),a.request.tool_name==='Write'?'alpha\n':'beta\n');
            tape.next();
            return;
        }
        tape.stop();
        send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: a.request.tool_use_id, is_error: true, content: '使用者已拒絕寫入' }] } });
        terminal('completed');
        return;
    }
    reply(m.request_id || '', false);
});
