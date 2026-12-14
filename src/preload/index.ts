import { contextBridge, ipcRenderer } from 'electron';
import type { Api, Update } from '../shared/types';
const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke('coop:' + name, ...args);
const api: Api = {
    platform: process.platform,
    verify: t => call('verify', t),
    projectVerify: (p, v) => call('projectVerify', p, v),
    refreshModels: (id, force) => call('refreshModels', id, force),
    steer: (t, u, v) => call('steer', t, u, v),
    workAction: (t, id, a) => call('workAction', t, id, a),
    workProcesses: t => call('workProcesses', t),
    copyAgentCommand: id => call('copyAgentCommand', id),
    islandExecutable: id => call('islandExecutable', id),
    copyDshWeb: () => call('copyDshWeb'),
    agentCatalog: () => call('agentCatalog'),
    endpoint: p => call('endpoint', p),
    revealEndpoint: id => call('revealEndpoint', id),
    agentLink: url => call('agentLink', url),
    receipt: (id, a) => call('receipt', id, a),
    reveal: (t, p) => call('reveal', t, p),
    floatOpen: t => call('floatOpen', t),
    floatHit: b => call('floatHit', b),
    floatDrag: b => call('floatDrag', b),
    allowCommands: (t, r) => call('allowCommands', t, r),
    stopAllowing: (t, a) => call('stopAllowing', t, a),
    stopWorkerCommands: t => call('stopWorkerCommands', t),
    worktree: {
        available: p => call('worktree.available', p),
        diff: (t, a) => call('worktree.diff', t, a),
        apply: (t, a) => call('worktree.apply', t, a),
        undo: (t, a) => call('worktree.undo', t, a),
        remove: (t, a, d) => call('worktree.remove', t, a, d),
    },
    projectView: {
        list: t => call('files.list', t),
        read: (t, p) => call('files.read', t, p),
        changes: t => call('files.changes', t),
        sides: (t, u, p) => call('files.sides', t, u, p),
    },
    checkpoints: {
        diff: (a, b) => call('checkpoints.diff', a, b),
        patch: (a, b, c) => call('checkpoints.patch', a, b, c),
        plan: (a, b, c) => call('checkpoints.plan', a, b, c),
        restore: (a, b, c, d) => call('checkpoints.restore', a, b, c, d),
        storage: () => call('checkpoints.storage'),
        clear: a => call('checkpoints.clear', a),
        prune: (a, b) => call('checkpoints.prune', a, b),
    },
    storage: {
        info: () => call('storage.info'),
        move: () => call('storage.move'),
        cancelMove: () => call('storage.cancelMove'),
        restart: () => call('storage.restart'),
        removeOld: () => call('storage.removeOld'),
        forgetOld: () => call('storage.forgetOld'),
        dismissFailure: () => call('storage.dismissFailure'),
        clearCache: () => call('storage.clearCache'),
        reveal: () => call('storage.reveal'),
    },
    journal: {
        read: () => call('journal.read'),
        write: (d, t) => call('journal.write', d, t),
        export: () => call('journal.export'),
    },
    life: { read: () => call('life.read'), buy: (i, t) => call('life.buy', i, t) },
    group: {
        read: () => call('group.read'),
        create: t => call('group.create', t),
        rename: (i, t) => call('group.rename', i, t),
        remove: i => call('group.remove', i),
        send: (i, t) => call('group.send', i, t),
        chatter: i => call('group.chatter', i),
        stop: i => call('group.stop', i),
        pin: (i, m, p) => call('group.pin', i, m, p),
        seen: () => call('group.seen'),
        config: v => call('group.config', v),
        savePng: (d, t) => call('group.savePng', d, t),
        watch: fn => {
            const h = (_: unknown, v: Parameters<typeof fn>[0]) => fn(v);
            ipcRenderer.on('coop:group', h);
            return () => {
                ipcRenderer.removeListener('coop:group', h);
            };
        },
    },
    continueBudget: (i, c) => call('continueBudget', i, c),
    quota: (i, a) => call('quota', i, a),
    relayDraft: t => call('relayDraft', t),
    relay: (t, i, m, o) => call('relay', t, i, m, o),
    resume: (t, o) => call('resume', t, o),
    answer: (t, r, a) => call('answer', t, r, a),
    inbox: (id, a) => call('inbox', id, a),
    viewing: t => call('viewing', t),
    shortcut: a => call('shortcut', a),
    task: c => call('task', c),
    files: (t, a) => call('files', t, a),
    snapshot: () => call('snapshot'),
    project: () => call('project'),
    create: (p, i, options) => call('create', p, i, options),
    archive: (t, b) => call('archive', t, b),
    remove: t => call('remove', t),
    removeProject: p => call('removeProject', p),
    shellInfo: () => call('shellInfo'),
    projectExtra: (p, f) => call('projectExtra', p, f),
    taskNextPlan: t => call('taskNextPlan', t),
    pickFolder: () => call('pickFolder'),
    rename: (t, s) => call('rename', t, s),
    send: (t, s, o) => call('send', t, s, o),
    stop: t => call('stop', t),
    stopTurn: (t, turn) => call('stopTurn', t, turn),
    decide: (t, r, d) => call('decide', t, r, d),
    settings: s => call('settings', s),
    detect: i => call('detect', i),
    watch: fn => {
        const handler = (_: unknown, u: Update) => fn(u);
        ipcRenderer.on('coop:update', handler);
        return () => {
            ipcRenderer.removeListener('coop:update', handler);
        };
    },
};
contextBridge.exposeInMainWorld('coop', api);
