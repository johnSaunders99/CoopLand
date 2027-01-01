import React, { useCallback, useSyncExternalStore } from 'react';
import { draftText, type DraftDisk } from './draft-text';
import { Hint } from '../status-badge';
import { tr } from '../../shared/i18n';
import { SlashInput } from '../slash-input';
import type { ChatImage, CodeQuote } from '../../shared/attachments';

export type DraftPart =
    | { image: ChatImage; path?: string }
    | { quote: CodeQuote; thread: string }
    | { file: { name: string; size?: number; text?: string; path?: string }; thread?: string };
const empty: readonly DraftPart[] = [];

// One per App. The composer can unmount or change threads while a create/send
// is in flight. Only the text box and its submit button subscribe to keystrokes.
export function createDrafts(disk?: DraftDisk) {
    const parts = new Map<string, readonly DraftPart[]>();
    const listeners = new Set<() => void>();
    const keyListeners = new Map<string, Set<() => void>>();
    const subscribers = (key: string) => {
        let set = keyListeners.get(key);
        if (!set) keyListeners.set(key, (set = new Set()));
        return set;
    };
    const notify = (...keys: string[]) => {
        listeners.forEach(f => f());
        for (const key of new Set(keys)) keyListeners.get(key)?.forEach(f => f());
    };
    const text = draftText(disk, notify);
    return {
        ...text,
        subscribe(f: () => void) {
            listeners.add(f);
            return () => {
                listeners.delete(f);
            };
        },
        // Composer components only need their own draft. Other consumers keep the
        // original global subscription contract above.
        subscribeKey(key: string, f: () => void) {
            const set = subscribers(key);
            set.add(f);
            return () => {
                set.delete(f);
                if (!set.size) keyListeners.delete(key);
            };
        },
        parts: (key: string) => parts.get(key) ?? empty,
        attach(key: string, ...more: DraftPart[]) {
            parts.set(key, [...(parts.get(key) ?? empty), ...more]);
            notify(key);
        },
        detach(key: string, removed: readonly DraftPart[]) {
            const remaining = parts.get(key)?.filter(p => !removed.includes(p));
            if (remaining?.length) parts.set(key, remaining);
            else parts.delete(key);
            notify(key);
        },
        append(key: string, more: string) {
            const existing = text.read(key);
            text.write(key, existing ? existing + '\n\n' + more : more);
        },
        move(from: string, to: string, keepSourceIfOccupied = false) {
            const value = text.read(from);
            const extra = parts.get(from);
            if (
                from === to ||
                (!value && !extra && !text.recovery(from) && !text.composing(from)) ||
                ((text.read(to) || parts.has(to) || text.recovery(to)) && (keepSourceIfOccupied || extra))
            )
                return;
            text.moveText(from, to);
            if (extra) {
                parts.set(to, extra);
                parts.delete(from);
            }
            notify(from, to);
        },
        remove(key: string, sent?: string, revision?: number) {
            if (sent !== undefined) {
                if (text.read(key) === sent && (revision === undefined || revision === text.revision(key)))
                    text.write(key, '');
                return;
            }
            const hadParts = parts.delete(key);
            if (text.erase(key) || hadParts) notify(key);
        },
    };
}

export function useDraftParts(drafts: ReturnType<typeof createDrafts>, key: string) {
    const subscribe = useCallback((f: () => void) => drafts.subscribeKey(key, f), [drafts, key]);
    return useSyncExternalStore(subscribe, () => drafts.parts(key));
}

type DraftProps = {
    drafts: ReturnType<typeof createDrafts>;
    draftKey: string;
    submit: (value: string) => void;
};
function useDraft(drafts: DraftProps['drafts'], key: string) {
    const subscribe = useCallback((f: () => void) => drafts.subscribeKey(key, f), [drafts, key]);
    return useSyncExternalStore(subscribe, () => drafts.read(key));
}

export function DraftNotice({ drafts, draftKey: key }: Pick<DraftProps, 'drafts' | 'draftKey'>) {
    const subscribe = useCallback((f: () => void) => drafts.subscribeKey(key, f), [drafts, key]);
    const issue = useSyncExternalStore(subscribe, () => drafts.issue(key));
    const original = useSyncExternalStore(subscribe, () => drafts.recovery(key));
    const different = useSyncExternalStore(
        subscribe,
        () => !!original && !!drafts.read(key) && drafts.read(key) !== original.text,
    );
    return (
        <>
            {issue && (
                <Hint role="alert" tone="error">
                    {tr(issue === 'private' ? 'r5Draft.private' : 'r5Draft.saveError')}
                </Hint>
            )}
            {original && (
                <Hint role="status" tone="soft">
                    {tr(
                        (
                            {
                                unsent: 'r5Draft.unsent',
                                unknown: 'r5Draft.unknown',
                                failed: 'r5Draft.failed',
                                interrupted: 'r5Draft.interrupted',
                                held: 'r5Draft.held',
                            } as const
                        )[original.state],
                    )}{' '}
                    <button type="button" onClick={() => drafts.restore(key)}>
                        {tr(different ? 'r5Draft.swap' : 'r5Draft.restore')}
                    </button>{' '}
                    <button type="button" onClick={() => drafts.dismiss(key)}>
                        {tr('r5Draft.dismiss')}
                    </button>
                </Hint>
            )}
        </>
    );
}

export const DraftInput = React.memo(function DraftInput({
    drafts,
    draftKey,
    submit,
    ...props
}: DraftProps & Omit<React.ComponentProps<typeof SlashInput>, 'send' | 'value'>) {
    const value = useDraft(drafts, draftKey);
    React.useLayoutEffect(() => () => drafts.leave(draftKey), [drafts, draftKey]);
    // Read the store at send time so a fast keystroke cannot submit an older value.
    return (
        <SlashInput
            key={drafts.input(draftKey)}
            {...props}
            value={value}
            send={() => submit(drafts.read(draftKey))}
        />
    );
});

export const SendButton = React.memo(function SendButton({
    drafts,
    draftKey,
    submit,
    disabled,
    hasExtras,
    title,
    children,
    label,
    sendIcon,
}: DraftProps & {
    disabled: boolean;
    hasExtras?: boolean;
    title?: string;
    children?: React.ReactNode;
    label?: string;
    sendIcon?: boolean;
}) {
    const subscribe = useCallback((f: () => void) => drafts.subscribeKey(draftKey, f), [drafts, draftKey]);
    // Only the empty/non-empty edge changes the button; typing itself only updates DraftInput.
    const empty = useSyncExternalStore(subscribe, () => !drafts.read(draftKey).trim());
    return (
        <button
            className="primary"
            title={title}
            disabled={disabled || (empty && !hasExtras)}
            onClick={() => submit(drafts.read(draftKey))}
        >
            {sendIcon && (
                <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                >
                    <path d="M8 14V2M2 8l6-6 6 6" />
                </svg>
            )}
            {sendIcon && ' '}
            {label !== undefined ? label : children}
        </button>
    );
});
