import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import React, { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Simulate } from 'react-dom/test-utils';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { AgentCatalog } from '../../src/renderer/agent-catalog';
import { SettingsPane } from '../../src/renderer/settings';
import { AcpSetupGuide, PwshSetupGuide } from '../../src/renderer/setup-guides';
import { ShellNote } from '../../src/renderer/shell-note';
import { allowedAgentLink, nodeDocs, pwshDocs, pwshReleases } from '../../src/shared/agents';
import { languages, setLanguage, t, tr } from '../../src/shared/i18n';
import {
    acpPreviewScript,
    assessAcpSetup,
    assessPwsh,
    buildPwshGuide,
    hasCompletedTurn,
    PWSH_WINGET_COMMAND,
    pwshPreviewScript,
} from '../../src/shared/setup-guides';
import type { Api, Island, ShellInfo, Snapshot } from '../../src/shared/types';

function scratch() {
    const base = path.resolve('.cache/150-SETUP/unit');
    fs.mkdirSync(base, { recursive: true });
    return fs.mkdtempSync(path.join(base, 'case-'));
}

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
    open = false;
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
        if (k === 'value') this.value = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    showModal() {
        this.open = true;
    }
    close() {
        this.open = false;
    }
    focus() {}
    scrollIntoView() {}
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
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
    id(id: string) {
        return this.find(n => n.attrs['data-testid'] === id);
    }
}

const roots: Root[] = [];
beforeAll(() => {
    const element = (tag: string) => new Host(tag.toUpperCase());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), {
            coop: undefined,
            HTMLIFrameElement: class {},
            innerWidth: 820,
            innerHeight: 600,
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
            createTextNode: (text: string) => {
                const n = new Host('#text', 3);
                n.nodeValue = text;
                return n;
            },
            queryCommandSupported: () => false,
            querySelector: () => null,
            querySelectorAll: () => [],
        }),
    );
});
afterEach(() => {
    while (roots.length) act(() => roots.pop()!.unmount());
    (window as unknown as { coop?: Api }).coop = undefined;
    setLanguage('zh-TW');
    vi.restoreAllMocks();
});
afterAll(() => {
    vi.unstubAllGlobals();
});

async function mount(ui: ReactElement) {
    const host = new Host('DIV');
    const root = createRoot(host as unknown as Element);
    roots.push(root);
    await act(async () => {
        root.render(ui);
        await Promise.resolve();
    });
    return {
        host,
        rerender: async (next: ReactElement) => {
            await act(async () => {
                root.render(next);
                await Promise.resolve();
            });
        },
    };
}

async function click(node?: Host) {
    expect(node).toBeDefined();
    await act(async () => {
        Simulate.click(node as unknown as Element);
        await Promise.resolve();
    });
}

function makeSnapshot(extra: Partial<Snapshot> = {}): Snapshot {
    const settings = defaults('zh-TW');
    const base = settings.islands[0];
    const dsh: Island = {
        ...structuredClone(base),
        id: 'isle-dsh',
        name: 'DeepSeek',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
        exe: '',
        home: '',
    };
    const agy: Island = {
        ...structuredClone(base),
        id: 'isle-agy',
        name: 'Antigravity',
        provider: 'acp',
        preset: 'antigravity',
        args: ['acp'],
        exe: '',
        home: '',
    };
    settings.islands.push(dsh, agy);
    return {
        settings,
        state: { projects: [{ id: 'p1', name: 'Demo', path: 'X:/demo' }], threads: [], tasks: [] },
        logs: {},
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        ...extra,
    };
}

function makeApi(overrides: Partial<Api> = {}): Api {
    return {
        platform: 'win32',
        agentCatalog: vi.fn(async () => ({})),
        shellInfo: vi.fn(async () => ({ pwsh: null })),
        agentLink: vi.fn(async () => {}),
        copyAgentCommand: vi.fn(async () => {}),
        copyDshWeb: vi.fn(async () => {}),
        detect: vi.fn(async () => ''),
        refreshModels: vi.fn(async () => {}),
        islandExecutable: vi.fn(async () => ''),
        proxySource: vi.fn(async () => ({ mode: 'auto' })),
        shortcut: vi.fn(async () => ({ exists: false, valid: true })),
        settings: vi.fn(async () => {}),
        snapshot: vi.fn(async () => makeSnapshot()),
        ...overrides,
    } as unknown as Api;
}

function runNode(scriptPath: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
        execFile(
            process.execPath,
            [scriptPath, ...args],
            { env, timeout: 15000, windowsHide: true, encoding: 'utf8' },
            (err, stdout, stderr) => {
                resolve({
                    code:
                        err && typeof (err as NodeJS.ErrnoException).code === 'number'
                            ? Number((err as NodeJS.ErrnoException).code)
                            : err
                              ? 1
                              : 0,
                    stdout: stdout || '',
                    stderr: stderr || '',
                });
            },
        );
    });
}

