import React, { useSyncExternalStore } from 'react';
import { SlashInput } from '../slash-input';

// One per App. The composer can unmount or change threads while a create/send
// is in flight. Only the text box and its submit button subscribe to keystrokes.
export function createDrafts() {
    const values = new Map<string, string>();
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach(f => f());
    return {
        subscribe(f: () => void) {
            listeners.add(f);
            return () => {
                listeners.delete(f);
            };
        },
        read: (key: string) => values.get(key) ?? '',
        write(key: string, value: string) {
            values.set(key, value);
            notify();
        },
        move(from: string, to: string, keepSourceIfOccupied = false) {
            const value = values.get(from);
            if (from === to || value == null || (values.get(to) && keepSourceIfOccupied)) return;
            if (!values.get(to)) values.set(to, value);
            values.delete(from);
            notify();
        },
        remove(key: string, sent?: string) {
            if (sent !== undefined && values.get(key) !== sent) return;
            if (values.delete(key)) notify();
        },
    };
}

type DraftProps = {
    drafts: ReturnType<typeof createDrafts>;
    draftKey: string;
    submit: (value: string) => void;
};
function useDraft(drafts: DraftProps['drafts'], key: string) {
    return useSyncExternalStore(drafts.subscribe, () => drafts.read(key));
}

export function DraftInput({
    drafts,
    draftKey,
    submit,
    ...props
}: DraftProps & Omit<React.ComponentProps<typeof SlashInput>, 'send' | 'value'>) {
    const value = useDraft(drafts, draftKey);
    return <SlashInput {...props} value={value} send={() => submit(value)} />;
}

export function SendButton({
    drafts,
    draftKey,
    submit,
    disabled,
    title,
    children,
}: DraftProps & { disabled: boolean; title?: string; children: React.ReactNode }) {
    const value = useDraft(drafts, draftKey);
    return (
        <button
            className="primary"
            title={title}
            disabled={disabled || !value.trim()}
            onClick={() => submit(value)}
        >
            {children}
        </button>
    );
}
