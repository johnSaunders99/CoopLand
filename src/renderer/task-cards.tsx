import { blockedByIssue } from '../shared/task-issues';
import { IssueLines } from './task-issues';
import { PlanChecks } from './task-preflight';
import { inspectPlan } from '../shared/task-preflight';
import {
    needsCheck as hasInspection,
    verifying,
    latestCheck,
    revisionCount,
    canRelease,
    revisionLimit,
    cardWarnings,
    done,
    status,
    terminal,
    current,
    pendingScope,
    currentDecision,
    completionKind,
    covers,
    type Task,
    type Assignment,
    type Action,
    type Command,
} from '../shared/tasks';
import { roundView, settledAssignment } from './round-view';
import {
    Hint,
    StatusBadge,
    ModeTag,
    Icon,
    Count,
    accessMode,
    toneOfVerification,
    toneOfThread,
} from './status-badge';
import { date, duration, tokenSummary } from '../shared/i18n/format';
import { countText, effortLabel, language, tokens, tr, text as fieldText } from '../shared/i18n';
import { useT } from './language';
import { Tip } from './tip';
import { pendingDelivery } from '../shared/thread-lock';
import { runningWork } from '../shared/work';
import { taskStates, needsDispatch, downstream, type BoardState, type RecoveryChoice } from './task-recovery';
import { scopeCardId } from './task-access';
import { Meter, resumeNow, handoff } from './quota';
import { forecast } from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Event, Snapshot } from '../shared/types';
import { workTime, addWork, plainLine } from '../shared/worktime';
import { byteSize } from '../shared/bytes';
import { assignmentUsage, tokenSum, combine, ledger, display, usdAmount, rate, fields } from './ledger';
import { color } from './timeline';
import { Reveal } from './flow';
import { stampLabel } from '../shared/stamp-label';
import { shownStatus, verifyState } from './verify';
import { WorktreeCard } from './worktree-card';
import { threadWatch } from '../shared/watch';
import { consistentOwner, deskTurn } from '../shared/activity';
import { RequestForm } from './inbox';
import { assignmentEffort, type TaskControls } from './task-draft';

