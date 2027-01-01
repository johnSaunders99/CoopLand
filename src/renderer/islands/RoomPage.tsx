import { StatusBadge, toneOfPose, toneOfThread } from '../status-badge';
import { pendingRequest, threadWatch } from '../../shared/watch';
import { deskTurn } from '../../shared/activity';
import { DshWeb } from '../dsh-web';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import { threadTitle } from '../../shared/i18n/legacy';
import type { Snapshot, Target } from '../../shared/types';
import { subscribeSkins, loadAtlas, type Atlas } from './assets';
import { newRoom, roomScene, type Figure } from './room-scene';
import { drawRoom } from './room-draw';
import { characterName } from './names';
import { Stop, age, usage, anchor } from '../work';
import './room.css';
const environment = () => ({
    front: document.visibilityState === 'visible',
    reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
    dpr: devicePixelRatio,
});
type Props = {
    paired?: () => void;
    pairedWatch?: ReturnType<typeof threadWatch>;
    arrivals?: Record<string, number>;
    s: Snapshot;
    id: string;
    back: () => void;
    go: (to: Target) => void;
    card: (thread: string, id: string) => void;
    request: (id: string) => void;
    firstSeen?: ReadonlyMap<string, number>;
    sample?: (ms: number) => void;
    life?: { seats: { island: string; anim: string }[]; status: string };
};
export function RoomPage({
    s,
    id,
    arrivals,
    paired,
    pairedWatch,
    back,
    go,
    card,
    request,
    firstSeen,
    sample,
    life,
}: Props) {
    const [env, setEnv] = useState(environment),
        [atlas, loaded] = useState<Atlas>(),
        [failed, fail] = useState(false),
        [tick, wake] = useState(0);
    const [selected, select] = useState(''),
        [poke, touch] = useState<{ key: string; at: number }>();
    const canvas = useRef<HTMLCanvasElement>(null),
        buttons = useRef(new Map<string, HTMLButtonElement>()),
        bubble = useRef<HTMLElement>(null),
        backButton = useRef<HTMLButtonElement>(null);
    const memory = useRef({ ...newRoom(id, Date.now()), reports: arrivals ?? {} });
    const visible = useRef(s),
        visibleLife = useRef(life);
    if (env.front) {
        visible.current = s;
        visibleLife.current = life;
    }
    const snapshot = visible.current,
        activeLife = visibleLife.current,
        lang = snapshot.settings.language,
        scale = paired
            ? Math.min(snapshot.settings.islandView.scale, window.innerWidth < 1280 ? 1 : 2)
            : snapshot.settings.islandView.scale;
    const seats = JSON.stringify(activeLife?.seats ?? null);
    const scene = useMemo(
        () =>
            roomScene(snapshot, id, Date.now(), {
                ...memory.current,
                reduce: env.reduce,
                poke,
                firstSeen,
                life: JSON.parse(seats) ?? undefined,
            }),
        [snapshot, id, tick, env.front, env.reduce, poke, firstSeen, seats],
    );
    useLayoutEffect(() => {
        memory.current = scene.memory;
    }, [scene]);
    const { actor, room } = scene,
        name = t(lang, activeLife ? 'group.livingRoom' : 'room.' + room.key),
        active = scene.figures.find(f => f.key === selected),
        work = active?.job;
    // The actor can return to idle or represent another thread while the chat stays open.
    const source = actor?.pose.thread;
    const turn = source && deskTurn(snapshot, source);
    // The desk keeps its layout key when its occupant changes. Do not silently
    // redirect an already open bubble (especially its request action).
    useLayoutEffect(() => {
        select(key => (key === 'main' ? '' : key));
    }, [source?.id, turn?.rows[0]?.turnId, turn?.preparing]);
    const watch = pairedWatch ?? (source && threadWatch(snapshot, source, Date.now()));
    useEffect(() => {
        let live = true;
        loadAtlas(true).then(
            a => {
                if (live) loaded(a);
            },
            () => {
                if (live) fail(true);
            },
        );
        backButton.current?.focus();
        return () => {
            live = false;
        };
    }, []);
    useEffect(() => {
        const m = matchMedia('(prefers-reduced-motion: reduce)'),
            update = () => setEnv(environment());
        m.addEventListener('change', update);
        document.addEventListener('visibilitychange', update);
        window.addEventListener('resize', update);
        return () => {
            m.removeEventListener('change', update);
            document.removeEventListener('visibilitychange', update);
            window.removeEventListener('resize', update);
        };
    }, []);
    useEffect(() => {
        if (selected) bubble.current?.querySelector('button')?.focus({ preventScroll: true });
    }, [selected]);
    useEffect(() => {
        if (!active && selected) select('');
    }, [active, selected]);
    useEffect(() => {
        if (!env.front) return;
        const due = Math.min(scene.next, work?.status === 'running' ? Date.now() + 1000 : Infinity);
        if (!Number.isFinite(due)) return;
        const timer = setTimeout(() => wake(n => n + 1), Math.max(1, due - Date.now()));
        return () => clearTimeout(timer);
    }, [scene, env.front, work]);
    useEffect(() => {
        const close = () => {
            select('');
            buttons.current.get(selected)?.focus();
        };
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
                e.preventDefault();
                if (selected) close();
                else back();
            }
        };
        const outside = (e: PointerEvent) => {
            if (
                !(e.target instanceof Element) ||
                e.target.closest('.room-hit') ||
                bubble.current?.contains(e.target)
            )
                return;
            select('');
        };
        document.addEventListener('keydown', key);
        document.addEventListener('pointerdown', outside);
        return () => {
            document.removeEventListener('keydown', key);
            document.removeEventListener('pointerdown', outside);
        };
    }, [back, selected]);
    useLayoutEffect(() => {
        if (!atlas || !env.front) return;
        const el = canvas.current!,
            ctx = el.getContext('2d');
        if (!ctx) return;
        const stamp = () => {
            const start = sample ? performance.now() : 0;
            drawRoom(ctx, atlas, scene, scale, env.dpr, Date.now(), (f, x, y) => {
                if (!f.walk) return;
                const b = buttons.current.get(f.key);
                if (b) b.style.transform = `translate(${x * scale}px,${y * scale}px)`;
            });
            if (sample) sample(performance.now() - start);
        };
        let raf = 0,
            timer = 0,
            last = 0;
        const hasWalk = scene.figures.some(f => !!f.walk);
        const minPeriod = scene.figures.reduce((m, f) => Math.min(m, f.period), Infinity);
        const step = hasWalk ? 33 : Math.max(100, Math.min(450, Math.floor(minPeriod / 2)));
        const frame = (ts: number) => {
            if (!last || ts - last >= step) {
                last = ts;
                stamp();
            }
            raf = requestAnimationFrame(frame);
        };
        const tickSlow = () => {
            stamp();
            timer = window.setTimeout(tickSlow, step);
        };
        const unsubscribe = subscribeSkins(stamp);
        stamp();
        if (scene.loop) {
            if (hasWalk) raf = requestAnimationFrame(frame);
            else timer = window.setTimeout(tickSlow, step);
        }
        return () => {
            unsubscribe();
            cancelAnimationFrame(raf);
            clearTimeout(timer);
        };
    }, [scene, scale, env, atlas, sample]);
    const open = (f: Figure) => {
        if (f.thread) go({ type: 'thread', id: f.thread.id });
    };
    const req = source && pendingRequest(snapshot.inbox, turn?.prior ? source.id : source, turn?.attempt);
    const handle = () => {
        if (req) {
            request(req.id);
            return;
        }
        const thread = actor?.pose.thread;
        if (!thread) return;
        // A live protocol request can precede its inbox index update. Anchor that card directly.
        const kind = actor!.pose.rank === 0 ? 'approval' : 'input',
            pending = new Set<string>();
        for (const e of turn?.rows ?? []) {
            const key = e.turnId + ':' + e.data.id + ':' + kind;
            if (e.kind === kind + '.requested') pending.add(key);
            else if (e.kind === kind + '.resolved') pending.delete(key);
        }
        const key = pending.values().next().value;
        if (key) card(thread.id, 'request-' + thread.id + '-' + key);
        else go({ type: 'thread', id: thread.id });
    };
    const describe = (f: Figure) =>
        [
            f.kind === 'machine' ? t(lang, 'work.command') : characterName(lang, f.skin),
            f.kind === 'resident' ? t(lang, 'room.resident') : f.label,
            f.phase !== 'work'
                ? t(lang, 'room.' + f.phase)
                : f.job
                  ? t(lang, 'work.' + f.job.status)
                  : f.kind === 'guest' || f.kind === 'resident'
                    ? t(
                          lang,
                          f.anim === 'deliver'
                              ? 'room.deliver'
                              : f.anim === 'walk'
                                ? 'room.wander'
                                : 'room.visit',
                      )
                    : f.anim === 'walk'
                      ? t(lang, 'room.wander')
                      : '',
        ]
            .filter(Boolean)
            .join(' · ');
    return (
        <section
            className="room-page"
            data-testid="room"
            data-room={room.key}
            data-loop={atlas && env.front && scene.loop ? 'on' : 'off'}
        >
            <header className="room-header">
                <div>
                    <small>{actor?.island.name ?? t(lang, activeLife ? 'group.island' : 'arch.dock')}</small>
                    <h1>{name}</h1>
                    <p className="room-status">
                        {actor ? (
                            <>
                                {watch ? (
                                    <StatusBadge
                                        small
                                        {...toneOfThread(watch)}
                                        title={watch.label}
                                        label={('short' in watch && watch.short) || watch.label}
                                    />
                                ) : (
                                    <StatusBadge small {...toneOfPose(actor.pose)} label={actor.pose.label} />
                                )}{' '}
                                {characterName(lang, actor.character.key)}
                            </>
                        ) : activeLife ? (
                            activeLife.status
                        ) : (
                            t(lang, 'tray.inbox', { n: scene.pending })
                        )}
                    </p>
                    {actor?.pose.hint === 'dsh.auth' && <DshWeb />}
                </div>
                <div className="room-actions">
                    {(actor?.pose.thread || (actor && paired)) && (
                        <button
                            data-testid="room-open"
                            onClick={paired ?? (() => open(scene.figures.find(f => f.kind === 'main')!))}
                        >
                            {t(lang, 'inbox.openThread')}
                        </button>
                    )}
                    {!actor && !activeLife && (
                        <button onClick={paired ?? (() => go({ type: 'inbox' }))}>
                            {t(lang, 'tray.inbox', { n: scene.pending })}
                        </button>
                    )}
                    <button ref={backButton} data-testid="room-back" onClick={back}>
                        <span aria-hidden="true">←</span> {t(lang, 'room.back')}
                    </button>
                </div>
            </header>
            <div className="room-scroll">
                <div
                    className="room-stage"
                    style={{ width: room.size[0] * scale, height: room.size[1] * scale }}
                >
                    {!atlas && (
                        <span role="status">
                            {t(lang, failed ? 'arch.assetError' : 'checkpoint.loading')}
                        </span>
                    )}
                    <canvas
                        aria-hidden="true"
                        ref={canvas}
                        width={Math.round(room.size[0] * scale * env.dpr)}
                        height={Math.round(room.size[1] * scale * env.dpr)}
                    />
                    {atlas &&
                        [...scene.figures]
                            .sort((a, b) => a.y - b.y)
                            .map(f => {
                                const machine = f.kind === 'machine',
                                    w = (machine ? 32 : 42) * scale,
                                    h = (machine ? 35 : 46) * scale;
                                return (
                                    <button
                                        key={f.key}
                                        ref={b => {
                                            if (b) buttons.current.set(f.key, b);
                                            else buttons.current.delete(f.key);
                                        }}
                                        className="room-hit"
                                        aria-label={describe(f)}
                                        aria-expanded={selected === f.key}
                                        data-testid={'room-' + f.kind + (f.kind === 'main' ? '' : '-' + f.id)}
                                        data-character={machine ? undefined : f.skin}
                                        data-machine={machine ? f.skin : undefined}
                                        data-anim={f.anim}
                                        data-phase={f.phase}
                                        data-seat={f.seat}
                                        style={{
                                            left: -w / 2,
                                            top: -h,
                                            width: w,
                                            height: h,
                                            transform: `translate(${f.x * scale}px,${f.y * scale}px)`,
                                        }}
                                        onClick={() => {
                                            select(f.key);
                                            touch({ key: f.key, at: Date.now() });
                                        }}
                                    />
                                );
                            })}
                </div>
            </div>
            {active && (
                <aside className="room-bubble" key={active.key} ref={bubble} aria-label={active.label}>
                    <button
                        className="room-close"
                        aria-label={t(lang, 'chat.close')}
                        onClick={() => {
                            select('');
                            buttons.current.get(active.key)?.focus();
                        }}
                    >
                        ×
                    </button>
                    <small>
                        {active.kind === 'machine'
                            ? t(lang, 'work.command')
                            : characterName(lang, active.skin)}
                    </small>
                    <strong>
                        {active.kind === 'resident'
                            ? t(lang, active.anim === 'walk' ? 'room.wander' : 'room.visit')
                            : active.label}
                    </strong>
                    {work && active.thread ? (
                        <>
                            <p>
                                {[
                                    work.activity || t(lang, 'work.' + work.status),
                                    age(work, Date.now()),
                                    usage(work) ??
                                        (work.type === 'subagent'
                                            ? t(lang, 'chat.cliDidNotReportUsage')
                                            : ''),
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </p>
                            {work.type === 'subagent' ? (
                                <p>{threadTitle(lang, snapshot.state, active.thread)}</p>
                            ) : (
                                <code>{work.command ?? work.title}</code>
                            )}
                            {work.type === 'command' &&
                                actor?.island.provider === 'codex' &&
                                work.outputTail && (
                                    <pre>{work.outputTail.trimEnd().split(/\r?\n/).slice(-3).join('\n')}</pre>
                                )}
                            <div className="room-actions">
                                {work.type === 'subagent' && (
                                    <button
                                        onClick={() =>
                                            card(active.thread!.id, anchor(active.thread!.id, work.id))
                                        }
                                    >
                                        {t(lang, 'room.card')}
                                    </button>
                                )}
                                {actor?.island.provider === 'claude' && work.type === 'command' && (
                                    <Output
                                        thread={active.thread.id}
                                        id={work.id}
                                        title={t(lang, 'work.output')}
                                    />
                                )}
                                <Stop w={work} thread={active.thread.id} provider={actor!.island.provider} />
                            </div>
                        </>
                    ) : active.kind === 'main' && actor && actor.pose.rank <= 1 ? (
                        <button onClick={handle}>{t(lang, 'room.handle')}</button>
                    ) : active.thread ? (
                        <button onClick={() => open(active)}>{t(lang, 'inbox.openThread')}</button>
                    ) : null}
                </aside>
            )}
            <ul className="room-sr">
                {scene.figures.map(f => (
                    <li key={f.key}>{describe(f)}</li>
                ))}
                {scene.overflow > 0 && <li>+{scene.overflow}</li>}
            </ul>
        </section>
    );
}
function Output({ thread, id, title }: { thread: string; id: string; title: string }) {
    const [text, show] = useState('');
    return (
        <>
            <button
                onClick={() => window.coop.workAction(thread, id, 'output').then(show, e => show(String(e)))}
            >
                {title}
            </button>
            {text && <pre>{text}</pre>}
        </>
    );
}
