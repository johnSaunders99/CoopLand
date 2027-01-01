import { acpEffort } from '../fixtures/effort-catalog';
import path from 'node:path';
import { act, createElement } from 'react';
import { Simulate } from 'react-dom/test-utils';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, defaults, uuid } from '../../src/main/store';
import { SettingsPane } from '../../src/renderer/settings';
import { islandAccess } from '../../src/shared/agents';
import { setLanguage, tr } from '../../src/shared/i18n';
import type { Input } from '../../src/shared/tasks';
import { planInput } from '../../src/shared/task-plan-blocks';
import { editorRows, fullKeys } from '../../src/shared/task-plan-diff';
import { parsePlan } from '../../src/shared/tasks';
import type { AcpInfo, Api, Island, ModelList, Settings, Snapshot } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

// 150-FLOW: island default access (native full access, ACP Turbo) across Codex, Claude,
// Antigravity and DeepSeek Harness. Synthetic catalogs and stub adapters only; no CLI or model.
vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));

const dshPro = '["deepseek-account","deepseek-v4-pro"]',
    dshFlash = '["deepseek-account","deepseek-flash"]';
const catalogs: Record<'codex' | 'claude' | 'agy' | 'dsh', ModelList> = {
    codex: [
        {
            model: 'syn-gpt-a',
            name: 'A',
            default: true,
            efforts: ['low', 'medium', 'high', 'xhigh'],
            fastTier: 'priority',
        },
        { model: 'syn-gpt-b', name: 'B', default: false, efforts: ['low', 'medium', 'high'] },
    ],
    claude: [
        {
            model: 'syn-opus',
            name: 'Opus',
            default: true,
            efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        { model: 'syn-sonnet', name: 'Sonnet', default: false, efforts: ['low', 'medium', 'high'] },
    ],
    agy: [
        {
            model: 'syn-gemini',
            capabilities: acpEffort,
            name: 'Gemini',
            default: true,
            efforts: ['low', 'high'],
            group: 'gemini',
        },
        {
            model: 'syn-gemini-flash',
            capabilities: acpEffort,
            name: 'Flash',
            default: false,
            efforts: ['low', 'high'],
            group: 'gemini',
        },
    ],
    dsh: [
        { model: dshPro, name: 'Pro', default: true, efforts: [], group: 'deepseek-account' },
        { model: dshFlash, name: 'Flash', default: false, efforts: [], group: 'deepseek-account' },
    ],
};
const agyModes = [
    { value: 'default', name: 'Default' },
    { value: 'accept-edits', name: 'Accept edits' },
    { value: 'plan', name: 'Plan' },
];
type Kind = keyof typeof catalogs;
const kinds = ['codex', 'claude', 'agy', 'dsh'] as const;

// Four synthetic provider configurations, each with an elevated default and a concrete model.
function four(s: Settings) {
    const [codex, claude] = s.islands;
    Object.assign(codex, { defaultPermission: 'full', model: 'syn-gpt-a', effort: 'xhigh' });
    Object.assign(claude, { defaultPermission: 'full', model: 'syn-opus', effort: 'high' });
    const acp = { ...claude, defaultPermission: undefined, provider: 'acp' as const };
    const agy: Island = {
        ...acp,
        id: uuid(),
        name: 'Antigravity',
        preset: 'antigravity',
        args: ['acp'],
        defaultMode: 'turbo',
        model: 'syn-gemini',
        effort: 'high',
    };
    const dsh: Island = {
        ...acp,
        id: uuid(),
        name: 'DeepSeek Harness',
        preset: 'dsh',
        args: ['--profile', 'acp'],
        defaultMode: 'turbo',
        model: dshPro,
        effort: '',
    };
    s.islands.push(agy, dsh);
    return { codex, claude, agy, dsh } as Record<Kind, Island>;
}
function catalogsFor(x: Record<Kind, Island>) {
    const models = Object.fromEntries(kinds.map(k => [x[k].id, catalogs[k]]));
    const acp: Record<string, AcpInfo> = {
        [x.agy.id]: { defaults: {}, modes: agyModes, models: catalogs.agy },
        [x.dsh.id]: { defaults: {}, modes: [], models: catalogs.dsh },
    };
    return { models, acp };
}
// What a new chat on each island must start with. Agy Turbo keeps edits automatic via its own mode.
const inherited: Record<Kind, Record<string, string>> = {
    codex: { permission: 'full' },
    claude: { permission: 'full' },
    agy: { permission: 'full', mode: 'accept-edits' },
    dsh: { permission: 'full' },
};
const accessOf = (i: Island) => ({ defaultPermission: i.defaultPermission, defaultMode: i.defaultMode });

// ---------- Main process: save, reopen, inherit, unrelated saves ----------

let svc: Service | undefined;
afterEach(() => {
    svc?.close();
    svc = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});
function service() {
    const dir = tempDir(path.resolve('.cache/test/150-access-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = (svc = new Service(db, () => {}));
    const cfg = structuredClone(db.settings);
    const x = four(cfg);
    const { models, acp } = catalogsFor(x);
    Object.assign(s.models, models);
    Object.assign(s.acp, acp);
    return { dir, db, s, cfg, x, project: s.project(dir) };
}

test('four providers: saved access survives reopen and unrelated saves; only new chats inherit it, never Fast', () => {
    const { dir, db, s, cfg, x, project } = service();
    // A chat that exists before the default changes keeps its own options.
    const before = s.thread(s.create(project, x.codex.id));
    s.settings(cfg);
    expect(before.options.permission).toBe('ask');
    const reopened = () => {
        const islands = new Store(dir).settings.islands;
        return Object.fromEntries(kinds.map(k => [k, islands.find(i => i.id === x[k].id)!])) as Record<
            Kind,
            Island
        >;
    };
    const expectSaved = () => {
        const r = reopened();
        for (const k of kinds) {
            expect(accessOf(r[k]), k).toEqual(accessOf(x[k]));
            expect(islandAccess(r[k], s.acp[x[k].id]?.modes), k).toEqual(inherited[k]);
        }
        return r;
    };
    expectSaved();
    for (const k of kinds) {
        const options = s.thread(s.create(project, x[k].id)).options;
        expect(options, k).toMatchObject(inherited[k]);
        expect(options, k).not.toHaveProperty('fast');
    }
    // Unrelated edits, each saved through the same IPC entry point as the settings page.
    const edits: ((c: Settings) => Settings | void)[] = [
        c => void c.islands.forEach(i => (i.name += ' 2')),
        c =>
            void [
                [x.codex.id, 'syn-gpt-b', 'medium'],
                [x.claude.id, 'syn-sonnet', 'low'],
                [x.agy.id, 'syn-gemini-flash', 'low'],
                [x.dsh.id, dshFlash, ''],
            ].forEach(([id, model, effort]) =>
                Object.assign(
                    c.islands.find(i => i.id === id)!,
                    { model, effort },
                ),
            ),
        c => ({ ...c, language: 'en' }),
        c => ({ ...c, appearance: { theme: 'dark', textSize: 16 } }),
        c => void (c.islands[0].proxyMode = 'off'),
        c => void (c.islands[0].workerModel = 'syn-gpt-a'),
        c => ({ ...c, islandView: { scale: 3 } }),
    ];
    for (const edit of edits) {
        const c = structuredClone(s.snapshot().settings);
        s.settings(edit(c) ?? c);
        expectSaved();
    }
    db.saveFloatPosition(5, 5);
    const r = expectSaved();
    expect(r.dsh.model).toBe(dshFlash);
    // A model switch is not an access switch, for the island or for its next new chat.
    for (const k of kinds)
        expect(s.thread(s.create(project, x[k].id)).options, k).toMatchObject(inherited[k]);
    expect(s.thread(before.id).options.permission).toBe('ask');
});

test('proposal, edit, approval and dispatch agree on access; island defaults never elevate planner rows', () => {
    const { s, cfg, x, project } = service();
    s.settings(cfg);
    const stub = { async send() {}, async stop() {}, close() {} };
    vi.spyOn(s as unknown as { adapter: () => unknown }, 'adapter').mockReturnValue(stub);
    const task = s.tasks.command({ op: 'create', project, title: 'Access', goal: 'Check access' }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    // 1. Proposal: the coordinator's JSON, parsed exactly like a planner reply. Every row says ask.
    const rows = kinds.map(k => ({
        key: k.toUpperCase(),
        title: k,
        island: x[k].id,
        brief: 'Check ' + k,
        writeScope: [],
        deliverables: [],
        dependsOn: [],
        effort: '',
        permission: 'ask',
        gate: 'auto',
    }));
    const raw = '```json\n' + JSON.stringify({ assignments: rows }) + '\n```';
    const proposal = parsePlan(raw, s.db.settings.islands, [], undefined, s.models);
    expect(proposal.problems).toEqual([]);
    t.draft = { ...proposal, problemsMsg: [], problems: [] };
    const proposed = Object.fromEntries(proposal.assignments.map(a => [a.key, a]));
    for (const k of kinds) expect(proposed[k.toUpperCase()].permission).toBe('ask');
    // 2. Edit: the user grants full access to Codex and Turbo to Antigravity, and leaves the others.
    const edited: Input[] = proposal.assignments.map(a =>
        a.key === 'CODEX' || a.key === 'AGY' ? { ...a, permission: 'full' } : a,
    );
    s.tasks.command({
        op: 'autosave',
        task,
        revision: t.planRevision ?? 0,
        phase: t.phase,
        excluded: [],
        assignments: edited.map(planInput),
    });
    const draft = Object.fromEntries(editorRows(t).map(a => [a.key, a]));
    const want = { CODEX: 'full', CLAUDE: 'ask', AGY: 'full', DSH: 'ask' } as const;
    for (const [key, permission] of Object.entries(want)) expect(draft[key].permission, key).toBe(permission);
    // 3. Approval needs the explicit full-access list; omitting it never approves silently.
    const selected = editorRows(t);
    const confirm = (full: string[]) =>
        s.tasks.command({
            op: 'confirmPlan',
            task,
            phase: t.phase,
            revision: t.planRevision ?? 0,
            full,
        });
    expect(() => confirm([])).toThrow();
    expect(t.assignments).toHaveLength(0);
    expect(fullKeys(t, selected)).toEqual(['CODEX', 'AGY']);
    confirm(fullKeys(t, selected));
    const approved = Object.fromEntries(t.assignments.map(a => [a.key, a]));
    // 4. Effective: what the provider adapter actually receives at dispatch.
    const effective: Record<string, Record<string, unknown>> = {};
    for (const a of t.assignments) {
        const id = s.tasks.launch(t, a, 'dispatch');
        effective[a.key] = { ...s.active.get(id)!.options };
        s.active.get(id)!.n.end('completed');
    }
    const table = Object.keys(want).map(key => [
        key,
        proposed[key].permission,
        draft[key].permission,
        approved[key].permission,
        effective[key].permission,
    ]);
    expect(table).toEqual(Object.entries(want).map(([key, p]) => [key, 'ask', p, p, p]));
    // Island defaults (all elevated here) did not leak into untouched planner rows.
    expect(approved.CLAUDE.permission).toBe('ask');
    expect(effective.DSH).toMatchObject({ permission: 'ask' });
    for (const key of Object.keys(want)) expect(effective[key], key).not.toHaveProperty('fast');
});

// ---------- Renderer: the settings page itself ----------

class Host extends EventTarget {
    get ownerDocument() {
        return globalThis.document;
    }
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    style = { setProperty() {} };
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    childNodes: Host[] = [];
    parentNode: Host | null = null;
    nodeValue = '';
    value = '';
    checked = false;
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
    ) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    // ReactDOM marks the chosen option through this flat list, including inside optgroups.
    get options() {
        return this.findAll(n => n.tagName === 'OPTION');
    }
    // Like a real single select, choosing one option clears the others.
    private chosen = false;
    get selected() {
        return this.chosen;
    }
    set selected(v: boolean) {
        let select = this.parentNode;
        while (select && select.tagName !== 'SELECT') select = select.parentNode;
        if (v) for (const o of select?.options ?? []) o.chosen = false;
        this.chosen = v;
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
        this.childNodes = this.childNodes.filter(c => c !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
        if (k === 'value') this.value = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    querySelector(): Host | null {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { top: 0, left: 0, width: 100, height: 32 };
    }
    focus() {}
    scrollIntoView() {}
    closest() {
        return null;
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
const saved = vi.fn(async (_: Settings) => {});
const api = {
    settings: saved,
    refreshModels: vi.fn(async () => {}),
    islandExecutable: async () => '',
    shortcut: async () => ({ exists: false, valid: true }),
    detect: async () => '',
    proxySource: async () => ({ mode: 'auto' }),
    shellInfo: async () => null,
    platform: 'win32',
} as unknown as Api;
const roots: Root[] = [];
let createRoot: typeof import('react-dom/client').createRoot;
beforeAll(async () => {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
            body: element('body'),
            documentElement: Object.assign(element('html'), { dataset: {} }),
            createElement: element,
            createElementNS: (_: string, tag: string) => element(tag),
            createTextNode: (text: string) => Object.assign(new Host('#text', 3), { nodeValue: text }),
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
        }),
    );
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
    createRoot = (await import('react-dom/client')).createRoot;
});
afterEach(() => {
    while (roots.length) act(() => roots.pop()!.unmount());
    saved.mockClear();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

function snapshot() {
    const settings = defaults('zh-TW');
    settings.onboarded = true;
    const x = four(settings);
    const { models, acp } = catalogsFor(x);
    for (const k of kinds) Object.assign(x[k], { proxyMode: undefined });
    x.codex.workerModel = 'syn-gpt-b';
    x.codex.proxyMode = 'off';
    x.codex.workerMemory = true;
    const s = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        work: {},
        logs: {},
        models,
        acp,
        modelStatus: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    } as unknown as Snapshot;
    return { s, x };
}
async function open(s: Snapshot, island: Island, focusAccess = false) {
    const host = new Host('DIV');
    const root = createRoot(host as unknown as Element);
    roots.push(root);
    await act(async () => {
        root.render(
            createElement(SettingsPane, {
                snapshot: s,
                initial: s.settings,
                islandId: island.id,
                api,
                done: () => {},
                focusAccess,
            }),
        );
        await Promise.resolve();
    });
    const cls = (c: string) => (n: Host) => (n.attrs.class ?? '').split(' ').includes(c);
    const page = {
        host,
        access: () => host.find(cls('island-access'))!,
        segments: () => page.access().findAll(n => n.attrs.role === 'radio'),
        checked: () => page.segments().find(n => n.attrs['aria-checked'] === 'true')?.attrs['data-high'],
        note: () => host.find(n => n.attrs['data-testid'] === 'provider-access-note'),
        provider: () =>
            host.find(
                n =>
                    n.tagName === 'SELECT' &&
                    !!n.find(o => o.tagName === 'OPTION' && o.attrs.value === 'acp'),
            )!,
        model: () => host.find(n => n.attrs['data-testid'] === 'model-picker')!,
        effort: () =>
            host.find(n => n.tagName === 'SELECT' && n.attrs['aria-label'] === tr('chat.defaultEffort'))!,
        value: (select: Host) => select.options.find(o => o.selected)?.value,
        change: async (select: Host, value: string) => {
            await act(async () => {
                select.value = value;
                Simulate.change(select as unknown as Element, {
                    target: { value } as unknown as EventTarget,
                });
                await Promise.resolve();
            });
        },
        save: async () => {
            const button = host.find(
                n => n.tagName === 'BUTTON' && n.textContent === tr('settings.saveSettings'),
            )!;
            await act(async () => {
                Simulate.click(button as unknown as Element);
                await Promise.resolve();
            });
            expect(saved).toHaveBeenCalledTimes(1);
            return saved.mock.calls[0][0].islands.find(i => i.id === island.id)!;
        },
        unsaved: () => host.textContent.includes(tr('settings.unsaved')),
    };
    return page;
}

test.each(kinds)(
    '%s: the default access entry is the first island field, reachable and highlighted',
    async k => {
        const { s, x } = snapshot();
        const page = await open(s, x[k], true);
        const access = page.access();
        expect(access.attrs['data-elevated']).toBe('true');
        expect(access.attrs['data-highlight']).toBe('true');
        const form = page.host.find(n => (n.attrs.class ?? '').includes('island-defaults'))!;
        expect(form.childNodes[0]).toBe(access);
        expect(page.segments()).toHaveLength(k === 'codex' || k === 'claude' ? 3 : 2);
        expect(page.checked()).toBe('true');
        expect(access.textContent).toContain(
            tr(k === 'codex' || k === 'claude' ? 'models.defaultPermission' : 'models.defaultMode'),
        );
    },
);

test.each(kinds)('%s: switching model and effort keeps the saved access default', async k => {
    const { s, x } = snapshot();
    const page = await open(s, x[k]);
    // Reopening shows the saved values, not the provider defaults.
    expect([page.value(page.model()), page.value(page.effort())]).toEqual([x[k].model, x[k].effort]);
    const next = catalogs[k][1].model;
    await page.change(page.model(), next);
    const effort = page
        .effort()
        .findAll(o => o.tagName === 'OPTION')
        .map(o => o.attrs.value)
        .find(v => v)!;
    await page.change(page.effort(), effort);
    expect(page.checked()).toBe('true');
    expect(page.note()).toBeUndefined();
    const island = await page.save();
    expect(island).toMatchObject({ model: next, effort });
    expect(accessOf(island)).toEqual(accessOf(x[k]));
});

test('provider round trip restores saved access, route, members and model instead of resetting them', async () => {
    const { s, x } = snapshot();
    const page = await open(s, x.codex);
    await page.change(page.provider(), 'claude');
    // Leaving the saved provider resets access with a notice and clears catalog-specific IDs.
    expect(page.note()?.textContent).toContain(tr('chat.fullAccess'));
    expect(page.checked()).toBe('false');
    expect(page.value(page.model())).toBe('');
    expect(page.value(page.effort())).toBe('');
    await page.change(page.provider(), 'codex');
    expect(page.note()).toBeUndefined();
    expect(page.checked()).toBe('true');
    expect([page.value(page.model()), page.value(page.effort())]).toEqual(['syn-gpt-a', 'xhigh']);
    expect(page.unsaved()).toBe(false);
    const island = await page.save();
    expect(island).toEqual(x.codex);
});

test('ACP round trip restores Turbo and the Antigravity preset', async () => {
    const { s, x } = snapshot();
    const page = await open(s, x.agy);
    await page.change(page.provider(), 'codex');
    expect(page.note()?.textContent).toContain(tr('models.turbo'));
    await page.change(page.provider(), 'acp');
    expect(page.note()).toBeUndefined();
    expect(page.checked()).toBe('true');
    expect(page.unsaved()).toBe(false);
    expect(await page.save()).toEqual(x.agy);
});
