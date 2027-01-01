import React, { useEffect, useRef, useState } from 'react';
import {
    APPROVAL_TIMEOUT_MS,
    collabDefaults,
    workerAccessLabel,
    type DelegationPreview,
    type LimitedDelegation,
} from '../shared/collab';
import { pendingDelivery } from '../shared/thread-lock';
import { agentFor, isAgy, isEndpoint } from '../shared/agents';
import { text, tr, effortLabel } from '../shared/i18n';
import { agyGroup, canRefresh, groupedUsage, stamp, wakeLabels, type QuotaWakeup } from '../shared/quota';
import { applicable, exhaustedWindow, supportsTimedResume } from '../shared/reset-once';
import {
    coordinationCandidate,
    recoveryLabels,
    type RecoveryRequest,
    type QueueEntry,
    type CoordinatorPreview,
    type RecoveryRow,
    type RecoveryPreview,
    type RecoverySettings,
} from '../shared/task-recovery';
import {
    blockers,
    current,
    done,
    pendingScope,
    status,
    statusLabel,
    type Assignment,
    type Task,
} from '../shared/tasks';
import type { Island, Snapshot } from '../shared/types';
import { taskRemoval } from '../shared/task-removal';
import { pendingRequest, threadWatch } from '../shared/watch';
import { deskTurn } from '../shared/activity';
import { assignmentUsage, overview, tokenSum } from '../shared/ledger';
import { ModelFields } from './model-fields';
import { QuotaTimers } from './quota-timers';
import { Hint, StatusBadge, toneOfAssignment, toneOfThread } from './status-badge';
import './task-recovery.css';

export function canDeleteTask(s: Snapshot, t: Task) {
    return taskRemoval(s, t).kind === 'delete';
}

const nameOf = (s: Snapshot, id: string) => s.settings.islands.find(i => i.id === id)?.name ?? id;
const join = (xs: string[]) => xs.join(tr('punct.list'));
function held(s: Snapshot, i: Island, model: string) {
    const q = s.quota?.[i.id];
    if (q && isAgy(i)) {
        const group = agyGroup(model);
        if (q.limitedGroups?.some(g => g === '*' || !group || g === group)) return true;
        if (group) return !!applicable(q, model).length;
        return !!groupedUsage(q, model)?.blocked;
    }
    if (
        q?.provider === 'claude' &&
        !q.rejectedReset &&
        [...q.windows, ...(q.unconfirmed ?? [])].some(exhaustedWindow)
    )
        return !!applicable(q, model).length;
    return !!s.quotaHolds?.includes(i.id);
}

export function wakeText(g: QuotaWakeup, name: string) {
    const line =
        g.status === 'scheduled' && g.at
            ? tr('wake.scheduled', { island: name, time: stamp(g.at) })
            : tr(wakeLabels[g.status]);
    return g.weekly && g.status !== 'weekly' ? tr('wake.weekly') + ' · ' + line : line;
}

