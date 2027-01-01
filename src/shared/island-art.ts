import { agentFor, isAgy, isEndpoint } from './agents';
import manifest from '../renderer/assets/island/island-manifest.json';
import { plainModel } from './model-name';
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

// The cast keeps the persisted role/skin keys: gemini is Helium, gemini_s is Hydrogen.
// These are NOT model aliases. In particular the brand "Gemini" cannot claim a route.
type ModelRow = { model: string; name?: string; group?: string; default?: boolean };
export type ModelLists = Record<string, ModelRow[] | undefined> | undefined;
export const isDsh = (i: Island) => i.provider === 'acp' && i.preset === 'dsh';
// Match modelForDsh: the first account route takes precedence over an API-key default.
export const effectiveModel = (i: Island, list?: ModelRow[]) =>
    i.model ||
    (isDsh(i) && list?.find(m => m.group === 'deepseek-account')?.model) ||
    list?.find(m => m.default)?.model ||
    '';
const byKey = new Map(characters.map(c => [c.key, c]));
const elements = characters.filter(c => c.key === 'gemini' || c.alternateOf === 'gemini');
const gemini = /(?:^|[^a-z])gemini(?:$|[^a-z])/i;
const rotationCast = characters.filter(c => c.match.length);
function rootFor(i: Island) {
    const kind = i.preset === 'gemini' ? 'antigravity' : artKind(i);
    return characters.find(c => c.defaultFor === kind);
}

