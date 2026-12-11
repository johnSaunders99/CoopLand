import fs from 'node:fs';
import path from 'node:path';
import {afterEach,expect,test,vi} from 'vitest';
import {tempDir} from '../fixtures/temp-dir';
import {Store,defaults,uuid} from '../../src/main/store';
import {Service} from '../../src/main/service';
import {GroupChat,chatArgs,chatFolder,groupChatFile,pngBytes,pngName,readGroups} from '../../src/main/group-chat';
import {caps,cleanGroups,defaultPersonas,personaFor,maskShare,memberStatus,members,mentions,pickReplies,recentCount,systemPrompt,turnPrompt,worldEvents,type Group,type ChatMessage} from '../../src/shared/group-chat';
import {catalogs,languages} from '../../src/shared/i18n';
import type {Island,Snapshot} from '../../src/shared/types';
import type {Quota} from '../../src/shared/quota';
import {layout} from '../../src/renderer/islands/layout';
import {newRoom,roomScene} from '../../src/renderer/islands/room-scene';
import {projectScene} from '../../src/renderer/islands/model';
import {terrains} from '../../src/shared/island-art';
import {lifeIsland} from '../../src/shared/group-chat';

// F1 群聊島 v1: who replies, what a member is sent (and never sent), the store, and the share mask.
const services:Service[]=[];
afterEach(()=>{for(const s of services.splice(0))s.close();vi.unstubAllEnvs()});
async function until(p:()=>unknown,ms=15000){const start=Date.now();while(!p()){if(Date.now()-start>ms)throw Error('timed out');await new Promise(r=>setTimeout(r,20))}}
const folder=()=>tempDir(path.resolve('.cache/test/group-'));
function islands(){
    const d=defaults('en'),[codex,claude]=d.islands;
    const opus:Island={...claude,id:uuid(),name:'Second',character:'opus'};
    const agy:Island={...codex,id:uuid(),name:'Gem',provider:'acp',args:['acp'],preset:'antigravity'};
    return {d,codex,claude,opus,agy,list:[codex,claude,opus,agy]};
}
const quota=(island:string,pct:number,allowed:boolean|null=true):Quota=>({island,provider:'claude',windows:[{id:'seven_day',label:'weekly',usedPct:pct,resetsAt:null}],allowed,observedAt:1,source:'claude-usage'});
const say=(g:Group,m:Partial<ChatMessage>&{kind:ChatMessage['kind']})=>{g.messages.push({id:uuid(),seq:g.seq,at:g.seq,...m} as ChatMessage);g.seq++};
const group=(title='Weekend'):Group=>({id:uuid(),title,createdAt:0,seq:0,pins:[],messages:[],sessions:{}});
const calls=(root:string)=>{const f=path.join(root,'fixture-chat-calls.jsonl');return fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[]};

test('v1 members are the Claude family only; Codex, Antigravity and endpoints wait for later', () => {
    const {list,claude,opus}=islands();
    expect(members(list,'en').map(m=>[m.island.id,m.name])).toEqual([[claude.id,'Fable'],[opus.id,'Opus']]);
    expect(members(list,'en',true)).toHaveLength(4);
    const twin={...claude,id:uuid(),name:'Twin'};
    expect(members([claude,twin],'en').map(m=>m.name)).toEqual([`Fable (${claude.name})`,'Fable (Twin)']);
});

