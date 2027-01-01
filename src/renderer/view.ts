import { displayWork } from '../shared/work-state';
import { actionable, type Receipt } from '../shared/flow';
import { keepWorkName } from '../shared/work-title';
import type { WorkItem } from '../shared/work';
import { staleNativeWork } from '../shared/work-order';
import { planBlocks, type PlanBlock } from '../shared/task-plan-blocks';
import { estimateOutputs, withMarkers } from '../shared/log-memory';
import { TodoReplay } from '../shared/todos';
import { activityMessage } from '../shared/i18n/legacy';
import { tr, say, language } from '../shared/i18n';
import { plus, zero, type Counts, type Event } from '../shared/types';
export type ToolState = 'running' | 'completed' | 'failed' | 'stopped' | 'unknown';
export interface Card {
    key: string;
    kind: string;
    d: Record<string, any>;
    children?: Card[];
    toolState?: ToolState;
    plans?: PlanBlock[];
    turnId?: string;
}
function finishedTool(d: Card['d']): ToolState {
    const status = String(d.status ?? '').toLowerCase();
    if (['interrupted', 'cancelled', 'canceled', 'stopped', 'aborted'].includes(status)) return 'stopped';
    if (
        ['failed', 'error', 'declined', 'rejected'].includes(status) ||
        (d.exitCode != null && d.exitCode !== 0)
    )
        return 'failed';
    return 'completed';
}

// Presentation only. Completed calls and settled requests keep their original
// cards and order. Never fold a failure, a live question or a task checklist.
export function activityRows(cards: Card[], live: (card: Card) => boolean, inspected?: ReadonlySet<string>) {
    const rows: Card[] = [];
    function quiet(c: Card): boolean {
        if (c.kind === 'tool' && inspected?.has(c.key)) return false;
        if (c.kind === 'approval' || c.kind === 'input') return !live(c);
        if (c.kind === 'turbo') return true;
        if (c.kind === 'tool-run') return !!c.children?.every(quiet);
        return c.kind === 'tool' && !c.d.todos && c.toolState === 'completed' && !c.children?.length;
    }
    const add = (c: Card) => {
        if (c.kind === 'tool-run' && !quiet(c)) {
            for (const step of c.children ?? []) add(step);
            return;
        }
        if (!quiet(c)) {
            rows.push(c);
            return;
        }
        const turnId = c.turnId ?? c.d.turn ?? c.children?.[0]?.turnId;
        const previous = rows.at(-1);
        if (turnId && previous?.kind === 'activity-log' && previous.turnId === turnId)
            previous.children!.push(c);
        else rows.push({ kind: 'activity-log', key: 'activity:' + c.key, d: {}, children: [c], turnId });
    };
    for (const card of cards) add(card);
    return rows;
}

// Only journaled machine handoffs, never arbitrary text that happens to name a
// file. Keep real questions, plan actions, failed calls and delivery problems
// outside the disclosure. No change to the message or its deep-link target.
export function coordinatorRows(cards: Card[], receipts: ReadonlyMap<string, Receipt>, reportTurn?: string) {
    const complete = new Set(
        cards
            .filter(c => c.kind === 'end' && c.d.status === 'completed' && !c.d.reason && !c.d.reasonMsg)
            .map(c => c.key.slice(4)),
    );
    const rows: Card[] = [];
    for (const c of cards) {
        const turn = c.turnId ?? (c.kind === 'end' ? c.key.slice(4) : c.key.split(':')[0]);
        const r = receipts.get(turn);
        const handoff =
            (!r || !actionable(r)) && (r?.kind === 'report' || r?.kind === 'worker' || turn === reportTurn);
        const message = c.kind === 'message' && !c.d.steer && !c.d.questions && !c.plans?.length;
        const sent =
            message && c.d.role === 'user' && (!r || !actionable(r)) && (handoff || c.d.auto === 'worker');
        if (
            !sent &&
            !(complete.has(turn) && (c.kind === 'end' || (handoff && (message || c.kind === 'activity-log'))))
        ) {
            rows.push(c);
            continue;
        }
        const previous = rows.at(-1);
        if (previous?.kind === 'turn-evidence') previous.children!.push(c);
        else
            rows.push({
                key: 'evidence:' + c.key,
                kind: 'turn-evidence',
                turnId: turn,
                d: {},
                children: [c],
            });
    }
    return rows;
}

