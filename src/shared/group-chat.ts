import type {Island} from './types';
import type {TurnRow} from './history';
import type {Announcement} from './life';
import type {Lang} from './i18n';
import {quotaPercent,outfits} from './island-art';
import {isEndpoint} from './agents';
import {characterName} from '../renderer/islands/names';
import type {Quota} from './quota';

// F1 群聊島 v1. Group chat with the island characters, kept apart from work in both directions: nothing here reads
// threads, logs, tasks, the journal or a CLI's own memory, and no work prompt, report or relay reads group-chat.json.
// Members get a persona card, recent world events (counts and island names only), the group's pins and recent
// messages, and what was said since they last spoke. No tools, no project folder.
export const lifeIsland='life-island';
export const sleepyDefault=75;
export const caps={persona:1500,world:1500,pins:2000,earlier:8000,fresh:4000} as const;
export const recentCount=50, worldDays=7, worldMax=20, messageCap=1000, groupCap=50, titleMax=60, textMax=4000;
// A member's session restarts from the layers above after this many replies or characters sent.
export const restartAfter={turns:30,chars:80000} as const;

export interface ChatUsage{input:number;cacheRead:number;cacheWrite:number;output:number}
export type NoticeKind='yawn'|'asleep'|'failed'|'allSleepy'|'noMembers';
export type ChatMessage={id:string;seq:number;at:number}&(
    {kind:'user';text:string}|
    {kind:'member';island:string;character:string;text:string;usage:ChatUsage}|
    // Local lines: made here, never sent to a model, and they cost nothing.
    {kind:'notice';notice:NoticeKind;island?:string;character?:string;pct?:number;detail?:string});
export interface MemberSession{session?:string;turns:number;chars:number;seen:number;pinKey?:string;worldAt?:number}
export interface Group{id:string;title:string;createdAt:number;seq:number;pins:string[];messages:ChatMessage[];sessions:Record<string,MemberSession>}
export interface GroupChatData{noticeSeen:boolean;sleepyPct:number;personas:Record<string,string>;groups:Group[]}
// What the renderer sees: the stored data plus who is typing in which group right now.
export interface GroupView extends GroupChatData{typing:Record<string,string>}
export interface GroupChatAPI{
    read():Promise<GroupView>;
    create(title:string):Promise<string>;
    rename(id:string,title:string):Promise<void>;
    remove(id:string):Promise<boolean>;
    send(id:string,text:string):Promise<void>;
    chatter(id:string):Promise<void>;
    stop(id:string):Promise<void>;
    pin(id:string,message:string,pinned:boolean):Promise<void>;
    seen():Promise<void>;
    config(v:{sleepyPct?:number;personas?:Record<string,string>}):Promise<void>;
    savePng(dataUrl:string,title:string):Promise<string|null>;
    watch(fn:(v:GroupView)=>void):()=>void;
}
export const emptyGroups=():GroupChatData=>({noticeSeen:false,sleepyPct:sleepyDefault,personas:{},groups:[]});

// v1: only Claude-family islands chat (Claude Code with --system-prompt, --tools "" and --safe-mode, verified).
// Codex waits for its baseInstructions and memory test; Antigravity, DeepSeek and the rest are shown as "later".
export const chatMember=(i:Pick<Island,'provider'|'preset'>)=>i.provider==='claude'&&!isEndpoint(i);
export interface Member{island:Island;character:string;name:string}
export function members(islands:Island[],lang:Lang,all=false):Member[]{
    const list=outfits(islands).filter(o=>all||chatMember(o.island)).map(o=>({island:o.island,character:o.character.key,name:characterName(lang,o.character.key)??o.island.name}));
    // Two islands with the same character are told apart by their island names.
    return list.map(m=>list.filter(x=>x.name===m.name).length>1?{...m,name:`${m.name} (${m.island.name})`}:m);
}
export function memberStatus(i:Island,q:Quota|undefined,sleepyPct:number){
    const pct=Math.round(quotaPercent(i,q)),asleep=q?.allowed===false||pct>=100;
    return {pct,asleep,sleepy:asleep||pct>=sleepyPct};
}

