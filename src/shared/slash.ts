import type { Island, Provider, Snapshot, Thread } from './types';
import type { ContextUsage } from './ledger';
import { tr } from './i18n';

export interface SlashCommand {
    name: string;
    description?: string;
    skill?: true;
}

// Built-in lists shown before an island has reported its own (Claude and ACP send theirs when a session starts).
// CoopLand does not check whether a command works: the menu says so, and every command is passed on as typed.
const claudeBuiltin = [
    'compact',
    'context',
    'init',
    'goal',
    'review',
    'loop',
    'batch',
    'simplify',
    'debug',
    'effort',
    'model',
    'clear',
];
// From Antigravity's own available_commands_update (recorded 12/12).
const antigravityBuiltin: SlashCommand[] = [
    { name: 'plan', description: 'Plan carefully before executing a task.' },
    { name: 'goal', description: 'Run until the specified goal is completely finished.' },
    {
        name: 'compact',
        description: 'Compact the conversation now (summarize history to free up the context window).',
    },
    { name: 'browser', description: 'Invoke a browser agent for web tasks.' },
    { name: 'schedule', description: 'Run an instruction on a recurring schedule or as a one-time timer.' },
];
// Codex's own command descriptions (Codex 0.177). In CoopLand, /compact and /plan have their own handling; the rest go to
// the model as typed.
const codexCommands: SlashCommand[] = [
    { name: 'compact' },
    { name: 'plan' },
    { name: 'goal' },
    { name: 'review' },
    { name: 'init' },
    { name: 'diff', description: 'show git diff (including untracked files)' },
    { name: 'status', description: 'show current session configuration and token usage' },
    { name: 'mention', description: 'mention a file' },
    { name: 'mcp', description: 'list MCP tools' },
    { name: 'skills', description: 'use skills to improve how Codex performs specific tasks' },
    { name: 'model' },
    { name: 'permissions' },
    { name: 'new' },
];

export function commandsFor(s: Pick<Snapshot, 'slashCommands' | 'codexModes'>, island: Island) {
    const agent = island.name;
    if (island.provider === 'codex') {
        const plan = s.codexModes?.[island.id]?.includes('plan');
        return { items: codexCommands.filter(c => c.name !== 'plan' || plan), pending: false, agent };
    }
    const items = s.slashCommands?.[island.id];
    if (items) return { items, pending: false, agent };
    if (island.provider === 'claude')
        return { items: claudeBuiltin.map(name => ({ name })), pending: true, agent };
    if (island.preset === 'antigravity') return { items: antigravityBuiltin, pending: true, agent };
    // DeepSeek Harness and other ACP agents may never send a list.
    return { items: [{ name: 'compact' }], pending: island.preset !== 'dsh', agent };
}

export function matchCommands(commands: SlashCommand[], value: string, cursor: number) {
    const prefix: (SlashCommand & { at: number })[] = [],
        other: typeof prefix = [];
    if (cursor < 1 || !/^\/\S*$/.test(value)) return prefix;
    const query = value.slice(1).toLowerCase();
    for (const c of commands) {
        const at = c.name.toLowerCase().indexOf(query);
        if (at >= 0) (at ? other : prefix).push({ ...c, at });
    }
    return prefix.concat(other);
}

export function localCommand(name: string) {
    switch (name.toLowerCase()) {
        case 'clear':
        case 'new':
            return 'clear';
        case 'model':
        case 'effort':
        case 'permissions':
            return 'options';
    }
}

type Action =
    | { kind: 'message' | 'passthrough' | 'compact' | 'clear' | 'options' }
    | { kind: 'plan'; text: string }
    | { kind: 'error'; message: string };
// Only composer sends are commands. Do not reinterpret assignments, relay text or worker reports.
export function slashAction(provider: Provider, prompt: string, modes?: string[]): Action {
    const text = prompt.trimStart();
    if (!text.startsWith('/')) return { kind: 'message' };
    const command = text.split(/\s/, 1)[0],
        name = command.slice(1).toLowerCase();
    const local = localCommand(name);
    if (local) return { kind: local };
    if (provider !== 'codex') return { kind: 'passthrough' };
    const args = text.slice(command.length).trimStart();
    if (name === 'compact' && !args) return { kind: 'compact' };
    if (name === 'plan' && (!modes || modes.includes('plan')))
        return args ? { kind: 'plan', text: args } : { kind: 'error', message: tr('slash.planNeedsText') };
    // Not checked: Codex's app-server has no slash commands, so the text goes to the model as typed.
    return { kind: 'passthrough' };
}

export function contextHint(
    { used, size, boundary }: ContextUsage,
    busy: boolean,
    dismissed?: number,
): { percent?: number; suggest: boolean } {
    if (
        used == null ||
        !size ||
        size <= 0 ||
        !Number.isFinite(size) ||
        !Number.isFinite(used) ||
        used / size < 0.7
    )
        return { suggest: false };
    return {
        percent: Math.floor((used * 100) / size),
        suggest: used / size >= 0.8 && !busy && dismissed !== boundary,
    };
}

export function canHandoff(t: Thread, busy: boolean) {
    return !t.role && !t.task && !t.assignment && !t.relayTo && !busy;
}
