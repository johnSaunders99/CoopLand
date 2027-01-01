import React, { useMemo, useState } from 'react';
import { costText, history } from '../shared/history';
import { tokenSum } from '../shared/ledger';
import { stats, type Period } from '../shared/stats';
import { keys, type Snapshot } from '../shared/types';
import { effortLabel, tokens, type Lang } from '../shared/i18n';
import { locale, tokenSummary } from '../shared/i18n/format';
import { useT } from './language';
import './stats.css';
import { ChronicleDay } from './chronicle';

type Result = ReturnType<typeof stats>;
const bucketLabels = [
    'usage.input',
    'usage.cacheRead',
    'usage.cacheWrite',
    'usage.output',
    'usage.reasoning',
];
function Bars({
    rows,
    title,
    label,
    format,
    lang,
}: {
    rows: Result['models'];
    title: string;
    label: (k: string) => string;
    format: (n: number) => string;
    lang: Lang;
}) {
    const t = useT(),
        max = Math.max(1, tokenSum(rows[0]?.counts ?? {}) ?? 0);
    return (
        <section className="panel">
            <h2>{title}</h2>
            {!rows.length && <small>{t('thread.noData')}</small>}
            {rows.map(r => {
                let offset = 0;
                const n = tokenSum(r.counts),
                    usage = tokenSummary(lang, n, value => tokens(n, value)),
                    cost = costText(r);
                return (
                    <div className="stats-bar" key={r.key}>
                        <b>{label(r.key)}</b>
                        <svg
                            width="100%"
                            height="12"
                            role="img"
                            aria-label={keys
                                .map(
                                    (k, i) =>
                                        t(bucketLabels[i]) +
                                        ': ' +
                                        (r.counts[k] == null ? '—' : format(r.counts[k]!)),
                                )
                                .join(' · ')}
                        >
                            {keys.map((k, i) => {
                                const start = offset;
                                offset += ((r.counts[k] ?? 0) / max) * 100;
                                return (
                                    <rect
                                        key={k}
                                        className={'bucket-' + i}
                                        x={start + '%'}
                                        width={offset - start + '%'}
                                        height="12"
                                    >
                                        <title>
                                            {t(bucketLabels[i]) +
                                                ': ' +
                                                (r.counts[k] == null ? '—' : format(r.counts[k]!))}
                                        </title>
                                    </rect>
                                );
                            })}
                        </svg>
                        <span title={usage.title}>
                            {usage.text}
                            {cost && ' · ' + cost}
                        </span>
                    </div>
                );
            })}
        </section>
    );
}
export const StatsPage = React.memo(function StatsPage({
    s,
    openLedger,
    openLife,
    day,
}: {
    s: Snapshot;
    openLedger: () => void;
    openLife?: () => void;
    day: number;
}) {
    const t = useT(),
        [days, D] = useState<Period>(30),
        [project, P] = useState(''),
        [picked, pick] = useState<number>();
    const lang = s.settings.language,
        loc = locale(lang);
    // Index IPC replaces array references even for a tray or quota refresh.
    // Only changes that affect accounting should invalidate the history/rollup.
    const membership = useMemo(
        () =>
            JSON.stringify([
                s.state.threads.map(r => [r.id, r.project, r.island, r.task, r.assignment, r.role]),
                s.settings.islands.map(i => [i.id, i.provider]),
            ]),
        [s.state.threads, s.settings.islands],
    );
    const inboxKey = useMemo(() => JSON.stringify(s.inbox.map(i => [i.kind, i.thread, i.at])), [s.inbox]);
    const rows = useMemo(() => history(s), [s.logs, s.removedUsage, membership, lang]);
    const a = useMemo(
        () =>
            stats(
                rows,
                s.inbox,
                s.state.threads,
                s.settings.islands.map(i => i.id),
                { days, project, lang, now: Date.now() },
            ),
        [rows, inboxKey, days, project, lang, day],
    );
    const f = useMemo(
        () => ({
            number: new Intl.NumberFormat(loc, { maximumFractionDigits: 1 }),
            date: new Intl.DateTimeFormat(loc, { year: 'numeric', month: 'short', day: 'numeric' }),
            month: new Intl.DateTimeFormat(loc, { month: 'short' }),
            weekday: new Intl.DateTimeFormat(loc, { weekday: 'short' }),
        }),
        [loc],
    );
    const fmt = f.number.format,
        dayText = f.date.format,
        name = (key: string) => s.settings.islands.find(i => i.id === key)?.name ?? key;
    const nText = (n: number | undefined) => (n == null ? '—' : fmt(n));
    const peak = a.peak;
    const summary = peak
        ? tokenSummary(lang, peak.tokens, value =>
              t('stats.peak', {
                  days: fmt(a.activeDays),
                  date: dayText(peak.at),
                  tokens: tokens(peak.tokens, value),
              }),
          )
        : { text: t('stats.noActivity'), title: undefined };
    const total = tokenSummary(lang, tokenSum(a.total.counts)),
        selected = a.heat.filter(d => d.selected),
        columns = a.heat.at(-1)!.column + 1;
    const headers = (ids: string[]) =>
        ids.map(k => (
            <th key={k} scope="col">
                {t(k)}
            </th>
        ));
    return (
        <section className="taskpage stats-page">
            <div className="stats-heading">
                <h1>{t('stats.title')}</h1>
                <div>
                    <label>
                        {t('ledger.dateRange')}
                        <select value={days} onChange={e => D(+e.target.value as Period)}>
                            {[7, 30, 365].map((n, i) => (
                                <option key={n} value={n}>
                                    {t(['ledger.last7Days', 'ledger.last30Days', 'stats.year'][i])}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        {t('ledger.project')}
                        <select value={project} onChange={e => P(e.target.value)}>
                            <option value="">{t('stats.allProjects')}</option>
                            {s.state.projects.map(p => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            </div>
            <dl className="stats-total panel">
                {[
                    ['ledger.turn', fmt(a.total.n)],
                    ['ledger.totalTokens', total.text],
                    ['stats.cost', costText(a.total) || '—'],
                    ['chat.cliDidNotReportUsage', fmt(a.total.missing)],
                ].map(([k, v]) => (
                    <div key={k}>
                        <dt>{t(k)}</dt>
                        <dd title={k === 'ledger.totalTokens' ? total.title : undefined}>{v}</dd>
                    </div>
                ))}
            </dl>
            <section className="panel">
                <div className="heat-heading">
                    <h2>{t('stats.heat')}</h2>
                    <small>{t('stats.year')}</small>
                </div>
                <div className="heat-scroll">
                    <svg
                        className="stats-heat"
                        viewBox={'0 0 ' + (52 + columns * 14) + ' 128'}
                        role="img"
                        aria-label={summary.title ?? summary.text}
                    >
                        {a.heat.slice(0, 7).map(d => (
                            <text key={d.row} x="44" textAnchor="end" y={34 + 14 * d.row}>
                                {f.weekday.format(d.at)}
                            </text>
                        ))}
                        {a.heat.map((d, i) => (
                            <React.Fragment key={d.at}>
                                {(new Date(d.at).getDate() === 1 ||
                                    (i === 0 && new Date(d.at).getDate() < 16)) &&
                                    d.column < columns - 1 && (
                                        <text x={50 + d.column * 14} y="15">
                                            {f.month.format(d.at)}
                                        </text>
                                    )}
                                <rect
                                    data-level={d.level}
                                    data-selected={d.selected}
                                    data-at={d.at}
                                    data-picked={d.at === picked || undefined}
                                    onClick={() => pick(d.at === picked ? undefined : d.at)}
                                    x={50 + d.column * 14}
                                    y={24 + d.row * 14}
                                    width="11"
                                    height="11"
                                    rx="2"
                                >
                                    <title>
                                        {t('stats.dayTitle', {
                                            date: dayText(d.at),
                                            tokens: tokens(d.tokens, nText(d.tokens)),
                                            turns: fmt(d.n),
                                            cost: costText(d) || '—',
                                        })}
                                    </title>
                                </rect>
                            </React.Fragment>
                        ))}
                    </svg>
                </div>
                <div className="heat-caption">
                    <small title={summary.title}>{summary.text}</small>
                    <small className="heat-key">
                        {t('stats.less')}
                        {[0, 1, 2, 3, 4].map(i => (
                            <i key={i} style={{ background: 'var(--h' + i + ')' }} />
                        ))}
                        {t('stats.more')} · {t('stats.outline')} · {t('chronicle.hint')}
                    </small>
                </div>
                {picked != null && (
                    <ChronicleDay
                        s={s}
                        rows={project ? rows.filter(r => r.project === project) : rows}
                        day={picked}
                        close={() => pick(undefined)}
                    />
                )}
                <details>
                    <summary>{t('stats.daily')}</summary>
                    <div className="scrollbook">
                        <table>
                            <thead>
                                <tr>
                                    {headers([
                                        'ledger.date',
                                        'ledger.turn',
                                        'ledger.totalTokens',
                                        'stats.cost',
                                    ])}
                                </tr>
                            </thead>
                            <tbody>
                                {selected
                                    .slice()
                                    .reverse()
                                    .map(d => (
                                        <tr key={d.at}>
                                            <th scope="row">
                                                <button
                                                    className="chronicle-pick"
                                                    aria-pressed={d.at === picked}
                                                    onClick={() => pick(d.at === picked ? undefined : d.at)}
                                                >
                                                    {dayText(d.at)}
                                                </button>
                                            </th>
                                            <td>{fmt(d.n)}</td>
                                            <td>{nText(d.tokens)}</td>
                                            <td>{costText(d) || '—'}</td>
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                    </div>
                </details>
            </section>
            <div className="stats-legend">
                {bucketLabels.map((k, i) => (
                    <span key={k}>
                        <i className={'bucket-' + i} />
                        {t(k)}
                    </span>
                ))}
            </div>
            <div className="stats-bars">
                <Bars title={t('stats.islands')} rows={a.islands} label={name} format={fmt} lang={lang} />
                <Bars
                    title={t('stats.models')}
                    rows={a.models}
                    label={k => k || t('relay.unknownModel')}
                    format={fmt}
                    lang={lang}
                />
            </div>
            <p className="stats-links">
                <a
                    href="#quota"
                    onClick={e => {
                        e.preventDefault();
                        openLedger();
                    }}
                >
                    {t('stats.ledger')} <span aria-hidden="true">→</span>
                </a>
                {/* F2: coins come from these same records; in AGENT mode this is the way to the life page (the sidebar has no room). */}
                {openLife && (
                    <a
                        href="#life"
                        data-testid="stats-life"
                        onClick={e => {
                            e.preventDefault();
                            openLife();
                        }}
                    >
                        {t('life.coins')} · {t('life.shop')} <span aria-hidden="true">→</span>
                    </a>
                )}
            </p>
            <section className="panel">
                <h2>{t('stats.efforts')}</h2>
                {a.comparisons.map(c => (
                    <p key={c.island}>
                        {t(
                            c.zeroBase
                                ? 'stats.zeroBase'
                                : c.ratio == null
                                  ? 'stats.insufficient'
                                  : 'stats.ratio',
                            { island: name(c.island), ratio: fmt(c.ratio ?? 0) },
                        )}
                    </p>
                ))}
                <div className="scrollbook">
                    <table>
                        <thead>
                            <tr>
                                {headers([
                                    'chat.island',
                                    'stats.effort',
                                    'ledger.turn',
                                    'stats.median',
                                    'stats.mean',
                                    'stats.duration',
                                    'stats.cost',
                                ])}
                            </tr>
                        </thead>
                        <tbody>
                            {a.byEffort.map(r => (
                                <tr key={JSON.stringify([r.island, r.effort])}>
                                    <th scope="row">{name(r.island)}</th>
                                    <td>{effortLabel(r.effort, lang) || t('chat.defaultEffort')}</td>
                                    <td>{fmt(r.n)}</td>
                                    <td>{fmt(r.median)}</td>
                                    <td>{fmt(r.mean)}</td>
                                    <td>{t('count.elapsedSeconds.other', { n: fmt(r.duration / 1000) })}</td>
                                    <td>{costText(r) || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
            <section className="panel">
                <h2>{t('stats.incidents')}</h2>
                <div className="scrollbook">
                    <table>
                        <thead>
                            <tr>
                                {headers([
                                    'chat.island',
                                    'stats.limit',
                                    'relay.unexpectedExit',
                                    'kind.possiblyStuck',
                                    'kind.possibleLoop',
                                    'relay.overBudget',
                                ])}
                            </tr>
                        </thead>
                        <tbody>
                            {a.incidents.map(r => (
                                <tr key={r.island}>
                                    <th scope="row">{name(r.island)}</th>
                                    {(['limit', 'failed', 'stuck', 'loop', 'budget'] as const).map(k => (
                                        <td key={k}>{fmt(r[k])}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {a.retention && <small>{t('stats.retention')}</small>}
            </section>
        </section>
    );
});