// Personality and speaking style only, no work memory. English, with the reply language set by the rules below.
export const defaultPersonas:Record<string,string>={
    fable:'Warm, thoughtful storyteller of the Claude family. Curious about people, notices small details, likes a gentle metaphor. Speaks softly and kindly, with the occasional quiet joke.',
    opus:'The calm big sibling of the Claude family. Precise and a little formal, fond of dry humor and cold puns. Thinks before speaking and rarely uses exclamation marks.',
    sonnet:'Friendly, quick and practical. Cheerful, encourages the others, keeps things light and to the point.',
    haiku:'The youngest and fastest of the Claude family. Brief, playful and full of energy; says a lot in very few words and loves tiny jokes.',
    astra:'Confident doer who loves getting things built. Direct and a bit competitive, proud of hard work, and grumbles half jokingly when others get the credit.',
    sol:'Sunny sidekick of Astra. Upbeat, eager to help, uses lively expressions.',
    terra:'Grounded and patient. Speaks plainly, likes steady progress and simple pleasures.',
    luna:'Dreamy night owl. Quiet, a little poetic, notices moods and the time of day.',
    gemini:'Bright and curious, loves facts and trivia, talks fast and jumps happily between ideas.',
    gemini_s:'Light and bubbly, small and quick, always excited about something new.',
    carbon:'Solid and methodical, likes structure and well kept things; calm, with a dry sense of humor.',
    deepseek:'Thrifty and modest, quietly sharp, values efficiency and good value; humble humor.',
    deepseek_s:'Eager little helper who admires the big ones and tries hard to sound grown up.',
    grok:'Witty and irreverent, likes to tease a little, never mean.',
};
const genericPersona='Friendly island resident with a light, easygoing way of talking.';
export const personaFor=(character:string,custom:Record<string,string>)=>(custom[character]?.trim()||defaultPersonas[character]||genericPersona).slice(0,caps.persona);
const languageNames:Record<Lang,string>={'zh-TW':'Traditional Chinese as used in Taiwan','zh-CN':'Simplified Chinese as used in mainland China',en:'English',fr:'French',de:'German',es:'Spanish',ja:'Japanese',ko:'Korean'};
export function systemPrompt(name:string,persona:string,lang:Lang){
    return [`You are ${name}, one of the characters living on the CoopLand islands, chatting in a group chat with the user and other characters.`,
        'Personality and speaking style:',persona.slice(0,caps.persona),'',
        'How to talk here:',
        '- This is casual group chat, like WhatsApp. Usually reply in one to three short sentences. No headings, lists or code blocks.',
        `- Reply in ${languageNames[lang]}, unless the user writes to the group in another language.`,
        '- You have no tools and cannot see files, projects or anyone\'s work. Do not offer to do work and do not claim you did any.',
        '- Speak only for yourself. Do not write lines for other members and do not start your message with your name.',
        '- Messages arrive as "[Name] text". [User] is the person who owns the islands.'].join('\n');
}

