import { IssueLines } from './task-issues';
import { RoundDelivery } from './task-result';
import { Tip } from './tip';
import { Icon } from './status-badge';
import React, { useEffect, useId, useRef, useState } from 'react';
import { countText, language, say, tr } from '../shared/i18n';
import { planBlocks, sameSource } from '../shared/task-plan-blocks';
import { type AdoptPlan, promotionPlan, summaryGoal, type TaskSummary } from '../shared/tasks';
import { hasEdits } from '../shared/task-plan-diff';
import { taskRemoval } from '../shared/task-removal';
import {
    reviewBlock,
    status,
    statusLabel,
    terminal,
    current,
    stageFinished,
    canFinishStage,
    signature,
    type Task,
    type Command,
} from '../shared/tasks';
import type { PlanBlock } from '../shared/task-plan-blocks';
import type { Snapshot } from '../shared/types';
import { roundGroups, stageSummaryView } from './round-view';
import type { Card } from './view';
import { firstThreadTitle, type Event, type Thread } from '../shared/types';

const goalLimit = 32000;
const sections = ['completed', 'pending', 'acceptance'] as const;
const shorten = (s: string) => s.slice(0, goalLimit).replace(/[\uD800-\uDBFF]$/, '');

export type PromotionDraft = {
    fields: TaskSummary;
    edited: Partial<Record<keyof TaskSummary, true>>;
    plan?: { turn: string; count: number };
    card?: AdoptPlan;
    isolated?: boolean;
    unsent?: string;
    reuse: boolean;
    shortened: boolean;
    through: number;
};

export function promotionDraft(
    thread: Thread,
    events: readonly Event[],
    initialGoal = '',
    isolated = false,
    card?: AdoptPlan,
): PromotionDraft {
    const latest = isolated || card ? undefined : promotionPlan(events);
    const chosen =
        card && planBlocks(events).find(b => sameSource(b.source, card.source) && b.raw === card.raw);
    if (card && (!chosen || card.through !== events.at(-1)?.seq)) throw Error(tr('cardPlan.stale'));
    const plan = chosen ? { ...chosen, turn: chosen.source.turn, count: chosen.assignments.length } : latest;
    // A short confirmation is not a task description. Preserve recent requests and corrections
    // together, without sending an unsent composer draft to the summary model.
    const requests: string[] = [];
    for (let n = events.length - 1; n >= 0 && requests.length < 3; n--) {
        if (chosen && events[n].seq > chosen.source.seq) continue;
        const { kind, data } = events[n];
        if (
            (kind === 'steer' || (kind === 'message.done' && data.role === 'user')) &&
            !data.auto &&
            !data.parent &&
            typeof data.text === 'string' &&
            data.text.trim()
        )
            requests.unshift(data.text.trim());
    }
    const name = thread.titleMsg ? say(language(), thread.titleMsg) : thread.title;
    const selected = initialGoal.trim() ? initialGoal : '';
    const seed = plan?.fields;
    const goal = selected || seed?.goal || requests.join('\n\n') || seed?.title || seed?.pending || '';
    const subject = requests.reduce((best, v) => (v.length >= best.length ? v : best), '');
    const title =
        seed?.title ||
        ((thread.titleIsCustom || !subject) && name) ||
        firstThreadTitle(seed?.goal || subject || goal || name);
    return {
        fields: {
            title: (title.length > 100 ? firstThreadTitle(title) : title).replace(/\s+/g, ' ').trim(),
            goal: shorten(goal),
            completed: seed?.completed ?? '',
            pending: seed?.pending === goal || chosen?.inferredPending ? '' : (seed?.pending ?? ''),
            acceptance: seed?.acceptance ?? '',
        },
        isolated,
        card,
        edited: selected ? { goal: true } : {},
        plan: plan && { turn: plan.turn, count: plan.count },
        reuse: !!plan,
        shortened: goal.length > goalLimit,
        through: events.at(-1)?.seq ?? 0,
    };
}

export function includeDraft(draft: PromotionDraft): PromotionDraft {
    if (!draft.unsent) return draft;
    const goal = [draft.fields.goal, draft.unsent].filter(Boolean).join('\n\n');
    return {
        ...draft,
        unsent: undefined,
        fields: { ...draft.fields, goal: shorten(goal) },
        edited: { ...draft.edited, goal: true },
        shortened: draft.shortened || goal.length > goalLimit,
    };
}

