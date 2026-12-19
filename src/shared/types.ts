import { tr } from './i18n';
import type { Task, Command } from './tasks';
export type Provider = 'codex' | 'claude' | 'acp';
export type Permission = 'read' | 'ask' | 'full';
export type Decision = 'allow' | 'session' | 'deny';
export interface Options {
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
    defaultMode?: string;
    // Codex only. false: its workers run without the user's own Codex memory. Absent means on.
    workerMemory?: boolean;
    purpose?: string;
    preset?: string;
    character?: string;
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
    // Extra folders the AI may read and write as part of the project (Settings › Projects, IPC projectExtra only).
    extra?: string[];
}
export const firstThreadTitle = (prompt: string) => Array.from(prompt.trim()).slice(0, 40).join('');
export interface Thread {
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
    autoResume?: boolean;
    relayFrom?: { thread: string; turn: string };
    relayTo?: string;
    baseline?: Counts;
    lastCostUsd?: number;
}
export interface State {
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
    seq: number;
    at: number;
    threadId: string;
    turnId?: string;
    kind: Kind;
    data: Record<string, any>;
}
export type Emit = (kind: Kind, data: Event['data']) => void;
export interface AcpInfo {
    version?: string;
    tier?: string;
    cached?: boolean;
    defaults: Record<string, string>;
    modes: { value: string; name: string }[];
    models: Snapshot['models'][string];
}
export interface Snapshot {
    // Absent until discovery. An empty list is a real reply, not a reason to offer fallback commands.
    slashCommands?: Record<string, import('./slash').SlashCommand[]>;
    // Always present in Service snapshots; optional for older snapshots and offline projections.
    work?: Record<string, import('./work').WorkItem[]>;
    removedUsage?: import('./history').TurnRow[];
    islandFirstSeen?: Record<string, number>;
    acp?: Record<string, AcpInfo>;
    checkpointQueue?: string[];
    checkpointRevision?: number;
    state: State;
    settings: Settings;
    quota?: Record<string, import('./quota').Quota>;
    quotaHolds?: string[];
    activeServers?: string[];
    inbox: InboxItem[];
    minuteMs: number;
    waits: Record<string, number>;
    logs: Record<string, Event[]>;
    modelStatus?: Record<string, { at?: number; failed?: boolean; loading?: boolean }>;
    // Verification ids queued or running in this App session. A stored running row without its id here was interrupted.
    verifying?: string[];
    // 24c: the CLI version each island last reported (handshake or the settings check), by island id.
    cliVersions?: Record<string, import('./cli-versions').SeenVersion>;
    // Codex collaboration modes per island (plan, default), from collaborationMode/list; none on an older Codex.
    codexModes?: Record<string, string[]>;
    // F2: decor bought on the 生活 page, by island (life.json). For the island drawing; coins are never in a snapshot.
    placements?: import('./life').Placement[];
    models: Record<
        string,
        {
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
export type Update =
    | { float: 'shown' | 'hidden' }
    | { clock: number }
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
export interface Api {
    /** The operating system of the main process, e.g. 'win32' or 'darwin'. */
    platform: string;
    steer(thread: string, turn: string, text: string): Promise<void>;
    workAction(thread: string, id: string, action: 'stop' | 'output' | 'dismiss'): Promise<string>;
    workProcesses(thread: string): Promise<import('./work').WorkProcess[]>;
    receipt(id: string, action: import('./flow').ReceiptAction): Promise<void>;
    reveal(thread: string, fullPath: string): Promise<{ revealed: 'file' | 'parent' }>;
    floatOpen(target: FloatTarget): Promise<void>;
    floatHit(inside: boolean): Promise<void>;
    floatDrag(active: boolean): Promise<void>;
    checkpoints: import('./checkpoints').CheckpointAPI;
    /** Read-only project view: file tree, one file's text, and the lines a conversation changed. */
    projectView: import('./project-view').ProjectViewAPI;
    worktree: import('./tasks').WorktreeAPI;
    storage: StorageAPI;
    /** The user's own day notes in the work chronicle: local only, never part of a snapshot. */
    journal: import('./journal').JournalAPI;
    /** F2 life page: purchases, affinity and announcements. Main recomputes the balance from history before a purchase. */
    life: import('./life').LifeAPI;
    /** F1 group chat: local only, never part of a snapshot, a work prompt or a report. */
    group: import('./group-chat').GroupChatAPI;
    continueBudget(id: string, cap: number): Promise<void>;
    quota(island: string, action: 'refresh'): Promise<void>;
    relayDraft(thread: string): Promise<RelayDraft>;
    relay(thread: string, island: string, text: string, options: Options): Promise<string>;
    resume(thread: string, opts: { auto?: boolean; now?: true }): Promise<void>;
    answer(thread: string, request: string, answers: Record<string, string> | null): Promise<void>;
    inbox(id: string, action: 'wait' | 'dismiss'): Promise<void>;
    viewing(target: Target): Promise<void>;
    shortcut(action: 'create' | 'remove' | 'status' | 'test'): Promise<{ exists: boolean; valid: boolean }>;
    task(command: Command): Promise<string | void>;
    files(task: string, assignment: string): Promise<boolean[]>;
    refreshModels(id: string, force: boolean): Promise<void>;
    /** 24b: run the project's verification command now for this conversation. */
    verify(thread: string): Promise<void>;
    projectVerify(project: string, value: import('./verify').VerifyConfig | null): Promise<void>;
    snapshot(): Promise<Snapshot>;
    project(): Promise<string | null>;
    create(project: string, island: string, options?: Options): Promise<string>;
    archive(thread: string, archived: boolean): Promise<void>;
    remove(thread: string): Promise<void>;
    // Removes the project, its conversations, tasks and checkpoint records from CoopLand; the folder's files stay.
    removeProject(project: string): Promise<void>;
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
    send(thread: string, text: string, options: Options): Promise<void>;
    stop(thread: string): Promise<void>;
    // Stops the turn only while it is still the running one.
    stopTurn(thread: string, turn: string): Promise<void>;
    decide(thread: string, id: string, decision: Decision): Promise<void>;
    allowCommands(thread: string, request: string): Promise<void>;
    stopAllowing(task: string, assignment: string): Promise<void>;
    stopWorkerCommands(thread: string): Promise<void>;
    settings(value: Settings): Promise<void>;
    copyAgentCommand(id: string): Promise<void>;
    islandExecutable(id: string): Promise<string>;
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

export type Target = { type: 'thread' | 'task'; id: string } | { type: 'inbox' | 'other' };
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
