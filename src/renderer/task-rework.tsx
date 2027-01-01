import React, { useState } from 'react';
import { completionKind, current, status, statusLabel, type Task, type Assignment } from '../shared/tasks';
import {
    downstream,
    repairable,
    reworkRows,
    reworkVersion,
    settledBoard,
    stageRework,
} from '../shared/task-rework';
import { boardCapacity, flowRounds } from '../shared/task-flow';
import { useT } from './language';
import { Capacity, type TaskControls } from './task-draft';

export function originalThread(s: TaskControls['s'], t: Task, a?: Assignment) {
    const r = a && current(a);
    if (!r || !a) return;
    const thread = s.state.threads.find(
        x =>
            x.id === r.thread &&
            x.task === t.id &&
            x.project === t.project &&
            x.assignment === a.id &&
            !x.archivedAt,
    );
    if (thread) return { id: thread.id, turn: r.turns.at(-1) };
}

function toggle(ids: string[], id: string) {
    return ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
}

export function Rework({
    t,
    s,
    initial,
    files,
    blocked,
    open,
    stage,
    close,
}: Pick<TaskControls, 'open' | 's'> & {
    t: Task;
    initial?: string;
    files?: Record<string, boolean[]>;
    blocked?: string;
    stage: (command: ReturnType<typeof stageRework>) => void;
    close: () => void;
}) {
    const tr = useT(),
        lang = s.settings.language;
    const [version] = useState(() => reworkVersion(t));
    const [revision] = useState(t.planRevision ?? 0);
    const [fix, setFix] = useState(() =>
        t.assignments.filter(a => a.id === initial && repairable(a)).map(a => a.id),
    );
    const [recheck, setChecks] = useState<string[]>([]);
    const [reason, setReason] = useState('');
    const panel = React.useRef<HTMLElement>(null);
    React.useEffect(() => {
        panel.current?.focus({ preventScroll: true });
        panel.current?.scrollIntoView({ block: 'start' });
    }, []);
    const pick = { version, fix, recheck, reason };
    const affected = downstream(t, fix);
    const rows = reworkRows(t, pick, lang);
    const count = fix.length + recheck.length;
    const problem =
        blocked ||
        (version !== reworkVersion(t) || revision !== (t.planRevision ?? 0)
            ? 'cardPlan.stale'
            : !settledBoard(t)
              ? 'rework.wait'
              : !boardCapacity(t, count).fits
                ? 'engine.tooManyAssignments'
                : undefined);
    const single = fix.length === 1 ? t.assignments.find(a => a.id === fix[0]) : undefined;
    const thread = originalThread(s, t, single);
    const list = (a: Assignment, check = false) => {
        const completion = completionKind(a);
        const missing = a.deliverables.filter((_, i) => files?.[a.id]?.[i] === false);
        return (
            <label key={a.id}>
                <input
                    type="checkbox"
                    data-testid={(check ? 'recheck-' : 'fix-') + a.key}
                    disabled={!repairable(a)}
                    checked={(check ? recheck : fix).includes(a.id)}
                    onChange={() => {
                        if (check) setChecks(toggle(recheck, a.id));
                        else {
                            const next = toggle(fix, a.id);
                            const impacted = downstream(t, next);
                            setFix(next);
                            setChecks(recheck.filter(id => impacted.some(x => x.id === id)));
                        }
                    }}
                />
                <span>
                    {check && tr('rework.check') + ' · '}
                    <b>{a.key}</b> · {a.title}
                    <small>
                        {completion ? tr('review.' + completion) : statusLabel(lang, t, a)}
                        {completion && !repairable(a) && ' · ' + tr('rework.excluded')}
                        {status(t, a) === 'missing' && ' · ' + tr('task.continueWork')}
                        {!!missing.length &&
                            ' · ' + tr('task.missing') + ' ' + missing.join(tr('punct.list'))}
                    </small>
                </span>
            </label>
        );
    };
    return (
        <section
            ref={panel}
            tabIndex={-1}
            className="panel rework"
            data-testid="rework-panel"
            aria-label={tr('rework.title')}
        >
            <h3>
                {tr('rework.title')} · {fix.length}
            </h3>
            <p>{tr('rework.help')}</p>
            <div className="rework-grid">
                <div className="rework-list">
                    {flowRounds(t).map(g => (
                        <React.Fragment key={g.round}>
                            <b>{tr(g.inferred ? 'board.estimatedRound' : 'board.round', { n: g.round })}</b>
                            {g.assignments.map(a => list(a))}
                        </React.Fragment>
                    ))}
                </div>
                <div>
                    <h4>
                        {tr('rework.affected')} · {affected.length}
                    </h4>
                    {!!affected.length && (
                        <div className="rework-list">{affected.map(a => list(a, true))}</div>
                    )}
                    <label>
                        {tr('rework.reason')}
                        <textarea
                            rows={3}
                            maxLength={4000}
                            data-testid="rework-reason"
                            value={reason}
                            onChange={e => setReason(e.target.value)}
                        />
                    </label>
                </div>
            </div>
            {single && (
                <div className="actions">
                    {thread ? (
                        <button onClick={() => open(thread.id, thread.turn)}>
                            {tr('rework.talk')} · {single.key}
                        </button>
                    ) : (
                        <small>{tr('rework.noThread')}</small>
                    )}
                </div>
            )}
            {!!count && (
                <div aria-live="polite" data-testid="rework-preview">
                    <b>
                        {tr('board.preview')} · {count}
                    </b>
                    {rows?.map(({ source, row, check }) => {
                        const attempt = current(source)!;
                        return (
                            <div key={source.id}>
                                <strong>
                                    {tr(check ? 'rework.check' : 'rework.title')} · {source.key} → {row.key}
                                </strong>
                                {' · '}
                                {s.settings.islands.find(x => x.id === row.island)?.name ?? row.island}
                                {!!row.dependsOn.length &&
                                    ' · ' + tr('plan.waitingFor') + row.dependsOn.join(tr('punct.list'))}
                                <small>
                                    {[
                                        tr('rework.source'),
                                        source.round && tr('board.round', { n: source.round }),
                                        attempt.id,
                                        attempt.turns.at(-1),
                                        attempt.reviewVersion &&
                                            tr('review.version', { version: attempt.reviewVersion }),
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </small>
                                <small>
                                    {tr('task.writablePaths')}
                                    {tr('punct.colon')}
                                    {row.writeScope.join(tr('punct.list')) || tr('task.unrestricted')}
                                </small>
                            </div>
                        );
                    })}
                    <Capacity t={t} added={count} />
                </div>
            )}
            {problem && <p role="alert">{tr(problem)}</p>}
            <div className="actions">
                <button
                    className="primary"
                    data-testid="rework-stage"
                    disabled={!!problem || !rows || !reason.trim()}
                    onClick={() => stage(stageRework(t, pick))}
                >
                    {tr('rework.stage')}
                </button>
                <button onClick={close}>{tr('tray.cancel')}</button>
            </div>
        </section>
    );
}