export function mergeSummary(draft: PromotionDraft, result: TaskSummary): PromotionDraft {
    const fields = { ...result };
    for (const key of Object.keys(draft.edited) as (keyof TaskSummary)[]) fields[key] = draft.fields[key];
    return { ...draft, fields, shortened: draft.shortened && !!draft.edited.goal };
}

export function reviewChanges(draft: PromotionDraft, events: readonly Event[]): PromotionDraft {
    const plan = draft.isolated ? undefined : promotionPlan(events);
    return {
        ...draft,
        plan: plan && { turn: plan.turn, count: plan.count },
        reuse: draft.reuse && !!plan && plan.turn === draft.plan?.turn,
        through: events.at(-1)?.seq ?? 0,
    };
}

export function PromoteThread({
    thread,
    islandName,
    draftRef,
    events,
    locked,
    close,
    created,
}: {
    thread: Thread;
    islandName: string;
    draftRef: React.MutableRefObject<PromotionDraft>;
    events: readonly Event[];
    locked?: string;
    close: () => void;
    created: (task: string) => void;
}) {
    const heading = useId(),
        [draft, setDraft] = useState(draftRef.current),
        request = useRef<string>(),
        [reviewed, setReviewed] = useState(false),
        [saving, setSaving] = useState(false),
        [generating, setGenerating] = useState(false),
        [failed, setFailed] = useState(false),
        [error, setError] = useState('');
    // Only this strip rerenders on keystrokes. Switching chats preserves the edits but cancels the run.
    const update = (change: (prev: PromotionDraft) => PromotionDraft) => {
        draftRef.current = change(draftRef.current);
        setDraft(draftRef.current);
    };
    const { fields, shortened, plan, reuse } = draft;
    const through = events.at(-1)?.seq ?? 0;
    const goal = summaryGoal(fields);
    const changed = draft.through !== through;
    const disabled =
        saving ||
        generating ||
        locked ||
        changed ||
        !fields.title.trim() ||
        !fields.goal.trim() ||
        goal.length > goalLimit ||
        (shortened && !reviewed);
    const edit = (key: keyof TaskSummary, value: string) =>
        update(prev => ({
            ...prev,
            fields: { ...prev.fields, [key]: value },
            edited: { ...prev.edited, [key]: true },
        }));
    const submitting = useRef(false);
    const cancel = () => {
        const id = request.current;
        request.current = undefined;
        if (id) void window.coop.cancelTaskSummary(id).catch(() => {});
    };
    useEffect(() => cancel, []);
    const generate = async () => {
        if (request.current || saving || locked || changed) return;
        const id = crypto.randomUUID();
        request.current = id;
        setGenerating(true);
        setFailed(false);
        setError('');
        try {
            const result = await window.coop.taskSummary({
                request: id,
                thread: thread.id,
                through,
                consent: true,
                island: thread.island,
                model: thread.options.model,
            });
            if (request.current === id) update(prev => mergeSummary(prev, result));
        } catch {
            if (request.current === id) setFailed(true);
        } finally {
            if (request.current === id) {
                request.current = undefined;
                setGenerating(false);
            }
        }
    };
    return (
        <form
            className="promotion"
            data-testid="promote-thread"
            aria-labelledby={heading}
            onSubmit={async e => {
                e.preventDefault();
                if (disabled || request.current || submitting.current) return;
                submitting.current = true;
                setSaving(true);
                setError('');
                try {
                    const id = await window.coop.task({
                        op: 'fromThread',
                        thread: thread.id,
                        title: fields.title.trim(),
                        goal,
                        ...(reuse &&
                            plan && {
                                plan: plan.turn,
                                ...(draft.card && { selection: draft.card }),
                            }),
                        ...(through && { through }),
                    });
                    if (!id) throw Error(tr('promote.unavailable'));
                    created(id);
                } catch (err) {
                    const message = String(err)
                        .replace(/^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/, '')
                        .replace(/^(?:THREAD_BUSY|TASK_THREAD|DELIVERY_PENDING): /, '');
                    setError(
                        /^(?:THREAD_NOT_FOUND|THREAD_REMOVAL_PENDING)$/.test(message)
                            ? tr('promote.unavailable')
                            : message,
                    );
                    submitting.current = false;
                    setSaving(false);
                }
            }}
        >
            <div className="promotion-actions">
                <strong id={heading}>{tr('promote.title')}</strong>
                <button type="button" disabled={saving} onClick={close}>
                    {tr('tray.cancel')}
                </button>
                <button className="primary" disabled={!!disabled}>
                    {tr('task.createTask')}
                </button>
            </div>
            <div className="promotion-body">
                <small>
                    {tr('promote.hint')} {tr('share.coordinator')}
                </small>
                {draft.card && (
                    <details>
                        <summary>{tr('cardPlan.raw')}</summary>
                        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {draft.card.raw}
                        </pre>
                    </details>
                )}
                {draft.card && reuse && <small>{tr('share.exact')}</small>}
                {plan && !changed && (
                    <label className="promotion-check">
                        <input
                            type="checkbox"
                            checked={reuse}
                            disabled={saving}
                            onChange={() => update(prev => ({ ...prev, reuse: !prev.reuse }))}
                        />
                        {tr(draft.card ? 'share.reuseCard' : 'promote.reuse', { n: plan.count })}
                    </label>
                )}
                <div className="promotion-tools">
                    {generating ? (
                        <>
                            <span role="status">
                                <progress /> {tr('promote.running')}
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    cancel();
                                    setGenerating(false);
                                }}
                            >
                                {tr('inbox.stop')}
                            </button>
                        </>
                    ) : (
                        <button type="button" disabled={saving || !!locked || changed} onClick={generate}>
                            {tr(failed ? 'promote.retry' : 'promote.generate')}
                        </button>
                    )}
                    <small>
                        {tr('promote.usage', {
                            island: islandName,
                            model: thread.options.model || tr('chat.defaultModel'),
                        })}
                    </small>
                </div>
                {failed && <span role="alert">{tr('promote.failed')}</span>}
                {locked ? (
                    <span role="status">{locked}</span>
                ) : (
                    changed && (
                        <button
                            type="button"
                            disabled={!!draft.card || generating || saving}
                            onClick={() => {
                                setError('');
                                update(prev => reviewChanges(prev, events));
                            }}
                        >
                            {tr(draft.card ? 'cardPlan.stale' : 'promote.changed')}
                        </button>
                    )
                )}
                {error && <span role="alert">{error}</span>}
                <label>
                    {tr('task.taskTitle')}
                    <input
                        autoFocus
                        required
                        disabled={saving}
                        maxLength={100}
                        value={fields.title}
                        onChange={e => edit('title', e.target.value)}
                    />
                </label>
                <label>
                    {tr('task.taskGoal')}
                    <textarea
                        required
                        disabled={saving}
                        maxLength={goalLimit}
                        rows={3}
                        value={fields.goal}
                        onChange={e => edit('goal', e.target.value)}
                    />
                </label>
                {draft.unsent && (
                    <div>
                        <button
                            type="button"
                            data-testid="promote-add-draft"
                            disabled={saving || generating || changed || fields.goal.length + 2 >= goalLimit}
                            onClick={() => {
                                setReviewed(false);
                                update(includeDraft);
                            }}
                        >
                            {tr('share.addGoal')}
                        </button>
                    </div>
                )}
                {shortened && (
                    <label className="promotion-check">
                        <input
                            type="checkbox"
                            disabled={saving}
                            checked={reviewed}
                            onChange={e => setReviewed(e.target.checked)}
                        />
                        {tr('promote.shortened')}
                    </label>
                )}
                <div className="promotion-sections">
                    {sections.map(key => (
                        <label key={key}>
                            {tr(`promote.${key}`)}
                            <textarea
                                rows={2}
                                disabled={saving}
                                maxLength={goalLimit}
                                value={fields[key]}
                                onChange={e => edit(key, e.target.value)}
                            />
                        </label>
                    ))}
                </div>
                {goal.length > goalLimit && (
                    <span role="alert">
                        {tr('task.taskGoal')} · {goal.length} / {goalLimit}
                    </span>
                )}
            </div>
        </form>
    );
}