test('who replies: @ order, otherwise the longest silent member that is not sleepy', () => {
    const {list,claude,opus}=islands(),ms=members(list,'en'),g=group();
    const awake=()=>({pct:10,asleep:false,sleepy:false});
    expect(mentions('@Opus first, then @fable and @OPUS again',ms)).toEqual([opus.id,claude.id]);
    expect(mentions('mail me@opusx, @Second',ms)).toEqual([opus.id]);
    expect(mentions('@Gem is not a member yet',ms)).toEqual([]);
    expect(pickReplies(g,'@Fable @Opus hi',ms,awake).steps.map(s=>s.island)).toEqual([claude.id,opus.id]);
    // Nobody spoke yet: the first member. Then whoever has been quiet the longest.
    expect(pickReplies(g,'hi all',ms,awake).steps.map(s=>s.island)).toEqual([claude.id]);
    say(g,{kind:'member',island:claude.id,character:'fable',text:'hello'});
    expect(pickReplies(g,'hi',ms,awake).steps.map(s=>s.island)).toEqual([opus.id]);
    say(g,{kind:'member',island:opus.id,character:'opus',text:'hey'});
    expect(pickReplies(g,'hi',ms,awake).steps.map(s=>s.island)).toEqual([claude.id]);
    // Sleepy members are never picked without @; when all are sleepy nobody is called.
    const q={[claude.id]:quota(claude.id,78),[opus.id]:quota(opus.id,40)};
    const status=(i:Island)=>memberStatus(i,q[i.id],75);
    expect(status(claude)).toEqual({pct:78,asleep:false,sleepy:true});
    expect(pickReplies(g,'hi',ms,status).steps.map(s=>s.island)).toEqual([opus.id]);
    expect(pickReplies(g,'hi',ms,i=>memberStatus(i,q[i.id],30))).toEqual({steps:[],none:'allSleepy'});
    // @ a sleepy member: a yawn first (local, zero tokens), then a normal reply. Exhausted: it goes to sleep.
    expect(pickReplies(g,'@Fable you there?',ms,status).steps).toEqual([{island:claude.id,pct:78,notice:'yawn'}]);
    q[opus.id]=quota(opus.id,100,false);
    expect(pickReplies(g,'@Opus @Fable',ms,status).steps).toEqual([{island:opus.id,pct:100,notice:'asleep'},{island:claude.id,pct:78,notice:'yawn'}]);
    expect(pickReplies(g,'hi',[],status)).toEqual({steps:[],none:'noMembers'});
});

