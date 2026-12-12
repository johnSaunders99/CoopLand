import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { timelineDetail, mergeMarks, viewport, type Span, type ToolSpan } from '../shared/timeline-detail';
import type { Snapshot } from '../shared/types';
import type { Attempt } from '../shared/tasks';
import { language, text } from '../shared/i18n';
import { num } from '../shared/i18n/format';
import { useT } from './language';
import { axisTicks, shortLane } from './time-axis';
import './timeline-detail.css';

const statuses: Record<string, string> = {
    completed: 'chat.done',
    failed: 'relay.unexpectedExit',
    interrupted: 'inbox.stopped',
    limit: 'stats.limit',
    running: 'timeline.inProgress',
};
const labelWidth = 118,
    gap = 22;
const bounded = (n: number) => Math.min(1, Math.max(0, n));
export function TimelineDetail({
    s,
    runs,
    now,
    open,
    name,
    id,
}: {
    s: Snapshot;
    runs: Attempt[];
    now: number;
    name: string;
    id: string;
    open: (thread: string, turn: string) => void;
}) {
    const t = useT(),
        lang = language(),
        clip = useId();
    // A task index may be republished even when its attempt membership is unchanged.
    const membership = JSON.stringify(runs.map(r => [r.thread, r.turns])),
        acp = JSON.stringify(
            s.state.threads
                .filter(th => s.settings.islands.some(i => i.id === th.island && i.provider === 'acp'))
                .map(th => th.id),
        );
    const d = useMemo(
        () => timelineDetail(s.logs, runs, new Set<string>(JSON.parse(acp))),
        [s.logs, membership, acp],
    );
    const box = useRef<HTMLDivElement>(null),
        svg = useRef<SVGSVGElement>(null);
    const [width, W] = useState(680),
        [window, V] = useState<Span | null>(null);
    useLayoutEffect(() => {
        const el = box.current!;
        const read = () => W(Math.max(labelWidth + 2, el.clientWidth));
        read();
        const obs = new ResizeObserver(read);
        obs.observe(el);
        return () => obs.disconnect();
    }, []);
    const plot = width - labelWidth - 10;
    const full = {
        start: d.turns[0]?.start ?? now,
        end: d.turns.reduce(
            (n, r) => Math.max(n, Number.isFinite(r.end) ? r.end : now),
            (d.turns[0]?.start ?? now) + 1,
        ),
    };
    const view = window ? viewport(full, plot, window.start, window.end - window.start) : full,
        span = view.end - view.start;
    function zoom(factor: number, fraction = 0.5) {
        const next = viewport(full, plot, view.start, span * factor),
            size = next.end - next.start;
        V(viewport(full, plot, view.start + (span - size) * fraction, size));
    }
    const wheel = useRef<(e: WheelEvent) => void>(() => {});
    wheel.current = e => {
        e.preventDefault();
        zoom(
            e.deltaY < 0 ? 0.7 : 1 / 0.7,
            bounded((e.clientX - svg.current!.getBoundingClientRect().left - labelWidth) / plot),
        );
    };
    useEffect(() => {
        const el = svg.current;
        if (!el) return;
        const fn = (e: WheelEvent) => wheel.current(e);
        el.addEventListener('wheel', fn, { passive: false });
        return () => el.removeEventListener('wheel', fn);
    }, [!!d.turns.length]);
    const drag = useRef<{ x: number; start: number; span: number } | null>(null),
        moved = useRef(false);
    const x = (at: number) => labelWidth + (plot * (at - view.start)) / span;
    const seconds = (ms: number) =>
        t('count.elapsedSeconds.other', { n: num(lang, Math.round(ms / 100) / 10) });
    const turnTitle = (i: number) =>
        t('detail.turn', { n: i + 1, status: t(statuses[d.turns[i].status] ?? 'file.unknown') });
    const lanes: React.ReactNode[] = [];
    let y = 30;
    function row(label: string, rows: number, draw: (at: number) => React.ReactNode) {
        const top = y;
        y += rows * gap;
        lanes.push(
            <g key={top}>
                <line className="gridline" x1="0" x2={width} y1={top - 3} y2={top - 3} />
                <text x="4" y={top + 12}>
                    <title>{label}</title>
                    {shortLane(label)}
                </text>
                <g clipPath={'url(#' + clip + ')'}>{draw(top)}</g>
            </g>,
        );
    }
    function rect(b: Span, at: number, kind: string, title: string, key: React.Key, action?: () => void) {
        const end = Math.min(b.end, view.end),
            start = Math.max(b.start, view.start);
        if (end < start) return null;
        return (
            <rect
                key={key}
                className={kind}
                x={x(start)}
                y={at}
                width={Math.max(1.5, x(end) - x(start))}
                height="15"
                rx="2"
                role={action ? 'button' : undefined}
                tabIndex={action ? 0 : undefined}
                aria-label={action ? title : undefined}
                onClick={
                    action
                        ? () => {
                              if (!moved.current) action();
                          }
                        : undefined
                }
                onKeyDown={
                    action
                        ? e => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  action();
                              }
                          }
                        : undefined
                }
            >
                <title>{title}</title>
            </rect>
        );
    }
    const marks = (times: number[], at: number) =>
        mergeMarks(times, view, plot).map(p => (
            <rect
                className="call-mark"
                key={p.x}
                x={labelWidth + p.x}
                width={p.n === 1 ? 1 : 3}
                y={at}
                height={15}
            >
                <title>{t('detail.calls', { n: p.n })}</title>
            </rect>
        ));
    const bars = (tools: ToolSpan[], top: number) =>
        tools.map(b =>
            rect(
                b,
                top + gap * b.row,
                'tool-span type-' + b.data.type,
                text(lang, b.data, 'title') +
                    ' · ' +
                    seconds((Number.isFinite(b.end) ? b.end : now) - b.start),
                b.key,
            ),
        );
    row(t('ledger.turn'), 1, top =>
        d.turns.map((r, i) => {
            const title = turnTitle(i),
                left = x(Math.max(view.start, r.start)),
                right = x(Math.min(view.end, r.end));
            return (
                <g key={i}>
                    {rect(r, top, 'turn-span', title, i, () => open(r.thread, r.id))}
                    {right - left > title.length * 8 + 8 && (
                        <text className="turn-text" x={left + 4} y={top + 12}>
                            {title}
                        </text>
                    )}
                </g>
            );
        }),
    );
    row(t('chat.model'), 1, top => marks(d.main.calls, top));
    row(t('detail.tools'), d.main.rows, top => bars(d.main.tools, top));
    row(t('detail.approvals'), 1, top =>
        d.approvals.map((b, i) =>
            rect(
                b,
                top,
                'approval-span',
                t('task.awaitingApproval') +
                    ' · ' +
                    seconds((Number.isFinite(b.end) ? b.end : now) - b.start),
                i,
            ),
        ),
    );
    for (const a of d.agents)
        row(a.name, a.rows, top => (
            <>
                {bars(a.tools, top)}
                {marks(a.calls, top)}
            </>
        ));
    return (
        <section
            id={id}
            className="timeline-detail"
            aria-label={t('detail.name', { name })}
            tabIndex={0}
            onKeyDown={e => {
                if (['+', '=', '-', '0', 'ArrowRight', 'ArrowLeft'].includes(e.key)) {
                    e.preventDefault();
                    if (e.key === '0') V(null);
                    else if (e.key.startsWith('Arrow'))
                        V(
                            viewport(
                                full,
                                plot,
                                view.start + ((e.key === 'ArrowRight' ? 1 : -1) * span) / 4,
                                span,
                            ),
                        );
                    else zoom(e.key === '-' ? 2 : 0.5);
                }
            }}
        >
            <div className="detail-controls">
                <b>{name}</b>
                <button onClick={() => zoom(0.5)}>{t('detail.zoomIn')}</button>
                <button onClick={() => zoom(2)}>{t('detail.zoomOut')}</button>
                <button onClick={() => V(null)}>{t('detail.reset')}</button>
            </div>
            <div ref={box}>
                {d.turns.length ? (
                    <svg
                        ref={svg}
                        width="100%"
                        height={y}
                        data-span={span}
                        onPointerDown={e => {
                            if (e.button !== 0) return;
                            drag.current = { x: e.clientX, start: view.start, span };
                            moved.current = false;
                        }}
                        onPointerMove={e => {
                            const p = drag.current;
                            if (!p || !e.buttons) return;
                            if (Math.abs(e.clientX - p.x) > 3) {
                                moved.current = true;
                                e.currentTarget.setPointerCapture(e.pointerId);
                                V(
                                    viewport(
                                        full,
                                        plot,
                                        p.start - ((e.clientX - p.x) * p.span) / plot,
                                        p.span,
                                    ),
                                );
                            }
                        }}
                        onPointerUp={() => {
                            drag.current = null;
                        }}
                        onPointerCancel={() => {
                            drag.current = null;
                        }}
                        onPointerLeave={() => {
                            if (!moved.current) drag.current = null;
                        }}
                        onDoubleClick={() => V(null)}
                    >
                        <defs>
                            <clipPath id={clip}>
                                <rect x={labelWidth} width={plot} height={y} />
                            </clipPath>
                        </defs>
                        {axisTicks(view.start, view.end).map(tick => (
                            <text
                                className="detail-tick"
                                key={tick.at}
                                data-at={tick.at}
                                x={x(tick.at)}
                                textAnchor={x(tick.at) > width - 35 ? 'end' : 'middle'}
                                y={15}
                            >
                                {tick.label}
                            </text>
                        ))}
                        {d.pauses.map(
                            (b, i) =>
                                b.end > view.start &&
                                b.start < view.end && (
                                    <rect
                                        className="detail-pause"
                                        key={i}
                                        x={x(Math.max(b.start, view.start))}
                                        y="21"
                                        width={
                                            x(Math.min(b.end, view.end)) - x(Math.max(b.start, view.start))
                                        }
                                        height={y - 21}
                                    >
                                        <title>
                                            {t('detail.pause', {
                                                seconds: num(lang, (b.end - b.start) / 1000),
                                            })}
                                        </title>
                                    </rect>
                                ),
                        )}
                        {lanes}
                    </svg>
                ) : (
                    <small>{t('thread.noData')}</small>
                )}
            </div>
            <div className="detail-turns">
                {d.turns.map((r, i) => (
                    <button key={i} onClick={() => open(r.thread, r.id)}>
                        {turnTitle(i)}
                    </button>
                ))}
            </div>
        </section>
    );
}
