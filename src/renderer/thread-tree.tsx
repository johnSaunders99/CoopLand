import React, { useState } from 'react';
import { tr } from '../shared/i18n';
import { superseded } from '../shared/relay-chain';
import { removalPending, type Snapshot, type Thread } from '../shared/types';
import { threadWatch } from '../shared/watch';
import { runningWork } from '../shared/work';

export interface ThreadNode {
    thread: Thread;
    watch: ReturnType<typeof threadWatch>;
    children: ThreadNode[];
    activeBelow: boolean;
    selectedBelow: boolean;
}

// Index before attaching children: newest-first storage commonly puts a worker ahead of its parent.
export function threadTree(s: Snapshot, project: string, selected: string, now: number) {
    const threads = s.state.threads.filter(
        t =>
            t.project === project &&
            (!t.archivedAt || removalPending(s.state, t.id)) &&
            (!t.relayTo || !superseded(s.state, t)),
    );
    const byId = new Map(threads.map(t => [t.id, t]));
    const roots: Thread[] = [],
        children = new Map<string, Thread[]>();
    for (const t of threads) {
        const parent = t.delegatedFrom && byId.get(t.delegatedFrom.thread);
        if (!parent || removalPending(s.state, parent.id) || removalPending(s.state, t.id)) {
            roots.push(t);
            continue;
        }
        const list = children.get(parent.id) ?? [];
        list.push(t);
        children.set(parent.id, list);
    }
    const node = (thread: Thread): ThreadNode => {
        const kids = (children.get(thread.id) ?? []).map(node);
        return {
            thread,
            watch: threadWatch(s, thread, now),
            children: kids,
            selectedBelow: kids.some(k => k.thread.id === selected || k.selectedBelow),
            activeBelow: kids.some(
                k =>
                    k.activeBelow ||
                    ['running', 'quiet', 'stuck', 'loop', 'approval', 'question'].includes(k.watch.state) ||
                    s.work?.[k.thread.id]?.some(runningWork),
            ),
        };
    };
    return roots.map(node);
}

type Render = (node: ThreadNode) => React.ReactNode;
function Branch({ node, render }: { node: ThreadNode; render: Render }) {
    const [choice, setChoice] = useState<boolean>();
    const { thread, children, activeBelow, selectedBelow } = node;
    if (!children.length) return <>{render(node)}</>;
    const expanded = selectedBelow || (choice ?? activeBelow);
    const label = tr('collab.workers', { n: children.length });
    return (
        <div className="thread-group" data-parent={thread.id}>
            <div className="thread-parent">
                {render(node)}
                <button
                    className="worker-toggle"
                    aria-label={label}
                    title={label}
                    aria-expanded={expanded}
                    disabled={selectedBelow}
                    onClick={() => setChoice(!expanded)}
                >
                    {expanded ? '▾' : '▸'} {children.length}
                </button>
            </div>
            {expanded && (
                <div className="thread-children">
                    <ThreadList nodes={children} render={render} />
                </div>
            )}
        </div>
    );
}

export function ThreadList({ nodes, render }: { nodes: ThreadNode[]; render: Render }) {
    return (
        <>
            {nodes.map(node => (
                <Branch key={node.thread.id} node={node} render={render} />
            ))}
        </>
    );
}
