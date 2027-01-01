import React, { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { imageBytes } from '../../shared/attachments';
import { byteSize } from '../../shared/bytes';
import { useT } from '../language';
import {
    labelOf,
    loadOriginal,
    mediaError,
    mediaPart,
    readOriginal,
    type Loaded,
    type Delivery,
    type Source,
} from './source';
import type { Destination } from './scope';
import type { Box } from './compare';
import { Stage } from './stage';
import './review.css';

function useVersion(source?: Source, expected?: string) {
    const [result, set] = useState<{ source: Source; value?: Loaded; error?: string }>();
    useEffect(() => {
        if (!source) return;
        let stale = false;
        let item: Loaded | undefined;
        loadOriginal(source, expected)
            .then(value => {
                if (stale) return value.bitmap.close();
                item = value;
                set({ source, value });
            })
            .catch(e => {
                if (!stale) set({ source, error: mediaError(e) });
            });
        return () => {
            stale = true;
            item?.bitmap.close();
            set(undefined);
        };
    }, [source, expected]);
    return source && result?.source === source ? result : undefined;
}

export function Review({
    items,
    index,
    expected,
    recipient,
    support,
    add,
    council,
    close,
}: Destination & {
    items: Source[];
    index: number;
    expected?: string;
    close: () => void;
}) {
    const t = useT();
    const dialog = useRef<HTMLDialogElement>(null);
    const [left, setLeft] = useState(index);
    const [right, setRight] = useState(-1);
    const [active, choose] = useState(0);
    const a = useVersion(items[left], left === index ? expected : undefined);
    const b = useVersion(items[right], right === index ? expected : undefined);
    // Switching the reply target must neither lose the annotation nor apply
    // it to the other version. Attachment consent is never restored.
    type Annotation = { box?: Box; note?: string };
    const [annotations, update] = useState<Record<number, Annotation>>({});
    const selected = active ? right : left;
    const { box, note = '' } = annotations[selected] ?? {};
    const annotate = (patch: Annotation) =>
        update(prev => ({ ...prev, [selected]: { ...prev[selected], ...patch } }));
    const [delivery, setDelivery] = useState<Delivery>('reference');
    const [error, fail] = useState('');
    const [busy, lock] = useState(false);
    const pending = useRef(false);
    const current = active ? b?.value : a?.value;
    const blocked = support === false && delivery !== 'reference';
    const destination = useRef({ add, recipient, council });
    destination.current = { add, recipient, council };
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => {
            el.close();
        };
    }, []);
    function reset(side: number) {
        choose(side);
        setDelivery('reference');
        fail('');
    }
    function picker(side: number, n: number, item: ReturnType<typeof useVersion>) {
        const letter = side ? 'B' : 'A';
        return (
            <div className="media-picker">
                <label>
                    {letter}
                    <select
                        value={n}
                        disabled={busy}
                        onChange={e => {
                            const next = +e.target.value;
                            if (next === (side ? left : right)) return;
                            if (side) setRight(next);
                            else setLeft(next);
                            if (active === side) reset(next === -1 ? 0 : side);
                            else fail('');
                        }}
                    >
                        {!!side && <option value={-1}>{t('media.second')}</option>}
                        {items.map((s, i) => (
                            <option key={s.identity} value={i} disabled={i === (side ? left : right)}>
                                {i + 1} · {labelOf(s)}
                            </option>
                        ))}
                    </select>
                </label>
                {n >= 0 && (
                    <small title={labelOf(items[n])}>
                        {item?.value
                            ? [
                                  item.value.version.slice(0, 12),
                                  item.value.bitmap.width + ' × ' + item.value.bitmap.height + ' px',
                                  byteSize(imageBytes(item.value.image)),
                              ].join(' · ')
                            : t(item?.error ?? 'checkpoint.loading')}
                    </small>
                )}
            </div>
        );
    }
    async function append(toCouncil = false) {
        if (!current || pending.current || (!toCouncil && blocked)) return;
        pending.current = true;
        lock(true);
        fail('');
        try {
            const part = toCouncil ? undefined : await mediaPart(current, delivery, note, box);
            if (!dialog.current?.open) return;
            await readOriginal(current.source, current.version);
            if (!dialog.current?.open) return;
            if (destination.current.recipient !== recipient) return fail('panel.changed');
            if (part) {
                destination.current.add(part);
                close();
            } else {
                if (!destination.current.council) return fail('panel.changed');
                destination.current.council(
                    { source: current.source, version: current.version, image: current.image },
                    close,
                );
            }
        } catch (e) {
            fail(mediaError(e));
        } finally {
            pending.current = false;
            lock(false);
        }
    }
    return createPortal(
        <dialog
            className="media-review"
            ref={dialog}
            aria-label={t('media.open')}
            onKeyDown={e => e.stopPropagation()}
            onCancel={e => {
                e.preventDefault();
                close();
            }}
        >
            <div className="media-head">
                <strong>{t('media.open')}</strong>
                <small>
                    {t('media.local')} · {t('media.history')}
                </small>
                <button type="button" aria-label={t('chat.close')} onClick={close}>
                    ×
                </button>
            </div>
            <div className="media-pickers">
                {picker(0, left, a)}
                {picker(1, right, b)}
            </div>
            {a?.value && (right === -1 || b?.value) ? (
                <Stage
                    key={left + ':' + right}
                    a={a.value.bitmap}
                    b={b?.value?.bitmap}
                    active={active}
                    box={box}
                    select={r => {
                        if (busy) return;
                        annotate({ box: r });
                        if (!r && delivery === 'crop') setDelivery('reference');
                    }}
                />
            ) : (
                <p role="status">{t(a?.error || b?.error || 'checkpoint.loading')}</p>
            )}
            <div className="media-compose">
                {right !== -1 && (
                    <label>
                        {t('media.target')}
                        <select value={active} disabled={busy} onChange={e => reset(+e.target.value)}>
                            <option value={0}>A</option>
                            <option value={1}>B</option>
                        </select>
                    </label>
                )}
                <input
                    aria-label={t('panel.note')}
                    placeholder={t('panel.note')}
                    maxLength={4000}
                    value={note}
                    disabled={busy}
                    onChange={e => annotate({ note: e.target.value })}
                />
                <select
                    disabled={busy}
                    aria-label={t('attach.title')}
                    value={delivery}
                    onChange={e => setDelivery(e.target.value as Delivery)}
                >
                    <option value="reference">{t('media.reference')}</option>
                    <option value="original" disabled={support === false}>
                        {t('media.original')}
                    </option>
                    <option value="crop" disabled={!box || support === false}>
                        {t('media.crop')}
                    </option>
                </select>
                <button
                    className="media-add"
                    type="button"
                    disabled={busy || blocked || !current || !!a?.error || !!b?.error}
                    onClick={() => void append()}
                >
                    {t('media.add')}
                </button>
                {council && (
                    <button
                        type="button"
                        data-testid="media-council"
                        disabled={busy || !current || !!a?.error || !!b?.error}
                        onClick={() => void append(true)}
                    >
                        {t('media.handoff')} · {active ? 'B' : 'A'}
                    </button>
                )}
            </div>
            <small role="status">
                {recipient} ·{' '}
                {t(
                    support === true
                        ? 'attach.supported'
                        : support === false
                          ? 'media.textOnly'
                          : 'attach.unknown',
                )}
            </small>
            {error && <strong role="alert">{t(error)}</strong>}
        </dialog>,
        document.body,
    );
}
