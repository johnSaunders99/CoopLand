import { Hint } from './status-badge';
import React from 'react';
import { tr } from '../shared/i18n';
import { newerCli } from '../shared/cli-versions';
import type { Island, Snapshot } from '../shared/types';

// Keep version comparisons in island settings, not the chat status line.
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
