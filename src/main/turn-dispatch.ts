import { checkedImages, saveImages } from './chat-images';
import { imageSupport } from '../shared/attachments';
import { conversationModels, conversationIsland, isEndpoint, scopedAcp } from '../shared/agents';
import type { WorkItem } from '../shared/work';
import { concat, tr, fields, msg, errorValue, MessageError } from '../shared/i18n';
import {
    firstThreadTitle,
    type WorkerReport,
    type Event,
    type Kind,
    type Thread,
    type Island,
    type Options,
} from '../shared/types';
import fs from 'node:fs';
import { CouncilAcp } from './council-acp';
import { current } from '../shared/tasks';
import path from 'node:path';
import { Activity } from '../shared/activity';
import { ledger } from '../shared/ledger';
import { slashAction } from '../shared/slash';
import { uuid, check, id, text, validOptions } from './store';
import { Claude } from './providers/claude';
import { Normalizer, category } from './providers/normalize';
import type { Run, ProviderAdapter } from './providers/types';
import { fake } from './providers/wire';
import { settle } from './receipts';
import { place } from './worktree';
import { turnOptions, taskFailure } from './task-recovery';
import type { Service } from './service';

// Pool lifetime, event persistence and permission revocation are shared with
// settings, recovery and removal. Dispatch only requests these operations.
interface TurnHost {
    journal(thread: string, turn: string, kind: Kind, data: Event['data']): void;
    workIssue(t: Thread, item: WorkItem): void;
    revokeAcp(t: Thread): void;
    adapter(key: string, t: Thread, i: Island): ProviderAdapter;
    busyWork(key: string): boolean;
    removeIdle(key: string): void;
    settleClaude(t: Thread): void;
    retiring(island: string): ReadonlySet<Promise<void>> | undefined;
}

/** One dispatcher per service. Background turns and the composer share its reservations. */
export class TurnDispatch {
    constructor(
        private readonly s: Service,
        private readonly host: TurnHost,
    ) {}
    // A warm Claude can start its own turn while the next user send is still taking its before-checkpoint.
    // Reserve the send, but do not journal its start or write stdin until Claude yields the session.
    private readonly reservedClaude = new Map<
        string,
        { run: Run; wait?: Promise<void>; release?: () => void }
    >();
    private readonly afterAuto = new Map<string, () => void>();

