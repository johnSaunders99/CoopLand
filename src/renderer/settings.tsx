import { editResidents } from '../shared/residents';
import { ModelFields, ModeField, PermissionOptions, TurboField } from './model-fields';
import { IconField, IslandIcon } from './island-icon';
import { Hint, Icon } from './status-badge';
import { CliVersion } from './cli-version';
import { CliProxy } from './cli-proxy';
import { sameProxy, validProxyMode } from '../shared/cli-proxy';
import { navigateChoices, CollaborationSettings } from './collaboration';
import { islandPurpose } from '../shared/collab';
import { agentName, islandPreset } from '../shared/modes';
import { agents, isAgy } from '../shared/agents';
import { AgentCatalog } from './agent-catalog';
import { isEndpoint, agentFor, nodeDocs } from '../shared/agents';
import { acpTargetForIsland } from '../shared/setup-guides';
import { AcpSetupGuide } from './setup-guides';
import { ShellNote } from './shell-note';
import { StartupDetails, type StartupTiming } from './startup';
import { ProjectExtras } from './project-extra';
import { Appearance, ArtCredits } from './islands/Appearance';
import { useT } from './language';
import { tr, resumeMessage, languages, languageNames, type Lang } from '../shared/i18n';
import { CheckpointSettings } from './checkpoints';
import { GroupChatSettings } from './group-chat';
import { StorageSettings } from './storage';
import { ProjectVerify } from './verify';
import { ledger } from '../shared/ledger';
import { Cap, ModelQuota } from './quota';
import { QuotaTimers } from './quota-timers';
import { supportsTimedResume } from '../shared/reset-once';
import { quotaDefaults, budgets } from '../shared/quota';
import React, { useState, useEffect, useRef } from 'react';
import {
    efforts,
    themes,
    textSizes,
    type Api,
    type Island,
    type Settings,
    type Theme,
    type TextSize,
} from '../shared/types';
// The command identifies an island's catalog, members and saved access sidecars.
const sameRoute = (a: Island, b: Island) =>
    a.exe === b.exe &&
    a.home === b.home &&
    a.provider === b.provider &&
    a.preset === b.preset &&
    JSON.stringify(a.args) === JSON.stringify(b.args);
