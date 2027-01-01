import { issueStatus } from '../shared/task-issues';
import { effortName } from '../shared/agents';
import { planCapability, planConfig } from '../shared/task-plan-blocks';
import { boardCapacity } from '../shared/task-flow';
import { pendingRows } from '../shared/task-plan-diff';
import { delegationAccess } from '../shared/collab';
import { combine, ledger, tokenSum } from '../shared/ledger';
import { replayEstimates } from '../shared/log-memory';
import {
    assignmentRounds,
    blockers,
    current,
    status,
    taskThreadLog,
    type Assignment,
    type Input,
    type Task,
} from '../shared/tasks';
import { removalPending, type Event, type Options, type Provider, type Thread } from '../shared/types';
import { watch } from '../shared/watch';
import { publicText } from './collab-mcp';
import type { Service } from './service';
import { check } from './store';

export type TaskQuery = {
    task?: string;
    round?: 'current' | number;
    assignment?: string;
    keys?: string[];
    summary?: boolean;
    page?: number;
};

// Page the projection, never the task or its aggregate decisions. Old calls
// with no page still get every matching row in board order.
export function taskPage(query: TaskQuery, count: number) {
    check(!query.summary || query.page === undefined, 'Invalid summary page');
    const start = query.page === undefined ? 0 : (query.page - 1) * 16;
    const end = query.summary ? 0 : query.page === undefined ? count : start + 16;
    const info =
        query.page === undefined ? {} : { page: query.page, nextPage: end < count ? query.page + 1 : null };
    return { start, end, info };
}

export function taskSlots(t: Task) {
    const running = t.assignments.filter(a => current(a)?.status === 'running').length;
    return { limit: t.maxParallel, running, available: Math.max(0, t.maxParallel - running) };
}

export function taskSummary(t: Task, caller: Thread, asOf: number, rounds = assignmentRounds(t)) {
    check(t.project === caller.project, 'Task not found');
    const draft = t.phase === 'draft';
    const count = draft ? (t.draft?.assignments.length ?? 0) : t.assignments.length;
    return {
        task: t.id,
        title: publicText(t.title),
        ...issueStatus(t),
        phase: t.phase,
        revision: t.planRevision ?? 0,
        coordinator: t.coordinator?.thread === caller.id,
        submitted: draft && !!t.draftTurn,
        halted: !!t.halted,
        count,
        asOf,
        currentRound: draft ? null : (rounds[0]?.round ?? null),
        currentRoundInferred: !draft && !!rounds[0]?.assignments.some(a => !a.round),
        currentCount: draft ? count : (rounds[0]?.assignments.length ?? 0),
        coordinatorIsland: t.coordinator?.island ?? null,
        coordinatorPermission: t.coordinator?.options.permission ?? null,
        codexFast: !!t.codexFast,
        capacity: boardCapacity(
            t,
            draft
                ? (t.draft?.assignments.filter(a => !t.draftExcluded?.includes(a.key)).length ?? 0)
                : t.roundDraft
                  ? pendingRows(t, t.roundDraft).length
                  : (t.roundPreview?.assignments.length ?? 0),
        ),
        slots: taskSlots(t),
    };
}

// Use the same legacy grouping as the board. Preserve board order, not the
// newest-first order of the group headers. Draft rows have no stable ID yet.
export function selectTaskRows(t: Task, query: TaskQuery, rounds = assignmentRounds(t)) {
    const byRow = new Map<Assignment, number>();
    for (const group of rounds) for (const a of group.assignments) byRow.set(a, group.round);
    const rows: { input: Input; approved?: Assignment; round: number | null; state: string }[] = [];
    const matches = (input: Input) => !query.keys || query.keys.includes(input.key);
    if (t.phase === 'draft') {
        if (query.assignment || typeof query.round === 'number') return rows;
        for (const input of t.draft?.assignments ?? []) {
            if (!matches(input)) continue;
            rows.push({
                input,
                round: null,
                state: t.draftExcluded?.includes(input.key) ? 'excluded' : 'draft',
            });
        }
    } else {
        const wanted = query.round === 'current' ? rounds[0]?.round : query.round;
        for (const a of t.assignments) {
            const round = byRow.get(a) ?? null;
            if (
                (wanted !== undefined && round !== wanted) ||
                (query.assignment !== undefined && query.assignment !== a.id) ||
                !matches(a)
            )
                continue;
            rows.push({ input: a, approved: a, round, state: status(t, a) });
        }
    }
    return rows;
}

