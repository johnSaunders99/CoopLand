import { act, type ReactElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { createDrafts } from '../../src/renderer/perf/drafts';
import { appendChanges, indexChanges, threadChanges } from '../../src/renderer/perf/changes';
import { createProjectTrees } from '../../src/renderer/perf/sidebar';
import { createViewSelector, rateAt, view } from '../../src/renderer/view';
import { threadTree } from '../../src/renderer/thread-tree';
import { setLanguage, tr } from '../../src/shared/i18n';
import type { Event, Snapshot, Thread, Update } from '../../src/shared/types';

// Count markup creation, not DOM writes: React can create a new tree and then
// skip committing it. Separately count the composer elements so background
// bursts cannot silently re-render the input or send button.
const created = { messages: 0, receipts: 0, textareas: 0, sendButtons: 0 };
vi.mock('react/jsx-dev-runtime', async original => {
    const runtime = await original<typeof import('react/jsx-dev-runtime')>();
    const jsxDEV: typeof runtime.jsxDEV = (type, props, ...args) => {
        const css = (props as { className?: string } | null)?.className;
        if (type === 'article' && css?.startsWith('bubble ')) created.messages++;
        if (type === 'div' && css === 'receipt') created.receipts++;
        if (type === 'textarea') created.textareas++;
        if (type === 'button' && css === 'primary') created.sendButtons++;
        return runtime.jsxDEV(type, props, ...args);
    };
    return { ...runtime, jsxDEV };
});
let app: ReactElement;
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (ui: ReactElement) => (app = ui) }) }));

function reset() {
    created.messages = created.receipts = created.textareas = created.sendButtons = 0;
}

test('draft subscriptions keep the global contract and filter key listeners', () => {
    const drafts = createDrafts();
    const all = vi.fn(),
        a = vi.fn(),
        b = vi.fn();
    const offAll = drafts.subscribe(all),
        offA = drafts.subscribeKey('a', a),
        offB = drafts.subscribeKey('b', b);
    drafts.write('a', 'one');
    expect([all.mock.calls.length, a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1, 0]);
    // Some consumers use a same-value write as an explicit notification.
    drafts.write('a', 'one');
    expect([all.mock.calls.length, a.mock.calls.length, b.mock.calls.length]).toEqual([2, 2, 0]);
    drafts.append('b', 'two');
    expect([all.mock.calls.length, a.mock.calls.length, b.mock.calls.length]).toEqual([3, 2, 1]);
    drafts.move('a', 'b', true);
    expect(drafts.read('a')).toBe('one');
    expect(drafts.read('b')).toBe('two');
    expect(all).toHaveBeenCalledTimes(3);
    offA();
    offB();
    offAll();
    drafts.write('a', 'after');
    expect(all).toHaveBeenCalledTimes(3);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
});

