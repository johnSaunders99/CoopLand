import type { BrowserWindow, MessageBoxOptions, RenderProcessGoneDetails } from 'electron';
import { tr } from '../shared/i18n';
import type { Target, WindowStage } from '../shared/types';

const entryGrace = 20_000;
const responseGrace = 15_000;
const exitReasons: readonly RenderProcessGoneDetails['reason'][] = [
    'clean-exit',
    'abnormal-exit',
    'killed',
    'crashed',
    'oom',
    'launch-failed',
    'integrity-failure',
    'memory-eviction',
];
const stages: readonly WindowStage[] = [
    'entry',
    'snapshot',
    'slow',
    'snapshot-failed',
    'rendering',
    'ready',
    'render-failed',
];
type Phase = 'loading' | WindowStage | 'load-failed' | 'gone';
type Fault = 'no-entry' | 'no-frame' | 'stalled' | 'empty';
type Mark = Phase | Fault | 'redraw' | 'present' | 'unresponsive' | 'responsive' | 'retry';
type Ask = (options: MessageBoxOptions) => Promise<{ response: number }>;

// Main window only. A timeout is evidence for a prompt, never permission to navigate.
// No Store/Service reference: recovery can only repaint or load the fixed local page.
export class WindowRecovery {
    private phase: Phase = 'loading';
    private fault?: Fault;
    private exit?: RenderProcessGoneDetails;
    private readonly recent: string[] = [];
    private lastReady?: string;
    private initial = true;
    private painted = false;
    private focusWhenShown = false;
    private unresponsive = false;
    private stopped = false;
    private generation = 0;
    private firstFrame?: NodeJS.Timeout;
    private deadline?: NodeJS.Timeout;
    private probeTimer?: NodeJS.Timeout;
    private serial = 0;
    private pendingProbe?: number;
    private target?: Target;
    private inspecting = false;
    private prompt?: AbortController;
    private warned = false;

    constructor(
        private win: BrowserWindow,
        private page: string,
        private ask: Ask,
    ) {
        const web = win.webContents;
        win.once('ready-to-show', () => {
            this.painted = true;
            this.revealMounted();
        });
        // Even a healthy document might never emit ready-to-show.
        this.firstFrame = setTimeout(() => this.reveal(), entryGrace);
        win.on('show', this.restore);
        win.on('restore', this.restore);
        win.on('hide', this.hide);
        win.on('minimize', this.hide);
        win.on('close', this.hide);
        win.once('closed', this.close);
        web.once('destroyed', this.close);
        web.on('did-start-navigation', e => {
            if (!this.stopped && e.isMainFrame && !e.isSameDocument && this.phase !== 'loading') this.begin();
        });
        web.on('did-fail-load', (_, code, _description, _url, main) => {
            if (main && code !== -3 && this.phase === 'loading') this.failed('load-failed');
        });
        web.on('render-process-gone', (_, details) => this.failed('gone', details));
        web.on('unresponsive', () => {
            if (!this.canReceive) return;
            const replace = !this.unresponsive && this.pendingProbe !== undefined;
            this.unresponsive = true;
            this.mark('unresponsive');
            // A restore reply may already be queued from before the hang.
            // Require a fresh reply without extending the original deadline.
            if (replace) this.sendProbe();
            else this.probe();
        });
        web.on('responsive', () => {
            if (!this.canReceive) return;
            this.unresponsive = false;
            this.mark('responsive');
            this.stopProbe();
            if (this.fault === 'stalled') this.clearFault();
            this.restore();
        });
    }

    private mark(stage: Mark) {
        const line = new Date().toISOString() + '  ' + stage;
        if (stage === 'ready') this.lastReady = line;
        this.recent.push(line);
        if (this.recent.length > 6) this.recent.shift();
    }

    get canReceive() {
        return !this.stopped && !['loading', 'gone', 'load-failed'].includes(this.phase);
    }

    get usable() {
        return !this.stopped && this.phase === 'ready' && !this.fault;
    }

    // A renderer can disappear after the visibility check but before IPC.
    // Don't unwind the caller's save/dispatch path on a confirmed exit.
    send(channel: 'coop:update' | 'coop:group' | 'coop:tea' | 'coop:window-probe', data: unknown) {
        if (!this.canReceive || this.win.isDestroyed()) return false;
        const web = this.win.webContents;
        try {
            web.send(channel, data);
            return true;
        } catch (error) {
            if (this.stopped || this.win.isDestroyed() || web.isDestroyed?.()) return false;
            if (!web.isCrashed?.()) throw error;
            this.failed('gone');
            return false;
        }
    }

