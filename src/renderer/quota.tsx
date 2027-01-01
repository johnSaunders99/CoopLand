import { Hint, Icon, StatusBadge } from './status-badge';
import { conversationIsland, effectiveEffort, isAgy, isEndpoint } from '../shared/agents';
import { tokens, countText } from '../shared/i18n';
import { ModelFields } from './model-fields';
import { threadTitle } from '../shared/i18n/legacy';
import { useT } from './language';
import { text as localText, language } from '../shared/i18n';
import { language as activeLang } from '../shared/i18n';
import { locale, date } from '../shared/i18n/format';
import { tr } from '../shared/i18n';
import { Tip } from './tip';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
    keys,
    relayBody,
    relayOptions,
    type Island,
    type RelayDraft,
    type Snapshot,
    type Options,
    type InboxItem,
    type Thread,
} from '../shared/types';
import { current as attempt, done as assignmentDone, planChoices } from '../shared/tasks';
import { resetCheckAt, resetTarget, supportsTimedResume } from '../shared/reset-once';
import { QuotaTimers } from './quota-timers';
import {
    amount,
    level as quotaLevel,
    pauseLabel,
    stamp,
    countdown,
    quotaSource,
    quotaMeter,
    canRefresh,
    islandReading,
    quotaView,
    quotaForModel,
    quotaLifetime,
    quotaRoute,
    reservationQuota,
    resumeOnRefresh,
    type DisplayWindow,
    type QuotaWindow,
    type Quota,
} from '../shared/quota';
import { percentage } from './compaction';
import { book, forecast, history, type TurnRow } from '../shared/history';
import { ledger, tokenSum, usdAmount } from '../shared/ledger';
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
            if (!el.querySelector('form[aria-busy="true"]')) finish(null);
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
const kind = (t: Thread): TurnRow['kind'] => t.role ?? (t.assignment ? 'assignment' : 'chat');
export async function resumeNow(_s: Snapshot, t: Thread) {
    await window.coop.resume(t.id, { now: true });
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
    const level = cap && used != null ? quotaLevel((used * 100) / cap) : null;
    return cap ? (
        <small className={'quota-line q' + level}>
            {level === 95 && <QuotaWarning />}
            {tr('quota.usedTokens', {
                used: used == null ? '—' : amount(used),
                tokens: tokens(cap, amount(cap)),
            })}{' '}
            <progress value={used ?? undefined} max={cap} />
        </small>
    ) : null;
}
export const islandQuota = islandReading;
const observed = (at?: number) => (at && at > 0 && at <= Date.now() ? stamp(at) : '');
const reading = (at?: number, source?: Quota['source']) =>
    [source && tr(quotaSource[source]), observed(at)].filter(Boolean).join(' · ');
const pct = (value: number) =>
    value > 0 && value < 0.05
        ? '< ' + percentage(0.1)
        : value >= 99.95 && value < 100
          ? '< ' + percentage(100)
          : value > 100 && value < 100.05
            ? '> ' + percentage(100)
            : percentage(value);
const windowName = (w: QuotaWindow, provider: Quota['provider']) => {
    const shared = provider === 'claude' && (w.id === 'five_hour' || w.id === 'seven_day');
    return (shared ? tr('meter.shared') + ' · ' : '') + localText(language(), w, 'label');
};
type Account = ReturnType<typeof quotaMeter>;

function AccountCredit({ account }: { account: Account }) {
    const { credits } = account;
    if (credits.state !== 'available' || (!credits.unlimited && credits.balance == null)) return null;
    return (
        <div className="quota-line" data-testid="account-credits">
            <b>
                {tr('meter.balance')}
                {tr('punct.colon')}
                {credits.unlimited ? tr('meter.unlimited') : credits.balance}
            </b>
            <small>{reading(credits.observedAt, credits.source)}</small>
        </div>
    );
}

