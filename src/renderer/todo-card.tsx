import React from 'react';
import { tr } from '../shared/i18n';
import type { Todo, TodoSnapshot } from '../shared/todos';

// The agent's own to-do list, open rather than folded into a tool card: done items are struck through, the one in
// progress is bold.
export function TodoCard({
    todos,
    note,
    plans,
    embedded = false,
}: {
    todos: Todo[];
    note?: string;
    plans?: TodoSnapshot['todoPlans'];
    embedded?: boolean;
}) {
    if (!todos.length) return null;
    const done = todos.filter(t => t.status === 'done').length;
    const breaks = new Set<number>();
    if (plans && plans.length > 1) {
        let offset = 0;
        for (const group of plans) {
            if (offset > 0 && group.count > 0 && offset < todos.length) breaks.add(offset);
            offset += Math.max(0, group.count);
        }
    }
    return (
        <section className={'todo-card' + (embedded ? ' todo-card-embedded' : '')} data-testid="todo-card">
            <small>{tr('todo.title', { done, total: todos.length })}</small>
            {note && <p>{note}</p>}
            <ul>
                {todos.map((t, i) => (
                    <li
                        key={t.taskId ? 'task:' + t.taskId : i}
                        data-status={t.status}
                        aria-current={t.status === 'running' ? 'step' : undefined}
                        data-plan-break={breaks.has(i) ? 'true' : undefined}
                    >
                        <span aria-hidden="true">
                            {t.status === 'done' ? '☑' : t.status === 'running' ? '◐' : '☐'}
                        </span>
                        <span>{t.status === 'done' ? <s>{t.text}</s> : t.text}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}
