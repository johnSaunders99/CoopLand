import {withMarkers} from '../shared/log-memory';
import {activityMessage} from '../shared/i18n/legacy';
import { tr, say,language } from '../shared/i18n';
import { plus, zero, type Counts, type Event } from '../shared/types';
export interface Card {
    key: string;
    kind: string;
    d: Record<string, any>;
    children?: Card[];
}
export function view(events: Event[], now = Date.now()) {
    const official = new Map<string, Counts>(), missing = new Set<string>();
    const cards: Card[] = [], items = new Map<string, Card>(), usages = new Map<string, Counts>(), before = new Map<string, Counts>();
    let turn = '', busy = false, activity = tr("activity.idle"), sources: string[] = [], current: any = zero();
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
    for (const e of withMarkers(events)) {
        const d = e.data, k = e.turnId + ':' + d.id;
        switch (e.kind) {
            case 'turn.started':
                turn = e.turnId!;
                busy = true;
                activity = tr("provider.waitingForResponse");
                current = zero();
                break;
            case 'usage':
                current = d;
                if (d.unreported) {
                    missing.add(e.turnId!);
                    usages.delete(e.turnId!);
                    official.delete(e.turnId!);
                    break;
                }
                if (d.reported || !d.estimated) official.set(e.turnId!, (d.reported ?? d) as Counts);
                usages.set(e.turnId!, d as Counts);
                if (e.at < now - 60000)
                    before.set(e.turnId!, d as Counts);
                break;
            case 'message.delta':
            case 'message.done': {
                if (e.kind === 'message.done' && !d.text?.trim()) break;
                const c = add(k, 'message', { role: d.role,auto:d.auto, parent:d.parent });
                c.d.text = e.kind === 'message.done' ? d.text : (c.d.text || '') + d.text;
                break;
            }
            case 'tool.updated':
            case 'tool.started':
                add(k, 'tool', d);
                break;
            case 'tool.output': {
                const c = add(k, 'tool', {});
                c.d.output = (c.d.output || '') + d.text;
                break;
            }
            case 'tool.done': {
                const c = add(k, 'tool', {});
                Object.assign(c.d, Object.fromEntries(Object.entries(d).filter(([, v]) => v != null)));
                break;
            }
            case 'input.requested':add(k+':input','input',{...d,turn:e.turnId});break;
            case 'input.resolved':add(k+':input','input',{resolved:d});break;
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
                {const label=activityMessage({label:d.label,labelMsg:d.labelMsg});activity=busy&&typeof label!=='string'&&label.code==='activity.idle'?tr('provider.waitingForResponse'):say(language(),label)}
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
    let total = zero(), rate = 0;
    for (const c of official.values()) total = plus(total, c);
    for (const [t, c] of usages) {
        rate += Math.max(0, (c.output??0) - (before.get(t)?.output || 0));
    }
    const roots = cards.filter(c => {
        if (!c.d.parent) return true;
        const owner = items.get(c.key.split(':')[0] + ':' + c.d.parent);
        if (owner?.kind === 'tool') (owner.children ??= []).push(c);
        return false; // Never promote a child message to a main-thread reply.
    });
    return { turn, busy, activity, sources, current, total, hasOfficialUsage: official.size > 0, unreportedTurns: missing.size, rate, cards: roots.filter(c => c.kind !== 'message' || c.d.text?.trim()) };
}
