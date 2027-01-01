import React, { useEffect, useMemo, useState } from 'react';
import { Markdown } from './markdown';
import { replyRoot } from './reply-image';
import { SentImages } from './attachment-pictures';
import { countText, tr, text as localText } from '../shared/i18n';
import type { Event, Snapshot, Thread } from '../shared/types';
import type { WorkItem } from '../shared/work';
import { toolRows, view, type Card } from './view';
import { Avatar, turnCharacter } from './chat-chrome';
import { CompactionLine } from './compaction';
import { Icon } from './status-badge';

// The model each turn ran on, from its `model` event: a turn's figure follows it.
export function turnModels(events: Event[]) {
    const m = new Map<string, string>();
    for (const e of events)
        if (e.kind === 'model' && e.turnId && typeof e.data?.name === 'string') m.set(e.turnId, e.data.name);
    return m;
}
// The handoff note that opened a relay destination: its first user message.
export const handoffNote = (events: Event[]) =>
    (
        events.find(e => e.kind === 'message.done' && e.data?.role === 'user' && e.data.auto === 'relay') ??
        events.find(e => e.kind === 'message.done' && e.data?.role === 'user')
    )?.data.text as string | undefined;

// An earlier segment of a relay chain: read-only, each reply in the figure of the model that wrote it. Questions keep
// their answers; approvals, receipts and restore points stay with the segment's own thread (restore is for the newest).
export function RelaySegment({
    s,
    t,
    first,
    menu,
    worker,
    tool,
    defaultCollapsed = false,
    forceOpen = false,
}: {
    s: Snapshot;
    t: Thread;
    first: boolean;
    menu?: (id: string, el: HTMLElement) => void;
    worker?: (w: WorkItem) => React.ReactNode;
    tool: (c: Card, thread: string) => React.ReactNode;
    defaultCollapsed?: boolean;
    forceOpen?: boolean;
}) {
    const events = s.logs[t.id],
        imageRoot = replyRoot(s, t),
        cards = useMemo(() => toolRows(view(events ?? []).cards), [events]),
        models = useMemo(() => turnModels(events ?? []), [events]);
    const [manual, setManual] = useState<boolean>();
    useEffect(() => {
        if (forceOpen) setManual(true);
    }, [forceOpen]);
    const expanded = forceOpen || (manual ?? !defaultCollapsed);
    const isl = s.settings.islands.find(i => i.id === t.island),
        name = isl?.name ?? '';
    const messages = cards.filter(c => c.kind === 'message' && (first || c.d.auto !== 'relay')).length;
    return (
        <div
            className={'relay-segment' + (expanded ? '' : ' collapsed')}
            data-testid="relay-segment"
            data-thread={t.id}
            data-collapsed={expanded ? 'false' : 'true'}
        >
            <span className="relay-anchor" data-turn={'seg:' + t.id} />
            <div className="relay-old" role="note">
                <button
                    type="button"
                    className="relay-toggle"
                    data-testid="relay-segment-toggle"
                    aria-expanded={expanded}
                    onClick={() => setManual(!expanded)}
                >
                    <Icon name="chevron" />
                    <span>{tr('relay.oldSegment', { island: name })}</span>
                    {messages > 0 && (
                        <small className="relay-count">{countText('relay.segmentMessages', messages)}</small>
                    )}
                </button>
                {menu && !t.task && (
                    <button
                        className="subtle"
                        data-testid="relay-segment-menu"
                        aria-label={tr('relay.segmentMenu', { island: name })}
                        aria-haspopup="menu"
                        onClick={e => menu(t.id, e.currentTarget)}
                    >
                        ⋯
                    </button>
                )}
            </div>
            {expanded &&
                cards.map(c => {
                    const d = c.d,
                        turn = c.key.split(':')[0];
                    if (c.kind === 'message') {
                        if (!first && d.auto === 'relay') return null;
                        const agent = d.role !== 'user';
                        return (
                            <article
                                key={c.key}
                                data-turn={turn}
                                className={'bubble ' + d.role + (agent ? ' agent' : '')}
                            >
                                {agent && (
                                    <Avatar
                                        character={turnCharacter(s, t.island, models.get(turn))}
                                        label={name}
                                    />
                                )}
                                <div className="bubble-body">
                                    <small>{agent ? name : tr('chat.you')}</small>
                                    {d.images && <SentImages thread={t.id} turn={d.turn} names={d.images} />}
                                    <Markdown
                                        thread={t.id}
                                        reply={d.role === 'assistant' ? c.key : undefined}
                                        workspace={imageRoot}
                                        text={d.text || ''}
                                    />
                                </div>
                            </article>
                        );
                    }
                    if (c.kind === 'tool' || c.kind === 'tool-run')
                        return <React.Fragment key={c.key}>{tool(c, t.id)}</React.Fragment>;
                    if (c.kind === 'compaction') return <CompactionLine key={c.key} data={d} />;
                    if (c.kind === 'plan') {
                        if (d.removed) return null;
                        return (
                            <section key={c.key} className="approval plan-card">
                                <small>{tr('plan.title')}</small>
                                <Markdown thread={t.id} text={d.text || ''} />
                            </section>
                        );
                    }
                    if (c.kind === 'input')
                        return (
                            <p key={c.key} className="relay-line">
                                {d.questions?.map((q: { question: string }) => (
                                    <span key={q.question}>
                                        <b>{q.question}</b> ·{' '}
                                        {d.resolved?.answers?.[q.question] || tr('chat.requestEnded')}{' '}
                                    </span>
                                ))}
                            </p>
                        );
                    if (c.kind === 'work' && worker)
                        return <React.Fragment key={c.key}>{worker(d as WorkItem)}</React.Fragment>;
                    if (c.kind === 'work')
                        return (
                            <p key={c.key} className="relay-line">
                                {localText(s.settings.language, d, 'title') || d.title}
                            </p>
                        );
                    if (c.kind === 'error')
                        return (
                            <p key={c.key} className="relay-line">
                                {tr('chat.error')}
                                {localText(s.settings.language, d, 'message')}
                            </p>
                        );
                    return null;
                })}
        </div>
    );
}

// Where one island hands the conversation to the next: a torn edge, because the new island starts from the handoff note
// alone. The note itself folds into the tear.
export function Tear({ s, from, to }: { s: Snapshot; from: Thread; to: Thread }) {
    const name = (t: Thread) => s.settings.islands.find(i => i.id === t.island)?.name ?? '',
        note = handoffNote(s.logs[to.id] ?? []);
    // The wrapper draws the torn edges' outline: the masked strip itself cannot show a shadow.
    return (
        <div className="relay-tear-wrap">
            <section
                className="relay-tear"
                aria-label={tr('relay.tearTitle', { from: name(from), to: name(to) })}
                data-testid="relay-tear"
            >
                <b>{tr('relay.tearTitle', { from: name(from), to: name(to) })}</b>
                <p>{tr('relay.tearNote', { island: name(to) })}</p>
                {note && (
                    <details>
                        <summary>{tr('relay.handoffNote')}</summary>
                        <div className="relay-note">
                            <Markdown thread={to.id} text={note} />
                        </div>
                    </details>
                )}
            </section>
        </div>
    );
}
