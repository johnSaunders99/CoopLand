import {
    type Council,
    type CouncilCommand,
    type CouncilSetup,
    type Entry,
    type Seat,
    type Step,
    canConvene,
    councilRunning as live,
    councilLines,
    councilOptions,
    selectedLines,
    councilPrompt,
    councilRecipients,
    reviewEffort,
    reviewLabels,
    peerReview,
} from '../shared/council';
import { attachmentContext, checkAudience, checkedFiles, readImages, saveImages } from './chat-images';
import { imageSupport, type ChatImage, type ConfirmedFiles } from '../shared/attachments';
import { verifiedCapabilities } from '../shared/agents';
import { turnOptions } from './task-recovery';
import { supportsReadonly } from '../shared/collab';
import { ledger, tokenSum } from '../shared/ledger';
import { fields, msg, tr } from '../shared/i18n';
import { validCap } from '../shared/quota';
import { removalPending, type Options, type Thread } from '../shared/types';
import { grantLimits, councilCovers, sameOrigin, type CouncilGrant } from '../shared/council-tools';
import { publicValue } from './collab-mcp';
import type { Run } from './providers/types';
import type { Service } from './service';
import { check, id, text, uuid, validOptions } from './store';
import { checkSetup, CouncilGrants, CouncilStore, validSeat } from './council-store';

const ready = (c: Council) => c.phase === 'deciding' || c.phase === 'set-aside';
const used = (c: Council) => c.entries.reduce((n, e) => n + e.tokens, 0);
const done = (c: Council, step: Step, seat: number) =>
    c.entries.some(
        e => e.step === step && e.seat === seat && e.round === c.round && e.status === 'completed',
    );

