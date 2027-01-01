import { act, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { expect, vi } from 'vitest';
import { t } from '../../src/shared/i18n';

// Minimal ReactDOM host: keep the committed tree and button events, no layout or canvas painting.
export class Host extends EventTarget {
    ownerDocument = document;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    clientWidth = 1280;
    clientHeight = 800;
    nodeValue = '';
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
    ) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    get firstChild(): Host | null {
        return this.childNodes[0] ?? null;
    }
    get lastChild(): Host | null {
        return this.childNodes.at(-1) ?? null;
    }
    get textContent(): string {
        return this.nodeValue + this.childNodes.map(n => n.textContent).join('');
    }
    set textContent(text: string) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.nodeValue = text;
    }
    appendChild(n: Host) {
        this.insertBefore(n, null);
    }
    insertBefore(n: Host, before: Host | null) {
        n.parentNode?.removeChild(n);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
        n.parentNode = this;
    }
    removeChild(n: Host) {
        if (n.parentNode === this) n.parentNode = null;
        this.childNodes = this.childNodes.filter(x => x !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    getContext() {
        // Only town-draw is mocked; let the park's visible-scene clock run.
        return this.attrs['data-testid'] === 'town-map' ? {} : null;
    }
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return {};
    }
    focus() {}
    scrollIntoView() {}
    showModal() {}
    close() {}
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const child of this.childNodes) {
            const hit = child.find(match);
            if (hit) return hit;
        }
    }
    id(id: string) {
        return this.find(n => n.attrs['data-testid'] === id);
    }
    button(key: string) {
        return this.find(n => n.tagName === 'BUTTON' && n.textContent.includes(t('zh-TW', key)));
    }
}

export function stubHost(api: unknown) {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), {
            coop: api,
            HTMLIFrameElement: class {},
            innerWidth: 1280,
            innerHeight: 800,
        }),
    );
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), {
            nodeType: 9,
            visibilityState: 'visible',
            getElementById: () => null,
            createElement: element,
            createElementNS: (_: string, tag: string) => element(tag),
            createTextNode: (nodeValue: string) => Object.assign(new Host('#text', 3), { nodeValue }),
        }),
    );
    Object.assign(document, { documentElement: element('html'), body: element('body') });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    for (const name of ['ResizeObserver', 'IntersectionObserver'])
        vi.stubGlobal(
            name,
            class {
                observe() {}
                disconnect() {}
            },
        );
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'recent:worker' ? 'other' : null),
        setItem() {},
    });
}
export const roots: Root[] = [];
export async function mount(ui: ReactElement) {
    const { createRoot } = await vi.importActual<typeof import('react-dom/client')>('react-dom/client');
    const host = new Host('DIV'),
        root = createRoot(host as unknown as HTMLElement);
    roots.push(root);
    await act(async () => root.render(ui));
    return host;
}
export async function click(button: Host | null | undefined) {
    expect(button?.tagName).toBe('BUTTON');
    await act(async () => Simulate.click(button as unknown as HTMLElement));
}
