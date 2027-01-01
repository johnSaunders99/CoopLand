import { inboxNow } from '../shared/task-result';
import { workCounts } from '../shared/work';
import { quotaBand, quotaPercent, type Band } from '../shared/island-art';
import { trayTip } from '../shared/i18n';
import { tr, tn, language } from '../shared/i18n';
import { app, BrowserWindow, Menu, Tray, nativeImage, Notification, shell, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { islandPng } from './island-png';
import { fake } from './providers/wire';
import { NoticeQueue, seen, type Notice } from './inbox';
import type { Service } from './service';
import type { WindowRecovery } from './window-recovery';
import type { Target } from '../shared/types';
import { check } from './store';
const clsid = '{F9575875-ACDE-4F30-A739-06B15421CEB3}';
const windows = process.platform === 'win32',
    mac = process.platform === 'darwin';
function image(badge: boolean, dotOnly = false, band: Band = 'normal') {
    const img = nativeImage.createFromBuffer(islandPng(16, badge, dotOnly, band));
    img.addRepresentation({ scaleFactor: 2, buffer: islandPng(32, badge, dotOnly, band) });
    return img;
}
// A matching AppUserModelID alone does not identify this portable copy.
export function currentShortcut(
    link: { appUserModelId?: string; target: string; args?: string },
    exe: string,
    root: string,
) {
    const normalize = (p: string) => path.win32.normalize(p).toLowerCase();
    return (
        link.appUserModelId === 'CoopLand' &&
        normalize(link.target) === normalize(exe) &&
        link.args?.toLowerCase() === '"' + root.toLowerCase() + '"'
    );
}
export class DesktopShell {
    private icons = [image(false), image(true), image(true, true)];
    private quotaIcons = new Map<string, ReturnType<typeof image>>();
    private tray = new Tray(this.icons[0]);
    private readonly shown = new Set<Notification>();
    private tip = '';
    private labels: string[] = [];
    private previous = '';
    private confirming = false;
    private quitting = false;
    private startup: NodeJS.Timeout;
    private timer: NodeJS.Timeout;
    readonly notices: NoticeQueue;
    constructor(
        private s: Service,
        private win: BrowserWindow,
        private focused: () => boolean,
        ignoresMouse = () => true,
        private recovery?: WindowRecovery,
    ) {
        this.notices = new NoticeQueue(
            () => s.db.settings.notify,
            focused,
            n => this.showNotice(n),
            () => {
                s.monitor.box.save();
                s.pushIndex();
            },
            i => s.monitor.notificationTitle(i),
            () => s.db.settings.language,
        );
        this.tray.on('click', () => this.show());
        if (process.platform === 'win32') {
            const endSession = () => {
                this.quitting = true;
            };
            win.on('query-session-end', endSession);
            win.on('session-end', endSession);
        }
        win.on('close', e => {
            const prefs = s.db.settings.notify;
            if (this.quitting) return;
            if (!prefs.closeToTray) {
                if (workCounts(this.s.work()).n) {
                    e.preventDefault();
                    void this.requestQuit();
                }
                return;
            }
            e.preventDefault();
            win.hide();
            if (!prefs.trayHintShown && !prefs.dnd) {
                s.settings({ ...s.db.settings, notify: { ...prefs, trayHintShown: true } });
                this.showNotice({
                    title: tr(
                        mac
                            ? 'tray.cooplandIsStillRunningInTheMenuBar'
                            : 'tray.cooplandIsStillRunningInTheSystem',
                    ),
                    body: tr(mac ? 'tray.clickTheMenuBarIconToQuit' : 'tray.rightClickTheIconToQuit'),
                    keys: [],
                    silent: !prefs.sound,
                    target: { type: 'other' },
                });
            }
        });
        win.on('focus', () => {
            win.flashFrame(false);
            if (!focused()) return;
            this.notices.clear();
            if (s.monitor.box.close(i => seen(i, s.monitor.target), 'user')) s.pushIndex();
        });
        let ticks = 0;
        const tick = () => {
            s.monitor.tick();
            ticks++;
        };
        this.startup = setTimeout(tick, 5000);
        this.timer = setInterval(tick, s.monitor.minute / 4);
        this.update();
        if (fake())
            Object.defineProperty(globalThis, 'coopTestTrayQuit', {
                value: () => this.requestQuit(),
                configurable: true,
            });
        if (fake())
            Object.defineProperty(globalThis, 'coopTest', {
                value: () => ({
                    ticks,
                    revealed: [...s.revealed],
                    floatIgnoresMouse: ignoresMouse(),
                    tooltip: this.tip,
                    labels: [...this.labels],
                }),
                configurable: true,
            });
    }
    show(target?: Target) {
        if (this.quitting) return;
        if (target?.type === 'thread') {
            const id = target.id;
            if (!this.s.db.state.threads.some(t => t.id === id)) target = { type: 'inbox' };
        }
        if (this.recovery) return this.recovery.show(target);
        if (this.win.isMinimized()) this.win.restore();
        this.win.show();
        this.win.focus();
        if (target && target.type !== 'other') this.win.webContents.send('coop:update', { navigate: target });
    }
    private async requestQuit() {
        const count = this.s.active.size;
        if (this.confirming) return;
        const jobs = workCounts(this.s.work());
        if (count || jobs.n) {
            this.confirming = true;
            try {
                const result = await dialog.showMessageBox({
                    type: 'question',
                    message: [
                        count ? tn(language(), 'tray.confirmQuit', count) : '',
                        jobs.n
                            ? tr('work.quitList', {
                                  list: [
                                      jobs.agents && tr('work.agents', { n: jobs.agents }),
                                      jobs.commands && tr('work.commands', { n: jobs.commands }),
                                  ]
                                      .filter(Boolean)
                                      .join(' · '),
                              })
                            : '',
                    ]
                        .filter(Boolean)
                        .join('\n'),
                    buttons: [tr('tray.quit'), tr('tray.cancel')],
                    defaultId: 1,
                    cancelId: 1,
                });
                if (result.response !== 0) return;
            } finally {
                this.confirming = false;
            }
        }
        this.quitting = true;
        app.quit();
    }
    update() {
        const inbox = this.s.monitor.box.items;
        const current = inboxNow({
            inbox,
            state: this.s.db.state,
            work: this.s.db.work,
            busyThreads: [...this.s.active.keys()],
        });
        if (this.notices.pending.length)
            this.notices.pending = this.notices.pending.filter(
                i =>
                    current.includes(i) ||
                    ((i.kind === 'done' || i.kind === 'taskDone') && inbox.includes(i)),
            );
        const n = current.length,
            m = this.s.active.size,
            d = this.s.db.settings.notify.dnd;
        if (d) this.notices.clear();
        const band = quotaBand(
            Math.max(0, ...this.s.db.settings.islands.map(i => quotaPercent(i, this.s.limits.values[i.id]))),
        );
        const enabled = this.s.db.settings.float.enabled;
        const key = `${enabled}:${band}:${this.s.db.settings.language}:${n}:${m}:${d}`;
        if (key === this.previous) return;
        this.previous = key;
        this.win.setTitle(tr('brand.name'));
        this.tip = trayTip(language(), n, m);
        this.labels = [
            tr('tray.open'),
            tr('tray.inbox', { n: n }),
            tr('float.title'),
            tr('tray.dnd'),
            tr('tray.quit38'),
        ];
        this.tray.setToolTip(this.tip);
        const iconKey = band + Boolean(n);
        if (band !== 'normal' && !this.quotaIcons.has(iconKey))
            this.quotaIcons.set(iconKey, image(Boolean(n), false, band));
        this.tray.setImage(this.quotaIcons.get(iconKey) ?? this.icons[n ? 1 : 0]);
        if (windows)
            this.win.setOverlayIcon(n ? this.icons[2] : null, n ? tn(language(), 'attention', n) : '');
        else if (mac) app.dock?.setBadge(n ? String(n) : '');
        this.tray.setContextMenu(
            Menu.buildFromTemplate([
                { label: this.labels[0], click: () => this.show() },
                { label: this.labels[1], click: () => this.show({ type: 'inbox' }) },
                {
                    label: this.labels[2],
                    type: 'checkbox',
                    checked: enabled,
                    click: item =>
                        this.s.settings({
                            ...this.s.db.settings,
                            float: { ...this.s.db.settings.float, enabled: item.checked },
                        }),
                },
                {
                    label: this.labels[3],
                    type: 'checkbox',
                    checked: d,
                    click: item =>
                        this.s.settings({
                            ...this.s.db.settings,
                            notify: { ...this.s.db.settings.notify, dnd: item.checked },
                        }),
                },
                {
                    label: tr('window.check'),
                    enabled: !!this.recovery,
                    click: () => {
                        if (!this.quitting) this.recovery?.show(undefined, true);
                    },
                },
                { label: this.labels[4], click: () => this.requestQuit() },
            ]),
        );
        if (mac) this.appMenu();
    }
    // macOS: Cmd+Q asks the same question as the menu bar icon's Quit. Quitting from the Dock, at logout or
    // through app.quit() still quits at once, as on Windows.
    private appMenu() {
        Menu.setApplicationMenu(
            Menu.buildFromTemplate([
                {
                    label: app.name,
                    submenu: [
                        { role: 'about' },
                        { type: 'separator' },
                        { role: 'services' },
                        { type: 'separator' },
                        { role: 'hide' },
                        { role: 'hideOthers' },
                        { role: 'unhide' },
                        { type: 'separator' },
                        {
                            label: this.labels[4],
                            accelerator: 'Command+Q',
                            click: () => void this.requestQuit(),
                        },
                    ],
                },
                { role: 'editMenu' },
                { role: 'windowMenu' },
            ]),
        );
    }
    private showNotice(n: Notice) {
        if (this.s.db.settings.notify.dnd) return;
        if (fake()) {
            fs.appendFileSync(
                path.join(this.s.db.root, 'notifications.jsonl'),
                JSON.stringify({ at: Date.now(), title: n.title, body: n.body, keys: n.keys }) + '\n',
            );
        } else if (Notification.isSupported()) {
            const toast = new Notification({ title: n.title, body: n.body, silent: n.silent });
            this.shown.add(toast);
            if (this.shown.size > 50) this.shown.delete(this.shown.values().next().value!);
            const release = () => {
                this.shown.delete(toast);
            };
            toast.once('click', () => {
                release();
                this.show(n.target);
            });
            toast.once('close', release);
            toast.once('failed', (_event, error) => {
                release();
                console.error(tr('tray.couldNotShowNotification'), error);
            });
            toast.show();
        }
        if (!this.focused()) this.win.flashFrame(true);
    }
    shortcut(action: string) {
        check(['create', 'remove', 'status', 'test'].includes(action));
        // The Start menu shortcut is how Windows routes toasts to the app; other systems need none.
        if (!windows) {
            check(action === 'status' || action === 'test');
            if (action === 'test')
                this.showNotice({
                    title: tr('tray.cooplandTestNotification'),
                    body: tr('tray.notificationTest'),
                    keys: [],
                    silent: !this.s.db.settings.notify.sound,
                    target: { type: 'inbox' },
                });
            return { exists: false, valid: true };
        }
        const dir = fake()
                ? path.join(this.s.db.root, 'start-menu')
                : path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
            file = path.join(dir, '碼嶼 CoopLand.lnk'); // l10n-ignore: stable Windows shortcut filename
        if (action === 'create') {
            fs.mkdirSync(dir, { recursive: true });
            check(
                shell.writeShortcutLink(file, 'create', {
                    target: process.execPath,
                    args: `"${app.getAppPath()}"`,
                    cwd: app.getAppPath(),
                    description: tr('brand.name'),
                    appUserModelId: 'CoopLand',
                    toastActivatorClsid: clsid,
                }),
                tr('tray.couldNotCreateShortcut'),
            );
        }
        if (action === 'remove' && fs.existsSync(file)) fs.unlinkSync(file);
        if (action === 'test')
            this.showNotice({
                title: tr('tray.cooplandTestNotification'),
                body: tr('tray.windowsNotificationTest'),
                keys: [],
                silent: !this.s.db.settings.notify.sound,
                target: { type: 'inbox' },
            });
        const exists = fs.existsSync(file);
        let valid = false;
        if (exists)
            try {
                valid = currentShortcut(shell.readShortcutLink(file), process.execPath, app.getAppPath());
            } catch {}
        return { exists, valid };
    }
    close() {
        this.quitting = true;
        clearTimeout(this.startup);
        clearInterval(this.timer);
        this.notices.clear();
        this.shown.clear();
        this.tray.destroy();
    }
}
