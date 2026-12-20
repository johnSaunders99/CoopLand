import React, { useLayoutEffect, useRef, useState } from 'react';
import { t, type Lang } from '../../shared/i18n';
import { date, duration } from '../../shared/i18n/format';
import { threadTitle } from '../../shared/i18n/legacy';
import type { Snapshot } from '../../shared/types';
import type { LongTurn } from './model';
import { Icon } from '../status-badge';

// Titles can change after a turn ends. Resolve them only when the list opens.
export const CardThreads = React.createContext<Snapshot['state'] | null>(null);

// The scene groups cards by thread, not time. Look up the completion sequence in its
// ordered event log without re-scanning a long conversation or changing persisted keys.
function completionAt(c: LongTurn, logs: Snapshot['logs']) {
    const rows = logs[c.thread] ?? [],
        seq = Number(c.key.slice(c.thread.length + 1));
    let lo = 0,
        hi = rows.length;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (rows[mid].seq < seq) lo = mid + 1;
        else hi = mid;
    }
    return rows[lo]?.seq === seq ? rows[lo].at : 0;
}
export function newestFirst(cards: LongTurn[], logs: Snapshot['logs']) {
    return cards
        .map(c => ({ c, time: completionAt(c, logs) }))
        .reverse()
        .sort((a, b) => b.time - a.time)
        .map(x => x.c);
}
export function cardRows(ordered: LongTurn[]) {
    const visible = ordered.length > 3 ? ordered.slice(0, 2) : ordered;
    return { visible, more: ordered.length - visible.length };
}
export function LongCards({
    cards,
    logs,
    lang,
    acknowledge,
}: {
    cards: LongTurn[];
    logs: Snapshot['logs'];
    lang: Lang;
    acknowledge: (items: LongTurn[], thread?: string) => void;
}) {
    const ordered = newestFirst(cards, logs);
    const { visible, more } = cardRows(ordered),
        label = t(lang, 'arch.more', { n: more });
    const [expanded, setExpanded] = useState(false);
    const state = React.useContext(CardThreads);
    const threads = React.useMemo(
        () => (expanded && state ? new Map(state.threads.map(th => [th.id, th])) : undefined),
        [expanded, state],
    );
    const trigger = useRef<HTMLButtonElement>(null),
        panel = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!expanded || !panel.current || !trigger.current) return;
        const button = trigger.current,
            list = panel.current;
        const scroller = button.closest('.arch-scroll');
        const place = () => {
            const bounds = scroller?.getBoundingClientRect();
            const r = button.getBoundingClientRect(),
                above = r.top - (bounds?.top ?? 0),
                below = (bounds?.bottom ?? innerHeight) - r.bottom;
            const flip = below < Math.min(list.scrollHeight + 2, innerHeight / 2, 320) + 6 && above > below;
            list.style.setProperty('--available-height', Math.max(0, (flip ? above : below) - 10) + 'px');
            list.style.top = flip ? 'auto' : 'calc(100% + 6px)';
            list.style.bottom = flip ? 'calc(100% + 6px)' : 'auto';
            const left = Math.min(
                (bounds?.right ?? innerWidth) - list.offsetWidth - 10,
                r.left + (r.width - list.offsetWidth) / 2,
            );
            list.style.left = Math.max((bounds?.left ?? 0) + 4, left) - r.left + 'px';
        };
        const outside = (e: PointerEvent) => {
            if (!list.contains(e.target as Node) && !button.contains(e.target as Node)) setExpanded(false);
        };
        const escape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setExpanded(false);
                button.focus();
            }
        };
        place();
        list.querySelector('button')?.focus({ preventScroll: true });
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', escape, true);
        window.addEventListener('resize', place);
        scroller?.addEventListener('scroll', place);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', escape, true);
            window.removeEventListener('resize', place);
            scroller?.removeEventListener('scroll', place);
        };
    }, [expanded, cards.length]);
    const card = (c: LongTurn, inList = false) => {
        const name = t(lang, 'arch.long', { time: duration(lang, c.ms) });
        const thread = inList && threads?.get(c.thread);
        const title = thread && state ? threadTitle(lang, state, thread) : '';
        const at = inList && completionAt(c, logs);
        const detail = at ? date(lang, at, { hour: '2-digit', minute: '2-digit' }) + ' · ' + name : name;
        return (
            <button
                key={c.key}
                className="arch-card"
                title={title ? title + '\n' + detail : detail}
                onClick={() => {
                    setExpanded(false);
                    acknowledge([c], c.thread);
                }}
            >
                <Icon name="done" />
                {title ? (
                    <span>
                        <strong>{title}</strong>
                        {detail}
                    </span>
                ) : (
                    <span>{detail}</span>
                )}
                <Icon name="chevron" />
            </button>
        );
    };
    return (
        <div className="arch-cards">
            {visible.map(c => card(c))}
            {more > 0 && (
                <div className="arch-more">
                    <button
                        ref={trigger}
                        title={label}
                        aria-label={label}
                        aria-expanded={expanded}
                        onClick={() => setExpanded(!expanded)}
                    >
                        +{more}
                    </button>
                    {expanded && (
                        <div className="arch-list" ref={panel} role="dialog" aria-label={label}>
                            {ordered.map(c => card(c, true))}
                            <button onClick={() => acknowledge(ordered)}>{t(lang, 'arch.ackAll')}</button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
