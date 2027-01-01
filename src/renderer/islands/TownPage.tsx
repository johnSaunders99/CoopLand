import { inboxNow } from '../../shared/task-result';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { festivalDefaults, lunarCalendar, type Chapter, type Festivals } from '../../shared/festivals';
import type { Snapshot } from '../../shared/types';
import type { GroupView } from '../../shared/group-chat';
import type { ItemId, RoomSlot } from '../../shared/life';
import {
    isTownSlot,
    loanTable,
    townSlots,
    type TownAPI,
    type TownEntry,
    type TownItem,
    type TownSlot,
    type TownState,
} from '../../shared/town';
import { characters } from '../../shared/island-art';
import { date, locale, num } from '../../shared/i18n/format';
import { Avatar } from '../chat-chrome';
import { Thumb } from '../life';
import { selectGroup, useSelected } from '../group-chat';
import { useT } from '../language';
import { subscribeSkins, manifest, url } from './assets';
import { characterName } from './names';
import { townWidth, townHeight, townHit, townPoint, type TownHit } from './town-map';
import { loadTownArt, drawTown, type TownArt } from './town-draw';
import { TownScene } from './town-scene';
import { RoomShelf } from './RoomShelf';
import { pageTime, residentPages } from './town-diary';
import './town.css';

type Props = {
    s: Snapshot;
    view?: GroupView;
    api: TownAPI;
    paused: boolean;
    back: () => void;
    lounge: () => void;
    shop: () => void;
    tea: () => void;
    inbox: () => void;
    openThread: (id: string) => void;
};
type Frame = ReturnType<TownScene['step']>;
type Pane = 'park' | 'room' | 'journal';
const figure = (key: string) => characters.find(c => c.key === key);
const empty: TownItem[] = [];
function holidayDates(lang: Snapshot['settings']['language']) {
    const fmt = new Intl.DateTimeFormat(locale(lang), { year: 'numeric', month: 'short', day: 'numeric' });
    const noon = (day: string) => new Date(day + 'T12:00:00');
    const range = (days: readonly string[]) => fmt.formatRange(noon(days[0]), noon(days[days.length - 1]));
    return {
        springFestival: lunarCalendar.map(row => range(row.springFestival)).join(' · '),
        midAutumn: lunarCalendar.map(row => range(row.midAutumn)).join(' · '),
    };
}
const illustrations: Partial<Record<Chapter, ItemId>> = {
    tea: 'teaTable',
    bench: 'bench',
    clouds: 'telescope',
    stars: 'telescope',
    moon: 'telescope',
    nightSky: 'telescope',
    garden: 'flowerPot',
    fireside: 'campfire',
    breathe: 'tea',
    highfive: 'tea',
    stroll: 'flower',
};

export function JournalPage({ entry, lang }: { entry: TownEntry; lang: Snapshot['settings']['language'] }) {
    const t = useT();
    const parts = entry.kind === 'tea' ? [{ ...entry, chapter: undefined }] : entry.chapters;
    return (
        <li data-testid="town-entry">
            {parts.map(({ day, characters, chapter }) => {
                const [a, b, c] = characters;
                const [first, second, third] = characters.map(k => characterName(lang, k) ?? k);
                const key = chapter ? 'town.tale.' + chapter + (c ? 'Trio' : b ? '' : 'Solo') : 'town.story';
                const prop = chapter ? illustrations[chapter] : 'teaTable';
                const icon =
                    entry.kind === 'festival' ? 'lantern-on' : chapter === 'pier' ? 'bucket' : 'pot-bloom';
                return (
                    <div key={day} className="town-chapter">
                        <time dateTime={day}>
                            {date(lang, Date.parse(day + 'T12:00:00'), {
                                year: 'numeric',
                                month: 'long',
                                day: 'numeric',
                            })}
                        </time>
                        <div className="town-vignette" aria-hidden="true">
                            <Avatar character={figure(a)} />
                            {prop ? (
                                <Thumb id={prop} />
                            ) : (
                                <img
                                    alt=""
                                    src={url(manifest.daily[icon].image)}
                                    width={manifest.daily[icon].size[0] * 2}
                                />
                            )}
                            {b && <Avatar character={figure(b)} />}
                            {c && <Avatar character={figure(c)} />}
                        </div>
                        <p>{t(key, { first, second: second ?? '', third: third ?? '' })}</p>
                    </div>
                );
            })}
        </li>
    );
}

