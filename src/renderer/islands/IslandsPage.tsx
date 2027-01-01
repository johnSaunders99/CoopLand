import { inboxNow } from '../../shared/task-result';
import { Count, inboxTone, PoseIcon, toneOfPose } from '../status-badge';
import { DshWeb } from '../dsh-web';
import { LongCards } from './long-cards';
import { countLabel } from '../work';
import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { t } from '../../shared/i18n';
import { duration } from '../../shared/i18n/format';
import type { Api, Snapshot, Target } from '../../shared/types';
import { subscribeSkins, loadAtlas, type Atlas } from './assets';
import { draw, type Flight, type Motions } from './draw';
import { layout } from './layout';
import { projectScene, idleFlourishes, type IdleTimes, transitions, shorten, pier } from './model';
import { newBook, planVisit, type VisitBook } from './visits';
import { characterName } from './names';
import { terrains } from '../../shared/island-art';
import { lifeIsland } from '../../shared/group-chat';
import './islands.css';

// F1: the life island (group chat) uses the old town terrain and has no resident; clicking it enters the shared lounge.
const life = { id: lifeIsland, terrain: terrains.find(x => x.key === 'oldtown') ?? terrains[0] };
type Props = {
    openTown?: () => void;
    enter?: (id: string, reports: Record<string, number>) => void;
    s: Snapshot;
    go: (target: Target) => void;
    watch: Api['watch'];
    firstSeen?: ReadonlyMap<string, number>;
    sample?: (ms: number) => void;
};
export function IslandsPage({ s, go, enter, watch, sample, firstSeen, openTown }: Props) {
    const opened = useRef(Date.now());
    const canvas = useRef<HTMLCanvasElement>(null),
        scroll = useRef<HTMLDivElement>(null);
    const [atlas, loaded] = useState<Atlas>(),
        [failed, fail] = useState(false),
        [size, resize] = useState({ width: 0, height: 0 });
    const [env, setEnv] = useState(() => ({
        front: document.visibilityState === 'visible',
        reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
        dpr: devicePixelRatio,
    }));
    // Retain the last visible snapshot; background token streams must not repaint a hidden canvas.
    const visible = useRef(s);
    if (env.front) visible.current = s;
    const snapshot = visible.current,
        lang = snapshot.settings.language,
        scale = snapshot.settings.islandView.scale;
    const [revision, wake] = useState(0),
        [flights, setFlights] = useState<Flight[]>([]),
        [sent, count] = useState(0);
    const [dismissed, dismiss] = useState<Set<string>>(() => {
        try {
            return new Set(JSON.parse(localStorage.getItem('islands.ack') || '[]'));
        } catch {
            return new Set();
        }
    });
    const motions = useRef<Motions>(new Map());
    const idleTimes = useRef<IdleTimes>(new Map()),
        visitBook = useRef<VisitBook>();
    const first = useRef(s.state);
    useEffect(() => {
        let prev = first.current;
        return watch(u => {
            if (!('index' in u)) return;
            const before = prev;
            prev = u.index.state;
            if (document.visibilityState !== 'visible') return;
            const routes = transitions(before, prev);
            if (!routes.length) return;
            const at = Date.now();
            setFlights(v => [...v.filter(f => at - f.at < 7200), ...routes.map(r => ({ ...r, at }))]);
            count(n => n + routes.filter(r => r.kind === 'report').length);
        });
    }, [watch]);
    useEffect(() => {
        let active = true;
        loadAtlas()
            .then(a => {
                if (active) loaded(a);
            })
            .catch(() => {
                if (active) fail(true);
            });
        return () => {
            active = false;
        };
    }, []);
    useLayoutEffect(() => {
        const el = scroll.current!,
            media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => {
            const front = document.visibilityState === 'visible';
            setEnv({ front, reduce: media.matches, dpr: devicePixelRatio });
            if (!front) setFlights([]);
        };
        const measure = () => {
            const width = el.clientWidth,
                height = el.clientHeight;
            resize(old => (old.width === width && old.height === height ? old : { width, height }));
        };
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        media.addEventListener('change', update);
        document.addEventListener('visibilitychange', update);
        window.addEventListener('resize', update);
        return () => {
            ro.disconnect();
            media.removeEventListener('change', update);
            document.removeEventListener('visibilitychange', update);
            window.removeEventListener('resize', update);
        };
    }, []);
    const scene = useMemo(() => {
        const now = Date.now(),
            v = projectScene(snapshot, now, opened.current, firstSeen);
        if (!env.front || env.reduce) return v;
        idleFlourishes(v, idleTimes.current, now);
        // 1.5.0: an occasional cloud-ride visit between two idle islands (visits.ts).
        const book = (visitBook.current ??= newBook(opened.current));
        v.next = Math.min(v.next, planVisit(v.actors, book, now));
        return { ...v, visit: book.visit };
    }, [snapshot, revision, env.front, env.reduce, firstSeen]);
    const visit = 'visit' in scene ? scene.visit : undefined;
    const map = useMemo(
        () => layout(scene.actors, size, scale, enter ? life : undefined),
        [scene, size, scale, !enter],
    );
    const now = Date.now(),
        notes = env.reduce ? flights.filter(f => now < f.at + 3000) : [];
    const next = Math.min(scene.next, ...notes.map(f => f.at + 3000));
    useEffect(() => {
        if (!env.front || !Number.isFinite(next)) return;
        const timer = setTimeout(() => wake(n => n + 1), Math.max(1, next - Date.now()));
        return () => clearTimeout(timer);
    }, [next, env.front, revision]);
    const moving = env.front && !env.reduce,
        ready = !!atlas && !!size.width && !!size.height;
    const births = useRef(new Map<string, number>()),
        previousIds = useRef(new Set(s.settings.islands.map(i => i.id)));
    useLayoutEffect(() => {
        const ids = new Set(snapshot.settings.islands.map(i => i.id)),
            at = Date.now();
        for (const [id, born] of births.current)
            if (!ids.has(id) || at - born >= 600) births.current.delete(id);
        if (snapshot.settings.mode === 'island')
            for (const id of ids) if (!previousIds.current.has(id)) births.current.set(id, at);
        previousIds.current = ids;
    }, [snapshot.settings.islands, snapshot.settings.mode]);
    // F2: decor bought for each island in the 生活 shop.
    const decor = useMemo(() => {
        const m = new Map<string, string[]>();
        for (const p of snapshot.placements ?? [])
            if (!p.room) m.set(p.island, [...(m.get(p.island) ?? []), p.item]);
        return m;
    }, [snapshot.placements]);
    const drawing = useRef({ map, flights, visit, decor });
    const bridges: Flight[] = useMemo(
        () =>
            snapshot.state.threads.flatMap(t =>
                (snapshot.work?.[t.id] ?? [])
                    .filter(w => w.worker && w.island && w.island !== t.island && w.status === 'running')
                    .map(w => ({
                        kind: 'relay',
                        from: t.island,
                        to: w.island!,
                        at: w.startedAt,
                        ongoing: true,
                    })),
            ),
        [snapshot.state.threads, snapshot.work],
    );
    drawing.current = { map, flights: [...bridges, ...flights], visit, decor };
    useLayoutEffect(() => {
        if (!ready || !env.front) return;
        const el = canvas.current!,
            ctx = el.getContext('2d', { alpha: false }),
            pan = scroll.current!;
        if (!ctx) return;
        if (el.width !== Math.round(size.width * env.dpr)) el.width = Math.round(size.width * env.dpr);
        if (el.height !== Math.round(size.height * env.dpr)) el.height = Math.round(size.height * env.dpr);
        let request = 0;
        const paint = (ts: number) => {
            const start = sample ? performance.now() : 0;
            draw(
                ctx,
                atlas!,
                drawing.current.map,
                size,
                scale,
                env.dpr,
                { x: pan.scrollLeft, y: pan.scrollTop },
                ts,
                moving,
                motions.current,
                drawing.current.flights,
                Date.now(),
                { arrivals: births.current, visit: drawing.current.visit, decor: drawing.current.decor },
            );
            if (sample) sample(performance.now() - start);
        };
        const frame = (ts: number) => {
            paint(ts);
            request = requestAnimationFrame(frame);
        };
        const still = () => paint(performance.now());
        const unsubscribe = subscribeSkins(still);
        if (moving) request = requestAnimationFrame(frame);
        else {
            still();
            pan.addEventListener('scroll', still);
        }
        return () => {
            unsubscribe();
            cancelAnimationFrame(request);
            pan.removeEventListener('scroll', still);
        };
    }, [
        ready,
        atlas,
        moving ? null : map,
        size,
        scale,
        env.dpr,
        env.front,
        moving,
        moving ? null : flights,
        sample,
    ]);
    // A tall translated bubble, or a scrolled map, can put the normal anchor behind the header.
    useLayoutEffect(() => {
        const pan = scroll.current;
        if (!pan || !ready) return;
        const bubbles = Array.from(pan.querySelectorAll<HTMLElement>('.arch-bubble'));
        const place = () => {
            const view = pan.getBoundingClientRect();
            for (const b of bubbles) {
                const spot = b.parentElement!.getBoundingClientRect(),
                    height = b.offsetHeight;
                if (!height || spot.bottom <= view.top || spot.top >= view.bottom) {
                    b.style.removeProperty('top');
                    continue;
                }
                const normal = spot.height - parseFloat(getComputedStyle(b).bottom) - height;
                const below = Number(b.dataset.below);
                const top = spot.top + normal < view.top + 4 ? below : normal;
                b.style.top =
                    Math.max(
                        view.top + 4 - spot.top,
                        Math.min(top, view.top + pan.clientHeight - 4 - height - spot.top),
                    ) + 'px';
            }
        };
        const observer = new ResizeObserver(place);
        bubbles.forEach(b => observer.observe(b));
        place();
        pan.addEventListener('scroll', place, { passive: true });
        return () => {
            observer.disconnect();
            pan.removeEventListener('scroll', place);
        };
    }, [map, ready]);
    const decisions = inboxNow(snapshot);
    const pending = decisions.filter(i => i.kind !== 'delivery').length;
    const mailTone = inboxTone(decisions);
    const open = (id?: string) => {
        if (id) go({ type: 'thread', id });
    };
    return (
        <section className="arch-page">
            <div className="arch-title">
                <span aria-hidden="true">◇</span>
                <h1>{t(lang, 'arch.title')}</h1>
                {openTown && (
                    <button data-testid="open-town" onClick={openTown}>
                        {t(lang, 'town.title')}
                    </button>
                )}
            </div>
            <div
                className="arch-window"
                data-testid="archipelago"
                data-ready={ready}
                data-loop={ready && moving ? 'on' : 'off'}
                data-reports={sent}
                data-worker-routes={bridges.length}
                data-habits={scene.actors
                    .filter(a => a.pose.flair)
                    .map(a => a.character.key + ':' + a.pose.flair!.habit)
                    .join(' ')}
                data-visit={
                    visit
                        ? [visit.guest, visit.host]
                              .map(id => scene.actors.find(a => a.island.id === id)?.character.key)
                              .join('>')
                        : ''
                }
            >
                {!ready && (
                    <p className="arch-loading" role="status">
                        {t(lang, failed ? 'arch.assetError' : 'checkpoint.loading')}
                    </p>
                )}
                <canvas ref={canvas} aria-hidden="true" style={{ width: size.width, height: size.height }} />
                <div className="arch-scroll" ref={scroll}>
                    <div
                        className="arch-map"
                        style={{
                            width: map.width * scale,
                            height: map.height * scale,
                            visibility: ready ? 'visible' : 'hidden',
                        }}
                    >
                        {map.spots.map(spot => {
                            const a = spot.actor,
                                isDock = spot.id === pier,
                                isLife = spot.id === lifeIsland,
                                name = a?.island.name ?? t(lang, isLife ? 'group.island' : 'arch.dock'),
                                persona = a ? characterName(lang, a.character.key) : '';
                            const label =
                                    a?.pose.label ??
                                    (isLife
                                        ? t(lang, 'group.bubble')
                                        : t(lang, 'tray.inbox', { n: pending })),
                                aria = [name, persona, label].filter(Boolean).join(' · ');
                            const notice = notes
                                .filter(f => (f.from === pier ? f.to : f.from) === spot.id)
                                .at(-1);
                            const caption =
                                notice?.kind === 'relay'
                                    ? t(lang, 'arch.handed', {
                                          island:
                                              snapshot.settings.islands.find(i => i.id === notice.to)?.name ??
                                              '',
                                      })
                                    : notice
                                      ? t(lang, 'arch.sent')
                                      : '';
                            const jobs = a
                                ? countLabel(
                                      s.state.threads
                                          .filter(t => t.island === a.island.id)
                                          .flatMap(t => s.work?.[t.id] ?? []),
                                  )
                                : '';
                            const jump = () =>
                                enter
                                    ? enter(
                                          spot.id,
                                          isDock
                                              ? Object.fromEntries(
                                                    flights
                                                        .filter(
                                                            f =>
                                                                f.kind === 'report' &&
                                                                f.to === pier &&
                                                                now - f.at < 10000,
                                                        )
                                                        .map(f => [f.from, f.at]),
                                                )
                                              : {},
                                      )
                                    : isDock
                                      ? go({ type: 'inbox' })
                                      : open(a?.pose.thread?.id);
                            const cards = (a?.cards ?? []).filter(c => !dismissed.has(c.key));
                            return (
                                <div
                                    className="arch-spot"
                                    key={spot.id}
                                    style={{
                                        left: spot.x * scale,
                                        top: spot.y * scale,
                                        width: 128 * scale,
                                        height: spot.terrain.size[1] * scale,
                                    }}
                                >
                                    <button
                                        className="arch-hit"
                                        data-testid={'island-' + spot.id}
                                        aria-label={aria}
                                        onClick={jump}
                                        aria-disabled={!enter && !isDock && !a?.pose.thread}
                                        data-character={a?.character.key}
                                        data-theme={spot.terrain.key}
                                        data-anim={a?.pose.anim}
                                        data-sign={a?.pose.sign ?? ''}
                                    />
                                    {a && (
                                        <button
                                            className="arch-person"
                                            aria-label={aria}
                                            onClick={jump}
                                            aria-disabled={!enter && !a.pose.thread}
                                            style={{
                                                left: (a.terrain.stand[0] - a.character.anchor[0]) * scale,
                                                top: (a.terrain.stand[1] - a.character.anchor[1]) * scale,
                                                width: 48 * scale,
                                                height: 48 * scale,
                                            }}
                                        />
                                    )}
                                    <span className="arch-tag">{name}</span>
                                    {isDock && (
                                        <Count
                                            n={pending}
                                            tone={mailTone}
                                            label={t(lang, 'tray.inbox', { n: pending })}
                                            className={'arch-mail' + (mailTone === 'wait' ? ' lit' : '')}
                                            data-testid="arch-mail"
                                            style={{ left: 88 * scale, top: 8 * scale }}
                                        />
                                    )}
                                    <div
                                        className={
                                            'arch-bubble' +
                                            (jobs || caption || (a && [0, 1, 2, 4].includes(a.pose.rank))
                                                ? ' pinned'
                                                : '')
                                        }
                                        data-tone={a ? toneOfPose(a.pose).tone : 'quiet'}
                                        data-below={(spot.terrain.stand[1] + 3) * scale}
                                        style={{
                                            height: 'max-content',
                                            bottom: a
                                                ? (a.terrain.size[1] -
                                                      a.terrain.stand[1] +
                                                      a.character.figureHeight +
                                                      22) *
                                                  scale
                                                : '92%',
                                        }}
                                        title={label}
                                    >
                                        <span>
                                            {a && <PoseIcon pose={a.pose} />}
                                            {a?.pose.hint ? label : shorten(label)}
                                        </span>
                                        {a?.pose.hint === 'dsh.auth' && <DshWeb />}
                                        {jobs && <strong>{jobs}</strong>}
                                        {caption && <strong role="status">{caption}</strong>}
                                    </div>
                                    {cards.length > 0 && (
                                        <LongCards
                                            cards={cards}
                                            logs={snapshot.logs}
                                            lang={lang}
                                            acknowledge={(items, thread) => {
                                                const ack = new Set(dismissed);
                                                for (const item of items) ack.add(item.key);
                                                dismiss(ack);
                                                try {
                                                    localStorage.setItem(
                                                        'islands.ack',
                                                        JSON.stringify([...ack]),
                                                    );
                                                } catch {
                                                    /* session only */
                                                }
                                                if (thread) open(thread);
                                            }}
                                        />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </section>
    );
}
