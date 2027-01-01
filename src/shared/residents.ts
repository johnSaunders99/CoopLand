import { modelEntry, modelEfforts, isAgy } from './agents';
import {
    autoCharacter,
    characters,
    characterKeys,
    effectiveModel,
    residentFamily,
    isDsh,
    modelCharacter,
    outfits,
} from './island-art';
import type { Island, ModelList } from './types';

// The role survives changes of clothes, model and owner. It is the suffix of a group member key,
// never a provider argument. The empty model is the owner's CLI default; undefined is an unassigned
// family portrait from a legacy island, not permission to use the owner's model.
export interface Resident {
    role: string;
    character: string;
    model?: string;
}
export const roleFor = (i: Island, key: string) => (isDsh(i) && key === 'deepseek' ? 'deepseek_flash' : key);

export function residentRole(i: Island, role?: string) {
    return !role || (isDsh(i) && role === 'deepseek')
        ? i.residents?.[0]
        : i.residents?.find(r => r.role === role);
}

export const validRoute = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= 150 && !!v.trim() && !/[\0\r\n]/.test(v);

// Some preview outfits were withdrawn before the public release. These keys
// can still identify an existing group recipient; they never select a new model.
export const formerLooks = new Map<string, string[]>([
    ['gpt_dragon_mini', ['gpt_dragon', 'dragon_sol', 'sol']],
    ['deepseek_winter', ['deepseek', 'deepseek_classic', 'deepseek_bow']],
    ['deepseek_staff', ['deepseek_pro', 'deepseek_relay', 'deepseek_bow']],
    ['mimo_maid', ['mimo', 'mimo_hood']],
    ['longcat', ['kimi', 'kimi_classic', 'kimi_star']],
    ['meta_muse', ['llama', 'gemini']],
]);

// Also used on recovery before a live catalog exists. Ignore a damaged/stale roster as a unit;
// it must never override the ordinary or worker defaults saved by an older version.
export function validResidents(i: Island, rows?: ModelList, saved?: Island) {
    const list = i.residents;
    if (list === undefined) return true;
    if (!Array.isArray(list) || !list.length || list.length > characterKeys.length) return false;
    const roles = new Set<string>(),
        art = new Set<string>(),
        routes = new Set<string>();
    for (const r of list) {
        if (
            !r ||
            typeof r !== 'object' ||
            Array.isArray(r) ||
            Object.keys(r).some(k => !['role', 'model', 'character'].includes(k)) ||
            typeof r.role !== 'string' ||
            !/^[a-z_]{1,40}$/.test(r.role) ||
            (!characterKeys.some(key => roleFor(i, key) === r.role.replace(/_+$/, '')) &&
                (!formerLooks.has(r.role.replace(/_+$/, '')) ||
                    (saved && !saved.residents?.some(prev => prev.role === r.role)))) ||
            !characterKeys.includes(r.character) ||
            roles.has(r.role) ||
            art.has(r.character)
        )
            return false;
        roles.add(r.role);
        art.add(r.character);
        if (r.model === undefined || r.model === '') {
            if (r === list[0] ? r.model !== '' : r.model !== undefined) return false;
            continue;
        }
        if (!validRoute(r.model) || routes.has(r.model)) return false;
        routes.add(r.model);
        // The top-level default model picker still accepts custom CLI identifiers. New secondary
        // routes must be exact catalog entries. Retired routes survive unrelated settings edits.
        if (
            saved &&
            r !== list[0] &&
            r.model !== saved.model &&
            r.model !== saved.workerModel &&
            !saved.residents?.some(old => old.model === r.model) &&
            !rows?.some(m => m.model === r.model)
        )
            return false;
    }
    return list[0].model === i.model && (!i.workerModel || routes.has(i.workerModel));
}

// Old groups without a saved roster resolve a seat by its old role, not by its
// current picture. Preserve the original ID/label order and substring rules here
// only. Changing them would send an existing mention (and files) to another model.
const seatWords = characters
    .flatMap(c => {
        const words =
            c.key === 'gemini'
                ? ['gemini', 'antigravity', 'agy', 'google']
                : c.key === 'sol'
                  ? ['-sol']
                  : c.match;
        return words.map(word => ({ role: c.key, parent: c.alternateOf, word }));
    })
    .sort((a, b) => b.word.length - a.word.length);
