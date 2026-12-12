import { removalPending, type State, type Thread } from './types';

// A relay chain (A → B → C) reads as one conversation, but each segment stays its own thread, linked both ways by
// relayFrom / relayTo. A link to a missing, removed or not linked-back thread ends the chain there (removing a middle
// segment unlinks both neighbours, so the chain splits in two); a loop, which the app never makes, stops at the repeat.
export function chain(s: State, id: string): Thread[] {
    const by = new Map(s.threads.filter(t => !removalPending(s, t.id)).map(t => [t.id, t])),
        start = by.get(id);
    if (!start) return [];
    const seen = new Set([start.id]),
        before: Thread[] = [],
        after: Thread[] = [];
    for (let t = start; t.relayFrom;) {
        const p = by.get(t.relayFrom.thread);
        if (!p || p.relayTo !== t.id || seen.has(p.id)) break;
        seen.add(p.id);
        before.unshift(p);
        t = p;
    }
    for (let t = start; t.relayTo;) {
        const n = by.get(t.relayTo);
        if (!n || n.relayFrom?.thread !== t.id || seen.has(n.id)) break;
        seen.add(n.id);
        after.push(n);
        t = n;
    }
    return [...before, start, ...after];
}
// The newest segment, which stands for the whole chain in the sidebar and takes the next message.
export const head = (s: State, id: string) => chain(s, id).at(-1);
// An earlier segment whose chain goes on: listed through its newest segment instead.
export const superseded = (s: State, t: Thread) => {
    const h = head(s, t.id);
    return !!h && h.id !== t.id;
};
// The segments before this one, oldest first.
export const earlier = (s: State, id: string) => {
    const all = chain(s, id);
    return all.slice(
        0,
        Math.max(
            0,
            all.findIndex(t => t.id === id),
        ),
    );
};
