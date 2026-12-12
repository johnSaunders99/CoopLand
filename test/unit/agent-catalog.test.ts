import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test, expect, vi, afterEach } from 'vitest';
import { agents, agentFor, allowedAgentLink, isEndpoint } from '../../src/shared/agents';
import { Store, defaults, validIsland } from '../../src/main/store';
import { createEndpoint, endpointFile } from '../../src/main/endpoints';
import { probeAgent, probeCatalog } from '../../src/main/agent-catalog';
import { launchArgs, shimTarget } from '../../src/main/providers/shim';
import { Wire, locate, codexVersion, compareVersions, pickCodex } from '../../src/main/providers/wire';
import { Service } from '../../src/main/service';
import { outfits } from '../../src/shared/island-art';
import { history, money } from '../../src/shared/history';
import { tempDir } from '../fixtures/temp-dir';
const temp = () => tempDir(path.resolve('.cache/test/agent-catalog-'));
const fakeShim = path.resolve('test/fakes/fake-acp.cmd');
const modern = fs.readFileSync(fakeShim, 'utf8');
// Byte fixtures: cmd-shim v2.1.0 (legacy), v5.0.0/6.0.2/7.0.0/8.0.0
// (fake-acp.cmd), v9.0.2 (final-pathext); direct-exe is identical from v5 to v9.
const fixture = (name: string) =>
    fs.readFileSync(path.resolve('test/fixtures/cmd-shim', name + '.cmd'), 'utf8');
const legacy = fixture('legacy-node'),
    latest = fixture('final-pathext-node');
