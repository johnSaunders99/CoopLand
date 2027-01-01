import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, Store, validOptions } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { command, locate } from '../../src/main/providers/wire';
import { probeAgent } from '../../src/main/agent-catalog';
import { runAcpChat } from '../../src/main/chat-cli';
import { agentFor, allowedAgentLink, snapshotCapabilities } from '../../src/shared/agents';
import { catalogIsland, islandPreset } from '../../src/shared/modes';
import type { Island } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
});

const agent = agentFor('qoder')!;
test('Qoder is independent and opt-in; instructions are not launch arguments or account evidence', async () => {
    expect(agent).toMatchObject({
        kind: 'acp',
        bin: 'qoder',
        args: ['--acp'],
        character: '',
        loginCommand: 'qoder login',
    });
    expect(agent.command).toBeUndefined();
    expect(allowedAgentLink(agent.source)).toBe(true);
    expect(allowedAgentLink(agent.install)).toBe(true);
    expect(agentFor('qwen')).toMatchObject({ bin: 'qwen', args: ['--acp'] });
    expect(agentFor('custom-acp')).toMatchObject({ bin: '', args: [] });
    const endpoint = vi.fn();
    const row = await catalogIsland(agent, 'en', undefined, endpoint);
    const i = { ...defaults().islands[0], ...row };
    expect(i).toMatchObject({ preset: 'qoder', model: '', effort: '', exe: '', args: ['--acp'], home: '' });
    expect(i.defaultMode).toBeUndefined();
    expect(i.defaultPermission).toBeUndefined();
    expect(endpoint).not.toHaveBeenCalled();
    expect(islandPreset({ ...i, preset: undefined, exe: 'qoder.cmd' })).toBe('custom-acp');
    vi.stubEnv('PATH', '');
    expect(locate({ ...i, exe: path.resolve('.cache/test/absent-qoder.exe') })).toBeNull();
    expect(await probeAgent(agent, null, vi.fn())).toEqual({ state: 'missing' });
    expect(() =>
        validOptions({ permission: 'ask', model: '', effort: 'xhigh' }, 'acp', 'qoder', []),
    ).toThrow();
    expect(() =>
        validOptions({ permission: 'ask', model: '', effort: '', fast: true }, 'acp', 'qoder', []),
    ).toThrow();
});

