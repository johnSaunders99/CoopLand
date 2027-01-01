import {
    author,
    canConvene,
    canTransfer,
    councilCitations,
    councilEstimate,
    councilLines,
    councilOptions,
    councilRunning,
    parseProposal,
    parseReview,
    parseSynthesis,
    peerReview,
    reviewEffort,
    selectedLines,
    type Council,
    type CouncilSetup,
    type Entry,
    type Seat,
    type Step,
} from '../shared/council';
import {
    checkCouncilArgs,
    councilCovers,
    councilToolAccess,
    councilVersion,
    grantLimits,
    grantState,
    reviewTally,
    seatLetter,
    sensitive,
    type CouncilAsk,
    type CouncilGrant,
    type CouncilRequest,
    type GrantMiss,
} from '../shared/council-tools';
import { supportsReadonly } from '../shared/collab';
import { ledger, tokenSum } from '../shared/ledger';
import { removalPending, type Options, type Thread } from '../shared/types';
import { publicText } from './collab-mcp';
import { sameOrigin } from '../shared/council-tools';
import { validSeat } from './council-store';
import { fingerprint } from './receipts';
import type { Service } from './service';
import { text, uuid } from './store';

// 150-TABLE: what WIRE routes the coopland_council_* tools to. This wraps the formal
// CouncilRunner (read-only seats, peer review, synthesis, user decision). It never uses
// start_worker, never attaches files, images or chat history, and never decides.
//
// WIRE passes the live turn's access: 'write' (a normal writable turn), 'read' (read-only or
// plan turn) or 'status' (coordinator catch-up). Convening needs 'write'. A status turn only reads.
export type CouncilCaller = { access: 'write' | 'read' | 'status' };

type SeatArg = { island: string; model?: string; effort?: string };
type ProposalArgs = {
    grant?: string;
    question: string;
    base?: string;
    seats: SeatArg[];
    synthesis?: SeatArg;
    rounds: 1 | 2;
    cap?: number;
};
type StartArgs = ProposalArgs & { requestId: string };
type RetryArgs = { requestId: string; council: string; version: string; cap?: number };
type CouncilArgs = { council: string };
type ResultArgs = CouncilArgs & { round?: number };
type HandbackArgs = CouncilArgs & { round: number; version: string; seat?: number };

// Stable English codes, no interpolated content. Nothing is changed when one is thrown.
function need(v: unknown, code: string): asserts v {
    if (!v) throw Error(code);
}
const textLimit = 16000;

function checkCaller(s: Service, th: Thread) {
    need(s.collab.cfg.enabled && !s.closing, 'collaboration_off');
    const state = s.db.state;
    need(
        state.threads.find(t => t.id === th.id) === th &&
            canConvene(th) &&
            !removalPending(state, th.id) &&
            state.projects.some(p => p.id === th.project),
        'caller_not_allowed',
    );
}

// Only councils this chat started through MCP. A council the user started in the window
// stays in the window: its content is not handed to the agent without the user's handback.
function own(s: Service, th: Thread, council: string) {
    const g = s.council.grants.grants.find(g => sameOrigin(g, th) && g.councils.includes(council));
    const c = g && s.council.items.find(c => c.id === council && c.origin === th.id);
    need(g && c, 'council_not_found');
    return { c, g };
}

const latest = (c: Council, round: number, step: Step, seat: number) =>
    c.entries.filter(e => e.round === round && e.step === step && e.seat === seat).at(-1);
const lastEnd = (s: Service, e: Entry) =>
    s.db.logs[e.thread]?.filter(row => row.kind === 'turn.ended').at(-1)?.data.status;
// Reported tokens only. Unknown stays null; it is never shown as zero.
function tokens(s: Service, e: Entry): number | null {
    const log = s.db.logs[e.thread];
    if (!log) return e.tokens > 0 ? e.tokens : null;
    return tokenSum(ledger(log).total) ?? null;
}
const late = (s: Service, c: Council, e: Entry) =>
    c.phase === 'stopped' && e.status === 'failed' && lastEnd(s, e) === 'completed' && !!e.text.trim();

