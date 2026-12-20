import {
    accessMode,
    Count,
    Hint,
    HintBox,
    inboxTone,
    ModeTag,
    StatusBadge,
    StatusDot,
    toneOfThread,
} from './status-badge';
import { ModelFields, ModeField, TurboField } from './model-fields';
import { createDrafts, DraftInput, SendButton } from './perf/drafts';
import { advance, initialFrame, threadCosts, type Frame } from './perf/history';
import { threadChanges } from './perf/changes';
import { CompactionLine, ContextAdvice, percentage } from './compaction';
import { canHandoff, commandsFor, contextHint, slashAction } from '../shared/slash';
import { islandOptions, modeOptions } from '../shared/agents';
import { Collaborate } from './collaboration';
import { DshWeb } from './dsh-web';
import { effectiveEffort, isAgy } from '../shared/agents';
import { ModeSwitch, ChatPicker } from './mode-controls';
import { AgentCatalog } from './agent-catalog';
import { summary, pose, type Anim } from '../shared/pose';
import { recentThreads, threadIsland } from '../shared/modes';
import { WorkCard, WorkOverview, countLabel, anchor } from './work';
import { visibleWork, type WorkItem } from '../shared/work';
import { WorkRow, WorkPanel } from './work-panel';
import { panelWork } from './assignment-work';
import { Tip } from './tip';
import { Avatar, Popover, StatusChip, islandCharacter, turnCharacter } from './chat-chrome';
import { RelaySegment, Tear, turnModels } from './relay-view';
import { chain, earlier, head, superseded } from '../shared/relay-chain';
import { ThreadMenu, type Anchor } from './thread-menu';
import { ThreadList, threadTree, type ThreadNode } from './thread-tree';
import { StatsPage } from './stats';
import { LifePage } from './life';
import { GroupChat, GroupNav, lounge, useGroups } from './group-chat';
import { lifeIsland } from '../shared/group-chat';
import type { Receipt } from '../shared/flow';
import { FloatBar } from './islands/FloatBar';
import { apply } from './snapshot';
import { IslandsPage } from './islands/IslandsPage';
import { CardThreads } from './islands/long-cards';
import { effortLabel, tokens, countText } from '../shared/i18n';
import { LanguageContext, useT } from './language';
import { language as activeLang } from '../shared/i18n';
import { locale, date, compact } from '../shared/i18n/format';
import { threadTitle } from '../shared/i18n/legacy';
import { tr, setLanguage, htmlLanguage, language, text as localText } from '../shared/i18n';
import { Changes } from './checkpoints';
import { Cap, QuotaNav, UsagePage, permit, Pause, handoff, Meter, dialog } from './quota';
import { budgetLabel, level as quotaLevel } from '../shared/quota';
import { forecast, costText, type TurnRow } from '../shared/history';
import { tokenSum as officialTokens, ledger as threadLedger, usdAmount } from '../shared/ledger';
import { agyWarning } from './settings';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Markdown as MessageText } from './markdown';
import {
    removalPending,
    keys,
    categories,
    type Api,
    type Snapshot,
    type Update,
    type Options,
    type Island,
    type Counts,
} from '../shared/types';
import { threadWatch } from '../shared/watch';
import { RequestForm, InboxPage, longCommand } from './inbox';
import type { Target } from '../shared/types';
import { createViewSelector, rateAt, type Card } from './view';
import { SettingsPane } from './settings';
import { VerifyRow } from './verify';
import type { Verification } from '../shared/verify';
import './style.css';
import './modes.css';
import './chat.css';
import { TaskPage, NewTask } from './task-page';
import { done, current, status } from '../shared/tasks';
import { ledger } from './ledger';
import './markdown.css';
import './status-badge.css';
declare global {
    interface Window {
        coop: Api;
    }
}
const api = window.coop,
    fmt = (n: number) => n.toLocaleString(locale(activeLang())),
    sum = (c: Partial<Counts>) => keys.reduce((a, k) => a + (c[k] || 0), 0);
const labels = () => [
    tr('usage.input'),
    tr('usage.cacheRead'),
    tr('usage.cacheWrite'),
    tr('usage.output'),
    tr('usage.reasoning'),
];
const empty: never[] = [];
const TurnChanges = React.memo(Changes);
const TurnAvatar = React.memo(Avatar);
const TurnTool = React.memo(ToolCard);
const ReceiptUsage = React.memo(function ReceiptUsage({
    usage,
}: {
    usage: Partial<Counts> & { unreported?: boolean; estimated?: boolean; estimatedInput?: number };
}) {
    const t = useT();
    if (usage.unreported)
        return usage.estimatedInput && usage.estimatedInput > 0 ? (
            <Tip text={t('usage.estimatedHint')}>
                <span tabIndex={0} data-testid="usage-estimate">
                    {t('usage.estimatedInput', { n: fmt(usage.estimatedInput) })}
                </span>
            </Tip>
        ) : (
            t('chat.cliDidNotReportUsage')
        );
    const total = sum(usage);
    return tokens(total, (usage.estimated ? '≈' : '') + fmt(total));
});

function RecentPicker({
    island,
    last,
    ...props
}: Omit<React.ComponentProps<typeof ChatPicker>, 'threads'> & {
    island: string;
    last: string;
}) {
    const { s, current } = props;
    const threads = useMemo(() => {
        const t = s.state.threads.find(x => x.id === current && !removalPending(s.state, current));
        const recent = recentThreads(s, island, last);
        return t?.archivedAt ? [t, ...recent] : recent;
    }, [s.state, s.logs, current, island, last]);
    return <ChatPicker {...props} threads={threads} />;
}

function SendHint({
    frame,
    island,
    effort,
    kind,
    hints,
}: {
    frame: Frame;
    island: string;
    effort: string;
    kind: TurnRow['kind'];
    hints: string[];
}) {
    const prediction = useMemo(
        () => forecast(frame.snapshot, island, effort, kind),
        [frame.forecastRevision, island, effort, kind],
    );
    return (
        <Tip text={[prediction, ...hints].join('\n')}>
            <small className="send-hint" tabIndex={0}>
                {prediction}
            </small>
        </Tip>
    );
}

function cardLayout(cards: Card[]) {
    const avatarKeys = new Set<string>();
    let prev = '',
        lastAgent: string | undefined,
        lastEnd: string | undefined;
    for (const c of cards) {
        if (c.kind === 'end') lastEnd = c.key;
        if (c.kind !== 'message') continue;
        const who = c.d.role === 'user' ? 'user' : 'agent';
        if (who === 'agent') {
            if (prev !== 'agent') avatarKeys.add(c.key);
            lastAgent = c.key;
        }
        prev = who;
    }
    return { avatarKeys, lastAgent, lastEnd };
}

// Only terminal/idle labels are independent of the clock. A single running
// descendant or quota countdown keeps its whole project's watch live.
function fixedBranch(node: ThreadNode): boolean {
    return (
        ['idle', 'done', 'failed', 'stopped'].includes(node.watch.state) && node.children.every(fixedBranch)
    );
}
function projectTrees(s: Snapshot, selected: string) {
    const fixed = new Map<string, ThreadNode[]>();
    return (project: string, now: number) => {
        const cached = fixed.get(project);
        if (cached) return cached;
        const nodes = threadTree(s, project, selected, now);
        if (nodes.every(fixedBranch)) fixed.set(project, nodes);
        return nodes;
    };
}

