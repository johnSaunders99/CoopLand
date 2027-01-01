import React from 'react';
import { isEndpoint } from '../../shared/agents';
import { tr } from '../../shared/i18n';
import type { ExternalMode, ExternalPage, ExternalRow, Island } from '../../shared/types';
import { Icon } from '../status-badge';
import { activity, stamp } from './labels';

export function RowTitle({ row }: { row: ExternalRow }) {
    const blocked = !['unknown', 'idle'].includes(row.activity);
    return (
        <div className="ext-title">
            <div>
                <strong dir="auto">{row.title}</strong>
                <small title={row.id}>
                    {tr('external.updated')} · {stamp(row.updatedAt)}　{tr('external.model')} ·{' '}
                    {row.model || tr('external.unknown')}
                </small>
            </div>
            <div className="ext-state">
                {row.linked && <b>{tr(row.linked.archived ? 'external.archived' : 'external.linked')}</b>}
                <span className={blocked ? 'ext-blocked' : undefined}>{activity(row)}</span>
            </div>
        </div>
    );
}

export function SessionList({
    island,
    page,
    busy,
    filter,
    onFilter,
    uuid,
    onUuid,
    identify,
    more,
    review,
    open,
}: {
    island: Island;
    page: ExternalPage;
    busy: boolean;
    filter: string;
    onFilter: (s: string) => void;
    uuid: string;
    onUuid: (s: string) => void;
    identify: () => void;
    more: () => void;
    review: (row: ExternalRow, mode: ExternalMode | 'view') => void;
    open: (row: ExternalRow) => void;
}) {
    const { actions: a } = page;
    const manual = island.provider === 'claude' && !isEndpoint(island);
    const needle = filter.trim().toLowerCase();
    const rows = page.rows.filter(r =>
        manual
            ? r.id === uuid.toLowerCase()
            : !needle || [r.title, r.id, r.model].some(s => s?.toLowerCase().includes(needle)),
    );
    return (
        <>
            {!a.list && (
                <div className="ext-note">
                    {!a.resume && <strong>{tr('external.onlySummary')}</strong>}
                    <p>{tr(manual ? 'external.noSdk' : 'external.noList')}</p>
                </div>
            )}
            {manual && a.resume && (
                <form
                    onSubmit={e => {
                        e.preventDefault();
                        identify();
                    }}
                >
                    <label htmlFor="ext-uuid">{tr('external.uuid')}</label>
                    <div className="ext-controls">
                        <input
                            id="ext-uuid"
                            aria-label={tr('external.key')}
                            placeholder="UUID"
                            autoComplete="off"
                            value={uuid}
                            onChange={e => onUuid(e.target.value.trim())}
                            maxLength={48}
                        />
                        <button
                            type="submit"
                            disabled={busy || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(uuid)}
                        >
                            {tr('external.review')}
                        </button>
                    </div>
                </form>
            )}
            {(!a.view || !a.fork || !a.resume) && (
                <small className="ext-limits">
                    {[
                        !a.view && tr('external.noView'),
                        !a.fork && tr('external.noFork'),
                        !a.resume && tr('external.noResume'),
                    ]
                        .filter(Boolean)
                        .join(' ')}
                </small>
            )}
            {a.list && (
                <div className="ext-controls">
                    <input
                        type="search"
                        value={filter}
                        onChange={e => onFilter(e.target.value)}
                        aria-label={tr('external.search')}
                        placeholder={tr('external.search')}
                    />
                    <span>
                        {tr('external.sessions')} · {rows.length}
                    </span>
                </div>
            )}
            {a.list && !busy && !rows.length && <p className="ext-none">{tr('external.noRows')}</p>}
            <div className="ext-list">
                {rows.map(r => {
                    const blocked = !['unknown', 'idle'].includes(r.activity);
                    const locked = r.linked?.busy;
                    return (
                        <article key={r.id}>
                            <RowTitle row={r} />
                            <div className="ext-actions">
                                <button
                                    disabled={busy || !a.view || (island.provider === 'acp' && locked)}
                                    onClick={() => review(r, 'view')}
                                >
                                    <Icon name="eye" />
                                    {tr('external.view')}
                                </button>
                                {r.linked ? (
                                    <button
                                        className="primary"
                                        disabled={busy || (r.linked.archived && locked)}
                                        onClick={() => open(r)}
                                    >
                                        {tr(r.linked.archived ? 'external.unarchive' : 'external.open')}
                                    </button>
                                ) : (
                                    <button
                                        disabled={busy || !a.resume || blocked}
                                        onClick={() => review(r, 'resume')}
                                    >
                                        {tr('external.resume')}
                                    </button>
                                )}
                                <button
                                    className={a.fork && !r.linked ? 'primary' : undefined}
                                    disabled={busy || !a.fork || blocked || locked}
                                    onClick={() => review(r, 'fork')}
                                >
                                    <Icon name="branch" />
                                    {tr('external.fork')}
                                    {a.fork &&
                                        !blocked &&
                                        !locked &&
                                        !r.linked &&
                                        ' · ' + tr('external.recommended')}
                                </button>
                            </div>
                            {(blocked || locked) && (
                                <small>{tr(blocked ? 'external.externalBusy' : 'external.busy')}</small>
                            )}
                        </article>
                    );
                })}
            </div>
            {page.more && (
                <button disabled={busy} onClick={more}>
                    {tr('external.more')}
                </button>
            )}
        </>
    );
}
