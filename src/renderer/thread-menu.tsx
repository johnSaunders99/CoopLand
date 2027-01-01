import React, { useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { removalPending, type Snapshot, type Thread } from '../shared/types';
import { priorTaskThread, threadMutationLock } from '../shared/thread-lock';
export type Anchor = { id: string; el: HTMLElement; x: number; y: number; earlier?: boolean };
export function ThreadMenu({
    anchor,
    t,
    title,
    s,
    close,
    rename,
    hidePrior,
    remove,
    archive,
    relay,
    promote,
    showWork,
    showDelivery,
}: {
    anchor: Anchor;
    t: Thread;
    title: string;
    s: Snapshot;
    close: () => void;
    rename: () => void;
    hidePrior: (replacement: Thread) => void;
    remove: () => void;
    archive: () => void;
    relay?: () => void;
    promote?: () => void;
    showWork: () => void;
    showDelivery: (id: string) => void;
}) {
    const [confirm, C] = useState(false),
        box = useRef<HTMLDivElement>(null);
    const pending = removalPending(s.state, t.id);
    const segment = !!(t.relayTo || t.relayFrom);
    const island = s.settings.islands.find(i => i.id === t.island)?.name ?? '';
    const old = !confirm && !anchor.earlier ? priorTaskThread(s, t) : undefined;
    const { why, working, receipt } = old ?? threadMutationLock(s, t);
    const delivery = receipt && s.inbox.find(i => i.state === 'open' && i.receipt === receipt.id);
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
        (root.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? root).focus();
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
        if (!buttons.length) return;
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
                {segment && <p>{tr('relay.eraseSegment', { island })}</p>}
                <p>{tr('polish.erase')}</p>
                <p>{tr('polish.keep')}</p>
                {!pending && !segment && <p>{tr('polish.permanent')}</p>}
                {why && <p role="status">{tr(why, { n: working })}</p>}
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
            tabIndex={-1}
            aria-label={tr('polish.menu')}
            onKeyDown={keys}
        >
            {!pending && !anchor.earlier && (
                <>
                    <button role="menuitem" onClick={rename}>
                        {tr('chat.rename')}
                    </button>
                    {!old && (
                        <button
                            role="menuitem"
                            disabled={!!why}
                            aria-describedby={why ? 'thread-lock' : undefined}
                            onClick={archive}
                        >
                            {tr(t.archivedAt ? 'polish.unarchive' : 'polish.archive')}
                        </button>
                    )}
                    {!old && relay && (
                        <button role="menuitem" onClick={relay}>
                            {tr('chat.relayToAnotherIsland')}
                        </button>
                    )}
                    {!old && promote && (
                        <button
                            role="menuitem"
                            onClick={promote}
                            disabled={!!why}
                            aria-describedby={why ? 'thread-lock' : undefined}
                        >
                            {tr('promote.action')}
                        </button>
                    )}
                </>
            )}
            <button
                role="menuitem"
                disabled={!!why}
                aria-describedby={why ? 'thread-lock' : old ? 'sidebar-history' : undefined}
                onClick={() => (old ? hidePrior(old.replacement) : C(true))}
            >
                {tr(old ? 'polish.hidePrior' : segment ? 'relay.deleteSegment' : 'polish.delete')}
            </button>
            {old && !why && (
                <small id="sidebar-history">
                    {tr('polish.keepPrior', {
                        details: tr('task.assignmentDetails'),
                        history: tr('task.attemptHistory'),
                    })}
                </small>
            )}
            {why && <small id="thread-lock">{tr(why, { n: working })}</small>}
            {why === 'polish.pending' && delivery && (
                <button role="menuitem" onClick={() => showDelivery(delivery.id)}>
                    {tr('flow.delivery')}
                </button>
            )}
            {working > 0 && (
                <button role="menuitem" onClick={showWork}>
                    {tr('work.openPanel')}
                </button>
            )}
        </div>
    );
}
