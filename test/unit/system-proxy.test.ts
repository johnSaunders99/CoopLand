import path from 'node:path';
import fs from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { applyCliProxy, parseMacProxy, proxySource } from '../../src/main/providers/system-proxy';
import { proxyMode, sameProxy, validProxyMode } from '../../src/shared/cli-proxy';
import { catalogIsland } from '../../src/shared/modes';
import { agents } from '../../src/shared/agents';
import { category } from '../../src/main/providers/normalize';
import { errorValue } from '../../src/shared/i18n';
import { Store, validIsland } from '../../src/main/store';
import { Service } from '../../src/main/service';
import * as probe from '../../src/main/model-probe';
import { tempDir } from '../fixtures/temp-dir';

const claude = { provider: 'claude' as const, args: [], exe: '' };
const agy = { provider: 'acp' as const, preset: 'antigravity', args: ['acp'], exe: '' };
const codex = { ...claude, provider: 'codex' as const };
const mac = (...lines: string[]) => '<dictionary> {\n' + lines.map(line => '  ' + line).join('\n') + '\n}';
const https = ['HTTPSEnable : 1', 'HTTPSProxy : 127.0.0.1', 'HTTPSPort : 7070'];
const http = ['HTTPEnable : 1', 'HTTPProxy : localhost', 'HTTPPort : 8080'];
const endpoints = { HTTP_PROXY: 'http://localhost:8080', HTTPS_PROXY: 'http://127.0.0.1:7070' };

test.each(['win32', 'darwin'] as const)(
    '%s: a fixed port survives core changes without reading system settings',
    platform => {
        const read = vi.fn(() => undefined);
        const mode = { fixed: '127.0.0.1:7890' };
        const url = 'http://' + mode.fixed;
        for (const island of [claude, agy, codex]) {
            const env: NodeJS.ProcessEnv = {
                Http_Proxy: 'old',
                HTTPS_PROXY: 'old',
                all_proxy: 'old',
                no_proxy: 'internal.invalid',
            };
            expect(proxySource(mode, env, platform, read)).toBe('fixedSource');
            applyCliProxy({ ...island, proxyMode: mode }, env, platform, read);
            expect(env).toMatchObject({ HTTP_PROXY: url, HTTPS_PROXY: url });
            expect(env.NO_PROXY).toBe('internal.invalid,localhost,127.0.0.1,::1,[::1]');
            expect(Object.values(env)).not.toContain('old');
            if (platform === 'darwin') {
                expect(env.http_proxy).toBe(url);
                expect(env.https_proxy).toBe(url);
                expect(env.no_proxy).toBe(env.NO_PROXY);
            }
        }
        const fake = { COOPLAND_FAKE: '1', http_proxy: 'unchanged' };
        expect(proxySource(mode, fake, platform, read)).toBe('simulated');
        applyCliProxy({ ...claude, proxyMode: mode }, fake, platform, read);
        expect(fake).toEqual({ COOPLAND_FAKE: '1', http_proxy: 'unchanged' });
        expect(read).not.toHaveBeenCalled();
    },
);

