import { Icon } from './status-badge';
import { Tip } from './tip';
import React, { useEffect, useState } from 'react';
import type { WorkItem, WorkProcess } from '../shared/work';
import type { Provider, Snapshot, Thread } from '../shared/types';
import { tr } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import { Stop, age, usage, anchor, workerInfo, WorkerApprovals } from './work';
import { Avatar, islandCharacter, workerCharacter } from './chat-chrome';
import { verifyState } from './verify';
import { panelWork, stopWork } from './assignment-work';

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
    const child = w.worker ? s.state.threads.find(x => x.id === w.worker) : undefined;
    return (
        <Avatar
            size="sm"
            character={child ? islandCharacter(s, child.island) : workerCharacter(s, thread.island, w.model)}
            anim={w.status === 'running' ? 'think' : 'idle'}
        />
    );
}
// 24a: where a finished worker's report is: waiting for the parent's next turn, delivered, or needing you.
export function reportText(w: WorkItem, s: Snapshot, thread: Thread) {
    if (!w.worker || w.status === 'running') return undefined;
    if (thread.workerReports?.some(x => typeof x !== 'string' && x.worker === w.worker && !x.receipt))
        return tr('flow.reportWaiting');
    const r = s.state.receipts
        ?.filter(x => x.kind === 'worker' && x.thread === thread.id && x.source === w.worker)
        .at(-1);
    if (r) return tr('flow.reportState', { state: tr('flow.' + r.state) });
    const child = s.state.threads.find(x => x.id === w.worker);
    return child?.workerReadTurn && child.workerReadTurn === child.workerEndedTurn
        ? tr('flow.reportState', { state: tr('flow.accepted') })
        : undefined;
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
    const info = workerInfo(s, w),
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
                  firstLine(w.summary),
              ];
    const detail = meta.filter(Boolean).join(' · ');
    return (
        <div
            className="work-line"
            id={anchor(thread.id, w.id)}
            data-status={w.status}
            data-testid="work-line"
        >
            <button className="work-open" title={w.command ?? w.title} onClick={() => open(w.id)}>
                <WorkIcon w={w} s={s} thread={thread} />
                <StateMark w={w} />
                <b>{typeText(w)}</b>
                <span className="work-title">{w.title}</span>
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

// The side panel that lists this conversation's subagents and background commands.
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
}) {
    const items = panelWork(s, thread),
        running = items.filter(w => w.status === 'running'),
        ended = items
            .filter(w => w.status !== 'running')
            .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
            .slice(0, 40);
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
    const row = (w: WorkItem) => {
        const { permission, activity } = workerInfo(s, w);
        return (
            <div
                key={w.id}
                className={'panel-item' + (w.id === selected ? ' on' : '')}
                data-testid="panel-item"
                data-status={w.status}
            >
                <button className="panel-pick" aria-pressed={w.id === selected} onClick={() => select(w.id)}>
                    <WorkIcon w={w} s={s} thread={thread} />
                    <span>
                        <b>{w.title}</b>
                        <small>
                            {[
                                typeText(w),
                                w.model,
                                permission,
                                w.status === 'running' ? undefined : statusText(w),
                                verifyText(w),
                                reportText(w, s, thread),
                                age(w, now),
                                usage(w),
                                processText(procs[w.id]),
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </small>
                        {w.status === 'running' && activity && <small>{activity}</small>}
                    </span>
                </button>
                <span className="panel-actions">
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
                <button aria-label={tr('chat.close')} onClick={close}>
                    ✕
                </button>
            </div>
            {(error || procError) && (
                <p className="panel-note" role="alert">
                    {error || procError}
                </p>
            )}
            <div className="panel-list">
                {!items.length && <p className="panel-note">{tr('work.none')}</p>}
                {running.length > 0 && (
                    <>
                        <h3>
                            {tr('work.running')} · {running.length}
                        </h3>
                        {running.map(row)}
                    </>
                )}
                {ended.length > 0 && (
                    <>
                        <h3>
                            {tr('work.ended')} · {ended.length}
                        </h3>
                        {ended.map(row)}
                    </>
                )}
            </div>
            {current && (
                <section className="panel-detail" data-testid="panel-detail">
                    <h3>{current.title}</h3>
                    <code>{current.command ?? current.title}</code>
                    {current.controlError && <small role="alert">{current.controlError}</small>}
                    {current.dismissed && <small>{tr('work.dismissHint')}</small>}
                    {current.worker &&
                        (() => {
                            const child = s.state.threads.find(x => x.id === current.worker);
                            return child ? (
                                <button onClick={() => openThread(child)}>
                                    {tr('collab.open')} · {threadTitle(s.settings.language, s.state, child)}
                                </button>
                            ) : null;
                        })()}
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
