import { modelLabel } from '../shared/model-name';
import { createDrafts } from './perf/drafts';
import { fileParts, imagesIn, isMedia } from './draft-attachments';
import { labelOf, mediaText } from './media/source';
import { audience, type DiscussionFiles, type Recipient, type SharedFile } from '../shared/attachments';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tr } from '../shared/i18n';
import { byteSize } from '../shared/bytes';
import { imageBytes, type CodeQuote } from '../shared/attachments';
import type { DraftPart } from './perf/drafts';
import { Picture } from './attachment-pictures';
import './attachments.css';

export function AttachButton({ add }: { add: (files: File[]) => void }) {
    const input = useRef<HTMLInputElement>(null);
    return (
        <>
            <input
                type="file"
                multiple
                hidden
                ref={input}
                data-testid="attach-input"
                onChange={e => {
                    const files = Array.from(e.currentTarget.files ?? []);
                    e.currentTarget.value = '';
                    if (files.length) add(files);
                }}
            />
            <button
                className="chip attach-open"
                data-testid="attach-open"
                type="button"
                title={tr('attach.add')}
                aria-label={tr('attach.add')}
                onClick={() => input.current?.click()}
            >
                <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                >
                    <path d="m19 12-7.8 7.8a5.6 5.6 0 0 1-8-8l9-9a3.8 3.8 0 0 1 5.4 5.4l-9 9a2 2 0 0 1-2.8-2.8l8-8" />
                </svg>
            </button>
        </>
    );
}

function fileSize(size?: number) {
    return size === undefined ? '' : size < 1024 ? size + ' B' : byteSize(size);
}
function partName(p: DraftPart) {
    return 'image' in p ? p.image.name : 'file' in p ? p.file.name : p.quote.path;
}
export function AttachmentTray({
    parts,
    recipient,
    support,
    busy,
    remove,
    revisit,
    reference,
    preview,
    discussion,
}: {
    parts: readonly DraftPart[];
    recipient: string;
    support?: boolean;
    busy: boolean;
    remove: (part: DraftPart) => void;
    revisit: (q: CodeQuote, thread: string) => void;
    discussion?: boolean;
    preview?: boolean;
    reference: (part: DraftPart, path: string) => void;
}) {
    if (!parts.length) return null;
    const hasImages = parts.some(p => 'image' in p);
    const paths = parts.some(p => 'file' in p && p.file.text === undefined);
    const switchToPath = (p: DraftPart, path?: string) =>
        !preview &&
        path && (
            <button type="button" title={path} onClick={() => reference(p, path)}>
                {tr('attach.pathOnly')}
            </button>
        );
    return (
        <section className="draft-parts" aria-label={tr('attach.title')}>
            <div className="parts-rows">
                {parts.map((p, j) => (
                    <div key={partName(p) + j} className="part">
                        {isMedia(p) ? (
                            <>
                                {'image' in p && <Picture image={p.image} />}
                                <details className="media-detail">
                                    <summary title={labelOf(p.media.source)}>
                                        {tr('media.' + p.media.delivery)} · {p.media.version.slice(0, 12)} ·{' '}
                                        {labelOf(p.media.source)}
                                    </summary>
                                    <pre>{mediaText(p.media)}</pre>
                                </details>
                                <small>{fileSize('image' in p ? imageBytes(p.image) : p.media.bytes)}</small>
                            </>
                        ) : 'image' in p ? (
                            <>
                                <Picture image={p.image} />
                                <div>
                                    <span title={p.image.name}>{p.image.name}</span>
                                    <small>{fileSize(imageBytes(p.image))}</small>
                                    {switchToPath(p, p.path)}
                                </div>
                            </>
                        ) : 'file' in p ? (
                            <details className="part-file">
                                <summary title={p.file.path || p.file.name}>{p.file.name}</summary>
                                <pre>{p.file.text ?? p.file.path}</pre>
                                {p.file.text !== undefined && switchToPath(p, p.file.path)}
                            </details>
                        ) : (
                            <details>
                                <summary title={p.quote.path}>
                                    {p.quote.path}:{p.quote.start}–{p.quote.end} {p.quote.note}
                                </summary>
                                <button type="button" onClick={() => revisit(p.quote, p.thread)}>
                                    {tr('files.openHere')}
                                </button>
                                <pre>{p.quote.text}</pre>
                            </details>
                        )}
                        {discussion && 'file' in p && p.file.text === undefined && (
                            <span className="path-detail">{p.file.path}</span>
                        )}
                        {!isMedia(p) && 'file' in p && (
                            <small>
                                {fileSize(p.file.size)}{' '}
                                {p.file.text === undefined ? tr('attach.reference') : tr('attach.text')}
                            </small>
                        )}
                        {!preview && (
                            <button
                                className="part-remove"
                                aria-label={tr('extra.remove') + ' ' + partName(p)}
                                type="button"
                                onClick={() => remove(p)}
                            >
                                ×
                            </button>
                        )}
                    </div>
                ))}
            </div>
            <div className="recipient" role="status" data-blocked={hasImages && (support === false || busy)}>
                {recipient}
                {!discussion &&
                    (hasImages || parts.some(isMedia)) &&
                    ' · ' +
                        (busy && hasImages
                            ? tr('attach.normalOnly')
                            : support === false
                              ? tr(hasImages ? 'attach.unsupported' : 'media.textOnly')
                              : support === true
                                ? tr('attach.supported')
                                : tr('attach.unknown'))}
                {paths && <div>{tr('attach.pathHint')}</div>}
            </div>
        </section>
    );
}

