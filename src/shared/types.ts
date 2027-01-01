import { tr } from './i18n';
import type { Task, Command, SummaryRequest, TaskSummary } from './tasks';
export type Provider = 'codex' | 'claude' | 'acp';
export type Permission = 'read' | 'ask' | 'full';
export type Decision = 'allow' | 'session' | 'deny';
export interface Options {
    // An explicit per-chat speed request, independent of reasoning effort and access.
    fast?: true;
    mode?: string;
    budget?: number | null;
    model: string;
    effort: string;
    permission: Permission;
}
// Keep the requested access separate from the selected island's effective permission.
// ACP Turbo answers approval requests; it is not consent to unrestricted native access.
export type RelayAccess = Permission | 'turbo';
export interface RelayDraft {
    text: string;
    appendix: string;
    island: string;
    access: RelayAccess;
    options: Options;
}
export function relayOptions(access: RelayAccess, target: Island, supported: readonly string[]): Options {
    // A destination without read-only support is ineligible, never an upgrade to ask.
    const full = access === 'full' || (access === 'turbo' && target.provider === 'acp');
    return {
        permission: access === 'read' ? 'read' : full && supported.includes('full') ? 'full' : 'ask',
        model: target.model,
        effort: target.effort,
        budget: target.turnBudget?.[target.effort] ?? null,
    };
}
// A pasted draft or a note added after its paths must not leave a second copy in the editable body.
export function relayBody(text: string, appendix: string) {
    return appendix ? text.replaceAll(appendix, '').replaceAll(appendix.trimStart(), '') : text;
}
export interface Island {
    proxyMode?: import('./cli-proxy').ProxyMode;
    // New chats only. ACP uses defaultMode (including Turbo) instead.
    defaultPermission?: Permission;
    defaultMode?: string;
    // Absent until the first roster edit. The owner is first; dispatch still uses model/workerModel.
    residents?: import('./residents').Resident[];
    // Full catalog ID for new CoopLand workers.
    workerModel?: string;
    // Codex only. false: its workers run without the user's own Codex memory. Absent means on.
    workerMemory?: boolean;
    purpose?: string;
    preset?: string;
    character?: string;
    // Absent: provider mark. Otherwise the resident or a local 48px PNG thumbnail.
    sidebarIcon?: string;
    theme?: string;
    room?: string;
    id: string;
    name: string;
    provider: Provider;
    args: string[];
    exe: string;
    home: string;
    model: string;
    effort: string;
    quietMinutes: Record<string, number>;
    turnBudget?: Record<string, number | null>;
    idleMinutes: number;
}
export const themes = ['island', 'system', 'light', 'dark'] as const,
    textSizes = [13, 14, 16, 18] as const;