function usage(s: Service, c: Council) {
    let reported = 0,
        unknown = 0,
        running = 0;
    for (const e of c.entries) {
        if (e.status === 'running') {
            running++;
            continue;
        }
        const n = tokens(s, e);
        if (n === null) unknown++;
        else reported += n;
    }
    return {
        reportedTokens: reported,
        unknownTurns: unknown,
        runningTurns: running,
        cap: c.cap ?? null,
        capCounts: 'reported_tokens' as const,
    };
}
const decision = (c: Council) =>
    c.decision ? { seat: seatLetter(c.decision.seat), by: 'user' as const, at: c.decision.at } : null;
const advice = {
    approved: false as const,
    taskDispatched: false as const,
    decidedBy: 'user' as const,
};

export function councilStatus(s: Service, c: Council) {
    const live = councilRunning(c);
    return {
        council: c.id,
        phase: c.phase,
        pausedFor: c.pausedFor ?? null,
        round: c.round,
        rounds: c.rounds,
        version: councilVersion(c),
        waitingFor: live
            ? ('seats' as const)
            : c.phase === 'paused'
              ? ('retry_or_user' as const)
              : c.phase === 'deciding' || c.phase === 'set-aside'
                ? ('user' as const)
                : null,
        seats: c.seats.map((seat, n) => ({
            seat: seatLetter(n),
            island: seat.island,
            draft: latest(c, c.round, 'draft', n)?.status ?? null,
            review: peerReview(c) ? (latest(c, c.round, 'review', n)?.status ?? null) : null,
        })),
        synthesis: c.synthesis
            ? { island: c.synthesis.island, status: latest(c, c.round, 'synthesis', -1)?.status ?? null }
            : null,
        textOnly: c.textOnly ?? [],
        usage: usage(s, c),
        decision: decision(c),
        ...advice,
    };
}

function grantView(g: CouncilGrant, now: number) {
    return {
        grant: g.id,
        source: g.source,
        state: grantState(g, now),
        islands: g.islands,
        textOnly: g.textOnly,
        rounds: g.rounds,
        cap: g.cap,
        usesLeft: Math.max(0, g.uses - g.councils.length),
        expiresAt: g.expiresAt,
    };
}

const seatOf = (a: SeatArg): Seat => ({ island: a.island, model: a.model ?? '', effort: a.effort ?? '' });

