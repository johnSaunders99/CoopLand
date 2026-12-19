import { Hint } from './status-badge';
import React, { useEffect, useState } from 'react';
import { effortLabel, tr } from '../shared/i18n';
import { date } from '../shared/i18n/format';
import { effortChoices, isAgy, modelEntry, modelEfforts } from '../shared/agents';
import { listedModelsOnly } from '../shared/cli-versions';
import type { Snapshot, Island } from '../shared/types';
type Model = Snapshot['models'][string][number];
const displayName = (m: Model) => m.name || m.model;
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
export function ModelFields({
    s,
    island,
    model,
    effort,
    onChange,
    disabled,
    settings = false,
    labels = settings,
    probe = true,
}: {
    s: Snapshot;
    island: Island;
    model: string;
    effort: string;
    onChange: (model: string, effort: string) => void;
    disabled?: boolean;
    settings?: boolean;
    labels?: boolean;
    probe?: boolean;
}) {
    const [manual, M] = useState(false),
        [reset, R] = useState(false),
        list = settings && !probe ? [] : (s.models?.[island.id] ?? []),
        state = s.modelStatus?.[island.id];
    const refresh = (force: boolean) => {
        if (probe) void window.coop.refreshModels(island.id, force).catch(() => {});
    };
    useEffect(() => {
        M(false);
        R(false);
        refresh(false);
    }, [island.id, probe]);
    const target = settings ? { ...island, model: '' } : island,
        row = modelEntry(target, list),
        defaults = modelEfforts(target, row),
        level = [!settings && island.effort, row?.defaultEffort].find(e => e && defaults.includes(e)),
        known = [row?.name || row?.model || target.model, level && effortLabel(level)]
            .filter(Boolean)
            .join(' · ');
    const levels = (id: string) => effortChoices(target, list, id),
        offered = levels(model),
        stale = !!effort && !offered.includes(effort);
    const choose = (id: string) => {
        const clear = !!effort && !levels(id).includes(effort);
        R(clear);
        onChange(id, clear ? '' : effort);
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
    const repeated = duplicateNames(list),
        visible = list.filter(m => !m.default || !repeated.has(displayName(m))),
        ambiguous = duplicateNames(visible);
    // 24c: a model the island's own list leaves out. On 2026-12-09 an older Codex ran such a model on fallback metadata
    // at about three times the first-request tokens. Reading the list costs no tokens.
    const chosen = model || (settings ? '' : island.model || ''),
        missing =
            listedModelsOnly(island) &&
            list.length &&
            chosen &&
            !state?.loading &&
            !list.some(m => m.model === chosen)
                ? chosen
                : '';
    const label = (m: Model) =>
        ambiguous.has(displayName(m))
            ? tr('relay.value1Value2', { value1: displayName(m), value2: m.model })
            : displayName(m);
    return (
        <>
            <div className="model-field">
                {labels && <span>{name}</span>}
                <select
                    data-testid="model-picker"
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
                            choose(e.target.value);
                        }
                    }}
                >
                    <option value="">
                        {known ? tr('collab.knownDefault', { value: known }) : tr('collab.default')}
                    </option>
                    {[...new Set(visible.map(group))].map(g => {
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
                                label={
                                    ms[0].groupName || (g === '3p' ? 'Claude' : g === 'gemini' ? 'Gemini' : g)
                                }
                            >
                                {opts}
                            </optgroup>
                        ) : (
                            <React.Fragment key="ungrouped">{opts}</React.Fragment>
                        );
                    })}
                    {model && !visible.some(m => m.model === model) && (
                        <option value={model} title={model}>
                            {model}
                        </option>
                    )}
                    <option value={other}>{tr('models.other')}</option>
                </select>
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
                    {state?.at && (
                        <small>
                            {tr('models.fetched', {
                                time: date(s.settings.language, state.at, {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                }),
                            })}
                        </small>
                    )}
                    {state?.failed && <small role="status">{tr('models.failed')}</small>}
                    {probe && (
                        <button
                            type="button"
                            disabled={state?.loading || (island.provider === 'acp' && !isAgy(island))}
                            title={tr(
                                island.provider === 'acp' && !isAgy(island)
                                    ? 'chat.lastKnownList'
                                    : 'models.refresh',
                            )}
                            aria-label={tr('models.refresh')}
                            onClick={() => refresh(true)}
                        >
                            ↻
                        </button>
                    )}
                </div>
            </div>
            <div className="model-field">
                {labels && <span>{tr(settings ? 'chat.defaultEffort' : 'stats.effort')}</span>}
                <select
                    aria-label={settings ? tr('chat.defaultEffort') : 'effort'}
                    disabled={disabled}
                    value={effort}
                    onChange={e => {
                        R(false);
                        onChange(model, e.target.value);
                    }}
                >
                    <option value="">{tr('chat.defaultEffort')}</option>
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
                {stale && !disabled && (
                    <small role="status">{tr('relay.selectedModelDoesNotSupportThisEffort')}</small>
                )}
                {reset && <small role="status">{tr('models.reset')}</small>}
            </div>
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
    disabled,
    onChange,
    settings = false,
}: {
    value: string;
    modes?: { value: string; name: string }[];
    disabled?: boolean;
    onChange: (v: string) => void;
    settings?: boolean;
}) {
    const labels: Record<string, string> = {
        default: tr('chat.defaultAgyPermissions'),
        'accept-edits': tr('chat.autoAcceptEdits'),
        plan: tr('chat.planFirst'),
    };
    return (
        <select
            aria-label={tr(settings ? 'models.defaultMode' : 'chat.mode')}
            value={value}
            disabled={disabled}
            onChange={e => onChange(e.target.value)}
        >
            <option value="">{tr('chat.useDefaultMode')}</option>
            {(modes?.length ? modes : Object.keys(labels).map(value => ({ value, name: value })))
                .filter(m => m.value !== 'turbo')
                .map(m => (
                    <option value={m.value} key={m.value}>
                        {labels[m.value] || m.name}
                    </option>
                ))}
            <option value="turbo">{tr('models.turboOption')}</option>
        </select>
    );
}
