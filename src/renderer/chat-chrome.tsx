import React, { useEffect, useRef, useState } from 'react';
import { characters, outfits, helperFigure, effectiveModel, modelCharacter } from '../shared/island-art';
import { url, frames } from './islands/assets';
import type { Anim } from '../shared/pose';
import type { Snapshot, Thread } from '../shared/types';
import { threadWatch } from '../shared/watch';

export type Character = (typeof characters)[number];
export const islandCharacter = (s: Snapshot, island?: string): Character | undefined =>
    island ? outfits(s.settings.islands, s.models).find(o => o.island.id === island)?.character : undefined;
export const workerCharacter = (s: Snapshot, island?: string, model?: string) => {
    const c = islandCharacter(s, island);
    return c ? helperFigure(c, model) : undefined;
};
// A turn's figure: the island's own, unless that turn ran on another model and the figure was not picked by hand.
export const turnCharacter = (s: Snapshot, island?: string, model?: string): Character | undefined => {
    const own = islandCharacter(s, island),
        i = s.settings.islands.find(x => x.id === island);
    if (!i || !model || i.character || model === effectiveModel(i, s.models[i.id])) return own;
    return modelCharacter(model) ?? own;
};

// A head crop of the character sheet (4×4 cells of 48 px). Large avatars use 2× pixels, small ones 1×.
export function Avatar({
    character,
    anim = 'idle',
    size = 'md',
    label,
}: {
    character?: Character;
    anim?: Anim;
    size?: 'md' | 'sm';
    label?: string;
}) {
    if (!character) return <span className={'avatar avatar-' + size + ' avatar-empty'} aria-hidden="true" />;
    const cells = frames(character.meta, anim) ?? frames(character.meta, 'idle'),
        small = size === 'sm',
        scale = small ? 1 : 2,
        cx = small ? 9 : 11,
        cy = small ? 4 : 9;
    const at = (n: number) => `${-((n % 4) * 48 + cx) * scale}px ${-(Math.floor(n / 4) * 48 + cy) * scale}px`;
    const style = {
        backgroundImage: `url(${url(character.sheet)})`,
        backgroundSize: `${192 * scale}px`,
        backgroundPosition: at(cells[0]),
        '--f0': at(cells[0]),
        '--f1': at(cells[1] ?? cells[0]),
    } as React.CSSProperties;
    return (
        <span
            className={'avatar avatar-' + size + (anim !== 'idle' ? ' avatar-live' : '')}
            data-anim={anim}
            style={style}
            role={label ? 'img' : undefined}
            aria-label={label}
            aria-hidden={label ? undefined : true}
        />
    );
}

// A button that opens a small panel under itself; outside click or Escape closes it.
export function Popover({
    label,
    title,
    className = 'chip',
    testid,
    children,
    align = 'end',
}: {
    label: React.ReactNode;
    title?: string;
    className?: string;
    testid?: string;
    children: React.ReactNode;
    align?: 'start' | 'end';
}) {
    const [open, setOpen] = useState(false),
        box = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!open) return;
        const outside = (e: PointerEvent) => {
            if (!box.current?.contains(e.target as Node)) setOpen(false);
        };
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpen(false);
                box.current?.querySelector('button')?.focus();
            }
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', key);
        };
    }, [open]);
    return (
        <span className="popover-wrap" ref={box}>
            <button
                className={className}
                title={title}
                aria-expanded={open}
                data-testid={testid}
                onClick={() => setOpen(!open)}
            >
                {label}
            </button>
            {open && (
                <div className={'popover popover-' + align} role="dialog" aria-label={title}>
                    {children}
                </div>
            )}
        </span>
    );
}

export const stateTone = (state: string) =>
    ['failed', 'stuck', 'loop', 'limit'].includes(state)
        ? 'bad'
        : ['approval', 'question'].includes(state)
          ? 'wait'
          : ['running', 'thinking', 'quiet'].includes(state)
            ? 'busy'
            : 'idle';
export function StatusChip({ s, t, now }: { s: Snapshot; t: Thread; now: number }) {
    const w = threadWatch(s, t, now);
    return (
        <span
            className={'chip status-chip tone-' + stateTone(w.state)}
            data-testid="status-chip"
            title={w.label}
        >
            <i aria-hidden="true" />
            {('short' in w && w.short) || w.label}
        </span>
    );
}
