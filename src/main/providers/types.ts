import { tr, fields, type Msg } from '../../shared/i18n';
import { type Decision, type Island, type Options, type Thread, type Snapshot } from '../../shared/types';
import { Normalizer } from './normalize';
import type { SlashCommand } from '../../shared/slash';
export interface Run {
    compact?: boolean;
    getMcp?: () => Promise<import('../collab-mcp').Endpoint> | undefined;
    collab?: import('../collab-mcp').Endpoint;
    dispatching?: boolean;
    afterPoint?: Promise<{ data: Record<string, any>; at: number }>;
    backgroundAuto?: boolean;
    fixtureHold?: boolean;
    handoff?: () => void;
    accepted?: () => void;
    thread: Thread;
    island: Island;
    cwd: string;
    // The project's extra folders that exist now (see shared/extra.ts).
    extraDirs?: string[];
    // Only ordinary commands covered by a live assignment or worker grant.
    autoAllow?: (c: { command: string; cwd?: string }) => boolean;
    // True when this command would change the project's own node_modules through a worktree's shared link.
    sharedModules?: (c: { command: string; cwd?: string }) => boolean;
    text: string;
    options: Options;
    n: Normalizer;
    budget?: import('../../shared/quota').Budget;
    cancel: boolean;
    localTurn?: string;
    remoteTurn?: string;
    interrupting?: Promise<void>;
    inputs: Map<
        string,
        {
            questions: import('../../shared/types').Question[];
            answer: (v: Record<string, string> | null) => void;
        }
    >;
    approvals: Map<string, ((d: Decision) => void) & { command?: boolean }>;
}
export interface Hooks {
    commands?: (id: string, commands: SlashCommand[]) => void;
    prices?: () => import('../../shared/quota').Price[];
    auto?: (previous: Run) => Run;
    workIssue?: (r: Run, id: string) => void;
    serverChanged?: () => void;
    refresh?: (id: string) => Promise<unknown>;
    quota?: (id: string, source: import('../../shared/quota').Quota['source'], raw: any) => void;
    raw: (id: string, d: string, m: any) => void;
    save: () => void;
    models: (id: string, list: Snapshot['models'][string], modes?: string[]) => void;
    // 24c: the CLI version a handshake reported.
    version?: (id: string, version: string) => void;
}
// Keep only insertable names and display metadata, not arbitrary provider objects.
export function commandList(items: unknown[], skills: unknown = []): SlashCommand[] {
    const known = new Set(Array.isArray(skills) ? skills : []),
        seen = new Set<string>(),
        list: SlashCommand[] = [];
    for (const item of items) {
        const c = typeof item === 'string' ? { name: item } : (item as Partial<SlashCommand>);
        if (typeof c?.name !== 'string') continue;
        const name = c.name.replace(/^\//, '');
        if (!name || /[\s\x00-\x1f]/.test(name) || seen.has(name)) continue;
        seen.add(name);
        list.push({
            name,
            ...(typeof c.description === 'string' && c.description.trim()
                ? { description: c.description }
                : {}),
            ...(known.has(name) || c.skill === true ? { skill: true } : {}),
        });
    }
    return list;
}
export interface ProviderAdapter {
    steer?(r: Run, text: string): Promise<void>;
    workAction?(thread: string, id: string, action: 'stop' | 'output'): Promise<string>;
    processes?(thread: string): Promise<import('../../shared/work').WorkProcess[]>;
    forgetWork?(thread: string, id: string): void;
    alive?(): boolean;
    send(r: Run): Promise<void>;
    stop(r: Run): Promise<void>;
    close(): void;
}
export function approval(
    r: Run,
    id: string,
    title: string | Msg,
    reason: string | Msg,
    answer: (d: Decision) => void,
    session = true,
    rawCommand?: string,
    preview?: import('../../shared/flow').Preview,
    context: Record<string, string> = {},
    command?: { command: string; cwd?: string },
) {
    const canAllowCommand = !!command?.command && !context.allowUnavailable;
    if (canAllowCommand && r.autoAllow?.(command)) {
        answer('allow');
        r.n.emit('permission.auto', {
            id,
            ...fields('title', title),
            detail: command.command,
            by: r.thread.allowCommands ? 'worker' : 'assignment',
        });
        return;
    }
    const resolve = (d: Decision) => {
        if (d === 'allow' && context.allowUnavailable) throw Error(tr('provider.noMatchingApprovalOption'));
        if (d === 'session' && !session) throw Error(tr('provider.cannotGrantThreadWidePermissionForThis'));
        answer(d);
        r.approvals.delete(id);
        r.n.emit('approval.resolved', { id, decision: d, by: 'user' });
    };
    // Keep eligibility on the live request, not on a renderer-supplied flag or a historical log entry.
    resolve.command = canAllowCommand;
    r.approvals.set(id, resolve);
    r.n.emit('approval.requested', {
        id,
        ...context,
        ...(command?.command ? { command: 'yes' } : {}),
        ...(command?.command && r.sharedModules?.(command) ? { sharedModules: 'yes' } : {}),
        ...fields('title', title),
        ...fields('reason', reason),
        session,
        ...(preview ? { preview } : {}),
        ...(rawCommand && rawCommand !== title ? { rawCommand } : {}),
    });
}
