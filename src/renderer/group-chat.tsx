import React,{useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {Api,Snapshot} from '../shared/types';
import {t,tokens,type Lang} from '../shared/i18n';
import {compact,date} from '../shared/i18n/format';
import {caps,chatMember,defaultPersonas,maskShare,memberStatus,members,sleepyDefault,textMax,usageTotal,type ChatMessage,type GroupView,type Member} from '../shared/group-chat';
import {characters,outfits} from '../shared/island-art';
import {Avatar} from './chat-chrome';
import {characterName} from './islands/names';
import {renderShare} from './group-share';
import credits from './assets/island/CREDITS.md?raw';
import './group-chat.css';

// One copy of the group chat for the whole window: read once, then main pushes every change on its own channel.
let view:GroupView|undefined,started=false,selected=(()=>{try{return localStorage.getItem('group:selected')??''}catch{return ''}})();
const listeners=new Set<()=>void>(),notify=()=>listeners.forEach(f=>f());
function start(api:Api){
    if(started)return;started=true;
    api.group.watch(v=>{view=v;notify()});
    api.group.read().then(v=>{view??=v;notify()},()=>{started=false});
}
const subscribe=(f:()=>void)=>{listeners.add(f);return()=>{listeners.delete(f)}};
export function useGroups(api:Api){start(api);return useSyncExternalStore(subscribe,()=>view)}
export function selectGroup(id:string){selected=id;try{localStorage.setItem('group:selected',id)}catch{/* private mode */}notify()}
const useSelected=()=>useSyncExternalStore(subscribe,()=>selected);
const character=(key?:string)=>characters.find(c=>c.key===key);
// The lounge seats: every chat member, thinking while it types, dozing while sleepy.
export function lounge(s:Snapshot,v?:GroupView){
    const busy=new Set(Object.values(v?.typing??{})),lang=s.settings.language,list=members(s.settings.islands,lang);
    const seats=list.map((m,n)=>{const st=memberStatus(m.island,s.quota?.[m.island.id],v?.sleepyPct??sleepyDefault);
        return {island:m.island.id,anim:busy.has(m.island.id)?'think':st.sleepy?'sleep':n%2?'read':'tea'}});
    return {seats,status:list.length?t(lang,'group.roomStatus',{names:list.map(m=>m.name).join(', ')}):t(lang,'group.noMembers')};
}

// AGENT mode: the groups under the conversations in the sidebar.
export function GroupNav({api,lang,open,active}:{api:Api;lang:Lang;open:()=>void;active:boolean}){
    const v=useGroups(api),current=useSelected();
    const create=async()=>{const id=await api.group.create(t(lang,'group.newTitle',{n:(v?.groups.length??0)+1}));selectGroup(id);open()};
    // The AGENT sidebar has no row to spare (visible-work needs three conversations in view at 1280×800): the list shows
    // once a group exists; the first one is made on the group page, reached from the life island.
    if(!v?.groups.length)return null;
    return <div className="group-nav" data-testid="group-nav"><div className="cap">{t(lang,'group.groups')}<button className="subtle" aria-label={t(lang,'group.new')} title={t(lang,'group.new')} onClick={()=>void create()}>+</button></div>
        {v?.groups.map(g=><button key={g.id} data-testid="group-nav-item" className={'thread'+(active&&g.id===current?' selected':'')} onClick={()=>{selectGroup(g.id);open()}}><b aria-hidden="true">#</b><span>{g.title}<small>{v.typing[g.id]?t(lang,'group.typingShort'):lastLine(g.messages)}</small></span></button>)}
    </div>;
}
const lastLine=(ms:ChatMessage[])=>{for(let n=ms.length-1;n>=0;n--){const m=ms[n];if(m.kind!=='notice')return m.text.slice(0,40)}return ''};

export function GroupChat({s,api,openLife}:{s:Snapshot;api:Api;openLife?:()=>void}){
    const lang=s.settings.language,v=useGroups(api),current=useSelected();
    const g=v?.groups.find(x=>x.id===current)??v?.groups.at(-1);
    const [draft,setDraft]=useState(''),[error,setError]=useState(''),[renaming,setRenaming]=useState<string|null>(null);
    const [sharing,setSharing]=useState(false),[picked,pick]=useState<Set<string>>(new Set()),[mask,setMask]=useState(true),[note,setNote]=useState('');
    const log=useRef<HTMLDivElement>(null),box=useRef<HTMLTextAreaElement>(null);
    const all=members(s.settings.islands,lang,true),talkers=all.filter(m=>chatMember(m.island));
    const typing=g&&v?.typing[g.id],busy=!!typing;
    const act=(f:()=>Promise<unknown>)=>f().then(()=>setError(''),e=>setError(String(e?.message??e)));
    useLayoutEffect(()=>{const el=log.current;if(el)el.scrollTop=el.scrollHeight},[g?.id,g?.messages.length,typing]);
    useEffect(()=>{setSharing(false);pick(new Set());setRenaming(null);setNote('')},[g?.id]);
    const nameOf=(island?:string,key?:string)=>all.find(m=>m.island.id===island)?.name??(key?characterName(lang,key)??key:'');
    const time=(at:number)=>date(lang,at,{hour:'2-digit',minute:'2-digit'});
    const create=()=>act(async()=>selectGroup(await api.group.create(t(lang,'group.newTitle',{n:(v?.groups.length??0)+1}))));
    const send=()=>{const text=draft.trim();if(!g||!text||busy||!v?.noticeSeen)return;setDraft('');act(()=>api.group.send(g.id,text)).catch(()=>{});box.current?.focus()};
    const mention=(m:Member)=>{setDraft(d=>(d&&!/\s$/.test(d)?d+' ':d)+'@'+m.name+' ');box.current?.focus()};
    const share=async()=>{
        if(!g)return;
        const projects=s.state.projects.map(p=>({name:p.name,path:p.path})),hide=(x:string)=>mask?maskShare(x,{projects,path:t(lang,'group.maskedPath'),project:t(lang,'group.maskedProject')}):x;
        const rows=g.messages.filter(m=>picked.has(m.id)&&m.kind!=='notice').map(m=>m.kind==='user'
            ?{name:t(lang,'group.you'),text:hide(m.text),mine:true,meta:time(m.at)}
            :m.kind==='member'?{name:nameOf(m.island,m.character),character:character(m.character),text:hide(m.text),mine:false,meta:[tokens(usageTotal(m.usage),compact(lang,usageTotal(m.usage))),time(m.at)].join(' · ')}:null).filter(<T,>(x:T|null):x is T=>!!x);
        const quote=credits.split(/\r?\n/).filter(l=>l.startsWith('> ')&&l.length>2).map(l=>l.slice(2)),source=/\[([^\]]+)\]\((https:\/\/[^)]+)\)/.exec(credits);
        // The attribution line from CREDITS.md, as written there (Chinese for zh, English otherwise), and its source.
        const credit=[quote[lang.startsWith('zh')?0:quote.length-1]??'',source?`${source[2].replace(/^https:\/\//,'')} · MIT`:''].filter(Boolean);
        const png=await renderShare({title:t(lang,'group.shareTitle',{title:hide(g.title)}),subtitle:date(lang,Date.now(),{year:'numeric',month:'2-digit',day:'2-digit'}),rows,credit});
        const file=await api.group.savePng(png,g.title);
        if(file){setNote(t(lang,'group.saved',{path:file}));setSharing(false);pick(new Set())}
    };
    if(!v)return <section className="group-chat" data-testid="group-chat"><p role="status">{t(lang,'checkpoint.loading')}</p></section>;
    return <section className="group-chat" data-testid="group-chat" aria-label={t(lang,'group.title')}>
        <header className="group-head">
            {renaming!==null&&g?<form className="group-rename" onSubmit={e=>{e.preventDefault();if(renaming.trim())act(()=>api.group.rename(g.id,renaming.trim())).then(()=>setRenaming(null))}}>
                <input aria-label={t(lang,'group.titleLabel')} maxLength={60} autoFocus value={renaming} onChange={e=>setRenaming(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setRenaming(null)}}/><button className="primary" disabled={!renaming.trim()}>{t(lang,'group.rename')}</button></form>
            :<label>{t(lang,'group.groups')}<select data-testid="group-select" value={g?.id??''} onChange={e=>selectGroup(e.target.value)}>{!g&&<option value="">—</option>}{v.groups.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>}
            <div className="group-tools">
                <button data-testid="group-new" onClick={()=>void create()}>{t(lang,'group.new')}</button>
                {g&&renaming===null&&<button onClick={()=>setRenaming(g.title)}>{t(lang,'group.rename')}</button>}
                {g&&<button data-testid="group-share" aria-pressed={sharing} onClick={()=>{setSharing(!sharing);pick(new Set());setNote('')}}>{t(lang,'group.share')}</button>}
                {openLife&&<button onClick={openLife}>{t(lang,'life.title')}</button>}
                {g&&<button className="subtle" disabled={busy} onClick={()=>act(async()=>{if(await api.group.remove(g.id))selectGroup('')})}>{t(lang,'group.remove')}</button>}
            </div>
        </header>
        <div className="group-members" aria-label={t(lang,'group.members')}>{all.map(m=>{
            const st=memberStatus(m.island,s.quota?.[m.island.id],v.sleepyPct),live=chatMember(m.island);
            const state=!live?t(lang,'group.later'):typing===m.island.id?t(lang,'group.typingShort'):st.asleep?t(lang,'group.asleepState'):st.sleepy?t(lang,'group.sleepy',{pct:st.pct}):'';
            return <button key={m.island.id} className="group-member" data-testid={'group-member-'+m.character} data-state={!live?'later':st.asleep?'asleep':st.sleepy?'sleepy':'awake'} disabled={!live||!g} title={live?t(lang,'group.mention',{name:m.name}):t(lang,'group.later')} onClick={()=>mention(m)}>
                <Avatar character={character(m.character)} size="sm" anim={typing===m.island.id?'think':st.sleepy&&live?'sleep':'idle'}/><span>{m.name}</span>{state&&<small>{state}</small>}</button>})}
        </div>
        {!v.noticeSeen&&<aside className="group-notice" data-testid="group-notice"><strong>{t(lang,'group.noticeTitle')}</strong><ul><li>{t(lang,'group.notice1')}</li><li>{t(lang,'group.notice2')}</li><li>{t(lang,'group.notice3')}</li></ul><button className="primary" onClick={()=>act(()=>api.group.seen())}>{t(lang,'group.noticeOk')}</button></aside>}
        <div className="group-log" ref={log} data-testid="group-log" aria-live="polite">
            {!g?<div className="group-empty"><p>{t(lang,'group.empty')}</p><button className="primary" onClick={()=>void create()}>{t(lang,'group.new')}</button></div>
            :!g.messages.length?<p className="group-empty">{t(lang,'group.emptyMessages')}</p>
            :g.messages.map(m=>{
                if(m.kind==='notice')return <p key={m.id} className="group-line" role="note" data-notice={m.notice} title={m.detail}>{t(lang,'group.'+m.notice,{name:nameOf(m.island,m.character),pct:m.pct??0})}</p>;
                const pinned=g.pins.includes(m.id),total=m.kind==='member'?usageTotal(m.usage):0;
                const pickBox=sharing&&<input type="checkbox" className="group-pick" aria-label={t(lang,'group.select')} checked={picked.has(m.id)} onChange={e=>{const next=new Set(picked);if(e.target.checked)next.add(m.id);else next.delete(m.id);pick(next)}}/>;
                return <div key={m.id} className={'group-msg'+(m.kind==='user'?' mine':'')+(pinned?' pinned':'')} data-testid={'group-msg-'+m.kind}>
                    {pickBox}{m.kind==='member'&&<Avatar character={character(m.character)} label={nameOf(m.island,m.character)}/>}
                    <div className="group-bubble">{m.kind==='member'&&<b>{nameOf(m.island,m.character)}</b>}<p>{m.text}</p>
                        <small>{m.kind==='member'&&<span className="group-cost" data-testid="group-cost" title={t(lang,'group.tokenDetail',{input:compact(lang,m.usage.input),cacheRead:compact(lang,m.usage.cacheRead),cacheWrite:compact(lang,m.usage.cacheWrite),output:compact(lang,m.usage.output)})}>{tokens(total,compact(lang,total))}</span>}
                            <time>{time(m.at)}</time>{pinned&&<span>{t(lang,'group.pinned')}</span>}
                            <button className="subtle group-pin" aria-pressed={pinned} onClick={()=>act(()=>api.group.pin(g.id,m.id,!pinned))}>{t(lang,pinned?'group.unpin':'group.pin')}</button></small></div></div>;
            })}
        </div>
        {typing&&<p className="group-typing" role="status" data-testid="group-typing">{t(lang,'group.typing',{name:nameOf(typing)})}</p>}
        {error&&<p className="group-error" role="alert">{error}</p>}
        {note&&<p className="group-note" role="status" data-testid="group-saved">{note}</p>}
        {g&&(sharing?<div className="group-share-bar" data-testid="group-share-bar"><small>{t(lang,'group.shareHint')}</small>
            <label><input type="checkbox" checked={mask} onChange={e=>setMask(e.target.checked)}/>{t(lang,'group.mask')}</label>
            <div className="group-tools"><button onClick={()=>{setSharing(false);pick(new Set())}}>{t(lang,'tray.cancel')}</button><button className="primary" data-testid="group-save-png" disabled={!picked.size} onClick={()=>act(share)}>{t(lang,'group.savePng')}</button></div></div>
        :<footer className="group-compose">
            <textarea ref={box} aria-label={t(lang,'chat.message')} placeholder={t(lang,'group.placeholder')} maxLength={textMax} value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/>
            <div className="group-tools">
                <button title={t(lang,'group.chatterHint')} disabled={busy||!talkers.length||!v.noticeSeen} data-testid="group-chatter" onClick={()=>act(()=>api.group.chatter(g.id))}>{t(lang,'group.chatter')}</button>
                {busy?<button className="stop" onClick={()=>act(()=>api.group.stop(g.id))}>{t(lang,'group.stop')}</button>:<button className="primary" data-testid="group-send" disabled={!draft.trim()||!v.noticeSeen} onClick={send}>{t(lang,'group.send')}</button>}
            </div>
        </footer>)}
    </section>;
}

// Settings › 群聊: the sleepy threshold and the persona cards. Saved at once through the group chat's own IPC.
export function GroupChatSettings({snapshot,api}:{snapshot:Snapshot;api:Api}){
    const lang=snapshot.settings.language,v=useGroups(api),[note,setNote]=useState('');
    const keys=[...new Set([...outfits(snapshot.settings.islands).map(o=>o.character.key),...Object.keys(defaultPersonas)])];
    const [cards,setCards]=useState<Record<string,string>>({}),[pct,setPct]=useState<number|null>(null);
    useEffect(()=>{if(v){setCards({...v.personas});setPct(v.sleepyPct)}},[!!v]);
    const save=(patch:Parameters<Api['group']['config']>[0])=>api.group.config(patch).then(()=>setNote(t(lang,'group.settingsSaved')),e=>setNote(String(e?.message??e)));
    if(!v)return <p role="status">{t(lang,'checkpoint.loading')}</p>;
    return <section className="group-settings" data-testid="group-settings"><h1>{t(lang,'group.settings')}</h1><p>{t(lang,'group.settingsNote')}</p>
        <label className="group-threshold">{t(lang,'group.sleepyThreshold')}<input type="number" data-testid="group-sleepy" min={1} max={100} value={pct??sleepyDefault} onChange={e=>setPct(Number(e.target.value))} onBlur={()=>{if(pct&&Number.isInteger(pct)&&pct>=1&&pct<=100&&pct!==v.sleepyPct)void save({sleepyPct:pct})}}/>%</label>
        <h2>{t(lang,'group.personas')}</h2><p>{t(lang,'group.personasHint')}</p>
        <div className="group-cards">{keys.map(k=>{const value=cards[k]??'',edited=value.trim()&&value!==v.personas[k];return <label key={k} className="group-card">
            <span><Avatar character={character(k)} size="sm"/>{characterName(lang,k)??k}</span>
            <textarea rows={3} maxLength={caps.persona} placeholder={t(lang,'group.persona.'+(k in defaultPersonas?k:'generic'))} value={value} onChange={e=>setCards({...cards,[k]:e.target.value})} onBlur={()=>{if(edited||!value.trim()&&v.personas[k])void save({personas:{...v.personas,...cards,[k]:value}})}}/>
            {v.personas[k]&&<button className="subtle" onClick={()=>{const next={...cards,[k]:''};setCards(next);void save({personas:{...v.personas,[k]:''}})}}>{t(lang,'group.personaReset')}</button>}</label>})}</div>
        <p role="status">{note}</p></section>;
}
