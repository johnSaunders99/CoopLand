import { Tip } from './tip';
import { Icon, StatusBadge, toneOfThread } from './status-badge';
import React, { useEffect, useRef, useState } from 'react';
import { characters, outfits, helperFigure, effectiveModel, turnFigure } from '../shared/island-art';
import { url, frames, manifest } from './islands/assets';
import type { Anim } from '../shared/pose';
import type { Snapshot } from '../shared/types';
import type { threadWatch } from '../shared/watch';

export type Character = (typeof characters)[number];
export const islandCharacter = (
    s: Pick<Snapshot, 'settings' | 'models'>,
    island?: string,
): Character | undefined =>
    island ? outfits(s.settings.islands, s.models).find(o => o.island.id === island)?.character : undefined;
export const workerCharacter = (s: Snapshot, island?: string, model?: string) => {
    const c = islandCharacter(s, island);
    return c ? helperFigure(c, model) : undefined;
};
// A turn's figure: the island's own, unless that turn ran on another model and the figure was not picked by hand.
export const turnCharacter = (s: Snapshot, island?: string, model?: string): Character | undefined => {
    const own = islandCharacter(s, island),
        i = s.settings.islands.find(x => x.id === island);
    if (!i || (!i.residents && model === effectiveModel(i, s.models[i.id]))) return own;
    return turnFigure(i, model, s.models[i.id]) ?? own;
};

// Keep the reviewed eye windows for all four groups. A missing entry uses V2 standing height.
const faceCenters: Partial<Record<string, number[]>> = manifest.faceCenters;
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
        [eyeX, eyeY] = faceCenters[character.key] ?? [21, character.figureHeight <= 39 ? 28 : 23],
        half = small ? 16 : 12,
        // Leave room for hair in the 32px crop. Keep both frames on the same crop as the head dips.
        dip = anim === 'sleep' ? 5 : anim === 'type' ? 2 : 0,
        cx = Math.max(0, eyeX + (small ? 2 : 0) - half),
        cy = Math.max(0, eyeY + dip - (small ? 3 : 0) - half);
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

export function activityIcon(w: { state: string; code?: string }) {
    const thinking = w.state === 'thinking' || (w.state === 'running' && w.code === 'activity.thinking');
    const tool =
        w.state === 'running' &&
        [
            'activity.runningTests',
            'activity.running',
            'activity.editing',
            'activity.reading',
            'activity.searching',
            'activity.lookingUpInformation',
        ].includes(w.code ?? '');
    return thinking ? 'thought' : tool ? 'tools' : undefined;
}
export function StatusChip({ watch: w }: { watch: ReturnType<typeof threadWatch> }) {
    const icon = activityIcon(w);
    if (icon)
        return (
            <Tip text={w.label}>
                <span
                    tabIndex={0}
                    role="img"
                    aria-label={w.label}
                    data-testid="status-chip"
                    className="flow-icon activity-chip"
                >
                    <Icon name={icon} />
                </span>
            </Tip>
        );
    return (
        <StatusBadge
            {...toneOfThread(w)}
            spin={w.state === 'running' || w.state === 'thinking'}
            className="status-chip"
            data-testid="status-chip"
            title={w.label}
            label={('short' in w && w.short) || w.label}
        />
    );
}