export function boardState(s: Snapshot, t: Task, a: Assignment, overBudget = false) {
    const st = status(t, a),
        r = current(a),
        dest = a.recovery?.row.after ?? a;
    const scopeStop =
        st === 'stopped' &&
        r?.status === 'stopped' &&
        !t.halted &&
        !r.stopRequested &&
        r.errorMsg?.code === 'scope.pending';
    const scopeRequest = scopeStop ? pendingScope(t, a) : undefined;
    const scopeFollowup = scopeStop && !scopeRequest;
    const id = dest.island,
        island = s.settings.islands.find(i => i.id === id);
    const model = dest.model || island?.model || s.models?.[id]?.find(m => m.default)?.model || '';
    const th = r?.thread
        ? s.state.threads.find(
              th =>
                  th.id === r.thread &&
                  th.task === t.id &&
                  th.assignment === a.id &&
                  th.island === a.island &&
                  a.task === t.id &&
                  (t.project == null || th.project === t.project),
          )
        : undefined;
    // Only the display follows an early reservation/start. Keep st for actions,
    // review gates and recovery; the index owns those decisions.
    const turn = th && deskTurn(s, th);
    const resuming = !!(
        th &&
        turn &&
        !turn.prior &&
        !th.relayTo &&
        ['failed', 'auth', 'missing', 'stopped', 'paused'].includes(st) &&
        !scopeStop &&
        !t.halted &&
        pendingDelivery(s.state, th.id)?.state !== 'uncertain' &&
        (turn.preparing ||
            (turn.rows.length && !turn.end && (!turn.matches || s.busyThreads?.includes(th.id))))
    );
    const wake = s.quotaWakeups?.find(
        g => g.island === id && g.assignments.some(x => x.task === t.id && x.assignment === a.id),
    );
    const queued = st === 'ready' || st === 'queued';
    const login =
        st === 'auth' ||
        (!!s.loginBlocked?.includes(id) && (queued || st === 'paused')) ||
        (queued && wake?.manual === 'login');
    const needsSlot =
        queued && t.assignments.filter(x => current(x)?.status === 'running').length >= t.maxParallel;
    const quota =
        (st === 'paused' && th?.resetOnce?.state !== 'queued') ||
        (queued &&
            !needsSlot &&
            !overBudget &&
            (!!wake || (!!island && held(s, island, model)) || a.recovery?.row.action === 'resume'));
    const wait = st === 'blocked' ? blockers(t, a) : [];
    const view = (column: number, label: string, next = '', tone = toneOfAssignment(st)) => ({
        column,
        label,
        next,
        tone,
    });
    const label = statusLabel(s.settings.language, t, a);
    function display() {
        if (resuming) return view(1, tr('work.running'), '', toneOfThread({ state: 'running' }));
        if (st === 'done') return view(3, label);
        if (st === 'running' || st === 'verifying') return view(1, label);
        if (scopeRequest)
            return view(
                2,
                tr('scope.title') + ' · ' + tr('scope.pending'),
                scopeRequest.conflicts.length
                    ? tr('scope.conflict')
                    : tr('queue.until', { time: stamp(scopeRequest.expiresAt) }),
                { tone: 'wait' },
            );
        if (scopeFollowup) return view(2, label, tr('scope.followup'), { tone: 'wait' });
        if (
            st === 'stopped' &&
            !r?.stopRequested &&
            r?.errorMsg?.code === 'appClosed' &&
            r.failure?.progress === 'unknown'
        )
            return view(2, label, tr('recovery.unknown'), { tone: 'wait' });
        if (st === 'stopped')
            return view(
                !t.halted && t.assignments.some(b => !done(b) && b.dependsOn.includes(a.key)) ? 2 : 3,
                label,
                tr('board.staysStopped'),
            );
        if (st === 'review')
            return view(2, tr('task.manualReview'), tr('task.approve') + ' · ' + tr('task.requestChanges'));
        if (t.halted && (queued || st === 'blocked'))
            return view(2, tr('task.waiting'), tr('board.staysStopped'), toneOfAssignment('stopped'));
        if (st === 'stale') return view(2, tr('board.check'), tr('recovery.stale'), { tone: 'wait' });
        if (login) {
            const progress = !r
                ? tr('board.notStarted')
                : !r.failure || r.failure.progress === 'unknown'
                  ? tr('recovery.unknown')
                  : tr('board.' + r.failure.progress);
            const canResume = !!s.loginBlocked?.includes(id) || st === 'auth';
            const guide = canResume ? tr('board.loginGuide', { action: tr('board.login') }) : '';
            return view(2, tr('recovery.auth'), [progress, guide].filter(Boolean).join(' · '), {
                tone: 'wait',
            });
        }
        if (st === 'blocked')
            return view(0, tr('board.depends'), join(wait), { tone: 'quiet', icon: 'clock' });
        if (queued && overBudget)
            return view(
                2,
                tr('task.budgetExhausted'),
                tr('limit.budgetExhaustedRaiseTheLimitFirst'),
                toneOfAssignment(st, 'budget'),
            );
        if ((queued && needsSlot) || (st === 'paused' && th?.resetOnce?.state === 'queued'))
            return view(0, tr('board.slots'), tr('board.parallel', { n: t.maxParallel }), {
                tone: 'quiet',
                icon: 'clock',
            });
        if (quota) {
            const job = st === 'paused' ? th?.resetOnce : undefined;
            const automatic = job || wake?.status === 'scheduled' || wake?.status === 'checking';
            return view(
                automatic ? 0 : 2,
                tr('task.waitingForQuotaReset'),
                job
                    ? job.state === 'checking'
                        ? tr('limit.onceChecking')
                        : tr('limit.onceArmed', { time: stamp(job.at) })
                    : wake
                      ? wakeText(wake, island?.name ?? id)
                      : st === 'paused'
                        ? tr(th?.remote ? 'quota.resumeManually' : 'board.noSession')
                        : tr('quota.refreshQuota'),
                toneOfAssignment(st, 'quota'),
            );
        }
        if (queued) {
            if (!r && !t.autoDispatch) return view(2, tr('board.manual'), '', { tone: 'wait' });
            return view(0, a.recovery ? tr('flow.queued') : label, tr('task.autoDispatch'), {
                tone: 'quiet',
                icon: 'clock',
            });
        }
        const failure = r?.failure;
        return view(
            2,
            label,
            failure?.progress === 'unknown'
                ? tr('recovery.unknown')
                : failure && failure.reason !== 'work'
                  ? tr(recoveryLabels[failure.reason])
                  : tr(th?.remote ? 'board.keep' : 'board.noSession'),
        );
    }
    return {
        ...display(),
        id,
        model,
        th,
        st,
        resuming,
        login: login && !resuming,
        quota: quota && !resuming,
        wake,
        wait,
        scopeRequest,
        scopeFollowup,
        manual: !t.autoDispatch && !overBudget,
    };
}
export type BoardState = ReturnType<typeof boardState>;

// A ready graph node is not necessarily a decision for the user. Keep the
// compact board and inbox on the same budget, recovery and quota checks as Actions.
export function needsDispatch(t: Task, a: Assignment, v: BoardState) {
    return (
        t.phase === 'active' &&
        !t.halted &&
        !current(a) &&
        !a.recovery &&
        v.st === 'ready' &&
        v.column === 2 &&
        v.manual &&
        !v.quota &&
        !v.login &&
        !v.scopeRequest
    );
}

