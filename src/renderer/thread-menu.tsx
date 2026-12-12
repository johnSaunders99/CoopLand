import React, { useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { removalPending, type Snapshot, type Thread } from '../shared/types';
import { ledger } from '../shared/ledger';
import { workCounts } from '../shared/work';
import { workspaceKey } from '../shared/tasks';
export type Anchor = { id: string; el: HTMLElement; x: number; y: number };
export function ThreadMenu({
    anchor,
    t,
    title,
    s,
    close,
    rename,
    remove,
    archive,
    relay,
    showWork,
}: {
    anchor: Anchor;
    t: Thread;
    title: string;
    s: Snapshot;
    close: () => void;
    rename: () => void;
    remove: () => void;
    archive: () => void;
    relay?: () => void;
    showWork: () => void;
}) {
    const [confirm, C] = useState(false),
        box = useRef<HTMLDivElement>(null);
    const pending = removalPending(s.state, t.id);
    const working = workCounts(s.work?.[t.id] ?? []).n;
    const why = t.task
        ? 'polish.task'
        : working
          ? 'polish.work'
          : ledger(s.logs[t.id]).busy || s.checkpointQueue?.includes(workspaceKey(s.state, t))
            ? 'polish.busy'
            : s.state.receipts?.some(
                    r =>
                        (r.thread === t.id || r.source === t.id) &&
                        !['accepted', 'dismissed', 'resent'].includes(r.state),
                )
              ? 'polish.pending'
              : '';
    useLayoutEffect(() => {
        const root = box.current!;
        if (!confirm) {
            root.style.left = Math.max(4, Math.min(anchor.x, innerWidth - root.offsetWidth - 4)) + 'px';
            root.style.top = Math.max(4, Math.min(anchor.y, innerHeight - root.offsetHeight - 4)) + 'px';
        }
        const background = confirm
            ? Array.from(root.closest('.app')!.children).filter(
                  (el): el is HTMLElement => el instanceof HTMLElement && !el.contains(root) && !el.inert,
              )
            : [];
        background.forEach(el => (el.inert = true));
        root.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
        function outside(e: PointerEvent) {
            if (!confirm && !root.contains(e.target as Node)) close();
        }
        document.addEventListener('pointerdown', outside, true);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            background.forEach(el => (el.inert = false));
        };
    }, [anchor, confirm]);
    useLayoutEffect(
        () => () => {
            anchor.el.focus();
            queueMicrotask(() => {
                if (document.activeElement === document.body)
                    document.querySelector<HTMLElement>('[data-testid=open-chat]')?.focus();
            });
        },
        [anchor],
    );
    const keys = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
            return;
        }
        const buttons = Array.from(box.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        let idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'Tab' || (!confirm && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key))) {
            e.preventDefault();
            idx =
                e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? buttons.length - 1
                      : (idx +
                            ((e.key === 'Tab' && e.shiftKey) || e.key === 'ArrowUp' ? -1 : 1) +
                            buttons.length) %
                        buttons.length;
            buttons[idx].focus();
        }
    };
    return confirm ? (
        <div key="confirmation" className="thread-scrim">
            <div
                ref={box}
                className="thread-confirm"
                role="dialog"
                aria-modal="true"
                aria-labelledby="remove-title"
                onKeyDown={keys}
            >
                <h2 id="remove-title">{title}</h2>
                <p>{tr('polish.erase')}</p>
                <p>{tr('polish.keep')}</p>
                {!pending && <p>{tr('polish.permanent')}</p>}
                <div>
                    <button onClick={close}>{tr('tray.cancel')}</button>{' '}
                    <button className="danger" disabled={!!why} onClick={remove}>
                        {tr('polish.confirmDelete')}
                    </button>
                </div>
            </div>
        </div>
    ) : (
        <div
            key="menu"
            ref={box}
            className="thread-menu"
            role="menu"
            aria-label={tr('polish.menu')}
            onKeyDown={keys}
        >
            {!pending && (
                <>
                    <button role="menuitem" onClick={rename}>
                        {tr('chat.rename')}
                    </button>
                    <button
                        role="menuitem"
                        disabled={!!why}
                        aria-describedby={why ? 'thread-lock' : undefined}
                        onClick={archive}
                    >
                        {tr(t.archivedAt ? 'polish.unarchive' : 'polish.archive')}
                    </button>
                    {relay && (
                        <button role="menuitem" onClick={relay}>
                            {tr('chat.relayToAnotherIsland')}
                        </button>
                    )}
                </>
            )}
            <button
                role="menuitem"
                disabled={!!why}
                aria-describedby={why ? 'thread-lock' : undefined}
                onClick={() => C(true)}
            >
                {tr('polish.delete')}
            </button>
            {why && <small id="thread-lock">{tr(why, { n: working })}</small>}
            {working > 0 && (
                <button role="menuitem" onClick={showWork}>
                    {tr('work.openPanel')}
                </button>
            )}
        </div>
    );
}
