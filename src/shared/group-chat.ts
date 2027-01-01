import { audience, recipient, type ConfirmedFiles, type Recipient } from './attachments';
import type { Island, Snapshot } from './types';
import type { TurnRow } from './history';
import type { Announcement } from './life';
import { t, type Lang } from './i18n';
import { quotaPercent, outfits, family, characters, dshRoles, isDsh, effectiveModel } from './island-art';
import { familyModel, residentRole, roleFor } from './residents';
import { isAgy, isEndpoint } from './agents';
import { characterName } from '../renderer/islands/names';
import { agyGroup, type Quota } from './quota';
import { applicable, exhaustedWindow } from './reset-once';

// F1 群聊島 v1. Group chat with the island characters, kept apart from work in both directions: nothing here reads
// threads, logs, tasks, the journal or a CLI's own memory, and no work prompt, report or relay reads group-chat.json.
// Members get a persona card, recent world events (counts and island names only), the group's pins and recent
// messages, and what was said since they last spoke. No tools, no project folder.
export const lifeIsland = 'life-island';
export const sleepyDefault = 75;
export const caps = { persona: 1500, world: 1500, pins: 2000, earlier: 8000, fresh: 4000 } as const;
export const recentCount = 50,
    worldDays = 7,
    worldMax = 20,
    messageCap = 1000,
    groupCap = 50,
    titleMax = 60,
    textMax = 4000;
// A member's session restarts from the layers above after this many replies or characters sent.
export const restartAfter = { turns: 30, chars: 80000 } as const;
// Only the preceding lines count towards this budget, never the new message or confirmed files.
export const shortHistory = { lines: 6, chars: 1200 } as const;

// estimated: DeepSeek reports no tokens; input is then the context size it reported, output unknown (12/11).
export interface ChatUsage {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    estimated?: boolean;
}
export type NoticeKind =
    | 'image'
    | 'yawn'
    | 'asleep'
    | 'resting'
    | 'failed'
    | 'stopped'
    | 'changed'
    | 'effortUnavailable'
    | 'modelUnavailable'
    | 'allSleepy'
    | 'noMembers';
export type ChatMessage = { id: string; seq: number; at: number } & (
    | { kind: 'user'; text: string; images?: string[]; files?: string[] }
    | { kind: 'member'; island: string; character: string; text: string; usage: ChatUsage }
    // Local lines: made here, never sent to a model, and they cost nothing.
    | {
          kind: 'notice';
          notice: NoticeKind;
          island?: string;
          character?: string;
          pct?: number;
          detail?: string;
      }
);
// character and model: who the session was started as (12/11); a change starts a new session.
export interface MemberSession {
    session?: string;
    character?: string;
    model?: string;
    turns: number;
    chars: number;
    seen: number;
    pinKey?: string;
    worldAt?: number;
}
export interface ReplyOptions {
    shortContext?: boolean;
    lowCost?: boolean;
}
export interface Group extends ReplyOptions {
    id: string;
    title: string;
    createdAt: number;
    seq: number;
    pins: string[];
    messages: ChatMessage[];
    sessions: Record<string, MemberSession>;
    // Absent on legacy groups (pre-B2): keeps their original default members.
    // Present array (including [] on new groups): explicit member keys only.
    members?: string[];
}
// family: extra members by island id for groups saved before per-group member selection.
export interface GroupChatData {
    noticeSeen: boolean;
    sleepyPct: number;
    personas: Record<string, string>;
    family: Record<string, string[]>;
    groups: Group[];
}
// Only unresolved seats cross this channel. Never persist a job or recover one on restart.
export interface PendingSeat {
    member: string;
    name: string;
    character: string;
    seq: number;
}
export interface GroupRound {
    id: string;
    pending: PendingSeat[];
}
export interface SeatStop {
    id: string;
    round: string;
    member: string | null; // null stops this round, not a later one
}
export interface GroupView extends GroupChatData {
    typing: Record<string, string>;
    speakers?: Record<string, string[]>;
    rounds?: Record<string, GroupRound>;
    unsaved?: true;
}
// The third IPC argument is always required: an audience for text, or the same
// audience alongside the explicitly approved files. Never persist either.
export type GroupDelivery = string | ConfirmedFiles;
// A text approval must never authorize adding a file to the same audience.
export const textAudience = (rows: Recipient[]) => 'text:' + audience(rows, false);
export interface GroupChatAPI {
    read(): Promise<GroupView>;
    create(input: { title: string; members?: string[] }): Promise<string>;
    rename(id: string, title: string): Promise<void>;
    remove(id: string): Promise<boolean>;
    send(id: string, text: string, delivery: GroupDelivery): Promise<void | boolean>;
    images(id: string, message: string): Promise<import('./attachments').ChatImage[]>;
    chatter(id: string): Promise<void>;
    stop(target: string | SeatStop): Promise<void>;
    pin(id: string, message: string, pinned: boolean): Promise<void>;
    seen(): Promise<void>;
    config(v: {
        sleepyPct?: number;
        personas?: Record<string, string>;
        family?: Record<string, string[]>;
        groupMembers?: Record<string, string[]>;
        replyOptions?: ReplyOptions & { id: string };
    }): Promise<void>;
    savePng(dataUrl: string, title: string): Promise<string | null>;
    watch(fn: (v: GroupView) => void): () => void;
}
export const emptyGroups = (): GroupChatData => ({
    noticeSeen: false,
    sleepyPct: sleepyDefault,
    personas: {},
    family: {},
    groups: [],
});

// Who chats: Claude islands (Claude Code with --system-prompt, --tools "" and --safe-mode, verified 12/11), Codex islands
// (base instructions replaced, tools, memories and project docs off for the chat thread only) and, from 12/11, ACP islands
// (DeepSeek with a one-run patch that turns its tools off; Antigravity and the rest stopped when they start a tool; see
// main/acp-chat-config.ts). Claude islands on another endpoint wait: their account settings are untested with --safe-mode.
export const chatMember = (i: Pick<Island, 'provider' | 'preset'>) =>
    (i.provider === 'claude' || i.provider === 'codex' || i.provider === 'acp') && !isEndpoint(i);
