import {expect,test} from 'vitest';
import {defaults,validSettings} from '../../src/main/store';
import {outfits,quotaPercent,quotaBand} from '../../src/shared/island-art';
import {current, type Task} from '../../src/shared/tasks';
import type {Event,Snapshot,Island,Thread} from '../../src/shared/types';
import {Activity} from '../../src/shared/activity';
import {fields,t} from '../../src/shared/i18n';
import {projectScene,pose,transitions,idleFlourishes,type IdleTimes} from '../../src/renderer/islands/model';
import {adjacent,cloudRect,layout} from '../../src/renderer/islands/layout';
const s0=defaults('en');
const island=(p:Partial<Island>):Island=>({...s0.islands[0],name:'?',provider:'acp',args:[],...p});
test('named characters override family, reserved and custom outfits precede rotation',()=>{
    const islands=[island({id:'a'}),island({id:'b',name:'Claude fable 5.2'}),island({id:'c',name:'Codex'}),island({id:'d',args:['acp']}),island({id:'e',model:'DeepSeek-V4'}),island({id:'f',character:'sol',theme:'glacier'}),island({id:'g'})];
    const o=outfits(islands);
    expect(o.map(x=>x.character.key)).toEqual(['opus','fable','astra','gemini','deepseek','sol','gemini_s']);
    expect(o.map(x=>x.terrain.key)).toEqual(['meadow','blossom','dunes','skybridge','oldtown','glacier','forest']);
    expect(outfits(s0.islands).map(x=>[x.character.key,x.terrain.key])).toEqual([['astra','stonecircle'],['fable','canyon']]);
    expect(outfits([s0.islands[1]],{[s0.islands[1].id]:'fable'} )[0].character.key).toBe('fable');
});
test('only the first automatic island in each family takes its default terrain',()=>{
    const [codex,claude]=s0.islands,second={...codex,id:'second'};
    const themes=(islands:Island[])=>outfits(islands).map(o=>o.terrain.key);
    expect(themes([codex,second,claude])).toEqual(['stonecircle','meadow','canyon']);
    expect(themes([{...codex,theme:'forest'},second])).toEqual(['forest','stonecircle']);
    expect(themes([{...codex,theme:'forest'},{...second,theme:'forest'}])).toEqual(['forest','forest']);
    expect(themes(Array.from({length:9},(_,n)=>({...codex,id:String(n)})))).toEqual(
        ['stonecircle','meadow','blossom','glacier','dunes','oldtown','forest','techlab','reef']);
});
test('settings restrict character/theme/scale; the dock cannot be assigned',()=>{
    for(const patch of [{theme:'dock'},{theme:'custom'},{room:'shared'},{room:'unknown'},{character:'../../x'},{character:null}])expect(()=>validSettings({...s0,islands:[{...s0.islands[0],...patch} as Island]})).toThrow();
    for(const scale of [0,1.5,4])expect(()=>validSettings({...s0,islandView:{scale} as any})).toThrow();
    const q={windows:[{usedPct:50},{usedPct:91}]} as any;expect(quotaPercent(island({args:['acp']}),q)).toBe(0);expect(quotaPercent(island({}),q)).toBe(91);
    expect([69,70,89,90].map(quotaBand)).toEqual(['normal','yellow','yellow','red']);
});
const opt={model:'',effort:'high',permission:'ask' as const},th:Thread={id:'t',project:'p',island:s0.islands[0].id,title:'',options:opt};
const e=(kind:Event['kind'],at:number,data:Event['data']={}):Event=>({kind,at,seq:at,threadId:'t',turnId:'one',data});
const start=e('turn.started',100);
const snap=(rows:Event[]):Snapshot=>({settings:s0,state:{threads:[th],tasks:[],projects:[]},inbox:[],minuteMs:60000,logs:{t:rows},waits:{},models:{}});
function action(kind:Event['kind'],data:Event['data']){
    const a=new Activity();return [start,e(kind,101,data),e('activity',102,fields('label',a.apply(kind,data)))];
}
test.each([
    ['command','echo x','test'],['command','npm test','test'],['fileChange','one.ts','type'],['read','one.ts','think'],['search','file','think'],['web','query','think']
])('normalized %s %s -> %s',(type,target,anim)=>{
    const rows=action('tool.started',{id:'tool',type,target});
    expect(pose(snap(rows),th,120,0)).toMatchObject({anim,sign:''});
    if(type==='command'){
        expect(pose(snap(rows),th,120,0).next).toBe(30101);
        expect(pose(snap(rows),th,30101,0).sign).toBe('⧗');
        expect(pose(snap([...rows,e('tool.done',30102,{id:'tool'})]),th,30103,0).sign).toBe('');
    }
});
test('running fallback, quiet, loop, crash, waits, missing and deadlines',()=>{
    const p=(rows:Event[],now=200,missing=false)=>pose(snap(rows),th,now,0,missing);
    expect(p([],2)).toMatchObject({anim:'idle',sign:'',next:600000});
    expect(p([],600000)).toMatchObject({anim:'sleep',sign:''});
    for(const k of ['activity.checkpoint','provider.waitingForResponse','activity.thinking'])expect(p([start,e('activity',110,{labelMsg:{code:k}})])).toMatchObject({anim:'think',sign:'…'});
    expect(p(action('reasoning.delta',{})).anim).toBe('think');expect(p(action('message.delta',{})).anim).toBe('type');
    expect(p([start,e('activity',101,{label:'legacy'})])).toMatchObject({anim:'think',sign:'',label:'legacy'});
    expect(p([start],60100)).toMatchObject({anim:'think',sign:'…',next:480100});expect(p([start],480100)).toMatchObject({anim:'confused',sign:'!'});
    const loop=[...Array(3)].map((_,i)=>e('tool.done',103+i,{type:'command',exitCode:1,target:'bad'}));
    expect(p([start,...loop])).toMatchObject({anim:'confused',sign:'!'});
    expect(p([start,e('turn.ended',110,{status:'failed'})])).toMatchObject({anim:'confused',sign:'×'});
    expect(p([start,e('approval.requested',110,{id:'a',title:'npm run build'})])).toMatchObject({anim:'wave',sign:'!'});
    expect(p([start,e('input.requested',110,{id:'a',questions:[{question:'Which?'}]})])).toMatchObject({anim:'wave',sign:'?'});
    const done=[start,e('turn.ended',110,{status:'completed'})];expect(p(done)).toMatchObject({anim:'cheer',next:3110});expect(p(done,3110).anim).toBe('idle');
    expect(p(done,3110,true)).toMatchObject({anim:'confused',rank:2});
    const s=snap([start,e('turn.ended',110,{status:'limit'})]);s.quota={[th.island]:{windows:[],rejectedReset:15000} as any};
    expect(pose(s,th,110,0)).toMatchObject({anim:'sleep',sign:'z',next:15000});
    expect(p([start,e('turn.ended',110,{status:'interrupted'})]).anim).toBe('idle');
});
test.each(['provider.startingCodex','provider.connecting','unknown.activity'])('unmapped activity %s thinks without replacing the label',code=>{
    const rows=[start,e('activity',101,{labelMsg:{code}})];
    expect(pose(snap(rows),th,120,0)).toMatchObject({anim:'think',sign:'',label:t('en',code)});
});
test.each([2,3])('foreground clouds clear all ten character cells and signs for a full drift at %sx',scale=>{
    const s=snap([]);
    s.settings={...s.settings,islands:Array.from({length:10},(_,n)=>island({id:String(n)}))};
    const map=layout(projectScene(s,0,0).actors,{width:1000,height:720},scale);
    expect(map.lanes.length).toBeGreaterThan(1);
    for(const lane of map.lanes){
        const period=(map.width+lane.cloud.size[0]+60)/.004;
        for(let step=0;step<=128;step++){
            const r=cloudRect(lane,map.width,period*step/128);
            for(const spot of map.spots){
                if(!spot.actor)continue;
                const {cell,anchor,figureHeight}=spot.actor.character;
                const foot=spot.y+spot.terrain.stand[1],left=spot.x+spot.terrain.stand[0]-anchor[0];
                const top=foot-Math.max(anchor[1],figureHeight+22)-1,bottom=foot-anchor[1]+cell[1]+1;
                // Include the bob in both directions and the highest sleeping sign.
                if(r.x<left+cell[0]&&r.x+r.width>left)expect(r.y+r.height<=top||r.y>=bottom).toBe(true);
            }
        }
    }
});
test('attention wins over newer activity; a long-turn card survives the next turn',()=>{
    const s=snap([start,e('approval.requested',103,{id:'a',title:'Read'})]);s.state.threads.push({...th,id:'b'});
    s.logs.b=[start,e('turn.ended',700000,{status:'completed'}),{...e('turn.started',710000),turnId:'two'}].map(v=>({...v,threadId:'b'}));
    const a=projectScene(s,710001,100).actors[0];expect(a.pose.thread?.id).toBe('t');expect(a.cards).toEqual([{thread:'b',key:'b:700000',ms:699900}]);
});
test('idle flourishes share a deadline, end after 1.5 seconds, and sleep survives navigation',()=>{
    const s=snap([]),times:IdleTimes=new Map(),seen=new Map(s0.islands.map(i=>[i.id,500]));
    const scene=(now:number)=>idleFlourishes(projectScene(s,now,now,seen),times,now);
    const first=scene(500),deadline=first.next;expect(deadline).toBeGreaterThanOrEqual(20500);expect(deadline).toBeLessThanOrEqual(35500);
    const id=first.actors.find(a=>times.get(a.island.id)?.start===deadline)!.island.id;
    expect(['think','wave']).toContain(scene(deadline).actors.find(a=>a.island.id===id)!.pose.flair);
    expect(scene(deadline+1500).actors.find(a=>a.island.id===id)!.pose.flair).toBeUndefined();
    expect(scene(600500).actors.every(a=>a.pose.anim==='sleep'&&!a.pose.sign)).toBe(true);
});
test('adjacency and deliveries derive from actual row and index transitions',()=>{
    const s=snap([]);const a=projectScene(s,0,0).actors;const {spots}=layout([...a,...a],{width:740,height:650},2);
    expect(adjacent(spots[1],spots[2])).toBe(true);expect(adjacent(spots[1],spots[3])).toBe(false);expect(adjacent(spots[1],{...spots[2],col:2})).toBe(false);
    const task={id:'task',phase:'active',assignments:[{id:'a',island:'A',gate:'review',attempts:[{status:'running',thread:'t'}]}],coordinator:{island:'B'}} as Task;
    s.state.tasks=[task];s.state.threads=[{...th,island:'A'},{...th,id:'next',island:'B'}];
    const after=structuredClone(s.state);current(after.tasks[0].assignments[0])!.status='missing';after.tasks[0].reportTurn='new';after.threads[0].relayTo='next';
    expect(transitions(s.state,after)).toEqual([{kind:'report',from:'A',to:'dock'},{kind:'report',from:'dock',to:'B'},{kind:'relay',from:'A',to:'B'}]);
    expect(transitions(after,after)).toEqual([]);
});
