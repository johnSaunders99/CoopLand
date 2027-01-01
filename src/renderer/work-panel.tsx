import { Icon } from './status-badge';
import { Tip } from './tip';
import React, { useEffect, useState } from 'react';
import { currentWork, linkedWorker } from '../shared/work-state';
import type { WorkItem, WorkProcess } from '../shared/work';
import { workName, workTitle } from '../shared/work-title';
import type { Provider, Snapshot, Thread } from '../shared/types';
import { delegatedFigure } from '../shared/island-art';
import { countText, tr } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import { Stop, age, usage, anchor, workerInfo, WorkerApprovals } from './work';
import { Avatar, islandCharacter, workerCharacter } from './chat-chrome';
import { verifyState } from './verify';
import { panelWork, panelSections, stopWork, workerReport, type PanelItem } from './assignment-work';
import { threadWatch } from '../shared/watch';
import type { Card } from './view';

export function StateMark({ w }: { w: WorkItem }) {
    return w.status === 'running' ? (
        <span className="spin" aria-hidden="true" />
    ) : (
        <span className={'work-mark mark-' + w.status} aria-hidden="true">
            {w.status === 'completed' || w.status === 'failed' || w.status === 'stopped' ? (
                <Icon name={w.status === 'completed' ? 'done' : w.status === 'failed' ? 'error' : 'stop'} />
            ) : (
                <i className="ring" />
            )}
        </span>
    );
}
const typeText = (w: WorkItem) => tr(w.taskRef ? 'task.assignment' : 'work.' + w.type);
const statusText = (w: WorkItem) =>
    w.stateLabel ??
    tr(
        w.dismissed
            ? 'work.dismissed'
            : w.workerStatus === 'quota_paused'
              ? 'chat.errorQuota'
              : w.workerStatus === 'awaiting_approval'
                ? 'task.awaitingApproval'
                : 'work.' + w.status,
    );
// 24b: the worker's verification after its last completed turn.
const verifyText = (w: WorkItem) =>
    w.verify ? tr('verify.line', { state: verifyState(w.verify) }) : undefined;
const tools = (w: WorkItem) => (w.usage?.toolUses ? tr('work.tools', { n: w.usage.toolUses }) : undefined);
const firstLine = (text?: string) =>
    text
        ?.split('\n')
        .find(l => l.trim())
        ?.trim()
        .slice(0, 140);
function WorkIcon({ w, s, thread }: { w: WorkItem; s: Snapshot; thread: Thread }) {
    if (w.type === 'command')
        return (
            <span className="work-icon" aria-hidden="true">
                ▣
            </span>
        );
    const child = linkedWorker(s, thread.id, w);
    const target = w.worker ? s.settings.islands.find(i => i.id === (child?.island ?? w.island)) : undefined;
    const role = delegatedFigure(target, child?.options.model || w.model, s.models);
    return (
        <Avatar
            size="sm"
            character={
                role ??
                (child ? islandCharacter(s, child.island) : workerCharacter(s, thread.island, w.model))
            }
            anim={w.status === 'running' ? 'think' : 'idle'}
        />
    );
}
// 24a: where a finished worker's report is: waiting for the parent's next turn, delivered, or needing you.
export function reportText(w: WorkItem, s: Snapshot, thread: Thread) {
    return workerReport(w, s, thread)?.label;
}
export function processText(p?: WorkProcess) {
    if (!p) return '';
    return [
        p.cpu != null && tr('work.cpu', { n: Math.round(p.cpu * 10) / 10 }),
        p.rssKb != null && tr('work.memory', { n: Math.round(p.rssKb / 1024) }),
        p.osPid != null && tr('work.pid', { n: p.osPid }),
    ]
        .filter(Boolean)
        .join(' · ');
}

