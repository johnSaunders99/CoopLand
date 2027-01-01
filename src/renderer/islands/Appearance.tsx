import React from 'react';
import ReactMarkdown from 'react-markdown';
import {
    autoCharacter,
    characters,
    effectiveModel,
    isDsh,
    residentFamily,
    terrains,
    outfits,
    roomFor,
    rooms,
    staleCharacter,
    type Character,
} from '../../shared/island-art';
import { isAgy } from '../../shared/agents';
import { t, type Lang } from '../../shared/i18n';
import {
    editResidents,
    familyModel,
    pendingLooks,
    residentRoster,
    validRoute,
    type ResidentEdit,
} from '../../shared/residents';
import type { Settings, Island, ModelList } from '../../shared/types';
import { frames, url } from './assets';
import { characterName } from './names';
import { modelLabel } from '../../shared/model-name';
import credits from '../assets/island/CREDITS.md?raw';

const castName = (lang: Lang, c: Character) => characterName(lang, c.key) ?? c.key;

function looksByGroup(lang: Lang, choices: Character[], disabled?: (c: Character) => boolean) {
    return ['core', 'classic', 'wardrobe', 'world'].map(group => {
        const options = choices.filter(c => c.group === group);
        if (!options.length) return null;
        return (
            <optgroup key={group} label={t(lang, 'arch.cast.' + group)}>
                {options.map(c => (
                    <option key={c.key} value={c.key} disabled={disabled?.(c)}>
                        {castName(lang, c)}
                    </option>
                ))}
            </optgroup>
        );
    });
}

function exactLabel(id: string, rows: ModelList) {
    const label = modelLabel(id, rows);
    return label.includes(id) ? label : label + ' (' + id + ')';
}
function unknownModel(lang: Lang, id: string, rows: ModelList) {
    return t(lang, 'arch.unknownModel', { model: exactLabel(id, rows) });
}
// An unpinned group that added the island (not an explicit member) can
// still use a family alias instead of today's CLI default.
function islandSeat(i: Island, rows: ModelList, key: string) {
    if (!i.model && !i.residents && isAgy(i) && residentFamily(i).some(c => c.key === key))
        return familyModel(key, rows, false);
}