// Display-only grouping. Never merge across a request, a change preview, a message or a turn.
const compactTypes = new Set(['command', 'read', 'search', 'web', 'mcp', 'other']);
export function toolRows(cards: Card[]) {
    const rows: Card[] = [];
    let batch: Card[] = [],
        tools = 0;
    function flush() {
        if (tools >= 2) {
            rows.push({ key: 'batch:' + batch[0].key, kind: 'tool-run', d: {}, children: batch });
        } else {
            for (const c of batch) rows.push(c);
        }
        batch = [];
        tools = 0;
    }
    for (const c of cards) {
        if (batch.length && batch[0].turnId !== c.turnId) flush();
        // An automatic grant is an audit record, not a pending request or a second execution.
        if (c.kind === 'turbo' && batch.length) {
            batch.push(c);
            continue;
        }
        if (
            c.kind === 'tool' &&
            compactTypes.has(c.d.type) &&
            !c.d.todos &&
            !c.d.preview &&
            !c.children?.length
        ) {
            batch.push(c);
            tools++;
        } else {
            if (batch.length) flush();
            rows.push(c);
        }
    }
    flush();
    return rows;
}
export function isCompactWork(c: Card): boolean {
    if (c.kind !== 'work' || c.d.status !== 'completed') return false;
    if (c.d.controlError) return false;
    if (c.d.workerStatus && ['awaiting_approval', 'quota_paused', 'verifying'].includes(c.d.workerStatus))
        return false;
    if (c.d.verify && c.d.verify.status !== 'passed') return false;
    for (const k of c.children ?? []) {
        if (k.kind === 'approval' && !k.d.decision) return false;
        if (k.kind === 'input' && !k.d.resolved) return false;
        if (k.kind === 'work' && !isCompactWork(k)) return false;
    }
    return true;
}
// Display-only grouping of adjacent completed work rows within the same turn and parent level.
// Never merge across messages, previews, errors, approvals, questions or non-completed work.
export function workRows(cards: Card[], compactable: (c: Card) => boolean = isCompactWork): Card[] {
    const rows: Card[] = [];
    let batch: Card[] = [];
    const turnOf = (c: Card) => c.turnId ?? c.d.turn ?? c.d.turnId ?? '';
    function flush() {
        if (batch.length >= 2) {
            rows.push({
                key: 'work-run:' + batch[0].key,
                kind: 'work-run',
                turnId: turnOf(batch[0]),
                d: { count: batch.length },
                children: batch,
            });
        } else {
            for (const c of batch) rows.push(c);
        }
        batch = [];
    }
    for (const c of cards) {
        if (batch.length && turnOf(batch[0]) !== turnOf(c)) flush();
        if (c.kind === 'work' && compactable(c)) {
            batch.push(c);
        } else {
            if (batch.length) flush();
            rows.push(c);
        }
    }
    flush();
    return rows;
}
// Group a subagent's inner tool steps in the work panel, keeping its launch call, messages and requests intact.
export function workDetailRows(c: Card): Card[] {
    const kids = (c.children ?? []).filter(k => k.kind !== 'work');
    if (c.d.type !== 'subagent' || !c.d.origin) return toolRows(kids);
    const out: Card[] = [];
    let rest: Card[] = [];
    const flush = () => {
        if (!rest.length) return;
        out.push(...toolRows(rest));
        rest = [];
    };
    for (const k of kids) {
        if (k.kind === 'tool' && k.d.id === c.d.origin) {
            flush();
            out.push(k);
        } else {
            rest.push(k);
        }
    }
    flush();
    return out;
}
export function view(events: Event[], now = Date.now()) {
    const { output, cards, ...result } = projectView(events);
    return { ...result, rate: rateAt(output, now), cards };
}

