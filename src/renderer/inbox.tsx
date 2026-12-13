import { threadTitle } from '../shared/i18n/legacy';
import { useT } from './language';
import { tr, text, language } from '../shared/i18n';
import { ledger } from '../shared/ledger';
import { resumeNow, handoff, budgetContinue } from './quota';
import React, { useState, useEffect, useId } from 'react';
import {
    removalPending,
    kindLabels,
    type InboxItem,
    type Snapshot,
    type Target,
    type Question,
} from '../shared/types';
import { ApprovalButtons } from './allow-commands';
import { ChangesPreview, ReceiptControls } from './flow';
import Markdown from 'react-markdown';
type Act = (f: () => Promise<unknown>) => Promise<void>;
const selection = <T,>(values: Record<string, T>, key: string, fallback: T): T =>
    Object.hasOwn(values, key) ? values[key] : fallback;
export function collectAnswers(
    questions: Question[],
    choices: Record<string, string[]>,
    other: Record<string, string>,
) {
    return Object.fromEntries(
        questions.map(q => {
            const custom = selection(other, q.question, '').trim(),
                labels = selection(choices, q.question, []);
            return [q.question, [...labels, ...(custom ? [custom] : [])].join(', ')];
        }),
    );
}
export function requestData(i: InboxItem, s: Snapshot) {
    return s.logs[i.thread!]?.find(
        e =>
            e.turnId === i.turn &&
            e.data.id === i.request &&
            e.kind === (i.kind === 'question' ? 'input.requested' : 'approval.requested'),
    )?.data;
}
// A long command reads as code in a bounded block, so the decision buttons stay in view.
export const longCommand = (text: string) => text.length > 80 || /\n/.test(text);
export function ApprovalContent({
    i,
    s,
    floating = false,
}: {
    i: InboxItem;
    s: Snapshot;
    floating?: boolean;
}) {
    const d = requestData(i, s),
        lang = s.settings.language,
        detail = text(lang, i, 'detail');
    const raw = d?.rawCommand,
        reason = d && text(lang, d, 'reason');
    return (
        <div className="request-content">
            {longCommand(detail) ? <pre className="request-command">{detail}</pre> : <p>{detail}</p>}
            {typeof d?.plan === 'string' && (
                <div className="request-plan">
                    <Markdown
                        skipHtml
                        components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}
                    >
                        {d.plan}
                    </Markdown>
                </div>
            )}
            <ChangesPreview value={d?.preview} thread={floating ? undefined : i.thread} />
            {raw && raw !== detail && <pre className="request-command">{raw}</pre>}
            {reason && reason !== detail && (
                <p className={d?.collabTarget ? 'collab-prompt' : undefined}>{reason}</p>
            )}
        </div>
    );
}
export function RequestForm({
    i,
    s,
    act,
    onOpenThread,
    floating = false,
    previewShown = false,
}: {
    floating?: boolean;
    previewShown?: boolean;
    onOpenThread?: () => void;
    i: InboxItem;
    s: Snapshot;
    act: Act;
}) {
    const d = requestData(i, s);
    const uid = useId(),
        [choices, C] = useState<Record<string, string[]>>({}),
        [other, O] = useState<Record<string, string>>({}),
        [busy, B] = useState(false);
    const submit = (f: () => Promise<void>) => {
        if (!busy)
            void act(async () => {
                B(true);
                try {
                    await f();
                } catch (e) {
                    B(false);
                    throw e;
                }
                if (!floating) B(false);
            });
    };
    if (!d) return null;
    if (i.kind === 'approval')
        return (
            <>
                {!previewShown && <ChangesPreview value={d.preview} thread={i.thread} />}
                {d.sharedModules === 'yes' && (
                    <small className="approval-note" data-testid="shared-modules">
                        {tr('approval.sharedModules')}
                    </small>
                )}
                <ApprovalButtons
                    s={s}
                    thread={i.thread!}
                    data={d}
                    run={submit}
                    busy={busy}
                    floating={floating}
                />
            </>
        );
    const questions: Question[] = d.questions,
        answers = collectAnswers(questions, choices, other);
    return (
        <div className="questions">
            {questions.map((q, qi) => (
                <fieldset key={q.question}>
                    <legend>
                        {q.header && <span className="q-header">{q.header}</span>}
                        {q.question}
                    </legend>
                    {q.multiSelect && <small>{tr('inbox.multipleSelections')}</small>}
                    <div className="actions">
                        {q.options.map((o, oi) => {
                            // The description is read as the option's description, so its name stays the label.
                            const hint = o.description ? `${uid}-${qi}-${oi}` : undefined,
                                labels = selection(choices, q.question, []),
                                on = labels.includes(o.label);
                            return (
                                <button
                                    key={o.label}
                                    aria-pressed={on}
                                    aria-describedby={hint}
                                    onClick={() => {
                                        C({
                                            ...choices,
                                            [q.question]: on
                                                ? labels.filter(l => l !== o.label)
                                                : q.multiSelect
                                                  ? [...labels, o.label]
                                                  : [o.label],
                                        });
                                        if (!q.multiSelect) O({ ...other, [q.question]: '' });
                                    }}
                                >
                                    <span>
                                        {on && <span aria-hidden="true">✓ </span>}
                                        {o.label}
                                    </span>
                                    {hint && (
                                        <small id={hint} aria-hidden="true">
                                            {o.description}
                                        </small>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                    <label>
                        {tr('inbox.other')}
                        <input
                            maxLength={2000}
                            value={selection(other, q.question, '')}
                            onChange={e => {
                                O({ ...other, [q.question]: e.target.value });
                                if (!q.multiSelect) C({ ...choices, [q.question]: [] });
                            }}
                        />
                    </label>
                </fieldset>
            ))}
            <div className="actions">
                <button
                    className="primary"
                    disabled={busy || Object.values(answers).some(a => !a || a.length > 2000)}
                    onClick={() => submit(() => window.coop.answer(i.thread!, i.request!, answers))}
                >
                    {tr('inbox.send')}
                </button>
                <button
                    disabled={busy}
                    onClick={() => submit(() => window.coop.answer(i.thread!, i.request!, null))}
                >
                    {tr('inbox.skip')}
                </button>
                {onOpenThread && <button onClick={onOpenThread}>{tr('inbox.openThread')}</button>}
            </div>
        </div>
    );
}
const groups = () => [
    [tr('inbox.yourDecision'), 'approval', 'question', 'draft', 'review', 'missing', 'budget', 'delivery'],
    [
        tr('inbox.potentialIssues'),
        'stuck',
        'loop',
        'failed',
        'limit',
        'interrupted',
        'quota',
        'removal',
        'ledgerRecovery',
    ],
    [tr('inbox.completed'), 'done', 'taskDone'],
];
export function InboxPage({
    s,
    act,
    go,
    focus,
    now,
    pendingOnly = false,
}: {
    pendingOnly?: boolean;
    s: Snapshot;
    act: Act;
    go: (t: Target) => void;
    focus: string;
    now: number;
}) {
    const tr = useT();
    useEffect(() => {
        if (focus) document.getElementById('inbox-' + focus)?.scrollIntoView({ block: 'center' });
    }, [focus]);
    const row = (i: InboxItem) => {
        const age = Math.max(0, Math.floor((now - i.at) / 60000)),
            live = i.state === 'open';
        const th = s.state.threads.find(t => t.id === i.thread),
            busy = !!th && ledger(s.logs[th.id]).busy;
        const pending = !!i.thread && removalPending(s.state, i.thread);
        const openThread = i.thread && !pending ? () => go({ type: 'thread', id: i.thread! }) : undefined;
        return (
            <article
                className="panel inboxrow"
                data-kind={i.kind}
                data-state={i.state}
                key={i.id}
                id={'inbox-' + i.id}
            >
                <small>
                    {i.state === 'expired' ? tr('inbox.expired') : !live ? tr('inbox.closed') : ''}
                    {groups()[0].includes(i.kind) ? '◇' : groups()[1].includes(i.kind) ? '△' : '✓'}{' '}
                    {tr(kindLabels[i.kind])}
                    {tr('punct.dot')}
                    {age ? tr('inbox.ageMinAgo', { age: age }) : tr('inbox.justNow')}
                </small>
                <h3>{text(language(), i, 'title')}</h3>
                {i.kind === 'removal' && th && (
                    <strong>{threadTitle(s.settings.language, s.state, th)}</strong>
                )}
                {i.kind === 'approval' ? (
                    <ApprovalContent i={i} s={s} />
                ) : (
                    <p>{text(language(), i, 'detail')}</p>
                )}
                {!live ? (
                    <small>
                        {tr('inbox.closedBy')}
                        {i.closedBy === 'user' ? tr('inbox.user') : tr('inbox.automatic')}
                    </small>
                ) : pending ? null : i.kind === 'question' ? (
                    <RequestForm i={i} s={s} act={act} onOpenThread={openThread} />
                ) : (
                    <>
                        {i.kind === 'approval' && <RequestForm previewShown i={i} s={s} act={act} />}
                        <div className="actions">
                            {i.kind === 'delivery' && (
                                <ReceiptControls
                                    value={s.state.receipts?.find(r => r.id === i.receipt)}
                                    island={s.settings.islands.find(is => is.id === th?.island)?.name ?? ''}
                                    act={act}
                                />
                            )}
                            {i.kind === 'budget' && (
                                <button
                                    disabled={busy || !!th?.relayTo}
                                    onClick={() => act(() => budgetContinue(s, i))}
                                >
                                    {tr('inbox.continue')}
                                </button>
                            )}
                            {i.kind === 'limit' && i.thread && (
                                <button
                                    disabled={busy || !!th?.relayTo}
                                    onClick={() =>
                                        act(() =>
                                            resumeNow(
                                                s,
                                                s.state.threads.find(t => t.id === i.thread)!,
                                            ),
                                        )
                                    }
                                >
                                    {tr('inbox.resumeNow')}
                                </button>
                            )}
                            {['budget', 'limit'].includes(i.kind) &&
                                i.thread &&
                                !s.state.threads.find(t => t.id === i.thread)?.role &&
                                !busy &&
                                !th?.relayTo && (
                                    <button
                                        onClick={() =>
                                            act(() =>
                                                handoff(
                                                    s,
                                                    s.state.threads.find(t => t.id === i.thread)!,
                                                    id => go({ type: 'thread', id }),
                                                ),
                                            )
                                        }
                                    >
                                        {tr('inbox.relay')}
                                    </button>
                                )}
                            {openThread && <button onClick={openThread}>{tr('inbox.openThread')}</button>}
                            {i.task && (
                                <button onClick={() => go({ type: 'task', id: i.task! })}>
                                    {tr('inbox.openTask')}
                                </button>
                            )}
                            {['stuck', 'loop'].includes(i.kind) && (
                                <button
                                    onClick={() =>
                                        act(() =>
                                            i.turn
                                                ? window.coop.stopTurn(i.thread!, i.turn)
                                                : window.coop.stop(i.thread!),
                                        )
                                    }
                                >
                                    {tr('inbox.stop')}
                                </button>
                            )}
                            {i.kind === 'stuck' && (
                                <button onClick={() => act(() => window.coop.inbox(i.id, 'wait'))}>
                                    {tr('inbox.keepWaiting')}
                                </button>
                            )}
                            {(['ledgerRecovery', 'quota', 'budget', 'limit'].includes(i.kind) ||
                                (!i.attempt && ['done', 'failed', 'taskDone', 'loop'].includes(i.kind))) && (
                                <button onClick={() => act(() => window.coop.inbox(i.id, 'dismiss'))}>
                                    {tr('inbox.dismiss')}
                                </button>
                            )}
                        </div>
                    </>
                )}
            </article>
        );
    };
    const items = [...s.inbox].reverse();
    return (
        <section className="taskpage inboxpage">
            <small className="eyebrow">{tr('inbox.workspaceInbox')}</small>
            <h1>{tr('inbox.needsAttention')}</h1>
            {groups().map(([name, ...k]) => {
                const xs = items.filter(i => i.state === 'open' && k.includes(i.kind));
                return (
                    <section key={name}>
                        <h2>
                            {name} <small>{xs.length}</small>
                        </h2>
                        {xs.length ? xs.map(row) : <p>{tr('inbox.noItems')}</p>}
                    </section>
                );
            })}
            {!pendingOnly && (
                <details>
                    <summary>{tr('inbox.handled')}</summary>
                    {items
                        .filter(i => i.state !== 'open')
                        .sort((a, b) => b.closedAt! - a.closedAt!)
                        .map(row)}
                </details>
            )}
        </section>
    );
}
