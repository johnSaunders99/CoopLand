import React, { useEffect, useState } from 'react';
import { tr } from '../shared/i18n';
import type { Snapshot, WindowStage } from '../shared/types';

export function reportStage(stage: WindowStage) {
    void window.coop?.windowStage?.(stage).catch(() => {});
}

// React has committed the loading screen, but Chromium might not have painted
// it yet. Allow a frame before the first large IPC copy. Occluded windows can
// suspend animation frames, so never make data recovery depend on one.
export function afterStartupPaint(read: () => void) {
    if (typeof requestAnimationFrame !== 'function') return read();
    let pending = true;
    const cancel = () => {
        if (!pending) return;
        pending = false;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
    };
    const start = () => {
        if (!pending) return;
        cancel();
        read();
    };
    const timer = setTimeout(start, 120);
    let frame = requestAnimationFrame(() => {
        if (pending) frame = requestAnimationFrame(start);
    });
    return cancel;
}

// Catch workspace failures below the session hooks so retrying the view retains
// the draft store, attachments and subscriptions. The outer guard covers App itself.
export class WindowBoundary extends React.Component<
    { children: React.ReactNode; workspace?: boolean },
    { failed: boolean }
> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch() {
        reportStage('render-failed');
    }
    componentDidMount() {
        if (this.props.workspace && !this.state.failed) reportStage('ready');
    }
    componentDidUpdate(_: unknown, previous: { failed: boolean }) {
        if (this.props.workspace && previous.failed && !this.state.failed) reportStage('ready');
    }
    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <div className="startup">
                <strong>CoopLand</strong>
                <div data-testid="render-error" role="alert">
                    {tr('window.render-failed')}
                </div>
                <button data-testid="render-retry" onClick={() => this.setState({ failed: false })}>
                    {tr('window.retry')}
                </button>
            </div>
        );
    }
}

export interface StartupTiming {
    system?: Snapshot['startup'];
    entryMs?: number;
    requestMs: number;
    receivedAt: number;
    commitMs?: number;
    attempts: number;
}

export function StartupScreen({ failed, retry }: { failed: boolean; retry: () => void }) {
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        if (failed) return;
        const timer = setTimeout(() => {
            reportStage('slow');
            setSlow(true);
        }, 12_000);
        return () => clearTimeout(timer);
    }, [failed]);
    return (
        <div className="startup">
            <strong>CoopLand</strong>
            {!failed && <span className="startup-track" aria-hidden="true" />}
            <div data-testid="boot-status" role={failed ? 'alert' : 'status'}>
                {failed
                    ? tr('app.cooplandCouldNotOpen')
                    : slow
                      ? tr('app.slowWorkspace')
                      : tr('app.loadingWorkspace')}
            </div>
            {failed && <div className="startup-detail">{tr('window.snapshot-failed')}</div>}
            {(failed || slow) && (
                <button data-testid="boot-retry" onClick={retry}>
                    {tr('app.retryWorkspace')}
                </button>
            )}
        </div>
    );
}

export function StartupDetails({ timing }: { timing?: StartupTiming }) {
    const s = timing?.system;
    if (!s || timing.entryMs == null || timing.commitMs == null) return null;
    return (
        <details className="startup-timings" data-testid="startup-timings">
            <summary>{tr('app.timings')}</summary>
            <p>
                {tr('app.startRead', {
                    store: Math.round(s.storeMs),
                    n: s.journals,
                    read: Math.round(s.readMs),
                    replay: Math.round(s.historyMs - s.readMs),
                    clean: Math.round(s.cleanupMs),
                    service: Math.round(s.serviceMs),
                })}
            </p>
            <p>
                {tr('app.startDraw', {
                    entry: Math.round(timing.entryMs),
                    snapshot: Math.round(timing.requestMs),
                    render: Math.round(timing.commitMs),
                    attempts: timing.attempts,
                })}
            </p>
        </details>
    );
}
