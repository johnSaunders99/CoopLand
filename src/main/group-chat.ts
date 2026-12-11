import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {atomic,check,uuid} from './store';
import {command,stopTree} from './providers/wire';
import {readLife} from './life';
import {history} from '../shared/history';
import {characterName} from '../renderer/islands/names';
import type {Island,Snapshot} from '../shared/types';
import type {Lang} from '../shared/i18n';
import {cleanGroups,members,memberStatus,pickReplies,personaFor,systemPrompt,turnPrompt,worldEvents,needsRestart,pinKey,
    titleMax,textMax,groupCap,messageCap,sleepyDefault,caps,type ChatMessage,type ChatUsage,type Group,type GroupChatData,type GroupView,type Member,type MemberSession,type WorldEvent} from '../shared/group-chat';

// F1 群聊島: group-chat.json beside settings.json. Only this module and the IPC in index.ts touch it; no work prompt,
// report, relay or log reads it. Members run in their own folder, never a project, with no tools and no CLI memory.
export const groupChatFile=(root:string)=>path.join(root,'group-chat.json');
export const chatFolder=(root:string)=>path.join(root,'group-chat');
export function readGroups(root:string):GroupChatData{
    const file=groupChatFile(root);
    let data:string;
    try{data=fs.readFileSync(file,'utf8')}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return cleanGroups({});throw e}
    try{return cleanGroups(JSON.parse(data))}catch{/* set aside below */}
    // An unreadable file is renamed, never overwritten, so the chat can still be recovered by hand.
    let stamp=Date.now(),backup:string;
    do{backup=path.join(root,`group-chat.bad-${stamp++}.json`)}while(fs.existsSync(backup));
    fs.renameSync(file,backup);
    return cleanGroups({});
}

// Claude Code as a chat member: the persona replaces the work system prompt, no tools, safe mode (no CLAUDE.md,
// skills, hooks or MCP), auto memory off for this process only. The chat itself goes over stdin, never argv.
export const chatArgs=(o:{system:string;model?:string;resume?:string})=>['-p','--input-format','stream-json','--output-format','stream-json','--verbose',
    '--system-prompt',o.system,'--tools','','--safe-mode',...(o.model?['--model',o.model]:[]),...(o.resume?['--resume',o.resume]:[])];