test('view caching reuses recent threads and appends multi-event foreground bursts without rebuilding history', () => {
    let seq = 0;
    const row = (threadId: string, turnId: string, kind: Event['kind'], data: Event['data'] = {}): Event => ({
        threadId,
        turnId,
        kind,
        data,
        seq: ++seq,
        at: seq * 1000,
    });
    const completed = (threadId: string, prefix: string, turns: number) =>
        Array.from({ length: turns }, (_, i) => {
            const turn = prefix + i;
            return [
                row(threadId, turn, 'turn.started'),
                row(threadId, turn, 'message.done', { role: 'user', id: 'u', text: 'Question' }),
                row(threadId, turn, 'message.done', {
                    role: 'assistant',
                    id: 'm',
                    text: 'Answer ' + i,
                }),
                row(threadId, turn, 'usage', { scope: 'final', output: 10 }),
                row(threadId, turn, 'turn.ended', { status: 'completed' }),
            ];
        }).flat();
    const longRows = [
        ...completed('long', 'l', 60),
        row('long', 'live', 'turn.started'),
        row('long', 'live', 'message.delta', { role: 'assistant', id: 'm', text: 'Start' }),
    ];
    const shortRows = completed('short', 's', 2);
    const select = createViewSelector();
    const long = select(longRows);
    const short = select(shortRows);
    expect(select(longRows)).toBe(long);
    expect(select(shortRows)).toBe(short);
    expect(long.cards).toHaveLength(60 * 3 + 1);
    // Two appended foreground deltas in one stream still use the visible tail.
    const nextRows = [
        ...longRows,
        row('long', 'live', 'message.delta', { role: 'assistant', id: 'm', text: ' A' }),
        row('long', 'live', 'message.delta', { role: 'assistant', id: 'm', text: ' B' }),
    ];
    const next = select(nextRows);
    expect(next.cards.at(-1)?.d.text).toBe('Start A B');
    expect(next.cards).toHaveLength(long.cards.length);
    for (let i = 0; i < long.cards.length - 1; i++) expect(next.cards[i]).toBe(long.cards[i]);
    expect(next.cards.at(-1)).not.toBe(long.cards.at(-1));
    const cold = view(nextRows, 100000);
    const { output, ...projection } = next;
    const { rate, ...coldProjection } = cold;
    expect(projection).toEqual(coldProjection);
    expect(rateAt(output, 100000)).toBe(rate);
    // Switching back to long reuses the extended projection too.
    expect(select(shortRows)).toBe(short);
    expect(select(nextRows)).toBe(next);
    // Replacing an earlier event in the prefix must invalidate the cached tail.
    const rebased = nextRows.map(e =>
        e.kind === 'message.done' && e.data.text === 'Answer 0'
            ? { ...e, data: { ...e.data, text: 'Changed answer' } }
            : e,
    );
    const rebasedRows = [...rebased, row('long', 'live', 'context', {})];
    const projected = select(rebasedRows);
    expect(projected.cards.some(c => c.kind === 'message' && c.d.text === 'Changed answer')).toBe(true);
});

test('thread change accessors stay stable for unrelated busy turns and checkpoint-free threads', () => {
    const settings = defaults();
    const thread = (id: string, project = 'p'): Thread => ({
        id,
        project,
        title: id,
        island: settings.islands[0].id,
        options: { model: '', effort: 'low', permission: 'ask' },
    });
    const ev = (seq: number, kind: Event['kind'], data: Event['data'] = {}, threadId = 'chat'): Event => ({
        seq,
        at: seq,
        threadId,
        turnId: 't1',
        kind,
        data,
    });
    const state = { projects: [], tasks: [], threads: [thread('chat'), thread('peer'), thread('wide', 'q')] };
    const base = {
        state,
        settings,
        logs: {
            chat: [ev(1, 'turn.started'), ev(2, 'message.done', { role: 'assistant', id: 'm', text: 'hi' })],
            peer: [],
            wide: [],
        },
        inbox: [],
        models: {},
        waits: {},
        minuteMs: 60000,
        checkpointRevision: 0,
        checkpointQueue: [],
    } as Snapshot;
    let index = indexChanges(base.logs);
    const plain = threadChanges(base, state.threads[0], index);
    expect(plain('t1')).toEqual({
        thread: 'chat',
        u: 't1',
        turn: { after: false, off: false, records: [], undone: new Set() },
        busy: false,
        queued: false,
        revision: undefined,
    });
    // Another thread in the same workspace starts and ends while chat has no restore points.
    let nextIndex = appendChanges(index, ev(3, 'turn.started', {}, 'peer'));
    expect(threadChanges(base, state.threads[0], nextIndex)).toBe(plain);
    nextIndex = appendChanges(nextIndex, ev(4, 'turn.ended', { status: 'completed' }, 'peer'));
    expect(threadChanges(base, state.threads[0], nextIndex)).toBe(plain);
    // With an after-point, same-workspace busy changes do affect restore controls.
    const withPoint = {
        ...base,
        logs: {
            ...base.logs,
            chat: [
                ev(1, 'turn.started'),
                ev(2, 'checkpoint', { phase: 'after' }),
                ev(3, 'turn.ended', { status: 'completed' }),
            ],
        },
    };
    const pointIndex = indexChanges(withPoint.logs);
    const restore = threadChanges(withPoint, state.threads[0], pointIndex);
    expect(restore('t1').busy).toBe(false);
    const busyIndex = appendChanges(pointIndex, ev(3, 'turn.started', {}, 'peer'));
    const busy = threadChanges(withPoint, state.threads[0], busyIndex);
    expect(busy).not.toBe(restore);
    expect(busy('t1').busy).toBe(true);
    // A running thread in another workspace does not change this conversation's controls.
    const otherIndex = appendChanges(pointIndex, ev(4, 'turn.started', {}, 'wide'));
    expect(threadChanges(withPoint, state.threads[0], otherIndex)).toBe(restore);
    // Duplicate/irrelevant accessors keep the same turn object and busy decision.
    expect(busy('t1').turn).toBe(restore('t1').turn);
});

