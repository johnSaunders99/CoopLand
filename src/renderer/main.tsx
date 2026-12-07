import {WorkCard,WorkOverview,Working,countLabel} from './work';
import type {WorkItem} from '../shared/work';
import {ThreadMenu,type Anchor} from './thread-menu';
import {StatsPage} from './stats';
import type {Card} from './view';
import {FloatBar} from './islands/FloatBar';
import {apply} from './snapshot';
import {IslandsPage} from './islands/IslandsPage';
import {tokens,countText} from '../shared/i18n';
import {LanguageContext} from './language';
import {language as activeLang} from '../shared/i18n';
import {locale,date} from '../shared/i18n/format';
import {threadTitle} from '../shared/i18n/legacy';
import { tr, setLanguage,htmlLanguage,language,text as localText } from '../shared/i18n';
import {Changes} from './checkpoints';
import {Cap,QuotaNav,UsagePage,permit,Pause,handoff,Meter} from './quota';
import {budgetLabel} from '../shared/quota';
import {forecast,aggregate,history,costText,turnCost} from '../shared/history';
import {tokenSum as officialTokens} from '../shared/ledger';
import {agyWarning} from './settings';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {flushSync} from 'react-dom';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import { removalPending,efforts, keys, categories, type Api, type Snapshot, type Update, type Options, type Island, type Counts } from '../shared/types';
import {threadWatch} from '../shared/watch';
import {RequestForm,InboxPage} from './inbox';
import type {Target} from '../shared/types';
import { view } from './view';
import { SettingsPane } from './settings';
import './style.css';
import {TaskPage,NewTask} from './task-page';
import {done} from '../shared/tasks';
import {ledger} from './ledger';
declare global {
    interface Window {
        coop: Api;
    }
}
const api = window.coop, fmt = (n: number) => n.toLocaleString(locale(activeLang())), sum = (c: Counts) => keys.reduce((a, k) => a + (c[k] || 0), 0);
const labels = () => ([tr("usage.input"), tr("usage.cacheRead"), tr("usage.cacheWrite"), tr("usage.output"), tr("usage.reasoning")]);
const empty: never[] = [];
function Mark({ large = false }: {
    large?: boolean;
}) {
    return <svg viewBox="0 0 80 64" width={large ? 96 : 44} aria-hidden="true" fill="none">
    <path d="m5 45 18-16 13 5 13-22 25 33-36 12z" fill="#92b9a1"/>
    <path d="m5 45 31-11 13-22-5 26-6 19z" fill="#37775e"/>
    <path d="m5 50 33 11 36-12M17 17l8-4 7 2" stroke="#709687" strokeWidth="2"/>
    <circle cx="64" cy="13" r="5" fill="#d0a569"/>
    </svg>;
}
const badge = (i?: Island) => i?.provider === 'claude' ? '✳' : i?.provider==='acp'?'△':'⌘';
import {ChangesPreview,Reveal,ReceiptLabel} from './flow';
function ToolCard({card:c,lang,thread}:{thread:string;card:Card;lang:Snapshot['settings']['language']}) {
    const d=c.d;
    return <details key={c.key} className="tool"><summary>{localText(lang,d,'title') || tr("chat.toolOutput")}</summary>{d.fullPaths?.length > 0 && <><small>{tr("chat.fullPath")}</small>{d.fullPaths.map((p:string,i:number)=><div key={i}><code>{p}</code><Reveal thread={thread} path={p}/></div>)}</>}<ChangesPreview value={d.preview} thread={thread}/>{d.prompt&&<pre>{d.prompt}</pre>}{d.rawCommand && <details><summary>{tr("chat.originalCommand")}</summary><pre>{d.rawCommand}</pre></details>}{c.children?.map(child=>child.kind==='tool'?<ToolCard key={child.key} card={child} lang={lang} thread={thread}/>:<p className="child-message" key={child.key}>{child.d.text}</p>)}{d.type==='agent'&&c.children?.length?<details><summary>{tr('chat.toolOutput')}</summary><pre>{d.output || tr("chat.noOutputYet")}</pre></details>:<pre>{d.output || tr("chat.noOutputYet")}</pre>}{d.exitCode != null && <small>{tr("chat.exitCode")} {d.exitCode}</small>}</details>
}
function App() {
    const [s, set] = useState<Snapshot | null>(null), [pid, P] = useState(''), [tid, T] = useState(''), [island, I] = useState(''), [settings, S] = useState(false), [error, err] = useState(''), [drafts, setDrafts] = useState<Record<string, string>>({}), [opts, O] = useState<Options>({ model: '', effort: '', permission: 'ask' }), [now, clock] = useState(Date.now), [rename, R] = useState('');
    const [menu,M]=useState<Anchor|null>(null),lastChat=useRef('');
    const firstSeen=useRef(new Map<string,number>());
    useMemo(()=>{for(const i of s?.settings.islands??[])if(!firstSeen.current.has(i.id))firstSeen.current.set(i.id,s?.islandFirstSeen?.[i.id]??Date.now())},[s?.settings.islands]);
    if(s)setLanguage(s.settings.language);
    useEffect(()=>{if(s){document.documentElement.lang=htmlLanguage(s.settings.language);document.title=tr('brand.name')}},[s?.settings.language]);
    const [taskId,Q]=useState(''),[jump,J]=useState('');
    const openLedger=React.useCallback(()=>Q('quota'),[]);
    const [nav,N]=useState<Target>(),[focus,F]=useState('');
    const [folded, fold] = useState<Record<string,boolean>>({});
    const bottom = useRef<HTMLDivElement>(null), follow = useRef(true), editing = useRef(false);
    useEffect(() => {
        let ready = false;
        const queue: Update[] = [];
        const off = api.watch(u => {if('navigate' in u)N(u.navigate);else if('clock' in u)clock(u.clock);else if(ready){if('index' in u)clock(Date.now());set(s=>s?apply(s,u):s)}else queue.push(u)});
        api.snapshot().then(s => {
            s=queue.reduce((s,u)=>apply(s,u),s);set(s);
            ready = true;
            const t = s.state.threads.find(x=>!x.archivedAt&&!removalPending(s.state,x.id));
            if(t?.task){Q(t.task);T('')}else T(t?.id || '');
            P(t?.project || s.state.projects[0]?.id || '');
            I(t?.island || s.settings.islands[0].id);
        }).catch(e => err(String(e)));
        return off;
    }, []);
    useEffect(()=>{if(taskId==='islands'&&!settings)return;const h=setInterval(()=>clock(Date.now()),2000);return()=>clearInterval(h)},[taskId,settings]);
    const t = s?.state.threads.find(x => x.id === tid&&!removalPending(s.state,tid)), project = s?.state.projects.find(x => x.id === (t?.project || pid)), isl = s?.settings.islands.find(x => x.id === (t?.island || island))??s?.settings.islands[0], rows = t?s!.logs[tid] || empty:empty, v = useMemo(() => view(rows, now), [rows, now,s?.settings.language]);
    useEffect(()=>{if(!nav||!s)return;S(false);if(nav.type==='inbox'){Q('inbox');T('')}else if(nav.type==='thread'){const th=s.state.threads.find(x=>x.id===nav.id);if(th&&!removalPending(s.state,th.id)){Q('');P(th.project);I(th.island);T(th.id)}}else if(nav.type==='task'){const task=s.state.tasks.find(x=>x.id===nav.id);if(task){Q(task.id);P(task.project);T('')}}N(undefined)},[nav,s]);
    const ready=!!s;useEffect(()=>{if(ready)api.viewing(settings||taskId==='quota'||taskId==='islands'||taskId==='stats'?{type:'other'}:taskId==='inbox'?{type:'inbox'}:taskId&&taskId!=='new'?{type:'task',id:taskId}:tid&&t?{type:'thread',id:tid}:{type:'other'}).catch(e=>err(String(e)))},[ready,settings,taskId,tid,t?.id]);
    useEffect(()=>{if(tid&&t&&!settings&&!taskId)lastChat.current=tid},[tid,t,settings,taskId]);
    useEffect(()=>{if(s&&tid&&!t){T('');setDrafts(prev=>{const next={...prev};delete next[tid];return next})}},[s,tid,t]);
    const draftKey = tid || 'new:' + pid + ':' + (isl?.id??island);
    const draft = drafts[draftKey] || '';
    // Typing can arrive after a created thread's id is queued but before React re-renders; write to the newest key.
    const keyRef = useRef(draftKey);
    keyRef.current = draftKey;
    useEffect(() => {
        R(prev=>prev===tid?prev:'');
        follow.current = true;
        if (t)
            O(t.options);
        else if (isl)
            O({ model: isl.model, effort: isl.effort, permission: 'ask' });
    }, [tid, isl?.id]);
    useEffect(() => { if (follow.current)
        bottom.current?.scrollIntoView({ block: 'end' }); }, [rows.length, tid, settings]);
    const act = async (f: () => Promise<any>) => {
        try {
            err('');
            await f();
        }
        catch (e) {
            err(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /, ''));
        }
    };
    useEffect(()=>{if(jump&&tid){const el=document.querySelector('[data-turn="'+CSS.escape(jump)+'"]');if(el){follow.current=false;el.scrollIntoView({block:'center'});J('')}}},[jump,tid,rows]);
    const add = () => act(async () => {
        const id = await api.project();
        if (id) {
            Q('');P(id);
            T('');
            S(false);
        }
    });
    const creating = useRef<{key: string; result: Promise<string>} | null>(null);
    const start = async (key = isl?.id??island, dest=project) => {
        if (!dest) return;
        const provisional = 'new:' + dest.id + ':' + key;
        if (creating.current?.key === provisional) return creating.current.result;
        P(dest.id); I(key); Q(''); T(''); S(false);
        const result = api.create(dest.id, key).then(id => {
            setDrafts(prev => {
                if (!(provisional in prev) || prev[id]) return prev;
                const next = { ...prev, [id]: prev[provisional] };
                delete next[provisional];
                return next;
            });
            if (creating.current?.result === result) {
                keyRef.current = id;
                T(id);
            }
            return id;
        }).finally(() => {
            if (creating.current?.result === result) creating.current = null;
        });
        creating.current = { key: provisional, result };
        return result;
    };
    const send = () => act(async () => {
        if (editing.current || !draft.trim() || v.busy&&isl?.provider==='acp')
            return;
        editing.current = true;
        try {
            const pending = creating.current?.key === draftKey ? creating.current.result : undefined;
            if (!s || !isl || !v.busy&&!await permit(s, isl.id, opts.effort, t?.role ?? (t?.assignment ? 'assignment' : 'chat'))) return;
            const id = tid || await (pending ?? start());
            if (id) {
                if(v.busy&&!v.auto)await api.steer(id,v.turn,draft);else await api.send(id, draft, opts);
                setDrafts(prev => {
                    if (prev[id] !== draft) return prev;
                    const next = { ...prev };
                    delete next[id];
                    return next;
                });
                follow.current = true;
            }
        }
        finally {
            editing.current = false;
        }
    });
    if (!s || !isl)
        return <main className="loading">{error}</main>;
    const turnRows=tid?history(s).filter(r=>r.thread===tid):[],costNotReported=new Set(turnRows.filter(r=>r.cliCostUsd==null&&!r.counts).map(r=>r.turn)),costs=new Map(turnRows.map(r=>[r.turn,turnCost(r,s.settings.prices??[])]));const modelList = s.models[isl.id] || [], allowed = (modelList.find(m => opts.model ? m.model === opts.model : m.default)?.efforts || []);
    const changeIsland = (key: string) => {
        if (t && key !== t.island) {
            void act(() => start(key));
            return;
        }
        I(key);
    };
    const openThread=(x:NonNullable<typeof t>)=>{P(x.project);T(x.id);I(x.island);S(false);Q('')};
    const requestCard=(c:Card)=>{const d=c.d;
                if(c.kind==='input'){
                    const i=s.inbox.find(i=>i.thread===tid&&i.turn===d.turn&&i.request===d.id&&i.kind==='question');
                    return <section key={c.key} className="approval"><small>{i?.state==='open'?tr("chat.awaitingYourAnswer"):tr("chat.questionHistory")}</small>{i?.state==='open'?<RequestForm i={i} s={s} act={act}/>:<>{d.questions?.map((q:{question:string})=><p key={q.question}><b>{q.question}</b> · {d.resolved?.answers?.[q.question]||(d.resolved?.skipped?tr("chat.skipped"):i?.state==='expired'?tr("chat.expired"):tr("chat.requestEnded"))}</p>)}</>}</section>;
                }
                if (c.kind === 'approval') {
                    const active = !d.decision&&(v.busy&&d.turn===v.turn||s.inbox.some(i=>i.thread===tid&&i.turn===d.turn&&i.request===d.id&&i.kind==='approval'&&i.state==='open'));
                    return <section key={c.key} className="approval">
                    <small>{tr("chat.approvalRequired")}</small>
                    <b>{localText(s.settings.language,d,'title')}</b>
                    <p>{localText(s.settings.language,d,'reason')}</p><ChangesPreview value={d.preview} thread={tid!}/>
                        {active ? <div className="row">
                        {(['allow', 'session', 'deny'] as const).map((k, i) => (isl.provider!=='acp'||k!=='session'||d.session)&&<button key={k} disabled={k === 'session' && !d.session} onClick={() => act(() => api.decide(tid, d.id, k))}>{[tr("inbox.allow"), tr("inbox.allowForThread"), tr("inbox.deny")][i]}</button>)}
                        </div> : <small>{({ allow: tr("chat.allowed"), session: tr("chat.allowedForThisThread"), deny: tr("chat.denied") } as Record<string, string>)[String(d.decision)] || tr("chat.requestClosed")}</small>}
                    </section>;
                }
    };
    const workCard=(c:Card):React.ReactNode=><WorkCard key={c.key} w={c.d as WorkItem} thread={tid} now={now} provider={isl.provider}>{c.children?.map(k=>k.kind==='work'?workCard(k):k.kind==='approval'||k.kind==='input'?requestCard(k):k.kind==='tool'?<ToolCard key={k.key} card={k} lang={s.settings.language} thread={tid}/>:<p className="child-message" key={k.key}>{k.d.text}</p>)}</WorkCard>;
    const launchMenu=(id:string,el:HTMLElement,x?:number,y?:number)=>{const r=el.getBoundingClientRect();M({id,el,x:x??r.left,y:y??r.bottom})};
    const actions=(id:string)=>({'aria-haspopup':'menu' as const,onContextMenu:(e:React.MouseEvent<HTMLButtonElement>)=>{e.preventDefault();launchMenu(id,e.currentTarget,e.clientX,e.clientY)},onKeyDown:(e:React.KeyboardEvent<HTMLButtonElement>)=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();launchMenu(id,e.currentTarget)}}});
    const subject=s.state.threads.find(x=>x.id===menu?.id);
    return <LanguageContext.Provider value={s.settings.language}><div className="app">
    <aside>
    <div className="brand"><Mark /><div><strong>{tr("provider.coopland")}</strong><small>COOPLAND</small></div></div>
    <button className="inboxlink" onClick={()=>{S(false);T('');Q('inbox');F('')}}>{tr("inbox.needsAttention")} <b className={s.inbox.some(i=>i.state==='open')?'has-items':''}>{s.inbox.filter(i=>i.state==='open').length}</b></button>
    <WorkOverview s={s} now={now} open={openThread}/>
    <div className="cap">{tr("chat.workspace")} <span>{tr('chat.local')}</span></div>
    <button className="addProject" onClick={add}>{tr("chat.addProject")}</button>
    <nav>
        {s.state.projects.map(p => {const archived=s.state.threads.filter(x=>x.project===p.id&&x.archivedAt&&!removalPending(s.state,x.id));return <div key={p.id}>
        <div className="project-row"><button aria-expanded={!folded[p.id]} aria-label={tr(folded[p.id]?'polish.expand':'polish.collapse')} onClick={()=>fold(prev=>({...prev,[p.id]:!prev[p.id]}))}>{folded[p.id]?'▸':'▾'}</button><button className="project" onClick={() => {
                Q('');P(p.id);
                T('');
                S(false);
            }}>{tr('project.icon')}{p.name}</button></div>
            {!folded[p.id]&&<div className="tasknav"><button aria-label={tr("chat.newThread")+tr("punct.dot")+p.name} data-testid="sidebar-new-chat" onClick={()=>act(()=>start(isl.id,p))}>{tr("chat.newThread")}</button><button onClick={()=>{P(p.id);T('');S(false);Q('new')}}>{tr("chat.newTask")}</button>{s.state.tasks.filter(q=>q.project===p.id).map(q=><div key={q.id}><button onClick={()=>{P(p.id);T('');S(false);Q(q.id)}}>{countText('chat.taskProgress',q.assignments.length,{title:q.title,done:q.assignments.filter(done).length})}</button><details><summary>{tr("chat.taskThreads")}</summary>{s.state.threads.filter(x=>x.task===q.id).map(x=><button key={x.id} {...actions(x.id)} onClick={()=>{P(p.id);T(x.id);I(x.island);Q('');S(false)}}>{threadTitle(s.settings.language,s.state,x)}<small> ● {threadWatch(s,x,now).label}</small><small>{countLabel(s.work?.[x.id]??[])}</small></button>)}</details></div>)}</div>}
            {!folded[p.id] && s.state.threads.filter(x => (!x.archivedAt||removalPending(s.state,x.id))&&!x.task&&x.project === p.id).map(x => {
                const i = s.settings.islands.find(i => i.id === x.island), {label:activity,state} = threadWatch(s,x,now);
                if(removalPending(s.state,x.id))return <button key={x.id} className="thread pending-removal" {...actions(x.id)} onClick={e=>launchMenu(x.id,e.currentTarget)}><span>{threadTitle(s.settings.language,s.state,x)}<small>{tr('polish.removalPending')}</small></span></button>;
                return <button key={x.id} {...actions(x.id)} className={'thread ' + (x.id === tid && !settings ? 'selected' : '')} onClick={() => {
                        Q('');P(p.id);
                        T(x.id);
                        I(x.island);
                        S(false);
                    }}>
                <b>{badge(i)}</b>
                <span>{threadTitle(s.settings.language,s.state,x)}<small><i className={['failed','stuck','loop','limit'].includes(state)?'failed':['approval','question'].includes(state)?'waiting':''}>●</i> {i?.name} · {activity}</small><small>{countLabel(s.work?.[x.id]??[])}</small></span>
                </button>;
            })}
            {!folded[p.id]&&archived.length>0&&<details className="archive-list"><summary>{tr('polish.archived',{n:archived.length})}</summary>{archived.map(x=><button key={x.id} className="thread" {...actions(x.id)} onClick={()=>openThread(x)}>{threadTitle(s.settings.language,s.state,x)}</button>)}</details>}
        </div>})}
    </nav>
    <div className="workspace-pages"><button data-testid="open-chat" aria-pressed={!settings&&!taskId} onClick={()=>{const x=s.state.threads.find(x=>x.id===lastChat.current&&!removalPending(s.state,x.id));if(x)openThread(x);else{P(project?.id??s.state.projects[0]?.id??'');T('');Q('');S(false)}}}>{tr('polish.chat')}</button><button className="islands-nav" data-testid="open-islands" aria-pressed={!settings&&taskId==='islands'} onClick={()=>{S(false);T('');Q('islands')}}>{tr('arch.title')}</button><button data-testid="open-stats" aria-pressed={!settings&&taskId==='stats'} onClick={()=>{S(false);T('');Q('stats')}}>{tr('stats.title')}</button></div>
    <QuotaNav s={s} open={()=>{S(false);Q('quota')}}/>
    <button className="prefs" onClick={() => S(!settings)}>{tr("chat.islandSettings")}</button>
    </aside>
    <main>
    {error && <div role="alert" className="alert">{error}<button onClick={() => err('')}>{tr("chat.close")}</button></div>}
        {settings ? <SettingsPane snapshot={s} initial={s.settings} api={api} done={() => S(false)}/> : taskId==='islands'?<IslandsPage s={s} go={N} watch={api.watch} firstSeen={firstSeen.current}/>:taskId==='stats'?<StatsPage s={s} day={new Date(now).setHours(0,0,0,0)} openLedger={openLedger}/>:taskId==='quota'?<UsagePage s={s}/>:taskId==='inbox'?<InboxPage s={s} act={act} go={N} focus={focus} now={now}/>:taskId==='new'?<NewTask project={pid} s={s} select={Q} act={act}/>:s.state.tasks.some(q=>q.id===taskId)?<TaskPage answer={id=>{F(id);N({type:'inbox'})}} key={taskId} t={s.state.tasks.find(q=>q.id===taskId)!} s={s} now={now} act={act} leave={()=>Q('')} open={(id,turn)=>{T(id);I(s.state.threads.find(th=>th.id===id)!.island);Q('');J(turn||'')}}/>:<><header>
        <div className="eyebrow">{tr("chat.workspace334")} {project?.name || tr("chat.projectOverview")}</div>
        <div className="heading">
            {t && rename===t.id ? <form onSubmit={e => {
                    e.preventDefault();
                    const title = String(new FormData(e.currentTarget).get('title'));
                    void act(async () => {
                        await api.rename(t.id, title);
                        R('');
                    });
                }}>
            <input autoFocus name="title" aria-label={tr("chat.threadName")} maxLength={100} defaultValue={threadTitle(s.settings.language,s.state,t)}/>
            <button>{tr("chat.save")}</button>
            </form> : <h1>{t?threadTitle(s.settings.language,s.state,t):tr("chat.conversationWorkspace")}{t && <button className="subtle" aria-label={tr("chat.rename")} onClick={() => R(t.id)}>✎</button>}</h1>}
        <div className="heading-actions">{t&&<button aria-haspopup="menu" aria-label={tr('polish.menu')} onClick={e=>launchMenu(t.id,e.currentTarget)}>⋯</button>}{t&&!t.role&&!v.busy&&!t.relayTo&&<button onClick={()=>act(()=>handoff(s,t,id=>N({type:'thread',id})))}>{tr("chat.relayToAnotherIsland")}</button>}
        {project && <button onClick={() => act(() => start(isl.id))}>{tr("chat.newThread")}</button>}</div>
        </div>
        {project && <div className="path">{badge(isl)} {isl.name}{tr('punct.dot')}{project.path}</div>}
        {t?.task&&<button onClick={()=>{Q(t.task!);T('')}}>{tr("chat.backToTaskBoard")}</button>}

        {t?.relayTo&&<button onClick={()=>N({type:'thread',id:t.relayTo!})}>{tr('chat.relayDestination',{island:s.settings.islands.find(i=>i.id===s.state.threads.find(x=>x.id===t.relayTo)?.island)?.name??''})}</button>}
        {t&&!t.relayTo&&threadWatch(s,t,now).state==='limit'&&<Pause key={t.id} s={s} t={t} act={act} go={id=>N({type:'thread',id})}/>}
        {t && <small>{ledger(rows).ctx}</small>}
        {agyWarning(isl,s.acp?.[isl.id]?.version)}{t && <details className="rules"><summary>{isl.provider==='acp'?tr("chat.noRuleFilesReportedByThisIsland"):countText('count.ruleFiles',v.sources.length)}</summary>{v.sources.join('\n') || tr("chat.noRecordedRuleFiles")}</details>}
        </header>{t&&<Working s={s} t={t} now={now}/>} {t && <section className="meter">
            <div className="meterHead"><b>{tr("chat.usageHistory")}</b><span>{fmt(v.rate)} {tr("chat.outputTokensMin")}</span></div>
            <div className="grid">
            <strong>Token</strong>
            {labels().map(k => <strong key={k}>{k}</strong>)}
            {[tr("chat.thisTurn"), tr("chat.threadTotal")].map((k, j) => <React.Fragment key={k}><label>{k}</label>{keys.map(n => <span key={n}>{(j ? ledger(rows).total[n]==null : v.current.unreported||ledger(rows).live[n]==null) ? '—' : (!j && v.current.estimated ? '≈' : '') + fmt((j ? ledger(rows).total : v.current)[n])}</span>)}</React.Fragment>)}
            </div>
            <small>{costText(aggregate(turnRows,s.settings.prices??[]))}</small>
            {v.unreportedTurns > 0 && <small> {countText('count.threadExcluded',v.unreportedTurns)}</small>}
            </section>}
 <section className="conversation" onScroll={e => {
                const a = e.currentTarget;
                follow.current = a.scrollHeight - a.clientHeight - a.scrollTop < 90;
            }}>
            {!v.cards.length ? <div className="empty">
            <Mark large/>
            <small className="eyebrow">{tr("chat.cooplandThreadHarbor")}</small>
            <h2>{project ? tr("chat.startYourFirstTurn") : tr("chat.startWithAProject")}</h2>
            <p>{project ? tr("chat.chooseAnIslandAndEnterAMessage") : tr('polish.empty')}</p>
            {!project && <button className="primary" onClick={add}>{tr('polish.addProject')}</button>}
            </div> : v.cards.map(c => {
                const d = c.d;
                if(c.kind==='work')return workCard(c);if(c.kind==='auto')return <div className="auto-divider" key={c.key}>{tr('work.auto')}</div>;
                if (c.kind === 'message')
                    return <article key={c.key} data-turn={c.key.split(':')[0]} className={'bubble ' + d.role}>
                    <small>{d.steer?tr('work.steer')+(d.state==='failed'?' · '+tr('work.failed'):''):d.auto==='resume'?tr("chat.sentAutomaticallyByCoopland"):d.auto==='relay'?tr("chat.relayHandoff"):d.role === 'user' ? tr("chat.you") : isl.name}</small>
                    <Markdown skipHtml components={{ a: ({ children }: {
                            children?: React.ReactNode;
                        }) => <span>{children}</span>, img: () => null }}>{d.text || ''}</Markdown>{d.role==='user'&&<ReceiptLabel value={s.state.receipts?.find(r=>r.thread===tid&&r.turn===c.key.split(':')[0])}/>}
                    </article>;
                if (c.kind === 'tool')
                    return <ToolCard key={c.key} card={c} lang={s.settings.language} thread={tid!}/>;
                if(c.kind==='input'||c.kind==='approval')return requestCard(c);
                if (c.kind === 'error')
                    return <div key={c.key} className="alert">{tr("chat.error")}{tr(categories[d.category]??categories.other)} · {localText(s.settings.language,d,'message')}{d.resume && t&&!t.role&&!t.relayTo&&!v.busy&&<button onClick={()=>act(()=>handoff(s,t,id=>N({type:'thread',id})))}>{tr("chat.openANewThreadWithTheHandoff")}</button>}</div>;
                return <React.Fragment key={c.key}><div className="receipt">{(d.reason==='budget'?budgetLabel(d.budget):localText(s.settings.language,d,'reason')) || ({ completed: tr("chat.done"), interrupted: tr("inbox.stopped"), failed: tr("chat.error380"), limit: tr("chat.errorQuota") } as Record<string, string>)[d.status]} · {d.usage.unreported ? tr("chat.cliDidNotReportUsage") : tokens(sum(d.usage),(d.usage.estimated?'≈':'')+fmt(sum(d.usage)))}{costs.get(c.key.slice(4))&&!(d.usage.unreported&&costNotReported.has(c.key.slice(4)))&&' · '+costs.get(c.key.slice(4))}</div>{t&&<Changes api={api.checkpoints} s={s} t={t} u={c.key.slice(4)}/>}</React.Fragment>;
            })}
        <div ref={bottom}/>
        </section>
 {project && <footer>
            <div className="status"><i />{t&&(t.relayTo||v.busy||threadWatch(s,t,now).state==='limit'||v.cards.at(-1)?.d.reason==='budget')?threadWatch(s,t,now).label:v.activity}</div>
            <div className="compose">
            <textarea aria-label={tr("chat.message")} placeholder={tr("chat.enterAMessage")} value={draft} onChange={e => { const value = e.target.value, key = keyRef.current; setDrafts(prev => ({ ...prev, [key]: value })); }} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
                void send(); }}/>
            <div className="controls">
            <select aria-label={tr("chat.island")} value={isl.id} onChange={e => changeIsland(e.target.value)}>{s.settings.islands.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
            <input aria-label={tr("chat.model")} list="models" placeholder={tr("chat.defaultModel")} disabled={v.busy} value={opts.model} onChange={e => O({ ...opts, model: e.target.value })}/>
            <datalist id="models">{modelList.map(m => <option key={m.model} value={m.model}>{m.name||m.model}</option>)}</datalist>
            <select aria-label="effort" disabled={v.busy} value={opts.effort} onChange={e => O({ ...opts, effort: e.target.value,budget:opts.budget===(isl.turnBudget?.[opts.effort]??null)?undefined:opts.budget })}>
            <option value="">{tr("chat.defaultEffort")}</option>
            {(allowed.length ? allowed : isl.provider==='acp'?efforts.filter(e=>e!=='max'):efforts).map(k => <option key={k}>{k}</option>)}
            </select>
            {isl.provider==='acp'?<><select aria-label={tr("chat.mode")} disabled={v.busy} value={opts.mode??''} onChange={e=>O({...opts,mode:e.target.value})}><option value="">{tr("chat.useDefaultMode")}</option>{(s.acp?.[isl.id]?.modes??[{value:'default',name:''},{value:'accept-edits',name:''},{value:'plan',name:''}]).map(m=><option key={m.value} value={m.value}>{({default:tr("chat.defaultAgyPermissions"),'accept-edits':tr("chat.autoAcceptEdits"),plan:tr("chat.planFirst")} as Record<string,string>)[m.value]||m.name}</option>)}</select>{s.acp?.[isl.id]?.cached&&<small>{tr("chat.lastKnownList")}</small>}</>:<select aria-label={tr("chat.permissions")} disabled={v.busy} value={opts.permission} onChange={e => O({ ...opts, permission: e.target.value as Options['permission'] })}>
            <option value="ask">{tr("chat.askEachTime")}</option>
            <option value="read">{tr("chat.readOnly")}</option>
            <option value="full">{tr("chat.fullAccess")}</option>
            </select>}
            <Cap value={opts.budget===undefined?isl.turnBudget?.[opts.effort]:opts.budget} change={budget=>O({...opts,budget})}/>
            {v.busy&&<button className="primary" title={isl.provider==='acp'?tr('work.noSteer'):undefined} disabled={!draft.trim()||isl.provider==='acp'} onClick={send}>{tr(v.auto?'work.queued':'work.steer')}</button>}{v.busy ? <button className="stop" onClick={() => act(() => api.stop(tid))}>{tr("chat.stop")}</button> : <button className="primary" disabled={!draft.trim()} onClick={send}>{tr("chat.send")}</button>}
            </div>
            <div className="send-hint">{isl.provider==='acp'&&(!isl.preset||isl.preset==='antigravity')&&<small>{tr("chat.antigravityUsesItsOwnPermissionsFileEdits")}<br/>{tr("chat.antigravityReportsUsageOnlyAtTheEnd")}</small>}<small>{forecast(s,isl.id,opts.effort,t?.role??(t?.assignment?'assignment':'chat'))}</small><Meter used={officialTokens(ledger(rows).turns.get(v.turn)??{})} cap={opts.budget===undefined?isl.turnBudget?.[opts.effort]:opts.budget}/>{isl.provider==='codex'&&<small>{tr("chat.codexReportsUsageAfterToolsFinishApproval")}</small>}</div>
            </div>
            </footer>}</>}
    </main>
    {menu&&subject&&<ThreadMenu key={subject.id} anchor={menu} t={subject} title={threadTitle(s.settings.language,s.state,subject)} s={s} close={()=>M(null)} rename={()=>{M(null);openThread(subject);R(subject.id)}} archive={()=>act(async()=>{await api.archive(subject.id,!subject.archivedAt);M(null)})} remove={()=>act(async()=>{M(null);await api.remove(subject.id);if(lastChat.current===subject.id)lastChat.current='';setDrafts(prev=>{const v={...prev};delete v[subject.id];return v});if(tid===subject.id){T('');P(subject.project);Q('');S(false)}})}/>}
    </div></LanguageContext.Provider>;
}
const floating=location.hash==='#float';
if(floating)document.documentElement.classList.add('float-desktop');
const root=createRoot(document.getElementById('root')!);
// Install the float's layout-effect listener before loadURL resolves and sends the first 'shown'.
if(floating)flushSync(()=>root.render(<FloatBar/>));else root.render(<App/>);
