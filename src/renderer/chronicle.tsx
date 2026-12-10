import React,{useMemo} from 'react';
import type {Snapshot} from '../shared/types';
import type {TurnRow} from '../shared/history';
import {chronicle} from '../shared/chronicle';
import {tokens} from '../shared/i18n';
import {date,duration,num} from '../shared/i18n/format';
import {threadTitle} from '../shared/i18n/legacy';
import {useT} from './language';

// One day's work chronicle under the stats heatmap: local, zero tokens, computed only when you pick the day.
export function ChronicleDay({s,rows,day,close}:{s:Snapshot;rows:TurnRow[];day:number;close:()=>void}){
    const t=useT(),lang=s.settings.language,c=useMemo(()=>chronicle(s,rows,day),[s.logs,s.state,rows,day]);
    const n=(x:number)=>num(lang,x),clock=(ms:number)=>date(lang,ms,{hour:'2-digit',minute:'2-digit'});
    const th=c.longest&&s.state.threads.find(x=>x.id===c.longest!.thread);
    const lines=c.turns||c.first!=null?[
        t('chronicle.turns',{n:n(c.turns),done:n(c.completed),failed:n(c.failed),limit:n(c.limit)}),
        c.tokens>0&&t('chronicle.tokens',{tokens:tokens(c.tokens,n(c.tokens))}),
        c.assignments>0&&t('chronicle.assignments',{n:n(c.assignments)}),
        c.files>0&&t('chronicle.files',{n:n(c.files)}),
        (c.workers>0||c.relays>0)&&t('chronicle.collab',{workers:n(c.workers),relays:n(c.relays)}),
        c.longest&&t('chronicle.longest',{time:duration(lang,c.longest.ms),title:th?threadTitle(lang,s.state,th):''}),
        c.first!=null&&c.last!=null&&t('chronicle.span',{first:clock(c.first),last:clock(c.last)}),
    ].filter((x):x is string=>!!x):[];
    return <section className="chronicle" data-testid="chronicle" aria-label={t('chronicle.title',{date:date(lang,day,{year:'numeric',month:'short',day:'numeric'})})}>
        <div className="chronicle-head"><h3>{t('chronicle.title',{date:date(lang,day,{year:'numeric',month:'short',day:'numeric'})})}</h3><button aria-label={t('chat.close')} onClick={close}>✕</button></div>
        {lines.length?<ul>{lines.map(x=><li key={x}>{x}</li>)}</ul>:<p>{t('chronicle.empty')}</p>}
        <small>{t('chronicle.note')}</small>
    </section>;
}
