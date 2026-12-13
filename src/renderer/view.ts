import { withMarkers } from '../shared/log-memory';
import { activityMessage } from '../shared/i18n/legacy';
import { tr, say, language } from '../shared/i18n';
import { plus, zero, type Counts, type Event } from '../shared/types';
export interface Card {
    key: string;
    kind: string;
    d: Record<string, any>;
    children?: Card[];
}
export function view(events: Event[], now = Date.now()) {
    const official = new Map<string, Counts>(),
        missing = new Set<string>();
    const cards: Card[] = [],
        items = new Map<string, Card>(),
        usages = new Map<string, Counts>(),
        before = new Map<string, Counts>();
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
    const lastTodo = new Map<string, Card>();
    for (const e of withMarkers(events)) {
        const d = e.data,
            k = e.turnId + ':' + d.id;
        switch (e.kind) {
            case 'turn.started':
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
                break;
            case 'work.updated':
                if (d.type === 'command' && !d.background) break;
                add(k + ':work', 'work', { ...d, turn: e.turnId });
                break;
            case 'usage':
                if (e.turnId === turn) current = d;
                {
                    const end = items.get('end:' + e.turnId);
                    if (end && d.scope === 'final') end.d.usage = d;
                }
                if (d.unreported) {
                    missing.add(e.turnId!);
                    usages.delete(e.turnId!);
                    official.delete(e.turnId!);
                    break;
                }
                if (d.reported || !d.estimated) official.set(e.turnId!, (d.reported ?? d) as Counts);
                usages.set(e.turnId!, d as Counts);
                if (e.at < now - 60000) before.set(e.turnId!, d as Counts);
                break;
            case 'message.delta':
            case 'message.done': {
                if (e.kind === 'message.done' && !d.text?.trim()) break;
                const c = add(k, 'message', { role: d.role, auto: d.auto, parent: d.parent });
                c.d.text = e.kind === 'message.done' ? d.text : (c.d.text || '') + d.text;
                break;
            }
            case 'tool.updated':
            case 'tool.started': {
                const c = add(k, 'tool', d);
                if (d.todos) {
                    const prev = lastTodo.get(e.turnId ?? '');
                    if (prev && prev !== c) prev.d.todoSuperseded = true;
                    lastTodo.set(e.turnId ?? '', c);
                }
                break;
            }
            case 'tool.output': {
                const work = d.workOutput && items.get(k + ':work');
                if (work) work.d.outputTail = ((work.d.outputTail ?? '') + d.text).slice(-2000);
                const c = add(k, 'tool', {});
                c.d.output = (c.d.output || '') + d.text;
                break;
            }
            case 'tool.done': {
                const c = add(k, 'tool', {});
                Object.assign(c.d, Object.fromEntries(Object.entries(d).filter(([, v]) => v != null)));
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
                add(k + ':plan', 'plan', { ...d, turn: e.turnId });
                break;
            case 'permission.auto':
                add(k + ':turbo', 'turbo', { ...d });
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
                {
                    const label = activityMessage({ label: d.label, labelMsg: d.labelMsg });
                    activity =
                        busy && typeof label !== 'string' && label.code === 'activity.idle'
                            ? tr('provider.waitingForResponse')
                            : say(language(), label);
                }
                break;
            case 'turn.ended':
                busy = false;
                // An App shutdown can leave a turn without a provider's final usage event.
                if (!official.has(turn) && !current.unreported) {
                    current = { scope: 'final', unreported: true, costUsd: current.costUsd };
                    missing.add(turn);
                    usages.delete(turn);
                }
                add('end:' + turn, 'end', { ...d, usage: current });
                break;
            case 'error':
                add('error:' + e.seq, 'error', d);
                break;
        }
    }
    let total = zero(),
        rate = 0;
    for (const c of official.values()) total = plus(total, c);
    for (const [t, c] of usages) {
        rate += Math.max(0, (c.output ?? 0) - (before.get(t)?.output || 0));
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
                if (tool.d.target && c.d.type === 'command') c.d.command = c.d.title = tool.d.target;
            }
        }
    const roots = cards.filter(c => {
        if (replaced.has(c)) return false;
        if (c.kind === 'approval' || c.kind === 'input') {
            const owner = owners.get(c.d.turn + ':' + (c.d.workId ?? c.d.origin));
            if (owner) {
                (owner.children ??= []).push(c);
                return false;
            }
        }
        if (!c.d.parent) return true;
        const key = c.key.split(':')[0] + ':' + c.d.parent,
            owner = owners.get(key) ?? items.get(key);
        if (owner && owner !== c && (owner.kind === 'tool' || owner.kind === 'work'))
            (owner.children ??= []).push(c);
        return false; // Never promote a child message to a main-thread reply.
    });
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
        rate,
        cards: roots.filter(c => c.kind !== 'message' || c.d.text?.trim()),
    };
}