test('prompt layers: persona, world, pins and recent messages, then what is new; each layer is capped', () => {
    const {list,claude,opus}=islands(),ms=members(list,'en'),me=ms.find(m=>m.island.id===opus.id)!,g=group('Cats');
    const sys=systemPrompt('Opus','Dry humor.','zh-TW');
    expect(sys).toMatch(/^You are Opus, /);expect(sys).toContain('Dry humor.');expect(sys).toContain('Traditional Chinese');expect(sys).toContain('no tools');
    expect(systemPrompt('Opus','x'.repeat(5000),'en')).not.toContain('x'.repeat(caps.persona+1));
    const now=Date.UTC(2026,11,11);
    const world=worldEvents({lang:'en',now,islands:list,
        announcements:[{id:'a',at:now-8*86400000,kind:'gift',item:'tea',character:'opus'},...Array.from({length:25},(_,n)=>({id:'g'+n,at:now-n*1000,kind:'gift' as const,item:'carrot' as const,character:'opus'})),{id:'x',at:now-5,kind:'achievement',achievement:'nightOwl',island:claude.id}],
        rows:[{island:claude.id,status:'completed',endedAt:now-1000},{island:claude.id,status:'completed',endedAt:now-2000},{island:opus.id,status:'failed',endedAt:now}]});
    expect(world.filter(e=>!e.summary)).toHaveLength(20);
    expect(world.map(e=>e.text).join('\n')).not.toContain('some tea'); // older than 7 days
    expect(world.map(e=>e.text)).toContain(`Achievement: work finished between midnight and 5 a.m. (island ${claude.name}).`);
    expect(world.at(-1)).toMatchObject({summary:true,text:`Work in the last 7 days (counts only): ${claude.name} finished 2 turns.`});
    for(let n=0;n<recentCount+20;n++)say(g,{kind:'user',text:`old ${n} `+'y'.repeat(200)});
    say(g,{kind:'member',island:opus.id,character:'opus',text:'my last line'});
    const pinned=g.messages[3];g.pins=[pinned.id];
    say(g,{kind:'notice',notice:'yawn',island:claude.id,pct:80});
    say(g,{kind:'member',island:claude.id,character:'fable',text:'Fable here'});
    say(g,{kind:'user',text:'@Opus what now?'});
    const nameOf=(c:string,i:string)=>ms.find(m=>m.island.id===i)?.name??c;
    const fresh=turnPrompt({g,me,fresh:true,world,nameOf}).text;
    const at=(s:string)=>fresh.indexOf(s);
    expect(at('# Group chat: Cats')).toBe(0);
    expect([at('## World events'),at('## Pinned messages'),at('## Earlier in this group'),at('## New since you last spoke'),at('---')].every((v,n,a)=>v>0&&(!n||v>a[n-1]))).toBe(true);
    expect(fresh).toContain('[User] old 3 ');expect(fresh).toContain('[Opus (you)] my last line');
    expect(fresh.slice(at('## New since'))).toBe('## New since you last spoke\n[Fable] Fable here\n[User] @Opus what now?\n---\nReply now as Opus with one short group chat message.');
    expect(fresh).not.toContain('yawn');
    const earlier=fresh.slice(at('## Earlier'),at('## New since'));
    expect(earlier.length).toBeLessThanOrEqual(caps.earlier+40);
    expect(earlier).toContain(`old ${recentCount+19} `);expect(earlier).not.toContain('old 20 ');
    // Resumed: only what is new since this member's own reply; the weekly summary is not repeated.
    g.sessions[opus.id]={session:'s1',turns:3,chars:10,seen:g.messages.find(m=>m.kind==='member'&&m.island===opus.id)!.seq,pinKey:pinned.id,worldAt:now};
    const resumed=turnPrompt({g,me,fresh:false,world,nameOf}).text;
    expect(resumed).toBe('# Group chat: Cats\n## New since you last spoke\n[Fable] Fable here\n[User] @Opus what now?\n---\nReply now as Opus with one short group chat message.');
    expect(turnPrompt({g,me,fresh:false,world,nameOf,chatter:true}).text).toContain('start a light, friendly topic');
});

test('a Claude chat member runs with --system-prompt, --tools "", --safe-mode and no work prompt', () => {
    const args=chatArgs({system:'You are Opus, ...',model:'opus',resume:'abc'});
    expect(args).toEqual(['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--system-prompt','You are Opus, ...','--tools','','--safe-mode','--model','opus','--resume','abc']);
    expect(chatArgs({system:'S'})).not.toContain('--resume');
    for(const flag of ['--mcp-config','--permission-prompt-tool','--permission-mode','--dangerously-skip-permissions','--add-dir'])expect(args).not.toContain(flag);
});

function chatSetup(root=folder()){
    vi.stubEnv('COOPLAND_DATA',root);
    const {d,list,claude,opus}=islands(),q:Record<string,Quota>={};
    const project=path.join(root,'secret-project');fs.mkdirSync(project);
    // Work memory, a journal and a CLI memory file that must never reach a chat member.
    const thread={id:uuid(),project:'p1',island:claude.id,title:'WORK-TITLE-4b1',options:{model:'',effort:'',permission:'ask' as const}};
    const snap:Pick<Snapshot,'settings'|'quota'|'state'|'logs'|'removedUsage'>={settings:{...d,islands:list},quota:q,removedUsage:[],
        state:{projects:[{id:'p1',path:project,name:'secret-project'}],threads:[thread],tasks:[]},
        logs:{[thread.id]:[{seq:1,at:1,threadId:thread.id,turnId:'t',kind:'message.done',data:{role:'user',id:'prompt',text:'WORK-MEMORY-7f3'}}]}};
    fs.writeFileSync(path.join(root,'journal.json'),JSON.stringify({'2026-12-11':'JOURNAL-NOTE-9c1'}));
    fs.mkdirSync(path.join(root,'fake-claude'),{recursive:true});fs.writeFileSync(path.join(root,'fake-claude','CLAUDE.md'),'CLI-MEMORY-2e8');
    const seen:unknown[]=[],pushed:number[]=[];
    const chat=new GroupChat(root,{snapshot:()=>snap,quota:(id,info)=>seen.push([id,info]),push:()=>pushed.push(1)});
    return {root,chat,claude,opus,q,seen,pushed,snap};
}

