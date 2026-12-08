import {date} from '../shared/i18n/format';
import {countText,tokens} from '../shared/i18n';
import {useT} from './language';
import {statusLabel} from '../shared/tasks';
import { tr, listText, say, text as fieldText } from '../shared/i18n';
import {Cap,Meter,permit} from './quota';
import {amount,groupedUsage} from '../shared/quota';
import {forecast,history,prediction,aggregate,costText} from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Snapshot } from '../shared/types';
import {effortChoices,isAgy} from '../shared/agents';
import { done,fresh, status, terminal, current, validate, warnings, covers, overlaps, type Task, type Input, type Assignment, type Action, type Command } from '../shared/tasks';
import { assignmentUsage, tokenSum, combine, ledger, display, rate, fields, overview } from './ledger';
import { Timeline, color } from './timeline';
import './tasks.css';
import {ReceiptControls} from './flow';
import {stampLabel} from '../shared/stamp-label';
type Props = {
    s: Snapshot;
    open: (id: string, turn?: string) => void;
    act: (fn: () => Promise<any>) => Promise<void>;
};
export function NewTask({ project, s, select, act }: {
    project: string;
    select: (id: string) => void;
} & Pick<Props, 's' | 'act'>) {
    const [title, T] = useState(''), [goal, G] = useState(''), [island, I] = useState('');
    return <form className="taskpage" onSubmit={e => { e.preventDefault(); void act(async () => { const id = await window.coop.task({ op: 'create', project, title, goal, island: island || undefined }); if (id)
        select(id); }); }}>
 <small className="eyebrow">{tr("task.workspaceTaskBoard")}</small><h1>{tr("task.createANewTask")}</h1><p>{tr("task.defineTheGoalThenDecideWhatCan")}</p><section className="panel editor"><label>{tr("task.taskTitle")}<input required maxLength={100} value={title} onChange={e => T(e.target.value)}/></label><label>{tr("task.taskGoal")}<textarea required value={goal} onChange={e => G(e.target.value)}/></label><label>{tr("task.coordinatorIsland")}<select value={island} onChange={e => I(e.target.value)}><option value="">{tr("task.noCoordinator")}</option>{s.settings.islands.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label><button className="primary">{tr("task.createTask")}</button></section></form>;
}
function Editor({ xs, set, t, s }: {
    xs: Input[];
    set: (x: Input[]) => void;
    t: Task;
    s: Snapshot;
}) {
    const change = (i: number, p: Partial<Input>) => set(xs.map((a, j) => i === j ? { ...a, ...p } : a));
    return <><div className="editcards">{xs.map((a, i) => <fieldset className="editor panel" key={i} disabled={!!t.assignments.find(x => x.key === a.key)?.attempts.length}><legend>{tr('task.assignmentLegend',{key:a.key||i+1})}</legend>
 <div className="draft-identity">
    <label>{tr("task.key")}<input value={a.key} onChange={e=>change(i,{key:e.target.value})}/></label>
    <label>{tr("task.title")}<input value={a.title} onChange={e=>change(i,{title:e.target.value})}/></label>
 </div>
 <div className="draft-config">
    <label>{tr("chat.island")}<select value={a.island} onChange={e=>{const target=s.settings.islands.find(j=>j.id===e.target.value)!;change(i,{island:target.id,effort:effortChoices(target).includes(a.effort)?a.effort:'high',...(target.provider==='acp'?{permission:'ask'}:{})})}}>{s.settings.islands.map(is=><option key={is.id} value={is.id}>{is.name}</option>)}</select></label>
    <label>{tr("chat.model")}<input value={a.model??''} onChange={e=>change(i,{model:e.target.value})}/></label>
    <label>effort<select value={a.effort} onChange={e=>change(i,{effort:e.target.value})}>{effortChoices(s.settings.islands.find(j=>j.id===a.island)).map(k=><option key={k}>{k}</option>)}</select></label>
    <Cap label={tr("task.assignmentLimit")} value={a.budget} change={budget=>change(i,{budget})}/><small>{forecast(s,a.island,a.effort,'assignment')}</small>
    {s.settings.islands.find(j=>j.id===a.island)?.provider!=='acp'&&<label>{tr("chat.permissions")}<select value={a.permission} onChange={e=>change(i,{permission:e.target.value as Input['permission']})}><option value="read">{tr("chat.readOnly")}</option><option value="ask">{tr("chat.askEachTime")}</option><option value="full">{tr("chat.fullAccess")}</option></select></label>}
    <label>{tr("task.reviewMethod")}<select value={a.gate} onChange={e=>change(i,{gate:e.target.value as Input['gate']})}><option value="auto">{tr("inbox.automatic")}</option><option value="review">{tr("task.manualReview")}</option></select></label>
 </div>
 <label>{tr("task.brief")}<textarea value={a.brief} onChange={e=>change(i,{brief:e.target.value})}/></label>
 <div className="draft-paths">{(['writeScope','deliverables'] as const).map((k,j)=>
    <label key={k}>{j?tr("task.deliverablesOnePerLine"):tr("task.writablePathsOnePerLine")}<textarea value={a[k].join('\n')} onChange={e=>change(i,{[k]:e.target.value.split('\n')})}/></label>)}</div>
 <div>{tr("task.dependencies")} {xs.filter(x => x !== a).map((x, n) => <label className="inline" key={n}><input type="checkbox" checked={a.dependsOn.includes(x.key)} onChange={e => change(i, { dependsOn: e.target.checked ? [...a.dependsOn, x.key] : a.dependsOn.filter(d => d !== x.key) })}/>{x.key}</label>)}</div>
 {[...warnings(xs, a).map(m=>say(s.settings.language,m)), ...s.state.tasks.filter(q => q.id !== t.id && q.project === t.project).flatMap(q => q.assignments.filter(b => current(b)?.status === 'running').flatMap(b => overlaps(a, b).map(p => tr('warning.overlap',{other:q.title+tr('engine.separator226')+b.key,path:p}))))].map((m, n) => <small className="warning" key={n}>{m}</small>)}<button onClick={() => set(xs.filter((_, j) => j !== i))}>{tr("task.deleteAssignment")}</button></fieldset>)}</div><button onClick={() => { let i = 0, k: string; do {
        k = i < 26 ? String.fromCharCode(65 + i) : 'A' + i;
        i++;
    } while (xs.some(x => x.key === k)); set([...xs, fresh(s.settings.islands[0].id, k)]); }}>{tr("task.addAssignment")}</button></>;
}
const actionLabels = () => ({ dispatch: tr("task.dispatch"), stop: tr("inbox.stop"), continue: tr("task.continueWork"), revise: tr("task.requestChanges"), redispatch: tr("task.redispatch"), pass: tr("task.approve"), override: tr("task.markAsDone") });
function Actions({ a, t, run, open }: {
    a: Assignment;
    t: Task;
    run: (c: Command) => void;
    open: Props['open'];
}) {
    const [confirm, C] = useState<Action>(), [msg, M] = useState('');
    const st = status(t, a), r = current(a), options: Action[] = st === 'ready' ? ['dispatch'] : st === 'running' ? ['stop'] : st === 'review' ? ['pass', 'revise'] : ['missing', 'failed', 'stopped'].includes(st) ? ['continue', 'redispatch', 'override'] : [];
    const go = (action: Action) => { run({ op: 'action', task: t.id, assignment: a.id, action, message: msg }); C(undefined); };
    return <div className="actions">{r && <button onClick={() => open(r.thread)}>{tr("inbox.openThread")}</button>}{options.map(k => <button key={k} onClick={() => { if (['override', 'continue', 'revise'].includes(k)) {
        M(k === 'continue' ? tr("engine.pleaseContinueThisAssignment") : '');
        C(k);
    }
    else
        go(k); }}>{actionLabels()[k]}</button>)}{confirm && <div className="confirm">{confirm === 'override' ? tr("task.startDependentAssignmentsEvenThoughConditionsAre") : <textarea aria-label={tr("task.additionalMessage")} value={msg} onChange={e => M(e.target.value)}/>}<button disabled={confirm === 'revise' && !msg.trim()} onClick={() => go(confirm)}>{tr("task.confirm")}{actionLabels()[confirm]}</button><button onClick={() => C(undefined)}>{tr("tray.cancel")}</button></div>}</div>;
}
const labels = () => ([tr("usage.input"), tr("usage.cacheRead"), tr("usage.cacheWrite"), tr("usage.output"), tr("usage.reasoning"), tr("task.usdCliReported")]);
export function UsageLines({usage,now}:{usage:ReturnType<typeof assignmentUsage>;now:number}) {
    const {latest,total,missing,ledgers}=usage, live=tokenSum(latest.live);
    const extra=[total.costUsd==null?'':'US$ '+total.costUsd.toFixed(4)+tr("task.cliReported"),
        latest.ctx,missing?countText('count.excluded',missing):''].filter(Boolean);
    return <div className="usage-lines">
        <small>{tr('task.usageSummary',{live:(live!=null&&latest.estimated?'≈':'')+display(live),tokens:tokens(tokenSum(total),display(tokenSum(total))),rate:display(ledgers.reduce((n,l)=>n+rate(l,now),0))})}</small>
        {!!extra.length&&<small>{extra.join(' · ')}</small>}
    </div>;
}
export function UsageDetails({usage}:{usage:ReturnType<typeof assignmentUsage>}) {
    const {latest,total}=usage;
    return <div className="table-scroll"><table aria-label={tr("task.usageDetails")}><thead><tr><th>{tr("task.usage")}</th>{labels().map(k=><th scope="col" key={k}>{k}</th>)}</tr></thead>
        <tbody>{[latest.live,total].map((row,i)=><tr key={i}><th scope="row">{i?tr("task.assignmentTotal"):tr("chat.thisTurn")}</th>{fields.map(k=>
            <td key={k}>{!i&&k!=='costUsd'&&latest.estimated&&row[k]!=null?'≈':''}{display(row[k],k==='costUsd')}</td>)}</tr>)}</tbody></table></div>;
}
function Details({ a, t, s, open, close }: {
    a: Assignment;
    t: Task;
    s: Snapshot;
    open: Props['open'];
    close: () => void;
}) {
    const [files, F] = useState<boolean[]>([]);
    const r = current(a);
    useEffect(() => { let valid = true; window.coop.files(t.id, a.id).then(v => { if (valid)
        F(v); }).catch(() => { if (valid)
        F([]); }); return () => { valid = false; }; }, [a.id, r?.id, r?.status, t.id]);
    return <section className="drawer panel" aria-label={tr("task.assignmentDetails")}><button onClick={close}>{tr("task.closeDetails")}</button><h2>{a.key} · {a.title}</h2><UsageDetails usage={assignmentUsage(a,s)}/><h4>{tr("task.brief")}</h4><p>{a.brief}</p><h4>{tr("task.writablePaths")}</h4>{a.writeScope.join(tr("punct.list")) || tr("task.unrestricted")}<h4>{tr("task.deliverables")}</h4>{a.deliverables.map((p, i) => <p key={i}>{files[i] == null ? tr("task.checking") : files[i] ? tr("task.present") : tr("task.missing")} · {p}</p>)}<h4>{tr("task.attemptHistory")}</h4>{a.attempts.map(r => {
            const l = ledger(s.logs[r.thread]), cs = combine(r.turns.map(id => l.turns.get(id) || {}));
            return <div className="attempt" key={r.id}><b>{countText('count.attempt',r.n)} · {({ relay:tr("inbox.relay"),resume:tr("task.resume"),dispatch: tr("task.dispatch"), continue: tr("task.continueWork"), revise: tr("task.requestChanges"), redispatch: tr("task.redispatch") })[r.kind]}</b><p>{({ paused:tr("task.pausedForQuota"),running: tr("engine.running"), completed: tr("task.delivered"), missing: tr("inbox.missingDeliverables"), stopped: tr("inbox.stopped"), failed: tr("inbox.failed"), superseded: tr("task.superseded") })[r.status]} · {tokens(tokenSum(cs),display(tokenSum(cs)))}</p><small>{date(s.settings.language,r.startedAt,{dateStyle:'short',timeStyle:'medium'})} — {r.endedAt ? date(s.settings.language,r.endedAt,{dateStyle:'short',timeStyle:'medium'}) : tr("task.now")}</small><button onClick={() => open(r.thread, r.startTurn)}>{tr("inbox.openThread")}</button></div>;
        })}</section>;
}
import {threadWatch} from '../shared/watch';
import {RequestForm} from './inbox';
export function TaskPage({ t, s, now, open, act, leave,answer }: Props & {
    t: Task;
    now: number;
    leave: () => void;answer:(id:string)=>void;
}) {
    const tr=useT();
    const [xs, X] = useState<Input[]>(t.draft?.assignments || []), [edit, E] = useState(false), [detail, D] = useState(''), [del, Del] = useState(false);
    useEffect(() => { X(t.draft?.assignments || []); }, [t.draft?.raw, t.coordinator?.planning]);
    const [dirty, Dirty] = useState(false);
    useEffect(() => Dirty(false), [t.draft?.raw, t.coordinator?.planning]);
    const cleaned = xs.map(a => ({ ...a, writeScope: a.writeScope.filter(Boolean), deliverables: a.deliverables.filter(Boolean) }));
    const issues = [...new Set([...validate(cleaned, s.settings.islands).map(m=>say(s.settings.language,m)), ...(!dirty && t.phase === 'draft' ? listText(s.settings.language,t.draft??{},'problems') : [])])];
    const run=(c:Command)=>void act(async()=>{if(c.op==='action'&&['dispatch','continue','revise','redispatch'].includes(c.action)){const a=t.assignments.find(a=>a.id===c.assignment)!;if(!await permit(s,a.island,a.effort,'assignment'))return}return window.coop.task(c)});
    const rows=history(s),pending=(t.phase==='draft'?xs:t.assignments.filter(a=>!done(a))).map(a=>prediction(rows,a.island,a.effort,'assignment')),sum=pending.reduce((n,x)=>n+(x?.median??0),0);
    const prefs = (p: Partial<Task>) => run({ op: 'settings', task: t.id, title: t.title, autoDispatch: t.autoDispatch, reportToCoordinator: t.reportToCoordinator, maxParallel: t.maxParallel, ...p } as Command);
    const isDraft = t.phase === 'draft', canDelete = isDraft || t.assignments.every(a => terminal(status(t, a)));
    const save = async (approve = false) => { await window.coop.task({ op: isDraft ? 'draft' : 'edit', task: t.id, assignments: cleaned }); if (approve)
        await window.coop.task({ op: 'approve', task: t.id }); E(false); };

    return <div className="taskpage"><small className="eyebrow">{tr("task.taskBoard")} {isDraft ? tr("task.planning") : tr("task.executionHistory")}</small><h1><input aria-label={tr("task.taskTitle")} key={t.title} defaultValue={t.title} onBlur={e => { if (e.target.value !== t.title)
        prefs({ title: e.target.value }); }}/></h1><p>{t.goal}</p>
 {t.coordinator&&<ReceiptControls value={s.state.receipts?.filter(r=>r.kind==='report'&&r.task===t.id).at(-1)} island={s.settings.islands.find(i=>i.id===t.coordinator?.island)?.name??''} act={act}/>}
 <div className="taskprefs"><label>{tr("task.taskLimit")}<input type="number" min="1000" max="100000000" placeholder={tr("chat.noLimit")} defaultValue={t.budget??''} onBlur={e=>{const cap=e.target.value?+e.target.value:null;if(cap!==t.budget)run({op:'budget',task:t.id,cap})}}/></label><small>{pending.some(p=>!p)?tr("task.notEnoughHistoryYet"):tr('task.remainingEstimate',{tokens:tokens(sum,amount(sum))})}{t.budget&&sum>t.budget?tr("task.estimateExceedsTaskLimit"):''}</small><span>{tr("task.coordinator")}{s.settings.islands.find(i => i.id === t.coordinator?.island)?.name || tr("task.none")}</span>{(['autoDispatch', 'reportToCoordinator'] as const).map((k, i) => <label key={k}><input type="checkbox" checked={t[k]} onChange={e => prefs({ [k]: e.target.checked })}/>{[tr("task.autoDispatch"), tr("task.sendToCoordinatorForSummary")][i]}</label>)}<label>{tr("task.parallelAssignmentLimit")} <input type="number" min="1" max="128" defaultValue={t.maxParallel} onBlur={e => { if (+e.target.value !== t.maxParallel)
        prefs({ maxParallel: +e.target.value }); }}/></label></div>
 {isDraft || edit ? <><h2>{isDraft ? tr("task.assignmentDraft") : tr("task.editAssignments")}</h2>{isDraft && t.coordinator && <div className="actions"><button disabled={t.coordinator.planning} onClick={() => run({ op: 'plan', task: t.id })}>{t.coordinator.planning ? tr("task.coordinatorPlanning") : tr("task.askCoordinatorToPlan")}</button>{t.coordinator.thread && <button disabled={t.coordinator.planning} onClick={() => void act(async () => { if(dirty)await save(); await window.coop.task({ op: 'repair', task: t.id }); })}>{tr("task.askCoordinatorToRevise")}</button>}</div>}
 {t.draft?.raw !== undefined && <details><summary>{tr("task.coordinatorResponse")}</summary><pre>{t.draft.raw}</pre></details>}
 <Editor xs={xs} set={v => { Dirty(true); X(v); }} t={t} s={s}/>{[...new Set([...issues, ...(isDraft && !xs.length ? listText(s.settings.language,t.draft??{},'problems') : [])])].map(m => <p role="alert" key={m}>{m}</p>)}
 <div className="actions"><button disabled={t.coordinator?.planning || (!isDraft && !!issues.length)} onClick={() => act(() => save())}>{tr("chat.save")}{isDraft ? tr("task.draft") : tr("task.changes")}</button>{isDraft ? <button className="primary" disabled={!xs.length || !!issues.length || t.coordinator?.planning} onClick={() => act(() => save(true))}>{tr("task.approveAndDispatch")}</button> : <button onClick={() => E(false)}>{tr("tray.cancel")}</button>}</div></> : <>
 <section className="panel"><h3>{tr("task.taskOverview")}</h3><p>{costText(aggregate(rows.filter(r=>r.task===t.id),s.settings.prices??[]))}</p><Meter cap={t.budget} used={tokenSum(overview(t,s).at(-1)!.counts)}/><div className="table-scroll"><table><thead><tr>{[tr("chat.island"), ...labels(), tr("relay.notReported")].map(k => <th key={k}>{k}</th>)}</tr></thead><tbody>{overview(t, s).map((r, i) => <tr key={i}><th scope="row">{r.name}</th>{fields.map(k => <td key={k}>{display(r.counts[k], k === 'costUsd')}</td>)}<td>{r.missing}</td></tr>)}</tbody></table></div></section>
 <Timeline t={t} s={s} now={now} open={open}/><div className="heading"><h2>{tr("task.assignmentBoard")}</h2><button onClick={() => { X(t.assignments); E(true); }}>{tr("task.editAssignments")}</button></div><div className="board">{[tr("task.waiting"), tr("engine.running"), tr("task.needsAction"), tr("board.ended")].map((col, j) => <section key={col}><h4>{col}</h4>{t.assignments.filter(a => { const st = status(t, a); return (st === 'running' ? 1 : ['review', 'missing'].includes(st) ? 2 : terminal(st) ? 3 : 0) === j; }).map(a => {
                    const st = status(t, a), r = current(a), usage=assignmentUsage(a,s), {ledgers:ls, latest:l}=usage;
                    const island=s.settings.islands.find(i=>i.id===a.island);
                    const group=island&&isAgy(island)?groupedUsage(s.quota?.[a.island],a.model||island.model||s.models[a.island]?.find(m=>m.default)?.model||''):undefined;
                    const held=group?.blocked??s.quotaHolds?.includes(a.island);
                    const th=s.state.threads.find(x=>x.id===r?.thread),label=th?threadWatch(s,th,now).label:l.activity;
                    const requests=s.inbox.filter(i=>i.state==='open'&&i.thread===r?.thread&&['approval','question'].includes(i.kind));
                    const root = s.state.projects.find(p => p.id === t.project)!.path.replace(/\\/g, '/').replace(/\/$/, '') + '/';
                    const outside = new Set(ls.flatMap(l => [...l.writes]).map(p => { p = p.replace(/\\/g, '/'); return p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length) : p; }).filter(p => a.writeScope.length && !a.writeScope.some(x => covers(x, p))));
                    return <article className="workcard" onClick={e=>{if(!(e.target as HTMLElement).closest('button,input,textarea,.confirm'))D(a.id)}} data-key={a.key} style={j === 1 ? { borderTop: '4px solid ' + color(s, a.island) } : {}} key={a.id}><small>{s.settings.islands.find(i => i.id === a.island)?.name}</small><h3><button onClick={() => D(a.id)}>{a.key} · {a.title}</button></h3><b className="work-status">{st==='ready'&&s.settings.budgetAction==='stop'&&t.budget&&(tokenSum(overview(t,s).at(-1)!.counts)??0)>t.budget?tr("task.budgetExhausted"):st==='ready'&&held?tr("task.waitingForQuotaReset"):statusLabel(s.settings.language,t,a)}</b>{current(a)?.stamp&&<small className="version-stamp" title={tr('flow.scope')}>{stampLabel(s.settings.language,current(a)!.stamp!)}</small>}<small>{forecast(s,a.island,a.effort,'assignment')}</small><Meter used={tokenSum(usage.total)} cap={a.budget}/>{r&&<label>{tr("task.adjustAssignmentLimit")}<input type="number" min="1000" max="100000000" key={String(a.budget)} defaultValue={a.budget??''} placeholder={tr("chat.noLimit")} onBlur={e=>{const cap=e.target.value?+e.target.value:null;if(cap!==(a.budget??null))run({op:'budget',task:t.id,assignment:a.id,cap})}}/></label>}<small>{costText(aggregate(rows.filter(row=>a.attempts.some(r=>r.thread===row.thread)),s.settings.prices??[]))}</small>{r?.error && <p className="warning">{fieldText(s.settings.language,r,'error')}</p>}{j === 1 && <p className={th && threadWatch(s,th,now).state==='approval' ? 'warning' : ''}>{label}</p>}{requests.map(i=>i.kind==='approval'?<RequestForm key={i.id} i={i} s={s} act={act}/>:<button key={i.id} onClick={()=>answer(i.id)}>{tr("task.answer")}</button>)}{a.dependsOn.length > 0 && <small>{tr("task.prerequisites")}{a.dependsOn.join(tr("punct.list"))}</small>}
 {r && <small>{countText('count.attempt',r.n)} · {countText('count.elapsedSeconds',Math.max(0,Math.floor(((r.endedAt??now)-r.startedAt)/1000)))}</small>}<UsageLines usage={usage} now={now}/>
 {[...new Set([...listText(s.settings.language,a,'warnings'), ...[...outside].map(p => tr("task.wroteOutsideScope") + p)])].map(m => <p className="warning" key={m}>{m}</p>)}<Actions a={a} t={t} run={run} open={open}/></article>;
                })}</section>)}</div><small>{tr("task.writablePathsAreAdvisoryOnlyFileEdit")}</small>
 {t.coordinator?.thread && <button disabled={!t.assignments.every(a => terminal(status(t, a)))} onClick={() => run({ op: 'report', task: t.id })}>{tr("task.sendToCoordinatorForSummary")}</button>}</>}
 {t.reportError && <p role="alert">{fieldText(s.settings.language,t,'reportError')}</p>}
 {canDelete && <button onClick={() => Del(true)}>{tr("task.deleteTask")}</button>}{del && <div>{tr("task.removeThisTaskButKeepItsThreads")}<button onClick={() => act(async () => { await window.coop.task({ op: 'delete', task: t.id }); leave(); })}>{tr("task.confirmDeletion")}</button><button onClick={() => Del(false)}>{tr("tray.cancel")}</button></div>}
 {detail && t.assignments.some(a => a.id === detail) && <Details a={t.assignments.find(a => a.id === detail)!} t={t} s={s} open={open} close={() => D('')}/>}</div>;
}
