import React, { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { byteSize } from '../shared/bytes';
import { taskResult } from '../shared/task-result';
import { pendingDelivery } from '../shared/thread-lock';
import { runningWork } from '../shared/work';
import { verifyOk } from '../shared/verify';
import {
    canRelease,
    confirmedProduct,
    current,
    signature,
    revisionLimit,
    status,
    terminal,
    type Command,
    type Task,
} from '../shared/tasks';
import type { RoundProducts, Snapshot } from '../shared/types';
import { Icon } from './status-badge';
import { Tip } from './tip';
import { IssueBoard } from './task-issues';
import { ScopeBoard } from './task-access';
import { downstream, needsDispatch, taskStates } from './task-recovery';
import './task-result.css';

type Props = {
    s: Snapshot;
    t: Task;
    more: (assignment?: string) => void;
    conversation?: boolean;
    inlineDispatch?: boolean;
    coordinator?: () => void;
    locked?: boolean;
    plan?: () => void;
    resume?: () => void;
    answer?: (id: string) => void;
    signIn?: (island: string) => void;
};

// Do not ask for the existence of every file on a board. Check only declared
// products in the approved batch, and throw away a reply to an earlier selection.
function useProducts(
    t: Task,
    s: Snapshot,
    latest: ReturnType<typeof taskResult>['latest'],
    inspecting: boolean,
) {
    const [read, setRead] = useState<{ tag: string; result: RoundProducts; failed?: boolean }>();
    const [nonce, reload] = useState(0);
    const project = s.state.projects.find(p => p.id === t.project);
    const targets =
        latest?.assignments.flatMap(a => {
            const r = current(a);
            const ref = r?.products?.at(-1);
            if (!r || !['completed', 'missing'].includes(r.status) || (!a.finalProduct && !ref)) return [];
            return [
                [
                    a.id,
                    a.finalProduct,
                    r.id,
                    r.turns.at(-1),
                    ref?.version,
                    r.status,
                    r.verify?.status,
                    a.worktree?.state,
                    !!a.recovery,
                    !!s.busyThreads?.includes(r.thread),
                    s.work?.[r.thread]?.map(w => [w.id, w.status]),
                ],
            ];
        }) ?? [];
    const tag =
        targets.length && !t.roundDraft && !t.roundPreview && !t.draftOffer
            ? JSON.stringify([
                  t.id,
                  t.goal,
                  project?.path,
                  project?.extra,
                  latest.round,
                  t.coordinator?.thread,
                  t.productConfirmation,
                  t.issues?.map(i => [i.id, i.state]),
                  targets,
                  inspecting,
                  nonce,
              ])
            : '';
    useEffect(() => {
        if (!tag) return;
        let sequence = 0;
        const load = async () => {
            const request = ++sequence;
            try {
                const result = await window.coop.roundProducts(t.id);
                if (sequence === request && result.round === latest.round) setRead({ tag, result });
            } catch {
                if (sequence === request)
                    setRead({
                        tag,
                        failed: true,
                        result: { round: latest.round, items: [], unavailable: [] },
                    });
            }
        };
        void load();
        window.addEventListener('focus', load);
        const timer = setInterval(
            () => {
                if (document.visibilityState === 'visible') void load();
            },
            inspecting ? 5000 : 30000,
        );
        return () => {
            sequence++;
            window.removeEventListener('focus', load);
            clearInterval(timer);
        };
    }, [tag]);
    const result = tag && tag === read?.tag ? read.result : undefined;
    return {
        items: result?.items ?? [],
        lost: !!result?.unavailable.length,
        failed: !!result && read?.failed,
        loading: !!tag && !result,
        reload: () => reload(n => n + 1),
    };
}

const basename = (p: string) => p.split(/[\\/]/).at(-1);
export function RoundDelivery(props: Props) {
    const { t, s } = props;
    const state = taskResult(t, s);
    return state.latest ? (
        <CurrentDelivery key={t.id + ':' + state.latest.round} {...props} state={state} />
    ) : null;
}

function CurrentDelivery({
    t,
    s,
    more,
    conversation,
    inlineDispatch,
    locked,
    coordinator,
    plan,
    resume,
    answer,
    signIn,
    state,
}: Props & { state: ReturnType<typeof taskResult> }) {
    const { latest, scope, request, review, merge, problem, human, blocked, ready, login } = state;
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const pending = useRef(false);
    const button = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const { items, lost, loading, reload, failed } = useProducts(t, s, latest, open);
    const waiting = latest.assignments.some(
        a => a.finalProduct && !terminal(status(t, a)) && status(t, a) !== 'review',
    );
    const scopeTitle = scope && tr('scope.title');
    const title = tr(latest.inferred ? 'board.estimatedRound' : 'board.round', { n: latest.round });
    const r = review && current(review);
    const decision =
        scope?.id ??
        request?.id ??
        (human && human.id + ':' + human.history.length) ??
        (r && JSON.stringify([r.id, r.turns.at(-1), r.reviewVersion])) ??
        merge?.id;
    const close = () => {
        dialog.current?.close();
        setOpen(false);
        setError('');
        button.current?.focus({ preventScroll: true });
    };
    useEffect(() => {
        if (open) close();
    }, [decision]);
    useEffect(() => {
        if (!open) return;
        const el = dialog.current!;
        el.showModal();
        el.querySelector('h2')?.focus({ preventScroll: true });
        return () => el.close();
    }, [open]);
    const perform = async (fn: () => Promise<unknown>) => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setError('');
        try {
            await fn();
        } catch (e) {
            setError(String(e));
            reload();
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };
    const run = (cmd: Command) =>
        perform(async () => {
            await window.coop.task(cmd);
            close();
        });
    const available = items.find(f => f.assignment === review?.id);
    // Only the normal human gate gets a shortcut. Overrides, revision caps
    // and the optional written review still use the full assignment card.
    const idle = (id: string) =>
        !pendingDelivery(s.state, id) &&
        !s.busyThreads?.includes(id) &&
        !s.work?.[id]?.some(runningWork) &&
        !s.verifyingThreads?.includes(id);
    const canPass =
        review?.gate === 'review' &&
        available &&
        r?.reviewVersion &&
        r.status === 'completed' &&
        !r.stopRequested &&
        verifyOk(r.verify) &&
        canRelease(review) &&
        !revisionLimit(review) &&
        !t.halted &&
        !review.recovery &&
        idle(r.thread);
    const later = canPass ? downstream(t, [review.id]) : [];
    const canReport =
        (lost || problem) &&
        t.coordinator?.thread &&
        !t.halted &&
        idle(t.coordinator.thread) &&
        t.assignments.every(a => terminal(status(t, a))) &&
        t.reportedSignature?.split('\n', 1)[0] !== signature(t);
    const message = lost
        ? 'delivery.lost'
        : failed
          ? 'delivery.queryError'
          : problem
            ? 'delivery.needsHelp'
            : waiting
              ? 'delivery.preparing'
              : undefined;
    const reveal = (key: string) =>
        void perform(async () => {
            if (!(await window.coop.revealProduct(t.id, key))) {
                reload();
                setError(tr('delivery.lost'));
            }
        });
    const direct = () => {
        if (scope) return;
        if (request)
            return {
                name: tr(request.kind === 'approval' ? 'task.awaitingApproval' : 'chat.awaitingYourAnswer'),
                act: () => (answer ? answer(request.id) : more(request.assignment)),
            };
        if (t.halted && resume) return { name: tr('task.resumeTask'), act: resume };
        if (human || review) return;
        if (merge) return { name: tr('worktree.awaitingMerge'), act: () => more(merge.id) };
        if (login && signIn) return { name: tr('delivery.login'), act: () => signIn(login.island) };
        if (items.length === 1 && !lost)
            return { name: tr('delivery.result'), act: () => reveal(items[0].key) };
        if (!items.length && !loading && plan) return { name: tr('task.nextPlanOpen'), act: plan };
        if (blocked) return { name: tr('delivery.locate'), act: () => more(blocked.id) };
        if (ready) {
            // "ready" only describes graph order. The row still owns budget,
            // model-specific quota and recovery gates.
            const states = taskStates(s, t);
            const focus =
                [...state.rows].find(a => {
                    const row = states.get(a.id);
                    return row?.st === 'ready' && row.manual && !row.quota && !row.login;
                }) ?? ready;
            const row = states.get(focus.id)!;
            return {
                name: row.label,
                act: () => more(focus.id),
                inline: inlineDispatch && latest.assignments.includes(focus) && needsDispatch(t, focus, row),
            };
        }
        if (!items.length && !loading && canReport && !locked)
            return { name: tr('delivery.delegate'), act: () => void run({ op: 'report', task: t.id }) };
        if (!items.length && failed) return { name: tr('delivery.checkAgain'), act: reload };
    };
    const action = direct();
    const label = action?.name ?? scopeTitle ?? tr(human || review ? 'delivery.review' : 'delivery.result');
    return (
        <section className="round-delivery" data-testid="round-delivery">
            <div className="delivery-progress">
                <b>{title}</b>
                <span>{tr('board.roundProgress', { done: latest.done, total: latest.total })}</span>
                <progress value={latest.done} max={latest.total} aria-label={title} />
            </div>
            {!conversation &&
                (items.length === 1 ? (
                    <bdi className="delivery-name" dir="auto">
                        {items.map(f => basename(f.path)).join(tr('punct.list'))}
                    </bdi>
                ) : (
                    <span className="delivery-summary">{scope?.reason || (message && tr(message))}</span>
                ))}
            {action?.inline ? (
                <small className="muted">{label}</small>
            ) : (
                <button
                    type="button"
                    ref={button}
                    className="primary"
                    aria-haspopup={action ? undefined : 'dialog'}
                    disabled={busy}
                    data-testid="show-result"
                    data-blocker={blocked?.id}
                    onClick={action?.act ?? (() => setOpen(true))}
                >
                    {label}
                </button>
            )}{' '}
            {conversation && (
                <Tip text={tr('delivery.more')}>
                    <button
                        type="button"
                        className="flow-icon"
                        data-testid="conversation-more"
                        aria-label={tr('delivery.more')}
                        onClick={() => more()}
                    >
                        <Icon name="more" />
                    </button>
                </Tip>
            )}
            {!open && error && <p role="alert">{error}</p>}
            {open && (
                <dialog
                    className="m4dialog delivery-dialog"
                    ref={dialog}
                    aria-label={label}
                    onCancel={close}
                    onClick={e => {
                        if (e.target !== e.currentTarget) return;
                        const r = e.currentTarget.getBoundingClientRect();
                        if (
                            e.clientX < r.left ||
                            e.clientX > r.right ||
                            e.clientY < r.top ||
                            e.clientY > r.bottom
                        )
                            close();
                    }}
                >
                    <header>
                        <h2 tabIndex={-1}>
                            {scopeTitle || tr(human || review ? 'delivery.review' : 'delivery.result')}
                        </h2>
                        <span>{title}</span>
                        <Tip text={tr('chat.close')}>
                            <button
                                className="flow-icon"
                                type="button"
                                aria-label={tr('chat.close')}
                                onClick={close}
                            >
                                <Icon name="error" />
                            </button>
                        </Tip>
                    </header>
                    <div className="delivery-content">
                        {scope && <ScopeBoard t={t} s={s} run={run} decision={scope.id} locked={busy} />}
                        {!scope && human && <IssueBoard t={t} run={run} decision={human.id} />}
                        {!scope && !human && (
                            <>
                                {!scope && loading && <p role="status">{tr('checkpoint.loading')}</p>}
                                {items.map(f => (
                                    <button
                                        key={f.key}
                                        type="button"
                                        className="delivery-file"
                                        data-testid="reveal-product"
                                        disabled={busy}
                                        onClick={() => reveal(f.key)}
                                    >
                                        <Icon name="folder" />
                                        <span>
                                            <bdi dir="auto">{basename(f.path)}</bdi>
                                            <small>{f.size < 1024 ? f.size + ' B' : byteSize(f.size)}</small>
                                        </span>
                                        <span>{tr('storage.reveal')}</span>
                                    </button>
                                ))}
                                {!scope && !loading && (
                                    <>
                                        {(lost || !items.length) && <p>{tr(message ?? 'delivery.none')}</p>}
                                        {review && r && !lost ? (
                                            <div className="delivery-review">
                                                <b>{review.title}</b>
                                                {canPass && <p>{tr('delivery.release')}</p>}
                                                {!!later.length && (
                                                    <p>
                                                        {tr('board.later')}
                                                        {tr('punct.colon')}
                                                        {later
                                                            .map(
                                                                k =>
                                                                    t.assignments.find(a => a.key === k)
                                                                        ?.title,
                                                            )
                                                            .join(tr('punct.list'))}
                                                    </p>
                                                )}
                                                <div className="actions">
                                                    {canPass && (
                                                        <button
                                                            className="primary"
                                                            type="button"
                                                            disabled={busy || locked}
                                                            onClick={() =>
                                                                void run({
                                                                    op: 'action',
                                                                    task: t.id,
                                                                    assignment: review.id,
                                                                    action: 'pass',
                                                                    expected: {
                                                                        attempt: r.id,
                                                                        turn: r.turns.at(-1),
                                                                        version: r.reviewVersion,
                                                                    },
                                                                })
                                                            }
                                                        >
                                                            {tr('task.approve')}
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            close();
                                                            more(review.id);
                                                        }}
                                                    >
                                                        {tr(canPass ? 'board.other' : 'task.manualReview')}
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            (lost || problem) && (
                                                <div className="actions">
                                                    {canReport ? (
                                                        <button
                                                            type="button"
                                                            disabled={busy || locked}
                                                            onClick={() =>
                                                                void run({ op: 'report', task: t.id })
                                                            }
                                                        >
                                                            {tr('delivery.delegate')}
                                                        </button>
                                                    ) : (
                                                        coordinator && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    close();
                                                                    coordinator();
                                                                }}
                                                            >
                                                                {tr('board.keepTalking')}
                                                            </button>
                                                        )
                                                    )}
                                                    {problem && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                close();
                                                                more(problem.id);
                                                            }}
                                                        >
                                                            {tr('delivery.locate')}
                                                        </button>
                                                    )}
                                                </div>
                                            )
                                        )}
                                    </>
                                )}
                            </>
                        )}
                        {error && <p role="alert">{error}</p>}
                    </div>
                    <footer>
                        <button
                            type="button"
                            data-testid="result-more"
                            onClick={() => {
                                close();
                                more();
                            }}
                        >
                            <Icon name="more" />
                            {tr('delivery.more')}
                        </button>
                    </footer>
                </dialog>
            )}
        </section>
    );
}