function legacySeat(id?: string) {
    if (!id) return;
    const words = id.toLowerCase();
    const hits = seatWords.filter(s => words.includes(s.word));
    return hits.find(s => !hits.some(other => other.parent === s.role))?.role;
}
export function familyModel(key: string, models: { model: string; name?: string }[] = [], alias = true) {
    if (key === 'deepseek_s') return;
    if (models.some(m => m.model === key)) return key;
    const row = models.find(m => legacySeat(m.model) === key) ?? models.find(m => legacySeat(m.name) === key);
    return row?.model ?? (alias && ['fable', 'opus', 'sonnet', 'haiku'].includes(key) ? key : undefined);
}

// In the editor an artwork key is NOT a model alias. A new pairing must match
// the actual ID; an opaque or unrecognized route needs a deliberate selection.
function rosterModel(key: string, rows: ModelList) {
    if (modelCharacter(key)?.key === key && rows.some(m => m.model === key)) return key;
    return rows.find(m => modelCharacter(m.model)?.key === key)?.model;
}

// Reserve the actual old Antigravity seat for its route, not its picture.
// /gemini could be an opaque model rather than Helium. Likewise /carbon
// can be an older version than the owner's or worker's explicit selection.
function elementSeats(i: Island, rows: ModelList) {
    const seats = new Map<string, string>();
    if (!i.residents && isAgy(i))
        for (const { key } of residentFamily(i)) {
            const model = familyModel(key, rows, false);
            if (validRoute(model)) seats.set(key, model);
        }
    return seats;
}
function reserveSeats(list: Resident[], seats: Map<string, string>, current: string) {
    if (!seats.size) return;
    const roles = new Map([...seats].map(([role, model]) => [model, role]));
    const used = new Set<string>();
    for (const r of list) {
        const model = r.model === '' ? current : r.model;
        // An implicit owner and an explicit worker may refer to the same
        // account today. The second one needs its own stable role.
        const old = model && roles.get(model);
        if (old && !used.has(old)) r.role = old;
        else while (seats.has(r.role) || used.has(r.role)) r.role += '_';
        used.add(r.role);
    }
}

// These routes already exist. Choosing their pictures must not change a
// provider, create an unlisted route, or accidentally bind the other one.
export function pendingLooks(i: Island, rows: ModelList, list: Resident[]) {
    if (i.residents || !list.length) return [];
    const models = new Set(elementSeats(i, rows).values());
    models.delete(effectiveModel(i, rows));
    if (i.workerModel) models.add(i.workerModel);
    return [...models].filter(model => !list.some(r => r.model === model));
}

function newResident(i: Island, list: Resident[], character: string, model?: string): Resident {
    let role = roleFor(i, character);
    while (list.some(r => r.role === role)) role += '_';
    return { role, character, model };
}

function suggest(i: Island, list: Resident[], model: string, rows: ModelList) {
    const used = new Set(list.map(r => r.character));
    const free = characters.filter(c => c.key !== 'deepseek_s' && !used.has(c.key));
    const preferred = autoCharacter(i, model, rows);
    return (free.find(c => c === preferred) ?? free.find(c => c.match.length) ?? free[0])?.key;
}

// Until a user edits the roster, keep the old inferred family and do not write a migration.
export function residentRoster(i: Island, rows: ModelList = [], stand?: string): Resident[] {
    if (i.residents) return i.residents;
    const current = effectiveModel(i, rows);
    const match = autoCharacter(i, current, rows);
    // The map can have an idle stand-in, but it must never become a saved model
    // association just because somebody edits a different seat.
    if (current && !match && !i.character) return [];
    const owner =
        (i.preset === 'gemini' && i.character) ||
        match?.key ||
        i.character ||
        stand ||
        outfits([i])[0].character.key;
    const list = [newResident(i, [], owner, i.model)];
    if (i.workerModel && i.workerModel !== i.model) {
        const key = autoCharacter(i, i.workerModel, rows)?.key;
        if (key && key !== owner) list.push(newResident(i, list, key, i.workerModel));
    }
    if (!isDsh(i))
        for (const c of residentFamily(i, rows)) {
            if (list.some(r => r.character === c.key)) continue;
            const model = rosterModel(c.key, rows);
            const usable = validRoute(model) && model !== current && !list.some(r => r.model === model);
            list.push(newResident(i, list, c.key, usable ? model : undefined));
        }
    reserveSeats(list, elementSeats(i, rows), current);
    return list;
}