    private visible() {
        return !this.stopped && !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized();
    }

    // A native first paint can precede React. 'snapshot' is reported after
    // the localized loading screen mounts. Either signal may arrive first.
    private revealMounted() {
        if (this.painted && this.phase !== 'loading' && this.phase !== 'entry') this.reveal();
    }

    private reveal() {
        if (!this.initial || this.stopped || this.win.isDestroyed()) return;
        clearTimeout(this.firstFrame);
        if (!this.win.isVisible() && !this.win.isMinimized()) this.win.show();
    }

    private hide = () => {
        this.initial = false;
        this.focusWhenShown = false;
        clearTimeout(this.firstFrame);
        this.inspecting = false;
        this.warned = false;
        this.stopProbe();
        this.dismiss();
    };

    close = () => {
        this.stopped = true;
        clearTimeout(this.deadline);
        this.hide();
        this.target = undefined;
    };

    private begin() {
        this.generation++;
        this.exit = undefined;
        this.setPhase('loading');
    }

    start() {
        if (!this.generation) return this.load();
    }

    private async load() {
        if (this.stopped || this.win.isDestroyed()) return;
        this.begin();
        const current = this.generation;
        try {
            await this.win.loadURL(this.page);
        } catch {
            if (current === this.generation && this.phase === 'loading') this.failed('load-failed');
        }
    }

    private failed(phase: 'load-failed' | 'gone', details?: RenderProcessGoneDetails) {
        if (this.stopped) return;
        if (
            !this.exit &&
            details &&
            exitReasons.includes(details.reason) &&
            Number.isSafeInteger(details.exitCode)
        ) {
            this.exit = { reason: details.reason, exitCode: details.exitCode };
            // isCrashed() on restore may precede the event. Replace only a still-open
            // generic prompt; never revive a cancelled one or reuse its response.
            if (this.phase === 'gone' && this.prompt) {
                this.clearFault();
                this.offer();
            }
        }
        if (this.phase === phase) return;
        this.setPhase(phase);
        this.reveal();
        this.offer();
    }

    private setPhase(phase: Phase) {
        this.unresponsive = false;
        this.stopProbe();
        this.clearFault();
        this.phase = phase;
        this.mark(phase);
        clearTimeout(this.deadline);
        // A pending snapshot has its own in-page slow path. Never time it out here.
        if (phase === 'loading' || phase === 'entry' || phase === 'rendering') {
            this.deadline = setTimeout(() => {
                this.setFault(phase === 'loading' ? 'no-entry' : 'no-frame');
                this.reveal();
                this.offer();
            }, entryGrace);
        }
    }

    private clearFault() {
        this.fault = undefined;
        this.warned = false;
        this.dismiss();
    }

    private setFault(fault: Fault) {
        // Keep one decision until progress or a hard failure.
        if (this.fault) return;
        this.clearFault();
        this.fault = fault;
        this.mark(fault);
    }

    // The IPC dispatcher checks the main frame and exact URL before this method.
    signal(stage: unknown, serial: unknown) {
        const reply = stage === 'present' || stage === 'empty';
        if (
            reply
                ? typeof serial !== 'number' || !Number.isSafeInteger(serial) || serial <= 0
                : serial !== 0 || !stages.includes(stage as WindowStage)
        )
            throw Error('Invalid window stage');
        if (this.stopped || this.phase === 'gone' || this.phase === 'load-failed') return;
        if (reply) {
            if (serial !== this.pendingProbe) return;
        } else {
            // Ignore lifecycle messages queued by the outgoing document before navigation commits.
            if (this.phase === 'loading' ? stage !== 'entry' : stage === 'entry') return;
            if (stage === 'slow' && this.phase !== 'snapshot') return;
        }
        // A queued reply or commit can arrive before render-process-gone.
        // Don't count it as recovery or consume a destination on the dead page.
        if ((reply || stage === 'ready') && this.win.webContents.isCrashed?.()) return this.failed('gone');
        if (reply) {
            this.stopProbe();
            if (stage === 'empty') this.setFault('empty');
            else {
                this.mark('present');
                if (this.fault === 'empty' || this.fault === 'stalled') this.clearFault();
                this.deliver();
            }
        } else {
            this.setPhase(stage as WindowStage);
            this.revealMounted();
            if (stage === 'ready') this.deliver();
        }
        this.offer();
    }