// Window-local drafts, separate from work chat. A late file read always completes under its original key.
const drafts = createDrafts();
const reading = new Set<string>();
const failed = new Map<string, { parts: readonly DraftPart[]; value: string }>();
export const useDiscussionText = (key: string) =>
    useSyncExternalStore(
        drafts.subscribe,
        () => drafts.read(key),
        () => drafts.read(key),
    );
export function useDiscussion(key: string, rows: Recipient[], tea = false) {
    const parts = useSyncExternalStore(
        drafts.subscribe,
        () => drafts.parts(key),
        () => drafts.parts(key),
    );
    const value = useDiscussionText(key);
    const [error, fail] = useState<{ key: string; message: string }>();
    const [consent, setConsent] = useState<{ key: string; parts: readonly DraftPart[]; signature: string }>();
    const images = imagesIn(parts);
    const signature = audience(rows, !!images.length);
    const files = parts.flatMap((p): SharedFile[] => {
        if (!('file' in p)) return [];
        const { name, path, text } = p.file;
        return [text === undefined ? { name, path: path! } : { name, text }];
    });
    const attachments: DiscussionFiles | undefined = parts.length ? { images, files } : undefined;
    const blocked = !!images.length && !!rows.length && rows.every(r => r.images === false);
    useEffect(() => setConsent(undefined), [key, signature, parts]);
    const confirmed = consent?.key === key && consent.parts === parts && consent.signature === signature;
    const waiting = useSyncExternalStore(
        drafts.subscribe,
        () => reading.has(key),
        () => false,
    );
    const ready = !waiting && (!parts.length || (!blocked && !!rows.length && (tea || confirmed)));
    const add = async (batch: File[]) => {
        if (reading.has(key)) {
            fail({ key, message: tr('polish.busy') });
            return;
        }
        setConsent(undefined);
        reading.add(key);
        drafts.write(key, drafts.read(key));
        fail(undefined);
        try {
            const items = await fileParts(drafts.parts(key), batch);
            if (tea && items.some(p => 'file' in p && p.file.text === undefined))
                throw Error(tr('share.noPath'));
            drafts.attach(
                key,
                ...items.map(p =>
                    tea
                        ? 'image' in p
                            ? { image: p.image }
                            : 'file' in p
                              ? { file: { ...p.file, path: undefined } }
                              : p
                        : p,
                ),
            );
        } catch (e) {
            fail({ key, message: e instanceof Error ? e.message : String(e) });
        } finally {
            reading.delete(key);
            drafts.write(key, drafts.read(key));
        }
    };
    const events = {
        onPaste: (e: React.ClipboardEvent) => {
            if (e.clipboardData.files.length) {
                e.preventDefault();
                void add(Array.from(e.clipboardData.files));
            }
        },
        onDragOver: (e: React.DragEvent) => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        },
        onDrop: (e: React.DragEvent) => {
            if (e.dataTransfer.files.length) {
                e.preventDefault();
                void add(Array.from(e.dataTransfer.files));
            }
        },
    };
    const clear = () => {
        drafts.detach(key, parts);
        drafts.remove(key, value);
        setConsent(undefined);
        fail(undefined);
    };
    const restore = () => {
        if (reading.has(key) || drafts.parts(key).length || drafts.read(key)) {
            failed.set(key, { parts, value });
            drafts.write(key, drafts.read(key));
            return;
        }
        drafts.attach(key, ...parts);
        drafts.write(key, value);
    };
    const retry = useSyncExternalStore(
        drafts.subscribe,
        () => failed.get(key),
        () => undefined,
    );
    const tray = (preview?: Recipient[]) => (
        <div className="discussion-files">
            {!preview && <AttachButton add={add} />}
            {retry && (
                <button
                    type="button"
                    disabled={waiting || !!value || !!parts.length}
                    onClick={() => {
                        failed.delete(key);
                        drafts.attach(key, ...retry.parts);
                        drafts.write(key, retry.value);
                    }}
                >
                    {tr('share.restore')}
                </button>
            )}
            {waiting && <small role="status">{tr('checkpoint.loading')}</small>}
            {error?.key === key && <small role="alert">{error.message}</small>}
            <AttachmentTray
                parts={parts}
                recipient=""
                busy={false}
                discussion
                preview={!!preview}
                remove={p => drafts.detach(key, [p])}
                revisit={() => {}}
                reference={(p, path) => {
                    const name = 'image' in p ? p.image.name : 'file' in p ? p.file.name : path;
                    drafts.detach(key, [p]);
                    drafts.attach(key, { file: { name, path } });
                }}
            />
            {!!parts.length && (
                <>
                    <div className="file-routes" role="status">
                        {(preview ?? rows).map(r => (
                            <div key={r.key}>
                                <b>{r.name}</b>{' '}
                                <span title={r.model}>{modelLabel(r.model) || tr('chat.defaultModel')}</span>{' '}
                                ·{' '}
                                {[
                                    tr('attach.text'),
                                    files.some(f => 'path' in f) && tr('attach.reference'),
                                    !!images.length &&
                                        tr(
                                            r.images === false
                                                ? 'share.noImage'
                                                : r.images === true
                                                  ? 'attach.images'
                                                  : 'share.checkImage',
                                        ),
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </div>
                        ))}
                    </div>
                    {!rows.length && !tea && <small role="alert">{tr('share.noSeat')}</small>}
                    {blocked && <small role="alert">{tr('attach.unsupported')}</small>}
                    {!tea && (
                        <label className="share-consent">
                            <input
                                type="checkbox"
                                data-testid="share-consent"
                                disabled={blocked || !rows.length}
                                checked={!!confirmed}
                                onChange={e =>
                                    setConsent(e.target.checked ? { key, parts, signature } : undefined)
                                }
                            />
                            {tr('share.confirm')}
                        </label>
                    )}
                </>
            )}
        </div>
    );
    return {
        events,
        ready,
        attachments,
        restore,
        discard: () => {
            failed.delete(key);
            clear();
        },
        confirmedFiles: attachments && confirmed ? { ...attachments, confirm: signature } : undefined,
        tray,
        clear,
        value,
        write: (v: string) => drafts.write(key, v),
    };
}
