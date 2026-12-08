import {isAgy} from './agents';
import manifest from '../renderer/assets/island/island-manifest.json';
import {isEndpoint} from './agents';
import type { Island } from './types';
import { groupedUsage,type Quota } from './quota';

export const characters = manifest.characters;
export const terrains = manifest.islands.filter(t => t.key !== manifest.dock);
export const characterKeys = characters.map(c => c.key);
export const themeKeys = terrains.map(t => t.key);
export const dock = manifest.islands.find(t => t.key === manifest.dock)!;
export const providerKind = (i: Island) => isAgy(i) ? 'antigravity' : i.provider;
export const artKind=(i:Island)=>(i.preset==='dsh'||isEndpoint(i)&&i.preset==='deepseek')?'deepseek':providerKind(i);
export const rooms=manifest.rooms;
export const roomKeys=rooms.filter(r=>r.key!=='shared').map(r=>r.key);
export const subCharacter=(character:typeof characters[number])=>characters.find(c=>c.key===character.sub)??character;
export const roomFor=(island:Island,theme:string)=>rooms.find(r=>r.key===island.room)??rooms.find(r=>r.island===theme)??rooms.find(r=>r.defaultFor===artKind(island))??rooms.find(r=>r.key==='shared')!;
export function quotaPercent(i: Island, q?: Quota,model=i.model) {
    const grouped=isAgy(i)&&groupedUsage(q,model);if(grouped)return grouped.usedPct;
    return i.provider==='acp'&&!isAgy(i) ? 0 : Math.max(0, ...(q?.windows ?? []).filter(w=>!w.inactive).map(w => w.usedPct));
}
export const quotaBand = (pct: number):'red'|'yellow'|'normal' => pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'normal';
export type Band = ReturnType<typeof quotaBand>;

// An explicitly matched alternate supersedes its parent when both match.
// Otherwise use the longest keyword. Reserve definite matches before filling gaps.
function matched(i: Island, model: string) {
    if (i.character) return characters.find(c => c.key === i.character);
    if(artKind(i)==='deepseek')return characters.find(c=>c.defaultFor==='deepseek');
    const words = (i.name+' '+i.provider+' '+model).toLowerCase();
    const hits = characters.flatMap(c => c.match.filter(k => words.includes(k)).map(k => ({
        c, k
    })));
    const superseded = new Set(hits.map(h=>h.c.alternateOf));
    return hits.filter(h=>!superseded.has(h.c.key)).sort((a,b) => b.k.length-a.k.length)[0]?.c
        ?? characters.find(c => c.defaultFor === artKind(i));
}
export function outfits(islands: Island[], models: Record<string,string> = {}) {
    const chosen = islands.map(i => matched(i, models[i.id] || i.model));
    const used = new Set(chosen.map(c => c?.key));
    const defaultsTaken = new Set<string>();
    const fixed = islands.map(i => {
        const manual = terrains.find(t => t.key === i.theme);
        if (manual) return manual;
        const kind = artKind(i);
        // The endpoint and Harness are independently selectable islands with the same home reef.
        const route=i.preset==='dsh'?'dsh':kind;
        if (defaultsTaken.has(route)) return;
        defaultsTaken.add(route);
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
