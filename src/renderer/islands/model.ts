import {current,status} from '../../shared/tasks';
import {type Event,type Snapshot,type State} from '../../shared/types';
import {outfits, quotaBand, quotaPercent} from '../../shared/island-art';

import {pose,summary,type LongTurn,type Pose} from '../../shared/pose';
export {pose,type LongTurn,type Pose,type Anim} from '../../shared/pose';
const empty:Event[]=[];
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
        return {...o,pose:p,cards:cards.get(o.island.id)??[],band:quotaBand(quotaPercent(o.island,s.quota?.[o.island.id],(p.thread&&summary(s.logs[p.thread.id]??empty).busy?models[o.island.id]:'')||o.island.model||s.models?.[o.island.id]?.find(m=>m.default)?.model||''))};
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
        if(th.delegatedFrom&&th.workerEndedTurn&&th.workerEndedTurn!==before.threads.find(t=>t.id===th.id)?.workerEndedTurn){const p=after.threads.find(t=>t.id===th.delegatedFrom!.thread);if(p&&p.island!==th.island)routes.push({kind:'report',from:th.island,to:p.island})}
        if(!th.relayTo||!before.threads.some(t=>t.id===th.id&&!t.relayTo))continue;
        const dest=after.threads.find(t=>t.id===th.relayTo);
        if(dest&&dest.island!==th.island)routes.push({kind:'relay',from:th.island,to:dest.island});
    }
    return routes;
}
export function shorten(label:string){const chars=Array.from(label);return chars.length>28?chars.slice(0,27).join('')+'…':label}