export function quickPromotion(thread: Thread, events: readonly Event[], card?: AdoptPlan) {
    const draft = promotionDraft(thread, events, '', false, card);
    // An ordinary conversion only seeds the description. Only an explicit card selects work.
    const goal = draft.shortened ? draft.fields.goal : summaryGoal(draft.fields);
    if (!draft.fields.title || !draft.fields.goal.trim()) return;
    return {
        op: 'fromThread' as const,
        thread: thread.id,
        title: draft.fields.title,
        goal: shorten(goal),
        through: draft.through,
        ...(card && { selection: card, plan: card.source.turn }),
        ...((draft.shortened || goal.length > goalLimit) && { goalShortened: true as const }),
    };
}

type Description = Pick<Task, 'title' | 'goal' | 'descriptionRevision'>;
export function GoalEditor({
    task,
    thread,
    islandName,
    through,
    unsent,
    locked,
    busy,
}: {
    task: Task;
    thread?: Thread;
    islandName?: string;
    through?: number;
    unsent?: () => string;
    locked?: string;
    busy?: (pending: boolean) => void;
}) {
    const [local, setLocal] = useState<Description>(),
        [saving, setSaving] = useState(false),
        [error, setError] = useState(''),
        [preview, setPreview] = useState(false),
        [generating, setGenerating] = useState(false);
    const pending = useRef(false),
        request = useRef<string>();
    const value = local ?? task;
    const stale = !!local && local.descriptionRevision !== task.descriptionRevision;
    const valid = value.title.trim() && value.goal.trim() && value.goal.length <= goalLimit;
    const change = (patch: Partial<Description>) => {
        setLocal({
            title: value.title,
            goal: value.goal,
            descriptionRevision: value.descriptionRevision,
            ...patch,
        });
        setError('');
        busy?.(true);
    };
    const reset = () => {
        setLocal(undefined);
        setPreview(false);
        setError('');
        busy?.(false);
    };
    const save = async () => {
        if (!local || !valid || pending.current || stale) return;
        if (local.title === task.title && local.goal === task.goal) return reset();
        pending.current = true;
        setSaving(true);
        try {
            await window.coop.task({
                op: 'describe',
                task: task.id,
                title: local.title,
                goal: local.goal,
                descriptionRevision: local.descriptionRevision ?? 0,
            });
            reset();
        } catch (e) {
            setError(String(e));
        } finally {
            pending.current = false;
            setSaving(false);
        }
    };
    const cancel = () => {
        const id = request.current;
        request.current = undefined;
        if (id) void window.coop.cancelTaskSummary(id).catch(() => {});
    };
    useEffect(() => cancel, []);
    const generate = async () => {
        if (!thread || through == null || locked || request.current || local || pending.current) return;
        const id = (request.current = crypto.randomUUID());
        setGenerating(true);
        setError('');
        try {
            const fields = await window.coop.taskSummary({
                request: id,
                thread: thread.id,
                through,
                consent: true,
                island: thread.island,
                model: thread.options.model,
            });
            if (request.current === id) {
                change({ title: fields.title, goal: summaryGoal(fields) });
                setPreview(true);
            }
        } catch {
            if (request.current === id) setError(tr('promote.failed'));
        } finally {
            if (request.current === id) {
                request.current = undefined;
                setGenerating(false);
            }
        }
    };
    return (
        <div
            className="goal-editor"
            onBlur={e => {
                if (!preview && !e.currentTarget.contains(e.relatedTarget)) void save();
            }}
        >
            {thread && (
                <input
                    aria-label={tr('task.taskTitle')}
                    value={value.title}
                    disabled={saving || generating}
                    maxLength={100}
                    onChange={e => change({ title: e.target.value })}
                />
            )}
            <textarea
                aria-label={tr('task.taskGoal')}
                rows={3}
                value={value.goal}
                maxLength={goalLimit}
                disabled={saving || generating}
                onChange={e => change({ goal: e.target.value })}
            />
            <div className="promotion-tools">
                {local && (
                    <>
                        <button type="button" disabled={!valid || saving || stale} onClick={save}>
                            {tr(saving ? 'task.saving' : 'chat.save')}
                        </button>
                        <button type="button" disabled={saving} onClick={reset}>
                            {tr('tray.cancel')}
                        </button>
                    </>
                )}
                {thread &&
                    through != null &&
                    !local &&
                    (generating ? (
                        <button
                            type="button"
                            onClick={() => {
                                cancel();
                                setGenerating(false);
                            }}
                        >
                            {tr('promote.running')} · {tr('inbox.stop')}
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={!!locked}
                            onClick={generate}
                            title={
                                locked ||
                                tr('promote.usage', {
                                    island: islandName ?? '',
                                    model: thread.options.model || tr('chat.defaultModel'),
                                })
                            }
                        >
                            {tr('promote.generate')} · {islandName}
                        </button>
                    ))}
                {unsent && !generating && !saving && !preview && unsent().trim() && (
                    <button
                        type="button"
                        onClick={() => {
                            const text = unsent().trim();
                            if (text) {
                                change({ goal: value.goal + '\n\n' + text });
                                setPreview(true);
                            }
                        }}
                    >
                        {tr('share.addGoal')}
                    </button>
                )}
                {preview && <small>{tr('promote.reviewSummary')}</small>}
                {(!valid || stale || error) && (
                    <small role="alert">
                        {error ||
                            (stale
                                ? tr('cardPlan.stale')
                                : value.goal.length > goalLimit
                                  ? value.goal.length + ' / ' + goalLimit
                                  : tr('promote.goalRequired'))}
                    </small>
                )}
            </div>
        </div>
    );
}

