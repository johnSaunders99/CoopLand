import { navigateChoices, Role, draftLabel, LinkedWork } from './collaboration';
import { useDiscussion } from './attachments';
import { audience, imageBytes, type DiscussionFiles, type Recipient } from '../shared/attachments';
import { checkBatch } from './draft-attachments';
import type { Original } from './media/source';
import { Picture, SentImages } from './attachment-pictures';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    author,
    proposal,
    councilLines,
    selectedLines,
    councilEstimate,
    councilRecipients,
    councilRunning as live,
    parseProposal,
    parseReview,
    parseSynthesis,
    reviewLabels,
    type Council,
    type CouncilMode,
    type CouncilCommand,
    type CouncilSetup,
    type Entry,
    type Seat,
} from '../shared/council';
import { verifiedCapabilities } from '../shared/agents';
import { tr, tokens, language } from '../shared/i18n';
import { date, num, tokenSummary } from '../shared/i18n/format';
import { validCap } from '../shared/quota';
import type { Snapshot } from '../shared/types';
import { ModelFields } from './model-fields';
import { Icon } from './status-badge';
import { Cap, Meter } from './quota';
import './council.css';

const letter = (i: number) => String.fromCharCode(65 + i);
const emptySeat = (island: string): Seat => ({ island, model: '', effort: '' });

