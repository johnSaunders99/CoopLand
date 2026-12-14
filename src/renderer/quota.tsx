import { effortChoices, isAgy, isEndpoint } from '../shared/agents';
import { tokens, countText } from '../shared/i18n';
import { useT } from './language';
import { text as localText, language } from '../shared/i18n';
import { language as activeLang } from '../shared/i18n';
import { locale, date } from '../shared/i18n/format';
import { tr } from '../shared/i18n';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { keys, type Snapshot, type Options, type InboxItem, type Thread } from '../shared/types';
import {
    amount,
    confirmNeeded,
    pauseLabel,
    stamp,
    resetAt,
    countdown,
    observedAge,
    quotaSource,
    type Quota,
    type Price,
} from '../shared/quota';
import { book, forecast, history, money, type TurnRow } from '../shared/history';
import { tokenSum } from '../shared/ledger';
const age = (q: Quota) => observedAge(q.observedAt);
export function dialog<T>(title: string, body: (finish: (v: T | null) => void) => React.ReactNode) {
    return new Promise<T | null>(resolve => {
        const el = document.createElement('dialog');
        el.className = 'm4dialog';
        document.body.append(el);
        const root = createRoot(el);
        const finish = (v: T | null) => {
            el.close();
            root.unmount();
            el.remove();
            resolve(v);
        };
        el.oncancel = e => {
            e.preventDefault();
            finish(null);
        };
        root.render(
            <>
                <h2>{title}</h2>
                {body(finish)}
            </>,
        );
        el.showModal();
    });
}
export async function permit(s: Snapshot, id: string, effort: string, kind: TurnRow['kind']) {
    const q = s.quota?.[id];
    if (!q || !confirmNeeded(q, effort)) return true;
    return (
        (await dialog<boolean>(tr('chat.confirmBeforeSending'), done => (
            <>
                <p>
                    {s.settings.islands.find(i => i.id === id)?.name} ·{' '}
                    {q.allowed === false ? tr('relay.quotaExhausted') : tr('chat.quotaNearlyExhausted')}
                </p>
                <p>
                    {windows(q)}
                    {q.allowed === false && !resetAt(q) && tr('chat.unknownResetTime')} · {age(q)}
                </p>
                <p>
                    {effort || tr('chat.defaultEffort')} · {forecast(s, id, effort, kind)}
                </p>
                <button onClick={() => done(null)}>{tr('tray.cancel')}</button>{' '}
                <button className="primary" onClick={() => done(true)}>
                    {tr('chat.sendAnyway')}
                </button>
            </>
        ))) === true
    );
}
const kind = (t: Thread): TurnRow['kind'] => t.role ?? (t.assignment ? 'assignment' : 'chat');
export async function resumeNow(s: Snapshot, t: Thread) {
    if (await permit(s, t.island, t.options.effort, kind(t))) await window.coop.resume(t.id, { now: true });
}
export function Cap({
    value,
    change,
    label = tr('chat.turnLimit'),
}: {
    value?: number | null;
    change: (v: number | null) => void;
    label?: string;
}) {
    return (
        <label>
            {label}
            <input
                aria-label={label}
                type="number"
                min="1000"
                max="100000000"
                step="1"
                placeholder={tr('chat.noLimit')}
                value={value ?? ''}
                onChange={e => change(e.target.value === '' ? null : +e.target.value)}
            />
        </label>
    );
}
export function Meter({ used, cap }: { used?: number; cap?: number | null }) {
    return cap ? (
        <small className={'quota-line q' + (used != null && used >= cap * 0.8 ? 80 : '')}>
            {tr('quota.usedTokens', {
                used: used == null ? '—' : amount(used),
                tokens: tokens(cap, amount(cap)),
            })}{' '}
            <progress value={used ?? undefined} max={cap} />
        </small>
    ) : null;
}
function acpQuota(s: Snapshot, id: string) {
    const i = s.settings.islands.find(x => x.id === id);
    if (i?.preset === 'dsh') return tr('dsh.quota');
    if (!i || !isAgy(i)) return tr('agents.na');
    const tier = s.acp?.[id]?.tier;
    return (tier ? tr('quota.plan') + tier + ' · ' : '') + tr('quota.quotaUnavailableEnterUsageInAgy');
}
const color = (pct: number) => (pct >= 90 ? 95 : pct >= 70 ? 80 : null);
// compact (the sidebar): a reset time only for a window at 70% or more, or when the island is blocked.
function windows(q?: Quota, compact = false) {
    return (
        q?.windows
            .map(
                w =>
                    `${localText(language(), w, 'label')} ${w.inactive ? tr('polish.inactive') : Number(w.usedPct.toFixed(1)) + '%'}${w.resetsAt && (!compact || q.allowed === false || (!w.inactive && w.usedPct >= 70 && w.resetsAt > Date.now())) ? ' · ' + tr('quota.resetWindow', { date: stamp(w.resetsAt), remaining: countdown(w.resetsAt) }) : ''}`,
            )
            .join(tr('quota.separator')) || '—'
    );
}
// The sidebar: islands near their limit stay in view; the others fold under one line, so the conversations keep the room.
// A window whose reset time has passed no longer says anything about now (the reading is older than the reset).
const current = (q?: Quota) =>
    q?.windows.filter(w => !w.inactive && !(w.resetsAt && w.resetsAt <= Date.now())) ?? [];
