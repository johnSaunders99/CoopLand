import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeQuote } from '../shared/attachments';
import { splitLines, type LineDiff, type Removed } from '../shared/diff-lines';
import { tr } from '../shared/i18n';

type Span = { anchor: number; cursor: number };
export type QuoteHandler = (quote: CodeQuote, fresh: boolean) => void;

// Both native text selections and gutter selections quote complete lines, not line numbers,
// diff markup or the text in an expanded deletion.
export function lineQuote(lines: string[], selection: Span) {
    const start = Math.min(selection.anchor, selection.cursor);
    const end = Math.max(selection.anchor, selection.cursor);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > lines.length) return;
    return { start, end, text: lines.slice(start - 1, end).join('\n') };
}

export function changeStarts(diff?: LineDiff) {
    if (!diff) return [];
    const starts = new Set(diff.removed.map(r => r.at));
    diff.marks.forEach((mark, i) => {
        if (mark && !diff.marks[i - 1]) starts.add(i);
    });
    return [...starts].sort((a, b) => a - b);
}

function Gone({ r }: { r: Removed }) {
    const [open, setOpen] = useState(false);
    return (
        <div className={'code-gone' + (r.replaced ? ' replaced' : '')} data-testid="removed-lines">
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
                {(open ? '▾ − ' : '▸ − ') +
                    tr(r.replaced ? 'files.replaced' : 'files.removed', { n: r.lines.length })}
            </button>
            {open && <pre>{r.lines.join('\n')}</pre>}
        </div>
    );
}

function lineAt(host: HTMLElement, node: Node | null) {
    const el = node instanceof Element ? node : node?.parentElement;
    const row = el?.closest<HTMLElement>('[data-line]');
    return row && host.contains(row) ? Number(row.dataset.line) : 0;
}

