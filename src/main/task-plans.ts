import { inspect, proposalChecks, explain } from './task-preflight';
import { canTransfer, councilOptions } from '../shared/council';
import { councilSource, stageWork, validateWork } from './task-drafts';
import { editorRows, fullKeys, hasEdits, pendingRows, proposedPlan } from '../shared/task-plan-diff';
import {
    validRequirements,
    capacityLabel,
    fastChange,
    planReview,
    planInput,
    planBlocks,
    sameSource,
    type PlanBlock,
} from '../shared/task-plan-blocks';
import { boardCapacity } from '../shared/task-flow';
import { threadMutationLock, unsettled } from '../shared/thread-lock';
import { firstThreadTitle, type Island, type Thread } from '../shared/types';
import { MessageError, tr, say, listText } from '../shared/i18n';
import { validCap } from '../shared/quota';
import { effectiveEffort, modelEntry, snapshotModels } from '../shared/agents';
import type { Models } from './model-probe';
import type { Service } from './service';
import { taskAccess, type DraftChange, type DraftReceipt, type DraftSource } from './task-tools';
import {
    alignDraft,
    patchBlock,
    patchDiff,
    patchRows,
    proposalId,
    type PatchTask,
    boardVersion,
    appendContext,
    matchesProposal,
    checkProposalRoutes,
    changeTarget,
    checkBoardRows,
    pendingChange,
    planVersion,
    proposalEdited,
    proposedRoute,
    type BoardChange,
} from './task-changes';
import { BoardSaveError, check, id, saveBoard, text, uuid } from './store';
import {
    assignmentRounds,
    assignmentLimit,
    canPromote,
    canFinishStage,
    catalogIssue,
    cleanPath,
    current,
    extraWarnings,
    fresh,
    parsePlan,
    planFence,
    planChoices,
    planTurn,
    nextPlanOffer,
    promotionPlan,
    reviewBlock,
    planAction,
    summaryGoal,
    type AdoptPlan,
    roundDelta,
    signature,
    startedAssignments,
    taskThreadLog,
    validate,
    validationRows,
    validPlanModel,
    type Command,
    type Input,
    type PlanIssue,
    type Task,
    type TaskPath,
} from '../shared/tasks';
import type { TaskEngine } from './task-engine';
import { inspectTarget, replies, taskExtras } from './task-reviews';
import { scopeRevision } from './task-scope';
import type { RoundCommit } from './task-operations';

// Called inside commitSelection: the board lock, scope marker and tool receipt
// are written (or rolled back) together. Never use this when applying a plan.
function advanceProposal(t: Task, editor: number) {
    t.scopeDraft = { editor, base: scopeRevision(t) };
    t.planRevision = editor;
}

// A coordinator only plans and reads, but its island decides what each access means: ACP islands cannot promise
// read-only, and their full access is Turbo (CoopLand answers their permission requests).
export const coordinatorAccess = (i: { provider: string }, p: unknown) =>
    (p === 'ask' || p === 'full' || p === 'read') && !(i.provider === 'acp' && p === 'read');
// Use the same cached IDs as the model picker. In particular, a dsh ID is itself a JSON string,
// not the display name. Never probe an island or send its executable, home or arguments to the planner.
function planningIsland(i: Island, models: Models, budget: number) {
    const choices = planChoices(i, models);
    let pending = !!choices.efforts.length && !modelEntry(i, models)?.efforts.length;
    const seen = new Set<string>();
    let list = '';
    const capabilities: Record<string, boolean | null> = Object.create(null);
    let size = 0;
    for (const m of models) {
        if (!validPlanModel(m.model) || !m.model || seen.has(m.model) || !modelEntry(i, models, m.model))
            continue;
        seen.add(m.model);
        const { efforts: levels, fastSupported } = planChoices(i, models, m.model);
        if (levels.length && !m.efforts.length) pending = true;
        const item = JSON.stringify(m.model) + ` (effort=${levels.join('|') || '""'})`;
        const length = item.length + JSON.stringify(m.model).length + 12;
        if (size + length > budget) {
            list += tr('provider.truncated');
            break;
        }
        size += length;
        capabilities[m.model] = fastSupported;
        list += (list ? ', ' : '') + item;
    }
    const preferred = i.model || modelEntry(i, models)?.model;
    return [
        tr('prompt.island', {
            id: i.id,
            name: i.name,
            provider: i.preset === 'dsh' ? 'acp: DeepSeek Harness (dsh)' : i.provider,
        }),
        'permission=' + choices.permissions.join('|'),
        'effort=' + (choices.efforts.join('|') || '""'),
        'model: ' + (list || tr('prompt.noModels')),
        'fastSupported=' + JSON.stringify(capabilities),
        'defaultFastSupported=' + choices.fastSupported,
        pending ? tr('r6Cap.pending') : '',
        preferred && validPlanModel(preferred)
            ? tr('chat.defaultModel') + ': ' + JSON.stringify(preferred)
            : '',
        i.provider === 'acp' ? tr('prompt.islandAsksEveryCommand') : '',
    ]
        .filter(Boolean)
        .join(' · ');
}
function checkCapacity(t: Task, added: number, tool = false) {
    const capacity = boardCapacity(t, added);
    if (!capacity.fits)
        throw Error(
            tool
                ? 'row_limit: ' + JSON.stringify(capacity)
                : tr('engine.tooManyAssignments') + ' · ' + capacityLabel(capacity),
        );
}
const protectedFields = [
    'budget',
    'permission',
    'gate',
    'isolate',
    'requires',
    'model',
    'effort',
    'fast',
    'finalProduct',
] as const;

// MCP callers need a stable location, not a localized key or the text of another assignment.
function boardIssue(issue: PlanIssue) {
    const cause = issue.args?.second;
    const code = typeof cause === 'object' ? cause.code : issue.code;
    return issue.row === undefined ? code : 'Board row ' + (issue.row + 1) + ': ' + code;
}
function editable(xs: Input[]) {
    check(Array.isArray(xs) && xs.length <= assignmentLimit, tr('engine.tooManyAssignments'));
    return xs.map(a => {
        check(a && typeof a === 'object');
        const out = { ...fresh('') };
        for (const k of [
            'key',
            'title',
            'island',
            'brief',
            'effort',
            'permission',
            'gate',
            'model',
        ] as const) {
            if (k === 'model' && a[k] === undefined) continue;
            check(text(a[k], k === 'brief' ? 32000 : k === 'title' ? 512 : 150));
            Object.assign(out, { [k]: a[k] });
        }
        for (const k of ['dependsOn', 'deliverables', 'writeScope'] as const) {
            check(Array.isArray(a[k]) && a[k].length <= 256 && a[k].every(p => text(p, 4096)));
            out[k] = a[k];
        }
        if (a.finalProduct !== undefined) {
            check(text(a.finalProduct, 4096), tr('delivery.invalid'));
            out.finalProduct = a.finalProduct;
        }
        if (a.budget !== undefined) {
            check(validCap(a.budget));
            out.budget = a.budget;
        }
        if (a.requires !== undefined) {
            check(validRequirements(a.requires), tr('plan.invalidListFormat'));
            out.requires = [...a.requires];
        }
        if (a.isolate !== undefined) {
            check(typeof a.isolate === 'boolean');
            if (a.isolate) out.isolate = true;
        }
        if (a.fast !== undefined) {
            check(typeof a.fast === 'boolean');
            out.fast = a.fast;
        }
        return out;
    });
}

type StartCommand = Extract<Command, { op: 'collaborate' | 'adoptPlan' | 'create' | 'fromThread' }>;