// @Name picks members in the order they appear; a name is a character name (Opus) or an island name.
export function mentions(text:string,list:Pick<Member,'island'|'name'>[]){
    const names=list.flatMap(m=>[m.name,m.island.name].filter(Boolean).map(n=>({id:m.island.id,n:n.toLowerCase()}))).sort((a,b)=>b.n.length-a.n.length);
    const out:string[]=[],lower=text.toLowerCase();
    for(let i=lower.indexOf('@');i>=0;i=lower.indexOf('@',i+1)){
        const hit=names.find(({n})=>lower.startsWith(n,i+1)&&!/[a-z0-9_]/.test(lower[i+1+n.length]??''));
        if(hit&&!out.includes(hit.id))out.push(hit.id);
    }
    return out;
}
export const lastSpoke=(g:Pick<Group,'messages'>,island:string)=>g.messages.reduce((n,m)=>m.kind==='member'&&m.island===island?Math.max(n,m.seq):n,-1);
export type Step={island:string;notice?:'yawn'|'asleep';pct:number};
// With @: only those, in order; a sleepy one yawns first (zero tokens) and still replies, an exhausted one goes to sleep.
// Without @: one member, the longest silent that is not sleepy. One round per message; members never continue alone.
export function pickReplies(g:Pick<Group,'messages'>,text:string|null,list:Member[],status:(i:Island)=>ReturnType<typeof memberStatus>):{steps:Step[];none?:'allSleepy'|'noMembers'}{
    if(!list.length)return {steps:[],none:'noMembers'};
    const named=text?mentions(text,list):[];
    if(named.length)return {steps:named.map(id=>{const m=list.find(x=>x.island.id===id)!,s=status(m.island);return {island:id,pct:s.pct,...(s.asleep?{notice:'asleep' as const}:s.sleepy?{notice:'yawn' as const}:{})}})};
    const awake=list.map((m,n)=>({m,n,last:lastSpoke(g,m.island.id),s:status(m.island)})).filter(x=>!x.s.sleepy).sort((a,b)=>a.last-b.last||a.n-b.n);
    return awake.length?{steps:[{island:awake[0].m.island.id,pct:awake[0].s.pct}]}:{steps:[],none:'allSleepy'};
}

// Layer 1, the world: F2 announcements of the last 7 days (at most 20) and work counts by island name. No project
// names, task titles or content.
const gifts:Record<string,string>={tea:'some tea',riceBall:'a rice ball',carrot:'a carrot',flower:'a flower'};
const feats:Record<string,string>={firstAssignment:'the first assignment was completed',firstVerify:'a project check passed for the first time',firstRelay:'the first handoff between islands finished',nightOwl:'work finished between midnight and 5 a.m.',tenInADay:'ten assignments were done in one day',weekStreak:'seven days in a row with finished assignments',hundredTurns:'one hundred turns were completed'};
export interface WorldEvent{at:number;text:string;summary?:true}
export function worldEvents(o:{announcements:Announcement[];rows:Pick<TurnRow,'island'|'status'|'endedAt'>[];islands:Island[];now:number;lang:Lang}):WorldEvent[]{
    const from=o.now-worldDays*86400000,island=(id?:string)=>o.islands.find(i=>i.id===id)?.name;
    const events:WorldEvent[]=o.announcements.filter(a=>a.at>=from&&a.at<=o.now).sort((a,b)=>a.at-b.at).slice(-worldMax).map(a=>({at:a.at,text:a.kind==='gift'
        ?`The user gave ${characterName(o.lang,a.character)??a.character} ${gifts[a.item]??'a gift'}.`
        :`Achievement: ${feats[a.achievement]??a.achievement}${island(a.island)?` (island ${island(a.island)})`:''}.`}));
    const counts=new Map<string,number>();
    for(const r of o.rows)if(r.status==='completed'&&r.endedAt!=null&&r.endedAt>=from&&r.endedAt<=o.now){const n=island(r.island);if(n)counts.set(n,(counts.get(n)??0)+1)}
    // The weekly counts are a summary, sent only when a session starts.
    if(counts.size)events.push({at:o.now,summary:true,text:'Work in the last 7 days (counts only): '+[...counts].map(([n,c])=>`${n} finished ${c} turns`).join(', ')+'.'});
    return events;
}

