import React from 'react';
import {
    characters,
    terrains,
    outfits,
    roomFor,
    rooms,
    staleCharacter,
    type ModelLists,
} from '../../shared/island-art';
import { t, type Lang } from '../../shared/i18n';
import type { Settings, Island } from '../../shared/types';
import { frames, url } from './assets';
import { characterName } from './names';
import credits from '../assets/island/CREDITS.md?raw';
export function Appearance({
    s,
    i,
    edit,
    models,
}: {
    s: Settings;
    i: Island;
    edit: (p: Partial<Island>) => void;
    models?: ModelLists;
}) {
    const lang = s.language,
        { character, terrain } = outfits(s.islands, models).find(o => o.island.id === i.id)!,
        stale = staleCharacter(i, models?.[i.id]);
    const room = roomFor(i, terrain.key);
    const frame = frames(character.meta, 'idle')[0];
    return (
        <>
            <div className="arch-picker">
                <label>
                    {t(lang, 'arch.character')}
                    <select
                        data-testid="appearance-character"
                        value={i.character ?? ''}
                        onChange={e => edit({ character: e.target.value })}
                    >
                        <option value="">{t(lang, 'inbox.automatic')}</option>
                        {characters.map(c => (
                            <option key={c.key} value={c.key}>
                                {characterName(lang, c.key)}
                            </option>
                        ))}
                    </select>
                </label>
                <span
                    role="img"
                    aria-label={characterName(lang, character.key)}
                    className="arch-portrait"
                    style={{
                        backgroundImage: 'url(' + url(character.sheet) + ')',
                        backgroundPosition: -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                    }}
                />
            </div>
            {stale && (
                <p className="arch-stale" role="note" data-testid="appearance-stale">
                    {t(lang, 'arch.staleCharacter', {
                        model: characterName(lang, stale.key) ?? stale.key,
                        current: characterName(lang, character.key) ?? character.key,
                    })}{' '}
                    <button data-testid="appearance-auto" onClick={() => edit({ character: '' })}>
                        {t(lang, 'arch.useAutomatic')}
                    </button>
                </p>
            )}
            <div className="arch-picker">
                <label>
                    {t(lang, 'arch.theme')}
                    <select
                        data-testid="appearance-theme"
                        value={i.theme ?? ''}
                        onChange={e => edit({ theme: e.target.value })}
                    >
                        <option value="">{t(lang, 'inbox.automatic')}</option>
                        {terrains.map(q => (
                            <option key={q.key} value={q.key}>
                                {t(lang, 'arch.' + q.key)}
                            </option>
                        ))}
                    </select>
                </label>
                <img src={url(terrain.image)} alt={t(lang, 'arch.' + terrain.key)} />
            </div>
            <div className="arch-picker">
                <label>
                    {t(lang, 'room.skin')}
                    <select
                        data-testid="appearance-room"
                        value={i.room ?? ''}
                        onChange={e => edit({ room: e.target.value })}
                    >
                        <option value="">{t(lang, 'inbox.automatic')}</option>
                        {rooms
                            .filter(r => r.key !== 'shared')
                            .map(r => (
                                <option key={r.key} value={r.key}>
                                    {t(lang, 'room.' + r.key)}
                                </option>
                            ))}
                    </select>
                </label>
                <img src={url(room.image)} alt={t(lang, 'room.' + room.key)} />
            </div>
        </>
    );
}
const source = credits.match(/\[([^\]]+)\]\((https:\/\/[^)]+)\)/)!;
export function ArtCredits({ lang }: { lang: Lang }) {
    return (
        <details className="arch-credits">
            <summary>{t(lang, 'arch.credits')}</summary>
            {credits
                .split(/\r?\n/)
                .filter(v => v.startsWith('> '))
                .map(v => (
                    <p key={v}>{v.slice(2)}</p>
                ))}
            <a href={source[2]} target="_blank" rel="noreferrer">
                {source[1]}
            </a>
            <pre>{credits.split('```')[1].trim()}</pre>
        </details>
    );
}
