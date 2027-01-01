import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { imageUrl, type ChatImage } from '../shared/attachments';
import { tr } from '../shared/i18n';
import { canOpenFile, canTrashFile, type FileAction } from '../shared/project-view';

export type ImageHandler = (image: ChatImage, path: string) => void;
export function ImageView({
    image,
    path,
    attachImage,
}: {
    image: ChatImage;
    path: string;
    attachImage?: ImageHandler;
}) {
    const [size, setSize] = useState<{ w: number; h: number }>();
    const [zoom, setZoom] = useState<number>(),
        [failed, setFailed] = useState(false);
    const img = useRef<HTMLImageElement>(null);
    const src = useMemo(() => imageUrl(image), [image]);
    const adjust = (factor: number) => {
        const el = img.current;
        if (!el || !size) return;
        const z = zoom ?? el.clientWidth / size.w;
        setZoom(Math.min(16, Math.max(0.01, z * factor)));
    };
    if (failed)
        return (
            <p className="panel-note" role="alert">
                {tr('panel.badImage')}
            </p>
        );
    return (
        <>
            <div className="files-tools image-tools">
                <button aria-pressed={zoom === undefined} onClick={() => setZoom(undefined)}>
                    {tr('panel.fit')}
                </button>
                <button aria-pressed={zoom === 1} onClick={() => setZoom(1)}>
                    1:1
                </button>
                <button
                    title={tr('panel.zoomOut')}
                    aria-label={tr('panel.zoomOut')}
                    disabled={!size || zoom === 0.01}
                    onClick={() => adjust(0.8)}
                >
                    −
                </button>
                {zoom !== undefined && <span>{Math.round(zoom * 100)}%</span>}
                <button
                    title={tr('panel.zoomIn')}
                    aria-label={tr('panel.zoomIn')}
                    disabled={!size || zoom === 16}
                    onClick={() => adjust(1.25)}
                >
                    +
                </button>
                {attachImage && (
                    <button
                        className="primary"
                        disabled={!size}
                        data-testid="file-attach"
                        onClick={() => attachImage(image, path)}
                    >
                        {tr('panel.attach')}
                    </button>
                )}
            </div>
            <div className="file-canvas">
                <img
                    ref={img}
                    data-testid="file-image"
                    src={src}
                    alt={path}
                    draggable={false}
                    className={zoom === undefined ? 'fit' : ''}
                    onError={() => setFailed(true)}
                    onLoad={e =>
                        setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                    }
                    style={size && zoom !== undefined ? { width: size.w * zoom } : undefined}
                />
            </div>
            {size && (
                <small className="file-dimensions">
                    {size.w} × {size.h} px
                </small>
            )}
        </>
    );
}

export type MenuTarget = { path: string; x: number; y: number; opener: HTMLElement };
export type ShowMenu = (
    e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    path: string,
) => void;
export function menuTarget(
    e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    path: string,
) {
    e.preventDefault();
    const opener = e.type === 'keydown' && e.target instanceof HTMLElement ? e.target : e.currentTarget;
    const rect = opener.getBoundingClientRect();
    if (e.type === 'contextmenu' && 'clientX' in e && (e.clientX || e.clientY))
        return { path, x: e.clientX, y: e.clientY, opener };
    return { path, x: rect.left, y: rect.bottom, opener };
}

export function FileMenu({
    target,
    close,
    run,
}: {
    target: MenuTarget;
    close: () => void;
    run: (action: FileAction) => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const actions: FileAction[] = ['reveal'];
    if (canOpenFile(target.path)) {
        actions.push('open');
        if (window.coop.platform === 'win32') actions.push('openWith');
    }
    if (canTrashFile(target.path)) actions.push('trash');
    const dismiss = () => {
        close();
        target.opener.focus({ preventScroll: true });
    };
    useLayoutEffect(() => {
        const m = ref.current!;
        m.style.left = Math.max(6, Math.min(target.x, window.innerWidth - m.offsetWidth - 6)) + 'px';
        m.style.top = Math.max(6, Math.min(target.y, window.innerHeight - m.offsetHeight - 6)) + 'px';
        m.querySelector('button')?.focus({ preventScroll: true });
    }, [target]);
    useEffect(() => {
        const outside = (e: PointerEvent) => {
            if (!ref.current?.contains(e.target as Node)) close();
        };
        window.addEventListener('pointerdown', outside, true);
        window.addEventListener('resize', close);
        return () => {
            window.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('resize', close);
        };
    }, [close]);
    // The narrow panel is a CSS containment context. Place the menu relative to the whole window.
    return createPortal(
        <div
            ref={ref}
            role="menu"
            className="file-menu"
            aria-label={target.path}
            onBlur={e => {
                if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) close();
            }}
            onKeyDown={e => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    dismiss();
                    return;
                }
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
                e.preventDefault();
                const buttons = Array.from(e.currentTarget.querySelectorAll('button')),
                    n = buttons.length;
                const i = buttons.indexOf(e.target as HTMLButtonElement);
                buttons[
                    e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? n - 1
                          : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
                ].focus();
            }}
        >
            <strong title={target.path}>{target.path.split('/').pop()}</strong>
            {actions.map(action => (
                <button
                    key={action}
                    role="menuitem"
                    data-testid={'file-' + action}
                    className={action === 'trash' ? 'danger' : undefined}
                    onClick={() => {
                        dismiss();
                        run(action);
                    }}
                >
                    {tr('panel.' + action)}
                </button>
            ))}
        </div>,
        document.body,
    );
}