function ResidentEditor({
    i,
    rows,
    stand,
    lang,
    edit,
}: {
    i: Island;
    rows: ModelList;
    stand: string;
    lang: Lang;
    edit: (patch: Partial<Island>) => void;
}) {
    const group = React.useId();
    const [pending, pick] = React.useState('');
    const [look, pickLook] = React.useState<{ model: string; key: string }>();
    const [pairings, pair] = React.useState(new Map<string, string>());
    const list = residentRoster(i, rows, stand);
    if (!list.length) return null;
    const current = effectiveModel(i, rows);
    const available = [
        ...new Map(rows.filter(row => validRoute(row.model)).map(row => [row.model, row])).values(),
    ];
    const taken = new Set(list.map(r => r.model));
    const free = available.filter(row => row.model !== current && !taken.has(row.model));
    const unpaired = pendingLooks(i, rows, list);
    // The old island-only speaker can differ from the CLI default, and a
    // hand-picked guest can share the owner's route. A first saved roster
    // cannot encode those aliases. Never treat a look prompt as consent to
    // convert them: describe the impact before exposing the roster controls.
    const showEditor = (content: React.ReactElement) => {
        if (i.residents || (!isAgy(i) && !isDsh(i))) return content;
        const before = islandSeat(i, rows, stand);
        const guest = isDsh(i)
            ? stand !== 'deepseek' && stand !== 'deepseek_pro'
            : !residentFamily(i).some(c => c.key === stand);
        let warning: string | undefined;
        if (before && before !== current)
            warning = t(lang, 'arch.legacyOwner', {
                before: exactLabel(before, rows),
                after: current ? exactLabel(current, rows) : t(lang, 'chat.defaultModel'),
            });
        else if (guest && i.character && !list.some(r => r.role === i.character && r.model !== undefined))
            warning = t(lang, 'arch.legacyGuest', {
                name: castName(
                    lang,
                    characters.find(c => c.key === i.character)!,
                ),
            });
        if (!warning) return content;
        return (
            <section className="arch-residents wide" data-testid="legacy-roster">
                <small role="note">{warning}</small>
                <details key={warning}>
                    <summary>{t(lang, 'arch.editResidents')}</summary>
                    {content}
                </details>
            </section>
        );
    };
    // Inferred family portraits with no route are still free for a manual
    // pairing. In particular an unrecognized worker can choose its own family.
    const unused = characters.filter(c => !list.some(r => r.character === c.key && r.model !== undefined));
    const change = (action: ResidentEdit) => edit(editResidents(i, rows, action, stand));
    const looks = (excluding?: string[]) => (
        <>
            <option disabled value="">
                {t(lang, 'arch.pickCharacter')}
            </option>
            {looksByGroup(
                lang,
                unused.filter(c => !excluding?.includes(c.key)),
            )}
        </>
    );
    if (unpaired.length) {
        // An old group role and a worker can need different pictures. Stage
        // the choices together so a refresh cannot commit half a roster.
        const same = unpaired.length === pairings.size && unpaired.every(model => pairings.has(model));
        const choices = unpaired.map(model => ({
            model,
            character: same ? (unused.find(c => c.key === pairings.get(model))?.key ?? '') : '',
        }));
        const controls = choices.map(({ model, character }, n) => {
            const worker = model === i.workerModel;
            return (
                <label className="wide" key={model}>
                    {t(lang, worker ? 'arch.worker' : 'group.title')} · {t(lang, 'arch.character')}
                    <select
                        value={character}
                        data-testid={
                            worker
                                ? 'resident-worker-character'
                                : 'resident-legacy-character' + (n ? '-' + n : '')
                        }
                        aria-describedby={group + '-' + n + ' ' + group}
                        onChange={e => {
                            const next = choices.map(c =>
                                c.model === model ? { model, character: e.target.value } : c,
                            );
                            if (next.every(c => c.character)) {
                                change({ kind: 'pair', choices: next });
                                pair(new Map());
                            } else pair(new Map(next.map(c => [c.model, c.character])));
                        }}
                    >
                        {looks(choices.filter(c => c.model !== model).map(c => c.character))}
                    </select>
                    <small id={group + '-' + n} role="status" style={{ overflowWrap: 'anywhere' }}>
                        {autoCharacter(i, model, rows)
                            ? exactLabel(model, rows) + ' · ' + t(lang, 'arch.pickCharacter')
                            : unknownModel(lang, model, rows)}
                    </small>
                </label>
            );
        });
        return showEditor(
            <section className="arch-residents wide" data-testid="pending-looks">
                <strong>{t(lang, 'arch.residents')}</strong>
                <small id={group}>{t(lang, 'arch.pendingLooks')}</small>
                {controls}
            </section>,
        );
    }
    // A catalog refresh must not silently substitute an API route for an account selection.
    const adding = pending
        ? free.find(row => row.model === pending)?.model
        : free.length === 1
          ? free[0].model
          : undefined;
    const preferred = adding ? autoCharacter(i, adding, rows) : undefined;
    const chooseLook = !!adding && (!preferred || !unused.includes(preferred));
    const chosen = look && look.model === adding ? unused.find(c => c.key === look.key)?.key : undefined;
    const labels = new Map(available.map(row => [row.model, modelLabel(row.model, [row])]));
    const counts = new Map<string, number>();
    for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
    const options = (choices: ModelList) =>
        choices.map(({ model }) => {
            const label = labels.get(model)!;
            return (
                <option key={model} value={model} title={model}>
                    {counts.get(label)! > 1 ? label + ' · ' + model : label}
                </option>
            );
        });
    return showEditor(
        <section
            className="arch-residents wide"
            data-testid="appearance-residents"
            aria-label={t(lang, 'arch.residents')}
        >
            <strong>{t(lang, 'arch.residents')}</strong>
            <small>{t(lang, 'arch.residentsHint')}</small>
            {list.map(({ role, model, character }, n) => {
                const c = characters.find(c => c.key === character)!;
                const frame = frames(c.meta, 'idle')[0];
                const name = castName(lang, c);
                const owner = n === 0,
                    worker = i.workerModel ? i.workerModel === model : owner;
                const exact = model || (owner ? current : '');
                const listed = !!exact && labels.has(exact);
                return (
                    <div
                        className="resident-row"
                        key={role}
                        data-testid={'appearance-resident-' + character}
                        role="group"
                        aria-label={name}
                    >
                        <span
                            className="arch-portrait"
                            aria-hidden="true"
                            style={{
                                backgroundImage: 'url(' + url(c.sheet) + ')',
                                backgroundPosition:
                                    -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                            }}
                        />
                        <label>
                            {t(lang, 'arch.character')}
                            <select
                                value={character}
                                data-testid={'resident-character-' + role}
                                onChange={e => change({ kind: 'character', role, character: e.target.value })}
                            >
                                {looksByGroup(
                                    lang,
                                    characters,
                                    fig => fig.key !== character && list.some(r => r.character === fig.key),
                                )}
                            </select>
                        </label>
                        <label>
                            {t(lang, 'chat.model')}
                            <select
                                value={model ?? ''}
                                title={exact}
                                data-testid={'resident-model-' + role}
                                onChange={e => change({ kind: 'model', role, model: e.target.value })}
                            >
                                {!model && (
                                    <option disabled value="">
                                        {owner
                                            ? current
                                                ? t(lang, 'collab.knownDefault', {
                                                      value: modelLabel(current, rows),
                                                  })
                                                : t(lang, 'chat.defaultModel')
                                            : t(lang, 'arch.unassigned')}
                                    </option>
                                )}
                                {model && !listed && <option value={model}>{model}</option>}
                                {options(
                                    available.filter(
                                        row =>
                                            row.model === model ||
                                            (row.model !== current && !taken.has(row.model)),
                                    ),
                                )}
                            </select>
                        </label>
                        <div className="resident-actions">
                            <label className="resident-choice">
                                <input
                                    type="radio"
                                    name={group + '-owner'}
                                    checked={owner}
                                    aria-label={t(lang, 'arch.owner') + ' · ' + name}
                                    disabled={!owner && !listed}
                                    data-testid={'resident-owner-' + role}
                                    onChange={() => !owner && change({ kind: 'owner', role })}
                                />{' '}
                                {t(lang, 'arch.owner')}
                            </label>
                            <label className="resident-choice">
                                <input
                                    type="radio"
                                    name={group + '-worker'}
                                    checked={worker}
                                    aria-label={t(lang, 'arch.worker') + ' · ' + name}
                                    disabled={!owner && !listed}
                                    data-testid={'resident-worker-' + role}
                                    title={
                                        worker && !i.workerModel ? t(lang, 'models.workerInherit') : undefined
                                    }
                                    onChange={() =>
                                        !worker &&
                                        change({ kind: 'worker', model: owner ? undefined : model })
                                    }
                                />{' '}
                                {t(lang, 'arch.worker')}
                            </label>
                            {!owner && (
                                <button
                                    type="button"
                                    aria-label={t(lang, 'group.removeMember', { name })}
                                    data-testid={'resident-remove-' + role}
                                    onClick={() => change({ kind: 'remove', role })}
                                >
                                    {t(lang, 'extra.remove')}
                                </button>
                            )}
                        </div>
                        {exact && !listed && !!rows.length && (
                            <small role="status">{t(lang, 'group.modelUnavailable', { name })}</small>
                        )}
                        {exact && !(owner && i.character) && !autoCharacter(i, exact, rows) && (
                            <small role="status">{unknownModel(lang, exact, rows)}</small>
                        )}
                    </div>
                );
            })}
            <div className="resident-add">
                <label htmlFor={group}>{t(lang, 'arch.addModel')}</label>
                <select
                    value={adding ?? ''}
                    title={adding}
                    disabled={!free.length}
                    id={group}
                    data-testid="resident-add-model"
                    onChange={e => {
                        pick(e.target.value);
                        pickLook(undefined);
                    }}
                >
                    {!adding && (
                        <option disabled value="">
                            {t(lang, free.length ? 'arch.unassigned' : 'arch.noMoreModels')}
                        </option>
                    )}
                    {options(free)}
                </select>
                {adding && chooseLook && (
                    <select
                        aria-label={t(lang, 'arch.character')}
                        aria-describedby={preferred ? undefined : group + '-unknown'}
                        data-testid="resident-add-character"
                        disabled={!unused.length}
                        value={chosen ?? ''}
                        onChange={e => pickLook({ model: adding, key: e.target.value })}
                    >
                        {looks()}
                    </select>
                )}
                <button
                    type="button"
                    data-testid="resident-add"
                    disabled={!adding || !unused.length || (chooseLook && !chosen)}
                    onClick={() => {
                        if (adding) {
                            change({
                                kind: 'add',
                                model: adding,
                                character: chooseLook ? chosen : undefined,
                            });
                            pick('');
                            pickLook(undefined);
                        }
                    }}
                >
                    {t(lang, 'arch.addResident')}
                </button>
            </div>
            {adding && !preferred && (
                <small id={group + '-unknown'} role="status">
                    {unknownModel(lang, adding, rows)}
                </small>
            )}
        </section>,
    );
}
export function Appearance({
    s,
    i,
    edit,
    models,
}: {
    s: Settings;
    i: Island;
    edit: (p: Partial<Island>) => void;
    models?: Record<string, ModelList>;
}) {
    const lang = s.language,
        { character, terrain } = outfits(s.islands, models).find(o => o.island.id === i.id)!,
        stale = staleCharacter(i, models?.[i.id]),
        rows = models?.[i.id] ?? [];
    const current = effectiveModel(i, rows);
    const unmatched = current && !i.character && !i.residents && !autoCharacter(i, current, rows);
    const hint = React.useId();
    const [proposal, propose] = React.useState<{ key: string; before: string; after: string }>();
    const before = islandSeat(i, rows, character.key) ?? current;
    const routeFor = (key: string) => {
        const look = key || outfits([{ ...i, character: '' }], models)[0].character.key;
        return islandSeat(i, rows, look) ?? current;
    };
    const apply = (key: string) => {
        propose(undefined);
        edit({ character: key });
    };
    const choose = (key: string) => {
        const after = routeFor(key);
        if (before !== after) propose({ key, before, after });
        else apply(key);
    };
    // A catalog refresh invalidates confirmation of the old route pair.
    const change =
        proposal && proposal.before === before && proposal.after === routeFor(proposal.key)
            ? proposal
            : undefined;
    const room = roomFor(i, terrain.key);
    const frame = frames(character.meta, 'idle')[0];
    return (
        <>
            <div className="arch-picker">
                <label>
                    {t(lang, 'arch.islandLook')}
                    <select
                        data-testid="appearance-character"
                        aria-describedby={unmatched ? hint : undefined}
                        value={i.character ?? ''}
                        onChange={e => choose(e.target.value)}
                    >
                        <option value="">
                            {t(lang, unmatched ? 'arch.pickCharacter' : 'arch.lookAuto')}
                        </option>
                        {looksByGroup(lang, characters)}
                    </select>
                    {!unmatched && <small>{t(lang, 'arch.lookHint')}</small>}
                </label>
                {!unmatched && (
                    <span
                        role="img"
                        aria-label={castName(lang, character)}
                        className="arch-portrait"
                        style={{
                            backgroundImage: 'url(' + url(character.sheet) + ')',
                            backgroundPosition:
                                -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                        }}
                    />
                )}
            </div>
            {change && (
                <p
                    className="arch-stale"
                    role="alert"
                    data-testid="appearance-seat-change"
                    style={{ overflowWrap: 'anywhere' }}
                >
                    {t(lang, 'arch.legacyLook', {
                        look: change.key
                            ? castName(
                                  lang,
                                  characters.find(c => c.key === change.key)!,
                              )
                            : t(lang, 'arch.lookAuto'),
                        before: before ? exactLabel(before, rows) : t(lang, 'chat.defaultModel'),
                        after: change.after ? exactLabel(change.after, rows) : t(lang, 'chat.defaultModel'),
                    })}
                    <button type="button" autoFocus onClick={() => propose(undefined)}>
                        {t(lang, 'tray.cancel')}
                    </button>
                    <button
                        type="button"
                        data-testid="appearance-accept-change"
                        onClick={() => apply(change.key)}
                    >
                        {t(lang, 'arch.applyLook')}
                    </button>
                </p>
            )}
            {unmatched ? (
                <p
                    id={hint}
                    className="arch-stale"
                    role="status"
                    data-testid="appearance-unknown-model"
                    style={{ overflowWrap: 'anywhere' }}
                >
                    {unknownModel(lang, current, rows)}
                </p>
            ) : (
                <p className="arch-stale" role="note" data-testid="appearance-stand-hint">
                    {t(lang, 'arch.defaultStandHint')}
                </p>
            )}
            <ResidentEditor i={i} rows={rows} stand={character.key} edit={edit} lang={lang} />
            {stale && !change && (
                <p className="arch-stale" role="note" data-testid="appearance-stale">
                    {t(lang, 'arch.staleCharacter', {
                        model: castName(lang, stale),
                        current: castName(lang, character),
                    })}{' '}
                    <button type="button" data-testid="appearance-auto" onClick={() => choose('')}>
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
export function ArtCredits({ lang }: { lang: Lang }) {
    return (
        <details className="arch-credits">
            <summary>{t(lang, 'arch.credits')}</summary>
            <ReactMarkdown
                components={{
                    a: ({ href, children }) => (
                        <a href={href} target="_blank" rel="noreferrer">
                            {children}
                        </a>
                    ),
                }}
            >
                {credits}
            </ReactMarkdown>
        </details>
    );
}
