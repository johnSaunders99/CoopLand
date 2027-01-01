import { IssueBoard, IssueLines } from './task-issues';
import { FileActivity, RoundDelivery } from './task-result';
import { blockedByIssue } from '../shared/task-issues';
import { GoalEditor, StageSummary, withdrawal } from './promote-thread';
import { PlanDiff } from './task-plan-diff';
import { Rework, originalThread } from './task-rework';
import { TaskAccess, ScopeBoard } from './task-access';
import { TaskAuthority } from './task-authority';
import {
    needsCheck as hasInspection,
    roundDelta,
    reported,
    done,
    status,
    terminal,
    current,
    blockers,
    currentDecision,
    statusLabel,
    signature,
    nextPlanOffer,
    taskThreadLog,
    parsePlan,
    type Task,
    type Command,
} from '../shared/tasks';
import { roundView, type RoundScope } from './round-view';
import { Icon, HintBox, StatusBadge, StatusDot, toneOfTask } from './status-badge';
import { date, duration, tokenSummary } from '../shared/i18n/format';
import { tokens, text as fieldText } from '../shared/i18n';
import { useT } from './language';
import { Tip } from './tip';
import { canRetryDelivery } from '../shared/task-recovery';
import { taskRemoval } from '../shared/task-removal';
import { IslandWaits, RecoveryPanel, QueueBoard, needsDispatch, type RecoveryChoice } from './task-recovery';
import { Meter } from './quota';
import { amount } from '../shared/quota';
import { history, prediction, aggregate, costText } from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Permission, Snapshot } from '../shared/types';
import { boardCapacity, flowRounds } from '../shared/task-flow';
import { unsettled } from '../shared/thread-lock';
import { planAnchor } from '../shared/task-plan-blocks';
import { workTime, addWork, plainLine } from '../shared/worktime';
import { actionable } from '../shared/flow';
import { Markdown } from './markdown';
import { tokenSum, combine, ledger, display, fields, overview } from './ledger';
import { Timeline } from './timeline';
import './tasks.css';
import { ReceiptControls, ReceiptLabel, Reveal } from './flow';
import {
    AccessSelect,
    Capacity,
    TaskDraft,
    assignmentEffort,
    useTaskDraft,
    type TaskControls,
} from './task-draft';
import { DeliverablePills, Details, TaskCards, assignmentBoard, usageLabels } from './task-cards';

export { NewTask, AssignmentEditor } from './task-draft';
export { Inspection, UsageLines, UsageDetails } from './task-cards';

function BoardTimeline(props: React.ComponentProps<typeof Timeline>) {
    const tr = useT();
    const [shown, show] = useState(false);
    return (
        <details onToggle={e => show(e.currentTarget.open)}>
            <summary>
                <b>{tr('board.timeline')}</b>
                <span>{tr('board.timelineHint')}</span>
            </summary>
            <Timeline {...props} visible={shown} />
        </details>
    );
}