/** Select a proposal, edit its draft and commit an approved round. Execution stays in TaskEngine. */
export class TaskPlans {
    constructor(
        private readonly s: Service,
        private readonly engine: Pick<
            TaskEngine,
            'task' | 'tasks' | 'root' | 'save' | 'command' | 'removal' | 'advance'
        >,
    ) {}
    private pathCheck(t: Task) {
        const root = this.engine.root(t);
        return (target: TaskPath, file: boolean) => inspectTarget(root, target, file);
    }
    private parseDraft(t: Task, raw: string, eligible = true) {
        const parsed = parsePlan(
            eligible ? raw : '',
            this.s.db.settings.islands,
            taskExtras(this.s, t),
            this.pathCheck(t),
            this.s.models,
        );
        return {
            ...parsed,
            raw,
            problemsMsg: parsed.problems,
            problems: parsed.problems.map(m => say('zh-TW', m)),
        };
    }
    private checkDelivery(t: Task) {
        const thread = t.coordinator?.thread;
        check(
            !this.s.db.state.receipts?.some(
                r =>
                    unsettled(r) &&
                    (r.task === t.id || (thread && (r.source === thread || r.thread === thread))),
            ),
            tr('polish.pending'),
        );
    }
    private checkCoordinator(t: Task, th: Thread) {
        check(
            th.role === 'coordinator' &&
                th.task === t.id &&
                th.project === t.project &&
                t.coordinator?.thread === th.id &&
                canPromote({ ...th, role: undefined, task: undefined }),
            tr('promote.unavailable'),
        );
        this.checkDelivery(t);
        const lock = threadMutationLock(
            {
                state: this.s.db.state,
                work: this.s.db.work,
                councils: this.s.council.items,
                checkpointQueue: this.s.checkpoints.pending(),
            },
            { ...th, task: undefined },
        );
        check(
            !lock.why &&
                !this.s.closing &&
                !t.coordinator.planning &&
                !this.s.council.running(th.id) &&
                !this.s.turnInFlight(th) &&
                !this.s.collab.scheduledTurn(th) &&
                ![...this.s.verifier.live.values()].some(v => v.thread === th.id),
            tr('polish.busy'),
        );
    }
    // Summary requests can still use the isolated transport after one-click promotion.
    // Creating a task always requires an unbound, mutable conversation.
    promotionSource(key: string, through?: number, creating = false) {
        const source = this.s.thread(key);
        if (!creating && source.task) {
            const t = this.engine.task(source.task);
            check(
                t.phase === 'draft' &&
                    t.coordinator?.afterSeq != null &&
                    t.approvedAt == null &&
                    !t.assignments.length,
                tr('promote.unavailable'),
            );
            this.checkCoordinator(t, source);
            this.checkFamily(source);
        } else {
            this.s.mutableThread(key);
            this.checkPromotion(source);
        }
        check(
            through === undefined || through === (this.s.db.logs[key]?.at(-1)?.seq ?? 0),
            tr('promote.changed'),
        );
        return source;
    }
    private checkPromotion(source: Thread, callingTurn?: string) {
        const key = source.id;
        check(
            !this.s.closing &&
                canPromote(source) &&
                !this.s.council.running(key) &&
                !this.engine.tasks.some(t => t.coordinator?.thread === key),
            tr('promote.unavailable'),
        );
        this.checkFamily(source, callingTurn);
    }
    private checkFamily(source: Thread, callingTurn?: string) {
        const key = source.id;
        for (const owner of this.s.collab.relayFamily(source)) {
            if (owner !== source) this.s.mutableThread(owner.id);
            check(
                ((owner === source && !!callingTurn && this.s.active.get(key)?.localTurn === callingTurn) ||
                    !this.s.turnInFlight(owner)) &&
                    !this.s.collab.scheduledTurn(owner) &&
                    ![...this.s.verifier.live.values()].some(v => v.thread === owner.id),
                tr('polish.busy'),
            );
        }
    }
    // IPC carries an address and the displayed text for comparison only. No supplied
    // assignment, task options or command from the JSON crosses this boundary.
    private locate(c: AdoptPlan) {
        check(c.source && id(c.source.thread) && text(c.raw, 200000));
        const events = this.s.db.logs[c.source.thread] ?? [];
        check(events.length && events.at(-1)!.seq === c.through, tr('cardPlan.stale'));
        const block = planBlocks(events.filter(e => e.turnId === c.source.turn)).find(b =>
            sameSource(b.source, c.source),
        );
        check(block && block.raw === c.raw, tr('cardPlan.stale'));
        return block;
    }
    private planRows(t: Task, block: PlanBlock) {
        const { assignments, issues } = reviewBlock(
            block,
            this.s.db.settings.islands,
            this.s.models,
            taskExtras(this.s, t),
            t,
            this.pathCheck(t),
        );
        checkCapacity(t, assignments.length);
        check(!issues.length, issues.map(m => say(this.s.db.settings.language, m)).join('\n'));
        check(assignments.length, tr('engine.noNewPlan'));
        return editable(assignments);
    }
    receivePlan(t: Task, thread: string, turn: string, planning: boolean) {
        if (t.toolPlan?.turn === turn) return;
        const log = taskThreadLog(t, thread, this.s.db.logs[thread]);
        const events = log.filter(e => e.turnId === turn);
        const found = planTurn(events);
        if (found && (planTurn(log)?.turn !== turn || t.roundSources?.some(s => sameSource(s, found.source))))
            return;
        const raw = found?.text ?? (planning ? replies(events).join('\n\n') : undefined);
        if (
            raw === undefined ||
            turn === t.draftTurn ||
            turn === t.nextFrom ||
            turn === t.reviewedTurn ||
            turn === t.roundPreview?.source.turn ||
            turn === t.draftOffer?.turn
        )
            return;
        const offer: NonNullable<Task['draftOffer']> = {
            turn,
            raw,
            source: found?.source,
            invalid: found ? undefined : true,
        };
        this.commitSelection(t, () => {
            const first = t.phase === 'draft' && !t.draft?.assignments.length;
            if (first && !hasEdits(t)) {
                this.useOffer(t, offer, false);
            } else {
                t.draftOffer = offer;
                delete t.planUndo;
            }
            t.planRevision = (t.planRevision ?? 0) + 1;
        });
        return true;
    }
    private useOffer(t: Task, offer: NonNullable<Task['draftOffer']>, undo: boolean, verified?: Input[]) {
        const { draft, draftExcluded, draftSource, draftTurn, draftEdited, roundDraft, roundPreview } = t;
        const active = t.phase === 'active';
        const parsed = this.parseDraft(t, offer.raw, !offer.invalid);
        let incoming = verified ?? parsed.assignments;
        if (active && !verified) {
            const source = offer.source;
            check(source && source.thread === t.coordinator?.thread, tr('cardPlan.stale'));
            const events = this.s.db.logs[source.thread] ?? [];
            const block = planBlocks(events.filter(e => e.turnId === source.turn)).find(
                b => sameSource(b.source, source) && b.raw === offer.raw,
            );
            check(block, tr('cardPlan.stale'));
            incoming = this.planRows(t, block);
        }
        if (undo || active) {
            check(
                incoming.length,
                listText(this.s.db.settings.language, parsed, 'problems')[0] || tr('engine.noNewPlan'),
            );
            editable(incoming);
        }
        const current = editorRows(t);
        const base = active
            ? roundPreview?.assignments
            : draft?.raw
              ? this.parseDraft(t, draft.raw).assignments
              : undefined;
        const merged = proposedPlan(pendingRows(t, current), incoming, base ?? [], draftExcluded);
        if (active) checkCapacity(t, merged.assignments.length);
        if (undo)
            t.planUndo = {
                draft,
                draftExcluded,
                draftSource,
                draftTurn,
                draftEdited,
                roundDraft,
                roundPreview,
                draftOffer: t.draftOffer,
            };
        else delete t.planUndo;
        if (active) {
            check(offer.source);
            t.roundPreview = {
                source: offer.source,
                assignments: roundDraft ? incoming : merged.assignments,
            };
            // Changing a proposal never resets edits to queued work from previous rounds.
            const existing = new Set(t.assignments.map(a => a.key));
            if (roundDraft)
                t.roundDraft = editable([...current.filter(a => existing.has(a.key)), ...merged.assignments]);
        } else {
            t.draft = { ...parsed, assignments: merged.assignments };
            if (undo && merged.assignments.length) {
                // Validate the actual merge. Keep malformed raw fields visible unless
                // they were replaced, rather than silently accepting parser defaults.
                const raw: Input[] = planFence(offer.raw)?.value.assignments ?? incoming;
                const rows = merged.assignments.map((a, i) => {
                    const row = { ...raw[i] };
                    for (const k of protectedFields)
                        if (a[k] !== incoming[i][k]) Object.assign(row, { [k]: a[k] });
                    return row;
                });
                const issues = validate(
                    raw.length > assignmentLimit ? raw : rows,
                    this.s.db.settings.islands,
                    taskExtras(this.s, t),
                    this.pathCheck(t),
                    this.s.models,
                );
                t.draft.problemsMsg = issues;
                t.draft.problems = issues.map(m => say('zh-TW', m));
            }
            t.draftSource = offer.source;
            t.draftTurn = offer.turn;
            t.draftExcluded = merged.excluded.length ? merged.excluded : undefined;
            t.draftEdited =
                undo &&
                (!!merged.excluded.length ||
                    merged.assignments.some((a, i) => protectedFields.some(k => a[k] !== incoming[i][k])));
        }
        delete t.draftOffer;
    }
    private selectPlan(t: Task, block: PlanBlock, undo = true) {
        const assignments = this.planRows(t, block);
        const offer = { source: block.source, turn: block.source.turn, raw: block.raw };
        if (hasEdits(t)) {
            t.draftOffer = offer;
            delete t.planUndo;
        } else this.useOffer(t, offer, undo, assignments);
        t.planRevision = (t.planRevision ?? 0) + 1;
    }
    private adoptExisting(c: AdoptPlan, block: PlanBlock) {
        const t = this.engine.task(c.task!);
        check(!t.toolPlan?.assignment, tr('task.reviewDraft'));
        const th = this.s.thread(block.source.thread);
        this.checkCoordinator(t, th);
        check(c.revision === (t.planRevision ?? 0) && planAction(block, t) !== 'open', tr('cardPlan.stale'));
        this.commitSelection(t, () => this.selectPlan(t, block));
        return t.id;
    }
    // Selection and dismissal only replace top-level fields. Keep the same Task
    // object for live attempts, even when persisting the change fails.
    private commitSelection(t: PatchTask, change: () => void, rollback?: () => void) {
        const previous = { ...t };
        try {
            change();
            if (previous.toolPlan && previous.toolPlan === t.toolPlan && previous.roundDraft !== t.roundDraft)
                alignDraft(t, previous);
            saveBoard(this.s.db);
        } catch (e) {
            for (const k of Object.keys(t) as (keyof Task)[]) if (!(k in previous)) delete t[k];
            Object.assign(t, previous);
            rollback?.();
            throw e;
        }
        this.s.changed();
    }
    private newDraft(project: string, title: string, goal: string, coordinator?: Task['coordinator']): Task {
        return {
            id: uuid(),
            project,
            title: title.trim(),
            goal,
            createdAt: Date.now(),
            phase: 'draft',
            draft: { assignments: [] },
            assignments: [],
            autoDispatch: true,
            reportToCoordinator: !coordinator?.thread,
            maxParallel: 3,
            ...(coordinator && { coordinator }),
        };
    }
    private coordinator(source: Thread) {
        return {
            island: source.island,
            thread: source.id,
            afterSeq: this.s.db.logs[source.id]?.at(-1)?.seq ?? 0,
            options: { ...source.options },
        };
    }
    // Publish both links and, for MCP, the receipt in the same state snapshot.
    private publishDraft(t: Task, source?: DraftSource, receipt?: DraftReceipt) {
        const previous = source?.taskRequests;
        this.commitSelection(
            t,
            () => {
                if (source) {
                    source.task = t.id;
                    source.role = 'coordinator';
                    if (receipt) source.taskRequests = [...(previous ?? []), receipt];
                }
                this.engine.tasks.push(t);
            },
            () => {
                this.engine.tasks.pop();
                if (source) {
                    delete source.task;
                    delete source.role;
                    if (previous) source.taskRequests = previous;
                    else delete source.taskRequests;
                }
            },
        );
        return t.id;
    }
    writeToolDraft(source: DraftSource, turn: string, change: DraftChange, key: string, digest: string) {
        let t: Task;
        if (change.task === undefined) {
            // Only the calling turn is exempt from the usual idle requirement.
            const lock = threadMutationLock(
                {
                    state: this.s.db.state,
                    work: this.s.db.work,
                    councils: this.s.council.items,
                    checkpointQueue: this.s.checkpoints.pending(),
                },
                source,
            );
            check(!lock.why && !this.s.summaries.running(source.id), 'Conversation busy');
            this.checkPromotion(source, turn);
            check(change.revision === 0, 'Stale draft revision');
            t = this.newDraft(source.project, change.title, change.goal, this.coordinator(source));
        } else {
            check(
                source.task === change.task && source.role === 'coordinator',
                'Task not found for this coordinator',
            );
            t = this.engine.task(change.task);
            check(
                t.project === source.project && t.coordinator?.thread === source.id,
                'Task not found for this coordinator',
            );
            check(
                t.phase === 'draft' && t.approvedAt === undefined && !t.assignments.length,
                'Not an unapproved draft',
            );
            check((t.planRevision ?? 0) === change.revision, 'Stale draft revision');
            check(
                !t.coordinator.planning &&
                    !t.draftOffer &&
                    !t.stagedWork?.length &&
                    !t.draftExcluded?.length &&
                    !t.planUndo &&
                    !t.draftTurn,
                'Draft already submitted or under review',
            );
            // A fresh status read is not consent to overwrite a user's board edits.
            if (change.assignments && hasEdits(t))
                check(
                    source.taskRequests?.some(
                        r => r.task === t.id && r.revision === change.revision && !r.submitted,
                    ),
                    'Draft edited on the board',
                );
        }
        const submitted = change.assignments === undefined;
        checkCapacity(t, (change.assignments ?? t.draft?.assignments ?? []).length, true);
        const rows = editable(change.assignments ?? t.draft?.assignments ?? []);
        check(rows.length && !t.draft?.problems?.length, tr('engine.fixTheDraftIssuesFirst'));
        const { islands, language } = this.s.db.settings;
        const issues = validate(rows, islands, taskExtras(this.s, t), this.pathCheck(t), this.s.models);
        if (issues[0] && catalogIssue(issues[0])) throw Error(boardIssue(issues[0]));
        check(!issues.length, issues.map(m => say(language, m)).join('\n'));
        // As with reviewBlock, explicit model overrides must be known locally.
        for (const row of rows) {
            const island = this.s.island(row.island);
            check(
                !row.model ||
                    row.model === island.model ||
                    this.s.models[row.island]?.some(m => m.model === row.model),
                tr('plan.invalidModel'),
            );
        }
        const revision = change.revision + 1;
        const receipt: DraftReceipt = { key, digest, task: t.id, revision, submitted };
        const select = () => {
            t.planRevision = revision;
            if (submitted)
                t.draftTurn = turn; // Monitor opens the existing draft inbox item.
            else {
                t.draft = { assignments: rows };
                t.draftEdited = true;
            }
        };
        if (change.task === undefined) {
            select();
            this.publishDraft(t, source, receipt);
        } else this.recordRequest(t, source, receipt, select);
        return receipt;
    }

