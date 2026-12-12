// Self-contained so the same geometry check can run in a browser fixture.
export function sidebarOverflow() {
    const aside = document.querySelector('aside')!,
        bounds = aside.getBoundingClientRect(),
        errors: string[] = [];
    for (const el of Array.from(
        aside.querySelectorAll<HTMLElement>('button,a,summary,input,select,textarea,[tabindex]'),
    )) {
        const r = el.getBoundingClientRect(),
            nav = el.closest('nav,.quota-nav')?.getBoundingClientRect();
        if (
            !el.checkVisibility() ||
            !r.width ||
            !r.height ||
            (nav && (r.bottom <= nav.top || r.top >= nav.bottom))
        )
            continue;
        if (el.closest('.workspace-pages')) {
            const text = document.createRange();
            text.selectNodeContents(el);
            const ink = text.getBoundingClientRect(),
                css = getComputedStyle(el);
            if (
                ink.left < r.left + parseFloat(css.paddingLeft) - 1 ||
                ink.right > r.right - parseFloat(css.paddingRight) + 1
            )
                errors.push('sidebar label: ' + el.innerText);
        }
        if (
            r.left < Math.max(0, bounds.left) - 1 ||
            r.right > Math.min(innerWidth, bounds.right) + 1 ||
            Math.max(r.top, nav?.top ?? r.top) < Math.max(0, bounds.top) - 1 ||
            Math.min(r.bottom, nav?.bottom ?? r.bottom) > Math.min(innerHeight, bounds.bottom) + 1
        )
            errors.push('aside: ' + el.innerText);
    }
    return errors;
}

export function visibleThreadCount() {
    const nav = document.querySelector('aside nav')!,
        b = nav.getBoundingClientRect();
    return Array.from(nav.querySelectorAll('button.thread')).filter(el => {
        const r = el.getBoundingClientRect();
        return (
            r.height > 0 &&
            r.top >= Math.max(0, b.top) &&
            r.bottom <= Math.min(innerHeight, b.bottom) &&
            r.left >= b.left &&
            r.right <= b.right
        );
    }).length;
}
