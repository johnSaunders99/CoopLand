import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useT } from '../language';
import { sentSource, type Original, type MediaPart, type Source } from './source';
import { Review } from './review';
import type { Event } from '../../shared/types';

function createGallery(launch: (items: Source[], index: number, expected?: string) => void) {
    const sources = new Set<Source>();
    return {
        register(item: Source) {
            sources.add(item);
            return () => {
                sources.delete(item);
            };
        },
        open(item: Source, expected?: string) {
            const items = Array.from(new Map([...sources].map(s => [s.identity, s])).values());
            const index = items.findIndex(s => s.identity === item.identity);
            if (index >= 0) launch(items, index, expected);
        },
    };
}

export const Gallery = createContext<ReturnType<typeof createGallery> | null>(null);
export type Destination = {
    council?: (original: Original, finishReview: () => void) => void;
    recipient: string;
    support?: boolean;
    add: (part: MediaPart) => void;
};

export function MediaScope({
    target,
    destination,
    children,
}: {
    target: string;
    destination?: Destination;
    children: React.ReactNode;
}) {
    const [session, set] = useState<{ target: string; items: Source[]; index: number; expected?: string }>();
    const gallery = useMemo(
        () => createGallery((items, index, expected) => set({ target, items, index, expected })),
        [target],
    );
    useEffect(() => set(undefined), [target]);
    return (
        <Gallery.Provider value={destination ? gallery : null}>
            {children}
            {session && destination && session.target === target && (
                <Review {...session} {...destination} close={() => set(undefined)} />
            )}
        </Gallery.Provider>
    );
}

function SentAction({ source }: { source: Source }) {
    const gallery = useContext(Gallery);
    useEffect(() => gallery?.register(source), [gallery, source]);
    if (!gallery || !('name' in source)) return null;
    return (
        <button type="button" onClick={() => gallery.open(source)}>
            {source.name}
        </button>
    );
}

export function SentActions({ thread, turn, names }: { thread: string; turn: string; names: string[] }) {
    const gallery = useContext(Gallery);
    const t = useT();
    const items = useMemo(
        () => names.map((name, i) => sentSource(thread, turn, name, i)),
        [thread, turn, names],
    );
    if (!gallery || !items.length) return null;
    return (
        <div className="media-history">
            <small>
                {t('media.history')} · {t('media.open')}
            </small>
            {items.map(s => (
                <SentAction key={s.identity} source={s} />
            ))}
        </div>
    );
}

// Older segments are read-only and may be collapsed. Register their archived
// attachments without loading any bytes until the user picks a version.
export function RelayImages({ events, thread }: { events?: Event[]; thread: string }) {
    const t = useT();
    const rows = useMemo(
        () =>
            events?.filter(
                e => e.kind === 'message.done' && e.turnId && e.data.role === 'user' && e.data.images?.length,
            ),
        [events],
    );
    if (!useContext(Gallery) || !rows?.length) return null;
    return (
        <details className="media-history">
            <summary>
                {t('media.history')} · {t('attach.images')}
            </summary>
            {rows.map(e => (
                <SentActions key={e.seq} thread={thread} turn={e.turnId!} names={e.data.images} />
            ))}
        </details>
    );
}
