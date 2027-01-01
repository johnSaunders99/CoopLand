import React, { useEffect, useRef, useState } from 'react';
import { countText, language, tr } from '../shared/i18n';
import { roundAccess, type AccessRow } from '../shared/task-access';
import { scopeDecision } from '../shared/task-result';
import {
    candidateRoots,
    current,
    statusLabel,
    type ScopeRequest,
    type Command,
    type Task,
} from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { Hint, ModeTag } from './status-badge';
import './task-access.css';

type Props = { s: Snapshot; t: Task; run: (command: Command) => Promise<unknown> | void };
type Round = ReturnType<typeof roundAccess>;
type Target = 'full' | 'ask' | '';

function mode(row: AccessRow, permission = row.permission) {
    return permission === 'full' && row.provider === 'acp' ? 'turbo' : permission;
}

// The preview and the command use the same filtered IDs. Never grant a row just
// because it became eligible after the user clicked "select all".
export function accessChanges(
    rows: AccessRow[],
    picked: ReadonlySet<string>,
    includeStopped: boolean,
    permission: Target,
) {
    return rows.filter(
        row =>
            permission &&
            permission !== row.permission &&
            picked.has(row.a.id) &&
            (row.editable === 'pending' || (includeStopped && row.editable === 'stopped')),
    );
}

export function TaskAccess({ s, t, run }: Props) {
    const page = roundAccess(t, s);
    if (!page.rows.length) return null;
    const asks = page.rows.filter(row => row.permission === 'ask');
    return (
        <div className="task-access" data-testid="task-access-summary">
            <span>{tr('taskAccess.summary')}</span>
            {(['ask', 'full', 'turbo', 'read'] as const).map(kind => {
                const count = page.rows.filter(row => mode(row) === kind).length;
                return count ? (
                    <span className="task-access-count" key={kind} data-mode={kind}>
                        <ModeTag mode={kind} count={count} />
                        {kind === 'ask' && count <= 3 && count < page.rows.length && (
                            <b>{asks.map(row => row.a.key).join(tr('punct.list'))}</b>
                        )}
                    </span>
                ) : null;
            })}
            {t.halted && <AccessButton key={t.id + ':' + t.halted.at} s={s} t={t} run={run} page={page} />}
        </div>
    );
}

export const scopeCardId = (id: string) => 'scope-' + id;