    private recordRequest(t: Task, source: Thread, receipt: DraftReceipt, select: () => void) {
        const previous = source.taskRequests;
        this.commitSelection(
            t,
            () => {
                select();
                source.taskRequests = [...(previous ?? []), receipt];
            },
            () => {
                if (previous) source.taskRequests = previous;
                else delete source.taskRequests;
            },
        );
    }

    // The receipt and the board decision must survive (or roll back) together.
    private finishSelection(t: PatchTask, state: 'cancelled' | 'modified' | 'applied', select: () => void) {
        const plan = t.toolPlan;
        if (!plan) return this.commitSelection(t, select);
        const source = this.s.thread(plan.source);
        const previous = source.taskRequests;
        check(
            previous && previous.some(r => r.key === plan.key && r.state === 'pending_confirmation'),
            tr('cardPlan.stale'),
        );
        const proposal = proposalId(t);
        this.commitSelection(
            t,
            () => {
                select();
                delete t.toolPlan;
                delete t.roundDraftIds;
                source.taskRequests = previous.map((r: DraftReceipt) =>
                    r.task === t.id &&
                    r.state === 'pending_confirmation' &&
                    (r.key === plan.key || r.proposal === proposal)
                        ? { ...r, state }
                        : r,
                );
            },
            () => {
                source.taskRequests = previous;
            },
        );
    }

