import { contextBridge, ipcRenderer } from 'electron';
import type { Api, Update } from '../shared/types';
const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke('coop:' + name, ...args);
const api: Api = {receipt:(id,a)=>call('receipt',id,a),reveal:(t,p)=>call('reveal',t,p),floatOpen:t=>call('floatOpen',t),floatHit:b=>call('floatHit',b),floatDrag:b=>call('floatDrag',b),checkpoints:{diff:(a,b)=>call('checkpoints.diff',a,b),patch:(a,b,c)=>call('checkpoints.patch',a,b,c),plan:(a,b,c)=>call('checkpoints.plan',a,b,c),restore:(a,b,c,d)=>call('checkpoints.restore',a,b,c,d),storage:()=>call('checkpoints.storage'),clear:(a)=>call('checkpoints.clear',a)},continueBudget:(i,c)=>call('continueBudget',i,c),quota:(i,a)=>call('quota',i,a),relayDraft:t=>call('relayDraft',t),relay:(t,i,m,o)=>call('relay',t,i,m,o),resume:(t,o)=>call('resume',t,o),answer:(t,r,a)=>call('answer',t,r,a),inbox:(id,a)=>call('inbox',id,a),viewing:t=>call('viewing',t),shortcut:a=>call('shortcut',a), task:c=>call('task',c), files:(t,a)=>call('files',t,a), snapshot: () => call('snapshot'), project: () => call('project'), create: (p, i) => call('create', p, i), rename: (t, s) => call('rename', t, s), send: (t, s, o) => call('send', t, s, o), stop: t => call('stop', t), decide: (t, r, d) => call('decide', t, r, d), settings: s => call('settings', s), detect: i => call('detect', i), watch: fn => {
        const handler = (_: unknown, u: Update) => fn(u);
        ipcRenderer.on('coop:update', handler);
        return () => { ipcRenderer.removeListener('coop:update', handler); };
    } };
contextBridge.exposeInMainWorld('coop', api);