test('fixed routes accept literal loopback HTTP only; invalid settings never degrade to another proxy', () => {
    for (const fixed of ['http://LOCALHOST:1', '127.0.0.2:65535', '[::1]:8080']) {
        expect(validProxyMode({ fixed })).toBe(true);
        const env: NodeJS.ProcessEnv = {};
        applyCliProxy({ ...claude, proxyMode: { fixed } }, env);
        expect(env.HTTPS_PROXY).toBe('http://' + fixed.toLowerCase().replace(/^http:\/\//, ''));
    }
    const read = vi.fn(() => endpoints);
    expect(validProxyMode('fixed')).toBe(false);
    expect(validProxyMode({ fixed: 'localhost:3128', extra: true })).toBe(false);
    for (const fixed of [
        '',
        'localhost',
        'localhost:0',
        'localhost:65536',
        'localhost:8888/path',
        'localhost:3128\n',
        '127.1:7890',
        '127.00.0.1:7890',
        '127.0.0.256:7890',
        'http://user@localhost:3128',
        'https://localhost:7890',
        'socks5://localhost:7890',
        '0.0.0.0:7890',
        '[::2]:3128',
        'remote.invalid:8080',
    ]) {
        const mode = { fixed };
        const env = { HTTPS_PROXY: 'previous' };
        expect(validProxyMode(mode)).toBe(false);
        expect(proxySource(mode, env, 'win32', read)).toBe('fixedInvalid');
        expect(() => applyCliProxy({ ...claude, proxyMode: mode }, env, 'win32', read)).toThrow();
        expect(env).toEqual({ HTTPS_PROXY: 'previous' });
    }
    expect(read).not.toHaveBeenCalled();
});

test('scutil: only explicitly enabled global HTTP listeners on loopback are usable', () => {
    expect(
        parseMacProxy(
            mac(
                ...https,
                ...http,
                'ExceptionsList : <array> {',
                '  0 : *.local',
                '}',
                '__SCOPED__ : <dictionary> {',
                '  HTTPProxy : other.invalid',
                '}',
            ),
        ),
    ).toEqual(endpoints);
    expect(parseMacProxy(mac('HTTPEnable : 0', ...https))).toEqual({ HTTPS_PROXY: endpoints.HTTPS_PROXY });
    expect(parseMacProxy(mac('HTTPEnable : 1', 'HTTPProxy : ::1', 'HTTPPort : 1080'))).toEqual({
        HTTP_PROXY: 'http://[::1]:1080',
    });
    expect(
        parseMacProxy(mac('__SCOPED__ : <dictionary> {', ...https.map(line => '  ' + line), '}')),
    ).toBeUndefined();
    for (const bad of [
        ['SOCKSEnable : 1', 'SOCKSProxy : localhost', 'SOCKSPort : 1080'],
        [...https, 'ProxyAutoConfigEnable : 1'],
        [...https, 'ProxyAutoDiscoveryEnable : 1'],
        [...https, 'HTTPSUser : value'],
        [...https, 'HTTPSProxy : 127.0.0.2'],
        ['HTTPSEnable : 1', 'HTTPSProxy : user@localhost', 'HTTPSPort : 8888'],
        ['HTTPSEnable : 1', 'HTTPSProxy : remote.invalid', 'HTTPSPort : 8888'],
        ['HTTPSEnable : 1', 'HTTPSProxy : 127.0.0.1', 'HTTPSPort : 65536'],
        ['HTTPSEnable : 1', 'HTTPSProxy : 127.0.0.1'],
    ])
        expect(parseMacProxy(mac(...bad))).toBeUndefined();
});

test.each(['win32', 'darwin'] as const)(
    '%s: no proxy is a normal launch, and auto never replaces inherited values',
    platform => {
        for (const i of [claude, agy]) {
            const env = { Other: 'keep' };
            applyCliProxy(i, env, platform, () => undefined);
            expect(env).toEqual({ Other: 'keep' });
            expect(proxySource(proxyMode(i), env, platform, () => undefined)).toBe('none');
            const explicit = { All_pROXY: 'existing', no_proxy: 'internal.invalid' };
            const read = vi.fn(() => endpoints);
            applyCliProxy(i, explicit, platform, read);
            expect(explicit).toEqual({ All_pROXY: 'existing', no_proxy: 'internal.invalid' });
            expect(proxySource(proxyMode(i), explicit, platform, read)).toBe('environment');
            expect(read).not.toHaveBeenCalled();
        }
        expect(proxyMode(codex)).toBe('inherit');
        expect(proxyMode({ ...claude, preset: 'custom-endpoint' })).toBe('inherit');
        expect(proxyMode({ ...agy, preset: 'dsh' })).toBe('inherit');
        const env: NodeJS.ProcessEnv = { no_proxy: 'example.invalid' };
        applyCliProxy({ ...codex, proxyMode: 'auto' }, env, platform, () => endpoints);
        expect(env).toMatchObject(endpoints);
        expect(env.NO_PROXY).toContain('example.invalid');
        expect(env.NO_PROXY).toContain('127.0.0.1');
        if (platform === 'darwin') {
            expect(env.https_proxy).toBe(env.HTTPS_PROXY);
            expect(env.no_proxy).toBe(env.NO_PROXY);
        }
    },
);
test('inherit and off do not look up system settings; only the child copy changes', () => {
    const read = vi.fn(() => endpoints),
        source = { http_proxy: 'a', Https_Proxy: 'b', ALL_PROXY: 'c', NO_PROXY: 'test', PATH: 'base' };
    const env = { ...source };
    applyCliProxy({ ...claude, proxyMode: 'inherit' }, env, 'win32', read);
    expect(env).toEqual(source);
    applyCliProxy({ ...claude, proxyMode: 'off' }, env, 'darwin', read);
    expect(env).toEqual({ NO_PROXY: 'test', PATH: 'base' });
    expect(source.ALL_PROXY).toBe('c');
    expect(proxySource('off', source, 'darwin', read)).toBe('disabled');
    expect(read).not.toHaveBeenCalled();
});
test.each(['win32', 'darwin'] as const)(
    '%s: explicit system choice replaces aliases or stops before spawn',
    platform => {
        const island = { ...codex, proxyMode: 'system' as const };
        const env: NodeJS.ProcessEnv = { all_proxy: 'other', hTTp_ProXy: 'old' };
        for (const read of [() => undefined, () => ({ HTTP_PROXY: 'http://localhost:8888' })]) {
            expect(proxySource('system', env, platform, read)).toBe('missing');
            expect(() => applyCliProxy(island, env, platform, read)).toThrow('HTTPS');
            expect(env.all_proxy).toBe('other');
        }
        expect(proxySource('system', env, platform, () => endpoints)).toBe('local');
        applyCliProxy(island, env, platform, () => endpoints);
        expect(env).toMatchObject(endpoints);
        expect(env.all_proxy).toBeUndefined();
        expect(env.hTTp_ProXy).toBeUndefined();
    },
);
test('simulation does not inspect real settings or pass proxy addresses back to the renderer', () => {
    const read = vi.fn(() => endpoints);
    const env = { COOPLAND_FAKE: '1', HTTP_PROXY: 'private' };
    expect(proxySource('system', env, 'darwin', read)).toBe('simulated');
    applyCliProxy({ ...claude, proxyMode: 'system' }, env, 'win32', read);
    expect(read).not.toHaveBeenCalled();
    expect(proxySource('auto', {}, 'linux', read)).toBe('none');
    expect(proxySource('auto', { http_proxy: 'private' }, 'darwin', read)).toBe('environmentHttp');
    expect(proxySource('auto', {}, 'win32', () => ({ HTTP_PROXY: 'http://localhost:8080' }))).toBe(
        'localHttp',
    );
    expect(read).not.toHaveBeenCalled();
});

let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function setup() {
    const root = tempDir(path.resolve('.cache/test/proxy-mode-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const db = new Store(root);
    return { db, root };
}
test('per-island preferences survive restart and reset without breaking older settings readers', () => {
    const { db, root } = setup();
    const [a, b] = db.settings.islands;
    const settings = {
        ...db.settings,
        islands: [
            { ...a, proxyMode: 'system' as const },
            { ...b, proxyMode: 'off' as const },
        ],
    };
    db.configure(settings);
    expect(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).not.toContain('proxyMode');
    const reopened = new Store(root);
    expect(reopened.settings.islands.map(proxyMode)).toEqual(['system', 'off']);
    expect(() => validIsland({ ...a, proxyMode: 'url' as never })).toThrow();
    reopened.configure({ ...db.settings, islands: [a, b] });
    expect(new Store(root).settings.islands.map(proxyMode)).toEqual(['inherit', 'auto']);
    fs.writeFileSync(
        path.join(root, 'island-proxies.json'),
        JSON.stringify({
            [a.id]: { provider: 'claude', proxyMode: 'off' },
            [b.id]: { provider: 'claude', proxyMode: 'bogus' },
        }),
    );
    expect(new Store(root).settings.islands.map(proxyMode)).toEqual(['inherit', 'auto']);
});
test('fixed settings stay per island, survive restart and fail closed if the sidecar is damaged', async () => {
    const { db, root } = setup();
    const [a, b] = db.settings.islands;
    const mode = { fixed: 'localhost:7788' };
    const configured = { ...a, proxyMode: mode };
    db.configure({ ...db.settings, islands: [configured, b] });
    expect(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).not.toContain(mode.fixed);
    const reopened = new Store(root);
    expect(reopened.settings.islands.map(proxyMode)).toEqual([mode, 'auto']);
    expect(sameProxy(configured, reopened.settings.islands[0])).toBe(true);
    const created = await catalogIsland(
        agents.find(x => x.kind === 'claude-endpoint')!,
        'en',
        undefined,
        async () => ({ id: 'ep', home: '' }),
    );
    expect({ ...configured, ...created }.proxyMode).toBeUndefined();
    const bad = { fixed: 'remote.invalid:3128' };
    expect(() => validIsland({ ...a, proxyMode: bad })).toThrow();
    fs.writeFileSync(
        path.join(root, 'island-proxies.json'),
        JSON.stringify({
            [a.id]: { provider: a.provider, preset: a.preset, proxyMode: bad },
            [b.id]: { provider: b.provider, preset: 'different', proxyMode: mode },
        }),
    );
    const damaged = new Store(root);
    expect(damaged.settings.islands.map(proxyMode)).toEqual([{ fixed: '' }, 'auto']);
    const blocked = damaged.settings.islands[0];
    const error = vi.fn(() => applyCliProxy(blocked, {}, 'win32', () => endpoints));
    expect(error).toThrow();
    expect(category(errorValue(error.mock.results[0].value))).toBe('proxy');
    damaged.configure({ ...damaged.settings, islands: [a, b] });
    expect(new Store(root).settings.islands.map(proxyMode)).toEqual(['inherit', 'auto']);
});
test('routing changes retire only the edited island and cancel stale probes without losing model metadata', async () => {
    const { db } = setup();
    const s = (service = new Service(db, () => {}));
    const [a, b] = db.settings.islands;
    const rows = (s.models[a.id] = [{ model: 'stable', efforts: [], default: true }]);
    let aborted = false;
    vi.spyOn(probe, 'probeModels').mockImplementation(
        (_i, _root, signal) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                    aborted = true;
                    reject(Error('cancelled'));
                });
            }),
    );
    const close = vi.fn(),
        other = vi.fn();
    s.pool.set(a.id, { close } as never);
    s.pool.set(b.id, { close: other } as never);
    const pending = s.refreshModels(a.id, true);
    s.settings({ ...db.settings, islands: [{ ...a, proxyMode: 'off' }, b] });
    await pending;
    expect(aborted).toBe(true);
    expect(s.modelStatus[a.id].loading).not.toBe(true);
    expect(s.models[a.id]).toBe(rows);
    expect(close).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
});

test('re-saving a fixed route is a no-op; changing just its port retires old CLI and model probes', () => {
    const { db } = setup();
    const [a, b] = db.settings.islands;
    const route = (port: number) => ({
        ...db.settings,
        islands: [{ ...a, proxyMode: { fixed: 'localhost:' + port } }, b],
    });
    db.configure(route(7890));
    const s = (service = new Service(db, () => {}));
    const close = vi.fn();
    s.pool.set(a.id, { close } as never);
    const cancel = vi.fn();
    vi.spyOn(probe, 'probeModels').mockImplementation(
        (_i, _root, signal) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                    cancel();
                    reject(Error('cancelled'));
                });
            }),
    );
    const pending = s.refreshModels(a.id, true);
    s.settings(route(7890));
    expect(close).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    s.settings(route(7891));
    expect(close).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    return pending;
});
