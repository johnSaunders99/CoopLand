import { inspectPlan } from '../shared/task-preflight';
import { PlanChecks, Requirements } from './task-preflight';
import { CurrentChanges, PatchReview, PlanDiff, previewAdoption, usePlanWriter } from './task-plan-diff';
import { workerAccessLabel } from '../shared/collab';
import { editorRows, fullKeys, pendingRows } from '../shared/task-plan-diff';
import {
    capacityLabel,
    fastChange,
    planCapability,
    planConfig,
    planReview,
    planInput,
    planBlocks,
    sameSource,
} from '../shared/task-plan-blocks';
import { boardCapacity } from '../shared/task-flow';
import { reworkConflicts, reworkRows, type ReworkTask } from '../shared/task-rework';
import {
    roundDelta,
    blockers,
    batchAccess,
    catalogIssue,
    planChoices,
    done,
    fresh,
    startedAssignments,
    validate,
    validationRows,
    warnings,
    extraWarnings,
    parsePlan,
    type PlanIssue,
    type Task,
    type Input,
    type Assignment,
} from '../shared/tasks';
import { Hint, StatusBadge, ModeTag, Icon, accessMode } from './status-badge';
import { ModelFields } from './model-fields';
import { countText, effortLabel, tokens, tr, say, type Msg } from '../shared/i18n';
import { useT } from './language';
import { Tip } from './tip';
import { boardState, QueueBoard } from './task-recovery';
import { Cap } from './quota';
import { amount } from '../shared/quota';
import { forecast } from '../shared/history';
import React, { useState, useEffect } from 'react';
import type { Island, Permission, Snapshot } from '../shared/types';
import { effectiveEffort, effortChoices, snapshotCapabilities } from '../shared/agents';

