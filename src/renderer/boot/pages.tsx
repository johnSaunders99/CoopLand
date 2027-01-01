import React from 'react';
import { tr } from '../../shared/i18n';
import type { Island } from '../../shared/types';

// Keep the shell (including draft state, subscriptions and navigation) interactive.
// A rejected React.lazy promise is sticky: retrying the workspace must be able
// to request a fresh module. Keep successful modules across page switches.
function deferred<P extends object>(load: () => Promise<React.ComponentType<P>>) {
    const makePage = () =>
        React.lazy(async () => {
            try {
                return { default: await load() };
            } catch (error) {
                Page = makePage();
                throw error;
            }
        });
    let Page = makePage();
    return function Deferred(props: React.Attributes & React.ComponentProps<typeof Page>) {
        // Keep this mounted instance tied to its original failure until retry.
        const [Current] = React.useState(() => Page);
        return (
            <React.Suspense fallback={<p role="status">{tr('checkpoint.loading')}</p>}>
                {React.createElement(Current, props)}
            </React.Suspense>
        );
    };
}

export const SettingsPane = deferred(() => import('../settings').then(m => m.SettingsPane));
// The version advisory lives in settings. Load it when relevant, not for
// every chat. Other notices, in particular approvals, never suspend with it.
export const AgyNotice = deferred(async () => {
    const { agyWarning } = await import('../settings');
    return function Notice({ island, version, alone }: { island: Island; version: string; alone: boolean }) {
        const label = agyWarning(island, version);
        if (!label) return null;
        const item = <span>{label}</span>;
        return alone ? <div className="chat-notices">{item}</div> : item;
    };
});
export const StatsPage = deferred(() => import('../stats').then(m => m.StatsPage));
export const LifePage = deferred(() => import('../life').then(m => m.LifePage));