function progress(g: ReturnType<typeof roundGroups>[number]) {
    return (
        tr('board.roundProgress', { done: g.done, total: g.total }) +
        ' · ' +
        tr('promote.count', { n: g.assignments.reduce((n, a) => n + a.deliverables.length, 0) })
    );
}

// Derived UI only. Insert between turns, never into the event log or a model prompt.
export function withRoundMarkers(cards: Card[], events: readonly Event[], task: Task) {
    const marks: { at: number; card: Card }[] = [];
    for (const group of roundGroups(task).reverse()) {
        const { round, assignments, label } = group;
        const start =
            task.roundStarts?.[round] ??
            (round === 1 ? task.approvedAt : undefined) ??
            Math.min(...assignments.map(a => a.attempts[0]?.startedAt ?? Infinity));
        const add = (at: number, kind: string, text: string) =>
            marks.push({ at, card: { key: 'round:' + round + ':' + kind, kind: 'round', d: { text } } });
        add(
            start,
            'start',
            label + ' · ' + tr('promote.start') + ' · ' + countText('cardPlan.count', assignments.length),
        );
        if (assignments.every(a => terminal(status(task, a)))) {
            const end = Math.max(
                ...assignments.map(a => current(a)?.endedAt ?? 0),
                ...assignments.flatMap(a => current(a)?.decisions?.map(d => d.at) ?? []),
            );
            add(
                end || task.stageEnds?.[round]?.at || Infinity,
                'end',
                label + ' · ' + tr('board.ended') + ' · ' + progress(group),
            );
        }
    }
    if (!marks.length) return cards;
    marks.sort((a, b) => a.at - b.at);
    const result: Card[] = [];
    let index = 0,
        boundary = 0;
    const before = (time: number) => {
        while (index < marks.length && marks[index].at <= time) result.push(marks[index++].card);
    };
    for (const event of events) {
        if (event.kind !== 'turn.started') continue;
        if ((task.coordinator?.afterSeq ?? 0) < event.seq) before(event.at);
        const key = 'end:' + event.turnId;
        while (boundary < cards.length) {
            const card = cards[boundary++];
            result.push(card);
            if (card.key === key) break;
        }
        if (index === marks.length) break;
    }
    while (boundary < cards.length) result.push(cards[boundary++]);
    before(Infinity);
    return result;
}

