import React, { useState } from 'react';
import { CapabilityDetails } from './model-fields';
import { tr } from '../shared/i18n';
import {
    assessAcpSetup,
    buildPwshGuide,
    type AcpAssessInput,
    type CheckTone,
    type GuideLink,
    type PwshState,
    type ScriptPreview,
} from '../shared/setup-guides';
import type { Api, ShellInfo } from '../shared/types';
import { Hint, StatusBadge } from './status-badge';

async function copyPlainText(text: string) {
    if (typeof document !== 'undefined' && document.queryCommandSupported?.('copy')) {
        let copied = false;
        const onCopy = (event: ClipboardEvent) => {
            event.preventDefault();
            if (!event.clipboardData) return;
            event.clipboardData.setData('text/plain', text);
            copied = true;
        };
        document.addEventListener('copy', onCopy);
        try {
            if (document.execCommand('copy') && copied) return;
        } finally {
            document.removeEventListener('copy', onCopy);
        }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
    }
    throw new Error('Copy unavailable');
}

function toneForCheck(state: CheckTone): 'done' | 'wait' | 'hold' | 'quiet' {
    switch (state) {
        case 'verified':
            return 'done';
        case 'action':
            return 'wait';
        case 'warn':
        case 'unknown':
            return 'hold';
        default:
            return 'quiet';
    }
}

function labelForCheck(state: CheckTone) {
    switch (state) {
        case 'verified':
            return tr('setup.stateVerified');
        case 'action':
            return tr('setup.stateAction');
        case 'warn':
            return tr('setup.stateWarn');
        case 'unknown':
            return tr('setup.stateUnknown');
        default:
            return tr('setup.statePending');
    }
}

function pwshBadge(state: PwshState): { tone: 'done' | 'wait' | 'hold' | 'quiet'; label: string } {
    switch (state) {
        case 'verified':
            return { tone: 'done', label: tr('setup.stateVerified') };
        case 'old':
            return { tone: 'hold', label: tr('agents.old') };
        case 'unknown':
            return { tone: 'hold', label: tr('setup.stateUnknown') };
        default:
            return { tone: 'wait', label: tr('agents.missing') };
    }
}

function ScriptPreviewBox({
    script,
    onCopy,
    onClose,
}: {
    script: ScriptPreview;
    onCopy: (text: string) => void;
    onClose: () => void;
}) {
    return (
        <div className="setup-script-preview" data-testid={'setup-script-' + script.id}>
            <div className="setup-script-head">
                <strong>{tr(script.titleKey)}</strong>
                <small>{tr(script.shellKey)}</small>
            </div>
            <p className="setup-script-meta">
                <span>{tr(script.scopeKey)}</span> <span>{tr(script.untouchedKey)}</span>{' '}
                <span>{tr(script.rerunKey)}</span>
            </p>
            <small className="setup-script-path">
                {tr('setup.scriptFileLabel')} <code>{script.scriptPath}</code>
            </small>
            <pre className="setup-script-code">
                <code>{script.body}</code>
            </pre>
            <div className="setup-script-actions">
                <button
                    type="button"
                    className="primary"
                    data-testid={'setup-script-copy-' + script.id}
                    onClick={() => onCopy(script.body)}
                >
                    {tr('setup.copyScript')}
                </button>
                <button type="button" data-testid={'setup-script-cancel-' + script.id} onClick={onClose}>
                    {tr('tray.cancel')}
                </button>
            </div>
        </div>
    );
}