export function DiaryList({
    entries,
    members,
    group,
    lang,
}: {
    entries: TownEntry[];
    members: Frame['members'];
    group?: string;
    lang: Snapshot['settings']['language'];
}) {
    const t = useT();
    const [selected, choose] = useState('');
    const [limit, show] = useState(12);
    const member = members.find(m => m.id === selected)?.id;
    const { pages, friend } = useMemo(() => {
        const result =
            member && group
                ? residentPages(entries, group, member)
                : { pages: entries.slice(), friend: undefined };
        result.pages.sort((a, b) => pageTime(b) - pageTime(a));
        return result;
    }, [entries, member, group]);
    const companion =
        friend && (members.find(m => m.id === friend[0])?.name ?? characterName(lang, friend[1].skin));
    return (
        <>
            {!!members.length && (
                <label className="town-select">
                    {t('town.personal')}
                    <select
                        value={member ?? ''}
                        data-testid="town-diary-member"
                        onChange={e => {
                            choose(e.target.value);
                            show(12);
                        }}
                    >
                        <option value="">{t('town.allPages')}</option>
                        {members.map(m => (
                            <option key={m.id} value={m.id}>
                                {m.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {companion && friend && (
                <p className="town-friend">
                    {t('town.companion', { name: companion, n: num(lang, friend[1].visits) })}
                </p>
            )}
            <small>{t('town.localDiary')}</small>
            {!pages.length ? (
                <p className="town-note">{t('town.noPages')}</p>
            ) : (
                <ol className="town-pages">
                    {pages.slice(0, limit).map(entry => (
                        <JournalPage key={entry.id} entry={entry} lang={lang} />
                    ))}
                </ol>
            )}
            {pages.length > limit && <button onClick={() => show(n => n + 12)}>{t('town.older')}</button>}
        </>
    );
}

export function TownPage({ s, view, api, paused, back, lounge, shop, tea, inbox, openThread }: Props) {
    const t = useT(),
        lang = s.settings.language;
    const selected = useSelected(),
        group = view?.groups.find(g => g.id === selected) ?? view?.groups.at(-1);
    const [data, setData] = useState<TownState>(),
        [art, setArt] = useState<TownArt>();
    const [pane, setPane] = useState<Pane>('park'),
        [slot, setSlot] = useState<TownSlot>('park-2');
    const [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        [failed, setFailed] = useState(false);
    const [members, setMembers] = useState<Frame['members']>([]);
    const page = useRef<HTMLElement>(null),
        world = useRef<HTMLDivElement>(null),
        canvas = useRef<HTMLCanvasElement>(null),
        frame = useRef<Frame>(),
        [scene] = useState(() => new TownScene());
    const [media] = useState(() => matchMedia('(prefers-reduced-motion: reduce)'));
    const mailCount = inboxNow(s).filter(i => i.kind !== 'delivery').length;
    const saving = useRef(false),
        roster = useRef(''),
        latest = useRef({ s, group, view, data, slot, pane, mailCount, paused });
    const festivals = { ...festivalDefaults, ...data?.festivals };
    const holiday = useMemo(() => holidayDates(lang), [lang]);
    const [caption, setCaption] = useState<{ chapter?: string; host?: string; names: string[] }>({
        names: [],
    });
    const [fresh, setFresh] = useState(false);
    // Keep the park and work controls beside a long diary only if they
    // actually fit. A large roster or short window must still scroll freely.
    useEffect(() => {
        const area = page.current,
            map = world.current;
        if (!area || !map) return;
        const size = new ResizeObserver(() => {
            map.toggleAttribute('data-fits', map.offsetHeight + 24 <= area.clientHeight);
        });
        size.observe(area);
        size.observe(map);
        return () => size.disconnect();
    }, []);
    useEffect(() => {
        let live = true;
        api.read().then(
            next => {
                if (live) setData(next);
            },
            () => {
                if (live) setError('town.readError');
            },
        );
        loadTownArt().then(
            a => {
                if (live) setArt(a);
            },
            () => {
                if (live) setFailed(true);
            },
        );
        return () => {
            live = false;
        };
    }, [api]);

    // Map hits are shortcuts. The four destinations and every member also have keyboard controls.
    const items = data?.items ?? empty,
        placed = items.find(i => i.slot === slot);
    const choose = (where: TownSlot) => {
        setSlot(where);
        setPane('park');
    };
    const journal = () => {
        setFresh(false);
        setPane('journal');
    };
    const open = (hit?: TownHit) => {
        if (!hit) return;
        switch (hit.kind) {
            case 'post':
                return inbox();
            case 'cafe':
                return tea();
            case 'shop':
                return shop();
            case 'park':
                return setPane('park');
            case 'slot':
                return choose(hit.slot);
            case 'resident': {
                const m = frame.current?.members.find(x => x.id === hit.id);
                if (m?.thread) openThread(m.thread);
                else if (m) lounge();
            }
        }
    };
    const hit = (e: React.MouseEvent<HTMLCanvasElement>) =>
        townHit(
            townPoint(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY),
            frame.current?.residents ?? [],
            mailCount,
        );
    const place = async (item: Pick<TownItem, 'id'>, target: TownSlot | RoomSlot | null) => {
        if (saving.current) return;
        saving.current = true;
        setBusy(true);
        setError('');
        try {
            const next = await api.place(item.id, target);
            setData(next);
            if (isTownSlot(target)) choose(target);
        } catch {
            setError('town.placeError');
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    const toggle = async (key: keyof Festivals) => {
        if (!data || !api.festivals || saving.current) return;
        saving.current = true;
        setBusy(true);
        setError('');
        const settings = { ...festivals, [key]: !festivals[key] };
        setData({ ...data, festivals: settings });
        try {
            setData(await api.festivals(settings));
        } catch {
            setData(data);
            setError('town.fest.error');
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    // Work updates must reach the canvas even when animations are reduced. A hidden tab suspends
    // the meeting clock; never turn time spent away from the island into a diary entry.
    const paint = useRef<() => void>();
    useLayoutEffect(() => {
        latest.current = { s, group, view, data, slot, pane, mailCount, paused };
    }, [s, group, view, data, slot, pane, mailCount, paused]);
    // A fresh index (including a replacement approval) must reclaim a seat
    // immediately. Streamed text alone should not drive the animation clock.
    useLayoutEffect(() => {
        paint.current?.();
    }, [
        s.state,
        s.inbox,
        s.work,
        s.busyThreads,
        s.verifyingThreads,
        s.quota,
        s.settings,
        s.models,
        group,
        view,
        data,
        slot,
        pane,
        paused,
    ]);
    useEffect(() => {
        if (!art || !canvas.current || !data) return;
        const ctx = canvas.current.getContext('2d');
        let live = true,
            inView = true,
            timer: ReturnType<typeof setTimeout> | undefined;
        const tick = () => {
            clearTimeout(timer);
            const { s, view, group, data, slot, pane, mailCount, paused } = latest.current;
            if (!live || !data) return;
            const now = Date.now(),
                foreground = !paused && document.visibilityState === 'visible',
                reduce = media.matches;
            const next = scene.step({
                s,
                view,
                group,
                items: data.items,
                journal: data.journal,
                festivals: api.festivals ? (data.festivals ?? festivalDefaults) : undefined,
                now,
                visible: foreground && inView,
                reduce,
            });
            frame.current = next;
            if (!foreground) return;
            const activity = next.story?.kind;
            const chapter = next.returning
                ? 'returnVisit'
                : activity === 'encounter' || activity === 'afterWork'
                  ? activity
                  : next.festival?.chapter;
            const name = (id: string) => next.members.find(m => m.id === id)?.name ?? '';
            const names = chapter && next.story ? next.story.members.map(name) : [];
            const host = next.host && name(next.host);
            const key = JSON.stringify([next.members, chapter, names, host]);
            if (roster.current !== key) {
                roster.current = key;
                setMembers(next.members);
                setCaption({ chapter, names, host });
            }
            if (!inView) return;
            if (ctx)
                drawTown(ctx, art, {
                    now,
                    reduce,
                    residents: next.residents,
                    festival: next.festival,
                    placements: data.items,
                    mailCount,
                    selected: pane === 'park' ? slot : undefined,
                });
            const event = next.event;
            if (event && (!ctx || saving.current)) scene.retry(event);
            if (ctx && event && !saving.current) {
                saving.current = true;
                api.remember(event)
                    .then(
                        next => {
                            if (!live) return;
                            setData(next);
                            setFresh(latest.current.pane !== 'journal');
                        },
                        () => {
                            scene.retry(event);
                            if (live) setError('town.writeError');
                        },
                    )
                    .finally(() => {
                        saving.current = false;
                    });
            }
            timer = setTimeout(tick, reduce ? 500 : 80);
        };
        const unsubscribe = subscribeSkins(tick);
        paint.current = tick;
        // Reading older pages can scroll the entire park out of view without
        // hiding the window. Keep the roster current, but don't finish unseen scenes.
        const observer = new IntersectionObserver(entries => {
            const shown = !!entries.at(-1)?.isIntersecting;
            if (!live || inView === shown) return;
            inView = shown;
            tick();
        });
        observer.observe(canvas.current);
        document.addEventListener('visibilitychange', tick);
        window.addEventListener('focus', tick);
        media.addEventListener('change', tick);
        tick();
        return () => {
            live = false;
            clearTimeout(timer);
            unsubscribe();
            observer.disconnect();
            paint.current = undefined;
            document.removeEventListener('visibilitychange', tick);
            window.removeEventListener('focus', tick);
            media.removeEventListener('change', tick);
        };
    }, [art, !!data, api, scene, media]);

    const slotName = (p: TownSlot) => t('town.' + p);
    const order = placed ? [placed, ...items.filter(i => i !== placed)] : items;
    const teaReady = items.some(item => item.item === 'teaTable' && item.slot);
    return (
        <section ref={page} className="town-page" data-testid="town" aria-label={t('town.title')}>
            <div className="town-heading">
                <button className="subtle" onClick={back}>
                    ← {t('room.back')}
                </button>
                <h1>{t('town.title')}</h1>
                <div className="town-switch">
                    {!!view?.groups.length && (
                        <label>
                            {t('group.groups')}
                            <select
                                value={group?.id ?? ''}
                                onChange={e => selectGroup(e.target.value)}
                                data-testid="town-group"
                            >
                                {view.groups.map(g => (
                                    <option value={g.id} key={g.id}>
                                        {g.title}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    <button data-testid="town-lounge" onClick={lounge}>
                        {t('town.lounge')}
                    </button>
                </div>
            </div>
            <div className="town-layout">
                <div ref={world} className="town-world">
                    <div className="town-water">
                        <canvas
                            ref={canvas}
                            width={townWidth}
                            height={townHeight}
                            aria-hidden="true"
                            data-testid="town-map"
                            data-ready={!!art && !!data}
                            onClick={e => open(hit(e))}
                            onMouseMove={e => {
                                e.currentTarget.style.cursor = hit(e) ? 'pointer' : 'default';
                            }}
                        />
                        {(!art || !data) && (
                            <p role="status">
                                {t(failed ? 'arch.assetError' : error || 'checkpoint.loading')}
                            </p>
                        )}
                    </div>
                    <div className="town-places">
                        <button data-testid="town-shop" onClick={shop}>
                            {t('town.shop')}
                        </button>
                        <button onClick={() => setPane('park')} aria-pressed={pane === 'park'}>
                            {t('town.park')}
                        </button>
                        <button data-testid="town-post" onClick={inbox}>
                            {t('town.post')}
                            {mailCount > 0 && <b> {mailCount}</b>}
                        </button>
                        <button data-testid="town-tea" className="primary" onClick={tea}>
                            {t('town.cafe')}
                        </button>
                    </div>
                    <div className="town-people">
                        {members.map(m => (
                            <button
                                key={m.id}
                                className={m.thread ? 'working' : ''}
                                onClick={() => open({ kind: 'resident', id: m.id })}
                            >
                                <Avatar character={figure(m.skin)} size="sm" />
                                <span>
                                    {m.name}
                                    {m.label && <small>{m.label}</small>}
                                </span>
                            </button>
                        ))}
                        {!!art && !members.length && <button onClick={lounge}>{t('town.join')}</button>}
                    </div>
                    {caption.chapter ? (
                        <p className="town-caption">
                            {(caption.chapter === 'reply' || caption.chapter === 'returnVisit') &&
                            caption.names.length ? (
                                t(
                                    caption.chapter === 'returnVisit'
                                        ? 'town.fest.returnVisit'
                                        : caption.names.length > 1
                                          ? 'town.fest.readingPair'
                                          : 'town.fest.reading',
                                    {
                                        first: caption.names[0],
                                        second: caption.names[1] ?? '',
                                    },
                                )
                            ) : (
                                <>
                                    {t('town.fest.' + caption.chapter)}{' '}
                                    <strong>{caption.names.join(' · ')}</strong>
                                </>
                            )}
                        </p>
                    ) : (
                        caption.host && (
                            <p className="town-caption">{t('town.fest.host', { first: caption.host })}</p>
                        )
                    )}
                </div>
                <div className="town-book">
                    <div className="town-tabs">
                        <button aria-pressed={pane === 'park'} onClick={() => setPane('park')}>
                            {t('town.arrange')}
                        </button>
                        <button
                            data-testid="town-room"
                            aria-pressed={pane === 'room'}
                            onClick={() => setPane('room')}
                        >
                            {t('room.skin')}
                        </button>
                        <button
                            data-testid="town-journal"
                            aria-pressed={pane === 'journal'}
                            onClick={journal}
                        >
                            {t('town.journal')}
                            {fresh && <span> ●</span>}
                        </button>
                    </div>
                    {error && <p role="alert">{t(error)}</p>}
                    {data &&
                        (pane === 'room' ? (
                            <RoomShelf s={s} items={data.rooms ?? []} busy={busy} place={place} shop={shop} />
                        ) : pane === 'park' ? (
                            <>
                                <p className="town-note">{t('town.hint')}</p>
                                <div className="town-slots">
                                    {townSlots.map(p => {
                                        const i = items.find(x => x.slot === p);
                                        return (
                                            <button
                                                key={p}
                                                aria-pressed={p === slot}
                                                onClick={() => choose(p)}
                                                data-testid={'town-' + p}
                                            >
                                                {i ? (
                                                    <Thumb id={i.item} />
                                                ) : (
                                                    <span className="life-thumb-box">+</span>
                                                )}
                                                {slotName(p)}
                                                <small>
                                                    {i ? t('life.item.' + i.item) : t('town.empty')}
                                                </small>
                                            </button>
                                        );
                                    })}
                                </div>
                                <ul className="town-shelf">
                                    {order.map(i => {
                                        const loan = i.id === loanTable,
                                            here = i.slot === slot || !!i.room;
                                        const origin = loan
                                            ? t('town.loan')
                                            : (s.settings.islands.find(x => x.id === i.island)?.name ??
                                              t('life.removedIsland'));
                                        return (
                                            <li key={i.id}>
                                                <Thumb id={i.item} />
                                                <span>
                                                    <strong>{t('life.item.' + i.item)}</strong>
                                                    <small>
                                                        {origin}
                                                        {i.slot && ' · ' + slotName(i.slot)}
                                                        {i.room && ' · ' + t('room.skin')}
                                                    </small>
                                                </span>
                                                <button
                                                    data-testid={loan ? 'town-loan' : 'town-item-' + i.id}
                                                    disabled={busy || (!here && !!placed)}
                                                    className={!placed && loan && !i.slot ? 'primary' : ''}
                                                    onClick={() => place(i, here ? null : slot)}
                                                >
                                                    {t(
                                                        here
                                                            ? loan
                                                                ? 'town.return'
                                                                : 'town.takeBack'
                                                            : i.slot
                                                              ? 'town.move'
                                                              : loan
                                                                ? 'town.borrow'
                                                                : 'town.place',
                                                    )}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                                <p className="town-note">
                                    {t(
                                        teaReady
                                            ? members.length < 2
                                                ? 'town.pair'
                                                : 'town.quiet'
                                            : 'town.start',
                                    )}
                                </p>
                                <button onClick={shop}>{t('town.shop')} →</button>
                            </>
                        ) : (
                            <>
                                {api.festivals && (
                                    <div className="town-festivals">
                                        {(Object.keys(festivalDefaults) as (keyof Festivals)[]).map(k => (
                                            <label key={k}>
                                                <input
                                                    type="checkbox"
                                                    data-testid={'town-fest-' + k}
                                                    disabled={busy || (k !== 'enabled' && !festivals.enabled)}
                                                    checked={festivals[k]}
                                                    onChange={() => toggle(k)}
                                                />
                                                <span>
                                                    {t('town.fest.' + k)}
                                                    {(k === 'springFestival' || k === 'midAutumn') && (
                                                        <small>{holiday[k]}</small>
                                                    )}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                )}
                                <DiaryList
                                    key={group?.id}
                                    entries={data.journal}
                                    members={members}
                                    group={group?.id}
                                    lang={lang}
                                />
                            </>
                        ))}
                </div>
            </div>
        </section>
    );
}