// The clock moves the output window, not the cards. Keep event order (including
// late corrections): timestamps need not be monotonic and the clock can jump.
type Sample = { at: number; output: number; previous?: Sample; hidden?: boolean };
type OutputWindow = { latest: number; turns: Map<string, Sample> };
function sample(window: OutputWindow, turn: string, at: number, output: number) {
    window.latest = Math.max(window.latest, at);
    window.turns.set(turn, { at, output, previous: window.turns.get(turn) });
}
function record(window: OutputWindow, e: Event) {
    sample(window, e.turnId!, e.at, e.data.output ?? 0);
    if (e.estimateSamples) estimateOutputs(e, (at, out) => sample(window, e.turnId!, at, out));
}
function hide(window: OutputWindow, turn: string) {
    // Exclude unreported turns without losing the baseline for a later correction.
    const point = window.turns.get(turn);
    if (point) window.turns.set(turn, { ...point, hidden: true });
}
export function rateAt(window: OutputWindow, now: number) {
    const cutoff = now - 60000;
    if (window.latest < cutoff) return 0;
    let rate = 0;
    for (const last of window.turns.values()) {
        if (last.hidden || last.at < cutoff) continue;
        let before = last.previous;
        while (before && before.at >= cutoff) before = before.previous;
        rate += Math.max(0, last.output - (before?.output || 0));
    }
    return rate;
}
function activityLabel(d: Event['data'], busy: boolean) {
    const label = activityMessage({ label: d.label, labelMsg: d.labelMsg });
    return busy && typeof label !== 'string' && label.code === 'activity.idle'
        ? tr('provider.waitingForResponse')
        : say(language(), label);
}

