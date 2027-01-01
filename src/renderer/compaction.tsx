import { HintBox } from './status-badge';
import React from 'react';
import { language, tokens, tr } from '../shared/i18n';
import { locale, num } from '../shared/i18n/format';
import { canHandoff, type SlashCommand } from '../shared/slash';
import type { Event, Thread } from '../shared/types';

export const percentage = (n: number) =>
    new Intl.NumberFormat(locale(language()), { style: 'percent', maximumFractionDigits: 1 }).format(n / 100);

export function CompactionLine({ data }: { data: Event['data'] }) {
    const { trigger, before, after, summary } = data;
    return (
        <section className="compaction" data-testid="compaction">
            <div className="compaction-line">
                <span>
                    ✻ {tr(trigger === 'manual' ? 'compact.manual' : 'compact.auto')}
                    {Number.isFinite(before) &&
                        Number.isFinite(after) &&
                        ' · ' + tokens(after, num(language(), before) + ' → ' + num(language(), after))}
                </span>
            </div>
            {summary && (
                <details>
                    <summary>{tr('compact.summary')}</summary>
                    <div>{summary}</div>
                </details>
            )}
        </section>
    );
}

export function ContextAdvice({
    thread,
    percent,
    commands,
    compact,
    handoff,
    dismiss,
}: {
    thread: Thread;
    percent: number;
    commands: SlashCommand[];
    compact: () => void;
    handoff: () => void;
    dismiss: () => void;
}) {
    return (
        <HintBox className="context-advice" data-testid="context-advice">
            <span>{tr('compact.advice', { pct: percentage(percent) })}</span>
            <div>
                {commands.some(c => c.name === 'compact') && (
                    <button data-testid="context-compact" onClick={compact}>
                        {tr('compact.action')}
                    </button>
                )}
                {canHandoff(thread, false) && (
                    <button data-testid="context-handoff" onClick={handoff}>
                        {tr('compact.handoff')}
                    </button>
                )}
            </div>
            <button className="context-close" aria-label={tr('chat.close')} onClick={dismiss}>
                ×
            </button>
        </HintBox>
    );
}