    beginAuto(previous: Run) {
        const key = previous.thread.id,
            slot = this.reservedClaude.get(key);
        if (slot && this.s.active.get(key) === slot.run) {
            this.s.active.delete(key);
            slot.wait = new Promise<void>(resolve => (slot.release = resolve));
        }
        try {
            this.s.send(key, '', previous.options, 'background', undefined, previous);
            return this.s.active.get(key)!;
        } catch (e) {
            if (slot) {
                this.s.active.set(key, slot.run);
                slot.release?.();
                slot.wait = undefined;
            }
            throw e;
        }
    }
    releaseReservations() {
        for (const slot of this.reservedClaude.values()) {
            slot.release?.();
            slot.wait = undefined;
        }
    }
    async interactive(key: string, prompt: string, o: Options, pictures?: unknown, draftId?: string) {
        const images = pictures === undefined ? undefined : checkedImages(pictures);
        const provider = this.s.pool.get(key);
        if (provider instanceof Claude && provider.followup) await provider.followup;
        if (this.s.active.get(key)?.backgroundAuto) {
            check(!this.afterAuto.has(key) && !this.reservedClaude.has(key), tr('work.queued'));
            await new Promise<void>(resolve => this.afterAuto.set(key, resolve));
        }
        if (!images) {
            this.s.send(key, prompt, o, 'composer', undefined, undefined, undefined, draftId);
            return;
        }
        // Do not clear image drafts just because a turn was created: a fresh handshake can still reject them.
        return new Promise<void>((resolve, reject) => {
            this.s.send(
                key,
                prompt,
                o,
                'composer',
                undefined,
                undefined,
                {
                    images,
                    finish: ok => (ok ? resolve() : reject(Error(tr('attach.notSent')))),
                },
                draftId,
            );
        });
    }
    async steer(key: string, turn: string, input: string | { text: string; replyTo: number }) {
        const thread = this.s.thread(key);
        check(!thread.council, tr('council.transcript'));
        const value = typeof input === 'string' ? input : input?.text;
        check(id(turn) && text(value, 200000) && value.trim());
        const replyTo = typeof input === 'string' ? undefined : input.replyTo;
        if (typeof input !== 'string') {
            const log = this.s.db.logs[key] ?? [];
            check(
                Number.isSafeInteger(replyTo) &&
                    log.some(
                        e =>
                            e.turnId === turn &&
                            e.seq === replyTo &&
                            e.kind === 'message.done' &&
                            !e.data.parent &&
                            e.data.questions?.length,
                    ) &&
                    !log.some(
                        e => e.kind === 'steer' && e.data.replyTo === replyTo && e.data.state === 'accepted',
                    ),
                tr('thread.questionExpired'),
            );
        }
        const action = slashAction(
            this.s.island(thread.island).provider,
            value,
            this.s.codexModes[thread.island],
        );
        check(
            action.kind === 'message' || action.kind === 'passthrough',
            action.kind === 'error' ? action.message : tr('thread.turnHasNotEnded'),
        );
        const r = this.s.active.get(key),
            a = this.s.pool.get(this.s.key(thread));
        check(
            r?.localTurn === turn ||
                this.s.db.logs[key]?.some(e => e.turnId === turn && e.kind === 'turn.started'),
            tr('thread.noActiveTurn'),
        );
        const data = { id: uuid(), text: value, ...(replyTo === undefined ? {} : { replyTo }) };
        this.s.record(key, turn, 'steer', { ...data, state: 'sent' });
        try {
            check(r?.localTurn === turn && a?.steer, tr('thread.noActiveTurn'));
            await a.steer(r, value);
            this.s.record(key, turn, 'steer', { ...data, state: 'accepted' });
            if (!r.n.ended) r.n.steer(value);
        } catch (err) {
            this.s.record(key, turn, 'steer', { ...data, state: 'failed', error: String(err) });
            throw err;
        }
    }