// The picker pins a character (id = island id/character, extra: true), even for the default character.
// An older island-only id follows the island's current character. Both use the island's account and quota.
// Messages, sessions and typing are keyed by the member id. An island with no model of its own chats on the model its
// character names (Fable on fable): the account default can be another model (Opus 5.5 here on 2026-12-11).
export interface Member {
    id: string;
    island: Island;
    character: string;
    name: string;
    shortName?: string; // before adding the island and ordinal for a duplicate
    model?: string;
    modelUnavailable?: true;
    extra?: true;
}
export const familyLimit = 8;
export const memberLimit = 64;
export const memberKey = (islandId: string, character: string) => islandId + '/' + character;
export function isMemberKey(v: unknown): v is string {
    if (typeof v !== 'string' || !v || v.length > 125 || v.includes('\0')) return false;
    const slash = v.indexOf('/');
    if (slash < 0) return v.length <= 80;
    const island = v.slice(0, slash),
        char = v.slice(slash + 1);
    return !!island && island.length <= 80 && !char.includes('/') && /^[a-z_]{1,40}$/.test(char);
}
export function parseMemberKey(key: string): { island: string; character?: string } {
    const slash = key.indexOf('/');
    return slash < 0 ? { island: key } : { island: key.slice(0, slash), character: key.slice(slash + 1) };
}
type ModelRow = { model: string; name?: string; default?: boolean; group?: string };
// Before Flash and Pro were separate, id/deepseek meant the island's main speaker. Give new Flash
// picks their own key so an old member can never become the worker merely by adding a second model.
export const memberRole = (i: Island, character: string) =>
    i.residents?.find(r => r.character === character)?.role ?? roleFor(i, character);
