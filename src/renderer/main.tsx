import { Count, HintBox, Icon, inboxTone } from './status-badge';
// Keep the original cascade across the workspace split. These rules precede media and stats.
import './attachment-pictures.css';
import './attachments.css';
import { Arrivals, threadResult } from './media/arrivals';
import { rooms } from '../shared/island-art';
import { draftPrefix } from './perf/draft-text';
import { advance, initialFrame, type Frame } from './perf/history';
import { canHandoff } from '../shared/slash';
import { conversationIsland } from '../shared/agents';
import { WorkDialog } from './collaboration';
import { CouncilDialog } from './council';
import { canStartTea } from '../shared/tea';
import { councilRunning } from '../shared/council';
import { quickPromotion, promotionDraft } from './promote-thread';
import { delegationAccess } from '../shared/collab';
import { ModeSwitch } from './mode-controls';
import { AgentCatalog } from './agent-catalog';
import { recentThreads, threadIsland } from '../shared/modes';
import { head } from '../shared/relay-chain';
import { ThreadMenu, type Anchor } from './thread-menu';
import type { RoundScope } from './round-view';
import './task-recovery.css';
import './flow.css';
import './task-plan-card.css';
// Keep the original CSS cascade independent of which page is opened first.
import './stats.css';
import './life.css';
import { LifePage, StatsPage, SettingsPane } from './boot/pages';
import { GroupChat, lounge, useGroups } from './group-chat';
import { lifeIsland } from '../shared/group-chat';
import { FloatBar } from './islands/FloatBar';
import { BootUpdates } from './snapshot';
import { unpackSnapshot } from '../shared/log-memory';
import { IslandsPage } from './islands/IslandsPage';
import { CardThreads } from './islands/long-cards';
import { LanguageContext } from './language';
import { threadTitle } from '../shared/i18n/legacy';
import { tr, setLanguage, htmlLanguage, languages } from '../shared/i18n';
import { afterStartupPaint, reportStage, StartupScreen, type StartupTiming, WindowBoundary } from './startup';
import { IslandQuotaButton, UsagePage, handoff } from './quota';
import { LoginDialog } from './task-recovery';
import { ledger as threadLedger } from '../shared/ledger';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { removalPending, type Api, type Thread, type Options, type Target } from '../shared/types';
import { threadWatch } from '../shared/watch';
import { InboxPage } from './inbox';
import { inboxNow } from '../shared/task-result';
import { ProjectExtrasDialog } from './project-extra';
// Settings previously pulled these in through CheckpointSettings.
import './insights/insights.css';
import './files.css';
import './style.css';
import './modes.css';
import './chat.css';
import { TaskPage, NewTask } from './task-page';
import { canPromote } from '../shared/tasks';
import './markdown.css';
import './status-badge.css';

import { Sidebar, Mark, SidebarIcon, dispatchLinks, taskViews, useSidebar, type Workspace } from './Sidebar';
import { ChatWorkspace, stored, useChatSession } from './ChatWorkspace';

declare global {
    interface Window {
        coop: Api;
    }
}
const api = window.coop;
const startupLanguage = languages.find(l => l === document.documentElement.dataset?.startLanguage);
if (startupLanguage) {
    setLanguage(startupLanguage);
    document.documentElement.lang = htmlLanguage(startupLanguage);
}

const RoomPage = React.lazy(() => import('./islands/RoomPage').then(m => ({ default: m.RoomPage })));
// Reserve enough space for whichever terrain the room scene picks.
const roomBounds = [0, 1].map(axis => Math.max(...rooms.map(r => r.size[axis])));
const loungeBounds = rooms.find(r => r.key === 'shared')!.size;
const TownPage = React.lazy(() => import('./islands/TownPage').then(m => ({ default: m.TownPage })));
const TeaPanel = React.lazy(() => import('./tea').then(m => ({ default: m.TeaPanel })));

