import {
    accessMode,
    Hint,
    HintBox,
    Icon,
    ModeTag,
    StatusBadge,
    StatusDot,
    toneOfThread,
} from './status-badge';
import {
    claudeChoice,
    evidenceLabel,
    ModelFields,
    refreshAcpChoice,
    ModeField,
    PermissionOptions,
    TurboField,
} from './model-fields';
import { IslandIcon } from './island-icon';
import { localDraftDisk } from './perf/draft-text';
import { createDrafts, DraftNotice, DraftInput, SendButton, useDraftParts } from './perf/drafts';
import { AttachButton, AttachmentTray } from './attachments';
import { SentImages } from './attachment-pictures';
import type { Original } from './media/source';
import { MediaScope, RelayImages, SentActions } from './media/scope';
import { checkBatch, fileParts, imagesIn, projectPart, withContext } from './draft-attachments';
import { effectiveModel } from '../shared/island-art';
import type { FileText } from '../shared/project-view';
import { imageBytes, imageSupport, type ChatImage, type CodeQuote } from '../shared/attachments';
import { createChatForecast, createChatMeter, threadCosts, type Frame } from './perf/history';
import { threadChanges } from './perf/changes';
import { CompactionLine, ContextAdvice, percentage } from './compaction';
import { canHandoff, commandsFor, contextHint, slashAction } from '../shared/slash';
import {
    conversationModels,
    scopedAcp,
    islandAccess,
    islandOptions,
    modeOptions,
    effectiveEffort,
    isEndpoint,
    isAgy,
    modelEntry,
    snapshotCapabilities,
} from '../shared/agents';
import { DelegationSummary, Collaborate, type WorkSeed } from './collaboration';
import { CouncilCard } from './council';
import { canStartTea } from '../shared/tea';
import { canConvene, councilRunning } from '../shared/council';
import {
    PromotionBar,
    quickPromotion,
    withRoundMarkers,
    PromoteThread,
    type PromotionDraft,
} from './promote-thread';
import { threadMutationLock } from '../shared/thread-lock';
import { delegationAccess } from '../shared/collab';
import { DshWeb } from './dsh-web';
import { ChatPicker } from './mode-controls';
import { summary, pose, type Anim } from '../shared/pose';
import { recentThreads } from '../shared/modes';
import { WorkCard, anchor, workerInfo } from './work';
import { currentWork, threadWork } from '../shared/work-state';
import type { WorkItem } from '../shared/work';
import { WorkRow, WorkPanel, WorkRun, type WorkHistory } from './work-panel';
import { panelCounts, workerReport } from './assignment-work';
import { Tip } from './tip';
import { activityIcon, Avatar, Popover, StatusChip, islandCharacter, turnCharacter } from './chat-chrome';
import { RelaySegment, Tear, turnModels } from './relay-view';
import { earlier, head } from '../shared/relay-chain';
import type { Anchor } from './thread-menu';
import type { Receipt } from '../shared/flow';
import {
    effortLabel,
    tokens,
    countText,
    language as activeLang,
    tr,
    text as localText,
} from '../shared/i18n';
import { useT } from './language';
import { locale, compact, tokenSummary } from '../shared/i18n/format';
import { threadTitle } from '../shared/i18n/legacy';
import { Changes } from './checkpoints';
import { threadMeter } from './ledger';
import { ModelQuota, islandQuota, sessionAmount, Cap, Pause, pauseStatus, handoff, Meter } from './quota';
import { budgetLabel } from '../shared/quota';
import { costText, type TurnRow } from '../shared/history';
import { tokenSum as officialTokens, usdAmount } from '../shared/ledger';
import { AgyNotice } from './boot/pages';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PlanContext } from './task-plan-card';
import { Markdown } from './markdown';
import { MessageText } from './perf/message-text';
import { replyRoot } from './reply-image';
import {
    removalPending,
    keys,
    categories,
    type Snapshot,
    type Thread,
    type Options,
    type Island,
    type Question,
    type Counts,
} from '../shared/types';
import { pendingRequest, threadWatch } from '../shared/watch';
import { AsyncQuestions, RequestForm, longCommand } from './inbox';
import {
    createViewSelector,
    isCompactWork,
    rateAt,
    activityRows,
    coordinatorRows,
    toolRows,
    view,
    workDetailRows,
    workRows,
    type Card,
} from './view';
import { todoProgress } from '../shared/todos';
import { StepSummary } from './step-summary';
import { ActivityLog, AutoRecord, ToolCard } from './tool-card';
import { VerifyRow } from './verify';
import type { Verification } from '../shared/verify';
import { canPromote, current, status } from '../shared/tasks';
import { ChangesPreview, ReceiptLabel } from './flow';
import { ApprovalButtons, ChatCommandStatus, WorkerCommandStatus } from './allow-commands';
import { FilesPanel, openFileEvent, type FileTarget } from './files-panel';
import { LiveThreadInsights } from './insights/ThreadInsights';
import { Mark, ProjectName, SidebarIcon, menuActions, type Workspace } from './Sidebar';

const fmt = (n: number) => n.toLocaleString(locale(activeLang()));
// Mounted only inside the open usage popover. Keep the executed route distinct
// from the draft selection for the next turn, including on a resumed thread.
export function ThreadReadings({
    island,
    turn,
    ...props
}: React.ComponentProps<typeof LiveThreadInsights> & { island: Island; turn: string }) {
    const { s, thread, now } = props;
    const rows = s.logs[thread.id] ?? [];
    const reported = useMemo(() => {
        for (let n = rows.length - 1; n >= 0; n--) {
            const e = rows[n];
            if (e.turnId !== turn || e.data.parent) continue;
            if (e.kind === 'model' && typeof e.data.name === 'string' && e.data.name)
                return {
                    name: e.data.name,
                    effort: typeof e.data.effort === 'string' ? e.data.effort : undefined,
                };
            if (e.kind === 'turn.started') break;
        }
    }, [turn, rows]);
    const account = useMemo(
        () => threadMeter(rows, islandQuota(s, island), reported?.name || thread.options.model, now),
        [s, island, rows, reported, thread.options.model, now],
    );
    const cost = sessionAmount(account.sessionCost, island);
    return (
        <>
            {reported?.name && (
                <small data-testid="reported-model">
                    {tr('meter.reported')}
                    {tr('punct.colon')}
                    {reported.name}
                    {reported.effort &&
                        ' · ' + tr('stats.effort') + tr('punct.colon') + effortLabel(reported.effort)}
                </small>
            )}
            {cost ? (
                <small data-testid="session-cost">
                    {tr('meter.sessionCost')}
                    {tr('punct.colon')}
                    {cost}
                </small>
            ) : (
                account.total.costUsd == null && <small>{tr('insights.usage.costUnknown')}</small>
            )}
            <ModelQuota s={s} island={island} model={reported?.name || thread.options.model} />
            <LiveThreadInsights {...props} />
        </>
    );
}
const labels = () => [
    tr('usage.input'),
    tr('usage.cacheRead'),
    tr('usage.cacheWrite'),
    tr('usage.output'),
    tr('usage.reasoning'),
];
const empty: never[] = [];
const revealPeer = (button: HTMLButtonElement | null) => {
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};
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
                    {t('usage.estimatedInput', { n: tokenSummary(activeLang(), usage.estimatedInput).text })}
                </span>
            </Tip>
        ) : (
            t('chat.cliDidNotReportUsage')
        );
    const total = officialTokens(usage);
    if (total == null) return t('chat.cliDidNotReportUsage');
    const summary = tokenSummary(activeLang(), total, value =>
        tokens(total, (usage.estimated ? '≈' : '') + value),
    );
    return summary.title ? <span title={summary.title}>{summary.text}</span> : summary.text;
});

// A background burst updates the workspace, not every previous turn. The view can also
// rebuild Card objects on a foreground burst. Give the heavy rows their display values,
// and only pass live actions to the rows that can actually invoke them.
const TurnMessage = React.memo(function TurnMessage(p: {
    thread: string;
    id: string;
    role: string;
    text: string;
    name: string;
    steer?: boolean;
    state?: string;
    auto?: string;
    character?: React.ComponentProps<typeof Avatar>['character'];
    anim?: Anim;
    turn: string;
    images?: string[];
    imageRoot: string;
    questions?: Question[];
    answer?: (text: string) => Promise<void>;
    receipt?: Receipt;
    plans?: Card['plans'];
    planContext?: React.ContextType<typeof PlanContext>;
}) {
    const tr = useT();
    const agent = p.role !== 'user';
    const titles = p.questions?.map(q => q.question).join('\n');
    return (
        <article
            id={agent ? 'result-' + p.thread + '-' + p.id : undefined}
            data-turn={p.id.split(':')[0]}
            className={'bubble ' + p.role + (agent ? ' agent' : '')}
        >
            {agent &&
                (p.anim ? (
                    <TurnAvatar character={p.character} anim={p.anim} label={p.name} />
                ) : (
                    <span className="avatar-gap" aria-hidden="true" />
                ))}
            <div className="bubble-body">
                <small>
                    {p.steer
                        ? tr('work.steer') + (p.state === 'failed' ? ' · ' + tr('work.failed') : '')
                        : p.auto === 'resume' || p.auto === 'worker'
                          ? tr('chat.sentAutomaticallyByCoopland')
                          : p.auto === 'relay'
                            ? tr('chat.relayHandoff')
                            : agent
                              ? p.name
                              : tr('chat.you')}
                </small>
                {p.images && <SentImages thread={p.thread} turn={p.turn} names={p.images} />}
                {p.images && <SentActions thread={p.thread} turn={p.turn} names={p.images} />}
                {p.text !== titles && (
                    <PlanContext.Provider value={p.planContext}>
                        <MessageText
                            thread={p.thread}
                            reply={p.role === 'assistant' ? p.id : undefined}
                            workspace={p.imageRoot}
                            text={p.text || ''}
                            plans={p.plans}
                        />
                    </PlanContext.Provider>
                )}
                {titles && !p.answer && <p>{titles}</p>}
                {p.answer && p.questions && <AsyncQuestions questions={p.questions} send={p.answer} />}
                {!agent && <ReceiptLabel value={p.receipt} />}
            </div>
        </article>
    );
});