export function Code({
    text,
    diff,
    deleted,
    wrap,
    thread,
    path,
    scope,
    focus,
    quote,
}: {
    text: string;
    diff?: LineDiff;
    deleted?: boolean;
    wrap: boolean;
    thread: string;
    path: string;
    scope: string;
    focus?: { line?: number };
    quote?: QuoteHandler;
}) {
    const host = useRef<HTMLDivElement>(null),
        lines = useMemo(() => splitLines(text), [text]),
        gone = useMemo(() => new Map((diff?.removed ?? []).map(r => [r.at, r])), [diff]),
        starts = useMemo(() => changeStarts(diff), [diff]);
    const [hunk, setHunk] = useState(0),
        [selection, select] = useState<Span>(),
        [note, setNote] = useState(''),
        [stale, setStale] = useState(false),
        [checking, setChecking] = useState(false);
    const drag = useRef<number>();
    const selectable = !!quote && !deleted;
    const lineHint = selectable ? tr('panel.selectLine') : undefined;
    const scroll = (at: number, removal = false) => {
        const el = host.current;
        if (!el) return;
        const marker = removal && el.querySelector('[data-gone="' + at + '"]');
        (marker || el.querySelector('[data-line="' + (at + 1) + '"]'))?.scrollIntoView({ block: 'center' });
    };
    useEffect(() => {
        const i = focus?.line;
        if (i && i > 0 && i <= lines.length) {
            scroll(i - 1);
            setHunk(Math.max(0, starts.filter(a => a <= i - 1).length - 1));
        } else {
            if (starts.length) scroll(starts[0], true);
            setHunk(0);
        }
    }, [focus, starts, lines]);
    const jump = (step: number) => {
        const next = (hunk + step + starts.length) % starts.length;
        scroll(starts[next], true);
        setHunk(next);
    };
    const captureText = useCallback(() => {
        const el = host.current,
            s = window.getSelection();
        if (!el || !s || s.isCollapsed || !s.rangeCount || drag.current) return;
        const range = s.getRangeAt(0);
        const anchor = lineAt(el, range.startContainer);
        let cursor = lineAt(el, range.endContainer);
        if (!anchor || !cursor) return;
        // A selection ending just before the next line should not include it.
        if (cursor > anchor && range.endOffset === 0) cursor--;
        select(old => (old?.anchor === anchor && old.cursor === cursor ? old : { anchor, cursor }));
    }, []);
    useEffect(() => {
        if (!selectable) return;
        // Touch selection handles can keep moving after pointerup.
        document.addEventListener('selectionchange', captureText);
        return () => document.removeEventListener('selectionchange', captureText);
    }, [selectable, captureText]);
    const press = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!selectable || e.button !== 0 || !e.isPrimary) return;
        const cursor = lineAt(e.currentTarget, e.target as Node);
        if (!cursor) return;
        if (!(e.target as Element).closest('.ln')) return;
        e.preventDefault();
        const anchor = e.shiftKey && selection ? selection.anchor : cursor;
        drag.current = anchor;
        window.getSelection()?.removeAllRanges();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        select({ anchor, cursor });
    };
    const move = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!drag.current) return;
        const el = e.currentTarget,
            rect = el.getBoundingClientRect();
        if (e.clientY < rect.top + 18) el.scrollBy(0, -18);
        if (e.clientY > rect.bottom - 18) el.scrollBy(0, 18);
        const y = Math.max(rect.top + 2, Math.min(rect.bottom - 16, e.clientY));
        const cursor = lineAt(el, document.elementFromPoint(rect.left + 10, y));
        if (cursor && cursor !== selection?.cursor) select({ anchor: drag.current, cursor });
    };
    const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!selectable || e.target !== e.currentTarget || !lines.length) return;
        if (e.key === 'Escape') {
            select(undefined);
            window.getSelection()?.removeAllRanges();
            return;
        }
        if (!['ArrowUp', 'ArrowDown', ' ', 'Enter', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        const base = Math.max(
            1,
            Math.min(lines.length, selection?.cursor ?? focus?.line ?? (starts[hunk] ?? 0) + 1),
        );
        const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        const cursor =
            e.key === 'Home'
                ? 1
                : e.key === 'End'
                  ? lines.length
                  : Math.max(1, Math.min(lines.length, base + delta));
        select({ anchor: e.shiftKey ? (selection?.anchor ?? base) : cursor, cursor });
        scroll(cursor - 1);
    };
    const insert = async (fresh: boolean) => {
        if (!selection || !quote || checking) return;
        const part = lineQuote(lines, selection);
        if (!part) return;
        setChecking(true);
        try {
            if (!scope) {
                const now = await window.coop.projectView.read(thread, path);
                if (!host.current) return;
                if (now.text !== text) {
                    setStale(true);
                    return;
                }
            }
            quote({ ...part, path, note: note.trim(), ...(scope ? { turn: scope } : {}) }, fresh);
            select(undefined);
            setNote('');
            window.getSelection()?.removeAllRanges();
        } catch {
            setStale(true);
        } finally {
            setChecking(false);
        }
    };
    const first = selection && Math.min(selection.anchor, selection.cursor),
        last = selection && Math.max(selection.anchor, selection.cursor);
    // Typing an annotation must not re-render every line of the open file.
    const rows = useMemo(() => {
        const at = (i: number) => {
            const r = gone.get(i);
            return (
                r && (
                    <div data-gone={i}>
                        <Gone r={r} />
                    </div>
                )
            );
        };
        return (
            <>
                {lines.map((l, i) => (
                    <React.Fragment key={i}>
                        {at(i)}
                        <div
                            className="code-line"
                            data-line={i + 1}
                            data-mark={deleted ? 'deleted' : diff?.marks[i]}
                            data-selected={(first && last && i + 1 >= first && i + 1 <= last) || undefined}
                            data-target={(!first && focus?.line === i + 1) || undefined}
                        >
                            <span className="ln" title={lineHint}>
                                {i + 1}
                            </span>
                            <code>{l || ' '}</code>
                        </div>
                    </React.Fragment>
                ))}
                {at(lines.length)}
            </>
        );
    }, [lines, gone, deleted, diff, first, last, focus, lineHint]);
    return (
        <>
            {starts.length > 1 && (
                <div className="files-jump">
                    <button
                        title={tr('panel.previous')}
                        aria-label={tr('panel.previous')}
                        onClick={() => jump(-1)}
                    >
                        ↑
                    </button>
                    <span>
                        {hunk + 1} / {starts.length}
                    </span>
                    <button title={tr('panel.next')} aria-label={tr('panel.next')} onClick={() => jump(1)}>
                        ↓
                    </button>
                </div>
            )}
            <div
                ref={host}
                className={'code' + (wrap ? ' wrap' : '')}
                data-testid="file-code"
                tabIndex={0}
                aria-label={selectable ? tr('panel.selectLine') : path}
                onKeyDown={key}
                onPointerDown={press}
                onPointerMove={move}
                onLostPointerCapture={() => {
                    drag.current = undefined;
                }}
                onPointerUp={() => {
                    if (!drag.current && selectable) captureText();
                    drag.current = undefined;
                }}
            >
                {rows}
                {!lines.length && <p className="panel-note">{tr('files.emptyFile')}</p>}
            </div>
            {selectable && selection && (
                <div className="files-quote">
                    <textarea
                        rows={2}
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        disabled={checking}
                        placeholder={tr('panel.note')}
                        aria-label={tr('panel.note')}
                        onKeyDown={e => {
                            if (e.key === 'Escape') select(undefined);
                        }}
                    />
                    {stale && <small role="alert">{tr('panel.changed')}</small>}
                    <div>
                        <small>
                            L{first}
                            {first !== last ? '–' + last : ''}
                        </small>
                        <button
                            className="primary"
                            data-testid="file-quote"
                            disabled={stale || checking}
                            onClick={() => void insert(false)}
                        >
                            {tr('panel.quote')}
                        </button>
                        <button
                            data-testid="file-quote-new"
                            disabled={stale || checking}
                            onClick={() => void insert(true)}
                        >
                            {tr('thread.new')}
                        </button>
                        <button
                            aria-label={tr('chat.close')}
                            onClick={() => {
                                select(undefined);
                                setNote('');
                                window.getSelection()?.removeAllRanges();
                            }}
                        >
                            ✕
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
