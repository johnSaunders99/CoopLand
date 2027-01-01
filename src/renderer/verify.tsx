import { Hint, StatusBadge, toneOfVerification } from './status-badge';
import React, { useState } from 'react';
import { tr } from '../shared/i18n';
import { finalVerify, verifyDefaults, type Verification, type VerifyStatus } from '../shared/verify';
import type { Api, Project } from '../shared/types';

// 24b: a stored queued or running verification that this App session no longer runs was interrupted.
export const shownStatus = (v: Pick<Verification, 'status'>, live: boolean): VerifyStatus =>
    !finalVerify(v.status) && !live ? 'interrupted' : v.status;
export function verifyState(
    v: Pick<Verification, 'status' | 'exitCode' | 'timeoutMin' | 'error'>,
    live = true,
) {
    const st = shownStatus(v, live);
    return st === 'failed'
        ? tr('verify.failed', { code: String(v.exitCode ?? '?') })
        : st === 'timeout'
          ? tr('verify.timeout', { n: v.timeoutMin ?? '' })
          : st === 'error'
            ? tr('verify.error', { error: v.error ?? '' })
            : tr('verify.' + st);
}

// One row in the conversation, under the turn it checked. Output folds open.
export function VerifyRow({ d, live }: { d: Verification; live: boolean }) {
    const st = shownStatus(d, live);
    return (
        <details className={'verify-row verify-' + st} data-testid="verify-row" data-status={st}>
            <summary>
                <b>{tr(d.auto ? 'verify.autoTitle' : 'verify.title')}</b>
                <StatusBadge small {...toneOfVerification(st)} label={verifyState(d, live)} />
                <code title={d.command}>{d.command}</code>
                {d.ms != null && (
                    <small>{tr('verify.seconds', { n: Math.max(0, Math.round(d.ms / 1000)) })}</small>
                )}
            </summary>
            {d.others && (
                <Hint className="verify-note" tone="soft" icon="caution">
                    {tr('verify.others')}
                </Hint>
            )}
            <pre>{d.output?.trim() || tr(finalVerify(st) ? 'verify.noOutput' : 'chat.noOutputYet')}</pre>
        </details>
    );
}

// Settings › Projects: the only place the command can change. Saved per project, right away.
export function ProjectVerify({ api, projects }: { api: Api; projects: Project[] }) {
    const [note, setNote] = useState<Record<string, string>>({});
    if (!projects.length) return <p>{tr('verify.noProjects')}</p>;
    return (
        <div className="project-verify-list">
            {projects.map(p => (
                <form
                    key={p.id}
                    className="project-verify"
                    data-testid="project-verify"
                    onSubmit={async e => {
                        e.preventDefault();
                        const f = new FormData(e.currentTarget),
                            command = String(f.get('command') ?? '').trim(),
                            timeoutMin = Number(f.get('timeout'));
                        try {
                            await api.projectVerify(p.id, command ? { command, timeoutMin } : null);
                            setNote(n => ({ ...n, [p.id]: tr(command ? 'verify.saved' : 'verify.cleared') }));
                        } catch (error) {
                            setNote(n => ({
                                ...n,
                                [p.id]: String(error).replace(
                                    /^Error: Error invoking remote method '[^']+': (?:Error: )?/,
                                    '',
                                ),
                            }));
                        }
                    }}
                >
                    <h3>{p.name}</h3>
                    <small className="path" title={p.path}>
                        {p.path}
                    </small>
                    <label className="wide">
                        {tr('verify.command')}
                        <input
                            name="command"
                            data-testid="verify-command"
                            maxLength={2000}
                            placeholder={tr('verify.commandPlaceholder')}
                            defaultValue={p.verify?.command ?? ''}
                        />
                    </label>
                    <label>
                        {tr('verify.timeoutMin')}
                        <input
                            name="timeout"
                            data-testid="verify-timeout"
                            type="number"
                            min="1"
                            max="240"
                            defaultValue={p.verify?.timeoutMin ?? verifyDefaults.timeoutMin}
                        />
                    </label>
                    <div className="row">
                        <button className="primary" data-testid="verify-save">
                            {tr('verify.save')}
                        </button>
                        <small role="status">{note[p.id]}</small>
                    </div>
                </form>
            ))}
        </div>
    );
}
