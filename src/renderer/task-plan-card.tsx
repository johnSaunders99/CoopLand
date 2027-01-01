import { afterReplacement, Findings } from './task-preflight';
import { preflight, inspectPlan } from '../shared/task-preflight';
import { PlanDiff, previewAdoption } from './task-plan-diff';
import { hasEdits, pendingRows } from '../shared/task-plan-diff';
import React, { createContext, useContext, useState } from 'react';
import { effectiveEffort, modelEntry } from '../shared/agents';
import { countText, effortLabel, say, tr as t } from '../shared/i18n';
import { planAction, reviewBlock, warnings, type Task, type AdoptPlan, type Command } from '../shared/tasks';
import { sameSource, planAnchor, type PlanBlock } from '../shared/task-plan-blocks';
import type { Snapshot, Thread } from '../shared/types';
import { useT } from './language';
import { roundGroups } from './round-view';
import './task-plan-card.css';

export const PlanContext = createContext<
    | {
          s: Snapshot;
          thread: Thread;
          task?: Task;
          locked?: string;
          open(id: string): void;
          adopt(command: AdoptPlan): Promise<void>;
          decide?(command: Command): Promise<unknown>;
      }
    | undefined
>(undefined);

export function adoptedRoundLabel(plan: PlanBlock, task?: Task): string | undefined {
    if (!task) return;
    const groups = roundGroups(task);
    const byRound = (n: number) => groups.find(g => g.round === n)?.label ?? t('board.round', { n });
    if (sameSource(task.draftSource, plan.source)) return byRound(1);
    const idx = task.roundSources?.findIndex(s => sameSource(s, plan.source)) ?? -1;
    if (idx >= 0) return byRound(task.roundSources?.[idx].round ?? idx + 2);
    if (!task.draftSource && task.draftTurn === plan.source.turn) return byRound(1);
}

