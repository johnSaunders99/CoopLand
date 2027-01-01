import { applyWork, changesWork, replayWork, type WorkItem } from '../shared/work';
import { BurstJournal } from './burst-journal';
import { streaming } from './stream-pump';
import { readRemovedLedger } from './removed-ledger';
import { validVerify } from '../shared/verify';
import { pendingRemovals, removalPending, themes, textSizes } from '../shared/types';
import { appendLog } from '../shared/log-memory';
import type { Thread } from '../shared/types';
import { history, type TurnRow } from '../shared/history';
import { removalFiles } from './thread-files';
import { imageDiagnostic } from './providers/image-input';
import { agentFor, allowedLevel, effortChoices, effortName, isEndpoint, scopedAcp } from '../shared/agents';
import { characterKeys, themeKeys, roomKeys } from '../shared/island-art';
import { migrateState } from '../shared/i18n/legacy';
import { pickLanguage } from '../shared/i18n/system';
import { tr, type Lang, languages, t, setLanguage, fields, msg, concat } from '../shared/i18n';
import { checkpointDefaults } from '../shared/checkpoints';
import { budgets, validCap, quotaDefaults } from '../shared/quota';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { replaceDisposable, writeJson } from './durable-write';
import fs from 'node:fs';
import path from 'node:path';
import { extraLimit } from '../shared/extra';
import {
    quietDefaults,
    notifyDefaults,
    efforts,
    type Island,
    type ModelList,
    type Snapshot,
    type Settings,
    type Options,
    type Event,
    type State,
} from '../shared/types';
import {
    collabDefaults,
    DELEGATION_RETENTION_MS,
    retainedDelegation,
    type DelegationRequest,
} from '../shared/collab';
import { formerLooks, validResidents, validRoute } from '../shared/residents';
import { validProxyMode } from '../shared/cli-proxy';
export const uuid = () => randomUUID();
export const id = (v: unknown): v is string =>
    typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
export function check(v: unknown, m = tr('store.invalidArgument')): asserts v {
    if (!v) throw Error(m);
}
// Distinguish a failed commit from a validation error in the same transaction.
// Local callers keep diagnostics; an MCP execution must never return the cause.
export class BoardSaveError extends Error {}
export function saveBoard(db: Store) {
    try {
        db.save();
    } catch (cause) {
        throw new BoardSaveError(cause instanceof Error ? cause.message : 'save_failed', { cause });
    }
}
export const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.length <= max && !v.includes('\0');
const only = (v: unknown, fields: string[]) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => fields.includes(k));
const location = (s: unknown) => typeof s === 'string' && text(s, 4096) && (!s || path.isAbsolute(s));
// Only the renderer's 48 x 48 PNG thumbnail, never a URL, SVG, or original file path.
const sidebarIconValue = (v: unknown): v is string =>
    v === 'resident' ||
    (typeof v === 'string' &&
        v.length <= 16384 &&
        /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAw[A-Za-z0-9+/]+={0,2}$/.test(v));
