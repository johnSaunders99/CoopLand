import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { removalPending, type Event, type Snapshot, type Thread } from '../../shared/types';
import { imageUrl } from '../../shared/attachments';
import { consistentOwner, deskTurn } from '../../shared/activity';
import { projectScene, resultSnapshot } from '../islands/model';
import { replyImagePath, replyRoot } from '../reply-image';
import { useT } from '../language';
import { mediaError, readOriginal, type Original, type Source } from './source';

type Arrival = Hit & { thread: Thread; island: string };
// Snapshot logs are immutable. Reuse the latest match across append-only deltas;
// log folding or a changed worktree root invalidates the cached answer.
type Hit = { source: Source; sources: Source[]; message: string; at: number };
const tails = new WeakMap<Event, { root: string; length: number; hit?: Hit }>();
function destinations(text: string) {
    const urls: string[] = [];
    let fence = '';
    for (const line of text.split('\n')) {
        const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (fence) {
            if (mark?.startsWith(fence)) fence = '';
            continue;
        }
        if (mark) {
            fence = mark;
            continue;
        }
        if (!line.includes('![') || /^(?:    |\t)/.test(line)) continue;
        const prose = line.replace(/(`+).*?\1/g, '');
        // Bound the match to one destination. Strip the optional title separately
        // so a malformed line of spaces cannot trigger nested backtracking.
        const pattern = /(?<!\\)!\[[^\[\]]*\]\(([^()\[\]]+)\)/g;
        for (const match of prose.matchAll(pattern)) {
            const raw = match[1].trim();
            const url = raw.replace(/ ["'][^"']*["']$/, '').trim();
            if (url) urls.push(url.startsWith('<') && url.endsWith('>') ? url.slice(1, -1) : url);
        }
    }
    return urls;
}
function newest(events: Event[], root: string, thread: string) {
    const last = events.at(-1);
    if (!root || !last) return;
    let hit: Hit | undefined;
    for (let n = events.length - 1; n >= 0; n--) {
        const e = events[n];
        const previous = tails.get(e);
        if (previous && previous.root === root && previous.length === n + 1) {
            hit = previous.hit;
            break;
        }
        if (
            e.kind !== 'message.done' ||
            e.data.role !== 'assistant' ||
            e.data.parent ||
            typeof e.data.text !== 'string' ||
            !e.data.text.includes('![')
        )
            continue;
        const paths = [
            ...new Set(
                destinations(e.data.text)
                    .map(url => replyImagePath(url, root))
                    .filter((path): path is string => !!path),
            ),
        ];
        if (!paths.length) continue;
        // Match the chat gallery identity, including older anonymous streamed replies.
        let key = e.turnId + ':' + e.data.id;
        if (!e.data.id) {
            let first = e.folded?.[0] ?? e.seq;
            for (let j = n - 1; j >= 0; j--) {
                const prev = events[j];
                if (prev.turnId !== e.turnId || prev.data.id !== e.data.id || prev.data.role !== 'assistant')
                    continue;
                if (prev.kind === 'message.done' && prev.data.text?.trim()) break;
                if (prev.kind === 'message.delta') first = prev.seq;
            }
            key += ':' + first;
        }
        const sources = paths.map(path => ({
            thread,
            path,
            identity: JSON.stringify([thread, key, root, path]),
        }));
        hit = { source: sources[sources.length - 1], sources, message: key, at: e.at };
        break;
    }
    tails.set(last, { root, length: events.length, hit });
    return hit;
}
export function threadResult(s: Snapshot, thread: Thread) {
    if (
        !s.logs[thread.id]?.length ||
        thread.archivedAt ||
        thread.council ||
        thread.relayTo ||
        removalPending(s.state, thread.id)
    )
        return;
    const { resultRows, attempt } = deskTurn(s, thread);
    if (!resultRows) return;
    const hit = newest(resultRows, replyRoot(s, thread), thread.id);
    if (!hit) return;
    const indexed = s.state.threads.find(t => t.id === thread.id);
    if (
        !indexed ||
        indexed.archivedAt ||
        indexed.relayTo ||
        indexed.council ||
        indexed.task !== thread.task ||
        indexed.assignment !== thread.assignment ||
        indexed.project !== thread.project ||
        indexed.island !== thread.island
    )
        return;
    if (resultRows.some(e => !consistentOwner(e, thread, attempt))) return;
    return hit;
}
// Choose the foreground before looking for images. A newer text-only
// conversation suppresses the map badge, not its neighbour's unread state.
function mapProjection(s: Snapshot, now: number) {
    return resultSnapshot(s, projectScene(s, now, now).actors);
}
export function newestResults(s: Snapshot | ReturnType<typeof resultSnapshot>, now = Date.now()) {
    const view = 'resultThreads' in s ? s : mapProjection(s, now);
    const rows: Arrival[] = [];
    for (const thread of view.resultThreads) {
        const result = threadResult(view, thread);
        if (!result) continue;
        const island = s.settings.islands.find(i => i.id === thread.island);
        if (island) rows.push({ ...result, thread, island: island.name });
    }
    return rows.sort((a, b) => b.at - a.at);
}
export function ResultGlyph({ size = 18 }: { size?: number }) {
    return (
        <svg
            aria-hidden="true"
            width={size}
            height={size}
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
        >
            <rect x="2" y="3" width="16" height="14" rx="3" />
            <circle cx="7" cy="8" r="1.4" />
            <path d="M3 15l4-4 3 3 4-5 4 5" />
        </svg>
    );
}
function Preview({ item, close, go }: { item: Arrival; close: () => void; go: (index: number) => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [source, choose] = useState(item.source);
    const [original, set] = useState<Original>();
    const [error, fail] = useState('');
    const t = useT();
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    useEffect(() => {
        let stale = false;
        void readOriginal(source).then(
            value => {
                if (!stale) set(value);
            },
            err => {
                if (!stale) fail(mediaError(err));
            },
        );
        return () => {
            stale = true;
        };
    }, [source]);
    return (
        <dialog
            ref={dialog}
            className="arrival-preview"
            aria-label={item.island}
            onKeyDown={e => e.stopPropagation()}
            onCancel={close}
        >
            <strong>
                {item.island} · {item.thread.title}
            </strong>
            {item.sources.length > 1 && (
                <label>
                    {t('media.target')}{' '}
                    <select
                        value={item.sources.indexOf(source)}
                        onChange={e => {
                            set(undefined);
                            fail('');
                            choose(item.sources[+e.target.value]);
                        }}
                    >
                        {item.sources.map((v, n) => (
                            <option key={v.identity} value={n}>
                                {'path' in v ? v.path : v.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {error ? (
                <p role="alert">{t(error)}</p>
            ) : original ? (
                <>
                    <img
                        src={imageUrl(original.image)}
                        alt={original.image.name}
                        onError={() => fail('panel.badImage')}
                    />
                    <small>
                        {original.image.name} · {original.version.slice(0, 12)}
                    </small>
                </>
            ) : (
                <p role="status">{t('checkpoint.loading')}</p>
            )}
            <div className="council-actions">
                <button className="primary" onClick={() => go(item.sources.indexOf(source))}>
                    {t('inbox.openThread')}
                </button>
                <button onClick={close}>{t('chat.close')}</button>
            </div>
        </dialog>
    );
}

// Portal into each keyed spot so map scrolling, scale and keyboard order all stay native.
// Fall back to a labeled row if the map cannot expose a spot.
function ResultBadge({ row, seen, show }: { row: Arrival; seen: boolean; show: () => void }) {
    const t = useT();
    const [spot, mount] = useState<HTMLElement>();
    const ref = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const map = ref.current?.closest('.delivery-map');
        if (!map) return;
        const hit = Array.from(map.querySelectorAll<HTMLElement>('.arch-hit')).find(
            b => b.dataset.testid === 'island-' + row.thread.island,
        );
        mount(hit?.parentElement ?? undefined);
    }, [row.thread.island]);
    const label = [seen ? t('attach.images') : t('media.arrival'), row.island, row.thread.title].join(' · ');
    return (
        <span ref={ref}>
            {spot ? (
                createPortal(
                    <button
                        className="arrival-badge"
                        data-new={!seen}
                        aria-label={label}
                        title={label}
                        onClick={show}
                    >
                        <ResultGlyph />
                    </button>,
                    spot,
                )
            ) : (
                <button onClick={show}>{label}</button>
            )}
        </span>
    );
}
export function Arrivals({
    s,
    open,
    seen,
    mark,
}: {
    s: Snapshot;
    open: (thread: Thread, message: string, index: number) => void;
    seen?: ReadonlyMap<string, string>;
    mark?: (id: string, key: string) => void;
}) {
    const [item, show] = useState<Arrival>();

    const [revision, wake] = useState(0);
    const { rows, deadline } = useMemo(() => {
        const view = mapProjection(s, Date.now());
        return { rows: newestResults(view), deadline: view.resultDeadline };
    }, [s, revision]);
    // The actor may switch back to its stand-in or sleep without any IPC.
    // Re-evaluate only at the projected boundary, never poll the journal.
    useEffect(() => {
        if (!rows.length || !Number.isFinite(deadline)) return;
        const timer = setTimeout(() => wake(n => n + 1), Math.max(1, deadline - Date.now()));
        return () => clearTimeout(timer);
    }, [rows, deadline]);
    const origin =
        item &&
        s.state.threads.find(x => x.id === item.thread.id && !x.archivedAt && !removalPending(s.state, x.id));
    if (!rows.length && !origin) return null;
    return (
        <div className="arrival-strip">
            {rows.map(row => (
                <ResultBadge
                    key={row.thread.island}
                    row={row}
                    seen={seen?.get(row.thread.id) === row.source.identity}
                    show={() => {
                        mark?.(row.thread.id, row.source.identity);
                        show(row);
                    }}
                />
            ))}
            {item && origin && (
                <Preview
                    item={item}
                    close={() => show(undefined)}
                    go={index => {
                        show(undefined);
                        open(origin, item.message, index);
                    }}
                />
            )}
        </div>
    );
}
