import React, { useEffect, useMemo, useState } from 'react';
import type { Snapshot } from '../shared/types';
import { history } from '../shared/history';
import {
    achievementIds,
    achievements,
    balance,
    decorPiece,
    earnings,
    hearts,
    item,
    lifeCharacters,
    ownedDecor,
    reached,
    shop,
    spent,
    total,
    week,
    type GiftId,
    type ItemId,
    type LifeData,
} from '../shared/life';
import { characters } from '../shared/island-art';
import { date, num } from '../shared/i18n/format';
import { characterName } from './islands/names';
import { frames, manifest, url } from './islands/assets';
import { useT } from './language';
import './life.css';

// Small, static pixel icons for gifts. They have no atlas cells or world placements.
const gifts: Record<GiftId, React.ReactNode> = {
    tea: (
        <>
            <path fill="#92b7b9" d="M7 1h2v3H7zM5 4h2v3H5zm7-2h2v3h-2zM10 5h2v2h-2z" />
            <path
                fill="#324959"
                d="M2 8h13v1h3v5h-2v1h-2v2H4v-2H2zm13 3v2h1v-2zM1 17h16v1H1z"
                fillRule="evenodd"
            />
            <path fill="#76caba" d="M3 9h11v5h-2v2H5v-2H3z" />
            <path fill="#fff" d="M3 9h11v2H3zm1 3h2v2H4z" />
            <path fill="#73883c" d="M5 9h7v1H5z" />
        </>
    ),
    riceBall: (
        <>
            <path fill="#38465d" d="M8 3h4v1h2v2h2v3h1v2h1v5h-2v2H4v-1H2v-6h1V9h1V6h2V4h2z" />
            <path fill="#d4dfed" d="M8 4h4v1h1v2h2v2h1v3h1v3h-2v2H5v-1H3v-4h1V9h1V7h2V5h1z" />
            <path fill="#fff" d="M8 4h4v1h1v2h1v2h1v3h-2v2H5v1H3v-3h1V9h1V7h2V5h1z" />
            <path fill="#254857" d="M7 11h6v7H7z" />
            <path fill="#487869" d="M8 12h2v4H8z" />
            <path fill="#df6a62" d="M8 6h2v2H8zM5 10h2v1H5z" />
        </>
    ),
    carrot: (
        <>
            <path fill="#326545" d="M11 7V3h-1V1h3v2h1v2h1V2h3v4h-2v1h3v2h-7z" />
            <path fill="#8bb954" d="M12 3h1v3h-1zm4 0h1v2h-1zm-1 4h3v1h-3z" />
            <path fill="#90403a" d="M8 6h5v1h1v1h1v5h-2v1h-2v1H9v1H7v1H5v1H2v-3h1v-2h1v-2h1V9h2V7h1z" />
            <path fill="#ed7036" d="M8 7h4v1h1v1h1v3h-2v1h-2v1H8v1H6v1H3v-1h1v-2h1v-2h1v-1h2z" />
            <path fill="#ffb296" d="M9 8h2v1H9zM7 10h2v1H7zM5 13h2v1H5z" />
        </>
    ),
    flower: (
        <>
            <path fill="#307456" d="M9 9h2v5h2v-2h4v3h-2v1h-4v3H9v-4H5v-1H3v-3h4v1h2z" />
            <path fill="#93c55c" d="M4 12h3v1H4zm9 2h3v1h-3z" />
            <path fill="#a83e60" d="M8 1h4v2h3v1h1v4h-2v3h-3V9H9v2H6V8H4V4h1V3h3z" />
            <path fill="#fb7896" d="M9 2h2v2h4v3h-2v3h-2V8H9v2H7V7H5V4h4z" />
            <path fill="#ffe5ea" d="M6 4h2v1H6zm3 1h3v2H9z" />
        </>
    ),
};
export function Thumb({ id }: { id: ItemId }) {
    const info = item(id);
    if (!info) return null;
    if (info.kind === 'gift')
        return (
            <span className="life-thumb-box" aria-hidden="true">
                <svg
                    className="life-thumb"
                    width="40"
                    height="40"
                    viewBox="0 0 20 20"
                    shapeRendering="crispEdges"
                >
                    {gifts[info.id]}
                </svg>
            </span>
        );
    const d = manifest.daily[decorPiece[info.id]],
        src = d && url(d.image);
    return src ? (
        <span className="life-thumb-box">
            <img className="life-thumb" src={src} alt="" width={d.size[0] * 2} height={d.size[1] * 2} />
        </span>
    ) : null;
}

