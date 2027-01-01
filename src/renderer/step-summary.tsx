import React, { useEffect, useState } from 'react';
import { tr } from '../shared/i18n';
import type { todoProgress } from '../shared/todos';
import { Icon } from './status-badge';
import { TodoCard } from './todo-card';

export type StepProgress = NonNullable<ReturnType<typeof todoProgress>>;

// Single-line live progress strip above the composer, backed exclusively by model-reported checklists.
// Collapses when completed or cleared; never guesses progress or checks off steps on interruption.
export function StepSummary({
    progress,
    threadId,
    turnId,
}: {
    progress?: StepProgress;
    threadId?: string;
    turnId?: string;
}) {
    const [open, setOpen] = useState(false);
    const active = !!progress;
    const complete = active && progress.done === progress.total;
    useEffect(() => {
        setOpen(false);
    }, [threadId, turnId, active]);
    useEffect(() => {
        // Removing the last pending row can also make the list complete (1/2 → 1/1).
        if (complete) setOpen(false);
    }, [complete]);
    if (!progress) return null;
    const label = progress.current || tr('steps.heading');
    const count = progress.done + '/' + progress.total;
    const aria = tr('steps.summary', { step: label, done: progress.done, total: progress.total });
    return (
        <section
            className={'step-summary' + (open ? ' open' : '')}
            data-testid="step-summary"
            data-todo-id={progress.id}
            data-turn={turnId}
        >
            <button
                type="button"
                className="step-summary-toggle"
                aria-expanded={open}
                aria-label={aria}
                title={label + ' · ' + count}
                onClick={() => setOpen(v => !v)}
            >
                <Icon name="chevron" />
                <span className="step-summary-text">{label}</span>
                <span className="step-summary-sep" aria-hidden="true">
                    {' · '}
                </span>
                <span className="step-summary-count">{count}</span>
            </button>
            {open && (
                <div className="step-summary-list" data-testid="step-summary-list">
                    <TodoCard
                        todos={progress.todos}
                        note={progress.todoNote}
                        plans={progress.todoPlans}
                        embedded
                    />
                </div>
            )}
        </section>
    );
}