    private checkActive(t: Task, source: Thread) {
        check(
            t.phase === 'active' &&
                !t.halted &&
                t.assignments.length &&
                t.project === source.project &&
                source.task === t.id &&
                t.coordinator?.thread === source.id &&
                source.role === 'coordinator' &&
                !t.coordinator.planning &&
                taskAccess(this.s, source) === 'write',
            tr('cardPlan.stale'),
        );
        this.checkDelivery(t);
        check(!t.assignments.some(a => this.s.worktrees.isPreparing(a)), tr('worktree.busy'));
    }

    private patchToolPlan(
        t: PatchTask,
        source: Thread,
        turn: string,
        change: Extract<BoardChange, { ops: unknown }>,
        key: string,
        digest: string,
    ) {
        const plan = t.toolPlan;
        check(t.roundDraft, 'plan_decided');
        check(plan && plan.source === source.id, 'legacy_owner');
        check(!plan.assignment, 'not_appendable');
        check(change.proposal === proposalId(t), 'proposal_mismatch');
        check(change.revision === (t.planRevision ?? 0), 'stale_revision');
        check(
            source.taskRequests?.some(
                r => r.task === t.id && r.key === plan.key && r.state === 'pending_confirmation',
            ),
            'plan_decided',
        );
        const blocked = patchBlock(this.s, t);
        if (blocked) throw Error(blocked);
        const { rows, ids, added, state, original, entries, raisesFast } = patchRows(t, change.ops, key);
        checkCapacity(t, rows.length - t.assignments.length, true);
        const [issue] = this.planIssues(t, rows);
        if (issue) {
            if (issue.code === 'plan.missingDependency') throw Error('dependency_missing');
            if (
                issue.args?.first &&
                typeof issue.args.first === 'object' &&
                issue.args.first.code === 'plan.dependencyCycle'
            )
                throw Error('dependency_cycle');
            // Path failures can be nested under both row and path labels.
            // Return the message code, never a user path or literal OS error.
            let cause = issue;
            while (cause.code === 'message.concat' && typeof cause.args?.second === 'object')
                cause = cause.args.second;
            if (cause.code === 'fast.unavailable' || cause.code === 'roundTool.catalog')
                throw Error(boardIssue(issue));
            throw Error(catalogIssue(issue) ? 'roundTool.catalog' : cause.code);
        }
        check(!raisesFast, 'raise_requires_board');
        let routes: Map<string, string>;
        try {
            routes = checkBoardRows(this.s, t, rows);
            this.checkCollaborations(t, rows);
            // Never re-pin an unchanged route to a different default or executable.
            if (plan.baseline) checkProposalRoutes(this.s, t, rows, routes, true);
            else checkProposalRoutes(this.s, t, t.roundDraft, checkBoardRows(this.s, t, t.roundDraft), false);
        } catch (e) {
            throw Error(e instanceof MessageError ? e.messageMsg.code : 'stale_board');
        }
        const { diff, briefs } = patchDiff(this.s, t, original, entries, state);
        const capacity = boardCapacity(t, rows.length - t.assignments.length);
        const { task, proposal, revision } = change;
        const operation = 'patch_task_round';
        if (change.preview)
            return {
                preview: {
                    preflight: proposalChecks(this.s, t, rows),
                    ok: true,
                    task,
                    proposal,
                    revision,
                    operation,
                    rows: added,
                    capacity,
                    diff,
                    state: 'proposed',
                    pendingConfirmation: false,
                    applied: false,
                    dispatched: false,
                },
            };
        const receipt: DraftReceipt = {
            key,
            digest,
            task,
            proposal,
            operation,
            rows: added,
            revision: revision + 1,
            submitted: true,
            state: 'pending_confirmation',
        };
        const baseline = appendContext(this.s, t, pendingRows(t, rows));
        state.reviews = [...state.reviews, { revision: receipt.revision, at: Date.now(), diff, briefs }];
        try {
            this.recordRequest(t, source, receipt, () => {
                t.roundDraft = rows;
                t.roundDraftIds = ids;
                t.toolPlan = {
                    ...plan,
                    turn,
                    proposed: planVersion(rows),
                    routes: [...routes.values()],
                    baseline: { ...baseline, patch: state },
                };
                advanceProposal(t, receipt.revision);
            });
        } catch (e) {
            if (e instanceof BoardSaveError) throw Error('save_failed');
            throw e;
        }
        return receipt;
    }

