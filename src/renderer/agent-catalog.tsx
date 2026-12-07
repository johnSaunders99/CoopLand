import React,{useEffect,useState} from 'react';
import {agents,nodeDocs,type Agent,type AgentStatus} from '../shared/agents';
import type {Api,Island} from '../shared/types';
import {useT} from './language';
import './agent-catalog.css';
export function AgentCatalog({api,add,close}:{api:Api;add:(v:Partial<Island>)=>void;close:()=>void}){
    const tr=useT(),[pass,refresh]=useState(0),[rows,setRows]=useState<Record<string,AgentStatus>>({}),[busy,working]=useState(false),[note,message]=useState('');
    useEffect(()=>{let live=true;working(true);message('');setRows({});api.agentCatalog().then(v=>{if(live)setRows(v)}).catch(e=>{if(live)message(String(e))}).finally(()=>{if(live)working(false)});return ()=>{live=false}},[api,pass]);
    const name=(a:Agent)=>a.name.includes('.')?tr(a.name):a.name;
    async function choose(a:Agent){working(true);try{
        const endpoint=a.kind==='claude-endpoint';const identity=endpoint?await api.endpoint(a.id):{id:crypto.randomUUID(),home:''};
        add({...identity,provider:endpoint?'claude':a.kind as Island['provider'],preset:a.id,name:a.id==='antigravity'?tr('settings.antigravityIsland'):name(a),character:a.character,theme:'',args:[...a.args],exe:a.kind==='acp'?(rows[a.id]?.exe??''):'',model:'',effort:''});
    }catch(e){working(false);message(String(e))}}
    const link=(url:string,label:string)=><button className="agent-link" onClick={()=>api.agentLink(url).catch(e=>message(String(e)))}>{label} ↗</button>;
    return <section className="agent-catalog" data-testid="agent-catalog"><header><div><h2>{tr('agents.title')}</h2><p>{tr('agents.intro')}</p></div><button disabled={busy} onClick={()=>refresh(n=>n+1)}>{tr('agents.refresh')}</button><button onClick={close} disabled={busy&&Object.keys(rows).length>0}>{tr('tray.cancel')}</button></header>
    <p role="status">{note}</p>{agents.map(a=>{const p=rows[a.id],can=p?.state==='installed'||p?.state==='setup'&&(!!p.version&&a.kind==='claude-endpoint'||a.id==='custom-acp');return <div className="agent-row" key={a.id} data-testid={'agent-'+a.id} data-state={p?.state}>
        <details><summary><strong>{name(a)}</strong><small>{tr(p?'agents.'+p.state:'task.checking')}{p?.version?' · '+p.version:''}</small></summary>
        <p>{tr(a.account,{cli:a.bin,name:name(a)})}</p>{p?.reason&&<p>{tr(p.reason)} {p.reason==='agents.node'&&link(nodeDocs,'Node.js')}</p>}{a.minimum&&<p>{tr('agents.minimum',{version:a.minimum})}</p>}
        {a.kind==='acp'&&a.bin&&<p><code>{[a.bin,...a.args].join(' ')}</code></p>}
        {a.command&&<div className="agent-command"><code>{a.command}</code><button onClick={()=>api.copyAgentCommand(a.id).then(()=>message(tr('agents.copied'))).catch(e=>message(String(e)))}>{tr('agents.copy')}</button></div>}
        {!can&&p&&p.state!=='old'&&a.bin&&<p><button disabled={busy} onClick={()=>choose(a)}>{tr('agents.manual')}</button></p>}
        {link(a.install,tr('agents.guide'))} {a.source!==a.install&&link(a.source,tr('agents.reference'))} {a.keys&&link(a.keys,tr('agents.keys'))}</details>
        {can&&<button className="agent-add" disabled={busy} onClick={()=>choose(a)}>{tr(a.kind==='claude-endpoint'||a.id==='custom-acp'?'agents.configure':'settings.addIsland')}</button>}
    </div>})}</section>;
}
