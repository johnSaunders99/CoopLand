import { applyWork, changesWork, replayWork, type WorkItem } from '../shared/work';
import { readRemovedLedger } from './removed-ledger';
import { validVerify } from '../shared/verify';
import { pendingRemovals, removalPending, themes, textSizes } from '../shared/types';
import { appendLog } from '../shared/log-memory';
import type { Thread } from '../shared/types';
import { history, type TurnRow } from '../shared/history';
import { removalFiles } from './thread-files';
import { agentFor, effortChoices, effortName, isEndpoint } from '../shared/agents';
import { characterKeys, themeKeys, roomKeys } from '../shared/island-art';
import { migrateState } from '../shared/i18n/legacy';
import { pickLanguage } from '../shared/i18n/system';
import { tr, type Lang, languages, t, setLanguage, fields, msg, concat } from '../shared/i18n';
import { checkpointDefaults } from '../shared/checkpoints';
import { budgets, validCap, quotaDefaults } from '../shared/quota';
import { randomUUID } from 'node:crypto';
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
import { collabDefaults } from '../shared/collab';
export const uuid = () => randomUUID();
export const id = (v: unknown): v is string =>
    typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
export function check(v: unknown, m = tr('store.invalidArgument')): asserts v {
    if (!v) throw Error(m);
}
export const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.length <= max && !v.includes('\0');
const only = (v: unknown, fields: string[]) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => fields.includes(k));
const location = (s: unknown) => typeof s === 'string' && text(s, 4096) && (!s || path.isAbsolute(s));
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
            'theme',
            'room',
            'preset',
            'purpose',
            'defaultMode',
            'workerMemory',
        ]) &&
            (i.workerMemory === undefined ||
                (typeof i.workerMemory === 'boolean' &&
                    (i.provider === 'codex' || i.provider === 'claude'))) &&
            (i.defaultMode === undefined ||
                // DeepSeek Harness has no ACP modes: its only default is Turbo.
                (i.provider === 'acp' &&
                    text(i.defaultMode, 200) &&
                    (i.preset !== 'dsh' || i.defaultMode === 'turbo'))) &&
            (i.purpose === undefined || text(i.purpose, 300)) &&
            (i.preset === undefined ||
                agentFor(i.preset)?.kind === (isEndpoint(i) ? 'claude-endpoint' : i.provider)) &&
            (i.character === undefined || i.character === '' || characterKeys.includes(i.character)) &&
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
) {
    check(
        only(o, ['permission', 'effort', 'model', 'budget', 'mode']) &&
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
    check(
        !o.effort || effortChoices(island, models, o.model).includes(o.effort),
        tr('relay.selectedModelDoesNotSupportThisEffort'),
    );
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
    const tmp = file + '.' + uuid() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}
// Older versions reject unknown island settings AND unknown effort IDs. Like float-prefs.json,
// keep only the extension beside settings.json; an older reader sees the provider default.
function saveSettings(root: string, s: Settings) {
    const extra: Record<string, Pick<Island, 'provider' | 'preset' | 'model' | 'effort'>> = {};
    const islands = s.islands.map(i => {
        if (!i.effort || effortChoices(i).includes(i.effort)) return i;
        const { provider, preset, model, effort } = i;
        extra[i.id] = { provider, preset, model, effort };
        return { ...i, effort: '' };
    });
    const file = path.join(root, 'effort-defaults.json');
    if (Object.keys(extra).length || fs.existsSync(file)) atomic(file, extra);
    atomic(path.join(root, 'settings.json'), { ...s, islands });
}
import { retain, settle } from './receipts';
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
export class Store {
    state: State;
    settings: Settings;
    removedUsage: TurnRow[];
    ledgerRecovery?: { file: string; blocked: boolean };
    work: Record<string, import('../shared/work').WorkItem[]> = {};
    logs: Record<string, Event[]> = {};
    constructor(
        public root: string,
        systemLanguages: () => string[] = () => [],
    ) {
        for (const d of ['threads', 'raw']) fs.mkdirSync(path.join(root, d), { recursive: true });
        backupOldData(root);
        const read = (name: string, fallback: () => unknown) => {
            const f = path.join(root, name);
            if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
            const x = fallback();
            atomic(f, x);
            return x;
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
        const migrated = this.settings;
        this.settings = prepareSettings(root, migrated);
        setLanguage(this.settings.language);
        if (
            !Object.hasOwn(old, 'onboarded') ||
            !Object.hasOwn(old, 'mode') ||
            this.settings !== migrated ||
            !Object.hasOwn(old, 'float') ||
            !Object.hasOwn(old, 'language') ||
            !Object.hasOwn(old, 'islandView') ||
            old.islands.some(i => i.character === undefined || i.theme === undefined || i.room === undefined)
        )
            atomic(path.join(root, 'settings.json'), this.settings);
        check(
            only(this.state, [
                'projects',
                'threads',
                'tasks',
                'receipts',
                'pendingRemoval',
                'morePendingRemovals',
            ]),
        );
        // 24b: a damaged verification command is dropped rather than run.
        for (const p of this.state.projects) {
            if (p.verify !== undefined && !validVerify(p.verify)) delete p.verify;
            // A damaged extra-folder list is dropped too: those folders are only ever chosen in Settings.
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
        if (migrateState(this.state) || missingReceipts || recovered || pruned) this.save();
        let recoveredTitles = false;
        for (const t of this.state.threads) {
            check(id(t.id));
            if (removalPending(this.state, t.id)) continue;
            const f = this.file('threads', t.id);
            const data = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
            const lines = data.split('\n');
            const logs: Event[] = (this.logs[t.id] = []);
            let unreadable = 0;
            for (let n = 0; n < lines.length; n++) {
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
                } catch {
                    unreadable++;
                }
            }
            if (recoverCoordinatorTitle(t, logs)) recoveredTitles = true;
            if (lines.at(-1)) fs.appendFileSync(f, '\n');
            this.work[t.id] = replayWork(logs);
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
            const last = [...logs].reverse().find(e => e.kind === 'turn.started' || e.kind === 'turn.ended');
            if (last?.kind === 'turn.started') {
                this.add(t.id, last.turnId, 'turn.ended', {
                    status: 'interrupted',
                    ...fields('reason', msg('appClosed')),
                });
                this.add(t.id, last.turnId, 'activity', { ...fields('label', msg('appClosed')) });
            }
        }
        if (recoveredTitles) this.save();
        this.expire();
    }
    expire() {
        const dir = path.join(this.root, 'raw'),
            cutoff = Date.now() - this.settings.rawDays * 86400000;
        for (const name of fs.readdirSync(dir)) {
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
                const tmp = f + '.' + uuid() + '.tmp';
                fs.writeFileSync(tmp, kept.join('\n') + '\n');
                fs.renameSync(tmp, f);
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
    save() {
        this.state.receipts = retain(this.state.receipts ?? [], new Set(this.state.threads.map(t => t.id)));
        atomic(path.join(this.root, 'state.json'), this.state);
    }
    saveFloatPosition(x: number, y: number) {
        check(Number.isSafeInteger(x) && Number.isSafeInteger(y));
        const s = { ...this.settings, float: { ...this.settings.float, x, y } };
        saveSettings(this.root, s);
        this.settings = s;
    }
    // Discovery caches are read by the service after settings, before new turns can start.
    restoreEfforts(models: Snapshot['models']) {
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
                    effortChoices(i, models[i.id]).includes(v.effort)
                )
                    i.effort = v.effort;
            }
        } catch {
            // A missing or damaged optional override cannot prevent opening the workspace.
        }
    }
    configure(s: Settings, models?: Snapshot['models']) {
        s = prepareSettings(this.root, s, models, this.settings);
        saveSettings(this.root, s);
        this.settings = s;
        setLanguage(s.language);
        this.expire();
    }
    add(threadId: string, turnId: string | undefined, kind: Event['kind'], data: Event['data']) {
        const rows = (this.logs[threadId] ??= []);
        const e = { seq: (rows.at(-1)?.seq ?? 0) + 1, at: Date.now(), threadId, turnId, kind, data };
        fs.appendFileSync(this.file('threads', threadId), JSON.stringify(e) + '\n');
        appendLog(rows, e);
        if (changesWork(e)) this.work[threadId] = applyWork(this.work[threadId] ?? [], e);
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
            fs.appendFileSync(this.file('raw', key), line + '\n');
        } catch {
            /* the conversation's own event log still reports write errors */
        }
    }
}
