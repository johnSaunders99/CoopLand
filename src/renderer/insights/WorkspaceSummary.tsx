import React from 'react';
import { language as activeLang, tr } from '../../shared/i18n';
import { num } from '../../shared/i18n/format';
import type { WorkspaceInsights } from '../../shared/insights';
import { Icon } from '../status-badge';
import './insights.css';

function branchText(w: WorkspaceInsights) {
    if (w.branch) return w.branch;
    if (w.detachedHead) return tr('insights.workspace.branchDetached', { sha: w.detachedHead });
    return tr('insights.workspace.branchUnknown');
}

function changesSummary(w: WorkspaceInsights) {
    const c = w.changes;
    if (c.source === 'checkpoint_diff') {
        if (c.reason) return c.reason;
        const count = tr('insights.workspace.changesCount', { n: num(activeLang(), c.total ?? 0) });
        if ((c.total ?? 0) === 0) return count;
        const breakdown = tr('insights.workspace.changesBreakdown', {
            added: c.added ?? 0,
            modified: c.modified ?? 0,
            deleted: c.deleted ?? 0,
            renamed: c.renamed ?? 0,
        });
        return `${count} (${breakdown})`;
    }
    if (c.source === 'worktree_merged' && c.total != null) {
        return tr('insights.workspace.changesMerged', { n: num(activeLang(), c.total) });
    }
    if (c.source === 'tool_events' && c.total != null) {
        return tr('insights.workspace.changesToolOnly', { n: num(activeLang(), c.total) });
    }
    return tr('insights.workspace.changesNone');
}

export function WorkspaceSummary({
    insights: w,
    variant = 'panel',
    onOpenFiles,
}: {
    insights: WorkspaceInsights;
    variant?: 'panel' | 'popover';
    onOpenFiles?: () => void;
}) {
    const branch = branchText(w);
    const changes = changesSummary(w);

    if (variant === 'popover') {
        return (
            <div className="workspace-summary popover-mode" data-testid="insights-workspace-summary">
                <div className="insights-cards">
                    <div className="insights-card">
                        <small>{tr('insights.workspace.summary')}</small>
                        <strong>
                            {tr('insights.workspace.kind.' + w.kind)}
                            {w.projectName ? ' · ' + w.projectName : ''}
                        </strong>
                    </div>
                    <div className="insights-card" data-testid="insights-workspace-branch">
                        <small>{tr('insights.workspace.branch')}</small>
                        <strong>{branch}</strong>
                    </div>
                </div>
                <div className="insights-row" data-testid="insights-workspace-changes">
                    <strong>{tr('insights.workspace.changes')}</strong>
                    <span className="insights-meta">{changes}</span>
                </div>
                <div className="insights-head-row">
                    <span className="insights-pill">
                        {w.checkpointsEnabled
                            ? tr('insights.workspace.checkpoints', { n: w.checkpointTurns })
                            : tr('insights.workspace.checkpointsOff')}
                    </span>
                    {w.extraFoldersCount > 0 && (
                        <span className="insights-pill">
                            {tr(
                                w.extraFoldersExcluded
                                    ? 'insights.workspace.extraExcluded'
                                    : 'insights.workspace.extraFolders',
                                { n: w.extraFoldersCount },
                            )}
                        </span>
                    )}
                    {w.concurrentThreads > 0 && (
                        <span className="insights-pill pending">
                            <Icon name="caution" />
                            {tr('insights.workspace.overlap', { n: w.concurrentThreads })}
                        </span>
                    )}
                </div>
                <p className="insights-note">{tr('insights.workspace.readOnlyNote')}</p>
                {onOpenFiles && w.kind !== 'none' && (
                    <button
                        type="button"
                        className="insights-action"
                        data-testid="insights-open-files"
                        onClick={onOpenFiles}
                    >
                        <Icon name="folder" />
                        {tr('insights.workspace.openFiles')}
                    </button>
                )}
            </div>
        );
    }

    return (
        <div
            className="workspace-summary"
            data-testid="workspace-summary"
            aria-label={tr('insights.workspace.summary')}
        >
            <span className="workspace-chip">
                <Icon name="folder" />
                <strong>{tr('insights.workspace.kind.' + w.kind)}</strong>
            </span>
            <span className="workspace-chip" data-testid="workspace-branch">
                <Icon name="branch" />
                <span>
                    {tr('insights.workspace.branch')}
                    {tr('punct.colon')}
                </span>
                <code>{branch}</code>
            </span>
            <span className="workspace-chip" data-testid="workspace-changes">
                <span>
                    {tr('insights.workspace.changes')}
                    {tr('punct.colon')}
                </span>
                <strong>{changes}</strong>
            </span>
            {w.extraFoldersCount > 0 && (
                <span className="workspace-chip">
                    {tr(
                        w.extraFoldersExcluded
                            ? 'insights.workspace.extraExcluded'
                            : 'insights.workspace.extraFolders',
                        { n: w.extraFoldersCount },
                    )}
                </span>
            )}
            {w.concurrentThreads > 0 && (
                <span className="insights-pill pending">
                    <Icon name="caution" />
                    {tr('insights.workspace.overlap', { n: w.concurrentThreads })}
                </span>
            )}
            <small className="insights-note">{tr('insights.workspace.readOnlyNote')}</small>
        </div>
    );
}
