import React, { useState } from 'react';
import { tr } from '../shared/i18n';
import { Icon } from './status-badge';
import { superseded } from '../shared/relay-chain';
import { priorTaskThread } from '../shared/thread-lock';
import { removalPending, type Snapshot, type Thread } from '../shared/types';
import { pendingRequest, threadWatch } from '../shared/watch';
import { threadWork } from '../shared/work-state';
import { runningWork } from '../shared/work';
import { actionable } from '../shared/flow';
import type { Task } from '../shared/tasks';
import { liveThread, type roundView } from './round-view';
import type { BoardState } from './task-recovery';

export interface ThreadNode {
    thread: Thread;
    watch: ReturnType<typeof threadWatch>;
    children: ThreadNode[];
    activeBelow: boolean;
    selectedBelow: boolean;
    selected?: boolean;
    live?: boolean;
    assignmentState?: BoardState;
}

const activeWatchStates = new Set([
    'running',
    'quiet',
    'stuck',
    'loop',
    'approval',
    'question',
    'limit',
    'failed',
]);

// Keep selected paths, coordinators, active threads and unresolved items directly visible.
export function isPriorityNode(node: ThreadNode) {
    return !!(
        node.selected ||
        node.selectedBelow ||
        node.thread.role === 'coordinator' ||
        node.activeBelow ||
        node.live ||
        (node.assignmentState && node.assignmentState.column !== 3)
    );
}

// Keep whole branches on the path to a selected or active descendant. A historical
// attempt has its own watch; never paint it with a newer attempt's status.
export function taskBranches(
    s: Snapshot,
    t: Task,
    tree: ThreadNode[],
    scope: ReturnType<typeof roundView>,
    states: Map<string, BoardState>,
    selected: string,
) {
    const visible = new Set(scope.assignments.map(a => a.id));
    const assignments = new Map(t.assignments.map(a => [a.id, a]));
    return tree
        .filter(n => n.thread.task === t.id)
        .flatMap(n => {
            const th = n.thread;
            if (!th.assignment || th.id === t.coordinator?.thread) return [n];
            if (th.hiddenAttempt) {
                // History can open a hidden thread without restoring its row. A
                // sibling's workspace checkpoint alone shouldn't make it reappear.
                const old = priorTaskThread({ ...s, checkpointQueue: undefined }, th);
                if (old && old.prior.id === th.hiddenAttempt) return old.why ? [{ ...n, live: true }] : [];
            }
            const v = states.get(th.assignment);
            if (!v) return [n];
            const merge = assignments.get(th.assignment)?.worktree?.state === 'active';
            if (
                !visible.has(th.assignment) &&
                th.id !== selected &&
                !n.selectedBelow &&
                !n.activeBelow &&
                !liveThread(s, th.id) &&
                !removalPending(s.state, th.id) &&
                !['running', 'quiet', 'stuck', 'loop', 'approval', 'question'].includes(n.watch.state)
            )
                return [];
            return v.th?.id === th.id
                ? [{ ...n, assignmentState: v, live: n.live || merge }]
                : merge
                  ? [{ ...n, live: true }]
                  : [n];
        });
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
        const parentId = t.delegatedFrom?.thread ?? t.council?.origin;
        const parent = parentId && byId.get(parentId);
        if (!parent || removalPending(s.state, parent.id) || removalPending(s.state, t.id)) {
            roots.push(t);
            continue;
        }
        const list = children.get(parent.id) ?? [];
        list.push(t);
        children.set(parent.id, list);
    }
    const openIssues = new Set<string>();
    for (const i of s.inbox)
        if (i.thread && i.state === 'open' && !['done', 'taskDone'].includes(i.kind))
            openIssues.add(i.thread);
    const receiptIssues = new Set<string>();
    for (const r of s.state.receipts ?? [])
        if (actionable(r)) {
            if (r.thread) receiptIssues.add(r.thread);
            if (r.source) receiptIssues.add(r.source);
        }
    const node = (thread: Thread): ThreadNode => {
        const kids = (children.get(thread.id) ?? []).map(node);
        const watch = threadWatch(s, thread, now);
        const live = !!(
            activeWatchStates.has(watch.state) ||
            s.busyThreads?.includes(thread.id) ||
            threadWork(s, thread).some(runningWork) ||
            removalPending(s.state, thread.id) ||
            pendingRequest(s.inbox, thread.id) ||
            openIssues.has(thread.id) ||
            receiptIssues.has(thread.id)
        );
        return {
            thread,
            watch,
            children: kids,
            selected: thread.id === selected,
            live,
            selectedBelow: kids.some(k => k.thread.id === selected || k.selectedBelow),
            activeBelow: kids.some(k => k.activeBelow || k.live),
        };
    };
    return roots.map(node);
}

type Render = (node: ThreadNode) => React.ReactNode;
function PriorWorkers({ nodes, render }: { nodes: ThreadNode[]; render: Render }) {
    const [open, setOpen] = useState(false);
    const label = tr('collab.previousWorkers', { n: nodes.length });
    return (
        <div className="prior-workers" data-testid="prior-workers">
            <button
                type="button"
                className="prior-workers-toggle"
                aria-expanded={open}
                title={label}
                onClick={() => setOpen(v => !v)}
            >
                <Icon name="chevron" />
                <span>{label}</span>
            </button>
            {open && (
                <div className="prior-workers-list">
                    <ThreadList nodes={nodes} render={render} />
                </div>
            )}
        </div>
    );
}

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
                    <Icon name="chevron" /> {children.length}
                </button>
            </div>
            {expanded && (
                <div className="thread-children">
                    <ThreadList nodes={children} render={render} collapsePrior />
                </div>
            )}
        </div>
    );
}

export function ThreadList({
    nodes,
    render,
    collapsePrior = false,
}: {
    nodes: ThreadNode[];
    render: Render;
    collapsePrior?: boolean;
}) {
    if (collapsePrior) {
        const primary: ThreadNode[] = [];
        const prior: ThreadNode[] = [];
        for (const node of nodes) (isPriorityNode(node) ? primary : prior).push(node);
        if (primary.length > 0 && prior.length > 0) {
            return (
                <>
                    {primary.map(node => (
                        <Branch key={node.thread.id} node={node} render={render} />
                    ))}
                    <PriorWorkers nodes={prior} render={render} />
                </>
            );
        }
    }
    return (
        <>
            {nodes.map(node => (
                <Branch key={node.thread.id} node={node} render={render} />
            ))}
        </>
    );
}
