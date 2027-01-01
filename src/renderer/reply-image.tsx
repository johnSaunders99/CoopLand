import React, { useEffect, useState, useContext, useRef, useMemo } from 'react';
import { Gallery } from './media/scope';
import { mediaError, readOriginal, type Original } from './media/source';
import { imageBytes } from '../shared/attachments';
import { byteSize } from '../shared/bytes';
import { actionPath } from '../shared/project-view';
import { ownerOf } from '../shared/tasks';
import type { Snapshot, Thread } from '../shared/types';

import { FullPicture, Thumbnail, usePictureVisible } from './attachment-pictures';
import { useT } from './language';
import './reply-image.css';

// Match place() for delegated workers too. Never substitute the main project's
// same-named file for a reply from a worktree that has since been removed.
export function replyRoot({ state }: Snapshot, thread: Thread) {
    const project = state.projects.find(p => p.id === thread.project);
    if (!project) return '';
    const worktree = ownerOf(state, thread).a?.worktree;
    if (!worktree) return project.path;
    return worktree.state === 'removed' ? '' : worktree.folder;
}

// Markdown destinations are URI-encoded. Decode once, before checking separators
// and segments. Only a relative actionPath ever crosses files.image; projectFile
// independently enforces the live thread root and rejects redirects and links.
export function replyImagePath(url: string, root: string) {
    if (!root || url.length > 4096 * 12) return;
    let path: string;
    try {
        path = decodeURIComponent(url.split('#', 1)[0]);
    } catch {
        return;
    }
    if (path.startsWith('\\') || path !== path.trim() || /%[a-f\d]{2}/i.test(path)) return;
    if (/^file:\/\/\//i.test(path)) path = path.slice('file://'.length);
    path = path.replaceAll('\\', '/');
    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    const base = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
    const windows = /^[a-z]:\//i.test(base);
    if ((!windows && !base.startsWith('/')) || base.startsWith('//') || path.startsWith('//')) return;
    if (/^(?:[a-z]:)?\//i.test(path)) {
        const prefix = path.slice(0, base.length);
        if (windows ? prefix.toLowerCase() !== base.toLowerCase() : prefix !== base) return;
        path = path.slice(base.length);
    } else if (path.startsWith('./')) path = path.slice(2);
    if (!/\.(?:png|jpe?g|webp)$/i.test(path) || /\.(?:lnk|url)\//i.test(path)) return;
    return actionPath(path);
}

export function canRetryImage(error: string) {
    return error === 'replyImage.unavailable' || error === 'restore.fileChanged';
}

type Source = { thread: string; path: string; identity: string; alt?: string };
export function ReplyImage({ thread, path, identity, alt }: Source) {
    const t = useT();
    const [row, visible] = usePictureVisible<HTMLSpanElement>();
    const gallery = useContext(Gallery);
    const source = useMemo(() => ({ thread, path, identity }), [thread, path, identity]);
    useEffect(() => gallery?.register(source), [gallery, source]);
    const refresh = useRef(false);
    const [original, setOriginal] = useState<Original>();
    const image = original?.image;
    const [error, setError] = useState('');
    const [mode, setMode] = useState<'preview' | 'opening' | 'open'>('preview');
    const wanted = visible || mode !== 'preview';
    const name = alt || path.split('/').at(-1);
    useEffect(() => {
        if (!wanted || error) {
            setOriginal(undefined);
            return;
        }
        if (mode === 'open' || (mode === 'preview' && image)) return;
        let stale = false;
        const timer = setTimeout(
            async () => {
                try {
                    const next = await readOriginal(source, original?.version, refresh.current);
                    if (stale) return;
                    refresh.current = false;
                    setOriginal(next);
                    if (mode === 'opening') setMode('open');
                } catch (e) {
                    if (!stale) {
                        setMode('preview');
                        refresh.current = false;
                        setError(mediaError(e));
                    }
                }
            },
            mode === 'opening' ? 0 : 80,
        );
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [source, wanted, mode, original, error]);

    return (
        <span className="reply-image" ref={row}>
            {error ? (
                <span className="reply-image-note" role="status">
                    <b>{name}</b> {t(error)}
                    {canRetryImage(error) && (
                        <button
                            type="button"
                            onClick={() => {
                                if (error === 'restore.fileChanged') refresh.current = true;
                                setError('');
                            }}
                        >
                            ↻ {t('files.refresh')}
                        </button>
                    )}
                </span>
            ) : image ? (
                <Thumbnail
                    image={image}
                    alt={alt}
                    busy={mode === 'opening'}
                    open={() => setMode('opening')}
                    failed={() => {
                        setMode('preview');
                        setError('panel.badImage');
                    }}
                />
            ) : (
                <button
                    type="button"
                    className="picture-preview picture-placeholder"
                    aria-busy={wanted}
                    onClick={() => setMode('opening')}
                >
                    <span>{name}</span>
                </button>
            )}
            {original && !error && (
                <span className="media-caption">
                    <small>
                        {t('media.local')} · {original.version.slice(0, 12)} ·{' '}
                        {byteSize(imageBytes(original.image))}
                    </small>
                    {gallery && (
                        <button type="button" onClick={() => gallery.open(source, original.version)}>
                            {t('media.open')}
                        </button>
                    )}
                </span>
            )}
            {mode === 'open' && image && <FullPicture image={image} dismiss={() => setMode('preview')} />}
        </span>
    );
}
