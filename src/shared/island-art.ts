import manifest from '../renderer/assets/island/island-manifest.json';
import type { Island } from './types';
import type { Quota } from './quota';

export const characters = manifest.characters;
export const terrains = manifest.islands.filter(t => t.key !== manifest.dock);
export const characterKeys = characters.map(c => c.key);
export const themeKeys = terrains.map(t => t.key);
export const dock = manifest.islands.find(t => t.key === manifest.dock)!;
export const providerKind = (i: Island) => i.provider === 'acp' && (i.preset ? i.preset==='antigravity' : i.args[0] === 'acp') ? 'antigravity' : i.provider;
export function quotaPercent(i: Island, q?: Quota) {
    return providerKind(i) === 'antigravity'&&i.preset!=='antigravity' ? 0 : Math.max(0, ...(q?.windows ?? []).filter(w=>!w.inactive).map(w => w.usedPct));
}
export const quotaBand = (pct: number):'red'|'yellow'|'normal' => pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'normal';
export type Band = ReturnType<typeof quotaBand>;

// An explicitly matched alternate supersedes its parent (Claude Fable).
// Otherwise use the longest keyword. Reserve definite matches before filling gaps.
function matched(i: Island, model: string) {
    if (i.character) return characters.find(c => c.key === i.character);
    const words = (i.name+' '+i.provider+' '+model).toLowerCase();
    const hits = characters.flatMap(c => c.match.filter(k => words.includes(k)).map(k => ({
        c, k
    })));
    const superseded = new Set(hits.map(h=>h.c.alternateOf));
    return hits.filter(h=>!superseded.has(h.c.key)).sort((a,b) => b.k.length-a.k.length)[0]?.c
        ?? characters.find(c => c.defaultFor === providerKind(i));
}
export function outfits(islands: Island[], models: Record<string,string> = {}) {
    const chosen = islands.map(i => matched(i, models[i.id] || i.model));
    const used = new Set(chosen.map(c => c?.key));
    const defaultsTaken = new Set<string>();
    const fixed = islands.map(i => {
        const manual = terrains.find(t => t.key === i.theme);
        if (manual) return manual;
        const kind = providerKind(i);
        if (defaultsTaken.has(kind)) return;
        defaultsTaken.add(kind);
        return terrains.find(t => t.defaultFor === kind);
    });
    const usedThemes = new Set(fixed.map(t => t?.key));
    const pool = manifest.rotation.map(key => terrains.find(t => t.key === key)!);
    let rotation = 0, fallback = 0;
    return islands.map((i,n) => {
        const character = chosen[n] ?? characters.find(c => !used.has(c.key)) ?? characters[fallback++ % characters.length];
        used.add(character.key);
        const terrain = fixed[n] ?? pool.find(t => !usedThemes.has(t.key)) ?? pool[rotation++ % pool.length];
        usedThemes.add(terrain.key);
        return {island:i, character, terrain};
    });
}
