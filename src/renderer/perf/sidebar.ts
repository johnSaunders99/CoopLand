import { language } from '../../shared/i18n';
import type { Snapshot, Thread } from '../../shared/types';
import { threadTree, type ThreadNode } from '../thread-tree';

type Projection = {
    snapshot: Snapshot;
    now: number;
    nodes: ThreadNode[];
};

function desktopTree(s: Snapshot, project: string, selected: string, now: number) {
    const nodes = threadTree(s, project, selected, now);
    const update = (node: ThreadNode) => {
        node.children.forEach(update);
        if (node.watch.state === 'running' || node.watch.state === 'missing') node.live = true;
        if (node.children.some(child => child.live || child.activeBelow)) node.activeBelow = true;
    };
    nodes.forEach(update);
    return nodes;
}

// Only open items for a thread affect its sidebar badge or pending request.
function inboxByThread(inbox: Snapshot['inbox']) {
    const byThread = new Map<string, unknown[]>();
    if (!inbox) return byThread;
    for (const item of inbox) {
        if (!item.thread || item.state !== 'open' || item.kind === 'done' || item.kind === 'taskDone')
            continue;
        const list = byThread.get(item.thread);
        if (list) list.push(item);
        else byThread.set(item.thread, [item]);
    }
    return byThread;
}
function sameItems(a: unknown[] | undefined, b: unknown[] | undefined) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

// A stream replaces only the affected log/work arrays. Rebuild complete dirty
// branches through threadTree so parent badges and worker visibility stay in sync.
function refresh(prev: Projection, s: Snapshot, project: string, selected: string, now: number) {
    const old = prev.snapshot;
    const busy =
        old.busyThreads !== s.busyThreads
            ? [new Set(old.busyThreads ?? []), new Set(s.busyThreads ?? [])]
            : undefined;
    const inbox = old.inbox !== s.inbox ? [inboxByThread(old.inbox), inboxByThread(s.inbox)] : undefined;
    const dirty = (node: ThreadNode): boolean => {
        const id = node.thread.id;
        return (
            node.selected !== (id === selected) ||
            old.logs[id] !== s.logs[id] ||
            old.work?.[id] !== s.work?.[id] ||
            old.lastContact?.[id] !== s.lastContact?.[id] ||
            old.waits?.[id] !== s.waits?.[id] ||
            !!old.verifyingThreads?.includes(id) !== !!s.verifyingThreads?.includes(id) ||
            (busy && busy[0].has(id) !== busy[1].has(id)) ||
            (inbox && !sameItems(inbox[0].get(id), inbox[1].get(id))) ||
            (prev.now !== now && !['idle', 'done', 'failed', 'stopped'].includes(node.watch.state)) ||
            node.children.some(dirty)
        );
    };
    const threads: Thread[] = [];
    const collect = (node: ThreadNode) => {
        threads.push(node.thread);
        node.children.forEach(collect);
    };
    const changed: number[] = [];
    prev.nodes.forEach((node, i) => {
        if (!dirty(node)) return;
        changed.push(i);
        collect(node);
    });
    if (!changed.length) return prev.nodes;
    // Relay visibility and destinations can depend on threads outside this branch.
    if (threads.some(t => t.relayTo)) return desktopTree(s, project, selected, now);
    const fresh = desktopTree({ ...s, state: { ...s.state, threads } }, project, selected, now);
    const nodes = prev.nodes.slice();
    changed.forEach((index, i) => (nodes[index] = fresh[i]));
    return nodes;
}

export function createProjectTrees() {
    const cache = new Map<string, Projection>();
    let previous: Snapshot | undefined, lang: string;
    return (s: Snapshot, project: string, selected: string, now: number) => {
        // Structural or display-wide changes invalidate every project, including
        // folded projects that were not rendered on this update. Inbox, busy and
        // wait changes are checked per branch in refresh().
        if (
            !previous ||
            previous.state !== s.state ||
            previous.settings !== s.settings ||
            previous.minuteMs !== s.minuteMs ||
            previous.quota !== s.quota ||
            lang !== language()
        )
            cache.clear();
        previous = s;
        lang = language();
        const prev = cache.get(project);
        const nodes = prev
            ? refresh(prev, s, project, selected, now)
            : desktopTree(s, project, selected, now);
        cache.set(project, { snapshot: s, now, nodes });
        return nodes;
    };
}
