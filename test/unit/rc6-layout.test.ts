import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'postcss';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { initialFrame } from '../../src/renderer/perf/history';
import { ChatWorkspace, useChatSession } from '../../src/renderer/ChatWorkspace';
import { Sidebar as SidebarView, taskViews, useSidebar, type Workspace } from '../../src/renderer/Sidebar';
import { OriginCard } from '../../src/renderer/external/Origin';
import { languages, setLanguage, t, type Lang } from '../../src/shared/i18n';
import type { Api, Event, Snapshot, Thread } from '../../src/shared/types';
import { threadWatch } from '../../src/shared/watch';

// Minimal DOM host to mount the real ChatWorkspace (including useSyncExternalStore DraftInput)
// without starting Electron or mocking any product component.
class Host extends EventTarget {
    ownerDocument: unknown;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style: Record<string, string | ((...a: unknown[]) => void)> = { setProperty() {} };
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    nodeValue = '';
    value = '';
    checked = false;
    disabled = false;
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
        doc?: unknown,
    ) {
        super();
        this.ownerDocument = doc;
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    get className() {
        return this.attrs.class ?? '';
    }
    set className(v: string) {
        this.attrs.class = v;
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
    scrollIntoView() {}
    focus() {}
    getBoundingClientRect() {
        return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
    }
    find(match: (n: Host) => boolean): Host | undefined {
        if (match(this)) return this;
        for (const child of this.childNodes) {
            const hit = child.find(match);
            if (hit) return hit;
        }
    }
    findAll(match: (n: Host) => boolean, out: Host[] = []): Host[] {
        if (match(this)) out.push(this);
        for (const child of this.childNodes) child.findAll(match, out);
        return out;
    }
}

function createFakeDom() {
    const doc: Record<string, unknown> = {
        nodeType: 9,
        activeElement: null,
        documentElement: null as unknown,
        body: null as unknown,
        addEventListener() {},
        removeEventListener() {},
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        createElement(tag: string) {
            return new Host(tag.toUpperCase(), 1, doc);
        },
        createElementNS(_ns: string, tag: string) {
            return new Host(tag.toUpperCase(), 1, doc);
        },
        createTextNode(text: string) {
            const node = new Host('#text', 3, doc);
            node.nodeValue = String(text);
            return node;
        },
    };
    doc.documentElement = new Host('HTML', 1, doc);
    doc.body = new Host('BODY', 1, doc);
    const win = Object.assign(new EventTarget(), {
        document: doc,
        navigator: { userAgent: 'node' },
        HTMLIFrameElement: class {},
        requestAnimationFrame: (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        },
        cancelAnimationFrame() {},
    });
    return { doc, win };
}

const activeRoots: Root[] = [];
const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IntersectionObserver: (globalThis as Record<string, unknown>).IntersectionObserver,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
};

afterEach(() => {
    while (activeRoots.length) {
        const r = activeRoots.pop()!;
        act(() => r.unmount());
    }
    Object.defineProperty(globalThis, 'window', { value: prevGlobals.window, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: prevGlobals.document, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: prevGlobals.navigator, configurable: true });
    Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: prevGlobals.IntersectionObserver,
        configurable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    setLanguage('zh-TW');
    vi.restoreAllMocks();
    vi.doUnmock('electron');
});

