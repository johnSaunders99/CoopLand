import { Tip } from './tip';
import { Icon, StatusDot, toneOfThread } from './status-badge';
import { IslandIcon } from './island-icon';
import { ResultGlyph, threadResult } from './media/arrivals';
import { threadWork } from '../shared/work-state';
import { WorkOverview, countLabel } from './work';
import type { WorkItem } from '../shared/work';
import { activityIcon, Avatar, islandCharacter } from './chat-chrome';
import { chain, superseded } from '../shared/relay-chain';
import { ThreadList, taskBranches, type ThreadNode } from './thread-tree';
import { createProjectTrees } from './perf/sidebar';
import { roundView, type RoundScope } from './round-view';
import { needsDispatch, taskStates } from './task-recovery';
import { GroupNav } from './group-chat';
import { threadTitle } from '../shared/i18n/legacy';
import { tr } from '../shared/i18n';
import { QuotaNav, dialog } from './quota';
import { Picker } from './external/Picker';
import { Origin, type PendingDraft } from './external/Origin';
import './external/external.css';
import React, { useEffect, useMemo, useState } from 'react';
import {
    removalPending,
    type Api,
    type Snapshot,
    type Thread,
    type Options,
    type Island,
    type Target,
    type Project,
} from '../shared/types';
import type { Task } from '../shared/tasks';

const empty: never[] = [];
type LaunchMenu = (id: string, el: HTMLElement, x?: number, y?: number) => void;
export const menuActions = (id: string, launchMenu: LaunchMenu) => ({
    'aria-haspopup': 'menu' as const,
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        launchMenu(id, e.currentTarget, e.clientX, e.clientY);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            launchMenu(id, e.currentTarget);
        }
    },
});

// Pass stable per-row inputs, not the streaming snapshot or a render closure.
const ThreadButton = React.memo(function ThreadButton({
    node: { thread: x, watch, assignmentState: state },
    selected,
    items,
    result,
    openThread,
    launchMenu,
    ...s
}: Pick<Snapshot, 'state' | 'settings' | 'models'> & {
    node: ThreadNode;
    selected: boolean;
    items?: WorkItem[];
    result?: string;
    openThread: (thread: Thread, result?: string) => void;
    launchMenu: LaunchMenu;
}) {
    const i = s.settings.islands.find(i => i.id === x.island),
        showWatch =
            !state ||
            ((state.st === 'running' || state.resuming) &&
                state.column === 1 &&
                ['running', 'quiet', 'stuck', 'loop', 'approval', 'question'].includes(watch.state)),
        activity = showWatch ? watch.label : state.label,
        tone = showWatch ? toneOfThread(watch) : state.tone;
    if (removalPending(s.state, x.id))
        return (
            <button
                key={x.id}
                className="thread pending-removal"
                {...menuActions(x.id, launchMenu)}
                onClick={e => launchMenu(x.id, e.currentTarget)}
            >
                <span>
                    {threadTitle(s.settings.language, s.state, x)}
                    <small>{tr('polish.removalPending')}</small>
                </span>
            </button>
        );
    const name = threadTitle(s.settings.language, s.state, x);
    const work = countLabel(items ?? []);
    const quiet = !state && (watch.state === 'idle' || watch.state === 'done');
    const icon = showWatch && activityIcon(watch);
    const label = [name, i?.name, activity, result && tr('media.arrival')].filter(Boolean).join(' · ');
    return (
        <Tip text={label}>
            <button
                {...menuActions(x.id, launchMenu)}
                className={selected ? 'thread selected' : 'thread'}
                aria-current={selected ? 'page' : undefined}
                onClick={() => openThread(x, result)}
            >
                <IslandIcon s={s} island={i} />
                <span className="thread-label">
                    {name}
                    {x.externalOrigin && quiet && <small>{tr('external.title')}</small>}
                    {!quiet && !icon && (
                        <small>
                            <StatusDot {...tone} /> {activity}
                        </small>
                    )}
                    {work && <small>{work}</small>}
                </span>
                {icon && (
                    <span role="img" aria-label={activity}>
                        <Icon name={icon} />
                    </span>
                )}
                {result && (
                    <span className="thread-result" role="img" aria-label={tr('media.arrival')}>
                        <ResultGlyph size={15} />
                    </span>
                )}
                {quiet && watch.state === 'done' && <StatusDot {...tone} label={activity} />}
                {(segs =>
                    segs.length > 1 && (
                        <span
                            className="relay-faces"
                            data-testid="relay-faces"
                            title={tr('relay.chain', {
                                islands: segs
                                    .map(y => s.settings.islands.find(i => i.id === y.island)?.name ?? '')
                                    .join(' → '),
                            })}
                        >
                            {segs.map(y => (
                                <Avatar key={y.id} size="sm" character={islandCharacter(s, y.island)} />
                            ))}
                        </span>
                    ))(x.relayFrom || x.relayTo ? chain(s.state, x.id) : empty)}
            </button>
        </Tip>
    );
});