    // Stage the complete list using exactly the same pending editor as the board.
    // No approval command, attempt, provider call or scheduler advance on this path.
    writeToolPlan(source: Thread, turn: string, change: BoardChange, key: string, digest: string) {
        const t = this.engine.task(change.task);
        this.checkActive(t, source);
        if ('ops' in change) return this.patchToolPlan(t, source, turn, change, key, digest);
        check((t.planRevision ?? 0) === change.revision, 'Stale task revision');
        check(
            !t.toolPlan &&
                !t.roundDraft &&
                !t.roundPreview &&
                !t.draftOffer &&
                !t.planUndo &&
                !t.stagedWork?.length &&
                !t.draftExcluded?.length &&
                !nextPlanOffer(t, taskThreadLog(t, source.id, this.s.db.logs[source.id])),
            'A board plan is already pending',
        );
        const rows = t.assignments.map(planInput);
        let assignment: string | undefined, fast: boolean | undefined;
        if ('assignment' in change) {
            const old = changeTarget(this.s, t, change.assignment);
            const next = proposedRoute(old, change);
            assignment = old.id;
            fast = next.fast;
            rows[t.assignments.indexOf(old)] = next.row;
        } else {
            check(change.assignments.length, tr('engine.noNewPlan'));
            checkCapacity(t, change.assignments.length, true);
            rows.push(...editable(change.assignments));
        }
        const [issue] = this.planIssues(t, rows);
        if (issue) throw Error(boardIssue(issue));
        const routes = checkBoardRows(this.s, t, rows, assignment, fast);
        this.checkCollaborations(t, rows);
        const toolPlan = {
            key,
            source: source.id,
            turn,
            assignment,
            fast,
            base: boardVersion(this.s, t),
            ...(!assignment && { baseline: appendContext(this.s, t, rows.slice(t.assignments.length)) }),
            proposed: planVersion(rows),
            routes: [...routes.values()],
        };
        if (change.preview) {
            const proposal = pendingChange(this.s, { ...t, roundDraft: rows, toolPlan });
            return {
                preview: {
                    preflight: proposalChecks(
                        this.s,
                        t,
                        rows,
                        'assignment' in change ? change.assignment : undefined,
                    ),
                    ...proposal,
                    task: t.id,
                    revision: change.revision,
                    state: 'proposed',
                    pendingConfirmation: false,
                    applied: false,
                    dispatched: false,
                },
            };
        }
        const receipt: DraftReceipt = {
            key,
            digest,
            task: t.id,
            revision: change.revision + 1,
            assignment,
            submitted: true,
            state: 'pending_confirmation',
        };
        this.recordRequest(t, source, receipt, () => {
            t.roundDraft = rows;
            t.toolPlan = toolPlan;
            alignDraft(t);
            advanceProposal(t, receipt.revision);
        });
        return receipt;
    }

    start(c: StartCommand) {
        const work = c.op === 'collaborate' ? c : undefined;
        if (c.op === 'collaborate') {
            check(Number.isSafeInteger(c.through) && id(c.thread));
            if (c.task !== undefined) {
                const t = this.engine.task(c.task),
                    th = this.s.thread(c.thread);
                const lock = threadMutationLock(
                    {
                        state: this.s.db.state,
                        work: this.s.db.work,
                        checkpointQueue: this.s.checkpoints.pending(),
                    },
                    { ...th, task: undefined },
                );
                check(!lock.why, tr('polish.busy'));
                this.commitSelection(t, () => stageWork(this.s, t, th, work!));
                return t.id;
            }
            c = { op: 'fromThread', thread: c.thread, through: c.through, title: c.title, goal: c.goal };
        }
        let selected: PlanBlock | undefined;
        if (c.op === 'adoptPlan') {
            selected = this.locate(c);
            if (c.task !== undefined) return this.adoptExisting(c, selected);
            const fields = selected.fields;
            const title = (fields.title || selected.assignments[0].title).replace(/\s+/g, ' ').trim();
            const goal = fields.goal || fields.pending;
            const description = summaryGoal({
                ...fields,
                goal,
                pending: selected.inferredPending || fields.pending === goal ? '' : fields.pending,
            });
            c = {
                op: 'fromThread',
                thread: selected.source.thread,
                through: c.through,
                title: title.length > 100 ? firstThreadTitle(title) : title,
                goal: description.slice(0, 32000).replace(/[\uD800-\uDBFF]$/, ''),
                ...(description.length > 32000 && { goalShortened: true as const }),
            };
        }
        check(text(c.title, 100) && c.title.trim() && text(c.goal, 32000) && c.goal.trim());
        let project: string, source: Thread | undefined, coordinator: Task['coordinator'];
        if (c.op === 'fromThread') {
            source = this.promotionSource(c.thread, c.through, true);
            if (c.selection !== undefined) {
                const card = c.selection;
                check(
                    card?.op === 'adoptPlan' &&
                        card.task === undefined &&
                        card.source?.thread === c.thread &&
                        card.source.turn === c.plan &&
                        card.through === c.through,
                    tr('cardPlan.stale'),
                );
                selected = this.locate(card);
            }
            check(!this.s.summaries.running(source.id), tr('polish.busy'));
            project = source.project;
            coordinator = this.coordinator(source);
        } else {
            project = c.project;
            if (c.island !== undefined) {
                const i = this.s.island(c.island);
                coordinator = {
                    island: i.id,
                    options: {
                        model: i.model,
                        effort: effectiveEffort(i, this.s.models[i.id], i.model, ''),
                        permission: c.permission ?? 'ask',
                    },
                };
            }
        }
        check(id(project) && this.s.db.state.projects.some(p => p.id === project));
        if (coordinator)
            check(
                coordinatorAccess(this.s.island(coordinator.island), coordinator.options.permission),
                tr('engine.coordinatorAccess'),
            );
        const t = this.newDraft(project, c.title, c.goal, coordinator);
        if (c.op === 'fromThread' && c.goalShortened === true) t.goalShortened = true;
        if (work && source) {
            stageWork(this.s, t, source, work);
            t.reportToCoordinator = true;
        } else if (selected) this.selectPlan(t, selected, false);
        else if (c.op === 'fromThread' && c.plan !== undefined) {
            const plan = promotionPlan(this.s.db.logs[c.thread] ?? []);
            check(plan && plan.turn === c.plan, tr('promote.changed'));
            t.draft = this.parseDraft(t, plan.raw);
            t.draftEdited = false;
            t.draftTurn = plan.turn;
            t.draftSource = plan.source;
        }
        // A plain promotion can also come from a single selected or already adopted proposal.
        if (source && c.op === 'fromThread' && c.council !== undefined) {
            check(!selected && c.plan === undefined, tr('cardPlan.stale'));
            t.councilSources = [councilSource(this.s, source, c.council, c.goal)];
        } else if (source && !work && !selected && c.op === 'fromThread' && c.plan === undefined) {
            const used = this.s.council.items.filter(
                item =>
                    item.origin === source!.id &&
                    canTransfer(item) &&
                    councilOptions(item).some(
                        e =>
                            e.text === t.goal ||
                            (item.decision?.seat === e.seat && t.goal.endsWith('\n' + e.text)),
                    ),
            );
            if (used.length === 1) t.councilSources = [used[0].id];
        }
        return this.publishDraft(t, source);
    }

