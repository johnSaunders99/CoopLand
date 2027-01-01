import { ModeTag } from './status-badge';
import { Tip } from './tip';
import React from 'react';
import { tr } from '../shared/i18n';
import { commandTarget } from '../shared/tasks';
import type { Decision, Snapshot, Thread } from '../shared/types';

type Run = (f: () => Promise<void>) => unknown;

export function allowTarget(s: Snapshot, thread: string) {
    const t = s.state.threads.find(x => x.id === thread);
    return t && commandTarget(s.state, t);
}
export function AllowCommands({
    s,
    thread,
    request,
    data,
    run,
    disabled,
}: {
    s: Snapshot;
    thread: string;
    request: string;
    data?: Record<string, any>;
    run: Run;
    disabled?: boolean;
}) {
    if (data?.command !== 'yes' || data.allowUnavailable) return null;
    if (data.acpTicket && !s.acpCommandThreads?.includes(thread))
        return (
            <Tip text={tr('allow.chatHint')}>
                <button
                    className="allow-commands"
                    data-testid="allow-chat-commands"
                    disabled={disabled}
                    onClick={() => void run(() => window.coop.acpCommands(thread, data.acpTicket))}
                >
                    {tr('allow.chatButton')}
                </button>
            </Tip>
        );
    const target = allowTarget(s, thread);
    if (!target || target.on) return null;
    const worker = target.kind === 'worker',
        inWorktree = !worker && target.a.worktree && target.a.worktree.state !== 'removed';
    return (
        <Tip
            text={
                worker
                    ? tr('allow.workerHint')
                    : tr('allow.hint') + (inWorktree ? ' ' + tr('allow.worktreeNote') : '')
            }
        >
            <button
                className="allow-commands"
                data-testid={worker ? 'allow-worker-commands' : 'allow-commands'}
                disabled={disabled}
                onClick={() => void run(() => window.coop.allowCommands(thread, request))}
            >
                {worker ? tr('allow.workerButton') : tr('allow.button', { key: target.a.key })}
            </button>
        </Tip>
    );
}

export function ChatCommandStatus({ thread, run }: { thread: Thread; run: Run }) {
    return (
        <span className="worker-grant" data-testid="chat-grant">
            <Tip text={tr('allow.chatHint')}>
                <span>{tr('allow.chatOn')}</span>
            </Tip>
            <button onClick={() => void run(() => window.coop.acpCommands(thread.id, null))}>
                {tr('allow.revoke')}
            </button>
        </span>
    );
}

export function ApprovalButtons({
    s,
    thread,
    data,
    run,
    busy = false,
    floating = false,
}: {
    s: Snapshot;
    thread: string;
    data: Record<string, any>;
    run: Run;
    busy?: boolean;
    floating?: boolean;
}) {
    const decide = (decision: Decision) => () =>
        void run(() => window.coop.decide(thread, data.id, decision));
    const plan = typeof data.plan === 'string';
    return (
        <div className="actions">
            <button className="primary" disabled={busy || !!data.allowUnavailable} onClick={decide('allow')}>
                {tr(plan ? 'plan.go' : 'inbox.allow')}
            </button>
            {data.session && (
                <button disabled={busy} onClick={decide('session')}>
                    {tr(data.collabTarget ? 'collab.always' : 'inbox.allowForThread')}
                </button>
            )}
            <button disabled={busy} onClick={decide('deny')}>
                {tr(plan ? 'plan.keep' : 'inbox.deny')}
            </button>
            {/* The floating window only has permission to answer individual requests. */}
            {!floating && (
                <AllowCommands
                    s={s}
                    thread={thread}
                    request={data.id}
                    data={data}
                    disabled={busy}
                    run={run}
                />
            )}
        </div>
    );
}

export function WorkerCommandStatus({ thread, run }: { thread: Thread; run: Run }) {
    if (!thread.delegatedFrom || !thread.allowCommands || thread.archivedAt) return null;
    return (
        <span className="worker-grant" data-testid="worker-grant">
            <ModeTag mode="allow" />
            {tr('allow.workerOn')}
            <button onClick={() => void run(() => window.coop.stopWorkerCommands(thread.id))}>
                {tr('inbox.stop')}
            </button>
        </span>
    );
}