function App() {
    const [attempt, retry] = useState(0);
    const activeAttempt = useRef(0);
    const [bootFailed, setBootFailed] = useState(false);
    const timing = useRef<StartupTiming>({ requestMs: 0, receivedAt: 0, attempts: 0 });
    const [frame, set] = useState<Frame | null>(null),
        s = frame?.snapshot,
        [pid, P] = useState(''),
        [tid, T] = useState(''),
        [island, I] = useState(''),
        [settings, setSettings] = useState<boolean | 'projects' | 'access'>(false),
        [settingsIsland, setSettingsIsland] = useState<string>(),
        [error, err] = useState(''),
        [now, clock] = useState(Date.now);
    const [menu, M] = useState<Anchor | null>(null),
        lastChat = useRef('');
    const dirtySettings = useRef(false);
    const S = React.useCallback((next: boolean | 'projects' | 'access', island?: string) => {
        if (!next && dirtySettings.current && !window.confirm(tr('settings.discard'))) return;
        if (!next) dirtySettings.current = false;
        setSettingsIsland(island);
        setSettings(next);
    }, []);
    const firstSeen = useRef(new Map<string, number>());
    useMemo(() => {
        for (const i of s?.settings.islands ?? [])
            if (!firstSeen.current.has(i.id))
                firstSeen.current.set(i.id, s?.islandFirstSeen?.[i.id] ?? Date.now());
    }, [s?.settings.islands]);
    if (s) setLanguage(s.settings.language);
    useEffect(() => {
        if (s) {
            document.documentElement.lang = htmlLanguage(s.settings.language);
            document.title = tr('brand.name');
        }
    }, [s?.settings.language]);
    useEffect(() => {
        if (!s) return;
        const a = s?.settings.appearance,
            root = document.documentElement;
        root.dataset.theme = a?.theme ?? 'light';
        root.style.fontSize = a && a.textSize !== 14 ? a.textSize + 'px' : '';
    }, [s?.settings.appearance?.theme, s?.settings.appearance?.textSize]);
    const arrivals = useRef<Record<string, number>>({});
    const groups = useGroups(api);
    const [room, enterRoom] = useState('');
    const [scan, showScan] = useState(false),
        [switching, switchBusy] = useState(false);
    const [seenResults, markResult] = useState(new Map<string, string>());
    const [teaDialog, setTeaDialog] = useState<{ source?: string }>();
    const panel = useRef<HTMLElement>(null);
    const [taskId, Q] = useState('');
    const [loginId, setLogin] = useState('');
    const loginIsland = s?.settings.islands.find(i => i.id === loginId && s.loginBlocked?.includes(i.id));
    useEffect(() => {
        if (loginId && !loginIsland) setLogin('');
    }, [loginId, loginIsland]);
    const openLedger = React.useCallback(() => Q('quota'), []);
    const [allThrough, setAllThrough] = useState<Record<string, RoundScope | undefined>>({});
    const changeScope = (task: string, round?: RoundScope) =>
        setAllThrough(prev => ({ ...prev, [task]: round }));
    const [boardEntry, setBoardEntry] = useState<Extract<Target, { type: 'task' }>>();
    const [nav, N] = useState<Target & { assignment?: string }>(),
        [focus, F] = useState('');

    const tree = useSidebar();
    const [extraProjectId, setExtraProjectId] = useState('');
    const extraProject = extraProjectId && s?.state.projects.find(p => p.id === extraProjectId);
    const keep = (key: string, on: boolean) => {
        try {
            localStorage.setItem(key, on ? '1' : '0');
        } catch {}
    };
    const [focusMode, focusState] = useState(() => stored('chat:focus') === '1'),
        [sidebar, sidebarState] = useState(() => stored('chat:sidebar') !== '0');
    const setFocus = (on: boolean) => {
            focusState(on);
            keep('chat:focus', on);
        },
        setSidebar = (on: boolean) => {
            sidebarState(on);
            keep('chat:sidebar', on);
        };
    const toggles = useRef({ focus: () => {}, sidebar: () => {} });
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
            const k = e.key.toLowerCase();
            if (e.shiftKey && k === 'f') {
                e.preventDefault();
                toggles.current.focus();
            } else if (!e.shiftKey && k === 'b') {
                e.preventDefault();
                toggles.current.sidebar();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);
    useEffect(() => {
        let ready = false;
        let live = true;
        const queue = new BootUpdates();
        const fail = () => {
            if (!live || activeAttempt.current !== attempt) return;
            live = false;
            queue.discard();
            reportStage('snapshot-failed');
            setBootFailed(true);
        };
        const off = api.watch(u => {
            if (!live && !('navigate' in u)) return;
            if ('navigate' in u) N(u.navigate);
            else if ('clock' in u) {
                clock(u.clock);
                if (u.lastContact)
                    set(
                        prev =>
                            prev && {
                                ...prev,
                                snapshot: { ...prev.snapshot, lastContact: u.lastContact },
                            },
                    );
            } else if (ready) {
                if ('index' in u) clock(Date.now());
                if ('event' in u) drafts.ended(u.event);
                set(prev => (prev ? advance(prev, u) : prev));
            } else if (!queue.push(u)) fail();
        });
        reportStage('snapshot');
        const read = async () => {
            if (!live || activeAttempt.current !== attempt) return;
            const requestedAt = performance.now();
            timing.current.entryMs ??= requestedAt;
            // Keep retries and older bridges on the original snapshot channel.
            const result = await (attempt === 0 && api.bootSnapshot ? api.bootSnapshot() : api.snapshot());
            if (!live || activeAttempt.current !== attempt) return;
            let s = 'journals' in result ? unpackSnapshot(result) : result;
            const receivedAt = performance.now();
            reportStage('rendering');
            Object.assign(timing.current, {
                system: s.startup,
                receivedAt,
                requestMs: receivedAt - requestedAt,
                attempts: attempt + 1,
            });
            s = queue.finish(s);
            if (!s.settings.islands.length) throw new Error('Missing island');
            const t = s.state.threads.find(
                x => !x.council && !x.archivedAt && !removalPending(s.state, x.id),
            );
            // Only inspect local draft keys at boot, not the full conversation history on every update.
            let keys: string[] = [];
            try {
                keys = Object.keys(localStorage);
            } catch {}
            for (const name of keys) {
                if (!name.startsWith(draftPrefix)) continue;
                const key = name.slice(draftPrefix.length);
                drafts.replay(key, s.logs[key] ?? []);
            }
            set(initialFrame(s));
            ready = true;
            if (s.settings.mode === 'island') {
                Q('islands');
                showScan(!s.settings.onboarded);
            } else if (t?.task) {
                Q(t.task);
                T('');
            } else T(t?.id || '');
            P(t?.project || s.state.projects[0]?.id || '');
            I(t?.island || s.settings.islands[0].id);
        };
        const start = () => void read().catch(fail);
        const cancel = attempt === 0 && api.bootSnapshot ? afterStartupPaint(start) : start();
        return () => {
            live = false;
            cancel?.();
            queue.discard();
            off();
        };
    }, [attempt]);
    useEffect(() => {
        if (taskId === 'islands' && !settings) return;
        const h = setInterval(() => clock(Date.now()), 2000);
        return () => clearInterval(h);
    }, [taskId, settings]);
    const t = s?.state.threads.find(x => x.id === tid && !removalPending(s.state, tid)),
        project = s?.state.projects.find(x => x.id === (t?.project || pid)),
        configured = s?.settings.islands.find(x => x.id === (t?.island || island)) ?? s?.settings.islands[0],
        isl = configured && conversationIsland(configured, t?.options),
        taskView = useMemo(() => s && taskViews(s, allThrough, t), [s, allThrough, t]);
    const draftKey = tid || 'new:' + pid + ':' + (isl?.id ?? island);

    const session = useChatSession({ frame, tid, t, isl, draftKey, settings });
    const { creating, drafts, parts, keyRef, opts, R, follow, jump, J, workLink, linkWork } = session;
    const { rows } = session.conversation;
    const { setWorkOpen, pick, setFilesOpen } = session.panels;
    const {
        deliveries,
        setDeliveries,
        councilDialog,
        setCouncilDialog,
        workSeed,
        setWorkSeed,
        promotions,
        setPromotions,
        setPlanTarget,
        adopting,
        closePromotion,
        adoptedDraft,
    } = session.collaboration;
    const launchMenu = React.useCallback((id: string, el: HTMLElement, x?: number, y?: number) => {
        const r = el.getBoundingClientRect();
        M({ id, el, x: x ?? r.left, y: y ?? r.bottom });
    }, []);
    const modeAtOpen = s?.settings.mode;
    const openThread = React.useCallback(
        (x: Thread) => {
            creating.current = null;
            P(x.project);
            T(x.id);
            I(x.island);
            S(false);
            Q('');
            if (modeAtOpen === 'island') enterRoom(x.island);
        },
        [S, modeAtOpen],
    );
    const openResult = React.useCallback(
        (thread: Thread, message?: string, image = -1) => {
            if (message)
                linkWork({ thread: thread.id, anchor: 'result-' + thread.id + '-' + message, image });
            openThread(thread);
        },
        [openThread],
    );
    const viewedResult =
        s && t && !settings && !taskId && (modeAtOpen !== 'island' || room === t.island)
            ? threadResult(s, t)?.source.identity
            : undefined;
    useEffect(() => {
        if (tid && viewedResult && seenResults.get(tid) !== viewedResult)
            markResult(prev => new Map(prev).set(tid, viewedResult));
    }, [tid, viewedResult, seenResults]);
    useEffect(() => {
        if (!nav || !s) return;
        if (nav.type !== 'other') showScan(false);
        creating.current = null;
        if (nav.type !== 'thread') S(false);
        if (nav.type === 'inbox') {
            Q('inbox');
            T('');
            if (s.settings.mode === 'island') enterRoom('dock');
        } else if (nav.type === 'thread') {
            const th = s.state.threads.find(x => x.id === nav.id);
            if (th && !removalPending(s.state, th.id)) openThread(th);
        } else if (nav.type === 'task') {
            const task = s.state.tasks.find(x => x.id === nav.id);
            if (task) {
                setBoardEntry(nav);
                if (!nav.evidence && !nav.assignment) changeScope(task.id);
                Q(task.id);
                P(task.project);
                T('');
                enterRoom('');
            }
        }
        N(undefined);
    }, [nav, s]);
    const ready = !!s;
    useEffect(() => {
        if (ready)
            api.viewing(
                settings ||
                    taskId === 'quota' ||
                    taskId === 'islands' ||
                    taskId === 'stats' ||
                    taskId === 'life' ||
                    taskId === 'town' ||
                    taskId === 'town-shop' ||
                    taskId === 'group'
                    ? { type: 'other' }
                    : taskId === 'inbox'
                      ? { type: 'inbox' }
                      : taskId && taskId !== 'new'
                        ? { type: 'task', id: taskId }
                        : tid && t
                          ? { type: 'thread', id: tid }
                          : { type: 'other' },
            ).catch(e => err(String(e)));
    }, [ready, settings, taskId, tid, t?.id]);
    useEffect(() => {
        if (tid && t && !settings && !taskId) {
            lastChat.current = tid;
            try {
                if (!t.council) localStorage.setItem('recent:' + t.island, tid);
            } catch {}
        }
    }, [tid, t, settings, taskId]);
    useEffect(() => {
        if (s && tid && !t) {
            T('');
            drafts.remove(tid);
        }
    }, [s, tid, t]);
    useEffect(() => {
        if (room && room !== 'dock' && room !== lifeIsland)
            void api.refreshModels(room, false).catch(() => {});
    }, [room]);
    // F1: the group chat page always shows the life island lounge beside the chat.
    useEffect(() => {
        if (taskId === 'group' && room !== lifeIsland) enterRoom(lifeIsland);
    }, [taskId, room]);
    const act = async (f: () => Promise<any>) => {
        try {
            err('');
            await f();
        } catch (e) {
            err(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /, ''));
        }
    };
    useEffect(() => {
        if (!workLink || workLink.thread !== tid || taskId || settings) return;
        const card = document.getElementById(workLink.anchor);
        if (!card) return;
        const el =
            workLink.image === undefined
                ? card
                : (Array.from(card.querySelectorAll<HTMLElement>('.reply-image')).at(workLink.image) ?? card);
        for (let p: HTMLElement | null = el; p; p = p.parentElement)
            if (p instanceof HTMLDetailsElement) p.open = true;
        follow.current = false;
        el.scrollIntoView({ block: 'center' });
        el.querySelector<HTMLElement>('summary,button,textarea,input')?.focus({ preventScroll: true });
        linkWork(undefined);
    }, [workLink, tid, taskId, settings, rows]);
    // A relay chain reads as one conversation: an earlier segment opens the newest one at that segment. Island rooms
    // keep each island's own part, with its "handed to" link.
    useEffect(() => {
        if (!s || !tid || s.settings.mode === 'island') return;
        const last = head(s.state, tid);
        if (last && last.id !== tid) {
            J(j => j || 'seg:' + tid);
            T(last.id);
            I(last.island);
        }
    }, [tid, s?.state, s?.settings.mode]);
    useEffect(() => {
        if (jump && tid) {
            const el = document.querySelector('[data-turn="' + CSS.escape(jump) + '"]');
            if (el) {
                for (let p = el.parentElement; p; p = p.parentElement)
                    if (p.tagName === 'DETAILS') (p as HTMLDetailsElement).open = true;
                follow.current = false;
                el.scrollIntoView({ block: 'center' });
                J('');
            }
        }
    }, [jump, tid, rows]);
    const add = () =>
        act(async () => {
            const id = await api.project();
            if (id) {
                if (s?.settings.mode === 'island' && !tid && isl) {
                    const dest = 'new:' + id + ':' + isl.id;
                    if (drafts.read(draftKey) || parts.length) drafts.move(draftKey, dest, true);
                }
                Q('');
                P(id);
                T('');
                S(false);
            }
        });
    const start = async (key = isl?.id ?? island, dest = project, initialOptions?: Options) => {
        if (!dest) return;
        const provisional = 'new:' + dest.id + ':' + key;
        if (creating.current?.key === provisional) return creating.current.result;
        P(dest.id);
        I(key);
        Q('');
        T('');
        S(false);
        const revision = drafts.revision(provisional);
        const result = api
            .create(dest.id, key, initialOptions)
            .then(id => {
                // A cancelled create must not take text typed for a later new conversation.
                if (
                    creating.current?.result === result ||
                    (creating.current?.key !== provisional && drafts.revision(provisional) === revision)
                )
                    drafts.move(provisional, id, true);
                if (creating.current?.result === result) {
                    keyRef.current = id;
                    T(id);
                }
                return id;
            })
            .finally(() => {
                if (creating.current?.result === result) creating.current = null;
            });
        creating.current = { key: provisional, result };
        return result;
    };
    const loaded = !!(frame && s && isl && session.conversation.billing);
    React.useLayoutEffect(() => {
        if (loaded) timing.current.commitMs ??= performance.now() - timing.current.receivedAt;
    }, [loaded]);
    if (!loaded)
        return (
            <StartupScreen
                key={attempt}
                failed={bootFailed}
                retry={() => {
                    if (activeAttempt.current !== attempt) return;
                    activeAttempt.current++;
                    setBootFailed(false);
                    retry(activeAttempt.current);
                }}
            />
        );
    const islandMode = s.settings.mode === 'island',
        board = taskId ? s.state.tasks.find(q => q.id === taskId) : undefined;
    const watch = t && threadWatch(s, t, now);
    const home = () => {
        creating.current = null;
        S(false);
        Q('islands');
        T('');
        enterRoom('');
        F('');
    };
    const recent = (id: string, includeArchived = false) => {
        let last = '';
        try {
            last = localStorage.getItem('recent:' + id) ?? '';
        } catch {}
        return recentThreads(s, id, last, includeArchived);
    };
    const visit = (id: string, reports: Record<string, number> = {}) => {
        creating.current = null;
        arrivals.current = reports;
        enterRoom(id);
        S(false);
        if (id === lifeIsland) {
            Q('group');
            return;
        }
        if (!islandMode) return;
        if (id === 'dock') {
            Q('inbox');
            T('');
            return;
        }
        const th = recent(id).find(x => !x.council);
        Q('');
        I(id);
        T(th?.id ?? '');
        P(th?.project ?? recent(id, true)[0]?.project ?? s.state.projects[0]?.id ?? '');
    };
    const switchMode = async (mode: 'island' | 'agent') => {
        if (mode === s.settings.mode || switching) return;
        switchBusy(true);
        await act(async () => {
            await api.settings({ ...s.settings, mode });
            S(false);
            showScan(false);
            if (mode === 'island') {
                const id = threadIsland(s, tid);
                if (id && !taskId) {
                    enterRoom(id);
                    Q('');
                } else home();
            } else {
                if (!board) Q(room === 'dock' ? 'inbox' : taskId === 'group' ? 'group' : '');
                enterRoom('');
            }
        });
        switchBusy(false);
    };
    const modes = <ModeSwitch mode={s.settings.mode} disabled={switching} select={switchMode} />;
    const chooseChat = (id: string) => {
        creating.current = null;
        const th = s.state.threads.find(x => x.id === id);
        if (th) openThread(th);
        else {
            T('');
            P(t?.project ?? recent(isl.id)[0]?.project ?? project?.id ?? '');
        }
    };
    const subject = s.state.threads.find(x => x.id === menu?.id);
    const chatPage =
            !settings &&
            !taskId &&
            (!islandMode || (!!room && room !== 'dock' && s.settings.islands.some(i => i.id === room))),
        focusOn = focusMode && chatPage;
    toggles.current = {
        focus: () => {
            if (chatPage) setFocus(!focusMode);
        },
        sidebar: () => {
            if (!islandMode && !focusOn) setSidebar(!sidebar);
        },
    };
    const decisions = inboxNow(s, now);
    const dispatches = dispatchLinks(s, taskView!, decisions);
    const openCount = decisions.length + dispatches.length;
    const attentionCount = (
        <Count
            n={openCount}
            tone={dispatches.length ? 'wait' : inboxTone(decisions)}
            label={tr('tray.inbox', { n: openCount })}
        />
    );
    const promote = (thread: Thread, proposal?: string) => {
        M(null);
        if (thread.id !== tid || !chatPage) openThread(thread);
        if (!promotions[thread.id]) {
            const goal = proposal ?? drafts.read(thread.id);
            const fromCouncil =
                proposal !== undefined ||
                (adoptedDraft.current?.thread === thread.id && adoptedDraft.current.text === goal);
            const command = !fromCouncil && quickPromotion(thread, s.logs[thread.id] ?? []);
            if (command) {
                if (adopting.current) return;
                adopting.current = true;
                void act(async () => {
                    try {
                        const id = await api.task(command);
                        if (!id) throw Error(tr('promote.unavailable'));
                        if (keyRef.current === thread.id)
                            setPlanTarget({ thread: thread.id, id, revision: 0 });
                    } finally {
                        adopting.current = false;
                    }
                });
                return;
            }
            const draft = promotionDraft(
                thread,
                s.logs[thread.id] ?? [],
                fromCouncil ? goal : '',
                fromCouncil,
            );
            if (!fromCouncil && goal.trim()) draft.unsent = goal;
            setPromotions(prev => ({
                ...prev,
                [thread.id]: { draft: { current: draft }, fromCouncil },
            }));
        }
    };

    const workspace: Workspace = {
        api,
        s,
        now,
        tid,
        project,
        isl,
        taskView: taskView!,
        workPanel:
            chatPage && session.panels.workTarget
                ? session.panels.workTarget === true
                    ? tid
                    : session.panels.workTarget
                : undefined,
        inspectWork: (thread, id) => {
            openThread(thread);
            setFilesOpen(false);
            setWorkOpen(true);
            pick(prev => ({ thread: thread.id, id, locate: (prev?.locate ?? 0) + 1 }));
        },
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
    };
    const chat = (
        <ChatWorkspace
            workspace={workspace}
            session={session}
            frame={frame}
            t={t}
            watch={watch}
            firstSeen={firstSeen}
            sidebar={sidebar}
            focusOn={focusOn}
            setFocus={setFocus}
            login={setLogin}
            openCount={openCount}
            setIsland={I}
            setMenu={M}
            setTeaDialog={setTeaDialog}
            chooseChat={chooseChat}
            switchMode={switchMode}
        />
    );
    const inbox = <InboxPage s={s} act={act} go={N} focus={focus} now={now} dispatches={dispatches} />;
    const openTown = () => {
        creating.current = null;
        enterRoom('');
        S(false);
        Q('town');
        T('');
    };
    const arch = (
        <CardThreads.Provider value={s.state}>
            <div className="delivery-map">
                <Arrivals
                    s={s}
                    open={openResult}
                    seen={seenResults}
                    mark={(id, key) => markResult(prev => new Map(prev).set(id, key))}
                />
                <IslandsPage
                    enter={visit}
                    s={s}
                    go={N}
                    watch={api.watch}
                    firstSeen={firstSeen.current}
                    openTown={openTown}
                />
            </div>
        </CardThreads.Provider>
    );
    // Scale the whole room (including its hit targets), never just the canvas.
    const bounds = room === lifeIsland || room === 'dock' ? loungeBounds : roomBounds;
    const roomStyle = {
        '--room-width': bounds[0] + 'px',
        '--room-height': bounds[1] + 'px',
        '--view-scale': s.settings.islandView.scale,
    } as React.CSSProperties;
    const roomPage = (
        <React.Suspense fallback={<p role="status">{tr('checkpoint.loading')}</p>}>
            <RoomPage
                arrivals={arrivals.current}
                key={room}
                id={room}
                s={s}
                life={room === lifeIsland ? lounge(s, groups) : undefined}
                firstSeen={firstSeen.current}
                paired={islandMode ? () => panel.current?.focus() : undefined}
                pairedWatch={islandMode && t?.island === room ? watch : undefined}
                go={N}
                back={islandMode || room === lifeIsland ? home : () => enterRoom('')}
                card={(thread, anchor) => {
                    linkWork({ thread, anchor });
                    N({ type: 'thread', id: thread });
                }}
                request={id => {
                    const item = s.inbox.find(i => i.id === id);
                    if (islandMode && item?.thread && item.turn && item.request) {
                        linkWork({
                            thread: item.thread,
                            anchor:
                                'request-' +
                                item.thread +
                                '-' +
                                item.turn +
                                ':' +
                                item.request +
                                ':' +
                                (item.kind === 'question' ? 'input' : 'approval'),
                        });
                        N({ type: 'thread', id: item.thread });
                    } else {
                        F(id);
                        N({ type: 'inbox' });
                    }
                }}
            />
        </React.Suspense>
    );
    const view = (
        <LanguageContext.Provider value={s.settings.language}>
            <div
                className={
                    'app ' +
                    (islandMode ? 'island-mode' : 'agent-mode') +
                    (focusOn ? ' focus-mode' : '') +
                    (!islandMode && !sidebar ? ' no-sidebar' : '')
                }
            >
                {islandMode ? (
                    <div className="island-bar">
                        <button className="brand" onClick={home}>
                            <Mark />
                            <strong>{tr('provider.coopland')}</strong>
                        </button>
                        {modes}
                        <div className="island-tools">
                            {board && !settings && (
                                <button onClick={home}>
                                    <span aria-hidden="true">←</span> {tr('room.back')}
                                </button>
                            )}
                            <button
                                className="tool-compact"
                                title={tr('modes.scan')}
                                onClick={() => showScan(true)}
                            >
                                <Icon name="eye" />
                                <span>{tr('modes.scan')}</span>
                            </button>
                            <button
                                onClick={() => {
                                    F('');
                                    visit('dock');
                                }}
                            >
                                {tr('inbox.needsAttention')} {attentionCount}
                            </button>
                            <button
                                className="tool-compact"
                                data-testid="open-life"
                                title={tr('life.tip')}
                                aria-pressed={!settings && taskId === 'life'}
                                onClick={() => {
                                    S(false);
                                    Q('life');
                                }}
                            >
                                <svg
                                    aria-hidden="true"
                                    width="16"
                                    height="16"
                                    viewBox="0 0 16 16"
                                    stroke="currentColor"
                                    fill="none"
                                >
                                    <circle cx="8" cy="8" r="6" />
                                    <circle cx="8" cy="8" r="3" />
                                </svg>
                                <span>{tr('life.title')}</span>
                            </button>
                            <IslandQuotaButton
                                s={s}
                                island={isl}
                                model={opts.model}
                                open={() => {
                                    S(false);
                                    Q('quota');
                                }}
                            />
                            <button
                                className="prefs"
                                title={tr('chat.islandSettings')}
                                onClick={() => S(!settings)}
                            >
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
                        </div>
                    </div>
                ) : (
                    <Sidebar
                        login={setLogin}
                        workspace={workspace}
                        tree={tree}
                        modes={modes}
                        pid={pid}
                        taskId={taskId}
                        settings={!!settings}
                        lastChat={lastChat}
                        seenResults={seenResults}
                        openResult={openResult}
                        enterRoom={enterRoom}
                        setProject={P}
                        setThread={T}
                        setPage={Q}
                        setExtraProjectId={setExtraProjectId}
                    />
                )}
                {/* Every page but the conversation (whose header has its own) needs a way back to a hidden sidebar. */}
                {!islandMode && !sidebar && !chatPage && (
                    <button
                        className="subtle sidebar-show"
                        aria-label={tr('chat.showSidebar')}
                        title={tr('chat.showSidebar') + ' (Ctrl+B)'}
                        data-testid="sidebar-show"
                        onClick={() => setSidebar(true)}
                    >
                        <SidebarIcon />
                    </button>
                )}
                <main className={!islandMode && !sidebar && !chatPage ? 'beside-sidebar-show' : undefined}>
                    {error && (
                        <HintBox role="alert" className="alert" tone="error">
                            <div>
                                {error}
                                <button onClick={() => err('')}>{tr('chat.close')}</button>
                            </div>
                        </HintBox>
                    )}
                    {settings ? (
                        <SettingsPane
                            startup={timing.current}
                            islandId={settingsIsland ?? isl.id}
                            snapshot={s}
                            initial={s.settings}
                            api={api}
                            tab={settings === 'projects' ? 'projects' : undefined}
                            focusAccess={settings === 'access'}
                            dirty={dirtySettings}
                            done={saved => {
                                if (saved) dirtySettings.current = false;
                                S(false);
                            }}
                        />
                    ) : board ? (
                        <TaskPage
                            login={setLogin}
                            answer={id => {
                                F(id);
                                N({ type: 'inbox' });
                            }}
                            key={board.id}
                            t={board}
                            allThrough={allThrough[board.id]}
                            changeScope={round => changeScope(board.id, round)}
                            entry={boardEntry?.id === board.id ? boardEntry : undefined}
                            s={s}
                            now={now}
                            act={act}
                            leave={islandMode ? home : () => Q('')}
                            open={(id, turn) => {
                                // A failed start has no conversation (an empty id): nothing to open, nothing changes.
                                const th = s.state.threads.find(x => x.id === id);
                                if (!th || removalPending(s.state, th.id)) return;
                                openThread(th);
                                J(turn || '');
                            }}
                        />
                    ) : taskId === 'town-shop' ? (
                        <LifePage
                            s={s}
                            day={new Date(now).setHours(0, 0, 0, 0)}
                            openTown={openTown}
                            shopOnly
                        />
                    ) : taskId === 'town' ? (
                        <React.Suspense fallback={<p role="status">{tr('checkpoint.loading')}</p>}>
                            <TownPage
                                s={s}
                                view={groups}
                                api={api.town}
                                back={home}
                                paused={!!teaDialog || scan}
                                lounge={() => visit(lifeIsland)}
                                shop={() => Q('town-shop')}
                                tea={() => setTeaDialog({})}
                                inbox={() => {
                                    F('');
                                    N({ type: 'inbox' });
                                }}
                                openThread={id => N({ type: 'thread', id })}
                            />
                        </React.Suspense>
                    ) : taskId === 'group' ? (
                        <div className="island-split life-split" style={roomStyle}>
                            {room === lifeIsland && roomPage}
                            <section
                                className="island-chat"
                                data-testid="life-chat"
                                ref={panel}
                                tabIndex={-1}
                            >
                                <nav className="life-places" aria-label={tr('group.places')}>
                                    <span>{tr('group.places')}</span>
                                    <button data-testid="open-town" title={tr('town.tip')} onClick={openTown}>
                                        <svg viewBox="0 0 16 16" aria-hidden="true">
                                            <path d="M1 4l5-2 4 2 5-2v10l-5 2-4-2-5 2zM6 2v10m4-8v10" />
                                        </svg>
                                        {tr('town.title')}
                                    </button>
                                    <button
                                        title={tr('life.tip')}
                                        onClick={() => {
                                            S(false);
                                            T('');
                                            Q('life');
                                        }}
                                    >
                                        <svg viewBox="0 0 16 16" aria-hidden="true">
                                            <circle cx="8" cy="8" r="6" />
                                            <circle cx="8" cy="8" r="3" />
                                        </svg>
                                        {tr('life.title')}
                                    </button>
                                </nav>
                                <GroupChat s={s} api={api} />
                            </section>
                        </div>
                    ) : islandMode && taskId !== 'quota' && taskId !== 'life' ? (
                        room && (room === 'dock' || s.settings.islands.some(i => i.id === room)) ? (
                            <div className="island-split" style={roomStyle}>
                                {roomPage}
                                <section
                                    className="island-chat"
                                    data-testid={room === 'dock' ? 'dock-inbox' : 'island-chat'}
                                    ref={panel}
                                    tabIndex={-1}
                                >
                                    {room === 'dock' ? inbox : chat}
                                </section>
                            </div>
                        ) : (
                            arch
                        )
                    ) : taskId === 'islands' &&
                      room &&
                      (room === 'dock' || s.settings.islands.some(i => i.id === room)) ? (
                        roomPage
                    ) : taskId === 'islands' ? (
                        arch
                    ) : taskId === 'life' ? (
                        <LifePage s={s} day={new Date(now).setHours(0, 0, 0, 0)} openTown={openTown} />
                    ) : taskId === 'stats' ? (
                        <StatsPage
                            s={s}
                            day={new Date(now).setHours(0, 0, 0, 0)}
                            openLedger={openLedger}
                            openLife={() => {
                                S(false);
                                T('');
                                Q('life');
                            }}
                        />
                    ) : taskId === 'quota' ? (
                        <UsagePage
                            s={s}
                            configure={id => S(true, id)}
                            login={setLogin}
                            target={islandMode ? { island: isl, model: opts.model } : undefined}
                        />
                    ) : taskId === 'inbox' ? (
                        inbox
                    ) : taskId === 'new' ? (
                        <NewTask project={pid} s={s} select={Q} act={act} />
                    ) : (
                        chat
                    )}
                </main>
                {loginIsland && (
                    <LoginDialog
                        key={loginId}
                        s={s}
                        island={loginIsland}
                        close={() => setLogin('')}
                        open={id => N({ type: 'thread', id })}
                    />
                )}
                {scan && islandMode && <AgentCatalog welcome={s} api={api} close={() => showScan(false)} />}
                {teaDialog && (
                    <React.Suspense fallback={<p role="status">{tr('checkpoint.loading')}</p>}>
                        <TeaPanel
                            api={api.tea}
                            s={s}
                            source={teaDialog.source}
                            onClose={() => setTeaDialog(undefined)}
                            promote={(id, text) => {
                                const dest = s.state.threads.find(t => t.id === id);
                                if (
                                    !dest ||
                                    !canStartTea(dest) ||
                                    !canPromote(dest) ||
                                    removalPending(s.state, id) ||
                                    promotions[id] ||
                                    (teaDialog.source && teaDialog.source !== id)
                                ) {
                                    err(tr('promote.unavailable'));
                                    return;
                                }
                                setTeaDialog(undefined);
                                promote(dest, text);
                            }}
                            append={(id, text) => {
                                const dest = s.state.threads.find(x => x.id === id);
                                if (
                                    !dest ||
                                    !canStartTea(dest) ||
                                    removalPending(s.state, id) ||
                                    (teaDialog.source && teaDialog.source !== id) ||
                                    !text.trim()
                                ) {
                                    err(tr('tea.restricted'));
                                    return;
                                }
                                drafts.append(id, text);
                                adoptedDraft.current = { thread: id, text: drafts.read(id) };
                                setTeaDialog(undefined);
                                openThread(dest);
                            }}
                        />
                    </React.Suspense>
                )}
                {workSeed && t && t.id === workSeed.thread && (
                    <WorkDialog
                        key={tid}
                        s={s}
                        thread={t}
                        seed={workSeed}
                        access={delegationAccess(isl.provider, opts, t.workerAccess)}
                        close={() => setWorkSeed(undefined)}
                        created={id => {
                            setWorkSeed(undefined);
                            N({ type: 'task', id });
                        }}
                    />
                )}
                {councilDialog && (
                    <CouncilDialog
                        s={s}
                        key={councilDialog.origin}
                        origin={councilDialog.origin}
                        originals={deliveries.get(councilDialog.origin)}
                        changeOriginals={items =>
                            setDeliveries(prev => {
                                const next = new Map(prev);
                                if (items.length) next.set(councilDialog.origin, items);
                                else next.delete(councilDialog.origin);
                                return next;
                            })
                        }
                        host={{ island: isl.id, model: opts.model, effort: opts.effort }}
                        createOrigin={
                            councilDialog.origin.startsWith('new:')
                                ? () => start(isl.id, project, opts)
                                : undefined
                        }
                        onStarted={councilDialog.finishReview}
                        initialQuestion={councilDialog.question}
                        close={() => setCouncilDialog(undefined)}
                    />
                )}
                {extraProject && (
                    <ProjectExtrasDialog
                        api={api}
                        project={extraProject}
                        close={() => setExtraProjectId('')}
                    />
                )}
                {menu && subject && (
                    <ThreadMenu
                        key={subject.id}
                        anchor={menu}
                        t={subject}
                        title={threadTitle(s.settings.language, s.state, subject)}
                        promote={canPromote(subject) ? () => promote(subject) : undefined}
                        s={s}
                        close={() => M(null)}
                        rename={() => {
                            M(null);
                            openThread(subject);
                            R(subject.id);
                        }}
                        hidePrior={replacement =>
                            act(async () => {
                                M(null);
                                await api.setThreadInSidebar(subject.id, false);
                                if (lastChat.current === subject.id) lastChat.current = replacement.id;
                                if (tid === subject.id && chatPage) openThread(replacement);
                            })
                        }
                        archive={() =>
                            act(async () => {
                                await api.archive(subject.id, !subject.archivedAt);
                                M(null);
                            })
                        }
                        relay={
                            canHandoff(subject, threadLedger(s.logs[subject.id] ?? []).busy) &&
                            !s.councils?.some(c => c.origin === subject.id && councilRunning(c))
                                ? () => {
                                      M(null);
                                      void act(() => handoff(s, subject, id => N({ type: 'thread', id })));
                                  }
                                : undefined
                        }
                        showWork={() => {
                            M(null);
                            setFilesOpen(false);
                            pick(undefined);
                            if (!menu.earlier) openThread(subject);
                            setWorkOpen(menu.earlier ? subject.id : true);
                        }}
                        showDelivery={id => {
                            M(null);
                            F(id);
                            N({ type: 'inbox' });
                        }}
                        remove={() =>
                            act(async () => {
                                M(null);
                                await api.remove(subject.id);
                                if (lastChat.current === subject.id) lastChat.current = '';
                                drafts.remove(subject.id);
                                closePromotion(subject.id);
                                if (adoptedDraft.current?.thread === subject.id)
                                    adoptedDraft.current = undefined;
                                if (tid === subject.id) {
                                    T('');
                                    P(subject.project);
                                    Q('');
                                    S(false);
                                }
                            })
                        }
                    />
                )}
            </div>
        </LanguageContext.Provider>
    );
    return <WindowBoundary workspace>{view}</WindowBoundary>;
}
const floating = location.hash === '#float';
if (floating) document.documentElement.classList.add('float-desktop');
const root = createRoot(document.getElementById('root')!);
// Install the float's layout-effect listener before loadURL resolves and sends the first 'shown'.
if (floating) flushSync(() => root.render(<FloatBar />));
else {
    reportStage('entry');
    root.render(
        <WindowBoundary>
            <App />
        </WindowBoundary>,
    );
}