// Shared by preview and start. Reads only; creates no thread, receipt or file.
function plan(s: Service, th: Thread, a: ProposalArgs, now: number) {
    const seats = a.seats.map(seatOf);
    const synthesis = a.synthesis && seatOf(a.synthesis);
    const all = [...seats, ...(synthesis ? [synthesis] : [])];
    const islandOf = (k: string) => s.db.settings.islands.find(i => i.id === k);
    const islands = [...new Set(all.map(x => x.island))];
    const acp = islands.filter(k => islandOf(k)?.provider === 'acp');
    const ask = (g?: CouncilGrant): CouncilAsk => ({
        origin: th.id,
        islands,
        acp,
        rounds: a.rounds,
        cap: a.cap ?? g?.cap ?? 0,
    });
    const candidates = s.council.grants.grants.filter(
        g => sameOrigin(g, th) && (a.grant === undefined || g.id === a.grant),
    );
    const grant = [...candidates]
        .sort((x, y) => x.expiresAt - y.expiresAt)
        .find(g => councilCovers(g, ask(g), s.council.grantTime(g, now)).ok);
    let miss: GrantMiss | null = null;
    if (!grant) {
        const recent = [...candidates].sort((x, y) => y.createdAt - x.createdAt)[0];
        const result = councilCovers(recent, ask(recent), recent ? s.council.grantTime(recent, now) : now);
        miss = result.ok ? 'none' : result.miss;
    }
    // Consent is the grant's, never the request's: an ACP island the user did not accept
    // as a text seat stays unusable, whatever the arguments say.
    const textOnly = acp.filter(k => grant?.textOnly.includes(k));
    const cap = a.cap ?? grant?.cap ?? null;
    const setup: CouncilSetup = {
        mode: 'council',
        origin: th.id,
        question: a.question,
        ...(a.base !== undefined && { base: a.base }),
        seats,
        ...(synthesis && { synthesis }),
        ...(textOnly.length && { textOnly }),
        rounds: a.rounds,
        cap,
    };
    const settings = s.db.settings;
    const catalog = { settings, models: s.models, modelStatus: s.modelStatus, acp: s.acp };
    const rows = all.map((seat, n) => {
        const index = n < seats.length ? n : -1;
        const i = islandOf(seat.island);
        const issues: string[] = [];
        let mode: 'readonly' | 'text_only' | 'unavailable' = 'unavailable';
        let options: Options | undefined;
        if (!i) issues.push('island_not_found');
        else {
            if (i.provider === 'acp') {
                if (textOnly.includes(i.id)) mode = 'text_only';
                else issues.push('needs_text_consent');
            } else if (supportsReadonly(i)) mode = 'readonly';
            else issues.push('readonly_unsupported');
            if (!issues.length) {
                try {
                    options = s.council.options(seat, false, setup.textOnly);
                } catch {
                    issues.push('seat_options');
                }
            }
        }
        const model = options?.model || seat.model || i?.model || '';
        const quota = i && s.collab.quota(i, model || undefined);
        const held = !!i && s.limits.executionHeld(i.id, options?.model);
        return {
            seat: seatLetter(index),
            island: seat.island,
            name: i ? publicText(i.name) : null,
            provider: i?.provider ?? null,
            model: publicText(model),
            effort: options?.effort ?? '',
            reviewEffort: index >= 0 && i ? reviewEffort(seat, catalog) : null,
            mode,
            // What each seat receives. Read-only seats see the project folder through their CLI's
            // read-only mode; text seats get an empty folder. Nothing else is forwarded.
            folder: mode === 'readonly' ? 'project_read_only' : mode === 'text_only' ? 'none' : null,
            tools: mode === 'readonly' ? 'read_only' : 'none',
            mcp: false,
            images: false,
            files: false,
            history: false,
            quota: quota ? { known: quota.known, blocked: quota.blocked } : null,
            held,
            issues,
        };
    });
    const issues: string[] = [];
    if (sensitive(a.question) || sensitive(a.base)) issues.push('sensitive_text');
    // Council seats have a separate ledger. Never spend outside a capped board.
    if (th.task && (s.tasks.task(th.task).budget || s.tasks.task(th.task).halted))
        issues.push('board_restricted');
    if (rows.some(r => r.issues.length)) issues.push('seat_unavailable');
    if (s.council.running(th.id)) issues.push('council_running');
    if (rows.some(r => r.held)) issues.push('quota_held');
    else if (s.collab.freeSlots(th.id) < 1) issues.push('no_slots');
    if (!s.council.grants.available) issues.push('grants_unavailable');
    const snapshot = {
        state: s.db.state,
        ...catalog,
        logs: s.db.logs,
        removedUsage: s.db.removedUsage,
    };
    const estimate = councilEstimate(setup, snapshot);
    const view = {
        state: 'proposed' as const,
        started: false,
        covered: !!grant,
        miss,
        grant: grant ? grantView(grant, now) : null,
        mode: 'council' as const,
        rounds: a.rounds,
        peerReview: true,
        synthesis: !!synthesis,
        seats: rows,
        // Per round, from the median of recent completed turns on the same island and effort.
        // A second round only runs if the user asks for a revision in CoopLand.
        estimate: {
            turnsPerRound: estimate.turns,
            tokensPerRound: estimate.unknown ? null : estimate.tokens,
            knownTokens: estimate.tokens,
            unknown: estimate.unknown,
        },
        cap,
        capCounts: 'reported_tokens' as const,
        slots: { available: s.collab.freeSlots(th.id), limit: s.collab.cfg.maxWorkers },
        sends: { question: true, base: a.base !== undefined, history: false, images: false, files: false },
        issues,
        ...advice,
    };
    return { view, setup, grant };
}

