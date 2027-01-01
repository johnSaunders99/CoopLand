import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isEndpoint } from '../../shared/agents';
import { tr } from '../../shared/i18n';
import { modelLabel } from '../../shared/model-name';
import type {
    ExternalHistory,
    ExternalMode,
    ExternalPage,
    ExternalRow,
    Island,
    Project,
    Thread,
} from '../../shared/types';
import type { Workspace } from '../Sidebar';
import { IslandIcon } from '../island-icon';
import { Icon } from '../status-badge';
import { modeName, provider, sourceName } from './labels';
import { RowTitle, SessionList } from './SessionList';

type Detail = { row: ExternalRow; mode: ExternalMode | 'view' };
function History({ history }: { history: ExternalHistory }) {
    return (
        <div className="ext-history">
            {history.clipped && <small>{tr('external.truncated')}</small>}
            {!history.messages.length && <p>{tr('external.noMessages')}</p>}
            {history.messages.map((line, n) => (
                <article key={n}>
                    <strong>{tr(line.role === 'user' ? 'external.user' : 'external.assistant')}</strong>
                    <p dir="auto">{line.text}</p>
                </article>
            ))}
        </div>
    );
}

export function Picker({
    workspace: { s, api },
    project,
    change,
    close,
    finish,
}: {
    workspace: Workspace;
    project: Project;
    change: (id: string) => void;
    close: () => void;
    finish: (thread: Thread, draft?: string) => void;
}) {
    const ext = api.external;
    const dialog = useRef<HTMLDialogElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const ticket = useRef('');
    const request = useRef<symbol>();
    const [source, choose] = useState('');
    const [page, setPage] = useState<ExternalPage>();
    const [detail, show] = useState<Detail>();
    const [history, preview] = useState<ExternalHistory>();
    const [busy, pending] = useState(false);
    const [error, fail] = useState('');
    const [filter, search] = useState('');
    const [uuid, enter] = useState('');
    const [ack, confirm] = useState(false);
    const [model, select] = useState('');
    const [handoff, manual] = useState(false);
    const [dest, sendTo] = useState('');
    const [drafts, write] = useState<Record<string, string>>({});
    const islands = s.settings.islands;
    const island = islands.find(i => i.id === source);
    const summaryKey = 'summary:' + source;
    const draftKey = handoff ? summaryKey : source + ':' + detail?.row.id;
    const draft = drafts[draftKey] ?? '';
    const models = s.models[source] ?? [];
    function cancel() {
        request.current = undefined;
        const old = ticket.current;
        ticket.current = '';
        if (old) void ext.cancel(old).catch(() => {});
    }
    useLayoutEffect(() => {
        const d = dialog.current!;
        d.showModal();
        return () => {
            cancel();
            d.close();
        };
    }, []);
    useLayoutEffect(() => {
        content.current!.scrollTop = 0;
    }, [source, detail, handoff]);

    // Ignore a late success *or* error after navigation, even when the CLI ignores cancellation.
    async function run<T>(job: () => Promise<T>, done: (value: T) => void) {
        if (request.current) return;
        const mine = (request.current = Symbol());
        fail('');
        pending(true);
        try {
            const value = await job();
            if (request.current === mine) done(value);
        } catch (e) {
            if (request.current === mine)
                fail(String(e).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, ''));
        } finally {
            if (request.current === mine) {
                request.current = undefined;
                pending(false);
            }
        }
    }
    function reset() {
        cancel();
        pending(false);
        fail('');
        show(undefined);
        preview(undefined);
        setPage(undefined);
        search('');
        enter('');
        manual(false);
        choose('');
    }
    function query(i: Island) {
        reset();
        choose(i.id);
        const id = (ticket.current = crypto.randomUUID());
        void run(() => ext.open(id, project.id, i.id), setPage);
    }
    function review(row: ExternalRow, mode: Detail['mode']) {
        fail('');
        confirm(false);
        select('');
        preview(undefined);
        show({ row, mode });
        if (mode === 'view') void run(() => ext.view(ticket.current, row.id), preview);
    }
    function open(row: ExternalRow) {
        const t = s.state.threads.find(t => t.id === row.linked?.id && t.project === project.id);
        if (!t) return fail(tr('external.changed'));
        void run(async () => {
            if (t.archivedAt) await api.archive(t.id, false);
            return t;
        }, finish);
    }
    function attach() {
        if (!ack || !detail || detail.mode === 'view') return;
        const { row, mode } = detail;
        void run(
            () => ext.attach(ticket.current, { mode, remoteId: row.id, confirmed: true, model }),
            t => finish(t, draft),
        );
    }
    function summary() {
        // Only the user's own words can follow this explicit change of destination.
        if (detail && draft && !drafts[summaryKey]) write({ ...drafts, [summaryKey]: draft });
        reset();
        choose(source);
        sendTo(source || islands[0]?.id || '');
        manual(true);
    }
    const field = (
        <label className="ext-field">
            {tr(handoff ? 'external.summaryField' : 'external.draft')}
            <textarea
                rows={handoff ? 6 : 3}
                value={draft}
                disabled={busy}
                maxLength={100000}
                onChange={e => write({ ...drafts, [draftKey]: e.target.value })}
            />
        </label>
    );
    const backToList = !!detail && !busy && !error;
    const back = () => {
        if (backToList) {
            show(undefined);
            preview(undefined);
        } else reset();
    };

    return createPortal(
        <dialog
            ref={dialog}
            className="ext-picker"
            aria-labelledby="ext-heading"
            onCancel={e => {
                e.preventDefault();
                close();
            }}
        >
            <div className="ext-head">
                <h2 id="ext-heading">{tr(handoff ? 'external.summary' : 'external.start')}</h2>
                <small>{tr('external.preview')}</small>
                <button className="subtle" onClick={close}>
                    {tr('chat.close')}
                </button>
            </div>
            <div className="ext-context">
                <Icon name="folder" />
                <select
                    aria-label={tr('ledger.project')}
                    value={project.id}
                    onChange={e => {
                        cancel();
                        change(e.target.value);
                    }}
                >
                    {s.state.projects.map(p => (
                        <option value={p.id} key={p.id}>
                            {p.name}
                        </option>
                    ))}
                </select>
                <span dir="auto" title={project.path}>
                    {project.path}
                </span>
            </div>
            {(source || handoff) && (
                <div className="ext-nav">
                    <button className="subtle" onClick={back}>
                        <Icon name="chevron" />
                        {tr(backToList ? 'external.backList' : 'external.back')}
                    </button>
                    {island && (
                        <strong>
                            <IslandIcon s={s} island={island} />
                            {sourceName(island)}
                        </strong>
                    )}
                    {page?.version && <small>{page.version}</small>}
                    {island && !handoff && (!detail || error) && !busy && (
                        <button onClick={() => query(island)}>{tr('external.refresh')}</button>
                    )}
                </div>
            )}
            <div ref={content} className="ext-content" aria-busy={busy}>
                {handoff ? (
                    <>
                        <p>{tr('external.manual')}</p>
                        <label className="ext-field">
                            {tr('external.destination')}
                            <select value={dest} disabled={busy} onChange={e => sendTo(e.target.value)}>
                                {islands.map(i => (
                                    <option key={i.id} value={i.id}>
                                        {sourceName(i)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {source && dest !== source && <strong>{tr('external.otherIsland')}</strong>}
                        {field}
                        <p className="ext-note">{tr('external.safe')}</p>
                    </>
                ) : !source ? (
                    <>
                        <p>{tr('external.intro')}</p>
                        <h3>{tr('external.pick')}</h3>
                        <div className="ext-islands">
                            {islands.map(i => (
                                <button key={i.id} onClick={() => query(i)}>
                                    <IslandIcon s={s} island={i} />
                                    <span>
                                        {i.name}
                                        <small>
                                            {isEndpoint(i)
                                                ? tr('external.onlySummary')
                                                : i.name !== provider(i)
                                                  ? provider(i)
                                                  : i.provider === 'acp'
                                                    ? 'ACP'
                                                    : 'CLI'}
                                        </small>
                                    </span>
                                    <Icon name="chevron" />
                                </button>
                            ))}
                        </div>
                    </>
                ) : !island ? (
                    <p>{tr('external.mismatch')}</p>
                ) : detail ? (
                    <>
                        <RowTitle row={detail.row} />
                        {detail.row.id !== detail.row.title && (
                            <small>
                                {tr('external.key')} · {detail.row.id}
                            </small>
                        )}
                        {detail.mode === 'view' ? (
                            <>
                                <p className="ext-note">
                                    <Icon name="eye" /> {tr('external.readonly')}
                                </p>
                                {history && <History history={history} />}
                            </>
                        ) : (
                            <>
                                <div className="ext-note">
                                    <strong>{modeName(detail.mode)}</strong>
                                    <p>
                                        {tr(
                                            detail.mode === 'fork'
                                                ? 'external.forkWarn'
                                                : 'external.resumeWarn',
                                        )}
                                    </p>
                                    {detail.row.activity === 'unknown' && (
                                        <p>{tr('external.uncertainHint')}</p>
                                    )}
                                    {island.provider === 'claude' && <p>{tr('external.uuid')}</p>}
                                </div>
                                <div className="ext-field">
                                    <label htmlFor="ext-model">{tr('external.model')}</label>
                                    <select
                                        id="ext-model"
                                        value={model}
                                        onChange={e => {
                                            select(e.target.value);
                                            confirm(false);
                                        }}
                                        disabled={busy || !models.length}
                                    >
                                        <option value="">{tr('external.keepModel')}</option>
                                        {models.map(m => (
                                            <option key={m.model} value={m.model}>
                                                {modelLabel(m.model, [m])}
                                            </option>
                                        ))}
                                    </select>
                                    {model && (
                                        <strong>
                                            {tr('external.changedModel')} · {modelLabel(model, models)}
                                        </strong>
                                    )}
                                </div>
                                <small>
                                    {tr('external.safe')}{' '}
                                    {island.provider === 'acp' && tr('external.acpPolicy')}
                                </small>
                                {field}
                                <small>{tr('external.noSend')}</small>
                                <label className="ext-ack">
                                    <input
                                        type="checkbox"
                                        checked={ack}
                                        disabled={busy}
                                        onChange={e => confirm(e.target.checked)}
                                    />
                                    {tr('external.ack')}
                                </label>
                            </>
                        )}
                    </>
                ) : (
                    page && (
                        <SessionList
                            island={island}
                            page={page}
                            busy={busy || !!error}
                            filter={filter}
                            onFilter={search}
                            uuid={uuid}
                            onUuid={enter}
                            identify={() => void run(() => ext.identify(ticket.current, uuid), setPage)}
                            more={() => void run(() => ext.more(ticket.current), setPage)}
                            review={review}
                            open={open}
                        />
                    )
                )}
            </div>
            {busy && <p role="status">{tr('external.loading')}</p>}
            {error && <p role="alert">{error}</p>}
            <div className="ext-foot">
                {!handoff && (
                    <button onClick={summary} disabled={!!detail && detail.mode !== 'view' && busy}>
                        <Icon name="relay" />
                        {tr('external.paste')}
                    </button>
                )}
                {busy && <button onClick={reset}>{tr('tray.cancel')}</button>}
                {handoff ? (
                    <button
                        className="primary"
                        disabled={!draft.trim() || !dest || busy}
                        onClick={() =>
                            void run(
                                () => ext.handoff(project.id, source, dest),
                                t => finish(t, draft),
                            )
                        }
                    >
                        {tr('external.newDraft')}
                    </button>
                ) : (
                    detail &&
                    detail.mode !== 'view' && (
                        <button className="primary" onClick={attach} disabled={!ack || busy || !!error}>
                            {modeName(detail.mode)}
                        </button>
                    )
                )}
            </div>
        </dialog>,
        document.body,
    );
}