function projectView(events: Event[]) {
    const official = new Map<string, Counts>(),
        missing = new Set<string>();
    const cards: Card[] = [],
        items = new Map<string, Card>();
    const output: OutputWindow = { latest: -Infinity, turns: new Map() };
    let auto = false;
    let boundary: Card | undefined;
    let turn = '',
        busy = false,
        activity = tr('activity.idle'),
        sources: string[] = [],
        current: any = zero();
    const add = (key: string, kind: string, d: Card['d']) => {
        let c = items.get(key);
        if (!c) {
            c = { key, kind, d: {} };
            items.set(key, c);
            cards.push(c);
        }
        Object.assign(c.d, d);
        return c;
    };
    const checklists = new Map<string, { replay: TodoReplay; last?: Card }>();
    const liveTurns = new Map<string, string | undefined>();
    const ownersByKey = new Map<string, string>();
    function checklistFor(scope: string) {
        let state = checklists.get(scope);
        if (!state) {
            state = { replay: new TodoReplay() };
            checklists.set(scope, state);
        }
        return state;
    }
    // Keep ordinary card keys stable, but don't merge a child or parallel chat
    // which uses the same local turn and tool/document ID.
    function scopedKey(key: string, scope: string) {
        if (!ownersByKey.has(key)) ownersByKey.set(key, scope);
        return ownersByKey.get(key) === scope ? key : key + ':' + scope;
    }
    const questions = new Map<number, Card>();
    const proposals = new Map<number, Card>();
    const anonymous = new Map<string, string>();
    for (const e of withMarkers(events)) {
        const d = e.data;
        let k = e.turnId + ':' + d.id;
        let scope = '';
        if (e.kind.startsWith('tool.') || e.kind === 'plan') {
            scope = JSON.stringify([e.threadId, e.turnId, d.parent || null]);
            k = scopedKey(k, scope);
        }
        const closed = liveTurns.has(e.threadId) && liveTurns.get(e.threadId) !== e.turnId;
        switch (e.kind) {
            case 'turn.started':
                liveTurns.set(e.threadId, e.turnId);
                boundary = undefined;
                turn = e.turnId!;
                auto = d.kind === 'auto';
                if (auto) add('auto:' + turn, 'auto', {});
                busy = true;
                activity = tr('provider.waitingForResponse');
                current = zero();
                break;
            case 'steer':
                add(k + ':steer', 'message', { ...d, role: 'user', steer: true });
                if (d.state === 'accepted' && d.replyTo != null) {
                    const card = questions.get(d.replyTo);
                    if (card) card.d.answered = true;
                }
                break;
            case 'work.updated':
                if (d.type === 'command' && !d.background) break;
                {
                    const card = add(k + ':work', 'work', {});
                    if (staleNativeWork(card.d, d)) break;
                    // Work updates are snapshots, not patches (a retry drops prior errors).
                    card.d = keepWorkName(card.d, { ...d, turn: e.turnId, turnId: d.turnId || e.turnId });
                    card.turnId = e.turnId;
                }
                break;
            case 'usage':
                if (e.turnId === turn) current = d;
                {
                    const end = items.get('end:' + e.turnId);
                    if (end && d.scope === 'final') end.d.usage = d;
                }
                if (d.unreported) {
                    missing.add(e.turnId!);
                    hide(output, e.turnId!);
                    official.delete(e.turnId!);
                    break;
                }
                if (d.reported || !d.estimated) official.set(e.turnId!, (d.reported ?? d) as Counts);
                record(output, e);
                break;
            case 'message.delta':
            case 'message.done': {
                if (e.kind === 'message.done' && !d.text?.trim()) break;
                // Some older assistant messages have no provider ID. Keep their deltas
                // together, but don't overwrite the preceding completed reply.
                k = scopedKey(k, JSON.stringify(['message', e.threadId, e.turnId, d.parent || null]));
                let key = k;
                if (!d.id && d.role === 'assistant') {
                    key = anonymous.get(k) ?? k + ':' + e.seq;
                    if (e.kind === 'message.done') anonymous.delete(k);
                    else anonymous.set(k, key);
                }
                const c = add(key, 'message', { role: d.role, auto: d.auto, parent: d.parent });
                if (d.parent) c.turnId = e.turnId;
                if (
                    e.kind === 'message.done' &&
                    d.role === 'assistant' &&
                    !d.parent &&
                    d.text.includes('"assignments"')
                )
                    proposals.set(e.seq, c);
                if (d.role === 'user' && d.images?.length)
                    Object.assign(c.d, { images: d.images, turn: e.turnId });
                if (d.questions?.length && !d.parent) {
                    Object.assign(c.d, { questions: d.questions, turn: e.turnId, seq: e.seq });
                    questions.set(e.seq, c);
                }
                c.d.text = e.kind === 'message.done' ? d.text : (c.d.text || '') + d.text;
                break;
            }
            case 'tool.updated':
            case 'tool.started': {
                const state = checklistFor(scope);
                const accepted = !closed && state.replay.update(e);
                if (Array.isArray(d.todos) && !accepted) break;
                const c = add(k, 'tool', d);
                c.turnId = e.turnId;
                if (accepted) {
                    const prev = state.last;
                    if (prev && prev !== c) prev.d.todoSuperseded = true;
                    if (!state.replay.current) c.d.todoSuperseded = true;
                    else if (d.todoSuperseded === undefined) delete c.d.todoSuperseded;
                    state.last = c;
                }
                break;
            }
            case 'tool.output': {
                const work = d.workOutput && items.get(k + ':work');
                if (work) work.d.outputTail = ((work.d.outputTail ?? '') + d.text).slice(-2000);
                const c = add(k, 'tool', {});
                c.turnId = e.turnId;
                c.d.output = (c.d.output || '') + d.text;
                break;
            }
            case 'tool.done': {
                const c = add(k, 'tool', {});
                if (Array.isArray(c.d.todos) && c.toolState) break;
                // Completion can echo a whole rawInput. Only started/updated own snapshots.
                for (const [field, value] of Object.entries(d))
                    if (value != null && !field.startsWith('todo')) c.d[field] = value;
                c.turnId = e.turnId;
                c.toolState = finishedTool(c.d);
                if (!closed) {
                    const state = checklistFor(scope);
                    state.replay.update(e);
                    if (state.last === c && !state.replay.current) c.d.todoSuperseded = true;
                }
                break;
            }
            case 'input.requested':
                add(k + ':input', 'input', { ...d, turn: e.turnId });
                break;
            case 'input.resolved':
                add(k + ':input', 'input', { resolved: d });
                break;
            case 'compaction':
                boundary = add('compaction:' + e.seq, 'compaction', d);
                break;
            case 'compaction.detail':
                // Details arrive in a later protocol frame; never mutate the stored boundary event.
                if (boundary && e.turnId === turn) Object.assign(boundary.d, d);
                break;
            case 'plan':
                if (!closed) add(k + ':plan', 'plan', { ...d, turn: e.turnId });
                break;
            case 'permission.auto':
                add(k + ':turbo', 'turbo', { ...d }).turnId = e.turnId;
                break;
            // 24b: one row per verification; its later states replace the earlier ones.
            case 'verify':
                add('verify:' + d.id, 'verify', { ...d, turn: e.turnId });
                break;
            case 'notice':
                add('notice:' + e.seq, 'notice', d);
                break;
            case 'approval.requested':
                add(k + ':approval', 'approval', { ...d, turn: e.turnId });
                break;
            case 'approval.resolved':
                add(k + ':approval', 'approval', { decision: d.decision });
                break;
            case 'instructions':
                sources = d.sources;
                break;
            case 'activity':
                if (!e.turnId || !closed) activity = activityLabel(d, busy);
                break;
            case 'turn.ended':
                // A delayed end belongs to its own journal turn; never use the
                // current reply, usage or receipt for a different attempt.
                if (closed && e.turnId) break;
                liveTurns.set(e.threadId, undefined);
                busy = false;
                // An App shutdown can leave a turn without a provider's final usage event.
                if (!official.has(turn) && !current.unreported) {
                    current = { scope: 'final', unreported: true, costUsd: current.costUsd };
                    missing.add(turn);
                    hide(output, turn);
                }
                add('end:' + turn, 'end', { ...d, usage: current });
                break;
            case 'error':
                add('error:' + e.seq, 'error', d);
                break;
        }
    }
    let total = zero();
    for (const c of official.values()) total = plus(total, c);
    if (proposals.size)
        for (const block of planBlocks(events)) {
            const card = proposals.get(block.source.seq);
            if (card?.kind === 'message') (card.plans ??= []).push(block);
        }
    const owners = new Map<string, Card>(),
        replaced = new Set<Card>();
    for (const c of cards)
        if (c.kind === 'work') {
            const k = c.d.turn + ':',
                tool = items.get(k + c.d.origin);
            owners.set(k + c.d.origin, c);
            owners.set(k + c.d.id, c);
            if (tool?.kind === 'tool' && !replaced.has(tool)) {
                replaced.add(tool);
                (c.children ??= []).push(tool);
                if (tool.d.target && tool.d.target !== 'commandExecution' && c.d.type === 'command')
                    c.d.command ??= tool.d.target;
            }
        }
    const roots = cards.filter(c => {
        // A stream of output does not signal success. A turn may also end without the tool's final frame.
        if (c.kind === 'tool' && !c.toolState) {
            const end = items.get('end:' + c.turnId);
            c.toolState =
                busy && c.turnId === turn
                    ? 'running'
                    : end && end.d.status !== 'completed'
                      ? 'stopped'
                      : 'unknown';
        }
        if (replaced.has(c)) return false;
        if (c.kind === 'approval' || c.kind === 'input') {
            const owner = owners.get(c.d.turn + ':' + (c.d.workId ?? c.d.origin));
            if (owner) {
                (owner.children ??= []).push(c);
                return false;
            }
        }
        if (!c.d.parent) return true;
        const key = (c.turnId ?? c.d.turn) + ':' + c.d.parent,
            owner = owners.get(key) ?? items.get(key);
        if (owner && owner !== c && (owner.kind === 'tool' || owner.kind === 'work'))
            (owner.children ??= []).push(c);
        return false; // Never promote a child message to a main-thread reply.
    });
    if (owners.size) {
        const seen = new Map<string, string>();
        for (let i = cards.length - 1; i >= 0; i--) {
            const c = cards[i];
            if (c.kind === 'work') c.d = displayWork(seen, c.d as WorkItem);
        }
    }
    return {
        turn,
        auto,
        busy,
        activity,
        sources,
        current,
        total,
        hasOfficialUsage: official.size > 0,
        unreportedTurns: missing.size,
        output,
        cards: roots.filter(c => c.kind !== 'message' || c.d.text?.trim()),
    };
}

