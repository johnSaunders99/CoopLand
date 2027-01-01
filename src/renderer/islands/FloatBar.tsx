import { inboxNow } from '../../shared/task-result';
import { Count, inboxTone, StatusBadge, StatusDot, toneOfPose } from '../status-badge';
import { compact as shortNumber, num } from '../../shared/i18n/format';
import { ledger, tokenSum } from '../../shared/ledger';
import { deskTurn } from '../../shared/activity';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { htmlLanguage, setLanguage, t, tn, text } from '../../shared/i18n';
import type { Api, FloatTarget, Question, Snapshot, Update } from '../../shared/types';
import { cardOpensBelow, compactStrip, floatCard, strip } from '../../shared/float';
import { DelegationSummary } from '../collaboration';
import { newestResults, ResultGlyph } from '../media/arrivals';
import { ApprovalButtons } from '../allow-commands';
import { ApprovalContent, requestData } from '../inbox';
import { Avatar } from '../chat-chrome';
import { apply } from '../snapshot';
import { flushSync } from 'react-dom';
import { floatLayout } from './layout';
import { subscribeSkins, loadAtlas, type Atlas } from './assets';
import { draw, type Motions } from './draw';
import { idleFlourishes, projectScene, resultSnapshot, type IdleTimes } from './model';
import { characterName } from './names';
import './float.css';

const COMPACT_KEY = 'float:compact';

// Read the same thread that a click opens. The float only keeps its latest turn;
// the parent's work item, when available, already contains the worker's total.
function floatReadout(s: Snapshot, a: ReturnType<typeof projectScene>['actors'][number]) {
    const lang = s.settings.language,
        th = a.pose.thread,
        worker = th?.delegatedFrom && s.work?.[th.delegatedFrom.thread]?.find(w => w.worker === th.id),
        total = worker?.usage?.total,
        source = th && deskTurn(s, th),
        turn = ledger(source?.meter),
        live = tokenSum(turn.live),
        inputOnly = total == null && live == null && turn.estimatedInput > 0,
        value = total ?? live ?? (inputOnly ? turn.estimatedInput : undefined),
        prefix = total == null && (inputOnly || turn.estimated) ? '≈' : '',
        brief = value == null ? '' : prefix + shortNumber(lang, value),
        detail =
            value == null
                ? th && turn.missing
                    ? t(lang, 'chat.cliDidNotReportUsage')
                    : ''
                : t(lang, total == null ? 'chat.thisTurn' : 'chat.threadTotal') +
                  ' · ' +
                  (inputOnly
                      ? t(lang, 'usage.estimatedInput', { n: num(lang, value) })
                      : prefix + tn(lang, 'count.tokens', value, { value: num(lang, value) }));
    return {
        brief,
        aria: [a.island.name, characterName(lang, a.character.key), a.pose.label, detail]
            .filter(Boolean)
            .join(' · '),
    };
}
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

function floatUpdate(s: Snapshot, u: Update) {
    if ('clock' in u) return u.lastContact ? { ...s, lastContact: u.lastContact } : s;
    return apply(s, u, true);
}

// Subscribe before reading. A hide invalidates in-flight reads; hidden windows receive no deltas.
export function subscribeFloat(
    api: Pick<Api, 'snapshot' | 'watch'>,
    page: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>,
    set: React.Dispatch<React.SetStateAction<Snapshot | undefined>>,
    fail: (message: string) => void,
) {
    let shown = false,
        active = false,
        generation = 0,
        queue: Update[] | undefined;
    const reconcile = () => {
        const visible = shown && !page.hidden;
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
        void api
            .snapshot()
            .then(fresh => {
                if (n !== generation) return;
                set(queue!.reduce((s, u) => floatUpdate(s, u), fresh));
                queue = undefined;
            })
            .catch(e => {
                if (n === generation) {
                    queue = undefined;
                    fail(String(e));
                }
            });
    };
    const off = api.watch(u => {
        if ('float' in u) {
            shown = u.float === 'shown';
            reconcile();
            return;
        }
        if (!active || page.hidden || ('clock' in u && !u.lastContact) || 'navigate' in u) return;
        if (queue) queue.push(u);
        else set(prev => prev && floatUpdate(prev, u));
    });
    page.addEventListener('visibilitychange', reconcile);
    return () => {
        generation++;
        queue = undefined;
        active = false;
        off();
        page.removeEventListener('visibilitychange', reconcile);
    };
}