export function sameCatalog(prev: Island, next?: Island) {
    return (
        next &&
        next.provider === prev.provider &&
        next.preset === prev.preset &&
        next.home === prev.home &&
        next.exe === prev.exe &&
        JSON.stringify(next.args) === JSON.stringify(prev.args)
    );
}
export function validIsland(i: Island, models?: ModelList, saved?: Island) {
    const same = saved && sameCatalog(saved, i);
    // A refreshed catalog can retire a saved option. Don't block unrelated edits (language,
    // tray, etc.) or silently erase the setting. New defaults and all requests are checked.
    const retained = same && saved.model === i.model && saved.effort === i.effort;
    const list = saved && !same ? undefined : models;
    check(
        only(i, [
            'id',
            'name',
            'provider',
            'args',
            'exe',
            'home',
            'model',
            'effort',
            'idleMinutes',
            'quietMinutes',
            'turnBudget',
            'character',
            'sidebarIcon',
            'theme',
            'room',
            'preset',
            'purpose',
            'defaultPermission',
            'defaultMode',
            'workerModel',
            'residents',
            'workerMemory',
            'proxyMode',
        ]) &&
            (i.proxyMode === undefined || validProxyMode(i.proxyMode)) &&
            (!i.residents || !saved || same) &&
            validResidents(i, list, saved) &&
            (i.workerModel === undefined ||
                (validRoute(i.workerModel) &&
                    (!saved ||
                        (same &&
                            (saved.workerModel === i.workerModel ||
                                list?.some(m => m.model === i.workerModel)))))) &&
            (i.workerMemory === undefined ||
                (typeof i.workerMemory === 'boolean' &&
                    (i.provider === 'codex' || i.provider === 'claude'))) &&
            (i.defaultPermission === undefined ||
                (i.provider !== 'acp' && ['read', 'ask', 'full'].includes(i.defaultPermission))) &&
            (i.defaultMode === undefined ||
                // DeepSeek Harness has no ACP modes: its only default is Turbo.
                (i.provider === 'acp' &&
                    text(i.defaultMode, 200) &&
                    (i.preset !== 'dsh' || i.defaultMode === 'turbo'))) &&
            (i.purpose === undefined || text(i.purpose, 300)) &&
            (i.preset === undefined ||
                agentFor(i.preset)?.kind === (isEndpoint(i) ? 'claude-endpoint' : i.provider)) &&
            (i.character === undefined || i.character === '' || characterKeys.includes(i.character)) &&
            (i.sidebarIcon === undefined || sidebarIconValue(i.sidebarIcon)) &&
            (i.room === undefined || i.room === '' || roomKeys.includes(i.room)) &&
            (i.theme === undefined || i.theme === '' || themeKeys.includes(i.theme)) &&
            only(i.turnBudget, efforts) &&
            efforts.every(k => validCap(i.turnBudget?.[k])) &&
            only(i.quietMinutes, efforts) &&
            efforts.every(
                k =>
                    Number.isInteger(i.quietMinutes[k]) && i.quietMinutes[k] >= 1 && i.quietMinutes[k] <= 240,
            ) &&
            id(i.id) &&
            ['codex', 'claude', 'acp'].includes(i.provider) &&
            Array.isArray(i.args) &&
            (i.provider === 'acp'
                ? i.home === '' &&
                  (i.exe !== '' || (i.preset ? !!agentFor(i.preset)?.bin : i.args[0] === 'acp')) &&
                  i.args.length <= 16 &&
                  i.args.every(a => text(a, 200) && !a.includes('--dangerously-skip-permissions'))
                : !i.args.length) &&
            text(i.name, 80) &&
            i.name.trim() &&
            location(i.exe) &&
            (!i.exe || process.platform !== 'win32' || /\.(?:exe|cmd|bat)$/i.test(i.exe)) &&
            (isEndpoint(i) || location(i.home)) &&
            text(i.model, 150) &&
            (i.effort === '' ||
                (effortName(i.effort) && (retained || effortChoices(i, list).includes(i.effort)))) &&
            Number.isInteger(i.idleMinutes) &&
            i.idleMinutes >= 1 &&
            i.idleMinutes <= 1440,
        tr('store.invalidIslandSettings'),
    );
}
export function validSettings(s: Settings, models?: Snapshot['models'], previous?: Settings) {
    check(
        languages.includes(s.language) &&
            typeof s.onboarded === 'boolean' &&
            ['island', 'agent'].includes(s.mode) &&
            only(s, [
                'onboarded',
                'mode',
                'language',
                'rawDays',
                'islands',
                'notify',
                'loopRepeats',
                'quota',
                'prices',
                'budgetAction',
                'checkpoints',
                'islandView',
                'float',
                'collab',
                'appearance',
            ]) &&
            only(s.islandView, ['scale']) &&
            (s.appearance === undefined ||
                (only(s.appearance, ['theme', 'textSize']) &&
                    themes.includes(s.appearance.theme) &&
                    textSizes.includes(s.appearance.textSize))) &&
            [1, 2, 3].includes(s.islandView.scale) &&
            ['stop', 'warn'].includes(s.budgetAction!) &&
            only(s.quota, Object.keys(quotaDefaults)) &&
            typeof s.quota?.alerts === 'boolean' &&
            typeof s.quota?.autoResume === 'boolean' &&
            text(s.quota?.resumeText, 2000) &&
            s.quota.resumeText.trim() &&
            Array.isArray(s.prices) &&
            new Set(s.prices.map(p => p?.id)).size === s.prices.length &&
            s.prices.every(
                p =>
                    only(p, ['id', 'provider', 'model', 'input', 'output', 'cacheRead', 'cacheWrite']) &&
                    id(p.id) &&
                    ['any', 'codex', 'claude', 'acp'].includes(p.provider) &&
                    text(p.model, 150) &&
                    /^[^*]*\*?$/.test(p.model) &&
                    p.model.trim() &&
                    [p.input, p.output, p.cacheRead, p.cacheWrite].every(
                        n => Number.isFinite(n) && n >= 0 && n <= 10000 && Number(n.toFixed(6)) === n,
                    ),
            ) &&
            Number.isInteger(s.loopRepeats) &&
            s.loopRepeats >= 2 &&
            s.loopRepeats <= 20 &&
            only(s.notify, Object.keys(notifyDefaults)) &&
            Object.keys(notifyDefaults).every(
                k => typeof s.notify[k as keyof Settings['notify']] === 'boolean',
            ) &&
            Array.isArray(s.islands) &&
            s.islands.length > 0 &&
            s.islands.length <= 64 &&
            Number.isInteger(s.rawDays) &&
            s.rawDays >= 0 &&
            s.rawDays <= 3650,
        tr('store.invalidSettings'),
    );
    const b = s.collab ?? collabDefaults;
    check(
        only(b, Object.keys(collabDefaults)) &&
            typeof b.enabled === 'boolean' &&
            typeof b.nested === 'boolean' &&
            typeof b.autoResume === 'boolean' &&
            Number.isInteger(b.maxWorkers) &&
            b.maxWorkers >= 1 &&
            b.maxWorkers <= 32 &&
            Array.isArray(b.pairs) &&
            b.pairs.length <= 4096 &&
            b.pairs.every(p => typeof p === 'string' && p.split('>').length === 2 && p.split('>').every(id)),
    );
    const f = s.float;
    check(
        only(f, ['enabled', 'when', 'x', 'y']) &&
            typeof f.enabled === 'boolean' &&
            ['always', 'hidden'].includes(f.when) &&
            [f.x, f.y].every(n => n === undefined || Number.isSafeInteger(n)),
        tr('store.invalidSettings'),
    );
    const c = s.checkpoints,
        range = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
    check(
        only(c, Object.keys(checkpointDefaults)) &&
            typeof c.enabled === 'boolean' &&
            (c.worktreeLinks === undefined || typeof c.worktreeLinks === 'boolean') &&
            location(c.git) &&
            (!c.git || process.platform !== 'win32' || /\.exe$/i.test(c.git)) &&
            text(c.exclude, 20000) &&
            range(c.maxFileMB, 1, 100) &&
            range(c.maxFiles, 100, 200000) &&
            range(c.maxTotalMB, 10, 5000) &&
            range(c.keepDays, 0, 3650) &&
            range(c.capMB, 0, 1000000),
        tr('store.invalidCheckpointSettings'),
    );
    for (const i of s.islands)
        validIsland(
            i,
            models?.[i?.id],
            previous?.islands.find(old => old.id === i?.id),
        );
    check(new Set(s.islands.map(i => i.id)).size === s.islands.length, tr('store.duplicateIslandId'));
}
export function endpointHome(root: string, key: unknown) {
    check(id(key), tr('store.invalidIslandSettings'));
    return path.join(root, 'endpoints', key);
}
export function canonicalIsland(root: string, i: Island) {
    if (!isEndpoint(i)) return i;
    const home = endpointHome(root, i.id);
    return i.home === home ? i : { ...i, home };
}
export function prepareSettings(root: string, s: Settings, models?: Snapshot['models'], previous?: Settings) {
    validSettings(s, models, previous);
    const islands = s.islands.map(i => canonicalIsland(root, i));
    return islands.some((i, n) => i !== s.islands[n]) ? { ...s, islands } : s;
}
export function validOptions(
    o: Options,
    provider?: Island['provider'],
    preset?: string,
    models?: ModelList,
    defaultModel?: string,
    resume?: Pick<Options, 'model' | 'effort'>,
) {
    check(
        only(o, ['permission', 'effort', 'model', 'budget', 'mode', 'fast']) &&
            (o.fast === undefined || (provider === 'codex' && o.fast === true)) &&
            (provider === 'acp'
                ? // Full on an ACP island is Turbo: CoopLand answers its permission requests (no ACP mode is full access).
                  (o.permission === 'ask' || o.permission === 'full') &&
                  (o.mode === undefined || (text(o.mode, 200) && o.mode !== 'turbo'))
                : o.mode === undefined || (provider === 'codex' && o.mode === 'plan')) &&
            (o.budget === undefined || validCap(o.budget)) &&
            ['read', 'ask', 'full'].includes(o.permission) &&
            text(o.model, 150) &&
            (o.effort === '' || effortName(o.effort)),
        tr('store.invalidTurnSettings'),
    );
    const island = provider && { provider, preset, model: defaultModel };
    if (o.fast && !models?.length) throw Error(tr('fast.unavailable'));
    if (!o.effort) return;
    const offered = effortChoices(island, models, o.model);
    if (island && scopedAcp(island) && !offered.length) {
        // Only the exact saved request may wait for resume to validate it.
        // This neither adds a choice to the menu nor authorizes a prompt.
        if (
            resume &&
            o.model &&
            o.model === resume.model &&
            o.effort === resume.effort &&
            !models?.some(row => row.acpCatalog)
        )
            return;
        throw Error(tr('provider.acpEffort', { value: o.effort }));
    }
    check(offered.includes(o.effort), tr('relay.selectedModelDoesNotSupportThisEffort'));
}
export function defaults(lang: Lang = 'zh-TW'): Settings {
    return {
        collab: { ...collabDefaults, pairs: [] },
        onboarded: false,
        mode: 'island',
        float: { enabled: false, when: 'hidden' },
        islandView: { scale: 2 },
        appearance: { theme: 'light', textSize: 14 },
        language: lang,
        checkpoints: { ...checkpointDefaults },
        quota: { ...quotaDefaults, resumeText: t(lang, 'quota.resumeText') },
        budgetAction: 'stop',
        prices: [],
        loopRepeats: 3,
        notify: { ...notifyDefaults },
        rawDays: 7,
        islands: (['codex', 'claude'] as const).map((provider, i) => ({
            id: uuid(),
            character: '',
            theme: '',
            room: '',
            args: [],
            provider,
            name: i ? t(lang, 'island.claude') : t(lang, 'island.codex'),
            exe: '',
            home: '',
            model: '',
            effort: '',
            turnBudget: budgets(),
            quietMinutes: { ...quietDefaults },
            idleMinutes: 15,
        })),
    };
}
// A release whose data the one before cannot read copies settings.json and state.json once, before anything is
// written, so you can go back:
// - 1.3 writes themes, new languages and task stop, which 1.2.x cannot read: 1.2 data (no marker yet) goes to
//   backup-1.2/.
// - 1.4 writes new checkpoint options (worktreeLinks), which 1.3's strict checks reject: data that 1.3 marked
//   ({ since } without data) goes to backup-1.3/.
// The marker's data field names the version that last upgraded the folder, so fresh and already-upgraded folders are
// left alone, and so is a folder a newer version already upgraded. An existing backup folder is never overwritten.
export const dataMarker = 'data-version.json',
    oldBackup = 'backup-1.2',
    backup13 = 'backup-1.3',
    dataVersion = '1.4.0';
