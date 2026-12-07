import {t} from '../../shared/i18n';
import {duration} from '../../shared/i18n/format';
import {resetAt} from '../../shared/quota';
import {current,status} from '../../shared/tasks';
import {threadWatch} from '../../shared/watch';
import {categories,type Event,type Snapshot,type State,type Thread} from '../../shared/types';
import {outfits, quotaBand, quotaPercent} from '../../shared/island-art';

export type Anim = 'idle'|'wave'|'test'|'type'|'think'|'sleep'|'confused'|'cheer';
export type Pose = {anim:Anim; sign:string; rank:number; label:string; next:number; at:number; thread?:Thread; flair?:'think'|'wave'};
export type LongTurn = {key:string; thread:string; ms:number};
const empty:Event[]=[];
function summarize(rows:Event[]) {
    let start:Event|undefined, model='', category='other', activityAt=0;
    const cards:LongTurn[]=[], commands=new Map<string, number>();
    for(const e of rows) {
        if(e.kind==='turn.started'){start=e;commands.clear();model='';category='other'}
        if(e.kind==='model' && e.data.name)model=e.data.name;
        if(e.turnId!==start?.turnId)continue;
        if(!['activity','checkpoint','restore'].includes(e.kind))activityAt=e.at;
        if(e.kind==='tool.started' && e.data.type==='command')commands.set(e.data.id,e.at);
        if(e.kind==='error')category=e.data.category;
        if(e.kind==='tool.done')commands.delete(e.data.id);
        if(e.kind==='turn.ended' && start && e.data.status==='completed' && e.at-start.at>600000)
            cards.push({key:e.threadId+':'+e.seq,thread:e.threadId,ms:e.at-start.at});
    }
    return {cards, category, command:[...commands.values()].at(-1), activityAt, model};
}
const summaries=new WeakMap<Event[],ReturnType<typeof summarize>>();
function summary(rows:Event[]){let v=summaries.get(rows);if(!v){v=summarize(rows);summaries.set(rows,v)}return v}

export function pose(s:Snapshot, th:Thread|undefined, now:number, idleSince:number, missing=false):Pose {
    const rows=th?s.logs[th.id]??empty:empty, info=summary(rows), lang=s.settings.language;
    const at=rows.at(-1)?.at??idleSince, w=th?threadWatch(s,th,now):undefined;
    let next=Infinity;
    const due=(ts:number)=>{if(ts>now)next=Math.min(next,ts)};
    const result=(rank:number,anim:Anim,sign='',label=w?.label??t(lang,'activity.idle')):Pose=>({rank,anim,sign,label,next,at:rows.at(-1)?.at??-Infinity,thread:th});
    if(w?.state==='approval')return result(0,'wave','!');
    if(w?.state==='question')return result(1,'wave','?');
    if(missing)return result(2,'confused','!',t(lang,'arch.missing'));
    if(w?.state==='failed')return result(2,'confused','×',t(lang,'chat.error')+t(lang,categories[info.category]??categories.other));
    if(w?.state==='stuck')due(info.activityAt+(Math.floor((now-info.activityAt)/s.minuteMs)+1)*s.minuteMs);
    if(w && ['stuck','loop'].includes(w.state))return result(2,'confused','!');
    if(w && th && ['running','quiet'].includes(w.state)){
        const i=s.settings.islands.find(i=>i.id===th.island)!;
        due(info.activityAt+s.minuteMs);
        due(Math.max(info.activityAt+(i.quietMinutes[th.options.effort]??i.quietMinutes.high)*s.minuteMs,s.waits[th.id]??0));
        if(w.state==='quiet')return result(3,'think','…',t(lang,'activity.thinking'));
        switch(w.code){
            case 'activity.running': case 'activity.runningTests': {
                const slow=(info.command??Infinity)+30000;due(slow);
                return result(3,'test',now>=slow?'⧗':'');
            }
            case 'activity.thinking':case 'provider.waitingForResponse':case 'activity.checkpoint':return result(3,'think','…',t(lang,'activity.thinking'));
            case 'activity.editing':case 'activity.replying':return result(3,'type');
            default:return result(3,'think');
        }
    }
    if(w?.state==='limit' && th){
        const reset=resetAt(s.quota?.[th.island]);if(reset){
            due(reset);if(reset>now)due(reset-(Math.ceil((reset-now)/60000)-1)*60000);
            return result(4,'sleep','z',t(lang,'arch.reset',{remaining:duration(lang,reset-now)}));
        }
        return result(4,'sleep','z');
    }
    if(w?.state==='done' && now<w.since+3000){due(w.since+3000);return result(5,'cheer')}
    due(at+600000);return result(6,now>=at+600000?'sleep':'idle','',t(lang,'activity.idle'));
}

