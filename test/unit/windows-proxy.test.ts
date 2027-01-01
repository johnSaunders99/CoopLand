import { expect, test, vi } from 'vitest';
import { applyWindowsProxy, parseWindowsProxy } from '../../src/main/providers/windows-proxy';

const claude = { provider: 'claude' as const, exe: '', args: [] };
const agy = { provider: 'acp' as const, preset: 'antigravity', exe: '', args: ['acp'] };
const sample = (server: string) =>
    '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    ' + server + '\r\n';
const proxy = 'http://127.0.0.1:7890';
const read = () => parseWindowsProxy(sample('127.0.0.1:7890'));

test('Windows accepts only enabled manual loopback HTTP settings, including split protocols', () => {
    expect(read()).toEqual({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy });
    expect(parseWindowsProxy(sample('https=[::1]:1080; http=http://LOCALHOST:7891;'))).toEqual({
        HTTP_PROXY: 'http://localhost:7891',
        HTTPS_PROXY: 'http://[::1]:1080',
    });
    expect(parseWindowsProxy(sample('https=127.0.0.2:65535'))).toEqual({
        HTTPS_PROXY: 'http://127.0.0.2:65535',
    });
    const enabled = sample('localhost:8080');
    for (const invalid of [
        '',
        enabled.replace('0x1', '0x0'),
        enabled.replace('REG_DWORD', 'REG_SZ'),
        enabled.replace('ProxyEnable', 'Other'),
        enabled.replace('ProxyServer', 'Other'),
        enabled + 'AutoConfigURL REG_SZ http://localhost:8080/config.pac',
        enabled + 'AutoDetect REG_DWORD 0x1',
        enabled + enabled,
    ])
        expect(parseWindowsProxy(invalid)).toBeUndefined();
});

test('malformed, authenticated, remote or mixed routes cannot cause a partial fallback', () => {
    for (const server of [
        '127.1:7890',
        '127.0.0.256:8888',
        '192.0.2.1:8080',
        'localhost.invalid:80',
        'http://token@localhost:8080',
        'localhost:7890/path',
        'http://localhost:7890?extra',
        'localhost:0',
        'localhost:65536',
        'localhost:8080#xyz',
        'http://[::2]:8888',
        'socks5://127.0.0.1:1080',
        'http=localhost:123;socks=localhost:999',
        'http=localhost:123;https=remote.invalid:123',
        'https=localhost:1;https=localhost:2',
    ])
        expect(parseWindowsProxy(sample(server))).toBeUndefined();
});

test('an existing proxy in any case takes priority as a unit and never triggers a registry read', () => {
    for (const key of ['HTTP_PROXY', 'http_proxy', 'Https_Proxy', 'ALL_PROXY', 'all_proxy']) {
        const explicit = { [key]: 'existing', no_proxy: 'internal.invalid' };
        const env = { ...explicit };
        const lookup = vi.fn(read);
        applyWindowsProxy(claude, env, 'win32', lookup);
        expect(lookup).not.toHaveBeenCalled();
        expect(env).toEqual(explicit);
    }
});

test('only native Claude and Antigravity receive the fallback; bypass local MCP without losing exclusions', () => {
    for (const island of [claude, agy, { ...agy, preset: undefined }]) {
        const env: NodeJS.ProcessEnv = { no_proxy: 'internal.invalid,localhost', HTTP_PROXY: '' };
        applyWindowsProxy(island, env, 'win32', read);
        expect(env).toEqual({
            HTTP_PROXY: proxy,
            HTTPS_PROXY: proxy,
            NO_PROXY: 'internal.invalid,localhost,127.0.0.1,::1,[::1]',
        });
    }
    const lookup = vi.fn(read);
    for (const island of [
        { ...claude, provider: 'codex' as const },
        { ...claude, preset: 'deepseek' },
        { ...claude, preset: 'custom-endpoint' },
        { ...agy, preset: 'custom-acp' },
        { ...agy, preset: 'dsh' },
    ])
        applyWindowsProxy(island, {}, 'win32', lookup);
    applyWindowsProxy(claude, { COOPLAND_FAKE: '1' }, 'win32', lookup);
    applyWindowsProxy(agy, {}, 'darwin', lookup);
    applyWindowsProxy(claude, {}, 'linux', lookup);
    expect(lookup).not.toHaveBeenCalled();
    const original = { No_Proxy: 'internal.invalid' };
    const env = { ...original };
    applyWindowsProxy(agy, env, 'win32', () => undefined);
    expect(env).toEqual(original);
});
