// To-do lists the agents keep while they work: Claude's TodoWrite, an ACP tool with `todos` (DeepSeek Harness
// todo_write), an ACP `plan` update and Codex's turn/plan/updated. Each update carries the whole list, so the newest
// one in a turn is the list; earlier ones are hidden in the conversation.
export type TodoStatus = 'pending' | 'running' | 'done';
export interface Todo {
    text: string;
    status: TodoStatus;
}
const statuses: Record<string, TodoStatus> = {
    pending: 'pending',
    in_progress: 'running',
    inProgress: 'running',
    running: 'running',
    completed: 'done',
    done: 'done',
};
export function todoList(v: unknown): Todo[] | undefined {
    if (!Array.isArray(v) || !v.length || v.length > 200) return;
    const out: Todo[] = [];
    for (const x of v) {
        const text = x?.content ?? x?.step ?? x?.subject;
        if (typeof text !== 'string' || !text.trim()) return;
        out.push({ text: text.trim().slice(0, 500), status: statuses[x?.status] ?? 'pending' });
    }
    return out;
}