// Everything a provider switch resets. Returning to the saved provider restores all of them.
const providerFields = [
    'provider',
    'preset',
    'exe',
    'home',
    'args',
    'proxyMode',
    'defaultMode',
    'defaultPermission',
    'workerMemory',
    'model',
    'effort',
] as const;
const settingTabs = [
    ['general', 'settings.tabGeneral'],
    ['islands', 'settings.tabIslands'],
    ['projects', 'settings.tabProjects'],
    ['quota', 'settings.tabQuota'],
    ['notify', 'settings.tabNotify'],
    ['group', 'group.settings'],
    ['data', 'settings.tabData'],
] as const;
export function SettingsPane({
    snapshot,
    startup,
    initial,
    islandId,
    api,
    done,
    dirty,
    tab: start,
    focusAccess = false,
}: {
    snapshot: import('../shared/types').Snapshot;
    startup?: StartupTiming;
    initial: Settings;
    islandId: string;
    tab?: 'projects';
    focusAccess?: boolean;
    api: Api;
    done: (saved?: boolean) => void;
    dirty?: React.MutableRefObject<boolean>;
}) {
    const tr = useT();
    const [s, set] = useState<Settings>(() => structuredClone(initial)),
        [id, choose] = useState(islandId),
        [note, msg] = useState(''),
        [providerNote, setProviderNote] = useState<{ id: string; text: string }>(),
        [highlightAccess, setHighlightAccess] = useState(focusAccess);
    const accessRef = useRef<HTMLDivElement>(null);
    const showAccess = React.useCallback(() => {
        setHighlightAccess(true);
        const box = accessRef.current;
        box?.scrollIntoView({ block: 'center' });
        box?.querySelector<HTMLElement>(
            '.access-segments [aria-checked=true], [data-custom=true] select',
        )?.focus();
    }, []);
    useEffect(() => {
        if (focusAccess) showAccess();
    }, [focusAccess, islandId, showAccess]);
    useEffect(() => {
        if (!highlightAccess) return;
        const timer = setTimeout(() => setHighlightAccess(false), 3000);
        return () => clearTimeout(timer);
    }, [highlightAccess]);
    // Immediate preferences are already persisted; only guard the explicit Save draft.
    const changed = React.useMemo(() => {
        const draft = ({ float, language, appearance, notify, ...rest }: Settings) =>
            JSON.stringify({ ...rest, notify: { ...notify, dnd: undefined, trayHintShown: undefined } });
        return draft(s) !== draft(initial);
    }, [s, initial]);
    React.useLayoutEffect(() => {
        if (dirty) dirty.current = changed;
        return () => {
            if (dirty) dirty.current = false;
        };
    }, [dirty, changed]);
    const [catalog, showCatalog] = useState(false);
    const i = s.islands.find(x => x.id === id)!;
    const [resolved, setResolved] = useState<{ id: string; path: string }>();
    const persisted = initial.islands.find(x => x.id === i.id),
        pendingRoute = !!persisted && !sameProxy(persisted, i),
        sameCommand =
            persisted &&
            persisted.exe === i.exe &&
            persisted.provider === i.provider &&
            persisted.preset === i.preset &&
            JSON.stringify(persisted.args) === JSON.stringify(i.args);
    useEffect(() => {
        let live = true;
        setResolved(undefined);
        if (sameCommand && !i.exe)
            api.islandExecutable(i.id).then(
                p => {
                    if (live) setResolved({ id: i.id, path: p });
                },
                () => {},
            );
        return () => {
            live = false;
        };
    }, [i.id, sameCommand, i.exe, api]);
    const fullPath = (i.exe || (sameCommand && resolved?.id === i.id ? resolved.path : '')).replace(
        /([\\/](?:Users|home)[\\/])[^\\/]+/gi,
        '$1…',
    );
    const bin = fullPath.split(/[\\/]/).pop() || agentFor(i.preset)?.bin || (isAgy(i) ? 'agy' : i.provider),
        args = i.provider === 'codex' ? ['app-server'] : i.args;
    const selected = agentFor(islandPreset(i)),
        stem = bin.toLowerCase().replace(/\.(exe|cmd|bat)$/, ''),
        agent = i.exe && selected?.bin !== stem ? agents.find(a => a.bin === stem) : selected,
        actual = agent ? agentName(agent, s.language) : bin;
    const family = agent?.id === 'dsh' ? 'deepseek' : agent?.id,
        named = ['DeepSeek', 'Claude', 'Codex', 'Antigravity'].find(
            n =>
                n.toLowerCase() !== family &&
                i.name.toLowerCase().includes(n.toLowerCase()) &&
                !(agent?.id === 'deepseek' && n === 'Claude'),
        );
    const [detected, setDetected] = useState<Record<string, string>>({});
    const [detectState, setDetectState] = useState<Record<string, { text?: string; error?: string }>>({});
    const [detecting, setDetecting] = useState(false);
    const [setupOpen, setSetupOpen] = useState(false);
    const [shortcut, link] = useState({ exists: false, valid: false });
    useEffect(() => {
        api.shortcut('status')
            .then(link)
            .catch(e => msg(String(e)));
    }, []);
    useEffect(
        () =>
            set(prev => ({
                ...prev,
                notify: {
                    ...prev.notify,
                    dnd: initial.notify.dnd,
                    trayHintShown: initial.notify.trayHintShown,
                },
            })),
        [initial.notify.dnd, initial.notify.trayHintShown],
    );
    const shortcutAction = (a: 'create' | 'remove' | 'test') =>
        api
            .shortcut(a)
            .then(v => {
                link(v);
                msg(
                    a === 'test'
                        ? s.notify.dnd
                            ? tr('settings.doNotDisturbIsOnNoTest')
                            : tr('settings.testNotificationRequested')
                        : tr('settings.shortcutStatusUpdated'),
                );
            })
            .catch(e => msg(String(e)));
    const remaining = snapshot.state.threads.filter(th => th.island === i.id).length;
    const removalReason = remaining
        ? tr('polish.islandCount', { n: remaining })
        : snapshot.state.tasks.some(
                task => task.coordinator?.island === i.id || task.assignments.some(a => a.island === i.id),
            )
          ? tr('thread.aTaskIsUsingThisIsland')
          : s.islands.length === 1
            ? tr('polish.lastIsland')
            : '';
    const [tab, setTab] = useState<(typeof settingTabs)[number][0]>(start ?? 'islands');
    const look = initial.appearance ?? { theme: 'light' as Theme, textSize: 14 as TextSize };
    const appearance = async (v: Partial<typeof look>) => {
        const next = { ...look, ...v };
        try {
            await api.settings({ ...initial, appearance: next });
            set(prev => ({ ...prev, appearance: next }));
            msg('');
        } catch (error) {
            msg(String(error));
        }
    };
    const acp = i.provider === 'acp';
    const setupTarget = acpTargetForIsland(i);
    const runDetect = async () => {
        if (i.proxyMode !== undefined && !validProxyMode(i.proxyMode)) {
            msg(tr('proxy.fixedInvalid'));
            return;
        }
        setDetecting(true);
        try {
            const v = await api.detect(i);
            msg(v);
            setDetectState(prev => ({ ...prev, [i.id]: { text: v } }));
            const version = v.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
            if (version) setDetected(prev => ({ ...prev, [i.id]: version }));
        } catch (e) {
            const text = String(e);
            msg(text);
            setDetectState(prev => ({ ...prev, [i.id]: { error: text } }));
        } finally {
            setDetecting(false);
        }
    };
    const elevated = acp ? i.defaultMode === 'turbo' : i.defaultPermission === 'full';
    const savedRoute = !!sameCommand && persisted?.home === i.home && !pendingRoute;
    const catalogRows = savedRoute ? (snapshot.models[i.id] ?? []) : [];
    const [cleared, noteReset] = useState(() => new Set<string>());
    const edit = (v: Partial<Island>) => {
        let next = { ...i, ...v };
        if (!sameRoute(next, i)) {
            if (persisted && sameRoute(next, persisted)) {
                // Going back to the saved command restores the members saved with it. Keep the saved
                // field order too, so an exact round trip is not reported as an unsaved change.
                next = {
                    ...persisted,
                    ...next,
                    workerModel: persisted.workerModel,
                    residents: persisted.residents,
                };
                if (next.workerModel === undefined) delete next.workerModel;
                if (next.residents === undefined) delete next.residents;
                noteReset(prev => new Set([...prev].filter(x => x !== i.id)));
            } else {
                if (i.residents?.length || i.workerModel) noteReset(prev => new Set(prev).add(i.id));
                delete next.workerModel;
                delete next.residents;
            }
        }
        set({ ...s, islands: s.islands.map(x => (x === i ? next : x)) });
    };
    return (
        <section className="settings">
            <small className="eyebrow">
                {tab !== 'islands' && tr('settings.eyebrow')}
                {import.meta.env.VITE_COOPLAND_BUILD && (
                    <span className="build-label">
                        {tab !== 'islands' && ' · '}
                        {import.meta.env.VITE_COOPLAND_BUILD}
                    </span>
                )}
            </small>
            <div
                className="settings-tabs"
                role="tablist"
                aria-label={tr('settings.eyebrow')}
                onKeyDown={navigateChoices}
            >
                {settingTabs.map(([k, label]) => (
                    <button
                        key={k}
                        role="tab"
                        aria-selected={tab === k}
                        tabIndex={tab === k ? 0 : -1}
                        data-testid={'settings-tab-' + k}
                        onClick={() => setTab(k)}
                    >
                        {tr(label)}
                    </button>
                ))}
            </div>
            <div key={tab} className="settings-page" role="tabpanel">
                {tab === 'general' && (
                    <>
                        <div className="fields general-fields">
                            <label>
                                {tr('settings.language')}
                                <select
                                    aria-label={tr('settings.language')}
                                    value={initial.language}
                                    onChange={async e => {
                                        const language = e.target.value as Lang;
                                        try {
                                            await api.settings({ ...initial, language });
                                            set(prev => ({ ...prev, language }));
                                            msg('');
                                        } catch (error) {
                                            msg(String(error));
                                        }
                                    }}
                                >
                                    {languages.map(l => (
                                        <option key={l} value={l}>
                                            {languageNames[l]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                {tr('settings.theme')}
                                <select
                                    data-testid="ui-theme"
                                    value={look.theme}
                                    onChange={e => appearance({ theme: e.target.value as Theme })}
                                >
                                    {themes.map(k => (
                                        <option key={k} value={k}>
                                            {tr('theme.' + k)}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                {tr('settings.textSize')}
                                <select
                                    data-testid="ui-text-size"
                                    value={look.textSize}
                                    onChange={e =>
                                        appearance({ textSize: Number(e.target.value) as TextSize })
                                    }
                                >
                                    {textSizes.map(n => (
                                        <option key={n} value={n}>
                                            {tr('textSize.' + n)}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="arch-global-scale">
                                {tr('arch.scale')}
                                <select
                                    data-testid="appearance-scale"
                                    value={s.islandView.scale}
                                    onChange={e =>
                                        set({
                                            ...s,
                                            islandView: { scale: Number(e.target.value) as 1 | 2 | 3 },
                                        })
                                    }
                                >
                                    {[1, 2, 3].map(n => (
                                        <option key={n} value={n}>
                                            {n}×
                                        </option>
                                    ))}
                                </select>
                                <small>{tr('settings.saveManual')}</small>
                            </label>
                        </div>
                        <p>{tr('settings.themeHint')}</p>
                        <ShellNote api={api} />
                        <StartupDetails timing={startup} />
                        <ArtCredits lang={s.language} />
                    </>
                )}
                {(tab === 'islands' || tab === 'quota') && (
                    <>
                        <h1 title={tr('settings.eachIslandKeepsItsOwnExecutableEnvironment')}>
                            {tr('settings.islandSettings')}
                        </h1>
                        <div className="tabs island-tabs">
                            {s.islands.map(x => (
                                <button
                                    key={x.id}
                                    aria-pressed={x === i}
                                    title={x.name}
                                    onClick={() => {
                                        choose(x.id);
                                        setProviderNote(undefined);
                                        setSetupOpen(false);
                                        msg('');
                                    }}
                                >
                                    <IslandIcon s={{ settings: s, models: snapshot.models }} island={x} />
                                    <span>{x.name}</span>
                                </button>
                            ))}
                            <button aria-expanded={catalog} onClick={() => showCatalog(!catalog)}>
                                <Icon name="plus" /> {tr('settings.addIsland')}
                            </button>
                        </div>
                    </>
                )}
                {tab === 'islands' && (
                    <>
                        <div className="form island-defaults">
                            <div
                                ref={accessRef}
                                className="island-access"
                                data-elevated={elevated}
                                data-highlight={highlightAccess || undefined}
                            >
                                <span id="default-access-label">
                                    {tr(
                                        i.provider === 'acp'
                                            ? 'models.defaultMode'
                                            : 'models.defaultPermission',
                                    )}
                                </span>
                                <div className="default-access-row" data-custom={acp && i.preset !== 'dsh'}>
                                    {!acp ? (
                                        <select
                                            data-testid="default-permission"
                                            aria-labelledby="default-access-label"
                                            value={i.defaultPermission ?? 'ask'}
                                            onChange={e => {
                                                setProviderNote(undefined);
                                                edit({
                                                    defaultPermission:
                                                        e.target.value === 'ask'
                                                            ? undefined
                                                            : (e.target.value as Island['defaultPermission']),
                                                });
                                            }}
                                        >
                                            <PermissionOptions />
                                        </select>
                                    ) : i.preset === 'dsh' ? (
                                        <TurboField
                                            settings
                                            value={i.defaultMode === 'turbo' ? 'turbo' : ''}
                                            onChange={value => {
                                                setProviderNote(undefined);
                                                edit({ defaultMode: value || undefined });
                                            }}
                                        />
                                    ) : (
                                        <ModeField
                                            settings
                                            agy={isAgy(i)}
                                            value={i.defaultMode || ''}
                                            modes={savedRoute ? snapshot.acp?.[i.id]?.modes : undefined}
                                            onChange={value => {
                                                setProviderNote(undefined);
                                                edit({ defaultMode: value || undefined });
                                            }}
                                        />
                                    )}
                                </div>
                                <div
                                    className="access-segments"
                                    role="radiogroup"
                                    onKeyDown={navigateChoices}
                                    aria-labelledby="default-access-label"
                                >
                                    {(acp
                                        ? (['', 'turbo'] as const)
                                        : (['ask', 'read', 'full'] as const)
                                    ).map(value => {
                                        const selected = acp
                                            ? (i.defaultMode ?? '') === value
                                            : (i.defaultPermission ?? 'ask') === value;
                                        const high = value === 'turbo' || value === 'full';
                                        const action = elevated ? value === (acp ? '' : 'ask') : high;
                                        const mode = tr(
                                            high
                                                ? acp
                                                    ? 'models.turbo'
                                                    : 'chat.fullAccess'
                                                : value === 'read'
                                                  ? 'chat.readOnly'
                                                  : acp && i.preset !== 'dsh'
                                                    ? 'chat.useDefaultMode'
                                                    : 'chat.askEachTime',
                                        );
                                        return (
                                            <button
                                                key={value}
                                                type="button"
                                                role="radio"
                                                aria-checked={selected}
                                                tabIndex={
                                                    selected || (acp && i.defaultMode && !elevated && !value)
                                                        ? 0
                                                        : -1
                                                }
                                                data-high={high}
                                                className={action ? 'access-shortcut' : undefined}
                                                onClick={() => {
                                                    setProviderNote(undefined);
                                                    if (value === 'turbo' || value === '')
                                                        edit({ defaultMode: value || undefined });
                                                    else
                                                        edit({
                                                            defaultPermission:
                                                                value === 'ask' ? undefined : value,
                                                        });
                                                }}
                                            >
                                                <Icon
                                                    name={
                                                        high
                                                            ? acp
                                                                ? 'bolt'
                                                                : 'unlock'
                                                            : value === 'read'
                                                              ? 'eye'
                                                              : 'ask'
                                                    }
                                                />
                                                {action ? tr('settings.switchAccess', { mode }) : mode}
                                            </button>
                                        );
                                    })}
                                </div>
                                {elevated ? (
                                    <Hint tone="soft" icon={i.provider === 'acp' ? 'bolt' : 'unlock'}>
                                        {tr('models.autoDefault')}
                                    </Hint>
                                ) : (
                                    <small>{tr('models.newChats')}</small>
                                )}
                                {providerNote?.id === i.id && (
                                    <Hint tone="soft" role="status" data-testid="provider-access-note">
                                        {providerNote.text}
                                    </Hint>
                                )}
                            </div>
                            <IconField
                                key={'icon-' + i.id}
                                s={{ settings: s, models: snapshot.models }}
                                island={i}
                                change={sidebarIcon =>
                                    set(prev => ({
                                        ...prev,
                                        islands: prev.islands.map(x =>
                                            x.id === i.id ? { ...x, sidebarIcon } : x,
                                        ),
                                    }))
                                }
                            />
                            <ModelFields
                                key={i.id}
                                settings
                                s={snapshot}
                                island={i}
                                model={i.model}
                                effort={i.effort}
                                probe={!!sameCommand && persisted?.home === i.home}
                                pendingRoute={pendingRoute}
                                onChange={(model, effort) =>
                                    edit(
                                        i.residents && i.model !== model
                                            ? {
                                                  ...editResidents(i, catalogRows, {
                                                      kind: 'default',
                                                      model,
                                                  }),
                                                  effort,
                                              }
                                            : { model, effort },
                                    )
                                }
                                onWorkerModel={workerModel =>
                                    edit(
                                        i.residents
                                            ? editResidents(i, catalogRows, {
                                                  kind: 'worker',
                                                  model: workerModel,
                                              })
                                            : { workerModel },
                                    )
                                }
                            />
                            {savedRoute && <ModelQuota s={snapshot} island={i} />}
                            <CliProxy
                                key={i.id + ':' + i.provider + ':' + (i.preset ?? '')}
                                island={i}
                                api={api}
                                change={proxyMode => {
                                    if (note === tr('proxy.fixedInvalid')) msg('');
                                    edit({ proxyMode });
                                }}
                            />
                        </div>
                        <div className="island-command" data-testid="island-command">
                            <small>{tr('dsh.runs')}</small>{' '}
                            <code title={fullPath || bin}>{[bin, ...args].join(' ')}</code> · {actual}
                            {named && <p role="note">{tr('dsh.mismatch', { named, actual })}</p>}
                        </div>
                        {catalog && (
                            <AgentCatalog
                                api={api}
                                close={() => showCatalog(false)}
                                add={v => {
                                    const x = { ...initial.islands[0], ...v };
                                    set(prev => ({ ...prev, islands: [...prev.islands, x] }));
                                    choose(x.id);
                                    showCatalog(false);
                                    msg('');
                                }}
                            />
                        )}
                        {isEndpoint(i) && (
                            <p>
                                {tr(agentFor(i.preset)!.account)} <code>{i.home}</code>{' '}
                                <button onClick={() => api.revealEndpoint(i.id).catch(e => msg(String(e)))}>
                                    {tr('agents.showFile')}
                                </button>{' '}
                                {agentFor(i.preset)?.keys && (
                                    <button
                                        onClick={() =>
                                            api
                                                .agentLink(agentFor(i.preset)!.keys!)
                                                .catch(e => msg(String(e)))
                                        }
                                    >
                                        {tr('agents.keys')} <span aria-hidden="true">↗</span>
                                    </button>
                                )}
                            </p>
                        )}
                        {i.provider === 'acp' && (
                            <div className="island-acp-summary">
                                <p>
                                    {i.preset === 'dsh'
                                        ? tr('dsh.account')
                                        : isAgy(i)
                                          ? tr('settings.runsOfficialAgyOverAcpUsingYour')
                                          : tr('settings.otherAcpIslandUnverified')}{' '}
                                    {isAgy(i) && tr('polish.agyHelp')}{' '}
                                    {agentFor(i.preset)?.loginCommand && (
                                        <code>{agentFor(i.preset)?.loginCommand}</code>
                                    )}{' '}
                                    {agyWarning(
                                        i,
                                        (savedRoute ? snapshot.acp?.[i.id]?.version : undefined) ||
                                            detected[i.id],
                                    )}
                                </p>
                                {setupTarget && (
                                    <button
                                        type="button"
                                        data-testid="island-setup-toggle"
                                        aria-expanded={setupOpen}
                                        onClick={() => setSetupOpen(v => !v)}
                                    >
                                        {tr(setupOpen ? 'setup.closeGuide' : 'setup.openGuide')}
                                    </button>
                                )}
                            </div>
                        )}
                        {setupTarget && setupOpen && (
                            <AcpSetupGuide
                                api={api}
                                redetecting={detecting}
                                onRedetect={() => {
                                    void runDetect();
                                }}
                                onVerifyHandshake={
                                    setupTarget === 'dsh'
                                        ? () => {
                                              if (!savedRoute) return;
                                              void api.refreshModels(i.id, true).catch(e => msg(String(e)));
                                          }
                                        : undefined
                                }
                                onClose={() => setSetupOpen(false)}
                                input={{
                                    target: setupTarget,
                                    platform: api?.platform || 'win32',
                                    detectedText: detectState[i.id]?.text,
                                    detectError: detectState[i.id]?.error,
                                    snapshot: savedRoute ? snapshot : undefined,
                                    island: i,
                                    saved: savedRoute,
                                    hasExistingIsland: true,
                                }}
                            />
                        )}
                        <div className="form">
                            <label>
                                {tr('settings.islandName')}
                                <input value={i.name} onChange={e => edit({ name: e.target.value })} />
                            </label>
                            <label>
                                {tr('ledger.provider')}
                                <select
                                    value={i.provider}
                                    onChange={e => {
                                        const nextProvider = e.target.value as Island['provider'];
                                        // Switching back to the saved provider is not a reset. Restore
                                        // its saved access, route and model instead of asking again.
                                        if (persisted?.provider === nextProvider) {
                                            setProviderNote(undefined);
                                            edit(
                                                Object.fromEntries(
                                                    providerFields.map(k => [k, persisted[k]]),
                                                ) as Partial<Island>,
                                            );
                                            return;
                                        }
                                        const prevAccess =
                                            i.provider === 'acp'
                                                ? i.defaultMode
                                                    ? i.defaultMode === 'turbo'
                                                        ? tr('models.turbo')
                                                        : i.defaultMode
                                                    : ''
                                                : i.defaultPermission && i.defaultPermission !== 'ask'
                                                  ? tr(
                                                        i.defaultPermission === 'full'
                                                            ? 'chat.fullAccess'
                                                            : 'chat.readOnly',
                                                    )
                                                  : '';
                                        const nextAccess = tr(
                                            nextProvider === 'acp'
                                                ? 'chat.useDefaultMode'
                                                : 'chat.askEachTime',
                                        );
                                        const notice = [
                                            prevAccess &&
                                                tr('settings.providerAccessReset', {
                                                    prev: prevAccess,
                                                    next: nextAccess,
                                                }),
                                            (i.model || i.effort) && tr('settings.routeReset'),
                                            persisted && tr('settings.restoreProvider'),
                                        ]
                                            .filter(Boolean)
                                            .join(' ');
                                        setProviderNote(notice ? { id: i.id, text: notice } : undefined);
                                        // Model and effort IDs belong to the previous provider's catalog.
                                        edit({
                                            preset: undefined,
                                            proxyMode: undefined,
                                            defaultMode: undefined,
                                            defaultPermission: undefined,
                                            workerMemory: undefined,
                                            provider: nextProvider,
                                            exe: '',
                                            home: '',
                                            args: nextProvider === 'acp' ? ['acp'] : [],
                                            model: '',
                                            effort: '',
                                        });
                                    }}
                                >
                                    <option value="codex">Codex</option>
                                    <option value="claude">Claude</option>
                                    <option value="acp">ACP</option>
                                </select>
                            </label>
                            <div className="wide">
                                <button type="button" data-testid="provider-access-link" onClick={showAccess}>
                                    {tr('chat.editIslandDefault')} ·{' '}
                                    {tr(acp ? 'models.defaultMode' : 'models.defaultPermission')}
                                </button>
                            </div>
                            {cleared.has(i.id) && !i.residents && !i.workerModel && (
                                <Hint role="status" data-testid="resident-reset-note">
                                    {tr('settings.clearsResidents')}
                                </Hint>
                            )}
                            <Appearance
                                key={i.id}
                                s={s}
                                i={i}
                                edit={edit}
                                models={{ ...snapshot.models, [i.id]: catalogRows }}
                            />
                            <label className="wide">
                                {tr('settings.executablePath')}
                                <input
                                    placeholder={tr('settings.leaveBlankToDetectAutomatically')}
                                    value={i.exe}
                                    onChange={e => edit({ exe: e.target.value })}
                                />
                            </label>
                            <button
                                disabled={detecting}
                                onClick={() => {
                                    void runDetect();
                                }}
                            >
                                {tr('settings.detectExecutableAndVersion')}
                            </button>
                            {savedRoute && <CliVersion s={snapshot} island={i} />}
                            {i.provider === 'acp' ? (
                                <label className="wide">
                                    {tr('settings.launchArgumentsOnePerLine')}
                                    <textarea
                                        value={i.args.join('\n')}
                                        onChange={e =>
                                            edit({ args: e.target.value ? e.target.value.split('\n') : [] })
                                        }
                                    />
                                </label>
                            ) : (
                                <label className="wide">
                                    {i.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}
                                    <input
                                        placeholder={tr('settings.leaveBlankToInheritTheEnvironment')}
                                        readOnly={isEndpoint(i)}
                                        value={i.home}
                                        onChange={e => edit({ home: e.target.value })}
                                    />
                                </label>
                            )}
                            {(i.provider === 'codex' || i.provider === 'claude') && (
                                <label
                                    className="wide check"
                                    title={tr(
                                        i.provider === 'codex'
                                            ? 'settings.workerMemoryHint'
                                            : 'settings.workerMemoryClaudeHint',
                                    )}
                                >
                                    <input
                                        type="checkbox"
                                        data-testid="worker-memory"
                                        checked={i.workerMemory !== false}
                                        onChange={e =>
                                            edit({ workerMemory: e.target.checked ? undefined : false })
                                        }
                                    />
                                    {tr(
                                        i.provider === 'codex'
                                            ? 'settings.workerMemory'
                                            : 'settings.workerMemoryClaude',
                                    )}
                                    <small>
                                        {tr(
                                            i.provider === 'codex'
                                                ? 'settings.workerMemoryHint'
                                                : 'settings.workerMemoryClaudeHint',
                                        )}
                                    </small>
                                </label>
                            )}
                            {i.provider === 'claude' && (
                                <label>
                                    {tr('settings.idleTimeoutMinutes')}
                                    <input
                                        type="number"
                                        min="1"
                                        max="1440"
                                        value={i.idleMinutes}
                                        onChange={e => edit({ idleMinutes: Number(e.target.value) })}
                                    />
                                </label>
                            )}
                            <label className="wide island-purpose">
                                {tr('collab.purpose')}
                                <textarea
                                    rows={3}
                                    maxLength={300}
                                    value={islandPurpose(i)}
                                    onChange={e => edit({ purpose: e.target.value })}
                                />
                            </label>
                        </div>
                        <CollaborationSettings s={s} set={set} />
                        <h2>{tr('settings.waitingAndStalls')}</h2>
                        <p>{tr('settings.islandQuiet', { island: i.name })}</p>
                        <div className="fields">
                            {efforts.map(k => (
                                <label key={k}>
                                    {k}
                                    <input
                                        type="number"
                                        min="1"
                                        max="240"
                                        value={i.quietMinutes[k]}
                                        onChange={e =>
                                            edit({
                                                quietMinutes: {
                                                    ...i.quietMinutes,
                                                    [k]: Number(e.target.value),
                                                },
                                            })
                                        }
                                    />
                                </label>
                            ))}
                            <label>
                                {tr('settings.repeatedToolFailures')}
                                <input
                                    type="number"
                                    min="2"
                                    max="20"
                                    value={s.loopRepeats}
                                    onChange={e => set({ ...s, loopRepeats: Number(e.target.value) })}
                                />
                            </label>
                        </div>
                        <div className="remove-island-row">
                            <small>{tr('polish.removeHint')}</small>
                            <button
                                data-testid="remove-island"
                                disabled={!!removalReason}
                                aria-describedby={removalReason ? 'island-lock' : undefined}
                                onClick={() => {
                                    const islands = s.islands.filter(x => x.id !== i.id);
                                    choose(islands[0].id);
                                    set({ ...s, islands });
                                    msg('');
                                }}
                            >
                                {tr('polish.removeIsland')}
                            </button>
                            {removalReason && <small id="island-lock">{removalReason}</small>}
                        </div>
                    </>
                )}
                {tab === 'projects' && (
                    <section className="projects-settings" data-testid="projects-settings">
                        <h1>{tr('verify.settingsTitle')}</h1>
                        <p>{tr('verify.settingsHint')}</p>
                        <ProjectVerify api={api} projects={snapshot.state.projects} />
                        <ProjectExtras api={api} projects={snapshot.state.projects} />
                    </section>
                )}
                {tab === 'quota' && (
                    <>
                        {persisted && (supportsTimedResume(persisted) || isAgy(persisted)) && (
                            <section
                                className="panel settings-group settings-immediate"
                                data-testid="settings-immediate-quota"
                            >
                                <div className="settings-group-head">
                                    <h2>
                                        <Icon name="clock" /> {tr('limit.timers')}
                                    </h2>
                                    <span className="save-mode immediate">
                                        {tr('settings.saveImmediate')}
                                    </span>
                                </div>
                                <QuotaTimers key={i.id} s={snapshot} island={persisted} api={api} />
                            </section>
                        )}
                        <section
                            className="panel settings-group settings-manual"
                            data-testid="settings-manual-quota"
                        >
                            <div className="settings-group-head">
                                <h2>{tr('settings.quotaAndBudgets')}</h2>
                                <span className="save-mode manual">{tr('settings.saveManual')}</span>
                            </div>
                            <div className="fields">
                                {efforts.map(k => (
                                    <Cap
                                        key={k}
                                        label={tr('settings.effortLimit', { effort: k })}
                                        value={i.turnBudget?.[k]}
                                        change={v =>
                                            edit({ turnBudget: { ...budgets(), ...i.turnBudget, [k]: v } })
                                        }
                                    />
                                ))}
                                <label>
                                    {tr('settings.whenOverLimit')}
                                    <select
                                        value={s.budgetAction}
                                        onChange={e =>
                                            set({
                                                ...s,
                                                budgetAction: e.target.value as Settings['budgetAction'],
                                            })
                                        }
                                    >
                                        <option value="stop">{tr('settings.stopTurn')}</option>
                                        <option value="warn">{tr('settings.warnOnly')}</option>
                                    </select>
                                </label>
                            </div>
                            {(['alerts', 'autoResume'] as const).map((k, j) => (
                                <label key={k} className="quota-pref">
                                    <input
                                        type="checkbox"
                                        checked={s.quota?.[k]}
                                        onChange={e =>
                                            set({
                                                ...s,
                                                quota: {
                                                    ...quotaDefaults,
                                                    ...s.quota,
                                                    [k]: e.target.checked,
                                                },
                                            })
                                        }
                                    />
                                    {[tr('settings.quotaAlerts'), tr('limit.resumeAutomaticallyAtReset')][j]}
                                </label>
                            ))}
                            <label>
                                {tr('settings.resumeMessage')}
                                <textarea
                                    maxLength={2000}
                                    value={resumeMessage(
                                        initial.language,
                                        s.quota?.resumeText ?? quotaDefaults.resumeText,
                                    )}
                                    onChange={e =>
                                        set({
                                            ...s,
                                            quota: {
                                                ...quotaDefaults,
                                                ...s.quota,
                                                resumeText: e.target.value,
                                            },
                                        })
                                    }
                                />
                            </label>
                        </section>
                    </>
                )}
                {tab === 'notify' && (
                    <>
                        <section
                            className="panel settings-group settings-immediate float-settings"
                            data-testid="float-settings"
                        >
                            <div className="settings-group-head">
                                <h2>{tr('float.title')}</h2>
                                <span className="save-mode immediate">{tr('settings.saveImmediate')}</span>
                            </div>
                            <label>
                                <input
                                    type="checkbox"
                                    data-testid="float-enabled"
                                    checked={initial.float.enabled}
                                    onChange={e =>
                                        api
                                            .settings({
                                                ...initial,
                                                float: { ...initial.float, enabled: e.target.checked },
                                            })
                                            .catch(e => msg(String(e)))
                                    }
                                />
                                {tr('float.title')}
                            </label>
                            <label>
                                {tr('float.when')}{' '}
                                <select
                                    data-testid="float-when"
                                    value={initial.float.when}
                                    onChange={e =>
                                        api
                                            .settings({
                                                ...initial,
                                                float: {
                                                    ...initial.float,
                                                    when: e.target.value as Settings['float']['when'],
                                                },
                                            })
                                            .catch(e => msg(String(e)))
                                    }
                                >
                                    <option value="hidden">{tr('float.hidden')}</option>
                                    <option value="always">{tr('float.always')}</option>
                                </select>
                            </label>
                        </section>
                        <section className="panel settings-group settings-manual">
                            <div className="settings-group-head">
                                <h2>
                                    {tr(
                                        api.platform === 'win32'
                                            ? 'settings.windowsNotifications'
                                            : 'settings.systemNotifications',
                                    )}
                                </h2>
                                <span className="save-mode manual">{tr('settings.saveManual')}</span>
                            </div>
                            {(['sound', 'dnd', 'closeToTray'] as const).map((k, n) => (
                                <label key={k}>
                                    <input
                                        type="checkbox"
                                        checked={s.notify[k]}
                                        onChange={e =>
                                            set({ ...s, notify: { ...s.notify, [k]: e.target.checked } })
                                        }
                                    />
                                    {
                                        [
                                            tr('settings.notificationSound'),
                                            tr('tray.dnd'),
                                            tr(
                                                api.platform === 'darwin'
                                                    ? 'settings.minimizeToMenuBarOnClose'
                                                    : 'settings.minimizeToTrayOnClose',
                                            ),
                                        ][n]
                                    }
                                </label>
                            ))}
                            <p>
                                {shortcut.valid
                                    ? tr('settings.systemNotificationsAvailable')
                                    : shortcut.exists
                                      ? tr('settings.shortcutMismatch')
                                      : tr('settings.windowsNeedsAStartMenuShortcutTo')}
                            </p>
                            <div className="actions">
                                {!shortcut.valid && (
                                    <button onClick={() => shortcutAction('create')}>
                                        {tr(
                                            shortcut.exists
                                                ? 'settings.updateShortcut'
                                                : 'settings.createStartMenuShortcut',
                                        )}
                                    </button>
                                )}
                                {shortcut.exists && (
                                    <button onClick={() => shortcutAction('remove')}>
                                        {tr('settings.removeShortcut')}
                                    </button>
                                )}
                                <button onClick={() => shortcutAction('test')}>
                                    {tr('settings.sendTestNotification')}
                                </button>
                            </div>
                        </section>
                    </>
                )}
                {tab === 'group' && <GroupChatSettings snapshot={snapshot} api={api} />}
                {tab === 'data' && (
                    <>
                        <div className="form">
                            <label>
                                {tr('settings.rawLogRetentionInDays0Clears')}
                                <input
                                    type="number"
                                    min="0"
                                    max="3650"
                                    value={s.rawDays}
                                    onChange={e => set({ ...s, rawDays: Number(e.target.value) })}
                                />
                            </label>
                        </div>
                        <StorageSettings
                            api={api.storage}
                            busy={snapshot.state.threads.some(t => ledger(snapshot.logs[t.id]).busy)}
                        />
                        <CheckpointSettings
                            api={api.checkpoints}
                            c={s.checkpoints}
                            s={snapshot}
                            edit={checkpoints => set({ ...s, checkpoints })}
                        />
                    </>
                )}
            </div>
            <div className="settings-actions">
                <p role="status">
                    {changed && <strong>{tr('settings.unsaved')} </strong>}
                    {note}
                    {note.includes(tr('agents.node')) && (
                        <button onClick={() => api.agentLink(nodeDocs).catch(e => msg(String(e)))}>
                            Node.js <span aria-hidden="true">↗</span>
                        </button>
                    )}
                </p>
                <div className="row">
                    <button onClick={() => done()}>{tr('tray.cancel')}</button>
                    <button
                        className="primary"
                        onClick={async () => {
                            const invalid = s.islands.find(
                                x => x.proxyMode !== undefined && !validProxyMode(x.proxyMode),
                            );
                            if (invalid) {
                                setTab('islands');
                                choose(invalid.id);
                                msg(tr('proxy.fixedInvalid'));
                                requestAnimationFrame(() =>
                                    document.getElementById('proxy-address')?.focus(),
                                );
                                return;
                            }
                            try {
                                await api.settings({ ...s, float: initial.float });
                                done(true);
                            } catch (e) {
                                msg(String(e));
                            }
                        }}
                    >
                        {tr('settings.saveSettings')}
                    </button>
                </div>
            </div>
        </section>
    );
}

export function agyWarning(i: Island, v?: string) {
    if (!isAgy(i) || !v) return '';
    const [a, b, c] = v.split('.').map(Number);
    return a < 1 || (a === 1 && (b < 5 || (b === 5 && c < 16)))
        ? tr('settings.olderAgyVersionVRunAgyUpdate', { v: v })
        : '';
}