export function backupOldData(root: string) {
    const marker = path.join(root, dataMarker);
    let seen: { since?: unknown; data?: unknown } | undefined;
    if (fs.existsSync(marker))
        try {
            const v = JSON.parse(fs.readFileSync(marker, 'utf8'));
            seen = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
        } catch {
            seen = {};
        }
    if (seen?.data) return false;
    const old = ['settings.json', 'state.json'].filter(n => fs.existsSync(path.join(root, n)));
    const dir = path.join(root, seen ? backup13 : oldBackup);
    const copy = old.length > 0 && !fs.existsSync(dir);
    if (copy) {
        fs.mkdirSync(dir);
        for (const n of old)
            fs.copyFileSync(path.join(root, n), path.join(dir, n), fs.constants.COPYFILE_EXCL);
    }
    atomic(marker, { since: typeof seen?.since === 'string' ? seen.since : dataVersion, data: dataVersion });
    return copy;
}
export function atomic(file: string, v: unknown) {
    writeJson(file, v);
}
// Older versions reject unknown island settings AND unknown effort IDs. Like float-prefs.json,
// keep only the extension beside settings.json; an older reader sees the provider default.
function saveSettings(root: string, s: Settings) {
    const extra: Record<string, Pick<Island, 'provider' | 'preset' | 'model' | 'effort'>> = {};
    const access: Record<string, Pick<Island, 'provider' | 'preset' | 'defaultPermission'>> = {};
    const members: Record<
        string,
        Pick<Island, 'provider' | 'preset' | 'workerModel' | 'character' | 'sidebarIcon' | 'residents'>
    > = {};
    const proxies: Record<string, Pick<Island, 'provider' | 'preset' | 'proxyMode'>> = {};
    const islands = s.islands.map(
        ({ defaultPermission, workerModel, residents, sidebarIcon, proxyMode, ...i }) => {
            if (proxyMode) proxies[i.id] = { provider: i.provider, preset: i.preset, proxyMode };
            // Older builds also validate the character against their own sprite manifest.
            const character = i.character === 'deepseek_pro' ? i.character : undefined;
            if (character) i.character = '';
            if (workerModel || character || sidebarIcon || residents)
                members[i.id] = {
                    provider: i.provider,
                    preset: i.preset,
                    workerModel,
                    character,
                    sidebarIcon,
                    residents,
                };
            if (defaultPermission && defaultPermission !== 'ask')
                access[i.id] = { provider: i.provider, preset: i.preset, defaultPermission };
            if (!i.effort || effortChoices(i).includes(i.effort)) return i;
            const { provider, preset, model, effort } = i;
            extra[i.id] = { provider, preset, model, effort };
            return { ...i, effort: '' };
        },
    );
    const file = path.join(root, 'effort-defaults.json');
    if (Object.keys(extra).length || fs.existsSync(file)) atomic(file, extra);
    atomic(path.join(root, 'settings.json'), { ...s, islands });
    const permissions = path.join(root, 'permission-defaults.json');
    if (Object.keys(access).length || fs.existsSync(permissions)) atomic(permissions, access);
    const memberFile = path.join(root, 'island-members.json');
    if (Object.keys(members).length || fs.existsSync(memberFile)) atomic(memberFile, members);
    const proxyFile = path.join(root, 'island-proxies.json');
    if (Object.keys(proxies).length || fs.existsSync(proxyFile)) atomic(proxyFile, proxies);
}
function restoreProxies(root: string, islands: Island[]) {
    const file = path.join(root, 'island-proxies.json');
    if (!fs.existsSync(file)) return;
    try {
        const proxies = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const i of islands) {
            const v = proxies?.[i.id];
            if (v?.provider !== i.provider || v.preset !== i.preset) continue;
            if (validProxyMode(v.proxyMode)) i.proxyMode = v.proxyMode;
            else if (v.proxyMode === 'fixed' || (v.proxyMode && Object.hasOwn(v.proxyMode, 'fixed'))) {
                // Keep the workspace open, but never fall back to automatic routing for a damaged address.
                i.proxyMode = { fixed: '' };
            }
        }
    } catch {
        // As with other optional per-island preferences, keep older workspaces readable.
    }
}
// An older roster uses the look it was created with as its permanent group
// address. Resolve only the picture. Keep the original key on unrelated saves,
// including automatic float moves, until that exact seat is dressed differently.
type LookAlias = { original: string; shown: string };
type LookAliases = Map<string, LookAlias>;
const lookSlot = (i: Island, role = '') => JSON.stringify([i.id, i.provider, i.preset, role]);

function displayLooks(i: Island, aliases: LookAliases) {
    const primary = aliases.get(lookSlot(i))?.original ?? i.character;
    const list = Array.isArray(i.residents) ? i.residents : [];
    const used = new Set(list.map(r => r?.character));
    if (!formerLooks.has(primary ?? '') && !list.some(r => formerLooks.has(r?.character))) return;
    const chosen = new Map<string, string>();
    const display = (key: string, role?: string) => {
        const choices = formerLooks.get(key);
        if (!choices) return key;
        const shown =
            chosen.get(key) ??
            [...choices, ...characterKeys].find(c => !used.has(c)) ??
            (role === undefined ? list[0]?.character : undefined);
        check(!!shown, tr('store.invalidIslandSettings'));
        used.add(shown);
        chosen.set(key, shown);
        aliases.set(lookSlot(i, role), { original: key, shown });
        return shown;
    };
    // Reserve all nonretired pictures before filling even the first vacancy.
    for (const r of list) if (r && formerLooks.has(r.character)) r.character = display(r.character, r.role);
    if (primary && formerLooks.has(primary)) i.character = display(primary);
}

