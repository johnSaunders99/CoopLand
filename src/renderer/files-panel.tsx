import React, { useEffect, useMemo, useState } from 'react';
import { tr } from '../shared/i18n';
import type { Snapshot, Thread } from '../shared/types';
import type { Diff, Row } from '../shared/checkpoints';
import {
    buildTree,
    parents,
    type FileAction,
    type FileText,
    type ProjectFiles,
    type TreeNode,
} from '../shared/project-view';
import { lineDiff } from '../shared/diff-lines';
import type { ChatImage } from '../shared/attachments';
import { Code, type QuoteHandler } from './files-code';
import {
    FileMenu,
    ImageView,
    menuTarget,
    type ImageHandler,
    type MenuTarget,
    type ShowMenu,
} from './files-actions';
import { Icon } from './status-badge';
import { byteSize } from '../shared/bytes';
import { buildWorkspaceInsightsOnly } from '../shared/insights';
import { WorkspaceSummary } from './insights/WorkspaceSummary';
import './files.css';

// The project view: the project's files, one file's text, and the lines this conversation changed.
// Changed lines come from the shadow checkpoints: '' = from the conversation's first checkpoint to the file now,
// a turn id = that turn's before and after snapshots.
export type FileTarget = { thread: string; turn?: string; path?: string; line?: number };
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

type FileTools = {
    quote?: QuoteHandler;
    attachImage?: ImageHandler;
    attachFile?: (path: string, now: FileText) => void;
};
type FileState = { now?: FileText; before?: FileText; image?: ChatImage; error?: string };

async function fileData(thread: string, path: string, scope: string, row?: Row): Promise<FileState> {
    const api = window.coop.projectView;
    // A historical image must never be silently substituted with a newer local file.
    if (!scope && /\.(?:png|jpe?g|webp)$/i.test(path)) return { image: await api.image(thread, path) };
    const oldPath = row?.oldPath ?? path;
    const [disk, sides, old] = await Promise.all([
        scope ? undefined : api.read(thread, path),
        row || scope ? api.sides(thread, scope, path) : undefined,
        oldPath !== path ? api.sides(thread, scope, oldPath) : undefined,
    ]);
    return { now: scope ? sides?.after : disk, before: old?.before ?? sides?.before };
}

