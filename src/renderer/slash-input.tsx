import React, { useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { localCommand, matchCommands, type SlashCommand } from '../shared/slash';

function description(c: SlashCommand) {
    const local = localCommand(c.name);
    if (local)
        return tr(
            local === 'options' ? 'slash.options' : local === 'clear' ? 'slash.clear' : 'slash.handoff',
        );
    if (c.description) return c.description;
    switch (c.name.toLowerCase()) {
        case 'compact':
            return tr('slash.compact');
        case 'context':
            return tr('slash.context');
        case 'init':
            return tr('slash.init');
        case 'goal':
            return tr('slash.goal');
        case 'review':
            return tr('slash.review');
        case 'plan':
            return tr('slash.plan');
        default:
            return c.skill ? tr('slash.skill') : '';
    }
}

export function SlashInput({
    value,
    change,
    send,
    commands,
    local,
    feedback,
    composition,
    flush,
}: {
    composition?: (active: boolean) => void;
    flush?: () => void;
    value: string;
    change: (text: string) => void;
    send: () => void;
    commands: { items: SlashCommand[]; pending: boolean; agent: string };
    local: (action: 'options' | 'clear' | 'handoff') => void;
    feedback?: { message: string; error?: boolean };
}) {
    const [selected, select] = useState(0),
        [focused, focus] = useState(false),
        [cursor, move] = useState(0),
        [closed, close] = useState(false),
        [composing, compose] = useState(false);
    const list = useRef<HTMLDivElement>(null);
    const matches = focused && !closed && !composing ? matchCommands(commands.items, value, cursor) : [];
    const current = selected < matches.length ? selected : 0,
        open = matches.length > 0;
    const choose = (name: string) => {
        const action = localCommand(name);
        close(true);
        if (action) local(action);
        else change('/' + name + ' ');
    };
    useLayoutEffect(() => {
        if (!open) return;
        const menu = list.current!.parentElement!,
            box = menu.parentElement!,
            container = box.closest('.island-chat,main');
        const measure = () => {
            const top = container?.getBoundingClientRect().top ?? 0;
            menu.style.maxHeight = Math.max(90, box.getBoundingClientRect().top - top - 14) + 'px';
        };
        measure();
        const resize = new ResizeObserver(measure);
        resize.observe(box.closest('footer')!);
        if (container) resize.observe(container);
        return () => resize.disconnect();
    }, [open]);
    useLayoutEffect(() => {
        if (open) list.current?.children[current]?.scrollIntoView({ block: 'nearest' });
    }, [open, current, value]);
    return (
        <div className="command-input">
            {open && (
                <div className="slash-menu" data-testid="slash-menu" onMouseDown={e => e.preventDefault()}>
                    <div
                        className="slash-list"
                        id="slash-list"
                        role="listbox"
                        aria-label={tr('slash.commands')}
                        ref={list}
                    >
                        {matches.map((c, i) => {
                            const end = c.at + value.length - 1,
                                help = description(c);
                            return (
                                <button
                                    type="button"
                                    key={c.name}
                                    role="option"
                                    tabIndex={-1}
                                    id={'slash-choice-' + i}
                                    title={'/' + c.name + (help ? ' · ' + help : '')}
                                    aria-selected={current === i}
                                    onClick={() => choose(c.name)}
                                >
                                    <span>
                                        /{c.name.slice(0, c.at)}
                                        <strong>{c.name.slice(c.at, end)}</strong>
                                        {c.name.slice(end)}
                                    </span>
                                    <span>{help}</span>
                                </button>
                            );
                        })}
                    </div>
                    <div className="slash-guide">
                        <div className="slash-disclaimer">
                            {tr('slash.disclaimer', { agent: commands.agent })}
                        </div>
                        {commands.pending && <div>{tr('slash.pending')}</div>}
                        <div>{tr('slash.keys')}</div>
                    </div>
                </div>
            )}
            <textarea
                aria-label={tr('chat.message')}
                aria-autocomplete="list"
                aria-controls={open ? 'slash-list' : undefined}
                aria-activedescendant={open ? 'slash-choice-' + current : undefined}
                aria-describedby={feedback ? 'slash-feedback' : undefined}
                aria-invalid={feedback?.error}
                placeholder={tr('chat.enterAMessage')}
                value={value}
                onFocus={e => {
                    focus(true);
                    move(e.currentTarget.selectionStart);
                }}
                onBlur={() => {
                    focus(false);
                    flush?.();
                }}
                onCompositionStart={() => {
                    compose(true);
                    composition?.(true);
                }}
                onCompositionEnd={e => {
                    compose(false);
                    if (composition && value !== e.currentTarget.value) change(e.currentTarget.value);
                    composition?.(false);
                }}
                onSelect={e => move(e.currentTarget.selectionStart)}
                onChange={e => {
                    select(0);
                    close(false);
                    move(e.currentTarget.selectionStart);
                    change(e.currentTarget.value);
                }}
                onKeyDown={e => {
                    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (open && !e.shiftKey) {
                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            select(
                                (current + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) %
                                    matches.length,
                            );
                            return;
                        }
                        if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            close(true);
                            return;
                        }
                        if (e.key === 'Tab' || e.key === 'Enter') {
                            e.preventDefault();
                            if (!e.repeat) choose(matches[current].name);
                            return;
                        }
                    }
                    // Normal messages keep multiline Enter and Ctrl/Cmd+Enter. Shift+Enter also works in arguments.
                    if (
                        e.key === 'Enter' &&
                        (e.ctrlKey || e.metaKey || (!e.shiftKey && value.trimStart().startsWith('/')))
                    ) {
                        e.preventDefault();
                        if (!e.repeat) send();
                    }
                }}
            />
            {feedback && (
                <div
                    id="slash-feedback"
                    className="slash-feedback"
                    role={feedback.error ? 'alert' : 'status'}
                >
                    {feedback.message}
                </div>
            )}
        </div>
    );
}