function makeFixture({
    lang = 'en',
    externalSessions = false,
    thread,
    logs = {},
    inbox = [],
}: {
    lang?: Lang;
    externalSessions?: boolean;
    thread?: Thread;
    logs?: Record<string, Event[]>;
    inbox?: Snapshot['inbox'];
}): { s: Snapshot; api: Api; workspace: Workspace } {
    const settings = defaults();
    settings.language = lang;
    settings.mode = 'agent';
    settings.onboarded = true;
    const isl = settings.islands[0];
    const project = {
        id: 'p1',
        name: 'Alpha',
        path: 'D:/work/Alpha',
        verify: { command: 'npm test', timeoutMin: 5 },
    };
    const s: Snapshot = {
        externalSessions: externalSessions ? true : undefined,
        settings,
        state: {
            projects: [project],
            threads: thread ? [thread] : [],
            tasks: [],
        },
        logs,
        quota: {},
        models: { [isl.id]: [{ model: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high'], default: true }] },
        inbox,
        minuteMs: 60000,
        waits: {},
        work: {},
    };
    const api = {
        external: {
            open: vi.fn(),
            more: vi.fn(),
            identify: vi.fn(),
            view: vi.fn(),
            attach: vi.fn(),
            handoff: vi.fn(),
            cancel: vi.fn(),
        },
        stop: vi.fn(async () => {}),
        decide: vi.fn(async () => {}),
        send: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
        archive: vi.fn(async () => {}),
        verify: vi.fn(async () => {}),
        rename: vi.fn(async () => {}),
        group: {
            read: vi.fn(async () => ({
                noticeSeen: true,
                sleepyPct: 80,
                personas: {},
                family: {},
                groups: [],
                typing: {},
            })),
            watch: () => () => {},
        },
    } as unknown as Api;
    const workspace: Workspace = {
        api,
        s,
        now: 1_798_281_000_000,
        tid: thread?.id ?? '',
        project,
        isl,
        taskView: taskViews(s, {}, thread),
        changeScope: vi.fn(),
        openThread: vi.fn(),
        launchMenu: vi.fn(),
        setSidebar: vi.fn(),
        showSettings: vi.fn(),
        navigate: vi.fn(),
        focusInbox: vi.fn(),
        attentionCount: null,
        act: async fn => {
            await fn();
        },
        add: async () => {},
        start: async () => 't-new',
    };
    return { s, api, workspace };
}

function mountWorkspace(opts: Parameters<typeof makeFixture>[0]) {
    const { doc, win } = createFakeDom();
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: class {
            observe() {}
            disconnect() {}
            unobserve() {}
        },
        configurable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    setLanguage(opts.lang ?? 'en');
    const { s, workspace } = makeFixture(opts);
    const frame = initialFrame(s);
    const thread = opts.thread;
    const watch = thread ? threadWatch(s, thread, workspace.now) : undefined;
    const container = new Host('DIV', 1, doc);
    (doc.body as Host).appendChild(container);
    const firstSeen = { current: new Map<string, number>() };

    function Harness() {
        const session = useChatSession({
            frame,
            tid: workspace.tid,
            t: thread,
            isl: workspace.isl,
            draftKey: workspace.tid || 'new:p1:' + workspace.isl.id,
            settings: false,
        });
        return createElement(ChatWorkspace, {
            workspace,
            session,
            frame,
            t: thread,
            watch,
            firstSeen,
            sidebar: true,
            focusOn: false,
            setFocus: vi.fn(),
            openCount: s.inbox.filter(i => i.state === 'open').length,
            setIsland: vi.fn(),
            setMenu: vi.fn(),
            setTeaDialog: vi.fn(),
            chooseChat: vi.fn(),
            switchMode: async () => {},
        });
    }

    const root = createRoot(container as unknown as Element);
    activeRoots.push(root);
    act(() => {
        root.render(createElement(Harness));
    });
    return { container, s, workspace };
}

const rendererRoot = join(process.cwd(), 'src', 'renderer');
const readCss = (rel: string) => {
    const file = join(rendererRoot, rel);
    return parse(readFileSync(file, 'utf8'), { from: file });
};

test('chat.css sizes only the icon-only heading menu button to --ctl-md at wide widths, never :last-child', () => {
    const chatCss = readCss('chat.css');
    const styleCss = readCss('style.css');
    let menuRuleFound = false;
    let narrowCollapseFound = false;
    const badLastChild: string[] = [];

    chatCss.walkRules(rule => {
        const sel = rule.selector.replace(/\s+/g, ' ');
        if (/\.heading-actions\s*>\s*button:last-child\b/.test(sel)) {
            badLastChild.push(sel);
        }
        if (sel === '.chat-head .heading-actions > button.heading-menu') {
            const props = new Map(rule.nodes.filter(n => n.type === 'decl').map(d => [d.prop, d.value]));
            expect(props.get('width')).toBe('var(--ctl-md)');
            expect(props.get('padding')).toBe('0');
            menuRuleFound = true;
        }
        if (
            sel === '.chat-head .heading-actions > button:has(.action-label)' &&
            rule.parent?.type === 'atrule' &&
            rule.parent.name === 'container' &&
            rule.parent.params.includes('max-width: 900px')
        ) {
            const props = new Map(rule.nodes.filter(n => n.type === 'decl').map(d => [d.prop, d.value]));
            expect(props.get('width')).toBe('var(--ctl-md)');
            narrowCollapseFound = true;
        }
    });

    expect(badLastChild).toEqual([]);
    expect(menuRuleFound).toBe(true);
    expect(narrowCollapseFound).toBe(true);

    let badgeLineHeight = false;
    styleCss.walkRules(rule => {
        if (rule.selector.replace(/\s+/g, ' ') === '.app .badge') {
            const props = new Map(rule.nodes.filter(n => n.type === 'decl').map(d => [d.prop, d.value]));
            expect(props.get('line-height')).toBe('var(--lh-tight)');
            badgeLineHeight = true;
        }
    });
    expect(badgeLineHeight).toBe(true);
});

test('external.css contains zero hardcoded colors and derives every token from the four-theme design system', () => {
    const extCss = readCss('external/external.css');
    const styleCss = readCss('style.css');
    const chatCss = readCss('chat.css');

    const definedTokens = new Set<string>();
    const themeTokens = new Map<string, Set<string>>();
    for (const css of [styleCss, chatCss]) {
        css.walkDecls(d => {
            if (!d.prop.startsWith('--')) return;
            definedTokens.add(d.prop);
            if (d.parent?.type !== 'rule') return;
            const sel = d.parent.selector.replace(/\s+/g, ' ');
            const key = d.parent.parent?.type === 'atrule' ? `${d.parent.parent.params}|${sel}` : sel;
            if (!themeTokens.has(key)) themeTokens.set(key, new Set());
            themeTokens.get(key)!.add(d.prop);
        });
    }

    const forbidden: string[] = [];
    const referencedTokens = new Set<string>();
    let pickerShadow = '';
    let backdropBg = '';

    extCss.walkDecls(d => {
        if (d.parent?.type !== 'rule') return;
        const sel = d.parent.selector.replace(/\s+/g, ' ');
        if (/#[a-f0-9]{3,8}\b|\brgba?\(|\b(?:hsla?|hwb|oklch|lch|lab|oklab|color)\(/i.test(d.value)) {
            forbidden.push(`${sel} ${d.prop}: ${d.value}`);
        }
        if (
            /(?<![-\w])(?:yellow|gold|orange|red|white|black|gray|grey|khaki|beige|wheat|ivory)\b/i.test(
                d.value,
            )
        ) {
            forbidden.push(`${sel} ${d.prop}: ${d.value}`);
        }
        for (const m of d.value.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
            referencedTokens.add(m[1]);
        }
        if (sel === '.ext-picker[open]' && d.prop === 'box-shadow') pickerShadow = d.value;
        if (sel === '.ext-picker::backdrop' && d.prop === 'background') backdropBg = d.value;
    });

    expect(forbidden).toEqual([]);
    expect(pickerShadow).toBe('var(--shadow)');
    expect(backdropBg).toContain('var(--ink)');
    expect(backdropBg).toContain('var(--side)');
    expect(backdropBg).toContain('color-mix(');

    const missing = [...referencedTokens].filter(tok => !definedTokens.has(tok));
    expect(missing).toEqual([]);

    const core = [
        '--paper',
        '--card',
        '--side',
        '--ink',
        '--muted',
        '--line',
        '--accent',
        '--active',
        '--on',
        '--alert',
        '--shadow',
    ];
    for (const selector of [
        ':root',
        ":root[data-theme='light']",
        ":root[data-theme='dark']",
        "(prefers-color-scheme: light)|:root[data-theme='system']",
        "(prefers-color-scheme: dark)|:root[data-theme='system']",
    ]) {
        const set = themeTokens.get(selector);
        expect(set, selector).toBeDefined();
        for (const tok of core) expect(set!.has(tok), `${selector} missing ${tok}`).toBe(true);
    }
});

test('blank workspace header belongs to renderer chat-head (not native titlebar) and keeps the new-thread icon named in all 8 languages', () => {
    for (const lang of languages) {
        for (const externalSessions of [false, true]) {
            const { container } = mountWorkspace({ lang, externalSessions });
            const head = container.find(
                n => n.tagName === 'HEADER' && n.className.split(/\s+/).includes('chat-head'),
            );
            expect(head, `${lang} external=${externalSessions}`).toBeDefined();

            const headingActions = head!.find(n => n.className.split(/\s+/).includes('heading-actions'));
            expect(headingActions).toBeDefined();

            const newBtn = headingActions!.find(
                n => n.tagName === 'BUTTON' && n.className.split(/\s+/).includes('new-thread'),
            );
            expect(newBtn, `${lang} new-thread button`).toBeDefined();
            expect(newBtn!.className.split(/\s+/)).not.toContain('heading-menu');
            expect(newBtn!.getAttribute('aria-label')).toBe(t(lang, 'chat.newThread'));

            const label = newBtn!.find(n => n.className.split(/\s+/).includes('action-label'));
            expect(label).toBeUndefined();
            expect(newBtn!.getAttribute('aria-description')).toBe(t(lang, 'chat.newThread'));
            expect(newBtn!.find(n => n.tagName.toLowerCase() === 'svg')).toBeDefined();

            const menuBtn = headingActions!.find(
                n => n.tagName === 'BUTTON' && n.className.split(/\s+/).includes('heading-menu'),
            );
            expect(menuBtn).toBeUndefined();

            // Composer textarea and send action remain reachable in blank workspace.
            const textarea = container.find(n => n.tagName === 'TEXTAREA');
            expect(textarea).toBeDefined();
            const sendBtn = container.find(
                n => n.tagName === 'BUTTON' && n.textContent.includes(t(lang, 'chat.send')),
            );
            expect(sendBtn).toBeDefined();
        }
    }
});

test('non-blank workspace keeps menu button icon-only, new-thread accessible, and exposes approval, error, and stop controls', () => {
    const now = 1_798_281_000_000;
    for (const lang of ['en', 'es', 'fr', 'de', 'zh-TW'] as const) {
        const thread: Thread = {
            id: 't-active',
            project: 'p1',
            island: defaults().islands[0].id,
            title: 'Active workspace thread',
            options: { model: 'gpt-6.3-astra', effort: 'high', permission: 'ask' },
        };
        const logs: Record<string, Event[]> = {
            't-active': [
                {
                    seq: 1,
                    at: now - 40000,
                    threadId: 't-active',
                    turnId: 'u1',
                    kind: 'turn.started',
                    data: { effort: 'high' },
                },
                {
                    seq: 2,
                    at: now - 35000,
                    threadId: 't-active',
                    turnId: 'u1',
                    kind: 'error',
                    data: { category: 'network', message: 'Reset', resume: true },
                },
                {
                    seq: 3,
                    at: now - 34000,
                    threadId: 't-active',
                    turnId: 'u1',
                    kind: 'turn.ended',
                    data: { status: 'failed' },
                },
                {
                    seq: 4,
                    at: now - 10000,
                    threadId: 't-active',
                    turnId: 'u2',
                    kind: 'turn.started',
                    data: { effort: 'high' },
                },
                {
                    seq: 5,
                    at: now - 9000,
                    threadId: 't-active',
                    turnId: 'u2',
                    kind: 'approval.requested',
                    data: {
                        id: 'req-1',
                        kind: 'command',
                        title: 'npm test',
                        reason: 'Verify layout',
                        session: true,
                    },
                },
            ],
        };
        const inbox: Snapshot['inbox'] = [
            {
                id: 'in-1',
                key: 't-active:req-1',
                thread: 't-active',
                turn: 'u2',
                request: 'req-1',
                kind: 'approval',
                state: 'open',
                at: now - 9000,
                title: 'npm test',
                detail: 'Verify layout',
            },
        ];
        const { container } = mountWorkspace({ lang, thread, logs, inbox });
        const head = container.find(n => n.tagName === 'HEADER' && n.className.includes('chat-head'))!;
        const newBtn = head.find(
            n => n.tagName === 'BUTTON' && n.className.split(/\s+/).includes('new-thread'),
        );
        const menuBtn = head.find(
            n => n.tagName === 'BUTTON' && n.className.split(/\s+/).includes('heading-menu'),
        );

        expect(newBtn).toBeDefined();
        expect(newBtn!.className.split(/\s+/)).not.toContain('heading-menu');
        expect(menuBtn).toBeDefined();
        expect(menuBtn!.getAttribute('aria-haspopup')).toBe('menu');
        expect(menuBtn!.find(n => n.className.includes('action-label'))).toBeUndefined();

        // Error box, approval controls, and stop button all rendered and reachable.
        const alert = container.find(n => n.className.includes('hint-box') && n.className.includes('alert'));
        expect(alert?.textContent).toContain('Reset');
        const buttons = container.findAll(n => n.tagName === 'BUTTON');
        expect(buttons.some(b => b.textContent.trim() === t(lang, 'inbox.allow'))).toBe(true);
        expect(buttons.some(b => b.textContent.trim() === t(lang, 'inbox.allowForThread'))).toBe(true);
        expect(buttons.some(b => b.textContent.trim() === t(lang, 'inbox.deny'))).toBe(true);
        const stopBtn = container.find(
            n => n.tagName === 'BUTTON' && n.className.split(/\s+/).includes('stop'),
        );
        expect(stopBtn?.textContent).toContain(t(lang, 'chat.stop'));
    }
});

test('external sessions toggle preserves default OFF behavior in Sidebar and OriginCard while remaining reachable when ON', async () => {
    setLanguage('en');
    const thread: Thread = {
        id: 't-ext',
        project: 'p1',
        island: defaults().islands[0].id,
        title: 'External thread',
        remote: 'branch-1',
        options: { model: '', effort: 'high', permission: 'ask' },
        externalOrigin: {
            provider: 'codex',
            island: defaults().islands[0].id,
            identity: 'fp-1',
            binding: 'b-1',
            remoteId: 'cx-fix',
            attachMode: 'fork',
            sourceTitle: 'Fix empty rows on import',
            sourceCwd: 'D:/work/Alpha',
            attachedAt: 1_798_280_000_000,
            historyMode: 'unavailable',
            checkpointStartSeq: 1,
            usageBaselineState: 'unknown',
        },
    };

    for (const externalSessions of [false, true]) {
        const { doc, win } = createFakeDom();
        Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
        Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
        Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
        const { workspace } = makeFixture({ lang: 'en', externalSessions, thread });
        const container = new Host('DIV', 1, doc);
        (doc.body as Host).appendChild(container);
        function SidebarHarness() {
            const tree = useSidebar();
            return createElement(SidebarView, {
                workspace,
                tree: { ...tree, projectMenu: 'p1:add' },
                modes: null,
                pid: 'p1',
                taskId: '',
                settings: false,
                lastChat: { current: '' },
                seenResults: new Map(),
                openResult: vi.fn(),
                enterRoom: vi.fn(),
                setProject: vi.fn(),
                setThread: vi.fn(),
                setPage: vi.fn(),
                setExtraProjectId: vi.fn(),
            });
        }
        const root = createRoot(container as unknown as Element);
        activeRoots.push(root);
        await act(async () => {
            root.render(createElement(SidebarHarness));
            await Promise.resolve();
        });
        expect(container.find(n => n.getAttribute('data-testid') === 'sidebar-new-chat')).toBeDefined();
        expect(container.find(n => n.getAttribute('data-testid') === 'sidebar-new-task')).toBeDefined();
        const extItem = container.find(n => n.getAttribute('data-testid') === 'sidebar-external');
        if (externalSessions) expect(extItem).toBeDefined();
        else expect(extItem).toBeUndefined();

        const originHtml = renderToStaticMarkup(createElement(OriginCard, { workspace, thread }));
        expect(originHtml).toContain('class="ext-origin"');
        expect(originHtml).toContain(t('en', 'external.unlink'));
        if (externalSessions) expect(originHtml).not.toContain(t('en', 'external.disabled'));
        else expect(originHtml).toContain(t('en', 'external.disabled'));
    }
});

test('window-theme only governs native titlebar themeSource and window background across all four themes', async () => {
    vi.resetModules();
    const nativeTheme = {
        themeSource: 'system' as 'system' | 'light' | 'dark',
        get shouldUseDarkColors() {
            return this.themeSource === 'dark';
        },
    };
    vi.doMock('electron', () => ({ nativeTheme }));
    const { applyWindowTheme } = await import('../../src/main/window-theme');
    expect(applyWindowTheme('light')).toBe('#ffffff');
    expect(nativeTheme.themeSource).toBe('light');
    expect(applyWindowTheme('dark')).toBe('#121212');
    expect(nativeTheme.themeSource).toBe('dark');
    expect(applyWindowTheme('system')).toBe('#ffffff');
    expect(nativeTheme.themeSource).toBe('system');
    expect(applyWindowTheme('island')).toBe('#f8f8f3');
    expect(nativeTheme.themeSource).toBe('system');
});