// One projection for the composer, island, sidebar and account cards.
// Pick the measurement time of the limiting window, never the last refresh attempt.
function currentReading(s: Snapshot, island: Island, model?: string) {
    const now = Date.now();
    const q = islandQuota(s, island);
    const route = quotaRoute(s, island, model, now);
    const view = quotaView(s, island, model, now);
    const account = quotaMeter(q, route.model, now);
    const { credits, individualLimit, resetCredits } = account;
    const primary = view.displayWindows.find(w => w.remainingPct === view.displayRemainingPct);
    const balance =
        credits.state === 'available'
            ? credits.unlimited
                ? tr('meter.unlimited')
                : credits.balance
            : undefined;
    const at = primary?.observedAt ?? (balance != null ? credits.observedAt : undefined);
    const expires = Math.min(
        route.expires,
        ...view.displayWindows.map(w => w.resetsAt ?? w.observedAt + quotaLifetime),
        ...[credits, individualLimit, resetCredits].map(x =>
            x.observedAt ? x.observedAt + quotaLifetime : Infinity,
        ),
        individualLimit.resetsAt ?? Infinity,
        // Refresh the short date at local midnight; no network request.
        at ? new Date(now).setHours(24, 0, 0, 0) : Infinity,
    );
    return {
        island,
        view,
        q,
        account,
        left: primary?.remainingPct,
        at,
        source: primary?.source ?? credits.source,
        balance,
        expires,
    };
}
type Reading = ReturnType<typeof currentReading>;

function readingLabel({ view, left, balance }: Reading) {
    if (view.needsLogin) return tr('delivery.login');
    if (left != null) return tr('meter.left', { value: pct(left) });
    if (balance != null) return tr('meter.balance') + tr('punct.colon') + balance;
    return view.canRefresh ? tr('delivery.noReading') : tr('r61Meter.notConnected');
}

function ReadingTime({ at, source }: { at: number; source?: DisplayWindow['source'] }) {
    const when = new Date(at);
    const now = new Date();
    const sameDay = when.toDateString() === now.toDateString();
    const time = date(language(), at, { dateStyle: 'short', timeStyle: 'medium' });
    const label = tr('quota.measuredAt', { time });
    return (
        <time
            dateTime={when.toISOString()}
            title={source ? label + ' · ' + tr(quotaSource[source]) : label}
            aria-label={label}
        >
            {sameDay
                ? date(language(), at, { hour: '2-digit', minute: '2-digit' })
                : date(language(), at, { month: '2-digit', day: '2-digit' })}
        </time>
    );
}

// Never infer a percentage from a credit balance or a missing reading.
function ReadingValue({ row }: { row: Reading }) {
    const { view, left, at, balance } = row;
    if (view.needsLogin)
        return (
            <span className="quota-login">
                <Icon name="signIn" />
                {tr('delivery.login')}
            </span>
        );
    if (at == null)
        return (
            <span className="quota-blank" aria-label={readingLabel(row)}>
                —
            </span>
        );
    return (
        <>
            {left != null && <progress max={100} value={left} aria-label={tr('delivery.remaining')} />}
            <b className="quota-value" aria-label={readingLabel(row)}>
                {left != null
                    ? pct(left)
                    : row.account.credits.unlimited
                      ? balance
                      : tr('quota.points', { value: balance! })}
            </b>
            <ReadingTime at={at} source={row.source} />
        </>
    );
}

