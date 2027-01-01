import React, { useCallback, useEffect, useState } from 'react';
import { isPwshApplicable } from '../shared/setup-guides';
import type { Api, ShellInfo } from '../shared/types';
import { PwshSetupGuide } from './setup-guides';

// Windows only: which PowerShell Codex and Claude Code will use. macOS and Linux get nothing, since they need nothing.
export function ShellNote({ api }: { api?: Partial<Api> }) {
    const coop = api ?? (typeof window !== 'undefined' ? window.coop : undefined);
    const platform = coop?.platform ?? 'win32';
    const [info, setInfo] = useState<ShellInfo | null>(null);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');

    const refresh = useCallback(() => {
        if (!coop?.shellInfo || !isPwshApplicable(platform)) {
            setInfo(null);
            return;
        }
        let live = true;
        setChecking(true);
        setError('');
        coop.shellInfo().then(
            v => {
                if (!live) return;
                setInfo(v);
                setChecking(false);
            },
            e => {
                if (!live) return;
                setError(String(e));
                setChecking(false);
            },
        );
        return () => {
            live = false;
        };
    }, [coop, platform]);

    useEffect(() => refresh(), [refresh]);

    if (!isPwshApplicable(platform) || (!info && !error)) return null;
    return (
        <div className="shell-note" data-testid="shell-note">
            <PwshSetupGuide
                info={info}
                platform={platform}
                api={coop}
                checking={checking}
                checkError={error}
                onRedetect={() => {
                    void refresh();
                }}
            />
        </div>
    );
}