function receiptFor(s: Service, th: Thread, requestId: string, op: CouncilRequest['op'], digest: string) {
    const key = fingerprint(th.id, requestId);
    const prior = s.council.grants.requests.find(r => r.key === key);
    if (prior) need(prior.op === op && prior.digest === digest && prior.thread === th.id, 'request_reused');
    return { key, prior };
}
// Persist the receipt before any seat can start, so a resend never convenes twice.
function reserve(s: Service, receipt: CouncilRequest, g?: CouncilGrant) {
    const store = s.council.grants;
    need(store.requests.length < grantLimits.requests, 'request_limit');
    if (g) g.councils.push(receipt.council);
    receipt.pinned = true;
    store.requests.push(receipt);
    const undo = () => {
        if (g) g.councils = g.councils.filter(x => x !== receipt.council);
        store.requests = store.requests.filter(r => r !== receipt);
    };
    try {
        store.save();
    } catch {
        undo();
        throw Error('save_failed');
    }
}

function start(s: Service, th: Thread, a: StartArgs) {
    const now = Date.now();
    const digest = fingerprint(
        th.id,
        JSON.stringify([
            'council_start',
            a.grant ?? null,
            a.question,
            a.base ?? null,
            a.seats.map(seatOf),
            a.synthesis ? seatOf(a.synthesis) : null,
            a.rounds,
            a.cap ?? null,
        ]),
    );
    const { key, prior } = receiptFor(s, th, a.requestId, 'start', digest);
    if (prior) {
        if (prior.pinned && !s.council.items.some(c => c.id === prior.council && c.origin === th.id))
            throw Error('start_unconfirmed');
        const { c } = own(s, th, prior.council);
        return {
            state: 'started' as const,
            started: true,
            resent: true,
            council: c.id,
            grant: prior.grant,
            status: councilStatus(s, c),
            ...advice,
        };
    }
    const { view, setup, grant } = plan(s, th, a, now);
    // No covering grant from the user: preview only. Nothing is recorded, so the identical
    // request may be sent again after the user allows it in CoopLand.
    if (!grant)
        return {
            state: 'needs_user_grant' as const,
            started: false,
            resent: false,
            miss: view.miss,
            preview: view,
            ...advice,
        };
    need(!view.issues.length, view.issues[0]);
    const council = uuid();
    reserve(s, { key, digest, op: 'start', thread: th.id, council, grant: grant.id, at: now }, grant);
    try {
        s.council.convene(setup, council, grant);
    } catch {
        throw Error('start_unconfirmed');
    }
    const c = s.council.items.find(x => x.id === council)!;
    return {
        state: 'started' as const,
        started: true,
        resent: false,
        council,
        grant: grant.id,
        status: councilStatus(s, c),
        ...advice,
    };
}

async function retry(s: Service, th: Thread, a: RetryArgs) {
    const now = Date.now();
    const digest = fingerprint(th.id, JSON.stringify(['council_retry', a.council, a.version, a.cap ?? null]));
    const { key, prior } = receiptFor(s, th, a.requestId, 'retry', digest);
    const { c, g } = own(s, th, a.council);
    need(!prior?.version || prior.version !== councilVersion(c), 'retry_unconfirmed');
    if (prior)
        return {
            state: 'retried' as const,
            resent: true,
            council: c.id,
            status: councilStatus(s, c),
            ...advice,
        };
    need(c.phase === 'paused', 'not_paused');
    need(!th.task || (!s.tasks.task(th.task).budget && !s.tasks.task(th.task).halted), 'board_restricted');
    need(a.version === councilVersion(c), 'stale_version');
    const all = [...c.seats, ...(c.synthesis ? [c.synthesis] : [])];
    const islands = [...new Set(all.map(x => x.island))];
    const cap = a.cap ?? c.cap ?? g.cap;
    const cover = councilCovers(
        g,
        {
            origin: th.id,
            islands,
            acp: islands.filter(k => s.db.settings.islands.find(i => i.id === k)?.provider === 'acp'),
            rounds: c.rounds,
            cap,
        },
        s.council.grantTime(g, now),
        true,
    );
    need(cover.ok, cover.ok ? '' : 'grant_' + cover.miss);
    need(cap > c.entries.reduce((n, e) => n + e.tokens, 0), 'cap_reached');
    need(!s.council.running(th.id), 'council_running');
    const held = all.some(seat => {
        try {
            return s.limits.executionHeld(seat.island, s.council.options(seat, false, c.textOnly).model);
        } catch {
            return false;
        }
    });
    need(!held, 'quota_held');
    need(s.collab.freeSlots(th.id) > 0, 'no_slots');
    reserve(s, {
        version: a.version,
        key,
        digest,
        op: 'retry',
        thread: th.id,
        council: c.id,
        grant: g.id,
        at: now,
    });
    try {
        await s.council.retryMcp(c.id, a.cap, g);
    } catch {
        throw Error('retry_unconfirmed');
    }
    return {
        state: 'retried' as const,
        resent: false,
        council: c.id,
        status: councilStatus(s, c),
        ...advice,
    };
}