export function StageSummary({
    t,
    blocked,
    finish,
}: {
    t: Task;
    blocked?: boolean;
    finish: (cmd: Command) => void;
}) {
    const [picked, setPicked] = useState<{ task: string; round: number }>();
    const view = stageSummaryView(t, picked?.task === t.id ? picked.round : undefined);
    const { groups, focus, unresolved } = view;
    if (!focus) return null;
    const ended = stageFinished(t);
    return (
        <div className="stage-summary">
            <IssueLines t={t} />
            <details>
                <summary>
                    {tr('promote.stage')} · {focus.label} · {progress(focus)}
                </summary>
                <section key={focus.round} data-round={focus.round}>
                    <strong>
                        {focus.label} · {progress(focus)}
                    </strong>
                    {focus.assignments.map(a => (
                        <div key={a.id}>
                            <bdi>{a.key}</bdi> · {a.title} — {statusLabel(language(), t, a)}
                        </div>
                    ))}
                </section>
                {unresolved.length > 0 && (
                    <section className="stage-unresolved" data-testid="stage-unresolved">
                        <strong>
                            {tr('promote.pending')} · {unresolved.length}
                        </strong>
                        {unresolved.map(u => {
                            const a = t.assignments.find(x => x.id === u.source.id);
                            const round = groups.find(g => g.round === u.source.round);
                            const label =
                                u.reason === 'unmerged'
                                    ? tr('worktree.awaitingMerge')
                                    : a
                                      ? statusLabel(language(), t, a)
                                      : u.reason;
                            return (
                                <div key={u.source.id + ':' + u.reason}>
                                    <bdi>{u.source.key}</bdi> · {a?.title ?? u.source.key} —{' '}
                                    {round ? round.label + ' · ' : ''}
                                    {label}
                                </div>
                            );
                        })}
                    </section>
                )}
                {groups.length > 1 && (
                    <div className="stage-history" data-testid="stage-history">
                        <strong>{tr('board3.history', { n: groups.length })}</strong>
                        <div>
                            {groups.map(g => (
                                <button
                                    key={g.round}
                                    type="button"
                                    data-round={g.round}
                                    aria-pressed={focus.round === g.round}
                                    title={g.label + ' · ' + progress(g)}
                                    onClick={() => setPicked({ task: t.id, round: g.round })}
                                >
                                    {tr('board3.focus', { n: g.round })}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </details>
            {ended && <small>{tr('promote.ended')}</small>}
            {canFinishStage(t) && (
                <button
                    type="button"
                    disabled={blocked}
                    onClick={() =>
                        finish({
                            op: 'finishStage',
                            task: t.id,
                            revision: t.planRevision ?? 0,
                            signature: signature(t),
                        })
                    }
                >
                    {tr('promote.end')}
                </button>
            )}
        </div>
    );
}

export function withdrawal(task: Task, s: Snapshot) {
    const thread = task.coordinator?.thread;
    if (!thread || task.phase !== 'draft' || task.coordinator?.afterSeq == null) return;
    return {
        op: 'undoPromotion' as const,
        task: task.id,
        thread,
        revision: task.planRevision ?? 0,
        descriptionRevision: task.descriptionRevision ?? 0,
        through: s.logs[thread]?.at(-1)?.seq ?? 0,
    };
}
export function PromotionBar({
    answer,
    login,
    task,
    thread,
    s,
    open,
    adopt,
    plans,
    unsent,
    locked,
}: {
    task: Task;
    thread: Thread;
    s: Snapshot;
    open: (assignment?: string, evidence?: boolean) => void;
    answer?: (id: string) => void;
    login?: (island: string) => void;
    adopt: (command: AdoptPlan) => Promise<void>;
    plans: PlanBlock[];
    unsent: () => string;
    locked?: string;
}) {
    const [confirm, setConfirm] = useState<string>(),
        [busy, setBusy] = useState(false),
        [dirty, setDirty] = useState(false),
        [error, setError] = useState('');
    const pending = useRef(false);
    const act = async (fn: () => Promise<unknown>) => {
        if (pending.current) return;
        pending.current = true;
        setError('');
        setBusy(true);
        try {
            await fn();
        } catch (e) {
            setError(String(e));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };
    const revision = task.planRevision ?? 0,
        descriptionRevision = task.descriptionRevision ?? 0,
        through = s.logs[thread.id]?.at(-1)?.seq ?? 0;
    const draft = task.phase === 'draft',
        promoted = withdrawal(task, s);
    const removal = promoted || canFinishStage(task) ? taskRemoval(s, task) : undefined;
    const reason = locked || (removal?.kind === 'blocked' ? tr(removal.reason) : undefined);
    const key = [revision, descriptionRevision, through].join(':');
    const latest = draft && !task.draft?.assignments.length && !task.draftOffer ? plans.at(-1) : undefined;
    const issue =
        latest &&
        reviewBlock(
            latest,
            s.settings.islands,
            s.models,
            s.state.projects.find(p => p.id === thread.project)?.extra ?? [],
            task,
        ).issues[0];
    const disabled = busy || dirty || !!locked;
    const undo = () => {
        if (
            confirm !== key &&
            (hasEdits(task) ||
                descriptionRevision ||
                task.promotionPermission ||
                task.stagedWork?.length ||
                task.draftOffer ||
                task.planUndo)
        ) {
            setConfirm(key);
            return;
        }
        if (promoted) void act(() => window.coop.task(promoted));
    };
    if (!draft && task.assignments.length)
        return (
            <section className="taskpage promotion-overview delivery-strip">
                <Tip text={tr('chat.backToTaskBoard')}>
                    <button
                        type="button"
                        className="flow-icon"
                        data-testid="coordinator-back"
                        aria-label={tr('chat.backToTaskBoard')}
                        onClick={() => open()}
                    >
                        <Icon name="back" />
                    </button>
                </Tip>
                <RoundDelivery
                    conversation
                    t={task}
                    s={s}
                    more={id => open(id, true)}
                    locked={!!locked}
                    signIn={login}
                    answer={answer}
                    plan={task.roundDraft || task.roundPreview || task.draftOffer ? () => open() : undefined}
                />
            </section>
        );
    return (
        <section className="taskpage promotion-overview">
            <details open={!!promoted && !descriptionRevision}>
                <summary title={promoted ? tr('share.coordinator') : task.title}>
                    {tr(draft ? 'task.draft' : 'promote.edit')} · {task.title}
                    {draft &&
                        ' · ' +
                            (task.draft?.assignments.length
                                ? countText('cardPlan.count', task.draft.assignments.length)
                                : tr('plan.draftHasNoAssignments'))}
                </summary>
                <GoalEditor
                    task={task}
                    thread={thread}
                    through={promoted ? through : undefined}
                    unsent={promoted ? unsent : undefined}
                    islandName={s.settings.islands.find(i => i.id === thread.island)?.name}
                    locked={locked}
                    busy={setDirty}
                />
            </details>
            {!draft && (
                <StageSummary
                    t={task}
                    blocked={busy || dirty || !!reason}
                    finish={cmd => void act(() => window.coop.task(cmd))}
                />
            )}
            {task.goalShortened && <small>{tr('promote.truncated')}</small>}
            {latest && (
                <button
                    disabled={disabled || !!issue}
                    title={issue ? say(s.settings.language, issue) : undefined}
                    onClick={() =>
                        void act(() =>
                            adopt({
                                op: 'adoptPlan',
                                task: task.id,
                                source: latest.source,
                                raw: latest.raw,
                                through,
                                revision,
                            }),
                        )
                    }
                >
                    {tr('promote.latest')} · {tr('review.version', { version: plans.length })}
                </button>
            )}
            {task.draftOffer && <small>{tr('task.reviewDraft')}</small>}
            {!draft && (task.roundDraft || task.roundPreview) && (
                <small>
                    {tr('board.round', { n: (roundGroups(task)[0]?.round ?? 0) + 1 })} ·{' '}
                    {tr('task.pendingPlan')}
                </small>
            )}
            {task.planUndo && (
                <button
                    disabled={disabled}
                    onClick={() =>
                        void act(() => window.coop.task({ op: 'undoPlan', task: task.id, revision }))
                    }
                >
                    {tr('task.undoPlan')}
                </button>
            )}
            {promoted && (
                <>
                    {confirm === key && (
                        <>
                            <small>{tr('promote.loss')}</small>
                            <button onClick={() => setConfirm(undefined)}>{tr('tray.cancel')}</button>
                        </>
                    )}
                    <button disabled={disabled || !!reason} title={reason} onClick={undo}>
                        {tr('promote.undo')}
                    </button>
                    {reason && <small>{reason}</small>}
                </>
            )}
            <button disabled={busy || dirty} onClick={() => open()}>
                {tr('chat.backToTaskBoard')}
            </button>
            {error && <small role="alert">{error}</small>}
        </section>
    );
}