type Projection = ReturnType<typeof projectView>;
// Only extend a known, visible tail. New cards, nesting, final usage, and
// folds can change earlier cards or ownership and use the canonical projection.
function extend(v: Projection, e: Event): Projection | undefined {
    if (e.folded || !v.busy || e.turnId !== v.turn) return;
    const d = e.data;
    switch (e.kind) {
        case 'context':
        case 'reasoning.delta':
        case 'model':
            return v;
        case 'activity':
            return { ...v, activity: activityLabel(d, true) };
        case 'usage': {
            if (d.scope !== 'live' || !d.estimated || d.reported || d.unreported) return;
            const output = { latest: v.output.latest, turns: new Map(v.output.turns) };
            record(output, e);
            return { ...v, current: d, output };
        }
        case 'message.delta': {
            const last = v.cards.at(-1);
            if (d.parent || last?.kind !== 'message' || last.key !== e.turnId + ':' + d.id) return;
            const cards = v.cards.slice();
            const data = {
                ...last.d,
                role: d.role,
                auto: d.auto,
                parent: d.parent,
                text: last.d.text + d.text,
            };
            cards[cards.length - 1] = { ...last, d: data };
            return { ...v, cards };
        }
        case 'tool.output': {
            const last = v.cards.at(-1);
            if (
                d.workOutput ||
                last?.kind !== 'tool' ||
                last.d.parent !== d.parent ||
                last.key !== e.turnId + ':' + d.id
            )
                return;
            const cards = v.cards.slice();
            cards[cards.length - 1] = { ...last, d: { ...last.d, output: (last.d.output || '') + d.text } };
            return { ...v, cards };
        }
    }
}