test('a round with the simulated CLI: replies in order with token counts, sessions resume, and nothing from work is sent', async () => {
    const {root,chat,claude,opus}=chatSetup(),id=chat.create('Tea time');
    chat.send(id,'@Opus @Fable good morning');await chat.round;
    const g=chat.group(id),replies=g.messages.filter(m=>m.kind==='member');
    expect(replies.map(m=>m.kind==='member'&&[m.island,m.text])).toEqual([[opus.id,'Opus 收到：@Opus @Fable good morning'],[claude.id,'Fable 收到：@Opus @Fable good morning']]);
    expect(replies.every(m=>m.kind==='member'&&m.usage.input===1200&&m.usage.output===34)).toBe(true);
    let sent=calls(root);expect(sent).toHaveLength(2);
    // Fable is second and sees Opus's reply.
    expect(sent[1].text).toContain('[Opus] Opus 收到');
    for(const c of sent){
        expect(c.args).toContain('--safe-mode');expect(c.args[c.args.indexOf('--tools')+1]).toBe('');
        expect(c.args[c.args.indexOf('--system-prompt')+1]).toMatch(/^You are (Opus|Fable), /);
        expect(c.memoryOff).toBe('1');expect(c.resume).toBeNull();
        expect(fs.realpathSync(c.cwd)).toBe(fs.realpathSync(chatFolder(root)));
        const all=JSON.stringify(c);
        for(const secret of ['WORK-MEMORY-7f3','WORK-TITLE-4b1','JOURNAL-NOTE-9c1','CLI-MEMORY-2e8','secret-project'])expect(all).not.toContain(secret);
    }
    // The next message resumes each member's own session with only what is new to it.
    chat.send(id,'@Opus and now?');await chat.round;
    sent=calls(root);expect(sent).toHaveLength(3);
    expect(sent[2].resume).toBe(g.sessions[opus.id].session);
    expect(sent[2].args).toContain('--resume');expect(sent[2].text).not.toContain('[User] @Opus @Fable good morning');
    expect(sent[2].text).toContain('[Fable] Fable 收到');expect(sent[2].text).toContain('[User] @Opus and now?');
    expect(g.sessions[opus.id].turns).toBe(2);
    // A long session restarts from the layers instead of relying on CLI compaction.
    g.sessions[opus.id].turns=30;chat.send(id,'@Opus fresh start');await chat.round;
    sent=calls(root);expect(sent[3].args).not.toContain('--resume');expect(sent[3].text).toContain('## Earlier in this group');
    expect(g.sessions[opus.id].turns).toBe(1);
});

test('sleepy and exhausted members: a local yawn, then a reply; quota used up means asleep, not an error', async () => {
    const {root,chat,claude,opus,q,seen}=chatSetup(),id=chat.create('Late');
    q[claude.id]=quota(claude.id,78);
    chat.send(id,'anyone?');await chat.round;
    let g=chat.group(id);expect(g.messages.at(-1)).toMatchObject({kind:'member',island:opus.id}); // Fable is sleepy
    chat.send(id,'@Fable still up?');await chat.round;
    expect(g.messages.slice(-2).map(m=>m.kind==='notice'?m.notice:m.kind)).toEqual(['yawn','member']);
    expect(g.messages.at(-2)).toMatchObject({notice:'yawn',island:claude.id,pct:78});
    const before=calls(root).length;
    q[opus.id]=quota(opus.id,100,false);
    chat.send(id,'@Opus hello');await chat.round;
    expect(g.messages.at(-1)).toMatchObject({kind:'notice',notice:'asleep',island:opus.id});
    expect(calls(root)).toHaveLength(before); // no call for a member already out of quota
    q[opus.id]=quota(opus.id,10);
    chat.send(id,'@Opus [[fake:limit]]');await chat.round;
    g=chat.group(id);expect(g.messages.at(-1)).toMatchObject({kind:'notice',notice:'asleep',island:opus.id});
    expect(seen).toEqual([[opus.id,expect.objectContaining({status:'rejected'})]]);
    chat.config({sleepyPct:50});q[opus.id]=quota(opus.id,60);
    chat.send(id,'quiet please');await chat.round;
    expect(chat.group(id).messages.at(-1)).toMatchObject({kind:'notice',notice:'allSleepy'});
});