export function ModelQuota({ s, island, model }: { s: Snapshot; island: Island; model?: string }) {
    const row = currentReading(s, island, model);
    useQuotaFocus(row.expires);
    if (!row.view.canRefresh || (row.at == null && !row.view.needsLogin)) return null;
    return (
        <div className="quota-meter quota-inline" data-testid="model-quota" title={readingLabel(row)}>
            <ReadingValue row={row} />
        </div>
    );
}
export function sessionAmount(cost: ReturnType<typeof ledger>['sessionCost'], island: Island) {
    if (
        !cost ||
        isEndpoint(island) ||
        !Number.isFinite(cost.amount) ||
        cost.amount < 0 ||
        !(
            (island.provider === 'acp' && cost.source === 'acp-usage-update') ||
            (island.provider === 'claude' && cost.source === 'claude-result')
        )
    )
        return;
    const unit = cost.currency || tr('meter.unitUnknown');
    return [
        cost.amount.toLocaleString(locale(language()), { maximumSignificantDigits: 17 }) + ' ' + unit,
        cost.source === 'acp-usage-update' ? 'ACP' : 'Claude',
        observed(cost.at),
    ]
        .filter(Boolean)
        .join(' · ');
}
function SessionCosts({ s }: { s: Snapshot }) {
    const costs = s.state.threads.flatMap(thread => {
        const island = s.settings.islands.find(i => i.id === thread.island);
        const cost = ledger(s.logs[thread.id]).sessionCost;
        const value = island && sessionAmount(cost, island);
        return value && cost ? [{ thread, island, value, at: cost.at }] : [];
    });
    if (!costs.length) return null;
    return (
        <details className="panel" data-testid="session-costs">
            <summary>{tr('meter.sessionCost')}</summary>
            <p>{tr('meter.costHint')}</p>
            {costs
                .sort((a, b) => b.at - a.at)
                .map(({ thread, island, value }) => (
                    <div className="quota-line" key={thread.id}>
                        <b>
                            {island.name} · {threadTitle(language(), s.state, thread)}
                        </b>
                        <small>{value}</small>
                    </div>
                ))}
        </details>
    );
}
function QuotaWarning() {
    return (
        <StatusBadge tone="wait" small label="" role="img" aria-label={tr('inbox.needsAttention')} title="" />
    );
}
// Resuming a hidden renderer can precede a throttled timer. Recompute
// from the local snapshot only, without initiating a provider request.
function useQuotaFocus(expires = Infinity) {
    const [, redraw] = useState(0);
    useEffect(() => {
        if (!Number.isFinite(expires)) return;
        const timer = setTimeout(() => redraw(n => n + 1), Math.max(0, expires - Date.now()));
        return () => clearTimeout(timer);
    }, [expires]);
    useEffect(() => {
        const refresh = () => redraw(n => n + 1);
        window.addEventListener('focus', refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.removeEventListener('focus', refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, []);
}
// The island map intentionally stops the app-wide clock. Expire just this
// button at the next boundary, without polling the provider or redrawing the map.
export function IslandQuotaButton({
    s,
    island,
    model,
    open,
}: {
    s: Snapshot;
    island: Island;
    model?: string;
    open: () => void;
}) {
    const row = currentReading(s, island, model);
    useQuotaFocus(row.expires);
    const label = tr('kind.quota') + ' · ' + readingLabel(row);
    return (
        <button
            className="tool-compact quota-island"
            data-testid="island-quota"
            title={label}
            aria-label={label}
            onClick={open}
        >
            <Icon name="limit" />
            <span className="quota-meter">
                <ReadingValue row={row} />
            </span>
        </button>
    );
}
type LoginAction = (island: string) => void;
function useQuotaRefresh() {
    const [busy, setBusy] = useState<string[]>([]);
    const [failed, setFailed] = useState<string[]>([]);
    const refresh = (targets: Island[]) => {
        setFailed(ids => ids.filter(id => !targets.some(i => i.id === id)));
        setBusy(prev => [...prev, ...targets.map(i => i.id)]);
        for (const i of targets) {
            void window.coop
                .quota(i.id, 'refresh')
                .catch(() => setFailed(ids => [...ids, i.id]))
                .finally(() => setBusy(prev => prev.filter(k => k !== i.id)));
        }
    };
    function control(targets: Island[]) {
        const all = targets.length !== 1;
        const working = all ? busy.length > 0 : busy.includes(targets[0].id);
        const label = all ? tr('ledger.refreshAll') : tr('delivery.checkQuota', { name: targets[0].name });
        return (
            <Tip text={label}>
                <button
                    className="flow-icon"
                    type="button"
                    aria-label={label}
                    data-testid={all ? 'quota-refresh-all' : 'quota-refresh'}
                    aria-busy={working}
                    disabled={working}
                    onClick={() => refresh(targets)}
                >
                    <Icon name="refresh" />
                </button>
            </Tip>
        );
    }
    return { control, failed };
}

function QuotaPopover({
    s,
    island,
    close,
    login,
}: {
    s: Snapshot;
    island: Island;
    close: () => void;
    login?: LoginAction;
}) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    const { control, failed } = useQuotaRefresh();
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        el.querySelector('h2')?.focus({ preventScroll: true });
        return () => el.close();
    }, []);
    const row = currentReading(s, island);
    const held = row.view.needsLogin && s.loginBlocked?.includes(island.id);
    return (
        <dialog
            ref={dialog}
            className="m4dialog quota-popover"
            aria-label={island.name}
            onCancel={close}
            onClick={e => {
                if (e.target !== e.currentTarget) return;
                const r = e.currentTarget.getBoundingClientRect();
                if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
                    close();
            }}
        >
            <div className="quota-heading">
                <h2 tabIndex={-1}>{island.name}</h2>
                {canRefresh(island) && control([island])}
                <Tip text={tr('chat.close')}>
                    <button className="flow-icon" type="button" aria-label={tr('chat.close')} onClick={close}>
                        <Icon name="error" />
                    </button>
                </Tip>
            </div>
            {held && login ? (
                <button
                    onClick={() => {
                        close();
                        login(island.id);
                    }}
                >
                    {tr('delivery.login')}
                </button>
            ) : (
                <AccountDetails row={row} failed={failed.includes(island.id)} popover />
            )}
        </dialog>
    );
}