// The sidebar and peer strip often render together. Reuse their projection
// during typing and clock ticks; recompute on a new snapshot or scope.
export function taskViews(s: Snapshot, scopes: Record<string, RoundScope | undefined>, selected?: Thread) {
    const project = (task: Task) => ({
        scope: roundView(
            s,
            task,
            scopes[task.id],
            selected?.task === task.id ? selected.assignment : undefined,
        ),
        states: taskStates(s, task),
    });
    const cache = new Map<string, ReturnType<typeof project>>();
    return (task: Task) => {
        if (!cache.has(task.id)) cache.set(task.id, project(task));
        return cache.get(task.id)!;
    };
}

// Manual dispatch has no persisted inbox event. Link to the real card rather
// than manufacturing a receipt that could later be dismissed or replayed.
export function dispatchLinks(s: Snapshot, view: ReturnType<typeof taskViews>, active: Snapshot['inbox']) {
    return s.state.tasks.flatMap(task => {
        if (task.phase !== 'active' || task.autoDispatch || task.halted) return [];
        const { scope, states } = view(task);
        return (scope.latest?.assignments ?? [])
            .filter(
                a =>
                    needsDispatch(task, a, states.get(a.id)!) &&
                    !active.some(i => i.task === task.id && i.assignment === a.id),
            )
            .map(assignment => ({ task, assignment }));
    });
}

export function SidebarIcon() {
    return (
        <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
        >
            <rect x="1.5" y="2" width="13" height="12" rx="2" />
            <path d="M6 2v12" />
        </svg>
    );
}

export function Mark({ large = false }: { large?: boolean }) {
    return (
        <svg viewBox="0 0 80 64" width={large ? 96 : 44} aria-hidden="true" fill="none">
            <path d="m5 45 18-16 13 5 13-22 25 33-36 12z" fill="#92b9a1" />
            <path d="m5 45 31-11 13-22-5 26-6 19z" fill="#37775e" />
            <path d="m5 50 33 11 36-12M17 17l8-4 7 2" stroke="#709687" strokeWidth="2" />
            <circle cx="64" cy="13" r="5" fill="var(--tone-done)" />
        </svg>
    );
}

// Keep distinguishing suffixes visible when several projects share a long prefix.
export function ProjectName({ name }: { name: string }) {
    const chars = Array.from(name);
    if (chars.length <= 12) return <span>{name}</span>;
    return (
        <span className="project-middle" title={name}>
            <span>{chars.slice(0, -10).join('')}</span>
            <span>{chars.slice(-10).join('')}</span>
        </span>
    );
}

// Navigation and selection shared by the project tree and conversation. App owns the route.
export type Workspace = {
    api: Api;
    s: Snapshot;
    now: number;
    tid: string;
    project?: Project;
    isl: Island;
    taskView: ReturnType<typeof taskViews>;
    changeScope: (task: string, round?: RoundScope) => void;
    openThread: (thread: Thread) => void;
    workPanel?: string;
    inspectWork?: (thread: Thread, id: string) => void;
    launchMenu: LaunchMenu;
    setSidebar: (show: boolean) => void;
    showSettings: (next: boolean | 'projects' | 'access', island?: string) => void;
    navigate: (target: Target & { assignment?: string }) => void;
    focusInbox: (id: string) => void;
    attentionCount: React.ReactNode;
    act: (fn: () => Promise<any>) => Promise<void>;
    add: () => Promise<void>;
    start: (key: string, dest?: Project, options?: Options) => Promise<string | undefined>;
};