function useCouncilCommand() {
    const [error, fail] = useState(''),
        [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const send = async (
        command: CouncilCommand,
        done?: (result: string | void) => void,
        createOrigin?: () => Promise<string | undefined>,
    ) => {
        if (pending.current) return;
        pending.current = true;
        fail('');
        setBusy(true);
        try {
            if (createOrigin && command.op === 'start') {
                const origin = await createOrigin();
                if (!origin) throw Error(tr('promote.unavailable'));
                command.setup.origin = origin;
            }
            const result = await window.coop.council(command);
            done?.(result);
        } catch (e) {
            fail(String(e).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, ''));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };
    return { busy, send, error };
}

function SeatFields({
    s,
    seat,
    n,
    change,
}: {
    s: Snapshot;
    seat: Seat;
    n: number;
    change: (seat: Seat) => void;
}) {
    const island = s.settings.islands.find(i => i.id === seat.island);
    return (
        <div className="council-seat">
            <label>
                {n < 0 ? tr('council.synthesis') : tr('council.seat', { id: letter(n) })}
                <select
                    value={island?.id ?? ''}
                    onChange={e => change(emptySeat(e.target.value))}
                    data-testid="council-island"
                >
                    {!island && (
                        <option value="" disabled>
                            —
                        </option>
                    )}
                    {s.settings.islands.map(i => (
                        <option key={i.id} value={i.id}>
                            {i.name}
                        </option>
                    ))}
                </select>
            </label>
            {island?.provider === 'acp' && (
                <small className="seat-limit">
                    <b>{tr('council.acpLabel')}</b> · {tr('co.textOnly')}
                </small>
            )}
            {island && (
                <ModelFields
                    key={island.id}
                    s={s}
                    island={island}
                    model={seat.model}
                    effort={seat.effort}
                    probe={false}
                    verifiedOnly
                    labels
                    onChange={(model, effort) => change({ ...seat, model, effort })}
                />
            )}
        </div>
    );
}

const invitations = new Map<string, CouncilSetup>();

export function deliveryPlan(
    originals: Original[],
    other: DiscussionFiles | undefined,
    rows: Recipient[],
    acp: boolean,
) {
    const images = originals.map(o => o.image);
    const files = other?.files ?? [];
    let reason = '';
    try {
        checkBatch(
            images.map(image => ({ image })),
            (other?.images ?? []).map(image => ({ size: imageBytes(image) })),
            files.length + (other?.images.length ?? 0),
        );
    } catch (error) {
        reason = String((error as Error).message);
    }
    if (acp) reason = tr('council.acpFiles');
    else if (!rows.length) reason = tr('share.noSeat');
    else if (rows.every(r => r.images === false)) reason = tr('attach.unsupported');
    const confirm = audience(rows, true);
    return {
        reason,
        signature: JSON.stringify([confirm, originals.map(o => o.version)]),
        attachments: reason ? undefined : { images: [...(other?.images ?? []), ...images], files, confirm },
    };
}
export function CouncilDialog({
    originals = [],
    changeOriginals,
    onStarted,
    s,
    origin,
    initialQuestion,
    createOrigin,
    host,
    close,
}: {
    s: Snapshot;
    origin: string;
    initialQuestion: string;
    originals?: Original[];
    onStarted?: () => void;
    changeOriginals?: (items: Original[]) => void;
    createOrigin?: () => Promise<string | undefined>;
    host?: Seat;
    close: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    const eligible = s.settings.islands;
    const sourceThread = s.state.threads.find(t => t.id === origin);
    const chair = sourceThread
        ? {
              island: sourceThread.island,
              model: sourceThread.options.model,
              effort: sourceThread.options.effort,
          }
        : host;
    const source = chair?.island;
    const first =
        eligible.find(i => i.id === source) ?? eligible.find(i => i.provider !== 'acp') ?? eligible[0];
    const alternative = (id?: string) => eligible.find(i => i.id !== id && i.provider !== 'acp') ?? first;
    const saved = invitations.get(origin);
    const [mode, setMode] = useState<CouncilMode>(saved?.mode ?? 'council');
    const [stances, stance] = useState(saved?.stances ?? ['', '']);
    const [seats, setSeats] = useState(
        () => saved?.seats ?? [emptySeat(first?.id ?? ''), emptySeat(alternative(first?.id)?.id ?? '')],
    );
    const [question, ask] = useState(saved?.question ?? initialQuestion),
        [base, describe] = useState(saved?.base ?? ''),
        [synthesis, combine] = useState<Seat | undefined>(saved?.synthesis),
        [rounds, setRounds] = useState<1 | 2>(saved?.rounds ?? 1),
        [cap, setCap] = useState<number | null>(saved?.cap ?? null);
    const { busy, send, error } = useCouncilCommand();
    const full = mode === 'council';
    const rows = councilRecipients(s, seats, synthesis, mode);

    const participants = [...seats, ...(synthesis ? [synthesis] : [])];
    const textOnly = [
        ...new Set(
            participants
                .filter(seat => eligible.some(i => i.id === seat.island && i.provider === 'acp'))
                .map(seat => seat.island),
        ),
    ];
    const discussion = textOnly.length > 0;
    // An ACP participant vetoes the entire batch, even when its live probe advertises images.
    const files = useDiscussion(
        'council:' + origin,
        discussion ? rows.map(row => ({ ...row, images: false })) : rows,
    );
    const attached = !!files.attachments || !!originals.length;
    const consentKey = JSON.stringify([origin, mode, participants, textOnly, rounds]);
    const plan = originals.length ? deliveryPlan(originals, files.attachments, rows, discussion) : undefined;
    const [approval, approve] = useState('');
    const approvalKey = JSON.stringify([
        consentKey,
        plan?.signature,
        files.attachments?.images.length,
        files.attachments?.files.length,
    ]);
    useEffect(() => approve(''), [approvalKey]);
    const [consent, consentTo] = useState('');
    useEffect(() => consentTo(''), [consentKey, attached]);
    useEffect(() => {
        if (question !== initialQuestion || base || attached || saved)
            invitations.set(origin, { origin, seats, question, base, synthesis, rounds, cap, mode, stances });
    }, [mode, stances, origin, question, initialQuestion, base, seats, synthesis, rounds, cap, attached]);
    const valid = (seat: Seat) => {
        const i = eligible.find(i => i.id === seat.island);
        return !!i && (!seat.effort || verifiedCapabilities(s, i, seat.model).efforts.includes(seat.effort));
    };
    const ready =
        (!discussion || (!attached && consent === consentKey)) &&
        (!plan || (!!plan.attachments && approval === approvalKey)) &&
        files.ready &&
        seats.every(valid) &&
        (!synthesis || valid(synthesis)) &&
        validCap(cap) &&
        question.trim() &&
        question.length <= 32000;
    // Only the selected seats affect the history estimate. Do not start CLIs or rescan for every keystroke.
    const estimate = useMemo(
        () => councilEstimate({ mode, origin, question: '', seats, synthesis, rounds }, s),
        [s, mode, origin, seats, synthesis, rounds],
    );
    const cost = tokenSummary(
        s.settings.language,
        estimate.tokens,
        value => '≈ ' + tokens(estimate.tokens, value),
    );
    const start = () => {
        if (!ready) return;
        const setup: CouncilSetup = {
            ...(discussion && { textOnly }),
            origin,
            mode,
            ...(mode === 'compare' && { stances }),
            question: question.trim(),
            seats,
            rounds,
            cap,
            ...(base.trim() && { base: base.trim() }),
            ...(synthesis && { synthesis }),
        };
        void send(
            { op: 'start', setup, attachments: plan ? plan.attachments : files.confirmedFiles },
            () => {
                invitations.delete(origin);
                if (plan) changeOriginals?.([]);
                files.clear();
                close();
                onStarted?.();
            },
            createOrigin,
        );
    };
    return (
        <dialog
            className="m4dialog council-dialog"
            ref={ref}
            onCancel={e => {
                if (busy) e.preventDefault();
            }}
            onKeyDown={e => e.stopPropagation()}
            onClose={close}
            aria-label={tr('council.title')}
            data-testid="council-dialog"
        >
            <div className="council-heading">
                <h2>{tr('co.discuss')}</h2>
                <strong>{tr(discussion ? 'council.acpLabel' : 'collab.read')}</strong>
            </div>
            <div className="co-split">
                <fieldset
                    className="council-body"
                    disabled={busy}
                    data-text-only={discussion}
                    {...(busy ? {} : files.events)}
                >
                    <div className="co-modes">
                        {(['single', 'compare', 'council'] as const).map(m => (
                            <button
                                type="button"
                                key={m}
                                data-testid={'mode-' + m}
                                aria-pressed={mode === m}
                                onClick={() => {
                                    if (mode === m) return;
                                    setMode(m);
                                    combine(undefined);
                                    setRounds(1);
                                    setSeats(
                                        m === 'single'
                                            ? seats.slice(0, 1)
                                            : [
                                                  seats[0],
                                                  seats[1] ??
                                                      emptySeat(alternative(seats[0].island)?.id ?? ''),
                                              ],
                                    );
                                }}
                            >
                                {tr('co.' + m)}
                            </button>
                        ))}
                    </div>
                    <p>{tr(full ? 'council.intro' : mode === 'single' ? 'co.direct' : 'co.parallel')}</p>
                    <label>
                        {tr('council.question')}
                        <textarea
                            data-testid="council-question"
                            required
                            autoFocus
                            rows={3}
                            maxLength={32000}
                            value={question}
                            onChange={e => ask(e.target.value)}
                        />
                    </label>
                    {question.length > 32000 && (
                        <small role="alert">
                            {num(s.settings.language, question.length)} / {num(s.settings.language, 32000)}
                        </small>
                    )}
                    <label>
                        {tr('council.base')}
                        <input maxLength={8000} value={base} onChange={e => describe(e.target.value)} />
                    </label>
                    {plan && (
                        <section className="delivery-plan">
                            <strong>{tr('media.handoff')}</strong>
                            {originals.map(o => (
                                <div className="delivery-version" key={o.version}>
                                    <Picture image={o.image} />
                                    <span title={o.version}>
                                        {o.image.name} · {o.version.slice(0, 12)}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => changeOriginals?.(originals.filter(x => x !== o))}
                                    >
                                        {tr('media.detach')}
                                    </button>
                                </div>
                            ))}
                            <div className="file-routes delivery-routes" role="status">
                                {rows.map(r => (
                                    <div key={r.key}>
                                        <b>{r.name}</b> · {r.model || tr('chat.defaultModel')} ·{' '}
                                        {tr('attach.text')} ·{' '}
                                        {discussion || r.images === false
                                            ? tr('share.noImage')
                                            : r.images
                                              ? tr('media.count', { n: originals.length })
                                              : tr('share.checkImage')}
                                    </div>
                                ))}
                            </div>
                            {!discussion && (
                                <>
                                    {rows.some(row => row.images === false) && (
                                        <small>{tr('media.noReview')}</small>
                                    )}
                                    {plan.reason && <small role="alert">{plan.reason}</small>}
                                    <label className="share-consent">
                                        <input
                                            type="checkbox"
                                            data-testid="delivery-consent"
                                            disabled={!!plan.reason}
                                            checked={approval === approvalKey}
                                            onChange={e => approve(e.target.checked ? approvalKey : '')}
                                        />
                                        {tr('share.confirm')}
                                    </label>
                                </>
                            )}
                        </section>
                    )}
                    {(!discussion || files.attachments) && files.tray()}
                    <div className="council-seats">
                        {seats.map((seat, n) => (
                            <React.Fragment key={n}>
                                <SeatFields
                                    seat={seat}
                                    n={n}
                                    s={s}
                                    change={v => setSeats(seats.map((item, idx) => (n === idx ? v : item)))}
                                />
                                {mode === 'compare' && (
                                    <label>
                                        {tr('co.stance')} · {letter(n)}
                                        <input
                                            value={stances[n]}
                                            maxLength={500}
                                            onChange={e =>
                                                stance(stances.map((x, i) => (i === n ? e.target.value : x)))
                                            }
                                        />
                                    </label>
                                )}
                            </React.Fragment>
                        ))}
                        {full && (
                            <button
                                type="button"
                                disabled={!first}
                                data-testid="council-seat-count"
                                onClick={() =>
                                    setSeats(
                                        seats.length === 3
                                            ? seats.slice(0, 2)
                                            : [
                                                  ...seats,
                                                  emptySeat(
                                                      (
                                                          eligible.find(
                                                              i => !seats.some(x => x.island === i.id),
                                                          ) ?? first
                                                      ).id,
                                                  ),
                                              ],
                                    )
                                }
                            >
                                {tr(seats.length === 2 ? 'council.add' : 'council.remove')}
                            </button>
                        )}
                        {!discussion && <small>{tr('council.readonly')}</small>}
                    </div>
                    {mode !== 'single' && (
                        <label className="council-toggle">
                            <input
                                type="checkbox"
                                checked={!!synthesis}
                                disabled={!first || (!full && (!chair || !valid(chair)))}
                                onChange={e =>
                                    combine(
                                        e.target.checked
                                            ? full
                                                ? emptySeat(seats[0].island)
                                                : chair
                                            : undefined,
                                    )
                                }
                            />
                            {tr(full ? 'council.combine' : 'co.summarize')}
                        </label>
                    )}
                    {full && synthesis && <SeatFields n={-1} seat={synthesis} s={s} change={combine} />}
                    <div className="council-limits">
                        {full && (
                            <label>
                                {tr('council.rounds')}
                                <select
                                    data-testid="council-rounds"
                                    value={rounds}
                                    onChange={e => setRounds(e.target.value === '2' ? 2 : 1)}
                                >
                                    <option value="1">1</option>
                                    <option value="2">2</option>
                                </select>
                            </label>
                        )}
                        <Cap value={cap} change={setCap} label={tr('council.cap')} />
                    </div>
                    {!validCap(cap) && <small role="alert">{tr('council.invalidCap')}</small>}
                </fieldset>
                <div className="co-preview">
                    <Role s={s} island={source} model={chair?.model} label={tr('co.host')} />
                    <b>{tr('co.share')}</b>
                    {participants.map((seat, i) => (
                        <Role
                            key={i}
                            s={s}
                            island={seat.island}
                            model={seat.model}
                            label={
                                i === seats.length
                                    ? tr('council.synthesis')
                                    : tr('council.seat', { id: letter(i) })
                            }
                            permission={textOnly.includes(seat.island) ? 'discussion' : 'read'}
                        />
                    ))}
                    <span>
                        {tr('co.check')} · {tr(full ? 'council.review' : 'co.skip')}
                    </span>
                    <strong>
                        {tr('co.release')} · {tr('chat.you')}
                    </strong>
                    <small>{tr(full || discussion ? 'council.notice' : 'co.listen')}</small>
                </div>
            </div>
            <div className="council-footer">
                {discussion &&
                    (attached ? (
                        <p role="alert">{tr('council.acpFiles')}</p>
                    ) : (
                        <label className="council-toggle">
                            <input
                                type="checkbox"
                                data-testid="council-text-consent"
                                disabled={busy}
                                checked={consent === consentKey}
                                onChange={e => consentTo(e.target.checked ? consentKey : '')}
                            />
                            <span>{tr('council.acpConsent')}</span>
                        </label>
                    ))}
                {error && <p role="alert">{error}</p>}
                <div className="council-actions">
                    <b title={estimate.unknown ? undefined : cost.title}>
                        {tr('council.estimate', {
                            n: estimate.turns,
                            cost: !estimate.unknown
                                ? cost.text
                                : estimate.tokens
                                  ? tr('council.partialEstimate', { cost: cost.text })
                                  : tr('task.notEnoughHistoryYet'),
                        })}
                    </b>
                    <button disabled={busy} onClick={close}>
                        {tr(attached ? 'media.keep' : 'tray.cancel')}
                    </button>
                    <button
                        className="primary"
                        data-testid="council-start"
                        disabled={!ready || busy}
                        onClick={start}
                    >
                        {tr('council.start')}
                    </button>
                </div>
            </div>
        </dialog>
    );
}

function original(text: string, labels?: number[]) {
    // Reviewers used anonymous, per-review letters. Keep the raw answer intact and show how to read it.
    return (
        <details>
            <summary>
                {tr('council.original')}
                {labels?.map((seat, index) => ' · ' + letter(index) + ' → ' + proposal(seat))}
            </summary>
            <pre>{text}</pre>
        </details>
    );
}

function Proposal({ entry }: { entry: Entry }) {
    const parsed = entry.step === 'synthesis' ? parseSynthesis(entry.text) : parseProposal(entry.text);
    if (!parsed)
        return (
            <>
                <small>{tr('council.unparsed')}</small>
                <pre>{entry.text}</pre>
            </>
        );
    const risks = 'risks' in parsed ? parsed.risks : parsed.disagreements;
    return (
        <>
            <p>{parsed.summary}</p>
            <ol>
                {parsed.steps.map((step, n) => (
                    <li key={n}>{step}</li>
                ))}
            </ol>
            {risks.length > 0 && (
                <>
                    <b>{tr('risks' in parsed ? 'council.risk' : 'council.disagreements')}</b>
                    <ul>
                        {risks.map((risk, n) => (
                            <li key={n}>{risk}</li>
                        ))}
                    </ul>
                </>
            )}
            {'effort' in parsed && (
                <p>
                    {tr('council.effort')} · {parsed.effort}
                </p>
            )}
            {original(entry.text)}
        </>
    );
}

const criteria = ['correctness', 'risk', 'effort', 'fit'] as const;
// Use the archived routing decision, not the island's current model capabilities.
// A synthesis has seat -1 but occupies the last slot in the attachment manifest.
function seatMedia(c: Council, seat: number) {
    const index = seat < 0 ? c.seats.length : seat;
    const island = (c.seats[index] ?? c.synthesis)?.island;
    if (island && c.textOnly?.includes(island)) return <small>{tr('council.acpLabel')}</small>;
    if (!c.attachments?.images.length) return null;
    return (
        <small className="seat-media">
            {c.attachments.receive[index]
                ? tr('media.count', { n: c.attachments.images.length })
                : tr('share.noImage')}
        </small>
    );
}

function Reviews({ c, reviews, current }: { c: Council; reviews: Entry[]; current: boolean }) {
    const rows = reviews.map(e => {
        const labels = e.labels ?? reviewLabels(c, e.seat);
        return { e, labels, review: parseReview(e.text, labels) };
    });
    const scores = rows.flatMap(r => r.review?.scores ?? []);
    return (
        <>
            {scores.length > 0 && (
                <div className="council-comparison">
                    <table data-testid={current ? 'council-score' : undefined}>
                        <caption>{tr('council.scoring')}</caption>
                        <thead>
                            <tr>
                                <th scope="col">{tr('council.draft')}</th>
                                {criteria.map(k => (
                                    <th key={k} scope="col">
                                        {tr('council.' + k)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {c.seats.map((_, seat) => {
                                const votes = scores.filter(r => r.seat === seat);
                                return (
                                    <tr key={seat}>
                                        <th scope="row">{letter(seat)}</th>
                                        {criteria.map(k => (
                                            <td key={k}>
                                                {votes.length
                                                    ? num(
                                                          language(),
                                                          votes.reduce((sum, x) => sum + x[k], 0) /
                                                              votes.length,
                                                      )
                                                    : '—'}
                                            </td>
                                        ))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {rows.map(({ e, labels, review }) => (
                <div key={e.thread} className="council-review">
                    {!(current && live(c)) && seatMedia(c, e.seat)}
                    {review ? (
                        <>
                            <b>
                                {tr('council.recommend', {
                                    from: letter(e.seat),
                                    to: proposal(review.recommend),
                                })}
                            </b>
                            <p>{review.why}</p>
                            {review.scores.map(row => (
                                <p key={row.seat}>
                                    <strong>
                                        {tr('council.objection', { proposal: proposal(row.seat) })}
                                    </strong>{' '}
                                    · {row.objection}
                                </p>
                            ))}
                        </>
                    ) : (
                        <b>
                            {letter(e.seat)} · {tr('council.unscored')}
                        </b>
                    )}
                    {original(e.text, labels)}
                </div>
            ))}
        </>
    );
}

function Round({
    s,
    c,
    round,
    open,
    actions,
}: {
    s: Snapshot;
    c: Council;
    round: number;
    open: (thread: string) => void;
    actions?: (entry: Entry, picked: boolean) => React.ReactNode;
}) {
    const [selected, select] = useState<string>();
    const latest = new Map<string, Entry>();
    for (const e of c.entries) if (e.round === round) latest.set(e.step + e.seat, e);
    const entries = [...latest.values()];
    const ready = entries.filter(e => e.status === 'completed' && e.text.trim());
    const proposals = ready.filter(e => e.step !== 'review');
    const reviews = ready.filter(e => e.step === 'review');
    const current = round === c.round;
    const picked = proposals.find(e =>
        selected ? e.thread === selected : current && e.seat === c.decision?.seat,
    );
    const chosen = picked ?? proposals[0];
    const blind = current && live(c);
    const receipt = (seat: number) => !blind && seatMedia(c, seat);
    const progress = (e?: Entry) =>
        e && (
            <button
                key={e.thread}
                title={tr('inbox.openThread')}
                disabled={!s.state.threads.some(t => t.id === e.thread)}
                onClick={() => open(e.thread)}
            >
                {tr('council.' + e.step)} · {tr('work.' + e.status)}
            </button>
        );
    return (
        <>
            {c.seats.map((_, n) => {
                const draft = latest.get('draft' + n);
                return (
                    <div key={n} className="council-progress">
                        <b>{tr('council.seat', { id: letter(n) })}</b>
                        {!blind && draft && <span>{author(s, c, draft)}</span>}
                        {receipt(n)}
                        {progress(draft)}
                        {progress(latest.get('review' + n))}
                    </div>
                );
            })}
            {entries
                .filter(e => e.step === 'synthesis')
                .map(e => (
                    <div key={e.thread} className="council-progress">
                        {!blind && <span>{author(s, c, e)}</span>}
                        {receipt(e.seat)}
                        {progress(e)}
                    </div>
                ))}
            {reviews.length > 0 && <Reviews c={c} reviews={reviews} current={current} />}
            {chosen && (
                <div className="council-options">
                    <div
                        className="council-actions proposal-choices"
                        role="radiogroup"
                        aria-label={tr('council.draft')}
                        onKeyDown={navigateChoices}
                    >
                        {proposals.map(entry => (
                            <button
                                key={entry.thread}
                                role="radio"
                                aria-checked={entry === picked}
                                tabIndex={entry === (picked ?? chosen) ? 0 : -1}
                                data-testid={current ? 'council-select-' + entry.seat : undefined}
                                onClick={() => select(entry.thread)}
                            >
                                {proposal(entry.seat)}{' '}
                                {entry === picked && <strong>{tr('council.selected')}</strong>}
                            </button>
                        ))}
                    </div>
                    {c.mode === 'compare' && chosen.seat !== -1 ? (
                        <div className="co-compare">
                            {proposals
                                .filter(e => e.seat >= 0)
                                .map(e => (
                                    <section key={e.thread} data-selected={picked === e}>
                                        <b>
                                            {proposal(e.seat)} · {author(s, c, e)}
                                        </b>
                                        {receipt(e.seat)}
                                        <p>{c.stances?.[e.seat]}</p>
                                        <Proposal entry={e} />
                                    </section>
                                ))}
                        </div>
                    ) : (
                        <>
                            {!blind && <small>{author(s, c, chosen)}</small>}
                            {receipt(chosen.seat)}
                            <Proposal entry={chosen} />
                        </>
                    )}
                    {actions?.(chosen, !!picked)}
                </div>
            )}
            {entries
                .filter(e => e.status === 'failed' && e.text)
                .map(e => (
                    <details key={e.thread} open>
                        <summary>
                            {blind ? proposal(e.seat) : author(s, c, e)} · {tr('work.failed')}
                        </summary>
                        <pre role="alert">{e.text}</pre>
                    </details>
                ))}
        </>
    );
}

function Retry({
    c,
    used,
    busy,
    send,
}: { c: Council; used: number } & Pick<ReturnType<typeof useCouncilCommand>, 'busy' | 'send'>) {
    const [cap, setCap] = useState(c.cap ?? null);
    const budget = c.pausedFor === 'budget';
    const invalid = budget && (!validCap(cap) || (cap !== null && cap <= used));
    return (
        <div className="council-retry">
            <p>
                {tr(
                    budget
                        ? 'task.budgetExhausted'
                        : c.pausedFor === 'quota'
                          ? 'task.pausedForQuota'
                          : 'council.interrupted',
                )}
            </p>
            {budget && <Cap label={tr('quota.newLimitTokens')} value={cap} change={setCap} />}
            {invalid && (
                <small role="alert">
                    {tr(!validCap(cap) ? 'council.invalidCap' : 'limit.budgetExhaustedRaiseTheLimitFirst')}
                </small>
            )}
            <button
                data-testid="council-retry"
                disabled={busy || invalid}
                onClick={() =>
                    void send({
                        op: 'retry',
                        id: c.id,
                        ...(budget && { cap }),
                    })
                }
            >
                {tr(budget ? 'quota.raiseLimitAndContinue' : 'council.retry')}
            </button>
        </div>
    );
}

type CardProps = {
    s: Snapshot;
    c: Council;
    open: (thread: string) => void;
    fill: (text: string) => void;
    promote?: (goal: string, seat?: number) => void;
};
export { councilLines, selectedLines } from '../shared/council';
function Selections({
    s,
    c,
    fill,
    promote,
    disabled,
    send,
}: Omit<CardProps, 'open'> & { disabled: boolean; send: ReturnType<typeof useCouncilCommand>['send'] }) {
    const [added, mark] = useState<Record<string, string>>({});
    const task = s.state.tasks.find(t => t.coordinator?.thread === c.origin);
    const used = task?.councilSources?.includes(c.id);
    const [selected, change] = useState<Record<string, string>>({});
    const groups = useMemo(() => councilLines(s, c), [s, c]);
    const text = selectedLines(groups, selected);
    const count = Object.keys(selected).length;
    const valid = !!text && !disabled;
    const duplicate = Object.entries(selected).some(([id, value]) => added[id] === value.trim());
    const take = (toTask: boolean) => {
        if (!valid || (toTask ? used || text.length > 32000 : duplicate || text.length > 200000)) return;
        void send({ op: 'excerpt', id: c.id, origin: c.origin, round: c.round, selected }, result => {
            if (result !== text) throw Error(tr('cardPlan.stale'));
            if (toTask) promote?.(text);
            else {
                fill(text);
                mark({
                    ...added,
                    ...Object.fromEntries(
                        Object.entries(selected).map(([key, value]) => [key, value.trim()]),
                    ),
                });
                change({});
            }
        });
    };
    return (
        <details className="council-picks">
            <summary>{tr('share.choose')}</summary>
            <small>{tr('share.partial')}</small>
            {groups.map(({ thread, source, lines }) => (
                <section key={thread}>
                    <b>{source}</b>
                    {lines.map((line, n) => {
                        const id = thread + ':' + n,
                            checked = selected[id] !== undefined;
                        return (
                            <div className="council-line" key={id}>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={disabled}
                                        data-testid="council-pick"
                                        onChange={() => {
                                            const next = { ...selected };
                                            if (checked) delete next[id];
                                            else next[id] = added[id] ?? line;
                                            change(next);
                                        }}
                                    />
                                    <span>
                                        #{n + 1} {line}
                                        {added[id] && (
                                            <small className="council-added"> ✓ {tr('co.added')}</small>
                                        )}
                                    </span>
                                </label>
                                {checked && (
                                    <textarea
                                        aria-label={source + ' #' + (n + 1)}
                                        rows={2}
                                        disabled={disabled}
                                        value={selected[id]}
                                        onChange={e => change({ ...selected, [id]: e.target.value })}
                                    />
                                )}
                            </div>
                        );
                    })}
                </section>
            ))}
            {text && (
                <details className="council-excerpt">
                    <summary>{tr('co.preview', { n: count })}</summary>
                    <pre>{text}</pre>
                </details>
            )}
            <div role="status">
                {duplicate && <small>{tr('co.duplicate')}</small>}
                {!count && Object.keys(added).length > 0 && <small>✓ {tr('co.added')}</small>}
                {count > 0 && !text && <small>{tr('co.empty')}</small>}
            </div>
            <div className="council-actions">
                <small>
                    ✓ {num(s.settings.language, count)} · {num(s.settings.language, text.length)} /{' '}
                    {num(s.settings.language, 200000)}
                    {promote && !used && text.length > 32000 && (
                        <strong>
                            {' '}
                            · {tr('task.taskGoal')} ≤ {num(s.settings.language, 32000)}
                        </strong>
                    )}
                </small>
                {count > 0 && (
                    <button disabled={disabled} onClick={() => change({})}>
                        {tr('co.clear')}
                    </button>
                )}
                <button
                    data-testid="picks-append"
                    disabled={!valid || duplicate || text.length > 200000}
                    onClick={() => take(false)}
                >
                    {tr('tea.append')}
                </button>
                {promote && !used && (
                    <button
                        data-testid="picks-task"
                        disabled={!valid || text.length > 32000}
                        onClick={() => take(true)}
                    >
                        {task ? draftLabel(task) : tr('co.transfer')}
                    </button>
                )}
            </div>
        </details>
    );
}
export function CouncilCard({ s, c, open, fill, promote }: CardProps) {
    const { busy, send, error } = useCouncilCommand();
    const [revise, edit] = useState(false),
        [feedback, write] = useState('');
    const used = c.entries.reduce((n, e) => n + e.tokens, 0);
    const usage = tokenSummary(s.settings.language, used, value => tokens(used, value));
    const deciding = c.phase === 'deciding' || c.phase === 'set-aside';
    const ended = c.phase === 'adopted' || c.phase === 'stopped';
    const source = s.state.threads.find(t => t.id === c.origin);
    const locked =
        source?.archivedAt || source?.relayTo
            ? tr('council.transcript')
            : s.busyThreads?.includes(c.origin)
              ? tr('polish.busy')
              : s.councils?.some(other => other.origin === c.origin && other.id !== c.id && live(other))
                ? tr('council.active')
                : '';
    const canEdit = !busy && !locked;
    const task = s.state.tasks.find(t => t.coordinator?.thread === c.origin);
    const phase = c.decision
        ? tr('council.adopted', { proposal: proposal(c.decision.seat) })
        : c.phase === 'set-aside'
          ? tr('council.defer')
          : tr(c.phase === 'stopped' ? 'inbox.stopped' : deciding ? 'council.waiting' : 'council.' + c.phase);
    const actions = (e: Entry, picked: boolean) => {
        const name = proposal(e.seat);
        const adopt = () => {
            if (!picked || !canEdit) return;
            const title = tr('council.draftTitle', { proposal: name, author: author(s, c, e) });
            void send({ op: 'adopt', id: c.id, round: c.round, seat: e.seat }, () =>
                fill(title + '\n' + e.text),
            );
        };
        return (
            <>
                {deciding && <small>{tr('council.adoptNote')}</small>}
                {deciding && !picked && <p role="status">{tr('council.pickFirst')}</p>}
                <fieldset className="council-actions proposal-use" disabled={!picked}>
                    {deciding && (
                        <button
                            className="primary"
                            data-testid="council-adopt"
                            disabled={!canEdit}
                            onClick={adopt}
                        >
                            {picked ? tr('council.adopt', { proposal: name }) : tr('council.adoptPicked')}
                        </button>
                    )}
                    {promote &&
                        !task?.councilSources?.includes(c.id) &&
                        (!c.decision || c.decision.seat === e.seat) && (
                            <button
                                data-testid="council-promote"
                                disabled={!canEdit}
                                onClick={() => picked && canEdit && promote(e.text, e.seat)}
                            >
                                {picked && name + ' → '} {task ? draftLabel(task) : tr('co.transfer')}
                            </button>
                        )}
                </fieldset>
            </>
        );
    };
    return (
        <section className="approval council-card" data-testid="council-card" data-phase={c.phase}>
            <div className="council-heading">
                <b>
                    {tr('co.' + (c.mode ?? 'council'))} · {tr('council.round', { n: c.round })}
                </b>
                <strong role="status">{phase}</strong>
                {!ended && (
                    <button
                        data-testid="council-stop"
                        disabled={busy}
                        onClick={() => void send({ op: 'stop', id: c.id })}
                    >
                        <Icon name="stop" /> {tr('inbox.stop')}
                    </button>
                )}
            </div>
            {c.decision && (
                <small>
                    {tr('chat.you')} ·{' '}
                    {date(s.settings.language, c.decision.at, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                    })}
                </small>
            )}
            {source && !live(c) && (
                <Role s={s} label={tr('co.host')} island={source.island} model={source.options.model} />
            )}
            {c.textOnly?.length && <small>{tr('co.textOnly')}</small>}
            {task?.councilSources?.includes(c.id) && <LinkedWork s={s} task={task} id={c.id} />}
            <p className="council-question">{c.question}</p>
            {c.base && <small>{c.base}</small>}
            {c.attachments && (
                <>
                    <SentImages thread={c.origin} turn={c.id} names={c.attachments.images} />
                    {c.attachments.files.map((f, n) => (
                        <details key={n}>
                            <summary>
                                {f.name} · {tr('text' in f ? 'attach.text' : 'attach.reference')}
                            </summary>
                            <pre>{'text' in f ? f.text : f.path}</pre>
                        </details>
                    ))}
                </>
            )}
            {c.cap ? (
                <Meter used={used} cap={c.cap} />
            ) : (
                <small title={usage.title}>{tr('chronicle.tokens', { tokens: usage.text })}</small>
            )}
            {c.round > 1 && (
                <details>
                    <summary>{tr('council.round', { n: 1 })}</summary>
                    <Round s={s} c={c} round={1} open={open} />
                    {c.feedback && (
                        <p>
                            {tr('chat.you')} · {c.feedback}
                        </p>
                    )}
                </details>
            )}
            <Round
                key={c.round}
                s={s}
                c={c}
                round={c.round}
                open={open}
                actions={deciding || c.decision ? actions : undefined}
            />
            {deciding && (
                <Selections
                    key={'picks' + c.round}
                    s={s}
                    c={c}
                    fill={fill}
                    promote={promote}
                    send={send}
                    disabled={!canEdit}
                />
            )}
            {locked && (deciding || c.phase === 'paused') && <small>{locked}</small>}
            {c.phase === 'paused' && <Retry c={c} used={used} busy={!canEdit} send={send} />}
            {deciding && (
                <>
                    <div className="council-actions">
                        {(!c.mode || c.mode === 'council') && (
                            <>
                                <button
                                    data-testid="council-revise"
                                    aria-expanded={revise}
                                    disabled={!canEdit || c.round >= c.rounds}
                                    onClick={() => edit(!revise)}
                                >
                                    {tr('council.revise')}
                                </button>
                                {c.round >= c.rounds && <small>{tr('council.lastRound')}</small>}
                            </>
                        )}
                        {c.phase === 'deciding' && (
                            <button
                                data-testid="council-defer"
                                disabled={busy}
                                onClick={() => void send({ op: 'defer', id: c.id }, () => edit(false))}
                            >
                                {tr('council.defer')}
                            </button>
                        )}
                    </div>
                    {revise && c.round < c.rounds && (
                        <>
                            <label>
                                {tr('council.feedback')}
                                <textarea
                                    data-testid="council-feedback"
                                    rows={3}
                                    maxLength={8000}
                                    value={feedback}
                                    onChange={e => write(e.target.value)}
                                />
                            </label>
                            <button
                                data-testid="council-send-feedback"
                                disabled={!canEdit || !feedback.trim()}
                                onClick={() =>
                                    void send({ op: 'revise', id: c.id, feedback: feedback.trim() }, () =>
                                        edit(false),
                                    )
                                }
                            >
                                {tr('council.sendFeedback')}
                            </button>
                        </>
                    )}
                </>
            )}
            {error && <p role="alert">{error}</p>}
        </section>
    );
}