export function PwshSetupGuide({
    info,
    platform,
    api,
    checking = false,
    checkError = '',
    onRedetect,
    onClose,
    compact = false,
}: {
    info: ShellInfo | null | undefined;
    platform: string;
    api?: Partial<Api>;
    checking?: boolean;
    checkError?: string;
    onRedetect?: () => void;
    onClose?: () => void;
    compact?: boolean;
}) {
    const [showScript, setShowScript] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const model = buildPwshGuide(info, platform);
    if (!model) return null;

    const badge = pwshBadge(model.assessment.state);
    const openLink = (link: GuideLink) => {
        setError('');
        const fn = api?.agentLink;
        if (!fn) return;
        void fn(link.url).catch(e => setError(String(e)));
    };
    const copy = (text: string) => {
        setError('');
        void copyPlainText(text).then(
            () => setStatus(tr('agents.copied')),
            () => setError(tr('setup.copyFailed')),
        );
    };
    const needsSetup = model.assessment.state !== 'verified';

    return (
        <section
            className={'setup-guide setup-pwsh' + (compact ? ' is-compact' : '')}
            data-testid="pwsh-setup-guide"
            data-state={model.assessment.state}
        >
            <div className="setup-guide-head">
                <div className="setup-guide-title">
                    <h3>{tr('shell.title')}</h3>
                    <StatusBadge tone={badge.tone} small label={badge.label} />
                </div>
                <div className="setup-guide-tools">
                    {onRedetect && (
                        <button
                            type="button"
                            disabled={checking}
                            data-testid="pwsh-redetect"
                            onClick={() => {
                                setError('');
                                setStatus('');
                                onRedetect();
                            }}
                        >
                            {tr(checking ? 'task.checking' : 'setup.redetect')}
                        </button>
                    )}
                    {onClose && (
                        <button type="button" data-testid="pwsh-close" onClick={onClose}>
                            {tr('chat.close')}
                        </button>
                    )}
                </div>
            </div>

            {model.assessment.state === 'verified' ? (
                <p title={model.assessment.path}>
                    {tr('shell.pwsh', { version: model.assessment.version ?? '7' })}
                </p>
            ) : model.assessment.state === 'unknown' ? (
                <Hint tone="soft" icon="caution">
                    {tr('setup.pwshUnknown')}
                </Hint>
            ) : model.assessment.state === 'old' ? (
                <Hint tone="soft" icon="caution">
                    {tr('setup.pwshOld', { version: model.assessment.version ?? '?' })}
                </Hint>
            ) : (
                <p>{tr('shell.builtIn')}</p>
            )}

            {needsSetup && (
                <div className="setup-pwsh-steps">
                    <p className="setup-step-where">{tr(model.whereKey)}</p>
                    <div className="agent-command setup-command">
                        <code>{model.installCommand}</code>
                        <button
                            type="button"
                            data-testid="pwsh-copy-winget"
                            onClick={() => copy(model.installCommand)}
                        >
                            {tr('agents.copy')}
                        </button>
                    </div>
                    <p className="setup-step-note">{tr(model.afterKey)}</p>
                </div>
            )}

            <div className="setup-link-row">
                <button
                    type="button"
                    data-testid="pwsh-preview-script"
                    aria-expanded={showScript}
                    onClick={() => setShowScript(v => !v)}
                >
                    {tr(showScript ? 'setup.hideScript' : 'setup.previewScript')}
                </button>
                <button
                    type="button"
                    className="agent-link"
                    data-testid="pwsh-official-docs"
                    onClick={() => openLink(model.docsLink)}
                >
                    {tr(model.docsLink.labelKey)} <span aria-hidden="true">↗</span>
                </button>
                {needsSetup && (
                    <button
                        type="button"
                        className="agent-link"
                        data-testid="pwsh-releases-link"
                        onClick={() => openLink(model.releasesLink)}
                    >
                        {tr(model.releasesLink.labelKey)} <span aria-hidden="true">↗</span>
                    </button>
                )}
            </div>

            {showScript && (
                <ScriptPreviewBox script={model.script} onCopy={copy} onClose={() => setShowScript(false)} />
            )}

            {needsSetup && (
                <details className="setup-fallbacks" data-testid="pwsh-fallbacks">
                    <summary>{tr('setup.pwshFallbacksSummary')}</summary>
                    <ul className="setup-fallback-list">
                        {model.fallbacks.map(fb => (
                            <li key={fb.id}>
                                <strong>{tr(fb.titleKey)}</strong>
                                <p>{tr(fb.detailKey)}</p>
                                {fb.command && (
                                    <div className="agent-command setup-command">
                                        <code>{fb.command}</code>
                                        <button type="button" onClick={() => copy(fb.command!)}>
                                            {tr('agents.copy')}
                                        </button>
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                </details>
            )}

            {(checkError || error) && <p role="alert">{checkError || error}</p>}
            {status && <p role="status">{status}</p>}
        </section>
    );
}

export function AcpSetupGuide({
    input,
    api,
    omitPrimaryInstall = false,
    redetecting = false,
    onRedetect,
    onVerifyHandshake,
    onClose,
}: {
    input: AcpAssessInput;
    api?: Partial<Api>;
    omitPrimaryInstall?: boolean;
    redetecting?: boolean;
    onRedetect?: () => void;
    onVerifyHandshake?: () => void;
    onClose?: () => void;
}) {
    const [showScript, setShowScript] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const model = assessAcpSetup(input);

    const openLink = (link: GuideLink) => {
        setError('');
        const fn = api?.agentLink;
        if (!fn) return;
        void fn(link.url).catch(e => setError(String(e)));
    };

    const copyCommand = (text: string, kind?: 'agent-install' | 'dsh-web' | 'copy') => {
        setError('');
        const run =
            kind === 'agent-install' && api?.copyAgentCommand
                ? api.copyAgentCommand(model.target)
                : kind === 'dsh-web' && api?.copyDshWeb
                  ? api.copyDshWeb()
                  : copyPlainText(text);
        void run.then(
            () => setStatus(tr('agents.copied')),
            () => setError(tr('setup.copyFailed')),
        );
    };

    return (
        <section
            className="setup-guide setup-acp"
            data-testid={'acp-setup-guide-' + model.target}
            data-platform={model.platform}
            data-handshake={model.handshakeVerified ? 'verified' : 'unverified'}
            data-live={model.liveConnected ? 'verified' : 'unverified'}
        >
            <div className="setup-guide-head">
                <div className="setup-guide-title">
                    <h3>
                        {tr('setup.guideHeading', {
                            name: tr(model.nameKey),
                            os: tr(model.platform === 'win32' ? 'setup.osWin' : 'setup.osMac'),
                        })}
                    </h3>
                    <StatusBadge
                        tone={model.liveConnected ? 'done' : model.handshakeVerified ? 'hold' : 'quiet'}
                        small
                        label={tr(
                            model.liveConnected
                                ? 'setup.badgeLiveConnected'
                                : model.handshakeVerified
                                  ? 'setup.badgeHandshakeOnly'
                                  : 'setup.badgeNotConnected',
                        )}
                    />
                </div>
                <div className="setup-guide-tools">
                    {onRedetect && (
                        <button
                            type="button"
                            disabled={redetecting}
                            data-testid={'setup-redetect-' + model.target}
                            onClick={() => {
                                setError('');
                                setStatus('');
                                onRedetect();
                            }}
                        >
                            {tr(redetecting ? 'task.checking' : 'setup.redetect')}
                        </button>
                    )}
                    {onClose && (
                        <button type="button" data-testid={'setup-close-' + model.target} onClick={onClose}>
                            {tr('chat.close')}
                        </button>
                    )}
                </div>
            </div>

            <p>{tr('models.setupHint')}</p>
            {input.island && input.saved !== false && input.snapshot && (
                <CapabilityDetails s={input.snapshot} island={input.island} model={input.island.model} />
            )}
            {model.pathHintKey && (
                <Hint tone="soft" icon="caution" className="setup-path-hint">
                    {tr(model.pathHintKey)}
                </Hint>
            )}

            <div className="setup-checks-grid" data-testid={'setup-checks-' + model.target}>
                {model.checks.map(chk => (
                    <div
                        key={chk.id}
                        className="setup-check-item"
                        data-testid={'setup-check-' + chk.id}
                        data-state={chk.state}
                    >
                        <div className="setup-check-head">
                            <strong>{tr(chk.labelKey)}</strong>
                            <StatusBadge
                                tone={toneForCheck(chk.state)}
                                small
                                label={labelForCheck(chk.state)}
                            />
                        </div>
                        <p>{tr(chk.detailKey, chk.detailParams)}</p>
                        {chk.link && (
                            <button type="button" className="agent-link" onClick={() => openLink(chk.link!)}>
                                {tr(chk.link.labelKey)} <span aria-hidden="true">↗</span>
                            </button>
                        )}
                    </div>
                ))}
            </div>

            <ol className="setup-stage-list">
                {model.stages.map(stage => {
                    const hideDuplicateInstall =
                        omitPrimaryInstall && stage.id === 'install' && stage.commandKind === 'agent-install';
                    return (
                        <li
                            key={stage.id}
                            className="setup-stage-item"
                            data-testid={'setup-stage-' + stage.id}
                            data-state={stage.state}
                        >
                            <div className="setup-stage-head">
                                <strong>{tr(stage.titleKey)}</strong>
                                <StatusBadge
                                    tone={toneForCheck(stage.state)}
                                    small
                                    label={labelForCheck(stage.state)}
                                />
                            </div>
                            <p>{tr(stage.summaryKey, stage.summaryParams)}</p>
                            {stage.whereKey && (
                                <small className="setup-step-where">{tr(stage.whereKey)}</small>
                            )}

                            {stage.command && !hideDuplicateInstall && (
                                <div className="agent-command setup-command">
                                    <code>{stage.command}</code>
                                    <button
                                        type="button"
                                        data-testid={'setup-copy-' + model.target + '-' + stage.id}
                                        onClick={() => copyCommand(stage.command!, stage.commandKind)}
                                    >
                                        {tr('agents.copy')}
                                    </button>
                                </div>
                            )}

                            {hideDuplicateInstall && (
                                <small className="setup-step-note">{tr('setup.useCardInstallAbove')}</small>
                            )}

                            {stage.extraCommand && (
                                <div className="agent-command setup-command">
                                    <code>{stage.extraCommand}</code>
                                    <button
                                        type="button"
                                        data-testid={'setup-copy-extra-' + model.target + '-' + stage.id}
                                        onClick={() => copyCommand(stage.extraCommand!, 'copy')}
                                    >
                                        {tr(stage.extraLabelKey || 'agents.copy')}
                                    </button>
                                </div>
                            )}

                            {stage.id === 'redetect' && onRedetect && (
                                <div className="setup-inline-actions">
                                    <button
                                        type="button"
                                        disabled={redetecting}
                                        onClick={() => {
                                            setError('');
                                            setStatus('');
                                            onRedetect();
                                        }}
                                    >
                                        {tr(redetecting ? 'task.checking' : 'setup.redetectNow')}
                                    </button>
                                </div>
                            )}

                            {stage.id === 'handshake' && onVerifyHandshake && (
                                <div className="setup-inline-actions">
                                    {model.probeNeedsSave ? (
                                        <small>{tr('setup.saveBeforeHandshake')}</small>
                                    ) : model.canProbeInApp ? (
                                        <button
                                            type="button"
                                            disabled={model.probing}
                                            data-testid={'setup-handshake-' + model.target}
                                            onClick={() => {
                                                setError('');
                                                setStatus('');
                                                onVerifyHandshake();
                                            }}
                                        >
                                            {tr(
                                                model.probing
                                                    ? 'setup.acpProbing'
                                                    : 'setup.verifyHandshakeNow',
                                            )}
                                        </button>
                                    ) : null}
                                </div>
                            )}

                            {stage.noteKey && <small className="setup-step-note">{tr(stage.noteKey)}</small>}

                            {((stage.link && !hideDuplicateInstall) || stage.secondaryLink) && (
                                <div className="setup-link-row">
                                    {stage.link && !hideDuplicateInstall && (
                                        <button
                                            type="button"
                                            className="agent-link"
                                            onClick={() => openLink(stage.link!)}
                                        >
                                            {tr(stage.link.labelKey)} <span aria-hidden="true">↗</span>
                                        </button>
                                    )}
                                    {stage.secondaryLink && (
                                        <button
                                            type="button"
                                            className="agent-link"
                                            onClick={() => openLink(stage.secondaryLink!)}
                                        >
                                            {tr(stage.secondaryLink.labelKey)}{' '}
                                            <span aria-hidden="true">↗</span>
                                        </button>
                                    )}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ol>

            <div className="setup-link-row">
                <button
                    type="button"
                    data-testid={'setup-preview-script-' + model.target}
                    aria-expanded={showScript}
                    onClick={() => setShowScript(v => !v)}
                >
                    {tr(showScript ? 'setup.hideScript' : 'setup.previewScript')}
                </button>
            </div>

            {showScript && (
                <ScriptPreviewBox
                    script={model.script}
                    onCopy={text => copyCommand(text, 'copy')}
                    onClose={() => setShowScript(false)}
                />
            )}

            <details className="setup-fallbacks" data-testid={'setup-fallbacks-' + model.target}>
                <summary>{tr('setup.troubleshootSummary')}</summary>
                <ul className="setup-fallback-list">
                    {model.fallbacks.map(fb => (
                        <li key={fb.id}>
                            <strong>{tr(fb.titleKey)}</strong>
                            <p>{tr(fb.detailKey)}</p>
                            {fb.command && (
                                <div className="agent-command setup-command">
                                    <code>{fb.command}</code>
                                    <button type="button" onClick={() => copyCommand(fb.command!, 'copy')}>
                                        {tr('agents.copy')}
                                    </button>
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            </details>

            {error && <p role="alert">{error}</p>}
            {status && <p role="status">{status}</p>}
        </section>
    );
}