// Keep a bounded set of immutable projections so switching between chats (and
// returning to one that received an append-only burst in the background) does
// not rebuild its whole history. Check the actual prefix, not just
// length/seq: appendLog can fold deltas or replace an earlier work row.
export function createViewSelector() {
    type Entry = { rows: Event[]; lang: string; value: Projection };
    const entries: Entry[] = [];
    let cachedLang: string | undefined;
    const remember = (entry: Entry) => {
        const at = entries.indexOf(entry);
        if (at >= 0) entries.splice(at, 1);
        entries.unshift(entry);
        if (entries.length > 8) entries.pop();
    };
    return (rows: Event[]) => {
        const lang = language();
        if (cachedLang !== lang) {
            entries.length = 0;
            cachedLang = lang;
        }
        const exact = entries.find(e => e.rows === rows);
        if (exact) {
            remember(exact);
            return exact.value;
        }
        // Prefer the most recently used append target whose prefix still matches.
        let value: Projection | undefined;
        for (const entry of entries) {
            if (rows.length <= entry.rows.length) continue;
            let same = true;
            for (let i = 0; i < entry.rows.length; i++)
                if (entry.rows[i] !== rows[i]) {
                    same = false;
                    break;
                }
            if (!same) continue;
            let next: Projection | undefined = entry.value;
            for (let i = entry.rows.length; i < rows.length && next; i++) next = extend(next, rows[i]);
            if (next) {
                value = next;
                break;
            }
        }
        value ??= projectView(rows);
        const entry = { rows, lang, value };
        remember(entry);
        return value;
    };
}
