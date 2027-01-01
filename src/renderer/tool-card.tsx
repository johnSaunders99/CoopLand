import React, { useState } from 'react';
import { t, text as localText, tr } from '../shared/i18n';
import type { Snapshot } from '../shared/types';
import { ChangesPreview, Reveal } from './flow';
import { Icon, StatusBadge } from './status-badge';
import { Tip } from './tip';
import { TodoCard } from './todo-card';
import { toolRows, type Card, type ToolState } from './view';

type Props = {
    title?: string;
    onInspect?: (key: string, open: boolean) => void;
    thread: string;
    card: Card;
    lang: Snapshot['settings']['language'];
};

const tones = {
    running: 'busy',
    failed: 'error',
    stopped: 'hold',
    completed: 'done',
    unknown: 'quiet',
} as const;
function ToolStatus({ state = 'unknown', compact }: { state?: ToolState; compact?: boolean }) {
    const label = tr('work.' + state);
    if (compact && state === 'completed')
        return (
            <span className="step-done" data-tool-state={state} role="img" aria-label={label} title={label}>
                <Icon name="done" />
            </span>
        );
    return (
        <StatusBadge
            small
            tone={tones[state]}
            spin={state === 'running'}
            data-tool-state={state}
            label={label}
            title={label}
            aria-label={label}
        />
    );
}

export function ActivityLog({
    card,
    thread,
    lang,
    request,
}: Props & { request: (card: Card) => React.ReactNode }) {
    const [open, setOpen] = useState(false);
    const records = card.children ?? [];
    const calls = records.reduce(
        (n, c) =>
            n +
            (c.kind === 'tool-run'
                ? c.children!.filter(k => k.kind === 'tool').length
                : c.kind === 'tool'
                  ? 1
                  : 0),
        0,
    );
    const label = calls ? tr('delivery.calls', { n: calls }) : tr('delivery.evidence');
    return (
        <details
            className="activity-log"
            onToggle={e => setOpen(e.currentTarget.open)}
            data-testid="activity-log"
        >
            <Tip text={label}>
                <summary aria-label={label}>
                    <Icon name={calls ? 'tools' : 'more'} />
                    {!!calls && <span>{calls}</span>}
                </summary>
            </Tip>
            {open &&
                records.map(c =>
                    c.kind === 'input' || c.kind === 'approval' ? (
                        request(c)
                    ) : (
                        <ToolCard key={c.key} card={c} lang={lang} thread={thread} />
                    ),
                )}
        </details>
    );
}

export function AutoRecord({ card, lang }: Pick<Props, 'card' | 'lang'>) {
    const d = card.d;
    const key = d.by === 'worker' ? 'allow.workerAuto' : d.by === 'assignment' ? 'allow.auto' : 'models.auto';
    return (
        <details className="tool turbo-record">
            <summary>
                <Icon name="chevron" />
                {t(lang, key, { title: localText(lang, d, 'title') })}
            </summary>
            <pre>{d.params || d.detail}</pre>
        </details>
    );
}

function ToolRun({ card, lang, thread }: Props) {
    const [open, setOpen] = useState(false);
    const steps = card.children!;
    const counts = new Map<string, number>();
    const states = new Set<ToolState>();
    for (const c of steps) {
        if (c.kind === 'turbo') continue;
        counts.set(c.d.type, (counts.get(c.d.type) ?? 0) + 1);
        states.add(c.toolState ?? 'unknown');
    }
    const summary = Array.from(counts, ([type, n]) => t(lang, 'tool.' + type, { target: '×' + n })).join(
        ' · ',
    );
    return (
        <details className="tool tool-run" onToggle={e => setOpen(e.currentTarget.open)}>
            <summary>
                <Icon name="chevron" />
                <span className="tool-title" title={summary}>
                    {summary}
                </span>
                {states.has('failed') && <ToolStatus state="failed" />}
                {states.has('stopped') && <ToolStatus state="stopped" />}
                {states.has('running') ? (
                    <ToolStatus state="running" />
                ) : (
                    !states.has('failed') &&
                    !states.has('stopped') && (
                        <ToolStatus state={states.has('unknown') ? 'unknown' : 'completed'} />
                    )
                )}
            </summary>
            {open && (
                <div className="tool-steps">
                    {steps.map(c => (
                        <ToolCard key={c.key} card={c} thread={thread} lang={lang} />
                    ))}
                </div>
            )}
        </details>
    );
}

export function ToolCard({ card: c, lang, thread, title, onInspect }: Props) {
    if (c.kind === 'tool-run') return <ToolRun card={c} lang={lang} thread={thread} />;
    if (c.kind === 'turbo') return <AutoRecord card={c} lang={lang} />;
    const d = c.d;
    // A to-do list is shown open; within a turn only the newest one (each update carries the whole list).
    if (Array.isArray(d.todos) && c.toolState !== 'failed')
        return d.todoSuperseded ? null : <TodoCard todos={d.todos} note={d.todoNote} plans={d.todoPlans} />;
    const label = title || localText(lang, d, 'title') || tr('chat.toolOutput');
    const heading = (
        <>
            <span
                className="tool-title"
                title={d.exitCode === 0 ? label + '\n' + tr('chat.exitCode') + ' 0' : label}
            >
                {label}
            </span>
            {d.exitCode != null && d.exitCode !== 0 && (
                <small className="exit-error">
                    {tr('chat.exitCode')} {d.exitCode}
                </small>
            )}
            <ToolStatus state={c.toolState} compact />
        </>
    );
    const output = typeof d.output === 'string' && d.output.trim() ? <pre>{d.output}</pre> : null;
    if (
        !output &&
        !d.fullPaths?.length &&
        !d.preview &&
        !d.prompt &&
        !d.rawCommand &&
        !c.children?.length &&
        d.exitCode == null
    )
        return (
            <div className="tool tool-flat" data-tool-type={d.type}>
                {heading}
            </div>
        );
    return (
        <details
            className="tool tool-step"
            data-tool-type={d.type}
            onToggle={
                onInspect &&
                (e => {
                    if (e.target === e.currentTarget) onInspect(c.key, e.currentTarget.open);
                })
            }
        >
            <summary>
                <Icon name="chevron" />
                {heading}
            </summary>
            {d.fullPaths?.length > 0 && (
                <>
                    <small>{tr('chat.fullPath')}</small>
                    {d.fullPaths.map((p: string, i: number) => (
                        <div key={i}>
                            <code>{p}</code>
                            <Reveal thread={thread} path={p} />
                        </div>
                    ))}
                </>
            )}
            <ChangesPreview value={d.preview} thread={thread} />
            {d.prompt && <pre>{d.prompt}</pre>}
            {d.rawCommand && (
                <details>
                    <summary>
                        <Icon name="chevron" />
                        {tr('chat.originalCommand')}
                    </summary>
                    <pre>{d.rawCommand}</pre>
                </details>
            )}
            {c.children &&
                toolRows(c.children).map(child =>
                    child.kind === 'tool' || child.kind === 'tool-run' ? (
                        <ToolCard key={child.key} card={child} lang={lang} thread={thread} />
                    ) : (
                        <p className="child-message" key={child.key}>
                            {child.d.text}
                        </p>
                    ),
                )}
            {output && d.type === 'agent' && c.children?.length ? (
                <details>
                    <summary>
                        <Icon name="chevron" />
                        {tr('chat.toolOutput')}
                    </summary>
                    {output}
                </details>
            ) : (
                output
            )}
        </details>
    );
}