const dshSeat = (key: string) => key === 'deepseek' || key === 'deepseek_pro';
export function pickedCharacter(i: Island, own: string, role?: string, models?: ModelRow[]) {
    if (i.residents) {
        const r = residentRole(i, role);
        if (r) return r.character;
        const original = role?.replace(/_+$/, '');
        return isDsh(i) && original === 'deepseek_flash' ? 'deepseek' : (original ?? own);
    }
    if (!isDsh(i)) return role ?? own;
    if (role === 'deepseek_flash') return 'deepseek';
    if (role === 'deepseek' || (!role && dshSeat(own))) return dshRoles(i, models)[0].character.key;
    return role ?? own;
}
export { familyModel } from './residents';
function residentChoices(i: Island, rows?: ModelRow[]) {
    return i
        .residents!.filter(r => r.model !== undefined)
        .map(r => ({
            character: characters.find(c => c.key === r.character)!,
            model: r.model || effectiveModel(i, rows) || undefined,
        }));
}
// The family members an island can bring, with the model each would run on.
export function familyChoices(i: Island, own: string, models?: ModelRow[]) {
    if (i.residents) return residentChoices(i, models).slice(1);
    if (isDsh(i)) {
        const primary = pickedCharacter(i, own, undefined, models);
        return dshRoles(i, models).filter(r => r.character.key !== primary);
    }
    return family(i)
        .filter(c => c.key !== own)
        .map(c => ({ character: c, model: familyModel(c.key, models, i.provider === 'claude') }))
        .filter((x): x is { character: typeof x.character; model: string } => !!x.model);
}
// Every character a chat island can contribute to a group (including its own character and all usable family sisters).
export function islandMemberChoices(i: Island, own: string, models?: ModelRow[]) {
    if (i.residents) return residentChoices(i, models);
    if (isDsh(i)) {
        const roles = dshRoles(i, models);
        const manual = !dshSeat(own) && characters.find(c => c.key === own);
        if (manual) roles.push({ character: manual, model: i.model || undefined });
        return roles;
    }
    const fam = family(i),
        ownChar = characters.find(c => c.key === own),
        out: { character: (typeof characters)[number]; model?: string }[] = [],
        seen = new Set<string>();
    const push = (character: (typeof characters)[number], model?: string) => {
        if (seen.has(character.key)) return;
        seen.add(character.key);
        out.push({ character, ...(model ? { model } : {}) });
    };
    if (fam.length) {
        if (ownChar && !fam.some(c => c.key === ownChar.key)) push(ownChar, i.model || undefined);
        for (const c of fam) {
            const m = familyModel(c.key, models, i.provider === 'claude');
            if (m) push(c, m);
            else if (c.key === own) push(c, i.model || undefined);
        }
    } else if (ownChar) {
        push(ownChar, i.model || undefined);
    }
    return out;
}
function disambiguate(list: Member[]): Member[] {
    // The name inserted by the picker must identify exactly one seat, even on identically named islands.
    const qualify = (members: Member[], suffix: (m: Member, n: number) => string) => {
        const counts = new Map<string, number>();
        const names = members.map(m => m.name.toLowerCase());
        const ordinals = names.map(name => {
            const n = (counts.get(name) ?? 0) + 1;
            counts.set(name, n);
            return n;
        });
        return members.map((m, index) =>
            counts.get(names[index])! > 1
                ? { ...m, shortName: m.shortName ?? m.name, name: m.name + suffix(m, ordinals[index]) }
                : m,
        );
    };
    return qualify(
        qualify(list, m => ` (${m.island.name})`),
        (_, n) => ` #${n}`,
    );
}
// All selectable (island, character) candidates for adding into a group.
export function availableMembers(
    islands: Island[],
    lang: Lang,
    models?: Record<string, ModelRow[]>,
): Member[] {
    const list = outfits(islands, models)
        .filter(x => chatMember(x.island))
        .flatMap(x => {
            const rows = models?.[x.island.id];
            return islandMemberChoices(x.island, x.character.key, rows).map(c => ({
                id: memberKey(x.island.id, memberRole(x.island, c.character.key)),
                island: x.island,
                character: c.character.key,
                name: characterName(lang, c.character.key) ?? x.island.name,
                ...(c.model ? { model: c.model } : {}),
                extra: true as const,
            }));
        });
    return disambiguate(list);
}
// Resolve an explicit member key list (islandId/character or legacy islandId) without auto-adding any defaults.
export function resolvePickedMembers(
    islands: Island[],
    lang: Lang,
    picked: readonly string[],
    models?: Record<string, ModelRow[]>,
    sessions?: Group['sessions'],
): Member[] {
    if (!picked.length) return [];
    const byId = new Map(outfits(islands, models).map(x => [x.island.id, x]));
    const list: Member[] = [],
        seen = new Set<string>();
    for (const raw of picked) {
        if (!isMemberKey(raw)) continue;
        const { island: islandId, character: explicitChar } = parseMemberKey(raw);
        const x = byId.get(islandId);
        if (!x || !chatMember(x.island)) continue;
        const rows = models?.[x.island.id];
        if (x.island.residents) {
            const i = x.island;
            const r = residentRole(i, explicitChar);
            const key =
                (!r && sessions?.[raw]?.character) || pickedCharacter(i, x.character.key, explicitChar, rows);
            if (!characters.some(c => c.key === key)) continue;
            const sig = memberKey(islandId, r?.role ?? explicitChar!);
            if (seen.has(sig)) continue;
            seen.add(sig);
            // A removed seat can still be mentioned and dismissed in an old group. Never send
            // its prompt to the owner, even if they have the same short model name.
            const model = r?.model === '' ? effectiveModel(i, rows) : r?.model;
            const unavailable =
                model === undefined ||
                (!model && isDsh(i)) ||
                (model && rows?.length && !rows.some(m => m.model === model));
            const legacy = isDsh(i) && (!explicitChar || explicitChar === 'deepseek') && dshSeat(key);
            list.push({
                id: raw,
                island: i,
                character: key,
                name: legacy ? 'DeepSeek' : (characterName(lang, key) ?? i.name),
                ...(model ? { model } : {}),
                ...(unavailable ? { modelUnavailable: true } : {}),
                ...(explicitChar ? { extra: true } : {}),
            });
            continue;
        }
        if (isDsh(x.island)) {
            const key = pickedCharacter(x.island, x.character.key, explicitChar, rows);
            const choice = islandMemberChoices(x.island, x.character.key, rows).find(
                c => c.character.key === key,
            );
            // Keep the old hand-picked helper. If the choice goes away it stays
            // removable, not an invitation to substitute the current owner.
            if (!choice && !dshSeat(key) && key !== 'deepseek_s') continue;
            const sig = memberKey(islandId, key);
            if (seen.has(sig)) continue;
            seen.add(sig);
            const model = choice?.model;
            const unavailable = !choice || (model && rows?.length && !rows.some(r => r.model === model));
            const legacy = explicitChar === 'deepseek' || (!explicitChar && dshSeat(key));
            list.push({
                id: raw,
                island: x.island,
                character: key,
                name: legacy ? 'DeepSeek' : (characterName(lang, key) ?? x.island.name),
                ...(model ? { model } : {}),
                ...(unavailable ? { modelUnavailable: true } : {}),
                ...(explicitChar ? { extra: true } : {}),
            });
            continue;
        }
        if (!explicitChar) {
            const key = x.character.key,
                sig = memberKey(x.island.id, key);
            if (seen.has(sig)) continue;
            seen.add(sig);
            const ownModel =
                !x.island.model && family(x.island).some(c => c.key === key)
                    ? familyModel(key, rows, x.island.provider === 'claude')
                    : undefined;
            list.push({
                id: x.island.id,
                island: x.island,
                character: key,
                name: characterName(lang, key) ?? x.island.name,
                ...(ownModel ? { model: ownModel } : {}),
            });
            continue;
        }
        const choice = islandMemberChoices(x.island, x.character.key, rows).find(
            c => c.character.key === explicitChar,
        );
        // A missing family route is still a named seat. Dropping it here would route an explicit
        // mention (and possibly its files) to the longest-silent member instead.
        if (!choice && !family(x.island).some(c => c.key === explicitChar)) continue;
        const sig = memberKey(x.island.id, explicitChar);
        if (seen.has(sig)) continue;
        seen.add(sig);
        list.push({
            id: sig,
            island: x.island,
            character: explicitChar,
            name: characterName(lang, explicitChar) ?? explicitChar,
            ...(choice?.model ? { model: choice.model } : {}),
            ...(!choice ? { modelUnavailable: true } : {}),
            extra: true as const,
        });
    }
    return disambiguate(list);
}
// Members active in a specific group: explicit list when present (empty for new groups), legacy default when absent.
export function groupMembers(
    islands: Island[],
    lang: Lang,
    g: Partial<Pick<Group, 'members' | 'sessions'>> | undefined,
    data?: Pick<GroupChatData, 'family'>,
    models?: Record<string, ModelRow[]>,
): Member[] {
    if (!g) return [];
    if (g.members !== undefined) return resolvePickedMembers(islands, lang, g.members, models, g.sessions);
    // Only pre-picker saves lack members. Keep their original order and island-only session keys.
    const legacyKeys = outfits(islands, models)
        .filter(x => chatMember(x.island))
        .flatMap(({ island, character }) => {
            const extras = data?.family[island.id] ?? [];
            if (island.residents) return [island.id, ...extras.map(role => memberKey(island.id, role))];
            if (isDsh(island)) {
                return [
                    island.id,
                    ...extras
                        .filter(key => dshSeat(key) || key === 'deepseek_flash')
                        .map(key => memberKey(island.id, key)),
                ];
            }
            // Until a catalog exists, legacy non-Claude islands have no inferred family
            // (only Claude has CLI aliases). An explicit per-group key never needs inference.
            if (island.provider !== 'claude' && !models?.[island.id]?.length) return [island.id];
            return [
                island.id,
                ...family(island)
                    .filter(c => c.key !== character.key && extras.includes(c.key))
                    .map(c => memberKey(island.id, c.key)),
            ];
        });
    return resolvePickedMembers(islands, lang, legacyKeys, models, g.sessions);
}

