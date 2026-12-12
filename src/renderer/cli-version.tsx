import React from 'react';
import { tr } from '../shared/i18n';
import { newerCli } from '../shared/cli-versions';
import type { Island, Snapshot } from '../shared/types';

// 24c: quiet hints only, never a dialog. A newer CLI usually works; the hint says where to look when an island acts oddly.
export function CliNewer({ s, island }: { s: Snapshot; island: Island }) {
    const seen = s.cliVersions?.[island.id]?.version,
        verified = newerCli(island, seen);
    return verified && seen ? (
        <small
            className="cli-newer"
            data-testid="cli-newer"
            title={tr('cli.newer', { version: seen, verified })}
        >
            {tr('cli.newerShort', { version: seen })}
        </small>
    ) : null;
}
export function CliVersion({ s, island }: { s: Snapshot; island: Island }) {
    const seen = s.cliVersions?.[island.id]?.version;
    if (!seen) return null;
    const verified = newerCli(island, seen);
    return (
        <p className={'cli-version' + (verified ? ' is-newer' : '')} data-testid="cli-version">
            {tr('cli.version', { version: seen })}
            {verified && <> · {tr('cli.newer', { version: seen, verified })}</>}
        </p>
    );
}