test('a failed resumed session is started again once; a member that still fails leaves a local notice', async () => {
    const {root,chat,opus}=chatSetup(),id=chat.create('Crash');
    chat.send(id,'@Opus hi');await chat.round;
    chat.send(id,'@Opus [[fake:crash]]');await chat.round;
    const sent=calls(root);expect(sent).toHaveLength(3);expect(sent[1].args).toContain('--resume');expect(sent[2].args).not.toContain('--resume');
    expect(chat.group(id).messages.at(-1)).toMatchObject({kind:'notice',notice:'failed',island:opus.id});
    // 讓大家聊聊 in another group: one member, one call, a topic of its own.
    const calm=chat.create('Calm');chat.chatter(calm);await chat.round;
    expect(calls(root)).toHaveLength(4);expect(calls(root).at(-1).text).toContain('start a light, friendly topic');
    expect(chat.group(calm).messages).toMatchObject([{kind:'member'}]);
});

test('the group store round-trips through group-chat.json; bad records are dropped and a broken file is set aside', async () => {
    const {root,chat,opus}=chatSetup(),a=chat.create('One'),b=chat.create('Two');
    chat.send(a,'@Opus hi');await chat.round;
    const user=chat.group(a).messages[0];chat.pin(a,user.id,true);
    chat.config({sleepyPct:60,personas:{opus:'Speaks in rhymes.'}});chat.seen();chat.rename(b,'Two renamed');
    expect(()=>chat.pin(a,'nope',true)).toThrow();expect(()=>chat.config({sleepyPct:0})).toThrow();expect(()=>chat.config({other:1})).toThrow();
    expect(()=>chat.send(a,'')).toThrow();expect(()=>chat.send(a,'x'.repeat(4001))).toThrow();
    const again=readGroups(root);
    expect(again).toEqual(JSON.parse(JSON.stringify(chat.data)));
    expect(again.groups.map(g=>g.title)).toEqual(['One','Two renamed']);
    expect(again).toMatchObject({noticeSeen:true,sleepyPct:60,personas:{opus:'Speaks in rhymes.'}});
    expect(again.groups[0].pins).toEqual([user.id]);
    expect(again.groups[0].sessions[opus.id]).toMatchObject({turns:1,seen:1});
    // A new group starts empty.
    expect(again.groups[1].messages).toEqual([]);
    chat.remove(b);expect(readGroups(root).groups.map(g=>g.title)).toEqual(['One']);
    expect(cleanGroups({sleepyPct:'x',groups:[{id:'g',title:'T',createdAt:1,messages:[{id:'m',seq:0,at:1,kind:'user',text:'ok'},{id:'bad',kind:'user'},{id:'n',seq:1,at:2,kind:'notice',notice:'nope'}],pins:['m','missing']}]}))
        .toEqual({noticeSeen:false,sleepyPct:75,personas:{},groups:[{id:'g',title:'T',createdAt:1,seq:1,pins:['m'],messages:[{id:'m',seq:0,at:1,kind:'user',text:'ok'}],sessions:{}}]});
    fs.writeFileSync(groupChatFile(root),'{"groups": [');
    expect(readGroups(root).groups).toEqual([]);
    expect(fs.readdirSync(root).filter(n=>/^group-chat\.bad-\d+\.json$/.test(n))).toHaveLength(1);
});

