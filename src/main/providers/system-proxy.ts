import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { localListener, proxyMode, type ProxyMode, type ProxySource } from '../../shared/cli-proxy';
import { MessageError, msg } from '../../shared/i18n';

type Proxies = Partial<Record<'HTTP_PROXY' | 'HTTPS_PROXY', string>>;

export function parseWindowsProxy(output: string): Proxies | undefined {
    let enabled = false,
        server: string | undefined;
    for (const line of output.split(/\r?\n/)) {
        const row = /^\s*(ProxyEnable|ProxyServer|AutoConfigURL|AutoDetect)\s+(\w+)\s*(.*?)\s*$/i.exec(line);
        if (!row) continue;
        const [, name, type, value] = row;
        switch (name.toLowerCase()) {
            case 'autoconfigurl':
                if (value) return;
                break;
            case 'autodetect':
                if (!/^(?:0x)?0+$/i.test(value)) return;
                break;
            case 'proxyenable':
                if (enabled || type !== 'REG_DWORD' || !/^(?:0x)?0*1$/i.test(value)) return;
                enabled = true;
                break;
            case 'proxyserver':
                if (server !== undefined || type !== 'REG_SZ') return;
                server = value;
        }
    }
    if (!enabled || !server) return;
    const both = localListener(server);
    if (both) return { HTTP_PROXY: both, HTTPS_PROXY: both };
    const result: Proxies = {};
    for (const part of server.replace(/;$/, '').split(';')) {
        const pair = /^(http|https)=(.+)$/i.exec(part.trim());
        if (!pair) return;
        const key = pair[1].toLowerCase() === 'http' ? 'HTTP_PROXY' : 'HTTPS_PROXY';
        const target = localListener(pair[2]);
        if (!target || result[key]) return;
        result[key] = target;
    }
    return result;
}

// scutil prints the active network's settings at the top level. Never treat per-interface
// values in __SCOPED__ or a PAC/SOCKS configuration as a global HTTP listener.
export function parseMacProxy(output: string): Proxies | undefined {
    const lines = output.trim().split(/\r?\n/);
    if (lines.shift() !== '<dictionary> {' || lines.pop() !== '}') return;
    const fields = new Map<string, string>();
    for (const line of lines) {
        const m = /^(?:  |\t)([A-Za-z_]+)\s*:\s*(.*?)\s*$/.exec(line);
        if (!m) continue;
        if (fields.has(m[1])) return;
        fields.set(m[1], m[2]);
    }
    for (const key of ['ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable'])
        if (fields.has(key) && fields.get(key) !== '0') return;
    if (fields.get('ProxyAutoConfigURLString') || fields.get('ProxyAutoConfigJavaScript')) return;
    const proxies: Proxies = {};
    for (const scheme of ['HTTP', 'HTTPS'] as const) {
        const enabled = fields.get(scheme + 'Enable');
        if (enabled === undefined || enabled === '0') continue;
        if (enabled !== '1' || fields.get(scheme + 'User') || fields.get(scheme + 'Password')) return;
        const host = fields.get(scheme + 'Proxy'),
            port = fields.get(scheme + 'Port');
        if (!host || !port || host.includes('/')) return;
        const url = localListener((host === '::1' ? '[::1]' : host) + ':' + port);
        if (!url) return;
        proxies[scheme === 'HTTP' ? 'HTTP_PROXY' : 'HTTPS_PROXY'] = url;
    }
    if (proxies.HTTP_PROXY || proxies.HTTPS_PROXY) return proxies;
}

// command() needs the child environment synchronously. Bound lookup time and cache only
// validated local endpoints, never registry output, scutil output or inherited credentials.
let cached: Proxies | undefined,
    nextRead = 0;
function systemProxy(refresh = false) {
    const now = Date.now();
    if (!refresh && now < nextRead) return cached;
    nextRead = now + 30000;
    cached = undefined;
    const read = (file: string, args: string[]) =>
        execFileSync(file, args, {
            windowsHide: true,
            shell: false,
            timeout: 750,
            maxBuffer: 65536,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
    try {
        if (process.platform === 'darwin') {
            cached = parseMacProxy(read('/usr/sbin/scutil', ['--proxy']));
        } else if (process.platform === 'win32') {
            const root = process.env.SystemRoot || 'C:\\Windows';
            if (!/^[a-z]:\\/i.test(root) || path.win32.normalize(root) !== root) return;
            cached = parseWindowsProxy(
                read(path.win32.join(root, 'System32', 'reg.exe'), [
                    'query',
                    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
                ]),
            );
        }
    } catch {
        // Only explicit system mode treats an unavailable local proxy as a launch error.
    }
    return cached;
}

const proxyKey = /^(?:https?|all)_proxy$/i;

function plan(
    mode: ProxyMode,
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
    read: () => Proxies | undefined,
): { source: ProxySource; proxies?: Proxies } {
    if (env.COOPLAND_FAKE === '1') return { source: 'simulated' };
    if (typeof mode === 'object') {
        const url = localListener(mode.fixed);
        if (!url) return { source: 'fixedInvalid' };
        return { source: 'fixedSource', proxies: { HTTP_PROXY: url, HTTPS_PROXY: url } };
    }
    if (mode === 'off') return { source: 'disabled' };
    if (mode !== 'system') {
        const present = Object.keys(env).filter(key => proxyKey.test(key) && env[key]?.trim());
        if (present.length)
            return {
                source: present.every(key => /^http_proxy$/i.test(key)) ? 'environmentHttp' : 'environment',
            };
        if (mode === 'inherit') return { source: 'none' };
    }
    const proxies = platform === 'win32' || platform === 'darwin' ? read() : undefined;
    // An explicit choice must not degrade to inherited or unproxied HTTPS requests.
    if (mode === 'system' && !proxies?.HTTPS_PROXY) return { source: 'missing' };
    return proxies ? { source: proxies.HTTPS_PROXY ? 'local' : 'localHttp', proxies } : { source: 'none' };
}

// The renderer only needs the source, never the proxy URL, user info or bypass list.
export function proxySource(
    mode: ProxyMode,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
    read: () => Proxies | undefined = () => systemProxy(true),
) {
    return plan(mode, env, platform, read).source;
}

export function applyCliProxy(
    island: Parameters<typeof proxyMode>[0],
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
    read: () => Proxies | undefined = () => systemProxy(proxyMode(island) === 'system'),
) {
    const mode = proxyMode(island);
    const { source, proxies } = plan(mode, env, platform, read);
    if (source === 'fixedInvalid') throw new MessageError(msg('proxy.fixedInvalid'));
    if (source === 'missing')
        throw new MessageError(
            msg('proxy.missing', {
                system: platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : '',
            }),
        );
    if (!proxies && source !== 'disabled') return;
    const keys = Object.keys(env);
    for (const key of keys) if (proxyKey.test(key)) delete env[key];
    if (!proxies) return;
    const bypass = new Set<string>();
    for (const key of keys) {
        if (/^no_proxy$/i.test(key)) {
            for (const item of (env[key] ?? '').split(',')) if (item.trim()) bypass.add(item.trim());
            delete env[key];
        }
    }
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) bypass.add(host);
    Object.assign(env, proxies, { NO_PROXY: [...bypass].join(',') });
    if (platform === 'darwin') {
        // Unix environments are case-sensitive, and some clients only consume lowercase names.
        for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'])
            if (env[key]) env[key.toLowerCase()] = env[key];
    }
}