// Synthetic ACP peer, not a claim about any Qoder release. Only the recognized
// npm shim below can start it; process.argv, JSONL order and permission replies
// are checked on the child side of the real transport.
const peer = String.raw`
const fs=require('node:fs'),path=require('node:path');
const record = value => fs.appendFileSync(path.join(__dirname,'calls.jsonl'),JSON.stringify(value)+'\n');
record({argv:process.argv.slice(2)});
if(process.argv.length!==3 || process.argv[2]!=='--acp')process.exit(2);
const mode=process.env.FIXTURE_QODER;
const send = m => console.log(JSON.stringify({jsonrpc:'2.0',...m}));
let model='basic',level='low',pending,seq=0,sid='session';
const menu = () => ({configOptions:[
 {id:'route',category:'model',currentValue:model,options:['basic','think'].map(value=>({value}))},
 ...(model==='think'?[{id:'depth',category:'thought_level',currentValue:level,options:[{value:'low'},{value:'high'}]}]:[])
]});
const notify=(sessionId,update)=>send({method:'session/update',params:{sessionId,update}});
const done=id=>{
 notify(sid,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok'}});
 send({id,result:{stopReason:'end_turn'}});
};
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params:p,result}=JSON.parse(line);
 record({method,id,value:p?.value,session:p?.sessionId,permission:result?.outcome?.optionId});
 if(id==='permission'){done(pending);return}
 if(method==='initialize'){
   if(mode==='offline')process.exit(3);
   if(mode==='auth')return send({id,error:{code:-32000,message:'authentication required'}});
   return send({id,result:{protocolVersion:mode==='version'?2:1,agentCapabilities:{sessionCapabilities:{resume:{},close:{}}}}});
 }
 if(method==='session/new' && seq++)sid='session-'+seq;
 if(method==='session/new'||method==='session/resume')
    return send({id,result:{sessionId:sid,...menu()}});
 if(method==='session/set_config_option'){
    if(p.configId==='route')model=p.value;
    else level=p.value;
    if(mode==='missing-readback')return send({id,result:{}});
    const answer=menu();
    send({id,result:{}});
    notify('other',{sessionUpdate:'config_option_update',configOptions:[]});
    return setTimeout(()=>notify(sid,{sessionUpdate:'config_option_update',...answer}),15);
 }
 if(method==='session/prompt'){
    if(mode!=='permission')return done(id);
    pending=id;
    return send({id:'permission',method:'session/request_permission',params:{sessionId:sid,
      toolCall:{toolCallId:'test',kind:'execute',title:'fixture'},options:[
        {kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'deny'}]}});
 }
 if(method==='session/close')return send({id,result:{}});
});
`;
function setup(mode = 'normal') {
    const root = tempDir(path.resolve('.cache/test/qoder space -'));
    const exe = path.join(root, 'qoder.cmd');
    fs.writeFileSync(
        exe,
        fs.readFileSync('test/fakes/fake-acp.cmd', 'utf8').replace('fake-acp.mjs', 'fixture.cjs'),
    );
    fs.writeFileSync(path.join(root, 'fixture.cjs'), peer);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('FIXTURE_QODER', mode);
    vi.stubEnv('PATH', [root, path.dirname(process.execPath)].join(path.delimiter));
    vi.stubEnv('COOPLAND_FAKE', '0');
    const db = new Store(root);
    const i: Island = {
        ...db.settings.islands[0],
        provider: 'acp',
        preset: agent.id,
        args: [...agent.args],
        exe,
        home: '',
        name: 'Fixture',
    };
    db.settings.checkpoints.enabled = false;
    db.settings.islands = [i];
    db.configure(db.settings);
    const s = (service = new Service(db, () => {}));
    const calls = () =>
        fs
            .readFileSync(path.join(root, 'calls.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map(l => JSON.parse(l));
    return { root, exe, i, s, calls };
}
const win = test.skipIf(process.platform !== 'win32');
win(
    'Windows PATH and explicit shim with spaces, isolated discovery, switch, restart and session resume',
    async () => {
        const { root, exe, i, s, calls } = setup();
        expect(locate({ ...i, exe: '' })).toBe(exe);
        expect(command(i, i.args)).toMatchObject({
            exe: process.execPath,
            args: [path.join(fs.realpathSync(root), 'fixture.cjs'), '--acp'],
        });
        await s.refreshModels(i.id, true);
        expect(s.models[i.id].map(m => [m.model, m.efforts])).toEqual([
            ['basic', []],
            ['think', ['low', 'high']],
        ]);
        expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(0);
        expect(snapshotCapabilities(s, i, 'basic').capabilities.effort?.state).toBe('unknown');
        const options = { model: 'think', effort: 'high', permission: 'ask' as const };
        const key = s.create(s.project(root), i.id, options);
        const run = async (current: Service) => {
            const turn = current.send(key, 'test', options);
            await vi.waitFor(() => expect(current.active.has(key)).toBe(false), { timeout: 5000 });
            const events = current.db.logs[key].filter(e => e.turnId === turn);
            expect(events.find(e => e.kind === 'turn.ended')?.data.status).toBe('completed');
            expect(events.find(e => e.kind === 'model')?.data).toMatchObject({
                name: 'think',
                effort: 'high',
            });
        };
        await run(s);
        s.close();
        const next = (service = new Service(new Store(root), () => {}));
        expect(next.acp[i.id].cached).toBe(true);
        expect(snapshotCapabilities(next, i, 'think').efforts).toEqual(['low', 'high']);
        await run(next);
        const log = calls();
        expect(log.filter(c => c.argv).map(c => c.argv)).toEqual([['--acp'], ['--acp'], ['--acp']]);
        expect(log.filter(c => c.method === 'session/resume')).toMatchObject([{ session: 'session' }]);
        expect(log.filter(c => c.method === 'session/set_config_option').map(c => c.value)).toEqual([
            'think',
            'basic',
            'think',
            'high',
            'think',
            'high',
        ]);
        expect(log.filter(c => c.method === 'session/prompt')).toHaveLength(2);
    },
);
for (const mode of ['offline', 'auth', 'version']) {
    win('Qoder fails closed before the first prompt: ' + mode, async () => {
        const { root, s, i, calls } = setup(mode);
        await s.refreshModels(i.id, true);
        expect(s.modelStatus[i.id].failed).toBe(true);
        expect(s.models[i.id]).toBeUndefined();
        const key = s.create(s.project(root), i.id);
        s.send(key, 'test', s.thread(key).options);
        await vi.waitFor(() => expect(s.active.has(key)).toBe(false), { timeout: 5000 });
        const events = s.db.logs[key];
        expect(events.find(e => e.kind === 'turn.ended')?.data.status).toBe('failed');
        if (mode === 'auth')
            expect(events.find(e => e.kind === 'error')?.data).toMatchObject({
                category: 'auth',
                messageMsg: { code: 'agents.acpLogin', args: { name: 'qoder login' } },
            });
        expect(
            calls()
                .filter(c => c.method)
                .map(c => c.method),
        ).toEqual(['initialize', 'initialize']);
    });
}
win('Qoder ask and local Turbo are separate; group refuses permission after delayed readbacks', async () => {
    const { root, s, i, calls } = setup('permission');
    const project = s.project(root);
    for (const permission of ['full', 'ask'] as const) {
        const o = { permission, model: '', effort: '' };
        const key = s.create(project, i.id, o);
        s.send(key, 'test', o);
        if (permission === 'ask') {
            await vi.waitFor(() => expect(s.active.get(key)?.approvals.size).toBe(1), { timeout: 5000 });
            s.decide(key, 'permission', 'deny');
        }
        await vi.waitFor(() => expect(s.active.has(key)).toBe(false), { timeout: 5000 });
        expect(s.db.logs[key].some(e => e.kind === 'permission.auto')).toBe(permission === 'full');
    }
    const result = await runAcpChat(i, { system: 'text', model: 'think', effort: 'high' }, root, 'test', {
        group: { check: () => undefined, model: 'think' },
        timeoutMs: 4000,
    });
    expect(result.error).toMatch(/^tool:/);
    expect(result.selection).toEqual({ name: 'think', effort: 'high' });
    await vi.waitFor(() =>
        expect(calls().flatMap(c => c.permission ?? [])).toEqual(['once', 'deny', 'deny']),
    );
    expect(calls().some(c => c.method === 'session/set_mode')).toBe(false);
});

win('a modern acknowledgement without a matching selector cannot send the group prompt', async () => {
    const { root, i, calls } = setup('missing-readback');
    const guard = vi.fn();
    const result = await runAcpChat(i, { system: 'text', model: 'think', effort: 'high' }, root, 'test', {
        group: { check: guard, model: 'think' },
        timeoutMs: 4000,
    });
    expect(result.choiceFailure?.code).toBe('provider.acpModel');
    expect(result.selection).toBeUndefined();
    expect(guard).not.toHaveBeenCalled();
    expect(
        calls()
            .filter(c => c.method)
            .map(c => c.method),
    ).toEqual(['initialize', 'session/new', 'session/set_config_option']);
});