test('share as PNG: paths and project names are masked; only a real PNG is written', () => {
    const o={projects:[{name:'acme-shop',path:'D:\\work\\Acme Shop'},{name:'碼嶼',path:'/home/dev/coopland'}],path:'[path]',project:'[project]'};
    expect(maskShare('see D:\\work\\Acme Shop\\src\\a.ts and D:/work/Acme Shop/README.md',o)).toBe('see [path] and [path]');
    expect(maskShare('D:\\data\\me\\notes.txt, /home/dev/coopland/src/x.ts and ~/x/y; also \\\\server\\share\\f',o)).toBe('[path], [path] and [path]; also [path]');
    expect(maskShare('acme-shop is fine, coopland too, 碼嶼也是',o)).toBe('[project] is fine, [project] too, [project]也是');
    expect(maskShare('https://github.com/chen-006/meow-ai-arena and/or 1/2, plan C: done',o)).toBe('https://github.com/chen-006/meow-ai-arena and/or 1/2, plan C: done');
    expect(maskShare('Opened /etc/hosts.',o)).toBe('Opened [path].');
    const png='data:image/png;base64,'+Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2]).toString('base64');
    expect(pngBytes(png)).toHaveLength(10);
    expect(()=>pngBytes('data:image/png;base64,'+Buffer.from('GIF89a').toString('base64'))).toThrow();
    expect(()=>pngBytes('data:text/html;base64,AAAA')).toThrow();
    expect(pngName('a/b:c*?')).toBe('a b c');expect(pngName('')).toBe('CoopLand');
});

test('isolation, work side: group chat never reaches a work prompt, raw log, thread log or handoff', async () => {
    const root=folder();vi.stubEnv('COOPLAND_DATA',root);vi.stubEnv('COOPLAND_SCENARIO','plain');
    const cwd=path.join(root,'project');fs.mkdirSync(cwd);
    const db=new Store(root);db.settings.checkpoints.enabled=false;db.configure(db.settings);
    const s=new Service(db,()=>{});services.push(s);
    const project=s.project(cwd),claude=db.settings.islands.find(i=>i.provider==='claude')!;
    const chat=new GroupChat(root,{snapshot:()=>s.snapshot()}),id=chat.create('GROUP-TITLE-51d');
    chat.send(id,'@Fable GROUP-CHAT-SECRET-0a9');await chat.round;
    expect(chat.group(id).messages.filter(m=>m.kind==='member')).toHaveLength(1);
    const th=s.thread(s.create(project,claude.id));
    s.send(th.id,'[[fake:plain]] WORK-PROMPT-c44',th.options);
    await until(()=>(s.db.logs[th.id]??[]).some(e=>e.kind==='turn.ended'));
    const files=(dir:string):string[]=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).flatMap(f=>f.isDirectory()?files(path.join(dir,f.name)):[path.join(dir,f.name)]):[];
    const work=[...files(path.join(root,'raw')),...files(path.join(root,'threads'))].map(f=>fs.readFileSync(f,'utf8')).join('\n');
    expect(work).toContain('WORK-PROMPT-c44'); // what the work CLI was sent is on record
    for(const secret of ['GROUP-CHAT-SECRET-0a9','GROUP-TITLE-51d','收到'])expect(work).not.toContain(secret);
    expect(JSON.stringify(s.snapshot())).not.toContain('GROUP-CHAT-SECRET-0a9');
    expect(s.relayDraft(th.id).text).not.toContain('GROUP-CHAT-SECRET-0a9');
});

