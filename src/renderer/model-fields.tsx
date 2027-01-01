import { Tip } from './tip';
import { Icon, Hint } from './status-badge';
import React, { useEffect, useRef, useState } from 'react';
import { effortLabel, tr } from '../shared/i18n';
import { date } from '../shared/i18n/format';
import {
    capabilityAgent,
    catalogStatus,
    effectiveEffort,
    isEndpoint,
    isAgy,
    modelEntry,
    scopedAcp,
    snapshotCapabilities,
    verifiedCapabilities,
} from '../shared/agents';
import { listedModelsOnly } from '../shared/cli-versions';
import { workerModelMissing } from '../shared/collab';
import { openCodeAlternatives } from '../shared/opencode-effort';
import { claudeName, modelLabel } from '../shared/model-name';
import type { CapabilityState, Snapshot, Island } from '../shared/types';
type Model = Snapshot['models'][string][number];
const displayName = (m: Model) => m.name || m.model;
// The selectable value is always the original CLI token. Empty means
// inherit the island setting (or the CLI default when there is no setting).
export function claudeChoice(i: Island, rows: Model[], value: string, verified = true) {
    const id = value || i.model;
    const row = verified ? modelEntry(i, rows, value) : undefined;
    if (!id || id === 'default') {
        const detail =
            row && (row.model !== 'default' || /\d/.test(row.name || ''))
                ? claudeName(row.model, row.name, row.resolvedModel)
                : '';
        return [tr('r61Cap.cli'), detail].filter(Boolean).join(' · ');
    }
    const name = claudeName(id, row?.name, row?.resolvedModel);
    const fixed = /^claude-[\w.-]*\d/i.test(id);
    const alias =
        !fixed &&
        (/^(?:opus|sonnet|haiku|fable|opusplan)(?:\[[\w-]+\])?$/i.test(id) ||
            (row?.resolvedModel && row.resolvedModel !== id));
    const kind = alias ? tr('r61Cap.alias') : fixed ? tr('r61Cap.fixed') : '';
    return [name !== id && name, [kind, id].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}
function duplicateNames(rows: Model[]) {
    const seen = new Set<string>(),
        duplicates = new Set<string>();
    for (const row of rows) {
        const name = displayName(row);
        if (seen.has(name)) duplicates.add(name);
        seen.add(name);
    }
    return duplicates;
}
const other = ':other-model:';
export const evidenceLabel = (state: CapabilityState = 'unknown') => tr('evidence.' + state);

// A picker refresh and a fast click on Send must await the same read. Never let
// a late completion remove the replacement request for another model.
const routeReads = new Map<string, { model: string; done: Promise<boolean> }>();
export function refreshAcpChoice(island: string, model: string, thread?: string) {
    const key = thread ? 'thread:' + thread : 'island:' + island;
    const prior = routeReads.get(key);
    if (prior?.model === model) return prior.done;
    const api = window.coop;
    const request = thread
        ? api.refreshThreadModels(thread, model)
        : (api.refreshRouteModels?.(island, model) ?? api.refreshModels(island, true)).then(() => true);
    const done = request.finally(() => {
        if (routeReads.get(key)?.done === done) routeReads.delete(key);
    });
    routeReads.set(key, { model, done });
    return done;
}

// Keep the configured value separate from verified choices. In particular, an old ACP
// cache may contain the same effort list copied onto every route.
function modelSelection(s: Snapshot, island: Island, model: string, settings = false, verifiedOnly = false) {
    const target = settings ? { ...island, model: '' } : island;
    const catalog = s.models?.[island.id] ?? [];
    const list = catalog.filter(m => !m.agentId || m.agentId === capabilityAgent(island));
    const source = list.length === catalog.length && s.models ? s : { ...s, models: { [island.id]: list } };
    const read = (id: string) =>
        (verifiedOnly ? verifiedCapabilities : snapshotCapabilities)(source, target, id);
    const selection = read(model);
    const inherited = settings
        ? ''
        : !model || model === target.model
          ? target.effort
          : effectiveEffort(target, list, model, '');
    const changeModel = (id: string, effort: string) =>
        id === model || !effort || read(id).efforts.includes(effort) ? effort : '';
    return { ...selection, target, list, read, inherited, changeModel };
}

export function CapabilityDetails({ s, island, model }: { s: Snapshot; island: Island; model: string }) {
    const {
        capabilities,
        efforts,
        defaultEffort,
        model: route,
        list,
    } = modelSelection(s, island, model, true);
    const info = capabilities.effort;
    return (
        <details data-testid="model-capabilities">
            <summary>{tr('models.capabilities')}</summary>
            <div className="quota-line">
                <small>
                    {tr('chat.model')}
                    {tr('punct.colon')}
                    {route ? modelLabel(route, list) + ' · ' : ''}
                    {evidenceLabel(capabilities.model?.state)}
                </small>
                <small>
                    {tr('stats.effort')}
                    {tr('punct.colon')}
                    {!!efforts.length && info?.state !== 'available' && tr('r6Cap.pending') + ' · '}
                    {efforts.length
                        ? efforts.map(e => effortLabel(e)).join(' · ')
                        : evidenceLabel(info?.state)}
                    {defaultEffort &&
                        ' · ' + tr('chat.defaultEffort') + tr('punct.colon') + effortLabel(defaultEffort)}
                </small>
                {info?.at && info.at > 0 && info.at <= Date.now() ? (
                    <small>{tr('models.fetched', { time: tr('format.date', { value: info.at }) })}</small>
                ) : null}
                <small>
                    {tr('models.images')}
                    {tr('punct.colon')}
                    {evidenceLabel(capabilities.images?.state)}
                </small>
                {island.provider === 'acp' && (
                    <>
                        <small>
                            {tr('models.resume')}
                            {tr('punct.colon')}
                            {evidenceLabel(capabilities.resume?.state)}
                        </small>
                        <small>
                            MCP (HTTP){tr('punct.colon')}
                            {evidenceLabel(capabilities.mcp?.state)}
                        </small>
                    </>
                )}
            </div>
        </details>
    );
}
export function ModelFields({
    s,
    island,
    model,
    effort,
    onChange,
    onWorkerModel,
    disabled,
    settings = false,
    labels = settings,
    probe = true,
    autoRead = settings,
    liveThread,
    pendingRoute = false,
    verifiedOnly = false,
    keepEffort = settings,
}: {
    s: Snapshot;
    island: Island;
    model: string;
    effort: string;
    onChange: (model: string, effort: string) => void;
    onWorkerModel?: (id?: string) => void;
    disabled?: boolean;
    settings?: boolean;
    labels?: boolean;
    probe?: boolean;
    autoRead?: boolean;
    liveThread?: string;
    pendingRoute?: boolean;
    verifiedOnly?: boolean;
    keepEffort?: boolean;
}) {
    // Only undo an automatic reset on a round trip, never an explicit user change.
    const previous = useRef<{ model: string; effort: string }>();
    const [manual, M] = useState(false),
        [reset, R] = useState(false),
        [readError, setReadError] = useState(false),
        detached = settings && (!probe || pendingRoute),
        source = detached ? { ...s, models: {}, acp: {}, modelStatus: {} } : s,
        state = source.modelStatus?.[island.id],
        sessionProbe = island.provider === 'acp' && !isAgy(island);
    const probeSelection = scopedAcp(island);
    const refreshLabel = tr(probeSelection || liveThread ? 'r7.refresh' : 'models.refresh');
    const refreshId = useRef(0);
    const demanded = useRef<string>();
    const [reading, setReading] = useState(false);
    const [issue, setIssue] = useState('');
    const [showLevelsOnly, setShowLevelsOnly] = useState(false);
    const picker = useRef<HTMLSelectElement>(null);
    const current = modelEntry(
        settings ? { ...island, model: '' } : island,
        source.models?.[island.id],
        model,
    );
    const selected = probeSelection ? model || (!settings && island.model) || current?.model : undefined;
    // A second selection must be able to supersede the first in-flight query.
    const pending = reading || (!!state?.loading && (!probeSelection || selected === state.loadingModel));
    const blocked = pending || pendingRoute || (!!liveThread && disabled);
    useEffect(() => {
        setIssue('');
        setReading(false);
        setShowLevelsOnly(false);
        setReadError(false);
        return () => {
            refreshId.current++;
        };
    }, [liveThread, model, island.id, island.preset, island.model, probe, pendingRoute]);
    const refresh = (force: boolean) => {
        if (force) demanded.current = undefined;
        if (liveThread) {
            if (!force || disabled || reading) return;
            if (!current) return setIssue('r61Cap.noRoute');
            const request = ++refreshId.current;
            setReading(true);
            setIssue('');
            void refreshAcpChoice(island.id, current.model, liveThread)
                .then(ok => {
                    if (!ok && request === refreshId.current) setIssue('r61Cap.noRoute');
                })
                .catch(() => {
                    if (request === refreshId.current) setIssue('models.failed');
                })
                .finally(() => {
                    if (request === refreshId.current) setReading(false);
                });
            return;
        }
        if (!probe || blocked || (sessionProbe && !force)) return;
        setReadError(false);
        const request = ++refreshId.current;
        if (force) setReading(true);
        const refresh =
            force && selected
                ? refreshAcpChoice(island.id, selected)
                : window.coop.refreshModels(island.id, force);
        void refresh
            .catch(() => {
                if (request === refreshId.current) setReadError(true);
            })
            .finally(() => {
                if (request === refreshId.current) setReading(false);
            });
    };
    useEffect(() => {
        previous.current = undefined;
        M(false);
        R(false);
        setReadError(false);
        refresh(false);
    }, [island.id, island.provider, island.preset, probe, pendingRoute]);
    const failed = readError || state?.failed;
    const selection = modelSelection(
        readError ? { ...source, modelStatus: { [island.id]: { failed: true } } } : source,
        island,
        model,
        settings,
        verifiedOnly,
    );
    const { list, target, capabilities, inherited } = selection;
    const historical = autoRead && !verifiedOnly && selection.lastKnownEfforts.length > 0;
    const offered = historical ? selection.lastKnownEfforts : selection.efforts;
    const nativeClaude = island.provider === 'claude' && !isEndpoint(island);
    const describe = (id: string) =>
        claudeChoice(target, list, id, selection.read(id).capabilities.model?.state === 'available');
    const row = modelEntry(target, list),
        defaults = selection.read(''),
        level = [!settings && island.effort, defaults.defaultEffort].find(
            e => e && defaults.efforts.includes(e),
        ),
        known = [
            nativeClaude ? describe('') : row?.name || row?.model || target.model,
            level && effortLabel(level),
        ]
            .filter(Boolean)
            .join(' · ');
    const stale = !!effort && !offered.includes(effort);
    const effortState = capabilities.effort?.state ?? 'unknown';
    const fixed =
        autoRead &&
        island.preset === 'opencode' &&
        effortState === 'unsupported' &&
        !effort &&
        !offered.length;
    const fromDirectory = current?.acpCatalog || current?.capabilities?.effort?.source === 'grok-models';
    // Only a deliberate, settled selection may need a scratch session. Mount,
    // focus, typing custom IDs and scrolling through options do not launch one.
    useEffect(() => {
        if (!selected || demanded.current !== selected || blocked || disabled || !current) return;
        if (effortState === 'available' || effortState === 'unsupported' || capabilities.effort?.reason) {
            demanded.current = undefined;
            return;
        }
        const timer = setTimeout(() => {
            if (demanded.current === selected) refresh(true);
        }, 350);
        return () => clearTimeout(timer);
    }, [
        selected,
        liveThread,
        island.id,
        blocked,
        disabled,
        effortState,
        current?.model,
        capabilities.effort?.reason,
    ]);
    const fallback = inherited || selection.defaultEffort;
    const defaultLabel =
        !inherited && offered.includes('default')
            ? tr('r61Cap.cli')
            : fallback && offered.includes(fallback)
              ? tr('chat.defaultEffort') + tr('punct.colon') + effortLabel(fallback)
              : tr('chat.defaultEffort');
    const choose = (id: string) => {
        const restore =
            id !== model && !effort && previous.current?.model === id ? previous.current.effort : '';
        const next = keepEffort ? effort : selection.changeModel(id, effort || restore);
        if (effort && !next) previous.current = { model, effort };
        else if (next) previous.current = undefined;
        R(!!effort && !next);
        onChange(id, next);
    };
    const name = tr(settings ? 'chat.defaultModel' : 'chat.model'),
        group = (m: typeof row) =>
            m?.group ||
            (isAgy(island)
                ? /gemini/i.test(m?.model || '')
                    ? 'gemini'
                    : /claude|opus|sonnet|gpt/i.test(m?.model || '')
                      ? '3p'
                      : undefined
                : undefined);
    const alternatives =
        detached ||
        state?.loading ||
        offered.length ||
        catalogStatus(source, island.id)?.withdrawn ||
        (!autoRead && (failed || capabilities.model?.state === 'stale'))
            ? []
            : openCodeAlternatives(target, list, model, autoRead && !verifiedOnly);
    const filtered = showLevelsOnly && alternatives.length > 0;
    const repeated = duplicateNames(list),
        visible = nativeClaude
            ? list.filter(
                  m =>
                      !m.default ||
                      (m.model !== 'default' &&
                          !list.some(
                              other =>
                                  !other.default &&
                                  (other.model === m.model || other.resolvedModel === m.model),
                          )),
              )
            : filtered
              ? alternatives
              : sessionProbe
                ? list
                : list.filter(m => !m.default || !repeated.has(displayName(m))),
        ambiguous = duplicateNames(visible);
    // 24c: a model the island's own list leaves out. On 2026-12-09 an older Codex ran such a model on fallback metadata
    // at about three times the first-request tokens. Reading the list costs no tokens.
    const chosen = model || (settings ? '' : island.model || ''),
        missing =
            listedModelsOnly(island) &&
            list.length &&
            chosen &&
            !state?.loading &&
            !failed &&
            capabilities.model?.state !== 'stale' &&
            !list.some(m => m.model === chosen)
                ? chosen
                : '';
    const label = (m: Model) =>
        nativeClaude
            ? describe(m.model)
            : ambiguous.has(displayName(m))
              ? tr('relay.value1Value2', { value1: displayName(m), value2: m.model })
              : displayName(m);
    const catalogOptions = [...new Set(visible.map(group))].map(g => {
        const ms = visible.filter(m => group(m) === g),
            opts = ms.map(m => (
                <option
                    key={m.model}
                    value={m.model}
                    title={[m.model, m.description].filter(Boolean).join(' · ')}
                >
                    {label(m)}
                </option>
            ));
        return g ? (
            <optgroup
                key={g}
                label={ms[0].groupName || (g === '3p' ? 'Claude' : g === 'gemini' ? 'Gemini' : g)}
            >
                {opts}
            </optgroup>
        ) : (
            <React.Fragment key="ungrouped">{opts}</React.Fragment>
        );
    });
    const fetchedAt = (at: number) =>
        tr('models.fetched', {
            time: date(s.settings.language, at, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
            }),
        });
    const fetched = state?.at != null && state.at > 0 && state.at <= Date.now() && fetchedAt(state.at);
    return (
        <>
            <div className="model-field model-route" style={fixed ? { gridColumn: '1 / -1' } : undefined}>
                {labels && (
                    <span className="model-caption">
                        {name}
                        {settings && fetched && <small title={fetched}>{fetched}</small>}
                    </span>
                )}
                <div className="model-picker-row">
                    <select
                        ref={picker}
                        data-testid="model-picker"
                        title={model || known || name}
                        aria-label={name}
                        value={manual ? other : model}
                        disabled={disabled}
                        onFocus={() => refresh(false)}
                        onPointerDown={() => refresh(false)}
                        onChange={e => {
                            if (e.target.value === other) {
                                M(true);
                                R(false);
                            } else {
                                M(false);
                                if (autoRead && !verifiedOnly && probeSelection && (liveThread || probe))
                                    demanded.current = selection.read(e.target.value).model;
                                choose(e.target.value);
                            }
                        }}
                    >
                        <option value="">
                            {known
                                ? nativeClaude && !target.model
                                    ? known
                                    : tr('collab.knownDefault', { value: known })
                                : tr('collab.default')}
                        </option>
                        {catalogOptions}
                        {model && !visible.some(m => m.model === model) && (
                            <option value={model} title={model}>
                                {nativeClaude ? describe(model) : model}
                            </option>
                        )}
                        <option value={other}>{tr('models.other')}</option>
                    </select>
                    {(liveThread || probe) && (
                        <Tip
                            text={
                                pendingRoute
                                    ? tr('proxy.save')
                                    : [
                                          refreshLabel,
                                          liveThread
                                              ? tr('r61Cap.refresh')
                                              : sessionProbe && tr('models.probeAcp'),
                                          fetched,
                                      ]
                                          .filter(Boolean)
                                          .join('\n')
                            }
                        >
                            <button
                                className="model-refresh"
                                data-testid="model-refresh"
                                type="button"
                                disabled={blocked}
                                aria-busy={pending}
                                aria-label={refreshLabel}
                                onClick={() => refresh(true)}
                            >
                                <Icon name="refresh" />
                            </button>
                        </Tip>
                    )}
                </div>
                {!!alternatives.length && (
                    <button
                        type="button"
                        data-testid="effort-alternatives"
                        aria-pressed={filtered}
                        disabled={disabled || reading}
                        onClick={() => {
                            setShowLevelsOnly(!filtered);
                            if (!filtered) picker.current?.focus({ preventScroll: true });
                        }}
                    >
                        {filtered
                            ? tr('effortFix.all')
                            : tr('effortFix.withLevels', { count: alternatives.length })}
                    </button>
                )}
                {filtered && (
                    <small role="status" data-testid="effort-choices">
                        {tr('r7.choices', { model: label(alternatives[0]) })}
                    </small>
                )}
                {manual && (
                    <input
                        autoFocus
                        aria-label={tr('models.other')}
                        maxLength={150}
                        disabled={disabled}
                        value={model}
                        onChange={e => choose(e.target.value)}
                    />
                )}
                {missing && (
                    <Hint inline tone="soft" icon="caution" className="model-missing" role="status">
                        <span data-testid="model-missing">{tr('models.notListed', { model: missing })}</span>
                    </Hint>
                )}
                <div className="model-meta">
                    {issue && !pending && <small role="status">{tr(issue)}</small>}
                    {detached ? (
                        <small>{tr(pendingRoute ? 'proxy.save' : 'models.saveForAcp')}</small>
                    ) : pending ? (
                        <small role="status">{tr('checkpoint.loading')}</small>
                    ) : failed ? (
                        <small role="status">{tr('models.failed')}</small>
                    ) : !list.length ? (
                        <small role="status">{tr(state?.at ? 'models.empty' : 'ledger.notReadYet')}</small>
                    ) : (
                        !historical &&
                        capabilities.model?.state === 'stale' && (
                            <small role="status">{evidenceLabel('stale')}</small>
                        )
                    )}
                </div>
            </div>
            <div
                className="model-field model-effort"
                hidden={fixed}
                style={fixed ? { display: 'none' } : undefined}
            >
                {labels && <span>{tr(settings ? 'chat.defaultEffort' : 'stats.effort')}</span>}
                <select
                    aria-label={tr(settings ? 'chat.defaultEffort' : 'stats.effort')}
                    data-testid="effort-picker"
                    title={
                        historical
                            ? tr('effortFix.lastKnown')
                            : fromDirectory
                              ? tr('r61Cap.catalog')
                              : undefined
                    }
                    data-state={effortState}
                    disabled={disabled || reading || state?.loading || (!offered.length && !effort)}
                    value={effort}
                    onChange={e => {
                        const next = e.target.value;
                        if (next && !offered.includes(next)) return;
                        previous.current = undefined;
                        R(false);
                        onChange(model, next);
                    }}
                >
                    <option value="">{defaultLabel}</option>
                    {stale && (
                        <option value={effort} disabled>
                            {effortLabel(effort)}
                        </option>
                    )}
                    {offered.map(k => (
                        <option key={k} value={k}>
                            {effortLabel(k)}
                        </option>
                    ))}
                </select>
                {!detached && !state?.loading && !!offered.length && effortState !== 'available' && (
                    <small
                        role="status"
                        data-testid="effort-observation"
                        title={historical ? tr('effortFix.lastKnown') : undefined}
                    >
                        {historical && capabilities.effort?.at
                            ? fetchedAt(capabilities.effort.at)
                            : tr('r6Cap.pending')}
                    </small>
                )}
                {!detached && !state?.loading && !offered.length && (
                    <small role="status">
                        {tr('stats.effort')}
                        {tr('punct.colon')}
                        {effortState === 'unknown'
                            ? tr(
                                  capabilities.effort?.reason === 'unrecognized'
                                      ? 'r6Cap.unrecognized'
                                      : 'r6Cap.missing',
                              )
                            : effortState === 'unsupported' && island.provider === 'acp'
                              ? tr(
                                    capabilities.effort?.source === 'grok-models' ||
                                        (island.preset === 'opencode' &&
                                            /^v?2\./.test(source.acp?.[island.id]?.version ?? ''))
                                        ? 'effortFix.fixed'
                                        : 'r6Cap.empty',
                                )
                              : evidenceLabel(effortState)}
                    </small>
                )}
                {stale && (
                    <small role="status">
                        {tr(
                            offered.length || effortState === 'unsupported'
                                ? 'relay.selectedModelDoesNotSupportThisEffort'
                                : 'models.unverified',
                            { value: effortLabel(effort) },
                        )}
                    </small>
                )}
                {!effort && inherited && !offered.includes(inherited) && (
                    <small role="status">{tr('models.unverified', { value: effortLabel(inherited) })}</small>
                )}
                {reset && <small role="status">{tr('models.reset')}</small>}
                {settings && !detached && !readError && (
                    <CapabilityDetails s={s} island={island} model={model} />
                )}
            </div>
            {settings && onWorkerModel && (
                <>
                    <div className="model-field">
                        <span>{tr('models.workerModel')}</span>
                        <select
                            aria-label={tr('models.workerModel')}
                            data-testid="worker-model-picker"
                            value={island.workerModel ?? ''}
                            disabled={disabled || (!list.length && !island.workerModel)}
                            onChange={e => onWorkerModel(e.target.value || undefined)}
                        >
                            <option value="">{tr('models.workerInherit')}</option>
                            {catalogOptions}
                            {island.workerModel && !visible.some(m => m.model === island.workerModel) && (
                                <option value={island.workerModel} title={island.workerModel}>
                                    {nativeClaude
                                        ? describe(island.workerModel)
                                        : modelLabel(island.workerModel, list)}
                                </option>
                            )}
                        </select>
                        {!failed &&
                            !state?.loading &&
                            capabilities.model?.state !== 'stale' &&
                            workerModelMissing(island, list) && (
                                <small role="status">
                                    {tr('group.modelUnavailable', { name: island.name })}
                                </small>
                            )}
                    </div>
                    <small>{tr(island.preset === 'dsh' ? 'models.workerDsh' : 'models.workerHint')}</small>
                </>
            )}
        </>
    );
}
export function PermissionOptions() {
    return (
        <>
            <option value="ask">{tr('chat.askEachTime')}</option>
            <option value="read">{tr('chat.readOnly')}</option>
            <option value="full">{tr('chat.fullAccess')}</option>
        </>
    );
}
// DeepSeek Harness has no ACP modes, so its only choices are asking for each request or Turbo, where CoopLand
// answers its permission requests for you.
export function TurboField({
    value,
    onChange,
    disabled,
    settings,
}: {
    value: '' | 'turbo';
    onChange: (value: '' | 'turbo') => void;
    disabled?: boolean;
    settings?: boolean;
}) {
    return (
        <select
            className="access-field"
            aria-label={tr(settings ? 'models.defaultMode' : 'chat.permissions')}
            data-testid={settings ? undefined : 'permission'}
            value={value}
            disabled={disabled}
            onChange={e => onChange(e.target.value === 'turbo' ? 'turbo' : '')}
        >
            <option value="">{tr('chat.askEachTime')}</option>
            <option value="turbo">{tr('models.turboOption')}</option>
        </select>
    );
}
export function ModeField({
    value,
    modes,
    agy,
    disabled,
    onChange,
    settings = false,
}: {
    value: string;
    modes?: { value: string; name: string }[];
    agy: boolean;
    disabled?: boolean;
    onChange: (v: string) => void;
    settings?: boolean;
}) {
    const labels: Record<string, string> = {
        default: tr('chat.defaultAgyPermissions'),
        'accept-edits': tr('chat.autoAcceptEdits'),
        plan: tr('chat.planFirst'),
    };
    const offered =
        modes?.length || !agy ? (modes ?? []) : Object.keys(labels).map(value => ({ value, name: value }));
    return (
        <select
            className="access-field"
            aria-label={tr(settings ? 'models.defaultMode' : 'chat.mode')}
            value={value}
            disabled={disabled}
            onChange={e => onChange(e.target.value)}
        >
            <option value="">{tr('chat.useDefaultMode')}</option>
            {value && value !== 'turbo' && !offered.some(m => m.value === value) && (
                <option value={value} disabled>
                    {value}
                </option>
            )}
            {offered
                .filter(m => m.value !== 'turbo')
                .map(m => (
                    <option value={m.value} key={m.value}>
                        {agy && Object.hasOwn(labels, m.value) ? labels[m.value] : m.name}
                    </option>
                ))}
            <option value="turbo">{tr('models.turboOption')}</option>
        </select>
    );
}
