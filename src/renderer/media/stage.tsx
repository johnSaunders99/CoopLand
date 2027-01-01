import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useT } from '../language';
import {
    clamp,
    difference,
    sameSize,
    selection,
    viewport,
    type Point,
    type Box,
    type Transform,
} from './compare';

type Mode = 'pair' | 'slide' | 'diff';
const zero = { x: 0, y: 0 };
function Pane({
    a,
    b,
    split,
    view,
    width,
    height,
    box,
    select,
    pan,
}: {
    a: ImageBitmap | HTMLCanvasElement;
    b?: ImageBitmap;
    split: number;
    view: Transform;
    width: number;
    height: number;
    box?: Box;
    select?: (value?: Box) => void;
    pan: (value: Point) => void;
}) {
    const ref = useRef<HTMLCanvasElement>(null);
    const start = useRef<Point>();
    const { x, y, scale } = view;
    useLayoutEffect(() => {
        const ctx = ref.current!.getContext('2d')!;
        ctx.imageSmoothingEnabled = scale < 1;
        const paint = (img: ImageBitmap | HTMLCanvasElement) => {
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(img, x, y, img.width * scale, img.height * scale);
        };
        paint(a);
        if (b) {
            ctx.save();
            ctx.beginPath();
            ctx.rect((width * split) / 100, 0, width, height);
            ctx.clip();
            paint(b);
            ctx.restore();
        }
    }, [a, b, x, y, scale, width, height, split]);
    const point = (e: React.PointerEvent) => {
        const r = e.currentTarget.getBoundingClientRect();
        return { x: ((e.clientX - r.left) * width) / r.width, y: ((e.clientY - r.top) * height) / r.height };
    };
    const update = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const p = point(e);
        if (select) select(selection(start.current, p, view, a));
        else {
            pan({ x: p.x - start.current.x, y: p.y - start.current.y });
            start.current = p;
        }
    };
    return (
        <div
            className="media-pane"
            data-select={!!select}
            style={{ width, height }}
            onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = point(e);
            }}
            onPointerMove={update}
            onPointerUp={e => {
                update(e);
                start.current = undefined;
            }}
            onLostPointerCapture={() => (start.current = undefined)}
        >
            <canvas ref={ref} width={width} height={height} />
            {b && <i style={{ left: split + '%' }} />}
            {box && (
                <span
                    style={{
                        left: x + box.x * scale,
                        top: y + box.y * scale,
                        width: box.width * scale,
                        height: box.height * scale,
                    }}
                />
            )}
        </div>
    );
}