export function TaskPlanCard({ plan, children }: React.PropsWithChildren<{ plan: PlanBlock }>) {
    const ctx = useContext(PlanContext),
        tr = useT();
    const submitting = React.useRef(false);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        [showDiff, setShowDiff] = useState(false),
        [expanded, setExpanded] = useState(false);
    if (!ctx || ctx.thread.id !== plan.source.thread) return <>{children}</>;
    const { thread, task, s } = ctx;
    const { islands, language } = s.settings;
    const extra = s.state.projects.find(p => p.id === thread.project)?.extra ?? [];
    const action = planAction(plan, task);
    const comparing =
        task && (sameSource(task.draftOffer?.source, plan.source) || (action !== 'open' && hasEdits(task)));
    const opening = action === 'open';
    const pending =
        opening &&
        task &&
        (task.phase === 'draft' || comparing || sameSource(task.roundPreview?.source, plan.source));
    const offered = !!task && sameSource(task.draftOffer?.source, plan.source);
    const selected = opening && !offered;
    const compareRows =
        task && !selected && (task.phase === 'draft' || task.roundDraft || task.roundPreview)
            ? pendingRows(task)
            : [];
    const adopted = opening && !!task && !pending && !error;
    const compact = adopted && !expanded;
    const roundLabel =
        selected && task
            ? sameSource(task.roundPreview?.source, plan.source)
                ? tr('board.round', { n: (roundGroups(task)[0]?.round ?? 0) + 1 })
                : adoptedRoundLabel(plan, task)
            : undefined;
    const { assignments, issues, rows, original, reused } =
        opening && !pending
            ? {
                  assignments: plan.assignments,
                  issues: [],
                  rows: plan.assignments,
                  original: plan.assignments,
                  reused: [],
              }
            : reviewBlock(plan, islands, s.models, extra, task);
    const locked = !opening && ctx.locked;
    const disabled = busy || !!locked || (!opening && (!!issues.length || !assignments.length));
    const choose = async (decision?: 'replaceDraft' | 'keepDraft') => {
        if (disabled || submitting.current) return;
        if (opening && task && !decision) return ctx.open(task.id);
        submitting.current = true;
        setBusy(true);
        setError('');
        try {
            if (decision && task && ctx.decide) {
                await ctx.decide({
                    op: decision,
                    task: task.id,
                    turn: plan.source.turn,
                    revision: task.planRevision ?? 0,
                });
                return;
            }
            await ctx.adopt({
                op: 'adoptPlan',
                source: plan.source,
                raw: plan.raw,
                through: s.logs[thread.id]?.at(-1)?.seq ?? 0,
                ...(task && { task: task.id, revision: task.planRevision ?? 0 }),
            });
        } catch (e) {
            setError(
                String(e).replace(/^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/, ''),
            );
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    };
    const adoption = task && offered ? previewAdoption(s, task, assignments) : undefined;
    const heading = plan.fields.title || (adopted ? task?.title : '') || tr('task.assignmentDraft');
    const summaryMeta = [
        plan.version && tr('review.version', { version: plan.version }),
        roundLabel,
        countText('cardPlan.count', assignments.length),
        selected && tr('promote.selected'),
        selected && pending && task && hasEdits(task) && tr('files.status.modified'),
        offered && tr('task.comparePlan'),
    ]
        .filter(Boolean)
        .join(' · ');
    return (
        <section
            className={'task-plan-card' + (compact ? ' compact' : '')}
            data-testid="task-plan-card"
            data-compact={compact ? 'true' : undefined}
            data-turn={planAnchor(plan.source)}
        >
            <div className="plan-heading">
                <strong>{heading}</strong>
                <span>{summaryMeta}</span>
            </div>
            {!compact && (
                <>
                    {plan.fields.goal && <div className="plan-goal">{plan.fields.goal}</div>}
                    {!!reused.length && (
                        <div className="plan-hint">
                            {tr('task.reused', { keys: reused.join(tr('punct.list')) })}
                        </div>
                    )}
                    {!adopted && !!assignments.length && (
                        <Findings
                            rows={adoption?.rows ?? assignments}
                            checks={
                                task
                                    ? inspectPlan(
                                          task,
                                          adoption?.rows ?? rows,
                                          adoption
                                              ? afterReplacement(s.environments?.[task.id])
                                              : s.environments?.[task.id],
                                          s.state.projects.find(p => p.id === thread.project)?.verify,
                                      ).slice(adoption ? 0 : -assignments.length)
                                    : preflight(
                                          assignments,
                                          {},
                                          s.state.projects.find(p => p.id === thread.project)?.verify,
                                      )
                            }
                        />
                    )}
                    {assignments.map((a, n) => {
                        const island = islands.find(i => i.id === a.island);
                        const list = island ? s.models[island.id] : undefined;
                        const model = a.model || island?.model || modelEntry(island, list)?.model;
                        const effort = island ? effectiveEffort(island, list, a.model, a.effort) : a.effort;
                        const access =
                            a.permission === 'read'
                                ? tr('chat.readOnly')
                                : a.permission === 'ask'
                                  ? tr('chat.askEachTime')
                                  : a.permission === 'full'
                                    ? tr(
                                          island?.provider === 'acp'
                                              ? 'models.turboOption'
                                              : 'chat.fullAccess',
                                      )
                                    : a.permission;
                        const notices =
                            (opening && !pending) || issues.length
                                ? []
                                : warnings(rows, a, task, s.state.tasks);
                        return (
                            <div key={n} className="plan-assignment">
                                <strong>
                                    <bdi>
                                        {original[n].key !== a.key && original[n].key + ' → '}
                                        {a.key}
                                    </bdi>{' '}
                                    · {a.title}
                                </strong>
                                <div>
                                    {[
                                        island?.name || a.island,
                                        model || tr('chat.defaultModel'),
                                        effortLabel(effort, language) || tr('chat.defaultEffort'),
                                        access,
                                    ].join(' · ')}
                                </div>
                                <div>
                                    {tr('task.dependencies')}
                                    {tr('punct.colon')}
                                    {a.dependsOn.join(tr('punct.list')) || tr('task.none')}
                                </div>
                                {(a.permission !== 'read' || !!a.writeScope.length) && (
                                    <div className={!a.writeScope.length ? 'plan-warning' : undefined}>
                                        {tr('task.writablePaths')}
                                        {tr('punct.colon')}
                                        {a.writeScope.join(tr('punct.list')) || tr('task.unrestricted')}
                                    </div>
                                )}
                                {notices.map((m, i) => (
                                    <div key={i} className="plan-warning">
                                        {say(language, m)}
                                    </div>
                                ))}
                            </div>
                        );
                    })}
                    {assignments.some(a => a.permission === 'full') && (
                        <div className="plan-warning">{tr('task.batchWarning')}</div>
                    )}
                    {issues.map((m, n) => (
                        <div key={n} className="plan-warning">
                            {say(language, m)}
                        </div>
                    ))}
                    <details>
                        <summary>{tr('cardPlan.raw')}</summary>
                        {children}
                    </details>
                    {!!compareRows.length && (
                        <details open={offered} onToggle={e => setShowDiff(e.currentTarget.open)}>
                            <summary>{tr('task.comparePlan')}</summary>
                            {(offered || showDiff) && (
                                <PlanDiff
                                    s={s}
                                    current={compareRows}
                                    incoming={assignments}
                                    baseline={adoption?.baseline}
                                />
                            )}
                        </details>
                    )}
                    {pending && <div className="plan-hint">{tr('task.pendingPlan')}</div>}
                    {!opening && (
                        <div className="plan-hint">
                            {locked ||
                                (task && hasEdits(task) ? tr('task.reviewDraft') : tr('cardPlan.review'))}
                        </div>
                    )}
                </>
            )}
            {error && (
                <div className="plan-warning" role="alert">
                    {error}
                </div>
            )}
            <div className="plan-actions">
                <button
                    type="button"
                    className="primary"
                    disabled={disabled}
                    title={!task ? tr('share.coordinator') : undefined}
                    aria-busy={busy}
                    onClick={() => void choose()}
                >
                    {tr(
                        comparing && !offered
                            ? 'task.comparePlan'
                            : 'cardPlan.' + (action === 'continue' ? 'next' : action),
                    )}
                </button>
                {offered && ctx.decide && (
                    <>
                        <button
                            type="button"
                            disabled={disabled || !!ctx.locked || !!issues.length || !assignments.length}
                            onClick={() => void choose('replaceDraft')}
                        >
                            {tr('task.replaceDraft')}
                        </button>
                        <button
                            type="button"
                            disabled={disabled || !!ctx.locked}
                            onClick={() => void choose('keepDraft')}
                        >
                            {tr('task.keepDraft')}
                        </button>
                    </>
                )}
                {adopted && (
                    <button
                        type="button"
                        className="plan-toggle"
                        data-testid="task-plan-toggle"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(v => !v)}
                    >
                        {tr(expanded ? 'cardPlan.collapse' : 'cardPlan.details')}
                    </button>
                )}
            </div>
        </section>
    );
}
