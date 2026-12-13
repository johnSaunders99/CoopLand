import type { Island, Provider, Snapshot, Thread } from './types';
import type { ContextUsage } from './ledger';
import { tr } from './i18n';

export interface SlashCommand {
    name: string;
    description?: string;
    skill?: true;
}

export function commandsFor(s: Pick<Snapshot, 'slashCommands' | 'codexModes'>, island: Island) {
    const compact = { name: 'compact' };
    if (island.provider === 'codex') {
        const items = [compact];
        if (s.codexModes?.[island.id]?.includes('plan')) items.push({ name: 'plan' });
        return { items, pending: false };
    }
    const items = s.slashCommands?.[island.id];
    return { items: items ?? [compact], pending: !items };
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
            return 'clear';
        case 'model':
        case 'effort':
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
    return { kind: 'error', message: tr('slash.unknown', { command }) };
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
