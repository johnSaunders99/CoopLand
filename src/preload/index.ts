import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Api, Update } from '../shared/types';
// Apply the saved appearance before the deferred renderer starts. Float windows do not get this hint.
const appearance = process.argv.find(a => a.startsWith('--coopland-ui='))?.split('=')[1];
if (appearance) {
    const [language, theme] = appearance.split(':');
    document.addEventListener(
        'readystatechange',
        () => {
            document.documentElement.dataset.startLanguage = language;
            document.documentElement.dataset.theme = theme;
        },
        { once: true },
    );
}
const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke('coop:' + name, ...args);
// One listener per main document, independent of React and its snapshot retries.
// A reply verifies the event loop and root, not that the GPU presented a frame.
if (appearance) {
    ipcRenderer.on('coop:window-probe', (_, serial: number) => {
        const present = !!document.getElementById('root')?.firstElementChild;
        void call('windowStage', present ? 'present' : 'empty', serial).catch(() => {});
    });
}
const api: Api = {
    ...(appearance && {
        taskAuthority: (command: import('../shared/tasks').PanelCommand) => call('taskAuthority', command),
        windowStage: stage => call('windowStage', stage, 0),
        bootSnapshot: () => call('bootSnapshot'),
    }),
    platform: process.platform,
    // Only files explicitly picked, pasted or dropped have a disk path. Never accept arbitrary strings here.
    attachmentPath: file => webUtils.getPathForFile(file),
    verify: t => call('verify', t),
    projectVerify: (p, v) => call('projectVerify', p, v),
    refreshThreadModels: (thread, model) => call('refreshThreadModels', thread, model),
    refreshModels: (id, force) => call('refreshModels', id, force),
    refreshRouteModels: (id, model) => call('refreshRouteModels', id, model),
    steer: (t, u, text, replyTo) => call('steer', t, u, replyTo === undefined ? text : { text, replyTo }),
    workAction: (t, id, a) => call('workAction', t, id, a),
    workProcesses: t => call('workProcesses', t),
    copyAgentCommand: id => call('copyAgentCommand', id),
    islandExecutable: id => call('islandExecutable', id),
    proxySource: mode => call('proxySource', mode),
    copyDshWeb: () => call('copyDshWeb'),
    agentCatalog: () => call('agentCatalog'),
    endpoint: p => call('endpoint', p),
    revealEndpoint: id => call('revealEndpoint', id),
    agentLink: url => call('agentLink', url),
    receipt: (id, a) => call('receipt', id, a),
    reveal: (t, p) => call('reveal', t, p),
    floatOpen: t => call('floatOpen', t),
    floatHit: b => call('floatHit', b),
    onFloatPoint: fn => {
        const point = (_: unknown, value: { x: number; y: number } | null) => fn(value);
        ipcRenderer.on('coop:float-point', point);
        return () => {
            ipcRenderer.removeListener('coop:float-point', point);
        };
    },
    floatDrag: b => call('floatDrag', b),
    allowCommands: (t, r) => call('allowCommands', t, r),
    acpCommands: (t, ticket) => call('acpCommands', t, ticket),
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
        image: (t, p) => call('files.image', t, p),
        action: (t, p, a) => call('files.action', t, p, a),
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
    town: {
        read: () => call('town.read'),
        festivals: settings => call('town.festivals', settings),
        place: (id, slot) => call('town.place', id, slot),
        remember: event => call('town.remember', event),
    },
    tea: {
        read: () => call('tea.read'),
        preview: draft => call('tea.preview', draft),
        start: confirm => call('tea.start', confirm),
        stop: id => call('tea.stop', id),
        on: fn => {
            const h = (_: unknown, round: Parameters<typeof fn>[0]) => fn(round);
            ipcRenderer.on('coop:tea', h);
            return () => {
                ipcRenderer.removeListener('coop:tea', h);
            };
        },
    },
    group: {
        read: () => call('group.read'),
        create: t => call('group.create', t),
        rename: (i, t) => call('group.rename', i, t),
        remove: i => call('group.remove', i),
        send: (i, t, files) => call('group.send', i, t, files),
        images: (i, m) => call('group.images', i, m),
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
    previewRecovery: request => call('previewRecovery', request),
    confirmRecovery: request => call('confirmRecovery', request),
    taskSummary: request => call('taskSummary', request),
    cancelTaskSummary: request => call('cancelTaskSummary', request),
    council: c => call('council', c),
    files: (t, a) => call('files', t, a),
    roundProducts: t => call('roundProducts', t),
    revealProduct: (t, key) => call('revealProduct', t, key),
    snapshot: () => call('snapshot'),
    project: () => call('project'),
    create: (p, i, options) => call('create', p, i, options),
    external: {
        open: (ticket, project, island) => call('external.open', ticket, project, island),
        more: ticket => call('external.more', ticket),
        identify: (ticket, session) => call('external.identify', ticket, session),
        view: (ticket, session) => call('external.view', ticket, session),
        attach: (ticket, choice) => call('external.attach', ticket, choice),
        handoff: (project, source, destination) => call('external.handoff', project, source, destination),
        cancel: ticket => call('external.cancel', ticket),
    },
    archive: (t, b) => call('archive', t, b),
    setThreadInSidebar: (t, b) => call('setThreadInSidebar', t, b),
    remove: t => call('remove', t),
    removeProject: p => call('removeProject', p),
    openProjectFolder: p => call('openProjectFolder', p),
    shellInfo: () => call('shellInfo'),
    projectExtra: (p, f) => call('projectExtra', p, f),
    taskNextPlan: t => call('taskNextPlan', t),
    pickFolder: () => call('pickFolder'),
    rename: (t, s) => call('rename', t, s),
    sendDraft: (t, s, o, images, token) => call('sendDraft', t, s, o, images, token),
    send: (t, s, o, images) => (images ? call('sendImages', t, s, o, images) : call('send', t, s, o)),
    chatImages: (t, u) => call('chatImages', t, u),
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
