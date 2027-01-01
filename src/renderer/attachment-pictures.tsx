import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { imageBytes, imageUrl, type ChatImage } from '../shared/attachments';
import { byteSize } from '../shared/bytes';
import { tr } from '../shared/i18n';
import { ImageView } from './files-actions';
import './attachment-pictures.css';

// Use the file viewer's fit, 1:1 and zoom controls. The dialog lives outside the composer form.
export function FullPicture({ image, dismiss }: { image: ChatImage; dismiss: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current;
        if (el && !el.open) el.showModal();
    }, []);
    if (typeof document === 'undefined') return null;
    return createPortal(
        <dialog
            ref={dialog}
            className="picture-full"
            aria-label={image.name}
            onCancel={e => e.stopPropagation()}
            onClose={e => {
                e.stopPropagation();
                dismiss();
            }}
            onKeyDown={e => e.stopPropagation()}
            onClick={e => {
                e.stopPropagation();
                if (e.target === e.currentTarget) e.currentTarget.close();
            }}
        >
            <div className="picture-name">
                <span title={image.name}>{image.name}</span>
                <small>{byteSize(imageBytes(image))}</small>
            </div>
            <ImageView image={image} path={image.name} />
            <button
                type="button"
                className="picture-dismiss"
                aria-label={tr('chat.close')}
                title={tr('chat.close')}
                onClick={() => dialog.current?.close()}
            >
                ×
            </button>
        </dialog>,
        document.body,
    );
}

export function Thumbnail({
    image,
    open,
    failed,
    alt,
    busy,
}: {
    image: ChatImage;
    open: () => void;
    failed?: () => void;
    alt?: string;
    busy?: boolean;
}) {
    const src = useMemo(() => imageUrl(image), [image]);
    return (
        <button type="button" title={image.name} className="picture-preview" aria-busy={busy} onClick={open}>
            <img alt={alt || image.name} src={src} decoding="async" draggable={false} onError={failed} />
        </button>
    );
}

export function Picture({ image }: { image: ChatImage }) {
    const [open, show] = useState(false);
    return (
        <>
            <Thumbnail image={image} open={() => show(true)} />
            {open && <FullPicture image={image} dismiss={() => show(false)} />}
        </>
    );
}

type SentProps = { thread: string; turn: string; names: string[]; group?: boolean };
export function SentImages(props: SentProps) {
    // Never show a previous turn's data while its replacement loads.
    return props.names.length ? <SentRow key={props.thread + ':' + props.turn} {...props} /> : null;
}

export function usePictureVisible<T extends HTMLElement>() {
    const row = useRef<T>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        if (!row.current || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(entries => setVisible(!!entries.at(-1)?.isIntersecting), {
            rootMargin: '100px 0px',
        });
        observer.observe(row.current);
        return () => observer.disconnect();
    }, []);
    return [row, visible] as const;
}

function SentRow({ thread, turn, names, group }: SentProps) {
    const [row, visible] = usePictureVisible<HTMLDivElement>();
    const [selected, select] = useState<number>();
    const [images, setImages] = useState<ChatImage[]>();
    const [error, setError] = useState(false);
    const wanted = visible || selected !== undefined;

    const fail = () => {
        select(undefined);
        setImages(undefined);
        setError(true);
    };
    useEffect(() => {
        if (!wanted || error) {
            setImages(undefined);
            return;
        }
        // Skip rows that just pass through during a fast scroll. Keep no transcript-wide base64 cache.
        let stale = false;
        const timer = setTimeout(async () => {
            try {
                const batch = await (group
                    ? window.coop.group.images(thread, turn)
                    : window.coop.chatImages(thread, turn));
                if (stale) return;
                if (batch.length !== names.length) fail();
                else setImages(batch);
            } catch {
                if (!stale) fail();
            }
        }, 80);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [thread, turn, wanted, error, names.length, group]);

    const current = selected !== undefined ? images?.[selected] : undefined;
    return (
        <div ref={row} className="sent-images" role="group" aria-label={tr('attach.images')}>
            {names.map((name, i) =>
                images ? (
                    <Thumbnail key={i} image={images[i]} open={() => select(i)} failed={fail} />
                ) : (
                    <button
                        type="button"
                        key={i}
                        className="picture-preview picture-placeholder"
                        title={error ? tr('panel.badImage') : name}
                        aria-label={error ? tr('files.refresh') + ' · ' + name : name}
                        aria-busy={wanted && !error}
                        onClick={() => {
                            setError(false);
                            select(i);
                        }}
                    >
                        {error ? (
                            <span>↻ {tr('files.refresh')}</span>
                        ) : (
                            <svg
                                aria-hidden="true"
                                width="20"
                                height="20"
                                viewBox="0 0 20 20"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.4"
                            >
                                <rect x="2" y="3" width="16" height="14" rx="3" />
                                <path d="m3 14 4-4 3 3 4-5 4 5" />
                                <circle cx="7" cy="7" r="1" />
                            </svg>
                        )}
                        <span>{name}</span>
                    </button>
                ),
            )}
            {current && <FullPicture image={current} dismiss={() => select(undefined)} />}
        </div>
    );
}