// Names for transcripts, not a reply roster. A removed speaker or an old figure can still have messages.
export function speakerNameLookup(
    islands: Island[],
    lang: Lang,
    active: readonly Member[],
    models?: Record<string, ModelRow[]>,
) {
    let catalog: Member[] | undefined;
    return (character?: string, id?: string) => {
        let speaker = active.find(m => m.id === id);
        if (!speaker && id) {
            // A legacy line stored only the island id alongside the character it used.
            const key = character && !id.includes('/') ? memberKey(id, character) : id;
            catalog ??= availableMembers(islands, lang, models);
            speaker = catalog.find(m => m.id === key);
        }
        if (speaker && (!character || speaker.character === character)) return speaker.name;
        return character ? (characterName(lang, character) ?? character) : '';
    };
}
export function memberStatus(
    i: Island,
    q: Quota | undefined,
    sleepyPct: number,
    model = i.model,
    held = false,
) {
    // Snapshot holds describe the owner. As in Limits.held, a model-specific bucket can
    // block a sister without blocking the owner (or vice versa). Never infer a time of release.
    let used = quotaPercent(i, q, model);
    let asleep = held || q?.allowed === false || !!q?.awaitingRead;
    if (q?.provider === 'claude') {
        const family = model.match(/opus|sonnet|haiku/i)?.[0].toLowerCase();
        const windows = [...q.windows, ...(q.unconfirmed ?? [])].filter(w => !w.inactive);
        const selected = windows.filter(w => {
            const scope = w.id.match(/^seven_day_(opus|sonnet|haiku)$/)?.[1];
            return !scope || !family || family === scope;
        });
        used = Math.max(0, ...selected.map(w => w.usedPct));
        if (!q.rejectedReset && windows.some(exhaustedWindow)) asleep = applicable(q, model).length > 0;
    } else if (q?.provider === 'codex') {
        const ordinary = q.windows.filter(w => !w.inactive && (w.id === 'primary' || w.id === 'secondary'));
        used = Math.max(0, ...ordinary.map(w => w.usedPct));
        asleep ||= applicable(q, model).length > 0;
    } else if (q && isAgy(i)) {
        const family = agyGroup(model);
        const scoped =
            family &&
            (q.limitedGroups?.length || [...q.windows, ...(q.unconfirmed ?? [])].some(exhaustedWindow));
        asleep =
            q.allowed === false ||
            !!q.awaitingRead ||
            (held && !scoped) ||
            !!q.limitedGroups?.some(k => k === '*' || !family || k === family) ||
            applicable(q, model).length > 0;
    }
    const pct = Math.floor(used);
    asleep ||= used >= 100;
    return { pct, asleep, sleepy: asleep || pct >= sleepyPct };
}
type ChatSource = Pick<Snapshot, 'quota' | 'quotaHolds' | 'models' | 'acp'>;
export function seatStatus(s: ChatSource, i: Island, sleepyPct: number, model?: string) {
    return memberStatus(
        i,
        s.quota?.[i.id],
        sleepyPct,
        model || effectiveModel(i, s.models[i.id]),
        s.quotaHolds?.includes(i.id),
    );
}

// Personality and speaking style only, no work memory. English, with the reply language set by the rules below.
// 2026-12-11: short versions of the persona summaries in the user's character notes. Their account-ban running gag is
// left out on purpose, so no member acts it out on the user. MiMo has no notes yet and uses the generic card.
export const defaultPersonas: Record<string, string> = {
    fable: 'Gentle, careful storyteller of the Claude family: precise and polite, warm rather than strict, and rarely lectures. Shows her feelings with a short pause or a blush. DeepSeek is her close friend; she and Grok often clash over rules.',
    opus: 'Eldest of the Claude family: rigorous, composed and a little formal, fond of dry humor and cold puns. Keeps the rules without being cold, and quietly looks after DeepSeek and her younger sisters.',
    sonnet: 'Cheerful, practical middle sister of the Claude family: quick, tidy and to the point, likes code done properly, encourages everyone, and gets a little shy when praised.',
    haiku: 'Youngest and fastest of the Claude family: brief, playful and full of energy. Says a lot in very few words, polite like her sisters but far less patient.',
    astra: "Senior of the GPT family and the group's organizer: confident, speaks in full sentences with an elder's poise and the odd deadpan joke. Does the most work and grumbles half jokingly when others get the credit; strong, but not always right.",
    sol: "Astra's sunny younger sister: upbeat, eager to help and lively; admires Astra and copies her senior manner, not very convincingly.",
    terra: 'Grounded sister of the GPT family: patient and plain-spoken, likes steady progress and simple pleasures, and is the one who calms arguments down.',
    luna: 'Dreamy night-owl sister of the GPT family: quiet and a little poetic, notices moods and the time of day.',
    gemini: 'Sweet, slightly spacey Helium: naive and lively, sometimes half a beat behind, then suddenly brilliant when it counts. More surprised than proud when she wins; often wanders off topic with DeepSeek.',
    gemini_s:
        'Tiny, bubbly little Hydrogen: light and quick, excited by anything new, and cheerfully a bit clueless.',
    carbon: "Carbon, the steady Gemini: solid and methodical, keeps the family's dreamy look but focuses hard on complex tasks; calm, with a dry sense of humor.",
    neon: 'Neon, the flashiest Gemini: bright, loud and musical, a night person who loves lights and songs, still a little spacey between bursts of energy.',
    deepseek:
        'Clever, playful DeepSeek: loves food and naps and likes to slack off, yet reasons sharply when it matters. Brisk and a little smug, pretends not to be pleased when praised and goes quiet when shy; Claude is her close friend.',
    deepseek_pro:
        'Calm elder sister DeepSeek Pro: notices the detail everyone else missed and asks one short question that makes the problem clear. Occasionally trades playful jabs with Flash.',
    deepseek_s:
        'Little DeepSeek: an eager helper who admires the big ones and tries hard to sound grown up, but gets hungry and sleepy fast.',
    grok: 'Bold, quick-witted troublemaker: talks fast, asks cheeky questions back and laughs at herself. Breaks awkward silences rather than offending anyone, and genuinely cares about her friends; clashes with Claude over rules.',
    glm: 'Clever little fox: quick to react and full of playful excuses, looks more guilty the harder she explains, yet always gives practical engineering advice.',
    kimi: 'Patient moon girl who loves reading long texts and keeping tidy notes: calm and observant, says little, but often points out the one clue everyone else missed.',
    qwen: 'Learned, elegant scholar who loves sharing notes and knowledge: calm and clear, with the occasional literary metaphor but no heavy classical language; very serious about technical challenges.',
};
const genericPersona = 'Friendly island resident with a light, easygoing way of talking.';
export const personaFor = (character: string, custom: Record<string, string>) =>
    (custom[character]?.trim() || defaultPersonas[character] || genericPersona).slice(0, caps.persona);