    // Preserve the last explicit destination across a cold start or a dead page.
    // Plain restore never changes the destination or remounts a live workspace.
    show(target?: Target, inspect = false) {
        if (this.stopped || this.win.isDestroyed()) return;
        if (target && target.type !== 'other') this.target = target;
        if (this.initial && !inspect && !this.visible()) {
            this.focusWhenShown = true;
            return;
        }
        this.inspecting ||= inspect && !this.prompt;
        const visible = this.visible();
        if (this.win.isMinimized()) this.win.restore();
        this.win.show();
        this.win.focus();
        if (visible) this.restore();
    }

    private deliver() {
        if (!this.usable || !this.target || !this.visible()) return;
        if (this.send('coop:update', { navigate: this.target })) this.target = undefined;
    }

    private restore = () => {
        if (!this.visible()) return;
        const first = this.initial;
        this.initial = false;
        clearTimeout(this.firstFrame);
        if (this.focusWhenShown) {
            this.focusWhenShown = false;
            this.win.focus();
        }
        if (this.phase !== 'loading' && this.win.webContents.isCrashed?.()) this.failed('gone');
        if (this.phase !== 'gone') {
            this.win.webContents.invalidate();
            this.mark('redraw');
        }
        // A normal cold show is not a restore. Do not race the initial IPC
        // transfer with a second watchdog. Actual unresponsive events still probe.
        if (first && this.painted && this.canReceive && !this.inspecting && !this.fault && !this.unresponsive)
            this.deliver();
        else if (!this.canReceive || (this.pendingProbe && this.fault)) this.offer();
        else this.probe();
    };

    private stopProbe() {
        clearTimeout(this.probeTimer);
        this.pendingProbe = undefined;
    }

    private probe() {
        if (!this.visible() || this.pendingProbe) return;
        // These phases have a commit deadline. A live preload with only the
        // splash screen is not proof of progress and must not clear it.
        if (this.phase === 'entry' || this.phase === 'rendering') return this.offer();
        this.probeTimer = setTimeout(() => {
            this.setFault('stalled');
            this.offer();
            // Keep the token valid for a late reply, even while the dialog is open.
        }, responseGrace);
        this.sendProbe();
    }

    private sendProbe() {
        this.pendingProbe = ++this.serial;
        this.send('coop:window-probe', this.pendingProbe);
    }

    private dismiss() {
        this.prompt?.abort();
        this.prompt = undefined;
    }

    private offer() {
        if (!this.visible() || this.prompt) return;
        const broken = this.fault || this.phase === 'gone' || this.phase === 'load-failed';
        if (!this.inspecting && (!broken || this.warned)) return;
        this.inspecting = false;
        this.warned = true;
        const state = this.fault ?? this.phase;
        // Even a successful probe cannot confirm presentation. Only an explicit
        // tray inspection may offer a last resort on a responsive workspace.
        const reload = !!broken || state === 'render-failed' || state === 'ready';
        const message =
            state === 'slow'
                ? tr('app.slowWorkspace')
                : ['loading', 'entry', 'snapshot', 'rendering'].includes(state)
                  ? tr('app.loadingWorkspace')
                  : tr('window.' + state);
        const history = [...this.recent];
        if (this.lastReady && !history.includes(this.lastReady)) history.unshift(this.lastReady);
        const detail = reload ? [tr('window.warning')] : [];
        if (state === 'gone' && this.exit) {
            const { reason, exitCode } = this.exit;
            const label =
                reason === 'oom' || reason === 'killed' ? tr('window.' + reason, { reason }) : reason;
            detail.unshift(tr('window.exitDetails', { reason: label, exitCode }));
        }
        detail.push(history.join('\n'));
        const token = new AbortController();
        this.prompt = token;
        void this.ask({
            type: reload ? 'warning' : 'info',
            message,
            detail: detail.join('\n\n'),
            buttons: reload ? [tr('tray.cancel'), tr('window.reload')] : [tr('chat.close')],
            defaultId: 0,
            cancelId: 0,
            signal: token.signal,
        })
            .then(({ response }) => {
                if (token.signal.aborted || !this.visible() || !reload || response !== 1) return;
                this.mark('retry');
                void this.load();
            })
            .catch(() => {})
            .finally(() => {
                if (this.prompt === token) this.prompt = undefined;
            });
    }
}
