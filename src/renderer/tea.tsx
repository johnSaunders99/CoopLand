import { useDiscussion } from './attachments';
import React, { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import { characters } from '../shared/island-art';
import { modelLabel } from '../shared/model-name';
import { removalPending, type Snapshot } from '../shared/types';
import {
    canStartTea,
    teaChoices,
    teaRecipients,
    teaLimits,
    type TeaAPI,
    type TeaChoice,
    type TeaDraft,
    type TeaPreview,
    type TeaRound,
    type TeaSpeech,
} from '../shared/tea';
import { frames, url } from './islands/assets';
import './tea.css';

interface Props {
    api: TeaAPI;
    s: Snapshot;
    source?: string;
    onClose: () => void;
    append: (thread: string, text: string) => void;
    promote?: (thread: string, text: string) => void;
}

const statuses: Record<TeaSpeech['status'], string> = {
    speaking: 'tea.speaking',
    image: 'share.failed',
    done: 'chat.done',
    stopped: 'work.stopped',
    tool: 'tea.tool',
    failed: 'work.failed',
    quota: 'tea.quota',
    model: 'tea.model',
    setup: 'tea.setup',
};
const speaking = (round?: TeaRound | null) => !!round?.seats.some(c => c.status === 'speaking');
const describe = (s: Snapshot, c: TeaChoice) => {
    const island = s.settings.islands.find(i => i.id === c.island)?.name;
    const model = c.model ? modelLabel(c.model, s.models[c.island]) : tr('chat.defaultModel');
    return [island, model].filter(Boolean).join(' · ');
};

function Speaker({ s, seat }: { s: Snapshot; seat: TeaChoice }) {
    const c = characters.find(c => c.key === seat.character);
    const frame = c && frames(c.meta, 'idle')[0];
    return (
        <>
            {c && frame != null && (
                <span
                    className="tea-face"
                    aria-hidden="true"
                    style={{
                        backgroundImage: 'url(' + url(c.sheet) + ')',
                        backgroundPosition: -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                    }}
                />
            )}
            <span className="tea-name">
                <b>{seat.name}</b>
                <small title={seat.model}>{describe(s, seat)}</small>
                {seat.unavailable && <small>{tr(statuses[seat.unavailable])}</small>}
            </span>
        </>
    );
}

export function teaDestinations(s: Snapshot, source?: string) {
    return s.state.threads.filter(
        t => (source === undefined || t.id === source) && canStartTea(t) && !removalPending(s.state, t.id),
    );
}

// Checkboxes select only the visible passages; no unseen messages, work context or automatic synthesis.
const passages = (seat: TeaSpeech) =>
    seat.status === 'done' ? seat.text.split(/\r?\n(?:[ \t]*\r?\n)*/).filter(p => p.trim()) : [];
export function teaExcerpt(
    s: Snapshot,
    round: TeaRound,
    picked: ReadonlySet<string>,
    edits: Record<string, string> = {},
) {
    return round.seats
        .flatMap((seat, i) => {
            const lines = passages(seat).flatMap((p, j) => {
                const key = i + ':' + j,
                    line = edits[key] ?? p;
                return picked.has(key) && line.trim() ? [line] : [];
            });
            return lines.length
                ? ['[' + seat.name + ' · ' + describe(s, seat) + ']\n' + lines.join('\n')]
                : [];
        })
        .join('\n\n');
}
const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);
const message = (e: unknown) =>
    String(e).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, '');

// Each source gets fresh state. Never carry a previous draft, a consent checkbox or a quote to another thread.
export function TeaPanel(props: Props) {
    return <TeaSession key={props.source ?? ''} {...props} />;
}

