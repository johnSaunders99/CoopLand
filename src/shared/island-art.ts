import { agentFor, isAgy } from './agents';
import manifest from '../renderer/assets/island/island-manifest.json';
import { isEndpoint } from './agents';
import type { Island } from './types';
import { groupedUsage, type Quota } from './quota';

export const characters = manifest.characters;
export const terrains = manifest.islands.filter(t => t.key !== manifest.dock);
export const characterKeys = characters.map(c => c.key);
export const themeKeys = terrains.map(t => t.key);
export const dock = manifest.islands.find(t => t.key === manifest.dock)!;
export const providerKind = (i: Island) => (isAgy(i) ? 'antigravity' : i.provider);
export const artKind = (i: Island) =>
    i.preset === 'dsh' || (isEndpoint(i) && i.preset === 'deepseek') ? 'deepseek' : providerKind(i);
export const rooms = manifest.rooms;
export const roomKeys = rooms.filter(r => r.key !== 'shared').map(r => r.key);
export type Character = (typeof characters)[number];
export const subCharacter = (character: Character) =>
    characters.find(c => c.key === character.sub) ?? character;
export const roomFor = (island: Island, theme: string) =>
    rooms.find(r => r.key === island.room) ??
    rooms.find(r => r.island === theme) ??
    rooms.find(r => r.defaultFor === artKind(island)) ??
    rooms.find(r => r.key === 'shared')!;
export function quotaPercent(i: Island, q?: Quota, model = i.model) {
    const grouped = isAgy(i) && groupedUsage(q, model);
    if (grouped) return grouped.usedPct;
    return i.provider === 'acp' && !isAgy(i)
        ? 0
        : Math.max(0, ...(q?.windows ?? []).filter(w => !w.inactive).map(w => w.usedPct));
}
export const quotaBand = (pct: number): 'red' | 'yellow' | 'normal' =>
    pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'normal';
export type Band = ReturnType<typeof quotaBand>;

// 12/11: one rule for every screen (island map, rooms, the mail and chat islands, avatars, group chat, life page,
// settings): a character picked by hand; else the character of the model the island runs (its own setting, or the CLI's
// default from the island's cached model list); else keywords in the island's name and provider; else the provider's
// character. A conversation's own model no longer changes the island's figure.
export type ModelLists = Record<string, { model: string; default?: boolean }[] | undefined> | undefined;
export const effectiveModel = (i: Island, list?: { model: string; default?: boolean }[]) =>
    i.model || list?.find(m => m.default)?.model || '';
export function autoCharacter(i: Island, model: string) {
    if (artKind(i) === 'deepseek') return characters.find(c => c.defaultFor === 'deepseek');
    return (
        modelCharacter(model) ??
        byWords((i.name + ' ' + i.provider).toLowerCase()) ??
        characters.find(c => c.defaultFor === artKind(i))
    );
}
// An explicitly matched alternate supersedes its parent when both match. Otherwise use the longest keyword.
function matched(i: Island, model: string) {
    if (i.character) return characters.find(c => c.key === i.character);
    return autoCharacter(i, model);
}
// Islands made from the catalog before 12/11 saved the catalog's character as if picked by hand. When such an island's
// model stands for someone else, settings offer automatic (the character it would get).
export function staleCharacter(i: Island, list?: { model: string; default?: boolean }[]) {
    const catalog = agentFor(i.preset)?.character ?? characters.find(c => c.defaultFor === artKind(i))?.key;
    if (!i.character || i.character !== catalog) return undefined;
    const auto = autoCharacter(i, effectiveModel(i, list));
    return auto && auto.key !== i.character ? auto : undefined;
}
function byWords(words: string) {
    const hits = characters.flatMap(c =>
        c.match
            .filter(k => words.includes(k))
            .map(k => ({
                c,
                k,
            })),
    );
    const superseded = new Set(hits.map(h => h.c.alternateOf));
    return hits.filter(h => !superseded.has(h.c.key)).sort((a, b) => b.k.length - a.k.length)[0]?.c;
}
// The character a model name stands for (claude-haiku-5-5 → Haiku), or none.
export const modelCharacter = (model?: string) => (model?.trim() ? byWords(model.toLowerCase()) : undefined);
// Who draws a subagent: the character its model names (a Haiku subagent of Fable is Haiku). For the parent's own model,
// a pure helper figure (little DeepSeek: art with no model of its own) stays as it was; Fable's helper Opus and Astra's
// helper Sol are models of their own, so a Fable-model subagent is Fable and an Astra-model one is Astra. An unknown model keeps the parent's helper figure.
export function helperFigure(parent: Character, model?: string) {
    const helper = subCharacter(parent),
        hit = modelCharacter(model);
    if (!hit) return helper;
    return hit.key === parent.key && helper.key !== parent.key && !helper.match.length ? helper : hit;
}
// The members of an island's model family that have a model of their own: a Claude island has Fable, Opus, Sonnet, Haiku.
export function family(i: Island) {
    const root = characters.find(c => c.defaultFor === artKind(i));
    return root ? characters.filter(c => c === root || (c.alternateOf === root.key && c.match.length)) : [];
}
// Residents living inside an island's room: the island's default stand-in character plus all sisters of its family.
// Separate from who stands on the outside map / float bar when idle.
export function residentsOf(i: Island, stand?: Character, lists?: ModelLists): Character[] {
    const own = stand ?? outfits([i], lists)[0].character;
    const seen = new Set<string>([own.key]);
    const list: Character[] = [own];
    for (const c of family(i)) {
        if (seen.has(c.key)) continue;
        seen.add(c.key);
        list.push(c);
    }
    return list;
}
// Who stands on the exterior island / floating bar when the island has no active work.
export function standCharacter(islands: Island[], id: string, lists?: ModelLists): Character | undefined {
    return outfits(islands, lists).find(o => o.island.id === id)?.character;
}
// Reserve definite matches before filling gaps.
export function outfits(islands: Island[], lists?: ModelLists) {
    const chosen = islands.map(i => matched(i, effectiveModel(i, lists?.[i.id])));
    const used = new Set(chosen.map(c => c?.key));
    const defaultsTaken = new Set<string>();
    const fixed = islands.map(i => {
        const manual = terrains.find(t => t.key === i.theme);
        if (manual) return manual;
        const kind = artKind(i);
        // The endpoint and Harness are independently selectable islands with the same home reef.
        const route = i.preset === 'dsh' ? 'dsh' : kind;
        if (defaultsTaken.has(route)) return;
        defaultsTaken.add(route);
        return terrains.find(t => t.defaultFor === kind);
    });
    const usedThemes = new Set(fixed.map(t => t?.key));
    const pool = manifest.rotation.map(key => terrains.find(t => t.key === key)!);
    let rotation = 0,
        fallback = 0;
    return islands.map((i, n) => {
        const character =
            chosen[n] ?? characters.find(c => !used.has(c.key)) ?? characters[fallback++ % characters.length];
        used.add(character.key);
        const terrain = fixed[n] ?? pool.find(t => !usedThemes.has(t.key)) ?? pool[rotation++ % pool.length];
        usedThemes.add(terrain.key);
        return { island: i, character, terrain };
    });
}
