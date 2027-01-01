import { StatusBadge } from './status-badge';
import { outfits } from '../shared/island-art';
import { url, frames } from './islands/assets';
import React, { useEffect, useRef, useState } from 'react';
import type { WorkItem } from '../shared/work';
import { workCounts, runningWork } from '../shared/work';
import { workName, workTitle } from '../shared/work-title';
import { removalPending, type Snapshot, type Thread, type Provider } from '../shared/types';
import { tr, language, tokens } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import { compact } from '../shared/i18n/format';
import { threadWork, linkedWorker, currentWork } from '../shared/work-state';
import { taskWork, stopWork } from './assignment-work';
import { workerAccessLabel } from '../shared/collab';
import { ApprovalContent, RequestForm } from './inbox';
import { WorkerCommandStatus } from './allow-commands';

// Requests live in the worker's log and inbox, not in the parent's work.updated events.
export function workerInfo(s: Snapshot, w: WorkItem, parent: string) {
    const child = w.taskRef ? undefined : linkedWorker(s, parent, w);
    const requests = child
        ? s.inbox.filter(i => i.thread === child.id && i.state === 'open' && i.kind === 'approval')
        : [];
    const permission =
        child &&
        tr(
            workerAccessLabel(
                child.options.permission,
                s.settings.islands.find(i => i.id === child.island)?.provider,
            ),
        );
    const activity =
        requests.length || w.workerStatus === 'awaiting_approval'
            ? tr('task.awaitingApproval')
            : workName(w, w.activity);
    return { child, requests, permission, activity };
}

export function WorkerApprovals({ s, info }: { s: Snapshot; info: ReturnType<typeof workerInfo> }) {
    const { child, requests } = info;
    const [error, setError] = useState('');
    if (!child) return null;
    const act = async (f: () => Promise<unknown>) => {
        setError('');
        try {
            await f();
        } catch (e) {
            setError(String(e));
        }
    };
    return (
        <>
            <WorkerCommandStatus thread={child} run={act} />
            {requests.map(i => (
                <section className="approval waiting" key={i.id}>
                    <StatusBadge tone="wait" label={tr('task.awaitingApproval')} />
                    <ApprovalContent i={i} s={s} />
                    <RequestForm previewShown i={i} s={s} act={act} />
                </section>
            ))}
            {error && <small role="alert">{error}</small>}
        </>
    );
}
export function countLabel(rows: WorkItem[]) {
    const { agents, commands } = workCounts(rows);
    return [agents && tr('work.agents', { n: agents }), commands && tr('work.commands', { n: commands })]
        .filter(Boolean)
        .join(' · ');
}
export const anchor = (thread: string, id: string) => 'work-' + thread + '-' + id;
export const age = (w: WorkItem, now: number) =>
    tr('work.seconds', { n: Math.max(0, Math.floor(((w.endedAt ?? now) - w.startedAt) / 1000)) });
export const usage = (w: WorkItem) =>
    w.usage ? tokens(w.usage.total, compact(language(), w.usage.total)) : w.worker ? '—' : undefined;
