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
    lifeCharacters,
    reached,
    shop,
    spent,
    total,
    week,
    type DecorId,
    type ItemId,
    type LifeData,
} from '../shared/life';
import { characters } from '../shared/island-art';
import { date, num } from '../shared/i18n/format';
import { characterName } from './islands/names';
import { frames, manifest, url } from './islands/assets';
// The decor buttons show the same Codex chat prop art that stands on the island, at twice its size.
const daily = (manifest as unknown as { daily?: Record<string, { image: string; size: [number, number] }> })
    .daily;
function Thumb({ id }: { id: DecorId }) {
    const d = daily?.[decorPiece[id]],
        src = d && url(d.image);
    return src ? (
        <span className="life-thumb-box">
            <img className="life-thumb" src={src} alt="" width={d.size[0] * 2} height={d.size[1] * 2} />
        </span>
    ) : null;
}
import { useT } from './language';
import './life.css';

// F2 生活: a page of its own, apart from the stats. Coins come from history on the spot (zero tokens); life.json
// (through window.coop.life) holds only purchases, affinity, placements and announcements.
export const LifePage = React.memo(function LifePage({ s, day }: { s: Snapshot; day: number }) {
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
    const placements = data?.placements ?? s.placements ?? [];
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
        <section className="taskpage stats-page life-page" data-testid="life-page">
            <div className="stats-heading">
                <h1>{t('life.title')}</h1>
            </div>
            <section className="panel life-top">
                <div className="life-coins">
                    <small>{t('life.coins')}</small>
                    <b data-testid="life-balance">{left == null ? '—' : n(Math.max(0, left))}</b>
                    {data && <small>{t('life.totals', { earned: n(earned), spent: n(spent(data)) })}</small>}
                </div>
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
                <h2>{t('life.shop')}</h2>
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
                <div className="life-items">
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
                                        : t('life.affinityGain', { n: 'affinity' in i ? i.affinity : 0 })
                                }
                                onClick={() =>
                                    buy(
                                        i.id,
                                        gift,
                                        t('life.gave', { item: t('life.item.' + i.id), name: who(gift) }),
                                    )
                                }
                            >
                                <span>{t('life.item.' + i.id)}</span>
                                <small>{t('life.price', { n: n(i.price) })}</small>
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
                            return (
                                <button
                                    key={i.id}
                                    data-item={i.id}
                                    disabled={busy || !isle || here || short(i.price)}
                                    title={
                                        here
                                            ? t('life.placedHere')
                                            : short(i.price)
                                              ? t('life.notEnough')
                                              : undefined
                                    }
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
                                    <Thumb id={i.id as DecorId} />
                                    <span>{t('life.item.' + i.id)}</span>
                                    <small>
                                        {here ? t('life.placedHere') : t('life.price', { n: n(i.price) })}
                                    </small>
                                </button>
                            );
                        })}
                </div>
                {placements.length > 0 && (
                    <small>
                        {t('life.placements')}
                        {t('punct.colon')}
                        {placements
                            .map(p => t('life.item.' + p.item) + ' · ' + islandName(p.island))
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
