import React from 'react';
import { tr } from '../shared/i18n';
import { current } from '../shared/tasks';
import type { Snapshot } from '../shared/types';

// 2a: "allow this assignment's commands from now on", on a command approval of an assignment that is working.
// Risky commands (delete, push, credentials, install, download, outside the folder) still ask; see approval-class.ts.
export function allowTarget(s: Snapshot, thread: string) {
    let t = s.state.threads.find(x => x.id === thread);
    for (let i = 0; i < 32 && t?.delegatedFrom; i++) {
        const p = s.state.threads.find(x => x.id === t!.delegatedFrom!.thread);
        if (!p) break;
        t = p;
    }
    const task = s.state.tasks.find(x => x.id === t?.task),
        a = task?.assignments.find(x => x.id === t?.assignment),
        r = a && current(a);
    return task && a && r?.status === 'running' && a.permission !== 'read'
        ? { task, a, on: a.allowCommands === r.id }
        : undefined;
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
    run: (f: () => Promise<unknown>) => unknown;
    disabled?: boolean;
}) {
    const target = allowTarget(s, thread),
        inWorktree = !!target?.a.worktree && target.a.worktree.state !== 'removed';
    if (!target || target.on || data?.command !== 'yes' || data?.allowUnavailable) return null;
    return (
        <button
            className="allow-commands"
            data-testid="allow-commands"
            disabled={disabled}
            title={tr('allow.hint') + (inWorktree ? ' ' + tr('allow.worktreeNote') : '')}
            onClick={() => void run(() => window.coop.allowCommands(thread, request))}
        >
            {tr('allow.button', { key: target.a.key })}
        </button>
    );
}