// Use the whole task for budget and dependency checks even when only one round is visible.
export function taskStates(s: Snapshot, t: Task, used?: number) {
    const capped = s.settings.budgetAction === 'stop';
    const overTask = capped && t.budget && (used ?? tokenSum(overview(t, s).at(-1)!.counts) ?? 0) > t.budget;
    return boardStates(
        s,
        t,
        a => !!(overTask || (capped && a.budget && (tokenSum(assignmentUsage(a, s).total) ?? 0) > a.budget)),
    );
}
// Use the same projection as the prerequisite card, not the scheduler's raw
// "ready" label. Resolve only one level so even a malformed cycle stays finite.
export function boardStates(s: Snapshot, t: Task, over: (a: Assignment) => boolean = () => false) {
    const states = new Map(
        t.assignments.map(a => {
            const v = boardState(s, t, a, over(a));
            const id = v.th?.id;
            let request = v.th && pendingRequest(s.inbox, v.th, current(a)?.id)?.kind;
            // The journal can lead the inbox by one update. Show the wait
            // immediately, but only a real inbox entry can supply an action.
            if (!request && v.column === 1 && v.th) {
                const turn = deskTurn(s, v.th);
                if (
                    !turn.end &&
                    turn.rows.some(e => e.kind === 'approval.requested' || e.kind === 'input.requested')
                ) {
                    const { state } = threadWatch(s, v.th, turn.rows.at(-1)!.at);
                    if (state === 'approval' || state === 'question') request = state;
                }
            }
            const receipt = id && pendingDelivery(s.state, id);
            if (receipt && receipt.state === 'uncertain') {
                v.column = 2;
                v.tone = { tone: 'wait' };
                v.label = tr('flow.uncertain');
                v.next = tr('recovery.unknown');
            } else if (request) {
                v.column = 2;
                v.next = '';
                v.tone = toneOfThread({ state: request });
                v.label = tr(request === 'approval' ? 'task.awaitingApproval' : 'chat.awaitingYourAnswer');
            }
            return [a.id, v] as const;
        }),
    );
    const byKey = new Map(t.assignments.map(a => [a.key, a]));
    for (const v of states.values()) {
        if (!v.wait.length) continue;
        v.next = join(
            v.wait.map(k => {
                const before = byKey.get(k);
                return before
                    ? k + ' · ' + (done(before) ? tr('worktree.merge') : states.get(before.id)!.label)
                    : k;
            }),
        );
    }
    return states;
}
export type RecoveryChoice = { island: string; assignment?: string; move?: boolean };
type Choose = (choice: RecoveryChoice) => void;

function loginHelp(i: Island) {
    const agent = agentFor(i.preset ?? i.provider);
    if (isEndpoint(i)) return tr('agents.checkKey');
    if (isAgy(i)) return tr('provider.antigravityIsNotSignedInRunAgy');
    return tr(agent?.account ?? (i.provider === 'acp' ? 'agents.acpLogin' : 'agents.login'), {
        name: i.name,
        cli: agent?.bin ?? i.provider,
    });
}

// Group across tasks only for islands that currently affect this board. A shared
// sign-in can also release already approved work that isn't a new preview row.
export function IslandWaits({
    s,
    t,
    states,
    choose,
}: {
    s: Snapshot;
    t: Task;
    states: Map<string, BoardState>;
    choose: Choose;
}) {
    const [expanded, setExpanded] = useState(false);
    const ids = new Set([...states.values()].filter(v => v.login || v.quota).map(v => v.id));
    if (t.halted || !ids.size) return null;
    const entries = s.state.tasks.flatMap(task =>
        task.phase !== 'active' || task.halted
            ? []
            : task.assignments.flatMap(a => {
                  if (!ids.has(a.recovery?.row.after.island ?? a.island)) return [];
                  const v = task.id === t.id ? states.get(a.id)! : boardState(s, task, a);
                  return v.login || v.quota ? [{ task, a, v }] : [];
              }),
    );
    const affected = s.settings.islands
        .filter(i => ids.has(i.id))
        .map(i => ({ i, rows: entries.filter(x => x.v.id === i.id) }))
        .filter(({ rows }) => rows.length);
    if (!affected.length) return null;
    return (
        <div className="island-waits">
            <button className="wait-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? '▾ ' : '▸ '}
                {affected
                    .map(({ i, rows }) => {
                        const login = rows.filter(x => x.v.login).length;
                        return [
                            i.name,
                            login && tr('recovery.auth') + ' ' + login,
                            rows.length > login &&
                                tr('task.waitingForQuotaReset') + ' ' + (rows.length - login),
                        ]
                            .filter(Boolean)
                            .join(' · ');
                    })
                    .join(' / ')}
            </button>
            {affected.map(({ i, rows }) => (
                <IslandWait key={i.id} s={s} i={i} rows={rows} choose={choose} />
            ))}
        </div>
    );
}

function IslandWait({
    s,
    i,
    rows,
    choose,
}: {
    s: Snapshot;
    i: Island;
    rows: { task: Task; a: Assignment; v: BoardState }[];
    choose: Choose;
}) {
    const [busy, B] = useState(false),
        [error, E] = useState('');
    const login = rows.filter(x => x.v.login),
        quota = rows.filter(x => x.v.quota && !x.v.login);
    const groups = [...new Set(quota.map(x => x.v.wake))];
    const q = s.quota?.[i.id],
        canRead = canRefresh(i);
    const refresh = async () => {
        if (busy) return;
        B(true);
        E('');
        try {
            await window.coop.quota(i.id, 'refresh');
        } catch (e) {
            E(String(e));
        } finally {
            B(false);
        }
    };
    const loginHold = s.loginBlocked?.includes(i.id) || login.some(x => x.v.st === 'auth');
    return (
        <section className="island-wait panel" data-island={i.id}>
            <header>
                <strong>{i.name}</strong>
                <small>{tr('board.count', { n: rows.length })}</small>
            </header>
            {!!login.length && (
                <div className="wait-line">
                    <StatusBadge tone="wait" small label={tr('recovery.auth') + ' · ' + login.length} />
                    <span>{loginHelp(i)}</span>
                    {loginHold && (
                        <button onClick={() => choose({ island: i.id })}>{tr('board.login')}</button>
                    )}
                </div>
            )}
            {groups.map(g => {
                const items = quota.filter(x => x.v.wake === g);
                const badge = g
                    ? tr('board.waitQueue')
                    : tr(items.every(x => !!x.v.th?.resetOnce) ? 'board.waitTurnArmed' : 'board.waitTurn');
                return (
                    <div className="wait-line" key={g ? g.status + g.at : 'turns'}>
                        <StatusBadge tone="hold" icon="clock" small label={badge + ' · ' + items.length} />
                        {g ? wakeText(g, i.name) : [...new Set(items.map(x => x.v.next))].join(' · ')}
                    </div>
                );
            })}
            <div className="wait-tools">
                <details>
                    <summary>{tr('board.assignments')}</summary>
                    {rows.map(({ task, a, v }) => (
                        <div key={a.id}>
                            {task.title} · <b>{a.key}</b> {a.title} · {v.label}
                        </div>
                    ))}
                </details>
                {(supportsTimedResume(i) || isAgy(i)) && (
                    <details>
                        <summary>{tr('limit.timers')}</summary>
                        <QuotaTimers s={s} island={i} />
                    </details>
                )}
                {canRead && (!loginHold || !!quota.length) && (
                    <button disabled={busy || groups.some(g => g?.status === 'checking')} onClick={refresh}>
                        {tr('quota.refreshQuota')}
                    </button>
                )}
            </div>
            {(error || q?.error || q?.errorMsg) && (
                <small role="alert">{error || text(s.settings.language, q!, 'error')}</small>
            )}
        </section>
    );
}