    change(t: Task, c: Exclude<Command, StartCommand>, revision: number): string | void | Promise<void> {
        if (
            [
                'undoPlan',
                'stageRound',
                'cancelRound',
                'replaceDraft',
                'confirmPlan',
                'approve',
                'edit',
                'finishStage',
            ].includes(c.op)
        )
            this.checkDelivery(t);
        if (c.op === 'describe') {
            check(c.descriptionRevision === (t.descriptionRevision ?? 0), tr('cardPlan.stale'));
            check(text(c.title, 100) && c.title.trim() && text(c.goal, 32000) && c.goal.trim());
            this.commitSelection(t, () => {
                t.title = c.title.trim();
                if (t.goal !== c.goal) delete t.goalShortened;
                t.goal = c.goal;
                t.descriptionRevision = c.descriptionRevision + 1;
                if (t.phase === 'active') t.planRevision = revision + 1;
            });
            return;
        }
        if (c.op === 'undoPromotion') {
            check(
                t.phase === 'draft' &&
                    t.approvedAt == null &&
                    !t.assignments.length &&
                    t.coordinator?.afterSeq != null &&
                    c.revision === revision &&
                    c.descriptionRevision === (t.descriptionRevision ?? 0) &&
                    c.through === (this.s.db.logs[c.thread]?.at(-1)?.seq ?? 0),
                tr('cardPlan.stale'),
            );
            const th = this.s.thread(c.thread);
            this.checkCoordinator(t, th);
            this.checkFamily(th);
            const removal = this.engine.removal(t);
            if (removal.kind === 'blocked') throw Error(tr(removal.reason));
            check(
                removal.kind === 'delete' &&
                    !this.s.summaries.running(th.id) &&
                    !this.s.db.state.threads.some(other => other !== th && other.task === t.id),
                tr('polish.busy'),
            );
            // Do not use delete: even an untitled chat must keep its original identity.
            const index = this.engine.tasks.indexOf(t);
            const options = th.options;
            const access = ['read', 'ask', 'full'];
            this.commitSelection(
                t,
                () => {
                    this.engine.tasks.splice(index, 1);
                    // Revert a draft-only elevation, but never undo a later downgrade.
                    if (
                        t.promotionPermission &&
                        access.indexOf(t.promotionPermission) < access.indexOf(options.permission)
                    )
                        th.options = { ...options, permission: t.promotionPermission };
                    delete th.task;
                    delete th.role;
                },
                () => {
                    this.engine.tasks.splice(index, 0, t);
                    th.options = options;
                    th.task = t.id;
                    th.role = 'coordinator';
                },
            );
            return;
        }
        if (c.op === 'finishStage') {
            check(
                c.revision === revision && c.signature === signature(t) && canFinishStage(t),
                tr('cardPlan.stale'),
            );
            const removal = this.engine.removal(t);
            if (removal.kind === 'blocked') throw Error(tr(removal.reason));
            if (t.coordinator?.thread) this.checkCoordinator(t, this.s.thread(t.coordinator.thread));
            const round = assignmentRounds(t)[0].round;
            this.commitSelection(t, () => {
                t.stageEnds = { ...t.stageEnds, [round]: { at: Date.now(), signature: c.signature } };
                t.planRevision = revision + 1;
            });
            return;
        }
        if (c.op === 'discardWork') {
            const w = t.stagedWork?.find(w => w.key === c.key);
            check(
                w && c.revision === revision && !t.coordinator?.planning && !t.draftOffer,
                tr('cardPlan.stale'),
            );
            this.commitSelection(t, () => {
                const rows = editorRows(t)
                    .filter(x => x.key !== w.key && x.key !== w.reviewerKey)
                    .map(planInput);
                if (t.phase === 'active') t.roundDraft = rows;
                else t.draft = { ...t.draft, assignments: rows, problems: [], problemsMsg: [] };
                t.stagedWork = t.stagedWork!.filter(x => x !== w);
                if (w.council) t.councilSources = t.councilSources?.filter(id => id !== w.council);
                delete t.planUndo;
                t.planRevision = revision + 1;
            });
            return;
        }
        if (c.op === 'undoPlan' || c.op === 'stageRound' || c.op === 'cancelRound') {
            check(c.revision === revision && !t.coordinator?.planning, tr('cardPlan.stale'));
            const select = () => {
                if (c.op === 'undoPlan') {
                    check(t.planUndo, tr('cardPlan.stale'));
                    // JSON omits undefined fields. Clear these explicitly on undo after restart.
                    const {
                        draft,
                        draftExcluded,
                        draftSource,
                        draftTurn,
                        draftEdited,
                        roundDraft,
                        roundPreview,
                        draftOffer,
                    } = t.planUndo;
                    Object.assign(t, {
                        draft,
                        draftExcluded,
                        draftSource,
                        draftTurn,
                        draftEdited,
                        roundDraft,
                        roundPreview,
                        draftOffer,
                    });
                } else if (c.op === 'stageRound') {
                    const thread = t.coordinator?.thread;
                    const found =
                        thread && nextPlanOffer(t, taskThreadLog(t, thread, this.s.db.logs[thread]));
                    check(found && found.turn === c.turn, tr('cardPlan.stale'));
                    this.useOffer(t, { turn: c.turn, raw: found.text, source: found.source }, true);
                } else {
                    check(t.phase === 'active' && (t.roundPreview || t.roundDraft), tr('cardPlan.stale'));
                    if (t.roundPreview || t.toolPlan)
                        t.nextFrom = t.roundPreview?.source.turn ?? t.toolPlan?.turn;
                    delete t.roundPreview;
                    t.councilSources = t.councilSources?.filter(
                        id => !t.stagedWork?.some(w => w.council === id),
                    );
                    delete t.stagedWork;
                    delete t.roundDraft;
                    delete t.draftOffer;
                }
                if (c.op !== 'stageRound') delete t.planUndo;
                if (c.op === 'cancelRound' && t.toolPlan) advanceProposal(t, revision + 1);
                else t.planRevision = revision + 1;
            };
            if (c.op === 'cancelRound') this.finishSelection(t, 'cancelled', select);
            else this.commitSelection(t, select);
            return;
        }
        if (c.op === 'autosave' || c.op === 'confirmPlan') {
            check(c.phase === t.phase && c.revision === revision, tr('cardPlan.stale'));
            if (c.op === 'autosave') {
                check(!t.toolPlan?.assignment, tr('task.reviewDraft'));
                check(Array.isArray(c.excluded));
                if (t.phase === 'draft') return this.engine.command({ ...c, op: 'draft' });
                check(!c.excluded.length);
                check(Array.isArray(c.assignments));
                checkCapacity(t, pendingRows(t, c.assignments).length);
                const xs = editable(c.assignments);
                this.commitSelection(t, () => {
                    const thread = t.coordinator?.thread;
                    const found =
                        thread && nextPlanOffer(t, taskThreadLog(t, thread, this.s.db.logs[thread]));
                    if (found) t.draftOffer = { turn: found.turn, source: found.source, raw: found.text };
                    t.roundDraft = xs;
                    delete t.planUndo;
                    if (t.toolPlan) advanceProposal(t, revision + 1);
                    else t.planRevision = revision + 1;
                });
                return;
            }
            check(
                c.descriptionRevision === undefined || c.descriptionRevision === (t.descriptionRevision ?? 0),
                tr('cardPlan.stale'),
            );
            check(!t.draftOffer, tr('task.reviewDraft'));
            check(
                !t.coordinator?.thread || !this.s.turnInFlight(this.s.thread(t.coordinator.thread)),
                tr('thread.turnHasNotEnded'),
            );
            const rows = editorRows(t).filter(a => !t.draftExcluded?.includes(a.key));
            checkCapacity(t, pendingRows(t, rows).length);
            if (fastChange(t) || c.configReview !== undefined)
                check(
                    c.configReview ===
                        planReview({ settings: this.s.db.settings, models: this.s.models }, t, rows),
                    tr('cardPlan.stale'),
                );
            check(
                Array.isArray(c.full) && JSON.stringify(c.full) === JSON.stringify(fullKeys(t, rows)),
                tr('cardPlan.stale'),
            );
            if (t.phase === 'draft') return this.engine.command({ op: 'approve', task: t.id });
            check(t.roundDraft || t.roundPreview, tr('cardPlan.stale'));
            return this.apply(
                t,
                {
                    op: 'edit',
                    task: t.id,
                    assignments: rows,
                    from: t.roundPreview?.source.turn,
                    revision,
                },
                revision,
                true,
            );
        }
        if (c.op === 'skipPlan') {
            const thread = t.coordinator?.thread;
            const found = thread && nextPlanOffer(t, taskThreadLog(t, thread, this.s.db.logs[thread]));
            check(found && found.turn === c.turn, tr('cardPlan.stale'));
            this.commitSelection(t, () => {
                t.nextFrom = c.turn;
                t.planRevision = revision + 1;
            });
            return;
        }
        if (c.op === 'replaceDraft' || c.op === 'keepDraft') {
            check(!t.toolPlan?.assignment || c.op === 'keepDraft', tr('task.reviewDraft'));
            const offer = t.draftOffer;
            check(offer && offer.turn === c.turn && t.coordinator?.thread, tr('engine.noNewPlan'));
            check(
                !t.coordinator.planning && !this.s.active.has(t.coordinator.thread),
                tr('thread.turnHasNotEnded'),
            );
            this.commitSelection(t, () => {
                if (c.op === 'replaceDraft') this.useOffer(t, offer, true);
                else {
                    t.nextFrom = offer.turn;
                    delete t.draftOffer;
                    delete t.planUndo;
                }
                t.planRevision = revision + 1;
            });
            return;
        }
        if (c.op === 'discuss' || c.op === 'plan' || c.op === 'repair') {
            return this.requestPlan(t, c.op);
        }
        this.apply(t, c, revision);
    }