function TurnEvidence({ children }: { children: React.ReactNode }) {
    const label = useT()('delivery.evidence');
    return (
        <details className="activity-log turn-evidence" data-testid="turn-evidence">
            <Tip text={label}>
                <summary aria-label={label}>
                    <Icon name="more" />
                </summary>
            </Tip>
            {children}
        </details>
    );
}

const TurnReceipt = React.memo(function TurnReceipt({
    turn,
    reason,
    status,
    usage,
    cost,
    resume,
    changes,
    checkpoints,
}: {
    turn: string;
    reason: string;
    status: string;
    usage: React.ComponentProps<typeof ReceiptUsage>['usage'];
    cost?: string;
    resume?: () => void;
    changes?: ReturnType<typeof threadChanges>;
    checkpoints: Workspace['api']['checkpoints'];
}) {
    const tr = useT();
    return (
        <>
            <div className="receipt">
                {reason ||
                    (
                        {
                            completed: tr('chat.done'),
                            interrupted: tr('inbox.stopped'),
                            failed: tr('chat.error380'),
                            limit: tr('chat.errorQuota'),
                        } as Record<string, string>
                    )[status]}
                {resume && (
                    <>
                        {' '}
                        ·{' '}
                        <button className="receipt-action" data-testid="turn-continue" onClick={resume}>
                            {tr('inbox.continue')}
                        </button>
                    </>
                )}{' '}
                ·{' '}
                {usage.unreported && !usage.estimatedInput && cost ? (
                    cost
                ) : (
                    <>
                        <ReceiptUsage usage={usage} />
                        {cost && ' · ' + cost}
                    </>
                )}
            </div>
            {changes && <TurnChanges api={checkpoints} {...changes(turn)} />}
        </>
    );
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
    const predict = useMemo(createChatForecast, []);
    const prediction = predict(frame, island, effort, kind);
    return (
        <Tip text={[prediction, ...hints].join('\n')}>
            <small className="send-hint" tabIndex={0} aria-label={prediction}>
                <Icon name="info" />
                <span>{prediction}</span>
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

function AccessNotice({ turbo }: { turbo: boolean }) {
    const [visible, show] = useState(true);
    useEffect(() => {
        const timer = setTimeout(() => show(false), 4000);
        return () => clearTimeout(timer);
    }, []);
    return visible ? (
        <Hint className="turbo-warning" icon={turbo ? 'bolt' : 'unlock'} role="status">
            {tr(turbo ? 'models.warning' : 'chat.fullAccessWarning')}
        </Hint>
    ) : null;
}

export const stored = (key: string) => {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

// These caches have the lifetime of the shell, including visits to another page.
function useConversation(frame: Frame | null, tid: string, t?: Thread, isl?: Island) {
    const s = frame?.snapshot;
    const billingCache = useRef(
        new Map<
            string,
            {
                thread: Thread | undefined;
                historyKey: number | undefined;
                settings: Snapshot['settings'] | undefined;
                removed: Snapshot['removedUsage'];
                value: ReturnType<typeof threadCosts>;
            }
        >(),
    );
    const rows = t ? s!.logs[tid] || empty : empty,
        selectView = useMemo(createViewSelector, []),
        chatMeter = useMemo(createChatMeter, []),
        v = selectView(rows),
        ownTask = t?.task ? s?.state.tasks.find(q => q.id === t.task) : undefined,
        coordinatorTask =
            ownTask?.coordinator?.thread === tid && t?.role === 'coordinator' ? ownTask : undefined,
        displayCards = useMemo(() => {
            const cards = toolRows(v.cards);
            return coordinatorTask?.phase === 'active'
                ? withRoundMarkers(cards, rows, coordinatorTask)
                : cards;
        }, [v.cards, rows, coordinatorTask, s?.settings.language]),
        chatPlans = useMemo(() => v.cards.flatMap(c => c.plans ?? []), [v.cards]),
        stepProgress = useMemo(
            () => (t && v.busy ? todoProgress(rows, t.id, v.turn) : undefined),
            [rows, t?.id, v.busy, v.turn],
        ),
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
        billing = useMemo(() => {
            if (!s) return;
            const historyKey = frame?.historyKeys[tid],
                cached = billingCache.current.get(tid);
            if (
                cached &&
                cached.thread === t &&
                cached.historyKey === historyKey &&
                cached.settings === s.settings &&
                cached.removed === s.removedUsage
            )
                return cached.value;
            const value = threadCosts(s, t);
            billingCache.current.set(tid, {
                thread: t,
                historyKey,
                settings: s.settings,
                removed: s.removedUsage,
                value,
            });
            if (billingCache.current.size > 16)
                billingCache.current.delete(billingCache.current.keys().next().value!);
            return value;
        }, [t, frame?.historyKeys[tid], s?.settings, s?.removedUsage]);

    return {
        rows,
        v,
        chatMeter,
        ownTask,
        coordinatorTask,
        displayCards,
        chatPlans,
        stepProgress,
        avatarKeys,
        lastAgent,
        lastEnd,
        figures,
        receipts,
        changes,
        verifying,
        billing,
    };
}

function useChatPanels(tid: string) {
    const [workTarget, setWorkOpen] = useState<boolean | string>(false),
        [picked, pick] = useState<{ thread: string; id: string; locate: number }>(),
        [histories, setHistories] = useState<Record<string, WorkHistory>>({});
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

    return {
        workTarget,
        setWorkOpen,
        picked,
        pick,
        histories,
        setHistories,
        filesOpen,
        setFilesOpen,
        filesFull,
        setFilesFull,
        filesTarget,
        setFilesTarget,
    };
}

function useChatCollaboration(s: Snapshot | undefined, tid: string) {
    const [deliveries, setDeliveries] = useState(new Map<string, Original[]>());
    const [councilDialog, setCouncilDialog] = useState<{
        origin: string;
        question: string;
        finishReview?: () => void;
    }>();
    useEffect(() => {
        if (!deliveries.size || !s) return;
        const live = new Set(s.state.threads.map(t => t.id));
        if ([...deliveries.keys()].some(id => !live.has(id)))
            setDeliveries(prev => new Map([...prev].filter(([id]) => live.has(id))));
    }, [s?.state.threads, deliveries]);
    const [workSeed, setWorkSeed] = useState<WorkSeed>();
    type Promotion = {
        draft: React.MutableRefObject<PromotionDraft>;
        fromCouncil: boolean;
    };
    const [promotions, setPromotions] = useState<Record<string, Promotion>>({});
    const promoting = promotions[tid];
    const [planTarget, setPlanTarget] = useState<{ thread: string; id: string; revision: number }>();
    const adopting = useRef(false);
    // Keep the original scroll position and lock selection until the updated index arrives.
    useEffect(() => {
        if (!planTarget) return;
        if (planTarget.thread !== tid) return setPlanTarget(undefined);
        const task = s?.state.tasks.find(q => q.id === planTarget.id);
        if (task && (task.planRevision ?? 0) >= planTarget.revision) {
            setPlanTarget(undefined);
        }
    }, [s, tid, planTarget]);
    const closePromotion = (key: string) =>
        setPromotions(prev => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
        });
    const adoptedDraft = useRef<{ thread: string; text: string; council?: WorkSeed['council'] }>();

    return {
        deliveries,
        setDeliveries,
        councilDialog,
        setCouncilDialog,
        workSeed,
        setWorkSeed,
        promotions,
        setPromotions,
        promoting,
        planTarget,
        setPlanTarget,
        adopting,
        closePromotion,
        adoptedDraft,
    };
}

// Switching pages must not replace an unsent draft, a pending create, or the user's options.
export function useChatSession({
    frame,
    tid,
    t,
    isl,
    draftKey,
    settings,
}: {
    frame: Frame | null;
    tid: string;
    t?: Thread;
    isl?: Island;
    draftKey: string;
    settings: boolean | 'projects' | 'access';
}) {
    const s = frame?.snapshot;
    const [drafts] = useState(() => createDrafts(localDraftDisk)),
        [opts, O] = useState<Options>({ model: '', effort: '', permission: 'ask' });
    useEffect(() => {
        const flush = drafts.flushAll;
        const events = ['blur', 'pagehide', 'beforeunload'];
        for (const event of events) window.addEventListener(event, flush);
        document.addEventListener('visibilitychange', flush);
        return () => {
            for (const event of events) window.removeEventListener(event, flush);
            document.removeEventListener('visibilitychange', flush);
            flush();
        };
    }, [drafts]);
    const [rename, R] = useState('');
    const [workLink, linkWork] = useState<{ thread: string; anchor: string; image?: number }>();
    const [jump, J] = useState('');
    const [expandedOptions, setExpandedOptions] = useState<Record<string, boolean>>({});
    const optionsPanel = useRef<HTMLDivElement>(null);
    const focusAccess = useRef(false);
    useEffect(() => {
        if (optionsPanel.current) optionsPanel.current.scrollTop = 0;
        if (!focusAccess.current) return;
        focusAccess.current = false;
        const field = optionsPanel.current?.querySelector<HTMLSelectElement>('.access-field');
        if (field?.disabled) field.scrollIntoView({ block: 'nearest' });
        else field?.focus();
    }, [expandedOptions, tid]);
    const [feedback, setFeedback] = useState<{ key: string; message: string; error?: boolean }>();
    const [dismissals, setDismissals] = useState<Record<string, number>>({});

    const collaboration = useChatCollaboration(s, tid);
    const panels = useChatPanels(tid);
    const conversation = useConversation(frame, tid, t, isl);
    const { rows } = conversation;
    const bottom = useRef<HTMLDivElement>(null),
        follow = useRef(true),
        editing = useRef(new Set<string>()),
        loadingFiles = useRef(new Set<string>());
    const parts = useDraftParts(drafts, draftKey);
    const dismissed = useMemo(() => {
        const saved = stored('context-dismissed:' + tid);
        return dismissals[tid] ?? (saved == null ? undefined : Number(saved));
    }, [tid, dismissals]);
    // Typing can arrive after a created thread's id is queued but before React re-renders; write to the newest key.
    const keyRef = useRef(draftKey);
    keyRef.current = draftKey;
    useEffect(() => {
        R(prev => (prev === tid ? prev : ''));
        follow.current = true;
        if (t) O(t.options);
        else if (isl && !tid) O(islandOptions(isl, s?.acp?.[isl.id]?.modes, s?.models[isl.id]));
    }, [tid, t?.id, isl?.id]);
    // An unsent chat may stay on the same island while its default access changes in Settings.
    useEffect(() => {
        if (!tid && isl) {
            const access = islandAccess(isl, s?.acp?.[isl.id]?.modes);
            O(prev => ({ ...prev, mode: undefined, ...access }));
        }
    }, [isl?.provider, isl?.defaultPermission, isl?.defaultMode]);
    useEffect(() => {
        if (!tid && isl) {
            const { model, effort } = islandOptions(isl, s?.acp?.[isl.id]?.modes, s?.models[isl.id]);
            O(prev => ({ ...prev, model, effort, fast: model === prev.model ? prev.fast : undefined }));
        }
    }, [isl?.provider, isl?.model, isl?.effort]);
    // ACP negotiates the account model after thread creation. Adopt it without resetting other fields.
    useEffect(() => {
        if (isl?.preset === 'dsh' && t?.options.model) {
            const model = t.options.model;
            O(prev => (prev.model ? prev : { ...prev, model }));
        }
    }, [tid, t?.options.model, isl?.preset]);
    useEffect(() => {
        if (follow.current && !document.activeElement?.closest('.conversation .questions'))
            bottom.current?.scrollIntoView({ block: 'end' });
    }, [rows.length, tid, settings, s?.councils?.length]);
    const creating = useRef<{ key: string; result: Promise<string> } | null>(null);

    return {
        conversation,
        panels,
        collaboration,
        opts,
        O,
        rename,
        R,
        workLink,
        linkWork,
        jump,
        J,
        expandedOptions,
        setExpandedOptions,
        optionsPanel,
        focusAccess,
        feedback,
        setFeedback,
        dismissed,
        setDismissals,
        bottom,
        follow,
        editing,
        loadingFiles,
        drafts,
        draftKey,
        parts,
        keyRef,
        creating,
    };
}

export function ChatWorkspace({
    workspace,
    session,
    frame,
    t,
    watch,
    firstSeen,
    sidebar,
    focusOn,
    setFocus,
    login,
    openCount,
    setIsland: I,
    setMenu: M,
    setTeaDialog,
    chooseChat,
    switchMode,
}: {
    workspace: Workspace;
    session: ReturnType<typeof useChatSession>;
    frame: Frame;
    t?: Thread;
    watch?: ReturnType<typeof threadWatch>;
    firstSeen: React.MutableRefObject<Map<string, number>>;
    sidebar: boolean;
    focusOn: boolean;
    setFocus: (on: boolean) => void;
    login?: (island: string) => void;
    openCount: number;
    setIsland: (id: string) => void;
    setMenu: (menu: Anchor) => void;
    setTeaDialog: (options: { source: string }) => void;
    chooseChat: (id: string) => void;
    switchMode: (mode: 'agent' | 'island') => Promise<void>;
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
    const {
        opts,
        O,
        rename,
        R,
        workLink,
        linkWork,
        jump,
        expandedOptions,
        setExpandedOptions,
        optionsPanel,
        focusAccess,
        feedback,
        setFeedback,
        dismissed,
        setDismissals,
        bottom,
        follow,
        editing,
        loadingFiles,
        drafts,
        draftKey,
        parts,
        keyRef,
        creating,
    } = session;
    const currentOptions = useRef(opts);
    currentOptions.current = opts;
    useEffect(() => {
        if (t?.remote && isl && scopedAcp(isl) && !t.externalOrigin && !t.task && !t.council)
            void api.refreshModels(isl.id, false).catch(() => {});
    }, [t?.id, isl?.id]);
    const {
        workTarget,
        setWorkOpen,
        picked,
        pick,
        histories,
        setHistories,
        filesOpen,
        setFilesOpen,
        filesFull,
        setFilesFull,
        filesTarget,
        setFilesTarget,
    } = session.panels;
    const {
        deliveries,
        setDeliveries,
        setCouncilDialog,
        setWorkSeed,
        promoting,
        planTarget,
        setPlanTarget,
        adopting,
        closePromotion,
        adoptedDraft,
    } = session.collaboration;
    const {
        rows,
        v,
        chatMeter,
        ownTask,
        coordinatorTask,
        displayCards,
        chatPlans,
        stepProgress,
        avatarKeys,
        lastAgent,
        lastEnd,
        figures,
        receipts,
        changes,
        verifying,
        billing,
    } = session.conversation;
    // The chat footer, work panel and toolbar can reflow without a new event.
    // A link to a live child can also set follow=false while the whole transcript
    // fits. In that case there was no older reading position to preserve.
    useEffect(() => {
        const pane = bottom.current?.parentElement;
        if (!pane || typeof ResizeObserver === 'undefined') return;
        const atEnd = () => pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 1;
        let pinned = atEnd();
        const remember = () => {
            pinned = atEnd();
        };
        const observer = new ResizeObserver(() => {
            if ((follow.current || pinned) && !document.activeElement?.closest('.conversation .questions')) {
                pane.scrollTop = pane.scrollHeight;
            }
            remember();
        });
        pane.addEventListener('scroll', remember);
        observer.observe(pane);
        return () => {
            pane.removeEventListener('scroll', remember);
            observer.disconnect();
        };
    }, [tid, bottom, follow]);
    const islandMode = s.settings.mode === 'island';
    const imageRoot = s && t ? replyRoot(s, t) : '';
    const feedbackRef = useRef(feedback);
    feedbackRef.current = feedback;
    const composition = React.useCallback(
        (active: boolean) => drafts.compose(keyRef.current, active),
        [drafts],
    );
    const flushDraft = React.useCallback(() => drafts.flush(keyRef.current), [drafts]);
    const changeDraft = React.useCallback(
        (value: string) => {
            if (feedbackRef.current) setFeedback(undefined);
            drafts.write(keyRef.current, value);
        },
        [drafts, setFeedback],
    );
    const addFiles = (files: File[]) =>
        act(async () => {
            if (!files.length || loadingFiles.current.has(draftKey)) return;
            loadingFiles.current.add(draftKey);
            try {
                const additions = await fileParts(drafts.parts(draftKey), files);
                if (keyRef.current !== draftKey) return;
                checkBatch(
                    drafts.parts(draftKey),
                    imagesIn(additions).map(img => ({ size: imageBytes(img) })),
                    additions.length,
                );
                drafts.attach(draftKey, ...additions);
                setFeedback(undefined);
            } finally {
                loadingFiles.current.delete(draftKey);
            }
        });
    const returnToComposer = () => {
        if (filesFull) setFilesOpen(false);
        setFilesFull(false);
        setFeedback(undefined);
    };
    const attachImage = (image: ChatImage, path: string) =>
        act(async () => {
            checkBatch(drafts.parts(draftKey), [{ size: imageBytes(image) }]);
            drafts.attach(draftKey, { image, path });
            returnToComposer();
        });
    const attachFile = (path: string, now: FileText) =>
        act(async () => {
            checkBatch(drafts.parts(draftKey), [], 1);
            drafts.attach(draftKey, projectPart(tid, path, now));
            returnToComposer();
        });
    const quote = (selection: CodeQuote, fresh: boolean) =>
        act(async () => {
            if (!t || !isl || !project) return;
            const id = fresh ? await start(isl.id, project) : t.id;
            if (!id) return;
            drafts.attach(id, { quote: selection, thread: t.id });
            if (keyRef.current === id) {
                if (fresh) setFilesOpen(false);
                returnToComposer();
            }
        });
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
    const localRef = useRef(local);
    localRef.current = local;
    const localStable = React.useCallback(
        (action: Parameters<typeof local>[0]) => localRef.current(action),
        [],
    );
    const submit = (value: string, keepDraft = false, replyTo?: number) =>
        act(async () => {
            const extras = keepDraft ? [] : parts;
            if (
                !s ||
                !isl ||
                editing.current.has(draftKey) ||
                drafts.composing(draftKey) ||
                loadingFiles.current.has(draftKey) ||
                (!value.trim() && !extras.length)
            )
                return;
            const pictures = imagesIn(extras);
            if ((extras.length && value.trimStart().startsWith('/')) || (pictures.length && v.busy))
                return setFeedback({ key: draftKey, message: tr('attach.normalOnly'), error: true });
            if (pictures.length && imageSupport(s, isl, opts.model) === false)
                return setFeedback({ key: draftKey, message: tr('attach.unsupported'), error: true });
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
            if (!v.busy && opts.fast && !fastAvailable && action.kind !== 'compact')
                return setFeedback({ key: draftKey, message: tr('fast.unavailable'), error: true });
            const next = action.kind === 'plan' ? { ...opts, mode: 'plan' } : opts;
            const revision = drafts.revision(draftKey);
            editing.current.add(draftKey);
            let sending: string | undefined;
            try {
                const pending = creating.current?.key === draftKey ? creating.current.result : undefined;
                const check = recheckEffort();
                if (check && !(await check)) return;
                if (!tid && !pending && keyRef.current !== draftKey) return;
                const payload = extras.length ? await withContext(value, extras) : value;
                if (extras.length && (parts !== drafts.parts(draftKey) || keyRef.current !== draftKey))
                    return;
                const id = tid || (await (pending ?? start(isl.id, project, next)));
                if (id) {
                    if (extras.length && drafts.parts(id) !== extras) return;
                    sending = id;
                    editing.current.add(id);
                    if (v.busy && !v.auto) {
                        try {
                            await api.steer(id, v.turn, payload, replyTo);
                        } catch (error) {
                            if (!keepDraft && value) drafts.remember(id, value, 'unknown');
                            throw error;
                        }
                    } else if (api.sendDraft && !keepDraft && value) {
                        const token = crypto.randomUUID();
                        drafts.begin(id, token, value, revision);
                        const error = await api
                            .sendDraft(id, payload, next, pictures.length ? pictures : undefined, token)
                            .catch(error => {
                                // An IPC disconnect is not evidence of non-delivery.
                                drafts.reject(id, token, true);
                                throw error;
                            });
                        if (error !== null) {
                            drafts.reject(id, token, !!pictures.length || !!t?.externalOrigin);
                            throw Error(error);
                        }
                    } else if (pictures.length) await api.send(id, payload, next, pictures);
                    else await api.send(id, payload, next);
                    if (action.kind === 'plan' && keyRef.current === id) O(next);
                    if (!keepDraft) drafts.remove(id, value, revision);
                    if (extras.length) drafts.detach(id, extras);
                    follow.current = true;
                }
            } catch (error) {
                if (!sending && !keepDraft && value) drafts.remember(draftKey, value, 'unsent');
                throw error;
            } finally {
                editing.current.delete(draftKey);
                if (sending) editing.current.delete(sending);
            }
        });
    const submitRef = useRef(submit);
    submitRef.current = submit;
    const submitStable = React.useCallback(
        (value: string, keepDraft = false, replyTo?: number) => submitRef.current(value, keepDraft, replyTo),
        [],
    );
    const { costs, money } = billing!;
    const composer = { drafts, draftKey, submit: submitStable };
    const support = imageSupport(s, isl, opts.model);
    const cannotSendImages = parts.some(p => 'image' in p) && (v.busy || support === false);
    const threadMenu = t && isl.provider === 'acp' ? s.acpSessions?.[t.id] : undefined;
    const picker = threadMenu
        ? { ...s, models: { [isl.id]: threadMenu.models }, acp: { [isl.id]: threadMenu }, modelStatus: {} }
        : t?.remote && scopedAcp(isl)
          ? { ...s, models: { [isl.id]: conversationModels(isl, s.models[isl.id], t.remote) } }
          : s;
    const manualPicker = !t?.task && !t?.council && !t?.externalOrigin && !t?.delegatedFrom;
    // Selecting a previously observed level requests a recheck, not a grant.
    // Before create/send, await the directory. The live session still verifies the control.
    const recheckEffort = () => {
        if (!manualPicker || !opts.effort || !scopedAcp(isl)) return;
        const choice = snapshotCapabilities(picker, isl, opts.model);
        if (!choice.model || !choice.lastKnownEfforts.includes(opts.effort)) return;
        return refreshAcpChoice(isl.id, choice.model, threadMenu ? t?.id : undefined).then(ok => {
            if (keyRef.current !== draftKey || currentOptions.current !== opts) return false;
            if (!ok) throw Error(tr('provider.acpEffort', { value: opts.effort }));
            return true;
        });
    };
    const modelList = picker.models[isl.id] || [],
        selectedEffort = effectiveEffort(isl, modelList, opts.model, opts.effort);
    const fastAvailable = isl.provider === 'codex' && !!modelEntry(isl, modelList, opts.model)?.fastTier;
    const taskFast = t?.assignment
        ? ownTask?.assignments.find(a => a.id === t.assignment && a.island === isl.id)?.fast
        : undefined;
    const wantsFast =
        isl.provider === 'codex' && (t?.assignment ? (taskFast ?? !!ownTask?.codexFast) : !!opts.fast);
    const fastHint = fastAvailable ? tr('fast.usage') : tr('fast.unavailable');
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
                            <Markdown thread={tid} text={d.plan} />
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
                    {d.collabTarget && d.reasonMsg?.code === 'collab.request' && d.reasonMsg.args ? (
                        <DelegationSummary
                            s={s}
                            id={d.delegationId}
                            reason={d.reasonMsg}
                            route={localText(s.settings.language, d, 'title')}
                        />
                    ) : (
                        <>
                            {(title =>
                                longCommand(title) ? (
                                    <pre className="approval-command">{title}</pre>
                                ) : (
                                    <b>{title}</b>
                                ))(localText(s.settings.language, d, 'title'))}
                            <p className={d.collabTarget ? 'collab-prompt' : undefined}>
                                {localText(s.settings.language, d, 'reason')}
                            </p>
                        </>
                    )}
                    <ChangesPreview disclosure value={d.preview} thread={tid!} />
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
    const actions = (id: string) => menuActions(id, launchMenu);
    const dsh = isl.preset === 'dsh',
        authHint = dsh ? 'dsh.auth' : 'modes.keyNeeded';
    const paused = t && !t.council && !t.relayTo && watch?.state === 'limit' ? t : undefined;
    const needsKey =
        (dsh || isl.preset === 'deepseek') && summary(rows).category === 'auth' && watch?.state === 'failed';
    const optionsOpen = !!expandedOptions[isl.id];
    const toggleOptions = () => setExpandedOptions(prev => ({ ...prev, [isl.id]: !prev[isl.id] }));
    const defaultCap = isl.turnBudget?.[selectedEffort] ?? null,
        cap = opts.budget === undefined ? defaultCap : opts.budget;
    const modeName = (value: string, name: string) =>
        !isAgy(isl)
            ? name
            : (
                  {
                      default: tr('chat.defaultAgyPermissions'),
                      'accept-edits': tr('chat.autoAcceptEdits'),
                      plan: tr('chat.planFirst'),
                  } as Record<string, string>
              )[value] || name;
    const defaults = islandAccess(isl, picker.acp?.[isl.id]?.modes);
    const accessChanged = opts.permission !== defaults.permission || opts.mode !== defaults.mode;
    const accessSource = tr(accessChanged ? 'chat.threadOverride' : 'chat.islandDefault');
    const changedOptions =
        wantsFast ||
        opts.model !== isl.model ||
        opts.effort !== isl.effort ||
        accessChanged ||
        cap !== defaultCap;
    const mode = accessMode(isl.provider, opts);
    const turbo = mode === 'turbo';
    const accessIcons = { turbo: 'bolt', full: 'unlock', read: 'eye', plan: 'plan' } as const;
    const accessLabel = tr(isl.provider === 'acp' && !dsh ? 'chat.mode' : 'chat.permissions');
    const access = turbo
        ? tr('models.turbo')
        : dsh
          ? tr('chat.askEachTime')
          : isl.provider === 'acp'
            ? opts.mode
                ? modeName(
                      opts.mode,
                      picker.acp?.[isl.id]?.modes?.find(m => m.value === opts.mode)?.name || opts.mode,
                  )
                : tr('chat.useDefaultMode')
            : opts.mode === 'plan'
              ? tr('plan.mode')
              : tr(
                    { ask: 'chat.askEachTime', read: 'chat.readOnly', full: 'chat.fullAccess' }[
                        opts.permission
                    ],
                );
    const capability = snapshotCapabilities(picker, isl, opts.model);
    const modelName =
        isl.provider === 'claude' && !isEndpoint(isl)
            ? claudeChoice(isl, modelList, opts.model, capability.capabilities.model?.state === 'available')
            : (isl.provider === 'acp' && modelList.find(m => m.model === opts.model)?.name) ||
              opts.model ||
              '';
    const attachmentModel = opts.model || effectiveModel(isl, modelList);
    const recipient =
        modelList.find(m => m.model === attachmentModel)?.name || attachmentModel || tr('chat.defaultModel');
    const accessTitle = accessLabel + tr('punct.colon') + access + ' · ' + accessSource;
    const effortTitle =
        selectedEffort &&
        !capability.efforts.includes(selectedEffort) &&
        !(manualPicker && capability.lastKnownEfforts.includes(selectedEffort))
            ? effortLabel(selectedEffort) +
              ' · ' +
              evidenceLabel(capability.efforts.length ? 'unsupported' : capability.capabilities.effort?.state)
            : effortLabel(selectedEffort) || tr('chat.defaultEffort');
    const optionSummary = [
        ...(changedOptions ? [tr('chat.optionsChanged')] : []),
        tr('chat.model') + tr('punct.colon') + (modelName || tr('chat.defaultModel')),
        tr('stats.effort') + tr('punct.colon') + effortTitle,
        ...(wantsFast ? ['Fast · ' + fastHint] : []),
        accessTitle,
        tr('chat.turnLimit') + tr('punct.colon') + (cap == null ? tr('chat.noLimit') : fmt(cap)),
    ].join('\n');
    const optionFields = (
        <>
            <div className="chat-model-controls">
                <ModelFields
                    key={JSON.stringify([isl.id, t?.id, isl.preset])}
                    s={picker}
                    probe={!threadMenu}
                    autoRead={manualPicker}
                    liveThread={threadMenu && scopedAcp(isl) ? t?.id : undefined}
                    keepEffort={!!t?.assignment}
                    island={isl}
                    model={opts.model}
                    effort={opts.effort}
                    disabled={v.busy}
                    onChange={(model, effort) =>
                        O({
                            ...opts,
                            model,
                            effort,
                            fast:
                                taskFast && isl.provider === 'codex'
                                    ? true
                                    : model === opts.model
                                      ? opts.fast
                                      : undefined,
                            budget:
                                effort !== opts.effort && opts.budget === defaultCap
                                    ? undefined
                                    : opts.budget,
                        })
                    }
                />
            </div>
            {isl.provider === 'codex' && !t?.council && !t?.assignment && (
                <label className="fast-mode" title={fastHint}>
                    <input
                        data-testid="chat-fast"
                        type="checkbox"
                        checked={!!opts.fast}
                        disabled={v.busy || (!fastAvailable && !opts.fast)}
                        onChange={e => O({ ...opts, fast: e.target.checked ? true : undefined })}
                    />
                    Fast
                    <small>{fastAvailable ? tr('fast.usage') : tr('fast.missing')}</small>
                </label>
            )}
            <span className="access-group">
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
                        agy={isAgy(isl)}
                        disabled={v.busy}
                        value={turbo ? 'turbo' : opts.mode || ''}
                        modes={picker.acp?.[isl.id]?.modes}
                        onChange={value =>
                            O({
                                ...opts,
                                mode: undefined,
                                ...modeOptions(value, picker.acp?.[isl.id]?.modes),
                            })
                        }
                    />
                ) : (
                    <select
                        aria-label={tr('chat.permissions')}
                        className="access-field"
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
                        <PermissionOptions />
                        {isl.provider === 'codex' &&
                            (s.codexModes?.[isl.id]?.includes('plan') || opts.mode === 'plan') && (
                                <option value="plan" title={tr('plan.hint')}>
                                    {tr('plan.mode')}
                                </option>
                            )}
                    </select>
                )}
                <small className="access-source" data-testid="access-source">
                    {accessSource}
                </small>
                <button
                    type="button"
                    className="access-default-link"
                    data-testid="edit-island-default"
                    onClick={() => S('access')}
                >
                    {tr('chat.editIslandDefault')}
                </button>
            </span>
            <Cap value={cap} change={budget => O({ ...opts, budget })} />
            <ModelQuota s={s} island={isl} model={opts.model} />
        </>
    );
    const commandSignature = useMemo(
        () =>
            JSON.stringify([
                isl.id,
                isl.name,
                isl.provider,
                isl.preset,
                isl.provider === 'codex' ? !!s.codexModes?.[isl.id]?.includes('plan') : null,
                s.slashCommands?.[isl.id] ?? null,
            ]),
        [s.slashCommands, s.codexModes, isl.id, isl.name, isl.provider, isl.preset],
    );
    const commands = useMemo(() => commandsFor(s, isl), [commandSignature]);
    const L = chatMeter(rows, v.turn),
        context = contextHint(L.context, v.busy, dismissed),
        usageTotal = officialTokens(L.total),
        usd = money.cli;
    const counts = t && panelCounts(s, t);
    const selectWork = (thread: string, id: string) =>
        pick(prev => ({ thread, id, locate: (prev?.locate ?? 0) + 1 }));
    const openWorker = (child: Thread) => {
        setWorkOpen(false);
        N({ type: 'thread', id: child.id });
    };
    const openWork = (id: string, source = tid, destination = tid) => {
        setFilesOpen(false);
        setWorkOpen(source === destination ? true : source);
        selectWork(source, id);
    };
    const hints = [
        isAgy(isl) && tr('chat.antigravityReportsUsageOnlyAtTheEnd'),
        isl.provider === 'codex' && tr('chat.codexReportsUsageAfterToolsFinishApproval'),
    ].filter(Boolean) as string[];
    const liveAnim: Anim = t && v.busy ? pose(s, t, now, firstSeen.current.get(t.island) ?? 0).anim : 'idle';
    // Codex Plan mode: back to the chosen access, and the plan is carried out.
    const implement = () =>
        act(async () => {
            if (!s || !t || v.busy) return;
            const next = { ...opts, mode: undefined };
            O(next);
            await api.send(t.id, tr('plan.goPrompt'), next);
            follow.current = true;
        });
    const resume = () =>
        act(async () => {
            if (!s || !t || v.busy) return;
            const check = recheckEffort();
            if (check && !(await check)) return;
            await api.send(t.id, tr('thread.resumeTheOriginalTaskWhereItStopped'), opts);
            follow.current = true;
        });
    const resumeRef = useRef(resume);
    resumeRef.current = resume;
    const resumeStable = React.useCallback(() => resumeRef.current(), []);
    // A finished assignment says so above the box: a new message starts a new turn there.
    const workDone = (() => {
        const task = t?.assignment ? s.state.tasks.find(x => x.id === t.task) : undefined,
            a = task?.assignments.find(x => x.id === t!.assignment);
        return !!task && !!a && !v.busy && current(a)?.thread === t!.id && status(task, a) === 'done';
    })();
    const usageChip = t && (
        <Popover
            testid="usage-chip"
            title={tr('insights.chipTitle')}
            label={
                <>
                    {usageTotal != null ? (
                        <span title={tokens(usageTotal, fmt(usageTotal))}>
                            {tokens(usageTotal, compact(activeLang(), usageTotal))}
                        </span>
                    ) : (
                        <>
                            <svg
                                className="usage-icon"
                                width="16"
                                height="16"
                                viewBox="0 0 16 16"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.6"
                                aria-hidden="true"
                            >
                                <path d="M3 14V8m5 6V2m5 12V5" />
                            </svg>
                            <span className="usage-label">{tr('chat.usage')}</span>
                        </>
                    )}
                    {usd != null && ' · ' + usdAmount(usd, true, value => 'US$' + value)}
                </>
            }
        >
            <section className="meter">
                <div className="meterHead">
                    <b>{tr('chat.usageHistory')}</b>
                    <span>
                        {L.total.output == null && L.live.output == null ? '—' : fmt(rateAt(v.output, now))}{' '}
                        {tr('chat.outputTokensMin')}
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
                {hints.map(h => (
                    <small key={h}>{h}</small>
                ))}
                <ThreadReadings
                    island={isl}
                    turn={v.turn}
                    s={s}
                    thread={t}
                    options={opts}
                    parts={parts}
                    now={now}
                    onOpenTask={id => N({ type: 'task', id })}
                    onOpenFiles={
                        project
                            ? () => {
                                  setWorkOpen(false);
                                  setFilesTarget(undefined);
                                  if (islandMode) setFilesFull(true);
                                  setFilesOpen(true);
                              }
                            : undefined
                    }
                />
            </section>
        </Popover>
    );
    // Earlier segments are not selectable in the sidebar. Keep their work panel
    // on the original thread, never send a stop/dismiss action to the receiver.
    const before = t ? earlier(s.state, t.id) : [],
        workSource = before.find(x => x.id === workTarget),
        workOpen = workTarget === true || !!workSource,
        workThread = workSource ?? t,
        workIsland = workSource ? s.settings.islands.find(i => i.id === workSource.island) : isl;
    const workLabel =
        counts &&
        (counts.running ? tr('work.overview', { n: counts.running }) : tr('work.all', { n: counts.total }));
    const workChip = counts && counts.total > 0 && (
        <Tip text={counts.running && workLabel ? workLabel : tr('work.panel')}>
            <button
                className="chip work-chip"
                data-testid="work-chip"
                aria-label={
                    coordinatorTask && !counts.running ? tr('work.panel') : workLabel || tr('work.panel')
                }
                aria-expanded={workTarget === true}
                onClick={() => {
                    setFilesOpen(false);
                    setWorkOpen(workTarget !== true);
                }}
            >
                {counts.running > 0 && <StatusDot tone="busy" />}
                {coordinatorTask ? (
                    <>
                        <Icon name="branch" />
                        {counts.running || null}
                    </>
                ) : (
                    workLabel
                )}
            </button>
        </Tip>
    );
    // 24b: run the project's verification command now. Without one, the button opens Settings › Projects.
    const verifyButton = t && project && (
        <button
            className="chip"
            data-testid="verify-run"
            aria-label={tr(verifying ? 'verify.runningShort' : 'verify.run')}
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
            <Icon name="done" />
            <span className="action-label">{verifying ? tr('verify.runningShort') : tr('verify.run')}</span>
        </button>
    );
    const filesButton = t && project && (
        <button
            className="chip"
            data-testid="files-open"
            aria-label={tr('files.open')}
            aria-expanded={filesOpen}
            title={tr('files.openTitle')}
            onClick={() => {
                setWorkOpen(false);
                setFilesTarget(undefined);
                if (islandMode && !filesOpen) setFilesFull(true);
                setFilesOpen(!filesOpen);
            }}
        >
            <Icon name="folder" />
            <span className="action-label">{tr('files.open')}</span>
        </button>
    );
    const headerWatch = t && (watch ?? threadWatch(s, t, now));
    const statusChip = headerWatch && <StatusChip watch={headerWatch} />;
    const compactActivity = !paused && !needsKey && headerWatch && activityIcon(headerWatch);
    const pill = (
        <div className="focus-pill" data-testid="focus-pill">
            <ModeTag mode="focus" />
            {statusChip}
            {openCount > 0 && (
                <button
                    className="chip"
                    onClick={() => {
                        setFocus(false);
                        F('');
                        N({ type: 'inbox' });
                    }}
                >
                    <Icon name="ask" />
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
    const agyVersion = isAgy(isl) && s.acp?.[isl.id]?.version;
    const councils = s.councils?.filter(c => c.origin === tid) ?? [];
    const councilActive = councils.some(councilRunning);
    const lock = t && canPromote(t) ? threadMutationLock(s, t) : undefined;
    // Only prefill visible, editable text. Never forward the entire chat to other seats.
    const discussion = (id: string) => {
        const draft = drafts.read(id);
        if (draft.trim()) return draft;
        const events = s.logs[id] ?? [];
        for (let n = events.length - 1; n >= 0; n--) {
            const e = events[n];
            if (e.kind === 'message.done' && e.data.role === 'user' && !e.data.auto && e.data.text)
                return String(e.data.text);
        }
        return '';
    };
    const openCouncil = () => setCouncilDialog({ origin: draftKey, question: discussion(draftKey) });
    const parentId = t?.delegatedFrom?.thread ?? t?.council?.origin;
    // Task conversations: jump between the assignments and the coordinator without going back to the board.
    const parent =
        parentId &&
        s.state.threads.find(
            x =>
                x.id === parentId &&
                x.project === t?.project &&
                (!x.archivedAt || !!t?.delegatedFrom) &&
                !removalPending(s.state, x.id),
        );
    const canStageWork =
        t &&
        (canPromote(t) ||
            (t.role === 'coordinator' && ownTask?.coordinator?.thread === tid && canConvene(t)));
    const workLock = canStageWork ? threadMutationLock(s, { ...t!, task: undefined }) : undefined;
    const stageWorkDialog = (goal: string, council?: WorkSeed['council']) => {
        if (!t || !canStageWork) return;
        setWorkSeed({
            thread: t.id,
            title: (t.title || goal).replace(/\s+/g, ' ').trim().slice(0, 100),
            goal,
            council,
            through: rows.at(-1)?.seq ?? 0,
            task: ownTask?.id,
            revision: ownTask ? (ownTask.planRevision ?? 0) : undefined,
        });
    };
    const planContext: React.ContextType<typeof PlanContext> =
        t && (lock || (ownTask?.coordinator?.thread === tid && t.role === 'coordinator'))
            ? {
                  s,
                  thread: t,
                  task: ownTask,
                  locked:
                      v.busy || promoting || planTarget
                          ? tr('polish.busy')
                          : workLock?.why
                            ? tr(workLock.why, { n: workLock.working })
                            : undefined,
                  open: id => N({ type: 'task', id }),
                  decide: async command => api.task(command),
                  adopt: async command => {
                      if (adopting.current) return;
                      const selected = command.task ? command : quickPromotion(t, rows, command);
                      if (!selected) throw Error(tr('promote.unavailable'));
                      adopting.current = true;
                      try {
                          const id = await api.task(selected);
                          if (!id) throw Error(tr('promote.unavailable'));
                          if (keyRef.current === t.id)
                              setPlanTarget({ thread: t.id, id, revision: (command.revision ?? 0) + 1 });
                      } finally {
                          adopting.current = false;
                      }
                  },
              }
            : undefined;
    const peersView = ownTask && taskView(ownTask);
    const peerScope = peersView?.scope;
    const peerStates = peersView?.states;
    const peers =
        ownTask && peerScope
            ? [
                  ...(ownTask.coordinator?.thread
                      ? [
                            {
                                key: 'coordinator',
                                id: ownTask.coordinator.thread,
                                label: tr('board.coordinatorShort'),
                                title: tr('inbox.coordinator'),
                                assignment: undefined,
                            },
                        ]
                      : []),
                  ...peerScope.assignments.flatMap(a => {
                      const id = current(a)?.thread;
                      const group = peerScope.byId.get(a.id)!;
                      const latest = {
                          key: 'a-' + a.id,
                          id,
                          assignment: a.id,
                          label: a.key,
                          title: [group.label, a.key + ' ' + a.title, peerStates!.get(a.id)!.label].join(
                              ' · ',
                          ),
                      };
                      // A prior attempt can be selected from its history. Keep that thread
                      // alongside (not in place of) the active attempt and its requests.
                      if (t?.assignment !== a.id || t.id === id) return [latest];
                      const prior = a.attempts.filter(r => r.thread === t.id).at(-1);
                      return [
                          latest,
                          {
                              key: 'prior-' + a.id,
                              id: t.id,
                              assignment: undefined,
                              label:
                                  a.key +
                                  ' · ' +
                                  (prior ? countText('count.attempt', prior.n) : tr('task.attemptHistory')),
                              title: threadTitle(s.settings.language, s.state, t),
                          },
                      ];
                  }),
              ]
            : [];
    const notices = [
        mode && t?.council && <ModeTag key="mode" mode={mode} />,
        t?.allowCommands && <WorkerCommandStatus key="worker-grant" thread={t} run={act} />,
        t && s.acpCommandThreads?.includes(t.id) && (
            <ChatCommandStatus key="chat-grant" thread={t} run={act} />
        ),
        parent && t && (
            <Tip
                key="parent"
                text={tr('collab.back', { title: threadTitle(s.settings.language, s.state, parent) })}
            >
                <button
                    className="back-to-parent flow-icon"
                    aria-label={tr('collab.back', {
                        title: threadTitle(s.settings.language, s.state, parent),
                    })}
                    data-testid="back-to-parent"
                    onClick={() => {
                        const id = islandMode ? parent.id : (head(s.state, parent.id)?.id ?? parent.id);
                        setFilesOpen(false);
                        setWorkOpen(false);
                        if (t.delegatedFrom) {
                            const job = threadWork(s, parent).find(w => w.worker === t.id);
                            if (job) openWork(job.id, parent.id, id);
                            linkWork({ thread: id, anchor: anchor(parent.id, job?.id ?? t.id) });
                        }
                        N({ type: 'thread', id });
                    }}
                >
                    <Icon name="back" />
                </button>
            </Tip>
        ),
        ownTask && !coordinatorTask && (
            <Tip key="task" text={tr('chat.backToTaskBoard')}>
                <button
                    className="flow-icon"
                    aria-label={tr('chat.backToTaskBoard')}
                    onClick={() => N({ type: 'task', id: ownTask.id })}
                >
                    <Icon name="back" />
                </button>
            </Tip>
        ),
        ownTask && !coordinatorTask && peerScope && (peers.length > 1 || peerScope.multiple) && (
            <span
                key="peers"
                className="peer-switch"
                role="group"
                aria-label={tr('board.switchAssignment')}
                data-testid="peer-switch"
            >
                {peerScope.multiple && (
                    <button
                        className="peer-scope"
                        title={peerScope.previous.join(' · ')}
                        onClick={() => changeScope(ownTask.id, peerScope.next)}
                    >
                        {peerScope.progress} · {peerScope.toggle}
                    </button>
                )}
                {peers.map(x => {
                    const waiting = x.assignment
                        ? peerStates!.get(x.assignment)?.column === 2
                        : s.inbox.some(
                              i =>
                                  i.state === 'open' &&
                                  i.thread === x.id &&
                                  (i.kind === 'approval' || i.kind === 'question'),
                          );
                    return (
                        <button
                            key={x.key}
                            ref={x.id === t!.id ? revealPeer : undefined}
                            aria-pressed={x.id === t!.id}
                            title={x.title}
                            aria-label={waiting ? x.label + ' · ' + tr('inbox.needsAttention') : undefined}
                            onClick={() =>
                                N(
                                    x.id
                                        ? { type: 'thread', id: x.id }
                                        : { type: 'task', id: ownTask.id, assignment: x.assignment },
                                )
                            }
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
    ].filter(Boolean);
    const advisory = agyVersion ? (
        <AgyNotice island={isl} version={agyVersion} alone={!notices.length} />
    ) : null;
    const noticeBar = notices.length ? (
        <div className="chat-notices">
            {notices}
            {advisory}
        </div>
    ) : (
        advisory
    );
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
            workSource ? null : (
                requestCard(k)
            )
        ) : k.kind === 'tool' || k.kind === 'tool-run' || k.kind === 'turbo' ? (
            <ToolCard
                key={k.key}
                title={
                    k.kind === 'tool' && c.d.type === 'subagent' && k.d.id === c.d.origin
                        ? tr('work.call')
                        : undefined
                }
                card={k}
                lang={s.settings.language}
                thread={workSource?.id ?? tid}
            />
        ) : (
            <p className="child-message" key={k.key}>
                {k.d.text}
            </p>
        );
    const workDetail = (id: string) => {
        const c = findWork(workSource ? view(s.logs[workSource.id] ?? []).cards : v.cards, id);
        return c && workDetailRows(c).map(k => childCard(k, c));
    };
    const canCompactWork = (c: Card): boolean => {
        if (!isCompactWork(c)) return false;
        const kids = c.children ?? [];
        if (kids.some(k => (k.kind === 'approval' || k.kind === 'input') && requestOpen(k))) return false;
        if (kids.some(k => k.kind === 'work' && !canCompactWork(k))) return false;
        const w = c.d as WorkItem;
        if (w.worker && t) {
            const info = workerInfo(s, w, t.id);
            if (currentWork(s, t.id, w).status !== 'completed') return false;
            if (info.requests.length || info.child?.allowCommands) return false;
            if (pendingRequest(s.inbox, w.worker)) return false;
            if (workerReport(w, s, t)?.section === 'attention') return false;
        }
        return true;
    };
    // A completed command is evidence unless the user is still following
    // its live output. Keep that exact disclosure mounted until they close it.
    const [inspectedTools, setInspectedTools] = useState<ReadonlySet<string>>(() => new Set());
    useEffect(() => setInspectedTools(keys => (keys.size ? new Set() : keys)), [tid]);
    const inspectTool = React.useCallback((key: string, open: boolean) => {
        setInspectedTools(keys => {
            if (keys.has(key) === open) return keys;
            const next = new Set(keys);
            if (open) next.add(key);
            else next.delete(key);
            return next;
        });
    }, []);
    const conversationCards = useMemo(() => {
        const compact = coordinatorTask && !peerScope?.all;
        const cards = compact ? displayCards.filter(c => c.kind !== 'round') : displayCards;
        const records = activityRows(workRows(cards, canCompactWork), requestOpen, inspectedTools);
        return compact ? coordinatorRows(records, receipts, coordinatorTask.reportTurn) : records;
    }, [
        displayCards,
        inspectedTools,
        receipts,
        peerScope?.all,
        coordinatorTask,
        tid,
        t,
        s.state,
        s.inbox,
        s.settings.islands,
        s.settings.language,
        v.busy,
        v.turn,
        s.busyThreads,
        s.work?.[tid]?.some(w => w.worker) ? s.logs : undefined,
    ]);
    const revealAnchor = workLink?.thread === tid ? workLink.anchor : undefined;
    // Open requests stay in the conversation; the rest of a subagent's steps live in the work panel.
    const workRunCard = (c: Card): React.ReactNode => (
        <WorkRun
            key={c.key}
            jobs={c.children ?? []}
            threadId={tid}
            revealAnchor={revealAnchor}
            renderWork={workCard}
        />
    );
    const workCard = (c: Card): React.ReactNode => {
        const kids = c.children ?? [];
        const nested = kids.filter(k => k.kind === 'work');
        return (
            <WorkRow
                key={c.key}
                w={c.d as WorkItem}
                s={s}
                thread={t!}
                now={now}
                provider={isl.provider}
                open={openWork}
                openWorker={openWorker}
            >
                {kids
                    .filter(k => (k.kind === 'approval' || k.kind === 'input') && requestOpen(k))
                    .map(requestCard)}
                {nested.length > 0 && (
                    <div className="work-nest">
                        {workRows(nested, canCompactWork).map(k =>
                            k.kind === 'work-run' ? workRunCard(k) : workCard(k),
                        )}
                    </div>
                )}
            </WorkRow>
        );
    };
    return (
        <MediaScope
            target={draftKey}
            destination={
                t && !t.council && !t.relayTo
                    ? {
                          recipient: isl.name + ' · ' + recipient,
                          support,
                          council:
                              project && canConvene(t) && !councilActive
                                  ? (original, finishReview) => {
                                        if (keyRef.current !== t.id) throw Error(tr('panel.changed'));
                                        const previous = deliveries.get(t.id) ?? [];
                                        if (!previous.some(item => item.version === original.version)) {
                                            checkBatch(
                                                previous.map(({ image }) => ({ image })),
                                                [{ size: imageBytes(original.image) }],
                                            );
                                            setDeliveries(
                                                new Map(deliveries).set(t.id, [...previous, original]),
                                            );
                                        }
                                        setCouncilDialog({
                                            origin: t.id,
                                            question: discussion(t.id),
                                            finishReview,
                                        });
                                    }
                                  : undefined,
                          add(part) {
                              if (draftKey !== keyRef.current || editing.current.has(draftKey))
                                  throw Error(tr('panel.changed'));
                              if ('image' in part && support === false) throw Error(tr('attach.unsupported'));
                              checkBatch(
                                  drafts.parts(draftKey),
                                  imagesIn([part]).map(img => ({ size: imageBytes(img) })),
                                  1,
                              );
                              drafts.attach(draftKey, part);
                              returnToComposer();
                          },
                      }
                    : undefined
            }
        >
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
                                    {statusChip}
                                    {workChip}
                                    {usageChip}
                                    {verifyButton}
                                    {filesButton}
                                    <button
                                        className="chip"
                                        {...actions(t.id)}
                                        aria-label={tr('polish.menu')}
                                        onClick={e => launchMenu(t.id, e.currentTarget)}
                                    >
                                        <Icon name="more" />
                                    </button>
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
                                <SidebarIcon />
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
                                    <span>
                                        {t
                                            ? threadTitle(s.settings.language, s.state, t)
                                            : tr('chat.conversationWorkspace')}
                                    </span>
                                    {t && (
                                        <button
                                            className="subtle"
                                            aria-label={tr('chat.rename')}
                                            title={tr('chat.rename')}
                                            onClick={() => R(t.id)}
                                        >
                                            <svg
                                                width="14"
                                                height="14"
                                                viewBox="0 0 16 16"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="1.5"
                                                aria-hidden="true"
                                            >
                                                <path d="M2 14l1-4 8.5-8.5 3 3L6 13zM10 3l3 3" />
                                            </svg>
                                        </button>
                                    )}
                                </h1>
                            )}
                            {project && (
                                <span
                                    className="path"
                                    title={[
                                        isl.name,
                                        modelName || tr('chat.defaultModel'),
                                        project.name,
                                        project.path,
                                    ].join('\n')}
                                >
                                    <IslandIcon s={s} island={isl} />
                                    <span>{isl.name}</span>
                                    {modelName && <span>{tr('punct.dot') + modelName}</span>}
                                    <ProjectName name={tr('punct.dot') + project.name} />
                                </span>
                            )}
                        </div>
                        <div className="heading-actions">
                            {statusChip}
                            {workChip}
                            {filesButton}
                            {verifyButton}
                            {usageChip}
                            {t && (
                                <button
                                    title={tr('chat.focus') + ' (Ctrl+Shift+F)'}
                                    aria-label={tr('chat.focus')}
                                    onClick={() => setFocus(true)}
                                >
                                    <Icon name="focus" />
                                    <span className="action-label">{tr('chat.focus')}</span>
                                </button>
                            )}
                            {project && (
                                <Tip text={tr('chat.newThread')}>
                                    <button
                                        className="new-thread"
                                        aria-label={tr('chat.newThread')}
                                        onClick={() => act(() => start(isl.id))}
                                    >
                                        <Icon name="plus" />
                                    </button>
                                </Tip>
                            )}
                            {t && (
                                <button
                                    className="heading-menu"
                                    {...actions(t.id)}
                                    aria-label={tr('polish.menu')}
                                    title={tr('polish.menu')}
                                    onClick={e => launchMenu(t.id, e.currentTarget)}
                                >
                                    <Icon name="more" />
                                </button>
                            )}
                        </div>
                    </div>
                    {noticeBar}
                </header>
            )}
            {(focusOn || islandMode) && noticeBar}
            {coordinatorTask && planContext && t && (
                <PromotionBar
                    key={coordinatorTask.id}
                    task={coordinatorTask}
                    thread={t}
                    s={s}
                    plans={chatPlans}
                    answer={id => {
                        F(id);
                        N({ type: 'inbox' });
                    }}
                    login={login}
                    locked={planContext.locked}
                    adopt={planContext.adopt}
                    open={(assignment, evidence) =>
                        N({ type: 'task', id: coordinatorTask.id, assignment, evidence })
                    }
                    unsent={() => drafts.read(tid)}
                />
            )}
            {t && promoting && !ownTask && (
                <PromoteThread
                    key={t.id}
                    thread={t}
                    islandName={isl.name}
                    draftRef={promoting.draft}
                    events={rows}
                    locked={
                        !lock
                            ? tr('promote.unavailable')
                            : lock.why
                              ? tr(lock.why, { n: lock.working })
                              : undefined
                    }
                    close={() => closePromotion(t.id)}
                    created={id => {
                        closePromotion(t.id);
                        // Keep the dedicated council-to-board handoff. Ordinary promotions stay in chat.
                        if (promoting.fromCouncil && keyRef.current === t.id) N({ type: 'task', id });
                    }}
                />
            )}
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
                                    defaultCollapsed={before.length >= 2}
                                    forceOpen={
                                        jump === 'seg:' + x.id ||
                                        (!!revealAnchor && revealAnchor.startsWith('work-' + x.id + '-')) ||
                                        (!!jump && (s.logs[x.id] ?? []).some(e => e.turnId === jump))
                                    }
                                    menu={(id, el) => {
                                        const rect = el.getBoundingClientRect();
                                        M({ id, el, x: rect.left, y: rect.bottom, earlier: true });
                                    }}
                                    worker={w => (
                                        <WorkCard
                                            w={w}
                                            s={s}
                                            thread={x.id}
                                            open={() => openWork(w.id, x.id)}
                                            now={now}
                                            provider={
                                                s.settings.islands.find(i => i.id === x.island)?.provider ??
                                                isl.provider
                                            }
                                            openWorker={openWorker}
                                        />
                                    )}
                                    tool={(c, thread) => (
                                        <ToolCard card={c} lang={s.settings.language} thread={thread} />
                                    )}
                                />
                                <RelayImages events={s.logs[x.id]} thread={x.id} />
                                <Tear s={s} from={x} to={before[n + 1] ?? t!} />
                            </React.Fragment>
                        ))}
                        {!conversationCards.length && !before.length ? (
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
                            conversationCards.map(function renderCard(c): React.ReactNode {
                                const d = c.d;
                                if (c.kind === 'turn-evidence')
                                    return (
                                        <TurnEvidence key={c.key}>{c.children?.map(renderCard)}</TurnEvidence>
                                    );
                                if (c.kind === 'round' && coordinatorTask)
                                    return (
                                        <div key={c.key} className="round-marker" data-testid="round-marker">
                                            <button
                                                type="button"
                                                onClick={() => N({ type: 'task', id: coordinatorTask.id })}
                                            >
                                                {d.text} · {tr('chat.backToTaskBoard')}
                                            </button>
                                        </div>
                                    );
                                if (c.kind === 'compaction') return <CompactionLine key={c.key} data={d} />;
                                if (c.kind === 'activity-log')
                                    return (
                                        <ActivityLog
                                            key={c.key}
                                            card={c}
                                            thread={tid}
                                            lang={s.settings.language}
                                            request={requestCard}
                                        />
                                    );
                                if (c.kind === 'turbo')
                                    return <AutoRecord key={c.key} card={c} lang={s.settings.language} />;
                                if (c.kind === 'plan') {
                                    if (d.removed) return null;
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
                                            <Markdown thread={tid} text={d.text || ''} />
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
                                if (c.kind === 'work-run') return workRunCard(c);
                                if (c.kind === 'auto')
                                    return (
                                        <div className="auto-divider" key={c.key}>
                                            {tr('work.auto')}
                                        </div>
                                    );
                                if (c.kind === 'message') {
                                    if (d.auto === 'relay' && before.length) return null;
                                    const avatar = avatarKeys.has(c.key);
                                    const turn = c.key.split(':')[0];
                                    const ask =
                                        d.questions &&
                                        !d.answered &&
                                        d.turn === v.turn &&
                                        !t?.relayTo &&
                                        !t?.council;
                                    const receipt = d.role === 'user' ? receipts.get(turn) : undefined;
                                    return (
                                        <TurnMessage
                                            key={c.key}
                                            thread={tid}
                                            id={c.key}
                                            name={isl.name}
                                            role={d.role}
                                            text={d.text}
                                            auto={d.auto}
                                            steer={d.steer}
                                            state={d.state}
                                            character={avatar ? figures?.(turn) : undefined}
                                            anim={
                                                avatar ? (c.key === lastAgent ? liveAnim : 'idle') : undefined
                                            }
                                            turn={d.turn ?? turn}
                                            images={d.images}
                                            imageRoot={imageRoot}
                                            questions={d.questions}
                                            answer={ask ? text => submit(text, true, d.seq) : undefined}
                                            receipt={receipt}
                                            plans={c.plans}
                                            planContext={c.plans?.length ? planContext : undefined}
                                        />
                                    );
                                }
                                if (c.kind === 'tool' || c.kind === 'tool-run') {
                                    if (
                                        stepProgress &&
                                        c.kind === 'tool' &&
                                        Array.isArray(c.d.todos) &&
                                        c.d.id === stepProgress.id &&
                                        (!v.turn || c.key.startsWith(v.turn + ':'))
                                    )
                                        return null;
                                    return (
                                        <TurnTool
                                            key={c.key}
                                            onInspect={inspectTool}
                                            card={c}
                                            lang={s.settings.language}
                                            thread={tid!}
                                        />
                                    );
                                }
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
                                                {d.resume &&
                                                    t &&
                                                    !t.council &&
                                                    !t.role &&
                                                    !t.relayTo &&
                                                    !v.busy && (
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
                                const turn = c.key.slice(4);
                                return (
                                    <TurnReceipt
                                        key={c.key}
                                        turn={turn}
                                        reason={
                                            isl.preset === 'deepseek' &&
                                            d.reasonMsg?.code === 'agents.checkKey'
                                                ? tr('modes.keyNeeded')
                                                : d.reason === 'budget'
                                                  ? budgetLabel(d.budget)
                                                  : localText(s.settings.language, d, 'reason')
                                        }
                                        status={d.status}
                                        usage={d.usage}
                                        cost={costs.get(turn)}
                                        resume={
                                            d.status === 'interrupted' &&
                                            c.key === lastEnd &&
                                            !v.busy &&
                                            t &&
                                            !t.council &&
                                            !t.relayTo
                                                ? resumeStable
                                                : undefined
                                        }
                                        changes={islandMode ? undefined : changes}
                                        checkpoints={api.checkpoints}
                                    />
                                );
                            })
                        )}
                        {t &&
                            councils.map(c => {
                                const card = (
                                    <CouncilCard
                                        key={c.id}
                                        s={s}
                                        c={c}
                                        open={id => N({ type: 'thread', id })}
                                        fill={value => {
                                            drafts.append(c.origin, value);
                                            adoptedDraft.current = {
                                                thread: c.origin,
                                                text: drafts.read(c.origin),
                                                council: { id: c.id, round: c.round },
                                            };
                                            if (keyRef.current === c.origin) {
                                                follow.current = true;
                                                bottom.current?.scrollIntoView({ block: 'end' });
                                            }
                                        }}
                                        promote={
                                            canStageWork &&
                                            !workLock?.why &&
                                            !promoting &&
                                            !ownTask?.councilSources?.includes(c.id)
                                                ? (goal, seat) =>
                                                      stageWorkDialog(goal, {
                                                          id: c.id,
                                                          round: c.round,
                                                          seat,
                                                      })
                                                : undefined
                                        }
                                    />
                                );
                                return (c.phase === 'adopted' || c.phase === 'stopped') &&
                                    (rows.at(-1)?.at ?? 0) > (c.decision?.at ?? c.createdAt) ? (
                                    <details key={c.id}>
                                        <summary>
                                            {tr('council.title')} · {c.question.slice(0, 100)}
                                        </summary>
                                        {card}
                                    </details>
                                ) : (
                                    card
                                );
                            })}
                        <div ref={bottom} />
                    </section>
                    {t?.council && <footer>{tr('council.transcript')}</footer>}
                    {!t?.council && (project || islandMode) && (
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
                            <StepSummary progress={stepProgress} threadId={tid} turnId={v.turn} />
                            <div
                                className="compose"
                                onPaste={e => {
                                    if (e.clipboardData.files.length) {
                                        e.preventDefault();
                                        void addFiles(Array.from(e.clipboardData.files));
                                    }
                                }}
                                onDragOver={e => {
                                    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                                }}
                                onDrop={e => {
                                    if (!e.dataTransfer.files.length) return;
                                    e.preventDefault();
                                    void addFiles(Array.from(e.dataTransfer.files));
                                }}
                            >
                                {(turbo || mode === 'full') && (
                                    <AccessNotice key={isl.id + mode} turbo={turbo} />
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
                                    {!compactActivity && (
                                        <>
                                            <StatusDot
                                                {...(needsKey
                                                    ? { tone: 'wait' as const }
                                                    : toneOfThread(watch ?? { state: 'idle' }))}
                                            />
                                            {paused ? (
                                                <button
                                                    type="button"
                                                    className="pause-toggle"
                                                    aria-expanded={optionsOpen}
                                                    aria-controls="chat-options"
                                                    onClick={toggleOptions}
                                                    title={tr('modes.options')}
                                                >
                                                    <span
                                                        className="status-text"
                                                        aria-live={paused.resetOnce ? 'polite' : undefined}
                                                    >
                                                        {pauseStatus(s, paused, now)}
                                                    </span>
                                                    <Icon name="chevron" />
                                                </button>
                                            ) : (
                                                <span className="status-text">
                                                    {needsKey
                                                        ? tr(authHint)
                                                        : watch &&
                                                            (t?.relayTo ||
                                                                v.busy ||
                                                                watch.code === 'watch.background' ||
                                                                watch.state === 'approval' ||
                                                                watch.state === 'question' ||
                                                                watch.state === 'stopped' ||
                                                                watch.state === 'limit' ||
                                                                watch.state === 'done' ||
                                                                v.cards.at(-1)?.d.reason === 'budget')
                                                          ? watch.label
                                                          : v.activity}
                                                </span>
                                            )}
                                        </>
                                    )}
                                    {islandMode && dsh && t && <small>{L.ctx}</small>}
                                    {context.percent != null && (
                                        <span className="context-used" data-testid="context-used">
                                            {tr('compact.used', { pct: percentage(context.percent) })}
                                        </span>
                                    )}
                                </div>
                                <AttachmentTray
                                    parts={parts}
                                    support={support}
                                    busy={v.busy}
                                    recipient={isl.name + ' · ' + recipient}
                                    remove={part => drafts.detach(draftKey, [part])}
                                    reference={(part, path) => {
                                        if ('quote' in part) return;
                                        const file =
                                            'image' in part
                                                ? { name: part.image.name, size: imageBytes(part.image) }
                                                : part.file;
                                        drafts.detach(draftKey, [part]);
                                        drafts.attach(draftKey, {
                                            file: { name: file.name, size: file.size, path },
                                            thread: 'file' in part ? part.thread : undefined,
                                        });
                                        setFeedback(undefined);
                                    }}
                                    revisit={(q, thread) => {
                                        const source = s.state.threads.find(
                                            x => x.id === thread && !removalPending(s.state, x.id),
                                        );
                                        if (!source)
                                            return setFeedback({
                                                key: draftKey,
                                                message: tr('panel.changed'),
                                                error: true,
                                            });
                                        if (thread !== tid) openThread(source);
                                        setFilesTarget({ thread, path: q.path, line: q.start, turn: q.turn });
                                        setWorkOpen(false);
                                        setFilesOpen(true);
                                    }}
                                />
                                <DraftNotice {...composer} />
                                <DraftInput
                                    {...composer}
                                    composition={composition}
                                    flush={flushDraft}
                                    change={changeDraft}
                                    commands={commands}
                                    local={localStable}
                                    feedback={feedback?.key === draftKey ? feedback : undefined}
                                />
                                <div className="controls">
                                    <AttachButton add={addFiles} />
                                    <div className="collab-entry" title={tr('collab.menu')}>
                                        <Icon name="branch" />
                                        <Collaborate
                                            s={s.settings}
                                            access={delegationAccess(isl.provider, opts, t?.workerAccess)}
                                            openTea={
                                                t &&
                                                canStartTea(t) &&
                                                opts.permission !== 'read' &&
                                                opts.mode !== 'plan' &&
                                                !removalPending(s.state, t.id)
                                                    ? () => setTeaDialog({ source: t.id })
                                                    : undefined
                                            }
                                            openCouncil={
                                                project && (!t || canConvene(t)) ? openCouncil : undefined
                                            }
                                            active={councilActive}
                                            promote={
                                                canStageWork && !promoting
                                                    ? () => {
                                                          const adopted = adoptedDraft.current;
                                                          const draft = drafts.read(tid);
                                                          stageWorkDialog(
                                                              discussion(tid),
                                                              adopted?.thread === tid &&
                                                                  adopted.text === draft
                                                                  ? adopted.council
                                                                  : undefined,
                                                          );
                                                      }
                                                    : undefined
                                            }
                                            locked={
                                                workLock?.why
                                                    ? tr(workLock.why, { n: workLock.working })
                                                    : undefined
                                            }
                                        />
                                    </div>
                                    {!islandMode && (
                                        <select
                                            aria-label={tr('chat.island')}
                                            title={isl.name}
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
                                    <button
                                        className="access-toggle"
                                        data-testid="access-toggle"
                                        data-mode={mode ?? 'ask'}
                                        aria-label={accessTitle}
                                        title={accessTitle}
                                        aria-expanded={optionsOpen}
                                        aria-controls="chat-options"
                                        onClick={() => {
                                            focusAccess.current = true;
                                            setExpandedOptions(prev => ({ ...prev, [isl.id]: true }));
                                        }}
                                    >
                                        <Icon
                                            name={
                                                mode
                                                    ? accessIcons[mode]
                                                    : isl.provider === 'acp' && !dsh
                                                      ? 'info'
                                                      : 'ask'
                                            }
                                        />
                                        <span>{access}</span>
                                    </button>
                                    <Tip text={optionSummary}>
                                        <button
                                            className="chip options-toggle"
                                            aria-description={
                                                changedOptions ? tr('chat.optionsChanged') : undefined
                                            }
                                            aria-label={tr('modes.options')}
                                            aria-expanded={optionsOpen}
                                            aria-controls="chat-options"
                                            onClick={toggleOptions}
                                        >
                                            {paused && <Icon name="clock" />}
                                            {wantsFast && fastAvailable && (
                                                <strong className="fast-mark">Fast</strong>
                                            )}
                                            <span className="options-name">{tr('modes.options')}</span>
                                            <span className="options-summary">
                                                {[modelName || tr('chat.defaultModel'), effortTitle].join(
                                                    ' · ',
                                                )}
                                            </span>
                                            {!optionsOpen && changedOptions && (
                                                <span
                                                    className="option-dot"
                                                    role="img"
                                                    aria-label={tr('chat.optionsChanged')}
                                                />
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
                                    {v.busy ? (
                                        <div className="turn-actions">
                                            {isl.provider === 'acp' ? (
                                                <Tip text={tr('work.noSteer')}>
                                                    <span className="no-steer" tabIndex={0}>
                                                        <SendButton
                                                            {...composer}
                                                            disabled
                                                            label={tr(v.auto ? 'work.queued' : 'work.steer')}
                                                        />
                                                    </span>
                                                </Tip>
                                            ) : (
                                                <SendButton
                                                    {...composer}
                                                    hasExtras={!!parts.length}
                                                    disabled={cannotSendImages}
                                                    label={tr(v.auto ? 'work.queued' : 'work.steer')}
                                                />
                                            )}
                                            <button className="stop" onClick={() => act(() => api.stop(tid))}>
                                                <Icon name="stop" /> {tr('chat.stop')}
                                            </button>
                                        </div>
                                    ) : (
                                        <SendButton
                                            {...composer}
                                            hasExtras={!!parts.length}
                                            disabled={!project || cannotSendImages}
                                            label={tr('chat.send')}
                                            sendIcon
                                        />
                                    )}
                                </div>
                                <div
                                    id="chat-options"
                                    ref={optionsPanel}
                                    hidden={!optionsOpen}
                                    className="controls option-fields"
                                >
                                    {paused && (
                                        <Pause
                                            key={paused.id}
                                            s={s}
                                            t={paused}
                                            act={act}
                                            go={id => N({ type: 'thread', id })}
                                        />
                                    )}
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
                {workOpen && workThread && (
                    <WorkPanel
                        key={workThread.id}
                        s={s}
                        thread={workThread}
                        provider={workIsland?.provider ?? isl.provider}
                        now={now}
                        selected={picked?.thread === workThread.id ? picked.id : undefined}
                        locate={picked?.locate}
                        select={id => selectWork(workThread.id, id)}
                        history={histories[workThread.id]}
                        setHistory={next => setHistories(prev => ({ ...prev, [workThread.id]: next }))}
                        openTask={({ task, assignment }) => N({ type: 'task', id: task, assignment })}
                        answer={id => {
                            F(id);
                            N({ type: 'inbox' });
                        }}
                        reveal={id => {
                            setWorkOpen(false);
                            linkWork({ thread: tid, anchor: anchor(workThread.id, id) });
                        }}
                        close={() => setWorkOpen(false)}
                        detail={workDetail}
                        openThread={openWorker}
                    />
                )}
                {filesOpen && !workOpen && t && (
                    <FilesPanel
                        key={t.id}
                        s={s}
                        thread={t}
                        target={filesTarget?.thread === t.id ? filesTarget : undefined}
                        quote={t.council ? undefined : quote}
                        attachImage={t.council ? undefined : attachImage}
                        attachFile={t.council ? undefined : attachFile}
                        close={() => setFilesOpen(false)}
                        full={filesFull}
                        setFull={setFilesFull}
                    />
                )}
            </div>
        </MediaScope>
    );
}