export function downstream(t: Task, ids: string[]) {
    if (t.halted || !t.autoDispatch) return [];
    const keys = new Set(t.assignments.filter(a => ids.includes(a.id)).map(a => a.key));
    const later: string[] = [];
    let size;
    do {
        size = keys.size;
        for (const a of t.assignments) {
            if (keys.has(a.key) || current(a) || done(a) || !a.dependsOn.some(key => keys.has(key))) continue;
            keys.add(a.key);
            later.push(a.key);
        }
    } while (keys.size !== size);
    return later;
}

const permissions = {
    ask: 'chat.askEachTime',
    read: 'chat.readOnly',
    full: 'chat.fullAccess',
    turbo: 'models.turbo',
};
function describe(s: Snapshot, o: RecoverySettings) {
    return [
        nameOf(s, o.island),
        o.model || tr('relay.default'),
        effortLabel(o.effort) || tr('relay.default'),
        tr(permissions[o.access]),
        o.mode,
        tr('chat.turnLimit') + tr('punct.colon') + (o.budget ?? tr('chat.noLimit')),
    ]
        .filter(Boolean)
        .join(' · ');
}
const blockedLabels = {
    auth: 'recovery.auth',
    manual: 'board.manual',
    busy: 'polish.busy',
    halted: 'inbox.stopped',
    receipt: 'polish.pending',
    approval: 'task.awaitingApproval',
    capability: 'board.incompatible',
};
const actionLabels = {
    dispatch: 'task.dispatch',
    continue: 'task.continueWork',
    relay: 'slash.handoff',
    resume: 'task.resume',
};

export function recoveryConsent(rows: RecoveryRow[], moving: boolean, full: string[], uncertain: string[]) {
    const included = rows.filter(r => !r.blocked);
    const needFull = included.filter(r => moving && r.after.permission === 'full').map(r => r.assignment);
    const needCheck = included.filter(r => r.progress === 'unknown').map(r => r.assignment);
    return {
        included,
        full: needFull,
        uncertain: needCheck,
        ready: needFull.every(id => full.includes(id)) && needCheck.every(id => uncertain.includes(id)),
    };
}

