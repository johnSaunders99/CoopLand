import { countText } from '../shared/i18n';
import { language as activeLang } from '../shared/i18n';
import { locale } from '../shared/i18n/format';
import { tr } from '../shared/i18n';
import React from 'react';
import type { Task, Attempt } from '../shared/tasks';
import { status, taskThreadLog, terminal } from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { cumulative, display, ledger } from './ledger';
export const color = (s: Snapshot, i: string) =>
    'var(--isle-' +
    (Math.max(
        0,
        s.settings.islands.findIndex(x => x.id === i),
    ) %
        6) +
    ')';
import { axisTicks, shortLane } from './time-axis';
export { axisTicks, shortLane } from './time-axis';
import { TimelineDetail } from './timeline-detail';
export function Timeline({
    t,
    s,
    now,
    open,
    assignments = t.assignments,
    visible = true,
}: {
    t: Task;
    assignments?: Task['assignments'];
    visible?: boolean;
    s: Snapshot;
    now: number;
    open: (id: string, turn?: string) => void;
}) {
    const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
    const baseId = React.useId();
    // A closed <details> hides the SVG but React would still rebuild every historical point.
    // Keep lane selection across toggles without retaining the chart or a stale snapshot.
    if (!visible) return null;
    const time = new Intl.DateTimeFormat(locale(activeLang()), {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).format;
    const threads = s.state.threads.filter(th => th.task === t.id);
    const log = (id: string) => taskThreadLog(t, id, s.logs[id]);
    const from = t.approvedAt ?? t.createdAt;
    const end = Math.max(
        from + 1,
        !t.assignments.length ||
            t.assignments.some(a => !terminal(status(t, a))) ||
            threads.some(th => ledger(log(th.id)).busy)
            ? now
            : 0,
        ...threads.map(
            th =>
                log(th.id)
                    .filter(e => e.kind !== 'checkpoint' && e.kind !== 'restore')
                    .at(-1)?.at || 0,
        ),
    );
    const X = (n: number) => 140 + 620 * Math.max(0, Math.min(1, (n - from) / (end - from)));
    // Filter lanes only: the time axis and cumulative usage still describe the entire task.
    const lanes = assignments.map(a => ({
        id: a.id,
        name: a.key + ' ' + a.title,
        island: a.island,
        runs: a.attempts,
        wait: true,
    }));
    if (t.coordinator?.thread)
        lanes.push({
            id: 'coordinator',
            name: tr('inbox.coordinator'),
            island: t.coordinator.island,
            wait: false,
            runs: [
                {
                    thread: t.coordinator.thread,
                    turns: [
                        ...new Set(
                            ledger(log(t.coordinator.thread))
                                .changes.filter(e => e.turnId)
                                .map(e => e.turnId!),
                        ),
                    ],
                    startedAt: from,
                } as Attempt,
            ],
        });
    const { series: ids, steps } = cumulative(t, s);
    const seriesColor = (id: string) => (id === 'coordinator' ? 'var(--coordinator-series)' : color(s, id));
    const max = steps.reduce(
        (m, p) =>
            Math.max(
                m,
                [...p.values.values()].reduce((a, b) => a + b, 0),
            ),
        1,
    );
    // Keep the original overview in one SVG until a disclosure splits it.
    const blocks: (typeof lanes)[] = [];
    let block: typeof lanes = [];
    for (const lane of lanes) {
        block.push(lane);
        if (expanded.has(lane.id)) {
            blocks.push(block);
            block = [];
        }
    }
    if (block.length || !blocks.length) blocks.push(block);
    return (
        <section className="panel">
            <h3>{tr('timeline.executionTimeline')}</h3>
            {blocks.map((group, bi) => {
                const last = group.at(-1),
                    detailId = baseId + '-' + last?.id;
                return (
                    <React.Fragment key={last?.id ?? 'empty'}>
                        <svg
                            className="timeline"
                            viewBox={'0 0 800 ' + (32 + group.length * 42)}
                            role="group"
                            aria-label={tr('timeline.assignmentTimeline')}
                        >
                            <defs>
                                <pattern
                                    id={baseId + '-hatch-' + bi}
                                    width="5"
                                    height="5"
                                    patternUnits="userSpaceOnUse"
                                >
                                    <path d="M0 5L5 0" stroke="var(--muted)" />
                                </pattern>
                            </defs>
                            {axisTicks(from, end).map(p => (
                                <text key={p.at} x={X(p.at)} y="14" textAnchor="middle">
                                    {p.label}
                                </text>
                            ))}
                            {group.map((l, j) => {
                                const y = 32 + j * 42;
                                const toggle = () =>
                                    setExpanded(prev => {
                                        const next = new Set(prev);
                                        if (next.has(l.id)) next.delete(l.id);
                                        else next.add(l.id);
                                        return next;
                                    });
                                return (
                                    <g key={l.id}>
                                        <g
                                            role="button"
                                            tabIndex={0}
                                            className="lane-toggle"
                                            aria-label={tr('detail.name', { name: l.name })}
                                            aria-expanded={expanded.has(l.id)}
                                            aria-controls={baseId + '-' + l.id}
                                            onClick={toggle}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    toggle();
                                                }
                                            }}
                                        >
                                            <rect x="1" y={y - 5} width="19" height="22" rx="3" />
                                            <text x="5" y={y + 10}>
                                                {expanded.has(l.id) ? '▾' : '▸'}
                                            </text>
                                        </g>
                                        <text x="24" y={y + 10}>
                                            <title>{l.name}</title>
                                            {shortLane(l.name)}
                                        </text>
                                        {l.wait && (
                                            <rect
                                                x="140"
                                                y={y}
                                                width={X(l.runs[0]?.startedAt ?? end) - 140}
                                                height="12"
                                                fill={'url(#' + baseId + '-hatch-' + bi + ')'}
                                            >
                                                <title>
                                                    {tr('timeline.waitInterval', {
                                                        from: time(from),
                                                        to: time(l.runs[0]?.startedAt ?? end),
                                                    })}
                                                </title>
                                            </rect>
                                        )}
                                        {l.runs.map((r, i) => {
                                            const turns = new Set(r.turns);
                                            const ev = ledger(log(r.thread)).changes.filter(e =>
                                                turns.has(e.turnId!),
                                            );
                                            let start = 0,
                                                turn = '',
                                                busy = false;
                                            const pending = new Set<string>();
                                            const parts: React.ReactNode[] = [];
                                            function segment(to: number) {
                                                if (!busy || to < from) return;
                                                const label = pending.size
                                                        ? tr('task.awaitingApproval')
                                                        : tr('timeline.inProgress'),
                                                    id = turn;
                                                parts.push(
                                                    <rect
                                                        key={parts.length}
                                                        x={X(start)}
                                                        y={y}
                                                        width={Math.max(1, X(to) - X(start))}
                                                        height="12"
                                                        strokeDasharray={pending.size ? '2 2' : undefined}
                                                        stroke={pending.size ? 'var(--tone-wait)' : 'none'}
                                                        fill={
                                                            pending.size
                                                                ? 'color-mix(in srgb, var(--tone-wait) 35%, transparent)'
                                                                : seriesColor(
                                                                      l.wait ? l.island : 'coordinator',
                                                                  )
                                                        }
                                                        role="button"
                                                        tabIndex={0}
                                                        aria-label={label + ' ' + time(start)}
                                                        onKeyDown={e => {
                                                            if (e.key === 'Enter') open(r.thread, id);
                                                        }}
                                                        onClick={() => open(r.thread, id)}
                                                    >
                                                        <title>
                                                            {label + ' · ' + time(start) + '–' + time(to)}
                                                        </title>
                                                    </rect>,
                                                );
                                            }
                                            for (const e of ev) {
                                                if (e.kind === 'turn.started') {
                                                    turn = e.turnId!;
                                                    start = e.at;
                                                    busy = true;
                                                    pending.clear();
                                                } else if (
                                                    e.kind === 'approval.requested' ||
                                                    e.kind === 'approval.resolved'
                                                ) {
                                                    segment(e.at);
                                                    start = e.at;
                                                    if (e.kind === 'approval.requested')
                                                        pending.add(e.data.id);
                                                    else pending.delete(e.data.id);
                                                } else if (e.kind === 'turn.ended') {
                                                    segment(e.at);
                                                    busy = false;
                                                }
                                            }
                                            segment(end);
                                            return (
                                                <g key={i}>
                                                    {parts}
                                                    {r.n && (
                                                        <>
                                                            <path
                                                                d={
                                                                    'M' +
                                                                    X(r.startedAt) +
                                                                    ' ' +
                                                                    (y - 3) +
                                                                    'v18'
                                                                }
                                                                stroke="currentColor"
                                                            />
                                                            <text x={Math.min(725, X(r.startedAt))} y={y - 4}>
                                                                {countText('count.attempt', r.n)}
                                                            </text>
                                                        </>
                                                    )}
                                                    {r.endedAt && (
                                                        <text x={X(r.endedAt)} y={y + 24}>
                                                            {
                                                                {
                                                                    paused: 'Ⅱ',
                                                                    completed: '✓',
                                                                    missing: '!',
                                                                    failed: '✗',
                                                                    stopped: '■',
                                                                    superseded: '↪',
                                                                    running: '',
                                                                }[r.previousStatus ?? r.status]
                                                            }
                                                        </text>
                                                    )}
                                                </g>
                                            );
                                        })}
                                    </g>
                                );
                            })}
                        </svg>
                        {last && expanded.has(last.id) && (
                            <TimelineDetail
                                id={detailId}
                                name={last.name}
                                runs={last.runs}
                                s={s}
                                now={now}
                                open={open}
                            />
                        )}
                    </React.Fragment>
                );
            })}
            {lanes
                .filter(l => !expanded.has(l.id))
                .map(l => (
                    <div key={l.id} id={baseId + '-' + l.id} hidden />
                ))}
            <small>{tr('timeline.hatchingWaitingIslandColorRunningAmberApproval')}</small>
            <h4>{tr('timeline.reportedTokenTotals')}</h4>
            <svg viewBox="0 0 800 85" className="timeline" aria-label={tr('timeline.tokensByIsland')}>
                <text x="4" y="12">
                    {max.toLocaleString(locale(activeLang()))}
                </text>
                <text x="4" y="78">
                    0
                </text>
                {steps.length > 0 &&
                    ids.map((is, i) => {
                        const bound = (p: (typeof steps)[number], top: boolean) =>
                            78 -
                            (72 *
                                ids
                                    .slice(0, i + (top ? 1 : 0))
                                    .reduce((n, x) => n + (p.values.get(x.id) || 0), 0)) /
                                max;
                        const line = (top: boolean) =>
                            steps.reduce((a, p) => a + ' H' + X(p.at) + ' V' + bound(p, top), 'M140 78') +
                            ' H760';
                        const lower = steps
                            .map((p, j) => ' H' + X(p.at) + ' V' + (j ? bound(steps[j - 1], false) : 78))
                            .reverse()
                            .join('');
                        return (
                            <path
                                key={is.id}
                                fill={seriesColor(is.id)}
                                d={line(true) + ' V' + bound(steps.at(-1)!, false) + lower + ' Z'}
                            />
                        );
                    })}
                {steps.map((p, i) => (
                    <rect
                        key={i}
                        x={X(p.at)}
                        y="0"
                        width={Math.max(1, X(steps[i + 1]?.at ?? end) - X(p.at))}
                        height="80"
                        fill="transparent"
                    >
                        <title>
                            {time(p.at) +
                                ' · ' +
                                ids
                                    .map(is => is.name + ' ' + (p.values.get(is.id) || 0))
                                    .join(tr('engine.separator226'))}
                        </title>
                    </rect>
                ))}
            </svg>
            <div className="chartkey">
                {ids.map(i => (
                    <small key={i.id}>
                        <i style={{ background: seriesColor(i.id) }} />
                        {i.name} · {display(i.total)}
                    </small>
                ))}
                {ids.every(i => i.total == null) && <small>{tr('timeline.noReportedUsageYet')}</small>}
            </div>
        </section>
    );
}
