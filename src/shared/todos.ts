import type { Event } from './types';

// tool.started / tool.updated carry replacement snapshots, never deltas. An explicit [] clears
// the list. Older logs have only text/status and no source. A plan document is a separate event.
export type TodoStatus = 'pending' | 'running' | 'done';
export interface Todo {
    text: string;
    status: TodoStatus;
    taskId?: string;
    activeForm?: string;
}
export interface TodoSnapshot {
    todos: Todo[];
    todoNote?: string;
    todoSource?: 'codex-plan' | 'claude-todo' | 'claude-tasks' | 'acp-plan' | 'acp-items' | 'acp-tool';
    // Contiguous groups in todos, in first-seen order. Only for identified ACP checklists.
    todoPlans?: { planId: string; count: number }[];
    todoSuperseded?: boolean;
}
const statuses: Record<string, TodoStatus> = {
    pending: 'pending',
    in_progress: 'running',
    inProgress: 'running',
    running: 'running',
    completed: 'done',
    done: 'done',
};
// Only an explicit empty (or entirely deleted) snapshot clears progress.
export function checklist(v: unknown): Todo[] | undefined {
    if (!Array.isArray(v) || v.length > 200) return;
    const out: Todo[] = [];
    for (const x of v) {
        const text = x?.content ?? x?.step ?? x?.subject;
        if (typeof text !== 'string' || !text.trim()) return;
        if (x.status === 'deleted') continue;
        const status =
            typeof x.status === 'string' && Object.hasOwn(statuses, x.status)
                ? statuses[x.status]
                : 'pending';
        const active = x.activeForm ?? x.active_form;
        const activeForm = status === 'running' && typeof active === 'string' && active.trim().slice(0, 500);
        out.push({ text: text.trim().slice(0, 500), status, ...(activeForm ? { activeForm } : {}) });
    }
    return out;
}

// Legacy callers only consume non-empty lists.
export function todoList(v: unknown): Todo[] | undefined {
    const rows = checklist(v);
    return rows?.length ? rows : undefined;
}

const unsuccessful = new Set([
    'failed',
    'error',
    'declined',
    'rejected',
    'cancelled',
    'canceled',
    'stopped',
    'aborted',
    'interrupted',
]);

// One thread, turn and parent. A tool may provide its input after it starts, or
// echo it on completion. Only accept it until a newer checklist takes its place.
export class TodoReplay {
    private revision = 0;
    private calls = new Map<string, number | null>(); // null seals a cleared or finished call
    current?: TodoSnapshot & { id: string };

    update(e: Event) {
        const d = e.data;
        if (e.kind === 'tool.done') {
            if (this.calls.get(d.id) === null) return;
            this.calls.set(d.id, null);
            if (
                this.current?.id === d.id &&
                (unsuccessful.has(String(d.status).toLowerCase()) || (d.exitCode != null && d.exitCode !== 0))
            )
                this.current = undefined;
            return;
        }
        if (e.kind !== 'tool.started' && e.kind !== 'tool.updated') return;
        if (e.kind === 'tool.started' && !this.calls.has(d.id)) this.calls.set(d.id, this.revision);
        if (!Array.isArray(d.todos)) return;
        // Synthetic plan IDs are reused for every replacement, even after a clear.
        const call = this.calls.get(d.id);
        if (call !== undefined && call !== this.revision) return;
        this.revision++;
        const clear = d.todoSuperseded || !d.todos.length;
        if (call !== undefined || d.todoSource === 'acp-tool' || d.todoSource === 'claude-todo')
            this.calls.set(d.id, clear ? null : this.revision);
        this.current = clear ? undefined : (d as TodoSnapshot & { id: string });
        return true;
    }
}

// For the live strip, not historical cards. Never fall through a clear to an older snapshot.
export function todoProgress(events: readonly Event[], threadId: string, turnId: string | undefined) {
    if (!turnId) return;
    let start = 0;
    let hasList = false;
    for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        if (e.threadId !== threadId || e.data.parent) continue;
        if (e.kind === 'turn.ended' && e.turnId === turnId) return;
        if (e.turnId === turnId && Array.isArray(e.data.todos)) hasList = true;
        if (e.kind === 'turn.started') {
            if (e.turnId !== turnId) return;
            start = i + 1;
            break;
        }
    }
    if (!hasList) return;
    const replay = new TodoReplay();
    for (let i = start; i < events.length; i++) {
        const e = events[i];
        if (e.threadId === threadId && e.turnId === turnId && !e.data.parent) replay.update(e);
    }
    const d = replay.current;
    if (!d) return;
    const running = d.todos.find(t => t.status === 'running');
    return {
        id: d.id,
        todos: d.todos,
        todoNote: d.todoNote,
        todoSource: d.todoSource,
        todoPlans: d.todoPlans,
        done: d.todos.filter(t => t.status === 'done').length,
        total: d.todos.length,
        current: running?.activeForm || running?.text,
    };
}