// F2 生活: a page of its own, apart from the stats. Coins come from history on the spot (zero tokens); life.json
// (through window.coop.life) holds only purchases, affinity, placements and announcements.
export const LifePage = React.memo(function LifePage({
    s,
    day,
    openTown,
    shopOnly,
}: {
    s: Snapshot;
    day: number;
    openTown?: () => void;
    shopOnly?: boolean;
}) {
    const t = useT(),
        lang = s.settings.language,
        n = (x: number) => num(lang, x);
    const [data, setData] = useState<LifeData>(),
        [status, say] = useState(''),
        [busy, setBusy] = useState(false);
    const [giftTo, setGiftTo] = useState(''),
        [placeOn, setPlaceOn] = useState('');
    const fail = (e: unknown) =>
        say(String(e).replace(/^Error: Error invoking remote method '[^']+': (?:\w*Error: )?/, ''));
    // As on the stats page: index pushes replace arrays, so key the history on what affects it.
    const membership = useMemo(
        () =>
            JSON.stringify([
                s.state.threads.map(r => [
                    r.id,
                    r.project,
                    r.island,
                    r.task,
                    r.assignment,
                    r.role,
                    !!r.relayFrom,
                ]),
                s.settings.islands.map(i => [i.id, i.provider]),
            ]),
        [s.state.threads, s.settings.islands],
    );
    const rows = useMemo(() => history(s), [s.logs, s.removedUsage, membership, lang]);
    const xs = useMemo(() => earnings(s, rows), [rows, s.state.tasks, s.logs, membership]);
    const computed = useMemo(() => achievements(s, rows, xs), [rows, xs, s.state.tasks, membership]);
    // Read again when an achievement is newly reached, so main records its announcement.
    const reachedKey = computed.map(a => a.id).join();
    useEffect(() => {
        let live = true;
        window.coop.life.read().then(d => {
            if (live) setData(d);
        }, fail);
        return () => {
            live = false;
        };
    }, [reachedKey]);
    const people = useMemo(
        () => lifeCharacters(s.settings.islands, s.models),
        [s.settings.islands, s.models],
    );
    const cast = people.filter((p, i) => people.findIndex(q => q.character === p.character) === i);
    const earned = total(xs),
        left = data ? balance(earned, spent(data)) : undefined,
        wk = useMemo(() => week(xs, Date.now()), [xs, day]);
    const who = (name: string) => characterName(lang, name) ?? name;
    const islandName = (id: string) =>
        s.settings.islands.find(i => i.id === id)?.name ?? t('life.removedIsland');
    const earner = (id: string) => {
        const p = people.find(x => x.island === id);
        return p ? who(p.character) + ' · ' + p.name : t('life.removedIsland');
    };
    const dayText = (at: number) => date(lang, at, { year: 'numeric', month: 'short', day: 'numeric' }),
        stamp = (at: number) =>
            date(lang, at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const got = reached(computed, data ?? { announcements: [] });
    const gift = cast.some(p => p.character === giftTo) ? giftTo : (cast[0]?.character ?? ''),
        isle = s.settings.islands.some(i => i.id === placeOn) ? placeOn : (s.settings.islands[0]?.id ?? '');
    const placements = useMemo(() => (data ? ownedDecor(data) : (s.placements ?? [])), [data, s.placements]);
    const homes = useMemo(
        () => new Map(s.placements?.map(p => [p.item + ':' + p.island, p])),
        [s.placements],
    );
    const location = (item: ItemId, island: string) => {
        const at = homes.get(item + ':' + island);
        return at?.room
            ? t('room.skin') + ' · ' + t('town.' + at.room)
            : !at && s.placements
              ? t('town.park')
              : undefined;
    };
    const buy = (item: ItemId, target: string, done: string) => {
        setBusy(true);
        say('');
        window.coop.life
            .buy(item, target)
            .then(d => {
                setData(d);
                say(done);
            }, fail)
            .finally(() => setBusy(false));
    };
    const short = (price: number) => left == null || left < price;
    return (
        <section
            className={'taskpage stats-page life-page' + (shopOnly ? ' town-store' : '')}
            data-testid="life-page"
        >
            <div className="stats-heading">
                <h1>{t(shopOnly ? 'town.shop' : 'life.title')}</h1>
                {openTown && (
                    <button data-testid="open-town" onClick={openTown}>
                        {t('town.title')}
                    </button>
                )}
            </div>
            <section className="panel life-top">
                <div className="life-coins">
                    <small>{t('life.coins')}</small>
                    <b data-testid="life-balance">{left == null ? '—' : n(Math.max(0, left))}</b>
                    {data && <small>{t('life.totals', { earned: n(earned), spent: n(spent(data)) })}</small>}
                </div>
                {shopOnly && openTown && (
                    <button className="town-rental" onClick={openTown}>
                        <Thumb id="teaTable" />
                        <span>
                            {t('life.item.teaTable')} · {t('town.loan')}
                            <small>{t('town.arrange')} →</small>
                        </span>
                    </button>
                )}
                <div className="life-week">
                    <h2>{t('life.week')}</h2>
                    {wk.reasons.length ? (
                        <table>
                            <tbody>
                                {wk.reasons.map(r => (
                                    <tr key={r.reason}>
                                        <th scope="row">{t('life.reason.' + r.reason)}</th>
                                        <td>×{n(r.n)}</td>
                                        <td>+{n(r.coins)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <p>{t('life.weekEmpty')}</p>
                    )}
                    {wk.islands.length > 0 && (
                        <p className="life-earners">
                            <small>{t('life.byWho')}</small>{' '}
                            {wk.islands.map(x => (
                                <span key={x.island}>
                                    {earner(x.island)} +{n(x.coins)}
                                </span>
                            ))}
                        </p>
                    )}
                </div>
                <small className="life-rules">
                    {t('life.rules')} {t('life.note')}
                </small>
            </section>
            <section className="panel">
                <h2>{t('life.achievements')}</h2>
                <ul className="life-achievements">
                    {achievementIds.map(id => {
                        const a = got.get(id);
                        return (
                            <li key={id} data-reached={!!a || undefined}>
                                <b>{t('life.ach.' + id)}</b>
                                <small>{t('life.ach.' + id + '.hint')}</small>
                                <small>
                                    {a ? t('life.reachedOn', { date: dayText(a.at) }) : t('life.notYet')}
                                </small>
                            </li>
                        );
                    })}
                </ul>
            </section>
            <section className="panel life-shop">
                {!shopOnly && <h2>{t('life.shop')}</h2>}
                <div className="life-shelf">
                    <h3>{t('life.gifts')}</h3>
                    <label>
                        {t('life.giftTo')}
                        <select value={gift} onChange={e => setGiftTo(e.target.value)}>
                            {cast.map(p => (
                                <option key={p.character} value={p.character}>
                                    {who(p.character)} · {p.name}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className="life-items life-gifts">
                    {shop
                        .filter(i => i.kind === 'gift')
                        .map(i => (
                            <button
                                key={i.id}
                                data-item={i.id}
                                disabled={busy || !gift || short(i.price)}
                                title={
                                    short(i.price)
                                        ? t('life.notEnough')
                                        : t('life.affinityGain', { n: n(i.affinity) })
                                }
                                onClick={() =>
                                    buy(
                                        i.id,
                                        gift,
                                        t('life.gave', { item: t('life.item.' + i.id), name: who(gift) }),
                                    )
                                }
                            >
                                <Thumb id={i.id} />
                                <span>{t('life.item.' + i.id)}</span>
                                <small>{t('life.price', { n: n(i.price) })}</small>
                                <small>{t('life.affinityGain', { n: n(i.affinity) })}</small>
                            </button>
                        ))}
                </div>
                <div className="life-shelf">
                    <h3>{t('life.decor')}</h3>
                    <label>
                        {t('life.placeOn')}
                        <select value={isle} onChange={e => setPlaceOn(e.target.value)}>
                            {s.settings.islands.map(i => (
                                <option key={i.id} value={i.id}>
                                    {i.name}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className="life-items">
                    {shop
                        .filter(i => i.kind === 'decor')
                        .map(i => {
                            const here = placements.some(p => p.item === i.id && p.island === isle);
                            const placedAt = location(i.id, isle) ?? t('life.placedHere');
                            return (
                                <button
                                    key={i.id}
                                    data-item={i.id}
                                    data-owned={here || undefined}
                                    disabled={busy || !isle || here || short(i.price)}
                                    title={here ? placedAt : short(i.price) ? t('life.notEnough') : undefined}
                                    onClick={() =>
                                        buy(
                                            i.id,
                                            isle,
                                            t('life.placed', {
                                                item: t('life.item.' + i.id),
                                                island: islandName(isle),
                                            }),
                                        )
                                    }
                                >
                                    <Thumb id={i.id} />
                                    <span>{t('life.item.' + i.id)}</span>
                                    <small>{here ? placedAt : t('life.price', { n: n(i.price) })}</small>
                                </button>
                            );
                        })}
                </div>
                {placements.length > 0 && (
                    <small>
                        {t('life.placements')}
                        {t('punct.colon')}
                        {placements
                            .map(p => {
                                const place = location(p.item, p.island);
                                return (
                                    t('life.item.' + p.item) +
                                    ' · ' +
                                    islandName(p.island) +
                                    (place ? ' → ' + place : '')
                                );
                            })
                            .join(t('punct.list'))}
                    </small>
                )}
                {status && <small role="status">{status}</small>}
            </section>
            <section className="panel">
                <h2>{t('life.affinity')}</h2>
                <ul className="life-affinity">
                    {cast.map(p => {
                        const pts = data?.affinity[p.character] ?? 0,
                            h = hearts(pts),
                            c = characters.find(x => x.key === p.character),
                            frame = c ? frames(c.meta, 'idle')[0] : 0;
                        return (
                            <li key={p.character}>
                                {c && (
                                    <span
                                        className="arch-portrait"
                                        aria-hidden="true"
                                        style={{
                                            backgroundImage: 'url(' + url(c.sheet) + ')',
                                            backgroundPosition:
                                                -48 * (frame % 4) +
                                                'px ' +
                                                -48 * Math.floor(frame / 4) +
                                                'px',
                                        }}
                                    />
                                )}
                                <span>
                                    <b>{who(p.character)}</b>
                                    <small>{p.name}</small>
                                </span>
                                <span
                                    className="life-hearts"
                                    role="img"
                                    aria-label={t('life.affinityValue', { n: n(pts) })}
                                    title={t('life.affinityValue', { n: n(pts) })}
                                >
                                    {'♥'.repeat(h)}
                                    <i>{'♥'.repeat(5 - h)}</i>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            </section>
            <section className="panel">
                <h2>{t('life.announcements')}</h2>
                {data?.announcements.length ? (
                    <ul className="life-feed">
                        {[...data.announcements]
                            .reverse()
                            .slice(0, 30)
                            .map(a => (
                                <li key={a.id}>
                                    <time>{stamp(a.at)}</time>{' '}
                                    {a.kind === 'gift'
                                        ? t('life.announce.gift', {
                                              name: who(a.character),
                                              item: t('life.item.' + a.item),
                                          })
                                        : t('life.announce.achievement', {
                                              name: t('life.ach.' + a.achievement),
                                          })}
                                    {a.kind === 'achievement' && a.island && (
                                        <small> · {earner(a.island)}</small>
                                    )}
                                </li>
                            ))}
                    </ul>
                ) : (
                    <p>{t('life.announcementsEmpty')}</p>
                )}
                <small>{t('life.announcementsNote')}</small>
            </section>
        </section>
    );
});