const attention = (q?: Quota) => q?.allowed === false || current(q).some(w => w.usedPct >= 70);
export function QuotaNav({ s, open }: { s: Snapshot; open: () => void }) {
    const [more, setMore] = useState(
        () => typeof localStorage !== 'undefined' && localStorage.getItem('quota:more') === '1',
    );
    const row = (i: Snapshot['settings']['islands'][number]) => {
        const q = s.quota?.[i.id];
        if (isEndpoint(i))
            return (
                <button key={i.id} onClick={open}>
                    <b>{i.name}</b>
                    <small>{tr('agents.na')}</small>
                </button>
            );
        if (i.provider === 'acp' && !isAgy(i))
            return (
                <button key={i.id} onClick={open}>
                    <b>{i.name}</b>
                    <small>{acpQuota(s, i.id)}</small>
                </button>
            );
        return (
            <button
                key={i.id}
                onClick={open}
                title={windows(q)}
                className={
                    'q' + (q?.allowed === false ? 95 : color(Math.max(...current(q).map(w => w.usedPct))))
                }
            >
                <b>{i.name}</b>
                <small>
                    {isAgy(i) && s.acp?.[i.id]?.tier ? s.acp[i.id].tier + ' · ' : ''}
                    {q?.allowed === false ? tr('quota.quotaExhausted') : ''}
                    {windows(q, true)}
                    {q && Date.now() - q.observedAt > 1800000 ? ' · ' + age(q) : ''}
                </small>
            </button>
        );
    };
    const near = s.settings.islands.filter(
        i => !isEndpoint(i) && !(i.provider === 'acp' && !isAgy(i)) && attention(s.quota?.[i.id]),
    );
    const rest = s.settings.islands.filter(i => !near.includes(i));
    return (
        <div className="quota-nav">
            <button className="quota-open" aria-label={tr('quota.quotaAndUsage')} onClick={open}>
                <span>{tr('quota.quotaAndUsage').replace(/\s*→$/, '')}</span>
                <span aria-hidden="true">→</span>
            </button>
            {near.map(row)}
            {rest.length > 0 && (
                <details
                    className="quota-more"
                    open={more}
                    onToggle={e => {
                        const on = (e.currentTarget as HTMLDetailsElement).open;
                        setMore(on);
                        localStorage.setItem('quota:more', on ? '1' : '0');
                    }}
                >
                    <summary>
                        {tr(near.length ? 'quota.otherIslands' : 'quota.allIslands', { n: rest.length })}
                    </summary>
                    {rest.map(row)}
                </details>
            )}
        </div>
    );
}
function RelayForm({
    s,
    t,
    d,
    done,
}: {
    s: Snapshot;
    t: Thread;
    d: Awaited<ReturnType<typeof window.coop.relayDraft>>;
    done: (v: typeof d | null) => void;
}) {
    const [v, V] = useState(d);
    const o = (p: Partial<Options>) => V({ ...v, options: { ...v.options, ...p } });
    return (
        <form
            onSubmit={e => {
                e.preventDefault();
                done(v);
            }}
        >
            <div className="fields">
                <label>
                    {tr('quota.destinationIsland')}
                    <select
                        value={v.island}
                        onChange={e => {
                            const i = s.settings.islands.find(i => i.id === e.target.value)!;
                            V({
                                ...v,
                                island: i.id,
                                options: {
                                    ...v.options,
                                    mode: undefined,
                                    permission: i.provider === 'acp' ? 'ask' : v.options.permission,
                                    model: i.model,
                                    effort: i.effort,
                                    budget: i.turnBudget?.[i.effort] ?? null,
                                },
                            });
                        }}
                    >
                        {s.settings.islands.map(i => (
                            <option key={i.id} value={i.id}>
                                {i.name}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    effort
                    <select value={v.options.effort} onChange={e => o({ effort: e.target.value })}>
                        <option value="">{tr('relay.default')}</option>
                        {effortChoices(s.settings.islands.find(i => i.id === v.island)).map(k => (
                            <option key={k}>{k}</option>
                        ))}
                    </select>
                </label>
                <label>
                    {tr('chat.model')}
                    <input value={v.options.model} onChange={e => o({ model: e.target.value })} />
                </label>
                {s.settings.islands.find(i => i.id === v.island)?.provider !== 'acp' && (
                    <label>
                        {tr('chat.permissions')}
                        <select
                            value={v.options.permission}
                            onChange={e => o({ permission: e.target.value as Options['permission'] })}
                        >
                            <option value="read">{tr('chat.readOnly')}</option>
                            <option value="ask">{tr('chat.askEachTime')}</option>
                            <option value="full">{tr('chat.fullAccess')}</option>
                        </select>
                    </label>
                )}
                <Cap value={v.options.budget} change={budget => o({ budget })} />
            </div>
            <label>
                {tr('quota.handoffSummary')}
                <textarea
                    required
                    rows={12}
                    value={v.text}
                    onChange={e => V({ ...v, text: e.target.value })}
                />
            </label>
            <small>{forecast(s, v.island, v.options.effort, kind(t))}</small>
            <div>
                <button type="button" onClick={() => done(null)}>
                    {tr('tray.cancel')}
                </button>{' '}
                <button className="primary">{tr('quota.sendRelay')}</button>
            </div>
        </form>
    );
}
export async function handoff(s: Snapshot, t: Thread, go: (id: string) => void) {
    const d = await window.coop.relayDraft(t.id),
        v = await dialog<typeof d>(tr('chat.relayToAnotherIsland'), done => (
            <RelayForm {...{ s, t, d, done }} />
        ));
    if (v && (await permit(s, v.island, v.options.effort, kind(t))))
        go(await window.coop.relay(t.id, v.island, v.text, v.options));
}
export async function budgetContinue(s: Snapshot, i: InboxItem) {
    const b = i.budget!,
        t = s.state.threads.find(t => t.id === i.thread)!;
    const v = await dialog<number>(tr('quota.raiseLimitAndContinue'), done => (
        <form
            onSubmit={e => {
                e.preventDefault();
                done(Number(new FormData(e.currentTarget).get('cap')));
            }}
        >
            <label>
                {tr('quota.newLimitTokens')}
                <input
                    name="cap"
                    type="number"
                    required
                    min="1000"
                    max="100000000"
                    defaultValue={Math.min(100000000, b.scope === 'turn' ? b.cap : Math.ceil(b.cap * 1.5))}
                />
            </label>
            <button type="button" onClick={() => done(null)}>
                {tr('tray.cancel')}
            </button>
            <button>{tr('quota.confirmAndContinue')}</button>
        </form>
    ));
    if (v == null || !(await permit(s, t.island, t.options.effort, kind(t)))) return;
    await window.coop.continueBudget(i.id, v);
}
export function Pause({
    s,
    t,
    act,
    go,
}: {
    s: Snapshot;
    t: Thread;
    act: (f: () => Promise<unknown>) => unknown;
    go: (id: string) => void;
}) {
    const saved = t.autoResume ?? s.settings.quota?.autoResume ?? false;
    const [value, setValue] = useState(saved),
        [saving, setSaving] = useState(false);
    useEffect(() => setValue(saved), [saved]);
    const toggle = (next: boolean) => {
        setValue(next);
        setSaving(true);
        act(async () => {
            try {
                await window.coop.resume(t.id, { auto: next });
            } catch (e) {
                setValue(value);
                throw e;
            } finally {
                setSaving(false);
            }
        });
    };
    return (
        <section className="pause">
            <b>{pauseLabel(s.quota?.[t.island])}</b>
            {t.resumeHold && (
                <p>
                    {localText(
                        s.settings.language,
                        s.inbox.find(
                            i => i.thread === t.id && i.turn === t.resumeHold?.turn && i.kind === 'limit',
                        ) ?? {},
                        'detail',
                    ) || tr('quota.resumeManually')}
                </p>
            )}
            {!isEndpoint(s.settings.islands.find(i => i.id === t.island)) &&
                s.settings.islands.find(i => i.id === t.island)?.provider !== 'acp' && (
                    <label>
                        <input
                            type="checkbox"
                            checked={value}
                            disabled={saving}
                            onChange={e => toggle(e.currentTarget.checked)}
                        />
                        {tr('limit.resumeAutomaticallyAtReset')}
                    </label>
                )}
            <div>
                <button onClick={() => act(() => resumeNow(s, t))}>{tr('inbox.resumeNow')}</button>{' '}
                {!isEndpoint(s.settings.islands.find(i => i.id === t.island)) &&
                    s.settings.islands.find(i => i.id === t.island)?.provider !== 'acp' && (
                        <button onClick={() => act(() => window.coop.quota(t.island, 'refresh'))}>
                            {tr('quota.refreshQuota')}
                        </button>
                    )}{' '}
                {!t.role && <button onClick={() => act(() => handoff(s, t, go))}>{tr('inbox.relay')}</button>}
            </div>
        </section>
    );
}
type Draft = Omit<Price, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> &
    Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number | ''>;
function Prices({ s, rows }: { s: Snapshot; rows: TurnRow[] }) {
    const [ps, P] = useState<Draft[]>(s.settings.prices ?? []),
        [note, N] = useState('');
    const models = new Map<
        string,
        {
            provider: TurnRow['provider'];
            model: string;
            n: number;
        }
    >();
    for (const r of rows) {
        if (r.endedAt == null || !r.model || !money(r, s.settings.prices ?? []).unpriced) continue;
        const key = r.provider + ':' + r.model;
        models.set(key, { provider: r.provider, model: r.model, n: (models.get(key)?.n ?? 0) + 1 });
    }
    const add = (model = '', provider: Price['provider'] = 'any') =>
        P([
            ...ps,
            {
                id: crypto.randomUUID(),
                model,
                provider,
                input: '',
                output: '',
                cacheRead: '',
                cacheWrite: '',
            },
        ]);
    return (
        <section className="panel">
            <h2>{tr('ledger.priceList')}</h2>
            <p>{tr('ledger.usDollarsPerMillionTokensBlankDoes')}</p>
            {[...models.values()].map(x => (
                <p key={x.provider + x.model}>
                    {x.model} · {countText('count.unpriced', x.n)}{' '}
                    <button onClick={() => add(x.model, x.provider)}>{tr('ledger.add')}</button>
                </p>
            ))}
            <form
                onSubmit={async e => {
                    e.preventDefault();
                    try {
                        await window.coop.settings({ ...s.settings, prices: ps as Price[] });
                        N(tr('ledger.priceListSaved'));
                    } catch (e) {
                        N(String(e));
                    }
                }}
            >
                {ps.map((p, i) => {
                    const patch = (v: Partial<Draft>) => P(ps.map((x, j) => (i === j ? { ...x, ...v } : x)));
                    return (
                        <fieldset key={p.id}>
                            <label>
                                {tr('ledger.provider')}
                                <select
                                    value={p.provider}
                                    onChange={e => patch({ provider: e.target.value as Price['provider'] })}
                                >
                                    {['any', 'codex', 'claude', 'acp'].map(x => (
                                        <option key={x}>{x}</option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                {tr('chat.model')}
                                <input
                                    required
                                    value={p.model}
                                    onChange={e => patch({ model: e.target.value })}
                                />
                            </label>
                            {(['input', 'cacheRead', 'cacheWrite', 'output'] as const).map((k, i) => (
                                <label key={k}>
                                    {
                                        [
                                            tr('usage.input'),
                                            tr('usage.cacheRead'),
                                            tr('usage.cacheWrite'),
                                            tr('usage.output'),
                                        ][i]
                                    }
                                    <input
                                        type="number"
                                        required
                                        min={0}
                                        max={10000}
                                        step="0.000001"
                                        value={p[k]}
                                        onChange={e =>
                                            patch({ [k]: e.target.value === '' ? '' : +e.target.value })
                                        }
                                    />
                                </label>
                            ))}
                            <button type="button" onClick={() => P(ps.filter(x => x !== p))}>
                                {tr('ledger.remove')}
                            </button>
                        </fieldset>
                    );
                })}
                <button type="button" onClick={() => add()}>
                    {tr('ledger.addPrice')}
                </button>{' '}
                <button>{tr('ledger.savePrices')}</button> {note}
            </form>
        </section>
    );
}
export function UsagePage({ s }: { s: Snapshot }) {
    const tr = useT();
    const [days, D] = useState(7),
        [group, G] = useState<'island' | 'project' | 'model' | 'task' | 'day'>('island'),
        [busy, B] = useState<string[]>([]),
        [err, E] = useState('');
    const refresh = async (id: string) => {
        B(prev => [...prev, id]);
        try {
            await window.coop.quota(id, 'refresh');
        } catch (e) {
            E(String(e));
        } finally {
            B(prev => prev.filter(k => k !== id));
        }
    };
    useEffect(() => {
        for (const i of s.settings.islands)
            if (
                !isEndpoint(i) &&
                i.provider !== 'acp' &&
                Date.now() - (s.quota?.[i.id]?.observedAt ?? 0) > 1800000 &&
                (i.provider === 'claude' || s.activeServers?.includes(i.id))
            )
                void refresh(i.id);
    }, []);
    const rows = history(s),
        b = book(rows, s.settings.prices ?? [], days, group),
        name = (id: string) =>
            [...s.settings.islands, ...s.state.projects].find(i => i.id === id)?.name ??
            s.state.tasks.find(t => t.id === id)?.title ??
            id;
    return (
        <section className="taskpage quota-page">
            <small className="eyebrow">{tr('ledger.workspaceUsageManagement')}</small>
            <h1>{tr('ledger.quotaAndUsage')}</h1>
            <div className="quota-cards">
                {s.settings.islands.map(i => {
                    const q = s.quota?.[i.id];
                    if (isEndpoint(i))
                        return (
                            <p key={i.id}>
                                {i.name} · {tr('agents.na')}
                            </p>
                        );
                    if (i.provider === 'acp' && !isAgy(i))
                        return (
                            <article className="panel" key={i.id}>
                                <h2>{i.name}</h2>
                                <p>{acpQuota(s, i.id)}</p>
                            </article>
                        );
                    return (
                        <article className="panel" key={i.id}>
                            <h2>{i.name}</h2>
                            <p>
                                {q?.allowed === true
                                    ? tr('ledger.available')
                                    : q?.allowed === false
                                      ? tr('relay.quotaExhausted')
                                      : tr('ledger.notConfirmed')}{' '}
                                · {q?.plan ?? s.acp?.[i.id]?.tier ?? tr('ledger.unknownPlan')}
                            </p>
                            {q?.windows.length ? (
                                q.windows.map(w => (
                                    <div
                                        className={'quota-line q' + color(w.inactive ? 0 : w.usedPct)}
                                        key={w.id}
                                    >
                                        <b>
                                            {localText(language(), w, 'label')}　
                                            {w.inactive
                                                ? tr('polish.inactive')
                                                : Number(w.usedPct.toFixed(1)) + '%'}
                                        </b>
                                        {!w.inactive && (
                                            <>
                                                <progress max="100" value={w.usedPct} />
                                                <small>
                                                    {w.resetsAt
                                                        ? tr('ledger.resetsValue1InValue2', {
                                                              value1: stamp(w.resetsAt),
                                                              value2: countdown(w.resetsAt),
                                                          })
                                                        : tr('limit.unknownResetTime')}
                                                </small>
                                            </>
                                        )}
                                    </div>
                                ))
                            ) : (
                                <p>—</p>
                            )}
                            {q?.resetCredits != null && (
                                <p>{countText('count.freeResets', q.resetCredits)}</p>
                            )}
                            <small>
                                {q ? `${age(q)} · ${tr(quotaSource[q.source])}` : tr('ledger.notReadYet')}
                            </small>
                            {q?.error && (
                                <p role="alert">
                                    {isAgy(i) ? '' : tr('ledger.readFailed')}
                                    {localText(language(), q, 'error')}
                                </p>
                            )}{' '}
                            <button disabled={busy.includes(i.id)} onClick={() => refresh(i.id)}>
                                {busy.includes(i.id) ? tr('checkpoint.loading') : tr('ledger.refresh')}
                            </button>
                        </article>
                    );
                })}
            </div>
            {err}
            <section className="panel">
                <h2>{tr('ledger.usageLedger')}</h2>
                <select aria-label={tr('ledger.dateRange')} value={days} onChange={e => D(+e.target.value)}>
                    {[1, 7, 30, 0].map((n, i) => (
                        <option key={n} value={n}>
                            {
                                [
                                    tr('ledger.today'),
                                    tr('ledger.last7Days'),
                                    tr('ledger.last30Days'),
                                    tr('ledger.all'),
                                ][i]
                            }
                        </option>
                    ))}
                </select>{' '}
                <select
                    aria-label={tr('ledger.groupBy')}
                    value={group}
                    onChange={e => G(e.target.value as typeof group)}
                >
                    {['island', 'project', 'task', 'model', 'day'].map((x, i) => (
                        <option key={x} value={x}>
                            {
                                [
                                    tr('chat.island'),
                                    tr('ledger.project'),
                                    tr('ledger.task'),
                                    tr('chat.model'),
                                    tr('ledger.date'),
                                ][i]
                            }
                        </option>
                    ))}
                </select>
                <div className="scrollbook">
                    <table>
                        <thead>
                            <tr>
                                {[
                                    tr('ledger.groupBy'),
                                    tr('ledger.turn'),
                                    tr('usage.input'),
                                    tr('usage.cacheRead'),
                                    tr('usage.cacheWrite'),
                                    tr('usage.output'),
                                    tr('usage.reasoning'),
                                    tr('ledger.totalTokens'),
                                    tr('ledger.cliReportedUs'),
                                    tr('ledger.estimatedUs'),
                                    tr('ledger.unpriced'),
                                    tr('relay.notReported'),
                                ].map(x => (
                                    <th key={x}>{x}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {[...b.groups, { ...b.total, key: 'total', label: tr('ledger.total') }].map(g => (
                                <tr key={g.key}>
                                    <th>{name(g.label)}</th>
                                    {[
                                        g.n,
                                        ...keys.map(k => g.counts[k]?.toLocaleString(locale(activeLang()))),
                                        tokenSum(g.counts)?.toLocaleString(locale(activeLang())),
                                        g.cli?.toFixed(5),
                                        g.priced?.toFixed(5),
                                        g.unpriced,
                                        g.missing,
                                    ].map((v, i) => (
                                        <td key={i}>{v ?? '—'}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
            <Prices s={s} rows={rows} />
        </section>
    );
}