export function projectScene(s:Snapshot, now:number, opened:number, firstSeen?:ReadonlyMap<string,number>){
    const missing=new Set(s.state.tasks.flatMap(task=>task.assignments.filter(a=>status(task,a)==='missing').map(a=>current(a)?.thread)));
    const winners=new Map<string,Pose>(), models:Record<string,string>={}, cards=new Map<string,LongTurn[]>();
    let next=Infinity;
    for(const th of s.state.threads){
        const p=pose(s,th,now,firstSeen?.get(th.island)??opened,missing.has(th.id)), prev=winners.get(th.island);
        next=Math.min(next,p.next);
        if(!prev||p.rank<prev.rank||p.rank===prev.rank&&p.at>prev.at){
            winners.set(th.island,p);models[th.island]=summary(s.logs[th.id]??empty).model||th.options.model;
        }
        const long=summary(s.logs[th.id]??empty).cards;
        if(long.length)cards.set(th.island,[...(cards.get(th.island)??[]),...long]);
    }
    const actors=outfits(s.settings.islands,models).map(o=>{
        const p=winners.get(o.island.id)??pose(s,undefined,now,firstSeen?.get(o.island.id)??opened);
        next=Math.min(next,p.next);
        return {...o,pose:p,cards:cards.get(o.island.id)??[],band:quotaBand(quotaPercent(o.island,s.quota?.[o.island.id]))};
    });
    return {actors,next};
}
// Cosmetic idle deadlines share the semantic scheduler. No per-island timeout.
export type IdleTimes=Map<string,{at:number;start:number;flair:'think'|'wave'}>;
export function idleFlourishes(scene:ReturnType<typeof projectScene>,times:IdleTimes,now:number){
    for(const a of scene.actors){
        const id=a.island.id,p=a.pose;
        if(p.anim!=='idle'){times.delete(id);continue}
        let f=times.get(id);
        if(!f||f.at!==p.at||now>=f.start+1500){
            f={at:p.at,start:now+20000+Math.random()*15000,flair:Math.random()<.5?'think':'wave'};times.set(id,f);
        }
        if(now>=f.start)p.flair=f.flair;
        scene.next=Math.min(scene.next,now<f.start?f.start:f.start+1500);
    }
    return scene;
}
export type Actor=ReturnType<typeof projectScene>['actors'][number];
export type Route={kind:'report'|'relay';from:string;to:string};
export const pier='dock'; // island IDs are UUIDs
export function transitions(before:State,after:State):Route[]{
    const routes:Route[]=[];
    for(const task of after.tasks){
        const prev=before.tasks.find(t=>t.id===task.id);if(!prev)continue;
        for(const a of task.assignments){
            const old=prev.assignments.find(x=>x.id===a.id);
            if(old&&status(prev,old)==='running'&&['review','done','missing'].includes(status(task,a)))routes.push({kind:'report',from:a.island,to:pier});
        }
        if(task.reportTurn && task.reportTurn!==prev.reportTurn && task.coordinator)routes.push({kind:'report',from:pier,to:task.coordinator.island});
    }
    for(const th of after.threads){
        if(!th.relayTo||!before.threads.some(t=>t.id===th.id&&!t.relayTo))continue;
        const dest=after.threads.find(t=>t.id===th.relayTo);
        if(dest&&dest.island!==th.island)routes.push({kind:'relay',from:th.island,to:dest.island});
    }
    return routes;
}
export function shorten(label:string){const chars=Array.from(label);return chars.length>28?chars.slice(0,27).join('')+'…':label}