test('official links whitelist, OS separation, and zero silent install or privilege escalation', () => {
    for (const url of [pwshDocs, pwshReleases, nodeDocs]) {
        expect(allowedAgentLink(url)).toBe(true);
        expect(allowedAgentLink(url + '?evil=1')).toBe(false);
    }

    const pwshWin = buildPwshGuide({ pwsh: null }, 'win32')!;
    expect(pwshWin.installCommand).toBe(PWSH_WINGET_COMMAND);
    expect(allowedAgentLink(pwshWin.docsLink.url)).toBe(true);
    expect(allowedAgentLink(pwshWin.releasesLink.url)).toBe(true);
    expect(buildPwshGuide({ pwsh: null }, 'darwin')).toBeNull();
    expect(buildPwshGuide({ pwsh: null }, 'linux')).toBeNull();

    // Preview scripts must remain read-only and strictly OS-separated.
    const pwshScript = pwshPreviewScript().body;
    expect(pwshScript).not.toMatch(/Start-Process.*RunAs|bypassPermissions|dangerously-skip-permissions/i);
    expect(pwshScript).not.toMatch(/^\s*winget\s+install/m);

    for (const target of ['dsh', 'antigravity'] as const) {
        const winScript = acpPreviewScript(target, 'win32').body;
        const macScript = acpPreviewScript(target, 'darwin').body;
        expect(winScript).not.toMatch(/curl\s+-fsSL.*\|\s*bash|Finder|Dock/i);
        expect(macScript).not.toMatch(/winget|PowerShell|\.exe|\.cmd|irm\s+/i);
        expect(macScript).not.toMatch(/^\s*(?:curl\s+.*\|\s*bash|npm\s+install|sudo\s+)/m);
        expect(winScript).not.toMatch(/^\s*(?:irm\s+.*\|\s*iex|npm\s+install|Start-Process.*RunAs)/m);
    }

    // Repository scripts in scripts/setup/ obey the same safety invariants.
    const winPs1 = fs.readFileSync(path.resolve('scripts/setup/setup-windows.ps1'), 'utf8');
    const macSh = fs.readFileSync(path.resolve('scripts/setup/setup-macos.sh'), 'utf8');
    const verifyMjs = fs.readFileSync(path.resolve('scripts/setup/verify-acp.mjs'), 'utf8');
    expect(winPs1).not.toMatch(/Start-Process.*RunAs|\bInvoke-Expression\b/i);
    expect(macSh).not.toMatch(/PowerShell|winget|\.exe\b|^\s*sudo\b/im);
    expect(macSh).toContain('Finder/Dock');
    expect(verifyMjs).toContain('protocolVersion: 1');
    expect(verifyMjs).toContain('not_verified');
});

