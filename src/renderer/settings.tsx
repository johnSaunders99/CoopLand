import { ModelFields, ModeField, TurboField } from './model-fields';
import { CliVersion } from './cli-version';
import { CollaborationSettings } from './collaboration';
import { islandPurpose } from '../shared/collab';
import { agentName, islandPreset } from '../shared/modes';
import { agents, effortChoices, isAgy } from '../shared/agents';
import { AgentCatalog } from './agent-catalog';
import { isEndpoint, agentFor, nodeDocs } from '../shared/agents';
import { ShellNote } from './shell-note';
import { ProjectExtras } from './project-extra';
import { Appearance, ArtCredits } from './islands/Appearance';
import { useT } from './language';
import { tr, resumeMessage, languages, languageNames, type Lang } from '../shared/i18n';
import { CheckpointSettings } from './checkpoints';
import { GroupChatSettings } from './group-chat';
import { StorageSettings } from './storage';
import { ProjectVerify } from './verify';
import { ledger } from '../shared/ledger';
import { Cap } from './quota';
import { quotaDefaults, budgets } from '../shared/quota';
import React, { useState, useEffect } from 'react';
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
    initial,
    api,
    done,
    tab: start,
}: {
    snapshot: import('../shared/types').Snapshot;
    initial: Settings;
    tab?: 'projects';
    api: Api;
    done: () => void;
}) {
    const tr = useT();
    const [s, set] = useState<Settings>(() => structuredClone(initial)),
        [id, choose] = useState(initial.islands[0].id),
        [note, msg] = useState('');
    const [catalog, showCatalog] = useState(false);
    const i = s.islands.find(x => x.id === id)!;
    const [resolved, setResolved] = useState<{ id: string; path: string }>();
    const persisted = initial.islands.find(x => x.id === i.id),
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
    const edit = (v: Partial<Island>) =>
        set({ ...s, islands: s.islands.map(x => (x === i ? { ...i, ...v } : x)) });
    return (
        <section className="settings">
            <small className="eyebrow">{tr('settings.eyebrow')}</small>
            <div className="settings-tabs" role="tablist" aria-label={tr('settings.eyebrow')}>
                {settingTabs.map(([k, label]) => (
                    <button
                        key={k}
                        role="tab"
                        aria-selected={tab === k}
                        data-testid={'settings-tab-' + k}
                        onClick={() => setTab(k)}
                    >
                        {tr(label)}
                    </button>
                ))}
            </div>
            <div className="settings-page" role="tabpanel">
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
                            </label>
                        </div>
                        <p>{tr('settings.themeHint')}</p>
                        <ShellNote />
                        <ArtCredits lang={s.language} />
                    </>
                )}
                {(tab === 'islands' || tab === 'quota') && (
                    <>
                        <h1>{tr('settings.islandSettings')}</h1>
                        <p>{tr('settings.eachIslandKeepsItsOwnExecutableEnvironment')}</p>
                        <div className="tabs">
                            {s.islands.map(x => (
                                <button
                                    key={x.id}
                                    aria-pressed={x === i}
                                    onClick={() => {
                                        choose(x.id);
                                        msg('');
                                    }}
                                >
                                    {x.name}
                                </button>
                            ))}
                            <button aria-expanded={catalog} onClick={() => showCatalog(!catalog)}>
                                {tr('settings.addIsland')}
                            </button>
                        </div>
                    </>
                )}
                {tab === 'islands' && (
                    <>
                        <div className="island-command" data-testid="island-command">
                            <small>{tr('dsh.runs')}</small>{' '}
                            <code title={fullPath || bin}>{[bin, ...args].join(' ')}</code> · {actual}
                            {named && <p role="note">{tr('dsh.mismatch', { named, actual })}</p>}
                        </div>
                        <div className="remove-island-row">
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
                        {catalog && (
                            <AgentCatalog
                                api={api}
                                close={() => showCatalog(false)}
                                add={v => {
                                    const x = { ...initial.islands[0], defaultMode: undefined, ...v };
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
                            <p>
                                {i.preset === 'dsh'
                                    ? tr('dsh.account')
                                    : isAgy(i)
                                      ? tr('settings.runsOfficialAgyOverAcpUsingYour')
                                      : tr('settings.otherAcpIslandUnverified')}{' '}
                                {isAgy(i) && tr('polish.agyHelp')}{' '}
                                {agyWarning(i, snapshot.acp?.[i.id]?.version || detected[i.id])}
                            </p>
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
                                    onChange={e =>
                                        edit({
                                            preset: undefined,
                                            defaultMode: undefined,
                                            workerMemory: undefined,
                                            provider: e.target.value as Island['provider'],
                                            exe: '',
                                            home: '',
                                            args: e.target.value === 'acp' ? ['acp'] : [],
                                        })
                                    }
                                >
                                    <option value="codex">Codex</option>
                                    <option value="claude">Claude</option>
                                    <option value="acp">ACP</option>
                                </select>
                            </label>
                            <Appearance s={s} i={i} edit={edit} models={snapshot.models} />
                            <label className="wide">
                                {tr('settings.executablePath')}
                                <input
                                    placeholder={tr('settings.leaveBlankToDetectAutomatically')}
                                    value={i.exe}
                                    onChange={e => edit({ exe: e.target.value })}
                                />
                            </label>
                            <button
                                onClick={async () => {
                                    try {
                                        const v = await api.detect(i);
                                        msg(v);
                                        const version = v.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
                                        if (version) setDetected({ ...detected, [i.id]: version });
                                    } catch (e) {
                                        msg(String(e));
                                    }
                                }}
                            >
                                {tr('settings.detectExecutableAndVersion')}
                            </button>
                            {sameCommand && <CliVersion s={snapshot} island={i} />}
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
                            <ModelFields
                                key={i.id}
                                settings
                                s={snapshot}
                                island={i}
                                model={i.model}
                                effort={i.effort}
                                probe={!!sameCommand && persisted?.home === i.home}
                                onChange={(model, effort) => edit({ model, effort })}
                            />
                            {i.preset === 'dsh' && (
                                <label>
                                    {tr('models.defaultMode')}
                                    <TurboField
                                        settings
                                        value={i.defaultMode === 'turbo' ? 'turbo' : ''}
                                        onChange={value => edit({ defaultMode: value || undefined })}
                                    />
                                </label>
                            )}
                            {i.provider === 'acp' && i.preset !== 'dsh' && (
                                <label>
                                    {tr('models.defaultMode')}
                                    <ModeField
                                        settings
                                        value={i.defaultMode || ''}
                                        modes={snapshot.acp?.[i.id]?.modes}
                                        onChange={defaultMode => edit({ defaultMode })}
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
                        <h2>{tr('settings.quotaAndBudgets')}</h2>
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
                            <label key={k}>
                                <input
                                    type="checkbox"
                                    checked={s.quota?.[k]}
                                    onChange={e =>
                                        set({
                                            ...s,
                                            quota: { ...quotaDefaults, ...s.quota, [k]: e.target.checked },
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
                                        quota: { ...quotaDefaults, ...s.quota, resumeText: e.target.value },
                                    })
                                }
                            />
                        </label>
                    </>
                )}
                {tab === 'notify' && (
                    <>
                        <section className="float-settings" data-testid="float-settings">
                            <h2>{tr('float.title')}</h2>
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
                        <h2>
                            {tr(
                                api.platform === 'win32'
                                    ? 'settings.windowsNotifications'
                                    : 'settings.systemNotifications',
                            )}
                        </h2>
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
                                : tr('settings.windowsNeedsAStartMenuShortcutTo')}
                        </p>
                        <div className="actions">
                            {!shortcut.valid && (
                                <button onClick={() => shortcutAction('create')}>
                                    {tr('settings.createStartMenuShortcut')}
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
                    {note}
                    {note.includes(tr('agents.node')) && (
                        <button onClick={() => api.agentLink(nodeDocs).catch(e => msg(String(e)))}>
                            Node.js <span aria-hidden="true">↗</span>
                        </button>
                    )}
                </p>
                <div className="row">
                    <button onClick={done}>{tr('tray.cancel')}</button>
                    <button
                        className="primary"
                        onClick={async () => {
                            try {
                                await api.settings({ ...s, float: initial.float });
                                done();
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
