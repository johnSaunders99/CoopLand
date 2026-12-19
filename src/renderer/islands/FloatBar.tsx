import { Count, inboxTone, PoseIcon, StatusBadge, StatusDot, toneOfPose } from '../status-badge';
import { usage } from '../work';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { htmlLanguage, setLanguage, t, tn, text } from '../../shared/i18n';
import type { FloatTarget, Question, Snapshot, Update } from '../../shared/types';
import { cardOpensBelow, compactStrip, floatCard, strip } from '../../shared/float';
import { ApprovalContent, RequestForm, requestData } from '../inbox';
import { Avatar } from '../chat-chrome';
import { apply } from '../snapshot';
import { flushSync } from 'react-dom';
import { floatLayout } from './layout';
import { loadAtlas, type Atlas } from './assets';
import { draw, type Motions } from './draw';
import { idleFlourishes, projectScene, shorten, type IdleTimes } from './model';
import { characterName } from './names';
import './float.css';

const COMPACT_KEY = 'float:compact';
function readInitialCompact(): boolean {
    try {
        const stored = localStorage.getItem(COMPACT_KEY);
        if (stored === '1') return true;
        if (stored === '0') return false;
    } catch {
        /* private mode */
    }
    return typeof window !== 'undefined' && window.innerHeight > 0 && window.innerHeight < strip.rowHeight;
}

// Subscribe before reading. A hide invalidates in-flight reads; hidden windows receive no deltas.
export function FloatBar() {
    const [s, set] = useState<Snapshot>(),
        [error, fail] = useState(''),
        [compact, setCompactState] = useState<boolean>(readInitialCompact);
    const surface = useRef<HTMLDivElement>(null),
        frames = useRef(0),
        first = useRef(new Map<string, number>());
    const setCompact = React.useCallback((next: boolean) => {
        setCompactState(next);
        try {
            localStorage.setItem(COMPACT_KEY, next ? '1' : '0');
        } catch {
            /* private mode */
        }
        document.title = next ? 'CoopLand Float [compact]' : 'CoopLand Float [full]';
    }, []);
    useEffect(() => {
        document.title = compact ? 'CoopLand Float [compact]' : 'CoopLand Float [full]';
    }, [compact]);
    useLayoutEffect(() => {
        let shown = false,
            active = false,
            generation = 0,
            queue: Update[] | undefined;
        const reconcile = () => {
            const visible = shown && !document.hidden;
            if (active === visible) return;
            active = visible;
            const n = ++generation;
            if (!active) {
                queue = undefined;
                // Unmount Row now, including its draw loop and next idle/scene deadline.
                flushSync(() => {
                    set(undefined);
                    fail('');
                });
                return;
            }
            queue = [];
            void window.coop
                .snapshot()
                .then(fresh => {
                    if (n !== generation) return;
                    set(queue!.reduce((s, u) => apply(s, u, true), fresh));
                    queue = undefined;
                })
                .catch(e => {
                    if (n === generation) {
                        queue = undefined;
                        fail(String(e));
                    }
                });
        };
        const off = window.coop.watch(u => {
            if ('float' in u) {
                shown = u.float === 'shown';
                reconcile();
                return;
            }
            if (!active || document.hidden || 'clock' in u || 'navigate' in u) return;
            if (queue) queue.push(u);
            else set(prev => prev && apply(prev, u, true));
        });
        document.addEventListener('visibilitychange', reconcile);
        return () => {
            generation++;
            off();
            document.removeEventListener('visibilitychange', reconcile);
        };
    }, []);
    if (s) {
        setLanguage(s.settings.language);
        document.documentElement.lang = htmlLanguage(s.settings.language);
        document.documentElement.dataset.theme = s.settings.appearance?.theme ?? 'light';
        for (const i of s.settings.islands)
            if (!first.current.has(i.id)) first.current.set(i.id, s.islandFirstSeen?.[i.id] ?? Date.now());
    }
    const countFrame = React.useCallback(() => {
        surface.current!.dataset.frames = String(++frames.current);
    }, []);
    const card = s ? floatCard(s.inbox) : undefined;
    const areaTop =
        typeof window !== 'undefined' &&
        typeof (window.screen as { availTop?: number })?.availTop === 'number'
            ? (window.screen as { availTop?: number }).availTop!
            : 0;
    const cardBelow = !!(s && card && cardOpensBelow(s.settings.float.y, areaTop, strip.cardRoom));
    const rowH = compact ? compactStrip.rowHeight : strip.rowHeight;
    return (
        <div
            ref={surface}
            className={'float-surface' + (compact ? ' is-compact' : '')}
            data-frames="0"
            data-compact={compact ? 'true' : 'false'}
            data-card-side={cardBelow ? 'below' : 'above'}
            style={
                {
                    '--row-height': rowH + 'px',
                    '--grip': (compact ? compactStrip.grip : strip.grip) + 'px',
                    '--mail': (compact ? compactStrip.mail : strip.mail) + 'px',
                } as React.CSSProperties
            }
        >
            {s && (
                <Row
                    s={s}
                    first={first.current}
                    countFrame={countFrame}
                    compact={compact}
                    toggleCompact={() => setCompact(!compact)}
                />
            )}
            {error && (
                <div className="float-error" role="alert">
                    {error}
                </div>
            )}
        </div>
    );
}