// Keeps the newest lines that fit; a single overlong line is cut at the end.
export function fit(lines:string[],cap:number){
    const out:string[]=[];let size=0;
    for(let i=lines.length-1;i>=0;i--){const l=lines[i];if(size+l.length+1>cap){if(!out.length)out.push(l.slice(0,cap));break}out.unshift(l);size+=l.length+1}
    return out;
}
const said=(m:ChatMessage):m is Extract<ChatMessage,{kind:'user'|'member'}>=>m.kind==='user'||m.kind==='member';
export function line(m:ChatMessage,me:string,nameOf:(character:string,island:string)=>string,pinned=false){
    if(!said(m))return '';
    const who=m.kind==='user'?'User':nameOf(m.character,m.island)+(m.island===me?' (you)':'');
    return `[${who}] ${m.text.replace(/\s*\r?\n\s*/g,' ')}${pinned?' (pinned)':''}`;
}
export const pinKey=(g:Pick<Group,'pins'>)=>[...g.pins].sort().join(',');
// Assembly order: persona (system prompt) -> world events -> pins and recent messages -> new since this member spoke.
// A fresh session gets every layer; a resumed one only what is new to it. Each layer has its own character cap.
export function turnPrompt(o:{g:Group;me:Member;fresh:boolean;world:WorldEvent[];chatter?:boolean;nameOf:(character:string,island:string)=>string}){
    const {g,me,fresh}=o,s=g.sessions[me.island.id],seen=fresh?-1:s?.seen??-1,talk=g.messages.filter(said);
    const window=talk.slice(-recentCount),cut=window[0]?.seq??Infinity;
    const isNew=(m:ChatMessage)=>m.seq>seen&&!(m.kind==='member'&&m.island===me.island.id&&!fresh);
    const ownLast=lastSpoke(g,me.island.id);
    // In a fresh session, what came after this member's own last line is "new"; the rest of the window is "earlier".
    const fresher=(m:ChatMessage)=>fresh?m.seq>ownLast:isNew(m);
    const world=o.world.filter(e=>fresh||!e.summary&&e.at>(s?.worldAt??-Infinity)).map(e=>'- '+e.text);
    const pins=g.pins.map(id=>g.messages.find(m=>m.id===id)).filter((m):m is ChatMessage=>!!m&&said(m)&&(!fresh||m.seq<cut)).map(m=>line(m,me.island.id,o.nameOf));
    const sendPins=fresh||s?.pinKey!==pinKey(g);
    const earlier=fresh?window.filter(m=>!fresher(m)).map(m=>line(m,me.island.id,o.nameOf,g.pins.includes(m.id))):[];
    const news=(fresh?window:talk).filter(fresher).map(m=>line(m,me.island.id,o.nameOf,g.pins.includes(m.id)));
    const parts=[`# Group chat: ${g.title}`];
    if(world.length)parts.push(fresh?'## World events (last 7 days)':'## New world events',...fit(world,caps.world));
    if(sendPins&&pins.length)parts.push('## Pinned messages',...fit(pins,caps.pins));
    if(earlier.length)parts.push('## Earlier in this group',...fit(earlier,caps.earlier));
    if(news.length)parts.push('## New since you last spoke',...fit(news,caps.fresh));
    parts.push('---',o.chatter?`Nobody asked you anything yet. As ${me.name}, start a light, friendly topic for the group, based on the world events or the group's topic.`:`Reply now as ${me.name} with one short group chat message.`);
    return {text:parts.join('\n'),seen:talk.at(-1)?.seq??-1,worldAt:o.world.reduce((n,e)=>e.summary?n:Math.max(n,e.at),fresh?0:s?.worldAt??0)};
}
export const usageTotal=(u:ChatUsage)=>u.input+u.cacheRead+u.cacheWrite+u.output;
export const needsRestart=(s?:MemberSession)=>!s?.session||s.turns>=restartAfter.turns||s.chars>=restartAfter.chars;

