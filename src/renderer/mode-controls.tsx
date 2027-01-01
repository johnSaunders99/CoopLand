import { ModeTag } from './status-badge';
import { Tip } from './tip';
import React from 'react';
import { tr } from '../shared/i18n';
import { threadTitle } from '../shared/i18n/legacy';
import type { Settings, Snapshot, Thread } from '../shared/types';

export function ModeSwitch({
    mode,
    disabled,
    select,
}: {
    mode: Settings['mode'];
    disabled: boolean;
    select: (mode: Settings['mode']) => void;
}) {
    return (
        <div className="mode-switch" role="group" aria-label={tr('modes.viewMode')}>
            {(['island', 'agent'] as const).map(m => (
                <Tip key={m} text={tr('modes.' + m + 'Tip')}>
                    <button
                        data-testid={'mode-' + m}
                        disabled={disabled}
                        aria-pressed={mode === m}
                        onClick={() => select(m)}
                    >
                        {tr(m === 'island' ? 'arch.title' : 'modes.agent')}
                    </button>
                </Tip>
            ))}
        </div>
    );
}
export function ChatPicker({
    s,
    turbo,
    current,
    threads,
    select,
    workbench,
    chips,
}: {
    s: Snapshot;
    turbo: boolean;
    current: string;
    threads: Thread[];
    select: (id: string) => void;
    workbench: () => void;
    chips?: React.ReactNode;
}) {
    return (
        <div className="island-chat-head">
            <label>
                {tr('modes.localChat')}
                <select
                    aria-label={tr('modes.localChat')}
                    data-testid="local-thread"
                    value={current}
                    onChange={e => select(e.target.value)}
                >
                    <option value="">{tr('thread.new')}</option>
                    {threads.map(th => (
                        <option key={th.id} value={th.id}>
                            {threadTitle(s.settings.language, s.state, th)}
                        </option>
                    ))}
                </select>
            </label>
            {turbo && <ModeTag mode="turbo" />}
            {chips && <div className="chat-chips">{chips}</div>}
            <button onClick={workbench}>
                {tr('modes.inAgent')} <span aria-hidden="true">↗</span>
            </button>
        </div>
    );
}