export type Theme = (typeof themes)[number];
export type TextSize = (typeof textSizes)[number];
export interface Settings {
    collab?: import('./collab').CollabSettings;
    onboarded: boolean;
    mode: 'island' | 'agent';
    float: { enabled: boolean; when: 'hidden' | 'always'; x?: number; y?: number };
    islandView: { scale: 1 | 2 | 3 };
    appearance?: { theme: Theme; textSize: TextSize };
    language: import('./i18n').Lang;
    checkpoints: import('./checkpoints').Config;
    islands: Island[];
    budgetAction?: 'warn' | 'stop';
    quota?: typeof import('./quota').quotaDefaults;
    prices?: import('./quota').Price[];
    rawDays: number;
    loopRepeats: number;
    notify: { sound: boolean; dnd: boolean; closeToTray: boolean; trayHintShown: boolean };
}
export interface Project {
    id: string;
    path: string;
    name: string;
    // 24b: set only from Settings › Projects (IPC projectVerify), never by an agent tool.
    verify?: import('./verify').VerifyConfig;
    // Extra folders the AI may read and write as part of the project (IPC projectExtra only).
    extra?: string[];
}
export const firstThreadTitle = (prompt: string) => Array.from(prompt.trim()).slice(0, 40).join('');
export interface ExternalActions {
    list: boolean;
    view: boolean;
    resume: boolean;
    fork: boolean;
    handoff: true;
}
export type ExternalMode = 'resume' | 'fork';
export interface ExternalRow {
    id: string;
    title: string;
    cwd: string;
    updatedAt?: number;
    model?: string;
    activity: 'idle' | 'active' | 'approval' | 'input' | 'unknown';
    linked?: { id: string; archived: boolean; busy: boolean };
}
export interface ExternalPage {
    actions: ExternalActions;
    version?: string;
    rows: ExternalRow[];
    more: boolean;
}
export interface ExternalHistory {
    messages: { role: 'user' | 'assistant'; text: string }[];
    clipped: boolean;
}
export interface ExternalChoice {
    mode: ExternalMode;
    remoteId: string;
    confirmed: true;
    model?: string;
}
// Only the main process supplies provider identity, cwd, cursor, history and the new binding.
export interface ExternalApi {
    open(ticket: string, project: string, island: string): Promise<ExternalPage>;
    more(ticket: string): Promise<ExternalPage>;
    identify(ticket: string, session: string): Promise<ExternalPage>;
    view(ticket: string, session: string): Promise<ExternalHistory>;
    attach(ticket: string, choice: ExternalChoice): Promise<Thread>;
    handoff(project: string, source: string, destination: string): Promise<Thread>;
    cancel(ticket: string): Promise<void>;
}
export interface ExternalOrigin {
    provider: Provider;
    preset?: string;
    island: string;
    // Configuration fingerprints, never a credential or account identifier.
    identity: string;
    binding: string;
    remoteId?: string;
    forkedFromId?: string;
    attachMode: ExternalMode | 'handoff';
    sourceTitle: string;
    sourceUpdatedAt?: number;
    sourceCwd: string;
    sourceModel?: string;
    actualModel?: string;
    attachedAt: number;
    historyMode: 'unavailable' | 'replayed' | 'truncated';
    checkpointStartSeq: 1;
    usageBaselineState: 'unknown' | 'captured' | 'not_applicable';
    originBaselineTokens?: Counts;
}
export interface Thread {
    externalOrigin?: ExternalOrigin;
    // Existing MCP draft receipts. Submission is not approval.
    taskRequests?: {
        key: string;
        digest: string;
        task: string;
        revision: number;
        submitted: boolean;
        // Only active-board operations carry a decision. Never store raw request IDs or plan text.
        assignment?: string;
        state?: 'pending_confirmation' | 'applied' | 'cancelled' | 'modified';
    }[];
    delegationId?: string;
    council?: { id: string; origin: string };
    delegatedFrom?: { thread: string; turn: string; depth: number };
    // The extra-folder list this conversation was last told (Codex and ACP), so it is told again only on a change.
    extraTold?: string;
    workerEndedTurn?: string;
    workerAccess?: Permission;
    // Ordinary commands for this delegated thread only, until stopped or archived.
    allowCommands?: true;
    workerReadTurn?: string;
    workerReports?: WorkerReport[];
    workerQueue?: string[];
    archivedAt?: number;
    // Sidebar preference only. A newer attempt on the same thread must not inherit it.
    hiddenAttempt?: string;
    id: string;
    project: string;
    island: string;
    title: string;
    titleMsg?: import('./i18n').Msg;
    titleIsCustom?: true;
    task?: string;
    assignment?: string;
    role?: 'coordinator';
    remote?: string;
    // Codex: its last turn ran in Plan mode, so the next turn names the default mode to leave it.
    codexPlan?: true;
    options: Options;
    resumeHold?: { turn: string; reason: 'unknown' | 'attempts' | 'blocked' };
    resetOnce?: { turn: string; at: number; state: 'armed' | 'checking' | 'queued'; timed?: true };
    autoResume?: boolean;
    relayFrom?: { thread: string; turn: string };
    relayTo?: string;
    baseline?: Counts;
    lastCostUsd?: number;
}
export interface State {
    // Opaque source -> hold generation. No credentials or paths.
    loginHolds?: Record<string, string>;
    pendingRemoval?: string; // Old stores record the first outstanding deletion here.
    morePendingRemovals?: string[];
    receipts?: import('./flow').Receipt[];
    projects: Project[];
    threads: Thread[];
    tasks: Task[];
}
export const keys = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'] as const;
export type Counts = Record<(typeof keys)[number], number>;
export const zero = (): Counts => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });
export const plus = (a: Counts, b: Counts, sign = 1): Counts =>
    Object.fromEntries(keys.map(k => [k, Math.max(0, (a[k] ?? 0) + sign * (b[k] ?? 0))])) as Counts;
