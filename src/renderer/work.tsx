import { outfits } from '../shared/island-art';
import { url, frames } from './islands/assets';
import React, { useState } from 'react';
import type { WorkItem } from '../shared/work';
import { workCounts, runningWork } from '../shared/work';
import type { Snapshot, Thread, Provider } from '../shared/types';
import { tr, language, tokens } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import { compact } from '../shared/i18n/format';
import { stopWork } from './assignment-work';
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
    if (w.status !== 'running' || (provider === 'acp' && !w.worker)) return null;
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
}: {
    s: Snapshot;
    openWorker: (t: Thread) => void;
    w: WorkItem;
    thread: string;
    now: number;
    provider: Provider;
    children: React.ReactNode;
}) {
    const [output, O] = useState(''),
        child = w.worker && s.state.threads.find(t => t.id === w.worker),
        c = child
            ? outfits(s.settings.islands).find(o => o.island.id === child.island)?.character
            : undefined,
        frame = c ? frames(c.meta, 'idle')[0] : 0;
    return (
        <details
            className="work-card tool"
            id={anchor(thread, w.id)}
            open={w.status === 'running'}
            data-status={w.status}
        >
            <summary title={w.title}>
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
                <b>{tr('work.' + w.type)}</b> · {w.title} ·{' '}
                {tr(
                    w.workerStatus === 'quota_paused'
                        ? 'chat.errorQuota'
                        : w.workerStatus === 'awaiting_approval'
                          ? 'task.awaitingApproval'
                          : 'work.' + w.status,
                )}{' '}
                · {[usage(w), age(w, now)].filter(Boolean).join(' · ')}
            </summary>
            <div className="work-body">
                <code>{w.command ?? w.title}</code>
                {w.controlError && <small role="alert">{w.controlError}</small>}
                <small>{[w.agentType, w.model, w.effort, w.activity].filter(Boolean).join(' · ')}</small>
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
    const rows = s.work?.[t.id]?.filter(runningWork) ?? [],
        provider = s.settings.islands.find(i => i.id === t.island)!.provider;
    if (!rows.length) return null;
    return (
        <section className="working">
            <strong>{tr('work.working')}</strong>
            {rows.map(w => (
                <div className="work-row" key={w.id}>
                    <button
                        title={w.title}
                        onClick={() => {
                            const el = document.getElementById(anchor(t.id, w.id));
                            for (let p = el; p; p = p.parentElement)
                                if (p instanceof HTMLDetailsElement) p.open = true;
                            el?.scrollIntoView({ block: 'center' });
                        }}
                    >
                        {w.type === 'command' ? '▣' : '♙'} {w.title}
                        <small>{[age(w, now), w.activity, usage(w)].filter(Boolean).join(' · ')}</small>
                    </button>
                    <Stop w={w} thread={t.id} provider={provider} />
                </div>
            ))}
        </section>
    );
}
export function WorkOverview({ s, now, open }: { s: Snapshot; now: number; open: (t: Thread) => void }) {
    const [expanded, X] = useState(false),
        rows = s.state.threads.flatMap(t =>
            (s.work?.[t.id] ?? [])
                .filter(runningWork)
                .map(w => ({ w, t, i: s.settings.islands.find(i => i.id === t.island)! })),
        );
    if (!rows.length) return null;
    return (
        <section className="work-overview">
            <button aria-expanded={expanded} onClick={() => X(!expanded)}>
                {tr('work.overview', { n: rows.length })}
            </button>
            {expanded &&
                rows.map(({ w, t, i }) => (
                    <div className="work-row" key={t.id + w.id}>
                        <button
                            title={w.title}
                            onClick={() => open(s.state.threads.find(x => x.id === w.worker) ?? t)}
                        >
                            {threadTitle(s.settings.language, s.state, t)} · {i.name}
                            <small>{[w.title, usage(w), age(w, now)].filter(Boolean).join(' · ')}</small>
                        </button>
                        <Stop compact w={w} thread={t.id} provider={i.provider} />
                    </div>
                ))}
        </section>
    );
}
