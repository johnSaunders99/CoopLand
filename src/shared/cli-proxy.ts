import { isAgy, isEndpoint } from './agents';
import type { Island } from './types';

export const proxyModes = ['auto', 'system', 'fixed', 'inherit', 'off'] as const;
// Keep the four legacy values unchanged. A fixed route and its address travel together.
export type ProxyMode = Exclude<(typeof proxyModes)[number], 'fixed'> | { fixed: string };
export type ProxySource =
    | 'environment'
    | 'local'
    | 'environmentHttp'
    | 'localHttp'
    | 'none'
    | 'disabled'
    | 'missing'
    | 'simulated'
    | 'fixedSource'
    | 'fixedInvalid';

// Parse the literal host before any URL normalization (no abbreviated, octal or hex IPv4).
export function localListener(value: unknown) {
    if (typeof value !== 'string' || value.length > 32) return;
    const match = /^(?:http:\/\/)?(localhost|\[::1\]|127(?:\.(?:0|[1-9]\d{0,2})){3}):([1-9]\d{0,4})$/i.exec(
        value,
    );
    if (!match || Number(match[2]) > 65535) return;
    const host = match[1].toLowerCase();
    if (host.startsWith('127.') && host.split('.').some(octet => Number(octet) > 255)) return;
    return 'http://' + host + ':' + match[2];
}

export const validProxyMode = (v: unknown): v is ProxyMode =>
    typeof v === 'string'
        ? v !== 'fixed' && proxyModes.some(mode => mode === v)
        : !!v &&
          typeof v === 'object' &&
          !Array.isArray(v) &&
          Object.keys(v).length === 1 &&
          'fixed' in v &&
          Object.hasOwn(v, 'fixed') &&
          !!localListener(v.fixed);

// Existing Windows defaults also apply to macOS. Custom Claude endpoints remain opt-in.
type Route = Pick<Island, 'provider' | 'preset' | 'exe' | 'args' | 'proxyMode'>;
export const defaultProxyMode = (island: Route): ProxyMode =>
    (island.provider === 'claude' && !isEndpoint(island)) || isAgy(island) ? 'auto' : 'inherit';
export const proxyMode = (island: Route) => island.proxyMode ?? defaultProxyMode(island);

export function sameProxy(a: Route, b: Route) {
    const left = proxyMode(a),
        right = proxyMode(b);
    return (
        left === right ||
        (typeof left === 'object' && typeof right === 'object' && left.fixed === right.fixed)
    );
}
