import React from 'react';
import { tr } from '../shared/i18n';
import type { Todo } from '../shared/todos';

// The agent's own to-do list, open rather than folded into a tool card: done items are struck through, the one in
// progress is bold.
export function TodoCard({ todos, note }: { todos: Todo[]; note?: string }) {
    const done = todos.filter(t => t.status === 'done').length;
    return (
        <section className="todo-card" data-testid="todo-card">
            <small>{tr('todo.title', { done, total: todos.length })}</small>
            {note && <p>{note}</p>}
            <ul>
                {todos.map((t, i) => (
                    <li key={i} data-status={t.status}>
                        <span aria-hidden="true">
                            {t.status === 'done' ? '☑' : t.status === 'running' ? '◐' : '☐'}
                        </span>
                        <span>{t.text}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}