type ConfigureIsland = (id: string) => void;
function OtherIslands({ s, configure }: { s: Snapshot; configure?: ConfigureIsland }) {
    const others = s.settings.islands.filter(i => !canRefresh(i));
    if (!others.length) return null;
    return (
        <details className="quota-others" data-testid="quota-others">
            <summary>{tr('quota.otherIslands', { n: others.length })}</summary>
            <small>
                {tr('delivery.remaining')}
                {tr('punct.colon')}
                {tr('r61Meter.notConnected')}
            </small>
            {others.map(i =>
                configure ? (
                    <button key={i.id} type="button" onClick={() => configure(i.id)}>
                        <bdi>{i.name}</bdi>
                        <span>{tr('chat.islandSettings')} ›</span>
                    </button>
                ) : (
                    <bdi key={i.id}>{i.name}</bdi>
                ),
            )}
        </details>
    );
}

export function QuotaNav({
    s,
    open,
    login,
    configure,
}: {
    s: Snapshot;
    open: () => void;
    login?: LoginAction;
    configure?: ConfigureIsland;
}) {
    const readings = s.settings.islands.filter(canRefresh).map(i => currentReading(s, i));
    useQuotaFocus(Math.min(...readings.map(r => r.expires)));
    const [id, setId] = useState('');
    const island = s.settings.islands.find(i => i.id === id);
    return (
        <>
            <div className="quota-nav">
                <Tip text={tr('ledger.quotaAndUsage')}>
                    <button className="quota-open" aria-label={tr('quota.quotaAndUsage')} onClick={open}>
                        <span>{tr('delivery.remaining')}</span>
                        <Icon name="more" />
                    </button>
                </Tip>
                {readings.map(row => {
                    const {
                        island: i,
                        view: { needsLogin: loginRequired },
                    } = row;
                    const label = i.name + ' · ' + readingLabel(row);
                    return (
                        <Tip key={i.id} text={label}>
                            <button
                                type="button"
                                className="quota-row"
                                data-quota-island={i.id}
                                data-login={loginRequired || undefined}
                                aria-haspopup="dialog"
                                aria-label={label + ' · ' + tr('delivery.more')}
                                onClick={() =>
                                    loginRequired && login && s.loginBlocked?.includes(i.id)
                                        ? login(i.id)
                                        : setId(i.id)
                                }
                            >
                                <bdi>{i.name}</bdi>
                                <ReadingValue row={row} />
                            </button>
                        </Tip>
                    );
                })}
                <OtherIslands s={s} configure={configure} />
            </div>
            {island && <QuotaPopover s={s} island={island} login={login} close={() => setId('')} />}
        </>
    );
}
// Recompute from the requested access, not from a previous island's temporary fallback.
export function relayDestination(v: RelayDraft, i: Island): RelayDraft {
    return {
        ...v,
        island: i.id,
        options: relayOptions(v.access, i, planChoices(i).permissions),
    };
}
function relayEffort(s: Snapshot, v: RelayDraft) {
    const i = s.settings.islands.find(i => i.id === v.island)!;
    return effectiveEffort(i, s.models?.[i.id], v.options.model, v.options.effort);
}
export function RelayForm({
    s,
    t,
    d,
    done,
}: {
    s: Snapshot;
    t: Thread;
    d: RelayDraft;
    done: (destination: string | null) => void;
}) {
    const [v, V] = useState(d),
        [sending, setSending] = useState(false),
        [error, setError] = useState('');
    const assignment =
        t.assignment &&
        s.state.tasks?.find(task => task.id === t.task)?.assignments.find(a => a.id === t.assignment);
    const source = assignment ? attempt(assignment) : undefined;
    const [grant, setGrant] = useState(false),
        [checked, setChecked] = useState(false);
    const elevated = !!assignment && v.options.permission === 'full';
    const unknown = source?.failure?.progress === 'unknown';
    const needsConsent = (elevated && !grant) || (unknown && !checked);
    const o = (p: Partial<Options>) => V({ ...v, options: { ...v.options, ...p } });
    const target = s.settings.islands.find(i => i.id === v.island)!,
        acp = target.provider === 'acp',
        permissions = planChoices(target).permissions,
        fallback = v.options.permission === 'ask' && v.access !== 'ask',
        blocked = (i: Island) => v.access === 'read' && !planChoices(i).permissions.includes('read');
    return (
        <form
            aria-busy={sending}
            onSubmit={async e => {
                e.preventDefault();
                if (sending || blocked(target) || needsConsent) return;
                setSending(true);
                setError('');
                // Keep this form and all edits until the main process accepts the handoff.
                try {
                    // A task can finish or change attempts while the handoff editor is open.
                    if (assignment) {
                        const fresh = await window.coop.snapshot();
                        const task = fresh.state.tasks.find(task => task.id === t.task);
                        const a = task?.assignments.find(a => a.id === assignment.id);
                        if (
                            !a ||
                            task?.halted ||
                            assignmentDone(a) ||
                            a.recovery ||
                            attempt(a)?.id !== source?.id ||
                            attempt(a)?.turns.at(-1) !== source?.turns.at(-1) ||
                            attempt(a)?.status !== source?.status
                        )
                            throw Error(tr('recovery.stale'));
                    }
                    done(await window.coop.relay(t.id, v.island, v.text, v.options));
                    return;
                } catch (err) {
                    setError(
                        String(err).replace(
                            /^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/,
                            '',
                        ),
                    );
                }
                setSending(false);
            }}
        >
            <fieldset
                className="fields"
                disabled={sending}
                style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
                <label>
                    {tr('quota.destinationIsland')}
                    <select
                        value={v.island}
                        onChange={e => {
                            const i = s.settings.islands.find(i => i.id === e.target.value)!;
                            setGrant(false);
                            V(relayDestination(v, i));
                        }}
                    >
                        {s.settings.islands.map(i => (
                            <option key={i.id} value={i.id} disabled={blocked(i)}>
                                {i.name}
                            </option>
                        ))}
                    </select>
                </label>
                <ModelFields
                    key={target.id}
                    labels
                    probe={false}
                    s={s}
                    island={target}
                    model={v.options.model}
                    effort={v.options.effort}
                    onChange={(model, effort) => o({ model, effort })}
                />
                <label>
                    {tr('chat.permissions')}
                    <select
                        value={v.options.permission}
                        disabled={d.access === 'read'}
                        onChange={e => {
                            const permission = e.target.value as Options['permission'];
                            setGrant(false);
                            V({
                                ...v,
                                access: acp && permission === 'full' ? 'turbo' : permission,
                                options: { ...v.options, permission },
                            });
                        }}
                    >
                        {permissions.includes('read') && <option value="read">{tr('chat.readOnly')}</option>}
                        {d.access !== 'read' && <option value="ask">{tr('chat.askEachTime')}</option>}
                        {d.access !== 'read' && t.workerAccess !== 'ask' && permissions.includes('full') && (
                            <option value="full">{tr(acp ? 'models.turboOption' : 'chat.fullAccess')}</option>
                        )}
                    </select>
                </label>
                <Cap value={v.options.budget} change={budget => o({ budget })} />
            </fieldset>
            {fallback && (
                <Hint icon="down" role="status">
                    {tr('relay.fallbackAsk', {
                        permission: tr(v.access === 'turbo' ? 'models.turbo' : 'chat.fullAccess'),
                    })}
                </Hint>
            )}
            {v.access === 'read' && (
                <Hint tone="soft" role="status">
                    {tr('relay.readOnlyRequired')}
                </Hint>
            )}
            {acp && v.options.permission === 'full' && (
                <Hint icon="bolt" className="turbo-warning" role="status">
                    {tr('models.warning')}
                </Hint>
            )}
            <label>
                {tr('quota.handoffSummary')}
                <textarea
                    required
                    disabled={sending}
                    rows={v.appendix ? 8 : 12}
                    value={v.text.slice(0, v.text.length - v.appendix.length)}
                    onChange={e => V({ ...v, text: relayBody(e.target.value, v.appendix) + v.appendix })}
                />
            </label>
            {v.appendix && (
                <textarea
                    readOnly
                    rows={4}
                    aria-label={tr('relay.assignmentPaths')}
                    value={v.appendix.trimStart()}
                />
            )}
            <small>{forecast(s, v.island, relayEffort(s, v), kind(t))}</small>
            {assignment && (
                <small>
                    {tr('board.moveHint')} {tr('board.filesStay')}
                </small>
            )}
            {assignment && elevated && (
                <label>
                    <input
                        type="checkbox"
                        disabled={sending}
                        checked={grant}
                        onChange={e => setGrant(e.target.checked)}
                    />
                    {tr('board.accept', {
                        key: assignment.key,
                        island: target.name,
                        access: tr(acp ? 'models.turbo' : 'chat.fullAccess'),
                    })}
                </label>
            )}
            {unknown && (
                <label>
                    <input
                        type="checkbox"
                        disabled={sending}
                        checked={checked}
                        onChange={e => setChecked(e.target.checked)}
                    />
                    {tr('board.ack')}
                </label>
            )}
            {error && <Hint role="alert">{error}</Hint>}
            <div>
                <button type="button" disabled={sending} onClick={() => done(null)}>
                    {tr('tray.cancel')}
                </button>{' '}
                <button className="primary" disabled={sending || blocked(target) || needsConsent}>
                    {tr('quota.sendRelay')}
                </button>
            </div>
        </form>
    );
}
export async function handoff(s: Snapshot, t: Thread, go: (id: string) => void) {
    const d = await window.coop.relayDraft(t.id),
        destination = await dialog<string>(tr('chat.relayToAnotherIsland'), done => (
            <RelayForm {...{ s, t, d, done }} />
        ));
    if (destination) go(destination);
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
    if (v == null) return;
    await window.coop.continueBudget(i.id, v);
}
function pausedQuota(s: Snapshot, t: Thread, now: number) {
    const island = s.settings.islands.find(i => i.id === t.island);
    if (!island) return;
    const model = quotaRoute(s, conversationIsland(island, t.options), t.options.model, now).model;
    return { q: reservationQuota(quotaForModel(islandQuota(s, island), model), now), model };
}
export function pauseStatus(s: Snapshot, t: Thread, now: number) {
    const job = t.resetOnce;
    if (!job) return pauseLabel(pausedQuota(s, t, now)?.q, now);
    return job.state === 'checking'
        ? tr('limit.onceChecking')
        : job.state === 'queued'
          ? tr('limit.onceQueued')
          : tr('limit.timerDue', { time: stamp(job.at), remaining: countdown(job.at, now) });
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
    const saved = resumeOnRefresh(t, s.settings.quota?.autoResume);
    const island = s.settings.islands.find(i => i.id === t.island);
    const target = resetTarget(s.state, t, island);
    // Schedule against the paused turn, not an unsent model selection in the composer.
    const paused = pausedQuota(s, t, Date.now());
    const at = resetCheckAt(paused?.q, paused?.model);
    const job = t.resetOnce;
    const [value, setValue] = useState(saved),
        [reading, setReading] = useState(false),
        [saving, setSaving] = useState(false);
    useEffect(() => setValue(saved), [saved]);
    const schedule = (turn: string, at: number | null) =>
        act(async () => {
            setSaving(true);
            try {
                await window.coop.resume(t.id, { resetOnce: { turn, at } });
            } finally {
                setSaving(false);
            }
        });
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
        <section className="pause" aria-label={tr('task.pausedForQuota')}>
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
            {job ? (
                <button disabled={saving} onClick={() => schedule(job.turn, null)}>
                    {tr('limit.onceCancel')}
                </button>
            ) : target && at && at > Date.now() ? (
                <button
                    className="primary"
                    disabled={saving || reading}
                    onClick={() => schedule(target.turn, at)}
                >
                    {tr('limit.onceOffer', { time: stamp(at) })}
                </button>
            ) : null}
            <button
                disabled={reading || saving || job?.state === 'checking'}
                onClick={() => act(() => resumeNow(s, t))}
            >
                {tr('inbox.resumeNow')}
            </button>
            {island && canRefresh(island) && (
                <button
                    disabled={reading || saving || job?.state === 'checking'}
                    onClick={() =>
                        act(async () => {
                            setReading(true);
                            try {
                                await window.coop.quota(t.island, 'refresh');
                            } finally {
                                setReading(false);
                            }
                        })
                    }
                >
                    {reading ? tr('checkpoint.loading') : tr('quota.refreshQuota')}
                </button>
            )}
            {!t.role && <button onClick={() => act(() => handoff(s, t, go))}>{tr('inbox.relay')}</button>}
            {!job && island && !isEndpoint(island) && island.provider !== 'acp' && (
                <label>
                    <input
                        type="checkbox"
                        checked={value}
                        disabled={reading || saving}
                        onChange={e => toggle(e.currentTarget.checked)}
                    />
                    <span>{tr('limit.resumeAutomaticallyAtReset')}</span>
                </label>
            )}
        </section>
    );
}
function AccountDetails({ row, failed, popover }: { row: Reading; failed: boolean; popover?: boolean }) {
    const { view, account, q, island } = row;
    if (!view.canRefresh) return <small>{tr('r61Meter.notConnected')}</small>;
    if (view.needsLogin)
        return (
            <p role="status" data-auth-required="true">
                {tr(
                    island.provider === 'claude'
                        ? 'r7.quotaLogin'
                        : island.provider === 'codex'
                          ? 'quota.loginCodex'
                          : isAgy(island)
                            ? 'provider.antigravityIsNotSignedInRunAgy'
                            : 'quota.loginAction',
                )}
            </p>
        );
    const { individualLimit: cap, resetCredits } = account;
    const [first] = view.displayWindows;
    const sameReading =
        first &&
        view.displayWindows.every(w => w.observedAt === first.observedAt && w.source === first.source);
    const check = view.query;
    const reason = check?.reason;
    const problem = failed
        ? tr('delivery.queryError')
        : q?.autoPaused
          ? tr('polish.agyVerify')
          : reason === 'timeout'
            ? tr(isAgy(island) ? 'polish.agyTimeout' : 'provider.quotaReadTimedOut')
            : reason && reason !== 'auth'
              ? tr('r6Meter.' + reason)
              : q?.error || q?.errorMsg || check?.result === 'failed'
                ? tr('delivery.queryError')
                : null;
    return (
        <>
            {q?.plan && (
                <small>
                    {tr('quota.plan')}
                    {q.plan}
                </small>
            )}
            {popover && sameReading && (
                <small title={tr(quotaSource[first.source])}>
                    {tr('quota.measuredAt', { time: stamp(first.observedAt) })}
                </small>
            )}
            {view.displayWindows.map(w => {
                const label = view.displayWindows.some(row => row.id.startsWith('seven_day_'))
                    ? windowName(w, island.provider)
                    : localText(language(), w, 'label');
                return (
                    <div className="quota-line quota-window" key={w.id}>
                        <div className="quota-heading">
                            <b>{label}</b>
                            <span>{tr('meter.left', { value: pct(w.remainingPct) })}</span>
                        </div>
                        <progress
                            max={100}
                            value={w.remainingPct}
                            aria-label={label + ' · ' + tr('delivery.remaining')}
                        />
                        {(!sameReading || w.resetsAt) && (
                            <small className="quota-times">
                                {!sameReading && <ReadingTime at={w.observedAt} source={w.source} />}
                                {w.resetsAt && (
                                    <span>{tr('limit.resetsValue1', { value1: stamp(w.resetsAt) })}</span>
                                )}
                            </small>
                        )}
                        {w.limitUsd != null && (
                            <small>{tr('meter.limit', { value: 'USD ' + w.limitUsd })}</small>
                        )}
                        {w.usedUsd != null && (
                            <small>{tr('meter.used', { value: 'USD ' + w.usedUsd })}</small>
                        )}
                        {w.remainingUsd != null && (
                            <small>{tr('meter.left', { value: 'USD ' + w.remainingUsd })}</small>
                        )}
                    </div>
                );
            })}
            {cap.state === 'available' && (
                <div className="quota-line" data-testid="individual-limit">
                    <b>
                        {tr('meter.personal')}
                        {cap.limit != null && tr('punct.colon') + cap.limit}
                    </b>
                    {cap.used != null && <small>{tr('meter.used', { value: cap.used })}</small>}
                    {cap.remainingPercent != null && (
                        <small>{tr('meter.left', { value: pct(cap.remainingPercent) })}</small>
                    )}
                    {cap.resetsAt && (
                        <small>{tr('limit.resetsValue1', { value1: stamp(cap.resetsAt) })}</small>
                    )}
                    {cap.observedAt && <small>{reading(cap.observedAt, cap.source)}</small>}
                </div>
            )}
            <AccountCredit account={account} />
            {resetCredits.count != null && (
                <div className="quota-line">
                    {countText('count.freeResets', resetCredits.count)}
                    <small>{reading(resetCredits.observedAt, resetCredits.source)}</small>
                </div>
            )}
            {check && observed(check.at) && check.at !== row.at && (
                <small>
                    {tr('r5Meter.query')} · {stamp(check.at)}
                </small>
            )}
            {problem ? (
                <small role="status">{problem}</small>
            ) : row.at == null && cap.state !== 'available' && resetCredits.count == null ? (
                <small>
                    {tr(view.state === 'exhausted' ? 'relay.quotaExhausted' : 'delivery.noReading')}
                </small>
            ) : null}
        </>
    );
}
export function UsagePage({
    s,
    target,
    login,
    configure,
}: {
    s: Snapshot;
    target?: { island: Island; model: string };
    configure?: ConfigureIsland;
    login?: LoginAction;
}) {
    const tr = useT();
    const available = s.settings.islands.filter(canRefresh);
    const readings = available.map(i =>
        target?.island.id === i.id ? currentReading(s, target.island, target.model) : currentReading(s, i),
    );
    useQuotaFocus(Math.min(...readings.map(row => row.expires)));
    const [days, D] = useState(7),
        [group, G] = useState<'island' | 'project' | 'model' | 'task' | 'day'>('island');
    const { control, failed } = useQuotaRefresh();
    const rows = history(s),
        b = book(rows, days, group),
        name = (id: string) =>
            [...s.settings.islands, ...s.state.projects].find(i => i.id === id)?.name ??
            s.state.tasks.find(t => t.id === id)?.title ??
            id;
    return (
        <section className="taskpage quota-page">
            <div className="taskhead">
                <h1>{tr('delivery.remaining')}</h1>
                {available.length > 1 && control(available)}
            </div>
            <div className="quota-cards">
                {readings.map(row => {
                    const { island: i, view } = row;
                    return (
                        <article className="panel" key={i.id}>
                            <div className="quota-heading">
                                <h2 title={i.name}>{i.name}</h2>
                                {view.canRefresh && control([i])}
                            </div>
                            <details className="quota-sources">
                                <summary
                                    aria-label={
                                        i.name + ' · ' + readingLabel(row) + ' · ' + tr('quota.moreDetails')
                                    }
                                >
                                    <span className="quota-meter">
                                        <ReadingValue row={row} />
                                    </span>
                                </summary>
                                <div data-testid="quota-details">
                                    {isAgy(i) &&
                                        s.acp?.[i.id]?.tier &&
                                        !s.acp[i.id].cached &&
                                        !row.q?.plan && (
                                            <small>
                                                {tr('quota.plan')}
                                                {s.acp[i.id].tier}
                                            </small>
                                        )}
                                    <AccountDetails row={row} failed={failed.includes(i.id)} />
                                    {login && view.needsLogin && s.loginBlocked?.includes(i.id) && (
                                        <button onClick={() => login(i.id)}>{tr('delivery.login')}</button>
                                    )}
                                    {(supportsTimedResume(i) || isAgy(i)) && (
                                        <details className="quota-schedule">
                                            <summary>{tr('limit.timers')}</summary>
                                            <QuotaTimers s={s} island={i} />
                                        </details>
                                    )}
                                </div>
                            </details>
                        </article>
                    );
                })}
            </div>
            <OtherIslands s={s} configure={configure} />
            <SessionCosts s={s} />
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
                {!b.total.n ? (
                    <p className="muted" role="status">
                        {tr('ledger.empty')}
                    </p>
                ) : (
                    <div
                        className="scrollbook"
                        tabIndex={0}
                        role="region"
                        aria-label={tr('ledger.usageLedger')}
                    >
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
                                        tr('ledger.costReportedTurns'),
                                        tr('relay.notReported'),
                                    ].map(x => (
                                        <th key={x}>{x}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {[...b.groups, { ...b.total, key: 'total', label: tr('ledger.total') }].map(
                                    g => (
                                        <tr key={g.key}>
                                            <th>{name(g.label)}</th>
                                            {[
                                                g.n,
                                                ...keys.map(k =>
                                                    g.counts[k]?.toLocaleString(locale(activeLang())),
                                                ),
                                                tokenSum(g.counts)?.toLocaleString(locale(activeLang())),
                                                g.cli == null ? undefined : usdAmount(g.cli, true),
                                                g.reported,
                                                g.missing,
                                            ].map((v, i) => (
                                                <td key={i}>{v ?? '—'}</td>
                                            ))}
                                        </tr>
                                    ),
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </section>
    );
}