// One line per subagent or background command in the conversation, like Claude Code's task rows.
export function WorkRow({
    w,
    s,
    thread,
    now,
    provider,
    open,
    openWorker,
    children,
}: {
    w: WorkItem;
    s: Snapshot;
    thread: Thread;
    now: number;
    provider: Provider;
    open: (id: string) => void;
    openWorker: (t: Thread) => void;
    children?: React.ReactNode;
}) {
    w = currentWork(s, thread.id, w);
    const title = workTitle(thread.id, w);
    const info = workerInfo(s, w, thread.id),
        { child } = info;
    const meta =
        w.status === 'running'
            ? [info.activity, info.permission, tools(w), usage(w), age(w, now)]
            : [
                  statusText(w),
                  info.permission,
                  verifyText(w),
                  reportText(w, s, thread),
                  tools(w),
                  usage(w),
                  age(w, now),
                  workName(w, firstLine(w.summary)),
              ];
    const detail = meta.filter(Boolean).join(' · ');
    return (
        <div
            className="work-line"
            id={anchor(thread.id, w.id)}
            data-status={w.status}
            data-testid="work-line"
        >
            <button className="work-open" title={title} onClick={() => open(w.id)}>
                <WorkIcon w={w} s={s} thread={thread} />
                <StateMark w={w} />
                <b>{typeText(w)}</b>
                <span className="work-title">{title}</span>
                <span className="work-meta" title={detail}>
                    {detail}
                </span>
            </button>
            {child && (
                <button className="worker-open" onClick={() => openWorker(child)}>
                    {tr('collab.open')}
                </button>
            )}
            <Stop w={w} thread={thread.id} provider={provider} />
            <WorkerApprovals s={s} info={info} />
            {children}
        </div>
    );
}

function hasWorkAnchor(cards: Card[], threadId: string, target: string): boolean {
    for (const c of cards) {
        if (c.kind === 'work' && anchor(threadId, c.d.id) === target) return true;
        if (c.children?.length && hasWorkAnchor(c.children, threadId, target)) return true;
    }
    return false;
}

// Collapsible summary for 2+ adjacent completed work items in the same turn and parent level.
// Children remain anchored inside the native details element so deep links unfold and locate them.
export function WorkRun({
    jobs,
    threadId,
    revealAnchor,
    renderWork,
}: {
    jobs: Card[];
    threadId: string;
    revealAnchor?: string;
    renderWork: (c: Card) => React.ReactNode;
}) {
    const targeted = !!revealAnchor && hasWorkAnchor(jobs, threadId, revealAnchor);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (targeted) setOpen(true);
    }, [targeted, revealAnchor]);
    const label = countText('work.completedGroup', jobs.length);
    const preview =
        workName(jobs.at(-1)?.d ?? {}, firstLine(jobs.at(-1)?.d.summary)) ||
        jobs
            .map(c => workTitle(threadId, c.d))
            .filter(Boolean)
            .slice(-3)
            .join(' · ');
    const expanded = open || targeted;
    return (
        <details
            className="work-run"
            data-testid="work-run"
            open={expanded}
            onToggle={e => setOpen(e.currentTarget.open)}
        >
            <summary title={[label, preview].filter(Boolean).join(' · ')}>
                <Icon name="chevron" />
                <span className="work-mark mark-completed" aria-hidden="true">
                    <Icon name="done" />
                </span>
                <span className="work-run-title">{label}</span>
                {preview && <span className="work-meta">{preview}</span>}
            </summary>
            <div className="work-run-body">{jobs.map(renderWork)}</div>
        </details>
    );
}

const pageSize = 20;
const groupPage = 6;
export type WorkHistory = Record<string, number>;

// Paginate summaries and their contents independently. Pin deep links outside
// the current page instead of eagerly mounting the entire history up to them.
export function workPage<T>(items: T[], count: number, selected?: T) {
    const page = items.slice(0, count);
    if (selected && !page.includes(selected)) page.push(selected);
    return page;
}