export function ScopeBoard({ t, s, run, decision, locked }: Props & { decision?: string; locked?: boolean }) {
    const sending = useRef(false);
    const [waitingForAnswer, hold] = useState(false);
    const decide = async (command: Command) => {
        if (locked || sending.current) return;
        sending.current = true;
        hold(true);
        try {
            await run(command);
        } finally {
            sending.current = false;
            hold(false);
        }
    };
    const disabled = locked || waitingForAnswer;
    const [selection, select] = useState('');
    const [paths, edit] = useState('');
    const revision = t.planRevision ?? 0;
    const now = Date.now();
    const rows = (t.scopeRequests ?? []).map((q): ScopeRequest => {
        if (q.state !== 'pending') return q;
        const subject = t.assignments.find(a => a.id === q.assignment);
        // A restart can interrupt the worker without expiring its request. A decision
        // here does not turn that interruption into a successful wait or resume work.
        if (subject && scopeDecision(t, subject, now)?.id === q.id) return q;
        // A stale snapshot must not offer a decision for an earlier turn or an expired request.
        return { ...q, state: q.expiresAt <= now || now < q.createdAt ? 'expired' : 'invalid' };
    });
    const open = rows.filter(q => ['pending', 'approved', 'preauthorized', 'forwarded'].includes(q.state));
    const history = rows.filter(q => !open.includes(q));
    const candidates = t.assignments.flatMap(a => {
        const r = current(a);
        const th = s.state.threads.find(x => x.id === r?.thread);
        if (
            !th ||
            th.assignment !== a.id ||
            th.options.permission === 'read' ||
            th.options.mode === 'plan' ||
            t.halted ||
            s.settings.collab?.enabled === false ||
            a.permission === 'read' ||
            !a.writeScope.length ||
            r?.status !== 'running' ||
            r.stopRequested ||
            open.some(q => q.assignment === a.id)
        )
            return [];
        const turn = r.turns.at(-1);
        return turn ? [{ a, attempt: r.id, turn, key: JSON.stringify([revision, a.id, r.id, turn]) }] : [];
    });
    if (!candidates.length && !rows.length) return null;
    const selected = candidates.find(x => x.key === selection);
    const label = (id: string) => {
        const a = t.assignments.find(x => x.id === id);
        return a ? a.key + ' · ' + a.title : id;
    };
    const card = (q: ScopeRequest) => {
        const subject = t.assignments.find(a => a.id === q.assignment);
        const r = subject && current(subject);
        const waiting =
            q.state === 'pending' && r?.status === 'stopped' && r.errorMsg?.code === 'scope.pending';
        const id = scopeCardId(q.id);
        const conflict = q.conflicts.length ? id + '-conflict' : undefined;
        const base = { op: 'scope' as const, task: t.id, revision, assignment: q.assignment, request: q.id };
        const paths = q.paths.map(p => (
            <code key={p} dir="ltr">
                {p}
            </code>
        ));
        return (
            <article key={q.id} id={id} tabIndex={-1} data-state={q.state}>
                <div className="scope-heading">
                    <strong>{decision ? subject?.title : label(q.assignment)}</strong>
                    {subject && open.includes(q) && !waiting && (
                        <span>{statusLabel(language(), t, subject)}</span>
                    )}
                    <span>
                        {tr('scope.' + q.state)}
                        {q.automatic && ' · ' + tr('inbox.automatic')}
                    </span>
                    <small>
                        {tr('queue.until', { time: new Date(q.expiresAt).toLocaleString(language()) })}
                    </small>
                </div>
                {!decision && <small dir="ltr">{q.id}</small>}
                {q.refusal && <p>{tr('scope.' + q.refusal)}</p>}
                {q.withdrawnByWorker && <p>{tr('scope.withdrawn')}</p>}
                {q.owner && <b>→ {label(q.owner)}</b>}
                {q.reason && <p dir="auto">{q.reason}</p>}
                {decision ? (
                    <>
                        <p>{tr('delivery.scopeImpact')}</p>
                        <details>
                            <summary>{tr('delivery.paths', { n: q.paths.length })}</summary>
                            {paths}
                        </details>
                    </>
                ) : (
                    paths
                )}
                {conflict && (
                    <Hint icon="caution" id={conflict}>
                        {tr('scope.conflict')} · {q.conflicts.join(tr('punct.list'))}
                    </Hint>
                )}
                {q.state === 'pending' ? (
                    <div className="actions">
                        <button
                            disabled={disabled || !!q.conflicts.length}
                            aria-describedby={conflict}
                            onClick={() => void decide({ ...base, action: 'approve' })}
                        >
                            {tr('task.approve')}
                        </button>
                        <button
                            disabled={disabled}
                            onClick={() => void decide({ ...base, action: 'reject' })}
                        >
                            {tr('inbox.deny')}
                        </button>
                        {q.owners.map(id => (
                            <button
                                key={id}
                                disabled={disabled}
                                onClick={() => void decide({ ...base, action: 'forward', owner: id })}
                            >
                                {tr('scope.forward', { owner: label(id) })}
                            </button>
                        ))}
                    </div>
                ) : (
                    open.includes(q) && (
                        <button onClick={() => run({ ...base, action: 'revoke' })}>
                            {tr('collab.revoke')}
                        </button>
                    )
                )}
            </article>
        );
    };
    if (decision) {
        const q = open.find(q => q.id === decision && q.state === 'pending');
        return q ? (
            <section className="scope-board" aria-label={tr('scope.title')}>
                {card(q)}
            </section>
        ) : null;
    }
    return (
        <section className="scope-board" aria-label={tr('scope.title')}>
            {!!open.length && (
                <>
                    <b>{tr('scope.title')}</b>
                    <small>{tr('scope.boundary')}</small>
                    {open.map(card)}
                </>
            )}
            {candidates.flatMap(({ a, attempt, turn, key }) => {
                const record = current(a)?.scopeCandidate;
                const registered = record?.turn === turn && record.revision === revision;
                return candidateRoots(a)
                    .filter(root => !registered || root === record.root)
                    .map(root => (
                        <div key={key + root}>
                            <strong>{a.key}</strong> · <code dir="ltr">{root}</code>
                            <small>{tr('scope.registration')}</small>
                            <button
                                disabled={registered}
                                onClick={() =>
                                    run({
                                        op: 'scope',
                                        task: t.id,
                                        revision,
                                        assignment: a.id,
                                        action: 'registerCandidate',
                                        attempt,
                                        turn,
                                        root,
                                    })
                                }
                            >
                                {tr(registered ? 'scope.registered' : 'scope.register')}
                            </button>
                        </div>
                    ));
            })}
            {!!candidates.length && (
                <details>
                    <summary>{tr('scope.preapprove')}</summary>
                    <small>{tr('scope.boundary')}</small>
                    <select
                        aria-label={tr('task.assignment')}
                        value={selected?.key ?? ''}
                        onChange={e => {
                            select(e.target.value);
                            edit('');
                        }}
                    >
                        <option value="">{tr('task.assignment')}</option>
                        {candidates.map(x => (
                            <option key={x.key} value={x.key}>
                                {label(x.a.id)}
                            </option>
                        ))}
                    </select>
                    {selected && (
                        <>
                            <label>
                                {tr('scope.files')}
                                <textarea rows={3} value={paths} onChange={e => edit(e.target.value)} />
                            </label>
                            <button
                                disabled={!paths.trim()}
                                onClick={() =>
                                    run({
                                        op: 'scope',
                                        action: 'preauthorize',
                                        task: t.id,
                                        revision,
                                        assignment: selected.a.id,
                                        attempt: selected.attempt,
                                        turn: selected.turn,
                                        paths: paths.split('\n').filter(Boolean),
                                    })
                                }
                            >
                                {tr('scope.preapprove')}
                            </button>
                        </>
                    )}
                </details>
            )}
            {!!history.length && (
                <details>
                    <summary>
                        {tr('scope.history')} · {history.length}
                    </summary>
                    {history.slice().reverse().map(card)}
                </details>
            )}
        </section>
    );
}