test('PowerShell 7 states: missing, old, unknown version, verified, re-detect recovery, preview/cancel, macOS hidden', async () => {
    expect(assessPwsh(null, 'win32').state).toBe('missing');
    expect(assessPwsh({ pwsh: null }, 'win32').state).toBe('missing');
    expect(assessPwsh({ pwsh: { path: 'C:\\pwsh.exe', version: undefined } }, 'win32').state).toBe('unknown');
    expect(assessPwsh({ pwsh: { path: 'C:\\pwsh.exe', version: 'custom' } }, 'win32').state).toBe('unknown');
    expect(assessPwsh({ pwsh: { path: 'C:\\pwsh.exe', version: '5.1.19041' } }, 'win32').state).toBe('old');
    expect(assessPwsh({ pwsh: { path: 'C:\\pwsh.exe', version: '7.5.1' } }, 'win32').state).toBe('verified');
    expect(assessPwsh({ pwsh: null }, 'darwin').state).toBe('not_applicable');

    // macOS ShellNote renders nothing.
    const macApi = makeApi({ platform: 'darwin', shellInfo: vi.fn(async () => null) });
    const macMounted = await mount(createElement(ShellNote, { api: macApi }));
    expect(macMounted.host.id('shell-note')).toBeUndefined();
    expect(macApi.shellInfo).not.toHaveBeenCalled();

    // Windows ShellNote: error -> retry missing -> preview/cancel -> re-detect verified.
    let callCount = 0;
    const responses: Array<() => Promise<ShellInfo | null>> = [
        async () => {
            throw new Error('Offline IPC check failed');
        },
        async () => ({ pwsh: null }),
        async () => ({ pwsh: { path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', version: '7.5.1' } }),
    ];
    const winApi = makeApi({
        platform: 'win32',
        shellInfo: vi.fn(() => responses[Math.min(callCount++, responses.length - 1)]()),
    });
    const { host } = await mount(createElement(ShellNote, { api: winApi }));
    expect(host.textContent).toContain('Offline IPC check failed');

    // Re-detect into missing state: exactly ONE official docs button (no duplication).
    await click(host.id('pwsh-redetect'));
    expect(host.id('pwsh-setup-guide')?.attrs['data-state']).toBe('missing');
    const docsButtons = host.findAll(
        n => n.tagName === 'BUTTON' && n.textContent.includes(tr('shell.install')),
    );
    expect(docsButtons).toHaveLength(1);
    expect(host.textContent).toContain(PWSH_WINGET_COMMAND);
    expect(host.id('pwsh-fallbacks')?.textContent).toContain(tr('setup.fbNoWingetTitle'));
    expect(host.id('pwsh-fallbacks')?.textContent).toContain('CODEX_POWERSHELL_PATH');

    // Preview script, then Cancel without copying or opening links.
    await click(host.id('pwsh-preview-script'));
    expect(host.id('setup-script-pwsh-win32')).toBeDefined();
    await click(host.id('setup-script-cancel-pwsh-win32'));
    expect(host.id('setup-script-pwsh-win32')).toBeUndefined();
    expect(winApi.agentLink).not.toHaveBeenCalled();
    expect(winApi.settings).not.toHaveBeenCalled();

    // After user installs PowerShell 7 and clicks Re-detect -> verified.
    await click(host.id('pwsh-redetect'));
    expect(host.id('pwsh-setup-guide')?.attrs['data-state']).toBe('verified');
    expect(host.textContent).toContain('7.5.1');
});

test('SETUP-ACP honest status: installed != handshake != live connection; agy models != agy acp; cached != live', () => {
    const s = makeSnapshot();
    const dsh = s.settings.islands.find(i => i.preset === 'dsh')!;
    const agy = s.settings.islands.find(i => i.preset === 'antigravity')!;

    // 1. Fresh missing environment: nothing verified.
    const dshMissing = assessAcpSetup({
        target: 'dsh',
        platform: 'win32',
        status: { state: 'missing' },
    });
    expect(dshMissing.checks.map(c => [c.id, c.state])).toEqual([
        ['node', 'unknown'],
        ['dsh-cli', 'action'],
        ['dsh-web', 'pending'],
        ['dsh-acp', 'pending'],
        ['live-turn', 'pending'],
    ]);
    expect(dshMissing.handshakeVerified).toBe(false);
    expect(dshMissing.liveConnected).toBe(false);

    // 2. Old Node blocks dsh separately.
    const dshOldNode = assessAcpSetup({
        target: 'dsh',
        platform: 'darwin',
        status: { state: 'old', reason: 'dsh.node' },
    });
    expect(dshOldNode.checks.find(c => c.id === 'node')?.state).toBe('action');
    expect(dshOldNode.checks.find(c => c.id === 'dsh-cli')?.state).toBe('warn');
    expect(dshOldNode.pathHintKey).toBe('setup.macFinderPathShort');

    // 3. Installed CLI alone never marks handshake or live connection verified.
    const dshInstalled = assessAcpSetup({
        target: 'dsh',
        platform: 'win32',
        status: { state: 'installed', version: '0.2.2-rc.5' },
        snapshot: s,
        island: dsh,
    });
    expect(dshInstalled.checks.find(c => c.id === 'dsh-cli')?.state).toBe('verified');
    expect(dshInstalled.checks.find(c => c.id === 'dsh-acp')?.state).toBe('pending');
    expect(dshInstalled.checks.find(c => c.id === 'live-turn')?.state).toBe('pending');
    expect(dshInstalled.handshakeVerified).toBe(false);
    expect(dshInstalled.liveConnected).toBe(false);

    // 4. Cached ACP from disk is warned, NOT marked live-verified.
    s.acp = {
        [dsh.id]: {
            version: '0.2.2-rc.5',
            cached: true,
            defaults: {},
            modes: [],
            models: [
                {
                    model: '["deepseek-account","deepseek-flash"]',
                    group: 'deepseek-account',
                    efforts: [],
                    default: true,
                },
            ],
        },
    };
    const dshCached = assessAcpSetup({ target: 'dsh', platform: 'win32', snapshot: s, island: dsh });
    expect(dshCached.checks.find(c => c.id === 'dsh-cli')?.state).toBe('warn');
    expect(dshCached.checks.find(c => c.id === 'dsh-acp')?.state).toBe('warn');
    expect(dshCached.handshakeVerified).toBe(false);
    expect(dshCached.liveConnected).toBe(false);

    // 5. Live ACP handshake verifies handshake only, NOT first live connection.
    s.acp[dsh.id].cached = false;
    s.models[dsh.id] = s.acp[dsh.id].models;
    const dshLiveAcp = assessAcpSetup({ target: 'dsh', platform: 'win32', snapshot: s, island: dsh });
    expect(dshLiveAcp.handshakeVerified).toBe(true);
    expect(dshLiveAcp.liveConnected).toBe(false);
    expect(dshLiveAcp.checks.find(c => c.id === 'dsh-web')?.state).toBe('warn');

    // 6. Antigravity: `agy models` list does NOT count as `agy acp` handshake.
    s.models[agy.id] = [{ model: 'gemini-4-neon', efforts: ['low', 'high'], default: true }];
    const agyModelsOnly = assessAcpSetup({
        target: 'antigravity',
        platform: 'win32',
        status: { state: 'installed', version: '1.5.25' },
        snapshot: s,
        island: agy,
    });
    expect(agyModelsOnly.checks.find(c => c.id === 'agy-cli')?.state).toBe('verified');
    expect(agyModelsOnly.checks.find(c => c.id === 'agy-acp')?.state).toBe('pending');
    expect(agyModelsOnly.checks.find(c => c.id === 'agy-acp')?.detailKey).toBe('setup.agyModelsNotAcp');
    expect(agyModelsOnly.canProbeInApp).toBe(false);
    expect(agyModelsOnly.liveConnected).toBe(false);

    // 7. Unknown / unparseable detect output never verifies CLI.
    const agyUnknown = assessAcpSetup({
        target: 'antigravity',
        platform: 'win32',
        detectedText: 'C:\\tools\\agy.exe · dev-snapshot',
        snapshot: s,
        island: agy,
    });
    expect(agyUnknown.checks.find(c => c.id === 'agy-cli')?.state).toBe('unknown');

    // 8. Auth failure / interrupted / failed turns never verify live connection.
    s.state.threads.push({
        id: 'th-dsh',
        project: 'p1',
        island: dsh.id,
        title: 'Test',
        options: { model: '', effort: '', permission: 'ask' },
    });
    s.logs['th-dsh'] = [
        { seq: 1, at: 100, threadId: 'th-dsh', kind: 'turn.started', data: {} },
        { seq: 2, at: 150, threadId: 'th-dsh', kind: 'error', data: { category: 'auth' } },
        { seq: 3, at: 200, threadId: 'th-dsh', kind: 'turn.ended', data: { status: 'failed' } },
    ];
    expect(hasCompletedTurn(s, dsh.id)).toBe(false);
    const dshAuthFail = assessAcpSetup({ target: 'dsh', platform: 'win32', snapshot: s, island: dsh });
    expect(dshAuthFail.liveConnected).toBe(false);
    expect(dshAuthFail.checks.find(c => c.id === 'dsh-web')?.state).toBe('action');
    expect(dshAuthFail.checks.find(c => c.id === 'live-turn')?.state).toBe('action');

    // 9. Only an actual completed turn marks live connection verified.
    s.logs['th-dsh'].push(
        { seq: 4, at: 300, threadId: 'th-dsh', kind: 'turn.started', data: {} },
        { seq: 5, at: 400, threadId: 'th-dsh', kind: 'turn.ended', data: { status: 'completed' } },
    );
    expect(hasCompletedTurn(s, dsh.id)).toBe(true);
    const dshConnected = assessAcpSetup({ target: 'dsh', platform: 'win32', snapshot: s, island: dsh });
    expect(dshConnected.liveConnected).toBe(true);
    expect(dshConnected.checks.find(c => c.id === 'live-turn')?.state).toBe('verified');
    expect(dshConnected.checks.find(c => c.id === 'dsh-web')?.state).toBe('verified');
});

test('Onboarding AgentCatalog: Windows vs macOS branching, no duplicate install buttons, re-detect and cancel', async () => {
    const s = makeSnapshot();
    const scanWin = {
        codex: { state: 'missing' as const },
        claude: { state: 'missing' as const },
        antigravity: { state: 'missing' as const },
        dsh: { state: 'missing' as const },
        deepseek: { state: 'setup' as const },
    };
    const winApi = makeApi({
        platform: 'win32',
        agentCatalog: vi.fn(async () => scanWin),
        shellInfo: vi.fn(async () => ({ pwsh: null })),
    });
    const win = await mount(createElement(AgentCatalog, { welcome: s, api: winApi, close: () => {} }));
    expect(win.host.id('setup-launch-pwsh')).toBeDefined();
    expect(win.host.id('mac-path-hint')).toBeUndefined();

    // Open Antigravity guide while card already displays its install button -> no duplicate install copy button inside guide!
    await click(win.host.id('setup-toggle-antigravity'));
    expect(win.host.id('acp-setup-guide-antigravity')).toBeDefined();
    expect(win.host.id('setup-copy-antigravity-install')).toBeUndefined();
    expect(win.host.id('acp-setup-guide-antigravity')?.textContent).toContain(
        tr('setup.useCardInstallAbove'),
    );

    // Close guide cleanly.
    await click(win.host.id('setup-close-antigravity'));
    expect(win.host.id('acp-setup-guide-antigravity')).toBeUndefined();

    // Open DeepSeek Harness guide (dsh is folded under More agents when missing) -> single install command available.
    await click(win.host.id('setup-launch-dsh'));
    expect(win.host.id('acp-setup-guide-dsh')).toBeDefined();
    expect(win.host.id('setup-copy-dsh-install')).toBeDefined();

    // macOS onboarding: no PowerShell 7 launcher, shows Finder/Dock PATH hint.
    const macApi = makeApi({
        platform: 'darwin',
        agentCatalog: vi.fn(async () => scanWin),
        shellInfo: vi.fn(async () => null),
    });
    const mac = await mount(createElement(AgentCatalog, { welcome: s, api: macApi, close: () => {} }));
    expect(mac.host.id('setup-launch-pwsh')).toBeUndefined();
    expect(mac.host.id('mac-path-hint')).toBeDefined();
    await click(mac.host.id('setup-launch-dsh'));
    expect(mac.host.id('acp-setup-guide-dsh')?.attrs['data-platform']).toBe('darwin');
    expect(mac.host.id('acp-setup-guide-dsh')?.textContent).not.toContain('winget');
});

test('SettingsPane ACP setup guide: re-detect recovery, saved-only handshake probe, and script preview cancel', async () => {
    const s = makeSnapshot();
    const dsh = s.settings.islands.find(i => i.preset === 'dsh')!;
    let detectCalls = 0;
    const api = makeApi({
        platform: 'win32',
        detect: vi.fn(async () => {
            if (detectCalls++ === 0) throw new Error('ENOENT: dsh not found');
            return 'C:\\tools\\dsh.cmd · dsh 0.2.2-rc.5';
        }),
        refreshModels: vi.fn(async () => {}),
    });
    (window as unknown as { coop: Api }).coop = api;

    const { host } = await mount(
        createElement(SettingsPane, {
            snapshot: s,
            initial: s.settings,
            islandId: dsh.id,
            api,
            done: () => {},
        }),
    );

    await click(host.id('island-setup-toggle'));
    expect(host.id('acp-setup-guide-dsh')).toBeDefined();

    // First detect fails -> action state; retry succeeds -> verified CLI, still unverified handshake/live.
    await click(host.id('setup-redetect-dsh'));
    expect(host.id('setup-check-dsh-cli')?.attrs['data-state']).toBe('action');
    await click(host.id('setup-redetect-dsh'));
    expect(host.id('setup-check-dsh-cli')?.attrs['data-state']).toBe('verified');
    expect(host.id('setup-check-dsh-acp')?.attrs['data-state']).toBe('pending');
    expect(host.id('setup-check-live-turn')?.attrs['data-state']).toBe('pending');

    // Trigger in-app ACP handshake check for saved dsh island.
    await click(host.id('setup-handshake-dsh'));
    expect(api.refreshModels).toHaveBeenCalledWith(dsh.id, true);

    // Preview script then cancel: zero side effects.
    await click(host.id('setup-preview-script-dsh'));
    expect(host.id('setup-script-dsh-win32')).toBeDefined();
    await click(host.id('setup-script-cancel-dsh-win32'));
    expect(host.id('setup-script-dsh-win32')).toBeUndefined();
    expect(api.settings).not.toHaveBeenCalled();
});

test('scripts/setup/verify-acp.mjs covers missing, old, unknown, permission, offline, auth, stdin-wait, handshake, and cancel', async () => {
    const dir = scratch();
    const verifier = path.resolve('scripts/setup/verify-acp.mjs');
    const fakeCli = path.join(dir, 'fake-cli.mjs');
    const fakeNodeOld = path.join(dir, 'fake-node-old.cmd');
    const fakeNodeOk = path.join(dir, 'fake-node-ok.cmd');

    fs.writeFileSync(
        fakeCli,
        `import readline from 'node:readline';
const mode = process.env.FAKE_ACP_MODE || 'ok';
if (process.argv.includes('--version')) {
    if (mode === 'unknown-ver') { console.log('custom build without semver'); process.exit(0); }
    if (mode === 'old-agy') { console.log('agy 1.5.0'); process.exit(0); }
    if (mode === 'perm') { console.error('EACCES: permission denied'); process.exit(1); }
    console.log(process.env.FAKE_VER || '0.2.2-rc.5');
    process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method !== 'initialize') return;
    if (mode === 'stdin-wait') return;
    if (mode === 'offline') { console.error('ENOTFOUND api.example.invalid'); process.exit(1); }
    if (mode === 'auth') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } }));
        process.exit(0);
    }
    console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
            protocolVersion: 1,
            agentInfo: { name: 'Fake ACP', version: process.env.FAKE_VER || '0.2.2-rc.5' },
            agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
        },
    }));
});
`,
    );

    // 1. Missing binary.
    const missing = await runNode(verifier, [
        '--target',
        'antigravity',
        '--exe',
        path.join(dir, 'absent.exe'),
        '--json',
    ]);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout)).toMatchObject({
        checks: {
            cli: { status: 'missing' },
            liveConnection: { status: 'not_verified' },
        },
    });

    // 2. Old agy version.
    const oldAgy = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'old-agy' },
    );
    expect(oldAgy.code).toBe(1);
    expect(JSON.parse(oldAgy.stdout).checks.cli).toMatchObject({ status: 'old', version: '1.5.0' });

    // 3. Unknown version never marked ready.
    const unknown = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'unknown-ver' },
    );
    expect(unknown.code).toBe(1);
    expect(JSON.parse(unknown.stdout).checks.cli.status).toBe('unknown_version');

    // 4. Permission denied.
    const perm = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'perm' },
    );
    expect(perm.code).toBe(1);
    expect(JSON.parse(perm.stdout).checks.cli.status).toBe('permission_denied');

    // 5. Offline failure during handshake.
    const offline = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'offline', FAKE_VER: '1.5.25' },
    );
    expect(offline.code).toBe(1);
    expect(JSON.parse(offline.stdout).checks.acp.status).toBe('offline');

    // 6. Auth required (-32000).
    const auth = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'auth', FAKE_VER: '1.5.25' },
    );
    expect(auth.code).toBe(1);
    expect(JSON.parse(auth.stdout).checks.acp.status).toBe('auth_required');

    // 7. Silent stdin wait times out cleanly with explicit stdin explanation.
    const stdinWait = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--timeout-ms',
            '350',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'stdin-wait', FAKE_VER: '1.5.25' },
    );
    expect(stdinWait.code).toBe(1);
    expect(JSON.parse(stdinWait.stdout).checks.acp).toMatchObject({
        status: 'timeout_waiting_stdin',
        stdinNote: expect.stringContaining('stdin'),
    });

    // 8. Valid ACP v1 initialize handshake -> verified handshake, STILL liveConnection = not_verified!
    const ok = await runNode(
        verifier,
        [
            '--target',
            'antigravity',
            '--platform',
            'darwin',
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_ACP_MODE: 'ok', FAKE_VER: '1.5.25' },
    );
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({
        checks: {
            cli: { status: 'installed', version: '1.5.25', macFinderPathWarning: true },
            acp: { status: 'verified', protocolVersion: 1 },
            liveConnection: { status: 'not_verified' },
        },
    });

    // 9. DeepSeek Harness Node < 24.9.0 blocked vs Node >= 24.9.0 + ACP handshake verified (still liveConnection = not_verified).
    const fakeNodeScript = path.join(dir, 'node-ver.mjs');
    fs.writeFileSync(fakeNodeScript, 'console.log(process.env.FAKE_NODE_VER || "v22.10.0");\n');
    void fakeNodeOld;
    void fakeNodeOk;
    const dshNodeOld = await runNode(
        verifier,
        [
            '--target',
            'dsh',
            '--node-exe',
            process.execPath,
            '--node-arg',
            fakeNodeScript,
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            '--profile',
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_NODE_VER: 'v22.10.0', FAKE_ACP_MODE: 'ok', FAKE_VER: '0.2.2-rc.5' },
    );
    expect(dshNodeOld.code).toBe(1);
    expect(JSON.parse(dshNodeOld.stdout)).toMatchObject({
        checks: {
            node: { status: 'old', version: '22.10.0', minimum: '24.9.0' },
            acp: { status: 'skipped' },
            liveConnection: { status: 'not_verified' },
        },
    });

    const dshOk = await runNode(
        verifier,
        [
            '--target',
            'dsh',
            '--node-exe',
            process.execPath,
            '--node-arg',
            fakeNodeScript,
            '--exe',
            process.execPath,
            '--version-arg',
            fakeCli,
            '--version-arg',
            '--version',
            '--arg',
            fakeCli,
            '--arg',
            '--profile',
            '--arg',
            'acp',
            '--json',
        ],
        { ...process.env, FAKE_NODE_VER: 'v24.9.0', FAKE_ACP_MODE: 'ok', FAKE_VER: '0.2.2-rc.5' },
    );
    expect(dshOk.code).toBe(0);
    expect(JSON.parse(dshOk.stdout)).toMatchObject({
        checks: {
            node: { status: 'ok', version: '24.9.0' },
            cli: { status: 'installed', version: '0.2.2-rc.5' },
            acp: { status: 'verified', protocolVersion: 1 },
            liveConnection: { status: 'not_verified' },
        },
    });

    // 10. Verify cancellation via SIGTERM while waiting on stdin does not hang.
    const cancelOut = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        stdout: string;
    }>(resolve => {
        const child = spawn(
            process.execPath,
            [
                verifier,
                '--target',
                'antigravity',
                '--exe',
                process.execPath,
                '--version-arg',
                fakeCli,
                '--version-arg',
                '--version',
                '--arg',
                fakeCli,
                '--arg',
                'acp',
                '--timeout-ms',
                '10000',
                '--json',
            ],
            { env: { ...process.env, FAKE_ACP_MODE: 'stdin-wait', FAKE_VER: '1.5.25' }, windowsHide: true },
        );
        let stdout = '';
        child.stdout.on('data', d => (stdout += d.toString('utf8')));
        setTimeout(() => child.kill('SIGTERM'), 250);
        child.once('close', (code, signal) => resolve({ code, signal, stdout }));
    });
    expect(cancelOut.code !== 0 || cancelOut.signal === 'SIGTERM').toBe(true);
});