function FileView({
    thread,
    path,
    scope,
    row,
    wrap,
    setWrap,
    focus,
    quote,
    attachImage,
    attachFile,
    menu,
}: FileTools & {
    thread: string;
    path: string;
    scope: string;
    row?: Row;
    wrap: boolean;
    setWrap: (wrap: boolean) => void;
    focus?: FileTarget;
    menu?: ShowMenu;
}) {
    const [state, setState] = useState<FileState>();
    useEffect(() => {
        let live = true;
        fileData(thread, path, scope, row).then(
            value => {
                if (live) setState(value);
            },
            e => {
                if (live) setState({ error: errText(e) });
            },
        );
        return () => {
            live = false;
        };
    }, [thread, path, scope, row]);
    const view = useMemo(() => {
        if (!state || state.error || state.image) return;
        const { now: shown, before } = state;
        if (shown?.text !== undefined) {
            // Only an explicitly added file has an empty baseline. A missing checkpoint is not an empty file.
            const base =
                !row || !before ? undefined : before.missing && row.status === 'added' ? null : before.text;
            return {
                text: shown.text,
                diff: base === undefined ? undefined : lineDiff(base, shown.text),
                note:
                    row && base === undefined
                        ? before?.missing
                            ? tr('files.noCheckpoint')
                            : note(before)
                        : '',
            };
        }
        if (row && shown?.missing && before?.text !== undefined)
            return { text: before.text, deleted: true, note: tr('files.deleted') };
        return { note: note(shown) };
    }, [state, row]);
    const label = scope ? tr('files.atTurnEnd') : row ? tr('files.sinceStart') : tr('panel.current');
    const current = !scope && !state?.now?.missing && !state?.now?.link;
    const actions = current ? menu : undefined;
    const now = current ? state?.now : undefined;
    return (
        <section
            className="file-view"
            aria-label={path}
            onContextMenu={e => {
                if (!(e.target as HTMLElement).closest('input,textarea')) actions?.(e, path);
            }}
            onKeyDown={e => {
                if (e.shiftKey && e.key === 'F10' && !(e.target as HTMLElement).closest('input,textarea'))
                    actions?.(e, path);
            }}
        >
            <div className="file-head">
                <code title={path}>
                    {row?.oldPath && row.oldPath !== path ? row.oldPath + ' → ' : ''}
                    {path}
                </code>
                {attachFile && now && (now.text !== undefined || now.binary || now.tooBig !== undefined) && (
                    <button data-testid="file-attach" onClick={() => attachFile(path, now)}>
                        {tr('panel.attach')}
                    </button>
                )}
                {actions && (
                    <button
                        data-testid="file-actions"
                        aria-haspopup="menu"
                        title={tr('panel.menu')}
                        aria-label={tr('panel.menu')}
                        onClick={e => actions(e, path)}
                    >
                        <Icon name="more" />
                    </button>
                )}
                <div className="file-summary">
                    <small>{label}</small>
                    {view?.diff && (
                        <small className="file-counts">
                            {tr('files.stats', { added: view.diff.added, removed: view.diff.deleted })}
                        </small>
                    )}
                    {view?.text !== undefined && (
                        <label>
                            <input type="checkbox" checked={wrap} onChange={e => setWrap(e.target.checked)} />
                            {tr('files.wrap')}
                        </label>
                    )}
                </div>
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
                <Code
                    text={view.text}
                    diff={view.diff}
                    deleted={view.deleted}
                    wrap={wrap}
                    thread={thread}
                    path={path}
                    scope={scope}
                    focus={focus}
                    quote={quote}
                />
            )}
            {state?.image && <ImageView path={path} image={state.image} attachImage={attachImage} />}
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
    quote,
    attachImage,
    attachFile,
}: FileTools & {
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
    const [focus, setFocus] = useState(target);
    // The Git index and checkpoint rows can both still list a file just moved to the
    // recycling bin. Hide it in the live view until the next explicit refresh.
    const [trashed, setTrashed] = useState(() => new Set<string>());
    const [menu, setMenu] = useState<MenuTarget>(),
        [busy, setBusy] = useState(false),
        [actionError, setActionError] = useState('');
    const showMenu: ShowMenu = (e, path) => {
        if (scope || busy) return;
        setActionError('');
        setMenu(menuTarget(e, path));
    };
    const run = async (path: string, action: FileAction) => {
        if (scope || busy) return;
        setBusy(true);
        try {
            if ((await window.coop.projectView.action(thread.id, path, action)) && action === 'trash') {
                setTrashed(prev => new Set(prev).add(path));
                pick(p => (p === path ? '' : p));
                setReload(r => r + 1);
            }
        } catch (e) {
            setActionError(errText(e));
        } finally {
            setBusy(false);
        }
    };
    const setWrap = (v: boolean) => {
        setWrapState(v);
        localStorage.setItem('files:wrap', v ? '1' : '0');
    };
    useEffect(() => {
        if (!target) return;
        setFocus(target);
        setScope(target.turn ?? '');
        if (target.path) {
            pick(target.path);
            setFilter('');
            setOnlyChanged(false);
        }
        setMenu(undefined);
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
    const rows = useMemo(() => {
        const byPath = new Map((changes?.rows ?? []).map(r => [r.path, r]));
        if (!scope) for (const p of trashed) byPath.delete(p);
        return byPath;
    }, [changes, scope, trashed]);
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
        if (!scope) for (const p of trashed) all.delete(p);
        for (const p of rows.keys()) all.add(p);
        return [...all];
    }, [list, rows, scope, trashed]);
    const tree = useMemo(
        () => buildTree(onlyChanged ? paths.filter(p => rows.has(p)) : paths),
        [paths, onlyChanged, rows],
    );
    const q = filter.trim().toLowerCase(),
        hits = q
            ? paths.filter(p => (!onlyChanged || rows.has(p)) && p.toLowerCase().includes(q)).slice(0, 300)
            : [];
    const toggle = (p: string) =>
        setOpen(o => {
            const n = new Set(o);
            if (n.has(p)) n.delete(p);
            else n.add(p);
            return n;
        });
    const dot = (p: string) => {
        const k = kind(rows.get(p));
        return (
            k && (
                <i className={'dot ' + k} title={tr(statusKey[k])} aria-label={tr(statusKey[k])}>
                    {{ added: '+', deleted: '−', renamed: '→', modified: '±' }[k]}
                </i>
            )
        );
    };
    const fileButton = (p: string, label: string, pad = 6) => (
        <button
            className={
                'tree-file' + (picked === p ? ' on' : '') + (rows.get(p)?.status === 'deleted' ? ' gone' : '')
            }
            aria-current={picked === p}
            style={{ paddingLeft: pad }}
            title={p}
            onClick={() => {
                setFocus(undefined);
                pick(p);
                setActionError('');
            }}
            onContextMenu={e => showMenu(e, p)}
            onKeyDown={e => {
                if (e.shiftKey && e.key === 'F10') showMenu(e, p);
            }}
            data-testid="tree-file"
            data-path={p}
        >
            <span>{label}</span>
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
    const workspaceInsights = useMemo(
        () =>
            buildWorkspaceInsightsOnly(s, thread, {
                diff: changes,
                diffScope: scope,
                trashedPaths: trashed,
                files: list,
            }),
        [s, thread, changes, scope, trashed, list],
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
                {scope && <small className="files-readonly">{tr('files.readOnly')}</small>}
                <span className="grow" />
                <select
                    aria-label={tr('files.scope')}
                    value={scope}
                    onChange={e => {
                        setFocus(undefined);
                        setScope(e.target.value);
                        setActionError('');
                        setMenu(undefined);
                    }}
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
                    onClick={() => {
                        setActionError('');
                        setTrashed(new Set());
                        setReload(reload + 1);
                    }}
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
            <WorkspaceSummary insights={workspaceInsights} variant="panel" />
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
            {actionError && (
                <p role="alert" className="panel-note">
                    {actionError}
                </p>
            )}
            {menu && !scope && (
                <FileMenu target={menu} close={() => setMenu(undefined)} run={a => void run(menu.path, a)} />
            )}
            <div className="files-body" aria-busy={busy}>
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
                    {picked ? (
                        <FileView
                            key={JSON.stringify([scope, picked, reload, rows.get(picked)?.status])}
                            thread={thread.id}
                            path={picked}
                            scope={scope}
                            row={rows.get(picked)}
                            wrap={wrap}
                            setWrap={setWrap}
                            focus={focus}
                            quote={quote}
                            attachImage={attachImage}
                            attachFile={attachFile}
                            menu={showMenu}
                        />
                    ) : (
                        <p className="panel-note">{tr('files.pick')}</p>
                    )}
                </div>
            </div>
        </section>
    );
}