test('sidebar projection reuses unaffected branches across inbox, busy, wait and clock updates', () => {
    const settings = defaults();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const threads: Thread[] = ids.map(id => ({
        id,
        project: 'p',
        title: id,
        island: settings.islands[0].id,
        options: { model: '', effort: 'low', permission: 'ask' },
    }));
    const row = (threadId: string, seq: number, kind: Event['kind'], data: Event['data'] = {}): Event => ({
        threadId,
        seq,
        at: seq,
        turnId: 'live',
        kind,
        data,
    });
    const base: Snapshot = {
        settings,
        state: { projects: [{ id: 'p', name: 'p', path: 'p' }], threads, tasks: [] },
        logs: {
            a: [],
            b: [row('b', 1, 'turn.started')],
            c: [],
            d: [],
            e: [],
        },
        work: Object.fromEntries(ids.map(id => [id, []])),
        inbox: [],
        waits: {},
        models: {},
        minuteMs: 60000,
    };
    const tree = createProjectTrees();
    const first = tree(base, 'p', 'a', 10);
    expect(first).toEqual(threadTree(base, 'p', 'a', 10));
    // An approval for c refreshes c only; unrelated roots keep their identity.
    const withApproval: Snapshot = {
        ...base,
        inbox: [
            {
                id: 'in-1',
                key: 'c:req',
                thread: 'c',
                at: 1,
                kind: 'approval',
                title: 'review',
                detail: 'tool',
                state: 'open',
            },
        ],
    };
    const second = tree(withApproval, 'p', 'a', 10);
    expect(second).toEqual(threadTree(withApproval, 'p', 'a', 10));
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
    expect(second[2].watch.state).toBe('approval');
    // Busy membership alone refreshes e.
    const withBusy: Snapshot = { ...withApproval, busyThreads: ['e'] };
    const third = tree(withBusy, 'p', 'a', 10);
    expect(third).toEqual(threadTree(withBusy, 'p', 'a', 10));
    expect(third[0]).toBe(second[0]);
    expect(third[2]).toBe(second[2]);
    expect(third[4]).not.toBe(second[4]);
    expect(third[4].live).toBe(true);
    // A wait deadline for b refreshes b only.
    const withWait: Snapshot = { ...withBusy, waits: { b: 90000 } };
    const fourth = tree(withWait, 'p', 'a', 10);
    expect(fourth).toEqual(threadTree(withWait, 'p', 'a', 10));
    expect(fourth[0]).toBe(third[0]);
    expect(fourth[2]).toBe(third[2]);
    expect(fourth[4]).toBe(third[4]);
    expect(fourth[1]).not.toBe(third[1]);
    // Clock updates refresh active branches but leave idle ones intact.
    const fifth = tree(withWait, 'p', 'a', 2000);
    expect(fifth).toEqual(threadTree(withWait, 'p', 'a', 2000));
    expect(fifth[0]).toBe(fourth[0]);
    expect(fifth[3]).toBe(fourth[3]);
    expect(fifth[1]).not.toBe(fourth[1]);
});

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
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => saved.get(k) ?? null,
        setItem: (k: string, v: string) => saved.set(k, v),
    });
    return element('div');
}

