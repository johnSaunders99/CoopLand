import { verifyOk } from '../shared/verify';
import React, { useState } from 'react';
import { tr } from '../shared/i18n';
import { current, type Task, type Command } from '../shared/tasks';
import {
    freshEvidence,
    reviewRuns,
    issueLine,
    issueLabel,
    concerns,
    type TaskIssue,
    type IssueCommand,
} from '../shared/task-issues';

type Props = { t: Task; run: (command: Command) => Promise<unknown> | void };
function choose(t: Task, except: string, issue?: TaskIssue) {
    return t.assignments
        .filter(a => a.id !== except && !issue?.history.some(h => h.action === 'fix' && h.actor === a.id))
        .map(a => (
            <option key={a.id} value={a.id}>
                {a.key} · {a.title}
            </option>
        ));
}
export function IssueLines({ t, id }: { t: Task; id?: string }) {
    return (
        <>
            {t.issues
                ?.filter(i => i.state !== 'closed' && (!id || concerns(i, id)))
                .map(i => (
                    <strong key={i.id} className="result-alert">
                        {tr('track.title')} · {issueLine(t, i)}
                    </strong>
                ))}
        </>
    );
}
function IssueRow({ t, run, i, reviewOnly }: Props & { i: TaskIssue; reviewOnly?: boolean }) {
    const [evidence, note] = useState(''),
        [version, stamp] = useState(''),
        [reviewer, assign] = useState(''),
        [selected, pick] = useState(''),
        [matched, match] = useState(false),
        [owner, route] = useState(i.owner);
    const label = (id: string) => issueLabel(t, id);
    const attempt = (id: string) => t.assignments.find(a => a.id === id)?.attempts.at(-1);
    const r = attempt(i.owner),
        turn = r?.turns.at(-1),
        f = i.fix,
        runs = reviewRuns(t, i),
        v = (f?.reviewer === 'human' ? runs.find(x => x.attempt.id === selected) : runs[0])?.attempt;
    const base = {
        op: 'issue' as const,
        task: t.id,
        revision: t.planRevision ?? 0,
        id: i.id,
        sequence: i.history.length,
        evidence,
    };
    const send = (cmd: IssueCommand) => void run(cmd);
    const open = i.state !== 'closed' && i.state !== 'pending';
    const canFix =
        r?.status === 'completed' &&
        verifyOk(r.verify) &&
        turn &&
        ['accepted', 'verify', 'closed'].includes(i.state);
    const canPass = v?.status === 'completed' && verifyOk(v.verify) && matched && freshEvidence(i, evidence);
    const last = i.history.at(-1)!;
    return (
        <article
            data-state={open || i.state === 'pending' ? 'pending' : 'closed'}
            tabIndex={-1}
            id={'issue-' + i.id}
        >
            <div className="scope-heading">
                <strong>{issueLine(t, i)}</strong>
                {open && (
                    <small>
                        {tr('track.due')} · {new Date(i.due).toLocaleString()}
                    </small>
                )}
            </div>
            <p>{i.evidence}</p>
            <small>
                {tr('track.' + last.action)} · {label(last.actor)} {last.evidence}
            </small>
            <details>
                <summary>
                    {tr('track.history')} · {i.history.length}
                </summary>
                <code>
                    {i.id}
                    {i.request && i.id !== 'scope:' + i.request ? ' · ' + i.request : ''} · {i.attempt}
                </code>
                {i.history.map((h, n) => (
                    <p key={n}>
                        {new Date(h.at).toLocaleString()} · {label(h.actor)} · {tr('track.' + h.action)}{' '}
                        {h.version} {h.owner && label(h.owner)} {h.reviewer && label(h.reviewer)} {h.evidence}{' '}
                        {h.sameConditions && tr('qa.matched')}
                        <small>
                            {' '}
                            {h.attempt} {h.turn} {h.snapshot}
                        </small>
                    </p>
                ))}
            </details>
            {!t.halted && (
                <details open={open || i.state === 'pending'}>
                    <summary>{tr('track.record')}</summary>
                    <small>{tr('track.help')}</small>
                    {i.state === 'verify' && f && (
                        <>
                            {f.reviewer === 'human' && (
                                <label>
                                    {tr('qa.run')}{' '}
                                    <select
                                        value={selected}
                                        onChange={e => {
                                            pick(e.target.value);
                                            note('');
                                            match(false);
                                        }}
                                    >
                                        <option value="">{tr('qa.run')}</option>
                                        {runs.map(({ row, attempt }) => (
                                            <option key={attempt.id} value={attempt.id}>
                                                {row.key} · {row.title} · #{attempt.n}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            {v ? (
                                <label className="inline">
                                    <input
                                        type="checkbox"
                                        checked={matched}
                                        onChange={e => match(e.target.checked)}
                                    />
                                    {tr('qa.matched')} · {f.version} · #{v.n}
                                </label>
                            ) : (
                                <small>{tr('track.noReview')}</small>
                            )}
                            <small>{tr('qa.proof')}</small>
                        </>
                    )}
                    <textarea
                        aria-label={tr('track.evidence')}
                        placeholder={tr('track.evidence')}
                        maxLength={1000}
                        value={evidence}
                        onChange={e => note(e.target.value)}
                    />
                    <fieldset className="actions" disabled={!evidence.trim()}>
                        {i.state === 'waiting' &&
                            r &&
                            (['accept', 'reject'] as const).map(action => (
                                <button
                                    key={action}
                                    onClick={() => send({ ...base, action, owner: i.owner, attempt: r.id })}
                                >
                                    {label(i.owner)} · {tr('track.' + action)}
                                </button>
                            ))}
                        {i.state === 'waiting' && !r && <small>{tr('track.noAttempt')}</small>}
                        {i.state === 'verify' && f && (
                            <>
                                {(['pass', 'fail'] as const).map(action => (
                                    <button
                                        key={action}
                                        disabled={!v || (action === 'pass' && !canPass)}
                                        onClick={() =>
                                            send({
                                                ...base,
                                                action,
                                                version: f.version,
                                                reviewer: f.reviewer,
                                                sameConditions: matched,
                                                attempt: v?.id,
                                                turn: v?.turns.at(-1),
                                            })
                                        }
                                    >
                                        {label(f.reviewer)} · {f.version} · {tr('track.' + action)}
                                    </button>
                                ))}
                            </>
                        )}
                        {!reviewOnly && canFix && (
                            <>
                                <input
                                    title={tr('track.version')}
                                    value={version}
                                    maxLength={96}
                                    onChange={e => stamp(e.target.value)}
                                    aria-label={tr('track.version')}
                                    placeholder={tr('track.version')}
                                />
                                <label>
                                    {tr('track.reviewer')}{' '}
                                    <select value={reviewer} onChange={e => assign(e.target.value)}>
                                        <option value="">{tr('track.reviewer')}</option>
                                        <option value="human">{tr('track.human')}</option>
                                        {choose(t, i.owner, i)}
                                    </select>
                                </label>
                                <button
                                    disabled={!version.trim() || !reviewer}
                                    onClick={() =>
                                        send({
                                            ...base,
                                            action: 'fix',
                                            owner: i.owner,
                                            attempt: r.id,
                                            turn,
                                            version,
                                            reviewer,
                                        })
                                    }
                                >
                                    {tr('track.fix')}
                                </button>
                            </>
                        )}
                        {!reviewOnly &&
                            (open ? (
                                <button onClick={() => send({ ...base, action: 'withdraw' })}>
                                    {tr('track.withdraw')}
                                </button>
                            ) : (
                                <>
                                    <select
                                        aria-label={tr('track.owner')}
                                        value={owner}
                                        onChange={e => route(e.target.value)}
                                    >
                                        {choose(t, i.source)}
                                    </select>
                                    <button onClick={() => send({ ...base, action: 'reopen', owner })}>
                                        {tr('track.reopen')}
                                    </button>
                                </>
                            ))}
                    </fieldset>
                </details>
            )}
        </article>
    );
}
export function IssueBoard({ t, run, decision }: Props & { decision?: string }) {
    const [source, select] = useState(''),
        [owner, route] = useState(''),
        [evidence, note] = useState('');
    const rows = t.assignments.filter(a => current(a));
    const a = rows.find(x => x.id + ':' + current(x)!.id === source),
        r = a && current(a);
    const open = t.issues?.filter(i => i.state !== 'closed') ?? [],
        closed = t.issues?.filter(i => i.state === 'closed') ?? [];
    const render = (i: TaskIssue) => (
        <IssueRow
            key={[
                i.id,
                i.history.length,
                ...reviewRuns(t, i).map(({ attempt: v }) => v.id + ':' + v.turns.at(-1)),
                t.planRevision,
                t.assignments
                    .find(a => a.id === i.owner)
                    ?.attempts.at(-1)
                    ?.turns.at(-1),
            ].join(':')}
            i={i}
            reviewOnly={!!decision}
            t={t}
            run={run}
        />
    );
    if (decision) {
        const i = open.find(item => item.id === decision);
        return i ? (
            <section className="scope-board" aria-label={tr('track.title')}>
                {render(i)}
            </section>
        ) : null;
    }
    if (!t.issues?.length && (!rows.length || t.assignments.length < 2)) return null;
    return (
        <section className="scope-board" aria-label={tr('track.title')}>
            <strong>
                {tr('track.title')} · {open.length}
            </strong>
            {open.map(render)}
            {closed.length > 0 && (
                <details>
                    <summary>
                        {tr('track.closed')} · {closed.length}
                    </summary>
                    {closed.map(render)}
                </details>
            )}
            {!t.halted && rows.length > 0 && t.assignments.length > 1 && (
                <details>
                    <summary>{tr('track.report')}</summary>
                    <small>{tr('track.help')}</small>
                    <select
                        aria-label={tr('track.source')}
                        value={source}
                        onChange={e => {
                            select(e.target.value);
                            route('');
                        }}
                    >
                        <option value="">{tr('track.source')}</option>
                        {rows.map(a => (
                            <option key={a.id} value={a.id + ':' + current(a)!.id}>
                                {a.key} · {a.title}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label={tr('track.owner')}
                        value={owner}
                        onChange={e => route(e.target.value)}
                    >
                        <option value="">{tr('track.owner')}</option>
                        {choose(t, a?.id ?? '')}
                    </select>
                    <textarea
                        aria-label={tr('track.evidence')}
                        value={evidence}
                        maxLength={1000}
                        placeholder={tr('track.evidence')}
                        onChange={e => note(e.target.value)}
                    />
                    <button
                        disabled={!r || !owner || !evidence.trim()}
                        onClick={() =>
                            a &&
                            r &&
                            void run({
                                op: 'issue',
                                task: t.id,
                                revision: t.planRevision ?? 0,
                                action: 'report',
                                source: a.id,
                                attempt: r.id,
                                owner,
                                evidence,
                            })
                        }
                    >
                        {tr('track.report')}
                    </button>
                </details>
            )}
        </section>
    );
}