const invitations = new Map<string, TeaDraft>();
function TeaSession({ api, s, source, onClose, append, promote }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const blank: TeaDraft = { source, topic: '', background: '', seats: [] };
    const key = 'tea:' + (source ?? '');
    const [draft, setDraft] = useState<TeaDraft>(() => invitations.get(key) ?? blank);
    const [preview, setPreview] = useState<TeaPreview>();
    const [consent, accept] = useState(false);
    const [round, setRound] = useState<TeaRound>();
    const [showReplies, show] = useState(false);
    const [elsewhere, setElsewhere] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, fail] = useState('');
    const pending = useRef(false);
    const submitted = useRef<string>();
    const edited = useRef(invitations.has(key));
    const destinations = teaDestinations(s, source);
    const restricted = source !== undefined && !destinations.length;
    const choices = teaChoices(s).filter(c => !draft.previous || round?.seats.some(x => x.key === c.key));
    const selected = choices.filter(c => draft.seats.includes(c.key));
    const files = useDiscussion(key, teaRecipients(s, selected), true);
    useEffect(() => {
        if (files.attachments && !showReplies) {
            edited.current = true;
            invitations.set(key, draft);
        }
    }, [!!files.attachments, showReplies, draft, key]);
    const enough = draft.seats.length >= (draft.previous ? 1 : 2) && draft.seats.length <= teaLimits.seats;
    const ready =
        files.ready &&
        enough &&
        !!draft.topic.trim() &&
        (!draft.previous || !!draft.background.trim()) &&
        draft.background.length <= teaLimits.background &&
        selected.length === draft.seats.length &&
        !selected.some(c => c.unavailable) &&
        !restricted &&
        !elsewhere;

    useEffect(() => {
        const node = dialog.current!;
        node.showModal();
        return () => node.close();
    }, []);
    useEffect(() => {
        let initial = true;
        const receive = (value: TeaRound) => {
            setElsewhere(value.source !== source && speaking(value));
            if (value.source !== source) return;
            setRound(value);
            show(true);
        };
        const off = api.on(value => {
            initial = false;
            receive(value);
        });
        api.read().then(
            value => {
                if (initial && value && !pending.current) {
                    if (!edited.current || speaking(value)) receive(value);
                    else if (value.source === source) setRound(value);
                }
            },
            e => {
                if (initial) fail(message(e));
            },
        );
        return () => {
            initial = false;
            off();
        };
    }, [api, source]);
    useEffect(() => {
        if (!ready) accept(false);
    }, [ready]);
    const edit = (next: TeaDraft) => {
        edited.current = true;
        setDraft(next);
        invitations.set(key, next);
        setPreview(undefined);
        accept(false);
        fail('');
        show(false);
    };
    const run = async (action: () => Promise<void>) => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        fail('');
        try {
            await action();
        } catch (e) {
            setPreview(undefined);
            accept(false);
            fail(message(e));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };
    const start = () => {
        if (!preview || !ready || !consent || pending.current || preview.seats.some(c => c.unavailable))
            return;
        void run(async () => {
            accept(false);
            submitted.current = preview.id;
            const next = await api.start({ id: preview.id, consent: true });
            if (!files.attachments) invitations.delete(key);
            // A fast seat can finish before the invoke response arrives.
            setRound(last => (last?.id === next.id ? last : next));
            setPreview(undefined);
            show(true);
        });
    };
    useEffect(() => {
        if (
            round &&
            showReplies &&
            files.attachments &&
            round.seats.every(seat => seat.status === 'done') &&
            round.id === submitted.current
        ) {
            invitations.delete(key);
            files.clear();
        }
    }, [round, showReplies]);
    const stop = () => {
        if (round && speaking(round)) void run(async () => setRound(await api.stop(round.id)));
    };
    const close = () => {
        if (pending.current) return;
        if (speaking(round)) stop();
        else onClose();
    };
    const disabled = busy || restricted || elsewhere;
    return (
        <dialog
            className="m4dialog tea-panel"
            data-testid="tea-panel"
            aria-labelledby="tea-title"
            ref={dialog}
            onCancel={e => {
                e.preventDefault();
                close();
            }}
        >
            <div className="tea-bar">
                <h2 id="tea-title">{tr('tea.title')}</h2>
                {speaking(round) ? (
                    <button type="button" data-testid="tea-stop" disabled={busy} onClick={stop}>
                        {tr('group.stop')}
                    </button>
                ) : (
                    <button type="button" data-testid="tea-close" disabled={busy} onClick={close}>
                        {tr('chat.close')}
                    </button>
                )}
            </div>
            {error && <div role="alert">{error}</div>}
            {restricted && <div role="alert">{tr('tea.restricted')}</div>}
            {elsewhere && <div role="status">{tr('tea.elsewhere')}</div>}
            {showReplies && round ? (
                <TeaReplies
                    key={round.id}
                    s={s}
                    round={round}
                    append={append}
                    promote={promote}
                    disabled={disabled}
                    retry={files.attachments ? () => edit(draft) : undefined}
                    newTopic={() => {
                        files.clear();
                        edit(blank);
                    }}
                    follow={background => {
                        files.clear();
                        edit({ ...blank, previous: round.id, background });
                    }}
                />
            ) : preview ? (
                <>
                    <div className="tea-body" key="preview">
                        <h3>{tr('tea.share')}</h3>
                        <div className="tea-text">{preview.topic}</div>
                        {preview.background && <div className="tea-text">{preview.background}</div>}
                        {preview.recipients && files.tray(preview.recipients)}
                        <small>{preview.directive}</small>
                        <div className="tea-grid">
                            {preview.seats.map(c => (
                                <div className="tea-seat" key={c.key}>
                                    <Speaker s={s} seat={c} />
                                </div>
                            ))}
                        </div>
                    </div>
                    <div className="tea-foot">
                        <p>{tr('tea.notice')}</p>
                        <strong>{tr('tea.limit', { n: preview.seats.length })}</strong>
                        <label className="tea-check">
                            <input
                                type="checkbox"
                                data-testid="tea-consent"
                                checked={consent}
                                disabled={!ready || busy}
                                onChange={e => accept(e.target.checked)}
                            />
                            {tr('tea.consent')}
                        </label>
                        <div className="tea-actions">
                            <button data-testid="tea-edit" disabled={busy} onClick={() => edit(draft)}>
                                {tr('tea.edit')}
                            </button>
                            <button
                                className="primary"
                                data-testid="tea-start"
                                disabled={
                                    !consent || busy || !ready || preview.seats.some(c => !!c.unavailable)
                                }
                                onClick={start}
                            >
                                {tr('tea.start')}
                            </button>
                        </div>
                    </div>
                </>
            ) : (
                <>
                    <div className="tea-body" key="edit" {...(busy ? {} : files.events)}>
                        <p>{tr('tea.notice')}</p>
                        <label>
                            <b>{tr('council.question')}</b>
                            <textarea
                                autoFocus
                                rows={2}
                                maxLength={teaLimits.topic}
                                data-testid="tea-topic"
                                value={draft.topic}
                                disabled={busy}
                                onChange={e => edit({ ...draft, topic: e.target.value })}
                            />
                        </label>
                        <label>
                            {tr(draft.previous ? 'tea.excerpt' : 'tea.background')}
                            <textarea
                                rows={3}
                                maxLength={teaLimits.background}
                                data-testid="tea-background"
                                value={draft.background}
                                disabled={busy}
                                onChange={e => edit({ ...draft, background: e.target.value })}
                            />
                        </label>
                        <fieldset className="tea-files" disabled={busy}>
                            {files.tray()}
                        </fieldset>
                        <b>{tr(draft.previous ? 'tea.recipients' : 'tea.guests')}</b>
                        <div className="tea-grid">
                            {choices.map(c => {
                                const checked = draft.seats.includes(c.key);
                                return (
                                    <label key={c.key} className="tea-seat">
                                        <input
                                            type="checkbox"
                                            data-testid="tea-seat"
                                            checked={checked}
                                            disabled={
                                                busy ||
                                                (!checked &&
                                                    (!!c.unavailable ||
                                                        draft.seats.length >= teaLimits.seats))
                                            }
                                            onChange={() =>
                                                edit({ ...draft, seats: toggle(draft.seats, c.key) })
                                            }
                                        />
                                        <Speaker s={s} seat={c} />
                                    </label>
                                );
                            })}
                        </div>
                        {selected.length !== draft.seats.length && (
                            <button onClick={() => edit({ ...draft, seats: selected.map(c => c.key) })}>
                                {tr('tea.resetSeats')}
                            </button>
                        )}
                    </div>
                    <div className="tea-foot tea-actions">
                        <strong>{tr('tea.limit', { n: draft.seats.length })}</strong>
                        {round && (
                            <button disabled={busy} onClick={() => show(true)}>
                                {tr('tea.back')}
                            </button>
                        )}
                        <button
                            className="primary"
                            data-testid="tea-preview"
                            disabled={disabled || !ready}
                            onClick={() =>
                                ready &&
                                void run(async () =>
                                    setPreview(
                                        await api.preview({ ...draft, attachments: files.attachments }),
                                    ),
                                )
                            }
                        >
                            {tr('tea.preview')}
                        </button>
                    </div>
                </>
            )}
        </dialog>
    );
}