export type Kind =
    | 'notice'
    | 'verify'
    | 'permission.auto'
    | 'work.updated'
    | 'steer'
    | 'call'
    | 'checkpoint'
    | 'restore'
    | 'turn.started'
    | 'turn.ended'
    | 'message.delta'
    | 'message.done'
    | 'reasoning.delta'
    | 'tool.started'
    | 'tool.updated'
    | 'tool.output'
    | 'tool.done'
    | 'plan'
    | 'input.requested'
    | 'input.resolved'
    | 'approval.requested'
    | 'approval.resolved'
    | 'usage'
    | 'context'
    | 'compaction'
    | 'compaction.detail'
    | 'rateLimit'
    | 'activity'
    | 'model'
    | 'instructions'
    | 'error';
export interface Event {
    folded?: number[];
    foldedCount?: number;
    // In-memory only. Interior live estimates of a closed turn (see log-memory).
    estimateSamples?: number[];
    seq: number;
    at: number;
    threadId: string;
    turnId?: string;
    kind: Kind;
    data: Record<string, any>;
}
export type Emit = (kind: Kind, data: Event['data']) => void;
// Evidence, not permission. Absent fields mean unknown (including pre-capability caches).
export type CapabilityState = 'available' | 'unsupported' | 'unknown' | 'failed' | 'stale';
export type CapabilitySource =
    | 'codex-model-list'
    | 'claude-initialize'
    | 'agy-models'
    | 'acp-initialize'
    | 'acp-config'
    | 'acp-variant'
    | 'grok-models'
    | 'acp-combinations'
    | 'provider-event'
    | 'cli-flag';
export interface CapabilityEvidence {
    reason?: 'unrecognized';
    state: CapabilityState;
    source?: CapabilitySource;
    at?: number;
}
export type ProviderFeature =
    | 'model'
    | 'effort'
    | 'tools'
    | 'cancel'
    | 'resume'
    | 'permission'
    | 'mcp'
    | 'images'
    | 'plan'
    | 'usage'
    | 'context'
    | 'cost'
    | 'limits';
export type ProviderCapabilities = Partial<Record<ProviderFeature, CapabilityEvidence>>;
export interface AcpInfo {
    capabilities?: ProviderCapabilities;
    // A live handshake, never authorization for a later picker connection.
    sessionCapabilities?: Record<'list' | 'resume' | 'fork' | 'load' | 'close', boolean>;
    images?: boolean;
    version?: string;
    tier?: string;
    cached?: boolean;
    defaults: Record<string, string>;
    modes: { value: string; name: string }[];
    models: Snapshot['models'][string];
}
export interface Snapshot {
    environments?: Record<string, import('./task-preflight').Environment>;
    /** Timings only, supplied once to the main window. Never saved or sent to providers. */
    startup?: {
        journals: number;
        readMs: number;
        historyMs: number;
        cleanupMs: number;
        storeMs: number;
        serviceMs: number;
    };
    externalSessions?: true;
    // Volatile local grants, never restored from a saved thread or its journal.
    acpSessions?: Record<string, AcpInfo>;
    acpCommandThreads?: string[];
    lastContact?: Record<string, number>;
    councils?: import('./council').Council[];
    // Absent until discovery. An empty list is a real reply, not a reason to offer fallback commands.
    slashCommands?: Record<string, import('./slash').SlashCommand[]>;
    // Always present in Service snapshots; optional for older snapshots and offline projections.
    work?: Record<string, import('./work').WorkItem[]>;
    removedUsage?: import('./history').TurnRow[];
    islandFirstSeen?: Record<string, number>;
    acp?: Record<string, AcpInfo>;
    // Live turn reservations and preparations in this process. A journal alone cannot indicate a lock.
    busyThreads?: string[];
    checkpointQueue?: string[];
    checkpointRevision?: number;
    state: State;
    settings: Settings;
    quota?: Record<string, import('./quota').Quota>;
    quotaHolds?: string[];
    quotaWakeups?: import('./quota').QuotaWakeup[];
    quotaWakeDisabled?: string[];
    timedResumeIslands?: string[];
    loginBlocked?: string[];
    delegationQueue?: import('./task-recovery').QueueEntry[];
    activeServers?: string[];
    inbox: InboxItem[];
    minuteMs: number;
    waits: Record<string, number>;
    logs: Record<string, Event[]>;
    modelStatus?: Record<string, { at?: number; failed?: boolean; loading?: boolean; loadingModel?: string }>;
    // Verification ids queued or running in this App session. A stored running row without its id here was interrupted.
    verifying?: string[];
    verifyingThreads?: string[];
    // 24c: the CLI version each island last reported (handshake or the settings check), by island id.
    cliVersions?: Record<string, import('./cli-versions').SeenVersion>;
    // Codex collaboration modes per island (plan, default), from collaborationMode/list; none on an older Codex.
    codexModes?: Record<string, string[]>;
    // F2: decor bought on the 生活 page, by island (life.json). For the island drawing; coins are never in a snapshot.
    placements?: import('./life').Placement[];
    models: Record<
        string,
        {
            agentId?: string;
            capabilities?: ProviderCapabilities;
            // Isolated ACP discovery is a candidate, never proof of a live selection.
            acpCatalog?: true;
            acpCatalogVersion?: string;
            resolvedModel?: string;
            fastTier?: 'priority' | 'fast';
            images?: boolean;
            description?: string;
            group?: string;
            groupName?: string;
            model: string;
            name?: string;
            defaultEffort?: string;
            efforts: string[];
            default: boolean;
        }[]
    >;
}
// Main document only. Not a partial Snapshot: recover every journal before
// applying queued updates or handing the data to any projection.
export type BootSnapshot = Omit<Snapshot, 'logs'> & {
    journals: Record<string, (Event | number | string | undefined | Event['data'])[]>;
};
export type Update =
    | { stream: Event[] }
    | { float: 'shown' | 'hidden' }
    | { clock: number; lastContact?: Record<string, number> }
    | { navigate: Target }
    | {
          event: Event;
      }
    | {
          index: Omit<Snapshot, 'logs'>;
      };