test.skipIf(process.platform !== 'win32')(
    'scripts/setup/setup-windows.ps1 runs read-only under PowerShell 5.1 with isolated env before/after install',
    async () => {
        const dir = scratch();
        const script = path.resolve('scripts/setup/setup-windows.ps1');
        const emptyBin = path.join(dir, 'empty');
        const fakePrograms = path.join(dir, 'ProgramFiles');
        fs.mkdirSync(emptyBin, { recursive: true });
        fs.mkdirSync(fakePrograms, { recursive: true });

        const sysRoot = process.env.SystemRoot || 'C:\\Windows';
        const psHome = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0');
        const user = path.join(dir, 'user');
        const local = path.join(user, 'local');
        const roaming = path.join(user, 'roaming');
        const modules = path.join(dir, 'modules');
        const shadow = path.join(modules, 'SetupProbe');
        for (const p of [local, roaming, shadow]) fs.mkdirSync(p, { recursive: true });

        // A module exporting "node" is not the Node CLI. Even importing it to
        // discover commands is observable, and may be very slow on CI hosts.
        const imported = path.join(dir, 'imported.txt');
        fs.writeFileSync(
            path.join(shadow, 'SetupProbe.psm1'),
            [
                "[IO.File]::WriteAllText([IO.Path]::Combine($env:TEMP, 'imported.txt'), 'loaded')",
                "function node { 'not a CLI' }",
                'Export-ModuleMember -Function node',
            ].join('\r\n'),
        );

        const runPs = (env: NodeJS.ProcessEnv, extraArgs: string[] = []) =>
            new Promise<{ code: string | number; stdout: string; detail: string }>(resolve => {
                const started = Date.now();
                const stages: string[] = [];
                const abort = new AbortController();
                let entry = false;
                let timer = setTimeout(() => abort.abort(), 45000);
                const child = execFile(
                    path.join(psHome, 'powershell.exe'),
                    [
                        '-NoLogo',
                        '-NoProfile',
                        '-NonInteractive',
                        '-ExecutionPolicy',
                        'Bypass',
                        '-File',
                        script,
                        '-Json',
                        ...extraArgs,
                    ],
                    {
                        env: {
                            SystemRoot: sysRoot,
                            WINDIR: sysRoot,
                            PATHEXT: '.COM;.EXE;.BAT;.CMD',
                            ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
                            ProgramFiles: fakePrograms,
                            USERPROFILE: user,
                            HOMEDRIVE: path.parse(user).root.slice(0, -1),
                            HOMEPATH: user.slice(2),
                            HOME: user,
                            COOPLAND_SETUP_TRACE: '1',
                            APPDATA: roaming,
                            LOCALAPPDATA: local,
                            PSModulePath: [modules, path.join(psHome, 'Modules')].join(';'),
                            PSModuleAnalysisCachePath: path.join(local, 'analysis-cache'),
                            TEMP: dir,
                            TMP: dir,
                            ...env,
                        },
                        cwd: dir,
                        signal: abort.signal,
                        windowsHide: true,
                        encoding: 'utf8',
                    },
                    (err, stdout, stderr) => {
                        clearTimeout(timer);
                        const code = abort.signal.aborted
                            ? entry
                                ? 'script_timeout'
                                : 'startup_timeout'
                            : err
                              ? (err.code ?? err.signal ?? 'spawn_error')
                              : entry
                                ? 0
                                : 'missing_entry';
                        // Log only fixed stage names and durations, never paths, commands or raw output.
                        const kind = stderr?.match(/FullyQualifiedErrorId\s*:\s*([a-zA-Z0-9_.-]+)/)?.[1];
                        const detail = ['PowerShell 5.1', code, Date.now() - started + 'ms', kind, ...stages]
                            .filter(Boolean)
                            .join(' ');
                        resolve({ code, stdout: stdout || '', detail });
                    },
                );
                let pending = '';
                child.stderr?.setEncoding('utf8').on('data', text => {
                    const lines = (pending + text).split(/\r?\n/);
                    pending = lines.pop()!;
                    for (const line of lines) {
                        const stage = /^setup:(entry|management|utility|pwsh|dsh|agy|json|blocked)$/.exec(
                            line,
                        )?.[1];
                        if (!stage) continue;
                        stages.push(stage + '@' + (Date.now() - started));
                        if (stage === 'entry' && !entry) {
                            entry = true;
                            clearTimeout(timer);
                            timer = setTimeout(() => abort.abort(), 15000);
                        } else if (stage === 'blocked' && env.FAKE_DSH_BLOCK) {
                            // Exercise the same watchdog without spending 15s in a deliberately stuck shim.
                            clearTimeout(timer);
                            timer = setTimeout(() => abort.abort(), 250);
                        }
                    }
                });
            });

        // Before install: no pwsh, no winget, no dsh, no agy.
        const before = await runPs({ PATH: emptyBin });
        if (process.env.CI) console.info(before.detail);
        expect(before.code, before.detail).toBe(0);
        expect(fs.existsSync(imported)).toBe(false);
        const beforeJson = JSON.parse(before.stdout);
        expect(beforeJson.readOnly).toBe(true);
        expect(beforeJson.checks.pwsh).toMatchObject({
            status: 'missing',
            wingetAvailable: false,
            installCommand: null,
        });
        expect(beforeJson.checks.pwsh.fallback).toContain('CODEX_POWERSHELL_PATH');
        expect(beforeJson.checks.dsh.node.status).toBe('missing');
        expect(beforeJson.checks.dsh.cli.status).toBe('missing');
        expect(beforeJson.checks.agy.cli.status).toBe('missing');
        expect(beforeJson.checks.dsh.liveConnection).toBe('not_verified');
        expect(beforeJson.checks.agy.liveConnection).toBe('not_verified');

        // Unknown pwsh version (stub file exists at CODEX_POWERSHELL_PATH, cannot parse version).
        const badPwsh = path.join(dir, 'pwsh.exe');
        fs.writeFileSync(badPwsh, 'not-a-pe-binary');
        const unknown = await runPs({ PATH: emptyBin, CODEX_POWERSHELL_PATH: badPwsh }, ['-Target', 'pwsh']);
        expect(unknown.code, unknown.detail).toBe(0);
        expect(['unknown_version', 'permission_denied']).toContain(
            JSON.parse(unknown.stdout).checks.pwsh.status,
        );

        // After install of fake dsh & agy via isolated PATH (.cmd wrappers printing versions).
        const fakeBin = path.join(dir, 'bin');
        fs.mkdirSync(fakeBin, { recursive: true });
        fs.writeFileSync(path.join(fakeBin, 'node.cmd'), '@echo off\r\necho v24.9.0\r\n');
        fs.writeFileSync(path.join(fakeBin, 'dsh.cmd'), '@echo off\r\necho dsh 0.2.2-rc.5\r\n');
        fs.writeFileSync(path.join(fakeBin, 'agy.cmd'), '@echo off\r\necho agy 1.5.25\r\n');
        const after = await runPs({ PATH: fakeBin + ';' + path.join(sysRoot, 'System32') }, [
            '-Target',
            'all',
        ]);
        expect(after.code, after.detail).toBe(0);
        const afterJson = JSON.parse(after.stdout);
        expect(afterJson.checks.dsh.node).toMatchObject({ status: 'ok', version: '24.9.0' });
        expect(afterJson.checks.dsh.cli).toMatchObject({ status: 'installed', version: '0.2.2-rc.5' });
        expect(afterJson.checks.agy.cli).toMatchObject({ status: 'installed', version: '1.5.25' });
        // Still never marks live connection verified.
        expect(afterJson.checks.dsh.liveConnection).toBe('not_verified');
        expect(afterJson.checks.agy.liveConnection).toBe('not_verified');

        // PowerShell package shims on PATH still work, including their normal
        // module-loading policy. No real executable or account is needed.
        const wrappers = path.join(dir, 'PS shims');
        fs.mkdirSync(wrappers);
        fs.writeFileSync(
            path.join(wrappers, 'dsh.ps1'),
            [
                "if ($PSModuleAutoLoadingPreference -eq 'None') { throw 'Leaked discovery policy' }",
                "if ($env:FAKE_DSH_BLOCK) { [Console]::Error.WriteLine('setup:blocked'); [Threading.Thread]::Sleep(30000) }",
                "'dsh 0.2.2-rc.5'",
            ].join('\r\n'),
        );
        const shim = await runPs({ PATH: wrappers + ';' + fakeBin + ';' + path.join(sysRoot, 'System32') }, [
            '-Target',
            'dsh',
        ]);
        expect(shim.code, shim.detail).toBe(0);
        const shimCli = JSON.parse(shim.stdout).checks.dsh.cli;
        expect(path.basename(shimCli.path)).toBe('dsh.ps1');
        expect(shimCli).toMatchObject({
            status: 'installed',
            version: '0.2.2-rc.5',
        });
        const blocked = await runPs(
            { PATH: wrappers + ';' + fakeBin + ';' + path.join(sysRoot, 'System32'), FAKE_DSH_BLOCK: '1' },
            ['-Target', 'dsh'],
        );
        expect(blocked.code, blocked.detail).toBe('script_timeout');
        expect(blocked.detail).toContain('blocked@');
        expect(fs.existsSync(imported)).toBe(false);
    },
    // Five bounded hosts; do not charge cold process startup to the setup script.
    120000,
);

