import { recipient, type Recipient, type DiscussionFiles } from './attachments';
import { characterName } from '../renderer/islands/names';
import { agentFor, agents } from './agents';
import { availableMembers, chatMember } from './group-chat';
import { effectiveModel, isDsh, modelCharacter, outfits, residentFigure } from './island-art';
import { groupedUsage } from './quota';
import type { Snapshot, Thread } from './types';

// A tea invitation is never a fallback for a rejected read-only review or delegation.
export const canStartTea = (thread: Thread) =>
    !thread.archivedAt &&
    !thread.council &&
    !thread.delegatedFrom &&
    !thread.task &&
    !thread.role &&
    !thread.relayTo &&
    thread.workerAccess !== 'read' &&
    thread.options.permission !== 'read' &&
    thread.options.mode !== 'plan';

export const teaLimits = { topic: 1000, background: 12000, seats: 6, answer: 16000 } as const;
export interface TeaDraft {
    source?: string;
    topic: string;
    background: string;
    seats: string[];
    previous?: string;
    attachments?: DiscussionFiles;
}
export interface TeaChoice {
    key: string;
    island: string;
    character: string;
    name: string;
    model: string;
    unavailable?: 'model' | 'quota' | 'setup';
}
export interface TeaPreview extends Omit<TeaDraft, 'seats' | 'attachments'> {
    recipients?: Recipient[];
    id: string;
    directive: string;
    seats: TeaChoice[];
}
export interface TeaSpeech extends TeaChoice {
    status: 'image' | 'speaking' | 'done' | 'stopped' | 'tool' | 'failed' | 'quota' | 'model' | 'setup';
    text: string;
}
export interface TeaRound extends TeaPreview {
    seats: TeaSpeech[];
}
export interface TeaAPI {
    preview(draft: TeaDraft): Promise<TeaPreview>;
    start(confirm: { id: string; consent: true }): Promise<TeaRound>;
    stop(id: string): Promise<TeaRound>;
    read(): Promise<TeaRound | null>;
    on(fn: (round: TeaRound) => void): () => void;
}

export function teaRecipients(s: Pick<Snapshot, 'settings' | 'models' | 'acp'>, seats: TeaChoice[]) {
    return seats.map(c => {
        const island = s.settings.islands.find(i => i.id === c.island)!;
        return recipient(s, island, c.model, c.key, c.name + ' · ' + island.name);
    });
}
type Catalog = Pick<Snapshot, 'settings' | 'models' | 'quota' | 'quotaHolds'>;
// Only plain ACP transport arguments, not arbitrary session, path, tool or permission flags.
// This checks what CoopLand starts, not what an external CLI may do on its own.
const transports = [...agents.filter(a => a.kind === 'acp').map(a => a.args), ['stdio'], ['--stdio']];
function plainTransport(preset: string | undefined, args: string[]) {
    const agent = agentFor(preset);
    const allowed = agent && agent.id !== 'custom-acp' ? [agent.args] : transports;
    return allowed.some(route => route.length === args.length && route.every((arg, i) => arg === args[i]));
}
// A catalog key is only a selector. The main process resolves it again; it is never parsed as a model,
// process argument, filesystem path or island configuration supplied by the window.
export function teaChoices(s: Catalog): TeaChoice[] {
    const { islands, language } = s.settings,
        members = availableMembers(islands, language, s.models),
        result: TeaChoice[] = [];
    for (const { island, character } of outfits(islands, s.models)) {
        if (!chatMember(island)) continue;
        const id = island.id,
            rows = s.models[id] ?? [],
            q = s.quota?.[id],
            unsafeArgs = island.provider === 'acp' && !plainTransport(island.preset, island.args);
        const add = (role: string, model: string) => {
            const key = JSON.stringify([id, role, model]);
            if (result.some(c => c.key === key)) return;
            const unavailable =
                (model && rows.length && !rows.some(r => r.model === model)) || (!model && isDsh(island));
            const paused =
                groupedUsage(q, model)?.blocked ??
                (s.quotaHolds?.includes(id) ||
                    q?.allowed === false ||
                    q?.windows.some(
                        w => !w.inactive && w.usedPct >= 100 && (!w.resetsAt || w.resetsAt > Date.now()),
                    ));
            result.push({
                key,
                island: id,
                character: role,
                name: characterName(language, role) ?? island.name,
                model,
                ...(unsafeArgs
                    ? { unavailable: 'setup' as const }
                    : unavailable
                      ? { unavailable: 'model' as const }
                      : paused
                        ? { unavailable: 'quota' as const }
                        : {}),
            });
        };
        const own = effectiveModel(island, rows);
        // DeepSeek seats follow configured routes, never an arbitrary API fallback.
        if (isDsh(island) || !rows.length) {
            for (const m of members.filter(m => m.island.id === id)) add(m.character, m.model || own);
        } else {
            // Several models can have the same figure, especially custom ACP providers.
            if (own && !rows.some(r => r.model === own)) add(character.key, own);
            for (const row of rows)
                add(
                    (
                        residentFigure(island, row.model, rows) ??
                        modelCharacter(row.model) ??
                        modelCharacter(row.name) ??
                        character
                    ).key,
                    row.model,
                );
        }
    }
    return result;
}
