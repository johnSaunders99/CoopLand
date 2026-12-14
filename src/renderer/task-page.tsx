import { ModelFields } from './model-fields';
import { date } from '../shared/i18n/format';
import { countText, tokens } from '../shared/i18n';
import { useT } from './language';
import { statusLabel } from '../shared/tasks';
import { tr, listText, say, text as fieldText } from '../shared/i18n';
import { Cap, Meter, permit } from './quota';
import { amount, groupedUsage } from '../shared/quota';
import { forecast, history, prediction, aggregate, costText } from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Island, Permission, Snapshot } from '../shared/types';
import { effortChoices, isAgy } from '../shared/agents';
import {
    allDone,
    reported,
    done,
    fresh,
    status,
    terminal,
    current,
    signature,
    validate,
    warnings,
    covers,
    overlaps,
    planTurn,
    type Task,
    type Input,
    type Assignment,
    type Action,
    type Command,
} from '../shared/tasks';
import { workTime, addWork, plainLine, flatTables } from '../shared/worktime';
import { duration } from '../shared/i18n/format';
import { actionable } from '../shared/flow';
import Markdown from 'react-markdown';
import { assignmentUsage, tokenSum, combine, ledger, display, rate, fields, overview } from './ledger';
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
// A coordinator's access. ACP islands cannot promise read-only; their full access is Turbo (CoopLand answers them).
function AccessSelect({
    island,
    value,
    onChange,
    testid,
}: {
    island: Island;
    value: Permission;
    onChange: (p: Permission) => void;
    testid?: string;
}) {
    const acp = island.provider === 'acp';
    return (
        <select
            data-testid={testid}
            value={acp && value === 'read' ? 'ask' : value}
            onChange={e => onChange(e.target.value as Permission)}
        >
            {!acp && <option value="read">{tr('chat.readOnly')}</option>}
            <option value="ask">{tr('chat.askEachTime')}</option>
            <option value="full">{tr(acp ? 'models.turboOption' : 'chat.fullAccess')}</option>
        </select>
    );
}
function Editor({
    xs,
    set,
    t,
    s,
    skip,
    pick,
}: {
    xs: Input[];
    set: (x: Input[]) => void;
    t: Task;
    s: Snapshot;
    skip?: Set<string>;
    pick?: (key: string, on: boolean) => void;
}) {
    const change = (i: number, p: Partial<Input>) => set(xs.map((a, j) => (i === j ? { ...a, ...p } : a)));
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
    return (
        <>
            <div className="editcards">
                {xs.map((a, i) => (
                    <fieldset
                        className={'editor panel' + (skip?.has(a.key) ? ' skipped' : '')}
                        key={i}
                        disabled={!!t.assignments.find(x => x.key === a.key)?.attempts.length}
                    >
                        <legend>
                            {pick && (
                                <label className="inline draft-pick">
                                    <input
                                        type="checkbox"
                                        aria-label={tr('board.includeKey', { key: a.key || String(i + 1) })}
                                        checked={!skip?.has(a.key)}
                                        onChange={e => pick(a.key, e.target.checked)}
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
                                        change(i, {
                                            island: target.id,
                                            effort: effortChoices(target).includes(a.effort)
                                                ? a.effort
                                                : 'high',
                                            ...(target.provider === 'acp' ? { permission: 'ask' } : {}),
                                        });
                                    }}
                                >
                                    {s.settings.islands.map(is => (
                                        <option key={is.id} value={is.id}>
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
                            <small>{forecast(s, a.island, a.effort, 'assignment')}</small>
                            {s.settings.islands.find(j => j.id === a.island)?.provider === 'acp' ? (
                                // ACP islands cannot promise read-only; Turbo is CoopLand answering their requests.
                                <label>
                                    {tr('chat.permissions')}
                                    <select
                                        value={a.permission === 'full' ? 'full' : 'ask'}
                                        onChange={e =>
                                            change(i, { permission: e.target.value as Input['permission'] })
                                        }
                                    >
                                        <option value="ask">{tr('chat.askEachTime')}</option>
                                        <option value="full">{tr('models.turboOption')}</option>
                                    </select>
                                </label>
                            ) : (
                                <label>
                                    {tr('chat.permissions')}
                                    <select
                                        value={a.permission}
                                        onChange={e =>
                                            change(i, { permission: e.target.value as Input['permission'] })
                                        }
                                    >
                                        <option value="read">{tr('chat.readOnly')}</option>
                                        <option value="ask">{tr('chat.askEachTime')}</option>
                                        <option value="full">{tr('chat.fullAccess')}</option>
                                    </select>
                                </label>
                            )}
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
                                <label className="inline wt-pick" title={tr('worktree.isolateHint')}>
                                    <input
                                        type="checkbox"
                                        data-testid="isolate"
                                        checked={!!a.isolate}
                                        onChange={e => change(i, { isolate: e.target.checked || undefined })}
                                    />
                                    {tr('worktree.isolate')}
                                </label>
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
                        <div>
                            {tr('task.dependencies')}{' '}
                            {xs
                                .filter(x => x !== a)
                                .map((x, n) => (
                                    <label className="inline" key={n}>
                                        <input
                                            type="checkbox"
                                            checked={a.dependsOn.includes(x.key)}
                                            onChange={e =>
                                                change(i, {
                                                    dependsOn: e.target.checked
                                                        ? [...a.dependsOn, x.key]
                                                        : a.dependsOn.filter(d => d !== x.key),
                                                })
                                            }
                                        />
                                        {x.key}
                                    </label>
                                ))}
                        </div>
                        {[
                            ...warnings(xs, a).map(m => say(s.settings.language, m)),
                            ...s.state.tasks
                                .filter(q => q.id !== t.id && q.project === t.project)
                                .flatMap(q =>
                                    q.assignments
                                        .filter(b => current(b)?.status === 'running')
                                        .flatMap(b =>
                                            overlaps(a, b).map(p =>
                                                tr('warning.overlap', {
                                                    other: q.title + tr('engine.separator226') + b.key,
                                                    path: p,
                                                }),
                                            ),
                                        ),
                                ),
                        ].map((m, n) => (
                            <small className="warning" key={n}>
                                {m}
                            </small>
                        ))}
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
                    set([...xs, fresh(s.settings.islands[0].id, k)]);
                }}
            >
                {tr('task.addAssignment')}
            </button>
        </>
    );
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
        total.costUsd == null ? '' : 'US$ ' + total.costUsd.toFixed(4) + tr('task.cliReported'),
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
                                    {display(row[k], k === 'costUsd')}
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
    }, [t.draft?.raw, t.coordinator?.planning]);
    const [dirty, Dirty] = useState(false);
    useEffect(() => Dirty(false), [t.draft?.raw, t.coordinator?.planning]);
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
    const cleaned = xs.map(a => ({
        ...a,
        writeScope: a.writeScope.filter(Boolean),
        deliverables: a.deliverables.filter(Boolean),
    }));
    const issues = [
        ...new Set([
            ...validate(cleaned, s.settings.islands).map(m => say(s.settings.language, m)),
            ...(!dirty && t.phase === 'draft'
                ? listText(s.settings.language, t.draft ?? {}, 'problems')
                : []),
        ]),
    ];
    const run = (c: Command) =>
        void act(async () => {
            if (c.op === 'action' && ['dispatch', 'continue', 'revise', 'redispatch'].includes(c.action)) {
                const a = t.assignments.find(a => a.id === c.assignment)!;
                if (!(await permit(s, a.island, a.effort, 'assignment'))) return;
            }
            return window.coop.task(c);
        });
    const rows = history(s),
        pending = (t.phase === 'draft' ? xs : t.assignments.filter(a => !done(a))).map(a =>
            prediction(rows, a.island, a.effort, 'assignment'),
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
                if (!(await permit(s, island, a.effort, 'assignment'))) return;
            }
            await window.coop.task({ op: 'unhalt', task: t.id });
        });
    const save = async (approve = false) => {
        await window.coop.task({
            op: isDraft ? 'draft' : 'edit',
            task: t.id,
            assignments: approve && isDraft ? chosen : cleaned,
            ...(!isDraft && from ? { from } : {}),
        });
        if (approve) await window.coop.task({ op: 'approve', task: t.id });
        E(false);
        From(undefined);
    };

    const lang = s.settings.language;
    const coordIsland = s.settings.islands.find(i => i.id === t.coordinator?.island),
        coordName = coordIsland?.name ?? '';
    // Draft: assignments you unchecked are left out when you approve. Checking one also checks what it depends on;
    // unchecking one also unchecks what depends on it, so the approved set never waits on a missing key.
    const [skip, Skip] = useState<Set<string>>(new Set());
    useEffect(() => Skip(new Set()), [t.draft?.raw, t.coordinator?.planning]);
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
    const [have, Have] = useState<Record<string, boolean[]>>({});
    const sig = signature(t);
    useEffect(() => {
        let alive = true;
        if (!isDraft)
            void Promise.all(
                t.assignments.map(a =>
                    window.coop
                        .files(t.id, a.id)
                        .then(v => [a.id, v] as const)
                        .catch(() => [a.id, [] as boolean[]] as const),
                ),
            ).then(v => {
                if (alive) Have(Object.fromEntries(v));
            });
        return () => {
            alive = false;
        };
    }, [t.id, sig, isDraft]);
    const delivs = t.assignments.flatMap(a =>
        a.deliverables.map((p, i) => ({
            a,
            p,
            ok: have[a.id]?.[i],
            thread: current(a)?.thread ?? t.coordinator?.thread,
        })),
    );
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
    const tone =
        t.halted || needsYou.length || (ended && !allDone(t)) ? 'wait' : !ended || summarizing ? 'run' : 'ok';
    const all = overview(t, s).at(-1)!,
        used = tokenSum(all.counts);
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
        const th = s.state.threads.find(x => x.id === r?.thread),
            watch = th ? threadWatch(s, th, now) : undefined;
        const requests = requestsOf(a);
        const root =
            s.state.projects
                .find(p => p.id === t.project)!
                .path.replace(/\\/g, '/')
                .replace(/\/$/, '') + '/';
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
                    <small>{island?.name}</small>
                    <b className="work-status">
                        {st === 'ready' &&
                        s.settings.budgetAction === 'stop' &&
                        t.budget &&
                        (used ?? 0) > t.budget
                            ? tr('task.budgetExhausted')
                            : st === 'ready' && held
                              ? tr('task.waitingForQuotaReset')
                              : statusLabel(lang, t, a)}
                    </b>
                </div>
                <h3>{a.title}</h3>
                {r?.stamp && !quietStamp && (
                    <small className="version-stamp" title={tr('flow.scope')}>
                        {stampLabel(lang, r.stamp)}
                    </small>
                )}
                {st === 'running' && (
                    <p className={'work-live' + (watch?.state === 'approval' ? ' warning' : '')}>
                        {watch?.label ?? l.activity}
                    </p>
                )}
                {reply && <p className="work-reply">{reply}</p>}
                {!row && st === 'done' && a.deliverables.length > 0 && (
                    <div className="pills">
                        {a.deliverables.map(p => (
                            <span className="pill" key={p}>
                                {p.split(/[\\/]/).slice(-2).join('/')}
                            </span>
                        ))}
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
                    <small
                        className={
                            'verify-line verify-' +
                            shownStatus(r.verify, !!s.verifying?.includes(r.verify.id))
                        }
                        data-testid="card-verify"
                        title={r.verify.command}
                    >
                        {tr('verify.line', {
                            state: verifyState(r.verify, !!s.verifying?.includes(r.verify.id)),
                        })}
                    </small>
                )}
                {r?.error && <p className="warning">{fieldText(lang, r, 'error')}</p>}
                {[
                    ...new Set([
                        ...listText(lang, a, 'warnings'),
                        ...[...outside].map(p => tr('task.wroteOutsideScope') + p),
                    ]),
                ].map(m => (
                    <p className="warning" key={m}>
                        {m}
                    </p>
                ))}
                <Actions a={a} t={t} run={run} open={open} />
                {(a.isolate || a.worktree) && <WorktreeCard t={t} a={a} s={s} />}
                {a.allowCommands && a.allowCommands === r?.id && r.status === 'running' && (
                    <p className="allow-on" data-testid="allow-on" title={tr('allow.hint')}>
                        {tr('allow.on')}{' '}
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
                    <small>{forecast(s, a.island, a.effort, 'assignment')}</small>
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
                    <small>
                        {costText(
                            aggregate(
                                rows.filter(row => a.attempts.some(r => r.thread === row.thread)),
                                s.settings.prices ?? [],
                            ),
                        )}
                    </small>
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
                    <button
                        data-testid="halt-task"
                        title={tr('task.stopTaskHint')}
                        onClick={() => run({ op: 'halt', task: t.id })}
                    >
                        {tr('task.stopTask')}
                    </button>
                )}
            </div>
            <p className="taskgoal">{t.goal}</p>
            {!isDraft && (
                <div className="taskline" data-testid="taskline">
                    <span className={'dot ' + tone} />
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
                        <span className="waitnote">{tr('board.needsYou', { n: needsYou.length })}</span>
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
                <div className="taskstate halted" role="status" data-testid="halted-task">
                    <span>{tr('task.haltedNote')}</span>
                    <button className="primary" onClick={unhalt}>
                        {tr('task.resumeTask')}
                    </button>
                </div>
            )}
            {unsummarized && (
                <div className="taskstate" role="status" data-testid="unsummarized-task">
                    <span>{tr('task.notSummarizedYet', { keys: stuck })}</span>
                    <button onClick={() => run({ op: 'report', task: t.id })}>
                        {tr('task.summarizeWhatIsThere')}
                    </button>
                </div>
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
                        <small className="draft-pick-hint" data-testid="next-round-hint">
                            {tr('task.nextRoundHint')}
                        </small>
                    )}
                    {isDraft && t.coordinator && (
                        <div className="actions">
                            <button
                                disabled={t.coordinator.planning}
                                onClick={() => run({ op: 'plan', task: t.id })}
                            >
                                {t.coordinator.planning
                                    ? tr('task.coordinatorPlanning')
                                    : tr('task.askCoordinatorToPlan')}
                            </button>
                            {t.coordinator.thread && (
                                <button
                                    disabled={t.coordinator.planning}
                                    onClick={() =>
                                        void act(async () => {
                                            if (dirty) await save();
                                            await window.coop.task({ op: 'repair', task: t.id });
                                        })
                                    }
                                >
                                    {tr('task.askCoordinatorToRevise')}
                                </button>
                            )}
                        </div>
                    )}
                    {t.draft?.raw !== undefined && (
                        <details>
                            <summary>{tr('task.coordinatorResponse')}</summary>
                            <pre>{t.draft.raw}</pre>
                        </details>
                    )}
                    {isDraft && (
                        <small className="draft-pick-hint" data-testid="split-cost">
                            {tr('board.splitCost')}
                            {xs.length > 1 ? ' ' + tr('board.includeHint') : ''}
                        </small>
                    )}
                    <Editor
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
                    {[
                        ...new Set([
                            ...issues,
                            ...(isDraft && !xs.length ? listText(lang, t.draft ?? {}, 'problems') : []),
                        ]),
                    ].map(m => (
                        <p role="alert" key={m}>
                            {m}
                        </p>
                    ))}
                    <div className="actions">
                        <button
                            className={from ? 'primary' : undefined}
                            disabled={t.coordinator?.planning || (!isDraft && !!issues.length)}
                            onClick={() => act(() => save())}
                        >
                            {from
                                ? tr('task.approveAndDispatch')
                                : tr('chat.save') + (isDraft ? tr('task.draft') : tr('task.changes'))}
                        </button>
                        {isDraft ? (
                            <button
                                className="primary"
                                disabled={!chosen.length || !!issues.length || t.coordinator?.planning}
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
                                        <div className="summary-preview">
                                            <Markdown
                                                skipHtml
                                                components={{
                                                    a: ({ children }: { children?: React.ReactNode }) => (
                                                        <span>{children}</span>
                                                    ),
                                                    img: () => null,
                                                }}
                                            >
                                                {flatTables(String(summary.data.text))}
                                            </Markdown>
                                        </div>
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
                                    <ul>
                                        {delivs.map(d => (
                                            <li key={d.a.id + d.p} className={d.ok ? '' : 'todo'}>
                                                <code title={d.p}>{d.p}</code>
                                                <span className="keychip">{d.a.key}</span>
                                                {d.ok ? (
                                                    d.thread && <Reveal thread={d.thread} path={d.p} />
                                                ) : (
                                                    <small>{d.ok === false ? tr('board.notYet') : ''}</small>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                        </div>
                    )}
                    {nextTurn && (
                        <section className="panel next-plan" role="status" data-testid="next-plan">
                            <p>{tr('task.nextPlanFound')}</p>
                            {nextProblems.map(m => (
                                <p role="alert" key={m}>
                                    {m}
                                </p>
                            ))}
                            <div className="actions">
                                <button className="primary" onClick={openNext}>
                                    {tr('task.nextPlanOpen')}
                                </button>
                                <button onClick={() => run({ op: 'skipPlan', task: t.id, turn: nextTurn })}>
                                    {tr('task.nextPlanSkip')}
                                </button>
                            </div>
                        </section>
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
                                            <span>{label}</span>
                                            <span>{xs.length}</span>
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
                                    {costText(
                                        aggregate(
                                            rows.filter(r => r.task === t.id),
                                            s.settings.prices ?? [],
                                        ),
                                    )
                                        ? ' · ' +
                                          costText(
                                              aggregate(
                                                  rows.filter(r => r.task === t.id),
                                                  s.settings.prices ?? [],
                                              ),
                                          )
                                        : ''}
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
                                                            {display(r.counts[k], k === 'costUsd')}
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