test('isolation, by construction: only the group chat module and its IPC read group-chat.json, and no work module imports it', () => {
    const hits:string[]=[],imports:string[]=[];
    const walk=(dir:string)=>{for(const f of fs.readdirSync(dir,{withFileTypes:true})){
        const p=path.join(dir,f.name);
        if(f.isDirectory()){if(!p.replaceAll('\\','/').startsWith('src/renderer/assets'))walk(p);continue}
        if(!/\.tsx?$/.test(p))continue;
        const s=fs.readFileSync(p,'utf8'),rel=p.replaceAll('\\','/');
        if(/\b(readGroups|groupChatFile|GroupChat\b|group-chat\.json)/.test(s)&&!rel.startsWith('src/renderer/'))hits.push(rel);
        if(/from '[./]*(?:shared\/|main\/|\.\.\/)*group-chat'/.test(s))imports.push(rel);
    }};
    walk('src');
    expect(hits.sort()).toEqual(['src/main/group-chat.ts','src/main/index.ts','src/shared/group-chat.ts']);
    const work=/^src\/main\/(service|relay|task.engine|collaboration|collab-mcp|monitor|limits|inbox|receipts|verify|checkpoints|shadow|store|journal|life)\.ts$|^src\/main\/providers\//;
    expect(imports.filter(f=>work.test(f))).toEqual([]);
});
test('the life island stands beside the dock (below the last row on a narrow map) and its lounge seats the members, with no inbox',()=>{
    const {d,list}=islands(),settings={...d,islands:list};
    const s={settings,state:{projects:[],threads:[],tasks:[]},work:{},logs:{},inbox:[{id:'q',state:'open',kind:'question'}],waits:{},models:{},minuteMs:60000} as unknown as Snapshot;
    const actors=projectScene(s,0,0,new Map()).actors,terrain=terrains.find(x=>x.key==='oldtown')!;
    const plain=layout(actors,{width:1280,height:800},2),wide=layout(actors,{width:1280,height:800},2,{id:lifeIsland,terrain});
    expect(wide.spots.slice(0,-1)).toEqual(plain.spots);
    const spot=wide.spots.at(-1)!,dock=wide.spots[0];
    expect(spot).toMatchObject({id:lifeIsland,y:dock.y,row:-2});expect(spot.actor).toBeUndefined();
    for(const o of wide.spots.slice(0,-1))expect(spot.x>=o.x+128||spot.x+128<=o.x||spot.y>=o.y+o.terrain.size[1]||spot.y+terrain.size[1]<=o.y).toBe(true);
    const narrow=layout(actors,{width:640,height:800},2,{id:lifeIsland,terrain}),low=narrow.spots.at(-1)!;
    expect(low.y).toBeGreaterThan(Math.max(...narrow.spots.slice(0,-1).map(o=>o.y)));expect(narrow.height).toBeGreaterThanOrEqual(low.y+terrain.size[1]);
    const seats=list.filter(i=>i.provider==='claude').map((i,n)=>({island:i.id,anim:n?'sleep':'think'}));
    const scene=roomScene(s,lifeIsland,10,{...newRoom(lifeIsland,0),life:seats});
    expect(scene.room.key).toBe('shared');expect(scene.actor).toBeUndefined();expect(scene.pending).toBe(0);
    expect(scene.figures.map(f=>[f.id,f.kind,f.anim,f.seat])).toEqual(seats.map((x,n)=>[x.island,'guest',x.anim,n]));
    expect(roomScene(s,'dock',10,newRoom('dock',0)).pending).toBe(1);
});
// The settings tab shows each default persona in the UI language; the English text is the prompt itself.
test('every default persona has display text in all eight languages, and the English one is the prompt',()=>{
    for(const k of [...Object.keys(defaultPersonas),'generic'])for(const lang of languages){
        const key='group.persona.'+k,text=(catalogs[lang] as Record<string,string>)[key];
        expect(text,lang+' '+key).toBeTruthy();
        if(lang==='en')expect(text).toBe(k==='generic'?personaFor('nobody',{}):defaultPersonas[k]);
    }
});