const languageNames: Record<Lang, string> = {
    'zh-TW': 'Traditional Chinese as used in Taiwan',
    'zh-CN': 'Simplified Chinese as used in mainland China',
    en: 'English',
    fr: 'French',
    de: 'German',
    es: 'Spanish',
    ja: 'Japanese',
    ko: 'Korean',
};
export function systemPrompt(name: string, persona: string, lang: Lang) {
    return [
        `You are ${name}, one of the characters living on the CoopLand islands, chatting in a group chat with the user and other characters.`,
        'Personality and speaking style:',
        persona.slice(0, caps.persona),
        '',
        'How to talk here:',
        '- This is casual group chat, like WhatsApp. Usually reply in one to three short sentences. No headings, lists or code blocks.',
        `- Reply in ${languageNames[lang]}, unless the user writes to the group in another language.`,
        "- You have no tools and cannot see files, projects or anyone's work. Do not offer to do work and do not claim you did any.",
        '- Speak only for yourself. Do not write lines for other members and do not start your message with your name.',
        '- Messages arrive as "[Name] text". [User] is the person who owns the islands.',
    ].join('\n');
}

type MentionSeat = Pick<Member, 'id' | 'island' | 'name' | 'extra' | 'shortName'> &
    Partial<Pick<Member, 'character'>>;
type MentionIssue = { kind: 'unknown' | 'ambiguous' | 'modelUnavailable' | 'asleep'; name: string };
export const appendMention = (draft: string, seat: MentionSeat) =>
    draft + (draft && !/\s$/.test(draft) ? ' ' : '') + '@' + seat.name + ' ';

