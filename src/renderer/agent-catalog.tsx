import { Hint, Icon, StatusBadge } from './status-badge';
import React, { useEffect, useRef, useState } from 'react';
import { agents, nodeDocs, installCommand, isAgy, type Agent } from '../shared/agents';
import { choices, featuredFor, agentName, catalogIsland, mergeSelection, type Scan } from '../shared/modes';
import { assessPwsh, isPwshApplicable, type AcpSetupTarget } from '../shared/setup-guides';
import { language, tr } from '../shared/i18n';
import type { Api, Island, ShellInfo, Snapshot } from '../shared/types';
import { characters } from '../shared/island-art';
import { frames, url } from './islands/assets';
import { AcpSetupGuide, PwshSetupGuide } from './setup-guides';
import './agent-catalog.css';

type Props = { api: Api; close: () => void } & (
    | { add: (v: Partial<Island>) => void; welcome?: undefined }
    | { welcome: Snapshot; add?: (v: never) => void }
);
export function AgentCatalog({ api, add, close, welcome }: Props) {
    const [pass, refresh] = useState(0),
        [shellPass, refreshShell] = useState(0),
        [rows, setRows] = useState<Scan>({}),
        [shell, setShell] = useState<ShellInfo | null | undefined>(undefined),
        [shellChecking, setShellChecking] = useState(false),
        [shellError, setShellError] = useState(''),
        [activeGuide, setActiveGuide] = useState<'pwsh' | AcpSetupTarget | null>(null),
        [loading, load] = useState(true),
        [saving, save] = useState(false),
        [note, message] = useState(''),
        [selected, select] = useState<string[]>([]),
        [setup, setSetup] = useState<Island>();
    const platform = api?.platform || 'win32';
    const showPwsh = isPwshApplicable(platform);
    const latest = useRef(welcome);
    latest.current = welcome;
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current;
        if (el && !el.open) el.showModal();
        return () => el?.close();
    }, []);
    useEffect(() => {
        if (!showPwsh || !api?.shellInfo) {
            setShell(null);
            return;
        }
        let live = true;
        setShellChecking(true);
        setShellError('');
        api.shellInfo().then(
            v => {
                if (!live) return;
                setShell(v);
                setShellChecking(false);
            },
            e => {
                if (!live) return;
                setShellError(String(e));
                setShellChecking(false);
            },
        );
        return () => {
            live = false;
        };
    }, [api, pass, shellPass, showPwsh]);
    useEffect(() => {
        let live = true;
        load(true);
        message('');
        setRows({});
        api.agentCatalog()
            .then(scan => {
                if (!live) return;
                setRows(scan);
                if (latest.current)
                    select(
                        choices(latest.current, scan)
                            .filter(c => c.checked)
                            .map(c => c.a.id),
                    );
            })
            .catch(e => {
                if (live) message(String(e));
            })
            .finally(() => {
                if (live) load(false);
            });
        return () => {
            live = false;
        };
    }, [api, pass]);
    const busy = loading || saving,
        options = welcome ? choices(welcome, rows) : [],
        adding = options.some(c => c.enabled && selected.includes(c.a.id));
    const action = async (f: () => Promise<void>) => {
        save(true);
        message('');
        try {
            await f();
        } catch (e) {
            message(String(e));
        } finally {
            save(false);
        }
    };
    const dismiss = () => {
        if (saving) return;
        if (!welcome || setup || welcome.settings.onboarded) {
            close();
            return;
        }
        void action(async () => {
            const { settings } = await api.snapshot();
            await api.settings({ ...settings, onboarded: true });
            close();
        });
    };
    const create = () =>
        action(async () => {
            if (!welcome) return;
            const s = await api.snapshot(),
                chosen = choices(s, rows).filter(c => c.enabled && selected.includes(c.a.id)),
                created: Island[] = [];
            for (const { a } of chosen)
                created.push({
                    ...s.settings.islands[0],
                    ...(await catalogIsland(a, s.settings.language, rows[a.id], api.endpoint)),
                });
            await api.settings({ ...s.settings, onboarded: true, islands: mergeSelection(s, created) });
            const ep = created.find(i => i.preset === 'deepseek');
            if (ep) setSetup(ep);
            else close();
        });
    const link = (href: string, label: string) => (
        <button className="agent-link" onClick={() => api.agentLink(href).catch(e => message(String(e)))}>
            {label} <span aria-hidden="true">↗</span>
        </button>
    );
    const install = (a: Agent, command = installCommand(a, api.platform)) => (
        <>
            {link(a.install, tr('agents.guide'))}
            {command && (
                <div className="agent-command">
                    <code>{command}</code>
                    <button
                        title={command}
                        onClick={() =>
                            api.copyAgentCommand(a.id).then(
                                () => message(tr('agents.copied')),
                                e => message(String(e)),
                            )
                        }
                    >
                        {tr('agents.copy')}
                    </button>
                </div>
            )}
        </>
    );
    const featured = featuredFor(rows);
    function row(a: Agent, top: boolean) {
        const p = rows[a.id],
            deep = a.id === 'deepseek',
            missing = !!p && p.state === 'missing',
            needed = deep && rows.claude?.state !== 'installed',
            opt = options.find(c => c.a === a),
            can =
                p?.state === 'installed' ||
                (p?.state === 'setup' &&
                    ((!!p.version && a.kind === 'claude-endpoint') || a.id === 'custom-acp'));
        const c = top && characters.find(c => c.defaultFor === (a.id === 'dsh' ? 'deepseek' : a.id)),
            frame = c ? frames(c.meta, 'idle')[0] : 0,
            name = top && a.id === 'dsh' ? tr('dsh.name') : agentName(a, language());
        const status = tr(p ? 'agents.' + p.state : 'task.checking');
        const choose = () =>
            action(async () => {
                if (!welcome && add) add(await catalogIsland(a, language(), p, api.endpoint));
            });
        const cardGuide = (a.id === 'dsh' || a.id === 'antigravity') && (
            <button
                type="button"
                className="setup-card-trigger"
                data-testid={'setup-toggle-' + a.id}
                aria-expanded={activeGuide === a.id}
                onClick={() => setActiveGuide(prev => (prev === a.id ? null : (a.id as AcpSetupTarget)))}
            >
                {tr(activeGuide === a.id ? 'setup.closeGuide' : 'setup.openGuide')}
            </button>
        );
        return (
            <article
                className={'agent-row' + (top ? ' featured-card' : '')}
                key={a.id}
                data-testid={'agent-' + a.id}
                data-state={p?.state}
            >
                {c && (
                    <span
                        role="img"
                        aria-label={c.key}
                        className="arch-portrait"
                        style={{
                            backgroundImage: 'url(' + url(c.sheet) + ')',
                            backgroundPosition:
                                -48 * (frame % 4) + 'px ' + -48 * Math.floor(frame / 4) + 'px',
                        }}
                    />
                )}
                <details>
                    <summary>
                        <strong>{name}</strong>
                        <small>
                            {p?.state === 'installed' ? (
                                <StatusBadge tone="done" small label={status} />
                            ) : p?.state === 'old' ? (
                                <Hint inline tone="soft" icon="caution">
                                    {status}
                                </Hint>
                            ) : (
                                status
                            )}
                            {p?.version ? ' · ' + p.version : ''}
                        </small>
                    </summary>
                    <p>{tr(a.account, { cli: a.loginCommand ?? a.bin, name })}</p>
                    {p?.reason && (
                        <p>
                            {tr(p.reason)}{' '}
                            {(p.reason === 'agents.node' || p.reason === 'dsh.node') &&
                                link(nodeDocs, 'Node.js')}
                        </p>
                    )}
                    {a.minimum && <p>{tr('agents.minimum', { version: a.minimum })}</p>}
                    {a.kind === 'acp' && a.bin && <code>{[a.bin, ...a.args].join(' ')}</code>}
                    {welcome
                        ? install(top && needed ? featured[0] : a)
                        : !(top && (missing || needed || p?.state === 'old')) && install(a)}{' '}
                    {a.source !== a.install && link(a.source, tr('agents.reference'))}{' '}
                    {a.keys && link(a.keys, tr('agents.keys'))}
                    {!welcome && !can && p && p.state !== 'old' && a.bin && !(top && (missing || needed)) && (
                        <button disabled={busy} onClick={choose}>
                            {tr('agents.manual')}
                        </button>
                    )}
                    {welcome && cardGuide}
                </details>
                {deep && p && <small>{tr(needed ? 'modes.needClaude' : 'modes.deepKey')}</small>}
                {!welcome &&
                    top &&
                    p &&
                    (missing || needed || p?.state === 'old') &&
                    install(deep ? featured[0] : a)}
                {!welcome && cardGuide}
                {welcome ? (
                    <label className="selection">
                        <input
                            type="checkbox"
                            aria-label={name}
                            disabled={!opt?.enabled || busy}
                            checked={!!opt?.existing || (selected.includes(a.id) && !!opt?.enabled)}
                            onChange={e =>
                                select(v => (e.target.checked ? [...v, a.id] : v.filter(k => k !== a.id)))
                            }
                        />
                        {tr(opt?.existing ? 'modes.existing' : 'modes.select')}
                    </label>
                ) : (
                    can && (
                        <button className="agent-add" disabled={busy} onClick={choose}>
                            {tr(
                                a.kind === 'claude-endpoint' || a.id === 'custom-acp'
                                    ? 'agents.configure'
                                    : 'settings.addIsland',
                            )}
                        </button>
                    )
                )}
            </article>
        );
    }
    const more = agents.filter(
        a =>
            !featured.includes(a) &&
            (!welcome || a.id === 'dsh' || a.id === 'deepseek' || rows[a.id]?.state === 'installed'),
    );
    const pwshStatus = showPwsh ? assessPwsh(shell, platform) : { state: 'not_applicable' as const };
    const existingIslandFor = (target: AcpSetupTarget) =>
        welcome?.settings.islands.find(x => (target === 'dsh' ? x.preset === 'dsh' : isAgy(x)));
    const macHasMissing =
        !showPwsh &&
        !loading &&
        Object.values(rows).some(r => r.state === 'missing' || r.state === 'old' || r.state === 'setup');
    const launcherTitle = tr('setup.launcherLabel', {
        os: tr(platform === 'win32' ? 'setup.osWin' : 'setup.osMac'),
    });
    const setupHint = activeGuide !== 'dsh' && activeGuide !== 'antigravity' && (
        <small>{tr('models.setupHint')}</small>
    );
    const launcher = (
        <>
            <div className="setup-launcher" data-testid="setup-launcher" data-platform={platform}>
                {!welcome && <span className="setup-launcher-label">{launcherTitle}</span>}
                <div className="setup-launcher-buttons">
                    {showPwsh && (shell !== null || shellError) && (
                        <button
                            type="button"
                            data-testid="setup-launch-pwsh"
                            aria-expanded={activeGuide === 'pwsh'}
                            onClick={() => setActiveGuide(prev => (prev === 'pwsh' ? null : 'pwsh'))}
                        >
                            {tr('setup.launcherPwsh')}
                            {pwshStatus.state !== 'verified' && pwshStatus.state !== 'not_applicable'
                                ? ' · ' +
                                  tr(
                                      pwshStatus.state === 'unknown'
                                          ? 'setup.stateUnknown'
                                          : pwshStatus.state === 'old'
                                            ? 'agents.old'
                                            : 'agents.missing',
                                  )
                                : ''}
                        </button>
                    )}
                    <button
                        type="button"
                        data-testid="setup-launch-dsh"
                        aria-expanded={activeGuide === 'dsh'}
                        onClick={() => setActiveGuide(prev => (prev === 'dsh' ? null : 'dsh'))}
                    >
                        {tr('setup.launcherDsh')}
                    </button>
                    <button
                        type="button"
                        data-testid="setup-launch-antigravity"
                        aria-expanded={activeGuide === 'antigravity'}
                        onClick={() =>
                            setActiveGuide(prev => (prev === 'antigravity' ? null : 'antigravity'))
                        }
                    >
                        {tr('setup.launcherAgy')}
                    </button>
                </div>
            </div>
            {macHasMissing && (
                <Hint tone="soft" icon="caution" className="setup-path-hint" data-testid="mac-path-hint">
                    {tr('setup.macFinderPathShort')}
                </Hint>
            )}
            {activeGuide === 'pwsh' && showPwsh && (
                <PwshSetupGuide
                    compact
                    info={shell}
                    platform={platform}
                    api={api}
                    checking={shellChecking}
                    checkError={shellError}
                    onRedetect={() => refreshShell(n => n + 1)}
                    onClose={() => setActiveGuide(null)}
                />
            )}
            {(activeGuide === 'dsh' || activeGuide === 'antigravity') && (
                <AcpSetupGuide
                    omitPrimaryInstall={
                        featured.some(a => a.id === activeGuide) &&
                        ['missing', 'old'].includes(rows[activeGuide]?.state ?? '')
                    }
                    api={api}
                    redetecting={loading}
                    onRedetect={() => refresh(n => n + 1)}
                    onClose={() => setActiveGuide(null)}
                    input={{
                        target: activeGuide,
                        platform,
                        status: rows[activeGuide],
                        snapshot: welcome,
                        island: existingIslandFor(activeGuide),
                        hasExistingIsland: !!existingIslandFor(activeGuide),
                    }}
                />
            )}
        </>
    );
    const guide = useRef<HTMLDetailsElement>(null);
    useEffect(() => {
        if (!activeGuide || !guide.current) return;
        guide.current.open = true;
        guide.current.scrollIntoView?.({ block: 'start' });
    }, [activeGuide]);
    const content = (
        <section className="agent-catalog" data-testid="agent-catalog">
            {setup ? (
                <>
                    <h2>{setup.name}</h2>
                    <p>{tr('agents.endpointSetup')}</p>
                    <code>{setup.home}</code>
                    <div className="catalog-actions">
                        <button onClick={() => api.revealEndpoint(setup.id).catch(e => message(String(e)))}>
                            {tr('agents.showFile')}
                        </button>
                        <button className="primary" onClick={close}>
                            {tr('chat.close')}
                        </button>
                    </div>
                </>
            ) : (
                <>
                    <header>
                        <div>
                            <small className="eyebrow">COOPLAND</small>
                            <h2 id="catalog-heading">{tr(welcome ? 'modes.welcome' : 'agents.title')}</h2>
                            {!welcome && <p>{tr('agents.intro')}</p>}
                        </div>
                        <button
                            disabled={busy}
                            aria-label={tr('agents.refresh')}
                            title={tr('agents.refresh')}
                            onClick={() => refresh(n => n + 1)}
                        >
                            {welcome ? <Icon name="refresh" /> : tr('agents.refresh')}
                        </button>
                        {welcome ? (
                            <button
                                type="button"
                                data-testid="welcome-close"
                                aria-label={tr('chat.close')}
                                title={tr('chat.close')}
                                disabled={saving}
                                onClick={dismiss}
                            >
                                <Icon name="error" />
                            </button>
                        ) : (
                            <button onClick={close}>{tr('tray.cancel')}</button>
                        )}
                    </header>
                    <div className="catalog-scroll">
                        {!welcome && setupHint}
                        {loading && (
                            <div role="status">
                                <progress /> {tr('modes.scanning')}
                            </div>
                        )}
                        {welcome &&
                            !loading &&
                            Object.keys(rows).length > 0 &&
                            !Object.values(rows).some(v => v.state === 'installed') && (
                                <p role="status">{tr('modes.none')}</p>
                            )}
                        {!welcome && launcher}
                        {!welcome && <h3>{tr('modes.featured')}</h3>}
                        <div className="featured-grid">
                            {featured.map(a =>
                                ['dsh', 'deepseek'].includes(a.id) && (!rows.dsh || !rows.claude) ? (
                                    <article
                                        className="agent-row featured-card"
                                        data-testid="agent-deepseek-checking"
                                        key="deepseek"
                                    >
                                        <strong>DeepSeek</strong>
                                        <p role="status">{tr('collab.checking')}</p>
                                    </article>
                                ) : (
                                    row(a, true)
                                ),
                            )}
                        </div>
                        {more.length > 0 && (
                            <details className="catalog-more">
                                <summary>
                                    {tr('modes.more')} · {more.length}
                                </summary>
                                {more.map(a => row(a, false))}
                            </details>
                        )}
                        {welcome && (
                            <details ref={guide} className="catalog-help">
                                <summary>{launcherTitle}</summary>
                                {launcher}
                                <p>{tr('modes.scanHint')}</p>
                                {setupHint}
                            </details>
                        )}
                    </div>
                    {welcome && (
                        <div className="catalog-actions">
                            <button disabled={saving} onClick={dismiss}>
                                {tr('modes.later')}
                            </button>
                            <button className="primary" disabled={busy} onClick={adding ? create : dismiss}>
                                {tr(adding ? 'modes.create' : 'modes.enter')}
                            </button>
                        </div>
                    )}
                </>
            )}
            {note && (
                <p className="catalog-note" role="status">
                    {note}
                </p>
            )}
        </section>
    );
    return welcome ? (
        <dialog
            className="welcome-dialog"
            ref={dialog}
            aria-label={tr('modes.welcome')}
            onCancel={e => {
                e.preventDefault();
                dismiss();
            }}
        >
            {content}
        </dialog>
    ) : (
        content
    );
}
