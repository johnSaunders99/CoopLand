import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { tokens, tr } from '../../shared/i18n';
import { ledger, tokenSum, usdAmount, type Values } from '../../shared/ledger';
import { modelLabel } from '../../shared/model-name';
import { threadMutationLock } from '../../shared/thread-lock';
import { removalPending, type Thread } from '../../shared/types';
import type { Workspace } from '../Sidebar';
import { dialog } from '../quota';
import { Icon } from '../status-badge';
import { modeName, provider, stamp } from './labels';

function usage(value: Values, money: boolean) {
    const total = tokenSum(value);
    const count =
        total == null ? tr('external.unknown') : tokens(total, tr('format.number', { value: total }));
    if (!money && value.costUsd == null) return count;
    return count + ' · USD ' + (value.costUsd == null ? tr('external.unknown') : usdAmount(value.costUsd));
}

export function OriginCard({
    workspace: { api, s, act },
    thread: t,
}: {
    workspace: Workspace;
    thread: Thread;
}) {
    const o = t.externalOrigin!;
    const handoff = o.attachMode === 'handoff';
    const fork = o.attachMode === 'fork';
    const island = s.settings.islands.find(i => i.id === o.island);
    const target = s.settings.islands.find(i => i.id === t.island);
    const { why } = threadMutationLock(s, t);
    const l = ledger(s.logs[t.id]);
    const money = o.provider === 'claude' && !handoff;
    const costGap = money ? Array.from(l.turns.values()).filter(v => v.costUsd == null).length : 0;
    const [visible, expand] = useState<boolean>();
    const expanded = visible ?? !l.changes.length;
    const model = o.actualModel || o.sourceModel;
    const start = o.originBaselineTokens;
    const remove = async () => {
        const yes = await dialog<boolean>(tr('external.unlink'), done => (
            <>
                <p>{tr('external.removeWarn')}</p>
                <button onClick={() => done(null)}>{tr('tray.cancel')}</button>{' '}
                <button className="danger" onClick={() => done(true)}>
                    {tr('external.unlink')}
                </button>
            </>
        ));
        if (yes) await act(() => api.remove(t.id));
    };
    return (
        <section className="ext-origin" aria-label={tr('external.origin')}>
            <button aria-expanded={expanded} className="ext-toggle" onClick={() => expand(!expanded)}>
                <Icon name={fork ? 'branch' : handoff ? 'relay' : 'clock'} />
                <strong>{modeName(o.attachMode)}</strong>
                <span>
                    {island?.name || provider(o)} · {o.sourceTitle}
                </span>
                <Icon name={expanded ? 'down' : 'chevron'} />
            </button>
            {!s.externalSessions && <p role="status">{tr('external.disabled')}</p>}
            {expanded && (
                <div className="ext-body">
                    <dl>
                        <dt>{tr('external.source')}</dt>
                        <dd>
                            {island && island.name !== provider(o) && island.name + ' · '}
                            {provider(o)}
                            {o.island !== t.island && (
                                <>
                                    {' '}
                                    → {target?.name} · {tr('external.otherIsland')}
                                </>
                            )}
                        </dd>
                        {!handoff && (
                            <>
                                <dt>{tr('task.title')}</dt>
                                <dd dir="auto">{o.sourceTitle}</dd>
                            </>
                        )}
                        {o.remoteId && (
                            <>
                                <dt>{tr('external.key')}</dt>
                                <dd>{o.remoteId}</dd>
                            </>
                        )}
                        {fork && (
                            <>
                                <dt>{tr('external.branchId')}</dt>
                                <dd>{t.remote || tr('external.pendingFork')}</dd>
                            </>
                        )}
                        <dt>{tr('external.folder')}</dt>
                        <dd dir="auto">{o.sourceCwd}</dd>
                        {!handoff && (
                            <>
                                <dt>{tr('external.updated')}</dt>
                                <dd>{stamp(o.sourceUpdatedAt)}</dd>
                            </>
                        )}
                        <dt>{tr('external.attached')}</dt>
                        <dd>{stamp(o.attachedAt)}</dd>
                        {!handoff && (
                            <>
                                <dt>{tr('external.model')}</dt>
                                <dd>
                                    {model ? modelLabel(model, s.models[t.island]) : tr('external.unknown')}
                                    {t.options.model && (
                                        <>
                                            {' '}
                                            · {tr('external.changedModel')}
                                            {t.options.model !== model &&
                                                ' · ' + modelLabel(t.options.model, s.models[t.island])}
                                        </>
                                    )}
                                </dd>
                            </>
                        )}
                    </dl>
                    <div className="ext-usage">
                        <div>
                            <small>{tr('external.before')}</small>
                            {handoff ? '—' : start ? usage(start, false) : tr('external.unknown')}
                        </div>
                        <div>
                            <small>{tr('external.since')}</small>
                            {usage(l.total, money)}
                        </div>
                        <div>
                            <small>{tr('external.turn')}</small>
                            {usage(l.live, money)}
                        </div>
                    </div>
                    {l.missing > 0 && <small>{tr('external.missing', { n: l.missing })}</small>}
                    {costGap > 0 && <small>{tr('external.costGap', { n: costGap })}</small>}
                    <p>
                        {tr(
                            handoff
                                ? 'external.summaryOnly'
                                : o.historyMode === 'unavailable'
                                  ? 'external.notViewed'
                                  : 'external.replayed',
                        )}
                        {o.historyMode === 'truncated' && ' ' + tr('external.truncated')}{' '}
                        {tr('external.checkpoint')}
                    </p>
                    {fork && <p>{tr('external.forkWarn')}</p>}
                    {!handoff && !fork && <p>{tr('external.resumeWarn')}</p>}
                    <button disabled={!!why} onClick={() => void remove()}>
                        {tr('external.unlink')}
                    </button>
                    {why && <small>{tr(why)}</small>}
                </div>
            )}
        </section>
    );
}