// Inspect only the model part of a grouped ACP ID. A route called "pro-provider" must
// never turn Flash into Pro; a stale catalog label must not override an explicit ID either.
function deepSeekRole(model?: string) {
    const id = plainModel(model);
    if (!id) return;
    if (/(?:^|[^a-z]|deepseek)pro(?:$|[^a-z])/i.test(id)) return byKey.get('deepseek_pro');
    if (/(?:^|[^a-z]|deepseek)flash(?:$|[^a-z])/i.test(id)) return byKey.get('deepseek');
}
function dshMatch(model: string, list?: ModelRow[]) {
    const hit = deepSeekRole(model);
    if (hit) return hit;
    const exact = list?.find(m => m.model === model);
    if (exact) return deepSeekRole(exact.name);
    const short = list?.filter(m => plainModel(m.model) === model);
    return short?.length === 1 ? deepSeekRole(short[0].name) : undefined;
}
// This is also the existing seat check in the ACP group transport. Keep its
// route semantics independent of the stricter appearance picker above.
export function dshCharacter(model: string, list?: ModelRow[]) {
    const row = list?.find(m => m.model === model) ?? list?.find(m => plainModel(m.model) === model);
    const label = plainModel(row?.name) ?? '';
    const pro = /(?:^|[^a-z]|deepseek)pro(?:$|[^a-z])/i.test((plainModel(model) ?? '') + ' ' + label);
    return byKey.get(pro ? 'deepseek_pro' : 'deepseek')!;
}
// Only configured routes get a seat. If both routes describe the same figure, the primary wins.
export function dshRoles(i: Island, list?: ModelRow[]) {
    const main = dshCharacter(effectiveModel(i, list), list);
    const roles = [{ character: main, model: i.model || undefined }];
    if (i.workerModel) {
        const worker = dshCharacter(i.workerModel, list);
        if (worker !== main) roles.push({ character: worker, model: i.workerModel });
    }
    return roles;
}
// Codenames are words, not substrings ("console", "neonatal", "carbonation").
// Digits next to names are versions, so Qwen3 and GLM4 remain recognizable.
const keywords = characters.flatMap(c =>
    c.match.map(k => ({
        c,
        k,
        pattern: new RegExp('(?:^|[^a-z])' + k.replaceAll('.', '\\.') + '(?:$|[^a-z])', 'i'),
    })),
);
function byWords(words: string, strict = false) {
    const hits = keywords.filter(h => h.pattern.test(words));
    const superseded = new Set(hits.map(h => h.c.alternateOf));
    // "Claude Sonnet" supersedes the brand, not an explicit second codename
    // such as "Fable Sonnet". Helium's persisted key predates its name.
    const candidates = hits.filter(
        h => !superseded.has(h.c.key) || (strict && (h.k === h.c.key || h.c.key === 'gemini')),
    );
    // A descriptive island name can contain several keywords. A model ID
    // naming two different residents, on the other hand, has no safe winner.
    if (strict && candidates.some(h => h.c !== candidates[0].c)) return;
    return candidates.sort((a, b) => b.k.length - a.k.length)[0]?.c;
}
export function modelCharacter(model?: string) {
    const id: string | undefined = plainModel(model);
    if (!id) return;
    if (gemini.test(id)) {
        const names = id.toLowerCase().split(/[^a-z]+/);
        const hits = elements.filter(c => c.match.some(k => names.includes(k)));
        return hits.length === 1 ? hits[0] : undefined;
    }
    if (/(?:^|[^a-z])deepseek/i.test(id)) {
        const named = deepSeekRole(id);
        if (named) return named;
        return /^deepseek(?:[-_ ]v?[\d.]+)?(?:[-_ ]chat)?$/i.test(id) ? byKey.get('deepseek') : undefined;
    }
    const hit = byWords(id, true);
    // Retain bare/version-only legacy aliases (GPT-6), but a brand does not
    // identify a new, unknown codename in a multi-resident family.
    if (hit?.key === 'astra' || hit?.key === 'fable') {
        const names = id.toLowerCase().split(/[^a-z]+/);
        if (!names.includes(hit.key) && names.some(k => k && !hit.match.includes(k) && k !== 'v')) return;
    }
    return hit;
}
export function autoCharacter(i: Island, model: string, list?: ModelRow[]) {
    if (!model) return islandStand(i);
    if (isDsh(i)) return dshMatch(model, list);
    if (artKind(i) === 'deepseek') return byKey.get('deepseek');
    // Only the wire codename identifies a model. In particular an opaque
    // Orchestrator ID can share a display label with a different, direct route.
    return modelCharacter(model);
}
function islandStand(i: Island) {
    if (artKind(i) === 'deepseek') return byKey.get('deepseek');
    const name = byWords(i.name);
    if (name) return name;
    if (/(?:^|[^a-z])(gemini|antigravity|agy|google)(?:$|[^a-z])/i.test(i.name)) return byKey.get('gemini');
    return rootFor(i) ?? byWords(i.provider);
}
function matched(i: Island, list?: ModelRow[]) {
    const idle = i.character || i.residents?.[0]?.character;
    if (idle) return byKey.get(idle);
    const model = effectiveModel(i, list);
    const hit = autoCharacter(i, model, list);
    if (hit) return hit;
    // The exterior needs a standing figure even before a look is assigned.
    // On a legacy group its key also identifies the island-only seat. A
    // user-given island name such as "Neon" must not redirect that seat.
    if ((isAgy(i) || i.preset === 'gemini') && gemini.test(plainModel(model) ?? '')) return rootFor(i);
}
// Islands made from the catalog before 12/11 saved the catalog's character as if picked by hand. When such an island's
// model stands for someone else, settings offer automatic (the character it would get).
export function staleCharacter(i: Island, list?: ModelRow[]) {
    const catalog = agentFor(i.preset)?.character ?? rootFor(i)?.key;
    if (!i.character || i.character !== catalog) return undefined;
    const auto = matched({ ...i, character: '' }, list);
    return auto && auto.key !== i.character ? auto : undefined;
}
// ACP messages may report just the short name. Never guess between different accounts.
export function residentFigure(i: Island, model: string, list?: ModelRow[]) {
    if (!i.residents) return;
    const route = (r: NonNullable<Island['residents']>[number]) =>
        r.model === '' ? effectiveModel(i, list) : r.model;
    let hit = i.residents.find(r => route(r) === model);
    if (!hit && isDsh(i)) {
        const matches = i.residents.filter(r => plainModel(route(r)) === model);
        if (matches.length === 1) hit = matches[0];
    }
    return hit && byKey.get(hit.character);
}
// Explicit residents follow the working route. On legacy islands keep hand-picked art pinned.
export function turnFigure(i: Island, model?: string, list?: ModelRow[]) {
    if (!model) return;
    const resident = residentFigure(i, model, list);
    if (resident) return resident;
    if (i.character) return;
    return autoCharacter(i, model, list);
}
// A CoopLand worker has a real island and model. Do not turn it into the native helper just
// because the lead happens to use the same model, or pin it to the lead's idle appearance.
export function delegatedFigure(i: Island | undefined, model?: string, lists?: ModelLists) {
    if (!i || !model) return;
    const list = lists?.[i.id];
    // Today's implicit account default can coincide with an explicit worker
    // pin. Keep the worker's chosen look without changing either model field.
    const pinned = model === i.workerModel && i.residents?.find(r => r.model === model);
    if (pinned) return byKey.get(pinned.character);
    return residentFigure(i, model, list) ?? autoCharacter(i, model, list);
}
// Who draws a subagent: the character its model names (a Haiku subagent of Fable is Haiku). For the parent's own model,
// a pure helper figure (little DeepSeek: art with no model of its own) stays as it was; Fable's helper Opus and Astra's
// helper Sol are models of their own, so a Fable-model subagent is Fable and an Astra-model one is Astra. An unknown model keeps the parent's helper figure.
export function helperFigure(parent: Character, model?: string) {
    // invoke_subagent reports a size tier, not a selectable model. Keep the
    // original Gemini helper portrait on these records, never infer a route from it.
    if (model && /^gemini(?:[- ]\d+(?:\.\d+)?)?[- ](?:flash(?:[-_]lite)?|pro)$/i.test(model))
        return byKey.get('gemini')!;
    const helper = subCharacter(parent),
        hit = modelCharacter(model);
    if (!hit) return helper;
    return hit.key === parent.key && helper.key !== parent.key && !helper.match.length ? helper : hit;
}
// Implicit group seats are a routing contract. A standalone Gemini CLI has
// always offered just its own seat, unlike Antigravity. Do not silently add
// three routes or change an existing hand-picked seat on an old group.
export function family(i: Island, list?: ModelRow[]) {
    if (i.residents) return i.residents.map(r => characters.find(c => c.key === r.character)!);
    if (isDsh(i)) return dshRoles(i, list).map(r => r.character);
    const root = characters.find(c => c.defaultFor === artKind(i));
    if (root?.key === 'deepseek') return [root]; // The Claude Code endpoint is not the Harness.
    return root ? characters.filter(c => c === root || (c.alternateOf === root.key && c.match.length)) : [];
}
// Both clients show the same four portraits. Only an explicit roster edit
// turns a Gemini CLI family portrait into another addressable group seat.
export function residentFamily(i: Island, list?: ModelRow[]) {
    return !i.residents && i.preset === 'gemini' ? elements : family(i, list);
}
// Residents living inside an island's room: the island's default stand-in character plus all sisters of its family.
// Separate from who stands on the outside map / float bar when idle.
export function residentsOf(i: Island, stand?: Character, lists?: ModelLists): Character[] {
    if (i.residents) return family(i);
    const own = stand ?? outfits([i], lists)[0].character;
    const seen = new Set<string>([own.key]);
    const list: Character[] = [own];
    for (const c of residentFamily(i, lists?.[i.id])) {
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
    // An island still needs an idle stand-in while waiting for the user to pick
    // a look. Keep that separate from recognition: it is not a model alias.
    const chosen = islands.map(i => matched(i, lists?.[i.id]) ?? islandStand(i));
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
            chosen[n] ??
            rotationCast.find(c => !used.has(c.key)) ??
            rotationCast[fallback++ % rotationCast.length];
        used.add(character.key);
        const terrain = fixed[n] ?? pool.find(t => !usedThemes.has(t.key)) ?? pool[rotation++ % pool.length];
        usedThemes.add(terrain.key);
        return { island: i, character, terrain };
    });
}