function AccessButton({ page, ...props }: Props & { page: Round }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [opened, setOpened] = useState<string>();
    const close = () => {
        dialog.current?.close();
        setOpened(undefined);
    };
    return (
        <>
            <button
                type="button"
                data-testid="task-access-edit"
                aria-haspopup="dialog"
                onClick={() => {
                    setOpened(page.signature);
                    dialog.current?.showModal();
                }}
            >
                {tr('taskAccess.edit')}
            </button>
            <dialog
                ref={dialog}
                className="m4dialog task-access-dialog"
                data-testid="task-access-dialog"
                aria-label={tr('taskAccess.edit')}
                onCancel={() => setOpened(undefined)}
            >
                {opened !== undefined &&
                    (opened === page.signature ? (
                        <AccessForm {...props} page={page} close={close} />
                    ) : (
                        <>
                            <p role="alert">{tr('taskAccess.stale')}</p>
                            <button type="button" onClick={close}>
                                {tr('chat.close')}
                            </button>
                        </>
                    ))}
            </dialog>
        </>
    );
}

function AccessForm({ s, t, run, page, close }: Props & { page: Round; close: () => void }) {
    const [picked, pick] = useState(new Set<string>());
    const [includeStopped, include] = useState(false);
    const [target, setTarget] = useState<Target>('');
    const [review, setReview] = useState(false);
    const cancel = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        cancel.current?.focus();
    }, [review]);
    const stopped = page.rows.filter(row => row.editable === 'stopped');
    const pending = page.rows.filter(row => row.editable === 'pending');
    const eligible = includeStopped ? stopped.concat(pending) : pending;
    const all = eligible.length > 0 && eligible.every(row => picked.has(row.a.id));
    const changes = accessChanges(page.rows, picked, includeStopped, target);
    const list = review ? changes : [...stopped, ...pending, ...page.rows.filter(row => !row.editable)];
    const islands = new Map(s.settings.islands.map(i => [i.id, i.name]));
    function apply() {
        if (!review || !target || !changes.length) return;
        // run surfaces errors on the task page. Counts always reflect the live snapshot.
        close();
        void run({
            op: 'setRoundAccess',
            task: t.id,
            signature: page.signature,
            ids: changes.map(row => row.a.id),
            includeStopped,
            permission: target,
        });
    }
    return (
        <>
            <h2>{review ? countText('task.batchConfirm', changes.length) : tr('taskAccess.edit')}</h2>
            <small>{tr('taskAccess.hint')}</small>
            {!review && (
                <div className="task-access-options">
                    {stopped.length > 0 && (
                        <label>
                            <input
                                type="checkbox"
                                data-testid="task-access-stopped"
                                checked={includeStopped}
                                onChange={e => {
                                    include(e.target.checked);
                                    if (!e.target.checked)
                                        pick(
                                            new Set(
                                                pending
                                                    .filter(row => picked.has(row.a.id))
                                                    .map(row => row.a.id),
                                            ),
                                        );
                                }}
                            />
                            {tr('taskAccess.includeStopped')} · {stopped.length}
                        </label>
                    )}
                    <label>
                        <input
                            type="checkbox"
                            data-testid="task-access-all"
                            checked={all}
                            disabled={!eligible.length}
                            ref={el => {
                                if (el) el.indeterminate = !!picked.size && !all;
                            }}
                            onChange={e =>
                                pick(new Set(e.target.checked ? eligible.map(row => row.a.id) : []))
                            }
                        />
                        {tr('taskAccess.selectAll')} · {eligible.length}
                    </label>
                </div>
            )}
            <div className="task-access-list" key={String(review)}>
                {list.map(row => {
                    const { a, editable } = row;
                    const allowed = editable === 'pending' || (editable === 'stopped' && includeStopped);
                    const island = a.recovery?.row.after.island ?? a.island;
                    return (
                        <label className="task-access-row" key={a.id}>
                            {!review && (
                                <input
                                    type="checkbox"
                                    data-testid={'task-access-pick-' + a.key}
                                    checked={picked.has(a.id)}
                                    disabled={!allowed}
                                    onChange={e => {
                                        const next = new Set(picked);
                                        if (e.target.checked) next.add(a.id);
                                        else next.delete(a.id);
                                        pick(next);
                                    }}
                                />
                            )}
                            <span className="task-access-name">
                                <b>{a.key}</b> {a.title}
                                <small>
                                    {islands.get(island) ?? island} ·{' '}
                                    {editable ? tr('taskAccess.' + editable) : statusLabel(language(), t, a)}
                                </small>
                            </span>
                            <span className="task-access-modes">
                                <ModeTag mode={mode(row)} />
                                {review && target && (
                                    <>
                                        → <ModeTag mode={mode(row, target)} />
                                    </>
                                )}
                            </span>
                        </label>
                    );
                })}
            </div>
            {review && target === 'full' && <Hint icon="bolt">{tr('task.batchWarning')}</Hint>}
            <div className="actions">
                {!review && (
                    <label>
                        {tr('chat.permissions')}
                        <select
                            data-testid="task-access-mode"
                            value={target}
                            onChange={e => setTarget(e.target.value as Target)}
                        >
                            <option value="">{tr('task.batchKeep')}</option>
                            <option value="ask">{tr('chat.askEachTime')}</option>
                            <option value="full">{tr('taskAccess.full')}</option>
                        </select>
                    </label>
                )}
                <button type="button" ref={cancel} onClick={close}>
                    {tr('tray.cancel')}
                </button>
                {review ? (
                    <button type="button" className="primary" data-testid="task-access-apply" onClick={apply}>
                        {tr('taskAccess.apply')}
                    </button>
                ) : (
                    <button
                        type="button"
                        className="primary"
                        data-testid="task-access-confirm"
                        disabled={!changes.length}
                        onClick={() => setReview(true)}
                    >
                        {tr('task.confirm')} · {changes.length}
                    </button>
                )}
            </div>
        </>
    );
}