function diskLooks(s: Settings, aliases: LookAliases, keep?: LookAliases): Settings {
    if (!aliases.size) return s;
    const islands = s.islands.map(i => {
        const original = (value: string, role?: string) => {
            const slot = lookSlot(i, role);
            const saved = aliases.get(slot);
            if (!saved || saved.shown !== value) return value;
            keep?.set(slot, saved);
            return saved.original;
        };
        const row = { ...i };
        if (i.character) row.character = original(i.character);
        if (i.residents)
            row.residents = i.residents.map(r => ({ ...r, character: original(r.character, r.role) }));
        return row;
    });
    return { ...s, islands };
}
function restoreIslandMembers(root: string, islands: Island[], aliases: LookAliases) {
    const file = path.join(root, 'island-members.json');
    if (!fs.existsSync(file)) return;
    let members;
    try {
        members = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        // An unreadable optional preference is not a replacement for the saved island.
        return;
    }
    for (const i of islands) {
        const v = members?.[i.id];
        if (v?.provider !== i.provider || v.preset !== i.preset) continue;
        if (validRoute(v.workerModel)) i.workerModel = v.workerModel;
        if (Array.isArray(v.residents)) {
            const row: Island = { ...i, residents: v.residents };
            const pending = new Map(aliases);
            displayLooks(row, pending);
            // Do not silently drop an otherwise intact future roster on the next save.
            for (const r of row.residents!)
                if (typeof r?.character === 'string' && !characterKeys.includes(r.character))
                    throw Error(tr('store.invalidIslandSettings'));
            if (validResidents(row)) {
                i.residents = row.residents;
                i.character = row.character;
                for (const [slot, saved] of pending) aliases.set(slot, saved);
            }
        }
        if (sidebarIconValue(v.sidebarIcon)) i.sidebarIcon = v.sidebarIcon;
        if (!i.character && v.character === 'deepseek_pro') i.character = v.character;
    }
}
function restorePermissions(root: string, islands: Island[]) {
    const file = path.join(root, 'permission-defaults.json');
    if (!fs.existsSync(file)) return;
    try {
        const access = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const i of islands) {
            const v = access?.[i.id];
            if (
                i.provider !== 'acp' &&
                v?.provider === i.provider &&
                v.preset === i.preset &&
                (v.defaultPermission === 'full' || v.defaultPermission === 'read')
            )
                i.defaultPermission = v.defaultPermission;
        }
    } catch {
        // An unreadable override must never grant full access.
    }
}
import { alreadySettled, retain, settle } from './receipts';
// Bound diagnostics only. Old oversized files are evicted before startup reads or parses them.
const rawFileLimit = 8 * 1024 * 1024;
const rawStringLimit = 32 * 1024;
const rawRecordLimit = 256 * 1024;
// Only recover names from an App-marked planning turn and a known localized prompt.
// A user-authored message that merely mentions a task must never rename a conversation.
function recoverCoordinatorTitle(th: Thread, logs: Event[]) {
    if (th.task || th.role || th.title || th.titleMsg || th.titleIsCustom) return false;
    const turns = new Set(
        logs.filter(e => e.kind === 'turn.ended' && e.turnId && e.data.planning === true).map(e => e.turnId),
    );
    if (!turns.size) return false;
    for (const e of logs) {
        if (
            !turns.has(e.turnId) ||
            e.kind !== 'message.done' ||
            e.data.role !== 'user' ||
            typeof e.data.text !== 'string'
        )
            continue;
        for (const lang of languages) {
            const [prefix, suffix] = t(lang, 'prompt.plan').split('{root}')[0].split('{task}');
            if (!suffix || !e.data.text.startsWith(prefix)) continue;
            const end = e.data.text.indexOf(suffix, prefix.length);
            if (end <= prefix.length || end - prefix.length > 100) continue;
            const title = e.data.text.slice(prefix.length, end).trim();
            if (!title) continue;
            Object.assign(th, fields('title', concat(title, msg('engine.coordinator'))));
            return true;
        }
    }
    return false;
}
// Runs, approval callbacks and the scheduler hold live row references. Replacing
// the state graph would let them complete against detached copies after an I/O error.
function restoreFields<T extends object>(live: T, saved: T) {
    for (const k of Object.keys(live)) if (!Object.hasOwn(saved, k)) Reflect.deleteProperty(live, k);
    for (const k of Object.keys(saved) as (keyof T)[])
        if (!isDeepStrictEqual(live[k], saved[k]))
            Object.defineProperty(live, k, Object.getOwnPropertyDescriptor(saved, k)!);
}
function restoreRows<T extends { id: string }>(live: T[], saved: T[], children?: (row: T, prior: T) => void) {
    const byId = new Map(live.map(row => [row.id, row]));
    return saved.map(prior => {
        const row = byId.get(prior.id);
        if (!row) return prior;
        children?.(row, prior);
        restoreFields(row, prior);
        return row;
    });
}

// Only open() may defer recovery. Existing synchronous callers still receive
// a complete store, and both entry points run the same recovery steps.
const deferReplay = Symbol('deferReplay');
const replaySliceMs = 12;
function finishSync(steps: Generator<void>) {
    for (const _ of steps) {
        // No event-loop boundary for synchronous callers.
    }
}

// A thrown append may have written anything from zero bytes to the entire
// record. Read only on failure, bounded by this event and its two delimiters.
// Match the exact UTF-8 row (including seq), never just the payload or time.
function inspectAppend(file: string, json: string) {
    let fd: number;
    try {
        fd = fs.openSync(file, 'r');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { complete: false, needsLF: false };
        throw error;
    }
    try {
        const size = fs.fstatSync(fd).size;
        const expected = Buffer.from(json);
        const tail = Buffer.allocUnsafe(Math.min(size, expected.length + 2));
        const offset = size - tail.length;
        for (let read = 0; read < tail.length;) {
            const n = fs.readSync(fd, tail, read, tail.length - read, offset + read);
            if (!n) throw Error('Short journal read');
            read += n;
        }
        const terminated = tail.at(-1) === 10;
        const end = tail.length - Number(terminated);
        const start = end - expected.length;
        const complete =
            start >= 0 &&
            (offset + start === 0 || tail[start - 1] === 10) &&
            tail.subarray(start, end).equals(expected);
        return { complete, needsLF: size > 0 && !terminated };
    } finally {
        fs.closeSync(fd);
    }
}

export class Store {
    private looks: LookAliases = new Map();
    private writePreferences(s: Settings) {
        const kept: LookAliases = new Map();
        saveSettings(this.root, diskLooks(s, this.looks, kept));
        this.looks = kept;
    }
    static async open(root: string, systemLanguages?: () => string[], signal?: AbortSignal) {
        signal?.throwIfAborted();
        let deadline = performance.now() + replaySliceMs;
        const db = new Store(root, systemLanguages, deferReplay);
        try {
            for (const _ of db.replay()) {
                if (performance.now() < deadline) continue;
                // Let Electron process activation, quit and the single-instance lock.
                await new Promise<void>(resolve => setImmediate(resolve));
                signal?.throwIfAborted();
                deadline = performance.now() + replaySliceMs;
            }
            return db;
        } catch (error) {
            db.flushLogs();
            throw error;
        }
    }

