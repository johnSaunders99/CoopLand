import React, { useEffect, useMemo, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import type { Snapshot, Thread } from '../shared/types';
import type { Diff, Row } from '../shared/checkpoints';
import {
    buildTree,
    parents,
    type FileSides,
    type FileText,
    type ProjectFiles,
    type TreeNode,
} from '../shared/project-view';
import { lineDiff, splitLines, type LineDiff, type Removed } from '../shared/diff-lines';
import { byteSize } from '../shared/bytes';
import './files.css';

// The read-only project view: the project's files, one file's text, and the lines this conversation changed.
// Changed lines come from the shadow checkpoints: '' = from the conversation's first checkpoint to the file now,
// a turn id = that turn's before and after snapshots.
export type FileTarget = { thread: string; turn?: string; path?: string };
export const openFileEvent = 'coop:open-file';
export const openFile = (target: FileTarget) =>
    window.dispatchEvent(new CustomEvent<FileTarget>(openFileEvent, { detail: target }));
const errText = (e: unknown) =>
    String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '');
const kind = (r?: Row) =>
    !r
        ? undefined
        : r.status === 'added' || r.status === 'deleted' || r.status === 'renamed'
          ? r.status
          : 'modified';
const statusKey = {
    added: 'files.status.added',
    modified: 'files.status.modified',
    deleted: 'files.status.deleted',
    renamed: 'files.status.renamed',
} as const;

/** The worktree this conversation works in (a delegated worker follows its parent), if any. */
export function threadWorktree(s: Snapshot, t: Thread) {
    let r = t;
    for (let i = 0; i < 32 && r.delegatedFrom; i++) {
        const p = s.state.threads.find(x => x.id === r.delegatedFrom!.thread);
        if (!p) break;
        r = p;
    }
    const w = s.state.tasks
        .find(x => x.id === r.task)
        ?.assignments.find(x => x.id === r.assignment)?.worktree;
    return w && w.state !== 'removed' ? w : undefined;
}
/** Turns of this conversation with both checkpoints, oldest first, numbered among all of its turns. */
export function checkpointTurns(s: Snapshot, thread: string) {
    const order: string[] = [],
        at = new Map<string, number>(),
        phases = new Map<string, Set<string>>();
    for (const e of s.logs[thread] ?? []) {
        if (!e.turnId) continue;
        if (e.kind === 'turn.started' && !at.has(e.turnId)) {
            order.push(e.turnId);
            at.set(e.turnId, e.at);
        }
        if (e.kind === 'checkpoint' && e.data.commit) {
            const p = phases.get(e.turnId) ?? new Set<string>();
            p.add(e.data.phase);
            phases.set(e.turnId, p);
        }
    }
    return order
        .map((turn, i) => ({ turn, n: i + 1, at: at.get(turn)! }))
        .filter(x => phases.get(x.turn)?.has('before') && phases.get(x.turn)?.has('after'));
}

function note(f?: FileText) {
    if (!f || f.text !== undefined) return '';
    return f.binary
        ? tr('files.binary')
        : f.tooBig !== undefined
          ? tr('files.tooBig', { size: byteSize(f.tooBig) })
          : f.link
            ? tr('files.link')
            : tr('files.missing');
}

function Gone({ r }: { r: Removed }) {
    const [open, setOpen] = useState(false);
    return (
        <div className={'code-gone' + (r.replaced ? ' replaced' : '')} data-testid="removed-lines">
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
                {(open ? '▾ ' : '▸ ') +
                    tr(r.replaced ? 'files.replaced' : 'files.removed', { n: r.lines.length })}
            </button>
            {open && <pre>{r.lines.join('\n')}</pre>}
        </div>
    );
}

