import { useEffect, useState } from 'react';
import { tr } from '../shared/i18n';
import { byteSize } from '../shared/bytes';
import type { StorageAPI, StorageInfo } from '../shared/types';

const reasons = {
    source: 'storage.reason.source',
    nested: 'storage.reason.nested',
    notEmpty: 'storage.reason.notEmpty',
    incomplete: 'storage.reason.incomplete',
} as const;

// Where the data folder is, what fills it, and the move / old-folder steps. Moving copies the data at the next start.
export function StorageSettings({ api, busy }: { api: StorageAPI; busy: boolean }) {
    const [info, set] = useState<StorageInfo>(),
        [note, msg] = useState(''),
        [working, work] = useState(false);
    const run = (f: () => Promise<StorageInfo | void>, done = '') => {
        work(true);
        msg('');
        return f()
            .then(v => {
                if (v) set(v);
                if (done) msg(done);
            })
            .catch(e =>
                msg(
                    String(e?.message ?? e).replace(
                        /^Error invoking remote method '[^']+': (?:Error: )?/,
                        '',
                    ),
                ),
            )
            .finally(() => work(false));
    };
    useEffect(() => {
        void run(api.info);
    }, []);
    const failed = info?.failed,
        u = info?.usage;
    return (
        <section data-testid="storage-settings">
            <h2>{tr('storage.title')}</h2>
            {info && (
                <>
                    <p>
                        {tr('storage.folder')} <code data-testid="storage-root">{info.root}</code>
                    </p>
                    <div className="actions">
                        <button onClick={() => void run(api.reveal)}>{tr('storage.reveal')}</button>
                        {!info.fixed && !info.pending && (
                            <button
                                disabled={working}
                                data-testid="storage-move"
                                onClick={() => void run(api.move)}
                            >
                                {tr('storage.change')}
                            </button>
                        )}
                    </div>
                    {info.fixed && <p data-testid="storage-fixed">{tr('storage.fixedByEnv')}</p>}
                    {info.pending && (
                        <p role="status">
                            {tr('storage.pending', { path: info.pending })}{' '}
                            <button disabled={busy || working} onClick={() => void run(api.restart)}>
                                {tr('storage.restartNow')}
                            </button>
                            <button disabled={working} onClick={() => void run(api.cancelMove)}>
                                {tr('storage.cancelMove')}
                            </button>
                        </p>
                    )}
                    {failed && (
                        <p role="alert">
                            {tr('storage.failed', {
                                path: failed.to,
                                reason:
                                    failed.reason === 'error'
                                        ? (failed.detail ?? '')
                                        : tr(reasons[failed.reason]) +
                                          (failed.detail ? ` (${failed.detail})` : ''),
                            })}{' '}
                            <button onClick={() => void run(api.dismissFailure)}>
                                {tr('storage.dismiss')}
                            </button>
                        </p>
                    )}
                    {info.previous && (
                        <p>
                            {tr('storage.previous', {
                                path: info.previous.path,
                                size: byteSize(info.previous.bytes),
                            })}{' '}
                            <button disabled={working} onClick={() => void run(api.removeOld)}>
                                {tr('storage.removeOld')}
                            </button>
                            <button disabled={working} onClick={() => void run(api.forgetOld)}>
                                {tr('storage.keepOld')}
                            </button>
                        </p>
                    )}
                    {u && (
                        <p data-testid="storage-usage">
                            {tr('storage.usage', {
                                checkpoints: byteSize(u.checkpoints),
                                conversations: byteSize(u.conversations),
                                raw: byteSize(u.raw),
                                cache: byteSize(u.cache),
                                other: byteSize(u.other),
                                total: byteSize(u.total),
                            })}
                        </p>
                    )}
                    <div className="actions">
                        <button disabled={working} onClick={() => void run(api.info)}>
                            {tr('storage.refresh')}
                        </button>
                        <button
                            disabled={working}
                            onClick={() => void run(api.clearCache, tr('storage.cacheCleared'))}
                        >
                            {tr('storage.clearCache')}
                        </button>
                    </div>
                    <small>{tr('storage.hint')}</small>
                </>
            )}
            {note && <p role="status">{note}</p>}
        </section>
    );
}
