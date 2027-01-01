import React, { useMemo, useState } from 'react';
import { countText, language as activeLang, tokens, tr } from '../../shared/i18n';
import { compact, num, tokenSummary } from '../../shared/i18n/format';
import {
    buildThreadInsights,
    type BudgetLimitInsight,
    type ContextAttachmentItem,
    type CostStatus,
    type GoalCriterion,
    type ThreadInsights,
    type UsageBucketSummary,
} from '../../shared/insights';
import { usdAmount } from '../../shared/ledger';
import type { Options, Snapshot, Thread } from '../../shared/types';
import type { DraftPart } from '../perf/drafts';
import { Icon } from '../status-badge';
import { summarizeDraftParts } from './draft-summary';
import { WorkspaceSummary } from './WorkspaceSummary';
import './insights.css';

export type InsightTab = 'usage' | 'goal' | 'context' | 'workspace';

const tabs: readonly InsightTab[] = ['usage', 'goal', 'context', 'workspace'];

function formatTokens(n: number | null, estimated = false) {
    if (n == null) return '—';
    const summary = tokenSummary(activeLang(), n, value => tokens(n, (estimated ? '≈' : '') + value));
    return summary.text;
}

function formatCompactCount(n: number | null) {
    if (n == null) return '—';
    return compact(activeLang(), n);
}

function costDisplay(cost: number | null, status: CostStatus, unknownCount: number) {
    if (cost != null && status === 'reported') return 'US$' + usdAmount(cost, true);
    if (cost != null && status === 'partial')
        return 'US$' + usdAmount(cost, true) + ' · ' + tr('insights.usage.costPartial', { n: unknownCount });
    if (status === 'not_applicable') return tr('insights.usage.costNotApplicable');
    return tr('insights.usage.costUnknown');
}

function criterionLabel(c: GoalCriterion) {
    switch (c.kind) {
        case 'approval_gate':
            return tr(
                c.detailCode === 'auto' ? 'insights.goal.criterion.auto' : 'insights.goal.criterion.approval',
            );
        case 'model_check':
            return tr('insights.goal.criterion.modelCheck');
        case 'custom_criterion':
            return c.label ?? '';
        case 'deliverables':
            return tr('insights.goal.criterion.deliverables', { n: c.total ?? c.count ?? 0 });
        case 'verification':
            return tr('insights.goal.criterion.verification');
        case 'dependencies':
            return tr('insights.goal.criterion.dependencies', {
                done: c.count ?? 0,
                total: c.total ?? 0,
            });
        case 'worktree_merge':
            return tr('insights.goal.criterion.worktree');
        case 'task_phase':
            return tr('insights.goal.criterion.phase');
        case 'task_assignments':
            return tr('insights.goal.criterion.assignments', {
                done: c.count ?? 0,
                total: c.total ?? 0,
            });
        case 'task_reviews':
            return tr('insights.goal.criterion.reviews', { n: c.count ?? 0 });
        case 'task_summary':
            return tr('insights.goal.criterion.summary');
    }
}

function criterionIcon(status: GoalCriterion['status']) {
    if (status === 'met') return 'done' as const;
    if (status === 'failed') return 'error' as const;
    if (status === 'pending') return 'clock' as const;
    return 'info' as const;
}

function budgetScopeLabel(scope: BudgetLimitInsight['scope']) {
    if (scope === 'turn') return tr('budget.turn');
    if (scope === 'assignment') return tr('task.assignment');
    return tr('ledger.task');
}

function attachmentEstimate(item: ContextAttachmentItem) {
    if (item.estimatedTokens != null) return '≈' + num(activeLang(), item.estimatedTokens);
    if (item.status === 'none' || item.status === 'excluded') return '—';
    return tr('insights.context.estimateUnknown');
}

function UsageCard({
    label,
    bucket,
    showNotApplicable = false,
}: {
    label: string;
    bucket: UsageBucketSummary;
    showNotApplicable?: boolean;
}) {
    const costLine =
        bucket.costStatus === 'not_applicable' && !showNotApplicable
            ? null
            : costDisplay(bucket.cliCostUsd, bucket.costStatus, bucket.unknownCostTurns);
    return (
        <div className="insights-card">
            <small>{label}</small>
            <strong>{formatTokens(bucket.tokens, bucket.estimated)}</strong>
            {costLine && <small>{costLine}</small>}
            {bucket.unreportedTurns > 0 && (
                <small>{tr('external.missing', { n: bucket.unreportedTurns })}</small>
            )}
        </div>
    );
}

function dismissPopover() {
    if (typeof document !== 'undefined' && document.body) {
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }
}

