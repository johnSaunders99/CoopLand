import { humanReviewKey, inboxNow } from '../shared/task-result';
import { IssueBoard } from './task-issues';
import type { Assignment, Task } from '../shared/tasks';
import { ScopeBoard } from './task-access';
import { Icon, StatusBadge, toneOfInbox } from './status-badge';
import { threadTitle } from '../shared/i18n/legacy';
import { LanguageContext, useT } from './language';
import { countText, tr, text, language } from '../shared/i18n';
import { ledger } from '../shared/ledger';
import { workCounts } from '../shared/work';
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
import { Markdown } from './markdown';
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
                    <LanguageContext.Provider value={lang}>
                        <Markdown thread={floating ? undefined : i.thread} text={d.plan} />
                    </LanguageContext.Provider>
                </div>
            )}
            <ChangesPreview disclosure value={d?.preview} thread={floating ? undefined : i.thread} />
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
    const [busy, B] = useState(false);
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
                {!previewShown && <ChangesPreview disclosure value={d.preview} thread={i.thread} />}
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
    return (
        <QuestionForm
            questions={d.questions}
            busy={busy}
            send={answers => submit(() => window.coop.answer(i.thread!, i.request!, answers))}
            skip={() => submit(() => window.coop.answer(i.thread!, i.request!, null))}
            onOpenThread={onOpenThread}
        />
    );
}