async function stop(s: Service, th: Thread, a: CouncilArgs) {
    const { c } = own(s, th, a.council);
    if (c.phase === 'stopped')
        return { state: 'stopped' as const, changed: false, status: councilStatus(s, c), ...advice };
    // A finished result belongs to the user's decision; the agent cannot discard it.
    need(councilRunning(c) || c.phase === 'paused', 'not_running');
    await s.council.command({ op: 'stop', id: c.id });
    return { state: 'stopped' as const, changed: true, status: councilStatus(s, c), ...advice };
}

function result(s: Service, th: Thread, a: ResultArgs) {
    const { c } = own(s, th, a.council);
    const round = a.round ?? c.round;
    need(round <= c.round, 'round_not_found');
    // Like the decision card: while this round runs, nothing is attributed or quoted.
    const blind = round === c.round && councilRunning(c);
    const view = { state: s.db.state, settings: s.db.settings, models: s.models };
    const entry = (e?: Entry) => {
        if (!e) return null;
        const base = { status: e.status, late: late(s, c, e), tokens: tokens(s, e) };
        // Failed and late replies are not results: no text, only the status.
        if (blind || e.status !== 'completed') return base;
        return {
            ...base,
            source: publicText(author(view, c, e)),
            text: e.text.slice(0, textLimit),
            truncated: e.text.length > textLimit,
        };
    };
    const reviews: { by: number; review: NonNullable<ReturnType<typeof parseReview>> }[] = [];
    const seats = c.seats.map((seat, n) => {
        const d = latest(c, round, 'draft', n);
        const v = peerReview(c) ? latest(c, round, 'review', n) : undefined;
        const proposal = !blind && d?.status === 'completed' ? (parseProposal(d.text) ?? null) : null;
        const review =
            !blind && v?.status === 'completed' && v.labels ? (parseReview(v.text, v.labels) ?? null) : null;
        if (review) reviews.push({ by: n, review });
        return {
            seat: seatLetter(n),
            island: seat.island,
            draft: d ? { ...entry(d), proposal } : null,
            review: v
                ? {
                      ...entry(v),
                      // Scores refer to global letters; the reviewer saw local ones without itself.
                      recommend: review ? seatLetter(review.recommend) : null,
                      why: review?.why ?? null,
                      scores:
                          review?.scores.map(x => ({
                              proposal: seatLetter(x.seat),
                              correctness: x.correctness,
                              risk: x.risk,
                              effort: x.effort,
                              fit: x.fit,
                              strengths: x.strengths,
                              risks: x.risks,
                              objection: x.objection,
                          })) ?? null,
                  }
                : null,
        };
    });
    const sx = c.synthesis ? latest(c, round, 'synthesis', -1) : undefined;
    const synthesis = !blind && sx?.status === 'completed' ? (parseSynthesis(sx.text) ?? null) : null;
    const tally = reviewTally(reviews.map(({ by, review }) => ({ by, recommend: review.recommend })));
    return {
        council: c.id,
        round,
        phase: c.phase,
        version: councilVersion(c),
        blind,
        question: c.question,
        seats,
        synthesis: sx ? { ...entry(sx), parsed: synthesis } : null,
        // Kept apart on purpose: a synthesis or a majority does not settle these.
        disagreements: {
            synthesis: synthesis?.disagreements ?? [],
            objections: reviews.flatMap(({ by, review }) =>
                review.scores.map(x => ({
                    by: seatLetter(by),
                    about: seatLetter(x.seat),
                    objection: x.objection,
                })),
            ),
            split: tally.split,
        },
        consensus: { ...tally, meaning: 'advice_only' as const },
        usage: usage(s, c),
        decision: decision(c),
        ...advice,
    };
}

