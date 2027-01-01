import { checklist, type Todo, type TodoSnapshot } from '../../shared/todos';
import type { Emit } from '../../shared/types';

export { checklist };

export function snapshot(todos: Todo[], todoSource: NonNullable<TodoSnapshot['todoSource']>): TodoSnapshot {
    // view() merges consecutive updates into the same card. A new list must also undo a prior clear.
    if (todoSource === 'claude-todo' && todos.length) return { todos, todoSource };
    return { todos, todoSource, todoSuperseded: !todos.length };
}

function validId(id: unknown): id is string {
    return typeof id === 'string' && !!id.trim();
}

function label(value: unknown) {
    return typeof value === 'string' ? value.trim().slice(0, 500) || undefined : undefined;
}

// A Normalizer belongs to one worker turn. Tool call IDs correlate inputs with results;
// only the result of TaskCreate supplies a task ID. Neither ID is a background job ID.
export class ClaudeTasks {
    private sequence = 0;
    private pending = new Map<
        string,
        {
            order: number;
            create: boolean;
            taskId?: string;
            text?: string;
            activeForm?: string;
            status?: string;
        }
    >();
    private tasks = new Map<string, Todo>();
    private deleted = new Set<string>();
    private confirmed = new Map<string, Partial<Record<'subject' | 'activeForm' | 'status', number>>>();

    call(id: string, name: string, input: any) {
        if (!validId(id)) return;
        // A full replacement (including []) retires the previous incremental list.
        if (name === 'TodoWrite' && checklist(input?.todos)) {
            this.pending.clear();
            this.tasks.clear();
            this.confirmed.clear();
            return;
        }
        if (name !== 'TaskCreate' && name !== 'TaskUpdate') return;
        this.pending.set(id, {
            order: ++this.sequence,
            create: name === 'TaskCreate',
            taskId: input?.taskId ?? input?.id ?? input?.task_id,
            text: label(input?.subject),
            activeForm: label(input?.activeForm ?? input?.active_form),
            status: input?.status,
        });
    }

    result(id: string, failed: boolean, result: any): TodoSnapshot | undefined {
        const call = this.pending.get(id);
        if (!call) return;
        this.pending.delete(id);
        if (failed || result?.success === false || result?.error) return;
        if (call.create) {
            const taskId = result?.task?.id;
            const text = label(result?.task?.subject) ?? call.text;
            if (!validId(taskId) || !text || this.tasks.has(taskId) || this.deleted.has(taskId)) return;
            this.tasks.set(taskId, {
                taskId,
                text,
                status: 'pending',
                ...(call.activeForm ? { activeForm: call.activeForm } : {}),
            });
        } else {
            const taskId = call.taskId;
            if (!validId(taskId) || result?.success !== true || result.taskId !== taskId) return;
            const old = this.tasks.get(taskId);
            if (!old) return; // e.g. a task from a previous turn; do not invent a row.
            const changed = (field: string) =>
                !Array.isArray(result.updatedFields) || result.updatedFields.includes(field);
            const status = result.statusChange?.to ?? (changed('status') ? call.status : undefined);
            const versions = this.confirmed.get(taskId) ?? {};
            if (status === 'deleted' || (call.status === 'deleted' && changed('deleted'))) {
                if ((versions.status ?? 0) > call.order) return;
                this.tasks.delete(taskId);
                this.deleted.add(taskId);
                this.confirmed.delete(taskId);
            } else {
                // Results may arrive out of order. A newer confirmed status must not
                // suppress an independent rename, and a failed call advances neither.
                this.confirmed.set(taskId, versions);
                const accept = (field: keyof typeof versions) => {
                    if ((versions[field] ?? 0) > call.order) return false;
                    versions[field] = call.order;
                    return true;
                };
                const next: Todo = { ...old };
                if (call.text && changed('subject') && accept('subject')) next.text = call.text;
                if (call.activeForm && changed('activeForm') && accept('activeForm'))
                    next.activeForm = call.activeForm;
                if (status === 'pending' && accept('status')) next.status = 'pending';
                if (status === 'in_progress' && accept('status')) next.status = 'running';
                if (status === 'completed' && accept('status')) next.status = 'done';
                if (
                    old.text === next.text &&
                    old.activeForm === next.activeForm &&
                    old.status === next.status
                )
                    return;
                this.tasks.set(taskId, next);
            }
        }
        return snapshot([...this.tasks.values()], 'claude-tasks');
    }
}

// ACP v1 plan_update replaces one complete plan, including its type. Flatten only the
// item plans for the existing single checklist card; keep documents out of the denominator.
export class AcpPlans {
    private items = new Map<string, Todo[]>();
    private documents = new Set<string>();

    constructor(private emit: Emit) {}

    update(u: any) {
        const plan = u.sessionUpdate === 'plan_update' ? u.plan : undefined;
        // OpenCode can relay a child's events on the main session.
        if (
            Object.hasOwn(u._meta ?? {}, 'opencode/child-session') ||
            Object.hasOwn(plan?._meta ?? {}, 'opencode/child-session')
        )
            return;
        const id = u.sessionUpdate === 'plan_removed' ? u.planId : plan?.planId;
        if (!validId(id)) return;
        const doc = { id: 'acp-document:' + id, planId: id };
        const markdown = plan?.type === 'markdown';
        if (markdown && typeof plan.content !== 'string') return;
        if (markdown && plan.content.trim()) {
            this.documents.add(id);
            this.emit('plan', { ...doc, text: plan.content, removed: false });
        } else {
            if (plan && !markdown && plan.type !== 'items') return;
            const entries = plan && !markdown ? checklist(plan.entries) : [];
            if (!entries) return;
            if (this.documents.delete(id)) this.emit('plan', { ...doc, text: '', removed: true });
            if (entries.length) {
                this.items.set(id, entries);
                this.publish();
                return;
            }
        }
        if (this.items.delete(id)) this.publish();
    }

    private publish() {
        const todoPlans = Array.from(this.items, ([planId, rows]) => ({ planId, count: rows.length }));
        this.emit('tool.updated', {
            id: 'acp-items',
            type: 'other',
            target: 'plan',
            ...snapshot([...this.items.values()].flat(), 'acp-items'),
            todoPlans,
        });
    }
}