    private requestPlan(t: Task, op: 'discuss' | 'plan' | 'repair') {
        const co = t.coordinator;
        check(t.phase === 'draft' && co);
        const th = this.s.thread((co.thread ??= this.s.create(t.project, co.island, co.options)));
        th.task = t.id;
        th.role = 'coordinator';
        if (op === 'discuss') {
            this.engine.save();
            return th.id;
        }
        check(!co.planning && !this.s.active.has(th.id), tr('thread.turnHasNotEnded'));
        const { islands, language } = this.s.db.settings;
        // Leave room in the 200k message for the goal, project path and up to 64 island descriptions.
        const modelBudget = Math.floor(100000 / islands.length);
        const catalog = snapshotModels(this.s);
        const repair =
            op === 'repair'
                ? '\n\n' +
                  tr('engine.planOnlyDoNotChangeFilesCorrect') +
                  (listText(language, t.draft ?? {}, 'problems').join('\n') ||
                      tr('engine.reviewTheAssignmentsAgain'))
                : '';
        const prompt = tr('prompt.plan', {
            task: t.title,
            root: this.engine.root(t),
            extra: JSON.stringify(this.s.extraDirs(t).map(d => d.replace(/\\/g, '/'))),
            goal:
                t.goal +
                repair +
                ((this.s.db.logs[th.id]?.length ?? 0) ? '\n\n' + tr('task.useDiscussion') : ''),
            islands: [
                ...islands.map(i => planningIsland(i, catalog[i.id] ?? [], modelBudget)),
                '',
                tr('worktree.planIsolation'),
                tr('preflight.schema'),
                tr('delivery.schema'),
            ].join('\n'),
            schema: JSON.stringify({
                assignments: [
                    {
                        ...fresh(tr('engine.islandId')),
                        requires: [],
                        title: tr('plan.exampleTitle'),
                        brief: tr('plan.exampleBrief'),
                        model: '',
                        effort: '',
                        writeScope: ['src/a/', 'docs/reports/a-report.md'],
                        deliverables: ['docs/reports/a-report.md'],
                    },
                ],
            }),
        });
        co.planning = true;
        try {
            this.s.send(th.id, prompt, co.options);
        } catch (e) {
            co.planning = false;
            this.engine.save();
            throw e;
        }
        return;
    }