function Code({
    text,
    diff,
    deleted,
    wrap,
}: {
    text: string;
    diff?: LineDiff;
    deleted?: boolean;
    wrap: boolean;
}) {
    const host = useRef<HTMLDivElement>(null),
        lines = useMemo(() => splitLines(text), [text]);
    const gone = useMemo(() => new Map((diff?.removed ?? []).map(r => [r.at, r])), [diff]);
    useEffect(() => {
        const first = diff?.first;
        if (first === undefined) return;
        host.current
            ?.querySelector(`[data-line="${first + 1}"],[data-gone="${first}"]`)
            ?.scrollIntoView({ block: 'center' });
    }, [diff]);
    const at = (i: number) => {
        const r = gone.get(i);
        return (
            r && (
                <div key={'g' + i} data-gone={i}>
                    <Gone r={r} />
                </div>
            )
        );
    };
    return (
        <div ref={host} className={'code' + (wrap ? ' wrap' : '')} data-testid="file-code">
            {lines.map((l, i) => (
                <React.Fragment key={i}>
                    {at(i)}
                    <div
                        className="code-line"
                        data-line={i + 1}
                        data-mark={deleted ? 'deleted' : diff?.marks[i]}
                    >
                        <span className="ln">{i + 1}</span>
                        <code>{l || ' '}</code>
                    </div>
                </React.Fragment>
            ))}
            {at(lines.length)}
            {!lines.length && <p className="panel-note">{tr('files.emptyFile')}</p>}
        </div>
    );
}

function FileView({
    thread,
    path,
    scope,
    row,
    wrap,
    reload,
}: {
    thread: string;
    path: string;
    scope: string;
    row?: Row;
    wrap: boolean;
    reload: number;
}) {
    const [state, setState] = useState<{ now?: FileText; sides?: FileSides; error?: string }>();
    useEffect(() => {
        let live = true;
        setState(undefined);
        const now = !row || !scope ? window.coop.projectView.read(thread, path) : Promise.resolve(undefined);
        const sides = row ? window.coop.projectView.sides(thread, scope, path) : Promise.resolve(undefined);
        Promise.all([now, sides]).then(
            ([now, sides]) => {
                if (live) setState({ now, sides });
            },
            e => {
                if (live) setState({ error: errText(e) });
            },
        );
        return () => {
            live = false;
        };
    }, [thread, path, scope, row?.status, row?.added, row?.removed, reload]);
    const view = useMemo(() => {
        if (!state || state.error) return undefined;
        const shown = scope && row ? state.sides?.after : state.now,
            before = state.sides?.before;
        if (shown?.text !== undefined) {
            const base = !row || !before ? undefined : before.missing ? null : before.text;
            return {
                text: shown.text,
                diff: base === undefined ? undefined : lineDiff(base, shown.text),
                note: row && base === undefined ? note(before) : '',
            };
        }
        if (row && shown?.missing && before?.text !== undefined)
            return { text: before.text, deleted: true, note: tr('files.deleted') };
        return { note: note(shown) };
    }, [state, scope, row]);
    const label = scope && row ? tr('files.atTurnEnd') : row ? tr('files.sinceStart') : '';
    return (
        <section className="file-view" aria-label={path}>
            <div className="file-head">
                <code title={path}>{path}</code>
                {view?.diff && (
                    <small>{tr('files.stats', { added: view.diff.added, removed: view.diff.deleted })}</small>
                )}
                {label && <small>{label}</small>}
            </div>
            {state?.error && (
                <p className="panel-note" role="alert">
                    {state.error}
                </p>
            )}
            {!state && <p className="panel-note">{tr('checkpoint.loading')}</p>}
            {view?.note && <p className="panel-note">{view.note}</p>}
            {view?.diff?.coarse && <p className="panel-note">{tr('files.coarse')}</p>}
            {view?.text !== undefined && (
                <Code text={view.text} diff={view.diff} deleted={view.deleted} wrap={wrap} />
            )}
        </section>
    );
}