function TaskResults({
    folded,
    label,
    children,
}: React.PropsWithChildren<{ folded: boolean; label: string }>) {
    const results = <div className="taskresult">{children}</div>;
    return folded ? (
        <details className="pending-results">
            <summary>{label}</summary>
            {results}
        </details>
    ) : (
        results
    );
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

// A read-only index, not an importable plan. No provider options, budgets,
// grants, writable scopes, prompts or executable commands cross this boundary.
export function continuationPreview(t: Task, s: Snapshot) {
    const linked = new Set(s.state.threads.filter(th => th.task === t.id).map(th => th.id));
    if (t.coordinator?.thread) linked.add(t.coordinator.thread);
    for (const a of t.assignments) for (const r of a.attempts) if (r.thread) linked.add(r.thread);
    const receipts = (s.state.receipts ?? []).filter(
        r => r.task === t.id || (!r.task && (linked.has(r.thread) || (!!r.source && linked.has(r.source)))),
    );
    const rows = flowRounds(t).flatMap(({ round, assignments }) =>
        assignments.map(a => {
            const decision = currentDecision(a);
            const active = current(a);
            const changed = !!active?.decisions?.length && !decision;
            const attempts = a.attempts.map(r => ({
                id: r.id,
                turn: r.turns.at(-1),
                version: r.reviewVersion,
                receipts: receipts.filter(x => x.thread === r.thread || x.source === r.thread).map(x => x.id),
            }));
            const blocked = blockers(t, a);
            const unmerged = a.worktree?.state === 'active';
            return {
                task: t.id,
                round,
                inferred: !a.round,
                id: a.id,
                key: a.key,
                title: a.title,
                dependencies: a.dependsOn,
                attempts,
                blocked,
                unmerged,
                changed,
                note: !blockedByIssue(t, a.id) && decision?.action === 'pass' ? decision.note : undefined,
                decision: blockedByIssue(t, a.id) ? undefined : decision?.action,
                status: statusLabel(s.settings.language, t, a),
                pending:
                    blockedByIssue(t, a.id) ||
                    !done(a) ||
                    !!a.recovery ||
                    unmerged ||
                    !!blocked.length ||
                    changed ||
                    receipts.some(x => unsettled(x) && attempts.some(r => r.receipts.includes(x.id))),
            };
        }),
    );
    // An old "done" bit cannot close a chain with an unresolved prerequisite.
    const pending = new Set(rows.filter(r => r.pending).map(r => r.key));
    for (let n = -1; n !== pending.size;) {
        n = pending.size;
        for (const row of rows) if (row.dependencies.some(k => pending.has(k))) pending.add(row.key);
    }
    for (const row of rows) {
        row.pending = pending.has(row.key);
        row.blocked = [...new Set([...row.blocked, ...row.dependencies.filter(k => pending.has(k))])];
    }
    const thread = t.coordinator?.thread;
    const offer = thread && nextPlanOffer(t, taskThreadLog(t, thread, s.logs[thread]));
    const raw = t.draftOffer?.raw ?? (offer && offer.text);
    const incoming = raw
        ? roundDelta(parsePlan(raw, s.settings.islands).assignments, t.assignments).assignments
        : [];
    return {
        task: t.id,
        goal: t.goal,
        history: rows.filter(r => !r.pending),
        pending: rows.filter(r => r.pending),
        next: [...incoming.map(a => a.key + ' · ' + a.title)],
        receipts: receipts.map(r => ({
            id: r.id,
            turn: r.turn,
            state: r.state,
            resendOf: r.resendOf,
            pending: unsettled(r),
            review: t.reviewReceipts?.[r.resendOf ?? r.id],
        })),
    };
}

export function Continuation({ t, s }: { t: Task; s: Snapshot }) {
    const tr = useT();
    const preview = continuationPreview(t, s);
    const list = (rows: typeof preview.history) => (
        <ul>
            {rows.map(row => (
                <li key={row.id}>
                    <b>
                        {tr(row.inferred ? 'board.estimatedRound' : 'board.round', { n: row.round })} ·{' '}
                        {row.key} · {row.title}
                    </b>
                    {' · '}
                    {row.pending && (row.unmerged || row.changed || row.blocked.length)
                        ? tr('promote.pending')
                        : row.status}{' '}
                    · {row.id}
                    {row.unmerged && <p>{tr('insights.goal.criterion.worktree')}</p>}
                    {row.changed && <p>{tr('review.changed')}</p>}
                    {row.decision && <small> · {tr('review.' + row.decision)}</small>}
                    {!!row.blocked.length && (
                        <p>
                            {tr('plan.waitingFor')}
                            {row.blocked.join(tr('punct.list'))}
                        </p>
                    )}
                    {row.note && <p>{tr('review.note', { note: row.note })}</p>}
                    {row.attempts.map(r => (
                        <div key={r.id}>
                            <small>
                                {[
                                    r.id,
                                    r.turn,
                                    r.version && tr('review.version', { version: r.version }),
                                    ...r.receipts,
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </small>
                        </div>
                    ))}
                </li>
            ))}
        </ul>
    );
    return (
        <section className="panel" data-testid="continuation-preview" style={{ overflowWrap: 'anywhere' }}>
            <h3>
                {tr('collab.handoff')} · {tr('board.preview')}
            </h3>
            <p>
                {preview.task} · {preview.goal}
            </p>
            <b>
                {tr('promote.pending')} ({preview.pending.length})
            </b>
            {list(preview.pending)}
            {!!preview.next.length && <b>{tr('task.assignmentDraft') + ' · ' + preview.next.length}</b>}
            {preview.next.map((text, i) => (
                <p key={i}>{text}</p>
            ))}
            {!!preview.receipts.length && (
                <>
                    <b>
                        {tr('flow.delivery')} ({preview.receipts.filter(r => r.pending).length})
                    </b>
                    {preview.receipts.map(r => (
                        <p key={r.id}>
                            {tr('flow.' + r.state)} ·{' '}
                            {[r.id, r.turn, r.resendOf, r.review].filter(Boolean).join(' · ')}
                        </p>
                    ))}
                </>
            )}
            <details>
                <summary>
                    {tr('polish.archive')} · {tr('board.preview')} ({preview.history.length})
                </summary>
                {list(preview.history)}
            </details>
        </section>
    );
}

function FullBoard({ t, s }: { t: Task; s: Snapshot }) {
    const tr = useT();
    const [show, setShow] = useState(false);
    return (
        <>
            <button type="button" aria-expanded={show} onClick={() => setShow(!show)}>
                {show ? tr('tray.cancel') : tr('collab.handoff') + ' · ' + tr('board.preview')}
            </button>
            {show && <Continuation t={t} s={s} />}
        </>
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
    allThrough,
    changeScope,
    entry,
    initialDetail = entry?.assignment,
    initialEvidence = entry?.evidence,
    login,
}: TaskControls & {
    t: Task;
    now: number;
    leave: () => void;
    answer: (id: string) => void;
    allThrough?: RoundScope;
    changeScope?: (round?: RoundScope) => void;
    entry?: { assignment?: string; evidence?: boolean };
    initialDetail?: string;
    initialEvidence?: boolean;
    login?: (id: string) => void;
}) {
    const tr = useT();
    const [goalDirty, setGoalDirty] = useState(false);
    const [reworking, setReworking] = useState(false);

    const project = s.state.projects.find(p => p.id === t.project),
        extra = project?.extra ?? [];
    const draft = useTaskDraft({ t, s, open, act, initialDetail, extra: project?.extra });
    const {
        writer,
        flush,
        dirty,
        failed,
        deciding,
        decision,
        xs,
        staged,
        edit,
        setEditing: E,
        selectedBlock,
    } = draft;
    const [detail, D] = useState(initialDetail ?? ''),
        [localScope, setLocalScope] = useState<RoundScope>(),
        [choice, choose] = useState<RecoveryChoice>(),
        [confirmation, setConfirmation] = useState<string>();
    const selected = React.useRef<HTMLButtonElement>(null);
    useEffect(() => {
        // Opening the split pane can reflow the board from two columns to one.
        if (detail) selected.current?.scrollIntoView({ block: 'center' });
    }, [detail]);
    useEffect(() => {
        if (edit) {
            D('');
            setReworking(false);
        }
    }, [edit]);
    // A plan the coordinator gave in its conversation after the first round: offered once, as the next round.
    const coordLog = t.coordinator?.thread
        ? taskThreadLog(t, t.coordinator.thread, s.logs[t.coordinator.thread])
        : undefined;
    const offerNext = React.useMemo(() => coordLog && nextPlanOffer(t, coordLog), [coordLog, t]);
    const nextTurn = offerNext?.turn;
    const openNext = () =>
        nextTurn &&
        decision(async revision => {
            await window.coop.task({ op: 'stageRound', task: t.id, turn: nextTurn, revision });
            E(undefined);
        });
    const run = (c: Command) => act(() => window.coop.task(c));
    const preferenceCommand = (p: Partial<Task> & { coordinatorPermission?: Permission }) =>
        ({
            op: 'settings',
            task: t.id,
            title: t.title,
            autoDispatch: t.autoDispatch,
            reportToCoordinator: t.reportToCoordinator,
            maxParallel: t.maxParallel,
            ...p,
        }) as Command;
    const prefs = (p: Partial<Task> & { coordinatorPermission?: Permission }) => run(preferenceCommand(p));
    const isDraft = t.phase === 'draft',
        withdrawalCommand = withdrawal(t, s),
        removal = taskRemoval(s, t),
        pendingDelivery = removal.kind === 'blocked' && removal.reason === 'polish.pending',
        cancelling = removal.kind === 'cancel',
        removalKey =
            removal.kind === 'blocked'
                ? undefined
                : cancelling
                  ? JSON.stringify(removal.command)
                  : withdrawalCommand
                    ? JSON.stringify(withdrawalCommand)
                    : t.id,
        del = !!removalKey && confirmation === removalKey;
    const [deleting, setDeleting] = useState(false);
    useEffect(() => {
        if (confirmation !== removalKey) setConfirmation(undefined);
    }, [confirmation, removalKey]);
    useEffect(() => {
        if (t.halted || edit) choose(undefined);
    }, [t.halted, edit]);
    const ended = t.assignments.length > 0 && t.assignments.every(a => terminal(status(t, a))),
        coordinatorThread = t.coordinator?.thread,
        // Use the live host set when available; a restored log may end with a stale start.
        coordinatorBusy =
            !!coordinatorThread &&
            (s.busyThreads?.includes(coordinatorThread) ?? ledger(s.logs[coordinatorThread]).busy),
        summarizing =
            coordinatorBusy &&
            !!t.reportTurn &&
            ledger(s.logs[coordinatorThread]).busy &&
            s.logs[coordinatorThread]
                ?.filter(e => e.kind === 'turn.started' || e.kind === 'turn.ended')
                .at(-1)?.turnId === t.reportTurn;
    const unhalt = () => void act(() => window.coop.task({ op: 'unhalt', task: t.id }));
    const lang = s.settings.language;
    const coordIsland = s.settings.islands.find(i => i.id === t.coordinator?.island),
        coordName = coordIsland?.name ?? '';
    const nextParsed = offerNext && parsePlan(offerNext.text, s.settings.islands, extra);
    const nextRound = nextParsed && roundDelta(nextParsed.assignments, t.assignments);
    const fullBoard = !boardCapacity(t).remaining;
    const scope = roundView(s, t, changeScope ? allThrough : localScope, detail);
    const recordPage = React.useRef<HTMLDivElement>(null);
    const selectRound = (next?: RoundScope) => {
        (changeScope ?? setLocalScope)(next);
        if (next === undefined && recordPage.current) recordPage.current.scrollTop = 0;
    };
    const latest = scope.latest?.round;
    const [showing, show] = useState(initialEvidence || initialDetail ? latest : undefined);
    const evidence = !!(
        isDraft ||
        edit ||
        detail ||
        (initialDetail && !scope.latest) ||
        scope.all ||
        scope.past ||
        (showing !== undefined && showing === latest) ||
        !scope.latest ||
        goalDirty ||
        dirty ||
        failed
    );
    const priorRound = React.useRef(latest);
    useEffect(() => {
        if (priorRound.current === latest) return;
        priorRound.current = latest;
        D('');
        show(undefined);
        setReworking(false);
        choose(undefined);
    }, [latest]);
    // A second navigation to the mounted board does not remount the draft
    // writer or undo unsaved input. A plain board link returns to this round.
    const lastEntry = React.useRef(entry);
    useEffect(() => {
        if (lastEntry.current === entry) return;
        lastEntry.current = entry;
        if (!entry || edit || dirty || failed || goalDirty || deciding || reworking) return;
        D(entry.assignment ?? '');
        show(entry.evidence || entry.assignment ? latest : undefined);
        choose(undefined);
        setConfirmation(undefined);
    }, [entry]);
    const more = (id?: string) => {
        show(latest);
        D(id ?? '');
    };
    const back = () => {
        D('');
        setReworking(false);
        selectRound(undefined);
        show(undefined);
    };
    const roundHistory = React.useRef<HTMLDetailsElement>(null);
    // Snapshots recreate arrays. Invalidate on path changes, not on every tick, and don't show
    // the previous folder's result while waiting for the new file checks.
    const fileScope = JSON.stringify([project?.path, extra, t.assignments.map(a => a.deliverables)]);
    const [have, Have] = useState<{ scope: string; files: Record<string, boolean[]> }>();
    const sig = signature(t);
    const trackedReviews = t.assignments.some(
        a => (a.gate === 'review' || hasInspection(a)) && current(a)?.reviewVersion,
    );
    useEffect(() => {
        if (!trackedReviews) return;
        const check = () => run({ op: 'checkReviews', task: t.id });
        check();
        window.addEventListener('focus', check);
        return () => window.removeEventListener('focus', check);
    }, [t.id, trackedReviews, fileScope]);
    useEffect(() => {
        let alive = true;
        if (!isDraft && evidence && !edit)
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
    }, [t.id, sig, isDraft, fileScope, evidence, edit]);
    const cards = (
        board: ReturnType<typeof assignmentBoard>,
        section?: React.ComponentProps<typeof TaskCards>['section'],
    ) => (
        <TaskCards
            t={t}
            s={s}
            now={now}
            open={open}
            act={act}
            run={run}
            answer={answer}
            locked={!!choice || deciding}
            choose={choose}
            projectPath={project?.path}
            files={have?.scope === fileScope ? have.files : undefined}
            board={board}
            scope={scope}
            detail={detail}
            section={section}
            select={section === 'manual' ? more : D}
            selected={selected}
            ended={ended}
        />
    );
    if (!evidence) {
        const manual =
            !t.autoDispatch &&
            !t.halted &&
            !staged &&
            scope.latest?.assignments.some(a => status(t, a) === 'ready');
        const coordinator = coordinatorThread ? () => open(coordinatorThread) : undefined;
        const backLabel = tr(coordinator ? 'board.keepTalking' : 'delivery.back');
        return (
            <div className="task-split">
                <div className="taskpage">
                    <section className="delivery-front">
                        <header className="delivery-head">
                            <Tip text={backLabel}>
                                <button
                                    type="button"
                                    className="flow-icon"
                                    aria-label={backLabel}
                                    data-testid="board-back"
                                    onClick={coordinator ?? leave}
                                >
                                    <Icon name="back" />
                                </button>
                            </Tip>
                            <h1>{t.title}</h1>
                            {!t.halted &&
                                (coordinatorBusy ||
                                    t.assignments.some(a => current(a)?.status === 'running')) && (
                                    <Tip text={tr('task.stopTaskHint')}>
                                        <button
                                            type="button"
                                            data-testid="halt-task"
                                            onClick={() => run({ op: 'halt', task: t.id })}
                                        >
                                            {tr('task.stopTask')}
                                        </button>
                                    </Tip>
                                )}
                            <Tip text={tr('delivery.more')}>
                                <button
                                    type="button"
                                    className="flow-icon"
                                    aria-label={tr('delivery.more')}
                                    data-testid="board-more"
                                    onClick={() => more()}
                                >
                                    <Icon name="more" />
                                </button>
                            </Tip>
                        </header>
                        <RoundDelivery
                            t={t}
                            s={s}
                            more={more}
                            inlineDispatch={!!manual}
                            coordinator={coordinator}
                            resume={unhalt}
                            answer={answer}
                            signIn={login}
                            locked={deciding}
                            plan={
                                staged || t.draftOffer
                                    ? () => E(true)
                                    : nextTurn && nextRound?.assignments.length && !fullBoard
                                      ? openNext
                                      : undefined
                            }
                        />
                        {manual && cards(assignmentBoard(s, t, now), 'manual')}
                        <TaskAuthority compact t={t} s={s} blocked={deciding} />
                    </section>
                </div>
            </div>
        );
    }
    // Only build the history, cost and file projections when the board actually shows them.
    const rows = history(s),
        pending = (t.phase === 'draft' ? xs : t.assignments.filter(a => !done(a))).map(a =>
            prediction(rows, a.island, assignmentEffort(s, a), 'assignment'),
        ),
        sum = pending.reduce((n, x) => n + (x?.median ?? 0), 0);
    const all = overview(t, s).at(-1)!,
        used = tokenSum(all.counts);
    const board = assignmentBoard(s, t, now, used);
    const { works, states, column } = board;
    const coordWork = coordLog ? workTime(coordLog, undefined, now) : undefined;
    const total = addWork([...works.values(), ...(coordWork ? [coordWork] : [])]);
    const needsYou = board.needsYou.filter(a => scope.relevant.has(a));
    const stuck = [...scope.relevant]
        .filter(a => !done(a) || blockedByIssue(t, a.id))
        .map(a => a.key)
        .join(tr('punct.list'));
    // Historical stops are still recorded, but are not a request for a decision.
    const unsummarized =
        !isDraft &&
        !edit &&
        !t.halted &&
        ended &&
        !!stuck &&
        t.reportToCoordinator &&
        !!coordinatorThread &&
        !coordinatorBusy &&
        !reported(t);
    const rounds = scope.groups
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
    const scopedFiles = scope.all ? delivs : (rounds.find(g => g.round === scope.focus?.round)?.files ?? []);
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
        quiet = ended && !coordinatorBusy && !t.halted;
    const onlyHistory = ended && !stuck && t.assignments.some(a => !done(a));
    const phase = t.halted
        ? tr('inbox.stopped')
        : coordinatorBusy
          ? tr(
                t.coordinator?.planning
                    ? 'task.coordinatorPlanning'
                    : summarizing
                      ? 'board.summarizing'
                      : 'r6Board.reply',
            )
          : !ended
            ? t.assignments.some(a => column(a) === 1)
                ? tr('engine.running')
                : needsYou.length
                  ? tr('inbox.needsAttention')
                  : tr('task.waiting')
            : reported(t)
              ? tr('board.summarized')
              : !stuck
                ? tr('board.allDone')
                : tr('board.decide');
    const taskStatus = toneOfTask({
        halted: !!t.halted,
        summarizing,
        ended,
        reported: reported(t),
        waiting: !!needsYou.length || (ended && !!stuck),
    });
    const usageLine = tokenSummary(lang, used, value =>
            tr('board.usageLine', { tokens: tokens(used, value) }),
        ),
        estimated = all.estimatedInput
            ? tokenSummary(lang, all.estimatedInput, n => tr('usage.estimatedInput', { n }))
            : undefined,
        taskCost = costText(aggregate(rows.filter(r => r.task === t.id)));
    const settingsLine = [
        coordName && tr('board.coordinatorIs', { island: coordName }),
        t.codexFast && 'Codex Fast',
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
            {(t.codexFast ||
                s.settings.islands.some(i => i.provider === 'codex' && xs.some(a => a.island === i.id))) && (
                <label className="fast-mode">
                    <input
                        data-testid="task-fast"
                        disabled={deciding || failed || !!t.toolPlan?.assignment}
                        type="checkbox"
                        checked={!!t.codexFast}
                        onChange={e => {
                            const codexFast = e.target.checked;
                            decision(() => window.coop.task(preferenceCommand({ codexFast })));
                        }}
                    />
                    Codex Fast
                    <small>{tr('fast.assignments')}</small>
                </label>
            )}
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
    const assignment = detail && t.assignments.find(a => a.id === detail);
    const completed = assignment && done(assignment) ? assignment : undefined;
    const sourceThread = originalThread(s, t, completed);
    const priority =
        !isDraft &&
        !edit &&
        !reworking &&
        !choice &&
        needsYou.some(a => needsDispatch(t, a, states.get(a.id)!));
    const management = (
        <>
            {(isDraft || edit) && (
                <small className="eyebrow">
                    {tr('task.taskBoard')} {isDraft ? tr('task.planning') : tr('task.executionHistory')}
                </small>
            )}
            <div className="taskhead">
                <h1>
                    <input
                        aria-label={tr('task.taskTitle')}
                        title={t.title}
                        key={t.title}
                        defaultValue={t.title}
                        onBlur={e => {
                            if (e.target.value !== t.title) prefs({ title: e.target.value });
                        }}
                    />
                </h1>
                {removalKey && !del && (
                    <button
                        disabled={
                            failed ||
                            deciding ||
                            !!choice ||
                            deleting ||
                            goalDirty ||
                            (!!withdrawalCommand && dirty)
                        }
                        onClick={() => setConfirmation(removalKey)}
                    >
                        {tr(
                            cancelling
                                ? 'removeTask.cancel'
                                : withdrawalCommand
                                  ? 'promote.undo'
                                  : 'task.deleteTask',
                        )}
                    </button>
                )}
                {!isDraft && !t.halted && (!ended || coordinatorBusy) && (
                    <Tip text={tr('task.stopTaskHint')}>
                        <button data-testid="halt-task" onClick={() => run({ op: 'halt', task: t.id })}>
                            {tr('task.stopTask')}
                        </button>
                    </Tip>
                )}
            </div>
            {removal.kind === 'blocked' && (t.halted || ended || pendingDelivery || withdrawalCommand) && (
                <small>{tr(removal.reason)}</small>
            )}
            {del && removal.kind !== 'blocked' && (
                <div className="actions">
                    {withdrawalCommand
                        ? tr('promote.loss')
                        : cancelling
                          ? tr('removeTask.impact')
                          : tr('task.removeThisTaskButKeepItsThreads') + ' ' + tr('board.filesStay')}
                    <button
                        disabled={
                            deleting || failed || deciding || goalDirty || (!!withdrawalCommand && dirty)
                        }
                        onClick={() => {
                            setDeleting(true);
                            void act(async () => {
                                await writer.flush(t.planRevision ?? 0);
                                const latest = await window.coop.snapshot();
                                const task = latest.state.tasks.find(task => task.id === t.id);
                                if (!task) throw Error(tr('cardPlan.stale'));
                                const check = taskRemoval(latest, task);
                                if (check.kind === 'blocked') throw Error(tr(check.reason));
                                if (check.kind !== removal.kind) throw Error(tr('cardPlan.stale'));
                                await window.coop.task(
                                    cancelling
                                        ? removal.command
                                        : (withdrawalCommand ?? { op: 'delete', task: t.id }),
                                );
                                if (withdrawalCommand) open(withdrawalCommand.thread);
                                else leave();
                            }).finally(() => setDeleting(false));
                        }}
                    >
                        {tr(
                            cancelling
                                ? 'removeTask.confirm'
                                : withdrawalCommand
                                  ? 'promote.undo'
                                  : 'task.confirmDeletion',
                        )}
                    </button>
                    <button disabled={deleting} onClick={() => setConfirmation(undefined)}>
                        {tr('tray.cancel')}
                    </button>
                </div>
            )}
            {!isDraft && !edit && (
                <div className="taskline" data-testid="taskline">
                    <StatusDot {...taskStatus} />
                    <b>{scope.currentProgress || phase}</b>
                    {(scope.past || scope.all) && <small>{scope.progress}</small>}
                    {!priority && !edit && !reworking && t.assignments.some(done) && (
                        <button onClick={() => setReworking(true)}>{tr('rework.title')}</button>
                    )}
                    {scope.multiple && (
                        <button data-testid="round-scope" onClick={() => selectRound(scope.next)}>
                            {scope.toggle}
                        </button>
                    )}
                    {!priority && scope.latest && !onlyHistory && (
                        <span>
                            {scope.multiple && tr('board.wholeTask') + ' · '}
                            {phase}
                        </span>
                    )}
                    {!priority && !ended && needsYou.length > 0 && (
                        <StatusBadge
                            tone="wait"
                            className="waitnote"
                            label={tr('board.needsYou', { n: needsYou.length })}
                        />
                    )}
                    {!priority && !ended && scopedFiles.length > 0 && (
                        <span className="muted">
                            {scope.multiple && !scope.all && scope.focus.label + ' · '}
                            {tr('board.deliveredOf', {
                                done: scopedFiles.filter(d => d.ok).length,
                                total: scopedFiles.length,
                            })}
                        </span>
                    )}
                </div>
            )}

            {priority && cards(board, 'attention')}
            <p className="taskgoal">{t.goal}</p>
            <details className="task-goal-edit">
                <summary>
                    {tr('promote.edit')}
                    {t.goalShortened && ' · ' + tr('promote.truncated')}
                </summary>
                <GoalEditor key={t.id} task={t} busy={setGoalDirty} />
            </details>
            {!isDraft && !edit && (
                <StageSummary
                    t={t}
                    blocked={goalDirty || dirty || failed || deciding || removal.kind === 'blocked'}
                    finish={run}
                />
            )}

            {selectedBlock && !dirty && (
                <div className="actions">
                    <button
                        onClick={() => open(selectedBlock.source.thread, planAnchor(selectedBlock.source))}
                    >
                        {selectedBlock.version &&
                            tr('review.version', { version: selectedBlock.version }) + ' · '}
                        {tr('cardPlan.source')}
                    </button>
                </div>
            )}
            {!isDraft && !edit && (
                <TaskAuthority
                    key={'authority:' + t.id}
                    t={t}
                    s={s}
                    blocked={!!edit || dirty || goalDirty || failed || deciding}
                />
            )}
            {fullBoard && <FullBoard key={t.id} t={t} s={s} />}
            {!isDraft && !edit && <TaskAccess key={t.id} t={t} s={s} run={run} />}
            {!isDraft && !edit && <IssueBoard key={'issues:' + t.id} t={t} run={run} />}
            {!isDraft && !edit && <FileActivity t={t} s={s} select={D} />}
            {!isDraft && !edit && <ScopeBoard key={'scope:' + t.id} t={t} s={s} run={run} />}
            {!edit && (
                <QueueBoard
                    key={'queue:' + t.id}
                    t={t}
                    project={t.project}
                    s={s}
                    open={open}
                    choose={choose}
                />
            )}
            {receipt && actionable(receipt) && (
                <ReceiptControls value={receipt} island={coordName} act={act} />
            )}
            {s.state.receipts?.map(r => {
                if (r.kind === 'report' || !actionable(r)) return null;
                const th = s.state.threads.find(x => x.id === r.thread);
                if (!th || th.task !== t.id) return null;
                const a = t.assignments.find(a => a.id === th.assignment);
                const name = s.settings.islands.find(i => i.id === th.island)?.name ?? th.island;
                const canRetry = canRetryDelivery(t, th);
                return (
                    <div className="queue-line" key={r.id}>
                        <strong>
                            {a?.key} {name} · {tr('flow.' + r.kind)}
                        </strong>
                        {canRetry ? (
                            <ReceiptControls value={r} island={name} act={act} />
                        ) : (
                            <ReceiptLabel value={r} />
                        )}
                        <button onClick={() => open(th.id, r.turn)}>{tr('inbox.openThread')}</button>
                    </div>
                );
            })}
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
            {!isDraft && !edit && (
                <details
                    ref={roundHistory}
                    className="board-history"
                    data-testid="round-log"
                    key={scope.latest?.round}
                >
                    <summary>{tr('board3.history', { n: scope.groups.length })}</summary>
                    <p className="board-timing">
                        {tr('board.wholeTask')} ·{' '}
                        {quiet && total.end
                            ? tr('board.span', { from: when(start), to: when(total.end) })
                            : tr('board.since', { from: when(start), time: duration(lang, now - start) })}
                        {total.turns > 0 &&
                            ' · ' + tr('board.actualWork', { time: duration(lang, total.work) })}
                        {total.approvals > 0 &&
                            ' · ' +
                                tr('board.approvalWait', {
                                    time: duration(lang, total.wait),
                                    n: total.approvals,
                                })}
                    </p>
                    <section className="round-log">
                        {scope.groups.map(({ round, assignments, label, done, total }) => {
                            const ids = new Set(
                                assignments.flatMap(a => a.attempts.map(r => r.thread)).filter(Boolean),
                            );
                            const usage = [...ids].map(id => ledger(taskThreadLog(t, id, s.logs[id])));
                            const counts = tokenSum(combine(usage.map(l => l.total)));
                            const missing = usage.reduce((n, l) => n + l.missing, 0);
                            const amount = tokenSummary(lang, counts, v => tokens(counts, v));
                            return (
                                <div className="round-entry" key={round}>
                                    <details>
                                        <summary>
                                            <b>
                                                {label} · {done}/{total}
                                            </b>
                                            <small title={amount.title}>
                                                {tr('task.roundUsage')}
                                                {tr('punct.colon')}
                                                {amount.text}
                                                {missing > 0 &&
                                                    ' · ' + tr('relay.notReported') + ' ' + missing}
                                            </small>
                                        </summary>
                                        {assignments.map(a => (
                                            <p key={a.id}>
                                                <button onClick={() => D(a.id)}>
                                                    {a.key} · {a.title}
                                                </button>{' '}
                                                {states.get(a.id)!.label} ·{' '}
                                                {plainLine(works.get(a.id)!.reply) || '—'}
                                                {!scope.visible(a) && a.deliverables.length > 0 && (
                                                    <DeliverablePills a={a} />
                                                )}
                                            </p>
                                        ))}
                                    </details>
                                    {scope.multiple && (scope.all || scope.focus.round !== round) && (
                                        <button
                                            data-testid={'focus-round-' + round}
                                            onClick={() => {
                                                if (roundHistory.current) roundHistory.current.open = false;
                                                selectRound(
                                                    round === scope.latest.round
                                                        ? undefined
                                                        : { through: scope.latest.round, round },
                                                );
                                            }}
                                        >
                                            {tr('board3.focus', { n: round })}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </section>
                </details>
            )}
            {(isDraft || edit) && prefsRow}
        </>
    );
    const page = (
        <div
            className="taskpage"
            ref={recordPage}
            data-reviewing={isDraft || edit || undefined}
            onBlur={flush}
        >
            {!isDraft && !edit && scope.latest && (
                <header className="delivery-head">
                    <Tip text={tr('delivery.back')}>
                        <button
                            className="flow-icon"
                            type="button"
                            data-testid="evidence-back"
                            aria-label={tr('delivery.back')}
                            disabled={goalDirty || dirty || failed || deciding || !!choice}
                            onClick={back}
                        >
                            <Icon name="back" />
                        </button>
                    </Tip>
                    <b>{tr('delivery.evidence')}</b>
                </header>
            )}
            {!isDraft && !edit && management}
            {isDraft || edit ? (
                <TaskDraft
                    options={management}
                    draft={draft}
                    latestRound={scope.latest?.round}
                    coordinatorBusy={coordinatorBusy}
                    summarizing={summarizing}
                    goalDirty={goalDirty}
                    pendingDelivery={pendingDelivery}
                    withdrawable={!!withdrawalCommand}
                />
            ) : (
                <>
                    {(t.coordinator || delivs.length > 0) && (
                        <TaskResults
                            folded={!ended && !summary && !coordinatorBusy}
                            label={[
                                t.coordinator && tr('board.summaryTitle'),
                                delivs.length && tr('board.deliverables'),
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        >
                            {t.coordinator && (
                                <section className="panel tasksummary" data-testid="tasksummary">
                                    <IssueLines t={t} />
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
                                            thread={t.coordinator.thread}
                                            className="summary-preview"
                                            text={String(summary.data.text)}
                                        />
                                    ) : (
                                        <p className="muted">
                                            {coordinatorBusy
                                                ? summarizing
                                                    ? tr('board.coordinatorBusy', { island: coordName })
                                                    : tr('r6Board.reply')
                                                : t.reportToCoordinator
                                                  ? onlyHistory
                                                      ? scope.progress
                                                      : tr('board.coordinatorWaits', { island: coordName })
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
                                            {ended && !coordinatorBusy && (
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
                                            <details
                                                key={round}
                                                open={scope.past ? round === scope.focus.round : index === 0}
                                                data-round={round}
                                            >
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
                        </TaskResults>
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
                            {nextRound && <Capacity t={t} added={nextRound.assignments.length} />}
                            {nextParsed &&
                                !nextParsed.assignments.length &&
                                nextParsed.problems.map((m, n) => (
                                    <p role="alert" key={n}>
                                        {tr(m.code, m.args)}
                                    </p>
                                ))}
                            {!!nextRound?.reused.length && (
                                <p>{tr('task.reused', { keys: nextRound.reused.join(tr('punct.list')) })}</p>
                            )}
                            {nextRound && <PlanDiff current={[]} incoming={nextRound.assignments} s={s} />}
                            <div className="actions">
                                <button
                                    className="primary"
                                    disabled={
                                        !nextRound?.assignments.length ||
                                        !boardCapacity(t, nextRound.assignments.length).fits
                                    }
                                    onClick={openNext}
                                >
                                    {tr('task.nextPlanOpen')}
                                </button>
                                <button
                                    onClick={() =>
                                        decision(revision =>
                                            window.coop.task({
                                                op: 'skipPlan',
                                                task: t.id,
                                                turn: nextTurn,
                                                revision,
                                            }),
                                        )
                                    }
                                >
                                    {tr('task.nextPlanSkip')}
                                </button>
                            </div>
                        </HintBox>
                    )}
                    <div className="heading">
                        <h2>
                            {tr('board.assignments')} <small>{tr('board.openHint')}</small>
                        </h2>
                        {t.assignments.some(done) && (
                            <button
                                data-testid="rework-open"
                                aria-expanded={reworking}
                                onClick={() => setReworking(!reworking)}
                            >
                                {tr('rework.title')}
                                {completed && !reworking && ' · ' + completed.key}
                            </button>
                        )}
                        {!reworking && sourceThread && (
                            <button onClick={() => open(sourceThread.id, sourceThread.turn)}>
                                {tr('rework.talk')} · {completed?.key}
                            </button>
                        )}
                        {staged && (
                            <StatusBadge
                                tone="wait"
                                label={tr(t.toolPlan?.assignment ? 'roundTool.pending' : 'task.pendingPlan')}
                            />
                        )}
                        <button onClick={() => E(true)}>
                            {tr(
                                t.toolPlan?.assignment
                                    ? 'board.move'
                                    : staged
                                      ? 'task.nextRoundTitle'
                                      : 'task.editAssignments',
                            )}
                        </button>
                        {!staged && (
                            <>
                                <Capacity t={t} added={0} />
                                <Tip text={tr('task.addAssignment')}>
                                    <button
                                        type="button"
                                        className="flow-icon"
                                        aria-label={tr('task.addAssignment')}
                                        disabled={fullBoard}
                                        onClick={draft.add}
                                    >
                                        <Icon name="plus" />
                                    </button>
                                </Tip>
                            </>
                        )}
                    </div>
                    {reworking && (
                        <Rework
                            key={t.id}
                            initial={detail}
                            t={t}
                            s={s}
                            open={open}
                            files={have?.scope === fileScope ? have.files : undefined}
                            blocked={
                                staged
                                    ? 'rework.pending'
                                    : nextTurn || t.draftOffer
                                      ? 'task.reviewDraft'
                                      : pendingDelivery
                                        ? 'polish.pending'
                                        : goalDirty || deciding || failed || coordinatorBusy || choice
                                          ? 'polish.busy'
                                          : undefined
                            }
                            close={() => setReworking(false)}
                            stage={command =>
                                decision(async revision => {
                                    if (revision !== command.revision) throw Error(tr('cardPlan.stale'));
                                    await window.coop.task(command);
                                    setReworking(false);
                                    E(true);
                                })
                            }
                        />
                    )}
                    {choice ? (
                        <RecoveryPanel
                            key={JSON.stringify(choice)}
                            s={s}
                            t={t}
                            choice={choice}
                            close={() => choose(undefined)}
                            open={open}
                        />
                    ) : (
                        <IslandWaits s={s} t={t} states={states} choose={choose} />
                    )}

                    {cards(board, priority ? 'remaining' : undefined)}
                    <div className="taskmore">
                        <details>
                            <summary>
                                <b>{tr('board.usage')}</b>
                                <span
                                    title={
                                        [usageLine.title, estimated?.title].filter(Boolean).join(' · ') ||
                                        undefined
                                    }
                                >
                                    {usageLine.text}
                                    {estimated && ' · ' + estimated.text}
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
                                                    ...usageLabels(),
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
                        <BoardTimeline t={t} s={s} now={now} open={open} assignments={scope.assignments} />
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
            {!edit && t.reportError && <p role="alert">{fieldText(lang, t, 'reportError')}</p>}
        </div>
    );
    return (
        <div className="task-split">
            {page}
            {assignment && (
                <Details
                    key={assignment.id + fileScope}
                    a={assignment}
                    t={t}
                    s={s}
                    act={act}
                    open={open}
                    close={() => {
                        D('');
                        selected.current?.focus();
                    }}
                />
            )}
        </div>
    );
}