export type FloatTarget = { type: 'thread'; id: string } | { type: 'inbox' };
/** Bytes in the data folder, grouped by what each top-level folder holds. */
export type StorageUsage = {
    checkpoints: number;
    conversations: number;
    raw: number;
    cache: number;
    other: number;
    total: number;
};
export type StorageInfo = {
    root: string;
    /** Set by COOPLAND_DATA: the folder cannot be moved from the app. */
    fixed: boolean;
    /** Target of a move that is copied at the next start. */
    pending?: string;
    failed?: {
        to: string;
        reason: 'source' | 'nested' | 'notEmpty' | 'incomplete' | 'error';
        detail?: string;
    };
    /** The folder the data was copied from, kept until the user deletes it. */
    previous?: { path: string; bytes: number };
    usage: StorageUsage;
};
export interface StorageAPI {
    info(): Promise<StorageInfo>;
    move(): Promise<StorageInfo>;
    cancelMove(): Promise<StorageInfo>;
    restart(): Promise<void>;
    removeOld(): Promise<StorageInfo>;
    forgetOld(): Promise<StorageInfo>;
    dismissFailure(): Promise<StorageInfo>;
    clearCache(): Promise<StorageInfo>;
    reveal(): Promise<void>;
}
// Windows only: the PowerShell 7 that Codex and Claude Code will pick up, or null when only Windows PowerShell 5.1 is there.
export interface ShellInfo {
    pwsh: { path: string; version?: string } | null;
}
export type WindowStage =
    'entry' | 'snapshot' | 'slow' | 'snapshot-failed' | 'rendering' | 'ready' | 'render-failed';
export interface RoundProducts {
    round: number;
    items: { key: string; path: string; assignment: string; size: number }[];
    unavailable: string[];
}