// An island has no independent capacity setting. Count project board states,
// routing a queued transfer to its destination, without running the scheduler.
export function islandWaiting(tasks: Task[], project: string) {
    const counts = new Map<string, number>();
    for (const t of tasks) {
        if (t.project !== project || t.phase !== 'active') continue;
        for (const a of t.assignments) {
            if (!['queued', 'ready', 'blocked', 'paused'].includes(status(t, a))) continue;
            const id = a.recovery?.row.after.island ?? a.island;
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
    }
    return counts;
}

// Only use linked local conversations. Old attempts still count for budgets,
// but are never candidates for the current attempt's settings or progress.
export function conversations(s: Service, t: Task) {
    const owners = new Map<string, Assignment>();
    for (const a of t.assignments)
        if (a.task === t.id)
            for (const attempt of a.attempts) if (attempt.thread) owners.set(attempt.thread, a);
    const linked = new Map<string, Thread>();
    for (const th of s.db.state.threads) {
        if (
            th.project !== t.project ||
            th.task !== t.id ||
            th.delegatedFrom ||
            th.council ||
            removalPending(s.db.state, th.id)
        )
            continue;
        if (
            th.role === 'coordinator'
                ? th.id === t.coordinator?.thread && th.island === t.coordinator.island && !th.assignment
                : th.assignment && owners.get(th.id)?.id === th.assignment
        )
            linked.set(th.id, th);
    }
    return linked;
}

export function assignmentThread(linked: Map<string, Thread>, a?: Assignment) {
    const r = a && current(a);
    const th = r && linked.get(r.thread);
    return th && th.island === a?.island && th.assignment === a.id && !th.relayTo ? th : undefined;
}

function usage(rows: Event[]) {
    const { total, missing, turns, changes } = ledger(rows);
    let lastUsageAt: number | null = null;
    for (let i = rows.length - 1; i >= 0; i--) {
        const e = rows[i];
        if (
            e.kind === 'usage' &&
            e.turnId &&
            turns.has(e.turnId) &&
            !e.data.unreported &&
            tokenSum(e.data.reported ?? (e.data.estimated ? {} : e.data)) != null
        ) {
            lastUsageAt = e.at;
            break;
        }
    }
    return { total, missing, lastUsageAt, changes };
}

function budget(cap: number | null | undefined, entries: ReturnType<typeof usage>[]) {
    const times = entries.flatMap(e => (e.lastUsageAt === null ? [] : [e.lastUsageAt]));
    return {
        cap: cap ?? null,
        usedTokens: tokenSum(combine(entries.map(e => e.total))) ?? null,
        missingTurns: entries.reduce((n, e) => n + e.missing, 0),
        lastUsageAt: times.length ? Math.max(...times) : null,
    };
}

const modelName = (v: unknown) =>
    typeof v === 'string' && v.trim() && v.length <= 200 && v !== '<synthetic>' ? publicText(v) : null;

// The local catalog can rule out a tier for a known route. It cannot confirm
// what the provider sent or served, nor prove that an unknown model lacks it.
export function catalogFast(s: Service, island: string, model?: string) {
    return planCapability({ settings: s.db.settings, models: s.models }, island, model);
}

function access(o: Pick<Options, 'permission' | 'mode'>, provider?: Provider) {
    const permission = provider ? delegationAccess(provider, o) : null;
    return provider === 'acp' && permission === 'full' ? 'turbo' : permission;
}

function settings(
    o: Pick<Options, 'effort' | 'permission' | 'mode'> & { model?: string; fast?: boolean },
    provider?: Provider,
) {
    return {
        model: modelName(o.model),
        effort: effortName(o.effort) ? publicText(o.effort) : null,
        permission: publicText(o.permission),
        mode: o.mode ? publicText(o.mode) : null,
        access: access(o, provider),
        fast: !!o.fast,
    };
}

// The journal's model event is provider-specific. Codex emits the requested
// model in preference to the handshake value, even when the two disagree.
// A turn.started effort is local. A context model may outlive its turn.
function evidence(events: Event[], provider: Provider | undefined, options?: Options) {
    type Fact<T> = { value: T; source: string; at: number };
    let model: Fact<string> | null = null,
        effort: Fact<string> | null = null,
        fast: Fact<boolean> | null = null;
    for (const { kind, data, at } of events) {
        if (kind !== 'model' || data.parent || !provider) continue;
        // ACP selection events replace the previous pair, not a partial patch.
        if (provider === 'acp') model = effort = null;
        const name = modelName(data.name);
        if (!name || name === '[redacted]') continue;
        const source =
            provider === 'claude'
                ? data.source === 'claude-message'
                    ? 'claude-message'
                    : 'claude-init'
                : provider === 'acp'
                  ? 'acp-selection'
                  : 'codex-session';
        if (provider !== 'codex' || options?.model === '') model = { value: name, source, at };
        if (effortName(data.effort) && publicText(data.effort) === data.effort)
            effort = { value: data.effort, source, at };
        if (provider !== 'acp' && typeof data.fast === 'boolean') fast = { value: data.fast, source, at };
    }
    return { model, effort, fast };
}

// Internal evidence only. Do not serialize runs, watch labels or journal rows.
export function taskTurn(s: Service, th: Thread | undefined, turn: string | undefined, asOf: number) {
    const run = th && s.active.get(th.id);
    const live =
        run &&
        turn &&
        run.thread === th &&
        run.island.id === th.island &&
        run.localTurn === turn &&
        !run.n.ended
            ? run
            : undefined;
    const rows =
        th && turn && (!run || live)
            ? (s.db.logs[th.id] ?? []).filter(e => e.threadId === th.id && e.turnId === turn)
            : [];
    const start = rows.find(e => e.kind === 'turn.started' && (!e.data.task || e.data.task === th?.task));
    // The monitor uses turn.started as an initial quiet-time baseline. It is
    // not progress. Neither the monitor label nor event data belongs in MCP.
    const progress =
        start &&
        th &&
        watch(rows, asOf, s.monitor.minute, !!live, {
            effort: th.options.effort,
            quietMinutes: s.db.settings.islands.find(i => i.id === th.island)?.quietMinutes,
            loopRepeats: s.db.settings.loopRepeats,
            waitUntil: s.monitor.waits[th.id],
            work: s.work(th.id),
            contactAt: s.monitor.lastContact[th.id],
        });
    // watch stops at turn.ended, but output or a work lifecycle change may
    // arrive later. Keep the real terminal state; extend only progress.
    const end = rows.findIndex(e => e.kind === 'turn.ended');
    const latest =
        progress &&
        end >= 0 &&
        rows
            .slice(end + 1)
            .some(
                e =>
                    e.kind === 'work.updated' ||
                    e.kind === 'tool.output' ||
                    e.kind === 'tool.done' ||
                    e.kind.startsWith('approval.') ||
                    e.kind.startsWith('input.'),
            )
            ? watch(
                  rows.filter(e => e.kind !== 'turn.ended'),
                  asOf,
                  s.monitor.minute,
                  false,
              )
            : progress;
    const advanced = latest && latest.progressSeq !== start?.seq;
    let lastProgressKind: Event['kind'] | null = null;
    if (advanced)
        for (const e of replayEstimates(rows)) {
            if (
                e.seq === latest.progressSeq ||
                (e.kind === 'work.updated' && e.data.workProgress?.seq === latest.progressSeq)
            ) {
                lastProgressKind = e.kind;
                break;
            }
        }
    return {
        live,
        rows,
        start,
        progress,
        lastProgressAt: advanced ? latest.lastProgressAt : null,
        lastProgressKind,
    };
}

function observation(
    s: Service,
    th: Thread | undefined,
    turn: string | undefined,
    request: Pick<Options, 'permission' | 'mode'>,
    asOf: number,
) {
    const provider = th && s.db.settings.islands.find(i => i.id === th.island)?.provider;
    const { live, rows, start, lastProgressAt, lastProgressKind } = taskTurn(s, th, turn, asOf);
    const conversation = th
        ? { ...settings(th.options, provider), turnBudget: th.options.budget ?? null }
        : null;
    const reported = evidence(start ? rows : [], provider, live?.options ?? th?.options);
    return {
        conversation,
        permissionDiffers: conversation ? conversation.permission !== request.permission : null,
        accessDiffers: conversation?.access ? conversation.access !== access(request, provider) : null,
        active: live
            ? {
                  ...settings(live.options, provider),
                  fast: !live.compact && !!(live.options.fast || live.preferFast),
                  fastSupported: catalogFast(s, live.island.id, live.options.model || reported.model?.value),
              }
            : null,
        turnStartedAt: start?.at ?? null,
        turnRequestedEffort: effortName(start?.data.effort) ? publicText(start.data.effort) : null,
        reported,
        lastProgressAt,
        lastProgressKind,
    };
}

export function taskStatus(s: Service, t: Task, caller: Thread, query: TaskQuery) {
    const asOf = Date.now();
    const rounds = assignmentRounds(t);
    const header = taskSummary(t, caller, asOf, rounds);
    const rows = selectTaskRows(t, query, rounds);
    const page = taskPage(query, rows.length);
    const counts: Record<string, number> = {};
    for (const { state } of rows) counts[state] = (counts[state] ?? 0) + 1;
    const linked = conversations(s, t);
    const totals = new Map<string, ReturnType<typeof usage>>();
    for (const th of linked.values()) totals.set(th.id, usage(taskThreadLog(t, th.id, s.db.logs[th.id])));
    const co = t.coordinator;
    const coordinator = co?.thread ? linked.get(co.thread) : undefined;
    const coTurn =
        coordinator &&
        totals
            .get(coordinator.id)
            ?.changes.filter(e => e.kind === 'turn.started')
            .at(-1)?.turnId;
    const provider = (id: string) => s.db.settings.islands.find(i => i.id === id)?.provider;
    return {
        ...header,
        rounds: rounds.map(({ round, assignments }) => ({
            round,
            count: assignments.length,
            inferred: assignments.some(a => !a.round),
        })),
        matchedCount: rows.length,
        ...page.info,
        counts,
        budget: budget(t.budget, [...totals.values()]),
        budgetAction: s.db.settings.budgetAction ?? null,
        coordinatorInfo: co
            ? {
                  island: co.island,
                  requested: settings(co.options, provider(co.island)),
                  ...observation(s, coordinator, coTurn, co.options, asOf),
              }
            : null,
        assignments: rows.slice(page.start, page.end).map(({ input: a, approved, round, state }) => {
            const attempt = approved && current(approved);
            const th = assignmentThread(linked, approved);
            const target = provider(a.island);
            const speed = planConfig({ settings: s.db.settings, models: s.models }, t, approved ?? a);
            const recovery = approved?.recovery;
            const dest = recovery?.row.after;
            const ids = new Set(approved?.attempts.map(r => r.thread));
            const entries = [...ids].flatMap(id =>
                linked.get(id)?.assignment === approved?.id ? (totals.get(id) ?? []) : [],
            );
            return {
                key: publicText(a.key),
                title: publicText(a.title),
                island: publicText(a.island),
                permission: publicText(a.permission),
                gate: publicText(a.gate),
                dependsOn: a.dependsOn.map(publicText),
                status: state,
                assignment: approved?.id ?? null,
                round,
                roundInferred: !!approved && !approved.round,
                provider: target ?? null,
                requested: {
                    ...settings(a, target),
                    fast: !target
                        ? null
                        : approved
                          ? target === 'codex' && (approved.fast ?? !!t.codexFast)
                          : speed.fast,
                    fastSupported: speed.supported,
                    fastIntent: speed.intent,
                    fastOverride: speed.fastOverride,
                },
                recovery: dest
                    ? {
                          stale: !!recovery?.stale,
                          island: dest.island,
                          ...settings(dest, provider(dest.island)),
                          fast:
                              provider(dest.island) === 'codex' &&
                              (!!dest.fast ||
                                  ((dest.island === a.island ? approved?.fast : undefined) ?? !!t.codexFast)),
                          fastSupported: catalogFast(s, dest.island, dest.model),
                      }
                    : null,
                blockedBy: approved ? blockers(t, approved).map(publicText) : null,
                attemptCount: approved?.attempts.length ?? 0,
                attempt: attempt?.id ?? null,
                attemptStatus: attempt?.status ?? null,
                startedAt: attempt?.startedAt ?? null,
                endedAt: attempt?.endedAt ?? null,
                ...observation(s, th, attempt?.turns.at(-1), a, asOf),
                budget: budget(a.budget, entries),
            };
        }),
    };
}