export function WorkPanel({
    s,
    thread,
    provider,
    now,
    selected,
    select,
    close,
    detail,
    openThread,
    locate,
    history = {},
    setHistory,
    openTask,
    reveal,
    answer,
}: {
    s: Snapshot;
    thread: Thread;
    provider: Provider;
    now: number;
    selected?: string;
    select: (id: string) => void;
    close: () => void;
    detail: (id: string) => React.ReactNode;
    openThread: (t: Thread) => void;
    locate?: number;
    history?: WorkHistory;
    setHistory: (next: WorkHistory) => void;
    openTask: (ref: NonNullable<WorkItem['taskRef']>) => void;
    reveal: (id: string) => void;
    answer: (id: string) => void;
}) {
    const items = React.useMemo(() => panelWork(s, thread), [s, thread]),
        sections = React.useMemo(() => panelSections(items, s.logs[thread.id] ?? []), [items, s, thread]);
    // Stop and process polling are based on provider execution, never the row's section.
    const running = items.filter(w => w.status === 'running' && w.workerStatus !== 'resuming');
    const [procs, setProcs] = useState<Record<string, WorkProcess>>({}),
        [procError, setProcError] = useState(''),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        [output, setOutput] = useState<Record<string, string>>({});
    const polling = provider === 'codex' && running.some(w => w.type === 'command');
    useEffect(() => {
        if (!polling) return;
        let live = true;
        const read = () =>
            window.coop.workProcesses(thread.id).then(
                rows => {
                    if (live) {
                        setProcs(Object.fromEntries(rows.map(r => [r.id, r])));
                        setProcError('');
                    }
                },
                e => {
                    if (live)
                        setProcError(
                            String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /, ''),
                        );
                },
            );
        void read();
        const h = setInterval(read, 3000);
        return () => {
            live = false;
            clearInterval(h);
        };
    }, [polling, thread.id]);
    const stopAll = async () => {
        setBusy(true);
        setError('');
        for (const w of running) {
            try {
                await stopWork(thread.id, w);
            } catch (e) {
                setError(String(e));
            }
        }
        setBusy(false);
    };
    const dismissable = (w: WorkItem) =>
        w.status === 'running' &&
        !w.worker &&
        (provider === 'acp' ||
            !!w.controlError ||
            (provider === 'codex' && w.type === 'command' && !!procError));
    const current = items.find(w => w.id === selected);
    const child = current && linkedWorker(s, thread.id, current);
    const target = React.useRef<HTMLButtonElement>(null);
    const group = current && sections.history.find(g => g.items.includes(current));
    const groups = workPage(sections.history, history.groups ?? groupPage, group);
    useEffect(() => {
        target.current?.scrollIntoView({ block: 'nearest' });
    }, [selected, locate, current?.section, group?.key]);
    const row = (w: PanelItem) => {
        const worker = linkedWorker(s, thread.id, w);
        const watch =
            w.section === 'running' && w.status === 'running' && worker
                ? threadWatch(s, worker, now)
                : undefined;
        const activity =
            watch && ['running', 'quiet', 'stuck', 'loop'].includes(watch.state)
                ? watch.label
                : workName(w, w.activity);
        const description = [
            typeText(w),
            w.section !== 'closed' && w.round?.label,
            activity && w.section === 'running' ? activity : statusText(w),
            w.section === 'waiting' && w.taskRef && activity,
        ]
            .filter(Boolean)
            .join(' · ');
        return (
            <div
                key={w.id}
                className={'panel-item' + (w.id === selected ? ' on' : '')}
                data-testid="panel-item"
                data-status={w.status}
                data-work={w.id}
            >
                <button
                    className="panel-pick"
                    ref={w.id === selected ? target : undefined}
                    title={w.title}
                    aria-pressed={w.id === selected}
                    onClick={() => select(w.id)}
                >
                    <WorkIcon w={w} s={s} thread={thread} />
                    <span>
                        <b>{w.title}</b>
                        <small>{description}</small>
                    </span>
                </button>
                <span className="panel-actions">
                    {w.request && (
                        <button onClick={() => answer(w.request!.id)}>{tr('inbox.needsAttention')}</button>
                    )}
                    {!w.request && w.taskRef && w.section === 'attention' && (
                        <button onClick={() => openTask(w.taskRef!)}>{tr('inbox.openTask')}</button>
                    )}
                    <Stop w={w} thread={thread.id} provider={provider} />
                    {dismissable(w) && (
                        <Tip text={tr('work.dismissHint')}>
                            <button
                                onClick={() =>
                                    window.coop
                                        .workAction(thread.id, w.id, 'dismiss')
                                        .catch(e => setError(String(e)))
                                }
                            >
                                {tr('work.dismiss')}
                            </button>
                        </Tip>
                    )}
                </span>
            </div>
        );
    };
    return (
        <section
            className="work-panel"
            role="complementary"
            data-testid="work-panel"
            aria-label={tr('work.panel')}
        >
            <div className="panel-head">
                <h2>{tr('work.panel')}</h2>
                <span className="grow" />
                {running.length > 0 && (
                    <button disabled={busy} onClick={stopAll}>
                        {tr('work.stopAll')}
                    </button>
                )}
                <Tip text={tr('chat.close')}>
                    <button className="flow-icon" type="button" aria-label={tr('chat.close')} onClick={close}>
                        <Icon name="error" />
                    </button>
                </Tip>
            </div>
            {thread.relayTo && (
                <p className="panel-note">
                    {tr('relay.oldSegment', {
                        island: s.settings.islands.find(i => i.id === thread.island)?.name ?? '',
                    })}
                </p>
            )}
            {(error || procError) && (
                <p className="panel-note" role="alert">
                    {error || procError}
                </p>
            )}
            <div className="panel-list">
                {!items.length && <p className="panel-note">{tr('work.none')}</p>}
                {(
                    [
                        ['attention', 'inbox.needsAttention'],
                        ['running', 'work.running'],
                        ['waiting', 'work.waiting'],
                    ] as const
                ).map(
                    ([key, label]) =>
                        sections[key].length > 0 && (
                            <section key={key} data-section={key}>
                                <h3>
                                    {tr(label)} · {sections[key].length}
                                </h3>
                                {sections[key].map(row)}
                            </section>
                        ),
                )}
                {sections.closed.length > 0 && (
                    <section className="panel-history" data-section="closed">
                        <h3>
                            {tr('work.closed')} · {sections.closed.length}
                        </h3>
                        {sections.closed.length === items.length && !sections.closed[0].taskRef && (
                            <button className="latest-result" onClick={() => select(sections.closed[0].id)}>
                                {tr('work.latest')} · {sections.closed[0].title}
                            </button>
                        )}
                        {groups.map(g => {
                            const pinned = group === g;
                            const count = history[g.key] || (pinned ? pageSize : 0);
                            const page = workPage(g.items, count, pinned ? current : undefined);
                            const show = (n: number) => setHistory({ ...history, [g.key]: n });
                            return (
                                <div key={g.key} data-group={g.key}>
                                    <button
                                        className="history-toggle"
                                        aria-expanded={!!count}
                                        onClick={() => {
                                            if (pinned) select('');
                                            show(count ? 0 : pageSize);
                                        }}
                                    >
                                        <Icon name="chevron" /> {g.label} · {g.items.length}
                                    </button>
                                    {page.map(row)}
                                    {count > 0 && page.length < g.items.length && (
                                        <button onClick={() => show(count + pageSize)}>
                                            {tr('work.earlier')}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                        {groups.length < sections.history.length && (
                            <button
                                onClick={() =>
                                    setHistory({
                                        ...history,
                                        groups: (history.groups ?? groupPage) + groupPage,
                                    })
                                }
                            >
                                {tr('work.earlier')}
                            </button>
                        )}
                    </section>
                )}
            </div>
            {current && (
                <section key={current.id} className="panel-detail" data-testid="panel-detail">
                    <h3>{current.title}</h3>
                    {!current.taskRef && (
                        <small>{tr('r61Work.id', { id: current.nativeId ?? current.id })}</small>
                    )}
                    <small>
                        {[
                            ...new Set(
                                [
                                    statusText(current),
                                    current.model,
                                    current.effort,
                                    workerInfo(s, current, thread.id).permission,
                                    verifyText(current),
                                    reportText(current, s, thread),
                                    tools(current),
                                    usage(current),
                                    age(current, now),
                                    processText(procs[current.id]),
                                ].filter(Boolean),
                            ),
                        ].join(' · ')}
                    </small>
                    {current.command && current.command.trim() !== current.title.trim() && (
                        <code>{current.command}</code>
                    )}
                    {current.taskRef ? (
                        <button onClick={() => openTask(current.taskRef!)}>{tr('inbox.openTask')}</button>
                    ) : (
                        <button onClick={() => reveal(current.id)}>{tr('work.source')}</button>
                    )}
                    {current.status === 'running' && current.controlError && (
                        <small role="alert">{current.controlError}</small>
                    )}
                    {current.dismissed && <small>{tr('work.dismissHint')}</small>}
                    {child ? (
                        <button onClick={() => openThread(child)}>
                            {tr('collab.open')} · {threadTitle(s.settings.language, s.state, child)}
                        </button>
                    ) : current.worker ? (
                        <small>{tr('r5Work.unavailable')}</small>
                    ) : null}
                    {current.type === 'command' && !current.worker && <small>{tr('r61Work.command')}</small>}
                    {current.type === 'subagent' && !current.worker && !current.taskRef && (
                        <small>
                            {tr('r5Work.native')}
                            {current.activity && ' · ' + current.activity}
                        </small>
                    )}
                    {current.type === 'subagent' ? (
                        <div className="panel-steps">
                            {detail(current.id)}
                            {current.summary && <p>{current.summary}</p>}
                        </div>
                    ) : (
                        <>
                            <pre>{output[current.id] || current.outputTail || tr('chat.noOutputYet')}</pre>
                            {current.exitCode != null && (
                                <small>
                                    {tr('chat.exitCode')} {current.exitCode}
                                </small>
                            )}
                            {current.status === 'running' && provider !== 'acp' && (
                                <button
                                    onClick={() =>
                                        window.coop.workAction(thread.id, current.id, 'output').then(
                                            text => setOutput(o => ({ ...o, [current.id]: text })),
                                            e => setError(String(e)),
                                        )
                                    }
                                >
                                    {tr('work.output')}
                                </button>
                            )}
                        </>
                    )}
                </section>
            )}
        </section>
    );
}
