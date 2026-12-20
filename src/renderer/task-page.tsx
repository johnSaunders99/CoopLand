import {
    Hint,
    HintBox,
    StatusBadge,
    StatusDot,
    ModeTag,
    Icon,
    Count,
    accessMode,
    toneOfTask,
    toneOfAssignment,
    toneOfVerification,
    toneOfThread,
} from './status-badge';
import { ModelFields } from './model-fields';
import { date } from '../shared/i18n/format';
import { countText, effortLabel, tokens } from '../shared/i18n';
import { useT } from './language';
import { Tip } from './tip';
import { statusLabel } from '../shared/tasks';
import { tr, say, text as fieldText, type Msg } from '../shared/i18n';
import { Cap, Meter, permit } from './quota';
import { amount, groupedUsage } from '../shared/quota';
import { forecast, history, prediction, aggregate, costText } from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Island, Permission, Snapshot } from '../shared/types';
import { effectiveEffort, effortChoices, isAgy } from '../shared/agents';
import {
    allDone,
    assignmentRounds,
    batchAccess,
    cardWarnings,
    catalogIssue,
    planChoices,
    reported,
    done,
    fresh,
    status,
    terminal,
    current,
    signature,
    startedAssignments,
    validate,
    validationRows,
    warnings,
    covers,
    extraWarnings,
    planTurn,
    parsePlan,
    type PlanIssue,
    type Task,
    type Input,
    type Assignment,
    type Action,
    type Command,
} from '../shared/tasks';
import { workTime, addWork, plainLine } from '../shared/worktime';
import { duration } from '../shared/i18n/format';
import { actionable } from '../shared/flow';
import { Markdown } from './markdown';
import {
    assignmentUsage,
    tokenSum,
    combine,
    ledger,
    display,
    usdAmount,
    rate,
    fields,
    overview,
} from './ledger';
import { Timeline, color } from './timeline';
import './tasks.css';
import { ReceiptControls, ReceiptLabel, Reveal } from './flow';
import { stampLabel } from '../shared/stamp-label';
import { shownStatus, verifyState } from './verify';
import { WorktreeCard } from './worktree-card';
type Props = {
    s: Snapshot;
    open: (id: string, turn?: string) => void;
    act: (fn: () => Promise<any>) => Promise<void>;
};
export function NewTask({
    project,
    s,
    select,
    act,
}: {
    project: string;
    select: (id: string) => void;
} & Pick<Props, 's' | 'act'>) {
    const [title, T] = useState(''),
        [goal, G] = useState(''),
        [island, I] = useState(''),
        [access, A] = useState<Permission>('ask');
    const coordinator = s.settings.islands.find(i => i.id === island);
    return (
        <form
            className="taskpage"
            onSubmit={e => {
                e.preventDefault();
                void act(async () => {
                    const id = await window.coop.task({
                        op: 'create',
                        project,
                        title,
                        goal,
                        island: island || undefined,
                        ...(island ? { permission: access } : {}),
                    });
                    if (id) select(id);
                });
            }}
        >
            <small className="eyebrow">{tr('task.workspaceTaskBoard')}</small>
            <h1>{tr('task.createANewTask')}</h1>
            <p>{tr('task.defineTheGoalThenDecideWhatCan')}</p>
            <section className="panel editor">
                <label>
                    {tr('task.taskTitle')}
                    <input required maxLength={100} value={title} onChange={e => T(e.target.value)} />
                </label>
                <label>
                    {tr('task.taskGoal')}
                    <textarea required value={goal} onChange={e => G(e.target.value)} />
                </label>
                <label>
                    {tr('task.coordinatorIsland')}
                    <select
                        value={island}
                        onChange={e => {
                            I(e.target.value);
                            A('ask');
                        }}
                    >
                        <option value="">{tr('task.noCoordinator')}</option>
                        {s.settings.islands.map(i => (
                            <option key={i.id} value={i.id}>
                                {i.name}
                            </option>
                        ))}
                    </select>
                </label>
                {coordinator && (
                    <label>
                        {tr('task.coordinatorAccess')}
                        <AccessSelect
                            island={coordinator}
                            value={access}
                            onChange={A}
                            testid="coordinator-access-new"
                        />
                    </label>
                )}
                <button className="primary">{tr('task.createTask')}</button>
            </section>
        </form>
    );
}
// ACP islands cannot promise read-only; their full access is Turbo (CoopLand answers them).
function AccessSelect({
    island,
    value,
    onChange,
    testid,
}: {
    island?: Island;
    value: Permission;
    onChange: (p: Permission) => void;
    testid?: string;
}) {
    const { permissions } = planChoices(island);
    const labels: Record<string, string> = {
        read: tr('chat.readOnly'),
        ask: tr('chat.askEachTime'),
        full: tr(island?.provider === 'acp' ? 'models.turboOption' : 'chat.fullAccess'),
    };
    return (
        <select data-testid={testid} value={value} onChange={e => onChange(e.target.value as Permission)}>
            {!permissions.includes(value) && (
                <option value={value} disabled>
                    {labels[value] ?? value}
                </option>
            )}
            {permissions.map(p => (
                <option key={p} value={p}>
                    {labels[p]}
                </option>
            ))}
        </select>
    );
}
function BatchAccess({
    xs,
    set,
    islands,
    started,
    skip,
    draft,
}: {
    xs: Input[];
    set: (xs: Input[]) => void;
    islands: Island[];
    started: ReadonlyMap<string, Assignment>;
    skip: ReadonlySet<string>;
    draft: boolean;
}) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    // Show the last action only until the selection or draft changes. Saving never reapplies it.
    const [last, setLast] = useState<{
        rows: Input[];
        skip: ReadonlySet<string>;
        permission: 'ask' | 'full';
    }>();
    const ask = batchAccess(xs, islands, started, skip, 'ask'),
        turbo = batchAccess(xs, islands, started, skip, 'full');
    const apply = (permission: 'ask' | 'full') => {
        const { assignments, changed } = permission === 'ask' ? ask : turbo;
        if (!changed) return;
        setLast({ rows: assignments, skip, permission });
        set(assignments);
    };
    return (
        <div className="actions draft-batch">
            <label>
                {tr('task.batchAccess')}
                {tr('punct.colon')}
                <select
                    data-testid="batch-access"
                    value={last?.rows === xs && last.skip === skip ? last.permission : 'keep'}
                    disabled={!ask.changed && !turbo.changed}
                    onChange={e => {
                        if (e.target.value === 'full') dialog.current?.showModal();
                        else if (e.target.value === 'ask') apply('ask');
                        else setLast(undefined);
                    }}
                >
                    <option value="keep">{tr('task.batchKeep')}</option>
                    <option value="ask" disabled={!ask.changed}>
                        {tr('chat.askEachTime')}
                    </option>
                    <option value="full" disabled={!turbo.changed}>
                        {tr('models.turbo')}
                    </option>
                </select>
            </label>
            <Hint tone="soft" className="draft-pick-hint">
                {tr(draft ? 'task.batchHint' : 'task.batchEditHint')}
            </Hint>
            <dialog className="m4dialog" ref={dialog} aria-label={tr('task.batchAccess')}>
                <h2>{countText('task.batchConfirm', turbo.changed)}</h2>
                {turbo.acp > 0 && (
                    <p>
                        ACP{tr('punct.colon')}
                        <ModeTag mode="turbo" count={turbo.acp} />
                    </p>
                )}
                {turbo.changed > turbo.acp && (
                    <p>
                        Codex{tr('punct.list')}Claude{tr('punct.colon')}
                        <ModeTag mode="full" count={turbo.changed - turbo.acp} />
                    </p>
                )}
                <Hint className="turbo-warning" icon="bolt">
                    {tr('task.batchWarning')}
                </Hint>
                <div className="actions">
                    <button autoFocus onClick={() => dialog.current?.close()}>
                        {tr('tray.cancel')}
                    </button>
                    <button
                        className="primary"
                        disabled={!turbo.changed}
                        onClick={() => {
                            dialog.current?.close();
                            apply('full');
                        }}
                    >
                        {tr('task.confirm')}
                    </button>
                </div>
            </dialog>
        </div>
    );
}
function DraftErrors({ errors }: { errors?: Set<string> }) {
    return errors?.size ? (
        <Hint className="draft-errors" tone="error" role="alert" tabIndex={-1}>
            {[...errors].map(message => (
                <div key={message}>{message}</div>
            ))}
        </Hint>
    ) : null;
}
function Dependencies({
    a,
    xs,
    completed,
    change,
}: {
    a: Input;
    xs: Input[];
    completed: Set<string>;
    change: (deps: string[]) => void;
}) {
    const [show, setShow] = useState(false);
    const choices = new Set(xs.filter(x => x !== a).map(x => x.key));
    // A removed or renamed prerequisite still needs an accessible way to uncheck it.
    for (const key of a.dependsOn) choices.add(key);
    const finished = [...choices].filter(k => completed.has(k));
    const selected = finished.filter(k => a.dependsOn.includes(k));
    const checkbox = (key: string) => (
        <label className="inline" key={key}>
            <input
                type="checkbox"
                checked={a.dependsOn.includes(key)}
                onChange={e =>
                    change(e.target.checked ? [...a.dependsOn, key] : a.dependsOn.filter(d => d !== key))
                }
            />
            {key}
        </label>
    );
    return (
        <div className="draft-deps">
            {tr('task.dependencies')} {[...choices].filter(k => !completed.has(k)).map(checkbox)}
            {!!finished.length && (
                <details onToggle={e => setShow(e.currentTarget.open)}>
                    <summary title={selected.join(tr('punct.list'))}>
                        {tr('task.completedDependencies', { n: selected.length, total: finished.length })}
                    </summary>
                    {show && finished.map(checkbox)}
                </details>
            )}
        </div>
    );
}
// History is informational. No disabled form controls, model probes or batch checkboxes.
function StartedRow({ t, s, a }: { t: Task; s: Snapshot; a: Assignment }) {
    const island = s.settings.islands.find(i => i.id === a.island);
    const permission =
        a.permission === 'read'
            ? tr('chat.readOnly')
            : a.permission === 'ask'
              ? tr('chat.askEachTime')
              : tr(island?.provider === 'acp' ? 'models.turboOption' : 'chat.fullAccess');
    return (
        <details className="draft-started" data-key={a.key}>
            <summary>
                <b title={a.key}>{a.key}</b>
                <span title={a.title}>{a.title}</span>
                <StatusBadge
                    small
                    {...toneOfAssignment(status(t, a))}
                    label={statusLabel(s.settings.language, t, a)}
                />
            </summary>
            <div className="draft-record">
                <small>
                    {[
                        island?.name ?? a.island,
                        a.model || tr('chat.defaultModel'),
                        effortLabel(a.effort),
                        permission,
                        tr(a.gate === 'review' ? 'task.manualReview' : 'inbox.automatic'),
                        a.isolate && tr('worktree.isolate'),
                        a.budget && tokens(a.budget, amount(a.budget)),
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                </small>
                <b>{tr('task.brief')}</b>
                <p>{a.brief}</p>
                <b>{tr('task.writablePaths')}</b>
                <p>{a.writeScope.join('\n') || tr('task.unrestricted')}</p>
                {!!a.deliverables.length && (
                    <>
                        <b>{tr('task.deliverables')}</b>
                        <p>{a.deliverables.join('\n')}</p>
                    </>
                )}
                {!!a.dependsOn.length && (
                    <>
                        <b>{tr('task.dependencies')}</b>
                        <p>{a.dependsOn.join(tr('punct.list'))}</p>
                    </>
                )}
            </div>
        </details>
    );
}
export function AssignmentEditor({
    started,
    xs,
    set,
    t,
    s,
    skip,
    pick,
    issues,
}: {
    started: ReadonlyMap<string, Assignment>;
    xs: Input[];
    set: (x: Input[]) => void;
    t: Task;
    s: Snapshot;
    skip?: Set<string>;
    pick?: (key: string, on: boolean) => void;
    issues: Map<number, Set<string>>;
}) {
    const change = (i: number, p: Partial<Input>) => set(xs.map((a, j) => (i === j ? { ...a, ...p } : a)));
    // Active rounds have no dispatch checkboxes: their selection only scopes this edit.
    const [omit, setOmit] = useState(new Set<string>());
    const select =
        pick ??
        ((key: string, on: boolean) => {
            const next = new Set(omit);
            if (on) next.delete(key);
            else next.add(key);
            setOmit(next);
        });
    // Worktrees need a git repository with a commit; elsewhere the choice is not shown.
    const [git, setGit] = useState(false);
    useEffect(() => {
        let live = true;
        window.coop.worktree.available(t.project).then(
            v => {
                if (live) setGit(v);
            },
            () => {},
        );
        return () => {
            live = false;
        };
    }, [t.project]);
    // A newly typed duplicate key must remain editable. Refresh actual history from
    // the live task so peers that finish while this editor is open stop warning.
    const history = new Map<Assignment, number>();
    const live = xs.map((a, i) => {
        const old = started.get(a.key);
        if (!old || !('id' in a) || old.id !== a.id) return a;
        history.set(old, i);
        return old;
    });
    const editable = live.map((a, i) => ({ a, i })).filter(({ a }) => a !== started.get(a.key));
    const selected = skip ? live.filter(a => !skip.has(a.key)) : live;
    const completed = new Set([...started.values()].filter(done).map(a => a.key));
    return (
        <>
            {editable.length > 0 && !t.coordinator?.planning && (
                <BatchAccess
                    xs={xs}
                    set={set}
                    islands={s.settings.islands}
                    started={started}
                    skip={skip ?? omit}
                    draft={!!pick}
                />
            )}
            <div className="editcards">
                {editable.map(({ a, i }) => (
                    <fieldset className={'editor panel' + (skip?.has(a.key) ? ' skipped' : '')} key={i}>
                        <legend>
                            {(pick || (!started.has(a.key) && a.permission !== 'read')) && (
                                <label className="inline draft-pick">
                                    <input
                                        type="checkbox"
                                        aria-label={tr(pick ? 'board.includeKey' : 'task.batchPick', {
                                            key: a.key || String(i + 1),
                                        })}
                                        checked={!(skip ?? omit).has(a.key)}
                                        onChange={e => select(a.key, e.target.checked)}
                                    />
                                </label>
                            )}
                            {tr('task.assignmentLegend', { key: a.key || i + 1 })}
                        </legend>
                        <div className="draft-identity">
                            <label>
                                {tr('task.key')}
                                <input value={a.key} onChange={e => change(i, { key: e.target.value })} />
                            </label>
                            <label>
                                {tr('task.title')}
                                <input value={a.title} onChange={e => change(i, { title: e.target.value })} />
                            </label>
                        </div>
                        <div className="draft-config">
                            <label>
                                {tr('chat.island')}
                                <select
                                    value={a.island}
                                    onChange={e => {
                                        const target = s.settings.islands.find(j => j.id === e.target.value)!;
                                        const source = s.settings.islands.find(j => j.id === a.island);
                                        // An ACP Turbo grant is not native full access on another island.
                                        const reset =
                                            target.provider === 'acp' ||
                                            (a.permission === 'full' && source?.provider === 'acp');
                                        change(i, {
                                            island: target.id,
                                            effort: effortChoices(
                                                target,
                                                s.models[target.id],
                                                a.model,
                                            ).includes(a.effort)
                                                ? a.effort
                                                : '',
                                            permission: reset ? 'ask' : a.permission,
                                        });
                                    }}
                                >
                                    {s.settings.islands.map(is => (
                                        <option
                                            key={is.id}
                                            value={is.id}
                                            disabled={
                                                a.permission === 'read' &&
                                                !planChoices(is).permissions.includes('read')
                                            }
                                        >
                                            {is.name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {s.settings.islands.some(j => j.id === a.island) && (
                                <ModelFields
                                    labels
                                    s={s}
                                    island={s.settings.islands.find(j => j.id === a.island)!}
                                    model={a.model ?? ''}
                                    effort={a.effort}
                                    onChange={(model, effort) => change(i, { model, effort })}
                                />
                            )}
                            <Cap
                                label={tr('task.assignmentLimit')}
                                value={a.budget}
                                change={budget => change(i, { budget })}
                            />
                            <small>{forecast(s, a.island, assignmentEffort(s, a), 'assignment')}</small>
                            <label>
                                {tr('chat.permissions')}
                                <AccessSelect
                                    island={s.settings.islands.find(j => j.id === a.island)}
                                    value={a.permission}
                                    onChange={permission => change(i, { permission })}
                                />
                            </label>
                            <label>
                                {tr('task.reviewMethod')}
                                <select
                                    value={a.gate}
                                    onChange={e => change(i, { gate: e.target.value as Input['gate'] })}
                                >
                                    <option value="auto">{tr('inbox.automatic')}</option>
                                    <option value="review">{tr('task.manualReview')}</option>
                                </select>
                            </label>
                            {(git || a.isolate) && (
                                <Tip text={tr('worktree.isolateHint')}>
                                    <label className="inline wt-pick">
                                        <input
                                            type="checkbox"
                                            data-testid="isolate"
                                            aria-description={tr('worktree.isolateHint')}
                                            checked={!!a.isolate}
                                            onChange={e =>
                                                change(i, { isolate: e.target.checked || undefined })
                                            }
                                        />
                                        {tr('worktree.isolate')}
                                    </label>
                                </Tip>
                            )}
                        </div>
                        <label>
                            {tr('task.brief')}
                            <textarea value={a.brief} onChange={e => change(i, { brief: e.target.value })} />
                        </label>
                        <div className="draft-paths">
                            {(['writeScope', 'deliverables'] as const).map((k, j) => (
                                <label key={k}>
                                    {j
                                        ? tr('task.deliverablesOnePerLine')
                                        : tr('task.writablePathsOnePerLine')}
                                    <textarea
                                        value={a[k].join('\n')}
                                        onChange={e => change(i, { [k]: e.target.value.split('\n') })}
                                    />
                                </label>
                            ))}
                        </div>
                        <Dependencies
                            a={a}
                            xs={live}
                            completed={completed}
                            change={dependsOn => change(i, { dependsOn })}
                        />
                        <DraftErrors errors={issues.get(i)} />
                        {(skip?.has(a.key) ? extraWarnings(a) : warnings(selected, a, t, s.state.tasks)).map(
                            (m, n) => (
                                <Hint icon="caution" key={n}>
                                    {say(s.settings.language, m)}
                                </Hint>
                            ),
                        )}
                        <button onClick={() => set(xs.filter((_, j) => j !== i))}>
                            {tr('task.deleteAssignment')}
                        </button>
                    </fieldset>
                ))}
            </div>
            <button
                onClick={() => {
                    let i = 0,
                        k: string;
                    do {
                        k = i < 26 ? String.fromCharCode(65 + i) : 'A' + i;
                        i++;
                    } while (xs.some(x => x.key === k));
                    const island = s.settings.islands[0],
                        a = fresh(island.id, k);
                    if (!effortChoices(island, s.models[island.id]).includes(a.effort)) a.effort = '';
                    set([...xs, a]);
                }}
            >
                {tr('task.addAssignment')}
            </button>
            {!!history.size && (
                <section className="draft-history">
                    <h3>
                        {tr('task.startedAssignments')} · {history.size}
                    </h3>
                    {[...history].map(([a, i]) => (
                        <React.Fragment key={a.id}>
                            <StartedRow t={t} s={s} a={a} />
                            <DraftErrors errors={issues.get(i)} />
                        </React.Fragment>
                    ))}
                </section>
            )}
        </>
    );
}
function assignmentEffort(s: Snapshot, a: Input) {
    const i = s.settings.islands.find(i => i.id === a.island);
    return i ? effectiveEffort(i, s.models[i.id], a.model, a.effort) : a.effort;
}
const actionLabels = () => ({
    dispatch: tr('task.dispatch'),
    stop: tr('inbox.stop'),
    continue: tr('task.continueWork'),
    revise: tr('task.requestChanges'),
    redispatch: tr('task.redispatch'),
    pass: tr('task.approve'),
    override: tr('task.markAsDone'),
});
function Actions({
    a,
    t,
    run,
    open,
}: {
    a: Assignment;
    t: Task;
    run: (c: Command) => void;
    open: Props['open'];
}) {
    const [confirm, C] = useState<Action>(),
        [msg, M] = useState('');
    const st = status(t, a),
        r = current(a),
        options: Action[] =
            st === 'ready'
                ? ['dispatch']
                : st === 'running'
                  ? ['stop']
                  : st === 'review'
                    ? ['pass', 'revise']
                    : ['missing', 'failed', 'stopped'].includes(st)
                      ? // A failed worktree start never opened a conversation to continue.
                        r?.thread
                          ? ['continue', 'redispatch', 'override']
                          : ['redispatch', 'override']
                      : [];
    const go = (action: Action) => {
        run({ op: 'action', task: t.id, assignment: a.id, action, message: msg });
        C(undefined);
    };
    return (
        <div className="actions">
            {r?.thread && <button onClick={() => open(r.thread)}>{tr('inbox.openThread')}</button>}
            {options.map(k => (
                <button
                    key={k}
                    onClick={() => {
                        if (['override', 'continue', 'revise'].includes(k)) {
                            M(k === 'continue' ? tr('engine.pleaseContinueThisAssignment') : '');
                            C(k);
                        } else go(k);
                    }}
                >
                    {actionLabels()[k]}
                </button>
            ))}
            {confirm && (
                <div className="confirm">
                    {confirm === 'override' ? (
                        tr('task.startDependentAssignmentsEvenThoughConditionsAre')
                    ) : (
                        <textarea
                            aria-label={tr('task.additionalMessage')}
                            value={msg}
                            onChange={e => M(e.target.value)}
                        />
                    )}
                    <button disabled={confirm === 'revise' && !msg.trim()} onClick={() => go(confirm)}>
                        {tr('task.confirm')}
                        {actionLabels()[confirm]}
                    </button>
                    <button onClick={() => C(undefined)}>{tr('tray.cancel')}</button>
                </div>
            )}
        </div>
    );
}
const labels = () => [
    tr('usage.input'),
    tr('usage.cacheRead'),
    tr('usage.cacheWrite'),
    tr('usage.output'),
    tr('usage.reasoning'),
    tr('task.usdCliReported'),
];
export function UsageLines({ usage, now }: { usage: ReturnType<typeof assignmentUsage>; now: number }) {
    const { latest, total, missing, ledgers, estimatedInput } = usage,
        live = tokenSum(latest.live);
    const extra = [
        total.costUsd == null
            ? ''
            : usdAmount(total.costUsd, true, value1 => tr('usage.usValue1CliReported', { value1 })),
        latest.ctx,
        missing ? countText('count.excluded', missing) : '',
        estimatedInput ? tr('usage.estimatedInput', { n: display(estimatedInput) }) : '',
    ].filter(Boolean);
    return (
        <div className="usage-lines">
            <small>
                {tr('task.usageSummary', {
                    live: (live != null && latest.estimated ? '≈' : '') + display(live),
                    tokens: tokens(tokenSum(total), display(tokenSum(total))),
                    rate: display(ledgers.reduce((n, l) => n + rate(l, now), 0)),
                })}
            </small>
            {!!extra.length && <small>{extra.join(' · ')}</small>}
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
                        {labels().map(k => (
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
function Details({
    a,
    t,
    s,
    open,
    close,
}: {
    a: Assignment;
    t: Task;
    s: Snapshot;
    open: Props['open'];
    close: () => void;
}) {
    const [files, F] = useState<boolean[]>([]);
    const r = current(a);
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
    }, [a.id, r?.id, r?.status, t.id]);
    return (
        <section className="drawer panel" aria-label={tr('task.assignmentDetails')}>
            <button onClick={close}>{tr('task.closeDetails')}</button>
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
                                    stopped: tr('inbox.stopped'),
                                    failed: tr('inbox.failed'),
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
                        {r.thread && (
                            <button onClick={() => open(r.thread, r.startTurn)}>
                                {tr('inbox.openThread')}
                            </button>
                        )}
                    </div>
                );
            })}
        </section>
    );
}
import { threadWatch } from '../shared/watch';
import { RequestForm } from './inbox';
// A stored “folder not registered” error can predate a grant. Recompute it from the live
// project, but keep parser and filesystem errors that the renderer cannot reproduce.
function folderIssue(m: Msg): boolean {
    if (m.code === 'plan.useAProjectRelativePath') return true;
    const cause = m.args?.second;
    return m.code === 'message.concat' && typeof cause === 'object' && folderIssue(cause);
}

// Row IDs come from validation, never from splitting translated display text.
function draftIssues(live: PlanIssue[], stored: Task['draft'], s: Snapshot) {
    const lang = s.settings.language;
    const rows = new Map<number, Set<string>>();
    const add = (message: string, row = -1) => {
        if (!rows.has(row)) rows.set(row, new Set());
        rows.get(row)!.add(message);
    };
    for (const issue of live) add(say(lang, issue), issue.row);
    if (stored) {
        const known = new Set([...rows.values()].flatMap(row => [...row]));
        if (stored.problemsMsg) {
            for (const m of stored.problemsMsg) {
                if (folderIssue(m) || catalogIssue(m)) continue;
                const label = say(lang, m);
                if (!known.has(label)) add(label, m.row);
            }
        } else {
            for (const message of stored.problems ?? []) if (!known.has(message)) add(message);
        }
    }
    return rows;
}

// Both halves shrink with the available space. Keep the actual characters in
// document order for selection, and the untouched path for reveal and hover.
function PathLabel({ path }: { path: string }) {
    const chars = Array.from(path);
    const middle = Math.ceil(chars.length / 2);
    return (
        <code className="task-path" title={path}>
            <span>{chars.slice(0, middle).join('')}</span>
            <span>
                <bdi dir="ltr">{chars.slice(middle).join('')}</bdi>
            </span>
        </code>
    );
}

export function TaskPage({
    t,
    s,
    now,
    open,
    act,
    leave,
    answer,
}: Props & {
    t: Task;
    now: number;
    leave: () => void;
    answer: (id: string) => void;
}) {
    const tr = useT();
    const [xs, X] = useState<Input[]>(t.draft?.assignments || []),
        [edit, E] = useState(false),
        [detail, D] = useState(''),
        [del, Del] = useState(false);
    useEffect(() => {
        X(t.draft?.assignments || []);
    }, [t.draft?.raw, t.draftTurn]);
    const [dirty, Dirty] = useState(false);
    useEffect(() => Dirty(false), [t.draft?.raw, t.draftTurn]);
    // A plan the coordinator gave in its conversation after the first round: offered once, as the next round.
    const coordLog = t.coordinator?.thread ? s.logs[t.coordinator.thread] : undefined;
    const offered = React.useMemo(() => (coordLog ? planTurn(coordLog) : undefined), [coordLog]);
    const nextTurn =
        t.phase === 'active' && offered && offered.turn !== t.draftTurn && offered.turn !== t.nextFrom
            ? offered.turn
            : undefined;
    // The turn the round being edited came from; saving names it so the plan is not offered again.
    const [from, From] = useState<string>();
    const [nextProblems, NextProblems] = useState<string[]>([]);
    const openNext = () =>
        void act(async () => {
            const r = await window.coop.taskNextPlan(t.id);
            NextProblems(r.assignments.length ? [] : r.problems);
            if (!r.assignments.length) return;
            X([...t.assignments, ...r.assignments]);
            From(r.turn);
            E(true);
        });
    const project = s.state.projects.find(p => p.id === t.project),
        extra = project?.extra ?? [],
        started = startedAssignments(t);
    const cleaned = (edit || t.phase === 'draft' ? xs : []).map(a => ({
        ...a,
        writeScope: a.writeScope.filter(Boolean),
        deliverables: a.deliverables.filter(Boolean),
    }));
    const issues = draftIssues(
        validate(validationRows(cleaned, started), s.settings.islands, extra, undefined, s.models),
        t.phase === 'draft' && (!dirty || !xs.length) ? t.draft : undefined,
        s,
    );
    const run = (c: Command) =>
        void act(async () => {
            if (c.op === 'action' && ['dispatch', 'continue', 'revise', 'redispatch'].includes(c.action)) {
                const a = t.assignments.find(a => a.id === c.assignment)!;
                if (!(await permit(s, a.island, assignmentEffort(s, a), 'assignment'))) return;
            }
            return window.coop.task(c);
        });
    const rows = history(s),
        pending = (t.phase === 'draft' ? xs : t.assignments.filter(a => !done(a))).map(a =>
            prediction(rows, a.island, assignmentEffort(s, a), 'assignment'),
        ),
        sum = pending.reduce((n, x) => n + (x?.median ?? 0), 0);
    const prefs = (p: Partial<Task> & { coordinatorPermission?: Permission }) =>
        run({
            op: 'settings',
            task: t.id,
            title: t.title,
            autoDispatch: t.autoDispatch,
            reportToCoordinator: t.reportToCoordinator,
            maxParallel: t.maxParallel,
            ...p,
        } as Command);
    const isDraft = t.phase === 'draft',
        canDelete = isDraft || t.assignments.every(a => terminal(status(t, a)));
    const ended = t.assignments.length > 0 && t.assignments.every(a => terminal(status(t, a))),
        summarizing = !!t.coordinator?.thread && ledger(s.logs[t.coordinator.thread]).busy;
    // Ended but not all done: a stopped, failed or incomplete assignment waits for your choice instead of an automatic summary.
    const unsummarized =
        !isDraft &&
        !t.halted &&
        ended &&
        !allDone(t) &&
        t.reportToCoordinator &&
        !!t.coordinator?.thread &&
        !summarizing &&
        !reported(t);
    const stuck = t.assignments
        .filter(a => status(t, a) !== 'done')
        .map(a => a.key)
        .join(tr('punct.list'));
    const unhalt = () =>
        void act(async () => {
            for (const island of new Set(
                t.assignments.filter(a => t.halted?.stopped.includes(a.id)).map(a => a.island),
            )) {
                const a = t.assignments.find(x => x.island === island)!;
                if (!(await permit(s, island, assignmentEffort(s, a), 'assignment'))) return;
            }
            await window.coop.task({ op: 'unhalt', task: t.id });
        });
    const save = async (approve = false) => {
        await window.coop.task({
            op: isDraft ? 'draft' : 'edit',
            task: t.id,
            assignments: approve && isDraft ? chosen : cleaned,
            ...(isDraft && !approve
                ? { excluded: [...skip].filter(k => cleaned.some(a => a.key === k)) }
                : {}),
            ...(!isDraft && from ? { from } : {}),
        });
        Dirty(false);
        if (approve) await window.coop.task({ op: 'approve', task: t.id });
        E(false);
        From(undefined);
    };

    const lang = s.settings.language;
    const coordIsland = s.settings.islands.find(i => i.id === t.coordinator?.island),
        coordName = coordIsland?.name ?? '';
    // Draft: assignments you unchecked are left out when you approve. Checking one also checks what it depends on;
    // unchecking one also unchecks what depends on it, so the approved set never waits on a missing key.
    const [skip, Skip] = useState<Set<string>>(() => new Set(t.draftExcluded));
    useEffect(() => Skip(new Set(t.draftExcluded)), [t.draft?.raw, t.draftTurn]);
    const [opening, setOpening] = useState<string>();
    useEffect(() => {
        if (opening && t.coordinator?.thread === opening && s.state.threads.some(th => th.id === opening)) {
            setOpening(undefined);
            open(opening);
        }
    }, [opening, t.coordinator?.thread, s.state.threads, open]);
    const draftAction = (op: 'discuss' | 'plan' | 'repair') =>
        void act(async () => {
            if (op === 'discuss' && t.coordinator?.planning && t.coordinator.thread) {
                open(t.coordinator.thread);
                return;
            }
            if (dirty || skip.size || t.draftExcluded?.length) await save();
            const id = await window.coop.task({ op, task: t.id });
            if (op === 'discuss' && id) setOpening(id);
        });
    const offer = isDraft ? t.draftOffer : undefined;
    const preview = React.useMemo(
        () => (offer ? parsePlan(offer.raw, s.settings.islands, extra, undefined, s.models) : undefined),
        [offer?.raw, s.settings.islands, project?.extra, s.models],
    );
    const pick = (key: string, on: boolean) => {
        const next = new Set(skip),
            seen = new Set<string>();
        const walk = (k: string) => {
            if (seen.has(k)) return;
            seen.add(k);
            if (on) {
                next.delete(k);
                xs.find(x => x.key === k)?.dependsOn.forEach(walk);
            } else {
                next.add(k);
                xs.filter(x => x.dependsOn.includes(k)).forEach(x => walk(x.key));
            }
        };
        walk(key);
        Skip(next);
    };
    const chosen = cleaned.filter(a => !skip.has(a.key));
    const requestsOf = (a: Assignment) => {
        const r = current(a);
        return r
            ? s.inbox.filter(
                  i =>
                      i.state === 'open' &&
                      i.thread === r.thread &&
                      ['approval', 'question'].includes(i.kind),
              )
            : [];
    };
    const works = new Map(
        t.assignments.map(a => [
            a.id,
            addWork(a.attempts.map(r => workTime(s.logs[r.thread], r.turns, now))),
        ]),
    );
    const coordWork = t.coordinator?.thread
        ? workTime(s.logs[t.coordinator.thread], undefined, now)
        : undefined;
    const total = addWork([...works.values(), ...(coordWork ? [coordWork] : [])]);
    const doneCount = t.assignments.filter(a => status(t, a) === 'done').length;
    const needsYou = t.assignments.filter(a => {
        const st = status(t, a);
        return (
            requestsOf(a).length > 0 ||
            ['review', 'missing', 'failed'].includes(st) ||
            (st === 'stopped' && !t.halted)
        );
    });
    const column = (a: Assignment) => {
        const st = status(t, a);
        return needsYou.includes(a)
            ? 2
            : terminal(st)
              ? 3
              : st === 'running' || st === 'paused' || st === 'verifying'
                ? 1
                : 0;
    };
    // Snapshots recreate arrays. Invalidate on path changes, not on every tick, and don't show
    // the previous folder's result while waiting for the new file checks.
    const fileScope = JSON.stringify([project?.path, extra, t.assignments.map(a => a.deliverables)]);
    const [have, Have] = useState<{ scope: string; files: Record<string, boolean[]> }>();
    const sig = signature(t);
    useEffect(() => {
        let alive = true;
        if (!isDraft)
            void Promise.all(
                t.assignments
                    .filter(a => a.deliverables.length)
                    .map(a =>
                        window.coop
                            .files(t.id, a.id)
                            .then(v => [a.id, v] as const)
                            .catch(() => [a.id, [] as boolean[]] as const),
                    ),
            ).then(v => {
                if (alive) Have({ scope: fileScope, files: Object.fromEntries(v) });
            });
        return () => {
            alive = false;
        };
    }, [t.id, sig, isDraft, fileScope]);
    const rounds = assignmentRounds(t)
        .map(({ round, assignments }) => ({
            round,
            estimated: assignments.some(a => a.round == null),
            files: assignments.flatMap(a =>
                a.deliverables.map((p, i) => ({
                    a,
                    p,
                    i,
                    ok: have?.scope === fileScope ? have.files[a.id]?.[i] : undefined,
                    thread: current(a)?.thread ?? t.coordinator?.thread,
                })),
            ),
        }))
        .filter(group => group.files.length);
    const delivs = rounds.flatMap(group => group.files);
    const summary =
        t.coordinator?.thread && t.reportTurn
            ? s.logs[t.coordinator.thread]
                  ?.filter(
                      e =>
                          e.turnId === t.reportTurn &&
                          e.kind === 'message.done' &&
                          e.data?.role !== 'user' &&
                          e.data?.text,
                  )
                  .at(-1)
            : undefined;
    const receipt = s.state.receipts?.filter(r => r.kind === 'report' && r.task === t.id).at(-1);
    const when = (ms: number) =>
        date(lang, ms, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const start = total.start ?? t.approvedAt ?? t.createdAt,
        quiet = ended && !summarizing && !t.halted;
    const phase = t.halted
        ? tr('inbox.stopped')
        : summarizing
          ? tr('board.summarizing')
          : !ended
            ? tr('engine.running')
            : reported(t)
              ? tr('board.summarized')
              : allDone(t)
                ? tr('board.allDone')
                : tr('board.decide');
    const taskStatus = toneOfTask({
        halted: !!t.halted,
        summarizing,
        ended,
        reported: reported(t),
        waiting: !!needsYou.length || (ended && !allDone(t)),
    });
    const all = overview(t, s).at(-1)!,
        used = tokenSum(all.counts),
        taskCost = costText(aggregate(rows.filter(r => r.task === t.id)));
    const settingsLine = [
        coordName && tr('board.coordinatorIs', { island: coordName }),
        t.autoDispatch && tr('task.autoDispatch'),
        t.reportToCoordinator && t.coordinator && tr('task.sendToCoordinatorForSummary'),
        tr('board.parallel', { n: t.maxParallel }),
        t.budget ? tr('board.limit', { tokens: tokens(t.budget, amount(t.budget)) }) : tr('board.noLimit'),
    ]
        .filter(Boolean)
        .join(' · ');
    const prefsRow = (
        <div className="taskprefs">
            <label>
                {tr('task.taskLimit')}
                <input
                    type="number"
                    min="1000"
                    max="100000000"
                    placeholder={tr('chat.noLimit')}
                    defaultValue={t.budget ?? ''}
                    onBlur={e => {
                        const cap = e.target.value ? +e.target.value : null;
                        if (cap !== t.budget) run({ op: 'budget', task: t.id, cap });
                    }}
                />
            </label>
            <small>
                {pending.some(p => !p)
                    ? tr('task.notEnoughHistoryYet')
                    : tr('task.remainingEstimate', { tokens: tokens(sum, amount(sum)) })}
                {t.budget && sum > t.budget ? tr('task.estimateExceedsTaskLimit') : ''}
            </small>
            <span>
                {tr('task.coordinator')}
                {coordName || tr('task.none')}
            </span>
            {t.coordinator && coordIsland && (
                <label>
                    {tr('task.coordinatorAccess')}{' '}
                    <AccessSelect
                        island={coordIsland}
                        value={t.coordinator.options.permission}
                        onChange={p => prefs({ coordinatorPermission: p })}
                        testid="coordinator-access"
                    />
                </label>
            )}
            {(['autoDispatch', 'reportToCoordinator'] as const).map((k, i) => (
                <label key={k}>
                    <input type="checkbox" checked={t[k]} onChange={e => prefs({ [k]: e.target.checked })} />
                    {[tr('task.autoDispatch'), tr('task.sendToCoordinatorForSummary')][i]}
                </label>
            ))}
            <label>
                {tr('task.parallelAssignmentLimit')}{' '}
                <input
                    type="number"
                    min="1"
                    max="128"
                    defaultValue={t.maxParallel}
                    onBlur={e => {
                        if (+e.target.value !== t.maxParallel) prefs({ maxParallel: +e.target.value });
                    }}
                />
            </label>
        </div>
    );
    const card = (a: Assignment, row: boolean) => {
        const st = status(t, a),
            effort = assignmentEffort(s, a),
            r = current(a),
            usage = assignmentUsage(a, s),
            { ledgers: ls, latest: l } = usage,
            w = works.get(a.id)!;
        const island = s.settings.islands.find(i => i.id === a.island);
        const group =
            island && isAgy(island)
                ? groupedUsage(
                      s.quota?.[a.island],
                      a.model || island.model || s.models[a.island]?.find(m => m.default)?.model || '',
                  )
                : undefined;
        const held = group?.blocked ?? s.quotaHolds?.includes(a.island);
        const override =
            st !== 'ready'
                ? undefined
                : s.settings.budgetAction === 'stop' && t.budget && (used ?? 0) > t.budget
                  ? 'budget'
                  : held
                    ? 'quota'
                    : undefined;
        const mode = accessMode(island?.provider, a);
        const th = s.state.threads.find(x => x.id === r?.thread),
            watch = th ? threadWatch(s, th, now) : undefined;
        const requests = requestsOf(a);
        const live = st === 'running' && watch && toneOfThread(watch);
        const waiting = requests.length
            ? toneOfThread({ state: requests[0].kind })
            : live && live.tone === 'wait'
              ? live
              : undefined;
        const root = project!.path.replace(/\\/g, '/').replace(/\/$/, '') + '/';
        const outside = new Set(
            ls
                .flatMap(l => [...l.writes])
                .map(p => {
                    p = p.replace(/\\/g, '/');
                    return p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length) : p;
                })
                .filter(p => a.writeScope.length && !a.writeScope.some(x => covers(x, p))),
        );
        // A project without Git has no version to show; that note waits in the fold instead of on every card.
        const quietStamp = !!r?.stamp && 'error' in r.stamp && r.stamp.error === 'notRepo';
        const reply = terminal(st) || st === 'review' ? plainLine(w.reply) : '';
        const time = w.turns
            ? [
                  tr('board.work', { time: duration(lang, w.work) }),
                  w.turns > 1 ? tr('board.turns', { n: w.turns }) : '',
                  w.approvals ? tr('board.waited', { time: duration(lang, w.wait), n: w.approvals }) : '',
              ]
                  .filter(Boolean)
                  .join(' · ')
            : '';
        return (
            <article
                className={'workcard' + (row ? ' workrow' : '') + (requests.length ? ' asking' : '')}
                data-key={a.key}
                key={a.id}
                style={!row && column(a) === 1 ? { borderTop: '4px solid ' + color(s, a.island) } : {}}
                onClick={e => {
                    if (
                        r?.thread &&
                        !(e.target as HTMLElement).closest(
                            'button,input,textarea,select,label,summary,details,form,.confirm',
                        )
                    )
                        open(r.thread);
                }}
            >
                <div className="workhead">
                    <span className="keychip">{a.key}</span>
                    <small>{[island?.name, effortLabel(effort)].filter(Boolean).join(' · ')}</small>
                    <StatusBadge
                        {...(waiting ?? toneOfAssignment(st, override))}
                        small
                        className="work-status"
                        label={
                            waiting
                                ? tr('inbox.needsAttention')
                                : override === 'budget'
                                  ? tr('task.budgetExhausted')
                                  : override === 'quota'
                                    ? tr('task.waitingForQuotaReset')
                                    : statusLabel(lang, t, a)
                        }
                    />
                </div>
                {mode && <ModeTag mode={mode} />}
                <h3>{a.title}</h3>
                {r?.stamp && !quietStamp && (
                    <small className="version-stamp" title={tr('flow.scope')}>
                        {stampLabel(lang, r.stamp)}
                    </small>
                )}
                {st === 'running' && <p className="work-live">{watch?.label ?? l.activity}</p>}
                {reply && <p className="work-reply">{reply}</p>}
                {!row && st === 'done' && a.deliverables.length > 0 && (
                    <div className="pills">
                        {a.deliverables.slice(0, 3).map((p, i) => (
                            <span className="pill" key={i} title={p}>
                                {p.split(/[\\/]/).slice(-2).join('/')}
                            </span>
                        ))}
                        {a.deliverables.length > 3 && (
                            <span className="pill-more">+{a.deliverables.length - 3}</span>
                        )}
                    </div>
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
                {r?.verify && (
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
                {r?.error && <Hint tone="error">{fieldText(lang, r, 'error')}</Hint>}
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
                <Actions a={a} t={t} run={run} open={open} />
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
                    <button onClick={() => D(a.id)}>{tr('board.details')}</button>
                </details>
            </article>
        );
    };
    const cols: [number, string][] = [
        [0, tr('board.queue')],
        [1, tr('engine.running')],
        ...(needsYou.length ? [[2, tr('inbox.needsAttention')] as [number, string]] : []),
        [3, tr('board.ended')],
    ];

    return (
        <div className="taskpage">
            <small className="eyebrow">
                {tr('task.taskBoard')} {isDraft ? tr('task.planning') : tr('task.executionHistory')}
            </small>
            <div className="taskhead">
                <h1>
                    <input
                        aria-label={tr('task.taskTitle')}
                        key={t.title}
                        defaultValue={t.title}
                        onBlur={e => {
                            if (e.target.value !== t.title) prefs({ title: e.target.value });
                        }}
                    />
                </h1>
                {!isDraft && !t.halted && (!ended || summarizing) && (
                    <Tip text={tr('task.stopTaskHint')}>
                        <button data-testid="halt-task" onClick={() => run({ op: 'halt', task: t.id })}>
                            {tr('task.stopTask')}
                        </button>
                    </Tip>
                )}
            </div>
            <p className="taskgoal">{t.goal}</p>
            {!isDraft && (
                <div className="taskline" data-testid="taskline">
                    <StatusDot {...taskStatus} />
                    <b>
                        {tr('board.doneOf', { done: doneCount, total: t.assignments.length })} · {phase}
                    </b>
                    <span>
                        {quiet && total.end
                            ? tr('board.span', { from: when(start), to: when(total.end) })
                            : tr('board.since', { from: when(start), time: duration(lang, now - start) })}
                    </span>
                    {total.turns > 0 && (
                        <span>{tr('board.actualWork', { time: duration(lang, total.work) })}</span>
                    )}
                    {total.approvals > 0 && (
                        <span className="muted">
                            {tr('board.approvalWait', {
                                time: duration(lang, total.wait),
                                n: total.approvals,
                            })}
                        </span>
                    )}
                    {!ended && needsYou.length > 0 && (
                        <StatusBadge
                            tone="wait"
                            className="waitnote"
                            label={tr('board.needsYou', { n: needsYou.length })}
                        />
                    )}
                    {!ended && delivs.length > 0 && (
                        <span className="muted">
                            {tr('board.deliveredOf', {
                                done: delivs.filter(d => d.ok).length,
                                total: delivs.length,
                            })}
                        </span>
                    )}
                </div>
            )}
            {receipt && actionable(receipt) && (
                <ReceiptControls value={receipt} island={coordName} act={act} />
            )}
            {!isDraft && t.halted && (
                <HintBox className="taskstate halted" tone="hold" role="status" data-testid="halted-task">
                    <StatusBadge tone="hold" label={tr('inbox.stopped')} />
                    <span>{tr('task.haltedNote')}</span>
                    <button className="primary" onClick={unhalt}>
                        {tr('task.resumeTask')}
                    </button>
                </HintBox>
            )}
            {unsummarized && (
                <HintBox className="taskstate" tone="wait" role="status" data-testid="unsummarized-task">
                    <StatusBadge tone="wait" label={tr('board.decide')} />
                    <span>{tr('task.notSummarizedYet', { keys: stuck })}</span>
                    <button onClick={() => run({ op: 'report', task: t.id })}>
                        {tr('task.summarizeWhatIsThere')}
                    </button>
                </HintBox>
            )}
            {(isDraft || edit) && prefsRow}
            {isDraft || edit ? (
                <>
                    <h2>
                        {isDraft
                            ? tr('task.assignmentDraft')
                            : from
                              ? tr('task.nextRoundTitle')
                              : tr('task.editAssignments')}
                    </h2>
                    {from && (
                        <Hint tone="soft" className="draft-pick-hint" data-testid="next-round-hint">
                            {tr('task.nextRoundHint')}
                        </Hint>
                    )}
                    {isDraft && t.coordinator && (
                        <div className="actions">
                            <button disabled={!!opening} onClick={() => draftAction('discuss')}>
                                {tr('task.discuss')}
                            </button>
                            <button
                                disabled={summarizing || t.coordinator.planning}
                                onClick={() => draftAction('plan')}
                            >
                                {t.coordinator.planning
                                    ? tr('task.coordinatorPlanning')
                                    : t.coordinator.thread
                                      ? tr('task.replan')
                                      : tr('task.askCoordinatorToPlan')}
                            </button>
                            {t.coordinator.thread && (
                                <button
                                    disabled={summarizing || t.coordinator.planning}
                                    onClick={() => draftAction('repair')}
                                >
                                    {tr('task.askCoordinatorToRevise')}
                                </button>
                            )}
                        </div>
                    )}
                    {offer && (
                        <section className="panel" data-testid="draft-offer">
                            <p>{tr('task.reviewDraft')}</p>
                            {preview?.assignments.map((a, index) => (
                                <p key={index}>
                                    <b>
                                        {a.key} · {a.title}
                                    </b>
                                    <br />
                                    {a.brief}
                                </p>
                            ))}
                            {!!preview?.problems.length && (
                                <DraftErrors errors={new Set(preview.problems.map(p => say(lang, p)))} />
                            )}
                            <details>
                                <summary>{tr('task.coordinatorResponse')}</summary>
                                <pre>{offer.raw}</pre>
                            </details>
                            <div className="actions">
                                <button
                                    disabled={summarizing}
                                    onClick={() => run({ op: 'keepDraft', task: t.id, turn: offer.turn })}
                                >
                                    {tr('task.keepDraft')}
                                </button>
                                <button
                                    disabled={summarizing || !preview?.assignments.length}
                                    onClick={() => run({ op: 'replaceDraft', task: t.id, turn: offer.turn })}
                                >
                                    {tr('task.replaceDraft')}
                                </button>
                            </div>
                        </section>
                    )}
                    {t.draft?.raw !== undefined && (
                        <details>
                            <summary>{tr('task.coordinatorResponse')}</summary>
                            <pre>{t.draft.raw}</pre>
                        </details>
                    )}
                    {isDraft && (
                        <Hint tone="soft" className="draft-pick-hint" data-testid="split-cost">
                            {tr('board.splitCost')}
                            {xs.length > 1 ? ' ' + tr('board.includeHint') : ''}
                        </Hint>
                    )}
                    {!(isDraft && t.coordinator?.planning) && (
                        <AssignmentEditor
                            started={started}
                            issues={issues}
                            xs={xs}
                            set={v => {
                                Dirty(true);
                                X(v);
                            }}
                            t={t}
                            s={s}
                            skip={isDraft ? skip : undefined}
                            pick={isDraft ? pick : undefined}
                        />
                    )}
                    <DraftErrors errors={issues.get(-1)} />
                    <div className="actions">
                        <button
                            className={from ? 'primary' : undefined}
                            disabled={t.coordinator?.planning || (!isDraft && !!issues.size)}
                            onClick={() => act(() => save())}
                        >
                            {from
                                ? tr('task.approveAndDispatch')
                                : tr('chat.save') + (isDraft ? tr('task.draft') : tr('task.changes'))}
                        </button>
                        {isDraft ? (
                            <button
                                className="primary"
                                disabled={
                                    !chosen.length ||
                                    !!issues.size ||
                                    t.coordinator?.planning ||
                                    summarizing ||
                                    !!offer
                                }
                                onClick={() => act(() => save(true))}
                            >
                                {tr('task.approveAndDispatch')}
                                {skip.size
                                    ? ' · ' + tr('board.countOf', { n: chosen.length, total: xs.length })
                                    : ''}
                            </button>
                        ) : (
                            <button
                                onClick={() => {
                                    E(false);
                                    From(undefined);
                                }}
                            >
                                {tr('tray.cancel')}
                            </button>
                        )}
                        {!!issues.size && (
                            <button
                                className="jump-error"
                                onClick={e => {
                                    const first = e.currentTarget
                                        .closest('.taskpage')
                                        ?.querySelector<HTMLElement>('.draft-errors');
                                    first?.focus({ preventScroll: true });
                                    first?.scrollIntoView({ block: 'center' });
                                }}
                            >
                                {tr('task.jumpToError')}
                            </button>
                        )}
                    </div>
                </>
            ) : (
                <>
                    {(t.coordinator || delivs.length > 0) && (
                        <div className="taskresult">
                            {t.coordinator && (
                                <section className="panel tasksummary" data-testid="tasksummary">
                                    <h3>
                                        {tr('board.summaryTitle')}{' '}
                                        <small>
                                            {coordName}
                                            {receipt && !actionable(receipt) && (
                                                <>
                                                    {' '}
                                                    · {tr('board.report')} <ReceiptLabel value={receipt} />
                                                </>
                                            )}
                                        </small>
                                    </h3>
                                    {summary ? (
                                        <Markdown
                                            className="summary-preview"
                                            text={String(summary.data.text)}
                                        />
                                    ) : (
                                        <p className="muted">
                                            {summarizing
                                                ? tr('board.coordinatorBusy', { island: coordName })
                                                : t.reportToCoordinator
                                                  ? tr('board.coordinatorWaits', { island: coordName })
                                                  : tr('board.noSummary')}
                                        </p>
                                    )}
                                    {t.coordinator.thread && (
                                        <div className="actions">
                                            {summary && (
                                                <button
                                                    className="primary"
                                                    onClick={() => open(t.coordinator!.thread!, t.reportTurn)}
                                                >
                                                    {tr('board.readAll')}
                                                </button>
                                            )}
                                            <button onClick={() => open(t.coordinator!.thread!)}>
                                                {tr('board.keepTalking')}
                                            </button>
                                            {ended && !summarizing && (
                                                <button onClick={() => run({ op: 'report', task: t.id })}>
                                                    {tr('task.sendToCoordinatorForSummary')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </section>
                            )}
                            {delivs.length > 0 && (
                                <section className="panel taskfiles">
                                    <h3>
                                        {tr('board.deliverables')} <small>{tr('board.revealHint')}</small>
                                    </h3>
                                    <div className="file-rounds">
                                        {rounds.map(({ round, estimated, files }, index) => (
                                            <details key={round} open={index === 0} data-round={round}>
                                                <summary>
                                                    {tr(estimated ? 'board.estimatedRound' : 'board.round', {
                                                        n: round,
                                                    })}
                                                    <small>{files.length}</small>
                                                </summary>
                                                <ul>
                                                    {files.map(d => (
                                                        <li
                                                            key={d.a.id + ':' + d.i + ':' + d.p}
                                                            className={d.ok ? '' : 'todo'}
                                                        >
                                                            <PathLabel path={d.p} />
                                                            <span className="keychip" title={d.a.key}>
                                                                {d.a.key}
                                                            </span>
                                                            {d.ok ? (
                                                                d.thread && (
                                                                    <Reveal thread={d.thread} path={d.p} />
                                                                )
                                                            ) : (
                                                                <small>
                                                                    {d.ok === false ? tr('board.notYet') : ''}
                                                                </small>
                                                            )}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </details>
                                        ))}
                                    </div>
                                </section>
                            )}
                        </div>
                    )}
                    {nextTurn && (
                        <HintBox
                            className="panel next-plan"
                            tone="wait"
                            role="status"
                            data-testid="next-plan"
                        >
                            <StatusBadge tone="wait" label={tr('board.decide')} />
                            <p>{tr('task.nextPlanFound')}</p>
                            {nextProblems.map(m => (
                                <Hint tone="error" role="alert" key={m}>
                                    {m}
                                </Hint>
                            ))}
                            <div className="actions">
                                <button className="primary" onClick={openNext}>
                                    {tr('task.nextPlanOpen')}
                                </button>
                                <button onClick={() => run({ op: 'skipPlan', task: t.id, turn: nextTurn })}>
                                    {tr('task.nextPlanSkip')}
                                </button>
                            </div>
                        </HintBox>
                    )}
                    <div className="heading">
                        <h2>
                            {tr('board.assignments')} <small>{tr('board.openHint')}</small>
                        </h2>
                        <button
                            onClick={() => {
                                X(t.assignments);
                                E(true);
                            }}
                        >
                            {tr('task.editAssignments')}
                        </button>
                    </div>
                    {ended ? (
                        <div className="worklist">{t.assignments.map(a => card(a, true))}</div>
                    ) : (
                        <div className="board" style={{ '--cols': cols.length } as React.CSSProperties}>
                            {cols.map(([j, label]) => {
                                const xs = t.assignments.filter(a => column(a) === j);
                                return (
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
                                );
                            })}
                        </div>
                    )}
                    <div className="taskmore">
                        <details>
                            <summary>
                                <b>{tr('board.usage')}</b>
                                <span>
                                    {tr('board.usageLine', { tokens: tokens(used, display(used)) })}
                                    {all.estimatedInput
                                        ? ' · ' +
                                          tr('usage.estimatedInput', { n: display(all.estimatedInput) })
                                        : ''}
                                    {taskCost && ' · ' + taskCost}
                                </span>
                            </summary>
                            <section className="panel">
                                <h3>{tr('task.taskOverview')}</h3>
                                <Meter cap={t.budget} used={used} />
                                <div className="table-scroll">
                                    <table>
                                        <thead>
                                            <tr>
                                                {[
                                                    tr('chat.island'),
                                                    ...labels(),
                                                    tr('relay.notReported'),
                                                ].map(k => (
                                                    <th key={k}>{k}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {overview(t, s).map((r, i) => (
                                                <tr key={i}>
                                                    <th scope="row">{r.name}</th>
                                                    {fields.map(k => (
                                                        <td key={k}>
                                                            {display(r.counts[k], k === 'costUsd' && 'total')}
                                                        </td>
                                                    ))}
                                                    <td>
                                                        {r.missing}
                                                        {r.estimatedInput
                                                            ? ' · ' +
                                                              tr('usage.estimatedInput', {
                                                                  n: display(r.estimatedInput),
                                                              })
                                                            : ''}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </section>
                        </details>
                        <details>
                            <summary>
                                <b>{tr('board.timeline')}</b>
                                <span>{tr('board.timelineHint')}</span>
                            </summary>
                            <Timeline t={t} s={s} now={now} open={open} />
                        </details>
                        <details>
                            <summary>
                                <b>{tr('board.settings')}</b>
                                <span>{settingsLine}</span>
                            </summary>
                            {prefsRow}
                            <small>{tr('task.writablePathsAreAdvisoryOnlyFileEdit')}</small>
                        </details>
                    </div>
                </>
            )}
            {t.reportError && <p role="alert">{fieldText(lang, t, 'reportError')}</p>}
            {canDelete && <button onClick={() => Del(true)}>{tr('task.deleteTask')}</button>}
            {del && (
                <div>
                    {tr('task.removeThisTaskButKeepItsThreads')}
                    <button
                        onClick={() =>
                            act(async () => {
                                await window.coop.task({ op: 'delete', task: t.id });
                                leave();
                            })
                        }
                    >
                        {tr('task.confirmDeletion')}
                    </button>
                    <button onClick={() => Del(false)}>{tr('tray.cancel')}</button>
                </div>
            )}
            {detail && t.assignments.some(a => a.id === detail) && (
                <Details
                    key={fileScope}
                    a={t.assignments.find(a => a.id === detail)!}
                    t={t}
                    s={s}
                    open={open}
                    close={() => D('')}
                />
            )}
        </div>
    );
}