function Row({
    s,
    first,
    countFrame,
    compact,
    toggleCompact,
}: {
    s: Snapshot;
    first: Map<string, number>;
    countFrame: () => void;
    compact: boolean;
    toggleCompact: () => void;
}) {
    const lang = s.settings.language,
        pan = useRef<HTMLDivElement>(null),
        canvas = useRef<HTMLCanvasElement>(null);
    const [atlas, loaded] = useState<Atlas>(),
        [error, fail] = useState(''),
        [hover, setHover] = useState('');
    const [view, measure] = useState({ width: 0, dpr: 1 }),
        [scroll, scrolled] = useState(0);
    const [reduce, reduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    const [revision, wake] = useState(0),
        idle = useRef<IdleTimes>(new Map()),
        motions = useRef<Motions>(new Map());
    const opened = useRef(Date.now()),
        card = floatCard(s.inbox),
        item = card?.item;
    const scene = useMemo(() => {
        const now = Date.now(),
            v = projectScene(s, now, opened.current, first);
        return reduce || compact ? v : idleFlourishes(v, idle.current, now);
    }, [s, reduce, compact, first, revision]);
    useEffect(() => {
        if (!Number.isFinite(scene.next)) return;
        const timer = setTimeout(() => wake(n => n + 1), Math.max(1, scene.next - Date.now()));
        return () => clearTimeout(timer);
    }, [scene.next, revision]);
    const map = useMemo(() => floatLayout(scene.actors), [scene]);
    const live = useRef(map);
    live.current = map;
    const cardIsland = s.state.threads.find(th => th.id === item?.thread)?.island;
    const anchor = map.spots.find(spot => spot.id === cardIsland);
    const anchorIndex = scene.actors.findIndex(a => a.island.id === cardIsland);

    useLayoutEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const resize = () => {
            const el = pan.current;
            const w = el
                ? el.clientWidth
                : Math.max(
                      0,
                      window.innerWidth - compactStrip.grip - compactStrip.toggle - compactStrip.mail,
                  );
            measure(v =>
                v.width === w && v.dpr === devicePixelRatio ? v : { width: w, dpr: devicePixelRatio },
            );
        };
        const motion = () => reduced(media.matches);
        const ro = new ResizeObserver(resize);
        if (pan.current) ro.observe(pan.current);
        resize();
        media.addEventListener('change', motion);
        window.addEventListener('resize', resize);
        return () => {
            ro.disconnect();
            media.removeEventListener('change', motion);
            window.removeEventListener('resize', resize);
        };
    }, [compact]);
    useLayoutEffect(() => {
        const el = pan.current;
        if (!el || !anchor || compact) return;
        if (anchor.x < el.scrollLeft) el.scrollLeft = anchor.x;
        else if (anchor.x + strip.pitch > el.scrollLeft + el.clientWidth)
            el.scrollLeft = anchor.x + strip.pitch - el.clientWidth;
        scrolled(el.scrollLeft);
    }, [item?.id, anchor?.x, view.width, compact]);
    useEffect(() => {
        if (compact) return;
        let keep = true;
        loadAtlas()
            .then(a => {
                if (keep) loaded(a);
            })
            .catch(() => {
                if (keep) fail(t(lang, 'arch.assetError'));
            });
        return () => {
            keep = false;
        };
    }, [compact]);
    const ready = !compact && !!atlas && view.width > 0;
    useLayoutEffect(() => {
        if (compact) {
            if (!document.hidden) countFrame();
            return;
        }
        if (!ready) return;
        const el = canvas.current!,
            ctx = el.getContext('2d', { alpha: true, willReadFrequently: true });
        if (!ctx) return;
        const size = { width: view.width, height: strip.rowHeight },
            v = pan.current!;
        el.width = Math.round(size.width * view.dpr);
        el.height = Math.round(size.height * view.dpr);
        let timer = 0;
        const paint = () => {
            if (document.hidden) return;
            draw(
                ctx,
                atlas!,
                live.current,
                size,
                1,
                view.dpr,
                { x: v.scrollLeft, y: 0 },
                performance.now(),
                !reduce,
                motions.current,
                [],
                Date.now(),
                { sky: false },
            );
            countFrame();
            if (!reduce) timer = window.setTimeout(paint, 50);
        };
        paint();
        return () => clearTimeout(timer);
    }, [
        atlas,
        ready,
        view,
        reduce,
        compact,
        countFrame,
        compact ? scene : null,
        reduce ? map : null,
        reduce ? scroll : null,
    ]);

    // Use the painted alpha inside each island, not the sprite's transparent bounding box.
    // Retain capture during text selection. Recheck stationary pointers when a card disappears.
    const point = useRef<{ x: number; y: number } | null>(null),
        inside = useRef(false),
        holding = useRef(false),
        dragging = useRef(false);
    const drag = (on: boolean) => {
        if (on === dragging.current) return;
        dragging.current = on;
        void window.coop.floatDrag(on).catch(e => fail(String(e)));
    };
    const hit = (on: boolean) => {
        if (on === inside.current) return;
        inside.current = on;
        document.documentElement.classList.toggle('float-interactive', on);
        void window.coop.floatHit(on).catch(e => fail(String(e)));
    };
    const checkPoint = () => {
        if (!point.current || holding.current) return;
        const { x, y } = point.current,
            el = document.elementFromPoint(x, y),
            c = canvas.current;
        let on = !!el?.closest('[data-float-hit]'),
            id = '';
        const island = el?.closest<HTMLElement>('[data-float-island]');
        if (island && c) {
            const r = c.getBoundingClientRect(),
                px = Math.floor(((x - r.x) * c.width) / r.width),
                py = Math.floor(((y - r.y) * c.height) / r.height);
            if (
                px >= 0 &&
                py >= 0 &&
                px < c.width &&
                py < c.height &&
                c.getContext('2d')!.getImageData(px, py, 1, 1).data[3]
            ) {
                on = true;
                id = island.dataset.floatIsland!;
            }
        }
        const p = pan.current;
        if (el === p && p && y >= p.getBoundingClientRect().top + p.clientHeight) on = true;
        setHover(id);
        hit(on);
    };
    useLayoutEffect(() => {
        const move = (e: MouseEvent) => {
            if (!e.buttons) {
                holding.current = false;
                drag(false);
            }
            point.current = { x: e.clientX, y: e.clientY };
            checkPoint();
        };
        const leave = () => {
            point.current = null;
            if (!holding.current) {
                hit(false);
                setHover('');
            }
        };
        const down = () => {
            holding.current = inside.current;
        };
        const up = (e: MouseEvent) => {
            holding.current = false;
            drag(false);
            move(e);
        };
        document.addEventListener('mousemove', move);
        document.documentElement.addEventListener('mouseleave', leave);
        window.addEventListener('mousedown', down);
        window.addEventListener('mouseup', up);
        return () => {
            document.removeEventListener('mousemove', move);
            document.documentElement.removeEventListener('mouseleave', leave);
            window.removeEventListener('mousedown', down);
            window.removeEventListener('mouseup', up);
            holding.current = false;
            drag(false);
            hit(false);
        };
    }, []);
    useLayoutEffect(checkPoint, [item?.id, view, ready, scroll, compact]);
    const open = (target: FloatTarget) => void window.coop.floatOpen(target).catch(e => fail(String(e)));
    const pending = s.inbox.filter(i => i.state === 'open' && i.kind !== 'delivery').length;
    const totalWidth = compact
        ? Math.max(
              window.innerWidth,
              view.width + compactStrip.grip + compactStrip.toggle + compactStrip.mail,
          )
        : view.width + strip.grip + strip.mail;
    const cardWidth = Math.min(strip.cardWidth, Math.max(0, totalWidth - 12));
    const anchorCenter = compact
        ? compactStrip.grip +
          compactStrip.toggle +
          Math.max(0, anchorIndex) * compactStrip.pitch +
          compactStrip.pitch / 2
        : strip.grip + (anchor?.x ?? 0) - scroll + strip.pitch / 2;
    const cardLeft = Math.max(6, Math.min(anchorCenter - cardWidth / 2, totalWidth - cardWidth - 6));

    const grip = (
        <div
            className="float-grip"
            data-float-hit=""
            aria-label={t(lang, 'float.grip')}
            role="img"
            title={t(lang, 'float.grip')}
            onMouseDown={e => {
                if (e.button === 0 && inside.current) {
                    e.preventDefault();
                    drag(true);
                }
            }}
        >
            <span aria-hidden="true">⠿</span>
        </div>
    );
    const toggle = (
        <button
            className="float-toggle"
            data-float-hit=""
            data-testid="float-compact-toggle"
            aria-pressed={compact}
            aria-label={t(lang, compact ? 'float.expand' : 'float.compact')}
            title={t(lang, compact ? 'float.expand' : 'float.compact')}
            onClick={toggleCompact}
        >
            <span aria-hidden="true">{compact ? '⊞' : '⊟'}</span>
        </button>
    );
    const mail = (
        <button
            className="float-mail"
            data-float-hit=""
            onClick={() => open({ type: 'inbox' })}
            aria-label={t(lang, 'tray.inbox', { n: pending })}
        >
            <svg
                viewBox="0 0 24 24"
                width={compact ? '18' : '23'}
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
            >
                <path d="M3 18V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v9H3Zm0-9a5 5 0 0 1 10 0v9M6 11h4M17 11V3h5" />
                <path d="M11 19v3" />
            </svg>
            <Count n={pending} tone={inboxTone(s.inbox)} label={t(lang, 'tray.inbox', { n: pending })} />
        </button>
    );

    return (
        <>
            {item && card && (
                <RequestCard key={item.id} s={s} card={card} open={open} left={cardLeft} width={cardWidth} />
            )}
            {compact ? (
                <div
                    className="float-row float-compact-bar"
                    data-testid="float-compact-bar"
                    data-float-hit=""
                >
                    {grip}
                    {toggle}
                    <div ref={pan} className="float-compact-list" data-float-hit="">
                        {scene.actors.map(a => {
                            const th = a.pose.thread,
                                worker =
                                    th?.delegatedFrom &&
                                    s.work?.[th.delegatedFrom.thread]?.find(w => w.worker === th.id);
                            const label = [a.pose.label, worker && usage(worker)].filter(Boolean).join(' · '),
                                name = a.island.name,
                                aria = [name, characterName(lang, a.character.key), label].join(' · '),
                                status = toneOfPose(a.pose);
                            const jump = () => {
                                if (a.pose.thread) open({ type: 'thread', id: a.pose.thread.id });
                            };
                            return (
                                <button
                                    key={a.island.id}
                                    className="float-chip"
                                    data-float-hit=""
                                    data-testid={'float-island-' + a.island.id}
                                    data-character={a.character.key}
                                    data-anim={a.pose.anim}
                                    data-sign={a.pose.sign}
                                    data-tone={status.tone}
                                    aria-label={aria}
                                    title={aria}
                                    aria-disabled={!a.pose.thread}
                                    onClick={jump}
                                >
                                    <Avatar character={a.character} size="sm" anim={a.pose.anim} />
                                    <StatusDot {...status} className="float-dot" />
                                </button>
                            );
                        })}
                    </div>
                    {mail}
                </div>
            ) : (
                <div className="float-row">
                    <div className="float-controls">
                        {grip}
                        {toggle}
                    </div>
                    <div className="float-lane">
                        <canvas
                            ref={canvas}
                            style={{ width: view.width, height: strip.rowHeight }}
                            aria-hidden="true"
                        />
                        <div
                            ref={pan}
                            className="float-pan"
                            onScroll={e => scrolled(e.currentTarget.scrollLeft)}
                        >
                            <div className="float-map" style={{ width: map.width }}>
                                {map.spots.map(({ id, x, y, tagTop, actor: a }) => {
                                    const th = a.pose.thread,
                                        worker =
                                            th?.delegatedFrom &&
                                            s.work?.[th.delegatedFrom.thread]?.find(w => w.worker === th.id);
                                    const label = [a.pose.label, worker && usage(worker)]
                                            .filter(Boolean)
                                            .join(' · '),
                                        name = a.island.name,
                                        aria = [name, characterName(lang, a.character.key), label].join(
                                            ' · ',
                                        );
                                    const jump = () => {
                                        if (a.pose.thread) open({ type: 'thread', id: a.pose.thread.id });
                                    };
                                    return (
                                        <div
                                            key={id}
                                            className="float-island"
                                            style={{ left: x, width: strip.pitch }}
                                        >
                                            <button
                                                className="float-art"
                                                data-float-island={id}
                                                data-testid={'float-island-' + id}
                                                data-character={a.character.key}
                                                data-anim={a.pose.anim}
                                                data-sign={a.pose.sign}
                                                aria-label={aria}
                                                aria-disabled={!a.pose.thread}
                                                onClick={e => {
                                                    if (!e.detail || inside.current) jump();
                                                }}
                                                style={{ top: y - 38, height: a.terrain.size[1] + 40 }}
                                            />
                                            <button
                                                className="float-tag"
                                                data-float-hit=""
                                                onClick={jump}
                                                title={aria}
                                                aria-disabled={!a.pose.thread}
                                                style={{ top: tagTop }}
                                            >
                                                {name}
                                            </button>
                                            {([0, 1, 2, 4].includes(a.pose.rank) || hover === id) && (
                                                <span
                                                    className="float-bubble"
                                                    data-float-hit=""
                                                    title={label}
                                                    data-tone={toneOfPose(a.pose).tone}
                                                    style={{
                                                        bottom:
                                                            strip.rowHeight -
                                                            y -
                                                            a.terrain.stand[1] +
                                                            a.character.figureHeight +
                                                            19,
                                                    }}
                                                >
                                                    <PoseIcon pose={a.pose} />
                                                    {shorten(label)}
                                                </span>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                    {mail}
                </div>
            )}
            {error && (
                <div className="float-error" data-float-hit="" role="alert">
                    {error}
                </div>
            )}
        </>
    );
}

function RequestCard({
    s,
    card,
    open,
    left,
    width,
}: {
    s: Snapshot;
    card: NonNullable<ReturnType<typeof floatCard>>;
    open: (target: FloatTarget) => void;
    left: number;
    width: number;
}) {
    const [error, fail] = useState(''),
        i = card.item,
        lang = s.settings.language;
    const questions: Question[] | undefined =
        card.action === 'open' ? requestData(i, s)?.questions : undefined;
    return (
        <section className="float-card" data-testid="float-card" data-float-hit="" style={{ left, width }}>
            <div className="float-copy">
                <StatusBadge
                    small
                    {...toneOfPose({ rank: card.action === 'open' ? 1 : 0 })}
                    label={t(
                        lang,
                        card.action === 'open' ? 'chat.awaitingYourAnswer' : 'chat.approvalRequired',
                    )}
                />
                <h2>{text(lang, i, 'title')}</h2>
                {card.action === 'decide' ? (
                    <ApprovalContent i={i} s={s} floating />
                ) : questions?.length ? (
                    questions.map((q, n) => <p key={n}>{q.header?.trim() || q.question}</p>)
                ) : (
                    <p>{text(lang, i, 'detail')}</p>
                )}
            </div>
            {error && (
                <p className="float-request-error" role="alert">
                    {error}
                </p>
            )}
            {card.action === 'open' ? (
                <button onClick={() => open({ type: 'thread', id: i.thread! })}>
                    {t(lang, 'float.open')}
                </button>
            ) : (
                <RequestForm
                    previewShown
                    i={i}
                    s={s}
                    floating
                    act={async f => {
                        fail('');
                        try {
                            await f();
                        } catch (e) {
                            fail(String(e));
                        }
                    }}
                />
            )}
            {card.more > 0 && (
                <button className="float-more" onClick={() => open({ type: 'inbox' })}>
                    {tn(lang, 'float.more', card.more)}
                </button>
            )}
        </section>
    );
}