export function FloatBar() {
    const [openedResults, markOpened] = useState(new Map<string, string>());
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
    useLayoutEffect(() => subscribeFloat(window.coop, document, set, fail), []);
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
                    openedResults={openedResults}
                    markOpened={markOpened}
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
    openedResults,
    markOpened,
    first,
    countFrame,
    compact,
    toggleCompact,
}: {
    s: Snapshot;
    openedResults: Map<string, string>;
    markOpened: React.Dispatch<React.SetStateAction<Map<string, string>>>;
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
    // The float sees only the latest turn and may not read project images.
    // Link to the main window instead, without displacing an actionable card.
    const results = useMemo(
        () =>
            new Map(
                (compact ? [] : newestResults(resultSnapshot(s, scene.actors))).map(r => [
                    r.thread.island,
                    r,
                ]),
            ),
        [compact, scene, s],
    );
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
            clearTimeout(timer);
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
        const unsubscribe = subscribeSkins(paint);
        paint();
        return () => {
            unsubscribe();
            clearTimeout(timer);
        };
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
        // Local coordinates only; no synthetic clicks or changes to selection/drag capture.
        const offPoint = window.coop.onFloatPoint?.(p => {
            if (document.hidden || holding.current || dragging.current) return;
            if (!p) return leave();
            if (inside.current) return;
            point.current = p;
            checkPoint();
        });
        document.addEventListener('mousemove', move);
        document.documentElement.addEventListener('mouseleave', leave);
        window.addEventListener('mousedown', down);
        window.addEventListener('mouseup', up);
        return () => {
            document.removeEventListener('mousemove', move);
            document.documentElement.removeEventListener('mouseleave', leave);
            window.removeEventListener('mousedown', down);
            window.removeEventListener('mouseup', up);
            offPoint?.();
            holding.current = false;
            drag(false);
            hit(false);
        };
    }, []);
    useLayoutEffect(checkPoint, [item?.id, view, ready, scroll, compact]);
    const open = (target: FloatTarget, done?: () => void) =>
        void window.coop
            .floatOpen(target)
            .then(done)
            .catch(e => fail(String(e)));
    const decisions = inboxNow(s);
    const pending = decisions.filter(i => i.kind !== 'delivery').length;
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
            <Count n={pending} tone={inboxTone(decisions)} label={t(lang, 'tray.inbox', { n: pending })} />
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
                            const { aria } = floatReadout(s, a),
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
                                    const { aria, brief } = floatReadout(s, a);
                                    const result = results.get(id);
                                    const resultLabel =
                                        result &&
                                        [
                                            t(lang, 'media.arrival'),
                                            result.thread.title,
                                            t(lang, 'media.count', { n: result.sources.length }),
                                            t(lang, 'inbox.openThread'),
                                        ].join(' · ');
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
                                                title={aria}
                                                aria-disabled={!a.pose.thread}
                                                onClick={e => {
                                                    if (!e.detail || inside.current) jump();
                                                }}
                                                style={{ top: y - 38, height: a.terrain.size[1] + 40 }}
                                            />
                                            <button
                                                className="float-tag"
                                                data-float-hit=""
                                                data-reveal={hover === id}
                                                aria-label={aria}
                                                onClick={jump}
                                                title={aria}
                                                aria-disabled={!a.pose.thread}
                                                style={{ top: tagTop }}
                                            >
                                                {[0, 1, 2, 4].includes(a.pose.rank) && (
                                                    <StatusDot {...toneOfPose(a.pose)} />
                                                )}
                                                <span className="float-name">{a.island.name}</span>
                                                {brief && <small>{brief}</small>}
                                            </button>
                                            {result &&
                                                resultLabel &&
                                                openedResults.get(result.thread.id) !==
                                                    result.source.identity && (
                                                    <button
                                                        className="float-result"
                                                        data-float-hit=""
                                                        title={resultLabel}
                                                        aria-label={resultLabel}
                                                        onClick={() => {
                                                            const { id } = result.thread;
                                                            open({ type: 'thread', id }, () =>
                                                                markOpened(prev =>
                                                                    new Map(prev).set(
                                                                        id,
                                                                        result.source.identity,
                                                                    ),
                                                                ),
                                                            );
                                                        }}
                                                    >
                                                        <ResultGlyph size={14} />
                                                        <Count
                                                            n={result.sources.length}
                                                            tone="quiet"
                                                            label={resultLabel}
                                                        />
                                                    </button>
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

export function RequestCard({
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
    const data = requestData(i, s);
    const questions: Question[] | undefined = i.kind === 'question' ? data?.questions : undefined;
    const [busy, setBusy] = useState(false);
    const delegation =
        data?.collabTarget && data.reasonMsg?.code === 'collab.request' && data.reasonMsg.args?.access;
    const openSource = () => open({ type: 'thread', id: i.thread! });
    return (
        <section className="float-card" data-testid="float-card" data-float-hit="" style={{ left, width }}>
            <div className="float-copy">
                <StatusBadge
                    small
                    {...toneOfPose({ rank: card.action === 'open' ? 1 : 0 })}
                    label={t(
                        lang,
                        i.kind === 'council'
                            ? 'council.title'
                            : card.action === 'open'
                              ? 'chat.awaitingYourAnswer'
                              : 'chat.approvalRequired',
                    )}
                />
                {data && delegation ? (
                    <DelegationSummary
                        floating
                        s={s}
                        reason={data.reasonMsg}
                        id={data.delegationId}
                        route={text(lang, i, 'title')}
                    />
                ) : (
                    <h2>{text(lang, i, 'title')}</h2>
                )}
                {data?.collabTarget ? null : card.action === 'decide' ? (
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
            {data?.sharedModules === 'yes' && (
                <small className="approval-note">{t(lang, 'approval.sharedModules')}</small>
            )}
            <div className="float-decisions">
                {card.action === 'decide' && data && (!data.collabTarget || delegation) && (
                    <ApprovalButtons
                        s={s}
                        thread={i.thread!}
                        floating
                        data={{ ...data, session: false }}
                        busy={busy}
                        run={async f => {
                            if (busy) return;
                            setBusy(true);
                            fail('');
                            try {
                                await f();
                            } catch (e) {
                                fail(String(e));
                                setBusy(false);
                            }
                        }}
                    />
                )}
                <button onClick={openSource}>{t(lang, 'float.open')}</button>
            </div>
            {card.more > 0 && (
                <button className="float-more" onClick={() => open({ type: 'inbox' })}>
                    {tn(lang, 'float.more', card.more)}
                </button>
            )}
        </section>
    );
}