export const chatEnv={CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'};
export interface ChatTurn{text:string;session?:string;usage:ChatUsage;limit:boolean;error?:string}
const n=(v:unknown)=>Number.isSafeInteger(v)&&(v as number)>0?v as number:0;
export function runChat(island:Island,args:string[],cwd:string,prompt:string,o:{resume?:string;quota?:(info:unknown)=>void;live?:{stop?:()=>void};timeoutMs?:number}={}):Promise<ChatTurn>{
    return new Promise(resolve=>{
        let session:string|undefined,text='',usage:ChatUsage={input:0,cacheRead:0,cacheWrite:0,output:0},done=false,rejected=false,stderr='';
        let cmd:ReturnType<typeof command>;
        try{cmd=command(island,args,'chat',chatEnv)}catch(e){resolve({text,usage,limit:false,error:(e as Error).message});return}
        const child=spawn(cmd.exe,cmd.args,{cwd:fs.realpathSync.native(cwd),env:cmd.env,shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:'pipe'});
        const finish=(r:Partial<ChatTurn>)=>{
            if(done)return;done=true;clearTimeout(timer);
            try{child.stdin.end()}catch{/* already closed */}
            setTimeout(()=>stopTree(child),1500).unref?.();
            resolve({text,session,usage,limit:false,...r});
        };
        const timer=setTimeout(()=>{stopTree(child);finish({error:'timeout'})},o.timeoutMs??180000);
        if(o.live)o.live.stop=()=>{stopTree(child);finish({error:'stopped'})};
        child.on('error',e=>finish({error:e.message}));
        child.on('close',code=>finish({error:`exit ${code}${stderr?': '+stderr:''}`,limit:rejected}));
        child.stdin.on('error',()=>{});
        createInterface({input:child.stderr}).on('line',l=>{if(l.trim())stderr=l.slice(-300)});
        createInterface({input:child.stdout}).on('line',l=>{
            let m:any;try{m=JSON.parse(l)}catch{return}
            if(m?.type==='system'&&m.subtype==='init'&&typeof m.session_id==='string')session=m.session_id;
            else if(m?.type==='rate_limit_event'){if(m.rate_limit_info?.status==='rejected')rejected=true;o.quota?.(m.rate_limit_info)}
            else if(m?.type==='assistant'&&!m.parent_tool_use_id&&Array.isArray(m.message?.content)){const t=m.message.content.filter((b:any)=>b?.type==='text'&&typeof b.text==='string').map((b:any)=>b.text).join('');if(t)text=t}
            else if(m?.type==='result'){
                if(typeof m.session_id==='string')session=m.session_id;
                const u=m.usage??{};usage={input:n(u.input_tokens),cacheRead:n(u.cache_read_input_tokens),cacheWrite:n(u.cache_creation_input_tokens),output:n(u.output_tokens)};
                if(m.is_error||m.subtype!=='success'){const detail=JSON.stringify([m.result??null,m.errors??null]).slice(0,300);finish({error:detail,limit:rejected||/usage limit|rate.?limit|quota/i.test(detail)})}
                else finish({text:typeof m.result==='string'&&m.result.trim()?m.result:text});
            }
        });
        child.stdin.write(JSON.stringify({type:'user',message:{role:'user',content:[{type:'text',text:prompt}]},parent_tool_use_id:null,session_id:o.resume??''})+'\n');
    });
}

// Share as PNG: only a PNG made in the renderer, written where the user picks.
export function pngBytes(dataUrl:unknown){
    check(typeof dataUrl==='string'&&dataUrl.startsWith('data:image/png;base64,')&&dataUrl.length<=40_000_000);
    const bytes=Buffer.from(dataUrl.slice(22),'base64');
    check(bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])));
    return bytes;
}
export const pngName=(title:unknown)=>(typeof title==='string'?title:'').replace(/[\\/:*?"<>|\x00-\x1f]+/g,' ').trim().slice(0,60)||'CoopLand';

type Deps={snapshot:()=>Pick<Snapshot,'settings'|'quota'|'state'|'logs'|'removedUsage'>;quota?:(island:string,info:unknown)=>void;push?:(v:GroupView)=>void;now?:()=>number};
type Live={stop?:()=>void;cancel?:boolean};
const str=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!v.includes('\0');
export class GroupChat{
    data:GroupChatData;
    private typing:Record<string,string>={};
    private live=new Map<string,Live>();
    // The round started last, for tests.
    round?:Promise<void>;
    constructor(readonly root:string,private deps:Deps){this.data=readGroups(root)}
    private now(){return this.deps.now?.()??Date.now()}
    view():GroupView{return {...this.data,typing:{...this.typing}}}
    private save(){atomic(groupChatFile(this.root),this.data);this.deps.push?.(this.view())}
    group(id:unknown):Group{const g=this.data.groups.find(g=>g.id===id);check(typeof id==='string'&&g);return g}
    busy(id:string){return this.live.has(id)}
    create(title:unknown){
        check(typeof title==='string'&&title.length<=titleMax&&!title.includes('\0')&&this.data.groups.length<groupCap);
        const g:Group={id:uuid(),title:title.trim()||'#'+(this.data.groups.length+1),createdAt:this.now(),seq:0,pins:[],messages:[],sessions:{}};
        this.data.groups.push(g);this.save();return g.id;
    }
    rename(id:unknown,title:unknown){const g=this.group(id);check(str(title,titleMax));g.title=title.trim();this.save()}
    remove(id:unknown){const g=this.group(id);this.stop(g.id);this.data.groups=this.data.groups.filter(x=>x!==g);this.save()}
    pin(id:unknown,message:unknown,pinned:unknown){
        const g=this.group(id);check(typeof pinned==='boolean'&&g.messages.some(m=>m.id===message&&m.kind!=='notice'));
        g.pins=pinned?[...new Set([...g.pins,message as string])]:g.pins.filter(p=>p!==message);this.save();
    }
    seen(){this.data.noticeSeen=true;this.save()}
    config(v:unknown){
        check(!!v&&typeof v==='object'&&!Array.isArray(v));
        const {sleepyPct,personas,...rest}=v as {sleepyPct?:unknown;personas?:unknown};check(!Object.keys(rest).length);
        if(sleepyPct!==undefined){check(Number.isInteger(sleepyPct)&&(sleepyPct as number)>=1&&(sleepyPct as number)<=100);this.data.sleepyPct=sleepyPct as number}
        if(personas!==undefined){
            check(!!personas&&typeof personas==='object'&&!Array.isArray(personas));
            const entries=Object.entries(personas as Record<string,unknown>);
            check(entries.length<=64&&entries.every(([k,p])=>/^[a-z_]{1,40}$/.test(k)&&typeof p==='string'&&p.length<=caps.persona&&!p.includes('\0')));
            this.data.personas=Object.fromEntries(entries.filter(([,p])=>(p as string).trim()) as [string,string][]);
        }
        this.save();
    }
    send(id:unknown,text:unknown){
        const g=this.group(id);check(str(text,textMax)&&!this.busy(g.id));
        this.add(g,{kind:'user',text:text.trim()});this.save();
        this.round=this.run(g,text.trim());
    }
    // 讓大家聊聊: the user asks one member to open a topic. One call per press.
    chatter(id:unknown){const g=this.group(id);check(!this.busy(g.id));this.round=this.run(g,null)}
    stop(id:unknown){const l=typeof id==='string'?this.live.get(id):undefined;if(l){l.cancel=true;l.stop?.()}}
    close(){for(const id of [...this.live.keys()])this.stop(id)}
    private add(g:Group,m:Omit<ChatMessage,'id'|'seq'|'at'>|ChatMessage){
        const full={...m,id:uuid(),seq:g.seq++,at:this.now()} as ChatMessage;
        g.messages.push(full);
        if(g.messages.length>messageCap){const gone=new Set(g.messages.splice(0,g.messages.length-messageCap).map(x=>x.id));g.pins=g.pins.filter(p=>!gone.has(p))}
        return full;
    }
    private world(s:ReturnType<Deps['snapshot']>,lang:Lang):WorldEvent[]{
        let announcements:ReturnType<typeof readLife>['announcements']=[];
        try{announcements=readLife(this.root).announcements}catch{/* F2 life.json missing or unreadable: no events */}
        let rows:ReturnType<typeof history>=[];
        try{rows=history(s)}catch{/* counts are optional */}
        return worldEvents({announcements,rows,islands:s.settings.islands,now:this.now(),lang});
    }
    private async run(g:Group,text:string|null){
        const live:Live={};this.live.set(g.id,live);
        try{
            const snap=this.deps.snapshot(),lang=snap.settings.language,list=members(snap.settings.islands,lang);
            const plan=pickReplies(g,text,list,i=>memberStatus(i,snap.quota?.[i.id],this.data.sleepyPct??sleepyDefault));
            if(plan.none){this.add(g,{kind:'notice',notice:plan.none});return}
            const world=this.world(snap,lang),everyone=members(snap.settings.islands,lang,true);
            const nameOf=(character:string,island:string)=>everyone.find(m=>m.island.id===island)?.name??characterName(lang,character)??character;
            for(const step of plan.steps){
                if(live.cancel)break;
                const m=list.find(x=>x.island.id===step.island)!;
                if(step.notice){this.add(g,{kind:'notice',notice:step.notice,island:m.island.id,character:m.character,pct:step.pct});this.save();if(step.notice==='asleep')continue}
                await this.speak(g,m,{world,chatter:text===null,lang,live,nameOf});
            }
        }finally{this.live.delete(g.id);delete this.typing[g.id];this.save()}
    }
    private async speak(g:Group,m:Member,o:{world:WorldEvent[];chatter:boolean;lang:Lang;live:Live;nameOf:(character:string,island:string)=>string}){
        this.typing[g.id]=m.island.id;this.deps.push?.(this.view());
        let s:MemberSession|undefined=g.sessions[m.island.id];
        const cwd=chatFolder(this.root);fs.mkdirSync(cwd,{recursive:true});
        const system=systemPrompt(m.name,personaFor(m.character,this.data.personas),o.lang);
        for(let attempt=0;attempt<2;attempt++){
            const fresh=attempt>0||needsRestart(s),p=turnPrompt({g,me:m,fresh,world:o.world,chatter:o.chatter,nameOf:o.nameOf});
            const resume=fresh?undefined:s?.session;
            const r=await runChat(m.island,chatArgs({system,model:m.island.model||undefined,resume}),cwd,p.text,{resume,live:o.live,quota:info=>this.deps.quota?.(m.island.id,info)});
            if(o.live.cancel)return;
            if(r.limit){this.add(g,{kind:'notice',notice:'asleep',island:m.island.id,character:m.character});return}
            // A resumed session that fails (gone, moved data folder) is started again once from the layers.
            if(r.error||!r.text.trim()){if(resume&&!attempt){s=undefined;continue}this.add(g,{kind:'notice',notice:'failed',island:m.island.id,character:m.character,...(r.error?{detail:r.error.slice(0,400)}:{})});return}
            const reply=this.add(g,{kind:'member',island:m.island.id,character:m.character,text:r.text.trim().slice(0,textMax*4),usage:r.usage});
            g.sessions[m.island.id]={...(r.session?{session:r.session}:{}),turns:(fresh?0:s!.turns)+1,chars:(fresh?0:s!.chars)+p.text.length+r.text.length,seen:reply.seq,pinKey:pinKey(g),worldAt:p.worldAt};
            this.save();return;
        }
    }
}
