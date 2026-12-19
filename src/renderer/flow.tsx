import { StatusBadge, toneOfReceipt } from './status-badge';
import React, { useEffect, useRef, useState } from 'react';
import { actionable, type Preview, type Receipt } from '../shared/flow';
import { tr } from '../shared/i18n';
import './flow.css';

export function Reveal({ thread, path }: { thread: string; path: string }) {
    const [note, setNote] = useState('');
    async function show() {
        setNote('');
        try {
            const { revealed } = await window.coop.reveal(thread, path);
            if (revealed === 'parent') setNote(tr('flow.parent'));
        } catch {
            setNote(tr('flow.outside'));
        }
    }
    const title = tr('flow.reveal', { path });
    return (
        <>
            <button type="button" className="reveal-file" aria-label={title} title={title} onClick={show}>
                <span aria-hidden="true">↗</span>
            </button>
            {note && <small role="status">{note}</small>}
        </>
    );
}

export function ChangesPreview({ value, thread }: { value?: Preview; thread?: string }) {
    if (!value) return null;
    return (
        <div className="change-preview">
            <small>{tr('flow.preview')}</small>
            {value.files.map((f, i) => (
                <section key={i}>
                    <b>
                        {f.path}
                        {f.movePath && ' → ' + f.movePath}
                    </b>{' '}
                    · {tr('flow.kind.' + f.kind)}
                    {thread && <Reveal thread={thread} path={f.path} />}
                    {f.note && <small>{tr('flow.' + f.note)}</small>}
                    {!!f.lines.length && (
                        <pre>
                            {f.lines.map((l, j) => (
                                <span
                                    key={j}
                                    className={
                                        l.t === '+' ? 'add diff-add' : l.t === '-' ? 'del diff-del' : ''
                                    }
                                >
                                    {l.t + l.s + '\n'}
                                </span>
                            ))}
                        </pre>
                    )}
                    {f.truncated && <small>{tr('provider.truncated')}</small>}
                </section>
            ))}
            {value.truncated && <small>{tr('provider.truncated')}</small>}
        </div>
    );
}

export function ReceiptLabel({ value }: { value?: Receipt }) {
    return value ? (
        <StatusBadge
            small
            className={'delivery-label ' + value.state}
            {...toneOfReceipt(value.state)}
            label={tr('flow.' + value.state)}
        />
    ) : null;
}

type ControlProps = { value?: Receipt; island: string; act: (fn: () => Promise<unknown>) => Promise<void> };
export function ReceiptControls({ value: r, island, act }: ControlProps) {
    const [confirming, setConfirming] = useState<string>(),
        dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        if (confirming === r?.id) dialog.current?.showModal();
    }, [confirming, r?.id]);
    if (!r) return null;
    return (
        <div className="delivery-controls">
            <ReceiptLabel value={r} />
            {actionable(r) && (
                <>
                    <button onClick={() => setConfirming(r.id)}>{tr('flow.resend')}</button>
                    <button onClick={() => act(() => window.coop.receipt(r.id, { action: 'dismiss' }))}>
                        {tr('flow.dismiss')}
                    </button>
                    {confirming === r.id && (
                        <dialog
                            ref={dialog}
                            onCancel={() => setConfirming(undefined)}
                            aria-label={tr('flow.resend')}
                        >
                            <p>
                                {tr(r.state === 'uncertain' ? 'flow.duplicate' : 'flow.sendNow', { island })}
                            </p>
                            <button autoFocus onClick={() => setConfirming(undefined)}>
                                {tr('tray.cancel')}
                            </button>
                            <button
                                onClick={() => {
                                    setConfirming(undefined);
                                    void act(() =>
                                        window.coop.receipt(r.id, { action: 'resend', confirmed: true }),
                                    );
                                }}
                            >
                                {tr('flow.resend')}
                            </button>
                        </dialog>
                    )}
                </>
            )}
        </div>
    );
}