function Mark({ large = false }: { large?: boolean }) {
    return (
        <svg viewBox="0 0 80 64" width={large ? 96 : 44} aria-hidden="true" fill="none">
            <path d="m5 45 18-16 13 5 13-22 25 33-36 12z" fill="#92b9a1" />
            <path d="m5 45 31-11 13-22-5 26-6 19z" fill="#37775e" />
            <path d="m5 50 33 11 36-12M17 17l8-4 7 2" stroke="#709687" strokeWidth="2" />
            <circle cx="64" cy="13" r="5" fill="var(--tone-done)" />
        </svg>
    );
}
const badge = (i?: Island) => (i?.provider === 'claude' ? '✳' : i?.provider === 'acp' ? '△' : '⌘');
import { ChangesPreview, Reveal, ReceiptLabel } from './flow';
import { CliNewer } from './cli-version';
import { ApprovalButtons, WorkerCommandStatus } from './allow-commands';
import { FilesPanel, openFileEvent, type FileTarget } from './files-panel';
import { TodoCard } from './todo-card';
function ToolCard({
    card: c,
    lang,
    thread,
    title,
}: {
    title?: string;
    thread: string;
    card: Card;
    lang: Snapshot['settings']['language'];
}) {
    const d = c.d;
    // A to-do list is shown open; within a turn only the newest one (each update carries the whole list).
    if (Array.isArray(d.todos))
        return d.todoSuperseded ? null : <TodoCard todos={d.todos} note={d.todoNote} />;
    return (
        <details key={c.key} className="tool" data-tool-type={d.type}>
            <summary>
                <span className="tool-title">
                    {title || localText(lang, d, 'title') || tr('chat.toolOutput')}
                </span>
            </summary>
            {d.fullPaths?.length > 0 && (
                <>
                    <small>{tr('chat.fullPath')}</small>
                    {d.fullPaths.map((p: string, i: number) => (
                        <div key={i}>
                            <code>{p}</code>
                            <Reveal thread={thread} path={p} />
                        </div>
                    ))}
                </>
            )}
            <ChangesPreview value={d.preview} thread={thread} />
            {d.prompt && <pre>{d.prompt}</pre>}
            {d.rawCommand && (
                <details>
                    <summary>{tr('chat.originalCommand')}</summary>
                    <pre>{d.rawCommand}</pre>
                </details>
            )}
            {c.children?.map(child =>
                child.kind === 'tool' ? (
                    <ToolCard key={child.key} card={child} lang={lang} thread={thread} />
                ) : (
                    <p className="child-message" key={child.key}>
                        {child.d.text}
                    </p>
                ),
            )}
            {d.type === 'agent' && c.children?.length ? (
                <details>
                    <summary>{tr('chat.toolOutput')}</summary>
                    <pre>{d.output || tr('chat.noOutputYet')}</pre>
                </details>
            ) : (
                <pre>{d.output || tr('chat.noOutputYet')}</pre>
            )}
            {d.exitCode != null && (
                <small>
                    {tr('chat.exitCode')} {d.exitCode}
                </small>
            )}
        </details>
    );
}
const RoomPage = React.lazy(() => import('./islands/RoomPage').then(m => ({ default: m.RoomPage })));
function App() {
    const [frame, set] = useState<Frame | null>(null),
        s = frame?.snapshot,
        [pid, P] = useState(''),
        [tid, T] = useState(''),
        [island, I] = useState(''),
        [settings, S] = useState<boolean | 'projects'>(false),
        [error, err] = useState(''),
        [drafts] = useState(createDrafts),
        [opts, O] = useState<Options>({ model: '', effort: '', permission: 'ask' }),
        [now, clock] = useState(Date.now),
        [rename, R] = useState('');
    const [menu, M] = useState<Anchor | null>(null),
        lastChat = useRef('');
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
        const a = s?.settings.appearance,
            root = document.documentElement;
        root.dataset.theme = a?.theme ?? 'light';
        root.style.fontSize = a && a.textSize !== 14 ? a.textSize + 'px' : '';
    }, [s?.settings.appearance?.theme, s?.settings.appearance?.textSize]);
    const arrivals = useRef<Record<string, number>>({});
    const groups = useGroups(api);
    const [room, enterRoom] = useState(''),
        [workLink, linkWork] = useState<{ thread: string; anchor: string }>();
    const [expandedOptions, setExpandedOptions] = useState<Record<string, boolean>>({});
    const [feedback, setFeedback] = useState<{ key: string; message: string; error?: boolean }>();
    const [dismissals, setDismissals] = useState<Record<string, number>>({});
    const [scan, showScan] = useState(false),
        [switching, switchBusy] = useState(false);
    const panel = useRef<HTMLElement>(null);
    const [taskId, Q] = useState(''),
        [jump, J] = useState('');
    const openLedger = React.useCallback(() => Q('quota'), []);
    const [nav, N] = useState<Target>(),
        [focus, F] = useState('');
    const [folded, fold] = useState<Record<string, boolean>>({});
    const [projectMenu, setProjectMenu] = useState('');
    useEffect(() => {
        if (!projectMenu) return;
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
    const stored = (key: string) => {
            try {
                return localStorage.getItem(key);
            } catch {
                return null;
            }
        },
        keep = (key: string, on: boolean) => {
            try {
                localStorage.setItem(key, on ? '1' : '0');
            } catch {}
        };
    const [workOpen, setWorkOpen] = useState(false),
        [picked, pick] = useState(''),
        [focusMode, focusState] = useState(() => stored('chat:focus') === '1'),
        [sidebar, sidebarState] = useState(() => stored('chat:sidebar') !== '0');
    const [filesOpen, setFilesOpen] = useState(false),
        [filesFull, setFilesFull] = useState(false),
        [filesTarget, setFilesTarget] = useState<FileTarget>();
    // A changed file's "open in the project view" button (checkpoints.tsx) opens the panel at that turn and file.
    useEffect(() => {
        const h = (e: Event) => {
            const d = (e as CustomEvent<FileTarget>).detail;
            if (!d || d.thread !== tid) return;
            setWorkOpen(false);
            setFilesTarget({ ...d });
            setFilesOpen(true);
        };
        window.addEventListener(openFileEvent, h);
        return () => window.removeEventListener(openFileEvent, h);
    }, [tid]);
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
    const bottom = useRef<HTMLDivElement>(null),
        follow = useRef(true),
        editing = useRef(false);
    useEffect(() => {
        let ready = false;
        const queue: Update[] = [];
        const off = api.watch(u => {
            if ('navigate' in u) N(u.navigate);
            else if ('clock' in u) clock(u.clock);
            else if (ready) {
                if ('index' in u) clock(Date.now());
                set(prev => (prev ? advance(prev, u) : prev));
            } else queue.push(u);
        });
        api.snapshot()
            .then(s => {
                s = queue.reduce((s, u) => apply(s, u), s);
                set(initialFrame(s));
                ready = true;
                const t = s.state.threads.find(x => !x.archivedAt && !removalPending(s.state, x.id));
                if (s.settings.mode === 'island') {
                    Q('islands');
                    showScan(!s.settings.onboarded);
                } else if (t?.task) {
                    Q(t.task);
                    T('');
                } else T(t?.id || '');
                P(t?.project || s.state.projects[0]?.id || '');
                I(t?.island || s.settings.islands[0].id);
            })
            .catch(e => err(String(e)));
        return off;
    }, []);
    useEffect(() => {
        if (taskId === 'islands' && !settings) return;
        const h = setInterval(() => clock(Date.now()), 2000);
        return () => clearInterval(h);
    }, [taskId, settings]);
    const t = s?.state.threads.find(x => x.id === tid && !removalPending(s.state, tid)),
        project = s?.state.projects.find(x => x.id === (t?.project || pid)),
        isl = s?.settings.islands.find(x => x.id === (t?.island || island)) ?? s?.settings.islands[0],
        rows = t ? s!.logs[tid] || empty : empty,
        trees = useMemo(() => s && projectTrees(s, tid), [s, tid]),
        selectView = useMemo(createViewSelector, []),
        v = selectView(rows),
        { avatarKeys, lastAgent, lastEnd } = useMemo(() => cardLayout(v.cards), [v.cards]),
        turnModel = useMemo(() => turnModels(rows), [t, frame?.historyKeys[tid]]),
        figures = useMemo(() => {
            if (!s || !isl) return;
            const own = islandCharacter(s, isl.id);
            const models = new Map(
                [...new Set(turnModel.values())].map(model => [model, turnCharacter(s, isl.id, model)]),
            );
            return (turn: string) => models.get(turnModel.get(turn) ?? '') ?? own;
        }, [s?.settings.islands, s?.models, isl, turnModel]),
        receipts = useMemo(() => {
            const byTurn = new Map<string, Receipt>();
            for (const r of s?.state.receipts ?? [])
                if (r.thread === tid && r.turn != null && !byTurn.has(r.turn)) byTurn.set(r.turn, r);
            return byTurn;
        }, [s?.state.receipts, tid]),
        changes = useMemo(
            () => s && t && frame && threadChanges(s, t, frame.changes),
            [s?.state, s?.checkpointQueue, s?.checkpointRevision, t, frame?.changes],
        ),
        verifying = useMemo(
            () =>
                !!s?.verifying?.length &&
                rows.some(e => e.kind === 'verify' && !e.data.auto && s.verifying!.includes(e.data.id)),
            [rows, s?.verifying],
        ),
        billing = useMemo(
            () => s && threadCosts(s, t),
            [t, frame?.historyKeys[tid], s?.settings, s?.removedUsage],
        );
    const openThread = (x: NonNullable<typeof t>) => {
        creating.current = null;
        P(x.project);
        T(x.id);
        I(x.island);
        S(false);
        Q('');
        if (s?.settings.mode === 'island') enterRoom(x.island);
    };
    useEffect(() => {
        if (!nav || !s) return;
        if (nav.type !== 'other') showScan(false);
        creating.current = null;
        S(false);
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
                localStorage.setItem('recent:' + t.island, tid);
            } catch {}
        }
    }, [tid, t, settings, taskId]);
    useEffect(() => {
        if (s && tid && !t) {
            T('');
            drafts.remove(tid);
        }
    }, [s, tid, t]);
    const draftKey = tid || 'new:' + pid + ':' + (isl?.id ?? island);
    const dismissed = useMemo(() => {
        const saved = stored('context-dismissed:' + tid);
        return dismissals[tid] ?? (saved == null ? undefined : Number(saved));
    }, [tid, dismissals]);
    // Typing can arrive after a created thread's id is queued but before React re-renders; write to the newest key.
    const keyRef = useRef(draftKey);
    keyRef.current = draftKey;
    useEffect(() => {
        R(prev => (prev === tid ? prev : ''));
        pick('');
        follow.current = true;
        if (t) O(t.options);
        else if (isl) O(islandOptions(isl, s?.acp?.[isl.id]?.modes, s?.models[isl.id]));
    }, [tid, isl?.id]);
    useEffect(() => {
        if (room && room !== 'dock' && room !== lifeIsland)
            void api.refreshModels(room, false).catch(() => {});
    }, [room]);
    // F1: the group chat page always shows the life island lounge beside the chat.
    useEffect(() => {
        if (taskId === 'group' && room !== lifeIsland) enterRoom(lifeIsland);
    }, [taskId, room]);
    // ACP negotiates the account model after thread creation. Adopt it without resetting other fields.
    useEffect(() => {
        if (isl?.preset === 'dsh' && t?.options.model) {
            const model = t.options.model;
            O(prev => (prev.model ? prev : { ...prev, model }));
        }
    }, [tid, t?.options.model, isl?.preset]);
    useEffect(() => {
        if (follow.current) bottom.current?.scrollIntoView({ block: 'end' });
    }, [rows.length, tid, settings]);
    const act = async (f: () => Promise<any>) => {
        try {
            err('');
            await f();
        } catch (e) {
            err(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /, ''));
        }
    };
    const toggleProjectMenu = (menu: string) => setProjectMenu(m => (m === menu ? '' : menu));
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
    useEffect(() => {
        if (!workLink || workLink.thread !== tid || taskId || settings) return;
        const el = document.getElementById(workLink.anchor);
        if (!el) return;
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
                    if (drafts.read(draftKey)) drafts.move(draftKey, dest);
                }
                Q('');
                P(id);
                T('');
                S(false);
            }
        });
    const creating = useRef<{ key: string; result: Promise<string> } | null>(null);
    const start = async (key = isl?.id ?? island, dest = project, initialOptions?: Options) => {
        if (!dest) return;
        const provisional = 'new:' + dest.id + ':' + key;
        if (creating.current?.key === provisional) return creating.current.result;
        P(dest.id);
        I(key);
        Q('');
        T('');
        S(false);
        const result = api
            .create(dest.id, key, initialOptions)
            .then(id => {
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
    const changeDraft = (value: string) => {
        const key = keyRef.current;
        if (feedback) setFeedback(undefined);
        drafts.write(key, value);
    };
    const local = (action: 'options' | 'clear' | 'handoff') => {
        if (!isl || !s) return;
        if (action === 'handoff') {
            // A new conversation already has a thread before its first turn; there is nothing to hand off yet.
            const why =
                !t || !rows.length
                    ? 'slash.handoffNeedsThread'
                    : v.busy
                      ? 'thread.turnHasNotEnded'
                      : !canHandoff(t, false)
                        ? 'slash.handoffUnavailable'
                        : undefined;
            if (why) return setFeedback({ key: draftKey, message: tr(why), error: true });
            changeDraft('');
            void act(() => handoff(s, t!, id => N({ type: 'thread', id })));
            return;
        }
        changeDraft('');
        if (action === 'options') setExpandedOptions(prev => ({ ...prev, [isl.id]: true }));
        else
            setFeedback({
                key: draftKey,
                message: tr('slash.clearHint', { newThread: tr('chat.newThread') }),
            });
    };
    const submit = (value: string, keepDraft = false) =>
        act(async () => {
            if (!s || !isl || editing.current || !value.trim()) return;
            const action = slashAction(isl.provider, value, s.codexModes?.[isl.id]);
            if (action.kind === 'clear' || action.kind === 'options' || action.kind === 'handoff')
                return local(action.kind);
            if (
                action.kind === 'error' ||
                (v.busy && (action.kind === 'plan' || action.kind === 'compact'))
            ) {
                setFeedback({
                    key: draftKey,
                    message: action.kind === 'error' ? action.message : tr('thread.turnHasNotEnded'),
                    error: true,
                });
                return;
            }
            if (!project || (v.busy && isl.provider === 'acp')) return;
            const next = action.kind === 'plan' ? { ...opts, mode: 'plan' } : opts;
            editing.current = true;
            try {
                const pending = creating.current?.key === draftKey ? creating.current.result : undefined;
                if (
                    !v.busy &&
                    !(await permit(
                        s,
                        isl.id,
                        selectedEffort,
                        t?.role ?? (t?.assignment ? 'assignment' : 'chat'),
                    ))
                )
                    return;
                const id =
                    tid ||
                    (await (pending ??
                        start(
                            isl.id,
                            project,
                            s.settings.mode === 'island' || action.kind === 'plan' ? next : undefined,
                        )));
                if (id) {
                    if (v.busy && !v.auto) await api.steer(id, v.turn, value);
                    else await api.send(id, value, next);
                    if (action.kind === 'plan' && keyRef.current === id) O(next);
                    if (!keepDraft) drafts.remove(id, value);
                    follow.current = true;
                }
            } finally {
                editing.current = false;
            }
        });
    if (!frame || !s || !isl || !billing || !trees) return <main className="loading">{error}</main>;
    const { costs, money } = billing;
    const composer = { drafts, draftKey, submit };
    const modelList = s.models[isl.id] || [],
        selectedEffort = effectiveEffort(isl, modelList, opts.model, opts.effort);
    const changeIsland = (key: string) => {
        if (t && key !== t.island) {
            void act(() => start(key));
            return;
        }
        I(key);
    };
    const requestCard = (c: Card) => {
        const d = c.d;
        if (c.kind === 'input') {
            const i = s.inbox.find(
                i => i.thread === tid && i.turn === d.turn && i.request === d.id && i.kind === 'question',
            );
            return (
                <section
                    key={c.key}
                    id={'request-' + tid + '-' + c.key}
                    className={'approval ' + (i?.state === 'open' ? 'waiting' : 'settled')}
                >
                    {i?.state === 'open' ? (
                        <StatusBadge tone="wait" icon="ask" label={tr('chat.awaitingYourAnswer')} />
                    ) : (
                        <small>{tr('chat.questionHistory')}</small>
                    )}
                    {i?.state === 'open' ? (
                        <RequestForm i={i} s={s} act={act} />
                    ) : (
                        <>
                            {d.questions?.map((q: { question: string }) => (
                                <p key={q.question}>
                                    <b>{q.question}</b> ·{' '}
                                    {d.resolved?.answers?.[q.question] ||
                                        (d.resolved?.skipped
                                            ? tr('chat.skipped')
                                            : i?.state === 'expired'
                                              ? tr('chat.expired')
                                              : tr('chat.requestEnded'))}
                                </p>
                            ))}
                        </>
                    )}
                </section>
            );
        }
        if (c.kind === 'approval') {
            const active =
                !d.decision &&
                ((v.busy && d.turn === v.turn) ||
                    s.inbox.some(
                        i =>
                            i.thread === tid &&
                            i.turn === d.turn &&
                            i.request === d.id &&
                            i.kind === 'approval' &&
                            i.state === 'open',
                    ));
            // Claude in plan mode: the plan itself, with the two choices Claude Code offers.
            if (typeof d.plan === 'string')
                return (
                    <section
                        key={c.key}
                        id={'request-' + tid + '-' + c.key}
                        className={'approval plan-card ' + (active ? 'waiting' : 'settled')}
                        data-testid="claude-plan"
                    >
                        {active ? (
                            <div className="hint-head">
                                <StatusBadge tone="wait" label={tr('board.decide')} />
                                {tr('plan.from', { agent: isl.name })}
                            </div>
                        ) : (
                            <small>{tr('plan.from', { agent: isl.name })}</small>
                        )}
                        <div className="plan-body">
                            <MessageText text={d.plan} />
                        </div>
                        {active ? (
                            <div className="row">
                                <Tip text={tr('plan.acceptHint')}>
                                    <button
                                        className="primary"
                                        data-testid="plan-accept"
                                        onClick={() =>
                                            act(async () => {
                                                await api.decide(tid!, d.id, 'allow');
                                                // Later turns leave plan mode too, as Codex's plan card does.
                                                if (opts.permission === 'read')
                                                    O({ ...opts, permission: 'ask' });
                                            })
                                        }
                                    >
                                        {tr('plan.go')}
                                    </button>
                                </Tip>
                                <Tip text={tr('plan.keepHint')}>
                                    <button
                                        data-testid="plan-keep"
                                        onClick={() => act(() => api.decide(tid!, d.id, 'deny'))}
                                    >
                                        {tr('plan.keep')}
                                    </button>
                                </Tip>
                            </div>
                        ) : (
                            <small>
                                {d.decision === 'allow'
                                    ? tr('plan.accepted')
                                    : d.decision === 'deny'
                                      ? tr('plan.kept')
                                      : tr('chat.requestClosed')}
                            </small>
                        )}
                    </section>
                );
            return (
                <section
                    key={c.key}
                    id={'request-' + tid + '-' + c.key}
                    className={'approval ' + (active ? 'waiting' : 'settled')}
                >
                    {active ? (
                        <StatusBadge tone="wait" label={tr('chat.approvalRequired')} />
                    ) : (
                        <small>{tr('chat.approvalRequired')}</small>
                    )}
                    {(title =>
                        longCommand(title) ? (
                            <pre className="approval-command">{title}</pre>
                        ) : (
                            <b>{title}</b>
                        ))(localText(s.settings.language, d, 'title'))}
                    <p className={d.collabTarget ? 'collab-prompt' : undefined}>
                        {localText(s.settings.language, d, 'reason')}
                    </p>
                    <ChangesPreview value={d.preview} thread={tid!} />
                    {d.sharedModules === 'yes' && (
                        <small className="approval-note" data-testid="shared-modules">
                            {tr('approval.sharedModules')}
                        </small>
                    )}
                    {active ? (
                        <ApprovalButtons s={s} thread={tid} data={d} run={act} />
                    ) : (
                        <small>
                            {(
                                {
                                    allow: tr('chat.allowed'),
                                    session: tr('chat.allowedForThisThread'),
                                    deny: tr('chat.denied'),
                                } as Record<string, string>
                            )[String(d.decision)] || tr('chat.requestClosed')}
                        </small>
                    )}
                </section>
            );
        }
    };
    const launchMenu = (id: string, el: HTMLElement, x?: number, y?: number) => {
        const r = el.getBoundingClientRect();
        M({ id, el, x: x ?? r.left, y: y ?? r.bottom });
    };
    const actions = (id: string) => ({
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
    const threadButton = ({ thread: x, watch }: ThreadNode) => {
        const i = s.settings.islands.find(i => i.id === x.island),
            { label: activity } = watch;
        if (removalPending(s.state, x.id))
            return (
                <button
                    key={x.id}
                    className="thread pending-removal"
                    {...actions(x.id)}
                    onClick={e => launchMenu(x.id, e.currentTarget)}
                >
                    <span>
                        {threadTitle(s.settings.language, s.state, x)}
                        <small>{tr('polish.removalPending')}</small>
                    </span>
                </button>
            );
        if (x.task)
            return (
                <button {...actions(x.id)} onClick={() => openThread(x)}>
                    {threadTitle(s.settings.language, s.state, x)}
                    <small>
                        <StatusDot {...toneOfThread(watch)} /> {activity}
                    </small>
                    <small>{countLabel(s.work?.[x.id] ?? [])}</small>
                </button>
            );
        return (
            <button
                {...actions(x.id)}
                className={'thread ' + (x.id === tid && !settings ? 'selected' : '')}
                onClick={() => openThread(x)}
            >
                <b>{badge(i)}</b>
                <span>
                    {threadTitle(s.settings.language, s.state, x)}
                    <small>
                        <StatusDot {...toneOfThread(watch)} /> {i?.name} · {activity}
                    </small>
                    <small>{countLabel(s.work?.[x.id] ?? [])}</small>
                </span>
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
        );
    };
    const islandMode = s.settings.mode === 'island',
        board = taskId ? s.state.tasks.find(q => q.id === taskId) : undefined;
    const dsh = isl.preset === 'dsh',
        authHint = dsh ? 'dsh.auth' : 'modes.keyNeeded';
    const watch = t && threadWatch(s, t, now);
    const needsKey =
        (dsh || isl.preset === 'deepseek') && summary(rows).category === 'auth' && watch?.state === 'failed';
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
        const th = recent(id)[0];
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
    const optionsOpen = !!expandedOptions[isl.id];
    const defaultCap = isl.turnBudget?.[selectedEffort] ?? null,
        cap = opts.budget === undefined ? defaultCap : opts.budget;
    const modeName = (value: string, name: string) =>
        (
            ({
                default: tr('chat.defaultAgyPermissions'),
                'accept-edits': tr('chat.autoAcceptEdits'),
                plan: tr('chat.planFirst'),
            }) as Record<string, string>
        )[value] || name;
    const changedOptions =
        opts.model !== isl.model ||
        opts.effort !== isl.effort ||
        opts.permission !== 'ask' ||
        !!opts.mode ||
        cap !== defaultCap;
    const mode = accessMode(isl.provider, opts);
    const turbo = mode === 'turbo';
    const access = turbo
        ? tr('models.turbo')
        : isl.provider === 'acp'
          ? opts.mode
              ? modeName(
                    opts.mode,
                    s.acp?.[isl.id]?.modes?.find(m => m.value === opts.mode)?.name || opts.mode,
                )
              : tr('chat.useDefaultMode')
          : opts.mode === 'plan'
            ? tr('plan.mode')
            : tr(
                  { ask: 'chat.askEachTime', read: 'chat.readOnly', full: 'chat.fullAccess' }[
                      opts.permission
                  ],
              );
    const optionSummary = [
        tr('chat.model') +
            tr('punct.colon') +
            ((dsh && modelList.find(m => m.model === opts.model)?.name) ||
                opts.model ||
                tr('chat.defaultModel')),
        tr('stats.effort') + tr('punct.colon') + (effortLabel(selectedEffort) || tr('chat.defaultEffort')),
        tr(isl.provider === 'acp' ? 'chat.mode' : 'chat.permissions') + tr('punct.colon') + access,
        tr('chat.turnLimit') + tr('punct.colon') + (cap == null ? tr('chat.noLimit') : fmt(cap)),
    ].join('\n');
    const optionFields = (
        <>
            <ModelFields
                key={isl.id}
                s={s}
                island={isl}
                model={opts.model}
                effort={opts.effort}
                disabled={v.busy}
                onChange={(model, effort) =>
                    O({
                        ...opts,
                        model,
                        effort,
                        budget:
                            effort !== opts.effort && opts.budget === defaultCap ? undefined : opts.budget,
                    })
                }
            />
            {dsh ? (
                <TurboField
                    disabled={v.busy}
                    value={turbo ? 'turbo' : ''}
                    onChange={value =>
                        O({ ...opts, mode: undefined, permission: value === 'turbo' ? 'full' : 'ask' })
                    }
                />
            ) : isl.provider === 'acp' ? (
                <ModeField
                    disabled={v.busy}
                    value={turbo ? 'turbo' : opts.mode || ''}
                    modes={s.acp?.[isl.id]?.modes}
                    onChange={value =>
                        O({ ...opts, mode: undefined, ...modeOptions(value, s.acp?.[isl.id]?.modes) })
                    }
                />
            ) : (
                <select
                    aria-label={tr('chat.permissions')}
                    data-testid="permission"
                    disabled={v.busy}
                    value={opts.mode === 'plan' ? 'plan' : opts.permission}
                    onChange={e =>
                        O(
                            e.target.value === 'plan'
                                ? { ...opts, mode: 'plan' }
                                : {
                                      ...opts,
                                      mode: undefined,
                                      permission: e.target.value as Options['permission'],
                                  },
                        )
                    }
                >
                    <option value="ask">{tr('chat.askEachTime')}</option>
                    <option value="read">{tr('chat.readOnly')}</option>
                    <option value="full">{tr('chat.fullAccess')}</option>
                    {isl.provider === 'codex' &&
                        (s.codexModes?.[isl.id]?.includes('plan') || opts.mode === 'plan') && (
                            <option value="plan" title={tr('plan.hint')}>
                                {tr('plan.mode')}
                            </option>
                        )}
                </select>
            )}
            <Cap value={cap} change={budget => O({ ...opts, budget })} />
        </>
    );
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
    const L = ledger(rows),
        commands = commandsFor(s, isl),
        context = contextHint(L.context, v.busy, dismissed),
        usageTotal = keys.reduce((a, k) => a + (L.total[k] || 0), 0),
        usd = money.cli;
    const items = t ? panelWork(s, t) : [],
        runningItems = items.filter(w => w.status === 'running');
    const openWork = (id?: string) => {
        setFilesOpen(false);
        setWorkOpen(true);
        if (id) pick(id);
    };
    const modelName = (dsh && modelList.find(m => m.model === opts.model)?.name) || opts.model || '';
    const hints = [
        isAgy(isl) && tr('chat.antigravityReportsUsageOnlyAtTheEnd'),
        isl.provider === 'codex' && tr('chat.codexReportsUsageAfterToolsFinishApproval'),
    ].filter(Boolean) as string[];
    const liveAnim: Anim = t && v.busy ? pose(s, t, now, firstSeen.current.get(t.island) ?? 0).anim : 'idle';
    // Codex Plan mode: back to the chosen access, and the plan is carried out.
    const implement = () =>
        act(async () => {
            if (
                !s ||
                !t ||
                v.busy ||
                !(await permit(s, isl.id, selectedEffort, t.role ?? (t.assignment ? 'assignment' : 'chat')))
            )
                return;
            const next = { ...opts, mode: undefined };
            O(next);
            await api.send(t.id, tr('plan.goPrompt'), next);
            follow.current = true;
        });
    const resume = () =>
        act(async () => {
            if (
                !s ||
                !t ||
                v.busy ||
                !(await permit(s, isl.id, selectedEffort, t.role ?? (t.assignment ? 'assignment' : 'chat')))
            )
                return;
            await api.send(t.id, tr('thread.resumeTheOriginalTaskWhereItStopped'), opts);
            follow.current = true;
        });
    // A finished assignment says so above the box: a new message starts a new turn there.
    const workDone = (() => {
        const task = t?.assignment ? s.state.tasks.find(x => x.id === t.task) : undefined,
            a = task?.assignments.find(x => x.id === t!.assignment);
        return !!task && !!a && !v.busy && current(a)?.thread === t!.id && status(task, a) === 'done';
    })();
    const usageChip = t && (
        <Popover
            testid="usage-chip"
            title={tr('chat.usageTitle')}
            label={
                <>
                    {usageTotal ? tokens(usageTotal, compact(activeLang(), usageTotal)) : tr('chat.usage')}
                    {usd != null && ' · ' + usdAmount(usd, true, value => 'US$' + value)}
                </>
            }
        >
            <section className="meter">
                <div className="meterHead">
                    <b>{tr('chat.usageHistory')}</b>
                    <span>
                        {fmt(rateAt(v.output, now))} {tr('chat.outputTokensMin')}
                    </span>
                </div>
                <div className="grid">
                    <strong>Token</strong>
                    {labels().map(k => (
                        <strong key={k}>{k}</strong>
                    ))}
                    {[tr('chat.thisTurn'), tr('chat.threadTotal')].map((k, j) => (
                        <React.Fragment key={k}>
                            <label>{k}</label>
                            {keys.map(n => (
                                <span key={n}>
                                    {(j ? L.total[n] == null : v.current.unreported || L.live[n] == null)
                                        ? '—'
                                        : (!j && v.current.estimated ? '≈' : '') +
                                          fmt((j ? L.total : v.current)[n])}
                                </span>
                            ))}
                        </React.Fragment>
                    ))}
                </div>
                {money.cli != null && <small>{costText(money)}</small>}
                {v.unreportedTurns > 0 && (
                    <small> {countText('count.threadExcluded', v.unreportedTurns)}</small>
                )}
                {L.ctx && <small>{L.ctx}</small>}
                <details className="rules">
                    <summary>
                        {isl.provider === 'acp'
                            ? tr('chat.noRuleFilesReportedByThisIsland')
                            : countText('count.ruleFiles', v.sources.length)}
                    </summary>
                    {v.sources.join('\n') || tr('chat.noRecordedRuleFiles')}
                </details>
                {hints.map(h => (
                    <small key={h}>{h}</small>
                ))}
            </section>
        </Popover>
    );
    const workChip = t && items.length > 0 && (
        <button
            className="chip work-chip"
            data-testid="work-chip"
            aria-expanded={workOpen}
            onClick={() => {
                setFilesOpen(false);
                setWorkOpen(!workOpen);
            }}
        >
            {runningItems.length > 0 && <StatusDot tone="busy" />}
            {runningItems.length
                ? tr('work.overview', { n: runningItems.length })
                : tr('work.all', { n: items.length })}
        </button>
    );
    // 24b: run the project's verification command now. Without one, the button opens Settings › Projects.
    const verifyButton = t && project && (
        <button
            className="chip"
            data-testid="verify-run"
            disabled={verifying}
            title={
                project.verify
                    ? tr('verify.runTitle', { command: project.verify.command })
                    : tr('verify.setUp')
            }
            onClick={() => {
                if (!project.verify) {
                    S('projects');
                    return;
                }
                void act(() => api.verify(t.id));
            }}
        >
            {verifying ? tr('verify.runningShort') : tr('verify.run')}
        </button>
    );
    const filesButton = t && project && (
        <button
            className="chip"
            data-testid="files-open"
            aria-expanded={filesOpen}
            title={tr('files.openTitle')}
            onClick={() => {
                setWorkOpen(false);
                setFilesTarget(undefined);
                if (islandMode && !filesOpen) setFilesFull(true);
                setFilesOpen(!filesOpen);
            }}
        >
            {tr('files.open')}
        </button>
    );
    const openCount = s.inbox.filter(i => i.state === 'open').length;
    const attentionCount = (
        <Count n={openCount} tone={inboxTone(s.inbox)} label={tr('tray.inbox', { n: openCount })} />
    );
    const pill = (
        <div className="focus-pill" data-testid="focus-pill">
            <ModeTag mode="focus" />
            {t && <StatusChip s={s} t={t} now={now} />}
            {openCount > 0 && (
                <button
                    className="chip"
                    onClick={() => {
                        setFocus(false);
                        F('');
                        N({ type: 'inbox' });
                    }}
                >
                    {tr('inbox.needsAttention')} {attentionCount}
                </button>
            )}
            {workChip}
            {usageChip}
            <button className="chip" title="Ctrl+Shift+F" onClick={() => setFocus(false)}>
                {tr('chat.exitFocus')}
            </button>
        </div>
    );
    const agy = agyWarning(isl, s.acp?.[isl.id]?.version);
    // Task conversations: jump between the assignments and the coordinator without going back to the board.
    const ownTask = t?.task ? s.state.tasks.find(q => q.id === t.task) : undefined,
        before = t ? earlier(s.state, t.id) : [],
        parent =
            t?.delegatedFrom &&
            s.state.threads.find(
                x => x.id === t.delegatedFrom!.thread && !x.archivedAt && !removalPending(s.state, x.id),
            );
    const peers = ownTask
        ? [
              ...ownTask.assignments.flatMap(a => {
                  const r = current(a);
                  return r ? [{ key: a.key, id: r.thread, label: a.key, title: a.key + ' ' + a.title }] : [];
              }),
              ...(ownTask.coordinator?.thread
                  ? [
                        {
                            key: 'coordinator',
                            id: ownTask.coordinator.thread,
                            label: tr('board.coordinatorShort'),
                            title: tr('inbox.coordinator'),
                        },
                    ]
                  : []),
          ]
        : [];
    const notices = [
        mode && !(turbo && islandMode && !focusOn) && <ModeTag key="mode" mode={mode} />,
        t?.allowCommands && <WorkerCommandStatus key="worker-grant" thread={t} run={act} />,
        parent && t && (
            <button
                key="parent"
                className="back-to-parent"
                data-testid="back-to-parent"
                onClick={() => {
                    const id = islandMode ? parent.id : (head(s.state, parent.id)?.id ?? parent.id);
                    setFilesOpen(false);
                    setWorkOpen(false);
                    linkWork({ thread: id, anchor: anchor(parent.id, t.id) });
                    N({ type: 'thread', id });
                }}
            >
                {tr('collab.back', { title: threadTitle(s.settings.language, s.state, parent) })}
            </button>
        ),
        ownTask && (
            <button key="task" onClick={() => N({ type: 'task', id: ownTask.id })}>
                {tr('chat.backToTaskBoard')}
            </button>
        ),
        peers.length > 1 && (
            <span
                key="peers"
                className="peer-switch"
                role="group"
                aria-label={tr('board.switchAssignment')}
                data-testid="peer-switch"
            >
                {peers.map(x => {
                    const waiting = s.inbox.some(
                        i =>
                            i.state === 'open' &&
                            i.thread === x.id &&
                            (i.kind === 'approval' || i.kind === 'question'),
                    );
                    return (
                        <button
                            key={x.key}
                            aria-pressed={x.id === t!.id}
                            title={x.title}
                            aria-label={waiting ? x.label + ' · ' + tr('inbox.needsAttention') : undefined}
                            onClick={() => N({ type: 'thread', id: x.id })}
                        >
                            {x.label}
                            {waiting && <StatusDot tone="wait" />}
                        </button>
                    );
                })}
            </span>
        ),
        t?.relayTo && (
            <button key="relay" onClick={() => N({ type: 'thread', id: t.relayTo! })}>
                {tr('chat.relayDestination', {
                    island:
                        s.settings.islands.find(
                            i => i.id === s.state.threads.find(x => x.id === t.relayTo)?.island,
                        )?.name ?? '',
                })}{' '}
                <span aria-hidden="true">→</span>
            </button>
        ),
        t && !t.relayTo && watch?.state === 'limit' && (
            <Pause key={'pause' + t.id} s={s} t={t} act={act} go={id => N({ type: 'thread', id })} />
        ),
        agy && <span key="agy">{agy}</span>,
    ].filter(Boolean);
    const findWork = (cards: Card[], id: string): Card | undefined => {
        for (const c of cards) {
            if (c.kind === 'work' && c.d.id === id) return c;
            const inner = c.children && findWork(c.children, id);
            if (inner) return inner;
        }
    };
    const requestOpen = (k: Card) => {
        const d = k.d;
        if (k.kind === 'input')
            return s.inbox.some(
                i =>
                    i.thread === tid &&
                    i.turn === d.turn &&
                    i.request === d.id &&
                    i.kind === 'question' &&
                    i.state === 'open',
            );
        return (
            !d.decision &&
            ((v.busy && d.turn === v.turn) ||
                s.inbox.some(
                    i =>
                        i.thread === tid &&
                        i.turn === d.turn &&
                        i.request === d.id &&
                        i.kind === 'approval' &&
                        i.state === 'open',
                ))
        );
    };
    const childCard = (k: Card, c: Card) =>
        k.kind === 'approval' || k.kind === 'input' ? (
            requestCard(k)
        ) : k.kind === 'tool' ? (
            <ToolCard
                key={k.key}
                title={c.d.type === 'subagent' && k.d.id === c.d.origin ? tr('work.call') : undefined}
                card={k}
                lang={s.settings.language}
                thread={tid}
            />
        ) : (
            <p className="child-message" key={k.key}>
                {k.d.text}
            </p>
        );
    const workDetail = (id: string) => {
        const c = findWork(v.cards, id);
        return c?.children?.filter(k => k.kind !== 'work').map(k => childCard(k, c));
    };
    // Open requests stay in the conversation; the rest of a subagent's steps live in the work panel.
    const workCard = (c: Card): React.ReactNode => {
        const kids = c.children ?? [];
        return (
            <WorkRow
                key={c.key}
                w={c.d as WorkItem}
                s={s}
                thread={t!}
                now={now}
                provider={isl.provider}
                open={openWork}
                openWorker={x => N({ type: 'thread', id: x.id })}
            >
                {kids
                    .filter(k => (k.kind === 'approval' || k.kind === 'input') && requestOpen(k))
                    .map(requestCard)}
                {kids.some(k => k.kind === 'work') && (
                    <div className="work-nest">{kids.filter(k => k.kind === 'work').map(workCard)}</div>
                )}
            </WorkRow>
        );
    };
    const chat = () => (
        <>
            {focusOn ? null : islandMode ? (
                <>
                    <RecentPicker
                        turbo={turbo}
                        s={s}
                        current={tid}
                        island={isl.id}
                        last={stored('recent:' + isl.id) ?? ''}
                        select={chooseChat}
                        workbench={() => switchMode('agent')}
                        chips={
                            t && (
                                <>
                                    <StatusChip s={s} t={t} now={now} />
                                    {workChip}
                                    {usageChip}
                                    {verifyButton}
                                    {filesButton}
                                    <button
                                        className="chip"
                                        title="Ctrl+Shift+F"
                                        onClick={() => setFocus(true)}
                                    >
                                        {tr('chat.focus')}
                                    </button>
                                </>
                            )
                        }
                    />
                </>
            ) : (
                <header className="chat-head">
                    <div className="chat-row heading">
                        {!sidebar && (
                            <button
                                className="subtle"
                                aria-label={tr('chat.showSidebar')}
                                title={tr('chat.showSidebar') + ' (Ctrl+B)'}
                                data-testid="sidebar-show"
                                onClick={() => setSidebar(true)}
                            >
                                ☰
                            </button>
                        )}
                        <div className="chat-title">
                            {t && rename === t.id ? (
                                <form
                                    onSubmit={e => {
                                        e.preventDefault();
                                        const title = String(new FormData(e.currentTarget).get('title'));
                                        void act(async () => {
                                            await api.rename(t.id, title);
                                            R('');
                                        });
                                    }}
                                >
                                    <input
                                        autoFocus
                                        name="title"
                                        aria-label={tr('chat.threadName')}
                                        maxLength={100}
                                        defaultValue={threadTitle(s.settings.language, s.state, t)}
                                    />
                                    <button>{tr('chat.save')}</button>
                                </form>
                            ) : (
                                <h1 title={t ? threadTitle(s.settings.language, s.state, t) : undefined}>
                                    {t
                                        ? threadTitle(s.settings.language, s.state, t)
                                        : tr('chat.conversationWorkspace')}
                                    {t && (
                                        <button
                                            className="subtle"
                                            aria-label={tr('chat.rename')}
                                            onClick={() => R(t.id)}
                                        >
                                            ✎
                                        </button>
                                    )}
                                </h1>
                            )}
                            {project && (
                                <span className="path" title={project.path}>
                                    {badge(isl)} {isl.name}
                                    {modelName && tr('punct.dot') + modelName}
                                    {tr('punct.dot')}
                                    {project.name}
                                </span>
                            )}
                        </div>
                        <div className="heading-actions">
                            {t && <StatusChip s={s} t={t} now={now} />}
                            {workChip}
                            {usageChip}
                            {verifyButton}
                            {filesButton}
                            {t && (
                                <button title="Ctrl+Shift+F" onClick={() => setFocus(true)}>
                                    {tr('chat.focus')}
                                </button>
                            )}
                            {project && (
                                <button onClick={() => act(() => start(isl.id))}>
                                    {tr('chat.newThread')}
                                </button>
                            )}
                            {t && (
                                <button
                                    aria-haspopup="menu"
                                    aria-label={tr('polish.menu')}
                                    onClick={e => launchMenu(t.id, e.currentTarget)}
                                >
                                    ⋯
                                </button>
                            )}
                        </div>
                    </div>
                    {notices.length > 0 && <div className="chat-notices">{notices}</div>}
                </header>
            )}
            {(focusOn || islandMode) && notices.length > 0 && <div className="chat-notices">{notices}</div>}
            <div
                className={
                    'chat-body' +
                    ((workOpen || filesOpen) && t ? ' with-panel' : '') +
                    (filesOpen && filesFull && !workOpen && t ? ' files-full' : '')
                }
            >
                <div className="chat-main">
                    {focusOn && pill}
                    <section
                        className="conversation"
                        onScroll={e => {
                            const a = e.currentTarget;
                            follow.current = a.scrollHeight - a.clientHeight - a.scrollTop < 90;
                        }}
                    >
                        {before.map((x, n) => (
                            <React.Fragment key={x.id}>
                                <RelaySegment
                                    s={s}
                                    t={x}
                                    first={n === 0}
                                    worker={w => (
                                        <WorkCard
                                            w={w}
                                            s={s}
                                            thread={x.id}
                                            now={now}
                                            provider={
                                                s.settings.islands.find(i => i.id === x.island)?.provider ??
                                                isl.provider
                                            }
                                            openWorker={child => N({ type: 'thread', id: child.id })}
                                        />
                                    )}
                                    tool={(c, thread) => (
                                        <ToolCard card={c} lang={s.settings.language} thread={thread} />
                                    )}
                                />
                                <Tear s={s} from={x} to={before[n + 1] ?? t!} />
                            </React.Fragment>
                        ))}
                        {!v.cards.length && !before.length ? (
                            <div className="empty">
                                <Mark large />
                                <small className="eyebrow">{tr('chat.cooplandThreadHarbor')}</small>
                                <h2>
                                    {project ? tr('chat.startYourFirstTurn') : tr('chat.startWithAProject')}
                                </h2>
                                <p>
                                    {islandMode
                                        ? tr(project ? 'modes.sayHello' : 'modes.folder')
                                        : project
                                          ? tr('chat.chooseAnIslandAndEnterAMessage')
                                          : tr('polish.empty')}
                                </p>
                                {!project && !islandMode && (
                                    <button className="primary" onClick={add}>
                                        {tr('polish.addProject')}
                                    </button>
                                )}
                            </div>
                        ) : (
                            v.cards.map(c => {
                                const d = c.d;
                                if (c.kind === 'compaction') return <CompactionLine key={c.key} data={d} />;
                                if (c.kind === 'turbo')
                                    return (
                                        <details className="tool turbo-record" key={c.key}>
                                            <summary>
                                                {tr(
                                                    d.by === 'worker'
                                                        ? 'allow.workerAuto'
                                                        : d.by === 'assignment'
                                                          ? 'allow.auto'
                                                          : 'models.auto',
                                                    {
                                                        title: localText(s.settings.language, d, 'title'),
                                                    },
                                                )}
                                            </summary>
                                            <pre>{d.params || d.detail}</pre>
                                        </details>
                                    );
                                if (c.kind === 'plan') {
                                    const ready = !v.busy && d.turn === v.turn && opts.mode === 'plan';
                                    return (
                                        <section
                                            key={c.key}
                                            className={'approval plan-card' + (ready ? ' waiting' : '')}
                                            data-testid="plan-card"
                                        >
                                            {ready ? (
                                                <div className="hint-head">
                                                    <StatusBadge tone="wait" label={tr('board.decide')} />
                                                    {tr('plan.title')}
                                                </div>
                                            ) : (
                                                <small>{tr('plan.title')}</small>
                                            )}
                                            <MessageText text={d.text || ''} />
                                            {ready && (
                                                <div className="row">
                                                    <Tip text={tr('plan.goHint')}>
                                                        <button
                                                            className="primary"
                                                            data-testid="plan-go"
                                                            onClick={implement}
                                                        >
                                                            {tr('plan.go')}
                                                        </button>
                                                    </Tip>
                                                </div>
                                            )}
                                        </section>
                                    );
                                }
                                if (c.kind === 'verify')
                                    return (
                                        <VerifyRow
                                            key={c.key}
                                            d={d as Verification}
                                            live={!!s.verifying?.includes(d.id)}
                                        />
                                    );
                                if (c.kind === 'work') return workCard(c);
                                if (c.kind === 'auto')
                                    return (
                                        <div className="auto-divider" key={c.key}>
                                            {tr('work.auto')}
                                        </div>
                                    );
                                if (c.kind === 'message') {
                                    if (d.auto === 'relay' && before.length) return null;
                                    const agent = d.role !== 'user';
                                    return (
                                        <article
                                            key={c.key}
                                            data-turn={c.key.split(':')[0]}
                                            className={'bubble ' + d.role + (agent ? ' agent' : '')}
                                        >
                                            {agent &&
                                                (avatarKeys.has(c.key) ? (
                                                    <TurnAvatar
                                                        character={figures?.(c.key.split(':')[0])}
                                                        anim={c.key === lastAgent ? liveAnim : 'idle'}
                                                        label={isl.name}
                                                    />
                                                ) : (
                                                    <span className="avatar-gap" aria-hidden="true" />
                                                ))}
                                            <div className="bubble-body">
                                                <small>
                                                    {d.steer
                                                        ? tr('work.steer') +
                                                          (d.state === 'failed'
                                                              ? ' · ' + tr('work.failed')
                                                              : '')
                                                        : d.auto === 'resume' || d.auto === 'worker'
                                                          ? tr('chat.sentAutomaticallyByCoopland')
                                                          : d.auto === 'relay'
                                                            ? tr('chat.relayHandoff')
                                                            : d.role === 'user'
                                                              ? tr('chat.you')
                                                              : isl.name}
                                                </small>
                                                <MessageText text={d.text || ''} />
                                                {d.role === 'user' && (
                                                    <ReceiptLabel value={receipts.get(c.key.split(':')[0])} />
                                                )}
                                            </div>
                                        </article>
                                    );
                                }
                                if (c.kind === 'tool')
                                    return (
                                        <TurnTool
                                            key={c.key}
                                            card={c}
                                            lang={s.settings.language}
                                            thread={tid!}
                                        />
                                    );
                                if (c.kind === 'notice')
                                    return d.code === 'cli.fallbackModel' ? (
                                        <Hint
                                            tone="soft"
                                            key={c.key}
                                            className="cli-notice"
                                            role="note"
                                            data-testid="cli-notice"
                                        >
                                            {tr('cli.fallbackModel', { model: d.model || '?' })}
                                        </Hint>
                                    ) : null;
                                if (c.kind === 'input' || c.kind === 'approval') return requestCard(c);
                                if (c.kind === 'error' && dsh && d.category === 'auth') return null; // The corresponding turn receipt carries the actionable hint.
                                if (c.kind === 'error' && isl.preset === 'deepseek' && d.category === 'auth')
                                    return (
                                        <div key={c.key} className="receipt">
                                            {tr('modes.keyNeeded')} ·{' '}
                                            <button onClick={() => act(() => api.revealEndpoint(isl.id))}>
                                                {tr('agents.showFile')}
                                            </button>
                                        </div>
                                    );
                                if (c.kind === 'error')
                                    return (
                                        <HintBox key={c.key} className="alert" tone="error">
                                            <div>
                                                {tr('chat.error')}
                                                {tr(categories[d.category] ?? categories.other)} ·{' '}
                                                {localText(s.settings.language, d, 'message')}
                                                {d.resume && t && !t.role && !t.relayTo && !v.busy && (
                                                    <button
                                                        onClick={() =>
                                                            act(() =>
                                                                handoff(s, t, id =>
                                                                    N({ type: 'thread', id }),
                                                                ),
                                                            )
                                                        }
                                                    >
                                                        {tr('chat.openANewThreadWithTheHandoff')}
                                                    </button>
                                                )}
                                            </div>
                                        </HintBox>
                                    );
                                if (dsh && d.reasonMsg?.code === 'dsh.auth')
                                    return (
                                        <div key={c.key} className="receipt">
                                            {tr('dsh.auth')} · <DshWeb />
                                        </div>
                                    );
                                const cost = costs.get(c.key.slice(4));
                                return (
                                    <React.Fragment key={c.key}>
                                        <div className="receipt">
                                            {(isl.preset === 'deepseek' &&
                                            d.reasonMsg?.code === 'agents.checkKey'
                                                ? tr('modes.keyNeeded')
                                                : d.reason === 'budget'
                                                  ? budgetLabel(d.budget)
                                                  : localText(s.settings.language, d, 'reason')) ||
                                                (
                                                    {
                                                        completed: tr('chat.done'),
                                                        interrupted: tr('inbox.stopped'),
                                                        failed: tr('chat.error380'),
                                                        limit: tr('chat.errorQuota'),
                                                    } as Record<string, string>
                                                )[d.status]}
                                            {d.status === 'interrupted' &&
                                                c.key === lastEnd &&
                                                !v.busy &&
                                                t &&
                                                !t.relayTo && (
                                                    <>
                                                        {' '}
                                                        ·{' '}
                                                        <button
                                                            className="receipt-action"
                                                            data-testid="turn-continue"
                                                            onClick={resume}
                                                        >
                                                            {tr('inbox.continue')}
                                                        </button>
                                                    </>
                                                )}{' '}
                                            ·{' '}
                                            {d.usage.unreported && !d.usage.estimatedInput && cost ? (
                                                cost
                                            ) : (
                                                <>
                                                    <ReceiptUsage usage={d.usage} />
                                                    {cost && ' · ' + cost}
                                                </>
                                            )}
                                        </div>
                                        {!islandMode && changes && (
                                            <TurnChanges api={api.checkpoints} {...changes(c.key.slice(4))} />
                                        )}
                                    </React.Fragment>
                                );
                            })
                        )}
                        <div ref={bottom} />
                    </section>
                    {(project || islandMode) && (
                        <footer>
                            {!project && (
                                <button className="folder-choice" onClick={add}>
                                    {tr('modes.folder')}
                                </button>
                            )}
                            {t && context.suggest && context.percent != null && (
                                <ContextAdvice
                                    thread={t}
                                    percent={context.percent}
                                    commands={commands.pending && isl.provider === 'acp' ? [] : commands.own}
                                    compact={() => void submit('/compact', true)}
                                    handoff={() =>
                                        void act(() => handoff(s, t, id => N({ type: 'thread', id })))
                                    }
                                    dismiss={() => {
                                        const { boundary } = L.context;
                                        setDismissals(prev => ({ ...prev, [tid]: boundary }));
                                        try {
                                            localStorage.setItem(
                                                'context-dismissed:' + tid,
                                                String(boundary),
                                            );
                                        } catch {}
                                    }}
                                />
                            )}
                            <div className="compose">
                                {(turbo || mode === 'full') && (
                                    <Hint
                                        className="turbo-warning"
                                        icon={turbo ? 'bolt' : 'unlock'}
                                        role="status"
                                    >
                                        {tr(turbo ? 'models.warning' : 'chat.fullAccessWarning')}
                                    </Hint>
                                )}
                                {workDone && (
                                    <Hint
                                        tone="soft"
                                        className="compose-note"
                                        role="note"
                                        data-testid="assignment-done-note"
                                    >
                                        {tr('chat.assignmentAlreadyDone')}
                                    </Hint>
                                )}
                                <div className="status">
                                    <StatusDot
                                        {...(needsKey
                                            ? { tone: 'wait' as const }
                                            : toneOfThread(watch ?? { state: 'idle' }))}
                                    />
                                    {mode && <ModeTag mode={mode} />}
                                    <span className="status-text">
                                        {needsKey
                                            ? tr(authHint)
                                            : watch &&
                                                (t?.relayTo ||
                                                    v.busy ||
                                                    watch.state === 'limit' ||
                                                    watch.state === 'done' ||
                                                    v.cards.at(-1)?.d.reason === 'budget')
                                              ? watch.label
                                              : v.activity}
                                    </span>
                                    {isl && <CliNewer s={s} island={isl} />}
                                    {islandMode && dsh && t && <small>{L.ctx}</small>}
                                    {context.percent != null && (
                                        <span className="context-used" data-testid="context-used">
                                            {tr('compact.used', { pct: percentage(context.percent) })}
                                        </span>
                                    )}
                                </div>
                                <DraftInput
                                    {...composer}
                                    change={changeDraft}
                                    commands={commands}
                                    local={local}
                                    feedback={feedback?.key === draftKey ? feedback : undefined}
                                />
                                <div className="controls">
                                    <Collaborate s={s.settings} source={isl.id} insert={changeDraft} />
                                    {!islandMode && (
                                        <select
                                            aria-label={tr('chat.island')}
                                            value={isl.id}
                                            onChange={e => changeIsland(e.target.value)}
                                        >
                                            {s.settings.islands.map(i => (
                                                <option key={i.id} value={i.id}>
                                                    {i.name}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                    <Tip text={optionSummary}>
                                        <button
                                            className="chip options-toggle"
                                            aria-label={tr('modes.options')}
                                            aria-expanded={optionsOpen}
                                            aria-controls="chat-options"
                                            onClick={() =>
                                                setExpandedOptions(prev => ({
                                                    ...prev,
                                                    [isl.id]: !prev[isl.id],
                                                }))
                                            }
                                        >
                                            <span className="options-name">{tr('modes.options')}</span>
                                            <span className="options-summary">
                                                {[
                                                    modelName || tr('chat.defaultModel'),
                                                    effortLabel(selectedEffort) || tr('chat.defaultEffort'),
                                                    access,
                                                ].join(' · ')}
                                            </span>
                                            {!optionsOpen && changedOptions && (
                                                <span className="option-dot" aria-hidden="true" />
                                            )}
                                        </button>
                                    </Tip>
                                    <SendHint
                                        frame={frame}
                                        island={isl.id}
                                        effort={selectedEffort}
                                        kind={t?.role ?? (t?.assignment ? 'assignment' : 'chat')}
                                        hints={hints}
                                    />
                                    <Meter used={officialTokens(L.turns.get(v.turn) ?? {})} cap={cap} />
                                    {v.busy &&
                                        (isl.provider === 'acp' ? (
                                            <Tip text={tr('work.noSteer')}>
                                                <span className="no-steer" tabIndex={0}>
                                                    <SendButton {...composer} disabled>
                                                        {tr(v.auto ? 'work.queued' : 'work.steer')}
                                                    </SendButton>
                                                </span>
                                            </Tip>
                                        ) : (
                                            <SendButton {...composer} disabled={false}>
                                                {tr(v.auto ? 'work.queued' : 'work.steer')}
                                            </SendButton>
                                        ))}
                                    {v.busy ? (
                                        <button className="stop" onClick={() => act(() => api.stop(tid))}>
                                            {tr('chat.stop')}
                                        </button>
                                    ) : (
                                        <SendButton {...composer} disabled={!project}>
                                            {tr('chat.send')}
                                        </SendButton>
                                    )}
                                </div>
                                <div
                                    id="chat-options"
                                    hidden={!optionsOpen}
                                    className="controls option-fields"
                                >
                                    {optionsOpen && (
                                        <>
                                            {optionFields}
                                            {isAgy(isl) && (
                                                <small>
                                                    {tr('chat.antigravityUsesItsOwnPermissionsFileEdits')}
                                                </small>
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>
                        </footer>
                    )}
                </div>
                {workOpen && t && (
                    <WorkPanel
                        s={s}
                        thread={t}
                        provider={isl.provider}
                        now={now}
                        selected={picked}
                        select={pick}
                        close={() => setWorkOpen(false)}
                        detail={workDetail}
                        openThread={x => N({ type: 'thread', id: x.id })}
                    />
                )}
                {filesOpen && !workOpen && t && (
                    <FilesPanel
                        key={t.id}
                        s={s}
                        thread={t}
                        target={filesTarget?.thread === t.id ? filesTarget : undefined}
                        close={() => setFilesOpen(false)}
                        full={filesFull}
                        setFull={setFilesFull}
                    />
                )}
            </div>
        </>
    );
    const inbox = <InboxPage pendingOnly s={s} act={act} go={N} focus={focus} now={now} />;
    const islandWindows = islandMode ? s.quota?.[isl.id]?.windows.filter(w => !w.inactive) : undefined;
    const arch = (
        <CardThreads.Provider value={s.state}>
            <IslandsPage enter={visit} s={s} go={N} watch={api.watch} firstSeen={firstSeen.current} />
        </CardThreads.Provider>
    );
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
    return (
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
                            <button onClick={() => showScan(true)}>{tr('modes.scan')}</button>
                            <button
                                onClick={() => {
                                    F('');
                                    visit('dock');
                                }}
                            >
                                {tr('inbox.needsAttention')} {attentionCount}
                            </button>
                            <button
                                data-testid="open-life"
                                aria-pressed={!settings && taskId === 'life'}
                                onClick={() => {
                                    S(false);
                                    Q('life');
                                }}
                            >
                                {tr('life.title')}
                            </button>
                            <button
                                onClick={() => {
                                    S(false);
                                    Q('quota');
                                }}
                            >
                                {tr('kind.quota')} ·{' '}
                                {islandWindows?.some(w => quotaLevel(w.usedPct) === 95) && (
                                    <StatusBadge
                                        tone="wait"
                                        small
                                        label=""
                                        role="img"
                                        aria-label={tr('inbox.needsAttention')}
                                        title=""
                                    />
                                )}
                                {islandWindows?.map(w => percentage(w.usedPct)).join(' / ') || '—'}
                            </button>
                            <button className="prefs" onClick={() => S(!settings)}>
                                {tr('chat.islandSettings')}
                            </button>
                        </div>
                    </div>
                ) : (
                    <aside>
                        <div className="brand">
                            <Mark />
                            <div>
                                <strong>{tr('provider.coopland')}</strong>
                                <small>COOPLAND</small>
                            </div>
                            <button
                                className="subtle sidebar-hide"
                                aria-label={tr('chat.hideSidebar')}
                                title={tr('chat.hideSidebar') + ' (Ctrl+B)'}
                                onClick={() => setSidebar(false)}
                            >
                                «
                            </button>
                        </div>
                        {modes}
                        <button
                            className="inboxlink"
                            onClick={() => {
                                S(false);
                                T('');
                                Q('inbox');
                                F('');
                            }}
                        >
                            {tr('inbox.needsAttention')} {attentionCount}
                        </button>
                        <WorkOverview s={s} now={now} open={openThread} />
                        <div className="cap">
                            {tr('chat.workspace')} <span>{tr('chat.local')}</span>
                        </div>
                        <button className="addProject" onClick={add}>
                            {tr('chat.addProject')}
                        </button>
                        <nav>
                            {s.state.projects.map(p => {
                                const tree = folded[p.id] ? [] : trees(p.id, now);
                                const archived = s.state.threads.filter(
                                    x =>
                                        x.project === p.id &&
                                        x.archivedAt &&
                                        !removalPending(s.state, x.id) &&
                                        !superseded(s.state, x),
                                );
                                return (
                                    <div key={p.id}>
                                        <div className="project-row">
                                            <button
                                                className="fold"
                                                aria-expanded={!folded[p.id]}
                                                aria-label={tr(
                                                    folded[p.id] ? 'polish.expand' : 'polish.collapse',
                                                )}
                                                onClick={() =>
                                                    fold(prev => ({ ...prev, [p.id]: !prev[p.id] }))
                                                }
                                            >
                                                {folded[p.id] ? '▸' : '▾'}
                                            </button>
                                            <button
                                                className="project"
                                                onClick={() => {
                                                    Q('');
                                                    P(p.id);
                                                    T('');
                                                    S(false);
                                                }}
                                            >
                                                {tr('project.icon')}
                                                {p.name}
                                            </button>
                                            <button
                                                className="row-act"
                                                aria-label={tr('chat.projectAdd', { name: p.name })}
                                                title={tr('chat.projectAdd', { name: p.name })}
                                                data-testid="sidebar-add"
                                                aria-haspopup="menu"
                                                aria-expanded={projectMenu === p.id + ':add'}
                                                onClick={() => toggleProjectMenu(p.id + ':add')}
                                            >
                                                +
                                            </button>
                                            <button
                                                className="row-act row-more"
                                                aria-label={tr('chat.projectMore', { name: p.name })}
                                                title={tr('chat.projectMore', { name: p.name })}
                                                aria-haspopup="menu"
                                                aria-expanded={projectMenu === p.id + ':more'}
                                                onClick={() => toggleProjectMenu(p.id + ':more')}
                                            >
                                                ⋯
                                            </button>
                                            {projectMenu === p.id + ':more' && (
                                                <div className="project-menu" role="menu">
                                                    <button
                                                        role="menuitem"
                                                        autoFocus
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
                                                        {tr('chat.newThread')}
                                                    </button>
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
                                                        const nodes = tree.filter(
                                                            n => n.thread.task === q.id,
                                                        );
                                                        const selected = nodes.some(n => n.selectedBelow);
                                                        return (
                                                            <div key={q.id}>
                                                                <button
                                                                    onClick={() =>
                                                                        N({ type: 'task', id: q.id })
                                                                    }
                                                                >
                                                                    {countText(
                                                                        'chat.taskProgress',
                                                                        q.assignments.length,
                                                                        {
                                                                            title: q.title,
                                                                            done: q.assignments.filter(done)
                                                                                .length,
                                                                        },
                                                                    )}
                                                                </button>
                                                                <details
                                                                    open={
                                                                        selected ||
                                                                        nodes.some(n => n.activeBelow)
                                                                    }
                                                                    onToggle={e => {
                                                                        if (selected)
                                                                            e.currentTarget.open = true;
                                                                    }}
                                                                >
                                                                    <summary>
                                                                        {tr('chat.taskThreads')}
                                                                    </summary>
                                                                    <ThreadList
                                                                        nodes={nodes}
                                                                        render={threadButton}
                                                                    />
                                                                </details>
                                                            </div>
                                                        );
                                                    })}
                                            </div>
                                        )}
                                        <ThreadList
                                            nodes={tree.filter(n => !n.thread.task)}
                                            render={threadButton}
                                        />
                                        {!folded[p.id] && archived.length > 0 && (
                                            <details className="archive-list">
                                                <summary>
                                                    {tr('polish.archived', { n: archived.length })}
                                                </summary>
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
                                {tr('polish.chat')}
                            </button>
                            <button
                                className="islands-nav"
                                data-testid="open-islands"
                                aria-pressed={!settings && taskId === 'islands'}
                                onClick={() => {
                                    S(false);
                                    T('');
                                    enterRoom('');
                                    Q('islands');
                                }}
                            >
                                {tr('arch.title')}
                            </button>
                            <button
                                data-testid="open-stats"
                                aria-pressed={!settings && taskId === 'stats'}
                                onClick={() => {
                                    S(false);
                                    T('');
                                    Q('stats');
                                }}
                            >
                                {tr('stats.title')}
                            </button>
                        </div>
                        <QuotaNav
                            s={s}
                            open={() => {
                                S(false);
                                Q('quota');
                            }}
                        />
                        <button className="prefs" onClick={() => S(!settings)}>
                            {tr('chat.islandSettings')}
                        </button>
                    </aside>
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
                        ☰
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
                            snapshot={s}
                            initial={s.settings}
                            api={api}
                            tab={settings === 'projects' ? 'projects' : undefined}
                            done={() => S(false)}
                        />
                    ) : board ? (
                        <TaskPage
                            answer={id => {
                                F(id);
                                N({ type: 'inbox' });
                            }}
                            key={board.id}
                            t={board}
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
                    ) : taskId === 'group' ? (
                        <div className="island-split">
                            {room === lifeIsland && roomPage}
                            <section
                                className="island-chat"
                                data-testid="life-chat"
                                ref={panel}
                                tabIndex={-1}
                            >
                                <GroupChat
                                    s={s}
                                    api={api}
                                    openLife={() => {
                                        S(false);
                                        T('');
                                        Q('life');
                                    }}
                                />
                            </section>
                        </div>
                    ) : islandMode && taskId !== 'quota' && taskId !== 'life' ? (
                        room && (room === 'dock' || s.settings.islands.some(i => i.id === room)) ? (
                            <div className="island-split">
                                {roomPage}
                                <section
                                    className="island-chat"
                                    data-testid={room === 'dock' ? 'dock-inbox' : 'island-chat'}
                                    ref={panel}
                                    tabIndex={-1}
                                >
                                    {room === 'dock' ? inbox : chat()}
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
                        <LifePage s={s} day={new Date(now).setHours(0, 0, 0, 0)} />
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
                        <UsagePage s={s} />
                    ) : taskId === 'inbox' ? (
                        <InboxPage s={s} act={act} go={N} focus={focus} now={now} />
                    ) : taskId === 'new' ? (
                        <NewTask project={pid} s={s} select={Q} act={act} />
                    ) : (
                        chat()
                    )}
                </main>
                {scan && islandMode && <AgentCatalog welcome={s} api={api} close={() => showScan(false)} />}
                {menu && subject && (
                    <ThreadMenu
                        key={subject.id}
                        anchor={menu}
                        t={subject}
                        title={threadTitle(s.settings.language, s.state, subject)}
                        s={s}
                        close={() => M(null)}
                        rename={() => {
                            M(null);
                            openThread(subject);
                            R(subject.id);
                        }}
                        archive={() =>
                            act(async () => {
                                await api.archive(subject.id, !subject.archivedAt);
                                M(null);
                            })
                        }
                        relay={
                            canHandoff(subject, threadLedger(s.logs[subject.id] ?? []).busy)
                                ? () => {
                                      M(null);
                                      void act(() => handoff(s, subject, id => N({ type: 'thread', id })));
                                  }
                                : undefined
                        }
                        showWork={() => {
                            M(null);
                            openThread(subject);
                            setWorkOpen(true);
                        }}
                        remove={() =>
                            act(async () => {
                                M(null);
                                await api.remove(subject.id);
                                if (lastChat.current === subject.id) lastChat.current = '';
                                drafts.remove(subject.id);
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
}
const floating = location.hash === '#float';
if (floating) document.documentElement.classList.add('float-desktop');
const root = createRoot(document.getElementById('root')!);
// Install the float's layout-effect listener before loadURL resolves and sends the first 'shown'.
if (floating) flushSync(() => root.render(<FloatBar />));
else root.render(<App />);
