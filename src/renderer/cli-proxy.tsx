import React, { useState } from 'react';
import {
    defaultProxyMode,
    proxyMode,
    proxyModes,
    validProxyMode,
    type ProxyMode,
    type ProxySource,
} from '../shared/cli-proxy';
import type { Api, Island } from '../shared/types';
import { useT } from './language';

export function CliProxy({
    island,
    api,
    change,
}: {
    island: Island;
    api: Pick<Api, 'platform' | 'proxySource'>;
    change: (mode?: ProxyMode) => void;
}) {
    const tr = useT();
    const mode = proxyMode(island);
    const selection = typeof mode === 'string' ? mode : 'fixed';
    const [draft, setDraft] = useState(typeof mode === 'object' ? mode.fixed : '');
    const invalid = !validProxyMode(mode);
    const system = api.platform === 'darwin' ? 'macOS' : api.platform === 'win32' ? 'Windows' : '';
    const [result, setResult] = useState<ProxySource | 'checking' | 'failed'>();
    const checking = result === 'checking';
    const inspect = async () => {
        setResult('checking');
        try {
            setResult(await api.proxySource(mode));
        } catch {
            setResult('failed');
        }
    };
    return (
        <div className="wide cli-proxy" data-fixed={selection === 'fixed' || undefined}>
            <label htmlFor="island-proxy">{tr('proxy.label')}</label>
            <select
                id="island-proxy"
                data-testid="island-proxy"
                value={selection}
                aria-describedby="proxy-hint"
                disabled={checking}
                onChange={e => {
                    const selected = e.currentTarget.value as (typeof proxyModes)[number];
                    setResult(undefined);
                    if (selected === 'fixed') change({ fixed: draft });
                    else change(selected === defaultProxyMode(island) ? undefined : selected);
                }}
            >
                {proxyModes.map(value => (
                    <option key={value} value={value} disabled={value === 'system' && !system}>
                        {tr('proxy.' + value, { system })}
                    </option>
                ))}
            </select>
            {typeof mode === 'object' && (
                <>
                    <label htmlFor="proxy-address">{tr('proxy.fixedAddress')}</label>
                    <input
                        id="proxy-address"
                        data-testid="proxy-address"
                        placeholder="127.0.0.1:7890"
                        autoComplete="off"
                        spellCheck={false}
                        required
                        disabled={checking}
                        aria-invalid={invalid}
                        aria-describedby="proxy-hint"
                        value={mode.fixed}
                        onChange={e => {
                            const fixed = e.currentTarget.value.trim();
                            setResult(undefined);
                            setDraft(fixed);
                            change({ fixed });
                        }}
                    />
                </>
            )}
            <button type="button" data-testid="proxy-check" disabled={checking || invalid} onClick={inspect}>
                {tr('proxy.check')}
            </button>
            <small id="proxy-hint" className={invalid && draft ? 'proxy-warning' : undefined}>
                {tr(invalid && draft ? 'proxy.fixedInvalid' : 'proxy.' + selection + 'Hint', { system })}
            </small>
            {result && (
                <small
                    role="status"
                    data-testid="proxy-source"
                    className={result === 'missing' || result === 'failed' ? 'proxy-warning' : ''}
                >
                    {result === 'checking' ? tr('checkpoint.loading') : tr('proxy.' + result, { system })}
                    {!checking && result !== 'failed' && ' · ' + tr('proxy.scope')}
                </small>
            )}
        </div>
    );
}