    send(
        ...[key, prompt, o, origin, receipt, previous, pictures, draftId]: Parameters<Service['send']>
    ): string {
        const s = this.s;
        const t = s.thread(key),
            i = conversationIsland(s.island(t.island), t.options);
        const discussion = !!t.council && i.provider === 'acp';
        check(
            !t.council ||
                (origin === 'council' &&
                    o.permission === t.workerAccess &&
                    (discussion
                        ? o.permission === 'ask' &&
                          !pictures &&
                          !o.mode &&
                          s.council.items.some(
                              c =>
                                  c.id === t.council!.id &&
                                  c.textOnly?.includes(i.id) &&
                                  !c.attachments &&
                                  c.entries.some(e => e.thread === key && e.status === 'running'),
                          )
                        : o.permission === 'read')),
            tr('council.transcript'),
        );
        // A provider-initiated follow-up is already running with the previous validated options.
        // New requests, including retries, must use the current model catalog.
        const session =
            i.provider === 'acp'
                ? s.sessionMenu(t, o, origin === 'composer' || origin === undefined)
                : undefined;
        const menu =
            session === null
                ? (s.models[i.id] ?? []).filter(m => m.capabilities?.effort?.source === 'agy-models')
                : (session?.models ?? conversationModels(i, s.models[i.id], t.remote));
        if (origin !== 'background' || o !== previous?.options) {
            const resume =
                !session &&
                t.remote &&
                !t.task &&
                !t.council &&
                !t.externalOrigin &&
                (origin === 'composer' || origin === undefined)
                    ? t.options
                    : undefined;
            validOptions(o, i.provider, i.preset, menu, i.model, resume);
        }
        const coordinationGuard = typeof origin === 'object' ? origin.coordinationGuard : undefined;
        const auto =
            typeof origin === 'object'
                ? origin.auto
                : origin === 'composer' || origin === 'council'
                  ? undefined
                  : origin;
        let compact = false,
            passthrough = false;
        if (origin === 'composer') {
            check(text(prompt, 200000), tr('thread.messageIsEmptyOrTooLong'));
            const action = slashAction(i.provider, prompt, s.codexModes[i.id]);
            if (pictures) {
                check(
                    action.kind === 'message' && !prompt.trimStart().startsWith('/'),
                    tr('attach.normalOnly'),
                );
                check(imageSupport(s, i, o.model) !== false, tr('attach.unsupported'));
            }
            if (action.kind === 'error') throw Error(action.message);
            check(action.kind !== 'options' && action.kind !== 'clear');
            compact = action.kind === 'compact';
            passthrough = action.kind === 'passthrough';
            if (compact) prompt = '/compact';
            if (action.kind === 'plan') {
                o = { ...o, mode: 'plan' };
                prompt = action.text;
            }
        }
        check(!s.checkpoints.exclusive.has(place(s, t).key), tr('thread.aRestoreOrCleanupIsInProgress'));
        check(!s.active.has(key), tr('thread.turnHasNotEnded'));
        if (auto !== 'background' && t.task && t.assignment) {
            const task = s.tasks.task(t.task),
                r = s.tasks.assignment(task, t.assignment).attempts.at(-1);
            if (r?.thread === key && r.status !== 'running')
                check(
                    task.assignments.filter(a => a.attempts.at(-1)?.status === 'running').length <
                        task.maxParallel,
                    tr('relay.parallelTurnLimitReached'),
                );
        }
        const reports: WorkerReport[] = [];
        // Reports must wait for an actual prompt, not become CLI command arguments or vanish on compact.
        if (auto !== 'background' && !receipt && !compact && !passthrough && !coordinationGuard) {
            for (const report of t.workerReports ?? []) {
                if (typeof report !== 'string' && report.receipt) continue;
                const note = typeof report === 'string' ? report : report.text;
                const combined = prompt ? prompt + '\n\n' + note : note;
                if (combined.length > 200000) break;
                reports.push(report);
                prompt = combined;
            }
        }
        if (t.workerAccess && t.workerAccess !== 'full')
            check(
                o.permission !== 'full' &&
                    (t.workerAccess !== 'read' || o.permission === 'read') &&
                    (!o.mode || o.mode === 'default' || o.mode === 'plan'),
            );
        check(
            auto === 'background' || (text(prompt, 200000) && prompt.trim()),
            tr('thread.messageIsEmptyOrTooLong'),
        );
        let request = prompt,
            preferFast = false,
            guardReviews: (() => void) | undefined;
        if (auto !== 'background' && t.task) {
            const task = s.tasks.task(t.task);
            if (
                origin === 'composer' &&
                task.phase === 'draft' &&
                t.role === 'coordinator' &&
                !compact &&
                !passthrough
            ) {
                request = tr('task.discussionPrompt', { task: task.title, goal: task.goal, message: prompt });
                check(text(request, 200000), tr('thread.messageIsEmptyOrTooLong'));
            }
            const assignment = task.assignments.find(a => a.id === t.assignment);
            preferFast =
                i.provider === 'codex' &&
                !!assignment &&
                assignment.fast === undefined &&
                task.codexFast === true;
            if (
                origin === 'composer' &&
                assignment &&
                !compact &&
                !passthrough &&
                current(assignment)?.thread === key
            ) {
                // A composer model change can omit Fast. The approved row is
                // still binding on this thread, not on a relay destination.
                if (assignment.island === i.id && assignment.fast !== undefined) {
                    check(assignment.fast || !o.fast, tr('store.invalidTurnSettings'));
                    if (assignment.fast && !o.fast) {
                        check(i.provider === 'codex', tr('fast.unavailable'));
                        o = { ...o, fast: true };
                    }
                }
                const context = s.tasks.handoff(task, assignment);
                if (context) request = context + '\n\n' + prompt;
                check(text(request, 200000), tr('thread.messageIsEmptyOrTooLong'));
            }
            if (assignment || receipt?.kind === 'report')
                guardReviews = s.tasks.guardReviews(task, assignment, receipt);
            s.limits.preflight(task, assignment);
        }
        if (auto !== 'background') o = turnOptions(i, o, menu);
        const turn = receipt?.turn ?? uuid(),
            act = new Activity(),
            carried = s.deliveries.carry(t, turn, reports);
        let last = '';
        const cwd = place(s, t).cwd;
        check(fs.existsSync(cwd), tr('worktree.folderMissing', { path: cwd }));
        const overlap = path.relative(cwd, s.db.root),
            dataInside =
                !path.isAbsolute(overlap) && overlap !== '..' && !overlap.startsWith('..' + path.sep);
        const skip =
            discussion || !s.db.settings.checkpoints.enabled
                ? { skipped: 'disabled', ...fields('detail', msg('thread.checkpointsDisabled')) }
                : dataInside
                  ? { skipped: 'error', ...fields('detail', msg('thread.cooplandSFolderCannotBeInsideThe')) }
                  : null;
        const capture = (phase: 'before' | 'after', signal?: AbortSignal) =>
            s.checkpoints.capture(t, turn, phase, signal).then(p => s.record(key, turn, 'checkpoint', p));
        if (pictures && !t.council) saveImages(s.db.root, key, turn, pictures.images);
        let sent = auto === 'background',
            accepted = false;
        // A local turn reservation is not a prompt write. Hold the echo and title
        // through checkpoints, validation and provider handshake. Never put the
        // renderer recovery copy (or a prompt rejected here) in the journal.
        let echo: Event['data'] | undefined;
        const recordPrompt = () => {
            if (!echo || s.closing) return;
            if (!t.title && t.role !== 'coordinator') {
                t.title = firstThreadTitle(prompt);
                s.db.save();
                s.changed();
            }
            this.host.journal(key, turn, 'message.done', echo);
            echo = undefined;
        };
        const n = new Normalizer(
            (kind, data) => {
                if (s.closing) return;
                if (kind === 'turn.started') {
                    if (draftId) data.draftId = draftId;
                    delete t.resumeHold;
                    delete t.resetOnce;
                    Object.assign(data, {
                        effort: o.effort,
                        kind:
                            auto === 'background'
                                ? 'auto'
                                : (t.role ?? (t.assignment ? 'assignment' : 'chat')),
                        ...(auto === 'background' ? { trigger: 'background' } : {}),
                        task: t.task,
                    });
                    s.monitor.box.close(
                        i => i.thread === key && i.kind === 'limit',
                        auto === 'resume' ? 'auto' : 'user',
                    );
                }
                if (kind === 'message.done' && data.role === 'user' && auto) data.auto = auto;
                if (kind === 'message.done' && data.role === 'user' && data.id === 'prompt' && pictures)
                    data.images = pictures.images.map(image => image.name);
                if (
                    kind === 'turn.ended' &&
                    t.assignment &&
                    (data.status === 'failed' || data.status === 'limit')
                ) {
                    data.failure = taskFailure(s.db.logs[key] ?? [], turn, data.status, sent);
                    if (data.failure.reason === 'auth') s.tasks.recovery.hold(i);
                }
                if (draftId && kind === 'message.done' && data.role === 'user' && data.id === 'prompt') {
                    echo = data;
                    return;
                }
                if (draftId && kind === 'turn.ended') {
                    if (data.status === 'completed') recordPrompt();
                    data.draftId = draftId;
                    data.delivery =
                        accepted || data.status === 'completed' ? 'accepted' : sent ? 'unknown' : 'unsent';
                }
                if (kind === 'turn.ended' && pictures) {
                    pictures.finish?.(data.status === 'completed');
                    pictures = undefined;
                    delete r.images;
                }
                if (kind === 'turn.ended' && data.status === 'interrupted' && r.budget) {
                    data.reason = 'budget';
                    data.budget = r.budget;
                }
                if (kind === 'turn.ended' && data.status === 'limit') {
                    // A refused automatic continuation stops at this checkpoint.
                    // Do not arm another attempt from the provider's next reset.
                    if (isEndpoint(i) || i.provider === 'acp' || auto === 'resume') {
                        t.resumeHold = { turn, reason: 'unknown' };
                        s.db.save();
                    }
                    s.hooks.quota?.(i.id, 'turn-limit', { provider: i.provider, model: o.model });
                }
                if (
                    kind === 'turn.ended' &&
                    t.role === 'coordinator' &&
                    t.task &&
                    s.tasks.task(t.task).coordinator?.planning
                )
                    data.planning = true;
                const write = (k: typeof kind, d: typeof data) => this.host.journal(key, turn, k, d);
                if (kind !== 'activity') write(kind, data);
                if (kind === 'work.updated') {
                    if (s.monitor.progress(key, turn, kind)) s.pushIndex();
                    if (data.status === 'running') this.host.removeIdle(key);
                    else if (i.provider === 'claude') queueMicrotask(() => this.host.settleClaude(t));
                    if (data.status === 'lost' || data.status === 'failed')
                        this.host.workIssue(t, data as WorkItem);
                    return;
                }
                if (kind === 'steer' || data.parent) {
                    if (data.parent && s.monitor.progress(key, turn, kind)) s.pushIndex();
                    return;
                }
                if (kind === 'usage') s.limits.usage(t, turn, data);
                if (n.ended && (kind.startsWith('input.') || kind.startsWith('approval.'))) {
                    if (s.monitor.event(t, turn, kind, data)) s.pushIndex();
                    return;
                }
                if (n.ended && kind !== 'turn.ended') return;
                const label = act.apply(kind, data);
                const signature = JSON.stringify(label);
                if (signature !== last) {
                    last = signature;
                    write('activity', fields('label', label));
                }
                if (kind === 'turn.ended') {
                    if (data.status !== 'completed') this.host.revokeAcp(t);
                    if (receipt && settle(receipt)) {
                        s.db.save();
                        s.deliveries.syncInbox();
                    }
                    if (carried.map(settle).some(Boolean)) {
                        s.db.save();
                        s.deliveries.syncInbox();
                    }
                    s.active.delete(key);
                    const slot = this.reservedClaude.get(key);
                    if (r.backgroundAuto && slot?.wait) {
                        s.active.set(key, slot.run);
                        slot.release?.();
                        slot.wait = undefined;
                    }
                    const next = this.afterAuto.get(key);
                    this.afterAuto.delete(key);
                    next?.();
                    if (i.provider === 'claude') queueMicrotask(() => this.host.settleClaude(t));
                    if (skip) s.record(key, turn, 'checkpoint', { phase: 'after', ms: 0, ...skip });
                    else
                        r.afterPoint = s.checkpoints.capture(t, turn, 'after').then(data => {
                            const at = Date.now();
                            s.record(key, turn, 'checkpoint', data);
                            return { data, at };
                        });
                }
                const updated = s.monitor.event(t, turn, kind, data);
                s.tasks.event(t, turn, kind, data);
                if (kind === 'turn.ended' && data.status === 'limit') s.limits.planPaused(t);
                if (kind === 'turn.ended' && t.council) queueMicrotask(() => s.council.ended(t));
                else if (kind === 'turn.ended') s.collab.ended(t, r.afterPoint, !!coordinationGuard);
                else if (
                    kind === 'usage' ||
                    kind === 'approval.requested' ||
                    kind === 'approval.resolved' ||
                    kind === 'activity'
                )
                    s.collab.activity(t);
                if (updated || kind === 'turn.started' || kind === 'turn.ended') s.pushIndex();
            },
            i.id,
            t.baseline,
            0,
            cwd,
        );
        if (i.provider !== 'acp') n.previousContext(ledger(s.db.logs[key]).context);
        const r: Run = {
            compact,
            acpCatalog:
                scopedAcp(i) &&
                !session &&
                o.effort &&
                (origin === 'composer' || origin === undefined) &&
                !t.task &&
                !t.council &&
                !t.delegatedFrom &&
                !t.externalOrigin &&
                !s.modelStatus[i.id]?.loading &&
                !s.modelStatus[i.id]?.failed
                    ? menu.find(
                          row =>
                              row.acpCatalog &&
                              (o.model || i.model ? row.model === (o.model || i.model) : row.default) &&
                              row.acpCatalogVersion &&
                              row.acpCatalogVersion === s.acp[i.id]?.version,
                      )
                    : undefined,
            preferFast,
            autoAllow: c => s.autoAllow(t, c),
            sharedModules: c => s.sharedModules(t, c),
            backgroundAuto: auto === 'background',
            thread: t,
            cwd,
            extraDirs: discussion ? [] : s.extraDirs(t),
            text: request,
            images: pictures?.images,
            localTurn: turn,
            beforePrompt: () => {
                if (t.assignment && s.tasks.recovery.held(i.id)) throw new MessageError(msg('recovery.auth'));
                guardReviews?.();
                coordinationGuard?.();
                recordPrompt();
                sent = true;
            },
            handoff: () => {
                if (receipt?.state === 'queued') s.deliveries.change(receipt, 'sending');
                for (const x of carried) if (x.state === 'queued') s.deliveries.change(x, 'sending');
            },
            accepted: () => {
                if (draftId && n.ended) return;
                accepted = true;
                recordPrompt();
                pictures?.finish?.(true);
                if (receipt?.state === 'sending') s.deliveries.change(receipt, 'accepted');
                s.deliveries.delivered(t, carried);
            },
            options: o,
            island: i,
            n,
            cancel: false,
            approvals: new Map(),
            inputs: new Map(),
        };
        delete t.archivedAt;
        if (t.task || o.permission !== 'ask' || (o.mode && o.mode !== 'default')) this.host.revokeAcp(t);
        t.options = o;
        if (!draftId && !t.title && t.role !== 'coordinator') t.title = firstThreadTitle(prompt);
        s.db.save();
        this.host.removeIdle(key);
        if (coordinationGuard) s.collab.coordinationTurns.add(r);
        s.active.set(key, r);
        // A reserved Claude turn can wait before it journals turn.started.
        s.changed();
        if (auto === 'background') {
            n.emit('turn.started', {});
            if (!skip && previous?.afterPoint)
                void previous.afterPoint.then(({ data, at }) => {
                    if (data.commit)
                        s.record(key, turn, 'checkpoint', {
                            ...data,
                            phase: 'before',
                            sourceAt: at,
                            ms: 0,
                        });
                });
            return turn;
        }
        const warm = s.pool.get(key),
            handoff = warm instanceof Claude ? warm.followup : undefined;
        const reserve = !!handoff || (!skip && warm instanceof Claude && this.host.busyWork(key));
        if (reserve) this.reservedClaude.set(key, { run: r });
        else n.start(prompt);
        const resumed = !!t.remote;
        const admit = async () => {
            const slot = this.reservedClaude.get(key)!;
            if (handoff) await handoff;
            while (slot.wait) await slot.wait;
            this.reservedClaude.delete(key);
            if (s.closing) return;
            t.options = o;
            s.db.save();
            n.start(prompt);
        };
        const dispatch = async () => {
            if (!skip) {
                const ctl = new AbortController();
                s.preparing.set(key, ctl);
                if (!reserve) n.emit('activity', fields('label', msg('activity.checkpoint')));
                let failure: unknown;
                try {
                    await capture('before', ctl.signal);
                } catch (e) {
                    failure = e;
                } finally {
                    s.preparing.delete(key);
                    if (!s.closing && !s.active.has(key)) s.pushIndex();
                }
                if (reserve) await admit();
                if (failure) throw failure;
                if (s.closing || n.ended) return;
                if (ctl.signal.aborted) {
                    n.end('interrupted');
                    return;
                }
                n.emit('activity', fields('label', msg('provider.waitingForResponse')));
            } else {
                if (reserve) await admit();
                s.record(key, turn, 'checkpoint', { phase: 'before', ms: 0, ...skip });
            }
            if (!n.ended && !s.closing) {
                const exits = i.provider === 'claude' ? this.host.retiring(i.id) : undefined;
                if (exits?.size) {
                    n.emit('activity', fields('label', msg('provider.connecting')));
                    await Promise.all(exits);
                }
                if (s.closing || n.ended || r.cancel) return;
                r.dispatching = true;
                const key = s.key(t);
                if (discussion) {
                    const isolated = new CouncilAcp(s.db);
                    s.pool.set(key, isolated);
                    try {
                        await isolated.send(r);
                    } finally {
                        s.pool.delete(key);
                    }
                    return;
                }
                r.getMcp = () => (s.closing || n.ended || r.cancel ? undefined : s.collab.endpoint(t.id));
                const adapter = this.host.adapter(key, t, i);
                r.handoff?.();
                if (fake() && receipt && prompt.includes('[[fake:hold-ack]]')) {
                    r.fixtureHold = true;
                    return;
                }
                try {
                    await adapter.send(r);
                } catch (e) {
                    // Only a transport code before the first possible prompt write. Never replay a
                    // receipt, an ambiguous write, or a provider's textual error. One delayed retry.
                    if (
                        !t.assignment ||
                        draftId ||
                        sent ||
                        receipt ||
                        carried.length ||
                        r.cancel ||
                        n.ended ||
                        !['EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET'].includes(
                            (e as NodeJS.ErrnoException).code ?? '',
                        )
                    )
                        throw e;
                    r.dispatching = false;
                    await new Promise(resolve => setTimeout(resolve, 1000));
                    if (r.cancel || n.ended || s.closing) return;
                    if (s.tasks.recovery.held(i.id)) throw new MessageError(msg('recovery.auth'));
                    r.dispatching = true;
                    await adapter.send(r);
                }
            }
        };
        void dispatch().catch(e => {
            if (i.provider === 'claude' && !this.host.busyWork(t.id) && s.active.get(t.id) === r)
                s.pool.get(t.id)?.close();
            if (!n.ended) {
                if (resumed)
                    n.emit('error', {
                        category: 'protocol',
                        ...fields(
                            'message',
                            concat(msg('provider.cannotStartATurnInTheOriginal'), e.message),
                        ),
                        willRetry: false,
                        resume: true,
                    });
                const kind =
                    e instanceof MessageError && e.messageMsg.code === 'recovery.auth'
                        ? 'auth'
                        : category([errorValue(e), e.code]);
                n.end('failed', errorValue(e), kind);
            }
        });
        return turn;
    }
    async stop(key: string) {
        const t = this.s.thread(key),
            r = this.s.active.get(key);
        check(r, tr('thread.noActiveTurn'));
        this.s.collab.expire(key);
        if (t.assignment && t.task) {
            const a = this.s.tasks.assignment(this.s.tasks.task(t.task), t.assignment);
            const attempt = current(a);
            if (attempt?.thread === key) {
                attempt.stopRequested = true;
                this.s.db.save();
            }
        }
        if (r.fixtureHold) {
            r.n.end('interrupted');
            return;
        }
        const preparing = this.s.preparing.get(key);
        if (preparing && !r.backgroundAuto) {
            preparing.abort();
            return;
        }
        if (!r.dispatching && !r.backgroundAuto) {
            r.cancel = true;
            r.n.end('interrupted');
            return;
        }
        await this.s.pool.get(this.s.key(t))!.stop(r);
    }
}