export function FilesPanel({
    s,
    thread,
    target,
    close,
    full,
    setFull,
}: {
    s: Snapshot;
    thread: Thread;
    target?: FileTarget;
    close: () => void;
    full: boolean;
    setFull: (v: boolean) => void;
}) {
    const turns = useMemo(() => checkpointTurns(s, thread.id), [s.logs[thread.id], thread.id]);
    const [scope, setScope] = useState(target?.turn ?? ''),
        [picked, pick] = useState(target?.path ?? '');
    const [list, setList] = useState<ProjectFiles>(),
        [listError, setListError] = useState(''),
        [changes, setChanges] = useState<Diff>();
    const [filter, setFilter] = useState(''),
        [onlyChanged, setOnlyChanged] = useState(false),
        [open, setOpen] = useState<Set<string>>(() => new Set());
    const [wrap, setWrapState] = useState(() => localStorage.getItem('files:wrap') === '1'),
        [reload, setReload] = useState(0);
    const setWrap = (v: boolean) => {
        setWrapState(v);
        localStorage.setItem('files:wrap', v ? '1' : '0');
    };
    useEffect(() => {
        if (!target) return;
        if (target.turn !== undefined) setScope(target.turn);
        if (target.path) pick(target.path);
    }, [target]);
    useEffect(() => {
        let live = true;
        setListError('');
        window.coop.projectView.list(thread.id).then(
            v => {
                if (live) setList(v);
            },
            e => {
                if (live) setListError(errText(e));
            },
        );
        return () => {
            live = false;
        };
    }, [thread.id, reload]);
    useEffect(() => {
        let live = true;
        setChanges(undefined);
        (scope
            ? window.coop.checkpoints.diff(thread.id, scope)
            : window.coop.projectView.changes(thread.id)
        ).then(
            v => {
                if (live) setChanges(v);
            },
            e => {
                if (live) setChanges({ rows: [], reason: errText(e) });
            },
        );
        return () => {
            live = false;
        };
    }, [thread.id, scope, reload]);
    const rows = useMemo(() => new Map((changes?.rows ?? []).map(r => [r.path, r])), [changes]);
    const changedDirs = useMemo(() => new Set([...rows.keys()].flatMap(parents)), [rows]);
    useEffect(() => {
        setOpen(o => {
            const n = new Set(o);
            for (const p of rows.keys()) for (const d of parents(p)) n.add(d);
            if (picked) for (const d of parents(picked)) n.add(d);
            return n;
        });
    }, [rows, picked]);
    const paths = useMemo(() => {
        const all = new Set(list?.files ?? []);
        for (const p of rows.keys()) all.add(p);
        return [...all];
    }, [list, rows]);
    const tree = useMemo(
        () => buildTree(onlyChanged ? paths.filter(p => rows.has(p)) : paths),
        [paths, onlyChanged, rows],
    );
    const q = filter.trim().toLowerCase(),
        hits = q ? paths.filter(p => p.toLowerCase().includes(q)).slice(0, 300) : [];
    const toggle = (p: string) =>
        setOpen(o => {
            const n = new Set(o);
            if (n.has(p)) n.delete(p);
            else n.add(p);
            return n;
        });
    const dot = (p: string) => {
        const k = kind(rows.get(p));
        return k && <i className={'dot ' + k} title={tr(statusKey[k])} aria-label={tr(statusKey[k])} />;
    };
    const fileButton = (p: string, label: string, pad = 6) => (
        <button
            className={
                'tree-file' + (picked === p ? ' on' : '') + (rows.get(p)?.status === 'deleted' ? ' gone' : '')
            }
            aria-current={picked === p}
            style={{ paddingLeft: pad }}
            title={p}
            onClick={() => pick(p)}
            data-testid="tree-file"
            data-path={p}
        >
            {label}
            {dot(p)}
        </button>
    );
    const node = (n: TreeNode, depth: number): React.ReactNode =>
        n.dir ? (
            <li key={'d:' + n.path} role="treeitem" aria-expanded={open.has(n.path)}>
                <button
                    className="tree-dir"
                    style={{ paddingLeft: 6 + depth * 12 }}
                    onClick={() => toggle(n.path)}
                >
                    {open.has(n.path) ? '▾ ' : '▸ '}
                    {n.name}
                    {changedDirs.has(n.path) && <i className="dot dir" aria-hidden="true" />}
                </button>
                {open.has(n.path) && <ul role="group">{n.children.map(c => node(c, depth + 1))}</ul>}
            </li>
        ) : (
            <li key={'f:' + n.path} role="treeitem">
                {fileButton(n.path, n.name, 18 + depth * 12)}
            </li>
        );
    const turnLabel = (x: { n: number; at: number }) =>
        tr('files.turn', {
            n: x.n,
            time: new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
    return (
        <section
            className={'files-panel' + (full ? ' full' : '')}
            role="complementary"
            data-testid="files-panel"
            aria-label={tr('files.panel')}
        >
            <div className="panel-head">
                <h2>{tr('files.panel')}</h2>
                <small className="files-readonly">{tr('files.readOnly')}</small>
                <span className="grow" />
                <select
                    aria-label={tr('files.scope')}
                    value={scope}
                    onChange={e => setScope(e.target.value)}
                    data-testid="files-scope"
                >
                    <option value="">{tr('files.wholeThread')}</option>
                    {turns.map(x => (
                        <option key={x.turn} value={x.turn}>
                            {turnLabel(x)}
                        </option>
                    ))}
                </select>
                <button
                    aria-label={tr('files.refresh')}
                    title={tr('files.refresh')}
                    onClick={() => setReload(reload + 1)}
                >
                    ↻
                </button>
                <button aria-pressed={full} onClick={() => setFull(!full)}>
                    {full ? tr('files.shrink') : tr('files.expand')}
                </button>
                <button aria-label={tr('chat.close')} onClick={close}>
                    ✕
                </button>
            </div>
            {threadWorktree(s, thread) && (
                <p className="panel-note" data-testid="files-worktree">
                    {tr(
                        threadWorktree(s, thread)!.state === 'merged'
                            ? 'files.worktreeMerged'
                            : 'files.worktree',
                        { branch: threadWorktree(s, thread)!.branch },
                    )}
                </p>
            )}
            {!!changes?.overlap?.length && (
                <p className="panel-note">
                    {tr('files.overlap', { names: changes.overlap.join(tr('punct.list')) })}
                </p>
            )}
            <div className="files-body">
                <nav className="files-tree" aria-label={tr('files.tree')}>
                    <div className="files-tools">
                        <input
                            type="search"
                            placeholder={tr('files.filter')}
                            aria-label={tr('files.filter')}
                            value={filter}
                            onChange={e => setFilter(e.target.value)}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={onlyChanged}
                                onChange={e => setOnlyChanged(e.target.checked)}
                                data-testid="only-changed"
                            />
                            {tr('files.onlyChanged', { n: rows.size })}
                        </label>
                    </div>
                    {listError && (
                        <p className="panel-note" role="alert">
                            {listError}
                        </p>
                    )}
                    {changes?.reason && <p className="panel-note">{changes.reason}</p>}
                    {changes && !changes.reason && !rows.size && (
                        <p className="panel-note">
                            {scope ? tr('checkpoint.noFileChanges') : tr('files.noChanges')}
                        </p>
                    )}
                    {list?.truncated && (
                        <p className="panel-note">{tr('files.truncated', { n: list.files.length })}</p>
                    )}
                    {!list && !listError && <p className="panel-note">{tr('checkpoint.loading')}</p>}
                    {q ? (
                        <ul className="tree-list">
                            {hits.map(p => (
                                <li key={p}>{fileButton(p, p)}</li>
                            ))}
                            {!hits.length && <li className="panel-note">{tr('files.noMatch')}</li>}
                        </ul>
                    ) : (
                        <ul className="tree-list" role="tree">
                            {tree.children.map(c => node(c, 0))}
                        </ul>
                    )}
                </nav>
                <div className="files-main">
                    <div className="files-tools">
                        <label>
                            <input type="checkbox" checked={wrap} onChange={e => setWrap(e.target.checked)} />
                            {tr('files.wrap')}
                        </label>
                    </div>
                    {picked ? (
                        <FileView
                            thread={thread.id}
                            path={picked}
                            scope={scope}
                            row={rows.get(picked)}
                            wrap={wrap}
                            reload={reload}
                        />
                    ) : (
                        <p className="panel-note">{tr('files.pick')}</p>
                    )}
                </div>
            </div>
        </section>
    );
}