export function TeaReplies({
    s,
    round,
    append,
    follow,
    promote,
    retry,
    newTopic,
    disabled,
}: Pick<Props, 's' | 'append' | 'promote'> & {
    round: TeaRound;
    follow: (background: string) => void;
    newTopic: () => void;
    retry?: () => void;
    disabled: boolean;
}) {
    const [picked, select] = useState<string[]>([]);
    const [target, choose] = useState(round.source ?? '');
    const [copied, copiedStatus] = useState('');
    const copyField = useRef<HTMLTextAreaElement>(null);
    const [edits, edit] = useState<Record<string, string>>({});
    const text = teaExcerpt(s, round, new Set(picked), edits);
    const destinations = teaDestinations(s, round.source);
    const dest = destinations.find(t => t.id === target);
    const held = disabled || speaking(round);
    const copy = async () => {
        if (!text || !copyField.current) return;
        try {
            copyField.current.select();
            if (!document.execCommand?.('copy')) await navigator.clipboard.writeText(text);
            copiedStatus('markdown.copied');
        } catch {
            copiedStatus('markdown.copyFailed');
        }
    };
    return (
        <>
            <div className="tea-body">
                <h3>{round.topic}</h3>
                <small>{tr('tea.select')}</small>
                {round.seats.map((c, i) => (
                    <article key={c.key} data-testid="tea-speech" data-status={c.status}>
                        <div className="tea-speaker">
                            <Speaker s={s} seat={c} />
                            {!c.unavailable && <small role="status">{tr(statuses[c.status])}</small>}
                        </div>
                        {passages(c).map((p, j) => {
                            const id = i + ':' + j;
                            return (
                                <div className="tea-quote" key={id}>
                                    <input
                                        id={'tea-line-' + id}
                                        aria-label={c.name + ' · ' + (j + 1)}
                                        type="checkbox"
                                        data-testid="tea-quote"
                                        checked={picked.includes(id)}
                                        onChange={() => {
                                            select(toggle(picked, id));
                                            copiedStatus('');
                                        }}
                                    />
                                    {picked.includes(id) ? (
                                        <textarea
                                            rows={2}
                                            aria-label={tr('tea.excerpt')}
                                            value={edits[id] ?? p}
                                            onChange={e => {
                                                edit({ ...edits, [id]: e.target.value });
                                                copiedStatus('');
                                            }}
                                        />
                                    ) : (
                                        <label htmlFor={'tea-line-' + id}>{p}</label>
                                    )}
                                </div>
                            );
                        })}
                    </article>
                ))}
            </div>
            <div className="tea-foot">
                {text && (
                    <>
                        <textarea
                            ref={copyField}
                            rows={2}
                            value={text}
                            readOnly
                            aria-label={tr('tea.excerpt')}
                        />
                        {!round.source && destinations.length > 0 && (
                            <select
                                aria-label={tr('tea.destination')}
                                data-testid="tea-destination"
                                value={dest?.id ?? ''}
                                onChange={e => choose(e.target.value)}
                            >
                                <option value="">{tr('tea.destination')}</option>
                                {destinations.map(thread => (
                                    <option value={thread.id} key={thread.id}>
                                        {s.state.projects.find(p => p.id === thread.project)?.name} ·{' '}
                                        {threadTitle(s.settings.language, s.state, thread)}
                                    </option>
                                ))}
                            </select>
                        )}
                    </>
                )}
                {copied && <span role="status">{tr(copied)}</span>}
                {text.length > teaLimits.background && (
                    <small role="alert">{tr('tea.tooLong', { n: teaLimits.background })}</small>
                )}
                <div className="tea-actions">
                    {retry && (
                        <button disabled={held} onClick={retry}>
                            {tr('tea.edit')}
                        </button>
                    )}
                    <button data-testid="tea-new" disabled={held} onClick={newTopic}>
                        {tr('tea.new')}
                    </button>
                    <button
                        data-testid="tea-follow"
                        disabled={held || !text || text.length > teaLimits.background}
                        onClick={() => follow(text)}
                    >
                        {tr('tea.follow')}
                    </button>
                    <button data-testid="tea-copy" disabled={!text} onClick={() => void copy()}>
                        {tr('tea.copy')}
                    </button>
                    {promote && !!destinations.length && (
                        <button
                            data-testid="tea-promote"
                            disabled={held || !dest || !text || text.length > 32000}
                            onClick={() => dest && promote(dest.id, text)}
                        >
                            {tr('promote.action')}
                        </button>
                    )}
                    {!!destinations.length && (
                        <button
                            className="primary"
                            data-testid="tea-append"
                            disabled={held || !dest || !text}
                            onClick={() => {
                                if (dest && text && !held) append(dest.id, text);
                            }}
                        >
                            {tr('tea.append')}
                        </button>
                    )}
                </div>
            </div>
        </>
    );
}
