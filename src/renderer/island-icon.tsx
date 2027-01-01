import React, { useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { islandPreset } from '../shared/modes';
import type { Island, Snapshot } from '../shared/types';
import { Avatar, islandCharacter } from './chat-chrome';

type Source = Pick<Snapshot, 'settings' | 'models'>;

function ProviderMark({ island }: { island: Island }) {
    const preset = islandPreset(island);
    // Prefer the actual integration over the transport: DSH and the Claude-compatible
    // DeepSeek endpoint share an emblem, not the generic ACP or Claude mark.
    switch (preset) {
        case 'claude':
            return <span className="mark-claude">✳</span>;
        case 'codex':
            return (
                <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                >
                    <rect x="2" y="4" width="20" height="16" rx="5" />
                    <path d="m7 9 3 3-3 3m6 0h4" />
                </svg>
            );
        case 'antigravity':
            return (
                <svg viewBox="0 0 24 24" fill="none" strokeWidth="3.4" strokeLinecap="round">
                    <path d="M3 18Q6 17 9 9" stroke="#4285f4" />
                    <path d="M9 9Q12 2 15 9" stroke="#ea5042" />
                    <path d="M15 9L17 14" stroke="#9064eb" />
                    <path d="M17 14Q19 18 21 18" stroke="#31ab73" />
                </svg>
            );
        case 'gemini':
            return (
                <svg viewBox="0 0 24 24" fill="#6685f5">
                    <path d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0" />
                </svg>
            );
        case 'opencode':
            return (
                <svg viewBox="0 0 24 24" fill="currentColor">
                    <path fillRule="evenodd" d="M3 2H21V22H3ZM8 7V17H16V7Z" />
                    <path opacity=".38" d="M8 10H16V17H8Z" />
                </svg>
            );
        case 'kiro':
            return (
                <svg viewBox="0 0 24 24" fill="#9064eb">
                    <path
                        fillRule="evenodd"
                        d="M3 21V11a9 9 0 0 1 18 0v10l-5-3-4 3-4-3ZM8 9v5h2V9Zm6 0v5h2V9Z"
                    />
                </svg>
            );
        case 'kimi-api':
        case 'kimi-code':
            return (
                <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M4 3h4v8l7-7h5L12 12l8 9h-5l-7-8v8H4Z" />
                    <circle cx="19" cy="11" r="2.5" fill="#4482f6" />
                </svg>
            );
        case 'qwen':
            return (
                <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#876bff"
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                >
                    <path d="M12 2 21 17H3ZM12 22 3 7H21Z" />
                </svg>
            );
        case 'deepseek':
        case 'dsh':
            return (
                <svg viewBox="0 0 24 24" fill="#4482f6">
                    <path
                        fillRule="evenodd"
                        d="M2 12C2 6 8 5 12 9L17 13Q19 12 19 10Q15 9 16 5Q19 5 20 7Q22 5 24 6Q24 9 21 10C20 21 8 23 3 15Q6 16 9 14Q5 15 2 12ZM8 10a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 8 10Z"
                    />
                </svg>
            );
        case 'grok':
            return (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <circle cx="12" cy="12" r="8" />
                    <path d="M2 22 22 2" />
                </svg>
            );
        default:
            return (
                <span>
                    {Array.from(
                        preset.startsWith('custom-') ? island.name.trim() : preset,
                    )[0]?.toUpperCase() || '?'}
                </span>
            );
    }
}

export function IslandIcon({ s, island }: { s: Source; island?: Island }) {
    if (!island) return null;
    const icon = island.sidebarIcon;
    return (
        <b className="island-icon" aria-hidden="true">
            {icon === 'resident' ? (
                <Avatar size="sm" character={islandCharacter(s, island.id)} />
            ) : icon ? (
                <img alt="" src={icon} />
            ) : (
                <ProviderMark island={island} />
            )}
        </b>
    );
}

async function thumbnail(file: File) {
    if (file.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw Error();
    const bitmap = await createImageBitmap(file);
    try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 48;
        const ctx = canvas.getContext('2d')!,
            scale = 48 / Math.max(bitmap.width, bitmap.height),
            width = bitmap.width * scale,
            height = bitmap.height * scale;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, (48 - width) / 2, (48 - height) / 2, width, height);
        return canvas.toDataURL('image/png');
    } finally {
        bitmap.close();
    }
}

export function IconField({
    s,
    island,
    change,
}: {
    s: Source;
    island: Island;
    change: (value?: string) => void;
}) {
    const input = useRef<HTMLInputElement>(null),
        [failed, fail] = useState(false),
        [busy, setBusy] = useState(false),
        custom = !!island.sidebarIcon && island.sidebarIcon !== 'resident';
    return (
        <div className="island-icon-field" role="group" aria-label={tr('settings.sidebarIcon')}>
            <span>{tr('settings.sidebarIcon')}</span>
            <div className="island-icon-options">
                {([undefined, 'resident'] as const).map(value => (
                    <button
                        type="button"
                        key={value || 'auto'}
                        disabled={busy}
                        aria-pressed={island.sidebarIcon === value}
                        data-testid={'sidebar-icon-' + (value || 'auto')}
                        onClick={() => {
                            fail(false);
                            change(value);
                        }}
                    >
                        <IslandIcon s={s} island={{ ...island, sidebarIcon: value }} />
                        {tr(value ? 'settings.iconResident' : 'settings.iconAuto')}
                    </button>
                ))}
                <button
                    type="button"
                    disabled={busy}
                    aria-pressed={custom}
                    onClick={() => input.current?.click()}
                >
                    {custom && <IslandIcon s={s} island={island} />}
                    {tr('settings.iconImage')}
                </button>
                <input
                    hidden
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    ref={input}
                    data-testid="sidebar-icon-file"
                    onChange={async e => {
                        const file = e.currentTarget.files?.[0];
                        e.currentTarget.value = '';
                        if (!file) return;
                        setBusy(true);
                        fail(false);
                        try {
                            change(await thumbnail(file));
                        } catch {
                            fail(true);
                        } finally {
                            setBusy(false);
                        }
                    }}
                />
            </div>
            {failed && <small role="alert">{tr('settings.iconError')}</small>}
        </div>
    );
}