export function Stage({
    a,
    b,
    active,
    box,
    select,
}: {
    a: ImageBitmap;
    b?: ImageBitmap;
    active: number;
    box?: Box;
    select: (box?: Box) => void;
}) {
    const t = useT();
    const ref = useRef<HTMLDivElement>(null);
    const [mode, setMode] = useState<Mode>('pair');
    const [size, resize] = useState({ width: 1, height: 1 });
    const [zoom, setZoom] = useState<number>();
    const [pan, setPan] = useState(zero);
    const [draw, setDraw] = useState(false);
    const [split, slide] = useState(50);
    const [diff, setDiff] = useState<{ image: HTMLCanvasElement; count: number } | null>();
    const paired = !!b && mode === 'pair';
    const frame = {
        width: Math.max(1, paired ? Math.floor((size.width - 4) / 2) : size.width),
        height: size.height,
    };
    const extent = { width: Math.max(a.width, b?.width ?? 0), height: Math.max(a.height, b?.height ?? 0) };
    const view = viewport(frame, extent, zoom, pan);
    const target = active && b ? b : a;
    const move = (delta: Point) => {
        const next = viewport(frame, extent, zoom, { x: pan.x + delta.x, y: pan.y + delta.y });
        setPan({
            x: next.x - (frame.width - extent.width * view.scale) / 2,
            y: next.y - (frame.height - extent.height * view.scale) / 2,
        });
    };
    function magnify(factor: number) {
        const value = Math.min(64, Math.max(0.01, view.scale * factor));
        setZoom(value);
        setPan({ x: (pan.x * value) / view.scale, y: (pan.y * value) / view.scale });
    }
    useLayoutEffect(() => {
        const el = ref.current!;
        const observer = new ResizeObserver(() => resize({ width: el.clientWidth, height: el.clientHeight }));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (mode !== 'diff' || !b) return;
        const control = new AbortController();
        difference(a, b, control.signal)
            .then(value => {
                if (!control.signal.aborted) setDiff(value);
            })
            .catch(() => {
                if (!control.signal.aborted) setDiff(null);
            });
        return () => {
            control.abort();
            setDiff(undefined);
        };
    }, [mode, a, b]);

    const pane = { ...frame, view, pan: move, split };
    const mark = { box, select: draw ? select : undefined };
    const equal = b && sameSize(a, b);
    return (
        <>
            <div className="media-tools">
                {b &&
                    (['pair', 'slide', 'diff'] as const).map(key => (
                        <button
                            type="button"
                            key={key}
                            disabled={key !== 'pair' && !equal}
                            aria-pressed={mode === key}
                            onClick={() => setMode(key)}
                        >
                            {t('media.' + key)}
                        </button>
                    ))}
                <button
                    type="button"
                    onClick={() => {
                        setZoom(undefined);
                        setPan(zero);
                    }}
                >
                    {t('panel.fit')}
                </button>
                <button
                    type="button"
                    onClick={() => {
                        setZoom(1);
                        setPan(zero);
                    }}
                >
                    1:1
                </button>
                <button type="button" aria-label={t('panel.zoomOut')} onClick={() => magnify(1 / 1.4)}>
                    −
                </button>
                <output>{Math.round(view.scale * 100)}%</output>
                <button type="button" aria-label={t('panel.zoomIn')} onClick={() => magnify(1.4)}>
                    +
                </button>
                <button type="button" aria-pressed={draw} onClick={() => setDraw(!draw)}>
                    {t('media.select')} {active ? 'B' : 'A'}
                </button>
                {(draw || box) && (
                    <button type="button" disabled={!box} onClick={() => select()}>
                        {t('media.clear')}
                    </button>
                )}
            </div>
            {b && !equal && <small>{t('media.unequal')}</small>}
            {mode === 'slide' && (
                <label className="media-split">
                    A
                    <input
                        type="range"
                        min={0}
                        max={100}
                        aria-label={t('media.slide')}
                        value={split}
                        onChange={e => slide(+e.target.value)}
                    />
                    B
                </label>
            )}
            {mode === 'diff' && (
                <small role="status">
                    {diff === null
                        ? t('panel.badImage')
                        : diff
                          ? t('media.changed', { count: diff.count })
                          : t('checkpoint.loading')}
                </small>
            )}
            <div
                className="media-stage"
                ref={ref}
                tabIndex={0}
                aria-label={t('media.keys')}
                onKeyDown={e => {
                    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
                    const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
                    if (!dx && !dy) return;
                    e.preventDefault();
                    if (!draw) return move({ x: -dx * 32, y: -dy * 32 });
                    const r = box ?? { x: 0, y: 0, width: 1, height: 1 };
                    const step = e.ctrlKey ? 10 : 1;
                    select(
                        e.shiftKey
                            ? {
                                  ...r,
                                  width: Math.max(1, clamp(r.width + dx * step, target.width - r.x)),
                                  height: Math.max(1, clamp(r.height + dy * step, target.height - r.y)),
                              }
                            : {
                                  ...r,
                                  x: clamp(r.x + dx * step, target.width - r.width),
                                  y: clamp(r.y + dy * step, target.height - r.height),
                              },
                    );
                }}
            >
                {mode === 'diff' ? (
                    diff && <Pane {...pane} a={diff.image} {...mark} />
                ) : (
                    <>
                        <Pane
                            {...pane}
                            a={a}
                            b={mode === 'slide' ? b : undefined}
                            {...(!paired || active === 0 ? mark : {})}
                        />
                        {paired && <Pane {...pane} a={b} {...(active === 1 ? mark : {})} />}
                    </>
                )}
            </div>
            <small className="media-info">
                {box && (
                    <b>
                        x={box.x}, y={box.y} · {box.width} × {box.height} px ·{' '}
                    </b>
                )}
                <span title={t('media.keys')}>{t('media.keys')}</span>
            </small>
        </>
    );
}