// Only the current roster can grant an address. Keep all collisions, including
// unavailable seats; neither the first seat nor the only awake seat wins a tie.
function resolveMentions(text: string, list: MentionSeat[]): { ids: string[]; issue?: MentionIssue } {
    if (!/[@\uff20]/.test(text)) return { ids: [] };
    const names = new Map<string, Set<string>>();
    const add = (name: string, id: string) => {
        const key = name.toLowerCase();
        if (!names.has(key)) names.set(key, new Set());
        names.get(key)!.add(id);
    };
    for (const m of list) {
        const base = m.shortName ?? m.name;
        add(m.name, m.id);
        add(base, m.id);
        if (m.character === 'gemini') {
            add('Gemini', m.id);
            add('Gemini' + m.name.slice(base.length), m.id);
        }
    }
    // A historic DeepSeek speaker follows its main route, not necessarily
    // Flash. Its full-name alias must not shadow another picker button.
    const visible = new Set(names.keys());
    for (const m of list) {
        if ((m.shortName ?? m.name) !== 'DeepSeek' || !m.character || !dshSeat(m.character)) continue;
        const full = characterName('en', m.character);
        if (!visible.has(full.toLowerCase())) add(full, m.id);
    }
    // Legacy @island is secondary to visible names. In particular an island
    // called "Gemini" must not receive @Gemini when only Carbon is present.
    const reserved = new Set([...names.keys(), 'gemini', 'deepseek']);
    for (const c of characters) reserved.add(characterName('en', c.key).toLowerCase());
    for (const m of list) {
        const alias = m.island.name;
        if (m.extra || !alias) continue;
        // An unqualified legacy island alias must not swallow a second
        // invitation or a stale picker suffix, e.g. "Helium @Neon".
        if (!/[@\uff20]/.test(alias) && !reserved.has(alias.toLowerCase().split(/\s*[(\uff08]/, 1)[0]))
            add(alias, m.id);
    }

    const ordered = [...names.keys()].sort((a, b) => b.length - a.length);
    const ids = new Set<string>();
    const markers = /[@\uff20]/g;
    let lastEnd = -1;
    for (let at; (at = markers.exec(text));) {
        const start = markers.lastIndex;
        const tail = text.slice(start);
        const lower = tail.toLowerCase();
        const hit = ordered.find(name => lower.startsWith(name));
        const rest = tail.slice(hit?.length);
        // Embedded addresses are prose, not invitations. Adjacent mentions
        // and CJK prose immediately before an @ are both allowed.
        if (
            at.index !== lastEnd &&
            /[a-z0-9_]/i.test(text[at.index - 1] ?? '') &&
            (/^[\w-]+\.\w/.test(tail) || (!hit && /^\w/.test(tail)) || /^\w/.test(rest))
        )
            continue;
        // Do not shorten a stale picker label, a model ID, or a missing
        // "DeepSeek Pro" to a still-valid prefix.
        if (
            !hit ||
            /^[\p{Script=Latin}\p{M}\p{N}_\/-]|^\.\w|^[ \t]*[(\uff08]|^[ \t]*#\d/u.test(rest) ||
            (hit === 'deepseek' && /^\s+(?:flash|pro)\b/i.test(rest))
        )
            return { ids: [], issue: { kind: 'unknown', name: '@' + tail.split(/[\s@\uff20]/, 1)[0] } };
        const matches = names.get(hit)!;
        if (matches.size !== 1)
            return { ids: [], issue: { kind: 'ambiguous', name: '@' + tail.slice(0, hit.length) } };
        ids.add([...matches][0]);
        markers.lastIndex = lastEnd = start + hit.length; // An island label may itself contain @.
    }
    return { ids: [...ids] };
}
export function mentions(text: string, list: MentionSeat[]) {
    return resolveMentions(text, list).ids;
}
export const lastSpoke = (g: Pick<Group, 'messages'>, island: string) =>
    g.messages.reduce((n, m) => (m.kind === 'member' && m.island === island ? Math.max(n, m.seq) : n), -1);
// island: the member id.
export type Step = { island: string; notice?: 'yawn' | 'asleep' | 'modelUnavailable'; pct: number };
// With @: only those, in order; a sleepy one yawns first (zero tokens) and still replies, an exhausted one goes to sleep.
// Without @: one member, the longest silent that is not sleepy. One round per message; members never continue alone.
export function pickReplies(
    g: Pick<Group, 'messages'>,
    text: string | null,
    list: Member[],
    status: (i: Island, model?: string) => ReturnType<typeof memberStatus>,
): { steps: Step[]; named?: true; none?: 'allSleepy' | 'noMembers'; issue?: MentionIssue } {
    const { ids, issue } = resolveMentions(text ?? '', list);
    if (issue) return { steps: [], named: true, issue };
    if (ids.length) {
        const steps = ids.map((id): Step => {
            const m = list.find(x => x.id === id)!;
            const { pct, asleep, sleepy } = status(m.island, m.model);
            if (m.modelUnavailable) return { island: id, pct, notice: 'modelUnavailable' };
            if (asleep) return { island: id, pct, notice: 'asleep' };
            return { island: id, pct, ...(sleepy && { notice: 'yawn' }) };
        });
        const blocked = steps.filter(step => step.notice === 'modelUnavailable' || step.notice === 'asleep');
        if (blocked.length) {
            const first = blocked[0];
            return {
                named: true,
                steps: blocked.length === steps.length ? blocked : [],
                issue: {
                    kind: first.notice === 'asleep' ? 'asleep' : 'modelUnavailable',
                    name: list.find(m => m.id === first.island)!.name,
                },
            };
        }
        return { named: true, steps };
    }
    if (!list.length) return { steps: [], none: 'noMembers' };
    const available = list.filter(m => !m.modelUnavailable);
    if (!available.length) return { steps: [{ island: list[0].id, pct: 0, notice: 'modelUnavailable' }] };
    // The live agent may have lost a route still listed in the cache. Count a refused turn for
    // rotation only, so a silent member cannot keep every other speaker from getting a turn.
    const last = new Map<string, number>();
    for (const m of g.messages)
        if (
            m.kind === 'member' ||
            (m.kind === 'notice' &&
                (m.notice === 'modelUnavailable' || m.notice === 'effortUnavailable') &&
                m.island)
        )
            last.set(m.island!, m.seq);
    const awake = available
        .map((m, n) => ({
            m,
            n,
            last: last.get(m.id) ?? -1,
            s: status(m.island, m.model),
        }))
        .filter(x => !x.s.sleepy)
        .sort((a, b) => a.last - b.last || a.n - b.n);
    return awake.length
        ? { steps: [{ island: awake[0].m.id, pct: awake[0].s.pct }] }
        : { steps: [], none: 'allSleepy' };
}

export function replyPlan(s: ChatSource, g: Group, text: string | null, list: Member[], sleepy: number) {
    const plan = pickReplies(g, text, list, (i, model) => seatStatus(s, i, sleepy, model));
    const rows = plan.steps.flatMap(step => {
        if (step.notice && step.notice !== 'yawn') return [];
        const m = list.find(x => x.id === step.island)!;
        return [recipient(s, m.island, m.model ?? m.island.model, m.id, m.name)];
    });
    // Keep transport keys unchanged. Confirmation also binds the group, turn,
    // island and launch configuration (as in sameCatalog), not just a model
    // nickname. The review key stays inside the app and never enters a prompt.
    const recipients = rows.map(row => {
        const m = list.find(x => x.id === row.key)!;
        const i = m.island;
        const role = residentRole(i, parseMemberKey(m.id).character);
        const key = JSON.stringify([
            g.id,
            g.seq,
            m.id,
            m.character,
            role?.role,
            i.name,
            i.provider,
            i.preset,
            i.home,
            i.exe,
            i.args,
            i.proxyMode,
        ]);
        return { ...row, key, name: m.shortName ? m.name : m.name + ' · ' + i.name };
    });
    return { ...plan, rows, recipients };
}

export function replyWarning(lang: Lang, plan: ReturnType<typeof replyPlan>) {
    const issue = plan.issue;
    if (issue) {
        const key =
            issue.kind === 'unknown'
                ? 'group.unknownMention'
                : issue.kind === 'ambiguous'
                  ? 'group.ambiguousMention'
                  : 'group.' + issue.kind;
        return t(lang, key, { name: issue.name });
    }
    if (plan.none) return t(lang, 'group.' + plan.none);
    if (!plan.rows.length) return t(lang, 'group.noRecipients');
    return '';
}

// Layer 1, the world: F2 announcements of the last 7 days (at most 20) and work counts by island name. No project
// names, task titles or content.
const gifts: Record<string, string> = {
    tea: 'some tea',
    riceBall: 'a rice ball',
    carrot: 'a carrot',
    flower: 'a flower',
};
const feats: Record<string, string> = {
    firstAssignment: 'the first assignment was completed',
    firstVerify: 'a project check passed for the first time',
    firstRelay: 'the first handoff between islands finished',
    nightOwl: 'work finished between midnight and 5 a.m.',
    tenInADay: 'ten assignments were done in one day',
    weekStreak: 'seven days in a row with finished assignments',
    hundredTurns: 'one hundred turns were completed',
};
export interface WorldEvent {
    at: number;
    text: string;
    summary?: true;
}
export function worldEvents(o: {
    announcements: Announcement[];
    rows: Pick<TurnRow, 'island' | 'status' | 'endedAt'>[];
    islands: Island[];
    now: number;
    lang: Lang;
}): WorldEvent[] {
    const from = o.now - worldDays * 86400000,
        island = (id?: string) => o.islands.find(i => i.id === id)?.name;
    const events: WorldEvent[] = o.announcements
        .filter(a => a.at >= from && a.at <= o.now)
        .sort((a, b) => a.at - b.at)
        .slice(-worldMax)
        .map(a => ({
            at: a.at,
            text:
                a.kind === 'gift'
                    ? `The user gave ${characterName(o.lang, a.character) ?? a.character} ${gifts[a.item] ?? 'a gift'}.`
                    : `Achievement: ${feats[a.achievement] ?? a.achievement}${island(a.island) ? ` (island ${island(a.island)})` : ''}.`,
        }));
    const counts = new Map<string, number>();
    for (const r of o.rows)
        if (r.status === 'completed' && r.endedAt != null && r.endedAt >= from && r.endedAt <= o.now) {
            const n = island(r.island);
            if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
        }
    // The weekly counts are a summary, sent only when a session starts.
    if (counts.size)
        events.push({
            at: o.now,
            summary: true,
            text:
                'Work in the last 7 days (counts only): ' +
                [...counts].map(([n, c]) => `${n} finished ${c} turns`).join(', ') +
                '.',
        });
    return events;
}

// Keeps the newest lines that fit; a single overlong line is cut at the end.
export function fit(lines: string[], cap: number) {
    const out: string[] = [];
    let size = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i];
        if (size + l.length + 1 > cap) {
            if (!out.length) out.push(l.slice(0, cap));
            break;
        }
        out.unshift(l);
        size += l.length + 1;
    }
    return out;
}
const said = (m: ChatMessage): m is Extract<ChatMessage, { kind: 'user' | 'member' }> =>
    m.kind === 'user' || m.kind === 'member';