// Remain mounted in the shell so mode changes don't discard the tree or its cache.
export function useSidebar() {
    const [folded, fold] = useState<Record<string, boolean>>({});
    const [projectMenu, setProjectMenu] = useState('');
    useEffect(() => {
        if (!projectMenu) return;
        document.querySelector('.project-row [role="menu"]')?.scrollIntoView({ block: 'nearest' });
        const out = (e: MouseEvent) => {
            if (!(e.target as Element).closest?.('.project-row')) setProjectMenu('');
        };
        const esc = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            setProjectMenu('');
            document
                .querySelector<HTMLButtonElement>('.project-row [aria-haspopup="menu"][aria-expanded="true"]')
                ?.focus();
        };
        document.addEventListener('mousedown', out);
        document.addEventListener('keydown', esc);
        return () => {
            document.removeEventListener('mousedown', out);
            document.removeEventListener('keydown', esc);
        };
    }, [projectMenu]);
    const trees = useMemo(createProjectTrees, [folded]);
    const toggleProjectMenu = (menu: string) => setProjectMenu(m => (m === menu ? '' : menu));

    return { folded, fold, projectMenu, setProjectMenu, toggleProjectMenu, trees };
}

export function Sidebar({
    login,
    workspace,
    tree,
    modes,
    pid,
    taskId,
    settings,
    lastChat,
    seenResults,
    openResult,
    enterRoom,
    setProject: P,
    setThread: T,
    setPage: Q,
    setExtraProjectId,
}: {
    login?: (island: string) => void;
    workspace: Workspace;
    tree: ReturnType<typeof useSidebar>;
    modes: React.ReactNode;
    pid: string;
    taskId: string;
    settings: boolean;
    lastChat: React.RefObject<string>;
    seenResults: ReadonlyMap<string, string>;
    openResult: (thread: Thread, message?: string) => void;
    enterRoom: (id: string) => void;
    setProject: (id: string) => void;
    setThread: (id: string) => void;
    setPage: (id: string) => void;
    setExtraProjectId: (id: string) => void;
}) {
    const {
        api,
        s,
        now,
        tid,
        project,
        isl,
        taskView,
        changeScope,
        openThread,
        launchMenu,
        setSidebar,
        showSettings: S,
        navigate: N,
        focusInbox: F,
        attentionCount,
        act,
        add,
        start,
    } = workspace;
    const { folded, fold, projectMenu, setProjectMenu, toggleProjectMenu, trees } = tree;
    const [picker, pickProject] = useState('');
    const [draft, keepDraft] = useState<PendingDraft>();
    const externalProject = picker && s.externalSessions && s.state.projects.find(p => p.id === picker);
    // Removes the project from CoopLand only; the dialog says what goes and that the folder's files stay.
    const removeProject = async (p: { id: string; name: string }) => {
        if (!s) return;
        const threads = s.state.threads.filter(
                x => x.project === p.id && !removalPending(s.state, x.id),
            ).length,
            tasks = s.state.tasks.filter(q => q.project === p.id).length;
        const yes = await dialog<boolean>(tr('project.removeTitle', { name: p.name }), done => (
            <>
                <p>{tr('project.removeFiles')}</p>
                <p>{tr('project.removeErase')}</p>
                <p>{tr('project.removeCount', { threads: String(threads), tasks: String(tasks) })}</p>
                <p>{tr('polish.keep')}</p>
                <button onClick={() => done(null)}>{tr('tray.cancel')}</button>{' '}
                <button className="danger" data-testid="project-remove-confirm" onClick={() => done(true)}>
                    {tr('project.removeConfirm')}
                </button>
            </>
        ));
        if (yes !== true) return;
        await act(async () => {
            await api.removeProject(p.id);
            if (pid === p.id) {
                P('');
                T('');
            }
        });
    };
    const actions = (id: string) => menuActions(id, launchMenu);
    const threadButton = (node: ThreadNode) => {
        const result = threadResult(s, node.thread);
        const unread =
            result &&
            seenResults.get(node.thread.id) !== result.source.identity &&
            node.watch.state !== 'approval' &&
            node.watch.state !== 'question';
        return (
            <ThreadButton
                node={node}
                selected={node.thread.id === tid && !settings && !taskId}
                state={s.state}
                settings={s.settings}
                models={s.models}
                items={threadWork(s, node.thread)}
                result={unread ? result.message : undefined}
                openThread={openResult}
                launchMenu={launchMenu}
            />
        );
    };
    return (
        <aside>
            {externalProject && (
                <Picker
                    key={externalProject.id}
                    project={externalProject}
                    workspace={workspace}
                    change={pickProject}
                    close={() => pickProject('')}
                    finish={(thread, text) => {
                        pickProject('');
                        if (text) keepDraft({ id: thread.id, text });
                        openThread(thread);
                    }}
                />
            )}
            {tid && !settings && !taskId && (
                <Origin workspace={workspace} pending={draft} clear={() => keepDraft(undefined)} />
            )}
            <div className="brand">
                <Mark />
                <div>
                    <strong>{tr('provider.coopland')}</strong>
                    {tr('provider.coopland') !== 'CoopLand' && <small>COOPLAND</small>}
                </div>
                <button
                    className="subtle sidebar-hide"
                    aria-label={tr('chat.hideSidebar')}
                    title={tr('chat.hideSidebar') + ' (Ctrl+B)'}
                    onClick={() => setSidebar(false)}
                >
                    <SidebarIcon />
                </button>
            </div>
            {modes}
            <button
                className="inboxlink"
                aria-pressed={!settings && taskId === 'inbox'}
                onClick={() => {
                    S(false);
                    T('');
                    Q('inbox');
                    F('');
                }}
            >
                <Icon name="ask" />
                {tr('inbox.needsAttention')} {attentionCount}
            </button>
            <WorkOverview
                s={s}
                now={now}
                open={openThread}
                panel={workspace.workPanel}
                inspect={workspace.inspectWork}
            />
            <div className="cap" title={tr('chat.local')}>
                {tr('chat.workspace')}
                {!!s.state.projects.length && (
                    <Tip text={tr('chat.addProject')}>
                        <button className="addProject" aria-label={tr('chat.addProject')} onClick={add}>
                            <Icon name="plus" />
                        </button>
                    </Tip>
                )}
            </div>
            {!s.state.projects.length && (
                <button className="addProject" onClick={add}>
                    <Icon name="plus" />
                    {tr('chat.addProject')}
                </button>
            )}
            <nav>
                {s.state.projects.map(p => {
                    const tree = folded[p.id] ? [] : trees(s, p.id, tid, now);
                    const archived = s.state.threads.filter(
                        x =>
                            x.project === p.id &&
                            x.archivedAt &&
                            !removalPending(s.state, x.id) &&
                            !superseded(s.state, x),
                    );
                    return (
                        <div key={p.id}>
                            <div className="project-row" data-current={project?.id === p.id}>
                                <button
                                    className="fold"
                                    aria-expanded={!folded[p.id]}
                                    aria-label={tr(folded[p.id] ? 'polish.expand' : 'polish.collapse')}
                                    onClick={() => fold(prev => ({ ...prev, [p.id]: !prev[p.id] }))}
                                >
                                    <Icon name="chevron" />
                                </button>
                                <button
                                    className="project"
                                    title={p.name}
                                    onClick={() => {
                                        Q('');
                                        P(p.id);
                                        T('');
                                        S(false);
                                    }}
                                >
                                    <Icon name="folder" />
                                    <ProjectName name={p.name} />
                                </button>
                                <Tip text={tr('chat.projectAdd', { name: p.name })}>
                                    <button
                                        className="row-act"
                                        aria-label={tr('chat.projectAdd', { name: p.name })}
                                        data-testid="sidebar-add"
                                        aria-haspopup="menu"
                                        aria-expanded={projectMenu === p.id + ':add'}
                                        onClick={() => toggleProjectMenu(p.id + ':add')}
                                    >
                                        <Icon name="plus" />
                                    </button>
                                </Tip>
                                <button
                                    className="row-act row-more"
                                    aria-label={tr('chat.projectMore', { name: p.name })}
                                    title={tr('chat.projectMore', { name: p.name })}
                                    aria-haspopup="menu"
                                    aria-expanded={projectMenu === p.id + ':more'}
                                    onClick={() => toggleProjectMenu(p.id + ':more')}
                                >
                                    <Icon name="more" />
                                </button>
                                {projectMenu === p.id + ':more' && (
                                    <div className="project-menu" role="menu">
                                        <button
                                            role="menuitem"
                                            autoFocus
                                            data-testid="project-open-folder"
                                            onClick={() => {
                                                setProjectMenu('');
                                                void act(() => api.openProjectFolder(p.id));
                                            }}
                                        >
                                            {tr('project.openFolder')}
                                        </button>
                                        <button
                                            role="menuitem"
                                            data-testid="project-manage-extras"
                                            onClick={() => {
                                                setProjectMenu('');
                                                setExtraProjectId(p.id);
                                            }}
                                        >
                                            {tr('project.manageExtras')}
                                        </button>
                                        <button
                                            role="menuitem"
                                            data-testid="project-remove"
                                            onClick={() => {
                                                setProjectMenu('');
                                                void removeProject(p);
                                            }}
                                        >
                                            {tr('project.remove')}
                                        </button>
                                    </div>
                                )}
                                {projectMenu === p.id + ':add' && (
                                    <div className="project-menu" role="menu">
                                        <button
                                            role="menuitem"
                                            autoFocus
                                            data-testid="sidebar-new-chat"
                                            onClick={() => {
                                                setProjectMenu('');
                                                act(() => start(isl.id, p));
                                            }}
                                        >
                                            <Icon name="plus" />
                                            {tr('chat.newThread')}
                                        </button>
                                        {s.externalSessions && api.external && (
                                            <button
                                                role="menuitem"
                                                data-testid="sidebar-external"
                                                onClick={() => {
                                                    setProjectMenu('');
                                                    pickProject(p.id);
                                                }}
                                            >
                                                <Icon name="clock" />
                                                {tr('external.start')}
                                            </button>
                                        )}
                                        <button
                                            role="menuitem"
                                            data-testid="sidebar-new-task"
                                            onClick={() => {
                                                setProjectMenu('');
                                                P(p.id);
                                                T('');
                                                S(false);
                                                Q('new');
                                            }}
                                        >
                                            <Icon name="plus" />
                                            {tr('chat.newTask')}
                                        </button>
                                    </div>
                                )}
                            </div>
                            {!folded[p.id] && (
                                <div className="tasknav">
                                    {s.state.tasks
                                        .filter(q => q.project === p.id)
                                        .map(q => {
                                            const { scope, states } = taskView(q);
                                            const nodes = taskBranches(s, q, tree, scope, states, tid);
                                            const selected = nodes.some(
                                                n => n.thread.id === tid || n.selectedBelow,
                                            );
                                            const progress = ['● ' + q.title, scope.currentProgress]
                                                .filter(Boolean)
                                                .join(' · ');
                                            return (
                                                <div key={q.id}>
                                                    <button
                                                        className="task-link"
                                                        title={progress}
                                                        aria-label={progress}
                                                        aria-current={
                                                            !settings && taskId === q.id ? 'page' : undefined
                                                        }
                                                        onClick={() => N({ type: 'task', id: q.id })}
                                                    >
                                                        <Icon name="plan" />
                                                        <span>
                                                            {q.title}
                                                            {scope.latest && (
                                                                <small>
                                                                    {scope.latest.label} · {scope.latest.done}
                                                                    /{scope.latest.total}
                                                                </small>
                                                            )}
                                                        </span>
                                                    </button>
                                                    <details
                                                        hidden={!nodes.length && !scope.multiple}
                                                        open={selected || nodes.some(n => n.activeBelow)}
                                                        onToggle={e => {
                                                            if (selected) e.currentTarget.open = true;
                                                        }}
                                                    >
                                                        <summary
                                                            aria-label={
                                                                tr('chat.taskThreads') + ' · ' + nodes.length
                                                            }
                                                            title={
                                                                tr('chat.taskThreads') + ' · ' + nodes.length
                                                            }
                                                        >
                                                            <Icon name="chevron" />
                                                        </summary>
                                                        {scope.multiple && (
                                                            <button
                                                                className="sidebar-rounds"
                                                                title={scope.previous.join(' · ')}
                                                                onClick={() => changeScope(q.id, scope.next)}
                                                            >
                                                                {scope.all && scope.progress + ' · '}
                                                                {!scope.all &&
                                                                    !scope.past &&
                                                                    scope.previous.length === 1 &&
                                                                    scope.previous[0] + ' · '}
                                                                {scope.toggle}
                                                            </button>
                                                        )}
                                                        <ThreadList
                                                            nodes={nodes}
                                                            render={threadButton}
                                                            collapsePrior={!scope.all}
                                                        />
                                                    </details>
                                                </div>
                                            );
                                        })}
                                </div>
                            )}
                            <ThreadList nodes={tree.filter(n => !n.thread.task)} render={threadButton} />
                            {!folded[p.id] && archived.length > 0 && (
                                <details className="archive-list">
                                    <summary>{tr('polish.archived', { n: archived.length })}</summary>
                                    {archived.map(x => (
                                        <button
                                            key={x.id}
                                            className="thread"
                                            {...actions(x.id)}
                                            onClick={() => openThread(x)}
                                        >
                                            {threadTitle(s.settings.language, s.state, x)}
                                        </button>
                                    ))}
                                </details>
                            )}
                        </div>
                    );
                })}
            </nav>
            <GroupNav
                api={api}
                lang={s.settings.language}
                active={!settings && taskId === 'group'}
                open={() => {
                    S(false);
                    T('');
                    Q('group');
                }}
            />
            <div className="workspace-pages">
                <button
                    data-testid="open-chat"
                    aria-pressed={!settings && !taskId}
                    title={tr('polish.chat')}
                    aria-label={tr('polish.chat')}
                    onClick={() => {
                        const x = s.state.threads.find(
                            x => x.id === lastChat.current && !removalPending(s.state, x.id),
                        );
                        if (x) openThread(x);
                        else {
                            P(project?.id ?? s.state.projects[0]?.id ?? '');
                            T('');
                            Q('');
                            S(false);
                        }
                    }}
                >
                    <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    >
                        <path d="M2 2.5h12v9H7l-4 2.5v-2.5H2zM5 6h6M5 8.5h4" />
                    </svg>
                    <span>{tr('polish.chat')}</span>
                </button>
                <button
                    className="islands-nav"
                    title={tr('arch.title')}
                    aria-label={tr('arch.title')}
                    data-testid="open-islands"
                    aria-pressed={!settings && taskId === 'islands'}
                    onClick={() => {
                        S(false);
                        T('');
                        enterRoom('');
                        Q('islands');
                    }}
                >
                    <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    >
                        <path d="M1 11l4-5 2 2 3-5 5 8-7 2zM1 11h14" />
                    </svg>
                    <span>{tr('arch.title')}</span>
                </button>
                <button
                    data-testid="open-stats"
                    title={tr('stats.title')}
                    aria-label={tr('stats.title')}
                    aria-pressed={!settings && taskId === 'stats'}
                    onClick={() => {
                        S(false);
                        T('');
                        Q('stats');
                    }}
                >
                    <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    >
                        <path d="M2 13.5h12M4 11V7m4 4V2m4 9V5" />
                    </svg>
                    <span>{tr('stats.title')}</span>
                </button>
            </div>
            <QuotaNav
                s={s}
                configure={settings ? undefined : id => S(true, id)}
                login={login}
                open={() => {
                    S(false);
                    Q('quota');
                }}
            />
            <button className="prefs" title={tr('chat.islandSettings')} onClick={() => S(!settings)}>
                <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                >
                    <path d="M1 5h4m4 0h6M1 11h7m4 0h3" />
                    <circle cx="7" cy="5" r="2" />
                    <circle cx="10" cy="11" r="2" />
                </svg>{' '}
                <span>{tr('chat.islandSettings')}</span>
            </button>
        </aside>
    );
}