export function Stop({
    w,
    thread,
    provider,
    compact = false,
}: {
    compact?: boolean;
    w: WorkItem;
    thread: string;
    provider: Provider;
}) {
    const [error, E] = useState(''),
        [pending, P] = useState(false);
    if (w.status !== 'running' || w.workerStatus === 'resuming' || (provider === 'acp' && !w.worker))
        return null;
    return (
        <>
            <button
                className={compact ? 'work-stop-icon' : undefined}
                aria-label={tr('chat.stop')}
                title={tr('chat.stop')}
                disabled={pending}
                onClick={async () => {
                    P(true);
                    E('');
                    try {
                        await stopWork(thread, w);
                    } catch (e) {
                        E(String(e));
                    } finally {
                        P(false);
                    }
                }}
            >
                {compact ? '■' : tr('chat.stop')}
            </button>
            {error && <small role="alert">{error}</small>}
        </>
    );
}
export function WorkCard({
    w,
    thread,
    now,
    provider,
    children,
    s,
    openWorker,
    open,
}: {
    open?: () => void;
    s: Snapshot;
    openWorker: (t: Thread) => void;
    w: WorkItem;
    thread: string;
    now: number;
    provider: Provider;
    children?: React.ReactNode;
}) {
    w = currentWork(s, thread, w);
    const title = workTitle(thread, w);
    const [output, O] = useState(''),
        info = workerInfo(s, w, thread),
        { child, requests, permission, activity } = info,
        c = child
            ? outfits(s.settings.islands).find(o => o.island.id === child.island)?.character
            : undefined,
        frame = c ? frames(c.meta, 'idle')[0] : 0;
    const card = useRef<HTMLDetailsElement>(null);
    const latest = requests.at(-1)?.id;
    useEffect(() => {
        if (latest && card.current) card.current.open = true;
    }, [latest]);
    return (
        <details
            ref={card}
            className="work-card tool"
            id={anchor(thread, w.id)}
            open={!!latest || !!child?.allowCommands || w.status === 'running'}
            data-status={w.status}
        >
            <summary title={title}>
                {c && (
                    <span
                        className="arch-portrait"
                        role="img"
                        aria-label={c.key}
                        style={{
                            backgroundImage: 'url(' + url(c.sheet) + ')',
                            backgroundPosition:
                                -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                        }}
                    />
                )}
                <b>{tr('work.' + w.type)}</b> · {title} ·{' '}
                {tr(
                    w.workerStatus === 'quota_paused'
                        ? 'chat.errorQuota'
                        : latest || w.workerStatus === 'awaiting_approval'
                          ? 'task.awaitingApproval'
                          : 'work.' + w.status,
                )}{' '}
                · {[usage(w), age(w, now)].filter(Boolean).join(' · ')}
            </summary>
            <div className="work-body">
                {w.command && w.command.trim() !== title && <code>{w.command}</code>}
                {open && <button onClick={open}>{tr('work.openPanel')}</button>}
                {w.controlError && <small role="alert">{w.controlError}</small>}
                <small>
                    {[w.agentType, w.model, w.effort, permission, activity].filter(Boolean).join(' · ')}
                </small>
                <WorkerApprovals s={s} info={info} />
                {children}
                {child && <button onClick={() => openWorker(child)}>{tr('collab.open')}</button>}
                {w.outputTail && <pre>{w.outputTail}</pre>}
                {w.summary && <p>{w.summary}</p>}
                {w.exitCode != null && (
                    <small>
                        {tr('chat.exitCode')} {w.exitCode}
                    </small>
                )}
                <Stop {...{ w, thread, provider }} />
                {w.type === 'command' && provider === 'claude' && (
                    <button
                        onClick={() =>
                            window.coop.workAction(thread, w.id, 'output').then(O, e => O(String(e)))
                        }
                    >
                        {tr('work.output')}
                    </button>
                )}
                {output && <pre>{output}</pre>}
            </div>
        </details>
    );
}
export function Working({ s, t, now }: { s: Snapshot; t: Thread; now: number }) {
    const rows = threadWork(s, t).filter(runningWork),
        provider = s.settings.islands.find(i => i.id === t.island)!.provider;
    if (!rows.length) return null;
    return (
        <section className="working">
            <strong>{tr('work.working')}</strong>
            {rows.map(w => (
                <div className="work-row" key={w.id}>
                    <button
                        title={workTitle(t.id, w)}
                        onClick={() => {
                            const el = document.getElementById(anchor(t.id, w.id));
                            for (let p = el; p; p = p.parentElement)
                                if (p instanceof HTMLDetailsElement) p.open = true;
                            el?.scrollIntoView({ block: 'center' });
                        }}
                    >
                        {w.type === 'command' ? '▣' : '♙'} {workTitle(t.id, w)}
                        <small>
                            {[workerInfo(s, w, t.id).activity, age(w, now), usage(w)]
                                .filter(Boolean)
                                .join(' · ')}
                        </small>
                    </button>
                    <Stop w={w} thread={t.id} provider={provider} />
                </div>
            ))}
        </section>
    );
}
export function WorkOverview({
    s,
    now,
    open,
    panel,
    inspect,
}: {
    s: Snapshot;
    now: number;
    open: (t: Thread) => void;
    panel?: string;
    inspect?: (t: Thread, id: string) => void;
}) {
    const [expanded, X] = useState(false);
    const coordinators = new Set(s.state.tasks.map(t => t.coordinator?.thread));
    const rows = s.state.threads.flatMap(t => {
        if (removalPending(s.state, t.id)) return [];
        const items = threadWork(s, t).filter(runningWork);
        if (coordinators.has(t.id)) items.push(...taskWork(s, t, true));
        const i = s.settings.islands.find(i => i.id === t.island);
        return items.map(w => ({ w, t, i }));
    });
    const local = rows.filter(row => row.t.id === panel);
    function jump(t: Thread, w: WorkItem) {
        const child = linkedWorker(s, t.id, w);
        if (child) open(child);
        else if (inspect) inspect(t, w.id);
        else open(t);
    }
    if (!rows.length) return null;
    return (
        <section className="work-overview">
            <button aria-expanded={expanded} onClick={() => X(!expanded)}>
                {tr('r5Work.global')} · {tr('work.overview', { n: rows.length })}
            </button>
            {expanded && local.length > 0 && (
                <div className="work-row">
                    <button onClick={() => inspect?.(local[0].t, local[0].w.id)}>
                        {tr('r5Work.inPanel', { n: local.length })}
                    </button>
                </div>
            )}
            {expanded &&
                rows
                    .filter(row => row.t.id !== panel)
                    .map(({ w, t, i }) => {
                        const title = workTitle(t.id, w);
                        return (
                            <div className="work-row" key={t.id + ':' + w.id}>
                                <button title={title} onClick={() => jump(t, w)}>
                                    {title}
                                    <small>
                                        {[
                                            workName(w, threadTitle(s.settings.language, s.state, t)),
                                            i?.name,
                                            w.worker && workerInfo(s, w, t.id).activity,
                                            usage(w),
                                            age(w, now),
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </small>
                                </button>
                                {i && <Stop compact w={w} thread={t.id} provider={i.provider} />}
                            </div>
                        );
                    })}
        </section>
    );
}