test('background streams, composition, drafts, switching and foreground tails keep rendering bounded', async () => {
    const settings = defaults();
    settings.mode = 'agent';
    const options = { permission: 'ask' as const, model: '', effort: '' };
    const background = ['bg1', 'bg2', 'bg3', 'bg4', 'bg5'];
    const threads = ['long', 'short', ...background].map(id => ({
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
    const completed = (threadId: string, prefix: string, turns: number) =>
        Array.from({ length: turns }, (_, i) => {
            const turn = prefix + i;
            return [
                row(threadId, turn, 'turn.started'),
                row(threadId, turn, 'message.done', { role: 'user', id: 'u', text: 'Question' }),
                row(threadId, turn, 'message.done', {
                    role: 'assistant',
                    id: 'm',
                    text: 'Answer ' + i,
                }),
                row(threadId, turn, 'usage', { scope: 'final', output: 12 }),
                row(threadId, turn, 'turn.ended', { status: 'completed' }),
            ];
        }).flat();
    const longTurns = 80,
        shortTurns = 2;
    const snapshot: Snapshot = {
        settings,
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        state: {
            projects: [{ id: 'p', name: 'Project', path: 'X:/project' }],
            tasks: [],
            threads,
        },
        logs: {
            long: completed('long', 'l', longTurns),
            short: completed('short', 's', shortTurns),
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
    const settle = () => act(async () => {});
    const box = () =>
        page.find(
            n => n.tagName === 'TEXTAREA' && n.attrs['aria-autocomplete'] === 'list',
        ) as unknown as HTMLTextAreaElement;
    const enter = (input: HTMLTextAreaElement) =>
        act(async () => Simulate.keyDown(input, { key: 'Enter', ctrlKey: true }));
    const packet = (text = 'delta') =>
        background.map(id => row(id, 'work', 'message.delta', { role: 'assistant', id: 'm', text }));
    const navigate = (id: string) => emit({ navigate: { type: 'thread', id } });
    try {
        await import('../../src/renderer/main');
        await act(async () => root.render(app));
        expect(created.messages).toBe(longTurns * 2);
        expect(created.receipts).toBe(longTurns);
        reset();
        const input = box();
        await act(async () => Simulate.focus(input));
        await act(async () => Simulate.compositionStart(input));
        for (const text of ['Draft ㄓ', 'Draft 中']) {
            input.value = text;
            input.selectionStart = text.length;
            await act(async () => Simulate.change(input));
            reset();
            // Single stream, then five interleaved streams plus turn boundaries.
            await emit({ stream: packet() });
            await emit({ stream: packet() });
            await emit({ event: row('bg1', 'work2', 'turn.started') });
            await emit({ event: row('bg1', 'work2', 'turn.ended', { status: 'completed' }) });
            await emit({ stream: packet('next') });
            await emit({ clock: Date.now() + 5000 });
            expect(input).toBe(box());
            expect(input.value).toBe(text);
            expect(input.selectionStart).toBe(text.length);
            expect(created).toEqual({
                messages: 0,
                receipts: 0,
                textareas: 0,
                sendButtons: 0,
            });
            await enter(input);
        }
        expect(send).not.toHaveBeenCalled();
        const persisted = (key: string) => createDrafts(localStorage).read(key);
        window.dispatchEvent(new Event('blur'));
        expect(persisted('long')).toBe('');
        await act(async () => Simulate.compositionEnd(input));
        expect(persisted('long')).toBe('Draft 中');
        await enter(input);
        await settle();
        await settle();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith('long', 'Draft 中', options);
        expect(box().value).toBe('');

        // Typing updates only the textarea; the send button changes only at the empty edge.
        reset();
        const type = async (value: string) => {
            const el = box();
            el.value = value;
            el.selectionStart = value.length;
            await act(async () => Simulate.change(el));
        };
        await type('a');
        expect(created.textareas).toBeLessThanOrEqual(2);
        expect(created.sendButtons).toBe(1);
        reset();
        await type('ab');
        expect(created.textareas).toBeLessThanOrEqual(2);
        expect(created.sendButtons).toBe(0);
        reset();
        await type('abc');
        expect(created.textareas).toBeLessThanOrEqual(2);
        expect(created.sendButtons).toBe(0);
        reset();
        await type('');
        expect(created.textareas).toBeLessThanOrEqual(2);
        expect(created.sendButtons).toBe(1);
        expect(send).toHaveBeenCalledTimes(1);

        // Drafts survive switching in both directions and short chats stay quiet on bursts.
        await type('long draft');
        await act(async () => Simulate.blur(box()));
        expect(persisted('long')).toBe('long draft');
        reset();
        await navigate('short');
        await settle();
        expect(box().value).toBe('');
        expect(created.messages).toBe(shortTurns * 2);
        expect(created.receipts).toBe(shortTurns);
        await type('short draft');
        reset();
        await navigate('long');
        expect(persisted('short')).toBe('short draft');
        await settle();
        expect(box().value).toBe('long draft');
        expect(created.messages).toBe(longTurns * 2);
        expect(created.receipts).toBe(longTurns);
        reset();
        await navigate('short');
        await settle();
        expect(box().value).toBe('short draft');
        reset();
        await emit({ stream: packet('short bg') });
        await emit({ clock: Date.now() + 6000 });
        expect(box().value).toBe('short draft');
        expect(created).toEqual({
            messages: 0,
            receipts: 0,
            textareas: 0,
            sendButtons: 0,
        });
        expect(send).toHaveBeenCalledTimes(1);

        // A multi-event foreground burst extends the visible tail instead of rebuilding history.
        await emit({ event: row('short', 'slive', 'turn.started') });
        const live = (text: string) =>
            row('short', 'slive', 'message.delta', { role: 'assistant', id: 'm', text });
        // The first chunk may also switch the previous avatar from its live pose to idle.
        await emit({ stream: [live('New ')] });
        reset();
        await emit({ stream: [live('out'), ...packet(), live('put')] });
        expect(page.textContent).toContain('New output');
        expect(created).toEqual({
            messages: 1,
            receipts: 0,
            textareas: 0,
            sendButtons: 0,
        });
        await emit({ event: row('short', 'slive', 'turn.ended', { status: 'completed' }) });
        expect(created.receipts).toBe(1);
        expect(box().value).toBe('short draft');

        // Exercise the tracked IPC branch and the recovery button on the real composer.
        let token = '';
        window.coop.sendDraft = async (_id, _value, _opts, _images, id) => {
            token = id;
            return null;
        };
        await enter(box());
        await settle();
        expect(token).toBeTruthy();
        expect(box().value).toBe('');
        await type('newer draft');
        await emit({ event: row('short', 'later', 'turn.started', { draftId: token }) });
        await emit({
            event: row('short', 'later', 'turn.ended', {
                status: 'failed',
                delivery: 'accepted',
                draftId: token,
            }),
        });
        expect(box().value).toBe('newer draft');
        const swap = () =>
            page.find(
                n => n.tagName === 'BUTTON' && n.textContent === tr('r5Draft.swap'),
            ) as unknown as HTMLButtonElement;
        await act(async () => Simulate.click(swap()));
        expect(box().value).toBe('short draft');
        await act(async () => Simulate.click(swap()));
        expect(box().value).toBe('newer draft');
        await type('last edit');
        window.dispatchEvent(new Event('beforeunload'));
        expect(persisted('short')).toBe('last edit');
        expect(send).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => root.unmount());
        setLanguage('zh-TW');
        vi.unstubAllGlobals();
    }
}, 20000);