export function QuestionForm({
    questions,
    busy,
    send,
    skip,
    onOpenThread,
}: {
    questions: Question[];
    busy: boolean;
    send: (answers: Record<string, string>) => void;
    skip?: () => void;
    onOpenThread?: () => void;
}) {
    const uid = useId(),
        [choices, C] = useState<Record<string, string[]>>({}),
        [other, O] = useState<Record<string, string>>({}),
        answers = collectAnswers(questions, choices, other);
    return (
        <div className="questions">
            {questions.map((q, qi) => (
                <fieldset key={q.question} disabled={busy}>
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
                    onClick={() => send(answers)}
                >
                    {tr('inbox.send')}
                </button>
                {skip && (
                    <button disabled={busy} onClick={skip}>
                        {tr('inbox.skip')}
                    </button>
                )}
                {onOpenThread && <button onClick={onOpenThread}>{tr('inbox.openThread')}</button>}
            </div>
        </div>
    );
}
// A non-blocking question has no request id. Send only the user's choices, not provider
// instructions. Numbering preserves order and keeps slash-like answers literal.
export function asyncReply(questions: Question[], answers: Record<string, string>) {
    return questions.map((q, n) => `${n + 1}. ${answers[q.question]}`).join('\n');
}
export function AsyncQuestions({
    questions,
    send,
}: {
    questions: Question[];
    send: (text: string) => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    return (
        <QuestionForm
            questions={questions}
            busy={busy}
            send={answers => {
                setBusy(true);
                void send(asyncReply(questions, answers)).finally(() => setBusy(false));
            }}
        />
    );
}
const groups = () => [
    [
        'decision',
        tr('inbox.yourDecision'),
        'approval',
        'question',
        'council',
        'draft',
        'review',
        'merge',
        'missing',
        'budget',
        'delivery',
    ],
    [
        'issues',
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
    ['completed', tr('inbox.completed'), 'done', 'taskDone'],
];

function hasActiveBackground(i: InboxItem, s: Snapshot) {
    if (i.kind === 'done' && i.thread) return workCounts(s.work?.[i.thread] ?? []).n > 0;
    if (i.kind === 'taskDone' && i.task)
        return s.state.threads.some(t => t.task === i.task && workCounts(s.work?.[t.id] ?? []).n > 0);
    return false;
}
function hasOpenIssue(i: InboxItem, s: Snapshot) {
    if (i.thread && removalPending(s.state, i.thread)) return true;
    return s.inbox.some(
        other =>
            other.state === 'open' &&
            !['done', 'taskDone'].includes(other.kind) &&
            ((i.thread && other.thread === i.thread) || (i.task && other.task === i.task)),
    );
}

// Group pure completion notices by task or project when 2+ accumulate.
// Notices with running background work or concurrent open issues stay directly visible.
export function groupCompletedInbox(items: InboxItem[], s: Snapshot) {
    const standalone: InboxItem[] = [];
    const buckets = new Map<string, { key: string; label: string; items: InboxItem[] }>();
    for (const i of items) {
        if (hasActiveBackground(i, s) || hasOpenIssue(i, s)) {
            standalone.push(i);
            continue;
        }
        const th = i.thread ? s.state.threads.find(t => t.id === i.thread) : undefined;
        const taskId = i.task ?? th?.task;
        const projectId = taskId ? undefined : th?.project;
        const key = taskId ? 'task:' + taskId : projectId ? 'project:' + projectId : 'other';
        if (!buckets.has(key)) {
            const label = taskId
                ? s.state.tasks.find(t => t.id === taskId)?.title || text(s.settings.language, i, 'title')
                : projectId
                  ? s.state.projects.find(p => p.id === projectId)?.name || tr('inbox.completed')
                  : tr('inbox.completed');
            buckets.set(key, { key, label, items: [] });
        }
        buckets.get(key)!.items.push(i);
    }
    const folded: { key: string; label: string; items: InboxItem[] }[] = [];
    for (const bucket of buckets.values()) {
        if (bucket.items.length >= 2) folded.push(bucket);
        else standalone.push(bucket.items[0]);
    }
    return { standalone, folded };
}

export function InboxPage({
    s,
    act,
    go,
    focus,
    now,
    pendingOnly = false,
    dispatches = [],
}: {
    pendingOnly?: boolean;
    dispatches?: { task: Task; assignment: Assignment }[];
    s: Snapshot;
    act: Act;
    go: (t: Target) => void;
    focus: string;
    now: number;
}) {
    const tr = useT();
    const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
    const history = React.useRef<HTMLDetailsElement>(null);
    useEffect(() => {
        if (!focus) return;
        const target = document.getElementById('inbox-' + focus);
        // Only a direct link into history unfolds it. Answering a live
        // request must not switch the view to all the settled requests.
        if (target && history.current?.contains(target)) history.current.open = true;
        target?.scrollIntoView({ block: 'center' });
    }, [focus]);
    const active = new Set(inboxNow(s, now));
    const row = (i: InboxItem) => {
        const age = Math.max(0, Math.floor((now - i.at) / 60000)),
            live = i.state === 'open';
        const th = s.state.threads.find(t => t.id === i.thread),
            busy = !!th && ledger(s.logs[th.id]).busy;
        const pending = !!i.thread && removalPending(s.state, i.thread);
        const task = i.task && active.has(i) && s.state.tasks.find(t => t.id === i.task);
        const verify =
            task &&
            i.key.startsWith('issue:') &&
            task.issues?.find(issue => i.key === humanReviewKey(task, issue));
        if (task && verify)
            return (
                <article className="panel inboxrow" id={'inbox-' + i.id} key={i.id}>
                    <h3>
                        {task.title} · {tr('delivery.review')}
                    </h3>
                    <IssueBoard t={task} decision={verify.id} run={cmd => act(() => window.coop.task(cmd))} />
                </article>
            );
        if (task && i.key.startsWith('scope:'))
            return (
                <article className="panel inboxrow" id={'inbox-' + i.id} key={i.id}>
                    <h3>
                        {task.title} · {tr('scope.title')}
                    </h3>
                    <ScopeBoard
                        t={task}
                        s={s}
                        decision={i.key.slice(6)}
                        run={cmd => act(() => window.coop.task(cmd))}
                    />
                </article>
            );
        const background = live && i.kind === 'done' && i.thread ? workCounts(s.work?.[i.thread] ?? []).n : 0;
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
                    <StatusBadge
                        {...toneOfInbox(i.kind, live)}
                        small
                        label={tr(i.key.startsWith('scope:') ? 'scope.title' : kindLabels[i.kind])}
                    />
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
                    <p>
                        {background
                            ? tr('watch.background', { n: background })
                            : text(language(), i, 'detail')}
                    </p>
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
                            {i.kind === 'budget' && !th?.council && (
                                <button
                                    disabled={busy || !!th?.relayTo}
                                    onClick={() => act(() => budgetContinue(s, i))}
                                >
                                    {tr('inbox.continue')}
                                </button>
                            )}
                            {i.kind === 'limit' && i.thread && !th?.council && (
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
                                !th?.council &&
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
                                <button
                                    onClick={() =>
                                        go({
                                            type: 'task',
                                            id: i.task!,
                                            ...(i.assignment &&
                                                !i.key.startsWith('scope:') && { assignment: i.assignment }),
                                        })
                                    }
                                >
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
    const earlier = items.filter(
        i => i.state === 'open' && !active.has(i) && i.kind !== 'done' && i.kind !== 'taskDone',
    );
    const handled = items
        .filter(i => i.state !== 'open')
        .sort((a, b) => (b.closedAt ?? b.at) - (a.closedAt ?? a.at));
    return (
        <section className="taskpage inboxpage">
            <small className="eyebrow">{tr('inbox.workspaceInbox')}</small>
            <h1>{tr('inbox.needsAttention')}</h1>
            {!active.size && !dispatches.length && <p role="status">{tr('inbox.noItems')}</p>}
            {dispatches.map(({ task, assignment }) => (
                <article className="panel inboxrow" key={JSON.stringify([task.id, assignment.id])}>
                    <small>
                        {task.title} · {tr('board.manual')}
                    </small>
                    <h3>
                        {assignment.key} · {assignment.title}
                    </h3>
                    <button onClick={() => go({ type: 'task', id: task.id, evidence: true })}>
                        {tr('inbox.openTask')}
                    </button>
                </article>
            ))}
            {groups().map(([id, name, ...k]) => {
                const xs = items.filter(
                    i => (id === 'completed' ? i.state === 'open' : active.has(i)) && k.includes(i.kind),
                );
                if (id === 'completed') {
                    const count = earlier.length + xs.length + handled.length;
                    if (pendingOnly || !count) return null;
                    const { standalone, folded } = groupCompletedInbox(xs, s);
                    return (
                        <details key={id} ref={history} data-testid="inbox-history">
                            <summary>
                                {tr('delivery.more')} · {tr('delivery.evidence')} ({count})
                            </summary>
                            {earlier.map(row)}
                            {!!xs.length && (
                                <>
                                    <h2>
                                        {name} <small>{xs.length}</small>
                                    </h2>
                                    {standalone.map(row)}
                                    {folded.map(g => {
                                        const expanded =
                                            openGroups[g.key] ?? g.items.some(i => i.id === focus);
                                        const latest = g.items[0];
                                        const age = Math.max(0, Math.floor((now - latest.at) / 60000));
                                        return (
                                            <section
                                                key={g.key}
                                                className="panel inbox-done-group"
                                                data-testid="inbox-done-group"
                                                data-group={g.key}
                                            >
                                                <button
                                                    type="button"
                                                    className="inbox-group-toggle"
                                                    aria-expanded={expanded}
                                                    onClick={() =>
                                                        setOpenGroups(prev => ({
                                                            ...prev,
                                                            [g.key]: !expanded,
                                                        }))
                                                    }
                                                >
                                                    <Icon name="chevron" />
                                                    <span className="inbox-group-label">{g.label}</span>
                                                    <small className="inbox-group-meta">
                                                        {countText('inbox.completedGroup', g.items.length)}
                                                        {tr('punct.dot')}
                                                        {age
                                                            ? tr('inbox.ageMinAgo', { age })
                                                            : tr('inbox.justNow')}
                                                    </small>
                                                </button>
                                                {expanded && (
                                                    <div className="inbox-group-items">
                                                        {g.items.map(row)}
                                                    </div>
                                                )}
                                            </section>
                                        );
                                    })}
                                </>
                            )}
                            {!!handled.length && (
                                <h2>
                                    {tr('inbox.handled')} <small>{handled.length}</small>
                                </h2>
                            )}
                            {handled.map(row)}
                        </details>
                    );
                }
                if (!xs.length) return null;
                return (
                    <section key={id}>
                        <h2>
                            {name} <small>{xs.length}</small>
                        </h2>
                        {xs.map(row)}
                    </section>
                );
            })}
        </section>
    );
}