export interface Api {
    /** Optional for offline pages and the float. Never sends workspace contents. */
    windowStage?(stage: WindowStage): Promise<void>;
    external: ExternalApi;
    /** The operating system of the main process, e.g. 'win32' or 'darwin'. */
    platform: string;
    steer(thread: string, turn: string, text: string, replyTo?: number): Promise<void>;
    workAction(thread: string, id: string, action: 'stop' | 'output' | 'dismiss'): Promise<string>;
    workProcesses(thread: string): Promise<import('./work').WorkProcess[]>;
    receipt(id: string, action: import('./flow').ReceiptAction): Promise<void>;
    reveal(thread: string, fullPath: string): Promise<{ revealed: 'file' | 'parent' }>;
    floatOpen(target: FloatTarget): Promise<void>;
    floatHit(inside: boolean): Promise<void>;
    onFloatPoint?(fn: (point: { x: number; y: number } | null) => void): () => void;
    floatDrag(active: boolean): Promise<void>;
    checkpoints: import('./checkpoints').CheckpointAPI;
    /** Read-only project view: file tree, one file's text, and the lines a conversation changed. */
    projectView: import('./project-view').ProjectViewAPI;
    attachmentPath(file: File): string;
    worktree: import('./tasks').WorktreeAPI;
    storage: StorageAPI;
    /** The user's own day notes in the work chronicle: local only, never part of a snapshot. */
    journal: import('./journal').JournalAPI;
    /** F2 life page: purchases, affinity and announcements. Main recomputes the balance from history before a purchase. */
    life: import('./life').LifeAPI;
    town: import('./town').TownAPI;
    tea: import('./tea').TeaAPI;
    /** F1 group chat: local only, never part of a snapshot, a work prompt or a report. */
    group: import('./group-chat').GroupChatAPI;
    continueBudget(id: string, cap: number): Promise<void>;
    quota(island: string, action: import('./quota').QuotaAction): Promise<void>;
    relayDraft(thread: string): Promise<RelayDraft>;
    relay(thread: string, island: string, text: string, options: Options): Promise<string>;
    resume(
        thread: string,
        opts: { auto?: boolean; now?: true; resetOnce?: { turn: string; at: number | null } },
    ): Promise<void>;
    answer(thread: string, request: string, answers: Record<string, string> | null): Promise<void>;
    inbox(id: string, action: 'wait' | 'dismiss'): Promise<void>;
    viewing(target: Target): Promise<void>;
    shortcut(action: 'create' | 'remove' | 'status' | 'test'): Promise<{ exists: boolean; valid: boolean }>;
    taskAuthority?(command: import('./tasks').PanelCommand): Promise<import('./tasks').PanelStatus>;
    task<C extends Command | import('./task-recovery').QueueCommand>(
        command: C,
    ): Promise<
        C extends import('./task-recovery').QueueCommand
            ? import('./task-recovery').QueueResults[C['action']]
            : string | void
    >;
    previewRecovery(
        request: import('./task-recovery').RecoveryRequest,
    ): Promise<import('./task-recovery').RecoveryPreview>;
    confirmRecovery(request: import('./task-recovery').RecoveryConfirmation): Promise<string[]>;
    taskSummary(request: SummaryRequest): Promise<TaskSummary>;
    cancelTaskSummary(request: string): Promise<void>;
    council(command: import('./council').CouncilCommand): Promise<string | void>;
    files(task: string, assignment: string): Promise<boolean[]>;
    roundProducts(task: string): Promise<RoundProducts>;
    revealProduct(task: string, key: string): Promise<boolean>;
    refreshModels(id: string, force: boolean): Promise<void>;
    refreshRouteModels?(id: string, model: string): Promise<void>;
    refreshThreadModels(thread: string, model: string): Promise<boolean>;
    /** 24b: run the project's verification command now for this conversation. */
    verify(thread: string): Promise<void>;
    projectVerify(project: string, value: import('./verify').VerifyConfig | null): Promise<void>;
    snapshot(): Promise<Snapshot>;
    bootSnapshot?(): Promise<BootSnapshot>;
    project(): Promise<string | null>;
    create(project: string, island: string, options?: Options): Promise<string>;
    archive(thread: string, archived: boolean): Promise<void>;
    setThreadInSidebar(thread: string, visible: boolean): Promise<void>;
    remove(thread: string): Promise<void>;
    // Removes the project, its conversations, tasks and checkpoint records from CoopLand; the folder's files stay.
    removeProject(project: string): Promise<void>;
    openProjectFolder(project: string): Promise<void>;
    // null on macOS and Linux, where the CLIs' shells need nothing from CoopLand.
    shellInfo(): Promise<ShellInfo | null>;
    projectExtra(project: string, folders: string[]): Promise<void>;
    // A plan the coordinator gave after the first round, renamed to fit the task; nothing is stored until you approve.
    taskNextPlan(
        task: string,
    ): Promise<{ turn: string; assignments: import('./tasks').Input[]; problems: string[] }>;
    // A folder chosen in the system dialog, or null when cancelled.
    pickFolder(): Promise<string | null>;
    rename(thread: string, title: string): Promise<void>;
    // Local admission is not a delivery receipt. Match the terminal event by draftId.
    sendDraft?(
        thread: string,
        text: string,
        options: Options,
        images: import('./attachments').ChatImage[] | undefined,
        draftId: string,
    ): Promise<string | null>;
    send(
        thread: string,
        text: string,
        options: Options,
        images?: import('./attachments').ChatImage[],
    ): Promise<void>;
    chatImages(thread: string, turn: string): Promise<import('./attachments').ChatImage[]>;
    stop(thread: string): Promise<void>;
    // Stops the turn only while it is still the running one.
    stopTurn(thread: string, turn: string): Promise<void>;
    decide(thread: string, id: string, decision: Decision): Promise<void>;
    allowCommands(thread: string, request: string): Promise<void>;
    acpCommands(thread: string, ticket: string | null): Promise<void>;
    stopAllowing(task: string, assignment: string): Promise<void>;
    stopWorkerCommands(thread: string): Promise<void>;
    settings(value: Settings): Promise<void>;
    copyAgentCommand(id: string): Promise<void>;
    islandExecutable(id: string): Promise<string>;
    proxySource(mode: import('./cli-proxy').ProxyMode): Promise<import('./cli-proxy').ProxySource>;
    copyDshWeb(): Promise<void>;
    agentCatalog(): Promise<Record<string, import('./agents').AgentStatus>>;
    revealEndpoint(id: string): Promise<void>;
    endpoint(preset: string): Promise<{ id: string; home: string }>;
    agentLink(url: string): Promise<void>;
    detect(island: Island): Promise<string>;
    watch(fn: (update: Update) => void): () => void;
}
// Fixed keys in the saved budget and quiet-time tables, not a list of allowed model capabilities.
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
export type ModelList = Snapshot['models'][string];
export const categories: Record<string, string> = {
    limit: 'kind.quota',
    auth: 'kind.signIn',
    network: 'kind.network',
    crash: 'relay.unexpectedExit',
    protocol: 'kind.protocol',
    other: 'inbox.other',
};
export const estimate = (s: string) => {
    let a = 0,
        w = 0;
    for (const c of s) {
        if (c.codePointAt(0)! < 128) a++;
        else w++;
    }
    return Math.ceil(a / 4) + w;
};