afterEach(() => {
    vi.unstubAllEnvs();
});
test('catalog sources, ACP argv, character overrides and exact external destinations', () => {
    const i = defaults().islands[0];
    expect(new Set(agents.map(a => a.id)).size).toBe(15);
    for (const a of agents) {
        expect(a.verified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(a.source).toMatch(/^https:\/\//);
        expect(allowedAgentLink(a.source)).toBe(true);
        expect(allowedAgentLink(a.source + '?redirect=elsewhere')).toBe(false);
        if (a.kind === 'acp' && a.bin) expect(a.args.length).toBeGreaterThan(0);
        expect(a.args.join(' ')).not.toMatch(/skip-permissions|yolo|always-approve|trust-all/);
        if (a.character)
            expect(outfits([{ ...i, character: a.character }])[0].character.key).toBe(a.character);
    }
    expect(
        outfits([{ ...i, preset: 'deepseek', name: 'DeepSeek', character: 'mimo' }])[0].character.key,
    ).toBe('mimo');
});
test('version probe never takes launch arguments; presence is not login', async () => {
    const a = agentFor('antigravity')!,
        run = vi.fn(async () => 'agy 1.5.0');
    expect((await probeAgent(a, null, run)).state).toBe('missing');
    expect(run).not.toHaveBeenCalled();
    expect((await probeAgent(a, process.execPath, run)).state).toBe('old');
    expect(run).toHaveBeenCalledWith(process.execPath, ['--version']);
    run.mockResolvedValue('agy 1.5.22');
    expect(await probeAgent(a, process.execPath, run)).toMatchObject({
        state: 'installed',
        version: '1.5.22',
    });
    expect(agents.filter(a => a.minimum).map(a => a.id)).toEqual(['antigravity']);
    expect(agentFor('kiro')?.command).toBeUndefined();
    run.mockResolvedValue('1.0.104');
    expect((await probeAgent(agentFor('grok')!, process.execPath, run)).state).toBe('installed');
    run.mockResolvedValue('no version');
    expect((await probeAgent(a, process.execPath, run)).state).toBe('setup');
    run.mockResolvedValue('2.1.3');
    expect((await probeAgent(agentFor('deepseek')!, process.execPath, run)).state).toBe('setup');
});
test('isolated catalog scanner exercises the version executable and all four statuses', async () => {
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_DATA', temp());
    vi.stubEnv('COOPLAND_SCENARIO', 'catalog-old');
    const result = await probeCatalog();
    expect(Object.keys(result)).toHaveLength(agents.length);
    expect(result.codex).toMatchObject({ state: 'installed', version: '4.0.0' });
    expect(result.antigravity).toMatchObject({ state: 'old', version: '1.5.0' });
    expect(result.qwen.state).toBe('missing');
    expect(result.deepseek).toMatchObject({ state: 'setup', version: '4.0.0' });
    expect(result['custom-acp'].state).toBe('setup');
});
test('npm cmd-shim exact Node templates: reject changed grammar, escape paths, and ambiguous targets', () => {
    const dir = temp(),
        shim = path.join(dir, 'tool.cmd');
    const store = (text: string) => fs.writeFileSync(shim, text);
    for (const text of [modern, legacy, latest]) {
        expect(shimTarget(text)).toBe('fake-acp.mjs');
        for (const bad of [
            text + 'echo ignored',
            text.replace('fake-acp', 'a&b'),
            text.replace('fake-acp.mjs', 'a.js" "b.mjs'),
            text.replace('fake-acp.mjs', '..\\outside.mjs'),
        ]) {
            store(bad);
            expect(() => launchArgs(shim, [])).toThrow();
        }
    }
    store(modern);
    fs.writeFileSync(path.join(dir, 'fake-acp.mjs'), '');
    expect(() => launchArgs(shim, [], [])).toThrow(/Node\.js/);
    fs.writeFileSync(path.join(dir, 'node.exe'), '');
    expect(launchArgs(shim, ['--acp'], [path.dirname(process.execPath)]).exe).toBe(
        path.join(dir, 'node.exe'),
    );
    expect(() => launchArgs('unknown.bat', [])).toThrow();
});
test('extensionless targets require a Node shebang without arguments or environment assignments', () => {
    const dir = temp(),
        shim = path.join(dir, 'tool.cmd'),
        script = path.join(dir, 'tool');
    fs.writeFileSync(path.join(dir, 'node.exe'), '');
    for (const src of [legacy, modern, latest]) {
        fs.writeFileSync(shim, src.replace('fake-acp.mjs', 'tool'));
        for (const line of ['#!/usr/bin/env node', '#!/usr/local/bin/node']) {
            fs.writeFileSync(script, line + '\r\nrest');
            expect(launchArgs(shim, ['--version'], [])).toEqual({
                exe: path.join(dir, 'node.exe'),
                args: [script, '--version'],
            });
        }
        for (const line of [
            '#!/bin/sh',
            '#!/usr/bin/env node --flag',
            '#!/usr/bin/env ENV=1 node',
            'not a shebang',
        ]) {
            fs.writeFileSync(script, line);
            expect(() => launchArgs(shim, [], [])).toThrow();
        }
        for (const bad of [
            src.replace('"%_prog%"  ', '"%_prog%" --flag '),
            src.replace(') ELSE (', 'SET MODE=one\r\n) ELSE ('),
            src.replace('  ' + (src === legacy ? '@SET' : 'SET'), ' ' + (src === legacy ? '@SET' : 'SET')),
            src.replace(/node/g, 'python'),
        ])
            expect(() => shimTarget(bad)).toThrow();
    }
});
test('direct exe wrappers preserve argv without Node and reject other target types and junction escapes', () => {
    const dir = temp(),
        sub = path.join(dir, 'node_modules', 'sample', 'bin'),
        shim = path.join(dir, 'tool.cmd');
    fs.mkdirSync(sub, { recursive: true });
    for (const src of [fixture('legacy-exe'), fixture('direct-exe')]) {
        fs.writeFileSync(shim, src);
        const exe = path.join(sub, 'tool.exe');
        fs.writeFileSync(exe, '');
        expect(launchArgs(shim, ['acp'], [])).toEqual({ exe, args: ['acp'] });
        for (const name of ['tool.cmd', 'tool.bat', 'tool.ps1', 'tool', 'tool.js']) {
            fs.writeFileSync(path.join(sub, name), '');
            fs.writeFileSync(shim, src.replace('tool.exe', name));
            expect(() => launchArgs(shim, [], [])).toThrow();
        }
        expect(() => shimTarget(src + 'echo extra')).toThrow();
    }
    const outside = temp();
    fs.writeFileSync(path.join(outside, 'tool.exe'), '');
    fs.symlinkSync(outside, path.join(dir, 'linked'), 'junction');
    fs.writeFileSync(shim, fixture('direct-exe').replace('node_modules\\sample\\bin', 'linked'));
    expect(() => launchArgs(shim, [], [])).toThrow();
});
// npm's .cmd shims exist only on Windows; on macOS npm links the script itself.
test.skipIf(process.platform !== 'win32')(
    'explicit npm shim drives the fake ACP agent through initialize, session/new and one full turn',
    async () => {
        const root = temp();
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_FAKE', '0');
        vi.stubEnv('PATH', path.dirname(process.execPath));
        const i = { ...defaults().islands[0], provider: 'acp' as const, exe: fakeShim, args: ['--acp'] };
        validIsland(i);
        const w = new Wire(
            i,
            i.args,
            root,
            'test',
            () => {},
            () => undefined,
            () => {},
            () => {},
        );
        try {
            expect((await w.rpc('test', 'initialize', { protocolVersion: 1 })).protocolVersion).toBe(1);
            const { sessionId } = await w.rpc('test', 'session/new', { cwd: root, mcpServers: [] });
            expect(
                await w.rpc('test', 'session/prompt', {
                    sessionId,
                    prompt: [{ type: 'text', text: '[[fake:plain]]' }],
                }),
            ).toMatchObject({ stopReason: 'end_turn', usage: {} });
        } finally {
            w.child.stdin.end();
            w.close();
        }
    },
);
// Windows install folders and .exe names; macos.test.ts covers the macOS folders.
test.skipIf(process.platform !== 'win32')(
    'fixed agy directory and explicit paths resolve independently of npm and PATH',
    () => {
        const local = temp(),
            bin = path.join(local, 'agy', 'bin');
        fs.mkdirSync(bin, { recursive: true });
        fs.writeFileSync(path.join(bin, 'agy.exe'), '');
        vi.stubEnv('PATH', '');
        vi.stubEnv('LOCALAPPDATA', local);
        vi.stubEnv('USERPROFILE', local);
        const i = { ...defaults().islands[0], provider: 'acp' as const, args: ['acp'] };
        expect(locate(i)).toBe(path.join(bin, 'agy.exe'));
        expect(locate({ ...i, preset: 'kiro' })).toBeNull();
        expect(locate({ ...i, exe: fakeShim })).toBe(fakeShim);
        const native = defaults().islands[0],
            codex = path.join(bin, 'codex.exe');
        fs.writeFileSync(codex, '');
        vi.stubEnv('PATH', bin);
        // Existing islands without a preset now compare PATH too (2026-12-09), so an npm install is found without the desktop app.
        expect(locate(native)).toBe(codex);
        expect(locate({ ...native, preset: 'codex' })).toBe(codex);
    },
);
test('the newest Codex install wins; unreadable versions keep the desktop-first order', () => {
    expect(codexVersion('codex-cli 0.169.0-alpha.11.1')).toEqual({ core: [0, 169, 0], pre: 'alpha.11.1' });
    expect(codexVersion('v24.23.0')).toBeNull();
    const v = (s: string) => codexVersion('codex-cli ' + s)!,
        name = (x: ReturnType<typeof v>) => x.core.join('.') + (x.pre ? '-' + x.pre : '');
    expect(
        ['0.174.0-alpha.17', '0.175.0', '0.174.0', '0.174.0-alpha.9', '0.169.0-alpha.11.1']
            .map(v)
            .sort(compareVersions)
            .map(name),
    ).toEqual(['0.169.0-alpha.11.1', '0.174.0-alpha.9', '0.174.0-alpha.17', '0.174.0', '0.175.0']);
    const known: Record<string, string> = {
            desktop: 'codex-cli 0.169.0-alpha.11.1',
            npm: 'codex-cli 0.175.0',
        },
        read = (f: string) => (known[f] ? codexVersion(known[f]) : null);
    expect(pickCodex(['desktop', 'npm'], read)).toBe('npm');
    expect(pickCodex(['desktop', 'broken'], read)).toBe('desktop');
    expect(pickCodex(['broken', 'desktop'], read)).toBe('desktop');
    expect(pickCodex(['first', 'second'], () => null)).toBe('first');
    expect(pickCodex([], read)).toBeNull();
});
test('templates are fresh, strictly isolated and never reopened by settings migration', () => {
    const root = temp(),
        s = new Store(root);
    for (const a of agents.filter(a => a.kind === 'claude-endpoint')) {
        const v = createEndpoint(root, a.id),
            f = path.join(v.home, 'settings.json');
        expect(v.home).toBe(path.join(root, 'endpoints', v.id));
        const env = JSON.parse(fs.readFileSync(f, 'utf8')).env;
        expect(env.ANTHROPIC_AUTH_TOKEN).toBe('');
        expect(env.ANTHROPIC_BASE_URL).toMatch(/^https:/);
        expect(env).toHaveProperty('ANTHROPIC_DEFAULT_SONNET_MODEL');
        expect(env).not.toHaveProperty('CLAUDE_CODE_EFFORT_LEVEL');
        if (a.id === 'glm')
            expect(env).toMatchObject({
                API_TIMEOUT_MS: '3000000',
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            });
        const island = { ...s.settings.islands[1], ...v, preset: a.id };
        s.configure({ ...s.settings, islands: [...s.settings.islands, island] });
        fs.writeFileSync(f, 'deliberately not JSON');
        expect(new Store(root).settings.islands.at(-1)).toEqual(island);
    }
    expect(s.settings.islands.slice(0, 2).map(isEndpoint)).toEqual([false, false]);
    expect(() => validIsland({ ...s.settings.islands[0], preset: 'unknown' })).toThrow();
});
test('saved endpoint homes follow the data root on reopen and overwrite renderer input', async () => {
    const root = temp(),
        next = temp(),
        db = new Store(root),
        island = { ...db.settings.islands[1], ...createEndpoint(root, 'glm'), preset: 'glm' };
    db.configure({
        ...db.settings,
        islands: [...db.settings.islands, { ...island, home: 'renderer input' }],
    });
    const saved = (dir: string) =>
        JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).islands.at(-1);
    expect(saved(root)).toEqual(island);
    fs.cpSync(root, next, { recursive: true });
    const moved = new Store(next),
        home = path.join(next, 'endpoints', island.id);
    expect(moved.settings.islands.at(-1)?.home).toBe(home);
    expect(saved(next).home).toBe(home);
    vi.stubEnv('COOPLAND_DATA', next);
    const svc = new Service(moved, () => {});
    try {
        const draft = { ...island, home: 'ignored' };
        svc.settings({ ...moved.settings, islands: [...moved.settings.islands.slice(0, -1), draft] });
        expect(saved(next).home).toBe(home);
        await expect(svc.detect(draft)).resolves.toEqual(expect.any(String));
        expect(() => svc.detect({ ...draft, id: '..' })).toThrow();
    } finally {
        svc.close();
    }
});
test('endpoint reveal accepts only UUIDs and physical files beneath the endpoint folder', () => {
    const root = temp(),
        v = createEndpoint(root, 'glm'),
        file = path.join(v.home, 'settings.json');
    fs.writeFileSync(file, 'not JSON');
    expect(endpointFile(root, v.id)).toBe(file);
    for (const key of [randomUUID(), 'not-a-uuid', '..', null])
        expect(() => endpointFile(root, key)).toThrow();
    const dirs = path.dirname(v.home),
        folder = randomUUID();
    fs.mkdirSync(path.join(dirs, folder, 'settings.json'), { recursive: true });
    expect(() => endpointFile(root, folder)).toThrow();
    const link = randomUUID();
    fs.symlinkSync(v.home, path.join(dirs, link), 'junction');
    expect(() => endpointFile(root, link)).toThrow();
});
test('endpoint turn keeps tokens, suppresses native quota and USD, then prices only by the configured model', async () => {
    const root = temp();
    vi.stubEnv('COOPLAND_DATA', root);
    const svc = new Service(new Store(root), () => {});
    try {
        const cfg = structuredClone(svc.db.settings),
            i = { ...cfg.islands[1], ...createEndpoint(root, 'deepseek'), preset: 'deepseek' };
        cfg.checkpoints.enabled = false;
        cfg.islands.push(i);
        svc.settings(cfg);
        await svc.limits.refresh(i.id, true);
        expect(svc.limits.values[i.id]).toBeUndefined();
        const t = svc.thread(svc.create(svc.project(root), i.id));
        svc.send(t.id, '[[fake:plain]]', t.options);
        await vi.waitFor(() => expect(svc.db.logs[t.id].some(e => e.kind === 'turn.ended')).toBe(true), {
            timeout: 6000,
        });
        const r = history(svc.snapshot()).find(r => r.thread === t.id)!;
        expect(r.cliCostUsd).toBeUndefined();
        expect(r.counts?.output).toBeGreaterThan(0);
        expect(money(r, [])).toEqual({ unpriced: true });
        expect(
            money(r, [
                {
                    id: i.id,
                    provider: 'claude',
                    model: r.model,
                    input: 1,
                    output: 1,
                    cacheRead: 1,
                    cacheWrite: 1,
                },
            ]).priced,
        ).toBeGreaterThan(0);
        expect(svc.limits.values[i.id]).toBeUndefined();
        const failed = svc.send(t.id, '[[fake:endpoint-auth]]', t.options);
        await vi.waitFor(() =>
            expect(
                svc.db.logs[t.id].find(e => e.turnId === failed && e.kind === 'error')?.data,
            ).toMatchObject({ category: 'auth', messageMsg: { code: 'agents.checkKey' } }),
        );
    } finally {
        svc.close();
    }
});
