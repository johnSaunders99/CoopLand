import { floatSnapshot, packSnapshot } from '../shared/log-memory';
import { agentFor, allowedAgentLink, installCommand } from '../shared/agents';
import { loadShellPath, mergePath } from './providers/shell-path';
import { probeCatalog } from './agent-catalog';
import { createEndpoint, endpointFile } from './endpoints';
import { pickLanguage } from '../shared/i18n/system';
import { tr, setLanguage } from '../shared/i18n';
import { app, BrowserWindow, dialog, clipboard, ipcMain, powerMonitor, session, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { FloatWindow } from './float';
import { applyWindowTheme } from './window-theme';
import { WindowRecovery } from './window-recovery';
import { StreamPump } from './stream-pump';
import { threadFiles } from './relay';
import { ProjectView } from './project-view';
import { projectFileActions } from './project-file-actions';
import { readImages } from './chat-images';
import { openProjectFolder } from './project-folder';
import { allowedAction } from './float-rules';
import type { FloatTarget } from '../shared/types';
import { Store, check } from './store';
import { DesktopShell } from './desktop-shell';
import type { InboxItem, Options } from '../shared/types';
import { Service } from './service';
import { fake, locate } from './providers/wire';
import { proxySource } from './providers/system-proxy';
import { validProxyMode } from '../shared/cli-proxy';
import { workCounts } from '../shared/work';
import { byteSize } from '../shared/bytes';
import type { StorageInfo } from '../shared/types';
import {
    cancelMove,
    completeMove,
    currentFolder,
    dismissFailure,
    folderSize,
    forgetOld,
    locationFile,
    planMove,
    readLocation,
    removeOld,
    usage,
} from './data-folder';
import { buyLife, lifeState } from './life';
import { readTown, placeTown, rememberTown, setTownFestivals } from './town';
import { TeaRoom } from './tea';
import { exportJournal, readJournal, writeJournal } from './journal';
import { GroupChat, pngBytes, pngName } from './group-chat';
import { shellInfo } from './shell-info';

import appIcon from '../../build/icon.png?asset';
// COOPLAND_DATA fixes the data folder (tests, trials). Otherwise the default folder's location.json may point
// elsewhere; a pointed folder that is gone is reported and never recreated empty.
const home = path.join(app.getPath('appData'), 'CoopLand'),
    fixed = !!process.env.COOPLAND_DATA;
if (fake() && !fixed) throw Error(tr('app.simulationRequiresAnIsolatedFolder'));
const start = fixed
    ? ({ root: path.resolve(process.env.COOPLAND_DATA!) } as { root: string; missing?: string })
    : currentFolder(home);
let root = start.root;
const usePaths = () => {
    for (const dir of [root, path.join(root, 'session'), path.join(root, 'crashes')])
        fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', root);
    app.setPath('sessionData', path.join(root, 'session'));
    app.setPath('crashDumps', path.join(root, 'crashes'));
};
// The lock is taken on the folder that holds the data now, so a pending copy never runs beside another instance.
let locked = false;
if (!start.missing) {
    usePaths();
    locked = app.requestSingleInstanceLock();
    if (locked && !fixed) {
        const moved = completeMove(home);
        if (moved.root !== root) {
            app.releaseSingleInstanceLock();
            root = moved.root;
            usePaths();
            locked = app.requestSingleInstanceLock();
        }
    }
}
if (process.platform === 'win32') app.setAppUserModelId('CoopLand');
const mac = process.platform === 'darwin';
const dev = !app.isPackaged && process.env.NODE_ENV === 'development' && process.env.ELECTRON_RENDERER_URL;
const page = new URL(dev || pathToFileURL(path.join(__dirname, '../renderer/index.html')).href).href;
const preload = path.join(__dirname, '../preload/index.js');
let float: FloatWindow | undefined;
let recovery: WindowRecovery | undefined;
let updates: StreamPump | undefined;
let win: BrowserWindow | null = null,
    svc: Service,
    desktop: DesktopShell | undefined;
const focused = () =>
    !(fake() && process.env.COOPLAND_NOTIFY_UNFOCUSED === '1') &&
    !!recovery?.usable &&
    !!win?.isVisible() &&
    !win.isMinimized() &&
    win.isFocused();
if (start.missing) {
    try {
        setLanguage(pickLanguage(app.getPreferredSystemLanguages()));
    } catch {
        /* keep the default language */
    }
    dialog.showErrorBox(
        tr('storage.missingTitle'),
        tr('storage.missingBody', { path: start.missing, file: locationFile(home) }),
    );
    app.exit(1);
} else if (!locked) {
    app.quit();
} else {
    const lifetime = new AbortController();
    let pendingShow = false;
    const activate = () => {
        if (lifetime.signal.aborted) return;
        if (!desktop) pendingShow = true;
        else if (win && !win.isDestroyed()) desktop.show();
    };
    app.on('web-contents-created', (_e, contents) =>
        contents.session.on('will-download', e => e.preventDefault()),
    );
    app.on('second-instance', activate);
    app.whenReady()
        .then(async () => {
            setLanguage(pickLanguage(app.getPreferredSystemLanguages()));
            const early: InboxItem[] = [];
            if (mac && !fake()) {
                const extra = await loadShellPath();
                if (extra) process.env.PATH = mergePath(process.env.PATH ?? '', extra);
            }
            updates = new StreamPump(
                u => {
                    if (win && !win.isDestroyed()) {
                        recovery?.send('coop:update', u);
                        if ('index' in u) desktop?.update();
                    }
                    float?.update(u);
                },
                id => {
                    const viewing = svc?.monitor?.target;
                    return (
                        viewing?.type === 'thread' &&
                        viewing.id === id &&
                        !!win &&
                        !win.isDestroyed() &&
                        win.isVisible() &&
                        !win.isMinimized()
                    );
                },
            );
            const storeStart = performance.now();
            const db = await Store.open(root, () => app.getPreferredSystemLanguages(), lifetime.signal);
            if (lifetime.signal.aborted) return;
            const serviceStart = performance.now();
            svc = new Service(
                db,
                updates.push,
                focused,
                i => (desktop ? desktop.notices.add(i) : early.push(i)),
                () => (win && !win.isDestroyed() ? win.webContents.mainFrame : undefined),
            );
            const panel = svc.authority.attachPanel();
            svc.authority.resetPanel();
            const startup = {
                ...db.startup,
                storeMs: serviceStart - storeStart,
                serviceMs: performance.now() - serviceStart,
            };
            session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
            session.defaultSession.setPermissionCheckHandler(() => false);
            const backgroundColor = applyWindowTheme(svc.db.settings.appearance?.theme);
            // Simulation only: macOS shrinks windows to the screen, and CI screens are smaller than the sizes the tests set.
            const theme = db.settings.appearance?.theme ?? 'light';
            const mainWindow = new BrowserWindow({
                title: tr('brand.name'),
                show: false,
                width: 1240,
                height: 810,
                minWidth: 820,
                minHeight: 600,
                enableLargerThanScreen: fake(),
                backgroundColor,
                // Window and taskbar icon on Windows and Linux; the Mac app uses the bundle's icon.
                icon: appIcon,
                autoHideMenuBar: true,
                webPreferences: {
                    contextIsolation: true,
                    nodeIntegration: false,
                    sandbox: true,
                    preload,
                    additionalArguments: [`--coopland-ui=${db.settings.language}:${theme}`],
                },
            });
            win = mainWindow;
            recovery = new WindowRecovery(mainWindow, page, options =>
                dialog.showMessageBox(mainWindow, options),
            );
            desktop = new DesktopShell(svc, win, focused, () => float?.ignoring ?? true, recovery);
            powerMonitor.on('resume', () => void svc.limits.tick(Date.now()));
            early.filter(i => i.kind !== 'delivery').forEach(i => desktop!.notices.add(i));
            win.removeMenu();
            win.webContents.setWindowOpenHandler(({ url }) => {
                if (allowedAgentLink(url)) void shell.openExternal(url).catch(() => {});
                return { action: 'deny' };
            });
            win.webContents.on('will-navigate', (e, url) => {
                if (url !== page) e.preventDefault();
            });
            win.webContents.on('will-attach-webview', e => e.preventDefault());
            const resetDocument = () => {
                svc.external.reset();
                svc.authority.resetPanel();
            };
            win.webContents.on('did-start-loading', resetDocument);
            win.webContents.on('render-process-gone', resetDocument);
            win.webContents.on('destroyed', resetDocument);
            const showFile = (file: string) => {
                if (fake()) {
                    svc.revealed.push(file);
                    svc.revealed = svc.revealed.slice(-10);
                } else shell.showItemInFolder(file);
            };
            const storageInfo = async (): Promise<StorageInfo> => {
                const loc = fixed ? {} : (readLocation(home) as ReturnType<typeof readLocation>),
                    old = loc.moveFrom ? undefined : loc.previous;
                return {
                    root,
                    fixed,
                    ...(loc.moveFrom && loc.path ? { pending: loc.path } : {}),
                    ...(loc.failed ? { failed: loc.failed } : {}),
                    ...(old ? { previous: { path: old, bytes: await folderSize(old) } } : {}),
                    usage: await usage(root),
                };
            };
            const movable = () => check(!fixed, tr('storage.fixedByEnv'));
            // F1 群聊島: group-chat.json only. Replies reach the window on their own channel, never in the work snapshot.
            const chat = new GroupChat(root, {
                snapshot: () => svc.snapshot(),
                quota: (id, info) => svc.limits.update(id, 'claude-event', info),
                push: v => {
                    recovery?.send('coop:group', v);
                },
            });
            const tea = new TeaRoom(root, {
                snapshot: () => svc.index(),
                push: round => {
                    recovery?.send('coop:tea', round);
                },
            });
            app.on('before-quit', () => {
                tea.close();
                chat.close();
            });
            const view = new ProjectView(
                svc,
                projectFileActions(win!, shell, dialog, fake() ? showFile : undefined),
            );
            const storage = {
                'storage.info': [0, storageInfo],
                'storage.move': [
                    0,
                    async () => {
                        movable();
                        const r = await dialog.showOpenDialog(win!, {
                            title: tr('storage.pickFolder'),
                            properties: ['openDirectory', 'createDirectory'],
                        });
                        if (!r.canceled && r.filePaths[0]) planMove(home, root, r.filePaths[0]);
                        return storageInfo();
                    },
                ],
                'storage.cancelMove': [
                    0,
                    () => {
                        movable();
                        cancelMove(home);
                        return storageInfo();
                    },
                ],
                'storage.restart': [
                    0,
                    () => {
                        movable();
                        check(readLocation(home).moveFrom);
                        check(!svc.active.size && !workCounts(svc.work()).n, tr('storage.restartBusy'));
                        check(
                            !tea.read()?.seats.some(seat => seat.status === 'speaking'),
                            tr('storage.restartBusy'),
                        );
                        app.relaunch();
                        app.quit();
                    },
                ],
                'storage.removeOld': [
                    0,
                    async () => {
                        movable();
                        const old = readLocation(home).previous;
                        if (
                            old &&
                            (
                                await dialog.showMessageBox(win!, {
                                    type: 'warning',
                                    message: tr('storage.confirmRemoveOld', {
                                        path: old,
                                        size: byteSize(await folderSize(old)),
                                    }),
                                    buttons: [tr('storage.delete'), tr('tray.cancel')],
                                    defaultId: 1,
                                    cancelId: 1,
                                })
                            ).response === 0
                        )
                            removeOld(home, root);
                        return storageInfo();
                    },
                ],
                'storage.forgetOld': [
                    0,
                    () => {
                        movable();
                        forgetOld(home);
                        return storageInfo();
                    },
                ],
                'storage.dismissFailure': [
                    0,
                    () => {
                        movable();
                        dismissFailure(home);
                        return storageInfo();
                    },
                ],
                'storage.clearCache': [
                    0,
                    async () => {
                        await session.defaultSession.clearCache();
                        await session.defaultSession.clearCodeCaches({}).catch(() => {});
                        return storageInfo();
                    },
                ],
                'storage.reveal': [0, () => showFile(root)],
                // 手記 stays in journal.json; export only writes a Markdown copy where the user picks (simulation: in the data folder).
                'journal.read': [0, () => readJournal(root)],
                'journal.write': [2, (day: unknown, text: unknown) => writeJournal(root, day, text)],
                'journal.export': [
                    0,
                    async () => {
                        const r = fake()
                            ? { canceled: false, filePath: path.join(root, 'journal-export.md') }
                            : await dialog.showSaveDialog(win!, {
                                  title: tr('journal.export'),
                                  defaultPath: path.join(
                                      app.getPath('documents'),
                                      tr('journal.fileName') + '.md',
                                  ),
                                  filters: [{ name: 'Markdown', extensions: ['md'] }],
                              });
                        if (r.canceled || !r.filePath) return null;
                        exportJournal(root, r.filePath);
                        return r.filePath;
                    },
                ],
                // F2 生活: life.json only; a purchase pushes the index so the islands see a new placement.
                'life.read': [0, () => lifeState(root, svc.snapshot())],
                'life.buy': [
                    2,
                    (item: unknown, target: unknown) => {
                        const d = buyLife(root, svc.snapshot(), item, target);
                        svc.pushIndex();
                        return d;
                    },
                ],
                // The park is local. Only a separately previewed and confirmed tea.start can run seats.
                'town.read': [0, () => readTown(root)],
                'town.festivals': [1, (settings: unknown) => setTownFestivals(root, settings)],
                'town.place': [
                    2,
                    (id: unknown, slot: unknown) => {
                        const next = placeTown(root, id, slot);
                        svc.pushIndex();
                        return next;
                    },
                ],
                'town.remember': [
                    1,
                    (event: unknown) => rememberTown(root, event, svc.db.settings, svc.models, chat.view()),
                ],
                'tea.read': [0, () => tea.read()],
                'tea.preview': [1, (draft: unknown) => tea.preview(draft)],
                'tea.start': [1, (confirm: unknown) => tea.start(confirm)],
                'tea.stop': [1, (id: unknown) => tea.stop(id)],
                'group.read': [0, () => chat.view()],
                'group.create': [1, (title: unknown) => chat.create(title)],
                'group.rename': [2, (id: unknown, title: unknown) => chat.rename(id, title)],
                'group.remove': [
                    1,
                    async (id: unknown) => {
                        const g = chat.group(id);
                        if (
                            !fake() &&
                            (
                                await dialog.showMessageBox(win!, {
                                    type: 'warning',
                                    message: tr('group.confirmRemove', { title: g.title }),
                                    buttons: [tr('storage.delete'), tr('tray.cancel')],
                                    defaultId: 1,
                                    cancelId: 1,
                                })
                            ).response !== 0
                        )
                            return false;
                        chat.remove(id);
                        return true;
                    },
                ],
                'group.send': [3, chat.send.bind(chat)],
                'group.images': [2, chat.images.bind(chat)],
                'group.chatter': [1, (id: unknown) => chat.chatter(id)],
                'group.stop': [1, (id: unknown) => chat.stop(id)],
                'group.pin': [
                    3,
                    (id: unknown, message: unknown, pinned: unknown) => chat.pin(id, message, pinned),
                ],
                'group.seen': [0, () => chat.seen()],
                'group.config': [1, (v: unknown) => chat.config(v)],
                // Share as PNG: rendered in the window, saved only where the user picks (simulation: in the data folder). Never uploaded.
                'group.savePng': [
                    2,
                    async (dataUrl: unknown, title: unknown) => {
                        const bytes = pngBytes(dataUrl);
                        const r = fake()
                            ? { canceled: false, filePath: path.join(root, 'group-share.png') }
                            : await dialog.showSaveDialog(win!, {
                                  title: tr('group.savePng'),
                                  defaultPath: path.join(app.getPath('pictures'), pngName(title) + '.png'),
                                  filters: [{ name: 'PNG', extensions: ['png'] }],
                              });
                        if (r.canceled || !r.filePath) return null;
                        fs.writeFileSync(r.filePath, bytes);
                        return r.filePath;
                    },
                ],
                'files.list': [1, (thread: string) => view.list(thread)],
                'files.read': [2, (thread: string, file: unknown) => view.read(thread, file)],
                'files.image': [2, (thread: string, file: unknown) => view.image(thread, file)],
                'files.action': [
                    3,
                    (thread: string, file: unknown, action: unknown) => view.action(thread, file, action),
                ],
                'files.changes': [1, (thread: string) => svc.checkpoints.changes(thread)],
                'files.sides': [
                    3,
                    (thread: string, turn: string, file: string) => svc.checkpoints.sides(thread, turn, file),
                ],
                allowCommands: [2, (thread: string, request: string) => svc.allowCommands(thread, request)],
                acpCommands: [2, (thread: string, ticket: string | null) => svc.acpCommands(thread, ticket)],
                stopAllowing: [2, (task: string, a: string) => svc.stopAllowing(task, a)],
                stopWorkerCommands: [1, (thread: string) => svc.stopWorkerCommands(thread)],
                'worktree.available': [1, (project: string) => svc.worktrees.available(project)],
                'worktree.diff': [2, (task: string, a: string) => svc.worktrees.diff(task, a)],
                'worktree.apply': [2, (task: string, a: string) => svc.worktrees.apply(task, a)],
                'worktree.undo': [2, (task: string, a: string) => svc.worktrees.undo(task, a)],
                'worktree.remove': [
                    3,
                    (task: string, a: string, discard: boolean) => svc.worktrees.remove(task, a, discard),
                ],
                'checkpoints.prune': [
                    2,
                    (keepDays: number, capMB: number) => {
                        check(
                            Number.isInteger(keepDays) &&
                                keepDays >= 0 &&
                                keepDays <= 3650 &&
                                Number.isInteger(capMB) &&
                                capMB >= 0 &&
                                capMB <= 1000000,
                        );
                        return svc.checkpoints.pruneAll(keepDays, capMB);
                    },
                ],
            } as const;
            const actions = {
                ...storage,
                verify: [1, (thread: string) => svc.verifier.manual(thread)],
                projectVerify: [
                    2,
                    (project: string, value: Parameters<Service['verifier']['configure']>[1]) =>
                        svc.verifier.configure(project, value),
                ],
                refreshThreadModels: [2, svc.refreshThreadModels.bind(svc)],
                refreshModels: [2, svc.refreshModels.bind(svc)],
                refreshRouteModels: [2, (id: string, model: string) => svc.refreshModels(id, true, model)],
                steer: [3, svc.steer.bind(svc)],
                workAction: [3, svc.workAction.bind(svc)],
                workProcesses: [1, svc.workProcesses.bind(svc)],
                copyAgentCommand: [
                    1,
                    (id: string) => {
                        const a = agentFor(id),
                            cmd = a && installCommand(a, process.platform);
                        check(cmd);
                        clipboard.writeText(cmd);
                    },
                ],
                copyDshWeb: [0, () => clipboard.writeText('dsh web')],
                islandExecutable: [
                    1,
                    (id: string) => {
                        const i = svc.island(id);
                        return (i.exe || (!fake() && locate(i)) || '').replace(
                            /([\\/](?:Users|home)[\\/])[^\\/]+/gi,
                            '$1…',
                        );
                    },
                ],
                agentCatalog: [0, probeCatalog],
                agentLink: [
                    1,
                    (url: unknown) => {
                        check(allowedAgentLink(url));
                        if (!fake()) return shell.openExternal(url);
                    },
                ],
                endpoint: [
                    1,
                    (preset: string) => {
                        const v = createEndpoint(root, preset);
                        showFile(endpointFile(root, v.id));
                        return v;
                    },
                ],
                revealEndpoint: [1, (id: unknown) => showFile(endpointFile(root, id))],
                receipt: [2, svc.receipt.bind(svc)],
                reveal: [
                    2,
                    (thread: string, file: string) => {
                        const target = threadFiles(svc, svc.thread(thread)).reveal(file);
                        showFile(target.path);
                        return { revealed: target.revealed };
                    },
                ],
                floatOpen: [
                    1,
                    (target: FloatTarget) => {
                        check(target && typeof target === 'object' && !Array.isArray(target));
                        if (target.type === 'thread') {
                            check(Object.keys(target).length === 2);
                            svc.thread(target.id);
                        } else check(target.type === 'inbox' && Object.keys(target).length === 1);
                        desktop!.show(target);
                    },
                ],
                floatHit: [
                    1,
                    (inside: boolean) => {
                        check(typeof inside === 'boolean');
                        float!.hit(inside);
                    },
                ],
                floatDrag: [
                    1,
                    (active: boolean) => {
                        check(typeof active === 'boolean');
                        float!.drag(active);
                    },
                ],
                'checkpoints.diff': [2, svc.checkpoints.diff.bind(svc.checkpoints)],
                'checkpoints.patch': [3, svc.checkpoints.patch.bind(svc.checkpoints)],
                'checkpoints.plan': [3, svc.checkpoints.plan.bind(svc.checkpoints)],
                'checkpoints.restore': [4, svc.checkpoints.restore.bind(svc.checkpoints)],
                'checkpoints.storage': [0, svc.checkpoints.storage.bind(svc.checkpoints)],
                'checkpoints.clear': [1, svc.checkpoints.clear.bind(svc.checkpoints)],
                continueBudget: [2, svc.continueBudget.bind(svc)],
                quota: [2, svc.quota.bind(svc)],
                relayDraft: [1, svc.relayDraft.bind(svc)],
                relay: [4, svc.relay.bind(svc)],
                resume: [2, svc.resume.bind(svc)],
                answer: [3, svc.answer.bind(svc)],
                viewing: [1, svc.monitor.viewing.bind(svc.monitor)],
                inbox: [2, svc.monitor.action.bind(svc.monitor)],
                shortcut: [1, (action: string) => desktop!.shortcut(action)],
                task: [1, svc.taskCommand.bind(svc)],
                taskAuthority: [1, panel.command.bind(panel)],
                previewRecovery: [1, svc.tasks.recovery.preview.bind(svc.tasks.recovery)],
                confirmRecovery: [1, svc.tasks.recovery.confirm.bind(svc.tasks.recovery)],
                taskSummary: [1, svc.summaries.generate.bind(svc.summaries)],
                cancelTaskSummary: [1, svc.summaries.cancel.bind(svc.summaries)],
                council: [1, svc.council.command.bind(svc.council)],
                files: [2, svc.tasks.files.bind(svc.tasks)],
                roundProducts: [1, svc.tasks.roundProducts.bind(svc.tasks)],
                revealProduct: [
                    2,
                    (task: string, key: string) => svc.tasks.revealProduct(task, key, showFile),
                ],
                windowStage: [2, recovery.signal.bind(recovery)],
                snapshot: [0, () => ({ ...svc.snapshot(), startup })],
                bootSnapshot: [0, () => packSnapshot({ ...svc.snapshot(), startup })],
                project: [
                    0,
                    async () => {
                        if (fake() && process.env.COOPLAND_TEST_PROJECT) {
                            const dir = fs.realpathSync.native(process.env.COOPLAND_TEST_PROJECT);
                            check(dir.startsWith(fs.realpathSync.native(root) + path.sep));
                            return svc.project(dir);
                        }
                        const result = await dialog.showOpenDialog(win!, {
                            title: tr('app.addProjectFolder'),
                            properties: ['openDirectory'],
                        });
                        return result.canceled
                            ? null
                            : svc.project(fs.realpathSync.native(result.filePaths[0]));
                    },
                ],
                create: [3, svc.create.bind(svc)],
                'external.open': [3, svc.external.open.bind(svc.external)],
                'external.more': [1, svc.external.more.bind(svc.external)],
                'external.identify': [2, svc.external.identify.bind(svc.external)],
                'external.view': [2, svc.external.view.bind(svc.external)],
                'external.attach': [2, svc.external.attach.bind(svc.external)],
                'external.handoff': [3, svc.external.handoff.bind(svc.external)],
                'external.cancel': [1, svc.external.cancel.bind(svc.external)],
                archive: [2, svc.archive.bind(svc)],
                setThreadInSidebar: [2, svc.setThreadInSidebar.bind(svc)],
                remove: [1, svc.remove.bind(svc)],
                removeProject: [1, svc.removeProject.bind(svc)],
                openProjectFolder: [
                    1,
                    (key: unknown) =>
                        openProjectFolder(svc.db.state.projects, key, shell, fake() ? showFile : undefined),
                ],
                projectExtra: [
                    2,
                    (project: string, folders: unknown) => svc.setExtraFolders(project, folders),
                ],
                taskNextPlan: [1, (task: string) => svc.tasks.nextPlan(task)],
                pickFolder: [
                    0,
                    async () => {
                        // Tests choose a folder inside their own data folder instead of opening the system dialog.
                        if (fake() && process.env.COOPLAND_TEST_EXTRA) {
                            const dir = fs.realpathSync.native(process.env.COOPLAND_TEST_EXTRA);
                            check(dir.startsWith(fs.realpathSync.native(root) + path.sep));
                            return dir;
                        }
                        const result = await dialog.showOpenDialog(win!, {
                            title: tr('extra.pick'),
                            properties: ['openDirectory'],
                        });
                        return result.canceled ? null : fs.realpathSync.native(result.filePaths[0]);
                    },
                ],
                shellInfo: [0, () => shellInfo()],
                rename: [2, svc.rename.bind(svc)],
                sendDraft: [5, svc.sendDraft.bind(svc)],
                send: [3, svc.interactive.bind(svc)],
                sendImages: [4, svc.interactive.bind(svc)],
                chatImages: [
                    2,
                    (thread: string, turn: string) => {
                        const t = svc.thread(thread);
                        if (t.council) {
                            check(
                                svc.db.logs[thread]?.some(
                                    row =>
                                        row.turnId === turn &&
                                        row.kind === 'message.done' &&
                                        row.data.role === 'user' &&
                                        row.data.images?.length,
                                ),
                            );
                            return readImages(svc.db.root, svc.thread(t.council.origin).id, t.council.id);
                        }
                        return readImages(svc.db.root, t.id, turn);
                    },
                ],
                stop: [1, svc.stop.bind(svc)],
                stopTurn: [2, svc.stopTurn.bind(svc)],
                decide: [3, svc.decide.bind(svc)],
                settings: [
                    1,
                    async (value: Parameters<Service['settings']>[0]) => {
                        const ids = svc.affectedWork(value);
                        if (
                            ids.length &&
                            (
                                await dialog.showMessageBox(win!, {
                                    type: 'warning',
                                    message: tr('work.settings', { n: ids.length }),
                                    buttons: [tr('work.apply'), tr('tray.cancel')],
                                    defaultId: 1,
                                    cancelId: 1,
                                })
                            ).response !== 0
                        )
                            throw Error(tr('tray.cancel'));
                        svc.settings(value, ids);
                        applyWindowTheme(svc.db.settings.appearance?.theme);
                    },
                ],
                proxySource: [
                    1,
                    (mode: unknown) => {
                        check(validProxyMode(mode));
                        return proxySource(mode);
                    },
                ],
                detect: [1, svc.detect.bind(svc)],
            } as const;
            for (const [name, [count, fn]] of Object.entries(actions))
                ipcMain.handle('coop:' + name, (event, ...args) => {
                    const frame = event.senderFrame;
                    const source =
                        event.sender === win?.webContents
                            ? 'main'
                            : event.sender === float?.window?.webContents
                              ? 'float'
                              : 'unknown';
                    check(
                        frame && allowedAction(source, frame.parent === null, frame.url, page, name),
                        tr('app.unauthorizedSource'),
                    );
                    check(args.length === count);
                    if (name === 'taskAuthority' || name === 'council') {
                        check(
                            source === 'main' && frame === event.sender.mainFrame,
                            tr('app.unauthorizedSource'),
                        );
                        if (name === 'taskAuthority') return panel.command(frame, args[0]);
                        // A task grant requires the reviewed, one-use board command.
                        if (args[0]?.op === 'preauthorize') check(!svc.thread(args[0].origin).task);
                    }
                    if (name === 'windowStage') check(frame === event.sender.mainFrame);
                    if (source === 'float' && name === 'snapshot') return floatSnapshot(svc.snapshot());
                    return (fn as Function)(...args);
                });
            win.on('closed', () => {
                win = null;
            });
            // A rejected or stuck page load must not quit the service or block the float.
            void recovery.start();
            if (pendingShow) desktop.show();
            desktop.notices.recovered(early);
            // Checkpoint cleanup: a minute after start, then daily. Tests run it directly instead.
            if (!fake()) {
                const prune = () => void svc.checkpoints.pruneAll().catch(() => {});
                setTimeout(prune, 60_000).unref();
                setInterval(prune, 86_400_000).unref();
            }
            float = new FloatWindow(win, svc, page, preload);
            // Initial show: false isn't a user hide. The float also syncs on show/hide/minimize.
            if (db.settings.float.when === 'always' || win.isVisible()) float.sync();
        })
        .catch(e => {
            if (lifetime.signal.aborted) return;
            dialog.showErrorBox(tr('app.cooplandCouldNotOpen'), String(e.message));
            app.quit();
        });
    app.on('before-quit', () => {
        lifetime.abort();
        recovery?.close();
        float?.close();
        float = undefined;
        desktop?.close();
        desktop = undefined;
        svc?.close();
        updates?.flush();
    });
    app.on('window-all-closed', () => {
        if (!svc?.db.settings.notify.closeToTray) app.quit();
    });
    // Clicking the Dock icon brings the window back after it was closed to the menu bar.
    app.on('activate', activate);
}