export type PendingDraft = { id: string; text: string };

// The sidebar owns the picker; the chat mounts independently. Target only the newly created
// thread, after navigation and its snapshot agree. Forward a text edit, never a key or a send.
export function Origin({
    workspace,
    pending,
    clear,
}: {
    workspace: Workspace;
    pending?: PendingDraft;
    clear: () => void;
}) {
    const { s, tid } = workspace;
    const current = useMemo(() => s.state.threads.find(t => t.id === tid), [s.state.threads, tid]);
    const thread = current?.externalOrigin && !removalPending(s.state, tid) ? current : undefined;
    const [host, mount] = useState<Element | null>(null);
    const [copy, keep] = useState<PendingDraft>();
    useLayoutEffect(() => {
        mount(thread ? document.querySelector('main .chat-main') : null);
    }, [thread?.id]);
    const draft = thread && pending?.id === thread.id ? pending : undefined;
    useEffect(() => {
        if (!draft || !host?.isConnected) return;
        const box = host.querySelector<HTMLTextAreaElement>('.command-input > textarea');
        if (!box || box.disabled || box.readOnly || (box.value && box.value !== draft.text)) {
            keep(draft);
            return;
        }
        if (!box.value) {
            box.setRangeText(draft.text, 0, 0, 'end');
            box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        // DraftInput is controlled. Check the value after its subscription renders.
        const frame = requestAnimationFrame(() => {
            if (box.value === draft.text) {
                box.focus({ preventScroll: true });
                clear();
            } else keep(draft);
        });
        return () => cancelAnimationFrame(frame);
    }, [draft, host]);
    if (!thread || !host) return null;
    return createPortal(
        <>
            <OriginCard key={thread.id} workspace={workspace} thread={thread} />
            {draft && copy === draft && (
                <div className="ext-copy">
                    <label>
                        {tr('external.copyDraft')}
                        <textarea readOnly value={draft.text} />
                    </label>
                    <button onClick={clear}>{tr('chat.close')}</button>
                </div>
            )}
        </>,
        host,
    );
}