export type Target =
    | { type: 'thread'; id: string }
    | { type: 'task'; id: string; assignment?: string; evidence?: boolean }
    | { type: 'inbox' | 'other' };
export interface Question {
    question: string;
    header: string;
    options: { label: string; description: string }[];
    multiSelect: boolean;
}
export const removalPending = (s: State, id: string) =>
    s.pendingRemoval === id || s.morePendingRemovals?.includes(id) === true;
export const pendingRemovals = (s: State) =>
    s.pendingRemoval ? [s.pendingRemoval, ...(s.morePendingRemovals ?? [])] : [];
export const kindLabels = {
    council: 'council.title',
    merge: 'worktree.awaitingMerge',
    removal: 'polish.removalFailed',
    ledgerRecovery: 'polish.ledgerDamaged',
    delivery: 'flow.delivery',
    quota: 'settings.quotaAlerts',
    budget: 'relay.overBudget',
    approval: 'task.awaitingApproval',
    question: 'chat.awaitingYourAnswer',
    stuck: 'kind.possiblyStuck',
    loop: 'kind.possibleLoop',
    failed: 'relay.unexpectedExit',
    limit: 'relay.quotaExhausted',
    done: 'chat.done',
    review: 'inbox.awaitingReview',
    missing: 'inbox.missingDeliverables',
    interrupted: 'kind.interrupted',
    draft: 'kind.draftAwaitingApproval',
    taskDone: 'kind.taskEnded',
};
export interface InboxItem {
    delegationId?: string;
    deferred?: boolean;
    receipt?: string;
    titleMsg?: import('./i18n').Msg;
    detailMsg?: import('./i18n').Msg;
    id: string;
    key: string;
    kind: keyof typeof kindLabels;
    at: number;
    thread?: string;
    turn?: string;
    request?: string;
    quotaReset?: number | null;
    budget?: import('./quota').Budget;
    task?: string;
    assignment?: string;
    attempt?: string;
    title: string;
    detail: string;
    state: 'open' | 'closed' | 'expired';
    closedAt?: number;
    closedBy?: 'user' | 'auto';
    notifiedAt?: number;
}
export const quietDefaults = { low: 2, medium: 4, high: 8, xhigh: 12, max: 20 };
export const notifyDefaults = { sound: true, dnd: false, closeToTray: true, trayHintShown: false };

// A worker report waits in the parent until the CLI accepts the parent turn that carries it.
// receipt links it to that delivery; while the receipt is open the report is not sent again.
export type WorkerReport = string | { worker: string; turn: string; text: string; receipt?: string };