function handback(s: Service, th: Thread, a: HandbackArgs) {
    const { c } = own(s, th, a.council);
    need(canTransfer(c), 'not_ready');
    need(a.round === c.round && a.version === councilVersion(c), 'stale_version');
    let groups = councilLines({ state: s.db.state, settings: s.db.settings, models: s.models }, c);
    if (a.seat !== undefined) {
        const e = validSeat(c, a.seat) ? councilOptions(c).find(e => e.seat === a.seat) : undefined;
        need(e, 'seat_not_found');
        groups = groups.filter(g => g.thread === e.thread);
    }
    need(groups.length, 'no_results');
    // Same cited format as the window's excerpt, so the task form can verify each source.
    const selected = Object.fromEntries(
        groups.flatMap(g => g.lines.map((line, n) => [g.thread + ':' + n, line] as const)),
    );
    const draft = selectedLines(groups, selected);
    need(draft && text(draft, 200000), 'draft_too_long');
    return {
        council: c.id,
        round: c.round,
        version: councilVersion(c),
        seat: a.seat === undefined ? null : seatLetter(a.seat),
        draft,
        sources: groups.map(g => publicText(g.source)),
        handoff: { id: c.id, round: c.round, citations: councilCitations(groups, draft) },
        decision: decision(c),
        written: false,
        taskCreated: false,
        ...advice,
        note: 'Editable draft for the user in this chat. Not a decision, approval or task.',
    };
}

function status(s: Service, th: Thread, a: Partial<CouncilArgs>) {
    if (a.council !== undefined) return councilStatus(s, own(s, th, a.council).c);
    const now = Date.now();
    const grants = s.council.grants.grants.filter(g => sameOrigin(g, th));
    const ids = new Set(grants.flatMap(g => g.councils));
    return {
        grants: grants.map(g => grantView(g, s.council.grantTime(g, now))),
        councils: s.council.items
            .filter(c => c.origin === th.id && ids.has(c.id))
            .map(c => councilStatus(s, c)),
        ...advice,
    };
}

// Every call re-checks the schema, the caller, the turn and the council; a cached tool
// list grants nothing (contract I2).
export async function callCouncilTool(
    s: Service,
    th: Thread,
    name: string,
    args: unknown,
    caller: CouncilCaller,
) {
    const full = name.startsWith('coopland_') ? name : 'coopland_' + name;
    const access = councilToolAccess(full);
    need(access, 'unknown_tool');
    checkCouncilArgs(full, args);
    checkCaller(s, th);
    need(caller && ['write', 'read', 'status'].includes(caller.access), 'caller_not_allowed');
    if (caller.access === 'status') need(access === 'read', 'status_only');
    if (access === 'convene') need(caller.access === 'write', 'read_only_turn');
    switch (full) {
        case 'coopland_council_preview':
            return plan(s, th, args as ProposalArgs, Date.now()).view;
        case 'coopland_council_start':
            return start(s, th, args as StartArgs);
        case 'coopland_council_status':
            return status(s, th, args as Partial<CouncilArgs>);
        case 'coopland_council_result':
            return result(s, th, args as ResultArgs);
        case 'coopland_council_retry':
            return retry(s, th, args as RetryArgs);
        case 'coopland_council_stop':
            return stop(s, th, args as CouncilArgs);
        case 'coopland_council_handback':
            return handback(s, th, args as HandbackArgs);
    }
    throw Error('unknown_tool');
}