export type TaskControls = {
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
} & Pick<TaskControls, 's' | 'act'>) {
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
            <QueueBoard key={project} project={project} s={s} />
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
export function AccessSelect({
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
    busy,
}: {
    busy: boolean;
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
            <Tip
                text={
                    draft
                        ? tr('task.batchHint')
                        : tr('task.batchEditHint') + ' ' + tr('taskAccess.pendingOnly')
                }
            >
                <label>
                    {tr('task.batchAccess')}
                    {tr('punct.colon')}
                    <select
                        data-testid="batch-access"
                        aria-description={draft ? undefined : tr('taskAccess.pendingOnly')}
                        value={last?.rows === xs && last.skip === skip ? last.permission : 'keep'}
                        disabled={busy || (!ask.changed && !turbo.changed)}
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
                            {tr('taskAccess.full')}
                        </option>
                    </select>
                </label>
            </Tip>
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
    const v = boardState(s, t, a);
    const island = s.settings.islands.find(i => i.id === v.id);
    const mode = accessMode(island?.provider, a.recovery?.row.after ?? a) ?? 'ask';
    return (
        <details className="draft-started" data-key={a.key}>
            <summary>
                <b title={a.key}>{a.key}</b>
                <span title={a.title}>{a.title}</span>
                <ModeTag mode={mode} />
                <StatusBadge small {...v.tone} label={v.label} />
            </summary>
            <div className="draft-record">
                <small>
                    {[
                        island?.name ?? a.island,
                        v.model || tr('chat.defaultModel'),
                        effortLabel(a.recovery?.row.after.effort ?? a.effort),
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
                        {a.finalProduct && (
                            <p>
                                {tr('delivery.product')} · {a.finalProduct}
                            </p>
                        )}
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
function newAssignment(xs: Input[], s: Snapshot) {
    let i = 0,
        k: string;
    do {
        k = i < 26 ? String.fromCharCode(65 + i) : 'A' + i;
        i++;
    } while (xs.some(x => x.key === k));
    const island = s.settings.islands[0],
        a = fresh(island.id, k);
    if (!effortChoices(island, s.models[island.id]).includes(a.effort)) a.effort = '';
    return a;
}
export function Capacity({ t, added }: { t: Task; added: number }) {
    const capacity = boardCapacity(t, added);
    const { fits } = capacity;
    return (
        <small data-testid="board-capacity" role={fits ? 'status' : 'alert'}>
            {capacityLabel(capacity)}
            {!fits && <strong className="config-risk"> · {tr('engine.tooManyAssignments')}</strong>}
        </small>
    );
}

export function AssignmentEditor({
    deferHistory = false,
    parked,
    started,
    xs,
    set,
    t,
    s,
    skip,
    pick,
    issues,
    busy = false,
}: {
    deferHistory?: boolean;
    parked?: ReadonlySet<string>;
    busy?: boolean;
    started: ReadonlyMap<string, Assignment>;
    xs: Input[];
    set: (x: Input[]) => void;
    t: Task;
    s: Snapshot;
    skip?: Set<string>;
    pick?: (key: string, on: boolean) => void;
    issues: Map<number, Set<string>>;
}) {
    const change = (i: number, p: Partial<Input>) =>
        set(
            xs.map((a, j) => {
                if (i !== j) return a;
                const row = { ...a, ...p };
                if (
                    row.finalProduct &&
                    (row.permission === 'read' || !row.deliverables.includes(row.finalProduct))
                )
                    delete row.finalProduct;
                return row;
            }),
        );
    const pinned = (t as ReworkTask).reworkDraft;
    const original = pinned && reworkRows(t, pinned, pinned.lang);
    // Active rounds have no dispatch checkboxes: their selection only scopes this edit.
    const [expanded, setExpanded] = useState<number | null>(null);
    const [resetAccess, noteReset] = useState<{ key: string; island: string }>();
    const expand = (index: number | null) => {
        noteReset(undefined);
        setExpanded(index);
    };
    const editor = React.useRef<HTMLDivElement>(null);
    useEffect(() => {
        const panel = editor.current;
        if (!panel) return;
        panel.scrollTop = 0;
        panel.querySelector('input')?.focus({ preventScroll: true });
        panel.closest('fieldset')?.scrollIntoView({ block: 'nearest' });
    }, [expanded]);
    const closeEditor = () => {
        editor.current?.closest('fieldset')?.querySelector<HTMLButtonElement>('.assignment-toggle')?.focus();
        expand(null);
    };
    const [omit, setOmit] = useState(new Set<string>());
    const select =
        pick ??
        ((key: string, on: boolean) => {
            const next = new Set(omit);
            if (on) next.delete(key);
            else next.add(key);
            setOmit(next);
        });
    // Selecting isolation only declares a prerequisite. Do not probe Git from the editor.
    // A newly typed duplicate key must remain editable. Refresh actual history from
    // the live task so peers that finish while this editor is open stop warning.
    const history = new Map<Assignment, number>();
    const live = xs.map((a, i) => {
        const old = started.get(a.key);
        if (!old || !('id' in a) || old.id !== a.id) return a;
        history.set(old, i);
        return old;
    });
    const editable = live
        .map((a, i) => ({ a, i }))
        .filter(({ a }) => a !== started.get(a.key) && !parked?.has(a.key));
    const linked = [...(t.stagedWork ?? []), ...t.assignments.flatMap(x => x.collaboration ?? [])];
    const fixed = new Set(linked.flatMap(w => (w.reviewerKey ? [w.key, w.reviewerKey] : [w.key])));
    const selected = skip ? live.filter(a => !skip.has(a.key)) : live;
    const completed = new Set([...started.values()].filter(done).map(a => a.key));
    const capacity = boardCapacity(t, pendingRows(t, xs).length);
    return (
        <>
            {editable.length > 0 && !t.coordinator?.planning && (
                <BatchAccess
                    busy={busy}
                    xs={xs}
                    set={rows => {
                        noteReset(undefined);
                        set(rows);
                    }}
                    islands={s.settings.islands}
                    started={started}
                    skip={
                        linked.length || parked?.size
                            ? new Set([...(skip ?? omit), ...fixed, ...(parked ?? [])])
                            : (skip ?? omit)
                    }
                    draft={!!pick}
                />
            )}
            <div className="editcards">
                {editable.map(({ a, i }) => {
                    const island = s.settings.islands.find(j => j.id === a.island);
                    const v = planConfig(s, t, a);
                    const open = expanded === i;
                    const policy = linked.find(w => w.key === a.key || w.reviewerKey === a.key);
                    const inspector = !!policy && policy.reviewerKey === a.key;
                    return (
                        <fieldset
                            disabled={busy}
                            className={'editor panel' + (skip?.has(a.key) ? ' skipped' : '')}
                            aria-label={tr('task.assignmentLegend', { key: a.key || i + 1 })}
                            key={i}
                        >
                            <div className="assignment-row">
                                {(pick || (!started.has(a.key) && a.permission !== 'read')) && (
                                    <label className="inline draft-pick">
                                        <input
                                            type="checkbox"
                                            aria-label={tr(pick ? 'board.includeKey' : 'task.batchPick', {
                                                key: a.key || String(i + 1),
                                            })}
                                            disabled={!!policy}
                                            checked={!(skip ?? omit).has(a.key)}
                                            onChange={e => select(a.key, e.target.checked)}
                                        />
                                    </label>
                                )}
                                <button
                                    type="button"
                                    className="assignment-toggle"
                                    aria-expanded={open}
                                    title={[a.key, a.title, island?.name, a.model]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    onClick={() => expand(open ? null : i)}
                                >
                                    <span className="keychip">{a.key || i + 1}</span>
                                    <strong>
                                        {a.title || tr('task.assignmentLegend', { key: a.key || i + 1 })}
                                    </strong>
                                    <span className="assignment-route">
                                        {[island?.name || a.island, effortLabel(a.effort)]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                    <span className="assignment-access">
                                        <ModeTag mode={accessMode(island?.provider, a) ?? 'ask'} />
                                    </span>
                                    <span
                                        className="assignment-deps"
                                        title={a.dependsOn.join(tr('punct.list'))}
                                    >
                                        {!!a.dependsOn.length && (
                                            <>
                                                <Icon name="branch" />
                                                {a.dependsOn.join(tr('punct.list'))}
                                            </>
                                        )}
                                    </span>
                                    <Icon name="chevron" />
                                </button>
                            </div>
                            {a.finalProduct && (
                                <small className="assignment-product">
                                    <strong>{tr('delivery.product')}</strong> · <bdi>{a.finalProduct}</bdi>
                                </small>
                            )}
                            {(island?.provider === 'codex' || t.codexFast || a.fast !== undefined) && (
                                <small data-testid="draft-fast">
                                    {v.model || tr('chat.defaultModel')} ·{' '}
                                    {tr(
                                        a.fast && !v.fast
                                            ? 'fast.unavailable'
                                            : v.intent === 'not_applicable'
                                              ? 'fast.na'
                                              : v.fast
                                                ? 'roundTool.on'
                                                : 'roundTool.off',
                                    )}
                                    {v.intent === 'inherit' && t.codexFast && ' · ' + tr('roundTool.inherit')}
                                    {v.fast && ' · ' + tr('fast.usage')}
                                    {v.intent !== 'inherit' || !t.codexFast
                                        ? ''
                                        : v.supported === null
                                          ? ' · ' + tr('roundTool.catalog')
                                          : !v.supported
                                            ? ' · ' + tr('fast.missing')
                                            : ''}
                                </small>
                            )}
                            <div
                                className="assignment-editor"
                                ref={open ? editor : undefined}
                                role="region"
                                aria-label={tr('task.assignmentDetails')}
                                hidden={!open}
                                onKeyDown={event => {
                                    if (event.key === 'Escape' && !event.nativeEvent.isComposing)
                                        closeEditor();
                                }}
                            >
                                <div className="assignment-heading">
                                    <strong>{tr('task.assignmentLegend', { key: a.key || i + 1 })}</strong>
                                    <button type="button" onClick={closeEditor}>
                                        {tr('task.closeDetails')}
                                    </button>
                                </div>
                                <div className="draft-identity">
                                    <label>
                                        {tr('task.key')}
                                        <input
                                            disabled={!!policy || !!pinned}
                                            value={a.key}
                                            onChange={e => change(i, { key: e.target.value })}
                                        />
                                    </label>
                                    <label>
                                        {tr('task.title')}
                                        <input
                                            value={a.title}
                                            onChange={e => change(i, { title: e.target.value })}
                                        />
                                    </label>
                                </div>
                                {open &&
                                    resetAccess?.key === a.key &&
                                    resetAccess.island === a.island &&
                                    a.permission === 'ask' && (
                                        <Hint icon="caution" role="status" data-testid="access-reset">
                                            {tr('taskAccess.reset', { key: a.key || i + 1 })}
                                        </Hint>
                                    )}
                                <div className="draft-config">
                                    <label>
                                        {tr('chat.island')}
                                        <select
                                            disabled={!!policy}
                                            value={a.island}
                                            onChange={e => {
                                                const target = s.settings.islands.find(
                                                    j => j.id === e.target.value,
                                                )!;
                                                const source = s.settings.islands.find(
                                                    j => j.id === a.island,
                                                );
                                                // An ACP Turbo grant is not native full access on another island.
                                                const reset =
                                                    target.provider === 'acp' ||
                                                    (a.permission === 'full' && source?.provider === 'acp');
                                                noteReset(
                                                    reset && a.permission === 'full'
                                                        ? { key: a.key, island: target.id }
                                                        : undefined,
                                                );
                                                change(i, {
                                                    island: target.id,
                                                    // Keep the requested route visible: validation may
                                                    // block it, but changing islands is not a downgrade.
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
                                            keepEffort
                                            s={s}
                                            island={s.settings.islands.find(j => j.id === a.island)!}
                                            disabled={!!policy?.sharing}
                                            model={a.model ?? ''}
                                            effort={a.effort}
                                            onChange={(model, effort) => change(i, { model, effort })}
                                        />
                                    )}
                                    {!policy &&
                                        (island?.provider === 'codex' ||
                                            t.codexFast ||
                                            a.fast !== undefined) && (
                                            <label>
                                                {tr('fast.row')}
                                                <select
                                                    data-testid="draft-fast-choice"
                                                    value={a.fast === undefined ? '' : String(a.fast)}
                                                    onChange={e =>
                                                        change(i, {
                                                            fast:
                                                                e.target.value === ''
                                                                    ? undefined
                                                                    : e.target.value === 'true',
                                                        })
                                                    }
                                                >
                                                    <option value="">
                                                        {tr(
                                                            island?.provider === 'codex'
                                                                ? 'roundTool.inherit'
                                                                : 'fast.na',
                                                        )}
                                                    </option>
                                                    <option value="false">{tr('roundTool.off')}</option>
                                                    {(v.supported === true || a.fast) && (
                                                        <option value="true" disabled={v.supported !== true}>
                                                            {tr('roundTool.on')}
                                                        </option>
                                                    )}
                                                </select>
                                            </label>
                                        )}
                                    <div className="draft-budget">
                                        <Cap
                                            label={tr('task.assignmentLimit')}
                                            value={a.budget}
                                            change={budget => change(i, { budget })}
                                        />
                                        <small>
                                            {forecast(s, a.island, assignmentEffort(s, a), 'assignment')}
                                        </small>
                                    </div>
                                    <label>
                                        {tr('chat.permissions')}
                                        {policy ? (
                                            <strong>
                                                {tr(workerAccessLabel(a.permission, island?.provider))}
                                            </strong>
                                        ) : (
                                            <AccessSelect
                                                island={s.settings.islands.find(j => j.id === a.island)}
                                                value={a.permission}
                                                onChange={permission => {
                                                    noteReset(undefined);
                                                    change(i, { permission });
                                                }}
                                            />
                                        )}
                                    </label>
                                    <label>
                                        {tr('task.reviewMethod')}
                                        <select
                                            disabled={!!policy}
                                            value={a.gate}
                                            onChange={e =>
                                                change(i, { gate: e.target.value as Input['gate'] })
                                            }
                                        >
                                            <option
                                                value="auto"
                                                disabled={
                                                    original?.find(x => x.row.key === a.key)?.row.gate ===
                                                    'review'
                                                }
                                            >
                                                {tr('inbox.automatic')}
                                            </option>
                                            <option value="review">{tr('task.manualReview')}</option>
                                        </select>
                                    </label>
                                    <Requirements a={a} change={requires => change(i, { requires })} />
                                    {(!policy || policy.checkMode === 'none') && (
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
                                    <textarea
                                        readOnly={inspector || !!pinned}
                                        value={a.brief}
                                        onChange={e => change(i, { brief: e.target.value })}
                                    />
                                </label>
                                {!inspector && (
                                    <>
                                        <div className="draft-paths">
                                            {(['writeScope', 'deliverables'] as const).map((k, j) => (
                                                <label key={k}>
                                                    {j
                                                        ? tr('task.deliverablesOnePerLine')
                                                        : tr('task.writablePathsOnePerLine')}
                                                    <textarea
                                                        value={a[k].join('\n')}
                                                        onChange={e =>
                                                            change(i, { [k]: e.target.value.split('\n') })
                                                        }
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        {a.permission !== 'read' &&
                                            (a.finalProduct || a.deliverables.some(p => p.trim())) && (
                                                <label>
                                                    {tr('delivery.product')}
                                                    <select
                                                        data-testid="final-product"
                                                        value={a.finalProduct ?? ''}
                                                        onChange={e =>
                                                            change(i, {
                                                                finalProduct: e.target.value || undefined,
                                                            })
                                                        }
                                                    >
                                                        <option value="">{tr('delivery.none')}</option>
                                                        {[
                                                            ...new Set([...a.deliverables, a.finalProduct]),
                                                        ].map(
                                                            p =>
                                                                p?.trim() && (
                                                                    <option key={p} value={p}>
                                                                        {p}
                                                                    </option>
                                                                ),
                                                        )}
                                                    </select>
                                                </label>
                                            )}
                                        {pinned ? (
                                            <div>
                                                {tr('task.dependencies')} {a.dependsOn.join(tr('punct.list'))}
                                            </div>
                                        ) : (
                                            <Dependencies
                                                a={a}
                                                xs={live}
                                                completed={completed}
                                                change={dependsOn => change(i, { dependsOn })}
                                            />
                                        )}
                                    </>
                                )}
                                <button
                                    disabled={!!policy || !!pinned}
                                    className="remove-assignment"
                                    onClick={() => {
                                        expand(null);
                                        set(xs.filter((_, j) => j !== i));
                                    }}
                                >
                                    {tr('task.deleteAssignment')}
                                </button>
                            </div>
                            <DraftErrors errors={issues.get(i)} />
                            {(skip?.has(a.key)
                                ? extraWarnings(a)
                                : warnings(selected, a, t, s.state.tasks)
                            ).map((m, n) => (
                                <Hint icon="caution" key={n}>
                                    {say(s.settings.language, m)}
                                </Hint>
                            ))}
                        </fieldset>
                    );
                })}
            </div>
            {!pinned && (
                <Tip text={tr('task.addAssignment')}>
                    <button
                        type="button"
                        className="flow-icon"
                        aria-label={tr('task.addAssignment')}
                        disabled={
                            busy ||
                            !capacity.fits ||
                            capacity.added >= capacity.remaining ||
                            xs.length >= capacity.limit
                        }
                        onClick={() => {
                            expand(xs.length);
                            set([...xs, newAssignment(xs, s)]);
                        }}
                    >
                        <Icon name="plus" />
                    </button>
                </Tip>
            )}
            {!deferHistory && !!history.size && (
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
function HistoryRows({ t, s, rows }: { t: Task; s: Snapshot; rows: Assignment[] }) {
    return (
        <>
            {rows.map(a => (
                <StartedRow key={a.id} t={t} s={s} a={a} />
            ))}
        </>
    );
}

export function assignmentEffort(s: Snapshot, a: Input) {
    const i = s.settings.islands.find(i => i.id === a.island);
    return i ? effectiveEffort(i, s.models[i.id], a.model, a.effort) : a.effort;
}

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

// Keep the writer, approval and pending navigation alive while the board replaces the editor.
export function useTaskDraft({
    t,
    s,
    act,
    open,
    initialDetail,
    extra,
}: TaskControls & {
    t: Task;
    initialDetail?: string;
    extra?: string[];
}) {
    const isDraft = t.phase === 'draft';
    const previewRound = t.roundPreview;
    const { writer, flush } = usePlanWriter(t);
    const local = writer.view(t);
    const dirty = !!writer.local;
    const failed = writer.error !== undefined;
    const xs = local
        ? t.phase === 'active'
            ? editorRows({ ...t, roundDraft: local.assignments })
            : local.assignments
        : editorRows(t);
    const excludedKeys = local?.excluded ?? t.draftExcluded;
    const skip = React.useMemo(() => new Set(excludedKeys), [excludedKeys]);
    const [editing, E] = useState<boolean | undefined>(initialDetail ? false : undefined);
    const staged = !!(previewRound || t.roundDraft || local);
    const edit = t.phase === 'active' && (failed || (editing ?? staged));
    const [deciding, decide] = useState(false);
    const update = (assignments: Input[], excluded = skip) => {
        // Renaming an unchecked assignment must not opt it into dispatch.
        if (excluded === skip && assignments.length === xs.length) {
            excluded = new Set(assignments.flatMap((a, i) => (skip.has(xs[i].key) ? [a.key] : [])));
        }
        if (deciding) return;
        writer.edit(
            { assignments, excluded: [...excluded].filter(k => assignments.some(a => a.key === k)) },
            t,
        );
    };
    const inDecision = React.useRef(false);
    const decision = (action: (revision: number) => Promise<unknown>) => {
        if (inDecision.current || deciding || failed) return;
        inDecision.current = true;
        decide(true);
        void act(async () => {
            try {
                const revision = await writer.flush(t.planRevision ?? 0);
                await action(revision);
            } finally {
                inDecision.current = false;
                decide(false);
            }
        });
    };
    const selection = previewRound?.source ?? t.roundSources?.at(-1) ?? t.draftSource;
    const sourceLog = selection && s.logs[selection.thread];
    const selectedBlock = React.useMemo(() => {
        if (!selection || !sourceLog) return;
        return planBlocks(sourceLog).find(p => sameSource(p.source, selection));
    }, [selection, sourceLog]);

    const started = startedAssignments(t);
    const cleaned = (edit || t.phase === 'draft' ? xs : []).map(a => ({
        ...a,
        writeScope: a.writeScope.filter(Boolean),
        deliverables: a.deliverables.filter(Boolean),
    }));
    const issues = draftIssues(
        validate(validationRows(cleaned, started), s.settings.islands, extra ?? [], undefined, s.models, t),
        t.phase === 'draft' && (!dirty || !xs.length) ? t.draft : undefined,
        s,
    );
    if ((t as ReworkTask).reworkDraft && edit) {
        const added = cleaned.slice(t.assignments.length);
        const conflicts = reworkConflicts(t, added);
        added.forEach((a, i) => {
            const index = i + t.assignments.length;
            const errors = issues.get(index) ?? new Set<string>();
            const island = s.settings.islands.find(x => x.id === a.island);
            if (island && snapshotCapabilities(s, island, a.model).capabilities.model?.state !== 'available')
                errors.add(tr('roundTool.catalog'));
            const conflict = conflicts[i];
            if (conflict) errors.add(say(s.settings.language, conflict));
            if (errors.size) issues.set(index, errors);
        });
    }
    const [opening, setOpening] = useState<string>();
    useEffect(() => {
        if (opening && t.coordinator?.thread === opening && s.state.threads.some(th => th.id === opening)) {
            setOpening(undefined);
            open(opening);
        }
    }, [opening, t.coordinator?.thread, s.state.threads, open]);
    const draftAction = (op: 'discuss' | 'plan' | 'repair') =>
        decision(async () => {
            if (op === 'discuss' && t.coordinator?.planning && t.coordinator.thread) {
                open(t.coordinator.thread);
                return;
            }
            const id = await window.coop.task({ op, task: t.id });
            if (op === 'discuss' && id) setOpening(id);
        });
    const offer = t.draftOffer;
    const preview = React.useMemo(
        () =>
            offer
                ? parsePlan(
                      offer.invalid ? '' : offer.raw,
                      s.settings.islands,
                      extra ?? [],
                      undefined,
                      s.models,
                  )
                : undefined,
        [offer?.raw, offer?.invalid, s.settings.islands, extra, s.models],
    );
    const chosen = cleaned.filter(a => !skip.has(a.key));
    const full = fullKeys(t, chosen);
    const configReview = planReview(s, t, chosen);
    const grants = JSON.stringify([
        t.id,
        t.phase,
        local?.revision ?? t.planRevision ?? 0,
        configReview,
        t.descriptionRevision ?? 0,
        s.environments?.[t.id],
        t.draftOffer?.turn,
        t.toolPlan?.key,
        t.toolPlan?.baseline?.patch?.reviews.at(-1)?.revision,
        chosen
            .filter(a => full.includes(a.key))
            .map(a => [planInput(a), s.settings.islands.find(i => i.id === a.island)?.provider]),
    ]);
    const [confirmed, confirm] = useState('');
    useEffect(() => confirm(''), [grants, dirty]);
    const submit = () => {
        if (full.length && confirmed !== grants) return;
        decision(async revision => {
            await window.coop.task({
                op: 'confirmPlan',
                task: t.id,
                revision,
                descriptionRevision: t.descriptionRevision ?? 0,
                phase: t.phase,
                full,
                configReview,
            });
            E(undefined);
            confirm('');
        });
    };

    const add = () => {
        if (!boardCapacity(t, pendingRows(t, xs).length + 1).fits) return;
        update([...xs, newAssignment(xs, s)]);
        E(true);
    };
    return {
        t,
        s,
        isDraft,
        staged,
        edit,
        setEditing: E,
        xs,
        add,
        writer,
        flush,
        dirty,
        failed,
        deciding,
        decision,
        selectedBlock,
        editor: {
            local,
            opening,
            draftAction,
            preview,
            started,
            issues,
            skip,
            update,
            chosen,
            full,
            grants,
            confirmed,
            confirm,
            submit,
        },
    };
}

function RouteReview({ s, t, before, after }: { s: Snapshot; t: Task; before: Assignment; after: Input }) {
    const tr = useT();
    const route = (row: Input, fast?: boolean) => {
        const island = s.settings.islands.find(i => i.id === row.island);
        return (
            <>
                {[
                    island?.name || row.island,
                    row.model || island?.model || tr('chat.defaultModel'),
                    effortLabel(assignmentEffort(s, row)),
                ]
                    .filter(Boolean)
                    .join(' · ')}{' '}
                <ModeTag mode={accessMode(island?.provider, row) ?? 'ask'} />
                {(island?.provider === 'codex' || fast !== undefined) &&
                    ' · ' +
                        tr(
                            (fast ?? t.codexFast) && planCapability(s, row.island, row.model)
                                ? 'roundTool.on'
                                : 'roundTool.off',
                        ) +
                        (fast === undefined ? ' · ' + tr('roundTool.inherit') : '')}
            </>
        );
    };
    return (
        <section className="panel plan-diff" data-testid="route-review">
            <strong>
                {before.key} · {before.title}
            </strong>
            <div className="plan-change">
                <div>
                    <small>{tr('roundTool.current')}</small>
                    <div>{route(before, before.fast)}</div>
                </div>
                <div>
                    <small>{tr('roundTool.proposed')}</small>
                    <div>{route(after, t.toolPlan?.fast)}</div>
                </div>
            </div>
            <p>{tr('roundTool.queue')}</p>
            {t.toolPlan?.fast && <small>{tr('fast.usage')}</small>}
        </section>
    );
}

export function TaskDraft({
    options,
    draft,
    latestRound,
    coordinatorBusy,
    summarizing,
    goalDirty,
    pendingDelivery,
    withdrawable,
}: {
    options: React.ReactNode;
    draft: ReturnType<typeof useTaskDraft>;
    latestRound?: number;
    coordinatorBusy: boolean;
    summarizing: boolean;
    goalDirty: boolean;
    pendingDelivery: boolean;
    withdrawable: boolean;
}) {
    const tr = useT();
    const {
        t,
        s,
        isDraft,
        staged,
        setEditing: E,
        xs,
        writer,
        flush,
        dirty,
        failed,
        deciding,
        decision,
        selectedBlock,
        editor: {
            local,
            opening,
            draftAction,
            preview,
            started,
            issues,
            skip,
            update,
            chosen,
            full,
            grants,
            confirmed,
            confirm,
            submit,
        },
    } = draft;
    const lang = s.settings.language;
    const previewRound = t.roundPreview;
    const offer = t.draftOffer;
    const stale =
        !!local &&
        (local.phase !== t.phase ||
            local.revision < (t.planRevision ?? 0) ||
            (failed && local.revision !== (t.planRevision ?? 0)));
    const from = previewRound?.source.turn;
    const targetId = t.toolPlan?.assignment;
    const rework = (t as ReworkTask).reworkDraft;
    const before = targetId && t.assignments.find(a => a.id === targetId);
    const after = before && t.roundDraft?.find(a => a.key === before.key);
    const expired = !!targetId && (!before || !after || !!before.worktree || started.has(before.key));
    const selectedRaw = from ? selectedBlock?.raw : t.phase === 'draft' ? t.draft?.raw : undefined;
    // Draft: assignments you unchecked are left out when you approve. Checking one also checks what it depends on;
    // unchecking one also unchecks what depends on it, so the approved set never waits on a missing key.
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
        update(xs, next);
    };
    const newCount = isDraft ? chosen.length : pendingRows(t, chosen).length;
    const change = fastChange(t);
    const affected =
        change &&
        pendingRows(t, chosen).filter(a => {
            const before = planConfig(s, { ...t, codexFast: change.before }, a);
            return before.fast !== planConfig(s, t, a).fast;
        });
    const [reviewed, setReviewed] = useState('');
    const fastKey = JSON.stringify([t.planRevision, grants]);
    const proposal = preview && roundDelta(preview.assignments, t.assignments);
    const incoming = proposal?.assignments;
    const adoption = incoming && previewAdoption(s, t, incoming, xs, [...skip]);
    const revision = t.planRevision ?? 0;
    const [openedAt] = useState(revision);
    const [seen, setSeen] = useState<number>();
    // Local edits are already visible in this editor. A replaced snapshot
    // needs a fresh decision even when no elevated grant is requested.
    const reviewVersion =
        !full.length &&
        !change &&
        (seen !== undefined || (openedAt !== revision && local?.revision !== revision));
    const changedVersion = reviewVersion && seen !== revision;
    const resetConsent = () => {
        confirm('');
        setReviewed('');
        setSeen(-1);
    };
    useEffect(() => setReviewed(''), [fastKey, dirty]);
    const submitted =
        (isDraft || !!t.toolPlan) &&
        !dirty &&
        (t.draftTurn || t.toolPlan) &&
        s.state.threads
            .find(th => th.id === t.coordinator?.thread)
            ?.taskRequests?.some(r => r.task === t.id && r.submitted && r.revision === t.planRevision);
    const checks = inspectPlan(
        t,
        chosen,
        s.environments?.[t.id],
        s.state.projects.find(p => p.id === t.project)?.verify,
    );
    // Like TaskPlans.apply, allow a mixed human batch: blocked rows stay parked.
    // An unchanged row that never ran because an old prerequisite stopped
    // isn't a sixth new job. Keep it in the graph, not in this batch's bulk
    // edits. More exposes it. Never fold edits, validation failures or grants.
    const [managing, manage] = useState(false);
    const parked = new Set<string>();
    if (!isDraft && !targetId && newCount) {
        const approved = new Map(t.assignments.map(a => [a.key, a]));
        for (const [i, x] of chosen.entries()) {
            const old = approved.get(x.key);
            if (
                !old ||
                started.has(x.key) ||
                issues.has(i) ||
                full.includes(x.key) ||
                checks[i]?.blocked ||
                !blockers(t, old).length ||
                chosen.some(row => !approved.has(row.key) && row.dependsOn.includes(x.key))
            )
                continue;
            if (JSON.stringify(planInput(x)) === JSON.stringify(planInput(old))) parked.add(x.key);
        }
    }
    const currentRow = (row: { key: string }) => !started.has(row.key) && !parked.has(row.key);
    const candidates = checks.filter(currentRow);
    const reviewRows = chosen.filter(currentRow);
    const blocked = candidates.filter(c => c.blocked);
    const allBlocked = !!blocked.length && blocked.length === candidates.length;
    const grantPending = !!full.length && grants !== confirmed;
    const gates: [unknown, string][] = [
        [failed, 'task.unsaved'],
        [stale, 'cardPlan.stale'],
        [deciding, 'r6Board.applying'],
        [t.coordinator?.planning, 'task.coordinatorPlanning'],
        [summarizing, 'board.summarizing'],
        [coordinatorBusy, 'r6Board.reply'],
        [offer, 'task.reviewDraft'],
        [expired, 'roundTool.expired'],
        [goalDirty, 'r6Board.goal'],
        [pendingDelivery, 'polish.pending'],
        [!boardCapacity(t, newCount).fits, 'engine.tooManyAssignments'],
        [issues.size, 'engine.fixTheDraftIssuesFirst'],
        [!chosen.length || (!isDraft && !staged), 'r6Board.empty'],
        [allBlocked, 'preflight.blocked'],
        [dirty && (change || full.length), 'task.saving'],
        [change && reviewed !== fastKey, 'r6Board.fast'],
        [grantPending, 'r6Board.grant'],
        [changedVersion, 'qa.review'],
    ];
    const reason = gates.find(([blocked]) => blocked)?.[1];
    const destination =
        reason === 'task.reviewDraft'
            ? '[data-testid="draft-offer"]'
            : reason === 'r6Board.fast'
              ? '[data-testid="fast-change"]'
              : reason === 'r6Board.goal'
                ? '.task-goal-edit'
                : undefined;
    const reasonId = React.useId();
    const reveal = (e: React.MouseEvent, selector: string) => {
        const target = e.currentTarget
            .closest('.taskpage, .inline-plan')
            ?.querySelector<HTMLElement>(selector);
        if (!target) return;
        const container = target.closest<HTMLDetailsElement>('.review-options');
        if (container) container.open = true;
        if (target.tagName === 'DETAILS') (target as HTMLDetailsElement).open = true;
        if (selector === '[data-testid="draft-offer"]') {
            const diff = target.querySelector<HTMLElement>('.plan-diff');
            if (diff) {
                diff.focus({ preventScroll: true });
                diff.scrollIntoView({ block: 'center' });
                return;
            }
        }
        const focus =
            target.querySelector<HTMLElement>('.preflight-block') ??
            target.querySelector<HTMLElement>('.draft-errors') ??
            target.querySelector<HTMLElement>('summary,button,input') ??
            target;
        if (focus.tabIndex < 0) focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
        focus.scrollIntoView({ block: 'center' });
    };
    const historyIssues = xs.flatMap((a, i) =>
        started.get(a.key) === a && issues.has(i)
            ? [...issues.get(i)!].map(message => a.key + ' · ' + message)
            : [],
    );
    return (
        <>
            <div className="draft-scroll">
                <div className="plan-heading">
                    <h2>
                        {isDraft
                            ? tr('task.assignmentDraft')
                            : targetId
                              ? tr('board.move')
                              : newCount || from || t.toolPlan || rework
                                ? tr('task.nextRoundTitle')
                                : tr('task.editAssignments')}
                    </h2>
                    <small className="plan-phase">
                        {!isDraft &&
                            !!pendingRows(t, xs).length &&
                            tr('board.round', { n: (latestRound ?? 0) + 1 }) + ' · '}
                        {(submitted
                            ? tr('queue.submitted', { n: revision })
                            : tr('qa.current', { n: revision })) + ' · '}
                        {tr(targetId ? 'roundTool.pending' : 'task.pendingPlan')}
                    </small>
                </div>
                <details
                    className="review-options"
                    open={!xs.length || undefined}
                    onToggle={e => manage(e.currentTarget.open)}
                >
                    <summary>
                        {tr('delivery.more')} · {t.title}
                    </summary>
                    {!issues.size && boardCapacity(t, newCount).fits && <Capacity t={t} added={newCount} />}
                    {options}
                </details>
                {(issues.size > 0 || !boardCapacity(t, newCount).fits) && <Capacity t={t} added={newCount} />}
                {change && (
                    <section className="panel plan-diff" data-testid="fast-change">
                        <strong>
                            {tr(change.before ? 'roundTool.on' : 'roundTool.off')} →{' '}
                            {tr(change.after ? 'roundTool.on' : 'roundTool.off')}
                        </strong>
                        <p>
                            {tr('board.preview')} ({affected?.length}) ·{' '}
                            {affected?.map(a => a.key).join(tr('punct.list'))}
                        </p>
                        <label className="inline">
                            <input
                                type="checkbox"
                                checked={!dirty && reviewed === fastKey}
                                disabled={dirty || failed || deciding || !!offer || coordinatorBusy}
                                onChange={e => setReviewed(e.target.checked ? fastKey : '')}
                            />
                            {tr('task.confirm')} · {tr('board.preview')}
                        </label>
                    </section>
                )}
                {t.stagedWork?.map(w => (
                    <div key={w.key} className="co-check">
                        <b>
                            {w.key} · {tr('co.' + w.checkMode)} {w.reviewerKey}{' '}
                            {w.reviewer && s.settings.islands.find(i => i.id === w.reviewer)?.name} ·{' '}
                            {tr('co.release')} · {tr(w.gate === 'review' ? 'chat.you' : 'inbox.automatic')}
                        </b>
                        <button
                            disabled={deciding || failed || !!t.draftOffer}
                            onClick={() =>
                                decision(revision =>
                                    window.coop.task({
                                        op: 'discardWork',
                                        task: t.id,
                                        revision,
                                        key: w.key,
                                    }),
                                )
                            }
                        >
                            {tr('task.deleteAssignment')} ·{' '}
                            {[w.key, w.reviewerKey].filter(Boolean).join(' + ')}
                        </button>
                        {w.criteria.map((c, i) => (
                            <div key={i}>{c}</div>
                        ))}
                        {w.checkMode !== 'none' && <small>{tr('co.rule', { n: w.maxRevisions })}</small>}
                        {w.sharing && (
                            <small>
                                {tr('co.share')} ·{' '}
                                {[
                                    w.implementer,
                                    w.reviewer ??
                                        (w.checkMode === 'coordinator' ? t.coordinator?.island : undefined),
                                ]
                                    .map(id => s.settings.islands.find(i => i.id === id)?.name)
                                    .filter(Boolean)
                                    .join(' · ')}
                            </small>
                        )}
                    </div>
                ))}
                {!offer &&
                    !failed &&
                    !dirty &&
                    !t.toolPlan &&
                    (t.planUndo || t.draftEdited || t.roundDraft) && (
                        <CurrentChanges key={revision} s={s} t={t} chosen={chosen} />
                    )}
                {t.toolPlan?.baseline?.patch && <PatchReview patch={t.toolPlan.baseline.patch} s={s} />}
                {from && (
                    <Hint tone="soft" className="draft-pick-hint" data-testid="next-round-hint">
                        {tr('task.nextRoundHint')}{' '}
                        {selectedBlock?.assignments
                            .map((a, i) => {
                                const k = previewRound?.assignments[i]?.key;
                                return k && k !== a.key ? a.key + ' → ' + k : '';
                            })
                            .filter(Boolean)
                            .join(tr('punct.list'))}
                    </Hint>
                )}
                {isDraft && t.coordinator && (
                    <div className="actions">
                        <button
                            disabled={!!opening || deciding || failed}
                            onClick={() => draftAction('discuss')}
                        >
                            {tr('task.discuss')}
                        </button>
                        <button
                            disabled={deciding || failed || coordinatorBusy || t.coordinator.planning}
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
                                disabled={deciding || failed || coordinatorBusy || t.coordinator.planning}
                                onClick={() => draftAction('repair')}
                            >
                                {tr('task.askCoordinatorToRevise')}
                            </button>
                        )}
                    </div>
                )}
                {failed && (
                    <div role="alert" className="panel plan-failure">
                        <b>{tr('task.unsaved')}</b> {writer.error}
                        {stale && (
                            <>
                                <p>{tr('cardPlan.stale')}</p>
                                <PlanDiff current={xs} incoming={editorRows(t)} s={s} />
                            </>
                        )}
                        <div className="actions">
                            <button
                                disabled={local?.phase !== t.phase}
                                onClick={() => {
                                    writer.retry(t);
                                    flush();
                                }}
                            >
                                {tr(stale ? 'task.useLocal' : 'task.retrySave')}
                            </button>
                            <button onClick={() => writer.discard()}>{tr('task.useStored')}</button>
                        </div>
                    </div>
                )}
                {offer && (
                    <section
                        key={JSON.stringify([revision, offer.turn])}
                        className="panel"
                        data-testid="draft-offer"
                    >
                        <p>{tr('task.reviewDraft')}</p>
                        {incoming && <Capacity t={t} added={incoming.length} />}
                        {!!proposal?.reused.length && (
                            <p>{tr('task.reused', { keys: proposal.reused.join(tr('punct.list')) })}</p>
                        )}
                        {incoming && (
                            <PlanDiff
                                current={pendingRows(t, xs)}
                                incoming={incoming}
                                baseline={adoption?.baseline}
                                s={s}
                            />
                        )}
                        {adoption && <PlanChecks s={s} t={t} rows={adoption.rows} proposal />}
                        {!!preview?.problems.length && (isDraft || !incoming?.length) && (
                            <DraftErrors errors={new Set(preview.problems.map(p => say(lang, p)))} />
                        )}
                        <details>
                            <summary>{tr('task.coordinatorResponse')}</summary>
                            <pre className="offer-raw" tabIndex={0}>
                                {offer.raw}
                            </pre>
                        </details>
                        <div className="actions offer-actions">
                            <button
                                disabled={
                                    !!targetId ||
                                    !!rework ||
                                    failed ||
                                    deciding ||
                                    coordinatorBusy ||
                                    !incoming?.length ||
                                    !boardCapacity(t, incoming.length).fits
                                }
                                onClick={() =>
                                    decision(revision =>
                                        window.coop.task({
                                            op: 'replaceDraft',
                                            task: t.id,
                                            turn: offer.turn,
                                            revision,
                                        }),
                                    )
                                }
                            >
                                {tr('task.replaceDraft')}
                            </button>
                            <button
                                disabled={failed || deciding || coordinatorBusy}
                                onClick={() =>
                                    decision(revision =>
                                        window.coop.task({
                                            op: 'keepDraft',
                                            task: t.id,
                                            turn: offer.turn,
                                            revision,
                                        }),
                                    )
                                }
                            >
                                {tr('task.keepDraft')}
                            </button>
                        </div>
                    </section>
                )}
                {t.planUndo && !dirty && (
                    <div className="actions">
                        <button
                            disabled={deciding || coordinatorBusy}
                            onClick={() =>
                                decision(revision =>
                                    window.coop.task({ op: 'undoPlan', task: t.id, revision }),
                                )
                            }
                        >
                            {tr('task.undoPlan')}
                        </button>
                    </div>
                )}
                {selectedRaw !== undefined && (
                    <details>
                        <summary>{tr('task.coordinatorResponse')}</summary>
                        <pre>{selectedRaw}</pre>
                    </details>
                )}
                {isDraft && (
                    <Hint tone="soft" className="draft-pick-hint" data-testid="split-cost">
                        {tr('board.splitCost')}
                        {xs.length > 1 ? ' ' + tr('board.includeHint') : ''}
                    </Hint>
                )}
                {targetId &&
                    (expired ? (
                        <Hint tone="soft" role="alert">
                            {tr('roundTool.expired')}
                        </Hint>
                    ) : (
                        before && after && <RouteReview s={s} t={t} before={before} after={after} />
                    ))}
                {rework && (
                    <Hint tone="soft" data-testid="rework-draft">
                        {tr('rework.title')} · {rework.reason}
                        {reworkRows(t, rework, rework.lang)?.map(({ source, row, check }) => (
                            <div key={source.id}>
                                {tr(check ? 'rework.check' : 'rework.title')} · {source.key} → {row.key}
                            </div>
                        ))}
                    </Hint>
                )}
                {!offer && candidates.some(c => c.findings.length) && (
                    <div className="current-preflight">
                        <PlanChecks
                            s={s}
                            t={t}
                            rows={reviewRows}
                            result={candidates}
                            locked={dirty || deciding || failed || stale || coordinatorBusy}
                        />
                    </div>
                )}
                {targetId && <DraftErrors errors={new Set([...issues.values()].flatMap(set => [...set]))} />}
                {!targetId && !(isDraft && t.coordinator?.planning) && (
                    <AssignmentEditor
                        deferHistory
                        parked={managing ? undefined : parked}
                        busy={deciding}
                        started={started}
                        issues={issues}
                        xs={xs}
                        set={v => update(v)}
                        t={t}
                        s={s}
                        skip={isDraft ? skip : undefined}
                        pick={isDraft ? pick : undefined}
                    />
                )}
                {!targetId && <DraftErrors errors={issues.get(-1)} />}
                {!targetId && <DraftErrors errors={new Set(historyIssues)} />}
                {!offer && full.length > 0 && (
                    <label className="inline plan-permissions">
                        <input
                            type="checkbox"
                            disabled={dirty || deciding || failed || stale || coordinatorBusy}
                            checked={grants === confirmed}
                            onChange={e => confirm(e.target.checked ? grants : '')}
                        />
                        <span>
                            {tr('task.confirmAccess', { keys: full.join(tr('punct.list')) })}{' '}
                            {tr('task.batchWarning')}
                        </span>
                    </label>
                )}
                {reviewVersion && !offer && (
                    <label className="inline plan-revision">
                        <input
                            type="checkbox"
                            checked={seen === revision}
                            disabled={dirty || deciding || failed || stale || coordinatorBusy}
                            onChange={e => {
                                setSeen(e.target.checked ? revision : -1);
                            }}
                        />
                        {tr('qa.review')} · {tr('qa.current', { n: revision })}
                    </label>
                )}
                {!targetId && !!started.size && (
                    <details className="draft-history">
                        <summary>
                            {tr('task.startedAssignments')} · {started.size}
                        </summary>
                        <HistoryRows t={t} s={s} rows={[...started.values()]} />
                    </details>
                )}
            </div>
            <div className="actions plan-commit">
                <small role="status" data-testid="plan-save">
                    {failed ? (
                        <button
                            onClick={e =>
                                e.currentTarget
                                    .closest('.taskpage, .inline-plan')
                                    ?.querySelector('.plan-failure')
                                    ?.scrollIntoView({ block: 'center' })
                            }
                        >
                            {tr('task.unsaved')}
                        </button>
                    ) : (
                        tr(dirty ? 'task.saving' : 'verify.saved')
                    )}
                </small>
                {!skip.size && isDraft && (
                    <span className="plan-total">
                        {tr('board.countOf', { n: chosen.length, total: xs.length })}
                    </span>
                )}
                {!offer && full.length > 0 && (
                    <button
                        type="button"
                        className="grant-jump"
                        data-pending={grants !== confirmed}
                        onClick={event => {
                            const check = event.currentTarget
                                .closest('.taskpage, .inline-plan')
                                ?.querySelector<HTMLInputElement>('.plan-permissions input');
                            check?.focus({ preventScroll: true });
                            check?.scrollIntoView({ block: 'center' });
                        }}
                    >
                        <Icon name={grants === confirmed ? 'done' : 'unlock'} />
                        {tr('r6Board.locate')} · {full.length}
                    </button>
                )}
                {!offer && !!blocked.length && (
                    <button type="button" onClick={e => reveal(e, '.current-preflight > details')}>
                        {tr('preflight.title')} · {tr('preflight.blocked')} {blocked.length}
                    </button>
                )}
                {!!reason && (
                    <span
                        role="status"
                        id={reasonId}
                        className="plan-reason"
                        data-duplicate={reason === 'preflight.blocked' || reason === 'r6Board.grant'}
                    >
                        {reason === 'qa.review' ? (
                            <button type="button" onClick={e => reveal(e, '.plan-revision')}>
                                {tr(reason)}
                            </button>
                        ) : destination ? (
                            <button onClick={e => reveal(e, destination)}>{tr(reason)}</button>
                        ) : (
                            tr(reason)
                        )}
                    </span>
                )}
                {!isDraft && (
                    <>
                        <Tip text={tr('chat.backToTaskBoard')}>
                            <button
                                className="flow-icon"
                                type="button"
                                aria-label={tr('chat.backToTaskBoard')}
                                disabled={deciding || failed}
                                onClick={() =>
                                    decision(async () => {
                                        resetConsent();
                                        E(false);
                                    })
                                }
                            >
                                <Icon name="back" />
                            </button>
                        </Tip>
                        {staged && !offer && (
                            <button
                                disabled={deciding || failed}
                                onClick={() =>
                                    decision(async revision => {
                                        resetConsent();
                                        await window.coop.task({
                                            op: 'cancelRound',
                                            task: t.id,
                                            revision,
                                        });
                                        E(false);
                                    })
                                }
                            >
                                {tr(targetId ? 'roundTool.discard' : 'task.discardRound')}
                            </button>
                        )}
                    </>
                )}
                {!!issues.size && (
                    <button
                        className="jump-error"
                        onClick={e => {
                            const first = e.currentTarget
                                .closest('.taskpage, .inline-plan')
                                ?.querySelector<HTMLElement>('.draft-errors[role=alert]');
                            first?.focus({ preventScroll: true });
                            first?.scrollIntoView({ block: 'center' });
                        }}
                    >
                        {tr('task.jumpToError')}
                    </button>
                )}
                {isDraft &&
                    !offer &&
                    (confirmed || reviewed || (!change && !full.length && !changedVersion)) && (
                        <button type="button" disabled={deciding} onClick={resetConsent}>
                            {tr('tray.cancel')}
                        </button>
                    )}
                <button
                    type="button"
                    className="primary"
                    disabled={!!reason}
                    aria-describedby={reason ? reasonId : undefined}
                    onClick={() => {
                        if (!reason) submit();
                    }}
                >
                    {tr(
                        (!isDraft || withdrawable) && (t.halted || !t.autoDispatch || !newCount)
                            ? 'task.applyPlan'
                            : 'task.approveAndDispatch',
                    )}
                    {skip.size
                        ? ' · ' + tr('board.countOf', { n: chosen.length, total: xs.length })
                        : newCount
                          ? ' · ' + countText('cardPlan.count', newCount)
                          : ''}
                    {!offer &&
                        !!blocked.length &&
                        !allBlocked &&
                        ' · ' + tr('preflight.blocked') + ' ' + blocked.length}
                </button>
            </div>
        </>
    );
}