    // Per launch, in memory only. Reading and replaying a journal are different costs.
    readonly startup = { journals: 0, readMs: 0, historyMs: 0, cleanupMs: 0 };
    private burst?: BurstJournal;
    flushLogs() {
        this.burst?.flush();
    }
    state: State;
    // Reuse the encoded commit rather than cloning the entire index on every save.
    private committed!: string;
    private initial?: string;
    private finishDraftRollback?: () => void;
    private committedQuota: string | null = null;
    // Keep prompt bodies in the main process. On disk only, embed the journal on its
    // parent: previous releases reject new state root keys, and a separate file
    // could not commit the worker and its consumed request in one rename.
    delegations: DelegationRequest[] = [];
    onDelegationsClosed?: (rows: DelegationRequest[]) => void;
    // Keep this preference out of state.json: previous releases reject unknown root fields.
    quotaChecks: Record<string, import('../shared/quota').QuotaCheck> = {};
    saveQuotaChecks() {
        try {
            this.committedQuota = writeJson(
                path.join(this.root, 'quota-checks.json'),
                this.quotaChecks,
                this.committedQuota,
            );
        } catch (e) {
            restoreFields(this.quotaChecks, JSON.parse(this.committedQuota ?? '{}'));
            throw e;
        }
    }
    // Keep opt-in grants separate: earlier previews strictly validate both settings and quota-checks.
    timedResumeIslands = new Set<string>();
    setTimedResume(island: string, enabled: boolean) {
        if (this.timedResumeIslands.has(island) === enabled) return;
        const next = new Set(this.timedResumeIslands);
        if (enabled) next.add(island);
        else next.delete(island);
        atomic(path.join(this.root, 'quota-timers.json'), [...next]);
        this.timedResumeIslands = next;
    }
    settings: Settings;
    removedUsage: TurnRow[];
    ledgerRecovery?: { file: string; blocked: boolean };
    work: Record<string, import('../shared/work').WorkItem[]> = {};
    logs: Record<string, Event[]> = {};
    constructor(
        public root: string,
        systemLanguages: () => string[] = () => [],
        mode?: typeof deferReplay,
    ) {
        for (const d of ['threads', 'raw']) fs.mkdirSync(path.join(root, d), { recursive: true });
        backupOldData(root);
        const read = (name: string, fallback: () => unknown) => {
            const f = path.join(root, name);
            let raw: string;
            try {
                raw = fs.readFileSync(f, 'utf8');
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
                raw = writeJson(f, fallback(), null);
            }
            if (name === 'state.json') this.committed = raw;
            if (name === 'quota-checks.json') this.committedQuota = raw;
            return JSON.parse(raw);
        };
        this.state = read('state.json', () => ({ projects: [], threads: [], tasks: [], receipts: [] }));
        const ledger = readRemovedLedger(root);
        this.removedUsage = ledger.rows;
        this.ledgerRecovery = ledger.warning;
        const detect = () =>
            pickLanguage(
                process.env.COOPLAND_FAKE === '1' && process.env.COOPLAND_LANG
                    ? process.env.COOPLAND_LANG.split(',')
                    : systemLanguages(),
            );
        this.settings = read('settings.json', () => defaults(detect()));
        // No preset is inferred on migration: old islands keep their native account and launch behavior.
        // Migrate only absent fields; malformed saved values still fail validation.
        const old = this.settings;
        this.settings = {
            collab: { ...collabDefaults, pairs: [] },
            onboarded: true,
            mode: 'agent',
            float: { enabled: false, when: 'hidden' },
            islandView: { scale: 2 },
            language: old.language ?? detect(),
            checkpoints: { ...checkpointDefaults },
            quota: { ...quotaDefaults },
            budgetAction: 'stop',
            prices: [],
            loopRepeats: 3,
            notify: { ...notifyDefaults },
            ...(old as Partial<Settings>),
            islands: old.islands.map(
                i =>
                    ({
                        character: '',
                        theme: '',
                        room: '',
                        args: [],
                        turnBudget: budgets(),
                        quietMinutes: { ...quietDefaults },
                        ...(i as Partial<Island>),
                    }) as Island,
            ),
        } as Settings;
        if (only(old.notify, Object.keys(notifyDefaults)))
            this.settings.notify = { ...notifyDefaults, ...old.notify };
        for (const i of this.settings.islands)
            if (only(i.quietMinutes, efforts)) i.quietMinutes = { ...quietDefaults, ...i.quietMinutes };
        if (only(old.quota, Object.keys(quotaDefaults)))
            this.settings.quota = { ...quotaDefaults, ...old.quota };
        for (const i of this.settings.islands)
            if (only(i.turnBudget, efforts)) i.turnBudget = { ...budgets(), ...i.turnBudget };
        if (only(old.checkpoints, Object.keys(checkpointDefaults)))
            this.settings.checkpoints = { ...checkpointDefaults, ...old.checkpoints };
        for (const i of this.settings.islands) displayLooks(i, this.looks);
        const migrated = this.settings;
        this.settings = prepareSettings(root, migrated);
        setLanguage(this.settings.language);
        const primary = diskLooks(
            { ...this.settings, islands: this.settings.islands.map(i => ({ ...i })) },
            this.looks,
        );
        restoreIslandMembers(root, this.settings.islands, this.looks);
        if (
            !Object.hasOwn(old, 'onboarded') ||
            !Object.hasOwn(old, 'mode') ||
            this.settings !== migrated ||
            !Object.hasOwn(old, 'float') ||
            !Object.hasOwn(old, 'language') ||
            !Object.hasOwn(old, 'islandView') ||
            old.islands.some(i => i.character === undefined || i.theme === undefined || i.room === undefined)
        )
            atomic(path.join(root, 'settings.json'), primary);
        restorePermissions(root, this.settings.islands);

        restoreProxies(root, this.settings.islands);
        check(
            only(this.state, [
                'projects',
                'threads',
                'tasks',
                'loginHolds',
                'receipts',
                'pendingRemoval',
                'morePendingRemovals',
            ]),
        );
        if (this.state.loginHolds !== undefined)
            check(Object.entries(this.state.loginHolds).every(([k, v]) => /^[a-f0-9]{64}$/.test(k) && id(v)));
        if (fs.existsSync(path.join(root, 'quota-timers.json'))) {
            const timers = read('quota-timers.json', () => []);
            if (Array.isArray(timers) && timers.every(id))
                this.timedResumeIslands = new Set(
                    timers.filter(k => this.settings.islands.some(i => i.id === k)),
                );
        }
        if (fs.existsSync(path.join(root, 'quota-checks.json'))) {
            this.quotaChecks = read('quota-checks.json', () => ({}));
            check(
                this.quotaChecks && typeof this.quotaChecks === 'object' && !Array.isArray(this.quotaChecks),
            );
            for (const [k, v] of Object.entries(this.quotaChecks))
                check(
                    id(k) &&
                        only(v, ['disabled', 'cancelled', 'through', 'failed', 'released']) &&
                        (v.disabled === undefined || typeof v.disabled === 'boolean') &&
                        (v.failed === undefined || typeof v.failed === 'boolean') &&
                        (v.through === undefined || Number.isSafeInteger(v.through)) &&
                        (v.cancelled === undefined ||
                            (Array.isArray(v.cancelled) && v.cancelled.every(Number.isSafeInteger))) &&
                        (v.released === undefined || (Array.isArray(v.released) && v.released.every(id))),
                );
        }
        // 24b: a damaged verification command is dropped rather than run.
        for (const p of this.state.projects) {
            if (p.verify !== undefined && !validVerify(p.verify)) delete p.verify;
            // A damaged extra-folder list is dropped too: those folders are only chosen in the editor.
            if (
                p.extra !== undefined &&
                !(
                    Array.isArray(p.extra) &&
                    p.extra.length <= extraLimit &&
                    p.extra.every(d => typeof d === 'string' && d.length <= 1000 && path.isAbsolute(d))
                )
            )
                delete p.extra;
        }
        check(
            this.state.morePendingRemovals === undefined ||
                (this.state.pendingRemoval && Array.isArray(this.state.morePendingRemovals)),
        );
        if (this.state.pendingRemoval !== undefined)
            check(
                id(this.state.pendingRemoval) &&
                    pendingRemovals(this.state).every(
                        k => id(k) && this.state.threads.some(t => t.id === k && !t.task),
                    ),
            );
        const missingReceipts = !Object.hasOwn(this.state, 'receipts');
        if (missingReceipts) this.state.receipts = [];
        check(
            Array.isArray(this.state.receipts) &&
                this.state.receipts.every(
                    r =>
                        only(r, [
                            'id',
                            'kind',
                            'thread',
                            'task',
                            'source',
                            'turn',
                            'fingerprint',
                            'chars',
                            'state',
                            'createdAt',
                            'updatedAt',
                            'resendOf',
                        ]) &&
                        id(r.id) &&
                        id(r.thread) &&
                        ['report', 'relay', 'worker'].includes(r.kind) &&
                        [
                            'queued',
                            'sending',
                            'accepted',
                            'failed',
                            'notSent',
                            'uncertain',
                            'resent',
                            'dismissed',
                        ].includes(r.state),
                ),
        );

        const recovered = this.state.receipts.map(settle).some(Boolean);
        const kept = retain(this.state.receipts, new Set(this.state.threads.map(t => t.id)));
        const pruned = kept.length !== this.state.receipts.length;
        this.state.receipts = kept;
        const restored = this.restoreDelegations();
        if (migrateState(this.state) || missingReceipts || recovered || pruned || restored) this.save();
        if (mode !== deferReplay) finishSync(this.replay());
    }
    private *replay() {
        let recoveredTitles = false;
        const historyStart = performance.now();
        for (const t of this.state.threads) {
            yield;
            check(id(t.id));
            const job = t.resetOnce;
            if (
                job &&
                (!id(job.turn) ||
                    !Number.isSafeInteger(job.at) ||
                    (job.timed !== undefined &&
                        (job.timed !== true || !this.timedResumeIslands.has(t.island))) ||
                    job.at <= 0 ||
                    !['armed', 'checking', 'queued'].includes(job.state))
            )
                delete t.resetOnce;
            if (removalPending(this.state, t.id)) continue;
            const f = this.file('threads', t.id);
            // Avoid a second filesystem round trip for every existing journal.
            // A new thread may have no file yet; never treat other I/O errors as an empty log.
            let data = '';
            const readStart = performance.now();
            try {
                data = fs.readFileSync(f, 'utf8');
                this.startup.journals++;
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
            }
            this.startup.readMs += performance.now() - readStart;
            const lines = data.split('\n');
            const logs: Event[] = (this.logs[t.id] = []);
            let unreadable = 0,
                last: Event | undefined,
                hasWork = false;
            for (let n = 0; n < lines.length; n++) {
                if (n % 512 === 0) yield;
                if (!lines[n]) continue;
                try {
                    const event = JSON.parse(lines[n]);
                    if (
                        !event ||
                        !Number.isSafeInteger(event.seq) ||
                        typeof event.kind !== 'string' ||
                        !event.data ||
                        typeof event.data !== 'object'
                    ) {
                        unreadable++;
                        continue;
                    }
                    appendLog(logs, event);
                    if (event.kind === 'turn.started' || event.kind === 'turn.ended') last = event;
                    hasWork ||= changesWork(event);
                } catch {
                    unreadable++;
                }
            }
            if (recoverCoordinatorTitle(t, logs)) recoveredTitles = true;
            if (lines.at(-1)) fs.appendFileSync(f, '\n');
            this.work[t.id] = hasWork ? replayWork(logs) : [];
            for (const w of this.work[t.id])
                if (w.status === 'running')
                    this.add(t.id, w.turnId, 'work.updated', { ...w, status: 'lost', endedAt: Date.now() });
            if (unreadable && !logs.some(e => e.kind === 'error' && e.data.code === 'unreadable-log-lines'))
                this.add(t.id, undefined, 'error', {
                    code: 'unreadable-log-lines',
                    ...fields(
                        'message',
                        msg('store.skippedUnreadableLogLinesUnreadable', { unreadable: unreadable }),
                    ),
                });
            if (last?.kind === 'turn.started') {
                this.add(t.id, last.turnId, 'turn.ended', {
                    status: 'interrupted',
                    ...fields('reason', msg('appClosed')),
                });
                this.add(t.id, last.turnId, 'activity', { ...fields('label', msg('appClosed')) });
            }
        }
        this.startup.historyMs = performance.now() - historyStart;
        if (recoveredTitles) this.save();
        const cleanupStart = performance.now();
        yield* this.expireRaw();
        this.startup.cleanupMs = performance.now() - cleanupStart;
        // Validation can discard unsafe optional fields without rewriting the file.
        // Never restore those fields (or malformed embedded requests) on a first failure.
        this.initial = JSON.stringify({ state: this.state, requests: this.delegations });
    }
    expire() {
        finishSync(this.expireRaw());
    }
    private *expireRaw() {
        this.flushLogs();
        const dir = path.join(this.root, 'raw'),
            cutoff = Date.now() - this.settings.rawDays * 86400000;
        for (const name of fs.readdirSync(dir)) {
            yield;
            if (!name.endsWith('.jsonl') || !id(name.slice(0, -6).replace(/^quota-/, ''))) continue;
            const f = path.join(dir, name);
            try {
                const stat = fs.lstatSync(f);
                if (!stat.isFile() || removalPending(this.state, name.slice(0, -6))) continue;
                if (this.settings.rawDays === 0 || stat.mtimeMs < cutoff || stat.size > rawFileLimit) {
                    fs.unlinkSync(f);
                    continue;
                }
                const body = fs.readFileSync(f, 'utf8'),
                    lines = body.trimEnd().split('\n');
                const kept = lines.filter(line => {
                    try {
                        return JSON.parse(line).t >= cutoff;
                    } catch {
                        return false;
                    }
                });
                if (kept.length === lines.length) continue;
                if (!kept.length) {
                    fs.unlinkSync(f);
                    continue;
                }
                replaceDisposable(f, kept.join('\n') + '\n');
            } catch {
                /* Retention is best effort; never block access to conversation history. */
            }
        }
    }
    file(dir: string, key: string) {
        check(id(key));
        return path.join(this.root, dir, key + '.jsonl');
    }
    purgeThread(t: Thread) {
        this.flushLogs();
        const unlink = removalFiles(this.root, t);
        if (!removalPending(this.state, t.id)) {
            check(!this.ledgerRecovery?.blocked, tr('polish.ledgerLocked', { file: 'ledger-removed.json' }));
            const rows = history({
                state: { ...this.state, threads: [t] },
                logs: this.logs,
                settings: this.settings,
            });
            const saved = new Map(this.removedUsage.map(r => [r.thread + ':' + r.turn, r]));
            for (const row of rows) saved.set(row.thread + ':' + row.turn, row);
            const next = [...saved.values()];
            atomic(path.join(this.root, 'ledger-removed.json'), next);
            this.removedUsage = next;
            if (this.state.pendingRemoval) (this.state.morePendingRemovals ??= []).push(t.id);
            else this.state.pendingRemoval = t.id;
            this.save();
        }
        // Keep the event log last: a failed unlink can be retried without losing the accounting source.
        unlink();
    }
    originalPrompt(thread: string, turn?: string): string | undefined {
        if (!turn) return;
        try {
            for (const line of fs.readFileSync(this.file('threads', thread), 'utf8').split('\n')) {
                let event;
                try {
                    event = JSON.parse(line);
                } catch {
                    continue;
                }
                if (
                    event?.threadId === thread &&
                    event.turnId === turn &&
                    event.kind === 'message.done' &&
                    event.data?.role === 'user'
                )
                    return event.data.text;
            }
        } catch {
            /* Missing or unreadable log: never reconstruct a replacement message. */
        }
    }
    private restoreDelegations() {
        let changed = false;
        const seen = new Set<string>();
        for (const parent of this.state.threads as (Thread & { delegations?: DelegationRequest[] })[]) {
            const rows = parent.delegations;
            if (!rows) continue;
            delete parent.delegations;
            if (!Array.isArray(rows)) continue;
            const pending = new Map<string, DelegationRequest>();
            for (const r of rows) {
                if (
                    !r ||
                    !id(r.id) ||
                    seen.has(r.id) ||
                    r.approvalId !== r.id ||
                    r.parentThread !== parent.id ||
                    !id(r.parentTurn) ||
                    !id(r.fromIsland) ||
                    !id(r.toIsland) ||
                    !id(r.project) ||
                    ![r.promptHash, r.dedupKey, r.revision].every(
                        x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x),
                    ) ||
                    (!retainedDelegation(r) &&
                        ![
                            'awaiting_approval',
                            'launching',
                            'launched',
                            'cancelled',
                            'denied',
                            'superseded',
                            'archived_expired',
                        ].includes(r.state)) ||
                    !Number.isSafeInteger(r.createdAt) ||
                    r.expiresAt !== r.createdAt + DELEGATION_RETENTION_MS ||
                    !text(r.title, 300) ||
                    !text(r.prompt, 180000) ||
                    !r.options ||
                    !only(r.options, ['model', 'permission', 'effort']) ||
                    !text(r.options.model, 150) ||
                    !text(r.options.effort, 32) ||
                    !['read', 'ask', 'full'].includes(r.options.permission)
                )
                    continue;
                seen.add(r.id);
                this.delegations.push(r);
                if (r.state === 'launching' || r.state === 'awaiting_approval' || retainedDelegation(r)) {
                    const previous = r.state;
                    const child = this.state.threads.find(
                        t =>
                            t.delegatedFrom?.thread === parent.id &&
                            (t.delegationId === r.id || t.id === r.workerThreadId),
                    );
                    if (child) {
                        Object.assign(r, {
                            state: 'launched',
                            workerThreadId: child.id,
                            closedAt: Date.now(),
                        });
                    } else if (r.state === 'launching') {
                        r.state = 'stale';
                        r.staleReason = 'interrupted_during_launch';
                    } else if (r.state === 'awaiting_approval') {
                        r.state = 'interrupted_retained';
                        r.reason = 'app_closed';
                        r.expiredAt = Date.now();
                    }
                    changed ||=
                        r.state !== previous || !!this.invalidation(r, parent) || Date.now() >= r.expiresAt;
                }
                // A hard exit can leave a retry still waiting alongside the
                // previous timeout. Rebuild one current reminder per intent.
                if (retainedDelegation(r) || r.state === 'launched') {
                    const old = pending.get(r.dedupKey);
                    if (old) {
                        old.state = 'superseded';
                        old.supersededBy = r.workerThreadId ?? r.id;
                        old.closedAt = Date.now();
                        old.closedBy = 'auto';
                        changed = true;
                    }
                    if (retainedDelegation(r)) pending.set(r.dedupKey, r);
                    else pending.delete(r.dedupKey);
                }
            }
        }
        this.delegations.sort((a, b) => a.createdAt - b.createdAt);
        return changed;
    }
    // Task removal, relay and archive all commit through save(), even when
    // there is no live MCP connection. Invalidate in the same transaction.
    private invalidation(r: DelegationRequest, parent?: Thread) {
        if (this.settings.collab?.enabled === false) return 'collab_disabled';
        if (r.task && !this.state.tasks.some(t => t.id === r.task)) return 'task_removed';
        if (!parent || parent.archivedAt != null || parent.relayTo || removalPending(this.state, parent.id))
            return 'cancelled';
        if (
            !this.settings.islands.some(i => i.id === r.toIsland) ||
            !this.settings.islands.some(i => i.id === r.fromIsland)
        )
            return 'island_removed';
    }
    private rollback() {
        const initial = this.initial && JSON.parse(this.initial);
        const saved: State = initial?.state ?? JSON.parse(this.committed);
        const requests: DelegationRequest[] = initial?.requests ?? [];
        for (const parent of saved.threads as (Thread & { delegations?: DelegationRequest[] })[]) {
            if (Array.isArray(parent.delegations)) requests.push(...parent.delegations);
            delete parent.delegations;
        }
        this.delegations = restoreRows(
            this.delegations,
            requests.sort((a, b) => a.createdAt - b.createdAt),
        );
        const live = this.state;
        saved.receipts = restoreRows(live.receipts ?? [], saved.receipts ?? []);
        saved.projects = restoreRows(live.projects, saved.projects);
        saved.threads = restoreRows(live.threads, saved.threads);
        // External import owns the pop of its new thread; TaskPlans owns draft
        // insertion/removal. Never pop a committed neighbour in their catch blocks.
        const last = live.threads.at(-1);
        if (last?.externalOrigin && live.threads.length === saved.threads.length + 1)
            saved.threads.push(last);
        saved.tasks = restoreRows(live.tasks, saved.tasks, (task, prior) => {
            // TaskPlans also holds a shallow undo record. Its coordinator
            // reference must lose the provisional thread before it unwinds.
            if (task.coordinator && prior.coordinator) restoreFields(task.coordinator, prior.coordinator);
            prior.assignments = restoreRows(task.assignments, prior.assignments, (a, old) => {
                old.attempts = restoreRows(a.attempts, old.attempts);
            });
        });
        if (live.tasks.length === saved.tasks.length + 1 && live.tasks.at(-1)?.phase === 'draft')
            saved.tasks.push(live.tasks.at(-1)!);
        if (live.tasks.length === saved.tasks.length - 1) {
            // undoPromotion and ordinary delete produce the same unlinked draft.
            // Only undoPromotion reinserts the original object in its catch.
            // Let that synchronous undo run first, then repair a missing row
            // before the next save (even in the same stack) or event-loop turn.
            const at = saved.tasks.findIndex(
                t => t.phase === 'draft' && t.coordinator?.afterSeq != null && !live.tasks.includes(t),
            );
            if (at >= 0) {
                const draft = saved.tasks[at];
                saved.tasks = live.tasks;
                const finish = () => {
                    if (this.finishDraftRollback !== finish) return;
                    this.finishDraftRollback = undefined;
                    if (
                        !live.tasks.some(t => t.id === draft.id) &&
                        live.threads.some(t => t.task === draft.id)
                    )
                        live.tasks.splice(at, 0, draft);
                };
                this.finishDraftRollback = finish;
                queueMicrotask(finish);
            }
        }
        restoreFields(live, saved);
    }
    save() {
        this.finishDraftRollback?.();
        let closed: DelegationRequest[];
        try {
            closed = this.commit();
        } catch (e) {
            this.rollback();
            throw e;
        }
        if (closed.length) {
            // Never report a failed state commit after the rename succeeded.
            // The inbox is a projection and is reconciled again at startup.
            try {
                this.onDelegationsClosed?.(closed);
            } catch {
                console.warn('Could not refresh closed delegation reminders');
            }
        }
    }
    private writeState(file: string, state: State) {
        try {
            this.committed = writeJson(file, state, this.committed);
            this.initial = undefined;
        } catch (e) {
            if (
                (e as NodeJS.ErrnoException).code === 'ESTALE' &&
                alreadySettled(
                    JSON.parse(this.committed),
                    JSON.parse(JSON.stringify(state)),
                    JSON.parse(fs.readFileSync(file, 'utf8')),
                )
            )
                return;
            throw e;
        }
    }
    private commit() {
        this.state.receipts = retain(this.state.receipts ?? [], new Set(this.state.threads.map(t => t.id)));
        const file = path.join(this.root, 'state.json');
        if (!this.delegations.length) {
            this.writeState(file, this.state);
            return [];
        }
        const now = Date.now(),
            parents = new Map(this.state.threads.map(t => [t.id, t])),
            closed: DelegationRequest[] = [],
            groups = new Map<string, DelegationRequest[]>();
        let history = 0;
        for (let n = this.delegations.length - 1; n >= 0; n--) {
            const r = this.delegations[n],
                parent = parents.get(r.parentThread);
            if (retainedDelegation(r) || r.state === 'awaiting_approval') {
                const reason = this.invalidation(r, parent);
                if (reason || (retainedDelegation(r) && now >= r.expiresAt)) {
                    if (reason) r.reason = reason;
                    r.state = reason ? 'cancelled' : 'archived_expired';
                    r.closedAt = now;
                    r.closedBy = 'auto';
                    closed.push(r);
                }
            }
            if (
                !parent ||
                (r.closedAt != null && (now - r.closedAt > 30 * DELEGATION_RETENTION_MS || ++history > 200))
            ) {
                this.delegations.splice(n, 1);
                continue;
            }
            if (r.closedAt != null) r.prompt = '';
            const rows = groups.get(parent.id) ?? [];
            rows.push(r);
            groups.set(parent.id, rows);
        }
        this.writeState(file, {
            ...this.state,
            threads: this.state.threads.map(t => {
                const rows = groups.get(t.id);
                return rows ? { ...t, delegations: rows.reverse() } : t;
            }),
        });
        return closed;
    }
    saveFloatPosition(x: number, y: number) {
        check(Number.isSafeInteger(x) && Number.isSafeInteger(y));
        const s = { ...this.settings, float: { ...this.settings.float, x, y } };
        this.writePreferences(s);
        this.settings = s;
    }
    // Discovery caches are read by the service after settings, before new turns can start.
    restoreEfforts() {
        const file = path.join(this.root, 'effort-defaults.json');
        if (!fs.existsSync(file)) return;
        try {
            const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
            for (const i of this.settings.islands) {
                const v = saved?.[i.id];
                if (
                    !i.effort &&
                    v?.provider === i.provider &&
                    v.preset === i.preset &&
                    v.model === i.model &&
                    // The sidecar holds user intent, not capability evidence. In particular,
                    // an expired directory must not erase this value on the next settings save.
                    // effectiveEffort and validOptions still require the actual per-route menu.
                    allowedLevel(i, v.effort)
                )
                    i.effort = v.effort;
            }
        } catch {
            // A missing or damaged optional override cannot prevent opening the workspace.
        }
    }
    configure(s: Settings, models?: Snapshot['models']) {
        s = prepareSettings(this.root, s, models, this.settings);
        this.writePreferences(s);
        this.settings = s;
        setLanguage(s.language);
        if (
            this.delegations.some(
                r =>
                    (retainedDelegation(r) || r.state === 'awaiting_approval') &&
                    this.invalidation(
                        r,
                        this.state.threads.find(t => t.id === r.parentThread),
                    ),
            )
        )
            this.save();
        this.expire();
    }
    // A string is an unresolved append; null means only a separator is needed.
    // Never truncate a fragment or let another event overtake an unreadable tail.
    private tails = new Map<string, string | null>();
    private reconcileTail(file: string, json: string) {
        const { complete, needsLF } = inspectAppend(file, json);
        if (needsLF) this.tails.set(file, null);
        else this.tails.delete(file);
        if (complete) this.remember(JSON.parse(json));
    }
    private remember(e: Event) {
        const { threadId } = e;
        appendLog(this.logs[threadId], e);
        if (changesWork(e)) this.work[threadId] = applyWork(this.work[threadId] ?? [], e);
    }
    add(threadId: string, turnId: string | undefined, kind: Event['kind'], data: Event['data']) {
        const file = this.file('threads', threadId);
        const pending = this.tails.get(file);
        if (pending) this.reconcileTail(file, pending);
        const rows = (this.logs[threadId] ??= []);
        const e = { seq: (rows.at(-1)?.seq ?? 0) + 1, at: Date.now(), threadId, turnId, kind, data };
        const json = JSON.stringify(e);
        const line = (this.tails.has(file) ? '\n' : '') + json + '\n';
        try {
            if (streaming(e)) (this.burst ??= new BurstJournal()).event(file, line);
            else {
                if (kind === 'turn.ended') this.flushLogs();
                fs.appendFileSync(file, line, 'utf8');
            }
        } catch (error) {
            this.tails.set(file, json);
            try {
                this.reconcileTail(file, json);
            } catch {
                // Keep the original error and retry inspection before assigning a sequence.
            }
            throw error;
        }
        this.tails.delete(file);
        this.remember(e);
        return e;
    }
    raw(key: string, dir: string, msg: unknown) {
        if (!this.settings.rawDays || !this.state.threads.some(t => t.id === key)) return;
        // Raw logs are only for diagnosis, so writing one is best effort. A throw here reached the CLI's line handler,
        // which ended the turn as unreadable protocol data and then threw again: a data folder that went away (an
        // unplugged drive, a test folder removed while a CLI was still printing) must not stop the CLI it records.
        try {
            const t = Date.now();
            let line = JSON.stringify({ t, dir, msg }, (k, v) => {
                if (
                    v?.type === 'image' ||
                    v?.type === 'input_image' ||
                    v?.type === 'base64' ||
                    (typeof v === 'string' &&
                        (/data:image\/[^;,]+;base64,/i.test(v) || imageDiagnostic(v) !== v))
                )
                    return tr('store.redacted');
                if (/^(api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|id[_-]?token)$/i.test(k))
                    return tr('store.redacted');
                return typeof v === 'string' && v.length > rawStringLimit
                    ? v.slice(0, rawStringLimit) + '… [truncated: ' + v.length + ' chars]'
                    : v;
            });
            if (Buffer.byteLength(line) > rawRecordLimit)
                line = JSON.stringify({
                    t,
                    dir,
                    msg: { truncated: true, preview: line.slice(0, rawStringLimit) },
                });
            const file = this.file('raw', key);
            const packet = msg as { type?: unknown; method?: unknown } | null;
            if (
                dir === 'in' &&
                (packet?.type === 'stream_event' ||
                    (typeof packet?.method === 'string' &&
                        /\/(?:delta|outputDelta|textDelta|summaryTextDelta)$/.test(packet.method)))
            ) {
                (this.burst ??= new BurstJournal()).diagnostic(file, line + '\n');
            } else {
                this.burst?.flushDiagnostics();
                fs.appendFileSync(file, line + '\n');
            }
        } catch {
            /* the conversation's own event log still reports write errors */
        }
    }
}
