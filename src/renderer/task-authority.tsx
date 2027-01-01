import { Findings } from './task-preflight';
import React, { useEffect, useRef, useState } from 'react';
import { language, tokens, tr } from '../shared/i18n';
import { date, num } from '../shared/i18n/format';
import { supportsReadonly } from '../shared/collab';
import { grantLimits } from '../shared/council-tools';
import {
    current,
    type Input,
    type Task,
    type PanelBatch,
    type PanelCommand,
    type PanelLimits,
    type PanelReview,
    type PanelStatus,
} from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { Hint, ModeTag, StatusBadge, accessMode } from './status-badge';

type Props = { s: Snapshot; t: Task; blocked: boolean };
type ActionRow = PanelBatch['rows'][number];
const at = (value: number) =>
    date(language(), value, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const count = (n: number) => num(language(), n);
const island = (s: Snapshot, id: string) => s.settings.islands.find(i => i.id === id);
const labels = {
    stop: 'chat.stop',
    continue: 'task.continueWork',
    retry: 'task.redispatch',
    relay: 'inbox.relay',
};
const decisionLabels = {
    active: 'panel.active',
    paused: 'panel.paused',
    rejected: 'scope.rejected',
    revoked: 'scope.revoked',
    expired: 'panel.expired',
    ended: 'panel.ended',
    drift: 'scope.invalid',
    reopened: 'panel.reopened',
    timeout: 'panel.timeout',
    clock: 'panel.clock',
    save_failed: 'panel.saveFailed',
};

function Impact({ s, input, row, fast }: { s: Snapshot; input: Input; row?: ActionRow; fast?: boolean }) {
    const target = row?.after ?? input;
    const route = (r: Pick<Input, 'island' | 'model' | 'effort'>) =>
        [island(s, r.island)?.name ?? r.island, r.model, r.effort].filter(Boolean).join(' · ');
    const mode = accessMode(island(s, target.island)?.provider, target) ?? 'ask';
    const high = mode === 'full' || mode === 'turbo';
    const risk =
        row?.action === 'stop'
            ? row.risks.includes('cancel_queue')
                ? 'panel.cancelQueue'
                : 'panel.stopRisk'
            : row?.action === 'relay'
              ? 'panel.relayRisk'
              : row?.action === 'retry'
                ? 'panel.retryRisk'
                : undefined;
    return (
        <div className="panel-impact">
            <b>
                {input.key} · {input.title}
            </b>
            <div>
                {row?.before && route(row.before) !== route(target) && <>{route(row.before)} → </>}
                {route(target)} <ModeTag mode={mode} />{' '}
                {input.budget && row?.action !== 'stop' && tokens(input.budget, count(input.budget))}
            </div>
            {row?.folder && <small>{row.folder}</small>}
            {row?.action !== 'stop' && (
                <small>
                    {tr('task.reviewMethod')}:{' '}
                    {tr(input.gate === 'review' ? 'task.manualReview' : 'inbox.automatic')}
                </small>
            )}
            <small>
                {tr('task.writablePaths')}:{' '}
                {input.writeScope.join(' · ') || (mode === 'read' ? '—' : tr('task.unrestricted'))}
            </small>
            {!!input.deliverables.length && (
                <small>
                    {tr('task.deliverables')}: {input.deliverables.join(' · ')}
                </small>
            )}
            {!!input.dependsOn.length && (
                <small>
                    {tr('task.dependencies')}: {input.dependsOn.join(' · ')}
                </small>
            )}
            {!!row?.affectedKeys.length && (
                <small>
                    {tr('panel.downstream')}: {row.affectedKeys.join(' · ')}
                </small>
            )}
            <details>
                <summary>{tr('task.brief')}</summary>
                <p>{input.brief}</p>
            </details>
            {risk && <small>{tr(risk)}</small>}
            {fast === false && (
                <small>
                    {tr(
                        island(s, input.island)?.provider === 'codex' || input.fast === false
                            ? 'roundTool.off'
                            : 'fast.na',
                    )}
                </small>
            )}
            {(fast || row?.risks.includes('fast')) && (
                <small>
                    {tr('roundTool.on')} · {tr('fast.usage')}
                </small>
            )}
            {high && <Hint icon="bolt">{tr('task.batchWarning')}</Hint>}
            {row && !row.eligible && <small>{tr('panel.unavailable')}</small>}
        </div>
    );
}

type Choice = {
    selected: Set<string>;
    toggle: (key: string) => void;
    reject: (token: string) => void;
    busy: boolean;
};
function Batch({ batch, s, choice }: { batch: PanelBatch; s: Snapshot; choice?: Choice }) {
    const option = (label: string, key: string, disabled = false) =>
        choice ? (
            <label className="panel-option">
                <input
                    type="checkbox"
                    checked={choice.selected.has(key)}
                    disabled={disabled || choice.busy}
                    onChange={() => choice.toggle(key)}
                />
                {label}
            </label>
        ) : (
            <b>{label}</b>
        );
    return (
        <section className="panel-batch">
            {(choice || batch.round) && (
                <div className="panel-line">
                    {batch.round &&
                        option(tr('task.nextRoundTitle') + ' · ' + batch.round.length, batch.token)}
                    {choice && (
                        <>
                            <small>{tr('panel.until', { time: at(batch.expiresAt) })}</small>
                            <button
                                type="button"
                                disabled={choice.busy}
                                onClick={() => choice.reject(batch.token)}
                            >
                                {tr('panel.reject')}
                            </button>
                        </>
                    )}
                </div>
            )}
            {batch.preflight && <Findings checks={batch.preflight} rows={batch.round ?? []} />}
            {batch.round?.map((input, index) => (
                <Impact key={input.key} input={input} s={s} fast={batch.roundFast?.[index]} />
            ))}
            {batch.rows.map(row => (
                <div key={row.assignment}>
                    {option(
                        tr(labels[row.action]) + ' · ' + (row.input?.key ?? '—'),
                        batch.token + row.assignment,
                        !row.eligible,
                    )}
                    {row.input ? (
                        <Impact row={row} input={row.input} s={s} />
                    ) : (
                        <small>{tr('panel.unavailable')}</small>
                    )}
                </div>
            ))}
        </section>
    );
}

function Limits({ s, view, reviewing }: { s: Snapshot; view: PanelReview; reviewing: boolean }) {
    const l = view.limits;
    return (
        <>
            {l.kind === 'operations' ? (
                view.batches.map(b => <Batch key={b.token} batch={b} s={s} />)
            ) : (
                <div>
                    <ModeTag mode="read" /> {tr('panel.council')} ·{' '}
                    {l.islands.map(k => island(s, k)?.name ?? k).join(' · ')}
                </div>
            )}
            <small>
                {tr('chat.workspace')}: {[view.folder, ...view.extra].join(' · ')}
            </small>
            <div className="panel-numbers">
                <div>
                    {tr('panel.duration')}
                    <b>{tr('quota.minutesMin', { minutes: l.minutes })}</b>
                </div>
                <div>
                    {tr('council.cap')}
                    <b>{count(l.maxTokens)}</b>
                </div>
                <div>
                    {tr('council.rounds')}
                    <b>{l.maxRounds}</b>
                </div>
                {l.kind === 'operations' && (
                    <div>
                        {tr('panel.parallel')}
                        <b>{l.maxParallel}</b>
                    </div>
                )}
            </div>
            {reviewing && view.expiresAt && <b>{tr('panel.until', { time: at(view.expiresAt) })}</b>}
            <small>{tr(l.kind === 'council' ? 'panel.councilHint' : 'panel.limits')}</small>
            {l.kind === 'operations' && <small>{tr('task.writablePathsAreAdvisoryOnlyFileEdit')}</small>}
        </>
    );
}

function Settings({
    s,
    t,
    status,
    busy,
    blocked,
    send,
}: Props & { status: PanelStatus; busy: boolean; send: (c: PanelCommand) => void }) {
    const [council, selectCouncil] = useState(false);
    const [selected, setSelected] = useState(new Set<string>());
    const [minutes, time] = useState(5);
    const [maxRounds, rounds] = useState(1);
    const [maxTokens, cap] = useState(10000);
    const [parallel, slots] = useState(1);
    const toggle = (key: string) =>
        setSelected(old => {
            const next = new Set(old);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    const available = s.settings.islands.filter(supportsReadonly);
    const islands = available.filter(i => selected.has(i.id)).map(i => i.id);
    const picks: Extract<PanelLimits, { kind: 'operations' }>['picks'] = [];
    const rows: Input[] = [];
    let nRounds = 0;
    for (const b of status.pending) {
        if (b.round && selected.has(b.token)) {
            picks.push({ token: b.token });
            rows.push(...b.round);
            nRounds++;
        } else if (!b.round) {
            const picked = b.rows.filter(r => r.eligible && selected.has(b.token + r.assignment));
            if (!picked.length) continue;
            picks.push({ token: b.token, assignments: picked.map(r => r.assignment) });
            for (const r of picked) if (r.action !== 'stop' && r.input) rows.push(r.input);
        }
    }
    const load = rows.reduce((n, r) => n + (r.budget ?? 0), 0);
    const over = picks.length > maxRounds || nRounds > 1 || rows.length > parallel || load > maxTokens;
    const limits: PanelLimits = council
        ? { kind: 'council', minutes, maxRounds, maxTokens, islands }
        : { kind: 'operations', minutes, maxRounds, maxTokens, maxParallel: parallel, picks };
    const number = (label: string, value: number, set: (n: number) => void, max: number, min = 1) => (
        <label>
            {tr(label)}
            <input
                type="number"
                min={min}
                max={max}
                required
                value={value || ''}
                onChange={e => set(Number(e.target.value))}
            />
        </label>
    );
    const disabled =
        busy ||
        blocked ||
        !!t.halted ||
        (council
            ? !status.councilAvailable || !islands.length || islands.length > grantLimits.islands
            : !picks.length || over);
    return (
        <form
            onSubmit={e => {
                e.preventDefault();
                if (!disabled) send({ action: 'preview', task: t.id, revision: t.planRevision ?? 0, limits });
            }}
        >
            <div className="panel-line">
                <label>
                    {tr('panel.operations')}
                    <select
                        value={council ? 'council' : 'operations'}
                        onChange={e => {
                            selectCouncil(e.target.value === 'council');
                            setSelected(new Set());
                            time(5);
                            rounds(1);
                        }}
                    >
                        <option value="operations">{tr('panel.requests')}</option>
                        <option value="council">{tr('panel.council')}</option>
                    </select>
                </label>
            </div>
            <div className="panel-numbers">
                {number('panel.duration', minutes, time, council ? 60 : 5)}
                {number('council.cap', maxTokens, cap, 100000000, 1000)}
                {number('council.rounds', maxRounds, rounds, council ? 2 : 32)}
                {!council && number('panel.parallel', parallel, slots, t.maxParallel)}
            </div>
            <small>
                {tr('chat.workspace')}: {s.state.projects.find(p => p.id === t.project)?.path}
            </small>
            {council ? (
                <>
                    <small>{tr('panel.councilHint')}</small>
                    {!status.councilAvailable ? (
                        <Hint tone="wait">{tr('panel.councilOff')}</Hint>
                    ) : (
                        <div className="panel-line">
                            {available.map(i => (
                                <label key={i.id} className="panel-option">
                                    <input
                                        type="checkbox"
                                        checked={selected.has(i.id)}
                                        onChange={() => toggle(i.id)}
                                    />
                                    {i.name} · {i.provider}
                                </label>
                            ))}
                        </div>
                    )}
                </>
            ) : (
                <>
                    <small>{tr('panel.limits')}</small>
                    {!status.pending.length ? (
                        <Hint tone="soft">{tr('panel.empty')}</Hint>
                    ) : (
                        status.pending.map(b => (
                            <Batch
                                s={s}
                                batch={b}
                                key={b.token}
                                choice={{
                                    selected,
                                    toggle,
                                    busy,
                                    reject: token => send({ action: 'reject', task: t.id, token }),
                                }}
                            />
                        ))
                    )}
                    {!!picks.length && (
                        <div role="status">
                            {tr('panel.selected', {
                                n: picks.length,
                                slots: rows.length,
                                tokens: count(load),
                            })}
                            {over && <Hint tone="wait">{tr('panel.over')}</Hint>}
                        </div>
                    )}
                </>
            )}
            {blocked && <small>{tr('panel.unavailable')}</small>}
            <div className="panel-line">
                <button className="primary" data-testid="authority-preview" disabled={disabled}>
                    {tr('board.preview')}
                </button>
            </div>
        </form>
    );
}

export function TaskAuthority(props: Props & { compact?: boolean }) {
    const { s, t, blocked } = props;
    const dialog = useRef<HTMLDialogElement>(null);
    const [opened, open] = useState(false);
    const [status, setStatus] = useState<PanelStatus>();
    const [review, setReview] = useState<PanelReview>();
    const [failed, fail] = useState(false);
    const [uncertain, setUncertain] = useState(false);
    const [busy, setBusy] = useState(false);
    const sequence = useRef(0),
        writing = useRef(false);
    const active = status?.active;
    const decision = status?.decision;
    const label =
        failed || uncertain
            ? tr('panel.error')
            : active
              ? tr('panel.active')
              : !status
                ? tr('checkpoint.loading')
                : decision && decision.state !== 'active'
                  ? tr(decisionLabels[decision.state])
                  : tr('panel.off');
    const running = t.assignments.filter(a => current(a)?.status === 'running').map(a => a.key);
    if (
        s.councils?.some(
            c => c.origin === t.coordinator?.thread && c.entries.some(e => e.status === 'running'),
        )
    )
        running.push(tr('council.title'));
    const read = async () => {
        if (writing.current) return;
        const request = ++sequence.current;
        try {
            const result = await window.coop.taskAuthority!({ task: t.id, action: 'status' });
            if (sequence.current === request) {
                setStatus(result);
                fail(false);
            }
        } catch {
            if (sequence.current === request) fail(true);
        }
    };
    useEffect(() => {
        void read();
        const timer = setInterval(read, opened || active ? 2000 : 5000);
        return () => {
            clearInterval(timer);
            sequence.current++;
        };
    }, [t.id, opened, active?.id]);
    const send = async (c: PanelCommand) => {
        if (writing.current) return;
        writing.current = true;
        setBusy(true);
        sequence.current++;
        try {
            const result = await window.coop.taskAuthority!(c);
            if (result.review) {
                if (dialog.current?.open) setReview(result.review);
            } else {
                setStatus(result);
                setReview(undefined);
            }
            fail(false);
            setUncertain(false);
        } catch {
            setUncertain(true);
            setReview(undefined);
        } finally {
            writing.current = false;
            setBusy(false);
        }
    };
    useEffect(() => {
        if (opened) {
            dialog.current?.querySelector('button')?.focus();
            dialog.current?.querySelector('.panel-body')?.scrollTo(0, 0);
        }
    }, [review, active?.id, opened]);
    const stale =
        review &&
        (Date.now() >= review.reviewBy ||
            review.revision !== (t.planRevision ?? 0) ||
            review.batches.some(b => !status?.pending.some(p => p.token === b.token)));
    if (props.compact && !opened && !active && !status?.pending.length && !failed && !uncertain) return null;
    const controls = active && (
        <>
            <button disabled={busy} onClick={() => send({ action: 'pause', task: t.id, session: active.id })}>
                {tr('panel.pause')}
            </button>
            <button
                className="danger"
                disabled={busy}
                onClick={() => send({ action: 'revoke', task: t.id, session: active.id })}
            >
                {tr('collab.revoke')}
            </button>
        </>
    );
    const state = (
        <span role="status" className="panel-line">
            <StatusBadge
                tone={failed ? 'error' : active ? 'done' : decision?.state === 'paused' ? 'hold' : 'quiet'}
                label={label}
            />
            {!!status?.pending.length && (
                <b>
                    {tr('scope.pending')} · {status.pending.length}
                </b>
            )}
            {active?.expiresAt && <small>{tr('panel.until', { time: at(active.expiresAt) })}</small>}
        </span>
    );
    return (
        <section className="panel-entry" aria-label={tr('panel.title')}>
            <div className="panel-line">
                <button
                    type="button"
                    data-testid="task-authority"
                    aria-haspopup="dialog"
                    onClick={() => {
                        setReview(undefined);
                        dialog.current?.showModal();
                        open(true);
                    }}
                >
                    {tr('panel.title')}
                </button>
                {state}
                {controls}
            </div>
            {!props.compact && (active || (!!decision && running.length > 0)) && (
                <small>
                    {tr('timeline.inProgress')}: {running.join(' · ') || '—'} · {tr('panel.stopHint')}
                </small>
            )}
            <dialog
                className="m4dialog panel-dialog"
                aria-label={tr('panel.title')}
                ref={dialog}
                onClose={() => {
                    if (!dialog.current?.open) {
                        open(false);
                        setReview(undefined);
                    }
                }}
            >
                {opened && (
                    <>
                        <div className="panel-line">
                            <h2>{tr(review ? 'board.preview' : 'panel.title')}</h2>
                            <button type="button" onClick={() => dialog.current?.close()}>
                                {tr('chat.close')}
                            </button>
                        </div>
                        <div className="panel-body">
                            <div className="panel-line">
                                <b>{t.title}</b>
                                {!review && state}
                                <small>
                                    {tr('timeline.inProgress')}: {running.join(' · ') || '—'}
                                </small>
                            </div>
                            {active && <div className="panel-line">{controls}</div>}
                            {active && status?.admitted !== undefined && (
                                <small>
                                    {tr('panel.admitted', {
                                        n: status.admitted,
                                        total: active.batches.length || 1,
                                    })}
                                </small>
                            )}
                            {(failed || uncertain) && (
                                <div role="alert">
                                    <Hint tone="error">{tr('panel.failure')}</Hint>
                                    <button
                                        onClick={() => {
                                            setUncertain(false);
                                            void read();
                                        }}
                                    >
                                        {tr('files.refresh')}
                                    </button>
                                </div>
                            )}
                            {active || (decision && !review) ? <small>{tr('panel.stopHint')}</small> : null}
                            {active || review ? (
                                <Limits s={s} view={(active ?? review)!} reviewing={!!review} />
                            ) : (
                                status &&
                                !failed &&
                                !uncertain && <Settings {...props} status={status} busy={busy} send={send} />
                            )}
                            {review && !active && (
                                <>
                                    <small>{tr('panel.stopHint')}</small>
                                    {stale && (
                                        <Hint role="alert" tone="wait">
                                            {tr(
                                                Date.now() >= review.reviewBy
                                                    ? 'panel.expired'
                                                    : 'scope.invalid',
                                            )}
                                        </Hint>
                                    )}
                                    <div className="panel-line panel-confirm">
                                        <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => setReview(undefined)}
                                        >
                                            {tr('tray.cancel')}
                                        </button>
                                        {!stale && (
                                            <small>
                                                {tr('panel.reviewBy', { time: at(review.reviewBy) })}
                                            </small>
                                        )}
                                        <button
                                            type="button"
                                            className="primary"
                                            data-testid="authority-start"
                                            disabled={busy || failed || blocked || !!t.halted || stale}
                                            onClick={() =>
                                                send({
                                                    action: 'start',
                                                    task: t.id,
                                                    confirmed: true,
                                                    review: review.id,
                                                })
                                            }
                                        >
                                            {tr('panel.start')}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    </>
                )}
            </dialog>
        </section>
    );
}
