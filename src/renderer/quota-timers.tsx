import React, { useState } from 'react';
import type { Api, Island, Snapshot } from '../shared/types';
import { isAgy } from '../shared/agents';
import { supportsTimedResume } from '../shared/reset-once';
import { countdown, stamp, wakeLabels } from '../shared/quota';
import { useT } from './language';
import { Icon } from './status-badge';

export function QuotaTimers({ s, island, api }: { s: Snapshot; island: Island; api?: Api }) {
    const tr = useT();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const id = island.id;
    const timed = supportsTimedResume(island);
    if (!timed && !isAgy(island)) return null;
    const change = async (save: (bridge: Api) => Promise<unknown>) => {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await save(api ?? window.coop);
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    };
    const rows = s.state.threads.flatMap(t => {
        const job = t.resetOnce;
        if (t.island !== id || !job) return [];
        const a = s.state.tasks
            .find(task => task.id === t.task)
            ?.assignments.find(a => a.id === t.assignment);
        return [
            {
                key: t.id,
                name: a ? a.key + ' · ' + a.title : t.title,
                at: job.at,
                status:
                    job.state === 'armed'
                        ? ''
                        : tr(job.state === 'checking' ? 'limit.onceChecking' : 'limit.onceQueued'),
                cancel: (bridge: Api) => bridge.resume(t.id, { resetOnce: { turn: job.turn, at: null } }),
            },
        ];
    });
    for (const group of s.quotaWakeups ?? []) {
        if (group.island !== id || !group.at || !['scheduled', 'checking'].includes(group.status)) continue;
        const at = group.at;
        rows.push({
            key: 'queue-' + at,
            name:
                tr('wake.count', { n: group.assignments.length }) +
                ' · ' +
                group.assignments.map(a => a.key).join(', '),
            at,
            status: group.status === 'scheduled' ? '' : tr(wakeLabels[group.status]),
            cancel: (bridge: Api) => bridge.quota(id, { cancelAt: at }),
        });
    }
    return (
        <div className="quota-timers" data-testid="quota-timers">
            <strong>
                <Icon name="clock" />
                {tr('limit.timers')}
            </strong>
            {timed && (
                <label>
                    <input
                        type="checkbox"
                        disabled={busy}
                        data-testid="timed-resume"
                        checked={!!s.timedResumeIslands?.includes(id)}
                        onChange={e => {
                            const timedResume = e.currentTarget.checked;
                            void change(bridge => bridge.quota(id, { timedResume }));
                        }}
                    />
                    {tr('limit.timerEnable')}
                </label>
            )}
            <label>
                <input
                    type="checkbox"
                    disabled={busy}
                    checked={!s.quotaWakeDisabled?.includes(id)}
                    onChange={e => {
                        const wake = e.currentTarget.checked;
                        void change(bridge => bridge.quota(id, { wake }));
                    }}
                />
                {tr('wake.enable')}
            </label>
            {timed && <small>{tr('limit.timerHint')}</small>}
            {rows
                .sort((a, b) => a.at - b.at)
                .map(row => (
                    <div key={row.key} className="quota-timer-row">
                        <b>{row.name}</b>
                        <span>
                            {row.status ||
                                tr('limit.timerDue', { time: stamp(row.at), remaining: countdown(row.at) })}
                        </span>
                        <button type="button" disabled={busy} onClick={() => void change(row.cancel)}>
                            {tr('wake.cancel')}
                        </button>
                    </div>
                ))}
            {error && <small role="alert">{error}</small>}
        </div>
    );
}