    private planIssues(t: Task, xs: Input[]) {
        return validate(
            validationRows(xs, startedAssignments(t)),
            this.s.db.settings.islands,
            taskExtras(this.s, t),
            this.pathCheck(t),
            this.s.models,
            t,
        );
    }
    private checkCollaborations(t: Task, xs: Input[]) {
        for (const w of t.stagedWork ?? []) validateWork(this.s, t, w, xs);
        for (const a of t.assignments)
            if (a.collaboration) {
                const b = t.assignments.find(x => x.reviewsKey === a.key);
                if (!current(a) || (b && !current(b))) validateWork(this.s, t, a.collaboration, xs);
            }
    }
    // Not a Command variant: only the host holding a fresh reservation can
    // supply stage(). Reuse the board's approval transaction and dispatcher.
    executeRound(t: Task, commit: RoundCommit) {
        const { source, proposal } = commit;
        this.checkActive(t, source);
        check(
            proposal.task === t.id &&
                proposal.revision === (t.planRevision ?? 0) &&
                !t.toolPlan &&
                !t.roundDraft &&
                !t.roundPreview &&
                t.autoDispatch,
            'stale_revision',
        );
        this.apply(
            t,
            { op: 'edit', task: t.id, assignments: [...t.assignments.map(planInput), ...proposal.rows] },
            proposal.revision,
            false,
            commit,
        );
    }
    private apply(t: Task, c: Command, revision: number, confirmed = false, execution?: RoundCommit) {
        check(c.op === 'draft' || c.op === 'approve' || c.op === 'edit');
        const plan = t.toolPlan;
        if (plan) {
            check(
                confirmed && c.op === 'edit' && t.roundDraft && matchesProposal(this.s, t),
                tr('roundTool.expired'),
            );
            this.checkActive(t, this.s.thread(plan.source));
        }
        check(!t.coordinator?.planning);
        if (c.op === 'approve') {
            check(!t.draftOffer, tr('task.reviewDraft'));
            check(
                !t.coordinator?.thread || !this.s.active.has(t.coordinator.thread),
                tr('thread.turnHasNotEnded'),
            );
        }
        check(t.phase === (c.op === 'edit' ? 'active' : 'draft'));
        if (c.op === 'edit') {
            check(!t.assignments.some(a => this.s.worktrees.isPreparing(a)), tr('polish.busy'));
            check(!t.draftOffer, tr('task.reviewDraft'));
            if (t.roundPreview || t.roundDraft || c.revision !== undefined)
                check(
                    (t.roundPreview || t.roundDraft) &&
                        c.revision === revision &&
                        c.from === t.roundPreview?.source.turn,
                    tr('cardPlan.stale'),
                );
            if (c.from !== undefined)
                check(
                    !t.roundSources?.some(
                        source =>
                            source.turn === c.from &&
                            (!t.roundPreview || sameSource(source, t.roundPreview.source)),
                    ),
                    tr('cardPlan.stale'),
                );
            if (c.from !== undefined) check(text(c.from, 200));
        }
        if (
            c.op === 'approve' &&
            t.draft?.problems?.length &&
            !(
                t.draft.problemsMsg?.length === t.draft.problems.length &&
                t.draft.problemsMsg.every(catalogIssue)
            )
        )
            throw Error(
                tr('engine.fixTheDraftIssuesFirst') +
                    '\n' +
                    listText(this.s.db.settings.language, t.draft, 'problems')[0],
            );
        if (c.op === 'edit' && Array.isArray(c.assignments))
            checkCapacity(t, pendingRows(t, c.assignments).length);
        const xs = editable(
            c.op === 'approve'
                ? (t.draft?.assignments.filter(a => !t.draftExcluded?.includes(a.key)) ?? [])
                : 'assignments' in c
                  ? c.assignments
                  : [],
        );
        // A later round includes immutable history. Do not require re-granting a removed folder
        // just to keep an unchanged row. Any new attempt still passes the live check in launch().
        const locked = startedAssignments(t);
        for (const a of locked.values()) {
            const x = xs.find(y => y.key === a.key);
            check(
                x &&
                    Object.entries(x).every(
                        ([k, v]) => JSON.stringify(v) === JSON.stringify(a[k as keyof Input]),
                    ) &&
                    x.model === a.model &&
                    x.fast === a.fast &&
                    x.finalProduct === a.finalProduct,
                tr('engine.startedAssignmentsCannotBeChanged'),
            );
        }
        const extra = taskExtras(this.s, t);
        const issues = this.planIssues(t, xs);
        if (c.op === 'draft') {
            this.commitSelection(t, () => {
                if (c.excluded !== undefined) {
                    check(
                        Array.isArray(c.excluded) &&
                            c.excluded.length <= xs.length &&
                            c.excluded.every(k => xs.some(a => a.key === k)),
                    );
                    t.draftExcluded = c.excluded;
                } else delete t.draftExcluded;
                t.planRevision = (t.planRevision ?? 0) + 1;
                t.draft = {
                    ...t.draft,
                    assignments: xs,
                    ...(!xs.length && t.draft?.raw && t.draft.problems?.length
                        ? { problems: t.draft.problems, problemsMsg: t.draft.problemsMsg }
                        : { problemsMsg: issues, problems: issues.map(m => say('zh-TW', m)) }),
                };
                const original = t.draft.raw
                    ? parsePlan(t.draft.raw, this.s.db.settings.islands).assignments
                    : [];
                t.draftEdited =
                    !t.draft.raw ||
                    !!t.draftExcluded?.length ||
                    JSON.stringify(xs.map(planInput)) !== JSON.stringify(original.map(planInput));
                delete t.planUndo;
            });
            return;
        }
        check(xs.length > 0, tr('engine.noNewPlan'));
        check(!issues.length, issues.map(m => say(this.s.db.settings.language, m)).join('\n'));
        // Only newly approved keys form a batch. Edits, retries and handoffs
        // retain the original round, even if the input includes its own number.
        const nextRound = (assignmentRounds(t)[0]?.round ?? 0) + 1;
        const modified = proposalEdited(t, xs);
        let routes: Map<string, string> | undefined;
        if (execution) {
            routes = checkBoardRows(this.s, t, xs);
            check(
                routes.size === execution.proposal.rows.length &&
                    planVersion(xs.slice(t.assignments.length)) === planVersion(execution.proposal.rows),
                'stale_preview',
            );
        }
        if (plan) {
            check(!plan.assignment || !modified, tr('cardPlan.stale'));
            routes = checkBoardRows(this.s, t, xs, plan.assignment, plan.fast);
            checkProposalRoutes(this.s, t, xs, routes, modified);
        }
        this.checkCollaborations(t, xs);
        const approved = xs.map(x => {
            const history = locked.get(x.key);
            if (history) return history;
            const old = t.assignments.find(y => y.key === x.key);
            // A complete round draft is not permission to reconstruct untouched
            // approved rows. Retain metadata and references held by the scheduler.
            if (old && (plan || execution) && !routes?.has(x.key)) return old;
            if (old && plan && old.id === plan.assignment) {
                const changed = {
                    ...old,
                    approvedRoute: routes?.get(x.key),
                    island: x.island,
                    model: x.model,
                    effort: x.effort,
                    permission: x.permission,
                };
                delete changed.allowCommands;
                if (plan.fast === undefined) delete changed.fast;
                else changed.fast = plan.fast;
                return changed;
            }
            x.writeScope = x.writeScope.map(p => cleanPath(p, false, extra));
            x.deliverables = x.deliverables.map(p => cleanPath(p, true, extra));
            if (x.finalProduct !== undefined) x.finalProduct = cleanPath(x.finalProduct, true, extra);
            const notices = extraWarnings(x);
            return {
                ...x,
                ...(execution && { executionGrant: execution.grant }),
                ...(routes?.has(x.key) && { approvedRoute: routes.get(x.key) }),
                collaboration: old?.collaboration ?? t.stagedWork?.find(w => w.key === x.key),
                reviewsKey: old?.reviewsKey ?? t.stagedWork?.find(w => w.reviewerKey === x.key)?.key,
                id: old?.id || uuid(),
                task: t.id,
                round: old ? old.round : nextRound,
                attempts: old?.attempts || [],
                doneBy: old?.doneBy,
                warningsMsg: notices,
                warnings: notices.map(m => say('zh-TW', m)),
                ...(old?.worktree ? { worktree: old.worktree } : {}),
            };
        });
        // A human plan may contain parked rows. An immediate MCP batch is atomic.
        const checked = inspect(this.s, t, approved).filter(
            (_, i) => !approved[i].attempts.length && (!execution || i >= t.assignments.length),
        );
        const problem = checked.find(r => r.blocked);
        if (problem && (execution || checked.every(r => r.blocked))) throw Error(explain(problem));
        if (t.coordinator && !t.coordinator.thread) {
            const th = this.s.thread(this.s.create(t.project, t.coordinator.island, t.coordinator.options));
            th.role = 'coordinator';
            th.task = t.id;
            t.coordinator.thread = th.id;
        }
        const select = () => {
            if (approved.some(a => a.round === nextRound))
                t.roundStarts = { ...t.roundStarts, [nextRound]: Date.now() };
            t.assignments = approved;
            delete t.promotionPermission;
            delete t.stagedWork;
            const coordinator = t.coordinator?.thread;
            if (coordinator)
                t.reviewedTurn = planTurn(taskThreadLog(t, coordinator, this.s.db.logs[coordinator]))?.turn;
            if (c.op === 'approve' && t.draftExcluded?.length) t.draft = { ...t.draft, assignments: xs };
            if (c.op === 'edit' && 'from' in c && c.from !== undefined) {
                const thread = t.coordinator?.thread;
                const source =
                    t.roundPreview?.source ??
                    (thread && planTurn(taskThreadLog(t, thread, this.s.db.logs[thread]))?.source);
                if (source && source.turn === c.from && approved.some(a => a.round === nextRound))
                    t.roundSources = [...(t.roundSources ?? []), { ...source, round: nextRound }];
                delete t.roundPreview;
                t.nextFrom = c.from;
            }
            delete t.draftExcluded;
            delete t.scopeDraft;
            t.planRevision = (t.planRevision ?? 0) + 1;
            t.phase = 'active';
            t.approvedAt ??= Date.now();
            delete t.roundDraft;
            delete t.planUndo;
        };
        if (execution) {
            const { source, grant, turn, key, digest, stage, proposal } = execution;
            const assignments = approved.slice(t.assignments.length).map(a => a.id);
            this.recordRequest(
                t,
                source,
                {
                    key,
                    digest,
                    task: t.id,
                    revision: revision + 1,
                    state: 'applied',
                    submitted: false,
                    execution: { grant, turn, assignments, round: nextRound, at: Date.now() },
                },
                () => {
                    stage(proposal);
                    select();
                },
            );
        } else this.finishSelection(t, modified ? 'modified' : 'applied', select);
        if (c.op === 'approve' || confirmed || execution) this.s.authority.panel?.committed(t, revision);
        this.engine.advance(t);
    }
    // The next round from a plan the coordinator gave in its conversation after the first round. Nothing is stored here:
    // the task page shows these with the task's assignments for review, and they are added only when you approve
    // (an edit that names this turn). Keys that collide are renamed; problems are listed, never fixed silently.
    nextPlan(task: string) {
        const t = this.engine.task(task);
        check(t.phase === 'active' && !t.roundPreview && !!t.coordinator?.thread, tr('engine.noNewPlan'));
        const thread = t.coordinator!.thread!;
        const found = nextPlanOffer(t, taskThreadLog(t, thread, this.s.db.logs[thread]));
        check(found, tr('engine.noNewPlan'));
        const parsed = parsePlan(
                found!.text,
                this.s.db.settings.islands,
                taskExtras(this.s, t),
                this.pathCheck(t),
                this.s.models,
            ),
            { assignments } = roundDelta(parsed.assignments, t.assignments);
        checkCapacity(t, assignments.length);
        return {
            turn: found!.turn,
            assignments,
            capacity: boardCapacity(t, assignments.length),
            problems: parsed.problems.map(m => say(this.s.db.settings.language, m)),
        };
    }
}
