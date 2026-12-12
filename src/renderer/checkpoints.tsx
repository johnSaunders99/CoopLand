import { countText } from '../shared/i18n';
import { text, language } from '../shared/i18n';
import { tr } from '../shared/i18n';
import React, { useEffect, useRef, useState } from 'react';
import {
    exclusions,
    statusText,
    type CheckpointAPI,
    type Config,
    type Diff,
    type Plan,
    type Receipt,
    type Row,
} from '../shared/checkpoints';
import type { Snapshot, Thread } from '../shared/types';
import { ledger } from '../shared/ledger';
import { workspaceKey } from '../shared/tasks';
import { byteSize } from '../shared/bytes';
const storageSize = (mb: number) => (mb < 1 ? `${Math.round(mb * 1024)} KB` : `${mb.toFixed(1)} MB`);
const display = (r: Row) => (r.oldPath ? `${r.oldPath} → ${r.path}` : r.path);
const count = (r: Row) =>
    r.binary ? tr('snapshot.binaryFile') : r.added != null ? `+${r.added} −${r.removed}` : '';
import { Reveal } from './flow';
import { openFile } from './files-panel';
function FileRow({
    r,
    load,
    thread,
    turn,
}: {
    thread: string;
    turn: string;
    r: Row;
    load: () => Promise<string>;
}) {
    const [open, set] = useState(false),
        [patch, show] = useState<string>();
    return (
        <div className="cp-file">
            <button
                aria-expanded={open}
                onClick={() => {
                    set(!open);
                    if (!open && patch === undefined)
                        load()
                            .then(show)
                            .catch(e => show(String(e)));
                }}
            >
                <span>
                    {open ? '▾' : '▸'} {text(language(), r, 'detail') || tr(statusText[r.status])}
                </span>{' '}
                <code>{display(r)}</code> <small>{count(r)}</small>
            </button>
            <Reveal thread={thread} path={r.path} />
            <button
                className="subtle"
                data-testid="open-in-files"
                onClick={() => openFile({ thread, turn, path: r.path })}
            >
                {tr('files.openHere')}
            </button>
            {open && (
                <pre aria-label={tr('checkpoint.lineDiff')}>
                    {(patch ?? tr('checkpoint.loading')).split('\n').map((line, i) => (
                        <span
                            key={i}
                            className={line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : ''}
                        >
                            {line + '\n'}
                        </span>
                    ))}
                </pre>
            )}
        </div>
    );
}
export function Changes({ api, s, t, u }: { api: CheckpointAPI; s: Snapshot; t: Thread; u: string }) {
    const log = s.logs[t.id] ?? [],
        points = log.filter(e => e.turnId === u && e.kind === 'checkpoint'),
        records = log.filter(e => e.kind === 'restore' && e.data.turn === u);
    const [diff, set] = useState<Diff>(),
        [expanded, expand] = useState(false),
        [plan, preview] = useState<Plan>(),
        [chosen, choose] = useState<string[]>([]),
        [of, undo] = useState<number>(),
        [note, msg] = useState(''),
        [working, work] = useState(false);
    const host = useRef<HTMLElement>(null),
        modal = useRef<HTMLDialogElement>(null),
        hadRows = useRef(false);
    const [visible, seen] = useState(false);
    // A long conversation must not launch Git for hundreds of off-screen receipts at once.
    useEffect(() => {
        const el = host.current;
        if (!el) return;
        const obs = new IntersectionObserver(
            entries => {
                if (entries.some(e => e.isIntersecting)) {
                    seen(true);
                    obs.disconnect();
                }
            },
            { rootMargin: '200px' },
        );
        obs.observe(el);
        return () => obs.disconnect();
    }, []);
    useEffect(() => {
        if (plan) {
            const el = modal.current;
            el?.showModal();
            return () => el?.close();
        }
    }, [plan]);
    const last = points.at(-1)?.seq;
    // Checkpoints switched off for this turn: nothing to show or restore.
    const off = points.length > 0 && points.every(p => p.data.skipped === 'disabled') && !records.length;
    useEffect(() => {
        let alive = true;
        set(undefined);
        if (visible && !off && points.some(p => p.data.phase === 'after'))
            api.diff(t.id, u)
                .then(v => {
                    if (alive) set(v);
                })
                .catch(e => {
                    if (alive) set({ rows: [], reason: String(e) });
                });
        return () => {
            alive = false;
        };
    }, [t.id, u, last, visible, s.checkpointRevision]);
    // Only turns in the same folder (the project folder, or this assignment's worktree) hold a restore up.
    const key = workspaceKey(s.state, t),
        busy = s.state.threads.some(x => workspaceKey(s.state, x) === key && ledger(s.logs[x.id]).busy),
        blocked = busy
            ? tr('restore.aTurnIsStillRunningInThis')
            : s.checkpointQueue?.includes(key)
              ? tr('restore.aCheckpointOperationIsInProgressIn')
              : diff?.reason || (!diff?.rows.some(r => r.restorable) ? tr('restore.noFilesToRestore') : '');
    // Until the file list arrives the summary already says it is being collected: the restore row stays quiet
    // instead of claiming there is nothing to restore.
    const loading = !diff && !busy && points.some(p => p.data.phase === 'after');
    async function start(seq?: number) {
        work(true);
        msg('');
        try {
            const p = await api.plan(t.id, u, seq);
            undo(seq);
            preview(p);
            choose(p.rows.filter(r => r.selected).map(r => r.path));
        } catch (e) {
            msg(String(e));
        } finally {
            work(false);
        }
    }
    if (off) return null;
    // A turn that changed no files gets one quiet line: no disabled buttons and no "nothing to restore".
    if (diff && !diff.reason && !diff.rows.length && !records.length)
        return (
            <section className="cp cp-none" ref={host} data-testid="cp-none">
                <small>{tr('checkpoint.noFileChanges')}</small>
            </section>
        );
    // The restore row appears once there is something to restore. It stays through a reload of the list
    // (another checkpoint elsewhere refreshes it) so it does not blink.
    if (diff?.rows.length) hadRows.current = true;
    const restoreRow = hadRows.current || records.length > 0;
    return (
        <section className="cp" ref={host}>
            <button
                className="cp-summary"
                disabled={!diff?.rows.length}
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
            >
                {diff?.reason ??
                    (diff
                        ? diff.rows.length
                            ? countText('count.fileChanges', diff.rows.length, {
                                  arrow: expanded ? '▾' : '▸',
                              })
                            : tr('checkpoint.noFileChanges')
                        : points.some(p => p.data.phase === 'after') ||
                            s.checkpointQueue?.includes(workspaceKey(s.state, t))
                          ? tr('checkpoint.collectingFileChanges')
                          : tr('restore.noCompleteCheckpointForThisTurn'))}
            </button>
            {expanded && diff && !diff.overlap?.length && (
                <div>
                    <h4>{tr('checkpoint.changesDuringThisTurn')}</h4>
                    <small>{tr('checkpoint.includesCommandDrivenEditsAndAnyEdits')}</small>
                    {diff.rows.map(r => (
                        <div key={r.path}>
                            {r.byTurn && <small>{tr('checkpoint.tool')}</small>}
                            <FileRow thread={t.id} turn={u} r={r} load={() => api.patch(t.id, u, r.path)} />
                        </div>
                    ))}
                </div>
            )}
            {expanded && !!diff?.overlap?.length && (
                <small>{tr('checkpoint.overlap', { turns: diff.overlap.join(tr('punct.list')) })}</small>
            )}
            {expanded &&
                diff &&
                !!diff.overlap?.length &&
                [true, false].map(tool => {
                    const rows = diff.rows.filter(r => r.byTurn === tool);
                    return (
                        rows.length > 0 && (
                            <div key={String(tool)}>
                                <h4>
                                    {tool
                                        ? tr('checkpoint.changedByToolsInThisTurn')
                                        : tr('checkpoint.otherChangesInTheSamePeriod')}
                                </h4>
                                {!tool && <small>{tr('checkpoint.mayComeFromCommandsYouOrOther')}</small>}
                                {rows.map(r => (
                                    <FileRow
                                        thread={t.id}
                                        turn={u}
                                        key={r.path}
                                        r={r}
                                        load={() => api.patch(t.id, u, r.path)}
                                    />
                                ))}
                            </div>
                        )
                    );
                })}
            {restoreRow && (
                <div>
                    <button disabled={loading || !!blocked || working} onClick={() => start()}>
                        {tr('checkpoint.restoreThisTurn')}
                    </button>{' '}
                    <small>{loading ? '' : blocked || (working ? tr('checkpoint.working') : '')}</small>
                </div>
            )}
            {records.map(e => {
                const r = e.data as Receipt,
                    used = records.some(x => x.data.of === e.seq);
                return (
                    <div key={e.seq}>
                        <details>
                            <summary>
                                {countText(
                                    r.source === 'undo' ? 'count.undone' : 'count.restored',
                                    r.done.length,
                                    { failed: r.failed.length },
                                )}
                            </summary>
                            {r.done.map(d => (
                                <div key={d.path}>
                                    {d.path} ·{' '}
                                    {
                                        {
                                            write: tr('restore.restoreOriginalContents'),
                                            create: tr('restore.reCreate'),
                                            trash: tr('restore.moveToRecycleBin'),
                                        }[d.action]
                                    }
                                </div>
                            ))}
                            {[
                                ...r.failed.map(
                                    f => f.path + tr('punct.colon') + text(language(), f, 'message'),
                                ),
                                ...r.skipped.map(
                                    f => f.path + tr('punct.colon') + text(language(), f, 'reason'),
                                ),
                            ].map(x => (
                                <div key={x}>{x}</div>
                            ))}
                        </details>
                        <button
                            disabled={used || !r.done.length || !!blocked || working}
                            onClick={() => start(e.seq)}
                        >
                            {used ? tr('restore.undone') : tr('checkpoint.undoThisRestore')}
                        </button>
                    </div>
                );
            })}
            {note && <p role="alert">{note}</p>}
            {plan && (
                <dialog
                    ref={modal}
                    className="cp-dialog"
                    onCancel={e => {
                        e.preventDefault();
                        if (!working) preview(undefined);
                    }}
                    aria-modal="true"
                    aria-label={of ? tr('checkpoint.undoThisRestore') : tr('checkpoint.restoreThisTurn267')}
                >
                    <h2>{of ? tr('checkpoint.undoThisRestore') : tr('checkpoint.restoreThisTurn267')}</h2>
                    {plan.rows.map(r => (
                        <label key={r.path}>
                            <input
                                type="checkbox"
                                disabled={working || !r.restorable}
                                checked={chosen.includes(r.path)}
                                onChange={e =>
                                    choose(
                                        e.target.checked
                                            ? [...chosen, r.path]
                                            : chosen.filter(n => n !== r.path),
                                    )
                                }
                            />
                            <span>
                                <b>{display(r)}</b>
                                <small>
                                    {text(language(), r, 'operation')}
                                    {r.conflict &&
                                        ' · ' +
                                            tr(
                                                of
                                                    ? 'checkpoint.conflict.afterRestore'
                                                    : 'checkpoint.conflict.afterTurn',
                                            )}
                                </small>
                            </span>
                        </label>
                    ))}
                    <p>{tr('checkpoint.safetySnapshotCreatedBeforeRestoreUndoIs')}</p>
                    <small>{blocked}</small>
                    <div className="row">
                        <button disabled={working} onClick={() => preview(undefined)}>
                            {tr('tray.cancel')}
                        </button>
                        <button
                            className="primary"
                            disabled={!chosen.length || !!blocked || working}
                            onClick={async () => {
                                work(true);
                                try {
                                    await api.restore(t.id, u, plan.safety, chosen);
                                } catch (e) {
                                    msg(String(e));
                                } finally {
                                    preview(undefined);
                                    work(false);
                                }
                            }}
                        >
                            {countText('count.restore', chosen.length)}
                        </button>
                    </div>
                </dialog>
            )}
        </section>
    );
}
export function CheckpointSettings({
    api,
    c,
    edit,
    s,
}: {
    api: CheckpointAPI;
    c: Config;
    edit: (c: Config) => void;
    s: Snapshot;
}) {
    const [info, set] = useState<Awaited<ReturnType<typeof api.storage>>>(),
        [note, msg] = useState(''),
        [cleaning, clean] = useState(false);
    const busyKey =
        s.state.threads
            .filter(t => ledger(s.logs[t.id]).busy)
            .map(t => t.project)
            .join(',') +
        '|' +
        s.checkpointQueue?.join(',');
    useEffect(() => {
        let active = true;
        api.storage()
            .then(v => {
                if (active) set(v);
            })
            .catch(e => {
                if (active) msg(String(e));
            });
        return () => {
            active = false;
        };
    }, [s.checkpointRevision, busyKey]);
    return (
        <section>
            <h2>{tr('checkpoint.checkpoint')}</h2>
            <label>
                <input
                    type="checkbox"
                    checked={c.enabled}
                    onChange={e => edit({ ...c, enabled: e.target.checked })}
                />
                {tr('checkpoint.createTurnCheckpoints')}
            </label>
            <label title={tr('worktree.linksHint')}>
                <input
                    type="checkbox"
                    data-testid="worktree-links"
                    checked={c.worktreeLinks !== false}
                    onChange={e => edit({ ...c, worktreeLinks: e.target.checked })}
                />
                {tr('worktree.links')}
            </label>
            <div className="form">
                <label className="wide">
                    {tr('checkpoint.gitExecutablePath')}
                    <input
                        value={c.git}
                        placeholder={tr('checkpoint.leaveBlankToSearchPath')}
                        onChange={e => edit({ ...c, git: e.target.value })}
                    />
                    <small>
                        {tr('checkpoint.savedSettings')}
                        {info?.version ?? tr('checkpoint.detecting')}
                    </small>
                </label>
                {(
                    [
                        ['maxFileMB', tr('checkpoint.fileLimitMb'), 1, 100],
                        ['maxFiles', tr('checkpoint.fileCountLimit'), 100, 200000],
                        ['maxTotalMB', tr('checkpoint.totalSizeLimitMb'), 10, 5000],
                        ['keepDays', tr('checkpoint.keepDays'), 0, 3650],
                        ['capMB', tr('checkpoint.capMB'), 0, 1000000],
                    ] as const
                ).map(([k, l, min, max]) => (
                    <label key={k}>
                        {l}
                        <input
                            type="number"
                            min={min}
                            max={max}
                            value={c[k]}
                            onChange={e => edit({ ...c, [k]: Number(e.target.value) })}
                        />
                    </label>
                ))}
                <label>
                    {tr('checkpoint.defaultExclusions')}
                    <textarea readOnly value={exclusions} />
                </label>
                <label>
                    {tr('checkpoint.additionalExclusions')}
                    <textarea
                        maxLength={20000}
                        value={c.exclude}
                        onChange={e => edit({ ...c, exclude: e.target.value })}
                    />
                </label>
            </div>
            <small>{tr('checkpoint.usesGitignoreAtEveryProjectLevelNot')}</small>
            <h3>{tr('checkpoint.storage')}</h3>
            <p>
                <small>{tr('checkpoint.autoClean')}</small>{' '}
                <button
                    data-testid="checkpoint-clean"
                    disabled={cleaning || !(c.keepDays > 0 || c.capMB > 0)}
                    onClick={async () => {
                        clean(true);
                        msg('');
                        try {
                            const r = await api.prune(c.keepDays, c.capMB);
                            msg(tr('checkpoint.cleaned', { n: r.removed, size: byteSize(r.freed) }));
                        } catch (e) {
                            msg(String(e));
                        } finally {
                            clean(false);
                        }
                    }}
                >
                    {tr('checkpoint.cleanNow')}
                </button>
            </p>
            {info && !info.projects.length && <p>{tr('checkpoint.noShadowRepositoriesYet')}</p>}
            {info?.projects.map(p => (
                <p key={p.id}>
                    {tr('checkpoint.repositorySize', { project: p.name, size: storageSize(p.mb) })}　
                    <button
                        disabled={p.busy}
                        onClick={async () => {
                            if (
                                window.confirm(
                                    tr('checkpoint.deleteAllCheckpointsForThisProjectValue1', {
                                        value1: storageSize(p.mb),
                                    }),
                                )
                            ) {
                                try {
                                    await api.clear(p.id);
                                } catch (e) {
                                    msg(String(e));
                                }
                            }
                        }}
                    >
                        {tr('checkpoint.clearCheckpoints')}
                    </button>
                </p>
            ))}
            {note && <p role="alert">{note}</p>}
        </section>
    );
}