const actionLabels = () => ({
    dispatch: tr('task.dispatch'),
    stop: tr('inbox.stop'),
    continue: tr('task.continueWork'),
    revise: tr('task.requestChanges'),
    redispatch: tr('task.redispatch'),
    pass: tr('task.approve'),
    override: tr('task.markAsDone'),
});
export function Inspection({ a, s, compact = false }: { a: Assignment; s: Snapshot; compact?: boolean }) {
    const w = a.collaboration;
    if (!w) return null;
    const last = latestCheck(a);
    const key = last?.state;
    const label =
        key === 'running'
            ? 'collab.checking'
            : key === 'pass'
              ? 'co.pass'
              : key === 'revise'
                ? revisionCount(a) >= w.maxRevisions
                    ? 'co.cap'
                    : 'co.revisions'
                : key === 'auth'
                  ? 'recovery.auth'
                  : key === 'limit'
                    ? 'task.pausedForQuota'
                    : key === 'invalid' || key === 'interrupted'
                      ? 'co.incomplete'
                      : current(a)?.status === 'completed'
                        ? 'co.pending'
                        : 'co.impl';
    return (
        <div className="co-check">
            <b>
                {compact && a.key + ' · '}
                {tr('co.' + w.checkMode)} {w.reviewerKey}{' '}
                {w.reviewer && s.settings.islands.find(i => i.id === w.reviewer)?.name}{' '}
                {hasInspection(a) && (
                    <>
                        {' '}
                        · {tr(label)} · {revisionCount(a)}/{w.maxRevisions}
                    </>
                )}
            </b>
            <small>
                {tr('co.release')} ·{' '}
                {tr(a.gate === 'review' || revisionLimit(a) ? 'chat.you' : 'inbox.automatic')}{' '}
                {done(a) ? '✓' : ''}
            </small>
            {!compact &&
                a.attempts
                    .flatMap(r => r.checks ?? [])
                    .map((v, i) => (
                        <details key={i} open={v === last}>
                            <summary>
                                {tr('review.version', { version: v.version.slice(0, 12) })} ·{' '}
                                {v === last ? tr(label) : tr('co.stale')}
                            </summary>
                            {v.items?.map((x, j) => (
                                <p key={j}>
                                    {x.pass ? '✓' : '×'} {w.criteria[j]} · {x.reason}
                                </p>
                            ))}
                        </details>
                    ))}
        </div>
    );
}
function Actions({
    a,
    t,
    s,
    v,
    run,
    open,
    act,
    choose,
    missing,
    locked,
}: TaskControls & {
    a: Assignment;
    t: Task;
    v: BoardState;
    run: (c: Command) => Promise<void>;
    choose: (c: RecoveryChoice) => void;
    missing: string[];
    locked: boolean;
}) {
    const [confirm, C] = useState<Action | 'resume'>(),
        [msg, M] = useState(''),
        [ack, A] = useState(false),
        [sending, B] = useState(false);
    const lock = React.useRef(false);
    const { st, th } = v,
        r = current(a);
    const disabled = (locked && st !== 'running') || sending;
    const retry = ['missing', 'failed', 'stopped'].includes(st);
    const uncertain = r?.failure?.progress === 'unknown';
    const reason = r?.failure?.reason;
    const viaPreview =
        st === 'auth' ||
        st === 'paused' ||
        !!a.recovery ||
        (!r && (v.quota || v.login)) ||
        (!!reason &&
            reason !== 'work' &&
            (st === 'failed' || (st === 'stopped' && r?.errorMsg?.code === 'appClosed' && !r.stopRequested)));
    const hasTarget = s.settings.islands.some(i => i.id !== a.island);
    const resumable = !!th?.remote && !th.relayTo;
    const pending = !!th && pendingDelivery(s.state, th.id);
    const active =
        !!th && (v.resuming || s.busyThreads?.includes(th.id) || s.work?.[th.id]?.some(runningWork));
    const perform = async (fn: () => Promise<unknown>) => {
        if (lock.current || disabled) return;
        lock.current = true;
        B(true);
        try {
            await fn();
        } finally {
            lock.current = false;
            B(false);
        }
    };
    const go = (action: Action | 'resume') =>
        perform(async () => {
            if (action === 'resume' && th) await act(() => resumeNow(s, th));
            else if (action !== 'resume')
                await run({
                    op: 'action',
                    task: t.id,
                    assignment: a.id,
                    action,
                    message: msg,
                    expected: r && { attempt: r.id, turn: r.turns.at(-1), version: r.reviewVersion },
                });
            C(undefined);
        });
    const start = (k: Action | 'resume') => {
        const note =
            k === 'continue'
                ? [
                      a.key + ' · ' + a.title,
                      tr('thread.resumeTheOriginalTaskWhereItStopped'),
                      missing.length ? tr('task.missing') + ' ' + missing.join(tr('punct.list')) : '',
                      r?.verify && r.verify.status !== 'passed'
                          ? [r.verify.command, r.verify.output].filter(Boolean).join('\n')
                          : '',
                  ]
                      .filter(Boolean)
                      .join('\n')
                      .slice(0, 32000)
                : '';
        M(note);
        A(false);
        C(k);
    };
    const labels = { ...actionLabels(), resume: tr('task.continueWork') };
    const action = (k: Action | 'resume') => (
        <button
            key={k}
            className={k === 'dispatch' ? 'primary' : undefined}
            disabled={disabled}
            onClick={() => (k === 'stop' || k === 'dispatch' ? go(k) : start(k))}
        >
            {labels[k]}
        </button>
    );
    const thread = th && (
        <button className="work-link" onClick={() => open(th.id)}>
            {tr('inbox.openThread')}
        </button>
    );
    const move = viaPreview
        ? hasTarget && (
              <button
                  disabled={disabled}
                  onClick={() => choose({ island: a.island, assignment: a.id, move: true })}
              >
                  {tr('board.move')}
              </button>
          )
        : th && (
              <button disabled={disabled} onClick={() => perform(() => act(() => handoff(s, th, open)))}>
                  {tr('board.move')}
              </button>
          );
    const other: React.ReactNode[] = [];
    let main: React.ReactNode;
    let threadAsMain = false;
    const signIn = (
        <button disabled={disabled} onClick={() => choose({ island: v.id })}>
            {tr('board.login')}
        </button>
    );
    if (st === 'running' && !r?.stopRequested) main = action('stop');
    else if (v.scopeRequest) {
        const id = scopeCardId(v.scopeRequest.id);
        main = (
            <button type="button" aria-controls={id} onClick={() => document.getElementById(id)?.focus()}>
                {tr('scope.title')}
            </button>
        );
    } else if (!t.halted && st !== 'done' && !verifying(a) && st !== 'running') {
        if (a.recovery) {
            if (st === 'stale') {
                const change = a.recovery.row.after.island !== a.island;
                main = (
                    <button
                        disabled={disabled}
                        onClick={() => choose({ island: a.island, assignment: a.id, move: change })}
                    >
                        {tr('board.check')}
                    </button>
                );
            } else if (v.login) main = signIn;
            const revision = a.recovery.revision;
            other.push(
                <button
                    key="revoke"
                    disabled={disabled}
                    onClick={() =>
                        perform(() =>
                            act(() =>
                                window.coop.task({
                                    op: 'queue',
                                    action: 'revokeRecovery',
                                    task: t.id,
                                    assignment: a.id,
                                    revision,
                                }),
                            ),
                        )
                    }
                >
                    {tr('collab.revoke')}
                </button>,
            );
        } else if (pending || active) main = <small>{tr(pending ? 'polish.pending' : 'polish.busy')}</small>;
        else if (st === 'review' || st === 'verifying') {
            const last = latestCheck(a);
            if (canRelease(a)) main = action('pass');
            else if (last?.state !== 'running' && last?.state !== 'revise' && r?.reviewVersion)
                main = (
                    <button
                        disabled={disabled}
                        onClick={() =>
                            perform(() =>
                                run({
                                    op: 'retryCheck',
                                    task: t.id,
                                    assignment: a.id,
                                    version: r.reviewVersion!,
                                }),
                            )
                        }
                    >
                        {tr('co.retry')}
                    </button>
                );
            if (st === 'review') other.push(action('revise'));
        } else if (v.login) {
            if (s.loginBlocked?.includes(v.id) || st === 'auth') main = signIn;
            other.push(move);
        } else if (st === 'paused') {
            if (resumable && !th.resetOnce) main = action('resume');
            if (!resumable) main = move;
            else other.push(move);
        } else if (v.quota) {
            if (st === 'ready' && (v.manual || v.wake?.manual === 'dispatch')) main = action('dispatch');
            other.push(move);
        } else if (st === 'ready' && v.manual) main = action('dispatch');
        else if (retry) {
            const suggestMove = reason === 'model' && move;
            const next = resumable ? action('continue') : action('redispatch');
            if (suggestMove) {
                main = move;
                other.push(next);
            } else if ((uncertain || (v.scopeFollowup && !resumable)) && th) {
                threadAsMain = true;
                main = <button onClick={() => open(th.id)}>{tr('inbox.openThread')}</button>;
                other.push(next, move);
            } else {
                main = next;
                other.push(move);
            }
            if (resumable) other.push(action('redispatch'));
            else
                other.push(
                    <span key="no-session">
                        <button disabled>{labels.continue}</button> {tr('board.noSession')}
                    </span>,
                );
            if (!a.reviewsKey && !hasInspection(a)) other.push(action('override'));
        }
    }
    const later = confirm && confirm !== 'stop' ? downstream(t, [a.id]) : [];
    const needsCheck = uncertain && confirm !== 'pass' && confirm !== 'revise';
    return (
        <div className="actions work-actions" onClick={e => e.stopPropagation()}>
            {!confirm && main}
            {(!threadAsMain || !!confirm) && thread}
            {!confirm && other.some(Boolean) && (
                <details className="other-actions">
                    <summary title={tr('board.other')} aria-label={tr('board.other')}>
                        •••
                    </summary>
                    <div>
                        {other.map((node, i) => (
                            <React.Fragment key={i}>{node}</React.Fragment>
                        ))}
                    </div>
                </details>
            )}
            {confirm && (
                <div className="confirm">
                    {confirm === 'override' ? (
                        <p>
                            {tr('review.override')} ·{' '}
                            {tr('task.startDependentAssignmentsEvenThoughConditionsAre')}
                        </p>
                    ) : confirm === 'pass' ? (
                        <label>
                            {tr('review.optional')}
                            <textarea
                                autoFocus
                                maxLength={32000}
                                value={msg}
                                onChange={e => M(e.target.value)}
                            />
                        </label>
                    ) : confirm === 'redispatch' ? (
                        <p>{tr('board.fresh')}</p>
                    ) : (
                        <>
                            {(confirm === 'continue' || confirm === 'resume') &&
                                v.next !== tr('board.keep') && <p>{tr('board.keep')}</p>}
                            {confirm !== 'resume' && (
                                <textarea
                                    maxLength={32000}
                                    aria-label={tr('task.additionalMessage')}
                                    value={msg}
                                    onChange={e => M(e.target.value)}
                                />
                            )}
                        </>
                    )}
                    {['continue', 'redispatch', 'resume'].includes(confirm) && (
                        <small>{tr('board.filesStay')}</small>
                    )}
                    {!!later.length && (
                        <small>
                            {tr('board.later')}
                            {tr('punct.colon')}
                            {later.join(tr('punct.list'))}
                        </small>
                    )}
                    {needsCheck && (
                        <label>
                            <input type="checkbox" checked={ack} onChange={e => A(e.target.checked)} />
                            {tr('board.ack')}
                        </label>
                    )}
                    <button
                        className="primary"
                        disabled={
                            disabled ||
                            (['revise', 'continue'].includes(confirm) && !msg.trim()) ||
                            (needsCheck && !ack)
                        }
                        onClick={() => go(confirm)}
                    >
                        {confirm === 'pass'
                            ? labels.pass + ' ' + a.key
                            : tr('task.confirm') + ' ' + labels[confirm] + ' ' + a.key}
                    </button>
                    <button disabled={sending} onClick={() => C(undefined)}>
                        {tr('tray.cancel')}
                    </button>
                </div>
            )}
        </div>
    );
}
export const usageLabels = () => [
    tr('usage.input'),
    tr('usage.cacheRead'),
    tr('usage.cacheWrite'),
    tr('usage.output'),
    tr('usage.reasoning'),
    tr('task.usdCliReported'),
];
export function UsageLines({ usage, now }: { usage: ReturnType<typeof assignmentUsage>; now: number }) {
    const { latest, total, missing, ledgers, estimatedInput } = usage,
        live = tokenSum(latest.live),
        used = tokenSum(total),
        current = tokenSummary(language(), live),
        cumulative = tokenSummary(language(), used, value => tokens(used, value)),
        estimate = estimatedInput
            ? tokenSummary(language(), estimatedInput, n => tr('usage.estimatedInput', { n }))
            : undefined,
        speed = display(ledgers.reduce((n, l) => n + rate(l, now), 0));
    const summary = (exact = false) =>
        tr('task.usageSummary', {
            live: (live != null && latest.estimated ? '≈' : '') + ((exact && current.title) || current.text),
            tokens: (exact && cumulative.title) || cumulative.text,
            rate: speed,
        });
    const extra = [
        total.costUsd == null
            ? ''
            : usdAmount(total.costUsd, true, value1 => tr('usage.usValue1CliReported', { value1 })),
        latest.ctx,
        missing ? countText('count.excluded', missing) : '',
        estimate?.text,
    ].filter(Boolean);
    return (
        <div className="usage-lines">
            <small title={current.title || cumulative.title ? summary(true) : undefined}>{summary()}</small>
            {!!extra.length && <small title={estimate?.title}>{extra.join(' · ')}</small>}
        </div>
    );
}
export function UsageDetails({ usage }: { usage: ReturnType<typeof assignmentUsage> }) {
    const { latest, total } = usage;
    return (
        <div className="table-scroll">
            <table aria-label={tr('task.usageDetails')}>
                <thead>
                    <tr>
                        <th>{tr('task.usage')}</th>
                        {usageLabels().map(k => (
                            <th scope="col" key={k}>
                                {k}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {[latest.live, total].map((row, i) => (
                        <tr key={i}>
                            <th scope="row">{i ? tr('task.assignmentTotal') : tr('chat.thisTurn')}</th>
                            {fields.map(k => (
                                <td key={k}>
                                    {!i && k !== 'costUsd' && latest.estimated && row[k] != null ? '≈' : ''}
                                    {display(row[k], k === 'costUsd' && (i ? 'total' : true))}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function EndedAssignments({
    s,
    rows,
    needsYou,
    expandedByDefault,
    label,
    selected,
    card,
}: {
    s: Snapshot;
    rows: Assignment[];
    needsYou: Assignment[];
    expandedByDefault: boolean;
    label?: string;
    selected: string;
    card: (a: Assignment, row: boolean) => React.ReactNode;
}) {
    const tr = useT();
    const [expanded, setExpanded] = useState(expandedByDefault);
    const id = React.useId();
    const visible: Assignment[] = [];
    const finished: Assignment[] = [];
    for (const a of rows) {
        // Keep the independent verdict visible until its paired work clears human review.
        // A deep link pins just its card without opening the entire history.
        if (
            !settledAssignment(s, a) ||
            completionKind(a) === 'override' ||
            a.worktree?.state === 'merged' ||
            (a.reviewsKey && needsYou.some(b => b.key === a.reviewsKey)) ||
            (!expanded && a.id === selected)
        )
            visible.push(a);
        else finished.push(a);
    }
    return (
        <>
            {visible.length > 0 && <div className="worklist">{visible.map(a => card(a, true))}</div>}
            {finished.length > 0 && (
                <section className="worklist">
                    <button
                        type="button"
                        className="ended-toggle"
                        data-testid="ended-toggle"
                        aria-expanded={expanded}
                        aria-controls={id}
                        onClick={() => setExpanded(!expanded)}
                    >
                        <Icon name="chevron" />
                        {label && label + ' · '}
                        {tr('board.ended')} · {finished.length}
                    </button>
                    <div id={id} hidden={!expanded}>
                        {expanded && finished.map(a => card(a, true))}
                    </div>
                </section>
            )}
        </>
    );
}

export function Details({
    a,
    t,
    s,
    act,
    open,
    close,
}: {
    a: Assignment;
    t: Task;
    s: Snapshot;
    act: TaskControls['act'];
    open: TaskControls['open'];
    close: () => void;
}) {
    const [files, F] = useState<boolean[]>([]);
    const r = current(a);
    const waiting =
        r?.status === 'stopped' && r.errorMsg?.code === 'scope.pending' ? pendingScope(t, a) : undefined;
    useEffect(() => {
        let valid = true;
        window.coop
            .files(t.id, a.id)
            .then(v => {
                if (valid) F(v);
            })
            .catch(() => {
                if (valid) F([]);
            });
        return () => {
            valid = false;
        };
    }, [a.id, r?.id, r?.status, r?.reviewVersion, t.id]);
    return (
        <section
            className="drawer panel"
            aria-label={tr('task.assignmentDetails')}
            onKeyDown={e => {
                if (e.key === 'Escape') close();
            }}
        >
            <button autoFocus onClick={close}>
                {tr('task.closeDetails')}
            </button>
            <h2>
                {a.key} · {a.title}
            </h2>
            <UsageDetails usage={assignmentUsage(a, s)} />
            <h4>{tr('task.brief')}</h4>
            <p>{a.brief}</p>
            <h4>{tr('task.writablePaths')}</h4>
            {a.writeScope.join(tr('punct.list')) || tr('task.unrestricted')}
            <h4>{tr('task.deliverables')}</h4>
            {a.deliverables.map((p, i) => (
                <p key={i}>
                    {files[i] == null
                        ? tr('task.checking')
                        : files[i]
                          ? tr('task.present')
                          : tr('task.missing')}{' '}
                    · {p}
                </p>
            ))}
            <h4>{tr('task.attemptHistory')}</h4>
            {a.attempts.map(r => {
                const l = ledger(s.logs[r.thread]),
                    cs = combine(r.turns.map(id => l.turns.get(id) || {}));
                return (
                    <div className="attempt" key={r.id}>
                        <b>
                            {countText('count.attempt', r.n)} ·{' '}
                            {
                                {
                                    relay: tr('inbox.relay'),
                                    resume: tr('task.resume'),
                                    dispatch: tr('task.dispatch'),
                                    continue: tr('task.continueWork'),
                                    revise: tr('task.requestChanges'),
                                    redispatch: tr('task.redispatch'),
                                }[r.kind]
                            }
                        </b>
                        <p>
                            {
                                {
                                    paused: tr('task.pausedForQuota'),
                                    running: tr('engine.running'),
                                    completed: tr('task.delivered'),
                                    missing: tr('inbox.missingDeliverables'),
                                    stopped:
                                        r.id === waiting?.attempt
                                            ? tr('scope.title') + ' · ' + tr('scope.pending')
                                            : tr('inbox.stopped'),
                                    failed: tr(
                                        r.failure?.reason === 'auth' ? 'recovery.auth' : 'inbox.failed',
                                    ),
                                    superseded: tr('task.superseded'),
                                }[r.status]
                            }{' '}
                            · {tokens(tokenSum(cs), display(tokenSum(cs)))}
                        </p>
                        <small>
                            {date(s.settings.language, r.startedAt, {
                                dateStyle: 'short',
                                timeStyle: 'medium',
                            })}{' '}
                            —{' '}
                            {r.endedAt
                                ? date(s.settings.language, r.endedAt, {
                                      dateStyle: 'short',
                                      timeStyle: 'medium',
                                  })
                                : tr('task.now')}
                        </small>
                        {r.decisions?.map((d, i) => (
                            <div className="review-record" key={i}>
                                <strong>
                                    {d === currentDecision(a)
                                        ? tr('review.' + d.action)
                                        : tr('review.past', { decision: tr('review.' + d.action) })}
                                </strong>
                                <small>
                                    {date(s.settings.language, d.at, {
                                        dateStyle: 'short',
                                        timeStyle: 'medium',
                                    })}{' '}
                                    · {tr('review.version', { version: d.version.slice(0, 12) })}
                                </small>
                                {d.note && <p>{tr('review.note', { note: d.note })}</p>}
                                {d.files.map((f, j) => (
                                    <small key={j}>
                                        {f.path} ·{' '}
                                        {f.size === undefined
                                            ? tr('task.missing')
                                            : (f.size < 1024 ? f.size + ' B' : byteSize(f.size)) +
                                              ' · ' +
                                              date(s.settings.language, f.mtimeMs!, {
                                                  dateStyle: 'short',
                                                  timeStyle: 'medium',
                                              })}
                                    </small>
                                ))}
                            </div>
                        ))}
                        {r.thread && (
                            <button onClick={() => open(r.thread, r.startTurn)}>
                                {tr('inbox.openThread')}
                            </button>
                        )}
                        {r.thread !== current(a)?.thread &&
                            s.state.threads.some(th => th.id === r.thread && th.hiddenAttempt === r.id) && (
                                <button
                                    onClick={() =>
                                        void act(() => window.coop.setThreadInSidebar(r.thread, true))
                                    }
                                >
                                    {tr('polish.restorePrior')}
                                </button>
                            )}
                    </div>
                );
            })}
        </section>
    );
}

export function DeliverablePills({ a }: { a: Assignment }) {
    const r = current(a);
    return (
        <span className="pills">
            {a.deliverables.slice(0, 3).map((p, i) => {
                const label = p.split(/[\\/]/).slice(-2).join('/');
                return r?.thread && a.gate === 'review' ? (
                    <Reveal key={i} thread={r.thread} path={p}>
                        {label}
                    </Reveal>
                ) : (
                    <span className="pill" key={i} title={p}>
                        {label}
                    </span>
                );
            })}
            {a.deliverables.length > 3 && <span className="pill-more">+{a.deliverables.length - 3}</span>}
        </span>
    );
}

// Historical snapshots can retain an attempt and its journal but no Thread
// or turn.started. Never infer ownership from the island, key or reply text.
function historicalRows(s: Snapshot, t: Task, a: Assignment, turn: string) {
    const r = current(a)!;
    const id = r.thread;
    if (
        !id ||
        a.task !== t.id ||
        r.status === 'running' ||
        s.busyThreads?.includes(id) ||
        s.verifyingThreads?.includes(id) ||
        s.state.threads.some(th => th.id === id)
    )
        return;
    const rows = s.logs[id];
    if (!rows?.length) return;
    // An attempt ID alone isn't unique in old exports. Require the exact
    // thread/turn pair to have one claimant and no conflicting owner.
    let claims = 0;
    for (const task of s.state.tasks) {
        if (task.coordinator?.thread === id) return;
        for (const row of task.assignments) {
            for (const attempt of row.attempts) {
                if (attempt.thread !== id) continue;
                if (task.id !== t.id || row.id !== a.id || row.island !== a.island) return;
                if (!attempt.turns.includes(turn) && attempt.startTurn !== turn) continue;
                if (attempt.id !== r.id || ++claims > 1) return;
            }
        }
    }
    if (claims === 1 && !rows.some(e => e.threadId !== id)) return rows;
}

function boardReply(s: Snapshot, t: Task, a: Assignment, view: BoardState) {
    const r = current(a);
    const turn = r?.turns.at(-1);
    if (!turn || view.resuming) return '';
    const source = view.th && deskTurn(s, view.th);
    if (source && (!source.matches || source.preparing || source.attempt !== r?.id)) return '';
    const rows = source?.rows ?? historicalRows(s, t, a, turn);
    const owner = { task: t.id, assignment: a.id, island: a.island, project: t.project };
    let reply = '';
    for (const e of rows ?? []) {
        if (e.turnId !== turn) continue;
        if (!consistentOwner(e, owner, r?.id)) return '';
        if (e.kind === 'turn.ended') break;
        if (
            e.kind === 'message.done' &&
            e.data.role === 'assistant' &&
            !e.data.parent &&
            typeof e.data.text === 'string' &&
            e.data.text.trim()
        )
            reply = e.data.text;
    }
    return reply;
}

// The summary and all round filters must use the same assignment states and work totals.
export function assignmentBoard(s: Snapshot, t: Task, now: number, used?: number) {
    const states = taskStates(s, t, used);
    const resuming = new Set<string>();
    const works = new Map(
        t.assignments.map(a => {
            const total = addWork(a.attempts.map(r => workTime(s.logs[r.thread], r.turns, now)));
            // Time is cumulative; the reply is not. A silent retry must not
            // inherit an image caption or report from a previous attempt.
            const view = states.get(a.id)!;
            if (view.resuming) resuming.add(a.id);
            total.reply = boardReply(s, t, a, view);
            return [a.id, total] as const;
        }),
    );
    const column = (a: Assignment) => states.get(a.id)!.column;
    const needsYou = t.assignments.filter(a => column(a) === 2);

    const checks = inspectPlan(
        t,
        t.assignments,
        s.environments?.[t.id],
        s.state.projects.find(p => p.id === t.project)?.verify,
    );
    return { works, states, column, needsYou, resuming, checks };
}

export function TaskCards({
    t,
    s,
    now,
    open,
    act,
    run,
    answer,
    locked,
    choose,
    projectPath,
    files,
    board,
    scope,
    detail,
    select,
    selected,
    ended,
    section,
}: TaskControls & {
    t: Task;
    now: number;
    run: (c: Command) => Promise<void>;
    answer: (id: string) => void;
    locked: boolean;
    choose: (c: RecoveryChoice) => void;
    projectPath?: string;
    files?: Record<string, boolean[]>;
    board: ReturnType<typeof assignmentBoard>;
    scope: ReturnType<typeof roundView>;
    detail: string;
    select: (id: string) => void;
    selected: React.RefObject<HTMLButtonElement>;
    ended: boolean;
    section?: 'manual' | 'attention' | 'remaining';
}) {
    const tr = useT();
    const lang = s.settings.language;
    const { works, states, column, needsYou, checks } = board;
    const pinned = section === 'manual' || section === 'attention';
    const parked = new Set(checks.filter(r => r.blocked).map(r => r.key));
    const requestsOf = (a: Assignment) => {
        const r = current(a);
        return r && states.get(a.id)?.th
            ? s.inbox.filter(
                  i =>
                      i.state === 'open' &&
                      i.thread === r.thread &&
                      (!i.task || i.task === t.id) &&
                      (!i.assignment || i.assignment === a.id) &&
                      (!i.attempt || i.attempt === r.id) &&
                      ['approval', 'question'].includes(i.kind),
              )
            : [];
    };
    const card = (a: Assignment, row: boolean) => {
        const st = board.resuming.has(a.id) ? 'running' : status(t, a),
            effort = assignmentEffort(s, a),
            r = current(a),
            usage = assignmentUsage(a, s),
            { ledgers: ls } = usage,
            w = works.get(a.id)!;
        const v = states.get(a.id)!;
        const island = s.settings.islands.find(i => i.id === v.id);
        const mode = accessMode(island?.provider, a.recovery?.row.after ?? a) ?? 'ask';
        const th = v.th,
            watch = th ? threadWatch(s, th, now) : undefined;
        // A follow-up sent in the chat can override one turn without editing the assignment.
        const chatMode =
            th?.island === v.id && th.options
                ? (accessMode(island?.provider, th.options) ?? 'ask')
                : undefined;
        const requests = requestsOf(a);
        const attention = requests[0]?.kind ?? (st === 'running' ? watch?.state : undefined);
        const reason =
            attention === 'approval'
                ? tr('task.awaitingApproval')
                : attention === 'question'
                  ? tr('chat.awaitingYourAnswer')
                  : attention === 'stuck'
                    ? tr('kind.possiblyStuck')
                    : attention === 'loop'
                      ? tr('kind.possibleLoop')
                      : undefined;
        const workspace = a.worktree && a.worktree.state !== 'removed' ? a.worktree.folder : projectPath!;
        const root = workspace.replace(/\\/g, '/').replace(/\/$/, '') + '/';
        const temporary = new Set(a.attempts.flatMap(attempt => attempt.scopeWrites ?? []));
        const outside = new Set(
            ls
                .flatMap(l => [...l.writes])
                .map(p => {
                    p = p.replace(/\\/g, '/');
                    return p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length) : p;
                })
                .filter(
                    p => a.writeScope.length && !temporary.has(p) && !a.writeScope.some(x => covers(x, p)),
                ),
        );
        // A project without Git has no version to show; that note waits in the fold instead of on every card.
        const quietStamp = !!r?.stamp && 'error' in r.stamp && r.stamp.error === 'notRepo';
        const reply = terminal(st) || st === 'review' ? plainLine(w.reply) : '';
        const decision = currentDecision(a),
            completion = blockedByIssue(t, a.id) ? undefined : completionKind(a);
        const changedUpstream =
            r &&
            a.dependsOn.filter(key => {
                const source = t.assignments.find(x => x.key === key);
                return (
                    source &&
                    !done(source) &&
                    source.attempts.some(attempt =>
                        attempt.decisions?.some(d => d.action === 'pass' && d.at <= r.startedAt),
                    )
                );
            });
        const time = w.turns
            ? [
                  tr('board.work', { time: duration(lang, w.work) }),
                  w.turns > 1 ? tr('board.turns', { n: w.turns }) : '',
                  w.approvals ? tr('board.waited', { time: duration(lang, w.wait), n: w.approvals }) : '',
              ]
                  .filter(Boolean)
                  .join(' · ')
            : '';
        const dispatch = needsDispatch(t, a, v);
        const actions = (
            <Actions
                key={JSON.stringify([
                    r?.id,
                    r?.turns.at(-1),
                    r?.reviewVersion,
                    st,
                    t.halted?.at,
                    v.login,
                    v.quota,
                    v.scopeRequest?.id,
                    v.scopeFollowup,
                    v.th?.remote,
                    a.recovery?.revision,
                ])}
                s={s}
                v={v}
                act={act}
                choose={choose}
                locked={locked || (!r && parked.has(a.key))}
                missing={a.deliverables.filter((_, i) => files?.[a.id]?.[i] === false)}
                a={a}
                t={t}
                run={run}
                open={open}
            />
        );
        return (
            <article
                className={'workcard' + (row ? ' workrow' : '') + (requests.length ? ' asking' : '')}
                data-key={a.key}
                data-dispatch={dispatch || undefined}
                data-selected={detail === a.id || undefined}
                data-state={st}
                key={a.id}
                style={!row && column(a) === 1 ? { borderTop: '4px solid ' + color(s, a.island) } : {}}
                onClick={e => {
                    if (
                        !(e.target as HTMLElement).closest(
                            'button,input,textarea,select,label,summary,details,form,.confirm',
                        )
                    )
                        select(a.id);
                }}
            >
                <div className="workhead">
                    <span className="keychip">{a.key}</span>
                    {scope.multiple && (scope.all || scope.past || scope.byId.get(a.id) !== scope.focus) && (
                        <small className="origin-round">{scope.byId.get(a.id)?.label}</small>
                    )}
                    <h3>
                        <button
                            ref={detail === a.id ? selected : undefined}
                            aria-expanded={detail === a.id}
                            onClick={() => select(a.id)}
                            title={tr('board.details')}
                        >
                            {a.title}
                        </button>
                    </h3>
                    {dispatch && actions}
                </div>
                <div className="work-badges">
                    <IssueLines t={t} id={a.id} />
                    {!dispatch && (
                        <StatusBadge
                            {...(reason && attention ? toneOfThread({ state: attention }) : v.tone)}
                            small
                            className="work-status"
                            label={reason ?? v.label}
                        />
                    )}{' '}
                    {completion === 'override' && (
                        <StatusBadge
                            tone="quiet"
                            small
                            className="work-unverified"
                            label={tr('review.unverified')}
                        />
                    )}
                </div>
                {v.next && <small className="work-next">{v.next}</small>}
                <small className="work-model">
                    {[
                        island?.name,
                        v.model,
                        effortLabel(a.recovery?.row.after.effort ?? effort),
                        island?.provider === 'codex' &&
                            !a.recovery &&
                            a.fast !== undefined &&
                            tr(a.fast ? 'roundTool.on' : 'roundTool.off'),
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                </small>
                {chatMode && chatMode !== mode ? (
                    <div className="work-access-override">
                        <span>
                            {tr('task.assignment')} <ModeTag mode={mode} />
                        </span>
                        <span>
                            {tr('taskAccess.thread')} <ModeTag mode={chatMode} />
                        </span>
                    </div>
                ) : (
                    <ModeTag mode={mode} />
                )}
                {r?.stamp && !quietStamp && (
                    <small className="version-stamp" title={tr('flow.scope')}>
                        {stampLabel(lang, r.stamp)}
                    </small>
                )}
                {st === 'running' && <p className="work-live">{watch?.label ?? v.label}</p>}
                {a.collaboration && <Inspection s={s} a={a} />}
                {(completion || st === 'review') && (
                    <div className={'review-record ' + (completion ?? 'pending')}>
                        {completion && <strong>{tr('review.' + completion)}</strong>}
                        {r?.reviewVersion && (
                            <small>
                                {countText('count.attempt', r.n)} ·{' '}
                                {tr('review.version', { version: r.reviewVersion.slice(0, 12) })}
                                {decision &&
                                    ' · ' +
                                        date(lang, decision.at, { dateStyle: 'short', timeStyle: 'short' })}
                            </small>
                        )}
                        {decision?.note && (
                            <p title={decision.note}>{tr('review.note', { note: decision.note })}</p>
                        )}
                    </div>
                )}
                {!decision &&
                    r?.decisions?.at(-1)?.action === 'pass' &&
                    (st === 'review' || st === 'missing') && <Hint>{tr('review.changed')}</Hint>}
                {!!changedUpstream?.length && (
                    <Hint tone="soft">
                        {changedUpstream.join(tr('punct.list'))}
                        {tr('punct.colon')}
                        {tr('review.changed')}
                    </Hint>
                )}
                {reply && (
                    <p className="work-reply">
                        {a.gate === 'review' && (
                            <b>
                                {tr('review.advice')}
                                {tr('punct.colon')}
                            </b>
                        )}
                        {reply}
                    </p>
                )}
                {(!row || !ended) && (st === 'done' || st === 'review') && a.deliverables.length > 0 && (
                    <DeliverablePills a={a} />
                )}
                {requests.map(i =>
                    i.kind === 'approval' ? (
                        <RequestForm key={i.id} i={i} s={s} act={act} />
                    ) : (
                        <button key={i.id} onClick={() => answer(i.id)}>
                            {tr('task.answer')}
                        </button>
                    ),
                )}
                {time && <small className="work-time">{time}</small>}
                {r?.verify && !board.resuming.has(a.id) && (
                    <div className="verify-line" data-testid="card-verify" title={r.verify.command}>
                        <StatusBadge
                            small
                            {...toneOfVerification(
                                shownStatus(r.verify, !!s.verifying?.includes(r.verify.id)),
                            )}
                            label={tr('verify.line', {
                                state: verifyState(r.verify, !!s.verifying?.includes(r.verify.id)),
                            })}
                            title={r.verify.command}
                        />
                    </div>
                )}
                {r?.error && !v.login && !v.quota && !a.recovery && st === 'failed' && (
                    <Hint tone="error">{fieldText(lang, r, 'error')}</Hint>
                )}
                {[
                    ...new Set([
                        ...cardWarnings(lang, t, a, s.state.tasks),
                        ...[...outside].map(p => tr('task.wroteOutsideScope') + p),
                    ]),
                ].map(m => (
                    <Hint key={m} icon="caution">
                        <p className="warning">{m}</p>
                    </Hint>
                ))}
                {!r && parked.has(a.key) && <strong>{tr('preflight.blocked')}</strong>}
                {!dispatch && actions}
                {(a.isolate || a.worktree) && <WorktreeCard t={t} a={a} s={s} />}
                {a.allowCommands && a.allowCommands === r?.id && r.status === 'running' && (
                    <p className="hint soft allow-on" data-testid="allow-on">
                        <Tip text={tr('allow.hint')}>
                            <span tabIndex={0}>
                                <ModeTag mode="allow" /> {tr('allow.on')}
                            </span>
                        </Tip>
                        <button onClick={() => void act(() => window.coop.stopAllowing(t.id, a.id))}>
                            {tr('allow.off')}
                        </button>
                    </p>
                )}
                <details className="card-more">
                    <summary>{tr('board.usageSettings')}</summary>
                    <small className="work-model-narrow">
                        {[
                            island?.name,
                            v.model,
                            effortLabel(a.recovery?.row.after.effort ?? effort),
                            island?.provider === 'codex' &&
                                !a.recovery &&
                                a.fast !== undefined &&
                                tr(a.fast ? 'roundTool.on' : 'roundTool.off'),
                        ]
                            .filter(Boolean)
                            .join(' · ')}
                    </small>
                    {r?.stamp && quietStamp && (
                        <small className="version-stamp" title={tr('flow.scope')}>
                            {stampLabel(lang, r.stamp)}
                        </small>
                    )}
                    <small>{forecast(s, a.island, effort, 'assignment')}</small>
                    <Meter used={tokenSum(usage.total)} cap={a.budget} />
                    {r && (
                        <label>
                            {tr('task.adjustAssignmentLimit')}
                            <input
                                type="number"
                                min="1000"
                                max="100000000"
                                key={String(a.budget)}
                                defaultValue={a.budget ?? ''}
                                placeholder={tr('chat.noLimit')}
                                onBlur={e => {
                                    const cap = e.target.value ? +e.target.value : null;
                                    if (cap !== (a.budget ?? null))
                                        run({ op: 'budget', task: t.id, assignment: a.id, cap });
                                }}
                            />
                        </label>
                    )}
                    {r && <small>{countText('count.attempt', r.n)}</small>}
                    <UsageLines usage={usage} now={now} />
                    <button onClick={() => select(a.id)}>{tr('board.details')}</button>
                </details>
            </article>
        );
    };
    const cols = [
        { j: 2, label: tr('inbox.needsAttention') },
        { j: 1, label: tr('engine.running') },
        { j: 0, label: tr('board.queue') },
    ]
        .map(col => ({
            ...col,
            xs: scope.assignments.filter(a => {
                if (column(a) !== col.j) return false;
                if (section === 'manual') {
                    return scope.byId.get(a.id) === scope.latest && needsDispatch(t, a, states.get(a.id)!);
                }
                const needs = col.j === 2 && scope.relevant.has(a);
                return !section || (pinned ? needs : !needs);
            }),
        }))
        .filter(({ xs }) => xs.length);

    return (
        <>
            {!pinned && <PlanChecks s={s} t={t} rows={t.assignments} result={checks} />}
            {cols.length > 0 && (
                <div className="board" style={{ '--cols': cols.length } as React.CSSProperties}>
                    {cols.map(({ j, label, xs }) => (
                        <section key={j} className={j === 2 ? 'needs' : ''}>
                            <h4>
                                <span>
                                    {j === 2 && <Icon name="wait" />}
                                    {label}
                                </span>
                                {j === 2 ? (
                                    <Count
                                        tone="wait"
                                        n={xs.length}
                                        label={tr('board.needsYou', { n: xs.length })}
                                    />
                                ) : (
                                    <span>{xs.length}</span>
                                )}
                            </h4>
                            {xs.map(a => card(a, false))}
                        </section>
                    ))}
                </div>
            )}
            {!pinned &&
                scope.groups.map(g => {
                    const rows = g.assignments.filter(a => scope.visible(a) && column(a) === 3);
                    return rows.length ? (
                        <EndedAssignments
                            key={[scope.latest.round, scope.all, scope.focus.round, g.round].join(':')}
                            s={s}
                            rows={rows}
                            needsYou={needsYou}
                            expandedByDefault={scope.all || (scope.past && scope.focus === g)}
                            label={scope.multiple ? g.label : undefined}
                            selected={detail}
                            card={card}
                        />
                    ) : null;
                })}
        </>
    );
}
