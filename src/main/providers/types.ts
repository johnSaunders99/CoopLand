import { tr, fields, type Msg } from '../../shared/i18n';
import type { Counts, Decision, Island, Options, Thread, Snapshot } from '../../shared/types';
import { Normalizer } from './normalize';
import type { SlashCommand } from '../../shared/slash';
import type { ChatImage } from '../../shared/attachments';
export interface Run {
    // The task preference is sampled per run; it never becomes a thread default.
    preferFast?: boolean;
    compact?: boolean;
    // Isolated discovery for an interactive cold start, not a saved setting or an authorization.
    acpCatalog?: Snapshot['models'][string][number];
    getMcp?: () => Promise<import('../collab-mcp').Endpoint> | undefined;
    collab?: import('../collab-mcp').Endpoint;
    dispatching?: boolean;
    afterPoint?: Promise<{ data: Record<string, any>; at: number }>;
    backgroundAuto?: boolean;
    fixtureHold?: boolean;
    handoff?: () => void;
    // Last synchronous boundary before a provider can receive work.
    beforePrompt?: () => void;
    // undefined = existing rules, false = denied, string = this exact one-time file decision only.
    scopeWrite?: (paths: string[], incomplete: boolean) => string | false | undefined;
    // Evidence for the matching tool completion, never consulted by permission checks.
    scopeFileDecisions?: Map<string, string>;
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
    images?: ChatImage[];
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
    auto?: (previous: Run) => Run;
    workIssue?: (r: Run, id: string) => void;
    serverChanged?: () => void;
    quota?: (id: string, source: import('../../shared/quota').Quota['source'], raw: any) => void;
    raw: (id: string, d: string, m: any) => void;
    save: () => void;
    saveBaseline?: (thread: Thread, total: Counts) => void;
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
    write?: { paths: string[]; incomplete?: boolean },
) {
    const paths = [
        ...(write?.paths ?? []),
        ...(preview?.files.flatMap(f => (f.movePath ? [f.path, f.movePath] : [f.path])) ?? []),
    ];
    const ticket = () =>
        (write || preview) && r.scopeWrite
            ? r.scopeWrite(paths, !!(write?.incomplete || preview?.truncated || !paths.length))
            : undefined;
    const initial = ticket();
    if (initial === false) {
        answer('deny');
        return;
    }
    if (initial) session = false;
    const canAllowCommand = !initial && !!command?.command && !context.allowUnavailable;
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
        const changed = d !== 'deny' && initial !== ticket();
        if (changed) d = 'deny';
        answer(d);
        if (initial && d === 'allow') (r.scopeFileDecisions ??= new Map()).set(context.origin || id, initial);
        r.approvals.delete(id);
        r.n.emit('approval.resolved', {
            id,
            decision: d,
            by: changed ? 'auto' : 'user',
            ...(initial && { scopeRequest: initial }),
        });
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