export function ThreadInsights({
    insights,
    defaultTab,
    onOpenTask,
    onOpenFiles,
}: {
    insights: ThreadInsights;
    defaultTab?: InsightTab;
    onOpenTask?: (taskId: string) => void;
    onOpenFiles?: () => void;
}) {
    const [tab, setTab] = useState<InsightTab>(defaultTab ?? (insights.goal.hasGoal ? 'goal' : 'usage'));

    const onKeyDown = (e: React.KeyboardEvent, idx: number) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const next = (idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        setTab(tabs[next]);
    };

    const { goal, context, usage, workspace } = insights;

    return (
        <div className="insights" data-testid="insights-panel">
            <div className="insights-tabs" role="tablist" aria-label={tr('insights.tabs')}>
                {tabs.map((id, idx) => (
                    <button
                        key={id}
                        type="button"
                        role="tab"
                        className="insights-tab"
                        aria-selected={tab === id}
                        data-testid={'insights-tab-' + id}
                        onClick={() => setTab(id)}
                        onKeyDown={e => onKeyDown(e, idx)}
                    >
                        {tr('insights.tab.' + id)}
                    </button>
                ))}
            </div>

            {tab === 'usage' && (
                <div className="insights-body" role="tabpanel" data-testid="insights-panel-usage">
                    <p className="insights-note">{tr('insights.usage.billingNote')}</p>

                    {usage.localEstimateOnlyTokens != null && (
                        <div className="insights-row" data-testid="insights-estimate-only">
                            <span>
                                {tr('insights.usage.estimateOnly', {
                                    n: num(activeLang(), usage.localEstimateOnlyTokens),
                                })}
                            </span>
                        </div>
                    )}

                    {usage.external && (
                        <section className="insights-section" data-testid="insights-external-usage">
                            <h4>{tr('insights.usage.externalSplit')}</h4>
                            <div className="insights-cards">
                                <div className="insights-card">
                                    <small>{tr('external.before')}</small>
                                    <strong>
                                        {usage.external.beforeAttach.state === 'not_applicable'
                                            ? '—'
                                            : usage.external.beforeAttach.state === 'captured'
                                              ? formatTokens(usage.external.beforeAttach.tokens)
                                              : tr('external.unknown')}
                                    </strong>
                                    {usage.external.beforeAttach.costStatus === 'unknown' && (
                                        <small>{tr('insights.usage.costUnknown')}</small>
                                    )}
                                </div>
                                <UsageCard
                                    label={tr('external.since')}
                                    bucket={usage.external.sinceAttach}
                                    showNotApplicable
                                />
                                <UsageCard label={tr('external.turn')} bucket={usage.external.currentTurn} />
                            </div>
                        </section>
                    )}

                    <section className="insights-section" data-testid="insights-project-split">
                        <h4>{tr('insights.usage.projectSplit')}</h4>
                        <ul className="insights-list">
                            <li className="insights-row">
                                <strong>
                                    {tr('insights.usage.nativeThreads', {
                                        n: usage.projectSplit.native.threads,
                                    })}
                                </strong>
                                <span className="insights-meta">
                                    {formatTokens(usage.projectSplit.native.tokens)}
                                    {usage.projectSplit.native.cliCostUsd != null
                                        ? ' · US$' + usdAmount(usage.projectSplit.native.cliCostUsd, true)
                                        : ''}
                                </span>
                            </li>
                            {usage.projectSplit.externalPostAttach.threads > 0 && (
                                <>
                                    <li className="insights-row">
                                        <strong>
                                            {tr('insights.usage.externalAfter', {
                                                n: usage.projectSplit.externalPostAttach.threads,
                                            })}
                                        </strong>
                                        <span className="insights-meta">
                                            {formatTokens(usage.projectSplit.externalPostAttach.tokens)}
                                            {usage.projectSplit.externalPostAttach.cliCostUsd != null
                                                ? ' · US$' +
                                                  usdAmount(
                                                      usage.projectSplit.externalPostAttach.cliCostUsd,
                                                      true,
                                                  )
                                                : ''}
                                        </span>
                                    </li>
                                    <li className="insights-row">
                                        <span>{tr('insights.usage.externalBefore')}</span>
                                        <span className="insights-meta">
                                            {usage.projectSplit.externalPreAttach.capturedTokens != null
                                                ? formatTokens(
                                                      usage.projectSplit.externalPreAttach.capturedTokens,
                                                  )
                                                : '—'}
                                            {usage.projectSplit.externalPreAttach.unknownThreads > 0
                                                ? ' · ' +
                                                  tr('insights.usage.baselineUnknown', {
                                                      n: usage.projectSplit.externalPreAttach.unknownThreads,
                                                  })
                                                : ''}
                                        </span>
                                    </li>
                                </>
                            )}
                        </ul>
                    </section>
                </div>
            )}

            {tab === 'goal' && (
                <div className="insights-body" role="tabpanel" data-testid="insights-panel-goal">
                    <div className="insights-head-row">
                        <span className="insights-pill">{tr('insights.goal.role.' + goal.role)}</span>
                        {goal.assignmentKey && (
                            <span className="insights-title">
                                {goal.assignmentKey} · {goal.assignmentTitle}
                            </span>
                        )}
                        {!goal.assignmentKey && goal.taskTitle && (
                            <span className="insights-title">{goal.taskTitle}</span>
                        )}
                        {goal.halted && (
                            <span className="insights-pill pending">{tr('insights.goal.halted')}</span>
                        )}
                        {goal.stageEnded && (
                            <span className="insights-pill met">{tr('insights.goal.stageEnded')}</span>
                        )}
                        {goal.completionKind && (
                            <span className="insights-pill met">{tr('review.' + goal.completionKind)}</span>
                        )}
                    </div>

                    {!goal.hasGoal && <p className="insights-note">{tr('insights.goal.none')}</p>}

                    <section className="insights-section">
                        <h4>{tr('insights.goal.criteria')}</h4>
                        {goal.criteria.length > 0 ? (
                            <ul className="insights-list">
                                {goal.criteria.map((c, idx) => (
                                    <li key={c.kind + ':' + idx} className="insights-row">
                                        <span>{criterionLabel(c)}</span>
                                        <span className={'insights-pill ' + c.status}>
                                            <Icon name={criterionIcon(c.status)} />
                                            {tr(
                                                'insights.goal.state.' +
                                                    (c.status === 'not_applicable' ? 'unknown' : c.status),
                                            )}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="insights-note">{tr('insights.goal.noCriteria')}</p>
                        )}
                    </section>

                    <section className="insights-section">
                        <h4>{tr('insights.goal.attempts')}</h4>
                        <div className="insights-head-row">
                            <span className="insights-pill">
                                {tr('insights.goal.turnsCount', { n: goal.attempts.turns })}
                            </span>
                            {goal.role === 'assignment' && (
                                <span className="insights-pill">
                                    {tr('insights.goal.attemptCount', { n: goal.attempts.totalAttempts })}
                                </span>
                            )}
                            {goal.attempts.revisionsCap != null && (
                                <span
                                    className={
                                        'insights-pill' +
                                        (goal.attempts.revisionLimitReached ? ' failed' : '')
                                    }
                                >
                                    {tr('insights.goal.revisions', {
                                        used: goal.attempts.revisionsUsed ?? 0,
                                        cap: goal.attempts.revisionsCap,
                                    })}
                                </span>
                            )}
                            <span
                                className={
                                    'insights-pill' +
                                    (goal.attempts.autoResumes24h >= goal.attempts.autoResumeCap
                                        ? ' pending'
                                        : '')
                                }
                            >
                                {tr('insights.goal.autoResumes', {
                                    used: goal.attempts.autoResumes24h,
                                    cap: goal.attempts.autoResumeCap,
                                })}
                            </span>
                            {goal.attempts.parallelCap != null && (
                                <span className="insights-pill">
                                    {tr('insights.goal.parallel', {
                                        used: goal.attempts.parallelRunning ?? 0,
                                        cap: goal.attempts.parallelCap,
                                    })}
                                </span>
                            )}
                        </div>
                    </section>

                    <section className="insights-section">
                        <h4>{tr('insights.goal.budgets')}</h4>
                        <ul className="insights-list">
                            {goal.budgets.map(b => (
                                <li key={b.scope} className="insights-row">
                                    <strong>{budgetScopeLabel(b.scope)}</strong>
                                    <span className="insights-meta">
                                        {formatCompactCount(b.used)} /{' '}
                                        {b.cap == null ? tr('chat.noLimit') : formatCompactCount(b.cap)}
                                        {b.pct != null ? ` (${b.pct}%)` : ''} ·{' '}
                                        {tr('insights.goal.budgetAction.' + b.action)}
                                        {b.exceeded ? ' · ' + tr('insights.goal.budgetExceeded') : ''}
                                    </span>
                                    {b.pct != null && (
                                        <div
                                            className={'insights-bar' + (b.exceeded ? ' exceeded' : '')}
                                            style={{ width: '100%' }}
                                        >
                                            <span style={{ width: Math.min(100, b.pct) + '%' }} />
                                        </div>
                                    )}
                                    {b.unreportedTurns > 0 && (
                                        <small className="insights-note">
                                            {countText('count.threadExcluded', b.unreportedTurns)}
                                        </small>
                                    )}
                                </li>
                            ))}
                        </ul>
                        {goal.budgets.some(b => b.finalOnly) && (
                            <p className="insights-note">{tr('insights.goal.budgetFinalOnly')}</p>
                        )}
                    </section>

                    {goal.taskId && onOpenTask && (
                        <button
                            type="button"
                            className="insights-action"
                            data-testid="insights-open-task"
                            onClick={() => {
                                dismissPopover();
                                onOpenTask(goal.taskId!);
                            }}
                        >
                            {tr('insights.goal.openTask')}
                        </button>
                    )}
                </div>
            )}

            {tab === 'context' && (
                <div className="insights-body" role="tabpanel" data-testid="insights-panel-context">
                    <section className="insights-section">
                        <h4>{tr('insights.context.window')}</h4>
                        {context.occupancy.used != null ? (
                            <div className="insights-row">
                                <span>
                                    {context.occupancy.size != null
                                        ? `${num(activeLang(), context.occupancy.used)} / ${num(activeLang(), context.occupancy.size)} (${Math.round(context.occupancy.percent ?? 0)}%)`
                                        : tr('insights.context.unknownSize', {
                                              used: num(activeLang(), context.occupancy.used),
                                          })}
                                </span>
                                {context.occupancy.compactions > 0 && (
                                    <span className="insights-meta">
                                        {tr('insights.context.compactions', {
                                            n: context.occupancy.compactions,
                                        })}
                                    </span>
                                )}
                                {context.occupancy.percent != null && (
                                    <div className="insights-bar" style={{ width: '100%' }}>
                                        <span
                                            style={{ width: Math.min(100, context.occupancy.percent) + '%' }}
                                        />
                                    </div>
                                )}
                            </div>
                        ) : (
                            <p className="insights-note">{tr('insights.context.unknownWindow')}</p>
                        )}
                    </section>

                    <section className="insights-section">
                        <h4>{tr('insights.context.attached')}</h4>
                        <p className="insights-note">{tr('insights.context.redactedNote')}</p>
                        <ul className="insights-list">
                            {context.attachments.map(item => (
                                <li
                                    key={item.category}
                                    className="insights-row"
                                    data-testid={'insights-ctx-' + item.category}
                                >
                                    <strong>
                                        {tr('insights.context.cat.' + item.category)}
                                        {item.count > 0 ? ` (${item.count})` : ''}
                                    </strong>
                                    <span className="insights-meta">
                                        {tr('insights.context.status.' + item.status)} ·{' '}
                                        {attachmentEstimate(item)}
                                    </span>
                                    {item.ruleGroups && item.ruleGroups.length > 0 && (
                                        <div className="insights-rule-groups">
                                            {item.ruleGroups.map(g => (
                                                <div key={g.category} className="insights-rule-line">
                                                    <span>
                                                        {tr('insights.context.rule.' + g.category)} ({g.count}
                                                        )
                                                    </span>
                                                    <code>{g.names.join(', ')}</code>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                        {context.knownEstimateTokens != null && (
                            <p className="insights-note" data-testid="insights-ctx-total">
                                {tr('insights.context.estimateTotal', {
                                    n: num(activeLang(), context.knownEstimateTokens),
                                })}
                            </p>
                        )}
                        {context.hasUnknownSizes && (
                            <p className="insights-note">{tr('insights.context.unknownSizes')}</p>
                        )}
                        <p className="insights-note">{tr('insights.context.estimateDisclaimer')}</p>
                    </section>
                </div>
            )}

            {tab === 'workspace' && (
                <div className="insights-body" role="tabpanel" data-testid="insights-panel-workspace">
                    <WorkspaceSummary
                        insights={workspace}
                        variant="popover"
                        onOpenFiles={
                            onOpenFiles
                                ? () => {
                                      dismissPopover();
                                      onOpenFiles();
                                  }
                                : undefined
                        }
                    />
                </div>
            )}
        </div>
    );
}

/**
 * Mounts only when the Popover is open so streaming deltas pay zero insight computation cost.
 */
export function LiveThreadInsights({
    s,
    thread,
    options,
    parts,
    now,
    onOpenTask,
    onOpenFiles,
}: {
    s: Snapshot;
    thread: Thread;
    options: Options;
    parts: readonly DraftPart[];
    now: number;
    onOpenTask?: (taskId: string) => void;
    onOpenFiles?: () => void;
}) {
    const draft = useMemo(() => summarizeDraftParts(parts), [parts]);
    const insights = useMemo(
        () => buildThreadInsights(s, thread, { options, draft, now }),
        [s, thread, options, draft, now],
    );
    return (
        <ThreadInsights
            key={thread.id}
            insights={insights}
            onOpenTask={onOpenTask}
            onOpenFiles={onOpenFiles}
        />
    );
}
