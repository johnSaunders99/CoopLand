import { Hint, HintBox, StatusBadge, ModeTag } from './status-badge';
import { Tip } from './tip';
import React, { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { date } from '../shared/i18n/format';
import { current, type Assignment, type MergeResult, type Task } from '../shared/tasks';
import type { Row } from '../shared/checkpoints';
import type { Snapshot } from '../shared/types';

// An assignment's own worktree on its task card: what it changed, and your merge, undo or removal.
// Merging copies the change onto the project's working files only; you make the commit yourself.
const errText = (e: unknown) =>
    String(e)
        .replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
        .replace(/^WORKTREE_UNMERGED: /, '');
export function WorktreeCard({ t, a, s }: { t: Task; a: Assignment; s: Snapshot }) {
    const w = a.worktree,
        running = current(a)?.status === 'running';
    const [rows, setRows] = useState<Row[]>(),
        [after, setAfter] = useState(0),
        [open, setOpen] = useState(false),
        [busy, setBusy] = useState(false),
        [result, setResult] = useState<MergeResult>(),
        [error, setError] = useState('');
    const request = useRef(0);
    const load = async () => {
        const id = ++request.current;
        const d = await window.coop.worktree.diff(t.id, a.id);
        if (id !== request.current) return;
        setRows(d.rows);
        setAfter(d.after?.length ?? 0);
        return d.after?.length ?? d.rows.length;
    };
    useEffect(() => {
        if (w?.state === 'merged' || (open && w?.state === 'active'))
            void load().catch(e => setError(errText(e)));
    }, [open, w?.state, current(a)?.status]);
    if (!w || w.state === 'removed')
        return a.isolate ? (
            <p className="wt-card muted" data-testid="worktree-card">
                {w ? tr('worktree.removedNote') : tr('worktree.pending')}
            </p>
        ) : null;
    const step = (fn: () => Promise<MergeResult>) => {
        setBusy(true);
        setError('');
        setResult(undefined);
        fn()
            .then(
                r => {
                    setResult(r);
                    if (open && r.conflicts) void load().catch(e => setError(errText(e)));
                },
                e => setError(errText(e)),
            )
            .finally(() => setBusy(false));
    };
    const remove = async () => {
        // Always a fresh diff: the list on screen can still be the empty one from before an undo.
        const changed = await load().catch(e => void setError(errText(e)));
        if (changed === undefined) return;
        if (changed && !window.confirm(tr('worktree.confirmDiscard', { n: changed }))) return;
        step(() => window.coop.worktree.remove(t.id, a.id, changed > 0));
    };
    const lang = s.settings.language;
    return (
        <div
            className={'wt-card' + (w.state === 'merged' ? ' merged hint-box done' : '')}
            data-testid="worktree-card"
        >
            <div className="wt-head">
                <ModeTag mode="worktree" />
                <code title={w.folder}>{w.branch}</code>
                {w.linked?.length ? <small>{tr('worktree.linked')}</small> : null}
            </div>
            {w.state === 'merged' && (
                <p className="wt-note">
                    <StatusBadge small tone="done" label={tr('chat.done')} />{' '}
                    {tr('worktree.merged', {
                        n: w.files?.length ?? 0,
                        time: date(lang, w.mergedAt ?? 0, {
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                        }),
                    })}
                </p>
            )}
            {w.state === 'merged' && after > 0 && (
                <Hint icon="caution" role="status">
                    {tr('worktree.changedAfterMerge', { n: after })}
                </Hint>
            )}
            {w.state === 'active' && (
                <details open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
                    <summary>
                        {rows ? tr('worktree.changes', { n: rows.length }) : tr('worktree.showChanges')}
                    </summary>
                    {rows && !rows.length && <p className="wt-note">{tr('worktree.nothing')}</p>}
                    {rows && rows.length > 0 && (
                        <ul className="wt-files">
                            {rows.map(r => (
                                <li key={r.path}>
                                    <i className={'dot ' + r.status} />
                                    <code>{r.path}</code>
                                    <small>
                                        {r.binary
                                            ? tr('worktree.binary')
                                            : `+${r.added ?? 0} −${r.removed ?? 0}`}
                                    </small>
                                </li>
                            ))}
                        </ul>
                    )}
                </details>
            )}
            {result?.conflicts && (
                <HintBox className="wt-conflict" tone="error" role="alert">
                    <div className="hint-head">
                        <StatusBadge tone="error" label={tr('inbox.failed')} />
                        {tr('worktree.conflicts')}
                    </div>
                    <ul>
                        {result.conflicts.map(f => (
                            <li key={f}>
                                <code>{f}</code>
                            </li>
                        ))}
                    </ul>
                    {!result.conflicts.length && result.detail && <pre>{result.detail}</pre>}
                </HintBox>
            )}
            {result?.applied !== undefined && (
                <p className="wt-note" role="status">
                    {tr('worktree.appliedNote', { n: result.applied })}
                </p>
            )}
            {result?.undone && (
                <p className="wt-note" role="status">
                    {tr('worktree.undoneNote')}
                </p>
            )}
            {error && (
                <Hint tone="error" role="alert">
                    {error}
                </Hint>
            )}
            <div className="wt-actions">
                {w.state === 'active' && (
                    <Tip text={tr('worktree.mergeHint')}>
                        <button
                            className="primary"
                            data-testid="worktree-merge"
                            disabled={busy || running}
                            onClick={() => step(() => window.coop.worktree.apply(t.id, a.id))}
                        >
                            {tr('worktree.merge')}
                        </button>
                    </Tip>
                )}
                {w.state === 'merged' && (
                    <button
                        data-testid="worktree-undo"
                        disabled={busy || running}
                        onClick={() => step(() => window.coop.worktree.undo(t.id, a.id))}
                    >
                        {tr('worktree.undo')}
                    </button>
                )}
                <button
                    data-testid="worktree-remove"
                    disabled={busy || running}
                    onClick={() => void remove().catch(e => setError(errText(e)))}
                >
                    {tr('worktree.remove')}
                </button>
            </div>
        </div>
    );
}