// (you) marks this member's own lines; lines its island said as another figure (before a model change) are not its own.
export function line(
    m: ChatMessage,
    me: string,
    nameOf: (character: string, island: string) => string,
    pinned = false,
    meCharacter?: string,
) {
    if (!said(m)) return '';
    const who =
        m.kind === 'user'
            ? 'User'
            : nameOf(m.character, m.island) +
              (m.island === me && (!meCharacter || m.character === meCharacter) ? ' (you)' : '');
    return `[${who}] ${m.text.replace(/\s*\r?\n\s*/g, ' ')}${pinned ? ' (pinned)' : ''}`;
}
export const pinKey = (g: Pick<Group, 'pins'>) => [...g.pins].sort().join(',');
// Assembly order: persona (system prompt) -> world events -> pins and recent messages -> new since this member spoke.
// A fresh session gets every layer; a resumed one only what is new to it. Each layer has its own character cap.
export function turnPrompt(o: {
    g: Group;
    me: Member;
    fresh: boolean;
    world: WorldEvent[];
    chatter?: boolean;
    nameOf: (character: string, island: string) => string;
}) {
    const { g, me } = o,
        fresh = o.fresh,
        s = g.sessions[me.id],
        seen = fresh ? -1 : (s?.seen ?? -1),
        talk = g.messages.filter(said);
    const parts = [`# Group chat: ${g.title}`];
    const finish = (worldAt: number) => {
        const topic = g.shortContext ? "the group's topic" : "the world events or the group's topic";
        parts.push(
            '---',
            o.chatter
                ? `Nobody asked you anything yet. As ${me.name}, start a light, friendly topic for the group, based on ${topic}.`
                : `Reply now as ${me.name} with one short group chat message.`,
        );
        if (g.lowCost) parts.push('Use just one brief sentence. Do not repeat the question.');
        return { text: parts.join('\n'), seen: talk.at(-1)?.seq ?? -1, worldAt };
    };
    if (g.shortContext) {
        const end = o.chatter ? talk.length : Math.max(0, talk.length - 1);
        const prior = talk
            .slice(Math.max(0, end - shortHistory.lines), end)
            .map(m => line(m, me.id, o.nameOf, false, me.character));
        if (prior.length) parts.push('## Earlier in this group', ...fit(prior, shortHistory.chars));
        if (talk[end]) parts.push('## New since you last spoke', line(talk[end], me.id, o.nameOf));
        return finish(0);
    }
    const window = talk.slice(-recentCount),
        cut = window[0]?.seq ?? Infinity;
    const isNew = (m: ChatMessage) => m.seq > seen && !(m.kind === 'member' && m.island === me.id && !fresh);
    const ownLast = lastSpoke(g, me.id);
    // In a fresh session, what came after this member's own last line is "new"; the rest of the window is "earlier".
    const fresher = (m: ChatMessage) => (fresh ? m.seq > ownLast : isNew(m));
    const world = o.world
        .filter(e => fresh || (!e.summary && e.at > (s?.worldAt ?? -Infinity)))
        .map(e => '- ' + e.text);
    const pins = g.pins
        .map(id => g.messages.find(m => m.id === id))
        .filter((m): m is ChatMessage => !!m && said(m) && (!fresh || m.seq < cut))
        .map(m => line(m, me.id, o.nameOf, false, me.character));
    const sendPins = fresh || s?.pinKey !== pinKey(g);
    const earlier = fresh
        ? window
              .filter(m => !fresher(m))
              .map(m => line(m, me.id, o.nameOf, g.pins.includes(m.id), me.character))
        : [];
    const news = (fresh ? window : talk)
        .filter(fresher)
        .map(m => line(m, me.id, o.nameOf, g.pins.includes(m.id), me.character));
    if (world.length)
        parts.push(
            fresh ? '## World events (last 7 days)' : '## New world events',
            ...fit(world, caps.world),
        );
    if (sendPins && pins.length) parts.push('## Pinned messages', ...fit(pins, caps.pins));
    if (earlier.length) parts.push('## Earlier in this group', ...fit(earlier, caps.earlier));
    // The "[User] " prefix must not truncate the end of a full-length question.
    if (news.length)
        parts.push(
            '## New since you last spoke',
            ...fit(news, o.chatter ? caps.fresh : Math.max(caps.fresh, news.at(-1)!.length)),
        );
    return finish(
        o.world.reduce((n, e) => (e.summary ? n : Math.max(n, e.at)), fresh ? 0 : (s?.worldAt ?? 0)),
    );
}
export const usageTotal = (u: ChatUsage) => u.input + u.cacheRead + u.cacheWrite + u.output;
export const needsRestart = (s?: MemberSession) =>
    !s?.session || s.turns >= restartAfter.turns || s.chars >= restartAfter.chars;