export type ResidentEdit =
    | { kind: 'add'; model: string; character?: string }
    | { kind: 'pair'; choices: { model: string; character: string }[] }
    | { kind: 'owner' | 'remove'; role: string }
    | { kind: 'worker'; model?: string }
    | { kind: 'character'; role: string; character: string }
    | { kind: 'model'; role: string; model: string }
    | { kind: 'default'; model: string };

// One projection for both the roster and the existing model pickers. No writes to threads,
// sessions, access policy, proxy, billing identity or the catalog itself.
export function editResidents(
    i: Island,
    rows: ModelList,
    action: ResidentEdit,
    stand?: string,
): Partial<Island> {
    const list = residentRoster(i, rows, stand).slice();
    if (!list.length) return {};
    let workerModel = i.workerModel;
    const current = effectiveModel(i, rows);
    const listed = (model: string) => validRoute(model) && rows.some(m => m.model === model);
    const find = (model: string) => list.findIndex(r => r.model === model);
    const bind = (model: string, character?: string) => {
        if (!character || !characterKeys.includes(character) || find(model) >= 0) return false;
        const slot = list.findIndex(r => r.character === character);
        if (slot < 0) list.push(newResident(i, list, character, model));
        else if (list[slot].model === undefined) list[slot] = { ...list[slot], model };
        else return false;
        return true;
    };
    const pending = pendingLooks(i, rows, list);
    if (action.kind === 'pair') {
        if (!pending.length || pending.length !== action.choices.length) return {};
        for (const model of pending) {
            const choice = action.choices.find(c => c.model === model);
            if (!bind(model, choice?.character)) return {};
        }
        reserveSeats(list, elementSeats(i, rows), current);
        return { residents: list };
    }
    if (pending.length) return {};
    const index = 'role' in action ? list.findIndex(r => r.role === action.role) : -1;
    if ('role' in action && index < 0) return {};
    const promote = (at: number) => {
        // Do not let an implicit Flash become an alias of the newly appointed Pro.
        if (!list[0].model)
            list[0] = { ...list[0], model: listed(current) && find(current) < 0 ? current : undefined };
        list.unshift(...list.splice(at, 1));
    };
    switch (action.kind) {
        case 'worker':
        case 'add': {
            const model = action.model;
            if (action.kind === 'worker') workerModel = model;
            if (action.kind === 'add' && (!model || model === current || find(model) >= 0)) return {};
            if (!model || find(model) >= 0) break;
            if (!listed(model)) return {};
            const character =
                action.kind === 'add'
                    ? (action.character ?? autoCharacter(i, model, rows)?.key)
                    : suggest(i, list, model, rows);
            if (!bind(model, character)) return {};
            break;
        }
        case 'owner':
            if (!index || !list[index].model || !listed(list[index].model!)) return {};
            promote(index);
            break;
        case 'remove':
            if (!index) return {};
            if (workerModel === list[index].model) workerModel = undefined;
            list.splice(index, 1);
            break;
        case 'character':
            if (!characterKeys.includes(action.character) || list.some(r => r.character === action.character))
                return {};
            list[index] = { ...list[index], character: action.character };
            break;
        case 'default': {
            const at = find(action.model);
            if (at > 0) promote(at);
            else if (listed(action.model) && action.model !== current) {
                // The original default picker selects an owner; it must not silently redirect
                // a pinned speaker in a group, even to the same model on another account.
                const character = suggest(i, list, action.model, rows);
                if (!character) return {};
                list.push(newResident(i, list, character, action.model));
                promote(list.length - 1);
            } else list[0] = { ...list[0], model: action.model };
            break;
        }
        case 'model':
            if (!listed(action.model) || find(action.model) >= 0 || (index && action.model === current))
                return {};
            if (workerModel && workerModel === list[index].model) workerModel = action.model;
            list[index] = { ...list[index], model: action.model };
            break;
    }
    const model = list[0].model!;
    // An explicitly pinned worker on the old owner remains a separate route on a default change.
    if (workerModel && find(workerModel) < 0) {
        const character = suggest(i, list, workerModel, rows);
        if (!character) return {};
        list.push(newResident(i, list, character, workerModel));
    }
    return {
        residents: list,
        model,
        workerModel,
        effort:
            model === i.model || modelEfforts(i, modelEntry({ ...i, model }, rows, model)).includes(i.effort)
                ? i.effort
                : '',
    };
}