test('all eight languages render setup guides without missing keys or placeholders, and narrow CSS rules exist', () => {
    const s = makeSnapshot();
    const dsh = s.settings.islands.find(i => i.preset === 'dsh')!;
    const agy = s.settings.islands.find(i => i.preset === 'antigravity')!;
    const modesCss = fs.readFileSync(path.resolve('src/renderer/modes.css'), 'utf8');
    expect(modesCss).toContain('.setup-guide');
    expect(modesCss).toContain('@media (max-width: 850px)');
    expect(modesCss).toContain('@container (max-width: 560px)');
    expect(modesCss).toContain('overflow-wrap: anywhere');

    for (const lang of languages) {
        setLanguage(lang);
        const pwshHtml = renderToStaticMarkup(
            createElement(PwshSetupGuide, { info: { pwsh: null }, platform: 'win32' }),
        );
        const dshWinHtml = renderToStaticMarkup(
            createElement(AcpSetupGuide, {
                input: {
                    target: 'dsh',
                    platform: 'win32',
                    status: { state: 'missing' },
                    snapshot: s,
                    island: dsh,
                },
            }),
        );
        const agyMacHtml = renderToStaticMarkup(
            createElement(AcpSetupGuide, {
                input: {
                    target: 'antigravity',
                    platform: 'darwin',
                    status: { state: 'old', version: '1.5.0' },
                    snapshot: s,
                    island: agy,
                },
            }),
        );
        for (const html of [pwshHtml, dshWinHtml, agyMacHtml]) {
            expect(html, lang).not.toMatch(/setup\.[a-zA-Z0-9_]+/);
            expect(html, lang).not.toMatch(/\{(?:os|name|min|rec|version|cli|cmd|v)\}/);
        }
        expect(pwshHtml, lang).toContain(t(lang, 'shell.title'));
        expect(dshWinHtml, lang).toContain(t(lang, 'setup.stageHandshake'));
        expect(agyMacHtml, lang).toContain(t(lang, 'setup.macFinderPathShort'));
    }
});
