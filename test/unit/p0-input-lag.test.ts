import { act, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { setLanguage, t } from '../../src/shared/i18n';
import type { Event, Snapshot, Update } from '../../src/shared/types';

// Count creation of the actual row markup, not DOM mutations: React can discard
// a new tree after the expensive work even when the host doesn't need a write.
const created = { messages: 0, receipts: 0 };
vi.mock('react/jsx-dev-runtime', async original => {
    const runtime = await original<typeof import('react/jsx-dev-runtime')>();
    const jsxDEV: typeof runtime.jsxDEV = (type, props, ...args) => {
        const css = (props as { className?: string } | null)?.className;
        if (type === 'article' && css?.startsWith('bubble ')) created.messages++;
        if (type === 'div' && css === 'receipt') created.receipts++;
        return runtime.jsxDEV(type, props, ...args);
    };
    return { ...runtime, jsxDEV };
});
let app: ReactElement;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));

// Minimal host for ReactDOM: preserve node identity, form values and text, no layout.
class Host extends EventTarget {
    ownerDocument = document;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode?: Host;
    nodeValue = '';
    value = '';
    selectionStart = 0;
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
    get textContent(): string {
        return this.nodeValue + this.childNodes.map(n => n.textContent).join('');
    }
    set textContent(text: string) {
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
        n.parentNode = undefined;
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
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    scrollIntoView() {}
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const n of this.childNodes) {
            const found = n.find(match);
            if (found) return found;
        }
    }
}

function mountHost(coop: object) {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('location', { hash: '' });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { coop, HTMLIFrameElement: class {} }));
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
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    for (const name of ['ResizeObserver', 'IntersectionObserver'])
        vi.stubGlobal(
            name,
            class {
                observe() {}
                disconnect() {}
            },
        );
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    return element('div');
}

test('background bursts leave a composing ordinary chat intact and only changed rows render', async () => {
    const settings = defaults();
    settings.mode = 'agent';
    const options = { permission: 'ask' as const, model: '', effort: '' };
    const background = ['a', 'b', 'c', 'd', 'e'];
    const threads = ['chat', ...background].map(id => ({
        id,
        title: id,
        project: 'p',
        island: settings.islands[0].id,
        options,
    }));
    let seq = 0;
    const row = (threadId: string, turnId: string, kind: Event['kind'], data: Event['data'] = {}): Event => ({
        threadId,
        turnId,
        kind,
        data,
        seq: ++seq,
        at: seq,
    });
    const chat = (turn: string, kind: Event['kind'], data?: Event['data']) => row('chat', turn, kind, data);
    const turns = 32;
    const history = Array.from({ length: turns }, (_, i) => [
        chat(String(i), 'turn.started'),
        chat(String(i), 'message.done', { role: 'user', id: 'u', text: 'Question' }),
        chat(String(i), 'message.done', { role: 'assistant', id: 'm', text: 'Answer' }),
        chat(String(i), 'usage', { scope: 'final', output: 123 }),
        chat(String(i), 'turn.ended', { status: 'completed' }),
    ]).flat();
    const snapshot: Snapshot = {
        settings,
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        state: { projects: [{ id: 'p', name: 'Project', path: 'X:/project' }], tasks: [], threads },
        logs: {
            chat: history,
            ...Object.fromEntries(background.map(id => [id, [row(id, 'work', 'turn.started')]])),
        },
    };
    let receive!: (u: Update) => void;
    const send = vi.fn(async () => {}),
        decide = vi.fn(async () => {});
    const page = mountHost({
        send,
        decide,
        snapshot: async () => snapshot,
        watch: (f: typeof receive) => {
            receive = f;
            return () => {};
        },
        viewing: async () => {},
        group: { watch() {}, read: async () => ({ groups: [] }) },
    });
    const { createRoot } = await vi.importActual<typeof import('react-dom/client')>('react-dom/client');
    const root = createRoot(page as unknown as HTMLElement);
    const emit = (u: Update) => act(async () => receive(u));
    const box = () =>
        page.find(
            n => n.tagName === 'TEXTAREA' && n.attrs['aria-autocomplete'] === 'list',
        ) as unknown as HTMLTextAreaElement;
    const enter = (input: HTMLTextAreaElement) =>
        act(async () => Simulate.keyDown(input, { key: 'Enter', ctrlKey: true }));
    const packet = () =>
        background.map(id => row(id, 'work', 'message.delta', { role: 'assistant', id: 'm', text: 'delta' }));
    try {
        await import('../../src/renderer/main');
        await act(async () => root.render(app));
        expect(created).toEqual({ messages: turns * 2, receipts: turns });
        created.messages = created.receipts = 0;
        const input = box();
        await act(async () => Simulate.focus(input));
        await act(async () => Simulate.compositionStart(input));
        for (const text of ['Draft ㄓ', 'Draft 中']) {
            input.value = text;
            input.selectionStart = text.length;
            await act(async () => Simulate.change(input));
            await emit({ stream: packet() });
            await enter(input);
            expect(input).toBe(box());
            expect(input.value).toBe(text);
            expect(input.selectionStart).toBe(text.length);
        }
        await emit({ clock: Date.now() + 5000 });
        expect(send).not.toHaveBeenCalled();
        expect(created).toEqual({ messages: 0, receipts: 0 });
        await act(async () => Simulate.compositionEnd(input));
        await enter(input);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith('chat', 'Draft 中', options);

        await emit({ event: chat('live', 'turn.started') });
        const delta = (text: string) => chat('live', 'message.delta', { role: 'assistant', id: 'm', text });
        // On the first chunk the previous avatar may also switch back to idle.
        await emit({ event: delta('New ') });
        created.messages = created.receipts = 0;
        await emit({ stream: [delta('out'), ...packet(), delta('put')] });
        expect(page.textContent).toContain('New output');
        expect(created).toEqual({ messages: 1, receipts: 0 });
        await emit({ event: chat('0', 'usage', { scope: 'final', output: 789 }) });
        expect(page.find(n => n.attrs.class === 'receipt')?.textContent).toContain('789');
        await emit({ event: chat('live', 'approval.requested', { id: 'r', title: 'Review' }) });
        await emit({ stream: packet() });
        const deny = page.find(n => n.tagName === 'BUTTON' && n.textContent === t('zh-TW', 'inbox.deny'));
        await act(async () => Simulate.click(deny as unknown as HTMLElement));
        expect(decide).toHaveBeenCalledWith('chat', 'r', 'deny');
        await emit({ event: chat('live', 'approval.resolved', { id: 'r', decision: 'deny' }) });
        await emit({ event: chat('live', 'turn.ended', { status: 'interrupted' }) });
        const resume = () => page.find(n => n.attrs['data-testid'] === 'turn-continue');
        expect(resume()).toBeDefined();
        await emit({ index: { ...snapshot, settings: { ...settings, language: 'en' } } });
        expect(page.find(n => n.attrs.class === 'bubble user')?.textContent).toContain(t('en', 'chat.you'));
        expect(resume()?.textContent).toBe(t('en', 'inbox.continue'));
        await emit({ event: chat('next', 'turn.started') });
        expect(resume()).toBeUndefined();
    } finally {
        await act(async () => root.unmount());
        setLanguage('zh-TW');
        vi.unstubAllGlobals();
    }
});