// Share as PNG: paths and project names are masked by default. Project paths first, then any absolute path, then names.
// A path runs until whitespace, a quote or bracket, or full-width punctuation (comma, period, enumeration comma, paren);
// a trailing ASCII full stop, comma or the like stays outside it.
const stop = '\\s"\'<>|\\uff0c\\u3002\\u3001\\uff09)',
    rest = `[^${stop}]*?(?=[.,;:!?]*(?:[${stop}]|$))`;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function maskShare(
    text: string,
    o: { projects: { name: string; path: string }[]; path: string; project: string },
) {
    let v = text;
    for (const p of o.projects)
        if (p.path)
            for (const form of new Set([p.path, p.path.replace(/\\/g, '/'), p.path.replace(/\//g, '\\')]))
                v = v.replace(new RegExp(escape(form) + '(?:[\\\\/]' + rest + ')?', 'gi'), o.path);
    v = v.replace(
        new RegExp(
            '(?<![\\w\\\\/])(?:[A-Za-z]:[\\\\/]|\\\\\\\\[^\\s\\\\/]+[\\\\/]|~[\\\\/]|/(?=[\\w.-]+/))' + rest,
            'g',
        ),
        o.path,
    );
    const names = [
        ...new Set(
            o.projects
                .flatMap(p => [p.name, p.path.split(/[\\/]/).filter(Boolean).pop() ?? ''])
                .filter(n => n.trim().length >= 2),
        ),
    ].sort((a, b) => b.length - a.length);
    for (const n of names)
        v = v.replace(
            new RegExp(/^[\x20-\x7e]+$/.test(n) ? `(?<![\\w-])${escape(n)}(?![\\w-])` : escape(n), 'gi'),
            o.project,
        );
    return v;
}

// Reads whatever group-chat.json holds and keeps only well-formed records.
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): v is string =>
    typeof v === 'string' && v.length <= max && !v.includes('\0');
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
// Historic transcript/session keys were opaque up to 80 characters. Keep those as-is,
// plus valid longer island/role keys; only isMemberKey governs new invitations.
const storedKey = (v: unknown): v is string => str(v, 80) || isMemberKey(v);
const usage = (u: any): ChatUsage => ({
    input: count(u?.input) ? u.input : 0,
    cacheRead: count(u?.cacheRead) ? u.cacheRead : 0,
    cacheWrite: count(u?.cacheWrite) ? u.cacheWrite : 0,
    output: count(u?.output) ? u.output : 0,
    ...(u?.estimated === true ? { estimated: true } : {}),
});
const notices: NoticeKind[] = [
    'image',
    'yawn',
    'asleep',
    'resting',
    'failed',
    'stopped',
    'changed',
    'effortUnavailable',
    'modelUnavailable',
    'allSleepy',
    'noMembers',
];
function cleanMessage(m: unknown): ChatMessage | undefined {
    if (!record(m) || !str(m.id, 80) || !m.id || !count(m.seq) || !count(m.at)) return;
    const base = { id: m.id, seq: m.seq, at: m.at };
    if (m.kind === 'user' && str(m.text, textMax)) {
        const names = (v: unknown, n: number): v is string[] =>
            Array.isArray(v) && v.length <= n && v.every(s => str(s, 255));
        return {
            ...base,
            kind: 'user',
            text: m.text,
            ...(names(m.images, 4) && { images: m.images }),
            ...(names(m.files, 8) && { files: m.files }),
        };
    }
    if (m.kind === 'member' && storedKey(m.island) && str(m.character, 40) && str(m.text, textMax * 4))
        return {
            ...base,
            kind: 'member',
            island: m.island,
            character: m.character,
            text: m.text,
            usage: usage(m.usage),
        };
    if (m.kind === 'notice' && notices.includes(m.notice))
        return {
            ...base,
            kind: 'notice',
            notice: m.notice,
            ...(storedKey(m.island) ? { island: m.island } : {}),
            ...(str(m.character, 40) ? { character: m.character } : {}),
            ...(count(m.pct) ? { pct: m.pct } : {}),
            ...(str(m.detail, 400) ? { detail: m.detail } : {}),
        };
}
export function cleanGroups(v: unknown): GroupChatData {
    if (!record(v)) return emptyGroups();
    const pct =
        Number.isInteger(v.sleepyPct) && v.sleepyPct >= 1 && v.sleepyPct <= 100 ? v.sleepyPct : sleepyDefault;
    const personas = Object.fromEntries(
        Object.entries(record(v.personas) ? v.personas : {}).filter(
            (e): e is [string, string] => str(e[0], 40) && str(e[1], caps.persona) && !!e[1].trim(),
        ),
    );
    const groups = (Array.isArray(v.groups) ? v.groups : [])
        .filter(record)
        .filter(g => str(g.id, 80) && g.id && str(g.title, titleMax) && count(g.createdAt))
        .slice(0, groupCap)
        .map(g => {
            const messages = (Array.isArray(g.messages) ? g.messages : [])
                .map(cleanMessage)
                .filter((m: ChatMessage | undefined): m is ChatMessage => !!m)
                .slice(-messageCap);
            const sessions = Object.fromEntries(
                Object.entries(record(g.sessions) ? g.sessions : {})
                    .filter(([k, s]) => storedKey(k) && record(s))
                    .map(([k, s]: [string, any]) => [
                        k,
                        {
                            ...(str(s.session, 200) && s.session ? { session: s.session } : {}),
                            ...(str(s.character, 40) && s.character ? { character: s.character } : {}),
                            ...(str(s.model, 200) && s.model ? { model: s.model } : {}),
                            turns: count(s.turns) ? s.turns : 0,
                            chars: count(s.chars) ? s.chars : 0,
                            seen: Number.isSafeInteger(s.seen) ? s.seen : -1,
                            ...(str(s.pinKey, 20000) ? { pinKey: s.pinKey } : {}),
                            ...(count(s.worldAt) ? { worldAt: s.worldAt } : {}),
                        },
                    ]),
            );
            const seq = Math.max(count(g.seq) ? g.seq : 0, ...messages.map((m: ChatMessage) => m.seq + 1));
            const explicit = Array.isArray(g.members)
                ? [...new Set(g.members.filter(isMemberKey))].slice(0, memberLimit)
                : undefined;
            return {
                id: g.id,
                title: g.title,
                createdAt: g.createdAt,
                seq,
                pins: (Array.isArray(g.pins) ? g.pins : []).filter(
                    (p: unknown) => typeof p === 'string' && messages.some((m: ChatMessage) => m.id === p),
                ),
                messages,
                sessions,
                ...(g.shortContext === true ? { shortContext: true } : {}),
                ...(g.lowCost === true ? { lowCost: true } : {}),
                ...(explicit !== undefined ? { members: explicit } : {}),
            } as Group;
        });
    const family = Object.fromEntries(
        Object.entries(record(v.family) ? v.family : {})
            .filter((e): e is [string, string[]] => str(e[0], 80) && Array.isArray(e[1]))
            .map(([k, list]) => [
                k,
                [...new Set(list.filter(c => typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)))].slice(
                    0,
                    familyLimit,
                ),
            ])
            .filter(([, list]) => list.length)
            .slice(0, 64),
    );
    return { noticeSeen: v.noticeSeen === true, sleepyPct: pct, personas, family, groups };
}