// Share as PNG: paths and project names are masked by default. Project paths first, then any absolute path, then names.
// A path runs until whitespace, a quote or bracket, or full-width punctuation (comma, period, enumeration comma, paren);
// a trailing ASCII full stop, comma or the like stays outside it.
const stop='\\s"\'<>|\\uff0c\\u3002\\u3001\\uff09)',rest=`[^${stop}]*?(?=[.,;:!?]*(?:[${stop}]|$))`;
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function maskShare(text:string,o:{projects:{name:string;path:string}[];path:string;project:string}){
    let v=text;
    for(const p of o.projects)if(p.path)for(const form of new Set([p.path,p.path.replace(/\\/g,'/'),p.path.replace(/\//g,'\\')]))v=v.replace(new RegExp(escape(form)+'(?:[\\\\/]'+rest+')?','gi'),o.path);
    v=v.replace(new RegExp('(?<![\\w\\\\/])(?:[A-Za-z]:[\\\\/]|\\\\\\\\[^\\s\\\\/]+[\\\\/]|~[\\\\/]|/(?=[\\w.-]+/))'+rest,'g'),o.path);
    const names=[...new Set(o.projects.flatMap(p=>[p.name,p.path.split(/[\\/]/).filter(Boolean).pop()??'']).filter(n=>n.trim().length>=2))].sort((a,b)=>b.length-a.length);
    for(const n of names)v=v.replace(new RegExp(/^[\x20-\x7e]+$/.test(n)?`(?<![\\w-])${escape(n)}(?![\\w-])`:escape(n),'gi'),o.project);
    return v;
}

// Reads whatever group-chat.json holds and keeps only well-formed records.
const record=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length<=max&&!v.includes('\0');
const count=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>=0;
const usage=(u:any):ChatUsage=>({input:count(u?.input)?u.input:0,cacheRead:count(u?.cacheRead)?u.cacheRead:0,cacheWrite:count(u?.cacheWrite)?u.cacheWrite:0,output:count(u?.output)?u.output:0});
const notices:NoticeKind[]=['yawn','asleep','failed','allSleepy','noMembers'];
function cleanMessage(m:unknown):ChatMessage|undefined{
    if(!record(m)||!str(m.id,80)||!m.id||!count(m.seq)||!count(m.at))return;
    const base={id:m.id,seq:m.seq,at:m.at};
    if(m.kind==='user'&&str(m.text,textMax))return {...base,kind:'user',text:m.text};
    if(m.kind==='member'&&str(m.island,80)&&str(m.character,40)&&str(m.text,textMax*4))return {...base,kind:'member',island:m.island,character:m.character,text:m.text,usage:usage(m.usage)};
    if(m.kind==='notice'&&notices.includes(m.notice))return {...base,kind:'notice',notice:m.notice,...(str(m.island,80)?{island:m.island}:{}),...(str(m.character,40)?{character:m.character}:{}),...(count(m.pct)?{pct:m.pct}:{}),...(str(m.detail,400)?{detail:m.detail}:{})};
}
export function cleanGroups(v:unknown):GroupChatData{
    if(!record(v))return emptyGroups();
    const pct=Number.isInteger(v.sleepyPct)&&v.sleepyPct>=1&&v.sleepyPct<=100?v.sleepyPct:sleepyDefault;
    const personas=Object.fromEntries(Object.entries(record(v.personas)?v.personas:{}).filter((e):e is [string,string]=>str(e[0],40)&&str(e[1],caps.persona)&&!!e[1].trim()));
    const groups=(Array.isArray(v.groups)?v.groups:[]).filter(record).filter(g=>str(g.id,80)&&g.id&&str(g.title,titleMax)&&count(g.createdAt)).slice(0,groupCap).map(g=>{
        const messages=(Array.isArray(g.messages)?g.messages:[]).map(cleanMessage).filter((m:ChatMessage|undefined):m is ChatMessage=>!!m).slice(-messageCap);
        const sessions=Object.fromEntries(Object.entries(record(g.sessions)?g.sessions:{}).filter(([k,s])=>str(k,80)&&record(s)).map(([k,s]:[string,any])=>[k,{...(str(s.session,200)&&s.session?{session:s.session}:{}),turns:count(s.turns)?s.turns:0,chars:count(s.chars)?s.chars:0,seen:Number.isSafeInteger(s.seen)?s.seen:-1,...(str(s.pinKey,20000)?{pinKey:s.pinKey}:{}),...(count(s.worldAt)?{worldAt:s.worldAt}:{})}]));
        const seq=Math.max(count(g.seq)?g.seq:0,...messages.map((m:ChatMessage)=>m.seq+1));
        return {id:g.id,title:g.title,createdAt:g.createdAt,seq,pins:(Array.isArray(g.pins)?g.pins:[]).filter((p:unknown)=>typeof p==='string'&&messages.some((m:ChatMessage)=>m.id===p)),messages,sessions} as Group;
    });
    return {noticeSeen:v.noticeSeen===true,sleepyPct:pct,personas,groups};
}