// One fresh transcript per seat and step. There is no delegatedFrom link:
// the decision belongs to the user, not to a parent agent or its worker report queue.
export class CouncilRunner {
    private mcp = new WeakMap<Council, CouncilGrant>();
    private deadlines = new WeakMap<CouncilGrant, number>();
    private store: CouncilStore;
    // MCP grants and receipts (150-TABLE). Created only by the local preauthorize command.
    readonly grants: CouncilGrants;
    revision = 0;
    constructor(private s: Service) {
        this.store = new CouncilStore(s.db.root);
        this.grants = new CouncilGrants(s.db.root);
        // Only ordinary chat grants can resume. Never reconstruct a task
        // capability from the grant file, even before the panel attaches.
        for (const g of this.grants.grants)
            if (!g.task) this.deadlines.set(g, performance.now() + (g.expiresAt - Date.now()));
    }
    // Project closed windows onto the expired boundary for both grantState
    // and councilCovers. Observations only narrow a grant; no read writes it.
    grantTime(g: CouncilGrant, now: number) {
        if (g.task && this.s.authority.panel)
            return this.s.authority.panel.councilOpen(g) ? now : g.expiresAt;
        const deadline = this.deadlines.get(g);
        if (deadline !== undefined && performance.now() < deadline && now >= g.createdAt && now < g.expiresAt)
            return now;
        this.deadlines.delete(g);
        return g.expiresAt;
    }
    get items() {
        return this.store.items;
    }
    running(origin: string) {
        return this.items.some(c => c.origin === origin && live(c));
    }
    private save() {
        this.store.save();
        this.revision++;
        this.syncInbox();
        this.s.pushIndex();
    }
    private syncInbox() {
        const monitor = this.s.monitor;
        const wants = this.items.filter(c => ready(c) || c.phase === 'paused');
        const keyFor = (c: Council) =>
            'council:' +
            c.id +
            ':' +
            c.round +
            ':' +
            (ready(c) ? 'decision' : c.pausedFor + ':' + c.entries.length);
        const keys = new Set(wants.map(keyFor));
        monitor.box.close(i => i.kind === 'council' && !keys.has(i.key));
        for (const c of wants) {
            const key = keyFor(c);
            const deferred = c.phase === 'set-aside';
            const reminder = monitor.box.items.find(i => i.key === key && i.state === 'open');
            if (reminder) {
                if (!!reminder.deferred !== deferred) {
                    reminder.deferred = deferred;
                    monitor.box.save();
                }
                continue;
            }
            monitor.add({
                kind: 'council',
                thread: c.origin,
                key,
                deferred,
                ...fields('title', msg(ready(c) ? 'council.waiting' : 'council.paused')),
                detail: c.question.slice(0, 200),
            });
        }
    }
    private finish(e: Entry) {
        const log = this.s.db.logs[e.thread] ?? [];
        const end = log.filter(row => row.kind === 'turn.ended').at(-1);
        e.tokens = tokenSum(ledger(log).total) ?? 0;
        e.text =
            log
                .filter(
                    row => row.kind === 'message.done' && row.data.role === 'assistant' && !row.data.parent,
                )
                .at(-1)?.data.text ?? '';
        e.status = end?.data.status === 'completed' && e.text.trim() ? 'completed' : 'failed';
    }
    // After a stop, a late reply is recorded (usage and text stay in the entry and the
    // transcript) but never becomes a result that could be adopted or handed back.
    private settle(c: Council, e: Entry) {
        this.finish(e);
        if (c.phase === 'stopped' && e.status === 'completed') e.status = 'failed';
    }
    private keepGrants() {
        const threads = new Set(this.s.db.state.threads.map(t => t.id));
        const pruned = this.grants.retain(threads);
        const released = this.grants.reconcile(new Set(this.items.map(c => c.id)));
        if ((pruned || released) && this.grants.available) this.grants.save();
    }
    // Never run a model on startup. Preserve finished seats even if we closed between the
    // durable turn.ended event and saving the step.
    recover() {
        const old = this.items.length;
        const threads = new Map(this.s.db.state.threads.map(t => [t.id, t]));
        this.store.items = this.items.filter(
            c => threads.has(c.origin) && !removalPending(this.s.db.state, c.origin),
        );
        let changed = old !== this.items.length;
        for (const c of this.items) {
            for (const e of c.entries) {
                const child = threads.get(e.thread);
                if (
                    !child ||
                    child.council?.id !== c.id ||
                    child.council.origin !== c.origin ||
                    removalPending(this.s.db.state, e.thread)
                ) {
                    if (e.text || e.status !== 'failed') {
                        e.status = 'failed';
                        e.text = '';
                        changed = true;
                    }
                } else if (e.status === 'running') {
                    this.settle(c, e);
                    changed = true;
                }
            }
            if (live(c)) {
                c.phase = 'paused';
                c.pausedFor = 'interrupted';
                changed = true;
            }
        }
        if (changed) this.save();
        else this.syncInbox();
        try {
            this.keepGrants();
        } catch {
            // Grant housekeeping never blocks recovery; the next save retries it.
        }
    }
    forget(t: Thread) {
        if (this.grants.grants.some(g => g.origin === t.id)) {
            this.grants.grants = this.grants.grants.filter(g => g.origin !== t.id);
            this.grants.requests = this.grants.requests.filter(r => r.thread !== t.id);
            try {
                if (this.grants.available) this.grants.save();
            } catch {
                // Removing a chat must not fail on grant housekeeping. retain() repeats it on load.
            }
        }
        if (!this.items.some(c => c.origin === t.id || c.id === t.council?.id)) return;
        this.store.items = this.items.filter(c => c.origin !== t.id);
        for (const c of this.items)
            for (const e of c.entries)
                if (e.thread === t.id) {
                    e.text = '';
                    e.status = 'failed';
                }
        this.save();
    }
    // Public for the MCP preview, which reports these checks per seat without starting anything.
    options(seat: Seat, review: boolean, textOnly?: string[]): Options {
        const i = this.s.island(seat.island);
        const discussion = !!textOnly?.includes(i.id);
        check(discussion ? i.provider === 'acp' : supportsReadonly(i), tr('council.acpConsent'));
        const { db, models, modelStatus, acp } = this.s;
        const effort = review
            ? reviewEffort(seat, { settings: db.settings, models, modelStatus, acp })
            : seat.effort;
        check(
            !effort || verifiedCapabilities(this.s, i, seat.model).efforts.includes(effort),
            tr('relay.selectedModelDoesNotSupportThisEffort'),
        );
        const o: Options = { model: seat.model, effort, permission: discussion ? 'ask' : 'read' };
        validOptions(o, i.provider, i.preset, this.s.models[i.id], i.model);
        return o;
    }
    private source(id: string) {
        const t = this.s.thread(id);
        check(canConvene(t));
        return t;
    }
    private pause(c: Council, reason: NonNullable<Council['pausedFor']>) {
        c.phase = 'paused';
        c.pausedFor = reason;
        this.save();
    }
    // Check each batch and the final provider handoff, not just tools/call.
    // A subsequent explicit retry/revision by the user is a separate decision.
    private checkMcp(c: Council) {
        const grant = this.mcp.get(c);
        if (!grant) return;
        const origin = this.source(c.origin);
        const seats = c.synthesis ? [...c.seats, c.synthesis] : c.seats;
        const board = origin.task && this.s.tasks.task(origin.task);
        check(
            this.s.collab.cfg.enabled &&
                !this.s.closing &&
                sameOrigin(grant, origin) &&
                !origin.relayFrom &&
                !origin.externalOrigin &&
                !removalPending(this.s.db.state, origin.id) &&
                (!board ||
                    (board.coordinator?.thread === origin.id &&
                        board.project === origin.project &&
                        !board.halted &&
                        !board.budget)) &&
                grant.councils.includes(c.id) &&
                this.grants.grants.includes(grant) &&
                !c.attachments &&
                c.cap &&
                used(c) < c.cap &&
                councilCovers(
                    grant,
                    {
                        origin: c.origin,
                        islands: seats.map(x => x.island),
                        acp: seats.filter(x => this.s.island(x.island).provider === 'acp').map(x => x.island),
                        cap: c.cap,
                        rounds: c.rounds,
                    },
                    this.grantTime(grant, Date.now()),
                    true,
                ).ok,
            tr('cardPlan.stale'),
        );
    }
    bindPrompt(r: Run) {
        const c = this.items.find(c => c.id === r.thread.council?.id);
        if (!c || !this.mcp.has(c)) return;
        const before = r.beforePrompt;
        r.beforePrompt = () => {
            this.checkMcp(c);
            check(
                this.s.active.get(r.thread.id) === r &&
                    !r.n.ended &&
                    !r.cancel &&
                    live(c) &&
                    c.entries.some(e => e.status === 'running' && e.thread === r.thread.id) &&
                    !this.s.limits.executionHeld(r.island.id, r.options.model) &&
                    publicValue(r.text),
                tr('cardPlan.stale'),
            );
            before?.();
        };
    }
    private advance(c: Council, initial?: ChatImage[]) {
        const seats = c.seats.map((_, n) => n);
        const pending = (step: Step) => seats.filter(n => !done(c, step, n));
        const step: Step = pending('draft').length
            ? 'draft'
            : peerReview(c) && pending('review').length
              ? 'review'
              : 'synthesis';
        // The cap gates the next model call, not the user's access to finished results.
        if (step === 'synthesis' && (!c.synthesis || done(c, step, -1))) {
            c.phase = 'deciding';
            delete c.pausedFor;
            this.save();
            return;
        }
        if (c.cap != null && used(c) >= c.cap) return this.pause(c, 'budget');
        this.checkMcp(c);
        const origin = this.source(c.origin);
        const slots = step === 'synthesis' ? [-1] : pending(step);
        const a = c.attachments;
        const batch = slots.map(n => {
            const seat = n < 0 ? c.synthesis! : c.seats[n];
            const index = n < 0 ? c.seats.length : n;
            const model = a?.models[index];
            const options = this.options(model ? { ...seat, model } : seat, step === 'review', c.textOnly);
            const pictures = !!a?.images.length && a.receive[index];
            if (pictures)
                check(
                    imageSupport(this.s, this.s.island(seat.island), options.model) !== false,
                    tr('attach.unsupported'),
                );
            const context = a ? attachmentContext(a.files, !!a.images.length && !pictures) : '';
            const labels = step === 'review' ? reviewLabels(c, n) : undefined;
            const settings = this.s.db.settings;
            const prompt =
                councilPrompt(c, step, n, labels ?? [], settings.language, settings.islands) +
                (context ? '\n\n' + context : '');
            check(text(prompt, 200000), tr('thread.messageIsEmptyOrTooLong'));
            if (this.mcp.has(c)) check(publicValue(prompt), tr('cardPlan.stale'));
            return { n, seat, options, labels, prompt, pictures };
        });
        const held = batch.some(({ seat, options }) =>
            this.s.limits.executionHeld(seat.island, options.model),
        );
        const available = this.s.collab.freeSlots(c.origin);
        check(held || available > 0, tr('polish.busy'));
        // Persist once, only after prompt and capacity validation. Queued seats and retries
        // reload the confirmed originals rather than reopening the user's source files.
        if (initial?.length) saveImages(this.s.db.root, c.origin, c.id, initial);
        if (held) return this.pause(c, 'quota');
        const images = batch.slice(0, available).some(j => j.pictures)
            ? (initial ?? readImages(this.s.db.root, c.origin, c.id))
            : undefined;
        check(!images || JSON.stringify(images.map(i => i.name)) === JSON.stringify(a?.images));
        c.phase = step === 'draft' ? 'drafting' : step === 'review' ? 'reviewing' : 'synthesizing';
        delete c.pausedFor;
        // Reserve the entire batch before the first provider can finish.
        const jobs = batch.slice(0, available).map(job => {
            const { n, seat, options, labels } = job;
            const thread = this.s.createCouncilThread(
                origin,
                c.id,
                seat.island,
                options,
                tr('council.title') +
                    ' · ' +
                    c.round +
                    ' · ' +
                    (n < 0 ? 'Σ' : String.fromCharCode(65 + n)) +
                    ' · ' +
                    tr('council.' + step) +
                    ' · ' +
                    c.question.slice(0, 40),
            );
            const entry: Entry = {
                thread,
                seat: n,
                round: c.round,
                step,
                status: 'running',
                tokens: 0,
                text: '',
                labels,
            };
            c.entries.push(entry);
            return { ...job, entry };
        });
        this.save();
        for (const { entry, options, prompt, pictures } of jobs) {
            try {
                this.s.send(
                    entry.thread,
                    prompt,
                    options,
                    'council',
                    undefined,
                    undefined,
                    pictures && images ? { images } : undefined,
                );
            } catch {
                entry.status = 'failed';
            }
        }
        if (jobs.every(j => j.entry.status === 'failed')) this.pause(c, 'interrupted');
        else if (jobs.some(j => j.entry.status === 'failed')) this.save();
    }
    ended(t: Thread) {
        if (!t.council) return;
        const c = this.items.find(x => x.id === t.council!.id);
        const entry = c?.entries.find(e => e.thread === t.id && e.status === 'running');
        if (!c || !entry || this.s.closing) return;
        this.settle(c, entry);
        if (!live(c) || c.entries.some(e => e.status === 'running')) {
            this.save();
            return;
        }
        // Retries retain past attempts for accounting; only unresolved slots block the next phase.
        const failures = c.entries.filter(
            e => e.round === c.round && e.status === 'failed' && !done(c, e.step, e.seat),
        );
        if (failures.length) {
            const quota = failures.some(
                e =>
                    this.s.db.logs[e.thread]?.filter(row => row.kind === 'turn.ended').at(-1)?.data.status ===
                    'limit',
            );
            this.pause(c, quota ? 'quota' : 'interrupted');
            return;
        }
        try {
            this.advance(c);
        } catch {
            this.pause(c, 'interrupted');
        }
    }
    // MCP entry (150-TABLE): the same validation and runner as the window, with the council ID
    // reserved by the caller's receipt beforehand. Never reachable from IPC; never attaches files.
    convene(setup: CouncilSetup, preset: string, grant: CouncilGrant) {
        check(id(preset) && !this.items.some(c => c.id === preset));
        return this.begin(setup, undefined, preset, grant);
    }
    // Local-only: the window's IPC is the sole source of grants. MCP tools never call this.
    private preauthorize(a: Extract<CouncilCommand, { op: 'preauthorize' }>) {
        const keys = ['op', 'origin', 'islands', 'textOnly', 'rounds', 'cap', 'uses', 'minutes'];
        check(Object.keys(a).every(k => keys.includes(k)));
        const origin = this.source(a.origin);
        const textOnly = a.textOnly ?? [];
        const uses = a.uses ?? 1;
        check(
            Array.isArray(a.islands) &&
                a.islands.length >= 1 &&
                a.islands.length <= grantLimits.islands &&
                a.islands.every(id) &&
                new Set(a.islands).size === a.islands.length &&
                Array.isArray(textOnly) &&
                textOnly.length <= grantLimits.textOnly &&
                new Set(textOnly).size === textOnly.length &&
                textOnly.every(k => a.islands.includes(k)) &&
                (a.rounds === 1 || a.rounds === 2) &&
                a.cap !== null &&
                validCap(a.cap) &&
                Number.isInteger(uses) &&
                uses >= 1 &&
                uses <= grantLimits.uses &&
                Number.isInteger(a.minutes) &&
                a.minutes >= 1 &&
                a.minutes <= grantLimits.minutes,
        );
        // Grant only what a seat can use: read-only islands, or ACP as an explicit text seat.
        for (const key of a.islands) {
            const i = this.s.island(key);
            check(
                textOnly.includes(key) ? i.provider === 'acp' : supportsReadonly(i),
                tr('council.acpConsent'),
            );
        }
        check(this.grants.grants.length < grantLimits.grants);
        const now = Date.now();
        const grant: CouncilGrant = {
            id: uuid(),
            source: 'local',
            origin: a.origin,
            project: origin.project,
            task: origin.task,
            islands: [...a.islands],
            textOnly: [...textOnly],
            rounds: a.rounds,
            cap: a.cap,
            uses,
            councils: [],
            createdAt: now,
            expiresAt: now + a.minutes * 60000,
        };
        this.deadlines.set(grant, performance.now() + (grant.expiresAt - now));
        this.grants.grants.push(grant);
        try {
            this.grants.save();
        } catch (e) {
            this.grants.grants.pop();
            throw e;
        }
        return grant.id;
    }
    private revoke(grant: string) {
        check(id(grant));
        const g = this.grants.grants.find(x => x.id === grant);
        check(g);
        g.revokedAt ??= Date.now();
        // Fail closed in this process even if the disk rejects the revocation.
        this.grants.save();
    }
    private begin(
        setup: CouncilSetup,
        attachments: ConfirmedFiles | undefined,
        preset?: string,
        grant?: CouncilGrant,
    ) {
        {
            checkSetup(setup);
            check(!setup.textOnly || attachments === undefined, tr('council.acpFiles'));
            const host = this.source(setup.origin);
            if (setup.mode === 'compare' && setup.synthesis) {
                // A newly created chat resolves its default model and effort at creation.
                const selected = turnOptions(
                    this.s.island(host.island),
                    this.options(setup.synthesis, false, setup.textOnly),
                    this.s.models[host.island],
                );
                check(
                    setup.synthesis.island === host.island &&
                        selected.model === host.options.model &&
                        selected.effort === host.options.effort,
                    tr('tea.previewChanged'),
                );
            }
            check(this.s.collab.cfg.enabled);
            check(!this.running(setup.origin), tr('council.active'));
            for (const seat of setup.seats) this.options(seat, false, setup.textOnly);
            if (setup.synthesis) this.options(setup.synthesis, false, setup.textOnly);
            const c: Council = {
                ...structuredClone(setup),
                id: preset ?? uuid(),
                createdAt: Date.now(),
                round: 1,
                phase: 'drafting',
                entries: [],
            };
            let initial: ChatImage[] | undefined;
            if (attachments !== undefined) {
                const { files, images } = checkedFiles(attachments);
                const rows = councilRecipients(this.s.index(), c.seats, c.synthesis, c.mode);
                checkAudience(rows, !!images.length, attachments.confirm);
                c.attachments = {
                    files,
                    images: images.map(i => i.name),
                    receive: rows.map(r => r.images !== false),
                    models: rows.map(r => r.model),
                };
                initial = images;
            }
            if (grant) this.mcp.set(c, grant);
            this.items.push(c);
            try {
                this.advance(c, initial);
            } catch (e) {
                if (c.entries.length) this.pause(c, 'interrupted');
                else this.items.pop();
                throw e;
            }
            return c.id;
        }
    }
    command(a: CouncilCommand) {
        return this.runCommand(a);
    }
    retryMcp(id: string, cap: number | undefined, grant: CouncilGrant) {
        return this.runCommand({ op: 'retry', id, ...(cap !== undefined && { cap }) }, grant);
    }
    private async runCommand(a: CouncilCommand, grant?: CouncilGrant): Promise<string | void> {
        check(a && typeof a === 'object' && !this.s.closing);
        if (a.op === 'start') return this.begin(a.setup, a.attachments);
        if (a.op === 'preauthorize') return this.preauthorize(a);
        if (a.op === 'revoke') return this.revoke(a.grant);
        check(id(a.id));
        const c = this.items.find(x => x.id === a.id);
        check(c && !['adopted', 'stopped'].includes(c.phase));
        if (a.op === 'stop') {
            c.phase = 'stopped';
            delete c.pausedFor;
            this.save();
            await Promise.all(
                c.entries
                    .filter(e => e.status === 'running' && this.s.active.has(e.thread))
                    .map(e => this.s.stop(e.thread)),
            );
            return;
        }
        if (a.op === 'retry' || a.op === 'revise') {
            check(this.s.collab.cfg.enabled);
            check(!this.running(c.origin), tr('council.active'));
            this.source(c.origin);
            if (a.op === 'retry') {
                check(c.phase === 'paused' && (a.cap === undefined || validCap(a.cap)));
                if (a.cap !== undefined) c.cap = a.cap;
            } else {
                check(ready(c) && c.round < c.rounds && text(a.feedback, 8000) && a.feedback.trim());
                c.feedback = a.feedback;
                c.round++;
            }
            if (grant) this.mcp.set(c, grant);
            else this.mcp.delete(c);
            try {
                this.advance(c);
            } catch (e) {
                this.pause(c, 'interrupted');
                throw e;
            }
            return;
        }
        check(ready(c));
        const previous = c.phase;
        if (a.op === 'defer') c.phase = 'set-aside';
        else {
            this.source(c.origin);
            check(!this.running(c.origin) && !this.s.active.has(c.origin), tr('polish.busy'));
            if (a.op === 'excerpt') {
                // An excerpt is an editable draft, not a vote. No writes, inbox
                // transitions, new turns or attachment forwarding on this path.
                check(
                    a.origin === c.origin &&
                        a.round === c.round &&
                        a.selected &&
                        typeof a.selected === 'object' &&
                        !Array.isArray(a.selected),
                    tr('cardPlan.stale'),
                );
                const result = selectedLines(
                    councilLines(
                        {
                            state: this.s.db.state,
                            settings: this.s.db.settings,
                            models: this.s.models,
                        },
                        c,
                    ),
                    a.selected,
                );
                check(result && text(result, 200000), tr('cardPlan.stale'));
                return result;
            }
            check(
                a.op === 'adopt' &&
                    (a.round === undefined || a.round === c.round) &&
                    validSeat(c, a.seat) &&
                    councilOptions(c).some(e => e.seat === a.seat),
            );
            c.decision = { seat: a.seat, at: Date.now() };
            c.phase = 'adopted';
        }
        const revision = this.revision;
        try {
            this.save();
        } catch (e) {
            // Only roll back a failed store commit, not a later UI notification.
            if (this.revision === revision) {
                c.phase = previous;
                delete c.decision;
            }
            throw e;
        }
    }
}