/** Event paths are evidence of activity, not proof of success or authorization. */
export function FileActivity({ t, s, select }: { t: Task; s: Snapshot; select: (id: string) => void }) {
    const groups = t.assignments
        .flatMap(a =>
            a.attempts.flatMap(r => {
                const files = new Set<string>();
                const turns = new Set(r.turns);
                for (const e of s.logs[r.thread] ?? []) {
                    if (
                        e.threadId !== r.thread ||
                        !e.turnId ||
                        !turns.has(e.turnId) ||
                        !e.kind.startsWith('tool.') ||
                        e.data.type !== 'fileChange'
                    )
                        continue;
                    const paths = e.data.relativePaths ?? e.data.fullPaths;
                    if (Array.isArray(paths))
                        for (const path of paths) if (typeof path === 'string') files.add(path);
                }
                const extra = new Set(r.scopeWrites);
                for (const p of extra) files.delete(p);
                return files.size || extra.size || r.products?.length ? [{ a, r, files, extra }] : [];
            }),
        )
        .reverse();
    if (!groups.length) return null;
    return (
        <details className="delivery-activity" data-testid="file-activity">
            <summary>
                {tr('delivery.writes')} · {groups.reduce((n, g) => n + g.files.size + g.extra.size, 0)}
            </summary>
            <section>
                {groups.map(({ a, r, files, extra }) => (
                    <div key={a.id + ':' + r.id}>
                        <button type="button" onClick={() => select(a.id)}>
                            {a.key} · {a.title}
                        </button>
                        {r.products?.map(p => (
                            <p key={p.turn}>
                                {tr(
                                    p.source === 'plan' || confirmedProduct(t, a, r, p)
                                        ? 'delivery.product'
                                        : 'evidence.unknown',
                                )}{' '}
                                · <bdi dir="ltr">{p.path}</bdi>
                                {p.version &&
                                    ' · ' + tr('review.version', { version: p.version.slice(0, 12) })}
                            </p>
                        ))}
                        {[...files].map(p => (
                            <code key={p} dir="ltr">
                                {p}
                            </code>
                        ))}
                        {!!extra.size && <b>{tr('delivery.temporary')}</b>}
                        {[...extra].map(p => (
                            <code key={p} dir="ltr">
                                {p}
                            </code>
                        ))}
                    </div>
                ))}
            </section>
        </details>
    );
}