// This entry point only explains sign-in. Releasing existing work still requires
// the ordinary recovery preview and its separate explicit confirmation.
export function LoginDialog({
    s,
    island,
    close,
    open,
}: {
    s: Snapshot;
    island: Island;
    close: () => void;
    open: (id: string) => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [preview, setPreview] = useState(false);
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    return (
        <dialog
            className="m4dialog"
            aria-label={island.name + ' · ' + tr('delivery.login')}
            ref={dialog}
            onCancel={e => {
                e.preventDefault();
                if (!dialog.current?.querySelector('[aria-busy="true"]')) close();
            }}
        >
            <h2>
                {island.name} · {tr('delivery.login')}
            </h2>
            <p>{loginHelp(island)}</p>
            {preview ? (
                <RecoveryPanel
                    s={s}
                    close={close}
                    choice={{ island: island.id }}
                    open={id => {
                        close();
                        open(id);
                    }}
                />
            ) : (
                <>
                    <button onClick={close}>{tr('chat.close')}</button>{' '}
                    <button className="primary" onClick={() => setPreview(true)}>
                        {tr('board.login')}
                    </button>
                </>
            )}
        </dialog>
    );
}

export function RecoveryPanel({
    s,
    t,
    choice,
    close,
    open,
}: {
    s: Snapshot;
    t?: Task;
    choice: RecoveryChoice;
    close: () => void;
    open: (id: string) => void;
}) {
    const ref = useRef<HTMLElement>(null);
    const { island, assignment, move } = choice;
    const a = t?.assignments.find(x => x.id === assignment);
    const targets = s.settings.islands.filter(i => i.id !== island);
    const previous = a?.recovery?.row.after;
    const [target, T] = useState(targets.find(i => i.id === previous?.island)?.id ?? targets[0]?.id);
    const dest = targets.find(i => i.id === target);
    const [model, M] = useState(previous?.model ?? dest?.model ?? ''),
        [effort, F] = useState(previous?.effort ?? dest?.effort ?? '');
    const [preview, P] = useState<RecoveryPreview>(),
        [error, E] = useState(''),
        [busy, B] = useState(false),
        [accepted, A] = useState<number>();
    const [full, H] = useState<string[]>([]),
        [uncertain, U] = useState<string[]>([]);
    const lock = useRef(false);
    async function request() {
        if (lock.current) return;
        const req: RecoveryRequest = { island };
        if (assignment) req.assignments = [assignment];
        if (move) {
            if (!dest || !assignment) return;
            Object.assign(req, { target: dest.id, model, effort });
        }
        lock.current = true;
        B(true);
        E('');
        P(undefined);
        H([]);
        U([]);
        try {
            const p = await window.coop.previewRecovery(req);
            if (assignment && !p.rows.some(row => row.assignment === assignment)) E(tr('recovery.stale'));
            else P(p);
        } catch (e) {
            E(String(e));
        } finally {
            lock.current = false;
            B(false);
        }
    }
    useEffect(() => {
        ref.current?.focus();
        ref.current?.scrollIntoView({ block: 'nearest' });
        if (!move) void request();
    }, []);
    const rows = preview?.rows ?? [];
    const consent = recoveryConsent(rows, !!move, full, uncertain);
    const ids = consent.included.map(r => r.assignment);
    const tasks = s.state.tasks.filter(task => rows.some(row => row.task === task.id));
    // Existing recovery intents are not returned in a login preview. They
    // remain queued and advance on the same release, not another submission.
    const queued =
        !assignment && preview
            ? s.state.tasks.flatMap(task =>
                  task.halted
                      ? []
                      : task.assignments
                            .filter(
                                a =>
                                    a.recovery &&
                                    !a.recovery.stale &&
                                    !done(a) &&
                                    preview.islands.includes(a.recovery.row.after.island),
                            )
                            .map(a => task.title + ' · ' + a.key),
              )
            : [];
    const stale = rows.some(row => {
        const item = tasks
            .find(task => task.id === row.task)
            ?.assignments.find(item => item.id === row.assignment);
        return (
            !item ||
            done(item) ||
            current(item)?.id !== row.attempt ||
            current(item)?.turns.at(-1) !== row.turn
        );
    });
    async function send() {
        if (!preview || lock.current || !consent.ready || stale) return;
        lock.current = true;
        B(true);
        E('');
        try {
            const accepted = await window.coop.confirmRecovery({
                token: preview.token,
                confirmed: true,
                full: consent.full,
                uncertain: consent.uncertain,
            });
            A(accepted.length);
            P(undefined);
        } catch (e) {
            P(undefined);
            E(String(e));
        } finally {
            lock.current = false;
            B(false);
        }
    }
    function toggle(xs: string[], id: string) {
        return xs.includes(id) ? xs.filter(x => x !== id) : [...xs, id];
    }
    const title = move
        ? tr('board.move') + ' ' + a?.key
        : assignment
          ? tr('board.check') + ' ' + a?.key
          : tr('board.login');
    return (
        <section
            className="recovery-panel panel"
            aria-busy={busy}
            tabIndex={-1}
            ref={ref}
            onKeyDown={e => {
                if (e.key === 'Escape' && !busy) close();
            }}
        >
            <header>
                <h3>
                    {title} · {nameOf(s, island)}
                </h3>
                <button disabled={busy} onClick={close}>
                    {tr(accepted === undefined ? 'tray.cancel' : 'chat.close')}
                </button>
            </header>
            {accepted !== undefined ? (
                <StatusBadge tone="done" role="status" label={tr('board.accepted', { n: accepted })} />
            ) : (
                <>
                    {move && (
                        <div className="recovery-destination">
                            <p className="recovery-hint">{tr('board.moveHint')}</p>
                            <label>
                                {tr('chat.relayToAnotherIsland')}
                                <select
                                    disabled={busy}
                                    value={target}
                                    onChange={e => {
                                        const i = targets.find(x => x.id === e.target.value)!;
                                        T(i.id);
                                        M(i.model || '');
                                        F(i.effort || '');
                                        P(undefined);
                                        E('');
                                    }}
                                >
                                    {targets.map(i => (
                                        <option key={i.id} value={i.id}>
                                            {i.name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {dest && (
                                <ModelFields
                                    key={target}
                                    s={s}
                                    island={dest}
                                    model={model}
                                    effort={effort}
                                    disabled={busy}
                                    labels
                                    probe={false}
                                    onChange={(m, f) => {
                                        M(m);
                                        F(f);
                                        P(undefined);
                                        E('');
                                    }}
                                />
                            )}
                        </div>
                    )}
                    {preview && (
                        <>
                            {!assignment && (
                                <Hint tone="wait">
                                    {tr('board.shared')} {join(preview.islands.map(id => nameOf(s, id)))}
                                </Hint>
                            )}
                            {!!queued.length && (
                                <small>
                                    {tr('plan.queued')}
                                    {tr('punct.colon')}
                                    {join(queued)}
                                </small>
                            )}
                            {rows.map(row => {
                                const id = row.assignment,
                                    task = tasks.find(task => task.id === row.task),
                                    item = task?.assignments.find(item => item.id === id);
                                const thread = item && current(item)?.thread;
                                const before = describe(s, row.before),
                                    after = describe(s, row.after);
                                return (
                                    <article key={id}>
                                        <strong>
                                            {task?.title} · {item?.key} {item?.title}
                                        </strong>
                                        <div>
                                            {tr(recoveryLabels[row.reason])} ·{' '}
                                            {tr(
                                                row.progress === 'unknown'
                                                    ? 'recovery.unknown'
                                                    : 'board.' + row.progress,
                                            )}
                                            {thread && (
                                                <button onClick={() => open(thread)}>
                                                    {tr('inbox.openThread')}
                                                </button>
                                            )}
                                        </div>
                                        <small>
                                            {before}
                                            {(move || before !== after) && (
                                                <>
                                                    {' '}
                                                    → <b>{after}</b>
                                                </>
                                            )}
                                        </small>
                                        {!!item?.writeScope.length && (
                                            <small>
                                                {tr('task.writablePaths')} · {join(item.writeScope)}
                                            </small>
                                        )}
                                        {row.blocked ? (
                                            <Hint tone="soft">
                                                {tr('board.skipped')} · {tr(blockedLabels[row.blocked])}
                                            </Hint>
                                        ) : (
                                            <b>
                                                {tr(actionLabels[row.action])}
                                                {row.action === 'continue' ? ' · ' + tr('board.keep') : ''}
                                            </b>
                                        )}
                                        {consent.full.includes(id) && (
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={full.includes(id)}
                                                    disabled={busy}
                                                    onChange={() => H(toggle(full, id))}
                                                />
                                                {tr('board.accept', {
                                                    key: item?.key ?? '',
                                                    island: nameOf(s, row.after.island),
                                                    access: tr(permissions[row.after.access]),
                                                })}
                                            </label>
                                        )}
                                        {consent.uncertain.includes(id) && (
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={uncertain.includes(id)}
                                                    disabled={busy}
                                                    onChange={() => U(toggle(uncertain, id))}
                                                />
                                                {tr('board.ack')}
                                            </label>
                                        )}
                                    </article>
                                );
                            })}
                            {tasks.map(task => {
                                const later = downstream(task, ids);
                                return later.length ? (
                                    <small key={task.id}>
                                        {task.title} · {tr('board.later')}
                                        {tr('punct.colon')}
                                        {join(later)}
                                    </small>
                                ) : null;
                            })}
                            <small>{tr('board.filesStay')}</small>
                        </>
                    )}
                    {(error || stale) && (
                        <Hint tone="wait" role="alert">
                            {error || tr('recovery.stale')}
                        </Hint>
                    )}
                    <div className="actions">
                        {(!preview || stale || !ids.length) && (
                            <button disabled={busy || (move && !dest)} onClick={request}>
                                {tr(move && !preview ? 'board.preview' : 'board.check')}
                            </button>
                        )}
                        {preview && !stale && (!assignment || !!ids.length) && (
                            <button className="primary" disabled={busy || !consent.ready} onClick={send}>
                                {move
                                    ? title + ' → ' + nameOf(s, target)
                                    : ids.length
                                      ? tr('board.retry', { n: ids.length })
                                      : tr('board.login')}
                            </button>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}

// Scope cards never call decide(): live approvals stay on their original thread.
// Only the main-window task channel can fetch a retained prompt or spend its token.
function useQueueAction() {
    const lock = useRef(false);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState('');
    async function run(fn: () => Promise<void>) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError('');
        try {
            await fn();
        } catch (e) {
            setError(String(e));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }
    return { busy, run, error: error && <small role="alert">{error}</small> };
}
function ConfirmOnce({
    full,
    disabled,
    label,
    send,
}: {
    full: boolean;
    disabled: boolean;
    label: string;
    send: () => void;
}) {
    const [ack, setAck] = useState(false);
    return (
        <>
            {full && (
                <label>
                    <input
                        type="checkbox"
                        checked={ack}
                        disabled={disabled}
                        onChange={e => setAck(e.target.checked)}
                    />
                    {tr('recovery.full')}
                </label>
            )}
            <button type="button" className="primary" disabled={disabled || (full && !ack)} onClick={send}>
                {label}
            </button>
        </>
    );
}
const workerBlock = {
    quota: 'task.waitingForQuotaReset',
    auth: 'recovery.auth',
    budget: 'task.budgetExhausted',
    halted: 'inbox.stopped',
    slots: 'board.slots',
    duplicate: 'polish.pending',
    workspace: 'polish.busy',
};
type OpenThread = (thread: string) => void;

function WorkerRequest({ s, row, open }: { s: Snapshot; row: QueueEntry; open?: OpenThread }) {
    const { busy, run, error } = useQueueAction();
    const [preview, show] = useState<DelegationPreview>();
    const live = row.state === 'awaiting_approval',
        stale = row.state === 'stale';
    const assignment = s.state.tasks
        .find(t => t.id === row.task)
        ?.assignments.find(a => a.id === row.assignment);
    const project = s.state.projects.find(p => p.id === row.project);
    const island = s.settings.islands.find(i => i.id === row.toIsland);
    const state = live
        ? 'task.awaitingApproval'
        : stale
          ? 'recovery.stale'
          : row.state === 'expired_retained'
            ? 'chat.expired'
            : 'kind.interrupted';
    const deadline = live ? row.createdAt + APPROVAL_TIMEOUT_MS : row.expiresAt;
    const confirm = () =>
        run(async () => {
            if (!preview?.token) return;
            show(undefined);
            const { worker } = await window.coop.task({
                op: 'queue',
                action: 'confirmWorker',
                confirmation: {
                    token: preview.token,
                    confirmed: true,
                    ...(preview.requiresFullConfirm && { confirmFull: true }),
                },
            });
            open?.(worker);
        });
    return (
        <article className="queue-item">
            <div className="queue-line">
                <strong>
                    {assignment && assignment.key + ' · '}
                    {tr('collab.fromTo', { from: nameOf(s, row.fromIsland), to: nameOf(s, row.toIsland) })}
                </strong>
                <StatusBadge tone="wait" label={tr(state)} />
                <small>
                    {tr(live ? 'queue.until' : 'queue.retained', { time: stamp(deadline) })} ·{' '}
                    {row.id.slice(0, 8)}
                </small>
                {open && (
                    <button type="button" onClick={() => open(row.parentThread)}>
                        {tr('inbox.openThread')}
                    </button>
                )}
                {!live && (
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                            run(async () => {
                                show(undefined);
                                show(
                                    await window.coop.task({
                                        op: 'queue',
                                        action: 'previewWorker',
                                        id: row.id,
                                    }),
                                );
                            })
                        }
                    >
                        {tr(preview ? 'files.refresh' : 'board.preview')}
                    </button>
                )}
            </div>
            {live && (
                <small>
                    {[
                        row.options.model || tr('relay.default'),
                        effortLabel(row.options.effort),
                        tr(workerAccessLabel(row.options.permission, island?.provider)),
                        ...(assignment?.writeScope ?? []),
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                </small>
            )}
            {preview && (
                <>
                    <strong>{preview.title}</strong>
                    <div>
                        {describe(s, {
                            ...preview.options,
                            budget:
                                preview.options.budget === undefined
                                    ? island?.turnBudget?.[preview.options.effort]
                                    : preview.options.budget,
                            island: row.toIsland,
                            access:
                                island?.provider === 'acp' && preview.options.permission === 'full'
                                    ? 'turbo'
                                    : preview.options.permission,
                        })}
                    </div>
                    <small>
                        {[assignment?.worktree?.folder || project?.path, ...(project?.extra ?? [])]
                            .filter(Boolean)
                            .join(' · ')}
                    </small>
                    {!!assignment?.writeScope.length && (
                        <small>
                            {tr('task.writablePaths')} · {join(assignment.writeScope)}
                        </small>
                    )}
                    <pre>{preview.prompt}</pre>
                    {preview.blocked ? (
                        <Hint tone="wait">
                            {tr(workerBlock[preview.blocked])}
                            {preview.resetsAt ? ' · ' + stamp(preview.resetsAt) : ''} · {tr('queue.manual')}
                        </Hint>
                    ) : preview.state === 'stale' ? (
                        <Hint tone="wait">
                            {tr(preview.staleReason === 'owner_closed' ? 'queue.closed' : 'recovery.stale')}
                        </Hint>
                    ) : (
                        <small>{tr('queue.once')}</small>
                    )}
                    <div className="queue-line">
                        {preview.token && (
                            <ConfirmOnce
                                key={preview.token}
                                full={preview.requiresFullConfirm}
                                disabled={busy || Date.now() >= deadline}
                                label={tr('queue.confirm')}
                                send={confirm}
                            />
                        )}
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                                run(async () => {
                                    await window.coop.task({
                                        op: 'queue',
                                        action: 'cancelWorker',
                                        id: row.id,
                                    });
                                    show(undefined);
                                })
                            }
                        >
                            {tr('queue.withdraw')}
                        </button>
                        <button type="button" disabled={busy} onClick={() => show(undefined)}>
                            {tr('chat.close')}
                        </button>
                    </div>
                </>
            )}
            {error}
        </article>
    );
}
function CoordinatorResume({
    t,
    s,
    open,
    choose,
}: {
    t: Task;
    s: Snapshot;
    open: OpenThread;
    choose: (c: RecoveryChoice) => void;
}) {
    const { busy, run, error } = useQueueAction();
    const [preview, show] = useState<CoordinatorPreview>();
    const co = t.coordinator!,
        id = co.island;
    const login = s.loginBlocked?.includes(id),
        island = s.settings.islands.find(i => i.id === id);
    const quota = island && held(s, island, co.options.model);
    const blocked = !!(
        t.halted ||
        co.planning ||
        s.busyThreads?.includes(co.thread!) ||
        login ||
        quota ||
        pendingDelivery(s.state, co.thread!) ||
        pendingRequest(s.inbox, co.thread!) ||
        s.delegationQueue?.some(d => d.parentThread === co.thread)
    );
    const confirm = () =>
        run(async () => {
            if (!preview) return;
            show(undefined);
            await window.coop.task({
                op: 'queue',
                action: 'confirmCoordinator',
                token: preview.token,
                confirmed: true,
                ...(preview.settings.permission === 'full' && { confirmFull: true }),
            });
            open(co.thread!);
        });
    return (
        <article className="queue-item">
            <div className="queue-line">
                <strong>{tr('board.coordinatorIs', { island: nameOf(s, id) })}</strong>
                {blocked && !login && !quota && (
                    <small>
                        {tr(s.busyThreads?.includes(co.thread!) ? 'polish.busy' : 'polish.pending')}
                    </small>
                )}
                {login ? (
                    <button type="button" onClick={() => choose({ island: id })}>
                        {tr('board.login')}
                    </button>
                ) : quota ? (
                    <>
                        <span>{tr('task.waitingForQuotaReset')}</span>
                        {canRefresh(island) && (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => run(() => window.coop.quota(id, 'refresh'))}
                            >
                                {tr('quota.refreshQuota')}
                            </button>
                        )}
                    </>
                ) : null}
                <button
                    type="button"
                    disabled={busy || blocked}
                    onClick={() =>
                        run(async () => {
                            show(undefined);
                            show(
                                await window.coop.task({
                                    op: 'queue',
                                    action: 'previewCoordinator',
                                    task: t.id,
                                }),
                            );
                        })
                    }
                >
                    {tr('queue.resume')}
                </button>
            </div>
            {preview && (
                <>
                    <small>{describe(s, preview.settings)}</small>
                    <pre>{preview.prompt}</pre>
                    <div className="queue-line">
                        <ConfirmOnce
                            key={preview.token}
                            full={preview.settings.permission === 'full'}
                            disabled={busy || blocked}
                            send={confirm}
                            label={tr('task.confirm')}
                        />
                        <button type="button" disabled={busy} onClick={() => show(undefined)}>
                            {tr('tray.cancel')}
                        </button>
                    </div>
                </>
            )}
            {error}
        </article>
    );
}

// Preview IDs are not grants. Keep one reference per task across board navigation in this window.
const proposalIds = new Map<string, string>();
function ScopePreview({ s, t, rows }: { s: Snapshot; t: Task; rows: Assignment[] }) {
    const { busy, run, error } = useQueueAction();
    const [pick, setPick] = useState(''),
        [scope, setScope] = useState<LimitedDelegation>();
    const a = rows.find(a => a.id === pick) ?? rows[0];
    const island = s.settings.islands.find(i => i.id === a?.island);
    const model = a?.model || island?.model;
    const refresh = async (id: string) => {
        const value = await window.coop.task({ op: 'queue', action: 'scopeStatus', id });
        setScope(value);
        if (value.state !== 'pending') proposalIds.delete(t.id);
    };
    useEffect(() => {
        const key = proposalIds.get(t.id);
        if (key) void run(() => refresh(key));
    }, [t.id]);
    useEffect(() => {
        if (scope?.state !== 'pending') return;
        const timer = window.setTimeout(
            () => void run(() => refresh(scope.id)),
            Math.max(0, scope.expiresAt - Date.now()),
        );
        return () => window.clearTimeout(timer);
    }, [scope]);
    const pending = scope?.state === 'pending';
    return (
        <article className="queue-item">
            <small>{tr('queue.scope')}</small>
            {!pending && a && island && model && (
                <div className="queue-line">
                    <select
                        aria-label={tr('task.title')}
                        value={a.id}
                        onChange={e => setPick(e.target.value)}
                    >
                        {rows.map(item => (
                            <option key={item.id} value={item.id}>
                                {item.key} · {item.title}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                            run(async () => {
                                const value = await window.coop.task({
                                    op: 'queue',
                                    action: 'previewScope',
                                    scope: {
                                        task: t.id,
                                        assignment: a.id,
                                        island: a.island,
                                        model,
                                        paths: a.writeScope,
                                        ceiling: a.permission === 'read' ? 'read' : 'ask',
                                        expiresAt: Date.now() + 3600000,
                                    },
                                });
                                proposalIds.set(t.id, value.id);
                                setScope(value);
                            })
                        }
                    >
                        {tr('board.preview')}
                    </button>
                </div>
            )}
            {scope && (
                <>
                    <div>
                        {[
                            t.title,
                            t.assignments.find(x => x.id === scope.assignment)?.key,
                            nameOf(s, scope.island),
                            scope.model,
                            tr(permissions[scope.ceiling]),
                            tr('queue.until', { time: stamp(scope.expiresAt) }),
                        ].join(' · ')}
                    </div>
                    <small>
                        {tr('task.writablePaths')} · {join(scope.paths)}
                    </small>
                    {pending ? (
                        <div className="queue-line">
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => run(() => refresh(scope.id))}
                            >
                                {tr('board.check')}
                            </button>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                    run(async () => {
                                        setScope(
                                            await window.coop.task({
                                                op: 'queue',
                                                action: 'revokeScope',
                                                id: scope.id,
                                            }),
                                        );
                                        proposalIds.delete(t.id);
                                    })
                                }
                            >
                                {tr('collab.revoke')}
                            </button>
                        </div>
                    ) : (
                        <small role="status">
                            {tr(
                                scope.state === 'revoked'
                                    ? 'queue.revoked'
                                    : scope.state === 'expired'
                                      ? 'chat.expired'
                                      : 'recovery.stale',
                            )}
                        </small>
                    )}
                </>
            )}
            {error}
        </article>
    );
}
export function QueueBoard({
    s,
    t,
    project,
    open,
    choose,
}: {
    s: Snapshot;
    t?: Task;
    project: string;
    open?: OpenThread;
    choose?: (c: RecoveryChoice) => void;
}) {
    const workers =
        s.delegationQueue?.filter(
            d =>
                d.project === project &&
                (!d.task || d.task === t?.id) &&
                (open || d.state !== 'awaiting_approval'),
        ) ?? [];
    const active = t?.phase === 'active' && !t.halted;
    const co =
        active &&
        t.coordinator?.thread &&
        !t.roundDraft &&
        !t.roundPreview &&
        !t.draftOffer &&
        t.assignments.some(a => coordinationCandidate(t, a));
    const rows =
        active && (s.settings.collab ?? collabDefaults).enabled
            ? t.assignments.filter(
                  a =>
                      !done(a) &&
                      !a.recovery &&
                      !current(a)?.stopRequested &&
                      a.writeScope.length &&
                      (a.model || s.settings.islands.find(i => i.id === a.island)?.model),
              )
            : [];
    if (!workers.length && !co && !rows.length) return null;
    return (
        <details className="queue-board panel" open={workers.length > 0 || undefined}>
            <summary>
                {tr('queue.title')}
                {workers.length ? ' · ' + tr('collab.workers', { n: workers.length }) : ''}
            </summary>
            {workers.map(row => (
                <WorkerRequest key={row.id + row.state} s={s} row={row} open={open} />
            ))}
            {co && open && choose && <CoordinatorResume t={t} s={s} open={open} choose={choose} />}
            {!!rows.length && t && <ScopePreview s={s} t={t} rows={rows} />}
        </details>
    );
}
