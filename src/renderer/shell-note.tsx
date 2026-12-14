import React, { useEffect, useState } from 'react';
import { tr } from '../shared/i18n';
import { pwshDocs } from '../shared/agents';
import type { ShellInfo } from '../shared/types';

// Windows only: which PowerShell Codex and Claude Code will use. macOS and Linux get nothing, since they need nothing.
export function ShellNote() {
    const [info, setInfo] = useState<ShellInfo | null>(null),
        [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        window.coop.shellInfo().then(
            v => live && setInfo(v),
            () => live && setInfo(null),
        );
        return () => {
            live = false;
        };
    }, []);
    if (!info) return null;
    return (
        <section className="shell-note" data-testid="shell-note">
            <h2>{tr('shell.title')}</h2>
            {info.pwsh ? (
                <p title={info.pwsh.path}>{tr('shell.pwsh', { version: info.pwsh.version ?? '7' })}</p>
            ) : (
                <>
                    <p>{tr('shell.builtIn')}</p>
                    <button onClick={() => window.coop.agentLink(pwshDocs).catch(e => setError(String(e)))}>
                        {tr('shell.install')}
                    </button>
                    {error && <p role="alert">{error}</p>}
                </>
            )}
        </section>
    );
}
