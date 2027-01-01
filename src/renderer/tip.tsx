import React, { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Only the most recent trigger owns a tip, even when keyboard focus and the pointer differ.
let dismissActive: (() => void) | undefined;

// Keep the trigger in its original layout. Native dialogs are in the top layer, above body portals.
export function Tip({
    text,
    children,
}: {
    text: string;
    children: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
}) {
    const id = useId();
    const [target, setTarget] = useState<{ el: HTMLElement; pending: boolean }>();
    const anchor = target && !target.pending ? target.el : undefined;
    const close = () => setTarget(undefined);
    useEffect(() => {
        if (!target) return;
        dismissActive?.();
        dismissActive = close;
        const timer = target.pending
            ? window.setTimeout(() => setTarget({ el: target.el, pending: false }), 400)
            : undefined;
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (!target.pending) {
                e.preventDefault();
                e.stopPropagation();
            }
            close();
        };
        document.addEventListener('keydown', escape, true);
        return () => {
            clearTimeout(timer);
            if (dismissActive === close) dismissActive = undefined;
            document.removeEventListener('keydown', escape, true);
        };
    }, [target]);
    const props = children.props;
    const trigger = cloneElement<React.HTMLAttributes<HTMLElement>>(children, {
        'aria-describedby': [props['aria-describedby'], anchor && id].filter(Boolean).join(' ') || undefined,
        'aria-description': anchor ? undefined : text,
        onMouseEnter(e) {
            props.onMouseEnter?.(e);
            if (!anchor) setTarget({ el: e.currentTarget, pending: true });
        },
        onMouseLeave(e) {
            props.onMouseLeave?.(e);
            close();
        },
        onFocus(e) {
            props.onFocus?.(e);
            if (e.target.matches(':focus-visible')) {
                setTarget({ el: e.currentTarget, pending: false });
            }
        },
        onBlur(e) {
            props.onBlur?.(e);
            close();
        },
        onClick(e) {
            props.onClick?.(e);
            close();
        },
    });
    return (
        <>
            {trigger}
            {anchor &&
                createPortal(
                    <Tooltip id={id} anchor={anchor} text={text} />,
                    anchor.closest('dialog') ?? document.body,
                )}
        </>
    );
}
function Tooltip({ id, anchor, text }: { id: string; anchor: HTMLElement; text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const tip = ref.current!;
        const place = () => {
            const rect = anchor.getBoundingClientRect();
            const x = rect.left + (rect.width - tip.offsetWidth) / 2;
            const y = rect.top - tip.offsetHeight - 6;
            tip.style.left = Math.max(8, Math.min(x, innerWidth - tip.offsetWidth - 8)) + 'px';
            tip.style.top =
                Math.max(8, y >= 8 ? y : Math.min(rect.bottom + 6, innerHeight - tip.offsetHeight - 8)) +
                'px';
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [text, anchor]);
    return (
        <div ref={ref} id={id} className="tip" role="tooltip">
            {text}
        </div>
    );
}
