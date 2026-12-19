import { Hint, StatusBadge } from './status-badge';
import { Tip } from './tip';
import React from 'react';
import { tr } from '../shared/i18n';
import { newerCli } from '../shared/cli-versions';
import type { Island, Snapshot } from '../shared/types';

// 24c: quiet hints only, never a dialog. A newer CLI usually works; the hint says where to look when an island acts oddly.
export function CliNewer({ s, island }: { s: Snapshot; island: Island }) {
    const seen = s.cliVersions?.[island.id]?.version,
        verified = newerCli(island, seen);
    return verified && seen ? (
        <Tip text={tr('cli.newer', { version: seen, verified })}>
            <span tabIndex={0} className="cli-newer" data-testid="cli-newer">
                <StatusBadge
                    small
                    tone="quiet"
                    icon="caution"
                    title=""
                    label={tr('cli.newerShort', { version: seen })}
                />
            </span>
        </Tip>
    ) : null;
}
export function CliVersion({ s, island }: { s: Snapshot; island: Island }) {
    const seen = s.cliVersions?.[island.id]?.version;
    if (!seen) return null;
    const verified = newerCli(island, seen);
    const label = tr('cli.version', { version: seen });
    return verified ? (
        <Hint inline tone="soft" icon="caution" className="cli-version is-newer" data-testid="cli-version">
            {label} · {tr('cli.newer', { version: seen, verified })}
        </Hint>
    ) : (
        <p className="cli-version" data-testid="cli-version">
            {label}
        </p>
    );
}
